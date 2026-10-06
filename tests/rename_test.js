// Admin-forced renames (index.js POST /admin/players/:id/force-rename, POST /account/rename) against a
// running DEV server that has a known admin token. Never point this at prod.
//   ADMIN_TOKEN=<the server's token> BASE=http://localhost:3011 node tests/rename_test.js
// Skips (and says so) if ADMIN_TOKEN isn't set.
const { uid } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting

const BASE = process.env.BASE || "http://localhost:3001";
const ADMIN = process.env.ADMIN_TOKEN;
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) passed++; else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}
async function call(path, { token, admin, method = "GET", body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(admin ? { "X-Admin-Token": ADMIN } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch { /* empty */ }
  return { status: res.status, data };
}

(async () => {
  if (!ADMIN) { console.log("(skipped -- set ADMIN_TOKEN to the server's admin token)\n0 passed, 0 failed"); return; }
  const sfx = uid().slice(0, 6);
  const victimName = `Vict${sfx}`, impName = `Imp${sfx}`, pw = "password123";
  const victim = (await call("/signup", { method: "POST", body: { username: victimName, password: pw } })).data;
  const imp = (await call("/signup", { method: "POST", body: { username: impName, password: pw } })).data;
  await call("/chat/messages", { token: imp.token, method: "POST", body: { body: "hello from the impostor" } });

  // --- Admin forces the rename ---
  const forced = await call(`/admin/players/${imp.user.id}/force-rename`, { admin: true, method: "POST" });
  check("admin force-rename succeeds", forced.status === 200 && /^Guest-\d{6}$/.test(forced.data.placeholder) && forced.data.oldName === impName, JSON.stringify(forced.data));
  const placeholder = forced.data.placeholder;
  const noAdmin = await call(`/admin/players/${imp.user.id}/force-rename`, { method: "POST" });
  check("force-rename needs the admin token", noAdmin.status === 403);
  const me = await call("/me", { token: imp.token });
  check("the player is renamed at once and flagged", me.data.user.username === placeholder && me.data.user.must_rename === 1, JSON.stringify(me.data.user));
  const chat = await call("/chat/messages", { token: victim.token });
  const theirs = chat.data.messages.filter((m) => m.user_id === imp.user.id);
  check("open chats are told about the rename on their next poll", (chat.data.renames || []).some((r) => r.userId === imp.user.id && r.username === placeholder), JSON.stringify(chat.data.renames));
  check("their chat history shows the placeholder, not the old name", theirs.length > 0 && theirs.every((m) => m.username === placeholder), JSON.stringify(theirs.map((m) => m.username)));
  const detail = await call(`/admin/players/${imp.user.id}`, { admin: true });
  check("the admin page shows the rename as pending, with the old name", detail.data.user.must_rename === 1 && detail.data.user.previous_username === impName, JSON.stringify(detail.data.user));

  // --- They can still get in with the old name while it's pending ---
  const oldLogin = await call("/login", { method: "POST", body: { username: impName, password: pw } });
  check("the old name still logs in while the rename is pending", oldLogin.status === 200, JSON.stringify(oldLogin.data));
  const wrongPw = await call("/login", { method: "POST", body: { username: impName, password: "nope123456" } });
  check("...but only with the right password", wrongPw.status === 401);

  // --- Picking the new name, under the normal rules ---
  const lookalike = await call("/account/rename", { token: imp.token, method: "POST", body: { username: victimName.replace("i", "I") } });
  check("the new name can't look like another player's", lookalike.status === 409, JSON.stringify(lookalike.data));
  const guestPrefix = await call("/account/rename", { token: imp.token, method: "POST", body: { username: "Guest-777777" } });
  check("the new name can't use the reserved Guest prefix", guestPrefix.status === 400);
  const newName = `Fresh${sfx}`;
  const ok = await call("/account/rename", { token: imp.token, method: "POST", body: { username: newName } });
  check("a valid new name is accepted", ok.status === 200 && ok.data.username === newName, JSON.stringify(ok.data));
  const after = await call("/me", { token: imp.token });
  check("the flag is cleared and the name updated", after.data.user.username === newName && after.data.user.must_rename === 0);
  const chat2 = await call("/chat/messages", { token: victim.token });
  check("their chat history follows the new name", chat2.data.messages.filter((m) => m.user_id === imp.user.id).every((m) => m.username === newName));
  const oldLoginAfter = await call("/login", { method: "POST", body: { username: impName, password: pw } });
  check("the old name no longer logs in once they've renamed", oldLoginAfter.status === 401);
  const again = await call("/account/rename", { token: imp.token, method: "POST", body: { username: `Other${sfx}` } });
  check("a player can't rename freely when no rename is required", again.status === 400);
  const victimRename = await call("/account/rename", { token: victim.token, method: "POST", body: { username: `Nope${sfx}` } });
  check("an ordinary player can't use the rename route", victimRename.status === 400);

  // --- Admin deleting a chat message reaches pages that already show it ---
  const posted = await call("/chat/messages", { token: victim.token, method: "POST", body: { body: "delete me please" } });
  const since = posted.data.message.id - 1;
  const del = await call(`/admin/chat/${posted.data.message.id}/delete`, { admin: true, method: "POST" });
  check("admin can delete a chat message", del.status === 200);
  const poll = await call(`/chat/messages?sinceId=${since}`, { token: imp.token });
  check("an open chat's next poll lists the deleted message for removal", (poll.data.removedIds || []).includes(posted.data.message.id) && !poll.data.messages.some((m) => m.id === posted.data.message.id), JSON.stringify(poll.data.removedIds));
  // --- An account deletion takes its messages off open chats too ---
  const talker = (await call("/signup", { method: "POST", body: { username: `Talk${sfx}`, password: pw } })).data;
  const said = await call("/chat/messages", { token: talker.token, method: "POST", body: { body: "about to delete my account" } });
  await call("/account/delete", { token: talker.token, method: "POST", body: { password: pw } });
  const poll2 = await call(`/chat/messages?sinceId=${said.data.message.id}`, { token: imp.token });
  check("a deleted account's messages are listed for removal too", (poll2.data.removedIds || []).includes(said.data.message.id), JSON.stringify(poll2.data.removedIds));

  // --- Admin cancels all of a player's open market orders, each refunded like a normal cancel ---
  {
    const { run: dbRun, get: dbGet } = require("../db.js");
    dbRun("UPDATE users SET coin = 1000, magic_tokens = 20 WHERE id IN (?, ?)", [imp.user.id, victim.user.id]);
    const place = (token, side, quantity, price) => call("/market/orders", { token, method: "POST", body: { side, tokenType: "Magic", quantity, price } });
    await place(imp.token, "sell", 4, 500);   // escrows 4 Magic
    await place(imp.token, "sell", 2, 600);   // escrows 2 Magic
    await place(imp.token, "buy", 3, 1);      // escrows 3 coin
    const other = await place(victim.token, "sell", 1, 700);
    const before = dbGet("SELECT coin, magic_tokens FROM users WHERE id = ?", [imp.user.id]);
    const noAdmin = await call(`/admin/players/${imp.user.id}/cancel-orders`, { method: "POST" });
    check("cancelling a player's orders needs the admin token", noAdmin.status === 403);
    const cancelled = await call(`/admin/players/${imp.user.id}/cancel-orders`, { admin: true, method: "POST" });
    check("admin cancels every open order the player has", cancelled.status === 200 && cancelled.data.cancelled === 3, JSON.stringify(cancelled.data));
    const after = dbGet("SELECT coin, magic_tokens FROM users WHERE id = ?", [imp.user.id]);
    check("sell orders refund their tokens and buy orders their coin", after.magic_tokens === before.magic_tokens + 6 && after.coin === before.coin + 3, JSON.stringify({ before, after }));
    check("none of their orders are left open", dbGet("SELECT COUNT(*) n FROM market_orders WHERE user_id = ? AND status = 'open'", [imp.user.id]).n === 0);
    check("another player's orders are untouched", dbGet("SELECT status FROM market_orders WHERE id = ?", [other.data.order.id]).status === "open");
    await call(`/market/orders/${other.data.order.id}/cancel`, { token: victim.token, method: "POST" });
  }

  for (const t of [victim.token, imp.token]) await call("/account/delete", { token: t, method: "POST", body: { password: pw } });
  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
})().catch((e) => { console.error(e); exitAfterCleanup(1); });
