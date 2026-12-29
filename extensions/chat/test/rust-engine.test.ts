'use strict';

// Phase 3 integration tests for `RustStreamEngine` (`extensions/chat/lib/rust-engine.ts`):
// - Mid-turn SIGKILL crash recovery (zero orphans, no duplicate sends, clean Node fallback)
// - Silent-fallback guard (`requireRustCore: true`) vs graceful missing-binary fallback (`false`)
// - Per-turn Node routing for v0.4 Node-only turns (Groq)
// - Single shared `clanker-core` sidecar multiplexing concurrent chats
// - `experimentalRustCore` setting & `CLANKER_RUST_CORE` override precedence

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

require('./model-fixture.ts').seedModels();
const {
  RustStreamEngine,
  resolveCoreBinary,
  isRustCoreEnabled,
  shutdownSharedCore,
} = require('../lib/rust-engine.ts');
const {
  createFakeCliBins,
  isPidAlive,
  waitUntil,
} = require('./fake-cli/engine-adapter.ts');

const CORE_BIN = resolveCoreBinary({ allowDevTarget: true });

function runTurn(engine, startOptions, { timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const events = [];
    const timer = setTimeout(() => {
      engine.off('event', listener);
      reject(new Error(`Turn timed out (${startOptions.agent}); saw: ${JSON.stringify(events)}`));
    }, timeoutMs);
    const listener = (event) => {
      events.push(JSON.parse(JSON.stringify(event)));
      if (event.type === 'turn_complete') {
        clearTimeout(timer);
        engine.off('event', listener);
        resolve(events);
      }
    };
    engine.on('event', listener);
    engine.start(startOptions);
  });
}

test('isRustCoreEnabled honors CLANKER_RUST_CORE env override and experimentalRustCore setting', () => {
  const prev = process.env.CLANKER_RUST_CORE;
  try {
    delete process.env.CLANKER_RUST_CORE;
    assert.equal(isRustCoreEnabled(() => false), false);
    assert.equal(isRustCoreEnabled(() => true), true);

    process.env.CLANKER_RUST_CORE = '1';
    assert.equal(isRustCoreEnabled(() => false), true);

    process.env.CLANKER_RUST_CORE = '0';
    assert.equal(isRustCoreEnabled(() => true), false);
  } finally {
    if (prev === undefined) delete process.env.CLANKER_RUST_CORE;
    else process.env.CLANKER_RUST_CORE = prev;
  }
});

test('RustStreamEngine refuses silent fallback when requireRustCore is true and binary is missing', () => {
  assert.throws(
    () => new RustStreamEngine({
      cwd: process.cwd(),
      coreBinaryPath: path.join(os.tmpdir(), 'definitely-missing-clanker-core-bin'),
      requireRustCore: true,
    }),
    /Refusing silent fallback to Node/,
  );
});

