// ---------------------------------------------------------------------------------------------
// The entire "server" for the single-player build, running in the browser instead of behind
// Express/SQLite. index.html's UI code was written against exactly one integration point --
// `await api(path, options)` -- so this file's whole job is to BE that function: same paths, same
// request/response shapes, same errors-are-thrown-as-Error(message) contract as the real
// public/index.html's fetch-based version. Every route handler below is a direct port of the
// matching route in index.js, with `run/get/all` (SQLite) swapped for plain reads/writes against
// one JSON object persisted to localStorage -- there's exactly one save, no accounts, no auth,
// since a browser tab has no concept of "someone else's data" the way a shared server does.
//
// Game rules themselves (battle resolution, roster generation, tactics, the early-game track,
// ladder-streak math) are NOT reimplemented here -- they're loaded unmodified from game/*.js via
// game/bundle.js (see tools/build_singleplayer_bundle.js), so this build can never drift from the
// real game's actual rules. This file only knows how to persist state and glue HTTP-shaped calls
// to those pure functions, exactly like index.js does for the real server.
//
// What's deliberately NOT here, because it needs other players to mean anything: the token
// market (real order matching against other people's orders) and the global chat room. Both
// endpoints below are implemented, but honestly -- they return a fixed "this needs a live server"
// response instead of pretending to simulate other players. The leaderboard, by contrast, still
// works: it's just this one save's own progress, which is still meaningful on its own.
(function () {
"use strict";

const GM = window.GameModules;
const { classOfAffinity, abilityOptions } = GM["harness.js"];
const { moveCatalog } = GM["moveCatalog.js"];
const { runBattle, runBattleFromTeams, instantiateSide } = GM["battleEngine.js"];
const { generateCampaignLevelTeam, generateLadderTeam, generateStreakOpponent } = GM["rosterGenerator.js"];
const {
  LADDER_DROPS, BANK_PUSH_UNLOCK_LEVEL, TICK_INTERVAL_MS, MAX_CATCHUP_MS, MAX_CATCHUP_STEPS, streakReward, POLICIES, isPolicyUnlocked, decidePolicyAction,
} = GM["ladderStreaks.js"];
const {
  CONDITIONS, ACTIONS, ADDITIONAL_RULE_SLOTS, FALLBACK_UNLOCK_COST, STATUS_KEYS, AFFINITIES,
  parseUnlocks, parseTactics, validateRuleList, upgradeLegacyTargets,
} = GM["tactics.js"];
const { AI_PRESETS } = GM["ai_presets.js"];
const { TRACK: EARLY_TRACK, entryFor: earlyTrackEntryFor, bossOpponentFor: earlyTrackBossOpponentFor } = GM["earlyGameTrack.js"];
const manualBattle = GM["manualBattle.js"];
const { cleanCharacterName } = GM["characterNames.js"];
const { MAX_TEAMS, snapshotMembers, loadMembers, nextTeamName, describeTeam } = GM["teams.js"];
const { isValidSlotPosition, creationLoadoutError, tutorialKeyError } = GM["inputRules.js"];
const { MAX_CHARACTER_LEVEL, MIN_TEAM_SIZE, NEW_FIGHTER_COST, KIT_UNLOCK_LEVELS, teamSizeForTier, advanceCampaign, newFighterIllegality } = GM["tiers.js"];
const { bossTeamFor } = GM["bosses.js"];
const { COIN_LADDER_MIN_TIER, COIN_LADDERS, coinPayout, tokenCost, generateCoinLadderTeam } = GM["coinLadders.js"];

// Enemy level runs continuously across tiers, 10 levels per tier: Tier 1 Level 1 = 1, Tier 1 boss
// (Level 10) = 10, Tier 2 Level 1 = 11 ... Tier 10 Level 10 = 100. Never resets to 1 on a tier-up.
function campaignEnemyLevel(tier, level) { return (tier - 1) * 10 + level; }
// Ladder opponents level up with the tier too (depth doesn't change it): Tier 1 = level 1, Tier 2 =
// level 10, Tier 3 = level 20, ... i.e. (tier - 1) * 10 from Tier 2 on.
function ladderEnemyLevel(tier) { return tier === 1 ? 1 : (tier - 1) * 10; }
function withLadderLevel(team, tier) { return team.map((t) => ({ ...t, level: ladderEnemyLevel(tier) })); }

const VALID_CLASSES = { Magic: ["Water", "Fire", "Nature"], Melee: ["Slash", "Stab", "Smash"], Ranged: ["Bow", "LightCrossbow", "HeavyCrossbow"], Wark: ["Wark"] };
const VALID_BOOTS = ["Fast", "Power", "Tank"];
const LADDER_TOKEN_COLUMN = { Magic: "magic_tokens", Melee: "melee_tokens", Ranged: "ranged_tokens" };
const LOCAL_USER_ID = 1; // exactly one save, one "user" -- this ID only exists so manualBattle.js's
// Map-keyed-by-userId sessions work unmodified, same as every other game/*.js module here.

const SAVE_KEY = "pbbg_singleplayer_save_v1";
const MAX_STORED_BATTLES = 100; // same cap as index.js -- the /battles list shows the newest 50; older replays aren't kept

// SQLite's own datetime('now') format ("YYYY-MM-DD HH:MM:SS", UTC, no 'T'/'Z') -- index.html's
// chat timestamp parser (`sqliteUtc.replace(" ", "T") + "Z"`) expects exactly this shape, so
// every created_at this build produces matches it instead of a native ISO string.
function nowSqlite(ms) {
  return new Date(ms === undefined ? Date.now() : ms).toISOString().slice(0, 19).replace("T", " ");
}

function freshSave(username) {
  return {
    user: {
      id: LOCAL_USER_ID, username,
      coin: 100, magic_tokens: 0, melee_tokens: 0, ranged_tokens: 0,
      tier: 1, level: 1,
      early_track_starter_aff: null, early_track_teammates_granted: 0,
      campaign_levels_beaten: 0,
      cooldown_ends_at: null, queued_action_json: null,
      ladder_policy: "auto_bank", ladder_policy_depth: null, unlocked_policy_tier: 0,
      tactics_unlocks_json: null,
      tutorials_seen: [],
      created_at: nowSqlite(),
    },
    characters: [],
    battles: [],
    ladderStreak: null,
    nextCharacterId: 1,
    nextBattleId: 1,
  };
}

function loadSave() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
// localStorage is capped (~5 MB per origin) and every battle's full replay lives in the save, so the
// save can run out of room -- especially with idle-repeat firing a battle every ring. The battle
// list only ever shows MAX_STORED_BATTLES anyway (see saveBattle), and if a write still doesn't
// fit, the oldest stored battles are dropped (halving the history) until it does. Everything else
// in the save (roster, tokens, progress) is tiny and never trimmed.
function persistSave(save) {
  for (;;) {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(save));
      return;
    } catch (e) {
      if (save.battles.length <= 1) throw e;
      save.battles.length = Math.floor(save.battles.length / 2);
    }
  }
}
function wipeSave() {
  localStorage.removeItem(SAVE_KEY);
}

// ---- Tiny router: enough to match index.js's exact route set (":param" segments, nothing more
// exotic than that -- no wildcards, no regex routes, matching every path index.html actually
// calls). ----
const ROUTES = [];
function route(method, pattern, handler) {
  const keys = [];
  const regex = new RegExp("^" + pattern.replace(/:[^/]+/g, (seg) => { keys.push(seg.slice(1)); return "([^/]+)"; }) + "$");
  ROUTES.push({ method, regex, keys, handler });
}
function matchRoute(method, pathname) {
  for (const r of ROUTES) {
    if (r.method !== method) continue;
    const m = r.regex.exec(pathname);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
    return { handler: r.handler, params };
  }
  return null;
}

class ApiError extends Error {}

