// Request-shape rules shared by the real server (index.js) and the single-player build
// (docs/js/localApi.js), so both reject the same malformed input. These guard against a player
// hand-crafting requests from the browser console -- the UI itself never sends anything these
// would reject.

// A fielded character's slot is a whole-number team position, or null for the bench. Anything
// else (0.5, "0", an HTML string...) used to get stored as-is: fractions and text dodged the
// "one character per slot" check, and a string slot was later printed unescaped by admin.html.
function isValidSlotPosition(v) {
  return v === null || Number.isInteger(v);
}

// POST /characters accepts an optional initial Slot 3/4/Special -- the same per-class choice lists
// POST /characters/:id/loadout already enforces. `opts` is harness.js's abilityOptions() result.
// Returns an error message, or null when every given choice is legal.
function creationLoadoutError(opts, { slot3, slot4, special }) {
  if (slot3 != null && !opts.slot3choices.some((a) => a.id === slot3)) return `Invalid Slot 3 choice: ${slot3}`;
  if (slot4 != null && !opts.slot4choices.some((a) => a.id === slot4)) return `Invalid Slot 4 choice: ${slot4}`;
  if (special != null && !opts.specialChoices.some((a) => a.id === special)) return `Invalid Special choice: ${special}`;
  return null;
}

// Tutorial keys are short ids like "tactics_unlock"; the caps just stop the seen-list from being
// used as unlimited free storage (one request could otherwise append ~100KB, forever).
const TUTORIAL_KEY_MAX_LENGTH = 64;
const MAX_TUTORIALS_SEEN = 200;
function tutorialKeyError(key, seen) {
  if (!key || typeof key !== "string") return "key is required";
  if (key.length > TUTORIAL_KEY_MAX_LENGTH) return `key must be ${TUTORIAL_KEY_MAX_LENGTH} characters or fewer`;
  if (!seen.includes(key) && seen.length >= MAX_TUTORIALS_SEEN) return "Too many tutorial keys recorded";
  return null;
}

module.exports = { isValidSlotPosition, creationLoadoutError, TUTORIAL_KEY_MAX_LENGTH, MAX_TUTORIALS_SEEN, tutorialKeyError };
