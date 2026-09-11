// Drives the REAL running server's account deletion endpoint over HTTP, then checks the
// database directly -- this touches irreversible data deletion, so it gets the same real-server-
// plus-real-DB-assertion treatment as market_test.js. Requires the server to already be running
// on :3001 (node index.js). Run: node account_deletion_test.js
const { get, all, run } = require("../db.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

const BASE = "http://localhost:3001";
async function signup(username) {
  const res = await fetch(`${BASE}/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "password123" }) });
  const data = await res.json();
  if (!res.ok) throw new Error(`signup failed: ${JSON.stringify(data)}`);
  return data.token;
}
async function api(token, path, options = {}) {
  const res = await fetch(`${BASE}${path}`, { ...options, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(options.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function main() {
  const suffix = Date.now();
  const nameA = `deleteme_${suffix}`;
  const nameB = `counterparty_${suffix}`;
  const tokenA = await signup(nameA);
  const tokenB = await signup(nameB);
  const userA = get("SELECT id FROM users WHERE username = ?", [nameA]);
  const userB = get("SELECT id FROM users WHERE username = ?", [nameB]);

  // Give A real data across every table that should be erased.
  await api(tokenA, "/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Water" }) });
  await api(tokenA, "/campaign/attempt", { method: "POST" }); // no active roster -> fails, but exercises the path; battle only recorded on success
  await api(tokenA, "/chat/messages", { method: "POST", body: JSON.stringify({ body: "hello, I will soon be deleted" }) });

  // A real trade between A and B, so market_trades has a row naming BOTH of them -- this is the
  // case that must survive A's deletion intact, since it's also B's legitimate data. Uses a
  // price unique to this test run (not a round number like 1 or 5) so it can only match against
  // the order this test itself places, never a leftover resting order from some earlier run
  // against this same shared dev database.
  const uniquePrice = (suffix % 100000) + 1000;
  run("UPDATE users SET magic_tokens = 5 WHERE id = ?", [userA.id]);
  await api(tokenA, "/market/orders", { method: "POST", body: JSON.stringify({ side: "sell", tokenType: "Magic", quantity: 1, price: uniquePrice }) });
  run("UPDATE users SET coin = 1000000 WHERE id = ?", [userB.id]);
  await api(tokenB, "/market/orders", { method: "POST", body: JSON.stringify({ side: "buy", tokenType: "Magic", quantity: 1, price: uniquePrice }) });
  const tradeBefore = get("SELECT * FROM market_trades WHERE buyer_id = ? AND seller_id = ?", [userB.id, userA.id]);
  check("Sanity: the A/B trade actually happened before we test deletion", !!tradeBefore, "");

  check("A has at least one character before deletion", all("SELECT * FROM characters WHERE user_id = ?", [userA.id]).length > 0);
  check("A has at least one chat message before deletion", all("SELECT * FROM chat_messages WHERE user_id = ?", [userA.id]).length > 0);

  // --- Wrong password is rejected, and nothing is touched ---
  const wrongPw = await api(tokenA, "/account/delete", { method: "POST", body: JSON.stringify({ password: "not the real password" }) });
  check("Wrong password on delete is rejected (401)", wrongPw.status === 401, JSON.stringify(wrongPw.data));
  check("User A's row still exists after a rejected delete attempt", !!get("SELECT id FROM users WHERE id = ?", [userA.id]));

  // --- Correct password actually deletes everything exclusively A's ---
  const goodPw = await api(tokenA, "/account/delete", { method: "POST", body: JSON.stringify({ password: "password123" }) });
  check("Correct password deletes the account (200)", goodPw.status === 200, JSON.stringify(goodPw.data));

  check("User A's row is gone", !get("SELECT id FROM users WHERE id = ?", [userA.id]));
  check("User A's characters are gone", all("SELECT * FROM characters WHERE user_id = ?", [userA.id]).length === 0);
  check("User A's battles are gone", all("SELECT * FROM battles WHERE user_id = ?", [userA.id]).length === 0);
  check("User A's chat messages are gone", all("SELECT * FROM chat_messages WHERE user_id = ?", [userA.id]).length === 0);
  check("User A's market orders are gone", all("SELECT * FROM market_orders WHERE user_id = ?", [userA.id]).length === 0);

  // --- The shared trade record (also B's legitimate data) must survive intact ---
  const tradeAfter = get("SELECT * FROM market_trades WHERE id = ?", [tradeBefore.id]);
  check("The A/B trade record still exists after A's deletion -- deleting A must not erase B's data", !!tradeAfter, "");
  check("The surviving trade record's facts are unchanged (price/quantity/token_type)", tradeAfter && tradeAfter.price === tradeBefore.price && tradeAfter.quantity === tradeBefore.quantity && tradeAfter.token_type === tradeBefore.token_type);

  // --- B's own account and data are completely untouched by A's deletion ---
  check("User B's row is untouched", !!get("SELECT id FROM users WHERE id = ?", [userB.id]));
  const bOrders = all("SELECT * FROM market_orders WHERE user_id = ?", [userB.id]);
  check("User B's own market order is untouched", bOrders.length > 0, `count=${bOrders.length}`);

  // --- The account is genuinely gone, not just hidden ---
  const reloginAttempt = await fetch(`${BASE}/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: nameA, password: "password123" }) });
  check("Logging in as the deleted account fails", reloginAttempt.status === 401, `status=${reloginAttempt.status}`);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error("CRASHED:", e); process.exitCode = 1; });
