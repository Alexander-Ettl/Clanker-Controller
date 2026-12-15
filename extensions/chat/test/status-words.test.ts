'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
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
  assert.deepEqual(pickStatusWord({ state: 'reasoning', elapsedMs: 45000, seed: 't1' }), { label: 'Reasoning', announced: 'Reasoning', decorative: false, phase: 'state' });
  assert.deepEqual(pickStatusWord({ state: 'writing', elapsedMs: 45000, seed: 't1' }), { label: 'Working', announced: 'Working', decorative: false, phase: 'state' });
  assert.deepEqual(pickStatusWord({ state: 'reading_results', elapsedMs: 45000, seed: 't1' }), { label: 'Reading results', announced: 'Reading results', decorative: false, phase: 'state' });
  assert.deepEqual(pickStatusWord({ state: 'planning', elapsedMs: 45000, seed: 't1' }), { label: 'Planning next step', announced: 'Planning next step', decorative: false, phase: 'state' });
});

test('workshop seasoning respects 3s/20s/60s thresholds, deterministic seeding, and non-spammy announcements', () => {
  // First 3 seconds always stay Thinking to avoid flashing on fast turns.
  for (let i = 0; i < 20; i++) {
    const res = pickStatusWord({ elapsedMs: EARLY_DELAY_MS - 1, seed: `turn-${i}` });
    assert.equal(res.label, 'Thinking');
    assert.equal(res.announced, 'Thinking');
  }

  // Deterministic per seed across early / mid / deep phases.
  const earlyA = pickStatusWord({ elapsedMs: EARLY_DELAY_MS + 1000, seed: 'chat:12345' });
  const earlyB = pickStatusWord({ elapsedMs: EARLY_DELAY_MS + 5000, seed: 'chat:12345' });
  assert.equal(earlyA.label, earlyB.label, 'same turn seed stays steady within a phase');
  assert.ok(['Thinking', ...PHASE_EARLY].includes(earlyA.label));
  assert.equal(earlyA.announced, 'Thinking', 'cosmetic early wording keeps screen-reader announcement stable');

  const mid = pickStatusWord({ elapsedMs: MID_THRESHOLD_MS + 1000, seed: 'chat:12345' });
  assert.ok(PHASE_MID.includes(mid.label));
  assert.equal(mid.announced, 'Thinking', 'cosmetic mid wording does not spam screen readers');

  const deep = pickStatusWord({ elapsedMs: DEEP_THRESHOLD_MS + 1000, seed: 'chat:12345' });
  assert.ok(PHASE_DEEP.includes(deep.label));
  assert.equal(deep.announced, 'Thinking', 'cosmetic deep wording does not spam screen readers');

  // Across 100 seeds, early phase includes both weighted Thinking (~40%) and workshop verbs.
  let thinkingCount = 0;
  const earlySeen = new Set();
  for (let i = 0; i < 100; i++) {
    const pick = pickStatusWord({ elapsedMs: 5000, seed: `seed-${i}` }).label;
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

    // Walking one full cycle visits every phrase exactly once (zero repeats).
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

    // Different turn seeds produce varied starting phrases.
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
