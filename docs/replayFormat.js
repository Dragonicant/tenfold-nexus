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

const DAMAGE_LINE_RE = /^([LR]): (.+?): Power ([\d.]+) x 100\/Def\(([\d.]+)\)((?: x [A-Za-z]+ x[\d.]+)*) = (\d+) dmg$/;
function parseDamageLine(line) {
  const m = line.match(DAMAGE_LINE_RE);
  if (!m) return null;
  const [, side, actionName, power, defVal, multsRaw, dmg] = m;
  const mults = [];
  const multRe = /x ([A-Za-z]+) x([\d.]+)/g;
  let mm;
  while ((mm = multRe.exec(multsRaw))) mults.push({ label: mm[1], value: mm[2] });
  return { side, actionName, power, defVal, mults, dmg };
}

// Each entry is keyed to the formula term it explains (data-key in buildFormulaHtml below), so
// hovering either the term or its explanation highlights both -- see initFormulaTooltip.
const MULT_EXPLAIN = {
  SAAB: "SAAB (Same Affinity Attack Bonus): +25% for using your own affinity's attack.",
  Class: "Class: the class triangle's 1.25x advantage (Magic beats Melee, Melee beats Ranged, Ranged beats Magic).",
  Affinity: "Affinity: 2x (super effective) or 0.5x (resisted) multiplier.",
  Mystic: "Mystic: the Special's own 1.5x damage bonus.",
  Level: "Level: the attacker is a higher level than the target -- +1% damage for each level of difference.",
};
// Always shown, not just for whichever multipliers happened to apply -- the "100" sitting right
// next to "Power" looks like it could be related to it at a glance, when it's actually a flat
// constant baked into every single hit in the game, completely unrelated to which move is used.
const ALWAYS_EXPLAIN = [
  { key: "power", text: "Move Power: the attack's Power for this hit." },
  { key: "const", text: "The numerator, 100, is a constant." },
  { key: "def", text: "Def: the target's effective Defense (includes +1% for each level the target has over the attacker)." },
];

function buildFormulaHtml(parsed) {
  const { actionName, power, defVal, mults, dmg } = parsed;
  const terms = [
    `<span class="formula-term-label">Move Power</span> <b>${power}</b>`,
    `<span class="formula-frac"><span class="formula-num formula-constant" data-key="const">100</span><span class="formula-den" data-key="def">Def <b>${defVal}</b></span></span>`,
    ...mults.map((m) => `${m.label} <b>${m.value}</b>`),
  ];
  // Keys line up 1:1 with the legend entries below (power, const, def, then each multiplier's
  // label) -- the fraction's two halves carry their own keys, since they're explained separately.
  const termKeys = ["power", null, ...mults.map((m) => m.label)];
  const expr = terms.map((t, i) => `<span class="formula-term"${termKeys[i] ? ` data-key="${termKeys[i]}"` : ""}>${t}</span>`).join('<span class="formula-op">&times;</span>')
    + `<span class="formula-op">=</span><span class="formula-result"><b>${dmg}</b> dmg</span>`;
  const legend = [...ALWAYS_EXPLAIN, ...mults.map((m) => MULT_EXPLAIN[m.label] && { key: m.label, text: MULT_EXPLAIN[m.label] }).filter(Boolean)];
  return `<div class="formula-title">${escapeHtml(actionName)}</div><div class="formula-expr">${expr}</div>`
    + `<div class="formula-legend">${legend.map((l) => `<div data-key="${l.key}">${l.text}</div>`).join("")}</div>`;
}

// Renders one log line as an HTML string: a real damage line collapses to "Side: Move: N dmg"
// with the damage number as a click target (see initFormulaTooltip); anything else (heals, status
// effects, switches...) renders as plain escaped text, untouched.
function formatLogLine(line) {
  const parsed = parseDamageLine(line);
  if (!parsed) return `<div class="line">${escapeHtml(line)}</div>`;
  return `<div class="line">${escapeHtml(parsed.side)}: ${escapeHtml(parsed.actionName)}: <button type="button" class="dmg-reveal" data-line="${escapeHtml(line)}">${parsed.dmg} dmg</button></div>`;
}

// ---- Tooltip singleton: one #formula-tooltip element per page, positioned next to whichever
// dmg-reveal button was clicked. initFormulaTooltip is idempotent -- safe to call more than once
// (e.g. if a page re-renders its whole shell) since it guards against double-attaching listeners. ----
let __formulaTooltipEl = null;
let __formulaTooltipBtn = null;
let __formulaTooltipInited = false;
function hideFormulaTooltip() {
  if (__formulaTooltipEl) __formulaTooltipEl.style.display = "none";
  __formulaTooltipBtn = null;
}
function showFormulaTooltip(btn) {
  const parsed = parseDamageLine(btn.getAttribute("data-line"));
  if (!parsed || !__formulaTooltipEl) return;
  __formulaTooltipEl.innerHTML = buildFormulaHtml(parsed);
  __formulaTooltipEl.style.display = "block";
  __formulaTooltipBtn = btn;
  const r = btn.getBoundingClientRect();
  const tw = __formulaTooltipEl.offsetWidth, th = __formulaTooltipEl.offsetHeight;
  let left = Math.min(r.left, window.innerWidth - tw - 12);
  let top = r.bottom + 6 + th > window.innerHeight ? r.top - th - 6 : r.bottom + 6;
  __formulaTooltipEl.style.left = `${Math.max(12, left)}px`;
  __formulaTooltipEl.style.top = `${Math.max(12, top)}px`;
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
    const btn = e.target.closest(".dmg-reveal");
    if (btn) {
      e.stopPropagation();
      if (__formulaTooltipEl.style.display === "block" && __formulaTooltipBtn === btn) { hideFormulaTooltip(); return; }
      showFormulaTooltip(btn);
      return;
    }
    if (!e.target.closest("#formula-tooltip")) hideFormulaTooltip();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideFormulaTooltip(); });
  window.addEventListener("resize", hideFormulaTooltip);
}
