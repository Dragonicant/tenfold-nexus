// The daily arena's database side (the pure scheduling/rating logic is game/pvpLeague.js).
//
// One day's life: at the UTC snapshot hour every eligible entrant's team is FROZEN with their
// rating (arena_snapshots), all of the day's fixtures are written at once (arena_fights, status
// 'pending'), and then `tick` works through them a few at a time whenever the server has spare
// moments. When the last fight is done the day's ratings are applied in one go. A day is never
// skipped -- if the server was down across snapshots, each missed day is run in order -- and only
// one day is open at a time (the next day's starting ratings need this one's results).
//
// Everything the server owns is injected, so tests can drive this against an in-memory database
// with a fake clock: createArena({ get, all, run, transaction, buildSetup }).
const league = require("./game/pvpLeague.js");
const { CURRENT_RULES } = require("./game/scenario.js");
const { validateArenaTeam } = require("./game/arenaValidation.js");

// The same fight, seen from the other side: used to show a fight to its "R" player as theirs.
const flip = (side) => (side === "L" ? "R" : side === "R" ? "L" : side);
function mirrorLean(lean) {
  return {
    ...lean, title: `${lean.rightName} vs ${lean.leftName}`, leftName: lean.rightName, rightName: lean.leftName, winner: flip(lean.winner),
    startTeamL: lean.startTeamR, startActiveL: lean.startActiveR, startTeamR: lean.startTeamL, startActiveR: lean.startActiveL,
    actionLog: lean.actionLog.map((e) => ({ a: e.b, b: e.a, first: flip(e.first), switchL: e.switchR, switchR: e.switchL })),
  };
}

