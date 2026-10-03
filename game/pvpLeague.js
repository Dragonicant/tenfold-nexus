// Idle PvP league, headless baseline: pure scheduling + rating logic, no DB, no routes, no UI.
// Nothing here is wired into the server yet -- the design is still being settled (see the
// project_next_up_idle_pvp memory), so everything tunable is a parameter, not a constant.
//
// Model (as scoped with the owner): every participant submits one team. Once a day each
// participant fights about `degree` (default 20) others of NEAR rating. There is no attacker/defender:
// a pairing is symmetric -- one battle, counted for both -- and the same pairing is never scheduled
// twice IN THE SAME DAY. The same pairing on consecutive days is fine, so a caller normally passes no
// `played` set at all; the option stays only for a caller that wants stricter history.

const { instantiateTeams, runBattleFromTeams } = require("./battleEngine.js");

const DEFAULT_DEGREE = 20;
const START_RATING = 1000;
// Small on purpose: a player fights ~20 times a day and every fight's change is added up, so the usual K of 32 swings
// ratings by hundreds of points a day (simulated: 200 players, 30 days -- K=32 gives a rating spread of ~390 and still
// growing; K=8 gives ~130).
const ELO_K = 8;
// A fight that goes this long is a draw (worth half a win). Deliberately far above the live-fight
// cap of 60 turns so stalemate-ish matchups are decided by play, not by the clock.
const MAX_TURNS = 1000;
// Same limit the idle repeat uses (ladderStreaks.js MAX_CATCHUP_MS): an account idle longer than this
// has "run out of offline time" and is left out of the day's arena.
const OFFLINE_LIMIT_MS = 26 * 60 * 60 * 1000;

