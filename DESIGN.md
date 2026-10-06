# Project Design Reference

This document exists to give a fresh working session (e.g. Claude Code) full context on this
project without needing to reconstruct it from scratch. It covers what the game *is*, how the
codebase is organized, every real design decision made so far, what's actually built vs. just
decided, and what's still genuinely open. Treat this as the source of truth for "what have we
already decided" -- if something here conflicts with an assumption being made in a fresh session,
this document wins.

---

## 1. What this is

A browser-based PvP monster battler, being built out into a full PBBG (persistent browser-based
game -- the genre also called "idle MMO in a browser," in the lineage of things like Melvor Idle
or MilkyWay Idle). The battle engine, AI, and evolutionary/testing tooling built so far are meant
to be the *core combat mechanism* of that larger game -- everything else (accounts, progression,
economy) is being layered around a combat system that already exists and is heavily tested.

---

## 2. Combat mechanics reference

- **Classes**: Magic, Melee, Ranged, Wark. Wark sits outside the triangle entirely -- neutral to
  everything, no natural advantage or weakness, tanky, single affinity (also called "Wark").
- **Class triangle** (asymmetric, attacker-only 1.25x bonus): Magic beats Melee, Melee beats
  Ranged, Ranged beats Magic.
- **Affinities**: 10 total -- 9 real (Water/Fire/Nature for Magic, Slash/Stab/Smash for Melee,
  Bow/LightCrossbow/HeavyCrossbow for Ranged) plus Wark. The 9 real affinities sit in their own
  symmetric chart (2x for the attacker if favored, 0.5x if resisted); Wark is neutral to all of
  them.
- **Ability system**, per fighter: Slot 1 (own-affinity basic, auto), Slot 2 (signature, one per
  affinity, auto), Slot 3 (class-specific pool, chosen), Slot 4 (generic pool, chosen), and a
  shared Special pool of 5 (Insanity, Invincible, Revival Chant, Mystic, Fierce), one chosen per
  fighter, usable once per battle.
- **Generic Slot 4 abilities**: Protect, Cleanse, Haste, Slow, Purge, and **Toxin** (added
  mid-session -- 100 true/unmitigated damage per turn, non-volatile, only Cleanse removes it,
  blockable by Protect).
- **5v5 team battles with switching** are fully implemented: dedicated switch action, resolves
  before attacks except Taunt's Pursuit-style interception, forced free replacement on a
  mid-battle faint, non-volatile statuses (Frozen, Stunned) persist through switching while
  volatile ones (Chill, buffs, debuffs) clear.
- **Hidden information**: an opponent fighter is shown only as "Unknown [Class]" until first sent
  into the field, then stays revealed permanently even if switched back out. Enemy boots are
  *never* shown, regardless of reveal state.
- **Four evolved archetypes** exist as distinct playstyles in the evolutionary system:
  - **Stall**: Tank boots, leans Nature/Wark/Water, defensive coverage-optimized (its free roster
    slots are specifically chosen to maximize resistance across all 9 real affinities, not
    random) -- the only archetype with this special treatment, because it was found to be
    structurally the weakest without it.
  - **Hyperoffense**: Fast boots, leans Smash/Fire/HeavyCrossbow, raw burst damage.
  - **Tempo**: Power boots (deliberately not Fast -- wins the speed war by slowing the opponent,
    not by out-speeding them), leans Bow/Stab/LightCrossbow/Water/Smash.
  - **Chip**: Power boots, leans Fire/HeavyCrossbow/LightCrossbow, attrition via Toxin/Ignite/
    Pestilent Shot's heal-denial. Added later than the other three; validated only lightly (legal,
    functional, ~50% win rate in spot-checks with a sensible weakness to burst), not run through
    the full evolutionary extraction/gauntlet pipeline the other three got.

---

## 3. Engine architecture & how to work in this codebase

