#!/usr/bin/env node
// Re-validates the still-open question flagged in DESIGN.md section 4 (and left as unresolved in
// section 7, item 3): under the OLD 3v3, pure-class ladder model, ladder_economy_sim.js found the
// class-disadvantaged farmer's win rate was ~0% at every tier -- a hard wall in practice, not the
// "inefficient but not blocked" the design intended. That model was replaced (ladders are 5v5, and
// at sizes 4-5 generateLadderTeam fills 1-2 slots from OUTSIDE the ladder's class specifically to
// reintroduce diversity), but the fix was never re-simulated against the real engine to confirm it
// actually closes the wall rather than just changing its shape. This does that, using the exact
// production functions (runBattle from battleEngine.js, generateLadderTeam from
// rosterGenerator.js) -- no reimplemented battle logic, so the answer is about the real system.
//
// Usage: node ladder_diversity_validation.js [trialsPerCell]
const { runBattle } = require("../game/battleEngine.js");
const { generateLadderTeam } = require("../game/rosterGenerator.js");
const { CLASSES } = require("../game/harness.js");

const CLASS_BEATS = { Magic: "Melee", Melee: "Ranged", Ranged: "Magic" };
const BEATEN_BY = Object.fromEntries(Object.entries(CLASS_BEATS).map(([att, def]) => [def, att]));
const LADDER_CLASSES = ["Magic", "Melee", "Ranged"];
const TIERS = [1, 2, 3, 4, 5];
const TRIALS = parseInt(process.argv[2], 10) || 400;

// Farmer class relative to the ladder's defender class L:
//   disadvantaged: the class L has a 1.25x attacker advantage AGAINST (L beats this class)
//   efficient:     the class that has a 1.25x attacker advantage OVER L (beats L)
//   mirror:        same class as L, as a ~50% sanity baseline
function farmerClassesFor(ladderClass) {
  return {
    disadvantaged: CLASS_BEATS[ladderClass],
    efficient: BEATEN_BY[ladderClass],
    mirror: ladderClass,
  };
}

let seedCounter = 1;
function nextSeed() { return seedCounter++; }

function runCell(farmerClass, ladderClass, tier, trials) {
  let wins = 0, losses = 0, draws = 0;
  for (let i = 0; i < trials; i++) {
    const farmerTeam = generateLadderTeam(farmerClass, tier, nextSeed());
    const defenderTeam = generateLadderTeam(ladderClass, tier, nextSeed());
    const result = runBattle(farmerTeam, defenderTeam);
    if (result.winner === "L") wins++;
    else if (result.winner === "R") losses++;
    else draws++;
  }
  return { wins, losses, draws, winRate: wins / trials };
}

function pct(x) { return `${(x * 100).toFixed(1)}%`; }

console.log(`Validating ladder class-diversity under the real 5v5 model (${TRIALS} trials/cell, real runBattle + generateLadderTeam)...\n`);

const allResults = [];
for (const ladderClass of LADDER_CLASSES) {
  const { disadvantaged, efficient, mirror } = farmerClassesFor(ladderClass);
  console.log(`\n=== Ladder: ${ladderClass} (disadvantaged farmer class: ${disadvantaged}, efficient: ${efficient}) ===`);
  console.log("tier | disadvantaged win% | mirror win% | efficient win%");
  console.log("-----|---------------------|--------------|----------------");
  for (const tier of TIERS) {
    const dis = runCell(disadvantaged, ladderClass, tier, TRIALS);
    const mir = runCell(mirror, ladderClass, tier, TRIALS);
    const eff = runCell(efficient, ladderClass, tier, TRIALS);
    console.log(`  ${tier}  |       ${pct(dis.winRate).padStart(6)}        |    ${pct(mir.winRate).padStart(6)}    |     ${pct(eff.winRate).padStart(6)}`);
    allResults.push({ ladderClass, tier, disadvantaged: dis.winRate, mirror: mir.winRate, efficient: eff.winRate });
  }
}

console.log("\n\n=== Summary against the specific claim being tested ===");
console.log("Old 3v3 model: disadvantaged-class win rate was ~0% at every tier (a hard wall).");
console.log("Design intent: farming with the wrong class should be soft-gated (inefficient, not blocked).\n");

const bySize = { small: [], large: [] }; // small = still pure-class (1-3), large = outside-fill kicks in (4-5)
for (const r of allResults) (r.tier <= 3 ? bySize.small : bySize.large).push(r.disadvantaged);
const avg = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;

console.log(`Tiers 1-3 (still pure-class per design, wall EXPECTED here): avg disadvantaged win rate = ${pct(avg(bySize.small))}`);
console.log(`Tiers 4-5 (outside-class fill active, wall should be GONE here): avg disadvantaged win rate = ${pct(avg(bySize.large))}`);

const stillWalled = avg(bySize.large) < 0.02;
console.log(`\nVerdict: ${stillWalled
  ? "STILL a near-total wall at tiers 4-5 -- the outside-class fill fix does NOT resolve the problem as simulated."
  : "Tiers 4-5 show a real, non-zero disadvantaged win rate -- soft-gated, not blocked, as intended. Tiers 1-3 remain a hard wall as expected/accepted by design."}`);
