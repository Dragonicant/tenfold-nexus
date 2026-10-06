// Progression constants shared by the server and the battle/tactics modules (no DB, no Express).
//
// Tier n is the n-th block of ten campaign levels; level 10 of every tier is a boss. Team size
// follows the tier only up to five: every tier from 5 on fields 5v5 (see teamSizeForTier).
//
// The campaign never ends. Tiers 1-10 are ten levels each, ending on the Tier 10 boss at level 100 --
// the highest a character can be raised. After it there are no more tiers: the rest is the Ascension,
// one endless run of fights (Ascension 1, 2, 3, ...), each enemy one level higher than the last
// (101, 102, ...), no bosses, while fighters stay at 100. It's stored as tier ASCENSION_TIER with
// `level` counting the Ascension step, so everything that orders by (tier, level) still works.

const LAST_CURVE_TIER = 10; // the last real tier
const ASCENSION_TIER = LAST_CURVE_TIER + 1;
const MAX_TEAM_SIZE = 5;
const MAX_CHARACTER_LEVEL = 100;

// The largest team a tier fields (and the ENEMY team's size at that tier). A player may field fewer -- see
// MIN_TEAM_SIZE -- and then just fights outnumbered; a tier never blocks you for lack of fighters.
const teamSizeForTier = (tier) => Math.min(tier, MAX_TEAM_SIZE);
const MIN_TEAM_SIZE = 1;

// A duel's format is set by the LOWER of the two players' tiers -- so both can reasonably
// participate in their own progression instead of a high-tier account steamrolling a newer one
// with a bigger roster. teamSize follows from that tier the same way it does everywhere else.
const duelFormat = (tierA, tierB) => {
  const tier = Math.min(tierA, tierB);
  return { tier, teamSize: teamSizeForTier(tier) };
};

// How many campaign levels a player standing at (tier, level) has beaten, counting the levels before that position (the
// level they are ON isn't beaten yet): Tier 1 Level 1 = 0, Tier 5 Level 1 = 40, the Ascension's step N = 100 + N - 1.
// Used when an admin sets someone's position directly, so the lifetime counter (which caps fighter levels) stays consistent.
function campaignLevelsBeatenAt(tier, level) {
  return tier >= ASCENSION_TIER ? LAST_CURVE_TIER * 10 + (level - 1) : (tier - 1) * 10 + (level - 1);
}

// Where a campaign WIN moves you. Levels 1-9 step forward, 9 opens the level-10 boss, beating the boss
// opens the next tier -- and beating the Tier 10 boss opens the Ascension, where every win is one step.
function advanceCampaign(tier, level) {
  if (tier >= ASCENSION_TIER) return { tier: ASCENSION_TIER, level: level + 1 };
  if (level < 9) return { tier, level: level + 1 };
  if (level === 9) return { tier, level: 10 };
  return { tier: tier + 1, level: 1 };
}

// Level 10 of Tiers 1-10 is a boss; the Ascension has none.
function isCampaignBoss(tier, level) {
  return tier < ASCENSION_TIER && level === 10;
}

// Enemy level for a campaign fight, continuous, one per level: Tier 1 Level 1 = 1, the Tier 1 boss =
// 10, Tier 2 Level 1 = 11 ... the Tier 10 boss = 100, then Ascension 1 = 101, Ascension 2 = 102, ...
function campaignEnemyLevel(tier, level) {
  return (tier - 1) * 10 + level;
}
// Ladder opponents level with the tier too (depth doesn't change it): Tier 1 = level 1, then
// (tier - 1) * 10. index.html keeps its own copy for the ladder cards.
function ladderEnemyLevel(tier) {
  return tier === 1 ? 1 : (tier - 1) * 10;
}

