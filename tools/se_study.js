#!/usr/bin/env node
// The super-effective study: how would softer type-advantage multipliers change the game? For each candidate
// (dealt-when-favoured / taken-when-resisted), runs the balance study's sections and the levels-vs-counters
// measurement on the REAL engine with the multiplier patched in memory (tools/se_patch.js -- nothing on disk changes),
// and writes everything to tools/se_study_results.json plus a summary table to stdout. tools/se_report.md is written
// from these by hand.
//
//   node tools/se_study.js [scale=1]
"use strict";
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const SCALE = process.argv[2] || "1";
const CONFIGS = [
  { name: "2.0 / 0.5 (today)", se: 2.0, res: 0.5 },
  { name: "1.75 / 0.57", se: 1.75, res: 0.57 },
  { name: "1.5 / 0.67", se: 1.5, res: 0.67 },
  { name: "1.5 / 0.75", se: 1.5, res: 0.75 },
  { name: "1.25 / 0.8", se: 1.25, res: 0.8 },
];
const ROOT = path.join(__dirname, "..");
function runUnder(cfg, args) {
  const r = spawnSync(process.execPath, ["-r", "./tools/se_patch.js", "-r", "./tools/bal_patch.js", ...args], {
    cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, SE_MULT: String(cfg.se), RES_MULT: String(cfg.res) },
  });
  if (r.status !== 0) throw new Error(`${args.join(" ")} failed under ${cfg.name}: ${r.stderr}`);
  return r.stdout.trim().split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
}

const results = [];
for (const cfg of CONFIGS) {
  const t = Date.now();
  const out = { config: cfg };
  for (const section of ["affinity", "counter", "counterviability", "determinism", "length"]) {
    out[section] = runUnder(cfg, ["tools/balance_study.js", section, SCALE])[0];
  }
  out.levels = runUnder(cfg, ["tools/se_levels.js", String(Math.round(120 * Number(SCALE)))])[0];
  out.seconds = Math.round((Date.now() - t) / 1000);
  results.push(out);
  console.error(`${cfg.name}: ${out.seconds}s`);
}
// With BAL_PATCH set (tools/bal_patch.js), results go to a separate file so the plain study isn't overwritten.
fs.writeFileSync(path.join(__dirname, process.env.BAL_PATCH ? "se_study_results_balanced.json" : "se_study_results.json"), JSON.stringify(results, null, 1));

// Summary: a handful of headline numbers per config.
const lopsided = (m) => { const v = []; for (const a of Object.keys(m)) for (const b of Object.keys(m[a])) if (a < b) v.push(m[a][b]); return Math.round(100 * v.filter((x) => x >= 95 || x <= 5).length / v.length); };
const spread = (w) => { const v = Object.values(w); return `${Math.min(...v).toFixed(0)}-${Math.max(...v).toFixed(0)}`; };
const rows = results.map((r) => ({
  config: r.config.name,
  "1v1 pairings decided 95%+ (ai/basic)": `${lopsided(r.affinity.ai.matrix)}% / ${lopsided(r.affinity.basic.matrix)}%`,
  "affinity win% range (ai)": spread(r.affinity.ai.overallWinPct),
  "levels to beat a counter (aff / aff+class)": `${r.levels.affinityOnly.medianLeadFor50} / ${r.levels.affinityAndClass.medianLeadFor50}`,
  "countered win% at +40 levels": `${r.levels.affinityOnly.avgWinPctAt40Lead}% / ${r.levels.affinityAndClass.avgWinPctAt40Lead}%`,
  "hard counters, % of pool (ai)": r.counterviability.ai.hardCountersShareOfPoolPct,
  "best blind team win% (ai)": r.counter.ai.bestBlindTeamWinPct,
  "median turns / draws (ai)": `${r.length["ai/random"].medianTurns} / ${r.length["ai/random"].drawAt200Pct}%`,
  "5v5 same result 10/10 (ai)": `${r.determinism["ai/5v5"].sameResultAll10Pct}%`,
}));
console.table(rows);
