'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCodexLive, readCodexLiveUsage, resetCodexLiveCache } = require('../lib/codex-live-usage.js');
const { ResetCredits, dueAlerts } = require('../lib/reset-credits.js');
const { getQuotas } = require('../lib/quota-sources.js');
const { shapeQuotas } = require('../lib/quota-bridge.js');

const NOW = Date.parse('2026-11-28T12:00:00Z');
const sec = (ms) => Math.floor(ms / 1000);
const DAY = 86_400_000;

const reply = (overrides = {}) => ({
  rateLimits: {
    primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: sec(NOW + 5 * 3_600_000) },
    secondary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: sec(NOW + 7 * DAY) },
    planType: 'plus',
  },
  rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'c1', title: 'Reset', status: 'available', grantedAt: sec(NOW - DAY), expiresAt: sec(NOW + 10 * DAY), resetType: 'codexRateLimits' }] },
  ...overrides,
});

const memory = () => { let state; return { get: () => state, set: (value) => { state = value; } }; };

test('a live Codex reply becomes the window shape the gauges use, plus its reset credits', () => {
  const live = parseCodexLive(reply(), NOW);
  assert.equal(live.remaining, 100);
  assert.equal(live.secondary.windowMinutes, 10080);
  assert.equal(live.observedAtMs, NOW);
  assert.deepEqual(live.resetCredits.map((credit) => [credit.id, credit.expiresAt]), [['c1', sec(NOW + 10 * DAY)]]);
});

test('a reply without credit details still lists one row per credit; redeemed ones are skipped', () => {
  assert.equal(parseCodexLive(reply({ rateLimitResetCredits: { availableCount: 2 } }), NOW).resetCredits.length, 2);
  const redeemed = { availableCount: 0, credits: [{ id: 'x', status: 'redeemed', grantedAt: 1, resetType: 'codexRateLimits' }] };
  assert.deepEqual(parseCodexLive(reply({ rateLimitResetCredits: redeemed }), NOW).resetCredits, []);
  assert.equal(parseCodexLive(reply({ rateLimitResetCredits: null }), NOW).resetCredits, null);
  assert.equal(parseCodexLive({ rateLimits: {} }, NOW), null);
});

test('a dry window is re-read after ten seconds, a healthy one only after a minute, a failure after five', async () => {
  resetCodexLiveCache();
  let calls = 0;
  const dry = reply({ rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: sec(NOW + 3_600_000) } } });
  const read = async ({ now }) => { calls += 1; return parseCodexLive(dry, now); };
  await readCodexLiveUsage({ read, now: NOW });
  await readCodexLiveUsage({ read, now: NOW + 5_000 });
  assert.equal(calls, 1);
  await readCodexLiveUsage({ read, now: NOW + 11_000 });
  assert.equal(calls, 2);
  resetCodexLiveCache();
  const failing = async () => { calls += 1; throw new Error('no codex'); };
  assert.equal(await readCodexLiveUsage({ read: failing, now: NOW }), null);
  await readCodexLiveUsage({ read: failing, now: NOW + 60_000 });
  assert.equal(calls, 3);
  resetCodexLiveCache();
});

test('after a reset redeemed elsewhere, the live reading replaces the older log reading', async () => {
  const live = parseCodexLive(reply(), Date.now());
  const quotas = await getQuotas({
    readAntigravity: async () => ({}), readCopilot: async () => null, readCodexLive: async () => live,
  });
  assert.equal(quotas.codex.remaining, 100);
  assert.equal(quotas.codex.secondary.remaining, 100);
  assert.deepEqual(quotas.resetCredits.codex.map((credit) => credit.id), ['c1']);
  assert.deepEqual(shapeQuotas(quotas).resetCredits.codex.length, 1);
});

