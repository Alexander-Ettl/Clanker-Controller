'use strict';

// Codex App Server: the JSON-RPC handshake, persistent threads, native commands, retries and permission payloads, against a fake server.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const TEST_CWD = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-workspace-'));
process.on('exit', () => fs.rmSync(TEST_CWD, { recursive: true, force: true }));
const { EventEmitter } = require('node:events');
const { CodexCommandCatalog, methodNamesFromSchema, parseInvocation } = require('../lib/codex-commands.ts');
const { CodexAppServer, commandsForMethods } = require('../lib/codex-app-server.ts');
const { SlashCommandCatalog } = require('../lib/slash-commands.ts');
require('./model-fixture.ts').seedModels();

test('Codex slash commands are capability-gated by the installed App Server schema', async () => {
  const methods = new Set(['review/start', 'thread/goal/get', 'thread/goal/set', 'thread/goal/clear', 'thread/compact/start']);
  let calls = 0;
  const catalog = new CodexCommandCatalog({
    locateImpl: () => ({ path: 'codex' }),
    discoverMethodsImpl: async () => { calls++; return methods; },
  });
  assert.equal(await catalog.resolve('ordinary prompt'), null);
  assert.equal(calls, 0, 'ordinary turns do not probe the Codex binary');
  assert.deepEqual(methodNamesFromSchema({ oneOf: [{ properties: { method: { enum: ['review/start'] } } }] }), new Set(['review/start']));
  assert.deepEqual((await catalog.list()).map((entry) => entry.name), ['review', 'goal']);
  assert.deepEqual(commandsForMethods(methods).map((entry) => entry.name), ['review', 'goal']);
  assert.equal(await catalog.resolve('/compact'), null);
  assert.equal((await catalog.resolve('/review focus on races')).prompt, 'focus on races');
  assert.equal((await catalog.resolve('/goal ship the app')).prompt, 'ship the app');
  assert.equal((await catalog.resolve('/review')).prompt, '');
  assert.equal(await catalog.resolve('/mcp'), null, 'unsupported installed methods are not advertised');
  assert.equal(parseInvocation('/unknown', await catalog.list()), null);
  assert.equal(calls, 1, 'the generated schema is cached');
});

test('Codex App Server speaks newline-delimited requests and performs the native initialize handshake', async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.writable = true;
  child.stdin.end = () => { child.stdin.writable = false; };
  child.kill = () => {};
  const written = [];
  child.stdin.write = (line) => {
    const message = JSON.parse(line);
    written.push(message);
    if (message.method === 'initialize') queueMicrotask(() => child.stdout.emit('data', Buffer.from(`${JSON.stringify({ id: message.id, result: { userAgent: 'codex-test' } })}\n`)));
    if (message.method === 'model/list') queueMicrotask(() => child.stdout.emit('data', Buffer.from(`${JSON.stringify({ id: message.id, result: { data: [{ id: 'gpt-test' }] } })}\n`)));
    return true;
  };
  const server = new CodexAppServer({ cwd: os.tmpdir(), locateImpl: () => ({ path: 'codex' }), spawnImpl: () => child });
  const notifications = [];
  server.on('notification', (message) => notifications.push(message));
  await server.connect();
  assert.deepEqual(written.slice(0, 2).map((message) => message.method), ['initialize', 'initialized']);
  assert.equal('jsonrpc' in written[0], false, 'App Server JSONL is not JSON-RPC 2.0');
  assert.deepEqual(await server.request('model/list', {}), { data: [{ id: 'gpt-test' }] });
  child.stdout.emit('data', Buffer.from(`${JSON.stringify({ method: 'skills/changed', params: {} })}\n`));
  assert.equal(notifications[0].method, 'skills/changed');
  server.dispose();
});

