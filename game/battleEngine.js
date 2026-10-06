// Server-authoritative battle resolution. This is the actual point of a server-side battle
// endpoint: the client sends roster IDs, never a battle RESULT, and the server is the only thing
// that ever runs resolveTeamTurn -- a client-trusted outcome would be trivially cheatable the
// moment real PvP exists. Both sides are AI-controlled for now (matches the "idle team" framing
// -- there's no live player input mid-battle yet); this is the exact decision-making pattern
// already proven correct in capture_battle.js, just returning a plain result object instead of
// writing a JSON file.
const { makeFighter, abilityOptions, scoreAiCandidates, fighterDisplayName } = require("./harness.js");
const { resolveTeamTurn, resolveActionId, CURRENT_RULES } = require("./scenario.js");
const { chooseTacticsAction } = require("./tactics.js");
const { kitLocked } = require("./tiers.js");

// Same status-tag list and per-turn snapshot shape as capture_battle.js, so a real player's
// battle can be replayed in battle-replay-viewer.html exactly like an AI-preset matchup can --
// this is what schema.sql's turn_log_json comment already promises ("matches the shape
// capture_battle.js already produces") but wasn't actually true until this was added.
//
// `lasts`: how the status ends --
//   "switch"   volatile: cleared when the fighter switches out (scenario.js VOLATILE_STATUS_KEYS) --
//              also covers a primed effect (used up by the next move) or a burn (ticks out over a
//              few turns) that switching cuts short early; the player-facing text (strings.js
//              statusEffectTitle) spells out which applies to a given status.
//   "cleanse"  non-volatile: survives switching, only Cleanse removes it
// `buff`: a positive status (Purge's targets) rather than a debuff. `persists` = survives a switch.
// replayFormat.js's STATUS_META mirrors label -> {lasts, buff} for the pages' chips; tests/tests.js
// checks the two agree, and that the "switch" set is exactly what switching out clears.
const STATUS_FLAGS = [
  { key: "frozen", label: "Frozen", lasts: "cleanse" },
  { key: "stunnedActive", label: "Stunned", lasts: "cleanse" },
  { key: "toxinActive", label: "Toxin", lasts: "cleanse" },
  { key: "chilled", label: "Chilled", lasts: "switch" },
  { key: "slowActive", label: "Slowed", lasts: "switch" },
  { key: "hamstrungActive", label: "Hamstrung", lasts: "switch" },
  { key: "grappleActive", label: "Grappled", lasts: "switch" },
  { key: "burnTurnsLeft", label: "Burning", lasts: "switch" },
  { key: "hasteActive", label: "Haste", lasts: "switch", buff: true },
  { key: "berserkActive", label: "Berserk", lasts: "switch", buff: true },
  { key: "fierceActive", label: "Fierce", lasts: "switch", buff: true },
  { key: "insanityActive", label: "Insanity", lasts: "switch", buff: true },
  { key: "toughenActive", label: "Toughen", lasts: "switch", buff: true },
  { key: "invincibleActive", label: "Invincible", lasts: "switch", buff: true },
  { key: "braceArmed", label: "Braced", lasts: "switch", buff: true },
  { key: "mysticArmed", label: "Mystic", lasts: "switch", buff: true },
  { key: "vampirismPending", label: "Vampirism", lasts: "switch", buff: true },
].map((s) => ({ ...s, buff: !!s.buff, persists: s.lasts !== "switch" }));
function statusTagsFor(fighter) {
  return STATUS_FLAGS.filter(({ key }) => fighter[key]).map(({ label }) => label);
}
// The log line for a fainted fighter's replacement coming in ("L sends in Fire Mage."). Written into the turn's
// log by both runBattleFromTeams and replayBattleFromLog, so a saved battle's replay says who came in.
const sentInLine = (side, fighter) => `${side} sends in ${fighterDisplayName(fighter.aff, fighter.cls)}.`;

