// Team slots: saved presets of a complete team -- which characters are fielded, in which roster
// position, AND each character's own Tactics for that team. Pure logic, used by the server
// (same split as tactics.js / ladderStreaks.js).
//
// How it fits the rest of the game: the LIVE lineup (`characters.slot_position`, the loadout columns and
// `characters.tactics_json`) is what every other system already reads, so combat, ladders and repeats never
// need to know teams exist. A saved team is a SNAPSHOT of those fields, and it only changes when the player
// SAVES it: activating a team loads its snapshot into the characters as a working lineup, and anything done
// to the lineup afterwards (the roster bar's bench/activate, boots and moves) changes the working lineup only,
// never the saved team. Tactics edits are the one exception, saved straight into the active team because the
// Tactics screen is itself the team editor.
//
// A member is { characterId, slotPosition, tactics, loadout }: slotPosition is null for a character that
// isn't fielded in this team but still has tactics authored for it here; `tactics` is the
// tactics_json text or null (= blank: no rules, always Slot 1); `loadout` is the fighter's
// { boots, slot3, slot4, special } as this team has it, or missing/null for a team saved before loadouts
// were part of a team (activating it then leaves the fighter's current loadout alone). The same
// character may appear in any number of teams, with different tactics AND loadouts in each.

// Snapshot a set of characters ({ id, slot_position, tactics_json }) into a members list. A
// character with neither a position nor authored tactics has nothing to remember.
const LOADOUT_FIELDS = ["boots", "slot3", "slot4", "special"];
// The loadout fields of a character row, or undefined when the row doesn't carry them (so a caller that
// only selected slot/tactics columns can never wipe loadouts by accident).
function loadoutOf(c) {
  if (!("boots" in c)) return undefined;
  return Object.fromEntries(LOADOUT_FIELDS.map((f) => [f, c[f] ?? null]));
}
function snapshotMembers(characters) {
  return characters
    .filter((c) => c.slot_position !== null && c.slot_position !== undefined || c.tactics_json)
    .map((c) => ({ characterId: c.id, slotPosition: c.slot_position ?? null, tactics: c.tactics_json || null, loadout: loadoutOf(c) }));
}

// What every character's live fields become when `members` is loaded: characters the team
// doesn't mention are benched with blank tactics. Returns [{ id, slot_position, tactics_json }]
// for ALL given characters, so the caller just writes each row. `loadout` is the team's saved loadout for that
// fighter, or null to leave the fighter's current one untouched (not in the team, or an older team without one).
function loadMembers(characters, members) {
  const byChar = new Map(members.map((m) => [m.characterId, m]));
  return characters.map((c) => {
    const m = byChar.get(c.id);
    const lo = m && m.loadout && typeof m.loadout === "object" ? m.loadout : null;
    return {
      id: c.id, slot_position: m ? m.slotPosition : null, tactics_json: m ? m.tactics : null,
      loadout: lo ? Object.fromEntries(LOADOUT_FIELDS.map((f) => [f, lo[f] ?? null])) : null,
    };
  });
}

// Does the live lineup (snapshotMembers of the characters as they are now) differ from a saved team's members?
// Compared per fighter: slot, Tactics, and loadout -- the loadout only when the saved team actually has one
// for that fighter (an older team doesn't, and a fighter that isn't in the team has none to differ from).
function lineupDiffers(liveMembers, savedMembers) {
  const byId = (list) => new Map(list.map((m) => [m.characterId, m]));
  const live = byId(liveMembers), saved = byId(savedMembers);
  for (const id of new Set([...live.keys(), ...saved.keys()])) {
    const a = live.get(id), b = saved.get(id);
    if ((a ? a.slotPosition ?? null : null) !== (b ? b.slotPosition ?? null : null)) return true;
    if ((a ? a.tactics || null : null) !== (b ? b.tactics || null : null)) return true;
    if (b && b.loadout && a && a.loadout && LOADOUT_FIELDS.some((f) => (a.loadout[f] ?? null) !== (b.loadout[f] ?? null))) return true;
  }
  return false;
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

module.exports = { MAX_TEAMS, LOADOUT_FIELDS, lineupDiffers, snapshotMembers, loadMembers, parseMembers, nextTeamName, describeTeam };
