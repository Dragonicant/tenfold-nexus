// Replay checker: reads a battle replay (the JSON the replay viewer downloads, or GET /battles/:id's `record`) and
// reports the decision problems a person would otherwise spot by reading the whole log -- missed knockouts, status
// back-and-forth, blocked or failed actions, healing treadmills, bad send-ins after a faint, wasted heals and
// setups. It only sees what the replay shows (no Tactics rules, no loadouts), so it reports what HAPPENED; it can't
// say which rule caused it. Headless; nothing in the game uses it.
//
//   node tools/replay_check.js <replay.json> [more.json ...]
//
// analyzeReplay(record) is exported for tests and other tools.
"use strict";
const fs = require("fs");
const { makeFighter, resolveAttack, BASICS, AAffinityBeats, classOfAffinity, fighterDisplayName } = require("../game/harness.js");
const { STATUS_FLAGS } = require("../game/battleEngine.js");

const CLASS_BEATS = { Magic: "Melee", Melee: "Ranged", Ranged: "Magic" };
const SETUP_MOVES = ["Fierce", "Berserk", "Insanity", "Brace", "Vampirism", "Mystic", "Haste", "Toughen"];
const STATUS_MOVES = { "Toxin": "Toxin", "Chill": "Chilled", "Slow": "Slowed", "Frostbind": "Chilled", "Hamstring": "Hamstrung", "Stunning Blow": "Stunned" };
// Lines that are effects of something else (ticks, follow-ups), not a side's chosen action for the turn.
const NOT_AN_ACTION = /^(Toxin ticks|burn ticks|Heal Other lands|Heal Other fails to land|Mystic's window|Vampirism's window|Hamstring applies|Light Crossbow acted first|Stunning Blow applies|target was Chilled|Vampirism consumed|Brace payoff)/;

const name = (f) => fighterDisplayName(f.aff, f.cls);
const LABEL_TO_KEY = Object.fromEntries(STATUS_FLAGS.map((s) => [s.label, s.key]));

