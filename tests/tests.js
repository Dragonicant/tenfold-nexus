// Persistent test suite for the combat engine (game/harness.js, game/scenario.js, game/battleEngine.js).
// Run: `npm test` after any engine edit.
const { makeFighter, resolveTurnHarness, GENERIC_ABILITIES, CLASS_ABILITIES, SIGNATURES, SPECIALS, BASICS,
  initAiKnowledge, updateBootsBelief, updateAbilityKnowledge, scoreAiCandidates,
  computeBalancedCores, PLAYSTYLES, randomTeam, bestDefensiveCompletion,
  randomSetupSlotForAffWithPlaystyle } = require("../game/harness.js");
const { resolveTeamTurn } = require("../game/scenario.js");

// Pull the REAL action object from the actual data tables, instead of hand-typing one --
// otherwise a test can pass even if the real table is wrong (e.g. missing a `priority` flag),
// since a hardcoded test object would silently substitute for it.
function realAbility(id) {
  const pools = [GENERIC_ABILITIES, ...Object.values(CLASS_ABILITIES), Object.values(SIGNATURES), SPECIALS];
  for (const pool of pools) {
    const found = pool.find((a) => a.id === id);
    if (found) return { ...found, isBasic: false };
  }
  throw new Error(`No real ability found with id "${id}" -- check the data tables`);
}
function realBasic(aff) { return { ...BASICS[aff], id: "basic_own", isBasic: true, aff }; }

let passed = 0, failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; }
  else { failed++; failures.push(name + (detail ? ` -- ${detail}` : "")); }
}
function dummy(effect = "haste") { return { id: "basic_own", name: "dummy", manaCost: 0, power: 0, isBasic: false, effect }; }

// ---------------------------------------------------------------
function test_priority_actions_block_regardless_of_speed() {
  let L = makeFighter("Magic", "Fire", "Power", null, null, null);
  let R = makeFighter("Melee", "Smash", "Fast", null, null, null);
  const invincible = realAbility("invincible");
  const smashBasic = realBasic("Smash");
  const r = resolveTurnHarness(L, R, invincible, smashBasic, 1);
  check("Invincible has priority:true in the real SPECIALS table", invincible.priority === true);
  check("Invincible blocks even when opponent is faster", r.left.hp === 1000, `hp=${r.left.hp}`);
}
function test_protect_specifically_blocks_regardless_of_speed() {
  let L = makeFighter("Magic", "Nature", "Power", null, null, null);
  let R = makeFighter("Ranged", "Bow", "Fast", null, null, null);
  const protect = realAbility("protect");
  const bowBasic = realBasic("Bow");
  const r = resolveTurnHarness(L, R, protect, bowBasic, 1);
  check("Protect has priority:true in the real GENERIC_ABILITIES table", protect.priority === true);
  check("Protect (specifically, not just Invincible) blocks even when opponent is much faster", r.left.hp === 1000, `hp=${r.left.hp}`);
}

function test_stunning_blow_persists_non_volatile() {
  let L = makeFighter("Melee", "Smash", "Power", null, null, null);
  let R = makeFighter("Ranged", "Bow", "Power", null, null, null);
  const stun = { id: "stunning_blow", power: 100, effect: "stunning_blow", isBasic: false };
  const bowBasic = { id: "basic_own", power: 90, speedMod: 2, isBasic: true, aff: "Bow" };
  let r = resolveTurnHarness(L, R, stun, bowBasic, 1);
  check("Stunning Blow sets stunnedActive immediately", r.right.stunnedActive === true);
  const smashBasic = { id: "basic_own", power: 140, speedMod: -3, isBasic: true, aff: "Smash" };
  for (let i = 0; i < 3; i++) r = resolveTurnHarness(r.left, r.right, smashBasic, bowBasic, i + 2);
  check("Stunning Blow persists across many turns (non-volatile)", r.right.stunnedActive === true);
}

function test_pestilent_shot_blocks_self_heal_and_natures_callus() {
  {
    let L = makeFighter("Ranged", "HeavyCrossbow", "Fast", null, null, null);
    let R = makeFighter("Magic", "Nature", "Power", null, null, null);
    R.hp = 500;
    const pest = { id: "pestilent_shot", power: 80, effect: "pestilent_shot", isBasic: false };
    const selfHeal = { id: "self_heal", healAmount: 250, effect: "self_heal", isBasic: false };
    const r = resolveTurnHarness(L, R, pest, selfHeal, 1);
    check("Pestilent Shot blocks Self Heal", r.right.hp < 500, `hp=${r.right.hp}`);
  }
  {
    let L = makeFighter("Ranged", "HeavyCrossbow", "Fast", null, null, null);
    let R = makeFighter("Magic", "Nature", "Power", null, null, null);
    R.hp = 500;
    const pest = { id: "pestilent_shot", power: 80, effect: "pestilent_shot", isBasic: false };
    const callus = { id: "natures_callus", power: 0, effect: "natures_callus", isBasic: false };
    const r = resolveTurnHarness(L, R, pest, callus, 1);
    check("Pestilent Shot blocks Nature's Callus", r.right.hp < 500, `hp=${r.right.hp}`);
  }
  {
    // sanity: unaffected self heal still works
    let L = makeFighter("Magic", "Fire", "Power", null, null, null);
    L.hp = 400;
    let R = makeFighter("Melee", "Slash", "Fast", null, null, null);
    const selfHeal = { id: "self_heal", healAmount: 250, effect: "self_heal", isBasic: false };
    const r = resolveTurnHarness(L, R, selfHeal, dummy(), 1);
    check("Normal Self Heal unaffected without Pestilent Shot", r.left.hp === 650, `hp=${r.left.hp}`);
  }
}

function test_pestilent_shot_blocks_own_lifesteal() {
  let L = makeFighter("Ranged", "HeavyCrossbow", "Fast", null, null, null);
  let R = makeFighter("Magic", "Nature", "Power", null, null, null);
  R.hp = 500;
  const pest = { id: "pestilent_shot", power: 80, effect: "pestilent_shot", isBasic: false };
  const natureBasic = { id: "basic_own", power: 80, speedMod: 0, tag: "lifesteal_pct", tagValue: 0.5, isBasic: true, aff: "Nature" };
  const r = resolveTurnHarness(L, R, pest, natureBasic, 1);
  check("Pestilent Shot blocks target's own same-turn lifesteal", r.right.hp === 278, `hp=${r.right.hp} expected 278`);
}

function test_heal_other_casting_free_but_landing_blockable() {
  {
    // Casting Heal Other is never blocked, even if the caster is currently denied healing.
    let L = makeFighter("Magic", "Fire", "Power", null, null, null);
    L.noHealThisTurn = true; // simulates already being hit by Pestilent Shot earlier this same turn
    let R = makeFighter("Melee", "Slash", "Fast", null, null, null);
    const healOther = realAbility("heal_other");
    const r = resolveTurnHarness(L, R, healOther, dummy(), 1);
    check("Heal Other can always be CAST regardless of noHealThisTurn", r.left.healOtherTurnsLeft === 0, `got ${r.left.healOtherTurnsLeft}`);
  }
  {
    // Landing turn: if Pestilent Shot hits again on the SPECIFIC turn it lands, it's blocked.
    // Precise assertion: HP should equal (400 - Pestilent Shot's damage), NOT that minus the
    // heal too -- a loose "< 900" bound can't distinguish blocked from a heal landing on top
    // of damage, since both come in under 900.
    let L = makeFighter("Magic", "Fire", "Power", null, null, null);
    L.hp = 400;
    L.healOtherTurnsLeft = 0; // about to land this turn
    L.healOtherAmount = 500;
    let R = makeFighter("Ranged", "HeavyCrossbow", "Fast", null, null, null);
    const pestilent = realAbility("pestilent_shot");
    const fireBasic = realBasic("Fire");
    const r = resolveTurnHarness(L, R, fireBasic, pestilent, 1);
    const dmgLine = r.turnLog.find((l) => l.includes("Pestilent Shot") && l.includes("dmg"));
    const dmgMatch = dmgLine && dmgLine.match(/= (\d+) dmg/);
    const dmg = dmgMatch ? parseInt(dmgMatch[1]) : null;
    const expectedHpIfBlocked = 400 - dmg;
    check("Heal Other's landing IS blocked if Pestilent Shot hits on the landing turn", dmg !== null && r.left.hp === expectedHpIfBlocked, `dmg=${dmg} expected=${expectedHpIfBlocked} got=${r.left.hp}`);
  }
  {
    // Landing turn with no fresh Pestilent Shot: heals normally.
    let L = makeFighter("Magic", "Fire", "Power", null, null, null);
    L.hp = 400;
    L.healOtherTurnsLeft = 0;
    L.healOtherAmount = 500;
    let R = makeFighter("Melee", "Slash", "Fast", null, null, null);
    const r = resolveTurnHarness(L, R, dummy(), dummy(), 1);
    check("Heal Other lands normally when not freshly denied on the landing turn", r.left.hp === 900, `hp=${r.left.hp}`);
  }
}

function test_special_reuse_fails_safely() {
  let L = makeFighter("Melee", "Smash", "Power", null, null, null);
  L.specialUsed = true;
  let R = makeFighter("Ranged", "Bow", "Power", null, null, null);
  const invincible = { id: "invincible", manaCost: 40, effect: "invincible", priority: true, isBasic: false };
  const bowBasic = { id: "basic_own", power: 90, speedMod: 2, isBasic: true, aff: "Bow" };
  const r = resolveTurnHarness(L, R, invincible, bowBasic, 1);
  check("Reused Special fails safely, no NaN", !r.turnLog.some((l) => l.includes("NaN")));
}

function test_vampirism_mystic_expiration() {
  let L = makeFighter("Melee", "Slash", "Power", null, null, null);
  let R = makeFighter("Ranged", "Bow", "Fast", null, null, null);
  const vampirism = { id: "vampirism", manaCost: 30, effect: "vampirism", isBasic: false };
  const mystic = { id: "mystic", manaCost: 40, effect: "mystic", isBasic: false };
  const bowBasic = { id: "basic_own", power: 90, speedMod: 2, isBasic: true, aff: "Bow" };
  const slashBasic = { id: "basic_own", power: 100, speedMod: 0, tag: "power_if_second", tagValue: 0.2, isBasic: true, aff: "Slash" };
  let r1 = resolveTurnHarness(L, R, vampirism, bowBasic, 1);
  let r2 = resolveTurnHarness(r1.left, r1.right, mystic, bowBasic, 2);
  check("Casting Mystic expires a stale unused Vampirism", r2.left.vampirismPending === false);
  let r3 = resolveTurnHarness(r2.left, r2.right, slashBasic, bowBasic, 3);
  check("Only Mystic applies on the eventual attack, no double-heal", !r3.turnLog.some((l) => l.includes("Vampirism consumed")));
}

function test_heal_stacking_largest_wins() {
  let L = makeFighter("Magic", "Nature", "Power", null, null, null);
  L.mysticArmed = true;
  L.hp = 500; // must start below max, or the heal has nowhere to go and this test is meaningless
  let R = makeFighter("Melee", "Stab", "Fast", null, null, null);
  const natureBasic = { id: "basic_own", name: "Nature Basic", power: 80, speedMod: 0, tag: "lifesteal_pct", tagValue: 0.5, isBasic: true, aff: "Nature" };
  const r = resolveTurnHarness(L, R, natureBasic, dummy(), 1);
  const dmgLine = r.turnLog.find((l) => l.includes("dmg"));
  const dmgMatch = dmgLine && dmgLine.match(/= (\d+) dmg/);
  const dmg = dmgMatch ? parseInt(dmgMatch[1]) : null;
  const expectedHeal = dmg ? Math.round(dmg * 0.5) : null;
  const actualHealGain = r.left.hp - 500;
  check("Equal-magnitude heal sources take max, not sum", dmg !== null && actualHealGain === expectedHeal, `dmg=${dmg} expectedHeal=${expectedHeal} actualGain=${actualHealGain}`);
}

function test_frostbind_chill_then_frozen() {
  let L = makeFighter("Magic", "Water", "Power", null, null, null);
  let R = makeFighter("Melee", "Slash", "Fast", null, null, null);
  const frostbind = { id: "frostbind", power: 90, effect: "frostbind", isBasic: false };
  const slashBasic = { id: "basic_own", power: 100, speedMod: 0, tag: "power_if_second", tagValue: 0.2, isBasic: true, aff: "Slash" };
  let r1 = resolveTurnHarness(L, R, frostbind, slashBasic, 1);
  check("Frostbind applies Chill on first hit", r1.right.chilled === true && r1.right.frozen === false);
  let r2 = resolveTurnHarness(r1.left, r1.right, frostbind, slashBasic, 2);
  check("Frostbind upgrades Chill to Frozen on second hit", r2.right.frozen === true && r2.right.chilled === false);
}

function test_natures_callus_heal_formula() {
  let L = makeFighter("Magic", "Nature", "Power", null, null, null);
  L.hp = 500;
  let R = makeFighter("Melee", "Smash", "Fast", null, null, null);
  const callus = realAbility("natures_callus");
  const smashBasic = realBasic("Smash");
  const hpBefore = L.hp;
  const r = resolveTurnHarness(L, R, callus, smashBasic, 1);
  // Smash (speed -3 + Fast +3 = 0) vs Nature+Callus (-9) -> Smash acts first, deals real damage,
  // THEN Callus heals (that exact damage taken + 125). Compute the real expected damage
  // independently (SAAB doesn't apply since Smash isn't Nature's own affinity is irrelevant here --
  // Smash IS Melee's own basic, so SAAB applies; Nature resists Smash per the current chart: 0.5x).
  const power = 140; // Smash base power, Power boots not in play here (R has Fast boots)
  const saab = 1.25; // Smash is R's own affinity
  const classMult = 1.0; // Melee attacking Magic is not the class-advantage direction
  const affMult = 0.5; // Nature resists Smash (Nature beats Smash per current chart)
  const defense = 90; // Magic base defense, Power boots on L doesn't affect defense taken here... L has Power boots -> defenseMult 1.0 for Power boots
  const expectedDmg = Math.round(2.0 * power * (100 / defense) * saab * classMult * affMult);
  const expectedHeal = expectedDmg + 125;
  check("Nature's Callus heals (real damage taken this turn + 125)", r.left.hp === hpBefore - expectedDmg + expectedHeal, `hpBefore=${hpBefore} expectedDmg=${expectedDmg} expectedHeal=${expectedHeal} got=${r.left.hp}`);
}

