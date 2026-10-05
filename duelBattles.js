// Live, turn-by-turn PvP duel sessions -- a duel is a manual battle with a human on BOTH sides.
// Server-only plumbing next to duelChallenges.js (which holds the pending "someone asked" step
// before this one starts).
//
// Turn model: both players choose simultaneously, then the turn resolves through the same
// resolveTeamTurn every other battle uses -- the engine already takes both sides' actions at once,
// it's just never had a second human supplying the other one. After a turn, whoever's active
// fighter fainted (either side, or both) picks a replacement before the next turn starts.
//
// Every choice has a deadline (TURN_MS). A side that hasn't chosen by then gets the AI's pick
// (chooseAction/chooseForcedSwitch), so a player who walks away can't stall the other forever.
// Deadlines are evaluated lazily on each access via tick(), in simulated time (each auto-resolved
// step's deadline counts from the previous one's, not from "now") -- so a duel both players
// abandoned plays itself out correctly the next time anyone looks at it.
//
// No rewards and no cooldown: a duel never touches coin, tokens, the cooldown ring, or the queued
// idle action. The only thing that persists is the finished battle, via the onFinish hook the
// caller (index.js) supplies -- this module deliberately knows nothing about the database, the
// same split game/manualBattle.js makes. Sessions live in memory; a server restart loses any duel
// in progress, the same tradeoff manualBattle.js and duelChallenges.js already accept.
const {
  instantiateTeams, snapshotSide, computeSwitchTargets, chooseAction, chooseForcedSwitch, resolveSubmittedActionId,
} = require("./game/battleEngine.js");
const { resolveTeamTurn } = require("./game/scenario.js");
const { fighterDisplayName } = require("./game/harness.js");
const { buildLegalActions, redactedOpponentSnapshot } = require("./game/manualBattle.js");

const TURN_MS = 60 * 1000;
const MAX_TURNS = 60; // same cap runBattle uses -- a stalemate ends as a draw
const RESULT_TTL_MS = 10 * 60 * 1000; // how long a finished duel's result waits to be picked up

class DuelBattleError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

let nextId = 1;
const duels = new Map(); // id -> duel
const byUser = new Map(); // userId -> duel id (one duel per user at a time)

const otherSide = (s) => (s === "L" ? "R" : "L");
const teamOf = (d, s) => (s === "L" ? d.teamL : d.teamR);
const activeOf = (d, s) => (s === "L" ? d.activeL : d.activeR);
const sideOf = (d, userId) => (d.users.L === userId ? "L" : "R");

function livingSwitches(team, activeIdx) {
  return computeSwitchTargets(team, activeIdx)
    .filter((s) => !s.dead)
    .map((s) => ({ id: s.id, targetIndex: s.targetIndex, aff: team[s.targetIndex].aff, cls: team[s.targetIndex].cls }));
}

function start({ challenger, target, teamLSetup, teamRSetup, tier, teamSize, fairFight = false, onFinish }, now = Date.now()) {
  if (activeFor(challenger.id, now) || activeFor(target.id, now)) throw new DuelBattleError("One of you is already in a duel", 409);
  const { teamL, teamR } = instantiateTeams(teamLSetup, teamRSetup);
  const duel = {
    id: nextId++,
    users: { L: challenger.id, R: target.id },
    names: { L: challenger.username, R: target.username },
    tier, teamSize, fairFight, onFinish,
    teamL, teamR, activeL: 0, activeR: 0,
    startTeamL: teamL, startActiveL: 0, startTeamR: teamR, startActiveR: 0,
    initial: { left: snapshotSide(teamL, 0), right: snapshotSide(teamR, 0) },
    turnNum: 1,
    turnRecords: [],
    actionLog: [],
    phase: "choose", // "choose" (both pick an action) | "replace" (fainted side(s) pick a replacement)
    pending: { L: null, R: null },
    needsReplacement: { L: false, R: false },
    deadline: now + TURN_MS,
    lastTurn: null,
    result: null, // { winner: 'L'|'R'|'draw', forfeitedBy: 'L'|'R'|null, battleIds: { L, R } }
    finishedAt: null,
  };
  duels.set(duel.id, duel);
  byUser.set(challenger.id, duel.id);
  byUser.set(target.id, duel.id);
  return duel;
}

function finish(d, winner, at, forfeitedBy = null) {
  d.result = { winner, forfeitedBy, battleIds: { L: null, R: null } };
  d.finishedAt = at;
  if (d.onFinish) {
    d.result.battleIds = d.onFinish(d, {
      winner, forfeit: forfeitedBy ? true : undefined,
      initial: d.initial, turnRecords: d.turnRecords, actionLog: d.actionLog,
      startTeamL: d.startTeamL, startActiveL: d.startActiveL, startTeamR: d.startTeamR, startActiveR: d.startActiveR,
    });
  }
}

