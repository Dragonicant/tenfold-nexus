// Runs many real AI-vs-AI battles and scans for a catalog of "obviously wasteful decision" red
// flags -- the automated version of manually reading transcripts (which is how the Revival Chant
// bug was actually found), applied at scale instead of one battle at a time. This checks
// DECISION QUALITY, not mechanical correctness (that's fuzz_test.js's job) -- every flag here is
// a mechanically legal action that just wasn't a good choice given the state of the game at that
// exact moment.
//
// Usage: node ai_decision_audit.js [numBattles]
const { makeFighter, scoreForcedSwitchCandidate, abilityOptions, scoreAiCandidates } = require("../game/harness.js");
const { resolveTeamTurn, resolveActionId } = require("../game/scenario.js");
const { computeFighterMoves, computeFighterSpecial, randomAnchoredTeam } = require("./meta_sim.js");
const { PLAYSTYLES } = require("../game/harness.js");

function computeSwitchTargets(team, activeIdx) {
  return team.map((tf, i) => ({ tf, i })).filter(({ i }) => i !== activeIdx).map(({ tf, i }) => ({
    id: `switch_${i}`, name: "switch", manaCost: 0, targetIndex: i, isSwitch: true, dead: tf.hp <= 0,
  }));
}
function perfectKnowledgeOf(trueBoots) {
  const belief = { Fast: 0, Power: 0, Tank: 0 };
  belief[trueBoots] = 1;
  return { bootsBelief: belief, knownSlot3: true, knownSlot4: true, knownSpecial: true };
}
function resolveAiActionId(id, fighter) {
  if (id.startsWith("switch_")) return { kind: "switch", targetIndex: parseInt(id.slice("switch_".length), 10) };
  return resolveActionId(id, fighter.cls, fighter.aff);
}
function chooseAction(activeFighter, activeIdx, team, oppActiveFighter, oppTeam) {
  const moves = computeFighterMoves(activeFighter);
  const special = computeFighterSpecial(activeFighter);
  const switches = computeSwitchTargets(team, activeIdx);
  const knowledge = perfectKnowledgeOf(oppActiveFighter.boots);
  const candidates = scoreAiCandidates(activeFighter, team, oppActiveFighter, knowledge, moves, special, switches, oppTeam);
  const id = candidates.length ? candidates[0].id : "basic_own";
  return { id, resolved: resolveAiActionId(id, activeFighter) };
}
function chooseForcedSwitch(team, oppFighter) {
  const candidates = team.map((f, i) => ({ f, i })).filter(({ f }) => f.hp > 0);
  if (!candidates.length) return null;
  candidates.sort((a, b) => scoreForcedSwitchCandidate(b.f, oppFighter) - scoreForcedSwitchCandidate(a.f, oppFighter));
  return candidates[0].i;
}

// === Red-flag catalog. Each takes (side, actionId, preState, postState, turnLog, ctx) and
// pushes a flag object if the pattern fired. preState/postState are snapshots of the ACTING
// fighter before/after this turn resolved. ===
const flags = [];
function flag(kind, ctx, detail) {
  flags.push({ kind, battleId: ctx.battleId, turn: ctx.turn, side: ctx.side, aff: ctx.aff, detail });
}
// Not red flags -- legitimate plays worth counting (e.g. switching out with Mystic armed).
const infoCounts = {};
function info(kind) { infoCounts[kind] = (infoCounts[kind] || 0) + 1; }