// ---- Shared helpers (direct ports of the matching helpers in index.js, against `save` instead
// of SQL) ----
function activeRoster(save) {
  return save.characters.filter((c) => c.slot_position !== null).sort((a, b) => a.slot_position - b.slot_position);
}
function findCharacter(save, id) {
  return save.characters.find((c) => String(c.id) === String(id)) || null;
}
// `basicsOnly` (Tier 1 campaign/ladder format) forces a fully bare kit regardless of level -- Tier
// 1's own environmental rule ("no equipment exists yet"). Boots and Slot 2/3/4/Special are all
// gated by THIS character's own level (game/tiers.js's KIT_UNLOCK_LEVELS: 11/21/31/41) -- per-
// fighter investment. The AI's own kit grows on a separate, account-TIER-based schedule instead
// (KIT_TIER_UNLOCKS in game/tiers.js, applied in rosterGenerator.js) -- the two are deliberately
// different axes: tier is what the announcement popup and the AI's kit react to, level is what
// actually unlocks a specific fighter's own use of the slot. A fighter's level cap is itself capped
// by campaign_levels_beaten, so e.g. level 21 can only ever be reached once the Tier 2 boss is
// already beaten (already Tier 3) -- basicsOnly and these level gates can never actually conflict.
function toPlayerFighterSetup(c, { basicsOnly = false } = {}) {
  // A player character ALWAYS acts by its Tactics -- never the NPC heuristic scorer, which is what
  // used to make unconfigured characters switch out and pick moves on their own. Below level 11
  // (Tactics not unlocked) or with nothing authored, that's just the default: no rules, fallback
  // "always Slot 1", so the only switch that ever happens is the forced one after a faint.
  const tacticsRules = c.level >= 11 ? parseTactics(c.tactics_json) : { rules: [], fallback: { type: "slot1" } };
  return {
    charId: c.id, // Tactics' switch rules point at a character, not a roster position
    cls: c.cls, aff: c.aff,
    boots: c.level >= 11 ? c.boots : null,
    slot3: (!basicsOnly && c.level >= KIT_UNLOCK_LEVELS.slot3) ? c.slot3 : null,
    slot4: (!basicsOnly && c.level >= KIT_UNLOCK_LEVELS.slot4) ? c.slot4 : null,
    special: (!basicsOnly && c.level >= KIT_UNLOCK_LEVELS.special) ? c.special : null,
    level: c.level,
    basicsOnly,
    isPlayerCharacter: true,
    tacticsRules,
  };
}
// Persists a battle as a LEAN record (starting fighters + per-turn actionLog), not full per-turn
// snapshots -- see index.js's saveBattle for the full rationale (same format, same reasoning;
// the engine this runs against is the exact same game/*.js code, bundled). This matters even
// more here than on the server: localStorage has a per-origin quota (commonly ~5-10MB), and
// MAX_STORED_BATTLES's own "drop the oldest if a write doesn't fit" fallback exists specifically
// because full snapshots could exhaust it -- storing ~8x less per battle means that fallback
// should now be rare instead of routine for an active save.
function saveBattle(save, opponentKind, opponentRef, leftName, rightName, result) {
  const leanRecord = {
    title: `${leftName} vs ${rightName}`, leftName, rightName, winner: result.winner,
    startTeamL: result.startTeamL, startActiveL: result.startActiveL,
    startTeamR: result.startTeamR, startActiveR: result.startActiveR,
    actionLog: result.actionLog,
  };
  const battleId = save.nextBattleId++;
  save.battles.unshift({
    id: battleId, opponent_kind: opponentKind, opponent_ref: opponentRef, winner: result.winner,
    turn_log_json: JSON.stringify(leanRecord), created_at: nowSqlite(),
  });
  // Newest first, so this drops the oldest (same cap as index.js's pruneBattles).
  if (save.battles.length > MAX_STORED_BATTLES) save.battles.length = MAX_STORED_BATTLES;
  const record = { title: leanRecord.title, leftName, rightName, winner: result.winner, initial: result.initial, turns: result.turnRecords };
  return { battleId, record };
}
// See index.js's expandLeanRecord/summarizeLeanTeams -- identical logic, against the bundled engine.
function expandLeanRecord(lean) {
  const expanded = GM["battleEngine.js"].replayBattleFromLog(lean.startTeamL, lean.startActiveL, lean.startTeamR, lean.startActiveR, lean.actionLog);
  return { title: lean.title, leftName: lean.leftName, rightName: lean.rightName, winner: expanded.winner, initial: expanded.initial, turns: expanded.turnRecords };
}
function summarizeLeanTeams(lean) {
  const leftTeam = lean.startTeamL.map((f) => f.aff);
  const rightAff = lean.startTeamR.map((f) => f.aff);
  const revealedRight = new Array(rightAff.length).fill(false);
  revealedRight[lean.startActiveR] = true;
  let activeR = lean.startActiveR;
  for (const entry of lean.actionLog) {
    if (typeof entry.b === "string" && entry.b.startsWith("switch_")) {
      activeR = parseInt(entry.b.slice("switch_".length), 10);
      revealedRight[activeR] = true;
    }
    if (entry.switchR != null) {
      activeR = entry.switchR;
      revealedRight[activeR] = true;
    }
  }
  return { leftTeam, rightTeam: rightAff.map((aff, i) => (revealedRight[i] ? aff : null)) };
}

// ---- Battle pacing (see game/ladderStreaks.js / index.js's own copy of this system) ----
function isReady(user) {
  return !user.cooldown_ends_at || Date.parse(user.cooldown_ends_at) <= Date.now();
}
// A REPEAT action (queued_action_json carrying `repeat: true`, set whenever the player picks
// Campaign or a ladder -- the idle-game "keep doing this until I say stop" model) survives
// startCooldown, so the next ring end fires it again until /repeat/stop clears it or it becomes
// illegal to fire. Mirrors index.js.
function startCooldown(save, atMs) {
  const queued = save.user.queued_action_json ? JSON.parse(save.user.queued_action_json) : null;
  save.user.cooldown_ends_at = new Date(atMs + TICK_INTERVAL_MS).toISOString();
  if (!(queued && queued.repeat)) save.user.queued_action_json = null;
}
function readyOrQueue(save, kind, cls) {
  save.user.queued_action_json = JSON.stringify({ kind, cls: cls || null, repeat: true });
  save.user.repeat_notice = null; // starting anything clears an old "repeat stopped" notice
  if (isReady(save.user)) return { ready: true };
  return { ready: false, cooldownEndsAt: save.user.cooldown_ends_at, serverNow: new Date().toISOString() };
}
// `serverNow` matches index.js's response shape (there it corrects for a player's clock being off;
// here the "server" IS the player's browser, so the offset is always zero).
function describeCooldown(save) {
  const serverNow = new Date().toISOString();
  const queuedRow = save.user.queued_action_json ? JSON.parse(save.user.queued_action_json) : null;
  const repeat = queuedRow && queuedRow.repeat ? queuedRow : null;
  const notice = save.user.repeat_notice || null;
  if (save.ladderStreak) return { endsAt: save.ladderStreak.decision_deadline, serverNow, queued: save.ladderStreak.pending_intent === "push" ? { kind: "push" } : null, repeat, notice };
  return { endsAt: save.user.cooldown_ends_at, serverNow, queued: repeat ? null : queuedRow, repeat, notice };
}
function describeStreak(save) {
  const row = save.ladderStreak;
  if (!row) return null;
  return {
    ladderClass: row.ladder_class, tier: row.tier, depth: row.depth,
    decisionDeadline: row.decision_deadline, pendingIntent: row.pending_intent || null,
    policyPreview: decidePolicyAction(save.user, row.depth),
  };
}

