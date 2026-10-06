#!/usr/bin/env node
// Wishlist value study: how much would each TACTICS_WISHLIST.md feature actually be worth? Battles run on the REAL
// engine (scenario.js resolveTeamTurn, current battle rules, Fair Fight, level 50, random legal kits like
// tools/balance_study.js), but each side's decisions come from a policy function here instead of game/tactics.js, so
// conditions that don't exist yet can be prototyped without touching game code.
//
// BASELINE is a sensible rule list a player can write TODAY. Each variant is the baseline plus ONE wishlist feature, and
// plays the baseline on the same random team pairs with seats swapped -- its win rate above 50% is that feature's value.
//
// Usage: node tools/wishlist_study.js [pairs=400] [section]    sections: edge, counter, all (default all)
"use strict";
const { instantiateTeams, computeFighterMoves, computeFighterSpecial, resolveSubmittedActionId } = require("../game/battleEngine.js");
const { resolveTeamTurn } = require("../game/scenario.js");
const { abilityOptions, resolveAttack, AAffinityBeats, classOfAffinity } = require("../game/harness.js");

const PAIRS = Number(process.argv[2] || 400);
const SECTION = process.argv[3] || "all";
const AFFS = { Magic: ["Water", "Fire", "Nature"], Melee: ["Slash", "Stab", "Smash"], Ranged: ["Bow", "LightCrossbow", "HeavyCrossbow"], Wark: ["Wark"] };
const ALL = Object.entries(AFFS).flatMap(([cls, affs]) => affs.map((aff) => ({ cls, aff })));
const CLASS_BEATS = { Magic: "Melee", Melee: "Ranged", Ranged: "Magic" };
const BUFFS = ["invincibleActive", "fierceActive", "berserkActive", "toughenActive", "insanityActive", "hasteActive"];
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const pct = (x) => Math.round(x * 1000) / 10;

function randomFighter() {
  const { cls, aff } = pick(ALL);
  const o = abilityOptions({ cls, aff });
  return {
    cls, aff, level: 50, fairFight: true, boots: pick(["Fast", "Power", "Tank"]),
    slot3: o.slot3choices.length ? pick(o.slot3choices).id : null,
    slot4: o.slot4choices.length ? pick(o.slot4choices).id : null,
    special: o.specialChoices.length ? pick(o.specialChoices).id : null,
  };
}
const randomTeam = (size = 5) => Array.from({ length: size }, randomFighter);

// ---- Shared helpers ----------------------------------------------------------------------------------------------
const affBeats = (a, b) => (AAffinityBeats[a] || []).includes(b);
const clsBeats = (a, b) => CLASS_BEATS[a] === b;
// How good is fighter f against enemy e? (+ = f is favoured)
const matchup = (f, e) => (affBeats(f.aff, e.aff) ? 2 : 0) + (clsBeats(f.cls, e.cls) ? 1 : 0) - (affBeats(e.aff, f.aff) ? 2 : 0) - (clsBeats(e.cls, f.cls) ? 1 : 0);
function usable(f) {
  const list = [...computeFighterMoves(f), computeFighterSpecial(f)].filter(Boolean);
  return (id) => list.find((m) => m.id === id && (m.manaCost || 0) <= f.mana && !(m.hpCost && m.hpCost >= f.hp));
}
const basicDamage = (me, foe) => {
  const a = resolveSubmittedActionId("basic_own", me);
  const hit = (first) => resolveAttack({ ...me }, { ...foe, protectedThisTurn: false }, { ...a }, !first, 0, first).damage;
  return Math.min(hit(true), hit(false));
};
const alive = (team, except) => team.map((f, i) => ({ f, i })).filter(({ f, i }) => f.hp > 0 && i !== except);

