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
const { CLASSES } = require("./harness.js");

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
function slotFor(cls, aff, rng) {
  return { cls, aff, boots: pickBoots(rng), slot3: null, slot4: null, special: null };
}

// Generates a legal, class-appropriate roster for a farming ladder (locked to one class) at a
// given team size (1-5, doubling as tier).
function generateLadderTeam(ladderClass, teamSize, difficultySeed = Date.now()) {
  if (!REAL_CLASSES.includes(ladderClass)) throw new Error(`Ladders are class-locked to Magic/Melee/Ranged, got: ${ladderClass}`);
  if (teamSize < 1 || teamSize > 5) throw new Error(`teamSize must be 1-5, got: ${teamSize}`);
  const rng = mulberry32(difficultySeed);
  const classAffs = CLASSES[ladderClass].affinities; // exactly 3

  if (teamSize <= 3) {
    return shuffle(rng, classAffs).slice(0, teamSize).map((aff) => slotFor(ladderClass, aff, rng));
  }
  // teamSize 4 or 5: all 3 core affinities, plus (teamSize - 3) picks from OUTSIDE this class.
  const core = classAffs.map((aff) => slotFor(ladderClass, aff, rng));
  const outsidePool = ALL_AFFINITIES.filter((x) => x.cls !== ladderClass);
  const outsidePicks = shuffle(rng, outsidePool).slice(0, teamSize - 3).map((x) => slotFor(x.cls, x.aff, rng));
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

module.exports = { generateLadderTeam, generateCampaignTeam, REAL_CLASSES };
