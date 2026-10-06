
// ============================================================
// DATA — confirmed mechanics from the design doc, marked TBD
// where the doc leaves numbers undecided. TBD numbers are
// placeholders only, exposed in the Tunables panel.
// ============================================================

const CLASSES = {
  Magic: { defense: 93, maxMana: 200, affinities: ["Water", "Fire", "Nature"] }, // 90 before battle rules 5 (tools/balance_search.js). Above ~93.7 the
  // LightCrossbow starter's tutorial fight vs Water stops being a 3-hit knockout and becomes unwinnable (tests/tutorial_winnable_test.js).
  Melee: { defense: 110, maxMana: 50, affinities: ["Slash", "Stab", "Smash"] },
  Ranged: { defense: 100, maxMana: 100, affinities: ["Bow", "LightCrossbow", "HeavyCrossbow"] },
  // Defense 140, not the original 120 -- see EARLY_GAME_TRACK_DESIGN.md, paired with the Wark
  // Basic power buff below. Unbuffed, Wark had a genuine 0% basics-only win rate against all 9
  // other types (no affinity/class advantage in either direction, ever, plus the lowest basic
  // power in the game); this buff brings it to a mixed profile instead of dead on arrival.
  Wark: { defense: 140, maxMana: 50, affinities: ["Wark"] },
};

// Magic > Melee > Ranged > Magic, attacker-only 1.25x
const CLASS_BEATS = { Magic: "Melee", Melee: "Ranged", Ranged: "Magic" };

const AAffinityBeats = {
  Water: ["Fire", "Slash"],
  Fire: ["Nature", "Stab"],
  Nature: ["Water", "Smash"],
  Slash: ["Stab", "HeavyCrossbow"],
  Stab: ["Smash", "LightCrossbow"],
  Smash: ["Slash", "Bow"],
  Bow: ["HeavyCrossbow", "Nature"],
  LightCrossbow: ["Bow", "Fire"],
  HeavyCrossbow: ["LightCrossbow", "Water"],
};

const AFFINITY_LABEL = {
  Water: "Water", Fire: "Fire", Nature: "Nature",
  Slash: "Slash", Stab: "Stab", Smash: "Smash",
  Bow: "Bow", LightCrossbow: "Light Crossbow", HeavyCrossbow: "Heavy Crossbow",
  Wark: "Wark",
};

// Affinity IS the visual language of this app: each one gets a signature hue, grouped by
// class family (Magic = blue/red/green primaries, Melee = warm metal tones, Ranged = earthy
// craft tones, Wark = neutral iron). Used consistently for a fighter's card, HP tint, and
// action-button accents -- color carries real matchup information, not decoration.
const AFFINITY_COLOR = {
  Water: "#4CADE0", Fire: "#E8623A", Nature: "#6FAE4F",
  Slash: "#D9B23C", Stab: "#C97B3D", Smash: "#C13B3B",
  Bow: "#4F9E7A", LightCrossbow: "#6E82C9", HeavyCrossbow: "#9A6A3A",
  Wark: "#8B8F98",
};

// Player-facing class names -- internal `cls` keys (Magic/Melee/Ranged/Wark) never change,
// since every engine lookup keys off them; this is a display-only layer.
const CLASS_LABEL = { Magic: "Mage", Melee: "Fighter", Ranged: "Ranger", Wark: "Wark" };
// A fighter's display name -- collapses "Wark Wark" into a single "Wark" since Wark's one
// affinity and its class share a name; every other combo shows "Affinity Class" (e.g. "Fire Mage").
function fighterDisplayName(aff, cls) {
  return aff === "Wark" ? "Wark" : `${AFFINITY_LABEL[aff]} ${CLASS_LABEL[cls]}`;
}

// HP bar damage/heal trail colors. Checked by actual hue distance, not eyeballed:
// Smash IS red (0°) -> pink. Fire is close to red (13.8°) -> yellow instead.
// Heal green (~144°): Bow is close (152.7°, only 8.2° away) -> chartreuse instead.
const DAMAGE_COLOR_OVERRIDE = { Smash: "#FF6EC7", Fire: "#FFD23C" };
const HEAL_COLOR_OVERRIDE = { Bow: "#B5E23C" };
function damageColorFor(aff) { return DAMAGE_COLOR_OVERRIDE[aff] || "#FF5A52"; }
function healColorFor(aff) { return HEAL_COLOR_OVERRIDE[aff] || "#3ED17A"; }

const BOOTS = {
  Fast: { label: "Fast Boots", speed: 3, defenseMult: 0.9, powerMult: 1 },
  Power: { label: "Power Boots", speed: 0, defenseMult: 1, powerMult: 1.1 },
  Tank: { label: "Tank Boots", speed: -3, defenseMult: 1.1, powerMult: 1 },
};

const SELECTED_GLOW = { boxShadow: "0 0 0 1px #e0a458, 0 0 14px 2px rgba(224,164,88,0.5)" };
// Same idea as SELECTED_GLOW, but tinted to a specific affinity's color -- used wherever the
// selection itself IS an affinity choice (class/affinity pickers, active-fighter framing).
function glowFor(hex) { return { boxShadow: `0 0 0 1px ${hex}, 0 0 14px 2px ${hex}88` }; }

// Basic attacks — power/effects are CONFIRMED, mana costs are TBD placeholders
const BASICS = {
  // +1 Speed (0 -> 1) and a conditional power tag, not a flat power buff -- see
  // EARLY_GAME_TRACK_DESIGN_v2.md. A flat 110-120 power was explicitly rejected (120 exactly
  // matches Fire's basic, which would make Water strictly redundant with Fire); a flat Defense
  // buff was also rejected (Magic's low Defense is Water's own class-level tradeoff for the
  // largest Mana pool in the game). Speed was the only lever that didn't hit either wall.
  Water: { name: "Riptide", power: 100, manaCost: 10, manaCostTBD: false, speedMod: 1, tag: "power_if_first", tagValue: 0.20, note: "+1 Speed this turn. +20% Power (120 total) if Water user acts first. Fixed 10 Mana cost (unique exception to the 10%-of-max rule)." },
  Fire: { name: "Fireball", power: 120, manaCost: 20, manaCostTBD: false, speedMod: 0, tag: null, note: "10% of Magic max Mana (200)." },
  Nature: { name: "Sap", power: 80, manaCost: 20, manaCostTBD: false, speedMod: 0, tag: "lifesteal_pct", tagValue: 0.5, note: "Heals user for 50% of damage dealt. 10% of Magic max Mana (200)." },
  Stab: { name: "Thrust", power: 100, manaCost: 5, manaCostTBD: false, speedMod: 1, tag: null, note: "+1 Speed this turn. 10% of Melee max Mana (50)." },
  Slash: { name: "Retaliate", power: 100, manaCost: 5, manaCostTBD: false, speedMod: 0, tag: "power_if_second", tagValue: 0.20, note: "+20% Power if Slash user acts after the opponent. 10% of Melee max Mana (50)." },
  Smash: { name: "Crush", power: 120, manaCost: 5, manaCostTBD: false, speedMod: -3, tag: null, note: "-3 Speed this turn. 10% of Melee max Mana (50)." },
  Bow: { name: "Quick Shot", power: 100, manaCost: 10, manaCostTBD: false, speedMod: 2, tag: null, note: "+2 Speed this turn. 10% of Ranged max Mana (100)." },
  HeavyCrossbow: { name: "Heavy Shot", power: 130, manaCost: 10, manaCostTBD: false, speedMod: -2, tag: null, note: "-2 Speed this turn. 10% of Ranged max Mana (100)." },
  LightCrossbow: { name: "Pinning Shot", power: 100, manaCost: 10, manaCostTBD: false, speedMod: 0, tag: "reduce_opp_power_if_first", tagValue: 0.20, note: "If user acts first, opponent's Power is reduced 20% this turn. 10% of Ranged max Mana (100)." },
  // Power 88, not the original 70 -- see EARLY_GAME_TRACK_DESIGN_v2.md (paired with the Defense
  // buff on CLASSES.Wark above). 88 was the value found to cleanly self-cover exactly 4 opponents
  // (Nature, Slash, Stab, Bow), matching every other affinity's solo-opening shape.
  Wark: { name: "Bash", power: 88, manaCost: 5, manaCostTBD: false, speedMod: -3, tag: null, note: "Heavily tanky, low damage, slow. \"Wark\" (short for Bulwark) is a placeholder single value — this class sits outside the 9-affinity chart entirely (always neutral 1.0x affinity multiplier). Utility abilities not designed yet." },
};

// Class-specific pool (Slot 3 includes these + the other two basics of the class)
const CLASS_ABILITIES = {
  Magic: [
    { id: "self_heal", name: "Self Heal", manaCost: 50, healAmount: 250, tbd: false, effect: "self_heal", note: "Heals the user for 250." },
    { id: "heal_other", name: "Heal Other", manaCost: 100, healAmount: 500, tbd: false, effect: "heal_other_delayed", note: "Wish-style: heals whoever is on the field at the end of the user's next turn." },
  ],
  Melee: [
    { id: "berserk", name: "Berserk", manaCost: 30, powerBonusPct: 0.5, tbd: false, effect: "berserk", note: "+50% Power, additive with other Power bonuses. Lasts until switch-out — in this 1v1 mode that means for the rest of the fight." },
    { id: "vampirism", name: "Vampirism", manaCost: 30, tbd: false, effect: "vampirism", note: "User's NEXT attack heals for 100% of damage dealt." },
  ],
  Ranged: [
    { id: "pestilent_shot", name: "Pestilent Shot", manaCost: 30, power: 80, tbd: true, effect: "pestilent_shot", note: "Deals damage; target can't be healed this turn." },
    { id: "silencing_shot", name: "Silencing Shot", manaCost: 25, power: 70, threshold: 30, tbd: true, effect: "silencing_shot", note: "If user acts first: deals damage, and if the opponent's chosen action costs 30 Mana or more, it fails to go off." },
  ],
  Wark: [
    { id: "toughen", name: "Toughen", manaCost: 25, defBonusPct: 0.5, tbd: false, effect: "toughen", note: "+50% Defense. Lasts until switch-out — rest of the fight in this 1v1 mode." },
    { id: "grapple", name: "Grapple", manaCost: 25, powerPenaltyPct: 0.5, tbd: false, effect: "grapple", note: "-50% Power to BOTH combatants, volatile (until switch-out)." },
  ],
};

const GENERIC_ABILITIES = [
  { id: "protect", name: "Protect", manaCost: 25, tbd: false, effect: "protect", priority: true, note: "Resolves BEFORE the opponent's action this turn regardless of Speed (priority flag), so it always blocks in time. Fails if YOU used Protect last turn too." },
  { id: "cleanse", name: "Cleanse", manaCost: 15, tbd: false, effect: "cleanse", note: "Removes negative status conditions from the user." },
  { id: "haste", name: "Haste", manaCost: 25, tbd: false, effect: "haste", note: "+3 Speed. Volatile — lasts until switch-out." },
  { id: "slow", name: "Slow", manaCost: 25, tbd: false, effect: "slow", note: "-3 Speed to target. Volatile — persists until the target switches out." },
  { id: "purge", name: "Purge", manaCost: 15, tbd: false, effect: "purge", note: "Removes all POSITIVE status conditions from the enemy." },
  { id: "toxin", name: "Toxin", manaCost: 25, tbd: false, effect: "toxin", note: "Applies Toxin to the target -- non-volatile (persists through switching). Deals 100 true damage (unaffected by Defense) at the end of every turn until Cleansed." },
];

