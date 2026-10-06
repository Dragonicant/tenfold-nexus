#!/usr/bin/env node
// AI study: where does the NPC opponent AI's strength come from, and what would dial it down? The REAL engine and the
// REAL AI scorer (harness.js scoreAiCandidates, the same call battleEngine.chooseAction makes for NPCs), fought against
// two kinds of player: a sensible Tactics rule list writable today (tools/wishlist_study.js's baseline) and an
// unconfigured player (Slot 1 every turn). Every matchup is played on IDENTICAL teams from both seats, so the win rate
// measures decisions only -- not stats, kits or levels (Fair Fight, level 50, random legal kits).
//
// AI variants (each changes one thing, as a candidate "difficulty" knob):
//   full        -- the game's AI as it plays today (perfect knowledge of the player's boots; picks the top score)
//   noSwitch    -- never switches voluntarily (only replaces a fallen fighter, in roster order like everyone)
//   blindBoots  -- doesn't know the player's boots (a uniform guess)
//   noise25     -- picks a random option (moves AND switches) instead of the best one, 25% of turns
//   moveNoise25/50 -- picks a random MOVE (never a random switch) instead of the best option, 25% / 50% of turns
//   noSwitchMoveNoise25 -- no voluntary switching and 25% random moves
//
//   node tools/ai_study.js [pairs=300]
"use strict";
const { instantiateTeams, computeFighterMoves, computeFighterSpecial, computeSwitchTargets, resolveSubmittedActionId, chooseAction } = require("../game/battleEngine.js");
const { resolveTeamTurn } = require("../game/scenario.js");
const { scoreAiCandidates, initAiKnowledge } = require("../game/harness.js");
const W = require("./wishlist_study.js");

const PAIRS = Number(process.argv[2] || 300);
const pct = (x) => Math.round(x * 1000) / 10;

// ---- Policies: (ctx) -> an action object resolveTeamTurn accepts ----
const player = { act: (c) => resolveSubmittedActionId(W.baseline(c), c.me), sendIn: W.rosterOrder, name: "rule-list player" };
const basic = { act: (c) => resolveSubmittedActionId("basic_own", c.me), sendIn: W.rosterOrder, name: "unconfigured player" };
// The rule list plus every TACTICS_WISHLIST.md feature (knockout check, matchup switching, buff conditions, smart send-in).
const wishlist = { act: (c) => resolveSubmittedActionId(W.VARIANTS.all.act(c), c.me), sendIn: W.VARIANTS.all.sendIn, name: "rule list + wishlist" };
function aiPolicy({ noSwitch = false, blindBoots = false, noise = 0, moveNoise = 0, real = false } = {}) {
  return {
    sendIn: W.rosterOrder, // NPCs replace a fallen fighter in roster order (battleEngine.chooseForcedSwitch)
    act: (c) => {
      if (real) return chooseAction(c.me, c.meIdx, c.team, c.foe, c.foeTeam); // the game's own entry point, for a sanity check
      const knowledge = blindBoots ? initAiKnowledge()[0] : (() => { const k = initAiKnowledge()[0]; if (c.foe.boots) k.bootsBelief = { Fast: 0, Power: 0, Tank: 0, [c.foe.boots]: 1 }; k.knownSlot3 = k.knownSlot4 = k.knownSpecial = true; return k; })();
      const switches = noSwitch ? [] : computeSwitchTargets(c.team, c.meIdx);
      const cands = scoreAiCandidates(c.me, c.team, c.foe, knowledge, computeFighterMoves(c.me), computeFighterSpecial(c.me), switches, c.foeTeam);
      if (!cands.length) return resolveSubmittedActionId("basic_own", c.me);
      let pick = noise && Math.random() < noise ? cands[Math.floor(Math.random() * cands.length)] : cands[0];
      // moveNoise: some turns, a random MOVE (never a random switch) instead of the best option.
      const movesOnly = cands.filter((x) => !String(x.id).startsWith("switch_"));
      if (moveNoise && movesOnly.length && Math.random() < moveNoise) pick = movesOnly[Math.floor(Math.random() * movesOnly.length)];
      return resolveSubmittedActionId(pick.id, c.me);
    },
  };
}
const AI = {
  full: aiPolicy(), real: aiPolicy({ real: true }), noSwitch: aiPolicy({ noSwitch: true }), blindBoots: aiPolicy({ blindBoots: true }),
  noise25: aiPolicy({ noise: 0.25 }), moveNoise25: aiPolicy({ moveNoise: 0.25 }), moveNoise50: aiPolicy({ moveNoise: 0.5 }),
  noSwitchMoveNoise25: aiPolicy({ noSwitch: true, moveNoise: 0.25 }),
};

