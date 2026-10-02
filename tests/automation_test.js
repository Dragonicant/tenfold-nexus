// Automation signals: the pure scoring (game/automationScore.js) and the counting/reporting
// (automation.js) against an in-memory database. No server needed: node tests/automation_test.js
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const score = require("../game/automationScore.js");
const { createAutomation } = require("../automation.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) passed++; else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

// ---------- what counts as an action ----------
{
  const c = score.categorize;
  check("a GET is never an action", c("GET", "/campaign/preview") === null && c("GET", "/me") === null);
  check("starting a campaign fight is an action", c("POST", "/campaign/attempt") === "campaign");
  check("ladders and coin ladders are 'ladder'", c("POST", "/ladder/magic/attempt") === "ladder" && c("POST", "/coin/attempt") === "ladder");
  check("levelling is its own kind", c("POST", "/characters/12/levelup") === "levelup");
  check("other character/team edits are 'roster'", c("POST", "/characters/12/activate") === "roster" && c("PUT", "/teams/3/name") === "roster");
  const named = [["/tactics/unlock", "tactics"], ["/repeat/queue", "queue"], ["/market/orders", "market"], ["/duel/challenge", "duel"], ["/manual/turn", "manual"], ["/arena/team", "arena"]];
  check("tactics, queue, market, duel, manual and arena are named", named.every(([p, k]) => c("POST", p) === k));
  check("chat, logins, error reports and admin calls never count", ["/chat/messages", "/login", "/signup", "/client-error", "/tutorials/seen", "/account/password", "/admin/chat/1/delete"].every((p) => c("POST", p) === null));
  check("an unknown write is 'other'", c("POST", "/something/new") === "other");
}

// ---------- scoring a day ----------
const day = (over) => ({ day: "2026-10-01", hours: 0, actions: 0, gap_n: 0, gap_sum: 0, gap_sumsq: 0, fast_gaps: 0, cats: {}, ...over });
const hoursMask = (n) => (n >= 24 ? 0xffffff : (1 << n) - 1);
{
  check("an ordinary player's day scores nothing", score.scoreDay(day({ hours: hoursMask(6), actions: 120 })).score === 0);
  check("a heavy human (16 hours, lots of clicks, bursty timing) stays well under the flag line",
    score.scoreDay(day({ hours: hoursMask(16), actions: 900, gap_n: 400, gap_sum: 1200, gap_sumsq: 12000, fast_gaps: 40 })).score < score.FLAG_DAY_SCORE);
  // An agent: every hour, thousands of actions, a steady ~6 second rhythm, no fast clicks.
  const agent = score.scoreDay(day({ hours: hoursMask(24), actions: 3200, gap_n: 3000, gap_sum: 18000, gap_sumsq: 18000 * 6.3, fast_gaps: 0 }));
  check("an all-day, steady-rhythm account scores high", agent.score >= 90, JSON.stringify(agent));
  check("a part-time agent (no hours signal) still earns some cadence/volume points", score.scoreDay(day({ hours: hoursMask(8), actions: 1600, gap_n: 800, gap_sum: 4800, gap_sumsq: 4800 * 6.2, fast_gaps: 0 })).score > 0);
  check("cadence is ignored until there are enough gaps to judge", score.scoreDay(day({ gap_n: 20, gap_sum: 120, gap_sumsq: 720 })).parts.cadence === 0);
}

// ---------- assessing an account over days ----------
{
  const hot = (d) => day({ day: d, hours: hoursMask(24), actions: 3200, gap_n: 3000, gap_sum: 18000, gap_sumsq: 18000 * 6.3 });
  const calm = (d) => day({ day: d, hours: hoursMask(5), actions: 80 });
  const one = score.assessAccount([hot("2026-10-01"), calm("2026-10-02"), calm("2026-10-03")]);
  check("one hot day is not enough to flag an account", !one.flagged && one.flagDays === 1);
  const two = score.assessAccount([hot("2026-10-01"), hot("2026-10-02"), calm("2026-10-03")]);
  check("two hot days flag it, and it says why", two.flagged && two.reasons.some((r) => /of 24 hours/.test(r)) && two.score >= 90, JSON.stringify(two.reasons));
  check("days come back oldest first", two.days.map((d) => d.day).join() === "2026-10-01,2026-10-02,2026-10-03");
}

// ---------- counting and reporting ----------
function makeDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8"));
  const run = (sql, p = []) => db.prepare(sql).run(...p);
  const get = (sql, p = []) => db.prepare(sql).get(...p);
  const all = (sql, p = []) => db.prepare(sql).all(...p);
  const transaction = (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } };
  return { run, get, all, transaction };
}
{
  const db = makeDb();
  for (const id of [1, 2, 3]) db.run("INSERT INTO users (id, username, password_hash, password_salt) VALUES (?, ?, 'h', 's')", [id, `p${id}`]);
  const auto = createAutomation(db);
  const T = Date.parse("2026-10-05T00:00:00Z"), H = 3600_000;

  // Player 1 behaves like a machine: one action every 6 seconds, every hour of the day, for two days.
  for (const dayOffset of [0, 1]) {
    for (let h = 0; h < 24; h++) for (let k = 0; k < 140; k++) auto.note(1, "POST", "/campaign/attempt", T + dayOffset * 24 * H + h * H + k * 6000);
  }
  // Player 2 plays like a person: a few short, bursty sessions.
  let t = T;
  for (let s = 0; s < 3; s++) { t += 5 * H; for (let k = 0; k < 40; k++) { t += 400 + ((k * 7919) % 5000); auto.note(2, "POST", k % 3 ? "/campaign/attempt" : "/characters/9/activate", t); } }
  // Player 3 only polls and chats: no actions at all.
  auto.note(3, "GET", "/me", T); auto.note(3, "POST", "/chat/messages", T + 1000);
  check("polling and chatting leave no trace", ![...auto._pending.keys()].some((k) => k.startsWith("3|")));

  check("counts are written out in a batch", auto.flush() >= 3);
  const row = db.get("SELECT * FROM automation_days WHERE user_id = 1 AND day = '2026-10-05'");
  check("a day's row holds the hours mask, action count and gap sums", row.hours === 0xffffff && row.actions === 24 * 140 && row.gap_n > 3000, JSON.stringify(row));
  check("a flush with nothing pending does nothing", auto.flush() === 0);
  auto.note(1, "POST", "/campaign/attempt", T + 100); auto.flush();
  check("flushing again adds to the day instead of replacing it", db.get("SELECT actions FROM automation_days WHERE user_id = 1 AND day = '2026-10-05'").actions === 24 * 140 + 1);

  const rep = auto.report(T + 2 * 24 * H, (id) => `p${id}`);
  const p1 = rep.accounts.find((a) => a.userId === 1), p2 = rep.accounts.find((a) => a.userId === 2);
  check("the machine-like account is flagged", !!p1 && p1.flagged && p1.score >= 90, JSON.stringify(p1 && { s: p1.score, f: p1.flagged }));
  check("the person is not on the watch list", !p2, JSON.stringify(p2 && p2.score));
  check("the report says how many are tracked and flagged", rep.accountsTracked === 2 && rep.flaggedCount === 1);
  check("names are only filled in where the caller supplies them", p1.username === "p1" && auto.report(T).accounts.every((a) => a.username === undefined));
  check("the mix shows what flagged accounts do next to everyone", rep.mix.flagged.campaign === 100 && rep.mix.everyone.campaign > 90 && rep.mix.everyone.roster > 0, JSON.stringify(rep.mix));

  // A deleted account's late counts must not bring a row back.
  db.run("DELETE FROM automation_days WHERE user_id = 2"); db.run("DELETE FROM users WHERE id = 2");
  auto.note(2, "POST", "/campaign/attempt", T + 3 * 24 * H); auto.flush();
  check("counts for an account that no longer exists are dropped", db.get("SELECT COUNT(*) n FROM automation_days WHERE user_id = 2").n === 0);

  auto.prune(T + 60 * 24 * H);
  check("old days are pruned after 30 days", db.get("SELECT COUNT(*) n FROM automation_days").n === 0);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
