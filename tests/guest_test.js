// Guest accounts (index.js POST /guest, /account/claim, requireFullAccount, cleanupIdleGuests)
// against a running DEV server. Never point this at prod.
//   BASE=http://localhost:3011 node tests/guest_test.js      (default http://localhost:3001)
const { testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { get, run } = require("../db.js");

const BASE = process.env.BASE || "http://localhost:3001";
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) passed++; else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}
async function call(path, { token, method = "GET", body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  return { status: res.status, data };
}
async function newGuest() {
  const r = await call("/guest", { method: "POST" });
  return r.data;
}

(async () => {
  // --- Creating a guest ---
  const g = await newGuest();
  check("POST /guest returns a token", g && typeof g.token === "string");
  check("guest gets a Guest-NNNNNN name", g && /^Guest-\d{6}$/.test(g.user.username), g && g.user.username);
  const me = await call("/me", { token: g.token });
  check("/me reports is_guest", me.status === 200 && me.data.user.is_guest === 1, JSON.stringify(me.data && me.data.user));
  check("a fresh guest token isn't refreshed yet", me.data.refreshedToken === undefined);

  // --- A guest plays normally ---
  const made = await call("/characters", { token: g.token, method: "POST", body: { cls: "Magic", aff: "Water", boots: "Power" } });
  check("guest can pick a starter", made.status === 201, JSON.stringify(made.data));
  const fight = await call("/campaign/attempt", { token: g.token, method: "POST" });
  check("guest can fight the campaign", fight.status === 200 && fight.data.battleId, JSON.stringify(fight.data));

  // --- Restrictions ---
  const chat = await call("/chat/messages", { token: g.token, method: "POST", body: { body: "hello" } });
  check("guest can't chat", chat.status === 403 && chat.data.code === "guest_restricted", JSON.stringify(chat.data));
  const order = await call("/market/orders", { token: g.token, method: "POST", body: { tokenType: "Magic", side: "buy", price: 1, quantity: 1 } });
  check("guest can't place market orders", order.status === 403 && order.data.code === "guest_restricted", JSON.stringify(order.data));
  const take = await call("/market/orders/1/take", { token: g.token, method: "POST", body: { quantity: 1 } });
  check("guest can't take market orders either", take.status === 403 && take.data.code === "guest_restricted", JSON.stringify(take.data));
  const bookView = await call("/market/book/Magic", { token: g.token });
  check("guest can still view the market book", bookView.status === 200, JSON.stringify(bookView.data));

  const realName = testName("gtreal");
  const real = (await call("/signup", { method: "POST", body: { username: realName, password: "password123" } })).data;
  const realId = real.user.id;
  const duelOut = await call("/duel/challenges", { token: g.token, method: "POST", body: { targetUserId: realId, characterIds: [made.data.character.id] } });
  check("guest can't send duel challenges", duelOut.status === 403 && duelOut.data.code === "guest_restricted", JSON.stringify(duelOut.data));
  await call("/characters", { token: real.token, method: "POST", body: { cls: "Melee", aff: "Slash", boots: "Power" } });
  const realMe = await call("/me", { token: real.token });
  const duelIn = await call("/duel/challenges", { token: real.token, method: "POST", body: { targetUserId: g.user.id, characterIds: [realMe.data.roster[0].id] } });
  check("nobody can challenge a guest", duelIn.status === 400, JSON.stringify(duelIn.data));

  const lb = await call("/leaderboard", { token: real.token });
  check("guests are left off the leaderboard", lb.status === 200 && !lb.data.entries.some((e) => e.username === g.user.username));

  // --- The "Guest" prefix is reserved ---
  const squat = await call("/signup", { method: "POST", body: { username: "Guest-123456", password: "password123" } });
  check("signup can't take a Guest- name", squat.status === 400, JSON.stringify(squat.data));
  const squat2 = await call("/signup", { method: "POST", body: { username: "guestly", password: "password123" } });
  check("signup can't take any guest-prefixed name", squat2.status === 400, JSON.stringify(squat2.data));

  // --- Saving (claiming) the account ---
  const badName = await call("/account/claim", { token: g.token, method: "POST", body: { username: "Guest-999999", password: "password123" } });
  check("claim rejects a Guest- name", badName.status === 400);
  const taken = await call("/account/claim", { token: g.token, method: "POST", body: { username: realName, password: "password123" } });
  check("claim rejects a taken name", taken.status === 409, JSON.stringify(taken.data));
  const shortPw = await call("/account/claim", { token: g.token, method: "POST", body: { username: testName("claimed"), password: "123" } });
  check("claim rejects a short password", shortPw.status === 400);
  const claimedName = testName("claimed");
  const claim = await call("/account/claim", { token: g.token, method: "POST", body: { username: claimedName, password: "password123" } });
  check("claim succeeds", claim.status === 200 && typeof claim.data.token === "string", JSON.stringify(claim.data));
  const after = await call("/me", { token: claim.data.token });
  check("claimed account is no longer a guest", after.data.user.is_guest === 0 && after.data.user.username === claimedName, JSON.stringify(after.data.user));
  check("claimed account kept its fighter", after.data.roster.length === 1 && after.data.roster[0].aff === "Water");
  const login = await call("/login", { method: "POST", body: { username: claimedName, password: "password123" } });
  check("claimed account can log in with its new password", login.status === 200);
  const chatAfter = await call("/chat/messages", { token: claim.data.token, method: "POST", body: { body: "saved!" } });
  check("claimed account can chat", chatAfter.status === 201 || chatAfter.status === 200, JSON.stringify(chatAfter.data));
  const again = await call("/account/claim", { token: claim.data.token, method: "POST", body: { username: testName("twice"), password: "password123" } });
  check("a saved account can't be claimed again", again.status === 400);

  // --- A guest deletes itself without a password ---
  const g2 = await newGuest();
  const del = await call("/account/delete", { token: g2.token, method: "POST", body: {} });
  check("guest can delete its account without a password", del.status === 200, JSON.stringify(del.data));
  check("deleted guest is gone", !get("SELECT id FROM users WHERE id = ?", [g2.user.id]));
  const realDel = await call("/account/delete", { token: real.token, method: "POST", body: {} });
  check("a saved account still needs its password to delete", realDel.status === 401);

  // --- Idle-guest cleanup deletes ONLY idle guests ---
  const idle = await newGuest();
  const fresh = await newGuest();
  await call("/characters", { token: idle.token, method: "POST", body: { cls: "Magic", aff: "Fire", boots: "Power" } });
  const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  run("UPDATE users SET last_active_at = ? WHERE id = ?", [old, idle.user.id]);
  const oldReal = testName("oldreal");
  const oldRealAcct = (await call("/signup", { method: "POST", body: { username: oldReal, password: "password123" } })).data;
  run("UPDATE users SET last_active_at = ? WHERE id = ?", [old, oldRealAcct.user.id]);
  const cleaned = await call("/dev/cleanup-guests", { method: "POST" });
  check("cleanup runs", cleaned.status === 200 && cleaned.data.deleted >= 1, JSON.stringify(cleaned.data));
  check("an idle guest is deleted", !get("SELECT id FROM users WHERE id = ?", [idle.user.id]));
  check("an idle guest's fighters are deleted too", !get("SELECT id FROM characters WHERE user_id = ?", [idle.user.id]));
  check("an active guest is kept", !!get("SELECT id FROM users WHERE id = ?", [fresh.user.id]));
  check("an idle SAVED account is never deleted", !!get("SELECT id FROM users WHERE id = ?", [oldRealAcct.user.id]));

  // Clean up everything this run made.
  await call("/account/delete", { token: fresh.token, method: "POST", body: {} });
  await call("/account/delete", { token: claim.data.token, method: "POST", body: { password: "password123" } });
  await call("/account/delete", { token: real.token, method: "POST", body: { password: "password123" } });
  await call("/account/delete", { token: oldRealAcct.token, method: "POST", body: { password: "password123" } });

  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
})().catch((e) => { console.error(e); exitAfterCleanup(1); });
