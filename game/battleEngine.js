// Server-authoritative battle resolution. This is the actual point of a server-side battle
// endpoint: the client sends roster IDs, never a battle RESULT, and the server is the only thing
// that ever runs resolveTeamTurn -- a client-trusted outcome would be trivially cheatable the
// moment real PvP exists. Both sides are AI-controlled for now (matches the "idle team" framing
// -- there's no live player input mid-battle yet); this is the exact decision-making pattern
// already proven correct in capture_battle.js, just returning a plain result object instead of
// writing a JSON file.
const { makeFighter, abilityOptions, scoreAiCandidates } = require("./harness.js");
const { resolveTeamTurn, resolveActionId } = require("./scenario.js");

// Same status-tag list and per-turn snapshot shape as capture_battle.js, so a real player's
// battle can be replayed in battle-replay-viewer.html exactly like an AI-preset matchup can --
// this is what schema.sql's turn_log_json comment already promises ("matches the shape
// capture_battle.js already produces") but wasn't actually true until this was added.
const STATUS_FLAGS = [
  { key: "frozen", label: "Frozen" },
  { key: "stunnedActive", label: "Stunned" },
  { key: "chilled", label: "Chilled" },
  { key: "slowActive", label: "Slowed" },
  { key: "hamstrungActive", label: "Hamstrung" },
  { key: "grappleActive", label: "Grappled" },
  { key: "toxinActive", label: "Toxin" },
];
function statusTagsFor(fighter) {
  return STATUS_FLAGS.filter(({ key }) => fighter[key]).map(({ label }) => label);
}
function snapshotSide(team, activeIdx) {
  const active = team[activeIdx];
  return {
    active: {
      aff: active.aff, cls: active.cls,
      hp: active.hp, maxHp: active.maxHp, mana: active.mana, maxMana: active.maxMana,
      statuses: statusTagsFor(active),
    },
    bench: team.map((f, i) => ({
      aff: f.aff, cls: f.cls, hp: f.hp, maxHp: f.maxHp, isActive: i === activeIdx, alive: f.hp > 0,
    })),
  };
}

function computeFighterMoves(f) {
  const opts = abilityOptions({ cls: f.cls, aff: f.aff });
  // basicsOnly (Tier 1 campaign track, see EARLY_GAME_TRACK_DESIGN.md): no Signature, Slot 3/4 --
  // own basic only. Not just "no slot3/slot4 configured" -- Signature is otherwise always free
  // and unconditional, so it has to be excluded explicitly here, not by omission upstream.
  if (f.basicsOnly) return [opts.slot1];
  const s3 = opts.slot3choices.find((a) => a.id === f.slot3Id);
  const s4 = opts.slot4choices.find((a) => a.id === f.slot4Id);
  return [opts.slot1, opts.slot2, s3, s4].filter(Boolean);
}
function computeFighterSpecial(f) {
  if (f.basicsOnly) return null;
  const opts = abilityOptions({ cls: f.cls, aff: f.aff });
  return !f.specialUsed ? opts.specialChoices.find((a) => a.id === f.specialId) : null;
}
function computeSwitchTargets(team, activeIdx) {
  return team.map((tf, i) => ({ tf, i })).filter(({ i }) => i !== activeIdx).map(({ tf, i }) => ({
    id: `switch_${i}`, name: "switch", manaCost: 0, targetIndex: i, isSwitch: true, dead: tf.hp <= 0,
  }));
}
function perfectKnowledgeOf(trueBoots) {
  const belief = { Fast: 0, Power: 0, Tank: 0 };
  // trueBoots is falsy for a Tier 1 (no-boots-yet) fighter -- leave the belief all-zero rather
  // than writing a bogus "null"-keyed entry into it (JS coerces belief[null] to the string key
  // "null", which downstream boots-guessing code then can't look up in BOOTS, crashing). This is
  // only a heuristic AI scoring input, not the fighter's real (correctly boots-less) stats used
  // for actual damage/speed resolution, so an all-zero belief here just means the AI's opponent
  // turn-order guess arbitrarily defaults to Fast rather than knowing there are no boots at all.
  if (trueBoots) belief[trueBoots] = 1;
  return { bootsBelief: belief, knownSlot3: true, knownSlot4: true, knownSpecial: true };
}
function resolveAiActionId(id, fighter) {
  if (id.startsWith("switch_")) return { kind: "switch", targetIndex: parseInt(id.slice("switch_".length), 10) };
  return resolveActionId(id, fighter.cls, fighter.aff);
}
// Same id resolution the AI path uses (resolveAiActionId), exposed under a name that doesn't
// imply "AI" -- a manual/human-submitted action id is resolved exactly the same way, since the
// engine has never distinguished "AI's action" from "player's action" as different kinds of
// input (see battle-prototype.jsx's getAction/setActionL/setActionR -- one interface, either
// side can be a human clicking a button or code choosing on their behalf).
const resolveSubmittedActionId = resolveAiActionId;
function chooseAction(activeFighter, activeIdx, team, oppActiveFighter, oppTeam) {
  const moves = computeFighterMoves(activeFighter);
  const special = computeFighterSpecial(activeFighter);
  const switches = computeSwitchTargets(team, activeIdx);
  const knowledge = perfectKnowledgeOf(oppActiveFighter.boots);
  const candidates = scoreAiCandidates(activeFighter, team, oppActiveFighter, knowledge, moves, special, switches, oppTeam);
  const id = candidates.length ? candidates[0].id : "basic_own";
  return resolveAiActionId(id, activeFighter);
}
function chooseForcedSwitch(team) {
  const alive = team.map((f, i) => i).filter((i) => team[i].hp > 0);
  return alive.length ? alive[0] : null;
}

