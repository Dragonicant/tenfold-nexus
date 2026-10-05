// Manual (player-driven, one action at a time) battle sessions -- the counterpart to
// battleEngine.js's runBattle(), which resolves an entire AI-vs-AI battle in one call. This
// module is the actual "manual battle" feature: everything it calls into (resolveTeamTurn,
// canAfford, computeFighterMoves/Special/SwitchTargets) already existed and was already proven
// correct by battle-prototype.jsx's own fully-manual, both-sides-clickable UI -- that UI was
// just never connected to a real server-side session or a real player's roster. This module is
// that connection: same engine calls, real roster, real opponent generation, real persistence
// on completion.
//
// Sessions live in memory, keyed by userId -- one manual battle in progress per user at a time.
// Starting a new one silently replaces an abandoned one (nothing is wagered until a battle
// actually finishes, so there's no loss in letting an unfinished attempt just evaporate). Lost on
// server restart, the same tradeoff already accepted elsewhere in this project for anything that
// isn't written to the database.
const {
  instantiateTeams, snapshotSide, computeFighterMoves, computeFighterSpecial,
  computeSwitchTargets, chooseAction, chooseForcedSwitch, resolveSubmittedActionId,
} = require("./battleEngine.js");
const { resolveTeamTurn } = require("./scenario.js");
const { canAfford, fighterDisplayName } = require("./harness.js");
const { moveInfo } = require("./moveCatalog.js");

const sessions = new Map();

class ManualBattleError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// The player's own legal actions for their currently-active fighter: moves, an optional Special
// (omitted outright once used -- there's nothing legal left to show for it), and switches to any
// living benched teammate. `affordable` is server-computed via the same canAfford the engine
// itself checks, not re-derived client-side, so the client's button-graying can never drift out
// of sync with what the server will actually accept.
function buildLegalActions(fighter, activeIdx, team) {
  // moveInfo adds the display fields (key, kind, affinity, power, speed, priority) the move buttons
  // render -- the same ones the Guide's Move Compendium shows (game/moveCatalog.js). `id` stays the
  // engine's action id, which is what gets submitted back.
  const moves = computeFighterMoves(fighter).map((a) => ({
    ...moveInfo(a), id: a.id, note: a.note || "", affordable: canAfford(fighter, a),
  }));
  const specialRaw = computeFighterSpecial(fighter);
  const special = specialRaw
    ? { ...moveInfo(specialRaw), id: specialRaw.id, note: specialRaw.note || "", affordable: canAfford(fighter, specialRaw) }
    : null;
  const switches = computeSwitchTargets(team, activeIdx)
    .filter((s) => !s.dead)
    .map((s) => ({ id: s.id, targetIndex: s.targetIndex, aff: team[s.targetIndex].aff, cls: team[s.targetIndex].cls }));
  return { moves, special, switches };
}

// The opponent's bench is redacted to match the documented hidden-information rule (an
// unrevealed fighter shows only its class, never its affinity) -- `fighter.revealed` is the
// same field battle-prototype.jsx's own React state already maintains by hand for exactly this
// purpose; this module is just the server-side caller responsible for keeping it honest instead
// of a browser's click handlers.
function redactedOpponentSnapshot(team, activeIdx) {
  const snap = snapshotSide(team, activeIdx);
  return {
    active: snap.active,
    // An unrevealed fighter shows only its class and HP (what the battle screen draws for a "?" tile);
    // its affinity and level stay secret until it comes in.
    bench: snap.bench.map((b, i) => (team[i].revealed ? { ...b, hidden: false } : { ...b, aff: null, level: null, hidden: true })),
  };
}

function describeState(session) {
  const forcedSwitch = session.awaitingForcedSwitch === "L";
  const fighter = session.teamL[session.activeL];
  return {
    turnNum: session.turnNum,
    left: snapshotSide(session.teamL, session.activeL),
    right: redactedOpponentSnapshot(session.teamR, session.activeR),
    awaitingForcedSwitch: forcedSwitch,
    legalActions: forcedSwitch
      ? { moves: [], special: null, switches: computeSwitchTargets(session.teamL, session.activeL).filter((s) => !s.dead).map((s) => ({ id: s.id, targetIndex: s.targetIndex, aff: session.teamL[s.targetIndex].aff, cls: session.teamL[s.targetIndex].cls })) }
      : buildLegalActions(fighter, session.activeL, session.teamL),
    lastTurn: session.lastTurn,
  };
}

function startSession(userId, teamLSetup, teamRSetup, meta) {
  const { teamL, teamR } = instantiateTeams(teamLSetup, teamRSetup);
  const session = {
    userId, meta,
    teamL, teamR, activeL: 0, activeR: 0,
    // Kept alongside the evolving teamL/teamR above -- these never change, so a finished
    // session's saveBattle call can persist them as the lean replay's starting point (see
    // battleEngine.js's replayBattleFromLog).
    startTeamL: teamL, startActiveL: 0, startTeamR: teamR, startActiveR: 0,
    turnNum: 1,
    initial: { left: snapshotSide(teamL, 0), right: snapshotSide(teamR, 0) },
    turnRecords: [],
    actionLog: [],
    fullLog: [],
    awaitingForcedSwitch: null,
    lastTurn: null,
  };
  sessions.set(userId, session);
  return describeState(session);
}

function getSession(userId) {
  const session = sessions.get(userId);
  return session ? describeState(session) : null;
}

