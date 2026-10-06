// Cleans up the throwaway accounts a server test suite creates. Left behind, they pile up on the dev
// server with live repeat queues, and the offline worker then spends its whole time budget on
// hundreds of abandoned test players (which is what made hardening_test's "the offline worker
// advanced the player's backlog on its own" check fail).
//
// Requiring this module wraps the global fetch so every account made through POST /signup or
// POST /guest is remembered (with its password and latest token). At the end of the run each one is
// deleted through POST /account/delete, the same route a player uses:
//   - suites that end with process.exitCode get it automatically (on "beforeExit");
//   - suites that end with process.exit(code) call exitAfterCleanup(code) instead.
// The suites' own requests stay untouched -- this only reads copies of their requests and responses.
const realFetch = globalThis.fetch;
const accounts = []; // { base, username, password, token, deleted }

function urlOf(input) {
  try { return new URL(typeof input === "string" || input instanceof URL ? input : input.url); } catch { return null; }
}
function bodyOf(init) {
  try { return init && typeof init.body === "string" ? JSON.parse(init.body) : {}; } catch { return {}; }
}
function bearerOf(init) {
  const h = init && init.headers;
  const v = !h ? "" : typeof h.get === "function" ? h.get("authorization") : (h.Authorization || h.authorization || "");
  return (v || "").replace(/^Bearer\s+/i, "");
}

async function note(url, init, res) {
  if (!url || !res.ok || ((init && init.method) || "GET").toUpperCase() !== "POST") return;
  const path = url.pathname, body = bodyOf(init), bearer = bearerOf(init);
  if (path === "/account/delete") {
    const a = accounts.find((x) => x.token && x.token === bearer);
    if (a) a.deleted = true;
    return;
  }
  const data = await res.clone().json().catch(() => null);
  if (!data || typeof data.token !== "string") return;
  if (path === "/signup" || path === "/guest") {
    accounts.push({ base: url.origin, username: body.username || (data.user && data.user.username), password: body.password || "", token: data.token, deleted: false });
    return;
  }
  // A new token for an account we already know: a login, a password change or a guest claim.
  const a = path === "/login"
    ? accounts.find((x) => x.username && body.username && x.username.toLowerCase() === String(body.username).toLowerCase())
    : accounts.find((x) => x.token === bearer);
  if (!a) return;
  a.token = data.token;
  if (path === "/login" || path === "/account/claim") a.password = body.password || a.password;
  if (path === "/account/claim" && body.username) a.username = body.username;
  if (body.newPassword) a.password = body.newPassword;
}

globalThis.fetch = async function trackedFetch(input, init) {
  const res = await realFetch(input, init);
  try { await note(urlOf(input), init, res); } catch { /* tracking must never break a test */ }
  return res;
};

let cleaned = null;
function cleanupAccounts() {
  if (!cleaned) cleaned = (async () => {
    const left = [];
    for (const a of accounts) {
      if (a.deleted) continue;
      const del = (token) => realFetch(`${a.base}/account/delete`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ password: a.password }) }).catch(() => null);
      let r = await del(a.token);
      // The token may have been revoked mid-test (an admin password reset); log in again and retry.
      if (r && r.status === 401 && a.username && a.password) {
        const login = await realFetch(`${a.base}/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: a.username, password: a.password }) }).catch(() => null);
        const t = login && login.ok && (await login.json().catch(() => ({}))).token;
        if (t) r = await del(t);
      }
      if (r && r.ok) a.deleted = true;
      else left.push(`${a.username || "?"} (${r ? r.status : "no response"})`);
    }
    const done = accounts.filter((a) => a.deleted).length;
    if (accounts.length) console.log(`Test accounts: ${done}/${accounts.length} cleaned up${left.length ? `; could not delete ${left.join(", ")}` : ""}`);
  })();
  return cleaned;
}

process.once("beforeExit", () => { cleanupAccounts(); });

// For suites that end with process.exit(code): deletes the accounts first, then exits.
function exitAfterCleanup(code) {
  cleanupAccounts().finally(() => process.exit(code));
}

module.exports = { cleanupAccounts, exitAfterCleanup };
