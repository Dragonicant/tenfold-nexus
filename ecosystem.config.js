// pm2 process config -- run with: pm2 start ecosystem.config.js --env production
// Restarts on crash, captures stdout/stderr to logs/ instead of a terminal that closes when you
// log out, and keeps the server running across reboots once `pm2 save` + `pm2 startup` are set up
// (see the deploy notes in README-style comments below).
module.exports = {
  apps: [
    {
      name: "thessslop-server",
      script: "index.js",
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
      // auth.js already refuses to boot under NODE_ENV=production without a real one set in the
      // actual environment. Export it in your shell (or Windows env vars) before `pm2 start`:
      //   $env:NODE_ENV="production"; $env:TOKEN_SECRET="<a long random value>"; pm2 start ecosystem.config.js
      env_production: {
        NODE_ENV: "production",
      },
      out_file: "logs/out.log",
      error_file: "logs/error.log",
      time: true, // timestamp every log line
      max_memory_restart: "500M",
    },
  ],
};
