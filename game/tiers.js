// Progression constants shared by both builds and by the battle/tactics modules (no DB, no Express).
//
// Tier n is the n-th block of ten campaign levels; level 10 of every tier is a boss. Team size
// follows the tier only up to five: Tiers 6-10 still field 5v5 (see teamSizeForTier).

const MAX_TIER = 10;
const MAX_TEAM_SIZE = 5;
// The campaign's last enemy level (Tier 10, level 10) -- and the highest a character can be raised.
const MAX_CHARACTER_LEVEL = 100;

const teamSizeForTier = (tier) => Math.min(tier, MAX_TEAM_SIZE);

// Where a campaign WIN moves you. Levels 1-9 step forward, 9 opens the level-10 boss, beating the boss
// opens the next tier -- except the last one: winning the Tier 10 boss leaves you on it (complete).
function advanceCampaign(tier, level) {
  if (level < 9) return { tier, level: level + 1 };
  if (level === 9) return { tier, level: 10 };
  if (tier >= MAX_TIER) return { tier, level: 10, complete: true };
  return { tier: tier + 1, level: 1 };
}

// Character level at which each kit layer opens up for a PLAYER's fighter (NPCs and bosses are
// defined with exactly the kit their level allows instead -- see game/bosses.js). Tactics itself
// also unlocks at 11 (game/tactics.js). Each threshold is "beat the previous tier's boss".
const KIT_UNLOCK_LEVELS = { slot2: 11, slot3: 21, slot4: 31, special: 41 };

// Is `slot` (slot2 | slot3 | slot4 | special) still locked for this fighter? Only real player
// characters (`isPlayerCharacter`) are ever gated -- generated opponents carry no meaningful level.
function kitLocked(fighter, slot) {
  return !!fighter.isPlayerCharacter && fighter.level < KIT_UNLOCK_LEVELS[slot];
}

module.exports = { MAX_TIER, MAX_TEAM_SIZE, MAX_CHARACTER_LEVEL, KIT_UNLOCK_LEVELS, teamSizeForTier, advanceCampaign, kitLocked };
