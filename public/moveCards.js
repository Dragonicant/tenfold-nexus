// Move cards: ONE renderer for how a move looks, shared by the Guide's Move Compendium and the
// manual-battle / duel move buttons, so the two can never drift apart (the same lesson as
// replayFormat.js). Move data is game/moveCatalog.js's shape -- { key, kind, name, aff, cls,
// manaCost, power, speedMod, priority, hpCost } -- from GET /moves or a battle's legalActions.
// Wording comes from STRINGS.moves; nothing here invents numbers.
//
// Relies on index.html's page globals at call time (el, STRINGS, AFFINITY_COLOR, AFFINITY_LABEL)
// and typechart.js's TC_CLASS_COLOR/WARK_COLOR, the same way tacticsScreen.js relies on el().
// Identical copies live in public/ and docs/ -- change both.

(function injectMoveCardStyles() {
  const style = document.createElement("style");
  style.textContent = `
    .move-card {
      --accent: var(--muted2);
      position: relative; display: flex; flex-direction: column; gap: 5px; text-align: left;
      background: #000; border: 1px solid var(--border); border-left: 3px solid var(--accent);
      border-radius: 8px; padding: 9px 11px 9px 12px; color: var(--text); font: inherit;
      min-width: 0;
    }
    .move-card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
    .move-card-name { font-weight: 600; font-size: 0.9rem; color: var(--text); overflow-wrap: anywhere; }
    .move-card-cost { font-size: 0.74rem; font-weight: 600; color: #7dd3fc; white-space: nowrap; }
    .move-card-cost.hp { color: #fca5a5; }
    .move-card-chips { display: flex; flex-wrap: wrap; gap: 4px; }
    .move-chip {
      font-size: 0.68rem; line-height: 1; padding: 3px 6px; border-radius: 999px;
      background: var(--panel2); border: 1px solid var(--border); color: var(--muted); white-space: nowrap;
    }
    .move-chip.power { color: var(--text); }
    .move-chip.speed-up { color: #86efac; border-color: rgba(134,239,172,0.35); }
    .move-chip.speed-down { color: #fca5a5; border-color: rgba(252,165,165,0.35); }
    .move-chip.priority, .move-chip.special { color: var(--amber); border-color: rgba(251,191,36,0.4); background: var(--amber-dim); }
    .move-card-desc { font-size: 0.78rem; color: var(--muted); line-height: 1.4; }
    .move-card-who { font-size: 0.7rem; color: var(--muted2); line-height: 1.35; }

    /* As a battle button: the whole card is the click target. */
    button.move-card { cursor: pointer; transition: border-color 0.15s, background-color 0.15s, transform 0.1s; }
    button.move-card:hover:not(:disabled) { border-color: var(--accent); background: var(--panel); }
    button.move-card:active:not(:disabled) { transform: translateY(1px); }
    button.move-card:focus-visible { outline: 2px solid var(--amber); outline-offset: 2px; }
    button.move-card:disabled { cursor: not-allowed; opacity: 0.45; }
    button.move-card:disabled .move-card-cost { color: #fca5a5; }
    .move-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(190px, 100%), 1fr)); gap: 8px; }

    /* Compendium controls */
    .move-compendium { margin-top: 10px; }
    .move-filter-row { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 10px; }
    .move-filter {
      font: inherit; font-size: 0.74rem; padding: 4px 10px; border-radius: 999px; cursor: pointer;
      background: none; border: 1px solid var(--border); color: var(--muted);
    }
    .move-filter:hover { color: var(--text); }
    .move-filter.active { color: var(--amber); border-color: var(--amber); background: var(--amber-dim); }
    .move-search { margin-bottom: 4px; }
    .move-group-label { font-size: 0.7rem; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; color: var(--muted2); margin: 14px 0 6px; }
  `;
  document.head.appendChild(style);
})();

const MOVE_KIND_ORDER = ["basic", "signature", "class", "generic", "special"];

// The card's left-edge color: affinity for basics/signatures, class for class abilities, gold for
// Specials, neutral for the generic pool everyone shares.
function moveAccentColor(m) {
  if (m.aff) return AFFINITY_COLOR[m.aff];
  if (m.kind === "class") return m.cls === "Wark" ? WARK_COLOR : TC_CLASS_COLOR[m.cls];
  if (m.kind === "special") return "var(--amber)";
  return "var(--muted2)";
}

function moveCopy(m) {
  return STRINGS.moves.descriptions[m.key] || { short: "", long: "" };
}

// The stat pills under a move's name. Mana/HP cost sits in the header instead, so it's readable
// at a glance mid-fight.
function moveStatChips(m) {
  const S = STRINGS.moves.stat;
  const chips = [];
  if (m.kind === "special") chips.push({ text: STRINGS.moves.kindSingular.special, cls: "special" });
  if (m.priority) chips.push({ text: S.priority, cls: "priority" });
  if (m.power) chips.push({ text: S.power(m.power), cls: "power" });
  if (m.speedMod) chips.push({ text: S.speed(m.speedMod), cls: m.speedMod > 0 ? "speed-up" : "speed-down" });
  if (m.kind === "special") chips.push({ text: S.oncePerBattle, cls: "" });
  return chips;
}

