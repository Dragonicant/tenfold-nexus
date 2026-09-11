// Server-authoritative battle resolution. This is the actual point of a server-side battle
// endpoint: the client sends roster IDs, never a battle RESULT, and the server is the only thing
// that ever runs resolveTeamTurn -- a client-trusted outcome would be trivially cheatable the
// moment real PvP exists. Both sides are AI-controlled for now (matches the "idle team" framing
// -- there's no live player input mid-battle yet); this is the exact decision-making pattern
// already proven correct in capture_battle.js, just returning a plain result object instead of
// writing a JSON file.
const { makeFighter, abilityOptions, scoreAiCandidates } = require("./harness.js");
const { resolveTeamTurn, resolveActionId } = require("./scenario.js");

function computeFighterMoves(f) {
  const opts = abilityOptions({ cls: f.cls, aff: f.aff });
  const s3 = opts.slot3choices.find((a) => a.id === f.slot3Id);
  const s4 = opts.slot4choices.find((a) => a.id === f.slot4Id);
  return [opts.slot1, opts.slot2, s3, s4].filter(Boolean);
}
function computeFighterSpecial(f) {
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
  belief[trueBoots] = 1;
  return { bootsBelief: belief, knownSlot3: true, knownSlot4: true, knownSpecial: true };
}
function resolveAiActionId(id, fighter) {
  if (id.startsWith("switch_")) return { kind: "switch", targetIndex: parseInt(id.slice("switch_".length), 10) };
  return resolveActionId(id, fighter.cls, fighter.aff);
}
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

// setup: [{cls, aff, boots, slot3, slot4, special}, ...] -- the plain shape already used
// throughout meta_sim.js/ai_presets.js/capture_battle.js, so anything that already produces
// legal rosters in this codebase can feed straight into this without translation.
function runBattle(teamLSetup, teamRSetup, maxTurns = 60) {
  let teamL = teamLSetup.map((s) => makeFighter(s.cls, s.aff, s.boots, s.slot3, s.slot4, s.special));
  let teamR = teamRSetup.map((s) => makeFighter(s.cls, s.aff, s.boots, s.slot3, s.slot4, s.special));
  let activeL = 0, activeR = 0;
  const fullLog = [];

  for (let turn = 1; turn <= maxTurns; turn++) {
    if (!teamL.some((f) => f.hp > 0) || !teamR.some((f) => f.hp > 0)) break;
    const A = chooseAction(teamL[activeL], activeL, teamL, teamR[activeR], teamR);
    const B = chooseAction(teamR[activeR], activeR, teamR, teamL[activeL], teamL);
    const result = resolveTeamTurn({ teamL, activeL, teamR, activeR }, A, B, turn);
    fullLog.push(...result.turnLog);
    teamL = result.teamL; teamR = result.teamR; activeL = result.activeL; activeR = result.activeR;
    if (result.winner) return { winner: result.winner, turns: turn, log: fullLog };
    if (teamL[activeL].hp <= 0 && teamL.some((f) => f.hp > 0)) {
      const t = chooseForcedSwitch(teamL);
      if (t === null) return { winner: "R", turns: turn, log: fullLog };
      activeL = t;
    }
    if (teamR[activeR].hp <= 0 && teamR.some((f) => f.hp > 0)) {
      const t = chooseForcedSwitch(teamR);
      if (t === null) return { winner: "L", turns: turn, log: fullLog };
      activeR = t;
    }
  }
  return { winner: "draw", turns: maxTurns, log: fullLog };
}

module.exports = { runBattle };
