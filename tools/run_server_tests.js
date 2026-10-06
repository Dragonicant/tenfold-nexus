// Runs every test suite that needs a live DEV server, against one server, in one go -- so they
// actually get run (the fighter picker's "wantsWark is not defined" crash shipped because the UI
// test that would have caught it was never run). Never point this at prod.
//
//   npm run test:server                                  (dev server on :3001)
//   BASE=http://localhost:3011 npm run test:server       (a throwaway test server)
const { spawnSync } = require("child_process");
const path = require("path");

const BASE = (process.env.BASE || "http://localhost:3001").replace(/\/$/, "");
if (/:(3100|3101)\b/.test(BASE)) {
  console.error(`Refusing to run tests against ${BASE} -- that's production.`);
  process.exit(1);
}

// Each suite reads the server address from its own variable; all of them get the same one.
const env = { ...process.env, BASE, HARDENING_TEST_BASE: BASE, SECURITY_TEST_BASE: BASE, DUEL_TEST_BASE: BASE };
const SUITES = [
  // FIRST: it checks the 30-an-hour cap on browser error reports from one connection, and every suite here shares
  // the same loopback connection -- run later, earlier suites' error reports can use up the quota and fail it.
  "tests/diagnostics_test.js", // the report checks need ADMIN_TOKEN
  "tests/test_login_ui.js",
  "tests/guest_test.js",
  "tests/hardening_test.js",
  "tests/security_test.js",
  "tests/account_deletion_test.js",
  "tests/market_test.js",
  "tests/duel_test.js",
  "tests/ladder_streak_test.js",
  "tests/character_level_test.js",
  "tests/tactics_test.js",
  "tests/boss_test.js",
  "tests/ascension_test.js",
  "tests/history_test.js",
  "tests/repeat_queue_test.js",
  "tests/coin_ladder_test.js",
  "tests/early_game_track_test.js",
  "tests/manual_battle_test.js",
  "tests/teams_test.js",
  "tests/arena_routes_test.js",
  "tests/tick_economy_test.js",
  "tests/rename_test.js", // needs ADMIN_TOKEN (the test server's admin token); skips without it
  "tools/route_fuzz.js",
];

const root = path.join(__dirname, "..");
const results = [];
// ONLY=<text> runs just the suites whose path contains it (e.g. ONLY=early_game npm run test:server:fresh).
const selected = process.env.ONLY ? SUITES.filter((s) => s.includes(process.env.ONLY)) : SUITES;
for (const suite of selected) {
  const r = spawnSync(process.execPath, [suite], { cwd: root, env, encoding: "utf8" });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  const summary = (out.match(/\d+ passed, \d+ failed|\d+ routes, \d+ calls, \d+ server errors/g) || []).pop() || "(no summary)";
  const ok = r.status === 0;
  results.push({ suite, ok, summary });
  console.log(`${ok ? "PASS" : "FAIL"}  ${suite.padEnd(34)} ${summary}`);
  if (!ok) console.log(out.split("\n").filter((l) => /FAIL|Error|CRASH/i.test(l)).slice(0, 8).map((l) => "      " + l).join("\n"));
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} suites passed against ${BASE}`);
process.exit(failed ? 1 : 0);
