// Drives the REAL running server's Tactics endpoints over HTTP (see tactics-system-spec.md and
// game/tactics.js): the level-11 gate, the account-wide unlock shop (conditions/actions/rule-
// slots/fallback-config), and a character's own rule-list save/validate. Requires the server to
// already be running on :3001 (node index.js). Run: node tests/tactics_test.js
const { uid, testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { run: dbRun } = require("../db.js");
const { chooseTacticsAction } = require("../game/tactics.js");
const { instantiateSide } = require("../game/battleEngine.js");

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
  const username = `tactics_${suffix}`;
  const token = await signup(username);
  dbRun("UPDATE users SET coin = 5000 WHERE username = ?", [username]);

  const created = await api(token, "/characters", { method: "POST", body: JSON.stringify({ cls: "Melee", aff: "Slash" }) });
  const charId = created.data.character.id;
  check("Character created at level 1", created.data.character.level === 1, JSON.stringify(created.data));

  // ---- Level gate: matches the same level-11 threshold Signature unlocks at ----
  const gateGet = await api(token, `/characters/${charId}/tactics`);
  check("GET tactics reports locked below level 11", gateGet.status === 200 && gateGet.data.unlocked === false, JSON.stringify(gateGet.data));
  check("GET tactics defaults to zero rules / hardcoded fallback before anything is configured", gateGet.data.tactics.rules.length === 0 && gateGet.data.tactics.fallback.type === "slot1", JSON.stringify(gateGet.data.tactics));

  const gatePut = await api(token, `/characters/${charId}/tactics`, { method: "PUT", body: JSON.stringify({ rules: [], fallback: { type: "slot1" } }) });
  check("PUT tactics is refused below level 11", gatePut.status === 403, JSON.stringify(gatePut.data));

  dbRun("UPDATE characters SET level = 11 WHERE id = ?", [charId]);
  const unlockedGet = await api(token, `/characters/${charId}/tactics`);
  check("GET tactics reports unlocked at level 11", unlockedGet.data.unlocked === true, JSON.stringify(unlockedGet.data));

  // ---- Account-wide catalog / unlock shop ----
  const catalog0 = await api(token, "/tactics/catalog");
  check("Fresh account starts with 0 conditions/actions and 1 free rule slot", catalog0.data.unlocks.conditions.length === 0 && catalog0.data.unlocks.actions.length === 0 && catalog0.data.unlocks.ruleSlots === 1, JSON.stringify(catalog0.data.unlocks));

  const unauthorizedRule = await api(token, `/characters/${charId}/tactics`, {
    method: "PUT", body: JSON.stringify({ rules: [{ condition: { type: "enemy_hp_below", value: 30 }, action: { type: "special" } }], fallback: { type: "slot1" } }),
  });
  check("Saving a rule using a not-yet-unlocked condition/action is refused (400)", unauthorizedRule.status === 400, JSON.stringify(unauthorizedRule.data));

  const insufficientCoin = await (async () => {
    dbRun("UPDATE users SET coin = 0 WHERE username = ?", [username]);
    const r = await api(token, "/tactics/unlock", { method: "POST", body: JSON.stringify({ type: "condition", id: "enemy_hp_below" }) });
    dbRun("UPDATE users SET coin = 5000 WHERE username = ?", [username]);
    return r;
  })();
  check("Unlocking with insufficient coin is refused (402)", insufficientCoin.status === 402, JSON.stringify(insufficientCoin.data));

  const unlockCond = await api(token, "/tactics/unlock", { method: "POST", body: JSON.stringify({ type: "condition", id: "enemy_hp_below" }) });
  check("Unlocking a real condition succeeds", unlockCond.status === 200 && unlockCond.data.unlocks.conditions.includes("enemy_hp_below"), JSON.stringify(unlockCond.data));
  check("Unlocking deducts the real coin cost", unlockCond.data.coin === 5000 - 150, JSON.stringify(unlockCond.data));

  const doubleUnlock = await api(token, "/tactics/unlock", { method: "POST", body: JSON.stringify({ type: "condition", id: "enemy_hp_below" }) });
  check("Re-unlocking an already-unlocked condition is refused (400)", doubleUnlock.status === 400, JSON.stringify(doubleUnlock.data));

  const unlockAction = await api(token, "/tactics/unlock", { method: "POST", body: JSON.stringify({ type: "action", id: "special" }) });
  check("Unlocking a real action succeeds", unlockAction.status === 200 && unlockAction.data.unlocks.actions.includes("special"), JSON.stringify(unlockAction.data));

  const unknownType = await api(token, "/tactics/unlock", { method: "POST", body: JSON.stringify({ type: "condition", id: "not_a_real_condition" }) });
  check("Unlocking an unknown condition id is refused (400)", unknownType.status === 400, JSON.stringify(unknownType.data));

  // ---- Saving a rule list, now that a condition + action are unlocked ----
  const oneRule = { rules: [{ condition: { type: "enemy_hp_below", value: 30 }, action: { type: "special" } }], fallback: { type: "slot1" } };
  const saveOk = await api(token, `/characters/${charId}/tactics`, { method: "PUT", body: JSON.stringify(oneRule) });
  check("Saving a legal 1-rule config succeeds", saveOk.status === 200 && saveOk.data.tactics.rules.length === 1, JSON.stringify(saveOk.data));

  const badPercent = await api(token, `/characters/${charId}/tactics`, {
    method: "PUT", body: JSON.stringify({ rules: [{ condition: { type: "enemy_hp_below", value: 150 }, action: { type: "special" } }], fallback: { type: "slot1" } }),
  });
  check("An out-of-range percent value is refused (400)", badPercent.status === 400, JSON.stringify(badPercent.data));

  // ---- Rule slot cap: still only 1 free slot, a 2nd rule should be refused until purchased ----
  const twoRules = {
    rules: [
      { condition: { type: "enemy_hp_below", value: 30 }, action: { type: "special" } },
      { condition: { type: "enemy_hp_below", value: 60 }, action: { type: "special" } },
    ],
    fallback: { type: "slot1" },
  };
  const overCap = await api(token, `/characters/${charId}/tactics`, { method: "PUT", body: JSON.stringify(twoRules) });
  check("Saving more rules than unlocked rule slots is refused (400)", overCap.status === 400, JSON.stringify(overCap.data));

  const unlockSlot = await api(token, "/tactics/unlock", { method: "POST", body: JSON.stringify({ type: "ruleSlot" }) });
  check("Unlocking the 2nd rule slot succeeds", unlockSlot.status === 200 && unlockSlot.data.unlocks.ruleSlots === 2, JSON.stringify(unlockSlot.data));

  const withinCap = await api(token, `/characters/${charId}/tactics`, { method: "PUT", body: JSON.stringify(twoRules) });
  check("Saving 2 rules succeeds once the 2nd rule slot is unlocked", withinCap.status === 200 && withinCap.data.tactics.rules.length === 2, JSON.stringify(withinCap.data));

  // ---- Configurable fallback ----
  const fallbackBeforeUnlock = await api(token, `/characters/${charId}/tactics`, { method: "PUT", body: JSON.stringify({ rules: [], fallback: { type: "special" } }) });
  check("A non-slot1 fallback is refused before the configurable-fallback unlock is bought (400)", fallbackBeforeUnlock.status === 400, JSON.stringify(fallbackBeforeUnlock.data));

  const unlockFallback = await api(token, "/tactics/unlock", { method: "POST", body: JSON.stringify({ type: "fallback" }) });
  check("Unlocking the configurable fallback succeeds", unlockFallback.status === 200 && unlockFallback.data.unlocks.fallbackConfigurable === true, JSON.stringify(unlockFallback.data));

  const fallbackAfterUnlock = await api(token, `/characters/${charId}/tactics`, { method: "PUT", body: JSON.stringify({ rules: [], fallback: { type: "special" } }) });
  check("A configured (non-slot1) fallback now saves successfully", fallbackAfterUnlock.status === 200 && fallbackAfterUnlock.data.tactics.fallback.type === "special", JSON.stringify(fallbackAfterUnlock.data));

  // ---- Engine-level: chooseTacticsAction actually drives a real fighter's decision in battle.
  // This exercises evaluateCondition, the one piece left as a TODO(human) in game/tactics.js --
  // reported as a distinct, named failure (not a crashed process) if it's still unimplemented, so
  // the rest of this suite's results stay legible either way. ----
  try {
    const [me] = instantiateSide([{ cls: "Melee", aff: "Slash", boots: "Power", level: 11, isPlayerCharacter: true }]);
    const [opp] = instantiateSide([{ cls: "Ranged", aff: "Bow", boots: "Power", level: 1 }]);
    opp.hp = 200; // below the 30% threshold (300) the rule below checks
    const specialCandidate = { id: "riposte", name: "Riposte", manaCost: 0 };
    const fired = chooseTacticsAction(me, opp, specialCandidate, [], {
      rules: [{ condition: { type: "enemy_hp_below", value: 30 }, action: { type: "special" } }],
      fallback: { type: "slot1" },
    });
    check("chooseTacticsAction fires the rule's action once its condition holds (enemy HP below 30%)", fired.id === "riposte", JSON.stringify(fired));

    opp.hp = 900; // back above the threshold -- the rule should NOT fire, fallback (Slot 1) should
    const notFired = chooseTacticsAction(me, opp, specialCandidate, [], {
      rules: [{ condition: { type: "enemy_hp_below", value: 30 }, action: { type: "special" } }],
      fallback: { type: "slot1" },
    });
    check("chooseTacticsAction falls back to Slot 1 when the condition doesn't hold", notFired.id === "basic_own", JSON.stringify(notFired));
  } catch (e) {
    failed++;
    console.log(`FAIL: chooseTacticsAction engine-level check -- evaluateCondition is not implemented yet (${e.message})`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
