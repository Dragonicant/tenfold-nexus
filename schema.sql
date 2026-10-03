-- Minimal PBBG account/roster/battle schema. Designed to be portable to a real hosted DB later --
-- node:sqlite is used here purely because it's built into Node with zero install/native-compile
-- risk, which matters for building this fast. It's an EXPERIMENTAL Node feature; a real
-- production host should swap this for a mature driver (better-sqlite3, or Postgres/MySQL for a
-- multi-instance deployment) -- the schema and query shapes here are plain, portable SQL, not
-- reliant on anything node:sqlite-specific.

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,   -- scrypt hash, see auth.js
  password_salt TEXT NOT NULL,
  token_version INTEGER NOT NULL DEFAULT 0, -- bumped to revoke all existing login tokens (see auth.js)
  -- Which tier the token ladders fight at (see index.js's ladderTierFor): NULL = always your
  -- current tier. A lower tier is a fallback when your current one is too hard -- it pays that
  -- tier's rewards and uses that tier's team size and rules.
  ladder_tier INTEGER,
  -- When this player last made an authenticated request (ISO, written at most once a minute by
  -- auth.js's requireAuth). Idle-repeat stops auto-firing once a ring would fire more than
  -- MAX_CATCHUP_MS (game/ladderStreaks.js) after this -- the offline limit.
  last_active_at TEXT,
  -- 1 = a guest account (POST /guest): generated name, no usable password, no market/chat/duels,
  -- deleted after 30 days without play. POST /account/claim turns it into a normal account (0).
  is_guest INTEGER NOT NULL DEFAULT 0,
  -- 1 = an admin forced a rename (POST /admin/players/:id/force-rename): the account was given a
  -- placeholder Guest-NNNNNN name and the player must pick a new one (POST /account/rename).
  -- previous_username keeps the old name meanwhile so they can still log in with it.
  must_rename INTEGER NOT NULL DEFAULT 0,
  previous_username TEXT,
  -- Tokens a live MANUAL coin run spent on entry, as JSON {token, amount}, while that fight is
  -- still in progress (manual fights live only in server memory). Cleared when the fight ends,
  -- is forfeited, or is replaced by another manual battle; still set at boot = the restart killed
  -- the fight, so index.js refunds it.
  manual_coin_escrow TEXT,
  coin INTEGER NOT NULL DEFAULT 100,   -- starting coin; real starting economy TBD
  magic_tokens INTEGER NOT NULL DEFAULT 0,
  melee_tokens INTEGER NOT NULL DEFAULT 0,
  ranged_tokens INTEGER NOT NULL DEFAULT 0,
  tier INTEGER NOT NULL DEFAULT 1,     -- current tier = current team size (1v1 through 5v5)
  level INTEGER NOT NULL DEFAULT 1,    -- 1-10 within the current tier; level 10 win advances tier and resets level to 1
  -- Tier 1's fixed early-game track (see game/earlyGameTrack.js): early_track_starter_aff locks
  -- in whichever character was active in slot 0 the first time it's needed, so the level->
  -- opponent schedule stays stable even if the player later activates a different character.
  -- early_track_teammates_granted counts how many of the track's (at most 2) free teammates have
  -- already been auto-granted, so a retried attempt never grants the same one twice.
  early_track_starter_aff TEXT,
  early_track_teammates_granted INTEGER NOT NULL DEFAULT 0,
  -- Lifetime count of campaign levels ever beaten (every Tier 1 early-track level, every Tier 1
  -- boss, every Tier 2+ procedural level) -- never decreases, unlike `tier`/`level` above which
  -- track current position and can effectively "reset" (level rolls back to 1 on a tier-up).
  -- This is what caps how high a character's own level (characters.level below -- a DIFFERENT
  -- thing from this users.level column, mind the name collision) can be raised to; see
  -- /characters/:id/levelup in index.js.
  campaign_levels_beaten INTEGER NOT NULL DEFAULT 0,
  -- PvE battle pacing (see ladder-streak-system-spec.md and game/ladderStreaks.js) -- there is no
  -- stockpiled resource here on purpose: every battle-starting action (campaign, ladder streak,
  -- manual) starts a fixed TICK_INTERVAL_MS cooldown before another can happen, full stop, never
  -- faster regardless of how long the account sat idle beforehand. cooldown_ends_at is NULL when
  -- idle (ready right now); set to a future timestamp the instant an action fires. While a ladder
  -- streak's own pending decision exists (ladder_streaks.decision_deadline), THAT is the
  -- authoritative cooldown instead -- see index.js's settleAccount, which always checks the
  -- streak first. queued_action_json is the one thing a player can set WHILE the cooldown is
  -- running ("what should fire automatically the moment it ends") -- e.g. {"kind":"campaign"} or
  -- {"kind":"ladder","cls":"Magic"}; consumed (cleared) the instant it fires, one-shot, not a
  -- repeating policy. NULL when the cooldown ends means nothing happens and it just clears.
  cooldown_ends_at TEXT,
  queued_action_json TEXT,
  -- Why the idle-game repeat stopped ITSELF (e.g. a coin run needed tokens the player no longer has),
  -- as JSON, so the player is told even if the ring finished while they were away. Cleared the moment
  -- they start any action or press Stop. NULL when there's nothing to report.
  repeat_notice TEXT,
  -- Which bank/push automation policy is currently active (see game/ladderStreaks.js's POLICIES)
  -- and, for push_to_fixed_depth, the target depth it pushes to before auto-banking.
  -- unlocked_policy_tier gates which policies are purchasable-and-selectable (sequential, like
  -- Tactics' unlock framing) -- 0 means only the free default (auto_bank) is available.
  ladder_policy TEXT NOT NULL DEFAULT 'auto_bank',
  ladder_policy_depth INTEGER,
  unlocked_policy_tier INTEGER NOT NULL DEFAULT 0,
  -- Tactics: the idle-team AI behavior system (see tactics-system-spec.md and game/tactics.js).
  -- Account-wide purchases (which conditions/actions/rule-slots/fallback-config this player has
  -- bought), as JSON text -- same "structured JSON as TEXT" precedent as turn_log_json/
  -- team_state_json below, chosen over per-item rows/columns because the unlock surface here is
  -- open-ended (6 condition types x 5 action types x N rule slots x 1 fallback toggle) rather than
  -- the small fixed set ladder_policy's own flat columns cover. NULL means nothing purchased yet
  -- (game/tactics.js's parseUnlocks treats NULL the same as an explicit empty/default blob).
  tactics_unlocks_json TEXT,
  -- Which tutorial popups (see showTutorialPopup in index.html and STRINGS.tutorial) this account
  -- has already been shown, as a JSON array of string keys, e.g. ["firstCampaign","tacticsUnlocked"].
  -- Unlike firstCampaign's own mandatory-gate trigger (which is inherently one-shot -- once a
  -- roster exists, that code path never runs again), every newer tutorial moment is tied to a
  -- level/tier threshold that stays true forever once crossed, so without this list the popup
  -- would refire on every dashboard poll after the threshold is met. NULL is treated as an empty
  -- list (see index.js's /tutorials/seen).
  tutorials_seen TEXT,
  -- When this account reached its current campaign tier/level (ISO) -- the leaderboard's tiebreaker:
  -- of two players on the same tier and level, whoever got there first ranks higher.
  progress_reached_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per fighter a player owns. `slot_position` is NULL for benched/unused fighters, or an
-- integer 0-4 for a fighter's position in the player's active roster (must stay unique per user
-- while non-null -- enforced in application code, not the schema, since SQLite's partial-unique-
-- index support varies by version).
CREATE TABLE IF NOT EXISTS characters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  cls TEXT NOT NULL,       -- Magic | Melee | Ranged | Wark
  aff TEXT NOT NULL,       -- Water | Fire | Nature | Slash | Stab | Smash | Bow | LightCrossbow | HeavyCrossbow | Wark
  boots TEXT NOT NULL DEFAULT 'Power',
  slot3 TEXT,
  slot4 TEXT,
  special TEXT,
  slot_position INTEGER,   -- NULL = benched, 0-4 = active roster position
  -- Meta-progression, not a battle-setup choice like boots -- raised via /characters/:id/levelup
  -- by spending tokens of this character's own class (Wark: 1 of each, matching its creation
  -- toll), capped by the owning account's users.campaign_levels_beaten. In battle, the higher-
  -- level fighter gets a flat (levelA - levelB)% boost to both Power and Defense -- see
  -- resolveAttack's levelDiff comment in game/harness.js for exactly how.
  level INTEGER NOT NULL DEFAULT 1,
  -- This character's own Tactics rule list + fallback (see tactics-system-spec.md and
  -- game/tactics.js's parseTactics), as JSON text -- per-character, not per-account, since the
  -- spec is explicit that rules aren't shared per-team (switching changes who's active, and each
  -- character keeps its own ordered rule list). NULL means not configured yet (falls back to
  -- game/tactics.js's DEFAULT_TACTICS: zero rules, hardcoded "always Slot 1"), same convention as
  -- users.tactics_unlocks_json above. Only takes effect once this character is level 11+ (see
  -- battleEngine.js's computeFighterMoves for the matching Signature gate); index.js only ever
  -- attaches a fighter's tacticsRules in battle after checking that.
  tactics_json TEXT,
  -- Player-chosen display name (see game/characterNames.js). NULL = no custom name; the UI then
  -- shows the derived "<Affinity> <Class>" label. Purely cosmetic -- nothing keys off it.
  name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Every character lookup in index.js filters by user_id (the roster, the active team, battle
-- setup, ...) -- without this, each one is a full table scan that gets slower as the playerbase
-- grows, not just as one player's own roster grows.
CREATE INDEX IF NOT EXISTS idx_characters_user ON characters(user_id);

-- Team slots (see game/teams.js): saved presets of a complete team + each character's tactics
-- for it. `members_json` is the snapshot; for the ACTIVE team the live characters rows
-- (slot_position, tactics_json) are the source of truth and get written back here on switch.
CREATE TABLE IF NOT EXISTS teams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 0,  -- exactly one active team per user (enforced in application code)
  members_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_teams_user ON teams(user_id);

-- One row per resolved battle, for history/audit -- the full turn log is stored as JSON text
-- (matches the shape capture_battle.js already produces) so a real client can replay it later
-- without needing to re-simulate anything.
-- Daily gameplay totals (diagnostics.js): one row per UTC day and counter, e.g. ("2026-09-28",
-- "campaign.t3.l7.wins", 41). Aggregates only -- nothing here identifies a player.
CREATE TABLE IF NOT EXISTS daily_stats (
  day TEXT NOT NULL,
  key TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, key)
);

CREATE TABLE IF NOT EXISTS battles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  opponent_kind TEXT NOT NULL,   -- 'campaign' | 'ladder_magic' | 'ladder_melee' | 'ladder_ranged' | 'ladder_magic_streak' | 'ladder_melee_streak' | 'ladder_ranged_streak' | 'ai_preset' (legacy MVP spar) | 'pvp_user' (a real duel, see duelChallenges.js)
  opponent_ref TEXT,             -- e.g. preset name/tier; for 'pvp_user' the duel's format tag, e.g. "tier3"
  -- Which real account was the OTHER side of a 'pvp_user' duel -- NULL for every other opponent_kind
  -- (a bot has no users row). Two rows are written per duel, one per participant (see index.js's
  -- saveDuelBattle and battleEngine.js's mirrorBattleResult) -- each row's own user_id is always
  -- "L" in that row's turn_log_json, same convention as every other opponent_kind already follows.
  opponent_user_id INTEGER REFERENCES users(id),
  winner TEXT NOT NULL,          -- 'L' | 'R' | 'draw' (L is always the requesting user's side)
  turn_log_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  -- The two lineups the history list shows (JSON arrays of affinities; right_team has null for any
  -- fighter the player never saw), stored at save time so GET /battles never reads turn_log_json.
  left_team TEXT,
  right_team TEXT
);
-- The battle history list (GET /battles) and every single-battle fetch filter by user_id --
-- this table grows without bound (a row per fight, forever), so this is the index that matters
-- most as the playerbase and its play history grow.
CREATE INDEX IF NOT EXISTS idx_battles_user ON battles(user_id);
-- Deleting an account unlinks the other side of its duels (WHERE opponent_user_id = ?); without this that is a full scan of battles.
CREATE INDEX IF NOT EXISTS idx_battles_opponent ON battles(opponent_user_id);

-- At most one active PvE ladder streak per account (user_id is the PK, not just a foreign key) --
-- its existence at all IS "a bank/push decision is currently pending" (see index.js's
-- settleAccount/describeStreak); a banked or lost streak just deletes this row rather than
-- leaving it in some other state. team_state_json is the player's own team exactly as it stood at
-- the end of the last won leg (HP/mana/statuses/specialUsed, everything) -- Push carries this
-- forward verbatim into the next fight rather than a fresh full-HP team; Bank/loss discard it.
-- `tier` is captured at streak-start (not re-read from users.tier) so a mid-streak campaign
-- tier-up can't desync the streak's own team size from the opponent generator's. pending_intent
-- is a live Push commitment made before decision_deadline arrives -- there's no early-fire path
-- (no stockpiled resource to fire it with), it just tells settleAccount which action to take
-- ONCE the deadline naturally hits, instead of falling back to the account's configured policy.
CREATE TABLE IF NOT EXISTS ladder_streaks (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  ladder_class TEXT NOT NULL,
  tier INTEGER NOT NULL,
  depth INTEGER NOT NULL,
  team_state_json TEXT NOT NULL,
  active_l INTEGER NOT NULL,
  decision_deadline TEXT NOT NULL,
  pending_intent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- The FIRST time each account beat each tier's boss (campaign level 10 of that tier), for the
-- /admin player inspector's "how long did the tier N boss take from account creation" view. One row
-- per (user, tier), written with INSERT OR IGNORE so a replayed win -- the Tier 10 boss can be
-- beaten again forever, see game/tiers.js's advanceCampaign -- never moves the timestamp. Kept as
-- its own table rather than derived from `battles` on read, so it survives any future battle-log
-- pruning; db.js backfills it once from `battles` for wins that predate this table.
CREATE TABLE IF NOT EXISTS boss_clears (
  user_id INTEGER NOT NULL REFERENCES users(id),
  tier INTEGER NOT NULL,
  cleared_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, tier)
);

-- One global room for now -- there's no concept of guilds/parties/DMs yet, and DESIGN.md's own
-- community poll found chat scored low (players lean on Discord instead), so this starts as the
-- simplest real thing rather than building infrastructure for a social feature nobody's asked
-- for yet. `username` is denormalized (not just user_id) so reading the log never needs a JOIN.
--
-- A row with user_id NULL is a SYSTEM announcement (e.g. a duel result), not something a player
-- typed. Its content is structured `event_json` rather than prose in `body`, so the wording
-- lives in strings.js (STRINGS.chat.event) like every other piece of UI copy. `subject_a_id`/
-- `subject_b_id` are the players an announcement is ABOUT -- account deletion erases every
-- announcement naming the deleted user through these (right to erasure), since their username
-- is baked into event_json.
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  username TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  event_json TEXT,
  subject_a_id INTEGER REFERENCES users(id),
  subject_b_id INTEGER REFERENCES users(id)
);

-- Token market: a real price-time-priority order book (buy/sell orders for magic_tokens/
-- melee_tokens/ranged_tokens, priced in coin), not a simple listing board. The three class
-- tokens are the only tradeable resource that exists in this game right now -- this is the
-- trading half of the token economy DESIGN.md already designed around (farm your strong class,
-- trade the surplus for what you're short on).
--
-- Escrow model: coin/tokens are moved out of a user's balance the INSTANT an order is placed
-- (not when it fills), same as a real exchange -- `users.coin`/`*_tokens` already IS a player's
-- free/spendable balance, nothing extra to track. Cancelling refunds whatever's left unfilled.
CREATE TABLE IF NOT EXISTS market_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  side TEXT NOT NULL,             -- 'buy' | 'sell'
  token_type TEXT NOT NULL,       -- 'Magic' | 'Melee' | 'Ranged'
  price INTEGER NOT NULL,         -- coin per token unit (this order's limit price)
  quantity INTEGER NOT NULL,      -- original order size
  remaining INTEGER NOT NULL,     -- unfilled quantity still resting in the book
  status TEXT NOT NULL DEFAULT 'open',  -- 'open' | 'filled' | 'cancelled'
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Covers both hot paths against this table: the matching engine's own lookup (status + side +
-- token_type + a price comparison) and the order-book GROUP BY price index.js builds for
-- GET /market/book/:tokenType -- column order matters here (leftmost-prefix rule), so it's built
-- exactly matching those WHERE clauses' own filter order, price last since it's a range/sort, not
-- an equality filter.
CREATE INDEX IF NOT EXISTS idx_market_orders_book ON market_orders(token_type, side, status, price);
CREATE INDEX IF NOT EXISTS idx_market_orders_user ON market_orders(user_id);

-- One row per match. Executes at the RESTING order's price (the one already in the book), the
-- standard maker's-price rule -- see index.js's matching function for why that means a buyer
-- sometimes gets a partial coin refund (they escrowed at their own limit price, which can be
-- worse than the price they actually paid) but a seller never does (they escrow tokens, a fixed
-- quantity that isn't price-dependent).
-- buy_order_id/sell_order_id/buyer_id/seller_id are all nullable, not NOT NULL, specifically so
-- account deletion (see index.js's /account/delete) can anonymize a deleted user's side of a
-- trade -- NULL out the reference -- instead of being blocked by a foreign key violation or
-- having to delete the whole row and destroy the OTHER (non-deleted) party's legitimate trade
-- history along with it. price/quantity/token_type/created_at survive as an anonymous fact.
CREATE TABLE IF NOT EXISTS market_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_type TEXT NOT NULL,
  price INTEGER NOT NULL,
  quantity INTEGER NOT NULL,
  buy_order_id INTEGER REFERENCES market_orders(id),
  sell_order_id INTEGER REFERENCES market_orders(id),
  buyer_id INTEGER REFERENCES users(id),
  seller_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---- The daily arena (game/pvpLeague.js, arena.js) ----
-- Which of an account's saved Teams (teams table) is its arena team. No row = not entered.
CREATE TABLE IF NOT EXISTS arena_entries (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  team_id INTEGER NOT NULL
);
-- Standing: one row per account that has ever been in a day. Rating moves once per day, after
-- every fight of that day has been fought.
CREATE TABLE IF NOT EXISTS arena_ratings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  rating REAL NOT NULL DEFAULT 1000,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  draws INTEGER NOT NULL DEFAULT 0
);
-- One row per arena day (named by the date of its UTC snapshot). 'running' while fights are still
-- pending, 'done' once ratings are applied.
CREATE TABLE IF NOT EXISTS arena_days (
  day TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  entrants INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  skipped_json TEXT  -- {"idle": 3, "cant_kill": 1, ...}: entered accounts left out of the day, by reason
);
-- Small facts the Arena keeps about itself. 'launch_ms': when its first tick ever ran (the first day waits for the
-- next lock-in after it).
CREATE TABLE IF NOT EXISTS arena_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- Result of the last team check an entrant went through (at snapshot time, or a player's own "test my
-- team"): ok = 1 means it was put in the day's arena; otherwise `problem` says why not.
CREATE TABLE IF NOT EXISTS arena_checks (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  day TEXT,
  ok INTEGER NOT NULL,
  problem TEXT,
  checked_at TEXT NOT NULL
);
-- The frozen team + rating each entrant fights with all day, whatever they edit afterwards.
CREATE TABLE IF NOT EXISTS arena_snapshots (
  day TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  rating REAL NOT NULL,
  setup_json TEXT NOT NULL,
  PRIMARY KEY (day, user_id)
);
-- The day's fixtures, written all at once at snapshot time and worked through gradually. a_user_id
-- is the "L" side of turn_log_json. The replay record (same lean shape as battles.turn_log_json) is
-- kept only for a few days.
CREATE TABLE IF NOT EXISTS arena_fights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  a_user_id INTEGER NOT NULL,
  b_user_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',  -- 'pending' | 'done'
  winner TEXT,                             -- 'L' | 'R' | 'draw' once done
  turn_log_json TEXT,
  -- Rating change this fight was worth to each side (set when the day closes).
  delta_a REAL,
  delta_b REAL
);
CREATE INDEX IF NOT EXISTS idx_arena_fights_day_status ON arena_fights(day, status);
CREATE INDEX IF NOT EXISTS idx_arena_fights_a ON arena_fights(a_user_id);
CREATE INDEX IF NOT EXISTS idx_arena_fights_b ON arena_fights(b_user_id);

-- ---- Automation signals (automation.js): per-account, per-UTC-day counts of player-initiated actions.
-- Informational only -- read by the admin panel, never used to block or penalise anyone. No IP address,
-- browser string or message text. `hours` is a 24-bit mask of the UTC hours with an action; gap_* are the
-- count, sum and sum of squares (seconds) of the gaps between actions within a burst; cats_json counts
-- actions by kind. Rows older than 30 days are deleted, and with the account.
CREATE TABLE IF NOT EXISTS automation_days (
  user_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  hours INTEGER NOT NULL DEFAULT 0,
  actions INTEGER NOT NULL DEFAULT 0,
  gap_n INTEGER NOT NULL DEFAULT 0,
  gap_sum REAL NOT NULL DEFAULT 0,
  gap_sumsq REAL NOT NULL DEFAULT 0,
  fast_gaps INTEGER NOT NULL DEFAULT 0,
  cats_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (user_id, day)
);

-- The latest finished Arena day a player has looked at (drives the "new results" notification).
CREATE TABLE IF NOT EXISTS arena_seen (
  user_id INTEGER PRIMARY KEY,
  day TEXT NOT NULL
);

-- Small one-off facts about the app itself (key -> value), e.g. which one-time data migrations have already run.
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
