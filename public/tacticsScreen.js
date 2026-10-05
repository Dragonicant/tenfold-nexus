// ---------------------------------------------------------------------------------------------
// The Tactics screen (see tactics-screen-design-spec.md): a Scratch-styled block palette, rule
// canvas and roster rail. It owns no game rules: what's unlockable, what a rule
// may contain and what things cost all come from game/tactics.js via the /tactics/catalog and
// /characters/:id/tactics routes.
//
// The host page injects everything environment-specific through `deps`, so this file needs no
// globals besides STRINGS (passed in too, for the same reason):
//   api(path, opts)          -> parsed JSON, throws Error(message)
//   el(tag, props, kids)     -> DOM helper from index.html
//   STRINGS                  -> the strings.js object
//   getRoster()              -> current state.roster
//   affinityColor(aff)       -> hex color for a character's affinity
//   renderAvatar(character)  -> DOM node (the affinity badge icon)
//   fetchAbilityOptions(cls, aff) -> Promise of the /ability-options payload
//   onBack()                 -> leave the screen
//   onCoinsChanged()         -> called after a purchase so the host can refresh its own header
// ---------------------------------------------------------------------------------------------
(function (root) {
  const MIN_TACTICS_LEVEL = 11; // mirrors index.js / game/tactics.js: same gate as Slot 2 (Signature)
  // Mirrors game/tiers.js KIT_UNLOCK_LEVELS: the level each kit slot opens at. A rule pointing at a slot the
  // fighter can't use yet (or has left empty) is skipped in battle, so the canvas flags it.
  const KIT_UNLOCK_LEVELS = { slot2: 11, slot3: 21, slot4: 31, special: 41 };

  // Category -> block colors, straight from the spec's design tokens. The spec only names HP and
  // Affinity conditions and attack/ability actions; mana + status conditions and the switch action
  // needed a home too, so "state" (blue) and "swap" (violet) are additions in the same style.
  const COND_CATEGORY = {
    self_hp_below: "hp", enemy_hp_below: "hp",
    enemy_affinity_is: "affinity", enemy_class_is: "affinity",
    self_mana_available: "state", enemy_status_present: "state", self_status_present: "state",
  };
  const ACTION_CATEGORY = { slot1: "ability", slot2: "attack", special: "attack", slot3: "ability", slot4: "ability", switch: "swap" };
  const COLORS = {
    hp: ["#a83f2e", "#7a2e26"], affinity: ["#b0429c", "#7a2e6b"], state: ["#3f7fbf", "#2c5a8c"],
    attack: ["#e0654f", "#a83f2e"], ability: ["#4fb8b0", "#2d7d76"], swap: ["#8b6fd6", "#5f47a3"],
  };

  // Icons are local to this module (stroke style, ~2.4px at 24px viewBox per the spec) rather than
  // added to the host page's ICONS table, so the file stays droppable into either build as-is.
  const SVG = {
    back: '<polyline points="15 18 9 12 15 6"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    coin: '<circle cx="12" cy="12" r="8"/><line x1="12" y1="8" x2="12" y2="16"/>',
    up: '<polyline points="6 15 12 9 18 15"/>',
    down: '<polyline points="6 9 12 15 18 9"/>',
    x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  };
  function svg(name, size = 16) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SVG[name]}</svg>`;
  }

  const CSS = `
  .tx-screen { --tx-bg:#0a0a0a; --tx-panel:#171717; --tx-border:#404040; --tx-muted:#a3a3a3; --tx-locked:#6b6b6b;
    --tx-accent:#a78bfa; --tx-gold:#fbbf24; --tx-gold-soft:#fde68a; --tx-swatch-locked:#3a3a3a;
    color:#e5e5e5; background:var(--tx-bg); border-radius:10px; padding:18px; height:100%; overflow:auto;
    font-size:14px; }
  .tx-screen button { font:inherit; color:inherit; cursor:pointer; }
  .tx-screen button:focus-visible, .tx-screen select:focus-visible, .tx-screen input:focus-visible { outline:2px solid var(--tx-accent); outline-offset:2px; }
  .tx-teams { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-bottom:16px; }
  .tx-teams-label { font-size:11px; font-weight:700; letter-spacing:.1em; text-transform:uppercase; color:var(--tx-muted, #9a9a9a); margin-right:4px; }
  .tx-team { display:inline-flex; align-items:center; gap:6px; }
  .tx-team .tx-btn.tx-team-main { display:flex; flex-direction:column; align-items:flex-start; line-height:1.15; }
  .tx-team .tx-btn.active { border-color:var(--tx-accent); box-shadow:3px 3px 0 var(--tx-accent); }
  .tx-team-sub { font-size:11px; font-weight:500; opacity:.75; }
  .tx-team input { min-width:0; width:130px; }
  .tx-header { display:flex; align-items:center; gap:14px; margin-bottom:18px; }
  .tx-back { background:var(--tx-panel); border:2px solid var(--tx-border); border-radius:8px; width:38px; height:38px; display:flex; align-items:center; justify-content:center; box-shadow:3px 3px 0 rgba(0,0,0,.4); }
  .tx-title { font-size:26px; font-weight:800; letter-spacing:.08em; color:var(--tx-accent); line-height:1; }
  .tx-subtitle { color:var(--tx-muted); font-size:13px; margin-top:4px; }
  .tx-coins { margin-left:auto; display:flex; align-items:center; gap:6px; background:var(--tx-panel); border:2px solid var(--tx-border); border-radius:999px; padding:6px 14px; color:var(--tx-gold); font-weight:700; box-shadow:3px 3px 0 rgba(0,0,0,.4); }
  .tx-grid { display:grid; grid-template-columns:296px 1fr 128px; gap:22px; align-items:start; }
  .tx-screen { container-type:inline-size; }
  .tx-palette { grid-area:palette; } .tx-canvas { grid-area:canvas; } .tx-rail { grid-area:rail; }
  .tx-grid { grid-template-areas:"palette canvas rail"; }
  /* The dashboard's center pane can be narrow (sidebars open), so collapse on the pane's own width, not the viewport's. */
  @container (max-width: 820px) {
    .tx-grid { grid-template-columns:1fr; grid-template-areas:"rail" "canvas" "palette"; }
    .tx-rail { flex-direction:row !important; overflow-x:auto; padding-bottom:6px; }
  }
  .tx-panel { background:var(--tx-panel); border:2px solid var(--tx-border); border-radius:10px; padding:14px; }
  .tx-section-title { font-size:12px; font-weight:800; letter-spacing:.12em; text-transform:uppercase; color:var(--tx-muted); margin:4px 0 8px; }
  .tx-section-title:not(:first-child) { margin-top:16px; }
  .tx-row { display:flex; align-items:center; gap:10px; width:100%; text-align:left; background:transparent; border:2px solid transparent; border-radius:8px; padding:6px; margin-bottom:4px; }
  .tx-row:hover { background:#202020; border-color:var(--tx-border); }
  .tx-row.confirming { background:#202020; border-color:var(--tx-gold); }
  .tx-swatch { flex:none; width:34px; height:30px; box-shadow:3px 3px 0 rgba(0,0,0,.35); }
  .tx-swatch.rect { border-radius:6px; border:2px solid; }
  .tx-hex { clip-path:polygon(9% 50%, 22% 6%, 78% 6%, 91% 50%, 78% 94%, 22% 94%); }
  .tx-hex-outer { padding:3px; display:inline-block; filter:drop-shadow(3px 3px 0 rgba(0,0,0,.4)); }
  .tx-hex-inner { padding:4px 22px; font-weight:700; white-space:nowrap; }
  .tx-row-label { flex:1; min-width:0; font-weight:600; }
  .tx-row-sub { display:block; color:var(--tx-muted); font-size:12px; font-weight:500; }
  .tx-row.locked .tx-row-label { color:var(--tx-locked); }
  .tx-row.locked .tx-swatch { background:var(--tx-swatch-locked) !important; border-color:var(--tx-border) !important; }
  .tx-price { display:flex; align-items:center; gap:4px; color:var(--tx-gold-soft); font-weight:700; font-size:13px; }
  .tx-confirm { display:flex; gap:6px; margin:-2px 0 8px; padding:8px; background:#1f1a0d; border:2px solid var(--tx-gold); border-radius:8px; align-items:center; flex-wrap:wrap; }
  .tx-confirm span { flex:1; min-width:120px; color:var(--tx-gold-soft); }
  .tx-btn { background:#262626; border:2px solid var(--tx-border); border-radius:7px; padding:5px 12px; font-weight:700; box-shadow:3px 3px 0 rgba(0,0,0,.4); }
  .tx-btn.primary { background:var(--tx-accent); border-color:#7c5fe0; color:#0a0a0a; }
  .tx-btn.gold { background:var(--tx-gold); border-color:#b7860b; color:#0a0a0a; }
  .tx-btn:disabled { opacity:.45; cursor:not-allowed; box-shadow:none; }
  .tx-btn.small { padding:2px 7px; box-shadow:2px 2px 0 rgba(0,0,0,.4); }
  .tx-error { color:#f87171; font-size:13px; margin-top:8px; }
  .tx-note { color:var(--tx-muted); font-size:13px; }
  .tx-ok { color:#86efac; font-size:13px; }

  .tx-canvas { display:flex; flex-direction:column; gap:14px; min-width:0; }
  .tx-hat { background:var(--tx-accent); color:#0a0a0a; font-weight:800; padding:10px 18px; border-radius:18px 18px 6px 6px; align-self:flex-start; box-shadow:4px 4px 0 rgba(0,0,0,.4); }
  .tx-lineup-note { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin:-6px 0 14px; padding:8px 12px; border:1px solid var(--tx-gold); border-radius:8px; background:rgba(251,191,36,.08); color:var(--tx-gold-soft); font-size:12px; }
  .tx-hat-row { display:flex; justify-content:space-between; align-items:flex-end; gap:12px; flex-wrap:wrap; }
  .tx-matchups { text-align:right; font-size:12px; line-height:1.5; color:var(--tx-muted); }
  .tx-matchup-label { margin-right:6px; text-transform:uppercase; letter-spacing:.06em; font-size:10px; font-weight:700; }
  .tx-aff { font-weight:700; }
  .tx-rule { box-shadow:4px 4px 0 rgba(0,0,0,.4); border-radius:10px; overflow:hidden; }
  .tx-rule-head, .tx-rule-mouth, .tx-rule-foot { background:#caa23a; border:3px solid #93701f; }
  .tx-rule-head { display:flex; align-items:center; gap:10px; flex-wrap:wrap; border-bottom:none; border-radius:10px 10px 0 0; padding:8px 12px; }
  .tx-rule-mouth { display:flex; align-items:center; gap:10px; flex-wrap:wrap; background:#8d6f1d; border-top:none; border-bottom:none; padding:10px 12px 10px 44px; }
  .tx-rule-foot { height:14px; border-top:none; border-radius:0 0 10px 10px; }
  .tx-tag { background:rgba(0,0,0,.28); color:#fff4c7; font-size:11px; font-weight:800; letter-spacing:.1em; padding:2px 8px; border-radius:6px; }
  .tx-keyword { font-weight:800; color:#2a1f00; letter-spacing:.06em; }
  .tx-rule-mouth .tx-keyword { color:#fff4c7; }
  .tx-rule-tools { margin-left:auto; display:flex; gap:4px; }
  .tx-chip { border:3px solid; border-radius:8px; padding:4px 14px; font-weight:700; color:#fff; box-shadow:3px 3px 0 rgba(0,0,0,.4); }
  .tx-chip.empty, .tx-hex-inner.empty { background:#2a2a2a; color:var(--tx-muted); border-style:dashed; font-style:italic; }
  .tx-chip.editing { outline:2px solid #fff; outline-offset:2px; }
  .tx-chip.unavailable { opacity:.55; border-style:dashed; }
  .tx-unavailable { color:#f0b429; font-size:.85em; font-weight:700; margin-left:10px; }
  .tx-conds { display:inline-flex; flex-wrap:wrap; align-items:center; gap:6px; }
  .tx-leaf.editing .tx-hex-outer { outline:2px solid #fff; outline-offset:2px; }
  .tx-join { background:#1f1f1f; border:1px solid #555; color:#fbbf24; font-weight:700; font-size:0.68rem; letter-spacing:0.06em; padding:2px 7px; border-radius:4px; cursor:pointer; width:auto; margin:0; }
  .tx-join:hover { border-color:#fbbf24; }
  .tx-addcond { padding:2px 8px !important; }
  .tx-not { display:inline-flex; align-items:center; gap:4px; font-size:0.78rem; color:#e5e5e5; cursor:pointer; }
  .tx-editor { display:flex; flex-wrap:wrap; align-items:center; gap:8px; background:var(--tx-panel); border:2px solid var(--tx-accent); border-radius:8px; padding:8px 10px; margin-top:-6px; }
  .tx-editor select, .tx-editor input { background:#0a0a0a; color:#e5e5e5; border:2px solid var(--tx-border); border-radius:6px; padding:4px 8px; font:inherit; }
  .tx-editor input[type=number] { width:70px; }
  .tx-locked-slot { display:flex; align-items:center; gap:10px; width:100%; text-align:left; background:transparent; border:3px dashed var(--tx-border); border-radius:10px; padding:14px; color:var(--tx-locked); }
  .tx-locked-slot:hover { border-color:var(--tx-gold); }
  .tx-locked-slot .tx-price { margin-left:auto; }
  .tx-fallback { background:#1c1710; border:3px dashed #6b5220; border-radius:10px; padding:10px 14px; display:flex; align-items:center; gap:10px; flex-wrap:wrap; box-shadow:4px 4px 0 rgba(0,0,0,.4); }
  .tx-fallback.configurable { border-style:solid; }
  .tx-fallback-title { font-weight:800; color:var(--tx-gold-soft); letter-spacing:.06em; }
  .tx-savebar { display:flex; align-items:center; gap:12px; flex-wrap:wrap; }

  .tx-rail { display:flex; flex-direction:column; gap:12px; }
  .tx-avatar { display:flex; flex-direction:column; align-items:center; gap:4px; background:var(--tx-panel); border:3px solid var(--tx-border); border-radius:12px; padding:10px 6px; text-align:center; box-shadow:3px 3px 0 rgba(0,0,0,.4); min-width:96px; }
  .tx-avatar.selected { box-shadow:3px 3px 0 rgba(0,0,0,.4), 0 0 0 3px var(--tx-accent); }
  .tx-avatar-name { font-size:12px; font-weight:700; line-height:1.15; }
  .tx-avatar-lv { font-size:12px; color:var(--tx-muted); }
  .tx-avatar:disabled { cursor:not-allowed; background:var(--tx-swatch-locked); color:var(--tx-locked); border-color:var(--tx-border) !important; box-shadow:none; }
  .tx-avatar:disabled .tx-avatar-lv { color:var(--tx-gold-soft); display:flex; align-items:center; gap:3px; }
  `;

  function injectStyle() {
    if (document.getElementById("tx-screen-style")) return;
    const style = document.createElement("style");
    style.id = "tx-screen-style";
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  function buildTacticsScreen(deps) {
    const { api, el, STRINGS, getRoster, affinityColor, renderAvatar, fetchAbilityOptions, onBack, onCoinsChanged, onTeamChanged } = deps;
    const S = STRINGS.tactics;
    injectStyle();

    let catalog = null;
    let teams = [];                    // /teams -- the saved team slots; exactly one is active
    let renamingTeam = false;          // the active team's name is being edited inline
    let selectedId = null;
    let abilityOpts = null;            // /ability-options for the selected character (real ability names)
    const drafts = new Map();          // charId -> { rules, fallback, dirty } so switching characters never loses edits
    let editing = null;                // { kind: "cond"|"action"|"fallback", index, leaf? } -- the chip whose editor strip is open (leaf = which of a rule's conditions)
    let confirming = null;             // key of the locked row currently showing its inline "Unlock for N?" confirm
    let message = null;                // { text, error } shown next to Save / under a purchase
    const node = el("div", { class: "tx-screen" });

    const roster = () => getRoster() || [];
    const selected = () => roster().find((c) => c.id === selectedId) || null;
    const draft = () => drafts.get(selectedId);
    const unlockedConds = () => new Set(catalog.unlocks.conditions);
    const unlockedActions = () => new Set(catalog.unlocks.actions);
    const setButtonIcon = (btn, name, size) => { btn.innerHTML = svg(name, size); return btn; };

    // ---- Data ----
    async function refresh() {
      catalog = await api("/tactics/catalog");
      teams = (await api("/teams")).teams;
      const eligible = roster().filter((c) => c.level >= MIN_TACTICS_LEVEL);
      if (!roster().some((c) => c.id === selectedId && c.level >= MIN_TACTICS_LEVEL)) selectedId = eligible.length ? eligible[0].id : null;
      abilityOpts = null;
      if (selectedId !== null) {
        const c = selected();
        const [tacticsData, opts] = await Promise.all([
          drafts.has(selectedId) ? null : api(`/characters/${selectedId}/tactics`),
          fetchAbilityOptions(c.cls, c.aff).catch(() => null),
        ]);
        abilityOpts = opts;
        if (tacticsData) {
          drafts.set(selectedId, {
            rules: tacticsData.tactics.rules.map((r) => ({ condition: r.condition ? JSON.parse(JSON.stringify(r.condition)) : null, action: { ...r.action } })),
            fallback: { ...tacticsData.tactics.fallback },
            dirty: false,
          });
        }
      }
      render();
    }

    async function selectCharacter(id) {
      selectedId = id; editing = null; message = null;
      await refresh().catch((e) => { message = { text: e.message, error: true }; render(); });
    }

    // ---- Team slots ----
    // Switching is free and instant, but the drafts are per-team (a character has different rules in
    // each team), so unsaved edits are dropped -- after a confirm if there are any.
    async function teamAction(fn) {
      try { await fn(); message = null; } catch (e) { message = { text: S.teamActionFailed(e.message), error: true }; }
      render();
    }
    async function activateTeam(team) {
      if (team.active) return;
      if ([...drafts.values()].some((d) => d.dirty) && !window.confirm(S.discardDraftsConfirm)) return;
      const leaving = teams.find((t) => t.active);
      if (leaving && leaving.modified && !window.confirm(S.discardLineupConfirm(leaving.name))) return;
      try {
        await api(`/teams/${team.id}/activate`, { method: "POST" });
        drafts.clear(); editing = null; confirming = null; message = null; renamingTeam = false; selectedId = null;
        if (onTeamChanged) await onTeamChanged();
        await refresh();
      } catch (e) { message = { text: S.teamActionFailed(e.message), error: true }; render(); }
    }
    // The roster bar changes the working lineup only; these two are the only things that write it into (or throw it
    // away from) the saved team.
    const saveLineup = (team) => teamAction(async () => { teams = (await api(`/teams/${team.id}/save-lineup`, { method: "POST" })).teams; if (onTeamChanged) await onTeamChanged(); });
    const revertLineup = (team) => {
      if (!window.confirm(S.revertLineupConfirm(team.name))) return;
      return teamAction(async () => { teams = (await api(`/teams/${team.id}/revert`, { method: "POST" })).teams; drafts.clear(); if (onTeamChanged) await onTeamChanged(); await refresh(); });
    };
    const newTeam = () => teamAction(async () => { teams = (await api("/teams", { method: "POST" })).teams; });
    const deleteTeam = (team) => {
      if (!window.confirm(S.deleteTeamConfirm(team.name))) return;
      return teamAction(async () => { teams = (await api(`/teams/${team.id}`, { method: "DELETE" })).teams; });
    };
    const renameTeam = (team, name) => teamAction(async () => {
      teams = (await api(`/teams/${team.id}/name`, { method: "PUT", body: JSON.stringify({ name }) })).teams;
      renamingTeam = false;
    });

    async function unlock(body) {
      try {
        await api("/tactics/unlock", { method: "POST", body: JSON.stringify(body) });
        confirming = null; message = null;
        await refresh();
        if (onCoinsChanged) onCoinsChanged();
      } catch (e) {
        message = { text: S.unlockFailed(e.message), error: true };
        render();
      }
    }

    // Saves every fighter with unsaved edits (not just the one on screen): each is validated and saved on
    // its own, so one fighter's problem never blocks the others, and whatever failed is named.
    async function saveAll() {
      const dirty = [...drafts.entries()].filter(([, d]) => d.dirty);
      const problems = [];
      let saved = 0;
      for (const [id, d] of dirty) {
        const c = roster().find((x) => x.id === id);
        const who = c ? STRINGS.roster.characterName(c) : String(id);
        if (d.rules.some((r) => !r.condition || !r.action)) { problems.push(S.saveFighterFailed(who, S.incompleteRules)); continue; }
        try {
          await api(`/characters/${id}/tactics`, { method: "PUT", body: JSON.stringify({ rules: d.rules, fallback: d.fallback }) });
          d.dirty = false; saved++;
        } catch (e) { problems.push(S.saveFighterFailed(who, e.message)); }
      }
      message = problems.length ? { text: problems.join(" "), error: true } : { text: S.savedNote, error: false };
      render();
    }

    // ---- Labels ----
    function abilityName(type, c) {
      const o = abilityOpts;
      if (!o) return null;
      if (type === "slot1") return o.slot1 && o.slot1.name;
      if (type === "slot2") return o.slot2 && o.slot2.name;
      const pick = (choices, id) => { const hit = (choices || []).find((a) => a.id === id); return hit ? hit.name : null; };
      if (type === "slot3") return pick(o.slot3choices, c.slot3);
      if (type === "slot4") return pick(o.slot4choices, c.slot4);
      if (type === "special") return pick(o.specialChoices, c.special);
      return null;
    }
    function actionChipLabel(ref, c) {
      if (ref.type === "switch") {
        const t = roster().find((r) => r.id === ref.targetCharacterId);
        return t ? S.switchChip(STRINGS.roster.characterName(t)) : S.switchChipUnset;
      }
      return abilityName(ref.type, c) || (ref.type === "slot1" ? S.fallbackHardcodedLabel : S.actionNames[ref.type]) || ref.type;
    }
    // Why this action can never fire for this fighter right now (the engine skips such a rule and moves on), or null.
    function actionProblem(ref, c) {
      if (!ref || !(ref.type in KIT_UNLOCK_LEVELS)) return null;
      if (c.level < KIT_UNLOCK_LEVELS[ref.type]) return S.actionLockedNote(KIT_UNLOCK_LEVELS[ref.type]);
      if (ref.type !== "slot2" && !c[ref.type]) return S.actionEmptyNote(S.actionNames[ref.type]);
      return null;
    }
    function actionChip(ref, c, editingNow) {
      const [fill, border] = COLORS[ACTION_CATEGORY[ref.type] || "ability"];
      const problem = actionProblem(ref, c);
      const chip = el("span", { class: `tx-chip${editingNow ? " editing" : ""}${problem ? " unavailable" : ""}`, style: `background:${fill}; border-color:${border}`, title: problem || "" }, actionChipLabel(ref, c));
      return { chip, note: problem ? el("span", { class: "tx-unavailable" }, problem) : null };
    }
    function conditionChipLabel(cond) {
      const fn = S.conditionChips[cond.type];
      if (!fn) return S.conditionNames[cond.type] || cond.type;
      return fn(cond.type === "enemy_status_present" || cond.type === "self_status_present" ? (S.statusKeyLabels[cond.value] || cond.value) : cond.value);
    }

    // ---- Small builders ----
    function hex(label, category, opts = {}) {
      const [fill, border] = category ? COLORS[category] : ["#2a2a2a", "#555"];
      return el("span", { class: "tx-hex tx-hex-outer", style: `background:${border}` }, [
        el("span", { class: `tx-hex tx-hex-inner${opts.empty ? " empty" : ""}`, style: opts.empty ? "" : `background:${fill}; color:#fff` }, label),
      ]);
    }
    function priceTag(cost) { return el("span", { class: "tx-price" }, [el("span", { html: svg("coin", 14) }), String(cost)]); }
    const lockIcon = (size = 14) => el("span", { html: svg("lock", size), style: "display:inline-flex" });

    // One palette row, unlocked or locked. Locked rows stay focusable + clickable (they open the
    // purchase confirm) -- only their styling says "locked", per the spec.
    function paletteRow({ key, kind, label, sub, title, category, isUnlocked, cost, onUse, buyBody }) {
      const swatch = kind === "cond"
        ? el("span", { class: "tx-hex tx-swatch", style: `background:${COLORS[category][0]}` })
        : el("span", { class: "tx-swatch rect", style: `background:${COLORS[category][0]}; border-color:${COLORS[category][1]}` });
      const isConfirming = confirming === key;
      const btn = el("button", { class: `tx-row${isUnlocked ? "" : " locked"}${isConfirming ? " confirming" : ""}`, title: title || "", type: "button" }, [
        swatch,
        el("span", { class: "tx-row-label" }, [label, sub ? el("span", { class: "tx-row-sub" }, sub) : null]),
        isUnlocked ? null : lockIcon(),
        isUnlocked ? null : priceTag(cost),
      ]);
      btn.addEventListener("click", () => {
        if (isUnlocked) { onUse(); return; }
        confirming = isConfirming ? null : key; message = null; render();
      });
      const out = [btn];
      if (isConfirming) out.push(confirmStrip(label, cost, buyBody));
      return out;
    }
    function confirmStrip(label, cost, buyBody) {
      const yes = el("button", { class: "tx-btn gold", type: "button" }, S.confirmYes);
      const no = el("button", { class: "tx-btn", type: "button" }, S.confirmNo);
      yes.addEventListener("click", () => { yes.disabled = true; unlock(buyBody); });
      no.addEventListener("click", () => { confirming = null; render(); });
      return el("div", { class: "tx-confirm" }, [el("span", {}, S.confirmUnlock(label, cost)), yes, no]);
    }

    // ---- Rule edits ----
    function newCondition(id) {
      const def = catalog.conditions.find((c) => c.id === id);
      const cond = { type: id };
      if (def.needsValue === "percent") cond.value = 50;
      if (def.needsValue === "statusKey") cond.value = catalog.statusKeys[0];
      if (def.needsValue === "affinity") cond.value = catalog.affinities[0];
      if (def.needsValue === "class") cond.value = catalog.classes[0];
      return cond;
    }
    function newAction(id) {
      if (id !== "switch") return { type: id };
      const other = roster().find((r) => r.id !== selectedId && r.slot_position !== null); // a CHARACTER on this team, not a slot
      return { type: id, targetCharacterId: other ? other.id : null };
    }
    function touch() { draft().dirty = true; message = null; render(); }

    // A palette click fills the chip currently being edited if it's the matching kind; otherwise
    // the first rule with that part still empty; otherwise appends a new rule (if a slot is free).
    // A rule's condition is one condition or up to MAX_CONDITIONS joined by "all" (AND) / "any" (OR),
    // each optionally flipped with `not` (see game/tactics.js). The editor works on the list form.
    const MAX_CONDITIONS = 3;
    function leavesOf(rule) { return !rule.condition ? [] : rule.condition.join ? rule.condition.conditions : [rule.condition]; }
    function joinOf(rule) { return rule.condition && rule.condition.join === "any" ? "any" : "all"; }
    function setLeaves(rule, leaves, join) {
      rule.condition = !leaves.length ? null : leaves.length === 1 ? leaves[0] : { join, conditions: leaves };
    }
    function useCondition(id) {
      const d = draft();
      if (editing && editing.kind === "cond") {
        const rule = d.rules[editing.index], leaves = leavesOf(rule).slice(), j = editing.leaf || 0;
        leaves[j] = { ...newCondition(id), ...(leaves[j] && leaves[j].not ? { not: true } : {}) };
        setLeaves(rule, leaves, joinOf(rule)); touch(); return;
      }
      let rule = d.rules.find((r) => !r.condition);
      if (!rule) {
        if (d.rules.length >= catalog.unlocks.ruleSlots) { message = { text: S.noFreeSlot, error: true }; render(); return; }
        rule = { condition: null, action: null }; d.rules.push(rule); editing = null;
      }
      rule.condition = newCondition(id); touch();
    }
    // "+ condition": adds another condition to a rule (starting as the first unlocked type) and opens it.
    function addLeaf(i) {
      const d = draft(), rule = d.rules[i], leaves = leavesOf(rule).slice();
      const first = catalog.conditions.find((c) => unlockedConds().has(c.id));
      if (!first || leaves.length >= MAX_CONDITIONS) return;
      leaves.push(newCondition(first.id));
      setLeaves(rule, leaves, joinOf(rule));
      editing = { kind: "cond", index: i, leaf: leaves.length - 1 }; touch();
    }
    function useAction(id) {
      const d = draft();
      if (editing && editing.kind === "fallback") { d.fallback = newAction(id); touch(); return; }
      let rule = editing && editing.kind === "action" ? d.rules[editing.index] : d.rules.find((r) => !r.action);
      if (!rule) {
        if (d.rules.length >= catalog.unlocks.ruleSlots) { message = { text: S.noFreeSlot, error: true }; render(); return; }
        rule = { condition: null, action: null }; d.rules.push(rule); editing = null;
      }
      rule.action = newAction(id); touch();
    }
    function move(i, delta) {
      const d = draft(), j = i + delta;
      if (j < 0 || j >= d.rules.length) return;
      [d.rules[i], d.rules[j]] = [d.rules[j], d.rules[i]];
      editing = null; touch();
    }

    // The strip under a rule / fallback that appears when a chip is clicked: change its type,
    // set its value, or clear it.
    function editorStrip(kind, index) {
      const d = draft();
      const leafIdx = kind === "cond" ? (editing && editing.leaf) || 0 : 0;
      const target = kind === "cond" ? leavesOf(d.rules[index])[leafIdx] || null : kind === "action" ? d.rules[index].action : d.fallback;
      const strip = el("div", { class: "tx-editor" });
      const isCond = kind === "cond";
      const options = isCond
        ? catalog.conditions.filter((c) => unlockedConds().has(c.id)).map((c) => ({ id: c.id, label: S.conditionNames[c.id] || c.id }))
        : [...(kind === "fallback" ? [{ id: "slot1", label: S.fallbackHardcodedLabel }] : []),
           ...catalog.actions.filter((a) => unlockedActions().has(a.id)).map((a) => ({ id: a.id, label: S.actionNames[a.id] || a.id }))];
      const typeSel = el("select", { "aria-label": S.editorTypeLabel }, [
        !target ? el("option", { value: "" }, S.pickPlaceholder) : null,
        ...options.map((o) => el("option", { value: o.id }, o.label)),
      ]);
      typeSel.value = target ? target.type : "";
      typeSel.addEventListener("change", () => {
        if (!typeSel.value) return;
        if (isCond) {
          const rule = d.rules[index], leaves = leavesOf(rule).slice();
          leaves[leafIdx] = { ...newCondition(typeSel.value), ...(target && target.not ? { not: true } : {}) };
          setLeaves(rule, leaves, joinOf(rule));
        }
        else if (kind === "action") d.rules[index].action = newAction(typeSel.value);
        else d.fallback = typeSel.value === "slot1" ? { type: "slot1" } : newAction(typeSel.value);
        touch();
      });
      strip.appendChild(typeSel);

      if (isCond && target) {
        const def = catalog.conditions.find((c) => c.id === target.type);
        if (def.needsValue === "percent") {
          const input = el("input", { type: "number", min: "1", max: "99", step: "1", value: String(target.value), "aria-label": S.percentLabel });
          input.addEventListener("change", () => { target.value = Math.min(99, Math.max(1, parseInt(input.value, 10) || 1)); touch(); });
          strip.appendChild(input); strip.appendChild(el("span", {}, S.percentSuffix));
        } else if (def.needsValue === "statusKey" || def.needsValue === "affinity" || def.needsValue === "class") {
          const choices = def.needsValue === "statusKey" ? catalog.statusKeys : def.needsValue === "class" ? catalog.classes : catalog.affinities;
          const sel = el("select", {}, choices.map((v) => el("option", { value: v }, def.needsValue === "statusKey" ? (S.statusKeyLabels[v] || v) : v)));
          sel.value = target.value;
          sel.addEventListener("change", () => { target.value = sel.value; touch(); });
          strip.appendChild(sel);
        }
      }
      if (isCond && target) {
        // NOT: the rule fires when this condition is FALSE instead.
        const notBox = el("input", { type: "checkbox", id: `tx-not-${index}-${leafIdx}` });
        notBox.checked = !!target.not;
        notBox.addEventListener("change", () => { if (notBox.checked) target.not = true; else delete target.not; touch(); });
        strip.appendChild(el("label", { class: "tx-not", for: `tx-not-${index}-${leafIdx}`, title: S.notTitle }, [notBox, S.notLabel]));
      }
      if (!isCond && target && target.type === "switch") {
        const mates = roster().filter((r) => r.id !== selectedId && (r.slot_position !== null || r.id === target.targetCharacterId));
        if (!mates.length) {
          strip.appendChild(el("span", {}, S.switchNoTeammates));
        } else {
          const opts = mates.map((r) => el("option", { value: String(r.id) }, STRINGS.roster.characterName(r)));
          if (!mates.some((r) => r.id === target.targetCharacterId)) opts.unshift(el("option", { value: "" }, S.switchTargetPlaceholder));
          const sel = el("select", {}, opts);
          sel.value = target.targetCharacterId == null ? "" : String(target.targetCharacterId);
          sel.addEventListener("change", () => { target.targetCharacterId = sel.value === "" ? null : parseInt(sel.value, 10); touch(); });
          strip.appendChild(sel);
        }
      }
      if (kind !== "fallback" && target) {
        const clear = el("button", { class: "tx-btn small", type: "button" }, S.clearChip);
        clear.addEventListener("click", () => {
          if (isCond) {
            const rule = d.rules[index], leaves = leavesOf(rule).filter((_, j) => j !== leafIdx);
            setLeaves(rule, leaves, joinOf(rule));
            editing = leaves.length ? { kind: "cond", index, leaf: Math.min(leafIdx, leaves.length - 1) } : null;
          } else d.rules[index].action = null;
          touch();
        });
        strip.appendChild(clear);
      }
      const done = el("button", { class: "tx-btn small", type: "button" }, S.doneEditing);
      done.addEventListener("click", () => { editing = null; render(); });
      strip.appendChild(done);
      return strip;
    }

    function chipButton(kind, index, isEditing, child, leaf) {
      const b = el("button", { type: "button", class: "tx-chipbtn", style: "background:none;border:none;padding:0", "aria-label": S.editChip }, child);
      b.addEventListener("click", () => { editing = isEditing ? null : { kind, index, ...(leaf !== undefined ? { leaf } : {}) }; render(); });
      return b;
    }

    // ---- Panels ----
    function buildPalette(c) {
      const box = el("div", { class: "tx-panel tx-palette" });
      box.appendChild(el("div", { class: "tx-section-title" }, S.conditionsHeading));
      for (const cond of catalog.conditions) {
        for (const n of paletteRow({
          key: `cond:${cond.id}`, kind: "cond", label: S.conditionNames[cond.id] || cond.id, title: S.conditionDescriptions[cond.id],
          category: COND_CATEGORY[cond.id] || "state", isUnlocked: unlockedConds().has(cond.id), cost: cond.cost,
          onUse: () => { if (draft()) useCondition(cond.id); }, buyBody: { type: "condition", id: cond.id },
        })) box.appendChild(n);
      }
      box.appendChild(el("div", { class: "tx-section-title" }, S.actionsHeading));
      for (const act of catalog.actions) {
        for (const n of paletteRow({
          key: `action:${act.id}`, kind: "action", label: S.actionNames[act.id] || act.id, sub: c && act.id !== "switch" ? abilityName(act.id, c) : null,
          category: ACTION_CATEGORY[act.id] || "ability", isUnlocked: unlockedActions().has(act.id), cost: act.cost,
          onUse: () => { if (draft()) useAction(act.id); }, buyBody: { type: "action", id: act.id },
        })) box.appendChild(n);
      }
      box.appendChild(el("div", { class: "tx-section-title" }, S.upgradesHeading));
      const nextSlot = catalog.ruleSlotCosts.find((s) => s.slot === catalog.unlocks.ruleSlots + 1);
      const upgrades = [];
      if (nextSlot) upgrades.push(upgradeRow("upgrade:slot", S.ruleSlotUpgrade, nextSlot.cost, { type: "ruleSlot" }));
      upgrades.push(catalog.unlocks.fallbackConfigurable
        ? el("div", { class: "tx-note" }, S.fallbackUnlockedNote)
        : upgradeRow("upgrade:fallback", S.fallbackUnlockLabel, catalog.fallbackUnlockCost, { type: "fallback" }, S.fallbackUnlockDescription));
      for (const u of upgrades.flat()) box.appendChild(u);
      if (!nextSlot) box.appendChild(el("div", { class: "tx-note" }, S.allSlotsUnlocked));
      return box;
    }
    function upgradeRow(key, label, cost, buyBody, title) {
      const isConfirming = confirming === key;
      const btn = el("button", { class: `tx-row locked${isConfirming ? " confirming" : ""}`, type: "button", title: title || "" }, [
        el("span", { class: "tx-swatch rect", style: "background:#3a3a3a; border-color:#404040" }),
        el("span", { class: "tx-row-label", style: "color:#e5e5e5" }, label), lockIcon(), priceTag(cost),
      ]);
      btn.addEventListener("click", () => { confirming = isConfirming ? null : key; message = null; render(); });
      return isConfirming ? [btn, confirmStrip(label, cost, buyBody)] : [btn];
    }

    // What this fighter's affinity is strong against / weak to, right-aligned beside the "When X fights..." hat.
    // Read from typechart.js's chart (the same one the character picker draws); Wark has no matchups.
    function buildMatchups(c) {
      const box = el("div", { class: "tx-matchups" });
      if (c.aff === "Wark" || !TC_BEATS[c.aff]) { box.appendChild(el("div", { class: "tx-matchup-line" }, S.warkMatchups)); return box; }
      const nameOf = (aff) => el("span", { class: "tx-aff", style: `color:${TC_AFFINITY_COLOR[aff] || "inherit"}` }, (typeof AFFINITY_LABEL !== "undefined" && AFFINITY_LABEL[aff]) || aff);
      const line = (label, affs) => el("div", { class: "tx-matchup-line" }, [el("span", { class: "tx-matchup-label" }, label), ...affs.flatMap((a, i) => (i ? [", ", nameOf(a)] : [nameOf(a)]))]);
      const strong = [TC_BEATS[c.aff].inClass, TC_BEATS[c.aff].crossClass];
      const weak = [TC_WEAKNESS[c.aff].inClass, TC_WEAKNESS[c.aff].crossClass];
      box.appendChild(line(S.strongAgainstLabel, strong));
      box.appendChild(line(S.weakToLabel, weak));
      return box;
    }

    function buildCanvas(c) {
      const wrap = el("div", { class: "tx-canvas" });
      if (!c) {
        wrap.appendChild(el("div", { class: "tx-panel tx-note" }, S.noEligibleCharacters));
        return wrap;
      }
      const d = draft();
      wrap.appendChild(el("div", { class: "tx-hat-row" }, [
        el("div", { class: "tx-hat" }, S.hatLabel(STRINGS.roster.characterName(c))),
        buildMatchups(c),
      ]));
      wrap.appendChild(el("div", { class: "tx-note" }, S.editorHint));

      d.rules.forEach((rule, i) => {
        const condEditing = editing && editing.kind === "cond" && editing.index === i;
        const leaves = leavesOf(rule), join = joinOf(rule);
        const actEditing = editing && editing.kind === "action" && editing.index === i;
        const up = setButtonIcon(el("button", { class: "tx-btn small", type: "button", "aria-label": S.moveUp }), "up", 14);
        const down = setButtonIcon(el("button", { class: "tx-btn small", type: "button", "aria-label": S.moveDown }), "down", 14);
        const rm = setButtonIcon(el("button", { class: "tx-btn small", type: "button", "aria-label": S.removeRuleButton }), "x", 14);
        up.disabled = i === 0; down.disabled = i === d.rules.length - 1;
        up.addEventListener("click", () => move(i, -1));
        down.addEventListener("click", () => move(i, 1));
        rm.addEventListener("click", () => { d.rules.splice(i, 1); editing = null; touch(); });

        // IF [cond] AND/OR [cond] ... -- the join word is a toggle for the whole rule; "+" adds one.
        const condParts = [];
        if (!leaves.length) condParts.push(chipButton("cond", i, condEditing, hex(S.emptyCondition, null, { empty: true }), 0));
        leaves.forEach((leaf, j) => {
          if (j > 0) {
            const joinBtn = el("button", { type: "button", class: "tx-join", title: S.joinToggleTitle }, join === "any" ? S.orLabel : S.andLabel);
            joinBtn.addEventListener("click", () => { setLeaves(rule, leavesOf(rule), join === "any" ? "all" : "any"); touch(); });
            condParts.push(joinBtn);
          }
          const leafEditing = condEditing && (editing.leaf || 0) === j;
          const label = leaf.not ? S.notPrefix(conditionChipLabel(leaf)) : conditionChipLabel(leaf);
          condParts.push(chipButton("cond", i, leafEditing, el("span", { class: leafEditing ? "tx-leaf editing" : "tx-leaf" }, hex(label, COND_CATEGORY[leaf.type])), j));
        });
        if (leaves.length && leaves.length < MAX_CONDITIONS) {
          const plus = el("button", { type: "button", class: "tx-btn small tx-addcond", title: S.addConditionTitle }, S.addConditionButton);
          plus.addEventListener("click", () => addLeaf(i));
          condParts.push(plus);
        }
        const act = rule.action ? actionChip(rule.action, c, actEditing) : { chip: el("span", { class: "tx-chip empty" }, S.emptyAction), note: null };

        wrap.appendChild(el("div", { class: "tx-rule" }, [
          el("div", { class: "tx-rule-head" }, [
            el("span", { class: "tx-tag" }, S.ruleTag(i + 1)), el("span", { class: "tx-keyword" }, S.ifLabel.toUpperCase()),
            el("span", { class: "tx-conds" }, condParts),
            el("span", { class: "tx-rule-tools" }, [up, down, rm]),
          ]),
          el("div", { class: "tx-rule-mouth" }, [el("span", { class: "tx-keyword" }, S.thenLabel.toUpperCase()), chipButton("action", i, actEditing, act.chip), act.note]),
          el("div", { class: "tx-rule-foot" }),
        ]));
        if (condEditing) wrap.appendChild(editorStrip("cond", i));
        if (actEditing) wrap.appendChild(editorStrip("action", i));
      });

      const addRow = d.rules.length < catalog.unlocks.ruleSlots;
      if (addRow) {
        const add = el("button", { class: "tx-locked-slot", type: "button", style: "color:#a3a3a3" }, S.addRuleButton);
        // Stays clickable even with nothing unlocked so it can explain why, instead of dead-ending.
        add.addEventListener("click", () => {
          if (!catalog.unlocks.conditions.length || !catalog.unlocks.actions.length) { message = { text: S.needUnlocksFirst, error: true }; render(); return; }
          d.rules.push({ condition: null, action: null }); editing = null; touch();
        });
        wrap.appendChild(add);
      }
      const nextSlot = catalog.ruleSlotCosts.find((s) => s.slot === catalog.unlocks.ruleSlots + 1);
      if (nextSlot) {
        const key = "canvas:slot";
        const isConfirming = confirming === key;
        const b = el("button", { class: "tx-locked-slot", type: "button" }, [lockIcon(18), S.lockedSlotLabel(nextSlot.slot), priceTag(nextSlot.cost)]);
        b.addEventListener("click", () => { confirming = isConfirming ? null : key; message = null; render(); });
        wrap.appendChild(b);
        if (isConfirming) wrap.appendChild(confirmStrip(S.ruleSlotUpgrade, nextSlot.cost, { type: "ruleSlot" }));
      }

      // Fallback: dashed while hardcoded, solid + an editable chip once "Configurable fallback" is bought.
      const fbEditing = editing && editing.kind === "fallback";
      const fb = actionChip(d.fallback, c, false);
      wrap.appendChild(el("div", { class: `tx-fallback${catalog.unlocks.fallbackConfigurable ? " configurable" : ""}` }, [
        catalog.unlocks.fallbackConfigurable ? null : lockIcon(16),
        el("span", { class: "tx-fallback-title" }, S.fallbackSectionLabel),
        catalog.unlocks.fallbackConfigurable ? chipButton("fallback", 0, fbEditing, fb.chip) : fb.chip,
        fb.note,
      ]));
      if (fbEditing) wrap.appendChild(editorStrip("fallback", 0));

      const dirtyCount = [...drafts.values()].filter((x) => x.dirty).length;
      const saveBtn = el("button", { class: "tx-btn primary", type: "button" }, S.saveAllButton);
      saveBtn.disabled = dirtyCount === 0;
      saveBtn.addEventListener("click", () => { saveBtn.disabled = true; saveAll(); });
      wrap.appendChild(el("div", { class: "tx-savebar" }, [
        saveBtn,
        dirtyCount ? el("span", { class: "tx-note" }, S.unsavedNote(dirtyCount)) : null,
        message ? el("span", { class: message.error ? "tx-error" : "tx-ok", role: "status" }, message.text) : null,
      ]));
      return wrap;
    }

    function buildTeamBar() {
      const bar = el("div", { class: "tx-teams", role: "group", "aria-label": S.teamsLabel }, [el("span", { class: "tx-teams-label" }, S.teamsLabel)]);
      for (const t of teams) {
        const wrap = el("span", { class: "tx-team" });
        if (t.active && renamingTeam) {
          const input = el("input", { type: "text", value: t.name, maxlength: String(STRINGS.roster.nameMaxLength), "aria-label": S.renameTeamButton });
          const commit = () => renameTeam(t, input.value);
          input.addEventListener("keydown", (e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") { renamingTeam = false; render(); } });
          const save = el("button", { class: "tx-btn small", type: "button" }, S.saveTeamNameButton);
          save.addEventListener("click", commit);
          wrap.appendChild(input); wrap.appendChild(save);
          bar.appendChild(wrap);
          continue;
        }
        const main = el("button", { class: `tx-btn tx-team-main${t.active ? " active" : ""}`, type: "button", "aria-pressed": t.active ? "true" : "false" }, [
          el("span", {}, t.name),
          el("span", { class: "tx-team-sub" }, t.active ? `${S.activeTeamTag} · ${S.teamSize(t.size)}` : S.teamSize(t.size)),
        ]);
        main.addEventListener("click", () => activateTeam(t));
        wrap.appendChild(main);
        if (t.active) {
          const rn = el("button", { class: "tx-btn small", type: "button" }, S.renameTeamButton);
          rn.addEventListener("click", () => { renamingTeam = true; render(); });
          wrap.appendChild(rn);
        } else {
          const del = el("button", { class: "tx-btn small", type: "button", "aria-label": S.deleteTeamLabel(t.name), title: S.deleteTeamLabel(t.name) }, "\u00d7");
          del.addEventListener("click", () => deleteTeam(t));
          wrap.appendChild(del);
        }
        bar.appendChild(wrap);
      }
      const add = el("button", { class: "tx-btn", type: "button" }, S.newTeamButton);
      add.addEventListener("click", newTeam);
      bar.appendChild(add);
      return bar;
    }

    function buildRail() {
      const rail = el("div", { class: "tx-rail" });
      for (const c of roster()) {
        const locked = c.level < MIN_TACTICS_LEVEL;
        const color = affinityColor(c.aff);
        const b = el("button", {
          class: `tx-avatar${c.id === selectedId ? " selected" : ""}`, type: "button", style: locked ? "" : `border-color:${color}`,
          "aria-label": STRINGS.roster.characterName(c), "aria-pressed": c.id === selectedId ? "true" : "false",
        }, [
          renderAvatar(c),
          el("span", { class: "tx-avatar-name" }, STRINGS.roster.characterName(c)),
          el("span", { class: "tx-avatar-lv" }, locked ? [lockIcon(12), S.levelRequirement(MIN_TACTICS_LEVEL)] : STRINGS.roster.levelBadge(c.level)),
        ]);
        b.disabled = locked;
        b.addEventListener("click", () => selectCharacter(c.id));
        rail.appendChild(b);
      }
      return rail;
    }

    function render() {
      node.innerHTML = "";
      if (!catalog) return;
      const c = selected();
      const back = setButtonIcon(el("button", { class: "tx-back", type: "button", "aria-label": S.backLabel }), "back", 20);
      back.addEventListener("click", () => onBack());
      node.appendChild(el("div", { class: "tx-header" }, [
        back,
        el("div", {}, [el("div", { class: "tx-title" }, S.screenTitle), c ? el("div", { class: "tx-subtitle" }, S.screenSubtitle(STRINGS.roster.characterName(c))) : null]),
        el("div", { class: "tx-coins", role: "status", "aria-label": S.coinBalanceLabel }, [el("span", { html: svg("coin", 18) }), String(catalog.coin)]),
      ]));
      node.appendChild(buildTeamBar());
      const activeTeam = teams.find((t) => t.active);
      if (activeTeam && activeTeam.modified) {
        const save = el("button", { class: "tx-btn small primary", type: "button" }, S.saveLineupButton);
        save.addEventListener("click", () => saveLineup(activeTeam));
        const revert = el("button", { class: "tx-btn small", type: "button" }, S.revertLineupButton);
        revert.addEventListener("click", () => revertLineup(activeTeam));
        node.appendChild(el("div", { class: "tx-lineup-note", role: "status" }, [el("span", {}, S.lineupChangedNote(activeTeam.name)), save, revert]));
      }
      node.appendChild(el("div", { class: "tx-grid" }, [buildPalette(c), buildCanvas(c), buildRail()]));
      // An unlock failure has no Save bar to sit beside when no character is eligible.
      if (!c && message) node.appendChild(el("div", { class: "tx-error" }, message.text));
    }

    return { node, refresh };
  }

  root.buildTacticsScreen = buildTacticsScreen;
})(window);
