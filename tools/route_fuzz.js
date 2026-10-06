// Route fuzzer: hits EVERY player-facing route in index.js (as a logged-in throwaway player) with
// junk -- non-numeric/negative/huge ids, wrong-typed fields, malformed JSON -- and reports any 5xx.
// Bad input must always come back as a clean 4xx; a 500 means a route trusted its input. Found
// three real bugs the first time it ran (malformed JSON -> 500, duel targetUserId unchecked,
// non-text chat body). Admin, /dev and account deletion routes are skipped.
//   BASE=http://localhost:3011 node tools/route_fuzz.js     (never point it at prod)
const fs = require("fs");
require("../tests/testAccounts.js"); // deletes this run's throwaway accounts when the run ends
const BASE = process.env.BASE || "http://localhost:3001";
const src = fs.readFileSync(require("path").join(__dirname, "..", "index.js"), "utf8");
const routes = [...src.matchAll(/app\.(get|post|put|delete)\("([^"]+)"/g)].map((m) => ({ method: m[1].toUpperCase(), path: m[2] }))
  .filter((r) => !r.path.startsWith("/admin") && r.path !== "/account/delete" && !r.path.startsWith("/dev/"));
const JUNK_PARAMS = ["abc", "-1", "0", "999999999", "1.5", "%00", "1;DROP", "../../etc"];
const JUNK_BODIES = [
  null, "{not json", "[]", "123", '"str"',
  { id: "x", cls: 123, aff: null, tier: "3", characterIds: "nope", actionId: {}, body: 123, slotPosition: [], quantity: -5, price: 1e308, side: "sideways", tokenType: "Gold", role: "Nope", mode: "x", targetUserId: "abc", name: "x".repeat(5000), boots: "Speed", rules: "x", tactics: 5, key: {} },
  { characterIds: [1e18, -1, "a"], quantity: 1.5, price: "5", tier: 0, slotPosition: 99 },
];
(async () => {
  const name = "fuzz_" + Date.now().toString(36).slice(-6);
  const s = await fetch(BASE + "/signup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: name, password: "password123" }) }).then((r) => r.json());
  const token = s.token;
  await fetch(BASE + "/characters", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify({ cls: "Magic", aff: "Fire" }) });
  const failures = [];
  let calls = 0;
  for (const r of routes) {
    const paths = r.path.includes(":") ? JUNK_PARAMS.map((j) => r.path.replace(/:[A-Za-z]+/g, encodeURIComponent(j))) : [r.path];
    for (const p of paths) {
      const bodies = r.method === "GET" ? [undefined] : JUNK_BODIES;
      for (const b of bodies) {
        const body = b === undefined ? undefined : typeof b === "string" ? b : JSON.stringify(b);
        let res;
        try { res = await fetch(BASE + p + (r.method === "GET" ? "?sinceId=abc&q=%27&limit=-1" : ""), { method: r.method, headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body }); }
        catch (e) { failures.push(`${r.method} ${p} -> NETWORK ${e.message}`); continue; }
        calls++;
        if (res.status >= 500) failures.push(`${r.method} ${p} body=${String(body).slice(0, 60)} -> ${res.status} ${(await res.text()).slice(0, 80)}`);
      }
    }
  }
  console.log(`${routes.length} routes, ${calls} calls, ${failures.length} server errors`);
  process.exitCode = failures.length ? 1 : 0;
  const seen = new Set();
  for (const f of failures) { const key = f.split(" body=")[0].replace(/\/[^/ ]*(?= |$)/, "/*"); if (!seen.has(f.split(" ")[1])) { seen.add(f.split(" ")[1]); console.log("  " + f); } }
  await fetch(BASE + "/account/delete", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify({ password: "password123" }) });
})();
