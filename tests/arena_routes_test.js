// Drives the REAL running server's arena routes (index.js, arena.js): the tier gate, entering a team,
// the team check, the leaderboard, and reading one's own fights/replays. Needs a dev server:
// BASE=http://localhost:3011 node tests/arena_routes_test.js
const { testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { run: dbRun, get: dbGet, all: dbAll } = require("../db.js");
const { runFight } = require("../game/pvpLeague.js");
const { CURRENT_RULES } = require("../game/scenario.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) passed++; else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}
const BASE = (process.env.BASE || "http://localhost:3001").replace(/\/$/, "");

async function player(prefix) {
  const username = testName(prefix);
  const s = await (await fetch(`${BASE}/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "password123" }) })).json();
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${s.token}` };
  const call = async (method, path, body) => {
    const res = await fetch(`${BASE}${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  await call("POST", "/characters", { cls: "Melee", aff: "Slash" });
  const id = dbGet("SELECT id FROM users WHERE username = ?", [username]).id;
  return { username, id, call, H };
}

async function main() {
  const a = await player("arena_a"), b = await player("arena_b");
  const cleanup = async () => {
    for (const p of [a, b]) {
      dbRun("DELETE FROM arena_fights WHERE a_user_id = ? OR b_user_id = ?", [p.id, p.id]);
      dbRun("DELETE FROM arena_ratings WHERE user_id = ?", [p.id]);
      dbRun("DELETE FROM arena_checks WHERE user_id = ?", [p.id]);
      dbRun("DELETE FROM arena_entries WHERE user_id = ?", [p.id]);
      await p.call("POST", "/account/delete", { password: "password123" });
    }
  };

  // ---- results notification plumbing ----
  check("marking results seen needs a real date", (await a.call("POST", "/arena/seen", { day: "yesterday" })).status === 400);
  check("marking a day seen works", (await a.call("POST", "/arena/seen", { day: "2026-10-05" })).status === 200);
  check("/me carries the (empty) results field for a player with nothing new", (await a.call("GET", "/me")).data.arenaResults === null);
  dbRun("DELETE FROM arena_seen WHERE user_id = ?", [a.id]);

  // ---- gate ----
  let r = await a.call("GET", "/arena");
  check("the arena screen reports itself locked below Tier 5, and when the next snapshot is", r.status === 200 && r.data.unlocked === false && r.data.minTier === 5 && r.data.nextSnapshotMs > Date.now(), JSON.stringify(r.data));
  const team = (await a.call("GET", "/teams")).data.teams[0];
  r = await a.call("PUT", "/arena/team", { teamId: team.id });
  check("entering below the tier gate is refused", r.status === 403 && r.data.code === "arena_locked", JSON.stringify(r));

  // ---- entering ----
  dbRun("UPDATE users SET tier = 5 WHERE id IN (?, ?)", [a.id, b.id]);
  r = await a.call("GET", "/arena");
  check("at Tier 5 it's unlocked and lists the player's teams", r.data.unlocked === true && r.data.teams.length === 1, JSON.stringify(r.data));
  check("someone else's / a missing team can't be entered", (await a.call("PUT", "/arena/team", { teamId: 999999999 })).status === 404);
  check("a bad team id is refused", (await a.call("PUT", "/arena/team", { teamId: "nope" })).status === 404);
  r = await a.call("PUT", "/arena/team", { teamId: team.id });
  check("entering a team works and is reflected in status", r.status === 200 && r.data.teamId === team.id, JSON.stringify(r));
  check("a player with no entry can't run the check", (await b.call("POST", "/arena/check")).status === 400);
  r = await a.call("POST", "/arena/check");
  check("a normal attacking team passes the check", r.status === 200 && r.data.result.ok === true, JSON.stringify(r));
  r = await a.call("GET", "/arena");
  check("the check result is remembered for the screen", r.data.lastCheck && r.data.lastCheck.ok === true, JSON.stringify(r.data.lastCheck));
  r = await a.call("DELETE", "/arena/team");
  check("withdrawing clears the entry", r.status === 200 && r.data.teamId === null, JSON.stringify(r));

  // ---- validation gates entry: a team that only switches back and forth is refused ----
  dbRun("UPDATE users SET coin = 100000 WHERE id = ?", [a.id]);
  await a.call("POST", "/characters", { cls: "Melee", aff: "Smash" });
  const mine2 = dbAll("SELECT id FROM characters WHERE user_id = ? ORDER BY id", [a.id]);
  // Each fighter swaps to its partner whenever it has mana to spare (always true at the start): a team that never attacks.
  const stallFor = (partner) => JSON.stringify({ rules: [{ condition: { type: "self_mana_available" }, action: { type: "switch", targetCharacterId: partner } }], fallback: { type: "slot1" } });
  dbRun("UPDATE characters SET level = 11 WHERE user_id = ?", [a.id]);
  dbRun("UPDATE characters SET tactics_json = ? WHERE id = ?", [stallFor(mine2[1].id), mine2[0].id]);
  dbRun("UPDATE characters SET tactics_json = ? WHERE id = ?", [stallFor(mine2[0].id), mine2[1].id]);
  mine2.forEach((c, i) => dbRun("UPDATE characters SET slot_position = ? WHERE id = ?", [i, c.id]));
  await a.call("POST", `/teams/${team.id}/save-lineup`); // the Arena takes the SAVED team, not the working lineup
  r = await a.call("PUT", "/arena/team", { teamId: team.id });
  check("a team that only switches is refused entry, with the reason", r.status === 400 && r.data.code === "arena_team_invalid" && r.data.problem === "cant_kill", JSON.stringify(r));
  r = await a.call("GET", "/arena");
  check("...it isn't entered, and the failed validation is on record", r.data.teamId === null && r.data.lastCheck && r.data.lastCheck.ok === false && r.data.lastCheck.problem === "cant_kill", JSON.stringify(r.data));
  dbRun("UPDATE characters SET tactics_json = NULL WHERE user_id = ?", [a.id]);
  await a.call("POST", `/teams/${team.id}/save-lineup`);
  r = await a.call("PUT", "/arena/team", { teamId: team.id });
  check("fix the team and it validates and enters", r.status === 200 && r.data.teamId === team.id && r.data.lastCheck.ok === true, JSON.stringify(r));
  await a.call("DELETE", "/arena/team");

  // ---- fights and replays (written straight into the table: the day runner has its own tests) ----
  const setupA = [{ cls: "Melee", aff: "Slash", boots: null, slot3: null, slot4: null, special: null, level: 1 }];
  const setupB = [{ cls: "Ranged", aff: "Bow", boots: null, slot3: null, slot4: null, special: null, level: 1 }];
  const res = runFight(setupA, setupB);
  const lean = {
    title: `${a.username} vs ${b.username}`, leftName: a.username, rightName: b.username, winner: res.winner,
    startTeamL: res.startTeamL, startActiveL: res.startActiveL, startTeamR: res.startTeamR, startActiveR: res.startActiveR,
    actionLog: res.actionLog, rules: CURRENT_RULES,
  };
  const ins = dbRun("INSERT INTO arena_fights (day, a_user_id, b_user_id, status, winner, turn_log_json, delta_a, delta_b) VALUES ('2026-10-05', ?, ?, 'done', ?, ?, 12.5, -12.5)",
    [a.id, b.id, res.winner, JSON.stringify(lean)]);
  const fightId = Number(ins.lastInsertRowid);
  dbRun("INSERT INTO arena_ratings (user_id, rating, wins, losses, draws) VALUES (?, 1012.5, 1, 0, 0), (?, 987.5, 0, 1, 0)", [a.id, b.id]);

  r = await a.call("GET", "/arena/fights");
  const mine = r.data.fights.find((f) => f.id === fightId);
  check("a player's fights list shows opponent, result and the rating change", !!mine && mine.opponent === b.username && mine.ratingChange === 12.5 && ["win", "loss", "draw"].includes(mine.result), JSON.stringify(r.data));
  r = await b.call("GET", "/arena/fights");
  check("the other player sees the same fight with the opposite rating change", r.data.fights.some((f) => f.id === fightId && f.ratingChange === -12.5 && f.opponent === a.username), JSON.stringify(r.data));
  r = await a.call("GET", `/arena/fights/${fightId}`);
  check("a fight opens as a normal replay record (turns, initial teams)", r.status === 200 && Array.isArray(r.data.battle.record.turns) && r.data.battle.record.turns.length > 0 && r.data.battle.record.leftName === a.username, JSON.stringify(r.data).slice(0, 200));
  r = await b.call("GET", `/arena/fights/${fightId}`);
  check("the other side sees it from their own side (they are left)", r.status === 200 && r.data.battle.record.leftName === b.username);
  const c = await player("arena_c");
  check("a stranger can't open someone else's arena fight", (await c.call("GET", `/arena/fights/${fightId}`)).status === 404);
  await c.call("POST", "/account/delete", { password: "password123" });

  r = await a.call("GET", "/arena/leaderboard");
  check("the arena leaderboard returns ranked rows and the viewer's own row", Array.isArray(r.data.top) && !!r.data.me && r.data.me.userId === a.id && r.data.top.every((x, i) => x.rank === i + 1), JSON.stringify(r.data).slice(0, 300));
  check("the leaderboard never exposes anything but name, rating and record", r.data.top.every((x) => Object.keys(x).sort().join() === "draws,losses,rank,rating,userId,username,wins"));

  await cleanup();
  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); exitAfterCleanup(1); });
