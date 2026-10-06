#!/usr/bin/env node
/**
 * Scenario runner -- reproduces a specific battle situation against the REAL
 * combat engine (game/harness.js) and prints the full log.
 *
 * Usage:
 *   node game/scenario.js scenarios/example.json
 *
 * Scenario file format (JSON):
 * {
 *   "left":  { "cls": "Magic", "aff": "Water", "boots": "Power", "overrides": { "hp": 500 } },
 *   "right": { "cls": "Melee", "aff": "Slash", "boots": "Fast" },
 *   "turns": [
 *     { "L": "basic_own", "R": "basic_own" },
 *     { "L": "frostbind",  "R": "vampirism" },
 *     { "L": "basic_Fire", "R": "berserk" }
 *   ]
 * }
 *
 * Action IDs:
 *   "basic_own"      -> the fighter's own basic
 *   "basic_<Aff>"    -> another basic in the same class (Slot 3 alt-basic option)
 *   any real ability id (e.g. "frostbind", "self_heal", "purge", "mystic") -> looked up
 *   from the actual GENERIC_ABILITIES / CLASS_ABILITIES / SIGNATURES / SPECIALS tables,
 *   so a scenario always reflects the real data, never a hand-typed guess.
 *
 * "overrides" lets you start a fighter at any HP/Mana/status combo instead of full-fresh,
 * so you can jump straight to the exact situation you want without playing through turns
 * to reach it manually.
 */
const fs = require("fs");
const path = require("path");
const { makeFighter, resolveTurnHarness, fighterDisplayName, CLASSES, BASICS, CLASS_ABILITIES, GENERIC_ABILITIES, SIGNATURES, SPECIALS } = require("./harness.js");

function resolveActionId(id, fighterCls, fighterAff) {
  if (id === "basic_own") return { ...BASICS[fighterAff], id: "basic_own", isBasic: true, aff: fighterAff };
  if (id.startsWith("basic_")) {
    const aff = id.slice("basic_".length);
    if (!CLASSES[fighterCls].affinities.includes(aff)) {
      throw new Error(`"${id}" is not a valid alt-basic for class ${fighterCls} (affinities: ${CLASSES[fighterCls].affinities.join(", ")})`);
    }
    return { ...BASICS[aff], id, isBasic: true, aff };
  }
  const pools = [GENERIC_ABILITIES, ...Object.values(CLASS_ABILITIES), Object.values(SIGNATURES), SPECIALS];
  for (const pool of pools) {
    const found = pool.find((a) => a.id === id);
    if (found) return { ...found, isBasic: false };
  }
  throw new Error(`Unknown action id "${id}". Valid ids: basic_own, basic_<Affinity>, or one of: ${
    [...GENERIC_ABILITIES, ...Object.values(CLASS_ABILITIES).flat(), ...Object.values(SIGNATURES), ...SPECIALS].map((a) => a.id).join(", ")
  }`);
}

function runScenario(config) {
  let left = makeFighter(config.left.cls, config.left.aff, config.left.boots || "Power", null, null, null);
  let right = makeFighter(config.right.cls, config.right.aff, config.right.boots || "Power", null, null, null);
  if (config.left.overrides) Object.assign(left, config.left.overrides);
  if (config.right.overrides) Object.assign(right, config.right.overrides);

  console.log(`=== Scenario: ${config.left.aff} ${config.left.cls} (${config.left.boots || "Power"}) vs ${config.right.aff} ${config.right.cls} (${config.right.boots || "Power"}) ===`);
  if (config.left.overrides) console.log(`Left overrides: ${JSON.stringify(config.left.overrides)}`);
  if (config.right.overrides) console.log(`Right overrides: ${JSON.stringify(config.right.overrides)}`);
  console.log("");

  for (let i = 0; i < config.turns.length; i++) {
    const turnSpec = config.turns[i];
    const A = resolveActionId(turnSpec.L, left.cls, left.aff);
    const B = resolveActionId(turnSpec.R, right.cls, right.aff);
    const r = resolveTurnHarness(left, right, A, B, i + 1);
    if (!r) { console.log(`Turn ${i + 1}: invalid action, stopping.`); break; }
    console.log(r.turnLog.join("\n"));
    left = r.left; right = r.right;
    if (r.winner) {
      console.log(`\n=== Battle ends: ${r.winner === "draw" ? "draw" : r.winner === "L" ? "Left wins" : "Right wins"} ===`);
      break;
    }
  }
  console.log(`\nFinal: Left HP ${left.hp}/${left.maxHp} Mana ${left.mana}/${left.maxMana} | Right HP ${right.hp}/${right.maxHp} Mana ${right.mana}/${right.maxMana}`);
  return { left, right };
}

// ============================================================
// TEAM / SWITCHING SUPPORT
// ============================================================
const NO_OP = { id: "no_op", name: "(already switched)", manaCost: 0, effect: "no_op", isBasic: false };

