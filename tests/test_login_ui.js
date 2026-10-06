// Drives the REAL login/signup page against the REAL running server with jsdom, simulating
// actual typing and clicking -- not calling internal functions directly. Requires the server to
// already be running on :3001 (node index.js), or BASE. Run: BASE=http://localhost:3011 node tests/test_login_ui.js
const { testName } = require("./testNames.js");
require("./testAccounts.js"); // deletes this run's throwaway accounts when the run ends
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");
const BASE = (process.env.BASE || "http://localhost:3001").replace(/\/$/, "") + "/";

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}

function newPage(presetLocalStorage, fetchOverride) {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    // index.html now loads public/strings.js via <script src>, not just an inline <script> --
    // jsdom won't fetch external subresources at all unless resources: "usable" is set, which
    // is why this started throwing "STRINGS is not defined" once that split landed.
    resources: "usable",
    url: BASE,
    pretendToBeVisual: true,
    // JSDOM executes inline <script> tags synchronously DURING parsing -- by the time the
    // constructor call above returns, the page's own boot() has already run and already
    // checked localStorage. Setting localStorage AFTER construction (as this used to do) meant
    // every "restore an existing session" test was seeding the token too late for boot() to
    // ever see it. beforeParse fires on the window before any parsing/script execution starts,
    // which is the only point pre-seeded state actually arrives in time.
    beforeParse(window) {
      window.fetch = fetchOverride || ((url, opts) => fetch(new URL(url, BASE), opts));
      if (presetLocalStorage) for (const [k, v] of Object.entries(presetLocalStorage)) window.localStorage.setItem(k, v);
    },
  });
  return dom;
}
function type(input, value) {
  const setter = Object.getOwnPropertyDescriptor(input.__proto__, "value").set;
  setter.call(input, value);
  input.dispatchEvent(new input.ownerDocument.defaultView.Event("input", { bubbles: true }));
}
async function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function waitFor(fn, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true;
    await wait(20);
  }
  return false;
}

async function testSignupValidation() {
  const dom = newPage();
  await wait(50);
  const { document } = dom.window;
  document.querySelector(".switch-mode a").click(); // page defaults to login -- these checks are signup-specific
  await wait(20);
  type(document.getElementById("username"), "ab"); // too short
  type(document.getElementById("password"), "longenough");
  document.querySelector("button.primary").click();
  await wait(30);
  check("Short username is rejected client-side without hitting the server", document.querySelector(".error-box").classList.contains("show") && document.querySelector(".error-box").textContent.includes("3 characters"));

  type(document.getElementById("username"), "realuser1");
  type(document.getElementById("password"), "short");
  document.querySelector("button.primary").click();
  await wait(30);
  check("Short password is rejected client-side", document.querySelector(".error-box").textContent.includes("6 characters"));

  type(document.getElementById("username"), "realuser1");
  type(document.getElementById("password"), "longenough");
  document.querySelector("button.primary").click();
  await wait(30);
  check("Signup without confirming age 13+ is rejected client-side", document.querySelector(".error-box").textContent.includes("13 or older"));

  document.getElementById("age-confirm").click();
  document.querySelector("button.primary").click();
  await wait(30);
  check("Signup without agreeing to the Privacy Policy is rejected client-side", document.querySelector(".error-box").textContent.includes("Privacy Policy"));
  await wait(200); dom.window.close();
}

async function testLoginModeHasNoConsentCheckboxes() {
  const dom = newPage();
  await wait(50);
  const { document } = dom.window; // defaults to login mode
  check("Login mode (not signup) has no age-confirm checkbox", !document.getElementById("age-confirm"));
  check("Login mode (not signup) has no agree-policy checkbox", !document.getElementById("agree-policy"));
  await wait(200); dom.window.close();
}

