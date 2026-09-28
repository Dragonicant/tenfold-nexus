// pm2 process config -- run with: pm2 start ecosystem.config.js --env production
// Restarts on crash, captures stdout/stderr to logs/ instead of a terminal that closes when you
// log out, and keeps the server running across reboots once `pm2 save` + `pm2 startup` are set up
// (see the deploy notes in README-style comments below).
module.exports = {
  apps: [
    {
      // PRODUCTION ONLY -- this runs from the separate prod checkout (see CLAUDE.md's "Production"
      // section), never from the dev folder. The GAME server: restarted by every deploy, on 3101
      // behind the gateway below (Cloudflare never talks to it directly).
      name: "tenfold-prod",
      script: "index.js",
      // Secrets (TOKEN_SECRET, ADMIN_TOKEN) come from the prod checkout's own gitignored
      // .env.production. Node refuses to start if the file is missing, so prod can never boot
      // without them.
      node_args: ["--env-file=.env.production"],
      // Exactly ONE instance, in fork mode -- not pm2's cluster mode. Two reasons this app can't
      // safely run as more than one process yet:
      //   1. game/manualBattle.js keeps in-progress manual battle sessions in a plain in-memory
      //      Map, not a shared store. With more than one instance behind pm2's round-robin, a
      //      player's next request could land on a DIFFERENT instance than the one holding their
      //      session, and just 404 ("No manual battle in progress") for no reason they caused.
      //   2. db.js opens one single-file SQLite database. WAL mode (already on) lets readers and
      //      A writer overlap, but it's still one file with one real writer's worth of write
      //      throughput -- more instances just means more contention on the same lock, not more
      //      capacity.
      // Scale this by giving the one instance more CPU/RAM, not by raising `instances` -- that
      // needs session state and the DB both moved to something shared across processes first.
      instances: 1,
      exec_mode: "fork",
      // Crash-loop protection: if it dies again within 30s of starting, that's a real startup
      // failure (bad config, port in use, etc.), not a transient blip -- pm2 backs off and gives
      // up after max_restarts rather than spinning forever and flooding the log.
      min_uptime: "30s",
      max_restarts: 10,
      restart_delay: 2000,
      // TOKEN_SECRET is deliberately NOT set here -- this file is meant to be safe to commit, and
      // auth.js already refuses to boot under NODE_ENV=production without a real one (it comes
      // from .env.production, see node_args above).
      env_production: {
        NODE_ENV: "production",
        PORT: 3101,
      },
      out_file: "logs/out.log",
      error_file: "logs/error.log",
      time: true, // timestamp every log line
      max_memory_restart: "500M",
      // Graceful stops on Windows: pm2's usual stop signal just kills a process there, so it sends a
      // "shutdown" message instead (index.js listens for it), then waits up to kill_timeout for the
      // server to finish in-flight requests, write its buffered health logs and fold the WAL back into
      // game.db. (pm2's default wait is 1.6 s; index.js gives up by itself after 10 s.)
      shutdown_with_message: true,
      kill_timeout: 12000,
    },
    {
      // The front door Cloudflare talks to (port 3100). Never restarted by a deploy: while the
      // game above restarts, it serves the "Update in progress" page / 503 maintenance instead of
      // players getting Cloudflare's error page. See gateway.js.
      name: "tenfold-gateway",
      script: "gateway.js",
      instances: 1,
      exec_mode: "fork",
      min_uptime: "30s",
      max_restarts: 10,
      restart_delay: 2000,
      env_production: {
        GATEWAY_PORT: 3100,
        GAME_PORT: 3101,
      },
      out_file: "logs/gateway-out.log",
      error_file: "logs/gateway-error.log",
      time: true,
    },
  ],
};