function initTeam(builds) {
  return builds.map((b) => {
    const f = makeFighter(b.cls, b.aff, b.boots || "Power", null, null, null);
    if (b.overrides) Object.assign(f, b.overrides);
    return f;
  });
}
function teamAlive(team) { return team.some((f) => f.hp > 0); }
function teamWinner(teamL, teamR) {
  const lAlive = teamAlive(teamL), rAlive = teamAlive(teamR);
  if (!lAlive && !rAlive) return "draw";
  if (!lAlive) return "R";
  if (!rAlive) return "L";
  return null;
}
// Battle-rules versions (stamped on every saved battle -- see resolveTeamTurn's `rules`):
//   1: switching out cleared nothing.
//   2: switching out clears the VOLATILE statuses below; Frozen, Stunned and Toxin stay (non-volatile).
//   3: a pending Heal Other belongs to the SIDE, not the caster (it's Wish-style: it heals whoever is on the field when
//      it lands). Switching out hands it to the fighter coming in; a caster who falls hands it to their replacement; and
//      it never lands on (revives) a fallen fighter. Rules 1-2 kept it on the caster.
//   4: a turn where BOTH sides switch still ends normally (Toxin ticks, a due Heal Other lands, mana regenerates);
//      rules 1-3 skipped every end-of-turn effect on that turn.
//   5: the affinity chart's multipliers are 1.5x (favoured) / 0.75x (resisted), down from 2x / 0.5x (harness.js
//      affinityMult; tools/se_report.md), and a balance pass: Smash Crush 140 -> 120 and Bow Quick Shot
//      90 -> 100 Power, Magic Defense 90 -> 93 (tools/balance_search.js).
const CURRENT_RULES = 5;
const VOLATILE_STATUS_KEYS = [
  "chilled", "slowActive", "hamstrungActive", "grappleActive", // debuffs
  "hasteActive", "berserkActive", "fierceActive", "insanityActive", "toughenActive", "invincibleActive", // buffs
  "braceArmed", "mysticArmed", "vampirismPending", "burnTurnsLeft", // primed effects / a burn in progress
];

function resolveTeamAction(spec, fighter) {
  if (spec && typeof spec === "object" && "switch" in spec) return { kind: "switch", targetIndex: spec.switch };
  return resolveActionId(spec, fighter.cls, fighter.aff);
}

