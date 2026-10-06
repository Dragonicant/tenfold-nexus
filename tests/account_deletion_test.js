// Drives the REAL running server's account deletion endpoint over HTTP, then checks the
// database directly -- this touches irreversible data deletion, so it gets the same real-server-
// plus-real-DB-assertion treatment as market_test.js. Requires the server to already be running
// on :3001 (node index.js). Run: node account_deletion_test.js
const { uid, testName } = require("./testNames.js");
require("./testAccounts.js"); // deletes this run's throwaway accounts when the run ends
const { get, all, run } = require("../db.js");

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

async function main() {
  const suffix = uid();
  const nameA = `deleteme_${suffix}`;
  const nameB = `cparty_${suffix}`;
  const tokenA = await signup(nameA);
  const tokenB = await signup(nameB);
  const userA = get("SELECT id FROM users WHERE username = ?", [nameA]);
  const userB = get("SELECT id FROM users WHERE username = ?", [nameB]);

  // Give A real data across every table that should be erased.
  await api(tokenA, "/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Water" }) });
  await api(tokenA, "/campaign/attempt", { method: "POST" }); // no active roster -> fails, but exercises the path; battle only recorded on success
  await api(tokenA, "/chat/messages", { method: "POST", body: JSON.stringify({ body: "hello, I will soon be deleted" }) });

  // A real trade between A and B, so market_trades has a row naming BOTH of them -- this is the
  // case that must survive A's deletion intact, since it's also B's legitimate data. A bids
  // ABOVE every bid already resting on this shared dev database's book, then B sells at that
  // price: a sell fills against the highest bid first, so it can only match A's -- whatever other
  // orders (earlier runs, tools/seed_market.js) happen to be sitting there.
  const topBid = get("SELECT MAX(price) AS p FROM market_orders WHERE status = 'open' AND side = 'buy' AND token_type = 'Magic'").p || 0;
  const tradePrice = topBid + 1;
  run("UPDATE users SET coin = ? WHERE id = ?", [tradePrice + 1000, userA.id]);
  await api(tokenA, "/market/orders", { method: "POST", body: JSON.stringify({ side: "buy", tokenType: "Magic", quantity: 1, price: tradePrice }) });
  run("UPDATE users SET magic_tokens = 5 WHERE id = ?", [userB.id]);
  await api(tokenB, "/market/orders", { method: "POST", body: JSON.stringify({ side: "sell", tokenType: "Magic", quantity: 1, price: tradePrice }) });
  const tradeBefore = get("SELECT * FROM market_trades WHERE buyer_id = ? AND seller_id = ?", [userA.id, userB.id]);
  check("Sanity: the A/B trade actually happened before we test deletion", !!tradeBefore, "");

  // A real duel between A and B (A forfeits at once), so chat has a system announcement naming
  // both -- it must be announced, and then erased along with A (it carries A's username).
  await api(tokenB, "/characters", { method: "POST", body: JSON.stringify({ cls: "Ranged", aff: "Bow" }) });
  const charA = get("SELECT id FROM characters WHERE user_id = ?", [userA.id]);
  const charB = get("SELECT id FROM characters WHERE user_id = ?", [userB.id]);
  const challenge = await api(tokenA, "/duel/challenges", { method: "POST", body: JSON.stringify({ targetUserId: userB.id, characterIds: [charA.id] }) });
  const accepted = await api(tokenB, `/duel/challenges/${challenge.data.challenge && challenge.data.challenge.id}/accept`, { method: "POST", body: JSON.stringify({ characterIds: [charB.id] }) });
  check("Sanity: A and B are in a live duel", accepted.status === 200, JSON.stringify(accepted.data));
  await api(tokenA, "/duel/battle/forfeit", { method: "POST" });
  const chat = await api(tokenB, "/chat/messages");
  const announcement = (chat.data.messages || []).find((m) => m.event && m.event.type === "duel_result" && m.event.players.includes(nameA));
  check("A resolved duel is announced in chat", !!announcement, JSON.stringify(chat.data).slice(0, 300));
  check("The announcement names the right winner, loser and forfeit",
    announcement && announcement.user_id === null && announcement.event.winner === nameB && announcement.event.loser === nameA && announcement.event.forfeit === true,
    JSON.stringify(announcement));

  check("A has at least one character before deletion", all("SELECT * FROM characters WHERE user_id = ?", [userA.id]).length > 0);
  check("A has at least one chat message before deletion", all("SELECT * FROM chat_messages WHERE user_id = ?", [userA.id]).length > 0);

  // The daily Arena and the automation counters also hold this account's data (and the Arena rows reference users, so
  // forgetting them would make the delete itself fail).
  run("INSERT INTO arena_entries (user_id, team_id) VALUES (?, 1)", [userA.id]);
  run("INSERT INTO arena_ratings (user_id, rating, wins, losses, draws) VALUES (?, 1010, 1, 0, 0), (?, 990, 0, 1, 0)", [userA.id, userB.id]);
  run("INSERT INTO arena_checks (user_id, day, ok, problem, checked_at) VALUES (?, '2026-10-01', 1, NULL, '2026-10-01T00:00:00Z')", [userA.id]);
  run("INSERT INTO arena_snapshots (day, user_id, rating, setup_json) VALUES ('2026-10-01', ?, 1000, '[]')", [userA.id]);
  run("INSERT INTO arena_fights (day, a_user_id, b_user_id, status, winner, turn_log_json) VALUES ('2026-10-01', ?, ?, 'done', 'L', '{}')", [userA.id, userB.id]);
  run("INSERT INTO automation_days (user_id, day, hours, actions) VALUES (?, '2026-10-01', 3, 5)", [userA.id]);
  run("INSERT INTO arena_seen (user_id, day) VALUES (?, '2026-10-01')", [userA.id]);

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
  check("B's copy of the duel survives, unlinked from A", all("SELECT * FROM battles WHERE user_id = ? AND opponent_kind = 'pvp_user'", [userB.id]).length > 0 && all("SELECT * FROM battles WHERE opponent_user_id = ?", [userA.id]).length === 0);
  const namesIn = (uid) => all("SELECT turn_log_json FROM battles WHERE user_id = ? AND opponent_kind = 'pvp_user'", [uid]).map((r) => JSON.parse(r.turn_log_json));
  check("B's copy of the duel no longer names A", namesIn(userB.id).every((l) => l.rightName === "deleted account" && !l.title.includes(nameA) && l.leftName === nameB),
    JSON.stringify(namesIn(userB.id).map((l) => [l.title, l.leftName, l.rightName])));
  check("Duel announcements naming A are gone", all("SELECT * FROM chat_messages WHERE subject_a_id = ? OR subject_b_id = ?", [userA.id, userA.id]).length === 0);
  check("User A's market orders are gone", all("SELECT * FROM market_orders WHERE user_id = ?", [userA.id]).length === 0);

  check("User A's Arena entry, rating, check, frozen team and fights are gone",
    ["arena_entries", "arena_ratings", "arena_checks", "arena_snapshots", "arena_seen"].every((t) => all(`SELECT 1 FROM ${t} WHERE user_id = ?`, [userA.id]).length === 0)
    && all("SELECT 1 FROM arena_fights WHERE a_user_id = ? OR b_user_id = ?", [userA.id, userA.id]).length === 0);
  check("User A's automation counters are gone", all("SELECT 1 FROM automation_days WHERE user_id = ?", [userA.id]).length === 0);
  check("B's own Arena rating survives A's deletion", all("SELECT 1 FROM arena_ratings WHERE user_id = ?", [userB.id]).length === 1);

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

  // --- Deleting an account DURING a live duel ends the duel cleanly (it used to leave a duel whose
  // finish failed its foreign key -- a 500 for the opponent, or a crash from the duel sweep timer) ---
  const nameC = `middue_${suffix}`, nameD = `midopp_${suffix}`;
  const tokenC = await signup(nameC), tokenD = await signup(nameD);
  const userC = get("SELECT id FROM users WHERE username = ?", [nameC]);
  const userD = get("SELECT id FROM users WHERE username = ?", [nameD]);
  await api(tokenC, "/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
  await api(tokenD, "/characters", { method: "POST", body: JSON.stringify({ cls: "Ranged", aff: "Bow" }) });
  const charC = get("SELECT id FROM characters WHERE user_id = ?", [userC.id]);
  const charD = get("SELECT id FROM characters WHERE user_id = ?", [userD.id]);
  const midChallenge = await api(tokenC, "/duel/challenges", { method: "POST", body: JSON.stringify({ targetUserId: userD.id, characterIds: [charC.id] }) });
  await api(tokenD, `/duel/challenges/${midChallenge.data.challenge.id}/accept`, { method: "POST", body: JSON.stringify({ characterIds: [charD.id] }) });
  const midDelete = await api(tokenC, "/account/delete", { method: "POST", body: JSON.stringify({ password: "password123" }) });
  check("Deleting an account mid-duel succeeds", midDelete.status === 200, JSON.stringify(midDelete.data));
  const oppView = await api(tokenD, "/duel/battle");
  check("The opponent sees the duel as won by forfeit, not stuck", oppView.status === 200 && oppView.data.state.finished && oppView.data.state.winner === "L" && oppView.data.state.forfeit === "opponent", JSON.stringify(oppView.data));
  check("The opponent's copy of that duel survives, unlinked", all("SELECT * FROM battles WHERE user_id = ? AND opponent_kind = 'pvp_user'", [userD.id]).length === 1 && all("SELECT * FROM battles WHERE opponent_user_id = ?", [userC.id]).length === 0);
  check("The opponent's copy of that duel no longer names the deleted account", namesIn(userD.id).every((l) => l.rightName === "deleted account" && !l.title.includes(nameC)),
    JSON.stringify(namesIn(userD.id).map((l) => [l.title, l.rightName])));
  await api(tokenD, "/account/delete", { method: "POST", body: JSON.stringify({ password: "password123" }) });
  run("DELETE FROM arena_ratings WHERE user_id = ?", [userB.id]); // B (this test's own account) is cleaned up by the suite's own conventions

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error("CRASHED:", e); process.exitCode = 1; });
