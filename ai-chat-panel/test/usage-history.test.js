'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  extractChatRecords,
  summarizeRecords,
  UsageHistoryAggregator,
} = require('../lib/usage-history.js');

test('extractChatRecords splits input, output, cacheRead/cacheWrite and deduplicates Gemini running totals', () => {
  const now = Date.parse('2026-12-08T00:00:00Z');
  const chat = {
    id: 'c-1',
    workContext: { category: 'frontend' },
    messages: [
      {
        role: 'assistant',
        agent: 'claude',
        model: 'claude-opus-5-5-high',
        at: '2026-12-07T10:00:00Z',
        usage: { fresh: 100_000, cachedInput: 900_000, cacheWrite: 50_000, output: 20_000 },
      },
      // Antigravity/Gemini cumulative totals: reply 2 should only count the delta over reply 1!
      {
        role: 'assistant',
        agent: 'gemini',
        model: 'gemini-4-neon-high',
        at: '2026-12-07T11:00:00Z',
        usage: { fresh: 50_000, cachedInput: 400_000, cacheWrite: 0, output: 10_000 },
      },
      {
        role: 'assistant',
        agent: 'gemini',
        model: 'gemini-4-neon-high',
        at: '2026-12-07T11:05:00Z',
        usage: { fresh: 80_000, cachedInput: 700_000, cacheWrite: 0, output: 15_000 },
      },
    ],
  };

  const recs = extractChatRecords(chat, {}, now);
  assert.equal(recs.length, 3);
  assert.equal(recs[0].componentId, 'frontend');
  assert.equal(recs[0].componentLabel, 'Interface');
  assert.equal(recs[0].input, 100_000);
  assert.equal(recs[0].output, 20_000);
  assert.equal(recs[0].cache, 950_000);
  assert.equal(recs[0].total, 1_070_000);
  assert.ok(recs[0].usd > 0, 'claude turn priced');
  assert.ok(recs[0].cacheSavingsUsd > 0, 'cache savings computed for cachedInput');

  // Gemini turn 2 must be delta only: fresh 30k, cachedInput 300k, output 5k
  assert.equal(recs[2].input, 30_000);
  assert.equal(recs[2].cacheRead, 300_000);
  assert.equal(recs[2].output, 5_000);
});

test('summarizeRecords filters 7d/30d/all ranges, groups by provider/model/component, and separates paid API spend', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  const chats = [
    {
      id: 'c-ui',
      workContext: { category: 'design' },
      messages: [
        { role: 'assistant', agent: 'claude', model: 'claude-sonnet-5-5-high', at: '2026-12-07T12:00:00Z', usage: { fresh: 40_000, cachedInput: 500_000, cacheWrite: 10_000, output: 15_000 } },
      ],
    },
    {
      id: 'c-be',
      workContext: { category: 'backend' },
      messages: [
        { role: 'assistant', agent: 'codex', model: 'gpt-6.2-sol-high', at: '2026-11-25T12:00:00Z', usage: { fresh: 80_000, cachedInput: 1_200_000, cacheWrite: 0, output: 30_000 } },
      ],
    },
    {
      id: 'c-old',
      workContext: { category: 'research' },
      messages: [
        { role: 'assistant', agent: 'gemini', model: 'gemini-4-neon-high', at: '2026-09-10T12:00:00Z', usage: { fresh: 20_000, cachedInput: 200_000, cacheWrite: 0, output: 8_000 }, apiCost: { billing: 'apiKey' } },
      ],
    },
  ];
  const allRecs = chats.flatMap((c) => extractChatRecords(c, {}, now));

  const s7 = summarizeRecords(allRecs, { range: '7d', now });
  assert.equal(s7.totals.turns, 1);
  assert.equal(s7.series.length, 7);
  assert.equal(s7.byComponent[0].label, 'Visual design');

  const s30 = summarizeRecords(allRecs, { range: '30d', now });
  assert.equal(s30.totals.turns, 2);
  assert.equal(s30.series.length, 30);
  assert.equal(s30.byProvider.length, 2);

  const sAll = summarizeRecords(allRecs, { range: 'all', now });
  assert.equal(sAll.totals.turns, 3);
  assert.equal(sAll.totals.chats, 3);
  assert.equal(sAll.bucketUnit, 'month');
  assert.ok(sAll.totals.apiKeyUsd > 0, 'tracks paid API key spend separately');
  assert.ok(sAll.totals.subscriptionUsd > 0, 'tracks subscription equivalent value');
  assert.deepEqual(
    sAll.byComponent.map((c) => c.label).sort(),
    ['Backend', 'Research', 'Visual design'],
  );
});

