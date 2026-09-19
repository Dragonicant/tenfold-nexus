# Two builds, one codebase

This project ships as **two parallel frontends** that must stay in sync:

1. **The real server build** — `index.js` + `public/` + `db.js`/`schema.sql`. Multi-user, SQLite-backed, requires `node index.js` running.
2. **The single-player build** — `docs/`. Static, no server, one local save in `localStorage`, meant for GitHub Pages / playtesters. See `docs/js/localApi.js`'s own top-of-file comment for the full architecture.

**Whenever you add or change a feature, update both builds in the same change — not as a follow-up.** Treat "only did it in `index.js`" as an incomplete task, the same way you'd treat forgetting to update `public/strings.js` for new UI copy.

## What's shared vs. forked

- `game/*.js` (battle engine, roster generation, tactics, the early-game track, ladder-streak math) is the **single source of truth** for both builds. `docs/game/bundle.js` is a generated, browser-safe concatenation of these exact files — never hand-edit it, and never fork game logic into a docs-only copy. After changing anything under `game/`, run:
  ```bash
  npm run build:singleplayer
  ```
  If a change to `game/*.js` needs a new file added to the bundle, add it to the `MODULES` list in `tools/build_singleplayer_bundle.js` (in dependency order — a module's own `require("./x.js")` must already be registered).

- `index.js`'s routes and `docs/js/localApi.js`'s routes are **hand-maintained parallel implementations** — one against SQL (`run/get/all`), one against a single in-memory `save` object persisted to `localStorage`. There's no codegen here; a new endpoint means writing it twice; add the local one in `docs/js/localApi.js`, following the file's own `route(method, pattern, handler)` pattern, matching the same request/response shape as the server version so `docs/index.html` needs zero changes to call it.

- `public/index.html` and `docs/index.html` are two copies of the same UI. A UI change (new panel, new button, new field) needs the same edit in both, **except** where the docs build deliberately diverges (see below) — don't blindly port auth/password/account UI, it doesn't exist in the single-player build.

- `public/strings.js` and `docs/strings.js` are two copies. **All UI copy goes in strings.js, never inline** (standing project convention, see `DESIGN.md` section 8) — this applies to both files. New copy shared by both builds goes in both files under the same keys. Copy that's specific to the single-player build's own concerns (an "X needs other players online" notice, an offline data-privacy note) goes under `docs/strings.js`'s `singleplayer` section.

## Battle replay and auto replay are ONE feature (strong directive)

The standalone viewer (`battle-replay-viewer.html`) and the inline auto-replay in the dashboard (`playAutoReplay` in `index.html`, played on live campaign/ladder clicks and for battles that fired while away) are **the same feature in two places**, and must keep identical behavior and presentation. The owner considers any divergence a bug.

- **Any change to how a battle replay looks or behaves must be made in both, in the same change** — formula tooltip, log formatting, HP/mana display, turn counter, statuses, wording, new interactions, anything. Never fix or add something in one and leave the other.
- **Shared code is where a change goes first.** `replayFormat.js` (log formatting, formula breakdown, tooltip) is shared by both views; put logic there rather than in either page. Don't copy replay logic into a page — the two once drifted apart exactly that way (the inline copy silently lacked the formula reveal and turn counter).
- If a change *can't* apply to both (e.g. the viewer's file-drop, or scrubber/play controls the inline replay doesn't have), say so explicitly to the user and ask whether to bring the other view up to parity — don't silently leave them different.
- This applies to **both builds** (`public/` and `docs/`), so a replay change touches up to four places: `replayFormat.js`, `battle-replay-viewer.html`, and `index.html`'s replay code, each in `public/` and `docs/`.
- When you finish a replay change, verify it in the viewer **and** in an inline replay (click Fight Campaign in the dashboard and open a damage number).

## Features that don't make sense without a server

Some features are **intentionally not ported** because they need real other players to mean anything: the token market (real order matching) and the global chat room. Don't try to fake these with simulated data. The existing pattern (see `docs/js/localApi.js`'s market/chat routes) is:
- GET endpoints return an honest empty/solo result (empty order book, one fixed "disabled" system chat message).
- POST/mutating endpoints throw a clear `ApiError` explaining it needs a live server, using copy from `STRINGS.singleplayer`.
- The docs UI gets a visible hint (see the `hint` paragraphs in the Market/Leaderboard panels in `docs/index.html`) so a playtester isn't surprised only after clicking something.

