// Preload for the super-effective study (tools/se_study.js): `node -r ./tools/se_patch.js <script>` with SE_MULT and
// RES_MULT set loads game/harness.js with a different affinity multiplier -- in memory, for that process only. Nothing on
// disk changes. The two "is this exactly 2.0" checks (Riposte's trigger, the AI's super-effective test) become "> 1" so
// they keep working at any multiplier, which a real change would also have to do.
"use strict";
const fs = require("fs");
const path = require("path");
const Module = require("module");

const SE = Number(process.env.SE_MULT), RES = Number(process.env.RES_MULT);
if (SE && RES) {
  const file = path.join(__dirname, "..", "game", "harness.js");
  let src = fs.readFileSync(file, "utf8");
  const swaps = [
    ["if (AAffinityBeats[attAff]?.includes(defAff)) return 2.0;", `if (AAffinityBeats[attAff]?.includes(defAff)) return ${SE};`],
    ["if (AAffinityBeats[defAff]?.includes(attAff)) return 0.5;", `if (AAffinityBeats[defAff]?.includes(attAff)) return ${RES};`],
    ["affinityMult(oppFighter.aff, aiFighter.aff) === 2.0", "affinityMult(oppFighter.aff, aiFighter.aff) > 1"],
    ["if (aMultUsed === 2.0) superEffectiveHitOn", "if (aMultUsed > 1) superEffectiveHitOn"],
  ];
  for (const [a, b] of swaps) {
    if (!src.includes(a)) throw new Error(`se_patch: harness.js no longer contains: ${a}`);
    src = src.replace(a, b);
  }
  const m = new Module(file, module);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(src, file);
  m.loaded = true;
  require.cache[file] = m;
}
