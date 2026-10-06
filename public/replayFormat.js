// ---------------------------------------------------------------------------------------------
// Shared battle-log formatting: collapses a damage line from the engine (see resolveAttack in
// harness.js) down to "Side: Move: N dmg" with the full formula one click away, instead of
// showing the whole raw expression inline on every single line. Used by BOTH
// battle-replay-viewer.html's full interactive viewer AND index.html's inline "while you were
// away" auto-replay (see ladder-streak-system-spec.md) -- this file is the one place this logic
// lives, specifically so the two views can't quietly drift apart the way they once did (the
// inline auto-replay shipped with a stripped-down copy that dropped the formula reveal and turn
// counter entirely -- this file is the fix, not just for that one bug but for the shape of bug).
//
// Any page using this must also provide a `#formula-tooltip` element and call
// initFormulaTooltip() once.
// ---------------------------------------------------------------------------------------------

// Hidden-information rule for replays, same as live manual battles: an opponent bench fighter that
// hasn't been sent out yet (as of that step) is known by CLASS only -- not its affinity, so no
// name, no affinity color. Marks such entries `hidden: true`; once a fighter has been active at
// any earlier-or-current step it stays revealed for every later step ("once shown, always
// shown"). Both replay views run their flattened steps through this, and render hidden entries
// with STRINGS.manualBattle.unknownFighter(cls).
function withHiddenOpponentBench(steps) {
  const revealed = [];
  return steps.map((s) => {
    s.right.bench.forEach((b, i) => { if (b.isActive) revealed[i] = true; });
    return { ...s, right: { ...s.right, bench: s.right.bench.map((b, i) => (revealed[i] ? b : { ...b, hidden: true })) } };
  });
}

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// "Power 120 (base 100, First strike x1.2, Power Boots x1.1)" -- the parenthetical is present only
// when something adjusted the move's base Power (see resolveAttack's powerNotes in harness.js).
const DAMAGE_LINE_RE = /^([LR]): (.+?): Power ([\d.]+)(?: \(base ([\d.]+), ([^)]*)\))? x 100\/Def\(([\d.]+)\)((?: x [A-Za-z]+ x[\d.]+)*) = (\d+) dmg$/;
function parseDamageLine(line) {
  const m = line.match(DAMAGE_LINE_RE);
  if (!m) return null;
  const [, side, actionName, power, basePower, powerNotesRaw, defVal, multsRaw, dmg] = m;
  const mults = [];
  const multRe = /x ([A-Za-z]+) x([\d.]+)/g;
  let mm;
  while ((mm = multRe.exec(multsRaw))) mults.push({ label: mm[1], value: mm[2] });
  const powerNotes = powerNotesRaw ? powerNotesRaw.split(", ") : [];
  return { side, actionName, power, basePower: basePower || power, powerNotes, defVal, mults, dmg };
}

// Each entry is keyed to the formula term it explains (data-key in buildFormulaHtml below), so
// hovering either the term or its explanation highlights both -- see initFormulaTooltip.
const MULT_EXPLAIN = {
  SAAB: "SAAB (Same Affinity Attack Bonus): +25% for using your own affinity's attack.",
  Class: "Class: the class triangle's 1.25x advantage (Magic beats Melee, Melee beats Ranged, Ranged beats Magic).",
  Affinity: "Affinity: the super-effective or resisted multiplier (x1.5 / x0.75; battles fought before the change used x2 / x0.5).",
  Mystic: "Mystic: the Special's own 1.5x damage bonus.",
  Level: "Level: the attacker is a higher level than the target -- +1% damage for each level of difference.",
};
// Always shown, not just for whichever multipliers happened to apply -- the "100" sitting right
// next to "Power" looks like it could be related to it at a glance, when it's actually a flat
// constant baked into every single hit in the game, completely unrelated to which move is used.
//
// DAMAGE_SCALE is the flat 2.0 resolveAttack (harness.js) multiplies every hit by. The engine's log
// line leaves it out, so it's added back here -- without it the displayed terms didn't multiply out
// to the displayed damage. tests/tests.js recomputes real engine hits from these terms to keep it so.
const DAMAGE_SCALE = 2;
const ALWAYS_EXPLAIN = [
  { key: "scale", text: `The leading ${DAMAGE_SCALE} is a constant: every hit in the game is doubled.` },
  { key: "power", text: "Move Power: the attack's Power for this hit." },
  { key: "const", text: "The numerator, 100, is a constant." },
  { key: "def", text: "Def: the target's effective Defense (includes +1% for each level the target has over the attacker)." },
];

