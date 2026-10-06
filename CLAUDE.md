# Production (live, public -- hands off)

The public game runs from a **separate checkout**, not this folder:

- **Where:** `C:\Users\drago\tenfold-prod` (a git clone of this repo, detached at the deployed commit)
- **Ports:** `3100` = `gateway.js`, the front door (pm2 app `tenfold-gateway`), which is never restarted by a deploy. `3101` = the game server behind it (pm2 app `tenfold-prod`, `NODE_ENV=production`), which a deploy restarts. While the game restarts, the gateway serves `public/maintenance.html` to page loads and `503 {code:"maintenance"}` to API calls; the dashboard shows an "Updating..." overlay and reloads itself when the game is back. Both loopback only.
- **Public URL:** `tenfold.nexus`, via the Cloudflare Tunnel (`~/.cloudflared/config.yml` ingress)
- **Its own** `game.db` (real player data), `backups/`, and `.env.production` (TOKEN_SECRET/ADMIN_TOKEN, gitignored)

This folder is **dev**: its server is on `3001` with a throwaway `game.db`, and every test that hits a live server targets `3001`. Rules for any session working here:

- **Never** edit files in, run tests against, restart, or stop prod (`tenfold-prod`, port 3100) unless the user explicitly asks for a prod operation in that conversation.
- **Never** read or print `.env.production`, and never copy prod's `game.db` anywhere (it's real players' data).
- Prod only ever runs **committed** code. Deploying is `node tools/deploy_prod.js` (current `master`) or `node tools/deploy_prod.js <commit>` (e.g. rollback); it backs up prod's DB first. Deploy only when the user asks.
- A change to the tunnel config or anything else public-facing needs the user's explicit go-ahead.

# One build