- **`game/harness.js` is the engine's source of truth**: the data tables (abilities, basics,
  boots, affinity chart) and the turn resolver (`resolveTurnHarness`). `game/scenario.js` layers
  teams and switching on top (`resolveTeamTurn`), and `game/battleEngine.js` runs whole battles
  and rebuilds replays. Edit these directly. (The engine began life inside a React prototype,
  `battle-prototype.jsx`, with `harness.js` extracted from it by a build script; that stopped
  being true as fixes went straight into `harness.js`, so the prototype and the script were
  deleted on 2026-10-06. Both are in git history.)
- **Battle rules are versioned** (`CURRENT_RULES` in `game/scenario.js`): saved battles store
  only their moves and are replayed by re-running the engine, so any change to how a battle plays
  out bumps the version and keeps the old behaviour for old battles. See CLAUDE.md.
- **The standing QA habit, followed all along and worth keeping**: after *any* engine edit, run
  the full regression suite (`npm test`), and the server suites (`npm run test:server`) before
  committing anything the server or page uses. Several real bugs slipped through early on
  specifically because this wasn't done consistently -- treat it as non-negotiable. The full list
  of suites is in CLAUDE.md's Testing section.

### QA tooling built beyond basic regression tests

These three represent a deliberate escalation in *how* bugs get found, and are worth running
proactively, not just when something seems broken:

- **`fuzz_test.js`** -- property-based fuzzer. Random fighters with random ability loadouts take
  random actions (including deliberately unaffordable ones, to stress-test edge handling) for many
  turns, checking invariants that must *always* hold: HP/Mana never negative or over max, no NaN
  or `undefined` anywhere, no exceptions. Uses a seedable PRNG so any failure gives an exact,
  reproducible seed (`node fuzz_test.js --reproduce <seed>`). Run at 1.6M+ battles with zero
  violations found to date.
- **`ai_decision_audit.js`** -- checks *decision quality*, not mechanical correctness. Runs real
  AI-vs-AI battles and flags checkable red flags (reapplying an already-active buff, guaranteed
  Riposte whiffs, a full-value heal used near-full HP, an unfollowed Vampirism/Mystic window).
  This is the automated version of manually reading battle transcripts, which is how the very
  first bug of this kind (Revival Chant used at full HP/Mana) was actually found. This tool
  subsequently found and helped fix real bugs: Brace missing an "already armed" guard (matching
  bugs also found and fixed in Slow/Vampirism/Grapple), and a more serious one -- `protectedThisTurn`
  and `noHealThisTurn` were only ever reset at the *start* of a turn's resolution, never cleared in
  the state actually returned/stored, so a fighter who successfully Protected carried that flag
  into the *next* turn's AI scoring, silently zeroing every attack's score the turn after any
  successful Protect. Also caught a real interaction bug in the "preserve the counter" AI logic
  (see below).
- **`rule_consistency_checker.js`** -- systematically checks two invariants across *every* real
  ability in the game, rather than relying on someone noticing a violation by hand: (1) **Protect
  coverage** -- if an ability has any effect on the opponent when unprotected, it must have zero
  effect when they're Protected (found and helped fix Grapple's Protect-bypass); (2) **already-
  active guard** -- any ability that sets a boolean status flag that doesn't stack must score
  near-zero when that flag is already true (catches the Brace/Slow/Vampirism/Grapple bug class
  generically). Currently reports **clean across all 39 abilities**. Worth re-running after any
  new ability is added.

### AI decision-making notes worth knowing

- The AI is a pure greedy evaluator: score every available option, take the highest number, every
  turn, with no memory of a longer-term plan. This is directly relevant to how Tactics/bosses will
  eventually need to layer sequencing on top (see Section 5).
