# Endgame direction (draft for discussion, 2026-10-03)

Status: **a proposal, nothing built.** Updated 2026-10-03 with the owner's first answers (see "Decisions so far"). Written so the owner can pick a direction; every number here is a placeholder to be
tuned with simulation before anything ships. The balance findings it leans on are in `tools/balance_report.md`.

## What the owner asked for

- **"Number go up is fun."** Progress itself can be the reward, as long as it is meaningfully tangible.
- **Idle-friendly:** playable by someone who checks in once a day.
- **Competitive and social** would both be great; it doesn't have to be solo.
- **Permanent progression** is in scope.
- Today there is no endgame: players reach the end and quit.

Constraints carried over from earlier decisions:
- The Arena is **Fair Fight** (levels don't count). Keep PvP fair: no permanent power may leak into it.
- **Never soften the 26-hour offline limit** (a standing decision) -- so no endgame perk may extend it.
- Arena **rewards are on the back burner**; "progress as the reward" is the frame instead.
- A **campaign rework and a wipe** are planned. The endgame should plug into whatever the new campaign becomes, not depend on
  today's tier numbers.

## Decisions so far (2026-10-03)

- **Design principle: tasks have random elements.** Players should face a *distribution* of opponents (a level, boss or
  challenge drawn from a varied pool), not one discrete opponent they can look up and counter. Showing the pool keeps it fair
  -- the old "lose once to see the team, then counter it" loop is exactly what this replaces. (Not combat RNG: the fights
  themselves stay as they are.) The balance study backs it: against a varied pool even the best team wins ~85%, a typical one
  ~50%, so breadth matters.
- **The Arena gives Arena-only progression.** A poll of players (17 votes) put "PvP gives PvP-only rewards" first at 53%, and
  "major currency, PvP mandatory" at 0%. So the Arena does NOT feed Renown; it gets its own track (ranks, season titles,
  Arena-only things later).
- **Progression is per fighter, not per account.** Account-wide Mastery is out ("lame"); each fighter grows on its own
  (PvE-only stats, pure number-go-up that never touches the Arena). It resets with the wipe.
- **One daily timer for everything:** anything measured daily (Arena, World Boss, any future daily) uses the same 04:00 UTC
  reset.
- **No "main" activity.** Like Pokémon's postgame, the endgame is a *menu* of activities and each player picks what suits
  them. (Pokémon Contests/pageants were named as a unique thing worth considering, even though not on-theme; some players
  love the grind of Pokémon breeding.)
- **Growth comes from spending resources, not from use** -- to drive the economy. Fighters do not grow just by fighting.
- **After level 100 everything is much sparser:** growth continues, but at a much slower rate.
- **No pageant/contest mode.** (Considered and dropped by the owner.)
- **No rental-team modes.** The Battle Factory's rental format is not what's wanted; the rest of Emerald's Battle Frontier is
  the reference (see "Frontier-style facilities").
- **Breeding: players love all of it** -- the chase for a best-in-slot fighter most of all, plus collecting, trading and the
  social side of breeding together.
- **Post-100 growth spends coin, tokens and something new** (a new endgame resource).
- **Of the Frontier facilities, only the Dome and the Tower appeal** for now (Palace, Arena, Pike, Pyramid: not currently).
  The owner is still ruminating -- keep presenting options rather than locking a plan.
- **The Arena stays Fair Fight:** bred traits and post-100 growth do not count there. A future guild PvP mode could let them
  count.
- **Dome: register 5, field 3 per round**, with a Tactics-style rule system for choosing who plays each round. **The
  champion's throne is a keeper.**
- **Tower:** "a little unexciting but fine".
- **Breeding is Palworld-style traits, not hidden potential.** Hidden stat rolls can't really stay hidden (players work them
  out), so instead fighters carry **traits** drawn from a list, and the full list of possible traits is not shown -- players
  discover it.
- **Breeding: two parents, no daily egg** (hatching is not tied to the daily reset). The rare cosmetic variant could be a
  **special name font**.
- **Breeding socially:** borrowing a guildmate's fighter as a parent -- yes. Trading fighters/eggs on the market -- yes. A
  hall of fame -- no. Its rental-team, random-draw idea should be drawn on, not built as
  the centrepiece.
