// Production front door: a tiny reverse proxy that is NEVER restarted by a deploy.
//
//   Cloudflare Tunnel -> gateway (GATEWAY_PORT, 3100) -> game server (index.js, GAME_PORT, 3101)
//
// While the game server restarts for an update (a few seconds), requests would otherwise fail and
// players would get Cloudflare's own error page. Instead, the gateway answers them itself:
//   - a page load gets public/maintenance.html ("Update in progress", auto-retries);
//   - an API call gets 503 { code: "maintenance" }, which the open dashboard turns into an
//     "Updating..." overlay and reloads itself once the game is back (see index.html's api()).
//
// It deliberately stays dumb -- no dependencies, no game logic, no state -- so it has no reason to
// ever change or crash. It forwards every header untouched (Cloudflare's cf-connecting-ip included,
// which the game server's rate limiting relies on). Loopback only, same as index.js.
// Run by pm2 as "tenfold-gateway" (see ecosystem.config.js).
const http = require("http");
const fs = require("fs");
const path = require("path");

const GATEWAY_PORT = Number(process.env.GATEWAY_PORT || 3100);
const GAME_PORT = Number(process.env.GAME_PORT || 3101);
const HOSTS = process.env.HOST ? [process.env.HOST] : ["127.0.0.1", "::1"];
const MAINTENANCE_HTML = fs.readFileSync(path.join(__dirname, "public", "maintenance.html"));
// No keep-alive to the game server: Node closes an idle connection after 5 s, and a request sent on
// a pooled socket at that exact moment gets reset -- which would show a player the "Updating"
// overlay (and reload their page) with no update happening. A fresh loopback connection per request
// costs next to nothing.
const agent = new http.Agent({ keepAlive: false });

function sendMaintenance(req, res) {
  if (res.headersSent) { res.destroy(); return; }
  const wantsPage = req.method === "GET" && /text\/html/.test(req.headers.accept || "");
  res.writeHead(503, wantsPage
    ? { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "5" }
    : { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": "5" });
  res.end(wantsPage ? MAINTENANCE_HTML : JSON.stringify({ error: "The game is updating -- back in a few seconds", code: "maintenance" }));
}

function handle(req, res, retried = false) {
  const upstream = http.request({
    host: "127.0.0.1", port: GAME_PORT, method: req.method, path: req.url, headers: req.headers, agent,
  }, (up) => {
    res.writeHead(up.statusCode, up.headers);
    up.pipe(res);
  });
  // Game server down or restarting (refused), or it went away mid-request (reset): tell the
  // player it's an update rather than letting the connection fail. A body-less read (GET/HEAD) is
  // safe to try once more first, so a one-off hiccup never shows the update screen.
  upstream.on("error", () => {
    if (!retried && !res.headersSent && (req.method === "GET" || req.method === "HEAD")) {
      setTimeout(() => handle(req, res, true), 150);
      return;
    }
    sendMaintenance(req, res);
  });
  if (req.method === "GET" || req.method === "HEAD") upstream.end();
  else req.pipe(upstream);
}

for (const host of HOSTS) {
  const server = http.createServer(handle);
  server.on("error", (err) => {
    if (host === "::1" && HOSTS.length > 1 && (err.code === "EADDRNOTAVAIL" || err.code === "EAFNOSUPPORT")) return; // no IPv6 loopback -- fine
    throw err;
  });
  server.listen(GATEWAY_PORT, host, () => console.log(`Gateway on ${host.includes(":") ? `[${host}]` : host}:${GATEWAY_PORT} -> game on 127.0.0.1:${GAME_PORT}`));
}
