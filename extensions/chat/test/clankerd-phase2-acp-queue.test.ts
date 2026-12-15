'use strict';

// Tests for Phase 2 VS Code extension `clankerd` survival:
// - `acpHostCapabilities` negotiation & `workspaceRoots` forwarding on `start_turn`
// - `clanker/queue.sync`, `clanker/queue.get`, `clanker/queue.clear` RPCs + older-daemon fallback
// - `ChatRun` daemon queue payload generation, sync, and reattach reconciliation (zero double-dispatch)
// - Detach on reload/deactivate preserves daemon queue while explicit chat delete clears it.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const Module = require('node:module');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

require('./model-fixture.ts').seedModels();
process.env.GROQ_API_KEY = '';

const {
  ClankerdClient,
  NdjsonByteFramer,
  disconnectLocalDaemon,
  listAllActiveSessions,
  shutdownSharedDaemons,
} = require('../lib/clankerd-client.ts');
const { RustStreamEngine } = require('../lib/rust-engine.ts');
const { ChatStore } = require('../lib/chat-store.ts');

function makeTestEndpoint(prefix = 'clankerd-p2') {
  const tag = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  if (process.platform === 'win32') {
    return { endpoint: `\\\\.\\pipe\\${prefix}-${tag}`, dir: null };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  return { endpoint: path.join(dir, 'daemon.sock'), dir };
}

async function startFakePhase2Daemon({
  token = 'b'.repeat(64),
  pid = process.pid,
  acpHostCapabilities = true,
  services = { queue: 1 },
  sessions = [],
  attachPayloads = {},
  queueStates = {},
  stateFile = null,
  onCommand = null,
  onRpc = null,
} = {}) {
  const { endpoint, dir } = makeTestEndpoint();
  const sockets = new Set();
  const receivedFrames = [];
  const receivedCommands = [];
  const receivedRpcs = [];
  const queueStore = new Map(Object.entries(queueStates));

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});

    let authenticated = false;
    const framer = new NdjsonByteFramer();

    const send = (frame) => {
      if (!socket.destroyed && socket.writable) {
        socket.write(`${JSON.stringify(frame)}\n`);
      }
    };

    socket.on('data', (chunk) => {
      framer.push(chunk, (line) => {
        const frame = JSON.parse(line);
        receivedFrames.push(frame);

        if (!authenticated) {
          if (frame.kind === 'req' && frame.method === 'clankerd/authenticate' && frame.params?.token === token) {
            authenticated = true;
            send({
              v: 1,
              kind: 'res',
              id: frame.id,
              ok: true,
              result: {
                daemon: 'clankerd',
                version: '0.6.0-phase2',
                protocolVersion: 1,
                pid,
                ...(acpHostCapabilities !== null && acpHostCapabilities !== undefined ? { acpHostCapabilities } : {}),
                ...(services ? { services } : {}),
                core: {
                  name: 'clanker-core',
                  version: '0.6.0-phase2',
                  protocolVersion: 1,
                  providers: ['claude', 'codex', 'copilot', 'gemini', 'grok'],
                  capabilities: { acpEvents: true, acpClient: true },
                },
              },
            });
          } else {
            send({ v: 1, kind: 'res', id: frame.id || 'auth', ok: false, error: { code: 'UNAUTHENTICATED', message: 'bad token' } });
            socket.end();
          }
          return;
        }

        if (frame.kind === 'req') {
          receivedRpcs.push(frame);
          if (onRpc && onRpc(frame, send, socket) === true) return;

          if (frame.method === 'clankerd/list_sessions') {
            send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { sessions } });
            return;
          }
          if (frame.method === 'clankerd/attach_session') {
            const chatId = frame.params?.chatId;
            const payload = attachPayloads[chatId] || {
              chatId,
              active: sessions.some((s) => s.chatId === chatId && s.active !== false),
              turnId: 'turn-1',
              agent: 'claude',
              model: 'claude-sonnet-5-5',
              replayed: [],
              pendingApprovals: [],
            };
            send({ v: 1, kind: 'res', id: frame.id, ok: true, result: payload });
            return;
          }
          if (frame.method === 'clankerd/detach_session') {
            send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { chatId: frame.params?.chatId, detached: true } });
            return;
          }
          if (frame.method === 'clanker/queue.sync') {
            const p = frame.params || {};
            const existing = queueStore.get(p.chatId) || { dispatchedIds: [], activeQueueId: null };
            const state = {
              chatId: p.chatId,
              paused: Boolean(p.paused),
              order: Array.isArray(p.order) ? p.order : [],
              turns: Array.isArray(p.turns) ? p.turns : [],
              dispatchedIds: existing.dispatchedIds || [],
              activeQueueId: existing.activeQueueId ?? null,
            };
            queueStore.set(p.chatId, state);
            send({ v: 1, kind: 'res', id: frame.id, ok: true, result: state });
            return;
          }
          if (frame.method === 'clanker/queue.get') {
            const chatId = frame.params?.chatId;
            const state = queueStore.get(chatId) || {
              chatId,
              paused: false,
              order: [],
              turns: [],
              dispatchedIds: [],
              activeQueueId: null,
            };
            send({ v: 1, kind: 'res', id: frame.id, ok: true, result: state });
            return;
          }
          if (frame.method === 'clanker/queue.clear') {
            const chatId = frame.params?.chatId;
            queueStore.delete(chatId);
            send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { chatId, cleared: true } });
            return;
          }
          send({ v: 1, kind: 'res', id: frame.id, ok: false, error: { code: 'METHOD_NOT_FOUND', message: `unknown ${frame.method}` } });
          return;
        }

        if (frame.kind === 'cmd') {
          receivedCommands.push(frame);
          if (onCommand && onCommand(frame, send, socket) === true) return;
          if (frame.id) {
            send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { started: true, pids: [] } });
          }
        }
      });
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, () => resolve());
  });

  if (stateFile) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({
      endpoint,
      token,
      pid,
      protocolVersion: 1,
      startedAt: Date.now(),
    }), 'utf8');
  }

  return {
    endpoint,
    token,
    pid,
    sockets,
    queueStore,
    receivedFrames,
    receivedCommands,
    receivedRpcs,
    broadcast(frame) {
      const payload = `${JSON.stringify(frame)}\n`;
      for (const s of sockets) {
        if (!s.destroyed && s.writable) s.write(payload);
      }
    },
    async close() {
      for (const s of [...sockets]) {
        try { s.destroy(); } catch { /* ignore */ }
      }
      await new Promise((resolve) => server.close(() => resolve()));
      if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    },
  };
}