async function testRealSignupAndDashboard() {
  const dom = newPage();
  await wait(50);
  const { document } = dom.window;
  document.querySelector(".switch-mode a").click(); // page defaults to login -- switch to signup first
  await wait(20);
  const uniqueName = testName("player"); // signup names are capped at 20 chars (index.js usernameError)
  type(document.getElementById("username"), uniqueName);
  type(document.getElementById("password"), "hunter22");
  document.getElementById("age-confirm").click();
  document.getElementById("agree-policy").click();
  document.querySelector("button.primary").click();

  // A brand new account has no characters, so signup now lands on the type-chart picker
  // (public/typechart.js) instead of the dashboard -- the account is "confronted with" it before
  // it can see anything else.
  const reachedPicker = await waitFor(() => document.querySelector(".typechart-heading")?.textContent.includes("Choose your first fighter"));
  check("Real signup against the live server reaches the type-chart picker (not the dashboard yet)", reachedPicker, document.body.textContent.slice(0, 200));
  check("Token was actually stored for session persistence", !!dom.window.localStorage.getItem("pbbg_token"));
  check("The picker has no Cancel button on this mandatory first pick", !document.querySelector(".typechart-actions button")?.textContent.includes("Cancel"));

  // Click the Water node, then lock it in -- a real click + a real POST /characters against the
  // live server, same as everything else in this file drives the real thing rather than calling
  // internal functions directly.
  document.querySelector('[data-aff="Water"]').dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  await wait(30);
  const lockBtn = [...document.querySelectorAll(".typechart-actions button")].find((b) => b.textContent.includes("Lock in"));
  check("Selecting an affinity reveals a Lock in button", !!lockBtn);
  lockBtn.click();

  const reachedDashboard = await waitFor(() => document.querySelector("h1 img")?.title.includes("Welcome, " + uniqueName));
  check("Locking in the first fighter proceeds to the dashboard", reachedDashboard, document.body.textContent.slice(0, 200));
  check("Dashboard shows starting coin (100)", document.body.textContent.includes("100"));

  const rosterLoaded = await waitFor(() => document.querySelector(".char-row")?.textContent.includes("Water Magic"));
  check("The fighter picked on the type chart actually landed in the roster (fetched from /me, not hardcoded)", rosterLoaded, document.querySelector(".char-row")?.textContent);

  await wait(200); dom.window.close();
  return { uniqueName };
}

async function testDuplicateUsernameShowsRealServerError(uniqueName) {
  const dom = newPage();
  await wait(50);
  const { document } = dom.window;
  document.querySelector(".switch-mode a").click(); // switch to signup
  await wait(20);
  type(document.getElementById("username"), uniqueName); // already taken from the previous test
  type(document.getElementById("password"), "hunter22");
  document.getElementById("age-confirm").click();
  document.getElementById("agree-policy").click();
  document.querySelector("button.primary").click();
  const gotError = await waitFor(() => document.querySelector(".error-box")?.textContent.includes("already taken"));
  check("Signing up with a taken username shows the REAL server error, not a generic one", gotError, document.querySelector(".error-box")?.textContent);
  await wait(200); dom.window.close();
}

async function testLoginWrongPasswordThenCorrect(uniqueName) {
  const dom = newPage();
  await wait(50);
  const { document } = dom.window; // page defaults to the login screen already

  type(document.getElementById("username"), uniqueName);
  type(document.getElementById("password"), "wrongpassword");
  document.querySelector("button.primary").click();
  const gotError = await waitFor(() => document.querySelector(".error-box")?.textContent.includes("Invalid username or password"));
  check("Wrong password on login shows the real server rejection", gotError);

  type(document.getElementById("password"), "hunter22");
  document.querySelector("button.primary").click();
  const loggedIn = await waitFor(() => document.querySelector("h1 img")?.title.includes("Welcome, " + uniqueName));
  check("Correct password after a failed attempt still logs in successfully", loggedIn);
  await wait(200); dom.window.close();
}

async function testPasswordShowHideToggle() {
  const dom = newPage();
  await wait(50);
  const { document } = dom.window;
  const pwInput = document.getElementById("password");
  check("Password field starts masked", pwInput.type === "password");
  document.querySelector(".toggle-pw").click();
  check("Clicking the toggle reveals the password as plain text", pwInput.type === "text");
  document.querySelector(".toggle-pw").click();
  check("Clicking it again re-masks it", pwInput.type === "password");
  await wait(200); dom.window.close();
}

