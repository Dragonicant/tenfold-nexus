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
const WARK_STATS = { defense: 140, maxMana: 50 };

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
  Water: "#38BDF8", Fire: "#ff7300", Nature: "#4fb79a",
  Slash: "#F87171", Stab: "#fea55d", Smash: "#FF6EC7",
  Bow: "#B5E23C", HeavyCrossbow: "#c98b12", LightCrossbow: "#e2d99c",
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

// Colored inline spans for the info panel's strong/weak/class-bonus sentences -- each name reads
// in its own hex, matching how the diagram itself uses color to carry real matchup information
// rather than as decoration. `h()` treats a mix of strings and elements as ordinary children.
function affWord(aff) {
  return h("strong", { style: `color:${TC_AFFINITY_COLOR[aff]}` }, aff);
}
function classWord(cls) {
  return h("strong", { style: `color:${TC_CLASS_COLOR[cls]}` }, cls);
}

// ============================================================
// ICONOGRAPHY -- official design handoff (design_handoff_type_icons/icons/detail/*.svg), not
// redrawn by eye. Path data transcribed verbatim from that handoff per its own README ("the SVG
// path data is the source of truth"): container = class silhouette (disc/diamond/hexagon/kite
// shield), glyph = a darker carved tone of the plate colour ("shade" in types.json, not a
// computed approximation), accent = a thin highlight stroke in the plate colour itself. Every
// icon shares the same 24x24 local box centered at (12,12), so one transform maps any of them
// onto a node: translate to (cx-r, cy-r), scale by r/12.
// ============================================================
const TYPE_ICONS = {
  Water: {
    shade: "#14405d",
    container: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z",
    glyph: [{ d: "M12 3.8 16.9 11.3A5.8 5.8 0 1 1 7.1 11.3zM17.6 15.4a1.5 1.5 0 1 0 0 3 1.5 1.5 0 1 0 0-3zM6.6 16.6a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 1 0 0-2.2z", fillRule: "evenodd" }],
    accent: [{ d: "M9.6 13.4A2.8 2.8 0 0 1 11.3 10.9", strokeWidth: 1.1 }],
  },
  Fire: {
    shade: "#502a12",
    container: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z",
    glyph: [{ d: "M12.7 4.2C12.9 7.4 15.7 8.6 16.5 11.3 17.7 15.1 15.2 18.8 11.6 18.8 8.3 18.8 6.1 16.3 6.5 13 6.7 11.4 7.5 10.3 8.6 9.3 8.4 10.6 8.8 11.6 9.7 12.2 9 8.9 10.2 6.1 12.7 4.2zM12 11.9C12.9 13.3 14 13.9 14 15.5 14 17 12.9 18 11.6 18 10.3 18 9.3 17 9.5 15.5 9.6 14.3 11 13.7 12 11.9zM17.1 5.9a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 1 0 0-2.6z", fillRule: "evenodd" }],
  },
  Nature: {
    shade: "#1b3f40",
    container: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z",
    glyph: [{ d: "M6.9 17.1C6.9 11.5 11.5 6.9 17.1 6.9 17.1 12.5 12.5 17.1 6.9 17.1zM7.3 17.3 6.2 18.4 5.6 17.8 6.7 16.7z", fillRule: "evenodd" }],
    accent: [{ d: "M7.7 16.3 16.3 7.7M10.6 13.4 12.6 15.4M13.4 10.6 11.4 8.6", strokeWidth: 1 }],
  },
  Slash: {
    shade: "#4e2a34",
    container: "M12 1.6 22.4 12 12 22.4 1.6 12z",
    glyph: [{ d: "M11.2 14.2 15.9 9.5 16.2 7.8 14.5 8.1 9.8 12.8zM12.5 15.4 8.6 11.5 7.9 12.2 11.8 16.1zM10.1 14.7 8.8 16 7.9 15.1 9.2 13.8zM8 14.9 9.1 16 8 17.1 6.9 16z", fillRule: "evenodd" }],
  },
  Stab: {
    shade: "#50392e",
    container: "M12 1.6 22.4 12 12 22.4 1.6 12z",
    glyph: [{ d: "M12 5.4 13.5 13.3H10.5zM9 13.7h6v1.5H9zM11.2 15.2h1.6v3.1h-1.6zM10.8 18.3h2.4v1.3h-2.4z", fillRule: "evenodd" }],
    accent: [{ d: "M12 9.6 12 12.5", strokeWidth: 0.55 }],
  },
  Smash: {
    shade: "#50294e",
    container: "M12 1.6 22.4 12 12 22.4 1.6 12z",
    glyph: [{ d: "M7.4 8.2h9.2v4.2H7.4zM11.2 12.4h1.6v5.4h-1.6zM10.5 17.8h3v1.2h-3z", fillRule: "evenodd" }],
    accent: [{ d: "M9.8 8.6 9.8 12M14.2 8.6 14.2 12", strokeWidth: 0.9 }],
  },
  Bow: {
    shade: "#3a4c24",
    container: "M12 1.6 21 6.8v10.4L12 22.4 3 17.2V6.8z",
    glyph: [{ d: "M8.2 11.4h7.4v1.2H8.2zM15.2 10.4 18.4 12 15.2 13.6zM8.2 10.6 9.8 11.4 9.8 12.6 8.2 13.4z", fillRule: "evenodd" }],
    accent: [{ d: "M8.4 5.8A7.2 7.2 0 0 1 8.4 18.2M8.4 5.8 8.4 18.2", strokeWidth: 1.5, shadeStroke: true }],
  },
  HeavyCrossbow: {
    shade: "#403118",
    container: "M12 1.6 21 6.8v10.4L12 22.4 3 17.2V6.8z",
    glyph: [{ d: "M11 8.6h2v9h-2zM10 16.8h4v2.1h-4zM9.3 5.6h1.1v4.2H9.3zM13.6 5.6h1.1v4.2h-1.1zM9.85 3.8 10.85 5.9H8.85zM14.15 3.8 15.15 5.9h-2z", fillRule: "evenodd" }],
    accent: [{ d: "M5 10.4A13.5 13.5 0 0 1 19 10.4", strokeWidth: 2.6, shadeStroke: true }, { d: "M5.8 9.9 12 11.3 18.2 9.9", strokeWidth: 1.1 }],
  },
  LightCrossbow: {
    shade: "#474941",
    container: "M12 1.6 21 6.8v10.4L12 22.4 3 17.2V6.8z",
    glyph: [{ d: "M11.3 7h1.4v10.4h-1.4zM10.4 16.8h3.2v1.8h-3.2zM11.5 5.2h1v4.4h-1zM12 3.4 13.2 5.8h-2.4z", fillRule: "evenodd" }],
    accent: [{ d: "M6.2 9.2A8.6 8.6 0 0 1 17.8 9.2", strokeWidth: 1.5, shadeStroke: true }, { d: "M6.8 8.8 12 10.3 17.2 8.8", strokeWidth: 0.9 }],
  },
  Wark: {
    shade: "#303949",
    container: "M4.6 2.1C6.6 7.5 9.9 7.1 12 1.9 14.1 7.1 17.4 7.5 19.4 2.1 21 9.4 17.7 17.8 12 22.1 6.3 17.8 3 9.4 4.6 2.1z",
    glyph: [{ d: "M10.9 6.6h2.2v10.4h-2.2zM6.4 10.9h11.2v2.2H6.4zM12 9.1a2.9 2.9 0 1 0 0 5.8 2.9 2.9 0 1 0 0-5.8z", fillRule: "evenodd" }],
  },
};