// ---- Tier 1 early-game track (see game/earlyGameTrack.js and index.js's own copy) ----
function ensureEarlyTrackStarter(save) {
  if (save.user.early_track_starter_aff) return save.user.early_track_starter_aff;
  const active = save.characters.find((c) => c.slot_position === 0);
  save.user.early_track_starter_aff = active.aff;
  return active.aff;
}
function grantDueEarlyTrackTeammates(save, starterAff, level) {
  const due = EARLY_TRACK[starterAff].slice(0, level).filter((e) => e.teammateGrant);
  const already = save.user.early_track_teammates_granted || 0;
  const newlyGranted = [];
  for (let i = already; i < due.length; i++) {
    const aff = due[i].teammateGrant;
    save.characters.push({
      id: save.nextCharacterId++, cls: classOfAffinity(aff), aff, boots: "Power",
      slot3: null, slot4: null, special: null, slot_position: null, level: 1, tactics_json: null,
      created_at: nowSqlite(),
    });
    newlyGranted.push(aff);
  }
  if (due.length > already) save.user.early_track_teammates_granted = due.length;
  return newlyGranted;
}
function buildEarlyTrackAttempt(save, level) {
  const starterAff = ensureEarlyTrackStarter(save);
  const teammatesGranted = grantDueEarlyTrackTeammates(save, starterAff, level);
  const active = save.characters.find((c) => c.slot_position === 0);
  if (!active) return null;
  const entry = earlyTrackEntryFor(starterAff, level);
  const teamL = [toPlayerFighterSetup(active, { basicsOnly: true })];
  const teamR = [{ cls: classOfAffinity(entry.opponent), aff: entry.opponent, boots: null, slot3: null, slot4: null, special: null, basicsOnly: true, level }];
  return { teamL, teamR, opponentAff: entry.opponent, teammatesGranted };
}
function buildTier1BossAttempt(save) {
  const starterAff = ensureEarlyTrackStarter(save);
  const active = save.characters.find((c) => c.slot_position === 0);
  if (!active) return null;
  const bossAff = earlyTrackBossOpponentFor(starterAff);
  const teamL = [toPlayerFighterSetup(active, { basicsOnly: true })];
  const teamR = [{ cls: classOfAffinity(bossAff), aff: bossAff, boots: null, slot3: null, slot4: null, special: null, basicsOnly: true, level: 10 }];
  return { teamL, teamR, opponentAff: bossAff };
}

// ---- Main campaign ----
function campaignAttemptIllegality(save) {
  const roster = activeRoster(save);
  const user = save.user;
  if (roster.length < MIN_TEAM_SIZE) return "You have no active fighters -- put at least one character on your team";
  return null;
}
function runCampaignBattle(save, atMs) {
  const user = save.user;
  const roster = activeRoster(save);
  let teamL, teamR, opponentAff = null, teammatesGranted = [];
  if (user.tier === 1 && user.level === 10) {
    ({ teamL, teamR, opponentAff } = buildTier1BossAttempt(save));
  } else if (user.tier === 1) {
    ({ teamL, teamR, opponentAff, teammatesGranted } = buildEarlyTrackAttempt(save, user.level));
  } else {
    teamL = roster.slice(0, teamSizeForTier(user.tier)).map((c) => toPlayerFighterSetup(c));
    // Level 10 is the boss (overwritten unconditionally below) -- generateCampaignLevelTeam only
    // covers 1-9, so skip it here rather than calling it with a level it explicitly rejects.
    teamR = user.level === 10 ? [] : generateCampaignLevelTeam(user.tier, user.level, teamSizeForTier(user.tier)).map((t) => ({ ...t, level: campaignEnemyLevel(user.tier, user.level) }));
  }
  if (user.tier >= 2 && user.level === 10) teamR = bossTeamFor(user.tier); // the tier boss (game/bosses.js) replaces the procedural team
  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(save, "campaign", `tier${user.tier}_level${user.level}`, user.username, `Campaign T${user.tier} L${user.level}`, result);

  let newTier = user.tier, newLevel = user.level, coinAwarded = 0;
  if (result.winner === "L") {
    coinAwarded = user.tier * 10;
    ({ tier: newTier, level: newLevel } = advanceCampaign(user.tier, user.level));
    user.coin += coinAwarded; user.tier = newTier; user.level = newLevel; user.campaign_levels_beaten += 1;
  }
  startCooldown(save, atMs);
  return { battleId, winner: result.winner, turns: result.turns, log: result.log, record, coinAwarded, tier: newTier, level: newLevel, opponentAff, teammatesGranted };
}

// ---- Offline pacing catch-up (see index.js's settleAccount) ----
// Same as index.js's ladderTierFor: the chosen lower ladder tier, or the current tier.
function ladderTierFor(user) {
  const t = user.ladder_tier;
  return Number.isInteger(t) && t >= 1 && t < user.tier ? t : user.tier;
}
// Same as index.js's coinTierFor: coin ladders follow the choice but never go below their unlock tier.
function coinTierFor(user) {
  return Math.max(ladderTierFor(user), COIN_LADDER_MIN_TIER);
}
function ladderRosterTeam(save, tier) {
  const roster = activeRoster(save);
  if (roster.length < MIN_TEAM_SIZE) return null;
  const basicsOnly = tier === 1;
  return roster.slice(0, teamSizeForTier(tier)).map((c) => toPlayerFighterSetup(c, { basicsOnly }));
}
function applyStreakDecision(save, action, atMs) {
  const row = save.ladderStreak;
  if (action === "bank") {
    save.ladderStreak = null;
    return { action: "bank" };
  }
  const carriedTeamL = JSON.parse(row.team_state_json);
  const depth = row.depth + 1;
  const teamR = instantiateSide(withLadderLevel(generateStreakOpponent(row.ladder_class, teamSizeForTier(row.tier), depth), row.tier));
  const result = runBattleFromTeams(carriedTeamL, row.active_l, teamR, 0);
  saveBattle(save, `ladder_${row.ladder_class.toLowerCase()}_streak`, `tier${row.tier}_depth${depth}`, save.user.username, `${row.ladder_class} Ladder Streak T${row.tier} D${depth}`, result);
  save.ladderStreak = null;
  startCooldown(save, atMs);

  if (result.winner !== "L") return { action: "push", won: false };
  const tokensAwarded = streakReward(row.tier, depth);
  save.user[LADDER_TOKEN_COLUMN[LADDER_DROPS[row.ladder_class]]] += tokensAwarded; // drops the countered class's token
  save.ladderStreak = {
    ladder_class: row.ladder_class, tier: row.tier, depth,
    team_state_json: JSON.stringify(result.finalTeamL), active_l: result.finalActiveL,
    decision_deadline: new Date(atMs + TICK_INTERVAL_MS).toISOString(), pending_intent: null,
  };
  return { action: "push", won: true, depth, tokensAwarded };
}
// True once any owned fighter has reached BANK_PUSH_UNLOCK_LEVEL (game/ladderStreaks.js).
// FROZEN (owner's call): Bank/Push and Ladder Policy are built but not properly implemented yet --
// mirrors index.js's own hardcoded-false freeze. To re-enable properly later, revert this to
// `return save.characters.some((c) => c.level >= BANK_PUSH_UNLOCK_LEVEL);`
function bankPushUnlocked(save) {
  return false;
}

function runFreshLadderStreak(save, cls, teamL, atMs) {
  const user = save.user;
  const tier = ladderTierFor(user); // teamL must have been built for this same tier (ladderRosterTeam)
  const teamR = withLadderLevel(generateStreakOpponent(cls, teamSizeForTier(tier), 1), tier);
  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(save, `ladder_${cls.toLowerCase()}_streak`, `tier${tier}_depth1`, user.username, `${cls} Ladder T${tier}`, result);

  let tokensAwarded = 0, streak = null;
  if (result.winner === "L") {
    tokensAwarded = streakReward(tier, 1);
    user[LADDER_TOKEN_COLUMN[LADDER_DROPS[cls]]] += tokensAwarded; // drops the countered class's token
    // Locked until level 51: the win just pays out and ends -- no Bank/Push decision opens.
    if (bankPushUnlocked(save)) {
      save.ladderStreak = {
        ladder_class: cls, tier, depth: 1,
        team_state_json: JSON.stringify(result.finalTeamL), active_l: result.finalActiveL,
        decision_deadline: new Date(atMs + TICK_INTERVAL_MS).toISOString(), pending_intent: null,
      };
      streak = describeStreak(save);
    }
  }
  startCooldown(save, atMs);
  return { battleId, winner: result.winner, turns: result.turns, log: result.log, record, tokensAwarded, tokenType: tokensAwarded ? LADDER_DROPS[cls] : null, streak };
}
// ---- Coin ladders (see game/coinLadders.js and coin-economy-spec.md): a run spends tokens on ENTRY
// (win or lose), pays coin only on a WIN, and costs a tick like every other fight. Mirrors index.js. ----
function coinRunIllegality(save, role) {
  const def = COIN_LADDERS[role];
  const user = save.user;
  if (!def) return { reason: "invalid", error: "Coin ladder must be Stall, Breaker, or Speedster" };
  if (user.tier < COIN_LADDER_MIN_TIER) return { reason: "tier", error: `Coin ladders unlock at Tier ${COIN_LADDER_MIN_TIER}` };
  if (activeRoster(save).length < MIN_TEAM_SIZE) return { reason: "roster", error: "You have no active fighters -- put at least one character on your team" };
  const need = tokenCost(coinTierFor(user));
  const have = user[LADDER_TOKEN_COLUMN[def.token]];
  if (have < need) return { reason: "tokens", role, token: def.token, need, have, error: `A ${role} coin run costs ${need} ${def.token} tokens -- you have ${have}` };
  return null;
}
function spendCoinRunTokens(save, role) {
  save.user[LADDER_TOKEN_COLUMN[COIN_LADDERS[role].token]] -= tokenCost(coinTierFor(save.user));
}
function runCoinLadder(save, role, teamL, atMs) {
  const user = save.user;
  const tier = coinTierFor(user); // teamL must have been built for this same tier (ladderRosterTeam)
  spendCoinRunTokens(save, role); // consumed on entry -- a loss still costs them
  const teamR = withLadderLevel(generateCoinLadderTeam(role, teamSizeForTier(tier)), tier);
  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(save, `coin_${role.toLowerCase()}`, `tier${tier}`, user.username, `${role} Coin Ladder T${tier}`, result);
  let coinAwarded = 0;
  if (result.winner === "L") {
    coinAwarded = coinPayout(role, tier); // coin is paid only on a win
    user.coin += coinAwarded;
  }
  startCooldown(save, atMs);
  return { battleId, winner: result.winner, turns: result.turns, log: result.log, record, coinAwarded, tokensSpent: tokenCost(tier), spentTokenType: COIN_LADDERS[role].token };
}

