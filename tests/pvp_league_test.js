// Headless idle-PvP league baseline (game/pvpLeague.js): scheduling invariants at several pool
// sizes, rating math, and one day with real battles. No server needed: node tests/pvp_league_test.js
const { withFairFight, arenaDayOf, nextSnapshotMs, daysDue, replayCutoffDay, eligibleIds, standingRow, tallyResults, MAX_TURNS, OFFLINE_LIMIT_MS, scheduleDay, applyRatings, expectedScore, runDay, pairKey, START_RATING, ELO_K } = require("../game/pvpLeague.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) passed++; else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}
function pool(n) {
  return Array.from({ length: n }, (_, i) => ({ id: i + 1, rating: START_RATING + Math.round((Math.random() - 0.5) * 600) }));
}

// ---------- scheduling invariants, small to large ----------
for (const n of [2, 5, 21, 22, 60, 300, 2000]) {
  const ps = pool(n);
  const t0 = Date.now();
  const { pairs, degrees, short } = scheduleDay(ps, { degree: 20 });
  const ms = Date.now() - t0;
  const keys = pairs.map(([a, b]) => pairKey(a, b));
  check(`n=${n}: no pairing twice in one day`, new Set(keys).size === keys.length);
  check(`n=${n}: nobody fights themselves`, pairs.every(([a, b]) => a !== b));
  check(`n=${n}: nobody exceeds 20 fights`, [...degrees.values()].every((d) => d <= 20));
  const want = Math.min(20, n - 1);
  const full = [...degrees.values()].filter((d) => d === want).length;
  // Edge players can be a fight short; the pool as a whole must still be almost entirely full.
  check(`n=${n}: at least 95% of players get a full day (${full}/${n})`, full >= n * 0.95 || n <= 21 && full === n);
  check(`n=${n}: a full day for ${n} is scheduled fast (${ms}ms)`, ms < 1000);
  check(`n=${n}: "short" lists exactly the under-filled players`, short.length === n - full);
}

// ---------- opponents are near in rating ----------
{
  const ps = Array.from({ length: 400 }, (_, i) => ({ id: i + 1, rating: 600 + i * 2 })); // 600..1398, evenly spread
  const { pairs } = scheduleDay(ps, { degree: 20 });
  const r = new Map(ps.map((p) => [p.id, p.rating]));
  const worst = Math.max(...pairs.map(([a, b]) => Math.abs(r.get(a) - r.get(b))));
  check(`400 evenly spread players: nobody is matched more than ~30 rank places away (worst gap ${worst})`, worst <= 2 * 30);
}

// ---------- never the same pairing twice, across days ----------
{
  const ps = pool(40);
  const played = new Set();
  let ok = true, totalPairs = 0;
  for (let day = 0; day < 3; day++) {
    const { pairs } = scheduleDay(ps, { degree: 20, played });
    for (const [a, b] of pairs) { const k = pairKey(a, b); if (played.has(k)) ok = false; played.add(k); }
    totalPairs += pairs.length;
  }
  check("3 days at n=40: no pairing repeats across days", ok);
  // 40 players have only 780 possible pairings; 20/day => 400 a day, so day 3 can't be full.
  check("...and the pool exhausts gracefully (fewer pairs, not a crash or a repeat)", totalPairs <= 780 && totalPairs > 400);
}

// ---------- rating math ----------
check("equal ratings expect 0.5", expectedScore(1000, 1000) === 0.5);
check("a 400-point favorite expects ~0.909", Math.abs(expectedScore(1400, 1000) - 10 / 11) < 1e-9);
{
  const r = new Map([[1, 1000], [2, 1000]]);
  const next = applyRatings(r, [{ a: 1, b: 2, winner: 1 }]);
  check("an even-rated win moves both by K/2, zero-sum", next.get(1) === 1000 + ELO_K / 2 && next.get(2) === 1000 - ELO_K / 2);
  const draw = applyRatings(r, [{ a: 1, b: 2, winner: null }]);
  check("an even-rated draw moves nobody", draw.get(1) === 1000 && draw.get(2) === 1000);
  check("input ratings are not mutated", r.get(1) === 1000);
  const r3 = new Map([[1, 1000], [2, 1000], [3, 1000]]);
  const ab = applyRatings(r3, [{ a: 1, b: 2, winner: 1 }, { a: 2, b: 3, winner: 2 }]);
  const ba = applyRatings(r3, [{ a: 2, b: 3, winner: 2 }, { a: 1, b: 2, winner: 1 }]);
  check("result order doesn't change the day's outcome", [1, 2, 3].every((id) => ab.get(id) === ba.get(id)));
  let sum = 0; for (const v of ab.values()) sum += v;
  check("ratings stay zero-sum", Math.abs(sum - 3000) < 1e-9);
}

// ---------- a stronger side gains rating over days (injected runner) ----------
{
  const strength = new Map();
  const entries = pool(60).map((p) => { strength.set(p.id, p.id); return { ...p, rating: START_RATING, setup: p.id }; });
  let ratings = new Map(entries.map((e) => [e.id, e.rating]));
  const played = new Set();
  const runner = (a, b) => (a > b ? "L" : "R"); // higher id (= strength) always wins
  for (let day = 0; day < 2; day++) {
    const cur = entries.map((e) => ({ ...e, rating: ratings.get(e.id) }));
    const out = runDay(cur, { degree: 20, played, runner });
    for (const x of out.results) played.add(pairKey(x.a, x.b));
    ratings = out.ratings;
  }
  const top = ratings.get(60), bottom = ratings.get(1);
  check("after two days the strongest team out-rates the weakest by a wide margin", top - bottom > 200, `top=${top} bottom=${bottom}`);
}

// ---------- one day with the real battle engine ----------
{
  const CLASSES = [["Magic", "Water"], ["Magic", "Fire"], ["Melee", "Slash"], ["Melee", "Smash"], ["Ranged", "Bow"], ["Ranged", "HeavyCrossbow"]];
  const setupFor = (i) => {
    const [cls, aff] = CLASSES[i % CLASSES.length];
    return [{ cls, aff, boots: "Fast", slot3: null, slot4: null, special: null, level: 20 + (i % 5) }];
  };
  const entries = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, rating: START_RATING, setup: setupFor(i) }));
  const out = runDay(entries, { degree: 6 });
  check("real-engine day: every fight returned a result", out.results.length > 0 && out.results.every((x) => x.winner === null || x.winner === x.a || x.winner === x.b));
  check("real-engine day: ratings conserved", Math.abs([...out.ratings.values()].reduce((s, v) => s + v, 0) - 12 * START_RATING) < 1e-6);
}

