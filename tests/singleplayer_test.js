// Regression test for the offline single-player (GitHub Pages) build under docs/ -- exercises
// docs/js/localApi.js's whole route table against docs/game/bundle.js (the real game/*.js engine,
// concatenated for the browser -- see tools/build_singleplayer_bundle.js), inside a minimal faked
// browser environment (window/localStorage/URLSearchParams). This is the same "check(name, cond)"
// convention the rest of tests/ uses, just driving the local engine instead of a running HTTP
// server, since this build has no server to run.
//
// Run: node tools/build_singleplayer_bundle.js && node tests/singleplayer_test.js
// (also wired up as: npm run test:singleplayer)
const fs = require("fs");
const path = require("path");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

function freshBrowserGlobals(store = {}) {
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  const sandbox = { localStorage, window: { localStorage }, URLSearchParams };
  const bundleSrc = fs.readFileSync(path.join(__dirname, "..", "docs", "game", "bundle.js"), "utf8");
  const localApiSrc = fs.readFileSync(path.join(__dirname, "..", "docs", "js", "localApi.js"), "utf8");
  const stringsSrc = fs.readFileSync(path.join(__dirname, "..", "docs", "strings.js"), "utf8");
  // vm.runInNewContext gives each test its own globals -- no cross-contamination between the two
  // "saves" this file exercises (a fresh signup and an already-populated offline-catchup save).
  const vm = require("vm");
  vm.createContext(sandbox);
  vm.runInContext(stringsSrc, sandbox);
  vm.runInContext(bundleSrc, sandbox);
  vm.runInContext(localApiSrc, sandbox);
  const api = sandbox.window.api;
  api.modules = sandbox.window.GameModules;
  return api;
}

