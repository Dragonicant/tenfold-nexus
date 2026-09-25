// Pure logic for the COIN ladders (see coin-economy-spec.md) -- no DB, no Express, same split as
// ladderStreaks.js/tactics.js. index.js owns everything stateful (taking the
// tokens, paying the coin); this module answers "what does a coin run cost," "what does it pay,"
// and "who defends it."
//
// The loop: ticks -> token runs (the class ladders) -> tokens;  ticks + tokens -> coin runs -> coin.
// Three coin ladders, each defended by a ROLE team (Stall / Breaker / Speedster) and each eating one
// specific kind of token on entry. Tokens are spent on ENTRY (a loss still costs them), coin is paid
// only on a WIN, and every run also costs a tick (the shared cooldown ring) like any other fight.
const { abilityOptions, classOfAffinity, CLASSES } = require("./harness.js");
const { streakReward } = require("./ladderStreaks.js");
const { KIT_TIER_UNLOCKS } = require("./tiers.js");

// Loadouts (boots/abilities) don't exist at Tier 1 -- every Tier 1 fight is basics-only -- so
// role teams, which are defined partly by loadout, only start at Tier 2.
const COIN_LADDER_MIN_TIER = 2;

// Role -> the token its ladder consumes, the affinities that make up the role, and the loadout theme
// its fighters are built around (each pick is random WITHIN the theme; see buildRoleLoadout).
const COIN_LADDERS = {
  Stall: {
    token: "Melee",
    affinities: ["Nature", "LightCrossbow", "Slash"],
    boots: "Tank",
    slot3Prefer: ["self_heal", "heal_other", "vampirism", "toughen"], // sustain if the class has it
    slot3Damaging: false,
    slot4: ["protect", "cleanse"],
    special: ["invincible", "revival_chant"],
  },
  Breaker: {
    token: "Ranged",
    affinities: ["Fire", "Smash", "HeavyCrossbow"],
    boots: "Power",
    slot3Prefer: ["berserk"],
    slot3Damaging: true,
    slot4: ["purge", "toxin"],
    special: ["fierce", "insanity", "mystic"],
  },
  Speedster: {
    token: "Magic",
    affinities: ["Bow", "Water", "Stab"],
    boots: "Fast",
    slot3Prefer: [],
    slot3Damaging: true,
    slot4: ["haste", "slow"],
    special: ["insanity", "mystic"],
  },
};
const COIN_ROLES = Object.keys(COIN_LADDERS);

// P: coins paid per WIN, one tunable constant per ladder (all equal to start -- adjust from data).
// Scales with tier the same way campaign coin does (tier x this).
const COIN_PAYOUT_PER_TIER = { Stall: 10, Breaker: 10, Speedster: 10 };
function coinPayout(role, tier) {
  return COIN_PAYOUT_PER_TIER[role] * tier;
}

// N: tokens consumed per coin run. THE LOCKED RULE -- a coin run consumes exactly as many tokens as
// one token run produces -- so this READS the token run's yield (streakReward at depth 1, the payout
// of a single token-ladder win) instead of restating the number. Change the token run's yield and
// the coin run's cost follows automatically.
function tokenCost(tier) {
  return streakReward(tier, 1);
}

function shuffle(rng, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function pickOne(rng, arr) {
  return arr.length ? arr[Math.floor(rng() * arr.length)] : null;
}

// One fighter's role-themed loadout: boots fixed by the role; slot 3/4 and the Special picked at
// random from the role's theme, restricted to what this specific class/affinity actually offers --
// and only once the tier's AI kit schedule allows them (KIT_TIER_UNLOCKS: Slot 3 from Tier 3, Slot 4
// from Tier 4, Special from Tier 5), the same as every other opponent (rosterGenerator.js's slotFor).
function buildRoleLoadout(role, aff, rng, tier) {
  const def = COIN_LADDERS[role];
  const cls = classOfAffinity(aff);
  const opts = abilityOptions({ cls, aff });
  const availableIds = (choices, wanted) => choices.map((c) => c.id).filter((id) => wanted.includes(id));

  // Slot 3: a themed pick if the class offers one, else any damaging (or, for Stall, any) option.
  const themedSlot3 = availableIds(opts.slot3choices, def.slot3Prefer);
  let slot3 = pickOne(rng, themedSlot3);
  if (!slot3) {
    const pool = def.slot3Damaging ? opts.slot3choices.filter((c) => c.power) : opts.slot3choices;
    const chosen = pickOne(rng, pool.length ? pool : opts.slot3choices);
    slot3 = chosen ? chosen.id : null;
  }
  const slot4 = pickOne(rng, availableIds(opts.slot4choices, def.slot4));
  const special = pickOne(rng, availableIds(opts.specialChoices, def.special));
  return {
    cls, aff, boots: def.boots,
    slot3: tier >= KIT_TIER_UNLOCKS.slot3 ? slot3 : null,
    slot4: tier >= KIT_TIER_UNLOCKS.slot4 ? slot4 : null,
    special: tier >= KIT_TIER_UNLOCKS.special ? special : null,
    basicsOnly: false,
  };
}

// The role team defending a coin ladder at `tier` (team size == tier, like every ladder). Up to 3
// members are the role's own affinities (random, no repeats); at Tier 4-5 the remaining slots are
// filled from OUTSIDE the role, then every member gets the role's loadout theme. Members are
// randomized within the role each run -- combat is close to deterministic, so a fixed enemy team
// would get "solved" and winrate would collapse to ~0% or ~100% instead of staying a gradient.
function generateCoinLadderTeam(role, tier, rng = Math.random) {
  const def = COIN_LADDERS[role];
  if (!def) throw new Error(`Unknown coin ladder role: ${role}`);
  if (tier < COIN_LADDER_MIN_TIER) throw new Error(`Coin ladders start at Tier ${COIN_LADDER_MIN_TIER}, got: ${tier}`);
  if (tier > 5) throw new Error(`teamSize must be 2-5, got: ${tier}`);
  const inRole = shuffle(rng, def.affinities).slice(0, Math.min(tier, def.affinities.length));
  const outsidePool = Object.values(CLASSES).flatMap((c) => c.affinities).filter((aff) => !def.affinities.includes(aff));
  const fillers = shuffle(rng, outsidePool).slice(0, Math.max(0, tier - inRole.length));
  return [...inRole, ...fillers].map((aff) => buildRoleLoadout(role, aff, rng, tier));
}

module.exports = { COIN_LADDER_MIN_TIER, COIN_LADDERS, COIN_ROLES, COIN_PAYOUT_PER_TIER, coinPayout, tokenCost, generateCoinLadderTeam };