- **"Raid" adds nothing over "World Boss"** -- it's just a label. Dropped; the World Boss stays as described.
- **The World Boss has its own saved team**, not the Arena team, and locks in at the shared daily reset.
- **Guilds start as 10-player groups**, and creating one costs some coin (a coin sink).
- **Arena seasons: undecided** -- not part of the plan until the owner wants them.
- **Identity check:** Tenfold is a synergy of PBBG mechanics and monster-battler mechanics. Most ideas so far lean PBBG
  (account levels, guilds, daily ticks); the monster-battler side needs equal weight -- see "Monster-battler ideas" below.

## Why there's no endgame today

- After the Tier 10 boss, the only number still moving is the **Ascension step**. Fighters cap at level 100 while each step's
  enemy is one level higher, so every step is a little harder (+1% per level of gap) and nothing on the player's side grows to
  meet it. Ascension is a wall that arrives slowly, not a goal.
- The **Arena** is the one endgame activity, but it doesn't change anything about the player: a rating is zero-sum, can go down,
  and unlocks nothing.
- There is **nothing to do together.** Chat and duels exist, but no shared goal. (The community poll in DESIGN.md had
  "Multiplayer" 18% and "Social features (grouping/guild)" 14% -- the two biggest asks.)

## Proposal: one progression spine, fed by daily activities

### 1. Renown and Mastery -- the spine (personal, permanent, uncapped)

- **Renown** is an account level with no cap, earned from PvE endgame activity: Ascension steps and the World Boss below (not
  the Arena -- see Decisions). It is the number that always goes up.
- Each Renown level grants a **Mastery point**, spent on **permanent, PvE-only stat** bonuses (damage and HP against non-player
  teams). PvE-only means the Arena stays fair: Fair
  Fight already ignores levels, and Mastery would simply not apply there.
- **What it fixes:** Ascension stops being a wall, because Mastery keeps raising PvE power, so "how deep can I go" keeps moving.
  The Arena gets its own progression track instead (below), per the PvP-only-rewards decision.
- Idle fit: Renown accrues from things the idle loop already does (the repeat queue climbing Ascension, the daily World Boss).
- Random elements: Ascension steps should draw from varied opponent pools rather than one fixed team per step.

### 1b. Arena progression -- Arena-only

- Arena ranks (named tiers from rating) and titles shown on the leaderboard and in chat; seasons only if the owner decides to.
  Possibly Arena-only cosmetics or an Arena-only currency later. Nothing that changes PvE power, nothing PvP-mandatory.

### 2. The World Boss -- daily, social, competitive

- One boss for the whole server with a huge shared HP pool. Once a day every entered player's chosen **World Boss team** (its own
  saved team, separate from the Arena team) fights it automatically and the damage is added up.
- **Server-wide number go up:** when it falls, the next one is a level higher. Everyone sees "World Boss 37" climb together.
- **Competitive:** a daily damage leaderboard. **Social:** the whole server works on one goal.
- Damage dealt earns Renown, so it feeds the spine.
- Design note from the balance study: single matchups are very lopsided (a fifth of 1v1 pairings are decided 95%+), so a boss
  with one fixed affinity would be "solved" by one counter team. The boss should **rotate its affinities daily** (shown in
  advance), which makes "rebuild your saved team for today's boss" the daily decision.

### 3. Guilds -- the social layer (after 1 and 2)

- Groups of up to 10 players; creating one costs coin. A guild's weekly score is its members' Renown gains, Arena results and World Boss damage.
- **Guild level** goes up permanently with that score (another shared number), with guild cosmetics (name colour, banner) and a
  guild chat channel. A weekly guild leaderboard gives the competitive edge.
- Kept for third because it needs 1 and 2 to have something to add up.

### Optional: Gauntlet trials

- Rotating PvE puzzles that test Tactics under a constraint ("no Slot 3", "3 fighters only"). Skill-based rather than
  number-based, so a good complement but not the spine. Revisit once the spine exists.

## Suggested phases

1. **Renown + Mastery**, hooked into Ascension and the daily Arena. Smallest, and it gives every existing activity a progression
   meaning on its own.
2. **World Boss**, sharing the Arena's lock-in, worker and saved-team machinery.
3. **Guilds.**

Before building phase 1: a **pacing simulator** calibrated on the real health-report numbers (time to reach each tier, daily
fights), so Renown curves and Mastery values are chosen by simulation, not guessed.

## The endgame menu (current shape)

No single main activity; each item is a different way to play, and each pays the resources that per-fighter growth spends.