function snapshotSide(team, activeIdx) {
  const active = team[activeIdx];
  // Under Fair Fight levels play no part in the fight, so they're left out of what a replay shows
  // (and the replay is told Fair Fight was on, so it can say so).
  const fair = !!active.fairFight;
  return {
    fairFight: fair,
    active: {
      aff: active.aff, cls: active.cls, level: fair ? undefined : active.level,
      hp: active.hp, maxHp: active.maxHp, mana: active.mana, maxMana: active.maxMana,
      statuses: statusTagsFor(active),
    },
    bench: team.map((f, i) => ({
      aff: f.aff, cls: f.cls, level: f.fairFight ? undefined : f.level, hp: f.hp, maxHp: f.maxHp, isActive: i === activeIdx, alive: f.hp > 0,
    })),
  };
}

function computeFighterMoves(f) {
  const opts = abilityOptions({ cls: f.cls, aff: f.aff });
  // basicsOnly (Tier 1 campaign track, see EARLY_GAME_TRACK_DESIGN.md): no Signature, Slot 3/4 --
  // own basic only. Not just "no slot3/slot4 configured" -- Signature is otherwise always free
  // and unconditional, so it has to be excluded explicitly here, not by omission upstream.
  if (f.basicsOnly) return [opts.slot1];
  // Slot 3/4 aren't gated here at all -- f.slot3Id/f.slot4Id simply won't be set yet if the
  // account's tier hasn't reached KIT_TIER_UNLOCKS.slot3/slot4 (see toPlayerFighterSetup in
  // index.js for the player side, rosterGenerator.js's slotFor for NPCs), so an
  // unlocked id just fails to .find() and drops out below. No account tier exists on a battle-time
  // fighter object to check here even if it wanted to.
  const s3 = opts.slot3choices.find((a) => a.id === f.slot3Id);
  const s4 = opts.slot4choices.find((a) => a.id === f.slot4Id);
  // Signature unlocks at level 11, the same level Tactics and Boots do (see tactics-system-spec.md
  // and index.js's toPlayerFighterSetup) -- gated only for real player characters
  // (`isPlayerCharacter`, set by index.js when building a battle setup from an owned `characters`
  // row). Procedurally generated NPC opponents never carry that flag and never carry a meaningful
  // `level` either (rosterGenerator.js doesn't set one, so it defaults to makeFighter's
  // `level = 1`) -- gating on level here unconditionally would have silently stripped Signature
  // from every NPC in the game instead of just under-11 players.
  const signatureLocked = kitLocked(f, "slot2");
  return [opts.slot1, signatureLocked ? null : opts.slot2, s3, s4].filter(Boolean);
}
function computeFighterSpecial(f) {
  if (f.basicsOnly) return null;
  const opts = abilityOptions({ cls: f.cls, aff: f.aff });
  return !f.specialUsed ? opts.specialChoices.find((a) => a.id === f.specialId) : null;
}
function computeSwitchTargets(team, activeIdx) {
  return team.map((tf, i) => ({ tf, i })).filter(({ i }) => i !== activeIdx).map(({ tf, i }) => ({
    id: `switch_${i}`, name: "switch", manaCost: 0, targetIndex: i, isSwitch: true, dead: tf.hp <= 0,
    charId: tf.charId, // which CHARACTER this is (Tactics' switch rules point at a character, not a position)
    cls: tf.cls, // lets designer-only boss rules ask "does this bench fighter counter the enemy?"
  }));
}
function perfectKnowledgeOf(trueBoots) {
  const belief = { Fast: 0, Power: 0, Tank: 0 };
  // trueBoots is falsy for a Tier 1 (no-boots-yet) fighter -- leave the belief all-zero rather
  // than writing a bogus "null"-keyed entry into it (JS coerces belief[null] to the string key
  // "null", which downstream boots-guessing code then can't look up in BOOTS, crashing). This is
  // only a heuristic AI scoring input, not the fighter's real (correctly boots-less) stats used
  // for actual damage/speed resolution, so an all-zero belief here just means the AI's opponent
  // turn-order guess arbitrarily defaults to Fast rather than knowing there are no boots at all.
  if (trueBoots) belief[trueBoots] = 1;
  return { bootsBelief: belief, knownSlot3: true, knownSlot4: true, knownSpecial: true };
}
function resolveAiActionId(id, fighter) {
  // `id` is kept on the returned object in both branches (resolveActionId already does this for
  // real moves) -- battle replay reconstruction persists exactly this id per turn per side and
  // re-resolves it later via resolveSubmittedActionId, so losing it here would make a switch
  // turn unreplayable.
  if (id.startsWith("switch_")) return { kind: "switch", targetIndex: parseInt(id.slice("switch_".length), 10), id };
  return resolveActionId(id, fighter.cls, fighter.aff);
}
// Same id resolution the AI path uses (resolveAiActionId), exposed under a name that doesn't
// imply "AI" -- a manual/human-submitted action id is resolved exactly the same way, since the
// engine has never distinguished "AI's action" from "player's action" as different kinds of
// input (see battle-prototype.jsx's getAction/setActionL/setActionR -- one interface, either
// side can be a human clicking a button or code choosing on their behalf).
const resolveSubmittedActionId = resolveAiActionId;
function chooseAction(activeFighter, activeIdx, team, oppActiveFighter, oppTeam) {
  const moves = computeFighterMoves(activeFighter);
  const special = computeFighterSpecial(activeFighter);
  const switches = computeSwitchTargets(team, activeIdx);
  // Every PLAYER character carries `tacticsRules` (index.js's toPlayerFighterSetup always attaches
  // them -- default: no rules, fallback Slot 1) and acts strictly by them, never the heuristic scorer.
  // Only NPC opponents use the scorer below. See tactics-system-spec.md and game/tactics.js.
  if (activeFighter.tacticsRules) {
    const candidate = chooseTacticsAction(activeFighter, oppActiveFighter, special, switches, activeFighter.tacticsRules);
    if (candidate) return resolveAiActionId(candidate.id, activeFighter);
    // null = a designer-only "ai" fallback (boss scripts): nothing scripted fired, use the scorer below.
  }
  const knowledge = perfectKnowledgeOf(oppActiveFighter.boots);
  const candidates = scoreAiCandidates(activeFighter, team, oppActiveFighter, knowledge, moves, special, switches, oppTeam);
  let id = candidates.length ? candidates[0].id : "basic_own";
  if (activeFighter.aiMoveNoise > 0 && Math.random() < activeFighter.aiMoveNoise) {
    const movesOnly = candidates.filter((c) => !String(c.id).startsWith("switch_"));
    if (movesOnly.length) id = movesOnly[Math.floor(Math.random() * movesOnly.length)].id;
  }
  return resolveAiActionId(id, activeFighter);
}
function chooseForcedSwitch(team) {
  const alive = team.map((f, i) => i).filter((i) => team[i].hp > 0);
  return alive.length ? alive[0] : null;
}

