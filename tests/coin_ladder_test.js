// Drives the REAL running server's coin ladders (see coin-economy-spec.md and game/coinLadders.js):
// a coin run spends tokens on ENTRY (a loss still costs them), pays coin only on a WIN, shares the
// one cooldown ring with every other battle, is blocked without tokens or below Tier 2, and its
// repeat stops itself (with a notice) when tokens run out. The token cost is checked against the
// token run's own yield -- the spec's locked rule. Requires the server to already be running on
// :3001 (node index.js). Run: node tests/coin_ladder_test.js
const { uid, testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { run: dbRun, get: dbGet } = require("../db.js");
const { tokenCost, coinPayout, COIN_LADDERS } = require("../game/coinLadders.js");
const { streakReward } = require("../game/ladderStreaks.js");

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
const post = (token, path, body) => api(token, path, { method: "POST", body: JSON.stringify(body || {}) });

// A Tier 2 account (two active fighters), with the fighters' level set directly.
async function tier2Account(tag, level, tokens) {
  const username = testName(`coin_${tag}`);
  const token = await signup(username);
  const user = dbGet("SELECT id FROM users WHERE username = ?", [username]);
  await post(token, "/characters", { cls: "Magic", aff: "Fire" });
  dbRun("UPDATE users SET tier = 2, coin = 5000 WHERE id = ?", [user.id]); // recruiting needs Tier 2 + 1000 coin; slot 1 needs Tier 2 too
  const b = await post(token, "/characters", { cls: "Melee", aff: "Smash" });
  await post(token, `/characters/${b.data.character.id}/activate`, { slotPosition: 1 });
  dbRun("UPDATE characters SET level = ? WHERE user_id = ?", [level, user.id]);
  dbRun("UPDATE users SET magic_tokens = ?, melee_tokens = ?, ranged_tokens = ? WHERE id = ?", [tokens.Magic || 0, tokens.Melee || 0, tokens.Ranged || 0, user.id]);
  return { token, id: user.id };
}
const tokensOf = (id) => dbGet("SELECT magic_tokens, melee_tokens, ranged_tokens, coin FROM users WHERE id = ?", [id]);
const clearRing = (id) => dbRun("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL WHERE id = ?", [id]);

async function main() {
  // --- The locked rule: cost reads from the token run's yield ---
  check("Coin run cost equals a token run's yield at every tier", [1, 2, 3, 4, 5].every((t) => tokenCost(t) === streakReward(t, 1)));

  // --- Blocked below Tier 2 ---
  {
    const username = testName("coin_t1");
    const token = await signup(username);
    const id = dbGet("SELECT id FROM users WHERE username = ?", [username]).id;
    await post(token, "/characters", { cls: "Magic", aff: "Fire" });
    dbRun("UPDATE users SET melee_tokens = 50 WHERE id = ?", [id]);
    const r = await post(token, "/ladder/coin/start", { role: "Stall" });
    check("Coin ladder is refused below Tier 2 (403)", r.status === 403, JSON.stringify(r.data));
  }

  // --- Blocked without tokens (nothing starts) ---
  {
    const { token, id } = await tier2Account("broke", 200, {});
    const r = await post(token, "/ladder/coin/start", { role: "Stall" });
    check("A coin run without tokens is refused (402)", r.status === 402 && /costs 2 Melee tokens/.test(r.data.error), JSON.stringify(r.data));
    check("...and started nothing (no ring, no battle)", dbGet("SELECT cooldown_ends_at FROM users WHERE id = ?", [id]).cooldown_ends_at === null && dbGet("SELECT COUNT(*) AS n FROM battles WHERE user_id = ?", [id]).n === 0);
  }

  // --- A win: tokens spent on entry, coin paid ---
  {
    const { token, id } = await tier2Account("win", 200, { Magic: 10 });
    const before = tokensOf(id);
    const r = await post(token, "/ladder/coin/start", { role: "Speedster" });
    const after = tokensOf(id);
    check("A winning coin run spends the tokens and pays coinPayout", r.status === 200 && r.data.winner === "L" && r.data.coinAwarded === coinPayout("Speedster", 2) && after.coin === before.coin + r.data.coinAwarded && after.magic_tokens === before.magic_tokens - 2, JSON.stringify({ d: r.data.winner, c: r.data.coinAwarded, before, after }));
    check("Speedster eats Magic tokens (and only those)", after.melee_tokens === before.melee_tokens && after.ranged_tokens === before.ranged_tokens);
  }

  // --- A loss: tokens still spent, no coin ---
  {
    const { token, id } = await tier2Account("lose", 1, { Ranged: 10 });
    let lost = null;
    for (let i = 0; i < 6 && !lost; i++) {
      clearRing(id);
      const before = tokensOf(id);
      const r = await post(token, "/ladder/coin/start", { role: "Breaker" });
      const after = tokensOf(id);
      check("Every coin run spends exactly tokenCost tokens on entry", before.ranged_tokens - after.ranged_tokens === 2, `${before.ranged_tokens} -> ${after.ranged_tokens}`);
      if (r.data.winner !== "L") lost = { r, before, after };
    }
    check("A LOSING coin run cost the tokens and paid no coin", lost && lost.r.data.coinAwarded === 0 && lost.after.coin === lost.before.coin, JSON.stringify(lost && lost.r.data.coinAwarded));
  }

  // --- Ticks: mid-ring the run queues and spends nothing until it fires ---
  {
    const { token, id } = await tier2Account("ring", 200, { Ranged: 10 });
    await post(token, "/ladder/coin/start", { role: "Breaker" });
    const mid = await post(token, "/ladder/coin/start", { role: "Breaker" });
    check("A coin run during the ring is queued, not fired", mid.data.queued === true && tokensOf(id).ranged_tokens === 8 && dbGet("SELECT COUNT(*) AS n FROM battles WHERE user_id = ?", [id]).n === 1, JSON.stringify(mid.data));
    dbRun("UPDATE users SET cooldown_ends_at = ? WHERE id = ?", [new Date(Date.now() - 1000).toISOString(), id]);
    await api(token, "/me");
    const queue = JSON.parse(dbGet("SELECT queued_action_json FROM users WHERE id = ?", [id]).queued_action_json);
    check("...and fires (spending tokens) once the ring ends, still repeating", dbGet("SELECT COUNT(*) AS n FROM battles WHERE user_id = ?", [id]).n === 2 && tokensOf(id).ranged_tokens === 6 && queue.steps[queue.current].kind === "coin");
  }

  // --- Repeat stops itself when tokens run out, with a notice; Stop clears it ---
  {
    const { token, id } = await tier2Account("runout", 200, { Melee: 2 });
    await post(token, "/ladder/coin/start", { role: "Stall" }); // spends the last 2
    dbRun("UPDATE users SET cooldown_ends_at = ? WHERE id = ?", [new Date(Date.now() - 1000).toISOString(), id]);
    const me = await api(token, "/me");
    const cd = me.data.user.cooldown;
    check("Repeat stops itself when tokens run out, with a notice", cd.repeat === null && cd.notice && cd.notice.reason === "tokens" && cd.notice.need === 2 && dbGet("SELECT COUNT(*) AS n FROM battles WHERE user_id = ?", [id]).n === 1, JSON.stringify(cd));
    await post(token, "/repeat/stop", {});
    const me2 = await api(token, "/me");
    check("Stop clears the notice", me2.data.user.cooldown.notice === null);
  }

  // --- Manual: tokens spent at the start (forfeit refunds nothing), no coin ---
  {
    const { token, id } = await tier2Account("manual", 200, { Melee: 4 });
    const coinBefore = tokensOf(id).coin;
    const s = await post(token, "/battle/manual/start", { mode: "coin", cls: "Stall" });
    check("A manual coin run spends the tokens at the start", s.status === 201 && tokensOf(id).melee_tokens === 2, JSON.stringify(s.data));
    await post(token, "/battle/manual/forfeit", {});
    check("Forfeiting refunds nothing and pays nothing", tokensOf(id).melee_tokens === 2 && tokensOf(id).coin === coinBefore);
  }

  check("All three coin ladders exist with distinct tokens", Object.keys(COIN_LADDERS).length === 3 && new Set(Object.values(COIN_LADDERS).map((d) => d.token)).size === 3);

  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