// Builds one node's full icon (container + glyph + accent strokes) at (cx, cy) with "radius" r.
// Returns { g, container } -- `container` is the live plate path, still the element hover/select
// styling (stroke-width) toggles, exactly as the old hand-drawn shapes did.
function iconGroup(type, cx, cy, r, color) {
  const spec = TYPE_ICONS[type];
  const container = svgEl("path", { d: spec.container, fill: color });
  const children = [container];
  for (const p of spec.glyph) {
    const attrs = { d: p.d, fill: spec.shade };
    if (p.fillRule) attrs["fill-rule"] = p.fillRule;
    children.push(svgEl("path", attrs));
  }
  for (const p of spec.accent || []) {
    children.push(svgEl("path", { d: p.d, fill: "none", stroke: p.shadeStroke ? spec.shade : color, "stroke-width": p.strokeWidth, "stroke-linecap": "round" }));
  }
  const g = svgEl("g", { transform: `translate(${cx - r},${cy - r}) scale(${r / 12})` }, children);
  return { g, container };
}

// Renders the full-screen picker into `container` (clearing whatever was there).
//
// opts:
//   heading     - string shown above the diagram (first-pick vs. add-another-fighter wording)
//   tokens      - { magic_tokens, melee_tokens, ranged_tokens }, to gray out Wark when unaffordable
//   cancelable  - whether a Cancel button appears (false for the mandatory first-fighter gate)
//   isFirstPick - true for that same mandatory first-fighter gate -- Wark's usual token toll is
//                 waived for a brand-new player's very first character (see
//                 EARLY_GAME_TRACK_DESIGN_v2.md's Wark starter track; the server enforces this
//                 for real via "does this account already own a character," this just matches
//                 that same rule client-side so the picker doesn't wrongly gray Wark out)
//   onCancel    - called if Cancel is clicked
//   onLock      - async (cls, aff) => void; called when "Lock in this fighter" is clicked.
//                 Throwing an Error(message) surfaces that message inline and re-enables the button.
function renderTypeChartScreen(container, opts) {
  const { heading, tokens, cancelable = false, isFirstPick = false, onCancel = () => {}, onLock } = opts;
  container.className = "typechart-screen";
  container.innerHTML = "";

  let hovered = null, selected = null, hoveredClass = null, locking = false, error = "";

  function canAffordWark() {
    return isFirstPick || (tokens.magic_tokens >= 1 && tokens.melee_tokens >= 1 && tokens.ranged_tokens >= 1);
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

  // Wark -- dead center, deliberately disconnected: no arrows in or out. Kite-shield container,
  // same silhouette family as its existing hover badge above.
  const warkIcon = iconGroup("Wark", center, center, LAYOUT.nodeSize, WARK_COLOR);
  warkIcon.container.setAttribute("stroke", WARK_COLOR);
  warkIcon.container.setAttribute("stroke-width", LAYOUT.nodeStrokeWidth + 0.5);
  const warkNode = svgEl("g", {
    "data-aff": "Wark",
    onmouseenter: () => { hovered = "Wark"; update(); },
    onmouseleave: () => { hovered = null; update(); },
    onclick: () => { selected = selected === "Wark" ? null : "Wark"; error = ""; update(); },
  }, [
    svgEl("circle", { cx: center, cy: center, r: LAYOUT.nodeSize + 6, fill: "none", stroke: WARK_COLOR, "stroke-width": 1, "stroke-dasharray": "2 4" }),
    warkIcon.g,
  ]);
  warkNode.style.cursor = "pointer";
  svg.appendChild(warkNode);
  const warkShape = warkIcon.container; // the toggled element -- kept under its old name below

  // Affinity nodes -- container shape follows the affinity's own class (disc/diamond/hexagon),
  // with the official carved glyph, no text label (the glyph carries the identity on its own).
  // Selected state switches the ring to amber (#fbbf24), matching the design handoff's own
  // selected-state rule.
  const affinityNodes = {};
  for (const n of allNodes) {
    const color = TC_AFFINITY_COLOR[n.aff];
    const icon = iconGroup(n.aff, n.x, n.y, LAYOUT.nodeSize, color);
    icon.container.setAttribute("stroke", color);
    icon.container.setAttribute("stroke-width", LAYOUT.nodeStrokeWidth);
    const g = svgEl("g", {
      "data-aff": n.aff,
      onmouseenter: () => { hovered = n.aff; update(); },
      onmouseleave: () => { hovered = null; update(); },
      onclick: () => { selected = selected === n.aff ? null : n.aff; error = ""; update(); },
    }, [icon.g]);
    g.style.cursor = "pointer";
    affinityNodes[n.aff] = { g, shape: icon.container };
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
    warkShape.setAttribute("stroke-width", selected === "Wark" ? LAYOUT.activeStrokeWidth : LAYOUT.nodeStrokeWidth + 0.5);
    warkShape.setAttribute("stroke", selected === "Wark" ? "#fbbf24" : WARK_COLOR);

    for (const n of allNodes) {
      const isActive = active === n.aff;
      const isRelated = Boolean(relationships) && (n.aff === relationships.inClass || n.aff === relationships.crossClass);
      const dimmed = active && !isActive && !isRelated;
      const { g, shape } = affinityNodes[n.aff];
      g.setAttribute("opacity", dimmed ? LAYOUT.dimmedOpacity : 1);
      shape.setAttribute("stroke-width", isActive || selected === n.aff ? LAYOUT.activeStrokeWidth : LAYOUT.nodeStrokeWidth);
      shape.setAttribute("stroke", selected === n.aff ? "#fbbf24" : TC_AFFINITY_COLOR[n.aff]);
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
      if (isFirstPick) infoChildren.push(h("p", { class: "typechart-info-text typechart-info-small" }, STRINGS.typeChart.warkFirstPickFree));
    } else {
      const cls = classOfAffinity(active);
      infoChildren.push(h("div", { class: "typechart-info-title" }, [
        h("span", { class: "typechart-dot", style: `background:${TC_AFFINITY_COLOR[active]}` }),
        h("h2", {}, active),
        h("span", { class: "typechart-info-class" }, cls),
      ]));
      const beats = TC_BEATS[active];
      const beatsClass = TC_CLASSES[cls].beatsClass, weakClass = TC_CLASS_WEAKNESS[cls];
      infoChildren.push(h("p", { class: "typechart-info-text" }, [
        STRINGS.typeChart.strongAgainst.prefix,
        affWord(beats.inClass), STRINGS.typeChart.strongAgainst.middle, affWord(beats.crossClass),
        STRINGS.typeChart.strongAgainst.suffix,
      ]));
      infoChildren.push(h("p", { class: "typechart-info-text" }, [
        STRINGS.typeChart.weakAgainst.prefix,
        affWord(weaknesses.inClass), STRINGS.typeChart.weakAgainst.middle, affWord(weaknesses.crossClass),
        STRINGS.typeChart.weakAgainst.suffix,
      ]));
      infoChildren.push(h("p", { class: "typechart-info-text typechart-info-small" }, [
        STRINGS.typeChart.classBonus.prefix, classWord(cls),
        STRINGS.typeChart.classBonus.middle1, classWord(beatsClass),
        STRINGS.typeChart.classBonus.middle2, classWord(weakClass),
        STRINGS.typeChart.classBonus.suffix,
      ]));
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

  // Shrinks the diagram to fit above the fixed bottom banner AND beside the info panel, instead
  // of overflowing into a page scroll -- the rest of this app never scrolls the whole screen
  // (every other panel scrolls internally instead), so this screen shouldn't either except as a
  // last-resort safety net on a genuinely tiny viewport.
  //
  // Two independent budgets, and the diagram gets whichever is tighter:
  //  - width: .typechart-body is a 3-column grid (empty spacer | diagram | info panel) with the
  //    two outer columns forced equal, which is what keeps the diagram itself dead-center
  //    regardless of the info panel's width (see the CSS) -- but that means the diagram's
  //    available width is bodyWidth minus TWO reserved-panel-widths (the real one on the right,
  //    plus its mirror spacer on the left) and TWO gaps, not one of each like a simple two-up
  //    flex row would need. Capping svgWrap's own max-width to that up front avoids the info
  //    panel (or its mirror) ever being squeezed below its own min-width.
  //  - height: heading + subtitle + the diagram itself must fit within .typechart-screen's own
  //    content box (measured from its real padding, not a duplicated constant, so this stays
  //    correct if that CSS ever changes).
  const INFO_PANEL_RESERVE = 240 + 18 * 2 + 2; // min-width + padding + border (no gap -- added separately below)
  const GRID_GAP = 28;
  function fitDiagram() {
    if (!document.body.contains(svg)) { window.removeEventListener("resize", fitDiagram); return; }
    svgWrap.style.maxWidth = "";
    svg.style.width = "";
    svg.style.height = "";
    const bodyWidth = svgWrap.parentElement.getBoundingClientRect().width;
    const widthBudget = Math.min(LAYOUT.svgMaxWidth, bodyWidth - 2 * INFO_PANEL_RESERVE - 2 * GRID_GAP);
    const screenStyle = getComputedStyle(container);
    const screenPadding = parseFloat(screenStyle.paddingTop) + parseFloat(screenStyle.paddingBottom);
    // The heading/subtitle's wrapped height depends on the width svgWrap is about to get, and
    // that width itself depends on how much vertical room they leave -- e.g. the subtitle
    // sentence sits on one line at a wide widthBudget but wraps to two once the diagram actually
    // narrows to fit that height, which then leaves *less* room than first computed. Settle both
    // together instead of measuring once at the wrong (too-wide) width; converges in 1-2 passes
    // in practice, capped at 4 as a safety net against oscillation.
    let size = widthBudget;
    for (let i = 0; i < 4; i++) {
      svgWrap.style.maxWidth = `${size}px`;
      svg.style.width = "100%";
      // Distance from svgWrap's own top edge to the svg's top edge -- i.e. whatever room the
      // heading + subtitle actually take at this width, margins included, without having to
      // duplicate their CSS margin values here (getBoundingClientRect().height alone would miss
      // those margins).
      const chromeHeight = svg.getBoundingClientRect().top - svgWrap.getBoundingClientRect().top;
      const heightBudget = window.innerHeight - screenPadding - chromeHeight;
      const next = Math.max(240, Math.min(widthBudget, heightBudget));
      if (Math.abs(next - size) < 1) { size = next; break; }
      size = next;
    }
    svgWrap.style.maxWidth = `${size}px`;
    svg.style.width = `${size}px`;
    svg.style.height = `${size}px`;
  }

  update();
  fitDiagram();
  window.addEventListener("resize", fitDiagram);
}

// Badge tier -- the same official design handoff, its smaller/simpler sibling of TYPE_ICONS
// above (container + carved glyph only, no accent highlight strokes), meant for exactly this
// kind of 24px-and-under inline use per the handoff's own README ("minimum detail, maximum
// legibility"). Used wherever a type needs to be identified at a glance outside the main
// diagram -- e.g. the dashboard's roster rows -- in place of a plain color dot.
const TYPE_ICONS_BADGE = {
  Water: { shade: "#14405d", container: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z", glyph: "M12 4.6 16.3 10.9A5 5 0 1 1 7.7 10.9z" },
  Fire: { shade: "#502a12", container: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z", glyph: "M12.7 4.2C12.9 7.4 15.7 8.6 16.5 11.3 17.7 15.1 15.2 18.8 11.6 18.8 8.3 18.8 6.1 16.3 6.5 13 6.7 11.4 7.5 10.3 8.6 9.3 8.4 10.6 8.8 11.6 9.7 12.2 9 8.9 10.2 6.1 12.7 4.2zM12 11.9C12.9 13.3 14 13.9 14 15.5 14 17 12.9 18 11.6 18 10.3 18 9.3 17 9.5 15.5 9.6 14.3 11 13.7 12 11.9z" },
  Nature: { shade: "#1b3f40", container: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z", glyph: "M6.9 17.1C6.9 11.5 11.5 6.9 17.1 6.9 17.1 12.5 12.5 17.1 6.9 17.1zM8.1 16.5 16 8.6 15.4 8 7.5 15.9z" },
  Slash: { shade: "#4e2a34", container: "M12 1.6 22.4 12 12 22.4 1.6 12z", glyph: "M6.9 15.1 15.1 6.9 17.1 8.9 8.9 17.1z" },
  Stab: { shade: "#50392e", container: "M12 1.6 22.4 12 12 22.4 1.6 12z", glyph: "M12 5.8 14.5 15.6H9.5zM9 16.6h6v1.5H9z" },
  Smash: { shade: "#50294e", container: "M12 1.6 22.4 12 12 22.4 1.6 12z", glyph: "M7.2 8.2h9.6v5.4H7.2zM11 13.6h2v5h-2z" },
  Bow: { shade: "#3a4c24", container: "M12 1.6 21 6.8v10.4L12 22.4 3 17.2V6.8z", glyph: "M8.6 5.6A9 9 0 0 1 8.6 18.4M8.6 5.6 8.6 18.4M9.4 12 16.8 12", stroke: 1.8 },
  HeavyCrossbow: { shade: "#403118", container: "M12 1.6 21 6.8v10.4L12 22.4 3 17.2V6.8z", glyph: "M7 9.6A8 8 0 0 1 17 9.6M9.8 8.2 9.8 17.4M14.2 8.2 14.2 17.4", stroke: 2.6 },
  LightCrossbow: { shade: "#474941", container: "M12 1.6 21 6.8v10.4L12 22.4 3 17.2V6.8z", glyph: "M5.6 9.4A9.5 9.5 0 0 1 18.4 9.4M12 7.4 12 17.6", stroke: 1.4 },
  Wark: { shade: "#303949", container: "M4.6 2.1C6.6 7.5 9.9 7.1 12 1.9 14.1 7.1 17.4 7.5 19.4 2.1 21 9.4 17.7 17.8 12 22.1 6.3 17.8 3 9.4 4.6 2.1z", glyph: "M7.4 10.7h9.2v2.6H7.4z" },
};
// Builds a standalone small <svg> (viewBox 0 0 24 24, sized to sizePx) for one type's badge --
// unlike iconGroup above, this isn't placed on the diagram, so it needs no cx/cy/scale transform,
// just its own fill (plate) and stroke (shade) colors, matching TC_AFFINITY_COLOR/WARK_COLOR.
function renderBadgeIcon(type, sizePx, plateColor) {
  const spec = TYPE_ICONS_BADGE[type];
  const color = plateColor || TC_AFFINITY_COLOR[type] || WARK_COLOR;
  const children = [svgEl("path", { d: spec.container, fill: color })];
  if (spec.stroke) children.push(svgEl("path", { d: spec.glyph, fill: "none", stroke: spec.shade, "stroke-width": spec.stroke, "stroke-linecap": "round", "stroke-linejoin": "round" }));
  else children.push(svgEl("path", { d: spec.glyph, fill: spec.shade, "fill-rule": "evenodd" }));
  return svgEl("svg", { viewBox: "0 0 24 24", width: sizePx, height: sizePx, style: "flex-shrink:0;display:block;" }, children);
}

window.renderTypeChartScreen = renderTypeChartScreen;
window.renderBadgeIcon = renderBadgeIcon;
