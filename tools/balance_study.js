#!/usr/bin/env node
// Balance study: large tournaments on the REAL battle engine (battleEngine.js's runBattleFromTeams -- the same code the
// server runs), all under Fair Fight with fighters at level 50 so every kit slot is unlocked and levels play no part.
//
// Two ways of playing a fighter are measured, because they are genuinely different games:
//   "ai"    -- the game's own move scorer (scoreAiCandidates) picks every move and switch: competent, adaptive play.
//   "basic" -- a player fighter with no Tactics rules: Slot 1 every turn, switching only when it faints. This is what an
//              unconfigured player's team does, in the campaign and in the Arena.
//
// Usage: node tools/balance_study.js <section> [scale]      sections: affinity, components, composition, counter, counterviability, determinism,
//        playmodel, length, all                              scale: 1 = default sample sizes (0.2 for a quick look)
// Each section prints one JSON object; `all` prints them all. tools/balance_report.md is written from these by hand.
const { runBattleFromTeams, instantiateTeams } = require("../game/battleEngine.js");
const { abilityOptions } = require("../game/harness.js");

const SECTION = process.argv[2] || "all";
const SCALE = Number(process.argv[3] || 1);
const n = (base) => Math.max(1, Math.round(base * SCALE));

const AFFS = { Magic: ["Water", "Fire", "Nature"], Melee: ["Slash", "Stab", "Smash"], Ranged: ["Bow", "LightCrossbow", "HeavyCrossbow"], Wark: ["Wark"] };
const ALL = Object.entries(AFFS).flatMap(([cls, affs]) => affs.map((aff) => ({ cls, aff })));
const NON_WARK = ALL.filter((x) => x.cls !== "Wark");
const BOOTS = ["Fast", "Power", "Tank"];
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const pct = (x) => Math.round(x * 1000) / 10;

// One fighter with a random legal kit (or a given one).
function fighter(cls, aff, play, kit = {}) {
  const o = abilityOptions({ cls, aff });
  const f = {
    cls, aff, level: 50, fairFight: true,
    boots: kit.boots || pick(BOOTS),
    slot3: kit.slot3 !== undefined ? kit.slot3 : (o.slot3choices.length ? pick(o.slot3choices).id : null),
    slot4: kit.slot4 !== undefined ? kit.slot4 : (o.slot4choices.length ? pick(o.slot4choices).id : null),
    special: kit.special !== undefined ? kit.special : (o.specialChoices.length ? pick(o.specialChoices).id : null),
  };
  if (play === "basic") { f.isPlayerCharacter = true; f.tacticsRules = { rules: [], fallback: { type: "slot1" } }; }
  return f;
}
const withPlay = (team, play) => team.map((f) => {
  const g = { ...f };
  delete g.isPlayerCharacter; delete g.tacticsRules;
  if (play === "basic") { g.isPlayerCharacter = true; g.tacticsRules = { rules: [], fallback: { type: "slot1" } }; }
  return g;
});
const randomTeam = (size, play, pool = ALL) => Array.from({ length: size }, () => { const x = pick(pool); return fighter(x.cls, x.aff, play); });

// Plays L vs R; returns 1 (L wins), 0 (R wins) or 0.5 (draw). Seats are swapped at random so neither side keeps "L".
function fight(L, R, maxTurns = 200) {
  const swap = Math.random() < 0.5;
  const { teamL, teamR } = instantiateTeams(swap ? R : L, swap ? L : R);
  const res = runBattleFromTeams(teamL, 0, teamR, 0, maxTurns);
  const w = res.winner === "draw" ? 0.5 : res.winner === "L" ? 1 : 0;
  return { score: swap ? 1 - w : w, turns: res.turns, draw: res.winner === "draw" };
}

