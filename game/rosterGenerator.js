// Procedural roster generation: "N core (one of each affinity in the class) + fill remaining
// slots from OUTSIDE the class" -- the rule worked out across several design turns. Team size
// doubles as tier (1v1 through 5v5); sizes 1-2 haven't been given an explicit rule for WHICH of
// the class's 3 affinities appear, so this picks randomly among them each generation. Flagging
// that assumption here rather than silently deciding it.
//
// Deliberately does NOT touch HP/stat scaling for difficulty -- an earlier pass used a raw HP
// multiplier per tier and was explicitly corrected: tiers will scale difficulty some other way,
// mechanism not yet designed. The `difficultySeed` param exists so callers get a stable,
// reproducible roster (same seed -> same roster) without this module inventing a difficulty
// curve it hasn't been given a spec for. Wire in the real mechanism here once it's designed.
const { CLASSES, abilityOptions } = require("./harness.js");

const REAL_CLASSES = ["Magic", "Melee", "Ranged"]; // Wark excluded as a CORE class (it has only
// one affinity, so it can't provide "3 core"), but it's still a valid OUTSIDE-the-class pick.
const ALL_AFFINITIES = Object.entries(CLASSES).flatMap(([cls, d]) => d.affinities.map((aff) => ({ cls, aff })));

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle(rng, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function pickBoots(rng) {
  return ["Fast", "Power", "Tank"][Math.floor(rng() * 3)];
}
// basicsOnly (Tier 1's format -- see generateLadderTeam) means no boots either, not just no
// chosen Slot 3/4/Special -- boots still change Defense/Speed even for a basics-only fighter
// (see makeFighter in harness.js), so leaving boots assigned would silently break the "every
// fight comes down purely to class, affinity, and base stats" guarantee Tier 1 promises.
function slotFor(cls, aff, rng, basicsOnly) {
  return { cls, aff, boots: basicsOnly ? null : pickBoots(rng), slot3: null, slot4: null, special: null, basicsOnly };
}

// Generates a legal, class-appropriate roster for a farming ladder (locked to one class) at a
// given team size (1-5, doubling as tier). Tier 1 (team size 1) is always basics-only, no boots --
// that restriction isn't unique to the fixed early campaign track, it's the whole tier's format,
// so it applies here too and to generateStreakOpponent below (see index.js's ladderRosterTeam for
// the matching rule on the player's own side of a Tier 1 ladder fight).
function generateLadderTeam(ladderClass, teamSize, difficultySeed = Date.now()) {
  if (!REAL_CLASSES.includes(ladderClass)) throw new Error(`Ladders are class-locked to Magic/Melee/Ranged, got: ${ladderClass}`);
  if (teamSize < 1 || teamSize > 5) throw new Error(`teamSize must be 1-5, got: ${teamSize}`);
  const basicsOnly = teamSize === 1;
  const rng = mulberry32(difficultySeed);
  const classAffs = CLASSES[ladderClass].affinities; // exactly 3

  if (teamSize <= 3) {
    return shuffle(rng, classAffs).slice(0, teamSize).map((aff) => slotFor(ladderClass, aff, rng, basicsOnly));
  }
  // teamSize 4 or 5: all 3 core affinities, plus (teamSize - 3) picks from OUTSIDE this class.
  const core = classAffs.map((aff) => slotFor(ladderClass, aff, rng, basicsOnly));
  const outsidePool = ALL_AFFINITIES.filter((x) => x.cls !== ladderClass);
  const outsidePicks = shuffle(rng, outsidePool).slice(0, teamSize - 3).map((x) => slotFor(x.cls, x.aff, rng, basicsOnly));
  return [...core, ...outsidePicks];
}

// Generates a generic procedural opponent for MAIN CAMPAIGN levels (not class-locked to a
// ladder) -- levels 1-9 within a tier. Tier 10 is the hand-authored boss and is NOT this
// function's job; callers should branch to boss content separately.
function generateCampaignTeam(teamSize, difficultySeed = Date.now()) {
  if (teamSize < 1 || teamSize > 5) throw new Error(`teamSize must be 1-5, got: ${teamSize}`);
  const rng = mulberry32(difficultySeed);
  // No class-lock here -- ensure the real class-guarantee (Magic/Melee/Ranged present) once
  // teamSize allows it, same invariant the rest of this codebase already enforces everywhere.
  const picks = [];
  const used = new Set();
  const guaranteed = teamSize >= 3 ? shuffle(rng, REAL_CLASSES) : [];
  for (const cls of guaranteed.slice(0, teamSize)) {
    const aff = shuffle(rng, CLASSES[cls].affinities.filter((a) => !used.has(a)))[0];
    used.add(aff);
    picks.push(slotFor(cls, aff, rng));
  }
  while (picks.length < teamSize) {
    const candidates = ALL_AFFINITIES.filter((x) => !used.has(x.aff));
    const pick = shuffle(rng, candidates)[0];
    used.add(pick.aff);
    picks.push(slotFor(pick.cls, pick.aff, rng));
  }
  return picks;
}

// Escalates a streak opponent's BEHAVIORAL complexity with depth -- more of its ability slots are
// actually filled in (so the AI has more real options to pick from each turn), never a stat/HP
// change. depth 1-2 is identical to the plain ladder's baseline (Slot 1/2 auto-only, matching the
// game's existing "no chosen abilities" ladder opponents); Slot 3 comes on at depth 3, Slot 4 at
// depth 6, Special at depth 9. Thresholds are an explicit placeholder curve (like every other
// difficulty/reward number in this codebase) -- easy to retune once the streak system gets a real
// balancing pass.
function abilityTierForDepth(depth) {
  if (depth < 3) return 0;
  if (depth < 6) return 1;
  if (depth < 9) return 2;
  return 3;
}

function generateStreakOpponent(ladderClass, teamSize, depth, difficultySeed = Date.now()) {
  const base = generateLadderTeam(ladderClass, teamSize, difficultySeed);
  // Tier 1 (team size 1) is basics-only for the whole tier, not just its first few depths -- a
  // streak run never "escalates out of" the format its tier is defined by.
  if (teamSize === 1) return base;
  const tier = abilityTierForDepth(depth);
  if (tier === 0) return base;
  // Seeded independently of `difficultySeed` alone (offset by depth) so loadout choice varies
  // leg to leg even when a caller deliberately reuses the same base seed across depths.
  const rng = mulberry32(difficultySeed + depth);
  const pick = (arr) => (arr.length ? arr[Math.floor(rng() * arr.length)].id : null);
  return base.map((slot) => {
    const opts = abilityOptions({ cls: slot.cls, aff: slot.aff });
    return {
      ...slot,
      slot3: tier >= 1 ? pick(opts.slot3choices) : null,
      slot4: tier >= 2 ? pick(opts.slot4choices) : null,
      special: tier >= 3 ? pick(opts.specialChoices) : null,
    };
  });
}

module.exports = { generateLadderTeam, generateCampaignTeam, generateStreakOpponent, REAL_CLASSES };
