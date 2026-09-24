// Drives the REAL running server's /characters/:id/levelup endpoint over HTTP: cap enforcement
// (tied to the account's lifetime campaign_levels_beaten), token cost/deduction (including
// Wark's "1 of each" rule), and that campaign wins actually raise the cap. Requires the server to
// already be running on :3001 (node index.js). Run: node tests/character_level_test.js
const { uid, testName } = require("./testNames.js");
const { run: dbRun } = require("../db.js");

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
  const suffix = uid();
  const token = await signup(`levelup_${suffix}`);

  // Brand new account, 0 campaign wins -- cap is campaign_levels_beaten(0) + 1 = 1, so a fresh
  // level-1 character is already AT the cap and can't be leveled at all yet.
  const created = await api(token, "/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Slash" }) });
  check("Character created at level 1", created.data.character.level === 1, JSON.stringify(created.data));

  const blockedAtCap = await api(token, `/characters/${created.data.character.id}/levelup`, { method: "POST" });
  check("Leveling up is refused when already at the (0-win) cap of 1", blockedAtCap.status === 400, JSON.stringify(blockedAtCap.data));

  await api(token, `/characters/${created.data.character.id}/activate`, { method: "POST", body: JSON.stringify({ slotPosition: 0 }) });
  const attempt = await api(token, "/campaign/attempt", { method: "POST" });
  check("Sanity: the campaign attempt won (Water's real F1 is guaranteed for Slash too via its own track)", attempt.status === 200, JSON.stringify(attempt.data));

  const meAfterWin = await api(token, "/me");
  check("A campaign win raises campaign_levels_beaten to 1", meAfterWin.data.user.campaign_levels_beaten === 1, JSON.stringify(meAfterWin.data.user));

  // Cap is now 2. Leveling from 1 -> 2 costs `1` Melee token (currentLevel tokens, per the
  // linear cost curve) -- should fail with 0 tokens, then succeed once granted exactly enough.
  // Tokens are seeded directly in the DB (like account_deletion_test.js does) rather than farmed
  // via a real ladder win, since ladder opponents are randomized and not guaranteed winnable --
  // this test's job is the leveling endpoint's own logic, not re-proving ladder farming works.
  const noTokens = await api(token, `/characters/${created.data.character.id}/levelup`, { method: "POST" });
  check("Leveling up with 0 tokens is refused (402)", noTokens.status === 402, JSON.stringify(noTokens.data));

  dbRun("UPDATE users SET melee_tokens = 1 WHERE username = ?", [`levelup_${suffix}`]);
  const leveled = await api(token, `/characters/${created.data.character.id}/levelup`, { method: "POST" });
  check("Leveling up succeeds once enough tokens are available", leveled.status === 200 && leveled.data.character.level === 2, JSON.stringify(leveled.data));
  check("The Melee token was actually spent", leveled.data.tokens && leveled.data.tokens.melee_tokens === 0, JSON.stringify(leveled.data.tokens));

  const atCapAgain = await api(token, `/characters/${created.data.character.id}/levelup`, { method: "POST" });
  check("Now at the cap (2) again, a further level-up is refused even with tokens available", atCapAgain.status === 400, JSON.stringify(atCapAgain.data));

  // Wark: this account already has a character, so its usual creation toll (1 of each token
  // type -- waived only for an account's very first character) applies normally here.
  dbRun("UPDATE users SET tier = 2, coin = 5000 WHERE username = ?", [`levelup_${suffix}`]); // recruiting needs Tier 2 + 1000 coin
  const warkBlocked = await api(token, "/characters", { method: "POST", body: JSON.stringify({ cls: "Wark", aff: "Wark" }) });
  check("Wark creation is refused with insufficient tokens (all zero right now)", warkBlocked.status === 402, JSON.stringify(warkBlocked.data));

  dbRun("UPDATE users SET magic_tokens = 1, melee_tokens = 1, ranged_tokens = 1 WHERE username = ?", [`levelup_${suffix}`]);
  const warkCreated = await api(token, "/characters", { method: "POST", body: JSON.stringify({ cls: "Wark", aff: "Wark" }) });
  check("Wark creation succeeds with 1 of each token type", warkCreated.status === 201 && warkCreated.data.character.level === 1, JSON.stringify(warkCreated.data));

  // Cap is still 2 (shared account-wide, from the one campaign win earlier) -- Wark can level
  // 1 -> 2, and per the same "1 of each" rule, that costs 1 of EACH token type, not just one class
  // the way a real affinity's level-up does.
  dbRun("UPDATE users SET magic_tokens = 1, melee_tokens = 1, ranged_tokens = 1 WHERE username = ?", [`levelup_${suffix}`]);
  const warkLeveled = await api(token, `/characters/${warkCreated.data.character.id}/levelup`, { method: "POST" });
  check("Leveling up Wark succeeds and costs 1 of EACH token type", warkLeveled.status === 200 && warkLeveled.data.character.level === 2, JSON.stringify(warkLeveled.data));
  check("All three token types were spent for Wark's level-up", warkLeveled.data.tokens && warkLeveled.data.tokens.magic_tokens === 0 && warkLeveled.data.tokens.melee_tokens === 0 && warkLeveled.data.tokens.ranged_tokens === 0, JSON.stringify(warkLeveled.data.tokens));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
