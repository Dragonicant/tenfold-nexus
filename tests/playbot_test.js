// Regression test for tools/playbot.js (the headless player): a few starters must each clear the Tier 1 boss using ONLY the
// starter and the teammates the game grants, and one must clear the Tier 2 boss too. The bot plays a REAL local dev
// server over HTTP (see tools/playbot.js), so one must be running -- :3001 by default, or PLAYBOT_BASE. Slow-ish
// (a few minutes). Run: node tests/playbot_test.js
const { run } = require("../tools/playbot.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

async function main() {
  // One starter per shape: a Magic starter (needs its Ranged partner to farm), a Melee one, a Ranged one, and Wark.
  for (const starter of ["Fire", "Slash", "Bow", "Wark"]) {
    const s = await run({ starter, maxTicks: 500, stopTier: 2, log: () => {} });
    check(`${starter} clears the Tier 1 boss (only its starter + granted teammates)`, s.tier >= 2, `${s.result} at ${s.position} after ${s.ticks} ticks`);
  }
  const t2 = await run({ starter: "Smash", maxTicks: 1500, stopTier: 3, log: () => {} });
  check("Smash clears the Tier 2 boss (lineup search over the whole roster)", t2.tier >= 3, `${t2.result} at ${t2.position} after ${t2.ticks} ticks`);
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