function loadExtensionWithStub() {
  const origLoad = Module._load;
  const vscodeStub = {
    env: { language: 'en', appName: 'VS Code' },
    workspace: {
      isTrusted: true,
      getConfiguration: () => ({
        get: (key, fallback) => ({
          continueAfterCrash: false,
          experimentalRustCore: true,
          experimentalClankerd: true,
          permissionMode: 'fullAccess',
          capabilitiesHint: false,
          autoSkillMatch: false,
        })[key] ?? fallback,
      }),
    },
    window: {
      showInformationMessage: () => {},
      showWarningMessage: () => {},
    },
    Uri: {
      file: (file) => ({ scheme: 'file', fsPath: file, toString: () => file }),
      joinPath: (base, ...parts) => ({ scheme: 'file', fsPath: path.join(String(base), ...parts), toString: () => path.join(String(base), ...parts) }),
    },
  };
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    if (request === './lib/quota-bridge.ts') {
      return {
        readQuotas: async () => ({ claude: { remaining: 100 }, codex: { remaining: 100 }, gemini: { remaining: 100 } }),
        cachedQuotas: () => ({ claude: { remaining: 100 }, codex: { remaining: 100 }, gemini: { remaining: 100 } }),
        claudeUsageAge: () => 0,
        recordClaudeUsage() {},
        recordUsageLimit() {},
        recordAntigravityLimit() {},
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    return require('../extension.ts');
  } finally {
    Module._load = origLoad;
  }
}

async function waitUntil(pred, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  return pred();
}

test('ClankerdClient parses acpHostCapabilities, speaks queue RPCs, and degrades cleanly on older daemons', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-p2-rpc-'));
  const statePath = path.join(tmp, 'shared.json');

  const modernDaemon = await startFakePhase2Daemon({
    acpHostCapabilities: true,
    services: { queue: 1 },
    sessions: [{ chatId: 'chat-q', active: true, turnId: 'turn-2', agent: 'claude', activeQueueId: 'q-running' }],
    stateFile: statePath,
  });
  const legacyDaemon = await startFakePhase2Daemon({
    acpHostCapabilities: null,
    services: {},
  });

  t.after(async () => {
    await disconnectLocalDaemon();
    shutdownSharedDaemons({ shutdownDaemon: false });
    await modernDaemon.close();
    await legacyDaemon.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  // 1. Modern daemon: acpHostCapabilities=true + queue v1 RPCs
  const client = new ClankerdClient({ endpoint: modernDaemon.endpoint, token: modernDaemon.token, ownsDaemon: false });
  assert.equal(client.acpHostCapabilities, false);
  // Disconnected calls degrade safely without throwing
  assert.equal(await client.syncQueue({ chatId: 'chat-q', turns: [] }), null);
  assert.equal(await client.getQueue('chat-q'), null);
  assert.equal(await client.clearQueue('chat-q'), false);

  await client.connect();
  assert.equal(client.acpHostCapabilities, true);
  assert.equal(client.supportsService('queue', 1), true);

  const synced = await client.syncQueue({
    chatId: 'chat-q',
    sessionDir: tmp,
    paused: false,
    order: ['turn:q1'],
    turns: [{
      id: 'q1',
      text: 'Follow-up prompt',
      modelId: 'claude:claude-sonnet-4-6',
      pauseBefore: false,
      priority: false,
      editing: false,
      attachments: [],
      dispatch: {
        agent: 'claude',
        model: 'claude-sonnet-4-6',
        prompt: 'Follow-up prompt',
        cwd: tmp,
        workspaceRoots: [tmp],
        permissionMode: 'fullAccess',
        planMode: false,
        env: {},
        attachments: [],
        inheritSessionId: true,
        resume: null,
      },
    }],
  });
  assert.ok(synced);
  assert.equal(synced.chatId, 'chat-q');
  assert.equal(synced.paused, false);
  assert.deepEqual(synced.order, ['turn:q1']);
  assert.equal(synced.turns.length, 1);

  modernDaemon.queueStore.set('chat-q', {
    ...synced,
    dispatchedIds: ['q0'],
    activeQueueId: 'q-running',
  });
  const got = await client.getQueue('chat-q');
  assert.deepEqual(got.dispatchedIds, ['q0']);
  assert.equal(got.activeQueueId, 'q-running');

  const cleared = await client.clearQueue('chat-q');
  assert.equal(cleared, true);
  assert.equal(modernDaemon.queueStore.has('chat-q'), false);
  client.shutdownGraceful({ shutdownDaemon: false });

  // Verify listAllActiveSessions parses activeQueueId on session summaries
  const activeSnap = await listAllActiveSessions({ statePath, includeDraining: false, timeoutMs: 1500 });
  assert.equal(activeSnap.sessions.get('chat-q')?.session.activeQueueId, 'q-running');

  // 2. Older daemon: acpHostCapabilities=false, queue RPCs return null/false without hitting wire
  const legacyClient = new ClankerdClient({ endpoint: legacyDaemon.endpoint, token: legacyDaemon.token, ownsDaemon: false });
  await legacyClient.connect();
  assert.equal(legacyClient.acpHostCapabilities, false);
  assert.equal(legacyClient.supportsService('queue', 1), false);
  assert.equal(await legacyClient.syncQueue({ chatId: 'chat-old', turns: [] }), null);
  assert.equal(await legacyClient.getQueue('chat-old'), null);
  assert.equal(await legacyClient.clearQueue('chat-old'), false);
  assert.equal(legacyDaemon.receivedRpcs.filter((r) => String(r.method).startsWith('clanker/queue.')).length, 0);
  legacyClient.shutdownGraceful({ shutdownDaemon: false });
});

test('RustStreamEngine forwards workspaceRoots on start_turn, exposes daemonHandlesAcpCapabilities, and keeps host capability fallback', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-p2-ws-'));
  const rootA = path.join(tmp, 'root-a');
  const rootB = path.join(tmp, 'root-b');
  fs.mkdirSync(rootA, { recursive: true });
  fs.mkdirSync(rootB, { recursive: true });
  fs.writeFileSync(path.join(rootA, 'note.txt'), 'hello-fallback', 'utf8');

  const modernDaemon = await startFakePhase2Daemon({
    acpHostCapabilities: true,
    attachPayloads: {
      'chat-ws': {
        chatId: 'chat-ws',
        active: true,
        turnId: 'turn-5',
        agent: 'claude',
        model: 'claude-sonnet-5-5',
        activeQueueId: 'q-attach-1',
        replayed: [],
        pendingApprovals: [],
      },
    },
  });
  let legacyCapReply = null;
  const legacyDaemon = await startFakePhase2Daemon({
    acpHostCapabilities: false,
    onCommand: (frame, send) => {
      if (frame.command?.type === 'start_turn') {
        if (frame.id) send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { started: true, pids: [] } });
        // Simulate older clankerd forwarding fs/read_text_file back to host
        send({
          v: 1,
          kind: 'req',
          id: 'cap-read-1',
          chatId: frame.chatId,
          method: 'fs/read_text_file',
          params: { path: path.join(rootA, 'note.txt') },
        });
        return true;
      }
      return false;
    },
  });

  t.after(async () => {
    await disconnectLocalDaemon();
    shutdownSharedDaemons({ shutdownDaemon: false });
    await modernDaemon.close();
    await legacyDaemon.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  // 1. Explicit workspaceRoots + daemonHandlesAcpCapabilities === true
  const engine = new RustStreamEngine({
    cwd: rootA,
    workspaceRoots: [rootA, rootB],
    chatId: 'chat-ws',
    locateImpl: () => ({ path: '/usr/bin/true', checked: [] }),
    clankerd: { endpoint: modernDaemon.endpoint, token: modernDaemon.token, ownsDaemon: false, requireDaemon: true },
  });
  await engine.connectDaemon();
  assert.equal(engine.daemonHandlesAcpCapabilities, true);

  engine.start({ agent: 'claude', prompt: 'Hello with roots', model: 'claude-sonnet-5-5' });
  await waitUntil(() => modernDaemon.receivedCommands.some((c) => c.command?.type === 'start_turn'));
  const start1 = modernDaemon.receivedCommands.find((c) => c.command?.type === 'start_turn');
  assert.deepEqual(start1.command.workspaceRoots, [rootA, rootB]);

  // Verify attachToExistingTurn parses activeQueueId on both return value and reattached event
  const reattachedEvents = [];
  engine.on('event', (ev) => { if (ev.type === 'reattached') reattachedEvents.push(ev); });
  const attachRes = await engine.attachToExistingTurn({ chatId: 'chat-ws', daemonEndpoint: modernDaemon.endpoint, daemonToken: modernDaemon.token });
  assert.equal(attachRes.activeQueueId, 'q-attach-1');
  assert.equal(reattachedEvents.at(-1)?.activeQueueId, 'q-attach-1');
  engine.detach();

  // 2. Default workspaceRoots ([cwd]) + legacy daemon (acpHostCapabilities === false) + fallback capability RPC
  const legacyEngine = new RustStreamEngine({
    cwd: rootA,
    chatId: 'chat-legacy',
    locateImpl: () => ({ path: '/usr/bin/true', checked: [] }),
    clankerd: { endpoint: legacyDaemon.endpoint, token: legacyDaemon.token, ownsDaemon: false, requireDaemon: true },
  });
  await legacyEngine.connectDaemon();
  assert.equal(legacyEngine.daemonHandlesAcpCapabilities, false);

  legacyEngine.start({ agent: 'claude', prompt: 'Fallback cap check', model: 'claude-sonnet-5-5' });
  await waitUntil(() => {
    legacyCapReply = legacyDaemon.receivedFrames.find((f) => f.kind === 'res' && f.id === 'cap-read-1') || null;
    return Boolean(legacyCapReply);
  });
  const start2 = legacyDaemon.receivedCommands.find((c) => c.command?.type === 'start_turn');
  assert.deepEqual(start2.command.workspaceRoots, [rootA]);
  assert.equal(legacyCapReply.ok, true);
  assert.equal(legacyCapReply.result.content, 'hello-fallback');
  legacyEngine.detach();
});

test('ChatRun.buildDaemonQueuePayload maps concrete models, pauses before Auto/unresolvable turns, preserves editing, and maps attachments', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-p2-payload-'));
  const sessionDir = path.join(tmp, 'session');
  const workspaceDir = path.join(tmp, 'ws');
  const attachDir = path.join(sessionDir, 'attachments');
  fs.mkdirSync(attachDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  const imgA = path.join(attachDir, 'a.png');
  const imgB = path.join(attachDir, 'b.png');
  fs.writeFileSync(imgA, 'png-a');
  fs.writeFileSync(imgB, 'png-b');

  const daemon = await startFakePhase2Daemon({ acpHostCapabilities: true, services: { queue: 1 } });
  const { ChatWindowManager, setStreamEngineForTests } = loadExtensionWithStub();

  class TestRustEngine extends RustStreamEngine {
    constructor(opts) {
      super({
        ...opts,
        workspaceRoots: [workspaceDir, path.join(tmp, 'extra')],
        locateImpl: () => ({ path: '/usr/bin/true', checked: [] }),
        clankerd: { endpoint: daemon.endpoint, token: daemon.token, ownsDaemon: false },
      });
    }
  }
  setStreamEngineForTests(TestRustEngine);

  const store = new ChatStore(sessionDir);
  const manager = new ChatWindowManager('/panel', {
    chatStore: store,
    workspaceDir,
    sessionDir,
    attachmentsDir: attachDir,
    getModels: () => ({ claude: 'claude-sonnet-5-5', codex: 'gpt-5.4' }),
    getPermissionMode: () => 'fullAccess',
    notifyHistory: () => {},
    onActivityChanged: () => {},
  });

  t.after(async () => {
    setStreamEngineForTests(null);
    manager.dispose();
    await disconnectLocalDaemon();
    shutdownSharedDaemons({ shutdownDaemon: false });
    await daemon.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  const run = manager.runFor(null);
  run.chat.sessions = { claude: { id: 'sess-claude-99', seen: 2 } };
  run.queuePaused = true;
  run.queue = [
    {
      id: 'q1',
      text: 'Catalog concrete model',
      modelId: 'claude-sonnet-5-5',
      queued: true,
      editing: false,
      attachments: [imgA, { path: imgB, name: 'b.png', size: 5 }],
    },
    {
      id: 'q2',
      text: 'Explicit provider:model spec',
      modelId: 'claude:claude-sonnet-4-6',
      queued: true,
      editing: true,
      planMode: true,
      attachments: [],
    },
    {
      id: 'q3',
      text: 'Auto routed turn',
      modelId: 'auto',
      queued: true,
      editing: false,
      attachments: [],
    },
    {
      id: 'q4',
      text: 'Unresolvable custom model',
      modelId: 'mystery-unresolvable-99',
      queued: true,
      editing: false,
      attachments: [],
    },
  ];
  run.queueOrder = ['turn:q1', 'turn:q2', 'turn:q3', 'turn:q4'];

  const payload = run.buildDaemonQueuePayload();
  assert.equal(payload.chatId, run.chat.id);
  assert.equal(payload.sessionDir, sessionDir);
  assert.equal(payload.paused, true);
  assert.deepEqual(payload.order, ['turn:q1', 'turn:q2', 'turn:q3', 'turn:q4']);
  assert.equal(payload.turns.length, 4);

  // q1: concrete catalog model, attachments mapped to string paths on dispatch while preserving metadata on turn
  const t1 = payload.turns[0];
  assert.equal(t1.id, 'q1');
  assert.equal(t1.pauseBefore, false);
  assert.equal(t1.editing, false);
  assert.deepEqual(t1.attachments, [imgA, { path: imgB, name: 'b.png', size: 5 }]);
  assert.equal(t1.dispatch.agent, 'claude');
  assert.equal(t1.dispatch.model, 'claude-sonnet-5-5');
  assert.equal(t1.dispatch.prompt, 'Catalog concrete model');
  assert.equal(t1.dispatch.cwd, workspaceDir);
  assert.deepEqual(t1.dispatch.workspaceRoots, [workspaceDir, path.join(tmp, 'extra')]);
  assert.deepEqual(t1.dispatch.attachments, [imgA, imgB]);
  assert.equal(t1.dispatch.inheritSessionId, true);
  assert.equal(t1.dispatch.resume, 'sess-claude-99');

  // q2: provider:model format, editing: true preserved, planMode: true preserved
  const t2 = payload.turns[1];
  assert.equal(t2.id, 'q2');
  assert.equal(t2.editing, true);
  assert.equal(t2.pauseBefore, false);
  assert.equal(t2.dispatch.agent, 'claude');
  assert.equal(t2.dispatch.model, 'claude-sonnet-4-6');
  assert.equal(t2.dispatch.planMode, true);

  // q3: Auto -> pauseBefore: true, dispatch: null
  const t3 = payload.turns[2];
  assert.equal(t3.id, 'q3');
  assert.equal(t3.pauseBefore, true);
  assert.equal(t3.dispatch, null);

  // q4: Unresolvable -> pauseBefore: true, dispatch: null
  const t4 = payload.turns[3];
  assert.equal(t4.id, 'q4');
  assert.equal(t4.pauseBefore, true);
  assert.equal(t4.dispatch, null);

  // Verify live sync over daemon RPC
  await run.streamEngine.connectDaemon();
  await run.syncQueueToDaemon({ immediate: true });
  const syncRpc = daemon.receivedRpcs.find((r) => r.method === 'clanker/queue.sync' && r.params?.chatId === run.chat.id);
  assert.ok(syncRpc, 'clanker/queue.sync RPC must be sent to daemon');
  assert.equal(syncRpc.params.turns.length, 4);
});

test('ChatRun reattach reconciles daemon dispatchedIds, activeQueueId, and paused=true without double-dispatching', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-p2-reconcile-'));
  const sessionDir = path.join(tmp, 'session');
  const workspaceDir = path.join(tmp, 'ws');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });

  const daemon = await startFakePhase2Daemon({
    acpHostCapabilities: true,
    services: { queue: 1 },
    sessions: [
      { chatId: 'chat-rec-1', active: true, turnId: 'turn-q2', agent: 'claude', model: 'claude-sonnet-5-5', activeQueueId: 'q2' },
      { chatId: 'chat-rec-2', active: false, turnId: 'turn-q1', agent: 'claude', model: 'claude-sonnet-5-5' },
    ],
    attachPayloads: {
      'chat-rec-1': {
        chatId: 'chat-rec-1',
        active: true,
        turnId: 'turn-q2',
        agent: 'claude',
        model: 'claude-sonnet-5-5',
        activeQueueId: 'q2',
        replayed: [
          { v: 1, kind: 'event', chatId: 'chat-rec-1', turnId: 'turn-q2', event: { type: 'delta', text: 'Working on q2', agent: 'claude' } },
        ],
        pendingApprovals: [],
      },
      'chat-rec-2': {
        chatId: 'chat-rec-2',
        active: true,
        turnId: 'turn-q1',
        agent: 'claude',
        model: 'claude-sonnet-5-5',
        // Replayed turn_complete arrives DURING attachToExistingTurn — must NOT double-dispatch q1!
        replayed: [
          { v: 1, kind: 'event', chatId: 'chat-rec-2', turnId: 'turn-q1', event: { type: 'delta', text: 'q1 finished detached', agent: 'claude' } },
          { v: 1, kind: 'event', chatId: 'chat-rec-2', turnId: 'turn-q1', event: { type: 'turn_complete', agent: 'claude' } },
        ],
        pendingApprovals: [],
      },
    },
    queueStates: {
      'chat-rec-1': {
        chatId: 'chat-rec-1',
        paused: true, // e.g., paused due to detached error or pauseBefore
        order: ['turn:q3'],
        turns: [{ id: 'q3', text: 'Third prompt', modelId: 'claude-sonnet-5-5' }],
        dispatchedIds: ['q1'],
        activeQueueId: 'q2',
      },
      'chat-rec-2': {
        chatId: 'chat-rec-2',
        paused: false,
        order: ['turn:q2'],
        turns: [{ id: 'q2', text: 'Second prompt', modelId: 'claude-sonnet-5-5' }],
        dispatchedIds: ['q1'],
        activeQueueId: null,
      },
    },
  });

  const { ChatWindowManager, setStreamEngineForTests } = loadExtensionWithStub();
  const startedPrompts = [];
  class TrackingRustEngine extends RustStreamEngine {
    constructor(opts) {
      super({
        ...opts,
        locateImpl: () => ({ path: '/usr/bin/true', checked: [] }),
        clankerd: { endpoint: daemon.endpoint, token: daemon.token, ownsDaemon: false },
      });
    }
    start(opts) {
      startedPrompts.push({ chatId: this.chatId, prompt: opts.prompt });
      return super.start(opts);
    }
  }
  setStreamEngineForTests(TrackingRustEngine);

  const store = new ChatStore(sessionDir);
  const now = new Date().toISOString();
  store.save({
    id: 'chat-rec-1',
    createdAt: now,
    updatedAt: now,
    messages: [
      { role: 'user', text: 'Initial prompt', at: now },
      { role: 'assistant', agent: 'claude', modelId: 'claude-sonnet-5-5-high', text: '', inProgress: true },
    ],
    turnQueue: {
      paused: false,
      order: ['turn:q1', 'turn:q2', 'turn:q3'],
      turns: [
        { id: 'q1', text: 'First queued', modelId: 'claude-sonnet-5-5-high', attachments: [] },
        { id: 'q2', text: 'Second queued', modelId: 'claude-sonnet-5-5-high', attachments: [] },
        { id: 'q3', text: 'Third prompt', modelId: 'claude-sonnet-5-5-high', attachments: [] },
      ],
    },
  });
  store.save({
    id: 'chat-rec-2',
    createdAt: now,
    updatedAt: now,
    messages: [
      { role: 'user', text: 'Initial prompt 2', at: now },
      { role: 'assistant', agent: 'claude', modelId: 'claude-sonnet-5-5-high', text: '', inProgress: true },
    ],
    turnQueue: {
      paused: false,
      order: ['turn:q1', 'turn:q2'],
      turns: [
        { id: 'q1', text: 'Already finished q1', modelId: 'claude-sonnet-5-5-high', attachments: [] },
        { id: 'q2', text: 'Next prompt q2', modelId: 'claude-sonnet-5-5-high', attachments: [] },
      ],
    },
  });

  const manager = new ChatWindowManager('/panel', {
    chatStore: store,
    workspaceDir,
    sessionDir,
    attachmentsDir: path.join(sessionDir, 'attachments'),
    getModels: () => ({ claude: 'claude-sonnet-5-5' }),
    getPermissionMode: () => 'fullAccess',
    notifyHistory: () => {},
    onActivityChanged: () => {},
  });

  t.after(async () => {
    setStreamEngineForTests(null);
    manager.dispose();
    await disconnectLocalDaemon();
    shutdownSharedDaemons({ shutdownDaemon: false });
    await daemon.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  const activeMap = new Map([
    ['chat-rec-1', {
      chatId: 'chat-rec-1',
      daemon: { endpoint: daemon.endpoint, token: daemon.token, pid: daemon.pid, draining: false },
      session: { chatId: 'chat-rec-1', active: true, turnId: 'turn-q2', agent: 'claude', model: 'claude-sonnet-5-5', activeQueueId: 'q2' },
    }],
    ['chat-rec-2', {
      chatId: 'chat-rec-2',
      daemon: { endpoint: daemon.endpoint, token: daemon.token, pid: daemon.pid, draining: false },
      session: { chatId: 'chat-rec-2', active: true, turnId: 'turn-q1', agent: 'claude', model: 'claude-sonnet-5-5' },
    }],
  ]);

  manager.recoverCrashedChats(activeMap);

  // Case 1: chat-rec-1 strips q1 (dispatchedIds) & q2 (activeQueueId), adopts paused: true, keeps q3
  const run1 = manager.runs.get('chat-rec-1');
  assert.ok(run1);
  let queueNotified = 0;
  run1.hosts.add({
    panel: { title: '', webview: { postMessage: () => {} } },
    postTurnQueue: () => { queueNotified++; },
  });
  await run1.reattachPromise;

  assert.deepEqual(run1.queue.map((q) => q.id), ['q3']);
  assert.deepEqual(run1.queueOrder, ['turn:q3']);
  assert.equal(run1.queuePaused, true);
  assert.ok(queueNotified >= 1, 'webview must be notified after queue reconciliation');
  store.flush('chat-rec-1');
  const saved1 = store.load('chat-rec-1');
  assert.deepEqual(saved1.turnQueue.turns.map((q) => q.id), ['q3']);
  assert.equal(saved1.turnQueue.paused, true);

  // Even when q2 finishes live, paused: true must prevent q3 from launching and never double-dispatch q1/q2
  daemon.broadcast({ v: 1, kind: 'event', chatId: 'chat-rec-1', turnId: 'turn-q2', event: { type: 'turn_complete', agent: 'claude' } });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(startedPrompts.filter((p) => p.chatId === 'chat-rec-1').length, 0);

  // Case 2: chat-rec-2 received turn_complete during replay — q1 must be stripped BEFORE drain, so ONLY q2 starts!
  const run2 = manager.runs.get('chat-rec-2');
  assert.ok(run2);
  await run2.reattachPromise;
  await waitUntil(() => startedPrompts.some((p) => p.chatId === 'chat-rec-2'));
  const chat2Starts = startedPrompts.filter((p) => p.chatId === 'chat-rec-2');
  assert.equal(chat2Starts.length, 1);
  assert.ok(chat2Starts[0].prompt.includes('Next prompt q2'), 'must dispatch q2, never double-dispatch q1');
  assert.equal(chat2Starts.some((p) => p.prompt.includes('Already finished q1')), false);
});

test('Reload/deactivate detach preserves daemon queue without clearQueue, whereas explicit chat delete calls clearQueue', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-p2-lifecycle-'));
  const sessionDir = path.join(tmp, 'session');
  const workspaceDir = path.join(tmp, 'ws');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });

  const daemon = await startFakePhase2Daemon({ acpHostCapabilities: true, services: { queue: 1 } });
  const { ChatWindowManager, setStreamEngineForTests } = loadExtensionWithStub();

  class TestRustEngine extends RustStreamEngine {
    constructor(opts) {
      super({
        ...opts,
        locateImpl: () => ({ path: '/usr/bin/true', checked: [] }),
        clankerd: { endpoint: daemon.endpoint, token: daemon.token, ownsDaemon: false },
      });
    }
  }
  setStreamEngineForTests(TestRustEngine);

  const store = new ChatStore(sessionDir);
  const manager = new ChatWindowManager('/panel', {
    chatStore: store,
    workspaceDir,
    sessionDir,
    attachmentsDir: path.join(sessionDir, 'attachments'),
    getModels: () => ({ claude: 'claude-sonnet-5-5' }),
    getPermissionMode: () => 'fullAccess',
    notifyHistory: () => {},
    onActivityChanged: () => {},
  });

  t.after(async () => {
    setStreamEngineForTests(null);
    await disconnectLocalDaemon();
    shutdownSharedDaemons({ shutdownDaemon: false });
    await daemon.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  // 1. Active surviving run with queued follow-up -> manager.dispose() (reload/deactivate)
  const survivingRun = manager.runFor(null);
  const survivingId = survivingRun.chat.id;
  await survivingRun.streamEngine.connectDaemon();
  survivingRun.streamEngine.start({ agent: 'claude', prompt: 'Running turn', model: 'claude-sonnet-5-5' });
  survivingRun.turn = { agentId: 'claude', startedAt: Date.now() };
  survivingRun.enqueue({ id: 'q-survive', text: 'Keep running after close', modelId: 'claude-sonnet-5-5', attachments: [], queued: true });

  // Dispose manager (simulates VS Code reload / deactivate)
  manager.dispose();
  await disconnectLocalDaemon();
  await waitUntil(() => daemon.receivedRpcs.some((r) => r.method === 'clankerd/detach_session' && r.params?.chatId === survivingId));

  assert.equal(
    daemon.receivedRpcs.some((r) => r.method === 'clanker/queue.clear' && r.params?.chatId === survivingId),
    false,
    'deactivate/detach must NOT call clanker/queue.clear',
  );
  const lastSync = daemon.receivedRpcs.filter((r) => r.method === 'clanker/queue.sync' && r.params?.chatId === survivingId).at(-1);
  assert.ok(lastSync, 'detach must flush clanker/queue.sync before disconnecting');
  assert.equal(lastSync.params.paused, false, 'surviving daemon queue must remain unpaused on detach');
  assert.deepEqual(lastSync.params.turns.map((x) => x.id), ['q-survive']);
  assert.equal(daemon.queueStore.has(survivingId), true, 'daemon queue must remain intact after detach');

  // 2. Explicit chat deletion -> MUST call clanker/queue.clear
  const manager2 = new ChatWindowManager('/panel', {
    chatStore: store,
    workspaceDir,
    sessionDir,
    attachmentsDir: path.join(sessionDir, 'attachments'),
    getModels: () => ({ claude: 'claude-sonnet-5-5' }),
    getPermissionMode: () => 'fullAccess',
    notifyHistory: () => {},
    onActivityChanged: () => {},
  });
  t.after(() => manager2.dispose());

  const doomedRun = manager2.runFor(null);
  const doomedId = doomedRun.chat.id;
  await doomedRun.streamEngine.connectDaemon();
  doomedRun.queuePaused = true;
  doomedRun.enqueue({ id: 'q-delete', text: 'Delete me', modelId: 'claude-sonnet-5-5', attachments: [], queued: true });
  await doomedRun.syncQueueToDaemon({ immediate: true });
  assert.equal(daemon.queueStore.has(doomedId), true);

  await manager2.deleteChat(doomedId);
  await waitUntil(() => daemon.receivedRpcs.some((r) => r.method === 'clanker/queue.clear' && r.params?.chatId === doomedId));
  assert.equal(daemon.queueStore.has(doomedId), false, 'explicit chat delete must clear daemon queue');
});
