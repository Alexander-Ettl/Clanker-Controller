'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  VALID_MODES,
  PLAIN_WORDS,
  EMOTE_TOOL_MAP,
  EMOTE_STATE_MAP,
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
  normalizeMode,
  pickFromShuffledDeck,
  pickStatusWord,
} = require('../webview-src/scripts/status-words.ts');

test('fact labels always win over honest state, seasoning, plain/silly/unhinged modes, and narrow width', () => {
  for (const mode of VALID_MODES) {
    for (const narrow of [false, true]) {
      assert.equal(pickStatusWord({ mode, narrow, preparing: true, state: 'writing', elapsedMs: 90000 }).label, 'Getting ready');
      assert.equal(pickStatusWord({ mode, narrow, wait: true, state: 'reasoning', elapsedMs: 90000 }).label, 'Timer');
      assert.equal(pickStatusWord({ mode, narrow, toolKind: 'shell', toolDisplay: 'Shell', state: 'writing', elapsedMs: 90000 }).label, 'Running command');
      assert.equal(pickStatusWord({ mode, narrow, toolKind: 'read', toolDisplay: 'Read file', state: 'reasoning', elapsedMs: 90000 }).label, 'Running tool · Read file');
    }
  }
});

test('plain mode uses neutral non-promising labels and ultra-narrow panels keep compact Thinking', () => {
  const plainSeen = new Set();
  for (let step = 0; step < PLAIN_WORDS.length; step++) {
    const res = pickStatusWord({ mode: 'plain', state: 'reasoning', elapsedMs: step * FUN_STEP_MS, seed: 'abc' });
    assert.ok(PLAIN_WORDS.includes(res.label), `unexpected plain label "${res.label}"`);
    assert.equal(res.announced, 'Working');
    plainSeen.add(res.label);
  }
  assert.equal(plainSeen.size, PLAIN_WORDS.length, 'plain mode covers every neutral word once before repeating');
  assert.equal(pickStatusWord({ mode: 'expressive', narrow: true, state: 'writing', elapsedMs: 45000, seed: 'abc' }).label, 'Thinking');
  assert.equal(pickStatusWord({ mode: 'expressive', narrow: true, state: 'idle', elapsedMs: 75000, seed: 'abc' }).label, 'Thinking');
});

test('honest orchestration states beat workshop seasoning in expressive mode without promising an answer', () => {
  assert.deepEqual(pickStatusWord({ mode: 'expressive', state: 'reasoning', elapsedMs: 45000, seed: 't1' }), { label: 'Reasoning', announced: 'Reasoning', decorative: false, phase: 'state' });
  assert.deepEqual(pickStatusWord({ mode: 'expressive', state: 'writing', elapsedMs: 45000, seed: 't1' }), { label: 'Working', announced: 'Working', decorative: false, phase: 'state' });
  assert.deepEqual(pickStatusWord({ mode: 'expressive', state: 'reading_results', elapsedMs: 45000, seed: 't1' }), { label: 'Reading results', announced: 'Reading results', decorative: false, phase: 'state' });
  assert.deepEqual(pickStatusWord({ mode: 'expressive', state: 'planning', elapsedMs: 45000, seed: 't1' }), { label: 'Planning next step', announced: 'Planning next step', decorative: false, phase: 'state' });
});

test('workshop seasoning respects 3s/20s/60s thresholds, deterministic seeding, and non-spammy announcements', () => {
  for (let i = 0; i < 20; i++) {
    const res = pickStatusWord({ mode: 'expressive', elapsedMs: EARLY_DELAY_MS - 1, seed: `turn-${i}` });
    assert.equal(res.label, 'Thinking');
    assert.equal(res.announced, 'Thinking');
  }

  const earlyA = pickStatusWord({ mode: 'expressive', elapsedMs: EARLY_DELAY_MS + 1000, seed: 'chat:12345' });
  const earlyB = pickStatusWord({ mode: 'expressive', elapsedMs: EARLY_DELAY_MS + 5000, seed: 'chat:12345' });
  assert.equal(earlyA.label, earlyB.label, 'same turn seed stays steady within a phase');
  assert.ok(['Thinking', ...PHASE_EARLY].includes(earlyA.label));
  assert.equal(earlyA.announced, 'Thinking', 'cosmetic early wording keeps screen-reader announcement stable');

  const mid = pickStatusWord({ mode: 'expressive', elapsedMs: MID_THRESHOLD_MS + 1000, seed: 'chat:12345' });
  assert.ok(PHASE_MID.includes(mid.label));
  assert.equal(mid.announced, 'Thinking', 'cosmetic mid wording does not spam screen readers');

  const deep = pickStatusWord({ mode: 'expressive', elapsedMs: DEEP_THRESHOLD_MS + 1000, seed: 'chat:12345' });
  assert.ok(PHASE_DEEP.includes(deep.label));
  assert.equal(deep.announced, 'Thinking', 'cosmetic deep wording does not spam screen readers');

  let thinkingCount = 0;
  const earlySeen = new Set();
  for (let i = 0; i < 100; i++) {
    const pick = pickStatusWord({ mode: 'expressive', elapsedMs: 5000, seed: `seed-${i}` }).label;
    if (pick === 'Thinking') thinkingCount += 1;
    else earlySeen.add(pick);
  }
  assert.ok(thinkingCount >= 20 && thinkingCount <= 60, `expected ~40% Thinking weight, got ${thinkingCount}%`);
  assert.ok(earlySeen.size >= 4, 'early workshop verbs are well distributed');
});

