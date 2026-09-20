const express = require("express");
const { run, get, all, transaction } = require("./db.js");
const { hashPassword, verifyPassword, signToken, requireAuth } = require("./auth.js");
const { runBattle, runBattleFromTeams, instantiateSide } = require("./game/battleEngine.js");
const { generateCampaignTeam, generateLadderTeam, generateStreakOpponent } = require("./game/rosterGenerator.js");
const { LADDER_DROPS, BANK_PUSH_UNLOCK_LEVEL, TICK_INTERVAL_MS, MAX_CATCHUP_STEPS, streakReward, POLICIES, isPolicyUnlocked, decidePolicyAction } = require("./game/ladderStreaks.js");
const {
  CONDITIONS, ACTIONS, ADDITIONAL_RULE_SLOTS, FALLBACK_UNLOCK_COST, STATUS_KEYS, AFFINITIES,
  parseUnlocks, parseTactics, validateRuleList, upgradeLegacyTargets,
} = require("./game/tactics.js");
const { cleanCharacterName } = require("./game/characterNames.js");
const { snapshotMembers, loadMembers, parseMembers, nextTeamName, describeTeam } = require("./game/teams.js");
const { MAX_CHARACTER_LEVEL, teamSizeForTier, advanceCampaign } = require("./game/tiers.js");
const { bossTeamFor } = require("./game/bosses.js");
const { AI_PRESETS } = require("./game/ai_presets.js");
const { abilityOptions, classOfAffinity } = require("./game/harness.js");
const { TRACK: EARLY_TRACK, entryFor: earlyTrackEntryFor, bossOpponentFor: earlyTrackBossOpponentFor } = require("./game/earlyGameTrack.js");
const manualBattle = require("./game/manualBattle.js");
const { COIN_LADDER_MIN_TIER, COIN_LADDERS, coinPayout, tokenCost, generateCoinLadderTeam } = require("./game/coinLadders.js");

const app = express();
app.use(express.json());
app.use(express.static(require("path").join(__dirname, "public")));

// Enemy level runs continuously across tiers, 10 levels per tier: Tier 1 Level 1 = 1, Tier 1 boss
// (Level 10) = 10, Tier 2 Level 1 = 11 ... Tier 10 Level 10 = 100. Never resets to 1 on a tier-up.
function campaignEnemyLevel(tier, level) { return (tier - 1) * 10 + level; }
// Ladder opponents level up with the tier too (depth doesn't change it): Tier 1 = level 1, Tier 2 =
// level 10, Tier 3 = level 20, ... i.e. (tier - 1) * 10 from Tier 2 on.
function ladderEnemyLevel(tier) { return tier === 1 ? 1 : (tier - 1) * 10; }
function withLadderLevel(team, tier) { return team.map((t) => ({ ...t, level: ladderEnemyLevel(tier) })); }

const VALID_CLASSES = { Magic: ["Water", "Fire", "Nature"], Melee: ["Slash", "Stab", "Smash"], Ranged: ["Bow", "LightCrossbow", "HeavyCrossbow"], Wark: ["Wark"] };
const VALID_BOOTS = ["Fast", "Power", "Tank"];

// Wraps a runBattle() result into the shape battle-replay-viewer.html expects (same shape
// capture_battle.js produces), and persists it -- this is what schema.sql's turn_log_json
// comment always said would happen ("matches the shape capture_battle.js already produces")
// but wasn't actually true until now; earlier this stored only the flat log array.
function saveBattle(userId, opponentKind, opponentRef, leftName, rightName, result) {
  const record = { title: `${leftName} vs ${rightName}`, leftName, rightName, winner: result.winner, initial: result.initial, turns: result.turnRecords };
  const saved = run(
    "INSERT INTO battles (user_id, opponent_kind, opponent_ref, winner, turn_log_json) VALUES (?, ?, ?, ?, ?)",
    [userId, opponentKind, opponentRef, result.winner, JSON.stringify(record)]
  );
  return { battleId: Number(saved.lastInsertRowid), record };
}

// Summarizes a stored battle record into what each side's team actually WAS, for the battle
// history list -- L (the requesting user) always knows their own team; R (the opponent) only
// reveals a bench slot's affinity if that fighter was actually sent out at some point (matches
// the same sticky "revealed" rule the live battle UI already uses -- once shown, always shown,
// even after switching out). A slot that never went active comes back as `null`, not a real
// affinity -- the frontend decides how to render "unknown" (e.g. "???"), this just refuses to
// leak information the player never actually saw during the fight.
function summarizeTeams(record) {
  // `initial` only exists on records captured after it was added (see flattenToSteps's own
  // comment in battle-replay-viewer.html) -- an older stored battle falls back to its first real
  // turn snapshot, which still has the same starting roster/bench shape.
  const firstSnapshot = record.initial || record.turns[0];
  if (!firstSnapshot) return { leftTeam: [], rightTeam: [] };
  const revealedRight = new Array(firstSnapshot.right.bench.length).fill(false);
  const snapshots = record.initial ? [record.initial] : [];
  for (const turn of record.turns) {
    if (turn.half) snapshots.push(turn.half);
    snapshots.push(turn);
  }
  for (const snap of snapshots) {
    snap.right.bench.forEach((b, i) => { if (b.isActive) revealedRight[i] = true; });
  }
  return {
    leftTeam: firstSnapshot.left.bench.map((b) => b.aff),
    rightTeam: firstSnapshot.right.bench.map((b, i) => (revealedRight[i] ? b.aff : null)),
  };
}

// Builds one player-owned character's battle setup, carrying the two fields battleEngine.js needs
// to gate Signature and dispatch to Tactics instead of the heuristic AI (see its
// computeFighterMoves/chooseAction and tactics-system-spec.md): `isPlayerCharacter` (NPCs,
// generated fresh by rosterGenerator.js, never carry this or a meaningful level) and
// `tacticsRules` (only attached once this specific character has actually unlocked Tactics,
// i.e. level 11+ -- a locked character's tactics_json, if any, is simply never read into battle).
// `basicsOnly` (Tier 1 campaign/ladder format) still zeroes out boots/slot3/slot4/special exactly
// as every existing call site already did by hand; this just centralizes that instead of repeating
// the same five-field object shape at every call site.
function toPlayerFighterSetup(c, { basicsOnly = false } = {}) {
  // A player character ALWAYS acts by its Tactics -- never the NPC heuristic scorer, which is what
  // used to make unconfigured characters switch out and pick moves on their own. Below level 11
  // (Tactics not unlocked) or with nothing authored, that's just the default: no rules, fallback
  // "always Slot 1", so the only switch that ever happens is the forced one after a faint.
  const tacticsRules = c.level >= 11 ? parseTactics(c.tactics_json) : { rules: [], fallback: { type: "slot1" } };
  return {
    charId: c.id, // Tactics' switch rules point at a character, not a roster position
    cls: c.cls, aff: c.aff,
    boots: basicsOnly ? null : c.boots,
    slot3: basicsOnly ? null : c.slot3,
    slot4: basicsOnly ? null : c.slot4,
    special: basicsOnly ? null : c.special,
    level: c.level,
    basicsOnly,
    isPlayerCharacter: true,
    tacticsRules,
  };
}

// ---- Static game data ----
// The 12 evolutionarily-extracted AI presets (4 archetypes x Easy/Medium/Hard), see
// tools/extract_ai_presets.js. Not wired into any opponent-generation endpoint yet -- campaign
// and ladder attempts still use generateCampaignTeam/generateLadderTeam's procedural generation.
// This just makes the presets fetchable so a client (e.g. a "Quick Match vs preset" mode, which
// battle-prototype.jsx's own setup screen already has client-side) has something to call.
app.get("/ai-presets", (req, res) => {
  res.json({ presets: AI_PRESETS });
});

// The real, authoritative Slot 3/4/Special choices for a class+affinity combo (harness.js's
// abilityOptions -- same data the engine itself resolves actions against), so the team editor
// can render genuine options with real names/notes/mana costs instead of a hand-duplicated copy
// that could drift out of sync.
app.get("/ability-options/:cls/:aff", (req, res) => {
  const { cls, aff } = req.params;
  if (!VALID_CLASSES[cls] || !VALID_CLASSES[cls].includes(aff)) return res.status(400).json({ error: `Invalid class/affinity combination: ${cls}/${aff}` });
  res.json({ options: abilityOptions({ cls, aff }) });
});

// ---- Accounts ----
app.post("/signup", async (req, res) => {
  const { username, password } = req.body || {};
  if (!username || typeof username !== "string" || username.length < 3) return res.status(400).json({ error: "Username must be at least 3 characters" });
  if (!password || typeof password !== "string" || password.length < 6) return res.status(400).json({ error: "Password must be at least 6 characters" });
  if (get("SELECT id FROM users WHERE username = ?", [username])) return res.status(409).json({ error: "Username already taken" });

  const { hash, salt } = await hashPassword(password);
  const result = run("INSERT INTO users (username, password_hash, password_salt) VALUES (?, ?, ?)", [username, hash, salt]);
  const userId = Number(result.lastInsertRowid);
  const token = signToken({ userId });
  res.status(201).json({ token, user: { id: userId, username, coin: 100, magic_tokens: 0, melee_tokens: 0, ranged_tokens: 0, tier: 1, level: 1 } });
});

app.post("/login", async (req, res) => {
  const { username, password } = req.body || {};
  const user = get("SELECT * FROM users WHERE username = ?", [username || ""]);
  if (!user || !(await verifyPassword(password || "", user.password_hash, user.password_salt))) {
    return res.status(401).json({ error: "Invalid username or password" });
  }
  const token = signToken({ userId: user.id });
  res.json({ token, user: { id: user.id, username: user.username, coin: user.coin, magic_tokens: user.magic_tokens, melee_tokens: user.melee_tokens, ranged_tokens: user.ranged_tokens, tier: user.tier, level: user.level } });
});

app.get("/me", requireAuth, (req, res) => {
  settleAccount(req.userId);
  const user = get("SELECT id, username, coin, magic_tokens, melee_tokens, ranged_tokens, tier, level, campaign_levels_beaten, cooldown_ends_at, queued_action_json, repeat_notice FROM users WHERE id = ?", [req.userId]);
  if (!user) return res.status(404).json({ error: "User not found" });
  const roster = all("SELECT * FROM characters WHERE user_id = ? ORDER BY slot_position IS NULL, slot_position", [req.userId]);
  res.json({ user: { ...user, cooldown: describeCooldown(req.userId, user), devToolsEnabled: DEV_TOOLS_ENABLED }, roster });
});

