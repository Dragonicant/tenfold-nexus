// Regression tests for request-tampering holes found in a security pass: things a player could do
// by hand-crafting requests from the browser console, not through the UI. Each check here is an
// attack that used to work (or a guard that used to be missing) -- see game/inputRules.js,
// auth.js's requireAuth/token_version, index.js's usernameError/requireAdmin/devToolsAllowed.
// Requires the server already running (node index.js) on :3001, or on SECURITY_TEST_BASE if set.
// Run: node tests/security_test.js
const { testName } = require("./testNames.js");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

const BASE = process.env.SECURITY_TEST_BASE || "http://localhost:3001";
async function req(method, path, { body, token, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
async function makeAccount(prefix) {
  const username = testName(prefix);
  const password = "password123";
  const signup = await req("POST", "/signup", { body: { username, password } });
  return { username, password, token: signup.data.token, status: signup.status };
}

async function main() {
  // ---- Signup: username rules ----
  const bad = [
    ["too long", "a".repeat(21)],
    ["spaces / trailing whitespace", "bob "],
    ["HTML", "<b>x</b>"],
    ["lookalike Unicode", "аdmin1"], // Cyrillic "а"
    ["reserved name", "System"],
  ];
  for (const [label, username] of bad) {
    const r = await req("POST", "/signup", { body: { username, password: "password123" } });
    check(`signup rejects a ${label} username`, r.status === 400, `${r.status} ${JSON.stringify(r.data)}`);
  }
  const acct = await makeAccount("sec");
  check("signup accepts a normal username", acct.status === 201, String(acct.status));
  const caseDup = await req("POST", "/signup", { body: { username: acct.username.toUpperCase(), password: "password123" } });
  check("signup rejects a name that only differs by case", caseDup.status === 409, `${caseDup.status} ${JSON.stringify(caseDup.data)}`);

  // ---- Character creation can't smuggle in unchecked ability ids ----
  const badSlot = await req("POST", "/characters", { token: acct.token, body: { cls: "Magic", aff: "Fire", slot3: "not_a_real_ability" } });
  check("creating a character with an invalid slot3 is rejected", badSlot.status === 400, `${badSlot.status} ${JSON.stringify(badSlot.data)}`);
  const char = (await req("POST", "/characters", { token: acct.token, body: { cls: "Magic", aff: "Fire" } })).data.character;
  check("creating a normal character still works", !!char, "");

  // ---- Slot position must be a whole number or null ----
  for (const slotPosition of ["<img src=x onerror=alert(1)>", 0.5, "0", {}, undefined]) {
    const r = await req("POST", `/characters/${char.id}/activate`, { token: acct.token, body: slotPosition === undefined ? {} : { slotPosition } });
    check(`activate rejects slotPosition ${JSON.stringify(slotPosition)}`, r.status === 400, `${r.status} ${JSON.stringify(r.data)}`);
  }
  const ok0 = await req("POST", `/characters/${char.id}/activate`, { token: acct.token, body: { slotPosition: 0 } });
  check("activate still accepts slot 0", ok0.status === 200 && ok0.data.character.slot_position === 0, JSON.stringify(ok0.data));
  const bench = await req("POST", `/characters/${char.id}/activate`, { token: acct.token, body: { slotPosition: null } });
  check("activate still accepts null (bench)", bench.status === 200 && bench.data.character.slot_position === null, JSON.stringify(bench.data));

  // ---- Unbounded storage ----
  const longKey = await req("POST", "/tutorials/seen", { token: acct.token, body: { key: "x".repeat(65) } });
  check("a 65-character tutorial key is rejected", longKey.status === 400, String(longKey.status));
  let lastTeam;
  for (let i = 0; i < 11; i++) lastTeam = await req("POST", "/teams", { token: acct.token });
  const teams = await req("GET", "/teams", { token: acct.token });
  check("team creation stops at 10", lastTeam.status === 400 && teams.data.teams.length === 10, `${lastTeam.status}, ${teams.data.teams && teams.data.teams.length} teams`);

  // ---- Tokens: malformed, revoked by password change, dead after account deletion ----
  const junk = await req("GET", "/me", { token: `${Buffer.from("not json").toString("base64url")}.abc` });
  check("a malformed token gets 401, not a server error", junk.status === 401, String(junk.status));

  const pw = await makeAccount("pw");
  const changed = await req("POST", "/account/password", { token: pw.token, body: { currentPassword: pw.password, newPassword: "newpassword456" } });
  check("password change succeeds and returns a fresh token", changed.status === 200 && typeof changed.data.token === "string", JSON.stringify(changed.data));
  const oldTok = await req("GET", "/me", { token: pw.token });
  check("the pre-change token is revoked", oldTok.status === 401, String(oldTok.status));
  const newTok = await req("GET", "/me", { token: changed.data.token });
  check("the token returned by the change works", newTok.status === 200, String(newTok.status));

  const del = await makeAccount("del");
  await req("POST", "/account/delete", { token: del.token, body: { password: del.password } });
  const afterDel = await req("GET", "/me", { token: del.token });
  check("a deleted account's token is rejected", afterDel.status === 401, String(afterDel.status));

  // ---- Admin token only in the header ----
  const viaQuery = await req("GET", "/admin/metrics?token=anything");
  check("admin routes ignore ?token= in the URL", viaQuery.status === 403, String(viaQuery.status));

  // ---- Dev tools never answer internet traffic (anything carrying Cloudflare's header) ----
  const cf = { "cf-connecting-ip": "203.0.113.7" };
  const devViaCf = await req("POST", "/dev/reset-cooldown", { token: acct.token, headers: cf });
  check("dev cooldown reset is refused for a request that came through Cloudflare", devViaCf.status === 403, String(devViaCf.status));
  const meViaCf = await req("GET", "/me", { token: acct.token, headers: cf });
  check("/me reports dev tools off for a request that came through Cloudflare", meViaCf.data.user && meViaCf.data.user.devToolsEnabled === false, JSON.stringify(meViaCf.data.user && meViaCf.data.user.devToolsEnabled));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
