// The database side of the automation signals (scoring is game/automationScore.js). Counts each
// account's player-initiated actions per UTC day in memory and writes them out in batches, so an
// action costs no database write of its own. Informational only: nothing here blocks, slows or
// penalises anyone.
const score = require("./game/automationScore.js");

const RETENTION_DAYS = 30;

function createAutomation({ run, get, all, transaction }) {
  const pending = new Map(); // `${userId}|${day}` -> counters not yet written
  const lastAction = new Map(); // userId -> ms of the previous action, for gap timing

  const freshDay = () => ({ hours: 0, actions: 0, gap_n: 0, gap_sum: 0, gap_sumsq: 0, fast_gaps: 0, cats: {} });

  // Called after a request finishes. Cheap: a couple of map lookups.
  function note(userId, method, path, nowMs = Date.now()) {
    const cat = score.categorize(method, path);
    if (!cat) return;
    const day = new Date(nowMs).toISOString().slice(0, 10);
    const key = `${userId}|${day}`;
    let d = pending.get(key);
    if (!d) { d = freshDay(); pending.set(key, d); }
    d.hours |= 1 << new Date(nowMs).getUTCHours();
    d.actions++;
    d.cats[cat] = (d.cats[cat] || 0) + 1;
    const prev = lastAction.get(userId);
    if (prev !== undefined) {
      const gap = (nowMs - prev) / 1000;
      if (gap >= 0 && gap <= score.BURST_GAP_MAX_S) {
        d.gap_n++; d.gap_sum += gap; d.gap_sumsq += gap * gap;
        if (gap < score.FAST_GAP_S) d.fast_gaps++;
      }
    }
    lastAction.set(userId, nowMs);
    if (lastAction.size > 5000) { // a few thousand accounts at most are ever active at once; bound it anyway
      const oldest = [...lastAction.entries()].sort((a, b) => a[1] - b[1]).slice(0, 1000);
      for (const [id] of oldest) lastAction.delete(id);
    }
  }

  // Writes everything counted so far. Safe to call any time (a no-op when nothing is pending).
  function flush() {
    if (!pending.size) return 0;
    const batch = [...pending.entries()];
    pending.clear();
    transaction(() => {
      for (const [key, d] of batch) {
        const [userId, day] = key.split("|");
        // The account may have been deleted since it acted -- don't resurrect a row for it.
        if (!get("SELECT 1 AS ok FROM users WHERE id = ?", [Number(userId)])) continue;
        const existing = get("SELECT cats_json FROM automation_days WHERE user_id = ? AND day = ?", [Number(userId), day]);
        const cats = existing ? JSON.parse(existing.cats_json || "{}") : {};
        for (const [c, n] of Object.entries(d.cats)) cats[c] = (cats[c] || 0) + n;
        run(
          `INSERT INTO automation_days (user_id, day, hours, actions, gap_n, gap_sum, gap_sumsq, fast_gaps, cats_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, day) DO UPDATE SET hours = hours | excluded.hours, actions = actions + excluded.actions,
             gap_n = gap_n + excluded.gap_n, gap_sum = gap_sum + excluded.gap_sum, gap_sumsq = gap_sumsq + excluded.gap_sumsq,
             fast_gaps = fast_gaps + excluded.fast_gaps, cats_json = excluded.cats_json`,
          [Number(userId), day, d.hours, d.actions, d.gap_n, d.gap_sum, d.gap_sumsq, d.fast_gaps, JSON.stringify(cats)]);
      }
    });
    return batch.length;
  }

  function prune(nowMs = Date.now()) {
    const cutoff = new Date(nowMs - RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
    run("DELETE FROM automation_days WHERE day < ?", [cutoff]);
  }

  // Every account's assessment over the last WINDOW_DAYS days, highest score first. `names` is filled in
  // by the caller only where it's allowed to (the admin panel; never the downloadable health report).
  function assessAll(nowMs = Date.now()) {
    flush();
    const since = new Date(nowMs - (score.WINDOW_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
    const rows = all("SELECT * FROM automation_days WHERE day >= ? ORDER BY user_id, day", [since]);
    const byUser = new Map();
    for (const r of rows) {
      if (!byUser.has(r.user_id)) byUser.set(r.user_id, []);
      byUser.get(r.user_id).push({ ...r, cats: JSON.parse(r.cats_json || "{}") });
    }
    const out = [];
    for (const [userId, days] of byUser) {
      const a = score.assessAccount(days);
      const cats = {};
      for (const d of days) for (const [c, n] of Object.entries(d.cats)) cats[c] = (cats[c] || 0) + n;
      out.push({ userId, ...a, cats, actions: days.reduce((s, d) => s + d.actions, 0) });
    }
    return out.sort((a, b) => b.score - a.score || a.userId - b.userId);
  }

  // The share of each kind of action, among flagged accounts and among everyone -- which loop the
  // flagged players are skipping, next to what everyone else does. This is the part meant to drive design.
  function mix(assessments) {
    const share = (list) => {
      const total = {};
      let sum = 0;
      for (const a of list) for (const [c, n] of Object.entries(a.cats)) { total[c] = (total[c] || 0) + n; sum += n; }
      return Object.fromEntries(Object.entries(total).sort((x, y) => y[1] - x[1]).map(([c, n]) => [c, sum ? Math.round((n / sum) * 1000) / 10 : 0]));
    };
    return { flagged: share(assessments.filter((a) => a.flagged)), everyone: share(assessments) };
  }

  // What the admin panel shows. `nameOf(userId)` supplies a display name (admin panel only).
  function report(nowMs = Date.now(), nameOf = null) {
    const all_ = assessAll(nowMs);
    const watch = all_.filter((a) => a.score >= score.WATCH_SCORE || a.flagged);
    return {
      thresholds: { flagDayScore: score.FLAG_DAY_SCORE, flagDaysNeeded: score.FLAG_DAYS_NEEDED, windowDays: score.WINDOW_DAYS, watchScore: score.WATCH_SCORE },
      accountsTracked: all_.length,
      flaggedCount: all_.filter((a) => a.flagged).length,
      mix: mix(all_),
      accounts: watch.slice(0, 50).map((a) => ({ ...a, username: nameOf ? nameOf(a.userId) : undefined })),
    };
  }

  return { note, flush, prune, assessAll, report, mix, _pending: pending };
}

module.exports = { createAutomation, RETENTION_DAYS };