test('Codex App Server kills a failed initializer and ignores that stale child after reconnecting', async () => {
  const children = [];
  const makeChild = (answerInitialize) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
    child.stdin.writable = true;
    child.stdin.end = () => { child.stdin.writable = false; };
    child.kill = () => { child.killed = true; };
    child.stdin.write = (line) => {
      const message = JSON.parse(line);
      if (answerInitialize && message.method === 'initialize') queueMicrotask(() => child.stdout.emit('data', Buffer.from(`${JSON.stringify({ id: message.id, result: {} })}\n`)));
      return true;
    };
    return child;
  };
  const server = new CodexAppServer({
    cwd: os.tmpdir(), timeoutMs: 5, locateImpl: () => ({ path: 'codex' }),
    spawnImpl: () => { const child = makeChild(children.length > 0); children.push(child); return child; },
  });
  await assert.rejects(server.connect(), /no response/);
  assert.equal(children[0].killed, true);
  await server.connect();
  children[0].emit('close', 1);
  assert.equal(server.child, children[1], 'a superseded child cannot close the replacement connection');
  server.dispose();
});

test('Codex App Server drops a server that stops answering mid-session so the retry gets a fresh process', async () => {
  const children = [];
  const makeChild = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdin = new EventEmitter();
    child.stdin.writable = true;
    child.stdin.end = () => { child.stdin.writable = false; };
    child.kill = () => { child.killed = true; };
    child.stdin.write = (line) => {
      const message = JSON.parse(line);
      // Answers initialize only; thread/start hangs like the real server did.
      if (message.method === 'initialize') queueMicrotask(() => child.stdout.emit('data', Buffer.from(`${JSON.stringify({ id: message.id, result: {} })}\n`)));
      return true;
    };
    return child;
  };
  const server = new CodexAppServer({
    cwd: os.tmpdir(), timeoutMs: 20, locateImpl: () => ({ path: 'codex' }),
    spawnImpl: () => { const child = makeChild(); children.push(child); return child; },
  });
  await assert.rejects(server.request('thread/start', {}), /thread\/start: no response/);
  assert.equal(children[0].killed, true);
  assert.equal(server.child, null);
  await assert.rejects(server.request('thread/start', {}), /thread\/start: no response/);
  assert.equal(children.length, 2, 'the retry spawned a new server instead of reusing the hung one');
  server.dispose();
});

test('JSON documents reach Claude, Gemini and Codex, including fresh Codex resume recovery', async () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const file=path.join(TEST_CWD,'router feedback.json');
  const content=JSON.stringify({feedback:[{note:'prefer Flash for documentation'}]});fs.writeFileSync(file,content);
  try {
    for(const interactive of [false,true]) {
      const engine=new StreamEngine({cwd:TEST_CWD,interactive});
      for(const agent of ['claude','gemini']) {
        const spec=engine.commandFor(agent,'Read my feedback',[file]);
        const prompt=agent==='gemini'?JSON.parse(spec.input).message.content:interactive?JSON.parse(spec.input).message.content:spec.input;
        const docs=JSON.parse(prompt.split('Attached document previews (JSON):\n')[1]);
        assert.equal(docs[0].content,content);
      }
    }
    for(const recover of [false,true]) {
      class Server extends EventEmitter {
        calls=[];
        async connect() {}
        async request(method,params) {
          this.calls.push({method,params});
          if(method==='thread/resume')throw Error('Missing session');
          return method==='thread/start'?{thread:{id:'fresh'}}:{turn:{id:'turn'}};
        }
        dispose() {}
      }
      const server=new Server(), engine=new StreamEngine({cwd:TEST_CWD,codexServerFactory:()=>server});
      engine.start({agent:'codex',prompt:'Read my feedback',attachments:[file],...(recover?{resume:'gone',freshPrompt:'Fresh handoff and feedback'}:{})});
      await new Promise(resolve=>setImmediate(resolve));
      const text=server.calls.find(c=>c.method==='turn/start').params.input[0].text;
      assert.equal(JSON.parse(text.split('Attached document previews (JSON):\n')[1])[0].content,content);
      if(recover)assert.ok(text.startsWith('Fresh handoff and feedback'));
      engine.dispose();
    }
  } finally { fs.unlinkSync(file); }
});

