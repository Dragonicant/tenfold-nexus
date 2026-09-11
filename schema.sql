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
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per resolved battle, for history/audit -- the full turn log is stored as JSON text
-- (matches the shape capture_battle.js already produces) so a real client can replay it later
-- without needing to re-simulate anything.
CREATE TABLE IF NOT EXISTS battles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  opponent_kind TEXT NOT NULL,   -- 'campaign' | 'ladder_magic' | 'ladder_melee' | 'ladder_ranged' | 'ai_preset' (legacy MVP spar); 'pvp_user' once real PvP exists
  opponent_ref TEXT,             -- e.g. preset name/tier
  winner TEXT NOT NULL,          -- 'L' | 'R' | 'draw' (L is always the requesting user's side)
  turn_log_json TEXT NOT NULL,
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