test('every expressive phrase stays concise and free of banned cooking, safety, or brand terms', () => {
  const all = [...PLAIN_WORDS, ...PHASE_EARLY, ...PHASE_MID, ...PHASE_DEEP, ...Object.values(STATE_LABELS)];
  const banned = /clanker|schem|plot|conspir|hallucinat|cook|saut|marinat|caramel|scenic|procrastinat/i;
  for (const phrase of all) {
    assert.ok(phrase.length <= 26, `"${phrase}" exceeds 26 chars (${phrase.length})`);
    assert.doesNotMatch(phrase, banned, `"${phrase}" violates tone guardrails`);
  }
});

test('silly and unhinged opt-in modes walk a non-repeating shuffled deck across all phrases while keeping calm screen-reader announcements', () => {
  for (const [mode, early, mid, deep, states] of [
    ['silly', SILLY_EARLY, SILLY_MID, SILLY_DEEP, SILLY_STATES],
    ['unhinged', UNHINGED_EARLY, UNHINGED_MID, UNHINGED_DEEP, UNHINGED_STATES],
  ]) {
    const fullPool = [...new Set([...early, ...mid, ...deep, ...Object.values(states)])];

    const cycle1 = [];
    for (let step = 0; step < fullPool.length; step++) {
      const res = pickStatusWord({ mode, elapsedMs: step * FUN_STEP_MS, seed: 'jonas-17' });
      assert.ok(fullPool.includes(res.label), `${mode} step ${step} returned unknown phrase "${res.label}"`);
      assert.equal(res.announced, 'Thinking');
      cycle1.push(res.label);
    }
    assert.equal(new Set(cycle1).size, fullPool.length, `${mode} must cover every phrase once before repeating`);

    // Boundary check across multiple cycles: never repeats back-to-back.
    let prev = cycle1[cycle1.length - 1];
    for (let step = fullPool.length; step < fullPool.length * 3; step++) {
      const next = pickStatusWord({ mode, elapsedMs: step * FUN_STEP_MS, seed: 'jonas-17' }).label;
      assert.notEqual(next, prev, `${mode} must not repeat back-to-back at step ${step}`);
      prev = next;
    }

    // Active orchestration states never lock silly/unhinged to one static phrase, while AT stays truthful.
    for (const stateKey of Object.keys(states)) {
      const a = pickStatusWord({ mode, state: stateKey, elapsedMs: 0, seed: 'jonas-17' });
      const b = pickStatusWord({ mode, state: stateKey, elapsedMs: FUN_STEP_MS, seed: 'jonas-17' });
      assert.ok(fullPool.includes(a.label));
      assert.notEqual(a.label, b.label, `${mode} rotates even during ${stateKey}`);
      assert.equal(a.announced, STATE_LABELS[stateKey], 'screen reader stays calm and truthful');
    }

    const starts = new Set();
    for (let i = 0; i < 40; i++) {
      starts.add(pickStatusWord({ mode, elapsedMs: 0, seed: `turn-${i}` }).label);
    }
    assert.ok(starts.size >= Math.min(10, fullPool.length), `${mode} should vary across turns (got ${starts.size})`);

    for (const phrase of fullPool) {
      assert.ok(phrase.length <= 28, `"${phrase}" fits cleanly in status pill (${phrase.length} chars)`);
    }
  }

  // Direct deck helper never repeats across cycle boundaries even on a 2-item list.
  const tiny = ['Alpha', 'Beta'];
  for (let s = 0; s < 20; s++) {
    const a = pickFromShuffledDeck(tiny, `seed-${s}`, 'tiny', 1);
    const b = pickFromShuffledDeck(tiny, `seed-${s}`, 'tiny', 2);
    assert.notEqual(a, b);
  }
});

