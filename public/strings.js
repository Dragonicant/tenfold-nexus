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
  // How campaign progress is named anywhere on the page. Tiers 1-10 are "Tier N, Level L". After the
  // Tier 10 boss there are no tiers: it's the endless run, stored as tier 11 with the level counting its
  // steps, and shown as just "<endless> L". Change `endless` to rename it (the Guide's "Tiers and the
  // campaign" entry names it too).
  tiers: {
    endless: "Ascension",
    isEndless: (tier) => Number(tier) > 10,
    // A tier on its own (ladders, duels): "Tier 7", or just "Ascension".
    name: (tier) => (STRINGS.tiers.isEndless(tier) ? STRINGS.tiers.endless : `Tier ${tier}`),
    // A campaign position: "Tier 7, Level 3", or "Ascension 12".
    position: (tier, level) => (STRINGS.tiers.isEndless(tier) ? `${STRINGS.tiers.endless} ${level}` : `Tier ${tier}, Level ${level}`),
  },

  // Pre-login landing hero (landingHero() in index.html).
  landing: {
    kicker: "PBBG PvP Monster Battler",
    wordmarkAlt: "Tenfold",
    subbrand: "Nexus",
    tagline: "10 affinities. One arena.",
    join: "Join the Fray",
    playAsGuest: "or play as a guest",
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
    // Guest mode of the auth card (POST /guest): consent only, no name or password yet.
    headingGuest: "Play as a guest",
    subtitleGuest: "Jump straight in. Your progress is kept in this browser; save your account from Settings any time to keep it for good.",
    submitGuest: "Start Playing",
    submitGuestLoading: "Starting…",
    errorAgeNotConfirmedGuest: "You must confirm you are 13 or older to play.",
    errorPolicyNotAgreedGuest: "You must agree to the Privacy Policy to play.",
    guestToSignupPrompt: "Want an account right away? ",
    guestPrompt: "Just looking? ",
    guestLink: "Play as a guest",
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
    contactEmail: "privacy@tenfold.nexus",
    // sections[0].body is a function -- bakes in operator + contactEmail at render time.
    sections: [
      { title: "Who we are", body: (operator, email) => `This Privacy Policy explains what data ${operator} ("we", "us") collects when you play the Game, why, and the rights you have over it. For any privacy request, contact ${email}.` },
      { title: "What we collect", body: "Your username and a password — we only ever store a salted hash of it, never the password itself. Your coin and token balances, tier and level progress, and the characters you build (class, affinity, boots, and ability choices). The full turn-by-turn result of every battle you fight. Anything you post in the shared chat room, stored with your username and a timestamp — chat is visible to every other player, so treat it that way. The buy and sell orders you place and the trades you complete on the token market. The teams you save, with how each fighter is set up. If you join the daily Arena: the team you enter, your Arena rating, and the result of each Arena fight with a replay of it. For each account we also count, per day, how many actions you take and which hours of the day you take them in, only to spot automated play; these counts contain no message text, IP address or device details. A signed login token is kept in your own browser's storage to keep you logged in (it renews while you play); we don't use tracking cookies and we don't log your IP address. If the game hits an error in your browser, a report of it is sent to us: the error message, the page, your browser's name and version, and your account number if you're logged in. We also keep daily totals of how the game is played, such as how many fights are won at each level, which don't identify anyone." },
      { title: "Why we collect it", body: "Every piece of data above exists to run the game itself — your account, your team, your progress, the market, the chat room. None of it is used for advertising, and none of it is sold or given to anyone else." },
      { title: "Who we share it with", body: "Nobody. We don't share, sell, or disclose your data to third parties. If that ever changes, this policy changes first, before we do it." },
      { title: "How long we keep it", body: "For as long as your account exists. Saved accounts are never deleted automatically — your data stays until you ask us to remove it. Guest accounts (played without a username and password) are deleted automatically after 30 days without play. Arena replays, and the copy of the team you had entered on a given day, are deleted after 3 days. Your Arena rating and record are kept for as long as your account exists. Daily action counts are deleted after 30 days." },
      { title: "Your rights", body: "You can change your password at any time from Settings. You can permanently delete your account, also from Settings — doing so erases your characters, battle history, chat messages, Arena entry, rating and fights, and daily action counts outright. Arena fights you were in are erased for your opponents too, because the replay contains your name. Trades you've completed stay on record (the other trader's own history shouldn't disappear because you deleted your account), but your identity is removed from them first, so nothing left behind can be traced back to you." },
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
    restoreFailed: "Couldn't reach the game just now (too many requests, or a connection problem). You are still logged in.",
    restoreRetry: "Try again",
    couldntLoadRoster: "Couldn't load your roster.",
    couldntLoadHistory: "Couldn't load battle history.",
  },

  battle: {
    sectionLabel: "Battle",
    tierLevel: (tier, level) => STRINGS.tiers.position(tier, level),
    fightCampaign: "Fight Campaign",
    // A manual battle picked while the ring runs is held by the page and starts when the ring ends.
    manualQueuedKind: (label) => `Manual ${label}`,
    manualQueuedNotice: (label) => `${label} queued — it starts the moment the ring finishes. Keep this tab open.`,
    farmLadder: (cls) => `Farm ${cls} Ladder`,
    browseSectionLabel: "Menu",
    // Home = the "What's going on" view (index.html homeNavBtn).
    navHome: "Home",
    navMarket: "Market",
    navLeaderboard: "Leaderboard",
    navArena: "Arena",
    navGuide: "Game Guide",
    navSettings: "Settings",
    watchReplay: "Watch replay →",
    whatsGoingOn: "What's going on",
    noResultYet: "Fight from the Battle panel to see the result here.",
    recentBattles: "Recent battles",
    loadingHistory: "Loading battle history…",
    noBattlesYet: "No battles yet.",
    // Recent battles filter (index.html historyFilterRow): one chip per GET /battles?kind= category.
    historyFilters: { all: "All", campaign: "Campaign", ladder: "Ladders", coin: "Coin ladders", duel: "Duels" },
    historyEmpty: { campaign: "No campaign battles yet.", ladder: "No ladder battles yet.", coin: "No coin ladder runs yet.", duel: "No duels yet." },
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
        return (tier === "1" ? `Campaign Level ${level}` : `Campaign ${STRINGS.tiers.position(tier, level)}`) + " — ";
      }
      // Streak kinds look like "ladder_ranged_streak" (see ladder-streak-system-spec.md) --
      // stripped back down to the same "Ranged Ladder" label the old single-fight ladder used,
      // with the streak's depth appended the same way campaign appends its level.
      // Ladders always name their tier (unlike campaign's Tier 1 shorthand above): the ladder tier is
      // the player's own choice, so "which tier was this?" is real information on every row. The
      // ref starts with it ("tier2", or "tier2_depth1" for an auto-fired ladder fight).
      const ladderTier = (ref.match(/^tier(\d+)/) || [])[1];
      const withTier = (label) => (ladderTier ? `${label}, ${STRINGS.tiers.name(ladderTier)}` : label);
      if (kind.startsWith("coin_")) {
        const role = kind.slice("coin_".length);
        const id = `${role.charAt(0).toUpperCase()}${role.slice(1)}`; // "coin_stall" -> the Stall id
        return `${withTier(`${STRINGS.coinLadders.names[id] || id} Coin Ladder`)} — `;
      }
      if (kind.startsWith("ladder_")) {
        const isStreak = kind.endsWith("_streak");
        const cls = kind.slice("ladder_".length, isStreak ? -"_streak".length : undefined);
        const label = withTier(`${cls.charAt(0).toUpperCase()}${cls.slice(1)} Ladder`);
        const depthMatch = isStreak && ref.match(/_depth(\d+)$/);
        // Only a real push (depth 2+) is worth naming -- every plain ladder fight is still stored as
        // a depth-1 "streak" internally, so saying so would just be noise.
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
      "Each ladder is an endless run of one class's teams, at the tier picked below. Wins pay tokens, which level up fighters.",
    ],
    cardTitle: (cls) => `${cls} Ladder`,
    fights: (cls, affinities) => `You fight ${cls} teams built from ${affinities}.`,
    dropsLabel: "Drops",
    dropsToken: (token) => `${token} tokens`,
    yourTier: (tier, enemyLevel, reward, token) => `At ${STRINGS.tiers.name(tier)}: ${Math.min(tier, 5)}v${Math.min(tier, 5)} teams, enemy level ${enemyLevel}. Each win pays ${reward} ${token} ${reward === 1 ? "token" : "tokens"}.`,
    manualHint: "Tick the Manual battle box in the Battle panel first to play a ladder fight turn by turn.",
    // Tier picker for the token ladders (index.html renderLadderTierPicker).
    tierPickerLabel: "Ladder tier",
    tierOption: (t) => STRINGS.tiers.name(t),
  },

  // The Campaign screen (index.html campaignPanel; GET /campaign/preview).
  campaign: {
    navLabel: "Campaign",
    sectionLabel: "Campaign",
    tierTitle: (tier, level) => (STRINGS.tiers.isEndless(tier) ? STRINGS.tiers.position(tier, level) : STRINGS.tiers.name(tier)),
    levelSub: (level, teamSize) => `Level ${level} of 10 · ${teamSize}v${teamSize}`,
    endlessSub: (teamSize) => `${teamSize}v${teamSize} · no end`,
    // The Ascension's track (index.html renderAscensionTrack).
    ascensionStop: (n) => `${STRINGS.tiers.endless} ${n}`,
    ascensionEndlessMark: "∞",
    ascensionEndlessTitle: "The Ascension has no end",
    bossSub: (tier) => `Boss fight · beat it to reach ${STRINGS.tiers.isEndless(tier + 1) ? `${STRINGS.tiers.endless} 1` : STRINGS.tiers.name(tier + 1)}`,
    levelStop: (l) => `Level ${l}`,
    bossStop: "Level 10: the boss",
    nextOpponent: "Next opponent",
    // Replay of the player's most recent fight at the current level (GET /campaign/preview's lastAttempt).
    lastAttempt: (won) => `Watch your last attempt at this level (${won ? "won" : "lost"}) →`,
    enemyLevel: (level) => `Lv ${level}`,
    weakTo: "Weak to",
    noWeakness: "No weaknesses",
    teammateGrant: (aff) => `Attempting this level grants you a free ${aff} teammate.`,
  },

  // Coin ladders (see game/coinLadders.js): the token -> coin half of the economy.
  coinLadders: {
    sectionLabel: "Coin Ladders",
    intro: "Coin ladders turn tokens into coin. A run costs tokens up front and pays coin only on a win. Each run takes a tick.",
    // What players see for each coin ladder. The keys (Stall/Breaker/Speedster) are internal ids --
    // stored in battle history, queued repeats and API calls -- so only these display names change.
    names: { Stall: "Fortress", Breaker: "Juggernaut", Speedster: "Tempest" },
    cardTitle: (role) => `${STRINGS.coinLadders.names[role] || role} Coin Ladder`,
    roles: {
      Stall: "A defensive team built to outlast you: Tank boots, protection and sustain.",
      Breaker: "A hard-hitting team built to break through defenses: Power boots and damage buffs.",
      Speedster: "A fast team built to act first: Fast boots, Haste and Slow.",
    },
    role: (affinities) => `Role: ${affinities}. The members change every run.`,
    cost: (n, token) => `Costs ${n} ${token} ${n === 1 ? "token" : "tokens"} per run -- spent even if you lose.`,
    have: (n, token) => `You have ${n} ${token} tokens.`,
    // Same shape as ladders.yourTier on the token ladder cards.
    yourTier: (tier, enemyLevel, coin) => `At ${STRINGS.tiers.name(tier)}: ${Math.min(tier, 5)}v${Math.min(tier, 5)} teams, enemy level ${enemyLevel}. Each win pays ${coin} coin.`,
    locked: (tier) => `Unlocks at Tier ${tier}.`,
    runButton: (role) => `Run ${STRINGS.coinLadders.names[role] || role} Coin Ladder`,
    tokensSpent: (n, type) => `-${n} ${type} ${n === 1 ? "token" : "tokens"}`,
    repeatStoppedTokens: (role, need, token, have) => `Repeat stopped: a ${STRINGS.coinLadders.names[role] || role} coin run needs ${need} ${token} tokens and you have ${have}.`,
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
    // A multi-step repeat queue's ring label -- "Repeating: Ranged Ladder (step 2 of 3)".
    ringRepeatingStepLabel: (label, n, total) => `${label} (step ${n} of ${total})`,
    stopRepeat: "Stop",
    stopRepeatTitle: "Stop repeating -- nothing else will start automatically",
    queuedFreshNotice: (label) => `${label} queued — it fires the instant the ring finishes, then keeps repeating every ring until you press Stop.`,
    queuedKindCampaign: "Campaign",
    queuedKindLadder: (cls) => `${cls} Ladder`,
    queuedKindCoin: (role) => `${STRINGS.coinLadders.names[role] || role} Coin Ladder`,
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

  // The repeat queue builder (index.html's repeatQueuePanel): an ordered list of steps the idle
  // repeat works through -- "Campaign, then farm the Ranged ladder" -- instead of just one action
  // repeated forever. See index.js's normalizeQueue for the real { steps, current, lossStreak } shape.
  repeatQueue: {
    sectionLabel: "Repeat queue",
    hint: "Works through your queued steps in order, repeating each one until it's done.",
    collapseExpandTitle: "Show the queue",
    collapseCollapseTitle: "Hide the queue",
    collapsedSummary: (n) => (n === 0 ? "Nothing queued" : `${n} step${n === 1 ? "" : "s"} queued`),
    stepLabel: (n, label) => `${n}. ${label}`,
    stepCurrentTag: "current",
    moveUp: "Move up",
    moveDown: "Move down",
    removeStep: "Remove",
    addLabel: "Add a step",
    addCampaign: "Campaign",
    addLadder: (cls) => `${cls} Ladder`,
    addCoin: (role) => `${STRINGS.coinLadders.names[role] || role} Coin Ladder`,
    addButton: "Add",
    lossLimitLabel: "Stop after this many losses in a row (blank = never)",
    lossLimitPlaceholder: "never",
    emptyHint: "Nothing queued yet -- add a step below, or just click Campaign/a ladder/a coin run as usual for a plain one-step repeat.",
    tooManySteps: (max) => `A queue can hold at most ${max} steps.`,
    // The fallback: insurance, not another queue step -- see index.js's normalizeQueue.
    fallbackLabel: "Fallback action",
    fallbackHint: "Runs in place of the queue above on any tick it's completely stuck (e.g. every ladder above is out of tokens) -- so an unattended account keeps doing something instead of just sitting idle. It doesn't replace the queue; the queue picks back up on its own the moment it's unstuck.",
    fallbackNone: "None",
    // "+ Queue" buttons on the Campaign/Ladders/Coin ladder screens themselves -- opens the add-step
    // popup (see addModal* below) for that action without starting it, so a player never has to
    // leave the screen they're already looking at just to queue it up.
    addToQueueLabel: "+ Queue",
    addToQueueTitle: "Add to your repeat queue without starting it now",
    addedConfirm: "Added",
    // The "+ Queue" / "Add a step" popup: configure a step before it's added, instead of adding it
    // instantly with nothing set and having to hunt it down in the list afterward. Every field here
    // is also editable inline in the list later (see teamLabel/repeatCountLabel below).
    addModalTitle: (label) => `Add "${label}" to your queue`,
    addModalAddButton: "Add to queue",
    addModalCancelButton: "Cancel",
    teamLabel: "Team",
    teamActiveOption: "Whatever's active",
    teamOptionLabel: (t) => `${t.name}${t.active ? " (active)" : ""}${t.size === 0 ? " -- empty" : ""}`,
    repeatCountCheckLabel: "Stop after a set number of runs",
    repeatCountPlaceholder: "e.g. 20",
    repeatCountError: "Enter how many runs, or leave that box unchecked",
    lossLimitCheckLabel: "Stop after this many losses in a row",
    lossLimitError: "Enter how many losses, or leave that box unchecked",
    // Inline, per-row equivalents of the same three fields, once a step's already in the list.
    teamInlineLabel: "Team",
    tierLabel: "Tier",
    queueFinished: "Your repeat queue finished its last step.",
    tierDefaultOption: "Ladder tier setting",
    tierOption: (t) => `Tier ${t}`,
    repeatCountInlineLabel: "Runs",
    repeatCountInlinePlaceholder: "always",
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
    lineupUnsaved: (name) => `Changed from ${name}, not saved to it`,
    loading: "Loading your roster…",
    empty: "No characters yet.",
    benchButton: "Bench",
    // The team strip's filled slots (index.html renderTeamStrip): a click benches that fighter.
    removeFromTeamTitle: (name) => `Remove ${name} from the team`,
    removeFromTeamLabel: "✕ Remove",
    activateButton: "Activate",
    teamFull: "Your team is full. Remove a fighter from the team first (click them in the team strip).",
    benched: "Benched",
    activeSlot: (slot) => `Active (slot ${slot})`, // slot counts from 1 (the stored slot_position is 0-based)
    createCharacter: "Create Character",
    // Recruiting a new fighter: free for the starter, then coin-priced and locked until Tier 2.
    recruitFighter: (coin) => `Recruit Fighter (${coin} coin)`,
    recruitNeedCoin: (coin) => `Costs ${coin} coin`,
    editorLoading: "Loading ability options…",
    editorBoots: "Boots",
    // Same numbers as the Guide's "Boots" entry -- shown as each button's hover text.
    editorBootsNote: {
      Fast: "+3 Speed, -10% Defense",
      Power: "+10% Power",
      Tank: "-3 Speed, +10% Defense",
    },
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
    // no class-specific token of its own. Same two strings for a one-level click and a bulk jump
    // -- the total they show is just whatever the target-level box is currently set to.
    levelUpCostWark: (cost) => `Level Up (${cost} of each token)`,
    levelUpCost: (cost, cls) => `Level Up (${cost} ${cls} token${cost === 1 ? "" : "s"})`,
    levelTargetLabel: "Level to",
    levelCapNote: (cap) => `Capped at Level ${cap} by your account's campaign progress — beat more campaign levels to raise it.`,
    levelMaxNote: (max) => `Level ${max} is the highest a fighter can go.`,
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
      enemy_class_is: "Enemy class is",
    },
    conditionDescriptions: {
      self_hp_below: "Fires when your own HP drops below a chosen percent.",
      enemy_hp_below: "Fires when the opponent's HP drops below a chosen percent.",
      self_mana_available: "Fires only if you currently have enough Mana for this same rule's action -- so it never fires and then fails to afford it.",
      enemy_status_present: "Fires while the opponent has a specific status (e.g. Chilled).",
      self_status_present: "Fires while you have a specific status (e.g. Frozen).",
      enemy_affinity_is: "Fires while the opponent's affinity is exactly the one you pick here -- picked by hand, never auto-detected.",
      enemy_class_is: "Fires while the opponent's class (Magic, Melee, Ranged or Wark) is the one you pick here.",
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
    // Next to an action this fighter can't use, so the rule is skipped in battle.
    actionLockedNote: (level) => `Unlocks at level ${level}: this rule is skipped`,
    actionEmptyNote: (slot) => `No ${slot} selected: this rule is skipped`,
    fallbackSectionLabel: "Fallback (runs if no rule above fires)",
    ifLabel: "If",
    thenLabel: "then",
    // Combining conditions (tacticsScreen.js): up to 3 per rule, joined by AND/OR, each can be NOT'd.
    andLabel: "AND",
    orLabel: "OR",
    joinToggleTitle: "Click to switch between AND (all must be true) and OR (any can be true)",
    addConditionButton: "+ condition",
    addConditionTitle: "Add another condition to this rule (up to 3)",
    notLabel: "NOT",
    notTitle: "Fire when this condition is false instead",
    notPrefix: (label) => `NOT ${label}`,
    percentSuffix: "%",
    switchTargetPlaceholder: "Choose a teammate…",
    switchNoTeammates: "You have no other characters to switch to yet.",
    addRuleButton: "Add rule",
    removeRuleButton: "Remove",
    saveAllButton: "Save all changes",
    saveFighterFailed: (name, message) => `Couldn't save ${name}: ${message}`,
    conditionsHeading: "Conditions",
    actionsHeading: "Actions",
    fallbackUnlockLabel: "Configurable fallback",
    fallbackUnlockDescription: "Replace the hardcoded \"Always Slot 1\" default with any action you've unlocked.",
    unlockFailed: (message) => `Couldn't unlock: ${message}`,

    // ---- Tactics screen (tacticsScreen.js) ----
    screenTitle: "TACTICS",
    // Team slots: saved presets of a whole team plus each character's loadout (boots, Slot 3, Slot 4, Special) and tactics for it.
    teamsLabel: "Team slots",
    teamSize: (n) => (n === 1 ? "1 fighter" : `${n} fighters`),
    activeTeamTag: "active",
    newTeamButton: "+ New team",
    renameTeamButton: "Rename",
    saveTeamNameButton: "Save",
    deleteTeamLabel: (name) => `Delete ${name}`,
    deleteTeamConfirm: (name) => `Delete "${name}"? Its saved team, loadouts and tactics can't be recovered.`,
    lineupChangedNote: (name) => `Your lineup has changes that aren't saved to ${name} (fighters in or out, boots, moves).`,
    saveLineupButton: "Save lineup to team",
    revertLineupButton: "Revert",
    discardLineupConfirm: (name) => `Your lineup has changes that aren't saved to ${name}. Switching teams will discard them. Switch anyway?`,
    revertLineupConfirm: (name) => `Reload ${name} as it was last saved? Unsaved lineup changes will be lost.`,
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
    strongAgainstLabel: "Strong against",
    weakToLabel: "Weak to",
    warkMatchups: "No affinity strengths or weaknesses",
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
    unsavedNote: (n) => (n === 1 ? "Unsaved changes" : `Unsaved changes on ${n} fighters`),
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
      enemy_class_is: (v) => `Enemy is ${v}`,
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
    loadFailed: "Couldn't load the market.",
    retryButton: "Try again",
    buyOrdersHeading: "Buy orders",
    sellOrdersHeading: "Sell orders",
    noOpenOrders: (side) => `No open ${side} orders.`,
    quantityLabel: "Quantity",
    priceLabel: "Price/unit",
    buyToggle: "Buy",
    sellToggle: "Sell",
    placeOrder: "Place Order",
    orderLimitNote: (n) => `Up to ${n} open orders per token.`,
    lastTrade: (price, quantity) => `Last trade: <strong>${price} coin</strong> × ${quantity}`,
    noTradesYet: "No trades yet for this token.",
    myOpenOrdersSectionLabel: "My open orders",
    noOpenOrdersOfMine: "You have no open orders.",
    cancelOrder: "Cancel",
    bookLevelPrice: (price) => `${price} coin`,
    bookLevelQuantity: (quantity) => `× ${quantity}`,
    bookOrderMine: "you",
    // Taking a listed order directly (index.html openTakeForm; POST /market/orders/:id/take).
    takeBuy: "Buy",
    takeSell: "Sell",
    takeQuantityLabel: "How many?",
    takeConfirmBuy: (n, total) => `Buy ${n} for ${total} coin`,
    takeConfirmSell: (n, total) => `Sell ${n} for ${total} coin`,
    takeCancel: "Cancel",
    takeCantAfford: "You don't have enough coin for even one.",
    takeNoTokens: (token) => `You have no ${token} tokens to sell.`,
    myOrderLine: (tokenType, remaining, quantity, price) => `${tokenType}: ${remaining}/${quantity} @ ${price} coin`,
  },

  // The daily Arena (index.html's arenaPanel; server: arena.js). Describes what happens, nothing more.
  arena: {
    sectionLabel: "Arena",
    loading: "Loading the Arena…",
    loadFailed: "Couldn't load the Arena.",
    locked: (tier) => `The Arena opens at Tier ${tier}.`,
    intro: (utcHour) => `Pick one of your saved teams. At ${String(utcHour).padStart(2, "0")}:00 UTC every day it's locked in and fights about 20 other teams of similar rating. Fights run under Fair Fight rules, and the results appear here.`,
    nextSnapshot: (inText) => `Next team lock-in: ${inText}`,
    inHoursMinutes: (h, m) => (h > 0 ? `${h}h ${m}m` : `${m}m`),
    ratingLine: (rating, rank) => (rank ? `Rating ${Math.round(rating)} — rank #${rank}` : `Rating ${Math.round(rating)}`),
    noRatingYet: "No rating yet — it starts at 1000 after your first day.",
    teamLabel: "Arena team",
    noTeam: "No team entered.",
    teamOption: (name, size) => `${name} (${size} fighter${size === 1 ? "" : "s"})`,
    enterButton: "Validate and enter",
    changeButton: "Validate and switch",
    withdrawButton: "Leave the Arena",
    validateButton: "Validate team",
    validatedButton: "Team validated ✓",
    failedButton: "Validation failed ✗",
    validationRequiredTitle: "Validation required",
    validationRequiredBody: "A team has to pass validation before it can enter the Arena. Validate your team to find out if it will be let in.",
    validationPassTitle: "Team validated",
    validationPassBody: "This team passed validation and will be entered at the next lock-in. Validate again after changing it.",
    validationFailTitle: "Team not validated",
    validationFailBody: "It will not be entered into the Arena until it passes validation.",
    buttonsHint: "Validate team runs the entry check on your team as it is now; the same check is made again at lock-in. Leave the Arena stops your team being entered; your rating is kept.",
    checkLastDay: (day) => `Last team check, for ${day}:`,
    checkFailed: (problem) => ({
      empty: "This team has no fighters in it.",
      too_big: "This team has too many fighters.",
      bad_fighter: "This team has a fighter that can't be fielded.",
      duplicate_fighter: "This team has the same fighter twice.",
      crashes: "This team couldn't be run through the check.",
      cant_kill: "This team didn't deal enough damage to a team that only switches back and forth.",
    }[problem] || "This team didn't pass the check."),
    skippedTitle: "Not entered at the last lock-in",
    skipped: (problem, day) => ({
      idle: `You weren't entered on ${day}: you'd been away longer than the offline timer. Your team is entered at the next lock-in if you've been active since.`,
      tier: `You weren't entered on ${day}: the Arena opens at Tier 5.`,
      guest: `You weren't entered on ${day}: guest accounts can't enter the Arena.`,
    }[problem] || ""),
    checkFailedAtLockIn: "Not entered today: ",
    fightsHeading: "Your Arena fights",
    fightsEmpty: "No Arena fights yet.",
    fightsKept: (days) => `Replays are kept for ${days} days.`,
    dayRecord: (wins, losses, draws) => `${wins}W · ${losses}L${draws ? ` · ${draws}D` : ""}`,
    fightLine: (opponent, rating) => (rating === null || rating === undefined ? `vs ${opponent}` : `vs ${opponent} (${rating})`),
    resultsToast: (day, wins, losses, draws, change) => `Arena results for ${day}: ${wins}W ${losses}L${draws ? ` ${draws}D` : ""}, ${change >= 0 ? "+" : ""}${change.toFixed(1)} rating.`,
    resultsToastView: "View results",
    resultsBadgeTitle: "New Arena results",
    win: "Won",
    loss: "Lost",
    draw: "Draw",
    changeText: (c) => (c === null ? "pending" : `${c >= 0 ? "+" : ""}${c.toFixed(1)}`),
    errorEnter: "Couldn't enter that team.",
  },

  leaderboard: {
    sectionLabel: "Leaderboard",
    categoryProgress: "Progress",
    categoryArena: "Arena",
    arenaEmpty: "Nobody has an Arena rating yet.",
    arenaRatingLine: (rating) => `${Math.round(rating)}`,
    arenaYouLine: (rank, username) => `#${rank} ${username} (you)`,
    loading: "Loading leaderboard…",
    loadFailed: "Couldn't load the leaderboard.",
    empty: "No players yet.",
    rankLine: (rank, username) => `#${rank} ${username}`,
    progressLine: (tier, level) => (STRINGS.tiers.isEndless(tier) ? STRINGS.tiers.position(tier, level) : `Tier ${tier}, Lv ${level}`),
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
    levelCostHeaders: ["Reaching level", "Cost", "Total from level 1", "Unlocks"],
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
      { title: "Leveling up a fighter", body: "Fighters have a level. When two fighters of different levels meet, the higher one gets +1% Power and +1% Defense per level of difference. Leveling up costs tokens (see Leveling costs). Your campaign progress sets how high you can go." },
      // Exact numbers for the leveling cost curve (index.js's POST /characters/:id/levelup: going from
      // level L to L+1 costs L tokens). The table is computed live in index.html's GUIDE_GRAPHICS.levelCosts.
      { title: "Leveling costs", graphic: "levelCosts", body: [
        "Raising a fighter from level L to level L+1 costs L tokens of that fighter's own class. A Wark pays ~L/3 of every token type instead.",
        "Getting a fighter from level 1 to level N costs this many tokens in total:",
        // A { math } entry renders as a typeset fraction (index.html's guideMathBlock), not a paragraph.
        { math: { lhs: "Total", num: "N (N − 1)", den: "2" } },
        "You can't level a fighter past your account's cap: one more than the number of campaign levels you've beaten.",
      ] },
      { title: "Speed, turn order and priority", formulaReveal: "speed", formulaRevealLabel: "Speed = Status Effects + Boots + Move", body: [
        "Whoever ends up faster acts first. Speed ties result in a 50/50 coinflip for who goes first, re-rolled fresh every time it happens.",
        "The moves Protect and Invincible have priority — they act before anything else, regardless of Speed.",
      ] },
      { title: "Building a fighter", body: "Every fighter has four move slots and a Special. Slot 1 is your affinity's basic attack. Slot 2 is your affinity's signature move, active from level 11. Slot 3 is a pick from your class's ability pool or one of its other basics, active from level 21. Slot 4 is Protect, Cleanse, Haste, Slow, Purge or Toxin, active from level 31. The Special is Insanity, Invincible, Revival Chant, Mystic or Fierce, usable once per battle, active from level 41. The AI uses Slot 3, Slot 4 and Specials from account Tiers 3, 4 and 5. Change a fighter's loadout any time in the team editor." },
      { title: "Move Compendium", graphic: "moveCompendium", body: "Every move in the game, with the battle engine's numbers. Power, Mana and Speed are base values, before boots, levels, affinity matchups and status effects." },
      { title: "Status effects", body: [
        "Status effects are either volatile or non-volatile.",
        "Volatile, cleared when the fighter switches out or faints: Chilled, Slowed, Hamstrung, Grappled, and the buffs Haste, Berserk, Fierce, Insanity, Toughen and Invincible. A Grapple ends for both fighters.",
        "Non-volatile, kept through switching until Cleansed: Frozen, Stunned, Toxin.",
      ] },
      { title: "Tiers and the campaign", body: "Your tier sets your team size: 1v1 at Tier 1, up to 5v5 from Tier 5. Each tier has 10 levels, with a boss at level 10. Every level's opponent is fixed and the same for every player. Tier 1's first nine levels are built around your starting fighter. From Tier 2, levels are generated, with each of the nine affinities leading one of the tier's nine levels. After the Tier 10 boss the tiers end and the Ascension begins: one endless run of 5v5 fights (Ascension 1, 2, 3 and on) with no bosses, each enemy one level higher than the last, while fighters stay capped at level 100." },
      { title: "Farming the ladders", body: "Each farming ladder fights one class. The Magic ladder drops Melee tokens, the Melee ladder drops Ranged, and the Ranged ladder drops Magic. Past Tier 1, you can pick any tier you've cleared." },
      { title: "Coin ladders", body: "From Tier 2, three coin ladders turn tokens into coin. Each fights a role team whose members change every run. Fortress takes Melee tokens, Juggernaut takes Ranged, and Tempest takes Magic. A run costs as many tokens as one token-ladder win pays, spent when the run starts. Coin is paid only on a win. Each run takes a tick. Coin ladders use the same tier as your token ladders, with Tier 2 as their lowest." },
      { title: "The token market", body: "Trade tokens with other players. Place a buy order at the most you'll pay, or a sell order at the least you'll accept. Orders match automatically against the best offer. Anything unfilled stays in the book until it fills or you cancel it, which returns what's left." },
      { title: "Replays", body: "Every battle is saved. Open one from Recent Battles or your match history to watch it turn by turn." },
      { title: "The Arena", body: "From Tier 5, you can enter one of your saved teams in the Arena. Every day at 04:00 UTC the entered teams are locked in, and each one fights about 20 other teams of similar rating. Fights run under Fair Fight rules, so levels have no effect, and they play out over the following minutes. A team has to pass validation to be entered, and a team that can't be entered, or whose owner has been away longer than the offline timer, is skipped for that day. Everyone starts at a rating of 1000, which changes once a day with the results. The Arena tab of the leaderboard shows the top 100 and your own rank. You get a notification when a day's results are ready, and your fights and their replays stay available for 3 days." },
      { title: "Tactics: automating a fighter", body: "From level 11, a fighter can follow Tactics: a list of rules, each pairing a condition (like \"self HP below 30%\") with an action (like \"use Slot 2\"). Rules are checked in order every turn. If none match, the fighter uses Slot 1. Every account starts with one free rule slot and no conditions or actions; buy those on the Tactics screen. Conditions cost 100-250 coin, actions 150-300, and four more rule slots cost 200, 400, 700 and 1100. A custom fallback action, replacing Slot 1, costs 300." },
      { title: "Team slots and recruiting", body: "Your tier sets your team size, up to 5 fighters. Your first fighter is free. After you beat the Tier 1 boss, you can recruit more for 1000 coin each from the roster panel. New recruits start at level 1." },
    ],
  },

  // The blocking dialog shown after an admin forces a rename (index.html showForcedRenameDialog).
  forcedRename: {
    title: "Choose a new username",
    body: (placeholder) => `Your username has been reset by an admin (for now you're ${placeholder}). Pick a new one to keep playing. Your fighters and progress are untouched.`,
    saveButton: "Save Username",
  },

  // Guest accounts (index.js POST /guest and /account/claim).
  guest: {
    banner: "You're playing as a guest. Your progress lives in this browser until you save your account.",
    bannerButton: "Save account",
    saveSectionLabel: "Save your account",
    saveIntro: "Pick a username and password to keep this account for good. Your fighters and progress stay. Saving also unlocks the market, chat and duels.",
    saveButton: "Save Account",
    chatLocked: "Save your account to chat",
    marketLocked: "Save your account (Settings) to place orders.",
    duelLocked: "Save your account (Settings) to duel",
    logoutWarning: "You're playing as a guest. Logging out loses this account for good unless you save it first. Log out anyway?",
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
    // (a local development aid; it's never offered to players).

    // Idle repeat: the fallback picker used to live inside the Repeat Queue panel on Home --
    // moved here since it's account-level insurance, not something you touch every time you look
    // at your queue (see STRINGS.repeatQueue.fallback* for its own label/hint text, unchanged).
    idleRepeatSectionLabel: "Idle repeat",
    // Keep the hours in sync with game/ladderStreaks.js's MAX_CATCHUP_MS (see
    // STRINGS.ladderStreak.repeatStoppedOfflineLimit, the notice shown when this actually triggers).
    offlineTimerStat: "Offline Timer: 26 hours",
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
          ? `⚔ ${e.players[0]} and ${e.players[1]} fought to a draw in a ${STRINGS.tiers.name(e.tier)} ${e.teamSize}v${e.teamSize} duel.`
          : e.forfeit
            ? `⚔ ${e.loser} forfeited their ${STRINGS.tiers.name(e.tier)} ${e.teamSize}v${e.teamSize} duel to ${e.winner}.`
            : `⚔ ${e.winner} defeated ${e.loser} in a ${STRINGS.tiers.name(e.tier)} ${e.teamSize}v${e.teamSize} duel!`,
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
    // fairFight is optional on every call site below -- omitted (or false), the banner/heading
    // reads exactly as it always has.
    formatBanner: (tier, teamSize, fairFight) => `${STRINGS.tiers.name(tier)} ${teamSize}v${teamSize}${fairFight ? " · Fair fight" : ""}`,
    challengingHint: (name) => `Pick your team to challenge ${name}.`,
    respondingHint: (name) => `Pick your team to fight ${name}.`,
    fairFightLabel: "Fair fight",
    fairFightHint: "Both sides ignore their level advantage for this duel -- boots, kit slots, and Tactics still apply exactly as normal, just not the level-gap damage bonus.",
    fairFightAcceptNote: "The challenger set this as a Fair fight -- levels won't give either side a damage edge.",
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
    // The alert card a new incoming challenge pops (index.html showDuelToast), and the background tab's title.
    toastText: (name, tier, teamSize, fairFight) => `⚔ ${name} challenged you to a ${STRINGS.tiers.name(tier)} ${teamSize}v${teamSize}${fairFight ? " Fair fight" : ""} duel`,
    toastExpires: (countdown) => `Expires in ${countdown}`,
    toastView: "View",
    tabTitleAlert: (title) => `⚔ Duel challenge! | ${title}`,
    baseTabTitle: "Tenfold",
    outgoingTo: (name) => `Waiting on ${name}:`,
    returnToDuelButton: "Return to your duel",
    battleSectionLabel: "Duel",
    battleHeading: (name, tier, teamSize, turnNum, fairFight) => `vs ${name} · ${STRINGS.tiers.name(tier)} ${teamSize}v${teamSize}${fairFight ? " · Fair fight" : ""} · Turn ${turnNum}`,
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
    fairFightChip: "Fair Fight",
    fairFightNote: "Fair Fight: levels have no effect on this fight, so they aren't shown.",
    // Status chip hover text (replayFormat.js's statusChipHtml) -- the dashed/solid outline is the
    // at-a-glance persists-through-switching cue (STATUS_META `lasts`); the tooltip text itself says
    // what the status actually DOES, one entry per label, ending with how it goes away. Numbers here
    // must match the real ability definitions (game/harness.js) -- this is the one other place they're
    // stated in player-facing text.
    statusEffectTitle: {
      Frozen: "Frozen — -3 Speed. Persists through switching; only Cleanse removes it.",
      Stunned: "Stunned — -3 Speed. Persists through switching; only Cleanse removes it.",
      Toxin: "Toxin — 100 true damage (ignores Defense) at the end of every turn. Persists through switching; only Cleanse removes it.",
      Chilled: "Chilled — no effect by itself; the next Frostbind against this fighter applies Frozen instead of Chill again. Clears if this fighter switches out.",
      Slowed: "Slowed — -3 Speed. Clears if this fighter switches out.",
      Hamstrung: "Hamstrung — -25% Power. Clears if this fighter switches out.",
      Grappled: "Grappled — -50% Power to both fighters in this matchup. Clears for both if either one switches out.",
      Burning: "Burning — damage at the end of every turn for 3 turns, from Ignite or a Mystic-armed hit. Clears early if this fighter switches out.",
      Haste: "Haste — +3 Speed. Clears if this fighter switches out.",
      Berserk: "Berserk — +50% Power, stacks with Fierce and Insanity. Clears if this fighter switches out.",
      Fierce: "Fierce — +100% Power, stacks with Berserk and Insanity. Clears if this fighter switches out.",
      Insanity: "Insanity — +50% Power, +3 Speed. Clears if this fighter switches out.",
      Toughen: "Toughen — +50% Defense. Clears if this fighter switches out.",
      Invincible: "Invincible — blocked the attack against this fighter the turn it was used, plus +50% Defense afterward. Clears if this fighter switches out.",
      Braced: "Braced — this fighter's next move deals +100% Power (Brace itself dealt no damage). Used up by that next move, or clears early if this fighter switches out.",
      Mystic: "Mystic — this fighter's next move is free; if it deals damage, heals 50% of it and delivers 1.5x damage as a burn instead of immediately. Used up by that next move, or clears early if this fighter switches out.",
      Vampirism: "Vampirism — this fighter's next attack heals it for 100% of the damage dealt. Used up by that next attack, or clears early if this fighter switches out.",
    },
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
    // Shown once to accounts that existed before the Arena (the policy's "Changes to this policy" promise).
    privacyUpdateArenaTitle: "We've updated our Privacy Policy",
    privacyUpdateArenaBody: [
      "The daily Arena is new, so the policy now covers the team you enter, your Arena rating and your fight results and replays. It also covers a daily count of the actions an account takes, which is used only to spot automated play.",
      "Nothing is shared with anyone. The full policy is in Settings.",
    ],
    // Shown instead of any individual unlock's own title when more than one condition is crossed
    // in the same check (see composeTutorials in index.html) -- each one's own title still appears
    // as an in-body sub-heading, this is just the overall popup's heading in that case.
    multipleUnlockedTitle: "A few things just unlocked",
    // First time a player loses 3 campaign fights in a row at one level (index.html's TUTORIAL_SCHEDULE,
    // key "stuckOnLevel").
    stuckOnLevelTitle: "Stuck on a level?",
    stuckOnLevelBody: [
      "Fighters level up with tokens of their own class, from the team panel. Each level a fighter has over its opponent gives +1% Power and +1% Defense.",
      "Ladders pay tokens. Each ladder card shows which token it drops, and you can fight any tier you've cleared.",
    ],
    firstCampaignTitle: "Welcome to Tenfold",
    firstCampaignBody: [
      "You have just picked your first fighter, and the Campaign lies ahead. The Campaign serves as your main form of progression, used to unlock more content and features. It is structured in sets of 10 levels, moving you up a tier after you beat the 10th. Each 10th fight is intentionally designed to challenge you, while fights 1-9 will often be procedural generated.",
      "These first 10 levels serve as a tutorial where you will fight each of the 10 possible affinities. Pay close attention to affinity matchups, and you will succeed.",
    ],
    teammateGrantedTitle: "New teammate",
    teammateGrantedBody: [
      "A free teammate joined your bench. Your starter is still your active fighter; activate the new one from your roster to use them.",
      "Some Tier 1 fights can only be won by one of the two.",
    ],
    bossUnlockedTitle: "Boss unlocked",
    bossUnlockedBody: [
      "Level 10 is a boss built to counter your starting fighter. You can field any fighter you've unlocked. Beat it to reach Tier 2.",
    ],
    tierTwoUnlockedTitle: "Tier 2: recruiting",
    tierTwoUnlockedBody: [
      "You can recruit more fighters for 1000 coin each from the roster panel. New recruits start at level 1.",
    ],
    coinLaddersUnlockedTitle: "Coin ladders",
    coinLaddersUnlockedBody: [
      "Three coin ladders are open: Fortress, Juggernaut and Tempest. They take Melee, Ranged and Magic tokens respectively, and pay coin on a win.",
      "A run costs as many tokens as one token-ladder win pays, spent when the run starts.",
    ],
    tacticsUnlockedTitle: "Level 11: Signature, Boots, Tactics",
    tacticsUnlockedBody: [
      "At level 11, a fighter's Signature move (Slot 2) and Boots become active, and it can follow Tactics: rules that choose its moves for it.",
      "You get one rule slot free. Conditions, actions and more slots are sold on the Tactics screen.",
    ],
    kitSlot3UnlockedTitle: "Slot 3 is open",
    kitSlot3UnlockedBody: "The third ability slot is unlocked now. Get a Fighter to level 21 to unlock it yourself. This slot can either be selected from a class-specific pool of moves, or it can be one of the other affinity-basics from the same class.",
    kitSlot4UnlockedTitle: "Slot 4 is open",
    kitSlot4UnlockedBody: "The fourth ability slot is unlocked now. Get a Fighter to level 31 to unlock it yourself. This slot is selected from a generic pool of abilities that any Fighter can access.",
    kitSpecialUnlockedTitle: "Special is open",
    kitSpecialUnlockedBody: "The special ability slot is unlocked now. Get a Fighter to level 41 to unlock it yourself. This slot can only be used by each fighter once per battle. It is selected from a generic pool that any Fighter can access.",
    bankPushUnlockedTitle: "Bank or push",
    bankPushUnlockedBody: [
      "Past level 51 on any fighter, winning a ladder run lets you bank your rewards or push one more leg, risking all of them.",
      "Ladder Policy in the shop can make the choice for you: push to a fixed depth for 200 coin, or push until you lose for 500.",
    ],
  },
};
