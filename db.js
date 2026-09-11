// Thin wrapper around node:sqlite. Kept deliberately small and free of node:sqlite-specific
// query patterns beyond this one file, so swapping to a real driver later means rewriting this
// module only, not anything that calls it.
const { DatabaseSync } = require("node:sqlite");
const fs = require("fs");
const path = require("path");

const DB_PATH = path.join(__dirname, "game.db");
const db = new DatabaseSync(DB_PATH);
db.exec(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"));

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
