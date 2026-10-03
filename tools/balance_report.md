# Balance study, 2026-10-03

Made with `tools/balance_study.js` (scale 3) on the real battle engine, at commit `ab10632`. Every fight is under Fair Fight with
fighters at level 50 (all kit slots unlocked), random boots and moves unless stated. Rerun any section with
`node tools/balance_study.js <section> [scale]`.

Two ways of playing are measured, because they are different games:
- **ai** -- the game's own move scorer picks every move and switch (competent, adaptive play; what NPC opponents do).
- **basic** -- a player fighter with no Tactics rules: Slot 1 every turn, switching only on a faint (what an unconfigured
  player's team does, in the campaign and the Arena).

## Headline findings

1. **Single matchups are mostly decided before the fight starts.** In 1v1 (ai play), 34% of non-mirror pairings are won by one
   side at least 80% of the time and 19% at least 95%; only 17% are close (40-60%). With basic play it's starker: 31% are
   95%+ and only 4% are close. This is the "over-focused on counter teaming" feeling, in numbers.
2. **Magic is the weakest class one-on-one; Smash is the strongest affinity.** Average 1v1 win rate (ai play): Melee 56.5%
   (Smash 62.7%), Ranged 51.0%, Magic 43.8% (Fire 41.8%). Smash also beats Wark 83% of the time. The class order is the same with basic play (Melee 54.9%, Ranged
   48.2%, Magic 42.5%), but there **Wark is the best single fighter at 63%** -- an unconfigured Wark is strong.
3. **How you play matters a lot -- which is good for Tactics.** The same team played by the move scorer beats itself played on
   Slot 1 only 68% of the time in 1v1, 77% in 3v3 and 83% in 5v5. A team with no Tactics rules is badly handicapped, and the gap
   grows with team size.
4. **Diversity wins.** In random 5v5 (ai play), teams covering all three classes win 52.2% vs 41.2% for single-class teams; five
   different affinities win 53.1% vs 45.7% for three. Two or more Wark are a liability (45.8%).
5. **Team size is close to decisive.** A 4-fighter team beats a full 5-fighter team 26.6% of the time; 3v5 7.3%, 2v5 1.7%,
   1v5 0.3%.
6. **Kit value (3v3, ai play, 50% = neutral):**
   - Strongest: an off-affinity basic in Slot 3 (Stab 55.6%, Slash 55.2%, Smash/Light Crossbow 53.8%), Fierce special 53.8%,
     Power boots 52.2%.
   - Weakest: Heal Other 41.8%, Self Heal 45.4%, Tank boots 47.0%, Grapple 47.2%, Toughen 47.7%, Insanity 47.7%,
     Mystic 48.2%.
   - Caveat: this is how valuable each option is *as the move scorer plays it*. A healing move the scorer uses badly will look
     weak here even if a well-written Tactics rule makes it good. Treat the bottom of the list as "check these", not "nerf/buff".
7. **Stalemates are not a problem.** Median fight 20-28 turns, 95th percentile 25-38, none over 60 turns in 48,000 fights. The
   0.4% "draws" with ai play are double knockouts, not stalls. The Arena's 1000-turn cap will essentially never matter.

8. **Every team can be hard-countered.** For each of 120 random 5v5 teams, I searched 900 random candidate teams for its best
   counter (2 fights per pairing). **Every single target had a candidate that beat it in every fight** (ai play and basic play
   alike), and that was found by random search, not by deliberate team-building. Without knowing the opponent, the best of the
   900 teams averaged 80% against the targets (ai play; 71% basic), the top tenth 71.6% (64.1%), and the median team 52.5%. So
   knowing your opponent turns a good team's ~80% into a guaranteed win: counter-picking is worth more than being strong.

## 1v1 matchup matrix (ai play, win % of the row against the column, 450 fights per cell)

```
              Water  Fire Natur Slash  Stab Smash   Bow Light Heavy  Wark
Water            49    98    14   100    78    64    11    11     0    43
Fire              3    49    89    77   100    48    14     0     4    41
Nature           88    12    51    57    79   100     0    13     1    35
Slash             0    26    44    49    88     0    94    87   100    50
Stab             22     0    21     9    50    98    88   100    90    45
Smash            37    50     0   100     1    48   100    97    96    83
Bow              90    88   100     7    11     0    53     7    88    44
LightCrossbow    93   100    89    15     0     4    94    55     0    54
HeavyCrossbow   100    96    98     0     9     4    13   100    51    73
Wark             52    62    66    56    49    14    57    53    33    48
```

Reading it: the class triangle (Magic > Melee > Ranged > Magic) and each class's inner affinity triangle both show up clearly,
and most of the cells are near 0 or 100. Smash's row is unusually good: it loses outright only to Nature and Stab, and splits roughly evenly with Fire and Water.

## What this means for design

- **Counter-picking is the game right now.** Any mode where you see the opponent before choosing (campaign levels, a fixed boss)
  rewards a counter team far more than a generally good one. Modes where you choose blind (the Arena) reward breadth instead.
  An endgame boss with one fixed affinity would be solved by one team -- rotate it.
- **Magic needs a look** before anything else: it is the bottom class on average in every measure here.
- **Tactics are where depth comes from.** Decision-making is worth more than most kit choices. An endgame that rewards good
  Tactics (rather than raw stats) plays to the game's strength.
- **Healing and Tank boots look weak** at least as the AI plays them. Worth checking with hand-written Tactics before tuning.

## Not covered (yet)

- Hand-written Tactics: every number above is either the move scorer or Slot 1 only. Real Arena players write rules.
- Levels: everything here is Fair Fight. Campaign and Ascension fights have level gaps on top.
- Specific team archetypes beyond random sampling.
