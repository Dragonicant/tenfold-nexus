const express = require("express");
const compression = require("compression");
const { run, get, all, transaction, db, DB_PATH, sqlClock, sqlStats, SLOW_SQL_MS, startBackgroundCheckpoints, checkpointStats } = require("./db.js");
const { hashPassword, verifyPassword, signToken, signLoginToken, renewedToken, verifyToken, requireAuth, GUEST_TOKEN_TTL_MS } = require("./auth.js");
const diag = require("./diagnostics.js"); // rolling health logs, disk/GC probes, daily gameplay totals
const { runBattle, runBattleFromTeams, replayBattleFromLog, instantiateSide, mirrorBattleResult } = require("./game/battleEngine.js");
const { generateCampaignLevelTeam, generateLadderTeam, generateStreakOpponent } = require("./game/rosterGenerator.js");
const { LADDER_DROPS, BANK_PUSH_UNLOCK_LEVEL, TICK_INTERVAL_MS, MAX_CATCHUP_MS, MAX_CATCHUP_STEPS, streakReward, POLICIES, isPolicyUnlocked, decidePolicyAction } = require("./game/ladderStreaks.js");
const {
  CONDITIONS, ACTIONS, ADDITIONAL_RULE_SLOTS, FALLBACK_UNLOCK_COST, STATUS_KEYS, AFFINITIES, CLASSES: TACTICS_CLASSES,
  parseUnlocks, parseTactics, validateRuleList, upgradeLegacyTargets,
} = require("./game/tactics.js");
const { cleanCharacterName } = require("./game/characterNames.js");
const { containsLink } = require("./game/linkGuard.js");
const { MAX_TEAMS, lineupDiffers, snapshotMembers, loadMembers, parseMembers, nextTeamName, describeTeam } = require("./game/teams.js");
const { isValidSlotPosition, creationLoadoutError, tutorialKeyError } = require("./game/inputRules.js");
const { moveCatalog } = require("./game/moveCatalog.js");
const { MAX_CHARACTER_LEVEL, MIN_TEAM_SIZE, campaignLevelsBeatenAt, NEW_FIGHTER_COST, KIT_UNLOCK_LEVELS, teamSizeForTier, duelFormat, advanceCampaign, isCampaignBoss, campaignEnemyLevel, ASCENSION_TIER, ladderEnemyLevel, newFighterIllegality, levelUpCost } = require("./game/tiers.js");
const duelChallenges = require("./duelChallenges.js");
const duelBattles = require("./duelBattles.js");
const { createArena } = require("./arena.js");
const { createAutomation } = require("./automation.js");
const { ARENA_MIN_TIER, SNAPSHOT_HOUR_UTC, REPLAY_KEEP_DAYS: ARENA_REPLAY_KEEP_DAYS } = require("./game/pvpLeague.js");
const { bossTeamFor } = require("./game/bosses.js");
const { CURRENT_RULES } = require("./game/scenario.js");
const { AI_PRESETS } = require("./game/ai_presets.js");
const { abilityOptions, classOfAffinity, AAffinityBeats } = require("./game/harness.js");
const { TRACK: EARLY_TRACK, entryFor: earlyTrackEntryFor, bossOpponentFor: earlyTrackBossOpponentFor } = require("./game/earlyGameTrack.js");
const manualBattle = require("./game/manualBattle.js");
const { COIN_LADDER_MIN_TIER, COIN_LADDERS, coinPayout, tokenCost, generateCoinLadderTeam } = require("./game/coinLadders.js");