test('UsageHistoryAggregator caches unchanged chats by stamp and refreshes when a chat updates', () => {
  let loads = 0;
  const backing = new Map([
    ['c1', { id: 'c1', updatedAt: '2026-12-07T10:00:00Z', workContext: { category: 'testing' }, messages: [{ role: 'assistant', agent: 'claude', model: 'claude-opus-5-5-high', at: '2026-12-07T10:00:00Z', usage: { fresh: 10_000, cachedInput: 100_000, cacheWrite: 0, output: 5_000 } }] }],
  ]);
  const chatStore = {
    list: () => [...backing.values()].map((c) => ({ id: c.id, updatedAt: c.updatedAt, messageCount: c.messages.length, workContext: c.workContext })),
    load: (id) => { loads += 1; return backing.get(id) || null; },
  };
  const agg = new UsageHistoryAggregator();
  const r1 = agg.computeFromStore({ chatStore, range: '30d', now: Date.parse('2026-12-08T00:00:00Z') });
  assert.equal(loads, 1);
  assert.equal(r1.totals.turns, 1);

  const r2 = agg.computeFromStore({ chatStore, range: '7d', now: Date.parse('2026-12-08T00:00:00Z') });
  assert.equal(loads, 1, 'range toggle reuses cached chat records without disk reload');
  assert.equal(r2.totals.turns, 1);

  backing.get('c1').updatedAt = '2026-12-07T12:00:00Z';
  backing.get('c1').messages.push({ role: 'assistant', agent: 'claude', model: 'claude-opus-5-5-high', at: '2026-12-07T12:00:00Z', usage: { fresh: 20_000, cachedInput: 200_000, cacheWrite: 0, output: 8_000 } });
  const r3 = agg.computeFromStore({ chatStore, range: '30d', now: Date.parse('2026-12-08T00:00:00Z') });
  assert.equal(loads, 2, 'updated chat invalidates cache entry');
  assert.equal(r3.totals.turns, 2);
});

test('UsageHistoryAggregator.computeFromStoreAsync loads asynchronously, skips bad chats, and honors cancellation', async () => {
  let asyncLoads = 0;
  const backing = new Map([
    ['c1', { id: 'c1', updatedAt: '2026-12-07T10:00:00Z', workContext: { category: 'testing' }, messages: [{ role: 'assistant', agent: 'claude', model: 'claude-opus-5-5-high', at: '2026-12-07T10:00:00Z', usage: { fresh: 10_000, cachedInput: 100_000, cacheWrite: 0, output: 5_000 } }] }],
    ['c2', { id: 'c2', updatedAt: '2026-12-07T11:00:00Z', workContext: { category: 'testing' }, messages: [{ role: 'assistant', agent: 'codex', model: 'gpt-5.4', at: '2026-12-07T11:00:00Z', usage: { fresh: 5_000, cachedInput: 50_000, cacheWrite: 0, output: 2_000 } }] }],
  ]);
  const chatStore = {
    list: () => [
      { id: 'c1', updatedAt: '2026-12-07T10:00:00Z', messageCount: 1, workContext: { category: 'testing' } },
      { id: 'broken', updatedAt: '2026-12-07T10:30:00Z', messageCount: 1 },
      { id: 'c2', updatedAt: '2026-12-07T11:00:00Z', messageCount: 1, workContext: { category: 'testing' } },
    ],
    loadAsync: async (id) => {
      asyncLoads += 1;
      if (id === 'broken') throw new Error('corrupt');
      return backing.get(id) || null;
    },
  };
  const agg = new UsageHistoryAggregator();
  const res = await agg.computeFromStoreAsync({ chatStore, range: '30d', now: Date.parse('2026-12-08T00:00:00Z') });
  assert.equal(asyncLoads, 3);
  assert.equal(res.totals.turns, 2);

  let cancelled = false;
  const aborted = await agg.computeFromStoreAsync({
    chatStore,
    range: '30d',
    now: Date.parse('2026-12-08T00:00:00Z'),
    isCancelled: () => { const prev = cancelled; cancelled = true; return prev; },
  });
  assert.equal(aborted, null);
});