- **"Preserve the counter" logic**: if a fighter is a hard counter (2x) to a different, currently-
  benched opponent threat, and the fight in front of them right now isn't equally good, the AI
  will discount non-lethal attacks -- but *only* if doing so would make switching away the
  genuinely better option once switching's own real cost is priced in. An earlier version
  discounted the attack unconditionally whenever a benched counter existed, which could let some
  unrelated passive move (Haste, Cleanse) win by default even when the only available switch was
  terrible -- that's not preservation, it's just eating the same damage while dealing none back.
  Fixed to only apply when it can actually achieve its purpose. Never applies with a pending
  Vampirism/Mystic window open (that's a separate, larger fix -- see engine changelog below).

---

## 4. Evolutionary / meta-analysis pipeline

- **`meta_sim.js`** -- evolutionary team-building simulator. Genomes are "archetype-anchored": each
  commits to one of the four playstyles, with 2 of 5 fighters ("anchors") permanently locked to
  that archetype's boots + affinity identity (can never mutate away), while the other 3 evolve
  freely. Stall specifically also has its *entire* 5-affinity roster locked as a package once
  chosen (not just the 2 anchors) -- mutation only touches its boots/movesets -- because letting
  its free slots randomly re-roll was silently eroding the defensive-coverage advantage that makes
  Stall viable at all.
- **`extract_ai_presets.js`** -- runs several independent evolutionary trials, pools the strongest
  genome per playstyle from each, and **cross-validates every candidate against a broad gauntlet
  of opponents it never trained against** before selecting a winner. This mattered in practice: a
  candidate's *in-population* fitness is a noisy, self-referential signal (a genome that beat
  weak, similarly-drifted opponents in its own population can look artificially strong) --
  candidates have been seen with mediocre in-population fitness but the best real gauntlet
  performance, and vice versa. Produces `ai_presets.js` (currently 12 presets: 4 archetypes x
  Easy/Medium/Hard tiers, tiers picked by percentile from the same evolved pool, not hand-
  weakened). **Needs re-extraction whenever AI scoring logic changes** -- this has happened
  multiple times already, each time catching a real tier-order inversion the previous scoring
  logic had baked in. As of October 2026 the presets are **not wired into any opponent
  generation**; whether and how they're used is part of the open AI review (Section 7).
- **Real meta-findings from many runs, worth keeping in mind for balance work**: Smash has been
  the single most-picked affinity in essentially every run; Slash trends toward near-extinction;
  Tank boots (Stall's boots) stays suppressed except during Stall's occasional population surges;
  the population cycles through archetype dominance in a rock-paper-scissors pattern over many
  generations (observed: Tempo dominant for a long stretch, then Hyperoffense/Stall resurgence),
  which never fully settles into a stable equilibrium in the runs done so far.
- **`ladder_economy_sim.js` -- superseded, kept only as a historical record.** This tested a
  *3v3*, class-locked ladder model with a raw HP-multiplier for tier difficulty. Both of those
  specific choices were later explicitly overridden (see Section 5: ladders are 5v5, and tier
  difficulty scales some other way, not stats). The one finding from it that's still real and
  relevant: **in a pure-class 3v3 format, the class-disadvantaged farmer's win rate was ~0% at
  every tier** -- a hard wall in practice, not the "inefficient but not blocked" the design
  intended. The mechanism (a team with zero internal affinity diversity has the class
  disadvantage compound across every single matchup simultaneously, with no favorable individual
  trade to lean on) is likely still relevant even under the corrected 5v5 model, since sizes 1-3
  are *still* pure-class under the current design -- **this needs to be re-tested once the real
  tier-difficulty mechanism is designed**, not assumed solved just because the team size changed.

---

## 5. PBBG design decisions

### Economy: the token loop

Three class-locked farming ladders (Magic, Melee, Ranged -- **not** affinity-locked, and **not** a
4-node system including Chip/Hyperoffense/etc.; this was deliberately simplified from an earlier,
messier draft to ride the clean class triangle instead of the tangled 9-affinity chart). Each
ladder's defender team is drawn from that class's affinities; winning generates that class's
token. **Levelling a Wark costs a share of every token type** (recruiting one costs coin, like any
fighter after the free starter). The intent: if Wark becomes the accepted
"meta" pick for main-progression content, demand for all three tokens rises, which pushes players
toward maintaining strong teams in *all three* classes (since the efficient way to farm a ladder
is bringing the class that counters it) -- making the economy self-correcting rather than
converging on one dominant strategy. Farming with the "wrong" class is intended to be **soft-
gated** (inefficient, not blocked) -- this is the exact claim that tested badly under the old 3v3
model (see above) and needs re-validation under the real one.

**Ladder/roster generation** (implemented in `rosterGenerator.js`): a legal roster is built from
"N core affinities of the class, then fill any remaining slots from *outside* the class." At team
sizes 1-3, this is just N of the class's own 3 affinities (which of them, if fewer than 3, is
picked randomly -- confirmed as the intended behavior). At sizes 4-5, the 3 core affinities are
always present, and the 1-2 remaining slots are filled from a *different* class (or Wark) --
deliberately reintroducing internal roster diversity right at the tier where the "zero favorable
trades" problem would otherwise bite hardest. **Ladders scale in lockstep with the player's own
tier** -- a Tier 2 player farms a 2v2 ladder, not a fixed-size ladder independent of progression --
so the token economy is present and touchable from a brand-new player's very first session, not a
late-game system.

