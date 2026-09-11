// Runs one full AI-vs-AI battle between two team setups and returns a complete, turn-by-turn
// record suitable for battle-replay-viewer.html: not just who won, but a snapshot of both sides
// (active fighter + bench) and the real engine's own turnLog after every turn.
//
// The turn-resolution loop here mirrors meta_sim.js's simulateBattle (same engine calls, same
// full-information AI-vs-AI driving logic) -- the only difference is that this captures state
// for a viewer instead of just counting turns for evolutionary fitness. Kept self-contained
// (harness.js + scenario.js only) rather than depending on tools/meta_sim.js, since this is a
// runtime module the server can call, not a dev-time research script.
const {
  makeFighter, abilityOptions, scoreAiCandidates, scoreForcedSwitchCandidate,
} = require("./harness.js");
const { resolveActionId, resolveTeamTurn } = require("./scenario.js");

// The same negative-status flags the AI's own Cleanse-scoring already treats as "the" statuses
// worth knowing about (see harness.js's Cleanse scorer) -- reused here as the display tag list
// rather than inventing a separate one.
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

function computeFighterMoves(fighter) {
  const opts = abilityOptions({ cls: fighter.cls, aff: fighter.aff });
  const s3 = opts.slot3choices.find((a) => a.id === fighter.slot3Id);
  const s4 = opts.slot4choices.find((a) => a.id === fighter.slot4Id);
  return [opts.slot1, opts.slot2, s3, s4].filter(Boolean);
}
function computeFighterSpecial(fighter) {
  if (!fighter.specialId) return null;
  const opts = abilityOptions({ cls: fighter.cls, aff: fighter.aff });
  const special = opts.specialChoices.find((a) => a.id === fighter.specialId);
  return special ? { ...special, usedUp: fighter.specialUsed } : null;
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
function chooseForcedSwitch(team, oppFighter) {
  const candidates = team.map((f, i) => ({ f, i })).filter(({ f }) => f.hp > 0);
  if (!candidates.length) return null;
  candidates.sort((a, b) => scoreForcedSwitchCandidate(b.f, oppFighter) - scoreForcedSwitchCandidate(a.f, oppFighter));
  return candidates[0].i;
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

// Simulates one full battle between two team setups (arrays of 5 {cls,aff,boots,slot3,slot4,
// special}), both sides AI-controlled with full information, and returns a complete record:
// { title, leftName, rightName, winner: "L"|"R"|"draw", turns: [{turnNum, log, left, right}] }.
function captureBattle(teamLSetup, teamRSetup, leftName, rightName, maxTurns = 100) {
  let teamL = teamLSetup.map((s) => makeFighter(s.cls, s.aff, s.boots, s.slot3, s.slot4, s.special));
  let teamR = teamRSetup.map((s) => makeFighter(s.cls, s.aff, s.boots, s.slot3, s.slot4, s.special));
  let activeL = 0, activeR = 0;
  const initial = { left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) };
  const turns = [];

  const finish = (winner) => ({
    title: `${leftName} vs ${rightName}`, leftName, rightName, winner, initial, turns,
  });

  for (let turn = 1; turn <= maxTurns; turn++) {
    const lAlive = teamL.some((f) => f.hp > 0), rAlive = teamR.some((f) => f.hp > 0);
    if (!lAlive || !rAlive) return finish(!lAlive && !rAlive ? "draw" : (!lAlive ? "R" : "L"));

    const A = chooseAction(teamL[activeL], activeL, teamL, teamR[activeR], teamR);
    const B = chooseAction(teamR[activeR], activeR, teamR, teamL[activeL], teamL);
    let mid = null;
    const result = resolveTeamTurn({ teamL, activeL, teamR, activeR }, A, B, turn, (m) => { mid = m; });
    const half = mid ? {
      firstSide: mid.firstSide, log: mid.logSoFar,
      left: snapshotSide(mid.teamL, mid.activeL), right: snapshotSide(mid.teamR, mid.activeR),
    } : null;
    teamL = result.teamL; teamR = result.teamR; activeL = result.activeL; activeR = result.activeR;

    if (teamL[activeL].hp <= 0 && teamL.some((f) => f.hp > 0)) {
      const t = chooseForcedSwitch(teamL, teamR[activeR]);
      if (t !== null) activeL = t;
    }
    if (teamR[activeR].hp <= 0 && teamR.some((f) => f.hp > 0)) {
      const t = chooseForcedSwitch(teamR, teamL[activeL]);
      if (t !== null) activeR = t;
    }

    turns.push({
      turnNum: turn,
      log: result.turnLog,
      half,
      left: snapshotSide(teamL, activeL),
      right: snapshotSide(teamR, activeR),
    });

    if (result.winner) return finish(result.winner);
    if (!teamL.some((f) => f.hp > 0) || !teamR.some((f) => f.hp > 0)) {
      const lNowAlive = teamL.some((f) => f.hp > 0), rNowAlive = teamR.some((f) => f.hp > 0);
      return finish(!lNowAlive && !rNowAlive ? "draw" : (!lNowAlive ? "R" : "L"));
    }
  }
  return finish("draw");
}

module.exports = { captureBattle };
