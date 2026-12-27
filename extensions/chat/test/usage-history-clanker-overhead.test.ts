'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  countTokensExact,
  readPromptInjectionsSnapshot,
  measureTurnClankerOverhead,
} = require('../lib/prompt-injections.ts');
const {
  extractChatRecords,
  peakPromptPreview,
  summarizeRecords,
  UsageHistoryAggregator,
} = require('../lib/usage-history.ts');

const makeGet = (values: Record<string, unknown> = {}) =>
  <T>(key: string, fallback: T): T =>
    Object.prototype.hasOwnProperty.call(values, key) ? (values[key] as T) : fallback;

test('countTokensExact: deterministic BPE-grade counting on prose and JSON schemas', () => {
  assert.equal(countTokensExact(''), 0);
  assert.equal(countTokensExact('   \n\t  '), 0);
  const prose = countTokensExact('You are running in Clanker Controller. Reference modified files by path.');
  assert.ok(prose >= 12 && prose <= 20, `expected realistic prose count, got ${prose}`);
  const json = countTokensExact('{"type":"compare","columns":[{"label":"A","highlight":true},{"label":"B"}]}');
  assert.ok(json >= 18 && json <= 40, `expected realistic JSON count, got ${json}`);
  assert.equal(countTokensExact('{"type":"compare","columns":[{"label":"A","highlight":true},{"label":"B"}]}'), json);
});

test('measureTurnClankerOverhead: exact per-provider MCP attachment and pureAgentDefaults zeroing', () => {
  const snap = readPromptInjectionsSnapshot({
    get: makeGet({}),
    skillPath: '/ext/skills/clanker-controller/SKILL.md',
    defaultSettingsHint: 'Clanker settings: /session/clanker-settings.json',
    defaultPreviewHint: 'Clanker 2D/3D preview: run clanker-preview',
  });

  const claudeFresh = measureTurnClankerOverhead({
    snapshot: snap,
    agent: 'claude',
    freshSession: true,
    generativeUiParts: [snap.capabilitiesDefault, snap.visualCueDefault],
    reactionsEnabled: true,
  });
  const codexResumed = measureTurnClankerOverhead({
    snapshot: snap,
    agent: 'codex',
    freshSession: false,
    generativeUiParts: [snap.visualCueDefault],
    reactionsEnabled: true,
  });
  const grokTurn = measureTurnClankerOverhead({
    snapshot: snap,
    agent: 'grok',
    freshSession: false,
    generativeUiParts: [snap.visualCueDefault],
    reactionsEnabled: true,
  });

  assert.equal(claudeFresh.mcpAttached, true);
  assert.equal(codexResumed.mcpAttached, true);
  assert.equal(grokTurn.mcpAttached, false);
  assert.equal(grokTurn.mcpTokens, 0);
  assert.ok(claudeFresh.bySource.mcpCore > codexResumed.bySource.mcpCore, 'Claude includes clanker_present tool');
  assert.equal(
    claudeFresh.bySource.mcpCore - codexResumed.bySource.mcpCore,
    snap.mcpBudget.presentTokens,
    'exact difference is PRESENT_TOOL schema tokens',
  );
  assert.equal(claudeFresh.bySource.mcpReact, snap.mcpBudget.reactTokens);
  assert.equal(claudeFresh.totalTokens, claudeFresh.textTokens + claudeFresh.mcpTokens);

  const pureSnap = readPromptInjectionsSnapshot({
    get: makeGet({ pureAgentDefaults: true }),
    skillPath: '/ext/skills/clanker-controller/SKILL.md',
    defaultSettingsHint: 'Clanker settings: /session/clanker-settings.json',
    defaultPreviewHint: 'Clanker 2D/3D preview: run clanker-preview',
  });
  const pureTurn = measureTurnClankerOverhead({
    snapshot: pureSnap,
    agent: 'claude',
    freshSession: true,
    generativeUiParts: [snap.capabilitiesDefault],
    reactionsEnabled: true,
  });
  assert.equal(pureTurn.pure, true);
  assert.equal(pureTurn.totalTokens, 0);
  assert.equal(pureTurn.mcpAttached, false);
});