// Builds the two instantiated teams a battle starts from -- shared by runBattle (full-auto) and
// game/manualBattle.js (one action at a time, human-driven). Also sets the starting active
// fighter's `revealed` flag on each side, matching the exact convention battle-prototype.jsx's
// own React state-init already uses ("starting lead fighter is on the field from turn 1") --
// this field is a plain data flag on the fighter object, not something resolveTeamTurn itself
// maintains, so whatever drives the battle (this file, or the JSX) is responsible for flipping
// it on the initial pair and on every subsequent switch-in.
function instantiateSide(setup) {
  const team = setup.map((s) => {
    const f = makeFighter(s.cls, s.aff, s.boots, s.slot3, s.slot4, s.special, s.basicsOnly, s.level, s.fairFight);
    // Carried straight onto the fighter object rather than threaded through makeFighter's own
    // params: these are purely about which decision-making path chooseAction takes, not core
    // combat resolution, so they stay out of harness.js.
    if (s.isPlayerCharacter) f.isPlayerCharacter = true;
    if (s.charId != null) f.charId = s.charId;
    if (s.tacticsRules) f.tacticsRules = s.tacticsRules;
    // An NPC's difficulty dial (index.js AI_MOVE_NOISE): the chance, each turn, that it picks a random move instead of
    // its best option. Never a random switch -- those waste turns far more than a weaker move (tools/ai_report.md).
    if (s.aiMoveNoise > 0) f.aiMoveNoise = s.aiMoveNoise;
    return f;
  });
  if (team[0]) team[0].revealed = true;
  return team;
}
function instantiateTeams(teamLSetup, teamRSetup) {
  return { teamL: instantiateSide(teamLSetup), teamR: instantiateSide(teamRSetup) };
}