If a **new** feature you're adding is also inherently multiplayer (PvP, guilds, trading, anything needing another real account), follow this same pattern in the single-player build rather than skipping the build update entirely — decide explicitly whether it's a placeholder or truly out of scope, and say so in a comment, the same way the existing routes do.

## Accounts, auth, and the local save

The single-player build has **no accounts, no password, no login/signup distinction** — one local save, created by naming a character on first run (see `docs/index.html`'s `renderAuthScreen` and `docs/js/localApi.js`'s `/signup`/`/login` routes). A server-side feature that's account/security-shaped (password change, session tokens, email, anything auth-adjacent) does not get a single-player equivalent by default — ask first, or make the single-player-appropriate call explicit (e.g. "Reset Local Save" instead of "Delete Account + re-verify password").

## Publishing the GitHub Pages snapshot (manual only)

The single-player build is published as a **snapshot** at https://dragonicant.github.io/thessslop-moving-beta/ (repo: `Dragonicant/thessslop-moving-beta`, Pages served from `main` root). The owner decides when it updates.

- **Never push to that repo, or otherwise update the snapshot, unless the user explicitly asks** ("publish", "update the git page", etc.). Finishing a feature in `docs/` does not imply publishing it. Don't offer it repeatedly either — at most mention once that `docs/` has unpublished changes.
- When asked: run `npm run build:singleplayer && npm run test:singleplayer` first, then `git clone https://github.com/Dragonicant/thessslop-moving-beta.git` into a temp/scratchpad directory, replace its contents with the contents of `docs/` (keep the repo's own `README.md`, don't delete `.git`), commit, and `git push`. GitHub rebuilds Pages automatically; check `gh api repos/Dragonicant/thessslop-moving-beta/pages/builds/latest` until `status` is `built`.
- On this Windows machine `gh` isn't on the Bash tool's PATH; use PowerShell with `C:\Program Files\GitHub CLI\gh.exe` (already authenticated as `Dragonicant`). PowerShell 5.1 reports git's stderr progress output as an error even on success — check the actual push result, not the exit noise.

## After any change touching either build

```bash
npm run build:singleplayer   # regenerate docs/game/bundle.js from game/*.js
npm run test:singleplayer    # regression-tests docs/js/localApi.js end to end
npm test                     # the real server's own test suite
```

`tests/singleplayer_test.js` is the single-player build's regression suite (no running server needed — it loads `docs/game/bundle.js` and `docs/js/localApi.js` into a sandboxed fake-browser environment via `vm`). Add a new `check(...)` there for any new route or behavior, the same way `tests/*.js` covers the real server.

## Quick checklist for a new feature

- [ ] Game logic lives in `game/*.js` if it's shared combat/economy rules (not duplicated elsewhere)
- [ ] `index.js` gets the real route/DB changes (`schema.sql` migration if needed)
- [ ] `docs/js/localApi.js` gets the matching route against the local `save` object
- [ ] `public/index.html` and `docs/index.html` both get the UI change (or docs gets an explicit placeholder/omission with a comment explaining why)
- [ ] New copy added to **both** `public/strings.js` and `docs/strings.js`
- [ ] `npm run build:singleplayer && npm run test:singleplayer` passes
- [ ] Manually sanity-check the single-player build in a browser (`.claude/launch.json`'s `singleplayer` config serves `docs/` on :4173) if the change is UI-visible
