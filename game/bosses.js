// Tier bosses: level 10 of every tier (campaign levels 10, 20, 30, ... 100). Pure data + a tiny
// generator -- see tier-boss-design.md for the design intent behind each.
//
// A boss is a normal battle setup (the same shape rosterGenerator.js and index.js's
// toPlayerFighterSetup produce) whose fighters may carry `tacticsRules` -- the SAME Tactics system
// players use, plus the designer-only extras in game/tactics.js ("ai" fallback, class-counter
// switching). A fighter with no `tacticsRules` is driven by the ordinary opponent AI.
//
// Kits follow the unlock schedule (game/tiers.js): a boss fought at level L only has the layers a
// player would have by then -- Signature always, Slot 3 from 21, Slot 4 from 31, Special from 41.
//
//   Tier 1 (level 10):  the starter counter -- handled in earlyGameTrack.js, not here.
//   Tier 2 (level 20):  Smash + Bow, 2v2 -- a two-affinity trap for a Nature "safe pick".
//   Tier 3 (level 30):  Ranged / Magic / Melee, 3v3 -- a switching core that reacts to matchups.
//   Tier 4 (level 40):  Stab sweeper + berserk Smash + Water healer + Wark, 4v4 -- Water covers
//                       both of Stab's counters (Fire, Slash).
//   Tier 5+ (50 on):    PLACEHOLDER -- generated full-kit 5v5, until each gets a real design.
const { abilityOptions } = require("./harness.js");
const { generateCampaignTeam, mulberry32 } = require("./rosterGenerator.js");
const { teamSizeForTier, MAX_TEAM_SIZE, campaignEnemyLevel } = require("./tiers.js");

const BOSS_LEVEL_IN_TIER = 10;
const bossLevel = (tier) => campaignEnemyLevel(tier, BOSS_LEVEL_IN_TIER);

// Boss fighters get a stable positive `charId` (tier * 100 + n) so Tactics switch rules can name a
// teammate exactly like a player's do (targetCharacterId).
const member = (tier, n, def) => ({ charId: tier * 100 + n, level: bossLevel(tier), basicsOnly: false, slot3: null, slot4: null, special: null, ...def });
const script = (rules) => ({ rules, fallback: { type: "ai" } });

const TIER_BOSSES = {
  2: () => [
    member(2, 1, { cls: "Melee", aff: "Smash", boots: "Power" }),
    member(2, 2, { cls: "Ranged", aff: "Bow", boots: "Fast" }),
  ],

  3: () => {
    // Always leave a countered matchup, and always step into a counter when the bench has one.
    const react = script([
      { condition: { type: "counter_on_bench" }, action: { type: "switch_to_counter" } },
      { condition: { type: "self_countered" }, action: { type: "switch_out" } },
    ]);
    return [
      member(3, 1, { cls: "Ranged", aff: "Bow", boots: "Fast", slot3: "pestilent_shot", tacticsRules: react }),
      member(3, 2, { cls: "Magic", aff: "Water", boots: "Tank", slot3: "self_heal", tacticsRules: react }),
      member(3, 3, { cls: "Melee", aff: "Slash", boots: "Power", slot3: "vampirism", tacticsRules: react }),
    ];
  },

  4: () => {
    const [sweeperId, waterId] = [4 * 100 + 1, 4 * 100 + 2];
    return [
      // The sweeper hands the field to Water the moment it meets either of its own counters.
      member(4, 1, {
        cls: "Melee", aff: "Stab", boots: "Fast", slot3: "basic_Smash", slot4: "haste",
        tacticsRules: script([
          { condition: { type: "enemy_affinity_is", value: "Fire" }, action: { type: "switch", targetCharacterId: waterId } },
          { condition: { type: "enemy_affinity_is", value: "Slash" }, action: { type: "switch", targetCharacterId: waterId } },
        ]),
      }),
      // Water is the wall: it heals allies, and Protects itself once it gets low (a defensive generic).
      member(4, 2, {
        cls: "Magic", aff: "Water", boots: "Tank", slot3: "heal_other", slot4: "protect",
        tacticsRules: script([{ condition: { type: "self_hp_below", value: 50 }, action: { type: "slot4" } }]),
      }),
      member(4, 3, { cls: "Melee", aff: "Smash", boots: "Power", slot3: "berserk", slot4: "purge" }),
      member(4, 4, { cls: "Wark", aff: "Wark", boots: "Tank", slot3: "toughen", slot4: "cleanse" }),
    ];
  },
};

// PLACEHOLDER for Tiers 5-10: a generated 5v5 with every kit layer filled in. Seeded by the tier, so a tier's boss is
// the same team every time -- the one the Campaign screen previews is the one you fight, and a retry meets it again
// (it used to be re-rolled on every call, so the preview and the fight disagreed).
// Each tier takes the first of a few seeded candidates that a random roster at the boss's level beats about as often as
// the designed Tier 2-4 bosses (30-60% of rosters win; the rest is roster choice). Without that, Tier 6's first candidate
// was beaten by only 1 roster in 10.
const PLACEHOLDER_CANDIDATE = { 5: 1, 6: 1, 7: 0, 8: 0, 9: 0, 10: 2 };
const PLACEHOLDER_SEED = (tier) => tier * 1000003 + 10 + 7 * (PLACEHOLDER_CANDIDATE[tier] || 0);
function placeholderBoss(tier) {
  const rng = mulberry32(PLACEHOLDER_SEED(tier) + 1);
  return generateCampaignTeam(MAX_TEAM_SIZE, PLACEHOLDER_SEED(tier)).map((slot, i) => {
    const opts = abilityOptions({ cls: slot.cls, aff: slot.aff });
    const pick = (arr) => (arr.length ? arr[Math.floor(rng() * arr.length)].id : null);
    return member(tier, i + 1, { ...slot, slot3: pick(opts.slot3choices), slot4: pick(opts.slot4choices), special: pick(opts.specialChoices) });
  });
}

// The enemy team for `tier`'s boss (tier >= 2). Its size always equals the player's team size.
function bossTeamFor(tier) {
  const team = TIER_BOSSES[tier] ? TIER_BOSSES[tier]() : placeholderBoss(tier);
  if (team.length !== teamSizeForTier(tier)) throw new Error(`Tier ${tier} boss has ${team.length} fighters, expected ${teamSizeForTier(tier)}`);
  return team;
}

module.exports = { bossTeamFor, bossLevel, TIER_BOSSES };