// ---- Roster ----
app.post("/characters", requireAuth, (req, res) => {
  const { cls, aff, boots } = req.body || {};
  if (!VALID_CLASSES[cls] || !VALID_CLASSES[cls].includes(aff)) return res.status(400).json({ error: `Invalid class/affinity combination: ${cls}/${aff}` });
  if (!VALID_BOOTS.includes(boots || "Power")) return res.status(400).json({ error: "Invalid boots" });

  const hasAnyCharacter = get("SELECT id FROM characters WHERE user_id = ? LIMIT 1", [req.userId]);

  // Wark toll: 1 of each class's ladder token per Wark fielded, spent (not just checked) on
  // creation -- this is the whole point of the token design, so it has to actually happen here,
  // not just be validated. Waived for a brand-new account's very first character: a new player
  // has 0 tokens of anything, so without this Wark could never be picked as a starter at all. See
  // EARLY_GAME_TRACK_DESIGN_v2.md's Wark starter track.
  if (cls === "Wark" && hasAnyCharacter) {
    const user = get("SELECT magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [req.userId]);
    if (user.magic_tokens < 1 || user.melee_tokens < 1 || user.ranged_tokens < 1) {
      return res.status(402).json({ error: "Fielding Wark costs 1 Magic + 1 Melee + 1 Ranged token", tokens: user });
    }
    run("UPDATE users SET magic_tokens = magic_tokens - 1, melee_tokens = melee_tokens - 1, ranged_tokens = ranged_tokens - 1 WHERE id = ?", [req.userId]);
  }

  // A brand-new account's very first character goes straight into the party (slot 0), not the
  // bench -- an account with zero characters can only be at the mandatory first-fighter gate (see
  // showCharacterPicker in index.html), and leaving a player's only fighter benched right after
  // picking it forces an extra, confusing "why can't I fight yet" click before their first battle.
  const slotPosition = hasAnyCharacter ? null : 0;
  const result = run(
    "INSERT INTO characters (user_id, cls, aff, boots, slot3, slot4, special, slot_position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [req.userId, cls, aff, boots || "Power", req.body.slot3 || null, req.body.slot4 || null, req.body.special || null, slotPosition]
  );
  const character = get("SELECT * FROM characters WHERE id = ?", [Number(result.lastInsertRowid)]);
  res.status(201).json({ character });
});

app.get("/characters", requireAuth, (req, res) => {
  res.json({ characters: all("SELECT * FROM characters WHERE user_id = ?", [req.userId]) });
});

// Boots/Slot3/Slot4/Special can be changed at any time, not just at creation -- per design,
// nothing about them is locked in once picked. Class/affinity are the fighter's fixed identity
// and aren't editable here. Each field is independently optional in the request (only the ones
// present get validated/changed) so the team editor can save a single field at a time.
app.post("/characters/:id/loadout", requireAuth, (req, res) => {
  const character = get("SELECT * FROM characters WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!character) return res.status(404).json({ error: "Character not found" });

  const { boots, slot3, slot4, special } = req.body || {};
  const opts = abilityOptions({ cls: character.cls, aff: character.aff });
  const updates = {};

  if (boots !== undefined) {
    if (!VALID_BOOTS.includes(boots)) return res.status(400).json({ error: "Invalid boots" });
    updates.boots = boots;
  }
  if (slot3 !== undefined) {
    if (slot3 !== null && !opts.slot3choices.some((a) => a.id === slot3)) return res.status(400).json({ error: `Invalid Slot 3 choice for ${character.aff} ${character.cls}: ${slot3}` });
    updates.slot3 = slot3;
  }
  if (slot4 !== undefined) {
    if (slot4 !== null && !opts.slot4choices.some((a) => a.id === slot4)) return res.status(400).json({ error: `Invalid Slot 4 choice: ${slot4}` });
    updates.slot4 = slot4;
  }
  if (special !== undefined) {
    if (special !== null && !opts.specialChoices.some((a) => a.id === special)) return res.status(400).json({ error: `Invalid Special choice: ${special}` });
    updates.special = special;
  }

  const fields = Object.keys(updates);
  if (!fields.length) return res.status(400).json({ error: "No loadout fields given (boots/slot3/slot4/special)" });
  run(`UPDATE characters SET ${fields.map((f) => `${f} = ?`).join(", ")} WHERE id = ?`, [...fields.map((f) => updates[f]), req.params.id]);
  res.json({ character: get("SELECT * FROM characters WHERE id = ?", [req.params.id]) });
});

app.post("/characters/:id/activate", requireAuth, (req, res) => {
  const character = get("SELECT * FROM characters WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!character) return res.status(404).json({ error: "Character not found" });
  const { slotPosition } = req.body || {};
  const user = get("SELECT tier FROM users WHERE id = ?", [req.userId]);
  if (slotPosition !== null && (slotPosition < 0 || slotPosition >= teamSizeForTier(user.tier))) {
    return res.status(400).json({ error: `Slot position must be within your current team size (0-${teamSizeForTier(user.tier) - 1})` });
  }
  if (slotPosition !== null) {
    const occupied = get("SELECT id FROM characters WHERE user_id = ? AND slot_position = ? AND id != ?", [req.userId, slotPosition, req.params.id]);
    if (occupied) return res.status(409).json({ error: "That slot is already occupied -- deactivate the other character first" });
  }
  run("UPDATE characters SET slot_position = ? WHERE id = ?", [slotPosition, req.params.id]);
  res.json({ character: get("SELECT * FROM characters WHERE id = ?", [req.params.id]) });
});

// Character leveling: a meta-progression stat, not a battle-setup choice like boots or loadout.
// Costs tokens of the character's own class (Wark: 1 of EACH type, matching its creation toll) to
// go from its current level to the next -- a simple linear curve, `currentLevel` tokens per step
// up, an explicit placeholder like this codebase's other reward/cost curves (easy to retune
// later). Capped by the owning ACCOUNT's campaign_levels_beaten (schema.sql) -- a character can
// never be leveled past what the account has actually earned through campaign progress, so this
// can't be used to bypass campaign progression, only to spend farmed tokens on an edge within it.
app.post("/characters/:id/levelup", requireAuth, (req, res) => {
  const character = get("SELECT * FROM characters WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!character) return res.status(404).json({ error: "Character not found" });
  const user = get("SELECT campaign_levels_beaten, magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [req.userId]);
  const cap = Math.min(MAX_CHARACTER_LEVEL, user.campaign_levels_beaten + 1);
  if (character.level >= cap) {
    return res.status(400).json({ error: `This character is already at your account's level cap (${cap}). Beat more campaign levels to raise it.` });
  }
  const cost = character.level;
  if (character.cls === "Wark") {
    if (user.magic_tokens < cost || user.melee_tokens < cost || user.ranged_tokens < cost) {
      return res.status(402).json({ error: `Leveling this Wark up costs ${cost} of each token type`, tokens: user });
    }
    run("UPDATE users SET magic_tokens = magic_tokens - ?, melee_tokens = melee_tokens - ?, ranged_tokens = ranged_tokens - ? WHERE id = ?", [cost, cost, cost, req.userId]);
  } else {
    const tokenColumn = LADDER_TOKEN_COLUMN[character.cls];
    if (user[tokenColumn] < cost) {
      return res.status(402).json({ error: `Leveling this character up costs ${cost} ${character.cls} tokens`, tokens: user });
    }
    run(`UPDATE users SET ${tokenColumn} = ${tokenColumn} - ? WHERE id = ?`, [cost, req.userId]);
  }
  run("UPDATE characters SET level = level + 1 WHERE id = ?", [req.params.id]);
  const updatedUser = get("SELECT coin, magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [req.userId]);
  res.json({ character: get("SELECT * FROM characters WHERE id = ?", [req.params.id]), tokens: updatedUser });
});

// ---- Tactics (see tactics-system-spec.md and game/tactics.js): a character's own rule list is
// per-character (not shared per-team, since switching changes who's active), and only takes
// effect in battle once this specific character is level 11+ -- see toPlayerFighterSetup and
// battleEngine.js's matching Signature gate. Purchasing conditions/actions/slots/the fallback
// toggle is account-wide (see the /tactics endpoints further down); this pair of endpoints is
// just reading/writing one character's own authored rules against whatever the account has
// already unlocked. ----
app.get("/characters/:id/tactics", requireAuth, (req, res) => {
  const character = get("SELECT * FROM characters WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!character) return res.status(404).json({ error: "Character not found" });
  const roster = all("SELECT id, slot_position FROM characters WHERE user_id = ?", [req.userId]);
  res.json({ unlocked: character.level >= 11, tactics: upgradeLegacyTargets(parseTactics(character.tactics_json), roster) });
});

// ---- Team slots (see game/teams.js): saved presets of a whole team + each character's tactics.
// The active team's live state is the characters' own slot_position/tactics_json, so nothing in
// combat knows teams exist; a team row is a snapshot that's refreshed from the live state right
// before anything reads or switches it. An account's first team is created lazily. ----
function ensureTeams(userId) {
  if (!get("SELECT id FROM teams WHERE user_id = ? LIMIT 1", [userId])) {
    run("INSERT INTO teams (user_id, name, active, members_json) VALUES (?, ?, 1, '[]')", [userId, "Team 1"]);
  }
}
function syncActiveTeam(userId) {
  ensureTeams(userId);
  const chars = all("SELECT id, slot_position, tactics_json FROM characters WHERE user_id = ?", [userId]);
  run("UPDATE teams SET members_json = ? WHERE user_id = ? AND active = 1", [JSON.stringify(snapshotMembers(chars)), userId]);
}
function teamsPayload(userId) {
  syncActiveTeam(userId);
  return { teams: all("SELECT * FROM teams WHERE user_id = ? ORDER BY id", [userId]).map((t) => describeTeam(t, parseMembers(t.members_json))) };
}
const findTeam = (req) => get("SELECT * FROM teams WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);

app.get("/teams", requireAuth, (req, res) => res.json(teamsPayload(req.userId)));

// A new team starts EMPTY (no fielded characters, blank tactics) and isn't activated.
app.post("/teams", requireAuth, (req, res) => {
  syncActiveTeam(req.userId);
  const existing = all("SELECT name FROM teams WHERE user_id = ?", [req.userId]);
  run("INSERT INTO teams (user_id, name, active, members_json) VALUES (?, ?, 0, '[]')", [req.userId, nextTeamName(existing)]);
  res.status(201).json(teamsPayload(req.userId));
});

// Free, instant, any time: bank the outgoing team's live state, then load the incoming snapshot.
app.post("/teams/:id/activate", requireAuth, (req, res) => {
  const team = findTeam(req);
  if (!team) return res.status(404).json({ error: "Team not found" });
  syncActiveTeam(req.userId);
  const target = findTeam(req);
  transaction(() => {
    const chars = all("SELECT id FROM characters WHERE user_id = ?", [req.userId]);
    for (const l of loadMembers(chars, parseMembers(target.members_json))) {
      run("UPDATE characters SET slot_position = ?, tactics_json = ? WHERE id = ?", [l.slot_position, l.tactics_json, l.id]);
    }
    run("UPDATE teams SET active = 0 WHERE user_id = ?", [req.userId]);
    run("UPDATE teams SET active = 1 WHERE id = ?", [target.id]);
  });
  res.json(teamsPayload(req.userId));
});

app.put("/teams/:id/name", requireAuth, (req, res) => {
  const team = findTeam(req);
  if (!team) return res.status(404).json({ error: "Team not found" });
  const cleaned = cleanCharacterName((req.body || {}).name);
  if (cleaned.error) return res.status(400).json({ error: cleaned.error });
  run("UPDATE teams SET name = ? WHERE id = ?", [cleaned.name || team.name, team.id]);
  res.json(teamsPayload(req.userId));
});

app.delete("/teams/:id", requireAuth, (req, res) => {
  const team = findTeam(req);
  if (!team) return res.status(404).json({ error: "Team not found" });
  if (team.active) return res.status(400).json({ error: "You can't delete the active team -- switch to another team first" });
  run("DELETE FROM teams WHERE id = ?", [team.id]);
  res.json(teamsPayload(req.userId));
});

// Rename a character (cosmetic; an empty name clears it back to the derived "<Affinity> <Class>").
app.put("/characters/:id/name", requireAuth, (req, res) => {
  const character = get("SELECT * FROM characters WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!character) return res.status(404).json({ error: "Character not found" });
  const cleaned = cleanCharacterName((req.body || {}).name);
  if (cleaned.error) return res.status(400).json({ error: cleaned.error });
  run("UPDATE characters SET name = ? WHERE id = ?", [cleaned.name, req.params.id]);
  res.json({ character: get("SELECT * FROM characters WHERE id = ?", [req.params.id]) });
});

app.put("/characters/:id/tactics", requireAuth, (req, res) => {
  const character = get("SELECT * FROM characters WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!character) return res.status(404).json({ error: "Character not found" });
  if (character.level < 11) return res.status(403).json({ error: "Tactics unlocks at level 11 -- this character isn't there yet" });

  const { rules, fallback } = req.body || {};
  const user = get("SELECT tactics_unlocks_json FROM users WHERE id = ?", [req.userId]);
  const unlocks = parseUnlocks(user.tactics_unlocks_json);
  const err = validateRuleList(rules || [], fallback || { type: "slot1" }, unlocks);
  if (err) return res.status(400).json({ error: err });
  // A switch rule must name one of THIS account's other characters.
  for (const ref of [...(rules || []).map((r) => r.action), fallback]) {
    if (!ref || ref.type !== "switch") continue;
    const target = get("SELECT id FROM characters WHERE id = ? AND user_id = ?", [ref.targetCharacterId, req.userId]);
    if (!target || target.id === character.id) return res.status(400).json({ error: "Switch must target another one of your characters" });
  }

  const tactics = { rules: rules || [], fallback: fallback || { type: "slot1" } };
  run("UPDATE characters SET tactics_json = ? WHERE id = ?", [JSON.stringify(tactics), req.params.id]);
  res.json({ tactics });
});

// ---- Battle (server-authoritative -- the client never supplies a result, only asks for one) ----
app.post("/battle/vs-ai", requireAuth, (req, res) => {
  settleAccount(req.userId);
  const pendingStreak = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  if (pendingStreak) return res.status(409).json({ error: "You have a pending streak decision -- resolve it before starting a new battle" });
  const requester = get("SELECT username FROM users WHERE id = ?", [req.userId]);
  const roster = all("SELECT * FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [req.userId]);
  if (!roster.length) return res.status(400).json({ error: "You have no active roster to battle with" });
  // Legacy one-off spar, not a real content type players choose from -- refused rather than
  // queued while on cooldown, same as manual battles (nobody's there to play out an unattended one).
  const cooldownUser = get("SELECT cooldown_ends_at FROM users WHERE id = ?", [req.userId]);
  if (!isReady(cooldownUser)) return res.status(409).json({ error: "Still on cooldown -- wait for the ring to finish", cooldownEndsAt: cooldownUser.cooldown_ends_at });
  startCooldown(req.userId, Date.now());

  const teamL = roster.map((c) => toPlayerFighterSetup(c));
  // MVP opponent: a fixed, legal team matching the player's own roster size. Real ladder/Gym
  // opponent generation is a separate, already-designed piece (procedural N-core rosters) not
  // wired in here yet -- this endpoint's job is to prove the server-authoritative battle path
  // works end to end, not to finalize opponent content.
  const oppPool = [
    { cls: "Magic", aff: "Fire", boots: "Power", slot3: null, slot4: null, special: null },
    { cls: "Melee", aff: "Smash", boots: "Fast", slot3: null, slot4: null, special: null },
    { cls: "Ranged", aff: "Bow", boots: "Power", slot3: null, slot4: null, special: null },
    { cls: "Wark", aff: "Wark", boots: "Tank", slot3: null, slot4: null, special: null },
    { cls: "Magic", aff: "Water", boots: "Power", slot3: null, slot4: null, special: null },
  ];
  const teamR = oppPool.slice(0, teamL.length);

  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(req.userId, "ai_preset", "mvp_fixed_opponent", requester.username, "Fixed Opponent", result);
  if (result.winner === "L") run("UPDATE users SET coin = coin + 10 WHERE id = ?", [req.userId]);

  const user = get("SELECT coin FROM users WHERE id = ?", [req.userId]);
  res.json({ battleId, winner: result.winner, turns: result.turns, log: result.log, record, coin: user.coin });
});

// ---- Tier 1 (levels 1-9): the hand-authored early-game track, not procedural generation ----
// See EARLY_GAME_TRACK_DESIGN_v2.md and game/earlyGameTrack.js -- a brand-new player's first tier
// is a fixed, per-starter curriculum (same opponent every attempt at a given level, two free
// teammates granted along the way) instead of generateCampaignTeam's random opponent. Tier 2+
// still uses the original procedural campaign untouched.

// Locks in the early-track "starter" the first time it's needed: whichever character currently
// sits in slot 0. This has to be captured once and persisted, not re-derived from slot 0 on every
// call -- the player is free to swap their active character between attempts (e.g. to field a
// granted teammate for a specific fight), and the level->opponent schedule must stay keyed to the
// original starter regardless of who's actually active later.
function ensureEarlyTrackStarter(userId) {
  const user = get("SELECT early_track_starter_aff FROM users WHERE id = ?", [userId]);
  if (user.early_track_starter_aff) return user.early_track_starter_aff;
  const active = get("SELECT aff FROM characters WHERE user_id = ? AND slot_position = 0", [userId]);
  run("UPDATE users SET early_track_starter_aff = ? WHERE id = ?", [active.aff, userId]);
  return active.aff;
}

// Grants every teammate the schedule says should already exist by `level` (usually zero or one
// per call, but catches up if levels were somehow skipped). Idempotent via the persisted counter
// (not "does a character with this affinity already exist" -- a player could independently create
// one with the same affinity through the normal Create Character flow, which must not be mistaken
// for having already received the free grant). Granted unslotted, same as any new character --
// the player activates it via the existing /characters/:id/activate flow when they want to field it.
// Returns the affinities newly granted this call (usually zero or one, empty most of the time).
function grantDueEarlyTrackTeammates(userId, starterAff, level) {
  const due = EARLY_TRACK[starterAff].slice(0, level).filter((e) => e.teammateGrant);
  const user = get("SELECT early_track_teammates_granted FROM users WHERE id = ?", [userId]);
  const already = user.early_track_teammates_granted || 0;
  const newlyGranted = [];
  for (let i = already; i < due.length; i++) {
    const aff = due[i].teammateGrant;
    run("INSERT INTO characters (user_id, cls, aff, boots) VALUES (?, ?, ?, ?)", [userId, classOfAffinity(aff), aff, "Power"]);
    newlyGranted.push(aff);
  }
  if (due.length > already) run("UPDATE users SET early_track_teammates_granted = ? WHERE id = ?", [due.length, userId]);
  return newlyGranted;
}

// Builds the Tier 1 fight for `level`: the player's active (slot 0) character against that
// level's scripted opponent, both restricted to basics-only with no boots at all -- boots don't
// exist yet at this stage of the campaign (see the design doc's environmental rule). Also grants
// any teammate now due. Returns null if the player has no active character (caller already
// checked roster size, so this shouldn't happen, but it's the honest signal if it somehow does).
function buildEarlyTrackAttempt(userId, level) {
  const starterAff = ensureEarlyTrackStarter(userId);
  const teammatesGranted = grantDueEarlyTrackTeammates(userId, starterAff, level);
  const active = get("SELECT * FROM characters WHERE user_id = ? AND slot_position = 0", [userId]);
  if (!active) return null;
  const entry = earlyTrackEntryFor(starterAff, level);
  const teamL = [toPlayerFighterSetup(active, { basicsOnly: true })];
  const teamR = [{ cls: classOfAffinity(entry.opponent), aff: entry.opponent, boots: null, slot3: null, slot4: null, special: null, basicsOnly: true, level }];
  return { teamL, teamR, opponentAff: entry.opponent, teammatesGranted };
}

// Builds the Tier 1 Level 10 boss fight: the player's active (slot 0) character against that
// starter's cross-class chart counter (see TIER1_BOSS in earlyGameTrack.js), same basics-only,
// no-boots rules as levels 1-9 -- any already-unlocked character (starter or teammate) can be
// fielded, same as any other level. By level 10 every teammate the track grants has already been
// granted (they're all scheduled at or before level 9), so there's nothing left to grant here.
function buildTier1BossAttempt(userId) {
  const starterAff = ensureEarlyTrackStarter(userId);
  const active = get("SELECT * FROM characters WHERE user_id = ? AND slot_position = 0", [userId]);
  if (!active) return null;
  const bossAff = earlyTrackBossOpponentFor(starterAff);
  const teamL = [toPlayerFighterSetup(active, { basicsOnly: true })];
  const teamR = [{ cls: classOfAffinity(bossAff), aff: bossAff, boots: null, slot3: null, slot4: null, special: null, basicsOnly: true, level: 10 }];
  return { teamL, teamR, opponentAff: bossAff };
}

// ---- Main campaign progression: tier = team size (1v1 through 5v5), 10 levels per tier ----
// Levels 1-9 are procedurally generated fresh each attempt for Tier 2+ (no seed persistence -- a
// loss just means "try again," not "face the exact same roster again"); Tier 1 uses the fixed
// early-game track above instead. Level 10 is the hand-authored tier boss -- for Tier 1 that's
// the fixed cross-class-counter fight above; for Tier 2+ there's no "starter" concept to hang a
// boss identity off of, so it stays an explicit, honest "not built yet" response rather than
// quietly running a procedural fight and pretending it's the boss.
// Legality check shared between a live /campaign/attempt click and settleAccount auto-firing a
// queued one -- returns an {status, error} pair when illegal, or null when clear to fight.
function campaignAttemptIllegality(userId, user) {
  const roster = all("SELECT * FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [userId]);
  if (roster.length < teamSizeForTier(user.tier)) return { status: 400, error: `Your active roster (${roster.length}) is smaller than your current tier (${user.tier}) requires` };
  return null;
}

// Runs the actual campaign fight and its rewards/progression -- shared by the live endpoint below
// and settleAccount firing a queued attempt while the player was away. Always starts a fresh
// cooldown at `atMs` (see startCooldown), win or lose -- every fight costs the same wait, there's
// no resource to spend faster or slower than that.
function runCampaignBattle(userId, user, atMs) {
  const roster = all("SELECT * FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [userId]);
  let teamL, teamR, opponentAff = null, teammatesGranted = [];
  if (user.tier === 1 && user.level === 10) {
    ({ teamL, teamR, opponentAff } = buildTier1BossAttempt(userId));
  } else if (user.tier === 1) {
    ({ teamL, teamR, opponentAff, teammatesGranted } = buildEarlyTrackAttempt(userId, user.level));
  } else {
    teamL = roster.slice(0, teamSizeForTier(user.tier)).map((c) => toPlayerFighterSetup(c));
    teamR = generateCampaignTeam(teamSizeForTier(user.tier)).map((t) => ({ ...t, level: campaignEnemyLevel(user.tier, user.level) })); // enemy level: see campaignEnemyLevel
  }
  if (user.tier >= 2 && user.level === 10) teamR = bossTeamFor(user.tier); // the tier boss (game/bosses.js) replaces the procedural team
  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(userId, "campaign", `tier${user.tier}_level${user.level}`, user.username, `Campaign T${user.tier} L${user.level}`, result);

  let newTier = user.tier, newLevel = user.level, coinAwarded = 0;
  if (result.winner === "L") {
    coinAwarded = user.tier * 10; // placeholder reward curve, easy to retune later
    // 9 -> the level-10 boss becomes attackable; a boss win -> the next tier (see game/tiers.js).
    ({ tier: newTier, level: newLevel } = advanceCampaign(user.tier, user.level));
    // campaign_levels_beaten is a lifetime counter (every campaign win, early-track or
    // procedural, boss included) -- it's what caps how high a character's own level can be
    // raised to, see /characters/:id/levelup below.
    run("UPDATE users SET coin = coin + ?, tier = ?, level = ?, campaign_levels_beaten = campaign_levels_beaten + 1 WHERE id = ?", [coinAwarded, newTier, newLevel, userId]);
  }
  startCooldown(userId, atMs);
  return { battleId, winner: result.winner, turns: result.turns, log: result.log, record, coinAwarded, tier: newTier, level: newLevel, opponentAff, teammatesGranted };
}

app.post("/campaign/attempt", requireAuth, (req, res) => {
  settleAccount(req.userId);
  const pendingStreak = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  // Picking a different action while a Bank/Push decision is pending just banks it (free, keeps every
  // token already earned) instead of refusing -- in the idle-repeat model the player shouldn't have to
  // hunt down the streak panel to change what they're doing.
  if (pendingStreak) applyStreakDecision(req.userId, get("SELECT * FROM users WHERE id = ?", [req.userId]), pendingStreak, "bank", Date.now());

  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  const illegal = campaignAttemptIllegality(req.userId, user);
  if (illegal) return res.status(illegal.status).json({ error: illegal.error });

  // Every battle-starting action shares the same cooldown, campaign included (see
  // ladder-streak-system-spec.md) -- without this, switching to campaign was a free way to dodge
  // the pacing this system exists to enforce. If the ring's still running, this queues the attempt
  // instead of refusing it outright -- it'll fire on its own the moment the ring finishes.
  const gate = readyOrQueue(req.userId, user, "campaign", null);
  if (!gate.ready) return res.json({ queued: true, kind: "campaign", cooldownEndsAt: gate.cooldownEndsAt });

  res.json(runCampaignBattle(req.userId, user, Date.now()));
});

// ---- Farming ladders: class-locked opponent, player's own roster (any composition) attacks it.
// The old single-fight "/ladder/:cls/attempt" endpoint (flat `tier` tokens per win, no tick cost)
// has been fully superseded by the streak/tick system below and removed outright -- it was dead
// code the moment the frontend switched over (nothing else called it), and leaving an ungated
// battle-starting endpoint sitting around would just be a loophole around the tick economy the
// whole point of this section is to enforce. See ladder-streak-system-spec.md. ----
const LADDER_TOKEN_COLUMN = { Magic: "magic_tokens", Melee: "melee_tokens", Ranged: "ranged_tokens" };

// ---- Battle pacing: a single cooldown ring, no stockpiled resource (see
// ladder-streak-system-spec.md and schema.sql's comment on users.cooldown_ends_at). Every battle-
// starting action starts a fixed TICK_INTERVAL_MS wait before another can happen -- exactly once,
// never faster, no matter how long the account sat idle first. While the ring is running, a
// player can set ONE queued action to auto-fire the instant it ends; if nothing's queued, the
// ring just clears and the next live click starts a fresh one. ----

// Ready to act right now? False means a ring is currently running.
function isReady(user) {
  return !user.cooldown_ends_at || Date.parse(user.cooldown_ends_at) <= Date.now();
}
// Every battle-starting action calls this, win or lose, live or auto-fired -- it's what makes the
// wait uniform and unconditional. Also clears any queued action: whatever was queued just fired
// (one-shot, not a repeating policy) or is being superseded by a live action bypassing it.
//
// A REPEAT action (queued_action_json carrying `repeat: true` -- set whenever the player picks
// Campaign or a ladder, the idle-game "keep doing this until I say stop" model) survives this:
// it stays queued so the very next ring end fires it again, until /repeat/stop clears it (or it
// becomes illegal to fire, see fireQueuedFreshAction).
function startCooldown(userId, atMs) {
  const row = get("SELECT queued_action_json FROM users WHERE id = ?", [userId]);
  const queued = row && row.queued_action_json ? JSON.parse(row.queued_action_json) : null;
  run("UPDATE users SET cooldown_ends_at = ?, queued_action_json = ? WHERE id = ?", [new Date(atMs + TICK_INTERVAL_MS).toISOString(), queued && queued.repeat ? row.queued_action_json : null, userId]);
}
// Thrown by live-only actions (manual battles, the legacy vs-ai spar) that can't be queued --
// nobody's there to play out an unattended manual battle, so the ring just refuses instead of
// offering to queue one.
class CooldownActiveError extends Error {
  constructor(cooldownEndsAt) {
    super("Still on cooldown -- wait for the ring to finish");
    this.status = 409;
    this.cooldownEndsAt = cooldownEndsAt;
  }
}
// Used by fresh-attempt endpoints (campaign, ladder streak start) that CAN be queued: if the
// account is ready, the caller should just fight now; otherwise this records the request as the
// one queued action and the caller should tell the player it's queued, not fight anything yet.
function readyOrQueue(userId, user, kind, cls) {
  // Either way this click becomes the account's repeat action (replacing any previous one) --
  // if the ring is idle the caller fights right now and startCooldown keeps it queued after.
  run("UPDATE users SET queued_action_json = ?, repeat_notice = NULL WHERE id = ?", [JSON.stringify({ kind, cls: cls || null, repeat: true }), userId]);
  if (isReady(user)) return { ready: true };
  return { ready: false, cooldownEndsAt: user.cooldown_ends_at };
}
// The one thing shown near the header ring (see index.html) regardless of WHICH kind of cooldown
// is running -- a pending streak decision's own deadline takes priority over a plain queued fresh
// action, since only one can be true at a time (starting a fresh action is refused while a streak
// decision is pending, see the endpoints below).
function describeCooldown(userId, user) {
  const streakRow = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [userId]);
  const queuedRow = user.queued_action_json ? JSON.parse(user.queued_action_json) : null;
  const repeat = queuedRow && queuedRow.repeat ? queuedRow : null;
  const notice = user.repeat_notice ? JSON.parse(user.repeat_notice) : null;
  if (streakRow) return { endsAt: streakRow.decision_deadline, queued: streakRow.pending_intent === "push" ? { kind: "push" } : null, repeat, notice };
  return { endsAt: user.cooldown_ends_at, queued: repeat ? null : queuedRow, repeat, notice };
}

function ladderRosterTeam(userId, tier) {
  const roster = all("SELECT * FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [userId]);
  if (roster.length < teamSizeForTier(tier)) return null;
  // Tier 1 ladders are basics-only for BOTH sides -- see generateLadderTeam/generateStreakOpponent
  // in rosterGenerator.js for the opponent half of this same rule.
  const basicsOnly = tier === 1;
  return roster.slice(0, teamSizeForTier(tier)).map((c) => toPlayerFighterSetup(c, { basicsOnly }));
}

function describeStreak(row, user) {
  if (!row) return null;
  return {
    ladderClass: row.ladder_class,
    tier: row.tier,
    depth: row.depth,
    decisionDeadline: row.decision_deadline,
    pendingIntent: row.pending_intent || null,
    policyPreview: user ? decidePolicyAction(user, row.depth) : null,
  };
}

// Resolves one pending decision at wall-clock instant `atMs` -- Bank (free, just ends the streak;
// deliberately does NOT start a fresh cooldown -- the wait was already imposed by the win that
// created this decision, banking early doesn't buy back any of it) or Push (fights depth+1 with
// the carried-over team, and -- like every fight -- starts a fresh cooldown regardless of outcome).
// `atMs` is deliberately NOT always "now": a live call passes Date.now(), but settleAccount's
// offline catch-up passes the decision's own (possibly long-past) deadline, so a long chain of
// auto-resolved pushes advances in fixed TICK_INTERVAL_MS virtual steps instead of every step
// collapsing onto the same instant.
function applyStreakDecision(userId, user, streakRow, action, atMs) {
  if (action === "bank") {
    run("DELETE FROM ladder_streaks WHERE user_id = ?", [userId]);
    return { action: "bank" };
  }

  const carriedTeamL = JSON.parse(streakRow.team_state_json);
  const depth = streakRow.depth + 1;
  const teamR = instantiateSide(withLadderLevel(generateStreakOpponent(streakRow.ladder_class, teamSizeForTier(streakRow.tier), depth), streakRow.tier));
  const result = runBattleFromTeams(carriedTeamL, streakRow.active_l, teamR, 0);
  saveBattle(userId, `ladder_${streakRow.ladder_class.toLowerCase()}_streak`, `tier${streakRow.tier}_depth${depth}`, user.username, `${streakRow.ladder_class} Ladder Streak T${streakRow.tier} D${depth}`, result);
  run("DELETE FROM ladder_streaks WHERE user_id = ?", [userId]);
  startCooldown(userId, atMs);

  if (result.winner !== "L") return { action: "push", won: false };
  const tokensAwarded = streakReward(streakRow.tier, depth);
  // A ladder drops the token of the class it counters, not its own (see LADDER_DROPS).
  const dropColumn = LADDER_TOKEN_COLUMN[LADDER_DROPS[streakRow.ladder_class]];
  run(`UPDATE users SET ${dropColumn} = ${dropColumn} + ? WHERE id = ?`, [tokensAwarded, userId]);
  run(
    "INSERT INTO ladder_streaks (user_id, ladder_class, tier, depth, team_state_json, active_l, decision_deadline) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [userId, streakRow.ladder_class, streakRow.tier, depth, JSON.stringify(result.finalTeamL), result.finalActiveL, new Date(atMs + TICK_INTERVAL_MS).toISOString()]
  );
  return { action: "push", won: true, depth, tokensAwarded };
}

// Fires the one queued fresh action (campaign or ladder streak start) the instant the cooldown
// that was covering it ends -- called only from settleAccount. Re-validates legality at fire time
// (roster could have shrunk since it was queued); an action that's gone illegal is just dropped,
// not retried, since there's nothing sensible to fall back to.
function fireQueuedFreshAction(userId, user, queued, atMs) {
  if (queued.kind === "campaign" && !campaignAttemptIllegality(userId, user)) {
    runCampaignBattle(userId, user, atMs);
    return;
  }
  if (queued.kind === "ladder") {
    const teamL = ladderRosterTeam(userId, user.tier);
    if (teamL && LADDER_TOKEN_COLUMN[queued.cls]) {
      runFreshLadderStreak(userId, user, queued.cls, teamL, atMs);
      return;
    }
  }
  if (queued.kind === "coin") {
    const illegal = coinRunIllegality(userId, user, queued.cls);
    if (!illegal) {
      const teamL = ladderRosterTeam(userId, user.tier);
      runCoinLadder(userId, user, queued.cls, teamL, atMs);
      return;
    }
    // Can't fire (out of tokens, roster shrank...): the repeat stops itself and leaves a notice.
    const notice = { reason: illegal.reason, role: queued.cls, token: illegal.token || null, need: illegal.need || null, have: illegal.have ?? null };
    run("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL, repeat_notice = ? WHERE id = ?", [JSON.stringify(notice), userId]);
    return;
  }
  run("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL WHERE id = ?", [userId]);
}

// Lazily catches up an account's pacing state -- called at the top of every battle-starting
// endpoint (and /me) so nothing ever depends on a background timer existing. Bounded to
// MAX_CATCHUP_STEPS (~26h of elapsed time, per the spec's explicit "do not build catch-up beyond
// 26h" instruction) so a long-abandoned account can't spin this forever.
//
// Checks the streak's own decision first (if one's pending, IT is the authoritative clock, not
// users.cooldown_ends_at -- see describeCooldown), then falls back to the plain cooldown/queue.
// Chains through as many auto-fired legs/attempts as elapsed time and the active policy/queue
// allow, which is what makes "priced against offline hours saved" (Policies) and a queued fresh
// action actually mean something while the player's away, not just while they're watching.
function settleAccount(userId) {
  for (let step = 0; step < MAX_CATCHUP_STEPS; step++) {
    const user = get("SELECT * FROM users WHERE id = ?", [userId]);
    const streakRow = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [userId]);
    const nowMs = Date.now();

    if (streakRow) {
      const deadlineMs = Date.parse(streakRow.decision_deadline);
      if (deadlineMs > nowMs) return; // ring still running
      const action = streakRow.pending_intent === "push" ? "push" : decidePolicyAction(user, streakRow.depth);
      applyStreakDecision(userId, user, streakRow, action, deadlineMs);
      continue;
    }

    if (!user.cooldown_ends_at) return; // idle, nothing running
    const cooldownEndsMs = Date.parse(user.cooldown_ends_at);
    if (cooldownEndsMs > nowMs) return; // ring still running

    if (user.queued_action_json) {
      fireQueuedFreshAction(userId, user, JSON.parse(user.queued_action_json), cooldownEndsMs);
    } else {
      run("UPDATE users SET cooldown_ends_at = NULL WHERE id = ?", [userId]); // ring just clears
      return;
    }
  }
}

// ---- Coin ladders (see game/coinLadders.js and coin-economy-spec.md): a run spends tokens on ENTRY
// (win or lose), pays coin only on a WIN, and costs a tick like every other fight. ----
// Why a coin run can't start right now, or null if it can. Checked when the player clicks AND again
// when a queued/repeating run is about to fire (tokens may have run out in between).
function coinRunIllegality(userId, user, role) {
  const def = COIN_LADDERS[role];
  if (!def) return { status: 400, reason: "invalid", error: "Coin ladder must be Stall, Breaker, or Speedster" };
  if (user.tier < COIN_LADDER_MIN_TIER) return { status: 403, reason: "tier", error: `Coin ladders unlock at Tier ${COIN_LADDER_MIN_TIER}` };
  const rosterCount = get("SELECT COUNT(*) AS n FROM characters WHERE user_id = ? AND slot_position IS NOT NULL", [userId]).n;
  if (rosterCount < teamSizeForTier(user.tier)) return { status: 400, reason: "roster", error: `Your active roster is smaller than your current tier (${user.tier}) requires` };
  const need = tokenCost(user.tier);
  const have = user[LADDER_TOKEN_COLUMN[def.token]];
  if (have < need) return { status: 402, reason: "tokens", role, token: def.token, need, have, error: `A ${role} coin run costs ${need} ${def.token} tokens -- you have ${have}` };
  return null;
}
function spendCoinRunTokens(userId, user, role) {
  const col = LADDER_TOKEN_COLUMN[COIN_LADDERS[role].token];
  run(`UPDATE users SET ${col} = ${col} - ? WHERE id = ?`, [tokenCost(user.tier), userId]);
}
function runCoinLadder(userId, user, role, teamL, atMs) {
  spendCoinRunTokens(userId, user, role); // consumed on entry -- a loss still costs them
  const teamR = withLadderLevel(generateCoinLadderTeam(role, teamSizeForTier(user.tier)), user.tier);
  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(userId, `coin_${role.toLowerCase()}`, `tier${user.tier}`, user.username, `${role} Coin Ladder T${user.tier}`, result);
  let coinAwarded = 0;
  if (result.winner === "L") {
    coinAwarded = coinPayout(role, user.tier); // coin is paid only on a win
    run("UPDATE users SET coin = coin + ? WHERE id = ?", [coinAwarded, userId]);
  }
  startCooldown(userId, atMs);
  return { battleId, winner: result.winner, turns: result.turns, log: result.log, record, coinAwarded, tokensSpent: tokenCost(user.tier), spentTokenType: COIN_LADDERS[role].token };
}

// True once any fighter this account owns has reached BANK_PUSH_UNLOCK_LEVEL (game/ladderStreaks.js).
function bankPushUnlocked(userId) {
  const row = get("SELECT MAX(level) AS maxLevel FROM characters WHERE user_id = ?", [userId]);
  return !!row && row.maxLevel >= BANK_PUSH_UNLOCK_LEVEL;
}

function runFreshLadderStreak(userId, user, cls, teamL, atMs) {
  const teamR = withLadderLevel(generateStreakOpponent(cls, teamSizeForTier(user.tier), 1), user.tier);
  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(userId, `ladder_${cls.toLowerCase()}_streak`, `tier${user.tier}_depth1`, user.username, `${cls} Ladder Streak T${user.tier} D1`, result);

  let tokensAwarded = 0, streak = null;
  if (result.winner === "L") {
    tokensAwarded = streakReward(user.tier, 1);
    const dropColumn = LADDER_TOKEN_COLUMN[LADDER_DROPS[cls]];
    run(`UPDATE users SET ${dropColumn} = ${dropColumn} + ? WHERE id = ?`, [tokensAwarded, userId]);
    // Locked until level 51: the win just pays out and ends -- no Bank/Push decision opens.
    if (bankPushUnlocked(userId)) {
      run(
        "INSERT INTO ladder_streaks (user_id, ladder_class, tier, depth, team_state_json, active_l, decision_deadline) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [userId, cls, user.tier, 1, JSON.stringify(result.finalTeamL), result.finalActiveL, new Date(atMs + TICK_INTERVAL_MS).toISOString()]
      );
      streak = describeStreak(get("SELECT * FROM ladder_streaks WHERE user_id = ?", [userId]), get("SELECT * FROM users WHERE id = ?", [userId]));
    }
  }
  startCooldown(userId, atMs); // every fight starts the wait, win or lose -- no faster or slower
  return { battleId, winner: result.winner, turns: result.turns, log: result.log, record, tokensAwarded, tokenType: tokensAwarded ? LADDER_DROPS[cls] : null, streak };
}

app.post("/ladder/streak/start", requireAuth, (req, res) => {
  settleAccount(req.userId);
  const { cls } = req.body || {};
  if (!LADDER_TOKEN_COLUMN[cls]) return res.status(400).json({ error: "Ladder class must be Magic, Melee, or Ranged" });

  const existing = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  // Picking a different action while a Bank/Push decision is pending just banks it (free, keeps every
  // token already earned) instead of refusing -- in the idle-repeat model the player shouldn't have to
  // hunt down the streak panel to change what they're doing.
  if (existing) applyStreakDecision(req.userId, get("SELECT * FROM users WHERE id = ?", [req.userId]), existing, "bank", Date.now());

  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  const teamL = ladderRosterTeam(req.userId, user.tier);
  if (!teamL) return res.status(400).json({ error: `Your active roster is smaller than your current tier (${user.tier}) requires` });

  const gate = readyOrQueue(req.userId, user, "ladder", cls);
  if (!gate.ready) return res.json({ queued: true, kind: "ladder", cls, cooldownEndsAt: gate.cooldownEndsAt });

  res.json(runFreshLadderStreak(req.userId, user, cls, teamL, Date.now()));
});

// Stops the idle-game repeat (see startCooldown) -- whatever's already running finishes, but
// nothing new starts on its own afterward.
app.post("/repeat/stop", requireAuth, (req, res) => {
  run("UPDATE users SET queued_action_json = NULL, repeat_notice = NULL WHERE id = ?", [req.userId]);
  res.json({ ok: true });
});

// Coin ladder: a fresh run (spends tokens on entry, pays coin on a win). Same queue/repeat rules as the
// other fresh actions -- clicking mid-ring queues it, and it repeats every ring until Stop.
app.post("/ladder/coin/start", requireAuth, (req, res) => {
  settleAccount(req.userId);
  const { role } = req.body || {};
  const existing = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  if (existing) applyStreakDecision(req.userId, get("SELECT * FROM users WHERE id = ?", [req.userId]), existing, "bank", Date.now());

  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  const illegal = coinRunIllegality(req.userId, user, role);
  if (illegal) return res.status(illegal.status).json({ error: illegal.error });

  const gate = readyOrQueue(req.userId, user, "coin", role);
  if (!gate.ready) return res.json({ queued: true, kind: "coin", cls: role, cooldownEndsAt: gate.cooldownEndsAt });
  res.json(runCoinLadder(req.userId, user, role, ladderRosterTeam(req.userId, user.tier), Date.now()));
});

app.get("/ladder/streak/status", requireAuth, (req, res) => {
  settleAccount(req.userId);
  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  const streakRow = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  res.json({ cooldown: describeCooldown(req.userId, user), streak: describeStreak(streakRow, user) });
});

app.post("/ladder/streak/decide", requireAuth, (req, res) => {
  settleAccount(req.userId);
  const { action } = req.body || {};
  if (action !== "bank" && action !== "push") return res.status(400).json({ error: "action must be 'bank' or 'push'" });

  const streakRow = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  if (!streakRow) return res.status(404).json({ error: "No streak decision pending" });
  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);

  if (action === "bank") {
    applyStreakDecision(req.userId, user, streakRow, "bank", Date.now());
    return res.json({ action: "bank", streak: null });
  }

  // Push always waits for the decision window to actually finish -- there's no resource to spend
  // early with, so clicking Push before the deadline just records the choice. settleAccount fires
  // it (running the fight, crediting rewards, everything) the instant the deadline arrives, live
  // or not -- see settleAccount's streak branch.
  run("UPDATE ladder_streaks SET pending_intent = 'push' WHERE user_id = ?", [req.userId]);
  res.json({ action: "push", queued: true, streak: describeStreak(get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]), user) });
});

// ---- Tactics unlock shop: the game's main coin sink (see tactics-system-spec.md and
// game/tactics.js). Account-wide -- every character shares the same purchased set of conditions/
// actions/rule-slots/fallback-config, but each still authors its own rule list using them (see
// the /characters/:id/tactics endpoints above). Conditions and actions are independently
// purchasable in any order (unlike ladder policies' strictly sequential tiers); only rule slots
// are sequential (slot N+1 requires already having slot N). ----
app.get("/tactics/catalog", requireAuth, (req, res) => {
  const user = get("SELECT tactics_unlocks_json, coin FROM users WHERE id = ?", [req.userId]);
  res.json({
    conditions: CONDITIONS, actions: ACTIONS, ruleSlotCosts: ADDITIONAL_RULE_SLOTS, fallbackUnlockCost: FALLBACK_UNLOCK_COST,
    statusKeys: STATUS_KEYS, affinities: AFFINITIES,
    unlocks: parseUnlocks(user.tactics_unlocks_json), coin: user.coin,
  });
});

app.post("/tactics/unlock", requireAuth, (req, res) => {
  const { type, id } = req.body || {};
  const user = get("SELECT tactics_unlocks_json, coin FROM users WHERE id = ?", [req.userId]);
  const unlocks = parseUnlocks(user.tactics_unlocks_json);

  let cost;
  if (type === "condition") {
    const def = CONDITIONS.find((c) => c.id === id);
    if (!def) return res.status(400).json({ error: `Unknown condition: ${id}` });
    if (unlocks.conditions.includes(id)) return res.status(400).json({ error: `Condition '${id}' is already unlocked` });
    cost = def.cost;
    unlocks.conditions = [...unlocks.conditions, id];
  } else if (type === "action") {
    const def = ACTIONS.find((a) => a.id === id);
    if (!def) return res.status(400).json({ error: `Unknown action: ${id}` });
    if (unlocks.actions.includes(id)) return res.status(400).json({ error: `Action '${id}' is already unlocked` });
    cost = def.cost;
    unlocks.actions = [...unlocks.actions, id];
  } else if (type === "ruleSlot") {
    const next = ADDITIONAL_RULE_SLOTS.find((s) => s.slot === unlocks.ruleSlots + 1);
    if (!next) return res.status(400).json({ error: "All rule slots are already unlocked" });
    cost = next.cost;
    unlocks.ruleSlots = next.slot;
  } else if (type === "fallback") {
    if (unlocks.fallbackConfigurable) return res.status(400).json({ error: "The configurable fallback is already unlocked" });
    cost = FALLBACK_UNLOCK_COST;
    unlocks.fallbackConfigurable = true;
  } else {
    return res.status(400).json({ error: "type must be 'condition', 'action', 'ruleSlot', or 'fallback'" });
  }

  if (user.coin < cost) return res.status(402).json({ error: `Unlocking this costs ${cost} coin`, coin: user.coin });
  run("UPDATE users SET coin = coin - ?, tactics_unlocks_json = ? WHERE id = ?", [cost, JSON.stringify(unlocks), req.userId]);
  res.json({ unlocks, coin: user.coin - cost });
});

// ---- Ladder streak policies: purchasable bank/push automation (see game/ladderStreaks.js).
// Sequential unlock tiers, same "spend coin for more decision complexity" framing as Tactics. ----
app.get("/ladder/policies", requireAuth, (req, res) => {
  const user = get("SELECT unlocked_policy_tier, ladder_policy, ladder_policy_depth FROM users WHERE id = ?", [req.userId]);
  res.json({ policies: POLICIES, unlockedTier: user.unlocked_policy_tier, active: { policy: user.ladder_policy, depth: user.ladder_policy_depth } });
});

app.post("/ladder/policies/unlock", requireAuth, (req, res) => {
  if (!bankPushUnlocked(req.userId)) return res.status(403).json({ error: `Ladder policies unlock when one of your fighters reaches level ${BANK_PUSH_UNLOCK_LEVEL}` });
  const user = get("SELECT unlocked_policy_tier, coin FROM users WHERE id = ?", [req.userId]);
  const next = POLICIES.find((p) => p.tier === user.unlocked_policy_tier + 1);
  if (!next) return res.status(400).json({ error: "All ladder policies are already unlocked" });
  if (user.coin < next.unlockCost) return res.status(402).json({ error: `Unlocking this policy costs ${next.unlockCost} coin`, coin: user.coin });
  run("UPDATE users SET coin = coin - ?, unlocked_policy_tier = ? WHERE id = ?", [next.unlockCost, next.tier, req.userId]);
  res.json({ unlockedTier: next.tier, unlockedPolicy: next.id, coin: user.coin - next.unlockCost });
});

app.post("/ladder/policies/active", requireAuth, (req, res) => {
  if (!bankPushUnlocked(req.userId)) return res.status(403).json({ error: `Ladder policies unlock when one of your fighters reaches level ${BANK_PUSH_UNLOCK_LEVEL}` });
  const { policy, depth } = req.body || {};
  const user = get("SELECT unlocked_policy_tier FROM users WHERE id = ?", [req.userId]);
  if (!isPolicyUnlocked(user.unlocked_policy_tier, policy)) return res.status(403).json({ error: `Policy '${policy}' isn't unlocked yet` });

  let policyDepth = null;
  if (policy === "push_to_fixed_depth") {
    if (!Number.isInteger(depth) || depth < 1) return res.status(400).json({ error: "depth must be a positive integer for push_to_fixed_depth" });
    policyDepth = depth;
  }
  run("UPDATE users SET ladder_policy = ?, ladder_policy_depth = ? WHERE id = ?", [policy, policyDepth, req.userId]);
  res.json({ policy, depth: policyDepth });
});

// ---- Manual battle: the same campaign/ladder attempts above, but resolved one player-chosen
// action at a time instead of the server picking every move for both sides. The turn-resolution
// engine itself (resolveTeamTurn, canAfford, etc.) is unchanged -- battle-prototype.jsx already
// proved this exact interactive flow works, both sides human-clickable, it just never had a real
// backend session or a real player's roster behind it. Session state lives in memory
// (game/manualBattle.js), keyed by user id; only the FINISHED result gets persisted here, via the
// same saveBattle/reward logic the auto-resolve endpoints above already use, so a manual win
// looks identical in battle history/replay/leaderboard to an auto-resolved one. ----
app.post("/battle/manual/start", requireAuth, (req, res) => {
  const { mode, cls } = req.body || {};
  if (mode !== "campaign" && mode !== "ladder" && mode !== "coin") return res.status(400).json({ error: "mode must be 'campaign', 'ladder', or 'coin'" });
  if (mode === "coin" && !COIN_LADDERS[cls]) return res.status(400).json({ error: "Coin ladder must be Stall, Breaker, or Speedster" });
  if (mode === "ladder" && !LADDER_TOKEN_COLUMN[cls]) return res.status(400).json({ error: "Ladder class must be Magic, Melee, or Ranged" });

  settleAccount(req.userId);
  const pendingStreak = get("SELECT * FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  // Picking a different action while a Bank/Push decision is pending just banks it (free, keeps every
  // token already earned) instead of refusing -- in the idle-repeat model the player shouldn't have to
  // hunt down the streak panel to change what they're doing.
  if (pendingStreak) applyStreakDecision(req.userId, get("SELECT * FROM users WHERE id = ?", [req.userId]), pendingStreak, "bank", Date.now());

  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  const roster = all("SELECT * FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [req.userId]);
  if (roster.length < teamSizeForTier(user.tier)) return res.status(400).json({ error: `Your active roster (${roster.length}) is smaller than your current tier (${user.tier}) requires` });

  if (mode === "coin") {
    const illegal = coinRunIllegality(req.userId, user, cls);
    if (illegal) return res.status(illegal.status).json({ error: illegal.error });
  }

  // Manual (turn-by-turn) battles share the same cooldown ring as auto-resolve ones -- picking
  // manual mode isn't a way to dodge the wait that starting the SAME fight auto-resolved would
  // have cost. Unlike campaign/ladder-streak starts, this refuses outright rather than queuing --
  // nobody's there to play out an unattended manual battle if it fired while the player's away.
  if (!isReady(user)) return res.status(409).json({ error: "Still on cooldown -- manual battles can't be queued, wait for the ring to finish", cooldownEndsAt: user.cooldown_ends_at });
  startCooldown(req.userId, Date.now());
  // Starting a hands-on battle ends any idle-game repeat -- it shouldn't fire underneath one.
  run("UPDATE users SET queued_action_json = NULL, repeat_notice = NULL WHERE id = ?", [req.userId]);
  if (mode === "coin") spendCoinRunTokens(req.userId, user, cls); // consumed on entry, even if the fight is forfeited or lost

  let teamL, teamR, opponentAff = null, teammatesGranted = [];
  if (mode === "campaign" && user.tier === 1 && user.level === 10) {
    ({ teamL, teamR, opponentAff } = buildTier1BossAttempt(req.userId));
  } else if (mode === "campaign" && user.tier === 1) {
    ({ teamL, teamR, opponentAff, teammatesGranted } = buildEarlyTrackAttempt(req.userId, user.level));
  } else {
    // Ladder at tier 1 is basics-only for both sides (campaign at tier 1 never reaches here --
    // it's already routed to buildTier1BossAttempt/buildEarlyTrackAttempt above).
    const basicsOnly = mode === "ladder" && user.tier === 1;
    teamL = roster.slice(0, teamSizeForTier(user.tier)).map((c) => toPlayerFighterSetup(c, { basicsOnly }));
    teamR = mode === "coin" ? withLadderLevel(generateCoinLadderTeam(cls, teamSizeForTier(user.tier)), user.tier) : mode === "ladder" ? withLadderLevel(generateLadderTeam(cls, teamSizeForTier(user.tier)), user.tier) : generateCampaignTeam(teamSizeForTier(user.tier)).map((t) => ({ ...t, level: campaignEnemyLevel(user.tier, user.level) }));
    if (mode === "campaign" && user.level === 10) teamR = bossTeamFor(user.tier); // the tier boss (game/bosses.js)
  }
  const meta = {
    mode, ladderClass: cls || null,
    leftName: user.username,
    rightName: mode === "coin" ? `${cls} Coin Ladder T${user.tier}` : mode === "ladder" ? `${cls} Ladder T${user.tier}` : `Campaign T${user.tier} L${user.level}`,
    opponentKind: mode === "coin" ? `coin_${cls.toLowerCase()}` : mode === "ladder" ? `ladder_${cls.toLowerCase()}` : "campaign",
    opponentRef: mode === "coin" || mode === "ladder" ? `tier${user.tier}` : `tier${user.tier}_level${user.level}`,
    opponentAff, teammatesGranted,
  };
  const state = manualBattle.startSession(req.userId, teamL, teamR, meta);
  res.status(201).json({ state });
});

app.get("/battle/manual/state", requireAuth, (req, res) => {
  const state = manualBattle.getSession(req.userId);
  if (!state) return res.status(404).json({ error: "No manual battle in progress" });
  res.json({ state });
});

app.post("/battle/manual/action", requireAuth, (req, res) => {
  const { actionId } = req.body || {};
  try {
    const outcome = manualBattle.submitAction(req.userId, actionId);
    if (!outcome.finished) return res.json({ finished: false, state: outcome.state });

    const { session, winner } = outcome;
    const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
    const result = { winner, initial: session.initial, turnRecords: session.turnRecords };
    const { battleId, record } = saveBattle(req.userId, session.meta.opponentKind, session.meta.opponentRef, session.meta.leftName, session.meta.rightName, result);

    let coinAwarded = 0, tokensAwarded = 0, newTier = user.tier, newLevel = user.level;
    if (session.meta.mode === "campaign") {
      if (winner === "L") {
        coinAwarded = user.tier * 10;
        ({ tier: newTier, level: newLevel } = advanceCampaign(user.tier, user.level));
        // campaign_levels_beaten is a lifetime counter (every campaign win, early-track or
    // procedural, boss included) -- it's what caps how high a character's own level can be
    // raised to, see /characters/:id/levelup below.
    run("UPDATE users SET coin = coin + ?, tier = ?, level = ?, campaign_levels_beaten = campaign_levels_beaten + 1 WHERE id = ?", [coinAwarded, newTier, newLevel, req.userId]);
      }
    } else if (session.meta.mode === "coin") {
      if (winner === "L") { // coin only on a win (the tokens were already spent when the battle started)
        coinAwarded = coinPayout(session.meta.ladderClass, user.tier);
        run("UPDATE users SET coin = coin + ? WHERE id = ?", [coinAwarded, req.userId]);
      }
    } else if (winner === "L") {
      tokensAwarded = user.tier;
      const dropColumn = LADDER_TOKEN_COLUMN[LADDER_DROPS[session.meta.ladderClass]];
      run(`UPDATE users SET ${dropColumn} = ${dropColumn} + ? WHERE id = ?`, [tokensAwarded, req.userId]);
    }

    const updated = get("SELECT coin, magic_tokens, melee_tokens, ranged_tokens, tier, level FROM users WHERE id = ?", [req.userId]);
    const isCoinRun = session.meta.mode === "coin";
    res.json({ finished: true, battleId, winner, record, coinAwarded, tokensAwarded, tokensSpent: isCoinRun ? tokenCost(user.tier) : 0, spentTokenType: isCoinRun ? COIN_LADDERS[session.meta.ladderClass].token : null, tokenType: tokensAwarded ? LADDER_DROPS[session.meta.ladderClass] : null, user: updated, opponentAff: session.meta.opponentAff || null, teammatesGranted: session.meta.teammatesGranted || [] });
  } catch (e) {
    if (e instanceof manualBattle.ManualBattleError) return res.status(e.status).json({ error: e.message });
    throw e;
  }
});

app.post("/battle/manual/forfeit", requireAuth, (req, res) => {
  manualBattle.forfeitSession(req.userId);
  res.json({ ok: true });
});

// ---- Battle history: full history is already stored per battle (see schema.sql), this just
// exposes it -- list is lightweight (no turn data) so it's cheap to render, detail returns the
// full replayable record for battle-replay-viewer.html. ----
app.get("/battles", requireAuth, (req, res) => {
  const rows = all(
    "SELECT id, opponent_kind, opponent_ref, winner, created_at, turn_log_json FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 50",
    [req.userId]
  );
  // turn_log_json itself is deliberately NOT sent to the client here (that's what /battles/:id
  // is for) -- summarizeTeams reduces it to just the two team compositions, keeping this list
  // endpoint cheap the way its own comment above promises.
  const battles = rows.map(({ turn_log_json, ...b }) => ({ ...b, ...summarizeTeams(JSON.parse(turn_log_json)) }));
  res.json({ battles });
});

app.get("/battles/:id", requireAuth, (req, res) => {
  const battle = get("SELECT * FROM battles WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!battle) return res.status(404).json({ error: "Battle not found" });
  res.json({ battle: { ...battle, record: JSON.parse(battle.turn_log_json) } });
});

// ---- Chat: one global room, polled rather than pushed (no websocket infra here yet). ----
const CHAT_BODY_MAX_LENGTH = 500;
app.get("/chat/messages", requireAuth, (req, res) => {
  const sinceId = parseInt(req.query.sinceId, 10) || 0;
  const messages = sinceId
    ? all("SELECT id, user_id, username, body, created_at FROM chat_messages WHERE id > ? ORDER BY id ASC LIMIT 200", [sinceId])
    : all("SELECT id, user_id, username, body, created_at FROM chat_messages ORDER BY id DESC LIMIT 50").reverse();
  res.json({ messages });
});

app.post("/chat/messages", requireAuth, (req, res) => {
  const body = (req.body && req.body.body || "").trim();
  if (!body) return res.status(400).json({ error: "Message can't be empty" });
  if (body.length > CHAT_BODY_MAX_LENGTH) return res.status(400).json({ error: `Message must be ${CHAT_BODY_MAX_LENGTH} characters or fewer` });

  const user = get("SELECT username FROM users WHERE id = ?", [req.userId]);
  const saved = run("INSERT INTO chat_messages (user_id, username, body) VALUES (?, ?, ?)", [req.userId, user.username, body]);
  const message = get("SELECT id, user_id, username, body, created_at FROM chat_messages WHERE id = ?", [Number(saved.lastInsertRowid)]);
  res.status(201).json({ message });
});

// ---- Token market: a real price-time-priority order book for the three class tokens, priced
// in coin -- the trading half of the token economy DESIGN.md designed around (farm your strong
// class, trade the surplus for what you're short). See schema.sql for the escrow model: coin/
// tokens leave a user's balance the instant an order is placed, not when it fills.
class MarketError extends Error {}
const MARKET_SIDES = ["buy", "sell"];

// Matches a freshly-placed order against the book, price-time priority (best price first, then
// oldest), executing every fill at the RESTING order's price -- the standard "maker sets the
// price" rule. That's why a buyer who bid above the best ask gets a partial coin refund per fill
// (they escrowed at their own, worse, limit price) while a seller never does (they escrow a
// fixed token quantity, not a price, so there's nothing to refund -- any price improvement just
// shows up as extra coin). Self-trades are skipped (ORDER BY still finds the next-best resting
// order rather than matching a user against their own order).
function matchOrder(order) {
  const tokenColumn = LADDER_TOKEN_COLUMN[order.token_type];
  const oppositeSide = order.side === "buy" ? "sell" : "buy";
  const priceCmp = order.side === "buy" ? "<=" : ">=";
  const bestPriceFirst = order.side === "buy" ? "ASC" : "DESC";

  while (order.remaining > 0) {
    const resting = get(
      `SELECT * FROM market_orders WHERE status = 'open' AND side = ? AND token_type = ? AND price ${priceCmp} ? AND user_id != ?
       ORDER BY price ${bestPriceFirst}, created_at ASC, id ASC LIMIT 1`,
      [oppositeSide, order.token_type, order.price, order.user_id]
    );
    if (!resting) break;

    const fillQty = Math.min(order.remaining, resting.remaining);
    const execPrice = resting.price;
    const buyOrderId = order.side === "buy" ? order.id : resting.id;
    const sellOrderId = order.side === "sell" ? order.id : resting.id;
    const buyerId = order.side === "buy" ? order.user_id : resting.user_id;
    const sellerId = order.side === "sell" ? order.user_id : resting.user_id;

    run(`UPDATE users SET ${tokenColumn} = ${tokenColumn} + ? WHERE id = ?`, [fillQty, buyerId]);
    run("UPDATE users SET coin = coin + ? WHERE id = ?", [fillQty * execPrice, sellerId]);
    if (order.side === "buy" && execPrice < order.price) {
      run("UPDATE users SET coin = coin + ? WHERE id = ?", [fillQty * (order.price - execPrice), order.user_id]);
    }

    const restingRemaining = resting.remaining - fillQty;
    run("UPDATE market_orders SET remaining = ?, status = ? WHERE id = ?", [restingRemaining, restingRemaining === 0 ? "filled" : "open", resting.id]);
    run(
      "INSERT INTO market_trades (token_type, price, quantity, buy_order_id, sell_order_id, buyer_id, seller_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [order.token_type, execPrice, fillQty, buyOrderId, sellOrderId, buyerId, sellerId]
    );
    order.remaining -= fillQty;
  }

  order.status = order.remaining === 0 ? "filled" : "open";
  run("UPDATE market_orders SET remaining = ?, status = ? WHERE id = ?", [order.remaining, order.status, order.id]);
  return order;
}

app.get("/market/book/:tokenType", requireAuth, (req, res) => {
  const tokenType = req.params.tokenType;
  if (!LADDER_TOKEN_COLUMN[tokenType]) return res.status(400).json({ error: "Token type must be Magic, Melee, or Ranged" });
  const buys = all("SELECT price, SUM(remaining) AS quantity FROM market_orders WHERE status = 'open' AND side = 'buy' AND token_type = ? GROUP BY price ORDER BY price DESC", [tokenType]);
  const sells = all("SELECT price, SUM(remaining) AS quantity FROM market_orders WHERE status = 'open' AND side = 'sell' AND token_type = ? GROUP BY price ORDER BY price ASC", [tokenType]);
  const lastTrade = get("SELECT price, quantity, created_at FROM market_trades WHERE token_type = ? ORDER BY id DESC LIMIT 1", [tokenType]);
  res.json({ buys, sells, lastTrade: lastTrade || null });
});

app.get("/market/orders/mine", requireAuth, (req, res) => {
  res.json({ orders: all("SELECT * FROM market_orders WHERE user_id = ? AND status = 'open' ORDER BY created_at DESC", [req.userId]) });
});

app.post("/market/orders", requireAuth, (req, res) => {
  const { side, tokenType, quantity, price } = req.body || {};
  if (!MARKET_SIDES.includes(side)) return res.status(400).json({ error: "Side must be 'buy' or 'sell'" });
  if (!LADDER_TOKEN_COLUMN[tokenType]) return res.status(400).json({ error: "Token type must be Magic, Melee, or Ranged" });
  if (!Number.isInteger(quantity) || quantity < 1) return res.status(400).json({ error: "Quantity must be a positive whole number" });
  if (!Number.isInteger(price) || price < 1) return res.status(400).json({ error: "Price must be a positive whole number of coin" });

  try {
    const order = transaction(() => {
      const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
      const tokenColumn = LADDER_TOKEN_COLUMN[tokenType];

      if (side === "buy") {
        const cost = quantity * price;
        if (user.coin < cost) throw new MarketError(`Placing this buy order costs ${cost} coin -- you have ${user.coin}`);
        run("UPDATE users SET coin = coin - ? WHERE id = ?", [cost, req.userId]);
      } else {
        if (user[tokenColumn] < quantity) throw new MarketError(`You have ${user[tokenColumn]} ${tokenType} tokens -- not enough to sell ${quantity}`);
        run(`UPDATE users SET ${tokenColumn} = ${tokenColumn} - ? WHERE id = ?`, [quantity, req.userId]);
      }

      const inserted = run(
        "INSERT INTO market_orders (user_id, side, token_type, price, quantity, remaining) VALUES (?, ?, ?, ?, ?, ?)",
        [req.userId, side, tokenType, price, quantity, quantity]
      );
      return matchOrder(get("SELECT * FROM market_orders WHERE id = ?", [Number(inserted.lastInsertRowid)]));
    });

    const user = get("SELECT coin, magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [req.userId]);
    res.status(201).json({ order, user });
  } catch (e) {
    if (e instanceof MarketError) return res.status(402).json({ error: e.message });
    throw e;
  }
});

app.post("/market/orders/:id/cancel", requireAuth, (req, res) => {
  const order = get("SELECT * FROM market_orders WHERE id = ? AND user_id = ?", [req.params.id, req.userId]);
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (order.status !== "open") return res.status(400).json({ error: "Order is no longer open" });

  transaction(() => {
    if (order.side === "buy") {
      run("UPDATE users SET coin = coin + ? WHERE id = ?", [order.remaining * order.price, req.userId]);
    } else {
      const tokenColumn = LADDER_TOKEN_COLUMN[order.token_type];
      run(`UPDATE users SET ${tokenColumn} = ${tokenColumn} + ? WHERE id = ?`, [order.remaining, req.userId]);
    }
    run("UPDATE market_orders SET remaining = 0, status = 'cancelled' WHERE id = ?", [order.id]);
  });

  const user = get("SELECT coin, magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [req.userId]);
  res.json({ user });
});

// ---- Leaderboard: ranked by progression (tier, then level within it), coin as the tiebreaker --
// the same "how far has this player gotten" metric the campaign itself is built around, not an
// arbitrary stat. Cheap enough as a straight query that it doesn't need caching at this scale. ----
app.get("/leaderboard", requireAuth, (req, res) => {
  const rows = all("SELECT username, tier, level, coin FROM users ORDER BY tier DESC, level DESC, coin DESC LIMIT 50");
  const entries = rows.map((row, i) => ({ rank: i + 1, ...row }));
  res.json({ entries });
});

// ---- Account settings: password change only for now -- verifies the current password before
// accepting a new one, same hashing helpers signup/login already use. ----
app.post("/account/password", requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!newPassword || typeof newPassword !== "string" || newPassword.length < 6) return res.status(400).json({ error: "New password must be at least 6 characters" });

  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  if (!(await verifyPassword(currentPassword || "", user.password_hash, user.password_salt))) {
    return res.status(401).json({ error: "Current password is incorrect" });
  }

  const { hash, salt } = await hashPassword(newPassword);
  run("UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?", [hash, salt, req.userId]);
  res.json({ ok: true });
});

// Right-to-erasure: fully deletes a user's own account and every row that's exclusively theirs.
// Requires the real password (not just a valid session token) since this is maximally
// destructive and irreversible -- a stolen/leaked token alone shouldn't be enough.
//
// market_trades is deliberately ANONYMIZED, not deleted. Unlike characters/battles/
// chat_messages/market_orders (all exclusively this user's own data), a trade row can also
// belong to a DIFFERENT real user (the counterparty) -- deleting it would erase their legitimate
// trade history as a side effect of this user's own deletion request, which isn't what "erase my
// data" should mean. node:sqlite enforces foreign keys, so this isn't optional bookkeeping: the
// user_id/order_id references have to be explicitly nulled out BEFORE the underlying rows are
// deleted, or the DELETEs below fail outright with a foreign key violation. What's left behind is
// an anonymous transactional fact (this token_type/price/quantity traded at this time) with no
// path back to who was on either side of it.
app.post("/account/delete", requireAuth, async (req, res) => {
  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  if (!(await verifyPassword(req.body && req.body.password || "", user.password_hash, user.password_salt))) {
    return res.status(401).json({ error: "Password is incorrect" });
  }

  transaction(() => {
    run("DELETE FROM ladder_streaks WHERE user_id = ?", [req.userId]);
    run("DELETE FROM teams WHERE user_id = ?", [req.userId]);
    run("DELETE FROM characters WHERE user_id = ?", [req.userId]);
    run("DELETE FROM battles WHERE user_id = ?", [req.userId]);
    run("DELETE FROM chat_messages WHERE user_id = ?", [req.userId]);
    run("UPDATE market_trades SET buyer_id = NULL WHERE buyer_id = ?", [req.userId]);
    run("UPDATE market_trades SET seller_id = NULL WHERE seller_id = ?", [req.userId]);
    run("UPDATE market_trades SET buy_order_id = NULL WHERE buy_order_id IN (SELECT id FROM market_orders WHERE user_id = ?)", [req.userId]);
    run("UPDATE market_trades SET sell_order_id = NULL WHERE sell_order_id IN (SELECT id FROM market_orders WHERE user_id = ?)", [req.userId]);
    run("DELETE FROM market_orders WHERE user_id = ?", [req.userId]);
    run("DELETE FROM users WHERE id = ?", [req.userId]);
  });

  res.json({ ok: true });
});

// ---- Dev tools: a convenience for testing the cooldown ring without waiting out the real clock
// or hand-editing the DB. Off by default in production (NODE_ENV=production) -- this exists
// purely to skip the pacing the whole ring/queue system (see ladder-streak-system-spec.md) is
// built to enforce, so it must never be reachable once real players are involved. `devToolsEnabled`
// is surfaced on /me so the frontend only shows the control when the server will actually honor it. ----
const DEV_TOOLS_ENABLED = process.env.NODE_ENV !== "production";
app.post("/dev/reset-cooldown", requireAuth, (req, res) => {
  if (!DEV_TOOLS_ENABLED) return res.status(403).json({ error: "Dev tools are disabled (NODE_ENV=production)" });
  run("DELETE FROM ladder_streaks WHERE user_id = ?", [req.userId]);
  run("UPDATE users SET cooldown_ends_at = NULL, queued_action_json = NULL WHERE id = ?", [req.userId]);
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3001;
if (require.main === module) {
  app.listen(PORT, () => console.log(`Server listening on :${PORT}`));
}
module.exports = { app };
