'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
require('./model-fixture.ts').seedModels();
const { ChatStore } = require('../lib/chat-store.ts');
const { ChatRecovery } = require('../lib/chat-recovery.ts');
const { ChatFind } = require('../lib/chat-find.ts');

const origModuleLoad = Module._load;
const createdPanels = [];
let ChatWindowHost, ChatWindowManager, LauncherViewProvider;
try {
  Module._load = function (request, ...args) {
    return request === 'vscode'
      ? {
          ViewColumn: { Beside: -2 },
          Uri: { joinPath: (...parts) => parts.join('/'), file: (p) => p },
          env: { language: 'en' },
          workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
          window: {
            showInformationMessage: () => {},
            createWebviewPanel: (viewType, title, showOptions, options) => {
              const panel = { viewType, title, showOptions, options, revealed: 0, reveal() { this.revealed++; } };
              createdPanels.push(panel);
              return panel;
            },
          },
        }
      : origModuleLoad.call(this, request, ...args);
  };
  ({ ChatWindowHost, ChatWindowManager, LauncherViewProvider } = require('../extension.ts'));
} finally {
  Module._load = origModuleLoad;
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-switch-'));
  const session = path.join(root, 'session');
  const archive = path.join(root, 'recovery');
  const recovery = new ChatRecovery(session, archive);
  const store = new ChatStore(session, recovery);
  t.after(async () => {
    store.flush();
    await recovery.flush().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, session, archive, recovery, store };
}

test('webviewMessages skips lazy .gz reads and defers large edit diffs with exact +/- counts', t => {
  const { store } = fixture(t);
  const bigOutput = 'tool output line\n'.repeat(1500);
  const bigDiff = [
    ...Array.from({ length: 120 }, (_, i) => `+added line ${i} with enough text to exceed preview max`),
    ...Array.from({ length: 45 }, (_, i) => `-removed line ${i} with enough text`),
    ' context line',
  ].join('\n');
  const chat = store.save({
    ...store.create(),
    messages: [
      { role: 'user', text: 'Refactor it', at: '2026-12-01T10:00:00Z' },
      { role: 'assistant', text: 'Done.', agent: 'claude', at: '2026-12-01T10:01:00Z' },
      { role: 'tool', event: { name: 'Bash', command: 'npm test', toolId: 't-blob', output: bigOutput }, done: true },
      { role: 'tool', event: { name: 'Edit', file: 'src/app.js', toolId: 't-diff', output: 'Edited', diff: bigDiff }, done: true },
    ],
  });

  const cold = new ChatStore(path.dirname(store.dir), store.recovery);
  const loaded = cold.load(chat.id);
  const origRead = fs.readFileSync;
  let gzReads = 0;
  t.mock.method(fs, 'readFileSync', (...args) => {
    if (String(args[0]).endsWith('.gz')) gzReads++;
    return origRead(...args);
  });

  const lite = ChatWindowHost.prototype.webviewMessages.call({ webviewFiles: f => f }, loaded.messages);
  assert.equal(gzReads, 0, 'opening a chat must not gunzip folded tool output blobs');
  assert.equal(lite[2].event.output, '');
  assert.equal(lite[2].event.outputTruncated, Buffer.byteLength(bigOutput));
  assert.equal(lite[3].event.diff, undefined, 'large edit diff is deferred');
  assert.equal(lite[3].event.diffTruncated, bigDiff.length);
  assert.equal(lite[3].event.diffAdded, 120);
  assert.equal(lite[3].event.diffRemoved, 45);
  assert.equal(loaded.messages[3].event.diff, bigDiff, 'stored chat diff stays untouched');

  // Find in chat still reports lazy matches inside deferred diffs.
  const lazy = [];
  const turns = new ChatFind().find(loaded.messages, 'added line 99', { previewMax: 2000, previewChars: 1200, onLazyToolMatch: (...args) => lazy.push(args) });
  assert.deepEqual(turns, [[0, 1]]);
  assert.deepEqual(lazy, [[0, 3, 1]]);
});

test('runCheckpoint keeps the summary cache warm and loadAsync loads sealed chats cleanly', async t => {
  const { store } = fixture(t);
  const chat = store.save({
    ...store.create(),
    messages: [{ role: 'user', text: 'First question', at: '2026-12-01T10:00:00Z' }],
  });
  chat.messages.push({ role: 'assistant', text: 'Checkpointed reply', agent: 'codex', at: '2026-12-01T10:01:00Z' });
  store.checkpoint(chat, { delay: 10000 });
  store.runCheckpoint(store.checkpoints.get(chat.id));
  await store.writes.get(chat.id).promise;

  const origRead = fs.readFileSync;
  let jsonReads = 0;
  t.mock.method(fs, 'readFileSync', (...args) => {
    if (String(args[0]).endsWith(`${chat.id}.json`)) jsonReads++;
    return origRead(...args);
  });
  const listed = store.list();
  assert.equal(jsonReads, 0, 'list() uses the warm summary written by runCheckpoint without re-reading disk');
  assert.equal(listed[0].messageCount, 2);

  const loaded = await store.loadAsync(chat.id);
  assert.equal(loaded.id, chat.id);
  assert.equal(loaded.messages.length, 2);
  assert.equal(loaded.messages[1].text, 'Checkpointed reply');
});

test('ChatWindowManager caches recent idle chats in a bounded LRU and invalidates external changes', t => {
  const { store, session } = fixture(t);
  const manager = new ChatWindowManager(null, {
    chatStore: store,
    workspaceDir: session,
    getModels: () => ({}),
    getPermissionMode: () => 'fullAccess',
    notifyHistory: () => {},
  });
  t.after(() => manager.dispose());

  const ids = [];
  for (let i = 0; i < 5; i++) {
    const c = store.save({
      ...store.create(),
      messages: [{ role: 'user', text: `Chat ${i}`, at: '2026-12-01T10:00:00Z' }],
    });
    ids.push(c.id);
    const run = manager.runFor(c.id);
    manager.release(run, { cache: true });
  }
  assert.equal(manager.idleChats.size, 4, 'bounded to at most 4 idle chats');
  assert.equal(manager.hasWarmChat(ids[0]), false, 'oldest idle chat was evicted');
  assert.equal(manager.hasWarmChat(ids[4]), true, 'newest idle chat stays warm');

  // Switching back to a warm idle chat hits memory without calling chatStore.load().
  let diskLoads = 0;
  const origLoad = store.load.bind(store);
  t.mock.method(store, 'load', (id) => { diskLoads++; return origLoad(id); });
  const warmRun = manager.runFor(ids[4]);
  assert.equal(diskLoads, 0, 'warm idle chat reused without disk load');
  assert.equal(warmRun.chat.messages[0].text, 'Chat 4');

  // External change on disk invalidates the cached idle entry.
  const external = origLoad(ids[3]);
  external.messages.push({ role: 'assistant', text: 'Updated externally', at: '2026-12-01T10:02:00Z' });
  store.save(external);
  const reloaded = manager.runFor(ids[3]);
  assert.equal(diskLoads, 1, 'external modification forced a fresh disk load');
  assert.equal(reloaded.chat.messages.length, 2);

  // Memory trim drops all cached idle chats.
  manager.clearIdleChats();
  assert.equal(manager.idleChats.size, 0);
  assert.equal(manager.idleChatBytes, 0);
});

test('restoreChat cancels stale cold loads when the user switches again before disk finishes', async () => {
  const attached = [];
  const posted = [];
  let resolveB;
  const loadB = new Promise(resolve => { resolveB = resolve; });
  const runA = { chat: { id: 'chat-a', messages: [] }, turn: null };
  const runB = { chat: { id: 'chat-b', messages: [] }, turn: null, host: null };
  const runC = { chat: { id: 'chat-c', messages: [] }, turn: null, host: null };
  const released = [];
  const host = {
    run: runA,
    get chat() { return this.run.chat; },
    panelDisposed: false,
    panel: { webview: { postMessage: (m) => posted.push(m) } },
    pendingQueueCount: () => 0,
    webviewChat: (c) => c,
    attach(run) {
      this.restoreSeq = (this.restoreSeq || 0) + 1;
      this.run = run;
      attached.push(run.chat.id);
    },
    deps: {
      chatWindowManager: {
        hasWarmChat: (id) => id === 'chat-c',
        runFor: (id) => (id === 'chat-c' ? runC : null),
        runForAsync: (id) => (id === 'chat-b' ? loadB : Promise.resolve(null)),
        releaseDeferred: (run) => released.push(run.chat.id),
      },
    },
  };

  ChatWindowHost.prototype.restoreChat.call(host, 'chat-b');
  assert.equal(posted[0]?.type, 'chatLoading', 'cold load posts chatLoading immediately');
  ChatWindowHost.prototype.restoreChat.call(host, 'chat-c');
  assert.deepEqual(attached, ['chat-c'], 'warm chat-c switches synchronously right away');

  resolveB(runB);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(attached, ['chat-c'], 'stale chat-b load never overwrites chat-c');
  assert.deepEqual(released, ['chat-b'], 'stale unused run-b is released');
});

test('ChatWindowManager.open({ detached: true }) pops out sidebar chat into an editor tab and reuses an existing detached tab', async () => {
  createdPanels.length = 0;
  const runA = { chat: { id: 'chat-a', title: 'Active sidebar chat', messages: [] } };
  const sidebarHost = { chat: runA.chat, panel: { revealed: 0, reveal() { this.revealed++; } } };
  const manager = new ChatWindowManager('/ext', {
    sessionDir: '/tmp/session',
    defaultProjectId: null,
  });
  manager.sidebar = sidebarHost;
  manager.hosts.add(sidebarHost);
  manager.runFor = (id) => (id === 'chat-a' ? runA : null);
  manager.wire = (panel, run) => {
    const detachedHost = { chat: run.chat, panel };
    manager.hosts.add(detachedHost);
    return detachedHost;
  };

  // Non-detached open still reveals the sidebar showing chat-a.
  const reusedSidebar = manager.open('chat-a', { detached: false });
  assert.equal(reusedSidebar, sidebarHost);
  assert.equal(sidebarHost.panel.revealed, 1);
  assert.equal(createdPanels.length, 0);

  // Detached open pops chat-a out into a new editor panel instead of revealing sidebar.
  const popped = manager.open('chat-a', { detached: true });
  assert.notEqual(popped, sidebarHost);
  assert.equal(createdPanels.length, 1);
  assert.equal(createdPanels[0].viewType, 'aiChatPanel.chatWindow');
  assert.equal(sidebarHost.panel.revealed, 1, 'sidebar is not revealed again when popping out');

  // Calling detached open again reveals the already-open detached tab instead of duplicating it.
  const poppedAgain = manager.open('chat-a', { detached: true });
  assert.equal(poppedAgain, popped);
  assert.equal(createdPanels.length, 1);
  assert.equal(popped.panel.revealed, 1);

  // Both ChatWindowHost and LauncherViewProvider route popOutChat to open(id, { detached: true }).
  const openCalls = [];
  const stubManager = { open: (id, opts) => openCalls.push({ id, opts }) };
  await ChatWindowHost.prototype.handleMessage.call({ deps: { chatWindowManager: stubManager } }, { type: 'popOutChat', id: 'chat-a' });
  LauncherViewProvider.prototype.handleMessage.call({ deps: { chatWindowManager: stubManager } }, { type: 'popOutChat', id: 'chat-b' });
  assert.deepEqual(openCalls, [
    { id: 'chat-a', opts: { detached: true } },
    { id: 'chat-b', opts: { detached: true } },
  ]);
});
