'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_COMPACT_THRESHOLD_PERCENT,
  MIN_COMPACT_THRESHOLD_PERCENT,
  MAX_COMPACT_THRESHOLD_PERCENT,
  normalizeCompactThresholdPercent,
  compactThresholdRatio,
  shouldAutoCompact,
  buildCompactDirective,
} = require('../lib/compaction-policy.js');

test('CONTEXT-03: normalizeCompactThresholdPercent clamps 50..95 and defaults to 90', () => {
  assert.equal(normalizeCompactThresholdPercent(undefined), DEFAULT_COMPACT_THRESHOLD_PERCENT);
  assert.equal(normalizeCompactThresholdPercent(null), 90);
  assert.equal(normalizeCompactThresholdPercent('bad'), 90);
  assert.equal(normalizeCompactThresholdPercent(10), MIN_COMPACT_THRESHOLD_PERCENT);
  assert.equal(normalizeCompactThresholdPercent(99), MAX_COMPACT_THRESHOLD_PERCENT);
  assert.equal(normalizeCompactThresholdPercent(74.6), 75);
  assert.equal(compactThresholdRatio(70), 0.7);
});

test('CONTEXT-03: shouldAutoCompact respects custom threshold, native compaction, and interrupted turns', () => {
  // Default 90%
  assert.equal(shouldAutoCompact({ tokens: 179_999, limit: 200_000 }), false);
  assert.equal(shouldAutoCompact({ tokens: 180_000, limit: 200_000 }), true);

  // Lowered to 70% triggers early compaction
  assert.equal(shouldAutoCompact({ tokens: 140_000, limit: 200_000, thresholdPercent: 70 }), true);
  assert.equal(shouldAutoCompact({ tokens: 139_999, limit: 200_000, thresholdPercent: 70 }), false);

  // Never triggers when provider natively compacts or turn was interrupted
  assert.equal(shouldAutoCompact({ tokens: 190_000, limit: 200_000, thresholdPercent: 70, nativeAutoCompacts: true }), false);
  assert.equal(shouldAutoCompact({ tokens: 190_000, limit: 200_000, thresholdPercent: 70, interrupted: true }), false);
  assert.equal(shouldAutoCompact({ tokens: 0, limit: 200_000, thresholdPercent: 50 }), false);
});

test('CONTEXT-03: buildCompactDirective appends bounded single-line focus note when provided', () => {
  assert.equal(buildCompactDirective('Summarize cleanly.'), 'Summarize cleanly.');
  assert.equal(buildCompactDirective('Summarize cleanly.', '   '), 'Summarize cleanly.');
  const focused = buildCompactDirective('Summarize cleanly.', 'keep migration plan\nand API keys note');
  assert.match(focused, /Prioritize retaining: keep migration plan and API keys note$/);
  const longFocused = buildCompactDirective('Base', 'x'.repeat(800));
  assert.ok(longFocused.length < 440);
});
