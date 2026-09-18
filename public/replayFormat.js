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

const MULT_EXPLAIN = {
  SAAB: "SAAB (Same Affinity Attack Bonus): +25% for using your own affinity's attack.",
  Class: "Class: the class triangle's 1.25x advantage (Magic beats Melee, Melee beats Ranged, Ranged beats Magic).",
  Affinity: "Affinity: 2x (super effective) or 0.5x (resisted) multiplier.",
  Mystic: "Mystic: the Special's own 1.5x damage bonus.",
};
// Always shown, not just for whichever multipliers happened to apply -- the "100" sitting right
// next to "Power" looks like it could be related to it at a glance, when it's actually a flat
// constant baked into every single hit in the game, completely unrelated to which move is used.
const ALWAYS_EXPLAIN = [
  "The 100 above the line is a constant.",
  "Def: the target's effective Defense.",
];

function buildFormulaHtml(parsed) {
  const { actionName, power, defVal, mults, dmg } = parsed;
  const terms = [
    `<span class="formula-term-label">Move Power</span> <b>${power}</b>`,
    `<span class="formula-frac"><span class="formula-num formula-constant">100</span><span class="formula-den">Def <b>${defVal}</b></span></span>`,
    ...mults.map((m) => `${m.label} <b>${m.value}</b>`),
  ];
  const expr = terms.map((t) => `<span class="formula-term">${t}</span>`).join('<span class="formula-op">&times;</span>')
    + `<span class="formula-op">=</span><span class="formula-result"><b>${dmg}</b> dmg</span>`;
  const legend = [...ALWAYS_EXPLAIN, ...mults.map((m) => MULT_EXPLAIN[m.label]).filter(Boolean)];
  return `<div class="formula-title">${escapeHtml(actionName)}</div><div class="formula-expr">${expr}</div>`
    + `<div class="formula-legend">${legend.map((l) => `<div>${l}</div>`).join("")}</div>`;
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
