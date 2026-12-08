'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PHASE_EARLY,
  PHASE_MID,
  PHASE_DEEP,
  STATE_LABELS,
  EARLY_DELAY_MS,
  MID_THRESHOLD_MS,
  DEEP_THRESHOLD_MS,
  pickStatusWord,
} = require('../media/status-words.js');

test('fact labels always win over honest state, seasoning, plain mode, and narrow width', () => {
  for (const mode of ['expressive', 'plain']) {
    for (const narrow of [false, true]) {
      assert.equal(pickStatusWord({ mode, narrow, preparing: true, state: 'writing', elapsedMs: 90000 }).label, 'Getting ready');
      assert.equal(pickStatusWord({ mode, narrow, wait: true, state: 'reasoning', elapsedMs: 90000 }).label, 'Timer');
      assert.equal(pickStatusWord({ mode, narrow, toolKind: 'shell', toolDisplay: 'Shell', state: 'writing', elapsedMs: 90000 }).label, 'Running command');
      assert.equal(pickStatusWord({ mode, narrow, toolKind: 'read', toolDisplay: 'Read file', state: 'reasoning', elapsedMs: 90000 }).label, 'Running tool · Read file');
    }
  }
});

test('plain mode and ultra-narrow panels keep literal Thinking for non-fact states', () => {
  assert.equal(pickStatusWord({ mode: 'plain', state: 'reasoning', elapsedMs: 45000, seed: 'abc' }).label, 'Thinking');
  assert.equal(pickStatusWord({ mode: 'plain', state: 'idle', elapsedMs: 75000, seed: 'abc' }).label, 'Thinking');
  assert.equal(pickStatusWord({ mode: 'expressive', narrow: true, state: 'writing', elapsedMs: 45000, seed: 'abc' }).label, 'Thinking');
  assert.equal(pickStatusWord({ mode: 'expressive', narrow: true, state: 'idle', elapsedMs: 75000, seed: 'abc' }).label, 'Thinking');
});

test('honest orchestration states beat workshop seasoning in expressive mode', () => {
  assert.deepEqual(pickStatusWord({ state: 'reasoning', elapsedMs: 45000, seed: 't1' }), { label: 'Reasoning', announced: 'Reasoning', decorative: false, phase: 'state' });
  assert.deepEqual(pickStatusWord({ state: 'writing', elapsedMs: 45000, seed: 't1' }), { label: 'Writing reply', announced: 'Writing reply', decorative: false, phase: 'state' });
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

test('every phrase stays concise and free of banned cooking, safety, or brand terms', () => {
  const all = [...PHASE_EARLY, ...PHASE_MID, ...PHASE_DEEP, ...Object.values(STATE_LABELS)];
  const banned = /clanker|schem|plot|conspir|hallucinat|cook|saut|marinat|caramel|scenic|procrastinat/i;
  for (const phrase of all) {
    assert.ok(phrase.length <= 20, `"${phrase}" exceeds 20 chars (${phrase.length})`);
    assert.doesNotMatch(phrase, banned, `"${phrase}" violates tone guardrails`);
  }
});
