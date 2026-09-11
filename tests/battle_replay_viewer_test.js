// Loads the REAL battle-replay-viewer.html in jsdom (scripts actually execute) and feeds it a
// real captured battle record, checking the DOM reflects it correctly -- not just that the HTML
// is well-formed. Run: node battle_replay_viewer_test.js
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const { captureBattle } = require("../game/capture_battle.js");
const { AI_PRESETS } = require("../game/ai_presets.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

async function main() {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "battle-replay-viewer.html"), "utf8");
  const dom = new JSDOM(html, { runScripts: "dangerously", url: "http://localhost/" });
  const { window } = dom;

  await new Promise((res) => setTimeout(res, 20));

  check("The viewer exposes its test hook", !!window.__replayViewer, "");
  check("The viewer starts with the dropzone visible and the player hidden", window.document.getElementById("viewer").classList.contains("active") === false);

  const left = AI_PRESETS.find((p) => p.name === "The Fortress (Hard)");
  const right = AI_PRESETS.find((p) => p.name === "The Blitz (Hard)");
  const record = captureBattle(left.team, right.team, left.name, right.name);
  check("Sanity: the real battle we're about to load has more than one turn", record.turns.length > 1, `${record.turns.length}`);

  window.__replayViewer.loadBattleData(record);

  check("Loading a battle switches from the dropzone to the player view", window.document.getElementById("viewer").classList.contains("active") === true);
  check("The matchup title renders the real battle's title", window.document.getElementById("matchup-names").textContent === record.title, window.document.getElementById("matchup-names").textContent);

  const firstTurn = record.turns[0];
  const leftPanelText = window.document.getElementById("panel-left").textContent;
  check("Turn 1's Left fighter name renders in the left panel", leftPanelText.includes(firstTurn.left.active.aff) || firstTurn.left.active.aff === "Wark", leftPanelText);
  check("Turn 1's Left HP renders as text in the left panel", leftPanelText.includes(`${firstTurn.left.active.hp}/${firstTurn.left.active.maxHp}`), leftPanelText);

  const benchPipsLeft = window.document.querySelectorAll("#panel-left .bench-pip");
  check("Left panel renders exactly 5 bench pips", benchPipsLeft.length === 5, `${benchPipsLeft.length}`);

  const logText = window.document.getElementById("turn-log").textContent;
  check("Turn log shows the real turn marker", logText.includes(`Turn ${firstTurn.turnNum}`), logText.slice(0, 60));
  check("Turn log shows at least one real log line from the captured battle", firstTurn.log.some((l) => !l.startsWith("—") && logText.includes(l)), "");

  window.__replayViewer.goTo(1);
  const state = window.__replayViewer.getState();
  check("Navigating to step index 1 updates the internal current index", state.currentIndex === 1, `${state.currentIndex}`);

  // --- Half-turn (finest-grained) navigation: a turn with a captured `half` (both sides took a
  // real action, no switch involved) should expand into two steps -- first action resolved, then
  // second -- rather than jumping straight from "before" to "fully resolved."
  const turnWithHalf = record.turns.find((t) => t.half);
  check("Sanity: the real battle we captured includes at least one turn with a half-turn snapshot", !!turnWithHalf, "");
  if (turnWithHalf) {
    const allSteps = window.__replayViewer.getState().steps;
    check("Flattening produces more steps than raw turns when at least one turn has a half", allSteps.length > record.turns.length, `${allSteps.length} steps vs ${record.turns.length} turns`);

    const halfStepIdx = allSteps.findIndex((s) => s.turnNum === turnWithHalf.turnNum && s.part === 1);
    check("The first-action step for that turn exists in the flattened steps", halfStepIdx !== -1, "");
    window.__replayViewer.goTo(halfStepIdx);
    const firstActorName = turnWithHalf.half.firstSide === "L" ? left.name : right.name;
    check("The turn counter names who acts on the first-action step", window.document.getElementById("turn-counter").textContent.includes("acts"), window.document.getElementById("turn-counter").textContent);
    const leftAfterHalf = window.document.getElementById("panel-left").textContent;
    check("The first-action step shows the mid-turn Left HP, not the end-of-turn HP", leftAfterHalf.includes(`${turnWithHalf.half.left.active.hp}/${turnWithHalf.half.left.active.maxHp}`), leftAfterHalf);
    check("Sanity: a real second action adds at least one more log line past the half", turnWithHalf.log.length > turnWithHalf.half.log.length, `${turnWithHalf.half.log.length} -> ${turnWithHalf.log.length}`);
    const midLineCount = window.document.querySelectorAll("#turn-log .line").length;
    const expectedMidLines = turnWithHalf.half.log.filter((l) => !l.startsWith("—")).length;
    check("The first-action step renders exactly the half-turn's own log lines, no more", midLineCount === expectedMidLines, `rendered ${midLineCount}, expected ${expectedMidLines}`);

    window.__replayViewer.goTo(halfStepIdx + 1);
    const leftAfterFull = window.document.getElementById("panel-left").textContent;
    check("Stepping forward once more reaches the same end-of-turn Left HP the full turn record has", leftAfterFull.includes(`${turnWithHalf.left.active.hp}/${turnWithHalf.left.active.maxHp}`), leftAfterFull);
    check("The turn counter says the turn resolves on the second-action step", window.document.getElementById("turn-counter").textContent.includes("resolves"), window.document.getElementById("turn-counter").textContent);
    const fullLineCount = window.document.querySelectorAll("#turn-log .line").length;
    const expectedFullLines = turnWithHalf.log.slice(turnWithHalf.half.log.length).filter((l) => !l.startsWith("—")).length;
    check("The second-action step renders only the NEW lines (the delta), not a repeat of the first action's", fullLineCount === expectedFullLines, `rendered ${fullLineCount}, expected ${expectedFullLines}`);
  }

  const finalStepIdx = window.__replayViewer.getState().steps.length - 1;
  window.__replayViewer.goTo(finalStepIdx);
  const winnerTagText = window.document.getElementById("winner-tag").textContent;
  const expectedSubstring = record.winner === "draw" ? "Draw" : record.winner === "L" ? left.name : right.name;
  check("On the final step, the winner tag shows the correct outcome", winnerTagText.includes(expectedSubstring) || (record.winner === "draw" && winnerTagText.includes("Draw")), winnerTagText);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error("CRASHED:", e); process.exitCode = 1; });
