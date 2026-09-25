// ---------------------------------------------------------------------------------------------
// All user-facing text for the game lives here, not inline in index.html/battle-replay-viewer.html.
// This is a standing project convention (see DESIGN.md section 8), not a one-time cleanup: any
// new UI copy -- a label, a button, an error message, a tooltip -- goes here first, then gets
// referenced by key. The payoff is exactly what DESIGN.md names: every piece of player-facing
// text can be audited in one pass by reading this one file top to bottom, and if the game is
// ever localized, this is the one file that needs to change.
//
// No build step/bundler exists in this project, so this is a plain global, loaded via
// <script src="strings.js"> before the page's own inline <script> runs.
//
// Two kinds of entries:
//   - STATIC:  a plain string, used as-is:                        STRINGS.auth.usernameLabel
//   - DYNAMIC: a function that returns a string, for text that needs a real value baked in at
//     render time (a username, a tier number, a price): STRINGS.battle.tierLevel(tier, level).
//     To hand-edit dynamic copy, just rewrite the text inside the template literal -- the
//     ${...} parts are the only bits that have to stay put.
// ---------------------------------------------------------------------------------------------
const STRINGS = {
  // Pre-login landing hero (landingHero() in index.html).
  landing: {
    kicker: "A PvP Monster Battler",
    wordmarkAlt: "Tenfold",
    subbrand: "Nexus",
    tagline: "10 affinities. One arena.",
    join: "Join the Fray",
    domain: "tenfold.nexus",
  },

  auth: {
    usernamePlaceholder: "At least 3 characters",
    usernamePlaceholderSignup: "3-20 letters, numbers, _ or -",
    passwordPlaceholderSignup: "At least 6 characters",
    passwordPlaceholderLogin: "",
    passwordShow: "show",
    passwordHide: "hide",
    submitSignup: "Create Account",
    submitSignupLoading: "Creating account…",
    submitLogin: "Log In",
    submitLoginLoading: "Logging in…",
    headingSignup: "Create your account",
    headingLogin: "Welcome back",
    subtitleSignup: "Takes about ten seconds.",
    subtitleLogin: "Log in to pick up where you left off.",
    usernameLabel: "Username",
    passwordLabel: "Password",
    ageConfirmLabel: "I confirm I am 13 years of age or older.",
    agreePolicyPrefix: "I agree to the ",
    agreePolicyLinkText: "Privacy Policy",
    agreePolicySuffix: ".",
    switchToLoginPrompt: "Already have an account? ",
    switchToLoginLink: "Log in",
    switchToSignupPrompt: "New here? ",
    switchToSignupLink: "Create an account",
    privacyPolicyLink: "Privacy Policy",
    backLink: "← Back",
    errorUsernameTooShort: "Username must be at least 3 characters.",
    errorPasswordTooShort: "Password must be at least 6 characters.",
    errorAgeNotConfirmed: "You must confirm you are 13 or older to create an account.",
    errorPolicyNotAgreed: "You must agree to the Privacy Policy to create an account.",
    // Shown above the login form when a login ends while the game is open (index.html's handleSessionExpired).
    sessionExpired: "Your login expired, so you've been signed out. Log in again to pick up where you left off.",
  },

  privacy: {
    heading: "Privacy Policy",
    operator: "Thessaloniki Games",
    // Real gap, not a stylistic placeholder -- replace with a real, monitored address before
    // this is ever shown to a real user.
    contactEmail: "[YOUR-CONTACT-EMAIL]",
    // sections[0].body is a function -- bakes in operator + contactEmail at render time.
    sections: [
      { title: "Who we are", body: (operator, email) => `This Privacy Policy explains what data ${operator} ("we", "us") collects when you play the Game, why, and the rights you have over it. For any privacy request, contact ${email}.` },
      { title: "What we collect", body: "Your username and a password — we only ever store a salted hash of it, never the password itself. Your coin and token balances, tier and level progress, and the characters you build (class, affinity, boots, and ability choices). The full turn-by-turn result of every battle you fight. Anything you post in the shared chat room, stored with your username and a timestamp — chat is visible to every other player, so treat it that way. The buy and sell orders you place and the trades you complete on the token market. A signed login token is kept in your own browser's storage to keep you logged in; we don't use tracking cookies and we don't log your IP address." },
      { title: "Why we collect it", body: "Every piece of data above exists to run the game itself — your account, your team, your progress, the market, the chat room. None of it is used for advertising, and none of it is sold or given to anyone else." },
      { title: "Who we share it with", body: "Nobody. We don't share, sell, or disclose your data to third parties. If that ever changes, this policy changes first, before we do it." },
      { title: "How long we keep it", body: "For as long as your account exists. We don't currently delete inactive accounts automatically — your data stays until you ask us to remove it." },
      { title: "Your rights", body: "You can change your password at any time from Settings. You can permanently delete your account, also from Settings — doing so erases your characters, battle history, and chat messages outright. Trades you've completed stay on record (the other trader's own history shouldn't disappear because you deleted your account), but your identity is removed from them first, so nothing left behind can be traced back to you." },
      { title: "Who this is for", body: "The Game is not intended for players under 13. If we learn an account belongs to someone younger, we'll remove it." },
      { title: "Changes to this policy", body: "If this policy changes in a way that matters, we'll make that clear the next time you log in, not just quietly edit this page." },
    ],
  },

  dashboard: {
    header: {
      logoAlt: "Tenfold",
      welcome: (username) => `Welcome, ${username}`,
      logOut: "Log out",
      coin: "Coin",
      magic: "Magic Tokens",
      melee: "Melee Tokens",
      ranged: "Ranged Tokens",
    },
    restoringSession: "Restoring your session…",
    couldntLoadRoster: "Couldn't load your roster.",
    couldntLoadHistory: "Couldn't load battle history.",
  },

  battle: {
    sectionLabel: "Battle",
    tierLevel: (tier, level) => `Tier ${tier}, Level ${level}`,
    fightCampaign: "Fight Campaign",
    farmLadder: (cls) => `Farm ${cls} Ladder`,
    browseSectionLabel: "Menu",
    navMarket: "Market",
    navLeaderboard: "Leaderboard",
    navGuide: "Game Guide",
    navSettings: "Settings",
    watchReplay: "Watch replay →",
    whatsGoingOn: "What's going on",
    noResultYet: "Fight from the Battle panel to see the result here.",
    recentBattles: "Recent battles",
    loadingHistory: "Loading battle history…",
    noBattlesYet: "No battles yet.",
    resultVictory: "Victory",
    resultDefeat: "Defeat",
    resultDraw: "Draw",
    outcomeWon: "Won",
    outcomeLost: "Lost",
    outcomeDraw: "Draw",
    resultBannerText: (label, score, extraText) => `${label}${score ? ": " + score : ""}${extraText ? " — " + extraText : ""}`,
    rewardCoin: (amount) => `+${amount} coin`,
    rewardTokens: (amount, type) => (type ? `+${amount} ${type} tokens` : `+${amount} tokens`),
    rewardPlainCoin: (coin) => `${coin} coin`,
    // Parses the raw internal kind/ref pair a battle was stored under (e.g. "campaign" /
    // "tier1_level1", "ladder_magic" / "tier1") into the human label the history row shows.
    // Campaign keeps its tier only when it's not Tier 1 -- Tier 1 is what every early player's
    // entire history is, so stating it on every single row is noise; it becomes real,
    // non-redundant information again the moment someone has more than one tier's worth of
    // history, so it comes back automatically instead of being dropped for good.
    historyOpponentLine: (kind, ref) => {
      const campaignMatch = kind === "campaign" && ref.match(/^tier(\d+)_level(\d+)$/);
      if (campaignMatch) {
        const [, tier, level] = campaignMatch;
        return (tier === "1" ? `Campaign Level ${level}` : `Campaign Tier ${tier}, Level ${level}`) + " — ";
      }
      // Streak kinds look like "ladder_ranged_streak" (see ladder-streak-system-spec.md) --
      // stripped back down to the same "Ranged Ladder" label the old single-fight ladder used,
      // with the streak's depth appended the same way campaign appends its level.
      // Ladders always name their tier (unlike campaign's Tier 1 shorthand above): the ladder tier is
      // the player's own choice, so "which tier was this?" is real information on every row. The
      // ref starts with it ("tier2", or "tier2_depth1" for an auto-fired ladder fight).
      const ladderTier = (ref.match(/^tier(\d+)/) || [])[1];
      const withTier = (label) => (ladderTier ? `${label}, Tier ${ladderTier}` : label);
      if (kind.startsWith("coin_")) {
        const role = kind.slice("coin_".length);
        return `${withTier(`${role.charAt(0).toUpperCase()}${role.slice(1)} Coin Ladder`)} — `;
      }
      if (kind.startsWith("ladder_")) {
        const isStreak = kind.endsWith("_streak");
        const cls = kind.slice("ladder_".length, isStreak ? -"_streak".length : undefined);
        const label = withTier(`${cls.charAt(0).toUpperCase()}${cls.slice(1)} Ladder`);
        const depthMatch = isStreak && ref.match(/_depth(\d+)$/);
        // Only a real push (depth 2+) is worth naming -- every plain ladder fight is still stored as
        // a depth-1 "streak" internally, and Bank/Push is frozen, so saying so would just be noise.
        return (depthMatch && depthMatch[1] !== "1" ? `${label} (Streak, Depth ${depthMatch[1]})` : label) + " — ";
      }
      if (kind === "ai_preset") return "Practice Match — ";
      return `${kind} (${ref}) — `; // fallback for any future/unrecognized kind, old behavior
    },
    teamsSummaryVs: "vs",
    unrevealedFighter: "???",
    manualToggleLabel: "Manual battle",
    manualToggleHint: "Pick your own moves turn by turn, instead of auto-resolving.",
    earlyTrackOpponentLine: (aff) => `Opponent: ${aff}`,
    teammateGranted: (aff) => `New teammate recruited: ${aff}! Activate them from your roster below to fight with them.`,
    // A queued action that fires on its own (the cooldown ring finishing while nobody clicked
    // anything) plays out here instead of just posting a static result -- see
    // ladder-streak-system-spec.md's ring/queue model and index.html's playAutoReplay.
    autoReplayIntro: "While you were away:",
    liveReplayIntro: "Battle replay:",
  },

  // PvE ladder streak/tick/policy system (see ladder-streak-system-spec.md): push-your-luck
  // farming that replaced the old single-fight ladder attempt. Ticks gate every fight; a win
  // opens a Bank/Push decision that either locks in what's been earned or carries the team's
  // real HP/mana into a harder fight for a bigger reward.
  // The Ladders screen (see renderDashboard's laddersPanel): its own section explaining what a
  // ladder is, what it drops and why, before the three start buttons.
  ladders: {
    navLabel: "Ladders",
    sectionLabel: "Class Ladders",
    introTitle: "How ladders work",
    intro: [
      "A ladder is an endless farm of one class's teams, sized and levelled to the tier you pick below (your highest tier, unless you choose a lower one). Win fights to earn tokens -- tokens are what you spend to level fighters up.",
    ],
    cardTitle: (cls) => `${cls} Ladder`,
    fights: (cls, affinities) => `You fight ${cls} teams built from ${affinities}.`,
    dropsLabel: "Drops",
    dropsToken: (token) => `${token} tokens`,
    yourTier: (tier, enemyLevel, reward, token) => `At Tier ${tier}: ${tier}v${tier} teams, enemy level ${enemyLevel}. Each win pays ${reward} ${token} ${reward === 1 ? "token" : "tokens"}.`,
    manualHint: "Tick the Manual battle box in the Battle panel first to play a ladder fight turn by turn.",
    // Tier picker for the token ladders (index.html renderLadderTierPicker).
    tierPickerLabel: "Ladder tier",
    tierOption: (t) => `Tier ${t}`,
  },

  // Coin ladders (see game/coinLadders.js): the token -> coin half of the economy.
  coinLadders: {
    sectionLabel: "Coin Ladders",
    intro: "Coin ladders turn tokens into coin. Each run costs tokens up front -- win or lose -- and pays coin only if you win, so a team that wins reliably earns far more. Every run also costs a tick, like any other fight.",
    cardTitle: (role) => `${role} Coin Ladder`,
    roles: {
      Stall: "A defensive team built to outlast you: Tank boots, protection and sustain.",
      Breaker: "A hard-hitting team built to break through defenses: Power boots and damage buffs.",
      Speedster: "A fast team built to act first: Fast boots, Haste and Slow.",
    },
    role: (affinities) => `Role: ${affinities}. The members change every run.`,
    cost: (n, token) => `Costs ${n} ${token} ${n === 1 ? "token" : "tokens"} per run -- spent even if you lose.`,
    have: (n, token) => `You have ${n} ${token} tokens.`,
    // Same shape as ladders.yourTier on the token ladder cards.
    yourTier: (tier, enemyLevel, coin) => `At Tier ${tier}: ${tier}v${tier} teams, enemy level ${enemyLevel}. Each win pays ${coin} coin.`,
    locked: (tier) => `Unlocks at Tier ${tier}.`,
    runButton: (role) => `Run ${role} Coin Ladder`,
    tokensSpent: (n, type) => `-${n} ${type} ${n === 1 ? "token" : "tokens"}`,
    repeatStoppedTokens: (role, need, token, have) => `Repeat stopped: a ${role} coin run needs ${need} ${token} tokens and you have ${have}.`,
    repeatStoppedOther: "Repeat stopped: that action can't be started any more.",
    // The offline limit (game/ladderStreaks.js's MAX_CATCHUP_MS) -- keep the hours in sync with it.
    // A manual coin run whose fight was lost to a server restart/page reload, not to the player.
    manualRunRefunded: (amount, token) => `Your manual coin run was interrupted before it finished, so its ${amount} ${token} tokens were refunded.`,
    repeatStoppedOfflineLimit: "Repeat paused: you were away for more than 26 hours, so it stopped there. Start any fight to pick it back up.",
  },

  ladderStreak: {
    sectionLabel: "Ladder Streak",
    starting: (cls) => `Entering the ${cls} ladder…`,
    ladderBadge: (cls) => `${cls} Ladder`,
    depthBadge: (depth) => `Streak Depth ${depth}`,
    decideWithin: (mmss) => `Decide within ${mmss} — or your policy decides for you`,
    decisionOverdue: "Resolving…",
    bankButton: "Bank",
    bankHint: "Lock in everything you've earned this streak. Doesn't shorten the wait already started by the win that opened this decision.",
    pushButton: "Push",
    pushHint: "Face a new, harder opponent the moment the ring finishes — HP and mana carry over as-is. Lose, and you only forfeit THIS fight's reward, not what you've already banked.",
    pushQueuedNotice: "Push locked in — it fires the instant the ring finishes.",
    policyPreviewLine: (label) => `If you don't respond in time: ${label}`,
    policyBank: "Bank",
    policyPush: "Push",
    bankedNotice: (tokensTotal) => `Streak banked.`,
    wonLegNotice: (depth, tokensAwarded) => `Depth ${depth} won — +${tokensAwarded} tokens.`,
    lostLegNotice: "Lost the push — this fight's reward is forfeited, everything earned earlier is safe.",
    freshLossNotice: "Lost — no reward this attempt.",
    // The header ring (see index.html's cooldownRing) -- a single ring represents whatever the
    // account is currently waiting on, whether that's a plain queued fresh action or a pending
    // streak decision. There is no resource counter anywhere in this system on purpose.
    ringIdleTitle: "Ready — pick a battle to start the ring.",
    ringRunningTitle: (mmss) => `Ring finishes in ${mmss}`,
    ringQueuedLabel: (label) => `Queued: ${label}`,
    ringRepeatingLabel: (label) => `Repeating: ${label}`,
    stopRepeat: "Stop",
    stopRepeatTitle: "Stop repeating -- nothing else will start automatically",
    queuedFreshNotice: (label) => `${label} queued — it fires the instant the ring finishes, then keeps repeating every ring until you press Stop.`,
    queuedKindCampaign: "Campaign",
    queuedKindLadder: (cls) => `${cls} Ladder`,
    queuedKindCoin: (role) => `${role} Coin Ladder`,
    queuedKindPush: "Push",
    cooldownActiveError: "Still on cooldown — manual battles can't be queued. Wait for the ring to finish.",
    policiesSectionLabel: "Ladder Policy",
    policiesHint: "Governs what happens to a pending Bank/Push decision if you don't answer in time -- and while you're away, the whole streak.",
    policyNames: {
      auto_bank: "Auto-Bank",
      push_to_fixed_depth: "Push to Depth",
      push_until_loss: "Push Until Loss",
    },
    policyDescriptions: {
      auto_bank: "Free, and the default for every account. Always banks -- the safest choice.",
      push_to_fixed_depth: "Keeps pushing until your chosen depth, then banks automatically.",
      push_until_loss: "Never banks on its own -- keeps pushing every time until a loss ends the streak.",
    },
    lockedTag: "Locked",
    activeTag: "Active",
    unlockButton: (cost) => `Unlock (${cost} coin)`,
    activeTag: "Active",
    useButton: "Use this policy",
    depthInputLabel: "Target depth",
    saveDepthButton: "Save",
    allUnlocked: "All ladder policies are unlocked.",
  },

  manualBattle: {
    sectionLabel: "Manual Battle",
    opponentLabel: "Opponent",
    unknownFighter: (cls) => STRINGS.replay.classLabel[cls] || cls,
    hpLabel: "HP",
    manaLabel: "Mana",
    specialLabel: "Special",
    switchToLabel: (aff, cls) => `Switch to ${aff} ${cls}`,
    switchSectionLabel: "Switch",
    forfeitButton: "Forfeit",
    forfeitConfirm: "Forfeit this battle? No reward, and it won't be saved to your history.",
    chooseReplacementPrompt: "Your fighter fainted -- choose a replacement:",
    battleLogSectionLabel: "Battle Log",
    logEmpty: "The fight log fills in as turns resolve.",
    // Big banner over the opponent's card when their active fighter changes (index.html's createBattleScreen).
    opponentSwitchedIn: (who, name) => `${who} sends in ${name}!`,
    startingLabel: "Starting the battle…",
    noLegalActions: "No actions available.",
    starting: (opponentLabel) => `Starting a manual battle against ${opponentLabel}…`,
  },

  roster: {
    sectionLabel: "Your team",
    loading: "Loading your roster…",
    empty: "No characters yet.",
    benchButton: "Bench",
    activateButton: "Activate",
    benched: "Benched",
    activeSlot: (slot) => `Active (slot ${slot})`,
    createCharacter: "Create Character",
    // Recruiting a new fighter: free for the starter, then coin-priced and locked until Tier 2.
    recruitFighter: (coin) => `Recruit Fighter (${coin} coin)`,
    recruitNeedCoin: (coin) => `Costs ${coin} coin`,
    editorLoading: "Loading ability options…",
    editorBoots: "Boots",
    editorSlot1Auto: "Move Slot 1 — automatic",
    editorSlot2Auto: "Move Slot 2 — automatic",
    editorOwnBasicTag: "own basic",
    editorSignatureTag: "signature",
    editorSlot3: "Move Slot 3",
    editorSlot4: "Move Slot 4",
    editorSpecial: "Special Move",
    kitLocked: (level) => `Unlocks at level ${level}`,
    editorCouldntLoad: (message) => `Couldn't load ability options: ${message}`,
    nameDisplay: (aff, cls) => (aff === cls ? aff : `${aff} ${cls}`),
    // What a character is called everywhere in the UI: the player's own name if they gave one,
    // otherwise the derived "<Affinity> <Class>" label above.
    characterName: (c) => c.name || (c.aff === c.cls ? c.aff : `${c.aff} ${c.cls}`),
    editorName: "Name",
    nameMaxLength: 20,
    renameButton: "Rename",
    slotOptionLabel: (name, manaCost) => `${name} (${manaCost ?? 0} mana)`,
    levelBadge: (n) => `Lv ${n}`,
    levelSectionLabel: (level) => `Level ${level}`,
    // A Wark's cost is worded differently (all three token types, not one class's) since it has
    // no class-specific token of its own -- matches how its creation toll is already worded.
    levelUpCostWark: (cost) => `Level Up (${cost} of each token)`,
    levelUpCost: (cost, cls) => `Level Up (${cost} ${cls} token${cost === 1 ? "" : "s"})`,
    levelCapNote: (cap) => `Capped at Level ${cap} by your account's campaign progress — beat more campaign levels to raise it.`,
    levelUpFailed: (message) => `Couldn't level up: ${message}`,
  },

  // Tactics: the idle-team AI behavior system (see tactics-system-spec.md and game/tactics.js).
  // conditionNames/conditionDescriptions/actionNames are keyed by the real ids game/tactics.js's
  // CONDITIONS/ACTIONS catalogs use, so the UI never hardcodes a duplicate id list of its own.
  tactics: {
    sectionLabel: "Tactics",
    editorHint: "Rules are checked top to bottom; the first one whose condition holds fires. If none fire, the fallback below runs.",
    conditionNames: {
      self_hp_below: "My HP below",
      enemy_hp_below: "Enemy HP below",
      self_mana_available: "I can afford this action",
      enemy_status_present: "Enemy has status",
      self_status_present: "I have status",
      enemy_affinity_is: "Enemy affinity is",
    },
    conditionDescriptions: {
      self_hp_below: "Fires when your own HP drops below a chosen percent.",
      enemy_hp_below: "Fires when the opponent's HP drops below a chosen percent.",
      self_mana_available: "Fires only if you currently have enough Mana for this same rule's action -- so it never fires and then fails to afford it.",
      enemy_status_present: "Fires while the opponent has a specific status (e.g. Chilled).",
      self_status_present: "Fires while you have a specific status (e.g. Frozen).",
      enemy_affinity_is: "Fires while the opponent's affinity is exactly the one you pick here -- picked by hand, never auto-detected.",
    },
    actionNames: {
      slot2: "Slot 2 (Signature)",
      slot3: "Slot 3",
      slot4: "Slot 4",
      special: "Special",
      switch: "Switch to teammate",
    },
    statusKeyLabels: {
      frozen: "Frozen", stunnedActive: "Stunned", chilled: "Chilled", slowActive: "Slowed",
      hamstrungActive: "Hamstrung", grappleActive: "Grappled", toxinActive: "Toxin",
    },
    fallbackHardcodedLabel: "Always use Slot 1 (Basic)",
    fallbackSectionLabel: "Fallback (runs if no rule above fires)",
    ifLabel: "If",
    thenLabel: "then",
    percentSuffix: "%",
    switchTargetPlaceholder: "Choose a teammate…",
    switchNoTeammates: "You have no other characters to switch to yet.",
    addRuleButton: "Add rule",
    removeRuleButton: "Remove",
    saveRulesButton: "Save rules",
    saveRulesFailed: (message) => `Couldn't save rules: ${message}`,
    conditionsHeading: "Conditions",
    actionsHeading: "Actions",
    fallbackUnlockLabel: "Configurable fallback",
    fallbackUnlockDescription: "Replace the hardcoded \"Always Slot 1\" default with any action you've unlocked.",
    unlockFailed: (message) => `Couldn't unlock: ${message}`,

    // ---- Tactics screen (tacticsScreen.js) ----
    screenTitle: "TACTICS",
    // Team slots: saved presets of a whole team plus each character's tactics for it.
    teamsLabel: "Team slots",
    teamSize: (n) => (n === 1 ? "1 fighter" : `${n} fighters`),
    activeTeamTag: "active",
    newTeamButton: "+ New team",
    renameTeamButton: "Rename",
    saveTeamNameButton: "Save",
    deleteTeamLabel: (name) => `Delete ${name}`,
    deleteTeamConfirm: (name) => `Delete "${name}"? Its saved team and tactics can't be recovered.`,
    discardDraftsConfirm: "You have unsaved tactics. Switching teams will discard them. Switch anyway?",
    teamActionFailed: (message) => `Couldn't update teams: ${message}`,
    screenSubtitle: (name) => `Rules for ${name}`,
    backLabel: "Back to dashboard",
    coinBalanceLabel: "Coin balance",
    upgradesHeading: "Upgrades",
    ruleSlotUpgrade: "+ Rule slot",
    allSlotsUnlocked: "Every rule slot is unlocked.",
    fallbackUnlockedNote: "Fallback is configurable -- click it on the canvas to change it.",
    hatLabel: (name) => `When ${name} fights...`,
    ruleTag: (n) => `RULE ${n}`,
    lockedSlotLabel: (n) => `Rule slot ${n}`,
    emptyCondition: "choose a condition",
    emptyAction: "choose an action",
    moveUp: "Move rule up",
    moveDown: "Move rule down",
    editChip: "Edit this block",
    editorTypeLabel: "Block type",
    pickPlaceholder: "Choose...",
    percentLabel: "Percent",
    clearChip: "Clear",
    doneEditing: "Done",
    confirmUnlock: (label, cost) => `Unlock ${label} for ${cost} coin?`,
    confirmYes: "Unlock",
    confirmNo: "Cancel",
    savedNote: "Saved.",
    unsavedNote: "Unsaved changes",
    incompleteRules: "Every rule needs both a condition and an action before it can be saved.",
    noFreeSlot: "No free rule slot -- buy another slot, or clear or remove a rule.",
    needUnlocksFirst: "Unlock at least one condition and one action from the palette first.",
    noEligibleCharacters: "None of your fighters have reached level 11 yet -- Tactics unlocks then, the same level Signature (Slot 2) does.",
    levelRequirement: (level) => `Lv ${level}`,
    switchChip: (name) => `Switch to ${name}`,
    switchChipUnset: "Switch to… (pick a teammate)",
    // Short block text for a condition already placed on a rule (the palette uses conditionNames).
    conditionChips: {
      self_hp_below: (v) => `My HP < ${v}%`,
      enemy_hp_below: (v) => `Enemy HP < ${v}%`,
      self_mana_available: () => "I can afford it",
      enemy_status_present: (v) => `Enemy is ${v}`,
      self_status_present: (v) => `I am ${v}`,
      enemy_affinity_is: (v) => `Enemy is ${v}`,
    },
  },

  // The full-screen type-chart picker used for every character creation -- both the mandatory
  // first-fighter gate right after signup and any later "Create Character" from the dashboard.
  // Layout/color constants for the diagram itself live in typechart.js, not here -- this is only
  // the copy.
  typeChart: {
    headingFirstPick: "Choose your first fighter",
    headingCreate: "Choose your fighter",
    subtitle: "Three classes form a type triangle. Each is built from three affinities with specific targets. Wark stands apart, with no weaknesses or strengths.",
    hoverHint: "Hover any type to see what it's strong against. Click one to select it.",
    hoverPrompt: "Hover a class or affinity above to see its combat role.",
    warkName: "Wark",
    warkBlurb: "Wark has no weaknesses and no resistances, disconnected from the affinity web.",
    warkFirstPickFree: "Wark normally costs 1 Magic + 1 Melee + 1 Ranged token to field — waived for your very first fighter, since you don't have any tokens yet.",
    warkDescriptor: "Defensive powerhouse. Struggles to deal direct damage, but brings the pain in other ways. Possesses no affinity-based weaknesses.",
    // strongAgainst/weakAgainst/classBonus are literal text fragments, not whole-string functions
    // like the rest of this file -- the affinity/class names slotted into the blanks render as
    // colored spans (each in that type's own hex) in typechart.js, so the surrounding text has to
    // stay separate from those names rather than being baked into one interpolated string.
    strongAgainst: { prefix: "Strong against ", middle: " and ", suffix: ", dealing double damage and taking half damage." },
    weakAgainst: { prefix: "Weak against ", middle: " and ", suffix: ", taking double damage and dealing half damage." },
    classBonus: { prefix: "As a ", middle1: " fighter, this pick deals 25% more to any ", middle2: " fighter and takes 25% more damage from any ", suffix: " fighter." },
    defenseStat: (defense, maxMana) => `${defense} Defense · ${maxMana} Max Mana`,
    clearSelection: "Clear selection",
    lockIn: "Lock in this fighter",
    lockingIn: "Locking in…",
    cancel: "Cancel",
    warkInsufficientTokens: "Fielding Wark costs 1 Magic + 1 Melee + 1 Ranged token — you don't have enough yet.",
    affinityDescriptors: {
      Water: "Mana efficiency. The only affinity that is net-positive on mana usage. Plays into the slowing powers of ice.",
      Fire: "Magic's heavy hitter. Hits hard, with the option to hit even harder but as a damage-over-time effect.",
      Nature: "Channels the healing powers of nature. Has a lifesteal effect on its basic move. Has the option to sustain for long lengths of time at the cost of passiveness.",
      Slash: "A reactive duelist. Deals more damage if acting second. Has options to fight back against supereffective damage.",
      Stab: "A swift fighter who is favored to act first. Can punish fighters who are significantly slower.",
      Smash: "The strongest hitter, but with a speed disadvantage. Has the option to bring others down to its slow level.",
      Bow: "Blazing fast fighter. Has the option to slow down for more damage.",
      HeavyCrossbow: "Slow heavy hitter. Can forego doing damage for a turn to deal monstrous damage the next.",
      LightCrossbow: "Controlling fighter. Debilitates slower opponents, a defensive piece against slow actors.",
    },
  },

  market: {
    sectionLabel: "Token Market",
    tokenTabLabel: (t) => `${t} Tokens`,
    tokenTabHeld: (n) => `You have ${n}`,
    loadingMarket: "Loading market…",
    loadingMyOrders: "Loading your orders…",
    buyOrdersHeading: "Buy orders",
    sellOrdersHeading: "Sell orders",
    noOpenOrders: (side) => `No open ${side} orders.`,
    quantityLabel: "Quantity",
    priceLabel: "Price/unit",
    buyToggle: "Buy",
    sellToggle: "Sell",
    placeOrder: "Place Order",
    lastTrade: (price, quantity) => `Last trade: <strong>${price} coin</strong> × ${quantity}`,
    noTradesYet: "No trades yet for this token.",
    myOpenOrdersSectionLabel: "My open orders",
    noOpenOrdersOfMine: "You have no open orders.",
    cancelOrder: "Cancel",
    bookLevelPrice: (price) => `${price} coin`,
    bookLevelQuantity: (quantity) => `× ${quantity}`,
    bookOrderMine: "you",
    myOrderLine: (tokenType, remaining, quantity, price) => `${tokenType}: ${remaining}/${quantity} @ ${price} coin`,
  },

  leaderboard: {
    sectionLabel: "Leaderboard",
    loading: "Loading leaderboard…",
    empty: "No players yet.",
    rankLine: (rank, username) => `#${rank} ${username}`,
    progressLine: (tier, level) => `Tier ${tier}, Lv ${level}`,
  },

  // Move Compendium (a Guide topic) and the manual-battle move buttons -- both render the same
  // move cards (moveCards.js). The numbers themselves (Power, Mana, Speed, Priority, HP cost) come
  // live from game/moveCatalog.js and are never written here; this is only the wording. Each
  // description is keyed by the move's catalog key: `basic_<Affinity>` for basics, the ability id
  // for everything else. `short` fits on a battle button; `long` is the full compendium text.
  moves: {
    compendiumIntro: "Every move in the game, with its real numbers. Filter by slot or search by name.",
    searchPlaceholder: "Search moves…",
    filterAll: "All",
    noMatches: "No moves match that search.",
    loading: "Loading moves…",
    loadError: "Couldn't load the move list.",
    kindLabels: { basic: "Basics", signature: "Signatures", class: "Class abilities", generic: "Generic", special: "Specials" },
    kindSingular: { basic: "Basic", signature: "Signature", class: "Class ability", generic: "Generic", special: "Special" },
    // Who can equip a move, and when it starts working in battle (see "Building a fighter").
    whoCanUse: {
      basic: (aff, cls) => `Slot 1 for ${aff} fighters · a Slot 3 option for other ${cls} fighters (level 21)`,
      basicSolo: (aff) => `Slot 1 for ${aff} fighters`,
      signature: (aff) => `Slot 2 for ${aff} fighters · works from level 11`,
      class: (cls) => `A Slot 3 option for ${cls} fighters · works from level 21`,
      generic: "A Slot 4 option for every fighter · works from level 31",
      special: "A Special for every fighter · works from level 41",
    },
    stat: {
      power: (n) => `${n} Power`,
      mana: (n) => `${n} Mana`,
      free: "Free",
      speed: (n) => `${n > 0 ? "+" : ""}${n} Speed`,
      priority: "Priority",
      hpCost: (n) => `Costs ${n} HP`,
      oncePerBattle: "Once per battle",
    },
    notEnoughMana: "Not enough Mana",
    descriptions: {
      basic_Water: { short: "+20% Power if you act first", long: "Water's basic attack. Grants +1 Speed this turn, and hits for +20% Power if you act before your opponent." },
      basic_Fire: { short: "Big, reliable damage", long: "Fire's basic attack. The strongest Magic basic, with no conditions attached." },
      basic_Nature: { short: "Heals you for 50% of damage dealt", long: "Nature's basic attack. Lower Power than the other Magic basics, but heals you for half the damage it deals." },
      basic_Slash: { short: "+20% Power if you act second", long: "Slash's basic attack. Hits for +20% Power if your opponent acts before you this turn." },
      basic_Stab: { short: "Quick strike", long: "Stab's basic attack. Grants +1 Speed this turn, helping you strike first." },
      basic_Smash: { short: "Huge damage, but slow", long: "Smash's basic attack. The hardest-hitting basic in the game, at the cost of Speed this turn." },
      basic_Bow: { short: "The fastest basic", long: "Bow's basic attack. Grants +2 Speed this turn — more than any other basic." },
      basic_LightCrossbow: { short: "If first: foe's Power -20% this turn", long: "Light Crossbow's basic attack. If you act first, your opponent's Power is reduced by 20% for the rest of this turn." },
      basic_HeavyCrossbow: { short: "Heavy damage, but slow", long: "Heavy Crossbow's basic attack. Hits hard, at the cost of Speed this turn." },
      basic_Wark: { short: "Slow and steady", long: "Wark's basic attack. Low Power and slow, but Wark is neutral to every affinity — never weak to anything, never strong against anything." },

      frostbind: { short: "Chills; Freezes a Chilled foe", long: "Deals damage and Chills the target (Chill clears when it switches out). Hitting a target that's already Chilled Freezes it instead: -3 Speed that stays even through switching, until Cleansed." },
      ignite: { short: "Burns over 3 turns", long: "Sets the target burning: its Power is dealt as damage spread over the next 3 turns instead of all at once." },
      natures_callus: { short: "Goes last; heals damage taken + 125", long: "Deals no damage. Acts almost certainly last, then heals you for all the damage you took this turn, plus 125." },
      riposte: { short: "Counters a super-effective hit", long: "Acts almost certainly last. If you were hit by a super-effective attack this turn, strikes back at full Power. Otherwise it does nothing." },
      impale: { short: "+40 Power if you're still faster", long: "Costs 1 Speed this turn. If you still act first despite that, deals +40 bonus Power." },
      stunning_blow: { short: "Stuns: -3 Speed, survives switching", long: "Deals damage and Stuns the target: -3 Speed that stays even through switching, until Cleansed." },
      snipe: { short: "+40% Power if you act first", long: "Deals damage, with +40% Power if you act before your opponent." },
      hamstring: { short: "Foe -25% Power until it switches", long: "Deals damage and reduces the target's Power by 25% until it switches out." },
      brace: { short: "No attack; next move +100% Power", long: "Doesn't attack. If you survive the turn, your next move deals double Power." },
      taunt: { short: "Only hits if the foe switches", long: "Punishes switching: deals its full Power if your opponent switches out this turn, and nothing otherwise." },

      self_heal: { short: "Heal yourself for 250", long: "Restores 250 HP to yourself." },
      heal_other: { short: "Heal 500 at the end of next turn", long: "A delayed heal: at the end of your next turn, heals whichever of your fighters is on the field for 500 — including one you've just switched in." },
      berserk: { short: "+50% Power until you switch", long: "Raises your Power by 50% until this fighter switches out. Adds together with other Power bonuses." },
      vampirism: { short: "Next attack heals its full damage", long: "Your next attack heals you for all of the damage it deals." },
      pestilent_shot: { short: "Foe can't be healed this turn", long: "Deals damage, and the target can't be healed for the rest of this turn." },
      silencing_shot: { short: "If first: cancels a 30+ Mana move", long: "If you act first, deals damage and cancels your opponent's move this turn if it costs 30 Mana or more." },
      toughen: { short: "+50% Defense until you switch", long: "Raises your Defense by 50% until this fighter switches out." },
      grapple: { short: "Both fighters -50% Power", long: "Halves the Power of both you and your opponent until switch-out." },

      protect: { short: "Block this turn's attack", long: "Always acts first, and blocks your opponent's move this turn. Fails if you also used Protect last turn." },
      cleanse: { short: "Remove your negative statuses", long: "Removes every negative status effect from you — including Toxin, Frozen and Stunned, which otherwise survive switching." },
      haste: { short: "+3 Speed until you switch", long: "Raises your Speed by 3 until this fighter switches out." },
      slow: { short: "Foe -3 Speed until it switches", long: "Lowers the target's Speed by 3 until it switches out." },
      purge: { short: "Strip the foe's positive statuses", long: "Removes every positive status effect from your opponent." },
      toxin: { short: "100 damage every turn until Cleansed", long: "Poisons the target: 100 damage at the end of every turn, ignoring Defense. It stays through switching, and only Cleanse removes it." },

      insanity: { short: "+50% Power and +3 Speed", long: "Costs 500 HP (half your max). Grants +50% Power and +3 Speed until you switch out. If you don't have the HP, it fails but is still used up." },
      invincible: { short: "Block, plus +50% Defense", long: "Always acts first. Blocks your opponent's move this turn like Protect, and raises your Defense by 50% until you switch out." },
      revival_chant: { short: "+500 HP and full Mana", long: "Restores 500 HP (up to your max) and refills your Mana completely." },
      mystic: { short: "Next move free and empowered", long: "Your next move costs no Mana. If it deals damage, it deals 1.5× damage as a burn over 3 turns and heals you for half of it." },
      fierce: { short: "+100% Power until you switch", long: "Doubles your Power until you switch out. Adds together with Berserk and Insanity." },
    },
  },

  guide: {
    sectionLabel: "Game Guide",
    tocHint: "Pick a topic to read about it.",
    backToTopics: "← All topics",
    // Column headings and unlock labels for the "Leveling costs" table (GUIDE_GRAPHICS.levelCosts).
    levelCostHeaders: ["Reaching level", "That step costs", "Total from level 1", "Unlocks"],
    levelCostUnlocks: { 11: "Signature, Boots, Tactics", 21: "Slot 3", 31: "Slot 4", 41: "Special" },
    levelCostTokens: (n) => `${n.toLocaleString()} ${n === 1 ? "token" : "tokens"}`,
    // Every number in these sections is sourced from the live game engine (harness.js), not
    // approximated -- see BATTLE_SYSTEM_REFERENCE.md for the full precise breakdown these are
    // drawn from. If a number here ever needs updating, check that reference first rather than
    // guessing a plausible-sounding value.
    sections: [
      { title: "The Affinity Triangle", graphic: "affinityTriangle", colorizeAffinities: true, body: [
        "Magic beats Melee, Melee beats Ranged, and Ranged beats Magic. This relationship imposes a 25% damage bonus to whoever you beat. Wark is outside of this relationship with no weaknesses to be exploited.",
        "Beneath those three classes sit nine real affinities: Water, Fire and Nature for Magic; Slash, Stab and Smash for Melee; Bow, Light Crossbow and Heavy Crossbow for Ranged; plus Wark on its own. Each deals double damage to the affinities it counters, and takes half damage in return from them. Your own affinity's basic attack also hits 25% harder than an off-affinity one, so a fighter built around Water will always want Water's own basic in its kit.",
      ] },
      { title: "Fighters and their stats", graphic: "classStats", body: "Every fighter has 1000 max HP, no matter what they're built around — HP doesn't scale with class. Everything else does, though." },
      { title: "Boots", body: [
        "Every fighter of level 11 or higher chooses boots to wear:",
        "Fast Boots — +3 Speed, -10% Defense",
        "Power Boots — +10% Power",
        "Tank Boots — -3 Speed, +10% Defense",
      ] },
      { title: "Leveling up a fighter", body: "Every fighter also has a level, separate from everything above — it's meta-progression, not a battle-setup choice. In a fight, whoever's higher level gets a flat bonus to both Power and Defense equal to the gap between the two levels — a level 12 fighter facing a level 9 one fights with +3% Power and +3% Defense, one-sided, no penalty for the lower side. Raising a fighter's level costs tokens of its own class per step (Wark costs one of every token type instead, same as fielding it in the first place) — the exact number climbs with each level, so the first level costs the least and it gets steeper from there. How high you can push any one fighter is capped by your account's own campaign progress: the more campaign levels you've beaten in total, the higher that ceiling climbs. Two fighters at the same level fight exactly as if neither of this existed — the gap is what matters, not the number itself." },
      // Exact numbers for the leveling cost curve (index.js's POST /characters/:id/levelup: going from
      // level L to L+1 costs L tokens). The table is computed live in index.html's GUIDE_GRAPHICS.levelCosts.
      { title: "Leveling costs", graphic: "levelCosts", body: [
        "Raising a fighter from level L to level L+1 costs exactly L tokens of that fighter's own class: 1 → 2 costs 1 token, 2 → 3 costs 2, 10 → 11 costs 10, and so on. A Wark pays L of every token type instead.",
        "Added up, getting a fighter from level 1 to level N costs N × (N − 1) ÷ 2 tokens in total, so doubling a fighter's level roughly quadruples what it took to get there.",
        "You can't level a fighter past your account's cap: one more than the number of campaign levels you've beaten, up to a maximum of 100.",
      ] },
      { title: "Speed, turn order and priority", formulaReveal: "speed", formulaRevealLabel: "Speed = Status Effects + Boots + Move", body: [
        "Whoever ends up faster acts first. Speed ties result in a 50/50 coinflip for who goes first, re-rolled fresh every time it happens.",
        "The moves Protect and Invincible have priority — they act before anything else, regardless of Speed.",
      ] },
      { title: "Building a fighter", body: "Every fighter has four move slots plus a Special. Slot 1 is always your own affinity's basic attack, and Slot 2 is a fixed signature move tied to that affinity — neither is a choice, they come free, though Slot 2 only takes effect once this fighter reaches level 11. Slot 3 draws from your class's own ability pool (or one of your class's other two basics, if you'd rather diversify your damage type) and takes effect at level 21; Slot 4 is generic — Protect, Cleanse, Haste, Slow, Purge, or Toxin, the same six options no matter what you're playing — at level 31; Special is a shared pool of five (Insanity, Invincible, Revival Chant, Mystic, Fierce), triggering once per battle total, at level 41. Opponents run on a separate schedule: the AI starts using Slot 3/4/Special from account Tiers 3/4/5 on, regardless of any one fighter's own level, so don't assume a fight is basics-only just because your own kit isn't fully unlocked yet. None of it is locked in at creation — open the team editor any time to reshuffle a fighter's loadout." },
      { title: "Move Compendium", graphic: "moveCompendium", body: "Every move a fighter can use, with the same numbers the battle engine uses. Power, Mana and Speed are the move's own base values — boots, levels, affinity matchups and status effects all adjust them in an actual fight." },
      { title: "Status effects: sticky or not", body: "Not every status survives a switch, and knowing which ones do changes how you should think about swapping mid-fight. Most buffs and debuffs — speed changes, power changes, that kind of thing — clear the instant the affected fighter leaves the field, whether you switched them out on purpose or they just fainted. A smaller handful stick around even after benching: being Frozen or Stunned (both -3 Speed) and being Toxin-poisoned (unblockable damage every turn) all persist until something actually cures them — for Toxin, that's only Cleanse. Benching a poisoned fighter doesn't buy you a reset; they're still poisoned when you bring them back in." },
      { title: "Tiers and the campaign", body: "Your tier doubles as your team size — Tier 1 is a 1v1, Tier 5 is a full 5v5. Each tier has 10 levels: levels 1-9, then a boss at level 10. Every level's opponent is fixed — the exact same one for you and every other player, every attempt, forever — not freshly rolled each time. Tier 1's first nine levels are a fixed, hand-picked run built around whichever fighter you started with; Tier 2 and up are procedurally generated instead, but just as fixed, with each of the 9 real affinities guaranteed to headline exactly one of the tier's nine levels rather than being left to chance." },
      { title: "Farming the ladders", body: "Each of the three farming ladders is locked to one class, and a ladder drops the token of the class it counters -- not its own. Magic beats Melee, so the Magic ladder drops Melee tokens; Melee beats Ranged, so the Melee ladder drops Ranged tokens; Ranged beats Magic, so the Ranged ladder drops Magic tokens. Bringing the class that counters the ladder's is the efficient way to farm it — anything else still works, just less cleanly. Wark costs one token of every type to field, which is deliberate: if Wark becomes the strongest pick, demand for all three tokens rises, and the economy pulls itself back into balance." },
      { title: "Coin ladders", body: "From Tier 2, three coin ladders turn tokens into coin -- the coin that pays for Tactics unlocks. Each is defended by a role team (Stall, Breaker or Speedster) whose members change every run, and each eats one kind of token: Stall eats Melee, Breaker eats Ranged, Speedster eats Magic. A run costs exactly as many tokens as one token-ladder win earns, and the tokens are spent the moment you start, win or lose. Coin is paid only on a win, so the more reliably your team wins, the more you earn. Every run also costs a tick, the same as any fight." },
      { title: "The token market", body: "Can't farm what you're short on fast enough? Trade for it. The market is a real order book — place a buy order naming the price you'll pay, or a sell order naming the price you'll accept, and it matches automatically against the best available offer the moment it can. Anything that doesn't fully fill just sits in the book until it does, or until you cancel it and get back whatever's left unfilled." },
      { title: "Replays", body: "Every battle you fight is saved. Open one from Recent Battles or your match history to watch it turn by turn — including, for most turns, a finer-grained view of each side's action resolving one at a time before the next begins." },
      { title: "Tactics: automating a fighter", body: "At level 11, a fighter can carry a set of Tactics rules — one simple if-this-then-that decision per rule (a condition like \"self HP below 30%\" paired with an action like \"use Slot 2\"), evaluated in order every turn, falling back to a hardcoded \"always Slot 1\" if nothing matches or nothing's been set up. Every account starts with one free rule slot and zero unlocked conditions/actions, so that slot can't hold anything meaningful until you buy at least one of each from the Tactics screen — conditions run 100-250 coin, actions 150-300, and up to four more rule slots (200, 400, 700, then 1100 coin) stack on top of the first free one. A custom fallback action (instead of the hardcoded Slot 1) is its own 300-coin unlock. None of it applies below level 11 — an unconfigured or too-low-level fighter just always opens with Slot 1." },
      { title: "Team slots and recruiting", body: "Your account's tier doubles as your team size, from a 1v1 at Tier 1 up to a full 5v5 from Tier 5 on, capped there through Tier 10 — five is the most fighters you'll ever field at once. Your very first character is free, picked the moment you sign up; every one after that costs 1000 coin from the roster panel and only becomes available once you've beaten the Tier 1 boss (Tier 2). Wark carries its own toll on top of that coin, win or first-pick: one Magic, one Melee and one Ranged token, spent the instant it's fielded." },
    ],
  },

  settings: {
    sectionLabel: "Settings",
    changePasswordSectionLabel: "Change password",
    currentPasswordPlaceholder: "Current password",
    newPasswordPlaceholder: "New password (min 6 characters)",
    confirmPasswordPlaceholder: "Confirm new password",
    changePasswordButton: "Change Password",
    passwordChanged: "Password changed.",
    errorPasswordMismatch: "New password and confirmation don't match.",
    privacyPolicySectionLabel: "Privacy Policy",
    privacyShowButton: "Show policy",
    privacyHideButton: "Hide policy",
    dangerZoneSectionLabel: "Danger zone",
    deleteAccountButton: "Delete Account",
    deleteConfirmWarning: "This permanently deletes your account, characters, battle history, and chat messages. Trades you've made stay on record for the other trader, with your identity removed from them. This can't be undone.",
    deleteConfirmPasswordPlaceholder: "Enter your password to confirm",
    deleteConfirmButton: "Permanently Delete My Account",
    deleteCancelButton: "Cancel",
    errorDeletePasswordRequired: "Enter your password to confirm.",
    // Local-only convenience for testing the cooldown ring without waiting out the real minute
    // or hand-editing the DB -- only rendered at all when /me reports the server will honor it
    // (see index.js's DEV_TOOLS_ENABLED, off by default in production).
  },

  // The "Updating..." overlay shown while the server restarts for a deploy (index.html's
  // showUpdatingOverlay). The full-page version players see on a fresh load is public/maintenance.html.
  maintenance: {
    title: "Update in progress",
    body: "We're installing an update -- this usually takes a few seconds. The game will reload by itself when it's back.",
  },

  chat: {
    emptyState: "No messages yet — say hello.",
    inputPlaceholder: "Message the room…",
    inputTooltip: "Supports **bold**, *italic*, ~~strikethrough~~, and emoji",
    sendButton: "Send",
    collapseButtonTitle: "Collapse chat",
    expandButtonTitle: "Expand chat",
    // System announcements the server posts into the room (chat rows carrying an `event`, see
    // index.js's announceDuelResult). `e` is the event object exactly as the server stored it.
    systemName: "Arena",
    event: {
      duelResult: (e) =>
        e.winner === null
          ? `⚔ ${e.players[0]} and ${e.players[1]} fought to a draw in a Tier ${e.tier} ${e.teamSize}v${e.teamSize} duel.`
          : e.forfeit
            ? `⚔ ${e.loser} forfeited their Tier ${e.tier} ${e.teamSize}v${e.teamSize} duel to ${e.winner}.`
            : `⚔ ${e.winner} defeated ${e.loser} in a Tier ${e.tier} ${e.teamSize}v${e.teamSize} duel!`,
    },
  },

  duel: {
    navLabel: "Duel",
    sectionLabel: "Duel",
    intro: [
      "Challenge another player to a manual fight. No rewards are granted, and this doesn't interfere with your action.",
      "The format of the duel is determined by whichever of you is lower tier.",
    ],
    challengeButton: "Challenge to a duel",
    challengeIcon: "⚔",
    loadingMatchup: "Working out the format…",
    noTargetHint: "Click ⚔ next to a name in chat to challenge them.",
    formatBanner: (tier, teamSize) => `Tier ${tier} ${teamSize}v${teamSize}`,
    challengingHint: (name) => `Pick your team to challenge ${name}.`,
    respondingHint: (name) => `Pick your team to fight ${name}.`,
    sendButton: "Send Challenge",
    acceptButton: "Accept",
    declineButton: "Decline",
    cancelButton: "Cancel",
    cancelSelectButton: "Back",
    incomingHeading: "Incoming Challenges",
    outgoingHeading: "Sent Challenges",
    noIncoming: "No one's challenged you.",
    noOutgoing: "You haven't sent a challenge.",
    incomingFrom: (name) => `${name} challenged you:`,
    outgoingTo: (name) => `Waiting on ${name}:`,
    returnToDuelButton: "Return to your duel",
    battleSectionLabel: "Duel",
    battleHeading: (name, tier, teamSize, turnNum) => `vs ${name} · Tier ${tier} ${teamSize}v${teamSize} · Turn ${turnNum}`,
    chooseWithin: (secs) => `Your move — ${secs}s left, or the AI picks for you.`,
    waitingFor: (name, secs) => `Waiting for ${name}… (${secs}s)`,
    forfeitButton: "Forfeit Duel",
    forfeitConfirm: "Forfeit this duel? It counts as a loss.",
    youForfeited: "You forfeited.",
    opponentForfeited: (name) => `${name} forfeited.`,
    backToDuelsButton: "Back to Duels",
  },

  sidebar: {
    expandPanelTitle: (side) => `Expand ${side} panel`,
    collapsePanelTitle: (side) => `Collapse ${side} panel`,
  },

  // battle-replay-viewer.html is a separate page with its own <script src="strings.js">, not
  // loaded through index.html -- kept in this same file rather than a second one, so there is
  // still exactly one place to find and hand-edit any piece of text in the game.
  replay: {
    backToDashboard: "Back to dashboard",
    heading: "Battle Replay Viewer",
    subtitle: "Loads a battle record JSON produced by capture_battle.js and plays it back turn by turn.",
    dropzoneLabel: "Drop a battle_record.json file here, or click to choose one",
    dropzoneHint: 'Generate one with: node capture_battle.js "&lt;LeftPreset&gt;" Hard "&lt;RightPreset&gt;" Hard out.json',
    loadingBattle: (id) => `Loading battle #${id}…`,
    couldntLoadBattle: (id, message) => `Couldn't load battle #${id}: ${message}`,
    couldntLoadFile: (message) => `Couldn't load that file: ${message}`,
    firstTurnTitle: "First turn",
    prevTurnTitle: "Previous turn",
    playPauseTitle: "Play/Pause",
    nextTurnTitle: "Next turn",
    lastTurnTitle: "Last turn",
    playLabel: "▶ Play",
    pauseLabel: "⏸ Pause",
    speedSlow: "Slow",
    speedNormal: "Normal",
    speedFast: "Fast",
    loadDifferentBattle: "Load a different battle",
    exportReplay: "Download replay (JSON)",
    fullLogHeading: "Full battle log",
    levelLabel: (n) => `Lv ${n}`,
    // Status chip hover text (replayFormat.js's statusChipHtml) -- the dashed/solid outline is the at-a-glance cue.
    statusVolatileTitle: (label) => `${label} — clears when this fighter switches out`,
    statusPersistsTitle: (label) => `${label} — persists through switching (only Cleanse removes it)`,
    classLabel: { Magic: "Mage", Melee: "Fighter", Ranged: "Ranger", Wark: "Wark" },
    startMarker: "— Start —",
    turnMarker: (n) => `— Turn ${n} —`,
    startingPositions: "Starting positions — no actions yet.",
    beforeTurn1: "Before Turn 1",
    turnCounter: (n, last) => `Turn ${n} / ${last}`,
    actsSuffix: (name) => ` — ${name} acts`,
    resolvesSuffix: " — turn resolves",
    draw: "Draw",
    sideWins: (name) => `${name} wins`,
  },

  // Standardized tutorial popup content (see showTutorialPopup in index.html) -- gotIt is the
  // one shared dismiss-button label every tutorial moment uses; everything else here is the
  // actual message text for a specific moment, one entry per moment.
  tutorial: {
    gotIt: "Got it",
    // Shown instead of any individual unlock's own title when more than one condition is crossed
    // in the same check (see composeTutorials in index.html) -- each one's own title still appears
    // as an in-body sub-heading, this is just the overall popup's heading in that case.
    multipleUnlockedTitle: "A few things just unlocked",
    // First time a player loses 3 campaign fights in a row at one level (index.html's TUTORIAL_SCHEDULE,
    // key "stuckOnLevel"). DRAFT -- the owner is rewriting this copy.
    stuckOnLevelTitle: "Hitting a wall?",
    stuckOnLevelBody: [
      "Three losses in a row usually means your fighters need levels, not luck. Opponents get tougher as you climb, and every level one fighter has over another gives it a small edge in Power and Defense.",
      "Open Ladders and farm for tokens -- each ladder card shows which token it drops, and a fighter levels up with tokens of its own class. Then open that fighter in your team panel and press Level Up.",
      "Stuck on a ladder too? Pick a lower ladder tier there -- its fights are easier, and they still pay tokens.",
    ],
    firstCampaignTitle: "Welcome to Tenfold",
    firstCampaignBody: [
      "You have just picked your first fighter, and the Campaign lies ahead. The Campaign serves as your main form of progression, used to unlock more content and features. It is structured in sets of 10 levels, moving you up a tier after you beat the 10th. Each 10th fight is intentionally designed to challenge you, while fights 1-9 will often be procedural generated.",
      "These first 10 levels serve as a tutorial where you will fight each of the 10 possible affinities. Pay close attention to affinity matchups, and you will succeed.",
    ],
    teammateGrantedTitle: "Someone joined your bench",
    teammateGrantedBody: [
      "That's a free teammate, not a swap — your starter is still your active fighter. Open your roster and activate the new one yourself before your next attempt.",
      "A couple of the fights ahead in Tier 1 are only winnable with the right one of you two standing in — if a fight refuses to go your way no matter how many tries, that's usually the sign.",
    ],
    bossUnlockedTitle: "The boss is up",
    bossUnlockedBody: [
      "Level 10 isn't a random fight — it's built specifically to counter whichever fighter you started with, from a different class entirely.",
      "Same rules as the rest of Tier 1: no boots yet, and you can field anyone you've unlocked, starter or teammate, whoever actually wins it. Beat it and you move up a tier for good.",
    ],
    tierTwoUnlockedTitle: "Tier 2: recruiting opens up",
    tierTwoUnlockedBody: [
      "You can bring on a second fighter now — 1000 coin, from the roster panel. They start at level 1 with no kit built out, so give them a moment before you lean on them.",
      "Wark costs a toll on top of the coin: one Magic, one Melee and one Ranged token, spent the instant you field it.",
    ],
    coinLaddersUnlockedTitle: "Coin ladders: tokens into coin",
    coinLaddersUnlockedBody: [
      "Three coin ladders just opened — Stall, Breaker and Speedster — each defended by a role team that eats one kind of token (Melee, Ranged and Magic respectively) and pays coin on a win.",
      "A run costs exactly as many tokens as one token-ladder win earns, spent the moment you start, win or lose — so the more reliably your team wins, the more you actually come out ahead.",
    ],
    tacticsUnlockedTitle: "Tactics: fight without your thumbs",
    tacticsUnlockedBody: [
      "Level 11 opens up three things on this fighter at once: their Signature move (Slot 2) becomes usable, Boots become equippable, and Tactics opens up — a set of if-this-then-that rules you hand them so they can play a ladder run on their own.",
      "You get one rule slot free. More conditions, actions and slots are for sale from the Tactics screen if you want deeper control later.",
    ],
    kitSlot3UnlockedTitle: "Slot 3 is open",
    kitSlot3UnlockedBody: "The third ability slot is unlocked now. Get a Fighter to level 21 to unlock it yourself. This slot can either be selected from a class-specific pool of moves, or it can be one of the other affinity-basics from the same class.",
    kitSlot4UnlockedTitle: "Slot 4 is open",
    kitSlot4UnlockedBody: "The fourth ability slot is unlocked now. Get a Fighter to level 31 to unlock it yourself. This slot is selected from a generic pool of abilities that any Fighter can access.",
    kitSpecialUnlockedTitle: "Special is open",
    kitSpecialUnlockedBody: "The special ability slot is unlocked now. Get a Fighter to level 41 to unlock it yourself. This slot can only be used by each fighter once per battle. It is selected from a generic pool that any Fighter can access.",
    bankPushUnlockedTitle: "Bank/Push: deciding when to stop",
    bankPushUnlockedBody: [
      "Past level 51 on any fighter, winning a ladder run asks you a real question: bank what you've got, or push one more leg at the risk of losing it all.",
      "If you'd rather not make that call every single time, Ladder Policy (in the shop) can automate it — push to a fixed depth for 200 coin, or push until you actually lose for 500.",
    ],
    recruitedFighterTitle: "A new face on the roster",
    recruitedFighterBody: "They start at level 1 with a bare kit — Slot 1 and their basic boots, nothing else chosen yet. Open the team editor to build them out, and don't expect them to carry a fight until they've caught up a bit.",
  },
};
