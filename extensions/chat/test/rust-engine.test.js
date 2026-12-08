'use strict';

// Phase 3 integration tests for `RustStreamEngine` (`ai-chat-panel/lib/rust-engine.js`):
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

require('./model-fixture').seedModels();
const {
  RustStreamEngine,
  resolveCoreBinary,
  isRustCoreEnabled,
  shutdownSharedCore,
} = require('../lib/rust-engine.js');
const {
  createFakeCliBins,
  isPidAlive,
  waitUntil,
} = require('./fake-cli/engine-adapter.js');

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

test('Mid-turn SIGKILL of clanker-core reaps child+grandchild, never duplicates send, and falls back to Node cleanly', { skip: !CORE_BIN }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-rust-crash-'));
  const binDir = path.join(root, 'bin');
  const cwd = path.join(root, 'ws');
  fs.mkdirSync(cwd, { recursive: true });
  const binaryPaths = createFakeCliBins(binDir);
  const pidFile = path.join(root, 'grandchild.pid');
  let grandchildPid = null;

  const engine = new RustStreamEngine({
    cwd,
    chatId: 'chat-crash-1',
    binaryPaths,
    locateImpl: (agent) => ({ agent, path: binaryPaths[agent] || null, checked: [] }),
    coreBinaryPath: CORE_BIN,
    requireRustCore: true,
    isolatedSidecar: true,
    interactive: false,
    permissionMode: 'fullAccess',
  });

  t.after(() => {
    engine.dispose();
    if (grandchildPid && isPidAlive(grandchildPid)) {
      try { process.kill(grandchildPid, 'SIGKILL'); } catch { /* gone */ }
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
  });

  const crashEvents = [];
  const sawToolStart = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for tool_start')), 5000);
    const onEv = (ev) => {
      if (ev.type === 'tool_start') {
        clearTimeout(timer);
        engine.off('event', onEv);
        resolve();
      }
    };
    engine.on('event', onEv);
  });

  const sawCrashComplete = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for interrupted turn_complete')), 5000);
    const onEv = (ev) => {
      crashEvents.push(ev);
      if (ev.type === 'turn_complete') {
        clearTimeout(timer);
        engine.off('event', onEv);
        resolve(ev);
      }
    };
    engine.on('event', onEv);
  });

  engine.start({
    agent: 'claude',
    prompt: `SPAWN_GRANDCHILD:${pidFile}`,
    model: 'claude-sonnet-5-5',
  });

  await sawToolStart;
  grandchildPid = await waitUntil(() => {
    if (!fs.existsSync(pidFile)) return null;
    const n = Number(fs.readFileSync(pidFile, 'utf8').trim());
    return Number.isInteger(n) && n > 1 ? n : null;
  }, { timeoutMs: 4000, label: 'grandchild pid file' });

  const corePid = engine._corePid;
  assert.ok(corePid > 1, 'clanker-core must be running');
  assert.equal(isPidAlive(grandchildPid), true, 'grandchild alive before SIGKILL');

  // Force-kill clanker-core mid-turn with SIGKILL.
  process.kill(corePid, 'SIGKILL');

  const done = await sawCrashComplete;
  assert.equal(done.type, 'turn_complete');
  assert.equal(done.interrupted, true);
  assert.equal(crashEvents.filter((e) => e.type === 'turn_complete').length, 1, 'exactly one turn_complete');
  assert.equal(
    crashEvents.filter((e) => e.type === 'notice' && /clanker-core exited unexpectedly/i.test(e.text)).length,
    1,
    'exactly one crash notice',
  );

  // Confirm zero orphans: both clanker-core and grandchild must be dead.
  await waitUntil(() => !isPidAlive(corePid), { timeoutMs: 3000, label: 'clanker-core dead' });
  await waitUntil(() => !isPidAlive(grandchildPid), { timeoutMs: 4000, label: 'grandchild reaped after SIGKILL' });

  // Wait briefly to confirm no duplicate send occurs automatically.
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(crashEvents.filter((e) => e.type === 'turn_complete').length, 1, 'no duplicate dispatch after crash');

  // Subsequent turn seamlessly runs on Node fallback without throwing.
  const recoveryEvents = await runTurn(engine, {
    agent: 'claude',
    prompt: 'Post-crash Node recovery',
    model: 'claude-sonnet-5-5',
  });
  assert.match(recoveryEvents.find((e) => e.type === 'delta')?.text || '', /Post-crash Node recovery/);
  assert.equal(recoveryEvents.at(-1).type, 'turn_complete');
  assert.equal(Boolean(recoveryEvents.at(-1).interrupted), false);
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

  t.after(() => {
    engineA.dispose();
    engineB.dispose();
    shutdownSharedCore();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 40 });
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

  // Initial poll on RustStreamEngine discovers the historical job once (tagged historical: true).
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