async function main() {
  // ---- Fresh save lifecycle: signup -> character creation -> campaign -> battle history/replay ----
  {
    const api = freshBrowserGlobals();
    await api("/me").then(() => check("no save yet -> /me rejects", false)).catch((e) => check("no save yet -> /me rejects", /No local save/.test(e.message), e.message));

    const signup = await api("/signup", { method: "POST", body: JSON.stringify({ username: "Playtester" }) });
    check("signup returns starting balances", signup.user.coin === 100 && signup.user.tier === 1, JSON.stringify(signup));

    const me0 = await api("/me");
    check("fresh save has no roster yet", me0.roster.length === 0);
    check("dev tools are always on in this build", me0.user.devToolsEnabled === true);

    const created = await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
    check("first character auto-activates into slot 0", created.character.slot_position === 0, JSON.stringify(created.character));

    const attempt1 = await api("/campaign/attempt", { method: "POST" });
    check("campaign attempt 1 resolves with a winner", attempt1.winner === "L" || attempt1.winner === "R", JSON.stringify(attempt1));
    check("Fire's early-track level 1 opponent is Nature", attempt1.opponentAff === "Nature", JSON.stringify(attempt1));

    const ringMs = Date.parse((await api("/me")).user.cooldown_ends_at) - Date.now();
    check("beta ring is 1 minute, not the real game's 3", ringMs > 50000 && ringMs <= 60000, String(ringMs));

    check("campaign level 1 enemy is level 1 (and replays record levels)", attempt1.record.initial.right.active.level === 1 && attempt1.record.initial.left.active.level === 1, JSON.stringify(attempt1.record.initial.right.active));
    const attempt2 = await api("/campaign/attempt", { method: "POST" });
    check("second attempt while on cooldown gets queued, not fought", attempt2.queued === true, JSON.stringify(attempt2));

    const battles = await api("/battles");
    check("battle history has exactly the one resolved fight", battles.battles.length === 1, JSON.stringify(battles));
    const detail = await api(`/battles/${battles.battles[0].id}`);
    check("battle detail carries a replayable record", Array.isArray(detail.battle.record.turns), JSON.stringify(detail.battle));

    const leaderboard = await api("/leaderboard");
    check("leaderboard is just this save, ranked #1", leaderboard.entries.length === 1 && leaderboard.entries[0].rank === 1, JSON.stringify(leaderboard));

    const chat1 = await api("/chat/messages");
    check("chat shows exactly one offline-notice system message", chat1.messages.length === 1 && chat1.messages[0].username === "System", JSON.stringify(chat1));
    const chat2 = await api("/chat/messages?sinceId=1");
    check("chat doesn't re-send the same system message on every poll", chat2.messages.length === 0, JSON.stringify(chat2));
    await api("/chat/messages", { method: "POST", body: JSON.stringify({ body: "hello?" }) })
      .then(() => check("posting to chat is rejected", false))
      .catch((e) => check("posting to chat is rejected", /other players/.test(e.message), e.message));

    await api("/market/orders", { method: "POST", body: JSON.stringify({ side: "buy", tokenType: "Magic", quantity: 1, price: 1 }) })
      .then(() => check("placing a market order is rejected", false))
      .catch((e) => check("placing a market order is rejected", /other players/.test(e.message), e.message));
    const book = await api("/market/book/Magic");
    check("market book is always empty (no counterparties)", book.buys.length === 0 && book.sells.length === 0 && book.lastTrade === null, JSON.stringify(book));

    await api("/dev/reset-cooldown", { method: "POST" });
    const meReady = await api("/me");
    check("dev reset-cooldown actually clears the ring", !meReady.user.cooldown_ends_at, JSON.stringify(meReady.user));

    const wipe = await api("/account/delete", { method: "POST" });
    check("account/delete reports ok", wipe.ok === true);
    await api("/me").then(() => check("save is actually gone after reset", false)).catch((e) => check("save is actually gone after reset", /No local save/.test(e.message)));
  }

  // ---- Concurrent polls must not lose updates: a queued campaign whose ring has already ended
  // fires exactly once and stays fired when /me, /battles and /ladder/streak/status all race,
  // the way the dashboard's refreshAll() calls them. ----
  {
    const store = {};
    const api = freshBrowserGlobals(store);
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "Racer" }) });
    await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
    const key = "pbbg_singleplayer_save_v1";
    const save = JSON.parse(store[key]);
    save.user.cooldown_ends_at = new Date(Date.now() - 1000).toISOString();
    save.user.queued_action_json = JSON.stringify({ kind: "campaign", cls: null });
    store[key] = JSON.stringify(save);

    await Promise.all([api("/me"), api("/battles"), api("/ladder/streak/status")]);
    const after = await api("/battles");
    check("queued campaign auto-fires once and survives concurrent polls", after.battles.length === 1, JSON.stringify(after.battles.length));
    const meAfter = await api("/me");
    check("auto-fired campaign advanced progress and cleared the queue", meAfter.user.level === 2 && !meAfter.user.queued_action_json, JSON.stringify(meAfter.user));
  }

  // ---- Idle-game repeat: picking Campaign keeps re-attempting it every ring until Stop ----
  {
    const store = {};
    const api = freshBrowserGlobals(store);
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "Idler" }) });
    await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
    const key = "pbbg_singleplayer_save_v1";
    const expireRing = () => { const sv = JSON.parse(store[key]); sv.user.cooldown_ends_at = new Date(Date.now() - 1000).toISOString(); store[key] = JSON.stringify(sv); };

    await api("/campaign/attempt", { method: "POST" });
    const meRepeat = await api("/me");
    check("clicking Campaign leaves it as the repeat action", meRepeat.user.cooldown.repeat && meRepeat.user.cooldown.repeat.kind === "campaign", JSON.stringify(meRepeat.user.cooldown));
    expireRing(); await api("/me");
    expireRing(); await api("/me");
    check("repeat re-fires every ring end without another click", (await api("/battles")).battles.length === 3, String((await api("/battles")).battles.length));
    check("repeat is still active after firing", !!(await api("/me")).user.cooldown.repeat);

    await api("/repeat/stop", { method: "POST" });
    expireRing(); await api("/me");
    check("after Stop nothing fires on its own", (await api("/battles")).battles.length === 3);

    await api("/dev/reset-cooldown", { method: "POST" });
    await api("/campaign/attempt", { method: "POST" });
    await api("/dev/reset-cooldown", { method: "POST" });
    check("dev reset-cooldown also clears the repeat", !(await api("/me")).user.cooldown.repeat);
  }

  // ---- Enemy level runs continuously across tiers (Tier 2 Level 3 = 13), not reset per tier ----
  {
    const store = {};
    const api = freshBrowserGlobals(store);
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "Climber" }) });
    await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
    await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Smash" }) });
    const key = "pbbg_singleplayer_save_v1";
    const sv = JSON.parse(store[key]);
    sv.user.tier = 2; sv.user.level = 3; sv.characters[1].slot_position = 1;
    store[key] = JSON.stringify(sv);
    const t2 = await api("/campaign/attempt", { method: "POST" });
    check("Tier 2 Level 3 enemies are level 13", t2.record.initial.right.active.level === 13, JSON.stringify(t2.record.initial.right.active));
  }

  // ---- Player characters strictly follow their Tactics (default: always Slot 1) -- no voluntary
  // switching from the NPC heuristic scorer. Runs many 2v2s through the same setup builder shape
  // localApi uses (tacticsRules always attached) and checks the player side never switches. ----
  {
    const { modules } = freshBrowserGlobals();
    const { runBattle } = modules["battleEngine.js"];
    const { generateCampaignTeam } = modules["rosterGenerator.js"];
    const { evaluateCondition } = modules["tactics.js"];
    let voluntarySwitches = 0;
    for (let i = 0; i < 40; i++) {
      const teamL = [
        { cls: "Magic", aff: "Fire", boots: "Power", slot3: null, slot4: null, special: null, level: 1, isPlayerCharacter: true, tacticsRules: { rules: [], fallback: { type: "slot1" } } },
        { cls: "Melee", aff: "Smash", boots: "Power", slot3: null, slot4: null, special: null, level: 1, isPlayerCharacter: true, tacticsRules: { rules: [], fallback: { type: "slot1" } } },
      ];
      const result = runBattle(teamL, generateCampaignTeam(2));
      voluntarySwitches += result.log.filter((l) => /^L switches to/.test(l)).length;
    }
    check("player characters never switch on their own without Tactics", voluntarySwitches === 0, String(voluntarySwitches));
    const self = { hp: 200, maxHp: 1000, mana: 10, maxMana: 100, aff: "Fire", chilled: false };
    const enemy = { hp: 900, maxHp: 1000, mana: 50, maxMana: 100, aff: "Water", chilled: true };
    const ctx = { self, enemy, pairedActionManaCost: 20 };
    check("evaluateCondition: self_hp_below", evaluateCondition({ type: "self_hp_below", value: 30 }, ctx) === true);
    check("evaluateCondition: enemy_hp_below (not met)", evaluateCondition({ type: "enemy_hp_below", value: 30 }, ctx) === false);
    check("evaluateCondition: self_mana_available (not enough)", evaluateCondition({ type: "self_mana_available" }, ctx) === false);
    check("evaluateCondition: enemy_status_present", evaluateCondition({ type: "enemy_status_present", value: "chilled" }, ctx) === true);
    check("evaluateCondition: enemy_affinity_is", evaluateCondition({ type: "enemy_affinity_is", value: "Water" }, ctx) === true);
    check("evaluateCondition: unknown type fails closed", evaluateCondition({ type: "nope" }, ctx) === false);
  }

  // ---- Ladder opponents level with the tier: T1 = 1, T2 = 10, T3 = 20 ----
  {
    const store = {};
    const api = freshBrowserGlobals(store);
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "Ladderer" }) });
    for (const [aff, slot] of [["Fire", 0], ["Smash", 1], ["Bow", 2]]) await api("/characters", { method: "POST", body: JSON.stringify({ cls: { Fire: "Magic", Smash: "Melee", Bow: "Ranged" }[aff], aff }) });
    const key = "pbbg_singleplayer_save_v1";
    for (const [tier, expected] of [[1, 1], [2, 10], [3, 20]]) {
      const sv = JSON.parse(store[key]);
      sv.user.tier = tier; sv.user.cooldown_ends_at = null; sv.user.queued_action_json = null; sv.ladderStreak = null;
      sv.characters.forEach((c, i) => { c.slot_position = i < tier ? i : null; });
      store[key] = JSON.stringify(sv);
      const r = await api("/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Magic" }) });
      check(`Tier ${tier} ladder opponent is level ${expected}`, r.record.initial.right.active.level === expected, JSON.stringify(r.record.initial.right.active));
    }
  }

  // ---- Picking another action while a Bank/Push decision is pending banks it (no hunting for the panel) ----
  {
    const store51 = {};
    const key51 = "pbbg_singleplayer_save_v1";
    const api = freshBrowserGlobals(store51);
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "Switcher" }) });
    await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Ranged", aff: "Bow" }) });
    // Bank/Push decisions only open once a fighter is level 51 -- before that a ladder win just pays out.
    const lockedWin = await (async () => { for (let i = 0; i < 8; i++) { await api("/dev/reset-cooldown", { method: "POST" }); const r = await api("/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Ranged" }) }); if (r.winner === "L") return r; } return null; })();
    check("below level 51 a ladder win pays out but opens no Bank/Push decision", lockedWin && lockedWin.tokensAwarded > 0 && lockedWin.streak === null, JSON.stringify(lockedWin && lockedWin.streak));
    const meDrop = (await api("/me")).user;
    check("the Ranged ladder drops MAGIC tokens (the class it counters), not its own", meDrop.magic_tokens > 0 && meDrop.ranged_tokens === 0 && lockedWin.tokenType === "Magic", JSON.stringify({ m: meDrop.magic_tokens, r: meDrop.ranged_tokens, t: lockedWin.tokenType }));
    await api("/ladder/policies/unlock", { method: "POST" }).then(() => check("policy unlock is refused below level 51", false)).catch((e) => check("policy unlock is refused below level 51", /level 51/.test(e.message), e.message));
    { const sv = JSON.parse(store51[key51]); sv.characters.forEach((c) => { c.level = 51; }); store51[key51] = JSON.stringify(sv); }
    let streak = null;
    for (let i = 0; i < 8 && !streak; i++) {
      await api("/dev/reset-cooldown", { method: "POST" });
      streak = (await api("/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Ranged" }) })).streak;
    }
    check("setup: reached a pending streak decision", !!streak);
    const switched = await api("/campaign/attempt", { method: "POST" });
    check("starting Campaign while a decision is pending succeeds instead of erroring", switched.queued === true || typeof switched.winner === "string", JSON.stringify(switched));
    check("...and the pending streak was banked", (await api("/ladder/streak/status")).streak === null);
  }

  // ---- Deeper systems: leveling/tokens, ladder streaks, tactics, manual battle ----
  {
    const api = freshBrowserGlobals();
    await api("/signup", { method: "POST", body: JSON.stringify({ username: "Tester2" }) });
    const created = await api("/characters", { method: "POST", body: JSON.stringify({ cls: "Ranged", aff: "Bow" }) });
    await api("/dev/reset-cooldown", { method: "POST" });

    for (let i = 0; i < 3; i++) {
      await api("/campaign/attempt", { method: "POST" });
      await api("/dev/reset-cooldown", { method: "POST" });
    }
    const meAfter3 = await api("/me");
    const lastBattle = (await api("/battles")).battles[0];
    const lastRecord = (await api(`/battles/${lastBattle.id}`)).battle.record;
    check("campaign enemy level equals the campaign level it was fought at", lastRecord.initial.right.active.level === 3, JSON.stringify(lastRecord.initial.right.active));
    check("3 campaign wins raise campaign_levels_beaten to 3", meAfter3.user.campaign_levels_beaten === 3, JSON.stringify(meAfter3.user));

    const streakStart = await api("/ladder/streak/start", { method: "POST", body: JSON.stringify({ cls: "Ranged" }) });
    check("ladder streak start resolves with a winner", streakStart.winner === "L" || streakStart.winner === "R", JSON.stringify(streakStart));
    if (streakStart.streak) {
      const decide = await api("/ladder/streak/decide", { method: "POST", body: JSON.stringify({ action: "bank" }) });
      check("banking a streak clears it", decide.streak === null, JSON.stringify(decide));
    }
    await api("/dev/reset-cooldown", { method: "POST" });

    const charId = created.character.id;
    const loadout = await api(`/characters/${charId}/loadout`, { method: "POST", body: JSON.stringify({ boots: "Fast" }) });
    check("loadout change persists", loadout.character.boots === "Fast", JSON.stringify(loadout.character));

    const tacticsCatalog = await api("/tactics/catalog");
    check("tactics catalog exposes all 6 condition types", tacticsCatalog.conditions.length === 6, JSON.stringify(tacticsCatalog.conditions));

    const manualStart = await api("/battle/manual/start", { method: "POST", body: JSON.stringify({ mode: "campaign" }) });
    check("manual battle starts on turn 1 with at least one legal move", manualStart.state.turnNum === 1 && manualStart.state.legalActions.moves.length >= 1, JSON.stringify(manualStart.state));
    const manualState = await api("/battle/manual/state");
    check("manual battle state is fetchable mid-fight", !!manualState.state);
    await api("/battle/manual/forfeit", { method: "POST" });
    await api("/battle/manual/state").then(() => check("forfeited manual battle has no session left", false)).catch((e) => check("forfeited manual battle has no session left", /No manual battle/.test(e.message)));
    await api("/dev/reset-cooldown", { method: "POST" });

    const abilities = await api("/ability-options/Ranged/Bow");
    check("ability options resolve for a valid class/affinity pair", !!abilities.options.slot1, JSON.stringify(abilities.options));
    await api("/ability-options/Ranged/Water")
      .then(() => check("ability options reject an invalid class/affinity pair", false))
      .catch((e) => check("ability options reject an invalid class/affinity pair", /Invalid class\/affinity/.test(e.message)));

    const presets = await api("/ai-presets");
    check("ai-presets exposes all 12 evolved presets", presets.presets.length === 12, presets.presets.length);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
