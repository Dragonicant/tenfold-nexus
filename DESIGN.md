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

- **`battle-prototype.jsx` is the source of truth.** It's a single React component containing all
  game data tables and the real turn-resolution logic.
- **`harness.js` is extracted, not hand-written.** `build_harness.py` pulls the real engine code
  out of the JSX via brace-matching (not a reimplementation) into a pure, React-free module usable
  from plain Node scripts. **Any edit to the engine must go into the JSX first, then
  `build_harness.py` re-run** -- editing `harness.js` directly will be silently overwritten.
- **The standing QA habit, followed all session and worth keeping**: after *any* engine edit,
  rebuild the harness and run the full regression suite (`python3 build_harness.py && node
  tests.js`), and additionally `bash render.sh && node ui_test.js` if the UI/JSX structure itself
  changed. Several real bugs slipped through earlier specifically because this wasn't done
  consistently -- treat it as non-negotiable.
- **Test suites** (all passing as of last check): `tests.js` (120+ engine regression tests),
  `ui_test.js` (jsdom rendering/interaction tests), `scenario.js` (ad-hoc single-scenario
  reproduction, supports both 1v1 and team/switching).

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
  logic had baked in.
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
token. **Wark costs 1 token of each type to field.** The intent: if Wark becomes the accepted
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

**Correction to note carefully**: an earlier pass modeled ladders as 3v3 with a raw HP multiplier
scaling tier difficulty. Both were explicitly overridden: **ladders are 5v5** (matching the
5-tier team-size structure below), and **tier difficulty scales some other way, not raw stats** --
the actual mechanism has not been designed yet. Do not reintroduce stat/HP scaling without
revisiting this decision explicitly.

**Open, unsolved problem, flagged directly by the person building this**: Tactics (below) is a
one-time, finite cost -- it cannot be the main gold/coin sink, since a sink needs to keep draining
currency indefinitely, and a finite unlock tree eventually gets maxed out. **What the actual
recurring sink is has not been decided and was flagged as something likely needing significant
future help with.** Don't assume this is solved.

### Progression structure

- **Tier number = team size.** Tier 1 is 1v1, Tier 2 is 2v2, through Tier 5 at full 5v5. This
  applies to both the main campaign *and* the farming ladders (see above) in lockstep.
- **10 levels per tier.** Levels 1-9 are procedurally generated fresh each attempt (no seed
  persistence -- a loss just means try again, not "face the identical roster again"). **Level 10
  is a hand-authored tier boss.**
- **First-patch scope**: a complete 100-level experience (5 tiers x 10 levels), meaning the actual
  bespoke design labor for a full launch is realistically just **10 hand-touched boss encounters**
  (one per tier), not 100 individually-designed levels.
- **After the first patch**: an open-ended procedural endgame for players who want to keep
  playing, which will eventually stagnate in difficulty -- this was stated plainly as an accepted,
  known limitation, not a problem to solve now.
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
- The *player-facing* conditional vocabulary itself (what's actually checkable -- opponent HP
  thresholds, status flags, revealed opponent class, etc.) has **not been designed yet**. Treat
  this as a real, open design surface, not something to invent unprompted.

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

### Community feature-priority signal (informal poll, in progress, 66 votes at last check, multi-
select, "what does *your* essential PBBG include")

Multiplayer 18%, Market 15%, Social Features (grouping/guild) 14%, Class Selection 11%,
Comfortable UI/UX 11%, Leaderboard 9%, Systems ("things to figure out") 8%, Chat 6%, Player
Opposition/PvP 6%, Art Assets 3%. Worth noting: PvP and Chat both scored low despite this being a
PvP-combat-core game -- plausible reading discussed was that social/economic systems are what
bring people back day-to-day, with PvP as more of a periodic event than the main loop, and that
"social" may be mentally outsourced to Discord rather than expected in-client.

---

## 6. Backend: what's actually built

A real, running, tested Express backend exists (not a mockup) -- signup, login, roster
management, and server-authoritative battle resolution have all been verified against a live
local server with real HTTP requests, not just unit-tested in isolation.