function checkWastedFullHeal(actionId, pre, ctx) {
  if (actionId === "self_heal" && pre.hp / pre.maxHp > 0.9) {
    flag("wasted_self_heal", ctx, `Self Heal cast at ${pre.hp}/${pre.maxHp} HP (${(pre.hp / pre.maxHp * 100).toFixed(0)}%)`);
  }
  if (actionId === "revival_chant" && pre.hp / pre.maxHp > 0.9 && pre.mana / pre.maxMana > 0.9) {
    flag("wasted_revival_chant", ctx, `Revival Chant (once/battle) cast at ${pre.hp}/${pre.maxHp} HP and ${pre.mana}/${pre.maxMana} Mana`);
  }
  if (actionId === "heal_other") {
    // Heal Other's payoff lands next turn, so "wasted" here means casting it while ALREADY at
    // (or very likely to still be at) high HP -- a looser bar than the immediate heals.
    if (pre.hp / pre.maxHp > 0.9) flag("wasted_heal_other", ctx, `Heal Other queued at ${pre.hp}/${pre.maxHp} HP`);
  }
}
function checkReapplyingActiveBuff(actionId, pre, ctx) {
  const map = { berserk: "berserkActive", toughen: "toughenActive", fierce: "fierceActive", haste: "hasteActive" };
  if (map[actionId] && pre[map[actionId]]) flag("reapplied_active_buff", ctx, `${actionId} cast while ${map[actionId]} was already true`);
  if (actionId === "brace" && pre.braceArmed) flag("reapplied_active_buff", ctx, `Brace cast while already armed`);
  if (actionId === "vampirism" && pre.vampirismPending) flag("reapplied_active_buff", ctx, `Vampirism cast while already pending`);
  if (actionId === "grapple" && pre.grappleActive) flag("reapplied_active_buff", ctx, `Grapple cast while caster was already grappled`);
}
function checkReapplyingOpponentStatus(actionId, oppPre, ctx) {
  if (actionId === "slow" && oppPre.slowActive) flag("reapplied_opponent_status", ctx, `Slow cast on an opponent already Slowed`);
}
function checkRiposteWhiff(actionId, wasSuperEffectiveHitThisTurn, ctx) {
  if (actionId === "riposte" && !wasSuperEffectiveHitThisTurn) flag("riposte_whiff", ctx, `Riposte chosen without being hit super-effectively this turn (guaranteed whiff)`);
}
// Not attacking right after priming Vampirism/Mystic is only a waste if the fighter stayed in and
// used a non-damaging move instead -- switching out (e.g. to dodge a counter the payoff wasn't
// worth eating) is a legitimate play, so it's counted separately as information, not flagged.
function checkUnfollowedWindow(logLine, actionId, ctx) {
  const switched = typeof actionId === "string" && actionId.startsWith("switch_");
  if (logLine.includes("Vampirism's window closes unused")) {
    if (switched) info("vampirism_switched_out"); else flag("vampirism_wasted", ctx, `Vampirism primed, then ${actionId} (a non-damaging move) instead of an attack`);
  }
  if (logLine.includes("Mystic's window closes unused")) {
    // Mystic makes the next move free, so a FREE HEAL is a fine use of it (owner's call) -- not
    // flagged. Any other non-damaging follow-up (Brace, Protect...) saves little mana and throws
    // away the 1.5x burn/lifesteal, so that still counts as wasting the charge.
    const FINE_MYSTIC_FOLLOWUPS = ["self_heal", "heal_other"];
    if (switched) info("mystic_switched_out");
    else if (FINE_MYSTIC_FOLLOWUPS.includes(actionId)) info("mystic_free_heal");
    else flag("mystic_wasted", ctx, `Mystic armed, then ${actionId} (a non-damaging move) instead of an attack -- the 1.5x burn/lifesteal went unused`);
  }
}
function checkBraceWasted(actionId, pre, postBraceArmed, ctx) {
  // NOTE: removed. Verified in harness.js that braceArmed only clears via Purge or actually
  // being consumed by an attack -- there's no "expires if not used next turn" logic the way
  // Vampirism/Mystic have (those explicitly log "window closes unused"). Delaying Brace's payoff
  // by a turn to do something more urgent isn't a waste; it just waits. An earlier version of
  // this detector treated that as a red flag and was producing false positives.
}
function checkStatusOnDyingTarget(actionId, oppPreHp, oppDamageTakenThisTurn, ctx) {
  const statusEffects = ["slow", "hamstring", "toxin", "stunning_blow", "frostbind"];
  if (statusEffects.some((e) => actionId === e || actionId.includes(e)) && oppDamageTakenThisTurn >= oppPreHp) {
    flag("status_on_dying_target", ctx, `${actionId} applied to a target that died from other damage the same turn`);
  }
}

