// Drives the REAL running server's token market endpoints over HTTP -- signup, seed balances
// directly via the DB (the normal way to earn tokens is slow/probabilistic ladder wins, not
// something a fast test should depend on), then exercise the actual matching engine exactly the
// way a browser would call it. Requires the server to already be running on :3001 (node index.js).
// Run: node market_test.js
const { uid, testName } = require("./testNames.js");
const { run, get } = require("../db.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

const BASE = process.env.BASE || "http://localhost:3001";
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
async function placeOrder(token, side, tokenType, quantity, price) {
  return api(token, "/market/orders", { method: "POST", body: JSON.stringify({ side, tokenType, quantity, price }) });
}
function seedBalance(username, fields) {
  const cols = Object.keys(fields).map((k) => `${k} = ?`).join(", ");
  run(`UPDATE users SET ${cols} WHERE username = ?`, [...Object.values(fields), username]);
}
function userRow(username) {
  return get("SELECT * FROM users WHERE username = ?", [username]);
}

async function main() {
  // Every check below expects exact fills at fixed prices on an EMPTY Magic book. On the shared dev
  // database, orders left behind by a run that crashed partway (or by tools/seed_market.js's demo
  // bots) would cross with them and cascade into failures, so clear the Magic book first.
  run("UPDATE market_orders SET remaining = 0, status = 'cancelled' WHERE status = 'open' AND token_type = 'Magic'");
  const suffix = uid();
  const sellerName = `mkt_seller_${suffix}`;
  const buyerName = `mkt_buyer_${suffix}`;
  const sellerToken = await signup(sellerName);
  const buyerToken = await signup(buyerName);
  seedBalance(sellerName, { magic_tokens: 50, coin: 0 });
  seedBalance(buyerName, { coin: 500 });

  // --- Placing a sell order escrows tokens immediately ---
  const sell1 = await placeOrder(sellerToken, "sell", "Magic", 10, 5);
  check("Sell order accepted (201)", sell1.status === 201, JSON.stringify(sell1.data));
  check("Sell order sits open with no matching buys yet", sell1.data.order.status === "open" && sell1.data.order.remaining === 10);
  check("Seller's tokens are escrowed the instant the order is placed", userRow(sellerName).magic_tokens === 40, `magic_tokens=${userRow(sellerName).magic_tokens}`);

  // --- An exact-price buy fills against it ---
  const buy1 = await placeOrder(buyerToken, "buy", "Magic", 4, 5);
  check("Exact-match buy order accepted and fully filled", buy1.status === 201 && buy1.data.order.status === "filled", JSON.stringify(buy1.data));
  check("Buyer received the tokens", userRow(buyerName).magic_tokens === 4, `magic_tokens=${userRow(buyerName).magic_tokens}`);
  check("Buyer paid exactly quantity*price coin (500 - 20 = 480)", userRow(buyerName).coin === 480, `coin=${userRow(buyerName).coin}`);
  check("Seller received the coin from the sale", userRow(sellerName).coin === 20, `coin=${userRow(sellerName).coin}`);
  const sell1After = get("SELECT * FROM market_orders WHERE id = ?", [sell1.data.order.id]);
  check("Resting sell order's remaining quantity dropped by the fill amount (10 -> 6)", sell1After.remaining === 6 && sell1After.status === "open", `remaining=${sell1After.remaining} status=${sell1After.status}`);

  // --- The order book aggregates open orders by price level ---
  const book = await api(buyerToken, "/market/book/Magic");
  check("Order book shows the resting sell at its price with the updated remaining quantity", book.data.sells.some((l) => l.price === 5 && l.quantity === 6), JSON.stringify(book.data.sells));
  check("Order book's last trade reflects the fill that just happened", book.data.lastTrade && book.data.lastTrade.price === 5 && book.data.lastTrade.quantity === 4, JSON.stringify(book.data.lastTrade));

  // --- A buyer who bids ABOVE the best ask gets filled at the (better) resting price, refunded the difference ---
  const buyerCoinBefore = userRow(buyerName).coin;
  const buy2 = await placeOrder(buyerToken, "buy", "Magic", 3, 8);
  check("Above-ask buy order accepted and fully filled", buy2.status === 201 && buy2.data.order.status === "filled", JSON.stringify(buy2.data));
  check("Buyer paid the resting ask (5), not their own higher bid (8): -15 coin, not -24", userRow(buyerName).coin === buyerCoinBefore - 15, `coin=${userRow(buyerName).coin}, before=${buyerCoinBefore}`);
  const sell1After2 = get("SELECT * FROM market_orders WHERE id = ?", [sell1.data.order.id]);
  check("Resting sell order's remaining dropped again (6 -> 3)", sell1After2.remaining === 3, `remaining=${sell1After2.remaining}`);

  // --- Self-trades never match, even when the price would otherwise cross ---
  const sellerBuyBefore = userRow(sellerName).coin;
  seedBalance(sellerName, { coin: 100 }); // give the seller enough coin to legitimately place this bid
  const selfBuy = await placeOrder(sellerToken, "buy", "Magic", 2, 10); // well above their own ask of 5 -- would cross if self-matching were allowed
  check("A user's own opposite-side order does not match against their own resting order", selfBuy.status === 201 && selfBuy.data.order.status === "open" && selfBuy.data.order.remaining === 2, JSON.stringify(selfBuy.data));
  const sellStillOpen = get("SELECT * FROM market_orders WHERE id = ?", [sell1.data.order.id]);
  check("The seller's own resting sell order is untouched by their self-crossing buy", sellStillOpen.remaining === 3, `remaining=${sellStillOpen.remaining}`);

  // --- Cancelling an open order refunds whatever's left of the escrow ---
  const cancelSelfBuy = await api(sellerToken, `/market/orders/${selfBuy.data.order.id}/cancel`, { method: "POST" });
  check("Cancel succeeds", cancelSelfBuy.status === 200, JSON.stringify(cancelSelfBuy.data));
  check("Cancelling the buy order refunds its escrowed coin (2*10=20)", cancelSelfBuy.data.user.coin === 20 + 100 - 20, `coin=${cancelSelfBuy.data.user.coin}`);
  const cancelledOrder = get("SELECT * FROM market_orders WHERE id = ?", [selfBuy.data.order.id]);
  check("Cancelled order's status and remaining reflect the cancellation", cancelledOrder.status === "cancelled" && cancelledOrder.remaining === 0);

  const cancelSell = await api(sellerToken, `/market/orders/${sell1.data.order.id}/cancel`, { method: "POST" });
  check("Cancelling the remaining sell order refunds the leftover tokens (3)", cancelSell.data.user.magic_tokens === userRow(sellerName).magic_tokens, "");
  // Tokens are escrowed once, in full, when the sell order is PLACED (50 -> 40) -- fills draw
  // down from that already-escrowed pool and never touch the seller's live balance again, so
  // cancelling the unfilled remainder (3) just adds it back: 40 + 3 = 43.
  check("Refunded token amount is correct", cancelSell.data.user.magic_tokens === 43, `magic_tokens=${cancelSell.data.user.magic_tokens}`);

  // --- Insufficient funds/tokens are rejected without mutating any state ---
  const coinBefore = userRow(buyerName).coin;
  const tooExpensive = await placeOrder(buyerToken, "buy", "Magic", 1000, 1000);
  check("Unaffordable buy order is rejected (402)", tooExpensive.status === 402, JSON.stringify(tooExpensive.data));
  check("Rejected buy order does not touch the user's coin", userRow(buyerName).coin === coinBefore, `coin=${userRow(buyerName).coin}`);

  const tokensBefore = userRow(sellerName).magic_tokens;
  const tooMuchToSell = await placeOrder(sellerToken, "sell", "Magic", 1000, 5);
  check("Selling more tokens than owned is rejected (402)", tooMuchToSell.status === 402, JSON.stringify(tooMuchToSell.data));
  check("Rejected sell order does not touch the user's tokens", userRow(sellerName).magic_tokens === tokensBefore, `magic_tokens=${userRow(sellerName).magic_tokens}`);

  // --- Basic input validation ---
  check("Invalid side is rejected (400)", (await placeOrder(buyerToken, "trade", "Magic", 1, 1)).status === 400);
  check("Invalid token type is rejected (400)", (await placeOrder(buyerToken, "buy", "Gold", 1, 1)).status === 400);
  check("Non-integer quantity is rejected (400)", (await placeOrder(buyerToken, "buy", "Magic", 1.5, 1)).status === 400);
  check("Zero price is rejected (400)", (await placeOrder(buyerToken, "buy", "Magic", 1, 0)).status === 400);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error("CRASHED:", e); process.exitCode = 1; });