**Stack, deliberately minimal**: Express (the one real dependency) + `node:sqlite` (built into
Node 22, chosen specifically to avoid native-compile risk/install time -- **this is an
experimental Node feature and should be swapped for a mature driver, e.g. Postgres or
better-sqlite3, before any real hosting**; the schema and queries were kept deliberately plain SQL
so this swap only touches `db.js`) + hand-rolled auth (async `crypto.scrypt` for password hashing,
a hand-rolled HMAC-signed token, zero extra dependencies for either -- this was a deliberate choice
under time pressure, not a statement that a real JWT library shouldn't be used eventually).

**Schema** (`schema.sql`): `users` (auth fields, coin, magic/melee/ranged token balances, tier,
level), `characters` (one row per fighter owned, `slot_position` null = benched or 0-4 = active
roster slot), `battles` (full history with the complete turn log stored as JSON, so a client could
replay any past battle without re-simulating).

**Endpoints, all tested against a live server**:
- `POST /signup`, `POST /login` -- with real validation (username/password length, duplicate
  rejection, wrong-password rejection, all returning honest error messages, not generic ones)
- `GET /me` -- account state + full roster
- `POST /characters`, `GET /characters`, `POST /characters/:id/activate` -- roster CRUD, with
  tier-gated slot assignment (can't activate into a slot beyond your current tier's team size) and
  slot-collision rejection
- **Wark's token toll is actually implemented and tested**, not just designed: creating a Wark
  character checks for 1 of each token type, rejects with a clear error if short, and deducts
  *exactly* 1 of each on success (verified via direct DB inspection, not just the response body)
- `POST /battle/vs-ai` -- an early, now-legacy fixed-opponent test endpoint, kept for now but
  superseded in purpose by the two below
- `POST /campaign/attempt` -- real tier/level progression. Win advances the level (level 9 win
  makes level 10 attackable); **hitting level 10 returns an honest 501 "boss content not
  implemented yet"** rather than quietly running a procedural fight and pretending it's the boss.
  The opponent here is `generateCampaignTeam` (no class lock, guarantees Magic/Melee/Ranged
  presence at size >= 3, matching the same invariant the engine enforces everywhere else).
- `POST /ladder/:cls/attempt` -- class-locked farming, uses `generateLadderTeam`, awards that
  class's token on a win. **The token-award curve (currently just `tier` tokens per win) is an
  explicit placeholder**, not a real balance decision -- same for `/campaign/attempt`'s coin
  reward (`tier * 10`).

**Frontend**: `server/public/index.html` -- a real, working login/signup/dashboard page, vanilla
JS (no build step, no framework), served directly by the Express server itself so there's exactly
one command to run and one URL to open. Matches the game's established dark-slate/amber visual
language. Session persists across a real page reload via a token in `localStorage`; logout clears
it; an invalid/expired stored token gracefully falls back to the login screen rather than erroring.
Verified with `test_login_ui.js` -- a jsdom-driven test suite that does real typing and clicking
against a genuinely running server, not calling internal functions directly.

**Known rough edges, worth fixing during any migration, not signs of a broken design**:
- `harness.js` and `scenario.js` currently exist in **two places** -- the top-level project and a
  duplicated copy inside `server/game/` -- because the sandbox this was built in had no clean way
  to reference files outside a script's own folder. In a real repo, collapse this to one canonical
  copy.
- The battle log returned by `/campaign/attempt` and `/ladder/:cls/attempt` is the full raw turn
  log array -- fine for now, but a real client will want this rendered more like
  `battle-replay-viewer.html` already does, not a wall of text.

---

## 7. Explicitly open / unresolved (do not silently assume these are solved)

1. **The main recurring coin sink.** Tactics is one-time/finite; something else needs to drain
   currency continuously. Not designed.
2. **The real tier-difficulty mechanism.** Confirmed *not* raw stat/HP scaling. No replacement
   mechanism has been specified yet.
3. **Whether the disadvantaged-class farming problem is actually solved under 5v5.** It was found
   broken under the old 3v3 model; the fix (5v5 with outside-class fill at sizes 4-5) was designed
   partly *in response* to this, but was never re-simulated to confirm it actually resolves the
   issue rather than just changing its shape.
4. **Tactics' player-facing conditional vocabulary.** What's actually checkable/scriptable has not
   been designed.
5. **The real coin/token numbers.** Every reward curve currently in the backend (`tier * 10` coin,
   `tier` tokens) is a clearly-flagged placeholder, not a considered balance pass.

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
- **Rebuild + full regression after every engine change, no exceptions** -- this was explicitly
  asked for as a firm, ongoing commitment after bugs slipped through when it wasn't followed
  consistently early on.
- **There's a real appetite for switching between deep simulation/verification work and pure
  design conversation** depending on what's being decided -- when the conversation is about
  direction rather than mechanics, prefer talking it through over immediately building something.
- **All user-facing text goes in `server/public/strings.js`, never inline -- no exceptions, this
  is a firm standing rule, not a preference to weigh against convenience.** Any new label, button,
  error message, or block of copy gets added there first and referenced by key. The reason is
  practical, not architectural: a lot of this project's wording was AI-drafted, and the person
  building this wants exactly one place to find and rewrite any sentence in the game by hand,
  without having to trace through render logic to find where it lives.
