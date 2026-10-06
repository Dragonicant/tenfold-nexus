// Server diagnostics that outlive a restart, for /admin's health report (GET /admin/health-report):
//
//   - A rolling event log, one file per day (logs/health-YYYY-MM-DD.ndjson, kept KEEP_LOG_DAYS days):
//     a snapshot every minute, plus every stall, slow request, catch-up pass, slow disk probe, long GC
//     pause, browser error and admin action as it happens. Deploys and crashes wipe everything held in
//     memory; these files are what lets a report cover the days before the last restart.
//   - Clocks that explain a stall: time spent in garbage collection, in the offline catch-up's fights
//     and (db.js's sqlClock) in SQLite. index.js's stall monitor diffs them across each frozen stretch.
//   - Disk probes: a timed raw read of game.db (and a timed small write+fsync) every few minutes,
//     outside SQLite, so "the disk is slow" is measured rather than inferred.
//   - Daily gameplay totals (daily_stats table): fights and wins per campaign level / Ascension
//     bracket / ladder / coin ladder, moves used, tiers reached, accounts, logins, market activity, and
//     economy gauges. Aggregate counts only -- they survive the per-player battle pruning.
//
// Nothing here stores a username, chat text, password or token: players appear as numeric ids.
// Log writes are buffered and flushed asynchronously, so none of this ever waits on the disk inside
// a request.
const fs = require("fs");
const path = require("path");
const { PerformanceObserver, monitorEventLoopDelay } = require("perf_hooks");

// TENFOLD_LOG_DIR: a throwaway test server's own log folder (tools/test_server_fresh.js); ignored in production.
const LOG_DIR = process.env.TENFOLD_LOG_DIR && process.env.NODE_ENV !== "production" ? path.resolve(process.env.TENFOLD_LOG_DIR) : path.join(__dirname, "logs");
const KEEP_LOG_DAYS = 14;
const LOG_FLUSH_MS = 5_000;
const STATS_FLUSH_MS = 60_000;
const SNAPSHOT_MS = 60_000;
const DISK_READ_PROBE_MS = 2 * 60_000, DISK_WRITE_PROBE_MS = 10 * 60_000, SLOW_DISK_MS = 100;
const LONG_GC_MS = 50;
const MAX_CLIENT_ERRORS = 100;

const clocks = { gcMs: 0, catchupMs: 0, arenaMs: 0 }; // arenaMs: time in the Arena worker (index.js)
const gc = { count: 0, totalMs: 0, maxMs: 0 }; // since the last snapshot
const disk = { lastReadMs: null, lastWriteMs: null, maxReadMs: 0, maxWriteMs: 0 }; // max* since the last snapshot
const clientErrors = []; // newest first, in memory for the admin page (the log file keeps them all)

let db = null; // { get, run, transaction } from db.js
let dbPath = null;
let snapshotSource = () => ({});

// ---------- the event log ----------
let pending = [];
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const logFile = (day) => path.join(LOG_DIR, `health-${day}.ndjson`);
function event(type, data = {}) {
  pending.push(JSON.stringify({ t: Date.now(), type, ...data }));
}
// Writes buffered lines to their day's file. Async normally; `sync` for shutdown and the report.
function flushLog(sync = false) {
  if (!pending.length) return;
  const lines = pending; pending = [];
  const byDay = new Map();
  for (const line of lines) {
    const day = dayOf(JSON.parse(line).t);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(line);
  }
  for (const [day, dayLines] of byDay) {
    const text = dayLines.join("\n") + "\n";
    if (sync) { try { fs.appendFileSync(logFile(day), text); } catch (e) { console.error("[diagnostics] log write failed:", e.message); } }
    else fs.promises.appendFile(logFile(day), text).catch((e) => console.error("[diagnostics] log write failed:", e.message));
  }
}
function pruneOldLogs() {
  const cutoff = dayOf(Date.now() - KEEP_LOG_DAYS * 86_400_000);
  for (const f of fs.readdirSync(LOG_DIR)) {
    const m = /^health-(\d{4}-\d{2}-\d{2})\.ndjson$/.exec(f);
    if (m && m[1] < cutoff) { try { fs.unlinkSync(path.join(LOG_DIR, f)); } catch { /* next time */ } }
  }
}
// Every event from the last `days` days (today included), oldest first. Read only by the report.
function readRecentEvents(days) {
  flushLog(true);
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const file = logFile(dayOf(Date.now() - i * 86_400_000));
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      try { out.push(JSON.parse(line)); } catch { /* a line cut short by a crash */ }
    }
  }
  return out;
}

