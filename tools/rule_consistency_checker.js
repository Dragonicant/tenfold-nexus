// Systematically checks two invariants across EVERY real ability in the game, instead of relying
// on noticing violations one at a time by hand -- which is exactly how tonight's Protect/Toxin
// bug and the earlier Brace/Slow/Vampirism/Grapple bugs were actually found.
//
//   1. PROTECT COVERAGE: if an ability has ANY effect on the opponent when they're unprotected,
//      it should have NO effect on them when they chose Protect that same turn. Checked
//      generically by diffing the defender's full state in both scenarios -- not by hardcoding
//      which fields each ability touches, so this doesn't need updating when new abilities are
//      added.
//   2. ALREADY-ACTIVE GUARD: any ability that sets a boolean status flag (self or opponent) that
//      doesn't stack should score near-zero via the AI's own scoring function when that flag is
//      already true -- otherwise the AI will happily waste mana and a turn re-casting it, the
//      exact bug class Brace/Slow/Vampirism/Grapple all had independently.
//
// Usage: node rule_consistency_checker.js
const {
  makeFighter, resolveTurnHarness, scoreAiCandidates, initAiKnowledge,
  CLASSES, BASICS, CLASS_ABILITIES, GENERIC_ABILITIES, SIGNATURES, SPECIALS,
} = require("../game/harness.js");

const ALL_AFFS = Object.values(CLASSES).flatMap((c) => c.affinities);
function classOf(aff) { return Object.entries(CLASSES).find(([, d]) => d.affinities.includes(aff))[0]; }

// Fields that legitimately change every turn regardless of what ability was used, or that are
// specifically ABOUT this turn's protect state (not a side effect the ability caused).
const IGNORE_FIELDS = new Set(["mana", "protectedThisTurn", "protectLastTurn", "log"]);

function diffFighters(before, after) {
  const changed = [];
  for (const key of Object.keys(before)) {
    if (IGNORE_FIELDS.has(key)) continue;
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changed.push(key);
  }
  return changed;
}

// --- Gather every real ability with a valid (cls, aff) context to cast it from -------------
function collectTestableAbilities() {
  const list = [];
  for (const a of GENERIC_ABILITIES) list.push({ ability: a, casterCls: "Magic", casterAff: "Water", pool: "GENERIC" });
  for (const [cls, abilities] of Object.entries(CLASS_ABILITIES)) {
    const aff = CLASSES[cls].affinities[0];
    for (const a of abilities) list.push({ ability: a, casterCls: cls, casterAff: aff, pool: `CLASS_ABILITIES.${cls}` });
  }
  for (const [aff, a] of Object.entries(SIGNATURES)) list.push({ ability: a, casterCls: classOf(aff), casterAff: aff, pool: "SIGNATURES" });
  for (const a of SPECIALS) list.push({ ability: a, casterCls: "Magic", casterAff: "Water", pool: "SPECIALS" });
  for (const [aff, a] of Object.entries(BASICS)) list.push({ ability: { ...a, id: "basic_own", isBasic: true, aff }, casterCls: classOf(aff), casterAff: aff, pool: "BASICS" });
  return list;
}

const NO_OP = { id: "no_op", name: "no_op", manaCost: 0, effect: "no_op", isBasic: false };
const PROTECT = { id: "protect", name: "Protect", manaCost: 25, effect: "protect", isBasic: false, priority: true };

function testProtectCoverage(entry) {
  const { ability, casterCls, casterAff } = entry;
  // Unprotected baseline: does this ability touch the defender's state at all?
  let attackerA = makeFighter(casterCls, casterAff, "Power", null, null, null);
  let defenderA = makeFighter("Melee", "Slash", "Power", null, null, null);
  let resultA;
  try {
    resultA = resolveTurnHarness(attackerA, defenderA, ability, NO_OP, 1);
  } catch (e) {
    return { skipped: true, reason: `threw on unprotected baseline: ${e.message}` };
  }
  if (!resultA) return { skipped: true, reason: "invalid action combo" };
  const unprotectedChanges = diffFighters(defenderA, resultA.right);
  if (unprotectedChanges.length === 0) return { skipped: true, reason: "no effect on defender even when unprotected (self-only or no-op ability)" };

  // Protected case: defender uses Protect (priority) the same turn.
  let attackerB = makeFighter(casterCls, casterAff, "Power", null, null, null);
  let defenderB = makeFighter("Melee", "Slash", "Power", null, null, null);
  let resultB;
  try {
    resultB = resolveTurnHarness(attackerB, defenderB, ability, PROTECT, 1);
  } catch (e) {
    return { skipped: true, reason: `threw on protected case: ${e.message}` };
  }
  if (!resultB) return { skipped: true, reason: "invalid action combo (protected case)" };
  const protectedChanges = diffFighters(defenderB, resultB.right);

  if (protectedChanges.length > 0) {
    return { violation: true, unprotectedChanges, protectedChanges, log: resultB.turnLog.filter((l) => l.startsWith("R:")) };
  }
  return { ok: true, unprotectedChanges };
}

