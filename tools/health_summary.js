#!/usr/bin/env node
// Summarizes a health report (the JSON the admin panel's "Download health report" button saves, GET /admin/health-report)
// into one screen: what to look at first, then freezes, memory, slow spots, errors, the Arena and players. Reads only
// the file -- never a server.
//
//   node tools/health_summary.js <tenfold-health-....json>
//
// "Unexplained" freezes are stretches where the whole server stopped and none of the time was SQL, garbage collection,
// offline catch-up or the Arena worker -- i.e. the machine (other programs, memory pressure, disk, antivirus).
"use strict";
const fs = require("fs");

const file = process.argv[2];
if (!file) { console.error("usage: node tools/health_summary.js <health-report.json>"); process.exit(1); }
const r = JSON.parse(fs.readFileSync(file, "utf8"));

const day = (t) => new Date(t).toISOString().slice(0, 10);
const hm = (t) => new Date(t).toISOString().slice(5, 16).replace("T", " ");
const sec = (ms) => `${(ms / 1000).toFixed(1)}s`;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const p = r.persisted || {};
const out = [], flags = [];
const say = (s = "") => out.push(s);

// ---- Freezes, by day (from the 7-day log) ----
const explained = (s) => (s.sqlMs || 0) + (s.gcMs || 0) + (s.catchupMs || 0) + (s.arenaMs || 0);
const stallDays = {};
for (const s of p.stalls || []) {
  const d = (stallDays[day(s.t)] ||= { all: 0, big: 0, unexplained: 0, max: 0, sql: 0, gc: 0, catchup: 0, arena: 0 });
  d.all++;
  d.max = Math.max(d.max, s.ms);
  if (s.ms < 1000) continue;
  d.big++;
  if (explained(s) < 0.2 * s.ms) d.unexplained++;
  d.sql += s.sqlMs || 0; d.gc += s.gcMs || 0; d.catchup += s.catchupMs || 0; d.arena += s.arenaMs || 0;
}
const days = Object.keys(stallDays).sort();
const bigHours = {};
for (const s of p.stalls || []) if (s.ms >= 1000) { const h = new Date(s.t).getUTCHours(); bigHours[h] = (bigHours[h] || 0) + 1; }

// ---- Memory: the process's resident memory per day; a low minimum vs the median means Windows trimmed it ----
const memDays = {};
for (const s of p.snapshots || []) (memDays[day(s.t)] ||= []).push(s.rssMb);

// ---- Flags: the things worth a look, worst first ----
const s5 = r.requests && r.requests.statusCounts ? r.requests.statusCounts["5xx"] : 0;
if (s5) flags.push(`${s5} server errors (5xx) since the last restart`);
if ((r.errors || []).length) flags.push(`${r.errors.length} unhandled route/timer errors in memory -- newest: ${r.errors[0].message || JSON.stringify(r.errors[0]).slice(0, 120)}`);
const recentClient = (p.clientErrors || []).filter((c) => c.t > Date.now() - 7 * 86_400_000);
if (recentClient.length) flags.push(`${recentClient.length} browser error report(s) in the last 7 days (see below)`);
if (days.length >= 2) {
  const last = days[days.length - 1], before = days.slice(0, -1).map((d) => stallDays[d].big);
  const base = median(before);
  if (stallDays[last].big > Math.max(5, 2 * base)) flags.push(`freezes over 1s: ${stallDays[last].big} on ${last} vs a median of ${base}/day before`);
}
const worst = (p.stalls || []).reduce((a, s) => (s.ms > (a ? a.ms : 0) ? s : a), null);
if (worst && worst.ms >= 10_000) flags.push(`longest freeze ${sec(worst.ms)} at ${hm(worst.t)} UTC (${explained(worst) < 0.2 * worst.ms ? "unexplained -- the machine" : `sql ${worst.sqlMs}ms, gc ${worst.gcMs}ms`})`);
const trimmed = Object.entries(memDays).sort().filter(([, xs]) => Math.min(...xs) < 0.4 * median(xs));
if (trimmed.length) {
  const [d, xs] = trimmed[trimmed.length - 1];
  flags.push(`server memory was trimmed on ${trimmed.length} of ${Object.keys(memDays).length} days (latest ${d}: down to ${Math.min(...xs)} MB, median ${median(xs)}) -- Windows paging the server out; freezes follow`);
}
if (r.arena && r.arena.days) {
  for (const d of r.arena.days) {
    if (d.fights && d.fights.error) flags.push(`Arena ${d.day}: ${d.fights.error} fight(s) errored`);
    if (d.status !== "done" && d.startedAt && Date.now() - Date.parse(d.startedAt) > 6 * 3600_000) flags.push(`Arena ${d.day} still "${d.status}" ${Math.round((Date.now() - Date.parse(d.startedAt)) / 3600_000)}h after it started`);
  }
}
const disk = (p.disk || []).filter((x) => x.ms >= 1000);
if (disk.length) flags.push(`${disk.length} disk probe(s) over 1s (worst ${sec(Math.max(...disk.map((x) => x.ms)))})`);