// Order-independent key for a pairing, e.g. pairKey(9, 4) === "4:9".
function pairKey(a, b) {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

// Pairs up participants for one day. `participants`: [{ id, rating }]. `played`: Set of pairKeys
// that must not repeat. Returns { pairs: [[idA, idB], ...], degrees: Map(id -> fights), short: [ids
// that got fewer than `degree` opponents] }.
//
// How: sort by rating (random tiebreak, so equal-rated players don't always meet in id order), then
// lay the sorted list out as a FOLDED RING: lowest, every second rank up to the top, then the
// odd ranks back down (0,2,4,...,5,3,1). Ring neighbors are at most 2 ranks apart and there is no
// seam where the weakest would have to meet the strongest, which is what a plain sorted line
// does to its two ends. Pass d links each player to the one d places round the ring, skipping
// already-played pairs and anyone already full, so with no history everyone ends up with exactly
// `degree` opponents all within ~degree ranks of them; history just pushes later passes a bit
// wider. Cost is O(n * widest pass), not O(n^2).
function scheduleDay(participants, { degree = DEFAULT_DEGREE, played = new Set(), rng = Math.random } = {}) {
  const sorted = participants
    .map((p) => ({ id: p.id, rating: p.rating, tie: rng() }))
    .sort((x, y) => x.rating - y.rating || x.tie - y.tie);
  const n = sorted.length;
  const target = Math.min(degree, n - 1);
  const ring = [];
  for (let i = 0; i < n; i += 2) ring.push(sorted[i]);
  for (let i = n % 2 ? n - 2 : n - 1; i > 0; i -= 2) ring.push(sorted[i]);
  const deg = new Array(n).fill(0);
  const pairs = [];
  const today = new Set();
  let open = target > 0 ? n : 0; // players still under target
  for (let d = 1; d <= n >> 1 && open > 1; d++) {
    for (let i = 0; i < n; i++) {
      const j = (i + d) % n;
      if (deg[i] >= target || deg[j] >= target) continue;
      const key = pairKey(ring[i].id, ring[j].id);
      if (played.has(key) || today.has(key)) continue;
      today.add(key);
      pairs.push([ring[i].id, ring[j].id]);
      if (++deg[i] === target) open--;
      if (++deg[j] === target) open--;
    }
  }
  const degrees = new Map(ring.map((p, i) => [p.id, deg[i]]));
  const short = ring.filter((_, i) => deg[i] < target).map((p) => p.id);
  return { pairs, degrees, short };
}

// Elo expected score of a player rated `ra` against one rated `rb`.
function expectedScore(ra, rb) {
  return 1 / (1 + Math.pow(10, (rb - ra) / 400));
}

function matchDelta(ra, rb, scoreA, k = ELO_K) {
  return k * (scoreA - expectedScore(ra, rb));
}
// Applies a whole day's results at once. `results`: [{ a, b, winner }] with winner = a | b | null
// (null = draw). All expected scores use the START-of-day ratings, so the outcome doesn't depend
// on the order fights are listed in. Returns a new Map(id -> rating); `ratings` is not mutated.
function applyRatings(ratings, results, { k = ELO_K } = {}) {
  const delta = new Map();
  const add = (id, v) => delta.set(id, (delta.get(id) || 0) + v);
  for (const { a, b, winner } of results) {
    const d = matchDelta(ratings.get(a), ratings.get(b), winner === null ? 0.5 : winner === a ? 1 : 0, k);
    add(a, d);
    add(b, -d);
  }
  const next = new Map();
  for (const [id, r] of ratings) next.set(id, r + (delta.get(id) || 0));
  return next;
}

// Fair Fight rules (the Duels option, harness.js): no level-gap damage bonus, so an arena fight
// is decided by build and tactics, not level. Applied to every fighter on both sides.
function withFairFight(setup) {
  return setup.map((f) => ({ ...f, fairFight: true }));
}

// ---- the daily clock -------------------------------------------------------------------------
// Teams are snapshotted at one fixed UTC hour; the day's fights then run whenever the server
// gets round to them. A "day" is named by the date of the snapshot that opens it.
const DAY_MS = 86_400_000;
// 04:00 UTC = midnight US Eastern (summer) and 6am central Europe (summer): a quiet hour on both sides.
const SNAPSHOT_HOUR_UTC = 4;
// Beating Tier 4's boss (4-10) opens Tier 5, the last of the unlocks -- that's the entry gate.
const ARENA_MIN_TIER = 5;
const REPLAY_KEEP_DAYS = 3;

// The date key ("YYYY-MM-DD") of the most recent snapshot at or before nowMs.
function arenaDayOf(nowMs, hour = SNAPSHOT_HOUR_UTC) {
  return new Date(nowMs - hour * 3600_000).toISOString().slice(0, 10);
}
// When a day's snapshot is taken (ms since epoch).
function snapshotMsOf(dayKey, hour = SNAPSHOT_HOUR_UTC) {
  return Date.parse(`${dayKey}T00:00:00Z`) + hour * 3600_000;
}
// The next snapshot strictly after nowMs -- what the UI counts down to.
function nextSnapshotMs(nowMs, hour = SNAPSHOT_HOUR_UTC) {
  return snapshotMsOf(arenaDayOf(nowMs, hour), hour) + DAY_MS;
}
// Every day that is due but hasn't been fought, oldest first. A day is never skipped: if the
// server was down for three snapshots, all three come back here. `lastRunDay` null = never run
// (only the current day is due -- no back-filling days before the arena existed).
function daysDue(lastRunDay, nowMs, hour = SNAPSHOT_HOUR_UTC) {
  const current = arenaDayOf(nowMs, hour);
  if (lastRunDay === null || lastRunDay === undefined) return [current];
  const due = [];
  for (let t = Date.parse(`${lastRunDay}T00:00:00Z`) + DAY_MS; t <= Date.parse(`${current}T00:00:00Z`); t += DAY_MS) due.push(new Date(t).toISOString().slice(0, 10));
  return due;
}
// Replays of days older than this are deleted.
function replayCutoffDay(nowMs, hour = SNAPSHOT_HOUR_UTC, keepDays = REPLAY_KEEP_DAYS) {
  return arenaDayOf(nowMs - keepDays * DAY_MS, hour);
}

// The real fight: two team setups (instantiateSide's input shape) through the battle engine.
// Returns "L" | "R" | "draw".
// runFight returns the engine's full result (the arena stores its lean replay record).
function runFight(setupL, setupR, maxTurns = MAX_TURNS) {
  const { teamL, teamR } = instantiateTeams(withFairFight(setupL), withFairFight(setupR));
  return runBattleFromTeams(teamL, 0, teamR, 0, maxTurns);
}
function defaultRunner(setupL, setupR) {
  return runFight(setupL, setupR).winner;
}

// Who is in today's arena: accounts that submitted a team and haven't run out of offline time.
// `accounts`: [{ id, lastActiveMs, hasTeam }]; `nowMs` is the snapshot moment.
function eligibleIds(accounts, nowMs, { limitMs = OFFLINE_LIMIT_MS } = {}) {
  return accounts.filter((a) => a.hasTeam && a.lastActiveMs != null && nowMs - a.lastActiveMs <= limitMs).map((a) => a.id);
}

// A running record -> what a ladder row shows. Win% counts a draw as half a win, like the rating does.
// `winPct` is null until a first game, so the UI shows a dash rather than 0%.
function standingRow(rec) {
  const w = rec.wins || 0, l = rec.losses || 0, d = rec.draws || 0;
  const games = w + l + d;
  return { wins: w, losses: l, draws: d, games, winPct: games ? Math.round(((w + d / 2) / games) * 1000) / 10 : null };
}

// Folds one day's results into per-player records: Map(id -> { wins, losses, draws }).
function tallyResults(records, results) {
  const out = new Map([...records].map(([id, r]) => [id, { wins: r.wins || 0, losses: r.losses || 0, draws: r.draws || 0 }]));
  const rec = (id) => { if (!out.has(id)) out.set(id, { wins: 0, losses: 0, draws: 0 }); return out.get(id); };
  for (const { a, b, winner } of results) {
    if (winner === null) { rec(a).draws++; rec(b).draws++; }
    else { rec(winner).wins++; rec(winner === a ? b : a).losses++; }
  }
  return out;
}

// One daily run. `entries`: [{ id, rating, setup }] (setup = the submitted team). Returns
// { results: [{ a, b, winner }], ratings: Map, short } -- persistence is the caller's job.
// `runner(setupL, setupR)` is injectable so tests (and a later cheaper sim) needn't run real fights.
function runDay(entries, { degree, played, rng = Math.random, runner = defaultRunner, k } = {}) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const { pairs, short } = scheduleDay(entries, { degree, played, rng });
  const results = pairs.map(([x, y]) => {
    // Which side is "L" is a coin flip, so neither player systematically gets the same seat.
    const [a, b] = rng() < 0.5 ? [x, y] : [y, x];
    const w = runner(byId.get(a).setup, byId.get(b).setup);
    return { a, b, winner: w === "L" ? a : w === "R" ? b : null };
  });
  const ratings = applyRatings(new Map(entries.map((e) => [e.id, e.rating])), results, { k });
  return { results, ratings, short };
}

module.exports = { matchDelta, runFight, ARENA_MIN_TIER, withFairFight, arenaDayOf, snapshotMsOf, nextSnapshotMs, daysDue, replayCutoffDay, SNAPSHOT_HOUR_UTC, REPLAY_KEEP_DAYS, eligibleIds, standingRow, tallyResults, MAX_TURNS, OFFLINE_LIMIT_MS, scheduleDay, applyRatings, expectedScore, runDay, pairKey, DEFAULT_DEGREE, START_RATING, ELO_K };