function fireQueuedFreshAction(save, queued, atMs) {
  if (queued.kind === "campaign" && !campaignAttemptIllegality(save)) {
    runCampaignBattle(save, atMs);
    return;
  }
  if (queued.kind === "ladder") {
    const teamL = ladderRosterTeam(save, ladderTierFor(save.user));
    if (teamL && LADDER_TOKEN_COLUMN[queued.cls]) {
      runFreshLadderStreak(save, queued.cls, teamL, atMs);
      return;
    }
  }
  if (queued.kind === "coin") {
    const illegal = coinRunIllegality(save, queued.cls);
    if (!illegal) {
      runCoinLadder(save, queued.cls, ladderRosterTeam(save, coinTierFor(save.user)), atMs);
      return;
    }
    // Can't fire (out of tokens, roster shrank...): the repeat stops itself and leaves a notice.
    save.user.cooldown_ends_at = null;
    save.user.queued_action_json = null;
    save.user.repeat_notice = { reason: illegal.reason, role: queued.cls, token: illegal.token || null, need: illegal.need || null, have: illegal.have ?? null };
    return;
  }
  save.user.cooldown_ends_at = null;
  save.user.queued_action_json = null;
}
function settleAccount(save) {
  for (let step = 0; step < MAX_CATCHUP_STEPS; step++) {
    const user = save.user;
    const nowMs = Date.now();

    if (save.ladderStreak) {
      const deadlineMs = Date.parse(save.ladderStreak.decision_deadline);
      if (deadlineMs > nowMs) return;
      const action = save.ladderStreak.pending_intent === "push" ? "push" : decidePolicyAction(user, save.ladderStreak.depth);
      applyStreakDecision(save, action, deadlineMs);
      continue;
    }

    if (!user.cooldown_ends_at) return;
    const cooldownEndsMs = Date.parse(user.cooldown_ends_at);
    if (cooldownEndsMs > nowMs) return;

    if (user.queued_action_json) {
      // The offline limit -- same rule as index.js's settleAccount: a repeat stops, with a notice,
      // instead of firing a ring more than MAX_CATCHUP_MS after the player was last active.
      const lastActiveMs = user.last_active_at ? Date.parse(user.last_active_at) : null;
      if (lastActiveMs !== null && cooldownEndsMs - lastActiveMs > MAX_CATCHUP_MS) {
        user.cooldown_ends_at = null;
        user.queued_action_json = null;
        user.repeat_notice = { reason: "offline_limit" };
        return;
      }
      fireQueuedFreshAction(save, JSON.parse(user.queued_action_json), cooldownEndsMs);
    } else {
      user.cooldown_ends_at = null;
      return;
    }
  }
}

// =================================================================================================
// Routes -- see index.js for the server these mirror. Paths/params/response shapes match exactly
// so index.html (and battle-replay-viewer.html) work completely unmodified.
// =================================================================================================

route("GET", "/ai-presets", () => ({ presets: AI_PRESETS }));

// Mirrors GET /moves in index.js -- the Move Compendium's data, from the same game/moveCatalog.js.
const MOVE_CATALOG = moveCatalog();
route("GET", "/moves", () => ({ moves: MOVE_CATALOG }));

route("GET", "/ability-options/:cls/:aff", ({ params }) => {
  const { cls, aff } = params;
  if (!VALID_CLASSES[cls] || !VALID_CLASSES[cls].includes(aff)) throw new ApiError(`Invalid class/affinity combination: ${cls}/${aff}`);
  return { options: abilityOptions({ cls, aff }) };
});

// ---- "Accounts": one local save, no password -- /signup creates it if missing (or just returns
// it if it already exists, so re-submitting the start screen after a reload is harmless), /login
// just returns whatever's already there. See docs/index.html's rewritten start screen. ----
route("POST", "/signup", ({ save, body }) => {
  const username = (body && body.username || "").trim();
  if (username.length < 3) throw new ApiError("Username must be at least 3 characters");
  if (!save) save = freshSave(username);
  return { __save: save, token: "local", user: { id: save.user.id, username: save.user.username, coin: save.user.coin, magic_tokens: save.user.magic_tokens, melee_tokens: save.user.melee_tokens, ranged_tokens: save.user.ranged_tokens, tier: save.user.tier, level: save.user.level } };
});
route("POST", "/login", ({ save }) => {
  if (!save) throw new ApiError("No local save yet -- start a new game first");
  return { token: "local", user: { id: save.user.id, username: save.user.username, coin: save.user.coin, magic_tokens: save.user.magic_tokens, melee_tokens: save.user.melee_tokens, ranged_tokens: save.user.ranged_tokens, tier: save.user.tier, level: save.user.level } };
});

route("GET", "/me", ({ save }) => {
  settleAccount(save);
  const { id, username, coin, magic_tokens, melee_tokens, ranged_tokens, tier, level, campaign_levels_beaten, early_track_teammates_granted, cooldown_ends_at, queued_action_json, tutorials_seen } = save.user;
  return {
    user: { id, username, coin, magic_tokens, melee_tokens, ranged_tokens, tier, level, campaign_levels_beaten, early_track_teammates_granted, cooldown_ends_at, queued_action_json, ladderTier: ladderTierFor(save.user), tutorials_seen: tutorials_seen || [], cooldown: describeCooldown(save), devToolsEnabled: true },
    roster: save.characters.slice().sort((a, b) => (a.slot_position === null) - (b.slot_position === null) || (a.slot_position || 0) - (b.slot_position || 0)),
  };
});

// Mirrors POST /tutorials/seen in index.js -- idempotent add of one tutorial-popup key to this
// save's permanent seen-list.
route("POST", "/tutorials/seen", ({ save, body }) => {
  const { key } = body || {};
  if (!save.user.tutorials_seen) save.user.tutorials_seen = [];
  const keyErr = tutorialKeyError(key, save.user.tutorials_seen);
  if (keyErr) throw new ApiError(keyErr);
  if (!save.user.tutorials_seen.includes(key)) save.user.tutorials_seen.push(key);
  return { tutorials_seen: save.user.tutorials_seen };
});

