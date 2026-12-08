'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { GeminiApiKeys, covers, periodStart, periodEnd, describeBillingTransition, UNPRICED_TURN_USD } = require('../lib/gemini-api-keys');

const KEYS = ['AIzaSyA' + 'a'.repeat(32), 'AIzaSyB' + 'b'.repeat(32), 'AIzaSyC' + 'c'.repeat(32), 'AIzaSyD' + 'd'.repeat(32)];
const MONDAY = new Date(2026, 11, 7, 10, 0).getTime(); // Mon 2026-12-07 local
const NEXT_MONDAY = new Date(2026, 11, 14, 0, 5).getTime();

function fixture(clock = { t: MONDAY }) {
  let saved;
  const secrets = new Map();
  const api = { secrets: { get: async (k) => secrets.get(k), store: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } } };
  const make = () => new GeminiApiKeys({ store: { get: () => saved, set: (v) => { saved = JSON.parse(JSON.stringify(v)); } }, secrets: api.secrets, now: () => clock.t });
  return { make, secrets, clock, saved: () => saved };
}

async function four(f) {
  const pool = f.make();
  for (const [i, key] of KEYS.entries()) assert.equal((await pool.add(`Account ${i + 1}`, key)).ok, true);
  return pool;
}

test('only Gemini 4 Neon is covered', () => {
  for (const id of ['gemini-4-neon-high', 'gemini-4-neon-xhigh', 'gemini:gemini-4-neon-low']) assert.equal(covers(id), true, id);
  for (const id of ['gemini-4-carbon-high', 'gemini-4-hydrogen-high', 'claude-opus-5-5-high', '', undefined]) assert.equal(covers(id), false, String(id));
});

test('adding validates the key, rejects duplicates, and the first key switches the pool on', async () => {
  const f = fixture();
  const pool = f.make();
  assert.equal(pool.enabled, false);
  assert.match((await pool.add('x', 'not a key')).error, /AI Studio/);
  assert.equal((await pool.add('Main', KEYS[0])).ok, true);
  assert.equal(pool.enabled, true);
  assert.match((await pool.add('Again', KEYS[0])).error, /already in the pool as Main/);
  const saved = JSON.stringify(f.saved());
  assert.ok(!saved.includes(KEYS[0]), 'the key never reaches globalState');
  assert.equal([...f.secrets.values()][0], KEYS[0]);
  assert.equal(pool.snapshot().keys[0].hint, KEYS[0].slice(-4));
  const authKey = 'AQ.' + 'example_-'.repeat(5);
  assert.match((await pool.add('Incomplete', 'AQ.short')).error, /AI Studio/);
  assert.match((await pool.add('Spaces', authKey + ' extra')).error, /AI Studio/);
  const added = await pool.add('Auth', authKey);
  assert.equal(added.ok, true);
  assert.equal(f.secrets.get('geminiApiKey.' + added.id), authKey);
  assert.ok(!JSON.stringify(f.saved()).includes(authKey), 'the authorization key never reaches globalState');
});

test('four keys at $8 each: in api-first mode a Neon turn runs on the key with the most room, until each is capped', async () => {
  const f = fixture();
  const pool = await four(f);
  await pool.setPriority('api-first');
  await pool.setAutoSwitch(false);
  assert.equal(pool.snapshot().budgetUsd, 32);
  const used = [];
  for (let i = 0; i < 40; i++) {
    const plan = pool.plan('gemini-4-neon-high');
    if (!plan.use) break;
    used.push(plan.id);
    await pool.record(plan.id, 2); // $2 a turn: four turns fill one key
  }
  assert.equal(used.length, 16, 'four keys x four turns of $2');
  assert.equal(pool.snapshot().spentUsd, 32);
  assert.deepEqual(new Set(used.slice(0, 4)).size, 4, 'the first four turns spread over all four keys');
  const blocked = pool.plan('gemini-4-neon-high');
  assert.equal(blocked.use, false);
  assert.match(blocked.blocked, /reached its \$8 cap this week/);
  assert.deepEqual(pool.snapshot().keys.map((k) => k.state), ['capped', 'capped', 'capped', 'capped']);
  // With autoSwitch on (the default), a capped pool falls back to subscription with a notice instead of blocking.
  await pool.setAutoSwitch(true);
  const switched = pool.plan('gemini-4-neon-high');
  assert.equal(switched.use, false);
  assert.equal(switched.blocked, undefined);
  assert.match(switched.fallbackNotice, /Switched to Antigravity subscription/);
});