function buildFormulaHtml(parsed) {
  const { actionName, power, defVal, mults, dmg } = parsed;
  const terms = [
    `<span class="formula-constant">${DAMAGE_SCALE}</span>`,
    `<span class="formula-term-label">Move Power</span> <b>${power}</b>`,
    `<span class="formula-frac"><span class="formula-num formula-constant" data-key="const">100</span><span class="formula-den" data-key="def">Def <b>${defVal}</b></span></span>`,
    ...mults.map((m) => `${m.label} <b>${m.value}</b>`),
  ];
  // Keys line up 1:1 with the legend entries below (scale, power, const, def, then each
  // multiplier's label) -- the fraction's two halves carry their own keys, since they're explained separately.
  const termKeys = ["scale", "power", null, ...mults.map((m) => m.label)];
  const expr = terms.map((t, i) => `<span class="formula-term"${termKeys[i] ? ` data-key="${termKeys[i]}"` : ""}>${t}</span>`).join('<span class="formula-op">&times;</span>')
    + `<span class="formula-op">=</span><span class="formula-result"><b>${dmg}</b> dmg</span>`;
  // When something adjusted the move's base Power, say what -- otherwise e.g. a first-strike bonus
  // is indistinguishable from boots.
  const powerLegend = parsed.powerNotes.length
    ? { key: "power", text: `Move Power: base <b>${escapeHtml(parsed.basePower)}</b>, then ${parsed.powerNotes.map((n) => `<b>${escapeHtml(n)}</b>`).join(", ")} -- all folded into this hit's Power.` }
    : ALWAYS_EXPLAIN.find((l) => l.key === "power");
  const legend = [...ALWAYS_EXPLAIN.map((l) => (l.key === "power" ? powerLegend : l)), ...mults.map((m) => MULT_EXPLAIN[m.label] && { key: m.label, text: MULT_EXPLAIN[m.label] }).filter(Boolean)];
  return `<div class="formula-title">${escapeHtml(actionName)}</div><div class="formula-expr">${expr}</div>`
    + `<div class="formula-legend">${legend.map((l) => `<div data-key="${l.key}">${l.text}</div>`).join("")}</div>`;
}