function test_riposte_super_effective_only() {
  let L = makeFighter("Magic", "Water", "Power", null, null, null); // Water beats Slash
  let R = makeFighter("Melee", "Slash", "Fast", null, null, null);
  const waterBasic = { id: "basic_own", power: 100, speedMod: 0, isBasic: true, aff: "Water" };
  const riposte = { id: "riposte", power: 200, effect: "riposte", isBasic: false };
  const r = resolveTurnHarness(L, R, waterBasic, riposte, 1);
  check("Riposte fires when hit super-effectively", !r.turnLog.some((l) => l.includes("whiffs")));

  let L2 = makeFighter("Ranged", "Bow", "Power", null, null, null); // neutral vs Slash post chart-edit
  let R2 = makeFighter("Melee", "Slash", "Fast", null, null, null);
  const bowBasic = { id: "basic_own", power: 90, speedMod: 2, isBasic: true, aff: "Bow" };
  const r2 = resolveTurnHarness(L2, R2, bowBasic, riposte, 1);
  check("Riposte whiffs when NOT hit super-effectively", r2.turnLog.some((l) => l.includes("whiffs")));
}

function test_purge_and_cleanse_target_correctly() {
  let L = makeFighter("Magic", "Water", "Power", null, null, null);
  let R = makeFighter("Melee", "Slash", "Fast", null, null, null);
  R.hasteActive = true;
  const purge = { id: "purge", effect: "purge", isBasic: false };
  const r = resolveTurnHarness(L, R, purge, dummy(), 1);
  check("Purge removes the OPPONENT's positive status", r.right.hasteActive === false);
}

function test_additive_power_stacking() {
  let L = makeFighter("Melee", "Smash", "Power", null, null, null);
  L.berserkActive = true; L.fierceActive = true; L.insanityActive = true;
  let R = makeFighter("Ranged", "Bow", "Power", null, null, null);
  const smashBasic = { id: "basic_own", power: 140, speedMod: -3, isBasic: true, aff: "Smash" };
  const r = resolveTurnHarness(L, R, smashBasic, dummy(), 1);
  // 140 * 1.1(power boots) * (1+0.5+1.0+0.5=3.0) = 462
  check("3-way Power buffs stack additively (x3.0, not multiplicative)", r.turnLog.some((l) => l.includes("Power 462")));
}

function test_insanity_boundary_and_fail_case() {
  {
    let L = makeFighter("Magic", "Fire", "Power", null, null, null);
    L.hp = 300;
    let R = makeFighter("Melee", "Stab", "Fast", null, null, null);
    const insanity = realAbility("insanity");
    const r = resolveTurnHarness(L, R, insanity, dummy(), 1);
    check("Insanity fails below its real HP cost", r.left.insanityActive === false);
    check("Insanity still consumes the Special on failure", r.left.specialUsed === true);
    check("Insanity doesn't deduct HP on failure", r.left.hp === 300);
  }
  {
    let L = makeFighter("Magic", "Fire", "Power", null, null, null);
    const insanity = realAbility("insanity");
    L.hp = insanity.hpCost; // exact boundary, whatever the real data table says
    let R = makeFighter("Melee", "Stab", "Fast", null, null, null);
    const r = resolveTurnHarness(L, R, insanity, dummy(), 1);
    check("Insanity succeeds at exactly its HP cost (boundary)", r.left.insanityActive === true);
    check("Insanity deducts exactly hpCost, no NaN", r.left.hp === 0, `hp=${r.left.hp}`);
  }
}

function test_impale_bonus_only_if_still_faster() {
  let L = makeFighter("Melee", "Stab", "Power", null, null, null);
  let R = makeFighter("Ranged", "HeavyCrossbow", "Power", null, null, null);
  const impale = realAbility("impale");
  const hcBasic = realBasic("HeavyCrossbow");
  // Stab+Impale speed = 0(boots) -1(impale) = -1. HC speed = 0(boots) -2(basic) = -2. Stab still faster.
  const r = resolveTurnHarness(L, R, impale, hcBasic, 1);
  check("Impale applies its +40 flat bonus when still faster despite the self-penalty", r.turnLog.some((l) => l.includes("Impale") && l.includes("165")), r.turnLog.join(" | "));
}

function test_snipe_bonus_only_if_first() {
  // Old version read "Left acts first" straight from the log to know the coin-flip outcome --
  // that line was deliberately removed (redundant, and adjacent order-reveal lines leaked
  // boot-derived speed). Verify consistency indirectly instead: pair Snipe (bonus if attacker
  // acts FIRST) against Slash's own basic (bonus if attacker acts SECOND) in a genuine speed
  // tie -- these two order-dependent bonuses are tied to the same coin flip, so they must
  // always agree (both fire, or neither does), regardless of which outcome actually happened.
  // Run many trials so both outcomes get exercised -- a single trial could pass "by accident"
  // (false === false) even if one of the two expected damage numbers were wrong.
  const snipe = realAbility("snipe");
  const slashBasic = realBasic("Slash");
  let sawBoosted = false, sawNotBoosted = false, mismatch = false;
  for (let i = 0; i < 30; i++) {
    let L = makeFighter("Ranged", "Bow", "Power", null, null, null);
    let R = makeFighter("Melee", "Slash", "Power", null, null, null); // net speed 0, ties with L's 0
    const r = resolveTurnHarness(L, R, snipe, slashBasic, 1);
    const snipeBoosted = r.turnLog.some((l) => l.includes("Power 154"));
    const slashBoosted = r.turnLog.some((l) => l.includes("413 dmg"));
    if (snipeBoosted !== slashBoosted) mismatch = true;
    if (snipeBoosted) sawBoosted = true; else sawNotBoosted = true;
  }
  check("Snipe (bonus if first) and Slash's own basic (bonus if second) always agree on the coin-flip outcome (30 trials)", !mismatch, "");
  check("Both coin-flip outcomes were actually exercised across 30 trials (not a lucky single pass)", sawBoosted && sawNotBoosted, `boosted=${sawBoosted} notBoosted=${sawNotBoosted}`);
}

function test_brace_doubles_next_hit_then_clears() {
  let L = makeFighter("Ranged", "HeavyCrossbow", "Power", null, null, null);
  let R = makeFighter("Melee", "Stab", "Fast", null, null, null);
  const brace = realAbility("brace");
  const hcBasic = realBasic("HeavyCrossbow");
  const stabBasic = realBasic("Stab");
  let r1 = resolveTurnHarness(L, R, brace, stabBasic, 1);
  check("Brace arms without dealing damage", r1.left.braceArmed === true);
  let r2 = resolveTurnHarness(r1.left, r1.right, hcBasic, stabBasic, 2);
  check("Brace doubles the next hit's Power", r2.turnLog.some((l) => l.includes("+100% Power")));
  check("Brace clears after being consumed", r2.left.braceArmed === false);
}

function test_toughen_raises_effective_defense() {
  let L = makeFighter("Wark", "Wark", "Power", null, null, null);
  let R = makeFighter("Melee", "Smash", "Fast", null, null, null);
  const toughen = realAbility("toughen");
  let r1 = resolveTurnHarness(L, R, toughen, dummy(), 1);
  check("Toughen sets the buff flag", r1.left.toughenActive === true);
  const warkBasic = realBasic("Wark");
  const smashBasic = realBasic("Smash");
  const r2 = resolveTurnHarness(r1.left, r1.right, warkBasic, smashBasic, 2);
  check("Toughen'd Defense (140*1.5=210) shows up in the real damage formula", r2.turnLog.some((l) => l.includes("Def(210)")));
}

function test_grapple_hits_both_sides() {
  let L = makeFighter("Wark", "Wark", "Power", null, null, null);
  let R = makeFighter("Ranged", "Bow", "Power", null, null, null);
  const grapple = realAbility("grapple");
  const bowBasic = realBasic("Bow");
  let r1 = resolveTurnHarness(L, R, grapple, bowBasic, 1);
  check("Grapple applies to the caster", r1.left.grappleActive === true);
  check("Grapple applies to the opponent too", r1.right.grappleActive === true);
  const warkBasic = realBasic("Wark");
  const r2 = resolveTurnHarness(r1.left, r1.right, warkBasic, bowBasic, 2);
  check("Grappled attacker's Power is genuinely reduced in the real formula", r2.turnLog.some((l) => l.includes("Power 50")), r2.turnLog.join(" | "));
}

function test_hamstring_persists_without_fixed_decay() {
  let L = makeFighter("Ranged", "LightCrossbow", "Power", null, null, null);
  let R = makeFighter("Magic", "Fire", "Fast", null, null, null);
  const hamstring = realAbility("hamstring");
  const fireBasic = realBasic("Fire");
  let r = resolveTurnHarness(L, R, hamstring, fireBasic, 1);
  check("Hamstring applies the debuff", r.right.hamstrungActive === true);
  const lcBasic = realBasic("LightCrossbow");
  for (let i = 0; i < 4; i++) { r = resolveTurnHarness(r.left, r.right, lcBasic, fireBasic, i + 2); if (r.winner) break; }
  check("Hamstring persists across many turns with no fixed decay", r.right.hamstrungActive === true);
}

function test_mystic_full_flow() {
  let L = makeFighter("Melee", "Smash", "Power", null, null, null);
  L.mana = 0; // proves the next move is genuinely free
  let R = makeFighter("Ranged", "Bow", "Power", null, null, null);
  const mystic = realAbility("mystic");
  const bowBasic = realBasic("Bow");
  let r1 = resolveTurnHarness(L, R, mystic, bowBasic, 1);
  check("Mystic arms without needing Mana itself", r1.left.mysticArmed === true);
  const smashBasic = realBasic("Smash");
  const hpBefore = r1.left.hp;
  const r2 = resolveTurnHarness(r1.left, r1.right, smashBasic, bowBasic, 2);
  check("Mystic-boosted move heals the actor", r2.left.hp > hpBefore, `before=${hpBefore} after=${r2.left.hp}`);
  check("Mystic delivers damage as a burn, not immediately", r2.right.burnTurnsLeft > 0);
  check("Mystic consumed after use", r2.left.mysticArmed === false);
}

function test_revival_chant() {
  let L = makeFighter("Magic", "Nature", "Power", null, null, null);
  L.hp = 200; L.mana = 10;
  let R = makeFighter("Melee", "Slash", "Fast", null, null, null);
  const revival = realAbility("revival_chant");
  const r = resolveTurnHarness(L, R, revival, dummy(), 1);
  check("Revival Chant heals +500 (capped at max)", r.left.hp === 700, `hp=${r.left.hp}`);
  check("Revival Chant refills Mana to full", r.left.mana === L.maxMana, `mana=${r.left.mana}`);
}

function test_haste_applies_and_cleanse_removes_frozen() {
  let L = makeFighter("Magic", "Fire", "Power", null, null, null);
  const haste = realAbility("haste");
  let r1 = resolveTurnHarness(L, makeFighter("Melee", "Slash", "Fast", null, null, null), haste, dummy(), 1);
  check("Haste sets the buff flag", r1.left.hasteActive === true);

  let L2 = makeFighter("Melee", "Slash", "Power", null, null, null);
  let R2 = makeFighter("Magic", "Water", "Fast", null, null, null);
  R2.frozen = true;
  const cleanse = realAbility("cleanse");
  const r2 = resolveTurnHarness(L2, R2, dummy(), cleanse, 1);
  check("Cleanse removes Frozen (non-volatile) same as any other negative status", r2.right.frozen === false);
}

function test_frozen_and_slow_stack_additively() {
  // The old version of this test read the raw computed speed value straight out of the log
  // ("Left -6") -- but that log line was deliberately removed (it leaked boot-derived speed
  // info to the opponent, a hidden-info violation). Verify the same underlying mechanic
  // indirectly instead: rig speeds so correct (-6) vs buggy-capped (-3) stacking produces a
  // DIFFERENT turn order, and read that off an order-dependent damage tag instead of the log.
  // L: frozen (-3) + slowed (-3) + Power boots (0) + Slash's own basic (speedMod 0) = -6 if
  // additive, -3 if wrongly capped. R: Tank boots (-3) + Heavy Crossbow basic (speedMod -2) =
  // a fixed -5, deliberately BETWEEN -6 and -3 so the two hypotheses disagree on who's faster.
  let L = makeFighter("Melee", "Slash", "Power", null, null, null);
  L.frozen = true;
  L.slowActive = true;
  const slashBasic = realBasic("Slash"); // has tag: power_if_second (+20% power if L acts second)
  let R = makeFighter("Ranged", "HeavyCrossbow", "Tank", null, null, null);
  const hcBasic = realBasic("HeavyCrossbow");
  const r = resolveTurnHarness(L, R, slashBasic, hcBasic, 1);
  const dmgLine = r.turnLog.find((l) => l.startsWith("L:") && l.includes("dmg"));
  const dmgMatch = dmgLine && dmgLine.match(/= (\d+) dmg/);
  const dmg = dmgMatch ? parseInt(dmgMatch[1]) : null;
  // 750 if L correctly acted second (-6 < -5, R faster); 625 if L wrongly acted first (-3 > -5).
  check("Frozen (-3) and Slow (-3) stack additively to -6, not capped at -3 (verified via turn order, not a speed-revealing log line)", dmg === 750, `dmg=${dmg} (750 expected if correct, 625 would mean capped-at-3 bug)`);
}

function test_dead_fighter_cannot_act_second() {
  // A genuine speed tie where the loser of the coin flip is guaranteed to die from the winner's
  // hit -- the loser must NOT still get to deal damage back after being killed.
  let bugSeen = false;
  for (let i = 0; i < 40; i++) {
    let L = makeFighter("Magic", "Water", "Power", null, null, null);
    let R = makeFighter("Magic", "Water", "Power", null, null, null);
    R.hp = 50; // guaranteed one-shot regardless of who goes first
    const waterBasic = realBasic("Water");
    const r = resolveTurnHarness(L, R, waterBasic, waterBasic, 1);
    const leftFirst = r.turnLog.some((l) => l.includes("Left acts first"));
    if (leftFirst && r.left.hp < 1000) bugSeen = true;
  }
  check("A fighter killed by the first mover in a speed tie never lands their own hit (40 trials)", !bugSeen);
}

function test_no_op_does_nothing_and_does_not_crash() {
  const NO_OP = { id: "no_op", name: "already switched", manaCost: 0, effect: "no_op", isBasic: false };
  let L = makeFighter("Magic", "Water", "Power", null, null, null);
  let R = makeFighter("Melee", "Slash", "Fast", null, null, null);
  const slashBasic = realBasic("Slash");
  const r = resolveTurnHarness(L, R, NO_OP, slashBasic, 1);
  check("no_op deals no damage and doesn't crash", r.left.hp < 1000 && !r.turnLog.some((l) => l.includes("NaN")), `hp=${r.left.hp}`);
  check("no_op side (R here, as defender) unaffected", r.right.hp === 1000);
}