**Correction to note carefully**: an earlier pass modeled ladders as a fixed 3v3 with a raw HP
multiplier scaling tier difficulty. Both were overridden: ladders **scale with the tier's team
size** (above), and **tier difficulty comes from enemy level** -- campaign enemies are level
(tier−1)×10 + level, ladder enemies level with the tier (`game/tiers.js`), and a level gap gives
the higher-level side a damage edge. Do not reintroduce stat/HP scaling without revisiting this
decision explicitly. (Fair Fight battles -- the Arena, and opt-in duels -- ignore levels.)

**Open, unsolved problem, flagged directly by the person building this**: Tactics (below) is a
one-time, finite cost -- it cannot be the main gold/coin sink, since a sink needs to keep draining
currency indefinitely, and a finite unlock tree eventually gets maxed out. Recruiting fighters
(1,000 coin each after the starter), coin ladders and the market exist now, but **a recurring
sink is still needed** (confirmed 2026-10-06). Don't assume this is solved.

### Progression structure

- **Tiers 1-10, team size = tier up to 5.** Tier 1 is 1v1, Tier 2 is 2v2, through Tier 5 at full
  5v5; Tiers 6-10 stay 5v5 and get harder through enemy level. This applies to both the main
  campaign *and* the farming ladders (see above) in lockstep. Tier 11 is the **Ascension**, a
  procedural post-campaign climb.
- **10 levels per tier.** Levels 1-9 are procedurally generated fresh each attempt (no seed
  persistence -- a loss just means try again, not "face the identical roster again"). **Level 10
  is a hand-authored tier boss** (built: `game/bosses.js`).
- **Built scope**: a 100-level campaign (10 tiers x 10 levels) with 10 hand-authored bosses, then
  the Ascension. The campaign is due a rework before the next wipe (see Section 9's endgame
  entries); its opponents are shown to the player on purpose -- hiding a static team only made
  players lose once to see it.
- **After the campaign**: the Ascension was the first answer to "what now"; it isn't enough on its
  own. The endgame direction is in Section 9 and `ENDGAME_DESIGN.md`.
- **Tier-10 bosses use the exact same Tactics system players get**, not a separate scripting
  engine -- a boss is just a hand-authored Tactics script with deliberate sequencing (example
  given: apply Toxin, then pivot to Wark and stall). This means whatever gets built for boss
  authoring *is* the Tactics engine, used twice, not two separate systems. Tactics will have a
  **designer-only** "fallback to AI" option, so not every decision point needs to be scripted by
  hand -- explicitly **not** meant to be player-facing.

### Tactics (the idle-team AI behavior system)