async function testModeToggleBetweenLoginAndSignup() {
  const dom = newPage();
  await wait(50);
  const { document } = dom.window;
  check("Page defaults to the login screen", document.querySelector("h1").textContent.includes("Welcome back"));
  document.querySelector(".switch-mode a").click();
  check("Clicking the link switches to signup", document.querySelector("h1").textContent.includes("Create your account"));
  document.querySelector(".switch-mode a").click();
  check("Clicking it again switches back to login", document.querySelector("h1").textContent.includes("Welcome back"));
  await wait(200); dom.window.close();
}

async function testSessionRestoresOnFreshPageLoad(uniqueName) {
  // Log in once to get a real, valid token.
  const dom1 = newPage();
  await wait(50);
  type(dom1.window.document.getElementById("username"), uniqueName);
  type(dom1.window.document.getElementById("password"), "hunter22");
  dom1.window.document.querySelector("button.primary").click();
  await waitFor(() => dom1.window.document.querySelector("h1")?.textContent.includes("Welcome, "));
  const token = dom1.window.localStorage.getItem("pbbg_token");
  check("Got a real token from login to test persistence with", !!token);
  await wait(200); dom1.window.close();

  // Simulate a fresh page load (new JSDOM instance) with that token already in localStorage,
  // exactly like a real browser tab reopening the page after the token was saved.
  const dom2 = newPage({ pbbg_token: token });
  const restored = await waitFor(() => dom2.window.document.querySelector("h1 img")?.title.includes("Welcome, " + uniqueName));
  check("A fresh page load with a valid stored token restores the session automatically, no re-login needed", restored);

  // And logging out should clear it and return to login on a subsequent load.
  dom2.window.document.querySelector("button.logout").click();
  check("Logout returns to the login screen immediately", dom2.window.document.querySelector("h1").textContent.includes("Welcome back"));
  check("Logout actually clears the stored token", !dom2.window.localStorage.getItem("pbbg_token"));
  await wait(200); dom2.window.close();

  const dom4 = newPage({ pbbg_token: "garbage.token" });
  const fellBackToLogin = await waitFor(() => dom4.window.document.querySelector("h1")?.textContent.includes("Welcome back"));
  check("A garbage/invalid stored token gracefully falls back to the login screen, not an error page", fellBackToLogin);
  await wait(200); dom4.window.close();
}

// The picker's Lock in for the two other paths it serves: a Wark first pick (Wark is picked from the
// chart's center, not a class ring) and recruiting a second fighter from the dashboard (the
// cancelable picker). Both go through the same Lock in handler that once broke every signup.
// A rate-limited (429) or otherwise failing /me on page load must NOT sign the player out: the login
// is untouched, and they get a retry. (It used to wipe the token on ANY error, so a player who had
// just tripped the rate limit spam-clicking was logged out by the reload.)
async function testBootErrorKeepsLogin() {
  let meCalls = 0;
  const stub = (url) => {
    if (String(url).endsWith("/me")) {
      meCalls++;
      return Promise.resolve(new Response(JSON.stringify({ error: "Too many requests" }), { status: meCalls === 1 ? 429 : 500, headers: { "Content-Type": "application/json" } }));
    }
    return Promise.resolve(new Response("{}", { status: 200 }));
  };
  const dom = newPage({ pbbg_token: "some-saved-token" }, stub);
  const { document } = dom.window;
  const shown = await waitFor(() => document.querySelector(".notice-box button"));
  check("a failing /me on page load shows a retry instead of the login form", !!shown && !document.getElementById("username"));
  check("...and the saved login is kept", dom.window.localStorage.getItem("pbbg_token") === "some-saved-token");
  document.querySelector(".notice-box button").click();
  await wait(100);
  check("Try again re-asks the server (and still doesn't sign out on another failure)", meCalls === 2 && dom.window.localStorage.getItem("pbbg_token") === "some-saved-token");
  dom.window.close();
}