function battle(setupL, setupR, polL, polR, maxTurns = 200) {
  let { teamL, teamR } = instantiateTeams(setupL, setupR);
  let activeL = 0, activeR = 0;
  const stats = { L: { switches: 0, turns: 0 }, R: { switches: 0, turns: 0 } };
  const mem = { L: {}, R: {} };
  for (let turn = 1; turn <= maxTurns; turn++) {
    const A = polL.act({ me: teamL[activeL], meIdx: activeL, team: teamL, foe: teamR[activeR], foeTeam: teamR, mem: mem.L });
    const B = polR.act({ me: teamR[activeR], meIdx: activeR, team: teamR, foe: teamL[activeL], foeTeam: teamL, mem: mem.R });
    stats.L.turns++; stats.R.turns++;
    if (A.kind === "switch") stats.L.switches++;
    if (B.kind === "switch") stats.R.switches++;
    const r = resolveTeamTurn({ teamL, activeL, teamR, activeR }, A, B, turn);
    teamL = r.teamL; teamR = r.teamR; activeL = r.activeL; activeR = r.activeR;
    if (r.winner) return { winner: r.winner, turns: turn, stats };
    if (teamL[activeL].hp <= 0) activeL = polL.sendIn(teamL, teamR[activeR]);
    if (teamR[activeR].hp <= 0) activeR = polR.sendIn(teamR, teamL[activeL]);
  }
  return { winner: "draw", turns: maxTurns, stats };
}
const score = (w) => (w === "L" ? 1 : w === "R" ? 0 : 0.5);

// The AI's win rate against `opp`, team size `size`: each pair of random teams is fought four ways (both seats, both
// team assignments), so neither side is favoured by its team or seat.
// The same random team pairs for every variant and opponent of a given size, so variants are compared like for like.
const TEAM_PAIRS = {};
const teamPairs = (size, pairs) => (TEAM_PAIRS[`${size}/${pairs}`] ||= Array.from({ length: pairs }, () => [W.randomTeam(size), W.randomTeam(size)]));
function versus(ai, opp, size, pairs = PAIRS) {
  let s = 0, n = 0, switches = 0, aiTurns = 0;
  for (const [X, Y] of teamPairs(size, pairs)) {
    for (const [mine, theirs] of [[X, Y], [Y, X]]) {
      const a = battle(mine, theirs, ai, opp); s += score(a.winner); switches += a.stats.L.switches; aiTurns += a.stats.L.turns;
      const b = battle(theirs, mine, opp, ai); s += 1 - score(b.winner); switches += b.stats.R.switches; aiTurns += b.stats.R.turns;
      n += 2;
    }
  }
  return { winPct: pct(s / n), switchPctOfTurns: pct(switches / aiTurns) };
}

if (require.main === module) {
  const t = Date.now();
  const out = { section: "ai", pairs: PAIRS, note: "AI win % vs each opponent on identical teams (mirror seats); switch% = share of the AI's turns spent switching" };
  // Sanity: the replica ("full") and the game's own chooseAction ("real") should play the same.
  out.sanity = { fullVsReal_5v5: versus(AI.full, AI.real, 5, Math.max(20, PAIRS / 10)).winPct };
  for (const size of [1, 3, 5]) {
    for (const [name, ai] of Object.entries(AI)) {
      if (name === "real") continue;
      out[`${name}/${size}v${size}`] = { vsRuleList: versus(ai, player, size), vsUnconfigured: versus(ai, basic, size), vsWishlist: versus(ai, wishlist, size) };
    }
  }
  out.seconds = Math.round((Date.now() - t) / 1000);
  console.log(JSON.stringify(out, null, 1));
}
module.exports = { AI, aiPolicy, player, basic, wishlist, battle, versus };
