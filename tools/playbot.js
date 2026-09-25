#!/usr/bin/env node
// A headless PLAYER: it plays the campaign against a REAL game server over HTTP, the way a sensible person
// would, so we can measure whether the game loop is actually completable and how long it takes.
// Needs a local DEV server running (dev tools enabled, i.e. not NODE_ENV=production -- it skips the waiting
// with /dev/reset-cooldown). Each run signs up its own throwaway account and deletes it at the end.
// NEVER point this at prod.
//
//   node tools/playbot.js --starter Fire --ticks 8000 [--stop-tier 3] [--seed 1] [--ladder-tier] [--json]
//   PLAYBOT_BASE=http://localhost:3011 node tools/playbot.js ...     (default http://localhost:3001)
//   --ladder-tier: let the bot drop to a lower ladder tier when that pays more tokens per run
//
// Every action (a campaign attempt, a ladder run, a coin run) counts as ONE TICK. It skips the real waiting by
// using the dev cooldown reset, so N ticks = N minutes (TICK_INTERVAL_MS is 1 minute; see game/ladderStreaks.js).
//
// What "sensible" means here -- the behaviours earlier throwaway versions were missing, each of which left them stuck:
//   * Tier 1 is played as designed: field the best fighter per level (by simulation), ATTEMPT levels that carry a
//     teammate grant (the grant fires on the attempt), farm the token a fighter needs with whichever fighter wins
//     that ladder, and level up.
//   * From Tier 2 on it searches LINEUPS drawn from EVERYONE it owns (the bench too -- the winning teammate is often
//     benched), in every order, with Tactics on and off, and keeps whatever wins.
//   * When a whole search finds no win it GROWS instead of giving up: farms tokens and levels the weakest fighter,
//     farms COIN ladders to afford a new fighter (1000 coin), and recruits one.
//   * It only stops on the tick budget, the stop tier, the end of the campaign, or a very long stretch without any
//     growth or progress.
const path = require("path");
const crypto = require("crypto");

const ROOT = path.join(__dirname, "..");
const CLASS_AFFS = { Magic: ["Fire", "Water", "Nature"], Melee: ["Smash", "Slash", "Stab"], Ranged: ["Bow", "HeavyCrossbow", "LightCrossbow"] };
const TOKEN_COL = { Magic: "magic_tokens", Melee: "melee_tokens", Ranged: "ranged_tokens" };
const BEATS = { Magic: "Melee", Melee: "Ranged", Ranged: "Magic" }; // the class triangle: key beats value
const COIN_ROLES = { Stall: "Melee", Breaker: "Ranged", Speedster: "Magic" }; // role -> the token its coin ladder eats

