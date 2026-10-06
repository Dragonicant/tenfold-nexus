// Drives the REAL running server's manual-battle endpoints over HTTP -- start a session, submit
// real actions turn by turn, and check both the HTTP responses and the DB directly (the finished
// battle row, reward balances). Requires the server to already be running on :3001 (node index.js).
// Run: node manual_battle_test.js
const { uid, testName } = require("./testNames.js");
require("./testAccounts.js"); // deletes this run's throwaway accounts when the run ends
const { run, get } = require("../db.js");
const manualBattleModule = require("../game/manualBattle.js");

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
async function makeActiveCharacter(token, cls, aff, slotPosition) {
  const created = await api(token, "/characters", { method: "POST", body: JSON.stringify({ cls, aff }) });
  await api(token, `/characters/${created.data.character.id}/activate`, { method: "POST", body: JSON.stringify({ slotPosition }) });
  return created.data.character;
}
// Plays a manual battle to completion using a simple policy: on a forced switch, take the first
// legal replacement; otherwise take the first legal move (or the first legal switch if somehow
// no move exists, which shouldn't happen since a fighter always has at least its own basic).
async function playToCompletion(token, maxSteps = 60) {
  for (let i = 0; i < maxSteps; i++) {
    const stateRes = await api(token, "/battle/manual/state");
    if (stateRes.status !== 200) return { error: stateRes };
    const state = stateRes.data.state;
    const legal = state.legalActions;
    const actionId = state.awaitingForcedSwitch ? legal.switches[0].id : (legal.moves[0] ? legal.moves[0].id : legal.switches[0].id);
    const step = await api(token, "/battle/manual/action", { method: "POST", body: JSON.stringify({ actionId }) });
    if (step.data.finished) return { finished: step.data };
  }
  return { timedOut: true };
}