- **This is the name, final.** It's the system that controls a player's team's decisions while
  they're not actively playing (idle-game automation, in the shape of e.g. Final Fantasy XII's
  Gambit system, though that specific reference wasn't familiar to the person building this and
  shouldn't be assumed as shared vocabulary going forward -- describe the mechanism plainly
  instead of by that name).
- **Tactics is the game's main gold/coin sink** (though see the open problem above -- it's a
  *finite* sink and something else needs to cover ongoing drain).
- **Default is deliberately, extremely barebones**: with zero Tactics purchased, a team can only
  spam its first move slot, no conditionals, no choices at all. This is intentional -- it makes
  the value of every single unlock immediately, viscerally obvious.
- Players spend coin to unlock if-statements and other conditional types on top of that baseline.
- **Character switching itself is also gated behind Tactics/coin**, not free. The intended pacing:
  start players with exactly 1 character and scale up slowly; players will likely be able to
  afford switching by around the time they unlock their second character (switching being
  meaningless with only 1 character anyway, so nothing is lost by it not being available yet).
- The *player-facing* conditional vocabulary is **built** (`game/tactics.js`): conditions on
  own/enemy HP %, mana for the rule's own action, own/enemy debuff statuses, enemy affinity and
  enemy class, up to 3 per rule joined with AND/OR and each negatable; actions Slot 1-4, Special
  and switch to a chosen teammate; up to 5 rules plus a configurable fallback, all bought with
  coin. Unlocks at fighter level 11. Gaps players have hit, with a measured value for each, are
  collected in `TACTICS_WISHLIST.md` -- nothing on it is approved to build.
- Player fighters act **only** by their Tactics; the heuristic AI scorer drives NPC opponents.

### Onboarding & tone

- Onboarding needs to be **extremely smooth** -- explicitly framed as a genre-wide weak point
  (PBBGs have a reputation for wiki-dependent, jargon-heavy first hours) and a deliberate
  differentiator here.
- The in-game guide/tutorial text needs to be **extremely well-written and human**, not dry or
  robotic.
- **`BATTLE_SYSTEM_REFERENCE.md`** (repo root) is the authoritative source for every exact number
  used in guide copy, tooltips, or tutorial text -- stats, mana costs, multipliers, every ability's
  precise effect, pulled directly from the live engine rather than recalled from memory. If guide
  content needs a specific number, it comes from there, not a plausible-sounding approximation.
  The in-game Game Guide (`STRINGS.guide.sections` in `public/strings.js`) is deliberately *not* a
  full transcription of it -- it stays in accessible, human prose for a first-time player, while
  the reference document is the precise backing source when a number needs checking or a new
  section needs writing.
- **Text externalization: established, standing convention.** Every piece of user-facing text in
  `index.html` and `battle-replay-viewer.html` lives in `server/public/strings.js`, not inline --
  a single flat file organized by feature area (`STRINGS.auth`, `STRINGS.market`, `STRINGS.guide`,
  etc.), loaded via `<script src="strings.js">` before each page's own inline script. Static copy
  is a plain string; text needing a real value baked in (a username, a price, a tier number) is a
  small function returning a template literal, e.g. `STRINGS.battle.tierLevel(tier, level)`.
  **Any new UI copy goes into strings.js first, referenced by key -- never a string literal
  inline in the HTML/JS.** The point isn't translation infrastructure (no i18n library, no
  build step, and none is planned) -- it's that the wording itself was largely AI-drafted and the
  person building this wants one file where it can all be found and rewritten by hand, without
  hunting through render logic to find where a given sentence lives.

### Community feature-priority signal (history: an informal poll from September 2026, 66 votes at
last check, multi-select, "what does *your* essential PBBG include"; kept as a record, not updated)

