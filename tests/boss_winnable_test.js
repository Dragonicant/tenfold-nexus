// Every Tier 2-10 campaign boss stays beatable. Bosses are fixed teams (game/bosses.js) and fights against them are close to
// deterministic, so whether a boss can be beaten comes down to roster choice: this fields 40 seeded random rosters at the
// boss's level (level-gated kits, Slot 1 every turn -- an unconfigured player, the weakest case) and requires a few of
// them to win. Today 8-18 of 40 win each boss. A data or engine change that leaves a boss beaten by (almost) no roster
// fails here in about a second, the way tests/tutorial_winnable_test.js guards the Tier 1 track.
// Run: npm run test:bosses (also part of npm test).
"use strict";
const { runBattleFromTeams, instantiateTeams } = require("../game/battleEngine.js");
const { abilityOptions } = require("../game/harness.js");
const { bossTeamFor } = require("../game/bosses.js");
const { mulberry32 } = require("../game/rosterGenerator.js");
const { KIT_UNLOCK_LEVELS } = require("../game/tiers.js");

const ROSTERS = 40;
const FIGHTS = 3; // per roster; a roster "wins" a boss when it takes at least half its fights
const MIN_WINNING_ROSTERS = 3;
const ALL = Object.entries({ Magic: ["Water", "Fire", "Nature"], Melee: ["Slash", "Stab", "Smash"], Ranged: ["Bow", "LightCrossbow", "HeavyCrossbow"], Wark: ["Wark"] })
  .flatMap(([cls, affs]) => affs.map((aff) => ({ cls, aff })));

let passed = 0, failed = 0;
const check = (name, ok, detail) => { if (ok) passed++; else { failed++; console.log(`FAIL: ${name}${detail ? ` -- ${detail}` : ""}`); } };

for (let tier = 2; tier <= 10; tier++) {
  const boss = bossTeamFor(tier);
  const level = Math.max(...boss.map((f) => f.level));
  const rng = mulberry32(tier * 7717);
  const pick = (a) => a[Math.floor(rng() * a.length)];
  let winners = 0;
  for (let r = 0; r < ROSTERS; r++) {
    const mine = boss.map((_, i) => {
      const { cls, aff } = pick(ALL);
      const o = abilityOptions({ cls, aff });
      const gate = (unlock, list) => (level >= unlock && list.length ? pick(list).id : null);
      return {
        charId: 9000 + i, cls, aff, level, boots: pick(["Fast", "Power", "Tank"]),
        slot3: gate(KIT_UNLOCK_LEVELS.slot3, o.slot3choices), slot4: gate(KIT_UNLOCK_LEVELS.slot4, o.slot4choices), special: gate(KIT_UNLOCK_LEVELS.special, o.specialChoices),
        isPlayerCharacter: true, tacticsRules: { rules: [], fallback: { type: "slot1" } },
      };
    });
    let wins = 0;
    for (let f = 0; f < FIGHTS; f++) {
      const { teamL, teamR } = instantiateTeams(mine, boss);
      if (runBattleFromTeams(teamL, 0, teamR, 0, 200).winner === "L") wins++;
    }
    if (wins / FIGHTS >= 0.5) winners++;
  }
  check(`the Tier ${tier} boss is beatable by some rosters at its level`, winners >= MIN_WINNING_ROSTERS, `${winners} of ${ROSTERS} rosters win`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
