#!/usr/bin/env node
/**
 * Evolutionary meta-analysis: simulates real AI-vs-AI battles (using the SAME scoreAiCandidates
 * engine that plays the real app, not a separate heuristic) to evolve team compositions across
 * generations, and writes a log of the results for later analysis.
 *
 * Deliberate simplifications, stated up front rather than buried:
 * - Both sides play with FULL information (no hidden-info belief tracking per genome, per turn,
 *   per battle -- the research question here is which team COMPOSITIONS are strong, not how well
 *   the AI plays under fog; modeling belief state for every battle in every generation would be
 *   substantial added cost for a question this tool isn't asking).
 * - The starting population is seeded with UNBIASED random legal teams (unique affinities + the
 *   class-guarantee only) -- deliberately NOT using the app's own randomTeam(), which now already
 *   enforces a balanced core + playstyle. If balanced cores/archetype clustering show up in later
 *   generations, that's evolution finding it, not it being seeded in from the start.
 *
 * Usage: node meta_sim.js <generations> [populationSize] [opponentsPerGenome]
 *   node meta_sim.js 15
 *   node meta_sim.js 20 32 8
 *
 * Writes a dated log file to meta_sim_logs/ -- share that file back for analysis.
 */
const fs = require("fs");
const path = require("path");
const {
  makeFighter, abilityOptions, scoreAiCandidates, scoreForcedSwitchCandidate,
  classOfAffinity, CLASSES, BASICS, BOOTS, PLAYSTYLES, randomSetupSlotForAffWithPlaystyle,
  bestDefensiveCompletion,
} = require("../game/harness.js");
const { resolveActionId, resolveTeamTurn } = require("../game/scenario.js");

const ALL_AFFS = Object.values(CLASSES).flatMap((c) => c.affinities); // includes Wark
const NON_WARK_AFFS = ALL_AFFS.filter((a) => a !== "Wark");

// ============================================================
// BATTLE SIMULATION -- reuses the real engine end to end (resolveTeamTurn from scenario.js,
// scoreAiCandidates/scoreForcedSwitchCandidate from the app itself). Nothing here reimplements
// combat math; it only wires the real pieces together into an autonomous AI-vs-AI loop.
// ============================================================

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
// Full information: the AI's belief about the opponent's boots is certainty on the TRUE value,
// and Slot 3/4/Special are treated as already-observed. (scoreAiCandidates doesn't actually read
// knownSlot3/4/Special in its decisions -- those exist for the app's UI display -- but boots
// belief genuinely drives order estimation, so certainty there is the real "no hidden info" lever.)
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

// Simulates one full battle between two team setups (arrays of 5 {cls,aff,boots,slot3,slot4,
// special}), both sides AI-controlled with full information. Returns {winner, turns}; winner is
// "L"/"R"/"draw" (draw also covers hitting maxTurns without a result, to avoid a stall-vs-stall
// team looping forever).
function simulateBattle(teamLSetup, teamRSetup, maxTurns = 100) {
  let teamL = teamLSetup.map((s) => makeFighter(s.cls, s.aff, s.boots, s.slot3, s.slot4, s.special));
  let teamR = teamRSetup.map((s) => makeFighter(s.cls, s.aff, s.boots, s.slot3, s.slot4, s.special));
  let activeL = 0, activeR = 0;

  for (let turn = 1; turn <= maxTurns; turn++) {
    const lAlive = teamL.some((f) => f.hp > 0), rAlive = teamR.some((f) => f.hp > 0);
    if (!lAlive || !rAlive) return { winner: !lAlive && !rAlive ? "draw" : (!lAlive ? "R" : "L"), turns: turn - 1 };

    const A = chooseAction(teamL[activeL], activeL, teamL, teamR[activeR], teamR);
    const B = chooseAction(teamR[activeR], activeR, teamR, teamL[activeL], teamL);
    const result = resolveTeamTurn({ teamL, activeL, teamR, activeR }, A, B, turn);
    teamL = result.teamL; teamR = result.teamR; activeL = result.activeL; activeR = result.activeR;
    if (result.winner) return { winner: result.winner, turns: turn };

    if (teamL[activeL].hp <= 0 && teamL.some((f) => f.hp > 0)) {
      const t = chooseForcedSwitch(teamL, teamR[activeR]);
      if (t === null) return { winner: "R", turns: turn };
      activeL = t;
    }
    if (teamR[activeR].hp <= 0 && teamR.some((f) => f.hp > 0)) {
      const t = chooseForcedSwitch(teamR, teamL[activeL]);
      if (t === null) return { winner: "L", turns: turn };
      activeR = t;
    }
  }
  return { winner: "draw", turns: maxTurns };
}