// ---- Roster ----
route("POST", "/characters", ({ save, body }) => {
  const { cls, aff, boots } = body || {};
  if (!VALID_CLASSES[cls] || !VALID_CLASSES[cls].includes(aff)) throw new ApiError(`Invalid class/affinity combination: ${cls}/${aff}`);
  if (!VALID_BOOTS.includes(boots || "Power")) throw new ApiError("Invalid boots");
  const loadoutErr = creationLoadoutError(abilityOptions({ cls, aff }), body);
  if (loadoutErr) throw new ApiError(loadoutErr);

  const hasAnyCharacter = save.characters.length > 0;
  // Every character after the free starter costs coin and needs Tier 2 (game/tiers.js).
  if (hasAnyCharacter) {
    const illegal = newFighterIllegality(save.user);
    if (illegal) throw new ApiError(illegal.error);
  }
  if (cls === "Wark" && hasAnyCharacter) {
    const u = save.user;
    if (u.magic_tokens < 1 || u.melee_tokens < 1 || u.ranged_tokens < 1) {
      throw new ApiError("Fielding Wark costs 1 Magic + 1 Melee + 1 Ranged token");
    }
    u.magic_tokens -= 1; u.melee_tokens -= 1; u.ranged_tokens -= 1;
  }
  if (hasAnyCharacter) save.user.coin -= NEW_FIGHTER_COST;

  const slotPosition = hasAnyCharacter ? null : 0;
  const character = {
    id: save.nextCharacterId++, cls, aff, boots: boots || "Power",
    slot3: body.slot3 || null, slot4: body.slot4 || null, special: body.special || null,
    slot_position: slotPosition, level: 1, tactics_json: null, name: null, created_at: nowSqlite(),
  };
  save.characters.push(character);
  return { character };
});

route("GET", "/characters", ({ save }) => ({ characters: save.characters }));

route("POST", "/characters/:id/loadout", ({ save, params, body }) => {
  const character = findCharacter(save, params.id);
  if (!character) throw new ApiError("Character not found");
  const { boots, slot3, slot4, special } = body || {};
  const opts = abilityOptions({ cls: character.cls, aff: character.aff });

  if (boots !== undefined) {
    if (!VALID_BOOTS.includes(boots)) throw new ApiError("Invalid boots");
    character.boots = boots;
  }
  if (slot3 !== undefined) {
    if (slot3 !== null && !opts.slot3choices.some((a) => a.id === slot3)) throw new ApiError(`Invalid Slot 3 choice for ${character.aff} ${character.cls}: ${slot3}`);
    character.slot3 = slot3;
  }
  if (slot4 !== undefined) {
    if (slot4 !== null && !opts.slot4choices.some((a) => a.id === slot4)) throw new ApiError(`Invalid Slot 4 choice: ${slot4}`);
    character.slot4 = slot4;
  }
  if (special !== undefined) {
    if (special !== null && !opts.specialChoices.some((a) => a.id === special)) throw new ApiError(`Invalid Special choice: ${special}`);
    character.special = special;
  }
  if (boots === undefined && slot3 === undefined && slot4 === undefined && special === undefined) {
    throw new ApiError("No loadout fields given (boots/slot3/slot4/special)");
  }
  return { character };
});

route("POST", "/characters/:id/activate", ({ save, params, body }) => {
  const character = findCharacter(save, params.id);
  if (!character) throw new ApiError("Character not found");
  const { slotPosition } = body || {};
  if (!isValidSlotPosition(slotPosition)) throw new ApiError("Slot position must be a whole number, or null to bench");
  if (slotPosition !== null && (slotPosition < 0 || slotPosition >= teamSizeForTier(save.user.tier))) {
    throw new ApiError(`Slot position must be within your current team size (0-${teamSizeForTier(save.user.tier) - 1})`);
  }
  if (slotPosition !== null) {
    const occupied = save.characters.find((c) => c.slot_position === slotPosition && c.id !== character.id);
    if (occupied) throw new ApiError("That slot is already occupied -- deactivate the other character first");
  }
  character.slot_position = slotPosition;
  return { character };
});

route("POST", "/characters/:id/levelup", ({ save, params }) => {
  const character = findCharacter(save, params.id);
  if (!character) throw new ApiError("Character not found");
  const user = save.user;
  const cap = Math.min(MAX_CHARACTER_LEVEL, user.campaign_levels_beaten + 1);
  if (character.level >= cap) throw new ApiError(`This character is already at your account's level cap (${cap}). Beat more campaign levels to raise it.`);
  const cost = character.level;
  if (character.cls === "Wark") {
    if (user.magic_tokens < cost || user.melee_tokens < cost || user.ranged_tokens < cost) throw new ApiError(`Leveling this Wark up costs ${cost} of each token type`);
    user.magic_tokens -= cost; user.melee_tokens -= cost; user.ranged_tokens -= cost;
  } else {
    const col = LADDER_TOKEN_COLUMN[character.cls];
    if (user[col] < cost) throw new ApiError(`Leveling this character up costs ${cost} ${character.cls} tokens`);
    user[col] -= cost;
  }
  character.level += 1;
  return { character, tokens: { coin: user.coin, magic_tokens: user.magic_tokens, melee_tokens: user.melee_tokens, ranged_tokens: user.ranged_tokens } };
});

route("GET", "/characters/:id/tactics", ({ save, params }) => {
  const character = findCharacter(save, params.id);
  if (!character) throw new ApiError("Character not found");
  return { unlocked: character.level >= 11, tactics: upgradeLegacyTargets(parseTactics(character.tactics_json), save.characters) };
});

// ---- Team slots (see game/teams.js): the same model as the server, against `save.teams`. The
// active team's live state is the characters' own slot_position/tactics_json; a team is a
// snapshot refreshed from it right before anything reads or switches it. Saves from before teams
// existed get their first team lazily. ----
function ensureTeams(save) {
  if (!save.teams || !save.teams.length) { save.teams = [{ id: 1, name: "Team 1", active: true, members: [] }]; save.nextTeamId = 2; }
}
function syncActiveTeam(save) {
  ensureTeams(save);
  save.teams.find((t) => t.active).members = snapshotMembers(save.characters);
}
function teamsPayload(save) {
  syncActiveTeam(save);
  return { teams: save.teams.map((t) => describeTeam(t, t.members)) };
}
const findTeam = (save, id) => (save.teams || []).find((t) => String(t.id) === String(id)) || null;

route("GET", "/teams", ({ save }) => teamsPayload(save));
// A new team starts EMPTY (no fielded characters, blank tactics) and isn't activated.
route("POST", "/teams", ({ save }) => {
  syncActiveTeam(save);
  if (save.teams.length >= MAX_TEAMS) throw new ApiError(`You can have at most ${MAX_TEAMS} teams -- delete one first`);
  save.teams.push({ id: save.nextTeamId++, name: nextTeamName(save.teams), active: false, members: [] });
  return teamsPayload(save);
});
// Free, instant, any time: bank the outgoing team's live state, then load the incoming snapshot.
route("POST", "/teams/:id/activate", ({ save, params }) => {
  if (!findTeam(save, params.id)) throw new ApiError("Team not found");
  syncActiveTeam(save);
  const target = findTeam(save, params.id);
  for (const l of loadMembers(save.characters, target.members)) {
    const c = findCharacter(save, l.id);
    c.slot_position = l.slot_position; c.tactics_json = l.tactics_json;
  }
  save.teams.forEach((t) => { t.active = t === target; });
  return teamsPayload(save);
});
route("PUT", "/teams/:id/name", ({ save, params, body }) => {
  const team = findTeam(save, params.id);
  if (!team) throw new ApiError("Team not found");
  const cleaned = cleanCharacterName((body || {}).name);
  if (cleaned.error) throw new ApiError(cleaned.error);
  team.name = cleaned.name || team.name;
  return teamsPayload(save);
});
route("DELETE", "/teams/:id", ({ save, params }) => {
  const team = findTeam(save, params.id);
  if (!team) throw new ApiError("Team not found");
  if (team.active) throw new ApiError("You can't delete the active team -- switch to another team first");
  save.teams = save.teams.filter((t) => t !== team);
  return teamsPayload(save);
});

// Rename a character (cosmetic; an empty name clears it back to the derived "<Affinity> <Class>").
route("PUT", "/characters/:id/name", ({ save, params, body }) => {
  const character = findCharacter(save, params.id);
  if (!character) throw new ApiError("Character not found");
  const cleaned = cleanCharacterName((body || {}).name);
  if (cleaned.error) throw new ApiError(cleaned.error);
  character.name = cleaned.name;
  return { character };
});
route("PUT", "/characters/:id/tactics", ({ save, params, body }) => {
  const character = findCharacter(save, params.id);
  if (!character) throw new ApiError("Character not found");
  if (character.level < 11) throw new ApiError("Tactics unlocks at level 11 -- this character isn't there yet");
  const { rules, fallback } = body || {};
  const unlocks = parseUnlocks(save.user.tactics_unlocks_json);
  const err = validateRuleList(rules || [], fallback || { type: "slot1" }, unlocks);
  if (err) throw new ApiError(err);
  // A switch rule must name one of the OTHER characters in the save.
  for (const ref of [...(rules || []).map((r) => r.action), fallback]) {
    if (!ref || ref.type !== "switch") continue;
    const target = findCharacter(save, ref.targetCharacterId);
    if (!target || target.id === character.id) throw new ApiError("Switch must target another one of your characters");
  }
  const tactics = { rules: rules || [], fallback: fallback || { type: "slot1" } };
  character.tactics_json = JSON.stringify(tactics);
  return { tactics };
});

