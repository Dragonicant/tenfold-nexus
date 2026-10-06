// Drives the REAL running dev server's diagnostics (diagnostics.js): browser error reports, the
// Server-Timing header, the rolling log files, the daily gameplay totals and the health report built
// from them -- and that none of it names a player. The report checks need the test server's admin
// token: BASE=http://localhost:3011 ADMIN_TOKEN=... node tests/diagnostics_test.js
const fs = require("fs");
const path = require("path");
const { testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { get: dbGet, run: dbRun } = require("../db.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}
const BASE = (process.env.BASE || "http://localhost:3001").replace(/\/$/, "");
const ADMIN = process.env.ADMIN_TOKEN;

async function main() {
  const username = testName("diag");
  const s = await (await fetch(`${BASE}/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "password123" }) })).json();
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${s.token}` };
  const userId = dbGet("SELECT id FROM users WHERE username = ?", [username]).id;
  const marker = `diag-test-${Date.now()}`;

  // ---------- browser error reports ----------
  const post = (body, headers = {}) => fetch(`${BASE}/client-error`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  check("a browser error report is accepted without logging in", (await post({ message: `${marker} anon`, source: "/x.js:1:2", page: "/" })).status === 204);
  check("a report with no message is refused", (await post({ source: "/x.js" })).status === 400);
  check("a report from a logged-in page is accepted", (await post({ message: `${marker} authed`, page: "/", stack: "Error\n at y".repeat(500) }, { Authorization: H.Authorization })).status === 204);
  const huge = await post({ message: "m".repeat(5000), page: "/" });
  check("an oversized report is accepted (and trimmed)", huge.status === 204);
  const ip = `203.0.113.${Math.floor(Math.random() * 250) + 1}`;
  const statuses = [];
  for (let i = 0; i < 31; i++) statuses.push((await post({ message: `${marker} flood ${i}` }, { "cf-connecting-ip": ip })).status);
  check("error reports from one connection are capped at 30 an hour", statuses.slice(0, 30).every((x) => x === 204) && statuses[30] === 429, statuses.slice(-3).join());

  // ---------- Server-Timing ----------
  const me = await fetch(`${BASE}/me`, { headers: H });
  check("API responses carry a Server-Timing header (db and app time)", /db;dur=[\d.]+, app;dur=[\d.]+/.test(me.headers.get("server-timing") || ""), me.headers.get("server-timing"));

  // ---------- some gameplay to count ----------
  await fetch(`${BASE}/characters`, { method: "POST", headers: H, body: JSON.stringify({ cls: "Magic", aff: "Water" }) });
  dbRun("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL WHERE id = ?", [userId]);
  const fight = await (await fetch(`${BASE}/campaign/attempt`, { method: "POST", headers: H, body: "{}" })).json();
  await fetch(`${BASE}/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "wrong-password" }) });

  // A corrupted stored battle (an illegal action id in its turn_log_json) makes GET /battles/:id
  // throw a real server error -- exercises recordError's own userId capture (added after a prod
  // health report turned up exactly this shape of 500 with no way to tell which account hit it).
  const row = dbGet("SELECT turn_log_json FROM battles WHERE id = ?", [fight.battleId]);
  const lean = JSON.parse(row.turn_log_json);
  lean.actionLog[0].a = "basic_NotARealAffinity";
  dbRun("UPDATE battles SET turn_log_json = ? WHERE id = ?", [JSON.stringify(lean), fight.battleId]);
  const brokenReplay = await fetch(`${BASE}/battles/${fight.battleId}`, { headers: H });
  const brokenBody = await brokenReplay.json().catch(() => ({}));
  check("a corrupted battle's replay says it can't be shown (422), not a silent wrong answer and not a server error", brokenReplay.status === 422 && brokenBody.code === "replay_unavailable", `${brokenReplay.status} ${JSON.stringify(brokenBody)}`);

  if (!ADMIN) {
    console.log("(no ADMIN_TOKEN -- skipping the health-report checks)");
  } else {
    const A = { "X-Admin-Token": ADMIN };
    const metrics = await (await fetch(`${BASE}/admin/metrics`, { headers: A })).json();
    check("/admin/metrics lists the latest 25 browser errors", Array.isArray(metrics.clientErrors) && metrics.clientErrors.length === 25 && metrics.clientErrors[0].message.startsWith(marker));
    const brokenErr = metrics.errors.find((e) => e.path === `/battles/${fight.battleId}`);
    check("the server error log recorded that replay failure", !!brokenErr, JSON.stringify(metrics.errors.slice(0, 3)));
    check("...tagged with the account that actually hit it, not anonymous", !!brokenErr && brokenErr.userId === userId, JSON.stringify(brokenErr));

    const res = await fetch(`${BASE}/admin/health-report`, { headers: A });
    const text = await res.text();
    const report = JSON.parse(text);
    const mine = report.clientErrors.find((c) => c.message === `${marker} authed`);
    check("the report keeps the last 100 browser errors", report.clientErrors.length <= 100 && !!mine);
    check("a logged-in report is linked to the player's id", !!mine && mine.userId === userId, String(mine && mine.userId));
    check("a report's stack is trimmed to 2000 characters", !!mine && mine.stack.length === 2000);
    check("a report's message is trimmed to 500 characters", report.clientErrors.some((c) => c.message === "m".repeat(500)));
    check("a report records the browser", !!mine && typeof mine.browser === "string");
    check("the report summarises the automation signals (counts and numeric ids only)", report.automation && typeof report.automation.flaggedCount === "number" && Array.isArray(report.automation.flaggedIds) && report.automation.mix && "flagged" in report.automation.mix, JSON.stringify(report.automation));
    check("the automation panel's own data needs the admin token", (await fetch(`${BASE}/admin/automation`)).status === 403);
    const autoRes = await fetch(`${BASE}/admin/automation`, { headers: A });
    const auto = await autoRes.json();
    check("...and with it lists thresholds, counts and accounts", autoRes.status === 200 && auto.thresholds && Array.isArray(auto.accounts) && typeof auto.accountsTracked === "number", JSON.stringify(auto).slice(0, 200));
    check("the Arena admin data needs the admin token", (await fetch(`${BASE}/admin/arena`)).status === 403);
    const arenaRes = await fetch(`${BASE}/admin/arena`, { headers: A });
    const arenaAdmin = await arenaRes.json();
    check("...and with it reports first-run state, entries, recent days and ratings", arenaRes.status === 200 && arenaAdmin.firstRun && typeof arenaAdmin.entries === "number" && Array.isArray(arenaAdmin.days) && arenaAdmin.ratings && "count" in arenaAdmin.ratings, JSON.stringify(arenaAdmin).slice(0, 200));
    // ---- admin: set a player's campaign progress (e.g. boost someone into the Arena) ----
    const setP = (body, headers = A) => fetch(`${BASE}/admin/players/${userId}/set-progress`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    check("setting progress needs the admin token", (await setP({ tier: 5, level: 1 }, {})).status === 403);
    check("a tier outside 1-11 is refused", (await setP({ tier: 0, level: 1 })).status === 400 && (await setP({ tier: 12, level: 1 })).status === 400);
    check("a level outside 1-10 is refused for a normal tier", (await setP({ tier: 3, level: 11 })).status === 400 && (await setP({ tier: 3, level: 0 })).status === 400);
    check("non-whole numbers are refused", (await setP({ tier: 5.5, level: 1 })).status === 400 && (await setP({ tier: "5", level: 1 })).status === 400);
    check("an unknown player is a 404", (await fetch(`${BASE}/admin/players/999999999/set-progress`, { method: "POST", headers: { "Content-Type": "application/json", ...A }, body: JSON.stringify({ tier: 5, level: 1 }) })).status === 404);
    const bossBefore = dbGet("SELECT COUNT(*) n FROM boss_clears WHERE user_id = ?", [userId]).n;
    const setOk = await setP({ tier: 5, level: 1 });
    const setBody = await setOk.json();
    check("setting Tier 5 Level 1 works and reports from/to", setOk.status === 200 && setBody.to.tier === 5 && setBody.to.level === 1 && setBody.to.beaten === 40, JSON.stringify(setBody));
    const afterMe = await (await fetch(`${BASE}/me`, { headers: H })).json();
    check("the player really is Tier 5 Level 1 with 40 levels beaten (so fighters can be levelled to 41)", afterMe.user.tier === 5 && afterMe.user.level === 1 && afterMe.user.campaign_levels_beaten === 40, JSON.stringify(afterMe.user));
    check("a boost records no boss clears", dbGet("SELECT COUNT(*) n FROM boss_clears WHERE user_id = ?", [userId]).n === bossBefore);
    check("the Ascension counts levels beaten from 100", (await (await setP({ tier: 11, level: 7 })).json()).to.beaten === 106);
    await setP({ tier: 1, level: 1 });
    check("progress can also be lowered", dbGet("SELECT tier, level, campaign_levels_beaten AS b FROM users WHERE id = ?", [userId]).b === 0);
    check("the report has persisted and gameplay sections", report.persisted && report.gameplay, Object.keys(report).join());
    check("persisted browser errors include this run's", report.persisted.clientErrors.some((e) => e.message === `${marker} anon`));
    check("the server's start is in the persisted log", report.persisted.serverStartsAndStops.some((e) => e.type === "server-start"));
    const today = new Date().toISOString().slice(0, 10);
    // The server's log folder: logs/, or TENFOLD_LOG_DIR on a throwaway server (tools/test_server_fresh.js).
    const file = path.join(process.env.TENFOLD_LOG_DIR || path.join(__dirname, "..", "logs"), `health-${today}.ndjson`);
    check("today's log file exists and holds the reports", fs.existsSync(file) && fs.readFileSync(file, "utf8").includes(`${marker} anon`));
    check("gameplay totals count the failed login", (report.gameplay.totals["login.failed"] || 0) >= 1);
    check("gameplay totals count the signup", (report.gameplay.totals["account.signup"] || 0) >= 1);
    check("campaign pass rates include Tier 1 Level 1", report.gameplay.campaign.some((c) => c.name === "t1.l1" && c.fights >= 1), JSON.stringify(report.gameplay.campaign.slice(0, 3)));
    check("the fight's moves are counted", report.gameplay.playerMoves.length > 0 && report.gameplay.playerMoves.every((m) => !m.move.startsWith("switch_")));
    check("the daily totals are written to the database", dbGet("SELECT COUNT(*) n FROM daily_stats WHERE day = ? AND key = 'account.signup'", [today]).n === 1);
    check("the economy gauges are recorded for today", report.gameplay.byDay[today] && "econ.coin" in report.gameplay.byDay[today]);
    check("signup cohorts are reported", Array.isArray(report.gameplay.signupCohorts) && report.gameplay.signupCohorts.some((c) => c.day === today));
    check("the report never includes a username, login token or chat text", !text.includes(username) && !text.includes(s.token));
    if (report.server.uptimeSec > 75) {
      const snap = report.persisted.snapshots[report.persisted.snapshots.length - 1];
      check("minute snapshots are logged, with disk and GC figures", snap && "diskReadMs" in snap && "gcMs" in snap && "loopP99Ms" in snap && "catchupFights" in snap, JSON.stringify(snap));
    } else {
      console.log("(server up under 75s -- skipping the snapshot check)");
    }
    check("the fight was saved", !!fight.battleId);
  }

  await fetch(`${BASE}/account/delete`, { method: "POST", headers: H, body: JSON.stringify({ password: "password123" }) });
  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
