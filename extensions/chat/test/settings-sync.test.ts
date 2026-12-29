'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SettingsSync, NON_SYNCABLE_SETTINGS, isSyncableKey } = require('../lib/settings-sync.ts');

const SCHEMA = {
  'aiChatPanel.detailLevel': { type: 'integer', minimum: 1, maximum: 5, default: 3 },
  'aiChatPanel.statusWording': { type: 'string', enum: ['plain', 'expressive', 'silly', 'unhinged'], default: 'plain' },
  'aiChatPanel.mediaVolume': { type: 'integer', minimum: 0, maximum: 100, default: 100 },
  'aiChatPanel.syncChatsThrough': { type: 'string', default: '' },
  'aiChatPanel.syncSettings': { type: 'boolean', default: true },
  'aiChatPanel.voiceMicDevice': { type: 'string', default: '' },
  'aiChatPanel.permissionMode': { type: 'string', enum: ['ask', 'fullAccess'], default: 'ask' },
};

test('isSyncableKey excludes machine-local and security-protected keys', () => {
  assert.equal(isSyncableKey('aiChatPanel.detailLevel', SCHEMA), true);
  assert.equal(isSyncableKey('aiChatPanel.statusWording', SCHEMA), true);
  for (const blocked of NON_SYNCABLE_SETTINGS) {
    assert.equal(isSyncableKey(blocked, SCHEMA), false, `${blocked} must never sync`);
  }
  assert.equal(isSyncableKey('aiChatPanel.nonexistent', SCHEMA), false);
});

test('SettingsSync pushes only changed keys, applies remote deltas, and suppresses echoes', async () => {
  const store: Record<string, any> = { 'aiChatPanel.detailLevel': 3 };
  const calls: any[] = [];
  const appliedLog: string[][] = [];
  let nextReply: any = { rev: 1, count: 1, unchanged: true, apply: {} };

  const sync = new SettingsSync({
    nodes: {
      call: async (method: string, payload: any) => {
        assert.equal(method, 'clanker/nodes.settings');
        calls.push(payload);
        return nextReply;
      },
    },
    sessionDir: '/tmp/test-session',
    device: 'Laptop',
    schema: SCHEMA,
    through: () => 'node-hub',
    enabled: () => true,
    awake: () => true,
    activePollMs: 60_000,
    idlePollMs: 60_000,
    debouncePushMs: 10,
    getGlobal: (k: string) => store[k],
    setGlobal: async (k: string, v: any) => {
      if (v === undefined) delete store[k]; else store[k] = v;
      // Simulate VS Code firing onDidChangeConfiguration immediately after update().
      sync.noteLocalChange([k]);
    },
    onApplied: (keys: string[]) => appliedLog.push(keys),
    log: { warn() {} },
  });

  // First round seeds explicitly-set keys.
  await sync.round();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].seed['aiChatPanel.detailLevel'].value, 3);
  assert.equal(calls[0].seed['aiChatPanel.detailLevel'].seed, true);
  assert.equal(calls[0].changes, undefined);

  // Local change pushes ONLY the changed key, never a full snapshot or seed.
  store['aiChatPanel.detailLevel'] = 2;
  sync.noteLocalChange(['aiChatPanel.detailLevel', 'aiChatPanel.voiceMicDevice', 'aiChatPanel.permissionMode']);
  await sync.round();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].seed, undefined);
  assert.deepEqual(Object.keys(calls[1].changes), ['aiChatPanel.detailLevel']);
  assert.equal(calls[1].changes['aiChatPanel.detailLevel'].value, 2);

  // Incoming remote delta applies valid keys, ignores invalid/blocked keys, and does NOT echo back.
  nextReply = {
    rev: 2,
    count: 2,
    unchanged: false,
    apply: {
      'aiChatPanel.detailLevel': 5,
      'aiChatPanel.statusWording': 'silly',
      'aiChatPanel.mediaVolume': 999, // out of schema range (max 100) -> rejected
      'aiChatPanel.permissionMode': 'fullAccess', // blocked -> rejected
    },
  };
  await sync.round();
  assert.equal(store['aiChatPanel.detailLevel'], 5);
  assert.equal(store['aiChatPanel.statusWording'], 'silly');
  assert.equal(store['aiChatPanel.mediaVolume'], undefined);
  assert.equal(store['aiChatPanel.permissionMode'], undefined);
  assert.deepEqual(appliedLog, [['aiChatPanel.detailLevel', 'aiChatPanel.statusWording']]);
  assert.equal(sync.pending.size, 0, 'remote updates must never re-queue as local edits');

  // Resetting a key to null unsets globalValue cleanly.
  nextReply = {
    rev: 3,
    count: 2,
    unchanged: false,
    apply: { 'aiChatPanel.statusWording': null },
  };
  await sync.round();
  assert.equal(store['aiChatPanel.statusWording'], undefined);
  assert.equal(sync.pending.size, 0);

  sync.dispose();
});