// ---- Battle: legacy fixed-opponent spar (unused by the current UI, kept for parity) ----
route("POST", "/battle/vs-ai", ({ save }) => {
  settleAccount(save);
  if (save.ladderStreak) throw new ApiError("You have a pending streak decision -- resolve it before starting a new battle");
  const roster = activeRoster(save);
  if (!roster.length) throw new ApiError("You have no active roster to battle with");
  if (!isReady(save.user)) throw new ApiError("Still on cooldown -- wait for the ring to finish");
  startCooldown(save, Date.now());

  const teamL = roster.map((c) => toPlayerFighterSetup(c));
  const oppPool = [
    { cls: "Magic", aff: "Fire", boots: "Power", slot3: null, slot4: null, special: null },
    { cls: "Melee", aff: "Smash", boots: "Fast", slot3: null, slot4: null, special: null },
    { cls: "Ranged", aff: "Bow", boots: "Power", slot3: null, slot4: null, special: null },
    { cls: "Wark", aff: "Wark", boots: "Tank", slot3: null, slot4: null, special: null },
    { cls: "Magic", aff: "Water", boots: "Power", slot3: null, slot4: null, special: null },
  ];
  const teamR = oppPool.slice(0, teamL.length);
  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(save, "ai_preset", "mvp_fixed_opponent", save.user.username, "Fixed Opponent", result);
  if (result.winner === "L") save.user.coin += 10;
  return { battleId, winner: result.winner, turns: result.turns, log: result.log, record, coin: save.user.coin };
});

route("POST", "/campaign/attempt", ({ save }) => {
  settleAccount(save);
  // Picking a different action while a Bank/Push decision is pending just banks it (free, keeps every
  // token already earned) instead of refusing -- in the idle-repeat model the player shouldn't have to
  // hunt down the streak panel to change what they're doing.
  if (save.ladderStreak) applyStreakDecision(save, "bank", Date.now());
  const illegal = campaignAttemptIllegality(save);
  if (illegal) throw new ApiError(illegal);
  const gate = readyOrQueue(save, "campaign", null);
  if (!gate.ready) return { queued: true, kind: "campaign", cooldownEndsAt: gate.cooldownEndsAt, serverNow: gate.serverNow };
  return runCampaignBattle(save, Date.now());
});

route("POST", "/ladder/streak/start", ({ save, body }) => {
  settleAccount(save);
  const { cls } = body || {};
  if (!LADDER_TOKEN_COLUMN[cls]) throw new ApiError("Ladder class must be Magic, Melee, or Ranged");
  // Picking a different action while a Bank/Push decision is pending just banks it (free, keeps every
  // token already earned) instead of refusing -- in the idle-repeat model the player shouldn't have to
  // hunt down the streak panel to change what they're doing.
  if (save.ladderStreak) applyStreakDecision(save, "bank", Date.now());
  const teamL = ladderRosterTeam(save, ladderTierFor(save.user));
  if (!teamL) throw new ApiError("You have no active fighters -- put at least one character on your team");
  const gate = readyOrQueue(save, "ladder", cls);
  if (!gate.ready) return { queued: true, kind: "ladder", cls, cooldownEndsAt: gate.cooldownEndsAt, serverNow: gate.serverNow };
  return runFreshLadderStreak(save, cls, teamL, Date.now());
});

// Same as index.js's POST /ladder/tier: choosing the current tier clears the choice (null), so the
// ladder follows you up as you advance.
route("POST", "/ladder/tier", ({ save, body }) => {
  const { tier } = body || {};
  if (!Number.isInteger(tier) || tier < 1 || tier > save.user.tier) throw new ApiError(`Ladder tier must be between 1 and ${save.user.tier}`);
  save.user.ladder_tier = tier === save.user.tier ? null : tier;
  return { ladderTier: tier };
});
route("POST", "/repeat/stop", ({ save }) => {
  save.user.queued_action_json = null;
  save.user.repeat_notice = null;
  return { ok: true };
});

route("POST", "/ladder/coin/start", ({ save, body }) => {
  settleAccount(save);
  const { role } = body || {};
  if (save.ladderStreak) applyStreakDecision(save, "bank", Date.now());
  const illegal = coinRunIllegality(save, role);
  if (illegal) throw new ApiError(illegal.error);
  const gate = readyOrQueue(save, "coin", role);
  if (!gate.ready) return { queued: true, kind: "coin", cls: role, cooldownEndsAt: gate.cooldownEndsAt, serverNow: gate.serverNow };
  return runCoinLadder(save, role, ladderRosterTeam(save, coinTierFor(save.user)), Date.now());
});

route("GET", "/ladder/streak/status", ({ save }) => {
  settleAccount(save);
  return { cooldown: describeCooldown(save), streak: describeStreak(save) };
});

route("POST", "/ladder/streak/decide", ({ save, body }) => {
  settleAccount(save);
  const { action } = body || {};
  if (action !== "bank" && action !== "push") throw new ApiError("action must be 'bank' or 'push'");
  if (!save.ladderStreak) throw new ApiError("No streak decision pending");
  if (action === "bank") {
    applyStreakDecision(save, "bank", Date.now());
    return { action: "bank", streak: null };
  }
  save.ladderStreak.pending_intent = "push";
  return { action: "push", queued: true, streak: describeStreak(save) };
});

route("GET", "/tactics/catalog", ({ save }) => ({
  conditions: CONDITIONS, actions: ACTIONS, ruleSlotCosts: ADDITIONAL_RULE_SLOTS, fallbackUnlockCost: FALLBACK_UNLOCK_COST,
  statusKeys: STATUS_KEYS, affinities: AFFINITIES,
  unlocks: parseUnlocks(save.user.tactics_unlocks_json), coin: save.user.coin,
}));

route("POST", "/tactics/unlock", ({ save, body }) => {
  const { type, id } = body || {};
  const user = save.user;
  const unlocks = parseUnlocks(user.tactics_unlocks_json);
  let cost;
  if (type === "condition") {
    const def = CONDITIONS.find((c) => c.id === id);
    if (!def) throw new ApiError(`Unknown condition: ${id}`);
    if (unlocks.conditions.includes(id)) throw new ApiError(`Condition '${id}' is already unlocked`);
    cost = def.cost;
    unlocks.conditions = [...unlocks.conditions, id];
  } else if (type === "action") {
    const def = ACTIONS.find((a) => a.id === id);
    if (!def) throw new ApiError(`Unknown action: ${id}`);
    if (unlocks.actions.includes(id)) throw new ApiError(`Action '${id}' is already unlocked`);
    cost = def.cost;
    unlocks.actions = [...unlocks.actions, id];
  } else if (type === "ruleSlot") {
    const next = ADDITIONAL_RULE_SLOTS.find((s) => s.slot === unlocks.ruleSlots + 1);
    if (!next) throw new ApiError("All rule slots are already unlocked");
    cost = next.cost;
    unlocks.ruleSlots = next.slot;
  } else if (type === "fallback") {
    if (unlocks.fallbackConfigurable) throw new ApiError("The configurable fallback is already unlocked");
    cost = FALLBACK_UNLOCK_COST;
    unlocks.fallbackConfigurable = true;
  } else {
    throw new ApiError("type must be 'condition', 'action', 'ruleSlot', or 'fallback'");
  }
  if (user.coin < cost) throw new ApiError(`Unlocking this costs ${cost} coin`);
  user.coin -= cost;
  user.tactics_unlocks_json = JSON.stringify(unlocks);
  return { unlocks, coin: user.coin };
});

