# Super-effective multiplier study (2026-10-06)

**Question** (approved after the September playtest, DESIGN.md §7.3): soften the type-advantage multiplier (today 2× dealt
when favoured, 0.5× when resisted) so levels and non-counter play matter more. Which value?

**Method:** `node tools/se_study.js 2` runs the balance study's sections and a levels-vs-counters measurement on the
real engine under each candidate, with the multiplier patched in memory (`tools/se_patch.js`; nothing on disk changes).
Fair Fight at level 50 unless stated; "ai" = the NPC AI on both sides, "basic" = Slot 1 every turn. Raw numbers:
`tools/se_study_results.json`.

| Candidate (dealt / resisted) | Levels a countered fighter needs to win half (affinity / affinity+class) | Countered fighter's win % with a 40-level lead | 1v1 pairings decided 95%+ (ai) | Hard counters, % of team pool | Best blind team's win % (ai / basic) |
|---|---|---|---|---|---|
| **2.0 / 0.5 (today)** | 80 / never (>99) | 31% / 4% | 40% | 49% | 84% / 73% |
| 1.75 / 0.57 | 60 / 99 | 34% / 8% | 44% | 46% | 82% / 72% |
| 1.5 / 0.67 | 40 / 70 | 56% / 20% | 31% | 48% | 83% / 76% |
| **1.5 / 0.75** | 40 / 60 | 66% / 26% | 33% | 47% | 88% / 76% |
| 1.25 / 0.8 | 30 / 50 | 84% / 50% | 31% | 44% | 94% / 84% |

Unchanged across every candidate: median fight length (21-23 turns), draws (~0.5%), and how often the same 5v5 replays
the same result (84-88%).

## What it shows

1. **Today, levels can't beat a counter.** A fighter facing an affinity counter needs an ~80-level lead to win half its
   fights; if the counter also has the class edge, no level lead is enough. That's the playtest complaint, measured.
2. **Softening fixes that smoothly.** At 1.5 / 0.75 a 40-level lead wins 66% against an affinity counter; at 1.25 / 0.8,
   84%. Below ~1.5 the counter stops mattering much at all.
3. **It doesn't make teams less counterable.** About half of all random teams hard-counter any given team at every
   setting, and results stay just as repeatable. (Consistent with the wishlist study: counterability comes from team
   composition and determinism, not from the size of the multiplier. The endgame's "random elements" principle is
   still the answer to that.)
4. **It lets a "best team" emerge.** The best blind team's win rate climbs from 84% to 94% (AI play) as counters
   soften -- raw strength starts beating matchups.
5. **It makes Smash stronger.** Smash is already the strongest affinity (63.5% vs the field) and rises to 68.7% at
   1.25 / 0.8; Magic stays weakest (Fire ~38-40%). The imbalance isn't caused by the multiplier -- counters were holding
   Smash in check. Any softening needs a Smash/Magic tuning pass with it.

| Affinity win % vs the field (ai) | 2.0/0.5 | 1.75/0.57 | 1.5/0.67 | 1.5/0.75 | 1.25/0.8 |
|---|---|---|---|---|---|
| Smash | 63.5 | 64.2 | 66.5 | 66.4 | 68.7 |
| Slash / Stab | 55 / 55 | 55 / 55 | 55 / 54 | 55 / 56 | 56 / 53 |
| HeavyCrossbow | 54 | 54 | 54 | 53 | 53 |
| Wark | 50 | 51 | 49 | 48 | 51 |
| Bow / LightCrossbow | 49 / 49 | 49 / 51 | 50 / 49 | 50 / 49 | 49 / 50 |
| Water / Nature / Fire | 43 / 41 / 40 | 44 / 41 / 39 | 44 / 40 / 39 | 44 / 39 / 39 | 44 / 38 / 38 |

## Recommendation

**1.5 / 0.75**, built as a new battle-rules version (so stored replays keep 2 / 0.5), **together with** a Smash/Magic
pass. It's the softest setting that keeps counters meaningful (a 40-level lead beats an affinity counter about two
times in three, while a counter with the class edge still mostly wins) without the best-team jump of 1.25 / 0.8.
1.5 / 0.67 is the cautious alternative (symmetric, fewer level-gap upsets). The Arena is Fair Fight, so for it only
points 3-5 apply.

**Implementation notes** (for when it's built): `affinityMult` in `game/harness.js`; two places test the multiplier
as exactly `2.0` and must become `> 1` -- Riposte's trigger (`aMultUsed === 2.0`) and the AI's super-effective check
(`affinityMult(...) === 2.0`) -- or Riposte silently never fires. Riposte's description text says "2.0x". Guide text
and `BATTLE_SYSTEM_REFERENCE.md` quote the multiplier. Bump `CURRENT_RULES` and record its replay corpus.
