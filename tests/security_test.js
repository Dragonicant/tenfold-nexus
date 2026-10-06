// Regression tests for request-tampering holes found in a security pass: things a player could do
// by hand-crafting requests from the browser console, not through the UI. Each check here is an
// attack that used to work (or a guard that used to be missing) -- see game/inputRules.js,
// auth.js's requireAuth/token_version, index.js's usernameError/requireAdmin/devToolsAllowed.
// Requires the server already running (node index.js) on :3001, or on SECURITY_TEST_BASE if set.
// Run: node tests/security_test.js
const { uid, testName } = require("./testNames.js");
const { exitAfterCleanup } = require("./testAccounts.js"); // deletes this run's throwaway accounts before exiting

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

  // ---- A brand-new account isn't told "we updated the Privacy Policy" (it just agreed to the current one) ----
  {
    const me = await req("GET", "/me", { token: acct.token });
    check("a new account has the privacy-update notice pre-marked as seen", me.status === 200 && me.data.user.tutorials_seen.includes("privacyUpdateArena"), JSON.stringify(me.data.user && me.data.user.tutorials_seen));
  }

  // ---- Logins renew while the player is active (this test signs with the same dev secret the server uses) ----
  {
    const auth = require("../auth.js");
    const { get: dbGet } = require("../db.js");
    const meId = dbGet("SELECT id, token_version FROM users WHERE username = ?", [acct.username]);
    const DAY = 24 * 60 * 60 * 1000;
    const fresh = await req("GET", "/me", { token: acct.token });
    check("a brand-new login is not renewed on /me", fresh.status === 200 && !fresh.data.refreshedToken);
    const aging = auth.signToken({ userId: meId.id, tv: meId.token_version, sat: Date.now() - 10 * DAY }, 20 * DAY); // 20 days left of 30
    const renewed = await req("GET", "/me", { token: aging });
    check("an aging login is renewed on /me with a fresh 30-day token", renewed.status === 200 && !!renewed.data.refreshedToken && auth.verifyToken(renewed.data.refreshedToken).exp - Date.now() > 29 * DAY);
    const tooOld = auth.signToken({ userId: meId.id, tv: meId.token_version, sat: Date.now() - 200 * DAY }, 20 * DAY);
    check("a login from over 180 days ago is refused even though the token hasn't expired", (await req("GET", "/me", { token: tooOld })).status === 401);
  }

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


  // ---- Name spoofing: lookalike usernames are refused, chat padding is squeezed ----
  {
    const sfx = uid().slice(0, 6);
    const real = `Hall${sfx}`;                      // e.g. "Hallab12cd"
    const orig = await req("POST", "/signup", { body: { username: real, password: "password123" } });
    check("the original name signs up", orig.status === 201, JSON.stringify(orig.data));
    for (const fake of [`HaII${sfx}`, `Ha1l${sfx}`, `Ha_ll${sfx}`, `hall${sfx}`]) {
      const r = await req("POST", "/signup", { body: { username: fake, password: "password123" } });
      check(`a lookalike name (${fake}) is refused`, r.status === 409, JSON.stringify(r.data));
    }
    const guest = await req("POST", "/guest");
    const claim = await req("POST", "/account/claim", { token: guest.data.token, body: { username: `HaI1${sfx}`, password: "password123" } });
    check("a guest can't save its account under a lookalike name either", claim.status === 409, JSON.stringify(claim.data));
    const unrelated = await req("POST", "/signup", { body: { username: `Zed${sfx}`, password: "password123" } });
    check("an unrelated name still signs up fine", unrelated.status === 201);

    const nbsp = " ".repeat(300), zw = "​".repeat(20);
    const msg = await req("POST", "/chat/messages", { token: orig.data.token, body: { body: `hola${nbsp}${zw}xx   and   more` } });
    check("chat squeezes padding (incl. non-breaking spaces) and strips zero-width characters", msg.status === 201 && msg.data.message.body === "hola xx and more", JSON.stringify(msg.data.message && msg.data.message.body));
    const onlyInvisible = await req("POST", "/chat/messages", { token: orig.data.token, body: { body: `${zw}${nbsp}` } });
    check("a message of only invisible characters is still refused", onlyInvisible.status === 400);
    const linkMsg = await req("POST", "/chat/messages", { token: orig.data.token, body: { body: "free coins at freecoins.xyz" } });
    check("a chat message with a link is refused", linkMsg.status === 400 && /link/i.test(linkMsg.data.error || ""), JSON.stringify(linkMsg.data));
    const plainMsg = await req("POST", "/chat/messages", { token: orig.data.token, body: { body: "gg. play tenfold.nexus" } });
    check("a normal message (and the game's own domain) still posts", plainMsg.status === 201, JSON.stringify(plainMsg.data));
    const made = await req("POST", "/characters", { token: orig.data.token, body: { cls: "Magic", aff: "Fire", boots: "Power" } });
    const rename = await req("PUT", `/characters/${made.data.character.id}/name`, { token: orig.data.token, body: { name: "visit evil.xyz" } });
    check("a character can't be named a link", rename.status === 400, JSON.stringify(rename.data));
    const teams = await req("GET", "/teams", { token: orig.data.token });
    const teamId = teams.data.teams && teams.data.teams[0] && teams.data.teams[0].id;
    if (teamId) {
      const teamRename = await req("PUT", `/teams/${teamId}/name`, { token: orig.data.token, body: { name: "discord.gg/scam" } });
      check("a team can't be named a link", teamRename.status === 400, JSON.stringify(teamRename.data));
    }
    // ---- No route over-shares about OTHER players (the page hides it; the data must not carry it) ----
    const lb = await req("GET", "/leaderboard", { token: orig.data.token });
    check("the leaderboard never sends anyone's coin", lb.status === 200 && lb.data.entries.every((e) => !("coin" in e)), JSON.stringify(lb.data.entries[0]));
    const oppMe = await req("GET", "/me", { token: unrelated.data.token });
    if (!oppMe.data.roster.length) await req("POST", "/characters", { token: unrelated.data.token, body: { cls: "Melee", aff: "Slash", boots: "Power" } });
    const oppRoster = (await req("GET", "/me", { token: unrelated.data.token })).data.roster;
    await req("POST", "/duel/challenges", { token: unrelated.data.token, body: { targetUserId: orig.data.user.id, characterIds: [oppRoster[0].id] } });
    const inbox = await req("GET", "/duel/challenges", { token: orig.data.token });
    check("an incoming duel challenge doesn't reveal the challenger's picked fighters",
      inbox.data.incoming.length > 0 && inbox.data.incoming.every((c) => !("challengerCharacterIds" in c)), JSON.stringify(inbox.data.incoming[0]));
    // A 2v2 manual fight: the opponent's unrevealed bench fighter shows class + HP only.
    require("../db.js").run("UPDATE users SET tier = 2, coin = 5000, early_track_starter_aff = 'Fire' WHERE id = ?", [orig.data.user.id]);
    const second = await req("POST", "/characters", { token: orig.data.token, body: { cls: "Melee", aff: "Stab", boots: "Power" } });
    if (second.data.character) await req("POST", `/characters/${second.data.character.id}/activate`, { token: orig.data.token, body: { slotPosition: 1 } });
    await req("POST", "/dev/reset-cooldown", { token: orig.data.token });
    const fight = await req("POST", "/battle/manual/start", { token: orig.data.token, body: { mode: "campaign" } });
    const hiddenBench = fight.data.state ? fight.data.state.right.bench.filter((f) => f.hidden) : [];
    check("a hidden opponent's affinity and level aren't sent", hiddenBench.length > 0 && hiddenBench.every((f) => f.aff === null && f.level === null && f.cls), JSON.stringify(fight.data.state && fight.data.state.right.bench));
    await req("POST", "/battle/manual/forfeit", { token: orig.data.token });
    for (const t of [orig.data.token, unrelated.data.token]) await req("POST", "/account/delete", { token: t, body: { password: "password123" } });
    await req("POST", "/account/delete", { token: guest.data.token, body: {} });
  }

  // ---- The admin health report: admin-only, and nothing in it names a player ----
  {
    check("the health report needs the admin token", (await fetch(BASE + "/admin/health-report")).status === 403);
    if (process.env.ADMIN_TOKEN) {
      const r = await fetch(BASE + "/admin/health-report", { headers: { "X-Admin-Token": process.env.ADMIN_TOKEN } });
      const text = await r.text();
      let report = {};
      try { report = JSON.parse(text); } catch { /* checked below */ }
      check("the health report downloads as a .json file", r.status === 200 && /attachment; filename="tenfold-health-[\d-]+\.json"/.test(r.headers.get("content-disposition") || ""));
      check("the health report has its sections", ["server", "machine", "routes", "slowRequests", "eventLoop", "sql", "db"].every((k) => k in report), Object.keys(report).join());
      check("the health report never includes a username or login token", !text.includes(acct.username) && !text.includes(acct.token));
    }
  }

  // ---- Pages and static files are rate limited too, not just the API ----
  {
    const ip = `203.0.113.${Math.floor(Math.random() * 250) + 1}`; // documentation range
    const statuses = [];
    for (let k = 0; k < 1210; k++) statuses.push((await fetch(BASE + "/health", { headers: { "cf-connecting-ip": ip } })).status);
    check("a loop hitting a non-API route gets cut off after 1200 a minute", statuses.slice(0, 1200).every((s) => s === 200) && statuses.slice(1200).every((s) => s === 429), `${statuses.filter((s) => s === 429).length} refused, first at ${statuses.indexOf(429)}`);
  }

  // ---- Chat history: an old or made-up sinceId can't page back past the newest messages ----
  {
    const latest = await req("GET", "/chat/messages", { token: acct.token });
    const fromStart = await req("GET", "/chat/messages?sinceId=1", { token: acct.token });
    const ids = (r) => (r.data.messages || []).map((m) => m.id).join(",");
    check("sinceId=1 returns no more history than a fresh load", fromStart.status === 200 && ids(fromStart) === ids(latest), `${ids(fromStart).length} vs ${ids(latest).length}`);
    check("chat never returns more than 50 messages", (fromStart.data.messages || []).length <= 50);
    for (const bad of ["-5", "abc", "1e9", "1.5", ""]) {
      const r = await req("GET", `/chat/messages?sinceId=${encodeURIComponent(bad)}`, { token: acct.token });
      check(`chat refuses sinceId=${JSON.stringify(bad)}`, r.status === 400, String(r.status));
    }
  }

  // ---- Framing and script policy: no page may be framed by another site, and each page's policy
  // allows exactly its own inline script (by hash) and no others ----
  {
    const crypto = require("crypto");
    for (const page of ["/", "/battle-replay-viewer.html", "/admin"]) {
      const r = await fetch(BASE + page);
      const html = await r.text();
      const csp = r.headers.get("content-security-policy") || "";
      check(`${page} refuses to be framed`, r.headers.get("x-frame-options") === "DENY" && csp.includes("frame-ancestors 'none'"), csp);
      const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
      const allowed = inline.every((m) => csp.includes(`'sha256-${crypto.createHash("sha256").update(m[1].replace(/\r\n?/g, "\n")).digest("base64")}'`));
      check(`${page} allows its own inline script and no other inline code`, inline.length === 1 && allowed && !/script-src[^;]*unsafe-inline/.test(csp), csp);
    }
    const api = await fetch(BASE + "/leaderboard");
    check("API responses carry the no-framing headers too", api.headers.get("x-frame-options") === "DENY" && /frame-ancestors 'none'/.test(api.headers.get("content-security-policy") || ""));
  }

  // ---- Guest accounts: at most 3 a day from one connection (internet traffic carries Cloudflare's
  // header -- local requests are exempt from rate limits, so the header is what makes this count) ----
  {
    const fakeIp = `198.51.100.${Math.floor(Math.random() * 250) + 1}`; // documentation range, never a real player
    const made = [];
    for (let k = 0; k < 4; k++) made.push(await req("POST", "/guest", { headers: { "cf-connecting-ip": fakeIp } }));
    check("three guest accounts a day from one connection are allowed", made.slice(0, 3).every((r) => r.status === 201), JSON.stringify(made.map((r) => r.status)));
    check("a fourth guest account from the same connection is refused", made[3].status === 429, JSON.stringify(made[3].data));
    for (const g of made.slice(0, 3)) if (g.data.token) await req("POST", "/account/delete", { token: g.data.token, body: {} });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  exitAfterCleanup(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); exitAfterCleanup(1); });