test('SettingsSync handles older hubs gracefully and restores unsent changes on transient errors', async () => {
  const store: Record<string, any> = {};
  let mode: 'fail' | 'unsupported' | 'ok' = 'fail';
  const calls: any[] = [];

  const sync = new SettingsSync({
    nodes: {
      call: async (_m: string, payload: any) => {
        calls.push(payload);
        if (mode === 'fail') throw new Error('offline');
        if (mode === 'unsupported') return { unsupported: true };
        return { rev: 1, count: 1, unchanged: true, apply: {} };
      },
    },
    sessionDir: '/tmp/test-session',
    schema: SCHEMA,
    through: () => 'node-hub',
    activePollMs: 60_000,
    debouncePushMs: 10,
    getGlobal: (k: string) => store[k],
    setGlobal: async (k: string, v: any) => { store[k] = v; },
    log: { warn() {} },
  });

  store['aiChatPanel.detailLevel'] = 4;
  sync.noteLocalChange(['aiChatPanel.detailLevel']);
  await sync.round();
  assert.equal(sync.pending.has('aiChatPanel.detailLevel'), true, 'failed push must retain pending change');
  assert.match(sync.status.problem, /offline/);

  mode = 'ok';
  await sync.round();
  assert.equal(sync.pending.size, 0);
  assert.equal(calls[1].changes['aiChatPanel.detailLevel'].value, 4);

  mode = 'unsupported';
  await sync.round();
  assert.equal(sync.status.unsupported, true);
  assert.equal(sync.status.problem, '');

  sync.dispose();
});

test('SettingsSync falls back to direct clanker/hub.shelf when local daemon lacks nodes.settings', async () => {
  const store: Record<string, any> = {};
  const hubCalls: any[] = [];
  const sync = new SettingsSync({
    nodes: {
      call: async () => {
        const err: any = new Error('unknown method');
        err.code = 'UNKNOWN_METHOD';
        throw err;
      },
      link: () => ({
        call: async (method: string, req: any) => {
          assert.equal(method, 'clanker/hub.shelf');
          assert.equal(req.op, 'settings');
          hubCalls.push(req);
          if (hubCalls.length === 1) {
            return {
              rev: 2,
              epoch: 'ep-1',
              full: true,
              count: 1,
              changes: { 'aiChatPanel.detailLevel': { value: 2, at: 5000, rev: 2, computer: 'laptop' } },
            };
          }
          return { rev: 2, epoch: 'ep-1', unchanged: true, count: 1 };
        },
      }),
    },
    sessionDir: '/tmp/test-session-direct',
    schema: SCHEMA,
    through: () => 'node-hub',
    activePollMs: 60_000,
    debouncePushMs: 10,
    getGlobal: (k: string) => store[k],
    setGlobal: async (k: string, v: any) => { store[k] = v; },
    log: { warn() {} },
  });

  await sync.round();
  assert.equal(sync.directHub, true);
  assert.equal(store['aiChatPanel.detailLevel'], 2);
  await sync.round();
  assert.equal(hubCalls[1].since, 2);
  assert.equal(hubCalls[1].epoch, 'ep-1');

  sync.dispose();
});
