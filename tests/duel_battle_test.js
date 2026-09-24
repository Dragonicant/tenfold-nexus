// Unit tests for duelBattles.js -- live two-human duel sessions, driven directly with a fake clock
// (every function takes an optional `now`), so turn deadlines and AI takeover can be tested
// without waiting out real minutes or running a server. No HTTP/DB: onFinish is a stub that
// records what the caller (index.js) would have persisted.
// Run: node tests/duel_battle_test.js
const duelBattles = require("../duelBattles.js");
const { replayBattleFromLog, mirrorBattleResult } = require("../game/battleEngine.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

let nextUserId = 900100;
function makeDuel(teamLSetup, teamRSetup, now) {
  const challenger = { id: nextUserId++, username: "Alice" };
  const target = { id: nextUserId++, username: "Bob" };
  const saved = [];
  duelBattles.start({
    challenger, target, teamLSetup, teamRSetup, tier: 1, teamSize: teamLSetup.length,
    onFinish: (duel, result) => { saved.push(result); return { L: 1, R: 2 }; },
  }, now);
  return { a: challenger.id, b: target.id, saved };
}

const fire = { cls: "Magic", aff: "Fire", boots: "Power", slot3: null, slot4: null, special: null };
const nature = { cls: "Magic", aff: "Nature", boots: "Tank", slot3: null, slot4: null, special: null };
const bow = { cls: "Ranged", aff: "Bow", boots: "Power", slot3: null, slot4: null, special: null };

// ---- Both sides see their own team on the left, and the turn waits for BOTH choices ----
{
  const t0 = 1_000_000;
  const { a, b } = makeDuel([fire], [nature, bow], t0);
  const sa = duelBattles.getState(a, t0), sb = duelBattles.getState(b, t0);
  check("challenger sees their own team on the left", sa.left.active.aff === "Fire" && sa.right.active.aff === "Nature");
  check("target sees their own team on the left", sb.left.active.aff === "Nature" && sb.right.active.aff === "Fire");
  check("the target's unrevealed bench is hidden from the challenger", sa.right.bench.some((x) => x.hidden && x.aff === null));
  check("each side gets its own legal moves", sa.legalActions.moves.length > 0 && sb.legalActions.moves.length > 0);
  check("the opponent is named from each side's perspective", sa.opponentName === "Bob" && sb.opponentName === "Alice");

  const afterA = duelBattles.submit(a, "basic_own", t0 + 1000);
  check("after choosing, the challenger is waiting on the opponent", afterA.waitingForOpponent === true && afterA.turnNum === 1);
  check("a waiting player has no actions to pick", afterA.legalActions.moves.length === 0);
  let dup = null; try { duelBattles.submit(a, "basic_own", t0 + 1100); } catch (e) { dup = e; }
  check("choosing twice in one turn is refused", dup && dup.status === 409);

  const afterB = duelBattles.submit(b, "basic_own", t0 + 2000);
  check("once both have chosen, the turn resolves", afterB.turnNum === 2 && afterB.lastTurn.log.length > 0);
  check("the new turn's deadline counts from when it resolved", afterB.msRemaining === duelBattles.TURN_MS);
}

// ---- A player who doesn't choose in time gets the AI's pick; an abandoned duel plays itself out ----
{
  const t0 = 2_000_000;
  const { a, b, saved } = makeDuel([fire], [nature], t0);
  duelBattles.submit(a, "basic_own", t0);
  const late = duelBattles.getState(a, t0 + duelBattles.TURN_MS + 1);
  check("a missed deadline auto-picks for the absent side and resolves the turn", late.finished || late.turnNum === 2, JSON.stringify(late).slice(0, 200));

  const muchLater = duelBattles.getState(b, t0 + duelBattles.TURN_MS * (duelBattles.MAX_TURNS + 5));
  check("a duel both players abandoned finishes by itself when next looked at", muchLater.finished === true);
  check("the finished duel was handed to onFinish exactly once", saved.length === 1);
  const r = saved[0];
  const replayed = replayBattleFromLog(r.startTeamL, r.startActiveL, r.startTeamR, r.startActiveR, r.actionLog);
  check("the persisted actionLog replays to the same winner", replayed.winner === r.winner, `replay=${replayed.winner} live=${r.winner}`);
}

// ---- Forced replacement: the fainted side picks who comes in, and the replay honours it ----
{
  const t0 = 3_000_000;
  const { a, b, saved } = makeDuel([fire], [nature, bow], t0);
  let now = t0, sawReplace = false;
  for (let i = 0; i < 30; i++) {
    now += 1000;
    const sb = duelBattles.getState(b, now);
    if (sb.finished) break;
    if (sb.awaitingForcedSwitch) {
      sawReplace = true;
      const sa = duelBattles.getState(a, now);
      check("the side that didn't faint waits during the replacement", sa.waitingForOpponent === true && sa.legalActions.moves.length === 0);
      duelBattles.submit(b, sb.legalActions.switches[0].id, now);
      const after = duelBattles.getState(a, now);
      check("the replacement is revealed to the opponent", after.right.active.aff === "Bow");
      break;
    }
    duelBattles.submit(a, "basic_own", now);
    duelBattles.submit(b, "basic_own", now);
  }
  check("Fire vs Nature forces a replacement within a few turns", sawReplace);
  // play it out and confirm the stored log round-trips
  for (let i = 0; i < 80 && !saved.length; i++) {
    now += 1000;
    for (const u of [a, b]) {
      const s = duelBattles.getState(u, now);
      if (!s || s.finished || s.waitingForOpponent) continue;
      const pick = s.awaitingForcedSwitch ? s.legalActions.switches[0].id : (s.legalActions.moves.find((m) => m.affordable) || s.legalActions.moves[0]).id;
      duelBattles.submit(u, pick, now);
    }
  }
  check("the duel eventually finishes", saved.length === 1);
  if (saved.length) {
    const r = saved[0];
    const replayed = replayBattleFromLog(r.startTeamL, r.startActiveL, r.startTeamR, r.startActiveR, r.actionLog);
    check("a duel with a player-chosen replacement replays to the same winner", replayed.winner === r.winner, `replay=${replayed.winner} live=${r.winner}`);
    const m = mirrorBattleResult(r);
    const mReplayed = replayBattleFromLog(m.startTeamL, m.startActiveL, m.startTeamR, m.startActiveR, m.actionLog);
    const flip = { L: "R", R: "L", draw: "draw" };
    check("the target's mirrored copy replays to the flipped winner", mReplayed.winner === flip[r.winner], `mirror=${mReplayed.winner} live=${r.winner}`);
  }
}

// ---- Forfeit, result reported once per side, and one duel at a time ----
{
  const t0 = 4_000_000;
  const { a, b, saved } = makeDuel([fire], [nature], t0);
  check("a player in a duel is marked active", duelBattles.activeFor(a, t0) && duelBattles.activeFor(b, t0));
  let busy = null;
  try { duelBattles.start({ challenger: { id: a, username: "Alice" }, target: { id: nextUserId++, username: "Carol" }, teamLSetup: [fire], teamRSetup: [bow], tier: 1, teamSize: 1 }, t0); } catch (e) { busy = e; }
  check("a player already in a duel can't start another", busy && busy.status === 409);

  const forfeitState = duelBattles.forfeit(a, t0 + 500);
  check("forfeiting ends the duel as a loss for the forfeiter", forfeitState.finished && forfeitState.winner === "R" && forfeitState.forfeit === "you");
  check("a forfeit is persisted, flagged, with the opponent as winner", saved.length === 1 && saved[0].forfeit === true && saved[0].winner === "R");
  check("the forfeiter's result is reported only once", duelBattles.getState(a, t0 + 600) === null);
  const sb = duelBattles.getState(b, t0 + 600);
  check("the opponent sees they won by forfeit", sb.finished && sb.winner === "L" && sb.forfeit === "opponent" && sb.battleId === 2);
  check("both are free to duel again", !duelBattles.activeFor(a, t0 + 700) && !duelBattles.activeFor(b, t0 + 700));
}

// ---- sweep() finishes an abandoned duel on time, without either player looking at it ----
{
  const t0 = 9_000_000;
  const { saved } = makeDuel([fire], [nature], t0);
  duelBattles.sweep(t0 + 1000);
  check("sweep leaves a duel alone before its deadline", saved.length === 0);
  duelBattles.sweep(t0 + duelBattles.TURN_MS * (duelBattles.MAX_TURNS + 5));
  check("sweep resolves an abandoned duel (so onFinish/the chat announcement fires)", saved.length === 1);
  duelBattles.sweep(t0 + duelBattles.TURN_MS * (duelBattles.MAX_TURNS + 6));
  check("sweep never finishes the same duel twice", saved.length === 1);
}

// ---- A duel whose onFinish throws (e.g. a failed save) is reported, never thrown out of sweep --
// sweep runs on a timer, where an uncaught throw would crash the whole server ----
{
  const t0 = 10_000_000;
  duelBattles.start({
    challenger: { id: nextUserId++, username: "Eve" }, target: { id: nextUserId++, username: "Fay" },
    teamLSetup: [fire], teamRSetup: [nature], tier: 1, teamSize: 1,
    onFinish: () => { throw new Error("save failed"); },
  }, t0);
  const errors = [];
  let threw = false;
  try { duelBattles.sweep(t0 + duelBattles.TURN_MS * (duelBattles.MAX_TURNS + 5), (e) => errors.push(e)); } catch { threw = true; }
  check("sweep survives a duel whose finish throws", !threw && errors.length === 1 && errors[0].message === "save failed", `threw=${threw} errors=${errors.length}`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
