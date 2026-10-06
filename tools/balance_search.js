#!/usr/bin/env node
// Balance search: which small data tweaks even out the affinities? Runs the balance study's 1v1 affinity section for a
// grid of candidate tweaks (tools/bal_patch.js) under each multiplier (tools/se_patch.js), and ranks them by how far the
// worst affinity sits from 50% against the field (AI play and Slot-1 play averaged). Nothing on disk changes.
//
//   node tools/balance_search.js [scale=1]      -> tools/balance_search_results.json + a ranked table
"use strict";
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const SCALE = process.argv[2] || "1";
const ROOT = path.join(__dirname, "..");
const MULTS = [{ name: "2.0/0.5", se: 2.0, res: 0.5 }, { name: "1.5/0.75", se: 1.5, res: 0.75 }];
const KNOBS = {
  "basic.Smash.power": [140, 130, 120],
  "class.Magic.defense": [90, 100, 110],
  "basic.Nature.power": [80, 90, 100],
  "basic.Fire.power": [120, 130],
};
// Every combination of knob values.
const grid = Object.entries(KNOBS).reduce((acc, [k, vals]) => acc.flatMap((g) => vals.map((v) => ({ ...g, [k]: v }))), [{}]);

function affinity(mult, patch) {
  const r = spawnSync(process.execPath, ["-r", "./tools/se_patch.js", "-r", "./tools/bal_patch.js", "tools/balance_study.js", "affinity", SCALE], {
    cwd: ROOT, encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, SE_MULT: String(mult.se), RES_MULT: String(mult.res), BAL_PATCH: JSON.stringify(patch) },
  });
  if (r.status !== 0) throw new Error(r.stderr);
  const j = JSON.parse(r.stdout.trim().split("\n").find((l) => l.startsWith("{")));
  return { ai: j.ai.overallWinPct, basic: j.basic.overallWinPct };
}
const worst = (w) => Math.max(...Object.values(w).map((x) => Math.abs(x - 50)));
const rms = (w) => Math.sqrt(Object.values(w).reduce((a, x) => a + (x - 50) ** 2, 0) / Object.keys(w).length);

const results = [];
for (const mult of MULTS) {
  for (const patch of grid) {
    const w = affinity(mult, patch);
    results.push({ mult: mult.name, patch, ai: w.ai, basic: w.basic,
      worst: (worst(w.ai) + worst(w.basic)) / 2, rms: (rms(w.ai) + rms(w.basic)) / 2 });
  }
  process.stderr.write(`${mult.name}: ${grid.length} candidates done\n`);
}
fs.writeFileSync(path.join(__dirname, "balance_search_results.json"), JSON.stringify(results, null, 1));
for (const mult of MULTS) {
  const rows = results.filter((r) => r.mult === mult.name).sort((a, b) => a.worst - b.worst);
  const today = rows.find((r) => Object.entries(KNOBS).every(([k, v]) => r.patch[k] === v[0]));
  console.log(`\n${mult.name}: today's numbers -> worst affinity ${today.worst.toFixed(1)} points off 50% (rms ${today.rms.toFixed(1)})`);
  for (const r of rows.slice(0, 6)) {
    const short = Object.entries(r.patch).map(([k, v]) => `${k.split(".").slice(1).join(" ")} ${v}`).join(", ");
    console.log(`  worst ${r.worst.toFixed(1)}  rms ${r.rms.toFixed(1)}  | ${short}`);
  }
}