test('priority modes: auto & subscription-first drain subscription to 0% before spilling to API; api-first drains API first', async () => {
  const f = fixture();
  const pool = await four(f);
  assert.equal(pool.priority, 'auto', 'auto (save API budget) is the default');
  assert.equal(pool.autoSwitch, true, 'automatic switching is the default');

  // Auto mode: stays on Antigravity subscription all the way down to 1% so 5h quota is never stranded; spills at 0%.
  assert.equal(pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 60 } } }).use, false);
  assert.equal(pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 15 } } }).use, false);
  assert.equal(pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 10 } } }).use, false);
  assert.equal(pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 1 } } }).use, false);
  const zeroSpill = pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 0 } } });
  assert.equal(zeroSpill.use, true);
  assert.match(zeroSpill.switchNotice, /subscription quota reached/);

  // Subscription-first mode: stays on subscription even at 1%, only spills at 0%.
  assert.equal((await pool.act({ op: 'priority', priority: 'subscription-first' })).ok, true);
  assert.equal(pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 1 } } }).use, false);
  const subZero = pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 0 } } });
  assert.equal(subZero.use, true);
  assert.match(subZero.switchNotice, /subscription quota reached/);

  // Auto-switch off prevents spilling from subscription to API.
  await pool.act({ op: 'autoSwitch', on: false });
  assert.equal(pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 0 } } }).use, false);
  assert.equal(pool.hasAvailableBudget('gemini-4-neon-high', { source: 'manual' }), false);

  // Turning autoSwitch + allowAutomation back on exposes budget to Auto-Routing.
  await pool.act({ op: 'autoSwitch', on: true });
  await pool.act({ op: 'allowAutomation', on: true });
  assert.equal(pool.hasAvailableBudget('gemini-4-neon-high', { source: 'auto' }), true);
  assert.equal(pool.budgetRemainingPct('gemini-4-neon-high', { source: 'auto' }), 100);
});

test('a key over 70% warns, and a model that is not Neon never uses or is blocked by the pool', async () => {
  const f = fixture();
  const pool = await four(f);
  const id = pool.snapshot().keys[0].id;
  await pool.record(id, 5.7);
  assert.equal(pool.snapshot().keys[0].state, 'warn');
  assert.deepEqual(pool.plan('gemini-4-carbon-high'), { use: false });
  for (const k of pool.snapshot().keys) await pool.record(k.id, 8);
  assert.deepEqual(pool.plan('gemini-4-carbon-high'), { use: false }, 'a capped pool does not block other models');
});

test('turned off, or with no keys, nothing changes', async () => {
  const f = fixture();
  const pool = await four(f);
  await pool.setEnabled(false);
  assert.deepEqual(pool.plan('gemini-4-neon-high'), { use: false });
  const empty = fixture().make();
  await empty.setEnabled(true);
  assert.equal(empty.enabled, false, 'cannot be on without a key');
});

test('the ledger resets on Monday and per month when chosen', async () => {
  const f = fixture();
  const pool = await four(f);
  const id = pool.snapshot().keys[0].id;
  await pool.record(id, 8);
  assert.equal(pool.remaining(id), 0);
  f.clock.t = NEXT_MONDAY;
  assert.equal(pool.remaining(id), 8, 'a new week starts empty');
  assert.equal(pool.snapshot().spentUsd, 0);
  assert.equal(periodStart('week', MONDAY).getDay(), 1);
  assert.equal(periodEnd('week', MONDAY).getTime() - periodStart('week', MONDAY).getTime() > 6.9 * 864e5, true);
  assert.equal(periodStart('month', MONDAY).getDate(), 1);
  await pool.setPeriod('month');
  assert.equal(pool.snapshot().period, 'month');
});

test('a turn with no usable usage is charged at a typical turn, so a key never goes uncounted', async () => {
  const f = fixture();
  const pool = await four(f);
  const id = pool.snapshot().keys[0].id;
  await pool.record(id, null);
  const row = pool.snapshot().keys[0];
  assert.equal(row.spentUsd, UNPRICED_TURN_USD);
  assert.equal(row.estimated, 1);
});

test('caps, labels and removal; state survives a restart and a lost keychain entry drops the key', async () => {
  const f = fixture();
  const pool = await four(f);
  assert.equal((await pool.act({ op: 'cap', usd: 'abc' })).ok, false);
  assert.equal((await pool.act({ op: 'cap', usd: '10' })).ok, true);
  assert.equal(pool.snapshot().capUsd, 10);
  const [first, second] = pool.snapshot().keys;
  await pool.record(first.id, 3);
  assert.equal(await pool.rename(second.id, 'Work'), true);
  const again = await f.make().load();
  assert.equal(again.snapshot().keys.length, 4);
  assert.equal(again.snapshot().keys[0].spentUsd, 3);
  assert.equal(again.snapshot().keys[1].label, 'Work');
  assert.equal(again.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 0 } } }).use, true);
  f.secrets.delete(`geminiApiKey.${second.id}`);
  const lost = await f.make().load();
  assert.equal(lost.snapshot().keys.length, 3, 'a key whose secret is gone is dropped');
  assert.equal(await lost.remove(first.id), true);
  assert.equal(lost.snapshot().keys.length, 2);
  assert.ok(![...f.secrets.keys()].includes(`geminiApiKey.${first.id}`));
});

