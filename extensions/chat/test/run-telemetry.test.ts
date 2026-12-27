'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  LONG_RUN_THRESHOLD_MS,
  STOP_REASON_LABELS,
  normalizeStopReason,
  normalizePerRunConsumption,
  normalizeAccountQuota,
  buildRunTelemetry,
  shouldShowRunTelemetryInline,
  formatElapsedMs,
  formatTokenCount,
  formatUsd,
  formatResetTime,
  formatAccountQuotaCompact,
  formatRunTelemetryCompact,
  formatRunTelemetryDetails,
} = require('../lib/run-telemetry.ts');

const {
  noteConcurrentAccountRuns,
  countConcurrentAccountRuns,
  attachRunTelemetry,
} = require('../lib/turn-record.ts');

test('QUOTA-02: normalizeStopReason maps all canonical reasons, aliases, and precedence', () => {
  assert.deepEqual(normalizeStopReason({}), { reason: 'completed', label: 'Completed', abnormal: false });
  assert.deepEqual(normalizeStopReason({ interrupted: true }), { reason: 'interrupted', label: 'Stopped by user', abnormal: true });
  assert.deepEqual(normalizeStopReason({ quotaLimited: true }), { reason: 'quota_limit', label: 'Quota limit reached', abnormal: true });
  assert.deepEqual(normalizeStopReason({ timedOut: true }), { reason: 'timeout', label: 'Timed out', abnormal: true });
  assert.deepEqual(normalizeStopReason({ maxTurns: true }), { reason: 'max_turns', label: 'Max turns reached', abnormal: true });
  assert.deepEqual(normalizeStopReason({ error: 'upstream 503' }), { reason: 'error', label: 'Failed', abnormal: true });

  assert.equal(normalizeStopReason('api_cap').reason, 'quota_limit');
  assert.equal(normalizeStopReason('rate-limit').reason, 'quota_limit');
  assert.equal(normalizeStopReason('host_shutdown').reason, 'interrupted');
  assert.equal(normalizeStopReason('timed_out').reason, 'timeout');
  assert.equal(normalizeStopReason('max-turns').reason, 'max_turns');
  assert.equal(normalizeStopReason('failed').reason, 'error');

  assert.equal(normalizeStopReason({ interrupted: true, quotaLimited: true }).reason, 'quota_limit');
  assert.equal(normalizeStopReason({ interrupted: true, stopReason: 'api_cap' }).reason, 'quota_limit');
  assert.equal(Object.keys(STOP_REASON_LABELS).length, 6);
});

test('QUOTA-02: elapsed time calculation and formatting handle ms, seconds, minutes, hours, and ISO dates', () => {
  assert.equal(formatElapsedMs(0), '0s');
  assert.equal(formatElapsedMs(450), '<1s');
  assert.equal(formatElapsedMs(14_200), '14s');
  assert.equal(formatElapsedMs(134_000), '2m 14s');
  assert.equal(formatElapsedMs(245_000), '4m 05s');
  assert.equal(formatElapsedMs(3_900_000), '1h 05m');
  assert.equal(formatElapsedMs(null), '');
  assert.equal(formatElapsedMs(-10), '');

  const t = buildRunTelemetry({
    startedAt: '2026-12-14T18:00:00.000Z',
    endedAt: '2026-12-14T18:02:14.000Z',
    agent: 'claude',
    model: 'claude-opus-4-6',
    modelLabel: 'Claude Opus 4.6',
    accountId: 'work',
    accountLabel: 'Work',
  });
  assert.equal(t.elapsedMs, 134_000);
  assert.equal(t.modelLabel, 'Claude Opus 4.6');
  assert.equal(t.accountLabel, 'Work');

  const skewed = buildRunTelemetry({ startedAt: 2000, endedAt: 1000 });
  assert.equal(skewed.elapsedMs, 0);
});

