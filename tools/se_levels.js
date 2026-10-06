#!/usr/bin/env node
// Part of the super-effective study (tools/se_study.js; run under tools/se_patch.js for a given multiplier).
// "Do levels matter against a counter?": for every pairing where one affinity beats the other, give the countered
// fighter a level lead and find the smallest lead at which it wins half its 1v1s (AI play, random kits and boots,
// levels on -- not Fair Fight). Prints one JSON object.
"use strict";
const { runBattleFromTeams, instantiateTeams } = require("../game/battleEngine.js");
const { abilityOptions, AAffinityBeats, classOfAffinity } = require("../game/harness.js");

const FIGHTS = Number(process.argv[2] || 120);
const LEADS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 99];
const CLASS_BEATS = { Magic: "Melee", Melee: "Ranged", Ranged: "Magic" };
const pick = (a) => a[Math.floor(Math.random() * a.length)];

function fighter(aff, level) {
  const cls = classOfAffinity(aff), o = abilityOptions({ cls, aff });
  return { cls, aff, level, boots: pick(["Fast", "Power", "Tank"]),
    slot3: pick(o.slot3choices).id, slot4: pick(o.slot4choices).id, special: pick(o.specialChoices).id };
}
// Win rate of `under` (the countered affinity) at a level lead over `over`.
function winRate(under, over, lead) {
  let s = 0;
  for (let i = 0; i < FIGHTS; i++) {
    const base = 1 + Math.floor(Math.random() * (100 - lead));
    const swap = i % 2 === 1;
    const A = [fighter(under, base + lead)], B = [fighter(over, base)];
    const { teamL, teamR } = instantiateTeams(swap ? B : A, swap ? A : B);
    const w = runBattleFromTeams(teamL, 0, teamR, 0, 200).winner;
    const won = w === "draw" ? 0.5 : (w === "L") !== swap ? 1 : 0;
    s += won;
  }
  return s / FIGHTS;
}

const pairs = [];
for (const [over, beaten] of Object.entries(AAffinityBeats)) for (const under of beaten) pairs.push({ over, under });
const rows = pairs.map(({ over, under }) => {
  const classToo = CLASS_BEATS[classOfAffinity(over)] === classOfAffinity(under);
  const curve = LEADS.map((lead) => winRate(under, over, lead));
  const i = curve.findIndex((w) => w >= 0.5);
  return { over, under, classToo, leadFor50: i === -1 ? null : LEADS[i], atEqual: Math.round(curve[0] * 100), at40: Math.round(curve[4] * 100) };
});
// Median lead needed, counting "never, even at 99" as worse than any number (reported as ">99").
const med = (xs) => { const s = xs.map((x) => (x == null ? Infinity : x)).sort((a, b) => a - b); const m = s[Math.floor(s.length / 2)]; return m === Infinity ? ">99" : m; };
const group = (g) => ({
  pairs: g.length,
  medianLeadFor50: med(g.map((r) => r.leadFor50)),
  neverAt99: g.filter((r) => r.leadFor50 == null).length,
  avgWinPctAtEqualLevel: Math.round(g.reduce((a, r) => a + r.atEqual, 0) / g.length),
  avgWinPctAt40Lead: Math.round(g.reduce((a, r) => a + r.at40, 0) / g.length),
});
console.log(JSON.stringify({
  section: "levels", fightsPerPoint: FIGHTS,
  affinityOnly: group(rows.filter((r) => !r.classToo)),
  affinityAndClass: group(rows.filter((r) => r.classToo)),
  rows,
}));
