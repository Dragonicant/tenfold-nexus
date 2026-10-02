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

// waitForFirstSnapshot: the very first time the Arena ever runs, hold off until the next lock-in after it was first seen
// (recorded in arena_meta), rather than starting a day the moment the server comes up. Nothing is hardcoded: the
// launch moment is simply whenever the first tick happened. Tests that want a day to start at once turn it off.
function createArena({ get, all, run, transaction, buildSetup, runner = league.runFight, validate = validateArenaTeam, waitForFirstSnapshot = true }) {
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

  // Why an entered account isn't in today's arena, or null if it is eligible: 'guest', 'tier', or 'idle' (out of offline time).
  function ineligibleReason(r, nowMs) {
    if (r.is_guest) return "guest";
    if (r.tier < league.ARENA_MIN_TIER) return "tier";
    return league.eligibleIds([{ id: r.id, lastActiveMs: r.last_active_at ? Date.parse(r.last_active_at) : null, hasTeam: true }], nowMs).length ? null : "idle";
  }

  // Freezes teams and writes the day's fixtures. An entrant that is ineligible (away too long), or whose team is
  // empty/missing or fails the team check, is left out of the day -- and told why (arena_checks), with the day's
  // counts per reason kept for the admin panel.
  function startDay(day, nowMs) {
    transaction(() => {
      const entries = [];
      const skipped = {};
      const skip = (userId, problem) => { recordCheck(userId, day, { ok: false, problem }, nowMs); skipped[problem] = (skipped[problem] || 0) + 1; };
      for (const r of all("SELECT u.id, u.last_active_at, u.tier, u.is_guest, e.team_id FROM arena_entries e JOIN users u ON u.id = e.user_id ORDER BY u.id")) {
        const why = ineligibleReason(r, nowMs);
        if (why) { skip(r.id, why); continue; }
        const setup = buildSetup(r.id, r.team_id) || [];
        const verdict = validate(setup);
        if (!verdict.ok) { skip(r.id, verdict.problem); continue; }
        recordCheck(r.id, day, verdict, nowMs);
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
      run("INSERT INTO arena_days (day, status, entrants, started_at, skipped_json) VALUES (?, 'running', ?, ?, ?)", [day, entries.length, new Date(nowMs).toISOString(), JSON.stringify(skipped)]);
    });
  }

  // Fights up to `limit` pending fixtures. A fight that throws is marked 'error' (left out of the
  // ratings) so one bad record can never wedge the day.
  function workDay(day, limit, budgetMs = null) {
    const setups = new Map();
    const setupOf = (uid) => {
      if (!setups.has(uid)) setups.set(uid, JSON.parse(get("SELECT setup_json FROM arena_snapshots WHERE day = ? AND user_id = ?", [day, uid]).setup_json));
      return setups.get(uid);
    };
    const nameOf = (uid) => (get("SELECT username FROM users WHERE id = ?", [uid]) || {}).username || `Player ${uid}`;
    const started = Date.now();
    let fought = 0, errors = 0;
    // `limit` caps the number of fights; `budgetMs`, when given, instead keeps going in small batches until that much
    // time has been spent (a real fight takes a fraction of a millisecond, so a short budget clears hundreds of fights
    // per tick without ever holding up the server for long).
    while (fought < limit && (budgetMs === null || Date.now() - started < budgetMs)) {
      const pending = all("SELECT id, a_user_id, b_user_id FROM arena_fights WHERE day = ? AND status = 'pending' ORDER BY id LIMIT ?", [day, Math.min(25, limit - fought)]);
      if (!pending.length) break;
      for (const f of pending) {
        fought++;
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
    }
    return { fought, errors };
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
  function tick(nowMs = Date.now(), { limit = 25, budgetMs = null } = {}) {
    let open = get("SELECT day FROM arena_days WHERE status = 'running' ORDER BY day LIMIT 1");
    if (!open) {
      const last = get("SELECT MAX(day) AS day FROM arena_days").day;
      if (!last && waitForFirstSnapshot) {
        const launch = get("SELECT value FROM arena_meta WHERE key = 'launch_ms'");
        if (!launch) { run("INSERT INTO arena_meta (key, value) VALUES ('launch_ms', ?)", [String(nowMs)]); return { idle: true, waiting: true }; }
        // The most recent lock-in already happened before the Arena was first seen: wait for the next one.
        if (league.snapshotMsOf(league.arenaDayOf(nowMs)) < Number(launch.value)) return { idle: true, waiting: true };
      }
      const due = league.daysDue(last, nowMs);
      if (!due.length) { prune(nowMs); return { idle: true }; }
      startDay(due[0], nowMs);
      open = { day: due[0] };
    }
    const worked = workDay(open.day, budgetMs === null ? limit : Infinity, budgetMs);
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
    const sides = (json) => { try { return JSON.parse(json).map((f) => f.aff); } catch { return []; } };
    return all(
      `SELECT f.id, f.day, f.winner, f.a_user_id, f.b_user_id, f.delta_a, f.delta_b, ua.username AS a_name, ub.username AS b_name,
              sa.rating AS a_rating, sa.setup_json AS a_setup, sb.rating AS b_rating, sb.setup_json AS b_setup
       FROM arena_fights f JOIN users ua ON ua.id = f.a_user_id JOIN users ub ON ub.id = f.b_user_id
       LEFT JOIN arena_snapshots sa ON sa.day = f.day AND sa.user_id = f.a_user_id
       LEFT JOIN arena_snapshots sb ON sb.day = f.day AND sb.user_id = f.b_user_id
       WHERE (f.a_user_id = ? OR f.b_user_id = ?) AND f.status = 'done' ORDER BY f.id DESC LIMIT ?`, [userId, userId, limit]
    ).map((f) => {
      const mineIsA = f.a_user_id === userId;
      const won = f.winner === "draw" ? "draw" : (f.winner === "L") === mineIsA ? "win" : "loss";
      const delta = mineIsA ? f.delta_a : f.delta_b;
      const oppRating = mineIsA ? f.b_rating : f.a_rating;
      return {
        id: f.id, day: f.day, opponent: mineIsA ? f.b_name : f.a_name, result: won, ratingChange: delta === null ? null : Math.round(delta * 10) / 10,
        // The opponent's rating when the day began, and both teams as lists of affinities (the frozen teams: levels
        // play no part in the Arena, so they aren't listed).
        opponentRating: oppRating === null || oppRating === undefined ? null : Math.round(oppRating),
        yourTeam: sides(mineIsA ? f.a_setup : f.b_setup), opponentTeam: sides(mineIsA ? f.b_setup : f.a_setup),
      };
    });
  }

  // ---- results notification: has a day finished that this player was in, that they haven't looked at yet? ----
  function resultsFor(userId) {
    const day = (get("SELECT day FROM arena_days WHERE status = 'done' ORDER BY day DESC LIMIT 1") || {}).day;
    if (!day) return null;
    if (!get("SELECT 1 AS ok FROM arena_snapshots WHERE day = ? AND user_id = ?", [day, userId])) return null;
    const seen = get("SELECT day FROM arena_seen WHERE user_id = ?", [userId]);
    if (seen && seen.day >= day) return null;
    const fights = all("SELECT winner, a_user_id, delta_a, delta_b FROM arena_fights WHERE day = ? AND status = 'done' AND (a_user_id = ? OR b_user_id = ?)", [day, userId, userId]);
    let wins = 0, losses = 0, draws = 0, change = 0;
    for (const f of fights) {
      const mineIsA = f.a_user_id === userId;
      if (f.winner === "draw") draws++; else if ((f.winner === "L") === mineIsA) wins++; else losses++;
      change += (mineIsA ? f.delta_a : f.delta_b) || 0;
    }
    return { day, wins, losses, draws, ratingChange: Math.round(change * 10) / 10 };
  }
  // The player has opened their results up to and including `day`.
  function markSeen(userId, day) {
    run("INSERT INTO arena_seen (user_id, day) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET day = MAX(day, excluded.day)", [userId, day]);
  }

  // One stored fight as its lean record (battles.turn_log_json shape), oriented so the viewer is
  // always "L" -- or null if it isn't theirs / was pruned.
  function replayLean(userId, fightId) {
    const f = get("SELECT a_user_id, b_user_id, turn_log_json FROM arena_fights WHERE id = ? AND status = 'done' AND (a_user_id = ? OR b_user_id = ?)", [fightId, userId, userId]);
    if (!f || !f.turn_log_json) return null;
    const lean = JSON.parse(f.turn_log_json);
    return f.a_user_id === userId ? lean : mirrorLean(lean);
  }

  // What the admin panel shows: the first-run state, recent days with their fight counts and who was left out
  // (and why), current entries, and the shape of the ratings. Names appear here, in the admin panel only.
  function adminReport(nowMs = Date.now()) {
    const launch = get("SELECT value FROM arena_meta WHERE key = 'launch_ms'");
    const days = all("SELECT * FROM arena_days ORDER BY day DESC LIMIT 7").map((d) => {
      const counts = Object.fromEntries(all("SELECT status, COUNT(*) AS n FROM arena_fights WHERE day = ? GROUP BY status", [d.day]).map((r) => [r.status, r.n]));
      const total = (counts.done || 0) + (counts.pending || 0) + (counts.error || 0);
      return {
        day: d.day, status: d.status, entrants: d.entrants, startedAt: d.started_at, finishedAt: d.finished_at,
        skipped: JSON.parse(d.skipped_json || "{}"),
        fights: total ? { done: counts.done || 0, pending: counts.pending || 0, error: counts.error || 0 } : null, // null once the replays are pruned
      };
    });
    const ratings = all("SELECT r.user_id AS userId, u.username, r.rating, r.wins, r.losses, r.draws FROM arena_ratings r JOIN users u ON u.id = r.user_id ORDER BY r.rating DESC, r.user_id");
    const sorted = ratings.map((r) => r.rating);
    const median = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null;
    const lastDone = days.find((d) => d.status === "done" && d.fights);
    const drawRate = lastDone ? (() => { const r = get("SELECT SUM(winner = 'draw') AS d, COUNT(*) AS n FROM arena_fights WHERE day = ? AND status = 'done'", [lastDone.day]); return r.n ? Math.round((r.d / r.n) * 1000) / 10 : null; })() : null;
    return {
      firstRun: { launchedAt: launch ? new Date(Number(launch.value)).toISOString() : null, waiting: !days.length, firstDayAt: launch && !days.length ? new Date(league.nextSnapshotMs(Number(launch.value))).toISOString() : null },
      nextSnapshotAt: new Date(league.nextSnapshotMs(nowMs)).toISOString(),
      entries: get("SELECT COUNT(*) AS n FROM arena_entries").n,
      eligibleNow: eligibleEntrants(nowMs).length,
      days,
      ratings: { count: ratings.length, max: sorted[0] ?? null, median, min: sorted[sorted.length - 1] ?? null, top: ratings.slice(0, 5) },
      drawRatePct: drawRate,
    };
  }

  return { resultsFor, markSeen, adminReport, tick, startDay, workDay, finishDay, prune, eligibleEntrants, standings, checkTeam, leaderboard, status, history, replayLean };
}

module.exports = { createArena };
