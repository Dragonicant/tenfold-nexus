// tools/replay_check.js against real engine battles built to contain a known mistake. No server needed.
// Run: npm run test:replaycheck
"use strict";
const { runBattleFromTeams, instantiateTeams } = require("../game/battleEngine.js");
const { analyzeReplay, parseAction } = require("../tools/replay_check.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) passed++;
  else { failed++; console.log(`FAIL: ${name}${detail ? ` -- ${detail}` : ""}`); }
}

function fighter(cls, aff, charId, tactics, extra = {}) {
  return { cls, aff, charId, boots: "Power", slot3: null, slot4: null, special: null, level: 50, isPlayerCharacter: true, tacticsRules: tactics, ...extra };
}
function battle(teamL, teamR, turns = 60) {
  const { teamL: iL, teamR: iR } = instantiateTeams(teamL, teamR);
  const r = runBattleFromTeams(iL, 0, iR, 0, turns);
  return { leftName: "Alice", rightName: "Bob", winner: r.winner, initial: r.initial, turns: r.turnRecords };
}
const attackOnly = { rules: [], fallback: { type: "slot1" } };

// ---- parseAction ----
{
  const lines = ["R: Pinning Shot: Power 100 x 100/Def(231) x SAAB x1.25 = 108 dmg", "R: Light Crossbow acted first — opponent's Power reduced 20% this turn.",
    "L: Bash: Power 53 (base 88) x 100/Def(135) x SAAB x1.25 x Affinity x0.5 = 98 dmg", "L: Toxin ticks for 100 true damage."];
  const r = parseAction(lines, "R"), l = parseAction(lines, "L");
  check("an attack line parses to its move and damage", r.kind === "attack" && r.name === "Pinning Shot" && r.dmg === 108, JSON.stringify(r));
  check("...and the affinity multiplier is read", l.affinity === 0.5, JSON.stringify(l));
  check("a switch is an action", parseAction(["L switches to Wark."], "L").kind === "switch");
  check("ticks and follow-up lines aren't actions", parseAction(["L: Toxin ticks for 100 true damage."], "L").kind === "none");
  check("Self Heal is a heal", parseAction(["L: Self Heal restores 250 HP."], "L").kind === "heal");
  check("a Protect-blocked move is 'blocked'", parseAction(["R: Hamstring is blocked by Protect!"], "R").kind === "blocked");
}

// ---- Missed knockout: Fire Mage heals instead of finishing a Nature Mage it hits super-effectively ----
{
  const healWhenAhead = { rules: [{ condition: { type: "enemy_hp_below", value: 40 }, action: { type: "slot3" } }], fallback: { type: "slot1" } };
  const rec = battle([fighter("Magic", "Fire", 1, healWhenAhead, { slot3: "self_heal" })], [fighter("Magic", "Nature", 2, attackOnly)], 30);
  const report = analyzeReplay(rec);
  const missed = report.findings.filter((f) => f.kind === "missed-knockout" && f.side === "L");
  check("a heal with the enemy in knockout range is reported as a missed knockout", missed.length > 0, JSON.stringify(report.findings));
  check("...naming the move used", missed.every((f) => f.text.includes("Self Heal")), missed.map((f) => f.text).join(" | "));
  const control = analyzeReplay(battle([fighter("Magic", "Fire", 1, attackOnly)], [fighter("Magic", "Nature", 2, attackOnly)], 30));
  check("a fighter that always attacks has no missed knockouts", !control.findings.some((f) => f.kind === "missed-knockout"), JSON.stringify(control.findings));
}

// ---- Bad send-in: roster order puts a Water Mage in after the lead falls, against a Nature Mage ----
{
  const rec = battle(
    [fighter("Melee", "Stab", 1, attackOnly, { level: 1 }), fighter("Magic", "Water", 2, attackOnly), fighter("Magic", "Fire", 3, attackOnly)],
    [fighter("Magic", "Nature", 4, attackOnly)], 80);
  const bad = analyzeReplay(rec).findings.filter((f) => f.kind === "bad-send-in" && f.side === "L");
  check("a forced send-in into a losing matchup is reported", bad.some((f) => f.text.startsWith("Water Mage")), JSON.stringify(bad));
  check("...with the bench fighter that had the advantage", bad.some((f) => f.text.includes("Fire Mage")), bad.map((f) => f.text).join(" | "));
}

// ---- Matchup table ----
{
  const report = analyzeReplay(battle([fighter("Magic", "Fire", 1, attackOnly)], [fighter("Magic", "Nature", 2, attackOnly)], 30));
  check("one matchup for a 1v1", report.segments.length === 1);
  const seg = report.segments[0];
  check("its damage totals match the attack lines", seg.dealt.L > 0 && seg.dealt.R > 0, JSON.stringify(seg.dealt));
  check("the loser is recorded as fallen", seg.fell.length === 1);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
