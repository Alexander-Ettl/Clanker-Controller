'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { StreamEngine } = require('../lib/stream-engine.ts');
const { boundedQuotaRead } = require('../lib/quota-sources.ts');
const flush = () => new Promise(resolve => setImmediate(resolve));

function writerFixture(t, rejectOn = 'thread/resume') {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-writer-test-'));
  const engine = new StreamEngine({ cwd: dir, pollBridgeAgents: false });
  let locked = true, createdThreads = 0;
  const calls = [], events = [];
  const server = {
    connect: async () => {},
    request: async (method, params) => {
      calls.push({ method, params });
      if (locked && method === rejectOn) throw new Error('thread fixture-thread already has an active writer');
      if (method === 'thread/start') return { thread: { id: 'created-' + ++createdThreads } };
      if (method === 'thread/resume') return { thread: { id: params.threadId } };
      if (method === 'turn/start') return { turn: { id: 'accepted-turn' } };
      throw new Error('Unexpected mocked RPC: ' + method);
    },
  };
  engine.getCodexServer = () => server;
  engine.on('event', event => events.push(event));
  t.after(() => { engine.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  const start = (resume = 'fixture-thread') => engine.startCodex({ prompt: 'Original user prompt', resume, model: 'gpt-test',
    codexProfile: { id: 'fixture-account', env: {} }, attachments: [] });
  return { engine, calls, events, start, unlock: () => { locked = false; } };
}

test('Codex lock before turn acceptance retries the same prompt and clears once on success', async t => {
  const mock = writerFixture(t, 'turn/start');
  mock.start();
  await flush();
  const original = mock.events.find(event => event.type === 'codexWriterWait').wait;
  assert.equal(original.retryAt - original.since, 5000);
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(mock.events.filter(event => event.type === 'notice').length, 1, 'no repeat text notice');
  const waits = mock.events.filter(event => event.type === 'codexWriterWait');
  assert.equal(waits.length, 2);
  assert.equal(waits[1].wait.since, original.since);
  mock.unlock();
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(mock.engine.codexWriterWait, null);
  assert.equal(mock.events.filter(event => event.type === 'codexWriterWait' && !event.wait).length, 1);
  const started = mock.calls.filter(call => call.method === 'turn/start');
  assert.equal(started.length, 3, 'two rejected checks and one accepted delivery only');
  for (const call of started) {
    assert.equal(call.params.threadId, 'fixture-thread');
    assert.equal(call.params.input[0].text, 'Original user prompt');
  }
  assert.equal(mock.engine.codexTurnId, 'accepted-turn');
});

test('Stop cancels a held original send, never issues native interrupt nor retries after cancellation', async t => {
  const mock = writerFixture(t);
  mock.start();
  await flush();
  assert.ok(mock.engine.codexWriterWait);
  assert.equal(mock.engine.interrupt(), true);
  assert.equal(mock.engine.interrupt(), false);
  t.mock.timers.tick(30_000);
  await flush();
  assert.equal(mock.calls.filter(call => call.method === 'thread/resume').length, 1);
  assert.equal(mock.calls.some(call => call.method === 'turn/interrupt'), false);
  assert.equal(mock.events.filter(event => event.type === 'turn_complete' && event.interrupted).length, 1);
  assert.equal(mock.engine.codexWriterWait, null);
});

test('a quota source timeout leaves healthy sources usable, refuses duplicate reads and recovers when settled', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release, calls = 0, healthyValue = 72;
  const slow = () => { calls += 1; return calls === 1 ? new Promise(done => { release = done; }) : Promise.resolve(52); };
  const healthy = () => Promise.resolve(healthyValue);
  const a = boundedQuotaRead(slow, null, 50), b = boundedQuotaRead(slow, null, 50);
  assert.equal(a, b);
  assert.equal(await boundedQuotaRead(healthy, null, 50), 72);
  t.mock.timers.tick(50);
  assert.equal(await a, null);
  assert.equal(await boundedQuotaRead(slow, null, 50), null, 'no overlapping RPC on expiry');
  assert.equal(calls, 1);
  release(80);
  await flush();
  assert.equal(await boundedQuotaRead(slow, null, 50), 52, 'late old reading never overwrites the next attempt');
  assert.equal(calls, 2);
  healthyValue = 71;
  assert.equal(await boundedQuotaRead(healthy, null, 50), 71);
  assert.equal(await boundedQuotaRead(() => { throw new Error('fixture transport stopped'); }, null, 50), null);
});

test('a stable quota source dedupes new snapshot closures until its timed-out read settles', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  let finish;
  const readSnapshot = (snapshot) => {
    calls.push(snapshot);
    return snapshot === 'old' ? new Promise(done => { finish = done; }) : Promise.resolve(snapshot);
  };
  const poll = snapshot => boundedQuotaRead(() => readSnapshot(snapshot), null, 50, readSnapshot);
  const old = poll('old');
  assert.equal(poll('before timeout'), old);
  await flush();
  t.mock.timers.tick(50);
  assert.equal(await old, null);
  assert.equal(await poll('after timeout'), null);
  assert.equal(await poll('another poll'), null);
  assert.deepEqual(calls, ['old']);
  finish('late old data');
  await flush();
  assert.equal(await poll('latest snapshot'), 'latest snapshot');
  assert.deepEqual(calls, ['old', 'latest snapshot']);
});

