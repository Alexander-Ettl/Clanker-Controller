(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ClankerStatusWords = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  // Priority stack: Fact > Honest State > Dry Workshop Seasoning.
  // Brand-agnostic craft vocabulary: no cooking tropes, no AI-safety-loaded words,
  // no cost/speed self-deprecation, and no claims about unverified activities.
  const PHASE_EARLY = [
    'Getting oriented',
    'Sizing it up',
    'Mapping it out',
    'Lining things up',
    'Drafting',
  ];

  const PHASE_MID = [
    'Measuring twice',
    'Cross-checking',
    'Connecting the dots',
    'Weighing options',
    'Untangling',
    'Checking details',
  ];

  const PHASE_DEEP = [
    'Thinking it through',
    'Going deeper',
    'Still on it',
    'Doing it properly',
    'Deep in thought',
  ];

  const STATE_LABELS = {
    reasoning: 'Reasoning',
    writing: 'Writing reply',
    reading_results: 'Reading results',
    planning: 'Planning next step',
  };

  const EARLY_DELAY_MS = 3000;
  const MID_THRESHOLD_MS = 20000;
  const DEEP_THRESHOLD_MS = 60000;

  function hashSeed(seed, salt = 0) {
    const str = `${String(seed ?? '')}#${salt}`;
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function normalizeMode(value) {
    return value === 'plain' ? 'plain' : 'expressive';
  }

  /**
   * Computes the status pill wording and screen-reader announcement for an active turn.
   *
   * @param {{
   *   mode?: 'expressive' | 'plain',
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
  function pickStatusWord(ctx = {}) {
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

    // 2. Plain mode or ultra-narrow panel — stay compact and literal.
    if (normalizeMode(mode) === 'plain' || narrow) {
      return { label: 'Thinking', announced: 'Thinking', decorative: false, phase: 'plain' };
    }

    // 3. Honest orchestration state — truthful live feedback from the active stream.
    if (state && STATE_LABELS[state]) {
      const label = STATE_LABELS[state];
      return { label, announced: label, decorative: false, phase: 'state' };
    }

    // 4. Dry workshop seasoning — silent/pre-token idle only, seeded deterministically per turn.
    const ms = Math.max(0, Number(elapsedMs) || 0);
    if (ms < EARLY_DELAY_MS) {
      return { label: 'Thinking', announced: 'Thinking', decorative: true, phase: 'initial' };
    }
    if (ms < MID_THRESHOLD_MS) {
      const h = hashSeed(seed, 0);
      // Weight "Thinking" ~40% during the early window so wording feels calm, not restless.
      const label = (h % 10) < 4 ? 'Thinking' : PHASE_EARLY[hashSeed(seed, 1) % PHASE_EARLY.length];
      return { label, announced: 'Thinking', decorative: true, phase: 'early' };
    }
    if (ms < DEEP_THRESHOLD_MS) {
      const label = PHASE_MID[hashSeed(seed, 2) % PHASE_MID.length];
      return { label, announced: 'Thinking', decorative: true, phase: 'mid' };
    }
    const label = PHASE_DEEP[hashSeed(seed, 3) % PHASE_DEEP.length];
    return { label, announced: 'Thinking', decorative: true, phase: 'deep' };
  }

  return {
    PHASE_EARLY,
    PHASE_MID,
    PHASE_DEEP,
    STATE_LABELS,
    EARLY_DELAY_MS,
    MID_THRESHOLD_MS,
    DEEP_THRESHOLD_MS,
    hashSeed,
    normalizeMode,
    pickStatusWord,
  };
});
