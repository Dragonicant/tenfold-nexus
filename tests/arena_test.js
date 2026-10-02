// The arena's database side (arena.js) against a throwaway IN-MEMORY database built from schema.sql,
// with a fake clock -- no server needed: node tests/arena_test.js
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { createArena } = require("../arena.js");
const league = require("../game/pvpLeague.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) passed++; else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

function makeDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8"));
  const run = (sql, p = []) => db.prepare(sql).run(...p);
  const get = (sql, p = []) => db.prepare(sql).get(...p);
  const all = (sql, p = []) => db.prepare(sql).all(...p);
  const transaction = (fn) => { db.exec("BEGIN"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } };
  return { run, get, all, transaction };
}

const H = 3600_000, DAY = 24 * H;
const T0 = Date.parse("2026-10-05T05:00:00Z"); // an hour after the 04:00 UTC snapshot -> arena day 2026-10-05
let nextId = 1;
function addPlayer(db, { tier = 5, guest = 0, activeMs = T0 - H, enter = true, team = 1 } = {}) {
  const id = nextId++;
  db.run("INSERT INTO users (id, username, password_hash, password_salt, tier, is_guest, last_active_at) VALUES (?, ?, 'h', 's', ?, ?, ?)",
    [id, `p${id}`, tier, guest, new Date(activeMs).toISOString()]);
  if (enter) db.run("INSERT INTO arena_entries (user_id, team_id) VALUES (?, ?)", [id, team]);
  return id;
}
// A fake team: the id decides strength so the fake runner has a clear winner.
const fakeBuild = (userId) => [{ cls: "Melee", aff: "Slash", level: 10, strength: userId }];
const fakeRunner = (a, b) => ({ winner: a[0].strength > b[0].strength ? "L" : "R", startTeamL: [], startActiveL: 0, startTeamR: [], startActiveR: 0, actionLog: [] });

// ---------- who gets in ----------
{
  const db = makeDb();
  const good = addPlayer(db);
  const lowTier = addPlayer(db, { tier: 4 });
  const guest = addPlayer(db, { guest: 1 });
  const idle = addPlayer(db, { activeMs: T0 - 27 * H });
  const notEntered = addPlayer(db, { enter: false });
  const arena = createArena({ ...db, waitForFirstSnapshot: false, buildSetup: fakeBuild, runner: fakeRunner });
  const ids = arena.eligibleEntrants(T0).map((r) => r.id);
  check("only an entered, tier-5+, non-guest, recently-active account is eligible", ids.join() === String(good), ids.join());
  void lowTier; void guest; void idle; void notEntered;
}

// ---------- a full day, worked in slices ----------
{
  const db = makeDb();
  nextId = 1;
  const ids = Array.from({ length: 30 }, () => addPlayer(db));
  let build = fakeBuild;
  const arena = createArena({ ...db, waitForFirstSnapshot: false, buildSetup: (u, t) => build(u, t), runner: fakeRunner });

  const first = arena.tick(T0, { limit: 40 });
  check("the first tick opens today's day and starts fighting", first.day === "2026-10-05" && first.fought === 40, JSON.stringify(first));
  const frozen = db.get("SELECT setup_json FROM arena_snapshots WHERE day = '2026-10-05' AND user_id = 1").setup_json;
  build = () => [{ cls: "Magic", aff: "Fire", level: 99, strength: 9999 }]; // edits after the snapshot must not matter
  check("teams were frozen at the snapshot: 30 snapshots", db.get("SELECT COUNT(*) n FROM arena_snapshots WHERE day = '2026-10-05'").n === 30);
  check("every entrant has ~20 fixtures (30 players: everyone fights 20)", db.all("SELECT a_user_id a, COUNT(*) n FROM arena_fights GROUP BY a").length > 0 &&
    ids.every((id) => db.get("SELECT COUNT(*) n FROM arena_fights WHERE a_user_id = ? OR b_user_id = ?", [id, id]).n === 20));

  let ticks = 1, last = first;
  while (!last.finished && ticks < 100) { last = arena.tick(T0 + ticks * 1000, { limit: 40 }); ticks++; }
  check("the day is worked through in slices and finishes", last.finished && ticks > 3, `ticks=${ticks}`);
  check("every fixture is done", db.get("SELECT COUNT(*) n FROM arena_fights WHERE status != 'done'").n === 0);
  check("the frozen team was used, not the edited one", db.get("SELECT setup_json FROM arena_snapshots WHERE day = '2026-10-05' AND user_id = 1").setup_json === frozen);
  check("the day is marked done", db.get("SELECT status FROM arena_days WHERE day = '2026-10-05'").status === "done");
  const rows = db.all("SELECT rating, wins, losses, draws FROM arena_ratings");
  check("ratings exist for every entrant and sum to the starting total", rows.length === 30 && Math.abs(rows.reduce((s, r) => s + r.rating, 0) - 30 * 1000) < 1e-6);
  check("every fight is a win for one side and a loss for the other", rows.reduce((s, r) => s + r.wins, 0) === rows.reduce((s, r) => s + r.losses, 0) && rows.reduce((s, r) => s + r.wins, 0) === 300);
  const top = arena.standings(3)[0];
  check("an unbeaten team tops the standings", top.losses === 0 && top.wins === 20 && top.userId >= 28, JSON.stringify(top));
  check("a replay record is stored for each fight", db.get("SELECT COUNT(*) n FROM arena_fights WHERE turn_log_json IS NOT NULL").n === 300);

  const again = arena.tick(T0 + 5 * H);
  check("nothing more happens later the same arena day", again.idle === true);

  // ---------- next day: same pairings are allowed, ratings carry over ----------
  build = fakeBuild;
  const nextDay = arena.tick(T0 + DAY, { limit: 1000 });
  check("the next snapshot opens the next day", nextDay.day === "2026-10-06" && nextDay.finished, JSON.stringify(nextDay));
  const startRating = db.get("SELECT rating FROM arena_snapshots WHERE day = '2026-10-06' AND user_id = 30").rating;
  check("day 2 starts from day 1's closing ratings", startRating > 1000, String(startRating));
}

