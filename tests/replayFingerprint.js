// A short fingerprint of one turn's GAME STATE (who's on the field; every fighter's HP, mana and statuses) -- not its log
// text, so wording fixes don't count as a change but anything that alters how the battle plays out does. Shared by
// tools/make_replay_corpus.js (recording) and tests/replay_compat_test.js (checking).
"use strict";
const crypto = require("crypto");

function stateOf(turnRecord) {
  const side = (s) => ({
    active: { aff: s.active.aff, cls: s.active.cls, hp: s.active.hp, maxHp: s.active.maxHp, mana: s.active.mana, maxMana: s.active.maxMana, statuses: s.active.statuses },
    bench: s.bench.map((b) => [b.aff, b.hp, b.isActive, b.alive]),
  });
  return { left: side(turnRecord.left), right: side(turnRecord.right) };
}
const fingerprint = (turnRecord) => crypto.createHash("sha1").update(JSON.stringify(stateOf(turnRecord))).digest("hex").slice(0, 10);

module.exports = { fingerprint, stateOf };
