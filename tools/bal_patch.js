// Preload for balance searches (tools/balance_search.js): `node -r ./tools/se_patch.js -r ./tools/bal_patch.js <script>`
// with BAL_PATCH set to JSON like {"basic.Smash.power":125,"class.Magic.defense":100} changes the engine's data tables
// in memory for that process only. Nothing on disk changes. Keys: basic.<Affinity>.<field>, class.<Class>.<field>.
"use strict";
const spec = process.env.BAL_PATCH ? JSON.parse(process.env.BAL_PATCH) : null;
if (spec) {
  const h = require("../game/harness.js");
  for (const [key, value] of Object.entries(spec)) {
    const [table, name, field] = key.split(".");
    const t = table === "basic" ? h.BASICS : table === "class" ? h.CLASSES : null;
    if (!t || !t[name] || !(field in t[name])) throw new Error(`bal_patch: unknown key ${key}`);
    t[name][field] = value;
  }
}