// ---------- daily gameplay totals ----------
// Held in memory and written to daily_stats once a minute (and at shutdown / on a report), so a
// fight costs a Map update, not a database write. op: "add" sums, "set" keeps the latest, "max" the highest.
const pendingStats = new Map(); // `${day}|${key}` -> { day, key, op, value }
function stat(key, value = 1, op = "add") {
  const day = dayOf(Date.now());
  const id = `${day}|${key}`;
  const cur = pendingStats.get(id);
  if (!cur) pendingStats.set(id, { day, key, op, value });
  else if (op === "add") cur.value += value;
  else if (op === "max") cur.value = Math.max(cur.value, value);
  else cur.value = value;
}
const count = (key, n = 1) => stat(key, n, "add");
const gauge = (key, value) => stat(key, value, "set");
const gaugeMax = (key, value) => stat(key, value, "max");
function flushStats() {
  if (!db || !pendingStats.size) return;
  const rows = [...pendingStats.values()];
  pendingStats.clear();
  const SQL = {
    add: "INSERT INTO daily_stats (day, key, value) VALUES (?, ?, ?) ON CONFLICT(day, key) DO UPDATE SET value = value + excluded.value",
    set: "INSERT INTO daily_stats (day, key, value) VALUES (?, ?, ?) ON CONFLICT(day, key) DO UPDATE SET value = excluded.value",
    max: "INSERT INTO daily_stats (day, key, value) VALUES (?, ?, ?) ON CONFLICT(day, key) DO UPDATE SET value = MAX(value, excluded.value)",
  };
  try {
    db.transaction(() => { for (const r of rows) db.run(SQL[r.op], [r.day, r.key, Math.round(r.value)]); });
  } catch (e) { console.error("[diagnostics] stats flush failed:", e.message); }
}

// Everything a finished battle says about how the game is being played -- called from saveBattle for
// every fight (campaign, Ascension, ladders, coin ladders, duels, spars; live, manual or catch-up).
function noteBattle(kind, ref, winner, lean) {
  const won = winner === "L";
  const both = (key) => { count(`${key}.fights`); if (won) count(`${key}.wins`); };
  let m;
  if (kind === "campaign" && (m = /^tier(\d+)_level(\d+)$/.exec(ref || ""))) {
    const tier = +m[1], level = +m[2];
    if (tier <= 10) both(`campaign.t${tier}.l${level}`);
    else { const lo = Math.floor((level - 1) / 10) * 10 + 1; both(`ascension.s${lo}-${lo + 9}`); }
  } else if ((m = /^ladder_(\w+)_streak$/.exec(kind)) && /^tier(\d+)/.test(ref || "")) {
    both(`ladder.${m[1]}.t${/^tier(\d+)/.exec(ref)[1]}`);
  } else if ((m = /^coin_(\w+)$/.exec(kind)) && /^tier(\d+)/.test(ref || "")) {
    both(`coinladder.${m[1]}.t${/^tier(\d+)/.exec(ref)[1]}`);
  } else if (kind === "pvp_user") {
    count("duel.rows"); // two rows (one per player) per duel
  } else {
    both(`other.${kind}`);
  }
  // Moves used, player side (L) and opponent side (R). Switches aren't moves.
  for (const e of (lean && lean.actionLog) || []) {
    if (typeof e.a === "string" && !e.a.startsWith("switch_")) count(`move.player.${e.a}`);
    if (typeof e.b === "string" && !e.b.startsWith("switch_")) count(`move.opponent.${e.b}`);
  }
}

