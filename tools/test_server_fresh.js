#!/usr/bin/env node
// Runs every server test suite (tools/run_server_tests.js) against a brand-new throwaway server: an empty database and
// log folder in a temp directory, a free port, a random admin token and token secret. The server is stopped and the
// temp directory deleted afterwards, whatever happened. Never touches this folder's game.db (the dev database and its
// demo account) or logs/, so results don't depend on what earlier runs left behind.
//
//   npm run test:server:fresh                     (exit code = the suites' result)
//   KEEP=1 npm run test:server:fresh              keep the temp directory for a look afterwards
"use strict";
const { spawn, spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const BOOT_TIMEOUT_MS = 60_000;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

async function waitForServer(base, child) {
  const until = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`the test server exited during boot (code ${child.exitCode})`);
    try { const r = await fetch(`${base}/me`); if (r.status) return; } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`the test server didn't answer within ${BOOT_TIMEOUT_MS / 1000}s`);
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tenfold-test-"));
  const port = await freePort();
  const base = `http://localhost:${port}`;
  const env = {
    ...process.env,
    NODE_ENV: "test", // never "production": the overrides below are ignored there
    PORT: String(port), HOST: "127.0.0.1",
    ADMIN_TOKEN: crypto.randomBytes(16).toString("hex"),
    TOKEN_SECRET: crypto.randomBytes(48).toString("hex"),
    TENFOLD_DB_PATH: path.join(dir, "game.db"),
    TENFOLD_LOG_DIR: path.join(dir, "logs"),
  };
  const serverLog = fs.openSync(path.join(dir, "server.log"), "a");
  const child = spawn(process.execPath, ["index.js"], { cwd: ROOT, env, stdio: ["ignore", serverLog, serverLog] });
  let code = 1;
  try {
    console.log(`Throwaway server on ${base}, data in ${dir}`);
    await waitForServer(base, child);
    // The suites open the same temp database directly (they require db.js), so they get the same env.
    const r = spawnSync(process.execPath, ["tools/run_server_tests.js"], { cwd: ROOT, env: { ...env, BASE: base }, stdio: "inherit" });
    code = r.status === null ? 1 : r.status;
  } catch (e) {
    console.error(e.message);
    console.error(`(server log: ${path.join(dir, "server.log")})`);
    process.env.KEEP = "1";
  } finally {
    child.kill();
    await new Promise((r) => (child.exitCode !== null ? r() : child.once("exit", r)));
    fs.closeSync(serverLog);
    if (process.env.KEEP) console.log(`Kept ${dir}`);
    else fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  process.exit(code);
})();
