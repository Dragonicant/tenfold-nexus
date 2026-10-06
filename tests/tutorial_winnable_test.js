// The Tier 1 tutorial stays winnable. Every starter's hand-authored track (game/earlyGameTrack.js) is fought here the way
// the server fights it -- basics only, no boots, both sides at the level's number, the player picking whichever owned
// fighter does best -- and each fight must be winnable often enough for retries to get through it. A data or engine
// change that makes one impossible (it happened: a balance candidate left the Slash starter stuck at level 5) fails
// here in seconds, without a server. The server-side flow is covered by tests/early_game_track_test.js.
// Run: npm run test:tutorial (also part of npm test).
"use strict";
const { runBattleFromTeams, instantiateTeams } = require("../game/battleEngine.js");
const { classOfAffinity } = require("../game/harness.js");
const { TRACK, bossOpponentFor } = require("../game/earlyGameTrack.js");

const FIGHTS = 200;
const MIN_WIN = 0.1; // the deliberately risky capstones sit around 20-60%; below 10% retries stop being a plan

const fighter = (aff, level, player) => ({
  cls: classOfAffinity(aff), aff, level, boots: null, basicsOnly: true,
  ...(player ? { isPlayerCharacter: true, tacticsRules: { rules: [], fallback: { type: "slot1" } } } : {}),
});
function winRate(mine, opp, level) {
  let w = 0;
  for (let i = 0; i < FIGHTS; i++) {
    const { teamL, teamR } = instantiateTeams([fighter(mine, level, true)], [fighter(opp, level, false)]);
    if (runBattleFromTeams(teamL, 0, teamR, 0, 200).winner === "L") w++;
  }
  return w / FIGHTS;
}

let passed = 0, failed = 0;
const check = (name, ok, detail) => { if (ok) passed++; else { failed++; console.log(`FAIL: ${name}${detail ? ` -- ${detail}` : ""}`); } };

for (const [starter, entries] of Object.entries(TRACK)) {
  const owned = [starter];
  entries.forEach((entry, i) => {
    if (entry.teammateGrant) owned.push(entry.teammateGrant);
    const level = i + 1;
    const rates = owned.map((m) => [m, winRate(m, entry.opponent, level)]);
    const [best, rate] = rates.reduce((a, b) => (b[1] > a[1] ? b : a));
    check(`${starter} L${level} vs ${entry.opponent} is winnable`, rate >= MIN_WIN, `best owned fighter ${best} wins ${Math.round(rate * 100)}% (${rates.map(([m, r]) => `${m} ${Math.round(r * 100)}%`).join(", ")})`);
  });
  const boss = bossOpponentFor(starter);
  const rates = owned.map((m) => [m, winRate(m, boss, 10)]);
  const [best, rate] = rates.reduce((a, b) => (b[1] > a[1] ? b : a));
  check(`${starter} Tier 1 boss (${boss}) is winnable`, rate >= MIN_WIN, `best owned fighter ${best} wins ${Math.round(rate * 100)}%`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
