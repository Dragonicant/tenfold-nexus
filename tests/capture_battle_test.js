// Validates capture_battle.js produces a well-formed, complete battle record. Run:
// node capture_battle_test.js
const { captureBattle } = require("../game/capture_battle.js");
const { AI_PRESETS } = require("../game/ai_presets.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

function test_capture_produces_a_complete_well_formed_record() {
  const left = AI_PRESETS.find((p) => p.name === "The Fortress (Hard)");
  const right = AI_PRESETS.find((p) => p.name === "The Blitz (Hard)");
  const record = captureBattle(left.team, right.team, left.name, right.name);

  check("Record has a title, both names, and a winner", !!record.title && !!record.leftName && !!record.rightName && ["L", "R", "draw"].includes(record.winner));
  check("Record has at least one turn", record.turns.length > 0, `${record.turns.length} turns`);

  check("Record has an `initial` starting snapshot for the replay viewer's turn-0 frame", !!record.initial && !!record.initial.left && !!record.initial.right);
  for (const side of [record.initial.left, record.initial.right]) {
    check("Initial snapshot's active fighter starts at full HP and Mana (nothing has happened yet)", side.active.hp === side.active.maxHp && side.active.mana === side.active.maxMana, `hp=${side.active.hp}/${side.active.maxHp} mana=${side.active.mana}/${side.active.maxMana}`);
    check("Initial snapshot has exactly 5 bench entries, all alive", Array.isArray(side.bench) && side.bench.length === 5 && side.bench.every((b) => b.alive));
  }

  for (const turn of record.turns) {
    check(`Turn ${turn.turnNum}: has a turnNum and non-empty log`, typeof turn.turnNum === "number" && Array.isArray(turn.log) && turn.log.length > 0);
    for (const side of [turn.left, turn.right]) {
      check(`Turn ${turn.turnNum}: side has an active fighter with hp/maxHp/mana/maxMana`, side.active && typeof side.active.hp === "number" && typeof side.active.maxHp === "number" && typeof side.active.mana === "number" && typeof side.active.maxMana === "number");
      check(`Turn ${turn.turnNum}: side has exactly 5 bench entries`, Array.isArray(side.bench) && side.bench.length === 5, `${side.bench && side.bench.length}`);
      check(`Turn ${turn.turnNum}: active fighter's HP is never negative`, side.active.hp >= 0, `hp=${side.active.hp}`);
      check(`Turn ${turn.turnNum}: exactly one bench entry is marked active`, side.bench.filter((b) => b.isActive).length === 1);
    }
  }

  const lastTurn = record.turns[record.turns.length - 1];
  if (record.winner === "L") check("If Left won, Right's active fighter is at 0 HP on the final turn (or Right had no one left)", lastTurn.right.active.hp === 0 || lastTurn.right.bench.every((b) => !b.alive));
  if (record.winner === "R") check("If Right won, Left's active fighter is at 0 HP on the final turn (or Left had no one left)", lastTurn.left.active.hp === 0 || lastTurn.left.bench.every((b) => !b.alive));
}

function test_capture_is_deterministic_enough_to_always_terminate() {
  // Battles have real randomness (speed ties, etc.) but should always terminate well within the
  // maxTurns safety cap across many independent runs -- never silently hang or time out.
  const left = AI_PRESETS.find((p) => p.name === "The Tactician (Medium)");
  const right = AI_PRESETS.find((p) => p.name === "The Blitz (Medium)");
  let allTerminated = true;
  for (let i = 0; i < 15; i++) {
    const record = captureBattle(left.team, right.team, left.name, right.name, 60);
    if (record.turns.length >= 60) allTerminated = false;
  }
  check("15 captured battles all terminate well within the safety cap", allTerminated);
}

[
  test_capture_produces_a_complete_well_formed_record,
  test_capture_is_deterministic_enough_to_always_terminate,
].forEach((t) => t());

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
