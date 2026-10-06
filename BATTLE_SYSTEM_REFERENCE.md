# Battle System Reference

Every number in this document was pulled directly from the live game engine (`game/harness.js`),
not recalled from memory or
approximated. If a guide, tooltip, or tutorial needs a specific number, power value, mana cost,
or exact wording of what an ability does, it should come from here rather than being
paraphrased freely -- several values here (e.g. Water Basic's mana cost) are deliberate,
documented exceptions to the general rules, and getting them "close enough" would actually be
wrong, not just imprecise.

This document is organized to double as a *teaching* reference, not just a data dump -- roughly
the order a player would need to understand things in, from "what is a fighter" through to the
full ability list and every status effect's exact persistence rule.

---

## 1. The core loop, in one paragraph

Two teams of fighters battle. Each turn, both sides secretly choose one action; actions resolve
in Speed order (faster acts first), with a few "priority" actions that always resolve first
regardless of Speed. Damage is computed from a fighter's Power stat, the defender's Defense, and
several multipliers layered on top (own-affinity bonus, class advantage, affinity advantage,
buffs/debuffs). A team of 5 fights until every fighter on one side is at 0 HP; a fighter fainting
mid-battle forces a free replacement from the bench. There is no separate "PvE mode" mechanically
-- an AI-controlled opponent uses the exact same rules a player does.

---

## 2. Fighters: the base stats

Every fighter has **1000 max HP**, always, regardless of class. The other three base stats come
from class:

| Class | Defense | Max Mana | Affinities |
|---|---|---|---|
| Magic | 95 | 200 | Water, Fire, Nature |
| Melee | 110 | 50 | Slash, Stab, Smash |
| Ranged | 100 | 100 | Bow, LightCrossbow, HeavyCrossbow |
| Wark | 140 | 50 | Wark (only) |

A fighter is defined by picking one **Class**, then one **Affinity** within that class (Wark's
class and affinity are the same thing -- it's the one class with no internal choice). Affinity
determines the fighter's basic attack (Slot 1) and signature move (Slot 2) -- see Section 6.

**Wark sits outside the whole class/affinity system.** It has no class advantage or
disadvantage against anyone, and its attacks are always neutral (1.0x) on the affinity chart
too. It's built to be tanky and slow rather than to out-math anyone.

### Boots (equipment, one per fighter)

| Boots | Speed | Defense | Power |
|---|---|---|---|
| Fast Boots | +3 | x0.9 | x1.0 |
| Power Boots | +0 | x1.0 | x1.1 |
| Tank Boots | -3 | x1.1 | x1.0 |

---

## 3. Turn order: who acts first

Each fighter's Speed for the turn is: their boots' Speed modifier, plus any active status
Speed modifiers (see Section 8), plus any Speed modifier their chosen action itself carries
(several basics and signatures nudge Speed up or down just for that turn -- see the tables
below).

- **Priority actions resolve first, full stop**, regardless of either side's Speed. Only two
  abilities have this: **Protect** and **Invincible**.
- If neither side used a priority action, **higher Speed acts first**.
- **Exact ties are a genuine 50/50 coin flip**, re-rolled every time a tie occurs.

---

## 4. The damage formula

This is the exact formula, used for every damaging action in the game:

```
damage = round( 2.0 × Power × (100 / (Defense × DefenseMultiplier)) × TotalMultiplier )
```

Where `TotalMultiplier` is the product of every multiplier that applies (see Section 5 for what
each one is and when it applies): Same Affinity Attack Bonus (SAAB), Class advantage, Affinity
advantage, and Mystic's 1.5x if armed.

- **Damage is never less than 1** (a hard floor), even against a wildly over-defended target.
- **Damage is NOT capped at the defender's current HP** -- overkill numbers are allowed to show
  their true, uncapped value in a battle log. This matters mechanically too: the same `damage`
  number is what feeds burn-per-turn (Ignite, Mystic) and lifesteal/heal amounts, so a hit that
  would be a massive overkill still correctly powers a big burn or a big heal, rather than being
  silently gutted because the *current* target happened to be at low HP when it landed.

**Power itself is modified before this formula runs** by: buffs/debuffs (Section 5), boots'
Power multiplier, a few move-specific conditional bonuses (see the per-ability notes below --
e.g. Snipe gets +40% Power if it acts first), and Brace's stored +100% payoff if armed.

---

## 5. The multiplier system (this is the heart of the strategy layer)

Five independent multipliers can apply to a single hit, and they all multiply together (Level
advantage is the exception in *where* it applies -- see its own entry below):

### Same Affinity Attack Bonus (SAAB) -- 1.25x
Using your own basic attack (not an alt-basic from elsewhere in your class, not a signature or
ability) always gets a flat **1.25x** bonus, since it's your fighter's own natural weapon.

### Class advantage -- 1.25x, one-directional
```
Magic beats Melee.  Melee beats Ranged.  Ranged beats Magic.
```
If the attacker's class beats the defender's class, the attack gets **1.25x**. This is
**not** symmetric -- there's no penalty multiplier for being on the disadvantaged side, the
advantaged attacker simply gets a bonus the other way around doesn't. Wark is outside this
triangle entirely (see Section 2).

### Affinity advantage -- 1.5x / 0.75x, symmetric

(Battle rules 5. Before it the chart was 2.0x / 0.5x; battles fought under older rules replay with those numbers. Rules 5
also retuned Magic's Defense (90 -> 95) and the Smash and Bow basics (140 -> 120, 90 -> 100).)
The 9 real affinities (everything except Wark) sit in their own chart, independent of class:

| Attacking affinity | Is super-effective (1.5x) against |
|---|---|
| Water | Fire, Slash |
| Fire | Nature, Stab |
| Nature | Water, Smash |
| Slash | Stab, HeavyCrossbow |
| Stab | Smash, LightCrossbow |
| Smash | Slash, Bow |
| Bow | HeavyCrossbow, Nature |
| LightCrossbow | Bow, Fire |
| HeavyCrossbow | LightCrossbow, Water |

This chart is **symmetric**: if A is listed as super-effective against B, then B is resisted
(0.75x) against A automatically -- there's no separate "resisted by" table. Any pairing not
listed either direction is neutral (1.0x). Wark's attacks are always neutral, and nothing is
super-effective or resisted against Wark specifically either -- it sits outside this chart
entirely, not just as an attacker.

### Mystic's damage multiplier -- 1.5x
Only applies to the one attack Mystic empowers (see Section 6, Specials). Stacks with
everything above.

### Level advantage -- (levelA - levelB)%, one-directional, meta-progression not a battle stat
Every fighter also carries a **level**, raised outside of battle by spending tokens of its own
class (Wark: one of every token type) up to a cap set by the owning account's total campaign
progress -- see `/characters/:id/levelup` in `index.js`. This is **not** part of the loadout
(boots, Slot 3/4, Special); it's a persistent account-side investment in one specific fighter.

If the attacker is higher-level than the defender, the attacker gets a flat
**`(attackerLevel - defenderLevel)`%** bonus. Like Class advantage, this is one-directional --
the lower-level side gets no penalty, just no bonus. Unlike every other multiplier here, the two
halves of this bonus land in different places, not both folded into one shared `totalMult`:
- The **attacker's** share multiplies the total the same way SAAB/Class/Affinity/Mystic do (shown
  as its own `Level x1.0N` term in the battle log when it applies).
- The **defender's** share instead raises effective Defense for this hit (folded into the
  displayed `Def(x)` value, the same way Toughen or boots' Defense multiplier already are) --
  it does not get its own labeled log term.

Two same-level fighters see none of this: both shares are exactly 1.0x, so the fight plays out
exactly as if levels didn't exist. The size of the swing is genuinely large even at a small gap
-- see Section 4's damage formula for why a percentage bonus compounds with everything else
multiplicatively, not additively.

### Power buffs/debuffs -- additive, not multiplicative
Berserk (+50%), Fierce (+100%), and Insanity (+50%) all add into **one shared bonus pool**
rather than each multiplying separately -- e.g. all three active at once is `1 + 0.5 + 1.0 +
0.5 = 3.0x` Power, not `1.5 × 2.0 × 1.5`. Hamstring (-25%) and Grapple (-50%) subtract from that
same pool. The combined multiplier is floored at **0.1x minimum**, so it's never possible to
reduce someone's Power all the way to zero through debuffs alone.

### Defense buffs -- also additive
Toughen (+50%) and Invincible's own defense bonus (+50%) add into one pool the same way; both
active at once is `1 + 0.5 + 0.5 = 2.0x` Defense, not `1.5 × 1.5`.

---

## 6. The full ability system

Every fighter has **four move slots plus one Special**, filled as follows:

- **Slot 1 -- Basic** (automatic, no choice): determined by the fighter's own affinity.
- **Slot 2 -- Signature** (automatic, no choice): one fixed, powerful move per affinity.
- **Slot 3 -- Class pool** (player choice): each class has 2 unique options, *plus* the
  fighter can pick one of the other two basics from within their own class as an alt-basic here
  instead (e.g. a Water Magic fighter could run Fire Basic in Slot 3).
- **Slot 4 -- Generic pool** (player choice): shared across every class/affinity, 6 options.
- **Special** (player choice, one pick, used at most once per battle): shared pool of 5,
  equipment-like, not affinity-locked.

**Mana is paid up front** when an action is chosen -- a fighter must be able to afford a move
to select it at all (Mystic is the one exception: it makes the *next* move free regardless of
cost). **Mana regenerates +10% of max Mana at the very end of every turn**, after all moves that
turn have resolved, rounded to the nearest whole number.

### Slot 1 -- Basics (one per affinity, automatic)

| Affinity | Name | Power | Mana | Speed mod | Notes |
|---|---|---|---|---|---|
| Water | Water Basic | 100 | **10 (fixed)** | +1 | Deals +20% Power (120 total) if the Water user acts first this turn. Mana cost is a deliberate exception to the 10%-of-max rule below -- see callout |
| Fire | Fire Basic | 120 | 20 | +0 | 10% of Magic's 200 max Mana |
| Nature | Nature Basic | 80 | 20 | +0 | Heals the user for 50% of damage dealt |
| Slash | Slash Basic | 100 | 5 | +0 | +20% Power if acting *second* this turn |
| Stab | Stab Basic | 100 | 5 | +1 | 10% of Melee's 50 max Mana |
| Smash | Smash Basic | 120 | 5 | -3 | Among the highest basic power in the game |
| Bow | Bow Basic | 100 | 10 | +2 | 10% of Ranged's 100 max Mana |
| LightCrossbow | Light Crossbow Basic | 100 | 10 | +0 | If acting first, opponent's Power is cut 20% this turn |
| HeavyCrossbow | Heavy Crossbow Basic | 130 | 10 | -2 | 10% of Ranged's 100 max Mana |
| Wark | Wark Basic | 88 | 5 | -3 | Low basic power on purpose -- Wark leans on bulk, not damage |

**Important, easy-to-get-wrong detail for guide copy**: every basic's mana cost is exactly 10%
of its class's max Mana **except Water**, which is deliberately fixed at 10 (half of what the
10%-rule would charge a 200-max-Mana fighter). This is an intentional flavor exception, not a
typo -- don't "correct" it to 20 when writing guide content.

### Slot 2 -- Signatures (one per affinity, automatic)

| Affinity | Name | Mana | Power | Effect |
|---|---|---|---|---|
| Water | Frostbind | 30 | 90 | First hit applies Chill; a second hit while already Chilled upgrades it to Frozen (-3 Speed, non-volatile) instead |
| Fire | Ignite | 40 | 160 total | Dealt as a 3-turn burn (~53/turn) instead of immediately |
| Nature | Nature's Callus | 40 | 0 (no damage) | -9 Speed (near-guaranteed to act last); heals for (damage taken this turn + 125) |
| Slash | Riposte | 30 | 200 | -9 Speed; **only fires if Slash was hit by a super-effective attack this same turn** -- otherwise it whiffs entirely for 0 |
| Stab | Impale | 30 | 110 | -1 Speed self-penalty; if Stab is *still* faster than the opponent despite that penalty, adds a flat +40 Power |
| Smash | Stunning Blow | 30 | 100 | Deliberately below Smash's own 120 basic; applies -3 Speed, non-volatile (persists through switching) |
| Bow | Snipe | 25 | 100 | +0 inherent Speed mod; +40% Power if Bow acts first this turn |
| LightCrossbow | Hamstring | 25 | 90 | Applies -25% Power to the target, volatile (persists until the target switches out) |
| HeavyCrossbow | Brace | 25 | 0 (no attack) | Defensive setup turn; if Heavy Crossbow survives the turn, its *next* move deals +100% Power |
| Wark | Taunt | 25 | 140 | Deals its damage **only if the opponent switches out this turn**; otherwise deals 0 |

### Slot 3 -- Class pool (2 per class, player picks one, or an alt-basic instead)

| Class | Name | Mana | Effect |
|---|---|---|---|
| Magic | Self Heal | 50 | Heals the user for 250 |
| Magic | Heal Other | 100 | Wish-style: heals 500 to whoever is active on the user's side at the end of the user's *next* turn |
| Melee | Berserk | 30 | +50% Power, additive, lasts until switch-out |
| Melee | Vampirism | 30 | The user's *next* attack heals for 100% of the damage it deals |
| Ranged | Pestilent Shot | 30 | 80 Power; the target cannot be healed by any source this turn |
| Ranged | Silencing Shot | 25 | 70 Power; if the user acts first, the opponent's already-chosen action fails to go off if it costs 30+ Mana |
| Wark | Toughen | 25 | +50% Defense, additive, lasts until switch-out |
| Wark | Grapple | 25 | -50% Power to **both** combatants, volatile |

### Slot 4 -- Generic pool (shared, 6 options)

| Name | Mana | Effect |
|---|---|---|
| Protect | 25 | **Priority.** Blocks the incoming attack (and its side effects) entirely, regardless of Speed. Fails if the user also used Protect the turn before. |
| Cleanse | 15 | Removes all negative status conditions from the user |
| Haste | 25 | +3 Speed, lasts until switch-out |
| Slow | 25 | -3 Speed to the target, volatile |
| Purge | 15 | Removes all positive status conditions from the enemy |
| Toxin | 25 | Applies non-volatile poison to the target: 100 **true** damage (ignores Defense entirely) at the end of every turn until Cleansed. Persists through switching. |

### Specials (shared pool of 5, one pick per fighter, usable once per battle total)

**Important**: "once per battle" is a single shared flag across all five -- it's not "once per
Special type," it's "you get one Special activation, period, for the whole fight," regardless
of which one is equipped.

| Name | Mana | Effect |
|---|---|---|
| Insanity | 0 (costs 500 HP instead) | Pays a flat 500 HP (50% of max) for +50% Power and +3 Speed, both volatile. **If the user can't afford the HP cost, it fails outright and the Special use is still consumed anyway.** |
| Invincible | 40 | **Priority.** Blocks the incoming hit like Protect, plus +50% Defense, volatile. |
| Revival Chant | 0 | +500 HP (capped at max) and refills Mana to full |
| Mystic | 40 | The user's next move becomes free. If that move deals damage: heals 50% of the damage dealt, and multiplies the damage by 1.5x -- but delivers it as a 3-turn burn instead of immediately, rather than a normal hit. Non-damaging moves simply become free with no other effect. |
| Fierce | 40 | +100% Power, volatile, stacks additively with Berserk and Insanity |

---

## 7. Status effects: the volatile / non-volatile distinction

This is one of the more important things for a guide to get exactly right, since it changes how
a player should think about switching strategically.

**Volatile** statuses clear automatically the moment the affected fighter switches out:
Chill, Slow, Hamstring, Grapple, Berserk, Fierce, Insanity, Haste, Toughen, Invincible, a
primed-but-unused Vampirism or Mystic window, and Brace's armed state.

**Non-volatile** statuses persist through switching -- they stick with the fighter even if
benched and brought back later, and only clear via Cleanse (or, for Toxin, only Cleanse):
**Frozen** (-3 Speed, from Frostbind's second hit), **Stunned** (-3 Speed, from Stunning Blow),
and **Toxin** (100 true damage/turn).

A few other persistence notes worth being precise about in guide copy:
- **Protect fails if you used it the turn immediately before** -- it's not a hard cooldown
  timer, specifically the *previous* turn.
- **Vampirism and Mystic's "next move" window only survives if the very next thing the fighter
  does is an actual attack.** If a Vampirism-primed fighter uses a non-attacking move instead
  (switches priorities, casts a buff, etc.), the window closes unused rather than carrying
  forward indefinitely.
- **Riposte and Taunt are both conditional whiffs, not guaranteed damage** -- Riposte only fires
  if hit super-effectively that same turn, Taunt only fires if the opponent switches out that
  same turn. Both deal literally 0 if their condition isn't met, not reduced damage.

---

## 8. Speed modifiers, stacking

Every active source of Speed modification stacks additively, with no cap in either direction:
Haste (+3), Slow (-3), Frozen (-3), Stunned (-3), Insanity (+3), plus boots (-3 to +3) and
whatever a chosen action's own Speed modifier is that turn. A fighter that's both Frozen and
Slowed at once is at -6 Speed from status alone, not capped at -3 -- these are separate,
independently-tracked effects that happen to share the same magnitude.

---

## 9. Teams, switching, and hidden information

- Battles are **5v5** with one active fighter per side at a time.
- **Switching is its own action** for the turn (costs the turn, doesn't stack with also
  attacking), and resolves before regular attacks except for Taunt's special interception.
- **A fighter fainting mid-battle forces a free replacement** from the bench immediately, not
  counted as using up that side's turn.
- **Hidden information**: an opponent's fighter is shown only as "Unknown [Class]" until it's
  been sent into the field for the first time, at which point it becomes permanently revealed
  (including if switched back out and never re-hidden). **A fighter's boots are never shown to
  the opponent, ever, revealed or not.**

---

## 10. Glossary (for consistent guide terminology)

- **SAAB** -- "Same Affinity Attack Bonus": the 1.25x bonus for using your own basic attack,
  specifically (not an alt-basic, not a signature).
- **Super-effective** -- the 1.5x affinity advantage.
- **Resisted** -- the 0.75x affinity disadvantage.
- **Volatile** vs **non-volatile** -- see Section 7. This distinction is core enough to the
  game's strategy layer that it's worth teaching as vocabulary early in any tutorial, not just
  describing per-ability each time it comes up.
- **True damage** -- damage that bypasses Defense entirely (currently only Toxin).
- **Priority** -- resolves before the opponent's action regardless of Speed (currently only
  Protect and Invincible).
