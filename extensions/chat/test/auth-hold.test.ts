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
const { fakeAccounts } = require('./auth-fixture.ts');
require('./model-fixture.ts').seedModels();

class Engine extends EventEmitter {
  constructor(options = {}) { super(); this.cwd = options.cwd; }
  runs = [];
  start(run) { this.runs.push(run); this.running = true; }
  interrupt() { if (this.running) this.complete(true); }
  complete(interrupted = false) { this.running = false; this.emit('event', { type: 'turn_complete', interrupted }); }
  dispose() {}
}
const load = Module._load;
const vscodeStub = {
  env: { language: 'en' },
  workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
  Uri: { file: file => ({ fsPath: file, toString: () => file }), joinPath: (base, ...parts) => ({ fsPath: path.join(String(base), ...parts), toString: () => path.join(String(base), ...parts) }) },
};
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return vscodeStub;
  if (request === './lib/stream-engine.ts') return { StreamEngine: Engine };
  if (request === './lib/quota-bridge.ts') return { readQuotas: async () => ({ claude: { remaining: 100 }, codex: { remaining: 100 }, gemini: { remaining: 100 } }), claudeUsageAge: () => 0, recordClaudeUsage() {} };
  return load.call(this, request, parent, isMain);
};
const { ChatWindowManager, ChatWindowHost, SchedulerWatchdog, setStreamEngineForTests } = require('../extension.ts');
Module._load = load;
setStreamEngineForTests(Engine);

const tick = () => new Promise(resolve => setImmediate(resolve));
const flush = async () => { for (let i = 0; i < 12; i++) await tick(); };
const MODEL = 'gpt-6.1-sol-high';
const until = async condition => { for (let i = 0; i < 100 && !(await condition()); i++) await new Promise(resolve => setTimeout(resolve, 10)); };