// Reuses the exact same proven resolveTurnHarness for every case -- a switching side's
// contribution to that turn is always modeled as a genuine no-op, so order never matters for
// it, and Taunt's Pursuit-style interception is modeled by stripping its `effect` field so it
// falls through to a plain, real damage calculation instead of the "no switching" placeholder.
// onHalfway, if given, is only meaningful (and only fires) on the normal path where both sides
// take a real, non-switching action -- a switch is atomic and Taunt's interception is already
// its own mini-turn, so neither has a well-defined "half turn" to report. Receives the mid-turn
// team snapshot in the same {teamL, activeL, teamR, activeR} shape resolveTeamTurn itself uses.
// forcedFirstSide ("L" | "R" | undefined): replay-only override for resolveTurnHarness's speed-tie
// coin flip -- see its own comment in battle-prototype.jsx. Forwarded to every resolveTurnHarness
// call in this function (including the taunt-intercept branches, which can tie exactly the same way).
// `rules` is the battle-rules version (CURRENT_RULES below). A saved battle is replayed by re-running
// its moves, so an old battle must replay under the rules it was fought with -- see index.js's
// expandLeanRecord, which passes the version stamped on the saved record (none = 1).
function resolveTeamTurn(state, actionL, actionR, turnNum, onHalfway, forcedFirstSide, rules = CURRENT_RULES) {
  let { teamL, activeL, teamR, activeR } = state;
  teamL = teamL.map((f) => ({ ...f })); teamR = teamR.map((f) => ({ ...f }));
  // Rules 3+: a pending Heal Other moves with the field. One left on a fighter who is no longer active (it fell, and a
  // replacement was sent in after last turn) passes to the active fighter now.
  const handHealTo = (team, from, to) => {
    if (from === to || team[from].healOtherTurnsLeft < 0) return;
    if (team[to].healOtherTurnsLeft < 0) team[to] = { ...team[to], healOtherTurnsLeft: team[from].healOtherTurnsLeft, healOtherAmount: team[from].healOtherAmount };
    team[from] = { ...team[from], healOtherTurnsLeft: -1, healOtherAmount: 0 };
  };
  if (rules >= 3) {
    teamL.forEach((f, i) => handHealTo(teamL, i, activeL));
    teamR.forEach((f, i) => handHealTo(teamR, i, activeR));
  }
  // Rules 2+: a fighter switching out loses its volatile statuses (and a grapple ends for both).
  const leaveField = (team, idx, otherTeam, otherIdx, toIdx) => {
    if (rules >= 3) handHealTo(team, idx, toIdx);
    if (rules < 2) return;
    const f = team[idx];
    if (f.grappleActive && otherTeam[otherIdx]) otherTeam[otherIdx] = { ...otherTeam[otherIdx], grappleActive: false };
    team[idx] = {
      ...f,
      ...Object.fromEntries(VOLATILE_STATUS_KEYS.map((k) => [k, false])),
      burnTurnsLeft: 0, burnPerTurn: 0, // numeric, not boolean -- overrides burnTurnsLeft's `false` above
    };
  };
  const leftSwitching = actionL.kind === "switch";
  const rightSwitching = actionR.kind === "switch";
  let preLog = [`— Turn ${turnNum} —`];
  let newActiveL = activeL, newActiveR = activeR;

  if (leftSwitching && rightSwitching) {
    leaveField(teamL, activeL, teamR, activeR, actionL.targetIndex); leaveField(teamR, activeR, teamL, activeL, actionR.targetIndex);
    newActiveL = actionL.targetIndex; newActiveR = actionR.targetIndex;
    preLog.push(`L switches to ${fighterDisplayName(teamL[newActiveL].aff, teamL[newActiveL].cls)}.`);
    preLog.push(`R switches to ${fighterDisplayName(teamR[newActiveR].aff, teamR[newActiveR].cls)}.`);
    if (rules < 4) {
      // Rules 1-3: both sides switch, nobody attacks, and the turn simply ends -- no end-of-turn effects at all.
      return { teamL, activeL: newActiveL, teamR, activeR: newActiveR, turnLog: preLog, winner: teamWinner(teamL, teamR), firstSide: null };
    }
    // Rules 4+: the turn still ENDS like any other -- Toxin ticks, a due Heal Other lands, mana regenerates -- on the
    // two fighters now on the field, exactly as a single switch already did for the side that stayed.
    const end = resolveTurnHarness(teamL[newActiveL], teamR[newActiveR], NO_OP, NO_OP, turnNum, undefined, forcedFirstSide, rules);
    teamL[newActiveL] = end.left; teamR[newActiveR] = end.right;
    return { teamL, activeL: newActiveL, teamR, activeR: newActiveR, turnLog: [...preLog, ...end.turnLog.slice(1)], winner: teamWinner(teamL, teamR), firstSide: end.leftFirst ? "L" : "R" };
  }

  let effL = actionL, effR = actionR;
  let leftFighter = teamL[activeL], rightFighter = teamR[activeR];

  if (leftSwitching) {
    if (actionR.effect === "taunt") {
      const tauntRaw = { ...actionR, effect: undefined };
      const hit = resolveTurnHarness(leftFighter, rightFighter, NO_OP, tauntRaw, turnNum, undefined, forcedFirstSide, rules);
      preLog.push(`[Taunt intercepts the switch]`, ...hit.turnLog.slice(1));
      teamL[activeL] = hit.left; teamR[activeR] = hit.right;
      leaveField(teamL, activeL, teamR, activeR, actionL.targetIndex);
      newActiveL = actionL.targetIndex;
      preLog.push(`L switches to ${fighterDisplayName(teamL[newActiveL].aff, teamL[newActiveL].cls)} anyway.`);
      return { teamL, activeL: newActiveL, teamR, activeR: newActiveR, turnLog: preLog, winner: teamWinner(teamL, teamR), firstSide: hit.leftFirst ? "L" : "R" };
    }
    leaveField(teamL, activeL, teamR, activeR, actionL.targetIndex);
    rightFighter = teamR[activeR]; // a grapple ending changes the opponent too
    newActiveL = actionL.targetIndex;
    preLog.push(`L switches to ${fighterDisplayName(teamL[newActiveL].aff, teamL[newActiveL].cls)}.`);
    leftFighter = teamL[newActiveL];
    effL = NO_OP;
  } else if (rightSwitching) {
    if (actionL.effect === "taunt") {
      const tauntRaw = { ...actionL, effect: undefined };
      const hit = resolveTurnHarness(leftFighter, rightFighter, tauntRaw, NO_OP, turnNum, undefined, forcedFirstSide, rules);
      preLog.push(`[Taunt intercepts the switch]`, ...hit.turnLog.slice(1));
      teamL[activeL] = hit.left; teamR[activeR] = hit.right;
      leaveField(teamR, activeR, teamL, activeL, actionR.targetIndex);
      newActiveR = actionR.targetIndex;
      preLog.push(`R switches to ${fighterDisplayName(teamR[newActiveR].aff, teamR[newActiveR].cls)} anyway.`);
      return { teamL, activeL: newActiveL, teamR, activeR: newActiveR, turnLog: preLog, winner: teamWinner(teamL, teamR), firstSide: hit.leftFirst ? "L" : "R" };
    }
    leaveField(teamR, activeR, teamL, activeL, actionR.targetIndex);
    leftFighter = teamL[activeL]; // a grapple ending changes the opponent too
    newActiveR = actionR.targetIndex;
    preLog.push(`R switches to ${fighterDisplayName(teamR[newActiveR].aff, teamR[newActiveR].cls)}.`);
    rightFighter = teamR[newActiveR];
    effR = NO_OP;
  }

  // The mid-turn PREVIEW (the half-turn snapshot a live manual battle shows before the second
  // fighter's response) genuinely has no well-defined shape on a switch turn -- see the comment
  // above on onHalfway -- so it stays off there, unchanged. But resolveTurnHarness always returns
  // `leftFirst` directly regardless of whether onMidTurn fired (see harness.js), and a switch
  // turn still resolves a REAL, potentially order-dependent attack (the non-switching side keeps
  // attacking the fighter that just switched in -- Snipe's "+40% if first", First/Second-strike
  // basics, etc. all still apply). Recording that outcome's real firstSide below (not just when
  // the preview happens to be wired up) is what makes a switch turn replay deterministically --
  // omitting it here was exactly the bug behind "X is not a valid alt-basic for class Y" replay
  // crashes: an unrecorded coin-flip on a switch turn could re-roll differently on replay, change
  // who won that order-dependent exchange, and cascade into a completely different active fighter
  // by the time a LATER turn's stored action id gets resolved.
  const midTurnHandler = onHalfway && !leftSwitching && !rightSwitching
    ? (mid) => {
        const midTeamL = teamL.map((f, i) => (i === activeL ? mid.left : f));
        const midTeamR = teamR.map((f, i) => (i === activeR ? mid.right : f));
        onHalfway({ firstSide: mid.firstSide, teamL: midTeamL, activeL, teamR: midTeamR, activeR, logSoFar: mid.logSoFar });
      }
    : undefined;
  const result = resolveTurnHarness(leftFighter, rightFighter, effL, effR, turnNum, midTurnHandler, forcedFirstSide, rules);
  const fullLog = leftSwitching || rightSwitching ? [...preLog, ...result.turnLog.slice(1)] : result.turnLog;
  teamL[newActiveL] = result.left; teamR[newActiveR] = result.right;
  return { teamL, activeL: newActiveL, teamR, activeR: newActiveR, turnLog: fullLog, winner: teamWinner(teamL, teamR), firstSide: result.leftFirst ? "L" : "R" };
}