// Slot 2 — signature ability, one fixed option per affinity (not a choice like Slot 3/4).
const SIGNATURES = {
  Water: { id: "frostbind", name: "Frostbind", manaCost: 30, power: 90, effect: "frostbind", note: "Moderate damage. First hit applies Chill (volatile — clears on switch). If target is already Chilled, this hit instead applies Frozen (non-volatile, -3 Speed, persists through switching)." },
  Fire: { id: "ignite", name: "Ignite", manaCost: 40, power: 160, effect: "ignite", note: "160 Power total, dealt as a burn over 3 turns (~53/turn). Placeholder number per your own callout." },
  Nature: { id: "natures_callus", name: "Nature's Callus", manaCost: 40, power: 0, effect: "natures_callus", note: "-9 Speed (near-guaranteed last). Deals no damage — heals for (damage taken this turn + 125)." },
  Slash: { id: "riposte", name: "Riposte", manaCost: 30, power: 200, effect: "riposte", note: "-9 Speed. Only fires — dealing 200 Power back — if Slash was hit by a super-effective attack this turn. Otherwise whiffs entirely." },
  Stab: { id: "impale", name: "Impale", manaCost: 30, power: 110, effect: "impale", note: "-1 Speed self-penalty. Deals +40 flat bonus Power if Stab is STILL faster than the opponent despite the penalty." },
  Smash: { id: "stunning_blow", name: "Stunning Blow", manaCost: 30, power: 100, effect: "stunning_blow", note: "100 Power (below Smash's own 120 basic on purpose). Applies -3 Speed, non-volatile — persists even through switching, until cleansed." },
  Bow: { id: "snipe", name: "Snipe", manaCost: 25, power: 100, speedMod: 0, effect: "snipe", note: "+0 Speed mod (no inherent tempo). +40% Power if Bow acts first this turn." },
  LightCrossbow: { id: "hamstring", name: "Hamstring", manaCost: 25, power: 90, powerPenaltyPct: 0.25, effect: "hamstring", note: "Deals damage and applies -25% Power to the target, volatile — persists until the target switches out." },
  HeavyCrossbow: { id: "brace", name: "Brace", manaCost: 25, power: 0, effect: "brace", note: "No attack this turn — a defensive setup. If Heavy Crossbow survives the turn, its NEXT move deals +100% Power." },
  Wark: { id: "taunt", name: "Taunt", manaCost: 25, power: 140, effect: "taunt", note: "Deals 140 Power damage ONLY if the opponent switches out this turn; otherwise deals 0." },
};

// Specials — equipment-style shared pool, not affinity-locked. Each character picks ONE at
// creation and may use it once per battle.
const SPECIALS = [
  { id: "insanity", name: "Insanity", manaCost: 0, hpCost: 500, powerBonusPct: 0.5, speedBonus: 3, effect: "insanity", note: "Costs a flat 500 HP (50% of max). Fails and is still consumed if you can't afford it. Grants +50% Power, +3 Speed, both volatile." },
  { id: "invincible", name: "Invincible", manaCost: 40, defBonusPct: 0.5, effect: "invincible", priority: true, note: "Resolves BEFORE the opponent's action this turn regardless of Speed (priority flag). Protect this turn, plus +50% Defense, volatile (until switch-out)." },
  { id: "revival_chant", name: "Revival Chant", manaCost: 0, effect: "revival_chant", note: "+500 HP (capped at max), and refills Mana to full." },
  { id: "mystic", name: "Mystic", manaCost: 40, effect: "mystic", note: "Your NEXT move is free. If it deals damage: heals 50% of damage dealt, and multiplies its damage by 1.5x, delivered as a burn over 3 turns instead of immediately. Non-damaging moves just become free." },
  { id: "fierce", name: "Fierce", manaCost: 40, powerBonusPct: 1.0, effect: "fierce", note: "+100% Power, volatile. Stacks additively with Berserk (and Insanity)." },
];

// Simple heuristic policy for the ability-aware sweep — a starting point, not tuned AI.
// Magic: Self Heal when below 60% HP if it can afford it. Melee: Berserk once, as soon as
// affordable (it's permanent for the fight in this 1v1 mode). Ranged: Silencing Shot on turn 1
// if affordable, hoping to act first and lock out anything costing more than its threshold.
const SELF_HEAL_ABILITY = CLASS_ABILITIES.Magic.find((a) => a.id === "self_heal");
const BERSERK_ABILITY = CLASS_ABILITIES.Melee.find((a) => a.id === "berserk");
const SILENCING_SHOT_ABILITY = CLASS_ABILITIES.Ranged.find((a) => a.id === "silencing_shot");
function classAffinityMult(attClass, defClass) {
  return CLASS_BEATS[attClass] === defClass ? 1.25 : 1.0;
}
// The affinity chart's multipliers. `rules` is the battle-rules version (scenario.js CURRENT_RULES; Infinity = the
// latest): rules 5 softened them from 2x / 0.5x to 1.5x / 0.75x (tools/se_report.md), so levels and non-counter play
// matter more. Old battles replay under their own version.
const BASIC_POWER_BEFORE_RULES5 = { Smash: 140, Bow: 90 };
const AFFINITY_MULTS = { current: { favoured: 1.5, resisted: 0.75 }, beforeRules5: { favoured: 2.0, resisted: 0.5 } };
function affinityMult(attAff, defAff, rules = Infinity) {
  const m = rules >= 5 ? AFFINITY_MULTS.current : AFFINITY_MULTS.beforeRules5;
  if (AAffinityBeats[attAff]?.includes(defAff)) return m.favoured;
  if (AAffinityBeats[defAff]?.includes(attAff)) return m.resisted;
  return 1.0;
}
// Additive Power/Defense stacking — Berserk (+50%) + Fierce (+100%) + Insanity (+50%) all add
// into one pool rather than multiplying, per design. Debuffs (Hamstring, Grapple) subtract.
// Single source of truth for every buff/debuff magnitude: read directly from the real ability
// definitions below, rather than hardcoding numbers here that could silently drift out of sync
// with the data tables players (and other tooling) actually see.
const BERSERK_DEF = CLASS_ABILITIES.Melee.find((a) => a.id === "berserk");
const TOUGHEN_DEF = CLASS_ABILITIES.Wark.find((a) => a.id === "toughen");
const GRAPPLE_DEF = CLASS_ABILITIES.Wark.find((a) => a.id === "grapple");
const HAMSTRING_DEF = SIGNATURES.LightCrossbow;
const FIERCE_DEF = SPECIALS.find((a) => a.id === "fierce");
const INSANITY_DEF = SPECIALS.find((a) => a.id === "insanity");
const INVINCIBLE_DEF = SPECIALS.find((a) => a.id === "invincible");

function getPowerMult(f) {
  const bonus = (f.berserkActive ? BERSERK_DEF.powerBonusPct : 0) + (f.fierceActive ? FIERCE_DEF.powerBonusPct : 0) + (f.insanityActive ? INSANITY_DEF.powerBonusPct : 0);
  const penalty = (f.hamstrungActive ? HAMSTRING_DEF.powerPenaltyPct : 0) + (f.grappleActive ? GRAPPLE_DEF.powerPenaltyPct : 0);
  return Math.max(0.1, 1 + bonus - penalty);
}
function getDefMult(f) {
  const bonus = (f.toughenActive ? TOUGHEN_DEF.defBonusPct : 0) + (f.invincibleActive ? INVINCIBLE_DEF.defBonusPct : 0);
  return 1 + bonus;
}
function getStatusSpeedMod(f) {
  let s = 0;
  if (f.hasteActive) s += 3;
  if (f.slowActive) s -= 3;
  if (f.frozen) s -= 3;
  if (f.stunnedActive) s -= 3;
  if (f.insanityActive) s += INSANITY_DEF.speedBonus;
  return s;
}

// These have zero real dependency on component state -- pure functions of their own arguments
// plus the module-level data tables above -- so they live here rather than inside the
// component. That makes them directly reusable by the AI's scoring engine below (which needs
// the REAL damage formula for its estimates, not a duplicate) without needing closure access.
function manaCostOf(action) {
  return action.manaCost ?? 0;
}

function canAfford(fighter, action) {
  if (!action) return false;
  if (action.kind === "switch") return true;
  if (fighter.mysticArmed) return true; // Mystic makes the next move free
  return fighter.mana >= manaCostOf(action);
}

// The Speed change a move applies to its own user on the turn it's used. Basics carry it as data
// (speedMod); three signatures hardcode theirs by effect. Kept as its own function so the Move
// Compendium and the manual-battle buttons (game/moveCatalog.js) show exactly what the engine uses.
function actionSpeedMod(action) {
  if (!action) return 0;
  if (action.isBasic) return action.speedMod || 0;
  if (action.effect === "impale") return -1;
  if (action.effect === "natures_callus" || action.effect === "riposte") return -9;
  return 0;
}

function computeTurnSpeed(fighter, action) {
  let s = getStatusSpeedMod(fighter);
  if (fighter.boots) s += BOOTS[fighter.boots].speed;
  s += actionSpeedMod(action);
  return s;
}

