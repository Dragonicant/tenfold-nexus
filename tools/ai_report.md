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
