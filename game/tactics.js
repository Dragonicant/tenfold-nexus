// Pure logic for the Tactics system (see tactics-system-spec.md) -- no DB, no Express, so it's
// unit-testable on its own, same split as game/ladderStreaks.js. index.js owns persistence
// (characters.tactics_json for a character's own rule list, users.tactics_unlocks_json for which
// conditions/actions/slots an account has purchased); battleEngine.js owns calling
// chooseTacticsAction once per turn for any fighter carrying a `tacticsRules` field. This module
// just answers "is X unlocked," "is this rule list legal to save," and "given a character's rules
// and the current battle state, what action fires."
//
// Tactics unlocks at level 11, the same level Slot 2 (Signature) becomes available (see
// battleEngine.js's computeFighterMoves) -- that gate lives there, not here, since it's about
// battle-slot availability in general, not specifically about Tactics rule authoring.
const { abilityOptions } = require("./harness.js");

// Coin-unlockable condition types. Costs are explicit placeholders (like every other coin/reward
// number in this codebase -- see ladderStreaks.js's own comment) -- needs a real balancing pass,
// not a considered number. `needsValue` documents what a rule using this condition must supply in
// its `value` field, purely for the API/UI to validate against -- evaluateCondition below is the
// actual authority on what each type checks at battle time.
const CONDITIONS = [
  { id: "self_hp_below", cost: 150, needsValue: "percent" },
  { id: "enemy_hp_below", cost: 150, needsValue: "percent" },
  // No `value` -- this condition is self-referential: it checks whether enough Mana remains for
  // THIS SAME RULE's own paired action (see the spec's "so the rule doesn't fire and then fail to
  // afford it"), not an arbitrary other action. chooseTacticsAction supplies the paired action's
  // real mana cost via ctx.pairedActionManaCost before evaluateCondition ever sees it.
  { id: "self_mana_available", cost: 100, needsValue: null },
  { id: "enemy_status_present", cost: 200, needsValue: "statusKey" },
  { id: "self_status_present", cost: 200, needsValue: "statusKey" },
  { id: "enemy_affinity_is", cost: 250, needsValue: "affinity" },
];

// Status keys a condition can reference -- must stay in sync with battleEngine.js's STATUS_FLAGS
// (the player-visible subset of fighter status booleans). Duplicated rather than imported to keep
// this module standalone (no dependency on battleEngine.js, which itself will depend on this
// module -- see chooseTacticsAction below), the same "no DB, no Express" independence
// ladderStreaks.js already keeps.
const STATUS_KEYS = ["frozen", "stunnedActive", "chilled", "slowActive", "hamstrungActive", "grappleActive", "toxinActive"];

// The 10 real affinities, for validating an "enemy_affinity_is" condition's hardcoded value --
// duplicated from harness.js's CLASSES for the same standalone-module reason as STATUS_KEYS above.
const AFFINITIES = ["Water", "Fire", "Nature", "Slash", "Stab", "Smash", "Bow", "LightCrossbow", "HeavyCrossbow", "Wark"];

// Coin-unlockable action types a rule can fire. Slot 1 is deliberately NOT here -- it's always
// free and is what the hardcoded fallback already does, so there's nothing to unlock about it; a
// rule that wants to react to something can only be worth authoring once it can do something
// other than what happens by default anyway.
const ACTIONS = [
  { id: "slot2", cost: 150 },
  { id: "slot3", cost: 150 },
  { id: "slot4", cost: 200 },
  { id: "special", cost: 300 },
  // needsValue "targetSlot": a fixed teammate roster slot_position (0-4), chosen at rule-build
  // time -- never a computed "best counter" target, per the spec's explicit non-goal.
  { id: "switch", cost: 250, needsValue: "targetSlot" },
];

// Additional rule slots beyond the always-free first one (see DEFAULT_UNLOCKS below). Sequential,
// same "buy tier N+1 only after tier N" shape as ladderStreaks.js's POLICIES. Capped at 5 total
// (1 free + 4 purchasable) -- an explicit placeholder bound matching the game's max team size, not
// a balanced number.
const ADDITIONAL_RULE_SLOTS = [
  { slot: 2, cost: 200 },
  { slot: 3, cost: 400 },
  { slot: 4, cost: 700 },
  { slot: 5, cost: 1100 },
];

// Replaces the hardcoded "always Slot 1" fallback with a player-chosen default action (any
// currently-unlocked action, per the spec) -- one-time unlock, not a sequential tier.
const FALLBACK_UNLOCK_COST = 300;

