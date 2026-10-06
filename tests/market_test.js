// Drives the REAL running server's token market endpoints over HTTP -- signup, seed balances
// directly via the DB (the normal way to earn tokens is slow/probabilistic ladder wins, not
// something a fast test should depend on), then exercise the actual matching engine exactly the
// way a browser would call it. Requires the server to already be running on :3001 (node index.js).
// Run: node market_test.js
const { uid, testName } = require("./testNames.js");
require("./testAccounts.js"); // deletes this run's throwaway accounts when the run ends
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

  // --- Taking a listed order directly (POST /market/orders/:id/take) ---
  {
    // Same reason as the Magic book above: demo bots' Ranged orders would cross with these.
    run("UPDATE market_orders SET remaining = 0, status = 'cancelled' WHERE status = 'open' AND token_type = 'Ranged'");
    const sfx = uid();
    const makerName = `mkt_maker_${sfx}`, takerName = `mkt_taker_${sfx}`;
    const makerToken = await signup(makerName), takerToken = await signup(takerName);
    seedBalance(makerName, { coin: 1000, ranged_tokens: 20 });
    seedBalance(takerName, { coin: 100, ranged_tokens: 10 });
    const ask = await placeOrder(makerToken, "sell", "Ranged", 8, 7); // maker lists 8 Ranged at 7 coin
    const askId = ask.data.order.id;

    const own = await api(makerToken, `/market/orders/${askId}/take`, { method: "POST", body: JSON.stringify({ quantity: 1 }) });
    check("You can't take your own order (409)", own.status === 409, JSON.stringify(own.data));
    const capped = await api(takerToken, `/market/orders/${askId}/take`, { method: "POST", body: JSON.stringify({ quantity: 50 }) });
    check("Asking for more than the order holds takes just what's there", capped.status === 200 && capped.data.trade.quantity === 8, JSON.stringify(capped.data));
    let t = userRow(takerName), m = userRow(makerName);
    check("Buying from a sell order: taker pays price x qty and gets the tokens", t.coin === 100 - 56 && t.ranged_tokens === 10 + 8, JSON.stringify(t));
    check("...and the maker is paid (their tokens were already escrowed)", m.coin === 1000 + 56 && m.ranged_tokens === 20 - 8, JSON.stringify(m));
    check("A fully taken order is filled and gone", get("SELECT status FROM market_orders WHERE id = ?", [askId]).status === "filled");
    const gone = await api(takerToken, `/market/orders/${askId}/take`, { method: "POST", body: JSON.stringify({ quantity: 1 }) });
    check("Taking an order that's already gone is refused (409)", gone.status === 409);
    check("The take is recorded as a trade", !!get("SELECT id FROM market_trades WHERE sell_order_id = ?", [askId]));

    const bid = await placeOrder(makerToken, "buy", "Ranged", 5, 9); // maker bids 5 Ranged at 9 coin (escrows 45)
    const bidId = bid.data.order.id;
    t = userRow(takerName); m = userRow(makerName);
    const sell = await api(takerToken, `/market/orders/${bidId}/take`, { method: "POST", body: JSON.stringify({ quantity: 3 }) });
    const t2 = userRow(takerName), m2 = userRow(makerName);
    check("Selling into a buy order: taker gives tokens and gets price x qty", sell.status === 200 && t2.ranged_tokens === t.ranged_tokens - 3 && t2.coin === t.coin + 27, JSON.stringify({ t: [t.coin, t.ranged_tokens], t2: [t2.coin, t2.ranged_tokens] }));
    check("...and the maker gets the tokens (their coin was already escrowed)", m2.ranged_tokens === m.ranged_tokens + 3 && m2.coin === m.coin);
    const partial = get("SELECT status, remaining FROM market_orders WHERE id = ?", [bidId]);
    check("A partly taken order stays open with the rest", partial.status === "open" && partial.remaining === 2, JSON.stringify(partial));
    seedBalance(takerName, { ranged_tokens: 0 });
    const noTokens = await api(takerToken, `/market/orders/${bidId}/take`, { method: "POST", body: JSON.stringify({ quantity: 1 }) });
    check("Selling tokens you don't have is refused (409)", noTokens.status === 409);
    seedBalance(takerName, { coin: 0 });
    const ask2 = await placeOrder(makerToken, "sell", "Ranged", 2, 5);
    const broke = await api(takerToken, `/market/orders/${ask2.data.order.id}/take`, { method: "POST", body: JSON.stringify({ quantity: 1 }) });
    check("Buying without enough coin is refused (409)", broke.status === 409);
    check("A bad quantity is refused (400)", (await api(takerToken, `/market/orders/${bidId}/take`, { method: "POST", body: JSON.stringify({ quantity: 0 }) })).status === 400);
    for (const tok of [makerToken, takerToken]) await api(tok, "/account/delete", { method: "POST", body: JSON.stringify({ password: "password123" }) });
  }

  // --- At most 3 open orders per token per player (MAX_OPEN_ORDERS_PER_TOKEN) ---
  {
    run("UPDATE market_orders SET remaining = 0, status = 'cancelled' WHERE status = 'open' AND token_type IN ('Melee', 'Magic')");
    const sfx = uid();
    const spamName = `mkt_spam_${sfx}`, otherName = `mkt_other_${sfx}`;
    const spamToken = await signup(spamName), otherToken = await signup(otherName);
    seedBalance(spamName, { coin: 1000, melee_tokens: 50, magic_tokens: 50 });
    seedBalance(otherName, { coin: 1000, melee_tokens: 50 });
    const placed = [];
    for (let k = 0; k < 3; k++) placed.push(await placeOrder(spamToken, "sell", "Melee", 1, 90 + k)); // high asks: nothing fills
    check("three open orders in one token are allowed", placed.every((r) => r.status === 201), JSON.stringify(placed.map((r) => r.status)));
    const fourth = await placeOrder(spamToken, "buy", "Melee", 1, 1);
    check("a fourth open order in the same token is refused (buys and sells count together)", fourth.status === 409 && /at most 3/.test(fourth.data.error || ""), JSON.stringify(fourth.data));
    const otherToken1 = await placeOrder(spamToken, "sell", "Magic", 1, 90);
    check("the cap is per token -- another token still takes orders", otherToken1.status === 201, JSON.stringify(otherToken1.data));
    await api(spamToken, `/market/orders/${placed[0].data.order.id}/cancel`, { method: "POST" });
    const afterCancel = await placeOrder(spamToken, "sell", "Melee", 1, 95);
    check("cancelling one frees a slot", afterCancel.status === 201, JSON.stringify(afterCancel.data));
    const listing = await placeOrder(otherToken, "sell", "Melee", 2, 5);
    const take = await api(spamToken, `/market/orders/${listing.data.order.id}/take`, { method: "POST", body: JSON.stringify({ quantity: 1 }) });
    check("buying from a listing works even at the cap (it never rests in the book)", take.status === 200, JSON.stringify(take.data));
    for (const tok of [spamToken, otherToken]) await api(tok, "/account/delete", { method: "POST", body: JSON.stringify({ password: "password123" }) });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error("CRASHED:", e); process.exitCode = 1; });
