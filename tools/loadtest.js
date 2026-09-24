#!/usr/bin/env node
// Synthetic concurrent-player load test -- drives the REAL running server over real HTTP, the
// same way real browsers would, so you can watch /admin's dashboard react to actual concurrent
// traffic instead of guessing. This is a different tool from tools/playbot.js on purpose:
// playbot.js runs a single bot in-process against the single-player build's simulated engine to
// test whether the CAMPAIGN is completable (game balance); this fires real HTTP requests from
// many independent virtual players at once to test whether the SERVER holds up (concurrency,
// latency, rate limiting, DB contention).
//
// Usage:
//   node tools/loadtest.js --users 25 --duration 60
//   node tools/loadtest.js --users 100 --duration 120 --hammer
//   node tools/loadtest.js --users 10 --duration 30 --base-url http://localhost:3001
//
// Flags:
//   --users N       concurrent virtual players (default 20)
//   --duration N    seconds to run (default 60)
//   --base-url URL  server to hit (default http://localhost:3001 -- deliberately NOT your public
//                   Cloudflare URL by default; point it there yourself once you're confident, and
//                   never against a database you care about, since this creates real accounts)
//   --hammer        ignore the cooldown ring via /dev/reset-cooldown before every action instead
//                    of waiting it out like a real player would -- this only works when the
//                    server is NOT running with NODE_ENV=production (see index.js's
//                    DEV_TOOLS_ENABLED), same as every other dev-only shortcut in this project.
//                    Without it, most simulated time is spent polling, not fighting -- which is
//                    realistic (that's what real idle players mostly do) but light load.
//   --ramp-ms N     stagger user startup over this many ms instead of all at once (default 3000)
//                    -- real traffic doesn't arrive in one synchronized burst; a thundering herd
//                    of N simultaneous signups is a harder, less representative test than what
//                    you'd actually see.
// Supports both --flag=value and --flag value (a bare --flag with no value, e.g. --hammer, is a
// boolean true) -- consuming the next argv entry only when the current one has no "=" of its own
// AND isn't itself another --flag, so "--hammer --users 5" doesn't swallow "--users" as hammer's value.
const { uid, testName } = require("../tests/testNames.js");
const argv = process.argv.slice(2);
const args = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith("--")) continue;
  const eq = a.indexOf("=");
  if (eq !== -1) { args[a.slice(2, eq)] = a.slice(eq + 1); continue; }
  const key = a.slice(2);
  const next = argv[i + 1];
  if (next !== undefined && !next.startsWith("--")) { args[key] = next; i++; } else { args[key] = true; }
}
const USERS = parseInt(args.users, 10) || 20;
const DURATION_MS = (parseInt(args.duration, 10) || 60) * 1000;
const BASE = args["base-url"] || "http://localhost:3001";
const HAMMER = !!args.hammer;
const RAMP_MS = parseInt(args["ramp-ms"], 10) || 3000;

const CLASS_AFFS = { Magic: ["Fire", "Water", "Nature"], Melee: ["Smash", "Slash", "Stab"], Ranged: ["Bow", "HeavyCrossbow", "LightCrossbow"] };
function randChoice(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// Shared across every virtual user -- this is what gets printed/summarized, not per-user detail.
const stats = { requests: 0, errors: 0, statusCounts: {}, latencies: [], campaignAttempts: 0, campaignWins: 0, signupFailures: 0 };

async function call(path, opts = {}) {
  const start = Date.now();
  let res;
  try {
    res = await fetch(BASE + path, opts);
  } catch (e) {
    stats.errors++;
    return { ok: false, status: 0, error: e.message };
  }
  const ms = Date.now() - start;
  stats.requests++;
  stats.latencies.push(ms);
  const bucket = `${Math.floor(res.status / 100)}xx`;
  stats.statusCounts[bucket] = (stats.statusCounts[bucket] || 0) + 1;
  if (res.status >= 500) stats.errors++;
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}
function authed(token) {
  return (path, opts = {}) => call(path, { ...opts, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
}

// One virtual player's whole lifecycle: sign up, build a starter character, then loop realistic
// actions (poll /me, poll chat, occasionally fight) until the test's overall deadline.
async function runVirtualUser(id, deadline) {
  const username = testName(`lt${id}`);
  const signup = await call("/signup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "loadtest123" }) });
  if (!signup.ok) { stats.signupFailures++; return; }
  const api = authed(signup.data.token);

  const cls = randChoice(Object.keys(CLASS_AFFS));
  const created = await api("/characters", { method: "POST", body: JSON.stringify({ cls, aff: randChoice(CLASS_AFFS[cls]) }) });
  if (created.ok) await api(`/characters/${created.data.character.id}/activate`, { method: "POST", body: JSON.stringify({ slotPosition: 0 }) });

  while (Date.now() < deadline) {
    // Same two polls the real dashboard fires on a steady-state idle tab (see public/index.html's
    // own setInterval calls) -- this is the load a mostly-idle-but-connected playerbase generates
    // even when nobody's actively fighting.
    await api("/me");
    await api("/chat/messages");

    const me = await api("/me");
    const ready = me.ok && !me.data.user.cooldown_ends_at;
    if (HAMMER) await api("/dev/reset-cooldown", { method: "POST" });
    if (HAMMER || ready) {
      stats.campaignAttempts++;
      const fight = await api("/campaign/attempt", { method: "POST" });
      if (fight.ok && fight.data.winner === "L") stats.campaignWins++;
    }

    // Real "think time" between actions -- a human isn't clicking as fast as the loop can go.
    await sleep(HAMMER ? 200 + Math.random() * 300 : 2000 + Math.random() * 4000);
  }
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}
function printSummary(elapsedSec) {
  const rps = (stats.requests / elapsedSec).toFixed(1);
  const avgLat = stats.latencies.length ? (stats.latencies.reduce((a, b) => a + b, 0) / stats.latencies.length).toFixed(0) : 0;
  console.log(
    `[${elapsedSec}s] requests=${stats.requests} (${rps}/s) errors=${stats.errors} ` +
    `status=${JSON.stringify(stats.statusCounts)} avgLatency=${avgLat}ms p95=${percentile(stats.latencies, 0.95)}ms ` +
    `fights=${stats.campaignAttempts} wins=${stats.campaignWins} signupFailures=${stats.signupFailures}`
  );
}

async function main() {
  console.log(`Load test: ${USERS} users, ${DURATION_MS / 1000}s, target=${BASE}${HAMMER ? " (hammer mode -- ignoring cooldowns)" : ""}`);
  if (BASE.includes("localhost") || BASE.includes("127.0.0.1")) {
    console.log("Hitting localhost -- safe. Point --base-url elsewhere only against a server/DB you're fine populating with fake accounts.");
  } else {
    console.log("WARNING: target is not localhost -- this will create real accounts on whatever DB that server uses.");
  }

  const testStart = Date.now();
  const deadline = testStart + DURATION_MS;
  const users = [];
  for (let i = 0; i < USERS; i++) {
    users.push(runVirtualUser(i, deadline));
    if (RAMP_MS > 0) await sleep(RAMP_MS / USERS);
  }

  const ticker = setInterval(() => printSummary(Math.round((Date.now() - testStart) / 1000)), 5000);
  await Promise.all(users);
  clearInterval(ticker);

  console.log("\n---- final ----");
  printSummary(Math.round((Date.now() - testStart) / 1000));
}

main().catch((e) => { console.error(e); process.exit(1); });