test('usage-history aggregates exact clankerOverhead with cache-aware USD pricing and separates untracked turns', () => {
  const now = Date.parse('2026-12-25T14:00:00Z');
  const chat = {
    id: 'chat-ov-1',
    agent: 'claude',
    modelId: 'claude-sonnet-4-6',
    projectId: 'p1',
    messages: [
      {
        role: 'assistant',
        agent: 'claude',
        model: 'claude-sonnet-4-6',
        at: new Date(now - 60_000).toISOString(),
        usage: { fresh: 2000, cachedInput: 0, cacheWrite: 0, output: 500 },
        clankerOverhead: {
          v: 1,
          pure: false,
          fresh: true,
          mcpAttached: true,
          textTokens: 900,
          mcpTokens: 2600,
          totalTokens: 3500,
          textChars: 3400,
          mcpChars: 10000,
          bySource: {
            systemPrompt: 65,
            generativeUi: 700,
            settingsHint: 50,
            previewHint: 85,
            reactions: 0,
            mcpCore: 2400,
            mcpReact: 200,
          },
        },
      },
      {
        role: 'assistant',
        agent: 'claude',
        model: 'claude-sonnet-4-6',
        at: new Date(now - 30_000).toISOString(),
        usage: { fresh: 1000, cachedInput: 20000, cacheWrite: 0, output: 500 },
        clankerOverhead: {
          v: 1,
          pure: false,
          fresh: false,
          mcpAttached: true,
          textTokens: 300,
          mcpTokens: 2600,
          totalTokens: 2900,
          textChars: 1100,
          mcpChars: 10000,
          bySource: {
            systemPrompt: 65,
            generativeUi: 100,
            settingsHint: 50,
            previewHint: 85,
            reactions: 0,
            mcpCore: 2400,
            mcpReact: 200,
          },
        },
      },
      {
        role: 'assistant',
        agent: 'claude',
        model: 'claude-sonnet-4-6',
        at: new Date(now - 10_000).toISOString(),
        usage: { fresh: 500, cachedInput: 5000, cacheWrite: 0, output: 200 },
      },
    ],
  };

  const records = extractChatRecords(chat, {}, now);
  const summary = summarizeRecords(records, { range: '7d', now });
  const ov = summary.clankerOverhead;

  assert.equal(ov.trackedTurns, 2);
  assert.equal(ov.untrackedTurns, 1);
  assert.equal(ov.pureTurns, 0);
  assert.equal(ov.textTokens, 1200);
  assert.equal(ov.mcpTokens, 5200);
  assert.equal(ov.cachedMcpTokens, 2600);
  assert.equal(ov.totalTokens, 6400);
  assert.equal(ov.trackedTotalTokens, 24000);
  assert.ok(Math.abs(ov.shareOfTokens - 6400 / 24000) < 1e-9, 'shareOfTokens excludes untracked turns');
  assert.equal(ov.bySource[0].id, 'mcpCore');
  assert.equal(ov.bySource[0].tokens, 4800);
  assert.ok(ov.usd > 0);
  assert.ok(ov.mcpUsd < (5200 * 3.0) / 1e6, 'resumed cached MCP schemas use discounted cached rate');
});

