// ---------------------------------------------------------------------------------------------
// The type-chart character picker: a full-screen SVG diagram of the class/affinity strength web,
// used for every character creation (the mandatory first-fighter gate right after signup, and
// any later "Create Character" from the dashboard). Ported from a standalone React tuning tool
// (typechart-site/src/TypeChart.jsx) into plain DOM/SVG to match this app's no-build-step,
// no-framework convention -- the 21 layout sliders, 12 color pickers, reset button, and
// settings-delta exporter from that tool were dev-only controls for dialing in the numbers below
// and are intentionally dropped here; only the resulting diagram and its hover/click interaction
// survive into the real game.
//
// Self-contained on purpose (no dependency on index.html's `el` helper, which only knows
// document.createElement and can't build real SVG nodes) so this file can load in any order
// relative to index.html's own inline script, as long as it loads after strings.js.
//
// Copy lives in strings.js (STRINGS.typeChart) per this project's text-externalization
// convention; only layout/color/interaction logic lives here.

const SVG_NS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const child of [].concat(children)) if (child) node.appendChild(child);
  return node;
}
function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else if (k === "style") node.style.cssText = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const child of [].concat(children)) if (child) node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  return node;
}

// ============================================================
// DATA -- same class/affinity web the server and battle engine use (game/harness.js's CLASSES),
// expressed the way the diagram needs it: each class's own 3 affinities form a closed triangle
// among themselves, and each affinity has exactly one cross-class target it beats.
// ============================================================
const TC_CLASSES = {
  Magic: { affinities: ["Water", "Fire", "Nature"], beatsClass: "Melee", defense: 90, maxMana: 200 },
  Melee: { affinities: ["Slash", "Stab", "Smash"], beatsClass: "Ranged", defense: 110, maxMana: 50 },
  Ranged: { affinities: ["Bow", "HeavyCrossbow", "LightCrossbow"], beatsClass: "Magic", defense: 100, maxMana: 100 },
};
const WARK_STATS = { defense: 120, maxMana: 50 };

// Inverse of CLASSES[x].beatsClass, derived rather than hand-written so it can't drift out of
// sync with it.
const TC_CLASS_WEAKNESS = {};
for (const [attacker, data] of Object.entries(TC_CLASSES)) TC_CLASS_WEAKNESS[data.beatsClass] = attacker;

const TC_BEATS = {
  Water: { inClass: "Fire", crossClass: "Slash" },
  Fire: { inClass: "Nature", crossClass: "Stab" },
  Nature: { inClass: "Water", crossClass: "Smash" },
  Slash: { inClass: "Stab", crossClass: "HeavyCrossbow" },
  Stab: { inClass: "Smash", crossClass: "LightCrossbow" },
  Smash: { inClass: "Slash", crossClass: "Bow" },
  Bow: { inClass: "HeavyCrossbow", crossClass: "Nature" },
  HeavyCrossbow: { inClass: "LightCrossbow", crossClass: "Water" },
  LightCrossbow: { inClass: "Bow", crossClass: "Fire" },
};
// Inverse of BEATS, derived rather than hand-written -- genuinely distinct from BEATS (e.g. Water
// beats {Fire, Slash} but is beaten by {Nature, HeavyCrossbow}, four different affinities).
const TC_WEAKNESS = {};
for (const [attacker, targets] of Object.entries(TC_BEATS)) {
  TC_WEAKNESS[targets.inClass] = { ...TC_WEAKNESS[targets.inClass], inClass: attacker };
  TC_WEAKNESS[targets.crossClass] = { ...TC_WEAKNESS[targets.crossClass], crossClass: attacker };
}

const WARK_COLOR = "#94A3B8";
// Final colors, carried over from the tuning tool's settings-delta (the hand-picked palette from
// that design session), not its code defaults.
const TC_CLASS_COLOR = { Magic: "#72538d", Melee: "#F42531", Ranged: "#28bd32" };
const TC_AFFINITY_COLOR = {
  Water: "#38BDF8", Fire: "#ff7300", Nature: "#55917b",
  Slash: "#F87171", Stab: "#fea55d", Smash: "#FF6EC7",
  Bow: "#B5E23C", HeavyCrossbow: "#f5c000", LightCrossbow: "#e2d99c",
};