test('Codex sends original images as native inputs on new, resumed and recovered threads', async () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const first = path.join(TEST_CWD, 'reference screenshot.PNG');
  const second = path.join(TEST_CWD, 'second reference.webp');
  const document = path.join(TEST_CWD, 'design notes.md');
  const missing = path.join(TEST_CWD, 'missing reference.png');
  const bytes = Buffer.from('original image bytes');
  fs.writeFileSync(first, bytes); fs.writeFileSync(second, bytes);
  fs.writeFileSync(document, 'Preserve the existing typography.');
  try {
    for (const mode of ['new', 'resume', 'recover']) {
      class Server extends EventEmitter {
        calls = [];
        async connect() {}
        async request(method, params) {
          this.calls.push({ method, params });
          if (method === 'thread/resume' && mode === 'recover') throw Error('Missing session');
          return method.startsWith('thread/') ? { thread: { id: 'thread-images' } } : { turn: { id: 'turn-images' } };
        }
        dispose() {}
      }
      const server = new Server();
      const engine = new StreamEngine({ cwd: TEST_CWD, codexServerFactory: () => server, backoffMs: [10, 10, 10] });
      try {
        engine.start({ agent: 'codex', prompt: 'Match these references', attachments: [first, document, second, missing],
          ...(mode !== 'new' ? { resume: 'thread-images', freshPrompt: 'Recovered design brief' } : {}) });
        await new Promise(resolve => setImmediate(resolve));
        const input = server.calls.find(call => call.method === 'turn/start').params.input;
        assert.deepEqual(input.slice(1), [{ type: 'localImage', path: first }, { type: 'localImage', path: second }]);
        assert.ok(input[0].text.startsWith(mode === 'recover' ? 'Recovered design brief' : 'Match these references'));
        assert.match(input[0].text, /Preserve the existing typography/);
        assert.ok(input[0].text.includes(missing), 'missing files retain their diagnostic pointer');
        assert.deepEqual(fs.readFileSync(first), bytes);
        assert.deepEqual(fs.readFileSync(second), bytes);
      } finally { engine.dispose(); }
    }
  } finally { fs.unlinkSync(first); fs.unlinkSync(second); fs.unlinkSync(document); }
});