function auditOneBattle(teamLSetup, teamRSetup, battleId, maxTurns = 60) {
  let teamL = teamLSetup.map((s) => makeFighter(s.cls, s.aff, s.boots, s.slot3, s.slot4, s.special));
  let teamR = teamRSetup.map((s) => makeFighter(s.cls, s.aff, s.boots, s.slot3, s.slot4, s.special));
  let activeL = 0, activeR = 0;

  for (let turn = 1; turn <= maxTurns; turn++) {
    if (!teamL.some((f) => f.hp > 0) || !teamR.some((f) => f.hp > 0)) break;

    const fL = teamL[activeL], fR = teamR[activeR];
    const preL = { hp: fL.hp, maxHp: fL.maxHp, mana: fL.mana, maxMana: fL.maxMana, berserkActive: fL.berserkActive, toughenActive: fL.toughenActive, fierceActive: fL.fierceActive, hasteActive: fL.hasteActive, braceArmed: fL.braceArmed, vampirismPending: fL.vampirismPending, grappleActive: fL.grappleActive, slowActive: fL.slowActive };
    const preR = { hp: fR.hp, maxHp: fR.maxHp, mana: fR.mana, maxMana: fR.maxMana, berserkActive: fR.berserkActive, toughenActive: fR.toughenActive, fierceActive: fR.fierceActive, hasteActive: fR.hasteActive, braceArmed: fR.braceArmed, vampirismPending: fR.vampirismPending, grappleActive: fR.grappleActive, slowActive: fR.slowActive };
    const preSuperEffL = false, preSuperEffR = false; // computed properly below from the real per-turn outcome

    const chosenL = chooseAction(fL, activeL, teamL, fR, teamR);
    const chosenR = chooseAction(fR, activeR, teamR, fL, teamL);
    const result = resolveTeamTurn({ teamL, activeL, teamR, activeR }, chosenL.resolved, chosenR.resolved, turn);

    const ctxL = { battleId, turn, side: "L", aff: fL.aff, wasDamagingAction: chosenL.resolved.isBasic || ["pestilent_shot", "silencing_shot", "hamstring", "frostbind", "stunning_blow", "snipe", "impale", "ignite", "riposte", "taunt"].includes(chosenL.resolved.effect) };
    const ctxR = { battleId, turn, side: "R", aff: fR.aff, wasDamagingAction: chosenR.resolved.isBasic || ["pestilent_shot", "silencing_shot", "hamstring", "frostbind", "stunning_blow", "snipe", "impale", "ignite", "riposte", "taunt"].includes(chosenR.resolved.effect) };

    checkWastedFullHeal(chosenL.id, preL, ctxL);
    checkWastedFullHeal(chosenR.id, preR, ctxR);
    checkReapplyingActiveBuff(chosenL.id, preL, ctxL);
    checkReapplyingActiveBuff(chosenR.id, preR, ctxR);
    checkReapplyingOpponentStatus(chosenL.id, preR, ctxL);
    checkReapplyingOpponentStatus(chosenR.id, preL, ctxR);

    const superEffOnL = result.turnLog.some((l) => l.includes("R:") && l.includes("Affinity x2") && !l.includes("Riposte"));
    const superEffOnR = result.turnLog.some((l) => l.includes("L:") && l.includes("Affinity x2") && !l.includes("Riposte"));
    checkRiposteWhiff(chosenL.id, superEffOnL, ctxL);
    checkRiposteWhiff(chosenR.id, superEffOnR, ctxR);

    for (const line of result.turnLog) {
      if (line.startsWith("L:")) checkUnfollowedWindow(line, chosenL.id, ctxL);
      if (line.startsWith("R:")) checkUnfollowedWindow(line, chosenR.id, ctxR);
    }

    const postL = result.teamL[result.activeL] || teamL[activeL];
    const postR = result.teamR[result.activeR] || teamR[activeR];
    checkBraceWasted(chosenL.id, preL, teamL[activeL] && result.teamL[activeL] && result.teamL[activeL].braceArmed, ctxL);
    checkBraceWasted(chosenR.id, preR, teamR[activeR] && result.teamR[activeR] && result.teamR[activeR].braceArmed, ctxR);

    teamL = result.teamL; teamR = result.teamR; activeL = result.activeL; activeR = result.activeR;

    if (result.winner) break;
    if (teamL[activeL].hp <= 0 && teamL.some((f) => f.hp > 0)) { const t = chooseForcedSwitch(teamL, teamR[activeR]); if (t === null) break; activeL = t; }
    if (teamR[activeR].hp <= 0 && teamR.some((f) => f.hp > 0)) { const t = chooseForcedSwitch(teamR, teamL[activeL]); if (t === null) break; activeR = t; }
  }
}

function main() {
  const numBattles = parseInt(process.argv[2], 10) || 500;
  const playstyleNames = Object.keys(PLAYSTYLES);
  console.log(`Auditing ${numBattles} real AI-vs-AI battles for wasteful-decision red flags...`);
  const start = Date.now();
  for (let i = 0; i < numBattles; i++) {
    const left = randomAnchoredTeam(playstyleNames[i % playstyleNames.length]);
    const right = randomAnchoredTeam(playstyleNames[(i + 1) % playstyleNames.length]);
    auditOneBattle(left.slots, right.slots, i);
  }
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`Done in ${elapsed}s. ${flags.length} total flags across ${numBattles} battles.\n`);

  const byKind = {};
  for (const f of flags) (byKind[f.kind] = byKind[f.kind] || []).push(f);
  const kinds = Object.keys(byKind).sort((a, b) => byKind[b].length - byKind[a].length);
  for (const kind of kinds) {
    console.log(`${kind}: ${byKind[kind].length} occurrences`);
    byKind[kind].slice(0, 3).forEach((f) => console.log(`    battle ${f.battleId} turn ${f.turn} (${f.side}, ${f.aff}): ${f.detail}`));
    // For a wasted Mystic/Vampirism window: which move burned it, since that points at the cause.
    const followUps = {};
    for (const f of byKind[kind]) { const m = f.detail.match(/, then (\S+) \(a non-damaging move\)/); if (m) followUps[m[1]] = (followUps[m[1]] || 0) + 1; }
    if (Object.keys(followUps).length) console.log(`    burned by: ${Object.entries(followUps).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} x${v}`).join(", ")}`);
  }
  if (!kinds.length) console.log("No red flags found.");
  const infoKinds = Object.keys(infoCounts);
  if (infoKinds.length) console.log(`
Not flagged (legitimate plays): ${infoKinds.map((k) => `${k} ${infoCounts[k]}`).join(", ")}`);
}

if (require.main === module) main();
module.exports = { auditOneBattle, flags };
