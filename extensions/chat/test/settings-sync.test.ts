'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SettingsSync, NON_SYNCABLE_SETTINGS, isSyncableKey, exportPortableProjects, mergePortableProjects } = require('../lib/settings-sync.ts');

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

test('SettingsSync live-syncs voiceDictionary, routingConfig, and chat/project folders & pins without echoes', async () => {
  const state: Record<string, any> = {
    'clankerState.voiceDictionary': { version: 2, terms: [{ term: 'clankerd' }] },
    'clankerState.routingConfig': { router_mode: 'manual', primary: 'cloudflare' },
    'clankerState.chatFolders': [{ id: 'f1', name: 'Work', chatIds: ['c1'] }],
    'clankerState.pinnedChatIds': ['c1'],
  };
  const calls: any[] = [];
  let nextReply: any = { rev: 1, count: 4, unchanged: true, apply: {} };

  const makeAdapter = (k: string) => ({
    get: () => state[k],
    set: async (v: any) => {
      state[k] = v;
      // Simulate watcher/globalState firing local change right after remote apply.
      sync.noteLocalChange([k]);
    },
  });

  const sync = new SettingsSync({
    nodes: {
      call: async (_m: string, payload: any) => {
        calls.push(payload);
        return nextReply;
      },
    },
    sessionDir: '/tmp/test-session-state',
    schema: SCHEMA,
    stateStores: {
      'clankerState.voiceDictionary': makeAdapter('clankerState.voiceDictionary'),
      'clankerState.routingConfig': makeAdapter('clankerState.routingConfig'),
      'clankerState.chatFolders': makeAdapter('clankerState.chatFolders'),
      'clankerState.pinnedChatIds': makeAdapter('clankerState.pinnedChatIds'),
    },
    through: () => 'node-hub',
    activePollMs: 60_000,
    debouncePushMs: 10,
    getGlobal: () => undefined,
    setGlobal: async () => {},
    log: { warn() {} },
  });

  // First round seeds all 4 state stores.
  await sync.round();
  assert.equal(calls[0].seed['clankerState.voiceDictionary'].value.terms[0].term, 'clankerd');
  assert.equal(calls[0].seed['clankerState.routingConfig'].value.router_mode, 'manual');
  assert.deepEqual(calls[0].seed['clankerState.pinnedChatIds'].value, ['c1']);

  // Unchanged file touch does not re-queue.
  sync.noteLocalChange(['clankerState.voiceDictionary']);
  assert.equal(sync.pending.size, 0);

  // Pinning a second chat queues ONLY pinnedChatIds.
  state['clankerState.pinnedChatIds'] = ['c1', 'c2'];
  sync.noteLocalChange(['clankerState.pinnedChatIds']);
  await sync.round();
  assert.deepEqual(Object.keys(calls[1].changes), ['clankerState.pinnedChatIds']);

  // Remote voiceDictionary & routingConfig updates apply cleanly and suppress echoes.
  nextReply = {
    rev: 3,
    count: 4,
    unchanged: false,
    apply: {
      'clankerState.voiceDictionary': { version: 2, terms: [{ term: 'clankerd' }, { term: 'Parakeet' }] },
      'clankerState.routingConfig': { router_mode: 'auto', primary: 'groq' },
      'clankerState.chatFolders': [{ id: 'f1', name: 'Work', chatIds: ['c1', 'c2'] }],
    },
  };
  await sync.round();
  assert.equal(state['clankerState.voiceDictionary'].terms.length, 2);
  assert.equal(state['clankerState.routingConfig'].router_mode, 'auto');
  assert.equal(state['clankerState.chatFolders'][0].chatIds.length, 2);
  assert.equal(sync.pending.size, 0, 'remote state applies must never echo back');

  sync.dispose();
});

