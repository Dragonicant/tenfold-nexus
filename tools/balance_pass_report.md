# Smash/Magic balance pass (2026-10-07)

**Why:** the super-effective study (`tools/se_report.md`) found Smash is the strongest affinity and Magic the weakest,
and that softening the multiplier makes Smash *stronger* (counters were holding it in check). Any softening needs a
balance pass with it.

**Method:** `node tools/balance_search.js` runs the balance study's 1v1 affinity section for a grid of small data
tweaks (`tools/bal_patch.js`, in memory) under both the current chart and 1.5 / 0.75, ranked by how far the worst
affinity sits from 50% against the field. Finalists re-run at 4x the sample, then checked against the Tier 1 tutorial
(`ONLY=early_game npm run test:server:fresh`), which hand-authors every starter's first nine fights to be winnable.

## Result

| | Today | Best balance found | **Recommended (tutorial-safe)** |
|---|---|---|---|
| Changes | -- | Smash basic 140->120, Magic Defense 90->100, Nature basic 80->90, Bow basic 90->100 | **Smash basic 140->120, Bow basic 90->100, Magic Defense 90->93** |
| Affinity win % vs the field, AI play (2.0/0.5 chart) | 40-64 | 46-53 | 42-54 |
| ... under the 1.5/0.75 chart | 39-66 | 47-54 | 42-54 |
| ... Slot-1-only play (unconfigured) | 40-65 | 39-55 | 42-66 (Wark highest) |
| Tier 1 tutorial (all ten starters) | all winnable | **three starters stuck** | all winnable |

The best balance broke the tutorial in three places:
- **Nature basic 80->90** made the Slash starter's level-5 capstone against Nature unwinnable (24% -> 0%) -- it comes
  before the Slash track's first teammate, so a new Slash player would be stuck.
- **Magic Defense 100** made the Wark starter's level-1 fight against Nature unwinnable (Wark's weak basic no longer
  outpaces Sap's lifesteal).
- **Magic Defense above ~93.7** makes the LightCrossbow starter's level-3 fight against Water unwinnable: Pinning Shot
  stops being a 3-hit knockout (347 -> 329 at 95), and Water, acting first, wins the 4-hit race. The server's tutorial
  test plays only four starters and missed this; the new `tests/tutorial_winnable_test.js` (in `npm test`) plays all
  ten in ~2 seconds and caught it. 93 keeps every track winnable.

One tutorial fight changes character under the recommended pass: the Smash starter's level-5 fight against Wark goes
from a sure win to about a coin flip (retries win it).

Nature ends up the weakest affinity (~42% under AI play) and Wark the strongest for players who never configure
Tactics (Slot-1-only play, ~59-65%) -- both smaller gaps than today's Smash at 62-67%.

## Where it lives

On the branch **`proposal/se-1.5-0.75`** (commit "battle rules 5 balance pass"), separate from the multiplier commit
so either can be taken alone. It's behind battle rules 5: old battles replay with Smash 140 / Bow 90, and a fighter's
Defense is stored with each battle, so old Magic fighters keep 90. Tests, the guide's stat chart and
`BATTLE_SYSTEM_REFERENCE.md` are updated there.

Raw search results: `tools/balance_search_results.json`.
