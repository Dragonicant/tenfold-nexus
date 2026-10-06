# AI study: where the NPC AI's strength comes from (2026-10-06)

**Question** (DESIGN.md §7.2): the NPC AI feels too skilled at many points. Why, and what would dial it down?

**Method:** `node tools/ai_study.js 1000` -- the real engine and the real AI scorer (the same call the game makes for
NPC opponents; a sanity check against the game's own entry point comes out 49/51). The AI plays three kinds of player
on **identical teams** from both seats (Fair Fight, level 50, random legal kits), so only decisions differ:

- **rule list**: a sensible Tactics list writable today (Cleanse when Toxined, Self Heal under 40%, switch to a fixed
  class counter, Special under 50%, otherwise attack; roster-order send-ins) -- `tools/wishlist_study.js`'s baseline
- **unconfigured**: Slot 1 every turn (a new player, or a fighter below level 11)
- **rule list + wishlist**: the rule list plus every `TACTICS_WISHLIST.md` feature

1,000 random team pairs per size, each fought four ways. Raw numbers: `tools/ai_study_results.json`.

| AI win % on identical teams | vs rule list (1v1 / 3v3 / 5v5) | vs unconfigured | vs rule list + wishlist |
|---|---|---|---|
| **The game's AI today** | 59 / 62 / 66 | 57 / 63 / 73 | 49 / 45 / 35 |
| ...without voluntary switching | 59 / 59 / 58 | 56 / 60 / 65 | 49 / 43 / 30 |
| ...without knowing the player's boots | 58 / 62 / 66 | 56 / 63 / 73 | 48 / 45 / 34 |
| ...25% of turns a random move (never a random switch) | 51 / 51 / 51 | 50 / 53 / 60 | 44 / 34 / 21 |
| ...50% of turns a random move | 45 / 40 / 36 | 43 / 42 / 45 | 38 / 26 / 12 |
| ...no switching + 25% random moves | 51 / 49 / 44 | 50 / 51 / 52 | 43 / 34 / 19 |
| ...25% random option, switches included | 51 / 46 / 41 | 50 / 47 / 47 | 43 / 32 / 18 |

## What it shows

1. **The AI out-decides players by a real but modest margin**: 59-66% against a sensible rule list on identical teams,
   up to 73% against an unconfigured 5v5 team. Note the rule list barely beats "Slot 1 every turn" at 1v1/3v3 -- the
   rules players can write today add little in small teams.
2. **It isn't superhuman.** A rule list with the wishlist features beats it (35% AI win at 5v5). The gap is the
   player's decision vocabulary as much as the AI's skill.
3. **Its 5v5 edge is mostly switching**: switching away from bad matchups is worth ~9 points at 5v5, nothing at 1v1. It
   switches on only ~2% of turns -- rare, well-timed switches.
4. **Knowing the player's boots doesn't matter** (within a point). Removing that "cheat" changes nothing.
5. **"A random move 25% of the time" is a clean difficulty dial**: it lands at ~50% against the rule list at every team
   size, and scales smoothly (50% random -> 36-45%). Random *switches* are much harsher (they waste turns and hand over
   free hits), so a dial should randomise moves, not switches.

This measures decisions only. Where the AI feels "too skilled" in a specific place, other causes stack on top -- enemy
level and kit size by tier, boss scripts, team composition -- and real-player win rates from the health report show
where: farmed ladders 85-100%, campaign tiers 5-10 mostly first try, the Ascension 25-50% from step 21 on.

## Options (nothing changed)

1. **A difficulty dial per content kind**: a move-randomness setting on NPC opponents (e.g. 25-35% for campaign levels
   1-9 and ladders, 0-15% for bosses and the Ascension's later steps). Cheap, predictable, keeps the AI's character.
2. **Limit switching by tier**: no voluntary switching for NPCs below Tier 5, so early 5v5 fights feel like the
   player's own (rule-limited) play.
3. **Close the gap from the player's side**: the two biggest wishlist items (choose who comes in after a faint;
   matchup-aware switching) are worth +13 and +11 points (`TACTICS_WISHLIST.md`) -- exactly the AI's advantage.

Any change to NPC move choice is recorded in each battle's actionLog, so it needs no battle-rules version (replays
replay the recorded moves).

## The dial in the campaign (2026-10-06, `tools/ai_dial_campaign_study.js`)

What the dial on `proposal/ai-difficulty-dial` would do where players meet it: every Tier 2-10 level (1-9) and boss,
the real generated opponents at their real levels, against a player team fielding a roster **not picked for the
fight** (random affinities, level-gated kits, the sensible rule list from level 11). 150 teams per level. Win % over
the tier's nine levels / the boss:

| Player level vs enemy | Tier | Dial 0 (today) | 0.1 | 0.25 | 0.4 |
|---|---|---|---|---|---|
| +10 | 2 | 62 / 55 | 63 / 53 | 65 / 57 | 66 / 60 |
| +10 | 5 | 54 / 54 | 58 / 57 | 66 / 70 | 75 / 83 |
| +10 | 8 | 55 / 50 | 61 / 56 | 72 / 56 | 82 / 63 |
| +10 | 10 | 50 / 62 | 56 / 69 | 70 / 69 | 76 / 85 |
| even | 2 | 49 / 37 | 50 / 37 | 52 / 38 | 55 / 36 |
| even | 3 | 37 / 51 | 38 / 53 | 42 / 61 | 47 / 62 |
| even | 5 | 33 / 31 | 38 / 35 | 45 / 50 | 55 / 62 |
| even | 7 | 30 / 21 | 36 / 29 | 47 / 44 | 59 / 59 |
| even | 10 | 28 / 24 | 35 / 34 | 45 / 42 | 58 / 53 |
| -5 | 5 | 21 / 34 | 26 / 40 | 34 / 43 | 42 / 47 |
| -5 | 8 | 18 / 4 | 26 / 9 | 38 / 19 | 50 / 28 |
| -5 | 10 | 17 / 29 | 22 / 37 | 31 / 47 | 43 / 53 |

(Every tier is in the JSON line the tool prints.)

- **The dial barely touches Tiers 2-3** (+1 to +6 points at 0.25): with Slot 1/2-only kits there are few choices for
  the AI to get wrong. Its effect grows with the kit: about **+12 to +17 points at 0.25** and **+25 to +30 at 0.4** from
  Tier 5 on.
- **Levels matter more than the dial in the early tiers**, and the dial matters more than ten levels from about Tier 7
  on: at Tier 10 an even-level player at 0.25 (45%) does about as well as a +10 player at 0 (50%).
- **Today, at even level, the campaign gets steadily harder per tier** for a roster not chosen for the fight (49% at
  Tier 2 to about 28% at Tier 10). That's partly the AI (its edge grows with the kit) and partly that a random roster
  meets more counters in a 5v5. A player who picks counters (the level's opponent is fixed and visible) does better than
  this.
- **A suggestion to start from**, if the aim is "the AI is too skilled at many points" without making early tiers
  trivial: campaign 0.25, bosses 0.1, Ascension 0.1 (its enemies already outlevel), ladders and coin ladders 0.25.
  That puts an even-level player at roughly 45-52% on Tier 4-10 levels.

Caveats: real bosses play their scripted rules (`game/bosses.js`) with the AI as fallback; here a boss plays the AI
scorer throughout, so boss numbers are approximate. The AI here knows the player's boots and kit from turn one (as in
`tools/ai_study.js`); the game's AI learns them, so real numbers sit slightly higher for the player.