// The actual turn-resolution loop, shared by runBattle (fresh full-HP teams from setup) and the
// PvE ladder streak's "push" leg (game/ladderStreaks.js's caller in index.js), which carries an
// already-instantiated, still-damaged teamL over from the previous leg instead of starting fresh
// -- HP/mana/statuses/specialUsed, everything, per the streak spec's "no reset on Push" rule.
// Exposes finalTeamL/finalActiveL (and the R-side equivalents) in its return so a caller can
// persist exactly that state for the next leg.
// `rules`: the battle-rules version to fight under -- always the current one in the game; older versions only for
// tools/make_replay_corpus.js, which records battles under every version to guard old replays.
function runBattleFromTeams(teamL, activeL, teamR, activeR, maxTurns = 60, rules = CURRENT_RULES) {
  // Captured before anything below reassigns the teamL/activeL etc. locals -- these references
  // are never mutated in place (resolveTeamTurn always returns fresh team arrays), so they're
  // exactly the starting state a later replayBattleFromLog(startTeamL, startActiveL, ...) needs
  // to regenerate this same battle from actionLog alone.
  const startTeamL = teamL, startActiveL = activeL, startTeamR = teamR, startActiveR = activeR;
  const initial = { left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) };
  const fullLog = [];
  const turnRecords = [];
  // The lean record of what actually happened, turn by turn: which action id each side took
  // (not the AI's live die-roll, so a non-deterministic NPC pick is captured as data, never
  // re-rolled), which side actually won the speed-tie coin flip if it mattered, and which bench
  // index a forced switch (fainted active fighter) actually sent in. Together with startTeamL/R,
  // this is everything replayBattleFromLog needs to regenerate turnRecords byte-for-byte later --
  // see its own comment for why that's possible for this engine. Storing this alongside
  // turnRecords costs almost nothing (a few bytes/turn) but this is what a caller (index.js's
  // saveBattle) should persist instead of turnRecords, since turnRecords itself is ~8x larger and
  // fully re-derivable from this.
  const actionLog = [];
  const finish = (winner, turn, halfEtc) => {
    turnRecords.push({ turnNum: turn, log: halfEtc.log, half: halfEtc.half, left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) });
    return { winner, turns: turn, log: fullLog, initial, turnRecords, actionLog, startTeamL, startActiveL, startTeamR, startActiveR, finalTeamL: teamL, finalActiveL: activeL, finalTeamR: teamR, finalActiveR: activeR };
  };

  for (let turn = 1; turn <= maxTurns; turn++) {
    if (!teamL.some((f) => f.hp > 0) || !teamR.some((f) => f.hp > 0)) break;
    const A = chooseAction(teamL[activeL], activeL, teamL, teamR[activeR], teamR);
    const B = chooseAction(teamR[activeR], activeR, teamR, teamL[activeL], teamL);
    let mid = null;
    const result = resolveTeamTurn({ teamL, activeL, teamR, activeR }, A, B, turn, (m) => { mid = m; }, undefined, rules);
    // resolveTeamTurn's own firstSide (always correct, switch turns included -- see its comment)
    // is what actionLog needs for replay determinism; `mid.firstSide` (when it fires) is always
    // the same value, just also carries the half-turn preview snapshot the live UI wants.
    const entry = { a: A.id, b: B.id, first: result.firstSide, switchL: null, switchR: null };
    actionLog.push(entry);
    const half = mid ? {
      firstSide: mid.firstSide, log: mid.logSoFar,
      left: snapshotSide(mid.teamL, mid.activeL), right: snapshotSide(mid.teamR, mid.activeR),
    } : null;
    fullLog.push(...result.turnLog);
    teamL = result.teamL; teamR = result.teamR; activeL = result.activeL; activeR = result.activeR;
    if (result.winner) return finish(result.winner, turn, { log: result.turnLog, half });
    const sentIn = []; // who replaced a fighter that fainted this turn
    if (teamL[activeL].hp <= 0 && teamL.some((f) => f.hp > 0)) {
      const t = chooseForcedSwitch(teamL);
      if (t === null) return finish("R", turn, { log: result.turnLog, half });
      activeL = t;
      entry.switchL = t;
      sentIn.push(sentInLine("L", teamL[t]));
    }
    if (teamR[activeR].hp <= 0 && teamR.some((f) => f.hp > 0)) {
      const t = chooseForcedSwitch(teamR);
      if (t === null) return finish("L", turn, { log: result.turnLog, half });
      activeR = t;
      entry.switchR = t;
      sentIn.push(sentInLine("R", teamR[t]));
    }
    fullLog.push(...sentIn);
    turnRecords.push({ turnNum: turn, log: sentIn.length ? [...result.turnLog, ...sentIn] : result.turnLog, half, left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) });
  }
  return { winner: "draw", turns: maxTurns, log: fullLog, initial, turnRecords, actionLog, startTeamL, startActiveL, startTeamR, startActiveR, finalTeamL: teamL, finalActiveL: activeL, finalTeamR: teamR, finalActiveR: activeR };
}

