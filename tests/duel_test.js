// Drives the REAL running server's duel-from-chat PvP (see index.js's /duel/* routes and
// duelChallenges.js): format matches the lower of the two players' tiers, a challenge/accept
// flow between two real accounts that plays out as a LIVE duel (both sides submit actions via
// /duel/battle/*, see duelBattles.js), and the two resulting battle-history rows agree with each
// other from opposite sides. Requires the server already running (node index.js) on :3001, or on
// DUEL_TEST_BASE if set.
// Run: node tests/duel_test.js
const { uid, testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { run: dbRun } = require("../db.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

const BASE = process.env.DUEL_TEST_BASE || "http://localhost:3001";
async function makeAccount(tag) {
  const username = testName(`duel_${tag}`);
  const signup = await (await fetch(`${BASE}/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "password123" }) })).json();
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${signup.token}` };
  const call = async (method, path, body) => {
    const res = await fetch(`${BASE}${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  const me = (await call("GET", "/me")).data.user;
  const char = (await call("POST", "/characters", { cls: "Magic", aff: "Fire" })).data.character;
  return { username, userId: me.id, call, char };
}

async function main() {
  // ---- Format follows the LOWER tier ----
  const low = await makeAccount("low");
  const high = await makeAccount("high");
  dbRun("UPDATE users SET tier = 3 WHERE id = ?", [high.userId]);
  let matchup = (await low.call("GET", `/duel/matchup/${high.userId}`)).data;
  check("format tier follows the lower of the two players", matchup.tier === 1, JSON.stringify(matchup));
  check("team size matches the lower tier (1v1)", matchup.teamSize === 1, JSON.stringify(matchup));
  dbRun("UPDATE users SET tier = 3 WHERE id = ?", [low.userId]);
  matchup = (await low.call("GET", `/duel/matchup/${high.userId}`)).data;
  check("equal tiers gives that tier's own team size (3v3)", matchup.tier === 3 && matchup.teamSize === 3, JSON.stringify(matchup));
  dbRun("UPDATE users SET tier = 1 WHERE id = ?", [low.userId]); // reset for the flow tests below

  check("challenging yourself is rejected", (await low.call("GET", `/duel/matchup/${low.userId}`)).status === 400);

  // ---- Full challenge -> accept flow ----
  const a = await makeAccount("a");
  const b = await makeAccount("b");
  const created = await a.call("POST", "/duel/challenges", { targetUserId: b.userId, characterIds: [a.char.id] });
  check("challenge is created", created.status === 201 && created.data.challenge.tier === 1, JSON.stringify(created.data));

  let bIncoming = (await b.call("GET", "/duel/challenges")).data.incoming;
  check("target sees the incoming challenge", bIncoming.length === 1 && bIncoming[0].challengerName === a.username, JSON.stringify(bIncoming));
  let aOutgoing = (await a.call("GET", "/duel/challenges")).data.outgoing;
  check("challenger sees their own outgoing challenge", aOutgoing.length === 1 && aOutgoing[0].targetName === b.username, JSON.stringify(aOutgoing));

  const accepted = await b.call("POST", `/duel/challenges/${created.data.challenge.id}/accept`, { characterIds: [b.char.id] });
  check("accept starts a live duel", accepted.status === 200 && accepted.data.state && accepted.data.state.finished === false && accepted.data.state.turnNum === 1, JSON.stringify(accepted.data).slice(0, 300));
  check("the challenger's poll notices they're now in a duel", (await a.call("GET", "/duel/challenges")).data.inDuel === true);
  const aStart = (await a.call("GET", "/duel/battle")).data.state;
  check("the challenger sees the duel from their own side", aStart && aStart.left.active.aff === "Fire" && aStart.opponentName === b.username, JSON.stringify(aStart).slice(0, 300));

  const aChoice = await a.call("POST", "/duel/battle/action", { actionId: "basic_own" });
  check("after one side chooses, it waits on the other", aChoice.status === 200 && aChoice.data.state.waitingForOpponent === true, JSON.stringify(aChoice.data).slice(0, 300));
  check("the same side can't choose twice in a turn", (await a.call("POST", "/duel/battle/action", { actionId: "basic_own" })).status === 409);
  const bChoice = await b.call("POST", "/duel/battle/action", { actionId: "basic_own" });
  check("once both choose, the turn resolves", bChoice.status === 200 && (bChoice.data.state.finished || bChoice.data.state.turnNum === 2), JSON.stringify(bChoice.data).slice(0, 300));

  // Play it out: each side submits whenever it's their move (1v1 Fire vs Fire, so no replacements).
  let targetResult = bChoice.data.state.finished ? bChoice.data.state : null;
  let challengerResult = null;
  for (let turn = 0; turn < 80 && !(targetResult && challengerResult); turn++) {
    for (const [p, isTarget] of [[a, false], [b, true]]) {
      if (isTarget ? targetResult : challengerResult) continue;
      const st = (await p.call("GET", "/duel/battle")).data.state;
      if (!st) continue;
      if (st.finished) { if (isTarget) targetResult = st; else challengerResult = st; continue; }
      if (st.waitingForOpponent) continue;
      const pick = st.awaitingForcedSwitch ? st.legalActions.switches[0].id : (st.legalActions.moves.find((m) => m.affordable) || st.legalActions.moves[0]).id;
      const r = (await p.call("POST", "/duel/battle/action", { actionId: pick })).data.state;
      if (r && r.finished) { if (isTarget) targetResult = r; else challengerResult = r; }
    }
  }
  check("both sides get the finished result", !!targetResult && !!challengerResult, JSON.stringify({ targetResult, challengerResult }).slice(0, 300));
  check("the result is only reported once", (await b.call("GET", "/duel/battle")).status === 404);

  const targetBattle = (await b.call("GET", `/battles/${targetResult.battleId}`)).data.battle;
  check("target's own row is a pvp_user battle against the challenger", targetBattle.opponent_kind === "pvp_user" && targetBattle.opponent_user_id === a.userId, JSON.stringify(targetBattle));

  const challengerBattles = (await a.call("GET", "/battles")).data.battles;
  const challengerRow = challengerBattles.find((x) => x.opponent_kind === "pvp_user");
  check("challenger also gets their own mirrored row, against the target", !!challengerRow && challengerRow.opponent_user_id === b.userId, JSON.stringify(challengerRow));
  const challengerBattle = (await a.call("GET", `/battles/${challengerRow.id}`)).data.battle;
  const winnerFromChallengerSide = challengerBattle.record.winner; // 'L' | 'R' | 'draw', L = challenger (a)
  const winnerFromTargetSide = targetBattle.record.winner; // L = target (b)
  const flip = { L: "R", R: "L", draw: "draw" };
  check("the two stored rows agree on the outcome from opposite sides", flip[winnerFromChallengerSide] === winnerFromTargetSide, `challengerSide=${winnerFromChallengerSide} targetSide=${winnerFromTargetSide}`);

  check("the challenge is gone once resolved", (await a.call("GET", "/duel/challenges")).data.outgoing.length === 0);

  // ---- Decline ----
  const c = await makeAccount("c");
  const d = await makeAccount("d");
  const declineChallenge = (await c.call("POST", "/duel/challenges", { targetUserId: d.userId, characterIds: [c.char.id] })).data.challenge;
  const declineResult = await d.call("POST", `/duel/challenges/${declineChallenge.id}/decline`, {});
  check("target can decline", declineResult.status === 200);
  check("a declined challenge no longer shows up for either side", (await c.call("GET", "/duel/challenges")).data.outgoing.length === 0 && (await d.call("GET", "/duel/challenges")).data.incoming.length === 0);

  // ---- Cancel ----
  const e = await makeAccount("e");
  const f = await makeAccount("f");
  const cancelChallenge = (await e.call("POST", "/duel/challenges", { targetUserId: f.userId, characterIds: [e.char.id] })).data.challenge;
  check("challenger can cancel their own outgoing challenge", (await e.call("POST", `/duel/challenges/${cancelChallenge.id}/cancel`, {})).status === 200);
  check("a cancelled challenge is gone for the target too", (await f.call("GET", "/duel/challenges")).data.incoming.length === 0);

  // ---- Validation ----
  const g = await makeAccount("g");
  const h = await makeAccount("h");
  dbRun("UPDATE users SET tier = 3 WHERE id = ?", [g.userId]);
  dbRun("UPDATE users SET tier = 3 WHERE id = ?", [h.userId]); // 3v3, but each account only owns 1 character
  check("too many characters for the format is rejected", (await g.call("POST", "/duel/challenges", { targetUserId: h.userId, characterIds: [g.char.id, 999999, 999998] })).status === 400);
  check("a character you don't own is rejected", (await g.call("POST", "/duel/challenges", { targetUserId: h.userId, characterIds: [999999] })).status === 400);

  // ---- Duels ignore the cooldown ring entirely: accepting works mid-cooldown and leaves it as-is ----
  const i = await makeAccount("i");
  const j = await makeAccount("j");
  const cdChallenge = (await i.call("POST", "/duel/challenges", { targetUserId: j.userId, characterIds: [i.char.id] })).data.challenge;
  const cdEnds = new Date(Date.now() + 60000).toISOString();
  dbRun("UPDATE users SET cooldown_ends_at = ? WHERE id = ?", [cdEnds, i.userId]);
  const jCooldownBefore = (await j.call("GET", "/me")).data.user.cooldown_ends_at;
  const cdAccept = await j.call("POST", `/duel/challenges/${cdChallenge.id}/accept`, { characterIds: [j.char.id] });
  check("accept works while the challenger is on cooldown", cdAccept.status === 200 && !!cdAccept.data.state, JSON.stringify(cdAccept.data).slice(0, 200));
  check("starting a duel leaves the target's cooldown alone", (await j.call("GET", "/me")).data.user.cooldown_ends_at === jCooldownBefore);

  const k = await makeAccount("k");
  const busyChallenge = (await k.call("POST", "/duel/challenges", { targetUserId: j.userId, characterIds: [k.char.id] })).data.challenge;
  check("a player already in a duel can't accept another", (await j.call("POST", `/duel/challenges/${busyChallenge.id}/accept`, { characterIds: [j.char.id] })).status === 409);

  // ---- Forfeit ends it immediately, the opponent wins, and the stored replay agrees ----
  const forfeited = await i.call("POST", "/duel/battle/forfeit", {});
  check("forfeit ends the duel as the forfeiter's loss", forfeited.status === 200 && forfeited.data.state.finished && forfeited.data.state.winner === "R", JSON.stringify(forfeited.data));
  const jResult = (await j.call("GET", "/duel/battle")).data.state;
  check("the opponent is told they won by forfeit", !!jResult && jResult.winner === "L" && jResult.forfeit === "opponent", JSON.stringify(jResult));
  const jBattle = (await j.call("GET", `/battles/${jResult.battleId}`)).data.battle;
  check("a forfeited duel's replay shows the right winner (not a draw)", jBattle.record.winner === "L", JSON.stringify(jBattle.record.winner));
  const iMe = (await i.call("GET", "/me")).data.user;
  check("the challenger's own cooldown was never touched by the duel", iMe.cooldown_ends_at === cdEnds, `${iMe.cooldown_ends_at} vs ${cdEnds}`);

  // ---- Fair fight: turns off the level-gap damage bonus for that one duel, nothing else ----
  // Plays a duel to completion the same way the main flow test above does, returning the
  // CHALLENGER's own finished battle record (so its log can be inspected for a "Level x" note --
  // harness.js only ever labels the ATTACKER's own share of the level-gap bonus that way).
  async function playDuelToCompletion(challenger, target) {
    let challengerResult = null, targetResult = null;
    for (let turn = 0; turn < 80 && !(targetResult && challengerResult); turn++) {
      for (const [p, isTarget] of [[challenger, false], [target, true]]) {
        if (isTarget ? targetResult : challengerResult) continue;
        const st = (await p.call("GET", "/duel/battle")).data.state;
        if (!st || st.waitingForOpponent) continue;
        if (st.finished) { if (isTarget) targetResult = st; else challengerResult = st; continue; }
        const pick = st.awaitingForcedSwitch ? st.legalActions.switches[0].id : (st.legalActions.moves.find((m) => m.affordable) || st.legalActions.moves[0]).id;
        const r = (await p.call("POST", "/duel/battle/action", { actionId: pick })).data.state;
        if (r && r.finished) { if (isTarget) targetResult = r; else challengerResult = r; }
      }
    }
    return (await challenger.call("GET", `/battles/${challengerResult.battleId}`)).data.battle;
  }

  const l = await makeAccount("l"); // challenger -- level 100, huge edge over m if fairFight didn't apply
  const m = await makeAccount("m");
  dbRun("UPDATE characters SET level = 100 WHERE id = ?", [l.char.id]);

  const ffChallenge = (await l.call("POST", "/duel/challenges", { targetUserId: m.userId, characterIds: [l.char.id], fairFight: true })).data.challenge;
  check("a challenge can be marked Fair fight", ffChallenge.fairFight === true, JSON.stringify(ffChallenge));
  check("the target's incoming view shows it's a Fair fight", (await m.call("GET", "/duel/challenges")).data.incoming[0].fairFight === true);
  const ffAccept = await m.call("POST", `/duel/challenges/${ffChallenge.id}/accept`, { characterIds: [m.char.id] });
  check("the live duel state itself reports fairFight", ffAccept.data.state.fairFight === true, JSON.stringify(ffAccept.data.state).slice(0, 200));
  const ffBattle = await playDuelToCompletion(l, m);
  // record has no single top-level log -- each turn's own log lives in record.turns[i].log (see
  // expandLeanRecord/replayBattleFromLog's turnRecords).
  const allLines = (battle) => battle.record.turns.flatMap((t) => t.log);
  check("with Fair fight on, no hit ever shows a Level bonus despite the huge level gap", !allLines(ffBattle).some((line) => line.includes("Level x")), allLines(ffBattle).join(" | ").slice(0, 500));

  const n = await makeAccount("n"); // same level gap, Fair fight OFF -- the control: proves the gap really would trigger it
  const o = await makeAccount("o");
  dbRun("UPDATE characters SET level = 100 WHERE id = ?", [n.char.id]);
  const normalChallenge = (await n.call("POST", "/duel/challenges", { targetUserId: o.userId, characterIds: [n.char.id] })).data.challenge;
  check("omitting fairFight defaults to off", normalChallenge.fairFight === false, JSON.stringify(normalChallenge));
  await o.call("POST", `/duel/challenges/${normalChallenge.id}/accept`, { characterIds: [o.char.id] });
  const normalBattle = await playDuelToCompletion(n, o);
  check("...and without it, the SAME level gap really does show the Level bonus (control)", allLines(normalBattle).some((line) => line.includes("Level x")), allLines(normalBattle).join(" | ").slice(0, 500));

  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