// ---------- probes ----------
let readHandle = null;
async function probeDiskRead() {
  try {
    if (!readHandle) readHandle = await fs.promises.open(dbPath, "r");
    const { size } = await readHandle.stat();
    const pages = Math.max(1, Math.floor(size / 4096));
    const buf = Buffer.alloc(4096);
    const t = process.hrtime.bigint();
    await readHandle.read(buf, 0, 4096, Math.floor(Math.random() * pages) * 4096);
    const ms = Number(process.hrtime.bigint() - t) / 1e6;
    disk.lastReadMs = +ms.toFixed(2); disk.maxReadMs = Math.max(disk.maxReadMs, ms);
    if (ms >= SLOW_DISK_MS) event("disk-slow", { op: "read", ms: Math.round(ms) });
  } catch (e) {
    readHandle = null;
    event("disk-probe-failed", { op: "read", error: e.message });
  }
}
async function probeDiskWrite() {
  const file = path.join(LOG_DIR, ".disk-probe");
  try {
    const t = process.hrtime.bigint();
    const h = await fs.promises.open(file, "w");
    await h.write(Buffer.alloc(4096, 1), 0, 4096, 0);
    await h.sync();
    await h.close();
    const ms = Number(process.hrtime.bigint() - t) / 1e6;
    disk.lastWriteMs = +ms.toFixed(2); disk.maxWriteMs = Math.max(disk.maxWriteMs, ms);
    if (ms >= SLOW_DISK_MS) event("disk-slow", { op: "write+fsync", ms: Math.round(ms) });
  } catch (e) {
    event("disk-probe-failed", { op: "write", error: e.message });
  }
}

// ---------- browser errors ----------
function recordClientError(entry) {
  clientErrors.unshift(entry);
  if (clientErrors.length > MAX_CLIENT_ERRORS) clientErrors.pop();
  event("client-error", entry);
  count("client_errors");
}

// ---------- start / stop ----------
// deps: { get, run, transaction } from db.js, dbPath (game.db), snapshot: () => fields for the minute snapshot.
function start(deps) {
  db = deps; dbPath = deps.dbPath; snapshotSource = deps.snapshot || snapshotSource;
  fs.mkdirSync(LOG_DIR, { recursive: true });
  pruneOldLogs();
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      clocks.gcMs += e.duration;
      gc.count++; gc.totalMs += e.duration; gc.maxMs = Math.max(gc.maxMs, e.duration);
      if (e.duration >= LONG_GC_MS) event("gc-long", { ms: Math.round(e.duration), kind: e.detail && e.detail.kind });
    }
  }).observe({ entryTypes: ["gc"] });
  // Event-loop delay over each minute (reset every snapshot), next to the since-boot one in index.js.
  const minuteDelay = monitorEventLoopDelay({ resolution: 20 });
  minuteDelay.enable();
  event("server-start", { pid: process.pid, node: process.version });
  setInterval(() => flushLog(), LOG_FLUSH_MS).unref();
  setInterval(() => flushStats(), STATS_FLUSH_MS).unref();
  setInterval(() => { probeDiskRead(); }, DISK_READ_PROBE_MS).unref();
  setInterval(() => { probeDiskWrite(); }, DISK_WRITE_PROBE_MS).unref();
  setInterval(() => pruneOldLogs(), 6 * 3600_000).unref();
  probeDiskRead(); probeDiskWrite();
  setInterval(() => {
    let extra = {};
    try { extra = snapshotSource(); } catch (e) { extra = { snapshotError: e.message }; }
    event("snapshot", {
      ...extra,
      loopP99Ms: +(minuteDelay.percentile(99) / 1e6).toFixed(1), loopMaxMs: +(minuteDelay.max / 1e6).toFixed(1),
      gcCount: gc.count, gcMs: Math.round(gc.totalMs), gcMaxMs: Math.round(gc.maxMs),
      diskReadMs: disk.lastReadMs, diskReadMaxMs: +disk.maxReadMs.toFixed(1), diskWriteMs: disk.lastWriteMs, diskWriteMaxMs: +disk.maxWriteMs.toFixed(1),
      rssMb: Math.round(process.memoryUsage().rss / 1048576), heapMb: Math.round(process.memoryUsage().heapUsed / 1048576),
    });
    minuteDelay.reset();
    gc.count = 0; gc.totalMs = 0; gc.maxMs = 0; disk.maxReadMs = 0; disk.maxWriteMs = 0;
  }, SNAPSHOT_MS).unref();
}
// Called on a clean shutdown, before the database closes: nothing buffered is lost.
function stop() {
  event("server-stop", { pid: process.pid });
  flushStats();
  flushLog(true);
}

module.exports = {
  start, stop, event, flushLog, flushStats, readRecentEvents, count, gauge, gaugeMax, noteBattle,
  recordClientError, clientErrors, clocks, disk, LOG_DIR, KEEP_LOG_DAYS,
};