// ---------- never skip a day ----------
{
  const db = makeDb();
  nextId = 1;
  for (let i = 0; i < 6; i++) addPlayer(db, { activeMs: T0 + 3 * DAY }); // active "now" (the server is back at T0+3d)
  const arena = createArena({ ...db, waitForFirstSnapshot: false, buildSetup: fakeBuild, runner: fakeRunner });
  arena.tick(T0 - 2 * DAY, { limit: 1000 }); // day 2026-10-03 runs, then the server goes down
  const seen = [];
  for (let i = 0; i < 20; i++) { const r = arena.tick(T0 + 3 * DAY, { limit: 1000 }); if (r.idle) break; seen.push(r.day); }
  check("a long outage runs every missed day, oldest first, one at a time", seen.join() === "2026-10-04,2026-10-05,2026-10-06,2026-10-07,2026-10-08", seen.join());
}

// ---------- retention + resilience ----------
{
  const db = makeDb();
  nextId = 1;
  for (let i = 0; i < 4; i++) addPlayer(db, { activeMs: T0 + 10 * DAY });
  let blow = false;
  const arena = createArena({ ...db, waitForFirstSnapshot: false, buildSetup: fakeBuild, runner: (a, b) => { if (blow) throw new Error("boom"); return fakeRunner(a, b); } });
  const errSpy = console.error; console.error = () => {};
  arena.tick(T0, { limit: 1000 });
  blow = true;
  arena.tick(T0 + DAY, { limit: 1000 });
  console.error = errSpy;
  check("a fight that throws is marked 'error' and doesn't wedge the day", db.get("SELECT status FROM arena_days WHERE day = '2026-10-06'").status === "done" && db.get("SELECT COUNT(*) n FROM arena_fights WHERE status = 'error'").n > 0);
  blow = false;
  for (let d = 2; d <= 6; d++) arena.tick(T0 + d * DAY, { limit: 1000 });
  const idleTick = arena.tick(T0 + 6 * DAY + H);
  check("replays older than 3 arena days are pruned", db.get("SELECT MIN(day) d FROM arena_fights").d >= "2026-10-08" && idleTick.idle, db.get("SELECT MIN(day) d FROM arena_fights").d);
  check("...but ratings and records stay", db.get("SELECT COUNT(*) n FROM arena_ratings").n === 4);
}

