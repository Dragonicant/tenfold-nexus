# Tactics wishlist

Decisions a player would reasonably want a fighter to make that the current Tactics system (`game/tactics.js`) can't express. Collected from real replays; nothing here is planned or built. Each entry names the replay moment that motivated it.

## Value study (2026-10-05)

`node tools/wishlist_study.js [pairs] [edge|counter]` prototypes each feature as a policy on the real engine (5v5 random teams and kits, Fair Fight, current battle rules). The **baseline** is a sensible rule list writable today: Cleanse when Toxined, Self Heal under 40%, switch to a fixed class counter when the enemy's class beats mine, Special under 50%, otherwise attack; roster-order send-ins. Each variant is the baseline plus one feature, playing the baseline on the same team pairs from both seats (1,000 pairs, three runs, numbers stable to about a point):

| Feature | Win % vs baseline | Results it flips |
|---|---|---|
| #1 Choose who comes in after a faint (best matchup instead of roster order) | **63-64%** | 21-23% |
| #2 Matchup-relative switching (leave when the enemy's affinity beats mine, to a teammate that beats it) | **60-62%** | 18-20% |
| #5c Buff conditions (Purge an enemy buff; Fierce/Berserk once, not again) | 56-57% | 15-17% |
| #5b Knockout check (attack when the basic finishes the enemy) | 53-54% | 11-13% |
| #3 Don't repeat a futile Cleanse | 50% | 5% (both directions) |
| All of the above | **78-80%** | 33-35% |

- **Send-ins and matchup awareness are the big two** -- both are about getting the right fighter onto the field, which the class triangle and affinity chart reward heavily.
- **The knockout check is modest on average** because the baseline already attacks by default; it only matters when a heal/cleanse/special rule would fire with the enemy in range (it was decisive in the second Thessaloniki replay, though).
- **Breaking a Cleanse/Toxin loop is a wash**: both sides spend a turn per cycle, so stopping just trades the Cleanse turn for 100 Toxin damage a turn.
- **None of it makes teams less counterable.** With everyone on the baseline vs everyone on "all": every target still has a 100% counter in the pool, hard counters are still ~48-50% of the pool, the best blind team still wins ~88-90%. Better decisions raise the skill ceiling; they don't add the matchup variety the endgame principle ("tasks have random elements") asks for -- that has to come from content.

What exists today, for reference: conditions `self_hp_below`, `enemy_hp_below`, `self_mana_available`, `enemy_status_present`, `self_status_present`, `enemy_affinity_is`, `enemy_class_is`; up to 3 joined with AND/OR, each can be negated. Actions: Slot 1-4, Special, switch to a fixed teammate. Designer-only (bosses): `switch_to_counter`, `switch_out`.

## 1. Who comes in after a faint

Today: always the first living fighter in roster order (`chooseForcedSwitch` in `game/battleEngine.js`). No player control at all.

- *Thessaloniki vs an opponent (2026-10-04), turn 29:* Fire Mage fell to a Nature Mage; Water Mage came in next purely by roster order -- Nature's Sap hits it 2x and heals off it, Riptide does 0.5x. The worst pick on the bench.
- Want: a per-fighter (or per-team) send-in preference, e.g. "after a faint, prefer a fighter whose affinity beats the enemy" or a send-in order keyed on the enemy's class/affinity.

## 2. Matchup-relative conditions

Today: you can only name specific affinities/classes, so "am I favoured?" costs one condition slot per affinity.

- *Same replay:* the fix for Water's Cleanse was "not vs Slash or Fire" -- two of a rule's three condition slots spent listing affinities.
- Want: "my attack is super-effective / resisted", "the enemy's attacks are super-effective on me", "I win / lose the class triangle".

## 3. Don't repeat a futile action

- *Same replay, turns 11-14 and 32-35:* Cleanse vs Toxin ping-pong on both sides -- the enemy re-applies Toxin the very next turn, so each Cleanse trades a full attack turn for 100 HP.
- Want: "I didn't use this last turn", "only once per switch-in", or "enemy used <status move> last turn" (react to what the enemy *does*, not just what's on the field).

## 4. Enemy mana

Today: only `self_mana_available`, and only for the rule's own action.

- *Same replay, turns 17-29:* Nature's Callus (40 mana, outheals any single hit) was down to 20 mana when Fire Mage fell -- Fire was winning the mana race by about two turns. Neither side could see or act on it (e.g. Nature banking mana, or the attacker switching to its burn).
- Want: "enemy mana below X%", "self mana below X%".

## 5. "The enemy can knock me out this turn"

- *Same replay, turn 31:* Water Mage queued Heal Other while one Sap from fainting -- deliberately (owner's play): Heal Other is Wish-style, so the heal is meant to land on whoever comes in next and set them up. (It didn't land -- an engine bug, the pending heal stays on the fainted caster; see the 2026-10-04 conversation.) Today the only way to time that is a `self_hp_below` guess.
- Want: "the enemy can knock me out this turn" (estimated from the enemy's strongest move) -- the trigger for last-gasp plays like Heal Other into a set-up fighter.

## 5b. "I can knock the enemy out this turn"

- *Thessaloniki vs an opponent, second fight (2026-10-05), turns 33-35:* the enemy Nature Mage sat on 24 HP for three turns while ours used Self Heal each turn; any attack would have finished it. `enemy_hp_below` approximates this, but the right percentage depends on the matchup (a resisted hit vs a super-effective one), so a fixed number is either too timid or too greedy.
- *Thessaloniki vs an opponent (2026-10-07), turn 26:* our Water Mage Cleansed Toxin with the enemy Bow Ranger on 152 HP, in range of Riptide (222); the Bow took another 347-damage turn before Riptide finished it on turn 27. Same gap: Cleanse vs a Toxin-applier is right in general, wrong when the enemy is one hit from falling.
- Want: a lethal check -- "my <slot> would knock the enemy out" -- the mirror of #5.

## 5c. Buffs as conditions

Today the status conditions only cover debuffs (`STATUS_KEYS`: frozen, stunned, chilled, slow, hamstrung, grapple, toxin) -- no buffs, no burn.

- *Second fight, Fire Mage vs Nature Mage:* simulated with the real engine, a single **Purge** (strips the Nature Mage's Invincible +50% Defense, which otherwise lasts the whole duel) wins in 4 turns instead of losing in 13 -- Fireball then hits for 667 and two hits beat Callus. But "enemy has Invincible -> Purge" can't be written. The closest proxy is "enemy is Nature AND NOT my HP below 99%" (Purge only while I'm still untouched) -- it happens to win here (one Purge wasted into Protect, the second lands), but it's a coincidence of turn order, not the decision the player means. Same for **Fierce** ("I'm not already Fierce -> Fierce" would win in 4) and **Ignite** ("enemy isn't burning -> Ignite" wins in 12).
- Want: enemy/self buff conditions (Invincible, Fierce, Berserk, Toughen, Haste, Insanity, a burn in progress).

## 6. Team state

- Want: "I'm the last fighter standing", "N allies left", "an ally is below X% HP" (for Heal Other and switch-to-heal plays).

## 7. Timing

- *Same replay, turns 1-2:* Wark switched in and spent its first turn on Invincible regardless of what it was facing.
- Want: "first turn after switching in", "turn number below N".
