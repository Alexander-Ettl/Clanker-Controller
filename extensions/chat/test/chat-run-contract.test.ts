'use strict';


const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChatStore } = require('../lib/chat-store.ts');
const { SchedulerQueue } = require('../lib/scheduler-queue.ts');
const { AuthGate } = require('../lib/auth-gate.ts');
const { ProjectRegistry } = require('../lib/projects.ts');
const { fakeAccounts } = require('./auth-fixture.ts');
require('./model-fixture.ts').seedModels();

class FakeEngine extends EventEmitter {
  constructor(options = {}) {
    super();
    this.cwd = options.cwd;
    this.runs = [];
    this.running = false;
  }
  start(run) {
    this.runs.push(run);
    this.running = true;
  }
  emitStep(event) {
    this.emit('event', event);
  }
  interrupt() {
    if (this.running) this.complete(true);
  }
  complete(interrupted = false) {
    this.running = false;
    this.emit('event', { type: 'turn_complete', interrupted });
  }
  dispose() {}
}

let configOverrides = {};
const originalLoad = Module._load;
const vscodeStub = {
  env: { language: 'en' },
  workspace: {
    getConfiguration: () => ({
      get: (key, fallback) => (Object.hasOwn(configOverrides, key) ? configOverrides[key] : fallback),
    }),
  },
  Uri: {
    file: (file) => ({ fsPath: file, toString: () => file }),
    joinPath: (base, ...parts) => ({ fsPath: path.join(String(base), ...parts), toString: () => path.join(String(base), ...parts) }),
  },
};

Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return vscodeStub;
  if (request === './lib/stream-engine.ts') return { StreamEngine: FakeEngine };
  if (request === './lib/quota-bridge.ts') {
    return {
      readQuotas: async () => ({ claude: { remaining: 100 }, codex: { remaining: 100 }, gemini: { remaining: 100 } }),
      claudeUsageAge: () => 0,
      recordClaudeUsage() {},
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowManager, ChatWindowHost, setStreamEngineForTests } = require('../extension.ts');
Module._load = originalLoad;
setStreamEngineForTests(FakeEngine);

const CLAUDE = 'claude-sonnet-5-5-high';
const CODEX = 'gpt-6.1-sol-high';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const flush = async (n = 14) => { for (let i = 0; i < n; i++) await tick(); };
async function waitFor(check, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function createHarness(t, { auth = {}, config = {} } = {}) {
  configOverrides = { continueAfterCrash: true, autoContinueOnLimit: true, ...config };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-rust01-oracle-'));
  const projectA = path.join(dir, 'project-a');
  const projectB = path.join(dir, 'project-b');
  const attachmentsDir = path.join(dir, 'attachments');
  fs.mkdirSync(projectA, { recursive: true });
  fs.mkdirSync(projectB, { recursive: true });
  fs.mkdirSync(attachmentsDir, { recursive: true });

  const chatStore = new ChatStore(dir);
  const projects = new ProjectRegistry(dir);
  const projA = projects.add('Project A', projectA);
  const projB = projects.add('Project B', projectB);
  const schedulerQueue = new SchedulerQueue({ workspaceDir: projectA, sessionDir: dir });
  const { accounts, state: authState } = fakeAccounts({
    agents: ['claude', 'codex', 'gemini'],
    status: { claude: 'connected', codex: 'connected', gemini: 'connected', ...auth },
  });
  const authGate = new AuthGate({ accounts, showPrompt: () => null, pending: () => 0, pollMs: 5 });

  const deps = {
    sessionDir: dir,
    attachmentsDir,
    workspaceDir: projectA,
    chatStore,
    projects,
    schedulerQueue,
    authGate,
    cliAccounts: accounts,
    getModels: () => ({}),
    getPermissionMode: () => 'fullAccess',
    notifyHistory() {},
    notifySchedulerQueue() {},
  };
  const manager = new ChatWindowManager('/panel', deps);
  authGate.on('change', (block) => { for (const run of manager.runs.values()) run.authChanged(block); });
  authGate.on('resolved', (agent) => { for (const run of manager.runs.values()) run.authResolved(agent); });

  const attachHost = (run) => {
    const host = Object.create(ChatWindowHost.prototype);
    const events = [];
    Object.assign(host, {
      panel: {
        webview: { postMessage: (msg) => events.push(msg), asWebviewUri: (uri) => uri },
        title: '',
      },
      extensionUri: '/panel',
      deps: { ...deps, chatWindowManager: manager },
      run: null,
      activeModelId: 'auto',
      activeAgent: 'auto',
      lastRoutedAgent: 'claude',
      events,
    });
    host.attach(run);
    return host;
  };

  const openChat = (projectId = projA.id, initial = {}) => {
    const saved = chatStore.save({ ...chatStore.create(), projectId, title: 'Contract chat', ...initial });
    const run = manager.runFor(saved.id);
    const host = attachHost(run);
    return { id: saved.id, run, host, engine: run.streamEngine };
  };

  t.after(() => {
    configOverrides = {};
    authGate.dispose();
    schedulerQueue.dispose?.();
    clearTimeout(manager.openTimer);
    for (const run of manager.runs.values()) run.streamEngine.dispose();
    chatStore.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return { dir, projA, projB, chatStore, projects, schedulerQueue, authGate, authState, manager, openChat, attachHost };
}

test('one control token serves every turn of a chat, so warm Codex and ACP sessions keep their tools', async (t) => {
  const h = createHarness(t);
  const revoked = [];
  let issued = 0;
  let socketPath = '/tmp/daemon-1.sock';
  const daemon = {
    supportsService: (name) => name === 'ctl',
    ctlInfo: async () => ({ socketPath }),
    ctlIssueToken: async () => { const token = `tok-${++issued}`; return { token, socketPath, env: { CLANKER_CTL_SOCKET: socketPath, CLANKER_CTL_TOKEN: token } }; },
    ctlRevokeToken: async (token) => { revoked.push(token); return true; },
  };
  h.manager.getDaemonCtlClient = () => daemon;
  const { run, engine } = h.openChat();
  const turn = async (text) => {
    await run.startTurn({ text, modelId: CODEX });
    await flush();
    const token = engine.chatEnv.CLANKER_CTL_TOKEN;
    engine.complete(false);
    await flush();
    return token;
  };
  assert.equal(await turn('one'), 'tok-1');
  assert.equal(await turn('two'), 'tok-1');
  assert.deepEqual(revoked, [], 'nothing is revoked between turns');

  socketPath = '/tmp/daemon-2.sock';
  assert.equal(await turn('three'), 'tok-2', 'a restarted daemon does not know the old token');

  daemon.ctlInfo = async () => { throw new Error('slow'); };
  assert.equal(await turn('four'), 'tok-2', 'a slow answer changes nothing');

  run.revokeCtlEnv();
  assert.deepEqual(revoked, ['tok-2'], 'the end of the chat run revokes it');
  assert.equal(engine.chatEnv.CLANKER_CTL_TOKEN, undefined);
});

test('contract 1 · send, stream, tool lifecycle, and transcript reload', async (t) => {
  const h = createHarness(t);
  const { id, run, host, engine } = h.openChat();

  await run.startTurn({ text: 'Check build status', modelId: CLAUDE });
  await flush();
  assert.equal(engine.runs.length, 1);
  assert.equal(engine.runs[0].agent, 'claude');

  engine.emitStep({ type: 'session', sessionId: 'sess-claude-1', agent: 'claude' });
  engine.emitStep({ type: 'tool_start', toolId: 't1', name: 'Read', file: 'package.json', agent: 'claude' });
  engine.emitStep({ type: 'tool_end', toolId: 't1', output: '{"version":"0.3.2"}', error: false, agent: 'claude' });
  engine.emitStep({ type: 'delta', text: 'Build looks healthy.', agent: 'claude' });
  engine.complete(false);
  await flush();

  assert.equal(run.state, null);
  assert.ok(host.events.some((e) => e.type === 'routing' && e.agentId === 'claude'));
  assert.ok(host.events.some((e) => e.type === 'tool_start' && e.toolId === 't1'));
  assert.ok(host.events.some((e) => e.type === 'tool_end' && e.toolId === 't1'));
  assert.ok(host.events.some((e) => e.type === 'turn_complete'));

  h.chatStore.flush();
  const reloaded = h.chatStore.load(id);
  assert.equal(reloaded.sessions.claude.id, 'sess-claude-1');
  assert.equal(reloaded.messages.find((m) => m.role === 'user')?.text, 'Check build status');
  assert.equal(reloaded.messages.find((m) => m.role === 'assistant')?.text, 'Build looks healthy.');
  assert.equal(reloaded.messages.find((m) => m.role === 'tool')?.done, true);
});

test('contract 2 · queue order, reorder, edit, pause/resume, and pinned project root', async (t) => {
  const h = createHarness(t);
  await h.schedulerQueue.load();
  const { run, engine } = h.openChat(h.projA.id);

  await run.startTurn({ text: 'Turn 1', modelId: CLAUDE });
  await flush();
  assert.equal(engine.cwd, h.projA.root);

  run.enqueue({ id: 'q1', text: 'Second task', modelId: CLAUDE, queued: true });
  run.enqueue({ id: 'q2', text: 'Third task', modelId: CLAUDE, queued: true });
  run.reorderQueuedTurns(['q2', 'q1']);
  run.editQueuedTurn({ turn: { id: 'q2', text: 'Third task (edited)', modelId: CLAUDE }, editing: false });
  run.pauseQueue(true);

  engine.emitStep({ type: 'delta', text: 'Done 1', agent: 'claude' });
  engine.complete(false);
  await flush();
  assert.equal(engine.runs.length, 1, 'paused queue does not auto-drain after turn 1');

  // Changing default workspace elsewhere must not drift this chat's project root on resume.
  h.manager.deps.workspaceDir = h.projB.root;
  run.pauseQueue(false);
  await waitFor(() => engine.runs.length === 2);
  assert.equal(engine.runs.length, 2);
  assert.equal(engine.cwd, h.projA.root, 'queued turn keeps chat project root');
  assert.match(engine.runs[1].prompt, /Third task \(edited\)/);

  engine.complete(false);
  await waitFor(() => engine.runs.length === 3);
  assert.equal(engine.runs.length, 3);
  assert.match(engine.runs[2].prompt, /Second task/);
});

test('contract 3 · quota limit schedules Continue + follow-ups behind reset and respects opt-out', async (t) => {
  const h = createHarness(t);
  await h.schedulerQueue.load();
  const { run, engine } = h.openChat();
  let scheduling = Promise.resolve();
  const origSchedule = run.scheduleQueuedUntilReset.bind(run);
  run.scheduleQueuedUntilReset = (...args) => (scheduling = origSchedule(...args));

  await run.startTurn({ text: 'Long refactor', modelId: CODEX });
  await flush();
  run.enqueue({ id: 'follow', text: 'Run tests after refactor', modelId: CODEX, queued: true });
  engine.emitStep({ type: 'delta', text: 'Started refactoring module A...'.repeat(20) + '\n', agent: 'codex' });
  engine.emitStep({
    type: 'delta',
    text: "Codex error: You've hit your usage limit. Try again in 2 hours.",
    agent: 'codex',
  });
  engine.complete(false);
  await flush(10);
  await scheduling;

  const scheduled = (await h.schedulerQueue.getQueue()).filter((task) => task.chatId === run.chat.id && task.status === 'pending');
  assert.ok(scheduled.length >= 1, 'auto-Continue scheduled on quota limit');
  assert.match(scheduled[0].prompt, /continue/i);
  assert.equal(scheduled[0].modelId, CODEX);
  assert.ok(scheduled.some((task) => task.prompt.includes('Run tests after refactor')), 'queued follow-up preserved behind Continue');

  // Opt-out case: autoContinueOnLimit = false must not schedule Continue.
  configOverrides.autoContinueOnLimit = false;
  const second = h.openChat();
  let optOutScheduling = Promise.resolve();
  const origOptOut = second.run.scheduleQueuedUntilReset.bind(second.run);
  second.run.scheduleQueuedUntilReset = (...args) => (optOutScheduling = origOptOut(...args));
  await second.run.startTurn({ text: 'Second task', modelId: CODEX });
  await flush();
  second.engine.emitStep({ type: 'delta', text: "Codex error: You've hit your usage limit. Try again in 1 hour.", agent: 'codex' });
  second.engine.complete(false);
  await flush(10);
  await optOutScheduling;
  const optOutTasks = (await h.schedulerQueue.getQueue()).filter((task) => task.chatId === second.id && task.status === 'pending');
  assert.equal(optOutTasks.length, 0, 'opt-out skips automatic Continue scheduling');
});

test('contract 4 · cross-provider handoff carries prior turns and resumes native session on return', async (t) => {
  const h = createHarness(t);
  const { run, engine } = h.openChat();

  await run.startTurn({ text: 'Design the retry backoff cap', modelId: CLAUDE });
  await flush();
  engine.emitStep({ type: 'session', sessionId: 'claude-sess-42', agent: 'claude' });
  engine.emitStep({ type: 'delta', text: 'Cap exponential backoff at 30 seconds.', agent: 'claude' });
  engine.complete(false);
  await flush();

  await run.startTurn({ text: 'Write a unit test for the 30s cap', modelId: CODEX });
  await flush();
  assert.equal(engine.runs.length, 2);
  assert.equal(engine.runs[1].agent, 'codex');
  assert.equal(engine.runs[1].resume, null);
  assert.match(engine.runs[1].prompt, /Design the retry backoff cap/);
  assert.match(engine.runs[1].prompt, /Cap exponential backoff at 30 seconds/);
  engine.emitStep({ type: 'session', sessionId: 'codex-thread-9', agent: 'codex' });
  engine.emitStep({ type: 'delta', text: 'Added unit test in retry.test.js.', agent: 'codex' });
  engine.complete(false);
  await flush();

  await run.startTurn({ text: 'Review the new test', modelId: CLAUDE });
  await flush();
  assert.equal(engine.runs.length, 3);
  assert.equal(engine.runs[2].agent, 'claude');
  assert.equal(engine.runs[2].resume, 'claude-sess-42');
  assert.match(engine.runs[2].prompt, /Added unit test in retry\.test\.js/);
  assert.match(engine.runs[2].freshPrompt, /Design the retry backoff cap/, 'fresh fallback briefing carries full history');
});

test('contract 5 · cancellation stops active turn, settles open tools, preserves partial reply, and pauses queue', async (t) => {
  const h = createHarness(t);
  const { id, run, engine } = h.openChat();

  await run.startTurn({ text: 'Run full migration', modelId: CLAUDE });
  await flush();
  run.enqueue({ id: 'after-stop', text: 'Deploy after migration', modelId: CLAUDE, queued: true });
  engine.emitStep({ type: 'tool_start', toolId: 'cmd-1', name: 'Bash', command: 'npm run migrate', startedAt: Date.now() - 250, agent: 'claude' });
  engine.emitStep({ type: 'delta', text: 'Halfway through migration...', agent: 'claude' });

  run.stop();
  await flush();

  assert.equal(run.state, null);
  assert.equal(run.queuePaused, true, 'Stop pauses waiting queue so follow-ups do not run');
  assert.equal(engine.runs.length, 1, 'no follow-up launched after Stop');
  assert.deepEqual(run.queue.map((q) => q.id), ['after-stop']);

  h.chatStore.flush();
  const saved = h.chatStore.load(id);
  const reply = saved.messages.find((m) => m.role === 'assistant');
  const openTool = saved.messages.find((m) => m.role === 'tool');
  assert.equal(reply.text, 'Halfway through migration...');
  assert.equal(reply.interrupted, true);
  assert.equal(reply.inProgress, undefined);
  assert.equal(openTool.done, false, 'interrupted tool stays done:false instead of claiming normal completion');
  assert.ok(Number.isFinite(openTool.durationMs), 'interrupted tool freezes its elapsed duration');

  assert.ok(run.removeQueuedTurn('after-stop'));
  assert.equal(run.queue.length, 0);
});

test('contract 6 · crash recovery enqueues Continue ahead of queue, keeps session, respects pause and opt-out', async (t) => {
  const h = createHarness(t);

  const crashed = h.chatStore.save({
    ...h.chatStore.create(),
    projectId: h.projA.id,
    projectRoot: h.projA.root,
    title: 'Crashed run',
    modelId: CLAUDE,
    sessions: { claude: { id: 'claude-live-7', seen: 0 } },
    messages: [
      { role: 'user', text: 'Refactor parser' },
      { role: 'assistant', text: 'Editing step 1...', agent: 'claude', modelId: CLAUDE, inProgress: true },
      { role: 'thought', text: 'Checking AST nodes', done: false },
      { role: 'tool', done: false, event: { toolId: 'e1', name: 'Edit', file: 'parser.js' } },
    ],
    turnQueue: {
      paused: false,
      turns: [{ id: 'later', text: 'Run benchmarks', modelId: CLAUDE, attachments: [] }],
      order: ['turn:later'],
    },
  });

  const recovered = h.manager.runFor(crashed.id);
  assert.equal(recovered.chat.messages[1].inProgress, undefined);
  assert.equal(recovered.chat.messages[1].interrupted, true);
  assert.equal(recovered.chat.messages[1].interruptionReason, 'host_shutdown');
  assert.equal(recovered.chat.messages[2].done, true);
  assert.equal(recovered.chat.messages[2].interrupted, true);
  assert.equal(recovered.chat.messages[3].done, false);
  assert.equal(recovered.chat.messages[3].interrupted, true);
  assert.equal(recovered.queue[0].text, 'continue');
  assert.equal(recovered.queue[0].restartRecovery, true);
  assert.equal(recovered.queue[1].id, 'later');
  await recovered.drain();
  await flush();
  assert.equal(recovered.streamEngine.runs.length, 1);
  assert.equal(recovered.streamEngine.runs[0].resume, 'claude-live-7');
  assert.match(recovered.streamEngine.runs[0].prompt, /continue/i);

  const pausedCrashed = h.chatStore.save({
    ...h.chatStore.create(),
    projectId: h.projA.id,
    title: 'Paused crashed run',
    modelId: CLAUDE,
    messages: [
      { role: 'user', text: 'Work' },
      { role: 'assistant', text: 'Partial', agent: 'claude', modelId: CLAUDE, inProgress: true },
    ],
    turnQueue: { paused: true, turns: [{ id: 'q', text: 'Next', modelId: CLAUDE, attachments: [] }] },
  });
  const pausedRun = h.manager.runFor(pausedCrashed.id);
  assert.equal(pausedRun.queuePaused, true);
  await pausedRun.drain();
  await flush();
  assert.equal(pausedRun.streamEngine.runs.length, 0, 'intentionally paused queue does not auto-run recovery Continue');

  configOverrides.continueAfterCrash = false;
  const optOutCrashed = h.chatStore.save({
    ...h.chatStore.create(),
    projectId: h.projA.id,
    title: 'Opt-out crashed run',
    modelId: CLAUDE,
    messages: [
      { role: 'user', text: 'Work' },
      { role: 'assistant', text: 'Partial', agent: 'claude', modelId: CLAUDE, inProgress: true },
    ],
    turnQueue: { paused: false, turns: [{ id: 'q2', text: 'Queued next', modelId: CLAUDE, attachments: [] }] },
  });
  const optOutRun = h.manager.runFor(optOutCrashed.id);
  assert.deepEqual(optOutRun.queue.map((q) => q.id), ['q2'], 'opt-out skips recovery Continue');
});

test('contract 7 · auth-hold pauses queued turn on signed-out CLI and resumes on authResolved', async (t) => {
  const h = createHarness(t, { auth: { claude: 'signin' } });
  await h.schedulerQueue.load();
  const { run, host, engine } = h.openChat();

  run.enqueue({ id: 'need-auth', text: 'Ship release notes', modelId: CLAUDE, queued: true });
  await waitFor(() => run.authHold?.agent === 'claude');
  assert.equal(engine.runs.length, 0, 'signed-out CLI does not start queued turn');
  assert.equal(run.authHold?.agent, 'claude');
  assert.ok(host.events.some((e) => e.type === 'authHold' && !e.cleared && e.held === 1));
  assert.deepEqual(run.queue.map((q) => q.id), ['need-auth']);

  h.authState.claude = 'connected';
  await waitFor(() => engine.runs.length === 1);
  assert.equal(run.authHold, null);
  assert.ok(host.events.some((e) => e.type === 'authHold' && e.cleared === true));
  assert.equal(engine.runs.length, 1);
  assert.match(engine.runs[0].prompt, /Ship release notes/);
});