// ---------- team check at the snapshot, history, leaderboard, replays ----------
{
  const db = makeDb();
  nextId = 1;
  const ids = Array.from({ length: 6 }, () => addPlayer(db, { activeMs: T0 }));
  const badId = ids[0];
  const arena = createArena({
    ...db, waitForFirstSnapshot: false, buildSetup: fakeBuild, runner: fakeRunner,
    validate: (setup) => (setup[0].strength === badId ? { ok: false, problem: "cant_kill" } : { ok: true, problem: null }),
  });
  arena.tick(T0, { limit: 1000 });
  check("a team that fails the check is left out of the day", db.get("SELECT COUNT(*) n FROM arena_snapshots WHERE user_id = ?", [badId]).n === 0 && db.get("SELECT COUNT(*) n FROM arena_fights WHERE a_user_id = ? OR b_user_id = ?", [badId, badId]).n === 0);
  const st = arena.status(badId, T0);
  check("...and the player can see why", st.lastCheck && st.lastCheck.ok === false && st.lastCheck.problem === "cant_kill", JSON.stringify(st.lastCheck));
  check("status shows the entered team and a countdown to the next snapshot", st.teamId === 1 && st.nextSnapshotMs === Date.parse("2026-10-06T04:00:00Z"), JSON.stringify(st));
  check("a passing team's check is recorded as ok", arena.status(ids[1], T0).lastCheck.ok === true);

  const strong = ids[5], weak = ids[1];
  const hs = arena.history(strong);
  check("history lists the player's own fights with opponent names", hs.length === 4 && hs.every((h) => /^p\d+$/.test(h.opponent)), JSON.stringify(hs));
  check("the strongest team won every fight, each worth a positive rating change", hs.every((h) => h.result === "win" && h.ratingChange > 0), JSON.stringify(hs));
  check("the weakest remaining team lost every fight, each worth a negative change", arena.history(weak).every((h) => h.result === "loss" && h.ratingChange < 0));
  const f = db.get("SELECT delta_a, delta_b FROM arena_fights LIMIT 1");
  check("a fight's two rating changes are equal and opposite", Math.abs(f.delta_a + f.delta_b) < 1e-9 && f.delta_a !== 0);
  const startingDelta = arena.history(strong).reduce((s, h) => s + h.ratingChange, 0);
  check("a day's per-fight changes add up to the day's rating move", Math.abs(db.get("SELECT rating FROM arena_ratings WHERE user_id = ?", [strong]).rating - 1000 - startingDelta) < 0.5);

  const lb = arena.leaderboard(weak, 2);
  check("the leaderboard is rating-descending with ranks", lb.top.length === 2 && lb.top[0].userId === strong && lb.top[0].rank === 1 && lb.top[0].rating >= lb.top[1].rating);
  check("a player outside the top still gets their own rank", lb.me && lb.me.userId === weak && lb.me.rank > 2, JSON.stringify(lb.me));
  check("a player with no rating gets no row", arena.leaderboard(badId, 2).me === null);

  const fight = db.get("SELECT id, a_user_id, b_user_id FROM arena_fights LIMIT 1");
  const asA = arena.replayLean(fight.a_user_id, fight.id), asB = arena.replayLean(fight.b_user_id, fight.id);
  check("a fight's replay is oriented so the viewer is always the left side", asA.leftName === `p${fight.a_user_id}` && asB.leftName === `p${fight.b_user_id}` && asA.winner !== asB.winner);
  check("someone else's fight can't be opened", arena.replayLean(badId, fight.id) === null);
}

// ---------- a time budget clears a big day in one tick; opponent detail; results notification ----------
{
  const db = makeDb();
  nextId = 1;
  const ids = Array.from({ length: 24 }, () => addPlayer(db, { activeMs: T0 }));
  const arena = createArena({ ...db, waitForFirstSnapshot: false, buildSetup: fakeBuild, runner: fakeRunner });
  const one = arena.tick(T0, { budgetMs: 1000 });
  check("with a time budget, a whole day (240 fights) is cleared in a single tick", one.finished === true && one.fought >= 240, JSON.stringify(one));

  const strong = ids[ids.length - 1];
  const h = arena.history(strong)[0];
  check("a fight in the list carries the opponent's rating (as the day began) and both teams", h.opponentRating === 1000 && h.yourTeam.join() === "Slash" && h.opponentTeam.join() === "Slash", JSON.stringify(h));

  const res = arena.resultsFor(strong);
  check("a player in a finished day has results to look at: record and rating change", res && res.day === "2026-10-05" && res.wins === 20 && res.losses === 0 && res.ratingChange > 0, JSON.stringify(res));
  check("someone who wasn't in the day has none", arena.resultsFor(999) === null);
  arena.markSeen(strong, "2026-10-05");
  check("looking at them clears the notification", arena.resultsFor(strong) === null);
  arena.markSeen(strong, "2026-10-01");
  check("an older 'seen' day never un-sees a newer one", db.get("SELECT day FROM arena_seen WHERE user_id = ?", [strong]).day === "2026-10-05");
  arena.tick(T0 + DAY, { budgetMs: 1000 });
  check("the next finished day is new results again", arena.resultsFor(strong) && arena.resultsFor(strong).day === "2026-10-06");
}

