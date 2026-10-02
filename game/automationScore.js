// Automation signals: pure scoring over per-account daily activity counters. Nothing here acts on a
// player -- the score exists so the owner can SEE which loops players are routing around (and fix
// those with design), never to punish. Every threshold is a placeholder meant to be tuned by eye
// against the real numbers in the admin panel.
//
// What is measured is player-initiated ACTIONS only (POST/PUT/DELETE requests a person or an agent
// makes: starting a fight, levelling, editing a team...). Page polling doesn't count -- a tab left
// open overnight polls all night, so it says nothing -- and neither do fights the server fires by
// itself from the repeat queue. No IP address, browser string or message text is involved.

// ---- what counts as an action, and what kind ----
const IGNORED_PREFIXES = ["/login", "/signup", "/guest", "/chat", "/client-error", "/tutorials", "/account", "/admin", "/dev", "/gateway"];
const CATEGORY_PREFIXES = [
  ["/campaign", "campaign"], ["/ladder", "ladder"], ["/coin", "ladder"], ["/tactics", "tactics"], ["/repeat", "queue"],
  ["/market", "market"], ["/duel", "duel"], ["/manual", "manual"], ["/arena", "arena"], ["/teams", "roster"],
];
// The kind of action a request is, or null when it isn't a player action at all.
function categorize(method, path) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) return null;
  if (IGNORED_PREFIXES.some((p) => path === p || path.startsWith(p + "/"))) return null;
  if (/^\/characters\/\d+\/levelup$/.test(path)) return "levelup";
  if (path.startsWith("/characters")) return "roster";
  for (const [prefix, cat] of CATEGORY_PREFIXES) if (path === prefix || path.startsWith(prefix + "/")) return cat;
  return "other";
}

// ---- thresholds (placeholders) ----
const BURST_GAP_MAX_S = 120;   // two actions closer than this are "in a burst"; their gap is measured
const FAST_GAP_S = 0.8;        // a gap this short is something a human double-click produces and an agent doesn't
const FLAG_DAY_SCORE = 60;     // a day at or above this looks automated
const FLAG_DAYS_NEEDED = 2;    // ...and it takes this many such days in the window to flag an account
const WINDOW_DAYS = 7;
const WATCH_SCORE = 30;        // the admin list shows accounts from here up, flagged or not

const popcount = (n) => { let c = 0; for (let x = n >>> 0; x; x &= x - 1) c++; return c; };

// One day's counters -> { score 0-100, parts: {hours, volume, cadence}, detail }.
//   hours   -- distinct UTC hours with at least one action (a person sleeps; 18+ is unusual, 24 is a machine)
//   volume  -- how many actions
//   cadence -- how even the gaps between actions in a burst are, and whether any are human-fast
function scoreDay(d) {
  const hoursActive = popcount(d.hours || 0);
  const hours = hoursActive >= 24 ? 50 : hoursActive >= 22 ? 45 : hoursActive >= 20 ? 35 : hoursActive >= 18 ? 25 : hoursActive >= 16 ? 10 : 0;
  const volume = d.actions >= 3000 ? 25 : d.actions >= 1500 ? 15 : d.actions >= 800 ? 8 : 0;
  let cadence = 0, cv = null, fastShare = null;
  if (d.gap_n >= 60) {
    const mean = d.gap_sum / d.gap_n;
    const variance = Math.max(0, d.gap_sumsq / d.gap_n - mean * mean);
    cv = mean > 0 ? Math.sqrt(variance) / mean : null;
    fastShare = d.fast_gaps / d.gap_n;
    if (cv !== null) cadence += cv < 0.5 ? 15 : cv < 0.8 ? 8 : 0;
    if (d.gap_n >= 150 && fastShare < 0.01) cadence += 10;
  }
  return { score: hours + volume + cadence, parts: { hours, volume, cadence }, detail: { hoursActive, actions: d.actions, cv, fastShare } };
}

// An account's recent days (newest last, any order accepted) -> its score and why.
//   score   -- mean of its two highest days in the window, so one odd day can't dominate
//   flagged -- FLAG_DAYS_NEEDED or more days at/above FLAG_DAY_SCORE
function assessAccount(days) {
  const scored = days.map((d) => ({ day: d.day, ...scoreDay(d), cats: d.cats || {} })).sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 2);
  const score = top.length ? Math.round(top.reduce((s, x) => s + x.score, 0) / top.length) : 0;
  const flagDays = scored.filter((x) => x.score >= FLAG_DAY_SCORE).length;
  const best = scored[0];
  const reasons = [];
  if (best) {
    if (best.parts.hours >= 25) reasons.push(`acted in ${best.detail.hoursActive} of 24 hours on ${best.day}`);
    if (best.parts.volume > 0) reasons.push(`${best.detail.actions} actions in a day`);
    if (best.parts.cadence >= 15) reasons.push("very even timing between actions");
    else if (best.parts.cadence > 0) reasons.push("no human-fast clicks");
  }
  return { score, flagged: flagDays >= FLAG_DAYS_NEEDED, flagDays, reasons, days: scored.sort((a, b) => a.day < b.day ? -1 : 1) };
}

module.exports = { categorize, scoreDay, assessAccount, BURST_GAP_MAX_S, FAST_GAP_S, FLAG_DAY_SCORE, FLAG_DAYS_NEEDED, WINDOW_DAYS, WATCH_SCORE };