// Regenerates a battle's full turnRecords (the shape battle-replay-viewer.html/replayFormat.js
// expect) from the lean {initial fighters, actionLog} pair runBattleFromTeams produces -- this is
// what makes storing only the lean form safe: the engine has exactly one non-deterministic
// decision per turn (the speed-tie coin flip, see battle-prototype.jsx's resolveSinglePairTurn)
// and actionLog already records its outcome, plus the action id each side actually took (so an
// NPC's own randomized pick is replayed as the recorded id, never re-rolled). Everything else --
// damage, statuses, mana, switches -- is pure arithmetic on those inputs, so this reproduces the
// original turnRecords/log exactly, not an approximation of them.
//
// teamL/teamR must be the actual starting Fighter objects (instantiateTeams' output for a fresh
// battle, or the carried-over finalTeamL/finalTeamR of a ladder-streak Push leg) -- NOT the
// slimmed-down snapshotSide() shape, which drops fields (boots, slot ids, tacticsRules, ...)
// this needs to resolve actions and speed correctly.
// `rules`: the battle-rules version the battle was FOUGHT under (scenario.js CURRENT_RULES) -- a saved
// battle replays under its own version, so a later rules change can't rewrite old fights.
function replayBattleFromLog(teamL, activeL, teamR, activeR, actionLog, rules = CURRENT_RULES) {
  const initial = { left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) };
  const fullLog = [];
  const turnRecords = [];
  // Mirrors runBattleFromTeams's own finish()/loop structure exactly (same order of operations,
  // same early-return points) so this stays easy to audit against it -- the only real
  // differences are the two lines marked below.
  const finish = (winner) => ({ winner, turns: turnRecords.length, log: fullLog, initial, turnRecords });

  for (let i = 0; i < actionLog.length; i++) {
    const turn = i + 1;
    const { a, b, first, switchL, switchR } = actionLog[i];
    const A = resolveSubmittedActionId(a, teamL[activeL]); // was chooseAction(...) in a live battle
    const B = resolveSubmittedActionId(b, teamR[activeR]); // was chooseAction(...) in a live battle
    let mid = null;
    const result = resolveTeamTurn({ teamL, activeL, teamR, activeR }, A, B, turn, (m) => { mid = m; }, first || undefined, rules); // forcedFirstSide added
    const half = mid ? {
      firstSide: mid.firstSide, log: mid.logSoFar,
      left: snapshotSide(mid.teamL, mid.activeL), right: snapshotSide(mid.teamR, mid.activeR),
    } : null;
    fullLog.push(...result.turnLog);
    teamL = result.teamL; teamR = result.teamR; activeL = result.activeL; activeR = result.activeR;
    if (result.winner) {
      turnRecords.push({ turnNum: turn, log: result.turnLog, half, left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) });
      return finish(result.winner);
    }
    const sentIn = []; // who replaced a fighter that fainted this turn (same lines runBattleFromTeams writes)
    if (teamL[activeL].hp <= 0 && teamL.some((f) => f.hp > 0)) {
      // Prefer the recorded index over chooseForcedSwitch's "first alive" default -- for a
      // manual battle this is the actual living teammate the PLAYER chose, which can differ from
      // "first alive"; recording it for every battle (not just manual ones) keeps this one code
      // path correct for both instead of needing to know which kind of battle it's replaying.
      const t = switchL != null ? switchL : chooseForcedSwitch(teamL);
      if (t === null) {
        turnRecords.push({ turnNum: turn, log: result.turnLog, half, left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) });
        return finish("R");
      }
      activeL = t;
      sentIn.push(sentInLine("L", teamL[t]));
    }
    if (teamR[activeR].hp <= 0 && teamR.some((f) => f.hp > 0)) {
      const t = switchR != null ? switchR : chooseForcedSwitch(teamR);
      if (t === null) {
        turnRecords.push({ turnNum: turn, log: result.turnLog, half, left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) });
        return finish("L");
      }
      activeR = t;
      sentIn.push(sentInLine("R", teamR[t]));
    }
    fullLog.push(...sentIn);
    turnRecords.push({ turnNum: turn, log: sentIn.length ? [...result.turnLog, ...sentIn] : result.turnLog, half, left: snapshotSide(teamL, activeL), right: snapshotSide(teamR, activeR) });
  }
  return finish("draw");
}