// ---------- the very first run waits for the next lock-in ----------
{
  const db = makeDb();
  nextId = 1;
  for (let i = 0; i < 4; i++) addPlayer(db, { activeMs: T0 + 3 * DAY });
  const arena = createArena({ ...db, buildSetup: fakeBuild, runner: fakeRunner }); // default: wait for the first snapshot
  const first = arena.tick(T0, { limit: 1000 });
  check("the first tick ever only records when the Arena was first seen, and runs nothing", first.idle && first.waiting && db.get("SELECT COUNT(*) n FROM arena_days").n === 0 && !!db.get("SELECT value FROM arena_meta WHERE key = 'launch_ms'"));
  check("later the same arena day it is still waiting (that day's lock-in had already passed)", arena.tick(T0 + 10 * H, { limit: 1000 }).waiting === true && db.get("SELECT COUNT(*) n FROM arena_days").n === 0);
  const rep0 = arena.adminReport(T0 + 10 * H);
  check("the admin report says it's waiting, and when its first day will run", rep0.firstRun.waiting && rep0.firstRun.firstDayAt === "2026-10-06T04:00:00.000Z" && rep0.firstRun.launchedAt === new Date(T0).toISOString(), JSON.stringify(rep0.firstRun));
  const ran = arena.tick(T0 + DAY, { limit: 1000 });
  check("at the next lock-in the first day starts", ran.day === "2026-10-06" && ran.finished, JSON.stringify(ran));
  const again = arena.tick(T0 + DAY + H);
  check("from then on it is an ordinary arena (nothing more to run the same day)", again.idle && !again.waiting);
}

// ---------- players who miss out are told why, and the admin sees the counts ----------
{
  const db = makeDb();
  nextId = 1;
  const ok1 = addPlayer(db, { activeMs: T0 }), ok2 = addPlayer(db, { activeMs: T0 });
  const idle = addPlayer(db, { activeMs: T0 - 40 * H });
  const arena = createArena({ ...db, waitForFirstSnapshot: false, buildSetup: fakeBuild, runner: fakeRunner,
    validate: (setup) => (setup[0].strength === ok2 ? { ok: false, problem: "cant_kill" } : { ok: true, problem: null }) });
  arena.tick(T0, { limit: 1000 });
  const st = arena.status(idle, T0);
  check("an entered player who was away too long is recorded as skipped for that day, with the reason", st.lastCheck.ok === false && st.lastCheck.problem === "idle" && st.lastCheck.day === "2026-10-05", JSON.stringify(st.lastCheck));
  check("a player whose team failed validation is recorded with that reason", arena.status(ok2, T0).lastCheck.problem === "cant_kill");
  check("the one eligible, valid player was entered (nobody to fight, but entered)", arena.status(ok1, T0).lastCheck.ok === true);
  const rep = arena.adminReport(T0);
  const d = rep.days[0];
  check("the admin report counts who was left out, by reason", d.entrants === 1 && d.skipped.idle === 1 && d.skipped.cant_kill === 1, JSON.stringify(d));
  check("...and shows entries, eligible-now and a rating summary", rep.entries === 3 && typeof rep.eligibleNow === "number" && rep.ratings.count >= 0 && rep.nextSnapshotAt === "2026-10-06T04:00:00.000Z");
}

// ---------- the real battle engine ----------
{
  const db = makeDb();
  nextId = 1;
  const CLASSES = [["Magic", "Water"], ["Melee", "Slash"], ["Ranged", "Bow"], ["Melee", "Smash"]];
  for (let i = 0; i < 6; i++) addPlayer(db);
  const real = (uid) => { const [cls, aff] = CLASSES[uid % CLASSES.length]; return [{ cls, aff, boots: "Fast", slot3: null, slot4: null, special: null, level: 10 + uid }]; };
  const arena = createArena({ ...db, waitForFirstSnapshot: false, buildSetup: real });
  const r = arena.tick(T0, { limit: 1000 });
  check("a day of REAL fights finishes with no errors", r.finished && r.errors === 0, JSON.stringify(r));
  const row = db.get("SELECT turn_log_json FROM arena_fights WHERE status = 'done' LIMIT 1");
  const lean = JSON.parse(row.turn_log_json);
  check("the stored replay record has the lean shape (starting fighters + action log + rules)", !!lean.startTeamL && Array.isArray(lean.actionLog) && lean.actionLog.length > 0 && lean.rules >= 1);
  const lvlGap = JSON.stringify(lean.startTeamL).includes('"fairFight":true') && JSON.stringify(lean.startTeamR).includes('"fairFight":true');
  check("every fighter in a stored fight is under Fair Fight", lvlGap);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
