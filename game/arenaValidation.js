// Is a submitted arena team fit to be put in front of other players? Pure logic over the battle
// SETUPS arena.js freezes at snapshot time (not over editable team rows), so what is checked is
// exactly what will fight. Two layers:
//   1. structure -- a legal, fieldable, replay-safe team;
//   2. the stall gauntlet -- the team must be able to actually kill a team that does nothing but
//      switch back and forth. A team that can't isn't playing the game (nothing but healing,
//      defensive or no-op moves): its fights would only ever be stalemates that run to the draw
//      cap, which is the most expensive thing the arena can store.
// Each check returns a short code plus a player-facing reason key, so the UI words it itself.
const { runFight } = require("./pvpLeague.js");
const { MAX_TEAM_SIZE } = require("./tiers.js");

// Generous on purpose: the live cap is 60 turns, but a legitimate team up against a bad class
// matchup (resisted hits) still kills 2 x 1000 HP inside this. Only a team that deals ~no damage fails.
const GAUNTLET_TURN_CAP = 150;
// One dummy fighter's full HP.
const KILL_DAMAGE = 1000;

// The switch-only dummy: two fighters, no rules, fallback "switch out" -- every turn the active one
// swaps with its partner. One per class, so no team is judged on a single bad matchup being its
// only route to a win... every one of them must still be beatable.
const DUMMY_KINDS = [["Magic", "Water"], ["Melee", "Slash"], ["Ranged", "Bow"]];
function stallDummy(cls, aff) {
  const mk = (charId) => ({
    cls, aff, charId, boots: null, slot3: null, slot4: null, special: null, level: 1,
    isPlayerCharacter: true, fairFight: true,
    tacticsRules: { rules: [], fallback: { type: "switch_out" } },
  });
  return [mk(-1), mk(-2)];
}

// Structural checks on a frozen setup (array of fighter setups, in roster order).
function structureProblem(setup) {
  if (!Array.isArray(setup) || setup.length === 0) return "empty";
  if (setup.length > MAX_TEAM_SIZE) return "too_big";
  const ids = new Set();
  for (const f of setup) {
    if (!f || typeof f.cls !== "string" || typeof f.aff !== "string") return "bad_fighter";
    if (f.charId !== undefined) { if (ids.has(f.charId)) return "duplicate_fighter"; ids.add(f.charId); }
  }
  return null;
}

// Fights the team against each stall dummy. Returns { ok, problem, detail }.
// Passing = takes at least KILL_DAMAGE off the dummy team within the turn cap, against every kind.
//   problem: null | "empty" | "too_big" | "bad_fighter" | "duplicate_fighter" | "crashes" | "cant_kill"
function validateArenaTeam(setup, { runner = runFight, turnCap = GAUNTLET_TURN_CAP } = {}) {
  const bad = structureProblem(setup);
  if (bad) return { ok: false, problem: bad };
  for (const [cls, aff] of DUMMY_KINDS) {
    let result;
    try { result = runner(setup, stallDummy(cls, aff), turnCap); } catch (e) { return { ok: false, problem: "crashes", detail: String(e && e.message || e) }; }
    // Judged on damage dealt, not on winning: the dummy's last fighter has nobody to swap with and
    // fights back, so a lone fighter against the pair can lose that last exchange and still have
    // clearly proven it can kill. At least one full fighter's worth of HP must come off in the cap.
    const dealt = (result.finalTeamR || []).reduce((sum, f) => sum + (f.maxHp - Math.max(0, f.hp)), 0);
    if (dealt < KILL_DAMAGE) {
      return { ok: false, problem: "cant_kill", detail: `${cls}: ${dealt} damage in ${result.turns} turns` };
    }
  }
  return { ok: true, problem: null };
}

module.exports = { validateArenaTeam, structureProblem, stallDummy, GAUNTLET_TURN_CAP, DUMMY_KINDS };
