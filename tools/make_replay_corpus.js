#!/usr/bin/env node
// Records a fixed set of battles for one battle-rules version into tests/fixtures/replay_corpus/rules-<N>.json.gz, for
// tests/replay_compat_test.js: every stored battle must keep replaying exactly the same, turn by turn, forever. That's
// what the rules-version system promises (game/scenario.js CURRENT_RULES) -- this is how it's checked.
//
//   node tools/make_replay_corpus.js            record the CURRENT rules version (refuses if its file exists)
//   node tools/make_replay_corpus.js 2          record a given older version
//   node tools/make_replay_corpus.js all        record every version that has no file yet
//
// Run it once when CURRENT_RULES is bumped. NEVER regenerate an existing file to make the test pass -- a mismatch means
// an engine change altered old battles; put the old behaviour behind `rules < N` instead.
//
// Each entry is stored the way index.js's saveBattle stores a battle (instantiated starting teams, the actionLog and the
// rules version), plus the expected outcome and a short fingerprint of every turn's state.
"use strict";
const fs = require("fs");
const zlib = require("zlib");
const path = require("path");
const { runBattleFromTeams, instantiateTeams } = require("../game/battleEngine.js");
const { CURRENT_RULES } = require("../game/scenario.js");
const { abilityOptions } = require("../game/harness.js");
const { CONDITIONS, STATUS_KEYS, AFFINITIES, CLASSES } = require("../game/tactics.js");
const { fingerprint } = require("../tests/replayFingerprint.js");

const DIR = path.join(__dirname, "..", "tests", "fixtures", "replay_corpus");
const BATTLES = 150;
const MAX_TURNS = 200;

// A small seeded PRNG, so a version's corpus can be regenerated identically while it's being built (and so a bad seed
// is reproducible). Math.random is swapped for it while battles run: NPC move picks and speed-tie flips use it.
function mulberry32(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function buildCorpus(rules) {
  const realRandom = Math.random;
  Math.random = mulberry32(1000 + rules);
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const chance = (p) => Math.random() < p;
  const ALL = Object.entries({ Magic: ["Water", "Fire", "Nature"], Melee: ["Slash", "Stab", "Smash"], Ranged: ["Bow", "LightCrossbow", "HeavyCrossbow"], Wark: ["Wark"] })
    .flatMap(([cls, affs]) => affs.map((aff) => ({ cls, aff })));
  let charId = 1;

  function randomCondition() {
    const c = pick(CONDITIONS);
    const leaf = { type: c.id };
    if (c.needsValue === "percent") leaf.value = 10 + Math.floor(Math.random() * 80);
    if (c.needsValue === "statusKey") leaf.value = pick(STATUS_KEYS);
    if (c.needsValue === "affinity") leaf.value = pick(AFFINITIES);
    if (c.needsValue === "class") leaf.value = pick(CLASSES);
    if (chance(0.2)) leaf.not = true;
    return leaf;
  }
  function randomTactics(teamIds, myId) {
    const mates = teamIds.filter((id) => id !== myId);
    const action = () => {
      const t = pick(["slot2", "slot3", "slot4", "special", ...(mates.length ? ["switch", "switch"] : [])]);
      return t === "switch" ? { type: "switch", targetCharacterId: pick(mates) } : { type: t };
    };
    const rules = Array.from({ length: Math.floor(Math.random() * 5) }, () => {
      const n = 1 + Math.floor(Math.random() * 2);
      const condition = n === 1 ? randomCondition() : { join: pick(["all", "any"]), conditions: [randomCondition(), randomCondition()] };
      return { condition, action: action() };
    });
    return { rules, fallback: chance(0.3) ? action() : { type: "slot1" } };
  }
  function randomTeam(size, player, fairFight) {
    const ids = Array.from({ length: size }, () => charId++);
    return ids.map((id) => {
      const { cls, aff } = pick(ALL);
      const o = abilityOptions({ cls, aff });
      const f = {
        cls, aff, charId: id, level: fairFight ? 50 : 1 + Math.floor(Math.random() * 100), fairFight,
        boots: pick(["Fast", "Power", "Tank"]),
        slot3: o.slot3choices.length ? pick(o.slot3choices).id : null,
        slot4: o.slot4choices.length ? pick(o.slot4choices).id : null,
        special: o.specialChoices.length ? pick(o.specialChoices).id : null,
      };
      if (player) { f.isPlayerCharacter = true; f.tacticsRules = randomTactics(ids, id); }
      return f;
    });
  }

  const battles = [];
  try {
    for (let i = 0; i < BATTLES; i++) {
      const size = 1 + Math.floor(Math.random() * 5);
      const fairFight = chance(0.5);
      // Mostly player-vs-player (Tactics on both sides, like the Arena and duels), some player-vs-NPC (the AI scorer).
      const L = randomTeam(size, true, fairFight), R = randomTeam(size, chance(0.7), fairFight);
      const { teamL, teamR } = instantiateTeams(L, R);
      const res = runBattleFromTeams(teamL, 0, teamR, 0, MAX_TURNS, rules);
      battles.push({
        startTeamL: res.startTeamL, startActiveL: res.startActiveL, startTeamR: res.startTeamR, startActiveR: res.startActiveR,
        actionLog: res.actionLog, rules, maxTurns: MAX_TURNS,
        expect: { winner: res.winner, turns: res.turnRecords.length, fingerprints: res.turnRecords.map(fingerprint) },
      });
    }
  } finally {
    Math.random = realRandom;
  }
  return battles;
}

function coverage(battles) {
  const logs = (b) => b.expect.fingerprints.length;
  const actionIds = new Set(battles.flatMap((b) => b.actionLog.flatMap((e) => [e.a, e.b])));
  const doubleSwitches = battles.filter((b) => b.actionLog.some((e) => e.a.startsWith("switch_") && e.b.startsWith("switch_"))).length;
  return { battles: battles.length, turns: battles.reduce((n, b) => n + logs(b), 0), distinctActions: actionIds.size, withDoubleSwitch: doubleSwitches,
    withHealOther: battles.filter((b) => b.actionLog.some((e) => e.a === "heal_other" || e.b === "heal_other")).length,
    draws: battles.filter((b) => b.expect.winner === "draw").length };
}

if (require.main === module) {
  const arg = process.argv[2];
  const versions = arg === "all" ? Array.from({ length: CURRENT_RULES }, (_, i) => i + 1) : [arg ? Number(arg) : CURRENT_RULES];
  fs.mkdirSync(DIR, { recursive: true });
  for (const rules of versions) {
    if (!(rules >= 1 && rules <= CURRENT_RULES)) { console.error(`No such rules version: ${rules}`); process.exit(1); }
    const file = path.join(DIR, `rules-${rules}.json.gz`);
    if (fs.existsSync(file)) { console.log(`rules-${rules}.json.gz already exists -- left alone (never regenerate an existing version)`); continue; }
    const battles = buildCorpus(rules);
    fs.writeFileSync(file, zlib.gzipSync(JSON.stringify({ rules, recordedAt: new Date().toISOString(), battles }), { level: 9 }));
    console.log(`rules-${rules}.json.gz: ${JSON.stringify(coverage(battles))}, ${Math.round(fs.statSync(file).size / 1024)} KB`);
  }
}

module.exports = { buildCorpus };