const app = express();
let automation = null; // set below, once the database helpers exist (see createAutomation)
// Cloudflare (a Tunnel or a plain proxy) terminates the real client connection -- without this,
// every request arrives from the tunnel's own local endpoint, so req.ip would be the same value
// for every visitor and rateLimiter below would rate-limit the whole site as one client instead
// of one per real visitor. "1" trusts exactly one hop in front of this process (the tunnel/proxy
// itself), matching a single-Cloudflare-hop deployment -- raise it only if another proxy sits
// between Cloudflare and this process too.
app.set("trust proxy", 1);
// Express computes a weak ETag (a hash of the response body) for every res.json()/res.send() by
// default -- real, if small, CPU work paid on EVERY API response, for a cache mechanism nothing
// here actually uses (this app's own client just calls fetch() plain, no If-None-Match). Static
// files still get their own ETag below -- express.static/serve-static owns that independently of
// this app-level setting, and DOES benefit (the Cache-Control: no-cache above means the browser
// revalidates via it on every load).
app.set("etag", false);
// ---- Security headers on every response. No other site may show our pages in a frame (a fake login
// laid over a framed copy of the game), and the browser only runs scripts we ship: our own .js
// files plus each page's one inline <script>, allowed by its hash. Anything injected into a page
// (an escaping slip in chat, a name) can't run and can't send data to another site. Pages with an
// inline script replace the default policy below with contentSecurityPolicy(html).
function contentSecurityPolicy(html = "") {
  const crypto = require("crypto");
  // The browser hashes the script text after turning CRLF (and lone CR) into LF, so do the same.
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) =>
    `'sha256-${crypto.createHash("sha256").update(m[1].replace(/\r\n?/g, "\n"), "utf8").digest("base64")}'`);
  return [
    "default-src 'self'",
    `script-src 'self'${hashes.map((h) => " " + h).join("")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
const DEFAULT_CSP = contentSecurityPolicy();
app.use((req, res, next) => {
  res.setHeader("Content-Security-Policy", DEFAULT_CSP);
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  next();
});
// A first, looser per-connection limit on EVERY request, pages and static files included: the
// main API limit further down sits after them, and a page load is the most expensive thing an
// anonymous caller can ask for (read + gzip the whole page), so a loop fetching "/" could otherwise
// keep the CPU busy on its own. 1200 a minute is far above a player reloading (~15 files a load)
// on top of the dashboard's own polling. See rateLimiter below.
app.use(rateLimiter({ name: "everything", windowMs: 60_000, max: 1200 }));
// gzip/deflate every response over ~1KB (compression's own default threshold) -- JSON API
// responses and the static JS/HTML below all compress well (repetitive keys, plain text), and
// this is the origin-to-Cloudflare-Tunnel leg specifically, which Cloudflare's own automatic
// edge compression doesn't help with (that's the edge-to-browser leg, a separate hop).
app.use(compression());
app.use(express.json());
// Keep the address bar clean: "/" already serves index.html, so send old bookmarks/links to
// "/index.html" to "/" instead of leaving the filename showing. Query string (if any) is kept.
app.get("/index.html", (req, res) => {
  const q = req.originalUrl.indexOf("?");
  res.redirect(301, q === -1 ? "/" : "/" + req.originalUrl.slice(q));
});
// ---- Script fingerprinting. Cloudflare rewrites our "no-cache" on .js files to a 4-hour browser
// cache (its Browser Cache TTL setting) but leaves HTML uncached -- so after an update, a refresh
// paired the NEW page with the OLD cached strings.js/replayFormat.js, the page crashed on
// something the old script lacked, and players were left staring at a blank background. So each
// page is served with its local <script src="x.js"> tags rewritten to "x.js?v=<hash of that
// file>": a changed file gets a new URL no cache has ever seen, while unchanged ones can still be
// cached. Rebuilt only when the page or one of its scripts changes on disk.
const PUBLIC_DIR = require("path").join(__dirname, "public");
const versionedPageCache = new Map(); // page -> { key, html }
function sendVersionedPage(page) {
  const fs = require("fs"), path = require("path"), crypto = require("crypto");
  return (req, res) => {
    const pagePath = path.join(PUBLIC_DIR, page);
    let html = fs.readFileSync(pagePath, "utf8");
    const scripts = [...new Set([...html.matchAll(/<script src="([\w.-]+\.js)"><\/script>/g)].map((m) => m[1]))]
      .filter((name) => fs.existsSync(path.join(PUBLIC_DIR, name)));
    const key = [pagePath, ...scripts.map((s) => path.join(PUBLIC_DIR, s))].map((f) => fs.statSync(f).mtimeMs).join("|");
    const cached = versionedPageCache.get(page);
    let csp;
    if (cached && cached.key === key) {
      ({ html, csp } = cached);
    } else {
      for (const name of scripts) {
        const hash = crypto.createHash("sha1").update(fs.readFileSync(path.join(PUBLIC_DIR, name))).digest("hex").slice(0, 10);
        html = html.split(`<script src="${name}"></script>`).join(`<script src="${name}?v=${hash}"></script>`);
      }
      csp = contentSecurityPolicy(html);
      versionedPageCache.set(page, { key, html, csp });
    }
    res.setHeader("Content-Security-Policy", csp);
    res.setHeader("Cache-Control", "no-cache");
    res.type("html").send(html);
  };
}
app.get("/", sendVersionedPage("index.html"));
app.get("/battle-replay-viewer.html", sendVersionedPage("battle-replay-viewer.html"));
app.use(express.static(require("path").join(__dirname, "public"), {
  // Conditional caching (ETag/Last-Modified) is already on by default -- this just adds an
  // explicit Cache-Control so browsers actually revalidate instead of possibly using a stale
  // disk copy under their own heuristics, which matters more than usual right now since these
  // files (especially strings.js/index.html) change on every deploy during active development.
  // A 304 on an unchanged file still costs far less than resending it, so this loses nothing.
  setHeaders(res, filePath) {
    res.setHeader("Cache-Control", filePath.endsWith(".svg") ? "public, max-age=86400" : "no-cache");
  },
}));

// Liveness check for Cloudflare/an uptime monitor/pm2 -- deliberately does no DB work, so it
// keeps answering even in the unlikely event the database itself is the thing that's stuck.
app.get("/health", (req, res) => res.json({ ok: true }));

// ---- Rate limiting: in-memory, per-process, fixed window, keyed by client IP -- CF-Connecting-IP
// when Cloudflare is in front (the header its edge sets on every request, more reliable than
// X-Forwarded-For for that specific deployment shape). This is a single-instance deployment, so
// an in-memory Map is fine; a clustered/multi-instance deployment would need a shared store
// (Redis etc.) instead, same tradeoff db.js's own top-of-file comment already flags for SQLite
// itself. This blunts a script hammering the server or brute-forcing a login -- it is NOT a
// defense against a determined attacker with many IPs; that's what Cloudflare's own WAF/rate-
// limiting rules (set at the edge, in front of this entirely) are for.
//
// Requests with no cf-connecting-ip header AND a loopback source (127.0.0.1/::1) are exempt
// entirely, rather than keyed and counted -- real internet traffic arriving through a Cloudflare
// Tunnel always carries that header (the tunnel daemon relays it unchanged from Cloudflare's
// edge; only the TCP hop from tunnel-to-this-process is loopback, the header is what identifies
// the actual visitor), so this exemption can only ever match genuinely local callers: this
// project's own test suite (tests/*.js hit a live localhost:3001 over real HTTP) and anyone with
// shell access to this machine already. Without it, the test suite -- which signs up dozens of
// accounts and fires hundreds of requests per run, all from localhost -- would trip this itself.
function isExemptLocalCaller(req) {
  if (req.headers["cf-connecting-ip"]) return false;
  return req.ip === "127.0.0.1" || req.ip === "::1" || req.ip === "::ffff:127.0.0.1";
}
function rateLimiter({ name = "unnamed", windowMs, max, message }) {
  const hits = new Map(); // key -> { count, resetAt }
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.resetAt <= now) hits.delete(key);
  }, windowMs).unref(); // unref: this timer alone should never keep the process alive
  return (req, res, next) => {
    if (isExemptLocalCaller(req)) return next();
    const key = req.headers["cf-connecting-ip"] || req.ip;
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      diag.count(`ratelimit.${name}`);
      res.set("Retry-After", String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
      return res.status(429).json({ error: message || "Too many requests -- try again in a bit" });
    }
    next();
  };
}
// Generous -- sized to comfortably clear the client's own steady-state polling (chat every 3s,
// the ladder-streak decision box every 5s, each firing 1-3 requests) even across a few open tabs,
// and a player spam-clicking actions (each one is a POST plus a 3-4 request refresh), while still catching
// a runaway script or scraper. Applied to everything.
app.use(rateLimiter({ name: "api", windowMs: 60_000, max: 600 }));
// Counts each player's own actions (see automation.js) once the response is out. req.userId is only set by
// requireAuth inside the route, so this has to look at it after the fact.
app.use((req, res, next) => {
  res.on("finish", () => { if (req.userId && res.statusCode < 400 && automation) automation.note(req.userId, req.method, req.path); });
  next();
});
// Requests currently being handled -- the offline catch-up worker (see runOfflineCatchupWorker) only
// runs while this is 0. Registered before every route so it sees all of them.
let inFlightRequests = 0;
app.use((req, res, next) => {
  inFlightRequests++;
  let done = false;
  const finish = () => { if (!done) { done = true; inFlightRequests--; } };
  res.on("finish", finish);
  res.on("close", finish);
  next();
});
// Much stricter, and only on signup/login: scrypt is deliberately slow (see auth.js), so these
// are the most expensive requests in the app to let someone spam, and a real player has no
// reason to hit either more than a handful of times a minute.
const authLimiter = rateLimiter({ name: "auth", windowMs: 15 * 60_000, max: 20, message: "Too many attempts -- wait a few minutes before trying again" });
// Guest accounts are free to create, so creation is capped per connection -- a real person needs one.
// 3 a day: enough for a household sharing a connection, too few to farm accounts (each abandoned guest
// with auto-repeat running costs up to a day of simulated fights before the offline limit stops it).
const guestLimiter = rateLimiter({ name: "guest", windowMs: 24 * 60 * 60_000, max: 3, message: "Too many guest accounts from here today -- try again tomorrow, or create a normal account" });

// ---- Operational metrics + the /admin dashboard. In-memory and per-process, like the rate limiter above; a
// restart resets it, which is fine for a live "is it healthy right now" view, not meant to be a
// durable metrics store.
const serverStartedAt = Date.now();
const metrics = {
  requestCount: 0,
  // The admin panel is meant to stay open all day (it polls /admin/metrics), so its requests are counted here instead
  // of in requestCount / the 2xx-4xx counts / the per-interval history -- those describe PLAYER traffic. Admin routes
  // still appear in the per-route table and the slow log, and an admin 5xx still counts as a server error.
  adminRequests: 0,
  statusCounts: { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0 },
  rateLimited: 0,
  errors: [], // most recent MAX_ERROR_LOG unhandled route errors, newest first
  slow: [], // most recent MAX_SLOW_LOG requests that took SLOW_REQUEST_MS or longer, newest first
  history: [], // one point per SNAPSHOT_INTERVAL_MS, oldest first, capped at MAX_HISTORY_POINTS
};
const MAX_HISTORY_POINTS = 180; // 180 * 20s = 1 hour of history at the default interval below
const MAX_ERROR_LOG = 25;
// A request this slow is logged (pm2's out log, "[slow]") and listed on /admin's health tab, with
// its route PATTERN (/characters/:id/levelup, not the id) so repeats of one slow route group up.
const SLOW_REQUEST_MS = Number(process.env.SLOW_REQUEST_MS) || 500;
const MAX_SLOW_LOG = 200;
// Every route's count / total / worst time since boot (keyed by route pattern), for the health report.
const routeStats = new Map();
// Event-loop stalls: moments the WHOLE server froze (nothing could be answered), found by a timer
// that should fire every STALL_TICK_MS and noticing when it fired late. A stall with little SQL time
// in the slow log around it points at the machine (CPU, memory, disk) rather than at a query.
const STALL_TICK_MS = 250, STALL_MIN_MS = 300, MAX_STALLS = 200;
const stalls = [];
const loopDelay = require("perf_hooks").monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();
{
  let expected = Date.now() + STALL_TICK_MS, sqlAtLastTick = sqlClock.totalMs, gcAtLastTick = 0, catchupAtLastTick = 0, arenaAtLastTick = 0;
  setInterval(() => {
    const now = Date.now(), late = now - expected;
    if (late >= STALL_MIN_MS) {
      // How the frozen stretch was spent: inside SQLite (a slow disk or a big query), in garbage
      // collection (memory), or running away-time catch-up fights (CPU). What's left is none of those
      // -- the machine itself (another program, the OS, antivirus).
      const stall = {
        t: now - late, ms: late, sqlMs: Math.round(sqlClock.totalMs - sqlAtLastTick),
        gcMs: Math.round(diag.clocks.gcMs - gcAtLastTick), catchupMs: Math.round(diag.clocks.catchupMs - catchupAtLastTick),
        arenaMs: Math.round(diag.clocks.arenaMs - arenaAtLastTick),
      };
      stalls.unshift(stall);
      if (stalls.length > MAX_STALLS) stalls.pop();
      diag.event("stall", stall);
    }
    expected = now + STALL_TICK_MS;
    sqlAtLastTick = sqlClock.totalMs; gcAtLastTick = diag.clocks.gcMs; catchupAtLastTick = diag.clocks.catchupMs; arenaAtLastTick = diag.clocks.arenaMs;
  }, STALL_TICK_MS).unref();
}
let catchupRingsSimulated = 0; // total rings settleAccount has worked off -- for the slow log's breakdown
const SNAPSHOT_INTERVAL_MS = 20_000;
let intervalReqCount = 0, intervalLatencyMs = 0, interval4xx = 0, interval5xx = 0;

// Timed and counted on the way OUT (res.on("finish")), not the way in -- this is the only point
// that knows both the final status code and the real elapsed time, and it still fires for a
// response the rate limiter or an error handler sent early, so nothing observable is missed.
app.use((req, res, next) => {
  const startedAt = process.hrtime.bigint();
  const sqlAtStart = sqlClock.totalMs, stepsAtStart = catchupRingsSimulated;
  // Server-Timing: the browser's network tab shows each response's database and total server time.
  const writeHead = res.writeHead;
  res.writeHead = function (...args) {
    if (!res.headersSent && !res.getHeader("Server-Timing")) {
      res.setHeader("Server-Timing", `db;dur=${(sqlClock.totalMs - sqlAtStart).toFixed(1)}, app;dur=${(Number(process.hrtime.bigint() - startedAt) / 1e6).toFixed(1)}`);
    }
    return writeHead.apply(this, args);
  };
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - startedAt) / 1e6;
    const isAdmin = req.path.startsWith("/admin");
    if (isAdmin) {
      metrics.adminRequests++;
      if (res.statusCode >= 500) { metrics.statusCounts["5xx"]++; interval5xx++; }
    } else {
      metrics.requestCount++;
      intervalReqCount++;
      intervalLatencyMs += ms;
      const bucket = `${Math.floor(res.statusCode / 100)}xx`;
      if (metrics.statusCounts[bucket] != null) metrics.statusCounts[bucket]++;
      if (res.statusCode === 429) metrics.rateLimited++;
      if (res.statusCode >= 400 && res.statusCode < 500) interval4xx++;
      if (res.statusCode >= 500) interval5xx++;
    }
    const routeKey = `${req.method} ${req.route ? req.baseUrl + req.route.path : "(static/other)"}`;
    let rs = routeStats.get(routeKey);
    if (!rs) { rs = { count: 0, totalMs: 0, maxMs: 0, sqlMs: 0, slow: 0 }; routeStats.set(routeKey, rs); }
    rs.count++; rs.totalMs += ms; rs.maxMs = Math.max(rs.maxMs, ms); rs.sqlMs += sqlClock.totalMs - sqlAtStart;
    if (ms >= SLOW_REQUEST_MS) rs.slow++;
    if (ms >= SLOW_REQUEST_MS) {
      const route = req.route ? req.baseUrl + req.route.path : req.path;
      // sqlMs: time inside SQLite; rings: missed rings this request simulated (settleAccount). Both are
      // global counters diffed across the request, so a request overlapping another's work can be off.
      const entry = {
        t: Date.now(), method: req.method, route, status: res.statusCode, ms: Math.round(ms), userId: req.userId || null,
        sqlMs: Math.round(sqlClock.totalMs - sqlAtStart), rings: catchupRingsSimulated - stepsAtStart,
      };
      metrics.slow.unshift(entry);
      if (metrics.slow.length > MAX_SLOW_LOG) metrics.slow.pop();
      diag.event("slow", entry);
      console.warn(`[slow] ${entry.ms}ms ${entry.method} ${entry.route} -> ${entry.status} (sql ${entry.sqlMs}ms, ${entry.rings} rings)${entry.userId ? ` user ${entry.userId}` : ""}`);
    }
  });
  next();
});
setInterval(() => {
  metrics.history.push({
    t: Date.now(),
    reqCount: intervalReqCount,
    avgLatencyMs: intervalReqCount ? +(intervalLatencyMs / intervalReqCount).toFixed(1) : 0,
    rssMb: +(process.memoryUsage().rss / 1024 / 1024).toFixed(1),
    err4xx: interval4xx,
    err5xx: interval5xx,
  });
  if (metrics.history.length > MAX_HISTORY_POINTS) metrics.history.shift();
  intervalReqCount = 0; intervalLatencyMs = 0; interval4xx = 0; interval5xx = 0;
}, SNAPSHOT_INTERVAL_MS).unref();

// req is either a real Express request (userId set by requireAuth, if the route needed it) or a
// synthetic { method, path, userId? } for a background timer's own failure -- userId is whichever
// account that timer was working on when it threw, or omitted if the failure wasn't about one
// specific account (e.g. the duel sweep, which processes every abandoned duel in one pass).
function recordError(err, req) {
  metrics.errors.unshift({ t: Date.now(), method: req.method, path: req.path, userId: req.userId ?? null, message: String(err && err.message || err) });
  if (metrics.errors.length > MAX_ERROR_LOG) metrics.errors.length = MAX_ERROR_LOG;
}

function collectDbStats() {
  const path = require("path"), fs = require("fs");
  const dbPath = DB_PATH;
  let dbSizeMb = null, walSizeMb = null;
  try { dbSizeMb = +(fs.statSync(dbPath).size / 1024 / 1024).toFixed(2); } catch { /* not created yet */ }
  try { walSizeMb = +(fs.statSync(dbPath + "-wal").size / 1024 / 1024).toFixed(2); } catch { /* WAL-mode sidecar, may not exist */ }
  const counts = {};
  // Fixed literal table list -- never interpolates anything request-controlled.
  for (const table of ["users", "characters", "teams", "battles", "chat_messages", "market_orders", "market_trades"]) {
    counts[table] = get(`SELECT COUNT(*) AS n FROM ${table}`).n;
  }
  // market_orders above counts every order ever placed; this is how many are sitting in the book now.
  counts["market_orders (open)"] = get("SELECT COUNT(*) AS n FROM market_orders WHERE status = 'open'").n;
  return { dbSizeMb, walSizeMb, counts };
}

// A random token per boot if ADMIN_TOKEN isn't set -- printed once, to this process's own log
// (which only someone with shell/log access to this machine can read), rather than falling back
// to a hardcoded default the way that's explicitly wrong for TOKEN_SECRET above. Set ADMIN_TOKEN
// yourself if you want the dashboard URL to survive a restart instead of needing the new token
// each time.
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || require("crypto").randomBytes(24).toString("hex");
if (!process.env.ADMIN_TOKEN) {
  console.log(`[admin] No ADMIN_TOKEN set -- generated one for this run.`);
  console.log(`[admin] Dashboard token: ${ADMIN_TOKEN}`);
}
// Header only -- a ?token= query parameter used to work too, but URLs end up in browser history,
// Cloudflare's request logs and Referer headers. admin.html and the replay viewer's GM mode both
// send the header already. Compared in constant time, like auth.js's token signatures.
const ADMIN_TOKEN_BUF = Buffer.from(ADMIN_TOKEN);
function requireAdmin(req, res, next) {
  const given = Buffer.from(String(req.headers["x-admin-token"] || ""));
  if (given.length !== ADMIN_TOKEN_BUF.length || !require("crypto").timingSafeEqual(given, ADMIN_TOKEN_BUF)) {
    return res.status(403).json({ error: "Admin token required" });
  }
  next();
}
app.get("/admin", (req, res) => {
  const html = require("fs").readFileSync(require("path").join(__dirname, "admin.html"), "utf8");
  res.setHeader("Content-Security-Policy", contentSecurityPolicy(html));
  res.type("html").send(html);
});
app.get("/admin/metrics", requireAdmin, (req, res) => {
  res.json({
    uptimeSec: Math.floor((Date.now() - serverStartedAt) / 1000),
    pid: process.pid,
    nodeVersion: process.version,
    memory: process.memoryUsage(),
    requestCount: metrics.requestCount,
    adminRequests: metrics.adminRequests,
    statusCounts: metrics.statusCounts,
    rateLimited: metrics.rateLimited,
    errors: metrics.errors,
    slow: metrics.slow,
    slowThresholdMs: SLOW_REQUEST_MS,
    checkpoints: checkpointStats,
    history: metrics.history,
    db: collectDbStats(),
    clientErrors: diag.clientErrors.slice(0, 25),
  });
});

// Uncaught errors from players' browsers (public/errorReporter.js). No login needed -- a crash on the
// login screen matters too -- but a valid token links the report to the player's id. Truncated,
// and rate-limited per connection so a looping error can't flood it.
const clientErrorLimiter = rateLimiter({ name: "client_error", windowMs: 60 * 60_000, max: 30, message: "Too many error reports" });
app.post("/client-error", clientErrorLimiter, (req, res) => {
  const b = req.body || {};
  const str = (v, n) => (typeof v === "string" ? v : "").slice(0, n);
  const message = str(b.message, 500);
  if (!message) return res.status(400).json({ error: "message is required" });
  const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || "");
  const payload = bearer ? verifyToken(bearer[1]) : null;
  diag.recordClientError({
    t: Date.now(), message, source: str(b.source, 300), stack: str(b.stack, 2000), page: str(b.page, 100),
    browser: str(req.headers["user-agent"], 200), userId: payload ? payload.userId : null,
  });
  res.status(204).end();
});

// One JSON file with everything useful for diagnosing server health, downloaded from /admin ("Download
// health report") to hand to whoever's looking into it. No usernames, chat, passwords or tokens: players
// appear only as numeric ids, and SQL is the statement text (values are always bound separately).
app.get("/admin/health-report", requireAdmin, (req, res) => {
  const os = require("os");
  const round = (n) => Math.round(n * 10) / 10;
  const pct = (p) => round(loopDelay.percentile(p) / 1e6);
  const nowIso = new Date().toISOString();
  const activeSince = (ms) => get("SELECT COUNT(*) n FROM users WHERE last_active_at >= ?", [new Date(Date.now() - ms).toISOString()]).n;
  res.setHeader("Content-Disposition", `attachment; filename="tenfold-health-${nowIso.slice(0, 19).replace(/[:T]/g, "-")}.json"`);
  res.json({
    generatedAt: nowIso,
    automation: (() => { const r = automation.report(Date.now()); return { flaggedCount: r.flaggedCount, accountsTracked: r.accountsTracked, mix: r.mix, flaggedIds: r.accounts.filter((a) => a.flagged).map((a) => a.userId) }; })(),
    server: {
      uptimeSec: Math.floor((Date.now() - serverStartedAt) / 1000), startedAt: new Date(serverStartedAt).toISOString(),
      pid: process.pid, node: process.version, env: process.env.NODE_ENV || "development",
      memory: process.memoryUsage(), resourceUsage: process.resourceUsage(),
    },
    machine: {
      platform: `${os.platform()} ${os.release()}`, cpus: os.cpus().length, cpuModel: (os.cpus()[0] || {}).model,
      totalMemMb: Math.round(os.totalmem() / 1048576), freeMemMb: Math.round(os.freemem() / 1048576),
      loadAvg: os.loadavg(), machineUptimeSec: Math.round(os.uptime()),
    },
    config: { slowRequestMs: SLOW_REQUEST_MS, slowSqlMs: SLOW_SQL_MS, stallMinMs: STALL_MIN_MS, tickIntervalMs: TICK_INTERVAL_MS, maxStoredBattles: MAX_STORED_BATTLES },
    players: { total: get("SELECT COUNT(*) n FROM users").n, active5min: activeSince(5 * 60_000), active1h: activeSince(3600_000), active24h: activeSince(86_400_000) },
    requests: { total: metrics.requestCount, adminRequests: metrics.adminRequests, statusCounts: metrics.statusCounts, rateLimited: metrics.rateLimited, catchupRingsSimulated },
    routes: [...routeStats].map(([route, s]) => ({ route, count: s.count, avgMs: round(s.totalMs / s.count), maxMs: Math.round(s.maxMs), avgSqlMs: round(s.sqlMs / s.count), slow: s.slow }))
      .sort((a, b) => b.avgMs * b.count - a.avgMs * a.count),
    slowRequests: metrics.slow,
    eventLoop: {
      note: "delayMs: how late timers ran. Windows timers alone add ~15-20 ms, so only p99/p999/max mean much. stalls: moments the whole server froze for 300 ms+, with how much of each was SQL.",
      delayMs: { min: round(loopDelay.min / 1e6), mean: round(loopDelay.mean / 1e6), p50: pct(50), p99: pct(99), p999: pct(99.9), max: round(loopDelay.max / 1e6) },
      stalls,
    },
    sql: {
      slowStatements: sqlStats.slow,
      topStatementsByTotalTime: [...sqlStats.byStatement].map(([sql, s]) => ({ sql: sql.replace(/\s+/g, " ").slice(0, 300), calls: s.calls, totalMs: Math.round(s.totalMs), avgMs: round(s.totalMs / s.calls), maxMs: Math.round(s.maxMs) }))
        .sort((a, b) => b.totalMs - a.totalMs).slice(0, 40),
    },
    db: collectDbStats(),
    checkpoints: checkpointStats,
    history: metrics.history,
    errors: metrics.errors,
    clientErrors: diag.clientErrors,
    persisted: persistedDiagnostics(),
    gameplay: gameplaySummary(),
    arena: (() => {
      // The admin Arena panel's report, with players as ids (like the rest of this file) instead of usernames.
      const r = arena.adminReport();
      return {
        note: "days: the last 7 Arena days (skipped = entered accounts left out, by reason; fights null once replays are pruned). workerMsSinceStart: time the background worker spent running fights since this process started; gameplay byDay has arena.worker_ms per day.",
        ...r,
        ratings: { ...r.ratings, top: r.ratings.top.map(({ username, ...row }) => row) },
        workerMsSinceStart: Math.round(diag.clocks.arenaMs),
      };
    })(),
  });
});

// The last REPORT_LOG_DAYS days from the rolling log files (diagnostics.js) -- survives restarts,
// unlike everything above, which only covers the time since this process started.
const REPORT_LOG_DAYS = 7;
function persistedDiagnostics() {
  const events = diag.readRecentEvents(REPORT_LOG_DAYS);
  const of = (...types) => events.filter((e) => types.includes(e.type));
  return {
    days: REPORT_LOG_DAYS,
    note: "snapshots: one per minute (requests, sqlMs, catch-up fights, event-loop p99/max, GC, disk probe ms, memory). stalls: gcMs/sqlMs/catchupMs say where each frozen stretch went; the rest is the machine.",
    serverStartsAndStops: of("server-start", "server-stop"),
    snapshots: of("snapshot"),
    stalls: of("stall"),
    slowRequests: of("slow"),
    catchupPasses: of("catchup-pass"),
    disk: of("disk-slow", "disk-probe-failed"),
    gcLong: of("gc-long"),
    clientErrors: of("client-error"),
    adminActions: of("admin"),
  };
}

// Gameplay over the last GAMEPLAY_DAYS days, from the daily totals (daily_stats) plus a few live
// queries: pass rates, how far and how fast players get, which moves get used, whether new players
// come back, and the economy. Aggregates only.
const GAMEPLAY_DAYS = 30;
function gameplaySummary() {
  diag.flushStats();
  const since = new Date(Date.now() - (GAMEPLAY_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
  const rows = all("SELECT day, key, value FROM daily_stats WHERE day >= ? ORDER BY day", [since]);
  const byDay = {}, total = {};
  for (const r of rows) {
    (byDay[r.day] = byDay[r.day] || {})[r.key] = r.value;
    total[r.key] = (total[r.key] || 0) + r.value;
  }
  const rates = (prefix) => Object.keys(total).filter((k) => k.startsWith(prefix) && k.endsWith(".fights"))
    .map((k) => { const name = k.slice(prefix.length, -".fights".length); const fights = total[k], wins = total[`${prefix}${name}.wins`] || 0; return { name, fights, wins, winRate: +(wins / fights).toFixed(3) }; });
  const byNum = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
  const reach = Object.keys(total).filter((k) => /^reach\.tier\d+$/.test(k)).map((k) => ({ tier: +k.slice(10), players: total[k], avgHoursFromSignup: +((total[`${k}.hours`] || 0) / total[k]).toFixed(1) })).sort((a, b) => a.tier - b.tier);
  const moves = (side) => Object.keys(total).filter((k) => k.startsWith(`move.${side}.`)).map((k) => ({ move: k.slice(`move.${side}.`.length), uses: total[k] })).sort((a, b) => b.uses - a.uses);
  // Did new accounts come back? Per signup day: how many were still playing a day / a week later.
  const cohorts = all(`SELECT substr(created_at, 1, 10) AS day, is_guest AS guest, COUNT(*) AS signups,
      SUM(julianday(last_active_at) - julianday(created_at) >= 1) AS activeAfter1Day,
      SUM(julianday(last_active_at) - julianday(created_at) >= 7) AS activeAfter7Days
    FROM users WHERE created_at >= ? GROUP BY day, is_guest ORDER BY day`, [since]);
  const tierSpread = all("SELECT tier, COUNT(*) AS players FROM users WHERE is_guest = 0 GROUP BY tier ORDER BY tier");
  return {
    days: GAMEPLAY_DAYS,
    note: "Totals over the window. campaign names are t<tier>.l<level>; ascension brackets are steps; ladder/coinladder are <kind>.t<tier>. reach.* counts players first reaching a tier (tier 11 = the Ascension). Moves are counted per use; opponent moves include duels' other player.",
    campaign: rates("campaign.").sort(byNum),
    ascension: rates("ascension.").sort(byNum),
    ladders: rates("ladder.").sort(byNum),
    coinLadders: rates("coinladder.").sort(byNum),
    tiersReached: reach,
    tierSpreadNow: tierSpread,
    playerMoves: moves("player"),
    opponentMoves: moves("opponent"),
    signupCohorts: cohorts,
    totals: Object.fromEntries(Object.entries(total).filter(([k]) => !/^(campaign|ascension|ladder|coinladder|move|reach)\./.test(k))),
    byDay,
  };
}

// ---- GM/player-inspector routes (also /admin, gated by the same ADMIN_TOKEN). Every SELECT here lists
// its columns explicitly rather than using * specifically to keep password_hash/password_salt
// out of every response -- this is the one place in the app that can read ANY player's row, so
// that guarantee matters more here than anywhere else.
const PLAYER_LIST_FIELDS = "id, username, coin, magic_tokens, melee_tokens, ranged_tokens, tier, level, campaign_levels_beaten, cooldown_ends_at, created_at";
const PLAYER_DETAIL_FIELDS = PLAYER_LIST_FIELDS + ", queued_action_json, repeat_notice, ladder_policy, ladder_policy_depth, unlocked_policy_tier, must_rename, previous_username";

// Possible automation (automation.js): who the activity signals point at, and which kinds of action flagged accounts
// do compared with everyone. Informational -- nothing is done to any account.
app.get("/admin/automation", requireAdmin, (req, res) => {
  res.json(automation.report(Date.now(), (id) => (get("SELECT username FROM users WHERE id = ?", [id]) || {}).username || null));
});
// The daily Arena for the admin: first-run state, recent days (fights done/pending/failed, who was left out and why),
// current entries and the shape of the ratings.
app.get("/admin/arena", requireAdmin, (req, res) => res.json(arena.adminReport()));
app.get("/admin/players", requireAdmin, (req, res) => {
  const q = `%${(req.query.q || "").trim()}%`;
  const rows = all(
    `SELECT ${PLAYER_LIST_FIELDS},
       (SELECT COUNT(*) FROM characters c WHERE c.user_id = u.id) AS characterCount,
       (SELECT COUNT(*) FROM battles b WHERE b.user_id = u.id) AS battleCount
     FROM users u WHERE u.username LIKE ? ORDER BY u.id DESC LIMIT 100`,
    [q]
  );
  res.json({ players: rows });
});

app.get("/admin/players/:id", requireAdmin, (req, res) => {
  const user = get(`SELECT ${PLAYER_DETAIL_FIELDS} FROM users WHERE id = ?`, [req.params.id]);
  if (!user) return res.status(404).json({ error: "Player not found" });
  const roster = all(
    "SELECT id, cls, aff, boots, slot3, slot4, special, slot_position, level, name, created_at FROM characters WHERE user_id = ? ORDER BY slot_position IS NULL, slot_position",
    [user.id]
  );
  const battles = all(
    "SELECT id, opponent_kind, opponent_ref, winner, created_at FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 100",
    [user.id]
  );
  const openOrders = all(
    // Only orders still OPEN (the panel's "Open market orders"): filled/cancelled ones used to be listed
    // here too, which read as orders that never closed. Completed trades are in trade history below.
    "SELECT id, side, token_type, price, quantity, remaining, status, created_at FROM market_orders WHERE user_id = ? AND status = 'open' ORDER BY created_at DESC",
    [user.id]
  );
  // "Who they've traded with": buyer_id/seller_id are nullable (an account-deletion anonymizes
  // its own trade history, see schema.sql's own comment on market_trades), hence the COALESCE --
  // a trade whose other side has since deleted their account still shows as a real trade, just
  // with an unknown counterparty instead of silently disappearing or erroring.
  const trades = all(
    `SELECT mt.id, mt.token_type, mt.price, mt.quantity, mt.created_at,
       CASE WHEN mt.buyer_id = ? THEN 'bought' ELSE 'sold' END AS side,
       COALESCE(CASE WHEN mt.buyer_id = ? THEN us.username ELSE ub.username END, 'deleted account') AS counterparty
     FROM market_trades mt
     LEFT JOIN users ub ON ub.id = mt.buyer_id
     LEFT JOIN users us ON us.id = mt.seller_id
     WHERE mt.buyer_id = ? OR mt.seller_id = ?
     ORDER BY mt.id DESC LIMIT 100`,
    [user.id, user.id, user.id, user.id]
  );
  const streak = get("SELECT ladder_class, tier, depth, decision_deadline, pending_intent FROM ladder_streaks WHERE user_id = ?", [user.id]);
  // First clear of each tier boss, with the elapsed time since account creation computed in SQL
  // (both columns are the same datetime('now') UTC text format, so julianday() diffs them exactly).
  const bossClears = all(
    `SELECT tier, cleared_at,
       CAST(ROUND((julianday(cleared_at) - julianday(?)) * 86400) AS INTEGER) AS secondsSinceCreation
     FROM boss_clears WHERE user_id = ? ORDER BY tier`,
    [user.created_at, user.id]
  );
  res.json({ user, roster, battles, openOrders, trades, streak: streak || null, bossClears });
});

// Same expansion GET /battles/:id does for the requesting player's own battles, just admin-scoped
// (any player's battle, not only req.userId's) -- reuses replayBattleFromLog, so this is real,
// not a summary.
// ---- GM write tools (admin token required, like everything under /admin). There's no email on
// accounts, so a forgotten password can only be fixed by hand: this sets a random temporary
// password, shown ONCE to the GM to pass on, and signs the player out everywhere (token_version)
// -- they change it in Settings once back in. ----
app.post("/admin/players/:id/reset-password", requireAdmin, async (req, res) => {
  const user = get("SELECT id, username FROM users WHERE id = ?", [parseInt(req.params.id, 10)]);
  if (!user) return res.status(404).json({ error: "Player not found" });
  const tempPassword = require("crypto").randomBytes(9).toString("base64url"); // 12 characters
  const { hash, salt } = await hashPassword(tempPassword);
  run("UPDATE users SET password_hash = ?, password_salt = ?, token_version = token_version + 1 WHERE id = ?", [hash, salt, user.id]);
  diag.event("admin", { action: "reset-password", playerId: user.id });
  res.json({ username: user.username, tempPassword });
});
// Force a player to rename (e.g. a name impersonating someone): the account is renamed at once to a
// placeholder Guest-NNNNNN name -- so the offending name disappears everywhere, chat history
// included -- and the player must choose a new name the next time they load the game.
// Sets a player's campaign position directly (e.g. to boost someone to Tier 5 so they can join the Arena). Moves tier, level and
// the lifetime levels-beaten counter together (that counter caps how high fighters can be levelled), and the leaderboard
// tiebreak time. It deliberately does NOT record boss clears or count as "reaching" a tier in the gameplay stats, and pays no
// rewards: the stats should describe how players actually progressed, not boosts.
app.post("/admin/players/:id/set-progress", requireAdmin, (req, res) => {
  const user = get("SELECT id, username, tier, level, campaign_levels_beaten FROM users WHERE id = ?", [parseInt(req.params.id, 10)]);
  if (!user) return res.status(404).json({ error: "Player not found" });
  const { tier, level } = req.body || {};
  if (!Number.isInteger(tier) || tier < 1 || tier > ASCENSION_TIER) return res.status(400).json({ error: `Tier must be a whole number from 1 to ${ASCENSION_TIER} (${ASCENSION_TIER} is the Ascension)` });
  const maxLevel = tier >= ASCENSION_TIER ? 100000 : 10;
  if (!Number.isInteger(level) || level < 1 || level > maxLevel) return res.status(400).json({ error: `Level must be a whole number from 1 to ${maxLevel} for this tier` });
  const beaten = campaignLevelsBeatenAt(tier, level);
  run("UPDATE users SET tier = ?, level = ?, campaign_levels_beaten = ?, progress_reached_at = ? WHERE id = ?", [tier, level, beaten, new Date().toISOString(), user.id]);
  diag.event("admin", { action: "set-progress", playerId: user.id, from: { tier: user.tier, level: user.level, beaten: user.campaign_levels_beaten }, to: { tier, level, beaten } });
  res.json({ username: user.username, from: { tier: user.tier, level: user.level, beaten: user.campaign_levels_beaten }, to: { tier, level, beaten } });
});

app.post("/admin/players/:id/force-rename", requireAdmin, (req, res) => {
  const user = get("SELECT id, username, previous_username, must_rename FROM users WHERE id = ?", [parseInt(req.params.id, 10)]);
  if (!user) return res.status(404).json({ error: "Player not found" });
  const placeholder = freeGuestName();
  if (!placeholder) return res.status(503).json({ error: "Couldn't find a free placeholder name -- try again" });
  transaction(() => {
    // Keep the ORIGINAL name for login if they were already mid-rename, not the previous placeholder.
    const loginName = user.must_rename && user.previous_username ? user.previous_username : user.username;
    run("UPDATE users SET username = ?, previous_username = ?, must_rename = 1 WHERE id = ?", [placeholder, loginName, user.id]);
    run("UPDATE chat_messages SET username = ? WHERE user_id = ?", [placeholder, user.id]);
  });
  noteChatRename(user.id, placeholder);
  diag.event("admin", { action: "force-rename", playerId: user.id });
  res.json({ oldName: user.username, placeholder });
});

// Market moderation: cancel every open order a player has (e.g. book spam), each refunded exactly as
// if they'd cancelled it themselves.
app.post("/admin/players/:id/cancel-orders", requireAdmin, (req, res) => {
  const user = get("SELECT id, username FROM users WHERE id = ?", [parseInt(req.params.id, 10)]);
  if (!user) return res.status(404).json({ error: "Player not found" });
  const open = all("SELECT * FROM market_orders WHERE user_id = ? AND status = 'open'", [user.id]);
  transaction(() => { for (const order of open) cancelOrderAndRefund(order); });
  diag.event("admin", { action: "cancel-orders", playerId: user.id, cancelled: open.length });
  res.json({ username: user.username, cancelled: open.length });
});

// Chat moderation: the newest messages (system announcements included), and deleting one.
app.get("/admin/chat", requireAdmin, (req, res) => {
  const messages = all("SELECT id, user_id, username, body, event_json, created_at FROM chat_messages ORDER BY id DESC LIMIT 200");
  res.json({ messages });
});
app.post("/admin/chat/:id/delete", requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const result = run("DELETE FROM chat_messages WHERE id = ?", [id]);
  if (!result.changes) return res.status(404).json({ error: "Message not found" });
  noteChatRemovals([id]); // open chats drop it on their next poll
  diag.event("admin", { action: "delete-chat-message", messageId: id });
  res.json({ ok: true });
});
app.get("/admin/players/:playerId/battles/:battleId", requireAdmin, (req, res) => {
  const battle = get("SELECT * FROM battles WHERE id = ? AND user_id = ?", [req.params.battleId, req.params.playerId]);
  if (!battle) return res.status(404).json({ error: "Battle not found" });
  sendExpandedBattle(req, res, battle, JSON.parse(battle.turn_log_json));
});

// Enemy levels (campaignEnemyLevel, ladderEnemyLevel) live in game/tiers.js.
// The opponent names a stored battle's replay shows ("Campaign T3 L7", "Magic Ladder T4"). Past the
// Tier 10 boss there are no tiers, only Ascension steps -- same naming as strings.js's tiers.*.
const tierTag = (tier) => (tier >= ASCENSION_TIER ? "Ascension" : `T${tier}`);
const campaignOpponentName = (tier, level) => (tier >= ASCENSION_TIER ? `Campaign Ascension ${level}` : `Campaign T${tier} L${level}`);
function withLadderLevel(team, tier) { return team.map((t) => ({ ...t, level: ladderEnemyLevel(tier) })); }

const VALID_CLASSES = { Magic: ["Water", "Fire", "Nature"], Melee: ["Slash", "Stab", "Smash"], Ranged: ["Bow", "LightCrossbow", "HeavyCrossbow"], Wark: ["Wark"] };
const VALID_BOOTS = ["Fast", "Power", "Tank"];

// Persists a runBattle()/runBattleFromTeams() result as a LEAN record -- the starting fighters
// plus the per-turn actionLog (which action id each side took, who won any speed-tie coin flip,
// which bench index a forced switch actually sent in), not the full per-turn HP/mana/status
// snapshots. The engine has exactly one non-deterministic decision per turn (the tie coin flip,
// forwarded here via actionLog's `first`) and NPC action selection is itself randomized but
// captured as the id it resolved to, so this is everything battleEngine.js's
// replayBattleFromLog needs to regenerate the full turn-by-turn record later, on demand, byte-
// for-byte -- see that function's own comment. This is roughly 8x smaller than the full
// snapshot form turn_log_json used to store (measured on this project's existing battle data).
//
// Returns `record` in the OLD full shape (battle-replay-viewer.html/replayFormat.js's expected
// input) built straight from `result`'s own already-computed initial/turnRecords -- callers that
// just resolved this battle live already have that in memory, so returning it costs nothing and
// means nothing downstream of "a battle just finished" (the inline replay, reward text) needs to
// change at all. Only /battles/:id (fetching a PAST battle later) needs to reconstruct it.
// A player's history is kept per CATEGORY -- the newest MAX_STORED_BATTLES campaign fights, ladder
// fights, coin runs and duels each -- so an afternoon of auto-repeat ladders (a battle a minute) can't
// push the campaign fight you lost, replay and all, out of your history. The history list can filter
// by the same categories (GET /battles?kind=). Each player's copy of a duel is their own row, so
// pruning one player's history never touches the other's.
const MAX_STORED_BATTLES = 100;
const BATTLE_CATEGORIES = ["campaign", "ladder", "coin", "duel", "other"];
// The category as SQL, from opponent_kind (see schema.sql): campaign, ladder_<cls>[_streak],
// coin_<role>, pvp_user; anything else (the legacy spar) is "other".
const BATTLE_CATEGORY_SQL = `CASE WHEN opponent_kind = 'campaign' THEN 'campaign' WHEN substr(opponent_kind, 1, 7) = 'ladder_' THEN 'ladder'
  WHEN substr(opponent_kind, 1, 5) = 'coin_' THEN 'coin' WHEN opponent_kind = 'pvp_user' THEN 'duel' ELSE 'other' END`;
function battleCategory(kind) {
  if (kind === "campaign") return "campaign";
  if (kind.startsWith("ladder_")) return "ladder";
  if (kind.startsWith("coin_")) return "coin";
  if (kind === "pvp_user") return "duel";
  return "other";
}
function pruneBattles(userId, category) {
  run(
    `DELETE FROM battles WHERE user_id = ? AND ${BATTLE_CATEGORY_SQL} = ? AND id < (SELECT MIN(id) FROM (SELECT id FROM battles WHERE user_id = ? AND ${BATTLE_CATEGORY_SQL} = ? ORDER BY id DESC LIMIT ?))`,
    [userId, category, userId, category, MAX_STORED_BATTLES]
  );
}
// On boot, trim any category that grew past the cap (a no-op once trimmed).
for (const { user_id, category } of all(`SELECT user_id, ${BATTLE_CATEGORY_SQL} AS category FROM battles GROUP BY user_id, category HAVING COUNT(*) > ?`, [MAX_STORED_BATTLES])) pruneBattles(user_id, category);
function saveBattle(userId, opponentKind, opponentRef, leftName, rightName, result) {
  const leanRecord = {
    title: `${leftName} vs ${rightName}`, leftName, rightName, winner: result.winner,
    startTeamL: result.startTeamL, startActiveL: result.startActiveL,
    startTeamR: result.startTeamR, startActiveR: result.startActiveR,
    actionLog: result.actionLog,
    rules: CURRENT_RULES, // replays re-run actionLog under these rules (see expandLeanRecord)
    // A forfeited live duel (duelBattles.js) ends before its actionLog reaches a winner -- flagged so
    // expandLeanRecord trusts the stored winner instead of the replay's "draw".
    forfeit: result.forfeit || undefined,
  };
  diag.noteBattle(opponentKind, opponentRef, result.winner, leanRecord);
  // The history list's two lineups, stored alongside so GET /battles never reads turn_log_json.
  const { leftTeam, rightTeam } = summarizeLeanTeams(leanRecord);
  const saved = run(
    "INSERT INTO battles (user_id, opponent_kind, opponent_ref, winner, turn_log_json, left_team, right_team) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [userId, opponentKind, opponentRef, result.winner, JSON.stringify(leanRecord), JSON.stringify(leftTeam), JSON.stringify(rightTeam)]
  );
  pruneBattles(userId, battleCategory(opponentKind));
  const record = { title: leanRecord.title, leftName, rightName, winner: result.winner, initial: result.initial, turns: result.turnRecords };
  return { battleId: Number(saved.lastInsertRowid), record };
}
// Persists one resolved real-PvP duel as TWO battle rows, one per participant, so each side's own
// battle history (GET /battles, GET /battles/:id) and inline replay work completely unmodified --
// see battleEngine.js's mirrorBattleResult for why the target's row can reuse saveBattle() as-is
// just by feeding it a relabeled copy of the same result instead of a second simulation.
function saveDuelBattle(challenger, target, opponentRef, result) {
  const forChallenger = saveBattle(challenger.id, "pvp_user", opponentRef, challenger.username, target.username, result);
  const forTarget = saveBattle(target.id, "pvp_user", opponentRef, target.username, challenger.username, mirrorBattleResult(result));
  run("UPDATE battles SET opponent_user_id = ? WHERE id = ?", [target.id, forChallenger.battleId]);
  run("UPDATE battles SET opponent_user_id = ? WHERE id = ?", [challenger.id, forTarget.battleId]);
  return { challengerBattleId: forChallenger.battleId, targetBattleId: forTarget.battleId };
}
// Expands a stored lean record (see saveBattle above) back into the full {title, leftName,
// rightName, winner, initial, turns} shape battle-replay-viewer.html/replayFormat.js already
// expect, by re-running the deterministic engine over its actionLog. Used only when fetching a
// single PAST battle (GET /battles/:id) -- the list view (GET /battles) never needs this, see
// summarizeLeanTeams below.
// Sends a stored battle's expanded replay, or -- when the stored record can't be replayed (a few old battles were saved
// before a replay-determinism bug was fixed and can never be reconstructed) -- a plain "can't be shown" answer instead of a
// server error. The failure is still logged and counted in the error log so damaged records stay visible to the admin.
function sendExpandedBattle(req, res, battleFields, lean) {
  let record;
  try { record = expandLeanRecord(lean); }
  catch (e) {
    console.error(`Replay of ${req.method} ${req.path} can't be rebuilt:`, e.message);
    recordError(e, req);
    return res.status(422).json({ error: "This replay can't be shown: the saved battle record is damaged.", code: "replay_unavailable" });
  }
  res.json({ battle: { ...battleFields, record } });
}
function expandLeanRecord(lean) {
  // Battles saved before rules versions existed were fought under rules 1 (see game/scenario.js).
  const expanded = replayBattleFromLog(lean.startTeamL, lean.startActiveL, lean.startTeamR, lean.startActiveR, lean.actionLog, lean.rules || 1);
  return { title: lean.title, leftName: lean.leftName, rightName: lean.rightName, winner: lean.forfeit ? lean.winner : expanded.winner, initial: expanded.initial, turns: expanded.turnRecords };
}

// Summarizes a stored LEAN battle record (see saveBattle) into what each side's team actually
// WAS, for the battle history list -- L (the requesting user) always knows their own team; R
// (the opponent) only reveals a bench slot's affinity if that fighter was actually sent out at
// some point (matches the same sticky "revealed" rule the live battle UI already uses -- once
// shown, always shown, even after switching out). A slot that never went active comes back as
// `null`, not a real affinity -- the frontend decides how to render "unknown" (e.g. "???").
//
// Deliberately does NOT call replayBattleFromLog/resolveTeamTurn -- which side was active when
// is pure bookkeeping (switches are data, not combat math), fully recoverable by walking
// actionLog's switch ids and switchR overrides alone, so this stays as cheap as the list route's
// own comment already promises without needing to re-run the engine for every row.
function summarizeLeanTeams(lean) {
  const leftTeam = lean.startTeamL.map((f) => f.aff);
  const rightAff = lean.startTeamR.map((f) => f.aff);
  const revealedRight = new Array(rightAff.length).fill(false);
  revealedRight[lean.startActiveR] = true;
  let activeR = lean.startActiveR;
  for (const entry of lean.actionLog) {
    if (typeof entry.b === "string" && entry.b.startsWith("switch_")) {
      activeR = parseInt(entry.b.slice("switch_".length), 10);
      revealedRight[activeR] = true;
    }
    if (entry.switchR != null) {
      activeR = entry.switchR;
      revealedRight[activeR] = true;
    }
  }
  return { leftTeam, rightTeam: rightAff.map((aff, i) => (revealedRight[i] ? aff : null)) };
}