// Fixed layout, also carried over from the tuning session's settings-delta where it applies.
// Two sliders from that delta ("Class arrow bend" / "Cross-class arrow bend", stored as absolute
// pixel defaults of 0 and 60) don't correspond to any slider in the tuning tool's current, later
// build -- that build's class/cross-class bends are ratios (classArrowBendRatio, crossClassBend-
// Ratio), a refactor that happened after the delta was captured. Rather than guess a conversion,
// those two stay at the current tool's own code defaults; everything else below is the tuned value.
const LAYOUT = {
  nodeSize: 56, clusterR: 275, nodeR: 125, svgMaxWidth: 1120,
  classArrowBendRatio: 0.28, crossClassBendRatio: 0.13,
  inClassBend: 29, classLabelClearance: 36, arrowClearance: 10,
  fontScaleRatio: 0.24, nodeStrokeWidth: 1.5, activeStrokeWidth: 3, dimmedOpacity: 0.25,
  warkScaleMult: 2.4, warkPeakWidth: 0.95, warkPeakHeight: 0.95, warkDipBend: 0.5,
  warkSideBend: 0.8, warkBottomDist: 1.3, warkStrokeWidth: 2, warkOpacity: 0.85,
};
const CLASS_ANGLES = { Magic: -90, Melee: 30, Ranged: 150 }; // degrees, 0 = right, clockwise
const AFF_ANGLES = [-90, 30, 150]; // same 3 relative angles inside every cluster

function polar(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function arcPath(x1, y1, x2, y2, bend, r1 = 0, r2 = 0) {
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  const cx = mx + nx * bend, cy = my + ny * bend;
  // Trim each endpoint toward the control point (the curve's real tangent direction at that end),
  // not toward the other node's center, so the trim lands correctly even on a heavily bent arc.
  function trimToward(px, py, r) {
    if (!r) return { x: px, y: py };
    const tdx = cx - px, tdy = cy - py;
    const tlen = Math.hypot(tdx, tdy) || 1;
    return { x: px + (tdx / tlen) * r, y: py + (tdy / tlen) * r };
  }
  const start = trimToward(x1, y1, r1);
  const end = trimToward(x2, y2, r2);
  return `M ${start.x} ${start.y} Q ${cx} ${cy} ${end.x} ${end.y}`;
}

// Wark's badge: two small "cup" curves forming a scalloped top (left peak -> dip -> tooth peak ->
// dip -> right peak), then two big outward-bulging curves sweeping down to a shared bottom point.
// Its shape never depends on interaction state -- only its visibility does -- so it's built once.
function warkBadgePath(center) {
  const S = LAYOUT.nodeSize * LAYOUT.warkScaleMult;
  function bulgeControl(p0, p1, bend) {
    const mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2;
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], len = Math.hypot(dx, dy) || 1;
    return [mx + (-dy / len) * bend, my + (dx / len) * bend];
  }
  const leftPeak = [center - S * LAYOUT.warkPeakWidth, center - S * LAYOUT.warkPeakHeight];
  const toothPeak = [center, center - S * LAYOUT.warkPeakHeight];
  const rightPeak = [center + S * LAYOUT.warkPeakWidth, center - S * LAYOUT.warkPeakHeight];
  const bottomPoint = [center, center + S * LAYOUT.warkBottomDist];
  const c1 = bulgeControl(leftPeak, toothPeak, S * LAYOUT.warkDipBend);
  const c2 = bulgeControl(toothPeak, rightPeak, S * LAYOUT.warkDipBend);
  const c3 = bulgeControl(rightPeak, bottomPoint, -S * LAYOUT.warkSideBend);
  const c4 = bulgeControl(bottomPoint, leftPeak, -S * LAYOUT.warkSideBend);
  const d = `M ${leftPeak[0]} ${leftPeak[1]} Q ${c1[0]} ${c1[1]} ${toothPeak[0]} ${toothPeak[1]} `
    + `Q ${c2[0]} ${c2[1]} ${rightPeak[0]} ${rightPeak[1]} Q ${c3[0]} ${c3[1]} ${bottomPoint[0]} ${bottomPoint[1]} `
    + `Q ${c4[0]} ${c4[1]} ${leftPeak[0]} ${leftPeak[1]} Z`;
  return svgEl("path", { d, fill: "none", stroke: "#fbbf24", "stroke-width": LAYOUT.warkStrokeWidth });
}