The game is the server build only: `index.js` + `public/` + `db.js`/`schema.sql`, with shared game rules in `game/*.js`. (There used to be an offline single-player copy under `docs/`; it was retired on 2026-09-25 and lives only in git history. Don't recreate it or port features "to both builds".)

- **Game logic** (battle engine, roster generation, tactics, the early-game track, ladder math) lives in `game/*.js`, required directly by `index.js`.
- **All UI copy goes in `public/strings.js`, never inline** (standing project convention, see `DESIGN.md` section 8).

## Battle replay and auto replay are ONE feature (strong directive)

The standalone viewer (`public/battle-replay-viewer.html`) and the inline auto-replay in the dashboard (`playAutoReplay` in `public/index.html`, played on live campaign/ladder clicks and for battles that fired while away) are **the same feature in two places**, and must keep identical behavior and presentation. The owner considers any divergence a bug.

- **Any change to how a battle replay looks or behaves must be made in both, in the same change** -- formula tooltip, log formatting, HP/mana display, turn counter, statuses, wording, new interactions, anything.
- **Shared code is where a change goes first.** `public/replayFormat.js` (log formatting, formula breakdown, tooltip, status chips) is shared by both views; put logic there rather than in either page.
- If a change *can't* apply to both (e.g. the viewer's file-drop, or scrubber/play controls the inline replay doesn't have), say so explicitly to the user and ask whether to bring the other view up to parity.
- When you finish a replay change, verify it in the viewer **and** in an inline replay.

## Testing

```bash
npm test              # the engine test suite + the old-replay guard + the Tier 1 tutorial guard + the boss guard (no server needed)
npm run test:gateway  # the production gateway (no server needed)
npm run test:pvp      # the daily Arena: scheduling/Elo, the DB-side day runner (in-memory DB, fake clock) and team validation (no server needed)
npm run test:automation  # the automation-signal scoring and counters (no server needed)
npm run test:auth     # login token lifetime/renewal (no server needed)
npm run test:replaycheck  # tools/replay_check.js (no server needed)
npm run test:server:fresh  # EVERY server suite against a brand-new throwaway server (temp database, free port, cleaned up after) -- the default
npm run test:server   # the same suites against a server you started yourself (BASE=http://localhost:3011; ADMIN_TOKEN=<its admin token> also runs the admin-only checks)
```
Run `test:server:fresh` before committing anything that touches the server or the page -- the fighter picker's Lock in crash shipped because the UI test that covers it was never run. It never touches the dev `game.db` (or its demo account), so results don't depend on leftovers from earlier runs. (`TENFOLD_DB_PATH` / `TENFOLD_LOG_DIR` are how it points a server elsewhere; both are ignored in production.)
Suites that need a running **dev** server (default `:3001`; most take a BASE-style env var, see each file's header) include `tests/hardening_test.js`, `tests/security_test.js`, `tests/account_deletion_test.js`, `tests/guest_test.js`, `tests/duel_test.js`, `tests/market_test.js` and `tests/playbot_test.js`. `npm run fuzz:routes` throws junk at every route and fails on any 5xx. Never point any of these at prod.

To review a prod health report the owner downloads from the admin panel, run `node tools/health_summary.js <report.json>` (flags first, then freezes by day with what explains them, memory, slow routes/SQL, browser errors, the Arena and players) instead of reading the multi-MB file.

To review a battle a player shares, run `node tools/replay_check.js <replay.json>` (the viewer's download): it lists the matchups and flags missed knockouts, Cleanse/status loops, blocked actions, healing treadmills and bad send-ins. Log new Tactics gaps it turns up in `TACTICS_WISHLIST.md`.

The playbot (`tools/playbot.js`) plays the real game over HTTP against a dev server to measure pacing; it cleans up its own throwaway account.

For UI checks without a browser login, load `public/index.html` in jsdom with a token created through the API (see `tests/test_login_ui.js` for the pattern).

## Systems worth knowing before touching them

- **Battle-rules versions** (`CURRENT_RULES` in `game/scenario.js`): every saved battle (history, duels, Arena) stores only its moves and is replayed by re-running the engine, stamped with the rules version it was fought under. Any engine change that alters how a battle plays out must bump `CURRENT_RULES` and keep the old behaviour behind `rules < N`, or stored replays silently change or break. The version list is documented above `CURRENT_RULES`. `npm test` enforces this: `tests/replay_compat_test.js` replays a recorded set of battles for every rules version (`tests/fixtures/replay_corpus/`) and fails if any plays out differently. After bumping `CURRENT_RULES`, record the new version with `node tools/make_replay_corpus.js`; never regenerate an existing version's file to make the test pass.
- **Teams** (`game/teams.js`): a saved team is a snapshot (who's fielded where, each fighter's loadout and Tactics). Activating a team loads it into the characters as a *working lineup*; the roster bar and loadout edits change only that working lineup, never the saved team. A saved team changes only on an explicit "Save lineup" (`POST /teams/:id/save-lineup`), except Tactics saves, which go straight into the active team. The Arena and repeat-queue team steps read the *saved* team.
- **The daily Arena** (`arena.js`, `game/pvpLeague.js`, `game/arenaValidation.js`, `arena_*` tables): teams are frozen at a fixed UTC snapshot hour, fixtures are fought in the background by a time-budgeted worker, ratings are Elo applied once per day, replays are kept 3 days, and the first-ever day waits for the next lock-in. Entry requires passing the team check (a stall-gauntlet). Fights run under Fair Fight (levels hidden in replays). Rewards are deliberately not built yet.
- **The admin panel (`admin.html`) stays open all day** by design: it polls `/admin/metrics` (5 s visible, 60 s as a background tab), and `/admin/*` requests are counted apart from player traffic (`adminRequests`). Anything added to it must be cheap to poll and must not grow without bound in a long-lived tab.
- **Automation signals** (`automation.js`, `game/automationScore.js`): informational per-account activity counters and a score shown in the admin panel and health report. Never used to block or penalise anyone, and deliberately stores no IPs or browser strings (the privacy policy says IPs aren't logged).
- **Login tokens** (`auth.js`): 30-day tokens that renew while the player is active, capped 180 days after the original sign-in; a password change revokes all sessions.
- Deleting an account must clear every table that holds its data (`deleteAccountData` in `index.js`); `tests/account_deletion_test.js` checks the Arena and automation rows too -- add new per-user tables there.

## Quick checklist for a new feature

- [ ] Game rules in `game/*.js` if they're shared combat/economy logic
- [ ] `index.js` route/DB changes (`schema.sql` + a `db.js` migration if needed)
- [ ] `public/index.html` UI, with all copy in `public/strings.js`
- [ ] Tests updated/added; `npm test` passes