function mulberry32(seed) {
  return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// The game modules come straight from game/*.js (GM["tiers.js"] -> require("../game/tiers.js")), for the bot's own
// what-if simulations. Every real action goes to the server; the login token from /signup is kept and sent along.
const BASE = process.env.PLAYBOT_BASE || "http://localhost:3001";
function bootGame() {
  const GM = new Proxy({}, { get: (_, name) => require(path.join(ROOT, "game", String(name))) });
  let token = null;
  const api = async (p, method, body) => {
    const res = await fetch(BASE + p, {
      method: method || "GET",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: method ? JSON.stringify(body || {}) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status} on ${p}`);
    if (data.token) token = data.token;
    return data;
  };
  return { GM, api };
}

class PlayBot {
  constructor({ starter = "Fire", maxTicks = 8000, stopTier = 0, seed = 1, ladderTier = false, log = console.log } = {}) {
    Object.assign(this, { starter, maxTicks, stopTier, log });
    this.opts = { ladderTier };
    this.rng = mulberry32(seed);
    const { GM, api } = bootGame();
    this.api = api; this.GM = GM;
    this.T = GM["tiers.js"]; this.egt = GM["earlyGameTrack.js"]; this.harness = GM["harness.js"];
    this.runBattle = GM["battleEngine.js"].runBattle;
    this.generateLadderTeam = GM["rosterGenerator.js"].generateLadderTeam;
    this.tokenCost = GM["coinLadders.js"].tokenCost;
    const drops = GM["ladderStreaks.js"].LADDER_DROPS; // ladder class -> the token class it drops
    this.dropOf = Object.fromEntries(Object.entries(drops).map(([ladder, tok]) => [tok, ladder])); // token class -> ladder that drops it
    this.ticks = 0; this.attempts = 0; this.wins = 0;
    this.stat = { ladderRuns: 0, coinRuns: 0, levelUps: 0, recruits: 0, growthBlocks: 0, purchases: [] };
    this.milestones = [];
    this.lastPos = ""; this.lastProgressTick = 0; this.lastPower = 0;
    this.rulesMode = "sig"; this.switchKey = ""; this.lastGood = null; // Tactics on the fighters: "sig" | "switch" | "off"
    this.enemyAffs = new Set();  // affinities the boss at the current position fields (read from its battle record)
    this.switchReady = false;    // condition + Switch action + enough rule slots are unlocked
    this.exp = {};          // per campaign position: lineup search state
    this.bandit = {};       // "ladder:<cls>|<lineup>" or "role:<name>" -> { tries, wins }
    this.tier1 = { started: false, grantTried: {} };
    this.done = null; this.desperate = false; this.wantSwitch = false; this.bossTeam = null; this.recruitFirst = false;
  }

  // ---------------------------------------------------------------- basics
  me() { return this.api("/me"); }
  async tick() { this.ticks++; await this.api("/dev/reset-cooldown", "POST"); }
  size(tier) { return this.T.teamSizeForTier(tier); }
  cap(m) { return Math.min(this.T.MAX_CHARACTER_LEVEL, m.user.campaign_levels_beaten + 1); }
  active(m) { return m.roster.filter((c) => c.slot_position !== null).sort((a, b) => a.slot_position - b.slot_position); }
  rosterKey(m) { return m.roster.map((c) => c.id).sort((a, b) => a - b).join(); } // order-independent (lineup changes reorder the list)
  sumLevels(m) { return m.roster.reduce((s, c) => s + c.level, 0); }
  bump(key, won) { const b = (this.bandit[key] = this.bandit[key] || { tries: 0, wins: 0 }); b.tries++; if (won) b.wins++; }
  rate(key, prior = 0.5, priorWeight = 2) { const b = this.bandit[key] || { tries: 0, wins: 0 }; return (b.wins + prior * priorWeight) / (b.tries + priorWeight); }
  pick(arr) { return arr[Math.floor(this.rng() * arr.length)]; }
  shuffle(arr) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(this.rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

  // How the fighter does on a Tier 1 ladder (basics-only, level-1 enemies) -- by simulation.
  ladderWinRate(c, ladderCls, n = 30) {
    let w = 0;
    for (let i = 0; i < n; i++) {
      const enemy = { ...this.generateLadderTeam(ladderCls, 1, Math.floor(this.rng() * 1e9))[0], level: 1 };
      if (this.runBattle([this.setup1(c, c.level)], [enemy]).winner === "L") w++;
    }
    return w / n;
  }
  setup1(c, level) { // a basics-only Tier 1 fighter, acting by Tactics exactly like a real player's fighter
    return { cls: c.cls, aff: c.aff, boots: null, slot3: null, slot4: null, special: null, basicsOnly: true, level, isPlayerCharacter: true, tacticsRules: { rules: [], fallback: { type: "slot1" } } };
  }
  fightWinRate(c, level, enemy, n = 24) {
    let w = 0;
    for (let i = 0; i < n; i++) if (this.runBattle([this.setup1(c, level)], [enemy]).winner === "L") w++;
    return w / n;
  }

  // ---------------------------------------------------------------- housekeeping (free actions between ticks)
  // Kit choices for whatever layers a fighter has unlocked (Slot 3 at 21, Slot 4 at 31, Special at 41).
  async loadouts(m) {
    const missing = (c) => (c.level >= 21 && !c.slot3) || (c.level >= 31 && !c.slot4) || (c.level >= 41 && !c.special);
    for (const c of m.roster.filter(missing)) {
      const o = (await this.api(`/ability-options/${c.cls}/${c.aff}`)).options;
      const want = {};
      if (c.level >= 21 && !c.slot3) want.slot3 = (o.slot3choices.find((a) => !a.id.startsWith("basic_")) || o.slot3choices[0]).id;
      if (c.level >= 31 && !c.slot4) want.slot4 = (o.slot4choices.find((a) => a.id === "haste") || o.slot4choices[0]).id;
      if (c.level >= 41 && !c.special) want.special = (o.specialChoices.find((a) => a.id === "fierce") || o.specialChoices[0]).id;
      if (Object.keys(want).length) await this.api(`/characters/${c.id}/loadout`, "POST", want);
    }
  }
  // Token classes this fighter lacks for its next level (a Wark needs one of EACH).
  lacking(c, m) {
    const need = c.level;
    return c.cls === "Wark" ? Object.keys(TOKEN_COL).filter((k) => m.user[TOKEN_COL[k]] < need) : (m.user[TOKEN_COL[c.cls]] >= need ? [] : [c.cls]);
  }
  // Level up everyone we can afford (weakest first), up to the account cap.
  async levelUps(m) {
    for (let guard = 0; guard < 60; guard++) {
      const cap = this.cap(m);
      const next = m.roster.filter((c) => c.level < cap && this.lacking(c, m).length === 0).sort((a, b) => a.level - b.level)[0];
      if (!next) return m;
      await this.api(`/characters/${next.id}/levelup`, "POST"); this.stat.levelUps++;
      m = await this.me();
    }
    return m;
  }
  // The weakest fighter that could still level (below the cap), and the tokens it is short of.
  levelTarget(m) {
    const cap = this.cap(m);
    // Tactics only work for a fighter of level 11+: a team whose members are below it can't counter-switch at all, so getting the
    // lineup's fighters to 11 comes first (the one closest to 11 first); after that, the weakest fighter.
    const k = Math.min(this.size(m.user.tier), m.roster.length);
    const lineup = [...m.roster].sort((a, b) => b.level - a.level).slice(0, k).filter((c) => c.level < 11 && c.level < cap);
    if (lineup.length) return lineup.sort((a, b) => b.level - a.level)[0];
    const below = m.roster.filter((c) => c.level < cap).sort((a, b) => a.level - b.level);
    return below[0] || null;
  }
  tacticsUnlocked(m) { const k = Math.min(this.size(m.user.tier), m.roster.length); return [...m.roster].sort((a, b) => b.level - a.level).slice(0, k).every((c) => c.level >= 11); }
  // Buy Tactics as coin allows, but never dip into the coin reserved for the next fighter.
  async tactics(m) {
    if (!m.roster.some((c) => c.level >= 11)) return;
    // A stalled boss makes counter-switching (enemy affinity + Switch + 3 rule slots) the priority, ahead of saving for a fighter.
    // Outside a stalled boss, keep ~700 coin back for the switch kit (and 1000 if we want a fighter) instead of spending it on Signature unlocks.
    const reserve = this.recruitFirst ? this.T.NEW_FIGHTER_COST : this.wantSwitch ? 0 : Math.max(700, this.wantsRecruit(m) ? this.T.NEW_FIGHTER_COST : 0);
    let cat = await this.api("/tactics/catalog"), bought = false;
    const SWITCH_KIT = [["condition", "enemy_affinity_is"], ["action", "switch"], ["ruleSlot"], ["ruleSlot"]];
    const BUY = [...(this.wantSwitch ? SWITCH_KIT : []), ["condition", "self_mana_available"], ["action", "slot2"], ["ruleSlot"], ["action", "slot3"], ["action", "special"], ["ruleSlot"], ["action", "slot4"], ["ruleSlot"]];
    for (const [type, id] of BUY) {
      const u = cat.unlocks;
      if (type === "condition" && u.conditions.includes(id)) continue;
      if (type === "action" && u.actions.includes(id)) continue;
      if (type === "ruleSlot" && !(u.ruleSlots < (this.wantSwitch ? 3 : 4))) continue;
      const cost = type === "condition" ? cat.conditions.find((c) => c.id === id).cost : type === "action" ? cat.actions.find((a) => a.id === id).cost : (cat.ruleSlotCosts.find((s) => s.slot === u.ruleSlots + 1) || {}).cost;
      if (cost === undefined || cat.coin - cost < reserve) break;
      try { await this.api("/tactics/unlock", "POST", { type, id }); this.stat.purchases.push(`${type}:${id || ""}@${this.ticks}`); bought = true; cat = await this.api("/tactics/catalog"); } catch { break; }
    }
    const u = cat.unlocks;
    this.switchReady = u.conditions.includes("enemy_affinity_is") && u.actions.includes("switch") && u.ruleSlots >= 2;
    if (bought && this.rulesMode !== "off") { this.switchKey = ""; await this.authorRules(cat); }
  }
  // Write the Tactics for the current mode onto every fighter that can use them (level 11+).
  //   "sig"    : use the best unlocked ability whenever mana allows.
  //   "switch" : COUNTER-SWITCH -- when the enemy fields affinity X and I don't beat its class but a teammate does, swap to that teammate.
  //   "off"    : nothing (always the basic move).
  async authorRules(cat) {
    cat = cat || await this.api("/tactics/catalog");
    const u = cat.unlocks, roster = (await this.me()).roster;
    const eligible = roster.filter((x) => x.level >= 11);
    if (this.rulesMode === "off") { for (const c of eligible) await this.api(`/characters/${c.id}/tactics`, "PUT", { rules: [], fallback: { type: "slot1" } }).catch(() => {}); return; }
    if (this.rulesMode === "switch") {
      if (!this.switchReady) return;
      for (const c of eligible) {
        const rules = [];
        for (const aff of this.enemyAffs) {
          const ec = this.harness.classOfAffinity(aff);
          if (BEATS[c.cls] === ec) continue; // I already beat it: stay in
          const mate = roster.filter((t) => t.id !== c.id && BEATS[t.cls] === ec).sort((a, b) => b.level - a.level)[0];
          if (mate) rules.push({ condition: { type: "enemy_affinity_is", value: aff }, action: { type: "switch", targetCharacterId: mate.id } });
        }
        await this.api(`/characters/${c.id}/tactics`, "PUT", { rules: rules.slice(0, u.ruleSlots), fallback: { type: "slot1" } }).catch(() => {});
      }
      return;
    }
    if (!u.conditions.includes("self_mana_available")) return;
    const order = ["special", "slot4", "slot3", "slot2"].filter((a) => u.actions.includes(a)).slice(0, u.ruleSlots);
    const rules = order.map((a) => ({ condition: { type: "self_mana_available" }, action: { type: a } }));
    for (const c of eligible) await this.api(`/characters/${c.id}/tactics`, "PUT", { rules, fallback: { type: "slot1" } }).catch(() => {});
  }
  async setRules(mode) { this.rulesMode = mode; this.switchKey = ""; await this.authorRules(); }

  // ---------------------------------------------------------------- recruiting (1000 coin, Tier 2+)
  // Want a fighter if the team is below its tier max, OR (desperate) a level has beaten many lineups: some rosters have NO winning
  // lineup at all for a boss, and a differently composed fighter on the bench is the only way to change that.
  // Also: grow the roster to 5 EARLY (Tier 2-3, while the ladders that pay for fighters are still winnable) -- waiting until a boss stalls us
  // leaves a team too weak to earn the coin (the runs that recruited early got much further than the ones that waited).
  wantsRecruit(m) { return m.user.tier >= this.T.NEW_FIGHTER_MIN_TIER && (m.roster.length < Math.max(this.size(m.user.tier), 5) || ((this.desperate || this.recruitFirst) && m.roster.length < 7)); }
  // Best sim score of any lineup from `fighters` (already setup objects) against the scouted boss team.
  // mustInclude: only lineups containing that fighter (used when scoring a candidate recruit: every ORDER of them is tried, because
  // against a countering boss only a few orders win and sampling a handful misses them).
  lineupScore(fighters, k, mustInclude = -1) {
    const idx = fighters.map((_, i) => i);
    let all = this.subsets(idx, Math.min(k, fighters.length)).filter((sub) => mustInclude < 0 || sub.includes(mustInclude)).flatMap((sub) => (sub.length <= 4 ? this.perms(sub) : [sub, [...sub].reverse(), this.shuffle(sub), this.shuffle(sub)]));
    const tries = mustInclude >= 0 ? all : this.shuffle(all).slice(0, 40);
    let best = 0;
    for (const order of tries) {
      let w = 0;
      for (let i = 0; i < 6; i++) if (this.runBattle(order.map((j, n) => ({ ...fighters[j], charId: fighters[j].charId != null ? fighters[j].charId : n + 1 })), this.bossTeam.map((f) => ({ ...f }))).winner === "L") w++;
      best = Math.max(best, w / 6);
    }
    return best;
  }
  // What a counter-switch script would score against the scouted boss with the fighters we already own.
  switchScore(m) {
    if (!this.bossTeam) return 0;
    const roster = m.roster.map((c) => ({ ...c, level: Math.max(c.level, 11) }));
    const setup = (c) => {
      const rules = [];
      for (const aff of this.enemyAffs) {
        const ec = this.harness.classOfAffinity(aff);
        if (BEATS[c.cls] === ec) continue;
        const mate = roster.filter((t) => t.id !== c.id && BEATS[t.cls] === ec).sort((a, b) => b.level - a.level)[0];
        if (mate) rules.push({ condition: { type: "enemy_affinity_is", value: aff }, action: { type: "switch", targetCharacterId: mate.id } });
      }
      return { charId: c.id, cls: c.cls, aff: c.aff, boots: c.boots || "Power", slot3: c.slot3, slot4: c.slot4, special: c.special, level: c.level, isPlayerCharacter: true, tacticsRules: { rules: rules.slice(0, 3), fallback: { type: "slot1" } } };
    };
    return this.lineupScore(roster.map(setup), this.size(m.user.tier));
  }
  // Which fighter to buy: when a boss has scouted us, the one whose addition most raises our simulated win rate against it
  // (this is what finds e.g. Nature for the Tier 4 boss); otherwise just fill the class we have least of.
  pickRecruit(m) {
    if (this.bossTeam) {
      const setup = (c) => ({ cls: c.cls, aff: c.aff, boots: c.boots || "Power", slot3: c.slot3, slot4: c.slot4, special: c.special, level: c.level, isPlayerCharacter: true, tacticsRules: { rules: [], fallback: { type: "slot1" } } });
      const base = m.roster.map(setup), k = this.size(m.user.tier);
      const scored = Object.entries(CLASS_AFFS).flatMap(([cls, affs]) => affs.map((aff) => ({ cls, aff, p: this.lineupScore([...base, setup({ cls, aff, level: 1 })], k, base.length) })));
      scored.sort((a, b) => b.p - a.p || (m.roster.some((c) => c.aff === a.aff) ? 1 : 0) - (m.roster.some((c) => c.aff === b.aff) ? 1 : 0));
      if (scored[0].p > 0) return { cls: scored[0].cls, aff: scored[0].aff, p: scored[0].p, why: `sim win rate ${Math.round(scored[0].p * 100)}% vs the scouted boss` };
    }
    const count = (cls) => m.roster.filter((c) => c.cls === cls).length;
    const cls = Object.keys(CLASS_AFFS).sort((a, b) => count(a) - count(b) || this.rng() - 0.5)[0];
    return { cls, aff: CLASS_AFFS[cls].find((a) => !m.roster.some((c) => c.aff === a)) || this.pick(CLASS_AFFS[cls]), p: 0, why: "fills the thinnest class" };
  }
  async recruitIfPossible(m) {
    if (!this.wantsRecruit(m) || m.user.coin < this.T.NEW_FIGHTER_COST) return m;
    const { cls, aff, why } = this.pickRecruit(m);
    await this.api("/characters", "POST", { cls, aff }); this.stat.recruits++;
    this.log(`  + recruited ${aff} ${cls} (tick ${this.ticks}, ${m.roster.length + 1} fighters) -- ${why}`);
    return this.me();
  }

  // ---------------------------------------------------------------- lineups (Tier 2+)
  // Which fighters stand where. Anyone we own can be picked, in any order.
  async applyLineup(ids) {
    const cur = this.active(await this.me());
    if (cur.map((c) => c.id).join() !== ids.join()) {
      for (const c of cur) await this.api(`/characters/${c.id}/activate`, "POST", { slotPosition: null });
      for (let i = 0; i < ids.length; i++) await this.api(`/characters/${ids[i]}/activate`, "POST", { slotPosition: i });
    }
  }
  perms(arr) { return arr.length <= 1 ? [arr] : arr.flatMap((x, i) => this.perms([...arr.slice(0, i), ...arr.slice(i + 1)]).map((p) => [x, ...p])); }
  subsets(arr, k) { if (k === 0) return [[]]; if (arr.length < k) return []; const [h, ...t] = arr; return [...this.subsets(t, k - 1).map((s) => [h, ...s]), ...this.subsets(t, k)]; }
  // Candidate teams: every subset of what we own of size k (and k-1), every order, prioritised by combined level.
  lineupCandidates(m, limit = 60) {
    const k = Math.min(this.size(m.user.tier), m.roster.length);
    const byId = Object.fromEntries(m.roster.map((c) => [c.id, c]));
    const sizes = k > 1 ? [k, k - 1] : [k];
    let all = [];
    for (const sz of sizes) for (const sub of this.subsets(m.roster.map((c) => c.id), sz)) for (const p of (sz <= 3 ? this.perms(sub) : [sub, [...sub].reverse(), this.shuffle(sub), this.shuffle(sub)])) all.push(p);
    const prior = (ids) => ids.reduce((s, id) => s + byId[id].level, 0) + this.rng();
    all = all.sort((a, b) => prior(b) - prior(a));
    const seen = new Set(), out = [];
    for (const ids of all) { const key = ids.join(); if (!seen.has(key)) { seen.add(key); out.push(ids); } }
    // Keep the strongest, but sample across the rest so orders/subsets we would otherwise never reach get tried.
    const top = out.slice(0, Math.ceil(limit / 2)), rest = this.shuffle(out.slice(Math.ceil(limit / 2))).slice(0, Math.floor(limit / 2));
    const modes = this.switchReady && this.enemyAffs.size ? ["switch", "sig", "off"] : ["sig", "off"];
    const cfgs = [...top, ...rest].flatMap((ids) => modes.map((rules) => ({ ids, rules })));
    if (this.lastGood && this.lastGood.ids.every((id) => byId[id])) cfgs.unshift(this.lastGood);
    return cfgs;
  }
  async applyCfg(cfg) {
    await this.applyLineup(cfg.ids);
    const key = cfg.rules + "|" + [...this.enemyAffs].sort().join();
    if (cfg.rules !== this.rulesMode || (cfg.rules === "switch" && key !== this.switchKey)) { this.rulesMode = cfg.rules; await this.authorRules(); this.switchKey = key; }
  }

  // ---------------------------------------------------------------- farming
  // The best lineup to farm `ladderCls` with, chosen by how lineups actually do (a bandit over a few candidates).
  ladderLineups(m, ladderCls) {
    const k = Math.min(this.size(m.user.tier), m.roster.length);
    const adv = (c) => (BEATS[c.cls] === ladderCls ? 2 : c.cls === ladderCls ? 1 : 0);
    const byAdv = [...m.roster].sort((a, b) => adv(b) - adv(a) || b.level - a.level);
    const byLevel = [...m.roster].sort((a, b) => b.level - a.level);
    const cands = [byAdv.slice(0, k), byLevel.slice(0, k), byAdv.slice(0, Math.max(1, k - 1)), byLevel.slice(0, Math.max(1, k - 1)), byAdv.slice(0, 1)].map((l) => l.map((c) => c.id));
    const seen = new Set();
    return cands.filter((ids) => { const key = ids.join(); if (seen.has(key)) return false; seen.add(key); return true; });
  }
  async runLadder(m, ladderCls) {
    const cands = this.ladderLineups(m, ladderCls);
    const key = (ids) => `ladder:${ladderCls}|${ids.join()}`;
    // Explore each candidate a few times, then exploit the best rate (re-exploring occasionally as levels change).
    const ids = cands.map((c) => ({ ids: c, r: this.rate(key(c), 0.5, 3), n: (this.bandit[key(c)] || { tries: 0 }).tries })).sort((a, b) => (a.n < 3 ? -1 : 0) - (b.n < 3 ? -1 : 0) || b.r - a.r)[0].ids;
    await this.applyLineup(ids);
    // --ladder-tier: use the lower-tier picker (POST /ladder/tier) like a sensible player would --
    // fight whichever tier has paid the most tokens per run so far (win rate x that tier's reward,
    // which is the tier number), trying each tier a few times first.
    let ladderTier = null;
    if (this.opts.ladderTier) {
      const tiers = Array.from({ length: m.user.tier }, (_, i) => i + 1);
      const scored = tiers.map((t) => ({ t, n: (this.bandit[`ltier:${ladderCls}:${t}`] || { tries: 0 }).tries, ev: this.rate(`ltier:${ladderCls}:${t}`, 0.5, 3) * t }));
      ladderTier = (scored.find((s) => s.n < 3) || scored.sort((a, b) => b.ev - a.ev)[0]).t;
      await this.api("/ladder/tier", "POST", { tier: ladderTier }).catch(() => {});
    }
    await this.tick();
    const r = await this.api("/ladder/streak/start", "POST", { cls: ladderCls }).catch((e) => ({ err: e.message }));
    this.stat.ladderRuns++;
    if (!r.err) {
      this.bump(key(ids), r.winner === "L");
      if (ladderTier) this.bump(`ltier:${ladderCls}:${ladderTier}`, r.winner === "L");
    }
    return r;
  }
  // Farm the token `tokenCls` for a while (or until `enough(m)`), by running the ladder that drops it.
  async farmTokens(tokenCls, maxTicks, enough) {
    const ladder = this.dropOf[tokenCls];
    for (let i = 0; i < maxTicks && this.ticks < this.maxTicks; i++) {
      let m = await this.me();
      if (enough(m)) return true;
      await this.runLadder(m, ladder);
    }
    return enough(await this.me());
  }
  // How the team has been doing on a token ladder overall (across every lineup tried), with a mild prior so untried ladders get explored.
  ladderRate(cls) {
    let tries = 0, wins = 0;
    for (const [k, b] of Object.entries(this.bandit)) if (k.startsWith("ladder:" + cls + "|")) { tries += b.tries; wins += b.wins; }
    return (wins + 1) / (tries + 2);
  }
  // Farm COIN: coin ladders spend tokens (tier's worth) and pay coin only on a win; token ladders make the tokens.
  async farmCoin(target, maxTicks) {
    for (let i = 0; i < maxTicks && this.ticks < this.maxTicks; i++) {
      let m = await this.me();
      if (m.user.coin >= target) return true;
      const cost = this.tokenCost(m.user.tier);
      const roles = Object.entries(COIN_ROLES).map(([role, tok]) => ({ role, tok, have: m.user[TOKEN_COL[tok]], r: this.rate(`role:${role}`, 0.5, 3) }));
      const ready = roles.filter((x) => x.have >= cost).sort((a, b) => b.r - a.r)[0];
      if (!ready) { // no tokens for any role: make some from whichever token ladder we actually WIN (not just our favourite role's)
        const want = roles.sort((a, b) => this.ladderRate(this.dropOf[b.tok]) - this.ladderRate(this.dropOf[a.tok]))[0];
        await this.runLadder(m, this.dropOf[want.tok]);
        continue;
      }
      const k = Math.min(this.size(m.user.tier), m.roster.length);
      await this.applyLineup([...m.roster].sort((a, b) => b.level - a.level).slice(0, k).map((c) => c.id));
      await this.tick();
      const r = await this.api("/ladder/coin/start", "POST", { role: ready.role }).catch((e) => ({ err: e.message }));
      this.stat.coinRuns++;
      if (!r.err) this.bump(`role:${ready.role}`, r.winner === "L");
    }
    return (await this.me()).user.coin >= target;
  }

  // The plan for a stalled boss (returns true if it spent ticks on a goal, false when every goal is met):
  //   1. every fighter in the lineup at level 11 (Tactics only work from 11),
  //   2. the counter-switch kit bought (enemy affinity + Switch + a 2nd rule slot, ~700 coin),
  //   3. still stuck after several sweeps: recruit a differently composed fighter (1000 coin).
  async pursueBossGoals(m, st) {
    // Would some fighter we could BUY beat this boss (by simulation)? Then that comes first -- ahead of levelling for Tactics or the switch kit.
    if (this.bossTeam && m.roster.length < 7) {
      const key = this.rosterKey(m);
      if (st.planKey !== key) { st.planKey = key; st.plan = this.pickRecruit(m); st.kitScore = this.switchScore(m); this.log(`  ~ plan at ${this.lastPos}: counter-switch kit ${Math.round(st.kitScore * 100)}% (700 coin) vs best recruit ${st.plan.aff} ${Math.round((st.plan.p || 0) * 100)}% (1000 coin)`); }
      // The kit is the cheaper route: take it if the simulation says it works; otherwise buy the fighter that does.
      this.recruitFirst = st.kitScore < 0.5 && !!(st.plan && st.plan.p >= 0.5);
      if (this.recruitFirst) {
        if (m.user.coin < this.T.NEW_FIGHTER_COST) { await this.farmCoin(this.T.NEW_FIGHTER_COST, 200); return true; }
        await this.recruitIfPossible(m); return true;
      }
    }
    if (!this.tacticsUnlocked(m)) {
      const target = this.levelTarget(m);
      if (!target) return false;
      for (const tok of (this.lacking(target, m).length ? this.lacking(target, m) : [target.cls === "Wark" ? "Magic" : target.cls])) {
        await this.farmTokens(tok, 120, (mm) => this.lacking(mm.roster.find((c) => c.id === target.id) || target, mm).length === 0);
      }
      await this.levelUps(await this.me());
      return true;
    }
    if (!this.switchReady && this.enemyAffs.size) {
      const before = (await this.me()).user.coin;
      if (before < 700) { await this.farmCoin(700, 150); return true; }
      await this.tactics(await this.me()); // buys the kit now that we can afford it
      return this.switchReady ? false : (await this.farmCoin(before + 1, 5), true);
    }
    if (st.sweeps >= 3 && this.wantsRecruit(m)) {
      if (m.user.coin < this.T.NEW_FIGHTER_COST) { await this.farmCoin(this.T.NEW_FIGHTER_COST, 200); return true; }
      await this.recruitIfPossible(m); return true;
    }
    return false;
  }

  // When a lineup search finds nothing, get stronger instead of giving up. Rotates between the ways to grow.
  async growth(m, block) {
    this.stat.growthBlocks++;
    // A boss keeps beating us and we can't counter-switch yet: earn the coin for the switch kit (~700) first.
    if (this.wantSwitch && !this.switchReady && this.tacticsUnlocked(m)) { await this.farmCoin(700, 200); return this.me(); }
    const mode = block % 3;
    // (1) get a new fighter: farm coin ladders up to the price, then recruit
    if ((mode === 0 || mode === 2) && this.wantsRecruit(m)) {
      await this.farmCoin(this.T.NEW_FIGHTER_COST, 220);
      return this.recruitIfPossible(await this.me());
    }
    // (2) level up the weakest fighter: farm the token it needs, then spend it
    const target = this.levelTarget(m);
    if (target) {
      for (const tok of (this.lacking(target, m).length ? this.lacking(target, m) : [target.cls === "Wark" ? "Magic" : target.cls])) {
        await this.farmTokens(tok, 90, (mm) => this.lacking(mm.roster.find((c) => c.id === target.id) || target, mm).length === 0);
      }
      return this.levelUps(await this.me());
    }
    return m;
  }

  // ---------------------------------------------------------------- Tier 1: a single fighter, grants, token farming
  async tier1Turn(m) {
    const T1 = this.tier1;
    if (!T1.started) { // the track locks in whoever is in slot 0 on the FIRST fight: it must be the starter
      const st = m.roster.find((c) => c.aff === this.starter) || m.roster[0];
      await this.field1(m, st); T1.started = true; T1.starterId = st.id;
      return { mode: "fight", note: "starter" };
    }
    const lvl = m.user.level;
    const entry = lvl < 10 ? this.egt.entryFor(this.starter, lvl) : null;
    // A level that carries a teammate grant grants it when ATTEMPTED (before the fight), win or lose.
    if (entry && entry.teammateGrant && !m.roster.some((c) => c.aff === entry.teammateGrant) && !T1.grantTried[lvl]) { T1.grantTried[lvl] = true; return { mode: "fight", note: `trigger the ${entry.teammateGrant} grant` }; }
    const oppAff = lvl === 10 ? this.egt.bossOpponentFor(this.starter) : entry.opponent;
    const enemy = { cls: this.harness.classOfAffinity(oppAff), aff: oppAff, boots: null, slot3: null, slot4: null, special: null, basicsOnly: true, level: lvl };
    const cap = this.cap(m);
    const now = m.roster.map((c) => ({ c, p: this.fightWinRate(c, c.level, enemy) })).sort((a, b) => b.p - a.p);
    if (now[0].p >= 0.2) { await this.field1(m, now[0].c); return { mode: "fight", note: `${now[0].c.aff} ${Math.round(now[0].p * 100)}%` }; }
    // Nobody wins now: who WOULD at the level cap, and can we farm what it needs?
    const atCap = m.roster.map((c) => ({ c, p: this.fightWinRate(c, cap, enemy) })).sort((a, b) => b.p - a.p);
    const fielderFor = (tok) => m.roster.map((r) => ({ r, p: this.ladderWinRate(r, this.dropOf[tok]) })).sort((x, y) => y.p - x.p).find((x) => x.p >= 0.1);
    const viable = atCap.filter((x) => x.p >= 0.25 && x.c.level < cap && this.lacking(x.c, m).every((k) => fielderFor(k)));
    if (viable.length) {
      const target = viable[0].c, lack = this.lacking(target, m);
      if (!lack.length) { await this.api(`/characters/${target.id}/levelup`, "POST"); this.stat.levelUps++; return { mode: "free", note: `${target.aff} -> L${target.level + 1}` }; }
      const f = fielderFor(lack[0]);
      await this.field1(m, f.r);
      return { mode: "farm", ladder: this.dropOf[lack[0]], note: `${lack[0]} tokens for ${target.aff}` };
    }
    // Nothing looks winnable: keep trying anyway with the best fighter (a low-odds fight still wins sometimes).
    await this.field1(m, now[0].c);
    return { mode: "fight", note: `long shot (${Math.round(now[0].p * 100)}%)` };
  }
  async field1(m, char) {
    if (char.slot_position === 0) return;
    const cur = m.roster.find((c) => c.slot_position === 0);
    if (cur) await this.api(`/characters/${cur.id}/activate`, "POST", { slotPosition: null });
    await this.api(`/characters/${char.id}/activate`, "POST", { slotPosition: 0 });
  }

  // ---------------------------------------------------------------- the main loop
  async campaign(isBoss = false, tier = 0) {
    this.tier = tier; // one attempt at the current campaign level; returns the response
    await this.tick();
    const r = await this.api("/campaign/attempt", "POST").catch((e) => ({ err: e.message }));
    if (!r.err) {
      this.attempts++; if (r.winner === "L") this.wins++;
      // Who does the boss field? (Scouting: the battle record lists both teams.) Feeds the counter-switch rules.
      if (isBoss && r.record && r.record.initial && r.record.initial.right) {
        for (const f of r.record.initial.right.bench) this.enemyAffs.add(f.aff);
        // Authored bosses (Tiers 2-4) are the same team every attempt, so once scouted we know their full kit and scripts.
        // Later bosses are generated fresh each attempt, so all we have is what the battle record shows (affinity, class, level).
        this.bossTeam = this.tier <= 4 ? this.GM["bosses.js"].bossTeamFor(this.tier)
          : r.record.initial.right.bench.map((f) => ({ cls: f.cls, aff: f.aff, level: f.level, boots: "Power", slot3: null, slot4: null, special: null }));
      }
    }
    return r;
  }
  async step() {
    let m = await this.me();
    const pos = `T${m.user.tier}L${m.user.level}`;
    const power = this.sumLevels(m) + m.roster.length * 100;
    if (pos !== this.lastPos) {
      this.milestones.push({ pos, tick: this.ticks });
      this.log(`[tick ${String(this.ticks).padStart(5)} | wins ${this.wins}/${this.attempts}] ${pos}  coin ${m.user.coin}  fighters ${m.roster.map((c) => c.level).join(",")}`);
      this.lastPos = pos; this.lastProgressTick = this.ticks; this.enemyAffs = new Set(); this.wantSwitch = false; this.bossTeam = null; this.recruitFirst = false;
    }
    if (power > this.lastPower) { this.lastPower = power; this.lastProgressTick = this.ticks; }
    if (this.stopTier && m.user.tier >= this.stopTier) return (this.done = `reached Tier ${m.user.tier}`);
    if (m.user.tier >= this.T.MAX_TIER && m.user.level === 10 && this.wins > 0 && this.completed) return (this.done = "campaign complete");
    if (this.ticks - this.lastProgressTick > 6000) return (this.done = `no progress for 6000 ticks at ${pos}`);

    if (m.user.tier === 1) {
      const t = await this.tier1Turn(m);
      if (t.mode === "free") return; // a free level-up costs no tick
      if (t.mode === "farm") { await this.tick(); await this.api("/ladder/streak/start", "POST", { cls: t.ladder }).catch(() => {}); this.stat.ladderRuns++; return; }
      const r = await this.campaign();
      if (r.err) return (this.done = `campaign refused at ${pos}: ${r.err}`);
      return;
    }

    // ---- Tier 2+ ----
    await this.loadouts(m);
    m = await this.recruitIfPossible(m);
    m = await this.levelUps(m);
    await this.tactics(m); m = await this.me();
    const st = (this.exp[pos] = this.exp[pos] || { i: 0, losses: 0, sweeps: 0, cfgs: null, key: "", goalTicks: 0 });
    this.desperate = st.sweeps >= 3;
    this.wantSwitch = m.user.level === 10 && st.sweeps >= 1 && this.enemyAffs.size > 0;
    // A boss has beaten a whole sweep of lineups: stop swinging and work toward what beating it needs, in order.
    if (m.user.level === 10 && st.sweeps >= 1 && st.goalTicks < 2500) {
      const t0 = this.ticks;
      if (await this.pursueBossGoals(m, st)) { st.goalTicks += this.ticks - t0; return; }
    }
    const rosterKey = this.rosterKey(m); // a new fighter changes what lineups exist
    if (!st.cfgs || st.key !== rosterKey) { st.cfgs = this.lineupCandidates(m); st.key = rosterKey; st.i = 0; st.losses = 0; }
    const cfg = st.cfgs[st.i % st.cfgs.length];
    await this.applyCfg(cfg);
    const r = await this.campaign(m.user.level === 10, m.user.tier);
    if (r.err) return (this.done = `campaign refused at ${pos}: ${r.err}`);
    if (r.winner === "L") {
      this.lastGood = cfg;
      if (m.user.tier >= this.T.MAX_TIER && m.user.level === 10) { this.completed = true; this.log(`*** the Tier ${m.user.tier} boss is beaten at tick ${this.ticks}`); }
      return;
    }
    st.losses++;
    if (st.losses >= 3) { // this lineup isn't working: next one; after a full sweep with no win, grow and try again
      st.losses = 0; st.i++;
      if (st.i % st.cfgs.length === 0) {
        st.sweeps++;
        this.log(`  ~ ${pos}: swept ${st.cfgs.length} lineups with no win -> growing (block ${st.sweeps})`);
        await this.growth(await this.me(), st.sweeps - 1);
        const after = await this.me(); st.cfgs = this.lineupCandidates(after); st.key = this.rosterKey(after); st.i = 0;
      }
    }
  }
  async play() {
    const password = crypto.randomBytes(12).toString("hex");
    await this.api("/signup", "POST", { username: `pbot_${crypto.randomBytes(4).toString("hex")}`, password });
    try {
      await this.api("/characters", "POST", { cls: this.harness.classOfAffinity(this.starter), aff: this.starter });
      while (this.ticks < this.maxTicks && !this.done) await this.step();
      if (!this.done) this.done = "tick budget used";
      return await this.summary();
    } finally {
      await this.api("/account/delete", "POST", { password }).catch(() => {}); // leave the dev DB as we found it
    }
  }
  async summary() {
    const m = await this.me();
    return {
      starter: this.starter, result: this.done, ticks: this.ticks, position: `T${m.user.tier}L${m.user.level}`, tier: m.user.tier, level: m.user.level,
      attempts: this.attempts, wins: this.wins, coin: m.user.coin, fighters: m.roster.map((c) => `${c.aff} L${c.level}${c.slot_position === null ? " (bench)" : ""}`),
      stats: this.stat, milestones: this.milestones,
    };
  }
}

async function run(opts) { return new PlayBot(opts).play(); }
module.exports = { PlayBot, run };

if (require.main === module) {
  const args = process.argv.slice(2);
  const get = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
  const json = args.includes("--json");
  run({ starter: get("starter", "Fire"), maxTicks: Number(get("ticks", 8000)), stopTier: Number(get("stop-tier", 0)), seed: Number(get("seed", 1)), ladderTier: args.includes("--ladder-tier"), log: json ? () => {} : console.log })
    .then((s) => {
      if (json) console.log(JSON.stringify(s));
      else console.log(`\nEND: ${s.result} -- ${s.position} after ${s.ticks} ticks (${s.wins}/${s.attempts} campaign wins), coin ${s.coin}\nfighters: ${s.fighters.join(" | ")}\nstats: ${JSON.stringify({ ...s.stats, purchases: s.stats.purchases.length })}`);
    })
    .catch((e) => { console.error(e); process.exit(1); });
}