// Builds one player-owned character's battle setup, carrying the two fields battleEngine.js needs
// to gate Signature and dispatch to Tactics instead of the heuristic AI (see its
// computeFighterMoves/chooseAction and tactics-system-spec.md): `isPlayerCharacter` (NPCs,
// generated fresh by rosterGenerator.js, never carry this or a meaningful level) and
// `tacticsRules` (only attached once this specific character has actually unlocked Tactics,
// i.e. level 11+ -- a locked character's tactics_json, if any, is simply never read into battle).
// `basicsOnly` (Tier 1 campaign/ladder format) forces a fully bare kit regardless of level -- Tier
// 1's own environmental rule ("no equipment exists yet"). Boots and Slot 2/3/4/Special are all
// gated by THIS character's own level (game/tiers.js's KIT_UNLOCK_LEVELS: 11/21/31/41) -- per-
// fighter investment. The AI's own kit grows on a separate, account-TIER-based schedule instead
// (KIT_TIER_UNLOCKS in game/tiers.js, applied in rosterGenerator.js) -- the two are deliberately
// different axes: tier is what the announcement popup and the AI's kit react to, level is what
// actually unlocks a specific fighter's own use of the slot. A fighter's level cap is itself capped
// by campaign_levels_beaten, so e.g. level 21 can only ever be reached once the Tier 2 boss is
// already beaten (already Tier 3) -- basicsOnly and these level gates can never actually conflict.
// fairFight (Duels only): turns off the level-gap damage bonus for this fighter -- see
// harness.js's resolveAttack/makeFighter. Deliberately NOT a level override: boots/Slot 3/4/
// Special and Tactics access all stay gated by the character's REAL level, same as any other
// fight -- a duel with this on is decided by matchup and kit choices, not by who out-leveled whom.
function toPlayerFighterSetup(c, { basicsOnly = false, fairFight = false } = {}) {
  // A player character ALWAYS acts by its Tactics -- never the NPC heuristic scorer, which is what
  // used to make unconfigured characters switch out and pick moves on their own. Below level 11
  // (Tactics not unlocked) or with nothing authored, that's just the default: no rules, fallback
  // "always Slot 1", so the only switch that ever happens is the forced one after a faint.
  const tacticsRules = c.level >= 11 ? parseTactics(c.tactics_json) : { rules: [], fallback: { type: "slot1" } };
  return {
    charId: c.id, // Tactics' switch rules point at a character, not a roster position
    cls: c.cls, aff: c.aff,
    boots: c.level >= 11 ? c.boots : null,
    slot3: (!basicsOnly && c.level >= KIT_UNLOCK_LEVELS.slot3) ? c.slot3 : null,
    slot4: (!basicsOnly && c.level >= KIT_UNLOCK_LEVELS.slot4) ? c.slot4 : null,
    special: (!basicsOnly && c.level >= KIT_UNLOCK_LEVELS.special) ? c.special : null,
    level: c.level,
    basicsOnly,
    fairFight,
    isPlayerCharacter: true,
    tacticsRules,
  };
}

// ---- Static game data ----
// The 12 evolutionarily-extracted AI presets (4 archetypes x Easy/Medium/Hard), see
// tools/extract_ai_presets.js. Not wired into any opponent-generation endpoint yet -- campaign
// and ladder attempts still use generateCampaignLevelTeam/generateLadderTeam's procedural generation.
// This just makes the presets fetchable so a client (e.g. a "Quick Match vs preset" mode, which
// battle-prototype.jsx's own setup screen already has client-side) has something to call.
app.get("/ai-presets", (req, res) => {
  res.json({ presets: AI_PRESETS });
});

// The real, authoritative Slot 3/4/Special choices for a class+affinity combo (harness.js's
// abilityOptions -- same data the engine itself resolves actions against), so the team editor
// can render genuine options with real names/notes/mana costs instead of a hand-duplicated copy
// that could drift out of sync.
app.get("/ability-options/:cls/:aff", (req, res) => {
  const { cls, aff } = req.params;
  if (!VALID_CLASSES[cls] || !VALID_CLASSES[cls].includes(aff)) return res.status(400).json({ error: `Invalid class/affinity combination: ${cls}/${aff}` });
  res.json({ options: abilityOptions({ cls, aff }) });
});

// Every move in the game with its real numbers, for the Guide's Move Compendium -- computed from
// harness.js's tables once at startup (game/moveCatalog.js), since they never change at runtime.
const MOVE_CATALOG = moveCatalog();
app.get("/moves", (req, res) => {
  res.json({ moves: MOVE_CATALOG });
});

// ---- Accounts ----
// Usernames show up in chat, the leaderboard and duel challenges, so they're restricted to plain
// ASCII letters/digits/_/- (no lookalike Unicode, no invisible or trailing whitespace), 3-20
// characters, unique regardless of case ("Bob" can't sign up next to "bob"), and can't claim a
// name that reads as staff or the system. Applied at signup only -- existing accounts keep
// whatever name they already have and log in exactly as before.
const USERNAME_RE = /^[A-Za-z0-9_-]{3,20}$/;
const RESERVED_USERNAMES = new Set(["system", "admin", "administrator", "mod", "moderator", "gm", "staff", "support", "tenfold", "server"]);
function usernameError(username) {
  if (typeof username !== "string" || !USERNAME_RE.test(username)) return "Username must be 3-20 characters: letters, numbers, _ or -";
  if (RESERVED_USERNAMES.has(username.toLowerCase())) return "That username is reserved";
  if (/^guest/i.test(username)) return "Usernames can't start with \"Guest\"";
  return null;
}

// Usernames that merely LOOK like an existing one are refused too (someone registered "ThessaIoniki",
// capital I, to pass as "Thessaloniki"). Both names are reduced to a look-alike skeleton -- lowercase,
// I/l/1/| as one letter, O/0 as one, "rn" as "m", "vv" as "w", 5 as s, "_" and "-" dropped -- and a
// match against any other account's skeleton counts as taken. A scan of every name is fine at this
// scale; it's only run at signup and when a guest saves its account.
function usernameSkeleton(name) {
  return name.toLowerCase().replace(/rn/g, "m").replace(/vv/g, "w").replace(/[il1|]/g, "i").replace(/[o0]/g, "o").replace(/5/g, "s").replace(/[_-]/g, "");
}
// A new account has just agreed to the current Privacy Policy, so it shouldn't be told "we updated it" (see TUTORIAL_SCHEDULE
// in index.html). Bump the key there and here together when the policy next changes in a way that matters.
const NEW_ACCOUNT_TUTORIALS_SEEN = JSON.stringify(["privacyUpdateArena"]);
function usernameLookalikeTaken(name, exceptUserId = null) {
  const skeleton = usernameSkeleton(name);
  return all("SELECT id, username FROM users").some((u) => u.id !== exceptUserId && usernameSkeleton(u.username) === skeleton);
}

app.post("/signup", authLimiter, async (req, res) => {
  const { username, password } = req.body || {};
  const nameErr = usernameError(username);
  if (nameErr) return res.status(400).json({ error: nameErr });
  if (!password || typeof password !== "string" || password.length < 6) return res.status(400).json({ error: "Password must be at least 6 characters" });
  if (get("SELECT id FROM users WHERE username = ? COLLATE NOCASE", [username])) return res.status(409).json({ error: "Username already taken" });
  if (usernameLookalikeTaken(username)) return res.status(409).json({ error: "That username looks too much like an existing player's -- pick another" });

  const { hash, salt } = await hashPassword(password);
  const result = run("INSERT INTO users (username, password_hash, password_salt, last_active_at, tutorials_seen) VALUES (?, ?, ?, ?, ?)", [username, hash, salt, new Date().toISOString(), NEW_ACCOUNT_TUTORIALS_SEEN]);
  const userId = Number(result.lastInsertRowid);
  const token = signLoginToken(userId, 0);
  diag.count("account.signup");
  res.status(201).json({ token, user: { id: userId, username, coin: 100, magic_tokens: 0, melee_tokens: 0, ranged_tokens: 0, tier: 1, level: 1 } });
});

// ---- Guest accounts: play first, sign up later. A guest is a normal account row with is_guest = 1, a
// generated "Guest-NNNNNN" name (the "Guest" prefix is reserved, see usernameError) and a random
// password nobody knows, so its only way in is the long-lived token handed back here. Guests can't
// use the market, chat or duels (requireFullAccount) until POST /account/claim gives them a real
// name and password; unclaimed guests are deleted after GUEST_MAX_IDLE_MS without play.
const GUEST_MAX_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
// A free "Guest-NNNNNN" name (the prefix is reserved -- usernameError), or null if none turned up.
function freeGuestName() {
  for (let i = 0; i < 20; i++) {
    const candidate = `Guest-${require("crypto").randomInt(100000, 1000000)}`;
    if (!get("SELECT id FROM users WHERE username = ? COLLATE NOCASE", [candidate])) return candidate;
  }
  return null;
}
app.post("/guest", guestLimiter, async (req, res) => {
  const username = freeGuestName();
  if (!username) return res.status(503).json({ error: "Couldn't create a guest account right now -- try again" });
  const { hash, salt } = await hashPassword(require("crypto").randomBytes(32).toString("hex"));
  const result = run("INSERT INTO users (username, password_hash, password_salt, last_active_at, is_guest, tutorials_seen) VALUES (?, ?, ?, ?, 1, ?)", [username, hash, salt, new Date().toISOString(), NEW_ACCOUNT_TUTORIALS_SEEN]);
  const userId = Number(result.lastInsertRowid);
  const token = signToken({ userId, tv: 0 }, GUEST_TOKEN_TTL_MS);
  diag.count("account.guest");
  res.status(201).json({ token, user: { id: userId, username, is_guest: 1, coin: 100, magic_tokens: 0, melee_tokens: 0, ranged_tokens: 0, tier: 1, level: 1 } });
});

// Turns the signed-in guest into a normal account: same row, so every fighter, token and battle stays.
app.post("/account/claim", authLimiter, requireAuth, async (req, res) => {
  const user = get("SELECT id, is_guest, token_version FROM users WHERE id = ?", [req.userId]);
  if (!user.is_guest) return res.status(400).json({ error: "This account is already saved" });
  const { username, password } = req.body || {};
  const nameErr = usernameError(username);
  if (nameErr) return res.status(400).json({ error: nameErr });
  if (!password || typeof password !== "string" || password.length < 6) return res.status(400).json({ error: "Password must be at least 6 characters" });
  if (get("SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id != ?", [username, req.userId])) return res.status(409).json({ error: "Username already taken" });
  if (usernameLookalikeTaken(username, req.userId)) return res.status(409).json({ error: "That username looks too much like an existing player's -- pick another" });
  const { hash, salt } = await hashPassword(password);
  run("UPDATE users SET username = ?, password_hash = ?, password_salt = ?, is_guest = 0 WHERE id = ?", [username, hash, salt, req.userId]);
  // A normal-length login from here on, like any other account's.
  diag.count("account.guest_saved");
  res.json({ token: signLoginToken(req.userId, user.token_version), username });
});

// A forced rename (see /admin/players/:id/force-rename): the player picks their new name, under the
// same rules as signup -- lookalikes included. Only open while an admin has required it.
app.post("/account/rename", authLimiter, requireAuth, (req, res) => {
  const user = get("SELECT id, must_rename FROM users WHERE id = ?", [req.userId]);
  if (!user.must_rename) return res.status(400).json({ error: "Your username doesn't need changing" });
  const { username } = req.body || {};
  const nameErr = usernameError(username);
  if (nameErr) return res.status(400).json({ error: nameErr });
  if (get("SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id != ?", [username, req.userId])) return res.status(409).json({ error: "Username already taken" });
  if (usernameLookalikeTaken(username, req.userId)) return res.status(409).json({ error: "That username looks too much like an existing player's -- pick another" });
  transaction(() => {
    run("UPDATE users SET username = ?, must_rename = 0, previous_username = NULL WHERE id = ?", [username, req.userId]);
    run("UPDATE chat_messages SET username = ? WHERE user_id = ?", [username, req.userId]); // their chat history follows the new name
  });
  noteChatRename(req.userId, username);
  res.json({ username });
});

// For routes a guest can't use yet. Runs after requireAuth.
function requireFullAccount(req, res, next) {
  const user = get("SELECT is_guest FROM users WHERE id = ?", [req.userId]);
  if (user && user.is_guest) return res.status(403).json({ error: "Save your account to use this", code: "guest_restricted" });
  next();
}

app.post("/login", authLimiter, async (req, res) => {
  const { username, password } = req.body || {};
  // A player an admin force-renamed doesn't know their placeholder name, so until they pick a new
  // one (must_rename), their old name still logs them in.
  const user = get("SELECT * FROM users WHERE username = ?", [username || ""])
    || get("SELECT * FROM users WHERE must_rename = 1 AND previous_username = ? COLLATE NOCASE", [username || ""]);
  if (!user || !(await verifyPassword(password || "", user.password_hash, user.password_salt))) {
    diag.count("login.failed");
    return res.status(401).json({ error: "Invalid username or password" });
  }
  diag.count("login.ok");
  const token = signLoginToken(user.id, user.token_version);
  res.json({ token, user: { id: user.id, username: user.username, coin: user.coin, magic_tokens: user.magic_tokens, melee_tokens: user.melee_tokens, ranged_tokens: user.ranged_tokens, tier: user.tier, level: user.level } });
});

app.get("/me", requireAuth, (req, res) => {
  settleAccount(req.userId, POLL_CATCHUP_STEPS);
  const user = get("SELECT id, username, is_guest, must_rename, coin, magic_tokens, melee_tokens, ranged_tokens, tier, level, campaign_levels_beaten, early_track_teammates_granted, cooldown_ends_at, queued_action_json, repeat_notice, tutorials_seen, ladder_tier FROM users WHERE id = ?", [req.userId]);
  if (!user) return res.status(404).json({ error: "User not found" });
  // Keeps an active player logged in: when their token is getting old, hand back a fresh one (the page stores it).
  // A guest's token is its only way in, so theirs renews daily; everyone else's lasts 30 days and renews once a
  // week of it has been used, up to the 180-day cap (see auth.js).
  const refreshedToken = renewedToken({ userId: req.userId, tv: get("SELECT token_version FROM users WHERE id = ?", [req.userId]).token_version, exp: req.tokenExp, sat: req.tokenSat, isGuest: !!user.is_guest }) || undefined;
  const roster = all("SELECT * FROM characters WHERE user_id = ? ORDER BY slot_position IS NULL, slot_position", [req.userId]);
  // Which saved team the roster bar's lineup came from, and whether it has drifted from it (the bar edits the working
  // lineup only; see game/teams.js). null until the account has a team.
  const activeRow = get("SELECT id, name, members_json FROM teams WHERE user_id = ? AND active = 1", [req.userId]);
  const activeTeam = activeRow ? { id: activeRow.id, name: activeRow.name, modified: lineupDiffers(snapshotMembers(roster), parseMembers(activeRow.members_json)) } : null;
  // A finished Arena day this player was in and hasn't looked at yet (a few indexed lookups; null for everyone else).
  const arenaResults = !user.is_guest && user.tier >= ARENA_MIN_TIER ? arena.resultsFor(req.userId) : null;
  res.json({ user: { ...user, ladderTier: ladderTierFor(user), tutorials_seen: JSON.parse(user.tutorials_seen || "[]"), cooldown: describeCooldown(req.userId, user), devToolsEnabled: devToolsAllowed(req) }, roster, activeTeam, arenaResults, refreshedToken });
});

// Marks one tutorial-popup key as permanently shown for this account (see STRINGS.tutorial and
// the TUTORIAL_SCHEDULE in index.html) -- idempotent, so a client can call this the instant it
// decides to show a popup without worrying about double-firing on a retried request.
app.post("/tutorials/seen", requireAuth, (req, res) => {
  const { key } = req.body || {};
  const user = get("SELECT tutorials_seen FROM users WHERE id = ?", [req.userId]);
  const seen = JSON.parse(user.tutorials_seen || "[]");
  const keyErr = tutorialKeyError(key, seen);
  if (keyErr) return res.status(400).json({ error: keyErr });
  if (!seen.includes(key)) {
    seen.push(key);
    run("UPDATE users SET tutorials_seen = ? WHERE id = ?", [JSON.stringify(seen), req.userId]);
  }
  res.json({ tutorials_seen: seen });
});

// ---- Roster ----
app.post("/characters", requireAuth, (req, res) => {
  const { cls, aff, boots } = req.body || {};
  if (!VALID_CLASSES[cls] || !VALID_CLASSES[cls].includes(aff)) return res.status(400).json({ error: `Invalid class/affinity combination: ${cls}/${aff}` });
  if (!VALID_BOOTS.includes(boots || "Power")) return res.status(400).json({ error: "Invalid boots" });
  const loadoutErr = creationLoadoutError(abilityOptions({ cls, aff }), req.body);
  if (loadoutErr) return res.status(400).json({ error: loadoutErr });

  const hasAnyCharacter = get("SELECT id FROM characters WHERE user_id = ? LIMIT 1", [req.userId]);

  // Every character after the free starter costs coin and needs Tier 2 (game/tiers.js).
  if (hasAnyCharacter) {
    const illegal = newFighterIllegality(get("SELECT tier, coin FROM users WHERE id = ?", [req.userId]));
    if (illegal) return res.status(illegal.status).json({ error: illegal.error });
  }

  if (hasAnyCharacter) run("UPDATE users SET coin = coin - ? WHERE id = ?", [NEW_FIGHTER_COST, req.userId]);

  // A brand-new account's very first character goes straight into the party (slot 0), not the
  // bench -- an account with zero characters can only be at the mandatory first-fighter gate (see
  // showCharacterPicker in index.html), and leaving a player's only fighter benched right after
  // picking it forces an extra, confusing "why can't I fight yet" click before their first battle.
  const slotPosition = hasAnyCharacter ? null : 0;
  const result = run(
    "INSERT INTO characters (user_id, cls, aff, boots, slot3, slot4, special, slot_position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [req.userId, cls, aff, boots || "Power", req.body.slot3 || null, req.body.slot4 || null, req.body.special || null, slotPosition]
  );
  const character = get("SELECT * FROM characters WHERE id = ?", [Number(result.lastInsertRowid)]);
  diag.count(hasAnyCharacter ? `recruit.${aff}` : `starter.${aff}`);
  res.status(201).json({ character });
});

app.get("/characters", requireAuth, (req, res) => {
  res.json({ characters: all("SELECT * FROM characters WHERE user_id = ?", [req.userId]) });
});

