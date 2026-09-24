// Production deploy -- run from the DEV folder; it only ever touches the separate prod checkout
// (see CLAUDE.md's "Production" section for the why).
//
//   node tools/deploy_prod.js --init          one-time: clone prod, generate its secrets, start it
//   node tools/deploy_prod.js                 deploy the dev repo's current master commit
//   node tools/deploy_prod.js <commit-or-tag> deploy a specific commit (e.g. to roll back)
//
// Every deploy first backs up prod's database to <prod>/backups/, then moves the checkout to the
// commit, installs dependencies, restarts it under pm2 and health-checks it. Only COMMITTED code is
// deployable -- uncommitted dev edits never reach prod.
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DEV_DIR = path.resolve(__dirname, "..");
const PROD_DIR = process.env.PROD_DIR || path.join(require("os").homedir(), "tenfold-prod");
const PROD_PORT = 3100; // keep in sync with ecosystem.config.js's env_production.PORT
const APP_NAME = "tenfold-prod";
const isWin = process.platform === "win32";

const sh = (cmd, args, cwd = PROD_DIR) => execFileSync(cmd, args, { cwd, stdio: "inherit", shell: isWin });
const out = (cmd, args, cwd = PROD_DIR) => execFileSync(cmd, args, { cwd, encoding: "utf8", shell: isWin }).trim();

async function healthCheck() {
  // An unauthenticated /me must answer 401 -- that proves the process is up, routed, and has its DB.
  for (let i = 0; i < 20; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PROD_PORT}/me`);
      if (res.status === 401) return true;
    } catch { /* not listening yet */ }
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

  sh("git", ["fetch", "--quiet", "origin"]);
  sh("git", ["checkout", "--quiet", "--detach", ref]);
  console.log(`Prod checkout now at ${out("git", ["log", "--oneline", "-1"])}`);
  sh("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"]);
  sh("pm2", ["startOrReload", "ecosystem.config.js", "--env", "production", "--update-env"]);
  sh("pm2", ["save"]);

  if (!(await healthCheck())) {
    console.error(`Prod did NOT come up healthy on port ${PROD_PORT} -- check: pm2 logs ${APP_NAME}`);
    process.exit(1);
  }
  console.log(`Prod is up on http://127.0.0.1:${PROD_PORT} (pm2 app "${APP_NAME}").`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