Multiplayer 18%, Market 15%, Social Features (grouping/guild) 14%, Class Selection 11%,
Comfortable UI/UX 11%, Leaderboard 9%, Systems ("things to figure out") 8%, Chat 6%, Player
Opposition/PvP 6%, Art Assets 3%. Worth noting: PvP and Chat both scored low despite this being a
PvP-combat-core game -- plausible reading discussed was that social/economic systems are what
bring people back day-to-day, with PvP as more of a periodic event than the main loop, and that
"social" may be mentally outsourced to Discord rather than expected in-client.

---

## 6. Backend: what's actually built

A real, public game runs on this code (tenfold.nexus), so the detailed, current description of
the backend lives with the code rather than here: **CLAUDE.md** covers production, testing and
the systems worth knowing before touching them (teams, the Arena, battle-rules versions, login
tokens, automation signals, the admin panel, account deletion), and the files themselves are
commented. This section only records the choices behind it.

- **Stack, deliberately minimal**: Express + `node:sqlite` (built into Node) + hand-rolled auth
  (`crypto.scrypt` passwords, HMAC-signed tokens). `node:sqlite` was originally meant to be
  swapped for a mature driver before real hosting; prod has run on it publicly without trouble,
  and **no switch is intended** (decided 2026-10-06). Queries stay plain SQL in `db.js`/`index.js`
  in case that ever changes.
- **Server-authoritative**: every battle is resolved on the server; the client only renders.
- **Frontend**: vanilla JS, no build step, served by the same Express server (`public/`). All copy
  in `public/strings.js` (Section 8).

---

## 7. Explicitly open / unresolved (do not silently assume these are solved)

1. **The main recurring coin sink.** Tactics is one-time/finite; recruiting, coin ladders and the
   market exist, but something still needs to drain currency continuously. Confirmed needed
   2026-10-06. Sized in `tools/economy_report.md` (the real problem: nothing recurring is worth
   earning; a growing post-100 rank cost is the candidate).
2. **The AI, as a whole.** As of 2026-10-06 the owner's read is that the NPC AI is **too skilled
   at many points** and needs looking at as a whole -- difficulty, what each opponent kind should
   play like, and whether the evolved presets (Section 4) have a place. Measured in
   `tools/ai_report.md` (its edge is decisions, mostly switching; a move-randomness dial is the
   cleanest knob). A per-content dial (all zero) is built, unmerged, on branch
   `proposal/ai-difficulty-dial`.
3. **Combat math: softening the super-effective multiplier** (2x dealt / 0.5x taken) so levels and
   non-counter play matter more -- approved after the September playtest, to be chosen from
   simulations of several options; studied in `tools/se_report.md` (recommends 1.5 / 0.75 with a
   Smash/Magic pass, `tools/balance_pass_report.md`). Built, unmerged, on branch
   `proposal/se-1.5-0.75` (battle rules 5; two commits, multiplier and balance pass, separable). Toxin's true damage never respects level.
4. **The real coin/token numbers.** The reward curves are real values, not placeholders, but far
   from final.
5. **The endgame.** Direction agreed, design still open -- see Section 9 and `ENDGAME_DESIGN.md`.

Resolved since September, kept here so they aren't reopened by accident: tier difficulty is enemy
level (Section 5); the Tactics vocabulary is built (Section 5); the 3v3-era question of whether
wrong-class ladder farming is a hard wall was dropped (2026-10-06).

---

## 8. Working-style notes (how this project has actually been built)

- **Test empirically before trusting a design claim, especially an economic or balance one.**
  The single biggest recurring pattern all session: several plausible-sounding designs (the
  original 4-node token economy, the 3v3 ladder model) were built into a real simulation against
  the actual combat engine rather than reasoned about abstractly, and genuinely failed or needed
  correction as a result. This is a deliberate, valued way of working here, not a one-off.
- **Manually watching real output catches things automated checks don't**, and vice versa --
  the fuzzer, the decision auditor, and the consistency checker each catch a genuinely different
  *class* of bug (mechanical correctness, decision quality, and cross-ability invariants,
  respectively). Don't assume one substitutes for the others.
