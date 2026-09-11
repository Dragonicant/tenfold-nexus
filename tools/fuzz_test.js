// Fuzzer for the combat engine. Every existing test suite (tests.js, etc.) is example-based --
// hand-picked scenarios someone thought to write. This is different: random fighters (any
// class/affinity/boots/ability combo) take random actions (not AI-optimized, so it explores
// bizarre-but-legal combinations a sensible player or AI would never choose) for many turns,
// and after every turn we check invariants that must ALWAYS hold regardless of what happened --
// HP never negative or over max, Mana never negative or over max, no NaN/undefined anywhere in
// fighter state or the log, no exception thrown. A hand-picked test only catches the bug someone
// already suspected; this explores combinations nobody thought to check.
//
// Uses a seedable PRNG (not Math.random) so any failure found gives an exact seed that
// deterministically reproduces the same battle for debugging -- a fuzzer that can't reproduce
// its own failures isn't useful.
//
// Usage:
//   node fuzz_test.js [numBattles]              -- run the fuzz suite
//   node fuzz_test.js --reproduce <seed>         -- replay one seed with full turn-by-turn detail
const { makeFighter, resolveTurnHarness, abilityOptions, CLASSES } = require("../game/harness.js");

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALL_AFFS = Object.values(CLASSES).flatMap((c) => c.affinities);
const ALL_BOOTS = ["Fast", "Power", "Tank"];
function randChoice(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }

function randomFighterSetup(rng) {
  const aff = randChoice(rng, ALL_AFFS);
  const cls = Object.entries(CLASSES).find(([, d]) => d.affinities.includes(aff))[0];
  const opts = abilityOptions({ cls, aff });
  const slot3 = opts.slot3choices.length ? randChoice(rng, opts.slot3choices).id : null;
  const slot4 = opts.slot4choices.length ? randChoice(rng, opts.slot4choices).id : null;
  const special = randChoice(rng, opts.specialChoices).id;
  const boots = randChoice(rng, ALL_BOOTS);
  return { cls, aff, boots, slot3, slot4, special };
}

// 80% of the time, pick only from moves the fighter can actually afford (normal play). 20% of
// the time, pick from EVERY move regardless of affordability -- the engine is supposed to
// gracefully floor mana at 0 even on an "unaffordable" pick (see the mana-payment line in
// resolveTurn), so this deliberately stress-tests that rather than only ever exercising the
// happy path.
function pickRandomAction(rng, fighter, opts) {
  const candidates = [opts.slot1];
  if (opts.slot2) candidates.push(opts.slot2);
  const s3 = opts.slot3choices.find((a) => a.id === fighter.slot3Id);
  if (s3) candidates.push(s3);
  const s4 = opts.slot4choices.find((a) => a.id === fighter.slot4Id);
  if (s4) candidates.push(s4);
  if (!fighter.specialUsed) {
    const sp = opts.specialChoices.find((a) => a.id === fighter.specialId);
    if (sp) candidates.push(sp);
  }
  if (rng() < 0.8) {
    const affordable = candidates.filter((a) => fighter.mana >= (a.manaCost ?? 0) || fighter.mysticArmed);
    if (affordable.length) return randChoice(rng, affordable);
  }
  return randChoice(rng, candidates);
}

function isBadNumber(n) { return typeof n === "number" && (Number.isNaN(n) || !Number.isFinite(n)); }

function checkInvariants(f, label) {
  const problems = [];
  if (f.hp < 0) problems.push(`${label}.hp negative: ${f.hp}`);
  if (f.hp > f.maxHp) problems.push(`${label}.hp exceeds maxHp: ${f.hp}/${f.maxHp}`);
  if (f.mana < 0) problems.push(`${label}.mana negative: ${f.mana}`);
  if (f.mana > f.maxMana) problems.push(`${label}.mana exceeds maxMana: ${f.mana}/${f.maxMana}`);
  for (const [k, v] of Object.entries(f)) if (isBadNumber(v)) problems.push(`${label}.${k} is ${v}`);
  return problems;
}