function test_taunt_as_raw_attack_for_switch_interception() {
  // Switching orchestration strips Taunt's `effect` field to make it resolve as a plain
  // attack (bypassing the "not implemented" placeholder) -- this is the building block that
  // makes Taunt's Pursuit-style interception of a switch possible. Confirms it still computes
  // real damage via the normal formula once `effect` is cleared.
  const taunt = realAbility("taunt");
  const tauntRaw = { ...taunt, effect: undefined };
  let L = makeFighter("Wark", "Wark", "Power", null, null, null);
  let R = makeFighter("Melee", "Slash", "Fast", null, null, null);
  const r = resolveTurnHarness(L, R, tauntRaw, dummy(), 1);
  check("Taunt-as-raw-attack deals real damage (not the placeholder 0)", r.right.hp < 1000, `hp=${r.right.hp}`);
}

function test_toxin_is_stall_specific_not_hyperoffense_or_tempo() {
  // Tests each playstyle's weight table directly (see the sibling Tempo/Slow test above for why
  // boots-based identity detection on randomTeam() output stopped being safe once Chip started
  // sharing Power boots with Tempo). Chip is ALSO a legitimate Toxin-favoring archetype by
  // design (its whole identity is attrition/DoT), so this now checks Stall+Chip vs
  // Hyperoffense+Tempo rather than "Stall vs everyone else."
  function toxinRate(playstyleName, aff, trials = 3000) { // enough trials that the 0.25 line is ~7 standard deviations from the true rates (Stall ~0.31): not a coin flip
    let count = 0;
    for (let i = 0; i < trials; i++) {
      if (randomSetupSlotForAffWithPlaystyle(aff, PLAYSTYLES[playstyleName]).slot4 === "toxin") count++;
    }
    return count / trials;
  }
  const stallRate = toxinRate("Stall", "Water");
  const chipRate = toxinRate("Chip", "Fire");
  const hyperRate = toxinRate("Hyperoffense", "Smash");
  const tempoRate = toxinRate("Tempo", "Bow");
  check("Stall favors Toxin well above baseline", stallRate > 0.25, `rate=${stallRate.toFixed(2)}`);
  check("Chip favors Toxin well above baseline (its core attrition tool)", chipRate > 0.25, `rate=${chipRate.toFixed(2)}`);
  check("Hyperoffense does not specially favor Toxin", hyperRate < 0.25, `rate=${hyperRate.toFixed(2)}`);
  check("Tempo does not specially favor Toxin", tempoRate < 0.25, `rate=${tempoRate.toFixed(2)}`);
}

function test_ai_revival_chant_scales_with_actual_need_not_flat_value() {
  const revivalChant = { id: "revival_chant", name: "Revival Chant", manaCost: 0, effect: "revival_chant", isBasic: false, usedUp: false };
  {
    let R = makeFighter("Wark", "Wark", "Tank", null, null, "revival_chant");
    let L = makeFighter("Melee", "Slash", "Power", null, null, null);
    const candidates = scoreAiCandidates(R, [R], L, initAiKnowledge()[0], [], revivalChant, []);
    check("Revival Chant at full HP/Mana scores near zero, not a flat high value", candidates[0].score < 20, `score=${candidates[0].score}`);
  }
  {
    let R = makeFighter("Wark", "Wark", "Tank", null, null, "revival_chant");
    R.hp = 200;
    let L = makeFighter("Melee", "Slash", "Power", null, null, null);
    const candidates = scoreAiCandidates(R, [R], L, initAiKnowledge()[0], [], revivalChant, []);
    check("Revival Chant at low HP scores highly, reflecting the real 500 HP it restores", candidates[0].score >= 500, `score=${candidates[0].score}`);
  }
}

function test_ai_never_reattempts_protect_the_turn_after_it_was_used() {
  let R = makeFighter("Wark", "Wark", "Tank", null, null, null);
  R.protectLastTurn = true;
  let L = makeFighter("Melee", "Slash", "Power", null, null, null);
  const protectMove = { id: "protect", name: "Protect", manaCost: 25, effect: "protect", isBasic: false, priority: true };
  const candidates = scoreAiCandidates(R, [R], L, initAiKnowledge()[0], [protectMove], null, []);
  check("Protect scores zero the turn immediately after being used (guaranteed to fail)", candidates[0].score === 0, `score=${candidates[0].score}`);
}

function test_toxin_deals_exact_true_damage_ignoring_defense() {
  const toxin = { ...GENERIC_ABILITIES.find((a) => a.id === "toxin"), isBasic: false };
  const NO_OP = { id: "no_op", name: "no_op", manaCost: 0, effect: "no_op", isBasic: false };
  // Wark on Tank boots: highest-defense combination in the game (140 base x 1.1 boots = 154).
  let L = makeFighter("Wark", "Wark", "Tank", null, null, null);
  let R = makeFighter("Melee", "Slash", "Power", null, null, null);
  const r = resolveTurnHarness(L, R, NO_OP, toxin, 1);
  check("Toxin correctly applies", r.left.toxinActive === true);
  check("Toxin deals EXACTLY 100 true damage even against the highest-Defense combination in the game", r.left.hp === 900, `hp=${r.left.hp}`);
}

function test_toxin_persists_without_reapplication_and_cleanse_removes_it() {
  const toxin = { ...GENERIC_ABILITIES.find((a) => a.id === "toxin"), isBasic: false };
  const cleanse = { ...GENERIC_ABILITIES.find((a) => a.id === "cleanse"), isBasic: false };
  const NO_OP = { id: "no_op", name: "no_op", manaCost: 0, effect: "no_op", isBasic: false };
  let L = makeFighter("Wark", "Wark", "Tank", null, null, null);
  let R = makeFighter("Melee", "Slash", "Power", null, null, null);
  let r = resolveTurnHarness(L, R, NO_OP, toxin, 1);
  for (let i = 2; i <= 4; i++) r = resolveTurnHarness(r.left, r.right, NO_OP, NO_OP, i);
  check("Toxin ticks every turn without needing reapplication (4 turns, 400 total)", r.left.hp === 600, `hp=${r.left.hp}`);
  r = resolveTurnHarness(r.left, r.right, cleanse, NO_OP, 5);
  check("Cleanse removes Toxin", r.left.toxinActive === false);
  const hpBefore = r.left.hp;
  r = resolveTurnHarness(r.left, r.right, NO_OP, NO_OP, 6);
  check("Toxin no longer ticks after being Cleansed", r.left.hp === hpBefore);
}

function test_toxin_is_non_volatile_through_a_real_switch() {
  const toxin = { id: "toxin", name: "Toxin", manaCost: 25, effect: "toxin", isBasic: false };
  const NO_OP = { id: "no_op", name: "no_op", manaCost: 0, effect: "no_op", isBasic: false };
  let teamL = [makeFighter("Wark", "Wark", "Tank", null, null, null), makeFighter("Magic", "Water", "Power", null, null, null)];
  let teamR = [makeFighter("Melee", "Slash", "Power", null, null, null)];
  let r = resolveTeamTurn({ teamL, activeL: 0, teamR, activeR: 0 }, NO_OP, toxin, 1);
  check("Toxin applied to the active fighter", r.teamL[0].toxinActive === true && r.teamL[0].hp === 900);

  r = resolveTeamTurn({ teamL: r.teamL, activeL: r.activeL, teamR: r.teamR, activeR: r.activeR }, { kind: "switch", targetIndex: 1 }, NO_OP, 2);
  check("Toxin condition persists on the benched fighter after switching out (non-volatile)", r.teamL[0].toxinActive === true && r.teamL[0].hp === 900);

  r = resolveTeamTurn({ teamL: r.teamL, activeL: r.activeL, teamR: r.teamR, activeR: r.activeR }, NO_OP, NO_OP, 3);
  check("The newly-active (non-toxined) fighter takes no Toxin damage", r.teamL[r.activeL].hp === 1000);

  r = resolveTeamTurn({ teamL: r.teamL, activeL: r.activeL, teamR: r.teamR, activeR: r.activeR }, { kind: "switch", targetIndex: 0 }, NO_OP, 4);
  check("Toxin resumes ticking immediately on switching back in (no grace period, consistent with burn's cast-turn precedent)", r.teamL[r.activeL].hp === 800, `hp=${r.teamL[r.activeL].hp}`);
}

// Rules 2 (game/scenario.js CURRENT_RULES): switching out clears volatile statuses -- buffs and
// debuffs alike -- keeps the non-volatile ones, and ends a grapple for both fighters. Rules 1 (how
// battles saved before this were fought, and still replay) clears nothing.
function test_switching_out_clears_volatile_statuses() {
  const NO_OP = { id: "no_op", name: "no_op", manaCost: 0, effect: "no_op", isBasic: false };
  const { VOLATILE_STATUS_KEYS } = require("../game/scenario.js");
  // burnTurnsLeft is numeric (a count, not a flag) -- "loaded" gives it a real in-progress value
  // (paired with burnPerTurn) instead of `true`, and every check below treats it as 0/nonzero
  // rather than false/true, same as the real reset in scenario.js's leaveField does.
  const onVal = (k) => (k === "burnTurnsLeft" ? 3 : true);
  const offVal = (k) => (k === "burnTurnsLeft" ? 0 : false);
  const loaded = () => {
    const f = makeFighter("Magic", "Water", "Power", null, null, null);
    for (const k of VOLATILE_STATUS_KEYS) f[k] = onVal(k);
    f.burnPerTurn = 50;
    f.frozen = true; f.stunnedActive = true; f.toxinActive = true;
    return f;
  };
  const setup = () => ({
    teamL: [loaded(), makeFighter("Magic", "Fire", "Power", null, null, null)], activeL: 0,
    teamR: [{ ...makeFighter("Melee", "Slash", "Power", null, null, null), grappleActive: true }], activeR: 0,
  });
  let r = resolveTeamTurn(setup(), { kind: "switch", targetIndex: 1 }, NO_OP, 1);
  const benched = r.teamL[0];
  check("switching out clears every volatile status (buffs, debuffs, and a burn in progress)",
    VOLATILE_STATUS_KEYS.every((k) => benched[k] === offVal(k)) && benched.burnPerTurn === 0,
    VOLATILE_STATUS_KEYS.filter((k) => benched[k] !== offVal(k)).join(","));
  check("switching out keeps Frozen, Stunned and Toxin (non-volatile)", benched.frozen && benched.stunnedActive && benched.toxinActive);
  check("a grapple ends for the opponent too when one side switches out", r.teamR[0].grappleActive === false);

  r = resolveTeamTurn(setup(), { kind: "switch", targetIndex: 1 }, NO_OP, 1, undefined, undefined, 1);
  check("rules 1 (old battles' replays) clears nothing on a switch", VOLATILE_STATUS_KEYS.every((k) => r.teamL[0][k] === onVal(k)) && r.teamR[0].grappleActive === true);

  const both = setup(); both.teamR.push(makeFighter("Melee", "Stab", "Power", null, null, null));
  r = resolveTeamTurn(both, { kind: "switch", targetIndex: 1 }, { kind: "switch", targetIndex: 1 }, 1);
  check("both sides switching: each outgoing fighter is cleared", VOLATILE_STATUS_KEYS.every((k) => r.teamL[0][k] === offVal(k)) && r.teamR[0].grappleActive === false);

  const staying = setup();
  r = resolveTeamTurn(staying, NO_OP, NO_OP, 1);
  check("a fighter that stays in keeps its volatile statuses", r.teamL[0].berserkActive === true && r.teamL[0].chilled === true);
}

function test_protect_blocks_toxin_slow_and_purge() {
  const protect = { id: "protect", name: "Protect", manaCost: 25, effect: "protect", isBasic: false, priority: true };
  const cases = [
    ["toxin", "toxinActive"],
    ["slow", "slowActive"],
  ];
  for (const [effect, flag] of cases) {
    let L = makeFighter("Magic", "Water", "Power", null, null, null);
    let R = makeFighter("Melee", "Slash", "Fast", null, null, null);
    const move = { id: effect, name: effect, effect, isBasic: false };
    const r = resolveTurnHarness(L, R, protect, move, 1);
    check(`Protect blocks ${effect}`, r.left[flag] === false, `log=${r.turnLog.filter((l) => l.startsWith("R:")).join(" | ")}`);
  }
  let L2 = makeFighter("Magic", "Water", "Power", null, null, null);
  let R2 = makeFighter("Melee", "Slash", "Fast", null, null, null);
  L2.hasteActive = true;
  const purge = { id: "purge", name: "Purge", effect: "purge", isBasic: false };
  const r2 = resolveTurnHarness(L2, R2, protect, purge, 1);
  check("Protect blocks Purge", r2.left.hasteActive === true, `log=${r2.turnLog.filter((l) => l.startsWith("R:")).join(" | ")}`);
}

function test_protect_blocks_status_side_effects_of_a_blocked_attack() {
  // Deeper bug found alongside the explicit Toxin/Slow/Purge fix: Hamstring, Stunning Blow, and
  // Frostbind's status side-effects (and Ignite/Mystic's burn-setting) were applying
  // unconditionally even when resolveAttack's own Protect check had already zeroed the damage --
  // riding along on damage resolution while ignoring that resolution's "blocked" outcome.
  const protect = { id: "protect", name: "Protect", manaCost: 25, effect: "protect", isBasic: false, priority: true };
  let L1 = makeFighter("Magic", "Water", "Power", null, null, null);
  let R1 = makeFighter("Ranged", "LightCrossbow", "Fast", null, null, null);
  const hamstring = { id: "hamstring", name: "Hamstring", power: 90, effect: "hamstring", isBasic: false, powerPenaltyPct: 0.25 };
  const r1 = resolveTurnHarness(L1, R1, protect, hamstring, 1);
  check("A blocked Hamstring does not apply its debuff either", r1.left.hamstrungActive === false);

  let L3 = makeFighter("Magic", "Water", "Power", null, null, null);
  let R3 = makeFighter("Magic", "Water", "Fast", null, null, null);
  const frostbind = { id: "frostbind", name: "Frostbind", power: 90, effect: "frostbind", isBasic: false };
  const r3 = resolveTurnHarness(L3, R3, protect, frostbind, 1);
  check("A blocked Frostbind does not apply Chill either", r3.left.chilled === false);

  let L4 = makeFighter("Melee", "Smash", "Power", null, null, null);
  let R4 = makeFighter("Melee", "Slash", "Fast", null, null, null);
  const stunningBlow = { id: "stunning_blow", name: "Stunning Blow", power: 100, effect: "stunning_blow", isBasic: false };
  const r4 = resolveTurnHarness(L4, R4, protect, stunningBlow, 1);
  check("A blocked Stunning Blow does not apply its stun either", r4.left.stunnedActive === false);
}

