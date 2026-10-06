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
//
// generateLadderTeam/generateCampaignTeam/generateStreakOpponent all default that seed to
// Date.now() -- a genuinely fresh opponent every call is the point of farming/streaking (and of
// bosses.js's placeholderBoss, generateCampaignTeam's only remaining caller). Actual campaign
// LEVELS (1-9) no longer use generateCampaignTeam at all -- generateCampaignLevelTeam (below)
// deliberately never touches Date.now(): those are fixed forever, the same opponent for every
// player, keyed purely off (tier, level) -- see its own comment for why.
const { CLASSES, abilityOptions } = require("./harness.js");
const { ASCENSION_TIER } = require("./tiers.js");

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
//
// Kit completeness scales with team size, which doubles as tier (see top-of-file comment): Tier 3
// opponents start carrying a real Slot 3 pick, Tier 4 adds Slot 4, Tier 5 adds Special -- the same
// tiers the player's own Slot 3/4/Special now unlock at (see game/tiers.js), so the AI's kit grows
// alongside the player's rather than staying Slot 1/2-only forever. basicsOnly (Tier 1) overrides
// this to fully bare, same as it already does for boots.
function slotFor(cls, aff, rng, basicsOnly, teamSize = 0) {
  const opts = !basicsOnly && teamSize >= 3 ? abilityOptions({ cls, aff }) : null;
  const pick = (choices) => (opts && choices.length ? choices[Math.floor(rng() * choices.length)].id : null);
  return {
    cls, aff,
    boots: basicsOnly ? null : pickBoots(rng),
    slot3: teamSize >= 3 ? pick(opts.slot3choices) : null,
    slot4: teamSize >= 4 ? pick(opts.slot4choices) : null,
    special: teamSize >= 5 ? pick(opts.specialChoices) : null,
    basicsOnly,
  };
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
    return shuffle(rng, classAffs).slice(0, teamSize).map((aff) => slotFor(ladderClass, aff, rng, basicsOnly, teamSize));
  }
  // teamSize 4 or 5: all 3 core affinities, plus (teamSize - 3) picks from OUTSIDE this class.
  const core = classAffs.map((aff) => slotFor(ladderClass, aff, rng, basicsOnly, teamSize));
  const outsidePool = ALL_AFFINITIES.filter((x) => x.cls !== ladderClass);
  const outsidePicks = shuffle(rng, outsidePool).slice(0, teamSize - 3).map((x) => slotFor(x.cls, x.aff, rng, basicsOnly, teamSize));
  return [...core, ...outsidePicks];
}

// Generic procedural roster, genuinely random each call (Date.now()-seeded by default) -- kept
// around specifically for game/bosses.js's placeholderBoss (Tiers 5-10, which don't have a real
// hand-authored boss script yet), which explicitly wants a fresh roll, not a fixed one. The
// campaign LEVELS themselves (1-9) no longer use this -- see generateCampaignLevelTeam below.
function generateCampaignTeam(teamSize, difficultySeed = Date.now()) {
  if (teamSize < 1 || teamSize > 5) throw new Error(`teamSize must be 1-5, got: ${teamSize}`);
  const rng = mulberry32(difficultySeed);
  const picks = [];
  const used = new Set();
  const guaranteed = teamSize >= 3 ? shuffle(rng, REAL_CLASSES) : [];
  for (const cls of guaranteed.slice(0, teamSize)) {
    const aff = shuffle(rng, CLASSES[cls].affinities.filter((a) => !used.has(a)))[0];
    used.add(aff);
    picks.push(slotFor(cls, aff, rng, false, teamSize));
  }
  while (picks.length < teamSize) {
    const candidates = ALL_AFFINITIES.filter((x) => !used.has(x.aff));
    const pick = shuffle(rng, candidates)[0];
    used.add(pick.aff);
    picks.push(slotFor(pick.cls, pick.aff, rng, false, teamSize));
  }
  return picks;
}

// Deterministic, tier-wide opponent for MAIN CAMPAIGN levels 1-9 (not class-locked to a ladder;
// 10 is the hand-authored boss, see game/bosses.js -- not this function's job). Owner's call: the
// same (tier, level) always produces the exact same opponent, for every player, forever -- no
// Date.now() anywhere in this path, so there's nothing to "pre-generate and store" separately,
// this pure function already IS the fixed schedule. "Ensure some level of even distribution"
// instead of pure chance: the 9 real affinities are cycled through, once each, as one level's
// GUARANTEED first pick -- the same idea game/earlyGameTrack.js already uses for Tier 1 (every
// starter sees each of the other 9 affinities exactly once), just tier-wide here instead of
// per-starter. The cycle ORDER is itself seeded by `tier` alone (one cheap 9-item shuffle), kept
// separate from the per-level seed so a single level's request never needs all 9 levels' full
// rosters computed just to answer it.
const NINE_REAL_AFFINITIES = ALL_AFFINITIES.filter((a) => a.cls !== "Wark");
function generateCampaignLevelTeam(tier, level, teamSize) {
  const ascension = tier >= ASCENSION_TIER; // endless steps, no boss (see game/tiers.js)
  if (level < 1 || (!ascension && level > 9)) throw new Error(`Campaign level must be 1-9 (10 is the boss), got: ${level}`);
  if (teamSize < 1 || teamSize > 5) throw new Error(`teamSize must be 1-5, got: ${teamSize}`);
  // Each run of nine levels features all nine affinities once, in an order fixed by the tier (and, in
  // the Ascension, by which run of nine this is). Block 0 is exactly the order Tiers 1-10 always had.
  const block = Math.floor((level - 1) / 9);
  const cycle = shuffle(mulberry32(tier * 1000003 + block * 7919), NINE_REAL_AFFINITIES);
  const feature = cycle[(level - 1) % 9];
  const rng = mulberry32(tier * 1000003 + level);
  const used = new Set([feature.aff]);
  const picks = [slotFor(feature.cls, feature.aff, rng, false, teamSize)];
  // Same class-guarantee + outside-fill shape the old per-attempt generator used, just starting
  // from the featured pick instead of an unconstrained first one.
  const remainingClasses = teamSize >= 3 ? shuffle(rng, REAL_CLASSES.filter((c) => c !== feature.cls)) : [];
  for (const cls of remainingClasses.slice(0, teamSize - 1)) {
    const aff = shuffle(rng, CLASSES[cls].affinities.filter((a) => !used.has(a)))[0];
    used.add(aff);
    picks.push(slotFor(cls, aff, rng, false, teamSize));
  }
  while (picks.length < teamSize) {
    const candidates = ALL_AFFINITIES.filter((x) => !used.has(x.aff));
    const pick = shuffle(rng, candidates)[0];
    used.add(pick.aff);
    picks.push(slotFor(pick.cls, pick.aff, rng, false, teamSize));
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

module.exports = { generateLadderTeam, generateCampaignTeam, generateCampaignLevelTeam, generateStreakOpponent, REAL_CLASSES, mulberry32 };
