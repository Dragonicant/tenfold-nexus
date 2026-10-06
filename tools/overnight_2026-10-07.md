# Overnight work, 2026-10-06 -> 07

Nothing touched prod or was deployed. Heavy runs used idle priority. Everything that would change the game sits on a
branch for you to merge or delete; `master` only gained studies, tests and tools.

## Decide

| Branch | What | Status |
|---|---|---|
| `proposal/se-1.5-0.75` | **Battle rules 5.** Commit 1: super-effective 1.5x / resisted 0.75x (was 2x / 0.5x). Commit 2+3: balance pass -- Smash basic 140->120, Bow basic 90->100, Magic Defense 90->93. Either commit can be taken alone. | All checks green: engine 217/0, old replays (rules 1-4) unchanged, all ten tutorials winnable, server suites 23/23, viewer tests |
| `proposal/ai-difficulty-dial` | **NPC difficulty dial**: a per-content chance (campaign, boss, ascension, ladder, coin) that an NPC picks a random move instead of its best. All 0 -- merging changes nothing until you set numbers. | Engine 221/0, server suites 23/23 off; the affected suites pass with it at 0.3 |
| `proposal/level-curve` | **Level-up cost** `round(14.2 x 1.07^L)` per level (was `L`): 15 tokens for 1->2, ~420 at 50, ~11,500 for 99->100, ~176,000 per fighter in total -- ~80 days to a maxed team for a daily player. One constant (`LEVEL_COST.a` in `game/tiers.js`) sets the pace if you want a different target. Guide table and the live level-up total use the same curve. | Engine 218/0, server suites 23/23; guide table checked in the browser |

Open question for the level curve: fighters already levelled under the old (much cheaper) prices keep their levels;
nothing is refunded or charged. If that's unfair to newer players, a wipe is the natural moment to switch.

