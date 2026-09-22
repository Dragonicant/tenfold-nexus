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
const { promisify } = require("util");
const scrypt = promisify(crypto.scrypt);

// Refuse to even start with the dev default once NODE_ENV=production -- every login token is
// signed with this, so shipping the hardcoded fallback to a real deployment would let anyone who
// has ever seen this source (it's right there in the repo) forge a valid token for any user id.
if (process.env.NODE_ENV === "production" && !process.env.TOKEN_SECRET) {
  throw new Error("TOKEN_SECRET must be set when NODE_ENV=production -- refusing to start with the dev-only default secret.");
}
const TOKEN_SECRET = process.env.TOKEN_SECRET || "dev-secret-CHANGE-THIS-BEFORE-REAL-HOSTING";
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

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

function signToken(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + TOKEN_TTL_MS })).toString("base64url");
  const sig = crypto.createHmac("sha256", TOKEN_SECRET).update(body).digest("base64url");
  return `${body}.${sig}`;
}
function verifyToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const expectedSig = crypto.createHmac("sha256", TOKEN_SECRET).update(body).digest("base64url");
  const a = Buffer.from(sig || ""), b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const payload = JSON.parse(Buffer.from(body, "base64url").toString());
  if (payload.exp < Date.now()) return null;
  return payload;
}

function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  const payload = verifyToken(token);
  if (!payload) return res.status(401).json({ error: "Not authenticated" });
  req.userId = payload.userId;
  next();
}

module.exports = { hashPassword, verifyPassword, signToken, verifyToken, requireAuth };
