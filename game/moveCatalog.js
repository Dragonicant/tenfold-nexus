// Player-facing move data for the Guide's Move Compendium and the manual-battle move buttons,
// derived straight from harness.js's ability tables -- never a hand-typed copy of the numbers.
// Shared by the real server (GET /moves, manualBattle.js's legal actions) and the single-player
// build (docs/game/bundle.js), so both builds show identical stats.
//
// Descriptions are NOT here: player-facing wording lives in strings.js (STRINGS.moves), keyed by
// each move's `key` below, per the project's all-copy-in-strings.js rule.
const { CLASSES, BASICS, CLASS_ABILITIES, GENERIC_ABILITIES, SIGNATURES, SPECIALS, actionSpeedMod, classOfAffinity } = require("./harness.js");

// Stable per-move key. Ability ids are already unique across every pool except basics, whose
// in-battle id depends on who's using it ("basic_own" for your own affinity's, "basic_Fire" for
// another one in Slot 3) -- so basics are keyed by their affinity instead.
function moveKey(action) {
  return action.isBasic ? `basic_${action.aff}` : action.id;
}

const SIGNATURE_IDS = new Set(Object.values(SIGNATURES).map((s) => s.id));
const CLASS_ABILITY_CLS = {};
for (const [cls, list] of Object.entries(CLASS_ABILITIES)) for (const a of list) CLASS_ABILITY_CLS[a.id] = cls;
const GENERIC_IDS = new Set(GENERIC_ABILITIES.map((a) => a.id));
const SPECIAL_IDS = new Set(SPECIALS.map((a) => a.id));
const SIGNATURE_AFF = {};
for (const [aff, s] of Object.entries(SIGNATURES)) SIGNATURE_AFF[s.id] = aff;

// Which slot a move lives in -- drives grouping, the unlock level shown, and the card's accent.
function moveKind(action) {
  if (action.isBasic) return "basic";
  if (SIGNATURE_IDS.has(action.id)) return "signature";
  if (CLASS_ABILITY_CLS[action.id]) return "class";
  if (GENERIC_IDS.has(action.id)) return "generic";
  if (SPECIAL_IDS.has(action.id)) return "special";
  return "other";
}

// The display fields for one engine action (an abilityOptions() entry, or a live fighter's move).
// Power is 0 for moves that don't deal direct damage; speedMod is what the engine actually applies.
function moveInfo(action) {
  const kind = moveKind(action);
  const aff = action.isBasic ? action.aff : kind === "signature" ? SIGNATURE_AFF[action.id] : null;
  const cls = aff ? classOfAffinity(aff) : kind === "class" ? CLASS_ABILITY_CLS[action.id] : null;
  return {
    key: moveKey(action),
    kind,
    name: action.name,
    aff,
    cls,
    manaCost: action.manaCost ?? 0,
    power: action.power || 0,
    speedMod: actionSpeedMod(action),
    priority: !!action.priority,
    hpCost: action.hpCost || 0,
  };
}

// Every move in the game, in compendium order: basics and signatures by class then affinity,
// class abilities by class, then the shared generic and special pools.
function moveCatalog() {
  const affOrder = Object.values(CLASSES).flatMap((c) => c.affinities);
  const basics = affOrder.map((aff) => moveInfo({ ...BASICS[aff], id: `basic_${aff}`, isBasic: true, aff }));
  const signatures = affOrder.filter((aff) => SIGNATURES[aff]).map((aff) => moveInfo(SIGNATURES[aff]));
  const classMoves = Object.keys(CLASSES).flatMap((cls) => CLASS_ABILITIES[cls].map((a) => moveInfo(a)));
  return [...basics, ...signatures, ...classMoves, ...GENERIC_ABILITIES.map(moveInfo), ...SPECIALS.map(moveInfo)];
}

module.exports = { moveKey, moveKind, moveInfo, moveCatalog };