test('RustStreamEngine falls back gracefully to Node when non-strict and no binary exists', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-rust-fallback-'));
  const binDir = path.join(root, 'bin');
  const cwd = path.join(root, 'ws');
  fs.mkdirSync(cwd, { recursive: true });
  const binaryPaths = createFakeCliBins(binDir);

  const prevBin = process.env.CLANKER_CORE_BIN;
  const prevRust = process.env.CLANKER_RUST_CORE;
  const prevEngine = process.env.CLANKER_TEST_ENGINE;
  const prevCargo = process.env.CARGO_TARGET_DIR;
  delete process.env.CLANKER_CORE_BIN;
  delete process.env.CLANKER_RUST_CORE;
  delete process.env.CLANKER_TEST_ENGINE;
  delete process.env.CARGO_TARGET_DIR;

  const engine = new RustStreamEngine({
    cwd,
    binaryPaths,
    locateImpl: (agent) => ({ agent, path: binaryPaths[agent] || null, checked: [] }),
    coreBinaryPath: path.join(root, 'missing-core'),
    requireRustCore: false,
    interactive: false,
    permissionMode: 'fullAccess',
  });

  t.after(() => {
    engine.dispose();
    if (prevBin !== undefined) process.env.CLANKER_CORE_BIN = prevBin;
    if (prevRust !== undefined) process.env.CLANKER_RUST_CORE = prevRust;
    if (prevEngine !== undefined) process.env.CLANKER_TEST_ENGINE = prevEngine;
    if (prevCargo !== undefined) process.env.CARGO_TARGET_DIR = prevCargo;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  const events = await runTurn(engine, { agent: 'claude', prompt: 'Fallback turn', model: 'claude-sonnet-5-5' });
  assert.match(events.find((e) => e.type === 'delta')?.text || '', /Fallback turn/);
  assert.equal(events.at(-1).type, 'turn_complete');
  assert.match(events.find((e) => e.type === 'notice')?.text || '', /not part of this installation.*backup engine/, 'the chat hears which engine runs');
  const second = await runTurn(engine, { agent: 'claude', prompt: 'Again', model: 'claude-sonnet-5-5' });
  assert.equal(second.some((e) => e.type === 'notice'), false, 'once is enough');
});

test('the backup engine is announced, the usual one is tried again, and a chat that keeps failing stays put', (t) => {
  const engine = new RustStreamEngine({ cwd: os.tmpdir(), requireRustCore: false, permissionMode: null });
  t.after(() => engine.dispose());
  const said = [];
  engine.on('event', (e) => { if (e.type === 'notice') said.push(e.text); });
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  t.after(() => { Date.now = realNow; });
  const claude = { agent: 'claude' };

  assert.equal(engine.effectivePermissionMode('codex'), 'ask', 'no setting is not full access');
  engine._activeAgent = 'claude'; engine._activeTurn = engine._turnDispatched = true;
  engine._onSidecarCrash('exit code 1');
  assert.match(said[0], /turn was interrupted.*clanker-core exited unexpectedly: exit code 1.*backup engine.*tried again in 1 min/);
  engine._retryUsualEngine();
  assert.equal(engine._shouldRouteToNode(claude), true);
  now += 61_000;
  engine._retryUsualEngine();
  assert.equal(engine._shouldRouteToNode(claude), false, 'the usual engine gets another try');
  engine._usualEngineAnswered();
  assert.match(said[1], /usual engine is running this chat again/);
  engine._usualEngineAnswered();
  assert.equal(said.length, 2);

  engine._useBackup('boom'); now += 121_000; engine._retryUsualEngine();
  assert.equal(engine._shouldRouteToNode(claude), false);
  engine._useBackup('boom'); now += 24 * 3_600_000; engine._retryUsualEngine();
  assert.match(said.at(-1), /failed 3 times.*until the window is reloaded/);
  assert.equal(engine._shouldRouteToNode(claude), true);
});

test('RustStreamEngine routes Groq turns to internal Node StreamEngine', async (t) => {
  const engine = new RustStreamEngine({
    cwd: process.cwd(),
    requireRustCore: false,
  });
  t.after(() => engine.dispose());

  let called = 0;
  const events = await runTurn(engine, {
    agent: 'groq',
    prompt: 'Hello Groq',
    model: 'llama-3.3-70b-versatile',
    groqRouter: {
      async call() {
        called += 1;
        return 'Groq routed response';
      },
    },
  });
  assert.equal(called, 1);
  assert.equal(events.find((e) => e.type === 'delta')?.text, 'Groq routed response');
  assert.equal(events.at(-1).type, 'turn_complete');
});

test('Single shared clanker-core process multiplexes two concurrent chats independently', { skip: !CORE_BIN }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-rust-mux-'));
  const binDir = path.join(root, 'bin');
  const cwd = path.join(root, 'ws');
  fs.mkdirSync(cwd, { recursive: true });
  const binaryPaths = createFakeCliBins(binDir);
  const locateImpl = (agent) => ({ agent, path: binaryPaths[agent] || null, checked: [] });

  const engineA = new RustStreamEngine({
    cwd,
    chatId: 'chat-mux-a',
    binaryPaths,
    locateImpl,
    coreBinaryPath: CORE_BIN,
    requireRustCore: true,
    interactive: false,
    permissionMode: 'fullAccess',
  });
  const engineB = new RustStreamEngine({
    cwd,
    chatId: 'chat-mux-b',
    binaryPaths,
    locateImpl,
    coreBinaryPath: CORE_BIN,
    requireRustCore: true,
    interactive: false,
    permissionMode: 'fullAccess',
  });

  t.after(async () => {
    engineA.dispose();
    engineB.dispose();
    shutdownSharedCore();
    if (process.platform === 'win32') await new Promise((r) => setTimeout(r, 150));
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 80 }); } catch { /* OS handle release */ }
  });

  assert.equal(engineA._corePid, engineB._corePid, 'both chats share one clanker-core OS process');

  const [evA, evB] = await Promise.all([
    runTurn(engineA, { agent: 'claude', prompt: 'ALPHA_CHAT_PROMPT', model: 'claude-sonnet-5-5' }),
    runTurn(engineB, { agent: 'copilot', prompt: 'BETA_CHAT_PROMPT', model: 'gpt-4.1' }),
  ]);

  assert.match(evA.find((e) => e.type === 'delta')?.text || '', /ALPHA_CHAT_PROMPT/);
  assert.doesNotMatch(evA.find((e) => e.type === 'delta')?.text || '', /BETA_CHAT_PROMPT/);
  assert.match(evB.find((e) => e.type === 'delta')?.text || '', /BETA_CHAT_PROMPT/);
  assert.doesNotMatch(evB.find((e) => e.type === 'delta')?.text || '', /ALPHA_CHAT_PROMPT/);
});