function resolveTurn(d, at) {
  const A = resolveSubmittedActionId(d.pending.L, d.teamL[d.activeL]);
  const B = resolveSubmittedActionId(d.pending.R, d.teamR[d.activeR]);
  let mid = null;
  const result = resolveTeamTurn(
    { teamL: d.teamL, activeL: d.activeL, teamR: d.teamR, activeR: d.activeR },
    A, B, d.turnNum, (m) => { mid = m; }
  );
  const half = mid
    ? { firstSide: mid.firstSide, log: mid.logSoFar, left: snapshotSide(mid.teamL, mid.activeL), right: snapshotSide(mid.teamR, mid.activeR) }
    : null;

  d.teamL = result.teamL; d.teamR = result.teamR;
  d.activeL = result.activeL; d.activeR = result.activeR;
  d.teamL[d.activeL].revealed = true;
  d.teamR[d.activeR].revealed = true;
  d.turnRecords.push({
    turnNum: d.turnNum, log: result.turnLog, half,
    left: snapshotSide(d.teamL, d.activeL), right: snapshotSide(d.teamR, d.activeR),
  });
  // result.firstSide, not the preview's (it never runs on a switch turn) -- see manualBattle.js.
  d.actionLog.push({ a: d.pending.L, b: d.pending.R, first: result.firstSide, switchL: null, switchR: null });
  d.lastTurn = { log: [...result.turnLog] };
  d.pending = { L: null, R: null };

  if (result.winner) return finish(d, result.winner, at);
  d.turnNum += 1;
  if (d.turnNum > MAX_TURNS) return finish(d, "draw", at);

  const needsL = d.teamL[d.activeL].hp <= 0 && d.teamL.some((f) => f.hp > 0);
  const needsR = d.teamR[d.activeR].hp <= 0 && d.teamR.some((f) => f.hp > 0);
  d.needsReplacement = { L: needsL, R: needsR };
  d.phase = needsL || needsR ? "replace" : "choose";
  d.deadline = at + TURN_MS;
}

function applyReplacements(d, at) {
  const entry = d.actionLog[d.actionLog.length - 1];
  for (const side of ["L", "R"]) {
    if (!d.needsReplacement[side]) continue;
    const idx = d.pending[side];
    const team = teamOf(d, side);
    if (side === "L") d.activeL = idx; else d.activeR = idx;
    team[idx].revealed = true;
    // Recorded onto the turn that caused the faint, exactly like manualBattle.js does for its one
    // human side -- replayBattleFromLog prefers these over its "first alive" default.
    if (side === "L") entry.switchL = idx; else entry.switchR = idx;
    d.lastTurn.log.push(`${d.names[side]} sends in ${fighterDisplayName(team[idx].aff, team[idx].cls)}.`);
  }
  d.phase = "choose";
  d.needsReplacement = { L: false, R: false };
  d.pending = { L: null, R: null };
  d.deadline = at + TURN_MS;
}

function readyToAdvance(d) {
  if (d.phase === "choose") return d.pending.L !== null && d.pending.R !== null;
  return (!d.needsReplacement.L || d.pending.L !== null) && (!d.needsReplacement.R || d.pending.R !== null);
}

function advanceIfReady(d, at) {
  if (!readyToAdvance(d)) return;
  if (d.phase === "choose") resolveTurn(d, at);
  else applyReplacements(d, at);
}

// Fills in the AI's choice for every side that's past its deadline without one.
function autofill(d) {
  for (const side of ["L", "R"]) {
    if (d.pending[side] !== null) continue;
    const team = teamOf(d, side), active = activeOf(d, side);
    if (d.phase === "replace") {
      if (d.needsReplacement[side]) d.pending[side] = chooseForcedSwitch(team);
    } else {
      const opp = otherSide(side);
      d.pending[side] = chooseAction(team[active], active, team, teamOf(d, opp)[activeOf(d, opp)], teamOf(d, opp)).id;
    }
  }
}

function tick(d, now) {
  while (!d.result && now >= d.deadline) {
    const at = d.deadline;
    autofill(d);
    advanceIfReady(d, at);
  }
}

function purgeStale(now) {
  for (const [id, d] of duels) {
    if (d.result && now - d.finishedAt > RESULT_TTL_MS) {
      duels.delete(id);
      for (const side of ["L", "R"]) if (byUser.get(d.users[side]) === id) byUser.delete(d.users[side]);
    }
  }
}

function duelFor(userId, now) {
  purgeStale(now);
  const id = byUser.get(userId);
  const d = id ? duels.get(id) : null;
  if (d) tick(d, now);
  return d || null;
}

// True while the user is in an UNFINISHED duel -- a finished one waiting for its result to be
// picked up doesn't block starting another.
function activeFor(userId, now = Date.now()) {
  const d = duelFor(userId, now);
  return !!d && !d.result;
}