function forfeitSession(userId) {
  sessions.delete(userId);
}

// Resolves the player's single submitted action. Returns either `{ finished: false, state }` to
// keep playing, or `{ finished: true, winner, session }` once the battle ends -- the caller
// (index.js) owns turning that into a saved battle record and awarding rewards, since this
// module deliberately knows nothing about the database.
function submitAction(userId, actionId) {
  const session = sessions.get(userId);
  if (!session) throw new ManualBattleError("No manual battle in progress -- start one first", 404);
  if (typeof actionId !== "string" || !actionId) throw new ManualBattleError("actionId is required", 400);

  if (session.awaitingForcedSwitch === "L") {
    const legalSwitches = computeSwitchTargets(session.teamL, session.activeL).filter((s) => !s.dead);
    const match = legalSwitches.find((s) => s.id === actionId);
    if (!match) throw new ManualBattleError("You must send in a living teammate first", 400);
    session.activeL = match.targetIndex;
    session.teamL[match.targetIndex].revealed = true;
    session.awaitingForcedSwitch = null;
    session.lastTurn = { log: [`You send in ${fighterDisplayName(session.teamL[match.targetIndex].aff, session.teamL[match.targetIndex].cls)}.`], half: null };
    // This is the PLAYER's own choice of which living teammate to send in, which can differ from
    // chooseForcedSwitch's "first alive" default an AI/replay would otherwise assume -- recorded
    // onto the actionLog entry for the turn that caused the faint (the one just pushed below,
    // before this forced-switch request came in) so replayBattleFromLog reconstructs the same pick.
    const last = session.actionLog[session.actionLog.length - 1];
    if (last) last.switchL = match.targetIndex;
    return { finished: false, state: describeState(session) };
  }

  const fighter = session.teamL[session.activeL];
  const legal = buildLegalActions(fighter, session.activeL, session.teamL);
  let playerAction;
  if (actionId.startsWith("switch_")) {
    const match = legal.switches.find((s) => s.id === actionId);
    if (!match) throw new ManualBattleError("That switch isn't legal right now", 400);
    playerAction = { kind: "switch", targetIndex: match.targetIndex, id: actionId };
  } else {
    const candidate = [...legal.moves, legal.special].filter(Boolean).find((a) => a.id === actionId);
    if (!candidate) throw new ManualBattleError("That action isn't available right now", 400);
    if (!candidate.affordable) throw new ManualBattleError("You can't afford that action right now", 402);
    playerAction = resolveSubmittedActionId(actionId, fighter);
  }

  const aiAction = chooseAction(session.teamR[session.activeR], session.activeR, session.teamR, session.teamL[session.activeL], session.teamL);

  let mid = null;
  const result = resolveTeamTurn(
    { teamL: session.teamL, activeL: session.activeL, teamR: session.teamR, activeR: session.activeR },
    playerAction, aiAction, session.turnNum, (m) => { mid = m; }
  );
  const half = mid
    ? { firstSide: mid.firstSide, log: mid.logSoFar, left: snapshotSide(mid.teamL, mid.activeL), right: snapshotSide(mid.teamR, mid.activeR) }
    : null;

  session.teamL = result.teamL; session.teamR = result.teamR;
  session.activeL = result.activeL; session.activeR = result.activeR;
  session.teamL[session.activeL].revealed = true;
  session.teamR[session.activeR].revealed = true;

  session.fullLog.push(...result.turnLog);
  session.turnRecords.push({
    turnNum: session.turnNum, log: result.turnLog, half,
    left: snapshotSide(session.teamL, session.activeL), right: snapshotSide(session.teamR, session.activeR),
  });
  // result.firstSide, not the half-turn preview's: the preview never runs on a switch turn, and a switch turn can still
  // have an order-dependent attack and a speed tie -- a null here would let the replay re-flip it (see resolveTeamTurn).
  const actionEntry = { a: playerAction.id, b: aiAction.id, first: result.firstSide, switchL: null, switchR: null };
  session.actionLog.push(actionEntry);
  session.lastTurn = { log: result.turnLog, half };

  if (result.winner) {
    sessions.delete(userId);
    return { finished: true, winner: result.winner, session };
  }

  if (session.teamL[session.activeL].hp <= 0 && session.teamL.some((f) => f.hp > 0)) {
    session.awaitingForcedSwitch = "L"; // actionEntry.switchL is filled in once the player picks (see the top of this function)
  }
  if (session.teamR[session.activeR].hp <= 0 && session.teamR.some((f) => f.hp > 0)) {
    const t = chooseForcedSwitch(session.teamR);
    session.activeR = t;
    session.teamR[t].revealed = true;
    actionEntry.switchR = t;
    // The opponent's replacement is announced too (the player's own pick has its own line above).
    session.lastTurn.log = [...session.lastTurn.log, `Opponent sends in ${fighterDisplayName(session.teamR[t].aff, session.teamR[t].cls)}.`];
  }
  session.turnNum += 1;
  return { finished: false, state: describeState(session) };
}

// buildLegalActions/redactedOpponentSnapshot are also used by the server-only PvP duel sessions
// (duelBattles.js) -- same legality and hidden-information rules, just with a human on both sides.
module.exports = { startSession, getSession, submitAction, forfeitSession, ManualBattleError, buildLegalActions, redactedOpponentSnapshot };