test('Codex turns, native commands, approvals, and questions use one persistent App Server thread', async () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  class FakeServer extends EventEmitter {
    constructor() { super(); this.calls = []; this.responses = []; }
    async connect() {}
    async request(method, params) {
      this.calls.push({ method, params });
      if (method === 'thread/start') return { thread: { id: 'thread-1' } };
      if (method === 'turn/start' || method === 'review/start') return { turn: { id: 'turn-1' } };
      if (method === 'thread/goal/set') return { goal: { objective: params.objective, status: 'active' } };
      return {};
    }
    respond(id, result) { this.responses.push({ id, result }); }
    dispose() {}
  }
  const server = new FakeServer();
  const engine = new StreamEngine({ cwd: TEST_CWD, interactive: true, codexServerFactory: () => server });
  const events = [];
  engine.on('event', (event) => events.push(event));
  engine.start({ agent: 'codex', prompt: 'hello', model: 'gpt-test', effort: 'high' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(server.calls.map((call) => call.method), ['thread/start', 'turn/start']);
  assert.equal(server.calls[1].params.threadId, 'thread-1');
  assert.deepEqual(server.calls[1].params.input, [{ type: 'text', text: 'hello' }]);
  assert.equal(server.calls[0].params.sandbox, 'danger-full-access');
  assert.equal(server.calls[0].params.approvalPolicy, 'never');
  assert.deepEqual(server.calls[1].params.sandboxPolicy, { type: 'dangerFullAccess' });
  assert.equal(server.calls[1].params.approvalPolicy, 'never');
  assert.equal(events.find((event) => event.type === 'session')?.sessionId, 'thread-1');

  server.emit('request', { id: 7, method: 'item/commandExecution/requestApproval', params: { command: 'npm test', reason: 'Run tests' } });
  const approval = events.findLast((event) => event.type === 'approval_required');
  assert.equal(approval.command, 'npm test');
  assert.equal(engine.respondToApproval(approval.actionId, true, { always: true }), true);
  assert.deepEqual(server.responses.at(-1), { id: 7, result: { decision: 'acceptForSession' } });

  const questions = [{ id: 'scope', header: 'Scope', question: 'Which scope?', options: [{ label: 'All', description: 'Everything' }] }];
  server.emit('request', { id: 8, method: 'item/tool/requestUserInput', params: { questions } });
  const question = events.findLast((event) => event.type === 'question_required');
  assert.equal(engine.respondToQuestion(question.actionId, { 'Which scope?': 'All' }), true);
  assert.deepEqual(server.responses.at(-1), { id: 8, result: { answers: { scope: { answers: ['All'] } } } });

  server.emit('notification', { method: 'item/agentMessage/delta', params: { delta: 'Done' } });
  server.emit('notification', { method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed' } } });
  assert.equal(events.findLast((event) => event.type === 'delta').text, 'Done');
  assert.equal(events.at(-1).type, 'turn_complete');

  engine.start({ agent: 'codex', prompt: 'Ship it', model: 'gpt-test', codexCommand: 'goal', resume: 'thread-1' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(server.calls.filter((call) => call.method === 'thread/start').length, 1, 'commands reuse the loaded thread');
  assert.equal(server.calls.findLast((call) => call.method === 'thread/goal/set').params.objective, 'Ship it');
  assert.match(events.findLast((event) => event.type === 'delta').text, /Ship it/);

  engine.start({ agent: 'codex', prompt: '', model: 'gpt-test', codexCommand: 'review', resume: 'thread-1' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(server.calls.findLast((call) => call.method === 'review/start').params.target, { type: 'uncommittedChanges' });
  engine.dispose();
});

test('late notifications from an interrupted Codex turn cannot complete its replacement', async () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  class RacingServer extends EventEmitter {
    constructor() { super(); this.turns = []; }
    async connect() {}
    async request(method) {
      if (method === 'thread/start') return { thread: { id: 'thread-race' } };
      if (method === 'turn/interrupt') return {};
      if (method === 'turn/start') return new Promise((resolve) => this.turns.push(resolve));
      return {};
    }
    respond() {}
    dispose() {}
  }
  const server = new RacingServer();
  const engine = new StreamEngine({ cwd: TEST_CWD, codexServerFactory: () => server, backoffMs: [10, 10, 10] });
  const events = [];
  engine.on('event', (event) => events.push(event));
  engine.start({ agent: 'codex', prompt: 'old', model: 'gpt-test' });
  await new Promise((resolve) => setImmediate(resolve));
  server.emit('notification', { method: 'turn/started', params: { threadId: 'thread-race', turn: { id: 'old-turn' } } });
  assert.equal(engine.interrupt(), true);
  engine.start({ agent: 'codex', prompt: 'new', model: 'gpt-test', resume: 'thread-race' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(server.turns.length, 2);
  server.turns[0]({ turn: { id: 'old-turn' } });
  server.turns[1]({ turn: { id: 'new-turn' } });
  await new Promise((resolve) => setImmediate(resolve));
  const beforeStale = events.filter((event) => event.type === 'turn_complete').length;
  server.emit('notification', { method: 'turn/completed', params: { threadId: 'thread-race', turn: { id: 'old-turn', status: 'completed' } } });
  assert.equal(events.filter((event) => event.type === 'turn_complete').length, beforeStale);
  server.emit('notification', { method: 'item/agentMessage/delta', params: { threadId: 'thread-race', turnId: 'new-turn', delta: 'new answer' } });
  server.emit('notification', { method: 'turn/completed', params: { threadId: 'thread-race', turn: { id: 'new-turn', status: 'completed' } } });
  assert.equal(events.findLast((event) => event.type === 'delta').text, 'new answer');
  assert.equal(events.filter((event) => event.type === 'turn_complete').length, beforeStale + 1);
  engine.dispose();
});

test('Codex can reuse an interrupted native turn for a follow-up', async () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  class Server extends EventEmitter {
    async connect() {}
    async request(method) {
      if (method === 'thread/start') return { thread: { id: 'thread-steer' } };
      if (method === 'turn/start') return { turn: { id: 'same-turn' } };
      return {};
    }
    dispose() {}
  }
  const server = new Server();
  const engine = new StreamEngine({ cwd: TEST_CWD, codexServerFactory: () => server, backoffMs: [10, 10, 10] });
  const events = [];
  engine.on('event', event => events.push(event));
  try {
    engine.start({ agent: 'codex', prompt: 'Make mockups' });
    await new Promise(resolve => setImmediate(resolve));
    engine.interrupt();
    engine.start({ agent: 'codex', prompt: 'Include a shop', resume: 'thread-steer' });
    await new Promise(resolve => setImmediate(resolve));
    server.emit('notification', { method: 'item/agentMessage/delta', params: { threadId: 'thread-steer', turnId: 'same-turn', delta: 'Shop noted.' } });
    server.emit('notification', { method: 'turn/completed', params: { threadId: 'thread-steer', turn: { id: 'same-turn', status: 'completed' } } });
    assert.equal(events.findLast(event => event.type === 'delta')?.text, 'Shop noted.');
    assert.equal(events.filter(event => event.type === 'turn_complete' && !event.interrupted).length, 1);
    assert.equal(engine.codexActive, false);
  } finally { engine.dispose(); }
});

test('Codex terminal errors appear once; recovered reconnects do not become answer text', () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const engine = new StreamEngine({ cwd: TEST_CWD });
  const events = [];
  engine.on('event', event => events.push(event));
  const failure = 'Permission denied';
  const notify = (method, params) => engine.handleCodexNotification({ method, params });
  try {
    engine.resetCodexTurn({ agent: 'codex' });
    notify('item/agentMessage/delta', { delta: 'Work already done.' });
    notify('error', { error: { message: failure } });
    notify('error', { error: { message: failure } });
    notify('turn/completed', { turn: { id: 'failed-1', status: 'failed', error: { message: failure } } });
    notify('turn/completed', { turn: { id: 'failed-1', status: 'failed', error: { message: failure } } });
    assert.deepEqual(events.filter(e => e.type === 'delta').map(e => e.text), ['Work already done.', `\n\nCodex error: ${failure}`]);
    assert.equal(events.filter(e => e.type === 'turn_complete').length, 1);
    assert.ok(!engine.retryTimer, 'partial work must not replay automatically');

    events.length = 0;
    engine.resetCodexTurn({ agent: 'codex' });
    notify('error', { error: { message: 'Reconnecting... 2/5' }, willRetry: true });
    notify('item/agentMessage/delta', { delta: 'Recovered.' });
    notify('turn/completed', { turn: { id: 'recovered-1', status: 'completed' } });
    assert.deepEqual(events.filter(e => e.type === 'delta').map(e => e.text), ['Recovered.']);
    assert.equal(events.filter(e => e.type === 'notice').length, 1);

    events.length = 0;
    engine.resetCodexTurn({ agent: 'codex' });
    notify('turn/completed', { turn: { id: 'failed-2', status: 'failed' } });
    assert.equal(events.find(e => e.type === 'delta').text, 'Codex error: turn failed', 'failure state resets between turns');

    events.length = 0;
    engine.resetCodexTurn({ agent: 'codex' });
    notify('error', { error: { message: 'Permission denied' } });
    notify('turn/completed', { turn: { id: 'failed-3', status: 'failed' } });
    assert.equal(events.find(e => e.type === 'delta').text, 'Codex error: Permission denied', 'use the error event when completion omits details');
  } finally { engine.dispose(); }
});

test('Codex capacity retry keeps the selected model and thread, is bounded, and Stop cancels it', async () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  class FakeServer extends EventEmitter {
    constructor() { super(); this.calls = []; this.turns = 0; }
    async connect() {}
    async request(method, params) {
      this.calls.push({ method, params });
      if (method === 'thread/start') return { thread: { id: 'capacity-thread' } };
      if (method === 'turn/start') return { turn: { id: `capacity-${++this.turns}` } };
      return {};
    }
    dispose() {}
  }
  const server = new FakeServer();
  const engine = new StreamEngine({ cwd: TEST_CWD, codexServerFactory: () => server, backoffMs: [10, 10, 10] });
  const events = [];
  engine.on('event', event => events.push(event));
  const failure = 'Selected model is at capacity. Please try a different model.';
  const rejectTurn = () => {
    const params = { threadId: 'capacity-thread', turnId: `capacity-${server.turns}`, error: { message: failure } };
    server.emit('notification', { method: 'error', params });
    server.emit('notification', { method: 'turn/completed', params: { threadId: params.threadId, turn: { id: params.turnId, status: 'failed', error: params.error } } });
  };
  try {
    engine.start({ agent: 'codex', prompt: 'Do the task', model: 'manually-selected-model', effort: 'high' });
    await new Promise(resolve => setImmediate(resolve));
    rejectTurn();
    assert.ok(engine.retryTimer);
    assert.equal(events.filter(e => e.type === 'turn_complete').length, 0);
    const retried = new Promise(resolve => engine.once('event', resolve));
    await retried;
    await new Promise(resolve => setImmediate(resolve));
    const calls = server.calls.filter(call => call.method === 'turn/start');
    assert.equal(calls.length, 2);
    assert.ok(calls.every(call => call.params.model === 'manually-selected-model' && call.params.effort === 'high' && call.params.threadId === 'capacity-thread'));
    rejectTurn();
    assert.ok(engine.retryTimer);
    engine.cancel();
    assert.equal(engine.retryTimer, null);

    engine.start({ agent: 'codex', prompt: 'Do the task', model: 'manually-selected-model', attempt: 5 });
    await new Promise(resolve => setImmediate(resolve));
    server.emit('notification', { method: 'item/agentMessage/delta', params: { threadId: 'capacity-thread', turnId: `capacity-${server.turns}`, delta: 'Saved work.' } });
    rejectTurn();
    assert.equal(events.filter(e => e.type === 'upstream_error').length, 1);
    assert.equal(events.filter(e => e.type === 'turn_complete').length, 1);
    assert.deepEqual(events.filter(e => e.type === 'delta').map(e => e.text), ['Saved work.']);
    assert.equal(engine.retryTimer, null);
  } finally { engine.dispose(); }
});

test('Codex resumes partial work after capacity and routing failures without replay or lost usage', async () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  class Server extends EventEmitter {
    calls = []; turns = 0;
    async connect() {}
    async request(method, params) {
      this.calls.push({ method, params });
      if (method === 'thread/start') return { thread: { id: 'partial-thread' } };
      if (method === 'turn/start') return { turn: { id: `partial-${++this.turns}` } };
      return {};
    }
    dispose() {}
  }
  const server = new Server();
  const engine = new StreamEngine({ cwd: TEST_CWD, codexServerFactory: () => server, backoffMs: [10, 10, 10] });
  const events = [];
  engine.on('event', event => events.push(event));
  const notify = (method, params) => server.emit('notification', { method, params: { threadId: 'partial-thread', turnId: `partial-${server.turns}`, ...params } });
  const usage = (input, cached, output, lastInput, lastCached, lastOutput) => notify('thread/tokenUsage/updated', {
    tokenUsage: { total: { inputTokens: input, cachedInputTokens: cached, outputTokens: output, totalTokens: input + output },
      last: { inputTokens: lastInput, cachedInputTokens: lastCached, outputTokens: lastOutput, totalTokens: lastInput + lastOutput } },
  });
  const fail = async (error) => {
    const resumed = new Promise(resolve => engine.once('event', resolve));
    notify('error', { error });
    notify('turn/completed', { turn: { id: `partial-${server.turns}`, status: 'failed', error } });
    assert.ok(engine.retryTimer);
    await resumed; // retry notice; the next session event marks the timer firing
    await new Promise(resolve => engine.once('event', resolve));
    await new Promise(resolve => setImmediate(resolve));
  };
  try {
    engine.start({ agent: 'codex', prompt: 'Original task with side effects', model: 'chosen-model', effort: 'medium', permissionMode: 'ask' });
    await new Promise(resolve => setImmediate(resolve));
    notify('item/agentMessage/delta', { delta: 'I did part one.' });
    notify('item/completed', { item: { type: 'commandExecution', id: 'saved-work', command: 'save changes', aggregatedOutput: 'saved', exitCode: 0 } });
    usage(1000, 100, 100, 100, 50, 10);
    await fail({ message: 'The service is busy', codexErrorInfo: 'serverOverloaded' });
    const retry = server.calls.findLast(call => call.method === 'turn/start').params;
    assert.equal(retry.threadId, 'partial-thread');
    assert.equal(retry.model, 'chosen-model');
    assert.equal(retry.effort, 'medium');
    assert.equal(retry.approvalsReviewer, 'user');
    assert.match(retry.input[0].text, /inspect saved work and completed tool results/);
    assert.doesNotMatch(retry.input[0].text, /Original task with side effects/);
    assert.equal(server.calls.filter(call => call.method === 'thread/start').length, 1);
    const before = events.length;
    server.emit('notification', { method: 'turn/completed', params: { threadId: 'partial-thread', turn: { id: 'partial-1', status: 'failed', error: { message: 'old failure' } } } });
    assert.equal(events.length, before, 'late completions cannot end the recovery attempt');
    usage(1300, 250, 130, 300, 150, 30);
    await fail({ message: 'workspace routing discovery failed' });
    assert.match(server.calls.findLast(call => call.method === 'turn/start').params.input[0].text, /continue only the remaining steps/);
    usage(1400, 300, 140, 100, 50, 10);
    notify('item/agentMessage/delta', { delta: 'Done.' });
    notify('turn/completed', { turn: { id: 'partial-3', status: 'completed' } });
    assert.deepEqual(events.filter(event => event.type === 'delta').map(event => event.text), ['I did part one.', '\n\nDone.']);
    assert.equal(events.filter(event => event.type === 'turn_complete').length, 1);
    assert.equal(events.filter(event => event.type === 'upstream_error').length, 0);
    assert.equal(server.calls.filter(call => call.method === 'turn/interrupt').length, 0, 'failed attempts have already ended');
    assert.equal(events.at(-1).totalTokens, 550);
    assert.deepEqual(events.at(-1).usage, { fresh: 250, cachedInput: 250, cacheWrite: 0, output: 50, peakPrompt: 300 });
  } finally { engine.dispose(); }
});

test('Codex routing failure recovery is cancellable and transient resume failures retain the thread', async () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  class Server extends EventEmitter {
    calls = [];
    async connect() {}
    async request(method, params) {
      this.calls.push({ method, params });
      if (method === 'thread/resume') throw Error('workspace routing discovery failed');
      return {};
    }
    dispose() {}
  }
  const server = new Server();
  const engine = new StreamEngine({ cwd: TEST_CWD, codexServerFactory: () => server, backoffMs: [10, 10, 10] });
  const events = [];
  engine.on('event', event => events.push(event));
  try {
    engine.start({ agent: 'codex', prompt: 'Continue', resume: 'existing-thread', freshPrompt: 'Fresh handoff', model: 'chosen-model' });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(server.calls.map(call => call.method), ['thread/resume'], 'a temporary resume failure must not silently create a fresh thread');
    assert.ok(engine.retryTimer);
    assert.equal(engine.interrupt(), true);
    assert.equal(engine.retryTimer, null);
    assert.equal(events.at(-1).interrupted, true);
    assert.equal(events.filter(event => event.type === 'turn_complete').length, 1);
  } finally { engine.dispose(); }
});

test('slash command ownership stays with the explicitly selected provider', async () => {
  let claudeProbes = 0;
  let geminiProbes = 0;
  const catalog = new SlashCommandCatalog({
    codexCommands: { list: async () => [{ name: 'review', description: 'Review changes' }] },
    workspaceDir: os.tmpdir(),
    cacheFile: path.join(os.tmpdir(), `missing-slash-cache-${process.pid}.json`),
    claudeHome: path.join(os.tmpdir(), `missing-claude-home-${process.pid}`),
    probe: async () => { claudeProbes++; return null; },
    probeGemini: async () => {
      geminiProbes++;
      return [
        { name: 'goal', description: 'Run until the specified goal is completely finished.' },
        { name: 'grill-me', description: 'Interview me to align on a plan.' },
        { name: 'plan', description: 'Plan carefully before executing a task.' },
      ];
    },
  });
  catalog.claudeLive = ['compact', 'review'];
  assert.equal(await catalog.owner('/review', 'codex'), 'codex');
  assert.equal(claudeProbes, 0, 'Codex command lookup does not touch Claude');
  assert.equal(geminiProbes, 0, 'Codex command lookup does not touch Gemini');
  assert.equal(await catalog.owner('/review', 'claude'), 'claude');
  assert.equal(await catalog.owner('/compact', 'codex'), null);
  assert.equal(await catalog.owner('/compact', 'auto'), null);
  assert.equal((await catalog.list()).some(({ name }) => name === 'compact'), false);

  // Antigravity (Gemini) exclusivity & aliases
  assert.equal(await catalog.owner('/goal', 'gemini'), 'gemini');
  assert.equal(await catalog.owner('/grill-me', 'gemini'), 'gemini');
  assert.equal(await catalog.owner('/grillme', 'gemini'), 'gemini');
  assert.equal(await catalog.owner('/goal', 'codex'), null);
  assert.equal(await catalog.owner('/goal', 'claude'), null);
});

test('Codex App Server thread/start, thread/resume, and turn/start follow permissionMode', async () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');

  class MockCodexServer extends EventEmitter {
    constructor() { super(); this.calls = []; }
    async connect() {}
    async request(method, params) {
      this.calls.push({ method, params });
      if (method === 'thread/start') return { thread: { id: 'thread-perm-1' } };
      if (method === 'thread/resume') return { thread: { id: params.threadId } };
      if (method === 'turn/start') return { turn: { id: 'turn-perm-1' } };
      return {};
    }
    respond() {}
    dispose() {}
  }

  // Test Auto mode on Codex App Server
  const autoServer = new MockCodexServer();
  const autoEngine = new StreamEngine({ cwd: TEST_CWD, interactive: true, permissionMode: 'auto', codexServerFactory: () => autoServer });
  autoEngine.start({ agent: 'codex', prompt: 'check code' });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(autoServer.calls[0].method, 'thread/start');
  assert.equal(autoServer.calls[0].params.sandbox, 'workspace-write');
  assert.equal(autoServer.calls[0].params.approvalPolicy, 'on-request');
  assert.equal(autoServer.calls[0].params.approvalsReviewer, 'auto_review');

  assert.equal(autoServer.calls[1].method, 'turn/start');
  assert.equal(autoServer.calls[1].params.sandboxPolicy.type, 'workspaceWrite');
  assert.deepEqual(autoServer.calls[1].params.sandboxPolicy, {
    type: 'workspaceWrite', writableRoots: [TEST_CWD], networkAccess: false,
    excludeTmpdirEnvVar: false, excludeSlashTmp: false,
  });
  assert.equal(autoServer.calls[1].params.approvalPolicy, 'on-request');
  assert.equal(autoServer.calls[1].params.approvalsReviewer, 'auto_review');

  // Test Ask mode on Codex App Server (with resume)
  const askServer = new MockCodexServer();
  const askEngine = new StreamEngine({ cwd: TEST_CWD, interactive: true, permissionMode: 'ask', codexServerFactory: () => askServer });
  askEngine.start({ agent: 'codex', prompt: 'edit file', resume: 'existing-thread-99' });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(askServer.calls[0].method, 'thread/resume');
  assert.equal(askServer.calls[0].params.threadId, 'existing-thread-99');
  assert.equal(askServer.calls[0].params.sandbox, 'workspace-write');
  assert.equal(askServer.calls[0].params.approvalPolicy, 'on-request');
  assert.equal(askServer.calls[0].params.approvalsReviewer, 'user');

  assert.equal(askServer.calls[1].method, 'turn/start');
  assert.equal(askServer.calls[1].params.sandboxPolicy.type, 'workspaceWrite');
  assert.equal(askServer.calls[1].params.approvalPolicy, 'on-request');
  assert.equal(askServer.calls[1].params.approvalsReviewer, 'user');

  const fullServer = new MockCodexServer();
  const fullEngine = new StreamEngine({ cwd: TEST_CWD, interactive: true, permissionMode: 'fullAccess', codexServerFactory: () => fullServer });
  fullEngine.start({ agent: 'codex', prompt: 'inspect code' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fullServer.calls[0].params.sandbox, 'danger-full-access');
  assert.equal(fullServer.calls[0].params.approvalPolicy, 'never');
  assert.deepEqual(fullServer.calls[1].params.sandboxPolicy, { type: 'dangerFullAccess' });
  assert.equal(fullServer.calls[1].params.approvalPolicy, 'never');
});
