# Thessslop

A browser-based PvP monster battler, being built out into a persistent browser game (PBBG). Players
build a team of five fighters, set up their loadouts and battle AI ("Tactics"), and send them through
a campaign, ladders, boss fights, duels and a daily Arena. The public build runs as **Tenfold**.

Stack: Node.js (built-in `node:sqlite`), Express 5, plain HTML/JS front end. No build step.

## Combat at a glance

- **Classes:** Magic, Melee, Ranged, and Wark. Magic beats Melee, Melee beats Ranged, Ranged beats
  Magic (1.25x, attacker only). Wark sits outside the triangle: neutral to everything, tanky.
- **10 affinities:** Water/Fire/Nature (Magic), Slash/Stab/Smash (Melee),
  Bow/LightCrossbow/HeavyCrossbow (Ranged), plus Wark. The nine non-Wark affinities have their own
  symmetric chart (2x favored, 0.5x resisted); Wark is neutral to all of them.
- **Ability slots**, per fighter: Slot 1 basic attack (from affinity), Slot 2 signature (one per
  affinity), Slot 3 chosen from a class pool, Slot 4 chosen from a generic pool (Protect, Cleanse,
  Haste, Slow, Purge, Toxin), and one Special (Insanity, Invincible, Revival Chant, Mystic, Fierce)
  usable once per battle. Boots (Fast/Power/Tank) set the stat lean.
- **5v5 teams with switching:** a switch action that resolves before attacks, a free replacement
  when a fighter faints, and statuses that either persist through a switch or clear on it.
- **Hidden information:** enemy fighters show as "Unknown [Class]" until first sent in; enemy boots
  are never shown. The Arena runs under "Fair Fight" (levels hidden in replays).
- **Tactics:** per-fighter rules that decide what the idle team does in battle.

Full mechanics: [BATTLE_SYSTEM_REFERENCE.md](BATTLE_SYSTEM_REFERENCE.md). Design history and open
questions: [DESIGN.md](DESIGN.md).

## Running locally

Requires Node.js 24 (for `node:sqlite`).

```bash
npm install
npm start            # http://localhost:3001
```

This creates a local `game.db` (SQLite) and a `.token_secret` for signing login tokens; both are
gitignored. Production needs `TOKEN_SECRET` (and `ADMIN_TOKEN` for the admin panel) set in the
environment and refuses to start without `TOKEN_SECRET`.

## Layout

| Path | What |
|---|---|
| `game/` | Game rules: battle engine (`harness.js` turn resolver, `scenario.js` teams/switching, `battleEngine.js` whole battles and replays), AI, Tactics, roster generation, tiers, bosses, ladders, Arena math |
| `index.js` | Express server: routes, accounts, progression, economy |
| `db.js`, `schema.sql` | SQLite schema and migrations |
| `arena.js`, `auth.js`, `automation.js`, `diagnostics.js`, `duel*.js`, `gateway.js` | Arena day runner, login tokens, activity counters, health logs, duels, the production front door |
| `public/` | The game page, battle replay viewer, shared replay formatting, and all UI copy (`strings.js`) |
| `admin.html` | Admin panel |
| `tests/` | Test suites and fixtures (including a recorded replay corpus per rules version) |
| `tools/` | QA tools, balance/AI studies and their reports, deploy script, playbot |

## Tests and QA tooling

```bash
npm test                    # engine regression suite, old-replay guard, tutorial guard, boss guard
npm run test:server:fresh   # every server suite against a throwaway server (temp DB, free port)
npm run test:pvp            # Arena scheduling/Elo, day runner, team validation
npm run test:capture        # replay capture + the replay viewer (jsdom)
npm run test:gateway        # production gateway
```

`package.json` lists the rest. The UI tests load the real pages in jsdom.

Beyond the regression tests:

- `node tools/fuzz_test.js` -- property-based fuzzer: random loadouts and actions, checks HP/mana
  bounds, no NaN, no exceptions. Seeded; failures reproduce with `--reproduce <seed>`.
- `node tools/ai_decision_audit.js` -- flags wasteful AI decisions in AI-vs-AI battles.
- `node tools/rule_consistency_checker.js` -- checks Protect coverage and "already active" guards
  across every ability.
- `node tools/replay_check.js <replay.json>` -- analyses a downloaded battle replay for missed
  knockouts, status loops, healing treadmills and bad send-ins.

**Battle rules are versioned.** Saved battles store only their moves and are replayed by re-running
the engine, so any change to how a battle plays out bumps `CURRENT_RULES` in `game/scenario.js`
and keeps the old behaviour for old battles. `tests/replay_compat_test.js` replays a recorded
corpus for every rules version and fails if any battle plays out differently.

(The engine began inside a React prototype, `battle-prototype.jsx`, with the harness extracted by a
Python build script. Fixes moved into `game/harness.js` directly, so the prototype, the build script
and its UI test were retired on 2026-10-06; they remain in git history.)

## Status and roadmap

Working: accounts (including guest play and account deletion), campaign tiers 1-10 plus Ascension,
leveling, Tactics, saved teams, coin ladders, bosses, a token market, chat, duels, and the daily
Arena (Elo, frozen teams, background fight worker). Settled along the way: switching, 5v5 teams,
hidden information, and Pestilent Shot's heal denial against Heal Other (it blocks the delayed heal
on the turn it lands; covered by tests).

Open:

- **Super-effective multiplier:** softening 2x/0.5x to 1.5x/0.75x with a balance pass, so levels
  and non-counter play matter more. Built on branch `proposal/se-1.5-0.75` (battle rules 5), not merged.
- **NPC difficulty:** the AI plays too well in places. A per-content "random move" dial is built on
  `proposal/ai-difficulty-dial`, not merged.
- **Level-up cost curve:** on `proposal/level-curve`, not merged.
- **Economy:** a recurring coin sink is still missing; reward numbers are real but not final.
- **Endgame:** direction agreed, design open ([ENDGAME_DESIGN.md](ENDGAME_DESIGN.md)).
- **Arena rewards:** deliberately not built yet.
- **Tactics gaps** found in replay reviews: [TACTICS_WISHLIST.md](TACTICS_WISHLIST.md).
