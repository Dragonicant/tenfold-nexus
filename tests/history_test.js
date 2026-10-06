// Drives the REAL running dev server through the battle history's categories (index.js's
// pruneBattles / GET /battles?kind= / the Campaign screen's lastAttempt): a player who loses a
// campaign fight and then farms ladders for hours still has that fight -- listed under Campaign,
// replayable, and offered on the Campaign screen. BASE=http://localhost:3011 node tests/history_test.js
const { testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { run: dbRun, get: dbGet } = require("../db.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}
const BASE = (process.env.BASE || "http://localhost:3001").replace(/\/$/, "");

async function main() {
  const username = testName("hist");
  const s = await (await fetch(`${BASE}/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "password123" }) })).json();
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${s.token}` };
  const call = async (method, path, body) => {
    const r = await fetch(`${BASE}${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };
  const id = dbGet("SELECT id FROM users WHERE username = ?", [username]).id;
  const clearRing = () => dbRun("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL WHERE id = ?", [id]);
  await call("POST", "/characters", { cls: "Magic", aff: "Water" });
  dbRun("UPDATE users SET tier = 3, level = 4, campaign_levels_beaten = 23 WHERE id = ?", [id]);

  // A campaign fight lost: one level-1 fighter against a Tier 3 team.
  clearRing();
  const lost = await call("POST", "/campaign/attempt");
  check("the campaign fight is lost (the setup for this test)", lost.status === 200 && lost.data.winner !== "L", JSON.stringify(lost.data).slice(0, 120));

  // Then a long ladder farm -- more fights than the whole old history cap.
  const FARM = 110;
  for (let i = 0; i < FARM; i++) {
    clearRing();
    await call("POST", "/ladder/streak/start", { cls: "Ranged" });
  }
  const counts = (kind) => dbGet(`SELECT COUNT(*) n FROM battles WHERE user_id = ? AND opponent_kind ${kind}`, [id]).n;
  check("the lost campaign fight is still stored after 110 ladder fights", !!dbGet("SELECT id FROM battles WHERE id = ?", [lost.data.battleId]));
  check("ladder fights are pruned to their own 100", counts("LIKE 'ladder%'") === 100, String(counts("LIKE 'ladder%'")));

  const all = (await call("GET", "/battles")).data.battles;
  check("the unfiltered list is the newest 50 of everything (all ladder fights now)", all.length === 50 && all.every((b) => b.opponent_kind.startsWith("ladder_")));
  const campaign = await call("GET", "/battles?kind=campaign");
  check("?kind=campaign lists the campaign fight", campaign.status === 200 && campaign.data.battles.length === 1 && campaign.data.battles[0].id === lost.data.battleId, JSON.stringify(campaign.data).slice(0, 160));
  check("a filtered list still carries the lineups", Array.isArray(campaign.data.battles[0].leftTeam) && campaign.data.battles[0].leftTeam[0] === "Water");
  const ladder = await call("GET", "/battles?kind=ladder");
  check("?kind=ladder lists ladder fights only", ladder.data.battles.length === 50 && ladder.data.battles.every((b) => b.opponent_kind.startsWith("ladder_")));
  check("?kind=coin with none is an empty list", (await call("GET", "/battles?kind=coin")).data.battles.length === 0);
  check("an unknown ?kind is refused", (await call("GET", "/battles?kind=nonsense")).status === 400);

  const replay = await call("GET", `/battles/${lost.data.battleId}`);
  check("the lost campaign fight still replays", replay.status === 200 && replay.data.battle && replay.data.battle.record);

  const preview = (await call("GET", "/campaign/preview")).data;
  check("the Campaign screen offers the last attempt at this level", preview.lastAttempt && preview.lastAttempt.battleId === lost.data.battleId && preview.lastAttempt.winner === lost.data.winner, JSON.stringify(preview.lastAttempt));

  // Winning moves you on: the new level has no attempt yet.
  dbRun("UPDATE characters SET level = 200 WHERE user_id = ?", [id]);
  let won = null;
  for (let i = 0; i < 6 && !(won && won.data.winner === "L"); i++) { clearRing(); won = await call("POST", "/campaign/attempt"); }
  const after = (await call("GET", "/campaign/preview")).data;
  check("after a win, the next level shows no last attempt", won.data.winner === "L" && after.level === 5 && after.lastAttempt === null, JSON.stringify(after.lastAttempt));

  await call("POST", "/account/delete", { password: "password123" });
  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