function classOfAffinity(aff) {
  return Object.keys(TC_CLASSES).find((c) => TC_CLASSES[c].affinities.includes(aff));
}

// Renders the full-screen picker into `container` (clearing whatever was there).
//
// opts:
//   heading     - string shown above the diagram (first-pick vs. add-another-fighter wording)
//   tokens      - { magic_tokens, melee_tokens, ranged_tokens }, to gray out Wark when unaffordable
//   cancelable  - whether a Cancel button appears (false for the mandatory first-fighter gate)
//   onCancel    - called if Cancel is clicked
//   onLock      - async (cls, aff) => void; called when "Lock in this fighter" is clicked.
//                 Throwing an Error(message) surfaces that message inline and re-enables the button.
function renderTypeChartScreen(container, opts) {
  const { heading, tokens, cancelable = false, onCancel = () => {}, onLock } = opts;
  container.className = "typechart-screen";
  container.innerHTML = "";

  let hovered = null, selected = null, hoveredClass = null, locking = false, error = "";

  function canAffordWark() {
    return tokens.magic_tokens >= 1 && tokens.melee_tokens >= 1 && tokens.ranged_tokens >= 1;
  }
  function activeAffinityOrWark() {
    return hoveredClass ? null : (hovered || selected);
  }

  const maxExtent = LAYOUT.clusterR + LAYOUT.nodeR + LAYOUT.nodeSize + 24;
  const view = maxExtent * 2;
  const center = view / 2;
  function clusterCenter(cls) { return polar(center, center, LAYOUT.clusterR, CLASS_ANGLES[cls]); }
  function affinityPositions(cls) {
    const c = clusterCenter(cls);
    return TC_CLASSES[cls].affinities.map((aff, i) => ({ aff, ...polar(c.x, c.y, LAYOUT.nodeR, AFF_ANGLES[i]) }));
  }
  const allNodes = Object.keys(TC_CLASSES).flatMap((cls) => affinityPositions(cls));
  const nodeLookup = Object.fromEntries(allNodes.map((n) => [n.aff, n]));
  const clusterBoundaryR = LAYOUT.nodeR + LAYOUT.nodeSize;
  const classArrowBend = LAYOUT.clusterR * LAYOUT.classArrowBendRatio;

  // ---- Build every SVG element exactly once. An earlier version rebuilt the whole tree
  // (innerHTML = "") on every mouseenter/mouseleave, which meant the very node under the
  // pointer got destroyed and replaced mid-gesture: harmless for a slow, deliberate hover, but a
  // real mousedown+mouseup pair landing on two different DOM node instances never fires a
  // "click" event at all, so real clicks on a freshly-hovered node were silently eaten. Building
  // the interactive elements once and only ever touching their attributes afterward (updateSvg,
  // below) removes the cause instead of working around the symptom -- the same reason a React
  // re-render doesn't have this problem: its reconciler patches existing DOM nodes rather than
  // replacing them. ----
  const svg = svgEl("svg", { viewBox: `0 0 ${view} ${view}` });
  svg.appendChild(svgEl("defs", {}, [
    svgEl("marker", { id: "tc-arrow", viewBox: "0 0 10 10", refX: "8", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" }, [svgEl("path", { d: "M0,0 L10,5 L0,10 z", fill: "#475569" })]),
    svgEl("marker", { id: "tc-arrow-strength", viewBox: "0 0 10 10", refX: "8", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" }, [svgEl("path", { d: "M0,0 L10,5 L0,10 z", fill: "#22C55E" })]),
    svgEl("marker", { id: "tc-arrow-weakness", viewBox: "0 0 10 10", refX: "8", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" }, [svgEl("path", { d: "M0,0 L10,5 L0,10 z", fill: "#ef4444" })]),
  ]));

  const classArrowPaths = {};
  for (const [cls, data] of Object.entries(TC_CLASSES)) {
    const from = clusterCenter(cls), to = clusterCenter(data.beatsClass);
    const path = svgEl("path", { d: arcPath(from.x, from.y, to.x, to.y, classArrowBend, LAYOUT.classLabelClearance, LAYOUT.classLabelClearance + LAYOUT.arrowClearance), fill: "none" });
    classArrowPaths[cls] = path;
    svg.appendChild(path);
  }

  // Class cluster labels + boundary ring -- the hover target for the class-level relationships.
  const classGroups = {};
  for (const cls of Object.keys(TC_CLASSES)) {
    const c = clusterCenter(cls);
    const circle = svgEl("circle", { cx: c.x, cy: c.y, r: clusterBoundaryR, fill: "none", stroke: TC_CLASS_COLOR[cls], "stroke-width": 1, "stroke-dasharray": "3 5", opacity: 0.4 });
    const text = svgEl("text", { x: c.x, y: c.y + 5, "text-anchor": "middle", "font-size": "15", "font-weight": "600", fill: TC_CLASS_COLOR[cls] }, [document.createTextNode(cls)]);
    const g = svgEl("g", {
      onmouseenter: () => { hoveredClass = cls; update(); },
      onmouseleave: () => { hoveredClass = null; update(); },
    }, [circle, text]);
    classGroups[cls] = g;
    svg.appendChild(g);
  }

  // Each class's own internal triangle (in-class beats).
  const inClassPaths = {};
  for (const cls of Object.keys(TC_CLASSES)) {
    for (const n of affinityPositions(cls)) {
      const target = nodeLookup[TC_BEATS[n.aff].inClass];
      const path = svgEl("path", { d: arcPath(n.x, n.y, target.x, target.y, LAYOUT.inClassBend, LAYOUT.nodeSize, LAYOUT.nodeSize + LAYOUT.arrowClearance), fill: "none" });
      inClassPaths[n.aff] = path;
      svg.appendChild(path);
    }
  }

  // Cross-class beats/weakness -- only meaningful for the active affinity; always present in the
  // DOM (so hovering never has to create/destroy them) but invisible (opacity 0) otherwise.
  const crossStrengthPath = svgEl("path", { fill: "none", stroke: "#22C55E", "stroke-width": 2.5, opacity: 0 });
  const crossWeaknessPath = svgEl("path", { fill: "none", stroke: "#ef4444", "stroke-width": 2.5, opacity: 0 });
  svg.appendChild(crossStrengthPath);
  svg.appendChild(crossWeaknessPath);

  const warkBadge = warkBadgePath(center);
  svg.appendChild(warkBadge);

  // Wark -- dead center, deliberately disconnected: no arrows in or out.
  const warkCircleInner = svgEl("circle", { cx: center, cy: center, r: LAYOUT.nodeSize, fill: "#0f172a", stroke: WARK_COLOR, "stroke-width": LAYOUT.nodeStrokeWidth + 0.5 });
  const warkNode = svgEl("g", {
    "data-aff": "Wark",
    onmouseenter: () => { hovered = "Wark"; update(); },
    onmouseleave: () => { hovered = null; update(); },
    onclick: () => { selected = selected === "Wark" ? null : "Wark"; error = ""; update(); },
  }, [
    svgEl("circle", { cx: center, cy: center, r: LAYOUT.nodeSize + 6, fill: "none", stroke: WARK_COLOR, "stroke-width": 1, "stroke-dasharray": "2 4" }),
    warkCircleInner,
    svgEl("text", { x: center, y: center + 5, "text-anchor": "middle", "font-size": "13", "font-weight": "600", fill: WARK_COLOR }, [document.createTextNode(STRINGS.typeChart.warkName)]),
  ]);
  warkNode.style.cursor = "pointer";
  svg.appendChild(warkNode);

  // Affinity nodes.
  const affinityNodes = {};
  for (const n of allNodes) {
    const color = TC_AFFINITY_COLOR[n.aff];
    const fontSize = Math.max(7, LAYOUT.nodeSize * LAYOUT.fontScaleRatio);
    const label = n.aff.length > 8 ? n.aff.replace("Crossbow", " Xbow") : n.aff;
    const circle = svgEl("circle", { cx: n.x, cy: n.y, r: LAYOUT.nodeSize, fill: "#0f172a", stroke: color, "stroke-width": LAYOUT.nodeStrokeWidth });
    const text = svgEl("text", { x: n.x, y: n.y + fontSize * 0.38, "text-anchor": "middle", "font-size": fontSize, "font-weight": "600", fill: color }, [document.createTextNode(label)]);
    const g = svgEl("g", {
      "data-aff": n.aff,
      onmouseenter: () => { hovered = n.aff; update(); },
      onmouseleave: () => { hovered = null; update(); },
      onclick: () => { selected = selected === n.aff ? null : n.aff; error = ""; update(); },
    }, [circle, text]);
    g.style.cursor = "pointer";
    affinityNodes[n.aff] = { g, circle };
    svg.appendChild(g);
  }

  const svgWrap = h("div", { class: "typechart-svg-wrap", style: `max-width:${LAYOUT.svgMaxWidth}px` }, [
    h("h1", { class: "typechart-heading" }, heading),
    h("p", { class: "typechart-subtitle" }, STRINGS.typeChart.subtitle),
    svg,
  ]);
  const infoPanel = h("div", { class: "typechart-info-panel" });
  const bannerInner = h("div", { class: "typechart-banner-inner" });
  const banner = h("div", { class: "typechart-banner" }, [bannerInner]);
  container.appendChild(h("div", { class: "typechart-body" }, [svgWrap, infoPanel]));
  container.appendChild(banner);

  // ---- Touches only attributes of the elements built above (opacity/stroke/stroke-width/
  // marker-end, and the two cross-class paths' `d`) -- never removes or recreates a node. ----
  function updateSvg(active, relationships, weaknesses) {
    for (const [cls, data] of Object.entries(TC_CLASSES)) {
      const isStrengthLink = hoveredClass === cls;
      const isWeaknessLink = Boolean(hoveredClass) && data.beatsClass === hoveredClass;
      const highlighted = isStrengthLink || isWeaknessLink;
      const path = classArrowPaths[cls];
      path.setAttribute("stroke", isWeaknessLink ? "#ef4444" : isStrengthLink ? "#22C55E" : "#334155");
      path.setAttribute("stroke-width", highlighted ? 2.5 : 1.5);
      path.setAttribute("marker-end", isWeaknessLink ? "url(#tc-arrow-weakness)" : isStrengthLink ? "url(#tc-arrow-strength)" : "url(#tc-arrow)");
      path.setAttribute("opacity", hoveredClass && !highlighted ? LAYOUT.dimmedOpacity - 0.05 : 1);
    }
    for (const cls of Object.keys(TC_CLASSES)) {
      classGroups[cls].setAttribute("opacity", hoveredClass && hoveredClass !== cls ? LAYOUT.dimmedOpacity + 0.05 : 1);
    }
    for (const cls of Object.keys(TC_CLASSES)) {
      for (const n of affinityPositions(cls)) {
        const isActiveLink = active === n.aff;
        const isWeaknessLink = Boolean(weaknesses) && weaknesses.inClass === n.aff;
        const highlighted = isActiveLink || isWeaknessLink;
        const path = inClassPaths[n.aff];
        path.setAttribute("stroke", isWeaknessLink ? "#ef4444" : isActiveLink ? "#22C55E" : "#334155");
        path.setAttribute("stroke-width", highlighted ? 2.5 : 1.2);
        path.setAttribute("marker-end", isWeaknessLink ? "url(#tc-arrow-weakness)" : isActiveLink ? "url(#tc-arrow-strength)" : "url(#tc-arrow)");
        path.setAttribute("opacity", active && !highlighted ? LAYOUT.dimmedOpacity - 0.1 : 0.8);
      }
    }
    if (relationships) {
      const p1 = nodeLookup[active], p2 = nodeLookup[relationships.crossClass];
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      crossStrengthPath.setAttribute("d", arcPath(p1.x, p1.y, p2.x, p2.y, LAYOUT.crossClassBendRatio * dist, LAYOUT.nodeSize, LAYOUT.nodeSize + LAYOUT.arrowClearance));
      crossStrengthPath.setAttribute("marker-end", "url(#tc-arrow-strength)");
      crossStrengthPath.setAttribute("opacity", 1);
    } else {
      crossStrengthPath.setAttribute("opacity", 0);
    }
    if (weaknesses && weaknesses.crossClass) {
      const p1 = nodeLookup[weaknesses.crossClass], p2 = nodeLookup[active];
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      crossWeaknessPath.setAttribute("d", arcPath(p1.x, p1.y, p2.x, p2.y, LAYOUT.crossClassBendRatio * dist, LAYOUT.nodeSize, LAYOUT.nodeSize + LAYOUT.arrowClearance));
      crossWeaknessPath.setAttribute("marker-end", "url(#tc-arrow-weakness)");
      crossWeaknessPath.setAttribute("opacity", 1);
    } else {
      crossWeaknessPath.setAttribute("opacity", 0);
    }

    warkBadge.setAttribute("opacity", active === "Wark" ? LAYOUT.warkOpacity : 0);
    warkNode.setAttribute("opacity", active && active !== "Wark" ? LAYOUT.dimmedOpacity : 1);
    warkCircleInner.setAttribute("stroke-width", selected === "Wark" ? LAYOUT.activeStrokeWidth : LAYOUT.nodeStrokeWidth + 0.5);

    for (const n of allNodes) {
      const isActive = active === n.aff;
      const isRelated = Boolean(relationships) && (n.aff === relationships.inClass || n.aff === relationships.crossClass);
      const dimmed = active && !isActive && !isRelated;
      const { g, circle } = affinityNodes[n.aff];
      g.setAttribute("opacity", dimmed ? LAYOUT.dimmedOpacity : 1);
      circle.setAttribute("stroke-width", isActive || selected === n.aff ? LAYOUT.activeStrokeWidth : LAYOUT.nodeStrokeWidth);
    }
  }

  // ---- Side panel + banner + action buttons: plain HTML, rebuilt each update -- nothing here
  // has its own hover listener, so nothing is ever mid-gesture when this replaces it. ----
  function updatePanels(active, relationships, weaknesses) {
    const infoChildren = [];
    if (!active) {
      infoChildren.push(h("p", { class: "typechart-hint" }, STRINGS.typeChart.hoverHint));
    } else if (active === "Wark") {
      infoChildren.push(h("div", { class: "typechart-info-title" }, [
        h("span", { class: "typechart-dot", style: `background:${WARK_COLOR}` }),
        h("h2", {}, STRINGS.typeChart.warkName),
      ]));
      infoChildren.push(h("p", { class: "typechart-info-text" }, STRINGS.typeChart.warkBlurb));
    } else {
      const cls = classOfAffinity(active);
      infoChildren.push(h("div", { class: "typechart-info-title" }, [
        h("span", { class: "typechart-dot", style: `background:${TC_AFFINITY_COLOR[active]}` }),
        h("h2", {}, active),
        h("span", { class: "typechart-info-class" }, cls),
      ]));
      infoChildren.push(h("p", { class: "typechart-info-text" }, STRINGS.typeChart.strongAgainst(TC_BEATS[active].inClass, TC_BEATS[active].crossClass)));
      infoChildren.push(h("p", { class: "typechart-info-text" }, STRINGS.typeChart.weakAgainst(weaknesses.inClass, weaknesses.crossClass)));
      infoChildren.push(h("p", { class: "typechart-info-text typechart-info-small" }, STRINGS.typeChart.classBonus(cls, TC_CLASSES[cls].beatsClass, TC_CLASS_WEAKNESS[cls])));
    }

    if (selected) {
      const wantsWark = selected === "Wark";
      const affordable = !wantsWark || canAffordWark();
      if (!affordable) infoChildren.push(h("p", { class: "typechart-warn" }, STRINGS.typeChart.warkInsufficientTokens));

      const lockBtn = h("button", { class: "primary" }, locking ? STRINGS.typeChart.lockingIn : STRINGS.typeChart.lockIn);
      if (locking || !affordable) lockBtn.disabled = true;
      lockBtn.addEventListener("click", async () => {
        locking = true; error = ""; update();
        try {
          await onLock(wantsWark ? "Wark" : classOfAffinity(selected), selected);
        } catch (e) {
          locking = false; error = e.message; update();
        }
      });
      const clearBtn = h("button", { class: "secondary" }, STRINGS.typeChart.clearSelection);
      clearBtn.addEventListener("click", () => { selected = null; error = ""; update(); });
      infoChildren.push(h("div", { class: "typechart-actions" }, [lockBtn, clearBtn]));
    }

    if (error) infoChildren.push(h("div", { class: "error-box show" }, error));

    if (cancelable) {
      const cancelBtn = h("button", { class: "secondary" }, STRINGS.typeChart.cancel);
      cancelBtn.addEventListener("click", onCancel);
      infoChildren.push(h("div", { class: "typechart-actions" }, [cancelBtn]));
    }

    infoPanel.innerHTML = "";
    for (const child of infoChildren) infoPanel.appendChild(child);

    let bottomInfo = null;
    if (hoveredClass) {
      bottomInfo = { name: hoveredClass, color: TC_CLASS_COLOR[hoveredClass], stats: TC_CLASSES[hoveredClass] };
    } else if (active === "Wark") {
      bottomInfo = { name: STRINGS.typeChart.warkName, color: WARK_COLOR, stats: WARK_STATS, descriptor: STRINGS.typeChart.warkDescriptor };
    } else if (active) {
      const cls = classOfAffinity(active);
      bottomInfo = { name: active, color: TC_AFFINITY_COLOR[active], className: cls, stats: TC_CLASSES[cls], descriptor: STRINGS.typeChart.affinityDescriptors[active] };
    }
    banner.style.borderTopColor = bottomInfo ? bottomInfo.color : "#334155";
    bannerInner.innerHTML = "";
    if (bottomInfo) {
      bannerInner.appendChild(h("div", { class: "typechart-banner-top" }, [
        h("h2", { style: `color:${bottomInfo.color}` }, bottomInfo.name),
        bottomInfo.className ? h("span", { class: "typechart-banner-class" }, bottomInfo.className) : null,
        h("span", { class: "typechart-banner-stats" }, STRINGS.typeChart.defenseStat(bottomInfo.stats.defense, bottomInfo.stats.maxMana)),
      ]));
      bannerInner.appendChild(h("p", { class: "typechart-banner-descriptor" }, bottomInfo.descriptor || " "));
    } else {
      bannerInner.appendChild(h("p", { class: "typechart-banner-prompt" }, STRINGS.typeChart.hoverPrompt));
    }
  }

  function update() {
    const active = activeAffinityOrWark();
    const relationships = active && active !== "Wark" ? TC_BEATS[active] : null;
    const weaknesses = active && active !== "Wark" ? TC_WEAKNESS[active] : null;
    updateSvg(active, relationships, weaknesses);
    updatePanels(active, relationships, weaknesses);
  }

  update();
}

window.renderTypeChartScreen = renderTypeChartScreen;
