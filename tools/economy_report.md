# Economy and pacing model (2026-10-06)

**Question** (DESIGN.md §7.1, ENDGAME_DESIGN.md): how big does a recurring coin sink need to be, and what should
post-100 growth cost? **Method:** `node tools/economy_model.js` -- arithmetic on the game's real reward and cost numbers
(read from the code) and win rates observed in prod (health report, 2026-09-29 to 10-05). Not a battle simulation.

## Where the economy is today

| | |
|---|---|
| Pace | one fight a minute while a repeat runs; offline catch-up up to 26h -> ~1,440 fights a day for a daily player, ~780 for every other day |
| Token income | `tier` tokens per class-ladder win: a daily player farming at Tier 10 makes **~13,400 tokens a day** (Tier 5: ~6,700) |
| Coin income | campaign `10 x tier` per win (5,500 coin total, once); coin ladders pay `10 x tier` per win for `tier` tokens per run -- **~121,000 coin a day** at Tier 10 if a player wanted it (8.4 coin per token) |
| One-off costs | every Tactics unlock 5,000 coin; each fighter after the starter 1,000 coin; levelling a fighter 1->100 4,950 tokens (a whole team 24,750) |
| Recurring costs | **none** |

**In prod:** 5-7 active players fight ~7,000-9,000 ladder battles a day between them (~1,400 each -- at the pace limit).
Their Melee tokens went from 17,000 to 96,000 in six days while level-ups fell from 566 a day to zero: fighters hit
their level caps (set by campaign progress) and new tokens had nothing to buy. Coin grows slowly (~1,200 a day per
active player) because almost nobody runs coin ladders -- there's nothing worth buying with it either.

**So the problem isn't coin inflation, it's that nothing recurring is worth earning.** A daily Tier 10 player pays for
everything coin can buy (9,000) in under two hours of coin-ladder play, and for a whole team's levelling in under two
days of token farming. After that, every fight produces currency with no use.

## Sizing a recurring sink: post-100 ranks

A sink only recurs if each purchase costs more than the last. The model's candidate: a fighter's post-100 rank `r`
costs `base x growth^(r-1)` tokens (a coin cost alongside, same shape). Days for a daily Tier 10 player spending **half**
its token surplus (~6,700/day) on it:

| Curve | One fighter: rank 1 / 5 / 10 / 20 | Team of five: rank 5 / 10 / 20 |
|---|---|---|
| flat 5,000 | 18h / 3.7d / 7.5d / 15d | 19d / 37d / 75d |
| 5,000 x1.15 per rank | 18h / 5d / 15d / 76d | 25d / 76d / 382d |
| 5,000 x1.3 per rank | 18h / 6.8d / 32d / 471d | 34d / 159d / 6+ years |
| 10,000 x1.2 per rank | 1.5d / 11d / 39d / 279d | 56d / 194d / ~4 years |
| 20,000 x1.25 per rank | 3d / 25d / 99d / ~3 years | 123d / 497d / -- |

- **Flat costs aren't a sink** -- they're a finite ladder like levelling, just longer.
- **~1.15-1.2 growth** gives what the endgame direction asks for: early ranks within days (number goes up, tangibly),
  then sparser and slower, never finished. `5,000 x1.15` -> a fighter's 10th rank in ~2 weeks, a whole team's in ~2.5
  months.
- An every-other-day player gets about half the rate; twice-a-week about a third. The curve should be set for the
  intended *daily* pace with that spread in mind.
- **Tokens or coin?** Tokens are where the surplus is. Coin can be the second cost (it already converts from tokens
  at 8.4:1 via coin ladders, so a coin price is really a token price with an extra step -- worth keeping only if coin
  should also flow through the market).
- **The new third resource** (Essence from releasing fighters, per ENDGAME_DESIGN.md) is the lever that isn't farming
  time: it paces growth by breeding/collection activity, so the fastest farmer isn't automatically the strongest.

## Other observations

- Farmed ladders are easy where players farm (85-100% wins); campaign tiers 5-10 mostly fall on the first try; the
  Ascension is the only content pushing back (25-50% from step 21).
- Coin ladders are nearly unused (0-227 fights a day across everyone). With a recurring coin sink they'd become the
  token-to-coin converter they were built to be.
- These numbers move with any reward retune; rerun the model after one.