test('exportPortableProjects and mergePortableProjects translate Linux <-> Windows roots and skip private projects', () => {
  const linuxProjects = [
    { id: 'p1', name: 'Clanker Controller', root: '/home/dev/dev/Clanker-Controller', icon: '/home/dev/dev/Clanker-Controller/assets/logo.svg' },
    { id: 'p2', name: 'Acme', root: '/home/dev/Nextcloud/Acme/Website' },
    { id: 'p3', name: 'Planning', root: '' },
    { id: 'p4', name: 'Secret Client', root: '/home/dev/dev/secret', private: true },
  ];
  const exported = exportPortableProjects(linuxProjects, [], { platform: 'linux', homeDir: '/home/dev' });
  assert.equal(exported.projects.length, 3, 'private project must be excluded');
  assert.equal(exported.projects[0].rootHint, 'dev:Clanker-Controller');
  assert.equal(exported.projects[0].iconRel, 'assets/logo.svg');
  assert.equal(exported.projects[1].rootHint, 'nextcloud:Acme/Website');
  assert.equal(exported.projects[2].rootHint, '');

  const existingWinPaths = new Set([
    'C:\\Dev\\Clanker-Controller',
    'C:\\Dev\\Clanker-Controller\\assets\\logo.svg',
    'C:\\Users\\dev\\Nextcloud\\Acme\\Website',
  ]);
  const merged = mergePortableProjects(
    [{ id: 'p1', name: 'Old Name', root: 'D:\\Custom\\Clanker-Controller' }],
    exported,
    { platform: 'win32', homeDir: 'C:\\Users\\dev', existsSync: (p: string) => existingWinPaths.has(p) },
  );
  assert.equal(merged.changed, true);
  assert.equal(merged.next.length, 3);
  // Existing project keeps its custom local root, while adopting the updated name.
  assert.equal(merged.next[0].root, 'D:\\Custom\\Clanker-Controller');
  assert.equal(merged.next[0].name, 'Clanker Controller');
  // New Nextcloud + planning projects resolve cleanly on Windows.
  assert.equal(merged.next[1].root, 'C:\\Users\\dev\\Nextcloud\\Acme\\Website');
  assert.equal(merged.next[2].root, '');
});

test('SettingsSync with pending changes strictly follows exponential backoff on failure and never spins at 250ms', async () => {
  const store: Record<string, any> = { 'aiChatPanel.detailLevel': 2 };
  const scheduled: number[] = [];
  const sync = new SettingsSync({
    nodes: {
      call: async () => {
        // Also simulate an overlapping timer setting `again = true` while failing.
        sync.again = true;
        throw Object.assign(new Error('ssh: connect to host hub: Connection refused'), { code: 'NODE_UNREACHABLE' });
      },
    },
    sessionDir: '/tmp/test-session-backoff',
    schema: SCHEMA,
    through: () => 'node-hub',
    activePollMs: 2_500,
    idlePollMs: 15_000,
    debouncePushMs: 250,
    focusCooldownMs: 15_000,
    getGlobal: (k: string) => store[k],
    setGlobal: async (k: string, v: any) => { store[k] = v; },
    log: { warn() {} },
  });
  sync.soon = (ms: number) => { scheduled.push(ms); };

  // Queue an unsent local change (previously triggered infinite 250ms retry storm on failure).
  sync.noteLocalChange(['aiChatPanel.detailLevel']);
  assert.equal(scheduled.pop(), 250);

  await sync.round();
  await sync.round();
  await sync.round();
  await sync.round();

  assert.equal(sync.pending.has('aiChatPanel.detailLevel'), true, 'pending change remains queued');
  assert.equal(sync.again, false);
  assert.deepEqual(scheduled, [2_500, 5_000, 10_000, 20_000], 'must strictly obey exponential backoff, never 250ms');

  // flushPush failure must also obey backoff and never schedule a 250ms pushTimer loop.
  await sync.flushPush();
  assert.equal(sync.pushTimer, null, 'failed flushPush must not reschedule 250ms pushTimer');
  assert.equal(scheduled.at(-1), 40_000);

  sync.dispose();
});

