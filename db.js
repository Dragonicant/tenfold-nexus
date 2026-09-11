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

module.exports = { db, run, get, all };
