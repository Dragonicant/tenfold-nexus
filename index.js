const express = require("express");
const { run, get, all } = require("./db.js");
const { hashPassword, verifyPassword, signToken, requireAuth } = require("./auth.js");
const { runBattle } = require("./game/battleEngine.js");
const { generateCampaignTeam, generateLadderTeam } = require("./game/rosterGenerator.js");
const { AI_PRESETS } = require("./game/ai_presets.js");
const { abilityOptions } = require("./game/harness.js");

const app = express();
app.use(express.json());
app.use(express.static(require("path").join(__dirname, "public")));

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
  const user = get("SELECT id, username, coin, magic_tokens, melee_tokens, ranged_tokens, tier, level FROM users WHERE id = ?", [req.userId]);
  if (!user) return res.status(404).json({ error: "User not found" });
  const roster = all("SELECT * FROM characters WHERE user_id = ? ORDER BY slot_position IS NULL, slot_position", [req.userId]);
  res.json({ user, roster });
});

// ---- Roster ----
app.post("/characters", requireAuth, (req, res) => {
  const { cls, aff, boots } = req.body || {};
  if (!VALID_CLASSES[cls] || !VALID_CLASSES[cls].includes(aff)) return res.status(400).json({ error: `Invalid class/affinity combination: ${cls}/${aff}` });
  if (!VALID_BOOTS.includes(boots || "Power")) return res.status(400).json({ error: "Invalid boots" });

  // Wark toll: 1 of each class's ladder token per Wark fielded, spent (not just checked) on
  // creation -- this is the whole point of the token design, so it has to actually happen here,
  // not just be validated.
  if (cls === "Wark") {
    const user = get("SELECT magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [req.userId]);
    if (user.magic_tokens < 1 || user.melee_tokens < 1 || user.ranged_tokens < 1) {
      return res.status(402).json({ error: "Fielding Wark costs 1 Magic + 1 Melee + 1 Ranged token", tokens: user });
    }
    run("UPDATE users SET magic_tokens = magic_tokens - 1, melee_tokens = melee_tokens - 1, ranged_tokens = ranged_tokens - 1 WHERE id = ?", [req.userId]);
  }

  const result = run(
    "INSERT INTO characters (user_id, cls, aff, boots, slot3, slot4, special) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [req.userId, cls, aff, boots || "Power", req.body.slot3 || null, req.body.slot4 || null, req.body.special || null]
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
  if (slotPosition !== null && (slotPosition < 0 || slotPosition >= user.tier)) {
    return res.status(400).json({ error: `Slot position must be within your current tier (0-${user.tier - 1})` });
  }
  if (slotPosition !== null) {
    const occupied = get("SELECT id FROM characters WHERE user_id = ? AND slot_position = ? AND id != ?", [req.userId, slotPosition, req.params.id]);
    if (occupied) return res.status(409).json({ error: "That slot is already occupied -- deactivate the other character first" });
  }
  run("UPDATE characters SET slot_position = ? WHERE id = ?", [slotPosition, req.params.id]);
  res.json({ character: get("SELECT * FROM characters WHERE id = ?", [req.params.id]) });
});

// ---- Battle (server-authoritative -- the client never supplies a result, only asks for one) ----
app.post("/battle/vs-ai", requireAuth, (req, res) => {
  const requester = get("SELECT username FROM users WHERE id = ?", [req.userId]);
  const roster = all("SELECT * FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [req.userId]);
  if (!roster.length) return res.status(400).json({ error: "You have no active roster to battle with" });

  const teamL = roster.map((c) => ({ cls: c.cls, aff: c.aff, boots: c.boots, slot3: c.slot3, slot4: c.slot4, special: c.special }));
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

// ---- Main campaign progression: tier = team size (1v1 through 5v5), 10 levels per tier ----
// Levels 1-9 are procedurally generated fresh each attempt (no seed persistence -- a loss just
// means "try again," not "face the exact same roster again"). Level 10 is the hand-authored tier
// boss, per design NOT this generator's job -- returns an explicit, honest "not built yet"
// response rather than quietly running a procedural fight and pretending it's the boss.
app.post("/campaign/attempt", requireAuth, (req, res) => {
  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  const roster = all("SELECT * FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [req.userId]);
  if (roster.length < user.tier) return res.status(400).json({ error: `Your active roster (${roster.length}) is smaller than your current tier (${user.tier}) requires` });

  if (user.level === 10) {
    return res.status(501).json({ error: `Tier ${user.tier} boss is hand-authored content, not implemented yet. Campaign progression stops here for now.` });
  }

  const teamL = roster.slice(0, user.tier).map((c) => ({ cls: c.cls, aff: c.aff, boots: c.boots, slot3: c.slot3, slot4: c.slot4, special: c.special }));
  const teamR = generateCampaignTeam(user.tier);
  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(req.userId, "campaign", `tier${user.tier}_level${user.level}`, user.username, `Campaign T${user.tier} L${user.level}`, result);

  let newTier = user.tier, newLevel = user.level, coinAwarded = 0;
  if (result.winner === "L") {
    coinAwarded = user.tier * 10; // placeholder reward curve, easy to retune later
    if (user.level < 9) {
      newLevel = user.level + 1;
    } else {
      // level 9 win -> level 10 (the boss) becomes attackable next, no tier change yet
      newLevel = 10;
    }
    run("UPDATE users SET coin = coin + ?, level = ? WHERE id = ?", [coinAwarded, newLevel, req.userId]);
  }

  res.json({ battleId, winner: result.winner, turns: result.turns, log: result.log, record, coinAwarded, tier: newTier, level: newLevel });
});

// ---- Farming ladders: class-locked opponent, player's own roster (any composition) attacks it.
// Rewards the ladder's own class token, scaled by tier -- the placeholder curve here is just
// `tier` tokens per win; a real curve is an open design question, not decided yet. ----
const LADDER_TOKEN_COLUMN = { Magic: "magic_tokens", Melee: "melee_tokens", Ranged: "ranged_tokens" };
app.post("/ladder/:cls/attempt", requireAuth, (req, res) => {
  const ladderClass = req.params.cls;
  if (!LADDER_TOKEN_COLUMN[ladderClass]) return res.status(400).json({ error: "Ladder class must be Magic, Melee, or Ranged" });

  const user = get("SELECT * FROM users WHERE id = ?", [req.userId]);
  const roster = all("SELECT * FROM characters WHERE user_id = ? AND slot_position IS NOT NULL ORDER BY slot_position", [req.userId]);
  if (roster.length < user.tier) return res.status(400).json({ error: `Your active roster (${roster.length}) is smaller than your current tier (${user.tier}) requires` });

  const teamL = roster.slice(0, user.tier).map((c) => ({ cls: c.cls, aff: c.aff, boots: c.boots, slot3: c.slot3, slot4: c.slot4, special: c.special }));
  const teamR = generateLadderTeam(ladderClass, user.tier);
  const result = runBattle(teamL, teamR);
  const { battleId, record } = saveBattle(req.userId, `ladder_${ladderClass.toLowerCase()}`, `tier${user.tier}`, user.username, `${ladderClass} Ladder T${user.tier}`, result);

  let tokensAwarded = 0;
  if (result.winner === "L") {
    tokensAwarded = user.tier; // placeholder curve -- token yield vs. farmer-class efficiency is still an open question
    run(`UPDATE users SET ${LADDER_TOKEN_COLUMN[ladderClass]} = ${LADDER_TOKEN_COLUMN[ladderClass]} + ? WHERE id = ?`, [tokensAwarded, req.userId]);
  }

  const updated = get("SELECT magic_tokens, melee_tokens, ranged_tokens FROM users WHERE id = ?", [req.userId]);
  res.json({ battleId, winner: result.winner, turns: result.turns, log: result.log, record, tokensAwarded, tokens: updated });
});

// ---- Battle history: full history is already stored per battle (see schema.sql), this just
// exposes it -- list is lightweight (no turn data) so it's cheap to render, detail returns the
// full replayable record for battle-replay-viewer.html. ----
app.get("/battles", requireAuth, (req, res) => {
  const battles = all(
    "SELECT id, opponent_kind, opponent_ref, winner, created_at FROM battles WHERE user_id = ? ORDER BY id DESC LIMIT 50",
    [req.userId]
  );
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

const PORT = process.env.PORT || 3001;
if (require.main === module) {
  app.listen(PORT, () => console.log(`Server listening on :${PORT}`));
}
module.exports = { app };
