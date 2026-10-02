// Login token lifetime and renewal (auth.js), with a fake clock: logins last 30 days, renew themselves
// while the player is active, and stop renewing 180 days after the original sign-in. No server needed
// (it does open the dev database, because auth.js does): node tests/auth_token_test.js
const A = require("../auth.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) passed++; else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-10-01T00:00:00Z");

// ---------- a fresh login ----------
const login = A.signLoginToken(7, 3, T0);
const p0 = A.verifyToken(login, T0);
check("a login token is valid and names the account", p0 && p0.userId === 7 && p0.tv === 3);
check("it lasts 30 days", p0.exp === T0 + 30 * DAY && A.verifyToken(login, T0 + 29 * DAY) !== null && A.verifyToken(login, T0 + 30 * DAY + 1) === null);
check("it records when the sign-in happened", p0.sat === T0);
check("a tampered token is refused", A.verifyToken(login.replace(/.$/, (c) => (c === "A" ? "B" : "A")), T0) === null);

// ---------- renewal ----------
const renew = (payload, now, isGuest = false) => { const t = A.renewedToken({ ...payload, isGuest }, now); return t ? A.verifyToken(t, now) : null; };
check("no renewal in the first week of a login", renew(p0, T0 + 6 * DAY) === null);
const r1 = renew(p0, T0 + 8 * DAY);
check("after a week of use it hands back a fresh 30-day token", r1 && r1.exp === T0 + 38 * DAY && r1.userId === 7 && r1.tv === 3, JSON.stringify(r1));
check("...which still remembers the ORIGINAL sign-in", r1.sat === T0);
// Someone who plays every week stays in for the whole cap, then must log in again.
let token = p0, now = T0, renewals = 0;
for (let d = 8; d <= 400; d += 8) {
  now = T0 + d * DAY;
  if (!A.verifyToken(A.signToken({ userId: token.userId, tv: token.tv, sat: token.sat }, token.exp - now, now), now)) break; // (token itself must be valid at this point)
  const next = renew(token, now);
  if (next) { token = next; renewals++; }
  if (now - token.sat >= 180 * DAY) break;
}
check("an active player keeps getting renewals for a long time", renewals >= 20, `renewals=${renewals}`);
check("...but no renewal once 180 days have passed since the original sign-in", renew({ ...p0, exp: T0 + 185 * DAY }, T0 + 175 * DAY) !== null && renew({ ...p0, exp: T0 + 185 * DAY }, T0 + 181 * DAY) === null);
check("a token signed in more than 180 days ago stops working outright", A.verifyToken(A.signToken({ userId: 7, tv: 3, sat: T0 }, 30 * DAY, T0 + 170 * DAY), T0 + 181 * DAY) === null);
check("away for over 30 days means the login expired", A.verifyToken(login, T0 + 31 * DAY) === null);

// ---------- tokens from before renewal existed ----------
const legacy = JSON.parse(Buffer.from(A.signToken({ userId: 7, tv: 0 }, 7 * DAY, T0).split(".")[0], "base64url").toString());
const l1 = renew(legacy, T0 + 2 * DAY);
check("an old 7-day token (no sign-in time) renews into a 30-day one", l1 && l1.exp === T0 + 32 * DAY && l1.sat === T0, JSON.stringify(l1));

// ---------- guests ----------
const guestTok = A.signToken({ userId: 9, tv: 0 }, A.GUEST_TOKEN_TTL_MS, T0);
const g0 = A.verifyToken(guestTok, T0);
check("a guest token carries no session cap", g0.sat === undefined);
check("a guest's token is renewed after a day of use, not before", renew(g0, T0 + 12 * 3600_000, true) === null && renew(g0, T0 + 2 * DAY, true) !== null);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
