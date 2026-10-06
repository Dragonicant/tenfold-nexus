// Drives the REAL running server's /characters/:id/levelup endpoint over HTTP: cap enforcement
// (tied to the account's lifetime campaign_levels_beaten), token cost/deduction (including
// Wark's "1 of each" rule), and that campaign wins actually raise the cap. Requires the server to
// already be running on :3001 (node index.js). Run: node tests/character_level_test.js
const { uid, testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { run: dbRun } = require("../db.js");
const { levelUpCost } = require("../game/tiers.js"); // the costs below follow whatever the curve is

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

  dbRun("UPDATE users SET melee_tokens = ? WHERE username = ?", [levelUpCost("Melee", 1), `levelup_${suffix}`]);
  const leveled = await api(token, `/characters/${created.data.character.id}/levelup`, { method: "POST" });
  check("Leveling up succeeds once enough tokens are available", leveled.status === 200 && leveled.data.character.level === 2, JSON.stringify(leveled.data));
  check("The Melee token was actually spent", leveled.data.tokens && leveled.data.tokens.melee_tokens === 0, JSON.stringify(leveled.data.tokens));

  const atCapAgain = await api(token, `/characters/${created.data.character.id}/levelup`, { method: "POST" });
  check("Now at the cap (2) again, a further level-up is refused even with tokens available", atCapAgain.status === 400, JSON.stringify(atCapAgain.data));

  // Wark: recruiting one costs only the usual coin -- no token toll.
  dbRun("UPDATE users SET tier = 2, coin = 5000 WHERE username = ?", [`levelup_${suffix}`]); // recruiting needs Tier 2 + 1000 coin
  const warkCreated = await api(token, "/characters", { method: "POST", body: JSON.stringify({ cls: "Wark", aff: "Wark" }) });
  check("Wark recruiting needs no tokens (all zero right now)", warkCreated.status === 201 && warkCreated.data.character.level === 1, JSON.stringify(warkCreated.data));

  // Cap is still 2 (shared account-wide, from the one campaign win earlier) -- Wark can level
  // 1 -> 2, which costs levelUpCost("Wark", 1) of EACH token type (game/tiers.js).
  const warkOne = levelUpCost("Wark", 1);
  dbRun("UPDATE users SET magic_tokens = ?, melee_tokens = ?, ranged_tokens = ? WHERE username = ?", [warkOne, warkOne, warkOne, `levelup_${suffix}`]);
  const warkLeveled = await api(token, `/characters/${warkCreated.data.character.id}/levelup`, { method: "POST" });
  check("Leveling up Wark succeeds and costs its level-1 price of EACH token type", warkLeveled.status === 200 && warkLeveled.data.character.level === 2, JSON.stringify(warkLeveled.data));
  check("All three token types were spent for Wark's level-up", warkLeveled.data.tokens && warkLeveled.data.tokens.magic_tokens === 0 && warkLeveled.data.tokens.melee_tokens === 0 && warkLeveled.data.tokens.ranged_tokens === 0, JSON.stringify(warkLeveled.data.tokens));

  // ---------- bulk leveling: targetLevel charges the SUM of every level crossed, in one request ----------
  {
    const bulkUsername = testName("levelup_bulk");
    const bulkToken = await signup(bulkUsername);
    const bulkChar = (await api(bulkToken, "/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Slash" }) })).data.character;
    // Cap = campaign_levels_beaten + 1 -- seeded directly (see the comment above on why: this
    // endpoint's own logic is what's under test, not farming real campaign wins) so level 1 -> 11
    // is actually legal (cap 11) without 10 real campaign victories.
    dbRun("UPDATE users SET campaign_levels_beaten = 10 WHERE username = ?", [bulkUsername]);

    const badTarget = await api(bulkToken, `/characters/${bulkChar.id}/levelup`, { method: "POST", body: JSON.stringify({ targetLevel: 1 }) });
    check("rejects a targetLevel that isn't above the current level", badTarget.status === 400, JSON.stringify(badTarget.data));
    const tooFar = await api(bulkToken, `/characters/${bulkChar.id}/levelup`, { method: "POST", body: JSON.stringify({ targetLevel: 12 }) });
    check("rejects a targetLevel past the account's cap", tooFar.status === 400, JSON.stringify(tooFar.data));
    const nonInteger = await api(bulkToken, `/characters/${bulkChar.id}/levelup`, { method: "POST", body: JSON.stringify({ targetLevel: 5.5 }) });
    check("rejects a non-integer targetLevel", nonInteger.status === 400, JSON.stringify(nonInteger.data));

    // 1 -> 11 crosses levels 1..10, costing the sum of each level's price.
    const totalCost = Array.from({ length: 10 }, (_, i) => levelUpCost("Melee", i + 1)).reduce((a, b) => a + b, 0);
    const notEnough = await api(bulkToken, `/characters/${bulkChar.id}/levelup`, { method: "POST", body: JSON.stringify({ targetLevel: 11 }) });
    check("a bulk jump with insufficient tokens is refused (402), not partially applied", notEnough.status === 402, JSON.stringify(notEnough.data));
    const afterFailedBulk = await api(bulkToken, "/me");
    check("...and the character's level didn't move at all", afterFailedBulk.data.roster.find((c) => c.id === bulkChar.id).level === 1, JSON.stringify(afterFailedBulk.data.roster));

    dbRun("UPDATE users SET melee_tokens = ? WHERE username = ?", [totalCost, bulkUsername]);
    const bulkLeveled = await api(bulkToken, `/characters/${bulkChar.id}/levelup`, { method: "POST", body: JSON.stringify({ targetLevel: 11 }) });
    check("a bulk jump to the cap succeeds in one request", bulkLeveled.status === 200 && bulkLeveled.data.character.level === 11, JSON.stringify(bulkLeveled.data));
    check(`...and charged exactly the summed cost (${totalCost}), not a flat per-level or single-level amount`, bulkLeveled.data.tokens.melee_tokens === 0, JSON.stringify(bulkLeveled.data.tokens));

    // Wark: each level's Wark price -- the bulk sum must use that per-level formula too.
    dbRun("UPDATE users SET tier = 2, coin = 5000 WHERE username = ?", [bulkUsername]);
    const bulkWark = (await api(bulkToken, "/characters", { method: "POST", body: JSON.stringify({ cls: "Wark", aff: "Wark" }) })).data.character;
    const warkTotal = Array.from({ length: 10 }, (_, i) => levelUpCost("Wark", i + 1)).reduce((a, b) => a + b, 0);
    dbRun("UPDATE users SET magic_tokens = ?, melee_tokens = ?, ranged_tokens = ? WHERE username = ?", [warkTotal, warkTotal, warkTotal, bulkUsername]);
    const bulkWarkLeveled = await api(bulkToken, `/characters/${bulkWark.id}/levelup`, { method: "POST", body: JSON.stringify({ targetLevel: 11 }) });
    check("a Wark's bulk jump uses the per-level ceil(level/3) formula, summed", bulkWarkLeveled.status === 200 && bulkWarkLeveled.data.character.level === 11, JSON.stringify(bulkWarkLeveled.data));
    check("...spending exactly that summed amount of EACH token type", bulkWarkLeveled.data.tokens.magic_tokens === 0 && bulkWarkLeveled.data.tokens.melee_tokens === 0 && bulkWarkLeveled.data.tokens.ranged_tokens === 0, JSON.stringify(bulkWarkLeveled.data.tokens));

    // Omitting targetLevel still behaves exactly like the old one-level endpoint (already covered
    // above by the whole rest of this file) -- bulkChar is at the cap now, so this just confirms
    // the omitted-target path and the explicit-target path agree on what "at cap" means.
    const plainAtCap = await api(bulkToken, `/characters/${bulkChar.id}/levelup`, { method: "POST" });
    check("omitting targetLevel at the cap is refused the same way an explicit one is", plainAtCap.status === 400, JSON.stringify(plainAtCap.data));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
