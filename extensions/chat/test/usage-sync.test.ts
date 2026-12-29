'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { extractChatRecords, summarizeRecords, compactUsageForSync, mergeMachineUsage } = require('../lib/usage-history.ts');
const { syncMachineUsage, readCachedMachines } = require('../lib/usage-sync.ts');

test('extractChatRecords ignores synced elsewhere messages to prevent cross-machine double counting', () => {
  const now = Date.parse('2026-12-29T02:00:00Z');
  const chat = {
    id: 'c1',
    projectId: 'p1',
    messages: [
      {
        role: 'assistant',
        agent: 'claude',
        modelId: 'claude-sonnet-4-5',
        at: '2026-12-29T01:00:00Z',
        usage: { fresh: 1000, cachedInput: 4000, cacheWrite: 0, output: 500 },
      },
      {
        role: 'assistant',
        agent: 'claude',
        modelId: 'claude-sonnet-4-5',
        at: '2026-12-29T01:05:00Z',
        elsewhere: { device: 'dev-laptop', computer: 'laptop-1' },
        usage: { fresh: 9999, cachedInput: 9999, cacheWrite: 0, output: 9999 },
      },
    ],
  };
  const records = extractChatRecords(chat, {}, now);
  assert.equal(records.length, 1);
  assert.equal(records[0].total, 5500);
});

test('mergeMachineUsage combines local + remote machines and computes exact per-machine token breakdown', () => {
  const now = Date.parse('2026-12-29T02:00:00Z');
  const localRecords = extractChatRecords({
    id: 'c-win',
    projectId: 'p1',
    messages: [{
      role: 'assistant',
      agent: 'claude',
      modelId: 'claude-sonnet-4-5',
      at: '2026-12-29T01:00:00Z',
      usage: { fresh: 2000, cachedInput: 6000, cacheWrite: 0, output: 1000 },
    }],
  }, {}, now);
  const remoteRecords = extractChatRecords({
    id: 'c-lin',
    projectId: 'p1',
    messages: [{
      role: 'assistant',
      agent: 'codex',
      modelId: 'gpt-5-codex',
      at: '2026-12-29T01:30:00Z',
      usage: { fresh: 5000, cachedInput: 15000, cacheWrite: 0, output: 1000 },
    }],
  }, {}, now);

  const localSummary = summarizeRecords(localRecords, { range: '30d', now, projects: [{ id: 'p1', name: 'Clanker Controller' }] });
  const remoteSummary = summarizeRecords(remoteRecords, { range: '30d', now, projects: [{ id: 'p1', name: 'Clanker Controller' }] });

  const merged = mergeMachineUsage(
    localSummary,
    [
      {
        computer: 'laptop-1',
        device: 'dev-laptop',
        platform: 'linux',
        updatedAt: now,
        payload: { version: 1, ranges: { '30d': compactUsageForSync(remoteSummary) } },
      },
      // Duplicate of local computer must be ignored (no double counting).
      {
        computer: 'win-1',
        device: 'Dev-Desktop',
        platform: 'win32',
        updatedAt: now,
        payload: { version: 1, ranges: { '30d': compactUsageForSync(localSummary) } },
      },
    ],
    {
      localMachine: { computer: 'win-1', device: 'Dev-Desktop', platform: 'win32' },
      range: '30d',
      projects: [{ id: 'p1', name: 'Clanker Controller' }],
      syncEnabled: true,
    },
  );

  assert.equal(merged.totals.total, 30000);
  assert.equal(merged.totals.turns, 2);
  assert.equal(merged.syncInfo.machineCount, 2);
  assert.equal(merged.byMachine.length, 2);
  assert.equal(merged.byMachine[0].device, 'dev-laptop');
  assert.equal(merged.byMachine[0].total, 21000);
  assert.ok(Math.abs(merged.byMachine[0].share - 0.7) < 1e-6);
  assert.equal(merged.byMachine[1].device, 'Dev-Desktop');
  assert.equal(merged.byMachine[1].current, true);
  assert.equal(merged.byMachine[1].total, 9000);
  assert.ok(Math.abs(merged.byMachine[1].share - 0.3) < 1e-6);
  assert.equal(merged.byProject[0].total, 30000);
});

test('syncMachineUsage dedupes identical hashes, falls back to hub.shelf, and caches machines on disk', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-usage-sync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const stored = new Map<string, any>();
  let payloadUploads = 0;
  const nodes = {
    call(method: string) {
      if (method === 'clanker/nodes.usage') {
        const err: any = new Error('unknown method');
        err.code = 'UNKNOWN_METHOD';
        return Promise.reject(err);
      }
      return Promise.reject(new Error(method));
    },
    link() {
      return {
        call(method: string, params: any) {
          assert.equal(method, 'clanker/hub.shelf');
          assert.equal(params.op, 'syncUsage');
          if (params.payload) {
            payloadUploads++;
            stored.set(params.computer, {
              computer: params.computer,
              device: params.device,
              platform: params.platform,
              updatedAt: params.updatedAt,
              payload: params.payload,
            });
          }
          return Promise.resolve({ machines: [...stored.values()] });
        },
      };
    },
  };

  const summary = summarizeRecords([], { range: '30d' });
  const fakeAgg = { computeFromStoreAsync: async ({ range }: any) => ({ ...summary, range }) };

  const first = await syncMachineUsage({ nodes, nodeId: 'hub1', sessionDir: dir, device: 'Dev-Desktop', aggregator: fakeAgg, chatStore: {} });
  assert.equal(first.synced, true);
  assert.equal(payloadUploads, 1);
  assert.equal(readCachedMachines(dir).length, 1);

  // Second call with identical data skips re-uploading payload.
  const second = await syncMachineUsage({ nodes, nodeId: 'hub1', sessionDir: dir, device: 'Dev-Desktop', aggregator: fakeAgg, chatStore: {} });
  assert.equal(second.synced, true);
  assert.equal(payloadUploads, 1);
});
