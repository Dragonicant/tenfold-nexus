// Dev tool: fills the token market with a realistic spread of resting buy/sell orders (plus one
// completed trade per token, so "Last trade" shows a price) -- for eyeballing the Market screen
// with something in it. Run against a server you're already running locally:
//
//   node tools/seed_market.js            (defaults to http://localhost:3001)
//   BASE=http://localhost:3011 node tools/seed_market.js
//
// Orders go through the real POST /market/orders route (so matching/escrow behave exactly as they
// do for players), placed by three bot accounts: mktbot_ada, mktbot_bram, mktbot_cyra. Rerunning
// logs the same bots back in and tops up their coin/tokens, then adds another round of orders --
// clear them with `node tools/seed_market.js --clear` (cancels every open bot order).
// The bots are ordinary accounts in your local game.db; they show up on the leaderboard.
const { run } = require("../db.js");

const BASE = process.env.BASE || "http://localhost:3001";
const PASSWORD = "mktbot-dev-only";
// Four bots so none exceeds the market's 3-open-orders-per-token cap (index.js MAX_OPEN_ORDERS_PER_TOKEN).
const BOTS = ["mktbot_ada", "mktbot_bram", "mktbot_cyra", "mktbot_dov"];
const TOKENS = ["Magic", "Melee", "Ranged"];

async function call(path, { token, method = "GET", body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${data.error || JSON.stringify(data)}`);
  return data;
}

async function botToken(username) {
  try {
    return (await call("/signup", { method: "POST", body: { username, password: PASSWORD } })).token;
  } catch (e) {
    if (!/409/.test(e.message)) throw e;
    return (await call("/login", { method: "POST", body: { username, password: PASSWORD } })).token;
  }
}

async function main() {
  const tokens = {};
  for (const name of BOTS) tokens[name] = await botToken(name);

  if (process.argv.includes("--clear")) {
    let cancelled = 0;
    for (const name of BOTS) {
      const { orders } = await call("/market/orders/mine", { token: tokens[name] });
      for (const o of orders) { await call(`/market/orders/${o.id}/cancel`, { token: tokens[name], method: "POST" }); cancelled++; }
    }
    console.log(`Cancelled ${cancelled} open bot orders.`);
    return;
  }

  // Enough coin/tokens to escrow every order below, several times over.
  for (const name of BOTS) {
    run("UPDATE users SET coin = 100000, magic_tokens = 500, melee_tokens = 500, ranged_tokens = 500 WHERE username = ?", [name]);
  }

  const place = (bot, side, tokenType, quantity, price) =>
    call("/market/orders", { token: tokens[bot], method: "POST", body: { side, tokenType, quantity, price } });

  let placed = 0;
  for (const [i, tokenType] of TOKENS.entries()) {
    const mid = 20 + i * 6; // a different price level per token so the three books don't look identical
    // One crossing pair first, so the book has a real last trade at `mid`.
    await place("mktbot_ada", "sell", tokenType, 3, mid);
    await place("mktbot_bram", "buy", tokenType, 3, mid);
    // Then resting orders: bids below mid, asks above, from different bots, with a few repeated
    // prices so some book levels aggregate more than one order.
    const spread = [
      ["mktbot_bram", "buy", 5, mid - 1], ["mktbot_cyra", "buy", 12, mid - 2], ["mktbot_ada", "buy", 4, mid - 2],
      ["mktbot_cyra", "buy", 20, mid - 4], ["mktbot_bram", "buy", 8, mid - 6],
      ["mktbot_cyra", "sell", 6, mid + 1], ["mktbot_ada", "sell", 10, mid + 2], ["mktbot_bram", "sell", 3, mid + 2],
      ["mktbot_ada", "sell", 15, mid + 4], ["mktbot_dov", "sell", 25, mid + 7],
    ];
    for (const [bot, side, qty, price] of spread) { await place(bot, side, tokenType, qty, price); placed++; }
  }
  console.log(`Placed ${placed} resting orders (+ 3 trades) across Magic/Melee/Ranged on ${BASE}.`);
  console.log(`Remove them later with: node tools/seed_market.js --clear`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