// An expired login (a 401 session_expired) lands on the login screen with its notice INSIDE the centered stack -- a loose
// sibling in #root used to push the card off to the left.
async function testExpiredLoginLayout() {
  const stub = (url) => Promise.resolve(new Response(JSON.stringify({ error: "Not authenticated", code: "session_expired" }), { status: 401, headers: { "Content-Type": "application/json" } }));
  const dom = newPage({ pbbg_token: "an-expired-token" }, stub);
  const { document } = dom.window;
  const shown = await waitFor(() => document.querySelector(".auth-notice"));
  const root = document.getElementById("root");
  check("an expired login shows the login screen with its notice", !!shown && !!document.getElementById("username") && /expired/i.test(document.querySelector(".auth-notice").textContent));
  check("...the notice sits inside the centered stack, so the card stays centered", root.children.length === 1 && root.firstElementChild.classList.contains("auth-stack") && root.firstElementChild.contains(document.querySelector(".auth-notice")) && root.firstElementChild.contains(document.querySelector(".card")));
  check("...and the expired token is cleared", dom.window.localStorage.getItem("pbbg_token") === null);
  dom.window.close();
}

async function testWarkFirstPickAndRecruit() {
  const api = (p, token, body) => fetch(new URL(p, BASE), { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
  const signup = await api("/signup", null, { username: testName("warkpick"), password: "hunter22" });
  const token = signup.token;

  let dom = newPage({ pbbg_token: token });
  let { document } = dom.window;
  const onPicker = await waitFor(() => !!document.querySelector('[data-aff="Wark"]'));
  check("An account with no fighters lands on the picker", onPicker);
  document.querySelector('[data-aff="Wark"]').dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  await wait(30);
  const lockWark = [...document.querySelectorAll(".typechart-actions button")].find((b) => b.textContent.includes("Lock in"));
  check("Selecting Wark reveals a Lock in button", !!lockWark);
  lockWark && lockWark.click();
  const warkIn = await waitFor(() => document.querySelector(".char-row")?.textContent.includes("Wark"), 3000);
  check("Locking in Wark as the first fighter reaches the dashboard with Wark on the roster", warkIn, document.body.textContent.slice(0, 200));
  await wait(200); dom.window.close();

  // Recruiting needs Tier 2 and 1000 coin (game/tiers.js).
  require("../db.js").run("UPDATE users SET tier = 2, coin = 5000 WHERE id = ?", [signup.user.id]);
  dom = newPage({ pbbg_token: token });
  ({ document } = dom.window);
  const recruitBtn = await waitFor(() => [...document.querySelectorAll("button")].some((b) => b.textContent.startsWith("Recruit Fighter") && !b.disabled), 3000)
    && [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("Recruit Fighter"));
  check("At Tier 2 with enough coin, the Recruit Fighter button is available", !!recruitBtn);
  if (recruitBtn) {
    recruitBtn.click();
    await waitFor(() => !!document.querySelector('[data-aff="Fire"]'));
    document.querySelector('[data-aff="Fire"]').dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    await wait(30);
    const lockFire = [...document.querySelectorAll(".typechart-actions button")].find((b) => b.textContent.includes("Lock in"));
    check("The recruit picker offers Lock in (and it's a cancelable picker)", !!lockFire && [...document.querySelectorAll(".typechart-actions button")].some((b) => b.textContent.includes("Cancel")));
    lockFire && lockFire.click();
    const recruited = await waitFor(() => [...document.querySelectorAll(".char-row")].some((r) => r.textContent.includes("Fire")), 3000);
    check("Recruiting through the picker adds the second fighter", recruited);
  }
  await wait(200); dom.window.close();
  await api("/account/delete", token, { password: "hunter22" });
}

async function main() {
  await testSignupValidation();
  await testLoginModeHasNoConsentCheckboxes();
  const { uniqueName } = await testRealSignupAndDashboard();
  await testDuplicateUsernameShowsRealServerError(uniqueName);
  await testLoginWrongPasswordThenCorrect(uniqueName);
  await testPasswordShowHideToggle();
  await testModeToggleBetweenLoginAndSignup();
  await testSessionRestoresOnFreshPageLoad(uniqueName);
  await testBootErrorKeepsLogin();
  await testExpiredLoginLayout();
  await testWarkFirstPickAndRecruit();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => { console.error("CRASHED:", e); process.exitCode = 1; });