// Renders one log line as an HTML string: a real damage line collapses to "Side: Move: N dmg"
// with the damage number as a click target (see initFormulaTooltip); anything else (heals, status
// effects, switches...) renders as plain escaped text, untouched.
//
// The engine names sides by their internal codes ("L: Water Basic: ...", "...lands at the end of
// L's next turn."). `names` ({ L, R }) swaps in who they actually are for display -- the player's
// account name and the opponent's (a duel) or "Opponent" (PvE); see replayLogNames. Without it the
// raw codes show. data-line keeps the raw line, since the formula tooltip parses it.
function sideLabel(side, names) { return (names && names[side]) || side; }
function nameSides(text, names) {
  if (!names) return text;
  return text.replace(/^([LR]): /, (_, s) => `${sideLabel(s, names)}: `).replace(/^([LR]) (?=switches to|sends in)/, (_, s) => `${sideLabel(s, names)} `).replace(/\b([LR])'s\b/g, (_, s) => `${sideLabel(s, names)}'s`);
}
function formatLogLine(line, names) {
  const parsed = parseDamageLine(line);
  if (!parsed) return `<div class="line">${escapeHtml(nameSides(line, names))}</div>`;
  return `<div class="line">${escapeHtml(sideLabel(parsed.side, names))}: ${escapeHtml(parsed.actionName)}: <button type="button" class="dmg-reveal" data-line="${escapeHtml(line)}">${parsed.dmg} dmg</button></div>`;
}
// The names every replay view uses for a battle's two sides: the player's own name on the left,
// and on the right the opponent's real name in a duel (isPvp) -- PvE opponents are stored under
// labels like "Campaign T1 L4", which read badly as a speaker, so they're just "Opponent".
function replayLogNames(leftName, rightName, isPvp) {
  return { L: leftName || "L", R: isPvp && rightName ? rightName : STRINGS.manualBattle.opponentLabel };
}

// Status chips, shared by every place a fighter's statuses show (the replay viewer, the inline
// auto-replay, manual battles and duels). Volatile statuses (clear on switch-out) get a dashed
// outline; ones that survive a switch a solid outline (a pin for the Cleanse-only debuffs); buffs are
// green. Mirrors STATUS_FLAGS' {lasts, buff} in game/battleEngine.js -- tests/tests.js checks they agree.
const STATUS_META = {
  Frozen: { lasts: "cleanse" }, Stunned: { lasts: "cleanse" }, Toxin: { lasts: "cleanse" },
  Chilled: { lasts: "switch" }, Slowed: { lasts: "switch" }, Hamstrung: { lasts: "switch" }, Grappled: { lasts: "switch" },
  Burning: { lasts: "switch" },
  Haste: { lasts: "switch", buff: true }, Berserk: { lasts: "switch", buff: true }, Fierce: { lasts: "switch", buff: true },
  Insanity: { lasts: "switch", buff: true }, Toughen: { lasts: "switch", buff: true }, Invincible: { lasts: "switch", buff: true },
  Braced: { lasts: "switch", buff: true }, Mystic: { lasts: "switch", buff: true }, Vampirism: { lasts: "switch", buff: true },
};
function statusChipHtml(label) {
  const meta = STATUS_META[label] || { lasts: "switch" };
  const persists = meta.lasts !== "switch";
  const title = STRINGS.replay.statusEffectTitle[label] || label;
  return `<span class="status-chip ${persists ? "persists" : "volatile"}${meta.buff ? " buff" : ""}" title="${escapeHtml(title)}">`
    + `${meta.lasts === "cleanse" ? '<span class="status-pin" aria-hidden="true">📌</span>' : ""}${escapeHtml(label)}</span>`;
}

// A second, "static" flavor of the same term/legend/highlight display -- for explaining a GENERAL
// mechanic (e.g. the Guide's Speed formula) rather than one resolved hit's real numbers, so there's
// no log line to parse. `def` is pre-built by the caller: { title, terms: [{key, text}], legend:
// [{key, text}] }. Every real value quoted in a def's legend must trace back to game/harness.js
// (same rule DESIGN.md's guide numbers already follow) -- see STATIC_FORMULAS below.
function buildStaticFormulaHtml(def) {
  const expr = def.terms.map((t) => `<span class="formula-term" data-key="${t.key}">${t.text}</span>`).join('<span class="formula-op">+</span>');
  return `<div class="formula-title">${escapeHtml(def.title)}</div><div class="formula-expr">${expr}</div>`
    + `<div class="formula-legend">${def.legend.map((l) => `<div data-key="${l.key}">${l.text}</div>`).join("")}</div>`;
}

// Speed for the turn (see computeTurnSpeed/getStatusSpeedMod in harness.js): status effects +
// boots + whatever the chosen move itself nudges this turn. All three additive, no multipliers.
const STATIC_FORMULAS = {
  speed: {
    title: "Speed for the turn",
    terms: [
      { key: "status", text: '<span class="formula-term-label">Status Effects</span>' },
      { key: "boots", text: '<span class="formula-term-label">Boots</span>' },
      { key: "move", text: '<span class="formula-term-label">Move</span>' },
    ],
    legend: [
      { key: "status", text: "Status Effects: whichever are currently active, all added together -- Haste <b>+3</b>, Slow <b>-3</b>, Frozen <b>-3</b>, Stunned <b>-3</b>, Insanity <b>+3</b>." },
      { key: "boots", text: "Boots: Fast <b>+3</b>, Power <b>+0</b>, Tank <b>-3</b>." },
      { key: "move", text: "Move: only a handful of basics carry their own fixed nudge this turn (e.g. Bow <b>+2</b>, Water <b>+1</b>, Heavy Crossbow <b>-2</b>, Smash <b>-3</b>) -- everything else is <b>+0</b>. A few non-basic moves apply their own fixed penalty the same way (Impale <b>-1</b>, Nature's Callus/Riposte <b>-9</b>)." },
    ],
  },
};

// ---- Tooltip singleton: one #formula-tooltip element per page, positioned next to whichever
// dmg-reveal/formula-reveal button was clicked. initFormulaTooltip is idempotent -- safe to call
// more than once (e.g. if a page re-renders its whole shell) since it guards against double-
// attaching listeners. ----
let __formulaTooltipEl = null;
let __formulaTooltipBtn = null;
let __formulaTooltipInited = false;
function hideFormulaTooltip() {
  if (__formulaTooltipEl) __formulaTooltipEl.style.display = "none";
  __formulaTooltipBtn = null;
}
function positionFormulaTooltip(btn) {
  __formulaTooltipEl.style.display = "block";
  __formulaTooltipBtn = btn;
  const r = btn.getBoundingClientRect();
  const tw = __formulaTooltipEl.offsetWidth, th = __formulaTooltipEl.offsetHeight;
  let left = Math.min(r.left, window.innerWidth - tw - 12);
  let top = r.bottom + 6 + th > window.innerHeight ? r.top - th - 6 : r.bottom + 6;
  __formulaTooltipEl.style.left = `${Math.max(12, left)}px`;
  __formulaTooltipEl.style.top = `${Math.max(12, top)}px`;
}
function showFormulaTooltip(btn) {
  const parsed = parseDamageLine(btn.getAttribute("data-line"));
  if (!parsed || !__formulaTooltipEl) return;
  __formulaTooltipEl.innerHTML = buildFormulaHtml(parsed);
  positionFormulaTooltip(btn);
}
function showStaticFormulaTooltip(btn) {
  const def = STATIC_FORMULAS[btn.getAttribute("data-formula")];
  if (!def || !__formulaTooltipEl) return;
  __formulaTooltipEl.innerHTML = buildStaticFormulaHtml(def);
  positionFormulaTooltip(btn);
}
function initFormulaTooltip(tooltipEl) {
  __formulaTooltipEl = tooltipEl;
  if (__formulaTooltipInited) return;
  __formulaTooltipInited = true;
  // Injected here (not per-page CSS) so index.html and battle-replay-viewer.html both get it.
  const hlStyle = document.createElement("style");
  hlStyle.textContent = "#formula-tooltip .formula-hl { background: rgba(251,191,36,0.22); outline: 1px solid rgba(251,191,36,0.6); border-radius: 3px; }";
  document.head.appendChild(hlStyle);
  // Hovering a term or its explanation highlights the matching pair (same data-key).
  const setHighlight = (e, on) => {
    const target = e.target.closest && e.target.closest("[data-key]");
    if (!target || !__formulaTooltipEl.contains(target)) return;
    __formulaTooltipEl.querySelectorAll('[data-key="' + target.getAttribute("data-key") + '"]').forEach((n) => n.classList.toggle("formula-hl", on));
  };
  document.addEventListener("mouseover", (e) => setHighlight(e, true));
  document.addEventListener("mouseout", (e) => setHighlight(e, false));
  document.addEventListener("click", (e) => {
    const dmgBtn = e.target.closest(".dmg-reveal");
    if (dmgBtn) {
      e.stopPropagation();
      if (__formulaTooltipEl.style.display === "block" && __formulaTooltipBtn === dmgBtn) { hideFormulaTooltip(); return; }
      showFormulaTooltip(dmgBtn);
      return;
    }
    const staticBtn = e.target.closest(".formula-reveal");
    if (staticBtn) {
      e.stopPropagation();
      if (__formulaTooltipEl.style.display === "block" && __formulaTooltipBtn === staticBtn) { hideFormulaTooltip(); return; }
      showStaticFormulaTooltip(staticBtn);
      return;
    }
    if (!e.target.closest("#formula-tooltip")) hideFormulaTooltip();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideFormulaTooltip(); });
  window.addEventListener("resize", hideFormulaTooltip);
}