module.exports = { simulateBattle, computeFighterMoves, computeFighterSpecial };

// ============================================================
// EVOLUTIONARY SEARCH
// A genome is a team: an array of 5 {cls, aff, boots, slot3, slot4, special}, the same shape
// used everywhere else in the app. The starting population is UNBIASED (unique affinities +
// class-guarantee only, no balanced-core/playstyle weighting) -- deliberately not using the
// app's own randomTeam(), so that any archetype clustering seen in later generations is
// something evolution actually found, not something seeded in from the start.
// ============================================================

function randomChoice(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function shuffleArr(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1));[a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function randomSlotFor(aff, cls) {
  const opts = abilityOptions({ cls, aff });
  return {
    cls, aff, boots: randomChoice(Object.keys(BOOTS)),
    slot3: opts.slot3choices.length ? randomChoice(opts.slot3choices).id : null,
    slot4: opts.slot4choices.length ? randomChoice(opts.slot4choices).id : null,
    special: randomChoice(opts.specialChoices).id,
  };
}
function randomLegalTeamUnbiased() {
  const guaranteed = ["Magic", "Melee", "Ranged"].map((cls) => randomChoice(CLASSES[cls].affinities));
  const used = new Set(guaranteed);
  const extra = shuffleArr(ALL_AFFS.filter((a) => !used.has(a))).slice(0, 2);
  return shuffleArr([...guaranteed, ...extra]).map((aff) => randomSlotFor(aff, classOfAffinity(aff)));
}

// ============================================================
// ANCHORED GENOMES
// Per the design discussion: an unconstrained population drifts away from any archetype in
// service of raw fitness (nothing was protecting the theme, only seeding it). A genome is now
// { playstyle, slots }: 2 of the 5 slots (indices 0-1, "anchors") are locked to that playstyle's
// identity -- boots always, affinity drawn from the archetype's own lean pool -- and can never
// mutate away from it. The remaining 3 slots are completely free to evolve toward whatever
// actually wins. That's the closest whole-fighter approximation to "a third" of the roster
// committed to the theme, leaving enough free slots that the team still has to earn its wins.
// ============================================================

const PLAYSTYLE_NAMES = Object.keys(PLAYSTYLES);

function randomAnchoredTeam(playstyleName) {
  const playstyle = PLAYSTYLES[playstyleName];
  const used = new Set();
  const pool = playstyle.leanAffinities.filter((a) => ALL_AFFS.includes(a));
  const anchorAffs = shuffleArr(pool).slice(0, 2);
  while (anchorAffs.length < 2) anchorAffs.push(randomChoice(ALL_AFFS.filter((a) => !anchorAffs.includes(a))));
  anchorAffs.forEach((a) => used.add(a));
  const anchors = anchorAffs.map((aff) => randomSetupSlotForAffWithPlaystyle(aff, playstyle));

  // Stall specifically builds its remaining slots to maximize defensive coverage across as many
  // threats as possible -- that's its actual identity as a team ("have an answer to everything"),
  // not just a flavor lean like the other playstyles' free slots.
  let freeAffs;
  if (playstyleName === "Stall") {
    freeAffs = bestDefensiveCompletion(anchorAffs, 3);
  } else {
    freeAffs = [];
    while (freeAffs.length < 3) {
      const pick = randomChoice(ALL_AFFS.filter((a) => !used.has(a) && !freeAffs.includes(a)));
      freeAffs.push(pick);
    }
  }
  freeAffs.forEach((a) => used.add(a));
  const freeSlots = freeAffs.map((aff) => randomSlotFor(aff, classOfAffinity(aff)));
  return repairAnchoredTeam({ playstyle: playstyleName, slots: [...anchors, ...freeSlots] });
}

// Enforces, in order: (1) the anchor slots (0-1) are valid for their genome's playstyle AND
// distinct from each other -- anchors get FIRST claim on the lean pool, deliberately ignoring
// whatever the free slots currently hold, since a free slot "camping" on one of a playstyle's
// few lean affinities must never be allowed to starve an anchor out of a valid pick; (2) no
// duplicate affinity anywhere, fixing free slots to resolve any collision with an anchor (never
// the reverse); (3) Magic/Melee/Ranged all present, only ever touching free slots, tracking
// which free index each fix claims so two missing classes can't clobber the same slot.
function repairAnchoredTeam(genome) {
  const playstyle = PLAYSTYLES[genome.playstyle];
  const result = genome.slots.map((s) => ({ ...s }));

  for (const idx of [0, 1]) {
    const otherAnchorAff = idx === 0 ? result[1].aff : result[0].aff;
    result[idx].boots = playstyle.boots;
    if (!playstyle.leanAffinities.includes(result[idx].aff) || result[idx].aff === otherAnchorAff) {
      const pool = playstyle.leanAffinities.filter((a) => a !== otherAnchorAff);
      const newAff = pool.length ? randomChoice(pool) : randomChoice(ALL_AFFS.filter((a) => a !== otherAnchorAff));
      result[idx] = randomSetupSlotForAffWithPlaystyle(newAff, playstyle);
    }
  }

  const used = new Set([result[0].aff, result[1].aff]);
  for (let i = 2; i < result.length; i++) {
    if (used.has(result[i].aff)) {
      const pool = ALL_AFFS.filter((a) => !used.has(a));
      const newAff = randomChoice(pool);
      result[i] = randomSlotFor(newAff, classOfAffinity(newAff));
    }
    used.add(result[i].aff);
  }

  // Class-guarantee: recomputed fresh each pass, since fixing one gap could otherwise
  // accidentally create another (e.g. sacrificing the only remaining Melee slot to patch a
  // missing Ranged). Prefers to sacrifice a free slot whose class is redundant (already present
  // elsewhere) over one that's the sole holder of its class; loops until nothing is missing.
  for (let guard = 0; guard < 5; guard++) {
    const missingNow = ["Magic", "Melee", "Ranged"].filter((cls) => !result.some((s) => s.cls === cls));
    if (!missingNow.length) break;
    const cls = missingNow[0];
    const classCounts = {};
    result.forEach((s) => { classCounts[s.cls] = (classCounts[s.cls] || 0) + 1; });
    const freeIndices = [2, 3, 4];
    const redundant = freeIndices.filter((i) => classCounts[result[i].cls] > 1);
    const idx = redundant.length ? randomChoice(redundant) : randomChoice(freeIndices);
    used.delete(result[idx].aff);
    const pool = CLASSES[cls].affinities.filter((a) => !used.has(a));
    if (!pool.length) continue;
    const newAff = randomChoice(pool);
    result[idx] = randomSlotFor(newAff, cls);
    used.add(newAff);
  }
  return { playstyle: genome.playstyle, slots: result };
}

function crossoverAnchored(parentA, parentB) {
  const childPlaystyle = randomChoice([parentA.playstyle, parentB.playstyle]);
  if (childPlaystyle === "Stall") {
    // Stall's 5 affinities are a package deal (the whole point of locking them is to preserve
    // the defensive-coverage guarantee across generations) -- inherit the roster wholesale from
    // one Stall parent rather than mixing slots between parents. Swapping individual slots could
    // otherwise land an ability ID onto a fighter of the wrong class/affinity for it (e.g.
    // Toughen, a Wark-only ability, ending up on a Magic fighter from a slot-level swap).
    const stallParents = [parentA, parentB].filter((p) => p.playstyle === "Stall");
    const stallParent = randomChoice(stallParents);
    return repairAnchoredTeam({ playstyle: "Stall", slots: stallParent.slots.map((s) => ({ ...s })) });
  }
  const childSlots = parentA.slots.map((slotA, i) => (Math.random() < 0.5 ? { ...slotA } : { ...parentB.slots[i] }));
  return repairAnchoredTeam({ playstyle: childPlaystyle, slots: childSlots });
}

function mutateAbilitySlot(slot) {
  const opts = abilityOptions({ cls: slot.cls, aff: slot.aff });
  const which = randomChoice(["slot3", "slot4", "special"]);
  const result = { ...slot };
  if (which === "slot3" && opts.slot3choices.length) result.slot3 = randomChoice(opts.slot3choices).id;
  else if (which === "slot4" && opts.slot4choices.length) result.slot4 = randomChoice(opts.slot4choices).id;
  else result.special = randomChoice(opts.specialChoices).id;
  return result;
}

function mutateAnchored(genome, rate = 0.3) {
  if (Math.random() > rate) return genome;
  // Rare: flip the genome's entire playstyle commitment (lets evolution also tell us which
  // archetype tends to win out over generations, same spirit as the earlier affinity-cycling
  // finding, just at the archetype level instead).
  if (Math.random() < 0.08) {
    const newPlaystyle = randomChoice(PLAYSTYLE_NAMES.filter((p) => p !== genome.playstyle));
    if (newPlaystyle === "Stall") {
      // Flipping INTO Stall: re-derive a fresh defensive-coverage-optimized roster rather than
      // inheriting whatever affinities the pre-flip genome happened to have -- a genome that
      // becomes Stall should get the same coverage guarantee a Stall genome born from scratch
      // gets, not whatever Hyperoffense/Tempo affinities it's carrying over.
      const playstyle = PLAYSTYLES.Stall;
      const pool = playstyle.leanAffinities.filter((a) => ALL_AFFS.includes(a));
      const anchorAffs = shuffleArr(pool).slice(0, 2);
      const anchors = anchorAffs.map((aff) => randomSetupSlotForAffWithPlaystyle(aff, playstyle));
      const freeAffs = bestDefensiveCompletion(anchorAffs, 3);
      const freeSlots = freeAffs.map((aff) => randomSlotFor(aff, classOfAffinity(aff)));
      return repairAnchoredTeam({ playstyle: "Stall", slots: [...anchors, ...freeSlots] });
    }
    return repairAnchoredTeam({ playstyle: newPlaystyle, slots: genome.slots });
  }
  const result = genome.slots.map((s) => ({ ...s }));
  const idx = Math.floor(Math.random() * result.length);
  if (idx < 2) {
    // Anchor slots: ability tweaks only -- boots and affinity are protected, or this stops
    // being an anchor at all.
    result[idx] = mutateAbilitySlot(result[idx]);
  } else {
    const roll = Math.random();
    // Stall's free-slot affinities are locked in at birth (or at the moment a genome becomes
    // Stall) -- the whole roster was chosen together to maximize defensive coverage, and letting
    // individual free slots re-roll their affinity at random would slowly erode that guarantee
    // generation over generation, even though the team never stopped being "Stall" the whole
    // time. Boots and movesets stay fully free to evolve; every other playstyle keeps the
    // original full affinity-reroll option, since they were never coverage-optimized to begin
    // with and have nothing to protect.
    if (roll < 0.4) result[idx].boots = randomChoice(Object.keys(BOOTS));
    else if (roll < 0.85 || genome.playstyle === "Stall") result[idx] = mutateAbilitySlot(result[idx]);
    else {
      const used = new Set(result.map((s) => s.aff));
      used.delete(result[idx].aff);
      const newAff = randomChoice(ALL_AFFS.filter((a) => !used.has(a)));
      result[idx] = randomSlotFor(newAff, classOfAffinity(newAff));
    }
  }
  return repairAnchoredTeam({ playstyle: genome.playstyle, slots: result });
}

// Fitness = win rate (draws count as half a win) across a sample of random opponents from the
// same population -- not a full round-robin (population^2 battles per generation gets expensive
// fast), but every genome gets evaluated against a fresh random sample each generation.
function evaluateFitness(population, opponentsPerGenome) {
  const tally = population.map(() => ({ wins: 0, draws: 0, games: 0 }));
  for (let i = 0; i < population.length; i++) {
    for (let k = 0; k < opponentsPerGenome; k++) {
      let j = Math.floor(Math.random() * population.length);
      while (j === i && population.length > 1) j = Math.floor(Math.random() * population.length);
      const r = simulateBattle(population[i].slots, population[j].slots);
      tally[i].games++;
      if (r.winner === "L") tally[i].wins++;
      else if (r.winner === "draw") tally[i].draws++;
    }
  }
  return tally.map((t) => (t.wins + 0.5 * t.draws) / Math.max(1, t.games));
}

function describeTeam(genome) {
  return genome.slots.map((f, i) => `    ${i < 2 ? "[anchor]" : "[free]  "} ${f.aff} ${f.cls} | boots=${f.boots} | slot3=${f.slot3} slot4=${f.slot4} special=${f.special}`).join("\n");
}
function summarizeGeneration(ranked) {
  const affCounts = {}, bootsCounts = {}, playstyleCounts = {}, playstyleFitness = {};
  for (const { genome, fitness } of ranked) {
    playstyleCounts[genome.playstyle] = (playstyleCounts[genome.playstyle] || 0) + 1;
    playstyleFitness[genome.playstyle] = (playstyleFitness[genome.playstyle] || 0) + fitness;
    for (const f of genome.slots) {
      affCounts[f.aff] = (affCounts[f.aff] || 0) + 1;
      bootsCounts[f.boots] = (bootsCounts[f.boots] || 0) + 1;
    }
  }
  const fitnesses = ranked.map((r) => r.fitness);
  const avg = fitnesses.reduce((a, b) => a + b, 0) / fitnesses.length;
  const lines = [];
  lines.push(`Best fitness: ${ranked[0].fitness.toFixed(3)} | Avg: ${avg.toFixed(3)} | Worst: ${fitnesses[fitnesses.length - 1].toFixed(3)}`);
  lines.push(`Playstyle population share & avg fitness: ${PLAYSTYLE_NAMES.map((p) => `${p}=${playstyleCounts[p] || 0} (avg ${((playstyleFitness[p] || 0) / (playstyleCounts[p] || 1)).toFixed(3)})`).join(", ")}`);
  lines.push(`Affinity frequency: ${Object.entries(affCounts).sort((a, b) => b[1] - a[1]).map(([a, c]) => `${a}=${c}`).join(", ")}`);
  lines.push(`Boots frequency: ${Object.entries(bootsCounts).sort((a, b) => b[1] - a[1]).map(([a, c]) => `${a}=${c}`).join(", ")}`);
  lines.push(`Best team this generation (fitness ${ranked[0].fitness.toFixed(3)}, playstyle ${ranked[0].genome.playstyle}):`);
  lines.push(describeTeam(ranked[0].genome));
  return lines.join("\n");
}

function runEvolutionCore(generations, populationSize, opponentsPerGenome, quiet) {
  let population = Array.from({ length: populationSize }, () => randomAnchoredTeam(randomChoice(PLAYSTYLE_NAMES)));
  const log = [];
  log.push(`# Evolutionary Meta-Analysis Log (Archetype-Anchored)`);
  log.push(`Generated: ${new Date().toISOString()}`);
  log.push(`Generations: ${generations} | Population: ${populationSize} | Opponents/genome/gen: ${opponentsPerGenome}`);
  log.push(`Both sides play with full information (no hidden-info belief modeling per genome/battle).`);
  log.push(`Every genome commits to one playstyle (${PLAYSTYLE_NAMES.join("/")}); 2 of its 5 fighters ("anchors") are permanently locked to that archetype's boots + affinity identity and can never mutate away from it. The other 3 ("free") evolve with no constraint at all.`);
  log.push("");

  let finalRanked = null;
  for (let gen = 1; gen <= generations; gen++) {
    const fitness = evaluateFitness(population, opponentsPerGenome);
    const ranked = population.map((genome, i) => ({ genome, fitness: fitness[i] })).sort((a, b) => b.fitness - a.fitness);

    log.push(`## Generation ${gen}`);
    log.push(summarizeGeneration(ranked));
    log.push("");
    if (!quiet) console.log(`Gen ${gen}/${generations}: best=${ranked[0].fitness.toFixed(3)} avg=${(fitness.reduce((a, b) => a + b, 0) / fitness.length).toFixed(3)} (${ranked[0].genome.playstyle})`);

    if (gen === generations) {
      finalRanked = ranked;
      log.push(`## Final Champions (top 5 of the last generation)`);
      ranked.slice(0, 5).forEach((r, i) => {
        log.push(`### #${i + 1} -- fitness ${r.fitness.toFixed(3)} -- ${r.genome.playstyle}`);
        log.push(describeTeam(r.genome));
        log.push("");
      });
      break;
    }

    const survivorCount = Math.max(2, Math.floor(populationSize * 0.5));
    const survivors = ranked.slice(0, survivorCount).map((r) => r.genome);
    const freshCount = Math.max(1, Math.floor(populationSize * 0.1));
    const nextGen = [ranked[0].genome]; // elitism: best genome carries over unchanged
    while (nextGen.length < populationSize - freshCount) {
      nextGen.push(mutateAnchored(crossoverAnchored(randomChoice(survivors), randomChoice(survivors))));
    }
    while (nextGen.length < populationSize) nextGen.push(randomAnchoredTeam(randomChoice(PLAYSTYLE_NAMES)));
    population = nextGen;
  }

  return { log: log.join("\n"), finalRanked };
}

function runEvolution(generations, populationSize, opponentsPerGenome) {
  return runEvolutionCore(generations, populationSize, opponentsPerGenome, false).log;
}

// Same evolution, but also returns the final generation's ranked population (genome + its
// in-population fitness) so a caller can pull out actual champion genomes to use elsewhere --
// e.g. cross-validating them against a broader gauntlet and exporting the best as real presets.
function runEvolutionForExport(generations, populationSize, opponentsPerGenome, quiet = true) {
  return runEvolutionCore(generations, populationSize, opponentsPerGenome, quiet);
}

if (require.main === module) {
  const generations = parseInt(process.argv[2], 10) || 15;
  const populationSize = parseInt(process.argv[3], 10) || 24;
  const opponentsPerGenome = parseInt(process.argv[4], 10) || 6;

  console.log(`Running evolution: ${generations} generations, population ${populationSize}, ${opponentsPerGenome} opponents/genome/generation...`);
  const start = Date.now();
  const logText = runEvolution(generations, populationSize, opponentsPerGenome);
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`Done in ${elapsed}s.`);

  const outDir = path.join(__dirname, "meta_sim_logs");
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir);
  const filename = `meta_sim_${new Date().toISOString().replace(/[:.]/g, "-")}.md`;
  const outPath = path.join(outDir, filename);
  fs.writeFileSync(outPath, logText);
  console.log(`Log written to ${outPath}`);
}

module.exports.runEvolution = runEvolution;
module.exports.runEvolutionForExport = runEvolutionForExport;
module.exports.randomLegalTeamUnbiased = randomLegalTeamUnbiased;
module.exports.randomAnchoredTeam = randomAnchoredTeam;
module.exports.repairAnchoredTeam = repairAnchoredTeam;
module.exports.crossoverAnchored = crossoverAnchored;
module.exports.mutateAnchored = mutateAnchored;
module.exports.evaluateFitness = evaluateFitness;
module.exports.PLAYSTYLE_NAMES = PLAYSTYLE_NAMES;
module.exports.describeTeam = describeTeam;