function test_blocked_attack_does_not_consume_primed_vampirism_or_mystic() {
  const protect = { id: "protect", name: "Protect", manaCost: 25, effect: "protect", isBasic: false, priority: true };
  let L = makeFighter("Magic", "Water", "Power", null, null, null);
  let R = makeFighter("Melee", "Slash", "Fast", null, null, null);
  R.vampirismPending = true;
  const slashBasic = { id: "basic_own", power: 100, speedMod: 0, isBasic: true, aff: "Slash" };
  const r = resolveTurnHarness(L, R, protect, slashBasic, 1);
  check("An attack blocked by Protect does not consume the attacker's primed Vampirism", r.right.vampirismPending === true);
}

function test_grapple_respects_protect_and_checks_opponent_state_too() {
  // Found via rule_consistency_checker.js: Grapple mutually debuffs both fighters, but the
  // opponent's half should be blockable by Protect (the caster's own self-inflicted debuff
  // isn't something Protect can block, since that's self-imposed) -- and the "already active"
  // guard only checked the caster's own flag, missing the case where only the OPPONENT is
  // already grappled (e.g. after a switch), where recasting only self-harms for no benefit.
  const protect = { id: "protect", name: "Protect", manaCost: 25, effect: "protect", isBasic: false, priority: true };
  const grapple = { id: "grapple", name: "Grapple", effect: "grapple", isBasic: false };
  let L = makeFighter("Wark", "Wark", "Tank", null, null, null);
  let R = makeFighter("Melee", "Slash", "Fast", null, null, null);
  const r = resolveTurnHarness(L, R, grapple, protect, 1);
  check("Grapple's effect on a Protected opponent is blocked", r.right.grappleActive === false);
  check("The caster still takes their own self-inflicted Grapple debuff even when the opponent is Protected", r.left.grappleActive === true);

  let R2 = makeFighter("Wark", "Wark", "Tank", null, null, null);
  let L2 = makeFighter("Melee", "Slash", "Power", null, null, null);
  L2.grappleActive = true; // only the OPPONENT is already grappled, caster is not
  const candidates = scoreAiCandidates(R2, [R2], L2, initAiKnowledge()[0], [grapple], null, []);
  check("Grapple scores zero when the opponent is already grappled, even if the caster isn't", candidates[0].score === 0, `score=${candidates[0].score}`);
}

function test_slow_vampirism_grapple_have_already_active_guards() {
  // Found via ai_decision_audit.js at scale: Slow, Vampirism, and Grapple are all pure
  // status-application moves with no damage component and a boolean flag that doesn't stack --
  // exactly Brace's bug pattern -- but had no guard at all. Slow alone was reapplied to an
  // already-Slowed opponent in ~9% of a 10,000-battle sample before this fix.
  let R = makeFighter("Ranged", "Bow", "Power", null, null, null);
  let L = makeFighter("Melee", "Slash", "Power", null, null, null);
  L.slowActive = true;
  const slowMove = { id: "slow", name: "Slow", manaCost: 25, effect: "slow", isBasic: false };
  const slowCandidates = scoreAiCandidates(R, [R], L, initAiKnowledge()[0], [slowMove], null, []);
  check("Slow scores zero when the opponent is already Slowed", slowCandidates[0].score === 0, `score=${slowCandidates[0].score}`);

  let R2 = makeFighter("Melee", "Stab", "Power", null, null, null);
  R2.vampirismPending = true;
  let L2 = makeFighter("Melee", "Slash", "Power", null, null, null);
  const vampMove = { id: "vampirism", name: "Vampirism", manaCost: 30, effect: "vampirism", isBasic: false };
  const vampCandidates = scoreAiCandidates(R2, [R2], L2, initAiKnowledge()[0], [vampMove], null, []);
  check("Vampirism scores zero when already pending", vampCandidates[0].score === 0, `score=${vampCandidates[0].score}`);

  let R3 = makeFighter("Wark", "Wark", "Tank", null, null, null);
  R3.grappleActive = true;
  let L3 = makeFighter("Melee", "Slash", "Power", null, null, null);
  const grappleMove = { id: "grapple", name: "Grapple", manaCost: 25, effect: "grapple", isBasic: false };
  const grappleCandidates = scoreAiCandidates(R3, [R3], L3, initAiKnowledge()[0], [grappleMove], null, []);
  check("Grapple scores zero when the caster is already Grappled", grappleCandidates[0].score === 0, `score=${grappleCandidates[0].score}`);
}

function test_preservation_discount_never_applies_with_an_open_vampirism_or_mystic_window() {
  // Found via ai_decision_audit.js: the preserve-the-counter discount was applying to an attack
  // even when that fighter had a pending Vampirism/Mystic window, meaning the discount was
  // throwing away an already-invested prior turn's setup as an unintended side effect -- in 6 of
  // 8 sampled real cases the discount alone was enough to let a flat-value utility move win
  // instead of the attack that would have consumed the primed window.
  const natureBasic = { id: "basic_own", name: "Nature Basic", power: 80, isBasic: true, aff: "Nature", tag: "lifesteal_pct", tagValue: 0.5 };
  let nature = makeFighter("Magic", "Nature", "Power", null, null, null);
  nature.mysticArmed = true;
  let oppActive = makeFighter("Ranged", "LightCrossbow", "Power", null, null, null);
  let oppBenchedSmash = makeFighter("Melee", "Smash", "Power", null, null, null);
  const candidates = scoreAiCandidates(nature, [nature], oppActive, initAiKnowledge()[0], [natureBasic], null, [], [oppActive, oppBenchedSmash]);
  check("A Mystic-armed attack is never discounted for preservation, even against a fighter that hard-counters something else on the bench", candidates[0].reason.includes("discounted") === false, candidates[0].reason);
}

function test_brace_has_already_armed_guard() {
  let R = makeFighter("Ranged", "HeavyCrossbow", "Power", null, null, null);
  R.braceArmed = true;
  let L = makeFighter("Melee", "Slash", "Power", null, null, null);
  const braceMove = { id: "brace", name: "Brace", manaCost: 25, effect: "brace", isBasic: false };
  const candidates = scoreAiCandidates(R, [R], L, initAiKnowledge()[0], [braceMove], null, []);
  check("Brace scores zero when already armed (found via ai_decision_audit.js -- was missing the guard every other reusable buff has)", candidates[0].score === 0, `score=${candidates[0].score}`);
}

function test_protected_this_turn_and_no_heal_this_turn_do_not_leak_into_next_turn() {
  // Found via ai_decision_audit.js: protectedThisTurn/noHealThisTurn were only ever reset at the
  // TOP of resolveTurn's working copy, never cleared in the state actually returned/stored --
  // so a fighter who successfully Protected (or was denied healing via Pestilent Shot) carried
  // that flag into the next turn's PRE-resolution state, which the AI's scoring function reads
  // before that turn's actions are even chosen. That made resolveAttack's protectedThisTurn
  // short-circuit (damage: 0) fire based on stale information, silently zeroing every damaging
  // move's score the turn after a successful Protect.
  let L = makeFighter("Magic", "Water", "Power", null, null, null);
  let R = makeFighter("Melee", "Slash", "Fast", null, null, null);
  const protect = { id: "protect", name: "Protect", manaCost: 25, effect: "protect", isBasic: false, priority: true };
  const slashBasic = { id: "basic_own", power: 100, speedMod: 0, isBasic: true, aff: "Slash" };
  const r1 = resolveTurnHarness(L, R, protect, slashBasic, 1);
  check("protectedThisTurn is reset to false in the state returned after a successful Protect (not left stale for next turn)", r1.left.protectedThisTurn === false);
  check("protectLastTurn (the field actually meant to persist) is still correctly true", r1.left.protectLastTurn === true);

  const pest = { id: "pestilent_shot", power: 80, effect: "pestilent_shot", isBasic: false };
  const dummy = { id: "basic_own", name: "dummy", manaCost: 0, effect: "no_op", isBasic: false };
  let L2 = makeFighter("Ranged", "HeavyCrossbow", "Fast", null, null, null);
  let R2 = makeFighter("Magic", "Nature", "Power", null, null, null);
  const r2 = resolveTurnHarness(L2, R2, pest, dummy, 1);
  check("noHealThisTurn is reset to false in the state returned after Pestilent Shot lands (not left stale for next turn)", r2.right.noHealThisTurn === false);
}

function test_preserve_the_counter_flips_toward_switching_when_a_good_alternative_exists() {
  // The preservation discount only earns its keep if it actually routes to switching -- an
  // earlier version discounted the attack unconditionally whenever a benched hard-counter
  // existed, which could let some OTHER passive, non-protective move (Haste, Cleanse) win
  // instead of either a real attack or an escape. Neither of those blocks the incoming hit, so
  // the fighter took the same damage regardless, just without dealing any back -- strictly worse
  // than attacking, not preservation. Fixed: the discount now only applies if switching, given
  // its own reduced opportunity cost, would ACTUALLY beat the attack at full undiscounted value.
  // That makes the window much narrower than before -- this needs a genuinely marginal matchup
  // (a weak attack option, a real but modest matchup swing) to demonstrate, not just any
  // hard-countered bench threat.
  const weakBasic = { id: "basic_own", name: "HeavyCrossbow Basic", power: 60, isBasic: true, aff: "HeavyCrossbow" };
  const switches = [{ id: "switch_1", targetIndex: 1, isSwitch: true, dead: false }];
  let me = makeFighter("Ranged", "HeavyCrossbow", "Power", null, null, null);
  let benchSlash = makeFighter("Melee", "Slash", "Power", null, null, null);
  let oppActive = makeFighter("Ranged", "Bow", "Power", null, null, null);
  let oppBenchedWater = makeFighter("Magic", "Water", "Power", null, null, null);

  const before = scoreAiCandidates(me, [me, benchSlash], oppActive, initAiKnowledge()[0], [weakBasic], null, switches);
  check("Without knowing about the benched hard-countered threat, the marginal attack still wins", before[0].name === "HeavyCrossbow Basic");

  const after = scoreAiCandidates(me, [me, benchSlash], oppActive, initAiKnowledge()[0], [weakBasic], null, switches, [oppActive, oppBenchedWater]);
  check("In a genuinely marginal matchup, knowing about the benched threat correctly flips toward switching", after[0].name !== "HeavyCrossbow Basic", after.map((c) => `${c.name}=${Math.round(c.score)}`).join(", "));
}

function test_preserve_the_counter_never_discounts_when_switching_would_still_lose() {
  // The core of the fix: a strong attack facing only a bad switch option must NOT be discounted
  // down to let some unrelated passive move win -- that would take the same incoming damage
  // with none dealt back, which protects nothing.
  const natureBasic = { id: "basic_own", name: "Nature Basic", power: 80, isBasic: true, aff: "Nature", tag: "lifesteal_pct", tagValue: 0.5 };
  const switches = [{ id: "switch_1", targetIndex: 1, isSwitch: true, dead: false }];
  let nature = makeFighter("Magic", "Nature", "Power", null, null, null);
  let benchWark = makeFighter("Wark", "Wark", "Tank", null, null, null); // weak, costly switch
  let oppActive = makeFighter("Ranged", "HeavyCrossbow", "Power", null, null, null);
  let oppBenchedSmash = makeFighter("Melee", "Smash", "Power", null, null, null);
  const result = scoreAiCandidates(nature, [nature, benchWark], oppActive, initAiKnowledge()[0], [natureBasic], null, switches, [oppActive, oppBenchedSmash]);
  check("Nature Basic is not discounted when the only switch available would clearly lose value", result[0].name === "Nature Basic" && result[0].score > 150, result.map((c) => `${c.name}=${Math.round(c.score)}`).join(", "));
}



function test_preserve_the_counter_never_forces_a_bad_switch() {
  const natureBasic = { id: "basic_own", name: "Nature Basic", power: 80, isBasic: true, aff: "Nature", tag: "lifesteal_pct", tagValue: 0.5 };
  const switches = [{ id: "switch_1", targetIndex: 1, isSwitch: true, dead: false }];
  let nature = makeFighter("Magic", "Nature", "Power", null, null, null);
  let benchWark = makeFighter("Wark", "Wark", "Tank", null, null, null); // no better matchup than staying
  let oppActive = makeFighter("Ranged", "HeavyCrossbow", "Power", null, null, null);
  let oppBenchedSmash = makeFighter("Melee", "Smash", "Power", null, null, null);
  const result = scoreAiCandidates(nature, [nature, benchWark], oppActive, initAiKnowledge()[0], [natureBasic], null, switches, [oppActive, oppBenchedSmash]);
  check("Preservation discount never forces a switch to a genuinely worse option", result[0].name === "Nature Basic", result.map((c) => `${c.name}=${Math.round(c.score)}`).join(", "));
}

function test_preserve_the_counter_never_discounts_a_lethal_hit() {
  const natureBasic = { id: "basic_own", name: "Nature Basic", power: 80, isBasic: true, aff: "Nature", tag: "lifesteal_pct", tagValue: 0.5 };
  const switches = [{ id: "switch_1", targetIndex: 1, isSwitch: true, dead: false }];
  let nature = makeFighter("Magic", "Nature", "Power", null, null, null);
  let benchStab = makeFighter("Melee", "Stab", "Power", null, null, null);
  let oppActive = makeFighter("Ranged", "LightCrossbow", "Power", null, null, null);
  oppActive.hp = 50; // trivially lethal this turn
  let oppBenchedSmash = makeFighter("Melee", "Smash", "Power", null, null, null);
  const result = scoreAiCandidates(nature, [nature, benchStab], oppActive, initAiKnowledge()[0], [natureBasic], null, switches, [oppActive, oppBenchedSmash]);
  check("A lethal hit is always taken, never discounted for preservation", result[0].name === "Nature Basic" && result[0].score > 4000, result.map((c) => `${c.name}=${Math.round(c.score)}`).join(", "));
}