test('SettingsSync focused() and noteLocalChange() while offline enforce cooldown and preserve backoff', async () => {
  const store: Record<string, any> = { 'aiChatPanel.detailLevel': 2 };
  const scheduled: number[] = [];
  const sync = new SettingsSync({
    nodes: {
      call: async () => { throw Object.assign(new Error('offline'), { code: 'NODE_UNREACHABLE' }); },
    },
    sessionDir: '/tmp/test-session-focus',
    schema: SCHEMA,
    through: () => 'node-hub',
    activePollMs: 2_500,
    debouncePushMs: 250,
    focusCooldownMs: 15_000,
    getGlobal: (k: string) => store[k],
    setGlobal: async (k: string, v: any) => { store[k] = v; },
    log: { warn() {} },
  });
  sync.soon = (ms: number) => { scheduled.push(ms); };

  await sync.round();
  assert.equal(sync.fails, 1);
  assert.deepEqual(scheduled, [2_500]);

  // Repeated alt-tab focus and local edits during cooldown must not reset fails or bypass backoff.
  sync.focused();
  sync.focused();
  store['aiChatPanel.detailLevel'] = 4;
  sync.noteLocalChange(['aiChatPanel.detailLevel']);
  assert.equal(sync.fails, 1, 'focused() while offline must not reset fails');
  assert.equal(sync.pending.has('aiChatPanel.detailLevel'), true, 'local change is still queued');
  assert.deepEqual(scheduled, [2_500], 'no immediate retry scheduled during focus cooldown');

  // After cooldown elapses, focused() allows a single probe while keeping fails elevated if still offline.
  sync.failedAt = Date.now() - 20_000;
  sync.focused();
  assert.equal(sync.fails, 1);
  assert.deepEqual(scheduled, [2_500, 0]);

  await sync.round();
  assert.equal(sync.fails, 2);
  assert.equal(scheduled.at(-1), 5_000);

  sync.dispose();
});

test('SettingsSync respects per-category opt-outs and never syncs syncCategories or syncUsageHistory', async () => {
  const store: Record<string, any> = { 'aiChatPanel.detailLevel': 3 };
  let dict: any = { words: ['Clanker'] };
  let favs: any = ['claude:opus'];
  let folders: any = [{ id: 'f1', name: 'Work' }];
  const sent: any[] = [];
  const cats = { preferences: true, projects: false, composer: true, voiceAndRefs: false };
  const sync = new SettingsSync({
    nodes: {
      call: async (_method: string, payload: any) => {
        sent.push(payload);
        return {
          rev: 5,
          count: 4,
          apply: {
            'aiChatPanel.detailLevel': 4,
            'clankerState.chatFolders': [{ id: 'f2', name: 'Remote' }],
            'clankerState.favoriteModels': ['gemini:neon'],
            'clankerState.voiceDictionary': { words: ['RemoteWord'] },
          },
        };
      },
    },
    sessionDir: '/tmp/test-session-categories',
    schema: {
      ...SCHEMA,
      'aiChatPanel.syncCategories': { type: 'object', default: {} },
      'aiChatPanel.syncUsageHistory': { type: 'boolean', default: true },
    },
    stateStores: {
      'clankerState.chatFolders': { get: () => folders, set: (v: any) => { folders = v; } },
      'clankerState.favoriteModels': { get: () => favs, set: (v: any) => { favs = v; } },
      'clankerState.voiceDictionary': { get: () => dict, set: (v: any) => { dict = v; } },
    },
    through: () => 'node-hub',
    categories: () => cats,
    activePollMs: 60_000,
    getGlobal: (k: string) => store[k],
    setGlobal: async (k: string, v: any) => { store[k] = v; },
    log: { warn() {} },
  });
  sync.soon = () => {};

  // Machine-local sync preferences must never be syncable.
  assert.equal(sync.isKeyAllowed('aiChatPanel.syncCategories'), false);
  assert.equal(sync.isKeyAllowed('aiChatPanel.syncUsageHistory'), false);

  // Local changes in opted-out categories must not be queued.
  sync.noteLocalChange(['aiChatPanel.detailLevel', 'clankerState.chatFolders', 'clankerState.favoriteModels', 'clankerState.voiceDictionary']);
  assert.equal(sync.pending.has('aiChatPanel.detailLevel'), true);
  assert.equal(sync.pending.has('clankerState.favoriteModels'), true);
  assert.equal(sync.pending.has('clankerState.chatFolders'), false, 'projects category disabled');
  assert.equal(sync.pending.has('clankerState.voiceDictionary'), false, 'voiceAndRefs category disabled');

  // Seed & remote apply must also skip disabled categories.
  await sync.round();
  assert.equal('clankerState.chatFolders' in (sent[0].seed || {}), false);
  assert.equal('clankerState.voiceDictionary' in (sent[0].seed || {}), false);
  assert.equal(store['aiChatPanel.detailLevel'], 4, 'preferences applied');
  assert.deepEqual(favs, ['gemini:neon'], 'composer applied');
  assert.deepEqual(folders, [{ id: 'f1', name: 'Work' }], 'projects stayed local');
  assert.deepEqual(dict, { words: ['Clanker'] }, 'voiceAndRefs stayed local');

  sync.dispose();
});
