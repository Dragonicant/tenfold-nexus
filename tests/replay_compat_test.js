// Old replays must never change. Every battle in tests/fixtures/replay_corpus/ (recorded per battle-rules version by
// tools/make_replay_corpus.js, stored the way saveBattle stores a real battle) is replayed under its own rules version
// and compared turn by turn with what was recorded: same winner, same length, same game state every turn.
//
// A failure means an engine change altered how battles that were ALREADY FOUGHT play out -- players' stored replays
// would silently change or break. Fix the engine (put the new behaviour behind `rules >= N` and bump CURRENT_RULES in
// game/scenario.js), never the fixture. Run: npm run test:replays (also part of npm test). No server needed.
"use strict";
const fs = require("fs");
const zlib = require("zlib");
const path = require("path");
const { replayBattleFromLog } = require("../game/battleEngine.js");
const { CURRENT_RULES } = require("../game/scenario.js");
const { fingerprint, stateOf } = require("./replayFingerprint.js");

const DIR = path.join(__dirname, "fixtures", "replay_corpus");
let passed = 0, failed = 0;
const check = (name, ok, detail) => { if (ok) passed++; else { failed++; console.log(`FAIL: ${name}${detail ? ` -- ${detail}` : ""}`); } };

const files = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => /^rules-\d+\.json\.gz$/.test(f)).sort() : [];
check("there is a recorded corpus for the CURRENT rules version", files.includes(`rules-${CURRENT_RULES}.json.gz`),
  `no rules-${CURRENT_RULES}.json.gz -- run: node tools/make_replay_corpus.js`);

for (const file of files) {
  const { rules, battles } = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DIR, file))).toString("utf8"));
  const broken = [];
  battles.forEach((b, i) => {
    let r;
    try { r = replayBattleFromLog(b.startTeamL, b.startActiveL, b.startTeamR, b.startActiveR, b.actionLog, rules); }
    catch (e) { broken.push(`battle ${i}: replay threw "${e.message}"`); return; }
    const got = r.turnRecords.map(fingerprint);
    const turn = b.expect.fingerprints.findIndex((fp, t) => got[t] !== fp);
    if (r.winner !== b.expect.winner || got.length !== b.expect.turns || turn !== -1) {
      const at = turn === -1 ? Math.min(got.length, b.expect.turns) : turn;
      const detail = r.turnRecords[at] ? ` now: ${JSON.stringify(stateOf(r.turnRecords[at]))}` : "";
      broken.push(`battle ${i}: first differs at turn ${at + 1} (winner ${b.expect.winner} -> ${r.winner}, ${b.expect.turns} -> ${got.length} turns)${detail}`);
    }
  });
  check(`${file}: all ${battles.length} recorded battles replay exactly as recorded`, broken.length === 0,
    `${broken.length} changed. ${broken.slice(0, 3).join(" | ")}`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
