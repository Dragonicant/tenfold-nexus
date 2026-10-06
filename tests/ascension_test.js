// Drives the REAL running server through the Ascension -- the endless run after the Tier 10 boss
// (game/tiers.js): the boss opens Ascension 1, every win is one more step with enemies at 100 + step
// and no bosses, whichever way the fight is started (live, auto-repeat/offline catch-up, manual), and
// the rest of the game (ladders, coin ladders, duels, leaderboard, history, level cap) copes with a
// player there. Requires a dev server: BASE=http://localhost:3011 node tests/ascension_test.js
const { testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { run: dbRun, get: dbGet, all: dbAll } = require("../db.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

const BASE = (process.env.BASE || "http://localhost:3001").replace(/\/$/, "");
const made = []; // every account this run creates -- deleted at the end, so none is left auto-repeating
const COMBOS = [["Magic", "Water"], ["Melee", "Stab"], ["Ranged", "Bow"], ["Magic", "Fire"], ["Melee", "Smash"]];

// A full (non-guest) account with five fighters on the team, placed at `tier`/`level`. `fighterLevel`
// is written straight to the DB -- past 100 only as a test lever, to make every fight a sure win.
async function account(tag, tier, level, fighterLevel = 100) {
  const username = testName(`asc_${tag}`);
  const s = await (await fetch(`${BASE}/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "password123" }) })).json();
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${s.token}` };
  const call = async (method, path, body) => {
    const res = await fetch(`${BASE}${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  const id = dbGet("SELECT id FROM users WHERE username = ?", [username]).id;
  dbRun("UPDATE users SET coin = 100000 WHERE id = ?", [id]);
  for (let i = 0; i < COMBOS.length; i++) {
    if (i === 1) dbRun("UPDATE users SET tier = 5 WHERE id = ?", [id]); // recruiting and slots 1-4 need the tier
    const c = await call("POST", "/characters", { cls: COMBOS[i][0], aff: COMBOS[i][1] });
    if (i > 0) await call("POST", `/characters/${c.data.character.id}/activate`, { slotPosition: i });
  }
  dbRun("UPDATE users SET tier = ?, level = ?, campaign_levels_beaten = ? WHERE id = ?", [tier, level, (tier - 1) * 10 + level - 1, id]);
  dbRun("UPDATE characters SET level = ? WHERE user_id = ?", [fighterLevel, id]);
  const acct = { id, username, call };
  made.push(acct);
  return acct;
}
const me = async (a) => (await a.call("GET", "/me")).data.user;
const clearRing = (a) => dbRun("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL WHERE id = ?", [a.id]);
async function fight(a) {
  clearRing(a);
  return a.call("POST", "/campaign/attempt");
}
async function fightToWin(a, tries = 8) {
  for (let i = 0; i < tries; i++) {
    const r = await fight(a);
    if (r.status !== 200 || r.data.winner === "L") return r;
  }
  return null;
}
// What the stored battle actually fought: its ref and the enemy side's levels/affinities.
function storedBattle(battleId) {
  const row = dbGet("SELECT opponent_ref, turn_log_json FROM battles WHERE id = ?", [battleId]);
  const lean = JSON.parse(row.turn_log_json);
  return { ref: row.opponent_ref, name: lean.rightName, levels: [...new Set(lean.startTeamR.map((f) => f.level))], affs: lean.startTeamR.map((f) => f.aff), size: lean.startTeamR.length };
}

async function main() {
  // ---------- The way in: beating the Tier 10 boss ----------
  const a = await account("main", 10, 10, 250);
  const bossWin = await fightToWin(a);
  check("beating the Tier 10 boss lands on Ascension 1 (tier 11, level 1)", bossWin && bossWin.data.tier === 11 && bossWin.data.level === 1, JSON.stringify(bossWin && bossWin.data).slice(0, 200));
  check("the Tier 10 boss clear is recorded once", dbGet("SELECT COUNT(*) n FROM boss_clears WHERE user_id = ? AND tier = 10", [a.id]).n === 1);
  let u = await me(a);
  check("campaign_levels_beaten reaches 100 on the Tier 10 boss", u.campaign_levels_beaten === 100, String(u.campaign_levels_beaten));

  // ---------- Live wins walk the steps, past 9, 10 and 20, with no boss ----------
  const seen = [];
  for (let step = 1; step <= 22; step++) {
    const prev = (await a.call("GET", "/campaign/preview")).data;
    const r = await fightToWin(a);
    if (!r || r.status !== 200) { check(`Ascension step ${step} can be fought`, false, JSON.stringify(r && r.data).slice(0, 200)); break; }
    const b = storedBattle(r.data.battleId);
    seen.push({ step, prev, r: r.data, b });
  }
  check("each win advances exactly one step", seen.every((s) => s.r.tier === 11 && s.r.level === s.step + 1), seen.map((s) => `${s.step}->${s.r.level}`).join(" "));
  check("step N's enemies are all level 100 + N", seen.every((s) => s.b.levels.length === 1 && s.b.levels[0] === 100 + s.step), seen.map((s) => `${s.step}:${s.b.levels}`).join(" "));
  check("every step is a 5v5", seen.every((s) => s.b.size === 5 && s.prev.teamSize === 5));
  check("no step is a boss (10 and 20 included)", seen.every((s) => s.prev.isBoss === false));
  check("the preview shows exactly the team the step then fights", seen.every((s) => JSON.stringify(s.prev.enemies.map((e) => e.aff)) === JSON.stringify(s.b.affs) && s.prev.enemies.every((e) => e.level === 100 + s.step)), seen.filter((s) => JSON.stringify(s.prev.enemies.map((e) => e.aff)) !== JSON.stringify(s.b.affs)).map((s) => s.step).join(","));
  check("battles are stored as tier11_level<step>", seen.every((s) => s.b.ref === `tier11_level${s.step}`));
  check("their replays name the opponent \"Campaign Ascension <step>\"", seen.every((s) => s.b.name === `Campaign Ascension ${s.step}`), seen[0] && seen[0].b.name);
  check("each Ascension win pays 110 coin (flat)", seen.every((s) => s.r.coinAwarded === 110), [...new Set(seen.map((s) => s.r.coinAwarded))].join());
  check("no boss clears are recorded in the Ascension", dbGet("SELECT COUNT(*) n FROM boss_clears WHERE user_id = ? AND tier > 10", [a.id]).n === 0);
  u = await me(a);
  check("campaign_levels_beaten keeps counting every win", u.campaign_levels_beaten === 122, String(u.campaign_levels_beaten));
  const nines = [0, 9].map((off) => new Set(seen.slice(off, off + 9).map((s) => s.prev.enemies[0].aff)).size);
  check("each run of nine steps features nine different affinities up front", nines.every((n) => n === 9), nines.join());
  const again = (await a.call("GET", "/campaign/preview")).data;
  check("the preview is stable (same step, same team)", JSON.stringify(again.enemies) === JSON.stringify((await a.call("GET", "/campaign/preview")).data.enemies));

  // ---------- A loss stays on the same step ----------
  const loser = await account("loss", 11, 40, 1); // level-1 fighters against level-140 enemies
  const lossFight = await fight(loser);
  check("losing an Ascension step keeps you on it", lossFight.status === 200 && lossFight.data.winner !== "L" && lossFight.data.tier === 11 && lossFight.data.level === 40, JSON.stringify(lossFight.data).slice(0, 160));
  check("a loss pays no coin", lossFight.data.coinAwarded === 0);

  // ---------- Auto-repeat, fought by the offline catch-up while away ----------
  const idle = await account("idle", 11, 5, 150);
  dbRun("UPDATE users SET queued_action_json = ?, cooldown_ends_at = ?, last_active_at = ? WHERE id = ?",
    [JSON.stringify({ kind: "campaign", cls: null, repeat: true }), new Date(Date.now() - 4.5 * 60 * 1000).toISOString(), new Date().toISOString(), idle.id]);
  for (let i = 0; i < 4; i++) await me(idle); // each poll settles up to two missed rings
  const idleNow = await me(idle);
  const idleBattles = dbAll("SELECT opponent_ref FROM battles WHERE user_id = ? ORDER BY id", [idle.id]).map((r) => r.opponent_ref);
  check("missed repeat rings fight Ascension steps on their own", idleBattles.length === 5 && idleNow.tier === 11 && idleNow.level === 10, `${idleBattles.join(",")} -> step ${idleNow.level}`);
  check("offline fights walk the steps in order", idleBattles.join() === "tier11_level5,tier11_level6,tier11_level7,tier11_level8,tier11_level9", idleBattles.join());

  // ---------- Manual campaign battle in the Ascension ----------
  const man = await account("manual", 11, 10, 150);
  const mStart = await man.call("POST", "/battle/manual/start", { mode: "campaign" });
  check("a manual Ascension battle starts", mStart.status === 201, JSON.stringify(mStart.data).slice(0, 160));
  let finished = null;
  for (let i = 0; i < 80 && !finished; i++) {
    const st = (await man.call("GET", "/battle/manual/state")).data.state;
    if (!st) break;
    const legal = st.legalActions;
    const actionId = st.awaitingForcedSwitch ? legal.switches[0].id : (legal.moves[0] ? legal.moves[0].id : legal.switches[0].id);
    const step = await man.call("POST", "/battle/manual/action", { actionId });
    if (step.data.finished) finished = step.data;
  }
  const manNow = await me(man);
  check("a manual Ascension win at step 10 (no boss) advances to step 11", finished && finished.winner === "L" && manNow.tier === 11 && manNow.level === 11, JSON.stringify(finished).slice(0, 160));
  if (finished) {
    const mb = storedBattle(finished.battleId);
    check("the manual step-10 fight was a level-110 5v5, not a boss", mb.size === 5 && mb.levels.join() === "110" && mb.ref === "tier11_level10", JSON.stringify(mb));
    check("the manual fight's replay is named \"Campaign Ascension 10\"", mb.name === "Campaign Ascension 10", mb.name);
  }

  // ---------- Players who beat the Tier 10 boss under the old rule (left sitting on it) ----------
  const old = await account("oldclear", 10, 10, 150);
  dbRun("INSERT OR IGNORE INTO boss_clears (user_id, tier) VALUES (?, 10)", [old.id]);
  const oldWin = await fightToWin(old);
  check("someone parked on the Tier 10 boss moves on to Ascension 1 with their next win", oldWin && oldWin.data.tier === 11 && oldWin.data.level === 1);
  check("...and keeps a single Tier 10 clear", dbGet("SELECT COUNT(*) n FROM boss_clears WHERE user_id = ? AND tier = 10", [old.id]).n === 1);

  // ---------- Fighter levels stop at 100 ----------
  const cap = await account("cap", 11, 30, 100);
  // Enough of every type for the most expensive single level (99 -> 100) on whatever the curve is.
  const top = require("../game/tiers.js").levelUpCost("Magic", 99);
  dbRun("UPDATE users SET magic_tokens = ?, melee_tokens = ?, ranged_tokens = ? WHERE id = ?", [top, top, top, cap.id]);
  const capChar = dbGet("SELECT id FROM characters WHERE user_id = ? ORDER BY id LIMIT 1", [cap.id]).id;
  const lv = await cap.call("POST", `/characters/${capChar}/levelup`);
  check("a level-100 fighter can't be leveled further in the Ascension", lv.status === 400 && /highest level \(100\)/.test(lv.data.error || ""), JSON.stringify(lv.data));
  dbRun("UPDATE characters SET level = 99 WHERE id = ?", [capChar]);
  const lv99 = await cap.call("POST", `/characters/${capChar}/levelup`);
  check("a level-99 fighter still levels to 100", lv99.status === 200 && dbGet("SELECT level FROM characters WHERE id = ?", [capChar]).level === 100, JSON.stringify(lv99.data).slice(0, 120));

  // ---------- Ladders and coin ladders at the Ascension ----------
  const lad = await account("ladder", 11, 3, 150);
  const ladTier = (await lad.call("POST", "/ladder/tier", { tier: 11 }));
  check("the ladder tier can be set to the Ascension's (11)", ladTier.status === 200);
  check("...but not above it", (await lad.call("POST", "/ladder/tier", { tier: 12 })).status === 400);
  clearRing(lad);
  const ls = await lad.call("POST", "/ladder/streak/start", { cls: "Magic" });
  check("a token ladder runs at the Ascension", ls.status === 200 && ls.data.battleId, JSON.stringify(ls.data).slice(0, 160));
  if (ls.data.battleId) {
    const lb = storedBattle(ls.data.battleId);
    check("Ascension ladder enemies are a level-100 5v5", lb.size === 5 && lb.levels.join() === "100", JSON.stringify(lb));
    check("an Ascension ladder replay is named \"Magic Ladder Ascension\"", lb.name === "Magic Ladder Ascension", lb.name);
    check("an Ascension ladder win pays 11 tokens", ls.data.winner !== "L" || ls.data.tokensAwarded === 11, JSON.stringify(ls.data).slice(0, 200));
  }
  const pending = dbGet("SELECT user_id FROM ladder_streaks WHERE user_id = ?", [lad.id]);
  if (pending) await lad.call("POST", "/ladder/streak/decide", { action: "bank" });
  clearRing(lad);
  dbRun("UPDATE users SET magic_tokens = 100, melee_tokens = 100, ranged_tokens = 100 WHERE id = ?", [lad.id]);
  const before = dbGet("SELECT melee_tokens, coin FROM users WHERE id = ?", [lad.id]);
  const cr = await lad.call("POST", "/ladder/coin/start", { role: "Stall" });
  const after = dbGet("SELECT melee_tokens, coin FROM users WHERE id = ?", [lad.id]);
  check("a coin ladder runs at the Ascension", cr.status === 200 && cr.data.battleId, JSON.stringify(cr.data).slice(0, 160));
  check("an Ascension coin run costs 11 tokens and pays 110 coin on a win", before.melee_tokens - after.melee_tokens === 11 && (cr.data.winner !== "L" || after.coin - before.coin === 110), JSON.stringify({ before, after, winner: cr.data.winner }));
  if (cr.data.battleId) check("Ascension coin-ladder enemies are a level-100 5v5", storedBattle(cr.data.battleId).levels.join() === "100" && storedBattle(cr.data.battleId).size === 5);
  if (cr.data.battleId) check("an Ascension coin run's replay is named \"Stall Coin Ladder Ascension\"", storedBattle(cr.data.battleId).name === "Stall Coin Ladder Ascension", storedBattle(cr.data.battleId).name);

  // ---------- Duels with an Ascension player ----------
  const d1 = await account("duel1", 11, 7, 100), d2 = await account("duel2", 11, 2, 100), low = await account("duel3", 3, 4, 30);
  const ids = (x) => dbAll("SELECT id FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [x.id]).map((r) => r.id);
  const c1 = await d1.call("POST", "/duel/challenges", { targetUserId: d2.id, characterIds: ids(d1) });
  check("two Ascension players can duel, 5v5", c1.status === 201 && c1.data.challenge.teamSize === 5 && c1.data.challenge.tier === 11, JSON.stringify(c1.data).slice(0, 200));
  if (c1.data.challenge) await d1.call("POST", `/duel/challenges/${c1.data.challenge.id}/cancel`);
  const c2 = await d1.call("POST", "/duel/challenges", { targetUserId: low.id, characterIds: ids(d1).slice(0, 3) });
  check("an Ascension player dueling a Tier 3 player fights at Tier 3 (3v3)", c2.status === 201 && c2.data.challenge.tier === 3 && c2.data.challenge.teamSize === 3, JSON.stringify(c2.data).slice(0, 200));
  if (c2.data.challenge) await d1.call("POST", `/duel/challenges/${c2.data.challenge.id}/cancel`);

  // ---------- Leaderboard, history and replays ----------
  const board = (await a.call("GET", "/leaderboard")).data.entries;
  const inOrder = board.every((e, i) => i === 0 || board[i - 1].tier > e.tier || (board[i - 1].tier === e.tier && board[i - 1].level >= e.level));
  check("the leaderboard orders Ascension players by step, above everyone still in Tiers 1-10", board.some((e) => e.tier === 11) && inOrder, JSON.stringify(board.slice(0, 6)));
  check("no account sits above tier 11 (the boot migration folds old tiers 12+ into Ascension steps)", dbGet("SELECT COUNT(*) n FROM users WHERE tier > 11").n === 0);
  const hist = (await a.call("GET", "/battles")).data;
  const histRows = hist.battles || hist;
  check("battle history lists Ascension fights", Array.isArray(histRows) && histRows.some((h) => h.opponent_ref === "tier11_level22" || (h.opponentRef || "") === "tier11_level22"), JSON.stringify(histRows && histRows[0]).slice(0, 200));
  const lineupsMatch = histRows.every((h) => {
    const lean = JSON.parse(dbGet("SELECT turn_log_json FROM battles WHERE id = ?", [h.id]).turn_log_json);
    return JSON.stringify(h.leftTeam) === JSON.stringify(lean.startTeamL.map((f) => f.aff))
      && h.rightTeam.length === lean.startTeamR.length && h.rightTeam.every((aff, i) => aff === null || aff === lean.startTeamR[i].aff)
      && h.rightTeam[lean.startActiveR] === lean.startTeamR[lean.startActiveR].aff;
  });
  check("the history list shows each battle's real lineups (stored summaries, not the turn log)", histRows.length > 0 && lineupsMatch);
  const replay = await a.call("GET", `/battles/${seen[seen.length - 1].r.battleId}`);
  check("an Ascension battle replays (GET /battles/:id)", replay.status === 200 && JSON.stringify(replay.data).includes('"level":122'), String(replay.status));

  for (const x of made) await x.call("POST", "/account/delete", { password: "password123" });
  check("every test account is deleted afterwards", made.every((x) => !dbGet("SELECT id FROM users WHERE id = ?", [x.id])));

  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
