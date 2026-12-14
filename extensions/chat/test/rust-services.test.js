'use strict';

// JS <-> Rust differential & live-daemon integration tests for CORE-01 services:
//   - clanker/ping
//   - clanker/search.messages (via ChatStore.searchMessages + direct RPC)
//   - clanker/usage.summarize (via UsageHistoryAggregator.computeFromStoreAsync + direct RPC)
//   - clanker/cost.batch (exact differential parity against api-cost.js)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { spawnLocalDaemon, ClankerdClient, resolveDaemonBinary } = require('../lib/clankerd-client.js');
const {
  locateCoreBinary,
  verifyCoreHandshake,
  verifyCoreHandshakeAsync,
  CoreSidecarClient,
} = require('../lib/rust-engine.js');
const { UsageHistoryAggregator } = require('../lib/usage-history.js');
const { ChatStore } = require('../lib/chat-store.js');
const { ChatRecovery } = require('../lib/chat-recovery.js');
const { ProjectRegistry } = require('../lib/projects.js');
const { turnCost } = require('../lib/api-cost.js');
const { createRunState, reduceRoutine, reduceRoutineViaDaemon } = require('../lib/routine-reducer.js');

function findBuiltClankerd() {
  const binName = process.platform === 'win32' ? 'clankerd.exe' : 'clankerd';
  const candidates = [
    process.env.CARGO_TARGET_DIR ? path.join(process.env.CARGO_TARGET_DIR, 'debug', binName) : '',
    process.env.CARGO_TARGET_DIR ? path.join(process.env.CARGO_TARGET_DIR, 'release', binName) : '',
    path.join(os.homedir(), 'dev', 'clanker-cargo-target', 'debug', binName),
    path.join(os.homedir(), 'dev', 'clanker-cargo-target', 'release', binName),
    path.join(os.homedir(), 'dev', 'clanker-target', 'debug', binName),
    resolveDaemonBinary(),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

test('CORE-01: live clankerd Rust services match JS usage-history, api-cost, and chat-search-index', async (t) => {
  const bin = findBuiltClankerd();
  if (!bin) {
    t.skip('clankerd binary not built in CARGO_TARGET_DIR');
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-rust-svc-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const daemon = await spawnLocalDaemon({ daemonBinaryPath: bin, idleTimeoutMs: 30000 });
  const client = new ClankerdClient({ endpoint: daemon.endpoint, token: daemon.token });
  t.after(async () => {
    client.shutdownNow({ shutdownDaemon: true });
    await daemon.stop().catch(() => {});
  });
  await client.connect();

  // 1. Welcome & ping advertise all v1 services
  assert.equal(client.supportsService('ping', 1), true);
  assert.equal(client.supportsService('search', 1), true);
  assert.equal(client.supportsService('usage', 1), true);
  assert.equal(client.supportsService('cost', 1), true);
  assert.equal(client.supportsService('chats', 1), true);
  assert.equal(client.supportsService('scheduler', 1), true);
  assert.equal(client.supportsService('gateway', 1), true);
  assert.equal(client.supportsService('routine', 1), true);
  const ping = await client.servicePing();
  assert.equal(ping.pong, true);
  assert.equal(ping.services.routine, 1);

  // 2. Differential parity: clanker/cost.batch vs JS turnCost
  const now = Date.parse('2026-12-10T12:00:00.000Z');
  const items = [
    { model: 'claude-opus-5-5-high', usage: { fresh: 100000, cachedInput: 900000, cacheWrite: 50000, output: 20000 }, now },
    { model: 'gpt-6.1-sol-medium', usage: { fresh: 300000, cachedInput: 100000, output: 10000, peakPrompt: 300000 }, now },
    { model: 'gemini-4-argon', usage: { fresh: 500000, cachedInput: 0, output: 50000 }, now },
    { model: 'gemini-3.8-flash-high', usage: 1000000, now },
    { model: 'claude-sonnet-5-5', reportedUsd: 2.0, now },
    { model: 'unknown-model-xyz', usage: { fresh: 1000, output: 100 }, now },
  ];
  const batchRes = await client.costBatch({ items, livePrices: {}, now });
  assert.equal(batchRes.results.length, items.length);
  for (let i = 0; i < items.length; i++) {
    const jsRes = turnCost({ ...items[i], live: {} });
    const rsRes = batchRes.results[i];
    if (jsRes === null) {
      assert.equal(rsRes, null, `item ${i} must be null in both`);
    } else {
      assert.ok(rsRes, `item ${i} must be priced in Rust`);
      assert.equal(rsRes.source, jsRes.source, `item ${i} source mismatch`);
      assert.ok(Math.abs(rsRes.usd - jsRes.usd) < 1e-9, `item ${i} usd mismatch: js=${jsRes.usd} rs=${rsRes.usd}`);
    }
  }

  // 3. Differential parity: UsageHistoryAggregator via Rust daemon vs JS fallback
  const sessionDir = path.join(tmp, 'sessions');
  const store = new ChatStore(sessionDir);
  store.save({
    id: 'chat-a',
    agent: 'claude',
    projectId: 'p1',
    workContext: 'backend',
    updatedAt: '2026-12-10T10:00:00.000Z',
    messages: [
      { role: 'user', text: 'Build Rust service worker pool for Clanker' },
      {
        role: 'assistant',
        agent: 'claude',
        model: 'claude-opus-5-5-high',
        at: '2026-12-10T10:00:00.000Z',
        text: 'Wired bounded worker pool and clanker/usage.summarize RPC.',
        usage: { fresh: 100000, cachedInput: 900000, cacheWrite: 50000, output: 20000 },
      },
    ],
  });
  store.save({
    id: 'chat-b',
    agent: 'gemini',
    projectId: 'p2',
    workContext: 'cad',
    updatedAt: '2026-12-09T09:00:00.000Z',
    messages: [
      { role: 'user', text: 'Erkläre Übersicht der Konstruktionsreferenz' },
      {
        role: 'assistant',
        agent: 'gemini',
        model: 'gemini-4-neon-high',
        at: '2026-12-09T09:00:00.000Z',
        text: 'Turn 1 cumulative tokens.',
        usage: { fresh: 10000, cachedInput: 40000, output: 2000 },
      },
      {
        role: 'assistant',
        agent: 'gemini',
        model: 'gemini-4-neon-high',
        at: '2026-12-09T09:05:00.000Z',
        text: 'Turn 2 cumulative tokens (delta only).',
        usage: { fresh: 25000, cachedInput: 90000, output: 5000 },
      },
    ],
  });

  const projects = [
    { id: 'p1', name: 'Clanker Core' },
    { id: 'p2', name: 'CAD Bench' },
    { id: 'p3', name: 'Idle Project' },
  ];
  const jsAgg = new UsageHistoryAggregator();
  const rsAgg = new UsageHistoryAggregator();
  const jsSummary = jsAgg.computeFromStore({ chatStore: store, projects, livePrices: {}, range: '7d', now });
  const rsSummary = await rsAgg.computeFromStoreAsync({ chatStore: store, projects, livePrices: {}, range: '7d', now, daemonClient: client });

  assert.equal(rsSummary.totals.turns, jsSummary.totals.turns);
  assert.equal(rsSummary.totals.chats, jsSummary.totals.chats);
  assert.equal(rsSummary.totals.total, jsSummary.totals.total);
  assert.equal(rsSummary.totals.input, jsSummary.totals.input);
  assert.equal(rsSummary.totals.output, jsSummary.totals.output);
  assert.equal(rsSummary.totals.cacheRead, jsSummary.totals.cacheRead);
  assert.equal(rsSummary.totals.cacheWrite, jsSummary.totals.cacheWrite);
  assert.ok(Math.abs(rsSummary.totals.usd - jsSummary.totals.usd) < 1e-9, `usd mismatch: rs=${rsSummary.totals.usd} js=${jsSummary.totals.usd}`);
  assert.ok(Math.abs(rsSummary.totals.cacheSavingsUsd - jsSummary.totals.cacheSavingsUsd) < 1e-9);
  assert.deepEqual(rsSummary.idleProjects, jsSummary.idleProjects);
  assert.equal(rsSummary.byProvider.length, jsSummary.byProvider.length);
  assert.equal(rsSummary.byProject.length, jsSummary.byProject.length);
  assert.equal(rsSummary.series.length, jsSummary.series.length);

  // 4. Differential parity: ChatStore.searchMessages via Rust daemon vs JS inverted index
  const rsSearch = await store.searchMessages('worker pool', { daemonClient: client });
  const jsSearch = await store.searchMessages('worker pool', { daemonClient: null });
  assert.deepEqual([...rsSearch.keys()], ['chat-a']);
  assert.deepEqual([...rsSearch.keys()], [...jsSearch.keys()]);
  assert.equal(rsSearch.get('chat-a').matchCount, jsSearch.get('chat-a').matchCount);

  // Unicode German search + live chat overlay
  const liveChats = new Map([['live-1', { id: 'live-1', messages: [{ role: 'user', text: 'Erkläre Übersicht live' }] }]]);
  const rsUni = await store.searchMessages('erkläre übersicht', { liveChats, daemonClient: client });
  assert.equal(rsUni.has('chat-b'), true);
  assert.equal(rsUni.has('live-1'), true);

  // 5. Tier 2: Durable Rust ChatStore RPCs (save, list, load, private project filter, delete)
  const saved = await client.chatsSave({
    sessionDir: store.dir,
    chat: {
      id: 'chat-secret',
      title: 'Private Project',
      projectId: 'p-private',
      updatedAt: '2026-12-10T11:30:00.000Z',
      messages: [{ role: 'user', text: 'Hidden worker pool secret' }],
    },
  });
  assert.equal(saved.saved, true);
  assert.equal(saved.summary.id, 'chat-secret');
  const listed = await client.chatsList({ sessionDir: store.dir, excludeProjectIds: ['p-private'] });
  assert.equal(listed.chats.some((c) => c.id === 'chat-secret'), false);
  assert.equal(listed.chats.some((c) => c.id === 'chat-a'), true);
  const loaded = await client.chatsLoad({ sessionDir: store.dir, chatId: 'chat-secret' });
  assert.equal(loaded.chat.title, 'Private Project');

  // 6. Tier 2: Durable Rust Scheduler RPCs (upsert, list, evaluate, remove)
  const schedFile = path.join(tmp, 'scheduler-queue.json');
  const up = await client.schedulerUpsert({
    file: schedFile,
    task: {
      id: 'sched-tier2',
      model: 'claude',
      prompt: 'Overnight check',
      dispatchTrigger: 'fixed-time',
      dispatchTime: '2026-12-10T11:00:00.000Z',
      status: 'pending',
    },
  });
  assert.equal(up.total, 1);
  const evalRes = await client.schedulerEvaluate({ file: schedFile, now });
  assert.equal(evalRes.due.length, 1);
  assert.equal(evalRes.due[0].id, 'sched-tier2');

  // 7. Tier 2: Tokio HTTP Remote Gateway (loopback default, LAN guard, bearer auth, private isolation)
  await assert.rejects(() => client.gatewayStart({
    bind: '0.0.0.0',
    port: 0,
    allowLan: false,
    sessionDir: store.dir,
    schedulerFile: schedFile,
    privateProjectIds: ['p-private'],
  }));
  const gw = await client.gatewayStart({
    bind: '127.0.0.1',
    port: 0,
    allowLan: false,
    sessionDir: store.dir,
    schedulerFile: schedFile,
    privateProjectIds: ['p-private'],
  });
  assert.equal(gw.running, true);
  assert.ok(gw.url && gw.token);

  const health = await fetch(`${gw.url}/api/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).engine, 'clankerd-tokio');

  const unauth = await fetch(`${gw.url}/api/chats`);
  assert.equal(unauth.status, 401);

  const authHeaders = { Authorization: `Bearer ${gw.token}` };
  const chatsResp = await fetch(`${gw.url}/api/chats`, { headers: authHeaders });
  assert.equal(chatsResp.status, 200);
  const chatsJson = await chatsResp.json();
  assert.equal(chatsJson.chats.some((c) => c.id === 'chat-a'), true);
  assert.equal(chatsJson.chats.some((c) => c.id === 'chat-secret'), false);

  const privResp = await fetch(`${gw.url}/api/chats/chat-secret`, { headers: authHeaders });
  assert.equal(privResp.status, 404);

  const schedResp = await fetch(`${gw.url}/api/scheduler`, { headers: authHeaders });
  assert.equal(schedResp.status, 200);
  assert.equal((await schedResp.json()).total, 1);

  const stopped = await client.gatewayStop();
  assert.equal(stopped.running, false);

  // 8. Tier 3: Host-facing ChatStore, SchedulerQueue, and Gateway bridge helpers
  const viaStoreList = await store.listSummariesViaDaemon({ excludeProjectIds: ['p-private'], daemonClient: client });
  assert.equal(viaStoreList.source, 'clankerd');
  assert.equal(viaStoreList.chats.some((c) => c.id === 'chat-secret'), false);
  const viaStoreLoad = await store.loadViaDaemon('chat-secret', { daemonClient: client });
  assert.equal(viaStoreLoad.source, 'clankerd');
  assert.equal(viaStoreLoad.chat.title, 'Private Project');

  const { SchedulerQueue } = require('../lib/scheduler-queue.js');
  const sq = new SchedulerQueue({ sessionDir: tmp });
  const viaSchedEval = await sq.evaluateDueViaDaemon({ now, daemonClient: client });
  assert.equal(viaSchedEval.source, 'clankerd');
  assert.equal(viaSchedEval.due.length, 1);
  assert.equal(viaSchedEval.due[0].id, 'sched-tier2');
  sq.dispose();

  const { getDaemonGatewayBridge } = require('../lib/clankerd-client.js');
  const gwBridge = getDaemonGatewayBridge(client);
  assert.ok(gwBridge);
  assert.equal((await gwBridge.status()).running, false);

  assert.equal((await client.schedulerRemove({ file: schedFile, id: 'sched-tier2' })).removed, true);
  assert.equal((await client.chatsDelete({ sessionDir: store.dir, chatId: 'chat-secret' })).deleted, true);

  // 9. Differential parity: clanker/routine.reduce via live clankerd vs JS reduceRoutine
  const routineDef = {
    version: 1,
    id: 'routine-rpc-test',
    title: 'RPC Parity Routine',
    sourcePath: null,
    baseBranch: null,
    stagingBranch: null,
    defaults: { model: 'claude' },
    schedule: null,
    steps: [
      {
        kind: 'turn',
        id: 'step-1',
        title: 'Inspect',
        model: 'claude',
        retries: null,
        timeoutMinutes: null,
        prompt: 'Inspect repository.',
        promptFile: null,
      },
    ],
  };
  const initRun = createRunState({
    runId: 'run-parity-1',
    routine: routineDef,
    parentChatId: 'chat-a',
    now: now - 5000,
  });
  const startEvent = { type: 'START', now };
  const jsStep1 = reduceRoutine(initRun, startEvent);
  const rsStep1 = await reduceRoutineViaDaemon(initRun, startEvent, { daemonClient: client });
  assert.equal(rsStep1.source, 'clankerd');
  assert.deepEqual(rsStep1.effects, jsStep1.effects);
  assert.equal(rsStep1.state.status, jsStep1.state.status);
  assert.equal(rsStep1.state.counters.turnsDispatched, jsStep1.state.counters.turnsDispatched);

  const doneEvent = { type: 'LANE_TURN_DONE', laneId: 'step-1', summary: 'Clean', attempt: 1, now: now + 1000 };
  const jsStep2 = reduceRoutine(jsStep1.state, doneEvent);
  const rsStep2 = await reduceRoutineViaDaemon(rsStep1.state, doneEvent, { daemonClient: client });
  assert.equal(rsStep2.source, 'clankerd');
  assert.deepEqual(rsStep2.effects, jsStep2.effects);
  assert.equal(rsStep2.state.lanes['step-1'].status, 'verifying');
});

test('Multi-call clankerd core binary resolution, handshake, and stdio NDJSON command', async (t) => {
  const bin = findBuiltClankerd();
  if (!bin) {
    t.skip('clankerd binary not built in CARGO_TARGET_DIR');
    return;
  }

  // 1. Explicit missing coreBinaryPath must NOT silently fall back to clankerd.
  assert.equal(
    locateCoreBinary({ coreBinaryPath: path.join(os.tmpdir(), 'definitely-missing-clanker-core-xyz'), daemonBinaryPath: bin }),
    null,
  );

  // 2. When standalone clanker-core is absent, locateCoreBinary falls back to `{ binary: clankerd, prefixArgs: ['core'] }`.
  const prevCoreEnv = process.env.CLANKER_CORE_BIN;
  const prevTargetEnv = process.env.CARGO_TARGET_DIR;
  const prevRustEnv = process.env.CLANKER_RUST_CORE;
  const prevTestEng = process.env.CLANKER_TEST_ENGINE;
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-multicall-'));
  t.after(() => {
    if (prevCoreEnv === undefined) delete process.env.CLANKER_CORE_BIN; else process.env.CLANKER_CORE_BIN = prevCoreEnv;
    if (prevTargetEnv === undefined) delete process.env.CARGO_TARGET_DIR; else process.env.CARGO_TARGET_DIR = prevTargetEnv;
    if (prevRustEnv === undefined) delete process.env.CLANKER_RUST_CORE; else process.env.CLANKER_RUST_CORE = prevRustEnv;
    if (prevTestEng === undefined) delete process.env.CLANKER_TEST_ENGINE; else process.env.CLANKER_TEST_ENGINE = prevTestEng;
    fs.rmSync(emptyDir, { recursive: true, force: true });
  });
  delete process.env.CLANKER_CORE_BIN;
  process.env.CARGO_TARGET_DIR = emptyDir;
  delete process.env.CLANKER_RUST_CORE;
  delete process.env.CLANKER_TEST_ENGINE;

  const fallbackTarget = locateCoreBinary({ daemonBinaryPath: bin });
  if (fallbackTarget && fallbackTarget.prefixArgs.length === 1) {
    assert.equal(fallbackTarget.binary, path.resolve(bin));
    assert.deepEqual(fallbackTarget.prefixArgs, ['core']);
  }

  // 3. Direct multi-call target `{ binary: clankerd, prefixArgs: ['core'] }` passes sync & async handshakes.
  const multiTarget = { binary: bin, prefixArgs: ['core'] };
  const hsSync = verifyCoreHandshake(multiTarget);
  assert.equal(hsSync.protocolVersion, 1);
  assert.ok(Array.isArray(hsSync.providers) && hsSync.providers.includes('claude'));

  const hsAsync = await verifyCoreHandshakeAsync(multiTarget);
  assert.deepEqual(hsAsync, hsSync);

  // 4. CoreSidecarClient spawns `clankerd core` over stdio NDJSON and answers `active_pids`.
  const sidecar = new CoreSidecarClient(multiTarget, hsSync, { sharedKey: null });
  t.after(() => sidecar.shutdownNow());
  sidecar.ensureStarted();
  const res = await sidecar.sendCommand(null, null, { type: 'active_pids' }, { expectReply: true });
  assert.ok(Array.isArray(res.pids));
});

test('Rust clankerd RPCs stay active when ChatRecovery has normal mirrored backups, and fall back only for recovery-only snapshots', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-recovery-rpc-'));
  const sessionDir = path.join(tmp, 'sessions');
  const archiveDir = path.join(tmp, 'recovery');
  const recovery = new ChatRecovery(sessionDir, archiveDir);
  const store = new ChatStore(sessionDir, recovery);
  t.after(async () => {
    store.flush();
    await recovery.flush().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  assert.equal(store.hasAnyChats(), false);
  assert.equal(store.hasRecoveryOnlySnapshots(), false);

  store.save({
    id: 'chat-mirrored',
    title: 'Mirrored Chat',
    agent: 'claude',
    projectId: 'p1',
    updatedAt: '2026-12-10T10:00:00.000Z',
    messages: [
      { role: 'user', text: 'Rust search should still run with recovery enabled' },
      {
        role: 'assistant',
        agent: 'claude',
        model: 'claude-opus-5-5-high',
        at: '2026-12-10T10:00:00.000Z',
        text: 'Confirmed mirrored recovery backup does not block clankerd.',
        usage: { fresh: 1000, output: 200 },
      },
    ],
  });
  await recovery.flush();

  // Recovery holds a mirrored backup, yet every backed-up chat also lives in `store.dir`.
  assert.equal(recovery.list().length, 1);
  assert.equal(store.hasAnyChats(), true);
  assert.equal(store.hasRecoveryOnlySnapshots(), false);

  const calls = { search: 0, list: 0, load: 0, usage: 0 };
  const fakeDaemon = {
    async searchMessages() {
      calls.search++;
      return { matches: { 'chat-mirrored': { role: 'user', agent: null, snippet: 'Rust search', matchCount: 1 } } };
    },
    async chatsList() {
      calls.list++;
      return { chats: [{ id: 'chat-mirrored', title: 'Mirrored Chat' }], quarantined: 0 };
    },
    async chatsLoad({ chatId }) {
      calls.load++;
      return { chat: { id: chatId, title: 'From Daemon' } };
    },
    async usageSummarize() {
      calls.usage++;
      return { totals: { turns: 1, chats: 1, total: 1200, input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, usd: 0.01, cacheSavingsUsd: 0 }, byProvider: [], byProject: [], series: [], idleProjects: [] };
    },
  };

  const searchRes = await store.searchMessages('Rust search', { daemonClient: fakeDaemon });
  assert.equal(calls.search, 1, 'searchMessages must call clankerd when recovery only mirrors live chats');
  assert.equal(searchRes.has('chat-mirrored'), true);

  const listRes = await store.listSummariesViaDaemon({ daemonClient: fakeDaemon });
  assert.equal(calls.list, 1, 'listSummariesViaDaemon must call clankerd when recovery only mirrors live chats');
  assert.equal(listRes.source, 'clankerd');

  const loadRes = await store.loadViaDaemon('chat-mirrored', { daemonClient: fakeDaemon });
  assert.equal(calls.load, 1, 'loadViaDaemon must call clankerd when recovery only mirrors live chats');
  assert.equal(loadRes.source, 'clankerd');
  assert.equal(loadRes.chat.title, 'From Daemon');

  const agg = new UsageHistoryAggregator();
  const usageRes = await agg.computeFromStoreAsync({ chatStore: store, projects: [], livePrices: {}, range: '7d', now: Date.parse('2026-12-10T12:00:00.000Z'), daemonClient: fakeDaemon });
  assert.equal(calls.usage, 1, 'usageSummarize must call clankerd when recovery only mirrors live chats');
  assert.equal(usageRes.totals.turns, 1);

  // Now delete the live file directly so the chat is recovery-only: RPCs must fall back cleanly to JS.
  const liveFile = store.fileFor('chat-mirrored');
  fs.unlinkSync(liveFile);
  const bak = `${liveFile}.bak`;
  if (fs.existsSync(bak)) fs.unlinkSync(bak);

  assert.equal(store.hasRecoveryOnlySnapshots(), true);
  assert.equal(store.hasAnyChats(), true);

  const fallbackList = await store.listSummariesViaDaemon({ daemonClient: fakeDaemon });
  assert.equal(calls.list, 1, 'listSummariesViaDaemon must skip clankerd when recovery-only snapshots exist');
  assert.equal(fallbackList.source, 'js');
  assert.equal(fallbackList.chats.some((c) => c.id === 'chat-mirrored'), true);

  // `list()` restores the missing file from recovery, so unlink again to test usage & load fallbacks independently.
  if (fs.existsSync(liveFile)) fs.unlinkSync(liveFile);
  if (fs.existsSync(bak)) fs.unlinkSync(bak);
  assert.equal(store.hasRecoveryOnlySnapshots(), true);

  const fallbackUsage = await agg.computeFromStoreAsync({ chatStore: store, projects: [], livePrices: {}, range: '7d', now: Date.parse('2026-12-10T12:00:00.000Z'), daemonClient: fakeDaemon });
  assert.equal(calls.usage, 1, 'usageSummarize must skip clankerd when recovery-only snapshots exist');
  assert.equal(fallbackUsage.totals.turns, 1);

  if (fs.existsSync(liveFile)) fs.unlinkSync(liveFile);
  if (fs.existsSync(bak)) fs.unlinkSync(bak);
  assert.equal(store.hasRecoveryOnlySnapshots(), true);

  const fallbackLoad = await store.loadViaDaemon('chat-mirrored', { daemonClient: fakeDaemon });
  assert.equal(calls.load, 1, 'loadViaDaemon must skip clankerd when recovery-only snapshots exist');
  assert.equal(fallbackLoad.source, 'js');
  assert.equal(fallbackLoad.chat?.id, 'chat-mirrored', 'JS fallback must return the loaded chat object, not null');

  // Once JS recovery restores the live file, `hasRecoveryOnlySnapshots()` clears and clankerd re-engages.
  assert.equal(store.hasRecoveryOnlySnapshots(), false);
  const restoredList = await store.listSummariesViaDaemon({ daemonClient: fakeDaemon });
  assert.equal(calls.list, 2);
  assert.equal(restoredList.source, 'clankerd');
});

test('ProjectRegistry caches list() in memory and invalidates on write or external disk updates', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-proj-cache-'));
  const folderA = path.join(tmp, 'proj-a');
  const folderB = path.join(tmp, 'proj-b');
  fs.mkdirSync(folderA, { recursive: true });
  fs.mkdirSync(folderB, { recursive: true });
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const reg = new ProjectRegistry(tmp);
  const p1 = reg.add('Alpha', folderA);
  const first = reg.list();
  assert.equal(first.length, 1);
  // Mutating returned object must not corrupt the in-memory cache.
  first[0].name = 'Mutated';
  assert.equal(reg.get(p1.id).name, 'Alpha');

  // Writing via registry updates the cache immediately.
  const p2 = reg.add('Beta', folderB);
  assert.equal(reg.list().length, 2);
  assert.equal(reg.get(p2.id).name, 'Beta');

  // External file modification invalidates cache via stat stamp.
  const external = [{ id: p1.id, name: 'ExternalAlpha', root: p1.root }];
  fs.writeFileSync(reg.file, JSON.stringify(external, null, 2) + '\n', 'utf8');
  assert.equal(reg.list().length, 1);
  assert.equal(reg.get(p1.id).name, 'ExternalAlpha');
});