test('locked noninterrupting follow-up queues once with its draft and attachment, without a side model', async () => {
  const Module = require('node:module');
  const actualLoad = Module._load;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-writer-draft-'));
  const attachment = path.join(dir, 'fixture.txt');
  const queue = [], notices = [];
  fs.writeFileSync(attachment, 'synthetic review evidence');
  try {
    let ChatRun;
    Module._load = function (request, ...rest) {
      return request === 'vscode'
        ? { env: { language: 'en' }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } }
        : actualLoad.call(this, request, ...rest);
    };
    try { ({ ChatRun } = require('../extension.ts')); }
    finally { Module._load = actualLoad; }
    const fake = {
      chat: { id: 'fixture-chat' }, turn: { agentId: 'codex' }, queue, deps: { attachmentsDir: dir },
      codexWriterWait: { since: 20, retryAt: 25 },
      branchTargetFor: () => null,
      enqueue: draft => queue.push(draft),
      startTurn: () => { throw new Error('must not launch any turn'); },
      runSideQuestionFallback: () => { throw new Error('must not start a side model'); },
      post: message => notices.push(message),
    };
    const draft = { exchangeId: 'fixture-exchange', text: 'Continue the queued review', attachments: [attachment] };
    assert.equal(await ChatRun.prototype.steerWithoutInterrupt.call(fake, draft), true);
    assert.equal(await ChatRun.prototype.steerWithoutInterrupt.call(fake, draft), true);
    assert.deepEqual(queue, [{ ...draft, id: draft.exchangeId, queued: true }]);
    assert.equal(notices.length, 1);
    assert.match(notices[0].text, /queue.*without interrupting/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Stop releases only its owned idle writer and a waiting chat delivers its original prompt once', async t => {
  const { EventEmitter } = require('node:events');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_700_000_000_000 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-writer-ttl-'));
  const lease = path.join(dir, 'synthetic-lease');
  const profile = { id: 'fixture', env: {} };
  const clients = [];
  function client(name) {
    const calls = [];
    let owns = false;
    const server = Object.assign(new EventEmitter(), {
      connect: async () => {},
      request: async (method, params) => {
        calls.push({ method, params });
        if (method === 'thread/resume') {
          if (!owns) {
            try { fs.writeFileSync(lease, name, { flag: 'wx' }); }
            catch (err) {
              if (err.code !== 'EEXIST') throw err;
              throw new Error('thread fixture-thread already has an active writer');
            }
            owns = true;
          }
          return { thread: { id: params.threadId } };
        }
        if (method === 'turn/start') return { turn: { id: name + '-turn' } };
        if (method === 'turn/interrupt') return {};
        throw new Error('Unexpected mocked RPC: ' + method);
      },
      dispose() {
        if (owns) {
          assert.equal(fs.readFileSync(lease, 'utf8'), name);
          fs.unlinkSync(lease);
          owns = false;
        }
      },
    });
    const engine = new StreamEngine({ cwd: dir, pollBridgeAgents: false, codexIdleMs: 200, codexServerFactory: () => server });
    clients.push(engine);
    return { engine, calls, send: prompt => engine.start({ agent: 'codex', resume: 'fixture-thread', prompt, codexProfile: profile }) };
  }
  t.after(() => { for (const engine of clients) engine.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  const owner = client('owner'), waiter = client('waiter');
  owner.send('First task');
  await flush();
  waiter.send('Original task');
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  assert.ok(waiter.engine.codexWriterWait);
  assert.equal(fs.readFileSync(lease, 'utf8'), 'owner', 'an active owner does not expire');
  assert.equal(owner.engine.interrupt(), true);
  await flush();
  t.mock.timers.tick(199);
  assert.equal(fs.readFileSync(lease, 'utf8'), 'owner', 'the configured grace period is respected');
  t.mock.timers.tick(1);
  assert.equal(fs.existsSync(lease), false, 'the stopped owner expires even without a completion notification');
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(fs.readFileSync(lease, 'utf8'), 'waiter');
  assert.equal(waiter.engine.codexWriterWait, null);
  const started = waiter.calls.filter(call => call.method === 'turn/start');
  assert.equal(started.length, 1);
  assert.equal(started[0].params.threadId, 'fixture-thread');
  assert.equal(started[0].params.input[0].text, 'Original task');
  assert.deepEqual(owner.calls.filter(call => call.method === 'turn/interrupt').map(call => call.params.turnId), ['owner-turn']);
  assert.ok(waiter.calls.every(call => call.method === 'thread/resume' || call.method === 'turn/start'));
});

test('a lock on turn/start retries the thread issued by the server, not a second new chat', async t => {
  const mock = writerFixture(t, 'turn/start');
  mock.start(null);
  await flush();
  assert.ok(mock.engine.codexWriterWait);
  mock.unlock();
  t.mock.timers.tick(5000);
  await flush();
  assert.deepEqual(mock.calls.map(c => c.method), ['thread/start', 'turn/start', 'thread/resume', 'turn/start']);
  const retry = mock.calls.at(-1);
  assert.equal(retry.params.threadId, 'created-1');
  assert.equal(retry.params.input[0].text, 'Original user prompt');
  assert.equal(mock.engine.codexWriterWait, null);
});