function resolveAttack(attacker, defender, action, actsSecond, powerReduction, actsFirst, rules = Infinity) {
  const events = [];
  if (defender.protectedThisTurn) {
    events.push(`${action.name} is blocked by Protect!`);
    return { events, damage: 0, healed: 0 };
  }
  // powerNotes: every adjustment folded into `power`, in order, so the damage line can show where
  // the number came from instead of an unexplained total -- a Water basic's first-strike +20% used
  // to read exactly like Power Boots. Parsed back out by replayFormat.js's parseDamageLine.
  // Battle rules 5 retuned two basics (tools/balance_search.js); battles fought before it replay with the old Power.
  // (Magic's Defense change needs no such guard: a fighter's Defense is fixed when the battle starts and stored with it.)
  const basePower = action.isBasic && rules < 5 && BASIC_POWER_BEFORE_RULES5[action.aff] != null ? BASIC_POWER_BEFORE_RULES5[action.aff] : action.power;
  let power = basePower;
  const powerNotes = [];
  const noteMult = (label, m) => { if (m !== 1) powerNotes.push(`${label} x${Math.round(m * 100) / 100}`); };
  if (action.tag === "power_if_second" && actsSecond) { power *= 1 + action.tagValue; noteMult("Second strike", 1 + action.tagValue); }
  if (action.tag === "power_if_first" && actsFirst) { power *= 1 + action.tagValue; noteMult("First strike", 1 + action.tagValue); }
  if (action.effect === "snipe" && actsFirst) { power *= 1.4; noteMult("Snipe", 1.4); }
  if (action.effect === "impale" && actsFirst) { power += 40; powerNotes.push("Impale +40"); } // "still faster despite the self-penalty"
  if (powerReduction) { power *= 1 - powerReduction; noteMult("Reduced", 1 - powerReduction); }
  if (attacker.boots) { power *= BOOTS[attacker.boots].powerMult; noteMult(BOOTS[attacker.boots].label, BOOTS[attacker.boots].powerMult); }
  const statusPowerMult = getPowerMult(attacker);
  power *= statusPowerMult;
  noteMult("Status effects", statusPowerMult);
  if (attacker.braceArmed) { power *= 2.0; noteMult("Brace", 2); events.push("Brace payoff: +100% Power!"); }
  let mysticMult = 1;
  if (attacker.mysticArmed) { mysticMult = 1.5; }

  // Level advantage: a meta-progression stat (see /characters/:id/levelup in index.js), not
  // something set at battle creation like boots -- the higher-level fighter gets a flat
  // (levelA - levelB)% boost, one-sided (no penalty for the lower-level side), same shape as the
  // class triangle's own attacker-only bonus. Computed fresh per hit, since it depends on
  // whichever specific opponent is being fought this instant, not a fixed per-fighter value.
  // Power's share follows the SAAB/Class/Affinity/Mystic convention (a separate, explicitly
  // labeled multiplier) rather than being silently folded into the displayed Power number the
  // way boots' powerMult is; Defense's share follows Toughen/boots' convention instead (folded
  // into defMult, reflected only in the displayed Def(x) value) since defense-side adjustments
  // have never gotten their own labeled term here. Duels' "Fair fight" option (either side's
  // fairFight flag -- always set the same on both, but checking both makes the intent explicit)
  // zeroes this out for that fight only: each fighter's actual level (and everything ELSE it
  // already unlocked -- Boots, Slot 3/4, Special, Tactics) is untouched, only this one bonus is off.
  const levelDiff = (attacker.fairFight || defender.fairFight) ? 0 : (attacker.level || 1) - (defender.level || 1);
  const attackerLevelMult = levelDiff > 0 ? 1 + levelDiff / 100 : 1;
  const defenderLevelMult = levelDiff < 0 ? 1 + -levelDiff / 100 : 1;

  const isOwnAffinity = action.isBasic && action.aff === attacker.aff;
  const saab = isOwnAffinity ? 1.25 : 1.0;
  const cMult = classAffinityMult(attacker.cls, defender.cls);
  const aAff = action.isBasic ? action.aff : attacker.aff;
  const aMult = affinityMult(aAff, defender.aff, rules);
  const defMult = getDefMult(defender) * defenderLevelMult;

  const totalMult = saab * cMult * aMult * mysticMult * attackerLevelMult;
  let dmg = Math.round(2.0 * power * (100 / (defender.defense * defMult)) * totalMult);
  dmg = Math.max(1, dmg);
  // Deliberately NOT clamped to defender.hp here. That clamp used to exist purely to avoid a
  // cosmetically oversized "9000 dmg" log line on an overkill hit -- Math.max(0, hp - damage)
  // already handles the actual HP floor correctly without it. But this same `dmg` also feeds
  // burn-per-turn for Ignite/Mystic (delivered over 3 FUTURE turns, not applied now) and
  // lifesteal/vampirism/Mystic-heal (which should scale with the hit's true power). Clamping to
  // the target's CURRENT hp was silently gutting burn damage and healing against any target who
  // happened to be at low HP right now, even though the burn ticks apply well after this instant
  // -- e.g. a Mystic-armed hit that should deal 900 over the next 3 turns was being capped to
  // whatever the target's HP happened to be this turn, then divided by 3, near-zeroing a
  // supposedly devastating attack (and, on the AI side, this exact bug was misleading Mystic's
  // own scoring into thinking a huge hit was worthless immediately after arming it -- see the
  // ai_decision_audit.js findings).

  const powerText = `Power ${Math.round(power)}${powerNotes.length ? ` (base ${basePower}, ${powerNotes.join(", ")})` : ""}`;
  const parts = [powerText, `100/Def(${Math.round(defender.defense * defMult)})`];
  const multParts = [];
  if (saab !== 1) multParts.push(`SAAB x${saab}`);
  if (cMult !== 1) multParts.push(`Class x${cMult}`);
  if (aMult !== 1) multParts.push(`Affinity x${aMult}`);
  if (mysticMult !== 1) multParts.push(`Mystic x${mysticMult}`);
  if (attackerLevelMult !== 1) multParts.push(`Level x${Math.round(attackerLevelMult * 100) / 100}`);
  events.push(
    `${action.name}: ${parts.join(" x ")}${multParts.length ? " x " + multParts.join(" x ") : ""} = ${dmg} dmg`
  );

  let healed = 0;
  if (action.tag === "lifesteal_pct") healed = Math.max(healed, Math.round(dmg * action.tagValue));
  if (attacker.vampirismPending) { healed = Math.max(healed, dmg); events.push(`Vampirism consumed: heals ${dmg} HP (if this is the largest source).`); }
  if (attacker.mysticArmed) { healed = Math.max(healed, Math.round(dmg * 0.5)); events.push("Mystic: heals 50% of damage dealt (if this is the largest source)."); }
  if (action.effect === "pestilent_shot") events.push(`${defender.aff} target denied healing this turn.`);
  return { events, damage: dmg, healed, aMultUsed: aMult, mysticApplied: attacker.mysticArmed, isBasic: action.isBasic };
}

const AFFINITY_CLASS = {};
Object.entries(CLASSES).forEach(([cls, data]) => data.affinities.forEach((a) => (AFFINITY_CLASS[a] = cls)));
const ALL_AFFINITIES = Object.keys(AFFINITY_CLASS);

// basicsOnly (default false) restricts this fighter to Slot 1 (own basic) only -- no Signature,
// Slot 3/4, or Special -- used for the Tier 1 (levels 1-10) campaign track (see
// EARLY_GAME_TRACK_DESIGN.md), which is deliberately basics-only: computeFighterMoves/
// computeFighterSpecial in battleEngine.js are what actually enforce it, this just carries the
// flag onto the fighter object those functions read.
// fairFight (default false, Duels only -- see index.js's toPlayerFighterSetup): turns off resolveAttack's
// level-gap damage bonus for this fighter's fights. Deliberately NOT a level override -- the
// fighter's OWN level is untouched (still what kit slots/Tactics unlocked at setup time, still
// what's shown in state), only the per-hit levelDiff calculation ignores it. See resolveAttack.
function makeFighter(cls, aff, boots, slot3Id, slot4Id, specialId, basicsOnly = false, level = 1, fairFight = false) {
  const c = CLASSES[cls];
  // boots is optional -- falsy (null/undefined) means no boots at all (see
  // EARLY_GAME_TRACK_DESIGN_v2.md's "no boots exist yet" environmental rule for Tier 1). Every
  // other boots-dependent computation in this file already guards with `if (fighter.boots)`; this
  // one didn't, and would throw the moment a caller actually tried fielding a boot-less fighter.
  const b = BOOTS[boots];
  return {
    cls, aff, boots, slot3Id, slot4Id, specialId, basicsOnly, level, fairFight,
    maxHp: 1000, hp: 1000,
    maxMana: c.maxMana, mana: c.maxMana,
    baseDefense: c.defense,
    defense: Math.round(c.defense * (b ? b.defenseMult : 1)),
    // Per-source boolean flags — Power/Defense totals are computed additively from these on
    // demand (see getPowerMult/getDefMult) rather than stored as a running sum, so re-selecting
    // an already-active buff can never accidentally double-count it.
    berserkActive: false, fierceActive: false, insanityActive: false,
    toughenActive: false, invincibleActive: false,
    hamstrungActive: false, // -25% Power, inflicted by opponent's Hamstring
    grappleActive: false, // -50% Power, self-inflicted (and inflicted on opponent) by Grapple
    hasteActive: false,
    slowActive: false, // now volatile (until switch-out), not fixed-duration
    vampirismPending: false,
    healOtherTurnsLeft: -1,
    healOtherAmount: 0,
    protectedThisTurn: false,
    protectLastTurn: false,
    noHealThisTurn: false,
    chilled: false, // volatile — clears on switch-out (see scenario.js VOLATILE_STATUS_KEYS)
    frozen: false, // non-volatile — persists through switching too; -3 Speed
    stunnedActive: false, // Stunning Blow's -3 Speed, non-volatile — persists through switching too
    toxinActive: false, // 100 true damage at end of turn, non-volatile — persists through switching, only Cleanse removes it
    burnTurnsLeft: 0, burnPerTurn: 0, // Ignite / Mystic damage-over-time
    braceArmed: false, // HC's next move gets +100% Power if it survived the Brace turn
    mysticArmed: false, // Special: next move is free + enhanced
    specialUsed: false,
    revealed: false, // true once this fighter has been active at least once -- sticky, never re-hides on switch-out
    prevHp: 1000, // HP as of the start of the current turn -- drives the HP bar's damage/heal trail
    prevMana: c.maxMana, // same idea for Mana -- starts full since the fighter starts full
    log: [],
  };
}

function abilityOptions(fighter) {
  const basic = BASICS[fighter.aff];
  const otherBasics = CLASSES[fighter.cls].affinities
    .filter((a) => a !== fighter.aff)
    .map((a) => ({ ...BASICS[a], id: "basic_" + a, isBasic: true, aff: a }));
  const classAbilities = CLASS_ABILITIES[fighter.cls].map((a) => ({ ...a, isBasic: false }));
  const signature = SIGNATURES[fighter.aff];
  return {
    slot1: { ...basic, id: "basic_own", isBasic: true, aff: fighter.aff },
    slot2: signature ? { ...signature, isBasic: false } : null,
    slot3choices: [...otherBasics, ...classAbilities],
    slot4choices: GENERIC_ABILITIES,
    specialChoices: SPECIALS,
  };
}

