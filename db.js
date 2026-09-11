// Thin wrapper around node:sqlite. Kept deliberately small and free of node:sqlite-specific
// query patterns beyond this one file, so swapping to a real driver later means rewriting this
// module only, not anything that calls it.
const { DatabaseSync } = require("node:sqlite");
const fs = require("fs");
const path = require("path");

const DB_PATH = path.join(__dirname, "game.db");
const db = new DatabaseSync(DB_PATH);
db.exec(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"));

// One-time migration for databases created before market_trades' FK columns were made nullable
// (CREATE TABLE IF NOT EXISTS above is a no-op on an existing table, so an already-running dev
// database needs this explicitly). SQLite can't ALTER a column's NOT NULL directly -- the
// standard approach is recreate-and-copy. Idempotent: does nothing once already migrated, so
// it's safe to leave running on every startup rather than needing to be remembered and removed.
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

function run(sql, params = []) {
  return db.prepare(sql).run(...params);
}
function get(sql, params = []) {
  return db.prepare(sql).get(...params);
}
function all(sql, params = []) {
  return db.prepare(sql).all(...params);
}

// Wraps fn in a real SQL transaction -- needed for anything that touches more than one row as
// one logical unit (the market matching loop moves coin/tokens across multiple users' balances
// and multiple order rows; a thrown error partway through must not leave half of it applied).
// node:sqlite's calls are synchronous, so there's no concurrent-request interleaving risk within
// one call to this -- this is purely about all-or-nothing on error, not locking.
function transaction(fn) {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

module.exports = { db, run, get, all, transaction };
