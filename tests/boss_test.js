// Drives the REAL running server through the tier bosses (see game/bosses.js): the Tier 2 boss is
// fightable (no more 501), beating it opens Tier 3, tiers above 5 still field a 5v5, and the
// Tier 10 boss completes the campaign. Requires the server already running on :3001
// (node index.js). Run: node tests/boss_test.js
const { uid, testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { run: dbRun, get: dbGet } = require("../db.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

const BASE = process.env.BASE || "http://localhost:3001";
async function account(tag, tier, level, nChars) {
  const username = testName(`boss_${tag}`);
  const s = await (await fetch(`${BASE}/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "password123" }) })).json();
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${s.token}` };
  const call = async (method, path, body) => {
    const res = await fetch(`${BASE}${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  const id = dbGet("SELECT id FROM users WHERE username = ?", [username]).id;
  const combos = [["Magic", "Fire"], ["Melee", "Smash"], ["Ranged", "Bow"], ["Magic", "Water"], ["Melee", "Slash"]];
  dbRun("UPDATE users SET coin = 100000 WHERE id = ?", [id]);
  for (let i = 0; i < nChars; i++) { if (i === 1) dbRun("UPDATE users SET tier = 2 WHERE id = ?", [id]); await call("POST", "/characters", { cls: combos[i][0], aff: combos[i][1] }); }
  dbRun("UPDATE users SET tier = ?, level = ? WHERE id = ?", [tier, level, id]);
  dbRun("UPDATE characters SET level = 300 WHERE user_id = ?", [id]);
  dbRun("UPDATE characters SET slot_position = id - (SELECT MIN(id) FROM characters c2 WHERE c2.user_id = characters.user_id) WHERE user_id = ?", [id]);
  return { call, id };
}
// Fights the campaign until a win (the fixed level-300 edge makes that near-certain), or gives up.
async function fightToWin(a) {
  for (let i = 0; i < 6; i++) {
    dbRun("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL WHERE id = ?", [a.id]);
    const r = await a.call("POST", "/campaign/attempt");
    if (r.status !== 200) return r;
    if (r.data.winner === "L") return r;
  }
  return null;
}

async function main() {
  const t2 = await account("t2", 2, 10, 2);
  const r2 = await fightToWin(t2);
  check("the Tier 2 boss is fightable, not a 501", r2 && r2.status === 200, JSON.stringify(r2 && r2.data));
  check("beating it opens Tier 3, level 1", r2 && r2.data.tier === 3 && r2.data.level === 1, JSON.stringify(r2 && { t: r2.data.tier, l: r2.data.level }));
  const clear2 = dbGet("SELECT tier, cleared_at FROM boss_clears WHERE user_id = ?", [t2.id]);
  check("the Tier 2 boss win is recorded in boss_clears for /admin", clear2 && clear2.tier === 2 && !!clear2.cleared_at, JSON.stringify(clear2));

  const t6 = await account("t6", 6, 1, 5);
  const r6 = await fightToWin(t6);
  check("a Tier 6 level fights as 5v5 (no crash from a 6th slot)", r6 && r6.status === 200, JSON.stringify(r6 && r6.data));
  const slot5 = await t6.call("POST", `/characters/${dbGet("SELECT id FROM characters WHERE user_id = ? ORDER BY id LIMIT 1", [t6.id]).id}/activate`, { slotPosition: 5 });
  check("a 6th roster slot doesn't exist even at Tier 6", slot5.status === 400, JSON.stringify(slot5.data));

  // A team smaller than the tier's max is allowed: Tier 4 with only 2 fighters fights outnumbered (2v4).
  const small = await account("small", 4, 1, 2);
  const rs = await fightToWin(small);
  check("a Tier 4 campaign runs with only 2 fighters (no roster-size refusal)", rs && rs.status === 200, JSON.stringify(rs && rs.data).slice(0, 160));

  const t10 = await account("t10", 10, 10, 5);
  const r10 = await fightToWin(t10);
  check("beating the Tier 10 boss opens Tier 11 (the campaign has no last tier)", r10 && r10.data.tier === 11 && r10.data.level === 1, JSON.stringify(r10 && { t: r10.data.tier, l: r10.data.level }));
  const firstClear10 = dbGet("SELECT cleared_at FROM boss_clears WHERE user_id = ? AND tier = 10", [t10.id]);
  dbRun("UPDATE boss_clears SET cleared_at = '2000-01-01 00:00:00' WHERE user_id = ? AND tier = 10", [t10.id]); // a sentinel a re-clear would overwrite
  dbRun("UPDATE users SET tier = 10, level = 10 WHERE id = ?", [t10.id]); // back in front of the Tier 10 boss
  await fightToWin(t10);
  const clears10 = dbGet("SELECT COUNT(*) AS n, MIN(cleared_at) AS at FROM boss_clears WHERE user_id = ?", [t10.id]);
  check("re-beating the Tier 10 boss keeps the FIRST clear time (one row, timestamp untouched)", firstClear10 && clears10.n === 1 && clears10.at === "2000-01-01 00:00:00", JSON.stringify(clears10));

  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