// One side's chosen action this turn, parsed from the log.
function parseAction(lines, side) {
  const switchLine = lines.find((l) => l.startsWith(`${side} switches to `));
  if (switchLine) return { kind: "switch", name: "Switch", to: switchLine.slice(`${side} switches to `.length).replace(/( anyway)?\.$/, "") };
  const own = lines.filter((l) => l.startsWith(`${side}: `)).map((l) => l.slice(side.length + 2)).filter((l) => !NOT_AN_ACTION.test(l));
  if (!own.length) return { kind: "none", name: "(nothing)" };
  const line = own[0];
  let m;
  if ((m = line.match(/^(.+?): Power .* = (\d+) dmg/))) {
    const affMult = (line.match(/Affinity x([\d.]+)/) || [])[1];
    return { kind: "attack", name: m[1], dmg: Number(m[2]), affinity: affMult ? Number(affMult) : 1 };
  }
  if ((m = line.match(/^(.+?) is blocked by Protect!/))) return { kind: "blocked", name: m[1] };
  if ((m = line.match(/^applies (Toxin|Chill|Slow)/))) return { kind: "status", name: m[1] };
  if (/^Special already used/.test(line)) return { kind: "failed", name: "Special" };
  if ((m = line.match(/^(.+?) fails\b/))) return { kind: "failed", name: m[1] };
  if ((m = line.match(/^(Riposte) whiffs/))) return { kind: "failed", name: m[1] };
  if (/^action fizzles/.test(line)) return { kind: "failed", name: "(silenced)" };
  if ((m = line.match(/^(Self Heal) restores (\d+)/))) return { kind: "heal", name: m[1], amount: Number(m[2]) };
  if ((m = line.match(/^(Nature's Callus) heals (\d+)/))) return { kind: "heal", name: m[1], amount: Number(m[2]) };
  if ((m = line.match(/^(Revival Chant) —/))) return { kind: "heal", name: m[1], amount: 500 };
  if (/^Heal Other queued/.test(line)) return { kind: "healOther", name: "Heal Other" };
  if (/^Cleanse removes/.test(line)) return { kind: "cleanse", name: "Cleanse" };
  if (/^Purge removes/.test(line)) return { kind: "purge", name: "Purge" };
  m = line.match(/^([A-Z][\w' ]*?)(?: —|:| active| is up| primed| removes| only)/);
  const n = m ? m[1] : line.split(/[ :—]/)[0];
  return { kind: SETUP_MOVES.includes(n) ? "setup" : "other", name: n };
}

// The engine's own damage for `attacker`'s basic attack on `defender`, taking the WORST case for the attacker on
// everything the replay doesn't show (no Power Boots on the attacker, Tank Boots on the defender, acting second), so
// "this would have knocked them out" is only ever claimed when it's certain.
function minBasicDamage(attackerSnap, defenderSnap) {
  const atk = makeFighter(attackerSnap.cls, attackerSnap.aff, "Fast", null, null, null);
  const def = makeFighter(defenderSnap.cls, defenderSnap.aff, "Tank", null, null, null);
  for (const [f, snap] of [[atk, attackerSnap], [def, defenderSnap]]) {
    for (const label of snap.statuses || []) if (LABEL_TO_KEY[label]) f[LABEL_TO_KEY[label]] = label === "Burning" ? 1 : true;
    if (snap.level) f.level = snap.level;
  }
  if (attackerSnap.fairFight) { atk.level = 1; def.level = 1; }
  const basic = { ...BASICS[attackerSnap.aff], id: "basic_own", isBasic: true, aff: attackerSnap.aff };
  if (!basic.power) return 0;
  return resolveAttack(atk, def, basic, true, 0, false).damage;
}

const beats = (a, b) => (AAffinityBeats[a] || []).includes(b) || CLASS_BEATS[classOfAffinity(a)] === classOfAffinity(b);

function analyzeReplay(record) {
  const sideName = { L: record.leftName || "Left", R: record.rightName || "Right" };
  const other = { L: "R", R: "L" };
  const key = { L: "left", R: "right" };
  const findings = [];
  const add = (turn, side, kind, text) => findings.push({ turn, side, kind, text });
  const activeIdx = (snap) => snap.bench.findIndex((b) => b.isActive);

  // Per-turn view: who fought (index into the bench), pre-turn active snapshots, both actions.
  const turns = record.turns.map((t, i) => {
    const pre = i === 0 ? record.initial : record.turns[i - 1];
    const lines = t.log.slice(1);
    const view = { num: t.turnNum, lines, pre, post: t, act: {}, idx: {} };
    for (const s of ["L", "R"]) {
      view.act[s] = parseAction(lines, s);
      let idx = activeIdx(pre[key[s]]);
      if (view.act[s].kind === "switch") {
        const to = pre[key[s]].bench.findIndex((b, j) => j !== idx && b.alive && name(b) === view.act[s].to);
        if (to >= 0) idx = to;
      }
      view.idx[s] = idx;
    }
    return view;
  });
  const fighterAt = (view, s) => {
    const b = view.pre[key[s]].bench[view.idx[s]];
    const active = view.pre[key[s]].active;
    // The pre-turn active block carries statuses/mana; a fighter that switched in this turn starts clean.
    return view.act[s].kind === "switch" ? { ...b, statuses: [], fairFight: active.fairFight } : { ...b, ...active, fairFight: active.fairFight };
  };

  // ---- Matchups: runs of turns with the same two fighters ----
  const segments = [];
  for (const v of turns) {
    const last = segments[segments.length - 1];
    if (last && last.idx.L === v.idx.L && last.idx.R === v.idx.R) last.turns.push(v);
    else segments.push({ idx: { ...v.idx }, turns: [v] });
  }
  for (const seg of segments) {
    const first = seg.turns[0], lastT = seg.turns[seg.turns.length - 1];
    seg.fighter = { L: fighterAt(first, "L"), R: fighterAt(first, "R") };
    seg.dealt = { L: 0, R: 0 }; seg.healed = { L: 0, R: 0 };
    for (const v of seg.turns) for (const s of ["L", "R"]) {
      if (v.act[s].kind === "attack") seg.dealt[s] += v.act[s].dmg;
      if (v.act[s].kind === "heal") seg.healed[s] += v.act[s].amount;
      // Toxin / burn ticks on the OTHER side count as this side's damage.
      for (const l of v.lines) {
        const m = l.match(new RegExp(`^${other[s]}: (?:Toxin ticks for|burn ticks for) (\d+)`));
        if (m) seg.dealt[s] += Number(m[1]);
      }
    }
    seg.from = first.num; seg.to = lastT.num;
    seg.fell = ["L", "R"].filter((s) => lastT.post[key[s]].bench[seg.idx[s]].hp <= 0);
  }

  // ---- Missed knockouts ----
  for (const v of turns) for (const s of ["L", "R"]) {
    const a = v.act[s];
    if (["attack", "switch", "none"].includes(a.kind)) continue; // "none": it fell before it could act
    const me = fighterAt(v, s), foe = fighterAt(v, other[s]);
    if (me.hp <= 0 || foe.hp <= 0) continue;
    // Not certain if the enemy left, shielded, or healed that turn (the attack might not have landed or sufficed).
    const theirs = v.act[other[s]];
    if (theirs.kind === "switch" || theirs.kind === "heal" || /^(Protect|Invincible)$/.test(theirs.name)) continue;
    const dmg = minBasicDamage(me, foe);
    if (dmg >= foe.hp) {
      add(v.num, s, "missed-knockout", `${name(me)} used ${a.name} while the enemy ${name(foe)} was on ${foe.hp} HP -- its basic attack does at least ${dmg} to it, enough to finish it.`);
    }
  }

  // ---- Status back-and-forth: a Cleanse undone by the enemy re-applying the status on the next turn ----
  for (const s of ["L", "R"]) {
    const loops = [];
    turns.forEach((v, i) => {
      if (v.act[s].kind !== "cleanse") return;
      // Re-applied later the same turn (the enemy acted second), or on the next turn against the same fighter.
      const sameTurn = v.act[other[s]].kind === "status" &&
        v.lines.findIndex((l) => l.startsWith(`${other[s]}: applies`)) > v.lines.findIndex((l) => l.startsWith(`${s}: Cleanse`));
      const n = turns[i + 1];
      const nextTurn = n && n.idx[s] === v.idx[s] && n.act[other[s]].kind === "status";
      if (sameTurn || nextTurn) loops.push(v.num);
    });
    if (loops.length) {
      const f = name(fighterAt(turns.find((v) => v.num === loops[0]), s));
      add(loops[0], s, "status-loop", `${f} cleansed on turn${loops.length > 1 ? "s" : ""} ${loops.join(", ")} and the enemy re-applied the status straight after${loops.length > 1 ? " each time" : ""} -- ${loops.length} turn${loops.length > 1 ? "s" : ""} spent undoing something that came straight back.`);
    }
  }

  // ---- Blocked / failed actions ----
  for (const s of ["L", "R"]) {
    const byFighter = new Map();
    for (const v of turns) {
      const a = v.act[s];
      if (a.kind !== "blocked" && a.kind !== "failed") continue;
      const f = name(fighterAt(v, s));
      if (!byFighter.has(f)) byFighter.set(f, []);
      byFighter.get(f).push(`${a.name} (turn ${v.num}, ${a.kind})`);
    }
    for (const [f, list] of byFighter) if (list.length >= 2) add(null, s, "wasted-actions", `${f}: ${list.length} actions did nothing -- ${list.join("; ")}.`);
  }

  // ---- Long duels where healing cancels the damage ----
  for (const seg of segments) {
    if (seg.turns.length < 8) continue;
    for (const s of ["L", "R"]) {
      const o = other[s];
      if (seg.dealt[s] > 0 && seg.healed[o] >= 0.7 * seg.dealt[s]) {
        add(seg.from, s, "heal-treadmill", `${name(seg.fighter[s])} vs ${name(seg.fighter[o])}, turns ${seg.from}-${seg.to}: dealt ${seg.dealt[s]}, and ${seg.healed[o]} of it (${Math.round(100 * seg.healed[o] / seg.dealt[s])}%) was healed straight back. ${seg.fell.includes(o) ? `It got through in the end.` : `The enemy ended on ${seg.turns[seg.turns.length - 1].post[key[o]].active.hp} HP with ${seg.turns[seg.turns.length - 1].post[key[o]].active.mana} mana.`}`);
      }
    }
  }

  // ---- Send-ins after a faint into a bad matchup ----
  for (let i = 1; i < turns.length; i++) {
    const prevT = turns[i - 1], v = turns[i];
    for (const s of ["L", "R"]) {
      const sent = new RegExp(`^${s} sends in (.+)\\.$`);
      const line = prevT.post.log.find((l) => sent.test(l));
      if (!line) continue;
      const me = fighterAt(v, s), foe = fighterAt(v, other[s]);
      if (!beats(foe.aff, me.aff) || beats(me.aff, foe.aff)) continue;
      const better = v.pre[key[s]].bench.filter((b, j) => j !== v.idx[s] && b.alive && beats(b.aff, foe.aff) && !beats(foe.aff, b.aff)).map(name);
      add(v.num, s, "bad-send-in", `${name(me)} was sent in (roster order) against ${name(foe)}, which beats it.${better.length ? ` ${better.join(" or ")} on the bench would have had the advantage.` : ""}`);
    }
  }

  // ---- Wasted heals and setups ----
  for (const v of turns) for (const s of ["L", "R"]) {
    const a = v.act[s], me = fighterAt(v, s);
    if (a.kind === "heal" && a.name === "Self Heal" && me.hp >= me.maxHp) add(v.num, s, "wasted-heal", `${name(me)} used Self Heal at full HP.`);
    if (a.kind === "setup") {
      const after = turns.slice(turns.indexOf(v) + 1).filter((n) => n.idx[s] === v.idx[s] && turns.indexOf(n) <= turns.indexOf(v) + 3);
      const used = after.some((n) => n.act[s].kind === "attack");
      const fell = v.post[key[s]].bench[v.idx[s]].hp <= 0 || after.some((n) => n.post[key[s]].bench[v.idx[s]].hp <= 0);
      if (!used) add(v.num, s, "wasted-setup", `${name(me)} used ${a.name} but never attacked with it${fell ? " before falling" : ""}.`);
    }
  }
  for (const v of turns) for (const s of ["L", "R"]) {
    const landed = v.lines.find((l) => l.startsWith(`${s}: Heal Other lands`));
    if (!landed) continue;
    const pre = fighterAt(v, s);
    if (pre.hp >= pre.maxHp) add(v.num, s, "wasted-heal", `Heal Other landed on ${name(pre)} at full HP.`);
  }

  const final = record.turns[record.turns.length - 1];
  const standing = (s) => final[key[s]].bench.filter((b) => b.alive).map((b) => `${name(b)} (${b.hp})`);
  const untouched = (s) => final[key[s]].bench.filter((b, j) => !turns.some((v) => v.idx[s] === j)).map(name);
  findings.sort((a, b) => (a.turn || 0) - (b.turn || 0));
  return { sideName, winner: record.winner, turns: turns.length, segments, findings, standing: { L: standing("L"), R: standing("R") }, unused: { L: untouched("L"), R: untouched("R") } };
}

function formatReport(r) {
  const out = [];
  const winner = r.winner === "draw" ? "draw" : `${r.sideName[r.winner]} won`;
  out.push(`${r.sideName.L} vs ${r.sideName.R}: ${winner} in ${r.turns} turns.`);
  for (const s of ["L", "R"]) {
    out.push(`  ${r.sideName[s]} left standing: ${r.standing[s].join(", ") || "none"}${r.unused[s].length ? `; never fought: ${r.unused[s].join(", ")}` : ""}`);
  }
  out.push("", "Matchups:");
  for (const seg of r.segments) {
    const fell = seg.fell.map((s) => name(seg.fighter[s])).join(" and ");
    out.push(`  T${String(seg.from).padStart(2)}-${String(seg.to).padEnd(3)} ${name(seg.fighter.L).padEnd(22)} vs ${name(seg.fighter.R).padEnd(22)} dealt ${String(seg.dealt.L).padStart(5)} / ${String(seg.dealt.R).padEnd(5)} healed ${String(seg.healed.L).padStart(4)} / ${String(seg.healed.R).padEnd(4)}${fell ? ` -> ${fell} fell` : ""}`);
  }
  out.push("", r.findings.length ? "Findings:" : "Findings: none.");
  for (const f of r.findings) out.push(`  ${f.turn ? `T${f.turn}` : "   "} ${r.sideName[f.side]} [${f.kind}] ${f.text}`);
  return out.join("\n");
}

module.exports = { analyzeReplay, formatReport, parseAction, minBasicDamage };

if (require.main === module) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error("usage: node tools/replay_check.js <replay.json> [...]"); process.exit(1); }
  for (const file of files) {
    let record = JSON.parse(fs.readFileSync(file, "utf8"));
    if (record.battle && record.battle.record) record = record.battle.record; // a saved GET /battles/:id response
    console.log(formatReport(analyzeReplay(record)));
    console.log("");
  }
}