// setup: [{cls, aff, boots, slot3, slot4, special}, ...] -- the plain shape already used
// throughout meta_sim.js/ai_presets.js/capture_battle.js, so anything that already produces
// legal rosters in this codebase can feed straight into this without translation.
function runBattle(teamLSetup, teamRSetup, maxTurns = 60) {
  const { teamL, teamR } = instantiateTeams(teamLSetup, teamRSetup);
  return runBattleFromTeams(teamL, 0, teamR, 0, maxTurns);
}

// A real PvP duel (see index.js's saveDuelBattle) runs ONCE via runBattle -- teamL is the
// challenger, teamR is the target -- but schema.sql's `battles` table hard-assumes "L is always
// the requesting user's side" (see its comment on `winner`), and every existing reader
// (expandLeanRecord/summarizeLeanTeams, battle-replay-viewer.html, the inline replay) is built on
// that assumption. Rather than teaching all of that code a second "which side is 'mine'" case,
// this produces a relabeled COPY of a finished result with every L/R-tagged field swapped, so the
// target's own battle-history row can be saved via the exact same saveBattle() call the
// challenger's row uses, just fed this instead of the original result. This is pure relabeling,
// never a re-simulation -- the fight only ever actually runs once, so both participants' stored
// rows always agree on what happened, byte for byte, just from opposite sides.
function flipSide(side) {
  return side === "L" ? "R" : side === "R" ? "L" : side;
}
function mirrorBattleResult(result) {
  return {
    winner: flipSide(result.winner),
    turns: result.turns,
    log: result.log, // flavor text describes moves/names, never "L"/"R" -- nothing to swap
    initial: { left: result.initial.right, right: result.initial.left },
    turnRecords: result.turnRecords.map((r) => ({
      turnNum: r.turnNum,
      log: r.log,
      half: r.half && { firstSide: flipSide(r.half.firstSide), log: r.half.log, left: r.half.right, right: r.half.left },
      left: r.right,
      right: r.left,
    })),
    actionLog: result.actionLog.map((e) => ({ a: e.b, b: e.a, first: flipSide(e.first), switchL: e.switchR, switchR: e.switchL })),
    startTeamL: result.startTeamR, startActiveL: result.startActiveR,
    startTeamR: result.startTeamL, startActiveR: result.startActiveL,
    finalTeamL: result.finalTeamR, finalActiveL: result.finalActiveR,
    finalTeamR: result.finalTeamL, finalActiveR: result.finalActiveL,
    forfeit: result.forfeit, // a forfeited duel's winner isn't derivable from its actionLog (see index.js's expandLeanRecord)
  };
}

module.exports = {
  runBattle, runBattleFromTeams, replayBattleFromLog, instantiateTeams, instantiateSide, snapshotSide,
  computeFighterMoves, computeFighterSpecial, computeSwitchTargets,
  chooseAction, chooseForcedSwitch, resolveSubmittedActionId, mirrorBattleResult, STATUS_FLAGS,
};