// ============================================================
// TEAM GENERATOR + BASIC AI — for playtesting against a computer
// opponent instead of controlling both sides.
// ============================================================
function randomChoice(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
// Proper Fisher-Yates shuffle -- array.sort(() => Math.random() - 0.5) is a well-known trap:
// it does NOT produce a uniform random permutation (sort algorithms don't compare every pair
// equally often, so some orderings get systematically favored). This is the correct algorithm,
// and doubles as uniform sampling-without-replacement via shuffle(pool).slice(0, k).
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Builds one random, fully-equipped roster slot from the REAL data tables/pools -- never a
// hand-typed guess, so a randomized team is exactly as legal as a manually-built one. Boots and
// Slot 3/4/Special are chosen via weighted preference from the given playstyle (weights heavily
// favor the archetype's signature tools -- a light nudge wouldn't read as a coherent team, see
// PLAYSTYLES below).
function classOfAffinity(aff) {
  return Object.keys(CLASSES).find((c) => CLASSES[c].affinities.includes(aff));
}
function weightedChoice(options, weightMap, defaultWeight = 1) {
  const total = options.reduce((sum, o) => sum + (weightMap[o.id] ?? defaultWeight), 0);
  let r = Math.random() * total;
  for (const o of options) {
    r -= weightMap[o.id] ?? defaultWeight;
    if (r <= 0) return o;
  }
  return options[options.length - 1]; // floating-point safety net
}
function randomSetupSlotForAffWithPlaystyle(aff, playstyle) {
  const cls = classOfAffinity(aff);
  const opts = abilityOptions({ cls, aff });
  const slot3 = opts.slot3choices.length ? weightedChoice(opts.slot3choices, playstyle.slot3Weight).id : null;
  const slot4 = opts.slot4choices.length ? weightedChoice(opts.slot4choices, playstyle.slot4Weight).id : null;
  const special = weightedChoice(opts.specialChoices, playstyle.specialWeight).id;
  return { cls, aff, boots: playstyle.boots, slot3, slot4, special };
}

// A "balanced core" is a trio of affinities where no single other affinity beats more than one
// member -- computed from the real AAffinityBeats table, not a hardcoded list, so it can never
// drift out of sync with the chart. In this chart's regular structure (every affinity beats
// exactly 2, loses to exactly 2), a trio with zero shared vulnerability is mathematically
// identical to a trio that maximizes its own offensive spread -- verified directly (both
// conditions computed explicitly here, not assumed from that fact) rather than picked between
// "defensive" and "offensive" core as separate options, since they turn out to be the same 27
// trios. Every random team is built on one of these, not on unweighted chance.
function computeBalancedCores() {
  const affs = Object.keys(AAffinityBeats); // Wark has no entry -- excluded, it doesn't participate in the chart
  const cores = [];
  for (let i = 0; i < affs.length; i++) {
    for (let j = i + 1; j < affs.length; j++) {
      for (let k = j + 1; k < affs.length; k++) {
        const core = [affs[i], affs[j], affs[k]];
        let sharedVuln = false;
        for (const threat of affs) {
          const beatsCount = core.filter((m) => (AAffinityBeats[threat] || []).includes(m)).length;
          if (beatsCount >= 2) { sharedVuln = true; break; }
        }
        if (sharedVuln) continue;
        const covered = new Set();
        for (const threat of affs) {
          for (const m of core) if (!(AAffinityBeats[threat] || []).includes(m)) covered.add(threat);
        }
        if (covered.size === affs.length) cores.push(core);
      }
    }
  }
  return cores;
}

// Generalizes computeBalancedCores for when some team slots are already fixed (e.g. Stall's 2
// archetype anchors) rather than choosing all of them freely: brute-forces the best `count`
// ADDITIONAL affinities from whatever's left, maximizing how many of the 9 real threats the
// WHOLE team (locked + new) resists, with minimizing shared vulnerability as the tiebreaker.
// This is how a "defensive" team actually earns that label -- built to have an answer to as
// many threats as possible, not just flavored to look tanky.
function bestDefensiveCompletion(lockedAffs, count) {
  const affs = Object.keys(AAffinityBeats);
  const pool = [...affs, "Wark"].filter((a) => !lockedAffs.includes(a));

  function kCombinations(arr, k) {
    if (k === 0) return [[]];
    if (arr.length < k) return [];
    const [first, ...rest] = arr;
    const withFirst = kCombinations(rest, k - 1).map((c) => [first, ...c]);
    return [...withFirst, ...kCombinations(rest, k)];
  }
  function scoreFullTeam(fullAffs) {
    let sharedVuln = 0;
    const covered = new Set();
    for (const threat of affs) {
      const beatsCount = fullAffs.filter((m) => (AAffinityBeats[threat] || []).includes(m)).length;
      if (beatsCount >= 2) sharedVuln++;
      // Covered means at least one team member is NOT beaten by this threat -- not that NO
      // member is beaten. With 5 team members it's normal for a threat to hit one of them
      // while the team as a whole still has an answer; requiring zero members hit is a much
      // stricter (and wrong) bar that becomes nearly impossible to satisfy at this team size.
      for (const m of fullAffs) if (!(AAffinityBeats[threat] || []).includes(m)) { covered.add(threat); break; }
    }
    return { coverage: covered.size, sharedVuln };
  }

  const scored = kCombinations(pool, count).map((extra) => ({ extra, ...scoreFullTeam([...lockedAffs, ...extra]) }));
  scored.sort((a, b) => (b.coverage - a.coverage) || (a.sharedVuln - b.sharedVuln));
  const best = scored[0];
  const tiedBest = scored.filter((s) => s.coverage === best.coverage && s.sharedVuln === best.sharedVuln);
  return randomChoice(tiedBest).extra; // random among equally-good options, for variety across teams
}

// Four playstyles. Each pairs a natural affinity lean (for the 2 non-core slots) with its own
// boots and ability weighting. Tempo is deliberately built on Power boots, not Fast -- the whole
// point is winning the speed war by slowing the OPPONENT (Slow, Frostbind's Freeze, Stunning
// Blow) rather than paying for it with your own boots slot, so the Power-boots damage bonus
// isn't wasted the way it would be on a fighter who isn't reliably acting first anyway. Chip
// leans on Fire/HeavyCrossbow/LightCrossbow specifically because those three affinities' own
// signatures/class-abilities already point at attrition (Ignite's burn, Pestilent Shot's heal
// denial, Hamstring's power debuff) -- the archetype's identity is guaranteed, hard-to-prevent
// damage plus denying the opponent's recovery, not a burst race (Hyperoffense) or a speed-control
// game (Tempo). Power boots split the difference: enough survivability to let Toxin/Ignite
// actually tick through several turns without committing to Tank's full defensive posture, since
// the win condition is closing the game out once the damage-over-time has accumulated, not
// stalling indefinitely.
const PLAYSTYLES = {
  Stall: {
    leanAffinities: ["Nature", "Wark", "Water"],
    boots: "Tank",
    slot3Weight: { self_heal: 8, heal_other: 6, toughen: 8 },
    slot4Weight: { protect: 6, cleanse: 6, toxin: 7 },
    specialWeight: { invincible: 6, revival_chant: 6 },
  },
  Hyperoffense: {
    leanAffinities: ["Smash", "Fire", "HeavyCrossbow"],
    boots: "Fast",
    slot3Weight: { berserk: 8, vampirism: 5 },
    slot4Weight: { haste: 6 },
    specialWeight: { fierce: 8, insanity: 5, mystic: 4 },
  },
  Tempo: {
    leanAffinities: ["Bow", "Stab", "LightCrossbow", "Water", "Smash"],
    boots: "Power",
    slot3Weight: {},
    slot4Weight: { slow: 8 },
    specialWeight: {},
  },
  Chip: {
    leanAffinities: ["Fire", "HeavyCrossbow", "LightCrossbow"],
    boots: "Power",
    slot3Weight: { pestilent_shot: 8 },
    slot4Weight: { toxin: 8 },
    specialWeight: { mystic: 7 },
  },
};

// Picks a random playstyle and one of its balanced cores (3 of 5 slots), then fills the
// remaining 2: class-guarantee backfill first (hard constraint -- a core can legally be
// mono-class, e.g. Water/Fire/Nature), then leans toward the playstyle's affinities with
// whatever's left, falling back to fully random only when the lean pool is exhausted.
function randomTeam() {
  const playstyle = PLAYSTYLES[randomChoice(Object.keys(PLAYSTYLES))];
  const core = randomChoice(computeBalancedCores());

  const usedAffs = new Set(core);
  const classesPresent = new Set(core.map(classOfAffinity));
  const missingClasses = ["Magic", "Melee", "Ranged"].filter((c) => !classesPresent.has(c));

  const extraSlots = [];
  for (const cls of missingClasses) {
    const pick = randomChoice(CLASSES[cls].affinities.filter((a) => !usedAffs.has(a)));
    extraSlots.push(pick);
    usedAffs.add(pick);
  }
  const allAffsPool = Object.values(CLASSES).flatMap((c) => c.affinities);
  while (extraSlots.length < 2) {
    const leanPool = playstyle.leanAffinities.filter((a) => !usedAffs.has(a));
    const fallbackPool = allAffsPool.filter((a) => !usedAffs.has(a));
    const pick = leanPool.length > 0 && Math.random() < 0.8 ? randomChoice(leanPool) : randomChoice(fallbackPool);
    extraSlots.push(pick);
    usedAffs.add(pick);
  }

  return shuffle([...core, ...extraSlots]).map((aff) => randomSetupSlotForAffWithPlaystyle(aff, playstyle));
}

// ============================================================
// AI REASONING ENGINE
// The AI never sees anything a human player couldn't. It reasons from three kinds of
// information only: (1) what's deterministically knowable the instant an opponent's affinity
// is revealed -- Slot 1 and Slot 2 are fixed lookups, not choices, so they're free; (2) what it
// has directly observed the opponent actually use (Slot 3/4/Special, each locked in the moment
// it's seen); (3) what it can infer from turn-order outcomes -- boots are the only unknown
// term in the speed formula, so a Bayesian update over the three possible values narrows this
// down from real observations, never a guess pulled from hidden state.
// ============================================================

function initAiKnowledge() {
  return Array.from({ length: 5 }, () => ({
    bootsBelief: { Fast: 1 / 3, Power: 1 / 3, Tank: 1 / 3 },
    knownSlot3: false, knownSlot4: false, knownSpecial: false,
  }));
}

// Bayesian update of one fighter's boots belief from a single turn's observed order. `ownSpeed`
// is the AI's own (fully known) speed that turn. `oppKnownSpeed` is the opponent's speed MINUS
// boots (their action's speedMod + their visible status modifiers -- everything else is either
// a deterministic lookup or already rendered on screen). `oppWentFirst` is the observed outcome.
// Skip this entirely on turns priority (Protect/Invincible) decided the order -- that outcome
// says nothing about speed. Returns a new belief object; never mutates.
function updateBootsBelief(belief, ownSpeed, oppKnownSpeed, oppWentFirst) {
  const likelihood = {};
  for (const b of Object.keys(BOOTS)) {
    const candidateSpeed = BOOTS[b].speed + oppKnownSpeed;
    if (candidateSpeed > ownSpeed) likelihood[b] = oppWentFirst ? 1 : 0;
    else if (candidateSpeed < ownSpeed) likelihood[b] = oppWentFirst ? 0 : 1;
    else likelihood[b] = 0.5; // a real tie only produces this exact observation half the time
  }
  const updated = {};
  let total = 0;
  for (const b of Object.keys(BOOTS)) { updated[b] = belief[b] * likelihood[b]; total += updated[b]; }
  if (total <= 0) return belief; // degenerate -- shouldn't happen if belief was coherent; keep prior rather than divide by zero
  for (const b of Object.keys(BOOTS)) updated[b] /= total;
  return updated;
}

// Marks a Slot 3/4/Special as known the instant it's actually observed in use.
function updateAbilityKnowledge(knowledge, oppFighter, actionIdUsed) {
  return {
    ...knowledge,
    knownSlot3: knowledge.knownSlot3 || actionIdUsed === oppFighter.slot3Id,
    knownSlot4: knowledge.knownSlot4 || actionIdUsed === oppFighter.slot4Id,
    knownSpecial: knowledge.knownSpecial || actionIdUsed === oppFighter.specialId,
  };
}

// Flat baseline values for effects that don't reduce cleanly to a simulated number. Rough and
// meant to be tuned later, not a claim of precision -- the point of the scoring approach is that
// these are the ONLY hardcoded numbers left; everything with a real formula (damage, healing)
// uses it directly instead of a guess.
const AI_UTILITY_VALUE = {
  berserk: 150, fierce: 280, toughen: 150, haste: 100, insanity: 180, invincible: 200,
  mystic: 180, brace: 150, vampirism: 120, protect: 120,
  taunt: 40, // almost never good without switch-prediction (which this version doesn't have) -- deliberately low
  toxin: 220, // guaranteed 100 true dmg/turn with no natural expiration -- values higher than most single-turn utility since it keeps paying out
};

// Scores a single damaging or utility move using the REAL formulas (resolveAttack,
// computeTurnSpeed) wherever the move actually deals damage or heals, so the AI's estimate is
// never a duplicate/divergent guess. `oppGuessedBoots` is the opponent's most-likely boots value
// from the current belief, used only to estimate turn order for order-dependent bonuses.
function scoreOneMove(aiFighter, oppFighter, oppGuessedBoots, move, preservationDiscount = 1.0) {
  const isDamaging = move.isBasic || (typeof move.power === "number" && move.power > 0 && move.effect !== "taunt" && move.effect !== "riposte");
  if (isDamaging) {
    const oppWithBoots = { ...oppFighter, boots: oppGuessedBoots };
    const aiSpeed = computeTurnSpeed(aiFighter, move);
    // Opponent's move this turn isn't known (simultaneous choice) -- assume their own basic as
    // the most common real case, just for order estimation.
    const oppBasicGuess = { isBasic: true, aff: oppFighter.aff, speedMod: BASICS[oppFighter.aff]?.speedMod || 0 };
    const oppSpeedGuess = computeTurnSpeed(oppWithBoots, oppBasicGuess);
    const actsFirst = aiSpeed > oppSpeedGuess;
    const actsSecond = aiSpeed < oppSpeedGuess;
    const { damage } = resolveAttack(aiFighter, oppWithBoots, move, actsSecond, 0, actsFirst);
    // Ignite, and any hit while Mystic is armed, delivers its damage as a 3-turn burn instead of
    // immediately -- and burnTurnsLeft is a flat OVERWRITE to 3, not additive. Hitting a target
    // that's already burning doesn't stack a fresh 3 turns on top; it cuts short whatever burn
    // was already ticking and replaces it. Crediting the full new total every time would ignore
    // that real cost, so score the NET value over what was already going to happen instead.
    const willBeBurn = move.effect === "ignite" || aiFighter.mysticArmed;
    if (willBeBurn) {
      const newBurnPerTurn = Math.round(damage / 3);
      const newTotal = newBurnPerTurn * 3;
      const alreadyPending = (oppFighter.burnTurnsLeft || 0) * (oppFighter.burnPerTurn || 0);
      const netValue = newTotal - alreadyPending;
      const reason = alreadyPending > 0
        ? `delivered as burn (${newBurnPerTurn}/turn); overwrites ${alreadyPending} still-pending burn -- net ${netValue >= 0 ? "+" : ""}${netValue}`
        : `delivered as burn: ${newBurnPerTurn}/turn for 3 turns (${newTotal} total)`;
      return { id: move.id, name: move.name, score: netValue, reason };
    }
    const isKO = damage >= oppFighter.hp;
    // Never discount a lethal hit -- finishing off a threat is correct regardless of what else
    // this fighter might be saved for. Otherwise, a non-lethal attack gets scaled down when this
    // fighter is more valuable as a held-in-reserve answer to a DIFFERENT, currently-benched
    // threat than as an attacker against whoever's actually in front of them right now.
    const effectiveDamage = isKO ? damage : damage * preservationDiscount;
    return { id: move.id, name: move.name, score: effectiveDamage + (isKO ? 5000 : 0), reason: isKO ? `estimated ${damage} dmg -- lethal` : preservationDiscount < 1 ? `estimated ${damage} dmg, discounted to preserve this counter for a bigger threat on their bench` : `estimated ${damage} dmg` };
  }
  if (move.effect === "riposte") {
    // Riposte's entire damage output (not just a modifier) is gated on being hit
    // super-effectively THIS turn -- a plain resolveAttack call has no awareness of that
    // condition and would overvalue it every time. Riposte's own -9 Speed makes the user go
    // last in nearly every matchup, so by the time it would resolve, the opponent's hit (if
    // any) has already landed -- meaning whether it fires reduces to whether the opponent's
    // likely (own-affinity) attack actually beats the AI's own affinity 2x, which is knowable
    // now from the two revealed affinities alone, not a guess about hidden information.
    const oppAttackIsSuperEffective = affinityMult(oppFighter.aff, aiFighter.aff) > 1;
    if (!oppAttackIsSuperEffective) {
      return { id: move.id, name: move.name, score: 30, reason: "opponent's affinity doesn't beat mine -- likely to whiff" };
    }
    const oppWithBoots = { ...oppFighter, boots: oppGuessedBoots };
    const { damage } = resolveAttack(aiFighter, oppWithBoots, move, true, 0, false); // near-certain to act second given -9 Speed
    const isKO = damage >= oppFighter.hp;
    return { id: move.id, name: move.name, score: (damage + (isKO ? 5000 : 0)) * 0.8, reason: isKO ? `likely to fire for ${damage} dmg -- lethal (opponent's affinity beats mine)` : `likely to fire for ~${damage} dmg (opponent's affinity beats mine)` };
  }
  if (move.effect === "self_heal" || move.effect === "heal_other_delayed") {
    const healAmt = move.healAmount || 0;
    const missing = aiFighter.maxHp - aiFighter.hp;
    const value = Math.min(healAmt, Math.max(0, missing));
    return { id: move.id, name: move.name, score: value, reason: `restores up to ${healAmt} HP (${missing} missing)` };
  }
  if (move.effect === "revival_chant") {
    // Heals up to 500 (capped at max) AND refills Mana -- previously a flat value regardless of
    // need, which let the AI burn this once-per-battle Special at or near full HP for nothing.
    // Same treatment as Self Heal: score by what it actually restores, not a fixed number.
    const healValue = Math.min(500, Math.max(0, aiFighter.maxHp - aiFighter.hp));
    const missingManaFrac = aiFighter.maxMana > 0 ? Math.max(0, aiFighter.maxMana - aiFighter.mana) / aiFighter.maxMana : 0;
    const value = healValue + missingManaFrac * 100;
    return { id: move.id, name: move.name, score: value, reason: healValue > 0 ? `restores ${healValue} HP + refills Mana` : "already near full HP -- refills Mana only, little value right now" };
  }
  if (move.effect === "protect" && aiFighter.protectLastTurn) {
    return { id: move.id, name: move.name, score: 0, reason: "would fail -- used Protect last turn too" };
  }
  if (move.effect === "purge") {
    const stacks = ["hasteActive", "berserkActive", "fierceActive", "insanityActive", "toughenActive", "invincibleActive", "braceArmed", "mysticArmed"].filter((k) => oppFighter[k]).length;
    return { id: move.id, name: move.name, score: stacks * 90, reason: stacks ? `strips ${stacks} of the opponent's active buffs` : "opponent has nothing to strip right now" };
  }
  if (move.effect === "cleanse") {
    const negs = ["slowActive", "hamstrungActive", "grappleActive", "chilled", "frozen", "stunnedActive", "toxinActive"].filter((k) => aiFighter[k]).length;
    return { id: move.id, name: move.name, score: negs * 100, reason: negs ? `removes ${negs} of my own negative statuses` : "nothing to cleanse right now" };
  }
  if (move.effect === "berserk" && aiFighter.berserkActive) return { id: move.id, name: move.name, score: 0, reason: "already active" };
  if (move.effect === "toughen" && aiFighter.toughenActive) return { id: move.id, name: move.name, score: 0, reason: "already active" };
  if (move.effect === "fierce" && aiFighter.fierceActive) return { id: move.id, name: move.name, score: 0, reason: "already active" };
  if (move.effect === "haste" && aiFighter.hasteActive) return { id: move.id, name: move.name, score: 0, reason: "already active" };
  if (move.effect === "brace" && aiFighter.braceArmed) return { id: move.id, name: move.name, score: 0, reason: "already armed" };
  if (move.effect === "toxin" && oppFighter.toxinActive) return { id: move.id, name: move.name, score: 0, reason: "opponent is already Toxined" };
  if (move.effect === "slow" && oppFighter.slowActive) return { id: move.id, name: move.name, score: 0, reason: "opponent is already Slowed" };
  if (move.effect === "vampirism" && aiFighter.vampirismPending) return { id: move.id, name: move.name, score: 0, reason: "already pending" };
  if (move.effect === "grapple" && (aiFighter.grappleActive || oppFighter.grappleActive)) return { id: move.id, name: move.name, score: 0, reason: "already active" };
  if (move.effect === "insanity" && aiFighter.hp < (move.hpCost || 500)) return { id: move.id, name: move.name, score: 0, reason: "not enough HP to pay the cost" };
  const flat = AI_UTILITY_VALUE[move.effect] ?? 80;
  return { id: move.id, name: move.name, score: flat, reason: "situational utility" };
}

// Scores a voluntary switch: matchup improvement of the target vs. staying in, minus a rough
// estimate of the free hit the opponent's revealed active fighter lands on the incoming
// fighter (using their own basic as the estimate, and the current guessed boots for order --
// though a switch always resolves before the attack regardless of speed, so order doesn't
// actually change the outcome here, only the damage formula's own multipliers matter).
//
// Switching out also clears the leaving fighter's VOLATILE statuses (battle rules 2 -- see
// scenario.js VOLATILE_STATUS_KEYS, which these two lists must add up to; tests/tests.js checks):
// its buffs are thrown away (each worth what Purge values stripping one) and its volatile debuffs
// shed (each worth what Cleanse values removing one).
const SWITCH_LOST_BUFF_KEYS = ["hasteActive", "berserkActive", "fierceActive", "insanityActive", "toughenActive", "invincibleActive", "braceArmed", "mysticArmed", "vampirismPending"];
const SWITCH_SHED_DEBUFF_KEYS = ["chilled", "slowActive", "hamstrungActive", "grappleActive", "burnTurnsLeft"];
const SWITCH_LOST_BUFF_VALUE = 90, SWITCH_SHED_DEBUFF_VALUE = 100;
function scoreSwitch(currentAiFighter, targetFighter, oppFighter, sourcePreservationDiscount = 1.0) {
  const currentMult = classAffinityMult(oppFighter.cls, currentAiFighter.cls) * affinityMult(oppFighter.aff, currentAiFighter.aff);
  const targetMult = classAffinityMult(oppFighter.cls, targetFighter.cls) * affinityMult(oppFighter.aff, targetFighter.aff);
  const oppBasic = { ...BASICS[oppFighter.aff], id: "basic_own", isBasic: true, aff: oppFighter.aff };
  const { damage: estCost } = resolveAttack(oppFighter, targetFighter, oppBasic, false, 0, true);
  const matchupGain = (currentMult - targetMult) * 200; // lower opponent multiplier against the target = better for us
  // The flat "cost of not attacking this turn" only makes sense if attacking WAS actually
  // worth something -- when the current fighter is being held in reserve for a bigger threat
  // (sourcePreservationDiscount < 1), that turn wasn't going to be well spent anyway, so the
  // opportunity cost of switching instead shrinks proportionally. The real, unavoidable damage
  // the incoming fighter will eat (estCost) is never discounted -- that cost is honest regardless
  // of why the switch is happening.
  const opportunityCost = 30 * sourcePreservationDiscount;
  const buffsLost = SWITCH_LOST_BUFF_KEYS.filter((k) => currentAiFighter[k]).length;
  const debuffsShed = SWITCH_SHED_DEBUFF_KEYS.filter((k) => currentAiFighter[k]).length;
  const statusSwing = debuffsShed * SWITCH_SHED_DEBUFF_VALUE - buffsLost * SWITCH_LOST_BUFF_VALUE;
  const score = matchupGain - estCost * 0.5 - opportunityCost + statusSwing;
  const statusNote = buffsLost || debuffsShed ? `, ${[buffsLost ? `loses ${buffsLost} buff${buffsLost > 1 ? "s" : ""}` : "", debuffsShed ? `sheds ${debuffsShed} debuff${debuffsShed > 1 ? "s" : ""}` : ""].filter(Boolean).join(", ")}` : "";
  return { id: `switch_${targetFighter._teamIndex}`, name: `Switch to ${fighterDisplayName(targetFighter.aff, targetFighter.cls)}`, score, reason: `matchup swing ${matchupGain >= 0 ? "+" : ""}${Math.round(matchupGain)}, est. ${Math.round(estCost)} dmg taken coming in${statusNote}` };
}

// Scores every legal candidate (moves + Special if unused + switches to living teammates) and
// returns them sorted best-first. Both the winner and this whole list are meant to be shown to
// the player -- there's nothing here a real player couldn't reason out themselves from the same
// visible information.
// Forced-switch scoring (fighter just fainted, no "stay in" option exists): pick the living
// teammate with the best matchup against the opponent's current fighter, using health as a
// modest tiebreaker rather than the primary criterion -- a healthy fighter walking into a bad
// matchup is a worse pick than a damaged one with a good matchup.
function scoreForcedSwitchCandidate(targetFighter, oppFighter) {
  const oppMult = classAffinityMult(oppFighter.cls, targetFighter.cls) * affinityMult(oppFighter.aff, targetFighter.aff);
  const matchupScore = (2.0 - oppMult) * 200; // lower opponent multiplier against us = better
  const hpScore = (targetFighter.hp / targetFighter.maxHp) * 100;
  return matchupScore + hpScore;
}

// Values every fighter not just by the immediate matchup, but by whether they're the team's
// specific answer to a DIFFERENT, currently-benched opponent threat -- if so, and the current
// matchup isn't already good, non-lethal attacks get discounted so the AI is more inclined to
// pivot away and preserve them (e.g. brought Nature in specifically to answer a revealed Smash;
// Smash switches out; Nature shouldn't get spent trading unfavorably into whatever replaced it).
// `oppTeam` is whatever the caller considers knowable about the opponent's roster -- the real
// app should pass only actually-revealed fighters (respecting hidden info); the full-info
// simulator passes its whole team, since nothing is hidden there by design.
function scoreAiCandidates(aiFighter, aiTeam, oppFighter, oppKnowledge, aiMoves, aiSpecial, aiSwitchTargets, oppTeam = [oppFighter]) {
  const bootsGuess = Object.entries(oppKnowledge.bootsBelief).sort((a, b) => b[1] - a[1])[0][0];
  const currentMatchup = classAffinityMult(aiFighter.cls, oppFighter.cls) * affinityMult(aiFighter.aff, oppFighter.aff);
  const otherKnownThreats = oppTeam.filter((f) => f !== oppFighter && f.hp > 0);
  const bestReserveValue = otherKnownThreats.length
    ? Math.max(...otherKnownThreats.map((t) => classAffinityMult(aiFighter.cls, t.cls) * affinityMult(aiFighter.aff, t.aff)))
    : 0;
  // Never kicks in with a pending Vampirism/Mystic window open -- discounting the attack there
  // doesn't just make this turn less valuable, it throws away a window a prior turn already
  // committed to opening.
  const hasOpenWindow = aiFighter.vampirismPending || aiFighter.mysticArmed;
  // "A hard counter on the bench": at least the chart's favoured multiplier (2.0 before rules 5, 1.5 since).
  const preservationCandidate = !hasOpenWindow && bestReserveValue >= AFFINITY_MULTS.current.favoured && currentMatchup < bestReserveValue;

  // The whole point of preserving a counter is switching it away before it takes damage it
  // didn't need to -- discovered via ai_decision_audit.js: discounting the attack without
  // checking whether that actually routes to a switch let some OTHER passive, non-protective
  // move (Haste, Cleanse, Purge) win instead in several real cases. None of those block the
  // incoming hit, so the fighter took the exact same damage as if they'd attacked, just without
  // dealing any back -- strictly worse than attacking, and not preservation in any real sense.
  // So: only actually discount if doing so would make switching away the genuinely better
  // option (using the discount's own reduced opportunity cost to give switching a fair chance)
  // compared to what the attack is worth at full, undiscounted value. If switching still isn't
  // worth it even then, this fighter is eating the hit regardless, so they should attack for
  // real value instead of wasting the turn on something that doesn't protect them either.
  let preservationDiscount = 1.0;
  if (preservationCandidate) {
    let bestUndiscountedAttack = 0;
    for (const move of [...aiMoves, ...(aiSpecial && !aiSpecial.usedUp ? [aiSpecial] : [])]) {
      if (!canAfford(aiFighter, move)) continue;
      bestUndiscountedAttack = Math.max(bestUndiscountedAttack, scoreOneMove(aiFighter, oppFighter, bootsGuess, move, 1.0).score);
    }
    let bestSwitchWithDiscount = -Infinity;
    for (const target of aiSwitchTargets) {
      if (target.dead) continue;
      const targetFighter = { ...aiTeam[target.targetIndex], _teamIndex: target.targetIndex };
      bestSwitchWithDiscount = Math.max(bestSwitchWithDiscount, scoreSwitch(aiFighter, targetFighter, { ...oppFighter, boots: bootsGuess }, 0.35).score);
    }
    if (bestSwitchWithDiscount > bestUndiscountedAttack) preservationDiscount = 0.35;
  }

  const candidates = [];
  for (const move of aiMoves) {
    if (!canAfford(aiFighter, move)) continue;
    candidates.push(scoreOneMove(aiFighter, oppFighter, bootsGuess, move, preservationDiscount));
  }
  if (aiSpecial && !aiSpecial.usedUp && canAfford(aiFighter, aiSpecial)) {
    candidates.push(scoreOneMove(aiFighter, oppFighter, bootsGuess, aiSpecial, preservationDiscount));
  }
  for (const target of aiSwitchTargets) {
    if (target.dead) continue;
    const targetFighter = { ...aiTeam[target.targetIndex], _teamIndex: target.targetIndex };
    candidates.push(scoreSwitch(aiFighter, targetFighter, { ...oppFighter, boots: bootsGuess }, preservationDiscount));
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

// ============================================================
// AI PRESETS -- genuine evolutionary champions, not hand-tuned. Each was pooled from 6
// independent evolutionary trials (70 generations, population 80 each -- see meta_sim.js), with
// three difficulty tiers per playstyle (Easy/Medium/Hard) selected by percentile from that same
// evolved candidate pool -- Easy is a real, weaker evolutionary survivor, not a hand-nerfed
// version of Hard. See extract_ai_presets.js / ai_presets_report.md for full source data and
// methodology if these are ever re-extracted.
const AI_PRESETS = [
  { name: "The Fortress", playstyle: "Stall", description: "A durable, defense-first roster built to have an answer to almost everything -- outlasts you rather than overpowering you.", tiers: {
    Easy: [
      { cls: "Magic", aff: "Water", boots: "Tank", slot3: "self_heal", slot4: "toxin", special: "revival_chant" },
      { cls: "Wark", aff: "Wark", boots: "Tank", slot3: "toughen", slot4: "toxin", special: "insanity" },
      { cls: "Melee", aff: "Stab", boots: "Fast", slot3: "berserk", slot4: "slow", special: "fierce" },
      { cls: "Ranged", aff: "Bow", boots: "Power", slot3: "pestilent_shot", slot4: "haste", special: "mystic" },
      { cls: "Ranged", aff: "HeavyCrossbow", boots: "Power", slot3: "pestilent_shot", slot4: "toxin", special: "fierce" },
    ],
    Medium: [
      { cls: "Magic", aff: "Water", boots: "Tank", slot3: "self_heal", slot4: "toxin", special: "invincible" },
      { cls: "Magic", aff: "Nature", boots: "Tank", slot3: "heal_other", slot4: "cleanse", special: "revival_chant" },
      { cls: "Melee", aff: "Stab", boots: "Power", slot3: "basic_Slash", slot4: "toxin", special: "invincible" },
      { cls: "Ranged", aff: "Bow", boots: "Tank", slot3: "basic_HeavyCrossbow", slot4: "slow", special: "revival_chant" },
      { cls: "Wark", aff: "Wark", boots: "Tank", slot3: "grapple", slot4: "haste", special: "invincible" },
    ],
    Hard: [
      { cls: "Magic", aff: "Water", boots: "Tank", slot3: "self_heal", slot4: "cleanse", special: "revival_chant" },
      { cls: "Wark", aff: "Wark", boots: "Tank", slot3: "toughen", slot4: "toxin", special: "invincible" },
      { cls: "Melee", aff: "Stab", boots: "Tank", slot3: "basic_Smash", slot4: "haste", special: "revival_chant" },
      { cls: "Ranged", aff: "Bow", boots: "Power", slot3: "basic_HeavyCrossbow", slot4: "toxin", special: "fierce" },
      { cls: "Ranged", aff: "LightCrossbow", boots: "Power", slot3: "basic_Bow", slot4: "cleanse", special: "insanity" },
    ],
  }},
  { name: "The Blitz", playstyle: "Hyperoffense", description: "Fast, hard-hitting, and built to end fights before they drag out -- punishes any hesitation.", tiers: {
    Easy: [
      { cls: "Magic", aff: "Fire", boots: "Fast", slot3: "basic_Water", slot4: "haste", special: "fierce" },
      { cls: "Melee", aff: "Smash", boots: "Fast", slot3: "basic_Stab", slot4: "protect", special: "mystic" },
      { cls: "Ranged", aff: "HeavyCrossbow", boots: "Fast", slot3: "silencing_shot", slot4: "cleanse", special: "insanity" },
      { cls: "Melee", aff: "Slash", boots: "Fast", slot3: "basic_Stab", slot4: "haste", special: "insanity" },
      { cls: "Magic", aff: "Water", boots: "Fast", slot3: "basic_Nature", slot4: "toxin", special: "revival_chant" },
    ],
    Medium: [
      { cls: "Magic", aff: "Fire", boots: "Fast", slot3: "basic_Water", slot4: "haste", special: "fierce" },
      { cls: "Melee", aff: "Smash", boots: "Fast", slot3: "vampirism", slot4: "purge", special: "mystic" },
      { cls: "Ranged", aff: "LightCrossbow", boots: "Tank", slot3: "silencing_shot", slot4: "purge", special: "revival_chant" },
      { cls: "Ranged", aff: "Bow", boots: "Fast", slot3: "basic_HeavyCrossbow", slot4: "protect", special: "invincible" },
      { cls: "Melee", aff: "Stab", boots: "Power", slot3: "basic_Slash", slot4: "purge", special: "invincible" },
    ],
    Hard: [
      { cls: "Ranged", aff: "HeavyCrossbow", boots: "Fast", slot3: "basic_LightCrossbow", slot4: "haste", special: "fierce" },
      { cls: "Melee", aff: "Smash", boots: "Fast", slot3: "basic_Stab", slot4: "haste", special: "mystic" },
      { cls: "Magic", aff: "Fire", boots: "Fast", slot3: "basic_Nature", slot4: "toxin", special: "fierce" },
      { cls: "Melee", aff: "Stab", boots: "Power", slot3: "basic_Smash", slot4: "slow", special: "invincible" },
      { cls: "Melee", aff: "Slash", boots: "Power", slot3: "basic_Stab", slot4: "slow", special: "fierce" },
    ],
  }},
  { name: "The Tactician", playstyle: "Tempo", description: "Wins the speed war and controls the pace of the fight rather than racing for raw damage.", tiers: {
    Easy: [
      { cls: "Melee", aff: "Smash", boots: "Power", slot3: "berserk", slot4: "haste", special: "insanity" },
      { cls: "Ranged", aff: "Bow", boots: "Power", slot3: "basic_HeavyCrossbow", slot4: "protect", special: "fierce" },
      { cls: "Melee", aff: "Stab", boots: "Fast", slot3: "basic_Slash", slot4: "protect", special: "invincible" },
      { cls: "Wark", aff: "Wark", boots: "Power", slot3: "toughen", slot4: "cleanse", special: "invincible" },
      { cls: "Magic", aff: "Water", boots: "Fast", slot3: "basic_Fire", slot4: "purge", special: "invincible" },
    ],
    Medium: [
      { cls: "Ranged", aff: "Bow", boots: "Power", slot3: "basic_HeavyCrossbow", slot4: "slow", special: "fierce" },
      { cls: "Melee", aff: "Smash", boots: "Power", slot3: "basic_Stab", slot4: "purge", special: "invincible" },
      { cls: "Magic", aff: "Nature", boots: "Fast", slot3: "self_heal", slot4: "haste", special: "fierce" },
      { cls: "Ranged", aff: "LightCrossbow", boots: "Power", slot3: "basic_Bow", slot4: "cleanse", special: "fierce" },
      { cls: "Melee", aff: "Slash", boots: "Fast", slot3: "basic_Stab", slot4: "slow", special: "fierce" },
    ],
    Hard: [
      { cls: "Melee", aff: "Stab", boots: "Power", slot3: "vampirism", slot4: "toxin", special: "revival_chant" },
      { cls: "Melee", aff: "Smash", boots: "Power", slot3: "basic_Stab", slot4: "haste", special: "insanity" },
      { cls: "Melee", aff: "Slash", boots: "Power", slot3: "basic_Stab", slot4: "slow", special: "fierce" },
      { cls: "Ranged", aff: "HeavyCrossbow", boots: "Fast", slot3: "basic_Bow", slot4: "purge", special: "revival_chant" },
      { cls: "Magic", aff: "Water", boots: "Tank", slot3: "basic_Nature", slot4: "toxin", special: "revival_chant" },
    ],
  }},
  { name: "The Attrition", playstyle: "Chip", description: "Wins through guaranteed, hard-to-prevent damage over time and denying your recovery -- grinds you down rather than racing you.", tiers: {
    Easy: [
      { cls: "Ranged", aff: "HeavyCrossbow", boots: "Power", slot3: "pestilent_shot", slot4: "haste", special: "mystic" },
      { cls: "Magic", aff: "Fire", boots: "Power", slot3: "basic_Nature", slot4: "toxin", special: "revival_chant" },
      { cls: "Magic", aff: "Nature", boots: "Tank", slot3: "heal_other", slot4: "protect", special: "mystic" },
      { cls: "Melee", aff: "Slash", boots: "Tank", slot3: "berserk", slot4: "toxin", special: "insanity" },
      { cls: "Melee", aff: "Smash", boots: "Tank", slot3: "berserk", slot4: "purge", special: "revival_chant" },
    ],
    Medium: [
      { cls: "Magic", aff: "Fire", boots: "Power", slot3: "basic_Water", slot4: "cleanse", special: "mystic" },
      { cls: "Ranged", aff: "HeavyCrossbow", boots: "Power", slot3: "basic_Bow", slot4: "toxin", special: "insanity" },
      { cls: "Ranged", aff: "Bow", boots: "Power", slot3: "silencing_shot", slot4: "slow", special: "fierce" },
      { cls: "Magic", aff: "Nature", boots: "Fast", slot3: "self_heal", slot4: "protect", special: "invincible" },
      { cls: "Melee", aff: "Slash", boots: "Power", slot3: "basic_Stab", slot4: "toxin", special: "mystic" },
    ],
    Hard: [
      { cls: "Ranged", aff: "HeavyCrossbow", boots: "Power", slot3: "basic_LightCrossbow", slot4: "toxin", special: "mystic" },
      { cls: "Ranged", aff: "LightCrossbow", boots: "Power", slot3: "basic_Bow", slot4: "purge", special: "mystic" },
      { cls: "Ranged", aff: "Bow", boots: "Power", slot3: "basic_LightCrossbow", slot4: "slow", special: "insanity" },
      { cls: "Magic", aff: "Nature", boots: "Power", slot3: "basic_Water", slot4: "haste", special: "revival_chant" },
      { cls: "Melee", aff: "Slash", boots: "Power", slot3: "basic_Stab", slot4: "slow", special: "mystic" },
    ],
  }},
];

  // `rules`: the battle-rules version (scenario.js CURRENT_RULES; Infinity = the latest), for the few
  // behaviours that changed between versions -- see the Heal Other tick below.
  function resolveTurnHarness(leftFighter, rightFighter, A, B, turnNum, onMidTurn, forcedFirstSide, rules = Infinity) {
    A._silenced = false;
    B._silenced = false;

    let left = { ...leftFighter, protectedThisTurn: false, noHealThisTurn: false };
    let right = { ...rightFighter, protectedThisTurn: false, noHealThisTurn: false };
    const hpBefore = { L: left.hp, R: right.hp };
    const superEffectiveHitOn = { L: false, R: false };
    const turnLog = [`— Turn ${turnNum} —`];

    // Insanity's HP cost is paid up front, before Mana — if unaffordable, it fails AND is
    // still consumed (per design), so check/pay before the normal mana-payment step.
    [["L", left, A], ["R", right, B]].forEach(([side, f, action]) => {
      if (action.effect === "insanity" && !f.specialUsed) {
        f.specialUsed = true;
        if (f.hp < action.hpCost) {
          turnLog.push(`${side}: Insanity fails — not enough HP to pay the cost (${action.hpCost} needed). Special is consumed anyway.`);
        } else {
          f.hp -= action.hpCost;
          f.insanityActive = true;
          turnLog.push(`${side}: Insanity — pays ${action.hpCost} HP for +${Math.round(action.powerBonusPct * 100)}% Power, +${action.speedBonus} Speed (volatile).`);
          if (f.hp <= 0) turnLog.push(`${fighterDisplayName(f.aff, f.cls)} has fallen.`);
        }
      }
    });

    // Pay mana upfront (must afford to commit to the move) — Mystic makes the NEXT move free.
    left.mana = Math.max(0, left.mana - (left.mysticArmed ? 0 : manaCostOf(A)));
    right.mana = Math.max(0, right.mana - (right.mysticArmed ? 0 : manaCostOf(B)));

    // Determine order — a "priority" action (Protect, Invincible) resolves first regardless
    // of Speed, so it's guaranteed to be in effect before the opponent's action this turn.
    const spL = computeTurnSpeed(left, A);
    const spR = computeTurnSpeed(right, B);
    let leftFirst;
    const aPriority = !!A.priority, bPriority = !!B.priority;
    const orderWasPriorityDetermined = aPriority !== bPriority;
    if (aPriority && !bPriority) {
      leftFirst = true;
      turnLog.push(`Left's ${A.name} has priority — acts first regardless of Speed.`);
    } else if (bPriority && !aPriority) {
      leftFirst = false;
      turnLog.push(`Right's ${B.name} has priority — acts first regardless of Speed.`);
    } else if (spL === spR) {
      leftFirst = forcedFirstSide != null ? forcedFirstSide === "L" : Math.random() < 0.5;
    } else {
      leftFirst = spL > spR;
    }

    const order = leftFirst ? [["L", left, A, right, B], ["R", right, B, left, A]] : [["R", right, B, left, A], ["L", left, A, right, B]];

    let powerReductionForSecond = 0;

    order.forEach(([side, actor, action, other, otherAction], idx) => {
      if (idx === 1 && onMidTurn) {
        onMidTurn({ firstSide: order[0][0], left: { ...left }, right: { ...right }, logSoFar: turnLog.slice() });
      }
      const actsSecond = idx === 1;
      const actsFirst = idx === 0;
      const actorRef = side === "L" ? left : right;
      const otherRef = side === "L" ? right : left;
      const actorKey = side, otherKey = side === "L" ? "R" : "L";
      if (actorRef.hp <= 0) { return; }
      if (actsSecond && action._silenced) { turnLog.push(`${side}: action fizzles — silenced.`); return; }
      if (SPECIALS.some((s) => s.effect === action.effect) && actorRef.specialUsed) { turnLog.push(`${side}: Special already used this battle — action fails.`); return; }
      // Vampirism/Mystic only apply to the IMMEDIATELY following attack — if this turn's action
      // isn't an attack (and isn't re-priming the same buff), any pending window closes unused.
      {
        const attackEffects = ["pestilent_shot", "silencing_shot", "hamstring", "frostbind", "stunning_blow", "snipe", "impale", "ignite", "riposte", "taunt"];
        const isAttackAttempt = action.isBasic || attackEffects.includes(action.effect);
        if (!isAttackAttempt) {
          if (actorRef.vampirismPending && action.effect !== "vampirism") { actorRef.vampirismPending = false; turnLog.push(`${side}: Vampirism's window closes unused.`); }
          if (actorRef.mysticArmed && action.effect !== "mystic") { actorRef.mysticArmed = false; turnLog.push(`${side}: Mystic's window closes unused.`); }
        }
      }

      if (action.effect === "insanity" || action.effect === "revival_chant") {
        if (action.effect === "revival_chant" && !actorRef.specialUsed) {
          actorRef.specialUsed = true;
          actorRef.hp = Math.min(actorRef.maxHp, actorRef.hp + 500);
          actorRef.mana = actorRef.maxMana;
          turnLog.push(`${side}: Revival Chant — +500 HP (capped), Mana refilled to full.`);
        }
        return; // insanity itself already handled above
      }
      if (action.effect === "invincible" && !actorRef.specialUsed) {
        actorRef.specialUsed = true;
        actorRef.protectedThisTurn = true;
        actorRef.invincibleActive = true;
        turnLog.push(`${side}: Invincible — Protect up, +50% Defense (volatile).`);
        return;
      }
      if (action.effect === "fierce" && !actorRef.specialUsed) {
        actorRef.specialUsed = true;
        actorRef.fierceActive = true;
        turnLog.push(`${side}: Fierce — +100% Power (volatile), stacks additively with Berserk.`);
        return;
      }
      if (action.effect === "mystic" && !actorRef.specialUsed) {
        actorRef.specialUsed = true;
        actorRef.mysticArmed = true;
        turnLog.push(`${side}: Mystic — next move is free; if it deals damage, heals 50% and delivers 1.5x damage as a 3-turn burn.`);
        return;
      }
      if (action.effect === "protect") {
        const blocked = actorRef.protectLastTurn;
        if (blocked) turnLog.push(`${side}: Protect fails (used it last turn too).`);
        else { actorRef.protectedThisTurn = true; turnLog.push(`${side}: Protect is up.`); }
        return;
      }
      if (action.effect === "cleanse") {
        actorRef.slowActive = false; actorRef.hamstrungActive = false; actorRef.grappleActive = false; actorRef.frozen = false; actorRef.chilled = false; actorRef.stunnedActive = false; actorRef.toxinActive = false;
        turnLog.push(`${side}: Cleanse removes negative status conditions.`);
        return;
      }
      if (action.effect === "purge") {
        if (otherRef.protectedThisTurn) { turnLog.push(`${side}: Purge is blocked by Protect!`); return; }
        otherRef.hasteActive = false; otherRef.berserkActive = false; otherRef.fierceActive = false; otherRef.insanityActive = false; otherRef.toughenActive = false; otherRef.invincibleActive = false; otherRef.braceArmed = false; otherRef.mysticArmed = false;
        turnLog.push(`${side}: Purge removes the enemy's positive status conditions.`);
        return;
      }
      if (action.effect === "haste") { actorRef.hasteActive = true; turnLog.push(`${side}: Haste active (+3 Speed until switch-out).`); return; }
      if (action.effect === "slow") {
        if (otherRef.protectedThisTurn) { turnLog.push(`${side}: Slow is blocked by Protect!`); return; }
        otherRef.slowActive = true; turnLog.push(`${side}: applies Slow to opponent (-3 Speed, volatile — until switch-out).`); return;
      }
      if (action.effect === "toxin") {
        if (otherRef.protectedThisTurn) { turnLog.push(`${side}: Toxin is blocked by Protect!`); return; }
        otherRef.toxinActive = true; turnLog.push(`${side}: applies Toxin to the opponent (100 true damage at the end of every turn, non-volatile).`); return;
      }
      if (action.effect === "berserk") { actorRef.berserkActive = true; turnLog.push(`${side}: Berserk active (+50% Power until switch-out).`); return; }
      if (action.effect === "toughen") { actorRef.toughenActive = true; turnLog.push(`${side}: Toughen active (+50% Defense until switch-out).`); return; }
      if (action.effect === "grapple") {
        actorRef.grappleActive = true;
        if (otherRef.protectedThisTurn) {
          turnLog.push(`${side}: Grapple's effect on the opponent is blocked by Protect! (Caster still takes their own self-inflicted -50% Power.)`);
        } else {
          otherRef.grappleActive = true;
          turnLog.push(`${side}: Grapple — both combatants take -50% Power (volatile).`);
        }
        return;
      }
      if (action.effect === "brace") { actorRef.braceArmed = true; turnLog.push(`${side}: Brace — no attack this turn; next move deals +100% Power if Brace survives.`); return; }
      if (action.effect === "vampirism") { actorRef.vampirismPending = true; turnLog.push(`${side}: Vampirism primed for next attack.`); return; }
      if (action.effect === "no_op") { return; }
      if (action.effect === "self_heal") {
        if (actorRef.noHealThisTurn) { turnLog.push(`${side}: Self Heal fails — denied healing this turn (Pestilent Shot).`); return; }
        actorRef.hp = Math.min(actorRef.maxHp, actorRef.hp + action.healAmount); turnLog.push(`${side}: Self Heal restores ${action.healAmount} HP.`); return;
      }
      if (action.effect === "heal_other_delayed") { actorRef.healOtherTurnsLeft = 1; actorRef.healOtherAmount = action.healAmount; turnLog.push(`${side}: Heal Other queued — lands at the end of ${side}'s next turn.`); return; }
      if (action.effect === "natures_callus") {
        if (actorRef.noHealThisTurn) { turnLog.push(`${side}: Nature's Callus fails — denied healing this turn (Pestilent Shot).`); return; }
        const dmgTaken = Math.max(0, hpBefore[actorKey] - actorRef.hp);
        const heal = dmgTaken + 125;
        actorRef.hp = Math.min(actorRef.maxHp, actorRef.hp + heal);
        turnLog.push(`${side}: Nature's Callus heals ${heal} HP (${dmgTaken} damage taken this turn + 125).`);
        return;
      }
      if (action.effect === "riposte") {
        if (!superEffectiveHitOn[actorKey]) { turnLog.push(`${side}: Riposte whiffs — wasn't hit super-effectively this turn.`); return; }
        // falls through to normal damage resolution below
      }
      if (action.effect === "taunt") {
        turnLog.push(`${side}: Taunt only deals damage if the opponent switches out — switching isn't implemented in this prototype yet, so it does nothing.`);
        return;
      }

      // Damaging actions (basics, signatures, class attack abilities)
      const powerReduction = actsSecond ? powerReductionForSecond : 0;
      const isVamp = actorRef.vampirismPending;
      const wasMystic = actorRef.mysticArmed;
      const { events, damage, healed, aMultUsed } = resolveAttack(actorRef, otherRef, action, actsSecond, powerReduction, actsFirst, rules);
      events.forEach((e) => turnLog.push(`${side}: ${e}`));
      if (aMultUsed > 1) superEffectiveHitOn[otherKey] = true; // super-effective, whatever the multiplier

      // Everything below is a consequence of the hit actually landing -- if Protect blocked it
      // (resolveAttack's early return, damage/healed both 0), NONE of it should happen: not the
      // burn/HP application, not Hamstring/Stunning Blow/Frostbind's side-effect statuses, not
      // Silencing Shot's silence or Light Crossbow's power-reduction tag, and not even consuming
      // the attacker's own primed Vampirism/Mystic/Brace -- an attack that never connected
      // shouldn't cost the attacker their setup either. Previously all of this applied
      // unconditionally regardless of whether Protect blocked the attack, matching the same bug
      // class as Toxin/Slow bypassing Protect entirely, just worse: those two at least never
      // touched the attack pipeline, but these status effects were riding along on damage
      // resolution while ignoring that resolution's own "blocked" outcome.
      if (!otherRef.protectedThisTurn) {
        if (action.effect === "ignite" || wasMystic) {
          otherRef.burnTurnsLeft = 3;
          otherRef.burnPerTurn = Math.round(damage / 3);
          turnLog.push(`  → delivered as a burn: ${otherRef.burnPerTurn}/turn for 3 turns instead of immediately.`);
        } else {
          otherRef.hp = Math.max(0, otherRef.hp - damage);
          if (otherRef.hp <= 0) turnLog.push(`${fighterDisplayName(otherRef.aff, otherRef.cls)} has fallen.`);
        }
        if (isVamp) actorRef.vampirismPending = false;
        if (wasMystic) actorRef.mysticArmed = false;
        if (actorRef.braceArmed) actorRef.braceArmed = false;
        if (healed > 0 && !actorRef.noHealThisTurn) {
          if (action.tag === "lifesteal_pct" || isVamp || wasMystic) {
            actorRef.hp = Math.min(actorRef.maxHp, actorRef.hp + healed);
          }
        }
        if (action.effect === "pestilent_shot") otherRef.noHealThisTurn = true;
        if (action.effect === "hamstring") { otherRef.hamstrungActive = true; turnLog.push(`${side}: Hamstring applies -25% Power to the target (volatile).`); }
        if (action.effect === "stunning_blow") { otherRef.stunnedActive = true; turnLog.push(`${side}: Stunning Blow applies -3 Speed (non-volatile).`); }
        if (action.effect === "frostbind") {
          if (otherRef.chilled) { otherRef.frozen = true; otherRef.chilled = false; turnLog.push(`${side}: target was Chilled — upgrades to Frozen (-3 Speed, persists through switching)!`); }
          else { otherRef.chilled = true; turnLog.push(`${side}: applies Chill (volatile — clears on switch).`); }
        }
        if (action.effect === "silencing_shot" && !actsSecond) {
          turnLog.push(`${side}: Silencing Shot lands first — opponent's queued action fails if it costs ${action.threshold} Mana or more.`);
          otherAction._silenced = otherAction.manaCost >= action.threshold;
          if (otherAction._silenced) turnLog.push(`  → ${side === "L" ? "Right" : "Left"}'s action is silenced and fails!`);
        }
        if (action.tag === "reduce_opp_power_if_first" && !actsSecond) {
          powerReductionForSecond = action.tagValue;
          turnLog.push(`${side}: Light Crossbow acted first — opponent's Power reduced ${Math.round(action.tagValue * 100)}% this turn.`);
        }
      }
    });

    // End-of-turn: heal other delayed ticks, and burn (Ignite/Mystic) ticks
    [["L", left], ["R", right]].forEach(([side, f]) => {
      if (f.healOtherTurnsLeft === 0 && f.hp <= 0 && rules >= 3) {
        // Rules 3+: a pending Heal Other never lands on a fallen fighter (rules 1-2 revived it). It
        // stays pending, and scenario.js's resolveTeamTurn hands it to whoever is sent in next.
      } else if (f.healOtherTurnsLeft === 0) {
        if (f.noHealThisTurn) {
          turnLog.push(`${side}: Heal Other fails to land — denied healing this turn (Pestilent Shot).`);
        } else {
          f.hp = Math.min(f.maxHp, f.hp + f.healOtherAmount);
          turnLog.push(`${side}: Heal Other lands, +${f.healOtherAmount} HP.`);
        }
        f.healOtherTurnsLeft = -1;
      } else if (f.healOtherTurnsLeft > 0) {
        f.healOtherTurnsLeft -= 1;
      }
      if (f.burnTurnsLeft > 0 && f.hp > 0) {
        f.hp = Math.max(0, f.hp - f.burnPerTurn);
        f.burnTurnsLeft -= 1;
        turnLog.push(`${side}: burn ticks for ${f.burnPerTurn} (${f.burnTurnsLeft} turn(s) left).`);
        if (f.hp <= 0) turnLog.push(`${fighterDisplayName(f.aff, f.cls)} has fallen.`);
      }
      // A fighter that already fell this turn takes no more ticks (it used to, logging "has fallen" twice; HP was
      // already clamped at 0, so outcomes never depended on it).
      if (f.toxinActive && f.hp > 0) {
        f.hp = Math.max(0, f.hp - 100);
        turnLog.push(`${side}: Toxin ticks for 100 true damage.`);
        if (f.hp <= 0) turnLog.push(`${fighterDisplayName(f.aff, f.cls)} has fallen.`);
      }
    });

    // track protect-last-turn flags
    left.protectLastTurn = A.effect === "protect" && left.protectedThisTurn;
    right.protectLastTurn = B.effect === "protect" && right.protectedThisTurn;
    // protectedThisTurn and noHealThisTurn are meant to be purely WITHIN-turn flags -- they're
    // freshly reset to false at the top of this function every time it runs. But nothing was
    // ever resetting them back to false in the STATE THAT GETS RETURNED, so a fighter who
    // successfully Protected (or denied healing via Pestilent Shot) this turn carried that flag
    // into the stored state used as the STARTING point for next turn -- which the AI's scoring
    // function reads BEFORE this turn's actions are even chosen. That made resolveAttack's
    // protectedThisTurn check (a hard "this attack deals 0" short-circuit) see a stale "still
    // protected" flag from last turn and correctly-but-wrongly conclude every attack this turn
    // was guaranteed to whiff, tanking the score of every damaging option -- discovered via
    // ai_decision_audit.js flagging Mystic going unused far more than its own logic should allow.
    // protectLastTurn (above) is the field actually designed to persist across turns; these two
    // are not, and must be cleared before the turn's final state is handed off.
    left.protectedThisTurn = false;
    right.protectedThisTurn = false;
    left.noHealThisTurn = false;
    right.noHealThisTurn = false;

    // Mana regen: +10% of max Mana, applied at the very end of the turn (after moves resolve, before next turn)
    left.mana = Math.min(left.maxMana, left.mana + Math.round(left.maxMana * 0.1));
    right.mana = Math.min(right.maxMana, right.mana + Math.round(right.maxMana * 0.1));

    return { left, right, turnLog, winner: left.hp <= 0 || right.hp <= 0 ? (left.hp <= 0 && right.hp <= 0 ? "draw" : (left.hp <= 0 ? "R" : "L")) : null, leftFirst, orderWasPriorityDetermined };
  }

module.exports = { fighterDisplayName, AAffinityBeats, SWITCH_LOST_BUFF_KEYS, SWITCH_SHED_DEBUFF_KEYS, makeFighter, abilityOptions, resolveTurnHarness, resolveAttack, computeTurnSpeed, actionSpeedMod, canAfford, manaCostOf, initAiKnowledge, updateBootsBelief, updateAbilityKnowledge, scoreOneMove, scoreSwitch, scoreForcedSwitchCandidate, scoreAiCandidates, computeBalancedCores, bestDefensiveCompletion, PLAYSTYLES, randomTeam, classOfAffinity, randomSetupSlotForAffWithPlaystyle, weightedChoice, CLASSES, BASICS, CLASS_ABILITIES, GENERIC_ABILITIES, SIGNATURES, SPECIALS, BOOTS };