test('QUOTA-02: perRun marks attributable ONLY when directly measured tokens/cost exist', () => {
  const measured = normalizePerRunConsumption({
    tokenUsage: { fresh: 12_000, output: 4_200, cachedInput: 32_000, cacheWrite: 0 },
    costUsd: 0.184,
  });
  assert.equal(measured.attributable, true);
  assert.deepEqual(measured.tokens, { input: 12_000, output: 4_200, cacheRead: 32_000, cacheWrite: 0, total: 48_200 });
  assert.equal(measured.costUsd, 0.184);

  const totalOnly = normalizePerRunConsumption({ tokenUsage: 15_000 });
  assert.equal(totalOnly.attributable, true);
  assert.equal(totalOnly.tokens.total, 15_000);
  assert.equal(totalOnly.costUsd, null);

  const costOnly = normalizePerRunConsumption({ costUsd: 0.042 });
  assert.equal(costOnly.attributable, true);
  assert.equal(costOnly.tokens, null);
  assert.equal(costOnly.costUsd, 0.042);

  // Provider emitted no token or cost counts -> MUST NOT fabricate attribution
  const none = normalizePerRunConsumption({});
  assert.equal(none.attributable, false);
  assert.equal(none.tokens, null);
  assert.equal(none.costUsd, null);

  const zero = normalizePerRunConsumption({ tokenUsage: { input: 0, output: 0 }, costUsd: 0 });
  assert.equal(zero.attributable, false);
  assert.equal(zero.tokens, null);

  // Explicitly estimated / account-delta guessed counts -> MUST reject attribution
  const guessed = normalizePerRunConsumption({ tokenUsage: { total: 50_000, fromAccountDelta: true } });
  assert.equal(guessed.attributable, false);
  assert.equal(guessed.tokens, null);

  const estimated = normalizePerRunConsumption({ tokenUsage: { input: 10_000, output: 2_000, estimated: true } });
  assert.equal(estimated.attributable, false);
  assert.equal(estimated.tokens, null);
});

test('QUOTA-02: accountQuota always tags scope account-wide, flags concurrent runs, and distinguishes 0% / unlimited / unavailable', () => {
  const nowMs = Date.parse('2026-12-14T18:00:00.000Z');
  const resetsAtSec = Math.floor((nowMs + (3 * 3600 + 12 * 60) * 1000) / 1000);

  const exhausted = normalizeAccountQuota(
    { remaining: 0, used: 100, resetsAt: resetsAtSec, windowMinutes: 300, windowLabel: '5h' },
    { agent: 'gemini', accountLabel: 'Personal', activeConcurrentRuns: 2 },
  );
  assert.equal(exhausted.scope, 'account-wide');
  assert.equal(exhausted.remainingPercent, 0);
  assert.equal(exhausted.exhausted, true);
  assert.equal(exhausted.unlimited, false);
  assert.equal(exhausted.unavailable, false);
  assert.equal(exhausted.concurrentRuns, 2);
  assert.equal(exhausted.sharedWithConcurrent, true);
  assert.equal(exhausted.resetsAt, resetsAtSec * 1000);
  assert.match(formatAccountQuotaCompact(exhausted, { now: nowMs }), /^Account-wide \(2 concurrent runs\): 0% left, resets in 3h 12m$/);

  const healthy = normalizeAccountQuota(
    { remaining: 62, used: 38, resetsAt: resetsAtSec, windowLabel: '5h', secondary: { remaining: 80, windowLabel: '7d' } },
    { agent: 'claude', accountLabel: 'Work', activeConcurrentRuns: 1 },
  );
  assert.equal(healthy.scope, 'account-wide');
  assert.equal(healthy.remainingPercent, 62);
  assert.equal(healthy.exhausted, false);
  assert.equal(healthy.concurrentRuns, 1);
  assert.equal(healthy.sharedWithConcurrent, false);
  assert.equal(healthy.secondary.remainingPercent, 80);
  assert.equal(healthy.secondary.windowLabel, '7d');

  const unlimited = normalizeAccountQuota(
    { state: 'unlimited', unlimited: true, remaining: null, resetsAt: null },
    { agent: 'grok', accountLabel: 'Heavy', activeConcurrentRuns: 1 },
  );
  assert.equal(unlimited.scope, 'account-wide');
  assert.equal(unlimited.unlimited, true);
  assert.equal(unlimited.unavailable, false);
  assert.equal(unlimited.exhausted, false);
  assert.equal(unlimited.remainingPercent, null);
  assert.equal(formatAccountQuotaCompact(unlimited), 'Account-wide: Unlimited');

  const unavailable = normalizeAccountQuota(
    { state: 'unavailable', unavailable: true, reason: 'Plan usage is not reported by CLI' },
    { agent: 'grok', accountLabel: 'Default', activeConcurrentRuns: 3 },
  );
  assert.equal(unavailable.scope, 'account-wide');
  assert.equal(unavailable.unlimited, false);
  assert.equal(unavailable.unavailable, true);
  assert.equal(unavailable.exhausted, false);
  assert.equal(unavailable.unavailableReason, 'Plan usage is not reported by CLI');
  assert.equal(unavailable.sharedWithConcurrent, true);
  assert.equal(formatAccountQuotaCompact(unavailable), 'Account-wide (3 concurrent runs): Quota unavailable');

  assert.equal(normalizeAccountQuota(null), null);
  assert.equal(normalizeAccountQuota({}), null);
});

