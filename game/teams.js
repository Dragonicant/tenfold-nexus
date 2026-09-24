// Team slots: saved presets of a complete team -- which characters are fielded, in which roster
// position, AND each character's own Tactics for that team. Pure logic, shared by the real
// server and the single-player build (same split as tactics.js / ladderStreaks.js).
//
// How it fits the rest of the game: the LIVE state of the ACTIVE team is still what every other
// system already reads -- `characters.slot_position` (who is fielded, where) and
// `characters.tactics_json` (that character's rules). A team slot stores a SNAPSHOT of exactly
// those two fields per character. Activating a team writes the outgoing team's live state back
// into its snapshot, then loads the incoming snapshot into the characters. So combat, ladders and
// repeats never need to know teams exist.
//
// A member is { characterId, slotPosition, tactics }: slotPosition is null for a character that
// isn't fielded in this team but still has tactics authored for it here; `tactics` is the
// tactics_json text or null (= blank: no rules, always Slot 1). The same character may appear in
// any number of teams, with different tactics in each.

// Snapshot a set of characters ({ id, slot_position, tactics_json }) into a members list. A
// character with neither a position nor authored tactics has nothing to remember.
function snapshotMembers(characters) {
  return characters
    .filter((c) => c.slot_position !== null && c.slot_position !== undefined || c.tactics_json)
    .map((c) => ({ characterId: c.id, slotPosition: c.slot_position ?? null, tactics: c.tactics_json || null }));
}

// What every character's live fields become when `members` is loaded: characters the team
// doesn't mention are benched with blank tactics. Returns [{ id, slot_position, tactics_json }]
// for ALL given characters, so the caller just writes each row.
function loadMembers(characters, members) {
  const byChar = new Map(members.map((m) => [m.characterId, m]));
  return characters.map((c) => {
    const m = byChar.get(c.id);
    return { id: c.id, slot_position: m ? m.slotPosition : null, tactics_json: m ? m.tactics : null };
  });
}

function parseMembers(json) {
  try {
    const parsed = JSON.parse(json || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// "Team 1", "Team 2", ... -- the first number not already used as a default name.
function nextTeamName(teams) {
  const used = new Set(teams.map((t) => t.name));
  let n = teams.length + 1;
  while (used.has(`Team ${n}`)) n++;
  return `Team ${n}`;
}

// What the UI needs about a team without shipping its tactics: id, name, active flag, fielded count.
function describeTeam(team, members) {
  return { id: team.id, name: team.name, active: !!team.active, size: members.filter((m) => m.slotPosition !== null).length };
}

// Cap on saved team slots per account -- well past any real use, but stops a scripted loop from
// creating unlimited rows.
const MAX_TEAMS = 10;

module.exports = { MAX_TEAMS, snapshotMembers, loadMembers, parseMembers, nextTeamName, describeTeam };