// ---------------------------------------------------------------------------------------------------------------
// 1. Affinity matchups, 1v1: how lopsided is each pairing? (both play models)
function affinity() {
  const out = {};
  for (const play of ["ai", "basic"]) {
    const per = n(150);
    const matrix = {};
    const overall = {};
    for (const a of ALL) {
      matrix[a.aff] = {};
      let sum = 0, cnt = 0;
      for (const b of ALL) {
        let s = 0;
        for (let i = 0; i < per; i++) s += fight([fighter(a.cls, a.aff, play)], [fighter(b.cls, b.aff, play)]).score;
        matrix[a.aff][b.aff] = pct(s / per);
        if (a.aff !== b.aff) { sum += s / per; cnt++; }
      }
      overall[a.aff] = pct(sum / cnt);
    }
    // How decisive are matchups? Share of non-mirror pairings that one side wins >= 80% / >= 95% of the time.
    const cells = ALL.flatMap((a) => ALL.filter((b) => b.aff !== a.aff).map((b) => matrix[a.aff][b.aff]));
    out[play] = {
      fightsPerCell: per, overallWinPct: overall, matrix,
      lopsided80Pct: pct(cells.filter((v) => v >= 80).length / cells.length),
      lopsided95Pct: pct(cells.filter((v) => v >= 95).length / cells.length),
      coinFlip40to60Pct: pct(cells.filter((v) => v >= 40 && v <= 60).length / cells.length),
    };
  }
  return { section: "affinity", ...out };
}