test('the store keeps synced credits, drops redeemed and expired ones, and only removes manual entries', () => {
  let now = NOW;
  const credits = new ResetCredits({ store: memory(), now: () => now });
  const [first] = parseCodexLive(reply(), NOW).resetCredits;
  assert.equal(credits.sync('codex', [first]), true);
  assert.equal(credits.sync('codex', [first]), false, 'an unchanged reading writes nothing');
  assert.equal(credits.sync('codex', null), false);
  assert.equal(credits.list().length, 1, 'no reading keeps what was stored');
  const manual = credits.addManual({ provider: 'groq', title: '', expiresAt: sec(NOW + DAY) });
  assert.equal(manual.title, 'Groq usage reset');
  assert.deepEqual(credits.list().map((credit) => credit.provider), ['groq', 'codex'], 'soonest expiry first');
  assert.equal(credits.remove(first.id), false);
  assert.equal(credits.remove(manual.id), true);
  credits.sync('codex', []);
  assert.deepEqual(credits.list(), []);
  credits.addManual({ provider: 'claude', expiresAt: sec(NOW + DAY) });
  now = NOW + 2 * DAY;
  assert.deepEqual(credits.list(), [], 'expired');
});

test('alerts: expiry within two days, and a nearly spent week with three or more days left; each once', () => {
  let now = NOW;
  const credits = new ResetCredits({ store: memory(), now: () => now });
  credits.sync('codex', [{ id: 'a', title: 'r', expiresAt: sec(NOW + 3 * DAY) }]);
  credits.addManual({ provider: 'claude', expiresAt: sec(NOW + DAY) });
  const week = (remaining, days) => ({ remaining, resetsAt: sec(NOW + days * DAY) });
  const quotas = { codex: { secondary: week(8, 4) }, claudeWeekly: week(50, 4) };
  const first = credits.takeAlerts(quotas);
  assert.deepEqual(first.map((alert) => alert.kind).sort(), ['expiring', 'weekly-low']);
  assert.match(first.find((alert) => alert.kind === 'expiring').text, /Claude usage reset expires in 1 day/);
  assert.match(first.find((alert) => alert.kind === 'weekly-low').text, /Codex weekly usage is nearly spent \(8% left\) with 4 days/);
  assert.deepEqual(credits.takeAlerts(quotas), [], 'nothing repeats');
  now = NOW + DAY + 3_600_000; // the Codex credit now has under two days left
  assert.deepEqual(credits.takeAlerts(quotas).map((alert) => alert.provider), ['codex']);
});

test('no low-week alert without a reset in hand, with under three days left, or with no expiry date to warn about', () => {
  const credit = { id: 'a', provider: 'codex', expiresAt: null };
  const week = (remaining, days) => ({ codex: { secondary: { remaining, resetsAt: sec(NOW + days * DAY) } } });
  assert.equal(dueAlerts({ credits: [], quotas: week(2, 5), now: NOW }).length, 0);
  assert.equal(dueAlerts({ credits: [credit], quotas: week(2, 2), now: NOW }).length, 0);
  assert.equal(dueAlerts({ credits: [credit], quotas: week(30, 5), now: NOW }).length, 0);
  assert.equal(dueAlerts({ credits: [credit], quotas: week(2, 5), now: NOW }).length, 1);
});

test('Antigravity banked resets: one row per remaining count; none held (the field is absent) is an empty list', () => {
  const { parseAntigravityResets } = require('../lib/quota-sources.js');
  const expireTime = new Date(NOW + 5 * DAY).toISOString();
  const rows = parseAntigravityResets({ response: { groups: [], bankedResets: [{ resetId: 'r1', displayLabel: 'Weekly reset', expireTime, remainingCount: 2, claimable: true }] } });
  assert.deepEqual(rows.map((row) => [row.id, row.title, row.expiresAt]), [['r1#0', 'Weekly reset', sec(NOW + 5 * DAY)], ['r1#1', 'Weekly reset', sec(NOW + 5 * DAY)]]);
  assert.deepEqual(parseAntigravityResets({ response: { groups: [] } }), [], 'no resets held');
  assert.equal(parseAntigravityResets(null), null, 'no reading');
});

test('the nearly-spent-week alert for Antigravity follows its emptiest weekly pool', () => {
  const credit = { id: 'a', provider: 'antigravity', expiresAt: null };
  const quotas = { gemini: { secondary: { remaining: 60, resetsAt: sec(NOW + 5 * DAY) } }, antigravityClaudeGpt: { secondary: { remaining: 4, resetsAt: sec(NOW + 5 * DAY) } } };
  assert.match(dueAlerts({ credits: [credit], quotas, now: NOW })[0].text, /Antigravity weekly usage is nearly spent \(4% left\)/);
});