route("GET", "/ladder/policies", ({ save }) => ({
  policies: POLICIES, unlockedTier: save.user.unlocked_policy_tier,
  active: { policy: save.user.ladder_policy, depth: save.user.ladder_policy_depth },
}));
route("POST", "/ladder/policies/unlock", ({ save }) => {
  if (!bankPushUnlocked(save)) throw new ApiError(`Ladder policies unlock when one of your fighters reaches level ${BANK_PUSH_UNLOCK_LEVEL}`);
  const user = save.user;
  const next = POLICIES.find((p) => p.tier === user.unlocked_policy_tier + 1);
  if (!next) throw new ApiError("All ladder policies are already unlocked");
  if (user.coin < next.unlockCost) throw new ApiError(`Unlocking this policy costs ${next.unlockCost} coin`);
  user.coin -= next.unlockCost;
  user.unlocked_policy_tier = next.tier;
  return { unlockedTier: next.tier, unlockedPolicy: next.id, coin: user.coin };
});
route("POST", "/ladder/policies/active", ({ save, body }) => {
  if (!bankPushUnlocked(save)) throw new ApiError(`Ladder policies unlock when one of your fighters reaches level ${BANK_PUSH_UNLOCK_LEVEL}`);
  const { policy, depth } = body || {};
  const user = save.user;
  if (!isPolicyUnlocked(user.unlocked_policy_tier, policy)) throw new ApiError(`Policy '${policy}' isn't unlocked yet`);
  let policyDepth = null;
  if (policy === "push_to_fixed_depth") {
    if (!Number.isInteger(depth) || depth < 1) throw new ApiError("depth must be a positive integer for push_to_fixed_depth");
    policyDepth = depth;
  }
  user.ladder_policy = policy;
  user.ladder_policy_depth = policyDepth;
  return { policy, depth: policyDepth };
});

// ---- Manual battle: manualBattle.js's sessions live in its own module-level Map, keyed by our
// one fixed LOCAL_USER_ID -- lost on page reload, same "in-memory, not persisted" tradeoff the
// real server already accepts. ----
route("POST", "/battle/manual/start", ({ save, body }) => {
  const { mode, cls } = body || {};
  if (mode !== "campaign" && mode !== "ladder" && mode !== "coin") throw new ApiError("mode must be 'campaign', 'ladder', or 'coin'");
  if (mode === "coin" && !COIN_LADDERS[cls]) throw new ApiError("Coin ladder must be Stall, Breaker, or Speedster");
  if (mode === "ladder" && !LADDER_TOKEN_COLUMN[cls]) throw new ApiError("Ladder class must be Magic, Melee, or Ranged");
  settleAccount(save);
  // Same as campaign/ladder: a different action while a decision is pending just banks it.
  if (save.ladderStreak) applyStreakDecision(save, "bank", Date.now());
  const user = save.user;
  const roster = activeRoster(save);
  if (roster.length < MIN_TEAM_SIZE) throw new ApiError("You have no active fighters -- put at least one character on your team");
  if (mode === "coin") {
    const illegal = coinRunIllegality(save, cls);
    if (illegal) throw new ApiError(illegal.error);
  }
  if (!isReady(user)) throw new ApiError("Still on cooldown -- manual battles can't be queued, wait for the ring to finish");
  startCooldown(save, Date.now());
  user.queued_action_json = null; // a hands-on battle ends any idle-game repeat
  user.repeat_notice = null;
  if (mode === "coin") spendCoinRunTokens(save, cls); // consumed on entry, even if the fight is forfeited or lost
  // Escrowed while the fight is live, same as index.js: a page reload kills this build's in-memory
  // manual fight, and would otherwise eat the tokens. Starting another manual battle drops it.
  user.manual_coin_escrow = mode === "coin" ? { token: COIN_LADDERS[cls].token, amount: tokenCost(coinTierFor(user)) } : null;

  let teamL, teamR, opponentAff = null, teammatesGranted = [];
  // Token and coin ladders fight at the player's chosen ladder tier (ladderTierFor/coinTierFor) --
  // same as index.js; campaign always uses the current tier.
  const ladderTier = mode === "coin" ? coinTierFor(user) : ladderTierFor(user);
  if (mode === "campaign" && user.tier === 1 && user.level === 10) {
    ({ teamL, teamR, opponentAff } = buildTier1BossAttempt(save));
  } else if (mode === "campaign" && user.tier === 1) {
    ({ teamL, teamR, opponentAff, teammatesGranted } = buildEarlyTrackAttempt(save, user.level));
  } else {
    // A token ladder fights at the player's chosen ladder tier (ladderTierFor), with that tier's
    // team size/rules -- same as index.js.
    const basicsOnly = mode === "ladder" && ladderTier === 1;
    const fightTier = mode === "campaign" ? user.tier : ladderTier;
    teamL = roster.slice(0, teamSizeForTier(fightTier)).map((c) => toPlayerFighterSetup(c, { basicsOnly }));
    // Level 10 is the boss (overwritten unconditionally below) -- generateCampaignLevelTeam only
    // covers 1-9, so skip it here rather than calling it with a level it explicitly rejects.
    teamR = mode === "coin" ? withLadderLevel(generateCoinLadderTeam(cls, teamSizeForTier(ladderTier)), ladderTier) : mode === "ladder" ? withLadderLevel(generateLadderTeam(cls, teamSizeForTier(ladderTier)), ladderTier) : user.level === 10 ? [] : generateCampaignLevelTeam(user.tier, user.level, teamSizeForTier(user.tier)).map((t) => ({ ...t, level: campaignEnemyLevel(user.tier, user.level) }));
    if (mode === "campaign" && user.level === 10) teamR = bossTeamFor(user.tier); // the tier boss (game/bosses.js)
  }
  const meta = {
    mode, ladderClass: cls || null, ladderTier,
    leftName: user.username,
    rightName: mode === "coin" ? `${cls} Coin Ladder T${ladderTier}` : mode === "ladder" ? `${cls} Ladder T${ladderTier}` : `Campaign T${user.tier} L${user.level}`,
    opponentKind: mode === "coin" ? `coin_${cls.toLowerCase()}` : mode === "ladder" ? `ladder_${cls.toLowerCase()}` : "campaign",
    opponentRef: mode === "coin" || mode === "ladder" ? `tier${ladderTier}` : `tier${user.tier}_level${user.level}`,
    opponentAff, teammatesGranted,
  };
  const state = manualBattle.startSession(LOCAL_USER_ID, teamL, teamR, meta);
  return { state };
});
route("GET", "/battle/manual/state", () => {
  const state = manualBattle.getSession(LOCAL_USER_ID);
  if (!state) throw new ApiError("No manual battle in progress");
  return { state };
});
route("POST", "/battle/manual/action", ({ save, body }) => {
  const { actionId } = body || {};
  const outcome = manualBattle.submitAction(LOCAL_USER_ID, actionId);
  if (!outcome.finished) return { finished: false, state: outcome.state };

  const { session, winner } = outcome;
  save.user.manual_coin_escrow = null; // the fight really happened
  const user = save.user;
  const result = {
    winner, initial: session.initial, turnRecords: session.turnRecords, actionLog: session.actionLog,
    startTeamL: session.startTeamL, startActiveL: session.startActiveL, startTeamR: session.startTeamR, startActiveR: session.startActiveR,
  };
  const { battleId, record } = saveBattle(save, session.meta.opponentKind, session.meta.opponentRef, session.meta.leftName, session.meta.rightName, result);

  let coinAwarded = 0, tokensAwarded = 0;
  if (session.meta.mode === "campaign") {
    if (winner === "L") {
      coinAwarded = user.tier * 10;
      ({ tier: user.tier, level: user.level } = advanceCampaign(user.tier, user.level));
      user.coin += coinAwarded;
      user.campaign_levels_beaten += 1;
    }
  } else if (session.meta.mode === "coin") {
    if (winner === "L") { // coin only on a win (the tokens were already spent when the battle started)
      coinAwarded = coinPayout(session.meta.ladderClass, session.meta.ladderTier || user.tier); // the tier it was fought at
      user.coin += coinAwarded;
    }
  } else if (winner === "L") {
    tokensAwarded = session.meta.ladderTier || user.tier; // the tier it was fought at, not the current one
    user[LADDER_TOKEN_COLUMN[LADDER_DROPS[session.meta.ladderClass]]] += tokensAwarded;
  }
  return {
    finished: true, battleId, winner, record, coinAwarded, tokensAwarded, tokensSpent: session.meta.mode === "coin" ? tokenCost(session.meta.ladderTier || user.tier) : 0, spentTokenType: session.meta.mode === "coin" ? COIN_LADDERS[session.meta.ladderClass].token : null, tokenType: tokensAwarded ? LADDER_DROPS[session.meta.ladderClass] : null,
    user: { coin: user.coin, magic_tokens: user.magic_tokens, melee_tokens: user.melee_tokens, ranged_tokens: user.ranged_tokens, tier: user.tier, level: user.level },
    opponentAff: session.meta.opponentAff || null, teammatesGranted: session.meta.teammatesGranted || [],
  };
});
route("POST", "/battle/manual/forfeit", ({ save }) => {
  manualBattle.forfeitSession(LOCAL_USER_ID);
  save.user.manual_coin_escrow = null; // a forfeit keeps the spend
  return { ok: true };
});

