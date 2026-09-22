// The hand-authored Tier 1 (levels 1-9) curriculum, replacing generateCampaignTeam's random
// opponent for a brand-new player's very first tier. See EARLY_GAME_TRACK_DESIGN_v2.md for the
// full matchup-matrix derivation this is built from -- every entry here traces back to that
// doc's per-starter track table, not invented independently.
//
// Each of the 9 real starters fights all 9 OTHER affinities exactly once across levels 1-9 (no
// repeats -- there are exactly 9 non-self opponents: the other 8 real affinities plus Wark).
// Ordering follows one consistent shape per starter:
//   1. The two F1/F2 matchups the doc calls guaranteed 100% wins, first.
//   2. Any other "safe alone" matchups (non-zero win rate without a teammate), 100%-certain
//      ones before a real risk fight -- a fight the doc's matrix shows as winnable but genuinely
//      losable (Water/Stab, Nature/Slash, Slash/Nature), used as a deliberate capstone right
//      before the player needs their first teammate.
//   3. Teammate 1 is granted, then the matchups ONLY it newly covers.
//   4. Teammate 2 is granted, then the matchups it covers (including any teammate 1 doesn't).
// A Magic starter's FIRST teammate has to be able to farm the token it levels with: Magic tokens drop from
// the Ranged ladder, which a Magic fighter can't beat but a Melee fighter (100%) or a Ranged one (~50%, a
// mirror) can. So Water and Nature get a Ranged first partner, and Fire gets its Melee one (Stab) early --
// all by level 4-5, before the enemy-level scaling makes the starter alone unwinnable.
// `teammateGrant` on an entry means "grant this teammate (auto-added to the roster, unslotted)
// before this level's fight" -- see /campaign/attempt in index.js for where that actually runs.
//
// Fire is the one asymmetric case: Stab alone covers all 4 of Fire's impossible matchups, making
// a second teammate strictly redundant for coverage. Granted anyway (Water, at level 8/HeavyCrossbow)
// purely so every starter's track shows the same "2 teammates by level 9" shape -- an explicit,
// deliberate choice, not an oversight.
const TRACK = {
  Water: [
    { opponent: "Fire" },
    { opponent: "Slash" },
    { opponent: "Smash" },
    { opponent: "Wark", teammateGrant: "Bow" },
    { opponent: "Stab" },
    { opponent: "Nature" },
    { opponent: "Bow", teammateGrant: "Slash" },
    { opponent: "HeavyCrossbow" },
    { opponent: "LightCrossbow" },
  ],
  Fire: [
    { opponent: "Nature" },
    { opponent: "Stab" },
    { opponent: "Slash" },
    { opponent: "Smash", teammateGrant: "Stab" },
    { opponent: "Wark" },
    { opponent: "Water" },
    { opponent: "Bow" },
    { opponent: "HeavyCrossbow", teammateGrant: "Water" },
    { opponent: "LightCrossbow" },
  ],
  Nature: [
    { opponent: "Water" },
    { opponent: "Smash" },
    { opponent: "Stab" },
    { opponent: "Slash" },
    { opponent: "Fire", teammateGrant: "HeavyCrossbow" },
    { opponent: "Wark" },
    { opponent: "Bow", teammateGrant: "Slash" },
    { opponent: "HeavyCrossbow" },
    { opponent: "LightCrossbow" },
  ],
  Slash: [
    { opponent: "Stab" },
    { opponent: "HeavyCrossbow" },
    { opponent: "Bow" },
    { opponent: "LightCrossbow" },
    { opponent: "Nature" },
    { opponent: "Fire", teammateGrant: "Water" },
    { opponent: "Smash" },
    { opponent: "Wark" },
    { opponent: "Water", teammateGrant: "Nature" },
  ],
  Stab: [
    { opponent: "Smash" },
    { opponent: "LightCrossbow" },
    { opponent: "Bow" },
    { opponent: "HeavyCrossbow" },
    { opponent: "Water" },
    { opponent: "Fire", teammateGrant: "Water" },
    { opponent: "Slash" },
    { opponent: "Wark" },
    { opponent: "Nature", teammateGrant: "Fire" },
  ],
  Smash: [
    { opponent: "Slash" },
    { opponent: "Bow" },
    { opponent: "HeavyCrossbow" },
    { opponent: "LightCrossbow" },
    { opponent: "Wark" },
    { opponent: "Fire", teammateGrant: "Water" },
    { opponent: "Stab" },
    { opponent: "Water", teammateGrant: "Bow" },
    { opponent: "Nature" },
  ],
  Bow: [
    { opponent: "HeavyCrossbow" },
    { opponent: "Nature" },
    { opponent: "Water" },
    { opponent: "Fire" },
    { opponent: "Slash", teammateGrant: "Water" },
    { opponent: "Stab" },
    { opponent: "Smash" },
    { opponent: "Wark" },
    { opponent: "LightCrossbow", teammateGrant: "Slash" },
  ],
  HeavyCrossbow: [
    { opponent: "LightCrossbow" },
    { opponent: "Water" },
    { opponent: "Fire" },
    { opponent: "Nature" },
    { opponent: "Wark" },
    { opponent: "Slash", teammateGrant: "Water" },
    { opponent: "Stab" },
    { opponent: "Smash" },
    { opponent: "Bow", teammateGrant: "Slash" },
  ],
  LightCrossbow: [
    { opponent: "Bow" },
    { opponent: "Fire" },
    { opponent: "Water" },
    { opponent: "Nature" },
    { opponent: "Wark" },
    { opponent: "Slash", teammateGrant: "Water" },
    { opponent: "Stab" },
    { opponent: "Smash" },
    { opponent: "HeavyCrossbow", teammateGrant: "Slash" },
  ],
  // Wark's own track -- "Wark has no chart-based favorites at all -- its matchups are purely
  // stat-driven, not type-chart driven" (EARLY_GAME_TRACK_DESIGN_v2.md), so unlike the 9 real
  // starters there's no F1/F2 pair, just 4 self-covered matchups (Nature, Slash, Stab, Bow, all
  // 100% alone) before three genuinely-needed teammates come in -- confirmed exhaustively against
  // the live engine that no 2-teammate combination covers Wark's 5 impossible matchups, it needs
  // all three: HeavyCrossbow (covers Water, Fire, LightCrossbow), Fire (covers Smash), and Slash
  // (covers HeavyCrossbow-the-opponent). Wark is only selectable as a starter with its usual token
  // toll waived for a brand-new account's very first character (see /characters in index.js).
  Wark: [
    { opponent: "Nature" },
    { opponent: "Slash" },
    { opponent: "Stab" },
    { opponent: "Bow" },
    { opponent: "Water", teammateGrant: "HeavyCrossbow" },
    { opponent: "Fire" },
    { opponent: "LightCrossbow" },
    { opponent: "Smash", teammateGrant: "Fire" },
    { opponent: "HeavyCrossbow", teammateGrant: "Slash" },
  ],
};

