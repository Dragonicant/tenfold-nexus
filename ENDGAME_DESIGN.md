# Endgame direction (draft for discussion, 2026-10-03)

Status: **a proposal, nothing built.** Written so the owner can pick a direction; every number here is a placeholder to be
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

- **Renown** is an account level with no cap, earned from endgame activity: Ascension steps, each Arena day (more for a better
  day), and the World Boss below. It is the number that always goes up.
- Each Renown level grants a **Mastery point**, spent in a small tree of **permanent, PvE-only** bonuses (for example: damage
  and HP against non-player teams, an extra Tactics rule slot, an extra saved team). PvE-only means the Arena stays fair: Fair
  Fight already ignores levels, and Mastery would simply not apply there.
- **What it fixes:** Ascension stops being a wall, because Mastery keeps raising PvE power, so "how deep can I go" keeps moving.
  The Arena starts feeding progression (Renown per day played) without handing anyone PvP power.
- Idle fit: Renown accrues from things the idle loop already does (the repeat queue climbing Ascension, the daily Arena).

### 2. The World Boss -- daily, social, competitive

- One boss for the whole server with a huge shared HP pool. Once a day, at the same lock-in as the Arena, every entered player's
  saved team fights it automatically and the damage is added up.
- **Server-wide number go up:** when it falls, the next one is a level higher. Everyone sees "World Boss 37" climb together.
- **Competitive:** a daily damage leaderboard. **Social:** the whole server works on one goal.
- Damage dealt earns Renown, so it feeds the spine.
- Design note from the balance study: single matchups are very lopsided (a fifth of 1v1 pairings are decided 95%+), so a boss
  with one fixed affinity would be "solved" by one counter team. The boss should **rotate its affinities daily** (shown in
  advance), which makes "rebuild your saved team for today's boss" the daily decision.

### 3. Guilds -- the social layer (after 1 and 2)

- Small groups (around 10). A guild's weekly score is its members' Renown gains, Arena results and World Boss damage.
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

## Open questions for the owner

1. Should Renown and Mastery survive the planned wipe (as a legacy carry-over), or reset with everything else?
2. Mastery bonuses: pure stats (damage/HP vs NPCs), or also convenience (extra team slots, extra Tactics rule slots)? Convenience
   overlaps with the Tactics coin sink -- should it replace part of it?
3. World Boss: the same 04:00 UTC lock-in as the Arena, or its own time? Same saved team as the Arena, or a separate one?
4. Guild size, and who can create one (free, or a coin sink)?
5. Anything here that feels off-brand for Tenfold?