function test_best_defensive_completion_achieves_full_coverage() {
  // Given 2 of Stall's 3 possible anchor affinities locked, the best completion of the
  // remaining 3 slots should achieve full coverage against all 9 real threats -- regardless of
  // which 2 anchors happen to be locked, including the case where one of them is Wark (which
  // contributes nothing itself, since it doesn't participate in the chart at all).
  const AAffinityBeats = {
    Water: ["Fire", "Slash"], Fire: ["Nature", "Stab"], Nature: ["Water", "Smash"],
    Slash: ["Stab", "HeavyCrossbow"], Stab: ["Smash", "LightCrossbow"], Smash: ["Slash", "Bow"],
    Bow: ["HeavyCrossbow", "Nature"], LightCrossbow: ["Bow", "Fire"], HeavyCrossbow: ["LightCrossbow", "Water"],
  };
  function coverage(affs) {
    const threats = Object.keys(AAffinityBeats);
    let covered = 0;
    for (const t of threats) {
      const anyResists = affs.some((m) => !(AAffinityBeats[t] || []).includes(m));
      if (anyResists) covered++;
    }
    return covered;
  }
  for (const locked of [["Nature", "Water"], ["Water", "Wark"], ["Nature", "Wark"]]) {
    const extra = bestDefensiveCompletion(locked, 3);
    const full = [...locked, ...extra];
    check(`Locking ${locked.join("+")} still achieves full 9/9 defensive coverage via the best completion`, coverage(full) === 9, `got ${coverage(full)}, completion=${extra.join(",")}`);
  }
}

function test_balanced_cores_computed_correctly() {
  const cores = computeBalancedCores();
  check("computeBalancedCores finds exactly the 27 verified balanced cores", cores.length === 27, `found ${cores.length}`);
  const hasWaterFireNature = cores.some((c) => [...c].sort().join(",") === ["Fire", "Nature", "Water"].sort().join(","));
  check("Water/Fire/Nature (the whole Magic class) is correctly identified as a valid core", hasWaterFireNature);
  const allExcludeWark = cores.every((c) => !c.includes("Wark"));
  check("Wark never appears in a computed core (it doesn't participate in the affinity chart)", allExcludeWark);
}

function test_random_team_legality_across_many_trials() {
  let dupFound = false, missingClassFound = false, bootsNotUniform = false;
  const N = 200;
  for (let i = 0; i < N; i++) {
    const team = randomTeam();
    const affs = team.map((f) => f.aff);
    if (new Set(affs).size !== affs.length) dupFound = true;
    const classes = new Set(team.map((f) => f.cls));
    if (!classes.has("Magic") || !classes.has("Melee") || !classes.has("Ranged")) missingClassFound = true;
    if (new Set(team.map((f) => f.boots)).size !== 1) bootsNotUniform = true; // boots are fully deterministic per playstyle
  }
  check(`Random teams never have a duplicate affinity (${N} trials)`, !dupFound);
  check(`Random teams always include Magic, Melee, and Ranged (${N} trials)`, !missingClassFound);
  check(`All 5 fighters on a random team always share the same boots (playstyle-deterministic, ${N} trials)`, !bootsNotUniform);
}

function test_random_team_playstyle_weighting_is_strong_not_marginal() {
  // Tests each playstyle's weight table directly (bypassing randomTeam()'s boots-based identity,
  // which stopped being reliable once Tempo and Chip started sharing Power boots -- two
  // playstyles can share boots without sharing identity, so boots was never a safe proxy to
  // begin with). Confirms Slow genuinely dominates Tempo's slot4 pick, not just nudges it.
  let count = 0;
  const trials = 300;
  for (let i = 0; i < trials; i++) {
    const slot = randomSetupSlotForAffWithPlaystyle("Bow", PLAYSTYLES.Tempo);
    if (slot.slot4 === "slow") count++;
  }
  const rate = count / trials;
  check("Slow appears on Tempo's Bow fighters at a rate far above baseline chance (>50%, vs ~20% if unweighted)", rate > 0.5, `rate=${rate.toFixed(2)} (${count}/${trials})`);
}

function test_ai_ko_detection_beats_a_buff() {
  let R = makeFighter("Melee", "Smash", "Power", null, null, null);
  let L = makeFighter("Ranged", "Bow", "Power", null, null, null);
  L.hp = 50; // guaranteed one-shot from a real hit
  const moves = [
    { ...BASICS.Smash, id: "basic_own", isBasic: true, aff: "Smash" },
    { id: "berserk", name: "Berserk", manaCost: 30, effect: "berserk", isBasic: false },
  ];
  const candidates = scoreAiCandidates(R, [R], L, initAiKnowledge()[0], moves, null, []);
  check("AI detects a lethal hit and prioritizes it over a non-lethal buff", candidates[0].id === "basic_own" && candidates[0].reason.includes("lethal"), JSON.stringify(candidates));
}

function test_ai_boots_belief_converges_to_truth() {
  // Opponent secretly has Tank boots (-3 speed, known-speed-minus-boots is 0 every observed
  // turn). Our own speed is a fixed 0. True order: opponent is always slower, never goes first.
  let belief = { Fast: 1 / 3, Power: 1 / 3, Tank: 1 / 3 };
  for (let i = 0; i < 6; i++) belief = updateBootsBelief(belief, 0, 0, false);
  check("Fast (which would require the opponent to go first) is eliminated immediately", belief.Fast === 0);
  check("Tank (the true value) converges toward certainty after repeated consistent observations", belief.Tank > 0.95, `Tank=${belief.Tank}`);
  check("Power (only explainable by an increasingly improbable coin-flip streak) shrinks but never hits exactly zero", belief.Power > 0 && belief.Power < 0.05, `Power=${belief.Power}`);
}

function test_ai_ability_observation_is_sticky_and_specific() {
  const oppFighter = { slot3Id: "self_heal", slot4Id: "cleanse", specialId: "mystic" };
  let knowledge = { knownSlot3: false, knownSlot4: false, knownSpecial: false };
  knowledge = updateAbilityKnowledge(knowledge, oppFighter, "self_heal");
  check("Observing Slot 3 in use marks it known", knowledge.knownSlot3 === true);
  check("An unrelated action doesn't falsely mark anything known", knowledge.knownSlot4 === false && knowledge.knownSpecial === false);
  knowledge = updateAbilityKnowledge(knowledge, oppFighter, "basic_own");
  check("A basic attack (not a Slot 3/4/Special ability) marks nothing new", knowledge.knownSlot4 === false && knowledge.knownSpecial === false);
}

function test_ai_riposte_valued_by_actual_whiff_condition() {
  // Riposte's entire damage (not just a bonus) is gated on being hit super-effectively THIS
  // turn -- a naive resolveAttack call has no idea about that and would overvalue it always.
  const riposte = { id: "riposte", name: "Riposte", manaCost: 30, power: 200, effect: "riposte", isBasic: false };
  {
    // Bow does not beat Slash per the chart -- Riposte should be undervalued (expected whiff).
    let R = makeFighter("Melee", "Slash", "Power", null, null, null);
    let L = makeFighter("Ranged", "Bow", "Power", null, null, null);
    const candidates = scoreAiCandidates(R, [R], L, initAiKnowledge()[0], [riposte], null, []);
    check("Riposte is scored low when the opponent's affinity doesn't beat mine (expected whiff)", candidates[0].score <= 50 && candidates[0].reason.includes("whiff"), JSON.stringify(candidates));
  }
  {
    // Water DOES beat Slash -- Riposte should score as a real, likely-to-connect hit.
    let R = makeFighter("Melee", "Slash", "Power", null, null, null);
    let L = makeFighter("Magic", "Water", "Power", null, null, null);
    const candidates = scoreAiCandidates(R, [R], L, initAiKnowledge()[0], [riposte], null, []);
    check("Riposte is scored as a real hit when the opponent's affinity DOES beat mine", candidates[0].score > 100 && candidates[0].reason.includes("likely to fire"), JSON.stringify(candidates));
  }
  {
    // Ranking check: a likely-whiff Riposte should lose to a genuinely reliable attack.
    let R = makeFighter("Melee", "Slash", "Power", null, null, null);
    let L = makeFighter("Ranged", "Bow", "Power", null, null, null);
    const slashBasic = { ...BASICS.Slash, id: "basic_own", isBasic: true, aff: "Slash" };
    const candidates = scoreAiCandidates(R, [R], L, initAiKnowledge()[0], [slashBasic, riposte], null, []);
    check("AI correctly prefers a reliable attack over a likely-whiff Riposte", candidates[0].id === "basic_own", JSON.stringify(candidates));
  }
}

function test_ai_burn_scoring_accounts_for_overwrite_not_stack() {
  // burnTurnsLeft is a flat OVERWRITE to 3 on a new burn application, not additive -- hitting an
  // already-burning target with Ignite (or any hit while Mystic is armed) doesn't stack a fresh
  // 3 turns on top, it cuts short whatever was already ticking and replaces it. The AI should
  // credit only the NET gain over what was already pending, not the full new total every time.
  const ignite = { id: "ignite", name: "Ignite", manaCost: 40, power: 160, effect: "ignite", isBasic: false };
  {
    let R = makeFighter("Magic", "Fire", "Power", null, null, null);
    let L = makeFighter("Magic", "Nature", "Power", null, null, null);
    const candidates = scoreAiCandidates(R, [R], L, initAiKnowledge()[0], [ignite], null, []);
    check("A target with no existing burn gets full credit for a new Ignite", candidates[0].score > 0 && !candidates[0].reason.includes("overwrites"), JSON.stringify(candidates));
  }
  {
    let R = makeFighter("Magic", "Fire", "Power", null, null, null);
    let L = makeFighter("Magic", "Nature", "Power", null, null, null);
    L.burnTurnsLeft = 2; L.burnPerTurn = 200; // 400 already pending
    const candidates = scoreAiCandidates(R, [R], L, initAiKnowledge()[0], [ignite], null, []);
    check("Re-applying Ignite on an already-burning target is credited at the NET value, not the full new total", candidates[0].score < 783 && candidates[0].reason.includes("overwrites"), JSON.stringify(candidates));
  }
  {
    // Weak new hit into a strong existing burn should be recognized as a genuinely bad idea.
    let R = makeFighter("Magic", "Fire", "Power", null, null, null);
    let L = makeFighter("Magic", "Water", "Power", null, null, null); // Water resists Fire
    L.burnTurnsLeft = 3; L.burnPerTurn = 300; // 900 already pending
    const candidates = scoreAiCandidates(R, [R], L, initAiKnowledge()[0], [ignite], null, []);
    check("Overwriting a strong existing burn with a weak new hit scores as a net negative", candidates[0].score < 0, JSON.stringify(candidates));
  }
  {
    // Same overwrite math applies to ANY damaging move while Mystic is armed, not just Ignite.
    let R = makeFighter("Melee", "Slash", "Power", null, null, null);
    R.mysticArmed = true;
    let L = makeFighter("Melee", "Stab", "Power", null, null, null);
    L.burnTurnsLeft = 1; L.burnPerTurn = 100;
    const slashBasic = { ...BASICS.Slash, id: "basic_own", isBasic: true, aff: "Slash" };
    const candidates = scoreAiCandidates(R, [R], L, initAiKnowledge()[0], [slashBasic], null, []);
    check("A Mystic-armed non-Ignite attack also correctly accounts for overwriting pending burn", candidates[0].reason.includes("overwrites"), JSON.stringify(candidates));
  }
}

function test_ai_voluntary_switch_on_clearly_better_matchup() {
  // Bad case: switching Magic-to-Magic only fixes the affinity resistance, not the underlying
  // class disadvantage (Ranged beats Magic) -- the AI should correctly NOT favor this switch.
  {
    let activeR = makeFighter("Magic", "Water", "Power", null, null, null);
    let benchR = makeFighter("Magic", "Fire", "Power", null, null, null);
    let L = makeFighter("Ranged", "HeavyCrossbow", "Power", null, null, null);
    const moves = [{ ...BASICS.Water, id: "basic_own", isBasic: true, aff: "Water" }];
    const switches = [{ id: "switch_1", targetIndex: 1, isSwitch: true, dead: false }];
    const candidates = scoreAiCandidates(activeR, [activeR, benchR], L, initAiKnowledge()[0], moves, null, switches);
    check("AI does NOT switch when the target still has the same underlying class disadvantage", !candidates[0].name.includes("Switch"), JSON.stringify(candidates));
  }
  // Good case: switching to a fighter with BOTH class and affinity advantage should win clearly.
  {
    let activeR = makeFighter("Magic", "Water", "Power", null, null, null);
    let benchR = makeFighter("Melee", "Slash", "Power", null, null, null);
    let L = makeFighter("Ranged", "HeavyCrossbow", "Power", null, null, null);
    const moves = [{ ...BASICS.Water, id: "basic_own", isBasic: true, aff: "Water" }];
    const switches = [{ id: "switch_1", targetIndex: 1, isSwitch: true, dead: false }];
    const candidates = scoreAiCandidates(activeR, [activeR, benchR], L, initAiKnowledge()[0], moves, null, switches);
    check("AI DOES switch when the target has both a class and affinity advantage", candidates[0].name.includes("Switch"), JSON.stringify(candidates));
  }
}

// Rules 3: Heal Other is Wish-style -- it heals whoever is on the field for the caster's side when it lands.
function test_heal_other_follows_the_field() {
  const team = () => [makeFighter("Magic", "Water", "Power", null, null, null), makeFighter("Melee", "Smash", "Power", null, null, null)];
  const foe = () => [makeFighter("Magic", "Fire", "Power", null, null, null)];
  const healOther = realAbility("heal_other");
  {
    // Cast, then switch out next turn: the heal lands on the fighter that came in.
    const teamL = team(); teamL[1].hp = 300;
    let s = resolveTeamTurn({ teamL, activeL: 0, teamR: foe(), activeR: 0 }, healOther, dummy(), 1, undefined, undefined, 3);
    s = resolveTeamTurn(s, { kind: "switch", targetIndex: 1 }, dummy(), 2, undefined, undefined, 3);
    check("rules 3: Heal Other lands on the fighter switched in", s.teamL[1].hp === 800 && s.teamL[0].healOtherTurnsLeft === -1, `smash=${s.teamL[1].hp} water pending=${s.teamL[0].healOtherTurnsLeft}`);
    const old = resolveTeamTurn(resolveTeamTurn({ teamL: team(), activeL: 0, teamR: foe(), activeR: 0 }, healOther, dummy(), 1, undefined, undefined, 2),
      { kind: "switch", targetIndex: 1 }, dummy(), 2, undefined, undefined, 2);
    check("rules 2 (old battles) still keep it on the caster", old.teamL[0].healOtherTurnsLeft === 0 && old.teamL[1].hp === 1000);
  }
  {
    // Cast, then fall the same turn: the replacement gets it at the end of the next turn.
    const teamL = team(); teamL[0].hp = 1; teamL[1].hp = 300;
    // Left acts first ("L"): the two mages tie on Speed, and the caster has to get the cast off before it falls.
    let s = resolveTeamTurn({ teamL, activeL: 0, teamR: foe(), activeR: 0 }, healOther, realBasic("Fire"), 1, undefined, "L", 3);
    check("caster fell", s.teamL[0].hp <= 0);
    s = { ...s, activeL: 1 }; // the forced replacement
    s = resolveTeamTurn(s, dummy(), dummy(), 2, undefined, undefined, 3);
    check("rules 3: a fallen caster's Heal Other lands on the replacement", s.teamL[1].hp === 800, `smash=${s.teamL[1].hp}`);
  }
  {
    // Due on the turn its holder falls: no revival; it passes to the replacement.
    const L = makeFighter("Magic", "Water", "Power", null, null, null);
    L.hp = 1; L.healOtherTurnsLeft = 0; L.healOtherAmount = 500;
    const R = makeFighter("Magic", "Fire", "Power", null, null, null);
    const r3 = resolveTurnHarness(L, R, dummy(), realBasic("Fire"), 1, undefined, undefined, 3);
    check("rules 3: a due Heal Other doesn't revive a fallen fighter", r3.left.hp <= 0 && r3.left.healOtherTurnsLeft === 0, `hp=${r3.left.hp}`);
    const r2 = resolveTurnHarness(L, R, dummy(), realBasic("Fire"), 1, undefined, undefined, 2);
    check("rules 2 (old battles) replay the old revive", r2.left.hp === 500);
  }
}