async function main() {
  const suffix = uid();

  // --- Basic start/state/action shape, 1v1 ---
  const name1 = `manualtest1_${suffix}`;
  const token1 = await signup(name1);
  await makeActiveCharacter(token1, "Magic", "Water", 0);

  const notStarted = await api(token1, "/battle/manual/state");
  check("No manual battle in progress before starting one (404)", notStarted.status === 404);

  const badMode = await api(token1, "/battle/manual/start", { method: "POST", body: JSON.stringify({ mode: "nonsense" }) });
  check("Starting with an invalid mode is rejected (400)", badMode.status === 400);

  const start = await api(token1, "/battle/manual/start", { method: "POST", body: JSON.stringify({ mode: "campaign" }) });
  check("Starting a manual campaign battle succeeds (201)", start.status === 201, JSON.stringify(start.data));
  const s0 = start.data.state;
  check("Initial state is turn 1, not yet awaiting a forced switch", s0.turnNum === 1 && s0.awaitingForcedSwitch === false);
  check("Initial state has no lastTurn yet (nothing has happened)", s0.lastTurn === null);
  check("Player's own basic is a legal, affordable move at full HP/Mana", s0.legalActions.moves.some((m) => m.id === "basic_own" && m.affordable === true));
  check("A 1v1 fighter has no legal switches (no bench)", s0.legalActions.switches.length === 0);
  check("Left fighter's own identity is fully visible", s0.left.active.aff === "Water" && s0.left.active.cls === "Magic");
  check("Right (opponent) fighter is already visible -- it's on the field from turn 1", typeof s0.right.active.aff === "string" && s0.right.active.aff.length > 0);

  const resumed = await api(token1, "/battle/manual/state");
  check("GET /battle/manual/state resumes the same in-progress session", resumed.status === 200 && resumed.data.state.turnNum === 1);

  const badAction = await api(token1, "/battle/manual/action", { method: "POST", body: JSON.stringify({ actionId: "not_a_real_action" }) });
  check("Submitting an unknown action id is rejected (400), not silently accepted", badAction.status === 400);

  const wrongPhaseSwitch = await api(token1, "/battle/manual/action", { method: "POST", body: JSON.stringify({ actionId: "switch_0" }) });
  check("Submitting a switch when there's nothing to switch to is rejected", wrongPhaseSwitch.status === 400);

  const result1 = await playToCompletion(token1);
  check("A 1v1 manual campaign battle reaches a finish within the turn budget", !!result1.finished, JSON.stringify(result1));
  if (result1.finished) {
    check("Finished response includes a real battleId", Number.isInteger(result1.finished.battleId));
    const savedBattle = get("SELECT * FROM battles WHERE id = ?", [result1.finished.battleId]);
    check("The finished manual battle is actually persisted to the battles table", !!savedBattle);
    if (savedBattle) {
      // turn_log_json itself is the LEAN stored form now (starting fighters + actionLog, see
      // index.js's saveBattle) -- what capture_battle.js/auto-resolve actually promise is the
      // shape GET /battles/:id hands back (it reconstructs via replayBattleFromLog), so that's
      // what this checks, not the raw storage column.
      const lean = JSON.parse(savedBattle.turn_log_json);
      check("The saved lean record has a startTeamL/startTeamR and a non-empty actionLog", Array.isArray(lean.startTeamL) && Array.isArray(lean.startTeamR) && Array.isArray(lean.actionLog) && lean.actionLog.length > 0);
      const detail = await api(token1, `/battles/${result1.finished.battleId}`);
      const record = detail.data.battle.record;
      check("GET /battles/:id reconstructs an `initial` snapshot and turnRecords, same shape capture_battle.js/auto-resolve produce", detail.status === 200 && !!record.initial && Array.isArray(record.turns) && record.turns.length > 0);
    }
    const userAfter = get("SELECT coin, level FROM users WHERE username = ?", [name1]);
    if (result1.finished.winner === "L") {
      check("A win awards the same coin curve the auto-resolve campaign endpoint uses (tier * 10)", result1.finished.coinAwarded === 10 && userAfter.coin === 110);
    } else {
      check("A loss/draw awards no coin", result1.finished.coinAwarded === 0);
    }
  }

  const afterFinish = await api(token1, "/battle/manual/state");
  check("No manual battle remains in progress once it's finished", afterFinish.status === 404);

  // --- Ladder mode + validation ---
  const name2 = `manualtest2_${suffix}`;
  const token2 = await signup(name2);
  await makeActiveCharacter(token2, "Ranged", "Bow", 0);

  const noRoster = await signup(`mt_noroster_${suffix}`);
  const noRosterStart = await api(noRoster, "/battle/manual/start", { method: "POST", body: JSON.stringify({ mode: "campaign" }) });
  check("Starting with no active roster is rejected (400)", noRosterStart.status === 400);

  const badLadderClass = await api(token2, "/battle/manual/start", { method: "POST", body: JSON.stringify({ mode: "ladder", cls: "NotAClass" }) });
  check("Starting a ladder battle with an invalid class is rejected (400)", badLadderClass.status === 400);

  const ladderStart = await api(token2, "/battle/manual/start", { method: "POST", body: JSON.stringify({ mode: "ladder", cls: "Melee" }) });
  check("Starting a manual ladder battle succeeds (201)", ladderStart.status === 201, JSON.stringify(ladderStart.data));

  const ladderResult = await playToCompletion(token2);
  check("A manual ladder battle reaches a finish within the turn budget", !!ladderResult.finished, JSON.stringify(ladderResult));
  if (ladderResult.finished && ladderResult.finished.winner === "L") {
    check("A ladder win awards that class's token, not coin", ladderResult.finished.tokensAwarded > 0 && ladderResult.finished.coinAwarded === 0);
    const userAfter = get("SELECT melee_tokens FROM users WHERE username = ?", [name2]);
    check("The token balance actually increased in the DB", userAfter.melee_tokens === ladderResult.finished.tokensAwarded);
  }

  // --- Forfeit: abandon without saving or rewarding ---
  const name3 = `manualtest3_${suffix}`;
  const token3 = await signup(name3);
  await makeActiveCharacter(token3, "Melee", "Slash", 0);
  const battlesBefore = get("SELECT COUNT(*) AS n FROM battles WHERE user_id = (SELECT id FROM users WHERE username = ?)", [name3]).n;
  await api(token3, "/battle/manual/start", { method: "POST", body: JSON.stringify({ mode: "campaign" }) });
  const forfeit = await api(token3, "/battle/manual/forfeit", { method: "POST" });
  check("Forfeit succeeds", forfeit.status === 200);
  const afterForfeit = await api(token3, "/battle/manual/state");
  check("No session remains after forfeiting", afterForfeit.status === 404);
  const battlesAfter = get("SELECT COUNT(*) AS n FROM battles WHERE user_id = (SELECT id FROM users WHERE username = ?)", [name3]).n;
  check("Forfeiting does not create a battle history row", battlesAfter === battlesBefore);

  // --- Hidden information: a not-yet-revealed opponent bench fighter shows only its class, and
  // becomes fully visible once a forced switch actually brings it into the field. This needs a
  // GUARANTEED forced switch to be a reliable regression check, not a probabilistic one -- the
  // HTTP endpoint's opponent is randomly generated (no seed control), so instead this calls
  // game/manualBattle.js directly with a hand-picked, deterministic matchup: Fire crushes Nature
  // 2x (same class, no counter-advantage back), so the opponent's first fighter is guaranteed to
  // faint within a couple of turns regardless of what their second fighter is. This test process
  // has its own independent in-memory session map (a fresh require() of the module, not the live
  // server's), so a fake numeric user id is fine -- no HTTP/DB involved here at all. ----
  const teamL = [{ cls: "Magic", aff: "Fire", boots: "Power", slot3: null, slot4: null, special: null }];
  const teamR = [
    { cls: "Magic", aff: "Nature", boots: "Tank", slot3: null, slot4: null, special: null },
    { cls: "Ranged", aff: "Bow", boots: "Power", slot3: null, slot4: null, special: null },
  ];
  const fakeUserId = 999001;
  const revealState0 = manualBattleModule.startSession(fakeUserId, teamL, teamR, { mode: "campaign", opponentKind: "test", opponentRef: "test", leftName: "L", rightName: "R" });
  const oppBenchAtStart = revealState0.right.bench.find((b) => !b.isActive);
  check("The opponent's not-yet-revealed benched teammate hides its affinity", oppBenchAtStart && oppBenchAtStart.hidden === true && oppBenchAtStart.aff === null && oppBenchAtStart.cls === "Ranged");

  let revealedDuringPlay = false, revealFinished = false;
  for (let i = 0; i < 15 && !revealedDuringPlay && !revealFinished; i++) {
    const outcome = manualBattleModule.submitAction(fakeUserId, "basic_own");
    if (outcome.finished) { revealFinished = true; break; }
    const bench = outcome.state.right.bench.find((b) => !b.isActive);
    if (bench && !bench.hidden) revealedDuringPlay = true;
  }
  check("Fire vs Nature reliably drops the opponent's first fighter within a handful of turns (sanity check on the deterministic matchup itself)", revealedDuringPlay || revealFinished);
  check("Once the opponent is forced to switch, their new active fighter's affinity becomes visible", revealedDuringPlay);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error("CRASHED:", e); process.exitCode = 1; });
