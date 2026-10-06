#!/usr/bin/env node
// Economy and pacing model: what a player earns and spends over time, from the game's REAL reward and cost numbers
// (read from the code, so retuning them updates this), plus observed win rates from a prod health report. Used to size a
// recurring coin sink and the post-100 growth costs for the endgame (ENDGAME_DESIGN.md). It's arithmetic, not a battle
// simulation: one fight per tick while a repeat runs, the offline limit caps catch-up, ladders win at an observed rate.
//
//   node tools/economy_model.js
"use strict";
const { streakReward, TICK_INTERVAL_MS, MAX_CATCHUP_MS } = require("../game/ladderStreaks.js");
const { coinPayout, tokenCost } = require("../game/coinLadders.js");
const { levelUpCost, NEW_FIGHTER_COST, MAX_CHARACTER_LEVEL, LAST_CURVE_TIER } = require("../game/tiers.js");
const T = require("../game/tactics.js");

// ---- Activity: fights per day ----
const PER_DAY = (24 * 3600_000) / TICK_INTERVAL_MS; // one fight a tick while a repeat runs
const PROFILES = {
  "daily (checks in every day)": PER_DAY,
  "every other day": Math.min(MAX_CATCHUP_MS / TICK_INTERVAL_MS, 2 * PER_DAY) / 2, // the 26h offline limit caps the gap
  "twice a week": Math.min(MAX_CATCHUP_MS / TICK_INTERVAL_MS, 3.5 * PER_DAY) / 3.5,
};
// Observed (prod, 2026-09-29..10-05): farmed class ladders win 85-100%; the coin ladder players used most, ~84%.
const LADDER_WIN = 0.93, COIN_WIN = 0.84;

// ---- One-off costs ----
const tacticsTotal = T.CONDITIONS.reduce((a, c) => a + c.cost, 0) + T.ACTIONS.reduce((a, c) => a + c.cost, 0)
  + T.ADDITIONAL_RULE_SLOTS.reduce((a, s) => a + s.cost, 0) + T.FALLBACK_UNLOCK_COST;
const levelTo = (cls, to) => { let s = 0; for (let l = 1; l < to; l++) s += levelUpCost(cls, l); return s; };
const campaignCoin = Array.from({ length: LAST_CURVE_TIER }, (_, i) => 10 * (i + 1) * 10).reduce((a, b) => a + b, 0); // 10 wins x tier*10 coin

const out = [];
const say = (s = "") => out.push(s);
const n = (x) => Math.round(x).toLocaleString("en-US");

say("ONE-OFF COSTS (from the code)");
say(`  Every Tactics unlock: ${n(tacticsTotal)} coin.  A fighter after the starter: ${n(NEW_FIGHTER_COST)} coin.  The whole campaign pays ${n(campaignCoin)} coin, once.`);
say(`  Levelling one fighter 1 -> ${MAX_CHARACTER_LEVEL}: ${n(levelTo("Magic", MAX_CHARACTER_LEVEL))} tokens of its class (a Wark: ${n(levelTo("Wark", MAX_CHARACTER_LEVEL))} of EACH type).`);
say(`  A full team of 5 to level ${MAX_CHARACTER_LEVEL}: ${n(5 * levelTo("Magic", MAX_CHARACTER_LEVEL))} tokens, split by class.`);
say();
say(`INCOME PER DAY (one fight a minute while repeating; ladders win ${LADDER_WIN * 100}%, coin ladders ${COIN_WIN * 100}%)`);
say("  profile                        fights/day | tokens/day farming one class ladder at T3 / T5 / T10 | coin/day on a coin ladder at T5 / T10 (tokens burned)");
for (const [name, fights] of Object.entries(PROFILES)) {
  const tok = (t) => n(fights * streakReward(t, 1) * LADDER_WIN);
  const coin = (t) => `${n(fights * coinPayout("Breaker", t) * COIN_WIN)} (${n(fights * tokenCost(t))})`;
  say(`  ${name.padEnd(30)} ${n(fights).padStart(6)}     | ${tok(3).padStart(7)} / ${tok(5).padStart(7)} / ${tok(10).padStart(7)}                     | ${coin(5)} / ${coin(10)}`);
}
say();
const daily = PROFILES["daily (checks in every day)"];
const t10tokens = daily * streakReward(10, 1) * LADDER_WIN;
say("WHAT THAT MEANS FOR A DAILY PLAYER AT TIER 10");
say(`  A whole team's levelling (${n(5 * levelTo("Magic", MAX_CHARACTER_LEVEL))} tokens) is ~${(5 * levelTo("Magic", MAX_CHARACTER_LEVEL) / t10tokens).toFixed(1)} days of farming -- tokens stop being the limit long before level 100 (fighter levels are capped by campaign progress instead).`);
say(`  After that, nothing recurring costs tokens: ~${n(t10tokens)} a day pile up per class farmed (prod: Melee tokens 17k -> 96k in 6 days while level-ups fell to 0).`);
say(`  Coin: the coin ladder turns ~${(coinPayout("Breaker", 10) * COIN_WIN / tokenCost(10)).toFixed(1)} coin per token, so a player who wanted coin could make ~${n(daily * coinPayout("Breaker", 10) * COIN_WIN)} a day -- every one-off coin cost in the game (${n(tacticsTotal + 4 * NEW_FIGHTER_COST)}) is about ${((tacticsTotal + 4 * NEW_FIGHTER_COST) / (daily * coinPayout("Breaker", 10) * COIN_WIN) * 24).toFixed(1)} hours of it.`);
say();