// Everything from the requesting player's own perspective: "left" is always their team, "right"
// the opponent's (bench redacted by the same hidden-information rule as manual battles), and
// `winner` is 'L' when they won -- the same shape /battle/manual/state returns, plus the waiting
// and deadline fields a two-human battle needs.
function describe(d, side, now) {
  const opponentName = d.names[otherSide(side)];
  if (d.result) {
    const { winner, forfeitedBy, battleIds } = d.result;
    return {
      finished: true, opponentName,
      winner: winner === "draw" ? "draw" : winner === side ? "L" : "R",
      forfeit: forfeitedBy ? (forfeitedBy === side ? "you" : "opponent") : null,
      battleId: battleIds[side],
    };
  }
  const mine = teamOf(d, side), myActive = activeOf(d, side);
  const theirs = teamOf(d, otherSide(side)), theirActive = activeOf(d, otherSide(side));
  const replacing = d.phase === "replace" && d.needsReplacement[side];
  const waiting = d.pending[side] !== null || (d.phase === "replace" && !d.needsReplacement[side]);
  const none = { moves: [], special: null, switches: [] };
  return {
    finished: false, opponentName, tier: d.tier, teamSize: d.teamSize, fairFight: d.fairFight,
    turnNum: d.turnNum,
    left: snapshotSide(mine, myActive),
    right: redactedOpponentSnapshot(theirs, theirActive),
    awaitingForcedSwitch: replacing && !waiting,
    waitingForOpponent: waiting,
    legalActions: waiting ? none : replacing ? { ...none, switches: livingSwitches(mine, myActive) } : buildLegalActions(mine[myActive], myActive, mine),
    msRemaining: Math.max(0, d.deadline - now),
    lastTurn: d.lastTurn,
  };
}

// Returns the player's current view, or null when they're not in a duel. Reading a FINISHED
// duel's result releases the player from it (so it's reported exactly once per side).
function getState(userId, now = Date.now()) {
  const d = duelFor(userId, now);
  if (!d) return null;
  const side = sideOf(d, userId);
  const state = describe(d, side, now);
  if (d.result) byUser.delete(userId);
  return state;
}

function submit(userId, actionId, now = Date.now()) {
  const d = duelFor(userId, now);
  if (!d || d.result) throw new DuelBattleError("No duel in progress", 404);
  if (typeof actionId !== "string" || !actionId) throw new DuelBattleError("actionId is required", 400);
  const side = sideOf(d, userId);
  if (d.pending[side] !== null) throw new DuelBattleError("You've already chosen -- waiting on your opponent", 409);
  const team = teamOf(d, side), active = activeOf(d, side);

  if (d.phase === "replace") {
    if (!d.needsReplacement[side]) throw new DuelBattleError("Waiting on your opponent to send in a fighter", 409);
    const match = livingSwitches(team, active).find((s) => s.id === actionId);
    if (!match) throw new DuelBattleError("You must send in a living teammate first", 400);
    d.pending[side] = match.targetIndex;
  } else {
    const legal = buildLegalActions(team[active], active, team);
    if (actionId.startsWith("switch_")) {
      if (!legal.switches.some((s) => s.id === actionId)) throw new DuelBattleError("That switch isn't legal right now", 400);
    } else {
      const candidate = [...legal.moves, legal.special].filter(Boolean).find((a) => a.id === actionId);
      if (!candidate) throw new DuelBattleError("That action isn't available right now", 400);
      if (!candidate.affordable) throw new DuelBattleError("You can't afford that action right now", 402);
    }
    d.pending[side] = actionId;
  }
  advanceIfReady(d, now);
  return getState(userId, now);
}

function forfeit(userId, now = Date.now()) {
  const d = duelFor(userId, now);
  if (!d || d.result) throw new DuelBattleError("No duel in progress", 404);
  const side = sideOf(d, userId);
  finish(d, otherSide(side), now, side);
  return getState(userId, now);
}

// Advances every unfinished duel past its deadlines. Duels otherwise only tick when a participant
// looks at them, so one both players walked away from would sit unresolved -- and its onFinish
// (which saves it and announces the result in chat) unfired -- until one of them came back.
//
// Runs on a timer, outside Express's error handler -- so a throw from one duel (e.g. its onFinish
// failing to save) is caught and reported per duel instead of crashing the whole server.
function sweep(now = Date.now(), onError = (e) => console.error("[duel sweep]", e)) {
  purgeStale(now);
  for (const d of duels.values()) {
    if (d.result) continue;
    try { tick(d, now); } catch (e) { onError(e, d); }
  }
}

module.exports = { TURN_MS, MAX_TURNS, DuelBattleError, start, getState, submit, forfeit, activeFor, sweep };