- **Full regression after every engine change, no exceptions** (`npm test`, plus the server
  suites before committing) -- this was explicitly asked for as a firm, ongoing commitment after
  bugs slipped through when it wasn't followed consistently early on.
- **There's a real appetite for switching between deep simulation/verification work and pure
  design conversation** depending on what's being decided -- when the conversation is about
  direction rather than mechanics, prefer talking it through over immediately building something.
- **All user-facing text goes in `server/public/strings.js`, never inline -- no exceptions, this
  is a firm standing rule, not a preference to weigh against convenience.** Any new label, button,
  error message, or block of copy gets added there first and referenced by key. The reason is
  practical, not architectural: a lot of this project's wording was AI-drafted, and the person
  building this wants exactly one place to find and rewrite any sentence in the game by hand,
  without having to trace through render logic to find where it lives.

---

## 9. Decisions since September 2026

One line each; the detail lives where each points. Dated so a later change of mind is visible.

**Idle loop and economy (after the September playtest, 2026-09-29)**
- Auto-repeat campaign stops after N losses in a row; the player sets their own fallback action;
  a full repeat queue runs several steps across the idle window, worked from the top, each
  ladder/coin step at its own tier. (Built.)
- **The offline catch-up stays a flat 26 hours at full rate. Never soften it.**
- Tokens need sinks after the level cap (gear, Tactics costs, respec, fighter growth). Approved;
  post-100 growth is being designed as part of the endgame.
- Ladders: no changes for now; revisit after the combat-math change (Section 7).

**The daily Arena (built 2026-10-02, live 2026-10-03)** -- `arena.js`, `game/pvpLeague.js`
- Idle PvP: one saved team per player, frozen at a daily 04:00 UTC snapshot; ~20 fights a day
  against near-rated opponents, fought in the background; everyone is just a participant (no
  attacker/defender).
- **Fair Fight** (levels ignored, hidden in replays); Elo per player from 1000, K=8, applied once a
  day; the leaderboard shows rating only.
- Entry: Tier 5 reached, still inside the 26h offline limit, and passing the team check (a
  stall-gauntlet) at snapshot time. Replays kept 3 days, own fights only.
- **Rewards are on the back burner, possibly never.** If the Arena ever gives anything, it's
  PvP-only progression, never PvE power (player poll, Oct 2026).

**Endgame direction (2026-10-03 onward)** -- `ENDGAME_DESIGN.md`
- **Tasks have random elements**: players face a varied pool of opponents, not one discrete team
  they can look up and counter. Content variety, not dice in combat. Better Tactics don't solve
  this -- measured: they raise the skill ceiling without making teams less counterable
  (`TACTICS_WISHLIST.md`).
- No single "main" activity: a menu of endgame activities to choose from (Pokémon-postgame style).
- Progression is per fighter and comes from **spending resources**, not from use; after level 100
  growth is much sparser and slower.
- Tenfold is a synergy of PBBG and monster-battler mechanics -- give the monster-battler side equal
  weight.
- Breeding with Palworld-style traits, Battle Frontier-style Dome and Tower, guilds: in design.
  Rejected: pageants/contests, rental-team modes, account-wide mastery, a hall of fame, a daily egg.

**Systems and principles**
- **Battle rules are versioned** (Section 3); bump `CURRENT_RULES` for any change to how a battle
  plays out.
- **One daily reset time, 04:00 UTC**, for anything measured daily.
- **Automation is informational only**: activity signals and a score for the admin, never used to
  block or punish anyone; answer automation with better design, not enforcement. No IPs or browser
  strings are stored.
- **Saved teams are snapshots**: the roster bar and loadout edits change only the working lineup;
  a saved team changes on an explicit "Save lineup" (Tactics saves are the exception).
- **The admin panel is meant to stay open all day**; admin features must be cheap to poll and
  must not grow without bound.
- **SQLite (`node:sqlite`) stays** (Section 6).
