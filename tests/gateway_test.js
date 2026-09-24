// gateway.js (the production front door) in front of a stand-in "game" server that goes down and
// comes back, the way the real one does during a deploy. Self-contained: needs no running server.
// Run: node tests/gateway_test.js
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");

const GATEWAY_PORT = 3190, GAME_PORT = 3191;
let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; } else { failed++; console.log(`FAIL: ${name}${detail ? " -- " + detail : ""}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(p, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${GATEWAY_PORT}${p}`, { headers });
  return { status: res.status, type: res.headers.get("content-type") || "", body: await res.text() };
}

function startGame() {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json", "X-From-Game": "yes" });
      res.end(JSON.stringify({ method: req.method, url: req.url, cf: req.headers["cf-connecting-ip"] || null, body }));
    });
  });
  return new Promise((r) => server.listen(GAME_PORT, "127.0.0.1", () => r(server)));
}

async function main() {
  const gateway = spawn(process.execPath, [path.join(__dirname, "..", "gateway.js")], {
    env: { ...process.env, GATEWAY_PORT: String(GATEWAY_PORT), GAME_PORT: String(GAME_PORT), HOST: "127.0.0.1" }, stdio: "ignore",
  });
  try {
    await sleep(600);
    let game = await startGame();

    // Game up: everything passes straight through, headers and bodies included.
    const up = await get("/battles?x=1", { "cf-connecting-ip": "203.0.113.7" });
    const echoed = JSON.parse(up.body || "{}");
    check("with the game up, requests are proxied", up.status === 200 && echoed.url === "/battles?x=1", up.body);
    check("Cloudflare's client-IP header is forwarded (the game's rate limiting keys on it)", echoed.cf === "203.0.113.7", up.body);
    const post = await fetch(`http://127.0.0.1:${GATEWAY_PORT}/chat/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"body":"hi"}' }).then((r) => r.json());
    check("request bodies are forwarded", post.method === "POST" && post.body === '{"body":"hi"}', JSON.stringify(post));

    // Game down (mid-update): the gateway answers for it.
    await new Promise((r) => game.close(r));
    const page = await get("/", { Accept: "text/html" });
    check("a page load gets the Update in progress page", page.status === 503 && /text\/html/.test(page.type) && page.body.includes("Update in progress"), `${page.status} ${page.type}`);
    const apiCall = await get("/me", { Accept: "application/json" });
    const apiBody = JSON.parse(apiCall.body || "{}");
    check("an API call gets 503 code:maintenance", apiCall.status === 503 && apiBody.code === "maintenance", apiCall.body);

    // Game back: straight back to proxying, with no gateway restart.
    game = await startGame();
    const back = await get("/me");
    check("once the game is back, requests go through again", back.status === 200 && JSON.parse(back.body).url === "/me", back.body);
    await new Promise((r) => game.close(r));
  } finally {
    gateway.kill();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}
main().catch((e) => { console.error("CRASHED:", e); process.exitCode = 1; });
