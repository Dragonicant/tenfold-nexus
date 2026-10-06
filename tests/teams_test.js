// Drives the REAL running server's team slots (see game/teams.js): a new team is empty with blank
// tactics, the same character can sit in several teams with different tactics in each, and
// switching restores each team exactly. Requires the server already running on :3001
// (node index.js). Run: node tests/teams_test.js
const { uid, testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { run: dbRun } = require("../db.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

const BASE = process.env.BASE || "http://localhost:3001";
async function main() {
  const username = testName("teams");
  const signup = await (await fetch(`${BASE}/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "password123" }) })).json();
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${signup.token}` };
  const call = async (method, path, body) => {
    const res = await fetch(`${BASE}${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  const a = (await call("POST", "/characters", { cls: "Magic", aff: "Fire" })).data.character;
  const userId = (await call("GET", "/me")).data.user.id;
  dbRun("UPDATE users SET tier = 2, coin = 5000 WHERE id = ?", [userId]); // recruiting needs Tier 2 + 1000 coin
  const b = (await call("POST", "/characters", { cls: "Melee", aff: "Smash" })).data.character;
  dbRun("UPDATE users SET tier = 2, tactics_unlocks_json = ? WHERE id = ?", [JSON.stringify({ conditions: ["self_hp_below"], actions: ["switch"], ruleSlots: 1, fallbackConfigurable: false }), userId]);
  dbRun("UPDATE characters SET level = 11 WHERE user_id = ?", [userId]);
  await call("POST", `/characters/${b.id}/activate`, { slotPosition: 1 });
  const rule = (target) => ({ rules: [{ condition: { type: "self_hp_below", value: 50 }, action: { type: "switch", targetCharacterId: target } }], fallback: { type: "slot1" } });
  const chars = async () => (await call("GET", "/characters")).data.characters;

  let t = (await call("GET", "/teams")).data.teams;
  check("first team is created lazily, active, holding the roster", t.length === 1 && t[0].active && t[0].size === 2, JSON.stringify(t));
  check("a switch rule targeting a teammate saves", (await call("PUT", `/characters/${a.id}/tactics`, rule(b.id))).status === 200);

  t = (await call("POST", "/teams")).data.teams;
  const team2 = t.find((x) => !x.active);
  check("a new team is inactive and empty", t.length === 2 && team2.size === 0 && team2.name === "Team 2", JSON.stringify(t));

  await call("POST", `/teams/${team2.id}/activate`);
  let cs = await chars();
  check("an empty team benches everyone with blank tactics", cs.every((c) => c.slot_position === null && !c.tactics_json));

  await call("POST", `/characters/${a.id}/activate`, { slotPosition: 0 });
  await call("PUT", `/characters/${a.id}/tactics`, { rules: [], fallback: { type: "slot1" } });
  const team1 = (await call("GET", "/teams")).data.teams.find((x) => x.name === "Team 1");
  await call("POST", `/teams/${team1.id}/activate`);
  cs = await chars();
  const a1 = cs.find((c) => c.id === a.id);
  check("switching back restores Team 1's roster and its own tactics", a1.slot_position === 0 && cs.find((c) => c.id === b.id).slot_position === 1 && JSON.parse(a1.tactics_json).rules[0].action.targetCharacterId === b.id, a1.tactics_json);
  await call("POST", `/teams/${team2.id}/activate`);
  cs = await chars();
  check("Team 2 kept its own (different) tactics and roster", JSON.parse(cs.find((c) => c.id === a.id).tactics_json).rules.length === 0 && cs.find((c) => c.id === b.id).slot_position === null);

  check("a team can be renamed", (await call("PUT", `/teams/${team2.id}/name`, { name: " Tank Squad " })).data.teams.find((x) => x.id === team2.id).name === "Tank Squad");
  check("the active team can't be deleted", (await call("DELETE", `/teams/${team2.id}`)).status === 400);
  await call("POST", `/teams/${team1.id}/activate`);
  check("an inactive team can be deleted", (await call("DELETE", `/teams/${team2.id}`)).data.teams.length === 1);
  // Moving a fighter into an occupied slot swaps the two in one request: the team is never short.
  await call("POST", `/characters/${a.id}/activate`, { slotPosition: 0 });
  await call("POST", `/characters/${b.id}/activate`, { slotPosition: 1 });
  let swap = await call("POST", `/characters/${b.id}/activate`, { slotPosition: 0 });
  cs = await chars();
  check("moving onto a teammate's slot swaps their places", swap.status === 200 && cs.find((c) => c.id === b.id).slot_position === 0 && cs.find((c) => c.id === a.id).slot_position === 1, JSON.stringify(cs.map((c) => [c.id, c.slot_position])));
  await call("POST", `/characters/${a.id}/activate`, { slotPosition: null });
  swap = await call("POST", `/characters/${a.id}/activate`, { slotPosition: 0 });
  cs = await chars();
  check("a benched fighter taking a slot sends its occupant to the bench", swap.status === 200 && cs.find((c) => c.id === a.id).slot_position === 0 && cs.find((c) => c.id === b.id).slot_position === null);
  await Promise.all([0, 0, 0, 0].map((_, i) => call("POST", `/characters/${i % 2 ? a.id : b.id}/activate`, { slotPosition: 0 })));
  cs = await chars();
  check("simultaneous swaps never leave two fighters in one slot", cs.filter((c) => c.slot_position === 0).length === 1, JSON.stringify(cs.map((c) => [c.id, c.slot_position])));
  await call("POST", `/characters/${a.id}/activate`, { slotPosition: 0 });
  await call("POST", `/characters/${b.id}/activate`, { slotPosition: 1 });

  check("an unknown team is a 404", (await call("POST", "/teams/999999/activate")).status === 404);

  // ---- The roster bar edits the WORKING lineup only; a saved team changes only when it's saved ----
  const teamsNow = async () => (await call("GET", "/teams")).data.teams;
  let t1 = (await teamsNow()).find((x) => x.active);
  await call("POST", `/teams/${t1.id}/save-lineup`); // start from a saved, matching state
  check("right after saving, the team isn't marked modified", (await teamsNow()).find((x) => x.id === t1.id).modified === false);
  await call("POST", `/characters/${b.id}/activate`, { slotPosition: null }); // bench b with the roster bar
  t1 = (await teamsNow()).find((x) => x.id === t1.id);
  check("benching a fighter marks the active team modified, but its size is still the saved one", t1.modified === true && t1.size === 2, JSON.stringify(t1));
  check("/me tells the roster bar which team the lineup came from and that it has drifted", (await call("GET", "/me")).data.activeTeam.modified === true);
  const t2b = (await call("POST", "/teams")).data.teams.find((x) => !x.active);
  await call("POST", `/teams/${t2b.id}/activate`);
  await call("POST", `/teams/${t1.id}/activate`);
  cs = await chars();
  check("switching away and back restores the SAVED team: the roster bar's change never reached it", cs.find((c) => c.id === b.id).slot_position === 1 && (await teamsNow()).find((x) => x.id === t1.id).modified === false);
  await call("POST", `/characters/${b.id}/activate`, { slotPosition: null });
  await call("POST", `/teams/${t1.id}/revert`);
  cs = await chars();
  check("Revert reloads the saved lineup", cs.find((c) => c.id === b.id).slot_position === 1);
  await call("POST", `/characters/${b.id}/activate`, { slotPosition: null });
  await call("POST", `/teams/${t1.id}/save-lineup`);
  await call("POST", `/teams/${t2b.id}/activate`);
  await call("POST", `/teams/${t1.id}/activate`);
  cs = await chars();
  check("Save lineup is what changes a saved team", cs.find((c) => c.id === b.id).slot_position === null && (await teamsNow()).find((x) => x.id === t1.id).size === 1);
  check("only the active team's lineup can be saved or reverted", (await call("POST", `/teams/${t2b.id}/save-lineup`)).status === 400 && (await call("POST", `/teams/${t2b.id}/revert`)).status === 400);
  await call("POST", `/characters/${b.id}/activate`, { slotPosition: 1 });
  await call("POST", `/teams/${t1.id}/save-lineup`);

  // ---- A team saves each fighter's loadout (boots and moves) too ----
  const loadoutOf = async (id) => { const c = (await chars()).find((x) => x.id === id); return `${c.boots}/${c.slot3}/${c.slot4}/${c.special}`; };
  const before = await loadoutOf(a.id);
  await call("POST", `/teams/${t1.id}/save-lineup`);
  await call("POST", `/characters/${a.id}/loadout`, { boots: before.startsWith("Tank") ? "Fast" : "Tank" });
  const changed = await loadoutOf(a.id);
  check("a loadout change is a working-lineup change (the team is marked modified, not rewritten)", changed !== before && (await teamsNow()).find((x) => x.id === t1.id).modified === true);
  await call("POST", `/teams/${t2b.id}/activate`);
  await call("POST", `/teams/${t1.id}/activate`);
  check("...and is dropped when you switch away without saving", (await loadoutOf(a.id)) === before);
  await call("POST", `/characters/${a.id}/loadout`, { boots: before.startsWith("Tank") ? "Fast" : "Tank" });
  await call("POST", `/teams/${t1.id}/save-lineup`);
  await call("POST", `/teams/${t2b.id}/activate`);
  check("a team that doesn't have the fighter's loadout saved leaves the live one alone", (await loadoutOf(a.id)) === changed);
  await call("POST", `/teams/${t1.id}/activate`);
  check("a saved team restores its own loadouts when activated", (await loadoutOf(a.id)) === changed);

  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