// ---- Policies ----------------------------------------------------------------------------------------------------
// ctx: { me, meIdx, team, foe, foeTeam, mem } -> an action id ("basic_own", an ability id, or "switch_<i>").
// The baseline, written as the rule list it stands for (all expressible today).
function baseline(ctx, f = {}) {
  const { me, meIdx, team, foe, mem } = ctx;
  const can = usable(me);
  if (f.lethal && foe.hp <= basicDamage(me, foe)) return "basic_own";                                    // NEW: knockout check
  if (f.buffs) {                                                                                           // NEW: buff conditions
    if (BUFFS.some((b) => foe[b]) && can("purge")) return "purge";
    const setup = ["fierce", "berserk"].find((id) => can(id));
    if (setup && !me.fierceActive && !me.berserkActive && foe.hp > 0.3 * foe.maxHp) return setup;
  }
  if (f.matchup) {                                                                                         // NEW: matchup-relative
    if (matchup(me, foe) <= -2) {
      const best = alive(team, meIdx).filter(({ f: t }) => matchup(t, foe) > 0).sort((a, b) => matchup(b.f, foe) - matchup(a.f, foe))[0];
      if (best) return `switch_${best.i}`;
    }
  }
  // Rule: I am Toxined -> Cleanse.   (NEW variant "noRepeat": not if I cleansed last turn and it came straight back.)
  if (me.toxinActive && can("cleanse") && !(f.noRepeat && mem.cleanseUndone)) return "cleanse";
  // Rule: my HP < 40% -> Self Heal.
  if (me.hp < 0.4 * me.maxHp && can("self_heal")) return "self_heal";
  // Rule: enemy is <the class that beats mine> -> switch to <a teammate that beats it> (picked at team-build time).
  if (clsBeats(foe.cls, me.cls)) {
    const counter = alive(team, meIdx).find(({ f: t }) => clsBeats(t.cls, foe.cls));
    if (counter) return `switch_${counter.i}`;
  }
  // Rule: my HP < 50% -> Special.
  if (me.hp < 0.5 * me.maxHp && me.specialId && computeFighterSpecial(me) && can(me.specialId)) return me.specialId;
  return "basic_own";
}
const rosterOrder = (team) => team.findIndex((t) => t.hp > 0);
const bestSendIn = (team, foe) => alive(team).sort((a, b) => matchup(b.f, foe) - matchup(a.f, foe) || b.f.hp - a.f.hp)[0].i;

const VARIANTS = {
  baseline: { act: (c) => baseline(c), sendIn: (t) => rosterOrder(t) },
  lethal: { act: (c) => baseline(c, { lethal: true }), sendIn: (t) => rosterOrder(t), what: "knockout check (#5b)" },
  sendIn: { act: (c) => baseline(c), sendIn: (t, foe) => bestSendIn(t, foe), what: "choose who comes in after a faint (#1)" },
  matchup: { act: (c) => baseline(c, { matchup: true }), sendIn: (t) => rosterOrder(t), what: "matchup-relative switching (#2)" },
  buffs: { act: (c) => baseline(c, { buffs: true }), sendIn: (t) => rosterOrder(t), what: "buff conditions: Purge buffs, set up once (#5c)" },
  noRepeat: { act: (c) => baseline(c, { noRepeat: true }), sendIn: (t) => rosterOrder(t), what: "don't repeat a futile Cleanse (#3)" },
  all: { act: (c) => baseline(c, { lethal: true, matchup: true, buffs: true, noRepeat: true }), sendIn: (t, foe) => bestSendIn(t, foe), what: "all of the above" },
};

// ---- Battle loop ---------------------------------------------------------------------------------------------------
function battle(setupL, setupR, polL, polR, maxTurns = 200) {
  let { teamL, teamR } = instantiateTeams(setupL, setupR);
  let activeL = 0, activeR = 0;
  const mem = { L: {}, R: {} };
  for (let turn = 1; turn <= maxTurns; turn++) {
    const ids = {
      L: polL.act({ me: teamL[activeL], meIdx: activeL, team: teamL, foe: teamR[activeR], foeTeam: teamR, mem: mem.L }),
      R: polR.act({ me: teamR[activeR], meIdx: activeR, team: teamR, foe: teamL[activeL], foeTeam: teamL, mem: mem.R }),
    };
    const A = resolveSubmittedActionId(ids.L, teamL[activeL]), B = resolveSubmittedActionId(ids.R, teamR[activeR]);
    const r = resolveTeamTurn({ teamL, activeL, teamR, activeR }, A, B, turn);
    // "Futile Cleanse" memory: the enemy re-applied a status within a turn of my Cleanse. Forgotten when either side's
    // fighter changes (a different enemy may not re-apply).
    for (const s of ["L", "R"]) {
      const other = s === "L" ? "R" : "L", m = mem[s];
      const pairNow = `${r.activeL}-${r.activeR}`;
      if (m.pair !== pairNow) { m.pair = pairNow; m.cleanseUndone = false; m.lastCleanse = -9; }
      if (ids[s] === "cleanse") m.lastCleanse = turn;
      if (turn - m.lastCleanse <= 1 && r.turnLog.some((l) => l.startsWith(`${other}: applies`))) m.cleanseUndone = true;
    }
    teamL = r.teamL; teamR = r.teamR; activeL = r.activeL; activeR = r.activeR;
    if (r.winner) return r.winner;
    if (teamL[activeL].hp <= 0) activeL = polL.sendIn(teamL, teamR[activeR]);
    if (teamR[activeR].hp <= 0) activeR = polR.sendIn(teamR, teamL[activeL]);
  }
  return "draw";
}
const score = (w) => (w === "L" ? 1 : w === "R" ? 0 : 0.5);

