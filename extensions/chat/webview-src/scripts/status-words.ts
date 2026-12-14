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

  const VALID_MODES = ['plain', 'expressive', 'silly', 'unhinged'];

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

  const MODE_BANKS = {
    silly: {
      early: SILLY_EARLY,
      mid: SILLY_MID,
      deep: SILLY_DEEP,
      states: SILLY_STATES,
      all: [...new Set([...SILLY_EARLY, ...SILLY_MID, ...SILLY_DEEP, ...Object.values(SILLY_STATES)])],
    },
    unhinged: {
      early: UNHINGED_EARLY,
      mid: UNHINGED_MID,
      deep: UNHINGED_DEEP,
      states: UNHINGED_STATES,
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
    return VALID_MODES.includes(value) ? value : 'expressive';
  }

  /**
   * Computes the status pill wording and screen-reader announcement for an active turn.
   *
   * @param {{
   *   mode?: 'plain' | 'expressive' | 'silly' | 'unhinged',
   *   narrow?: boolean,
   *   preparing?: boolean,
   *   wait?: boolean,
   *   toolKind?: string,
   *   toolDisplay?: string,
   *   state?: 'idle' | 'reasoning' | 'writing' | 'reading_results' | 'planning',
   *   elapsedMs?: number,
   *   seed?: string | number,
   * }} [ctx]
   * @returns {{ label: string, announced: string, decorative: boolean, phase: string }}
   */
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
  } = {}) {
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
    } = ctx;

    // 1. Fact — always wins, never obscured by personality wording.
    if (preparing) return { label: 'Getting ready', announced: 'Getting ready', decorative: false, phase: 'fact' };
    if (wait) return { label: 'Timer', announced: 'Timer', decorative: false, phase: 'fact' };
    if (toolKind === 'shell') return { label: 'Running command', announced: 'Running command', decorative: false, phase: 'fact' };
    if (toolDisplay) {
      const label = `Running tool · ${toolDisplay}`;
      return { label, announced: `Running tool: ${toolDisplay}`, decorative: false, phase: 'fact' };
    }

    const activeMode = normalizeMode(mode);

    // 2. Ultra-narrow panel stays compact; Plain rotates gently across strictly neutral labels.
    if (narrow) {
      return { label: 'Thinking', announced: 'Thinking', decorative: false, phase: 'plain' };
    }
    const ms = Math.max(0, Number(elapsedMs) || 0);
    if (activeMode === 'plain') {
      const step = Math.floor(ms / FUN_STEP_MS);
      const label = pickFromShuffledDeck(PLAIN_WORDS, seed, 'plain', step);
      return { label, announced: 'Working', decorative: false, phase: 'plain' };
    }

    const funBank = MODE_BANKS[activeMode];
    const announcedState = (state && STATE_LABELS[state]) ? STATE_LABELS[state] : 'Thinking';

    // 3. Silly / Unhinged opt-in modes — draw from one non-repeating shuffled deck across the full
    //    mode bank every 12s (never locking onto a single static phrase during reasoning/tool loops),
    //    while keeping screen-reader announcements truthful and calm.
    if (funBank) {
      const step = Math.floor(ms / FUN_STEP_MS);
      const phase = ms < MID_THRESHOLD_MS ? 'early' : ms < DEEP_THRESHOLD_MS ? 'mid' : 'deep';
      const label = pickFromShuffledDeck(funBank.all, seed, activeMode, step);
      return { label, announced: announcedState, decorative: true, phase };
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
    PHASE_EARLY,
    PHASE_MID,
    PHASE_DEEP,
    STATE_LABELS,
    SILLY_EARLY,
    SILLY_MID,
    SILLY_DEEP,
    SILLY_STATES,
    UNHINGED_EARLY,
    UNHINGED_MID,
    UNHINGED_DEEP,
    UNHINGED_STATES,
    EARLY_DELAY_MS,
    MID_THRESHOLD_MS,
    DEEP_THRESHOLD_MS,
    FUN_STEP_MS,
    hashSeed,
    pickFromShuffledDeck,
    normalizeMode,
    pickStatusWord,
  };
});