route("GET", "/battles", ({ save }) => {
  const rows = save.battles.slice(0, 50);
  return { battles: rows.map(({ turn_log_json, ...b }) => ({ ...b, ...summarizeLeanTeams(JSON.parse(turn_log_json)) })) };
});
route("GET", "/battles/:id", ({ save, params }) => {
  const battle = save.battles.find((b) => String(b.id) === String(params.id));
  if (!battle) throw new ApiError("Battle not found");
  return { battle: { ...battle, record: expandLeanRecord(JSON.parse(battle.turn_log_json)) } };
});

// ---- Chat: needs other players to mean anything -- this build shows one fixed system notice
// instead of pretending to simulate a room of people who aren't there. ----
route("GET", "/chat/messages", ({ query }) => {
  const sinceId = parseInt(query.sinceId, 10) || 0;
  if (sinceId >= 1) return { messages: [] };
  const S = STRINGS.singleplayer;
  return { messages: [{ id: 1, user_id: 0, username: S.chatSystemUsername, body: S.chatOfflineNotice, created_at: nowSqlite() }] };
});
route("POST", "/chat/messages", () => {
  throw new ApiError(STRINGS.singleplayer.chatOfflineNotice);
});

// ---- Duels: challenged from chat -- same reasoning as chat itself, there's no other real
// player in this build to duel. GET endpoints answer honestly (nobody's challenged you, you
// haven't challenged anyone); anything that would actually start a duel refuses with the same
// "needs a live server" shape chat/market already use. ----
route("GET", "/duel/matchup/:userId", () => {
  throw new ApiError(STRINGS.singleplayer.duelOfflineNotice);
});
route("GET", "/duel/challenges", () => ({ incoming: [], outgoing: [], inDuel: false }));
route("POST", "/duel/challenges", () => {
  throw new ApiError(STRINGS.singleplayer.duelOfflineNotice);
});
route("POST", "/duel/challenges/:id/accept", () => {
  throw new ApiError(STRINGS.singleplayer.duelOfflineNotice);
});
route("POST", "/duel/challenges/:id/decline", () => {
  throw new ApiError("Challenge not found");
});
route("POST", "/duel/challenges/:id/cancel", () => {
  throw new ApiError("Challenge not found");
});
// The live turn-by-turn duel itself (index.js's /duel/battle*, duelBattles.js) -- never reachable
// here since no challenge can ever be accepted, so these answer the way the server does for a
// player who isn't in a duel.
route("GET", "/duel/battle", () => {
  throw new ApiError("No duel in progress");
});
route("POST", "/duel/battle/action", () => {
  throw new ApiError("No duel in progress");
});
route("POST", "/duel/battle/forfeit", () => {
  throw new ApiError("No duel in progress");
});

// ---- Token market: same reasoning as chat -- a real order book needs real counterparties. ----
route("GET", "/market/book/:tokenType", ({ params }) => {
  if (!LADDER_TOKEN_COLUMN[params.tokenType]) throw new ApiError("Token type must be Magic, Melee, or Ranged");
  return { buys: [], sells: [], lastTrade: null };
});
route("GET", "/market/orders/mine", () => ({ orders: [] }));
route("POST", "/market/orders", () => {
  throw new ApiError(STRINGS.singleplayer.marketOfflineNotice);
});
route("POST", "/market/orders/:id/cancel", () => {
  throw new ApiError("Order not found");
});

// ---- Leaderboard: still meaningful solo -- it's just this save's own progress. ----
route("GET", "/leaderboard", ({ save }) => ({
  entries: [{ rank: 1, username: save.user.username, tier: save.user.tier, level: save.user.level, coin: save.user.coin }],
}));

// ---- Account settings: no password exists in this build (nothing to authenticate against on a
// single local browser save), so password-change is dropped entirely and "delete" becomes an
// unconditional local wipe -- see docs/index.html's simplified Settings panel. ----
route("POST", "/account/delete", ({ save }) => {
  wipeSave();
  return { ok: true, __wiped: true };
});

// ---- Dev tools: always on in this build -- it's a local playtest/test build, not a production
// server, so there's no NODE_ENV gate to honor (see index.js's DEV_TOOLS_ENABLED for the real one). ----
route("POST", "/dev/reset-cooldown", ({ save }) => {
  save.ladderStreak = null;
  save.user.cooldown_ends_at = null;
  save.user.queued_action_json = null;
  return { ok: true };
});

// =================================================================================================
// The api() entry point itself -- same signature/contract as the real public/index.html's
// fetch-based version: `await api(path, options)` resolves with the parsed JSON body, or throws a
// plain Error whose `.message` is the user-facing reason (never a raw fetch-style Response).
// =================================================================================================
let escrowCheckedThisPage = false; // see the manual-coin-escrow refund in api() below
async function api(path, options = {}) {
  const [pathname, queryString] = path.split("?");
  const query = Object.fromEntries(new URLSearchParams(queryString || ""));
  const method = (options.method || "GET").toUpperCase();
  const body = options.body ? JSON.parse(options.body) : {};

  const matched = matchRoute(method, pathname);
  if (!matched) throw new Error(`No local route for ${method} ${pathname}`);

  const save = loadSave();
  // First call since this page loaded: no manual fight can be live yet (they're in-memory), so any
  // escrow still recorded belongs to one the reload killed -- refund it, like index.js does at boot.
  if (save && save.user && !escrowCheckedThisPage) {
    escrowCheckedThisPage = true;
    const escrow = save.user.manual_coin_escrow;
    if (escrow && LADDER_TOKEN_COLUMN[escrow.token] && escrow.amount > 0) {
      save.user[LADDER_TOKEN_COLUMN[escrow.token]] += escrow.amount;
      save.user.repeat_notice = { reason: "coin_refund", token: escrow.token, amount: escrow.amount };
    }
    save.user.manual_coin_escrow = null;
  }
  if (!save && pathname !== "/signup") throw new Error("No local save yet -- start a new game first");

  // Deliberately NOT awaited: every handler is synchronous, and there must be no yield point
  // between loadSave() above and persistSave() below. The dashboard fires several calls at once
  // (refreshAll's Promise.all of /me, /battles, /ladder/streak/status), and an `await` here let
  // each one load the same stale snapshot -- the last to persist then silently overwrote whatever
  // the first one changed (e.g. a queued campaign that had just auto-fired).
  let responseBody;
  try {
    responseBody = matched.handler({ save, params: matched.params, query, body });
  } catch (e) {
    throw new Error(e.message || "Local request failed");
  }

  // /signup is the one route allowed to hand back a brand-new save object (everything else
  // mutates the already-loaded one in place); /account/delete wipes it instead of persisting.
  if (responseBody && responseBody.__save) {
    persistSave(responseBody.__save);
    const { __save, ...rest } = responseBody;
    return rest;
  }
  if (responseBody && responseBody.__wiped) {
    const { __wiped, ...rest } = responseBody;
    return rest;
  }
  // Recorded AFTER the handler ran: its settleAccount must judge missed rings against when the
  // player last used the game, not this very call (see index.js's requireAuth for the same rule).
  if (save.user) save.user.last_active_at = new Date().toISOString();
  persistSave(save);
  return responseBody || {};
}

window.api = api;
window.__localApiHasSave = () => !!loadSave();
})();
