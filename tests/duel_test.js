// Drives the REAL running server's duel-from-chat PvP (see index.js's /duel/* routes and
// duelChallenges.js): format matches the lower of the two players' tiers, a challenge/accept
// flow between two real accounts, and the two resulting battle-history rows agree with each
// other from opposite sides. Requires the server already running on :3001 (node index.js).
// Run: node tests/duel_test.js
const { run: dbRun } = require("../db.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

const BASE = "http://localhost:3001";
async function makeAccount(tag) {
  const username = `duel_${tag}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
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
  check("accept resolves into a battle", accepted.status === 200 && typeof accepted.data.battleId === "number", JSON.stringify(accepted.data));

  const targetBattle = (await b.call("GET", `/battles/${accepted.data.battleId}`)).data.battle;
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

  // ---- Accept refuses while either side is on cooldown ----
  const i = await makeAccount("i");
  const j = await makeAccount("j");
  const cdChallenge = (await i.call("POST", "/duel/challenges", { targetUserId: j.userId, characterIds: [i.char.id] })).data.challenge;
  dbRun("UPDATE users SET cooldown_ends_at = ? WHERE id = ?", [new Date(Date.now() + 60000).toISOString(), i.userId]);
  const cdAccept = await j.call("POST", `/duel/challenges/${cdChallenge.id}/accept`, { characterIds: [j.char.id] });
  check("accept refuses while the challenger is on cooldown", cdAccept.status === 409, JSON.stringify(cdAccept.data));
  check("the challenge stays pending after a cooldown-refused accept", (await j.call("GET", "/duel/challenges")).data.incoming.length === 1);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