// Builds the two instantiated teams a battle starts from -- shared by runBattle (full-auto) and
// game/manualBattle.js (one action at a time, human-driven). Also sets the starting active
// fighter's `revealed` flag on each side, matching the exact convention battle-prototype.jsx's
// own React state-init already uses ("starting lead fighter is on the field from turn 1") --
// this field is a plain data flag on the fighter object, not something resolveTeamTurn itself
// maintains, so whatever drives the battle (this file, or the JSX) is responsible for flipping
// it on the initial pair and on every subsequent switch-in.
function instantiateTeams(teamLSetup, teamRSetup) {
  const teamL = teamLSetup.map((s) => makeFighter(s.cls, s.aff, s.boots, s.slot3, s.slot4, s.special, s.basicsOnly, s.level));
  const teamR = teamRSetup.map((s) => makeFighter(s.cls, s.aff, s.boots, s.slot3, s.slot4, s.special, s.basicsOnly, s.level));
  if (teamL[0]) teamL[0].revealed = true;
  if (teamR[0]) teamR[0].revealed = true;
  return { teamL, teamR };
}

// setup: [{cls, aff, boots, slot3, slot4, special}, ...] -- the plain shape already used
// throughout meta_sim.js/ai_presets.js/capture_battle.js, so anything that already produces
// legal rosters in this codebase can feed straight into this without translation.
function runBattle(teamLSetup, teamRSetup, maxTurns = 60) {
  let { teamL, teamR } = instantiateTeams(teamLSetup, teamRSetup);
  let activeL = 0, activeR = 0;
  const initial = { left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) };
  const fullLog = [];
  const turnRecords = [];

  for (let turn = 1; turn <= maxTurns; turn++) {
    if (!teamL.some((f) => f.hp > 0) || !teamR.some((f) => f.hp > 0)) break;
    const A = chooseAction(teamL[activeL], activeL, teamL, teamR[activeR], teamR);
    const B = chooseAction(teamR[activeR], activeR, teamR, teamL[activeL], teamL);
    let mid = null;
    const result = resolveTeamTurn({ teamL, activeL, teamR, activeR }, A, B, turn, (m) => { mid = m; });
    const half = mid ? {
      firstSide: mid.firstSide, log: mid.logSoFar,
      left: snapshotSide(mid.teamL, mid.activeL), right: snapshotSide(mid.teamR, mid.activeR),
    } : null;
    fullLog.push(...result.turnLog);
    teamL = result.teamL; teamR = result.teamR; activeL = result.activeL; activeR = result.activeR;
    if (result.winner) {
      turnRecords.push({ turnNum: turn, log: result.turnLog, half, left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) });
      return { winner: result.winner, turns: turn, log: fullLog, initial, turnRecords };
    }
    if (teamL[activeL].hp <= 0 && teamL.some((f) => f.hp > 0)) {
      const t = chooseForcedSwitch(teamL);
      if (t === null) {
        turnRecords.push({ turnNum: turn, log: result.turnLog, half, left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) });
        return { winner: "R", turns: turn, log: fullLog, initial, turnRecords };
      }
      activeL = t;
    }
    if (teamR[activeR].hp <= 0 && teamR.some((f) => f.hp > 0)) {
      const t = chooseForcedSwitch(teamR);
      if (t === null) {
        turnRecords.push({ turnNum: turn, log: result.turnLog, half, left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) });
        return { winner: "L", turns: turn, log: fullLog, initial, turnRecords };
      }
      activeR = t;
    }
    turnRecords.push({ turnNum: turn, log: result.turnLog, half, left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) });
  }
  return { winner: "draw", turns: maxTurns, log: fullLog, initial, turnRecords };
}

module.exports = {
  runBattle, instantiateTeams, snapshotSide,
  computeFighterMoves, computeFighterSpecial, computeSwitchTargets,
  chooseAction, chooseForcedSwitch, resolveSubmittedActionId,
};