test('turn stats exclude missing usage and copied runs and resolve only the latest peak locally', async () => {
  const now = Date.parse('2026-12-25T14:00:00Z');
  const at = new Date(now).toISOString();
  const reply = { role: 'assistant', at, usage: { fresh: 10, cachedInput: 90, output: 20 } };
  const chat = { id: 'one', messages: [
    { ...reply, at: new Date(now - 9 * 86400000).toISOString(), usage: { fresh: 9999 } },
    { ...reply, at: new Date(now - 1000).toISOString() },
    { role: 'user', text: 'Check the logs   password=example012345 ' + 'x'.repeat(300) },
    { role: 'tool' },
    { ...reply, historyRunId: 'original' },
    { role: 'assistant', at, apiCost: { usd: 2 } },
    { ...reply, usage: { output: 30 }, runTelemetry: { startedAt: now - 60, endedAt: now } },
  ] };
  const records = extractChatRecords(chat, {}, now);
  const fork = extractChatRecords({ id: 'two', messages: [chat.messages[4], chat.messages[6]] }, {}, now);
  const result = summarizeRecords([...records, ...fork], { range: '7d', now });
  const { count, average, peak } = result.turnStats;
  assert.equal(result.totals.turns, 4);
  assert.equal(count, 3);
  assert.equal(average, 90);
  assert.equal(peak.total, 120);
  assert.equal(peak.replyIndex, 4);
  assert.equal(peak.chatId, 'one');
  assert.ok(!JSON.stringify(result).includes('Check the logs'));
  const preview = await peakPromptPreview({ loadAsync: async (id) => id === 'one' ? chat : null }, peak);
  assert.match(preview, /^Check the logs password=/);
  assert.ok(!preview.includes('example012345'));
  assert.equal(preview.length, 241);
  assert.ok(preview.endsWith('…'));
  assert.equal(await peakPromptPreview({ load: () => chat }, { ...peak, at: now - 1 }), null);
  assert.equal(await peakPromptPreview({ load: () => null }, peak), null);
  assert.deepEqual(summarizeRecords([], { now }).turnStats, { count: 0, average: null, peak: null });
});

test('a legacy Gemini output correction does not make the entire cache the peak turn', () => {
  const records = extractChatRecords({ agent: 'gemini', messages: [
    { role: 'assistant', tokens: 130, usage: { fresh: 100, output: 40, cachedInput: 1000 } },
    { role: 'assistant', tokens: 142, usage: { fresh: 110, output: 32, cachedInput: 1010 } },
  ] });
  assert.deepEqual(records.map(r => r.total), [1130, 22]);
  assert.equal(summarizeRecords(records).turnStats.peak.replyIndex, 0);
  const parent = records.map(r => ({ ...r, chatId: 'original' }));
  const fork = records.map(r => ({ ...r, chatId: 'fork', forkedFrom: 'original' }));
  assert.equal(summarizeRecords(fork).turnStats.count, 2);
  assert.equal(summarizeRecords([...fork, ...parent]).turnStats.count, 2);
  fork[1].at++;
  assert.equal(summarizeRecords([...fork, ...parent]).turnStats.count, 3);
});

test('a daemon predating overhead or turn stats falls back to local history', async () => {
  const at = '2026-12-25T12:00:00Z';
  const chat = { id: 'c1', updatedAt: at, messages: [{ role: 'assistant', agent: 'claude', modelId: 'claude-opus-5-6', at,
    usage: { fresh: 10, cachedInput: 5000, cacheWrite: 0, output: 20 },
    clankerOverhead: { v: 1, textTokens: 516, mcpTokens: 2830, bySource: {} } }] };
  const chatStore = { dir: '/chats', list: () => [{ id: 'c1', updatedAt: at }], load: () => chat };
  const compute = (answer) => new UsageHistoryAggregator().computeFromStoreAsync({
    chatStore, now: Date.parse(at), daemonClient: { usageSummarize: async () => answer } });

  const old = await compute({ totals: { turns: 1 } });
  assert.equal(old.clankerOverhead.trackedTurns, 1);
  assert.equal(old.clankerOverhead.totalTokens, 3346);
  const preStats = await compute({ totals: { turns: 1 }, clankerOverhead: { trackedTurns: 1 } });
  assert.equal(preStats.turnStats.average, 5030);

  const current = { totals: { turns: 1 }, clankerOverhead: { trackedTurns: 1 }, turnStats: { count: 1 } };
  assert.equal(await compute(current), current, 'an up-to-date daemon is used as is');
});