// ---- Post-100 growth: candidate cost curves ----
// A fighter's post-100 rank r (1, 2, 3, ...) costs base * growth^(r-1) tokens (and a coin cost alongside, the same
// shape at COIN_PER_TOKEN). Shown: how long a daily player farming at T10 waits for each rank of ONE fighter if they
// spend half their surplus on it (the rest elsewhere), and for a team of five.
const SPEND_SHARE = 0.5;
const budget = t10tokens * SPEND_SHARE;
const CURVES = [
  { name: "flat 5,000", base: 5000, growth: 1.0 },
  { name: "5,000 x1.15/rank", base: 5000, growth: 1.15 },
  { name: "5,000 x1.3/rank", base: 5000, growth: 1.3 },
  { name: "10,000 x1.2/rank", base: 10000, growth: 1.2 },
  { name: "20,000 x1.25/rank", base: 20000, growth: 1.25 },
];
const daysToRank = (c, r, fighters) => { let s = 0; for (let k = 1; k <= r; k++) s += c.base * Math.pow(c.growth, k - 1); return (s * fighters) / budget; };
say(`POST-100 GROWTH: days to reach a rank, daily player at T10 spending half its token surplus (~${n(budget)}/day)`);
say("  curve                    | one fighter: rank 1 / 5 / 10 / 20      | team of 5: rank 5 / 10 / 20");
for (const c of CURVES) {
  const d = (r, f) => { const x = daysToRank(c, r, f); return x < 1 ? `${(x * 24).toFixed(0)}h` : `${x.toFixed(x < 10 ? 1 : 0)}d`; };
  say(`  ${c.name.padEnd(24)} | ${[1, 5, 10, 20].map((r) => d(r, 1).padStart(6)).join(" /")}       | ${[5, 10, 20].map((r) => d(r, 5).padStart(6)).join(" /")}`);
}
say();
say("Notes: a growing curve is what makes it a RECURRING sink -- each rank costs more than the last, so the surplus never stops having a use.");
say("A third resource (Essence from releasing fighters, per ENDGAME_DESIGN.md) would pace this by breeding/collection activity instead of farming time.");
// ---- Level-up curves ----
// What it takes to level a TEAM through each 10-level bracket, in days of farming at the income of the tier where that
// bracket unlocks (fighter levels are capped by campaign progress: levels 1-10 at Tier 1, 11-20 at Tier 2, ...). Each
// formula family is scaled so that taking a team of five through levels 91-100 costs CALIBRATE_DAYS days of a daily
// player's Tier 10 income -- the shape decides how the early brackets compare.
const TEAM = 5, CALIBRATE_DAYS = Number(process.env.CALIBRATE_DAYS || 14);
// A daily player's tokens per day at a tier, all classes together: one ladder fight a minute, tier tokens per win.
const incomeAt = (tier) => daily * streakReward(tier, 1) * LADDER_WIN;
const FAMILIES = {
  "linear L (today's shape)": (L) => L,
  "quadratic L^2": (L) => L * L,
  "cubic L^3": (L) => L * L * L,
  "exponential 1.05^L": (L) => Math.pow(1.05, L),
  "exponential 1.07^L": (L) => Math.pow(1.07, L),
  "exponential 1.1^L": (L) => Math.pow(1.1, L),
};
const bracketCost = (f, lo, hi) => { let s = 0; for (let L = lo; L < hi; L++) s += f(L); return s; };
say();
say(`LEVEL CURVES: days for a daily player to level a team of ${TEAM} through each bracket, at that bracket's tier income`);
say(`(each curve SCALED so levels 91-100 take ${CALIBRATE_DAYS} days at Tier 10 -- shapes on a common scale, not today's real costs; set CALIBRATE_DAYS to change)`);
{ const real = Array.from({ length: 10 }, (_, b) => (TEAM * bracketCost((L) => levelUpCost("Magic", L), b * 10 + 1, b * 10 + 11)) / incomeAt(b + 1)); say(`  TODAY'S REAL COSTS (levelUpCost as in the code): ${real.map((d) => d.toFixed(2)).join(" ")} days per bracket, ${real.reduce((a, b) => a + b, 0).toFixed(1)} days in total`); }
say("  curve                      |  1-10 11-20 21-30 31-40 41-50 51-60 61-70 71-80 81-90 91-100 | total days | one level 50->51 / 99->100 (tokens)");
for (const [name, f] of Object.entries(FAMILIES)) {
  const scale = (CALIBRATE_DAYS * incomeAt(10)) / (TEAM * bracketCost(f, 91, 100));
  const days = Array.from({ length: 10 }, (_, b) => (TEAM * scale * bracketCost(f, b * 10 + 1, b * 10 + 11)) / incomeAt(b + 1));
  const fmt = (d) => (d < 0.1 ? "<0.1" : d < 10 ? d.toFixed(1) : d.toFixed(0)).padStart(5);
  say(`  ${name.padEnd(26)} | ${days.map(fmt).join(" ")} | ${n(days.reduce((a, b) => a + b, 0)).padStart(6)}     | ${n(scale * f(50))} / ${n(scale * f(99))}`);
}
console.log(out.join("\n"));
