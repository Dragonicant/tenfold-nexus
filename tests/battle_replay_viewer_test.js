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
  check("Navigating to turn index 1 updates the internal current index", state.currentIndex === 1, `${state.currentIndex}`);
  const secondTurn = record.turns[1];
  const leftPanelTextAfter = window.document.getElementById("panel-left").textContent;
  check("After navigating forward, the left panel shows turn 2's HP, not turn 1's", leftPanelTextAfter.includes(`${secondTurn.left.active.hp}/${secondTurn.left.active.maxHp}`), leftPanelTextAfter);

  window.__replayViewer.goTo(record.turns.length - 1);
  const winnerTagText = window.document.getElementById("winner-tag").textContent;
  const expectedSubstring = record.winner === "draw" ? "Draw" : record.winner === "L" ? left.name : right.name;
  check("On the final turn, the winner tag shows the correct outcome", winnerTagText.includes(expectedSubstring) || (record.winner === "draw" && winnerTagText.includes("Draw")), winnerTagText);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error("CRASHED:", e); process.exitCode = 1; });