// The Level 10 boss for each starter: its CROSS-CLASS chart counter (the "weak against" affinity
// from a different class, not the same-class one) -- e.g. Water is weak to both Nature (in-class)
// and HeavyCrossbow (cross-class); the boss is HeavyCrossbow. By construction the boss is always
// one of the same 9 opponents already fought during levels 1-9 (there are only 9 possible
// opponents total), so it isn't a new matchup -- it's meant as the decisive final gate, not a
// twist, and the player can field any already-unlocked character against it, same as any other
// level. Wark has no chart relationship to derive a cross-class counter from (it sits outside the
// type chart entirely), so its boss is instead HeavyCrossbow -- the one impossible-alone matchup
// in Wark's own track that takes the longest to unlock coverage for (level 9, via the last of its
// three teammates), used here as the closest available stand-in for "hardest fight."
const TIER1_BOSS = {
  Water: "HeavyCrossbow",
  Fire: "LightCrossbow",
  Nature: "Bow",
  Slash: "Water",
  Stab: "Fire",
  Smash: "Nature",
  Bow: "Smash",
  HeavyCrossbow: "Slash",
  LightCrossbow: "Stab",
  Wark: "HeavyCrossbow",
};

function entryFor(starterAff, level) {
  const track = TRACK[starterAff];
  if (!track) throw new Error(`No early-game track for starter affinity: ${starterAff}`);
  if (level < 1 || level > 9) throw new Error(`Early-game track only covers levels 1-9, got: ${level}`);
  return track[level - 1];
}

function bossOpponentFor(starterAff) {
  const boss = TIER1_BOSS[starterAff];
  if (!boss) throw new Error(`No Tier 1 boss mapping for starter affinity: ${starterAff}`);
  return boss;
}

module.exports = { TRACK, TIER1_BOSS, entryFor, bossOpponentFor };