Both are worktrees at `C:\Users\drago\Downloads\server-proposals\`. To take one: `git merge <branch>` on `master`
(then `npm test` + `npm run test:server:fresh`). To drop one: `git worktree remove ...` and `git branch -D <branch>`.

## What the numbers say

**The combined package** (1.5/0.75 + the balance pass), from `tools/se_study.js` with the pass applied
(`tools/se_study_results_balanced.json`):

| | Today (2.0/0.5, no pass) | **1.5/0.75 + balance pass** | 1.5/0.75 without the pass |
|---|---|---|---|
| Affinity win % vs the field (AI play) | 39-66 | **42-55** | 39-66 |
| Levels a countered fighter needs to win half (affinity / +class) | 80 / never | **40 / 60** | 40 / 60 |
| Countered fighter's win % at a 40-level lead | 31% / 4% | **62% / 22%** | 66% / 26% |
| Best blind team's win % | 84% | **82%** | 88% |
| Hard counters, % of team pool | 49% | 47% | 47% |

The balance pass removes the "a best team emerges" side effect of softening, while keeping levels meaningful
against counters. Fight length, draws and how repeatable results are don't move. Teams stay as counterable as today
(that needs content variety -- the endgame principle).

**Balance pass** (`tools/balance_pass_report.md`): affinity win rates vs the field go from 39-66% to about 42-54%
(AI play). The best-balancing candidate (Nature 90, Magic Defense 100) was rejected: it made three starters' Tier 1
tutorials unwinnable.

**On choosing numbers for the AI dial** (`tools/ai_report.md`): 0.25 lands at about even against a sensible player
rule list on identical teams; 0.5 is well below. Bosses and late Ascension probably stay near 0.

## New on master

- **`tests/tutorial_winnable_test.js`** (in `npm test`, ~2 s): every starter's Tier 1 track and boss must stay
  winnable. The server's tutorial test plays 4 of 10 starters; this plays all ten. It caught a balance value that
  broke the LightCrossbow starter (a 3-hit knockout becoming 4) that the server test missed.
- **`ONLY=<text>`** for the server test runner: `ONLY=early_game npm run test:server:fresh` runs one suite.
- **Balance study tools**: `tools/bal_patch.js` (data tweaks in memory), `tools/balance_search.js`, report.
- **Replay viewer test** made robust (it relied on turn 1 containing a line the viewer shows unchanged).

## Checked, nothing found

- Battle fuzzer: 200,000 random battles, 0 invariant violations.
- Rule-consistency checker: all 39 abilities clean.
- AI decision audit: 3 minor flags in 2,000 battles (Mystic or Vampirism armed, then a non-attack). Left alone --
  the AI is already judged too strong.

## Notes

- Two server-suite failures appeared once (a login-UI crash, a rate-limit count off by 2) while a CPU-heavy search
  was running; they didn't recur on re-runs. Timing under load, not code.
- Under the softer chart the NPC AI switches less (a switch saves less damage), which also nudges it toward the
  "less skilled" the AI report asked about.

## Later the same day (second session)

- **Privacy fix (master, 9a72931):** deleting an account kept the opponent's copy of each duel (their history), but
  its replay still showed the deleted username. It now reads "deleted account", like an anonymized trade. The
  privacy policy's "Your rights" text doesn't mention duels; you may want a sentence there (your wording).
- **Server under load:** a profiled throwaway server held 380 requests/s (30 hammering bots, 90 s) with 0 errors and a
  16 ms p95, ~80% idle. Nothing in the code explains prod's freezes; they line up with Windows paging the server out
  (health report). Small, optional: every API request first passes the static-file middleware, which stats a missing
  file (~5% of busy CPU).
- **Arena:** checked that the "R" player's mirrored replay matches the real fight -- 3,000 random battles, all
  identical turn by turn.
- **26h limit audit:** holds everywhere it can fire today. One gap for later: a pending ladder-streak decision under
  "push until loss" isn't checked against 26h. It can't happen now (Bank/Push is switched off, `bankPushUnlocked`
  returns false), and simulated chains end within ~14 fights even under 1.5x / 0.75x; but when Bank/Push comes back,
  bank automatically once a decision falls past the limit.
- **AI dial in the campaign** (`tools/ai_report.md`, new section): the dial barely changes Tiers 2-3 and gives about +15
  points at 0.25 from Tier 5 on. A starting suggestion is in the report.
- **Bug fix (master): Tier 5-10 bosses were re-rolled on every call.** Those bosses are generated placeholders, and
  each call made a new random team -- so the Campaign screen previewed one boss (with its "weak to" hints for
  counter-picking) and the fight was against another, and every retry met a different team. Each tier's boss is now one
  fixed team, picked from a few seeded candidates so that 31-45% of random rosters beat it at even level (the designed
  Tier 2-4 bosses sit at 40-61%; the first candidate for Tier 6 was beaten by only 12%). Boss fights are close to
  deterministic: a given roster and kit wins nearly every time or loses nearly every time, so the rest is roster choice.
  Old replays are unaffected (battles store their starting teams). Test added. Boss numbers in the AI-dial campaign
  table were measured against the old re-rolled bosses.
- **The Ascension ends around step 25 for a level-100 team** (data for the endgame design, nothing changed). Its
  enemies are level 100 + step, so a maxed team faces a growing level deficit: random rosters win 11-38% of steps 1-9,
  1-8% of steps 10-25, and from about step 28 (enemy level 128) not one of 150 rosters wins. Neither the AI dial (0.25)
  nor the softer chart moves that past ~step 30. How deep the Ascension goes is therefore set entirely by how much growth
  exists past level 100 -- one number to keep in mind when sizing post-100 progression.
- **Boss guard in `npm test`** (`tests/boss_winnable_test.js`, under a second): every Tier 2-10 boss must be beaten by
  at least 3 of 40 seeded unconfigured rosters at its level (today 8-18). It fails 8 of 9 bosses if the players are 30
  levels under, so a balance change that walls a boss gets caught, like the tutorial guard does for Tier 1.
- **Branches:** master merged into all three (one DESIGN.md conflict on the SE branch, resolved). Each passes npm test
  (with both guards) and all 23 server suites, and they merge cleanly into master and with each other.