// A fighter knocked out during a turn takes no end-of-turn Toxin tick (it used to log "has fallen" twice).
function test_no_toxin_tick_after_falling() {
  const L = makeFighter("Magic", "Nature", "Power", null, null, null);
  L.hp = 50; L.toxinActive = true;
  const R = makeFighter("Ranged", "Bow", "Power", null, null, null);
  const r = resolveTurnHarness(L, R, dummy(), realBasic("Bow"), 1);
  check("the knocked-out fighter takes no Toxin tick", r.left.hp === 0 && !r.turnLog.some((l) => l.startsWith("L: Toxin ticks")), r.turnLog.join(" | "));
  check("...and 'has fallen' is logged once", r.turnLog.filter((l) => l.endsWith("has fallen.")).length === 1, r.turnLog.join(" | "));
}

// The NPC difficulty dial (aiMoveNoise, index.js AI_MOVE_NOISE): sometimes a random move, never a random switch;
// absent or 0, the AI plays exactly as before.
function test_ai_move_noise_dial() {
  const { instantiateTeams, chooseAction } = require("../game/battleEngine.js");
  const setup = (noise) => {
    const team = [
      { cls: "Magic", aff: "Water", boots: "Power", slot3: "self_heal", slot4: "haste", special: "fierce", level: 50 },
      { cls: "Melee", aff: "Slash", boots: "Power", slot3: "berserk", slot4: "cleanse", special: "invincible", level: 50 },
    ].map((f) => (noise ? { ...f, aiMoveNoise: noise } : f));
    const foe = [{ cls: "Ranged", aff: "HeavyCrossbow", boots: "Power", slot3: null, slot4: null, special: null, level: 50 }];
    return instantiateTeams(team, foe);
  };
  const picks = (noise, n = 300) => {
    const { teamL, teamR } = setup(noise);
    const ids = [];
    for (let i = 0; i < n; i++) ids.push(chooseAction(teamL[0], 0, teamL, teamR[0], teamR).id);
    return ids;
  };
  const full = picks(0);
  check("dial off: the AI's choice is the same every time", new Set(full).size === 1, [...new Set(full)].join(","));
  const half = picks(0.5);
  check("dial 0.5: the AI sometimes picks other moves", new Set(half).size > 1, [...new Set(half)].join(","));
  check("dial 0.5: random picks are never switches (a switch only when it's the AI's own best choice)", half.filter((id) => id.startsWith("switch_") && id !== full[0]).length === 0, [...new Set(half)].join(","));
  check("dial 0.5: it still plays its best choice at least ~40% of the time", half.filter((id) => id === full[0]).length >= 120, `${half.filter((id) => id === full[0]).length}/300`);
}

// Rules 4: a turn where both sides switch still ends normally.
function test_double_switch_turn_still_ends() {
  const side = () => [makeFighter("Magic", "Water", "Power", null, null, null), makeFighter("Melee", "Smash", "Power", null, null, null)];
  const sw = { kind: "switch", targetIndex: 1 };
  const setup = () => {
    const teamL = side(), teamR = side();
    teamL[1].toxinActive = true; teamL[1].mana = 0; // the incoming fighter carries Toxin from earlier
    teamL[0].healOtherTurnsLeft = 0; teamL[0].healOtherAmount = 500; teamL[1].hp = 400; // and a Heal Other is due now
    return { teamL, activeL: 0, teamR, activeR: 0 };
  };
  const r4 = resolveTeamTurn(setup(), sw, sw, 3, undefined, undefined, 4);
  check("rules 4: Toxin ticks on a double-switch turn", r4.turnLog.some((l) => l.startsWith("L: Toxin ticks")), r4.turnLog.join(" | "));
  check("rules 4: a due Heal Other lands on the fighter switched in", r4.teamL[1].hp === 400 + 500 - 100, `hp=${r4.teamL[1].hp}`);
  check("rules 4: mana regenerates", r4.teamL[1].mana > 0, `mana=${r4.teamL[1].mana}`);
  check("rules 4: the turn records an order (for replays)", r4.firstSide === "L" || r4.firstSide === "R");
  const r3 = resolveTeamTurn(setup(), sw, sw, 3, undefined, undefined, 3);
  check("rules 3 (old battles): the double-switch turn still skips end-of-turn effects", r3.teamL[1].hp === 400 && r3.teamL[1].mana === 0 && r3.firstSide === null, `hp=${r3.teamL[1].hp} mana=${r3.teamL[1].mana}`);
}

// ---------------------------------------------------------------
const SUITE = [
  test_priority_actions_block_regardless_of_speed,
  test_protect_specifically_blocks_regardless_of_speed,
  test_stunning_blow_persists_non_volatile,
  test_pestilent_shot_blocks_self_heal_and_natures_callus,
  test_pestilent_shot_blocks_own_lifesteal,
  test_heal_other_casting_free_but_landing_blockable,
  test_heal_other_follows_the_field,
  test_double_switch_turn_still_ends,
  test_ai_move_noise_dial,
  test_no_toxin_tick_after_falling,
  test_special_reuse_fails_safely,
  test_vampirism_mystic_expiration,
  test_heal_stacking_largest_wins,
  test_frostbind_chill_then_frozen,
  test_natures_callus_heal_formula,
  test_riposte_super_effective_only,
  test_purge_and_cleanse_target_correctly,
  test_additive_power_stacking,
  test_insanity_boundary_and_fail_case,
  test_impale_bonus_only_if_still_faster,
  test_snipe_bonus_only_if_first,
  test_brace_doubles_next_hit_then_clears,
  test_toughen_raises_effective_defense,
  test_grapple_hits_both_sides,
  test_hamstring_persists_without_fixed_decay,
  test_mystic_full_flow,
  test_revival_chant,
  test_haste_applies_and_cleanse_removes_frozen,
  test_frozen_and_slow_stack_additively,
  test_dead_fighter_cannot_act_second,
  test_no_op_does_nothing_and_does_not_crash,
  test_taunt_as_raw_attack_for_switch_interception,
  test_ai_ko_detection_beats_a_buff,
  test_ai_boots_belief_converges_to_truth,
  test_ai_ability_observation_is_sticky_and_specific,
  test_ai_voluntary_switch_on_clearly_better_matchup,
  test_ai_riposte_valued_by_actual_whiff_condition,
  test_ai_burn_scoring_accounts_for_overwrite_not_stack,
  test_balanced_cores_computed_correctly,
  test_random_team_legality_across_many_trials,
  test_random_team_playstyle_weighting_is_strong_not_marginal,
  test_toxin_deals_exact_true_damage_ignoring_defense,
  test_toxin_persists_without_reapplication_and_cleanse_removes_it,
  test_toxin_is_non_volatile_through_a_real_switch,
  test_switching_out_clears_volatile_statuses,
  test_toxin_is_stall_specific_not_hyperoffense_or_tempo,
  test_ai_revival_chant_scales_with_actual_need_not_flat_value,
  test_ai_never_reattempts_protect_the_turn_after_it_was_used,
  test_best_defensive_completion_achieves_full_coverage,
  test_preserve_the_counter_flips_toward_switching_when_a_good_alternative_exists,
  test_preserve_the_counter_never_discounts_when_switching_would_still_lose,
  test_preserve_the_counter_never_forces_a_bad_switch,
  test_preserve_the_counter_never_discounts_a_lethal_hit,
  test_brace_has_already_armed_guard,
  test_protected_this_turn_and_no_heal_this_turn_do_not_leak_into_next_turn,
  test_slow_vampirism_grapple_have_already_active_guards,
  test_preservation_discount_never_applies_with_an_open_vampirism_or_mystic_window,
  test_protect_blocks_toxin_slow_and_purge,
  test_protect_blocks_status_side_effects_of_a_blocked_attack,
  test_blocked_attack_does_not_consume_primed_vampirism_or_mystic,
  test_grapple_respects_protect_and_checks_opponent_state_too,
];

for (const t of SUITE) {
  try { t(); } catch (e) { failed++; failures.push(`${t.name} THREW: ${e.message}`); }
}

// The pages' status chips (replayFormat.js's STATUS_META) must describe every status exactly as the
// engine does (STATUS_FLAGS' lasts/buff), and the chips marked "clears on switch" must be exactly
// what switching out actually clears (scenario.js VOLATILE_STATUS_KEYS).
{
  const vm = require("vm"), fs = require("fs"), path = require("path");
  const { STATUS_FLAGS } = require("../game/battleEngine.js");
  const { VOLATILE_STATUS_KEYS } = require("../game/scenario.js");
  const engineMeta = STATUS_FLAGS.map((s) => `${s.label}:${s.lasts}:${s.buff}`).sort().join(",");
  for (const build of ["public"]) {
    const ctx = {};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", build, "replayFormat.js"), "utf8") + ";this.M = STATUS_META;", ctx);
    const pageMeta = Object.entries(ctx.M).map(([label, m]) => `${label}:${m.lasts}:${!!m.buff}`).sort().join(",");
    check(`${build}/replayFormat.js's STATUS_META matches the engine's STATUS_FLAGS`, pageMeta === engineMeta, `page=${pageMeta} engine=${engineMeta}`);
  }
  const switchKeys = STATUS_FLAGS.filter((s) => s.lasts === "switch").map((s) => s.key).sort().join(",");
  check("the statuses shown as 'clears on switch' are exactly the ones switching clears", switchKeys === [...VOLATILE_STATUS_KEYS].sort().join(","), `chips=${switchKeys} engine=${[...VOLATILE_STATUS_KEYS].sort().join(",")}`);
}

// Tactics conditions combine with AND ("all"), OR ("any") and NOT (game/tactics.js).
{
  const T = require("../game/tactics.js");
  const self = { hp: 200, maxHp: 1000, mana: 50, toxinActive: true };
  const enemy = { hp: 900, maxHp: 1000, aff: "Fire" };
  const ctx = { self, enemy, pairedActionManaCost: 10 };
  const lowHp = { type: "self_hp_below", value: 30 };       // true (20%)
  const enemyLow = { type: "enemy_hp_below", value: 50 };    // false (90%)
  const toxined = { type: "self_status_present", value: "toxinActive" }; // true
  check("a lone condition still works as before", T.evaluateRuleCondition(lowHp, ctx) === true && T.evaluateRuleCondition(enemyLow, ctx) === false);
  check("NOT flips a condition", T.evaluateRuleCondition({ ...enemyLow, not: true }, ctx) === true);
  check("AND needs every condition", T.evaluateRuleCondition({ join: "all", conditions: [lowHp, toxined] }, ctx) === true
    && T.evaluateRuleCondition({ join: "all", conditions: [lowHp, enemyLow] }, ctx) === false);
  check("OR needs any condition", T.evaluateRuleCondition({ join: "any", conditions: [enemyLow, lowHp] }, ctx) === true
    && T.evaluateRuleCondition({ join: "any", conditions: [enemyLow, { ...lowHp, not: true }] }, ctx) === false);
  check("AND with NOT: low HP and NOT Toxined is false here", T.evaluateRuleCondition({ join: "all", conditions: [lowHp, { ...toxined, not: true }] }, ctx) === false);

  const unlocks = { conditions: ["self_hp_below", "enemy_hp_below", "self_status_present"], actions: ["slot2"], ruleSlots: 3, fallbackConfigurable: false };
  const rule = (condition) => [{ condition, action: { type: "slot2" } }];
  check("saving a joined rule is allowed", T.validateRuleList(rule({ join: "any", conditions: [lowHp, { ...enemyLow, not: true }] }), null, unlocks) === null);
  check("saving a NOT single condition is allowed", T.validateRuleList(rule({ ...lowHp, not: true }), null, unlocks) === null);
  check("more than 3 conditions is refused", !!T.validateRuleList(rule({ join: "all", conditions: [lowHp, enemyLow, toxined, lowHp] }), null, unlocks));
  check("a nested group is refused", !!T.validateRuleList(rule({ join: "all", conditions: [lowHp, { join: "any", conditions: [enemyLow] }] }), null, unlocks));
  check("an unknown join is refused", !!T.validateRuleList(rule({ join: "xor", conditions: [lowHp] }), null, unlocks));
  check("a locked condition inside a group is still refused", !!T.validateRuleList(rule({ join: "all", conditions: [lowHp, { type: "enemy_affinity_is", value: "Fire" }] }), null, unlocks));
  check("a non-boolean 'not' is refused", !!T.validateRuleList(rule({ ...lowHp, not: "yes" }), null, unlocks));
  const cls = { type: "enemy_class_is", value: "Magic" };
  check("'Enemy class is' checks the opponent's class", T.evaluateRuleCondition(cls, { ...ctx, enemy: { ...enemy, cls: "Magic" } }) === true
    && T.evaluateRuleCondition(cls, { ...ctx, enemy: { ...enemy, cls: "Ranged" } }) === false);
  const clsUnlocks = { ...unlocks, conditions: [...unlocks.conditions, "enemy_class_is"] };
  check("'Enemy class is' saves with a real class and refuses a made-up one", T.validateRuleList(rule(cls), null, clsUnlocks) === null
    && !!T.validateRuleList(rule({ type: "enemy_class_is", value: "Wizard" }), null, clsUnlocks));
}

