'use strict';

// Offline tests for `extensions/chat/lib/clankerd-client.ts` and optional `clankerd` wiring in
// `extensions/chat/lib/rust-engine.ts`:
// - Authenticated Unix domain socket / Windows named-pipe NDJSON round-trip against a fake daemon
// - Bearer-token rejection & protocol version mismatch rejection
// - Byte-safe split UTF-8, CRLF, and oversized frame handling
// - Host Capability RPC (`agy_trajectory_read` + reserved `fs/*` -> `METHOD_NOT_IMPLEMENTED`)
// - Clean fallback to stdio `clanker-core` when daemon is unreachable (`requireDaemon: false`)
// - Strict `requireDaemon: true` refusing silent fallback
// - Multi-chat multiplexing on one shared daemon connection + mid-turn crash recovery
// - Default v0.4 stdio `clanker-core` transport preservation when daemon is not enabled

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

require('./model-fixture.ts').seedModels();
const {
  ClankerdClient,
  NdjsonByteFramer,
  connectWithFallback,
  defaultClankerdEndpoint,
  defaultSharedStatePath,
  readSharedDaemonState,
  isWindowsPipe,
  resolveDaemonConfig,
  isClankerdEnabled,
  resolveDaemonBinary,
  spawnLocalDaemon,
  shutdownSharedDaemons,
} = require('../lib/clankerd-client.ts');
const {
  RustStreamEngine,
  resolveCoreBinary,
  shutdownSharedCore,
} = require('../lib/rust-engine.ts');
const { createFakeCliBins } = require('./fake-cli/engine-adapter.ts');

const CORE_BIN = resolveCoreBinary({ allowDevTarget: true });
const DAEMON_BIN = resolveDaemonBinary({ allowDevTarget: true });