function fixture(t, state = 'signin') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-auth-hold-'));
  const deps = { sessionDir: dir, attachmentsDir: path.join(dir, 'attachments'), workspaceDir: dir, chatStore: new ChatStore(dir), getModels: () => ({}), getPermissionMode: () => 'fullAccess', notifyHistory() {} };
  fs.mkdirSync(deps.attachmentsDir);
  const { accounts, state: status, calls } = fakeAccounts({ agents: ['claude', 'codex', 'gemini'], status: { codex: state } });
  const gate = new AuthGate({ accounts, showPrompt: () => null, pending: () => 0, pollMs: 5 });
  deps.authGate = gate;
  const manager = new ChatWindowManager('/panel', deps);
  gate.on('change', block => { for (const run of manager.runs.values()) run.authChanged(block); });
  gate.on('resolved', agent => { for (const run of manager.runs.values()) run.authResolved(agent); });
  const chat = () => manager.runFor(deps.chatStore.save({ ...deps.chatStore.create(), title: 'Auth test' }).id);
  const host = run => {
    const host = Object.create(ChatWindowHost.prototype);
    const messages = [];
    Object.assign(host, { panel: { webview: { postMessage: message => messages.push(message), asWebviewUri: uri => uri }, title: '' }, extensionUri: '/panel', deps: { ...deps, chatWindowManager: manager }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex', messages });
    host.attach(run);
    return host;
  };
  t.after(() => { gate.dispose(); clearTimeout(manager.openTimer); for (const run of manager.runs.values()) run.streamEngine.dispose(); deps.chatStore.flush(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { deps, manager, chat, host, accounts, status, calls, gate };
}

test('a queued "continue" is held while Codex is signed out, and goes first once it is signed in again', async t => {
  const f = fixture(t), run = f.chat(), host = f.host(run);
  run.enqueue({ id: 'next', text: 'Build the next feature', modelId: MODEL, queued: true });
  run.enqueue({ id: 'cont', text: 'continue', modelId: MODEL, queued: true, scheduled: true });
  await flush();
  assert.equal(run.streamEngine.runs.length, 0, 'nothing is sent into a login error');
  assert.deepEqual(run.queue.map(turn => turn.text), ['continue', 'Build the next feature'], 'both stay queued, in order');
  const banner = host.messages.findLast(message => message.type === 'authHold');
  assert.equal(banner.kind, 'signin'); assert.equal(banner.held, 2); assert.equal(banner.action, 'fixCli'); assert.equal(banner.button, 'Sign in to Codex');
  f.status.codex = 'connected';
  await f.gate.recheck('codex'); await flush();
  assert.equal(run.streamEngine.runs.length, 1);
  assert.match(run.streamEngine.runs[0].prompt, /continue/);
  assert.doesNotMatch(run.streamEngine.runs[0].prompt, /next feature/);
  assert.equal(host.messages.findLast(message => message.type === 'authHold').cleared, true, 'the banner goes away');
  assert.deepEqual(run.queue.map(turn => turn.text), ['Build the next feature']);
});

test('a window opened while the queue is held shows the banner', async t => {
  const f = fixture(t), run = f.chat();
  run.enqueue({ id: 'a', text: 'First', modelId: MODEL, queued: true });
  await flush();
  const late = f.host(run);
  assert.equal(late.messages.findLast(message => message.type === 'authHold')?.held, 1);
});

test('a signed-in CLI sends queued prompts as before, after a single status look', async t => {
  const f = fixture(t, 'connected'), run = f.chat();
  run.enqueue({ id: 'a', text: 'First', modelId: MODEL, queued: true });
  await flush();
  assert.equal(run.streamEngine.runs.length, 1);
  run.streamEngine.complete();
  run.enqueue({ id: 'b', text: 'Second', modelId: MODEL, queued: true });
  await flush();
  assert.equal(run.streamEngine.runs.length, 2);
  assert.equal(f.calls.look, 1, 'the second send within the same minute does not start another status command');
});

test('Auto checks availability before choosing a model, including on a direct send', async t => {
  const f = fixture(t), run = f.chat();
  f.status.gemini = 'signin';
  f.status.codex = 'missing';
  const { config } = require('../lib/routing.ts');
  run.deps.routing = { getConfig: () => config(), router: { async route(_state, models) {
    assert.deepEqual([...new Set(models.map(model => model.agent))], ['claude']);
    return { pick: models[0].id };
  } } };
  assert.equal(await run.startTurn({ text: 'Continue the queued work', modelId: 'auto' }), true);
  assert.equal(run.streamEngine.runs[0].agent, 'claude');
  assert.equal(f.gate.incident('gemini'), null, 'an unused provider never opens a sign-in hold');
});

test('an Auto turn retries on an available provider before queued follow-ups after losing sign-in', async t => {
  const f = fixture(t), run = f.chat(), host = f.host(run);
  const { config } = require('../lib/routing.ts');
  run.deps.routing = { getConfig: () => config(), router: { async route(_state, models) {
    return { pick: (models.find(model => model.agent === 'gemini') || models[0]).id };
  } } };
  assert.equal(await host.startTurn({ text: 'continue', modelId: 'auto' }), true);
  assert.equal(run.streamEngine.runs[0].agent, 'gemini');
  run.enqueue({ id: 'later', text: 'Next task', modelId: 'auto', queued: true });
  run.setQueueOrder(['turn:later']);
  run.streamEngine.emit('event', { type: 'delta', agent: 'gemini', text: 'Gemini error: authentication failed or timed out' });
  run.streamEngine.complete();
  await flush();
  assert.deepEqual(run.streamEngine.runs.map(turn => turn.agent), ['gemini', 'claude']);
  assert.deepEqual(run.chat.messages.filter(entry => entry.role === 'user').map(entry => entry.text), ['continue', 'continue']);
  assert.equal(f.accounts.fault('gemini').kind, 'signin');
  assert.equal(run.authHold, null);
  assert.deepEqual(run.queue.map(turn => turn.text), ['Next task']);
  run.streamEngine.complete();
  await flush();
  assert.deepEqual(run.streamEngine.runs.map(turn => turn.agent), ['gemini', 'claude', 'claude']);
});

test('a queued Auto prompt waits safely when every favorite provider is signed out', async t => {
  const f = fixture(t), run = f.chat(), host = f.host(run);
  const { Router, config } = require('../lib/routing.ts');
  run.deps.routing = { getConfig: () => config(), router: new Router({ getConfig: () => ({ tiers: ['deterministic'] }) }) };
  f.status.claude = f.status.codex = f.status.gemini = 'signin';
  run.enqueue({ id: 'auto', text: 'Continue working', modelId: 'auto', queued: true });
  await flush();
  assert.equal(run.streamEngine.runs.length, 0);
  assert.equal(run.queue[0].id, 'auto');
  await host.handleMessage({ type: 'steerQueuedTurn', chatId: run.chat.id, id: 'auto' });
  assert.equal(run.queue[0].id, 'auto', 'Send Now leaves the queued prompt in place');
  const queue = host.deps.schedulerQueue = new SchedulerQueue({ workspaceDir: f.deps.workspaceDir, sessionDir: f.deps.sessionDir });
  t.after(() => queue.dispose());
  const task = await queue.enqueue({ model: 'auto', modelId: 'auto', prompt: 'Scheduled work', dispatchTrigger: 'fixed-time', dispatchTime: new Date(0).toISOString() });
  await host.takeScheduledTask(task.id, true);
  assert.equal((await queue.getQueue())[0].status, 'pending', 'Send Now also preserves the scheduled prompt');
  const { agent } = run.authHold;
  f.status[agent] = 'connected';
  await f.gate.recheck(agent);
  await flush();
  assert.equal(run.streamEngine.runs.length, 1);
  assert.equal(run.streamEngine.runs[0].agent, agent);
});

test('the watchdog chooses an available provider for a standalone scheduled Auto prompt', async t => {
  const f = fixture(t);
  f.status.gemini = 'signin';
  f.status.codex = 'missing';
  const queue = new SchedulerQueue({ workspaceDir: f.deps.workspaceDir, sessionDir: f.deps.sessionDir });
  const task = await queue.enqueue({ model: 'auto', modelId: 'auto', prompt: 'Check the fixtures', dispatchTrigger: 'fixed-time', dispatchTime: new Date(0).toISOString() });
  const watchdog = new SchedulerWatchdog({ queue, workspaceDir: f.deps.workspaceDir, getModels: () => ({}), authGate: f.gate });
  t.after(() => { watchdog.engine.dispose(); queue.dispose(); });
  await watchdog.tick();
  assert.equal(watchdog.activeTaskId, task.id);
  assert.deepEqual(watchdog.engine.runs.map(turn => turn.agent), ['claude']);
});

test('the watchdog keeps a scheduled "continue" pending while signed out and hands it over once signed in', async t => {
  const f = fixture(t), run = f.chat();
  const queue = new SchedulerQueue({ workspaceDir: f.deps.workspaceDir, sessionDir: f.deps.sessionDir });
  await queue.enqueue({ model: 'codex', modelId: MODEL, chatId: run.chat.id, prompt: 'continue', dispatchTrigger: 'quota-reset' });
  const watchdog = new SchedulerWatchdog({ queue, workspaceDir: f.deps.workspaceDir, getModels: () => ({}), chatStore: f.deps.chatStore, onQueueChange() {},
    resumeInChat: task => f.manager.resumeChat(task), isChatBusy: id => f.manager.isChatBusy(id), authGate: f.gate });
  t.after(() => watchdog.engine.dispose());
  f.gate.on('resolved', () => void watchdog.tick());
  await watchdog.tick(); await flush();
  assert.equal(watchdog.failed, '');
  assert.deepEqual((await queue.getQueue()).map(task => task.status), ['pending'], 'the card stays in the Scheduled tab, unsent');
  assert.ok(f.gate.incident('codex'), 'and you are told');
  f.status.codex = 'connected';
  await f.gate.recheck('codex');
  await until(async () => (await queue.getQueue())[0]?.status === 'done');
  assert.deepEqual((await queue.getQueue()).map(task => task.status), ['done']);
  assert.deepEqual(f.manager.runs.get(run.chat.id).chat.messages.filter(message => message.role === 'user').map(message => message.text), ['continue']);
});

test('a sign-in that ends mid-turn re-queues the failed prompt behind the sign-in, not into the same 401', async t => {
  const f = fixture(t, 'connected'), run = f.chat(), host = f.host(run);
  await run.startTurn({ text: 'Build it', modelId: MODEL });
  run.streamEngine.emit('event', { type: 'delta', agent: 'codex', text: 'Codex error: unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses' });
  run.queue.push({ id: 'q', text: 'Then this', modelId: MODEL, queued: true });
  run.streamEngine.complete(); await flush();
  assert.equal(run.streamEngine.runs.length, 1, 'nothing more is sent');
  assert.equal(run.authHold.agent, 'codex');
  const banner = host.messages.findLast(message => message.type === 'authHold');
  assert.equal(banner.expired, true); assert.match(banner.title, /Sign-in expired/); assert.equal(banner.held, 2, 'the failed prompt and the one behind it');
  await f.gate.recheck('codex'); await flush();
  assert.equal(run.streamEngine.runs.length, 2);
  assert.match(run.streamEngine.runs[1].prompt, /Build it/, 'the prompt that hit the 401 is sent again, first');
  assert.deepEqual(run.queue.map(turn => turn.text), ['Then this']);
});

test('what somebody else wrote asks first, also when it is sent again or taken out of the queue and put back', async t => {
  const f = fixture(t, 'connected'), run = f.chat(), host = f.host(run);
  const modes = () => run.streamEngine.runs.map(entry => entry.permissionMode);
  await run.startTurn({ text: 'An idea', modelId: MODEL, fromOthers: true, from: 'Sam' });
  run.streamEngine.complete(); await flush();
  await run.startTurn({ text: 'continue', modelId: MODEL });
  run.streamEngine.complete(); await flush();
  await run.startTurn({ text: 'Mine again', modelId: MODEL });
  assert.deepEqual(modes(), ['ask', 'ask', 'fullAccess']);

  run.enqueue({ id: 'theirs', text: 'Another idea', modelId: MODEL, queued: true, fromOthers: true, from: 'Sam' });
  assert.equal(run.buildDaemonQueuePayload().turns[0].dispatch, null, 'not while nobody is here to answer');
  let steered = false;
  run.steerWithoutInterrupt = async () => { steered = true; };
  await host.handleMessage({ type: 'steerQueuedTurn', chatId: run.chat.id, id: 'theirs', mode: 'steer' });
  assert.deepEqual([steered, run.queue.map(turn => turn.id)], [false, ['theirs']], 'the running turn may do more');
  const { fromOthers: _gone, from: _name, ...turn } = run.removeQueuedTurn('theirs');
  run.restoreQueuedTurn({ turn, index: 0 });
  assert.deepEqual([run.queue[0].fromOthers, run.queue[0].from], [true, 'Sam']);
  run.streamEngine.complete(); await flush();

  // One that never began, sent again by a button that knows only its text.
  run.queue = [];
  const start = run.streamEngine.start;
  run.streamEngine.start = () => { throw new Error('No connection'); };
  await run.startTurn({ text: 'A third idea', modelId: MODEL, fromOthers: true }).catch(() => {});
  run.streamEngine.start = start;
  run.chat.messages = []; run.turn = null; run.starting = false;
  await run.startTurn({ text: 'A third idea', modelId: MODEL });
  assert.equal(modes().at(-1), 'ask');

  // One that came home with its chat, so nothing but the chat says who wrote it.
  delete run.chat.othersWrote;
  run.chat.messages = [{ role: 'user', text: 'From the hub', fromOthers: true }]; run.turn = null; run.starting = false;
  await run.startTurn({ text: 'From the hub', modelId: MODEL });
  assert.equal(modes().at(-1), 'ask');
  assert.equal(run.resolveDaemonQueueTurnDispatch({ id: 'c', text: 'continue', modelId: MODEL }, []), null, 'and it does not go on with nobody there');

  // The usage ends: nothing of it is scheduled, where it would run alone with every right.
  const scheduled = [];
  run.deps.schedulerQueue = { loaded: true, tasks: [], enqueue: async task => { scheduled.push(task); return { id: 's' }; } };
  run.enqueue({ id: 'fourth', text: 'A fourth idea', modelId: MODEL, queued: true, fromOthers: true });
  await run.scheduleQueuedUntilReset('codex', '', { continueTask: true, unrun: { text: 'A third idea', modelId: MODEL } });
  assert.deepEqual([scheduled, run.queue.map(entry => [entry.text, entry.fromOthers, entry.pauseBefore])], [[], [['A third idea', true, true], ['A fourth idea', true, true]]]);
  delete run.deps.schedulerQueue;
});

test('sending to Claude dismisses the Gemini sign-in banner while keeping its retry queued', async t => {
  const f = fixture(t, 'connected'), run = f.chat(), host = f.host(run);
  const gemini = require('./model-fixture.ts').models.find(model => model.agent === 'gemini').id;
  const claude = 'claude-sonnet-5-5-high';
  const banners = win => win.messages.filter(message => message.type === 'authHold');
  const failGemini = () => {
    run.streamEngine.emit('event', { type: 'delta', agent: 'gemini', text: 'Gemini error: authentication failed or timed out' });
    run.streamEngine.complete();
  };

  await host.startTurn({ text: 'First prompt', modelId: gemini });
  failGemini();
  await flush();
  assert.equal(banners(host).at(-1).expired, true);
  host.selectModel(claude);
  assert.equal(banners(host).at(-1).agent, 'gemini', 'changing models leaves the banner until a message starts');

  assert.equal(await host.startTurn({ text: 'New prompt', modelId: claude, steer: true }), true);
  assert.equal(run.streamEngine.runs.at(-1).agent, 'claude');
  assert.equal(banners(host).at(-1).cleared, true);
  assert.deepEqual(run.queue.map(turn => turn.text), ['First prompt']);

  const count = banners(host).length;
  f.status.gemini = 'signin';
  await f.gate.recheck('gemini');
  assert.equal(banners(host).length, count, 'account status updates do not bring back the dismissed banner');
  assert.equal(banners(f.host(run)).length, 0, 'reopening the chat does not bring back the banner');
  run.streamEngine.complete();
  await flush();
  assert.equal(run.streamEngine.runs.length, 2, 'Gemini is still held');

  f.status.gemini = 'connected';
  await f.gate.recheck('gemini');
  await flush();
  assert.equal(run.streamEngine.runs.length, 3, 'signing in releases the saved retry');
  failGemini();
  assert.equal(banners(host).at(-1).agent, 'gemini', 'a fresh sign-in failure shows a new banner');
});

test('a native Cloudflare failure pauses and preserves the queue even when local auth status stays connected', async t => {
  const f = fixture(t, 'connected'), run = f.chat(), host = f.host(run);
  const model = 'claude-sonnet-5-5-high';
  run.deps.cliAccounts = f.accounts;
  await run.startTurn({ text: 'First task', modelId: model });
  run.queue.push({ id: 'next', text: 'Second task', modelId: model, queued: true });
  run.pipeline = { task: 'First task', editorModel: MODEL };
  run.streamEngine.emit('event', { type: 'delta', agent: 'claude', text: 'Failed to authenticate. API Error: 403 Attention Required! | Cloudflare' });
  run.streamEngine.complete(); await flush();
  assert.equal(run.streamEngine.runs.length, 1, 'the next queued task never starts');
  assert.equal(run.queuePaused, true);
  assert.deepEqual(run.queue.map(turn => turn.text), ['First task', 'Second task']);
  assert.equal(run.pipeline, null, 'an error is not handed to the build model as a plan');
  assert.equal(f.accounts.fault('claude').kind, 'blocked');
  assert.equal(f.accounts.fault('claude').action, 'restoreCli');
  assert.match(f.accounts.fault('claude').steps.join(' '), /cannot confirm recovery/);
  assert.equal(f.deps.chatStore.load(run.chat.id).turnQueue.paused, true, 'pause survives reload');
  assert.match(host.messages.findLast(message => message.type === 'notice').text, /Queue paused.*no follow-up/);
  await f.accounts.verify('claude'); await flush();
  assert.equal(run.queuePaused, true);
  assert.equal(run.streamEngine.runs.length, 1, 'a successful local status command cannot release a provider block');
  await f.accounts.restore('claude');
  run.pauseQueue(false); await flush();
  assert.equal(run.streamEngine.runs.length, 2, 'an explicitly allowed retry sends just the retained first task');
  run.streamEngine.emit('event', { type: 'delta', agent: 'claude', text: 'Failed to authenticate. API Error: 403 Attention Required! | Cloudflare' });
  run.streamEngine.complete(); await flush();
  assert.equal(run.queuePaused, true, 'a repeated rejection pauses again');
  assert.equal(run.streamEngine.runs.length, 2);
  assert.deepEqual(run.queue.map(turn => turn.text), ['First task', 'Second task']);
});

test('a headless scheduled Claude Cloudflare failure is not completed and blocks the next scheduled send', async t => {
  const f = fixture(t, 'connected');
  const queue = new SchedulerQueue({ workspaceDir: f.deps.workspaceDir, sessionDir: f.deps.sessionDir });
  const task = await queue.enqueue({ model: 'claude', modelId: 'claude-sonnet-5-5-high', prompt: 'Scheduled first', dispatchTrigger: 'quota-reset' });
  await queue.enqueue({ model: 'claude', modelId: 'claude-sonnet-5-5-high', prompt: 'Scheduled second', dispatchTrigger: 'quota-reset' });
  const watchdog = new SchedulerWatchdog({ queue, workspaceDir: f.deps.workspaceDir, getModels: () => ({}), chatStore: f.deps.chatStore, onQueueChange() {}, authGate: f.gate, isAgentEnabled: agent => f.accounts.isEnabled(agent) });
  t.after(() => watchdog.engine.dispose());
  await watchdog.dispatch(task);
  watchdog.engine.emit('event', { type: 'delta', agent: 'claude', text: 'Failed to authenticate. API Error: 403 Attention Required! | Cloudflare' });
  await watchdog.handleEvent({ type: 'turn_complete', agent: 'claude' });
  await watchdog.tick(); await flush();
  assert.equal(watchdog.engine.runs.length, 1);
  assert.equal(f.accounts.fault('claude').kind, 'blocked');
  assert.equal((await queue.getQueue()).find(entry => entry.id === task.id).status, 'pending');
  assert.match((await queue.getQueue()).find(entry => entry.id === task.id).error, /Cloudflare/);
});

test('a turn that had already worked is continued, not repeated, after the sign-in', async t => {
  const f = fixture(t, 'connected'), run = f.chat();
  await run.startTurn({ text: 'Refactor everything', modelId: MODEL });
  run.streamEngine.emit('event', { type: 'delta', agent: 'codex', text: `${'x'.repeat(500)}\nCodex error: unexpected status 401 Unauthorized: token expired` });
  run.streamEngine.complete(); await flush();
  await f.gate.recheck('codex'); await flush();
  assert.equal(run.streamEngine.runs.length, 2);
  assert.deepEqual(run.chat.messages.filter(message => message.role === 'user').map(message => message.text), ['Refactor everything', 'continue']);
});
