// Drives the REAL running server's shared cooldown ring across EVERY battle-starting endpoint --
// campaign, ladder streak, manual, and the legacy vs-ai spar -- confirming they all draw from the
// same single users.cooldown_ends_at clock (not per-mode timers a player could juggle to dodge
// the pacing), that a fresh action can be QUEUED while the ring is running and fires on its own
// once it ends, and that nothing fires automatically when nothing was queued. See
// ladder-streak-system-spec.md and game/ladderStreaks.js. Requires the server to already be
// running on :3001 (node index.js). Run: node tests/tick_economy_test.js
const { uid, testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { run: dbRun, get: dbGet } = require("../db.js");
const { BANK_PUSH_UNLOCK_LEVEL } = require("../game/ladderStreaks.js");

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
function clearCooldown(userId) { dbRun("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL WHERE id = ?", [userId]); }
function isoMinutesAgo(mins) { return new Date(Date.now() - mins * 60 * 1000).toISOString(); }

async function main() {
  const suffix = uid();
  const username = `tickecon_${suffix}`;
  const token = await signup(username);
  const user = dbGet("SELECT id FROM users WHERE username = ?", [username]);

  const created = await api(token, "/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Smash", boots: "Power" }) });
  dbRun("UPDATE characters SET level = 200 WHERE id = ?", [created.data.character.id]); // guaranteed wins, not the point of this test
  // Level 200 is past BANK_PUSH_UNLOCK_LEVEL, so a ladder win should open a Bank/Push decision --
  // unless the owner has frozen Bank/Push outright (bankPushUnlocked hardcoded to false in
  // index.js). /ladder/policies/active sits behind that same gate and auto_bank is always
  // unlocked, so its status says which rule this server is running (200 live, 403 frozen).
  const bankPushProbe = await api(token, "/ladder/policies/active", { method: "POST", body: JSON.stringify({ policy: "auto_bank" }) });
  const bankPushLive = bankPushProbe.status === 200;
  if (!bankPushLive) console.log(`NOTE: Bank/Push is frozen on this server (level-200 account still gated, need >= ${BANK_PUSH_UNLOCK_LEVEL}) -- a ladder win pays out without opening a decision`);

  const me0 = await api(token, "/me");
  check("Fresh account has no cooldown running", me0.data.user.cooldown.endsAt === null, JSON.stringify(me0.data.user.cooldown));

  // --- Every battle type shares the SAME cooldown clock ---
  const c1 = await api(token, "/campaign/attempt", { method: "POST" });
  check("First campaign attempt fires immediately and starts the ring", c1.status === 200 && c1.data.winner === "L", JSON.stringify(c1.data));
  const afterCampaign = dbGet("SELECT cooldown_ends_at FROM users WHERE id = ?", [user.id]).cooldown_ends_at;
  check("The ring is now running", afterCampaign !== null && Date.parse(afterCampaign) > Date.now());

  const ladderWhileCoolingDown = await api(token, "/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Ranged" }) });
  check("Ladder streak start while the SAME ring is still running gets queued, not run -- confirms campaign and ladder share one clock", ladderWhileCoolingDown.status === 200 && ladderWhileCoolingDown.data.queued === true, JSON.stringify(ladderWhileCoolingDown.data));

  const manualWhileCoolingDown = await api(token, "/battle/manual/start", { method: "POST", body: JSON.stringify({ mode: "campaign" }) });
  check("Manual battle start while the ring is running is refused outright, not queued -- nobody's there to play it unattended", manualWhileCoolingDown.status === 409, JSON.stringify(manualWhileCoolingDown.data));

  const vsAiWhileCoolingDown = await api(token, "/battle/vs-ai", { method: "POST" });
  check("The legacy vs-ai spar is refused too while the ring is running (409)", vsAiWhileCoolingDown.status === 409, JSON.stringify(vsAiWhileCoolingDown.data));

  // --- The queued ladder attempt fires on its own once the ring completes ---
  dbRun("UPDATE users SET cooldown_ends_at = ? WHERE id = ?", [isoMinutesAgo(1), user.id]);
  const rangedBefore = dbGet("SELECT magic_tokens FROM users WHERE id = ?", [user.id]).magic_tokens;
  const meAfterFire = await api(token, "/me");
  const rangedAfter = dbGet("SELECT magic_tokens FROM users WHERE id = ?", [user.id]).magic_tokens;
  check("The queued Ranged ladder attempt fired automatically once the ring ended (it drops Magic tokens)", rangedAfter > rangedBefore, `before=${rangedBefore} after=${rangedAfter}`);
  check("Firing it started a fresh cooldown on the shared ring", meAfterFire.data.user.cooldown.endsAt !== null);
  const streakStatus = await api(token, "/ladder/streak/status");
  if (bankPushLive) {
    check(`At level >= ${BANK_PUSH_UNLOCK_LEVEL}, the fired win opened a Bank/Push decision at depth 1`, streakStatus.data.streak && streakStatus.data.streak.depth === 1, JSON.stringify(streakStatus.data.streak));
    await api(token, "/ladder/streak/decide", { method: "POST", body: JSON.stringify({ action: "bank" }) }); // clear it for the next section
  } else {
    check("While Bank/Push is frozen, the fired win just pays out -- no decision opens", streakStatus.data.streak === null, JSON.stringify(streakStatus.data.streak));
  }

  // --- With nothing queued, the ring just clears when it ends -- no action fires on its own ---
  clearCooldown(user.id);
  const c2 = await api(token, "/campaign/attempt", { method: "POST" });
  check("Sanity: campaign attempt fires and starts a fresh ring", c2.status === 200 && c2.data.winner === "L", JSON.stringify(c2.data));
  await api(token, "/repeat/stop", { method: "POST" }); // a click now leaves a repeat behind (idle-game model); Stop it so this section really has nothing queued
  dbRun("UPDATE users SET cooldown_ends_at = ? WHERE id = ?", [isoMinutesAgo(1), user.id]); // let it expire with nothing queued
  const tierLevelBefore = JSON.stringify(dbGet("SELECT tier, level, coin FROM users WHERE id = ?", [user.id]));
  const meAfterIdleExpiry = await api(token, "/me");
  const tierLevelAfter = JSON.stringify(dbGet("SELECT tier, level, coin FROM users WHERE id = ?", [user.id]));
  check("Nothing auto-fires when nothing was queued -- account state is unchanged", tierLevelBefore === tierLevelAfter, `${tierLevelBefore} vs ${tierLevelAfter}`);
  check("The ring itself clears (goes idle) once it's passed with nothing queued", meAfterIdleExpiry.data.user.cooldown.endsAt === null, meAfterIdleExpiry.data.user.cooldown.endsAt);

  // --- Clicking a battle button while idle fights immediately, not queues ---
  const c3 = await api(token, "/campaign/attempt", { method: "POST" });
  check("Clicking while idle fights right away (not queued)", c3.status === 200 && c3.data.queued === undefined && typeof c3.data.winner === "string", JSON.stringify(c3.data));

  // --- The old single-fight ladder endpoint no longer exists -- fully replaced, not just gated,
  // since the frontend never called it once the streak system shipped. ---
  const oldLadder = await api(token, "/ladder/Magic/attempt", { method: "POST" });
  check("The old flat /ladder/:cls/attempt endpoint is gone (404), not left as an ungated loophole", oldLadder.status === 404, JSON.stringify(oldLadder.data));

  console.log(`${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