function moveCostLabel(m) {
  if (m.hpCost) return { text: STRINGS.moves.stat.hpCost(m.hpCost), hp: true };
  return { text: m.manaCost ? STRINGS.moves.stat.mana(m.manaCost) : STRINGS.moves.stat.free, hp: false };
}

function moveWhoCanUse(m) {
  const W = STRINGS.moves.whoCanUse;
  const affLabel = m.aff ? AFFINITY_LABEL[m.aff] : "";
  if (m.kind === "basic") return m.aff === "Wark" ? W.basicSolo(affLabel) : W.basic(affLabel, m.cls);
  if (m.kind === "signature") return W.signature(affLabel);
  if (m.kind === "class") return W.class(m.cls);
  return W[m.kind] || "";
}

// One move card. `button: true` renders a clickable <button> (battle), otherwise a static card
// (compendium). `detail` swaps the short battle line for the full description + who-can-use line.
function moveCard(m, { button = false, detail = false, disabled = false, onClick = null } = {}) {
  const copy = moveCopy(m);
  const cost = moveCostLabel(m);
  const chips = moveStatChips(m);
  const children = [
    el("div", { class: "move-card-head" }, [
      el("span", { class: "move-card-name" }, m.name),
      el("span", { class: `move-card-cost${cost.hp ? " hp" : ""}` }, cost.text),
    ]),
    chips.length ? el("div", { class: "move-card-chips" }, chips.map((c) => el("span", { class: `move-chip ${c.cls}` }, c.text))) : null,
    el("div", { class: "move-card-desc" }, detail ? copy.long : copy.short),
    detail ? el("div", { class: "move-card-who" }, moveWhoCanUse(m)) : null,
  ];
  // A disabled button keeps showing its cost (turned red by the CSS) so you can see how short you
  // are; the reason goes in the tooltip.
  const title = disabled ? `${STRINGS.moves.notEnoughMana} — ${copy.long}` : copy.long;
  const card = el(button ? "button" : "div", button ? { type: "button", class: "move-card", title } : { class: "move-card" }, children);
  card.style.setProperty("--accent", moveAccentColor(m));
  if (button) {
    card.disabled = disabled;
    if (onClick) card.addEventListener("click", onClick);
  }
  return card;
}

// The Guide's Move Compendium: slot filter pills + a search box over every move's name and
// wording, grouped by slot. `loadMoves` is an async () => moves[] (GET /moves in either build).
function moveCompendium(loadMoves) {
  const box = el("div", { class: "move-compendium" }, [el("p", { class: "hint" }, STRINGS.moves.loading)]);
  let moves = [], kindFilter = null, query = "";
  const results = el("div", {});
  const filterRow = el("div", { class: "move-filter-row" });
  const search = el("input", { type: "text", class: "move-search", placeholder: STRINGS.moves.searchPlaceholder, autocomplete: "off" });

  function matches(m) {
    if (kindFilter && m.kind !== kindFilter) return false;
    if (!query) return true;
    const copy = moveCopy(m);
    const haystack = [m.name, copy.short, copy.long, m.aff ? AFFINITY_LABEL[m.aff] : "", m.cls || ""].join(" ").toLowerCase();
    return haystack.includes(query);
  }
  function renderFilters() {
    filterRow.innerHTML = "";
    for (const kind of [null, ...MOVE_KIND_ORDER]) {
      const b = el("button", { type: "button", class: `move-filter${kindFilter === kind ? " active" : ""}` }, kind ? STRINGS.moves.kindLabels[kind] : STRINGS.moves.filterAll);
      b.addEventListener("click", () => { kindFilter = kind; renderFilters(); renderResults(); });
      filterRow.appendChild(b);
    }
  }
  function renderResults() {
    results.innerHTML = "";
    const shown = moves.filter(matches);
    if (!shown.length) { results.appendChild(el("p", { class: "empty-note" }, STRINGS.moves.noMatches)); return; }
    for (const kind of MOVE_KIND_ORDER) {
      const group = shown.filter((m) => m.kind === kind);
      if (!group.length) continue;
      results.appendChild(el("div", { class: "move-group-label" }, STRINGS.moves.kindLabels[kind]));
      results.appendChild(el("div", { class: "move-grid" }, group.map((m) => moveCard(m, { detail: true }))));
    }
  }
  search.addEventListener("input", () => { query = search.value.trim().toLowerCase(); renderResults(); });

  Promise.resolve().then(loadMoves).then((list) => {
    moves = list;
    box.innerHTML = "";
    box.appendChild(el("p", { class: "hint" }, STRINGS.moves.compendiumIntro));
    box.appendChild(search);
    box.appendChild(filterRow);
    box.appendChild(results);
    renderFilters();
    renderResults();
  }).catch(() => {
    box.innerHTML = "";
    box.appendChild(el("p", { class: "empty-note" }, STRINGS.moves.loadError));
  });
  return box;
}
