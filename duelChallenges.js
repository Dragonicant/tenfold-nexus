// In-memory pending-duel-challenge store. Server-only plumbing (not shared battle/roster rules),
// so this lives at the repo root next to auth.js/db.js rather than under game/ -- nothing here is
// bundled into the single-player build, which has no real opponents to challenge in the first
// place (see docs/js/localApi.js's own duel routes: honest stubs, no state to keep).
//
// Deliberately NOT persisted to SQLite: a pending challenge is a short-lived (see TTL_MS), purely
// transient "someone asked, waiting on an answer" fact, not something worth surviving a restart --
// the same tradeoff game/manualBattle.js already makes for its own in-memory session Map.
const TTL_MS = 3 * 60 * 1000;

let nextId = 1;
const challenges = new Map(); // id -> challenge

function purgeExpired(atMs = Date.now()) {
  for (const [id, c] of challenges) if (c.expiresAt <= atMs) challenges.delete(id);
}

// One outstanding outgoing challenge per challenger, and no duplicate challenge to the same
// target -- enough to stop chat-driven challenge spam without needing separate rate-limiting.
function outgoingFor(userId) {
  return [...challenges.values()].filter((c) => c.challengerId === userId);
}
function incomingFor(userId) {
  return [...challenges.values()].filter((c) => c.targetId === userId);
}

function create({ challengerId, challengerName, challengerCharacterIds, targetId, targetName, tier, teamSize }) {
  purgeExpired();
  if (outgoingFor(challengerId).length) throw new Error("You already have a pending challenge out -- wait for it to resolve or cancel it first");
  if (outgoingFor(challengerId).some((c) => c.targetId === targetId) || incomingFor(targetId).some((c) => c.challengerId === challengerId)) {
    throw new Error("You already have a pending challenge with that player");
  }
  const now = Date.now();
  const challenge = {
    id: nextId++,
    challengerId, challengerName, challengerCharacterIds,
    targetId, targetName,
    tier, teamSize,
    createdAt: now, expiresAt: now + TTL_MS,
  };
  challenges.set(challenge.id, challenge);
  return challenge;
}

function get(id) {
  purgeExpired();
  return challenges.get(id) || null;
}
function remove(id) {
  challenges.delete(id);
}

module.exports = { TTL_MS, create, get, remove, incomingFor, outgoingFor, purgeExpired };