// ---- Sections ------------------------------------------------------------------------------------------------------
// Each variant vs the baseline on the same team pairs; both seat orders, both team assignments.
function edge() {
  const pairs = Array.from({ length: PAIRS }, () => [randomTeam(), randomTeam()]);
  const out = {};
  for (const [name, v] of Object.entries(VARIANTS)) {
    if (name === "baseline") continue;
    let s = 0, games = 0, changed = 0;
    for (const [X, Y] of pairs) {
      for (const [mine, theirs] of [[X, Y], [Y, X]]) {
        const asL = score(battle(mine, theirs, v, VARIANTS.baseline));
        const asR = 1 - score(battle(theirs, mine, VARIANTS.baseline, v));
        const ref = score(battle(mine, theirs, VARIANTS.baseline, VARIANTS.baseline));
        s += asL + asR; games += 2;
        if (asL !== ref) changed++;
      }
    }
    out[name] = { what: v.what, winPctVsBaseline: pct(s / games), outcomeChangedPct: pct(changed / (pairs.length * 2)) };
  }
  return { section: "edge", pairs: PAIRS, note: "5v5 random teams and kits (Wark included); win% of baseline+feature vs plain baseline. outcomeChanged = how often the feature flipped the result of a game the baseline mirror would have decided otherwise.", ...out };
}

// Does the feature set change how counterable teams are? Same metric as balance_study's `counter` section, with
// everyone playing the baseline, then everyone playing `all`.
function counter() {
  const T = Math.max(10, Math.round(PAIRS / 10)), C = Math.max(30, Math.round(PAIRS / 2));
  const targets = Array.from({ length: T }, () => randomTeam());
  const cands = Array.from({ length: C }, () => randomTeam());
  const out = {};
  for (const name of ["baseline", "all"]) {
    const v = VARIANTS[name];
    const grid = cands.map((c) => targets.map((t) => (score(battle(c, t, v, v)) + 1 - score(battle(t, c, v, v))) / 2));
    const best = targets.map((_, t) => Math.max(...grid.map((row) => row[t])));
    const field = grid.map((row) => row.reduce((a, b) => a + b, 0) / T).sort((a, b) => b - a);
    const counters = targets.map((_, t) => grid.filter((row) => row[t] === 1).length);
    out[name] = {
      avgBestCounterWinPct: pct(best.reduce((a, b) => a + b, 0) / T),
      targetsWithA100PctCounterPct: pct(best.filter((x) => x === 1).length / T),
      hardCountersShareOfPoolPct: pct(counters.reduce((a, b) => a + b, 0) / T / C),
      bestBlindTeamWinPct: pct(field[0]),
      medianTeamWinPct: pct(field[Math.floor(C / 2)]),
    };
  }
  return { section: "counter", targets: T, candidates: C, note: "everyone plays the same policy; a hard counter beats its target from both seats", ...out };
}

const SECTIONS = { edge, counter };
if (require.main === module) {
  for (const name of SECTION === "all" ? Object.keys(SECTIONS) : [SECTION]) {
    const t = Date.now();
    const r = SECTIONS[name]();
    r.seconds = Math.round((Date.now() - t) / 1000);
    console.log(JSON.stringify(r, null, 1));
  }
}

// Reused by tools/ai_study.js: the "sensible player" rule list and the random team builder.
module.exports = { baseline, rosterOrder, bestSendIn, randomTeam, matchup, VARIANTS };
