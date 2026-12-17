const assert = require('node:assert/strict');
const test = require('node:test');
const { createRecentTracker, estimate } = require('../webview-src/scripts/burn-rate.ts');

const minute = 60000;
const now = Date.UTC(2026, 9, 1, 12);
const reset = (now + 120 * minute) / 1000;
const reading = (remaining, at = now, resetsAt = reset) => ({ remaining, observedAtMs: at, resetsAt, windowMinutes: 300 });

test('same-pool parallel spend shortens the ETA on the first measured drop', () => {
  const track = createRecentTracker();
  track('codex:a:primary', reading(80), now);
  const at = now + 3 * minute;
  const q = reading(76, at);
  const updated = track('codex:a:primary', q, at);
  assert.equal(updated.remaining, 76);
  assert.equal(estimate(updated, at).perHour, 60);
  assert.ok(estimate(updated, at).minutesLeft < estimate(q, at).minutesLeft);
  assert.equal(estimate(updated, at + 3 * minute).perHour, estimate(q, at + 3 * minute).perHour);
});

test('same samples, late reads, stale reads and a rounded one-point drop cannot accelerate', () => {
  const track = createRecentTracker();
  const key = 'codex:a:primary';
  const first = reading(80);
  const at = now + 2 * minute;
  track(key, first, now);
  assert.equal(track(key, first, at).recentBurn, undefined);
  assert.equal(track(key, reading(79, at), at).recentBurn, undefined);
  assert.equal(track(key, reading(72, at - 1), at).recentBurn, undefined);
  assert.equal(track(key, reading(72, at), at).recentBurn, undefined);
  assert.equal(track(key, reading(60, at + 1), at + 4 * minute).recentBurn, undefined);
});

test('never mix accounts, buckets, reset windows, or readings across a credit', () => {
  const track = createRecentTracker();
  const key = 'codex:a:primary';
  const at = now + 3 * minute;
  track(key, reading(80), now);
  for (const other of ['codex:b:primary', 'codex:a:secondary']) {
    assert.equal(track(other, reading(45, at), at).recentBurn, undefined);
  }
  assert.equal(track(key, reading(90, at), at).recentBurn, undefined);
  assert.equal(track(key, reading(89, at + minute), at + minute).recentBurn, undefined);
  assert.equal(track(key, reading(45, at + 2 * minute, reset + 60), at + 2 * minute).recentBurn, undefined);
});

test('no estimated spend on starts without a real quota observation', () => {
  const track = createRecentTracker();
  const key = 'codex:a:primary';
  const q = reading(80);
  track(key, q, now);
  for (let i = 1; i < 10; i++) {
    assert.deepEqual(track(key, q, now + i * 5000), q);
    assert.equal(estimate(track(key, q, now + i * 5000), now + i * 5000).resetsFirst, true);
  }
});