function makeTestEndpoint(prefix = 'clankerd-test') {
  const tag = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  if (process.platform === 'win32') {
    return { endpoint: `\\\\.\\pipe\\${prefix}-${tag}`, dir: null };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  return { endpoint: path.join(dir, 'daemon.sock'), dir };
}

/** Lightweight offline fake `clankerd` server speaking v1 auth + NDJSON envelopes. */
async function startFakeClankerd({
  token = 'secret-test-token',
  protocolVersion = 1,
  providers = ['claude', 'codex', 'copilot', 'gemini'],
  onCommand = null,
  onCapabilityResponse = null,
} = {}) {
  const { endpoint, dir } = makeTestEndpoint();
  const sockets = new Set();
  const receivedFrames = [];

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
        let frame;
        try {
          frame = JSON.parse(line);
        } catch {
          send({ v: 1, kind: 'res', id: 'parse', ok: false, error: { code: 'PARSE_ERROR', message: 'Malformed JSON' } });
          socket.end();
          return;
        }
        receivedFrames.push(frame);

        if (!authenticated) {
          const validReq = frame.kind === 'req'
            && frame.method === 'clankerd/authenticate'
            && frame.params?.scheme === 'bearer'
            && frame.params?.token === token;
          if (!validReq) {
            send({
              v: 1,
              kind: 'res',
              id: frame.id || 'clankerd:auth',
              ok: false,
              error: { code: 'UNAUTHENTICATED', message: 'Invalid or missing bearer token' },
            });
            socket.end();
            return;
          }
          authenticated = true;
          send({
            v: 1,
            kind: 'res',
            id: frame.id || 'clankerd:auth',
            ok: true,
            result: {
              daemon: 'clankerd',
              version: '0.5.0-fake',
              protocolVersion,
              pid: process.pid,
              core: {
                name: 'clanker-core',
                version: '0.5.0-fake',
                protocolVersion,
                providers,
                capabilities: {
                  hostRpc: ['agy_trajectory_read'],
                  reservedHostRpc: ['fs/read_text_file', 'terminal/create'],
                  acpEvents: true,
                  acpClient: true,
                },
              },
            },
          });
          return;
        }

        if (frame.kind === 'res') {
          onCapabilityResponse?.(frame, send, socket);
          return;
        }

        if (frame.kind === 'cmd') {
          if (onCommand) {
            onCommand(frame, send, socket);
            return;
          }
          // Default echo behavior for `start_turn` and standard acks.
          if (frame.command?.type === 'start_turn') {
            if (frame.id) send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { started: true, pids: [] } });
            send({
              v: 1,
              kind: 'event',
              chatId: frame.chatId,
              turnId: frame.turnId,
              event: { type: 'delta', text: `daemon:${frame.command.prompt}`, agent: frame.command.agent },
            });
            send({
              v: 1,
              kind: 'event',
              chatId: frame.chatId,
              turnId: frame.turnId,
              event: { type: 'turn_complete', agent: frame.command.agent },
            });
          } else if (frame.id) {
            send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { ok: true } });
          }
        }
      });
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, () => {
      if (process.platform !== 'win32') {
        try { fs.chmodSync(endpoint, 0o600); } catch { /* ignore */ }
      }
      resolve();
    });
  });

  return {
    endpoint,
    token,
    receivedFrames,
    sockets,
    dropAllClients() {
      for (const s of [...sockets]) {
        try { s.destroy(); } catch { /* ignore */ }
      }
    },
    async close() {
      for (const s of [...sockets]) {
        try { s.destroy(); } catch { /* ignore */ }
      }
      await new Promise((resolve) => server.close(() => resolve()));
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function runTurn(engine, startOptions, { timeoutMs = 6000 } = {}) {
  return new Promise((resolve, reject) => {
    const events = [];
    const timer = setTimeout(() => {
      engine.off('event', onEvent);
      reject(new Error(`Turn timed out (${startOptions.agent}); saw: ${JSON.stringify(events)}`));
    }, timeoutMs);
    const onEvent = (ev) => {
      events.push(JSON.parse(JSON.stringify(ev)));
      if (ev.type === 'turn_complete') {
        clearTimeout(timer);
        engine.off('event', onEvent);
        resolve(events);
      }
    };
    engine.on('event', onEvent);
    engine.start(startOptions);
  });
}

test('defaultClankerdEndpoint and resolveDaemonConfig preserve v0.4 stdio default and format Unix/Windows endpoints', () => {
  const winPipe = defaultClankerdEndpoint({ env: { USERNAME: 'alex' }, platform: 'win32' });
  assert.equal(isWindowsPipe(winPipe), true);
  assert.equal(winPipe, '\\\\.\\pipe\\clankerd-alex');

  const unixSock = defaultClankerdEndpoint({ env: {}, platform: 'linux', suffix: '1000' });
  assert.equal(isWindowsPipe(unixSock), false);
  assert.ok(unixSock.endsWith('clankerd-1000.sock'));

  // Default config without daemon opt-in MUST stay stdio.
  assert.deepEqual(resolveDaemonConfig({}, {}), { enabled: false, mode: 'stdio' });

  // Explicit opt-in via clankerd object enables daemon mode.
  const cfg = resolveDaemonConfig({ clankerd: { endpoint: '/tmp/test.sock', token: 'tok' } }, {});
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.mode, 'auto');
  assert.equal(cfg.requireDaemon, false);
  assert.equal(cfg.endpoint, '/tmp/test.sock');
  assert.equal(cfg.token, 'tok');
});

test('NdjsonByteFramer handles split multi-byte UTF-8, CRLF, and oversized frame recovery', () => {
  const framer = new NdjsonByteFramer(32);
  const lines = [];
  const errors = [];

  const emoji = Buffer.from('{"t":"🚀"}\r\n', 'utf8');
  // Split right inside the 4-byte UTF-8 sequence for 🚀.
  framer.push(emoji.subarray(0, 8), (l) => lines.push(l), (e) => errors.push(e));
  framer.push(emoji.subarray(8), (l) => lines.push(l), (e) => errors.push(e));

  // Push an oversized frame (>32 bytes) followed by a valid frame.
  framer.push(Buffer.from(`${'x'.repeat(50)}\n{"ok":true}\n`, 'utf8'), (l) => lines.push(l), (e) => errors.push(e));

  assert.deepEqual(lines, ['{"t":"🚀"}', '{"ok":true}']);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /exceeded 32 bytes/);
});