test('QUOTA-02: compact & details formatting and inline visibility threshold', () => {
  const nowMs = Date.parse('2026-12-14T18:00:00.000Z');
  const resetsAtClock = Date.parse('2026-12-14T21:00:00.000Z');

  const longRun = buildRunTelemetry({
    startedAt: nowMs - 134_000,
    endedAt: nowMs,
    agent: 'claude',
    model: 'claude-opus-4-6',
    modelLabel: 'Claude Opus 4.6',
    accountId: 'work',
    accountLabel: 'Work',
    tokenUsage: { fresh: 10_000, output: 6_000, cachedInput: 32_000 },
    costUsd: 0.18,
    quotaSnapshot: { remaining: 62, resetsAt: resetsAtClock, windowLabel: '5h' },
    activeConcurrentRuns: 1,
  });
  assert.equal(shouldShowRunTelemetryInline(longRun), true);
  const compactLong = formatRunTelemetryCompact(longRun, { now: nowMs, resetStyle: 'clock', hourCycle: 'h23', timeZone: 'UTC' });
  assert.equal(compactLong, '2m 14s · Claude Opus 4.6 (Work) · 48k tok · $0.18 · Account-wide: 62% left (resets 21:00)');

  const stoppedRun = buildRunTelemetry({
    startedAt: nowMs - 245_000,
    endedAt: nowMs,
    agent: 'gemini',
    model: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon',
    accountId: 'personal',
    accountLabel: 'Personal',
    quotaLimited: true,
    stopDetail: 'Individual quota reached. Resets in 3h 12m.',
    quotaSnapshot: { remaining: 0, resetsAt: nowMs + (3 * 3600 + 12 * 60) * 1000, windowLabel: '5h' },
    activeConcurrentRuns: 2,
  });
  assert.equal(shouldShowRunTelemetryInline(stoppedRun), true);
  assert.equal(stoppedRun.perRun.attributable, false);
  const compactStopped = formatRunTelemetryCompact(stoppedRun, { now: nowMs });
  assert.equal(compactStopped, 'Stopped (Quota limit) · 4m 05s · Gemini 4 Neon (Personal) · Account-wide (2 concurrent runs): 0% left, resets in 3h 12m');

  const detailsStopped = formatRunTelemetryDetails(stoppedRun, { now: nowMs, timeZone: 'UTC', hourCycle: 'h23' });
  assert.match(detailsStopped, /Status: Quota limit reached/);
  assert.match(detailsStopped, /This run: Per-run token\/cost consumption not reported by provider/);
  assert.match(detailsStopped, /Account-wide \(shared across 2 concurrent runs\): 0% left/);
  assert.match(detailsStopped, /reflects all concurrent runs on this account, not solely this run/);

  const shortRun = buildRunTelemetry({
    startedAt: nowMs - (LONG_RUN_THRESHOLD_MS - 3000),
    endedAt: nowMs,
    agent: 'codex',
    modelLabel: 'GPT-5.3 Codex',
  });
  assert.equal(shouldShowRunTelemetryInline(shortRun), false);

  // Short turn with abnormal stop reason MUST show inline
  const shortInterrupted = buildRunTelemetry({
    startedAt: nowMs - 3000,
    endedAt: nowMs,
    agent: 'codex',
    modelLabel: 'GPT-5.3 Codex',
    interrupted: true,
  });
  assert.equal(shouldShowRunTelemetryInline(shortInterrupted), true);

  assert.equal(formatTokenCount(850), '850 tok');
  assert.equal(formatTokenCount(48_200), '48.2k tok');
  assert.equal(formatTokenCount(1_250_000), '1.3M tok');
  assert.equal(formatUsd(0.003), '<$0.01');
  assert.equal(formatUsd(0.18), '$0.18');
  assert.equal(formatResetTime(nowMs - 5000, { now: nowMs }), 'resetting');
  assert.equal(formatResetTime(nowMs + 30_000, { now: nowMs }), 'resets in <1m');
});