// Leak guard (tests/leak_guard.js): nothing secret-shaped in any file the server hands to browsers
// -- comments ship too. Each rule is also proven to fire on a planted example.
{
  const { scan, scanText } = require("./leak_guard.js");
  const hits = scan();
  check("no file served to browsers contains anything secret-shaped", hits.length === 0, hits.slice(0, 5).join(" | "));
  const bs = "\\";
  const planted = {
    "a Windows path": `// C:${bs}Users${bs}someone${bs}project`,
    "a Unix home path": "// /home/someone/project",
    "a secret with a value": 'const TOKEN_SECRET = "a8f3k2m9x7q1w5e4";',
    "a long hex key": "// 3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c",
    "an email address": "// mail someone@example.com",
    "an IP address": "// at 203.0.113.7",
    "a localhost port": "// on localhost:3001",
    "a .env file name": "// in .env.production",
    "a prod-internal name": "// restart tenfold-prod",
  };
  const missed = Object.entries(planted).filter(([, text]) => scanText("x.js", text).length === 0).map(([k]) => k);
  check("the leak guard catches every kind of leak it looks for", missed.length === 0, missed.join(", "));
  check("the leak guard allows the public privacy address", scanText("x.js", "privacy@tenfold.nexus").length === 0);
}

// Links in player text are refused (game/linkGuard.js): schemes, www., bare domains and the usual
// dodges -- without flagging ordinary sentences, abbreviations or the game's own domain.
{
  const { containsLink } = require("../game/linkGuard.js");
  const links = ["check https://evil.example", "go to www.freecoins.io", "freecoins.xyz", "join discord.gg/abc123", "bit.ly/xyz",
    "site . com", "site(dot)com", "site[.]com", "site [ dot ] net", "HTTP://X.CO", "steamcommunity.ru/gift", "evil. com"];
  const plain = ["gg. rematch?", "i.e. use water", "3.5 damage", "play tenfold.nexus with me", "e.g. fire beats nature",
    "Mr. Smash", "U.S. servers?", "wait... what", "thanks.gonna farm", "coverage \u{1F973}"];
  const missed = links.filter((t) => !containsLink(t)), flagged = plain.filter((t) => containsLink(t));
  check("every link and link dodge is caught", !missed.length, JSON.stringify(missed));
  check("ordinary chat is never mistaken for a link", !flagged.length, JSON.stringify(flagged));
}

// The AI's switch scoring (harness.js scoreSwitch) knows what a switch-out costs under battle rules 2:
// its lost-buff and shed-debuff lists must add up to exactly what switching clears, a buffed fighter
// is less keen to leave, and a debuffed one keener.
{
  const { SWITCH_LOST_BUFF_KEYS, SWITCH_SHED_DEBUFF_KEYS, scoreSwitch } = require("../game/harness.js");
  const { VOLATILE_STATUS_KEYS } = require("../game/scenario.js");
  check("the AI's switch-cost status lists match what switching out clears",
    [...SWITCH_LOST_BUFF_KEYS, ...SWITCH_SHED_DEBUFF_KEYS].sort().join(",") === [...VOLATILE_STATUS_KEYS].sort().join(","));
  const me = makeFighter("Melee", "Stab", "Power", null, null, null);
  const target = { ...makeFighter("Magic", "Water", "Power", null, null, null), _teamIndex: 1 };
  const opp = makeFighter("Ranged", "Bow", "Power", null, null, null);
  const base = scoreSwitch(me, target, opp).score;
  const buffed = scoreSwitch({ ...me, berserkActive: true, toughenActive: true }, target, opp);
  const debuffed = scoreSwitch({ ...me, slowActive: true }, target, opp);
  check("switching away from 2 buffs scores 180 lower", Math.round(base - buffed.score) === 180 && /loses 2 buffs/.test(buffed.reason), `${base} vs ${buffed.score}: ${buffed.reason}`);
  check("switching away from a volatile debuff scores 100 higher", Math.round(debuffed.score - base) === 100 && /sheds 1 debuff/.test(debuffed.reason), `${base} vs ${debuffed.score}`);
  const frozen = scoreSwitch({ ...me, frozen: true }, target, opp).score;
  check("a non-volatile debuff (Frozen) doesn't make switching look better -- it comes along", frozen === base);
}

// Replay/battle logs show real names instead of the engine's L/R side codes (replayFormat.js's
// formatLogLine + replayLogNames), including mid-sentence ("...at the end of L's next turn").
{
  const vm = require("vm"), fs = require("fs"), path = require("path");
  const ctx = { STRINGS: { manualBattle: { opponentLabel: "Opponent" } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "public", "replayFormat.js"), "utf8") + ";this.fmt = formatLogLine; this.names = replayLogNames;", ctx);
  const pve = ctx.names("Alice", "Campaign T1 L4", false), pvp = ctx.names("Alice", "Bob", true);
  check("PvE replays name the left side after the player and the right side 'Opponent'", pve.L === "Alice" && pve.R === "Opponent", JSON.stringify(pve));
  check("duel replays name the right side after the other player", pvp.R === "Bob", JSON.stringify(pvp));
  const heal = ctx.fmt("L: Heal Other queued — lands at the end of L's next turn.", pve);
  const healText = heal.replace(/&#39;/g, "'"); // the HTML escapes the apostrophe
  check("Heal Other's line uses the player's name, prefix and mid-sentence", healText.includes("Alice: Heal Other queued") && healText.includes("Alice's next turn") && !/\bL's\b/.test(healText), heal);
  const dmg = ctx.fmt("R: Fire Basic: Power 120 x 100/Def(90) x SAAB x1.25 = 333 dmg", pve);
  check("damage lines name the attacker but keep the raw line for the formula tooltip", dmg.includes("Opponent: Fire Basic:") && dmg.includes('data-line="R: Fire Basic'), dmg);
  check("without names, the raw side codes still show", ctx.fmt("L: Heal Other lands, +500 HP.").includes("L: Heal Other lands"));
}

// Battle-history labels name a ladder fight's tier (players choose it -- see ladderTierFor), for
// token and coin ladders alike, auto-fired ("tier2_depth1") or manual ("tier2").
{
  const vm = require("vm"), fs = require("fs"), path = require("path");
  const ctx = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "public", "strings.js"), "utf8") + ";this.S = STRINGS;", ctx);
  const label = ctx.S.battle.historyOpponentLine;
  check("auto-fired token ladder rows name their tier", label("ladder_magic_streak", "tier2_depth1").startsWith("Magic Ladder, Tier 2"), label("ladder_magic_streak", "tier2_depth1"));
  check("manual token ladder rows name their tier", label("ladder_ranged", "tier1").startsWith("Ranged Ladder, Tier 1"), label("ladder_ranged", "tier1"));
  check("coin ladder rows name their tier", label("coin_stall", "tier3").startsWith("Fortress Coin Ladder, Tier 3"), label("coin_stall", "tier3"));
}

// The damage tooltip's terms (replayFormat.js: DAMAGE_SCALE x Power x 100/Def x multipliers) must
// actually multiply out to the damage the engine dealt -- checked against every damage line from a
// batch of real battles. Log values are rounded (Power, Def), so allow a small relative error.
{
  const vm = require("vm"), fs = require("fs"), path = require("path");
  const { runBattle } = require("../game/battleEngine.js");
  const ctx = { STRINGS: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "public", "replayFormat.js"), "utf8") + ";this.parse = parseDamageLine; this.SCALE = DAMAGE_SCALE;", ctx);
  const teams = [
    [{ cls: "Magic", aff: "Water", boots: "Power", slot3: null, slot4: null, special: null, level: 15 }],
    [{ cls: "Magic", aff: "Fire", boots: "Tank", slot3: null, slot4: null, special: null, level: 12 }],
    [{ cls: "Melee", aff: "Smash", boots: "Fast", slot3: null, slot4: null, special: null }],
    [{ cls: "Ranged", aff: "Bow", boots: null, slot3: null, slot4: null, special: null }],
  ];
  let lines = 0, worst = 0, worstLine = "";
  for (const a of teams) for (const b of teams) {
    const r = runBattle(a, b);
    for (const t of r.turnRecords || []) for (const line of t.log) {
      const p = ctx.parse(line);
      if (!p || Number(p.dmg) < 20) continue; // tiny hits are dominated by rounding
      const shown = ctx.SCALE * Number(p.power) * (100 / Number(p.defVal)) * p.mults.reduce((m, x) => m * Number(x.value), 1);
      const err = Math.abs(shown - Number(p.dmg)) / Number(p.dmg);
      lines++;
      if (err > worst) { worst = err; worstLine = line; }
    }
  }
  check("the damage tooltip's terms multiply out to the engine's damage", lines > 0 && worst < 0.02, `lines=${lines} worst=${(worst * 100).toFixed(2)}% on: ${worstLine}`);
}

{
  // Level-up cost: L tokens of the fighter's own class; a Wark pays ceil(L/3) of EACH type.
  const { levelUpCost } = require("../game/tiers.js");
  check("a normal fighter's level-up costs its current level", levelUpCost("Magic", 1) === 1 && levelUpCost("Melee", 10) === 10);
  check("a Wark's level-up costs ceil(L/3) of each type",
    [1, 2, 3, 4, 10, 99].map((l) => levelUpCost("Wark", l)).join() === "1,1,1,2,4,33");
}

{
  // The Ascension: after the Tier 10 boss, no tiers -- one endless run of steps, one enemy level each.
  const { advanceCampaign, isCampaignBoss, campaignEnemyLevel, ladderEnemyLevel } = require("../game/tiers.js");
  const { bossTeamFor } = require("../game/bosses.js");
  const { generateCampaignLevelTeam } = require("../game/rosterGenerator.js");
  check("beating the Tier 10 boss starts the Ascension at step 1", JSON.stringify(advanceCampaign(10, 10)) === JSON.stringify({ tier: 11, level: 1 }));
  check("every Ascension win is one more step, past 10 and on", [[11, 1], [11, 9], [11, 10], [11, 57]].map(([t, l]) => advanceCampaign(t, l)).every((r, k) => r.tier === 11 && r.level === [2, 10, 11, 58][k]));
  check("the Ascension has no bosses", !isCampaignBoss(11, 10) && !isCampaignBoss(11, 20) && isCampaignBoss(10, 10) && isCampaignBoss(3, 10));
  check("campaign enemies climb one level per campaign level",
    [[1, 1], [1, 10], [2, 1], [5, 7], [10, 10]].map(([t, l]) => campaignEnemyLevel(t, l)).join() === "1,10,11,47,100");
  check("Ascension step N is enemy level 100 + N", [1, 10, 57].map((l) => campaignEnemyLevel(11, l)).join() === "101,110,157");
  check("the Tier 10 boss is still level 100", bossTeamFor(10).every((f) => f.level === 100));
  // The Campaign screen previews the boss and the fight calls bossTeamFor again: they must be the same team.
  check("every tier's boss is the same team on every call (the previewed boss is the one fought)",
    [2, 3, 4, 5, 6, 7, 8, 9, 10].every((tier) => JSON.stringify(bossTeamFor(tier)) === JSON.stringify(bossTeamFor(tier))));
  const t = generateCampaignLevelTeam(11, 25, 5);
  check("Ascension steps past 9 generate a full 5v5, the same one every time", t.length === 5 && JSON.stringify(t) === JSON.stringify(generateCampaignLevelTeam(11, 25, 5)));
  const nine = Array.from({ length: 9 }, (_, k) => generateCampaignLevelTeam(11, 10 + k, 5)[0].aff);
  check("each run of nine Ascension steps features all nine affinities once", new Set(nine).size === 9, nine.join());
  check("ladder enemies are (tier - 1) * 10 from Tier 2 on",
    [1, 2, 10, 11].map(ladderEnemyLevel).join() === "1,10,90,100");
}

