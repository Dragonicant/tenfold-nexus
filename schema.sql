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

-- One row per resolved battle, for history/audit -- the full turn log is stored as JSON text
-- (matches the shape capture_battle.js already produces) so a real client can replay it later
-- without needing to re-simulate anything.
CREATE TABLE IF NOT EXISTS battles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  opponent_kind TEXT NOT NULL,   -- 'campaign' | 'ladder_magic' | 'ladder_melee' | 'ladder_ranged' | 'ladder_magic_streak' | 'ladder_melee_streak' | 'ladder_ranged_streak' | 'ai_preset' (legacy MVP spar); 'pvp_user' once real PvP exists
  opponent_ref TEXT,             -- e.g. preset name/tier
  winner TEXT NOT NULL,          -- 'L' | 'R' | 'draw' (L is always the requesting user's side)
  turn_log_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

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

-- One global room for now -- there's no concept of guilds/parties/DMs yet, and DESIGN.md's own
-- community poll found chat scored low (players lean on Discord instead), so this starts as the
-- simplest real thing rather than building infrastructure for a social feature nobody's asked
-- for yet. `username` is denormalized (not just user_id) so reading the log never needs a JOIN.
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  username TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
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
