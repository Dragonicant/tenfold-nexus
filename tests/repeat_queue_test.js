// Drives the REAL running server's idle repeat QUEUE (index.js's normalizeQueue/fireCurrentQueueStep):
// an ordered list of steps that fires every tick until the whole thing is stopped or every step in
// it goes illegal, with an optional per-campaign-step "stop after N losses in a row and hand off to
// the next step" -- off by default, so a step with no threshold just repeats forever like the old
// single-action repeat always did. Requires a dev server: BASE=http://localhost:3011 node tests/repeat_queue_test.js
const { testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { run: dbRun, get: dbGet } = require("../db.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}
const BASE = (process.env.BASE || "http://localhost:3001").replace(/\/$/, "");

// A Tier 2 account (two active fighters) with its own fighters' level set directly, so a campaign
// fight against it is a sure win or a sure loss depending on `fighterLevel`.
async function account(tag, fighterLevel, tokens = {}) {
  const username = testName(`rq_${tag}`);
  const s = await (await fetch(`${BASE}/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "password123" }) })).json();
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${s.token}` };
  const call = async (method, path, body) => {
    const r = await fetch(`${BASE}${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  const id = dbGet("SELECT id FROM users WHERE username = ?", [username]).id;
  dbRun("UPDATE users SET coin = 100000, tier = 2, magic_tokens = ?, melee_tokens = ?, ranged_tokens = ? WHERE id = ?",
    [tokens.Magic || 0, tokens.Melee || 0, tokens.Ranged || 0, id]);
  await call("POST", "/characters", { cls: "Magic", aff: "Water" });
  const b = await call("POST", "/characters", { cls: "Melee", aff: "Smash" });
  await call("POST", `/characters/${b.data.character.id}/activate`, { slotPosition: 1 });
  dbRun("UPDATE users SET tier = 2, level = 4, campaign_levels_beaten = 13 WHERE id = ?", [id]); // Tier 2 Level 4
  dbRun("UPDATE characters SET level = ? WHERE user_id = ?", [fighterLevel, id]);
  return { id, call };
}
const clearRing = (a) => dbRun("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL WHERE id = ?", [a.id]);
const me = async (a) => (await a.call("GET", "/me")).data.user;
const queueRow = (a) => JSON.parse(dbGet("SELECT queued_action_json FROM users WHERE id = ?", [a.id]).queued_action_json || "null");
async function tickOnce(a) {
  dbRun("UPDATE users SET cooldown_ends_at = ? WHERE id = ?", [new Date(Date.now() - 1000).toISOString(), a.id]);
  await a.call("GET", "/me"); // a poll settles any overdue ring, same as the page's own polling
}

async function main() {
  // ---------- a ladder step can fight at its own tier ----------
  {
    const a = await account("ladderTier", 30, { Magic: 50, Melee: 50, Ranged: 50 });
    dbRun("UPDATE users SET tier = 4, level = 1, campaign_levels_beaten = 30 WHERE id = ?", [a.id]);
    clearRing(a);
    check("a step's tier above the account's tier is refused", (await a.call("POST", "/repeat/queue", { steps: [{ kind: "ladder", cls: "Magic", tier: 5 }] })).status === 400);
    check("a non-whole tier is refused", (await a.call("POST", "/repeat/queue", { steps: [{ kind: "ladder", cls: "Magic", tier: 2.5 }] })).status === 400);
    check("a campaign step can't have a tier", (await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign", tier: 2 }] })).status === 400);
    const r = await a.call("POST", "/repeat/queue", { steps: [{ kind: "ladder", cls: "Magic", tier: 2 }] });
    const fought = dbGet("SELECT opponent_ref FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 1", [a.id]);
    check("a Tier 2 ladder step on a Tier 4 account fights at Tier 2", r.status === 200 && r.data.fired === true && fought && fought.opponent_ref === "tier2_depth1", JSON.stringify({ r: r.data, fought }));
    check("the step keeps its tier in the saved queue", queueRow(a).steps[0].tier === 2, JSON.stringify(queueRow(a)));
    clearRing(a);
    await a.call("POST", "/repeat/queue", { steps: [{ kind: "ladder", cls: "Magic" }] });
    const fought2 = dbGet("SELECT opponent_ref FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 1", [a.id]);
    check("a step without a tier still uses the ladder tier setting (here: the current tier)", fought2.opponent_ref === "tier4_depth1", JSON.stringify(fought2));
    clearRing(a);
  }

  // ---------- validation ----------
  {
    const a = await account("val", 100);
    const bad = [
      [{}, "no steps"],
      [{ steps: [] }, "empty steps"],
      [{ steps: [{ kind: "nonsense" }] }, "bad kind"],
      [{ steps: [{ kind: "ladder", cls: "Fire" }] }, "bad ladder cls"],
      [{ steps: [{ kind: "coin", cls: "Fire" }] }, "bad coin cls"],
      [{ steps: [{ kind: "campaign", stopAfterLosses: 0 }] }, "stopAfterLosses: 0 explicitly given"],
      [{ steps: [{ kind: "campaign", stopAfterLosses: -1 }] }, "negative stopAfterLosses"],
      [{ steps: [{ kind: "campaign", stopAfterLosses: 1.5 }] }, "non-integer stopAfterLosses"],
      [{ steps: Array.from({ length: 65 }, () => ({ kind: "campaign" })) }, "65 steps, over the cap"],
    ];
    for (const [body, label] of bad) {
      const r = await a.call("POST", "/repeat/queue", body);
      check(`rejects: ${label}`, r.status === 400, JSON.stringify(r.data));
    }
    const ok = await a.call("POST", "/repeat/queue", { steps: Array.from({ length: 64 }, () => ({ kind: "campaign" })) });
    check("accepts exactly 64 steps", ok.status === 200, JSON.stringify(ok.data));
  }

  // ---------- no threshold set: behaves exactly like the old plain repeat (never hands off) ----------
  {
    const a = await account("noThresh", 150);
    clearRing(a);
    const r0 = await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign" }, { kind: "ladder", cls: "Ranged" }] });
    check("fires the first step immediately when the ring is idle", r0.status === 200 && r0.data.fired === true && r0.data.winner === "L", JSON.stringify(r0.data));
    for (let i = 0; i < 5; i++) await tickOnce(a);
    const q = queueRow(a);
    check("with no stopAfterLosses, 5 more wins never advance off step 0", q && q.current === 0 && q.steps.length === 2, JSON.stringify(q));
    const kinds = dbGet("SELECT GROUP_CONCAT(opponent_kind) k FROM (SELECT opponent_kind FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 5)", [a.id]).k;
    check("...and every one of those fights was actually campaign", kinds.split(",").every((k) => k === "campaign"), kinds);
  }

  // ---------- a threshold finishes a step after N losses IN A ROW; a finished step is removed ----------
  {
    const a = await account("threshold", 1); // level 1 vs Tier 2 Level 4 enemies -- a sure loss
    dbRun("UPDATE users SET magic_tokens = 50, melee_tokens = 50, ranged_tokens = 50 WHERE id = ?", [a.id]);
    clearRing(a);
    await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign", stopAfterLosses: 3 }, { kind: "ladder", cls: "Ranged" }] });
    let seenAdvance = false;
    for (let i = 0; i < 2 && !seenAdvance; i++) { await tickOnce(a); const q = queueRow(a); if (q.steps.length === 1 && q.steps[0].kind === "ladder") seenAdvance = true; }
    check("after 3 straight campaign losses the campaign step is removed and the ladder step is on top", seenAdvance, JSON.stringify(queueRow(a)));
    check("the loss streak resets once it hands off", queueRow(a).lossStreak === 0, JSON.stringify(queueRow(a)));
    const recentKinds = dbGet("SELECT GROUP_CONCAT(opponent_kind) k FROM (SELECT opponent_kind FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 4)", [a.id]).k.split(",");
    check("exactly 3 campaign losses were fought before the handoff", recentKinds.filter((k) => k === "campaign").length === 3, recentKinds.join(","));
    await tickOnce(a);
    check("it keeps running the ladder step afterward (the finished campaign step doesn't come back)", queueRow(a).steps.length === 1 && queueRow(a).steps[0].kind === "ladder" && dbGet("SELECT opponent_kind FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 1", [a.id]).opponent_kind.startsWith("ladder_"));
  }

  // ---------- a WIN resets the loss streak (no premature handoff) ----------
  {
    const a = await account("resets", 150); // sure win
    clearRing(a);
    await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign", stopAfterLosses: 2 }, { kind: "ladder", cls: "Ranged" }] });
    for (let i = 0; i < 6; i++) await tickOnce(a);
    check("a winning campaign step never finishes, however many times it fires", queueRow(a).steps.length === 2 && queueRow(a).steps[0].kind === "campaign" && queueRow(a).lossStreak === 0, JSON.stringify(queueRow(a)));
  }

  // ---------- an illegal top step: the next legal one stands in (the top step stays active) ----------
  // (token ladders cost nothing to enter -- only coin runs do, so those are what "illegal" means here)
  {
    const a = await account("skip", 150, { Ranged: 0, Melee: 20 }); // no Ranged tokens: Breaker (costs Ranged) can't fire
    clearRing(a);
    const r = await a.call("POST", "/repeat/queue", { steps: [{ kind: "coin", cls: "Breaker" }, { kind: "coin", cls: "Stall" }] });
    check("the illegal first step is skipped and the second one fires instead", r.data.fired === true, JSON.stringify(r.data));
    check("...but the stuck top step stays on top as the active one (a stand-in doesn't move the queue)", queueRow(a).current === 0 && queueRow(a).steps[0].cls === "Breaker" && queueRow(a).steps.length === 2, JSON.stringify(queueRow(a)));
    const last = dbGet("SELECT opponent_kind FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 1", [a.id]).opponent_kind;
    check("...which was really the Stall coin run", last === "coin_stall", last);
  }

  // ---------- every step illegal: the whole queue stops itself, same as a single illegal repeat ----------
  {
    const a = await account("allIllegal", 150, { Ranged: 0, Melee: 0 });
    clearRing(a);
    const r = await a.call("POST", "/repeat/queue", { steps: [{ kind: "coin", cls: "Breaker" }, { kind: "coin", cls: "Stall" }] });
    check("nothing fires when every step is illegal", r.data.fired === false, JSON.stringify(r.data));
    const u = dbGet("SELECT queued_action_json, repeat_notice FROM users WHERE id = ?", [a.id]);
    check("the repeat is cleared entirely, with a notice", u.queued_action_json === null && !!u.repeat_notice, JSON.stringify(u));
  }

  // ---------- editing a running queue (autosave) keeps its place instead of restarting at step 1 ----------
  // The page always sends current/lossStreak on every save so a reorder/add/remove doesn't undo
  // progress -- this is what lets the panel autosave every edit without a Save button.
  {
    const a = await account("editKeepsPlace", 150);
    clearRing(a);
    await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign" }, { kind: "ladder", cls: "Ranged" }] });
    // Simulate the queue having already advanced to step 2 with some loss streak recorded.
    dbRun("UPDATE users SET queued_action_json = ? WHERE id = ?", [JSON.stringify({ steps: [{ kind: "campaign", cls: null, stopAfterLosses: 0 }, { kind: "ladder", cls: "Ranged", stopAfterLosses: 0 }], current: 1, lossStreak: 2, repeat: true }), a.id]);
    // Add a third step, telling the server the SAME position (index 1, the ladder step) is still current.
    const r = await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign" }, { kind: "ladder", cls: "Ranged" }, { kind: "coin", cls: "Stall" }], current: 1, lossStreak: 2 });
    check("current/lossStreak passed to POST /repeat/queue are kept, not reset to 0", r.status === 200);
    check("...an old-style position further down is rotated to the top, keeping its progress", queueRow(a).current === 0 && queueRow(a).steps[0].kind === "ladder" && queueRow(a).lossStreak === 2 && queueRow(a).steps.length === 3, JSON.stringify(queueRow(a)));

    // Reordering so the SAME step (now identified by its new index) is still current, as a real
    // reorder-then-save would send: the running ladder step moves from index 1 to index 0.
    const r2 = await a.call("POST", "/repeat/queue", { steps: [{ kind: "ladder", cls: "Ranged" }, { kind: "campaign" }, { kind: "coin", cls: "Stall" }], current: 0, lossStreak: 2 });
    check("a reorder that moves the running step to index 0 keeps it current there", r2.status === 200 && queueRow(a).current === 0 && queueRow(a).lossStreak === 2, JSON.stringify(queueRow(a)));

    // An out-of-range current is clamped rather than trusted outright.
    const r3 = await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign" }], current: 99, lossStreak: -5 });
    check("an out-of-range current/lossStreak is clamped, not stored as-is", r3.status === 200 && queueRow(a).current === 0 && queueRow(a).lossStreak === 0, JSON.stringify(queueRow(a)));
  }

  // ---------- the fallback: insurance for when the real queue is stuck, not another queue step ----------
  {
    const a = await account("fallback", 150, { Magic: 0, Melee: 20 }); // no Magic tokens
    clearRing(a);
    const bad = [
      [{ fallback: { kind: "nonsense" } }, "bad fallback kind"],
      [{ fallback: { kind: "ladder", cls: "Fire" } }, "bad fallback cls"],
    ];
    for (const [extra, label] of bad) {
      const r = await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign" }], ...extra });
      check(`rejects: ${label}`, r.status === 400, JSON.stringify(r.data));
    }
    // Speedster costs Magic tokens (0 available) -- always illegal. Fallback: the Melee ladder.
    const r0 = await a.call("POST", "/repeat/queue", { steps: [{ kind: "coin", cls: "Speedster" }], fallback: { kind: "ladder", cls: "Melee" } });
    check("the fallback fires in place of a stuck queue", r0.status === 200 && r0.data.fired === true, JSON.stringify(r0.data));
    const firstFired = dbGet("SELECT opponent_kind FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 1", [a.id]).opponent_kind;
    check("...and it was really the fallback, not the stuck step", firstFired === "ladder_melee_streak", firstFired);
    let q = queueRow(a);
    check("the real queue's position is untouched by a fallback fire", q.current === 0 && q.lossStreak === 0 && q.steps[0].kind === "coin", JSON.stringify(q));
    check("a stopAfterLosses on the fallback itself is dropped -- it's a last resort, not a link to chain off", q.fallback.stopAfterLosses === 0, JSON.stringify(q.fallback));
    for (let i = 0; i < 2; i++) await tickOnce(a);
    q = queueRow(a);
    check("it keeps using the fallback every tick the real queue stays stuck", q.current === 0 && q.fallback.kind === "ladder", JSON.stringify(q));
    const recentKinds = dbGet("SELECT GROUP_CONCAT(opponent_kind) k FROM (SELECT opponent_kind FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 3)", [a.id]).k.split(",");
    check("...every one of those fights was really the fallback ladder", recentKinds.every((k) => k === "ladder_melee_streak"), recentKinds.join(","));

    // Once the real queue becomes legal again, it resumes on its own -- no manual restart needed.
    dbRun("UPDATE users SET magic_tokens = 20 WHERE id = ?", [a.id]);
    await tickOnce(a);
    const resumed = dbGet("SELECT opponent_kind FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 1", [a.id]).opponent_kind;
    check("the real queue resumes on its own once unstuck", resumed === "coin_speedster", resumed);

    // A live click (readyOrQueue) keeps whatever fallback was already set -- clearRing() wipes
    // queued_action_json entirely (it's meant for "start completely fresh" elsewhere in this
    // file), so just the cooldown timer is cleared here, keeping the queue+fallback in place for
    // readyOrQueue to actually read.
    dbRun("UPDATE users SET magic_tokens = 0, cooldown_ends_at = NULL WHERE id = ?", [a.id]);
    await a.call("POST", "/campaign/attempt");
    check("a live click preserves the account's existing fallback", queueRow(a).fallback && queueRow(a).fallback.kind === "ladder", JSON.stringify(queueRow(a)));

    // Saving a queue with no fallback field clears it.
    clearRing(a);
    await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign" }] });
    check("a save with no fallback field clears it", queueRow(a).fallback === null, JSON.stringify(queueRow(a)));

    // With NO fallback set, a fully stuck queue stops itself exactly like before this existed.
    clearRing(a);
    dbRun("UPDATE users SET magic_tokens = 0, melee_tokens = 0, ranged_tokens = 0 WHERE id = ?", [a.id]);
    const stuck = await a.call("POST", "/repeat/queue", { steps: [{ kind: "coin", cls: "Speedster" }] });
    check("no fallback, queue stuck: nothing fires and the repeat stops with a notice", stuck.data.fired === false && dbGet("SELECT queued_action_json, repeat_notice FROM users WHERE id = ?", [a.id]).queued_action_json === null, JSON.stringify(stuck.data));
  }

  // ---------- /repeat/stop clears a multi-step queue just like a single one ----------
  {
    const a = await account("stop", 150);
    clearRing(a);
    await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign" }, { kind: "ladder", cls: "Ranged" }] });
    await a.call("POST", "/repeat/stop");
    check("Stop clears the whole queue", dbGet("SELECT queued_action_json FROM users WHERE id = ?", [a.id]).queued_action_json === null);
  }

  // ---------- GET /me reports the normalized queue shape ----------
  {
    const a = await account("shape", 150);
    clearRing(a);
    await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign", stopAfterLosses: 5 }, { kind: "ladder", cls: "Magic" }] });
    const u = await me(a);
    const rep = u.cooldown.repeat;
    check("/me's cooldown.repeat carries the full queue shape", rep && rep.steps.length === 2 && rep.current === 0 && rep.lossStreak === 0 && rep.steps[0].stopAfterLosses === 5 && rep.steps[1].cls === "Magic", JSON.stringify(rep));
  }

  // ---------- a pre-queue single-action row (written before this feature existed) still works ----------
  {
    const a = await account("legacy", 150);
    dbRun("UPDATE users SET queued_action_json = ?, cooldown_ends_at = ? WHERE id = ?",
      [JSON.stringify({ kind: "campaign", cls: null, repeat: true }), new Date(Date.now() - 1000).toISOString(), a.id]);
    const u = await me(a);
    check("an old flat {kind,cls,repeat} row reads as a one-step queue", u.cooldown.repeat && u.cooldown.repeat.steps.length === 1 && u.cooldown.repeat.steps[0].kind === "campaign", JSON.stringify(u.cooldown.repeat));
    check("...and it actually fired", dbGet("SELECT COUNT(*) n FROM battles WHERE user_id = ?", [a.id]).n === 1);
  }

  // ---------- repeatCount: a fixed number of RUNS (win or lose), independent of stopAfterLosses ----------
  {
    const a = await account("repeatCount", 150); // sure win
    clearRing(a);
    const bad = [
      [{ steps: [{ kind: "campaign", repeatCount: 0 }] }, "repeatCount: 0 explicitly given"],
      [{ steps: [{ kind: "campaign", repeatCount: -1 }] }, "negative repeatCount"],
      [{ steps: [{ kind: "campaign", repeatCount: 1.5 }] }, "non-integer repeatCount"],
    ];
    for (const [body, label] of bad) {
      const r = await a.call("POST", "/repeat/queue", body);
      check(`rejects: ${label}`, r.status === 400, JSON.stringify(r.data));
    }
    await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign", repeatCount: 3 }, { kind: "ladder", cls: "Ranged" }] });
    let seenAdvance = false;
    for (let i = 0; i < 4 && !seenAdvance; i++) { await tickOnce(a); const q = queueRow(a); if (q.steps.length === 1 && q.steps[0].kind === "ladder") seenAdvance = true; }
    check("after exactly 3 runs the campaign step is finished and removed, win or lose", seenAdvance, JSON.stringify(queueRow(a)));
    check("runCount starts over for the new top step", queueRow(a).runCount <= 1, JSON.stringify(queueRow(a)));
    const recentKinds = dbGet("SELECT GROUP_CONCAT(opponent_kind) k FROM (SELECT opponent_kind FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 4)", [a.id]).k.split(",");
    check("exactly 3 campaign runs were fought before the handoff (all wins)", recentKinds.filter((k) => k === "campaign").length === 3, recentKinds.join(","));

    // repeatCount 0/absent (the default): no run-count handoff at all, however many times it fires.
    const b = await account("repeatCountOff", 150);
    clearRing(b);
    await b.call("POST", "/repeat/queue", { steps: [{ kind: "campaign" }, { kind: "ladder", cls: "Ranged" }] });
    for (let i = 0; i < 5; i++) await tickOnce(b);
    check("with no repeatCount, 5 more runs never finish the top step", queueRow(b).steps.length === 2 && queueRow(b).steps[0].kind === "campaign", JSON.stringify(queueRow(b)));

    // repeatCount and stopAfterLosses on the SAME campaign step: whichever fires first wins. A sure
    // loser with stopAfterLosses 2 and repeatCount 10 hands off after 2 losses, well short of 10 runs.
    const c = await account("repeatCountVsLoss", 1); // sure loss
    dbRun("UPDATE users SET magic_tokens = 50, melee_tokens = 50, ranged_tokens = 50 WHERE id = ?", [c.id]);
    clearRing(c);
    await c.call("POST", "/repeat/queue", { steps: [{ kind: "campaign", stopAfterLosses: 2, repeatCount: 10 }, { kind: "ladder", cls: "Ranged" }] });
    let seenAdvance2 = false;
    for (let i = 0; i < 3 && !seenAdvance2; i++) { await tickOnce(c); const q = queueRow(c); if (q.steps.length === 1 && q.steps[0].kind === "ladder") seenAdvance2 = true; }
    check("stopAfterLosses finishes the step well before repeatCount would", seenAdvance2, JSON.stringify(queueRow(c)));

    // The LAST step finishing ends the queue (with a notice), unless a fallback is set, which then keeps running.
    const d = await account("queueDone", 150);
    clearRing(d);
    await d.call("POST", "/repeat/queue", { steps: [{ kind: "campaign", repeatCount: 2 }] });
    await tickOnce(d);
    const du = dbGet("SELECT queued_action_json, repeat_notice FROM users WHERE id = ?", [d.id]);
    check("when the last step finishes and there's no fallback, the queue is done, with a notice", du.queued_action_json === null && JSON.parse(du.repeat_notice || "{}").reason === "queue_done", JSON.stringify(du));
    const e = await account("queueDoneFallback", 150);
    clearRing(e);
    await e.call("POST", "/repeat/queue", { steps: [{ kind: "campaign", repeatCount: 1 }], fallback: { kind: "ladder", cls: "Ranged" } });
    const eq = queueRow(e);
    check("with a fallback, a finished queue keeps running the fallback", eq && eq.steps.length === 0 && eq.fallback && eq.fallback.kind === "ladder", JSON.stringify(eq));
    await tickOnce(e);
    check("...and the fallback really fires on the next tick", dbGet("SELECT opponent_kind FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 1", [e.id]).opponent_kind.startsWith("ladder_ranged"));
  }

  // ---------- teamId: switches the active team before a step fires or is checked for legality ----------
  {
    const a = await account("teamSwitch", 150);
    clearRing(a);
    const created = await a.call("POST", "/teams", {});
    check("a second team can be created", created.status === 201 && created.data.teams.length === 2, JSON.stringify(created.data));
    const team2Id = created.data.teams.find((t) => !t.active).id;

    // A brand-new team starts EMPTY -- field one fighter into it (an empty team would just make
    // the step illegal via the ordinary MIN_TEAM_SIZE check, same as an empty team does today
    // outside the queue entirely; that's not what this is testing). Switching to team2, moving a
    // fighter in, then saving it into team2's own snapshot, then switching back to team1.
    const chars = (await a.call("GET", "/characters")).data.characters;
    await a.call("POST", `/teams/${team2Id}/activate`, {});
    await a.call("POST", `/characters/${chars[0].id}/activate`, { slotPosition: 0 });
    await a.call("POST", `/teams/${team2Id}/save-lineup`, {}); // the roster bar only changes the working lineup; saving is explicit
    const team1Id = (await a.call("GET", "/teams")).data.teams.find((t) => t.id !== team2Id).id;
    await a.call("POST", `/teams/${team1Id}/activate`, {});

    const bad = await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign", teamId: team2Id + 99999 }] });
    check("rejects a teamId that isn't one of the caller's own teams", bad.status === 400, JSON.stringify(bad.data));

    const r = await a.call("POST", "/repeat/queue", { steps: [{ kind: "campaign", teamId: team2Id }] });
    check("a step naming a team still fires normally", r.status === 200 && r.data.fired === true, JSON.stringify(r.data));
    const teamsAfter = (await a.call("GET", "/teams")).data.teams;
    check("firing that step actually switched the active team to the one it named", teamsAfter.find((t) => t.id === team2Id).active === true, JSON.stringify(teamsAfter));

    // The named team gets deleted out from under a saved step (only possible once it's not the
    // active one) -- firing that step again should fail soft (just use whatever's active), not error.
    await a.call("POST", `/teams/${team1Id}/activate`, {});
    const del = await a.call("DELETE", `/teams/${team2Id}`);
    check("the now-inactive team can be deleted", del.status === 200, JSON.stringify(del.data));
    clearRing(a);
    dbRun("UPDATE users SET queued_action_json = ? WHERE id = ?", [JSON.stringify({ steps: [{ kind: "campaign", cls: null, teamId: team2Id, stopAfterLosses: 0, repeatCount: 0 }], current: 0, lossStreak: 0, runCount: 0, fallback: null, repeat: true }), a.id]);
    const before = dbGet("SELECT COUNT(*) n FROM battles WHERE user_id = ?", [a.id]).n;
    await tickOnce(a);
    check("a step whose team was deleted still fires (fails soft, doesn't 500 or get stuck)", dbGet("SELECT COUNT(*) n FROM battles WHERE user_id = ?", [a.id]).n === before + 1);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
