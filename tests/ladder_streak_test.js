// Drives the REAL running server's PvE ladder streak/cooldown/policy endpoints over HTTP (see
// ladder-streak-system-spec.md). The player character is leveled up directly via the DB (same
// "seed state directly, don't grind for it" convention market_test.js/character_level_test.js
// already use) to a huge level advantage so wins are deterministic rather than depending on real
// AI-vs-AI randomness -- this test is about the streak/cooldown/policy plumbing, not balance.
//
// There is no ticks resource anymore -- every battle-starting action shares one cooldown ring
// (users.cooldown_ends_at). Pushing never executes early; clicking Push before the decision
// window's own deadline just records the choice (pending_intent), and it fires exactly at that
// deadline, live or not. Requires the server to already be running on :3001 (node index.js).
// Run: node tests/ladder_streak_test.js
const { uid, testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { run: dbRun, get: dbGet } = require("../db.js");
const { TICK_INTERVAL_MS, BANK_PUSH_UNLOCK_LEVEL } = require("../game/ladderStreaks.js");

// Backdated timestamps for simulating elapsed time must be proper Z-suffixed ISO strings, matching
// exactly what the app itself writes (`new Date(...).toISOString()`) -- SQLite's own datetime('now',
// '-N minutes') produces a non-'Z' string that JS's Date.parse reads as LOCAL time, not UTC, which
// would silently corrupt these tests on any machine not already in the UTC timezone.
function isoMinutesAgo(mins) { return new Date(Date.now() - mins * 60 * 1000).toISOString(); }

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
// Asks the server whether Bank/Push is live for this account, independently of the ladder route
// itself: /ladder/policies/active sits behind the same bankPushUnlocked() gate, and auto_bank is
// always unlocked, so it's 200 when Bank/Push is live and 403 when gated (below
// BANK_PUSH_UNLOCK_LEVEL, or while the feature is frozen -- see bankPushUnlocked in index.js).
async function bankPushLive(token) {
  const res = await api(token, "/ladder/policies/active", { method: "POST", body: JSON.stringify({ policy: "auto_bank" }) });
  return res.status === 200;
}

async function main() {
  const suffix = uid();
  const username = `streak_${suffix}`;
  const token = await signup(username);
  const user = dbGet("SELECT id FROM users WHERE username = ?", [username]);

  const created = await api(token, "/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Smash", boots: "Power" }) });
  check("Character created and auto-activated into slot 0", created.data.character.slot_position === 0, JSON.stringify(created.data));
  // Massive level advantage (see harness.js's levelDiff -- +1% Power/Defense per level gap) so
  // every fight below is a deterministic win regardless of matchup or AI randomness.
  dbRun("UPDATE characters SET level = 200 WHERE id = ?", [created.data.character.id]);

  // --- A fresh account has no cooldown running, no ladder policy purchased ---
  const me0 = await api(token, "/me");
  check("New account starts with no cooldown running", me0.data.user.cooldown.endsAt === null, JSON.stringify(me0.data.user.cooldown));
  const policies0 = await api(token, "/ladder/policies");
  check("New account only has the free auto_bank policy unlocked", policies0.data.unlockedTier === 0 && policies0.data.active.policy === "auto_bank", JSON.stringify(policies0.data));

  // --- Below BANK_PUSH_UNLOCK_LEVEL a ladder win just pays out -- no Bank/Push decision opens ---
  // Its own account, one level under the gate, so nothing else here is affected. Not a guaranteed
  // win at this level, so retry (bounded) until one lands; a loss opens nothing either way.
  const lowUsername = testName("streak_low");
  const lowToken = await signup(lowUsername);
  const lowUser = dbGet("SELECT id FROM users WHERE username = ?", [lowUsername]);
  const lowChar = await api(lowToken, "/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Smash", boots: "Power" }) });
  dbRun("UPDATE characters SET level = ? WHERE id = ?", [BANK_PUSH_UNLOCK_LEVEL - 1, lowChar.data.character.id]);
  check(`Below level ${BANK_PUSH_UNLOCK_LEVEL}, ladder policies are locked (403)`, !(await bankPushLive(lowToken)));
  let lowWin;
  for (let i = 0; i < 30 && (!lowWin || lowWin.data.winner !== "L"); i++) {
    clearCooldown(lowUser.id);
    lowWin = await api(lowToken, "/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Ranged" }) });
  }
  check(`Sanity: a level-${BANK_PUSH_UNLOCK_LEVEL - 1} fighter wins a ladder fight within a bounded number of tries`, lowWin && lowWin.data.winner === "L", JSON.stringify(lowWin && lowWin.data));
  check(`Below level ${BANK_PUSH_UNLOCK_LEVEL}, a ladder win pays out its depth-1 reward`, lowWin.data.tokensAwarded === 1, JSON.stringify(lowWin.data));
  check(`Below level ${BANK_PUSH_UNLOCK_LEVEL}, a ladder win opens no Bank/Push decision`, lowWin.data.streak === null && !dbGet("SELECT user_id FROM ladder_streaks WHERE user_id = ?", [lowUser.id]), JSON.stringify(lowWin.data.streak));

  // --- At/above BANK_PUSH_UNLOCK_LEVEL: is Bank/Push actually live on this server? ---
  // It's gated by level, but the owner can also freeze it outright (bankPushUnlocked hardcoded to
  // false in index.js). The Bank/Push/policy sections below only run when it's live; while it's
  // frozen, the frozen behavior is asserted instead, so this file passes either way and picks the
  // Bank/Push checks back up automatically once the freeze is lifted.
  const live = await bankPushLive(token);
  if (!live) console.log(`NOTE: Bank/Push is frozen on this server (level-200 account still gated) -- skipping the Bank/Push decision and ladder policy sections`);

  // --- Starting a streak starts the ring, a win pays out depth-1 reward (and, when live, opens a decision) ---
  const start = await api(token, "/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Ranged" }) });
  check("Streak start succeeds", start.status === 200, JSON.stringify(start.data));
  check("Depth-1 win pays the same reward as the old flat ladder curve (tier=1 -> 1 token)", start.data.winner === "L" && start.data.tokensAwarded === 1, JSON.stringify(start.data));
  if (!live) {
    check("While Bank/Push is frozen, even a level-200 ladder win opens no decision", start.data.streak === null, JSON.stringify(start.data.streak));
    const decideFrozen = await api(token, "/ladder/streak/decide", { method: "POST", body: JSON.stringify({ action: "push" }) });
    check("While frozen, /ladder/streak/decide is refused", decideFrozen.status >= 400, JSON.stringify(decideFrozen.data));
    const unlockFrozen = await api(token, "/ladder/policies/unlock", { method: "POST" });
    check("While frozen, /ladder/policies/unlock is refused (403)", unlockFrozen.status === 403, JSON.stringify(unlockFrozen.data));
    await api(token, "/repeat/stop", { method: "POST" }); // drop the ladder repeat this click left behind
  }
  if (live) {
    check(`At level >= ${BANK_PUSH_UNLOCK_LEVEL}, a pending Bank/Push decision opens at depth 1`, start.data.streak && start.data.streak.depth === 1, JSON.stringify(start.data.streak));
    check("Default policy's preview is auto_bank -> bank", start.data.streak && start.data.streak.policyPreview === "bank", JSON.stringify(start.data.streak));

    // Picking another action while a decision is pending banks it instead of refusing (idle-repeat model).
    const pendingRow = dbGet("SELECT * FROM ladder_streaks WHERE user_id = ?", [user.id]);
    const startingAgain = await api(token, "/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Ranged" }) });
    check("Starting a new streak while a decision is pending banks the old one and queues the new (200)", startingAgain.status === 200 && startingAgain.data.queued === true, JSON.stringify(startingAgain.data));
    check("...and the old pending decision is gone", dbGet("SELECT user_id FROM ladder_streaks WHERE user_id = ?", [user.id]) === undefined || dbGet("SELECT user_id FROM ladder_streaks WHERE user_id = ?", [user.id]) === null);
    // Restore the pending decision (and drop the repeat that click left) so the rest of this test runs as before.
    dbRun("INSERT INTO ladder_streaks (user_id, ladder_class, tier, depth, team_state_json, active_l, decision_deadline, pending_intent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [pendingRow.user_id, pendingRow.ladder_class, pendingRow.tier, pendingRow.depth, pendingRow.team_state_json, pendingRow.active_l, pendingRow.decision_deadline, pendingRow.pending_intent]);
    dbRun("UPDATE users SET queued_action_json = NULL WHERE id = ?", [user.id]);

    // --- Push never fires early -- clicking it before the deadline just records the choice ---
    const push2Click = await api(token, "/ladder/streak/decide", { method: "POST", body: JSON.stringify({ action: "push" }) });
    check("Clicking Push before the deadline queues it, does not fight immediately", push2Click.status === 200 && push2Click.data.queued === true, JSON.stringify(push2Click.data));
    check("The pending decision still reads depth 1 -- nothing fired yet", push2Click.data.streak.depth === 1, JSON.stringify(push2Click.data.streak));
    const rowAfterClick = dbGet("SELECT pending_intent FROM ladder_streaks WHERE user_id = ?", [user.id]);
    check("The push intent is persisted server-side (survives a reload)", rowAfterClick.pending_intent === "push", JSON.stringify(rowAfterClick));

    // --- Fast-forwarding the decision's own deadline fires the queued push, scaling the reward
    // with depth (superlinear curve) -- this is settleAccount's job, exercised via a plain status call ---
    // Backdated by (one tick minus 20s), not a fixed "1 minute ago" -- so the arithmetic below stays
    // correct regardless of TICK_INTERVAL_MS's actual value (currently 1 minute; was 3) instead of
    // silently breaking the next time that constant changes.
    const backdateMs = Math.max(5000, TICK_INTERVAL_MS - 20_000);
    dbRun("UPDATE ladder_streaks SET decision_deadline = ? WHERE user_id = ?", [new Date(Date.now() - backdateMs).toISOString(), user.id]);
    const afterDeadline = await api(token, "/ladder/streak/status");
    check("Depth-2 win fires automatically once the deadline passes (tier=1, depth=2 -> 2^2=4)", afterDeadline.data.streak && afterDeadline.data.streak.depth === 2, JSON.stringify(afterDeadline.data));
    const tokensAfterPush2 = dbGet("SELECT magic_tokens FROM users WHERE id = ?", [user.id]).magic_tokens;
    check("Magic tokens (what the Ranged ladder drops) reflect both wins so far (1+4=5)", tokensAfterPush2 === 5, `magic_tokens=${tokensAfterPush2}`);
    // Chained from the (backdated) decision deadline, not from "now" -- so the new cooldown lands
    // ~20s out (deadline + one tick), not a full tick from this check. A cooldown chained off
    // "now" instead (the bug this guards against) would land a whole TICK_INTERVAL_MS later, so
    // asserting it's well under that is what actually distinguishes the two.
    const cooldownOffsetMs = Date.parse(afterDeadline.data.cooldown.endsAt) - Date.now();
    check("A fresh cooldown started from the push, chained off its own deadline (not off 'now')", cooldownOffsetMs > 5000 && cooldownOffsetMs < TICK_INTERVAL_MS - 5000, `offset=${cooldownOffsetMs}ms, tick=${TICK_INTERVAL_MS}ms`);

    // --- Banking ends the streak cleanly and keeps everything already earned ---
    const bank = await api(token, "/ladder/streak/decide", { method: "POST", body: JSON.stringify({ action: "bank" }) });
    check("Bank clears the pending decision", bank.status === 200 && bank.data.streak === null, JSON.stringify(bank.data));
    const statusAfterBank = await api(token, "/ladder/streak/status");
    check("No streak is pending after banking", statusAfterBank.data.streak === null, JSON.stringify(statusAfterBank.data));
    const tokensAfterBank = dbGet("SELECT magic_tokens FROM users WHERE id = ?", [user.id]).magic_tokens;
    check("Banking doesn't change the balance -- rewards were already paid out on each win", tokensAfterBank === tokensAfterPush2, `magic_tokens=${tokensAfterBank}`);
    const cooldownAfterBank = dbGet("SELECT cooldown_ends_at FROM users WHERE id = ?", [user.id]).cooldown_ends_at;
    check("Banking does NOT reset the cooldown early -- the wait was already imposed by the win that opened the decision", cooldownAfterBank !== null, cooldownAfterBank);

    // --- Starting again is refused while that leftover cooldown is still running (banking early
    // doesn't buy back any of the wait) ---
    const tooSoon = await api(token, "/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Ranged" }) });
    check("Starting again immediately after banking is queued, not fought instantly -- no resource to spend early with", tooSoon.status === 200 && tooSoon.data.queued === true, JSON.stringify(tooSoon.data));

    // --- Soft loss: losing a push only forfeits THAT leg's unwon reward, not what's already banked ---
    clearCooldown(user.id);
    const startForLoss = await api(token, "/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Magic" }) });
    check("Sanity: overpowered character wins the fresh attempt", startForLoss.data.winner === "L", JSON.stringify(startForLoss.data));
    const tokensBeforeForcedLoss = dbGet("SELECT melee_tokens FROM users WHERE id = ?", [user.id]).melee_tokens;
    // Craft a near-death carried-over team state directly (HP=1 on every fighter) so the next push
    // is a guaranteed loss regardless of the overpowered level -- this exercises the real HP-carry-
    // over/loss code path deterministically instead of hoping for an unlucky roll.
    const streakRow = dbGet("SELECT * FROM ladder_streaks WHERE user_id = ?", [user.id]);
    const nearDeath = JSON.parse(streakRow.team_state_json).map((f) => ({ ...f, hp: 1 }));
    // Default policy is still auto_bank at this point in the test, so pending_intent has to be set
    // explicitly to force the push (rather than a timeout bank) that this check needs.
    // Reuses the same `backdateMs` margin as the earlier push (one tick minus a buffer), not a flat
    // "1 minute ago" -- this account still has a repeating ladder queued (see /ladder/streak/start's
    // own idle-repeat behavior), so backdating by a FULL tick would make the fresh post-loss cooldown
    // land at ~now too, and this same settleAccount call would immediately fire that queued repeat
    // (an extra, unwanted win) instead of stopping right after the loss like this check expects.
    dbRun("UPDATE ladder_streaks SET team_state_json = ?, pending_intent = 'push', decision_deadline = ? WHERE user_id = ?", [JSON.stringify(nearDeath), new Date(Date.now() - backdateMs).toISOString(), user.id]);

    const forcedLossStatus = await api(token, "/ladder/streak/status");
    check("The crafted near-death push results in a loss -- streak clears", forcedLossStatus.data.streak === null, JSON.stringify(forcedLossStatus.data));
    const tokensAfterForcedLoss = dbGet("SELECT melee_tokens FROM users WHERE id = ?", [user.id]).melee_tokens;
    check("The loss forfeits only the unwon depth-2 reward -- the depth-1 win already paid out stays untouched", tokensAfterForcedLoss === tokensBeforeForcedLoss, `melee_tokens=${tokensAfterForcedLoss}, before=${tokensBeforeForcedLoss}`);

  } // end if (live)

  // --- Losing the very first fight of a fresh attempt just ends the attempt, no reward ---
  dbRun("UPDATE characters SET level = 1 WHERE id = ?", [created.data.character.id]);
  const tokensBeforeFreshLoss = dbGet("SELECT magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [user.id]);
  let freshResult;
  for (let i = 0; i < 30 && (!freshResult || freshResult.data.winner !== "R"); i++) {
    clearCooldown(user.id);
    freshResult = await api(token, "/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Melee" }) });
    if (freshResult.data.winner === "L") {
      // Discard an accidental win and retry -- undo its token award too (start already credited
      // it before this test got a chance to reject the outcome), not just the pending decision.
      dbRun("DELETE FROM ladder_streaks WHERE user_id = ?", [user.id]);
      dbRun("UPDATE users SET magic_tokens = ?, melee_tokens = ?, ranged_tokens = ? WHERE id = ?", [tokensBeforeFreshLoss.magic_tokens, tokensBeforeFreshLoss.melee_tokens, tokensBeforeFreshLoss.ranged_tokens, user.id]);
    }
  }
  check("Found a fresh-attempt loss within a bounded number of tries", freshResult && freshResult.data.winner === "R", JSON.stringify(freshResult && freshResult.data));
  const tokensAfterFreshLoss = dbGet("SELECT magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [user.id]);
  check("A fresh-attempt loss awards nothing and leaves other balances untouched", JSON.stringify(tokensAfterFreshLoss) === JSON.stringify(tokensBeforeFreshLoss), `${JSON.stringify(tokensAfterFreshLoss)} vs ${JSON.stringify(tokensBeforeFreshLoss)}`);

  // --- Policies: sequential unlock, gated activation (only while Bank/Push is live) ---
  if (live) {
    dbRun("UPDATE characters SET level = 200 WHERE id = ?", [created.data.character.id]);
    dbRun("UPDATE users SET coin = 1000 WHERE id = ?", [user.id]);
    const setBeforeUnlock = await api(token, "/ladder/policies/active", { method: "POST", body: JSON.stringify({ policy: "push_until_loss" }) });
    check("Activating a locked policy is refused (403)", setBeforeUnlock.status === 403, JSON.stringify(setBeforeUnlock.data));

    const unlock1 = await api(token, "/ladder/policies/unlock", { method: "POST" });
    check("Unlocking tier 1 (push_to_fixed_depth) succeeds and deducts coin", unlock1.status === 200 && unlock1.data.unlockedTier === 1, JSON.stringify(unlock1.data));
    const unlock2 = await api(token, "/ladder/policies/unlock", { method: "POST" });
    check("Unlocking tier 2 (push_until_loss) succeeds", unlock2.status === 200 && unlock2.data.unlockedTier === 2, JSON.stringify(unlock2.data));
    const unlock3 = await api(token, "/ladder/policies/unlock", { method: "POST" });
    check("A third unlock attempt is refused -- only 2 paid tiers exist", unlock3.status === 400, JSON.stringify(unlock3.data));

    const activate = await api(token, "/ladder/policies/active", { method: "POST", body: JSON.stringify({ policy: "push_until_loss" }) });
    check("push_until_loss activates once unlocked", activate.status === 200 && activate.data.policy === "push_until_loss", JSON.stringify(activate.data));

    // --- push_until_loss chains through a long offline gap entirely inside one settleAccount() call ---
    clearCooldown(user.id);
    const offlineStart = await api(token, "/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Ranged" }) });
    check("Sanity: offline-chain streak starts with a win", offlineStart.data.winner === "L", JSON.stringify(offlineStart.data));
    await api(token, "/repeat/stop", { method: "POST" }); // picking a ladder now repeats it forever (idle-game model) -- this section tests ONE chain ending in a loss
    dbRun("UPDATE characters SET level = 1 WHERE id = ?", [created.data.character.id]); // remove the guaranteed-win advantage so the chain can't just win forever
    dbRun("UPDATE ladder_streaks SET decision_deadline = ? WHERE user_id = ?", [isoMinutesAgo(120), user.id]);

    const offlineStatus = await api(token, "/ladder/streak/status");
    // A chain of auto-pushes resolves entirely within this one status call (settleAccount loops
    // through every due decision), ending in a loss -- push_until_loss never banks on its own.
    check("A push_until_loss streak left for hours resolves on its own (no longer pending)", offlineStatus.data.streak === null, JSON.stringify(offlineStatus.data));
  } // end if (live)

  // --- Right-to-erasure: deleting an account with a PENDING streak must not hit the
  // ladder_streaks -> users foreign key (see index.js's /account/delete) ---
  const deletionUsername = testName("streak_del");
  const deletionToken = await signup(deletionUsername);
  const deletionUser = dbGet("SELECT id FROM users WHERE username = ?", [deletionUsername]);
  const deletionChar = await api(deletionToken, "/characters", { method: "POST", body: JSON.stringify({ cls: "Wark", aff: "Wark", boots: "Tank" }) });
  dbRun("UPDATE characters SET level = 200 WHERE id = ?", [deletionChar.data.character.id]);
  const deletionStart = await api(deletionToken, "/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Magic" }) });
  // Only meaningful while Bank/Push is live -- frozen, there's no pending streak to trip the FK.
  if (live) check("Sanity: this account has a pending streak decision before deletion", deletionStart.data.streak !== null, JSON.stringify(deletionStart.data));
  const deletion = await api(deletionToken, "/account/delete", { method: "POST", body: JSON.stringify({ password: "password123" }) });
  check("Account deletion succeeds even with a pending ladder streak", deletion.status === 200 && deletion.data.ok === true, JSON.stringify(deletion.data));
  check("The streak row is gone along with the account", dbGet("SELECT * FROM ladder_streaks WHERE user_id = ?", [deletionUser.id]) === undefined);

  console.log(`${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