test('ClankerdClient rejects bad bearer tokens and unsupported protocol versions', async (t) => {
  const daemon = await startFakeClankerd({ token: 'good-token' });
  t.after(() => daemon.close());

  const badAuth = new ClankerdClient({ endpoint: daemon.endpoint, token: 'wrong-token' });
  t.after(() => badAuth.shutdownNow());

  await assert.rejects(
    () => badAuth.connect(),
    (err) => (err.code === 'UNAUTHENTICATED' || err.code === 'UNAUTHORIZED') && /Invalid or missing bearer token/i.test(err.message),
  );
  assert.equal(badAuth.dead, true);

  const wrongProtoDaemon = await startFakeClankerd({ token: 'good-token', protocolVersion: 2 });
  t.after(() => wrongProtoDaemon.close());

  const badProto = new ClankerdClient({ endpoint: wrongProtoDaemon.endpoint, token: 'good-token' });
  t.after(() => badProto.shutdownNow());

  await assert.rejects(
    () => badProto.connect(),
    (err) => err.code === 'DAEMON_PROTOCOL_MISMATCH',
  );
});

test('ClankerdClient authenticates, handles host capability RPCs, and rejects reserved methods', async (t) => {
  const capReplies = [];
  let resolveCapDone;
  const capDone = new Promise((r) => { resolveCapDone = r; });

  const daemon = await startFakeClankerd({
    token: 'cap-token',
    onCommand(frame, send) {
      if (frame.command?.type === 'active_pids') {
        // Trigger both an implemented capability RPC and a reserved ACP host capability RPC.
        send({
          v: 1,
          kind: 'req',
          id: 'req-agy-1',
          chatId: frame.chatId,
          method: 'agy_trajectory_read',
          params: { mode: 'latest_idx', conversationId: 'conv-1' },
        });
        send({
          v: 1,
          kind: 'req',
          id: 'req-fs-1',
          chatId: frame.chatId,
          method: 'fs/read_text_file',
          params: { path: '/home/user/workspace/a.txt' },
        });
        send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { pids: [process.pid] } });
      }
    },
    onCapabilityResponse(frame) {
      capReplies.push(frame);
      if (capReplies.length === 2) resolveCapDone();
    },
  });
  t.after(() => daemon.close());

  const client = new ClankerdClient({ endpoint: daemon.endpoint, token: 'cap-token' });
  t.after(() => client.shutdownNow());

  const fakeEngine = {
    _coreState: null,
    _updateCoreState(pids, idleWarm) { this._coreState = { pids, idleWarm }; },
    async _handleAgyTrajectoryRead(params) {
      assert.equal(params.mode, 'latest_idx');
      return { idx: 7 };
    },
    _onCoreEvent() {},
    _onSidecarCrash() {},
    emit() {},
  };
  client.registerEngine('chat-cap-1', fakeEngine);

  const hs = await client.connect();
  assert.equal(hs.name, 'clankerd');
  assert.equal(hs.protocolVersion, 1);
  assert.equal(client.pid, process.pid);

  const res = await client.sendCommand('chat-cap-1', null, { type: 'active_pids' }, { expectReply: true });
  assert.deepEqual(res, { pids: [process.pid] });
  assert.deepEqual(fakeEngine._coreState.pids, [process.pid]);

  await capDone;
  const agyRes = capReplies.find((r) => r.id === 'req-agy-1');
  const fsRes = capReplies.find((r) => r.id === 'req-fs-1');
  assert.deepEqual(agyRes, { v: 1, kind: 'res', id: 'req-agy-1', ok: true, result: { idx: 7 } });
  assert.equal(fsRes.ok, false);
  assert.equal(fsRes.error.code, 'METHOD_NOT_IMPLEMENTED');
});