function runOneFuzzBattle(seed, maxTurns = 40, verbose = false) {
  const rng = mulberry32(seed);
  const leftSetup = randomFighterSetup(rng);
  const rightSetup = randomFighterSetup(rng);
  let left = makeFighter(leftSetup.cls, leftSetup.aff, leftSetup.boots, leftSetup.slot3, leftSetup.slot4, leftSetup.special);
  let right = makeFighter(rightSetup.cls, rightSetup.aff, rightSetup.boots, rightSetup.slot3, rightSetup.slot4, rightSetup.special);
  const leftOpts = abilityOptions({ cls: left.cls, aff: left.aff });
  const rightOpts = abilityOptions({ cls: right.cls, aff: right.aff });

  if (verbose) {
    console.log(`Left:  ${leftSetup.aff} ${leftSetup.cls} boots=${leftSetup.boots} slot3=${leftSetup.slot3} slot4=${leftSetup.slot4} special=${leftSetup.special}`);
    console.log(`Right: ${rightSetup.aff} ${rightSetup.cls} boots=${rightSetup.boots} slot3=${rightSetup.slot3} slot4=${rightSetup.slot4} special=${rightSetup.special}`);
    console.log("");
  }

  for (let turn = 1; turn <= maxTurns; turn++) {
    if (left.hp <= 0 || right.hp <= 0) break;
    const A = pickRandomAction(rng, left, leftOpts);
    const B = pickRandomAction(rng, right, rightOpts);
    let result;
    try {
      result = resolveTurnHarness(left, right, A, B, turn);
    } catch (e) {
      return { failed: true, seed, turn, reason: `THREW: ${e.message}`, leftSetup, rightSetup, actionA: A.id, actionB: B.id, stack: e.stack };
    }
    if (!result) continue; // invalid action combo -- resolveTurnHarness returns null, not itself a bug
    if (verbose) { console.log(result.turnLog.join("\n")); console.log(""); }
    left = result.left; right = result.right;
    const problems = [...checkInvariants(left, "left"), ...checkInvariants(right, "right")];
    const badLog = result.turnLog.find((l) => /NaN|undefined/.test(l));
    if (badLog) problems.push(`log line contains NaN/undefined: "${badLog}"`);
    if (problems.length) {
      return { failed: true, seed, turn, reason: problems.join("; "), leftSetup, rightSetup, actionA: A.id, actionB: B.id };
    }
    if (result.winner) break;
  }
  return { failed: false };
}

function runFuzzSuite(numBattles, startSeed = 1) {
  const failures = [];
  for (let i = 0; i < numBattles; i++) {
    const result = runOneFuzzBattle(startSeed + i);
    if (result.failed) failures.push(result);
  }
  return failures;
}

if (require.main === module) {
  if (process.argv[2] === "--reproduce") {
    const seed = parseInt(process.argv[3], 10);
    console.log(`Reproducing seed ${seed} with full turn-by-turn detail:\n`);
    const result = runOneFuzzBattle(seed, 40, true);
    console.log(result.failed ? `\n=== FAILED at turn ${result.turn}: ${result.reason} ===` : "\n=== No invariant violation (battle completed cleanly) ===");
    process.exitCode = result.failed ? 1 : 0;
  } else {
    const numBattles = parseInt(process.argv[2], 10) || 3000;
    console.log(`Fuzzing ${numBattles} random battles (random fighters, random actions -- not AI-optimized)...`);
    const start = Date.now();
    const failures = runFuzzSuite(numBattles);
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`Done in ${elapsed}s.`);
    if (failures.length === 0) {
      console.log(`\n${numBattles} random battles (seeds 1-${numBattles}), 0 invariant violations.`);
    } else {
      console.log(`\n${failures.length} FAILURES:`);
      failures.slice(0, 20).forEach((f) => {
        console.log(`\n  Seed ${f.seed}, turn ${f.turn}: ${f.reason}`);
        console.log(`    Left:  ${f.leftSetup.aff} ${f.leftSetup.cls} boots=${f.leftSetup.boots} slot3=${f.leftSetup.slot3} slot4=${f.leftSetup.slot4} special=${f.leftSetup.special}`);
        console.log(`    Right: ${f.rightSetup.aff} ${f.rightSetup.cls} boots=${f.rightSetup.boots} slot3=${f.rightSetup.slot3} slot4=${f.rightSetup.slot4} special=${f.rightSetup.special}`);
        console.log(`    Actions this turn: L=${f.actionA} R=${f.actionB}`);
        console.log(`    Reproduce with: node fuzz_test.js --reproduce ${f.seed}`);
      });
      process.exitCode = 1;
    }
  }
}

module.exports = { runOneFuzzBattle, runFuzzSuite, mulberry32 };
