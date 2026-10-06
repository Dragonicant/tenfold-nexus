// Playtest-hardening checks against a REAL running server (plus direct DB setup/inspection):
// battle-history pruning, clock-skew info on cooldowns, the offline limit, the per-request
// catch-up cap and the background catch-up worker, manual coin-run escrow, the session-expired
// signal, the chat throttle, and the GM password-reset / chat-delete tools.
//
// Requires the server already running. Defaults to :3001; override with HARDENING_TEST_BASE.
// The admin checks need the server's admin token: start the server with ADMIN_TOKEN=<x> and pass
// the same value here as ADMIN_TOKEN=<x> (they're skipped, with a note, if it isn't set).
//   ADMIN_TOKEN=t PORT=3011 node index.js
//   ADMIN_TOKEN=t HARDENING_TEST_BASE=http://localhost:3011 node tests/hardening_test.js
const { uid } = require("./testNames.js");
require("./testAccounts.js"); // deletes this run's throwaway accounts when the run ends
const { get, all, run } = require("../db.js");

const BASE = process.env.HARDENING_TEST_BASE || "http://localhost:3001";
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || null;
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}
async function call(path, { token, method = "GET", body, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const created = [];
async function newPlayer(prefix) {
  const username = `${prefix}_${uid()}`.slice(0, 20);
  const r = await call("/signup", { method: "POST", body: { username, password: "password123" } });
  if (r.status !== 201) throw new Error(`signup failed: ${JSON.stringify(r.data)}`);
  created.push({ token: r.data.token, password: "password123" });
  return { token: r.data.token, id: r.data.user.id, username };
}
// A Tier 2 account with two active level-15 fighters, ready to farm ladders.
function makeFarmer(id) {
  run("UPDATE users SET tier = 2, level = 1, campaign_levels_beaten = 15 WHERE id = ?", [id]);
  for (const [i, [cls, aff]] of [["Magic", "Fire"], ["Melee", "Smash"]].entries()) {
    run("INSERT INTO characters (user_id, cls, aff, boots, slot_position, level) VALUES (?, ?, ?, 'Power', ?, 15)", [id, cls, aff, i]);
  }
}
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const MIN = 60_000, HOUR = 60 * MIN;
const battleCount = (id) => get("SELECT COUNT(*) AS n FROM battles WHERE user_id = ?", [id]).n;

async function main() {
  // ---- Battle history keeps the newest 100 per player PER CATEGORY (campaign, ladder, coin, duel) ----
  {
    const p = await newPlayer("prune");
    makeFarmer(p.id);
    for (let i = 0; i < 110; i++) run("INSERT INTO battles (user_id, opponent_kind, opponent_ref, winner, turn_log_json) VALUES (?, 'ladder_magic_streak', 'tier1_depth1', 'L', '{}')", [p.id]);
    for (let i = 0; i < 3; i++) run("INSERT INTO battles (user_id, opponent_kind, opponent_ref, winner, turn_log_json) VALUES (?, 'campaign', 'tier1_level1', 'R', '{}')", [p.id]);
    const r = await call("/ladder/streak/start", { token: p.token, method: "POST", body: { cls: "Magic" } });
    check("a ladder fight goes through", r.status === 200, JSON.stringify(r.data).slice(0, 150));
    const ladderCount = get("SELECT COUNT(*) AS n FROM battles WHERE user_id = ? AND opponent_kind LIKE 'ladder%'", [p.id]).n;
    check("ladder history is pruned to its newest 100", ladderCount === 100, `ladder=${ladderCount}`);
    check("...without touching the player's campaign history", battleCount(p.id) === 103, `count=${battleCount(p.id)}`);
    check("the battle just fought survives the prune", !!get("SELECT id FROM battles WHERE id = ?", [r.data.battleId]));
  }

  // ---- Cooldowns carry the server's clock (for the client's skew correction) ----
  {
    const p = await newPlayer("skew");
    const me = await call("/me", { token: p.token });
    const serverNow = Date.parse(me.data.user.cooldown.serverNow);
    check("/me's cooldown includes serverNow", Number.isFinite(serverNow) && Math.abs(serverNow - Date.now()) < 10_000, JSON.stringify(me.data.user.cooldown));
  }

  // ---- Offline limit: a repeat stops instead of firing a ring >26h after the player left ----
  {
    const p = await newPlayer("offlim");
    makeFarmer(p.id);
    run("UPDATE users SET last_active_at = ?, cooldown_ends_at = ?, queued_action_json = ? WHERE id = ?",
      [iso(30 * HOUR), iso(3 * HOUR), JSON.stringify({ kind: "ladder", cls: "Magic", repeat: true }), p.id]);
    const me = await call("/me", { token: p.token });
    const u = get("SELECT queued_action_json, cooldown_ends_at, repeat_notice FROM users WHERE id = ?", [p.id]);
    check("past the offline limit, the repeat stops", u.queued_action_json === null && u.cooldown_ends_at === null, JSON.stringify(u));
    check("...with an offline_limit notice", me.data.user.cooldown.notice && me.data.user.cooldown.notice.reason === "offline_limit", JSON.stringify(me.data.user.cooldown));
    check("...and no fights past the limit were simulated", battleCount(p.id) === 0, `battles=${battleCount(p.id)}`);
  }

  // ---- A player's own request only catches up a small slice (the worker does the rest) ----
  let backlogPlayer;
  {
    const p = await newPlayer("capreq");
    makeFarmer(p.id);
    run("UPDATE users SET last_active_at = ?, cooldown_ends_at = ?, queued_action_json = ? WHERE id = ?",
      [iso(5 * HOUR), iso(5 * HOUR), JSON.stringify({ kind: "ladder", cls: "Magic", repeat: true }), p.id]);
    const t0 = Date.now();
    await call("/me", { token: p.token });
    const ms = Date.now() - t0;
    const n = battleCount(p.id);
    check("one request catches up at most ~60 rings", n > 0 && n <= 61, `battles=${n}`);
    check("...quickly", ms < 1500, `${ms} ms`);
    const la = get("SELECT last_active_at FROM users WHERE id = ?", [p.id]).last_active_at;
    check("a still-overdue player isn't marked active yet (keeps the offline limit honest)", Date.parse(la) < Date.now() - 4 * HOUR, la);
    backlogPlayer = p;
  }

  // ---- The background worker works a backlog off with no requests from the player. It shares its
  // time round-robin with every other overdue player in this (shared, dev) database, so this checks
  // for real progress within one pass, not a full catch-up. ----
  {
    const p = await newPlayer("worker");
    makeFarmer(p.id);
    run("UPDATE users SET last_active_at = ?, cooldown_ends_at = ?, queued_action_json = ? WHERE id = ?",
      [iso(4 * HOUR), iso(4 * HOUR), JSON.stringify({ kind: "ladder", cls: "Melee", repeat: true }), p.id]);
    const start = Date.parse(get("SELECT cooldown_ends_at FROM users WHERE id = ?", [p.id]).cooldown_ends_at);
    await sleep(20_000); // the worker runs every 15 s
    const after = get("SELECT cooldown_ends_at FROM users WHERE id = ?", [p.id]).cooldown_ends_at;
    check("the offline worker advanced the player's backlog on its own", after && Date.parse(after) >= start + 30 * MIN, `ends_at moved from ${new Date(start).toISOString()} to ${after}`);
    check("...and saved the fights it simulated", battleCount(p.id) >= 30, `battles=${battleCount(p.id)}`);
  }

  // ---- Manual coin run: tokens held in escrow while the fight is live, released on forfeit ----
  {
    const p = await newPlayer("escrow");
    makeFarmer(p.id);
    run("UPDATE users SET melee_tokens = 50 WHERE id = ?", [p.id]);
    const start = await call("/battle/manual/start", { token: p.token, method: "POST", body: { mode: "coin", cls: "Stall" } });
    check("a manual coin run starts", start.status === 201, JSON.stringify(start.data).slice(0, 150));
    const esc = JSON.parse(get("SELECT manual_coin_escrow FROM users WHERE id = ?", [p.id]).manual_coin_escrow || "null");
    check("its tokens are recorded in escrow", esc && esc.token === "Melee" && esc.amount === 2, JSON.stringify(esc));
    await call("/battle/manual/forfeit", { token: p.token, method: "POST" });
    check("a forfeit releases the escrow (the spend stands)", get("SELECT manual_coin_escrow FROM users WHERE id = ?", [p.id]).manual_coin_escrow === null);
  }

  // ---- The session-expired signal is specific to a dead login ----
  {
    const bad = await call("/me", { token: "not.a-real-token" });
    check("a dead token gets code session_expired", bad.status === 401 && bad.data.code === "session_expired", JSON.stringify(bad.data));
    const p = await newPlayer("wrongpw");
    const wrong = await call("/account/delete", { token: p.token, method: "POST", body: { password: "nope-nope" } });
    check("a wrong password is a 401 WITHOUT session_expired (no logout)", wrong.status === 401 && !wrong.data.code, JSON.stringify(wrong.data));
  }

  // ---- Chat: loose per-player throttle, and no blank messages ----
  {
    const p = await newPlayer("chatter");
    const statuses = [];
    for (let i = 0; i < 8; i++) statuses.push((await call("/chat/messages", { token: p.token, method: "POST", body: { body: `hardening ${i}` } })).status);
    check("a burst of 6 messages goes through", statuses.slice(0, 6).every((s) => s === 201), statuses.join(","));
    check("the 7th in 15 s is throttled", statuses[6] === 429, statuses.join(","));
    const q = await newPlayer("blank");
    const blank = await call("/chat/messages", { token: q.token, method: "POST", body: { body: "​ ​⁠" } });
    check("an invisible-characters-only message is rejected", blank.status === 400, `status=${blank.status}`);
  }

  // ---- GM tools: password reset, chat moderation ----
  if (!ADMIN_TOKEN) {
    console.log("(skipping admin checks -- set ADMIN_TOKEN to the server's admin token)");
  } else {
    const admin = { "X-Admin-Token": ADMIN_TOKEN };
    const p = await newPlayer("forgot");
    const reset = await call(`/admin/players/${p.id}/reset-password`, { method: "POST", headers: admin });
    check("the GM can reset a password", reset.status === 200 && typeof reset.data.tempPassword === "string" && reset.data.tempPassword.length >= 12, JSON.stringify(reset.data));
    const oldLogin = await call("/login", { method: "POST", body: { username: p.username, password: "password123" } });
    const newLogin = await call("/login", { method: "POST", body: { username: p.username, password: reset.data.tempPassword } });
    check("the old password no longer works", oldLogin.status === 401);
    check("the temporary password does", newLogin.status === 200);
    const stale = await call("/me", { token: p.token });
    check("existing sessions are signed out", stale.status === 401 && stale.data.code === "session_expired");
    created.find((c) => c.token === p.token).token = newLogin.data.token;
    created.find((c) => c.token === newLogin.data.token).password = reset.data.tempPassword;
    const noAuth = await call(`/admin/players/${p.id}/reset-password`, { method: "POST" });
    check("reset-password requires the admin token", noAuth.status === 401 || noAuth.status === 403, `status=${noAuth.status}`);

    const posted = await call("/chat/messages", { token: newLogin.data.token, method: "POST", body: { body: "please delete me" } });
    const list = await call("/admin/chat", { headers: admin });
    check("the GM chat list includes the message", list.status === 200 && list.data.messages.some((m) => m.id === posted.data.message.id));
    const del = await call(`/admin/chat/${posted.data.message.id}/delete`, { method: "POST", headers: admin });
    check("the GM can delete a message", del.status === 200 && !get("SELECT id FROM chat_messages WHERE id = ?", [posted.data.message.id]));
  }

  // Clean up every account this test made (the real deletion route).
  for (const c of created) {
    if (backlogPlayer && c.token === backlogPlayer.token) run("UPDATE users SET queued_action_json = NULL, cooldown_ends_at = NULL WHERE id = ?", [backlogPlayer.id]);
    await call("/account/delete", { token: c.token, method: "POST", body: { password: c.password } });
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error("CRASHED:", e); process.exitCode = 1; });