// Recruiting a NEW fighter (a second character onward) costs coin, and only opens once the Tier 1
// boss (level 10) is beaten -- i.e. once you're on Tier 2. An account's very first character (the
// starter you pick when you sign up) is always free.
const NEW_FIGHTER_COST = 1000;
const NEW_FIGHTER_MIN_TIER = 2;
// null when this account may recruit now; otherwise { status, error } for the route to return.
function newFighterIllegality(user) {
  if (user.tier < NEW_FIGHTER_MIN_TIER) return { status: 403, error: "Recruiting a new fighter unlocks after you beat the Tier 1 boss (level 10)" };
  if (user.coin < NEW_FIGHTER_COST) return { status: 402, error: `Recruiting a new fighter costs ${NEW_FIGHTER_COST} coin` };
  return null;
}

// Character level at which each kit layer opens up for a PLAYER's fighter (NPCs and bosses are
// defined with exactly the kit their level allows instead -- see game/bosses.js). Tactics and
// Boots also unlock at 11 (see game/tactics.js and index.js's toPlayerFighterSetup). Each
// threshold's account-tier equivalent (KIT_TIER_UNLOCKS below) is always ALREADY satisfied by the
// time a character actually reaches it -- a fighter's level cap is capped by
// campaign_levels_beaten, so e.g. level 21 requires having beaten 20 campaign levels, which is
// exactly "beaten the Tier 2 boss," i.e. already Tier 3 -- so there's no need to check both; level
// alone is the real, sufficient gate for the PLAYER's own fighters.
const KIT_UNLOCK_LEVELS = { slot2: 11, slot3: 21, slot4: 31, special: 41 };

// Account TIER at which the AI starts using Slot 3/4/Special too (owner's call -- see
// rosterGenerator.js's slotFor, which scales generated opponents' kits on this schedule, and the
// matching tutorial-popup triggers in index.html: the announcement fires once the ACCOUNT reaches
// the tier, separately from any one fighter's own level-based unlock above). Purely a display/AI
// concern -- not used to gate the player's own kit, see KIT_UNLOCK_LEVELS above for that.
const KIT_TIER_UNLOCKS = { slot3: 3, slot4: 4, special: 5 };

// Is `slot` (slot2 | slot3 | slot4 | special) still locked for this fighter? Only real player
// characters (`isPlayerCharacter`) are ever gated -- generated opponents carry no meaningful level.
function kitLocked(fighter, slot) {
  return !!fighter.isPlayerCharacter && fighter.level < KIT_UNLOCK_LEVELS[slot];
}

// Tokens it costs to raise a fighter from `level` to `level + 1` (POST /characters/:id/levelup).
// A normal fighter pays `level` tokens of its own class. A Wark pays this many of EVERY token type
// (Magic, Melee and Ranged), so its per-type share is roughly a third of that, to keep its total
// spend in line with everyone else's.
// An exponential curve (tools/economy_report.md): each level costs ~7% more than the one before, so early levels are
// nearly free and the last brackets are a real grind. LEVEL_COST.a is calibrated so a daily player's team of five
// takes ~a month through levels 91-100 at Tier 10 income (~80 days from 1 to 100); change `a` to retune the pace,
// `growth` to change the shape. (It used to be `level` tokens -- a placeholder.)
const LEVEL_COST = { a: 14.2, growth: 1.07 };
function levelUpCost(cls, level) {
  const cost = Math.max(1, Math.round(LEVEL_COST.a * Math.pow(LEVEL_COST.growth, level)));
  // A Wark pays a third of that in EVERY token type, rounded up so its total never comes in under a normal fighter's.
  return cls === "Wark" ? Math.ceil(cost / 3) : cost;
}

module.exports = { campaignLevelsBeatenAt, LAST_CURVE_TIER, ASCENSION_TIER, MAX_TEAM_SIZE, MIN_TEAM_SIZE, MAX_CHARACTER_LEVEL, KIT_UNLOCK_LEVELS, KIT_TIER_UNLOCKS, NEW_FIGHTER_COST, NEW_FIGHTER_MIN_TIER, teamSizeForTier, duelFormat, advanceCampaign, isCampaignBoss, campaignEnemyLevel, ladderEnemyLevel, newFighterIllegality, kitLocked, levelUpCost, LEVEL_COST };