// ---------- eligibility, records, draw cap ----------
{
  const now = 1_000_000_000_000, H = 3600_000;
  const ids = eligibleIds([
    { id: 1, lastActiveMs: now - 2 * H, hasTeam: true },
    { id: 2, lastActiveMs: now - 26 * H, hasTeam: true },
    { id: 3, lastActiveMs: now - 27 * H, hasTeam: true },
    { id: 4, lastActiveMs: now - H, hasTeam: false },
    { id: 5, lastActiveMs: null, hasTeam: true },
  ], now);
  check("only accounts with a team and offline time left are in the arena", ids.join() === "1,2", ids.join());
  check("the offline limit matches the idle repeat's 26h", OFFLINE_LIMIT_MS === 26 * H);
  check("a fight may run far past the live 60-turn cap before it's a draw", MAX_TURNS >= 500);
  const rec = tallyResults(new Map(), [{ a: 1, b: 2, winner: 1 }, { a: 1, b: 3, winner: null }, { a: 2, b: 3, winner: 3 }]);
  check("records tally wins, losses and draws for both sides", JSON.stringify(standingRow(rec.get(1))) === JSON.stringify({ wins: 1, losses: 0, draws: 1, games: 2, winPct: 75 }), JSON.stringify(standingRow(rec.get(1))));
  check("win% counts a draw as half a win", standingRow(rec.get(3)).winPct === 75 && standingRow(rec.get(2)).winPct === 0);
  check("no games yet shows no win%", standingRow({}).winPct === null);
}

// ---------- fair fight + daily clock ----------
{
  check("every fighter in a submitted team gets Fair Fight", withFairFight([{ cls: "Melee" }, { cls: "Magic" }]).every((f) => f.fairFight === true));
  const at = (iso) => Date.parse(iso);
  check("before the snapshot hour, it's still yesterday's arena day", arenaDayOf(at("2026-10-05T11:59:00Z"), 12) === "2026-10-04");
  check("at the snapshot hour a new arena day starts", arenaDayOf(at("2026-10-05T12:00:00Z"), 12) === "2026-10-05");
  check("the next snapshot is strictly in the future", nextSnapshotMs(at("2026-10-05T12:00:00Z"), 12) === at("2026-10-06T12:00:00Z"));
  check("nothing is due when today already ran", daysDue("2026-10-05", at("2026-10-05T20:00:00Z"), 12).length === 0);
  check("a missed day is never skipped -- all of them come back, oldest first", daysDue("2026-10-02", at("2026-10-05T13:00:00Z"), 12).join() === "2026-10-03,2026-10-04,2026-10-05");
  check("a first-ever run is only the current day", daysDue(null, at("2026-10-05T13:00:00Z"), 12).join() === "2026-10-05");
  check("replays keep 3 arena days", replayCutoffDay(at("2026-10-05T13:00:00Z"), 12) === "2026-10-02");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

