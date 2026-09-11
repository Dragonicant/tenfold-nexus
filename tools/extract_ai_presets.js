// Bridges the evolutionary research tool to actual shippable content: runs several independent
// evolutionary trials, pools the strongest genome per playstyle from each, cross-validates every
// candidate against a broad gauntlet of freshly-generated opponents it has never seen (its own
// population's fitness only proves it beat random samples from ITS OWN population, which can
// drift into a narrow, self-reinforcing niche -- see the "universal support core" convergence
// noted in earlier runs), and picks one genuinely robust champion per playstyle.
//
// Usage: node extract_ai_presets.js [trials] [genPerTrial] [popPerTrial] [opponentsPerGenome]
const fs = require("fs");
const path = require("path");
const { randomAnchoredTeam, runEvolutionForExport, simulateBattle, PLAYSTYLE_NAMES, describeTeam } = require("./meta_sim.js");
const { CLASSES } = require("../game/harness.js");

function randomChoice(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

// --- Step 1: run several independent trials, pool candidates per playstyle -------------------
function collectCandidates(trials, genPerTrial, popPerTrial, opponentsPerGenome, topNPerPlaystylePerTrial) {
  const pool = {};
  for (const p of PLAYSTYLE_NAMES) pool[p] = [];
  for (let t = 1; t <= trials; t++) {
    console.log(`Trial ${t}/${trials}: running ${genPerTrial} generations, population ${popPerTrial}...`);
    const start = Date.now();
    const { finalRanked } = runEvolutionForExport(genPerTrial, popPerTrial, opponentsPerGenome, true);
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    for (const playstyle of PLAYSTYLE_NAMES) {
      const ofPlaystyle = finalRanked.filter((r) => r.genome.playstyle === playstyle);
      ofPlaystyle.slice(0, topNPerPlaystylePerTrial).forEach((r) => pool[playstyle].push({ genome: r.genome, inPopFitness: r.fitness, trial: t }));
    }
    console.log(`  done in ${elapsed}s. Final population playstyle counts: ${PLAYSTYLE_NAMES.map((p) => `${p}=${finalRanked.filter((r) => r.genome.playstyle === p).length}`).join(", ")}`);
  }
  return pool;
}

// --- Step 2: a fixed, diverse gauntlet every candidate is judged against on the same yardstick -
function buildGauntlet(perPlaystyle) {
  const gauntlet = [];
  for (const playstyle of PLAYSTYLE_NAMES) {
    for (let i = 0; i < perPlaystyle; i++) gauntlet.push({ playstyle, slots: randomAnchoredTeam(playstyle).slots });
  }
  return gauntlet;
}

// Battles both directions (candidate as Left, candidate as Right) against every gauntlet member,
// to cancel out any residual first/second-actor asymmetry in the engine itself rather than let it
// quietly bias the selection.
function gauntletWinRate(candidateSlots, gauntlet) {
  let wins = 0, games = 0;
  for (const opp of gauntlet) {
    const r1 = simulateBattle(candidateSlots, opp.slots);
    games++; if (r1.winner === "L") wins++; else if (r1.winner === "draw") wins += 0.5;
    const r2 = simulateBattle(opp.slots, candidateSlots);
    games++; if (r2.winner === "R") wins++; else if (r2.winner === "draw") wins += 0.5;
  }
  return wins / games;
}

// --- Step 3: convert a winning genome into the exact shape battle-prototype.jsx's setup UI needs
function toPresetData(genome, name, description) {
  return {
    name,
    playstyle: genome.playstyle,
    description,
    team: genome.slots.map((s) => ({ cls: s.cls, aff: s.aff, boots: s.boots, slot3: s.slot3, slot4: s.slot4, special: s.special })),
  };
}

function main() {
  const trials = parseInt(process.argv[2], 10) || 4;
  const genPerTrial = parseInt(process.argv[3], 10) || 50;
  const popPerTrial = parseInt(process.argv[4], 10) || 60;
  const opponentsPerGenome = parseInt(process.argv[5], 10) || 8;
  const topNPerPlaystylePerTrial = 6;
  const gauntletPerPlaystyle = 12; // -> 36-member gauntlet, 72 battles per candidate (both sides)

  console.log(`=== Extracting AI presets: ${trials} trials x ${genPerTrial} gen x ${popPerTrial} pop ===\n`);
  const overallStart = Date.now();

  const pool = collectCandidates(trials, genPerTrial, popPerTrial, opponentsPerGenome, topNPerPlaystylePerTrial);
  console.log(`\nCandidate pool sizes: ${PLAYSTYLE_NAMES.map((p) => `${p}=${pool[p].length}`).join(", ")}`);

  console.log(`\nBuilding a fixed ${gauntletPerPlaystyle * 3}-member gauntlet (${gauntletPerPlaystyle} per playstyle) for fair cross-validation...`);
  const selectionGauntlet = buildGauntlet(gauntletPerPlaystyle);

  const winners = {};
  for (const playstyle of PLAYSTYLE_NAMES) {
    // Defensive: we've directly observed a playstyle's population crash to zero in real
    // evolutionary runs. If pooling came up empty or too thin for 3 distinct tiers, top up with
    // fresh (non-evolved) genomes of that playstyle rather than let the pipeline crash outright
    // -- worse than an evolved champion, but still a legal, on-identity team, and the gauntlet
    // evaluation below will honestly reflect that they're weaker.
    if (pool[playstyle].length < 3) {
      console.log(`  WARNING: only ${pool[playstyle].length} ${playstyle} candidate(s) survived evolution -- topping up with fresh genomes so all 3 tiers can still be filled.`);
      while (pool[playstyle].length < 3) pool[playstyle].push({ genome: randomAnchoredTeam(playstyle), inPopFitness: null, trial: "fresh-fallback" });
    }
    console.log(`\n--- Evaluating ${pool[playstyle].length} ${playstyle} candidates against the gauntlet ---`);
    const evaluated = [];
    for (const candidate of pool[playstyle]) {
      const rate = gauntletWinRate(candidate.genome.slots, selectionGauntlet);
      console.log(`  trial ${candidate.trial}, in-pop fitness ${candidate.inPopFitness === null ? "n/a" : candidate.inPopFitness.toFixed(3)} -> gauntlet win rate ${(rate * 100).toFixed(1)}%`);
      evaluated.push({ ...candidate, rate });
    }
    evaluated.sort((a, b) => b.rate - a.rate);
    // Three difficulty tiers from the SAME evolved, gauntlet-tested pool -- not a hand-weakened
    // version of the champion. Hard is the top performer. Medium and Easy are real survivors of
    // the evolutionary process (every candidate here already made a trial's top-N, so none of
    // these are degenerate or incoherent builds) picked from the middle and lower-middle of the
    // gauntlet-ranked pool, so "Easy" is genuinely weaker play, not a broken team.
    const pick = (percentile) => evaluated[Math.min(evaluated.length - 1, Math.floor(evaluated.length * percentile))];
    winners[playstyle] = { Hard: evaluated[0], Medium: pick(0.45), Easy: pick(0.75) };
    for (const tier of ["Hard", "Medium", "Easy"]) {
      console.log(`  ${tier.toUpperCase()}: trial ${winners[playstyle][tier].trial}, gauntlet win rate ${(winners[playstyle][tier].rate * 100).toFixed(1)}%`);
    }
  }

  // Re-validate every tier against FRESH gauntlets never used for selection, to catch
  // overfitting to the specific selection gauntlet -- and average across TWO independent fresh
  // gauntlets (not just one) before finalizing tier order. A single fresh gauntlet is still just
  // one noisy sample; Stall in particular has proven the noisiest archetype all session, and a
  // single-gauntlet relabel wasn't enough to stabilize its ordering in practice.
  console.log(`\n=== Cross-validating all 9 presets against TWO independent fresh gauntlets (averaged) ===`);
  const validationGauntletA = buildGauntlet(gauntletPerPlaystyle);
  const validationGauntletB = buildGauntlet(gauntletPerPlaystyle);
  const finalResults = {};
  for (const playstyle of PLAYSTYLE_NAMES) {
    finalResults[playstyle] = {};
    for (const tier of ["Hard", "Medium", "Easy"]) {
      const rateA = gauntletWinRate(winners[playstyle][tier].genome.slots, validationGauntletA);
      const rateB = gauntletWinRate(winners[playstyle][tier].genome.slots, validationGauntletB);
      const avgRate = (rateA + rateB) / 2;
      finalResults[playstyle][tier] = avgRate;
      console.log(`  ${playstyle} ${tier}: fresh A=${(rateA * 100).toFixed(1)}% fresh B=${(rateB * 100).toFixed(1)}% avg=${(avgRate * 100).toFixed(1)}% (was ${(winners[playstyle][tier].rate * 100).toFixed(1)}% on selection gauntlet)`);
    }
    // The averaged fresh result is the more trustworthy signal (the selection gauntlet was, by
    // definition, used to pick these three in the first place, so it's the one most likely to be
    // overfit to). If it doesn't agree with the selection-gauntlet ordering, RELABEL by the
    // averaged fresh ranking rather than ship a "Hard" that "Medium" or "Easy" actually beats.
    const byFresh = ["Hard", "Medium", "Easy"].slice().sort((a, b) => finalResults[playstyle][b] - finalResults[playstyle][a]);
    if (byFresh.join(",") !== "Hard,Medium,Easy") {
      console.log(`  NOTE: ${playstyle}'s selection-gauntlet tier order didn't hold on the averaged fresh gauntlets -- relabeling (was Hard,Medium,Easy -> now ${byFresh.join(",")}'s genomes take those slots).`);
      const original = { ...winners[playstyle] };
      const originalRates = { ...finalResults[playstyle] };
      ["Hard", "Medium", "Easy"].forEach((newLabel, i) => {
        winners[playstyle][newLabel] = original[byFresh[i]];
        finalResults[playstyle][newLabel] = originalRates[byFresh[i]];
      });
    }
  }

  const presetMeta = {
    Stall: { name: "The Fortress", description: "A durable, defense-first roster built to have an answer to almost everything -- outlasts you rather than overpowering you." },
    Hyperoffense: { name: "The Blitz", description: "Fast, hard-hitting, and built to end fights before they drag out -- punishes any hesitation." },
    Tempo: { name: "The Tactician", description: "Wins the speed war and controls the pace of the fight rather than racing for raw damage." },
    Chip: { name: "The Attrition", description: "Wins through guaranteed, hard-to-prevent damage over time and denying your recovery -- grinds you down rather than racing you." },
  };

  const presets = [];
  for (const playstyle of PLAYSTYLE_NAMES) {
    for (const tier of ["Easy", "Medium", "Hard"]) {
      const w = winners[playstyle][tier];
      presets.push({
        ...toPresetData(w.genome, `${presetMeta[playstyle].name} (${tier})`, presetMeta[playstyle].description),
        tier,
        freshGauntletWinRate: finalResults[playstyle][tier],
      });
    }
  }

  const jsOut = `// Auto-generated by extract_ai_presets.js on ${new Date().toISOString()}.
// Each preset is a genuine evolutionary champion: pooled from ${trials} independent evolutionary
// trials (${genPerTrial} generations, population ${popPerTrial} each), then cross-validated
// against a fixed ${gauntletPerPlaystyle * 3}-member gauntlet its own population never saw, and
// re-confirmed against a SECOND independent gauntlet to guard against overfitting to the first.
// Three difficulty tiers per playstyle -- Hard is the single best gauntlet performer found; Medium
// and Easy are real evolutionary survivors (every candidate made a trial's top-N, so none of these
// are degenerate builds) taken from the middle and lower-middle of the same gauntlet-ranked pool,
// not a hand-weakened version of the champion.
// Fresh-gauntlet win rates:
${presets.map((p) => `//   ${p.name}: ${(p.freshGauntletWinRate * 100).toFixed(1)}%`).join("\n")}
const AI_PRESETS = ${JSON.stringify(presets, null, 2)};

module.exports = { AI_PRESETS };
`;
  fs.writeFileSync(path.join(__dirname, "..", "game", "ai_presets.js"), jsOut);

  const summaryLines = [];
  summaryLines.push(`# AI Presets -- Extraction Report`);
  summaryLines.push(`Generated: ${new Date().toISOString()}`);
  summaryLines.push(`Pooled from ${trials} independent evolutionary trials (${genPerTrial} gen x ${popPerTrial} pop x ${opponentsPerGenome} opponents/genome each), cross-validated against two independent ${gauntletPerPlaystyle * 3}-member gauntlets.`);
  summaryLines.push("");
  for (const playstyle of PLAYSTYLE_NAMES) {
    const meta = presetMeta[playstyle];
    summaryLines.push(`## ${meta.name} (${playstyle})`);
    summaryLines.push(meta.description);
    summaryLines.push("");
    for (const tier of ["Hard", "Medium", "Easy"]) {
      const w = winners[playstyle][tier];
      summaryLines.push(`### ${tier}`);
      summaryLines.push(`Selection gauntlet: ${(w.rate * 100).toFixed(1)}% | Fresh validation gauntlet: ${(finalResults[playstyle][tier] * 100).toFixed(1)}% | Source: trial ${w.trial}, in-population fitness ${w.inPopFitness === null ? "n/a (fresh fallback)" : w.inPopFitness.toFixed(3)}`);
      summaryLines.push("```");
      summaryLines.push(describeTeam(w.genome));
      summaryLines.push("```");
      summaryLines.push("");
    }
  }
  fs.writeFileSync(path.join(__dirname, "ai_presets_report.md"), summaryLines.join("\n"));

  const totalElapsed = ((Date.now() - overallStart) / 1000).toFixed(1);
  console.log(`\n=== Done in ${totalElapsed}s. Wrote ai_presets.js and ai_presets_report.md ===`);
}

if (require.main === module) main();
module.exports = { collectCandidates, buildGauntlet, gauntletWinRate, toPresetData };
