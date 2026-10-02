// The arena's team checks (game/arenaValidation.js) against the real battle engine: no server needed.
const { validateArenaTeam, structureProblem, stallDummy } = require("../game/arenaValidation.js");
const { runFight } = require("../game/pvpLeague.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) passed++; else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}
const fighter = (cls, aff, charId, extra = {}) => ({
  cls, aff, charId, boots: "Fast", slot3: null, slot4: null, special: null, level: 20, isPlayerCharacter: true,
  tacticsRules: { rules: [], fallback: { type: "slot1" } }, ...extra,
});

// ---- the dummy really does nothing but swap ----
{
  const r = runFight([fighter("Melee", "Slash", 1)], stallDummy("Magic", "Water"), 60);
  const dummyActs = r.actionLog.filter((e) => e.b.startsWith("switch_")).length;
  check("the stall dummy switches whenever it can", dummyActs >= 3, JSON.stringify(r.actionLog.slice(0, 4)));
  check("...and never attacks (every one of its actions is a switch until the last one standing)", r.actionLog.slice(0, 5).every((e) => e.b.startsWith("switch_")));
}

// ---- a lone fighter can lose the last exchange and still prove it can kill ----
{
  let failures = 0;
  for (let i = 0; i < 200; i++) if (!validateArenaTeam([fighter("Melee", "Slash", 1)]).ok) failures++;
  check("a 1-fighter team never fails the gauntlet just by losing to the dummy's last fighter (200 runs)", failures === 0, `${failures} failures`);
}

// ---- teams that should pass ----
for (const [name, team] of [
  ["a 1-fighter attacker", [fighter("Melee", "Slash", 1)]],
  ["a 3-fighter mixed team", [fighter("Magic", "Fire", 1), fighter("Melee", "Smash", 2), fighter("Ranged", "Bow", 3)]],
  ["a full 5-fighter team", [1, 2, 3, 4, 5].map((i) => fighter(["Magic", "Melee", "Ranged"][i % 3], ["Water", "Slash", "Bow"][i % 3], i))],
]) {
  const v = validateArenaTeam(team);
  check(`${name} passes the gauntlet`, v.ok, JSON.stringify(v));
}

// ---- teams that should fail ----
{
  const stallers = [fighter("Melee", "Slash", 1, { tacticsRules: { rules: [], fallback: { type: "switch_out" } } }),
    fighter("Melee", "Smash", 2, { tacticsRules: { rules: [], fallback: { type: "switch_out" } } })];
  const v = validateArenaTeam(stallers);
  check("a team that only switches back and forth is refused: it can't kill the stall dummy", !v.ok && v.problem === "cant_kill", JSON.stringify(v));
  check("an empty team is refused", validateArenaTeam([]).problem === "empty");
  check("a 6-fighter team is refused", validateArenaTeam([1, 2, 3, 4, 5, 6].map((i) => fighter("Melee", "Slash", i))).problem === "too_big");
  check("a duplicate character is refused", structureProblem([fighter("Melee", "Slash", 1), fighter("Magic", "Fire", 1)]) === "duplicate_fighter");
  check("a malformed fighter is refused", structureProblem([{ cls: "Melee" }]) === "bad_fighter");
  const boom = validateArenaTeam([fighter("Melee", "Slash", 1)], { runner: () => { throw new Error("engine blew up"); } });
  check("a team that crashes the engine is refused, not propagated", boom.problem === "crashes" && /blew up/.test(boom.detail));
  const slow = validateArenaTeam([fighter("Melee", "Slash", 1)], { turnCap: 3 });
  check("beating the dummy too slowly counts as failing", slow.problem === "cant_kill", JSON.stringify(slow));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