test('QUOTA-02: turn-record concurrent run tracking captures overlapping peers on the same provider+account only', () => {
  const runA = { turn: { agentId: 'gemini' }, turnAgent: 'gemini', turnAccountId: 'personal', turnPeakConcurrentRuns: 1 };
  const runB = { turn: { agentId: 'gemini' }, turnAgent: 'gemini', turnAccountId: 'personal', turnPeakConcurrentRuns: 1 };
  const runOtherAcct = { turn: { agentId: 'gemini' }, turnAgent: 'gemini', turnAccountId: 'work', turnPeakConcurrentRuns: 1 };
  const runOtherProvider = { turn: { agentId: 'claude' }, turnAgent: 'claude', turnAccountId: 'personal', turnPeakConcurrentRuns: 1 };
  const idleRun = { turn: null, starting: false, turnAgent: 'gemini', turnAccountId: 'personal', turnPeakConcurrentRuns: 1 };

  const allRuns = [runA, runOtherAcct, runOtherProvider, idleRun];
  assert.equal(noteConcurrentAccountRuns(allRuns, runA, { agent: 'gemini', accountId: 'personal' }), 1);
  assert.equal(runA.turnPeakConcurrentRuns, 1);

  allRuns.push(runB);
  assert.equal(noteConcurrentAccountRuns(allRuns, runB, { agent: 'gemini', accountId: 'personal' }), 2);
  assert.equal(runA.turnPeakConcurrentRuns, 2);
  assert.equal(runB.turnPeakConcurrentRuns, 2);
  assert.equal(runOtherAcct.turnPeakConcurrentRuns, 1);
  assert.equal(runOtherProvider.turnPeakConcurrentRuns, 1);

  // Even after runB finishes, runA still remembers peak overlap of 2
  runB.turn = null;
  assert.equal(countConcurrentAccountRuns(allRuns, runA, { agent: 'gemini', accountId: 'personal' }), 2);
  assert.equal(countConcurrentAccountRuns(allRuns, runOtherAcct, { agent: 'gemini', accountId: 'work' }), 1);

  const reply = { role: 'assistant', text: 'done' };
  const built = buildRunTelemetry({ elapsedMs: 20_000, agent: 'gemini' });
  attachRunTelemetry(reply, built);
  assert.equal(reply.runTelemetry, built);
});