// Default unlock state for an account that's never bought anything -- 1 free rule slot (see the
// spec's "Default / free state"), no conditions/actions, hardcoded fallback. With zero conditions
// AND zero actions unlocked, that free slot can't actually hold a meaningful rule yet -- it only
// becomes useful once the player buys at least one of each, which is the intended early hook.
const DEFAULT_UNLOCKS = { conditions: [], actions: [], ruleSlots: 1, fallbackConfigurable: false };
const DEFAULT_TACTICS = { rules: [], fallback: { type: "slot1" } };

function parseUnlocks(json) {
  if (!json) return { ...DEFAULT_UNLOCKS };
  try {
    const parsed = JSON.parse(json);
    return {
      conditions: Array.isArray(parsed.conditions) ? parsed.conditions : [],
      actions: Array.isArray(parsed.actions) ? parsed.actions : [],
      ruleSlots: Number.isInteger(parsed.ruleSlots) ? parsed.ruleSlots : 1,
      fallbackConfigurable: !!parsed.fallbackConfigurable,
    };
  } catch {
    return { ...DEFAULT_UNLOCKS };
  }
}
function parseTactics(json) {
  if (!json) return { ...DEFAULT_TACTICS };
  try {
    const parsed = JSON.parse(json);
    return { rules: Array.isArray(parsed.rules) ? parsed.rules : [], fallback: parsed.fallback || { type: "slot1" } };
  } catch {
    return { ...DEFAULT_TACTICS };
  }
}

function isConditionUnlocked(unlocks, id) { return unlocks.conditions.includes(id); }
function isActionUnlocked(unlocks, id) { return unlocks.actions.includes(id); }

// Validates a full {rules, fallback} config against what the account has actually purchased --
// the single gate the PUT /characters/:id/tactics endpoint runs before persisting, so a saved
// config can never reference something unlocked, then un-bought (impossible today, but this is
// the one place that invariant would be enforced if refunds/downgrades ever existed) or never
// bought at all. Returns an error string, or null if the config is legal.
function validateRuleList(rules, fallback, unlocks) {
  if (!Array.isArray(rules)) return "rules must be an array";
  if (rules.length > unlocks.ruleSlots) return `Only ${unlocks.ruleSlots} rule slot(s) unlocked -- this config has ${rules.length}`;
  for (const rule of rules) {
    if (!rule || typeof rule !== "object" || !rule.condition || !rule.action) return "Each rule needs a condition and an action";
    const condDef = CONDITIONS.find((c) => c.id === rule.condition.type);
    if (!condDef) return `Unknown condition type: ${rule.condition.type}`;
    if (!isConditionUnlocked(unlocks, condDef.id)) return `Condition '${condDef.id}' isn't unlocked yet`;
    if (condDef.needsValue === "percent" && !(Number.isInteger(rule.condition.value) && rule.condition.value >= 1 && rule.condition.value <= 99)) {
      return `Condition '${condDef.id}' needs an integer percent value (1-99)`;
    }
    if (condDef.needsValue === "statusKey" && !STATUS_KEYS.includes(rule.condition.value)) {
      return `Condition '${condDef.id}' needs a valid status key (one of: ${STATUS_KEYS.join(", ")})`;
    }
    if (condDef.needsValue === "affinity" && !AFFINITIES.includes(rule.condition.value)) {
      return `Condition '${condDef.id}' needs a valid affinity (one of: ${AFFINITIES.join(", ")})`;
    }
    const actionErr = validateActionRef(rule.action, unlocks);
    if (actionErr) return actionErr;
  }
  if (fallback && fallback.type !== "slot1") {
    if (!unlocks.fallbackConfigurable) return "The fallback isn't configurable yet -- unlock it first";
    const actionErr = validateActionRef(fallback, unlocks);
    if (actionErr) return actionErr;
  }
  return null;
}
function validateActionRef(actionRef, unlocks) {
  if (actionRef.type === "slot1") return null; // always legal, never purchasable, never locked
  const actionDef = ACTIONS.find((a) => a.id === actionRef.type);
  if (!actionDef) return `Unknown action type: ${actionRef.type}`;
  if (!isActionUnlocked(unlocks, actionDef.id)) return `Action '${actionDef.id}' isn't unlocked yet`;
  if (actionDef.needsValue === "targetSlot" && !(Number.isInteger(actionRef.targetSlot) && actionRef.targetSlot >= 0 && actionRef.targetSlot <= 4)) {
    return "Switch needs a targetSlot (0-4)";
  }
  return null;
}

