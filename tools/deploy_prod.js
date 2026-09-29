// Production deploy -- run from the DEV folder; it only ever touches the separate prod checkout
// (see CLAUDE.md's "Production" section for the why).
//
//   node tools/deploy_prod.js --init          one-time: clone prod, generate its secrets, start it
//   node tools/deploy_prod.js                 deploy the dev repo's current master commit
//   node tools/deploy_prod.js <commit-or-tag> deploy a specific commit (e.g. to roll back)
//
// Every deploy first backs up prod's database to <prod>/backups/, then moves the checkout to the
// commit, installs dependencies (only if they changed), restarts it under pm2 and health-checks it. Only COMMITTED code is
// deployable -- uncommitted dev edits never reach prod.
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DEV_DIR = path.resolve(__dirname, "..");
const PROD_DIR = process.env.PROD_DIR || path.join(require("os").homedir(), "tenfold-prod");
// Keep in sync with ecosystem.config.js: players reach the game through the gateway (3100), which
// a deploy never restarts; only the game server behind it (3101) is restarted.
const PROD_PORT = 3100;
const APP_NAME = "tenfold-prod";
const GATEWAY_NAME = "tenfold-gateway";
const GATEWAY_FILES = ["gateway.js", "public/maintenance.html"];
const isWin = process.platform === "win32";

const sh = (cmd, args, cwd = PROD_DIR) => execFileSync(cmd, args, { cwd, stdio: "inherit", shell: isWin });
const out = (cmd, args, cwd = PROD_DIR) => execFileSync(cmd, args, { cwd, encoding: "utf8", shell: isWin }).trim();

