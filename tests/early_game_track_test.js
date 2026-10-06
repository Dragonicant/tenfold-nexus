// Drives the REAL running server's /campaign/attempt over HTTP through a full Tier 1 (levels
// 1-10, including the boss) early-game-track run for one starter, checking the fixed schedule,
// teammate auto-grants, boss fight, and tier progression all behave as designed. Requires the
// server to already be running on :3001 (node index.js). Run: node tests/early_game_track_test.js
const { uid, testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting
const { TRACK, TIER1_BOSS } = require("../game/earlyGameTrack.js");
const { run: dbRun, get: dbGet } = require("../db.js");
const STARTER_CLASS = { Magic: ["Water", "Fire", "Nature"], Melee: ["Slash", "Stab", "Smash"], Ranged: ["Bow", "LightCrossbow", "HeavyCrossbow"], Wark: ["Wark"] };

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

const BASE = process.env.BASE || "http://localhost:3001";
async function signup(username) {
  const res = await fetch(`${BASE}/signup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "password123" }) });
  const data = await res.json();
  if (!res.ok) throw new Error(`signup failed: ${JSON.stringify(data)}`);
  return data.token;
}
async function api(token, path, options = {}) {
  const res = await fetch(`${BASE}${path}`, { ...options, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(options.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function runStarter(starterAff) {
  const suffix = uid();
  const username = `tr_${starterAff.toLowerCase().slice(0, 4)}_${suffix}`;
  const token = await signup(username);
  const userId = dbGet("SELECT id FROM users WHERE username = ?", [username]).id;
  // Every campaign attempt now starts a 3-minute cooldown (see ladder-streak-system-spec.md) --
  // this test fires a full Tier 1 track (10 levels, plus retries on the deliberately-real-risk
  // fights) back to back with no real time passing, so each attempt below clears the cooldown
  // directly first. Same "seed state directly, don't wait on it" convention as the rest of this
  // codebase's tests -- there's no resource to seed anymore, just a clock to roll back.
  function clearCooldown() { dbRun("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL WHERE id = ?", [userId]); }

  const created = await api(token, "/characters", { method: "POST", body: JSON.stringify({ cls: Object.entries(STARTER_CLASS).find(([, affs]) => affs.includes(starterAff))[0], aff: starterAff }) });
  check(`${starterAff}: character created`, created.status === 201, JSON.stringify(created.data));
  await api(token, `/characters/${created.data.character.id}/activate`, { method: "POST", body: JSON.stringify({ slotPosition: 0 }) });

  // Tier 1 has exactly one active slot -- swapping who's active means freeing it first, same
  // two-step the dashboard's own roster editor does (see index.html's activate calls).
  async function activate(characterId) {
    const roster = (await api(token, "/me")).data.roster;
    const current = roster.find((c) => c.slot_position === 0);
    if (current && current.id !== characterId) {
      await api(token, `/characters/${current.id}/activate`, { method: "POST", body: JSON.stringify({ slotPosition: null }) });
    }
    if (!current || current.id !== characterId) {
      await api(token, `/characters/${characterId}/activate`, { method: "POST", body: JSON.stringify({ slotPosition: 0 }) });
    }
  }

  const track = TRACK[starterAff];
  const bossAff = TIER1_BOSS[starterAff];
  for (let level = 1; level <= 10; level++) {
    const before = await api(token, "/me");
    const rosterBefore = before.data.roster.length;
    const expectedOpponent = level <= 9 ? track[level - 1].opponent : bossAff;
    const expectedGrant = level <= 9 ? track[level - 1].teammateGrant : null;

    // Some levels are deliberately real risk, not guaranteed (the design's "possible, not
    // guaranteed" standard) -- a loss just means try again, same as a real player would. Others
    // are genuinely impossible for whoever's currently active and need a different unlocked
    // character -- Fire's schedule specifically grants a teammate (Water) that covers nothing
    // (deliberately redundant, kept only so every starter shows the same "small handful of
    // teammates by level 9" shape), so this can't just always swap to the newest grant -- it has
    // to try every owned character in turn, same as a real player exploring their options would.
    // The Level 10 boss follows the same rule: any already-unlocked character can be fielded.
    let attempt, totalTries = 0;
    let candidateIds = null; // refreshed after each grant / each full sweep with no winner
    let candidateIdx = 0;
    const TRIES_PER_CANDIDATE = 40;
    do {
      if (!candidateIds || totalTries % TRIES_PER_CANDIDATE === 0) {
        const roster = (await api(token, "/me")).data.roster;
        candidateIds = roster.map((c) => c.id);
        candidateIdx = totalTries === 0 ? candidateIds.indexOf((roster.find((c) => c.slot_position === 0) || {}).id) : (candidateIdx + 1) % candidateIds.length;
        if (candidateIdx < 0) candidateIdx = 0;
        await activate(candidateIds[candidateIdx]);
      }
      clearCooldown();
      // Campaign enemies are now level N at campaign level N; the track's "winnable" design assumes
      // the player has kept pace, so every owned character is set to the campaign level (seeded
      // directly, same convention as clearCooldown -- not ground out through token leveling).
      dbRun("UPDATE characters SET level = ? WHERE user_id = ?", [level, userId]);
      attempt = await api(token, "/campaign/attempt", { method: "POST" });
      totalTries++;
    } while (attempt.status === 200 && attempt.data.winner !== "L" && totalTries < 400);

    const label = level <= 9 ? `L${level}` : "L10 (boss)";
    check(`${starterAff} ${label}: attempt succeeded (200)`, attempt.status === 200, JSON.stringify(attempt.data));
    check(`${starterAff} ${label}: fought the scripted opponent (${expectedOpponent})`, attempt.data.opponentAff === expectedOpponent, `got ${attempt.data.opponentAff}`);
    check(`${starterAff} ${label}: eventually won (${totalTries} attempt(s))`, attempt.data.winner === "L", JSON.stringify(attempt.data.log?.slice(-3)));
    if (level < 9) check(`${starterAff} ${label}: level advanced to ${level + 1}`, attempt.data.level === level + 1);
    else if (level === 9) check(`${starterAff} ${label}: level advanced to 10 (boss), still Tier 1`, attempt.data.level === 10 && attempt.data.tier === 1);
    else check(`${starterAff} ${label}: boss win advances to Tier 2, level 1`, attempt.data.tier === 2 && attempt.data.level === 1);

    if (expectedGrant) {
      const after = await api(token, "/me");
      check(`${starterAff} ${label}: teammate ${expectedGrant} was granted`, after.data.roster.length === rosterBefore + 1, `roster went ${rosterBefore} -> ${after.data.roster.length}`);
      check(`${starterAff} ${label}: granted teammate has the right affinity`, after.data.roster.some((c) => c.aff === expectedGrant));
    }
  }

  const finalMe = await api(token, "/me");
  const expectedTeammates = track.filter((e) => e.teammateGrant).length;
  check(`${starterAff}: final roster size is 1 starter + ${expectedTeammates} teammate(s)`, finalMe.data.roster.length === 1 + expectedTeammates, `got ${finalMe.data.roster.length}`);
  check(`${starterAff}: now Tier 2`, finalMe.data.user.tier === 2, JSON.stringify(finalMe.data.user));
  // Tier 2 fields a 2v2 but only slot 0 has ever been filled: a smaller team is allowed, it just fights
  // outnumbered (1v2) -- confirms the tier really grew (the enemy team is 2 strong) without blocking the player.
  clearCooldown(); // the boss fight just before started a ring; without this the attempt would just queue
  const tier2Attempt = await api(token, "/campaign/attempt", { method: "POST" });
  const rec = tier2Attempt.data.record && tier2Attempt.data.record.initial;
  check(`${starterAff}: a Tier 2 attempt with one fighter runs as 1v2`, tier2Attempt.status === 200 && rec && rec.left.bench.length === 1 && rec.right.bench.length === 2, JSON.stringify(tier2Attempt.data).slice(0, 200));
}

async function main() {
  // One starter per "shape" (2-teammate, Fire's redundant-but-granted-anyway case, and Wark's
  // 3-teammate track), not all 10, to keep this test fast -- the exhaustive matchup/ordering
  // validity of every starter's schedule (including Wark's and every boss) was already checked
  // directly against the engine, this test's job is the HTTP/DB plumbing (grants, progression,
  // boss, tier advance), which doesn't vary per starter.
  for (const starter of ["Water", "Fire", "Slash", "Wark"]) {
    await runStarter(starter);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