// A saved battle is replayed later (GET /battles/:id) by re-running its lean {startTeam, actionLog}
// through the SAME resolveTeamTurn the live fight used -- that only reproduces the original fight
// if actionLog captured everything resolveTurnHarness's own non-determinism depends on. It has
// exactly one random input: the speed-tie coin flip, recorded as each turn's `first`. A real prod
// incident (health report, 2026-10-01) found this: resolveTeamTurn only ever surfaced `first` via
// the onHalfway preview callback, which was unconditionally OFF for any switch turn -- but the
// NON-switching side still throws a real, potentially order-dependent attack (Snipe's "+40% if
// first", First/Second-strike basics) at whoever just switched in. An unrecorded coin flip there
// could replay differently, change who won that exchange, and cascade into a different active
// fighter by the time a LATER turn's stored action id got resolved against it -- surfacing many
// turns later as "'basic_X' is not a valid alt-basic for class Y" when X and Y belong to two
// different fighters entirely. Fixed by having resolveTeamTurn always return a real `firstSide`
// (resolveTurnHarness's own `leftFirst` is available unconditionally, independent of the preview
// callback) instead of only when the preview happened to be wired up.
{
  const { runBattleFromTeams, replayBattleFromLog, instantiateTeams, mirrorBattleResult } = require("../game/battleEngine.js");
  const { CURRENT_RULES } = require("../game/scenario.js");

  // A concrete, locked-down repro (one of several the investigating fuzz run found): two players
  // per side, same boots (forces the speed tie Snipe depends on), one side's Tactics switches
  // every turn, the other's Slot 3 is Bow's alt-basic Snipe -- an order-dependent move thrown
  // directly at whatever just switched in.
  function tacticsSetup(cls, aff, charId, switchTargetId, slot3) {
    return {
      cls, aff, charId, boots: "Fast", slot3: slot3 || null, slot4: null, special: null, level: 50,
      isPlayerCharacter: true,
      tacticsRules: switchTargetId
        ? { rules: [{ action: { type: "switch", targetCharacterId: switchTargetId }, condition: { type: "enemy_class_is", value: "Ranged" } }], fallback: { type: "slot1" } }
        : { rules: [], fallback: { type: "slot3" } },
    };
  }
  const teamL = [tacticsSetup("Magic", "Water", 1, 2), tacticsSetup("Ranged", "Bow", 2, 1)];
  const teamR = [tacticsSetup("Ranged", "Bow", 3, null, "basic_LightCrossbow")];
  const { teamL: iL, teamR: iR } = instantiateTeams(teamL, teamR);
  const live = runBattleFromTeams(iL, 0, iR, 0, 40);
  check("the repro actually exercises a switch turn (otherwise this isn't testing anything)",
    live.actionLog.some((e) => e.a.startsWith("switch_") || e.b.startsWith("switch_")));
  check("...and every switch turn now has a real recorded firstSide, not null",
    live.actionLog.filter((e) => e.a.startsWith("switch_") || e.b.startsWith("switch_")).every((e) => e.first === "L" || e.first === "R"),
    JSON.stringify(live.actionLog));
  const replay = replayBattleFromLog(live.startTeamL, live.startActiveL, live.startTeamR, live.startActiveR, live.actionLog, CURRENT_RULES);
  check("replaying that exact battle reproduces the same winner", replay.winner === live.winner, `live=${live.winner} replay=${replay.winner}`);
  check("...and byte-for-byte the same log", JSON.stringify(replay.log) === JSON.stringify(live.log));
  const mirrored = mirrorBattleResult(live);
  const replayM = replayBattleFromLog(mirrored.startTeamL, mirrored.startActiveL, mirrored.startTeamR, mirrored.startActiveR, mirrored.actionLog, CURRENT_RULES);
  check("the duel-mirrored copy (the opponent's own stored row) also replays consistently",
    replayM.winner === mirrored.winner, `mirrored=${mirrored.winner} replayM=${replayM.winner}`);

  // Manual battles (and live duels, same pattern) recorded `first` from the half-turn preview, which never runs on a
  // switch turn -- so a switch turn with a speed tie replayed with a fresh coin flip. Play the same switch-heavy
  // manual battle many times; every turn must record its order and replay identically.
  {
    const manual = require("../game/manualBattle.js");
    let nullFirst = 0, mismatches = 0, switchTurns = 0;
    for (let n = 0; n < 40; n++) {
      const uid = `test-manual-${n}`;
      manual.startSession(uid, [tacticsSetup("Magic", "Water", 1, null), tacticsSetup("Ranged", "Bow", 2, null)], [tacticsSetup("Ranged", "Bow", 3, null, "basic_LightCrossbow")], {});
      let res = null;
      for (let t = 0; t < 30; t++) {
        const st = manual.getSession(uid);
        if (!st) break;
        const sw = st.legalActions && (st.legalActions.switches || []).find((s) => !s.dead);
        const action = st.awaitingForcedSwitch ? sw.id : (t % 2 === 0 && sw ? sw.id : "basic_own");
        res = manual.submitAction(uid, action);
        if (res.finished) break;
      }
      const s = res && res.finished ? res.session : null;
      if (!s) { manual.forfeitSession(uid); continue; }
      switchTurns += s.actionLog.filter((e) => e.a.startsWith("switch_")).length;
      nullFirst += s.actionLog.filter((e) => e.first !== "L" && e.first !== "R").length;
      const replay = replayBattleFromLog(s.startTeamL, s.startActiveL, s.startTeamR, s.startActiveR, s.actionLog, CURRENT_RULES);
      // The replay adds "X sends in Y." lines the live session announces separately; everything else must match.
      const logs = (recs) => JSON.stringify(recs.map((r) => r.log.filter((l) => !/ sends in /.test(l))));
      if (logs(replay.turnRecords) !== logs(s.turnRecords) || replay.winner !== res.winner) mismatches++;
    }
    check("the manual-battle repro has switch turns", switchTurns > 0, `switchTurns=${switchTurns}`);
    check("every manual-battle turn records who acted first", nullFirst === 0, `${nullFirst} turns with no recorded order`);
    check("...so every manual battle replays exactly", mismatches === 0, `${mismatches} of 40 diverged`);
  }

  // Broader fuzz: randomized multi-fighter teams, switches, Tactics, Wark/Taunt -- the exact shape
  // that found two live crashes and ~100 silent divergences before the fix (now 0 in thousands of
  // runs). Kept smaller here than the investigation's own run, to stay fast as a regression check.
  const CLASS_AFFS = { Magic: ["Water", "Fire", "Nature"], Melee: ["Slash", "Stab", "Smash"], Ranged: ["Bow", "LightCrossbow", "HeavyCrossbow"] };
  const FUZZ_CLASSES = Object.keys(CLASS_AFFS);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  let nextCharId = 1;
  function randFighter() {
    const useWark = Math.random() < 0.2;
    const cls = useWark ? "Wark" : pick(FUZZ_CLASSES);
    const affs = useWark ? ["Wark"] : CLASS_AFFS[cls];
    const aff = pick(affs);
    const altAffs = affs.filter((a) => a !== aff);
    const slot3 = !useWark && Math.random() < 0.6 ? `basic_${pick(altAffs)}` : null;
    return {
      charId: nextCharId++, cls, aff, boots: pick(["Power", "Fast", "Tank"]), slot3, slot4: null, special: null, level: 50,
      isPlayerCharacter: true, tacticsRules: { rules: [], fallback: { type: pick(["slot1", "slot2", "slot3"]) } },
    };
  }
  function randTeam(size) {
    const team = Array.from({ length: size }, randFighter);
    if (team.length > 1) for (let i = 0; i < team.length; i++) {
      const other = team[(i + 1) % team.length];
      team[i].tacticsRules.rules.push({ action: { type: "switch", targetCharacterId: other.charId }, condition: { type: "enemy_class_is", value: pick(FUZZ_CLASSES.concat("Wark")) } });
    }
    return team;
  }
  let fuzzDiverged = 0, fuzzCrashed = 0, fuzzRan = 0;
  for (let i = 0; i < 500; i++) {
    const tL = randTeam(1 + Math.floor(Math.random() * 3));
    const tR = randTeam(1 + Math.floor(Math.random() * 3));
    let inst;
    try { inst = instantiateTeams(tL, tR); } catch (e) { continue; }
    let result;
    try { result = runBattleFromTeams(inst.teamL, 0, inst.teamR, 0, 60); } catch (e) { fuzzCrashed++; continue; }
    fuzzRan++;
    try {
      const r = replayBattleFromLog(result.startTeamL, result.startActiveL, result.startTeamR, result.startActiveR, result.actionLog, CURRENT_RULES);
      if (r.winner !== result.winner || JSON.stringify(r.log) !== JSON.stringify(result.log)) fuzzDiverged++;
    } catch (e) { fuzzCrashed++; }
  }
  check(`${fuzzRan} randomized multi-fighter/switch/Tactics battles all replay crash-free`, fuzzCrashed === 0, `${fuzzCrashed} crashed`);
  check("...and none silently diverge from their live result either", fuzzDiverged === 0, `${fuzzDiverged} diverged`);
}

// ---- Team snapshots (game/teams.js): loadouts are saved with the team, and drift is detected ----
{
  const { snapshotMembers, loadMembers, lineupDiffers } = require("../game/teams.js");
  const chars = [
    { id: 1, slot_position: 0, tactics_json: null, boots: "Fast", slot3: "berserk", slot4: null, special: null },
    { id: 2, slot_position: null, tactics_json: null, boots: "Power", slot3: null, slot4: null, special: null },
    { id: 3, slot_position: 1, tactics_json: '{"rules":[]}', boots: "Tank", slot3: null, slot4: "protect", special: "mystic" },
  ];
  const members = snapshotMembers(chars);
  check("a snapshot keeps fielded fighters (and ones with tactics), each with its loadout", members.length === 2 && members[0].loadout.boots === "Fast" && members[0].loadout.slot3 === "berserk" && members[1].loadout.special === "mystic", JSON.stringify(members));
  check("a snapshot of rows without loadout columns saves no loadout (so it can never wipe one)", snapshotMembers([{ id: 1, slot_position: 0, tactics_json: null }])[0].loadout === undefined);
  const loaded = loadMembers(chars, members);
  check("loading a team gives each member its saved loadout, and everyone else null (left alone)", loaded.find((l) => l.id === 1).loadout.slot3 === "berserk" && loaded.find((l) => l.id === 2).loadout === null);
  check("an older team without loadouts loads null loadouts", loadMembers(chars, [{ characterId: 1, slotPosition: 0, tactics: null }])[0].loadout === null);
  check("the same lineup is not 'different'", !lineupDiffers(snapshotMembers(chars), members));
  check("benching a fighter is different", lineupDiffers(snapshotMembers(chars.map((c) => (c.id === 1 ? { ...c, slot_position: null } : c))), members));
  check("a changed loadout is different", lineupDiffers(snapshotMembers(chars.map((c) => (c.id === 1 ? { ...c, boots: "Tank" } : c))), members));
  check("a changed loadout is ignored when the saved team has none for that fighter (an older team)", !lineupDiffers(snapshotMembers(chars.map((c) => (c.id === 1 ? { ...c, boots: "Tank" } : c))), members.map((m) => ({ ...m, loadout: undefined }))));
  check("a loadout change on a fighter outside the team is not a lineup change", !lineupDiffers(snapshotMembers(chars.map((c) => (c.id === 2 ? { ...c, boots: "Fast" } : c))), members));
}

// ---- A fainted fighter's replacement is named in the log (live and replayed, identically) ----
{
  const { runBattleFromTeams, replayBattleFromLog, instantiateTeams } = require("../game/battleEngine.js");
  const { CURRENT_RULES } = require("../game/scenario.js");
  const mk = (cls, aff, level) => ({ cls, aff, boots: "Fast", slot3: null, slot4: null, special: null, level, isPlayerCharacter: true, tacticsRules: { rules: [], fallback: { type: "slot1" } } });
  const { teamL, teamR } = instantiateTeams([mk("Melee", "Slash", 60), mk("Magic", "Fire", 60), mk("Ranged", "Bow", 60)], [mk("Magic", "Water", 5), mk("Melee", "Smash", 5), mk("Ranged", "LightCrossbow", 5)]);
  const live = runBattleFromTeams(teamL, 0, teamR, 0, 80);
  const sentIn = live.log.filter((l) => /^[LR] sends in /.test(l));
  check("after a fighter faints, the log says who is sent in to replace them", sentIn.length >= 1 && live.log.some((l, i) => /has fallen\./.test(l) && /sends in/.test(live.log[i + 1] || live.log[i + 2] || "")), JSON.stringify(sentIn));
  check("...and the line names the real incoming fighter", sentIn.every((l) => /^[LR] sends in (Water|Fire|Nature|Slash|Stab|Smash|Light Crossbow|Heavy Crossbow|Bow) (Fighter|Mage|Magic|Ranger|Archer|Melee|Ranged)/.test(l) || /^[LR] sends in \w+/.test(l)), sentIn[0]);
  const replay = replayBattleFromLog(live.startTeamL, live.startActiveL, live.startTeamR, live.startActiveR, live.actionLog, CURRENT_RULES);
  check("a replay writes exactly the same log, replacement lines included", JSON.stringify(replay.log) === JSON.stringify(live.log));
  check("the replacement line sits in the turn it happened (the turn's own log)", live.turnRecords.some((t) => t.log.some((l) => /sends in/.test(l))) && replay.turnRecords.some((t) => t.log.some((l) => /sends in/.test(l))));
}

// ---- Campaign position -> levels beaten (admin boosts): consistent with how campaign wins advance a player ----
{
  const { campaignLevelsBeatenAt, advanceCampaign, ASCENSION_TIER } = require("../game/tiers.js");
  check("Tier 1 Level 1 has beaten nothing, Tier 5 Level 1 has beaten 40", campaignLevelsBeatenAt(1, 1) === 0 && campaignLevelsBeatenAt(5, 1) === 40);
  check("a tier's boss level counts the 9 levels before it", campaignLevelsBeatenAt(4, 10) === 39);
  check("the Ascension counts from 100", campaignLevelsBeatenAt(ASCENSION_TIER, 1) === 100 && campaignLevelsBeatenAt(ASCENSION_TIER, 25) === 124);
  // Walking the campaign one win at a time must land on the same number the helper gives for each position.
  let pos = { tier: 1, level: 1 }, beaten = 0, consistent = true;
  for (let i = 0; i < 130; i++) { if (campaignLevelsBeatenAt(pos.tier, pos.level) !== beaten) { consistent = false; break; } pos = advanceCampaign(pos.tier, pos.level); beaten++; }
  check("after N wins from the start the helper agrees with the win counter at every step (130 steps, Ascension included)", consistent);
}

// ---- A deliberate switch is logged with the fighter's real name ("Fire Mage"), not a bare affinity id ----
{
  const { runBattleFromTeams, instantiateTeams } = require("../game/battleEngine.js");
  const mk = (cls, aff, charId, switchTo) => ({
    cls, aff, charId, boots: "Fast", slot3: null, slot4: null, special: null, level: 30, isPlayerCharacter: true,
    tacticsRules: switchTo
      ? { rules: [{ action: { type: "switch", targetCharacterId: switchTo }, condition: { type: "enemy_class_is", value: "Ranged" } }], fallback: { type: "slot1" } }
      : { rules: [], fallback: { type: "slot1" } },
  });
  const { teamL, teamR } = instantiateTeams([mk("Magic", "Water", 1, 2), mk("Ranged", "LightCrossbow", 2)], [mk("Ranged", "Bow", 3)]);
  const res = runBattleFromTeams(teamL, 0, teamR, 0, 40);
  const lines = res.log.filter((l) => /^[LR] switches to /.test(l));
  check("the battle actually contains a deliberate switch", lines.length >= 1);
  check("...and it names the incoming fighter in full (affinity and class), e.g. 'Light Crossbow Ranger'", lines.every((l) => /^[LR] switches to [A-Z][a-z]+( [A-Z][a-z]+)* (Mage|Fighter|Ranger|Archer|Magic|Melee|Ranged)\b/.test(l) || /switches to Wark/.test(l)) && !lines.some((l) => /LightCrossbow|HeavyCrossbow/.test(l)), JSON.stringify(lines));
}

// ---- Fair Fight replays: levels are left out of what a replay shows, and the replay says Fair Fight was on ----
{
  const { runBattleFromTeams, replayBattleFromLog, instantiateTeams } = require("../game/battleEngine.js");
  const { CURRENT_RULES } = require("../game/scenario.js");
  const mk = (aff, cls, level, fairFight) => ({ cls, aff, boots: "Fast", slot3: null, slot4: null, special: null, level, fairFight, isPlayerCharacter: true, tacticsRules: { rules: [], fallback: { type: "slot1" } } });
  for (const [label, fair] of [["Fair Fight", true], ["a normal fight", false]]) {
    const { teamL, teamR } = instantiateTeams([mk("Slash", "Melee", 40, fair)], [mk("Fire", "Magic", 20, fair)]);
    const res = runBattleFromTeams(teamL, 0, teamR, 0, 40);
    const replay = replayBattleFromLog(res.startTeamL, res.startActiveL, res.startTeamR, res.startActiveR, res.actionLog, CURRENT_RULES);
    const lvls = JSON.stringify([replay.initial, ...replay.turnRecords.map((t) => [t.left, t.right])]);
    check(`${label}: a replay ${fair ? "has no fighter levels" : "still shows fighter levels"}`, fair ? !/"level":/.test(lvls) : /"level":40/.test(lvls) && /"level":20/.test(lvls));
    check(`${label}: the replay's sides say whether Fair Fight was on`, replay.initial.left.fairFight === fair && replay.initial.right.fairFight === fair);
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failures.length) {
  console.log("\nFAILURES:");
  failures.forEach((f) => console.log("  - " + f));
  process.exitCode = 1;
}
