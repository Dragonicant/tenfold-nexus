#!/usr/bin/env node
// What would the NPC difficulty dial (branch proposal/ai-difficulty-dial) do to the CAMPAIGN? tools/ai_study.js measured
// the dial on identical teams (decisions only); this measures it where players meet it: every Tier 2-10 campaign level
// and boss, the real generated opponents at their real levels, against a player team at a given level gap.
//
// The player: random affinities (a real roster is whatever the player recruited), random legal kits gated by level
// (game/tiers.js KIT_UNLOCK_LEVELS; boots and Tactics from level 11), playing a sensible rule list
// (tools/wishlist_study.js's baseline) -- or Slot 1 every turn below level 11, where Tactics don't exist yet.
// The NPC: the real AI scorer (tools/ai_study.js), picking a random move instead of its best option with the dial's
// probability, exactly as the branch does.
//
//   node tools/ai_dial_campaign_study.js [teamsPerLevel=40]
"use strict";
const { abilityOptions } = require("../game/harness.js");
const { generateCampaignLevelTeam } = require("../game/rosterGenerator.js");
const { bossTeamFor } = require("../game/bosses.js");
const { teamSizeForTier, campaignEnemyLevel, KIT_UNLOCK_LEVELS } = require("../game/tiers.js");
const S = require("./ai_study.js");
const { aiPolicy } = S;

const N = Number(process.argv[2] || 40);
const DIALS = [0, 0.1, 0.25, 0.4];
const GAPS = [10, 0, -5]; // player level minus enemy level
const pct = (x) => Math.round(x * 1000) / 10;
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const ALL = Object.entries({ Magic: ["Water", "Fire", "Nature"], Melee: ["Slash", "Stab", "Smash"], Ranged: ["Bow", "LightCrossbow", "HeavyCrossbow"], Wark: ["Wark"] })
  .flatMap(([cls, affs]) => affs.map((aff) => ({ cls, aff })));

function playerTeam(size, level) {
  return Array.from({ length: size }, () => {
    const { cls, aff } = pick(ALL);
    const o = abilityOptions({ cls, aff });
    const gate = (lvl, list) => (level >= lvl && list.length ? pick(list).id : null);
    return { cls, aff, level, boots: level >= 11 ? pick(["Fast", "Power", "Tank"]) : null,
      slot3: gate(KIT_UNLOCK_LEVELS.slot3, o.slot3choices), slot4: gate(KIT_UNLOCK_LEVELS.slot4, o.slot4choices), special: gate(KIT_UNLOCK_LEVELS.special, o.specialChoices) };
  });
}

const t0 = Date.now();
const rows = [];
for (const gap of GAPS) {
  for (let tier = 2; tier <= 10; tier++) {
    const size = teamSizeForTier(tier);
    const res = Object.fromEntries(DIALS.map((d) => [d, { lv: 0, lvN: 0, boss: 0, bossN: 0 }]));
    for (let level = 1; level <= 10; level++) {
      const enemyLevel = campaignEnemyLevel(tier, level);
      const enemy = level === 10 ? bossTeamFor(tier) : generateCampaignLevelTeam(tier, level, size).map((t) => ({ ...t, level: enemyLevel }));
      const myLevel = Math.max(1, (level === 10 ? Math.max(...enemy.map((e) => e.level)) : enemyLevel) + gap);
      const me = myLevel >= 11 ? S.player : S.basic;
      for (let i = 0; i < N; i++) {
        const team = playerTeam(size, myLevel);
        for (const d of DIALS) {
          const r = S.battle(team, enemy, me, aiPolicy({ moveNoise: d }));
          const s = r.winner === "L" ? 1 : r.winner === "draw" ? 0.5 : 0;
          if (level === 10) { res[d].boss += s; res[d].bossN++; } else { res[d].lv += s; res[d].lvN++; }
        }
      }
    }
    const row = { gap, tier, size };
    for (const d of DIALS) row[`dial ${d}`] = `${pct(res[d].lv / res[d].lvN)}% / boss ${pct(res[d].boss / res[d].bossN)}%`;
    rows.push(row);
    console.error(`gap ${gap} tier ${tier} done (${Math.round((Date.now() - t0) / 1000)} s)`);
  }
}
console.table(rows);
console.log(JSON.stringify({ teamsPerLevel: N, seconds: Math.round((Date.now() - t0) / 1000), rows }));
