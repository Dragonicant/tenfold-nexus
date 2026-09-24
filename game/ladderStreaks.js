// Pure logic for the PvE ladder streak/cooldown/policy system (see ladder-streak-system-spec.md)
// -- no DB, no Express, so it's unit-testable on its own. index.js owns everything stateful (the
// cooldown clock, the ladder_streaks row, crediting tokens); this module just answers "how much
// does depth N pay," "what does policy P do at depth N," and "what's unlocked."
//
// There is no stockpiled resource anywhere in this system -- every battle-starting action starts
// a fixed TICK_INTERVAL_MS cooldown before another can happen, full stop, regardless of how long
// the account was idle beforehand (see index.js's settleAccount and users.cooldown_ends_at in
// schema.sql). "Tick" here just names that fixed time unit, not a counted/banked currency.

// Bank/Push streak decisions (and the Ladder Policy automation that answers them) unlock once any
// fighter you own reaches this level. Before that a ladder win simply pays its reward and ends --
// exactly what the free default policy (auto_bank) would have done, minus the decision screen.
const BANK_PUSH_UNLOCK_LEVEL = 51;

// What each class ladder DROPS: the token of the class it hard-counters on the class triangle
// (Magic beats Melee, Melee beats Ranged, Ranged beats Magic) -- NOT its own class's token. So to
// earn Melee tokens you farm the Magic ladder, Ranged tokens from the Melee ladder, Magic tokens
// from the Ranged ladder.
const LADDER_DROPS = { Magic: "Melee", Melee: "Ranged", Ranged: "Magic" };

const TICK_INTERVAL_MS = 1 * 60 * 1000;
// The OFFLINE LIMIT: idle-repeat keeps auto-firing for at most this long after the player was last
// active (users.last_active_at); past it the repeat stops with a notice. Also the hard safety bound
// on settleAccount's catch-up loop (1560 steps), so a bug can never spin it forever.
const MAX_CATCHUP_MS = 26 * 60 * 60 * 1000;
const MAX_CATCHUP_STEPS = Math.floor(MAX_CATCHUP_MS / TICK_INTERVAL_MS); // 1560

// Reward curve for winning at a given streak depth -- superlinear early (makes the first couple
// of pushes clearly worth it), flattening at higher depth (never exponential), per the spec.
// depth 1 matches the old single-fight ladder's flat `tier` reward exactly, so this is a strict
// superset of the previous economy, not a separate scale. Explicit placeholder like every other
// reward curve in this codebase (`tier * 10` campaign coin, `tier` ladder tokens) -- needs a real
// balancing pass, not a considered number.
function streakReward(tier, depth) {
  const scaled = depth <= 3 ? depth * depth : 9 + Math.round(Math.pow(depth - 3, 0.6) * 4);
  return tier * scaled;
}

// Ordered, sequential unlock tiers -- mirrors Tactics' "spend coin to unlock more decision
// complexity" framing. tier 0 (auto_bank) is free and always unlocked. Coin costs are explicit
// placeholders (see DESIGN.md's open "real coin/token numbers" problem), priced arbitrarily higher
// for the more powerful automation, not against any real balance pass.
const POLICIES = [
  { id: "auto_bank", tier: 0, unlockCost: 0 },
  { id: "push_to_fixed_depth", tier: 1, unlockCost: 200 },
  { id: "push_until_loss", tier: 2, unlockCost: 500 },
];

function isPolicyUnlocked(unlockedTier, policyId) {
  const p = POLICIES.find((p) => p.id === policyId);
  return !!p && unlockedTier >= p.tier;
}

// What the account's currently-configured policy does with a just-won streak at `currentDepth` --
// used both for the live decision screen's preview and for settleAccount's actual auto-resolve.
// No "unset" case: auto_bank is the default for every account, so falling through to it on an
// unrecognized/null policy value is the correct behavior, not a missing-case bug.
function decidePolicyAction(user, currentDepth) {
  switch (user.ladder_policy) {
    case "push_until_loss":
      return "push";
    case "push_to_fixed_depth":
      return currentDepth < (user.ladder_policy_depth || 1) ? "push" : "bank";
    default:
      return "bank";
  }
}

module.exports = { LADDER_DROPS, BANK_PUSH_UNLOCK_LEVEL, TICK_INTERVAL_MS, MAX_CATCHUP_MS, MAX_CATCHUP_STEPS, streakReward, POLICIES, isPolicyUnlocked, decidePolicyAction };