function createArena({ get, all, run, transaction, buildSetup, runner = league.runFight, validate = validateArenaTeam }) {
  const ratingOf = (userId) => {
    const r = get("SELECT rating FROM arena_ratings WHERE user_id = ?", [userId]);
    return r ? r.rating : league.START_RATING;
  };

  // Accounts in today's arena: entered, a real account at the tier gate, and with offline time left.
  function eligibleEntrants(nowMs) {
    const rows = all(
      `SELECT u.id, u.last_active_at, e.team_id FROM arena_entries e JOIN users u ON u.id = e.user_id
       WHERE u.tier >= ? AND u.is_guest = 0`, [league.ARENA_MIN_TIER]);
    const ok = new Set(league.eligibleIds(
      rows.map((r) => ({ id: r.id, lastActiveMs: r.last_active_at ? Date.parse(r.last_active_at) : null, hasTeam: true })), nowMs));
    return rows.filter((r) => ok.has(r.id));
  }

  const recordCheck = (userId, day, result, nowMs) => run(
    `INSERT INTO arena_checks (user_id, day, ok, problem, checked_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET day = excluded.day, ok = excluded.ok, problem = excluded.problem, checked_at = excluded.checked_at`,
    [userId, day, result.ok ? 1 : 0, result.problem || null, new Date(nowMs).toISOString()]);

  // A player's own "test my team": the same check the snapshot makes, on the team as it is right now.
  function checkTeam(userId, teamId, nowMs = Date.now()) {
    const setup = buildSetup(userId, teamId);
    const result = validate(setup || []);
    recordCheck(userId, null, result, nowMs);
    return result;
  }

  // Freezes teams and writes the day's fixtures. An entrant whose team is empty/missing, or fails
  // the team check, is left out of the day (and told why -- arena_checks).
  function startDay(day, nowMs) {
    transaction(() => {
      const entries = [];
      for (const r of eligibleEntrants(nowMs)) {
        const setup = buildSetup(r.id, r.team_id) || [];
        const verdict = validate(setup);
        recordCheck(r.id, day, verdict, nowMs);
        if (!verdict.ok) continue;
        const rating = ratingOf(r.id);
        run("INSERT INTO arena_snapshots (day, user_id, rating, setup_json) VALUES (?, ?, ?, ?)", [day, r.id, rating, JSON.stringify(setup)]);
        entries.push({ id: r.id, rating });
      }
      const { pairs } = league.scheduleDay(entries);
      for (const [x, y] of pairs) {
        // Which side is "L" is a coin flip, so nobody always gets the same seat.
        const [a, b] = Math.random() < 0.5 ? [x, y] : [y, x];
        run("INSERT INTO arena_fights (day, a_user_id, b_user_id) VALUES (?, ?, ?)", [day, a, b]);
      }
      run("INSERT INTO arena_days (day, status, entrants, started_at) VALUES (?, 'running', ?, ?)", [day, entries.length, new Date(nowMs).toISOString()]);
    });
  }

  // Fights up to `limit` pending fixtures. A fight that throws is marked 'error' (left out of the
  // ratings) so one bad record can never wedge the day.
  function workDay(day, limit) {
    const pending = all("SELECT id, a_user_id, b_user_id FROM arena_fights WHERE day = ? AND status = 'pending' ORDER BY id LIMIT ?", [day, limit]);
    const setups = new Map();
    const setupOf = (uid) => {
      if (!setups.has(uid)) setups.set(uid, JSON.parse(get("SELECT setup_json FROM arena_snapshots WHERE day = ? AND user_id = ?", [day, uid]).setup_json));
      return setups.get(uid);
    };
    const nameOf = (uid) => (get("SELECT username FROM users WHERE id = ?", [uid]) || {}).username || `Player ${uid}`;
    let errors = 0;
    for (const f of pending) {
      try {
        const result = runner(setupOf(f.a_user_id), setupOf(f.b_user_id));
        const leftName = nameOf(f.a_user_id), rightName = nameOf(f.b_user_id);
        const lean = {
          title: `${leftName} vs ${rightName}`, leftName, rightName, winner: result.winner,
          startTeamL: result.startTeamL, startActiveL: result.startActiveL,
          startTeamR: result.startTeamR, startActiveR: result.startActiveR,
          actionLog: result.actionLog, rules: CURRENT_RULES,
        };
        run("UPDATE arena_fights SET status = 'done', winner = ?, turn_log_json = ? WHERE id = ?", [result.winner, JSON.stringify(lean), f.id]);
      } catch (e) {
        errors++;
        console.error("[arena] fight failed:", e);
        run("UPDATE arena_fights SET status = 'error' WHERE id = ?", [f.id]);
      }
    }
    return { fought: pending.length, errors };
  }

  // Applies the day's ratings and records, all from the frozen start-of-day ratings.
  function finishDay(day, nowMs) {
    transaction(() => {
      const snaps = all("SELECT user_id, rating FROM arena_snapshots WHERE day = ?", [day]);
      const start = new Map(snaps.map((s) => [s.user_id, s.rating]));
      const fights = all("SELECT id, a_user_id, b_user_id, winner FROM arena_fights WHERE day = ? AND status = 'done'", [day]);
      const results = fights.map((f) => ({ a: f.a_user_id, b: f.b_user_id, winner: f.winner === "L" ? f.a_user_id : f.winner === "R" ? f.b_user_id : null }));
      const next = league.applyRatings(start, results);
      for (const f of fights) {
        const sa = f.winner === "L" ? 1 : f.winner === "R" ? 0 : 0.5;
        const d = league.matchDelta(start.get(f.a_user_id), start.get(f.b_user_id), sa);
        run("UPDATE arena_fights SET delta_a = ?, delta_b = ? WHERE id = ?", [d, -d, f.id]);
      }
      const tally = league.tallyResults(new Map(), results);
      for (const [uid, rating] of next) {
        const t = tally.get(uid) || { wins: 0, losses: 0, draws: 0 };
        run(
          `INSERT INTO arena_ratings (user_id, rating, wins, losses, draws) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET rating = excluded.rating, wins = wins + excluded.wins, losses = losses + excluded.losses, draws = draws + excluded.draws`,
          [uid, rating, t.wins, t.losses, t.draws]);
      }
      run("UPDATE arena_days SET status = 'done', finished_at = ? WHERE day = ?", [new Date(nowMs).toISOString(), day]);
    });
  }

  // Replays and frozen teams of days past the retention window are deleted (ratings and records stay).
  function prune(nowMs) {
    const cutoff = league.replayCutoffDay(nowMs);
    run("DELETE FROM arena_fights WHERE day < ?", [cutoff]);
    run("DELETE FROM arena_snapshots WHERE day < ?", [cutoff]);
  }

  // One slice of work. Call it from a timer; it does at most `limit` fights. Returns what happened.
  function tick(nowMs = Date.now(), { limit = 25 } = {}) {
    let open = get("SELECT day FROM arena_days WHERE status = 'running' ORDER BY day LIMIT 1");
    if (!open) {
      const last = get("SELECT MAX(day) AS day FROM arena_days").day;
      const due = league.daysDue(last, nowMs);
      if (!due.length) { prune(nowMs); return { idle: true }; }
      startDay(due[0], nowMs);
      open = { day: due[0] };
    }
    const worked = workDay(open.day, limit);
    const left = get("SELECT COUNT(*) n FROM arena_fights WHERE day = ? AND status = 'pending'", [open.day]).n;
    if (left === 0) finishDay(open.day, nowMs);
    return { day: open.day, ...worked, left, finished: left === 0 };
  }

  // The ladder: highest rating first. Players only -- no usernames beyond what the caller joins.
  function standings(limit = 100) {
    return all(
      `SELECT r.user_id AS userId, u.username, r.rating, r.wins, r.losses, r.draws FROM arena_ratings r
       JOIN users u ON u.id = r.user_id ORDER BY r.rating DESC, r.user_id LIMIT ?`, [limit]);
  }

  // ---- what the player-facing screens read ----

  // The ladder: top `limit` by rating, each with its rank; plus the viewer's own row (rank among
  // everyone) when they have one, so a player outside the top still sees where they stand.
  function leaderboard(viewerId, limit = 100) {
    const rows = standings(limit).map((r, i) => ({ ...r, rank: i + 1 }));
    let me = rows.find((r) => r.userId === viewerId) || null;
    if (!me && viewerId != null) {
      const mine = get("SELECT r.user_id AS userId, u.username, r.rating, r.wins, r.losses, r.draws FROM arena_ratings r JOIN users u ON u.id = r.user_id WHERE r.user_id = ?", [viewerId]);
      if (mine) {
        const ahead = get("SELECT COUNT(*) n FROM arena_ratings WHERE rating > ? OR (rating = ? AND user_id < ?)", [mine.rating, mine.rating, mine.userId]).n;
        me = { ...mine, rank: ahead + 1 };
      }
    }
    return { top: rows, me };
  }

  // Everything the Arena screen shows about one account.
  function status(userId, nowMs = Date.now()) {
    const entry = get("SELECT team_id FROM arena_entries WHERE user_id = ?", [userId]);
    const check = get("SELECT day, ok, problem, checked_at FROM arena_checks WHERE user_id = ?", [userId]);
    return {
      teamId: entry ? entry.team_id : null,
      nextSnapshotMs: league.nextSnapshotMs(nowMs),
      standing: leaderboard(userId, 0).me,
      lastCheck: check ? { day: check.day, ok: !!check.ok, problem: check.problem, checkedAt: check.checked_at } : null,
    };
  }

  // A player's own arena fights, newest first, each with who it was against, the result from THEIR
  // side and the rating change it was worth them. Rating change is null while the day is still open.
  function history(userId, limit = 200) {
    return all(
      `SELECT f.id, f.day, f.winner, f.a_user_id, f.b_user_id, f.delta_a, f.delta_b, ua.username AS a_name, ub.username AS b_name
       FROM arena_fights f JOIN users ua ON ua.id = f.a_user_id JOIN users ub ON ub.id = f.b_user_id
       WHERE (f.a_user_id = ? OR f.b_user_id = ?) AND f.status = 'done' ORDER BY f.id DESC LIMIT ?`, [userId, userId, limit]
    ).map((f) => {
      const mineIsA = f.a_user_id === userId;
      const won = f.winner === "draw" ? "draw" : (f.winner === "L") === mineIsA ? "win" : "loss";
      const delta = mineIsA ? f.delta_a : f.delta_b;
      return { id: f.id, day: f.day, opponent: mineIsA ? f.b_name : f.a_name, result: won, ratingChange: delta === null ? null : Math.round(delta * 10) / 10 };
    });
  }

  // One stored fight as its lean record (battles.turn_log_json shape), oriented so the viewer is
  // always "L" -- or null if it isn't theirs / was pruned.
  function replayLean(userId, fightId) {
    const f = get("SELECT a_user_id, b_user_id, turn_log_json FROM arena_fights WHERE id = ? AND status = 'done' AND (a_user_id = ? OR b_user_id = ?)", [fightId, userId, userId]);
    if (!f || !f.turn_log_json) return null;
    const lean = JSON.parse(f.turn_log_json);
    return f.a_user_id === userId ? lean : mirrorLean(lean);
  }

  return { tick, startDay, workDay, finishDay, prune, eligibleEntrants, standings, checkTeam, leaderboard, status, history, replayLean };
}

module.exports = { createArena };