test('RustStreamEngine lazy Node fallback does not spawn a duplicate BridgeAgents poller or re-emit historical jobs', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-rust-bridge-dedup-'));
  const cwd = path.join(root, 'ws');
  const jobDir = path.join(cwd, '_work', 'clanker', 'old-council-job');
  fs.mkdirSync(jobDir, { recursive: true });
  const chatId = 'chat-bridge-dedup';
  fs.writeFileSync(path.join(jobDir, 'request.json'), JSON.stringify({
    id: 'council-old-claude',
    from: chatId,
    agent: 'claude',
    model: 'claude-opus-5-5',
    createdAt: new Date(Date.now() - 3600_000).toISOString(),
    cwd,
  }));
  fs.writeFileSync(path.join(jobDir, 'status.json'), JSON.stringify({
    state: 'done',
    startedAt: new Date(Date.now() - 3600_000).toISOString(),
    finishedAt: new Date(Date.now() - 3500_000).toISOString(),
  }));
  fs.writeFileSync(path.join(jobDir, 'result.md'), 'Historical council findings.');

  const engine = new RustStreamEngine({
    cwd,
    chatId,
    requireRustCore: false,
    useHostDaemon: false,
  });
  t.after(() => {
    engine.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  const starts = [];
  engine.on('event', (ev) => {
    if (ev?.type === 'subagent_start') starts.push(ev);
  });

  engine.bridgeAgents.poll(cwd);
  assert.equal(starts.length, 1, 'parent BridgeAgents emits historical job once');
  assert.equal(starts[0].historical, true, 'completed job discovered on poll is tagged historical');

  // Switching to Node StreamEngine (e.g. Antigravity CLI -> Gemini API key) must NOT spawn a second poller.
  const nodeEngine = engine._getNodeEngine();
  assert.equal(nodeEngine.bridgeTimer, null, 'delegated Node StreamEngine has no duplicate bridgeTimer');
  nodeEngine.bridgeAgents.poll(cwd);
  engine.bridgeAgents.poll(cwd);
  assert.equal(starts.length, 1, 'no duplicate subagent_start emitted after lazy Node engine creation');
});

test('the Rust engine starts Claude with the project\'s command rules, in Full Access too', { skip: !CORE_BIN || process.platform === 'win32' }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-rust-guard-'));
  const cwd = path.join(root, 'ws');
  fs.mkdirSync(path.join(cwd, '.clanker'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.clanker', 'hooks.json'), JSON.stringify({ hooks: [{ name: 'No deploys', event: 'PreToolUse', matcher: 'deploy', action: 'block' }] }));
  const seen = path.join(root, 'args.json');
  const fake = path.join(root, 'claude');
  fs.writeFileSync(fake, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(2)));\nconsole.log(JSON.stringify({ type: 'result', result: 'ok' }));\n`, { mode: 0o755 });
  const engine = new RustStreamEngine({ cwd, coreBinaryPath: CORE_BIN, isolatedSidecar: true, permissionMode: 'fullAccess', locateImpl: (agent) => ({ agent, path: fake, checked: [] }) });
  t.after(() => { engine.dispose(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 }); });
  await runTurn(engine, { agent: 'claude', prompt: 'hi', model: 'claude-sonnet-5-5' });
  const args = JSON.parse(fs.readFileSync(seen, 'utf8'));
  assert.ok(args.includes('--dangerously-skip-permissions'));
  assert.match(fs.readFileSync(args[args.indexOf('--settings') + 1], 'utf8'), /command-guard/);
});

test('shared clankerd disconnect reattaches to live turn instead of failing over to backup engine', async (t) => {
  const net = require('node:net');
  const crypto = require('node:crypto');
  const token = 'test-token-' + crypto.randomBytes(8).toString('hex');
  const endpoint = process.platform === 'win32'
    ? `\\\\.\\pipe\\clanker-reattach-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
    : path.join(os.tmpdir(), `clanker-reattach-${process.pid}-${crypto.randomBytes(4).toString('hex')}.sock`);

  let attachCount = 0;
  const server = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.method === 'clankerd/authenticate') {
          socket.write(`${JSON.stringify({
            v: 1,
            kind: 'res',
            id: msg.id,
            ok: true,
            result: { daemon: 'clankerd', version: '0.7.3', protocolVersion: 1, pid: process.pid, shared: true, core: { providers: ['codex'] } },
          })}\n`);
        } else if (msg.method === 'clankerd/attach_session') {
          attachCount += 1;
          socket.write(`${JSON.stringify({
            v: 1,
            kind: 'res',
            id: msg.id,
            ok: true,
            result: {
              chatId: msg.params.chatId,
              active: true,
              turnId: 'turn-live',
              agent: 'codex',
              snapshot: { text: 'Hello world from clankerd', completed: false },
              pendingApprovals: [],
            },
          })}\n`);
          // Stream the remainder and complete cleanly on the reattached connection.
          setTimeout(() => {
            socket.write(`${JSON.stringify({ v: 1, kind: 'event', chatId: msg.params.chatId, turnId: 'turn-live', event: { type: 'delta', text: ' — done!', agent: 'codex' } })}\n`);
            socket.write(`${JSON.stringify({ v: 1, kind: 'event', chatId: msg.params.chatId, turnId: 'turn-live', event: { type: 'turn_complete', agent: 'codex' } })}\n`);
          }, 20);
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(endpoint, resolve));
  t.after(() => {
    server.close();
    if (process.platform !== 'win32') { try { fs.unlinkSync(endpoint); } catch {} }
  });

  const engine = new RustStreamEngine({
    cwd: os.tmpdir(),
    chatId: 'chat-reattach-live',
    requireRustCore: false,
    clankerd: { endpoint, token, ownsDaemon: false },
  });
  t.after(() => engine.dispose());

  const events = [];
  let doneResolve;
  const done = new Promise((resolve) => { doneResolve = resolve; });
  engine.on('event', (ev) => {
    events.push(ev);
    if (ev.type === 'turn_complete') doneResolve(ev);
  });

  // Simulate mid-turn state where "Hello " was already emitted before the pipe closed.
  engine._activeAgent = 'codex';
  engine._activeTurn = true;
  engine._turnDispatched = true;
  engine._currentTurnId = 'turn-live';
  engine._onCoreEvent({ type: 'delta', text: 'Hello ', agent: 'codex' }, 'turn-live');

  engine._onSidecarCrash('clankerd connection closed', {
    fromDaemonDisconnect: true,
    ownsDaemon: false,
    endpoint,
    token,
  });

  const finalEvent = await done;
  assert.equal(attachCount, 1, 'reconnected and attached to the live clankerd session');
  assert.equal(finalEvent.interruptionReason, undefined, 'must not emit engine_stopped when daemon is still alive');
  assert.equal(engine._onBackup, false, 'must stay on clankerd instead of switching to Node backup');
  const fullText = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
  assert.equal(fullText, 'Hello world from clankerd — done!', 'emits only missing suffix plus subsequent live deltas');
});
