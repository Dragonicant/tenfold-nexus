// Stress tests for meta_sim.js's anchored-genome invariants. Run: node meta_sim_test.js
// These two properties were exactly the kind of bug that only shows up under heavy iteration
// (found at 1-in-500 and 1-in-2000 rates respectively during development) -- a handful of manual
// trials would not have caught either, hence a real persistent stress suite instead of ad-hoc checks.
const { randomAnchoredTeam, mutateAnchored, crossoverAnchored } = require("../tools/meta_sim.js");
const { PLAYSTYLES } = require("../game/harness.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

function isLegal(genome) {
  const affs = genome.slots.map((f) => f.aff);
  const noDup = new Set(affs).size === affs.length;
  const hasAllClasses = ["Magic", "Melee", "Ranged"].every((c) => genome.slots.some((f) => f.cls === c));
  return noDup && hasAllClasses;
}
function anchorsValid(genome) {
  const ps = PLAYSTYLES[genome.playstyle];
  return [0, 1].every((idx) => {
    const f = genome.slots[idx];
    return f.boots === ps.boots && ps.leanAffinities.includes(f.aff);
  });
}

function test_fresh_anchored_teams_are_always_legal_and_anchored() {
  let bad = 0;
  for (let i = 0; i < 300; i++) {
    const playstyle = Object.keys(PLAYSTYLES)[i % 3];
    const genome = randomAnchoredTeam(playstyle);
    if (!isLegal(genome) || !anchorsValid(genome)) bad++;
  }
  check("300 freshly generated anchored teams (across all 3 playstyles) are all legal and anchor-valid", bad === 0, `${bad} bad`);
}

function test_heavy_mutation_never_breaks_anchors_or_legality() {
  let anchorViolations = 0, legalityViolations = 0;
  for (let run = 0; run < 10; run++) {
    let genome = randomAnchoredTeam(Object.keys(PLAYSTYLES)[run % 3]);
    for (let i = 0; i < 1000; i++) {
      genome = mutateAnchored(genome, 1.0); // force mutation every time -- worst case, not average case
      if (!anchorsValid(genome)) anchorViolations++;
      if (!isLegal(genome)) legalityViolations++;
    }
  }
  check("10,000 forced mutations never break the anchor lock", anchorViolations === 0, `${anchorViolations} violations`);
  check("10,000 forced mutations never break team legality", legalityViolations === 0, `${legalityViolations} violations`);
}

function test_heavy_crossover_never_breaks_anchors_or_legality() {
  let anchorViolations = 0, legalityViolations = 0;
  const names = Object.keys(PLAYSTYLES);
  for (let i = 0; i < 2000; i++) {
    const a = randomAnchoredTeam(names[i % 3]);
    const b = randomAnchoredTeam(names[(i + 1) % 3]); // deliberately cross DIFFERENT playstyles often
    const child = crossoverAnchored(a, b);
    if (!anchorsValid(child)) anchorViolations++;
    if (!isLegal(child)) legalityViolations++;
  }
  check("2000 cross-playstyle crossovers never break the anchor lock", anchorViolations === 0, `${anchorViolations} violations`);
  check("2000 cross-playstyle crossovers never break team legality", legalityViolations === 0, `${legalityViolations} violations`);
}

function test_playstyle_flip_mutation_reanchors_correctly() {
  // Specifically targets the exact bug found during development: a playstyle-flip mutation
  // must fully re-derive both anchors for the NEW playstyle, not leave stale ones from the old.
  let sawAFlip = false, bad = 0;
  for (let i = 0; i < 500; i++) {
    let genome = randomAnchoredTeam("Hyperoffense");
    const before = genome.playstyle;
    for (let j = 0; j < 20 && genome.playstyle === before; j++) genome = mutateAnchored(genome, 1.0);
    if (genome.playstyle !== before) {
      sawAFlip = true;
      if (!anchorsValid(genome) || !isLegal(genome)) bad++;
    }
  }
  check("Playstyle-flip mutations were actually exercised in this run", sawAFlip);
  check("Every playstyle flip correctly re-anchors to the new playstyle, never leaves stale anchors", bad === 0, `${bad} bad`);
}

function test_stall_affinities_never_drift_while_continuously_stall() {
  let genome = randomAnchoredTeam("Stall");
  let prevAffs = new Set(genome.slots.map((f) => f.aff));
  let prevPlaystyle = genome.playstyle;
  let consecutiveStallSteps = 0, drift = 0;
  for (let i = 0; i < 2000; i++) {
    genome = mutateAnchored(genome, 1.0);
    if (prevPlaystyle === "Stall" && genome.playstyle === "Stall") {
      consecutiveStallSteps++;
      const currentAffs = new Set(genome.slots.map((f) => f.aff));
      const same = [...prevAffs].every((a) => currentAffs.has(a)) && currentAffs.size === prevAffs.size;
      if (!same) drift++;
    }
    prevAffs = new Set(genome.slots.map((f) => f.aff));
    prevPlaystyle = genome.playstyle;
  }
  check("Stall's 5-affinity roster never drifts across mutation while it stays Stall", drift === 0, `${drift} drifts across ${consecutiveStallSteps} consecutive Stall steps`);
}

function test_stall_x_stall_crossover_never_mixes_affinity_sets() {
  let mixed = 0;
  for (let i = 0; i < 500; i++) {
    const a = randomAnchoredTeam("Stall");
    const b = randomAnchoredTeam("Stall");
    const child = crossoverAnchored(a, b);
    const childAffs = new Set(child.slots.map((f) => f.aff));
    const aAffs = new Set(a.slots.map((f) => f.aff));
    const bAffs = new Set(b.slots.map((f) => f.aff));
    const matchesA = [...childAffs].every((x) => aAffs.has(x)) && childAffs.size === aAffs.size;
    const matchesB = [...childAffs].every((x) => bAffs.has(x)) && childAffs.size === bAffs.size;
    if (!matchesA && !matchesB) mixed++;
  }
  check("Crossing two Stall parents always inherits one parent's complete roster, never a slot-level mix", mixed === 0, `${mixed} mixed results out of 500`);
}

function test_flipping_into_stall_achieves_full_coverage() {
  const AAffinityBeatsLocal = {
    Water: ["Fire", "Slash"], Fire: ["Nature", "Stab"], Nature: ["Water", "Smash"],
    Slash: ["Stab", "HeavyCrossbow"], Stab: ["Smash", "LightCrossbow"], Smash: ["Slash", "Bow"],
    Bow: ["HeavyCrossbow", "Nature"], LightCrossbow: ["Bow", "Fire"], HeavyCrossbow: ["LightCrossbow", "Water"],
  };
  function coverage(affs) {
    const threats = Object.keys(AAffinityBeatsLocal);
    return threats.filter((t) => affs.some((m) => !(AAffinityBeatsLocal[t] || []).includes(m))).length;
  }
  let flips = 0, fullCoverage = 0;
  for (let trial = 0; trial < 200; trial++) {
    let genome = randomAnchoredTeam(trial % 2 === 0 ? "Hyperoffense" : "Tempo");
    for (let i = 0; i < 30; i++) {
      const before = genome.playstyle;
      genome = mutateAnchored(genome, 1.0);
      if (before !== "Stall" && genome.playstyle === "Stall") {
        flips++;
        if (coverage(genome.slots.map((f) => f.aff)) === 9) fullCoverage++;
        break;
      }
    }
  }
  check("Every genome that mutates into Stall gets a freshly re-derived, fully-covering roster", flips > 0 && flips === fullCoverage, `${fullCoverage}/${flips} achieved full coverage`);
}


[
  test_fresh_anchored_teams_are_always_legal_and_anchored,
  test_heavy_mutation_never_breaks_anchors_or_legality,
  test_heavy_crossover_never_breaks_anchors_or_legality,
  test_playstyle_flip_mutation_reanchors_correctly,
  test_stall_affinities_never_drift_while_continuously_stall,
  test_stall_x_stall_crossover_never_mixes_affinity_sets,
  test_flipping_into_stall_achieves_full_coverage,
].forEach((t) => t());

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