// ---- Print ----
const sv = r.server || {};
say(`Health report ${r.generatedAt} -- up ${((sv.uptimeSec || 0) / 86400).toFixed(1)} days since ${sv.startedAt} (${sv.env}, node ${sv.node})`);
if (r.players) say(`Players: ${r.players.total} accounts, ${r.players.active24h} active in 24h, ${r.players.active1h} in the last hour`);
if (r.requests) say(`Requests: ${r.requests.total} from players${r.requests.adminRequests != null ? ` + ${r.requests.adminRequests} admin` : ""}; 4xx ${r.requests.statusCounts["4xx"]}, 5xx ${s5}, rate-limited ${r.requests.rateLimited}`);
say();
say(flags.length ? "LOOK AT:" : "Nothing unusual.");
for (const f of flags) say(`  ! ${f}`);
say();
say("Freezes (whole server stopped) per day:  all / over 1s / unexplained / longest   [time inside sql, gc, catch-up, arena]");
for (const d of days) { const s = stallDays[d]; say(`  ${d}  ${String(s.all).padStart(4)} / ${String(s.big).padStart(3)} / ${String(s.unexplained).padStart(3)} / ${sec(s.max).padStart(6)}   [${sec(s.sql)}, ${sec(s.gc)}, ${sec(s.catchup)}, ${sec(s.arena)}]`); }
const hours = Object.entries(bigHours).sort((a, b) => b[1] - a[1]).slice(0, 4);
if (hours.length) say(`  Busiest UTC hours for freezes over 1s: ${hours.map(([h, n]) => `${String(h).padStart(2, "0")}:00 (${n})`).join(", ")}`);
say("Memory (server process, MB) per day:  lowest / median");
say(`  ${Object.entries(memDays).sort().map(([d, xs]) => `${d.slice(5)} ${Math.min(...xs)}/${median(xs)}`).join("   ")}`);
if (r.machine) say(`  Machine: ${r.machine.freeMemMb} of ${r.machine.totalMemMb} MB free when the report was taken`);
say();
const routes = (r.routes || []).filter((x) => x.slow).sort((a, b) => b.slow - a.slow).slice(0, 6);
if (routes.length) { say("Routes with slow requests (count / avg / worst):"); for (const x of routes) say(`  ${x.route.padEnd(34)} ${String(x.slow).padStart(3)} slow of ${x.count}, avg ${x.avgMs}ms, worst ${x.maxMs}ms`); }
const sqlTop = ((r.sql || {}).topStatementsByTotalTime || []).slice(0, 4);
if (sqlTop.length) { say("SQL by total time:"); for (const q of sqlTop) say(`  ${String(Math.round(q.totalMs / 1000)).padStart(4)}s  ${q.calls} calls, avg ${q.avgMs}ms, worst ${q.maxMs}ms  ${q.sql.slice(0, 70)}`); }
if (recentClient.length) {
  say("Browser errors (last 7 days):");
  for (const c of recentClient.slice(0, 5)) say(`  ${hm(c.t)} user ${c.userId || "-"}: ${c.message} (${(c.stack || "").split("\n")[1] ? c.stack.split("\n")[1].trim() : c.source})`);
}
if (r.arena) {
  const a = r.arena;
  say();
  say(`Arena: ${a.entries} entered, ${a.eligibleNow} eligible now; ratings ${a.ratings.count} players, ${Math.round(a.ratings.min)}-${Math.round(a.ratings.max)} (median ${Math.round(a.ratings.median)}); draw rate ${a.drawRatePct ?? "-"}%; worker ${sec(a.workerMsSinceStart || 0)} since start`);
  for (const d of a.days || []) {
    const skipped = Object.entries(d.skipped || {}).map(([k, n]) => `${k} ${n}`).join(", ");
    say(`  ${d.day}  ${d.status.padEnd(8)} ${String(d.entrants).padStart(3)} entrants${d.fights ? `, fights ${d.fights.done} done/${d.fights.pending} pending/${d.fights.error} error` : ""}${skipped ? `; left out: ${skipped}` : ""}`);
  }
}
const g = r.gameplay;
if (g) {
  say();
  const cohorts = (g.signupCohorts || []).filter((c) => !c.guest).slice(-5);
  if (cohorts.length) say(`Signups (non-guest), recent days: ${cohorts.map((c) => `${c.day.slice(5)} ${c.signups} (${c.activeAfter1Day} back next day, ${c.activeAfter7Days} after a week)`).join("; ")}`);
  const stuck = [...(g.campaign || []), ...(g.ascension || []), ...(g.ladders || []), ...(g.coinLadders || [])].filter((x) => x.fights >= 50 && x.winRate <= 0.05);
  // When each was last fought: byDay keys look like campaign.t2.l6.fights / ladder.magic.t3.fights.
  const lastSeen = (name) => Object.keys(g.byDay || {}).sort().reverse().find((d) => Object.keys(g.byDay[d]).some((k) => k.endsWith(`.${name}.fights`))) || "?";
  if (stuck.length) say(`Content nobody beats (50+ fights, <=5% wins, 30 days): ${stuck.map((x) => `${x.name} ${x.wins}/${x.fights} (last fought ${lastSeen(x.name)})`).join(", ")}`);
  if (g.tierSpreadNow) say(`Players by tier now: ${g.tierSpreadNow.map((t) => `T${t.tier}:${t.players}`).join(" ")}`);
}
console.log(out.join("\n"));