// Boots/Slot3/Slot4/Special can be changed at any time, not just at creation -- per design,
// nothing about them is locked in once picked. Class/affinity are the fighter's fixed identity
// and aren't editable here. Each field is independently optional in the request (only the ones
// present get validated/changed) so the team editor can save a single field at a time.
app.post("/characters/:id/loadout", requireAuth, (req, res) => {
  const character = get("SELECT * FROM characters WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!character) return res.status(404).json({ error: "Character not found" });

  const { boots, slot3, slot4, special } = req.body || {};
  const opts = abilityOptions({ cls: character.cls, aff: character.aff });
  const updates = {};

  if (boots !== undefined) {
    if (!VALID_BOOTS.includes(boots)) return res.status(400).json({ error: "Invalid boots" });
    updates.boots = boots;
  }
  if (slot3 !== undefined) {
    if (slot3 !== null && !opts.slot3choices.some((a) => a.id === slot3)) return res.status(400).json({ error: `Invalid Slot 3 choice for ${character.aff} ${character.cls}: ${slot3}` });
    updates.slot3 = slot3;
  }
  if (slot4 !== undefined) {
    if (slot4 !== null && !opts.slot4choices.some((a) => a.id === slot4)) return res.status(400).json({ error: `Invalid Slot 4 choice: ${slot4}` });
    updates.slot4 = slot4;
  }
  if (special !== undefined) {
    if (special !== null && !opts.specialChoices.some((a) => a.id === special)) return res.status(400).json({ error: `Invalid Special choice: ${special}` });
    updates.special = special;
  }

  const fields = Object.keys(updates);
  if (!fields.length) return res.status(400).json({ error: "No loadout fields given (boots/slot3/slot4/special)" });
  run(`UPDATE characters SET ${fields.map((f) => `${f} = ?`).join(", ")} WHERE id = ?`, [...fields.map((f) => updates[f]), req.params.id]);
  res.json({ character: get("SELECT * FROM characters WHERE id = ?", [req.params.id]) });
});

app.post("/characters/:id/activate", requireAuth, (req, res) => {
  const character = get("SELECT * FROM characters WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!character) return res.status(404).json({ error: "Character not found" });
  const { slotPosition } = req.body || {};
  if (!isValidSlotPosition(slotPosition)) return res.status(400).json({ error: "Slot position must be a whole number, or null to bench" });
  const user = get("SELECT tier FROM users WHERE id = ?", [req.userId]);
  if (slotPosition !== null && (slotPosition < 0 || slotPosition >= teamSizeForTier(user.tier))) {
    return res.status(400).json({ error: `Slot position must be within your current team size (0-${teamSizeForTier(user.tier) - 1})` });
  }
  // Moving into an occupied slot swaps: whoever is there takes this fighter's old place (the bench,
  // if it came from there), in one step, so the team is never briefly a fighter short.
  const occupant = slotPosition === null ? null
    : get("SELECT id FROM characters WHERE user_id = ? AND slot_position = ? AND id != ?", [req.userId, slotPosition, req.params.id]);
  transaction(() => {
    if (occupant) run("UPDATE characters SET slot_position = ? WHERE id = ?", [character.slot_position, occupant.id]);
    run("UPDATE characters SET slot_position = ? WHERE id = ?", [slotPosition, req.params.id]);
  });
  res.json({ character: get("SELECT * FROM characters WHERE id = ?", [req.params.id]) });
});

// Character leveling: a meta-progression stat, not a battle-setup choice like boots or loadout.
// Costs tokens of the character's own class (Wark: a share of EACH type) to go from its current
// level to the next -- a simple linear curve (game/tiers.js's levelUpCost), an explicit
// placeholder like this codebase's other reward/cost curves (easy to retune later). Capped by the owning ACCOUNT's campaign_levels_beaten (schema.sql) -- a character can
// never be leveled past what the account has actually earned through campaign progress, so this
// can't be used to bypass campaign progression, only to spend farmed tokens on an edge within it.
// Optional targetLevel (a whole number above the character's current level, up to the account's
// cap) levels it straight there in one charge -- the sum of levelUpCost at every level crossed,
// not a loop of single steps. Left out, behaves exactly as it always has (one level). This is the
// same cost either way: bulk-leveling from 1 to 50 costs exactly what fifty single clicks would.
app.post("/characters/:id/levelup", requireAuth, (req, res) => {
  const character = get("SELECT * FROM characters WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!character) return res.status(404).json({ error: "Character not found" });
  const user = get("SELECT campaign_levels_beaten, magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [req.userId]);
  const cap = Math.min(MAX_CHARACTER_LEVEL, user.campaign_levels_beaten + 1);
  if (character.level >= cap) {
    return res.status(400).json({ error: cap >= MAX_CHARACTER_LEVEL
      ? `This character is already at the highest level (${MAX_CHARACTER_LEVEL}).`
      : `This character is already at your account's level cap (${cap}). Beat more campaign levels to raise it.` });
  }
  const { targetLevel } = req.body || {};
  const target = targetLevel === undefined ? character.level + 1 : targetLevel;
  if (!Number.isInteger(target) || target <= character.level || target > cap) {
    return res.status(400).json({ error: `targetLevel must be a whole number greater than ${character.level} and at most ${cap}` });
  }
  let cost = 0;
  for (let lvl = character.level; lvl < target; lvl++) cost += levelUpCost(character.cls, lvl);
  if (character.cls === "Wark") {
    if (user.magic_tokens < cost || user.melee_tokens < cost || user.ranged_tokens < cost) {
      return res.status(402).json({ error: `Leveling this Wark up to ${target} costs ${cost} of each token type`, tokens: user });
    }
    run("UPDATE users SET magic_tokens = magic_tokens - ?, melee_tokens = melee_tokens - ?, ranged_tokens = ranged_tokens - ? WHERE id = ?", [cost, cost, cost, req.userId]);
  } else {
    const tokenColumn = LADDER_TOKEN_COLUMN[character.cls];
    if (user[tokenColumn] < cost) {
      return res.status(402).json({ error: `Leveling this character up to ${target} costs ${cost} ${character.cls} tokens`, tokens: user });
    }
    run(`UPDATE users SET ${tokenColumn} = ${tokenColumn} - ? WHERE id = ?`, [cost, req.userId]);
  }
  run("UPDATE characters SET level = ? WHERE id = ?", [target, req.params.id]);
  const updatedUser = get("SELECT coin, magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [req.userId]);
  diag.count("levelup");
  res.json({ character: get("SELECT * FROM characters WHERE id = ?", [req.params.id]), tokens: updatedUser });
});

// ---- Tactics (see tactics-system-spec.md and game/tactics.js): a character's own rule list is
// per-character (not shared per-team, since switching changes who's active), and only takes
// effect in battle once this specific character is level 11+ -- see toPlayerFighterSetup and
// battleEngine.js's matching Signature gate. Purchasing conditions/actions/slots/the fallback
// toggle is account-wide (see the /tactics endpoints further down); this pair of endpoints is
// just reading/writing one character's own authored rules against whatever the account has
// already unlocked. ----
app.get("/characters/:id/tactics", requireAuth, (req, res) => {
  const character = get("SELECT * FROM characters WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!character) return res.status(404).json({ error: "Character not found" });
  const roster = all("SELECT id, slot_position FROM characters WHERE user_id = ?", [req.userId]);
  res.json({ unlocked: character.level >= 11, tactics: upgradeLegacyTargets(parseTactics(character.tactics_json), roster) });
});

// ---- Team slots (see game/teams.js): saved presets of a whole team + each character's loadout and tactics.
// The active team's live state is the characters' own slot_position/tactics_json, so nothing in
// combat knows teams exist; a team row is a snapshot that's refreshed from the live state right
// before anything reads or switches it. An account's first team is created lazily. ----
// The live lineup as team members (see game/teams.js's snapshotMembers).
function liveMembers(userId) {
  return snapshotMembers(all("SELECT id, slot_position, tactics_json, boots, slot3, slot4, special FROM characters WHERE user_id = ?", [userId]));
}
// An account's first team is created from the lineup it already has.
function ensureTeams(userId) {
  if (!get("SELECT id FROM teams WHERE user_id = ? LIMIT 1", [userId])) {
    run("INSERT INTO teams (user_id, name, active, members_json) VALUES (?, ?, 1, ?)", [userId, "Team 1", JSON.stringify(liveMembers(userId))]);
  }
}
// One-time, at the first boot of this version: before it, a team's saved row was kept in step with the live lineup
// automatically, so an active team's row could lag behind what the player actually had fielded. From here on a saved team
// only changes when it is saved, so every active team is brought up to date once, here (not on later boots, which would
// overwrite what players have saved since).
(function syncActiveTeamsOnceForSavedLineups() {
  if (get("SELECT 1 AS done FROM app_meta WHERE key = 'teams_saved_lineups'")) return;
  for (const t of all("SELECT user_id FROM teams WHERE active = 1")) {
    run("UPDATE teams SET members_json = ? WHERE user_id = ? AND active = 1", [JSON.stringify(liveMembers(t.user_id)), t.user_id]);
  }
  run("INSERT INTO app_meta (key, value) VALUES ('teams_saved_lineups', ?)", [new Date().toISOString()]);
})();
// Writes the live lineup into the ACTIVE team -- only ever called by the player's explicit "Save lineup".
function saveLineupToActiveTeam(userId) {
  ensureTeams(userId);
  run("UPDATE teams SET members_json = ? WHERE user_id = ? AND active = 1", [JSON.stringify(liveMembers(userId)), userId]);
}
// A Tactics save also updates that fighter's Tactics in the active team (and only that: no slots, no loadout).
function saveTacticsToActiveTeam(userId, characterId, tacticsJson) {
  ensureTeams(userId);
  const team = get("SELECT id, members_json FROM teams WHERE user_id = ? AND active = 1", [userId]);
  const members = parseMembers(team.members_json);
  const m = members.find((x) => x.characterId === characterId);
  if (m) m.tactics = tacticsJson || null; else members.push({ characterId, slotPosition: null, tactics: tacticsJson || null });
  run("UPDATE teams SET members_json = ? WHERE id = ?", [JSON.stringify(members), team.id]);
}
// Teams as the screens see them; the active one says whether the working lineup has drifted from it.
function teamsPayload(userId) {
  ensureTeams(userId);
  const live = liveMembers(userId);
  return { teams: all("SELECT * FROM teams WHERE user_id = ? ORDER BY id", [userId]).map((t) => {
    const members = parseMembers(t.members_json);
    return { ...describeTeam(t, members), ...(t.active ? { modified: lineupDiffers(live, members) } : {}) };
  }) };
}
const findTeam = (req) => get("SELECT * FROM teams WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);

app.get("/teams", requireAuth, (req, res) => res.json(teamsPayload(req.userId)));

// A new team starts EMPTY (no fielded characters, blank tactics) and isn't activated.
app.post("/teams", requireAuth, (req, res) => {
  ensureTeams(req.userId);
  const existing = all("SELECT name FROM teams WHERE user_id = ?", [req.userId]);
  if (existing.length >= MAX_TEAMS) return res.status(400).json({ error: `You can have at most ${MAX_TEAMS} teams -- delete one first` });
  run("INSERT INTO teams (user_id, name, active, members_json) VALUES (?, ?, 0, '[]')", [req.userId, nextTeamName(existing)]);
  res.status(201).json(teamsPayload(req.userId));
});

// Load a saved team into the characters as the working lineup (the outgoing team is NOT written to -- only an
// explicit Save lineup changes a saved team). Shared by the route below
// and the repeat queue (a step can name a team to switch to before it fires -- see
// activateTeamForStep), so both go through the exact same write, not two copies of it.
function activateTeamRow(userId, target) {
  transaction(() => {
    const chars = all("SELECT id FROM characters WHERE user_id = ?", [userId]);
    for (const l of loadMembers(chars, parseMembers(target.members_json))) {
      run("UPDATE characters SET slot_position = ?, tactics_json = ? WHERE id = ?", [l.slot_position, l.tactics_json, l.id]);
      // The team's saved loadout, when it has one for this fighter (an older team doesn't: the fighter keeps what it has).
      if (l.loadout) run("UPDATE characters SET boots = COALESCE(?, boots), slot3 = ?, slot4 = ?, special = ? WHERE id = ?", [l.loadout.boots, l.loadout.slot3, l.loadout.slot4, l.loadout.special, l.id]);
    }
    run("UPDATE teams SET active = 0 WHERE user_id = ?", [userId]);
    run("UPDATE teams SET active = 1 WHERE id = ?", [target.id]);
  });
}

// Free, instant, any time: load the team's saved lineup. Any unsaved lineup changes to the team being left are dropped.
app.post("/teams/:id/activate", requireAuth, (req, res) => {
  const team = findTeam(req);
  if (!team) return res.status(404).json({ error: "Team not found" });
  activateTeamRow(req.userId, team);
  res.json(teamsPayload(req.userId));
});
// The one way a lineup (who's fielded where, plus boots/moves) gets into a saved team: the player saves it.
app.post("/teams/:id/save-lineup", requireAuth, (req, res) => {
  const team = findTeam(req);
  if (!team) return res.status(404).json({ error: "Team not found" });
  if (!team.active) return res.status(400).json({ error: "Only the active team's lineup can be saved -- switch to it first" });
  saveLineupToActiveTeam(req.userId);
  res.json(teamsPayload(req.userId));
});
// Throws away the working lineup's changes: reloads the active team as it was saved.
app.post("/teams/:id/revert", requireAuth, (req, res) => {
  const team = findTeam(req);
  if (!team) return res.status(404).json({ error: "Team not found" });
  if (!team.active) return res.status(400).json({ error: "Only the active team has a working lineup to revert" });
  activateTeamRow(req.userId, team);
  res.json(teamsPayload(req.userId));
});

app.put("/teams/:id/name", requireAuth, (req, res) => {
  const team = findTeam(req);
  if (!team) return res.status(404).json({ error: "Team not found" });
  const cleaned = cleanCharacterName((req.body || {}).name);
  if (cleaned.error) return res.status(400).json({ error: cleaned.error });
  run("UPDATE teams SET name = ? WHERE id = ?", [cleaned.name || team.name, team.id]);
  res.json(teamsPayload(req.userId));
});

app.delete("/teams/:id", requireAuth, (req, res) => {
  const team = findTeam(req);
  if (!team) return res.status(404).json({ error: "Team not found" });
  if (team.active) return res.status(400).json({ error: "You can't delete the active team -- switch to another team first" });
  run("DELETE FROM arena_entries WHERE team_id = ? AND user_id = ?", [team.id, req.userId]); // a deleted team can't stay the Arena team
  run("DELETE FROM teams WHERE id = ?", [team.id]);
  res.json(teamsPayload(req.userId));
});

// Rename a character (cosmetic; an empty name clears it back to the derived "<Affinity> <Class>").
app.put("/characters/:id/name", requireAuth, (req, res) => {
  const character = get("SELECT * FROM characters WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!character) return res.status(404).json({ error: "Character not found" });
  const cleaned = cleanCharacterName((req.body || {}).name);
  if (cleaned.error) return res.status(400).json({ error: cleaned.error });
  run("UPDATE characters SET name = ? WHERE id = ?", [cleaned.name, req.params.id]);
  res.json({ character: get("SELECT * FROM characters WHERE id = ?", [req.params.id]) });
});

app.put("/characters/:id/tactics", requireAuth, (req, res) => {
  const character = get("SELECT * FROM characters WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!character) return res.status(404).json({ error: "Character not found" });
  if (character.level < 11) return res.status(403).json({ error: "Tactics unlocks at level 11 -- this character isn't there yet" });

  const { rules, fallback } = req.body || {};
  const user = get("SELECT tactics_unlocks_json FROM users WHERE id = ?", [req.userId]);
  const unlocks = parseUnlocks(user.tactics_unlocks_json);
  const err = validateRuleList(rules || [], fallback || { type: "slot1" }, unlocks);
  if (err) return res.status(400).json({ error: err });
  // A switch rule must name one of THIS account's other characters.
  for (const ref of [...(rules || []).map((r) => r.action), fallback]) {
    if (!ref || ref.type !== "switch") continue;
    const target = get("SELECT id FROM characters WHERE id = ? AND user_id = ?", [ref.targetCharacterId, req.userId]);
    if (!target || target.id === character.id) return res.status(400).json({ error: "Switch must target another one of your characters" });
  }

  const tactics = { rules: rules || [], fallback: fallback || { type: "slot1" } };
  run("UPDATE characters SET tactics_json = ? WHERE id = ?", [JSON.stringify(tactics), req.params.id]);
  saveTacticsToActiveTeam(req.userId, character.id, JSON.stringify(tactics)); // the Tactics screen edits the active team's rules directly
  res.json({ tactics });
});

// ---- Battle (server-authoritative -- the client never supplies a result, only asks for one) ----
app.post("/battle/vs-ai", requireAuth, (req, res) => {
  settleAccount(req.userId);
  const pendingStreak = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  if (pendingStreak) return res.status(409).json({ error: "You have a pending streak decision -- resolve it before starting a new battle" });
  const requester = get("SELECT username FROM users WHERE id = ?", [req.userId]);
  const roster = all("SELECT * FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [req.userId]);
  if (!roster.length) return res.status(400).json({ error: "You have no active roster to battle with" });
  // Legacy one-off spar, not a real content type players choose from -- refused rather than
  // queued while on cooldown, same as manual battles (nobody's there to play out an unattended one).
  const cooldownUser = get("SELECT cooldown_ends_at FROM users WHERE id = ?", [req.userId]);
  if (!isReady(cooldownUser)) return res.status(409).json({ error: "Still on cooldown -- wait for the ring to finish", cooldownEndsAt: cooldownUser.cooldown_ends_at });
  startCooldown(req.userId, Date.now());

  const teamL = roster.map((c) => toPlayerFighterSetup(c));
  // MVP opponent: a fixed, legal team matching the player's own roster size. Real ladder/Gym
  // opponent generation is a separate, already-designed piece (procedural N-core rosters) not
  // wired in here yet -- this endpoint's job is to prove the server-authoritative battle path
  // works end to end, not to finalize opponent content.
  const oppPool = [
    { cls: "Magic", aff: "Fire", boots: "Power", slot3: null, slot4: null, special: null },
    { cls: "Melee", aff: "Smash", boots: "Fast", slot3: null, slot4: null, special: null },
    { cls: "Ranged", aff: "Bow", boots: "Power", slot3: null, slot4: null, special: null },
    { cls: "Wark", aff: "Wark", boots: "Tank", slot3: null, slot4: null, special: null },
    { cls: "Magic", aff: "Water", boots: "Power", slot3: null, slot4: null, special: null },
  ];
  const teamR = oppPool.slice(0, teamL.length);

  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(req.userId, "ai_preset", "mvp_fixed_opponent", requester.username, "Fixed Opponent", result);
  if (result.winner === "L") run("UPDATE users SET coin = coin + 10 WHERE id = ?", [req.userId]);

  const user = get("SELECT coin FROM users WHERE id = ?", [req.userId]);
  res.json({ battleId, winner: result.winner, turns: result.turns, log: result.log, record, coin: user.coin });
});

// ---- Tier 1 (levels 1-9): the hand-authored early-game track, not procedural generation ----
// See EARLY_GAME_TRACK_DESIGN_v2.md and game/earlyGameTrack.js -- a brand-new player's first tier
// is a fixed, per-starter curriculum (same opponent every attempt at a given level, two free
// teammates granted along the way), keyed off the player's own starting affinity. Tier 2+ is also
// fixed per (tier, level) now (see generateCampaignLevelTeam in rosterGenerator.js), just tier-wide
// instead of per-starter, and procedurally generated rather than hand-authored.

// Locks in the early-track "starter" the first time it's needed: whichever character currently
// sits in slot 0. This has to be captured once and persisted, not re-derived from slot 0 on every
// call -- the player is free to swap their active character between attempts (e.g. to field a
// granted teammate for a specific fight), and the level->opponent schedule must stay keyed to the
// original starter regardless of who's actually active later.
function ensureEarlyTrackStarter(userId) {
  const user = get("SELECT early_track_starter_aff FROM users WHERE id = ?", [userId]);
  if (user.early_track_starter_aff) return user.early_track_starter_aff;
  const active = get("SELECT aff FROM characters WHERE user_id = ? AND slot_position = 0", [userId]);
  run("UPDATE users SET early_track_starter_aff = ? WHERE id = ?", [active.aff, userId]);
  return active.aff;
}

// Grants every teammate the schedule says should already exist by `level` (usually zero or one
// per call, but catches up if levels were somehow skipped). Idempotent via the persisted counter
// (not "does a character with this affinity already exist" -- a player could independently create
// one with the same affinity through the normal Create Character flow, which must not be mistaken
// for having already received the free grant). Granted unslotted, same as any new character --
// the player activates it via the existing /characters/:id/activate flow when they want to field it.
// Returns the affinities newly granted this call (usually zero or one, empty most of the time).
function grantDueEarlyTrackTeammates(userId, starterAff, level) {
  const due = EARLY_TRACK[starterAff].slice(0, level).filter((e) => e.teammateGrant);
  const user = get("SELECT early_track_teammates_granted FROM users WHERE id = ?", [userId]);
  const already = user.early_track_teammates_granted || 0;
  const newlyGranted = [];
  for (let i = already; i < due.length; i++) {
    const aff = due[i].teammateGrant;
    run("INSERT INTO characters (user_id, cls, aff, boots) VALUES (?, ?, ?, ?)", [userId, classOfAffinity(aff), aff, "Power"]);
    newlyGranted.push(aff);
  }
  if (due.length > already) run("UPDATE users SET early_track_teammates_granted = ? WHERE id = ?", [due.length, userId]);
  return newlyGranted;
}

// Builds the Tier 1 fight for `level`: the player's active (slot 0) character against that
// level's scripted opponent, both restricted to basics-only with no boots at all -- boots don't
// exist yet at this stage of the campaign (see the design doc's environmental rule). Also grants
// any teammate now due. Returns null if the player has no active character (caller already
// checked roster size, so this shouldn't happen, but it's the honest signal if it somehow does).
function buildEarlyTrackAttempt(userId, level) {
  const starterAff = ensureEarlyTrackStarter(userId);
  const teammatesGranted = grantDueEarlyTrackTeammates(userId, starterAff, level);
  const active = get("SELECT * FROM characters WHERE user_id = ? AND slot_position = 0", [userId]);
  if (!active) return null;
  const entry = earlyTrackEntryFor(starterAff, level);
  const teamL = [toPlayerFighterSetup(active, { basicsOnly: true })];
  const teamR = [{ cls: classOfAffinity(entry.opponent), aff: entry.opponent, boots: null, slot3: null, slot4: null, special: null, basicsOnly: true, level }];
  return { teamL, teamR, opponentAff: entry.opponent, teammatesGranted };
}

// Builds the Tier 1 Level 10 boss fight: the player's active (slot 0) character against that
// starter's cross-class chart counter (see TIER1_BOSS in earlyGameTrack.js), same basics-only,
// no-boots rules as levels 1-9 -- any already-unlocked character (starter or teammate) can be
// fielded, same as any other level. By level 10 every teammate the track grants has already been
// granted (they're all scheduled at or before level 9), so there's nothing left to grant here.
function buildTier1BossAttempt(userId) {
  const starterAff = ensureEarlyTrackStarter(userId);
  const active = get("SELECT * FROM characters WHERE user_id = ? AND slot_position = 0", [userId]);
  if (!active) return null;
  const bossAff = earlyTrackBossOpponentFor(starterAff);
  const teamL = [toPlayerFighterSetup(active, { basicsOnly: true })];
  const teamR = [{ cls: classOfAffinity(bossAff), aff: bossAff, boots: null, slot3: null, slot4: null, special: null, basicsOnly: true, level: 10 }];
  return { teamL, teamR, opponentAff: bossAff };
}

// ---- Main campaign progression: tier = team size (1v1 through 5v5), 10 levels per tier ----
// Levels 1-9 are procedurally generated fresh each attempt for Tier 2+ (no seed persistence -- a
// loss just means "try again," not "face the exact same roster again"); Tier 1 uses the fixed
// early-game track above instead. Level 10 is the hand-authored tier boss -- for Tier 1 that's
// the fixed cross-class-counter fight above; for Tier 2+ there's no "starter" concept to hang a
// boss identity off of, so it stays an explicit, honest "not built yet" response rather than
// quietly running a procedural fight and pretending it's the boss.
// Legality check shared between a live /campaign/attempt click and settleAccount auto-firing a
// queued one -- returns an {status, error} pair when illegal, or null when clear to fight.
function campaignAttemptIllegality(userId, user) {
  const roster = all("SELECT * FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [userId]);
  if (roster.length < MIN_TEAM_SIZE) return { status: 400, error: "You have no active fighters -- put at least one character on your team" };
  return null;
}

// Called after any campaign WIN (auto-resolved or manual) with the pre-fight `user` row: if that
// fight was a tier boss (level 10), stamps the account's first clear of that tier for /admin.
// INSERT OR IGNORE -- only the first clear counts; re-beating the Tier 10 boss changes nothing.
// A campaign win that moved the player up a tier (or into the Ascension, tier 11): counted per tier,
// with the hours since signup summed alongside so the report can show the average time to get there.
function noteTierReached(user, newTier) {
  if (newTier <= user.tier) return;
  diag.count(`reach.tier${newTier}`);
  const hours = (Date.now() - Date.parse(String(user.created_at).replace(" ", "T") + "Z")) / 3600_000;
  if (Number.isFinite(hours)) diag.count(`reach.tier${newTier}.hours`, hours);
}
function recordBossClear(userId, user) {
  if (!isCampaignBoss(user.tier, user.level)) return;
  run("INSERT OR IGNORE INTO boss_clears (user_id, tier) VALUES (?, ?)", [userId, user.tier]);
}

// Runs the actual campaign fight and its rewards/progression -- shared by the live endpoint below
// and settleAccount firing a queued attempt while the player was away. Always starts a fresh
// cooldown at `atMs` (see startCooldown), win or lose -- every fight costs the same wait, there's
// no resource to spend faster or slower than that.
// A campaign win: pay out, move to the next tier/level, count the win -- and stamp when this new
// position was reached (the leaderboard tiebreaker), but only if it IS a new position. SQLite
// evaluates every SET expression against the OLD row.
const CAMPAIGN_WIN_SQL = `UPDATE users SET coin = coin + ?, tier = ?, level = ?, campaign_levels_beaten = campaign_levels_beaten + 1,
  progress_reached_at = CASE WHEN tier != ? OR level != ? THEN ? ELSE progress_reached_at END WHERE id = ?`;
// NPC difficulty dial, per content kind: the chance each turn that an NPC fighter picks a random move instead of its
// best option (battleEngine.js chooseAction; never a random switch). 0 = the AI at full strength (today's behaviour
// everywhere). tools/ai_report.md: against a sensible player rule list, 0.25 lands at about even on identical teams,
// 0.5 well below. Recorded in each battle's actionLog like any NPC choice, so replays need no rules-version change.
const AI_MOVE_NOISE = { campaign: 0, boss: 0, ascension: 0, ladder: 0, coin: 0 };
function npcTeam(team, kind) {
  const noise = AI_MOVE_NOISE[kind] || 0;
  return noise > 0 ? team.map((f) => ({ ...f, aiMoveNoise: noise })) : team;
}
function campaignNpcKind(user) {
  if (user.tier >= ASCENSION_TIER) return "ascension";
  return isCampaignBoss(user.tier, user.level) || (user.tier === 1 && user.level === 10) ? "boss" : "campaign";
}
function runCampaignBattle(userId, user, atMs) {
  const roster = all("SELECT * FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [userId]);
  let teamL, teamR, opponentAff = null, teammatesGranted = [];
  if (user.tier === 1 && user.level === 10) {
    ({ teamL, teamR, opponentAff } = buildTier1BossAttempt(userId));
  } else if (user.tier === 1) {
    ({ teamL, teamR, opponentAff, teammatesGranted } = buildEarlyTrackAttempt(userId, user.level));
  } else {
    teamL = roster.slice(0, teamSizeForTier(user.tier)).map((c) => toPlayerFighterSetup(c));
    // Level 10 is the boss (overwritten unconditionally below) -- generateCampaignLevelTeam only
    // covers 1-9, so skip it here rather than calling it with a level it explicitly rejects.
    teamR = isCampaignBoss(user.tier, user.level) ? [] : generateCampaignLevelTeam(user.tier, user.level, teamSizeForTier(user.tier)).map((t) => ({ ...t, level: campaignEnemyLevel(user.tier, user.level) }));
  }
  if (user.tier >= 2 && isCampaignBoss(user.tier, user.level)) teamR = bossTeamFor(user.tier); // the tier boss (game/bosses.js) replaces the procedural team
  teamR = npcTeam(teamR, campaignNpcKind(user));
  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(userId, "campaign", `tier${user.tier}_level${user.level}`, user.username, campaignOpponentName(user.tier, user.level), result);

  let newTier = user.tier, newLevel = user.level, coinAwarded = 0;
  if (result.winner === "L") {
    coinAwarded = user.tier * 10; // placeholder reward curve, easy to retune later
    // 9 -> the level-10 boss becomes attackable; a boss win -> the next tier (see game/tiers.js).
    ({ tier: newTier, level: newLevel } = advanceCampaign(user.tier, user.level));
    // campaign_levels_beaten is a lifetime counter (every campaign win, early-track or
    // procedural, boss included) -- it's what caps how high a character's own level can be
    // raised to, see /characters/:id/levelup below.
    run(CAMPAIGN_WIN_SQL, [coinAwarded, newTier, newLevel, newTier, newLevel, new Date(atMs).toISOString(), userId]);
    recordBossClear(userId, user);
    noteTierReached(user, newTier);
  }
  startCooldown(userId, atMs);
  return { battleId, winner: result.winner, turns: result.turns, log: result.log, record, coinAwarded, tier: newTier, level: newLevel, opponentAff, teammatesGranted };
}

// The Campaign screen's preview of the NEXT fight: which tier/level you're on and exactly who you'll
// face, built the same way runCampaignBattle builds the real fight -- but with no side effects (the
// Tier 1 builders grant teammates and lock in the starter, so the Tier 1 schedule is read directly).
// Each enemy shows only what's public about it -- affinity, class, level and what that affinity is weak
// to. Boots and chosen moves are deliberately NOT sent: finding those out is part of the fight.
app.get("/campaign/preview", requireAuth, (req, res) => {
  const user = get("SELECT tier, level, early_track_starter_aff, early_track_teammates_granted FROM users WHERE id = ?", [req.userId]);
  const teamSize = teamSizeForTier(user.tier);
  let enemies = [], teammateGrant = null;
  if (user.tier === 1) {
    const active = get("SELECT aff FROM characters WHERE user_id = ? AND slot_position = 0", [req.userId]);
    const starterAff = user.early_track_starter_aff || (active && active.aff);
    if (starterAff && EARLY_TRACK[starterAff]) {
      const opp = user.level === 10 ? earlyTrackBossOpponentFor(starterAff) : earlyTrackEntryFor(starterAff, user.level).opponent;
      enemies = [{ cls: classOfAffinity(opp), aff: opp, boots: null, level: user.level }];
      if (user.level < 10) {
        const due = EARLY_TRACK[starterAff].slice(0, user.level).filter((e) => e.teammateGrant);
        const entry = earlyTrackEntryFor(starterAff, user.level);
        if (entry.teammateGrant && due.length > (user.early_track_teammates_granted || 0)) teammateGrant = entry.teammateGrant;
      }
    }
  } else if (isCampaignBoss(user.tier, user.level)) {
    enemies = bossTeamFor(user.tier);
  } else {
    enemies = generateCampaignLevelTeam(user.tier, user.level, teamSize).map((t) => ({ ...t, level: campaignEnemyLevel(user.tier, user.level) }));
  }
  res.json({
    tier: user.tier, level: user.level, teamSize, isBoss: isCampaignBoss(user.tier, user.level), teammateGrant,
    // The player's most recent fight at THIS level (normally a loss -- a win moves them on), so the
    // Campaign screen can offer its replay however much else they've fought since.
    lastAttempt: get("SELECT id AS battleId, winner, created_at AS at FROM battles WHERE user_id = ? AND opponent_kind = 'campaign' AND opponent_ref = ? ORDER BY id DESC LIMIT 1", [req.userId, `tier${user.tier}_level${user.level}`]) || null,
    enemies: enemies.map((e) => ({
      aff: e.aff, cls: e.cls, level: e.level || 1,
      weakTo: Object.keys(AAffinityBeats).filter((a) => AAffinityBeats[a].includes(e.aff)),
    })),
  });
});

app.post("/campaign/attempt", requireAuth, (req, res) => {
  settleAccount(req.userId);
  const pendingStreak = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  // Picking a different action while a Bank/Push decision is pending just banks it (free, keeps every
  // token already earned) instead of refusing -- in the idle-repeat model the player shouldn't have to
  // hunt down the streak panel to change what they're doing.
  if (pendingStreak) applyStreakDecision(req.userId, get("SELECT * FROM users WHERE id = ?", [req.userId]), pendingStreak, "bank", Date.now());

  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  const illegal = campaignAttemptIllegality(req.userId, user);
  if (illegal) return res.status(illegal.status).json({ error: illegal.error });

  // Every battle-starting action shares the same cooldown, campaign included (see
  // ladder-streak-system-spec.md) -- without this, switching to campaign was a free way to dodge
  // the pacing this system exists to enforce. If the ring's still running, this queues the attempt
  // instead of refusing it outright -- it'll fire on its own the moment the ring finishes.
  const gate = readyOrQueue(req.userId, user, "campaign", null);
  if (!gate.ready) return res.json({ queued: true, kind: "campaign", cooldownEndsAt: gate.cooldownEndsAt, serverNow: gate.serverNow });

  res.json(runCampaignBattle(req.userId, user, Date.now()));
});

// ---- Farming ladders: class-locked opponent, player's own roster (any composition) attacks it.
// The old single-fight "/ladder/:cls/attempt" endpoint (flat `tier` tokens per win, no tick cost)
// has been fully superseded by the streak/tick system below and removed outright -- it was dead
// code the moment the frontend switched over (nothing else called it), and leaving an ungated
// battle-starting endpoint sitting around would just be a loophole around the tick economy the
// whole point of this section is to enforce. See ladder-streak-system-spec.md. ----
const LADDER_TOKEN_COLUMN = { Magic: "magic_tokens", Melee: "melee_tokens", Ranged: "ranged_tokens" };
// On boot, refund every manual coin run whose fight the restart killed (manual fights live only
// in memory, see schema.sql's manual_coin_escrow), and tell the player why via the notice box.
for (const u of all("SELECT id, manual_coin_escrow FROM users WHERE manual_coin_escrow IS NOT NULL")) {
  const { token, amount } = JSON.parse(u.manual_coin_escrow);
  const col = LADDER_TOKEN_COLUMN[token];
  if (col && Number.isInteger(amount) && amount > 0) {
    run(`UPDATE users SET ${col} = ${col} + ?, repeat_notice = ? WHERE id = ?`, [amount, JSON.stringify({ reason: "coin_refund", token, amount }), u.id]);
  }
  run("UPDATE users SET manual_coin_escrow = NULL WHERE id = ?", [u.id]);
}

// ---- Battle pacing: a single cooldown ring, no stockpiled resource (see
// ladder-streak-system-spec.md and schema.sql's comment on users.cooldown_ends_at). Every battle-
// starting action starts a fixed TICK_INTERVAL_MS wait before another can happen -- exactly once,
// never faster, no matter how long the account sat idle first. While the ring is running, a
// player can set ONE queued action to auto-fire the instant it ends; if nothing's queued, the
// ring just clears and the next live click starts a fresh one. ----

// Ready to act right now? False means a ring is currently running.
function isReady(user) {
  return !user.cooldown_ends_at || Date.parse(user.cooldown_ends_at) <= Date.now();
}
// Every battle-starting action calls this, win or lose, live or auto-fired -- it's what makes the
// wait uniform and unconditional. Also clears any queued action: whatever was queued just fired
// (one-shot, not a repeating policy) or is being superseded by a live action bypassing it.
//
// A REPEAT action (queued_action_json carrying `repeat: true` -- set whenever the player picks
// Campaign or a ladder, or saves a queue via POST /repeat/queue, the idle-game "keep doing this
// until I say stop" model) survives this: it stays queued so the very next ring end fires it
// again, until /repeat/stop clears it (or every step in it goes illegal, see fireQueuedFreshAction).
function startCooldown(userId, atMs) {
  const row = get("SELECT queued_action_json FROM users WHERE id = ?", [userId]);
  const queued = row && row.queued_action_json ? JSON.parse(row.queued_action_json) : null;
  run("UPDATE users SET cooldown_ends_at = ?, queued_action_json = ? WHERE id = ?", [new Date(atMs + TICK_INTERVAL_MS).toISOString(), queued && queued.repeat ? row.queued_action_json : null, userId]);
}
// Thrown by live-only actions (manual battles, the legacy vs-ai spar) that can't be queued --
// nobody's there to play out an unattended manual battle, so the ring just refuses instead of
// offering to queue one.
class CooldownActiveError extends Error {
  constructor(cooldownEndsAt) {
    super("Still on cooldown -- wait for the ring to finish");
    this.status = 409;
    this.cooldownEndsAt = cooldownEndsAt;
  }
}
// Used by fresh-attempt endpoints (campaign, ladder streak start) that CAN be queued: if the
// account is ready, the caller should just fight now; otherwise this records the request as the
// one queued action and the caller should tell the player it's queued, not fight anything yet.
// A live click always becomes a plain one-step repeat (no loss-based stop) -- exactly today's
// "keep doing this" behavior. Building an actual multi-step queue goes through POST /repeat/queue.
function readyOrQueue(userId, user, kind, cls) {
  // Either way this click becomes the account's repeat queue (replacing any previous STEPS, but
  // keeping whatever fallback was already configured -- that's an account-level safety net, not
  // part of any one queue, so a plain live click shouldn't silently drop it).
  const existingFallback = user.queued_action_json ? (normalizeQueue(JSON.parse(user.queued_action_json)) || {}).fallback : null;
  run("UPDATE users SET queued_action_json = ?, repeat_notice = NULL WHERE id = ?", [JSON.stringify(normalizeQueue({ steps: [{ kind, cls: cls || null }], fallback: existingFallback })), userId]);
  if (isReady(user)) return { ready: true };
  return { ready: false, cooldownEndsAt: user.cooldown_ends_at, serverNow: new Date().toISOString() };
}

// ---- The idle repeat queue: an ORDERED list of steps ("Campaign, then farm the Ranged ladder"),
// each firing every tick until the whole queue is stopped or every step in it goes illegal. A
// campaign step can optionally stop itself after N losses IN A ROW and hand off to the next step
// -- off by default (stopAfterLosses 0/absent), matching how repeat has always worked: it keeps
// throwing the same fight at the wall forever unless the player says otherwise. Ladder/coin steps
// have no loss-based handoff (a bad matchup there just costs tokens, not the whole run); they
// already stop themselves via the ordinary illegal-to-fire path below (out of tokens, no roster).
const MAX_QUEUE_STEPS = 64;
const QUEUE_STEP_KINDS = ["campaign", "ladder", "coin"];
// Coerces whatever's stored (including a pre-queue single {kind,cls,repeat} row from before this
// existed, and anything a client might send) into { steps, current, lossStreak, repeat }. Never
// throws -- a step this can't make sense of is dropped, and an empty result falls back to nothing
// queued at all, so a corrupt/outdated row can't wedge an account's repeat forever.
function normalizeStep(s, isQueueStep) {
  if (!s || !QUEUE_STEP_KINDS.includes(s.kind)) return null;
  const cls = s.kind === "campaign" ? null : (typeof s.cls === "string" ? s.cls : null);
  if (s.kind !== "campaign" && !cls) return null; // a ladder/coin step needs a class/role
  return {
    kind: s.kind, cls,
    // A team to switch to before this step fires, or null to just use whatever's already active
    // (today's only behavior, still the default). Any queue step can carry this, the fallback
    // included -- see activateTeamForStep.
    teamId: Number.isInteger(s.teamId) && s.teamId > 0 ? s.teamId : null,
    // A ladder/coin step can fight at a tier of its own (any tier up to the account's current one); null = the
    // account's ladder tier setting, as before. Clamped again when it fires (ladderTierFor, via stepUser), so a step
    // whose tier ends up above the account's current one (an admin lowering someone's progress) fights at the current tier.
    tier: s.kind !== "campaign" && Number.isInteger(s.tier) && s.tier >= 1 ? s.tier : null,
    // Only a real queue STEP (never the fallback -- it's a last resort, not another link to chain
    // off) can carry these; a non-integer or non-positive value means "off" (repeat forever /
    // never loss-stop, today's only behavior).
    stopAfterLosses: isQueueStep && s.kind === "campaign" && Number.isInteger(s.stopAfterLosses) && s.stopAfterLosses > 0 ? s.stopAfterLosses : 0,
    // Run this step exactly N times (win or lose), then hand off to the next step regardless --
    // independent of stopAfterLosses, which only campaign steps get and only counts losses.
    repeatCount: isQueueStep && Number.isInteger(s.repeatCount) && s.repeatCount > 0 ? s.repeatCount : 0,
  };
}
function normalizeQueue(raw) {
  if (!raw || typeof raw !== "object") return null;
  const steps = (Array.isArray(raw.steps) ? raw.steps : [raw]) // old shape: the row itself WAS the one step
    .map((s) => normalizeStep(s, true))
    .filter(Boolean)
    .slice(0, MAX_QUEUE_STEPS);
  const fallback0 = normalizeStep(raw.fallback, false);
  // A queue whose last step has finished keeps running its fallback (if it has one): an unattended account keeps doing
  // something instead of going idle. With no steps and no fallback there is nothing left to do.
  if (!steps.length) return fallback0 ? { steps: [], current: 0, lossStreak: 0, runCount: 0, fallback: fallback0, repeat: true } : null;
  // The queue is worked from the TOP: the first step is the active one, and a finished step is removed (see
  // fireCurrentQueueStep). A queue saved before that (with `current` pointing further down) is rotated once so its
  // active step is on top; lossStreak/runCount always describe the top step.
  const at = Number.isInteger(raw.current) && raw.current >= 0 && raw.current < steps.length ? raw.current : 0;
  if (at > 0) steps.push(...steps.splice(0, at));
  const current = 0;
  const lossStreak = Number.isInteger(raw.lossStreak) && raw.lossStreak >= 0 ? raw.lossStreak : 0;
  const runCount = Number.isInteger(raw.runCount) && raw.runCount >= 0 ? raw.runCount : 0;
  // The fallback: fires in place of the current step, any tick the WHOLE queue has nothing legal
  // to fire (e.g. every ladder is out of tokens) -- insurance against an unattended account just
  // sitting idle because something it depended on ran out, or a step's own precondition was never
  // going to hold. It does NOT advance current/lossStreak when it fires -- the real queue picks
  // back up on its own, from wherever it was stuck, the moment it's legal again.
  const fallback = fallback0;
  return { steps, current, lossStreak, runCount, fallback, repeat: true };
}
// A step's teamId switches the active team before it fires or is checked for legality -- so
// legality (does the currently active team have the right roster?) is evaluated against the team
// the step actually wants, not whatever happened to be active from the last step tried. A no-op
// if the step has no teamId, the named team no longer exists (deleted since the step was saved --
// fails soft, just uses whatever's active), or it's already the active one.
function activateTeamForStep(userId, step) {
  if (!step.teamId) return;
  const team = get("SELECT id, active FROM teams WHERE id = ? AND user_id = ?", [step.teamId, userId]);
  if (!team || team.active) return;
  const target = get("SELECT * FROM teams WHERE id = ? AND user_id = ?", [step.teamId, userId]);
  if (target) activateTeamRow(userId, target);
}
// Whether a single step ({kind, cls}) can fire right now -- shared by firstLegalQueueStep (the
// real queue) and fireCurrentQueueStep (checking the fallback the same way).
// The account as a ladder/coin step sees it: a step with its own tier fights there instead of at the account's
// ladder tier setting. ladderTierFor/coinTierFor already clamp it to what the account can reach.
function stepUser(user, step) {
  return step.tier ? { ...user, ladder_tier: step.tier } : user;
}
function stepIsLegal(userId, user, step) {
  user = stepUser(user, step);
  if (step.kind === "campaign") return !campaignAttemptIllegality(userId, user);
  if (step.kind === "ladder") return !!(ladderRosterTeam(userId, ladderTierFor(user)) && LADDER_TOKEN_COLUMN[step.cls]);
  return !coinRunIllegality(userId, user, step.cls);
}
// Actually fires one step/the fallback and returns its battle result.
function fireStep(userId, user, step, atMs) {
  user = stepUser(user, step);
  if (step.kind === "campaign") return runCampaignBattle(userId, user, atMs);
  if (step.kind === "ladder") return runFreshLadderStreak(userId, user, step.cls, ladderRosterTeam(userId, ladderTierFor(user)), atMs);
  return runCoinLadder(userId, user, step.cls, ladderRosterTeam(userId, coinTierFor(user)), atMs);
}
// The first step (starting at `queued.current`, wrapping once through the whole queue) that's
// legal to fire right now, or null if none are -- e.g. every ladder step is out of tokens. Switches
// to each candidate step's own team (if it names one) before checking it, so legality reflects the
// team that step actually wants, not whichever one an earlier candidate left active.
function firstLegalQueueStep(userId, user, queued) {
  const n = queued.steps.length;
  for (let i = 0; i < n; i++) {
    const index = i; // always from the top: the first step is the active one
    const step = queued.steps[index];
    activateTeamForStep(userId, step);
    if (stepIsLegal(userId, user, step)) return { index, step };
  }
  return null;
}
// A repeat_notice for a step that can't fire at all -- reused whether the whole queue is stopping
// (nothing in it is legal) or this is just what the front-end would see attempting it live.
function queueStepIllegalNotice(userId, user, step) {
  user = stepUser(user, step);
  if (step.kind === "coin") {
    const illegal = coinRunIllegality(userId, user, step.cls);
    if (illegal) return { reason: illegal.reason, role: step.cls, token: illegal.token || null, need: illegal.need || null, have: illegal.have ?? null };
  }
  return { reason: "illegal" };
}
// Fires the current (or, if that one's illegal, the next legal) step of `queued` and works out
// what the following tick should try -- shared by the offline/tick path (fireQueuedFreshAction)
// and POST /repeat/queue firing its first step immediately when the account is ready right now.
// Returns the battle result, or null if the whole queue had nothing legal to fire (and stopped
// itself, with a notice, exactly like a single illegal repeat always has).
function fireCurrentQueueStep(userId, user, queued, atMs) {
  const found = firstLegalQueueStep(userId, user, queued);
  if (!found) {
    // Nothing in the real queue can fire -- the fallback, if one's set, stands in for it THIS tick only. The queue
    // itself doesn't move: the moment its top step is legal again the next tick resumes it. (fireStep's own
    // startCooldown call re-persists queued_action_json verbatim, so there's nothing more to write here.)
    if (queued.fallback) {
      activateTeamForStep(userId, queued.fallback);
      if (stepIsLegal(userId, user, queued.fallback)) return fireStep(userId, user, queued.fallback, atMs);
    }
    const notice = queued.steps.length ? queueStepIllegalNotice(userId, user, queued.steps[0]) : { reason: "illegal" };
    run("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL, repeat_notice = ? WHERE id = ?", [JSON.stringify(notice), userId]);
    return null;
  }
  const { index, step } = found;
  const result = fireStep(userId, user, step, atMs);
  const save = (steps, lossStreak, runCount) => run(
    "UPDATE users SET queued_action_json = ? WHERE id = ?",
    [JSON.stringify({ steps, current: 0, lossStreak, runCount, fallback: queued.fallback, repeat: true }), userId]
  );

  // The TOP step is the active one. A step further down only fires as a stand-in while the top one can't (e.g. a coin
  // ladder out of tokens), like the fallback: it doesn't count toward anything, and the top step resumes as soon as
  // it can.
  if (index !== 0) { save(queued.steps, queued.lossStreak, queued.runCount); return result; }

  // A campaign step with a loss threshold is finished once it's lost that many in a row; a repeatCount (any step kind)
  // once it's run that many times, win or lose. A finished step is removed, so the next one becomes the top.
  let lossStreak = queued.lossStreak;
  const runCount = queued.runCount + 1;
  let finished = false;
  if (step.kind === "campaign" && step.stopAfterLosses > 0) {
    lossStreak = result.winner === "L" ? 0 : lossStreak + 1;
    if (lossStreak >= step.stopAfterLosses) finished = true;
  } else {
    lossStreak = 0;
  }
  if (step.repeatCount > 0 && runCount >= step.repeatCount) finished = true;
  if (!finished) { save(queued.steps, lossStreak, runCount); return result; }

  const rest = queued.steps.slice(1);
  if (!rest.length && !queued.fallback) {
    // The last step just finished and there's no fallback: the queue is done. (This fight's cooldown still runs.)
    run("UPDATE users SET queued_action_json = NULL, repeat_notice = ? WHERE id = ?", [JSON.stringify({ reason: "queue_done" }), userId]);
    return result;
  }
  save(rest, 0, 0);
  return result;
}
// The one thing shown near the header ring (see index.html) regardless of WHICH kind of cooldown
// is running -- a pending streak decision's own deadline takes priority over a plain queued fresh
// action, since only one can be true at a time (starting a fresh action is refused while a streak
// decision is pending, see the endpoints below).
//
// `serverNow` rides along with every end time: the client converts endsAt into time REMAINING on
// the server's own clock, so a player whose PC clock is off doesn't see a wrong ring -- or, when
// fast, poll every second believing the ring already ended.
function describeCooldown(userId, user) {
  const serverNow = new Date().toISOString();
  const streakRow = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [userId]);
  // normalizeQueue also reads a pre-queue single-action row (from before this existed) as a
  // one-step queue, so an account whose repeat was set before a deploy just keeps working.
  const repeat = user.queued_action_json ? normalizeQueue(JSON.parse(user.queued_action_json)) : null;
  const notice = user.repeat_notice ? JSON.parse(user.repeat_notice) : null;
  if (streakRow) return { endsAt: streakRow.decision_deadline, serverNow, queued: streakRow.pending_intent === "push" ? { kind: "push" } : null, repeat, notice };
  return { endsAt: user.cooldown_ends_at, serverNow, queued: null, repeat, notice };
}

// The tier the token ladders fight at: the player's chosen lower tier (users.ladder_tier), or their
// current tier when none is chosen. A stored value that's no longer below the current tier falls
// back to the current tier, so it can never point above it.
function ladderTierFor(user) {
  const t = user.ladder_tier;
  return Number.isInteger(t) && t >= 1 && t < user.tier ? t : user.tier;
}
// Coin ladders follow the same choice, but don't exist below COIN_LADDER_MIN_TIER -- picking Tier 1
// runs coin ladders at their lowest tier instead.
function coinTierFor(user) {
  return Math.max(ladderTierFor(user), COIN_LADDER_MIN_TIER);
}

function ladderRosterTeam(userId, tier) {
  const roster = all("SELECT * FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [userId]);
  if (roster.length < MIN_TEAM_SIZE) return null;
  // Tier 1 ladders are basics-only for BOTH sides -- see generateLadderTeam/generateStreakOpponent
  // in rosterGenerator.js for the opponent half of this same rule.
  const basicsOnly = tier === 1;
  return roster.slice(0, teamSizeForTier(tier)).map((c) => toPlayerFighterSetup(c, { basicsOnly }));
}

function describeStreak(row, user) {
  if (!row) return null;
  return {
    ladderClass: row.ladder_class,
    tier: row.tier,
    depth: row.depth,
    decisionDeadline: row.decision_deadline,
    pendingIntent: row.pending_intent || null,
    policyPreview: user ? decidePolicyAction(user, row.depth) : null,
  };
}

// Resolves one pending decision at wall-clock instant `atMs` -- Bank (free, just ends the streak;
// deliberately does NOT start a fresh cooldown -- the wait was already imposed by the win that
// created this decision, banking early doesn't buy back any of it) or Push (fights depth+1 with
// the carried-over team, and -- like every fight -- starts a fresh cooldown regardless of outcome).
// `atMs` is deliberately NOT always "now": a live call passes Date.now(), but settleAccount's
// offline catch-up passes the decision's own (possibly long-past) deadline, so a long chain of
// auto-resolved pushes advances in fixed TICK_INTERVAL_MS virtual steps instead of every step
// collapsing onto the same instant.
function applyStreakDecision(userId, user, streakRow, action, atMs) {
  if (action === "bank") {
    run("DELETE FROM ladder_streaks WHERE user_id = ?", [userId]);
    return { action: "bank" };
  }

  const carriedTeamL = JSON.parse(streakRow.team_state_json);
  const depth = streakRow.depth + 1;
  const teamR = instantiateSide(npcTeam(withLadderLevel(generateStreakOpponent(streakRow.ladder_class, teamSizeForTier(streakRow.tier), depth), streakRow.tier), "ladder"));
  const result = runBattleFromTeams(carriedTeamL, streakRow.active_l, teamR, 0);
  saveBattle(userId, `ladder_${streakRow.ladder_class.toLowerCase()}_streak`, `tier${streakRow.tier}_depth${depth}`, user.username, `${streakRow.ladder_class} Ladder Streak ${tierTag(streakRow.tier)} D${depth}`, result);
  run("DELETE FROM ladder_streaks WHERE user_id = ?", [userId]);
  startCooldown(userId, atMs);

  if (result.winner !== "L") return { action: "push", won: false };
  const tokensAwarded = streakReward(streakRow.tier, depth);
  // A ladder drops the token of the class it counters, not its own (see LADDER_DROPS).
  const dropColumn = LADDER_TOKEN_COLUMN[LADDER_DROPS[streakRow.ladder_class]];
  run(`UPDATE users SET ${dropColumn} = ${dropColumn} + ? WHERE id = ?`, [tokensAwarded, userId]);
  run(
    "INSERT INTO ladder_streaks (user_id, ladder_class, tier, depth, team_state_json, active_l, decision_deadline) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [userId, streakRow.ladder_class, streakRow.tier, depth, JSON.stringify(result.finalTeamL), result.finalActiveL, new Date(atMs + TICK_INTERVAL_MS).toISOString()]
  );
  return { action: "push", won: true, depth, tokensAwarded };
}

// Fires the current step of the queued repeat the instant the cooldown that was covering it ends
// -- called only from settleAccount. Re-validates legality at fire time (roster could have shrunk
// since it was queued); see fireCurrentQueueStep for how a step that's gone illegal, or a
// campaign step that's lost its threshold number of times in a row, is handled.
function fireQueuedFreshAction(userId, user, queuedRaw, atMs) {
  const queued = normalizeQueue(queuedRaw);
  if (!queued) { run("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL WHERE id = ?", [userId]); return; }
  fireCurrentQueueStep(userId, user, queued, atMs);
}

// Catches up an account's pacing state -- called at the top of every battle-starting endpoint (and
// /me), and by the offline catch-up worker below. Each call does at most `maxSteps` rings: a
// player's own request only ever does a small remainder (REQUEST_CATCHUP_STEPS), because every
// fight here runs on the single server thread -- one returning player catching up 1,560 fights in
// a request used to stall every other player for ~2.5 s. Big backlogs are worked off in the
// background instead (runOfflineCatchupWorker), in small slices during idle time.
//
// The offline limit (MAX_CATCHUP_MS, 26h, per the spec's "do not build catch-up beyond 26h"): a
// queued repeat stops, with a notice, instead of firing a ring that would land more than 26h after
// the player was last active. Enforced here, so it holds however the catch-up gets done.
//
// Checks the streak's own decision first (if one's pending, IT is the authoritative clock, not
// users.cooldown_ends_at -- see describeCooldown), then falls back to the plain cooldown/queue.
const REQUEST_CATCHUP_STEPS = 60;
// The page's polls (/me, /ladder/streak/status -- every second while a ring is overdue) do only a
// couple of rings each and leave the rest to the worker: at high tiers a fight costs ~85 ms of the
// single server thread, so a returning player's 45-ring backlog in one poll froze EVERY player's
// requests for ~4 s. Battle-starting endpoints keep the full REQUEST_CATCHUP_STEPS, so a click
// never skips rings the player is owed.
const POLL_CATCHUP_STEPS = 2;
function settleAccount(userId, maxSteps = REQUEST_CATCHUP_STEPS) {
  for (let step = 0; step < Math.min(maxSteps, MAX_CATCHUP_STEPS); step++) {
    const user = get("SELECT * FROM users WHERE id = ?", [userId]);
    if (!user) return; // deleted since the caller looked it up (the worker yields between players)
    const streakRow = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [userId]);
    const nowMs = Date.now();

    if (streakRow) {
      const deadlineMs = Date.parse(streakRow.decision_deadline);
      if (deadlineMs > nowMs) return; // ring still running
      const action = streakRow.pending_intent === "push" ? "push" : decidePolicyAction(user, streakRow.depth);
      const t = performance.now();
      applyStreakDecision(userId, user, streakRow, action, deadlineMs);
      diag.clocks.catchupMs += performance.now() - t;
      catchupRingsSimulated++;
      continue;
    }

    if (!user.cooldown_ends_at) return; // idle, nothing running
    const cooldownEndsMs = Date.parse(user.cooldown_ends_at);
    if (cooldownEndsMs > nowMs) return; // ring still running

    if (user.queued_action_json) {
      const lastActiveMs = user.last_active_at ? Date.parse(user.last_active_at) : null;
      if (lastActiveMs !== null && cooldownEndsMs - lastActiveMs > MAX_CATCHUP_MS) {
        run("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL, repeat_notice = ? WHERE id = ?", [JSON.stringify({ reason: "offline_limit" }), userId]);
        return;
      }
      const t = performance.now();
      fireQueuedFreshAction(userId, user, JSON.parse(user.queued_action_json), cooldownEndsMs);
      diag.clocks.catchupMs += performance.now() - t;
      catchupRingsSimulated++;
    } else {
      run("UPDATE users SET cooldown_ends_at = NULL WHERE id = ?", [userId]); // ring just clears
      return;
    }
  }
}

// ---- Offline catch-up worker: finds players with at least OFFLINE_BATCH_TICKS missed rings and
// works them off ONE FIGHT at a time, yielding between fights so HTTP requests always go first and
// only running while no request is in flight -- the "free time". A returning player then finds
// their fights already simulated and saved, with only a small remainder left for their own
// request. Purely an optimization: settleAccount enforces every rule itself, so if this never
// ran, requests would still catch up (just 60 rings at a time). ----
// Any player a ring or more behind -- so backlogs never pile up waiting for a request to settle them.
const OFFLINE_BATCH_TICKS = 1;
// One fight per slice: up to ~85 ms at Tier 10, the most the server is ever blocked between yields.
// (It was 10, measured at ~0.9 s of blocking per slice.)
const OFFLINE_SLICE_STEPS = 1;
let offlineWorkerRunning = false;
async function runOfflineCatchupWorker() {
  if (offlineWorkerRunning) return;
  offlineWorkerRunning = true;
  const yieldToRequests = () => new Promise((r) => setImmediate(r));
  const passStart = Date.now(), ringsAtStart = catchupRingsSimulated, catchupMsAtStart = diag.clocks.catchupMs;
  const players = new Set();
  try {
    // Round-robin: one small slice per overdue player per round, oldest backlog first, so one
    // player with a huge backlog can't starve everyone else's. Bounded per pass; the next pass
    // (15 s later) picks up wherever this one stopped.
    for (let round = 0; round < MAX_CATCHUP_STEPS / OFFLINE_SLICE_STEPS; round++) {
      const overdueBefore = new Date(Date.now() - OFFLINE_BATCH_TICKS * TICK_INTERVAL_MS).toISOString();
      const due = all("SELECT id FROM users WHERE queued_action_json IS NOT NULL AND cooldown_ends_at IS NOT NULL AND cooldown_ends_at <= ? ORDER BY cooldown_ends_at LIMIT 50", [overdueBefore]);
      if (!due.length) break;
      for (const { id } of due) {
        while (inFlightRequests > 0) await new Promise((r) => setTimeout(r, 25)); // requests first
        players.add(id);
        try { settleAccount(id, OFFLINE_SLICE_STEPS); } catch (e) { console.error("[offline catch-up]", e); recordError(e, { method: "TIMER", path: "offline catch-up", userId: id }); }
        await yieldToRequests();
      }
    }
  } finally {
    offlineWorkerRunning = false;
    const fights = catchupRingsSimulated - ringsAtStart;
    // fightMs: time actually fighting; wallMs also includes waiting for requests to finish first.
    if (fights) diag.event("catchup-pass", { fights, players: players.size, fightMs: Math.round(diag.clocks.catchupMs - catchupMsAtStart), wallMs: Date.now() - passStart });
  }
}
setInterval(() => { runOfflineCatchupWorker(); }, 15_000).unref();

// ---- The daily arena (arena.js): freezes teams at the UTC snapshot hour, then fights the day's
// fixtures a few at a time. No route or UI enters anyone yet, so with no arena_entries rows a tick
// is just one cheap query. ----
// A saved Team preset as battle setups: its fielded characters in roster order, each with the
// loadout and Tactics saved in that team (not the character's live ones), as Fair Fight fighters.
function arenaTeamSetup(userId, teamId) {
  const team = get("SELECT * FROM teams WHERE id = ? AND user_id = ?", [teamId, userId]);
  if (!team) return null;
  const members = parseMembers(get("SELECT members_json FROM teams WHERE id = ?", [teamId]).members_json)
    .filter((m) => m.slotPosition !== null && m.slotPosition !== undefined)
    .sort((a, b) => a.slotPosition - b.slotPosition);
  const setups = [];
  for (const m of members) {
    const c = get("SELECT * FROM characters WHERE id = ? AND user_id = ?", [m.characterId, userId]);
    if (c) setups.push(toPlayerFighterSetup({ ...c, ...(m.loadout || {}), tactics_json: m.tactics }, { fairFight: true }));
  }
  return setups;
}
const arena = createArena({ get, all, run, transaction, buildSetup: arenaTeamSetup });
automation = createAutomation({ run, get, all, transaction });
setInterval(() => { try { automation.flush(); } catch (e) { console.error("[automation]", e); } }, 60_000).unref();
setInterval(() => { try { automation.prune(); } catch (e) { console.error("[automation]", e); } }, 6 * 60 * 60_000).unref();
// Fights are run in small batches until this much time is spent (a fight is a fraction of a millisecond), so a big day
// clears in minutes without holding up requests.
const ARENA_TICK_BUDGET_MS = 40;
setInterval(() => {
  const t = performance.now();
  try { arena.tick(Date.now(), { budgetMs: ARENA_TICK_BUDGET_MS }); }
  catch (e) { console.error("[arena]", e); recordError(e, { method: "TIMER", path: "arena" }); }
  const ms = performance.now() - t;
  diag.clocks.arenaMs += ms;
  diag.count("arena.worker_ms", Math.round(ms));
}, 20_000).unref();


// ---- Coin ladders (see game/coinLadders.js and coin-economy-spec.md): a run spends tokens on ENTRY
// (win or lose), pays coin only on a WIN, and costs a tick like every other fight. ----
// Why a coin run can't start right now, or null if it can. Checked when the player clicks AND again
// when a queued/repeating run is about to fire (tokens may have run out in between).
function coinRunIllegality(userId, user, role) {
  const def = COIN_LADDERS[role];
  if (!def) return { status: 400, reason: "invalid", error: "Coin ladder must be Stall, Breaker, or Speedster" };
  if (user.tier < COIN_LADDER_MIN_TIER) return { status: 403, reason: "tier", error: `Coin ladders unlock at Tier ${COIN_LADDER_MIN_TIER}` };
  const rosterCount = get("SELECT COUNT(*) AS n FROM characters WHERE user_id = ? AND slot_position IS NOT NULL", [userId]).n;
  if (rosterCount < MIN_TEAM_SIZE) return { status: 400, reason: "roster", error: "You have no active fighters -- put at least one character on your team" };
  const need = tokenCost(coinTierFor(user));
  const have = user[LADDER_TOKEN_COLUMN[def.token]];
  if (have < need) return { status: 402, reason: "tokens", role, token: def.token, need, have, error: `A ${role} coin run costs ${need} ${def.token} tokens -- you have ${have}` };
  return null;
}
function spendCoinRunTokens(userId, user, role) {
  const col = LADDER_TOKEN_COLUMN[COIN_LADDERS[role].token];
  run(`UPDATE users SET ${col} = ${col} - ? WHERE id = ?`, [tokenCost(coinTierFor(user)), userId]);
}
// teamL must have been built for coinTierFor(user) (ladderRosterTeam) -- same as the token ladders.
function runCoinLadder(userId, user, role, teamL, atMs) {
  const tier = coinTierFor(user);
  spendCoinRunTokens(userId, user, role); // consumed on entry -- a loss still costs them
  const teamR = npcTeam(withLadderLevel(generateCoinLadderTeam(role, teamSizeForTier(tier)), tier), "coin");
  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(userId, `coin_${role.toLowerCase()}`, `tier${tier}`, user.username, `${role} Coin Ladder ${tierTag(tier)}`, result);
  let coinAwarded = 0;
  if (result.winner === "L") {
    coinAwarded = coinPayout(role, tier); // coin is paid only on a win
    run("UPDATE users SET coin = coin + ? WHERE id = ?", [coinAwarded, userId]);
  }
  startCooldown(userId, atMs);
  return { battleId, winner: result.winner, turns: result.turns, log: result.log, record, coinAwarded, tokensSpent: tokenCost(tier), spentTokenType: COIN_LADDERS[role].token };
}

// FROZEN (owner's call): Bank/Push and Ladder Policy are built but not properly implemented yet --
// hardcoded false for now so every ladder win just pays out and ends, same as it already did below
// BANK_PUSH_UNLOCK_LEVEL. Nothing else needed to change: /ladder/streak/policy and
// /ladder/streak/decide both already 403 once this is false, and the client hides the Ladder
// Policy panel and the bankPushUnlocked tutorial popup the same way. To re-enable properly later,
// revert this to `const row = get(...); return !!row && row.maxLevel >= BANK_PUSH_UNLOCK_LEVEL;`
function bankPushUnlocked(userId) {
  return false;
}

function runFreshLadderStreak(userId, user, cls, teamL, atMs) {
  const tier = ladderTierFor(user); // teamL must have been built for this same tier (ladderRosterTeam)
  const teamR = npcTeam(withLadderLevel(generateStreakOpponent(cls, teamSizeForTier(tier), 1), tier), "ladder");
  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(userId, `ladder_${cls.toLowerCase()}_streak`, `tier${tier}_depth1`, user.username, `${cls} Ladder ${tierTag(tier)}`, result);

  let tokensAwarded = 0, streak = null;
  if (result.winner === "L") {
    tokensAwarded = streakReward(tier, 1);
    const dropColumn = LADDER_TOKEN_COLUMN[LADDER_DROPS[cls]];
    run(`UPDATE users SET ${dropColumn} = ${dropColumn} + ? WHERE id = ?`, [tokensAwarded, userId]);
    // Locked until level 51: the win just pays out and ends -- no Bank/Push decision opens.
    if (bankPushUnlocked(userId)) {
      run(
        "INSERT INTO ladder_streaks (user_id, ladder_class, tier, depth, team_state_json, active_l, decision_deadline) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [userId, cls, tier, 1, JSON.stringify(result.finalTeamL), result.finalActiveL, new Date(atMs + TICK_INTERVAL_MS).toISOString()]
      );
      streak = describeStreak(get("SELECT * FROM ladder_streaks WHERE user_id = ?", [userId]), get("SELECT * FROM users WHERE id = ?", [userId]));
    }
  }
  startCooldown(userId, atMs); // every fight starts the wait, win or lose -- no faster or slower
  return { battleId, winner: result.winner, turns: result.turns, log: result.log, record, tokensAwarded, tokenType: tokensAwarded ? LADDER_DROPS[cls] : null, streak };
}

app.post("/ladder/streak/start", requireAuth, (req, res) => {
  settleAccount(req.userId);
  const { cls } = req.body || {};
  if (!LADDER_TOKEN_COLUMN[cls]) return res.status(400).json({ error: "Ladder class must be Magic, Melee, or Ranged" });

  const existing = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  // Picking a different action while a Bank/Push decision is pending just banks it (free, keeps every
  // token already earned) instead of refusing -- in the idle-repeat model the player shouldn't have to
  // hunt down the streak panel to change what they're doing.
  if (existing) applyStreakDecision(req.userId, get("SELECT * FROM users WHERE id = ?", [req.userId]), existing, "bank", Date.now());

  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  const teamL = ladderRosterTeam(req.userId, ladderTierFor(user));
  if (!teamL) return res.status(400).json({ error: "You have no active fighters -- put at least one character on your team" });

  const gate = readyOrQueue(req.userId, user, "ladder", cls);
  if (!gate.ready) return res.json({ queued: true, kind: "ladder", cls, cooldownEndsAt: gate.cooldownEndsAt, serverNow: gate.serverNow });

  res.json(runFreshLadderStreak(req.userId, user, cls, teamL, Date.now()));
});

// Picks which tier the token ladders fight at (see ladderTierFor): any tier from 1 up to your
// current one. Choosing your current tier stores NULL, so the ladder keeps following you up as you
// advance instead of staying pinned there.
app.post("/ladder/tier", requireAuth, (req, res) => {
  const { tier } = req.body || {};
  const user = get("SELECT tier FROM users WHERE id = ?", [req.userId]);
  if (!Number.isInteger(tier) || tier < 1 || tier > user.tier) return res.status(400).json({ error: `Ladder tier must be between 1 and ${user.tier}` });
  run("UPDATE users SET ladder_tier = ? WHERE id = ?", [tier === user.tier ? null : tier, req.userId]);
  res.json({ ladderTier: tier });
});

// Stops the idle-game repeat (see startCooldown) -- whatever's already running finishes, but
// nothing new starts on its own afterward.
app.post("/repeat/stop", requireAuth, (req, res) => {
  run("UPDATE users SET queued_action_json = NULL, repeat_notice = NULL WHERE id = ?", [req.userId]);
  res.json({ ok: true });
});

// Replaces the account's whole repeat with a fresh ordered queue -- "Campaign, then farm the
// Ranged ladder" and so on (see normalizeQueue/fireCurrentQueueStep above). Each step:
//   { kind: "campaign" }
//   { kind: "ladder", cls: "Magic"|"Melee"|"Ranged" }
//   { kind: "coin", cls: "Stall"|"Breaker"|"Speedster" }
// A campaign step may add stopAfterLosses (a positive integer): after that many losses IN A ROW
// on that step, the queue moves on to the next one instead of keep re-trying it. Off (0/absent) by
// default -- a campaign step with no threshold behaves exactly like today's plain repeat.
// Any step may add repeatCount (a positive integer, independent of stopAfterLosses): after that
// many RUNS of that step (win or lose), the queue moves on regardless. Off (0/absent) by default.
// Any step may add teamId (one of the caller's own team ids, from GET /teams): switches to that
// team right before the step fires, instead of using whatever's currently active. Left out, the
// step just uses whatever's active, same as every action outside the queue.
//
// Optional current/lossStreak/runCount carry an already-running queue's position across an edit
// (the page autosaves every change here, so this is what keeps re-saving a reordered/extended
// queue from restarting it at step 1); left out, a fresh queue just starts at step 1.
//
// Optional fallback ({ kind, cls } -- no stopAfterLosses, it's a last resort, not another link to
// chain off) fires in place of the queue any tick NOTHING in it is legal, without touching the
// queue's own position -- insurance against an unattended account sitting idle because a step's
// precondition broke (out of tokens, roster changed) rather than the player's queue design being
// wrong, which the queue itself resumes the moment it's legal again. Left out, clears any fallback
// that was set before.
app.post("/repeat/queue", requireAuth, (req, res) => {
  settleAccount(req.userId);
  const steps = (req.body || {}).steps;
  if (!Array.isArray(steps) || !steps.length) return res.status(400).json({ error: "steps must be a non-empty array" });
  if (steps.length > MAX_QUEUE_STEPS) return res.status(400).json({ error: `A queue can hold at most ${MAX_QUEUE_STEPS} steps` });
  const fallback = (req.body || {}).fallback;
  for (const s of [...steps, ...(fallback ? [fallback] : [])]) {
    if (!s || !QUEUE_STEP_KINDS.includes(s.kind)) return res.status(400).json({ error: `Each step's kind must be one of ${QUEUE_STEP_KINDS.join(", ")}` });
    if (s.kind === "ladder" && !LADDER_TOKEN_COLUMN[s.cls]) return res.status(400).json({ error: "A ladder step's cls must be Magic, Melee, or Ranged" });
    if (s.kind === "coin" && !COIN_LADDERS[s.cls]) return res.status(400).json({ error: "A coin step's cls must be Stall, Breaker, or Speedster" });
    if (s.kind === "campaign" && s.stopAfterLosses !== undefined && !(Number.isInteger(s.stopAfterLosses) && s.stopAfterLosses > 0)) {
      return res.status(400).json({ error: "A campaign step's stopAfterLosses must be a positive whole number, or left out" });
    }
    if (s.repeatCount !== undefined && !(Number.isInteger(s.repeatCount) && s.repeatCount > 0)) {
      return res.status(400).json({ error: "A step's repeatCount must be a positive whole number, or left out" });
    }
    if (s.tier !== undefined && s.tier !== null) {
      const me = get("SELECT tier FROM users WHERE id = ?", [req.userId]);
      if (s.kind === "campaign") return res.status(400).json({ error: "A campaign step can't have a tier -- it always fights your current campaign level" });
      if (!Number.isInteger(s.tier) || s.tier < 1 || s.tier > me.tier) return res.status(400).json({ error: `A step's tier must be a whole number from 1 to your current tier (${me.tier}), or left out` });
    }
    if (s.teamId !== undefined && s.teamId !== null && !get("SELECT id FROM teams WHERE id = ? AND user_id = ?", [s.teamId, req.userId])) {
      return res.status(400).json({ error: "A step's teamId must be one of your own saved teams" });
    }
  }
  const pendingStreak = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  if (pendingStreak) applyStreakDecision(req.userId, get("SELECT * FROM users WHERE id = ?", [req.userId]), pendingStreak, "bank", Date.now());

  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  // current/lossStreak/runCount, if given, let the CALLER keep an already-running queue's position
  // across an edit (e.g. the page autosaving a reorder shouldn't restart the queue from step 1) --
  // normalizeQueue clamps them to something valid for the new steps regardless. fallback replaces
  // whatever fallback was set before (including clearing it, if left out) -- unlike readyOrQueue's
  // live-click path, an explicit queue save is the one place a player can actually change it.
  const queued = normalizeQueue({ steps, current: req.body.current, lossStreak: req.body.lossStreak, runCount: req.body.runCount, fallback });
  run("UPDATE users SET queued_action_json = ?, repeat_notice = NULL WHERE id = ?", [JSON.stringify(queued), req.userId]);
  if (!isReady(user)) return res.json({ queued: true, cooldownEndsAt: user.cooldown_ends_at, serverNow: new Date().toISOString() });

  const result = fireCurrentQueueStep(req.userId, user, queued, Date.now());
  res.json({ fired: !!result, winner: result ? result.winner : null });
});

// Coin ladder: a fresh run (spends tokens on entry, pays coin on a win). Same queue/repeat rules as the
// other fresh actions -- clicking mid-ring queues it, and it repeats every ring until Stop.
app.post("/ladder/coin/start", requireAuth, (req, res) => {
  settleAccount(req.userId);
  const { role } = req.body || {};
  const existing = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  if (existing) applyStreakDecision(req.userId, get("SELECT * FROM users WHERE id = ?", [req.userId]), existing, "bank", Date.now());

  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  const illegal = coinRunIllegality(req.userId, user, role);
  if (illegal) return res.status(illegal.status).json({ error: illegal.error });

  const gate = readyOrQueue(req.userId, user, "coin", role);
  if (!gate.ready) return res.json({ queued: true, kind: "coin", cls: role, cooldownEndsAt: gate.cooldownEndsAt, serverNow: gate.serverNow });
  res.json(runCoinLadder(req.userId, user, role, ladderRosterTeam(req.userId, coinTierFor(user)), Date.now()));
});

app.get("/ladder/streak/status", requireAuth, (req, res) => {
  settleAccount(req.userId, POLL_CATCHUP_STEPS);
  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  const streakRow = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  res.json({ cooldown: describeCooldown(req.userId, user), streak: describeStreak(streakRow, user) });
});

app.post("/ladder/streak/decide", requireAuth, (req, res) => {
  settleAccount(req.userId);
  const { action } = req.body || {};
  if (action !== "bank" && action !== "push") return res.status(400).json({ error: "action must be 'bank' or 'push'" });

  const streakRow = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  if (!streakRow) return res.status(404).json({ error: "No streak decision pending" });
  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);

  if (action === "bank") {
    applyStreakDecision(req.userId, user, streakRow, "bank", Date.now());
    return res.json({ action: "bank", streak: null });
  }

  // Push always waits for the decision window to actually finish -- there's no resource to spend
  // early with, so clicking Push before the deadline just records the choice. settleAccount fires
  // it (running the fight, crediting rewards, everything) the instant the deadline arrives, live
  // or not -- see settleAccount's streak branch.
  run("UPDATE ladder_streaks SET pending_intent = 'push' WHERE user_id = ?", [req.userId]);
  res.json({ action: "push", queued: true, streak: describeStreak(get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]), user) });
});

// ---- Tactics unlock shop: the game's main coin sink (see tactics-system-spec.md and
// game/tactics.js). Account-wide -- every character shares the same purchased set of conditions/
// actions/rule-slots/fallback-config, but each still authors its own rule list using them (see
// the /characters/:id/tactics endpoints above). Conditions and actions are independently
// purchasable in any order (unlike ladder policies' strictly sequential tiers); only rule slots
// are sequential (slot N+1 requires already having slot N). ----
app.get("/tactics/catalog", requireAuth, (req, res) => {
  const user = get("SELECT tactics_unlocks_json, coin FROM users WHERE id = ?", [req.userId]);
  res.json({
    conditions: CONDITIONS, actions: ACTIONS, ruleSlotCosts: ADDITIONAL_RULE_SLOTS, fallbackUnlockCost: FALLBACK_UNLOCK_COST,
    statusKeys: STATUS_KEYS, affinities: AFFINITIES, classes: TACTICS_CLASSES,
    unlocks: parseUnlocks(user.tactics_unlocks_json), coin: user.coin,
  });
});

app.post("/tactics/unlock", requireAuth, (req, res) => {
  const { type, id } = req.body || {};
  const user = get("SELECT tactics_unlocks_json, coin FROM users WHERE id = ?", [req.userId]);
  const unlocks = parseUnlocks(user.tactics_unlocks_json);

  let cost;
  if (type === "condition") {
    const def = CONDITIONS.find((c) => c.id === id);
    if (!def) return res.status(400).json({ error: `Unknown condition: ${id}` });
    if (unlocks.conditions.includes(id)) return res.status(400).json({ error: `Condition '${id}' is already unlocked` });
    cost = def.cost;
    unlocks.conditions = [...unlocks.conditions, id];
  } else if (type === "action") {
    const def = ACTIONS.find((a) => a.id === id);
    if (!def) return res.status(400).json({ error: `Unknown action: ${id}` });
    if (unlocks.actions.includes(id)) return res.status(400).json({ error: `Action '${id}' is already unlocked` });
    cost = def.cost;
    unlocks.actions = [...unlocks.actions, id];
  } else if (type === "ruleSlot") {
    const next = ADDITIONAL_RULE_SLOTS.find((s) => s.slot === unlocks.ruleSlots + 1);
    if (!next) return res.status(400).json({ error: "All rule slots are already unlocked" });
    cost = next.cost;
    unlocks.ruleSlots = next.slot;
  } else if (type === "fallback") {
    if (unlocks.fallbackConfigurable) return res.status(400).json({ error: "The configurable fallback is already unlocked" });
    cost = FALLBACK_UNLOCK_COST;
    unlocks.fallbackConfigurable = true;
  } else {
    return res.status(400).json({ error: "type must be 'condition', 'action', 'ruleSlot', or 'fallback'" });
  }

  if (user.coin < cost) return res.status(402).json({ error: `Unlocking this costs ${cost} coin`, coin: user.coin });
  run("UPDATE users SET coin = coin - ?, tactics_unlocks_json = ? WHERE id = ?", [cost, JSON.stringify(unlocks), req.userId]);
  res.json({ unlocks, coin: user.coin - cost });
});

// ---- Ladder streak policies: purchasable bank/push automation (see game/ladderStreaks.js).
// Sequential unlock tiers, same "spend coin for more decision complexity" framing as Tactics. ----
app.get("/ladder/policies", requireAuth, (req, res) => {
  const user = get("SELECT unlocked_policy_tier, ladder_policy, ladder_policy_depth FROM users WHERE id = ?", [req.userId]);
  res.json({ policies: POLICIES, unlockedTier: user.unlocked_policy_tier, active: { policy: user.ladder_policy, depth: user.ladder_policy_depth } });
});

app.post("/ladder/policies/unlock", requireAuth, (req, res) => {
  if (!bankPushUnlocked(req.userId)) return res.status(403).json({ error: `Ladder policies unlock when one of your fighters reaches level ${BANK_PUSH_UNLOCK_LEVEL}` });
  const user = get("SELECT unlocked_policy_tier, coin FROM users WHERE id = ?", [req.userId]);
  const next = POLICIES.find((p) => p.tier === user.unlocked_policy_tier + 1);
  if (!next) return res.status(400).json({ error: "All ladder policies are already unlocked" });
  if (user.coin < next.unlockCost) return res.status(402).json({ error: `Unlocking this policy costs ${next.unlockCost} coin`, coin: user.coin });
  run("UPDATE users SET coin = coin - ?, unlocked_policy_tier = ? WHERE id = ?", [next.unlockCost, next.tier, req.userId]);
  res.json({ unlockedTier: next.tier, unlockedPolicy: next.id, coin: user.coin - next.unlockCost });
});

app.post("/ladder/policies/active", requireAuth, (req, res) => {
  if (!bankPushUnlocked(req.userId)) return res.status(403).json({ error: `Ladder policies unlock when one of your fighters reaches level ${BANK_PUSH_UNLOCK_LEVEL}` });
  const { policy, depth } = req.body || {};
  const user = get("SELECT unlocked_policy_tier FROM users WHERE id = ?", [req.userId]);
  if (!isPolicyUnlocked(user.unlocked_policy_tier, policy)) return res.status(403).json({ error: `Policy '${policy}' isn't unlocked yet` });

  let policyDepth = null;
  if (policy === "push_to_fixed_depth") {
    if (!Number.isInteger(depth) || depth < 1) return res.status(400).json({ error: "depth must be a positive integer for push_to_fixed_depth" });
    policyDepth = depth;
  }
  run("UPDATE users SET ladder_policy = ?, ladder_policy_depth = ? WHERE id = ?", [policy, policyDepth, req.userId]);
  res.json({ policy, depth: policyDepth });
});

// ---- Manual battle: the same campaign/ladder attempts above, but resolved one player-chosen
// action at a time instead of the server picking every move for both sides. The turn-resolution
// engine itself (resolveTeamTurn, canAfford, etc.) is unchanged -- battle-prototype.jsx already
// proved this exact interactive flow works, both sides human-clickable, it just never had a real
// backend session or a real player's roster behind it. Session state lives in memory
// (game/manualBattle.js), keyed by user id; only the FINISHED result gets persisted here, via the
// same saveBattle/reward logic the auto-resolve endpoints above already use, so a manual win
// looks identical in battle history/replay/leaderboard to an auto-resolved one. ----
app.post("/battle/manual/start", requireAuth, (req, res) => {
  const { mode, cls } = req.body || {};
  if (mode !== "campaign" && mode !== "ladder" && mode !== "coin") return res.status(400).json({ error: "mode must be 'campaign', 'ladder', or 'coin'" });
  if (mode === "coin" && !COIN_LADDERS[cls]) return res.status(400).json({ error: "Coin ladder must be Stall, Breaker, or Speedster" });
  if (mode === "ladder" && !LADDER_TOKEN_COLUMN[cls]) return res.status(400).json({ error: "Ladder class must be Magic, Melee, or Ranged" });

  settleAccount(req.userId);
  const pendingStreak = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  // Picking a different action while a Bank/Push decision is pending just banks it (free, keeps every
  // token already earned) instead of refusing -- in the idle-repeat model the player shouldn't have to
  // hunt down the streak panel to change what they're doing.
  if (pendingStreak) applyStreakDecision(req.userId, get("SELECT * FROM users WHERE id = ?", [req.userId]), pendingStreak, "bank", Date.now());

  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  const roster = all("SELECT * FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [req.userId]);
  if (roster.length < MIN_TEAM_SIZE) return res.status(400).json({ error: "You have no active fighters -- put at least one character on your team" });

  if (mode === "coin") {
    const illegal = coinRunIllegality(req.userId, user, cls);
    if (illegal) return res.status(illegal.status).json({ error: illegal.error });
  }

  // Manual (turn-by-turn) battles share the same cooldown ring as auto-resolve ones -- picking
  // manual mode isn't a way to dodge the wait that starting the SAME fight auto-resolved would
  // have cost. Unlike campaign/ladder-streak starts, this refuses outright rather than queuing --
  // nobody's there to play out an unattended manual battle if it fired while the player's away.
  if (!isReady(user)) return res.status(409).json({ error: "Still on cooldown -- manual battles can't be queued, wait for the ring to finish", cooldownEndsAt: user.cooldown_ends_at });
  startCooldown(req.userId, Date.now());
  // Starting a hands-on battle ends any idle-game repeat -- it shouldn't fire underneath one.
  run("UPDATE users SET queued_action_json = NULL, repeat_notice = NULL WHERE id = ?", [req.userId]);
  if (mode === "coin") spendCoinRunTokens(req.userId, user, cls); // consumed on entry, even if the fight is forfeited or lost
  // Held in escrow while the fight is live (see schema.sql's manual_coin_escrow): a restart would
  // otherwise eat these tokens with no battle to show for it. Starting any manual battle also
  // drops a previous run's escrow -- walking away from a coin run still costs it, like forfeiting.
  run("UPDATE users SET manual_coin_escrow = ? WHERE id = ?", [mode === "coin" ? JSON.stringify({ token: COIN_LADDERS[cls].token, amount: tokenCost(coinTierFor(user)) }) : null, req.userId]);

  let teamL, teamR, opponentAff = null, teammatesGranted = [];
  // Token and coin ladders fight at the player's chosen ladder tier (ladderTierFor/coinTierFor),
  // with that tier's team size, enemy level and rewards; campaign always uses the current tier.
  const ladderTier = mode === "coin" ? coinTierFor(user) : ladderTierFor(user);
  if (mode === "campaign" && user.tier === 1 && user.level === 10) {
    ({ teamL, teamR, opponentAff } = buildTier1BossAttempt(req.userId));
  } else if (mode === "campaign" && user.tier === 1) {
    ({ teamL, teamR, opponentAff, teammatesGranted } = buildEarlyTrackAttempt(req.userId, user.level));
  } else {
    // Ladder at tier 1 is basics-only for both sides (campaign at tier 1 never reaches here --
    // it's already routed to buildTier1BossAttempt/buildEarlyTrackAttempt above).
    const basicsOnly = mode === "ladder" && ladderTier === 1;
    const fightTier = mode === "campaign" ? user.tier : ladderTier;
    teamL = roster.slice(0, teamSizeForTier(fightTier)).map((c) => toPlayerFighterSetup(c, { basicsOnly }));
    // Level 10 is the boss (overwritten unconditionally below) -- generateCampaignLevelTeam only
    // covers 1-9, so skip it here rather than calling it with a level it explicitly rejects.
    teamR = mode === "coin" ? withLadderLevel(generateCoinLadderTeam(cls, teamSizeForTier(ladderTier)), ladderTier) : mode === "ladder" ? withLadderLevel(generateLadderTeam(cls, teamSizeForTier(ladderTier)), ladderTier) : isCampaignBoss(user.tier, user.level) ? [] : generateCampaignLevelTeam(user.tier, user.level, teamSizeForTier(user.tier)).map((t) => ({ ...t, level: campaignEnemyLevel(user.tier, user.level) }));
    if (mode === "campaign" && isCampaignBoss(user.tier, user.level)) teamR = bossTeamFor(user.tier); // the tier boss (game/bosses.js)
    teamR = npcTeam(teamR, mode === "campaign" ? campaignNpcKind(user) : mode);
  }
  const meta = {
    mode, ladderClass: cls || null, ladderTier,
    leftName: user.username,
    rightName: mode === "coin" ? `${cls} Coin Ladder ${tierTag(ladderTier)}` : mode === "ladder" ? `${cls} Ladder ${tierTag(ladderTier)}` : campaignOpponentName(user.tier, user.level),
    opponentKind: mode === "coin" ? `coin_${cls.toLowerCase()}` : mode === "ladder" ? `ladder_${cls.toLowerCase()}` : "campaign",
    opponentRef: mode === "coin" || mode === "ladder" ? `tier${ladderTier}` : `tier${user.tier}_level${user.level}`,
    opponentAff, teammatesGranted,
  };
  const state = manualBattle.startSession(req.userId, teamL, teamR, meta);
  res.status(201).json({ state });
});

app.get("/battle/manual/state", requireAuth, (req, res) => {
  const state = manualBattle.getSession(req.userId);
  if (!state) return res.status(404).json({ error: "No manual battle in progress" });
  res.json({ state });
});

app.post("/battle/manual/action", requireAuth, (req, res) => {
  const { actionId } = req.body || {};
  try {
    const outcome = manualBattle.submitAction(req.userId, actionId);
    if (!outcome.finished) return res.json({ finished: false, state: outcome.state });

    const { session, winner } = outcome;
    run("UPDATE users SET manual_coin_escrow = NULL WHERE id = ?", [req.userId]); // the fight really happened
    const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
    const result = {
      winner, initial: session.initial, turnRecords: session.turnRecords, actionLog: session.actionLog,
      startTeamL: session.startTeamL, startActiveL: session.startActiveL, startTeamR: session.startTeamR, startActiveR: session.startActiveR,
    };
    const { battleId, record } = saveBattle(req.userId, session.meta.opponentKind, session.meta.opponentRef, session.meta.leftName, session.meta.rightName, result);

    let coinAwarded = 0, tokensAwarded = 0, newTier = user.tier, newLevel = user.level;
    if (session.meta.mode === "campaign") {
      if (winner === "L") {
        coinAwarded = user.tier * 10;
        ({ tier: newTier, level: newLevel } = advanceCampaign(user.tier, user.level));
        // campaign_levels_beaten is a lifetime counter (every campaign win, early-track or
    // procedural, boss included) -- it's what caps how high a character's own level can be
    // raised to, see /characters/:id/levelup below.
    run(CAMPAIGN_WIN_SQL, [coinAwarded, newTier, newLevel, newTier, newLevel, new Date().toISOString(), req.userId]);
        recordBossClear(req.userId, user);
        noteTierReached(user, newTier);
      }
    } else if (session.meta.mode === "coin") {
      if (winner === "L") { // coin only on a win (the tokens were already spent when the battle started)
        coinAwarded = coinPayout(session.meta.ladderClass, session.meta.ladderTier || user.tier); // the tier it was fought at
        run("UPDATE users SET coin = coin + ? WHERE id = ?", [coinAwarded, req.userId]);
      }
    } else if (winner === "L") {
      tokensAwarded = session.meta.ladderTier || user.tier; // the tier it was fought at, not the current one
      const dropColumn = LADDER_TOKEN_COLUMN[LADDER_DROPS[session.meta.ladderClass]];
      run(`UPDATE users SET ${dropColumn} = ${dropColumn} + ? WHERE id = ?`, [tokensAwarded, req.userId]);
    }

    const updated = get("SELECT coin, magic_tokens, melee_tokens, ranged_tokens, tier, level FROM users WHERE id = ?", [req.userId]);
    const isCoinRun = session.meta.mode === "coin";
    res.json({ finished: true, battleId, winner, record, coinAwarded, tokensAwarded, tokensSpent: isCoinRun ? tokenCost(session.meta.ladderTier || user.tier) : 0, spentTokenType: isCoinRun ? COIN_LADDERS[session.meta.ladderClass].token : null, tokenType: tokensAwarded ? LADDER_DROPS[session.meta.ladderClass] : null, user: updated, opponentAff: session.meta.opponentAff || null, teammatesGranted: session.meta.teammatesGranted || [] });
  } catch (e) {
    if (e instanceof manualBattle.ManualBattleError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
});

app.post("/battle/manual/forfeit", requireAuth, (req, res) => {
  manualBattle.forfeitSession(req.userId);
  run("UPDATE users SET manual_coin_escrow = NULL WHERE id = ?", [req.userId]); // a forfeit keeps the spend
  res.json({ ok: true });
});

// ---- Battle history: full history is already stored per battle (see schema.sql), this just
// exposes it -- list is lightweight (no turn data) so it's cheap to render, detail returns the
// full replayable record for battle-replay-viewer.html. ----
app.get("/battles", requireAuth, (req, res) => {
  // Only the small columns: the page calls this on every refresh, and reading 50 full turn logs each
  // time (the old way) was the slowest thing on the server whenever the disk was cold. The lineups
  // come from left_team/right_team, stored at save time; a row saved before those columns existed
  // gets them worked out from its turn log once, here, and written back.
  // ?kind=campaign|ladder|coin|duel|other narrows it to one category (the page's history filter).
  const kind = req.query.kind;
  if (kind !== undefined && !BATTLE_CATEGORIES.includes(kind)) return res.status(400).json({ error: `kind must be one of ${BATTLE_CATEGORIES.join(", ")}` });
  const rows = kind
    ? all(`SELECT id, opponent_kind, opponent_ref, opponent_user_id, winner, created_at, left_team, right_team FROM battles WHERE user_id = ? AND ${BATTLE_CATEGORY_SQL} = ? ORDER BY id DESC LIMIT 50`, [req.userId, kind])
    : all("SELECT id, opponent_kind, opponent_ref, opponent_user_id, winner, created_at, left_team, right_team FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 50", [req.userId]);
  const battles = rows.map(({ left_team, right_team, ...b }) => {
    if (left_team == null || right_team == null) {
      const { leftTeam, rightTeam } = summarizeLeanTeams(JSON.parse(get("SELECT turn_log_json FROM battles WHERE id = ?", [b.id]).turn_log_json));
      run("UPDATE battles SET left_team = ?, right_team = ? WHERE id = ?", [JSON.stringify(leftTeam), JSON.stringify(rightTeam), b.id]);
      return { ...b, leftTeam, rightTeam };
    }
    return { ...b, leftTeam: JSON.parse(left_team), rightTeam: JSON.parse(right_team) };
  });
  res.json({ battles });
});

app.get("/battles/:id", requireAuth, (req, res) => {
  const battle = get("SELECT * FROM battles WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!battle) return res.status(404).json({ error: "Battle not found" });
  sendExpandedBattle(req, res, battle, JSON.parse(battle.turn_log_json));
});

// ---- Duels: real PvP, challenged from chat (see duelChallenges.js for the pending-challenge
// store). Format is set by the LOWER of the two players' tiers (game/tiers.js's duelFormat) so a
// high-tier account can't steamroll a newcomer with a bigger roster; each side picks their own
// team for the duel from their FULL owned roster (not just their current PvE active slots) via
// characterIds, same validation shape as every other "does this id belong to me" check above.
// No reward for winning -- purely a battles-table entry and bragging rights, so two cooperating
// accounts can't farm coin by dueling each other on repeat -- and, for the same reason, no cooldown:
// a duel never touches the ring or the queued idle action, so it can't interfere with either.
// Accepting starts a LIVE turn-by-turn duel (duelBattles.js) that both players play by hand. ----
function ownedCharacterSetup(userId, characterIds, { fairFight = false } = {}) {
  const rows = all(
    `SELECT * FROM characters WHERE user_id = ? AND id IN (${characterIds.map(() => "?").join(",")})`,
    [userId, ...characterIds]
  );
  if (rows.length !== characterIds.length) throw new Error("One or more selected characters aren't yours");
  const byId = new Map(rows.map((c) => [c.id, c]));
  return characterIds.map((id) => toPlayerFighterSetup(byId.get(id), { fairFight }));
}

app.get("/duel/matchup/:userId", requireAuth, (req, res) => {
  const targetId = parseInt(req.params.userId, 10);
  if (targetId === req.userId) return res.status(400).json({ error: "You can't duel yourself" });
  const me = get("SELECT tier FROM users WHERE id = ?", [req.userId]);
  const target = get("SELECT id, username, tier FROM users WHERE id = ?", [targetId]);
  if (!target) return res.status(404).json({ error: "Player not found" });
  const { tier, teamSize } = duelFormat(me.tier, target.tier);
  res.json({ targetUserId: target.id, targetUsername: target.username, tier, teamSize });
});

app.get("/duel/challenges", requireAuth, (req, res) => {
  // Incoming challenges carry only what the target needs to decide -- never the challenger's picked
  // fighters (their ids would give away the team they chose before the duel starts).
  const incoming = duelChallenges.incomingFor(req.userId).map((c) => ({
    id: c.id, challengerId: c.challengerId, challengerName: c.challengerName, tier: c.tier, teamSize: c.teamSize, fairFight: c.fairFight, createdAt: c.createdAt, expiresAt: c.expiresAt,
  }));
  res.json({ incoming, outgoing: duelChallenges.outgoingFor(req.userId), inDuel: duelBattles.activeFor(req.userId) });
});

app.post("/duel/challenges", requireAuth, requireFullAccount, (req, res) => {
  const { targetUserId, characterIds, fairFight } = req.body || {};
  if (!Number.isInteger(targetUserId)) return res.status(400).json({ error: "targetUserId must be a player id" });
  if (targetUserId === req.userId) return res.status(400).json({ error: "You can't duel yourself" });
  const me = get("SELECT id, username, tier FROM users WHERE id = ?", [req.userId]);
  const target = get("SELECT id, username, tier, is_guest FROM users WHERE id = ?", [targetUserId]);
  if (!target) return res.status(404).json({ error: "Player not found" });
  if (target.is_guest) return res.status(400).json({ error: "Guests can't be challenged to duels" });
  const { tier, teamSize } = duelFormat(me.tier, target.tier);
  if (!Array.isArray(characterIds) || characterIds.length < 1 || characterIds.length > teamSize) {
    return res.status(400).json({ error: `Pick 1-${teamSize} characters for this Tier ${tier} ${teamSize}v${teamSize} duel` });
  }
  try {
    ownedCharacterSetup(req.userId, characterIds); // just validates ownership -- team is rebuilt fresh at accept time
    const challenge = duelChallenges.create({
      challengerId: me.id, challengerName: me.username, challengerCharacterIds: characterIds,
      targetId: target.id, targetName: target.username, tier, teamSize, fairFight: !!fairFight,
    });
    diag.count("duel.challenge");
    res.status(201).json({ challenge });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post("/duel/challenges/:id/accept", requireAuth, requireFullAccount, (req, res) => {
  const challenge = duelChallenges.get(parseInt(req.params.id, 10));
  if (!challenge || challenge.targetId !== req.userId) return res.status(404).json({ error: "Challenge not found" });
  const { characterIds } = req.body || {};
  if (!Array.isArray(characterIds) || characterIds.length < 1 || characterIds.length > challenge.teamSize) {
    return res.status(400).json({ error: `Pick 1-${challenge.teamSize} characters for this Tier ${challenge.tier} ${challenge.teamSize}v${challenge.teamSize} duel` });
  }
  const challenger = get("SELECT * FROM users WHERE id = ?", [challenge.challengerId]);
  const target = get("SELECT * FROM users WHERE id = ?", [challenge.targetId]);
  if (!challenger) { duelChallenges.remove(challenge.id); return res.status(404).json({ error: "That player no longer exists" }); }
  if (duelBattles.activeFor(challenger.id)) return res.status(409).json({ error: `${challenger.username} is already in a duel -- try again once it's over` });
  if (duelBattles.activeFor(target.id)) return res.status(409).json({ error: "You're already in a duel -- finish it first" });

  let teamL, teamR;
  try {
    teamL = ownedCharacterSetup(challenger.id, challenge.challengerCharacterIds, { fairFight: challenge.fairFight });
    teamR = ownedCharacterSetup(target.id, characterIds, { fairFight: challenge.fairFight });
  } catch (e) {
    duelChallenges.remove(challenge.id);
    return res.status(400).json({ error: e.message });
  }

  // Two battle rows once it ends, one per participant (see saveDuelBattle) -- each stores L/R from
  // that row's own user's perspective, so battle history and replays work unmodified for both.
  duelBattles.start({
    challenger, target, teamLSetup: teamL, teamRSetup: teamR, tier: challenge.tier, teamSize: challenge.teamSize, fairFight: challenge.fairFight,
    onFinish: (duel, result) => {
      const ids = saveDuelBattle(challenger, target, `tier${duel.tier}`, result);
      announceDuelResult(challenger, target, duel, result);
      return { L: ids.challengerBattleId, R: ids.targetBattleId };
    },
  });
  duelChallenges.remove(challenge.id);
  res.json({ state: duelBattles.getState(req.userId) });
});
// See duelBattles.js's sweep -- resolves abandoned duels on time so their announcement isn't late.
setInterval(() => duelBattles.sweep(Date.now(), (e) => {
  console.error("[duel sweep]", e);
  recordError(e, { method: "TIMER", path: "duel sweep" });
}), 5000).unref();

// Posts a duel's result to the global chat as a system announcement (see schema.sql's comment on
// chat_messages). Only structured facts are stored -- the wording is STRINGS.chat.event.duelResult.
// `winner`/`forfeitedBy` are rewritten from the engine's L/R sides into usernames here so the
// client never has to know which player was the challenger.
function announceDuelResult(challenger, target, duel, result) {
  const nameOf = (side) => (side === "L" ? challenger.username : target.username);
  const event = {
    type: "duel_result", tier: duel.tier, teamSize: duel.teamSize,
    players: [challenger.username, target.username],
    winner: result.winner === "draw" ? null : nameOf(result.winner),
    loser: result.winner === "draw" ? null : nameOf(result.winner === "L" ? "R" : "L"),
    forfeit: !!result.forfeit,
  };
  run(
    "INSERT INTO chat_messages (user_id, username, body, event_json, subject_a_id, subject_b_id) VALUES (NULL, '', '', ?, ?, ?)",
    [JSON.stringify(event), challenger.id, target.id]
  );
}

// The live duel the requesting player is in, from their own perspective (see duelBattles.js's
// describe). Once it's over this returns the result exactly once -- { finished: true, winner,
// battleId } -- and 404s after that, the same "no session" shape /battle/manual/state uses.
app.get("/duel/battle", requireAuth, (req, res) => {
  const state = duelBattles.getState(req.userId);
  if (!state) return res.status(404).json({ error: "No duel in progress" });
  res.json({ state });
});

app.post("/duel/battle/action", requireAuth, (req, res) => {
  try {
    res.json({ state: duelBattles.submit(req.userId, (req.body || {}).actionId) });
  } catch (e) {
    if (e instanceof duelBattles.DuelBattleError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
});

app.post("/duel/battle/forfeit", requireAuth, (req, res) => {
  try {
    res.json({ state: duelBattles.forfeit(req.userId) });
  } catch (e) {
    if (e instanceof duelBattles.DuelBattleError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
});

app.post("/duel/challenges/:id/decline", requireAuth, (req, res) => {
  const challenge = duelChallenges.get(parseInt(req.params.id, 10));
  if (!challenge || challenge.targetId !== req.userId) return res.status(404).json({ error: "Challenge not found" });
  duelChallenges.remove(challenge.id);
  res.json({ ok: true });
});

app.post("/duel/challenges/:id/cancel", requireAuth, (req, res) => {
  const challenge = duelChallenges.get(parseInt(req.params.id, 10));
  if (!challenge || challenge.challengerId !== req.userId) return res.status(404).json({ error: "Challenge not found" });
  duelChallenges.remove(challenge.id);
  res.json({ ok: true });
});

// ---- Chat: one global room, polled rather than pushed (no websocket infra here yet). ----
const CHAT_BODY_MAX_LENGTH = 500;
// Chat changes to messages already on players' screens: removals (an admin delete, or an account
// deletion taking its messages with it) and renames (a forced rename or the player's new name).
// Open chats only ever poll for NEW messages, so without this they kept showing a deleted message
// or an old name until a refresh. Every poll carries the last CHAT_CHANGE_WINDOW_MS of changes; a
// page opened later never had those messages in the first place. In memory: a restart reloads pages.
const CHAT_CHANGE_WINDOW_MS = 10 * 60_000;
const chatRemovals = []; // { id, at }
const chatRenames = []; // { userId, username, at }
function pruneChatChanges(now = Date.now()) {
  while (chatRemovals.length && chatRemovals[0].at < now - CHAT_CHANGE_WINDOW_MS) chatRemovals.shift();
  while (chatRenames.length && chatRenames[0].at < now - CHAT_CHANGE_WINDOW_MS) chatRenames.shift();
}
function noteChatRemovals(ids) { const at = Date.now(); for (const id of ids) chatRemovals.push({ id, at }); pruneChatChanges(at); }
function noteChatRename(userId, username) { const at = Date.now(); chatRenames.push({ userId, username, at }); pruneChatChanges(at); }

// Chat shows the newest CHAT_HISTORY_SIZE messages and nothing older: a poll's sinceId only picks
// up where the client left off, so an old or made-up one can't page back through the history.
const CHAT_HISTORY_SIZE = 50;
app.get("/chat/messages", requireAuth, (req, res) => {
  const raw = req.query.sinceId;
  if (raw !== undefined && (typeof raw !== "string" || !/^\d{1,15}$/.test(raw))) return res.status(400).json({ error: "sinceId must be a message id" });
  const oldestShown = get(`SELECT MIN(id) AS id FROM (SELECT id FROM chat_messages ORDER BY id DESC LIMIT ${CHAT_HISTORY_SIZE})`).id || 0;
  const sinceId = Math.max(Number(raw || 0), oldestShown - 1);
  const rows = all("SELECT id, user_id, username, body, created_at, event_json FROM chat_messages WHERE id > ? ORDER BY id ASC LIMIT ?", [sinceId, CHAT_HISTORY_SIZE]);
  // `event` is present only on system announcements (user_id null) -- see announceDuelResult.
  const messages = rows.map(({ event_json, ...m }) => (event_json ? { ...m, event: JSON.parse(event_json) } : m));
  pruneChatChanges();
  res.json({
    messages,
    removedIds: chatRemovals.map((r) => r.id),
    renames: chatRenames.map((r) => ({ userId: r.userId, username: r.username })), // oldest first: the last one wins
  });
});

// Per-player chat throttle -- deliberately loose: a burst of CHAT_BURST messages in any
// CHAT_WINDOW_MS is fine (normal back-and-forth), it just stops flooding. In memory; a restart
// resetting it is harmless.
const CHAT_BURST = 6, CHAT_WINDOW_MS = 15_000;
const chatSendTimes = new Map(); // userId -> recent send timestamps
setInterval(() => {
  const cutoff = Date.now() - CHAT_WINDOW_MS;
  for (const [id, times] of chatSendTimes) if (!times.some((t) => t > cutoff)) chatSendTimes.delete(id);
}, 60_000).unref();
// Zero-width/invisible characters and whitespace only would post a blank message.
const ZERO_WIDTH_RE = /[\u200B-\u200F\u2060-\u2064\uFEFF\u00AD\u034F\u180E]/g;
const INVISIBLE_CHARS_RE = /[\s​-‏⁠-⁤﻿­͏᠎]/g;
app.post("/chat/messages", requireAuth, requireFullAccount, (req, res) => {
  const raw = req.body && req.body.body;
  if (raw !== undefined && typeof raw !== "string") return res.status(400).json({ error: "Message must be text" });
  // Zero-width characters stripped and every whitespace run (incl. non-breaking spaces, which browsers
  // don't collapse) squeezed to one space: padding can't push text onto a fake line of its own.
  const body = (raw || "").replace(ZERO_WIDTH_RE, "").replace(/\s+/g, " ").trim();
  if (!body || !body.replace(INVISIBLE_CHARS_RE, "")) return res.status(400).json({ error: "Message can't be empty" });
  if (body.length > CHAT_BODY_MAX_LENGTH) return res.status(400).json({ error: `Message must be ${CHAT_BODY_MAX_LENGTH} characters or fewer` });
  if (containsLink(body)) return res.status(400).json({ error: "Links aren't allowed in chat" });
  // Throttle last, so only messages that actually post count against the burst.
  const nowMs = Date.now();
  const recent = (chatSendTimes.get(req.userId) || []).filter((t) => t > nowMs - CHAT_WINDOW_MS);
  if (recent.length >= CHAT_BURST) return res.status(429).json({ error: "You're sending messages too fast -- wait a few seconds" });
  recent.push(nowMs);
  chatSendTimes.set(req.userId, recent);

  const user = get("SELECT username FROM users WHERE id = ?", [req.userId]);
  const saved = run("INSERT INTO chat_messages (user_id, username, body) VALUES (?, ?, ?)", [req.userId, user.username, body]);
  diag.count("chat.message");
  const message = get("SELECT id, user_id, username, body, created_at FROM chat_messages WHERE id = ?", [Number(saved.lastInsertRowid)]);
  res.status(201).json({ message });
});

// ---- Token market: a real price-time-priority order book for the three class tokens, priced
// in coin -- the trading half of the token economy DESIGN.md designed around (farm your strong
// class, trade the surplus for what you're short). See schema.sql for the escrow model: coin/
// tokens leave a user's balance the instant an order is placed, not when it fills.
class MarketError extends Error {}
const MARKET_SIDES = ["buy", "sell"];

// Matches a freshly-placed order against the book, price-time priority (best price first, then
// oldest), executing every fill at the RESTING order's price -- the standard "maker sets the
// price" rule. That's why a buyer who bid above the best ask gets a partial coin refund per fill
// (they escrowed at their own, worse, limit price) while a seller never does (they escrow a
// fixed token quantity, not a price, so there's nothing to refund -- any price improvement just
// shows up as extra coin). Self-trades are skipped (ORDER BY still finds the next-best resting
// order rather than matching a user against their own order).
function matchOrder(order) {
  const tokenColumn = LADDER_TOKEN_COLUMN[order.token_type];
  const oppositeSide = order.side === "buy" ? "sell" : "buy";
  const priceCmp = order.side === "buy" ? "<=" : ">=";
  const bestPriceFirst = order.side === "buy" ? "ASC" : "DESC";

  while (order.remaining > 0) {
    const resting = get(
      `SELECT * FROM market_orders WHERE status = 'open' AND side = ? AND token_type = ? AND price ${priceCmp} ? AND user_id != ?
       ORDER BY price ${bestPriceFirst}, created_at ASC, id ASC LIMIT 1`,
      [oppositeSide, order.token_type, order.price, order.user_id]
    );
    if (!resting) break;

    const fillQty = Math.min(order.remaining, resting.remaining);
    const execPrice = resting.price;
    const buyOrderId = order.side === "buy" ? order.id : resting.id;
    const sellOrderId = order.side === "sell" ? order.id : resting.id;
    const buyerId = order.side === "buy" ? order.user_id : resting.user_id;
    const sellerId = order.side === "sell" ? order.user_id : resting.user_id;

    run(`UPDATE users SET ${tokenColumn} = ${tokenColumn} + ? WHERE id = ?`, [fillQty, buyerId]);
    run("UPDATE users SET coin = coin + ? WHERE id = ?", [fillQty * execPrice, sellerId]);
    if (order.side === "buy" && execPrice < order.price) {
      run("UPDATE users SET coin = coin + ? WHERE id = ?", [fillQty * (order.price - execPrice), order.user_id]);
    }

    const restingRemaining = resting.remaining - fillQty;
    run("UPDATE market_orders SET remaining = ?, status = ? WHERE id = ?", [restingRemaining, restingRemaining === 0 ? "filled" : "open", resting.id]);
    run(
      "INSERT INTO market_trades (token_type, price, quantity, buy_order_id, sell_order_id, buyer_id, seller_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [order.token_type, execPrice, fillQty, buyOrderId, sellOrderId, buyerId, sellerId]
    );
    diag.count("market.trade"); diag.count("market.tokens_traded", fillQty);
    order.remaining -= fillQty;
  }

  order.status = order.remaining === 0 ? "filled" : "open";
  run("UPDATE market_orders SET remaining = ?, status = ? WHERE id = ?", [order.remaining, order.status, order.id]);
  return order;
}

app.get("/market/book/:tokenType", requireAuth, (req, res) => {
  const tokenType = req.params.tokenType;
  if (!LADDER_TOKEN_COLUMN[tokenType]) return res.status(400).json({ error: "Token type must be Magic, Melee, or Ranged" });
  // One row per open order WITH its owner's username (a playtest choice -- names are public in chat
  // and on the leaderboard anyway). Each side is best-first: the price nearest the middle of the
  // book (lowest ask, highest bid) on top, and same-price orders oldest first -- the exact order
  // they'd fill in. Capped so a crowded book stays a readable list.
  const bookSide = (side, priceOrder) => all(
    `SELECT o.id, o.price, o.remaining AS quantity, u.username FROM market_orders o JOIN users u ON u.id = o.user_id
     WHERE o.status = 'open' AND o.side = ? AND o.token_type = ? ORDER BY o.price ${priceOrder}, o.id ASC LIMIT 50`,
    [side, tokenType]
  );
  const buys = bookSide("buy", "DESC");
  const sells = bookSide("sell", "ASC");
  const lastTrade = get("SELECT price, quantity, created_at FROM market_trades WHERE token_type = ? ORDER BY id DESC LIMIT 1", [tokenType]);
  res.json({ buys, sells, lastTrade: lastTrade || null });
});

app.get("/market/orders/mine", requireAuth, (req, res) => {
  res.json({ orders: all("SELECT * FROM market_orders WHERE user_id = ? AND status = 'open' ORDER BY created_at DESC", [req.userId]) });
});

// Open orders one player may have per token type (buys and sells together) -- stops a player
// flooding the book with dozens of tiny orders. Taking a listed order never rests, so it's exempt.
const MAX_OPEN_ORDERS_PER_TOKEN = 3;
app.post("/market/orders", requireAuth, requireFullAccount, (req, res) => {
  const { side, tokenType, quantity, price } = req.body || {};
  if (!MARKET_SIDES.includes(side)) return res.status(400).json({ error: "Side must be 'buy' or 'sell'" });
  if (!LADDER_TOKEN_COLUMN[tokenType]) return res.status(400).json({ error: "Token type must be Magic, Melee, or Ranged" });
  if (!Number.isInteger(quantity) || quantity < 1) return res.status(400).json({ error: "Quantity must be a positive whole number" });
  if (!Number.isInteger(price) || price < 1) return res.status(400).json({ error: "Price must be a positive whole number of coin" });
  const openHere = get("SELECT COUNT(*) AS n FROM market_orders WHERE user_id = ? AND token_type = ? AND status = 'open'", [req.userId, tokenType]).n;
  if (openHere >= MAX_OPEN_ORDERS_PER_TOKEN) {
    return res.status(409).json({ error: `You can have at most ${MAX_OPEN_ORDERS_PER_TOKEN} open ${tokenType} orders -- cancel one or wait for one to fill` });
  }

  try {
    const order = transaction(() => {
      const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
      const tokenColumn = LADDER_TOKEN_COLUMN[tokenType];

      if (side === "buy") {
        const cost = quantity * price;
        if (user.coin < cost) throw new MarketError(`Placing this buy order costs ${cost} coin -- you have ${user.coin}`);
        run("UPDATE users SET coin = coin - ? WHERE id = ?", [cost, req.userId]);
      } else {
        if (user[tokenColumn] < quantity) throw new MarketError(`You have ${user[tokenColumn]} ${tokenType} tokens -- not enough to sell ${quantity}`);
        run(`UPDATE users SET ${tokenColumn} = ${tokenColumn} - ? WHERE id = ?`, [quantity, req.userId]);
      }

      diag.count(`market.order.${side}`);
      const inserted = run(
        "INSERT INTO market_orders (user_id, side, token_type, price, quantity, remaining) VALUES (?, ?, ?, ?, ?, ?)",
        [req.userId, side, tokenType, price, quantity, quantity]
      );
      return matchOrder(get("SELECT * FROM market_orders WHERE id = ?", [Number(inserted.lastInsertRowid)]));
    });

    const user = get("SELECT coin, magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [req.userId]);
    res.status(201).json({ order, user });
  } catch (e) {
    if (e instanceof MarketError) return res.status(402).json({ error: e.message });
    throw e;
  }
});

// Take a listed order directly: buy from a sell order, or sell into a buy order, at ITS price, for up
// to its remaining quantity -- without placing an order of your own. Trades only against the order
// clicked (not whatever is best in the book), and never leaves anything resting: if it's already
// gone or smaller than asked, the request fails or fills less, nothing more. Same settlement and
// trade record as matchOrder, with the taker's side filled in directly.
app.post("/market/orders/:id/take", requireAuth, requireFullAccount, (req, res) => {
  const orderId = parseInt(req.params.id, 10);
  const { quantity } = req.body || {};
  if (!Number.isInteger(quantity) || quantity < 1) return res.status(400).json({ error: "Quantity must be a positive whole number" });
  try {
    const trade = transaction(() => {
      const order = get("SELECT * FROM market_orders WHERE id = ?", [orderId]);
      if (!order || order.status !== "open" || order.remaining < 1) throw new MarketError("That order is no longer available");
      if (order.user_id === req.userId) throw new MarketError("That's your own order");
      const qty = Math.min(quantity, order.remaining);
      const tokenColumn = LADDER_TOKEN_COLUMN[order.token_type];
      const taker = get("SELECT * FROM users WHERE id = ?", [req.userId]);
      const total = qty * order.price;
      if (order.side === "sell") {
        // Taker buys: pays coin to the seller, receives the tokens the sell order already escrowed.
        if (taker.coin < total) throw new MarketError(`Buying ${qty} costs ${total} coin -- you have ${taker.coin}`);
        run(`UPDATE users SET coin = coin - ?, ${tokenColumn} = ${tokenColumn} + ? WHERE id = ?`, [total, qty, req.userId]);
        run("UPDATE users SET coin = coin + ? WHERE id = ?", [total, order.user_id]);
      } else {
        // Taker sells: hands over tokens to the buyer, receives the coin the buy order already escrowed.
        if (taker[tokenColumn] < qty) throw new MarketError(`You have ${taker[tokenColumn]} ${order.token_type} tokens -- not enough to sell ${qty}`);
        run(`UPDATE users SET ${tokenColumn} = ${tokenColumn} - ?, coin = coin + ? WHERE id = ?`, [qty, total, req.userId]);
        run(`UPDATE users SET ${tokenColumn} = ${tokenColumn} + ? WHERE id = ?`, [qty, order.user_id]);
      }
      const left = order.remaining - qty;
      run("UPDATE market_orders SET remaining = ?, status = ? WHERE id = ?", [left, left === 0 ? "filled" : "open", order.id]);
      const buyerId = order.side === "sell" ? req.userId : order.user_id;
      const sellerId = order.side === "sell" ? order.user_id : req.userId;
      run(
        "INSERT INTO market_trades (token_type, price, quantity, buy_order_id, sell_order_id, buyer_id, seller_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [order.token_type, order.price, qty, order.side === "buy" ? order.id : null, order.side === "sell" ? order.id : null, buyerId, sellerId]
      );
      diag.count("market.trade"); diag.count("market.tokens_traded", qty);
      return { tokenType: order.token_type, price: order.price, quantity: qty, side: order.side === "sell" ? "buy" : "sell" };
    });
    const user = get("SELECT coin, magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [req.userId]);
    res.json({ trade, user });
  } catch (e) {
    if (e instanceof MarketError) return res.status(409).json({ error: e.message });
    throw e;
  }
});

// Cancels one open order and hands its unfilled escrow back to its owner (coin for a buy, tokens for
// a sell). Call inside a transaction. Shared by a player's own cancel and the admin's cancel-all.
function cancelOrderAndRefund(order) {
  if (order.side === "buy") {
    run("UPDATE users SET coin = coin + ? WHERE id = ?", [order.remaining * order.price, order.user_id]);
  } else {
    const tokenColumn = LADDER_TOKEN_COLUMN[order.token_type];
    run(`UPDATE users SET ${tokenColumn} = ${tokenColumn} + ? WHERE id = ?`, [order.remaining, order.user_id]);
  }
  run("UPDATE market_orders SET remaining = 0, status = 'cancelled' WHERE id = ?", [order.id]);
}

app.post("/market/orders/:id/cancel", requireAuth, (req, res) => {
  const order = get("SELECT * FROM market_orders WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (order.status !== "open") return res.status(400).json({ error: "Order is no longer open" });

  transaction(() => cancelOrderAndRefund(order));

  const user = get("SELECT coin, magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [req.userId]);
  res.json({ user });
});

// ---- Leaderboard: ranked by progression (tier, then level within it), coin as the tiebreaker --
// the same "how far has this player gotten" metric the campaign itself is built around, not an
// arbitrary stat. Cheap enough as a straight query that it doesn't need caching at this scale. ----
app.get("/leaderboard", requireAuth, (req, res) => {
  // Same tier and level: whoever reached it first ranks higher (progress_reached_at); coin only after that.
  // Coin is only a tiebreaker in the ORDER BY -- it's never sent: other players' balances are private.
  const rows = all("SELECT username, tier, level FROM users WHERE is_guest = 0 ORDER BY tier DESC, level DESC, COALESCE(progress_reached_at, replace(created_at, ' ', 'T') || 'Z') ASC, coin DESC LIMIT 50");
  const entries = rows.map((row, i) => ({ rank: i + 1, username: row.username, tier: row.tier, level: row.level }));
  res.json({ entries });
});

// ---- The daily arena (arena.js, game/pvpLeague.js): enter one saved Team, get a standing, read your own
// fights. Entering is open from ARENA_MIN_TIER (Tier 4's boss beaten). Teams are only judged when the
// day's snapshot is taken (or when the player runs the same check themselves with POST /arena/check). ----
const arenaCheckLimiter = rateLimiter({ name: "arena_check", windowMs: 60_000, max: 6, message: "Too many team checks -- wait a minute" });
function arenaGate(req, res) {
  const user = get("SELECT tier FROM users WHERE id = ?", [req.userId]);
  if (!user || user.tier < ARENA_MIN_TIER) { res.status(403).json({ error: `The Arena opens at Tier ${ARENA_MIN_TIER}`, code: "arena_locked" }); return false; }
  return true;
}
app.get("/arena", requireAuth, requireFullAccount, (req, res) => {
  const user = get("SELECT tier FROM users WHERE id = ?", [req.userId]);
  ensureTeams(req.userId);
  const teams = all("SELECT * FROM teams WHERE user_id = ? ORDER BY id", [req.userId]).map((t) => describeTeam(t, parseMembers(t.members_json)));
  res.json({ unlocked: user.tier >= ARENA_MIN_TIER, minTier: ARENA_MIN_TIER, snapshotHourUtc: SNAPSHOT_HOUR_UTC, teams, ...arena.status(req.userId) });
});
app.put("/arena/team", requireAuth, requireFullAccount, (req, res) => {
  if (!arenaGate(req, res)) return;
  const teamId = Number((req.body || {}).teamId);
  if (!Number.isInteger(teamId) || !get("SELECT id FROM teams WHERE id = ? AND user_id = ?", [teamId, req.userId])) return res.status(404).json({ error: "Team not found" });
  // A team is only let in once it passes validation (the same check the daily lock-in makes).
  const verdict = arena.checkTeam(req.userId, teamId);
  if (!verdict.ok) return res.status(400).json({ error: "That team didn't pass validation, so it wasn't entered", code: "arena_team_invalid", problem: verdict.problem });
  run("INSERT INTO arena_entries (user_id, team_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET team_id = excluded.team_id", [req.userId, teamId]);
  res.json(arena.status(req.userId));
});
// The player has opened their results for `day` (clears the "new results" notification).
app.post("/arena/seen", requireAuth, requireFullAccount, (req, res) => {
  const day = (req.body || {}).day;
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return res.status(400).json({ error: "day must be a date like 2026-10-05" });
  arena.markSeen(req.userId, day);
  res.json({ ok: true });
});
app.delete("/arena/team", requireAuth, requireFullAccount, (req, res) => {
  run("DELETE FROM arena_entries WHERE user_id = ?", [req.userId]);
  res.json(arena.status(req.userId));
});
// The same check the snapshot makes, on the arena team as it stands right now.
app.post("/arena/check", requireAuth, requireFullAccount, arenaCheckLimiter, (req, res) => {
  if (!arenaGate(req, res)) return;
  const entry = get("SELECT team_id FROM arena_entries WHERE user_id = ?", [req.userId]);
  if (!entry) return res.status(400).json({ error: "Pick an arena team first" });
  res.json({ result: arena.checkTeam(req.userId, entry.team_id) });
});
app.get("/arena/leaderboard", requireAuth, (req, res) => res.json(arena.leaderboard(req.userId, 100)));
app.get("/arena/fights", requireAuth, requireFullAccount, (req, res) => res.json({ fights: arena.history(req.userId), keepDays: ARENA_REPLAY_KEEP_DAYS }));
app.get("/arena/fights/:id", requireAuth, requireFullAccount, (req, res) => {
  const lean = arena.replayLean(req.userId, Number(req.params.id));
  if (!lean) return res.status(404).json({ error: "That fight isn't available (it may have been cleared)" });
  sendExpandedBattle(req, res, {}, lean);
});

// ---- Account settings: password change only for now -- verifies the current password before
// accepting a new one, same hashing helpers signup/login already use. ----
app.post("/account/password", requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!newPassword || typeof newPassword !== "string" || newPassword.length < 6) return res.status(400).json({ error: "New password must be at least 6 characters" });

  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  if (!(await verifyPassword(currentPassword || "", user.password_hash, user.password_salt))) {
    return res.status(401).json({ error: "Current password is incorrect" });
  }

  const { hash, salt } = await hashPassword(newPassword);
  // Bumping token_version logs out every other session (see auth.js's requireAuth) -- the point of
  // changing a password is usually that someone else might have access. This session gets a fresh
  // token at the new version so the person changing it stays logged in.
  run("UPDATE users SET password_hash = ?, password_salt = ?, token_version = token_version + 1 WHERE id = ?", [hash, salt, req.userId]);
  const { token_version } = get("SELECT token_version FROM users WHERE id = ?", [req.userId]);
  res.json({ ok: true, token: signLoginToken(req.userId, token_version) });
});

// Right-to-erasure: fully deletes a user's own account and every row that's exclusively theirs.
// Requires the real password (not just a valid session token) since this is maximally
// destructive and irreversible -- a stolen/leaked token alone shouldn't be enough.
//
// market_trades is deliberately ANONYMIZED, not deleted. Unlike characters/battles/
// chat_messages/market_orders (all exclusively this user's own data), a trade row can also
// belong to a DIFFERENT real user (the counterparty) -- deleting it would erase their legitimate
// trade history as a side effect of this user's own deletion request, which isn't what "erase my
// data" should mean. node:sqlite enforces foreign keys, so this isn't optional bookkeeping: the
// user_id/order_id references have to be explicitly nulled out BEFORE the underlying rows are
// deleted, or the DELETEs below fail outright with a foreign key violation. What's left behind is
// an anonymous transactional fact (this token_type/price/quantity traded at this time) with no
// path back to who was on either side of it.
// Erases one account (see the comment above for what's deleted vs. anonymized). Shared by a
// player's own deletion request and the unplayed-guest cleanup below.
function deleteAccountData(userId) {
  // A live duel has to end BEFORE the account goes: finishing it saves a battle row for both
  // players, which fails its foreign key once this user is gone (and did, crashing the duel's
  // finish). Forfeiting now records it normally; the opponent's copy is then unlinked below.
  if (duelBattles.activeFor(userId)) duelBattles.forfeit(userId);
  for (const c of [...duelChallenges.incomingFor(userId), ...duelChallenges.outgoingFor(userId)]) duelChallenges.remove(c.id);

  const goneChatIds = all("SELECT id FROM chat_messages WHERE user_id = ? OR subject_a_id = ? OR subject_b_id = ?", [userId, userId, userId]).map((r) => r.id);
  transaction(() => {
    // The daily Arena (arena.js): entry, rating, check result, frozen teams and every fight they were in. Those fights
    // hold both players' names inside the stored replay, so they go for the opponent too (replays are kept only a few days).
    run("DELETE FROM arena_entries WHERE user_id = ?", [userId]);
    run("DELETE FROM arena_ratings WHERE user_id = ?", [userId]);
    run("DELETE FROM arena_checks WHERE user_id = ?", [userId]);
    run("DELETE FROM arena_seen WHERE user_id = ?", [userId]);
    run("DELETE FROM arena_snapshots WHERE user_id = ?", [userId]);
    run("DELETE FROM arena_fights WHERE a_user_id = ? OR b_user_id = ?", [userId, userId]);
    run("DELETE FROM automation_days WHERE user_id = ?", [userId]);
    run("DELETE FROM ladder_streaks WHERE user_id = ?", [userId]);
    run("DELETE FROM boss_clears WHERE user_id = ?", [userId]);
    run("DELETE FROM teams WHERE user_id = ?", [userId]);
    run("DELETE FROM characters WHERE user_id = ?", [userId]);
    run("DELETE FROM battles WHERE user_id = ?", [userId]);
    // The OTHER player's copy of a duel (see saveDuelBattle) is their history, not ours -- kept,
    // like market_trades, but unlinked from this account (or the users DELETE below fails its FK).
    // Its replay names this account (the right side; each row's owner is always "L"), so the name goes first, the
    // same way a trade's counterparty becomes 'deleted account'.
    run(`UPDATE battles SET turn_log_json = json_set(turn_log_json, '$.rightName', 'deleted account',
           '$.title', json_extract(turn_log_json, '$.leftName') || ' vs deleted account') WHERE opponent_user_id = ?`, [userId]);
    run("UPDATE battles SET opponent_user_id = NULL WHERE opponent_user_id = ?", [userId]);
    run("DELETE FROM chat_messages WHERE user_id = ?", [userId]);
    // System announcements (duel results) name this user in event_json, so they go too.
    run("DELETE FROM chat_messages WHERE subject_a_id = ? OR subject_b_id = ?", [userId, userId]);
    run("UPDATE market_trades SET buyer_id = NULL WHERE buyer_id = ?", [userId]);
    run("UPDATE market_trades SET seller_id = NULL WHERE seller_id = ?", [userId]);
    run("UPDATE market_trades SET buy_order_id = NULL WHERE buy_order_id IN (SELECT id FROM market_orders WHERE user_id = ?)", [userId]);
    run("UPDATE market_trades SET sell_order_id = NULL WHERE sell_order_id IN (SELECT id FROM market_orders WHERE user_id = ?)", [userId]);
    run("DELETE FROM market_orders WHERE user_id = ?", [userId]);
    run("DELETE FROM users WHERE id = ?", [userId]);
  });
  if (goneChatIds.length) noteChatRemovals(goneChatIds);
}

app.post("/account/delete", requireAuth, async (req, res) => {
  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  // A guest has no password to confirm with (its random one is never shown), so the page's own
  // confirm step is the check there.
  if (!user.is_guest && !(await verifyPassword(req.body && req.body.password || "", user.password_hash, user.password_salt))) {
    return res.status(401).json({ error: "Password is incorrect" });
  }
  deleteAccountData(req.userId);
  diag.count("account.deleted");
  res.json({ ok: true });
});

// Guests nobody has played for GUEST_MAX_IDLE_MS are deleted -- at boot, then hourly. last_active_at
// is kept fresh by requireAuth on every visit, so only abandoned guests ever match.
function cleanupIdleGuests() {
  const cutoff = new Date(Date.now() - GUEST_MAX_IDLE_MS).toISOString();
  const stale = all("SELECT id FROM users WHERE is_guest = 1 AND (last_active_at IS NULL OR last_active_at < ?)", [cutoff]);
  for (const { id } of stale) {
    try { deleteAccountData(id); } catch (e) { console.error(`Guest cleanup failed for user ${id}:`, e); }
  }
  if (stale.length) { console.log(`Guest cleanup: deleted ${stale.length} idle guest account(s)`); diag.count("account.guest_expired", stale.length); }
  return stale.length;
}
cleanupIdleGuests();
setInterval(cleanupIdleGuests, 60 * 60_000).unref();

// ---- Dev tools: a convenience for testing the cooldown ring without waiting out the real clock
// or hand-editing the DB. Off by default in production (NODE_ENV=production) -- this exists
// purely to skip the pacing the whole ring/queue system (see ladder-streak-system-spec.md) is
// built to enforce, so it must never be reachable once real players are involved. `devToolsEnabled`
// is surfaced on /me so the frontend only shows the control when the server will actually honor it. ----
//
// Also only ever honored for a request made on this machine itself (isExemptLocalCaller: loopback
// with no Cloudflare header) -- local scripts like tools/playbot.js and tools/loadtest.js, or a
// browser on localhost. Real players always arrive through the Cloudflare Tunnel, which always
// sets cf-connecting-ip, so even a live server accidentally started without NODE_ENV=production
// won't let anyone on the internet skip their cooldown from the console.
const DEV_TOOLS_ENABLED = process.env.NODE_ENV !== "production";
function devToolsAllowed(req) { return DEV_TOOLS_ENABLED && isExemptLocalCaller(req); }
// Runs the idle-guest cleanup now instead of on its hourly timer (tests/guest_test.js).
app.post("/dev/cleanup-guests", (req, res) => {
  if (!devToolsAllowed(req)) return res.status(403).json({ error: "Dev tools are disabled (production, or not a local request)" });
  res.json({ deleted: cleanupIdleGuests() });
});
app.post("/dev/reset-cooldown", requireAuth, (req, res) => {
  if (!devToolsAllowed(req)) return res.status(403).json({ error: "Dev tools are disabled (production, or not a local request)" });
  run("DELETE FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  run("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL WHERE id = ?", [req.userId]);
  res.json({ ok: true });
});

// Catches anything a route didn't handle itself -- a synchronous throw, or (Express 5, unlike 4,
// does this automatically) a rejected promise from an async handler. Must be registered after
// every other app.use/app.get/app.post. Without this, an unexpected error's default handling
// depends on Express's own defaults rather than a choice made here; with it, the client always
// gets a clean JSON 500 (never a raw stack trace) and the /admin dashboard gets a record of it.
app.use((err, req, res, next) => {
  // A client error raised before any route ran -- above all express.json() rejecting a body that
  // isn't valid JSON (or a body that's too large) -- carries its own 4xx status. That's bad input,
  // not a server bug: answer it as such, and keep it out of the error log/admin dashboard.
  const status = err.status || err.statusCode;
  if (status >= 400 && status < 500) {
    if (res.headersSent) return next(err);
    return res.status(status).json({ error: err.type === "entity.parse.failed" ? "Request body must be valid JSON" : "Invalid request" });
  }
  console.error(`Unhandled error on ${req.method} ${req.path}:`, err);
  recordError(err, req);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: "Something went wrong on our end" });
});

const PORT = process.env.PORT || 3001;
// Loopback only by default. Real traffic arrives through the Cloudflare Tunnel (cloudflared on this
// same machine forwards tenfold.nexus to localhost:3001), so nothing outside this PC needs to reach
// the port directly -- and if something could, it would bypass Cloudflare entirely and could send
// its own fake cf-connecting-ip header on every request to dodge the rate limiter above (including
// the login-guessing limit). Both IPv4 and IPv6 loopback, since "localhost" can resolve to either.
// Set HOST (e.g. HOST=0.0.0.0) only if you deliberately need LAN/direct access.
const HOSTS = process.env.HOST ? [process.env.HOST] : ["127.0.0.1", "::1"];
// Fills in battles.left_team/right_team (the history list's lineups, see GET /battles) for every row
// saved before those columns existed, in chunks of CHUNK per transaction. Runs once at boot, before
// the server listens -- during a deploy that's while the gateway is showing "Updating" -- so no
// player's first history list afterwards has to read old turn logs. A no-op once everything has them.
function backfillBattleSummaries() {
  const CHUNK = 500;
  const startedAt = Date.now();
  let filled = 0;
  for (;;) {
    const rows = all("SELECT id, turn_log_json FROM battles WHERE left_team IS NULL OR right_team IS NULL LIMIT ?", [CHUNK]);
    if (!rows.length) break;
    transaction(() => {
      for (const r of rows) {
        // A row that can't be read must never stop the server from starting: it gets empty lineups.
        let summary = { leftTeam: [], rightTeam: [] };
        try { summary = summarizeLeanTeams(JSON.parse(r.turn_log_json)); } catch (err) { console.warn(`[boot] battle ${r.id}: unreadable turn log (${err.message})`); }
        run("UPDATE battles SET left_team = ?, right_team = ? WHERE id = ?", [JSON.stringify(summary.leftTeam), JSON.stringify(summary.rightTeam), r.id]);
      }
    });
    filled += rows.length;
  }
  if (filled) console.log(`[boot] Stored history summaries for ${filled} older battles in ${Date.now() - startedAt}ms`);
}

if (require.main === module) {
  backfillBattleSummaries();
  // Rolling health logs, probes and gameplay totals (diagnostics.js). The minute snapshot's fields:
  let prev = { req: 0, sql: 0, catchupMs: 0, arenaMs: 0, rings: 0, s4: 0, s5: 0 };
  diag.start({
    get, run, transaction, dbPath: DB_PATH,
    snapshot: () => {
      const cur = { req: metrics.requestCount, sql: sqlClock.totalMs, catchupMs: diag.clocks.catchupMs, arenaMs: diag.clocks.arenaMs, rings: catchupRingsSimulated, s4: metrics.statusCounts["4xx"], s5: metrics.statusCounts["5xx"] };
      const active5min = get("SELECT COUNT(*) n FROM users WHERE last_active_at >= ?", [new Date(Date.now() - 5 * 60_000).toISOString()]).n;
      diag.gaugeMax("players.most_active_at_once_5min", active5min);
      const snap = {
        requests: cur.req - prev.req, s4xx: cur.s4 - prev.s4, s5xx: cur.s5 - prev.s5, sqlMs: Math.round(cur.sql - prev.sql),
        catchupFights: cur.rings - prev.rings, catchupMs: Math.round(cur.catchupMs - prev.catchupMs), arenaMs: Math.round(cur.arenaMs - prev.arenaMs),
        inFlight: inFlightRequests, active5min, walMb: collectDbStats().walSizeMb,
      };
      prev = cur;
      return snap;
    },
  });
  // Economy and population gauges for the day, every 10 minutes (the latest value per day is kept).
  const economyGauges = () => {
    const e = get("SELECT COUNT(*) AS players, SUM(coin) AS coin, SUM(magic_tokens) AS magic, SUM(melee_tokens) AS melee, SUM(ranged_tokens) AS ranged FROM users WHERE is_guest = 0");
    diag.gauge("players.accounts", e.players); diag.gauge("econ.coin", e.coin || 0);
    diag.gauge("econ.magic_tokens", e.magic || 0); diag.gauge("econ.melee_tokens", e.melee || 0); diag.gauge("econ.ranged_tokens", e.ranged || 0);
    diag.gauge("players.active_24h", get("SELECT COUNT(*) n FROM users WHERE last_active_at >= ?", [new Date(Date.now() - 86_400_000).toISOString()]).n);
    diag.gauge("market.open_orders", get("SELECT COUNT(*) n FROM market_orders WHERE status = 'open'").n);
  };
  economyGauges();
  setInterval(economyGauges, 10 * 60_000).unref();
  // WAL checkpoints on their own thread, off the request path (see db.js).
  const checkpointWorker = startBackgroundCheckpoints();
  const servers = HOSTS.map((host) => {
    const s = app.listen(PORT, host, () => console.log(`Server listening on ${host.includes(":") ? `[${host}]` : host}:${PORT}`));
    // A machine with IPv6 disabled can't bind ::1 -- that's fine as long as IPv4 loopback works.
    s.on("error", (err) => {
      if (host === "::1" && HOSTS.length > 1 && (err.code === "EADDRNOTAVAIL" || err.code === "EAFNOSUPPORT")) {
        console.warn(`[listen] Skipping ${host}: ${err.code}`);
        return;
      }
      throw err;
    });
    return s;
  });
  const server = { close(cb) { let left = servers.length; servers.forEach((s) => s.close(() => { if (--left === 0) cb(); })); } };
  // Graceful shutdown: pm2 sends SIGTERM on `pm2 stop`/restart/reload, and SIGINT is plain
  // Ctrl+C -- without handling these, a restart just kills whatever requests happen to be
  // in-flight mid-response instead of letting them finish. server.close() stops accepting NEW
  // connections and waits for in-flight ones; the timeout below is a backstop against an
  // idle keep-alive connection holding the process open indefinitely and hanging a deploy.
  function shutdown(signal) {
    console.log(`${signal} received -- closing server`);
    server.close(async () => {
      try { if (automation) automation.flush(); } catch { /* best effort */ }
      diag.stop(); // writes the buffered log lines and gameplay totals before the database closes
      await checkpointWorker.terminate(); // so the final checkpoint below never waits on its connection
      // Folds the WAL file back into game.db (see db.js's own PRAGMA journal_mode comment) so a
      // clean stop always leaves one self-contained file on disk, not state split across two.
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  }
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  // On Windows a process can't receive SIGINT/SIGTERM -- sending one just kills it, so none of the
  // above would ever run under pm2. With shutdown_with_message (ecosystem.config.js), pm2 sends this
  // message instead, and the stop is graceful there too.
  process.on("message", (msg) => { if (msg === "shutdown") shutdown("pm2 shutdown message"); });
}
module.exports = { app };