test('QUOTA-02: ChatRun persists runTelemetry on chat.messages, emits on turn_complete, and flags concurrent runs', async (t) => {
  require('./model-fixture.ts').seedModels();
  const { ChatStore } = require('../lib/chat-store.ts');
  const { ProjectRegistry } = require('../lib/projects.ts');
  const { SchedulerQueue } = require('../lib/scheduler-queue.ts');
  const { fakeAccounts } = require('./auth-fixture.ts');

  class FakeEngine extends EventEmitter {
    constructor(options = {}) { super(); this.cwd = options.cwd; this.runs = []; this.running = false; }
    start(run) { this.runs.push(run); this.running = true; }
    emitStep(ev) { this.emit('event', ev); }
    complete(extra = {}) { this.running = false; this.emit('event', { type: 'turn_complete', ...extra }); }
    interrupt() { if (this.running) this.complete({ interrupted: true }); }
    dispose() {}
  }

  const futureResetSec = Math.floor((Date.now() + 2 * 3600_000) / 1000);
  const fakeQuotas = {
    claude: { remaining: 62, used: 38, resetsAt: futureResetSec, windowMinutes: 300, windowLabel: '5h' },
    gemini: { remaining: 0, used: 100, resetsAt: futureResetSec, windowMinutes: 300, windowLabel: '5h' },
    codex: { remaining: 88, used: 12, resetsAt: futureResetSec, windowMinutes: 300, windowLabel: '5h' },
  };

  const originalLoad = Module._load;
  const vscodeStub = {
    env: { language: 'en' },
    workspace: { getConfiguration: () => ({ get: (_k, fb) => fb }) },
    Uri: {
      file: (f) => ({ fsPath: f, toString: () => f }),
      joinPath: (b, ...p) => ({ fsPath: path.join(String(b), ...p), toString: () => path.join(String(b), ...p) }),
    },
  };
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    if (request === './lib/stream-engine.ts') return { StreamEngine: FakeEngine };
    if (request === './lib/quota-bridge.ts') {
      return {
        readQuotas: async () => fakeQuotas,
        cachedQuotas: () => fakeQuotas,
        claudeUsageAge: () => 0,
        recordClaudeUsage() {},
        recordUsageLimit() {},
        recordAntigravityLimit() {},
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  const extPath = require.resolve('../extension.ts');
  const prevCached = require.cache[extPath];
  delete require.cache[extPath];
  const { ChatWindowManager, ChatWindowHost, setStreamEngineForTests } = require('../extension.ts');
  Module._load = originalLoad;
  t.after(() => {
    if (prevCached) require.cache[extPath] = prevCached;
    else delete require.cache[extPath];
  });
  setStreamEngineForTests(FakeEngine);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-quota02-'));
  const workspace = path.join(dir, 'repo');
  const attachmentsDir = path.join(dir, 'attachments');
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(attachmentsDir, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const chatStore = new ChatStore(dir);
  const projects = new ProjectRegistry(dir);
  const proj = projects.add('Repo', workspace);
  const schedulerQueue = new SchedulerQueue({ workspaceDir: workspace, sessionDir: dir });
  const { accounts } = fakeAccounts({ agents: ['claude', 'codex', 'gemini'] });
  const deps = {
    sessionDir: dir,
    attachmentsDir,
    workspaceDir: workspace,
    chatStore,
    projects,
    schedulerQueue,
    cliAccounts: accounts,
    getModels: () => ({}),
    getPermissionMode: () => 'fullAccess',
    notifyHistory() {},
    notifySchedulerQueue() {},
  };
  const manager = new ChatWindowManager('/panel', deps);

  const makeHost = (run) => {
    const host = Object.create(ChatWindowHost.prototype);
    const events = [];
    Object.assign(host, {
      panel: { webview: { postMessage: (m) => events.push(m), asWebviewUri: (u) => u }, title: '' },
      extensionUri: '/panel',
      deps: { ...deps, chatWindowManager: manager },
      run: null,
      activeModelId: 'claude-sonnet-5-5-high',
      activeAgent: 'claude',
      lastRoutedAgent: 'claude',
      events,
    });
    host.attach(run);
    return host;
  };

  const run1 = manager.runFor(null, proj.id);
  const run2 = manager.runFor(null, proj.id);
  const host1 = makeHost(run1);
  const host2 = makeHost(run2);

  await run1.startTurn({ text: 'First long run', modelId: 'claude-sonnet-5-5-high', attachments: [] });
  await run2.startTurn({ text: 'Second overlapping run', modelId: 'claude-sonnet-5-5-high', attachments: [] });

  run1.streamEngine.emitStep({ type: 'delta', text: 'Answer from run 1', agent: 'claude' });
  run1.streamEngine.complete({
    agent: 'claude',
    usage: { fresh: 8000, output: 2000, cachedInput: 10000, cacheWrite: 0 },
    costUsd: 0.12,
  });

  const tc1 = host1.events.findLast((e) => e.type === 'turn_complete');
  assert.ok(tc1?.runTelemetry, 'turn_complete must carry runTelemetry');
  assert.equal(tc1.runTelemetry.stopReason, 'completed');
  assert.equal(tc1.runTelemetry.perRun.attributable, true);
  assert.equal(tc1.runTelemetry.perRun.tokens.total, 20_000);
  assert.equal(tc1.runTelemetry.accountQuota.scope, 'account-wide');
  assert.equal(tc1.runTelemetry.accountQuota.remainingPercent, 62);
  assert.equal(tc1.runTelemetry.accountQuota.concurrentRuns, 2);
  assert.equal(tc1.runTelemetry.accountQuota.sharedWithConcurrent, true);

  chatStore.flush();
  const saved1 = chatStore.load(run1.chat.id);
  const assistant1 = saved1.messages.findLast((m) => m.role === 'assistant');
  assert.deepEqual(assistant1.runTelemetry, tc1.runTelemetry);
  assert.ok(assistant1.historyRunId);
  assert.ok(Number.isInteger(assistant1.historyMetrics.firstTextMs));
  assert.equal(assistant1.historyMetrics.queueMs, 0);
  assert.equal(assistant1.hostVersion, require('../package.json').version);
  assert.equal(assistant1.historyStartedAt, assistant1.runTelemetry.startedAt);
  assert.equal(saved1.messages[tc1.replyIndex], assistant1, 'the window learns where the reply is stored, for reactions to it');

  run2.streamEngine.emitStep({ type: 'delta', text: "You've hit your session limit. Resets in 2h 0m.", agent: 'claude' });
  run2.streamEngine.complete({ agent: 'claude' });

  const tc2 = host2.events.findLast((e) => e.type === 'turn_complete');
  assert.ok(tc2?.runTelemetry, 'quota-stopped turn_complete must carry runTelemetry');
  assert.equal(tc2.runTelemetry.stopReason, 'quota_limit');
  assert.equal(tc2.runTelemetry.stopLabel, 'Quota limit reached');
  assert.equal(tc2.runTelemetry.perRun.attributable, false);
  assert.equal(tc2.runTelemetry.accountQuota.scope, 'account-wide');
  assert.equal(tc2.runTelemetry.accountQuota.remainingPercent, 0);
  assert.equal(tc2.runTelemetry.accountQuota.exhausted, true);
  assert.equal(tc2.runTelemetry.accountQuota.sharedWithConcurrent, true);
  assert.equal(tc2.runTelemetry.accountQuota.concurrentRuns, 2);

  const checks = require('../lib/post-turn-checks.ts');
  t.mock.method(checks, 'runPostTurnCommand', async () => ({ ok: false, exitCode: 2, durationMs: 41, output: 'sensitive diagnostic' }));
  run1.deps.postTurnStore = { resolveForProject: () => ({ mode: 'command', command: 'fake-check', onlySubstantive: false, autoFix: false }) };
  await run1.startTurn({ text: 'Still broken, please fix', modelId: 'claude-sonnet-5-5-high' });
  run1.streamEngine.emitStep({ type: 'delta', text: 'Changed', agent: 'claude' });
  run1.streamEngine.complete({ agent: 'claude' });
  await new Promise(resolve => setImmediate(resolve));
  chatStore.flush();
  const checked = chatStore.load(run1.chat.id).messages.findLast(m => m.role === 'assistant');
  assert.equal(checked.historyMetrics.followUpOf, assistant1.historyRunId);
  assert.equal(checked.historyMetrics.followUpKind, 'possibleCorrection');
  assert.deepEqual(checked.historyMetrics.verification, { status: 'failed', exitCode: 2, durationMs: 41 });
  assert.ok(!JSON.stringify(checked.historyMetrics).includes('sensitive'));

  const legacyChat = chatStore.create(proj.id);
  legacyChat.messages.push(
    { role: 'user', text: 'Legacy prompt', at: new Date().toISOString() },
    { role: 'assistant', text: 'Legacy reply', agent: 'claude', at: new Date().toISOString() },
  );
  chatStore.save(legacyChat);
  const reloadedLegacy = chatStore.load(legacyChat.id);
  assert.equal(reloadedLegacy.messages[1].runTelemetry, undefined);
  assert.equal(reloadedLegacy.messages[1].text, 'Legacy reply');
});

test('history separates ready time, setup, response and engine retries', () => {
  const { recordDispatch, scheduledTiming, observeRunEvent } = require('../lib/turn-record.ts');
  const task = scheduledTiming({ createdAt: new Date(500).toISOString(), dispatchTime: new Date(900).toISOString(), retryCount: 2 });
  const reply: Record<string, any> = { agent: 'claude' };
  recordDispatch(reply, task, null, 1000, 1050);
  const m = reply.historyMetrics;
  assert.equal(m.queueMs, 100);
  assert.equal(m.setupMs, 50);
  assert.equal(m.retryCount, 2);
  for (const event of [{type:'delta',text:' '}, {type:'thought',text:'x'}, {type:'delta',text:'x',agent:'codex'}, {type:'delta',text:'x',fallback:true}]) {
    observeRunEvent(reply, event, 1090);
  }
  assert.equal(m.firstTextMs, undefined);
  observeRunEvent(reply, { type: 'delta', text: 'first' }, 1150);
  observeRunEvent(reply, { type: 'delta', text: 'later' }, 1190);
  assert.equal(m.firstTextMs, 100);
  observeRunEvent(reply, { type: 'notice', text: 'claude upstream is unavailable. Retrying in 2s' });
  observeRunEvent(reply, { type: 'upstream_error', retries: 3 });
  assert.equal(m.engineRetries, 3);
  const next: Record<string, any> = {};
  recordDispatch(next, { queued: true, text: 'Still broken' }, { historyRunId: 'one' }, 1200, 1210);
  assert.equal(next.historyMetrics.queueMs, null);
  assert.equal(next.historyMetrics.followUpKind, undefined);
});

test('history preserves run identity across replay and isolates reused tool IDs', () => {
  const { recordRunStart, recordToolStart, recordToolEnd } = require('../lib/turn-record.ts');
  const first: Record<string, any> = { role: 'assistant', text: '' };
  const chat = { messages: [first] };
  recordRunStart(first, 100);
  const original = first.historyRunId;
  assert.equal(recordRunStart(first, 200), 100);
  assert.equal(first.historyRunId, original);
  const start = { type: 'tool_start', name: 'bash', toolId: '1', startedAt: 110 };
  recordToolStart(chat, first, start);
  recordToolStart(chat, first, { ...start }, true);
  assert.equal(chat.messages.length, 2);
  const step = recordToolEnd(chat, { toolId: '1', output: 'a'.repeat(16001), durationMs: 40 });
  assert.equal(step.historyRunId, original);
  assert.equal(step.durationSource, 'event');
  assert.equal(step.outputChars, 16001);
  assert.equal(step.outputTruncated, true);
  assert.equal(step.event.output.length, 16000);
  const next = { ...first, historyRunId: undefined };
  recordRunStart(next);
  chat.messages.push(next);
  assert.notEqual(next.historyRunId, original);
  assert.equal(recordToolEnd(chat, { toolId: '1', output: 'late' }), undefined);
  assert.equal(step.durationMs, 40);
  recordToolStart(chat, next, { ...start, startedAt: Date.now() });
  const result = recordToolEnd(chat, { toolId: '1', output: 'ok' });
  assert.equal(result.durationSource, 'host');
  assert.equal(result.historyRunId, next.historyRunId);
  assert.equal(result.outputTruncated, false);
});
