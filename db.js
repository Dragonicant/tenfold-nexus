// Thin wrapper around node:sqlite. Kept deliberately small and free of node:sqlite-specific
// query patterns beyond this one file, so swapping to a real driver later means rewriting this
// module only, not anything that calls it.
const { DatabaseSync } = require("node:sqlite");
const fs = require("fs");
const path = require("path");

// TENFOLD_DB_PATH points a throwaway test server (and the suites that read its database) at another file -- see
// tools/test_server_fresh.js. Ignored in production, which always uses its own game.db.
const DB_PATH = process.env.TENFOLD_DB_PATH && process.env.NODE_ENV !== "production"
  ? path.resolve(process.env.TENFOLD_DB_PATH)
  : path.join(__dirname, "game.db");
const db = new DatabaseSync(DB_PATH);
// WAL lets readers and a writer proceed concurrently instead of serializing on a single exclusive
// lock (the default rollback journal); busy_timeout makes a writer that still collides with
// another one retry for up to 5s instead of failing instantly with "database is locked". Surfaced
// by the cooldown-ring polling (every request settles the account, which can write) landing
// several times a second per open tab -- without this, concurrent requests from just one active
// player, let alone several, could intermittently 500 on an ordinary write.
db.exec("PRAGMA journal_mode = WAL");
// NORMAL is the standard pairing with WAL: commits no longer wait for the disk to flush (the WAL is
// synced at checkpoints instead). The default, FULL, fsync'd every write -- on this Windows host a
// single INSERT sometimes took hundreds of ms, and since the server is single-threaded, every player
// waited. Trade-off: a power cut or OS crash can lose the last moments of writes (never corrupts the
// database); a server crash or restart loses nothing.
db.exec("PRAGMA synchronous = NORMAL");
// When the WAL restarts after a full checkpoint, trim its file back to this size instead of keeping
// whatever it once grew to (it only ever reuses space otherwise).
db.exec("PRAGMA journal_size_limit = 8388608");
db.exec("PRAGMA busy_timeout = 5000");
// SQLite's own page cache, per connection. The default is ~2 MB, which on a database this size means
// almost every read of anything not touched in the last few seconds goes back to the file -- and on
// this host, after a quiet spell Windows has often dropped the file from ITS cache too, so those
// reads hit the disk cold. 32 MB keeps the busy tables and indexes in memory.
db.exec("PRAGMA cache_size = -32000");
db.exec(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"));

// One-time migration for databases created before market_trades' FK columns were made nullable
// (CREATE TABLE IF NOT EXISTS above is a no-op on an existing table, so an already-running dev
// database needs this explicitly). SQLite can't ALTER a column's NOT NULL directly -- the
// standard approach is recreate-and-copy. Idempotent: does nothing once already migrated, so
// it's safe to leave running on every startup rather than needing to be remembered and removed.
// arena_fights gained per-fight rating deltas after the table first shipped to dev databases.
(function migrateArenaFightDeltas() {
  const cols = db.prepare("PRAGMA table_info(arena_fights)").all();
  if (!cols.length || cols.some((c) => c.name === "delta_a")) return;
  db.exec("ALTER TABLE arena_fights ADD COLUMN delta_a REAL; ALTER TABLE arena_fights ADD COLUMN delta_b REAL;");
})();

// arena_days gained skipped_json after the table first shipped to dev databases.
(function migrateArenaDaySkipped() {
  const cols = db.prepare("PRAGMA table_info(arena_days)").all();
  if (!cols.length || cols.some((c) => c.name === "skipped_json")) return;
  db.exec("ALTER TABLE arena_days ADD COLUMN skipped_json TEXT");
})();

(function migrateMarketTradesNullableForeignKeys() {
  const cols = db.prepare("PRAGMA table_info(market_trades)").all();
  const buyerCol = cols.find((c) => c.name === "buyer_id");
  if (!buyerCol || buyerCol.notnull === 0) return;
  db.exec(`
    CREATE TABLE market_trades_migrated (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_type TEXT NOT NULL,
      price INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      buy_order_id INTEGER REFERENCES market_orders(id),
      sell_order_id INTEGER REFERENCES market_orders(id),
      buyer_id INTEGER REFERENCES users(id),
      seller_id INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO market_trades_migrated SELECT * FROM market_trades;
    DROP TABLE market_trades;
    ALTER TABLE market_trades_migrated RENAME TO market_trades;
  `);
})();

// One-time migration for chat_messages created before system announcements existed (see
// schema.sql): user_id goes from NOT NULL to nullable, which -- same as market_trades above --
// needs recreate-and-copy, and the three announcement columns come along for the ride.
(function migrateChatSystemMessages() {
  const cols = db.prepare("PRAGMA table_info(chat_messages)").all();
  if (cols.some((c) => c.name === "event_json")) return;
  db.exec(`
    CREATE TABLE chat_messages_migrated (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      username TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      event_json TEXT,
      subject_a_id INTEGER REFERENCES users(id),
      subject_b_id INTEGER REFERENCES users(id)
    );
    INSERT INTO chat_messages_migrated (id, user_id, username, body, created_at)
      SELECT id, user_id, username, body, created_at FROM chat_messages;
    DROP TABLE chat_messages;
    ALTER TABLE chat_messages_migrated RENAME TO chat_messages;
  `);
})();

// One-time migration adding the Tier 1 early-game-track columns to `users` (see schema.sql) --
// plain ADD COLUMN works fine here (unlike the NOT NULL change above, these are new nullable/
// defaulted columns), still guarded so it's a no-op once already applied.
(function migrateUsersEarlyTrackColumns() {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  if (!cols.some((c) => c.name === "early_track_starter_aff")) {
    db.exec("ALTER TABLE users ADD COLUMN early_track_starter_aff TEXT");
  }
  if (!cols.some((c) => c.name === "early_track_teammates_granted")) {
    db.exec("ALTER TABLE users ADD COLUMN early_track_teammates_granted INTEGER NOT NULL DEFAULT 0");
  }
})();

// One-time migration adding character leveling columns (see schema.sql): users.
// campaign_levels_beaten (the lifetime counter that caps how high a character's own level can
// go) and characters.level itself.
(function migrateCharacterLevelColumns() {
  const userCols = db.prepare("PRAGMA table_info(users)").all();
  if (!userCols.some((c) => c.name === "campaign_levels_beaten")) {
    db.exec("ALTER TABLE users ADD COLUMN campaign_levels_beaten INTEGER NOT NULL DEFAULT 0");
  }
  const charCols = db.prepare("PRAGMA table_info(characters)").all();
  if (!charCols.some((c) => c.name === "level")) {
    db.exec("ALTER TABLE characters ADD COLUMN level INTEGER NOT NULL DEFAULT 1");
  }
})();

// Player-chosen character names: a nullable column, plain ADD COLUMN is safe (see schema.sql).
(function migrateCharacterName() {
  const cols = db.prepare("PRAGMA table_info(characters)").all();
  if (!cols.some((c) => c.name === "name")) db.exec("ALTER TABLE characters ADD COLUMN name TEXT");
})();

// One-time migration adding the ladder streak policy columns to `users` (see schema.sql and
// game/ladderStreaks.js) -- new nullable/defaulted columns, plain ADD COLUMN is safe here.
(function migrateLadderStreakColumns() {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  const names = cols.map((c) => c.name);
  if (!names.includes("ladder_policy")) db.exec("ALTER TABLE users ADD COLUMN ladder_policy TEXT NOT NULL DEFAULT 'auto_bank'");
  if (!names.includes("ladder_policy_depth")) db.exec("ALTER TABLE users ADD COLUMN ladder_policy_depth INTEGER");
  if (!names.includes("unlocked_policy_tier")) db.exec("ALTER TABLE users ADD COLUMN unlocked_policy_tier INTEGER NOT NULL DEFAULT 0");
})();

// One-time migration replacing the ticks resource-counter columns with the cooldown-ring model
// (see schema.sql's comment on `cooldown_ends_at`/`queued_action_json`) -- there's no resource to
// carry over from the old columns, so this is a straight drop-and-add, not a data migration.
(function migrateTicksToCooldown() {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  const names = cols.map((c) => c.name);
  if (names.includes("ticks")) db.exec("ALTER TABLE users DROP COLUMN ticks");
  if (names.includes("ticks_updated_at")) db.exec("ALTER TABLE users DROP COLUMN ticks_updated_at");
  if (!names.includes("cooldown_ends_at")) db.exec("ALTER TABLE users ADD COLUMN cooldown_ends_at TEXT");
  if (!names.includes("queued_action_json")) db.exec("ALTER TABLE users ADD COLUMN queued_action_json TEXT");
  if (!names.includes("repeat_notice")) db.exec("ALTER TABLE users ADD COLUMN repeat_notice TEXT");
})();

// One-time migration adding the Tactics columns (see schema.sql and game/tactics.js):
// users.tactics_unlocks_json (account-wide purchases) and characters.tactics_json (each
// character's own rule list) -- new nullable columns, plain ADD COLUMN is safe here.
(function migrateTacticsColumns() {
  const userCols = db.prepare("PRAGMA table_info(users)").all();
  if (!userCols.some((c) => c.name === "tactics_unlocks_json")) {
    db.exec("ALTER TABLE users ADD COLUMN tactics_unlocks_json TEXT");
  }
  const charCols = db.prepare("PRAGMA table_info(characters)").all();
  if (!charCols.some((c) => c.name === "tactics_json")) {
    db.exec("ALTER TABLE characters ADD COLUMN tactics_json TEXT");
  }
})();

// One-time migration adding users.tutorials_seen (see schema.sql) -- a new nullable column,
// plain ADD COLUMN is safe here.
(function migrateTutorialsSeenColumn() {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  if (!cols.some((c) => c.name === "tutorials_seen")) {
    db.exec("ALTER TABLE users ADD COLUMN tutorials_seen TEXT");
  }
})();

// users.token_version (see schema.sql and auth.js's requireAuth): bumped to revoke every token
// signed before it. Existing accounts start at 0, matching tokens that predate the field.
(function migrateTokenVersionColumn() {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  if (!cols.some((c) => c.name === "token_version")) {
    db.exec("ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0");
  }
})();

// One-time migration adding users.ladder_tier (see schema.sql) -- a new nullable column, so a plain
// ADD COLUMN is safe, same as the migrations above.
// One-time migration adding users.last_active_at (see schema.sql). Existing players count as
// active "now", so the new offline limit can't stop anyone's repeat the moment this ships.
(function migrateLastActiveColumn() {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  if (cols.some((c) => c.name === "last_active_at")) return;
  db.exec("ALTER TABLE users ADD COLUMN last_active_at TEXT");
  // Best guess at when each player was last around: an idle-repeat player's ring end time only
  // moves when their account gets settled, which happens on their requests -- so a ring end in
  // the past marks when they left. Everyone else counts as active now.
  const now = new Date().toISOString();
  db.prepare("UPDATE users SET last_active_at = CASE WHEN cooldown_ends_at IS NOT NULL AND cooldown_ends_at < ? THEN cooldown_ends_at ELSE ? END").run(now, now);
})();

// One-time migration adding users.progress_reached_at (see schema.sql). Backfilled from each player's
// latest campaign WIN still in their battle history (history is capped at 100 battles), else signup.
(function migrateProgressReachedAt() {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  if (cols.some((c) => c.name === "progress_reached_at")) return;
  db.exec("ALTER TABLE users ADD COLUMN progress_reached_at TEXT");
  db.exec(`UPDATE users SET progress_reached_at = COALESCE(
    (SELECT replace(MAX(b.created_at), ' ', 'T') || 'Z' FROM battles b WHERE b.user_id = users.id AND b.opponent_kind = 'campaign' AND b.winner = 'L'),
    replace(created_at, ' ', 'T') || 'Z')`);
})();

// One-time migration adding users.must_rename / previous_username (see schema.sql) -- plain ADD COLUMNs.
(function migrateForcedRenameColumns() {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  if (!cols.some((c) => c.name === "must_rename")) db.exec("ALTER TABLE users ADD COLUMN must_rename INTEGER NOT NULL DEFAULT 0");
  if (!cols.some((c) => c.name === "previous_username")) db.exec("ALTER TABLE users ADD COLUMN previous_username TEXT");
})();

// One-time migration adding users.is_guest (see schema.sql) -- existing accounts are all real ones.
(function migrateIsGuestColumn() {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  if (!cols.some((c) => c.name === "is_guest")) db.exec("ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0");
})();

// One-time migration adding users.manual_coin_escrow (see schema.sql) -- nullable, plain ADD COLUMN.
(function migrateManualCoinEscrowColumn() {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  if (!cols.some((c) => c.name === "manual_coin_escrow")) db.exec("ALTER TABLE users ADD COLUMN manual_coin_escrow TEXT");
})();

(function migrateLadderTierColumn() {
  const cols = db.prepare("PRAGMA table_info(users)").all();
  if (!cols.some((c) => c.name === "ladder_tier")) db.exec("ALTER TABLE users ADD COLUMN ladder_tier INTEGER");
})();

// Benches any character whose slot_position isn't a whole number. POST /characters/:id/activate
// used to store whatever the request sent (0.5, "abc", even HTML); game/inputRules.js now rejects
// that, and this clears out anything saved before it did. Runs every boot; a no-op once clean.
db.exec("UPDATE characters SET slot_position = NULL WHERE slot_position IS NOT NULL AND typeof(slot_position) <> 'integer'");

// Past the Tier 10 boss the campaign is the Ascension: tier 11 forever, `level` counting steps (see
// game/tiers.js). Two short-lived builds counted on as tiers 12, 13, ... instead -- any row left there
// becomes the Ascension step with the same enemy level ((tier - 1) * 10 + level = 100 + step). Runs
// every boot; a no-op once clean.
db.exec("UPDATE users SET level = (tier - 11) * 10 + level, tier = 11 WHERE tier > 11");

// One-time migration adding battles.left_team / right_team (see schema.sql): the two lineups the
// history list shows, stored at save time so GET /battles never has to read every battle's full
// turn log. Rows saved before this get them filled in the first time they're listed (index.js).
(() => {
  const cols = db.prepare("PRAGMA table_info(battles)").all();
  if (!cols.some((c) => c.name === "left_team")) db.exec("ALTER TABLE battles ADD COLUMN left_team TEXT");
  if (!cols.some((c) => c.name === "right_team")) db.exec("ALTER TABLE battles ADD COLUMN right_team TEXT");
})();

// One-time migration adding battles.opponent_user_id (see schema.sql) -- a new nullable column,
// plain ADD COLUMN is safe here, same as every other migration above.
(function migrateBattlesOpponentUserIdColumn() {
  const cols = db.prepare("PRAGMA table_info(battles)").all();
  if (!cols.some((c) => c.name === "opponent_user_id")) {
    db.exec("ALTER TABLE battles ADD COLUMN opponent_user_id INTEGER REFERENCES users(id)");
  }
})();

// One-time backfill of boss_clears (see schema.sql) from boss wins already in `battles`, so accounts
// that beat bosses before the table existed still show a clear time in /admin. A campaign battle's
// opponent_ref is `tier{N}_level{L}` (index.js's saveBattle callers); the earliest winning level-10
// fight per tier is the first clear. INSERT OR IGNORE keeps it idempotent -- once a row exists
// (backfilled or recorded live) it's never touched again, so this is safe to run on every startup.
(function backfillBossClears() {
  db.exec(`
    INSERT OR IGNORE INTO boss_clears (user_id, tier, cleared_at)
    SELECT user_id, CAST(substr(opponent_ref, 5, instr(opponent_ref, '_') - 5) AS INTEGER), MIN(created_at)
    FROM battles
    WHERE opponent_kind = 'campaign' AND winner = 'L' AND opponent_ref LIKE 'tier%\\_level10' ESCAPE '\\'
    GROUP BY user_id, opponent_ref
  `);
})();

// db.prepare(sql) parses and query-plans the SQL text -- real CPU work, not just a lookup.
// Every call site in this project uses a small, fixed set of literal SQL strings (parameterized
// with `?`, never string-built from request data -- the closest thing to an exception is a
// column name interpolated from a fixed lookup table, e.g. LADDER_TOKEN_COLUMN, never from user
// input), so caching the compiled statement per exact SQL string is safe and bounded: the cache
// can only ever grow to the number of distinct queries this codebase actually contains, not
// anything request-controllable. Without this, index.js's hottest routes (settleAccount alone
// runs "SELECT * FROM users WHERE id = ?" on every call) were re-parsing the same handful of
// queries from scratch on every single request instead of reusing the compiled plan.
const stmtCache = new Map();
function stmt(sql) {
  let s = stmtCache.get(sql);
  if (!s) { s = db.prepare(sql); stmtCache.set(sql, s); }
  return s;
}
// Running total of time spent inside SQLite, for index.js's slow-request log: the difference across
// one request says how much of it was database time (approximate if another request ran in between).
const sqlClock = { totalMs: 0 };
// Per-statement timings for the admin health report (/admin/health-report): calls, total and worst
// time for each distinct query, plus the latest individual calls that took SLOW_SQL_MS or more. Keyed
// by the SQL text, which never contains player data (values are always bound as ?, see stmt above).
const SLOW_SQL_MS = 100, MAX_SLOW_SQL = 100;
const sqlStats = { byStatement: new Map(), slow: [] };
function timed(sql, fn) {
  const t = performance.now();
  try { return fn(); } finally {
    const ms = performance.now() - t;
    sqlClock.totalMs += ms;
    let s = sqlStats.byStatement.get(sql);
    if (!s) { s = { calls: 0, totalMs: 0, maxMs: 0 }; sqlStats.byStatement.set(sql, s); }
    s.calls++; s.totalMs += ms; if (ms > s.maxMs) s.maxMs = ms;
    if (ms >= SLOW_SQL_MS) {
      sqlStats.slow.unshift({ t: Date.now(), ms: Math.round(ms), sql: sql.replace(/\s+/g, " ").slice(0, 300) });
      if (sqlStats.slow.length > MAX_SLOW_SQL) sqlStats.slow.pop();
    }
  }
}
function run(sql, params = []) {
  return timed(sql, () => stmt(sql).run(...params));
}
function get(sql, params = []) {
  return timed(sql, () => stmt(sql).get(...params));
}
function all(sql, params = []) {
  return timed(sql, () => stmt(sql).all(...params));
}

// Wraps fn in a real SQL transaction -- needed for anything that touches more than one row as
// one logical unit (the market matching loop moves coin/tokens across multiple users' balances
// and multiple order rows; a thrown error partway through must not leave half of it applied).
// node:sqlite's calls are synchronous, so there's no concurrent-request interleaving risk within
// one call to this -- this is purely about all-or-nothing on error, not locking.
function transaction(fn) {
  timed("BEGIN", () => db.exec("BEGIN"));
  try {
    const result = fn();
    timed("COMMIT", () => db.exec("COMMIT"));
    return result;
  } catch (e) {
    timed("ROLLBACK", () => db.exec("ROLLBACK"));
    throw e;
  }
}

// WAL checkpoints (copying the write-ahead log back into game.db, with a disk flush) normally run
// inside whichever write happens to cross the WAL size threshold -- on the server's only thread, so
// every player waited: plain one-row UPDATEs were logged taking 0.6-1.6 s. The server calls this to
// move them to a worker thread with its own connection, checkpointing PASSIVE-ly (never waiting on
// the game's reads or writes) every intervalMs. If the thread ever dies, automatic checkpoints come
// back on, so the WAL can't grow without bound. Tests and tools that require db.js don't call it.
// Latest background checkpoint, for /admin/metrics.
const checkpointStats = { count: 0, last: null, fellBack: false };
function startBackgroundCheckpoints({ intervalMs = Number(process.env.CHECKPOINT_INTERVAL_MS) || 30_000, slowMs = 500 } = {}) {
  const { Worker } = require("node:worker_threads");
  const worker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    const { DatabaseSync } = require("node:sqlite");
    const conn = new DatabaseSync(workerData.path);
    conn.exec("PRAGMA busy_timeout = 5000");
    conn.exec("PRAGMA journal_size_limit = 8388608");
    const checkpoint = conn.prepare("PRAGMA wal_checkpoint(PASSIVE)");
    setInterval(() => {
      const t = performance.now();
      try {
        const r = checkpoint.get();
        parentPort.postMessage({ ms: performance.now() - t, frames: r.log, done: r.checkpointed });
      } catch (e) { parentPort.postMessage({ error: String(e && e.message || e) }); }
    }, workerData.intervalMs);
  `, { eval: true, workerData: { path: DB_PATH, intervalMs } });
  worker.unref(); // never keeps the process alive on its own
  db.exec("PRAGMA wal_autocheckpoint = 0");
  let fellBack = false;
  const fallBack = (why) => {
    if (fellBack) return;
    fellBack = true;
    checkpointStats.fellBack = true;
    console.error(`[checkpoint] background checkpoints stopped (${why}) -- back to automatic ones`);
    db.exec("PRAGMA wal_autocheckpoint = 1000");
  };
  worker.on("message", (m) => {
    checkpointStats.count++;
    checkpointStats.last = { t: Date.now(), ...m, ms: m.ms != null ? Math.round(m.ms) : undefined };
    if (m.error) console.error(`[checkpoint] ${m.error}`);
    else if (m.ms >= slowMs) console.log(`[checkpoint] ${Math.round(m.ms)}ms off-thread (${m.done}/${m.frames} WAL pages)`);
  });
  worker.on("error", (e) => fallBack(e.message));
  worker.on("exit", (code) => { if (code !== 0) fallBack(`exit ${code}`); });
  return worker;
}

module.exports = { db, DB_PATH, run, get, all, transaction, sqlClock, sqlStats, SLOW_SQL_MS, startBackgroundCheckpoints, checkpointStats };