// Does one rule's { type, value? } condition currently hold? `ctx` is { self, enemy,
// pairedActionManaCost } -- self/enemy are the real in-battle fighter objects from harness.js's
// makeFighter (hp/maxHp/mana/maxMana numbers, aff string, each STATUS_KEYS entry a plain boolean
// on the fighter). HP conditions are strictly "below" the percent. An unrecognized type fails
// closed (false) -- never fire a rule the engine doesn't understand.
function evaluateCondition(condition, ctx) {
  const { self, enemy, pairedActionManaCost } = ctx;
  switch (condition.type) {
    case "self_hp_below": return (self.hp / self.maxHp) * 100 < condition.value;
    case "enemy_hp_below": return (enemy.hp / enemy.maxHp) * 100 < condition.value;
    case "self_mana_available": return self.mana >= pairedActionManaCost;
    case "enemy_status_present": return !!enemy[condition.value];
    case "self_status_present": return !!self[condition.value];
    case "enemy_affinity_is": return enemy.aff === condition.value;
    default: return false;
  }
}

// Turns one rule's { type, targetSlot? } action reference into the real candidate the engine can
// act on, or null if that action isn't currently legal/available (Special already used, Slot 3/4
// not equipped, switch target dead/out of the current battle's team size, etc.) -- a null here
// means "skip this rule, try the next one," never a crash.
//
// moves/special/switches are already-computed against THIS turn's real state (computeFighterMoves/
// computeFighterSpecial/computeSwitchTargets in battleEngine.js), but Slot 2/3/4 aren't picked out
// positionally from `moves` (that array silently drops missing slots via .filter(Boolean), so a
// character with no Slot 4 equipped would shift Special into Slot 4's position) -- instead this
// re-derives the real ability options the same way computeFighterMoves itself does, and matches
// each action type by its actual id.
function resolveActionRef(actionRef, fighter, special, switches) {
  if (!actionRef) return null;
  if (actionRef.type === "switch") {
    const target = switches.find((s) => s.targetIndex === actionRef.targetSlot);
    return target && !target.dead ? target : null;
  }
  if (actionRef.type === "special") return special || null;
  if (actionRef.type === "slot1") {
    const opts = abilityOptions({ cls: fighter.cls, aff: fighter.aff });
    return { ...opts.slot1, manaCost: opts.slot1.manaCost || 0 };
  }
  if (fighter.basicsOnly) return null; // Slot 2/3/4 don't exist at all in a basics-only fight
  const opts = abilityOptions({ cls: fighter.cls, aff: fighter.aff });
  if (actionRef.type === "slot2") {
    if (fighter.isPlayerCharacter && fighter.level < 11) return null; // same level-11 gate as battle itself
    return opts.slot2 || null;
  }
  if (actionRef.type === "slot3") return opts.slot3choices.find((a) => a.id === fighter.slot3Id) || null;
  if (actionRef.type === "slot4") return opts.slot4choices.find((a) => a.id === fighter.slot4Id) || null;
  return null;
}

// The per-turn decision for any fighter carrying a `tacticsRules` field (see battleEngine.js's
// chooseAction) -- walks the rule list top to bottom, firing the first one whose condition holds
// AND whose action is actually legal right now; falls through to the fallback (hardcoded Slot 1,
// or a configured default) if nothing fires. Returns a real candidate object (same shape
// computeFighterMoves/computeFighterSpecial/computeSwitchTargets already produce), never an id
// string, so the caller can resolve it exactly like any other chosen action.
function chooseTacticsAction(fighter, oppFighter, special, switches, tacticsConfig) {
  const { rules, fallback } = tacticsConfig;
  for (const rule of rules) {
    const candidate = resolveActionRef(rule.action, fighter, special, switches);
    if (!candidate) continue; // action not legal right now -- try the next rule, not the fallback
    const ctx = { self: fighter, enemy: oppFighter, pairedActionManaCost: candidate.manaCost || 0 };
    if (evaluateCondition(rule.condition, ctx)) return candidate;
  }
  const fallbackCandidate = resolveActionRef(fallback, fighter, special, switches);
  // Slot 1 is always legal (it's the one action with no unlock, no mana-affordability guard, and
  // no basicsOnly exclusion), so this null-coalesce only matters if a CONFIGURED fallback action
  // has gone illegal (e.g. Special already used) -- resolveActionRef("slot1", ...) is the one call
  // guaranteed to never return null.
  return fallbackCandidate || resolveActionRef({ type: "slot1" }, fighter, special, switches);
}

module.exports = {
  CONDITIONS, ACTIONS, ADDITIONAL_RULE_SLOTS, FALLBACK_UNLOCK_COST, STATUS_KEYS, AFFINITIES,
  DEFAULT_UNLOCKS, DEFAULT_TACTICS,
  parseUnlocks, parseTactics, isConditionUnlocked, isActionUnlocked, validateRuleList,
  evaluateCondition, chooseTacticsAction,
};