test('describeBillingTransition emits once per actual route change and stays quiet when route is unchanged', () => {
  const sub = { mode: 'subscription' };
  const apiA = { mode: 'api', keyId: 'k1', hint: 'nTBQ', label: 'Primary' };
  const apiB = { mode: 'api', keyId: 'k2', hint: '9xYz', label: 'Backup' };

  assert.equal(describeBillingTransition(null, sub), null, 'normal start on CLI emits no divider');
  assert.equal(describeBillingTransition(sub, sub), null, 'staying on CLI emits no divider');

  const toApi = describeBillingTransition(sub, apiA, { reason: 'Quota reached' });
  assert.deepEqual(toApi, {
    from: { mode: 'subscription', label: 'Antigravity CLI' },
    to: { mode: 'api', label: 'Gemini API', hint: 'nTBQ' },
    reason: 'Quota reached',
  });

  assert.equal(describeBillingTransition(apiA, apiA, { reason: 'Quota reached' }), null, 'subsequent prompt on same API key emits no divider');

  const keySwap = describeBillingTransition(apiA, apiB, { reason: 'Key cap reached' });
  assert.equal(keySwap.from.hint, 'nTBQ');
  assert.equal(keySwap.to.hint, '9xYz');
  assert.equal(keySwap.reason, 'Key cap reached');

  const backToCli = describeBillingTransition(apiB, sub, { reason: 'Usage reset' });
  assert.deepEqual(backToCli, {
    from: { mode: 'api', label: 'Gemini API', hint: '9xYz' },
    to: { mode: 'subscription', label: 'Antigravity CLI' },
    reason: 'Usage reset',
  });
});

test('refresh() reconciles live in-flight spend, clears expired cooldowns, merges store updates, and stamps checkedAt', async () => {
  const f = fixture();
  let changeCount = 0;
  const pool = new GeminiApiKeys({
    store: { get: () => f.saved(), set: (v) => { /* replaced below */ void v; } },
    secrets: { get: async (k) => f.secrets.get(k), store: async (k, v) => { f.secrets.set(k, v); }, delete: async (k) => { f.secrets.delete(k); } },
    now: () => f.clock.t,
    onChange: () => { changeCount += 1; },
  });
  let backing;
  pool.store = { get: () => backing, set: (v) => { backing = JSON.parse(JSON.stringify(v)); } };
  await pool.add('Primary', KEYS[0]);
  await pool.add('Backup', KEYS[1]);
  const [first, second] = pool.snapshot().keys;

  // Cooldown that expires before refresh should clear during refresh().
  await pool.markExhausted(first.id, { cooldownMs: 60_000, reason: '429' });
  assert.equal(pool.snapshot().keys[0].state, 'capped');

  // Another window recorded $1.25 on Backup in shared storage.
  backing.ledger[second.id] = { since: pool.since(), usd: 1.25, turns: 1, estimated: 0 };

  // Advance clock past cooldown expiry and simulate a live in-flight turn discovered on refresh.
  f.clock.t += 120_000;
  let pricesRefreshed = false;
  pool.reserve(first.id, 'live-turn-1', 0);
  const beforeChanges = changeCount;
  const res = await pool.act(
    { op: 'refresh' },
    {
      refreshPrices: async () => { pricesRefreshed = true; },
      syncActive: () => { pool.updateInflight('live-turn-1', 2.4); },
    },
  );
  assert.equal(res.ok, true);
  assert.equal(pricesRefreshed, true);
  assert.equal(res.checkedAt, f.clock.t);
  assert.ok(changeCount > beforeChanges, 'refresh notifies listeners');

  const snap = pool.snapshot();
  assert.equal(snap.checkedAt, f.clock.t);
  assert.equal(snap.keys[0].state, 'ok', 'expired cooldown cleared on refresh');
  assert.equal(snap.keys[0].spentUsd, 2.4, 'live in-flight spend included in snapshot');
  assert.equal(snap.keys[0].inflightUsd, 2.4);
  assert.equal(snap.keys[0].remainingUsd, 5.6);
  assert.equal(snap.keys[1].spentUsd, 1.25, 'merged higher spend from shared store');
  assert.equal(snap.spentUsd, 3.65);
  assert.equal(snap.inflightUsd, 2.4);
});