| Activity | Plays like | Social / competitive | Random elements |
| --- | --- | --- | --- |
| Ascension, reworked | idle PvE depth | depth leaderboard | each step drawn from a varied pool |
| World Boss | once a day, own team | server-wide total, damage board | daily line-up |
| Arena | once a day, own team | rating ladder (Arena-only progression) | blind opponents |
| Breeding-style chase | the long grind for a perfect fighter | market trading of results | rolled outcomes |
| Frontier-style facilities | own-team challenges with a twist each (see below) | streak/championship boards, symbols | per facility |
| Guilds | the layer that adds members' results together | weekly guild board | -- |

Per-fighter growth sits under all of it: spend resources on a fighter, slowly, past level 100.

## Frontier-style facilities (from Pokémon Emerald's Battle Frontier, minus the rental Factory)

How each Emerald facility works, and what a Tenfold version could be. All use the player's own fighters.

- **Tower** -- *Emerald:* streaks of 7-trainer rounds, a Frontier Brain at battles 35 and 70.
  *Tenfold:* this is what Ascension / ladder streaks already are. A reworked Ascension drawing each step from a varied pool,
  with a boss checkpoint every so often, is the Tower.
- **Dome** -- *Emerald:* a 16-entrant elimination tournament; you register 3, see your next opponent's team, and pick 2 for
  each match. *Tenfold:* a daily player tournament at the shared reset. Register a squad bigger than the format (say 7 for
  5v5) and choose per round who plays -- counter-picking turned into a skill *inside* a varied field instead of a way to solve
  one fixed opponent. Competitive and social, and resolves while you're away.
- **Palace** -- *Emerald:* you don't command your Pokémon; each acts by its Nature. *Tenfold:* no Tactics allowed -- each
  fighter acts by a temperament it was born with. This ties straight into breeding: temperament becomes something to breed
  for, and the Palace is where it matters most.
- **Arena** -- *Emerald:* 1v1, no switching, judged after 3 turns on Mind (attacking), Skill (hits landed) and Body (HP
  left). *Tenfold:* short judged bouts. **Caution:** judging on how a fight goes is close to the pageant idea that was dropped.
- **Pike** -- *Emerald:* 14 rooms, pick one of three doors each time, a hint about what's behind one; rooms hold trainer
  fights, wild fights, double battles, status ailments, healing. *Tenfold:* a run of rooms with random events, HP carried
  between rooms, and bank-or-push at checkpoints (the ladder-streak risk mechanic). Random elements are the whole point.
- **Pyramid** -- *Emerald:* floors explored in the dark; held items removed and your bag surrendered; items found on the way
  are kept only if you clear the round. *Tenfold:* a roguelite run where you pick up temporary boosts along the way and lose
  them on a loss -- again a natural fit for bank-or-push.
- **Frontier Brains and symbols** -- *Emerald:* a boss at set streaks gives a Silver symbol, a later rematch a Gold one;
  Battle Points buy rewards. *Tenfold:* a named boss per facility, silver/gold symbols to collect and show off, and a
  **Frontier currency** -- a natural candidate for the "something new" that post-100 growth spends.

## Monster-battler ideas (to balance the PBBG-leaning ones above)

What the endgame looks like in monster battlers, and how each could fit Tenfold:
- **Battle Frontier / Battle Factory:** streak facilities with rule twists. The Factory hands you *rental* teams drawn at random
  -- the purest form of "plan for a distribution, not one opponent". Tenfold already has ladder streaks (bank/push) to build on,
  and Tactics make it idle-friendly. Best streak is a natural number-go-up and leaderboard.
- **Raids** (Max/Tera raids): the World Boss *is* a raid. Framing it that way, with a daily-rotating type line-up shown in
  advance, is both monster-battler flavour and the random-elements principle.
- **Raising individual monsters** (IVs, natures, training): today every fighter of an affinity is identical apart from level and
  kit. Per-fighter growth beyond the cap, or rolled traits on recruit, would make "my Smash Fighter" personal and give
  number-go-up per monster rather than per account -- Mastery could be per fighter instead of account-wide.
- **Collection** (a dex, rare variants): collecting every affinity/variant, with rare cosmetic variants as the "shiny".
- **Formats** (Showdown tiers, monotype, doubles): rotating Arena formats (e.g. "3v3 week", "single class") add variety to PvP
  without seasons.

## Open questions for the owner

1. Which Frontier-style facilities appeal (Tower, Dome, Palace, Arena, Pike, Pyramid)?
2. Is a Frontier currency the "something new" that post-100 growth spends, or should it be a breeding material?
3. Which menu items first?
