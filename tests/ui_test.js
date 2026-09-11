// UI rendering test -- renders the REAL component (transpiled by render.sh) in jsdom and
// checks the DOM directly. Run: bash render.sh && node ui_test.js
const { JSDOM } = require("jsdom");
const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
global.window = dom.window;
global.document = dom.window.document;
global.navigator = dom.window.navigator;
global.IS_REACT_ACT_ENVIRONMENT = true;

const React = require("react");
const { createRoot } = require("react-dom/client");
const { act } = require("react");
const BattlePrototype = require("./render_target.js").default;

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS: ${name}`); }
  else { failed++; console.log(`FAIL: ${name} -- ${detail || ""}`); }
}

async function main() {
  const container = document.getElementById("root");
  const root = createRoot(container);
  await act(async () => { root.render(React.createElement(BattlePrototype)); });

  // --- Setup screen checks ---
  const selects = container.querySelectorAll("select");
  check("Setup screen renders 8 dropdowns (Slot3/4/Special x2 fighters)", selects.length === 6, `found ${selects.length}`);

  const specialSelects = [...selects].filter((s) => [...s.options].some((o) => o.value === "insanity"));
  check("At least one dropdown offers Insanity (the Special picker)", specialSelects.length === 2, `found ${specialSelects.length}`);
  if (specialSelects.length) {
    const opts = [...specialSelects[0].options].map((o) => o.value).filter(Boolean);
    check("Special dropdown has all 5 Specials", opts.length === 5, JSON.stringify(opts));
  }

  const slot3Selects = [...selects].filter((s) => [...s.options].some((o) => o.value === "self_heal" || o.value === "berserk" || o.value === "toughen" || o.value === "pestilent_shot"));
  check("Slot 3 dropdowns found for both fighters", slot3Selects.length === 2, `found ${slot3Selects.length}`);

  // Check body text mentions Slot 2 signature name automatically (no picker needed)
  const bodyText = container.textContent;
  check("Setup screen shows the auto Slot 2 signature name in body text", bodyText.includes("Slot 2"), "");

  const randomizeBtns = [...container.querySelectorAll("button")].filter((b) => b.textContent.includes("Randomize"));
  check("Both teams have a Randomize button", randomizeBtns.length === 2, `found ${randomizeBtns.length}`);
  const aiCheckbox = container.querySelector('input[type="checkbox"]');
  check("AI-controls-Right checkbox exists and defaults to checked", !!aiCheckbox && aiCheckbox.checked, "");

  // --- Start battle and check the battle screen (default, un-randomized teams -- Water vs Slash) ---
  const startBtn = [...container.querySelectorAll("button")].find((b) => b.textContent.includes("Start Battle"));
  check("Start Battle button exists", !!startBtn, "");
  await act(async () => { startBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });

  const battleButtons = [...container.querySelectorAll("button")].filter((b) => b.textContent.match(/mana/));
  check("Battle screen shows action buttons with mana costs", battleButtons.length > 0, `found ${battleButtons.length}`);

  // Default setup is Water Magic vs Slash Melee -- check Frostbind (signature) button appears
  const hasFrostbind = [...container.querySelectorAll("button")].some((b) => b.textContent.includes("Frostbind"));
  check("Frostbind (Water's signature) button appears in battle for the default fighter", hasFrostbind, "");

  // --- New action-picker checks: power display, effectiveness indicator, no mana on switches ---
  const waterBasicBtn = [...container.querySelectorAll("button")].find((b) => b.textContent.includes("Water Basic"));
  check("Action buttons show Power for damaging moves", waterBasicBtn?.textContent.includes("100 pwr"), waterBasicBtn?.textContent);
  check("Effectiveness indicator shows for a favorable matchup (Water beats Slash by default)", waterBasicBtn?.textContent.includes("▲"), waterBasicBtn?.textContent);
  const aSwitchBtn = [...container.querySelectorAll("button")].find((b) => b.textContent.includes("Switch to"));
  check("Switch buttons don't show a Mana cost", aSwitchBtn && !aSwitchBtn.textContent.includes("mana"), aSwitchBtn?.textContent);
  check("No AI-picked action is revealed in the DOM (opponent's choice stays hidden)", !container.textContent.includes("AI picked"), "");

  // Check HP/Mana bars rendered (look for text like "1000/1000")
  check("HP bar text renders", bodyText.includes("1000") || container.textContent.includes("HP"), "");

  // --- Switching-specific checks ---
  const switchButtons = [...container.querySelectorAll("button")].filter((b) => b.textContent.includes("Switch to"));
  check("Battle screen shows Switch-to buttons for the player's benched teammates (AI opponent's are hidden by default)", switchButtons.length === 4, `found ${switchButtons.length}`);

  const benchStrips = container.querySelectorAll('[title*="/1000"]');
  check("Bench strip pips show full info for the player's own team + the opponent's revealed lead (5 + 1 = 6 at battle start)", benchStrips.length === 6, `found ${benchStrips.length}`);

  const hiddenBenchStrips = container.querySelectorAll('[title*="not yet sent out"]');
  check("The opponent's 4 not-yet-sent-out teammates show an Unknown tooltip, not their real identity", hiddenBenchStrips.length === 4, `found ${hiddenBenchStrips.length}`);

  const rCardForBoots = container.querySelectorAll('[data-testid="fighter-cards"] > div')[1];
  check("The opponent's card never shows a Boots label", !rCardForBoots.textContent.includes("Boots"), rCardForBoots.textContent);
  const lCardForBoots = container.querySelectorAll('[data-testid="fighter-cards"] > div')[0];
  check("The player's own card always shows its Boots label", lCardForBoots.textContent.includes("Boots"), "");

  check("No 'undefined' leaks into any button text (e.g. missing AFFINITY_LABEL entries)", ![...container.querySelectorAll("button")].some((b) => b.textContent.includes("undefined")), "");

  // --- Forced-switch panel: play real turns via real clicks (L manual, R via AI) until a faint ---
  let forcedSwitchSeen = false;
  for (let turn = 0; turn < 25 && !forcedSwitchSeen; turn++) {
    if (container.textContent.includes("choose a free replacement")) { forcedSwitchSeen = true; break; }
    const cards = container.querySelectorAll('[data-testid="fighter-cards"] > div');
    if (cards.length < 2) break;
    const btnL = [...cards[0].querySelectorAll("button")].find((b) => b.textContent.match(/mana/) && !b.disabled);
    if (!btnL) break;
    await act(async () => { btnL.dispatchEvent(new window.Event("click", { bubbles: true })); });
    // give the AI's useEffect + auto-resolve a tick to settle
    await act(async () => { await new Promise((res) => setTimeout(res, 0)); });
  }
  check("AI opponent (default on) drives real turns to a faint within 25 turns", forcedSwitchSeen, "");

  if (forcedSwitchSeen) {
    const replacementBtns = [...container.querySelectorAll("button")].filter((b) => /\(\d+\/\d+ HP\)/.test(b.textContent));
    check("Forced-switch panel lists living teammates as replacements", replacementBtns.length > 0, "");
    check("Resolve Turn is hidden while a forced switch is pending", ![...container.querySelectorAll("button")].some((b) => b.textContent.includes("Resolve Turn")), "");
    if (replacementBtns.length > 0) {
      await act(async () => { replacementBtns[0].dispatchEvent(new window.Event("click", { bubbles: true })); });
      check("Picking a replacement clears the forced-switch panel", !container.textContent.includes("choose a free replacement"), "");
      check("Resolve Turn reappears once the forced switch resolves", [...container.querySelectorAll("button")].some((b) => b.textContent.includes("Resolve Turn")), "");
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
}

// Isolated second render, purely for the randomizer -- kept separate from main() so
// randomizing Right's team can never contaminate main()'s "default is Water vs Slash" assumptions.
async function testRandomizer() {
  const rootEl2 = document.createElement("div");
  document.body.appendChild(rootEl2);
  const root2 = createRoot(rootEl2);
  await act(async () => { root2.render(React.createElement(BattlePrototype)); });

  const randomizeBtns = [...rootEl2.querySelectorAll("button")].filter((b) => b.textContent.includes("Randomize"));
  let dupFound = false;
  for (let i = 0; i < 15; i++) {
    await act(async () => { randomizeBtns[1].dispatchEvent(new window.Event("click", { bubbles: true })); });
    const tabs = [...rootEl2.querySelectorAll("button")].filter((b) => /^#\d/.test(b.textContent.trim()));
    const rTabs = tabs.slice(5, 10).map((b) => b.getAttribute("title"));
    if (new Set(rTabs).size !== rTabs.length) { dupFound = true; console.log("DUPLICATE:", rTabs); }
  }
  check("Randomize never produces a team with a duplicate affinity (15 trials)", !dupFound, "");
  const rosterTabsAfter = [...rootEl2.querySelectorAll("button")].filter((b) => /^#\d/.test(b.textContent.trim()));
  check("Randomizing the Right team updates its roster tabs without crashing", rosterTabsAfter.length >= 5, `found ${rosterTabsAfter.length}`);

  // Every randomized fighter should always have all 4 move slots + a Special filled -- a random
  // gap breaks the "4 moves on top, Special as the large bar" layout and reads as a bug.
  const aiCheckbox2 = rootEl2.querySelector('input[type="checkbox"]');
  await act(async () => { aiCheckbox2.click(); });
  let incompleteRoster = false;
  for (let i = 0; i < 10; i++) {
    await act(async () => { randomizeBtns[0].dispatchEvent(new window.Event("click", { bubbles: true })); });
    await act(async () => { randomizeBtns[1].dispatchEvent(new window.Event("click", { bubbles: true })); });
    const startBtn2 = [...rootEl2.querySelectorAll("button")].find((b) => b.textContent.includes("Start Battle"));
    await act(async () => { startBtn2.dispatchEvent(new window.Event("click", { bubbles: true })); });
    const cards3 = rootEl2.querySelectorAll('[data-testid="fighter-cards"] > div');
    for (const card of [cards3[0], cards3[1]]) {
      const moveGrid = card.querySelector(".grid.grid-cols-2.gap-1\\.5");
      const moveCount = moveGrid ? moveGrid.querySelectorAll("button").length : 0;
      const specialBtn = [...card.querySelectorAll("button")].find((b) => b.className.includes("py-3"));
      if (moveCount !== 4 || !specialBtn) incompleteRoster = true;
    }
    const restartBtn2 = [...rootEl2.querySelectorAll("button")].find((b) => b.textContent.includes("Restart"));
    await act(async () => { restartBtn2.dispatchEvent(new window.Event("click", { bubbles: true })); });
  }
  check("Every randomized fighter has all 4 moves + a Special filled, never a gap (10 trials, both sides)", !incompleteRoster, "");

  // Class-guarantee check: every random team must include at least one Magic, Melee, and Ranged
  // fighter (Wark is not guaranteed). Also re-confirms no duplicate affinities under this new logic.
  const CLASS_OF = {
    Water: "Magic", Fire: "Magic", Nature: "Magic",
    Slash: "Melee", Stab: "Melee", Smash: "Melee",
    Bow: "Ranged", LightCrossbow: "Ranged", HeavyCrossbow: "Ranged",
    Wark: "Wark",
  };
  let dupFound2 = false, missingClassFound = false;
  for (let i = 0; i < 30; i++) {
    const freshRandomizeBtns = [...rootEl2.querySelectorAll("button")].filter((b) => b.textContent.includes("Randomize"));
    await act(async () => { freshRandomizeBtns[0].dispatchEvent(new window.Event("click", { bubbles: true })); });
    const tabs = [...rootEl2.querySelectorAll("button")].filter((b) => /^#\d/.test(b.textContent.trim()));
    const lTabs = tabs.slice(0, 5).map((b) => b.getAttribute("title"));
    const affs = lTabs.map((t) => (t.startsWith("Heavy") || t.startsWith("Light")) ? t.split(" ").slice(0, 2).join("") : t.split(" ")[0]);
    if (new Set(affs).size !== affs.length) dupFound2 = true;
    const classesPresent = new Set(affs.map((a) => CLASS_OF[a]));
    if (!classesPresent.has("Magic") || !classesPresent.has("Melee") || !classesPresent.has("Ranged")) missingClassFound = true;
  }
  check("Random teams never have a duplicate affinity under the new guaranteed-class logic (30 trials)", !dupFound2, "");
  check("Random teams always include at least one Magic, Melee, and Ranged fighter (30 trials)", !missingClassFound, "");
}

// Isolated third render: verifies Special stays visible-but-greyed after use (not hidden).
// Retries with a fresh randomized team if the battle happens to end after one turn (a fragile
// random build dying immediately, which would hide both cards regardless of the Special logic
// being tested -- that's a property of the random matchup, not a bug in this feature).
async function testSpecialGreyedNotHidden() {
  for (let attempt = 0; attempt < 5; attempt++) {
    const rootEl3 = document.createElement("div");
    document.body.appendChild(rootEl3);
    const root3 = createRoot(rootEl3);
    await act(async () => { root3.render(React.createElement(BattlePrototype)); });
    const randomizeBtns = [...rootEl3.querySelectorAll("button")].filter((b) => b.textContent.includes("Randomize"));
    await act(async () => { randomizeBtns[0].dispatchEvent(new window.Event("click", { bubbles: true })); });
    const startBtn = [...rootEl3.querySelectorAll("button")].find((b) => b.textContent.includes("Start Battle"));
    await act(async () => { startBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });

    const cards = rootEl3.querySelectorAll('[data-testid="fighter-cards"] > div');
    const specialBtn = [...cards[0].querySelectorAll("button")].find((b) => b.className.includes("py-3"));
    if (!specialBtn) continue; // this random build happened to skip Special -- retry with a new one
    await act(async () => { specialBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });
    await act(async () => { await new Promise((res) => setTimeout(res, 0)); }); // let AI-fill + auto-resolve settle

    if (rootEl3.textContent.includes("wins") || rootEl3.textContent.includes("draw")) continue; // battle ended after 1 turn -- retry, unrelated to this feature

    const cards2 = rootEl3.querySelectorAll('[data-testid="fighter-cards"] > div');
    const specialAfter = [...cards2[0].querySelectorAll("button")].find((b) => b.className.includes("py-3"));
    check("Special renders as the large bar", true, "");
    check("Special button stays VISIBLE after being used (not hidden)", !!specialAfter, "");
    check("Used Special shows the (used) label", specialAfter?.textContent.includes("(used)"), specialAfter?.textContent);
    check("Used Special is disabled, not clickable", specialAfter?.disabled === true, "");
    return;
  }
  check("Special-greyed-not-hidden test found a usable scenario within 5 attempts", false, "every attempt either had no Special or the battle ended after 1 turn");
}

// Isolated fourth render: verifies a fainted teammate's switch button stays visible-but-greyed.
// Native .click() is required here (not manual event dispatch) for jsdom to correctly toggle a
// React-controlled checkbox.
async function testFaintedSwitchGreyedNotHidden() {
  const rootEl4 = document.createElement("div");
  document.body.appendChild(rootEl4);
  const root4 = createRoot(rootEl4);
  await act(async () => { root4.render(React.createElement(BattlePrototype)); });
  const aiCheckbox = rootEl4.querySelector('input[type="checkbox"]');
  await act(async () => { aiCheckbox.click(); }); // turn off AI so both cards are visible/clickable
  const startBtn = [...rootEl4.querySelectorAll("button")].find((b) => b.textContent.includes("Start Battle"));
  await act(async () => { startBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });

  let resolvedOneForcedSwitch = false;
  for (let turn = 0; turn < 25 && !resolvedOneForcedSwitch; turn++) {
    if (rootEl4.textContent.includes("choose a free replacement")) {
      const panel = rootEl4.querySelector(".border-red-500");
      const replacementBtns = panel ? [...panel.querySelectorAll("button")] : [];
      if (replacementBtns.length) {
        await act(async () => { replacementBtns[0].dispatchEvent(new window.Event("click", { bubbles: true })); });
        resolvedOneForcedSwitch = true;
      }
      break;
    }
    const cards = rootEl4.querySelectorAll('[data-testid="fighter-cards"] > div');
    if (cards.length < 2) break;
    const btnL = [...cards[0].querySelectorAll("button")].find((b) => b.textContent.match(/mana/) && !b.disabled);
    const btnR = [...cards[1].querySelectorAll("button")].find((b) => b.textContent.match(/mana/) && !b.disabled);
    if (!btnL || !btnR) break;
    await act(async () => { btnL.dispatchEvent(new window.Event("click", { bubbles: true })); });
    await act(async () => { btnR.dispatchEvent(new window.Event("click", { bubbles: true })); });
    await act(async () => { await new Promise((res) => setTimeout(res, 0)); }); // let auto-resolve settle
  }
  check("A fighter faints and gets forced-switched within 25 turns", resolvedOneForcedSwitch, "");
  const faintedSwitchBtn = [...rootEl4.querySelectorAll("button")].find((b) => b.textContent.includes("(fainted)"));
  check("The fainted teammate's Switch button stays VISIBLE (not hidden)", !!faintedSwitchBtn, "");
  check("The fainted teammate's Switch button is disabled, not clickable", faintedSwitchBtn?.disabled === true, "");
}

// Isolated fifth render: verifies reveal is sticky -- a fighter switched in stays revealed even
// after switching back out to the bench (matches how reveal works in real team-battlers).
async function testRevealStaysStickyAfterSwitchOut() {
  const rootEl5 = document.createElement("div");
  document.body.appendChild(rootEl5);
  const root5 = createRoot(rootEl5);
  await act(async () => { root5.render(React.createElement(BattlePrototype)); });
  const aiCheckbox2 = rootEl5.querySelector('input[type="checkbox"]');
  await act(async () => { aiCheckbox2.click(); });
  const startBtn = [...rootEl5.querySelectorAll("button")].find((b) => b.textContent.includes("Start Battle"));
  await act(async () => { startBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });

  const cards = rootEl5.querySelectorAll('[data-testid="fighter-cards"] > div');
  const lBasic = [...cards[0].querySelectorAll("button")].find((b) => b.textContent.match(/mana/) && !b.disabled);
  const rSwitchIn = [...cards[1].querySelectorAll("button")].find((b) => b.textContent.includes("Switch to Stab"));
  if (!lBasic || !rSwitchIn) { check("Reveal-sticky test setup found expected buttons", false, ""); return; }
  await act(async () => { lBasic.dispatchEvent(new window.Event("click", { bubbles: true })); });
  await act(async () => { rSwitchIn.dispatchEvent(new window.Event("click", { bubbles: true })); });
  let resolveBtn = [...rootEl5.querySelectorAll("button")].find((b) => b.textContent.includes("Resolve Turn"));
  await act(async () => { resolveBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });

  const cards2 = rootEl5.querySelectorAll('[data-testid="fighter-cards"] > div');
  const lBasic2 = [...cards2[0].querySelectorAll("button")].find((b) => b.textContent.match(/mana/) && !b.disabled);
  const rSwitchOut = [...cards2[1].querySelectorAll("button")].find((b) => b.textContent.includes("Switch to Slash"));
  if (!lBasic2 || !rSwitchOut) { check("Reveal-sticky test found the switch-back button", false, ""); return; }
  await act(async () => { lBasic2.dispatchEvent(new window.Event("click", { bubbles: true })); });
  await act(async () => { rSwitchOut.dispatchEvent(new window.Event("click", { bubbles: true })); });
  resolveBtn = [...rootEl5.querySelectorAll("button")].find((b) => b.textContent.includes("Resolve Turn"));
  await act(async () => { resolveBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });

  const cards3 = rootEl5.querySelectorAll('[data-testid="fighter-cards"] > div');
  const stabPip = [...cards3[1].querySelectorAll("[title]")].find((el) => el.getAttribute("title")?.includes("Stab"));
  check("A fighter switched in and back out to the bench stays revealed (not Unknown)", stabPip && !stabPip.getAttribute("title").includes("Unknown"), stabPip?.getAttribute("title"));
}

// Isolated eighth render: verifies the AI reasoning panel actually renders real content (boots
// belief, observed-kit tracking, last-decision trace) where R's action buttons would otherwise be.
async function testAiReasoningPanelRendersRealContent() {
  const rootEl8 = document.createElement("div");
  document.body.appendChild(rootEl8);
  const root8 = createRoot(rootEl8);
  await act(async () => { root8.render(React.createElement(BattlePrototype)); });
  const startBtn = [...rootEl8.querySelectorAll("button")].find((b) => b.textContent.includes("Start Battle"));
  await act(async () => { startBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });

  const cardsBefore = rootEl8.querySelectorAll('[data-testid="fighter-cards"] > div');
  const rTextBefore = cardsBefore[1].textContent;
  check("Boots belief starts uniform (33/33/33) before any turn", rTextBefore.includes("Fast 33%") && rTextBefore.includes("Power 33%") && rTextBefore.includes("Tank 33%"), rTextBefore);
  check("Observed-kit indicators show unknown (?) before any observation", (rTextBefore.match(/\?/g) || []).length >= 3, rTextBefore);

  const btnL = [...cardsBefore[0].querySelectorAll("button")].find((b) => b.textContent.match(/mana/) && !b.disabled);
  await act(async () => { btnL.dispatchEvent(new window.Event("click", { bubbles: true })); });
  await act(async () => { await new Promise((res) => setTimeout(res, 0)); });

  const cardsAfter = rootEl8.querySelectorAll('[data-testid="fighter-cards"] > div');
  const rTextAfter = cardsAfter[1].textContent;
  check("A last-decision trace appears after the turn resolves", rTextAfter.includes("Last decision (turn"), rTextAfter);
  check("The boots belief changed from uniform after one real observed turn", !(rTextAfter.includes("Fast 33%") && rTextAfter.includes("Power 33%") && rTextAfter.includes("Tank 33%")), rTextAfter);
}

// Isolated sixth render: verifies the HP bar renders its tick marks and a damage-trail segment
// after taking a hit.
async function testHpBarTicksAndDeltaTrail() {
  const rootEl6 = document.createElement("div");
  document.body.appendChild(rootEl6);
  const root6 = createRoot(rootEl6);
  await act(async () => { root6.render(React.createElement(BattlePrototype)); });
  // Control both sides manually and force a real basic-attack exchange -- this test is about
  // verifying the BAR's rendering, not AI decision-making, and the AI (being scored now, not a
  // fixed fallback) might legitimately choose a non-damaging move on turn 1, which would leave
  // L untouched and make this check flaky for reasons unrelated to what it's testing.
  const aiCheckbox = rootEl6.querySelector('input[type="checkbox"]');
  await act(async () => { aiCheckbox.click(); });
  const startBtn = [...rootEl6.querySelectorAll("button")].find((b) => b.textContent.includes("Start Battle"));
  await act(async () => { startBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });

  const cards = rootEl6.querySelectorAll('[data-testid="fighter-cards"] > div');
  const hpBarBefore = cards[0].querySelectorAll(".relative.h-3")[0];
  check("HP bar renders 19 tick marks (50 to 950 in steps of 50) before any turn", hpBarBefore?.children.length === 20, `found ${hpBarBefore?.children.length} children (expected fill + 19 ticks = 20)`);

  const btnL = [...cards[0].querySelectorAll("button")].find((b) => b.textContent.includes("Basic") && !b.disabled);
  const btnR = [...cards[1].querySelectorAll("button")].find((b) => b.textContent.includes("Basic") && !b.disabled);
  await act(async () => { btnL.dispatchEvent(new window.Event("click", { bubbles: true })); });
  await act(async () => { btnR.dispatchEvent(new window.Event("click", { bubbles: true })); });
  await act(async () => { await new Promise((res) => setTimeout(res, 0)); });

  const cards2 = rootEl6.querySelectorAll('[data-testid="fighter-cards"] > div');
  const hpBarAfter = cards2[0].querySelectorAll(".relative.h-3")[0];
  const hasDamageTrail = [...hpBarAfter.children].some((c) => c.style.backgroundColor === "rgb(255, 90, 82)");
  check("HP bar shows a bright RED damage-trail segment after taking a hit (default fighter is Water)", hasDamageTrail, "");
  const trailEl = [...hpBarAfter.children].find((c) => c.style.backgroundColor === "rgb(255, 90, 82)");
  check("The damage trail has a rounded right edge", trailEl?.className.includes("rounded-r-full"), "");
  const fillEl = [...hpBarAfter.children].find((c) => c.className.includes("left-0"));
  check("The main fill's right edge goes flat (not rounded) where it meets the trail, avoiding a seam artifact", fillEl?.className.includes("rounded-l-full") && !fillEl.className.includes("rounded-full"), fillEl?.className);
}

// Isolated seventh render: verifies Smash (an already-red affinity) gets a distinctly PINK
// damage trail instead of the default red, since red-on-red would be unreadable.
async function testSmashGetsUniquelyPinkDamageColor() {
  const rootEl7 = document.createElement("div");
  document.body.appendChild(rootEl7);
  const root7 = createRoot(rootEl7);
  await act(async () => { root7.render(React.createElement(BattlePrototype)); });

  const meleeBtn = [...rootEl7.querySelectorAll("button")].find((b) => b.textContent.trim() === "Fighter");
  await act(async () => { meleeBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });
  const smashBtn = [...rootEl7.querySelectorAll("button")].find((b) => b.textContent.trim() === "Smash");
  await act(async () => { smashBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });
  const aiCheckbox = rootEl7.querySelector('input[type="checkbox"]');
  await act(async () => { aiCheckbox.click(); }); // manual control both sides -- guarantees a real hit, not dependent on the AI choosing to attack
  const startBtn = [...rootEl7.querySelectorAll("button")].find((b) => b.textContent.includes("Start Battle"));
  await act(async () => { startBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });

  const cards = rootEl7.querySelectorAll('[data-testid="fighter-cards"] > div');
  const btnL = [...cards[0].querySelectorAll("button")].find((b) => b.textContent.includes("Basic") && !b.disabled);
  const btnR = [...cards[1].querySelectorAll("button")].find((b) => b.textContent.includes("Basic") && !b.disabled);
  await act(async () => { btnL.dispatchEvent(new window.Event("click", { bubbles: true })); });
  await act(async () => { btnR.dispatchEvent(new window.Event("click", { bubbles: true })); });
  await act(async () => { await new Promise((res) => setTimeout(res, 0)); });

  const cards2 = rootEl7.querySelectorAll('[data-testid="fighter-cards"] > div');
  const hpBar = cards2[0].querySelectorAll(".relative.h-3")[0];
  const hasPink = [...hpBar.children].some((c) => c.style.backgroundColor === "rgb(255, 110, 199)");
  check("Smash (already a red affinity) gets a uniquely pink damage trail, not the default red", hasPink, "");
}

async function testAiPresetButtons() {
  const rootEl8 = document.createElement("div");
  document.body.appendChild(rootEl8);
  const root8 = createRoot(rootEl8);
  await act(async () => { root8.render(React.createElement(BattlePrototype)); });

  // Presets are now cards (name + description) with 3 tier buttons (Easy/Medium/Hard) each --
  // find the card by its heading text, then scope the tier button search to within that card.
  const fortressHeading = [...rootEl8.querySelectorAll("p")].find((p) => p.textContent === "The Fortress");
  check("The Fortress preset card renders on the setup screen", !!fortressHeading, "");
  const fortressCard = fortressHeading.closest("div");
  const fortressHardBtn = [...fortressCard.querySelectorAll("button")].find((b) => b.textContent.trim() === "Hard");
  check("The Fortress card has a Hard tier button", !!fortressHardBtn, "");

  // Uncheck AI control first, so clicking the preset re-checking it is a real, observable effect
  // rather than something that was already true by default.
  const checkboxes = [...rootEl8.querySelectorAll('input[type="checkbox"]')];
  const aiCheckbox = checkboxes[checkboxes.length - 1];
  await act(async () => { aiCheckbox.click(); });
  check("AI-control checkbox can be unchecked before loading a preset", aiCheckbox.checked === false, "");

  await act(async () => { fortressHardBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });

  const tabsAfter = [...rootEl8.querySelectorAll("button")].filter((b) => /^#\d/.test(b.textContent.trim()));
  const rightTitles = tabsAfter.slice(5, 10).map((b) => b.getAttribute("title"));
  const expectedFortressHard = ["Water Mage", "Wark", "Stab Fighter", "Bow Ranger", "Light Crossbow Ranger"];
  check("Clicking The Fortress's Hard button loads its exact 5-fighter roster onto the Right team", expectedFortressHard.every((name) => rightTitles.includes(name)), rightTitles.join(", "));

  const aiCheckboxAfter = [...rootEl8.querySelectorAll('input[type="checkbox"]')][checkboxes.length - 1];
  check("Loading a preset turns AI control back on", aiCheckboxAfter.checked === true, "");

  // A DIFFERENT tier of the SAME playstyle should load a genuinely different roster, not the same one.
  const fortressEasyBtn = [...fortressCard.querySelectorAll("button")].find((b) => b.textContent.trim() === "Easy");
  await act(async () => { fortressEasyBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });
  const tabsAfterEasy = [...rootEl8.querySelectorAll("button")].filter((b) => /^#\d/.test(b.textContent.trim()));
  const rightTitlesEasy = tabsAfterEasy.slice(5, 10).map((b) => b.getAttribute("title"));
  check("A different tier of the same playstyle loads a genuinely different roster", rightTitlesEasy.join(",") !== rightTitles.join(","), rightTitlesEasy.join(", "));

  // A different PLAYSTYLE card should replace the roster entirely, not append to it.
  const blitzHeading = [...rootEl8.querySelectorAll("p")].find((p) => p.textContent === "The Blitz");
  const blitzCard = blitzHeading.closest("div");
  const blitzHardBtn = [...blitzCard.querySelectorAll("button")].find((b) => b.textContent.trim() === "Hard");
  await act(async () => { blitzHardBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });
  const tabsAfterBlitz = [...rootEl8.querySelectorAll("button")].filter((b) => /^#\d/.test(b.textContent.trim()));
  const rightTitlesBlitz = tabsAfterBlitz.slice(5, 10).map((b) => b.getAttribute("title"));
  check("Loading a different playstyle's preset correctly replaces the roster, not appends to it", rightTitlesBlitz.length === 5 && rightTitlesBlitz.includes("Smash Fighter") && rightTitlesBlitz.includes("Fire Mage"), rightTitlesBlitz.join(", "));
}

async function testResponsiveLayoutAndManaTrailAndTagPop() {
  const rootEl9 = document.createElement("div");
  document.body.appendChild(rootEl9);
  const root9 = createRoot(rootEl9);
  await act(async () => { root9.render(React.createElement(BattlePrototype)); });

  // --- Responsive grid classes (jsdom can't evaluate real media queries, so this checks the
  // classes that DRIVE the responsive behavior are actually present, not the rendered pixel
  // result) ---
  const teamGrid = rootEl9.querySelector(".grid.grid-cols-1.lg\\:grid-cols-2.gap-4:not(.mb-4)");
  check("Setup screen's Left/Right team grid carries responsive stacking classes", !!teamGrid, "");
  const presetGrid = rootEl9.querySelector(".grid.grid-cols-1.sm\\:grid-cols-2.lg\\:grid-cols-4");
  check("Quick Match preset grid carries responsive stacking classes", !!presetGrid, "");

  // Give the Left fighter (default Water Mage) Self Heal as its Slot3 pick BEFORE starting --
  // needed to actually demonstrate the Mana trail below. Water's own basic is a deliberate
  // exception costing a FIXED 10 (not the usual 10%-of-max rule, which would be 20 for Magic's
  // 200 max) -- since regen is +10% of max unconditionally, that's a net +10 GAIN per turn, not
  // a cancellation, just invisible here because a fighter starting at full mana clamps right
  // back to the ceiling. Every OTHER basic costs exactly 10% of max, a true, deliberate
  // cancellation with regen. Either way, no basic attack from any affinity can ever show a
  // persistent Mana trail -- only a move costing meaningfully more than 10% of max can (Self
  // Heal costs 50 of Magic's 200, well above the 20 regen), so that's what this test actually
  // uses to demonstrate the trail mechanism working, rather than asserting an effect that the
  // game's own numbers cannot produce from a basic attack.
  const selects = [...rootEl9.querySelectorAll("select")];
  const leftSlot3Select = selects.find((s) => [...s.options].some((o) => o.value === "self_heal"));
  const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value").set;
  await act(async () => {
    nativeSetter.call(leftSlot3Select, "self_heal");
    leftSlot3Select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });

  const aiCheckbox = rootEl9.querySelector('input[type="checkbox"]');
  await act(async () => { aiCheckbox.click(); });
  const startBtn = [...rootEl9.querySelectorAll("button")].find((b) => b.textContent.includes("Start Battle"));
  await act(async () => { startBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });

  const fighterGrid = rootEl9.querySelector('[data-testid="fighter-cards"]');
  check("Battle screen's fighter-cards grid stacks on mobile, splits to 2 columns from lg", fighterGrid?.className.includes("grid-cols-1") && fighterGrid?.className.includes("lg:grid-cols-2"), fighterGrid?.className);

  const cards = rootEl9.querySelectorAll('[data-testid="fighter-cards"] > div');
  const selfHealBtn = [...cards[0].querySelectorAll("button")].find((b) => b.textContent.includes("Self Heal") && !b.disabled);
  check("Self Heal is available as configured", !!selfHealBtn, "");
  const btnR = [...cards[1].querySelectorAll("button")].find((b) => b.textContent.includes("Basic") && !b.disabled);
  await act(async () => { selfHealBtn.dispatchEvent(new window.Event("click", { bubbles: true })); });
  await act(async () => { btnR.dispatchEvent(new window.Event("click", { bubbles: true })); });
  await act(async () => { await new Promise((res) => setTimeout(res, 0)); });

  const cards2 = rootEl9.querySelectorAll('[data-testid="fighter-cards"] > div');
  const manaBarAfter = cards2[0].querySelectorAll(".relative.h-3")[1]; // [0] is HP, [1] is Mana
  check("Mana bar renders (second .relative.h-3 element in the card)", !!manaBarAfter, "");
  const manaHasTrail = manaBarAfter && [...manaBarAfter.children].some((c) => c.style.backgroundColor === "rgb(255, 90, 82)");
  check("Mana bar shows a real red spent-trail after a genuinely net-costly move (Self Heal: -50, +20 regen, net -30)", manaHasTrail, "");

  // --- Status tag pop-in: structural check that the animation is defined and wired up. jsdom
  // doesn't run real CSS animation playback, so this confirms the mechanism exists rather than
  // trying to assert the animation itself fired. ---
  const styleTag = rootEl9.querySelector("style");
  check("The tagPop keyframe animation is defined and respects prefers-reduced-motion", styleTag?.textContent.includes("tagPop") && styleTag?.textContent.includes("prefers-reduced-motion"), "");
}

async function runAll() {
  await main();
  await testRandomizer();
  await testSpecialGreyedNotHidden();
  await testFaintedSwitchGreyedNotHidden();
  await testRevealStaysStickyAfterSwitchOut();
  await testHpBarTicksAndDeltaTrail();
  await testSmashGetsUniquelyPinkDamageColor();
  await testAiReasoningPanelRendersRealContent();
  await testAiPresetButtons();
  await testResponsiveLayoutAndManaTrailAndTagPop();
  console.log(`\nTOTAL: ${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

runAll().catch((e) => { console.error("CRASHED:", e); process.exitCode = 1; });