test('fresh install defaults to emote and every Silly & Unhinged phrase/tool/state has exactly one safe emoji', () => {
  assert.equal(normalizeMode(undefined), 'emote');
  assert.equal(normalizeMode('not-a-mode'), 'emote');
  const def = pickStatusWord({ elapsedMs: 500, seed: 'fresh' });
  assert.equal(def.emoji, '💡');
  assert.equal(def.announced, 'Thinking');

  const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
  const isFlagOrReligious = (emoji) => /[\u{1F1E6}-\u{1F1FF}]/u.test(emoji) || /[✝☪✡☸🕉☦🛐⛪🕌🕍⛩🛕🙏]/u.test(emoji);
  const assertSingleEmoji = (emoji, label) => {
    assert.equal(typeof emoji, 'string', `${label} missing emoji`);
    const graphemes = Array.from(segmenter.segment(emoji), (s) => s.segment);
    assert.equal(graphemes.length, 1, `${label} must have exactly 1 emoji grapheme, got "${emoji}" (${graphemes.length})`);
    assert.match(emoji, /\p{Extended_Pictographic}/u, `${label} must be a pictographic emoji, got "${emoji}"`);
    assert.equal(isFlagOrReligious(emoji), false, `${label} must not use a flag or religious symbol ("${emoji}")`);
  };

  for (const [mode, early, mid, deep, states, phraseMap, toolMap, stateMap] of [
    ['silly', SILLY_EARLY, SILLY_MID, SILLY_DEEP, SILLY_STATES, SILLY_PHRASE_EMOTES, SILLY_TOOL_MAP, SILLY_STATE_MAP],
    ['unhinged', UNHINGED_EARLY, UNHINGED_MID, UNHINGED_DEEP, UNHINGED_STATES, UNHINGED_PHRASE_EMOTES, UNHINGED_TOOL_MAP, UNHINGED_STATE_MAP],
  ]) {
    const pool = [...new Set([...early, ...mid, ...deep, ...Object.values(states)])];
    for (const phrase of pool) {
      assertSingleEmoji(phraseMap[phrase], `${mode} phrase "${phrase}"`);
    }
    assert.equal(Object.keys(phraseMap).length, pool.length, `${mode} phrase map has no orphan keys`);
    for (const key of Object.keys(EMOTE_TOOL_MAP)) {
      assertSingleEmoji(toolMap[key], `${mode} tool "${key}"`);
    }
    for (const key of Object.keys(EMOTE_STATE_MAP)) {
      assertSingleEmoji(stateMap[key], `${mode} state "${key}"`);
    }

    // Detail level 1 -> emoji-only bubble with truthful announcement.
    const l1Think = pickStatusWord({ mode, detailLevel: 1, elapsedMs: 0, seed: 'pair-test' });
    assert.equal(l1Think.emoteOnly, true);
    assertSingleEmoji(l1Think.emoji, `${mode} L1 idle`);
    assert.equal(l1Think.label, l1Think.emoji);
    assert.equal(l1Think.announced, 'Thinking');

    const l1Shell = pickStatusWord({ mode, detailLevel: 1, toolKind: 'shell', toolDisplay: 'Shell', elapsedMs: 4000 });
    assert.equal(l1Shell.emoteOnly, true);
    assert.equal(l1Shell.emoji, toolMap.shell);
    assert.equal(l1Shell.announced, 'Running command');

    // Detail level 2 -> short honest verb on facts with silly/unhinged tool emoji.
    const l2Test = pickStatusWord({ mode, detailLevel: 2, toolKind: 'test', toolDisplay: 'Tests', elapsedMs: 4000 });
    assert.equal(l2Test.emoteOnly, false);
    assert.equal(l2Test.emoji, toolMap.test);
    assert.equal(l2Test.label, 'Testing');
    assert.equal(l2Test.announced, 'Running tool: Tests');

    // Detail level 3+ -> full truthful fact label with silly/unhinged tool emoji, and phrase + paired emoji on idle.
    const l3Wait = pickStatusWord({ mode, detailLevel: 3, wait: true, elapsedMs: 4000 });
    assert.equal(l3Wait.emoji, stateMap.wait);
    assert.equal(l3Wait.label, 'Timer');
    assert.equal(l3Wait.announced, 'Timer');

    const l3Think = pickStatusWord({ mode, detailLevel: 3, elapsedMs: 0, seed: 'pair-test' });
    assert.equal(l3Think.emoteOnly, false);
    assert.equal(l3Think.emoji, phraseMap[l3Think.label]);
    assert.equal(l3Think.announced, 'Thinking');
  }
});