async function healthCheck() {
  // An unauthenticated /me must answer 401 THROUGH THE GATEWAY -- proves the gateway, the game server
  // behind it, and its DB are all up (while the game restarts, the gateway answers 503 instead).
  // NOT sufficient on its own -- see pm2ProcessRestarted below for why.
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PROD_PORT}/me`);
      if (res.status === 401) return true;
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

// Confirms the named pm2 app is actually the ONLINE, freshly-started process answering requests --
// not just that *something* answers on its port. The exact incident this guards against: pm2 lost
// track of a running child once (its own supervisor went away without it), so pm2's own tracked
// "tenfold-prod" entry crash-looped forever trying to rebind a port an ORPHANED process still held
// -- while that orphan kept quietly answering every request with whatever code it had loaded days
// earlier. healthCheck() above reported success on every single deploy through that whole window,
// because the gateway proxies to whatever's on the port, and the orphan always answered. Only pm2's
// own view of the process (status + how long ago it started) can catch that: an orphan holding the
// port is invisible to a plain HTTP probe, but pm2 knows its OWN "tenfold-prod" never came up.
async function pm2ProcessRestarted(appName, restartedAtMs) {
  for (let i = 0; i < 40; i++) {
    let apps = [];
    try { apps = JSON.parse(out("pm2", ["jlist"]) || "[]"); } catch { /* pm2 daemon still starting up */ }
    const app = apps.find((a) => a.name === appName);
    if (app && app.pm2_env.status === "online" && app.pm2_env.pm_uptime >= restartedAtMs) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function backupDb() {
  const db = path.join(PROD_DIR, "game.db");
  if (!fs.existsSync(db)) return;
  const dir = path.join(PROD_DIR, "backups");
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `game-${new Date().toISOString().replace(/[:.]/g, "-")}.db`);
  // VACUUM INTO takes a consistent snapshot even while the live server has the DB open (WAL mode).
  const { DatabaseSync } = require("node:sqlite");
  const conn = new DatabaseSync(db);
  conn.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
  conn.close();
  console.log(`Backed up prod DB -> ${dest}`);
  // Keep only the newest KEEP_BACKUPS -- each one is a full copy of the database, and the disk
  // this runs on is not large. Names sort chronologically (ISO timestamps).
  const KEEP_BACKUPS = 10;
  const old = fs.readdirSync(dir).filter((f) => /^game-.*\.db$/.test(f)).sort().slice(0, -KEEP_BACKUPS);
  for (const f of old) fs.unlinkSync(path.join(dir, f));
  if (old.length) console.log(`Removed ${old.length} old backup(s), keeping the newest ${KEEP_BACKUPS}`);
}

async function main() {
  if (path.resolve(PROD_DIR) === DEV_DIR) throw new Error("PROD_DIR points at the dev folder -- refusing.");
  const init = process.argv.includes("--init");
  const ref = process.argv.slice(2).find((a) => !a.startsWith("--")) || out("git", ["rev-parse", "master"], DEV_DIR);

  if (init) {
    if (fs.existsSync(PROD_DIR)) throw new Error(`${PROD_DIR} already exists -- --init is only for the first setup.`);
    sh("git", ["clone", "--no-checkout", DEV_DIR, PROD_DIR], DEV_DIR);
    // Fresh random secrets, written straight to the gitignored file and never printed.
    fs.writeFileSync(path.join(PROD_DIR, ".env.production"),
      `TOKEN_SECRET=${crypto.randomBytes(48).toString("hex")}\nADMIN_TOKEN=${crypto.randomBytes(24).toString("hex")}\n`, { mode: 0o600 });
    console.log(`Created ${PROD_DIR} with a fresh .env.production`);
  } else {
    if (!fs.existsSync(path.join(PROD_DIR, ".env.production"))) throw new Error(`No prod checkout at ${PROD_DIR} -- run with --init first.`);
    backupDb();
  }

  const previous = init ? null : out("git", ["rev-parse", "HEAD"]);
  sh("git", ["fetch", "--quiet", "origin"]);
  sh("git", ["checkout", "--quiet", "--detach", ref]);
  console.log(`Prod checkout now at ${out("git", ["log", "--oneline", "-1"])}`);
  // Reinstalling rewrites thousands of files, and prod shares its (busy) disk with the live game --
  // a deploy's npm ci stalled players' requests for seconds. Skip it when the dependencies can't have
  // changed: same package-lock.json as the commit being replaced, and node_modules already there.
  const lockChanged = !previous || out("git", ["diff", "--name-only", previous, "HEAD", "--", "package-lock.json", "package.json"]) !== "";
  if (lockChanged || !fs.existsSync(path.join(PROD_DIR, "node_modules"))) {
    sh("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"]);
  } else {
    console.log("Dependencies unchanged -- skipping npm ci");
  }

  // The game server first (on its own port behind the gateway) -- the only thing a normal deploy restarts.
  const prodRestartedAtMs = Date.now();
  sh("pm2", ["startOrReload", "ecosystem.config.js", "--env", "production", "--update-env", "--only", APP_NAME]);
  if (!(await pm2ProcessRestarted(APP_NAME, prodRestartedAtMs))) {
    console.error(
      `${APP_NAME} never came up as a fresh, online pm2 process (see: pm2 list, pm2 logs ${APP_NAME}).\n` +
      `If it's crash-looping with 0b memory, something else may already be holding its port -- an ` +
      `orphaned process pm2 lost track of in an earlier session. Find it (netstat -ano | findstr :3101 ` +
      `on Windows), kill it, then retry. A deploy that only checks \"does the port answer\" would have ` +
      `reported this as healthy, since the orphan keeps answering requests too -- that's exactly what ` +
      `let this go unnoticed for days.`
    );
    process.exit(1);
  }
  // The gateway: started if it isn't running; restarted only if this deploy changed its own files
  // (rare -- that's the one case with a brief gap players can see).
  const running = JSON.parse(out("pm2", ["jlist"]) || "[]").some((p) => p.name === GATEWAY_NAME && p.pm2_env.status === "online");
  const gatewayChanged = previous && out("git", ["diff", "--name-only", previous, "HEAD", "--", ...GATEWAY_FILES]) !== "";
  if (!running || gatewayChanged) {
    console.log(running ? "Gateway files changed -- restarting the gateway too" : "Starting the gateway");
    const gatewayRestartedAtMs = Date.now();
    sh("pm2", ["startOrReload", "ecosystem.config.js", "--env", "production", "--update-env", "--only", GATEWAY_NAME]);
    if (!(await pm2ProcessRestarted(GATEWAY_NAME, gatewayRestartedAtMs))) {
      console.error(`${GATEWAY_NAME} never came up as a fresh, online pm2 process (see: pm2 list, pm2 logs ${GATEWAY_NAME}).`);
      process.exit(1);
    }
  }
  sh("pm2", ["save"]);

  if (!(await healthCheck())) {
    console.error(`Prod did NOT come up healthy on port ${PROD_PORT} -- check: pm2 logs ${APP_NAME}`);
    process.exit(1);
  }
  console.log(`Prod is up on http://127.0.0.1:${PROD_PORT} (pm2 app "${APP_NAME}").`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