function teamStatusLine(team, activeIdx, label) {
  return `${label}: ` + team.map((f, i) => {
    const tag = i === activeIdx ? "*" : (f.hp <= 0 ? "x" : " ");
    return `${tag}${f.aff}(${Math.max(0, f.hp)})`;
  }).join(" ");
}

function runTeamScenario(config) {
  let teamL = initTeam(config.teamLeft);
  let teamR = initTeam(config.teamRight);
  let activeL = config.activeLeft || 0;
  let activeR = config.activeRight || 0;

  console.log(`=== Team Scenario: ${teamL.length}v${teamR.length} ===`);
  console.log(teamStatusLine(teamL, activeL, "Left "));
  console.log(teamStatusLine(teamR, activeR, "Right"));
  console.log("");

  for (let i = 0; i < config.turns.length; i++) {
    const turnSpec = config.turns[i];
    const A = resolveTeamAction(turnSpec.L, teamL[activeL]);
    const B = resolveTeamAction(turnSpec.R, teamR[activeR]);
    const r = resolveTeamTurn({ teamL, activeL, teamR, activeR }, A, B, i + 1);
    console.log(r.turnLog.join("\n"));
    console.log(teamStatusLine(r.teamL, r.activeL, "  Left "));
    console.log(teamStatusLine(r.teamR, r.activeR, "  Right"));
    teamL = r.teamL; activeL = r.activeL; teamR = r.teamR; activeR = r.activeR;
    if (r.winner) {
      console.log(`\n=== Battle ends: ${r.winner === "draw" ? "draw" : r.winner === "L" ? "Left wins" : "Right wins"} ===`);
      break;
    }
    console.log("");
  }
  return { teamL, activeL, teamR, activeR };
}

if (require.main === module) {
  const file = process.argv[2];
  if (!file) {
    console.error("Usage: node scenario.js <scenario-file.json>");
    process.exit(1);
  }
  const config = JSON.parse(fs.readFileSync(path.resolve(file), "utf8"));
  if (config.teamLeft && config.teamRight) runTeamScenario(config);
  else runScenario(config);
}

module.exports = { runScenario, runTeamScenario, resolveActionId, resolveTeamTurn, initTeam, CURRENT_RULES, VOLATILE_STATUS_KEYS };
