// Regression test for the offline single-player (GitHub Pages) build under docs/ -- exercises
// docs/js/localApi.js's whole route table against docs/game/bundle.js (the real game/*.js engine,
// concatenated for the browser -- see tools/build_singleplayer_bundle.js), inside a minimal faked
// browser environment (window/localStorage/URLSearchParams). This is the same "check(name, cond)"
// convention the rest of tests/ uses, just driving the local engine instead of a running HTTP
// server, since this build has no server to run.
//
// Run: node tools/build_singleplayer_bundle.js && node tests/singleplayer_test.js
// (also wired up as: npm run test:singleplayer)
const fs = require("fs");
const path = require("path");
const vm = require("vm");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

function freshBrowserGlobals(store = {}, quotaChars = Infinity) {
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { if (String(v).length > quotaChars) throw new Error("QuotaExceededError"); store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  const sandbox = { localStorage, window: { localStorage }, URLSearchParams };
  const bundleSrc = fs.readFileSync(path.join(__dirname, "..", "docs", "game", "bundle.js"), "utf8");
  const localApiSrc = fs.readFileSync(path.join(__dirname, "..", "docs", "js", "localApi.js"), "utf8");
  const stringsSrc = fs.readFileSync(path.join(__dirname, "..", "docs", "strings.js"), "utf8");
  // vm.runInNewContext gives each test its own globals -- no cross-contamination between the two
  // "saves" this file exercises (a fresh signup and an already-populated offline-catchup save).
  const vm = require("vm");
  vm.createContext(sandbox);
  vm.runInContext(stringsSrc, sandbox);
  vm.runInContext(bundleSrc, sandbox);
  vm.runInContext(localApiSrc, sandbox);
  const raw = sandbox.window.api;
  // Test setup convenience: recruiting a second character now costs 1000 coin and needs Tier 2, and most
  // tests just need a roster. So this wrapper funds a POST /characters (beyond the starter) for the call
  // and puts tier/coin straight back afterwards. The recruiting rule itself is tested against `api.raw`.
  const key = "pbbg_singleplayer_save_v1";
  const api = async (p, o) => {
    if (p === "/characters" && o && o.method === "POST" && key in store) {
      const v = JSON.parse(store[key]);
      if (v.characters && v.characters.length) {
        const { tier, coin } = v.user;
        v.user.tier = Math.max(tier, 2); v.user.coin = coin + 1000; store[key] = JSON.stringify(v);
        try { return await raw(p, o); } finally { const w = JSON.parse(store[key]); w.user.tier = tier; w.user.coin = coin; store[key] = JSON.stringify(w); }
      }
    }
    return raw(p, o);
  };
  api.raw = raw;
  api.modules = sandbox.window.GameModules;
  return api;
}

async function main() {
  // ---- Fresh save lifecycle: signup -> character creation -> campaign -> battle history/replay ----
  {
    const api = freshBrowserGlobals();
    await api("/me").then(() => check("no save yet -> /me rejects", false)).catch((e) => check("no save yet -> /me rejects", /No local save/.test(e.message), e.message));

    const signup = await api("/signup", { method: "POST", body: JSON.stringify({ username: "Playtester" }) });
    check("signup returns starting balances", signup.user.coin === 100 && signup.user.tier === 1, JSON.stringify(signup));

    const me0 = await api("/me");
    check("fresh save has no roster yet", me0.roster.length === 0);
    check("dev tools are always on in this build", me0.user.devToolsEnabled === true);

    const created = await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
    check("first character auto-activates into slot 0", created.character.slot_position === 0, JSON.stringify(created.character));

    const attempt1 = await api("/campaign/attempt", { method: "POST" });
    check("campaign attempt 1 resolves with a winner", attempt1.winner === "L" || attempt1.winner === "R", JSON.stringify(attempt1));
    check("Fire's early-track level 1 opponent is Nature", attempt1.opponentAff === "Nature", JSON.stringify(attempt1));

    const ringMs = Date.parse((await api("/me")).user.cooldown_ends_at) - Date.now();
    check("beta ring is 1 minute, not the real game's 3", ringMs > 50000 && ringMs <= 60000, String(ringMs));

    check("campaign level 1 enemy is level 1 (and replays record levels)", attempt1.record.initial.right.active.level === 1 && attempt1.record.initial.left.active.level === 1, JSON.stringify(attempt1.record.initial.right.active));
    const attempt2 = await api("/campaign/attempt", { method: "POST" });
    check("second attempt while on cooldown gets queued, not fought", attempt2.queued === true, JSON.stringify(attempt2));

    const battles = await api("/battles");
    check("battle history has exactly the one resolved fight", battles.battles.length === 1, JSON.stringify(battles));
    const detail = await api(`/battles/${battles.battles[0].id}`);
    check("battle detail carries a replayable record", Array.isArray(detail.battle.record.turns), JSON.stringify(detail.battle));

    const leaderboard = await api("/leaderboard");
    check("leaderboard is just this save, ranked #1", leaderboard.entries.length === 1 && leaderboard.entries[0].rank === 1, JSON.stringify(leaderboard));

    const chat1 = await api("/chat/messages");
    check("chat shows exactly one offline-notice system message", chat1.messages.length === 1 && chat1.messages[0].username === "System", JSON.stringify(chat1));
    const chat2 = await api("/chat/messages?sinceId=1");
    check("chat doesn't re-send the same system message on every poll", chat2.messages.length === 0, JSON.stringify(chat2));
    await api("/chat/messages", { method: "POST", body: JSON.stringify({ body: "hello?" }) })
      .then(() => check("posting to chat is rejected", false))
      .catch((e) => check("posting to chat is rejected", /other players/.test(e.message), e.message));

    await api("/market/orders", { method: "POST", body: JSON.stringify({ side: "buy", tokenType: "Magic", quantity: 1, price: 1 }) })
      .then(() => check("placing a market order is rejected", false))
      .catch((e) => check("placing a market order is rejected", /other players/.test(e.message), e.message));
    const book = await api("/market/book/Magic");
    check("market book is always empty (no counterparties)", book.buys.length === 0 && book.sells.length === 0 && book.lastTrade === null, JSON.stringify(book));

    const duelChallenges = await api("/duel/challenges");
    check("no one's challenged you and you haven't challenged anyone", duelChallenges.incoming.length === 0 && duelChallenges.outgoing.length === 0, JSON.stringify(duelChallenges));
    check("you're never in a live duel", duelChallenges.inDuel === false, JSON.stringify(duelChallenges));
    await api("/duel/battle")
      .then(() => check("there's no live duel to fetch", false))
      .catch((e) => check("there's no live duel to fetch", /No duel in progress/.test(e.message), e.message));
    await api("/duel/battle/action", { method: "POST", body: JSON.stringify({ actionId: "basic_own" }) })
      .then(() => check("a duel action is rejected", false))
      .catch((e) => check("a duel action is rejected", /No duel in progress/.test(e.message), e.message));
    await api("/duel/matchup/1")
      .then(() => check("checking a duel matchup is rejected", false))
      .catch((e) => check("checking a duel matchup is rejected", /real opponent/.test(e.message), e.message));
    await api("/duel/challenges", { method: "POST", body: JSON.stringify({ targetUserId: 1, characterIds: [1] }) })
      .then(() => check("sending a duel challenge is rejected", false))
      .catch((e) => check("sending a duel challenge is rejected", /real opponent/.test(e.message), e.message));

    await api("/dev/reset-cooldown", { method: "POST" });
    const meReady = await api("/me");
    check("dev reset-cooldown actually clears the ring", !meReady.user.cooldown_ends_at, JSON.stringify(meReady.user));

    const wipe = await api("/account/delete", { method: "POST" });
    check("account/delete reports ok", wipe.ok === true);
    await api("/me").then(() => check("save is actually gone after reset", false)).catch((e) => check("save is actually gone after reset", /No local save/.test(e.message)));
  }

  // ---- Concurrent polls must not lose updates: a queued campaign whose ring has already ended
  // fires exactly once and stays fired when /me, /battles and /ladder/streak/status all race,
  // the way the dashboard's refreshAll() calls them. ----
  {
    const store = {};
    const api = freshBrowserGlobals(store);
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "Racer" }) });
    await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
    const key = "pbbg_singleplayer_save_v1";
    const save = JSON.parse(store[key]);
    save.user.cooldown_ends_at = new Date(Date.now() - 1000).toISOString();
    save.user.queued_action_json = JSON.stringify({ kind: "campaign", cls: null });
    store[key] = JSON.stringify(save);

    await Promise.all([api("/me"), api("/battles"), api("/ladder/streak/status")]);
    const after = await api("/battles");
    check("queued campaign auto-fires once and survives concurrent polls", after.battles.length === 1, JSON.stringify(after.battles.length));
    const meAfter = await api("/me");
    check("auto-fired campaign advanced progress and cleared the queue", meAfter.user.level === 2 && !meAfter.user.queued_action_json, JSON.stringify(meAfter.user));
  }

  // ---- Idle-game repeat: picking Campaign keeps re-attempting it every ring until Stop ----
  {
    const store = {};
    const api = freshBrowserGlobals(store);
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "Idler" }) });
    await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
    const key = "pbbg_singleplayer_save_v1";
    const expireRing = () => { const sv = JSON.parse(store[key]); sv.user.cooldown_ends_at = new Date(Date.now() - 1000).toISOString(); store[key] = JSON.stringify(sv); };

    await api("/campaign/attempt", { method: "POST" });
    const meRepeat = await api("/me");
    check("clicking Campaign leaves it as the repeat action", meRepeat.user.cooldown.repeat && meRepeat.user.cooldown.repeat.kind === "campaign", JSON.stringify(meRepeat.user.cooldown));
    expireRing(); await api("/me");
    expireRing(); await api("/me");
    check("repeat re-fires every ring end without another click", (await api("/battles")).battles.length === 3, String((await api("/battles")).battles.length));
    check("repeat is still active after firing", !!(await api("/me")).user.cooldown.repeat);

    await api("/repeat/stop", { method: "POST" });
    expireRing(); await api("/me");
    check("after Stop nothing fires on its own", (await api("/battles")).battles.length === 3);

    await api("/dev/reset-cooldown", { method: "POST" });
    await api("/campaign/attempt", { method: "POST" });
    await api("/dev/reset-cooldown", { method: "POST" });
    check("dev reset-cooldown also clears the repeat", !(await api("/me")).user.cooldown.repeat);
  }

  // ---- Enemy level runs continuously across tiers (Tier 2 Level 3 = 13), not reset per tier ----
  {
    const store = {};
    const api = freshBrowserGlobals(store);
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "Climber" }) });
    await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
    await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Smash" }) });
    const key = "pbbg_singleplayer_save_v1";
    const sv = JSON.parse(store[key]);
    sv.user.tier = 2; sv.user.level = 3; sv.characters[1].slot_position = 1;
    store[key] = JSON.stringify(sv);
    const t2 = await api("/campaign/attempt", { method: "POST" });
    check("Tier 2 Level 3 enemies are level 13", t2.record.initial.right.active.level === 13, JSON.stringify(t2.record.initial.right.active));
  }

  // ---- Player characters strictly follow their Tactics (default: always Slot 1) -- no voluntary
  // switching from the NPC heuristic scorer. Runs many 2v2s through the same setup builder shape
  // localApi uses (tacticsRules always attached) and checks the player side never switches. ----
  {
    const { modules } = freshBrowserGlobals();
    const { runBattle } = modules["battleEngine.js"];
    const { generateCampaignTeam } = modules["rosterGenerator.js"];
    const { evaluateCondition } = modules["tactics.js"];
    let voluntarySwitches = 0;
    for (let i = 0; i < 40; i++) {
      const teamL = [
        { cls: "Magic", aff: "Fire", boots: "Power", slot3: null, slot4: null, special: null, level: 1, isPlayerCharacter: true, tacticsRules: { rules: [], fallback: { type: "slot1" } } },
        { cls: "Melee", aff: "Smash", boots: "Power", slot3: null, slot4: null, special: null, level: 1, isPlayerCharacter: true, tacticsRules: { rules: [], fallback: { type: "slot1" } } },
      ];
      const result = runBattle(teamL, generateCampaignTeam(2));
      voluntarySwitches += result.log.filter((l) => /^L switches to/.test(l)).length;
    }
    check("player characters never switch on their own without Tactics", voluntarySwitches === 0, String(voluntarySwitches));
    const self = { hp: 200, maxHp: 1000, mana: 10, maxMana: 100, aff: "Fire", chilled: false };
    const enemy = { hp: 900, maxHp: 1000, mana: 50, maxMana: 100, aff: "Water", chilled: true };
    const ctx = { self, enemy, pairedActionManaCost: 20 };
    check("evaluateCondition: self_hp_below", evaluateCondition({ type: "self_hp_below", value: 30 }, ctx) === true);
    check("evaluateCondition: enemy_hp_below (not met)", evaluateCondition({ type: "enemy_hp_below", value: 30 }, ctx) === false);
    check("evaluateCondition: self_mana_available (not enough)", evaluateCondition({ type: "self_mana_available" }, ctx) === false);
    check("evaluateCondition: enemy_status_present", evaluateCondition({ type: "enemy_status_present", value: "chilled" }, ctx) === true);
    check("evaluateCondition: enemy_affinity_is", evaluateCondition({ type: "enemy_affinity_is", value: "Water" }, ctx) === true);
    check("evaluateCondition: unknown type fails closed", evaluateCondition({ type: "nope" }, ctx) === false);
  }

  // ---- Ladder opponents level with the tier: T1 = 1, T2 = 10, T3 = 20 ----
  {
    const store = {};
    const api = freshBrowserGlobals(store);
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "Ladderer" }) });
    for (const [aff, slot] of [["Fire", 0], ["Smash", 1], ["Bow", 2]]) await api("/characters", { method: "POST", body: JSON.stringify({ cls: { Fire: "Magic", Smash: "Melee", Bow: "Ranged" }[aff], aff }) });
    const key = "pbbg_singleplayer_save_v1";
    for (const [tier, expected] of [[1, 1], [2, 10], [3, 20]]) {
      const sv = JSON.parse(store[key]);
      sv.user.tier = tier; sv.user.cooldown_ends_at = null; sv.user.queued_action_json = null; sv.ladderStreak = null;
      sv.characters.forEach((c, i) => { c.slot_position = i < tier ? i : null; });
      store[key] = JSON.stringify(sv);
      const r = await api("/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Magic" }) });
      check(`Tier ${tier} ladder opponent is level ${expected}`, r.record.initial.right.active.level === expected, JSON.stringify(r.record.initial.right.active));
    }

    // Ladder tier picker: a Tier 3 player can fight the Tier 1 ladder, at Tier 1's size/level/rewards.
    const fresh = () => { const sv = JSON.parse(store[key]); sv.user.cooldown_ends_at = null; sv.user.queued_action_json = null; sv.ladderStreak = null; store[key] = JSON.stringify(sv); };
    const tierRejected = await api("/ladder/tier", { method: "POST", body: JSON.stringify({ tier: 4 }) }).then(() => false).catch(() => true);
    check("a ladder tier above your current tier is rejected", tierRejected);
    await api("/ladder/tier", { method: "POST", body: JSON.stringify({ tier: 1 }) });
    check("/me reports the chosen lower ladder tier", (await api("/me")).user.ladderTier === 1);
    fresh();
    const low = await api("/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Magic" }) });
    check("a lower-tier ladder fights that tier's opponent level", low.record.initial.right.active.level === 1, JSON.stringify(low.record.initial.right.active));
    check("a lower-tier ladder uses that tier's team size", low.record.initial.left.bench.length === 1, `bench=${low.record.initial.left.bench.length}`);
    check("a lower-tier ladder win pays that tier's reward", low.winner !== "L" || low.tokensAwarded === 1, `tokens=${low.tokensAwarded}`);
    // Coin ladders follow the same choice (at that tier's cost/payout), but never below Tier 2.
    const coinRun = async (ladderTier) => {
      const sv = JSON.parse(store[key]); sv.user.melee_tokens = 100; store[key] = JSON.stringify(sv);
      await api("/ladder/tier", { method: "POST", body: JSON.stringify({ tier: ladderTier }) });
      fresh();
      return api("/ladder/coin/start", { method: "POST", body: JSON.stringify({ role: "Stall" }) });
    };
    const c2 = await coinRun(2);
    check("a lower-tier coin run costs that tier's tokens", c2.tokensSpent === 2, `spent=${c2.tokensSpent}`);
    check("a lower-tier coin run fights that tier's team size", c2.record.initial.left.bench.length === 2, `bench=${c2.record.initial.left.bench.length}`);
    const c1 = await coinRun(1);
    check("a Tier 1 ladder choice runs coin ladders at Tier 2 (their minimum)", c1.tokensSpent === 2 && c1.record.initial.left.bench.length === 2, `spent=${c1.tokensSpent} bench=${c1.record.initial.left.bench.length}`);
    const c3 = await coinRun(3);
    check("at your current tier, coin runs cost your current tier's tokens", c3.tokensSpent === 3, `spent=${c3.tokensSpent}`);

    await api("/ladder/tier", { method: "POST", body: JSON.stringify({ tier: 3 }) });
    check("picking your current tier clears the choice", JSON.parse(store[key]).user.ladder_tier === null && (await api("/me")).user.ladderTier === 3);
  }

  // ---- Bank/Push is FROZEN (owner's call: built but not properly implemented yet) -- every ladder
  // win pays out and ends immediately regardless of level, and Ladder Policy stays refused. The
  // original "picking another action while a decision is pending banks it" behavior can't be
  // exercised while frozen (no decision ever opens to pend); restore/extend that coverage once
  // bankPushUnlocked (localApi.js) goes back to its real level-51 check. ----
  {
    const store51 = {};
    const key51 = "pbbg_singleplayer_save_v1";
    const api = freshBrowserGlobals(store51);
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "Switcher" }) });
    await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Ranged", aff: "Bow" }) });
    const belowWin = await (async () => { for (let i = 0; i < 30; i++) { await api("/dev/reset-cooldown", { method: "POST" }); const r = await api("/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Ranged" }) }); if (r.winner === "L") return r; } return null; })();
    check("below level 51 a ladder win pays out but opens no Bank/Push decision", belowWin && belowWin.tokensAwarded > 0 && belowWin.streak === null, JSON.stringify(belowWin && belowWin.streak));
    const meDrop = (await api("/me")).user;
    check("the Ranged ladder drops MAGIC tokens (the class it counters), not its own", meDrop.magic_tokens > 0 && meDrop.ranged_tokens === 0 && belowWin.tokenType === "Magic", JSON.stringify({ m: meDrop.magic_tokens, r: meDrop.ranged_tokens, t: belowWin.tokenType }));
    await api("/ladder/policies/unlock", { method: "POST" }).then(() => check("policy unlock is refused below level 51", false)).catch((e) => check("policy unlock is refused below level 51", /level 51/.test(e.message), e.message));
    { const sv = JSON.parse(store51[key51]); sv.characters.forEach((c) => { c.level = 51; }); store51[key51] = JSON.stringify(sv); }
    const aboveWin = await (async () => { for (let i = 0; i < 30; i++) { await api("/dev/reset-cooldown", { method: "POST" }); const r = await api("/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Ranged" }) }); if (r.winner === "L") return r; } return null; })();
    check("even at level 51, Bank/Push stays frozen -- a win still just pays out and ends", aboveWin && aboveWin.tokensAwarded > 0 && aboveWin.streak === null, JSON.stringify(aboveWin && aboveWin.streak));
    await api("/ladder/policies/unlock", { method: "POST" }).then(() => check("policy unlock stays refused at level 51 while frozen", false)).catch((e) => check("policy unlock stays refused at level 51 while frozen", /level 51/.test(e.message), e.message));
  }

  // ---- The save must never fail to write because replays piled up (localStorage is ~5 MB) ----
  {
    const capped = freshBrowserGlobals({});
    await capped("/signup", { method: "POST", body: JSON.stringify({ username: "Hoarder" }) });
    await capped("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
    for (let i = 0; i < 60; i++) { await capped("/dev/reset-cooldown", { method: "POST" }); await capped("/campaign/attempt", { method: "POST" }); await capped("/repeat/stop", { method: "POST" }); }
    const list = (await capped("/battles")).battles;
    check("stored battle history is capped at 50 (newest kept)", list.length === 50 && list[0].id === 60, list.length + " / top id " + (list[0] && list[0].id));

    const store = {};
    const tight = freshBrowserGlobals(store, 300000);
    let failure = null;
    try {
      await tight("/signup", { method: "POST", body: JSON.stringify({ username: "Cramped" }) });
      await tight("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
      for (let i = 0; i < 40; i++) { await tight("/dev/reset-cooldown", { method: "POST" }); await tight("/campaign/attempt", { method: "POST" }); await tight("/repeat/stop", { method: "POST" }); }
    } catch (e) { failure = e.message; }
    check("saving keeps working when localStorage runs out of room (oldest replays are dropped)", failure === null, String(failure));
    const kept = failure === null ? (await tight("/battles")).battles : [];
    check("...and the newest battle survives the trim", kept.length > 0 && kept[0].id === 40, kept.length + " kept");
    check("...while progress is untouched", failure === null && (await tight("/me")).user.campaign_levels_beaten >= 1);
  }

  // ---- Coin ladders (coin-economy-spec.md): tokens spent on ENTRY, coin only on a WIN, ticks shared ----
  {
    const key = "pbbg_singleplayer_save_v1";
    const setup = async (username, mutate) => {
      const store = {};
      const api = freshBrowserGlobals(store);
      await api("/signup", { method: "POST", body: JSON.stringify({ username }) });
      await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
      await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Smash" }) });
      const sv = JSON.parse(store[key]);
      sv.user.tier = 2; sv.characters[1].slot_position = 1;
      mutate(sv);
      store[key] = JSON.stringify(sv);
      return { api, store, edit: (fn) => { const v = JSON.parse(store[key]); fn(v); store[key] = JSON.stringify(v); } };
    };
    const { tokenCost, coinPayout, generateCoinLadderTeam, COIN_LADDERS } = freshBrowserGlobals().modules["coinLadders.js"];
    const { streakReward } = freshBrowserGlobals().modules["ladderStreaks.js"];

    // The locked rule: a coin run costs exactly what one token run yields (read from one source).
    check("coin run token cost equals a token run's yield at every tier", [1, 2, 3, 4, 5].every((t) => tokenCost(t) === streakReward(t, 1)));
    check("all three coin ladders eat a different token", new Set(Object.values(COIN_LADDERS).map((d) => d.token)).size === 3);

    // Role teams stay on-role and role-themed.
    const roleOk = Object.entries(COIN_LADDERS).every(([role, def]) => {
      for (let i = 0; i < 20; i++) {
        const team = generateCoinLadderTeam(role, 3);
        if (team.length !== 3 || !team.every((m) => def.affinities.includes(m.aff) && m.boots === def.boots)) return false;
      }
      const t2 = generateCoinLadderTeam(role, 2);
      return t2.length === 2 && t2.every((m) => def.affinities.includes(m.aff));
    });
    check("coin ladder teams are role-locked (affinities + boots) and sized to the tier", roleOk);
    const t5 = generateCoinLadderTeam("Stall", 5);
    check("Tier 5 role teams fill the extra slots from outside the role", t5.length === 5 && t5.filter((m) => COIN_LADDERS.Stall.affinities.includes(m.aff)).length === 3);

    // Blocked below Tier 2, and without tokens.
    const t1 = await setup("CoinTier1", (sv) => { sv.user.tier = 1; sv.characters[1].slot_position = null; sv.user.melee_tokens = 50; });
    await t1.api("/ladder/coin/start", { method: "POST", body: JSON.stringify({ role: "Stall" }) }).then(() => check("coin ladder is refused below Tier 2", false)).catch((e) => check("coin ladder is refused below Tier 2", /Tier 2/.test(e.message), e.message));

    const broke = await setup("CoinBroke", (sv) => { sv.user.melee_tokens = 0; });
    await broke.api("/ladder/coin/start", { method: "POST", body: JSON.stringify({ role: "Stall" }) }).then(() => check("a coin run is blocked without tokens", false)).catch((e) => check("a coin run is blocked without tokens", /costs 2 Melee tokens/.test(e.message), e.message));
    check("...and a blocked run started nothing (no battle, no ring)", (await broke.api("/battles")).battles.length === 0 && !(await broke.api("/me")).user.cooldown_ends_at);

    // Tokens are consumed on a LOSS and coin is NOT paid; on a WIN coin is paid.
    const weak = await setup("CoinLoser", (sv) => { sv.user.melee_tokens = 10; });
    let lost = null;
    for (let i = 0; i < 6 && !lost; i++) {
      await weak.api("/dev/reset-cooldown", { method: "POST" });
      const before = (await weak.api("/me")).user;
      const r = await weak.api("/ladder/coin/start", { method: "POST", body: JSON.stringify({ role: "Stall" }) });
      const after = (await weak.api("/me")).user;
      check("a coin run spends exactly tokenCost tokens on entry", before.melee_tokens - after.melee_tokens === tokenCost(2), before.melee_tokens + " -> " + after.melee_tokens);
      if (r.winner !== "L") lost = { r, before, after };
    }
    check("a LOSING coin run still cost the tokens and paid no coin", lost && lost.r.coinAwarded === 0 && lost.after.coin === lost.before.coin && lost.after.melee_tokens === lost.before.melee_tokens - 2, JSON.stringify(lost && { c: lost.r.coinAwarded, b: lost.before.coin, a: lost.after.coin }));

    const strong = await setup("CoinWinner", (sv) => { sv.user.magic_tokens = 10; sv.characters.forEach((c) => { c.level = 200; }); });
    await strong.api("/dev/reset-cooldown", { method: "POST" });
    const beforeWin = (await strong.api("/me")).user;
    const won = await strong.api("/ladder/coin/start", { method: "POST", body: JSON.stringify({ role: "Speedster" }) });
    const afterWin = (await strong.api("/me")).user;
    check("a WINNING coin run pays coinPayout and spends the token", won.winner === "L" && won.coinAwarded === coinPayout("Speedster", 2) && afterWin.coin === beforeWin.coin + won.coinAwarded && afterWin.magic_tokens === beforeWin.magic_tokens - 2, JSON.stringify({ w: won.winner, c: won.coinAwarded, ct: afterWin.coin - beforeWin.coin, t: afterWin.magic_tokens }));

    // Ticks: mid-ring the run QUEUES (no tokens spent) and fires when the ring ends.
    const queuedCheck = await setup("CoinTicks", (sv) => { sv.user.ranged_tokens = 10; sv.characters.forEach((c) => { c.level = 200; }); });
    await queuedCheck.api("/ladder/coin/start", { method: "POST", body: JSON.stringify({ role: "Breaker" }) });
    const midRing = await queuedCheck.api("/ladder/coin/start", { method: "POST", body: JSON.stringify({ role: "Breaker" }) });
    check("a coin run clicked during the ring is queued, not fired, and spends no tokens", midRing.queued === true && (await queuedCheck.api("/me")).user.ranged_tokens === 10 - 2 && (await queuedCheck.api("/battles")).battles.length === 1);
    queuedCheck.edit((sv) => { sv.user.cooldown_ends_at = new Date(Date.now() - 1000).toISOString(); });
    await queuedCheck.api("/me");
    check("...then fires (and spends tokens) once the ring ends, and keeps repeating", (await queuedCheck.api("/battles")).battles.length === 2 && (await queuedCheck.api("/me")).user.ranged_tokens === 10 - 4 && (await queuedCheck.api("/me")).user.cooldown.repeat.kind === "coin");

    // Repeat stops itself when tokens run out, leaving a notice; a later action clears it.
    const runsOut = await setup("CoinRunsOut", (sv) => { sv.user.melee_tokens = 2; sv.characters.forEach((c) => { c.level = 200; }); });
    await runsOut.api("/ladder/coin/start", { method: "POST", body: JSON.stringify({ role: "Stall" }) }); // spends the last 2
    runsOut.edit((sv) => { sv.user.cooldown_ends_at = new Date(Date.now() - 1000).toISOString(); });
    const stopped = (await runsOut.api("/me")).user;
    check("the repeat stops itself when tokens run out, with a notice", !stopped.cooldown.repeat && stopped.cooldown.notice && stopped.cooldown.notice.reason === "tokens" && stopped.cooldown.notice.need === 2 && (await runsOut.api("/battles")).battles.length === 1, JSON.stringify(stopped.cooldown));
    await runsOut.api("/repeat/stop", { method: "POST" });
    check("Stop clears the notice", (await runsOut.api("/me")).user.cooldown.notice === null);

    // Manual battles: tokens spent when it starts (forfeiting still costs them), coin only on a win.
    const manual = await setup("CoinManual", (sv) => { sv.user.melee_tokens = 4; });
    const started = await manual.api("/battle/manual/start", { method: "POST", body: JSON.stringify({ mode: "coin", cls: "Stall" }) });
    check("a manual coin run spends the tokens at the start", !!started.state && (await manual.api("/me")).user.melee_tokens === 2);
    await manual.api("/battle/manual/forfeit", { method: "POST" });
    check("forfeiting a manual coin run refunds nothing and pays nothing", (await manual.api("/me")).user.melee_tokens === 2 && (await manual.api("/me")).user.coin === 100);
  }

  // ---- Deeper systems: leveling/tokens, ladder streaks, tactics, manual battle ----
  {
    const api = freshBrowserGlobals();
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "Tester2" }) });
    const created = await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Ranged", aff: "Bow" }) });
    await api("/dev/reset-cooldown", { method: "POST" });

    for (let i = 0; i < 3; i++) {
      await api("/campaign/attempt", { method: "POST" });
      await api("/dev/reset-cooldown", { method: "POST" });
    }
    const meAfter3 = await api("/me");
    const lastBattle = (await api("/battles")).battles[0];
    const lastRecord = (await api(`/battles/${lastBattle.id}`)).battle.record;
    check("campaign enemy level equals the campaign level it was fought at", lastRecord.initial.right.active.level === 3, JSON.stringify(lastRecord.initial.right.active));
    check("3 campaign wins raise campaign_levels_beaten to 3", meAfter3.user.campaign_levels_beaten === 3, JSON.stringify(meAfter3.user));

    const streakStart = await api("/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Ranged" }) });
    check("ladder streak start resolves with a winner", streakStart.winner === "L" || streakStart.winner === "R", JSON.stringify(streakStart));
    if (streakStart.streak) {
      const decide = await api("/ladder/streak/decide", { method: "POST", body: JSON.stringify({ action: "bank" }) });
      check("banking a streak clears it", decide.streak === null, JSON.stringify(decide));
    }
    await api("/dev/reset-cooldown", { method: "POST" });

    const charId = created.character.id;
    const loadout = await api(`/characters/${charId}/loadout`, { method: "POST", body: JSON.stringify({ boots: "Fast" }) });
    check("loadout change persists", loadout.character.boots === "Fast", JSON.stringify(loadout.character));

    const tacticsCatalog = await api("/tactics/catalog");
    check("tactics catalog exposes all 6 condition types", tacticsCatalog.conditions.length === 6, JSON.stringify(tacticsCatalog.conditions));

    const manualStart = await api("/battle/manual/start", { method: "POST", body: JSON.stringify({ mode: "campaign" }) });
    check("manual battle starts on turn 1 with at least one legal move", manualStart.state.turnNum === 1 && manualStart.state.legalActions.moves.length >= 1, JSON.stringify(manualStart.state));
    const manualState = await api("/battle/manual/state");
    check("manual battle state is fetchable mid-fight", !!manualState.state);
    await api("/battle/manual/forfeit", { method: "POST" });
    await api("/battle/manual/state").then(() => check("forfeited manual battle has no session left", false)).catch((e) => check("forfeited manual battle has no session left", /No manual battle/.test(e.message)));
    await api("/dev/reset-cooldown", { method: "POST" });

    const abilities = await api("/ability-options/Ranged/Bow");
    check("ability options resolve for a valid class/affinity pair", !!abilities.options.slot1, JSON.stringify(abilities.options));
    await api("/ability-options/Ranged/Water")
      .then(() => check("ability options reject an invalid class/affinity pair", false))
      .catch((e) => check("ability options reject an invalid class/affinity pair", /Invalid class\/affinity/.test(e.message)));

    const presets = await api("/ai-presets");
    check("ai-presets exposes all 12 evolved presets", presets.presets.length === 12, presets.presets.length);
  }

  // ---- Character names + Tactics' switch-to-a-CHARACTER rules ----
  {
    const key = "pbbg_singleplayer_save_v1";
    const store = {};
    const api = freshBrowserGlobals(store);
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "NameTester" }) });
    const a = (await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) })).character;
    const b = (await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Smash" }) })).character;
    const edit = (fn) => { const v = JSON.parse(store[key]); fn(v); store[key] = JSON.stringify(v); };
    const rename = (id, name) => api(`/characters/${id}/name`, { method: "PUT", body: JSON.stringify({ name }) });

    check("a new character has no custom name", a.name === null);
    check("renaming trims and collapses whitespace", (await rename(a.id, "  Big   Bob ")).character.name === "Big Bob");
    check("the new name persists in the roster", (await api("/characters")).characters.find((c) => c.id === a.id).name === "Big Bob");
    await rename(a.id, "x".repeat(21)).then(() => check("a name over 20 characters is rejected", false)).catch((e) => check("a name over 20 characters is rejected", /at most 20/.test(e.message), e.message));
    await rename(a.id, "<b>hi</b>").then(() => check("markup characters in a name are rejected", false)).catch((e) => check("markup characters in a name are rejected", /aren't allowed/.test(e.message), e.message));
    check("an empty name clears back to no custom name", (await rename(a.id, "   ")).character.name === null);
    await rename(9999, "Ghost").then(() => check("renaming an unknown character is rejected", false)).catch((e) => check("renaming an unknown character is rejected", /not found/i.test(e.message), e.message));

    // Switch rules name a character (by id), not a roster position.
    edit((v) => {
      v.characters.forEach((c) => { c.level = 11; });
      v.user.tactics_unlocks_json = JSON.stringify({ conditions: [], actions: ["switch"], ruleSlots: 1, fallbackConfigurable: false });
    });
    const cond = { type: "self_hp_below", value: 50 };
    const putRule = (id, targetCharacterId) => api(`/characters/${id}/tactics`, { method: "PUT", body: JSON.stringify({ rules: [{ condition: cond, action: { type: "switch", targetCharacterId } }], fallback: { type: "slot1" } }) });
    edit((v) => { v.user.tactics_unlocks_json = JSON.stringify({ conditions: ["self_hp_below"], actions: ["switch"], ruleSlots: 1, fallbackConfigurable: false }); });
    check("a switch rule targeting a teammate's id saves", (await putRule(a.id, b.id)).tactics.rules[0].action.targetCharacterId === b.id);
    await putRule(a.id, a.id).then(() => check("a switch rule can't target the character itself", false)).catch((e) => check("a switch rule can't target the character itself", /another one of your characters/.test(e.message), e.message));
    await putRule(a.id, 9999).then(() => check("a switch rule can't target a nonexistent character", false)).catch((e) => check("a switch rule can't target a nonexistent character", /another one of your characters/.test(e.message), e.message));
    await putRule(a.id, null).then(() => check("a switch rule with no target is rejected", false)).catch((e) => check("a switch rule with no target is rejected", /target character/.test(e.message), e.message));

    // A rule saved before this change ({targetSlot}) is upgraded to the character in that slot on read.
    edit((v) => {
      v.characters.find((c) => c.id === a.id).tactics_json = JSON.stringify({ rules: [{ condition: cond, action: { type: "switch", targetSlot: 1 } }], fallback: { type: "slot1" } });
      v.characters.find((c) => c.id === b.id).slot_position = 1;
    });
    const upgraded = (await api(`/characters/${a.id}/tactics`)).tactics.rules[0].action;
    check("a legacy position-based switch rule is upgraded to the character in that slot", upgraded.targetCharacterId === b.id && upgraded.targetSlot === undefined, JSON.stringify(upgraded));

    // Engine: the switch follows the character even when the team is arranged differently.
    const bm = freshBrowserGlobals().modules;
    const { instantiateSide, computeSwitchTargets } = bm["battleEngine.js"];
    const { chooseTacticsAction } = bm["tactics.js"];
    const setup = (id, aff) => ({ charId: id, cls: "Melee", aff, boots: "Power", level: 11, isPlayerCharacter: true });
    const pickFor = (order) => {
      const team = instantiateSide(order);
      const opp = instantiateSide([{ cls: "Ranged", aff: "Bow", boots: "Power", level: 1 }])[0];
      const me = team[0]; me.hp = 1; // well under 50%
      return chooseTacticsAction(me, opp, null, computeSwitchTargets(team, 0), { rules: [{ condition: cond, action: { type: "switch", targetCharacterId: 22 } }], fallback: { type: "slot1" } });
    };
    const first = pickFor([setup(11, "Slash"), setup(22, "Smash"), setup(33, "Stab")]);
    const rearranged = pickFor([setup(11, "Slash"), setup(33, "Stab"), setup(22, "Smash")]);
    check("computeSwitchTargets exposes each teammate's character id", first.charId === 22, JSON.stringify(first));
    check("the switch picks the named character at its position in the team", first.targetIndex === 1 && rearranged.targetIndex === 2, first.targetIndex + "/" + rearranged.targetIndex);
    const missing = (() => {
      const team = instantiateSide([setup(11, "Slash"), setup(33, "Stab")]);
      const opp = instantiateSide([{ cls: "Ranged", aff: "Bow", boots: "Power", level: 1 }])[0];
      team[0].hp = 1;
      return chooseTacticsAction(team[0], opp, null, computeSwitchTargets(team, 0), { rules: [{ condition: cond, action: { type: "switch", targetCharacterId: 22 } }], fallback: { type: "slot1" } });
    })();
    check("a switch whose character isn't on this battle's team is skipped (falls back to Slot 1)", missing.id === "basic_own", JSON.stringify(missing));
  }

  // ---- Team slots: saved presets of a whole team + each character's tactics ----
  {
    const key = "pbbg_singleplayer_save_v1";
    const store = {};
    const api = freshBrowserGlobals(store);
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "TeamTester" }) });
    const a = (await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) })).character;
    const b = (await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Smash" }) })).character;
    const edit = (fn) => { const v = JSON.parse(store[key]); fn(v); store[key] = JSON.stringify(v); };
    const chars = async () => (await api("/characters")).characters;
    const post = (p, body) => api(p, { method: "POST", body: JSON.stringify(body || {}) });
    edit((v) => { v.user.tier = 2; v.characters.forEach((c) => { c.level = 11; }); v.characters[1].slot_position = 1; v.user.tactics_unlocks_json = JSON.stringify({ conditions: ["self_hp_below"], actions: ["switch"], ruleSlots: 1, fallbackConfigurable: false }); });
    const rule = (target) => ({ rules: [{ condition: { type: "self_hp_below", value: 50 }, action: { type: "switch", targetCharacterId: target } }], fallback: { type: "slot1" } });

    // An existing save gets its first team lazily, holding the current roster.
    let t = (await api("/teams")).teams;
    check("an account starts with one active team holding the current roster", t.length === 1 && t[0].active && t[0].name === "Team 1" && t[0].size === 2, JSON.stringify(t));

    // Author tactics in Team 1.
    await api(`/characters/${a.id}/tactics`, { method: "PUT", body: JSON.stringify(rule(b.id)) });

    // A new team is EMPTY, isn't activated, and has a default name.
    t = (await post("/teams")).teams;
    const team2 = t.find((x) => !x.active);
    check("a new team is created inactive, empty and numbered", t.length === 2 && team2.name === "Team 2" && team2.size === 0, JSON.stringify(t));

    // Activating it benches everybody and gives blank tactics; Team 1 keeps its own.
    t = (await post(`/teams/${team2.id}/activate`)).teams;
    let cs = await chars();
    check("activating an empty team benches every character", t.find((x) => x.id === team2.id).active && !t.find((x) => x.name === "Team 1").active && cs.every((c) => c.slot_position === null), JSON.stringify(cs.map((c) => c.slot_position)));
    check("a new team has blank tactics for its characters", cs.every((c) => !c.tactics_json));

    // Field the same characters here with DIFFERENT tactics (per-team tactics for a shared character).
    await post(`/characters/${a.id}/activate`, { slotPosition: 0 });
    await post(`/characters/${b.id}/activate`, { slotPosition: 1 });
    check("the same character can be fielded in a second team", (await api("/teams")).teams.find((x) => x.id === team2.id).size === 2);
    await api(`/characters/${a.id}/tactics`, { method: "PUT", body: JSON.stringify({ rules: [], fallback: { type: "slot1" } }) });

    // Back to Team 1: its roster and its tactics are restored exactly.
    const team1 = (await api("/teams")).teams.find((x) => x.name === "Team 1");
    await post(`/teams/${team1.id}/activate`);
    cs = await chars();
    const a1 = cs.find((c) => c.id === a.id);
    check("switching back restores Team 1's roster positions", a1.slot_position === 0 && cs.find((c) => c.id === b.id).slot_position === 1);
    check("...and Team 1's own tactics for that character (not Team 2's)", JSON.parse(a1.tactics_json).rules.length === 1 && JSON.parse(a1.tactics_json).rules[0].action.targetCharacterId === b.id, a1.tactics_json);

    // Team 2 kept ITS tactics (the empty rule list), independently.
    await post(`/teams/${team2.id}/activate`);
    check("Team 2 kept its own tactics independently", JSON.parse((await chars()).find((c) => c.id === a.id).tactics_json).rules.length === 0);

    // Rename / delete rules.
    t = (await api(`/teams/${team2.id}/name`, { method: "PUT", body: JSON.stringify({ name: "  Tank Squad " }) })).teams;
    check("a team can be renamed", t.find((x) => x.id === team2.id).name === "Tank Squad");
    await api(`/teams/${team2.id}`, { method: "DELETE" }).then(() => check("the active team can't be deleted", false)).catch((e) => check("the active team can't be deleted", /active team/.test(e.message), e.message));
    await post(`/teams/${team1.id}/activate`);
    t = (await api(`/teams/${team2.id}`, { method: "DELETE" })).teams;
    check("an inactive team can be deleted", t.length === 1 && t[0].id === team1.id);
    await post("/teams/9999/activate").then(() => check("activating an unknown team is rejected", false)).catch((e) => check("activating an unknown team is rejected", /not found/i.test(e.message), e.message));
  }

  // ---- Recruiting a new fighter: free starter, then 1000 coin and Tier 2 ----
  {
    const key = "pbbg_singleplayer_save_v1";
    const store = {};
    const api = freshBrowserGlobals(store);
    const raw = api.raw;
    const create = (cls, aff) => raw("/characters", { method: "POST", body: JSON.stringify({ cls, aff }) });
    const edit = (fn) => { const v = JSON.parse(store[key]); fn(v); store[key] = JSON.stringify(v); };
    await raw("/signup", { method: "POST", body: JSON.stringify({ username: "Recruiter" }) });
    const first = await create("Magic", "Fire");
    check("the starter (first character) is free", first.character.slot_position === 0 && (await raw("/me")).user.coin === 100);
    await create("Melee", "Smash").then(() => check("recruiting is locked before Tier 1's boss is beaten", false)).catch((e) => check("recruiting is locked before Tier 1's boss is beaten", /beat the Tier 1 boss/.test(e.message), e.message));
    edit((v) => { v.user.tier = 2; });
    await create("Melee", "Smash").then(() => check("recruiting needs 1000 coin", false)).catch((e) => check("recruiting needs 1000 coin", /costs 1000 coin/.test(e.message), e.message));
    check("a refused recruit charged nothing and made nothing", (await raw("/me")).user.coin === 100 && (await raw("/characters")).characters.length === 1);
    edit((v) => { v.user.coin = 1500; });
    const second = await create("Melee", "Smash");
    check("with Tier 2 and 1000 coin, a recruit is made (benched) and charged", second.character.slot_position === null && (await raw("/me")).user.coin === 500);
    edit((v) => { v.user.coin = 2000; v.user.magic_tokens = 0; });
    await create("Wark", "Wark").then(() => check("Wark still needs its tokens, and a refusal charges no coin", false)).catch((e) => check("Wark still needs its tokens, and a refusal charges no coin", /1 Magic \+ 1 Melee \+ 1 Ranged/.test(e.message), e.message));
    check("...coin untouched after the Wark refusal", (await raw("/me")).user.coin === 2000);
  }

  // ---- A smaller team than the tier's max is allowed (you fight outnumbered) ----
  {
    const key = "pbbg_singleplayer_save_v1";
    const store = {};
    const api = freshBrowserGlobals(store);
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "SmallTeam" }) });
    await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Smash" }) });
    const v = JSON.parse(store[key]); v.user.tier = 4; v.user.level = 1; v.user.melee_tokens = 50; v.characters[0].level = 60; store[key] = JSON.stringify(v);
    const camp = await api("/campaign/attempt", { method: "POST" });
    check("a Tier 4 campaign attempt with ONE fighter runs, as 1v4", !camp.queued && camp.record.initial.left.bench.length === 1 && camp.record.initial.right.bench.length === 4, JSON.stringify(camp).slice(0, 160));
    await api("/dev/reset-cooldown", { method: "POST" });
    const lad = await api("/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Ranged" }) });
    check("a Tier 4 ladder run with one fighter runs too", lad.winner === "L" || lad.winner === "R", JSON.stringify(lad).slice(0, 120));
    await api("/dev/reset-cooldown", { method: "POST" });
    const coin = await api("/ladder/coin/start", { method: "POST", body: JSON.stringify({ role: "Stall" }) });
    check("...and so does a coin ladder run", coin.winner === "L" || coin.winner === "R", JSON.stringify(coin).slice(0, 120));
    // Only a completely empty team is refused.
    const w = JSON.parse(store[key]); w.characters[0].slot_position = null; store[key] = JSON.stringify(w);
    await api("/dev/reset-cooldown", { method: "POST" });
    await api("/campaign/attempt", { method: "POST" }).then(() => check("an EMPTY team is still refused", false)).catch((e) => check("an EMPTY team is still refused", /no active fighters/.test(e.message), e.message));
  }

  // ---- Tier bosses (tier-boss-design.md), 5v5 cap, kit-unlock schedule ----
  {
    const key = "pbbg_singleplayer_save_v1";
    const gm = freshBrowserGlobals().modules;
    const { bossTeamFor, bossLevel } = gm["bosses.js"];
    const { teamSizeForTier, advanceCampaign, kitLocked, KIT_TIER_UNLOCKS } = gm["tiers.js"];
    const { instantiateSide, computeFighterMoves, computeFighterSpecial, computeSwitchTargets } = gm["battleEngine.js"];
    const { chooseTacticsAction, validateRuleList, parseUnlocks } = gm["tactics.js"];

    // Team size follows the tier only up to 5.
    check("team size is min(tier, 5)", [1, 2, 5, 6, 10].map(teamSizeForTier).join() === "1,2,5,5,5");
    check("every boss from Tier 2 to 10 fields a team of min(tier, 5) at level tier*10", [2, 3, 4, 5, 6, 7, 8, 9, 10].every((t) => { const b = bossTeamFor(t); return b.length === teamSizeForTier(t) && b.every((m) => m.level === t * 10 && m.level === bossLevel(t)); }));
    check("campaign progression: 9 opens the boss, a boss win opens the next tier, Tier 10 completes", (() => {
      const a = advanceCampaign(2, 9), b = advanceCampaign(2, 10), c = advanceCampaign(10, 10);
      return a.level === 10 && a.tier === 2 && b.tier === 3 && b.level === 1 && c.tier === 10 && c.level === 10 && c.complete === true;
    })());

    // The authored boss designs.
    const t2 = bossTeamFor(2).map((m) => m.aff).sort().join();
    check("Tier 2 boss is Smash + Bow", t2 === "Bow,Smash");
    const t3 = bossTeamFor(3);
    check("Tier 3 boss is one Ranged, one Magic, one Melee, with no Slot 4 or Special yet", t3.map((m) => m.cls).sort().join() === "Magic,Melee,Ranged" && t3.every((m) => m.slot3 && !m.slot4 && !m.special));
    const t4 = bossTeamFor(4);
    check("Tier 4 boss is a Stab sweeper, berserk Melee, Heal Other user and a Wark (Slot 3+4, no Special)", t4.some((m) => m.aff === "Stab") && t4.some((m) => m.slot3 === "berserk") && t4.some((m) => m.slot3 === "heal_other" && m.aff === "Water") && t4.some((m) => m.cls === "Wark") && t4.every((m) => !m.special));
    check("Tier 5+ placeholder bosses are full-kit 5v5", [5, 6, 10].every((t) => { const b = bossTeamFor(t); return b.length === 5 && b.every((m) => m.slot3 && m.slot4 && m.special); }));

    // Designer-only Tactics extras never validate for a player.
    const unlocked = { ...parseUnlocks(null), conditions: ["self_hp_below"], actions: ["switch"], ruleSlots: 3, fallbackConfigurable: true };
    check("a player can't save the designer-only 'ai' fallback", !!validateRuleList([], { type: "ai" }, unlocked));
    check("a player can't save designer-only switch_to_counter / counter_on_bench", !!validateRuleList([{ condition: { type: "counter_on_bench" }, action: { type: "switch_to_counter" } }], { type: "slot1" }, unlocked));

    // Boss 3 reacts to matchups: it leaves a countered fighter and steps into a counter from the bench.
    const boss3 = instantiateSide(bossTeamFor(3));
    const enemyMelee = instantiateSide([{ cls: "Melee", aff: "Smash", boots: "Power", level: 1 }])[0];
    // The lead is Ranged (Melee beats Ranged): countered, and the Magic on the bench beats Melee.
    const pick3 = chooseTacticsAction(boss3[0], enemyMelee, null, computeSwitchTargets(boss3, 0), boss3[0].tacticsRules);
    check("Boss 3 switches out of a countered matchup, into the counter on its bench (Magic beats Melee)", pick3.isSwitch && boss3[pick3.targetIndex].cls === "Magic", JSON.stringify(pick3));
    const enemyMagic = instantiateSide([{ cls: "Magic", aff: "Fire", boots: "Power", level: 1 }])[0];
    const noSwitch = chooseTacticsAction(boss3[0], enemyMagic, null, computeSwitchTargets(boss3, 0), boss3[0].tacticsRules);
    check("Boss 3 keeps a favorable matchup (Ranged vs Magic) and leaves the choice to the AI", noSwitch === null || !noSwitch.isSwitch);

    // Boss 4's Stab sweeper hands the field to the Water fighter against either of its counters.
    const boss4 = instantiateSide(bossTeamFor(4));
    const vs = (aff) => instantiateSide([{ cls: aff === "Fire" ? "Magic" : "Melee", aff, boots: "Power", level: 1 }])[0];
    const waterIdx = boss4.findIndex((f) => f.aff === "Water");
    const vsFire = chooseTacticsAction(boss4[0], vs("Fire"), null, computeSwitchTargets(boss4, 0), boss4[0].tacticsRules);
    const vsSlash = chooseTacticsAction(boss4[0], vs("Slash"), null, computeSwitchTargets(boss4, 0), boss4[0].tacticsRules);
    const vsSmash = chooseTacticsAction(boss4[0], vs("Smash"), null, computeSwitchTargets(boss4, 0), boss4[0].tacticsRules);
    check("Boss 4's Stab sweeper switches to Water against Fire and against Slash", vsFire.targetIndex === waterIdx && vsSlash.targetIndex === waterIdx);
    check("...but not against something that isn't its counter", vsSmash === null || !vsSmash.isSwitch);

    // Kit unlock schedule (owner's call, revisited): the PLAYER's own Slot 3/4/Special stayed
    // level-gated (KIT_UNLOCK_LEVELS: 21/31/41, same as ever) -- an earlier pass moved them to the
    // account's tier instead, but since a fighter's level cap is itself capped by
    // campaign_levels_beaten, level 21/31/41 can only ever be reached once Tier 3/4/5 is already
    // true anyway, so a separate tier check on the player's OWN gate would be redundant. Tier
    // (KIT_TIER_UNLOCKS: 3/4/5) is real and still used, just for a DIFFERENT thing: the AI's own
    // kit (rosterGenerator.js) and the announcement popup fire off account tier, independently of
    // any one fighter's level -- see index.html's TUTORIAL_SCHEDULE. The engine itself still
    // doesn't gate Slot 3/4/Special at all (that's decided upstream, in toPlayerFighterSetup, by
    // simply not attaching the id); only Slot 2 (Signature) still gates in-engine, by level.
    check("KIT_TIER_UNLOCKS (AI/popup schedule) is 3/4/5", KIT_TIER_UNLOCKS.slot3 === 3 && KIT_TIER_UNLOCKS.slot4 === 4 && KIT_TIER_UNLOCKS.special === 5, JSON.stringify(KIT_TIER_UNLOCKS));
    const kit = (level, ids = {}) => instantiateSide([{ cls: "Melee", aff: "Slash", boots: "Power", slot3: ids.slot3 ?? null, slot4: ids.slot4 ?? null, special: ids.special ?? null, level, isPlayerCharacter: true }])[0];
    const fullKit = { slot3: "berserk", slot4: "protect", special: "invincible" };
    const slotsOf = (f) => ({ moves: computeFighterMoves(f).length, special: !!computeFighterSpecial(f) });
    check("a level-11 fighter with no slot3/4/special ids equipped shows Slot 1 + Signature only", slotsOf(kit(11)).moves === 2 && !slotsOf(kit(11)).special);
    check("the ENGINE itself doesn't level-gate Slot 3/4/Special -- it trusts whatever ids arrive, even at level 1", slotsOf(kit(1, fullKit)).moves === 3 && slotsOf(kit(1, fullKit)).special, JSON.stringify(slotsOf(kit(1, fullKit))));
    check("...and Signature (Slot 2, still level-gated in-engine) joins them once this fighter is 11+", slotsOf(kit(11, fullKit)).moves === 4, JSON.stringify(slotsOf(kit(11, fullKit))));
    check("Signature (Slot 2) is never gated for a non-player fighter", !kitLocked({ level: 1 }, "slot2"));
    const tactic = chooseTacticsAction(kit(20, { slot4: "protect", special: "invincible" }), enemyMelee, null, [], { rules: [{ condition: { type: "self_hp_below", value: 101 }, action: { type: "slot3" } }], fallback: { type: "slot1" } });
    check("a Tactics rule targeting Slot 3 when it isn't actually equipped (level not high enough upstream) falls back to Slot 1", tactic.id === "basic_own", JSON.stringify(tactic));

    // End-to-end: confirm the REAL upstream gate (toPlayerFighterSetup, exercised via the actual
    // manual-battle route, not a hand-built fighter dict) is level-based, not tier-based -- i.e.
    // this specific hybrid the owner asked for actually took effect, not just the engine's own
    // (unchanged) trust-what-arrives behavior tested above.
    {
      const storeK = {};
      const apiK = freshBrowserGlobals(storeK);
      await apiK("/signup", { method: "POST", body: JSON.stringify({ username: "KitGate" }) });
      await apiK("/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Slash" }) });
      const svK = JSON.parse(storeK[key]);
      svK.user.tier = 5; svK.user.campaign_levels_beaten = 40; svK.characters[0].level = 1;
      svK.characters[0].slot3 = "berserk"; svK.characters[0].slot4 = "protect"; svK.characters[0].special = "invincible";
      storeK[key] = JSON.stringify(svK);
      const belowLevel = (await apiK("/battle/manual/start", { method: "POST", body: JSON.stringify({ mode: "campaign" }) })).state;
      check("Tier 5 alone does NOT unlock Slot 3/4/Special (or even Signature) for a level-1 fighter", belowLevel.legalActions.moves.length === 1 && !belowLevel.legalActions.special, JSON.stringify(belowLevel.legalActions));
      await apiK("/battle/manual/forfeit", { method: "POST" }).catch(() => {});
      { const sv2 = JSON.parse(storeK[key]); sv2.characters[0].level = 41; sv2.user.cooldown_ends_at = null; storeK[key] = JSON.stringify(sv2); }
      const atLevel = (await apiK("/battle/manual/start", { method: "POST", body: JSON.stringify({ mode: "campaign" }) })).state;
      check("...but level 41 on that SAME fighter does", atLevel.legalActions.moves.length === 4 && !!atLevel.legalActions.special, JSON.stringify(atLevel.legalActions));
      await apiK("/battle/manual/forfeit", { method: "POST" }).catch(() => {});
    }

    // Campaign levels 1-9 (Tier 2+) are FIXED forever, not freshly rolled per attempt (owner's
    // call) -- generateCampaignLevelTeam is a pure function of (tier, level, teamSize), no
    // Date.now() anywhere in it. "Some level of even distribution" instead of pure chance: each of
    // the 9 real affinities headlines exactly one of a tier's 9 levels.
    {
      const { generateCampaignLevelTeam } = gm["rosterGenerator.js"];
      const a = generateCampaignLevelTeam(3, 5, 3);
      const b = generateCampaignLevelTeam(3, 5, 3);
      check("the same (tier, level) always produces the identical opponent", JSON.stringify(a) === JSON.stringify(b), JSON.stringify({ a, b }));
      const c = generateCampaignLevelTeam(4, 5, 3);
      check("...but a different tier at the same level doesn't necessarily match", JSON.stringify(a) !== JSON.stringify(c));
      const featured = [];
      for (let level = 1; level <= 9; level++) featured.push(generateCampaignLevelTeam(6, level, 5)[0].aff);
      check("across a tier's 9 levels, each of the 9 real affinities headlines exactly one level", new Set(featured).size === 9, JSON.stringify(featured));
      check("level 10 (the boss) is explicitly rejected, not silently generated", (() => { try { generateCampaignLevelTeam(2, 10, 2); return false; } catch { return true; } })());
    }

    // End-to-end: two INDEPENDENT accounts at the same (tier, level) get the exact same opponent
    // via the real /campaign/attempt route -- not just the pure function in isolation above.
    {
      const setupAt = async (name, tier, level) => {
        const store = {};
        const api = freshBrowserGlobals(store);
        await api("/signup", { method: "POST", body: JSON.stringify({ username: name }) });
        await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
        const sv = JSON.parse(store[key]);
        sv.user.tier = tier; sv.user.level = level; sv.user.campaign_levels_beaten = (tier - 1) * 10 + level - 1;
        sv.characters[0].slot_position = 0;
        store[key] = JSON.stringify(sv);
        return api;
      };
      const apiA = await setupAt("SameFightA", 4, 6);
      const apiB = await setupAt("SameFightB", 4, 6);
      const fightA = await apiA("/campaign/attempt", { method: "POST" });
      const fightB = await apiB("/campaign/attempt", { method: "POST" });
      check("two different accounts at Tier 4 Level 6 face the identical opponent roster", JSON.stringify(fightA.record.initial.right) === JSON.stringify(fightB.record.initial.right), JSON.stringify({ a: fightA.record.initial.right, b: fightB.record.initial.right }));
    }

    // End to end: the campaign no longer stops at the Tier 2 boss.
    const setup = async (name, tier, level, nChars) => {
      const store = {};
      const api = freshBrowserGlobals(store);
      await api("/signup", { method: "POST", body: JSON.stringify({ username: name }) });
      for (let i = 0; i < nChars; i++) await api("/characters", { method: "POST", body: JSON.stringify({ cls: ["Magic", "Melee", "Ranged", "Magic", "Melee"][i], aff: ["Fire", "Smash", "Bow", "Water", "Slash"][i] }) });
      const v = JSON.parse(store[key]);
      v.user.tier = tier; v.user.level = level;
      v.characters.forEach((c, i) => { c.level = 300; c.slot_position = i; });
      store[key] = JSON.stringify(v);
      return api;
    };
    const winBoss = async (api) => {
      for (let i = 0; i < 6; i++) {
        await api("/dev/reset-cooldown", { method: "POST" });
        const r = await api("/campaign/attempt", { method: "POST" });
        if (r.winner === "L") return r;
      }
      return null;
    };
    const t2api = await setup("BossTier2", 2, 10, 2);
    const t2r = await winBoss(t2api);
    check("the Tier 2 boss is fightable and beating it opens Tier 3 level 1", !!t2r && t2r.tier === 3 && t2r.level === 1, JSON.stringify(t2r && { t: t2r.tier, l: t2r.level }));

    const t6api = await setup("BossTier6", 6, 1, 5);
    await t6api("/dev/reset-cooldown", { method: "POST" });
    const t6 = await t6api("/campaign/attempt", { method: "POST" });
    check("Tier 6 campaign runs as a 5v5 (team size caps at 5)", t6.tier === 6 && (t6.log.length > 0 || t6.turns > 0), JSON.stringify({ t: t6.tier }));
    const t6boss = await setup("BossTier6b", 6, 10, 5);
    const t6b = await winBoss(t6boss);
    check("a Tier 6 (placeholder) boss can be beaten and opens Tier 7", !!t6b && t6b.tier === 7, JSON.stringify(t6b && t6b.tier));

    const t10api = await setup("BossTier10", 10, 10, 5);
    const t10 = await winBoss(t10api);
    const me10 = await t10api("/me");
    check("beating the Tier 10 boss completes the campaign and leaves you on Tier 10 level 10", !!t10 && t10.tier === 10 && t10.level === 10 && me10.user.tier === 10, JSON.stringify(t10 && { t: t10.tier, l: t10.level }));
    // Character level is capped at 100 even when more campaign wins have been banked.
    const capStore = {};
    const capApi = freshBrowserGlobals(capStore);
    await capApi("/signup", { method: "POST", body: JSON.stringify({ username: "CapTester" }) });
    await capApi("/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Smash" }) });
    const cv = JSON.parse(capStore[key]); cv.user.campaign_levels_beaten = 500; cv.user.melee_tokens = 1000; cv.characters[0].level = 100; capStore[key] = JSON.stringify(cv);
    await capApi(`/characters/${cv.characters[0].id}/levelup`, { method: "POST" }).then(() => check("a character can't be raised past level 100", false)).catch((e) => check("a character can't be raised past level 100", /level cap \(100\)/.test(e.message), e.message));
  }

  // ---- Move Compendium: GET /moves, and every move has player-facing copy in BOTH strings files
  // (a new ability added to harness.js without a STRINGS.moves.descriptions entry fails here) ----
  {
    const api = freshBrowserGlobals();
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "Reader" }) });
    const { moves } = await api("/moves");
    check("GET /moves lists every move with a unique key", moves.length > 30 && new Set(moves.map((m) => m.key)).size === moves.length, String(moves.length));
    for (const file of ["public/strings.js", "docs/strings.js"]) {
      const ctx = { window: {} };
      vm.createContext(ctx);
      vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8") + ";this.__S = typeof STRINGS !== 'undefined' ? STRINGS : window.STRINGS;", ctx);
      const missing = moves.filter((m) => { const d = ctx.__S.moves.descriptions[m.key]; return !d || !d.short || !d.long; }).map((m) => m.key);
      check(`${file} has a short and long description for every move`, missing.length === 0, missing.join(", "));
    }
  }

  // ---- Request-tampering guards shared with the server (game/inputRules.js, MAX_TEAMS) ----
  {
    const api = freshBrowserGlobals();
    const post = (p, body) => api(p, { method: "POST", body: JSON.stringify(body || {}) });
    const rejects = (name, p, body) => post(p, body).then(() => check(name, false)).catch((e) => check(name, true, e.message));
    await post("/signup", { username: "Tamperer" });
    await rejects("creating a character with an invalid slot3 is rejected", "/characters", { cls: "Magic", aff: "Fire", slot3: "not_a_real_ability" });
    const { character } = await post("/characters", { cls: "Magic", aff: "Fire" });
    for (const slotPosition of ["<img src=x onerror=alert(1)>", 0.5, "0"]) {
      await rejects(`activate rejects slotPosition ${JSON.stringify(slotPosition)}`, `/characters/${character.id}/activate`, { slotPosition });
    }
    const bench = await post(`/characters/${character.id}/activate`, { slotPosition: null });
    check("activate still accepts null (bench)", bench.character.slot_position === null, JSON.stringify(bench.character));
    await rejects("a 65-character tutorial key is rejected", "/tutorials/seen", { key: "x".repeat(65) });
    for (let i = 0; i < 9; i++) await post("/teams");
    await rejects("team creation stops at 10", "/teams");
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
