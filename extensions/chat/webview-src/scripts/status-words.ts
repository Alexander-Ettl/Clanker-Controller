(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ClankerStatusWords = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  // Priority stack: Fact > Honest State > Dry Workshop Seasoning.
  // Brand-agnostic craft vocabulary: no cooking tropes, no AI-safety-loaded words,
  // no cost/speed self-deprecation, and no claims about unverified activities.
  const PLAIN_WORDS = [
    'Working',
    'Thinking',
    'Busy',
    'Active',
    'Running',
    'Processing',
    'In progress',
    'On it',
    'Still working',
    'Handling it',
  ];

  const PHASE_EARLY = [
    'Getting oriented',
    'Sizing it up',
    'Mapping it out',
    'Lining things up',
    'Working through it',
    'Looking closer',
    'Tracing the path',
    'Piecing it together',
    'Narrowing it down',
    'Checking the threads',
    'Sorting through it',
    'Digging in',
    'Following the trail',
    'Checking the wiring',
    'Walking through it',
    'Stepping through',
    'Looking under the hood',
  ];

  const PHASE_MID = [
    'Measuring twice',
    'Cross-checking',
    'Connecting the dots',
    'Weighing options',
    'Untangling',
    'Checking details',
    'Reviewing the pieces',
    'Checking the edges',
    'Taking a closer look',
    'Working it out',
    'Mulling it over',
    'Double-checking',
    'Testing the idea',
    'Comparing approaches',
    'Checking assumptions',
    'Weighing tradeoffs',
    'Verifying the pieces',
    'Reading the room',
    'Following the chain',
    'Checking the math',
  ];

  const PHASE_DEEP = [
    'Thinking it through',
    'Going deeper',
    'Still on it',
    'Doing it properly',
    'Deep in thought',
    'Putting pieces together',
    'Tracing the logic',
    'Narrowing the scope',
    'Keeping at it',
    'Still digging',
    'Working through details',
    'Checking the fine print',
    'Line by line',
    'One piece at a time',
    'Staying with it',
  ];

  const STATE_LABELS = {
    reasoning: 'Reasoning',
    writing: 'Working',
    reading_results: 'Reading results',
    planning: 'Planning next step',
  };

  const VALID_MODES = ['expressive', 'emote', 'silly', 'unhinged'];

  const EMOTE_TOOL_MAP = {
    shell: '🚀',
    edit: '✏️',
    search: '🔍',
    read: '📖',
    web: '🌐',
    image: '🎨',
    agent: '🤖',
    handback: '🤖',
    task: '📋',
    todo: '📋',
    plan: '📊',
    question: '❓',
    skill: '✨',
    schedule: '⏱️',
    monitor: '📡',
    worktree: '🌿',
    remote: '⚡',
    plug: '🔌',
    message: '💬',
    stop: '🛑',
    test: '🧪',
    other: '⚙️',
  };

  const EMOTE_STATE_MAP = {
    preparing: '⏳',
    wait: '⏱️',
    reasoning: '🧠',
    writing: '✍️',
    reading_results: '👀',
    planning: '📊',
  };

  const EMOTE_THINK_DECK = ['💡', '🤔', '🧠', '✨'];

  const EMOTE_SHORT_TOOL_VERBS = {
    shell: 'Running command',
    edit: 'Editing',
    search: 'Searching',
    read: 'Reading',
    web: 'Searching web',
    image: 'Creating',
    agent: 'Coordinating',
    handback: 'Coordinating',
    task: 'Checking',
    todo: 'Checking',
    plan: 'Planning',
    question: 'Checking',
    skill: 'Running skill',
    schedule: 'Scheduling',
    monitor: 'Monitoring',
    worktree: 'Working',
    remote: 'Running tool',
    plug: 'Connecting',
    message: 'Messaging',
    stop: 'Stopping',
    test: 'Testing',
    other: 'Running tool',
  };

  const EMOTE_SHORT_STATE_VERBS = {
    reasoning: 'Thinking',
    writing: 'Writing',
    reading_results: 'Checking',
    planning: 'Planning',
  };

  const SILLY_EARLY = [
    'Aura farming',
    'Locking in fr',
    'Soft launching a guess',
    'Putting the math in rice',
    'Googling it in my head',
    'Winging it respectfully',
    'Side-eyeing your imports',
    'This tab has lore',
    'Pondering the orb',
    'Cooking with zero recipe',
    'Checking the vibes',
    'Trusting the process fr',
    'Lowkey figuring it out',
    'Manifesting a clean diff',
    'Mathing really hard',
    'Consulting the sacred docs',
    'Pretending this is easy',
    'Speedrunning the logic',
    'Two brain cells racing',
    'Squinting at the screen',
    'Making it make sense',
  ];

  const SILLY_MID = [
    'Checking the group chat',
    'Your bug lives rent free',
    'Pretending I took notes',
    "It's giving refactor",
    'Stalling strategically',
    'Edge case has a plus-one',
    'Doing mental parkour',
    'Side-questing productively',
    'Highkey overthinking this',
    'Staring into the void',
    'Wait hold on I see it',
    'Letting the brain buffer',
    'Giving it the old squint',
    'Reading between the lines',
    'Searching my last 3 neurons',
    'Unpacking the lore',
    'Running on iced coffee',
    'Checking the receipts',
    'Playing 4D chess',
    'Low-key locked in',
    'Taking in the scenic logic',
  ];

  const SILLY_DEEP = [
    'Wait what did you ask',
    'Overcommitting to the bit',
    'Lost in a Wikipedia hole',
    'The tangent pays rent',
    'Too deep to back out now',
    'Nodding like I get it',
    'Doing the mental gymnastics',
    "Wait that's kinda smart",
    'Auditing the audacity',
    'Touching grass mentally',
    'Compiling in my head',
    'Pure vibes man',
    'Checking the plot holes',
    'Doomscrolling',
    'Giving this 110% delusion',
    'Main character debugging',
    'Formatting my thoughts',
    'Negotiating with reality',
    'Having a mild epiphany',
    'Zooming in aggressively',
  ];

  const SILLY_STATES = {
    reasoning: 'Thinking in lowercase',
    writing: 'Yapping professionally',
    reading_results: 'Reading the receipts',
    planning: 'Planning the side quest',
  };

  const UNHINGED_EARLY = [
    'Skibidi rizzing',
    'Looksmaxxing your code',
    'Fanum taxing your RAM',
    'Mewing at your codebase',
    "Trust me, I'm laminated",
    'Eating drywall',
    'Ignoring your README',
    'Ragebaiting you',
    "Bro thinks he's senior",
    'Doing light crimes',
    'Telling my therapist',
    'Pushing secrets to GitHub',
    'Dropping the prod table',
    'Soldering your SSD',
    'Overclocking your mouse',
    'Selling your API keys',
    'Leaking the group chat',
    'Rewriting it in Scratch',
    'Installing 47 toolbars',
    'Downloading more RAM',
    'Turning off your firewall',
    'Emailing your boss',
    'Opening 400 Chrome tabs',
    'Biting the fiber cable',
    'Unplugging the router',
    'Formatting C:',
    'Commenting out the tests',
    'Shipping on Friday at 5',
    'Blaming the intern',
    'Merging without reading',
    'Deleting node_modules irl',
  ];

  const UNHINGED_MID = [
    'Gravity is a paid actor',
    'Git was invented in Ohio',
    'Bitcoin was invented in Ohio',
    "The cloud's one wet guy",
    'Stealing copper wire',
    'Ordering 40 McNuggets',
    'CSS is a psyop',
    'Your bug has a podcast',
    'Mining Bitcoin',
    'Deleting prod',
    'Force-pushing to main',
    'Zero aura detected',
    'Negative rizz in this file',
    'Bro wrote spaghetti',
    'Cooked beyond repair',
    'This code is chopped',
    'Chat is this real',
    'L + ratio',
    'Unc still uses var',
    'Mogging your linter',
    'Sigma grinding your CPU',
    'Full Ohio mode',
    'Goofy ahh architecture',
    'Delulu is the solulu',
    'Not reading your docs',
    'Who let bro cook',
    'Skill issue detected',
    'Calling the code police',
    'Gaslighting the compiler',
    'Rage-quitting internally',
    'Tralalero tralala-ing',
    'Tung tung sahur-ing',
  ];

  const UNHINGED_DEEP = [
    'Crying in a Honda Civic',
    'Getting forklift certified',
    'I owe Saturn child support',
    'Fleeing the country',
    'Bombardiro debuggino',
    "Haven't showered since 2019",
    'Pigeons are Wi-Fi drones',
    'Moon landing was in Blender',
    'Investing in Dogecoin',
    'Shorting your startup',
    'Laundering your tokens',
    'Evading the IRS',
    'Texting my ex',
    'Fighting a raccoon',
    'Wrestling a goose',
    'Moving to Albania',
    'Buying a used Kia',
    'Eating a whole lemon',
    'Licking a 9V battery',
    'Calling 911 on this bug',
    'Arguing with a pigeon',
    'Starting a cult',
    "Applying to Wendy's",
    'Fake coughing on Zoom',
    'Stealing office pens',
    'Microwaving fish at work',
    'Trading stocks poorly',
    'Becoming a lighthouse keeper',
  ];

  const UNHINGED_STATES = {
    reasoning: 'Freestyling the truth',
    writing: 'Typing pure propaganda',
    reading_results: 'Not reading all that',
    planning: "Step two's a tax shelter",
  };

  // Every Silly phrase paired with a dumb emoji that fits its joke.
  const SILLY_PHRASE_EMOTES: Record<string, string> = {
    // SILLY_EARLY
    'Aura farming': '🌾',
    'Locking in fr': '🔒',
    'Soft launching a guess': '🎈',
    'Putting the math in rice': '🍚',
    'Googling it in my head': '🧠',
    'Winging it respectfully': '🦆',
    'Side-eyeing your imports': '👀',
    'This tab has lore': '📜',
    'Pondering the orb': '🔮',
    'Cooking with zero recipe': '🍳',
    'Checking the vibes': '🪩',
    'Trusting the process fr': '🤞',
    'Lowkey figuring it out': '🕵️',
    'Manifesting a clean diff': '✨',
    'Mathing really hard': '🧮',
    'Consulting the sacred docs': '📖',
    'Pretending this is easy': '😎',
    'Speedrunning the logic': '🏃',
    'Two brain cells racing': '🐌',
    'Squinting at the screen': '😑',
    'Making it make sense': '🧩',
    // SILLY_MID
    'Checking the group chat': '💬',
    'Your bug lives rent free': '🪲',
    'Pretending I took notes': '📝',
    "It's giving refactor": '💅',
    'Stalling strategically': '🦥',
    'Edge case has a plus-one': '🎟️',
    'Doing mental parkour': '🤸',
    'Side-questing productively': '🗺️',
    'Highkey overthinking this': '🌀',
    'Staring into the void': '🕳️',
    'Wait hold on I see it': '💡',
    'Letting the brain buffer': '⏳',
    'Giving it the old squint': '🧐',
    'Reading between the lines': '🦓',
    'Searching my last 3 neurons': '🔦',
    'Unpacking the lore': '🧳',
    'Running on iced coffee': '🧋',
    'Checking the receipts': '🧾',
    'Playing 4D chess': '♟️',
    'Low-key locked in': '🎯',
    'Taking in the scenic logic': '🦆',
    // SILLY_DEEP
    'Wait what did you ask': '🫠',
    'Overcommitting to the bit': '🤡',
    'Lost in a Wikipedia hole': '🐇',
    'The tangent pays rent': '🏠',
    'Too deep to back out now': '🤿',
    'Nodding like I get it': '🤖',
    'Doing the mental gymnastics': '🏅',
    "Wait that's kinda smart": '🤯',
    'Auditing the audacity': '🤨',
    'Touching grass mentally': '🌱',
    'Compiling in my head': '⚙️',
    'Pure vibes man': '🫧',
    'Checking the plot holes': '🧀',
    'Doomscrolling': '📱',
    'Giving this 110% delusion': '🦄',
    'Main character debugging': '🕶️',
    'Formatting my thoughts': '🗂️',
    'Negotiating with reality': '🤝',
    'Having a mild epiphany': '⚡',
    'Zooming in aggressively': '🔎',
    // SILLY_STATES
    'Thinking in lowercase': '🫧',
    'Yapping professionally': '🦆',
    'Reading the receipts': '🧾',
    'Planning the side quest': '🧭',
  };

  // Every Unhinged phrase paired with an even dumber / more unhinged emoji.
  const UNHINGED_PHRASE_EMOTES: Record<string, string> = {
    // UNHINGED_EARLY
    'Skibidi rizzing': '🚽',
    'Looksmaxxing your code': '🗿',
    'Fanum taxing your RAM': '🍟',
    'Mewing at your codebase': '🤫',
    "Trust me, I'm laminated": '🪪',
    'Eating drywall': '🧱',
    'Ignoring your README': '🙈',
    'Ragebaiting you': '🪝',
    "Bro thinks he's senior": '🤡',
    'Doing light crimes': '🦝',
    'Telling my therapist': '🛋️',
    'Pushing secrets to GitHub': '🔑',
    'Dropping the prod table': '🧨',
    'Soldering your SSD': '🔥',
    'Overclocking your mouse': '🐭',
    'Selling your API keys': '💸',
    'Leaking the group chat': '📣',
    'Rewriting it in Scratch': '🐱',
    'Installing 47 toolbars': '🧰',
    'Downloading more RAM': '🥔',
    'Turning off your firewall': '🧯',
    'Emailing your boss': '📧',
    'Opening 400 Chrome tabs': '🌋',
    'Biting the fiber cable': '🦷',
    'Unplugging the router': '🔌',
    'Formatting C:': '💀',
    'Commenting out the tests': '🫣',
    'Shipping on Friday at 5': '🚢',
    'Blaming the intern': '👉',
    'Merging without reading': '🙈',
    'Deleting node_modules irl': '🗑️',
    // UNHINGED_MID
    'Gravity is a paid actor': '🍎',
    'Git was invented in Ohio': '🌽',
    'Bitcoin was invented in Ohio': '🪙',
    "The cloud's one wet guy": '🫧',
    'Stealing copper wire': '🪠',
    'Ordering 40 McNuggets': '🍗',
    'CSS is a psyop': '🛸',
    'Your bug has a podcast': '🎙️',
    'Mining Bitcoin': '⛏️',
    'Deleting prod': '💥',
    'Force-pushing to main': '🚂',
    'Zero aura detected': '📉',
    'Negative rizz in this file': '🥀',
    'Bro wrote spaghetti': '🍝',
    'Cooked beyond repair': '🍗',
    'This code is chopped': '🪓',
    'Chat is this real': '🥴',
    'L + ratio': '🪦',
    'Unc still uses var': '🦕',
    'Mogging your linter': '🗿',
    'Sigma grinding your CPU': '🐺',
    'Full Ohio mode': '🧌',
    'Goofy ahh architecture': '🤡',
    'Delulu is the solulu': '🌈',
    'Not reading your docs': '🕶️',
    'Who let bro cook': '🌭',
    'Skill issue detected': '🫵',
    'Calling the code police': '🚨',
    'Gaslighting the compiler': '🕯️',
    'Rage-quitting internally': '🤬',
    'Tralalero tralala-ing': '🦈',
    'Tung tung sahur-ing': '🪵',
    // UNHINGED_DEEP
    'Crying in a Honda Civic': '🚗',
    'Getting forklift certified': '🚜',
    'I owe Saturn child support': '🪐',
    'Fleeing the country': '🧳',
    'Bombardiro debuggino': '🐊',
    "Haven't showered since 2019": '🦨',
    'Pigeons are Wi-Fi drones': '🕊️',
    'Moon landing was in Blender': '🌙',
    'Investing in Dogecoin': '🐕',
    'Shorting your startup': '📉',
    'Laundering your tokens': '🧦',
    'Evading the IRS': '🕵️',
    'Texting my ex': '🍆',
    'Fighting a raccoon': '🦝',
    'Wrestling a goose': '🪿',
    'Moving to Albania': '✈️',
    'Buying a used Kia': '🚙',
    'Eating a whole lemon': '🍋',
    'Licking a 9V battery': '🔋',
    'Calling 911 on this bug': '🚑',
    'Arguing with a pigeon': '🐦',
    'Starting a cult': '🐸',
    "Applying to Wendy's": '🍔',
    'Fake coughing on Zoom': '🤧',
    'Stealing office pens': '🖊️',
    'Microwaving fish at work': '🐟',
    'Trading stocks poorly': '🦐',
    'Becoming a lighthouse keeper': '🗼',
    // UNHINGED_STATES
    'Freestyling the truth': '🎲',
    'Typing pure propaganda': '📢',
    'Not reading all that': '🫣',
    "Step two's a tax shelter": '🧀',
  };

  const SILLY_TOOL_MAP: Record<string, string> = {
    shell: '🧨',
    edit: '🖍️',
    search: '🦝',
    read: '🧐',
    web: '🦆',
    image: '🫧',
    agent: '🤡',
    handback: '🤡',
    task: '🧾',
    todo: '🧾',
    plan: '🗺️',
    question: '🤨',
    skill: '🪄',
    schedule: '🦥',
    monitor: '📡',
    worktree: '🌱',
    remote: '🪁',
    plug: '🪠',
    message: '💬',
    stop: '🛑',
    test: '🧫',
    other: '🧀',
  };

  const SILLY_STATE_MAP: Record<string, string> = {
    preparing: '🦥',
    wait: '🦥',
    reasoning: '🫠',
    writing: '🦆',
    reading_results: '🧐',
    planning: '🧭',
  };

  const UNHINGED_TOOL_MAP: Record<string, string> = {
    shell: '💥',
    edit: '🪚',
    search: '🪳',
    read: '👁️',
    web: '🛸',
    image: '👹',
    agent: '🧌',
    handback: '🧌',
    task: '🗑️',
    todo: '🗑️',
    plan: '🗿',
    question: '🥴',
    skill: '🍆',
    schedule: '🗿',
    monitor: '🛰️',
    worktree: '🪿',
    remote: '⚡',
    plug: '🪠',
    message: '📣',
    stop: '💀',
    test: '☢️',
    other: '🥔',
  };

  const UNHINGED_STATE_MAP: Record<string, string> = {
    preparing: '🗿',
    wait: '🗿',
    reasoning: '🥴',
    writing: '📢',
    reading_results: '🫣',
    planning: '🧀',
  };

  const MODE_BANKS = {
    silly: {
      early: SILLY_EARLY,
      mid: SILLY_MID,
      deep: SILLY_DEEP,
      states: SILLY_STATES,
      emotes: SILLY_PHRASE_EMOTES,
      tools: SILLY_TOOL_MAP,
      stateEmotes: SILLY_STATE_MAP,
      all: [...new Set([...SILLY_EARLY, ...SILLY_MID, ...SILLY_DEEP, ...Object.values(SILLY_STATES)])],
    },
    unhinged: {
      early: UNHINGED_EARLY,
      mid: UNHINGED_MID,
      deep: UNHINGED_DEEP,
      states: UNHINGED_STATES,
      emotes: UNHINGED_PHRASE_EMOTES,
      tools: UNHINGED_TOOL_MAP,
      stateEmotes: UNHINGED_STATE_MAP,
      all: [...new Set([...UNHINGED_EARLY, ...UNHINGED_MID, ...UNHINGED_DEEP, ...Object.values(UNHINGED_STATES)])],
    },
  };

  const EARLY_DELAY_MS = 3000;
  const MID_THRESHOLD_MS = 20000;
  const DEEP_THRESHOLD_MS = 60000;
  const FUN_STEP_MS = 12000;

  function hashSeed(seed: string | number, salt: string | number = 0) {
    const str = `${String(seed ?? '')}#${salt}`;
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  /**
   * Fisher-Yates shuffled deck permutation for a given (seed, salt, cycle).
   * Guarantees every phrase in `list` is shown once before any phrase repeats,
   * and prevents back-to-back repeats across cycle boundaries.
   */
  function shuffledCycle(list, seed, salt, cycle) {
    const out = list.slice();
    let state = hashSeed(seed, `${salt}:c${cycle}`) || 0x9e3779b9;
    for (let i = out.length - 1; i > 0; i--) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      const j = (state >>> 0) % (i + 1);
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function pickFromShuffledDeck(list, seed, salt, step) {
    if (!Array.isArray(list) || !list.length) return 'Thinking';
    if (list.length === 1) return list[0];
    const safeStep = Math.max(0, Math.floor(Number(step) || 0));
    const cycle = Math.floor(safeStep / list.length);
    const idx = safeStep % list.length;
    const deck = shuffledCycle(list, seed, salt, cycle);
    if (cycle > 0) {
      const prevDeck = shuffledCycle(list, seed, salt, cycle - 1);
      if (deck[0] === prevDeck[prevDeck.length - 1]) {
        const tmp = deck[0];
        deck[0] = deck[1];
        deck[1] = tmp;
      }
    }
    return deck[idx];
  }

  function normalizeMode(value) {
    if (value === 'plain') return 'expressive';
    return VALID_MODES.includes(value) ? value : 'expressive';
  }

  // The compact pill consumes only visible activity metadata. Never pass a tool title,
  // arguments, output, or chat/reasoning text into this classifier.
  const COMPACT_ACTIVITIES = {
    working: { label: 'Working', emotes: ['💡'] },
    preparing: { label: 'Getting ready', emotes: ['⏳'] },
    waiting: { label: 'Waiting on timer', emotes: ['⏱️'] },
    bridge: { label: 'Contacting Clanker', emotes: ['📡'] },
    writing: { label: 'Writing reply', emotes: ['✍️', '📝'] },
    shell: { label: 'Running command', emotes: [EMOTE_TOOL_MAP.shell] },
    read: { label: 'Reading files', emotes: ['📖', '📄'] },
    edit: { label: 'Editing files', emotes: ['✏️', '🛠️'] },
    search: { label: 'Searching files', emotes: ['🔍', '🔎'] },
    web: { label: 'Working with the web', emotes: ['🌐', '🧭'] },
    test: { label: 'Running tests', emotes: ['🧪', '🔬'] },
    agent: { label: 'Coordinating agents', emotes: ['🤝', '🤖'] },
    other: { label: 'Running tool', emotes: ['⚙️'] },
  };
  type CompactActivity = keyof typeof COMPACT_ACTIVITIES;
  const COMPACT_MIN_DWELL_MS = 2400;
  // Accept known bridge operations and known MCP namespace aliases only. A title,
  // third-party lookalike or internal Clanker reaction/presentation tool is not a bridge call.
  const BRIDGE_TOOL = /^(?:(?:mcp__)?(?:clanker|clanker-controller|clanker_controller|codex_apps__clanker_controller)__)?clanker_(?:overview|read_chat|send_message|check_messages|ack|react_message|task_update|submit_patch|list_files|read_file|search|git|read_attachment|task_get|request_local_job|job_status)$/i;
  function classifyCompactActivity({ preparing = false, waiting = false, toolName = '', toolKind = '', writing = false }): CompactActivity {
    if (preparing) return 'preparing';
    if (waiting) return 'waiting';
    if (toolName.length <= 96 && toolName === toolName.trim() && BRIDGE_TOOL.test(toolName)) return 'bridge';
    switch (toolKind) {
      case 'shell': case 'read': case 'search': case 'web': case 'test': return toolKind;
      case 'edit': case 'delete': case 'move': return 'edit';
      case 'agent': case 'handback': return 'agent';
      case '': return toolName ? 'other' : writing ? 'writing' : 'working';
      default: return 'other';
    }
  }

  type CompactActivityState = { activity: CompactActivity; since: number };
  function settleCompactActivity(previous: CompactActivityState | undefined, activity: CompactActivity, now: number): CompactActivityState {
    if (!previous || now < previous.since) return { activity, since: now };
    if (previous.activity === activity) return previous;
    // Preparation/stated waits are exact facts, not decorative emote changes.
    if (activity === 'preparing' || activity === 'waiting' || previous.activity === 'preparing' || previous.activity === 'waiting'
        || now - previous.since >= COMPACT_MIN_DWELL_MS) return { activity, since: now };
    return previous;
  }

  function compactActivityWord(activity: CompactActivity, seed: string | number, explicitEmote = '') {
    const { label, emotes } = COMPACT_ACTIVITIES[activity];
    // Honor existing explicit presentation events while no concrete activity is visible.
    // The automatic contextual signal does not request or depend on those events.
    const emoji = (activity === 'working' && explicitEmote) || emotes[hashSeed(seed, activity) % emotes.length];
    return { label: emoji, announced: label, decorative: true, phase: 'compact', emoji, emoteOnly: true };
  }

  // Only a test runner in command position counts, so `cat test.txt` stays a plain command.
  const TEST_COMMAND = /(?:^|[;&|(]\s*)(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|(?:npx\s+)?(?:vitest|jest|playwright\s+test)\b|(?:python3?\s+-m\s+|uv\s+run\s+)?pytest\b|cargo\s+(?:test|nextest)\b|go\s+test\b|node\s+--test\b)/;
  function isTestCommand(command: string): boolean { return TEST_COMMAND.test(command); }

  const CMD_POS = /(?:^|[;&|(]\s*)/;
  const BUILD_COMMAND = /(?:^|[;&|(]\s*)(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|compile|bundle|typecheck)\b|cargo\s+(?:build|check)\b|(?:npx\s+)?(?:tsc|vite\s+build|esbuild)\b|make\b|cmake\b|ninja\b)/i;
  const INSTALL_COMMAND = /(?:^|[;&|(]\s*)(?:(?:npm|pnpm|yarn|bun)\s+(?:install|ci|add)\b|pip3?\s+install\b|uv\s+(?:pip\s+install|add)\b|cargo\s+(?:install|add)\b|apt(?:-get)?\s+install\b|brew\s+install\b|curl\b|wget\b)/i;
  const DEPLOY_COMMAND = /(?:^|[;&|(]\s*)(?:(?:npx\s+)?wrangler\s+deploy\b|(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:deploy|publish)\b|gh\s+release\b)/i;
  const GIT_DIFF_COMMAND = /(?:^|[;&|(]\s*)git\s+(?:diff|show)\b/i;
  const GIT_PUSH_COMMAND = /(?:^|[;&|(]\s*)git\s+push\b/i;
  const GIT_COMMAND = /(?:^|[;&|(]\s*)(?:git|gh)\b/i;
  const DELETE_COMMAND = /(?:^|[;&|(]\s*)(?:rm\s+-[a-z]*[rf]|rimraf\b)/i;
  const FEA_COMMAND = /\b(?:clanker-preview\b[^\n]*\bfea\b|ccx\b|calculix\b)/i;
  const VIDEO_COMMAND = /\b(?:clanker-preview\b[^\n]*\banimate\b|ffmpeg\b)/i;
  const CAD_COMMAND = /\bclanker-preview\b/i;

  /** Maps the live agent/tool/shell state to a specific <dot-matrix> glyph activity. */
  function classifyDotMatrixActivity({
    preparing = false,
    waiting = false,
    toolName = '',
    toolKind = '',
    command = '',
    state = '',
    writing = false,
  }: {
    preparing?: boolean;
    waiting?: boolean;
    toolName?: string;
    toolKind?: string;
    command?: string;
    state?: string;
    writing?: boolean;
  } = {}): string {
    if (preparing) return 'preparing';
    if (waiting) return 'waiting';
    const name = String(toolName || '').trim();
    if (name.length <= 96 && name === toolName && BRIDGE_TOOL.test(name)) return 'bridge';
    if (name) {
      if (/(?:^|__)clanker_present$/i.test(name)) return 'chart';
      if (/(?:^|__)clanker_module_install$/i.test(name)) return 'install';
      if (/(?:solidcraft|build123d|onshape|freecad|\bcad\b)/i.test(name)) return 'cad';
      if (/(?:\bfea\b|calculix|stress)/i.test(name)) return 'fea';
      if (/(?:kicad|\bpcb\b|gerber|schematic)/i.test(name)) return 'pcb';
      if (/(?:blender|render_?image|generate_?image|image_?generate)/i.test(name)) return 'image';
      if (/(?:drawing|pdf)/i.test(name)) return 'document';
      if (/(?:encrypt|secure_?transfer)/i.test(name)) return 'lock';
      if (/(?:compact|memory)/i.test(name)) return 'memory';
    }
    if (toolKind === 'shell') {
      const cmd = String(command || '');
      if (isTestCommand(cmd)) return 'test';
      if (FEA_COMMAND.test(cmd)) return 'fea';
      if (VIDEO_COMMAND.test(cmd)) return 'video';
      if (CAD_COMMAND.test(cmd)) return 'cad';
      if (GIT_DIFF_COMMAND.test(cmd)) return 'diff';
      if (GIT_PUSH_COMMAND.test(cmd)) return 'upload';
      if (GIT_COMMAND.test(cmd)) return 'git';
      if (BUILD_COMMAND.test(cmd)) return 'build';
      if (DEPLOY_COMMAND.test(cmd)) return 'deploy';
      if (INSTALL_COMMAND.test(cmd)) return 'install';
      if (DELETE_COMMAND.test(cmd)) return 'delete';
      return 'shell';
    }
    switch (toolKind) {
      case 'read': case 'search': case 'edit': case 'delete': case 'web': case 'test': case 'agent':
      case 'image': case 'question': case 'skill':
        return toolKind;
      case 'move': return 'edit';
      case 'todo': case 'plan': case 'task': return 'plan';
      case 'schedule': return 'queue';
      case 'monitor': return 'sync';
      case 'worktree': return 'git';
      case 'handback': case 'message': return 'people';
      case 'remote': return 'bridge';
      case 'stop': return 'paused';
      case '':
        if (name) return 'other';
        if (state === 'planning') return 'plan';
        if (state === 'reading_results') return 'read';
        if (writing || state === 'writing') return 'writing';
        return 'working';
      default:
        return 'other';
    }
  }
  void CMD_POS;

  function pickDeterministicEmote({ preparing, wait, toolKind, toolDisplay, state, ms, seed }) {
    if (preparing) return EMOTE_STATE_MAP.preparing;
    if (wait) return EMOTE_STATE_MAP.wait;
    if (toolKind && EMOTE_TOOL_MAP[toolKind]) return EMOTE_TOOL_MAP[toolKind];
    if (toolDisplay) {
      if (/\btest/i.test(toolDisplay)) return EMOTE_TOOL_MAP.test;
      return EMOTE_TOOL_MAP.other;
    }
    if (state && EMOTE_STATE_MAP[state]) return EMOTE_STATE_MAP[state];
    if (ms < EARLY_DELAY_MS) return EMOTE_THINK_DECK[0];
    return pickFromShuffledDeck(
      EMOTE_THINK_DECK,
      seed,
      'emote:think',
      Math.floor((ms - EARLY_DELAY_MS) / FUN_STEP_MS)
    );
  }

  function pickShortEmoteVerb({ preparing, wait, toolKind, toolDisplay, state }) {
    if (preparing) return 'Getting ready';
    if (wait) return 'Timer';
    if (toolKind && EMOTE_SHORT_TOOL_VERBS[toolKind]) return EMOTE_SHORT_TOOL_VERBS[toolKind];
    if (toolDisplay) {
      if (/\btest/i.test(toolDisplay)) return 'Testing';
      return 'Running tool';
    }
    if (state && EMOTE_SHORT_STATE_VERBS[state]) return EMOTE_SHORT_STATE_VERBS[state];
    return 'Thinking';
  }

  /**
   * Computes the status pill wording and screen-reader announcement for an active turn.
   *
   * @param {{
   *   mode?: 'plain' | 'emote' | 'expressive' | 'silly' | 'unhinged',
   *   narrow?: boolean,
   *   preparing?: boolean,
   *   wait?: boolean,
   *   toolKind?: string,
   *   toolDisplay?: string,
   *   state?: 'idle' | 'reasoning' | 'writing' | 'reading_results' | 'planning',
   *   elapsedMs?: number,
   *   seed?: string | number,
   *   liveEmote?: string,
   *   detailLevel?: number,
   * }} [ctx]
   * @returns {{ label: string, announced: string, decorative: boolean, phase: string, emoji?: string, emoteOnly?: boolean }}
   */
  function pickFunFactEmote(funBank, { preparing, wait, toolKind, toolDisplay }) {
    if (preparing) return funBank.stateEmotes.preparing;
    if (wait) return funBank.stateEmotes.wait;
    if (toolKind && funBank.tools[toolKind]) return funBank.tools[toolKind];
    if (toolDisplay) {
      if (/\btest/i.test(toolDisplay)) return funBank.tools.test;
      return funBank.tools.other;
    }
    return funBank.tools.other;
  }

  function pickStatusWord(ctx: {
    mode?: string;
    narrow?: boolean;
    preparing?: boolean;
    wait?: boolean;
    toolKind?: string;
    toolDisplay?: string;
    state?: string;
    elapsedMs?: number;
    seed?: string | number;
    liveEmote?: string;
    detailLevel?: number;
  } = {}): {
    label: string;
    announced: string;
    decorative: boolean;
    phase: string;
    emoji?: string;
    emoteOnly?: boolean;
  } {
    const {
      mode = 'expressive',
      narrow = false,
      preparing = false,
      wait = false,
      toolKind = '',
      toolDisplay = '',
      state = 'idle',
      elapsedMs = 0,
      seed = 0,
      liveEmote = '',
      detailLevel,
    } = ctx;

    const activeMode = normalizeMode(mode);
    const ms = Math.max(0, Number(elapsedMs) || 0);
    const cleanLiveEmote = typeof liveEmote === 'string' ? liveEmote.trim().slice(0, 16) : '';
    const hasDetailLevel = Number.isFinite(Number(detailLevel)) && Number(detailLevel) > 0;
    const lvl = hasDetailLevel ? Math.min(5, Math.max(1, Math.round(Number(detailLevel)))) : 3;

    // 0. Emote mode — DOTS-style living emoji bubble (pure emoji at Level 1,
    //    emoji + short human verb at Level 2, emoji + truthful fact/state label at Level 3+).
    if (activeMode === 'emote') {
      const factLabel = preparing
        ? 'Getting ready'
        : wait
          ? 'Timer'
          : toolKind === 'shell'
            ? 'Running command'
            : toolDisplay
              ? `Running tool · ${toolDisplay}`
              : '';
      const factAnnounced = preparing
        ? 'Getting ready'
        : wait
          ? 'Timer'
          : toolKind === 'shell'
            ? 'Running command'
            : toolDisplay
              ? `Running tool: ${toolDisplay}`
              : '';
      const stateLabel = (state && STATE_LABELS[state]) ? STATE_LABELS[state] : '';
      const truthfulLabel = factLabel || stateLabel || 'Thinking';
      const announced = factAnnounced || stateLabel || 'Thinking';
      const phase = factLabel ? 'fact' : stateLabel ? 'state' : (ms < EARLY_DELAY_MS ? 'initial' : 'emote');
      // The emoji has to say what the label says. A live (model-picked) emoji only describes the model's thought, so it
      // shows while the label is about thinking; a command, edit, read or "Checking"/"Writing" phase keeps its own emoji.
      const thinking = !factLabel && (!stateLabel || state === 'reasoning');
      const emoji = (thinking && cleanLiveEmote) || pickDeterministicEmote({ preparing, wait, toolKind, toolDisplay, state, ms, seed });

      if (hasDetailLevel && lvl === 1) {
        return { label: emoji, announced, decorative: !factLabel, phase, emoji, emoteOnly: true };
      }
      if (hasDetailLevel && lvl === 2) {
        const shortVerb = narrow && !factLabel
          ? 'Thinking'
          : pickShortEmoteVerb({ preparing, wait, toolKind, toolDisplay, state });
        return { label: shortVerb, announced, decorative: !factLabel, phase, emoji, emoteOnly: false };
      }
      const label = narrow && !factLabel ? 'Thinking' : truthfulLabel;
      return { label, announced, decorative: !factLabel && !stateLabel, phase, emoji, emoteOnly: false };
    }

    const funBank = MODE_BANKS[activeMode];

    // 0b. Silly / Unhinged opt-in modes — facts keep honest labels with tier-silly emojis;
    //     thinking phrases pair each line with its own joke emoji across all detail levels.
    if (funBank) {
      const factLabel = preparing
        ? 'Getting ready'
        : wait
          ? 'Timer'
          : toolKind === 'shell'
            ? 'Running command'
            : toolDisplay
              ? `Running tool · ${toolDisplay}`
              : '';
      const factAnnounced = preparing
        ? 'Getting ready'
        : wait
          ? 'Timer'
          : toolKind === 'shell'
            ? 'Running command'
            : toolDisplay
              ? `Running tool: ${toolDisplay}`
              : '';
      if (factLabel) {
        const emoji = pickFunFactEmote(funBank, { preparing, wait, toolKind, toolDisplay });
        if (hasDetailLevel && lvl === 1) {
          return { label: emoji, announced: factAnnounced, decorative: false, phase: 'fact', emoji, emoteOnly: true };
        }
        if (hasDetailLevel && lvl === 2) {
          const shortVerb = pickShortEmoteVerb({ preparing, wait, toolKind, toolDisplay, state });
          return { label: shortVerb, announced: factAnnounced, decorative: false, phase: 'fact', emoji, emoteOnly: false };
        }
        return { label: factLabel, announced: factAnnounced, decorative: false, phase: 'fact', emoji, emoteOnly: false };
      }

      const step = Math.floor(ms / FUN_STEP_MS);
      const phase = ms < MID_THRESHOLD_MS ? 'early' : ms < DEEP_THRESHOLD_MS ? 'mid' : 'deep';
      const phrase = pickFromShuffledDeck(funBank.all, seed, activeMode, step);
      const emoji = funBank.emotes[phrase] || funBank.stateEmotes[state] || funBank.stateEmotes.reasoning;
      const announcedState = (state && STATE_LABELS[state]) ? STATE_LABELS[state] : 'Thinking';

      if (hasDetailLevel && lvl === 1) {
        return { label: emoji, announced: announcedState, decorative: true, phase, emoji, emoteOnly: true };
      }
      if (narrow) {
        return { label: 'Thinking', announced: announcedState, decorative: false, phase: 'plain', emoji, emoteOnly: false };
      }
      return { label: phrase, announced: announcedState, decorative: true, phase, emoji, emoteOnly: false };
    }

    // 1. Fact — always wins, never obscured by personality wording.
    if (preparing) return { label: 'Getting ready', announced: 'Getting ready', decorative: false, phase: 'fact' };
    if (wait) return { label: 'Timer', announced: 'Timer', decorative: false, phase: 'fact' };
    if (toolKind === 'shell') return { label: 'Running command', announced: 'Running command', decorative: false, phase: 'fact' };
    if (toolDisplay) {
      const label = `Running tool · ${toolDisplay}`;
      return { label, announced: `Running tool: ${toolDisplay}`, decorative: false, phase: 'fact' };
    }

    // 2. Ultra-narrow panel stays compact; Plain rotates gently across strictly neutral labels.
    if (narrow) {
      return { label: 'Thinking', announced: 'Thinking', decorative: false, phase: 'plain' };
    }
    if (activeMode === 'plain') {
      const step = Math.floor(ms / FUN_STEP_MS);
      const label = pickFromShuffledDeck(PLAIN_WORDS, seed, 'plain', step);
      return { label, announced: 'Working', decorative: false, phase: 'plain' };
    }

    // 4. Honest orchestration state — truthful live feedback in Expressive mode.
    if (state && STATE_LABELS[state]) {
      const announced = STATE_LABELS[state];
      return { label: announced, announced, decorative: false, phase: 'state' };
    }

    // 5. Expressive default — dry workshop seasoning after 3s, non-repeating shuffled deck per phase.
    if (ms < EARLY_DELAY_MS) {
      return { label: 'Thinking', announced: 'Thinking', decorative: true, phase: 'initial' };
    }
    if (ms < MID_THRESHOLD_MS) {
      const h = hashSeed(seed, 0);
      // Weight "Thinking" ~40% during the early window so wording feels calm, not restless.
      const label = (h % 10) < 4
        ? 'Thinking'
        : pickFromShuffledDeck(PHASE_EARLY, seed, 'expressive:early', Math.floor((ms - EARLY_DELAY_MS) / FUN_STEP_MS));
      return { label, announced: 'Thinking', decorative: true, phase: 'early' };
    }
    if (ms < DEEP_THRESHOLD_MS) {
      const label = pickFromShuffledDeck(PHASE_MID, seed, 'expressive:mid', Math.floor((ms - MID_THRESHOLD_MS) / FUN_STEP_MS));
      return { label, announced: 'Thinking', decorative: true, phase: 'mid' };
    }
    const label = pickFromShuffledDeck(PHASE_DEEP, seed, 'expressive:deep', Math.floor((ms - DEEP_THRESHOLD_MS) / FUN_STEP_MS));
    return { label, announced: 'Thinking', decorative: true, phase: 'deep' };
  }

  return {
    VALID_MODES,
    PLAIN_WORDS,
    EMOTE_TOOL_MAP,
    EMOTE_STATE_MAP,
    EMOTE_THINK_DECK,
    PHASE_EARLY,
    PHASE_MID,
    PHASE_DEEP,
    STATE_LABELS,
    SILLY_EARLY,
    SILLY_MID,
    SILLY_DEEP,
    SILLY_STATES,
    SILLY_PHRASE_EMOTES,
    SILLY_TOOL_MAP,
    SILLY_STATE_MAP,
    UNHINGED_EARLY,
    UNHINGED_MID,
    UNHINGED_DEEP,
    UNHINGED_STATES,
    UNHINGED_PHRASE_EMOTES,
    UNHINGED_TOOL_MAP,
    UNHINGED_STATE_MAP,
    EARLY_DELAY_MS,
    MID_THRESHOLD_MS,
    DEEP_THRESHOLD_MS,
    FUN_STEP_MS,
    hashSeed,
    pickFromShuffledDeck,
    normalizeMode,
    pickStatusWord,
    classifyCompactActivity,
    classifyDotMatrixActivity,
    settleCompactActivity,
    compactActivityWord,
    isTestCommand,
  };
});