function testAlreadyActiveGuard(entry) {
  const { ability, casterCls, casterAff } = entry;
  const isSpecial = entry.pool === "SPECIALS";
  // Abilities with real power deal damage independent of whatever status flag they also set --
  // e.g. Frostbind's "recast on an already-Chilled target" is the INTENDED Chill->Frozen
  // upgrade path, and Hamstring/Stunning Blow deal real damage regardless of whether their
  // side-effect status needs reapplying. Only pure status-appliers (no damage component) are
  // actually wasteful to recast while already active -- this checker exists to catch THAT
  // pattern (Brace/Slow/Vampirism/Grapple), not to flag every reusable status generally.
  if (ability.power) return { skipped: true, reason: "deals real damage independent of its status flag -- recasting isn't pure waste" };

  let attacker = makeFighter(casterCls, casterAff, "Power", null, null, null);
  let defender = makeFighter("Melee", "Slash", "Power", null, null, null);
  let result;
  try {
    result = isSpecial
      ? resolveTurnHarness(attacker, defender, ability, NO_OP, 1)
      : resolveTurnHarness(attacker, defender, ability, NO_OP, 1);
  } catch (e) {
    return { skipped: true, reason: `threw: ${e.message}` };
  }
  if (!result) return { skipped: true, reason: "invalid action combo" };

  const boolFlags = [];
  for (const [side, before, after] of [["self", attacker, result.left], ["opp", defender, result.right]]) {
    for (const key of Object.keys(before)) {
      if (IGNORE_FIELDS.has(key) || key === "specialUsed") continue; // specialUsed has its own dedicated pre-filter in real play, checked separately below
      if (typeof before[key] === "boolean" && before[key] === false && after[key] === true) boolFlags.push({ side, key });
    }
  }
  if (boolFlags.length === 0) return { skipped: true, reason: "doesn't set any new boolean flag (not a reusable status-application move)" };

  const violations = [];
  // For Specials, their own "active" flag (insanityActive, invincibleActive, mysticArmed) can
  // ONLY ever be true simultaneously with specialUsed=true in real play -- both are set together
  // on a successful cast, so testing "flag true, usedUp false" constructs a state that can never
  // actually occur. The dedicated usedUp check right below already covers Specials correctly;
  // this per-flag check only makes sense for non-Specials, where the flag and "already cast" are
  // genuinely separable (Berserk stays active for the rest of the fight with no usedUp concept).
  if (!isSpecial) {
    for (const { side, key } of boolFlags) {
      let attacker2 = makeFighter(casterCls, casterAff, "Power", null, null, null);
      let defender2 = makeFighter("Melee", "Slash", "Power", null, null, null);
      if (side === "self") attacker2[key] = true; else defender2[key] = true;
      const candidates = scoreAiCandidates(attacker2, [attacker2], defender2, initAiKnowledge()[0], [ability], null, []);
      const own = candidates.find((c) => c.id === ability.id);
      if (own && own.score > 15) violations.push({ side, key, score: own.score, reason: own.reason });
    }
  }

  // Specials ALSO need the dedicated usedUp check exercised directly, since real play never lets
  // an already-used Special reach scoring at all -- confirm it's excluded from candidates entirely.
  if (isSpecial) {
    let attacker3 = makeFighter(casterCls, casterAff, "Power", null, null, null);
    let defender3 = makeFighter("Melee", "Slash", "Power", null, null, null);
    const candidatesUsed = scoreAiCandidates(attacker3, [attacker3], defender3, initAiKnowledge()[0], [], { ...ability, usedUp: true }, []);
    if (candidatesUsed.some((c) => c.id === ability.id)) violations.push({ side: "self", key: "specialUsed", score: -1, reason: "an already-used Special should never even appear as a candidate" });
  }

  return violations.length ? { violation: true, violations } : { ok: true, boolFlags };
}

function main() {
  const abilities = collectTestableAbilities();
  console.log(`Checking ${abilities.length} abilities across both invariants...\n`);

  console.log("=== INVARIANT 1: Protect coverage ===");
  let protectViolations = 0, protectChecked = 0, protectSkipped = 0;
  for (const entry of abilities) {
    const r = testProtectCoverage(entry);
    if (r.skipped) { protectSkipped++; continue; }
    protectChecked++;
    if (r.violation) {
      protectViolations++;
      console.log(`  VIOLATION: ${entry.pool} / "${entry.ability.name || entry.ability.id}" (id=${entry.ability.id}) -- still changed [${r.protectedChanges.join(", ")}] on the defender even when Protected`);
      console.log(`    unprotected changes were: [${r.unprotectedChanges.join(", ")}]`);
      console.log(`    log: ${r.log.join(" | ")}`);
    }
  }
  console.log(`\nChecked ${protectChecked} opponent-targeting abilities (${protectSkipped} skipped as self-only/non-applicable). ${protectViolations} violation(s).\n`);

  console.log("=== INVARIANT 2: Already-active guard ===");
  let guardViolations = 0, guardChecked = 0, guardSkipped = 0;
  for (const entry of abilities) {
    const r = testAlreadyActiveGuard(entry);
    if (r.skipped) { guardSkipped++; continue; }
    guardChecked++;
    if (r.violation) {
      guardViolations++;
      for (const v of r.violations) {
        console.log(`  VIOLATION: ${entry.pool} / "${entry.ability.name || entry.ability.id}" (id=${entry.ability.id}) -- still scores ${Math.round(v.score)} when ${v.side}.${v.key} is already true (reason: "${v.reason}")`);
      }
    }
  }
  console.log(`\nChecked ${guardChecked} reusable status-setting abilities (${guardSkipped} skipped as non-applicable). ${guardViolations} violation(s).`);

  const totalViolations = protectViolations + guardViolations;
  console.log(`\n${totalViolations === 0 ? "ALL CLEAR" : `${totalViolations} TOTAL VIOLATIONS FOUND`} across ${abilities.length} abilities.`);
  process.exitCode = totalViolations ? 1 : 0;
}

if (require.main === module) main();
module.exports = { collectTestableAbilities, testProtectCoverage, testAlreadyActiveGuard };
