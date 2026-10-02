// Password hashing (scrypt) and a minimal signed-token auth scheme, both using only Node's
// built-in crypto module -- no bcrypt (native bindings, slow/risky to install fast) and no
// jsonwebtoken (a real dependency for something this simple). A real production host can swap
// this file for a JWT library or a session store without touching anything else, since callers
// only ever see hashPassword/verifyPassword/signToken/verifyToken.
//
// Uses the ASYNC crypto.scrypt, not scryptSync -- scryptSync blocks Node's single-threaded event
// loop for its entire duration (~30ms per call measured locally), which would serialize every
// concurrent login/signup on a real server under real traffic. The async version hands the work
// to libuv's thread pool instead, so one slow hash doesn't stall every other in-flight request.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { promisify } = require("util");
const { get, run } = require("./db.js");
const scrypt = promisify(crypto.scrypt);

// Every login token is signed with this. Production must set TOKEN_SECRET explicitly. Outside
// production there is deliberately NO hardcoded fallback anymore -- a secret written in the source
// lets anyone who has read the source forge a token for any account, and a server accidentally
// started without NODE_ENV=production would have been exactly that. Instead a random secret is
// generated once and kept in .token_secret (gitignored) next to this file, so dev logins survive
// restarts without the secret ever being guessable.
if (process.env.NODE_ENV === "production" && !process.env.TOKEN_SECRET) {
  throw new Error("TOKEN_SECRET must be set when NODE_ENV=production -- refusing to start without it.");
}
function localDevSecret() {
  const file = path.join(__dirname, ".token_secret");
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch { /* first run -- create it below */ }
  const fresh = crypto.randomBytes(48).toString("hex");
  fs.writeFileSync(file, fresh + "\n", { mode: 0o600 });
  return fresh;
}
const TOKEN_SECRET = process.env.TOKEN_SECRET || localDevSecret();
const DAY_MS = 24 * 60 * 60 * 1000;
// A login lasts 30 days and renews itself while the player is active: once less than 23 days remain (a week
// into it), GET /me hands back a fresh 30-day token (see renewedToken), so anyone who plays at least once a
// month never sees "login expired". Each token carries `sat`, when the sign-in originally happened, and
// renewal stops 180 days after it -- the absolute cap that bounds how long a stolen token could keep working
// (changing the password cuts it off sooner, via token_version).
const TOKEN_TTL_MS = 30 * DAY_MS;
const TOKEN_RENEW_BELOW_MS = 23 * DAY_MS;
const SESSION_MAX_MS = 180 * DAY_MS;
const LEGACY_TOKEN_TTL_MS = 7 * DAY_MS; // what logins lasted before they renewed (they carry no `sat`)

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = (await scrypt(password, salt, 64)).toString("hex");
  return { hash, salt };
}
async function verifyPassword(password, hash, salt) {
  const candidate = (await scrypt(password, salt, 64)).toString("hex");
  // Constant-time comparison -- avoids leaking hash-match info via response-time differences.
  const a = Buffer.from(candidate, "hex"), b = Buffer.from(hash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Guests have no password to log back in with, so their tokens last as long as the account itself
// (unplayed guests are deleted after 30 days) and GET /me hands them a fresh one as they play.
const GUEST_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function signToken(payload, ttlMs = TOKEN_TTL_MS, nowMs = Date.now()) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: nowMs + ttlMs })).toString("base64url");
  const sig = crypto.createHmac("sha256", TOKEN_SECRET).update(body).digest("base64url");
  return `${body}.${sig}`;
}
// A normal (password) login: remembers when the sign-in happened, for the absolute cap.
function signLoginToken(userId, tv, nowMs = Date.now()) {
  return signToken({ userId, tv, sat: nowMs }, TOKEN_TTL_MS, nowMs);
}
// The replacement token to hand back to a player who is still active, or null. `t`: the verified token's
// { userId, tv, exp, sat } plus isGuest. Guests renew daily (their account is deleted when unplayed anyway);
// everyone else renews once under RENEW_BELOW remains, until the 180-day cap since the original sign-in.
function renewedToken(t, nowMs = Date.now()) {
  if (t.isGuest) return t.exp - nowMs < GUEST_TOKEN_TTL_MS - DAY_MS ? signToken({ userId: t.userId, tv: t.tv }, GUEST_TOKEN_TTL_MS, nowMs) : null;
  if (t.exp - nowMs >= TOKEN_RENEW_BELOW_MS) return null;
  const started = typeof t.sat === "number" ? t.sat : t.exp - LEGACY_TOKEN_TTL_MS;
  if (nowMs - started >= SESSION_MAX_MS) return null;
  return signToken({ userId: t.userId, tv: t.tv, sat: started }, TOKEN_TTL_MS, nowMs);
}
function verifyToken(token, nowMs = Date.now()) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const expectedSig = crypto.createHmac("sha256", TOKEN_SECRET).update(body).digest("base64url");
  const a = Buffer.from(sig || ""), b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(body, "base64url").toString()); } catch { return null; }
  if (!payload || typeof payload.exp !== "number" || payload.exp < nowMs) return null;
  if (typeof payload.sat === "number" && nowMs - payload.sat > SESSION_MAX_MS) return null; // signed in too long ago: log in again
  return payload;
}

// Tokens carry the account's token_version (`tv`) at signing time. Bumping users.token_version
// (a password change does) instantly invalidates every token signed before it -- otherwise a
// stolen token would keep working for its whole lifetime no matter what the owner did. Tokens from
// before this field existed have no `tv` and count as version 0, so nobody got logged out by it.
// The lookup also rejects tokens for accounts that have since been deleted.
function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  const payload = verifyToken(token);
  // code: "session_expired" lets the client tell "your login ended" apart from other 401s (e.g. a
  // wrong password on account deletion) and send the player back to the login screen.
  if (!payload) return res.status(401).json({ error: "Not authenticated", code: "session_expired" });
  const user = get("SELECT token_version, last_active_at, cooldown_ends_at FROM users WHERE id = ?", [payload.userId]);
  if (!user || user.token_version !== (payload.tv || 0)) return res.status(401).json({ error: "Not authenticated", code: "session_expired" });
  req.userId = payload.userId;
  req.tokenExp = payload.exp;
  req.tokenSat = payload.sat;
  // Marks the player active (the offline limit counts from here -- see schema.sql's
  // users.last_active_at). An open tab's polling keeps it fresh; at most one write a minute.
  // NOT while rings are still overdue: this runs before the route's settleAccount, which has to
  // judge the missed rings against when the player actually LEFT -- bumping first would erase the
  // offline limit for anyone returning. Once caught up, the next request records them as active.
  const nowMs = Date.now();
  const overdue = user.cooldown_ends_at && Date.parse(user.cooldown_ends_at) < nowMs - 60_000;
  if (!overdue && (!user.last_active_at || nowMs - Date.parse(user.last_active_at) > 60_000)) {
    run("UPDATE users SET last_active_at = ? WHERE id = ?", [new Date(nowMs).toISOString(), payload.userId]);
  }
  next();
}

module.exports = { hashPassword, verifyPassword, signToken, signLoginToken, renewedToken, verifyToken, requireAuth, GUEST_TOKEN_TTL_MS, TOKEN_TTL_MS, TOKEN_RENEW_BELOW_MS, SESSION_MAX_MS };