// ---------------------------------------------------------------------------------------------------------------
// 2. What is each kit choice worth? Random 3v3 (ai play): the win rate of fighters carrying each option, against
// a fully random field, with everything else random. 50% = neutral.
function components() {
  const fights = n(30000);
  const stat = {};
  const add = (key, s) => { const e = stat[key] || (stat[key] = { s: 0, c: 0 }); e.s += s; e.c++; };
  for (let i = 0; i < fights; i++) {
    const L = randomTeam(3, "ai"), R = randomTeam(3, "ai");
    const r = fight(L, R).score;
    for (const [team, s] of [[L, r], [R, 1 - r]]) {
      for (const f of team) {
        add(`boots:${f.boots}`, s);
        if (f.slot3) add(`slot3:${f.slot3}`, s);
        if (f.slot4) add(`slot4:${f.slot4}`, s);
        if (f.special) add(`special:${f.special}`, s);
      }
    }
  }
  const table = Object.entries(stat).map(([k, v]) => ({ option: k, uses: v.c, winPct: pct(v.s / v.c) })).sort((a, b) => b.winPct - a.winPct);
  return { section: "components", fights, note: "3v3 random teams, ai play; win% of teams carrying the option (50 = neutral)", table };
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Team composition, 5v5 random (ai play): does covering all three classes, stacking one class, or bringing Wark matter?
function composition() {
  const fights = n(15000);
  const buckets = {};
  const add = (k, s) => { const e = buckets[k] || (buckets[k] = { s: 0, c: 0 }); e.s += s; e.c++; };
  const describe = (team) => {
    const classes = new Set(team.filter((f) => f.cls !== "Wark").map((f) => f.cls));
    const wark = team.filter((f) => f.cls === "Wark").length;
    const affs = new Set(team.map((f) => f.aff)).size;
    return [`distinctClasses:${classes.size}`, `wark:${Math.min(wark, 2)}${wark >= 2 ? "+" : ""}`, `distinctAffinities:${affs}`];
  };
  for (let i = 0; i < fights; i++) {
    const L = randomTeam(5, "ai"), R = randomTeam(5, "ai");
    const r = fight(L, R).score;
    for (const k of describe(L)) add(k, r);
    for (const k of describe(R)) add(k, 1 - r);
  }
  // Team size: a smaller team against a full one.
  const sizes = {};
  for (const size of [1, 2, 3, 4]) {
    let s = 0; const m = n(800);
    for (let i = 0; i < m; i++) s += fight(randomTeam(size, "ai"), randomTeam(5, "ai")).score;
    sizes[`${size}v5`] = pct(s / m);
  }
  return {
    section: "composition", fights,
    winPctByFeature: Object.fromEntries(Object.entries(buckets).sort().map(([k, v]) => [k, { teams: v.c, winPct: pct(v.s / v.c) }])),
    smallerTeamWinPct: sizes,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// 4. Counter-picking: if you know the opponent's team, how much better can you do than the best "blind" team?
// For each target team, search a pool of candidates for its best counter; compare with the candidate that does best
// against the whole set of targets without knowing which one it faces.
function counter() {
  const out = {};
  for (const play of ["ai", "basic"]) {
    const T = n(40), C = n(300), reps = 2;
    const targets = Array.from({ length: T }, () => randomTeam(5, play, NON_WARK));
    const cands = Array.from({ length: C }, () => randomTeam(5, play, NON_WARK));
    const score = cands.map(() => new Array(T).fill(0));
    for (let c = 0; c < C; c++) for (let t = 0; t < T; t++) { let s = 0; for (let k = 0; k < reps; k++) s += fight(cands[c], targets[t]).score; score[c][t] = s / reps; }
    const bestCounter = targets.map((_, t) => Math.max(...score.map((row) => row[t])));
    const avgByCand = score.map((row) => row.reduce((a, b) => a + b, 0) / T);
    const bestBlind = Math.max(...avgByCand);
    const sortedAvg = [...avgByCand].sort((a, b) => b - a);
    out[play] = {
      targets: T, candidates: C,
      avgBestCounterWinPct: pct(bestCounter.reduce((a, b) => a + b, 0) / T),
      targetsWithA100PctCounterPct: pct(bestCounter.filter((v) => v === 1).length / T),
      bestBlindTeamWinPct: pct(bestBlind),
      top10BlindTeamsAvgWinPct: pct(sortedAvg.slice(0, Math.ceil(C / 10)).reduce((a, b) => a + b, 0) / Math.ceil(C / 10)),
      medianCandidateWinPct: pct(sortedAvg[Math.floor(C / 2)]),
    };
  }
  return { section: "counter", note: "5v5, non-Wark random teams. Best counter = the best of the candidate pool against EACH target, knowing it; best blind = one team's average against all targets.", ...out };
}

// ---------------------------------------------------------------------------------------------------------------
// 4b. Is a hard counter a viable team? (the owner's question) A team that beats one opponent every time is only worth
// fielding blind if it also holds up against everyone else. For every target, take all of its hard counters (candidates
// that beat it in every fight) and measure how those counters do against the REST of the targets.
function counterviability() {
  const out = {};
  for (const play of ["ai", "basic"]) {
    const T = n(40), C = n(300), reps = 2;
    const targets = Array.from({ length: T }, () => randomTeam(5, play, NON_WARK));
    const cands = Array.from({ length: C }, () => randomTeam(5, play, NON_WARK));
    const score = cands.map(() => new Array(T).fill(0));
    for (let c = 0; c < C; c++) for (let t = 0; t < T; t++) { let s = 0; for (let k = 0; k < reps; k++) s += fight(cands[c], targets[t]).score; score[c][t] = s / reps; }
    const fieldWithout = (c, t) => (score[c].reduce((a, b) => a + b, 0) - score[c][t]) / (T - 1);
    const fieldAll = score.map((row) => row.reduce((a, b) => a + b, 0) / T);
    const sortedField = [...fieldAll].sort((a, b) => b - a);
    const perTarget = targets.map((_, t) => {
      const counters = cands.map((_, c) => c).filter((c) => score[c][t] === 1);
      const rates = counters.map((c) => fieldWithout(c, t)).sort((a, b) => b - a);
      return { counters: counters.length, avgField: rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null, bestField: rates[0] ?? null };
    });
    const withC = perTarget.filter((p) => p.counters > 0);
    const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
    out[play] = {
      targets: T, candidates: C,
      avgHardCountersPerTarget: Math.round(avg(perTarget.map((p) => p.counters)) * 10) / 10,
      hardCountersShareOfPoolPct: pct(avg(perTarget.map((p) => p.counters)) / C),
      // How do hard counters do against everyone ELSE, on average, and the best one per target?
      hardCounterFieldWinPct: pct(avg(withC.map((p) => p.avgField))),
      bestHardCounterFieldWinPct: pct(avg(withC.map((p) => p.bestField))),
      // For comparison: the whole pool's field win rate.
      poolMedianFieldWinPct: pct(sortedField[Math.floor(C / 2)]),
      poolTop10PctFieldWinPct: pct(avg(sortedField.slice(0, Math.ceil(C / 10)))),
      bestBlindFieldWinPct: pct(sortedField[0]),
    };
  }
  return { section: "counterviability", note: "5v5 non-Wark random teams; a hard counter beats its target in every fight", ...out };
}

// ---------------------------------------------------------------------------------------------------------------
// 4c. How random is a single matchup? Fight the same two teams many times: if the result never changes, the matchup is
// fully decided by the teams (the only randomness in the engine today is the speed-tie coin flip).
function determinism() {
  const out = {};
  for (const play of ["ai", "basic"]) {
    for (const size of [1, 3, 5]) {
      const pairs = n(400), reps = 10;
      let sameEveryTime = 0, closeish = 0;
      for (let p = 0; p < pairs; p++) {
        const L = randomTeam(size, play), R = randomTeam(size, play);
        let s = 0;
        for (let k = 0; k < reps; k++) s += fight(L, R).score;
        const rate = s / reps;
        if (rate === 0 || rate === 1) sameEveryTime++;
        if (rate >= 0.3 && rate <= 0.7) closeish++;
      }
      out[`${play}/${size}v${size}`] = { pairs, sameResultAll10Pct: pct(sameEveryTime / pairs), between30and70Pct: pct(closeish / pairs) };
    }
  }
  return { section: "determinism", note: "the same two random teams fought 10 times; how often the result never changes", ...out };
}

// ---------------------------------------------------------------------------------------------------------------
// 5. How much does decision-making matter? The same team played by the scorer ("ai") against itself played
// "basic" (Slot 1 only). Also: what share of an ai-played team's actions use the kit at all.
function playmodel() {
  const res = {};
  for (const size of [1, 3, 5]) {
    let s = 0; const m = n(3000);
    for (let i = 0; i < m; i++) { const t = randomTeam(size, "ai"); s += fight(withPlay(t, "ai"), withPlay(t, "basic")).score; }
    res[`${size}v${size}`] = pct(s / m);
  }
  return { section: "playmodel", note: "win% of a team played by the move scorer against the IDENTICAL team on Slot 1 only (Tactics with no rules)", aiVsBasicWinPct: res };
}

// ---------------------------------------------------------------------------------------------------------------
// 6. Fight length and stalemates: turn counts, and how often a fight would hit the live 60-turn cap or a 200-turn cap.
function length() {
  const out = {};
  for (const play of ["ai", "basic"]) {
    for (const label of ["random", "warkHeavy"]) {
      const m = n(4000);
      const turns = []; let over60 = 0, draws = 0;
      for (let i = 0; i < m; i++) {
        const mk = () => label === "warkHeavy" ? [...Array.from({ length: 3 }, () => fighter("Wark", "Wark", play)), ...randomTeam(2, play, NON_WARK)] : randomTeam(5, play);
        const r = fight(mk(), mk(), 200);
        turns.push(r.turns); if (r.turns > 60) over60++; if (r.draw) draws++;
      }
      turns.sort((a, b) => a - b);
      out[`${play}/${label}`] = { fights: m, medianTurns: turns[Math.floor(m / 2)], p95Turns: turns[Math.floor(m * 0.95)], over60TurnsPct: pct(over60 / m), drawAt200Pct: pct(draws / m) };
    }
  }
  return { section: "length", ...out };
}

const SECTIONS = { affinity, components, composition, counter, counterviability, determinism, playmodel, length };
const run = (name) => { const t = Date.now(); const r = SECTIONS[name](); r.seconds = Math.round((Date.now() - t) / 1000); console.log(JSON.stringify(r)); };
if (SECTION === "all") Object.keys(SECTIONS).forEach(run);
else if (SECTIONS[SECTION]) run(SECTION);
else { console.error(`unknown section ${SECTION}; one of: ${Object.keys(SECTIONS).join(", ")}, all`); process.exit(1); }