test('connectWithFallback falls back cleanly to stdio when daemon is unreachable unless requireDaemon is true', async () => {
  const missingEndpoint = process.platform === 'win32'
    ? `\\\\.\\pipe\\clankerd-missing-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
    : path.join(os.tmpdir(), `clankerd-missing-${process.pid}-${crypto.randomBytes(4).toString('hex')}.sock`);

  let fallbackCalled = 0;
  const fakeStdio = { transport: 'stdio', handshake: { name: 'clanker-core', protocolVersion: 1, providers: ['claude'] } };

  const res = await connectWithFallback({
    endpoint: missingEndpoint,
    token: 'tok',
    connectTimeoutMs: 400,
    requireDaemon: false,
    createStdioFallback: () => {
      fallbackCalled += 1;
      return fakeStdio;
    },
  });

  assert.equal(fallbackCalled, 1);
  assert.equal(res.transport, 'stdio');
  assert.equal(res.client, fakeStdio);
  assert.ok(res.fallbackReason && res.fallbackReason.length > 0);

  await assert.rejects(
    () => connectWithFallback({
      endpoint: missingEndpoint,
      token: 'tok',
      connectTimeoutMs: 400,
      requireDaemon: true,
    }),
    /clankerd/,
  );
});

test('RustStreamEngine multiplexes concurrent chats over fake clankerd and recovers cleanly on mid-turn disconnect', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-daemon-engine-'));
  const binDir = path.join(root, 'bin');
  const cwd = path.join(root, 'ws');
  fs.mkdirSync(cwd, { recursive: true });
  const binaryPaths = createFakeCliBins(binDir);
  const locateImpl = (agent) => ({ agent, path: binaryPaths[agent] || null, checked: [] });

  let holdChatC = false;
  const daemon = await startFakeClankerd({
    token: 'mux-token',
    onCommand(frame, send) {
      if (frame.command?.type === 'start_turn') {
        if (frame.id) send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { started: true, pids: [] } });
        if (frame.command.prompt === 'HOLD_FOR_DISCONNECT') {
          holdChatC = true;
          send({
            v: 1,
            kind: 'event',
            chatId: frame.chatId,
            turnId: frame.turnId,
            event: { type: 'tool_start', toolId: 't1', name: 'execute', command: 'sleep' },
          });
          return;
        }
        send({
          v: 1,
          kind: 'event',
          chatId: frame.chatId,
          turnId: frame.turnId,
          event: { type: 'delta', text: `daemon-ok:${frame.command.prompt}`, agent: frame.command.agent },
        });
        send({
          v: 1,
          kind: 'event',
          chatId: frame.chatId,
          turnId: frame.turnId,
          event: { type: 'turn_complete', agent: frame.command.agent },
        });
      }
    },
  });

  const engineA = new RustStreamEngine({
    cwd,
    chatId: 'daemon-chat-a',
    binaryPaths,
    locateImpl,
    clankerd: { endpoint: daemon.endpoint, token: daemon.token },
  });
  const engineB = new RustStreamEngine({
    cwd,
    chatId: 'daemon-chat-b',
    binaryPaths,
    locateImpl,
    clankerd: { endpoint: daemon.endpoint, token: daemon.token },
  });

  t.after(async () => {
    engineA.dispose();
    engineB.dispose();
    shutdownSharedDaemons();
    shutdownSharedCore();
    await daemon.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  const connA = await engineA.connectDaemon();
  assert.equal(connA.transport, 'daemon');

  const [evA, evB] = await Promise.all([
    runTurn(engineA, { agent: 'claude', prompt: 'FIRST_DAEMON_TURN', model: 'claude-sonnet-5-5' }),
    runTurn(engineB, { agent: 'copilot', prompt: 'SECOND_DAEMON_TURN', model: 'gpt-4.1' }),
  ]);

  assert.equal(engineA._transport, 'daemon');
  assert.equal(engineB._transport, 'daemon');
  assert.equal(evA.find((e) => e.type === 'delta')?.text, 'daemon-ok:FIRST_DAEMON_TURN');
  assert.equal(evB.find((e) => e.type === 'delta')?.text, 'daemon-ok:SECOND_DAEMON_TURN');

  // Now simulate mid-turn daemon disconnect on engineA.
  const crashEvents = [];
  const sawTool = new Promise((resolve) => {
    const onEv = (ev) => {
      if (ev.type === 'tool_start') {
        engineA.off('event', onEv);
        resolve();
      }
    };
    engineA.on('event', onEv);
  });
  const sawInterrupted = new Promise((resolve) => {
    const onEv = (ev) => {
      crashEvents.push(ev);
      if (ev.type === 'turn_complete') {
        engineA.off('event', onEv);
        resolve(ev);
      }
    };
    engineA.on('event', onEv);
  });

  engineA.start({ agent: 'claude', prompt: 'HOLD_FOR_DISCONNECT', model: 'claude-sonnet-5-5' });
  await sawTool;
  assert.equal(holdChatC, true);

  daemon.dropAllClients();
  const crashDone = await sawInterrupted;
  assert.equal(crashDone.interrupted, true);
  assert.equal(crashEvents.filter((e) => e.type === 'turn_complete').length, 1);

  // Subsequent turn falls back cleanly to Node without throwing.
  const postCrash = await runTurn(engineA, { agent: 'claude', prompt: 'Post-daemon fallback', model: 'claude-sonnet-5-5' });
  assert.match(postCrash.find((e) => e.type === 'delta')?.text || '', /Post-daemon fallback/);
});

test('RustStreamEngine transparently falls back from unreachable clankerd to stdio clanker-core (or Node)', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-daemon-fallback-'));
  const binDir = path.join(root, 'bin');
  const cwd = path.join(root, 'ws');
  fs.mkdirSync(cwd, { recursive: true });
  const binaryPaths = createFakeCliBins(binDir);
  const locateImpl = (agent) => ({ agent, path: binaryPaths[agent] || null, checked: [] });

  const missingEndpoint = process.platform === 'win32'
    ? `\\\\.\\pipe\\clankerd-down-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
    : path.join(root, 'down.sock');

  const engine = new RustStreamEngine({
    cwd,
    chatId: 'daemon-fallback-chat',
    binaryPaths,
    locateImpl,
    coreBinaryPath: CORE_BIN || undefined,
    isolatedSidecar: true,
    permissionMode: 'fullAccess',
    clankerd: {
      endpoint: missingEndpoint,
      token: 'unused',
      connectTimeoutMs: 300,
      requireDaemon: false,
    },
  });
  t.after(() => {
    engine.dispose();
    shutdownSharedDaemons();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  const diagnostics = [];
  engine.on('diagnostic', (d) => diagnostics.push(d.text));

  // Start synchronously without pre-connecting; the queued turn should transparently replay onto stdio clanker-core (or Node).
  const events = await runTurn(engine, {
    agent: 'claude',
    prompt: 'FALLBACK_OVER_STDIO',
    model: 'claude-sonnet-5-5',
  });

  assert.match(events.find((e) => e.type === 'delta')?.text || '', /FALLBACK_OVER_STDIO/);
  assert.equal(events.at(-1).type, 'turn_complete');
  assert.equal(Boolean(events.at(-1).interrupted), false);
  assert.equal(engine._transport, CORE_BIN ? 'stdio' : 'node');
  assert.ok(diagnostics.some((d) => /falling back to stdio clanker-core/i.test(d)));
});

test('isClankerdEnabled respects env overrides and setting fallback', () => {
  assert.equal(isClankerdEnabled(() => true, {}), true);
  assert.equal(isClankerdEnabled(() => false, {}), false);
  assert.equal(isClankerdEnabled(() => true, { CLANKER_USE_DAEMON: '0' }), false);
  assert.equal(isClankerdEnabled(() => false, { CLANKERD_ENABLED: '1' }), true);
});

test('Real Rust clankerd binary authenticates via clankerd/authenticate and executes a fake-CLI turn end-to-end', { skip: !DAEMON_BIN ? 'clankerd binary not built yet' : false }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-real-daemon-'));
  const binDir = path.join(root, 'bin');
  const cwd = path.join(root, 'ws');
  fs.mkdirSync(cwd, { recursive: true });
  const binaryPaths = createFakeCliBins(binDir);
  const locateImpl = (agent) => ({ agent, path: binaryPaths[agent] || null, checked: [] });

  const daemon = await spawnLocalDaemon({
    daemonBinaryPath: DAEMON_BIN,
    parentPid: process.pid,
    idleTimeoutMs: 30_000,
  });
  assert.ok(daemon && daemon.endpoint && daemon.token);
  t.after(async () => {
    shutdownSharedDaemons({ shutdownDaemon: false });
    await daemon.stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  const engine = new RustStreamEngine({
    cwd,
    chatId: 'real-clankerd-e2e',
    binaryPaths,
    locateImpl,
    isolatedSidecar: true,
    permissionMode: 'fullAccess',
    clankerd: {
      endpoint: daemon.endpoint,
      token: daemon.token,
      requireDaemon: true,
      ownsDaemon: false,
    },
  });
  t.after(() => engine.dispose());

  const connected = await engine.connectDaemon();
  assert.equal(connected.transport, 'daemon');
  assert.ok(connected.client.providers.has('claude'));
  assert.ok(Number.isInteger(connected.client.pid) && connected.client.pid > 1);

  const events = await runTurn(engine, {
    agent: 'claude',
    prompt: 'HELLO_REAL_CLANKERD',
    model: 'claude-sonnet-5-5',
  });
  assert.match(events.find((e) => e.type === 'delta')?.text || '', /HELLO_REAL_CLANKERD/);
  assert.equal(events.at(-1).type, 'turn_complete');
  assert.equal(Boolean(events.at(-1).interrupted), false);
  assert.equal(engine._transport, 'daemon');
});

test('ClankerdClient resolves shared state paths and speaks listSessions/attachSession/detachSession against real Rust clankerd', { skip: !DAEMON_BIN ? 'clankerd binary not built yet' : false }, async (t) => {
  assert.match(defaultSharedStatePath({ platform: 'linux', env: { XDG_RUNTIME_DIR: '/run/user/1000' } }), /clankerd\/session\.json$/);
  assert.match(defaultSharedStatePath({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' } }), /clankerd-shared\.json$/);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-shared-rpc-'));
  const statePath = path.join(root, 'session.json');
  fs.writeFileSync(statePath, JSON.stringify({ endpoint: '/tmp/s.sock', token: 'tok-123', pid: 42, protocolVersion: 1, startedAt: 100 }));
  assert.deepEqual(readSharedDaemonState(statePath), { endpoint: '/tmp/s.sock', token: 'tok-123', pid: 42, protocolVersion: 1, startedAt: 100 });

  const daemon = await spawnLocalDaemon({
    daemonBinaryPath: DAEMON_BIN,
    parentPid: process.pid,
    idleTimeoutMs: 30_000,
  });
  const client = new ClankerdClient({ endpoint: daemon.endpoint, token: daemon.token });
  t.after(async () => {
    client.shutdownGraceful({ shutdownDaemon: false });
    await daemon.stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  await client.connect();
  const listed = await client.listSessions();
  assert.ok(Array.isArray(listed.sessions));

  const attached = await client.attachSession('node-shared-chat', { replay: true });
  assert.equal(attached.chatId, 'node-shared-chat');
  assert.equal(attached.active, false);
  assert.ok(Array.isArray(attached.replayed));
  assert.ok(Array.isArray(attached.pendingApprovals));

  const detached = await client.detachSession('node-shared-chat');
  assert.equal(detached.chatId, 'node-shared-chat');
  assert.equal(detached.detached, true);
});
