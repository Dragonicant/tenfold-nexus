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

## The level-up cost curve (today's `level` tokens per level is a placeholder)

`node tools/economy_model.js` (set `CALIBRATE_DAYS`) compares curve shapes the fair way: each is scaled so that taking
a team of five through levels 91-100 costs the same number of days of a daily player's Tier 10 income, then shows how
long every earlier bracket takes **at the income of the tier where it unlocks** (levels are capped by campaign progress:
levels 1-10 at Tier 1, 11-20 at Tier 2, and so on). Days for a team of five, last bracket calibrated to 30 days.

**These are shapes on a common scale, not today's real costs.** Today's actual curve (`L` tokens per level, scale 1)
costs a team of five ~24,750 tokens in total -- about **3 days** of a daily player's farming (0.2-0.4 days per bracket);
the linear row below is that same shape scaled up ~100x to make its last bracket a month. Today the level cap (campaign
progress) is the only real limit on levelling.

| Curve | 1-10 | 11-20 | 21-30 | 31-40 | 41-50 | 51-60 | 61-70 | 71-80 | 81-90 | 91-100 | Total |
|---|---|---|---|---|---|---|---|---|---|---|---|
| linear `L` (today's shape) | 19 | 27 | 30 | 31 | 32 | 32 | 33 | 33 | 33 | 34 | 305 |
| quadratic `L²` | 1.4 | 4.6 | 8.1 | 12 | 15 | 19 | 23 | 26 | 30 | 34 | 173 |
| cubic `L³` | 0.1 | 0.8 | 2.2 | 4.4 | 7.4 | 11 | 16 | 21 | 27 | 34 | 124 |
| exponential `1.05^L` | 4.2 | 3.5 | 3.7 | 4.6 | 6.0 | 8.1 | 11 | 16 | 23 | 34 | 115 |
| exponential `1.07^L` | 0.8 | 0.8 | 1.0 | 1.5 | 2.3 | 3.9 | 6.5 | 11 | 20 | 35 | 82 |
| exponential `1.1^L` | <0.1 | <0.1 | 0.1 | 0.3 | 0.6 | 1.3 | 2.9 | 6.5 | 15 | 35 | 62 |

- **Linear is flat in time**, because income per win also grows linearly with tier: every bracket costs about the same
  number of days, the first included. That's why it feels wrong -- there's no ramp.
- **Exponential is the PBBG shape**: early levels nearly free (good onboarding), each later bracket a real step up.
  `1.07^L` doubles the cost about every 10 levels; `1.1^L` is steeper (very cheap until ~70, then a wall).
- **The curve also sets campaign pace.** Campaign enemies are level `(tier-1)x10 + level` and a level gap is a damage
  edge, so a team that can't keep up with its cap starts losing campaign fights -- farming to level becomes the gate,
  the classic PBBG loop. A softer super-effective multiplier (`tools/se_report.md`) makes that link stronger.

**Suggested:** `cost(L) = round(a x 1.07^L)` per level, `a` set so a daily player's whole team goes 91->100 in about a
month. That gives ~0-4 days per bracket up to level 60, then 7, 11, 20 and 35 days -- about 80 days to a maxed team of
five for someone playing daily, nearly twice as long for someone playing every other day. Wark keeps paying a share of each type.

## Recurring sinks: options

Levelling, however steep, is finite. What keeps currency worth earning afterwards:

| Sink | Currency | Recurs because | Notes |
|---|---|---|---|
| **Post-100 ranks** (per fighter) | tokens (+ coin, + Essence) | each rank costs ~1.15-1.2x the last | the main one; matches "growth from spending, much slower after 100" |
| **Breeding** | coin + both parents' class tokens | the chase: random traits mean many attempts per keeper | strongest fit -- players want the grind; failures are the sink |
| **Endgame activity entry** (Dome, Tower) | coin or tokens per run | daily | small; retries could cost more than the first run |
| **Market tax** | coin, a % of each trade | scales with trading | standard PBBG drain; keeps prices honest |
| **Recruit cost by roster size** | coin | collection keeps growing | nth fighter costs more than the last |
| **Guilds** | coin to found, upkeep | weekly upkeep | owner already said "some amount of coin sink" fits |

Avoid sinks that punish what the design wants: fees for changing kits/loadouts or team swaps would tax exactly the
teambuilding variety the endgame principle asks for; decay of things already earned feels like a penalty.

**Roles:** tokens stay the per-class progression currency (levels, ranks, breeding inputs); coin becomes the universal
one (breeding fees, market, guild, entries); coin ladders are the bridge, turning surplus tokens into coin at ~8.4:1.
Then both currencies always have a next use, and nothing has to change about income or the 26-hour offline limit.

## Other observations

- Farmed ladders are easy where players farm (85-100% wins); campaign tiers 5-10 mostly fall on the first try; the
  Ascension is the only content pushing back (25-50% from step 21).
- Coin ladders are nearly unused (0-227 fights a day across everyone). With a recurring coin sink they'd become the
  token-to-coin converter they were built to be.
- These numbers move with any reward retune; rerun the model after one.
