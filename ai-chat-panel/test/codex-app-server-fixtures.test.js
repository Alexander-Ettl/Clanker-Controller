'use strict';

// Replays deterministic bidirectional Codex `app-server` JSON-RPC fixtures
// (ai-chat-panel/test/fixtures/codex-app-server/*.json) through the real
// `CodexAppServer` stdio transport and `StreamEngine`.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CodexAppServer } = require('../lib/codex-app-server.js');
const { StreamEngine } = require('../lib/stream-engine.js');
require('./model-fixture').seedModels();

const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'codex-app-server');
const FIXTURE_FILES = fs.readdirSync(FIXTURE_DIR).filter((name) => name.endsWith('.json')).sort();

const LEAKS = [
  [/\/home\/(?!user\b)[a-z][\w.-]*/i, 'a home directory'],
  [/[A-Z]:\\Users\\(?!user\b)[^\\"\s]+/i, 'a Windows user folder'],
  [/\/Users\/(?!user\b)[a-z][\w.-]*/i, 'a macOS user folder'],
  [/[\w.+-]+@(?!example\.(com|org)\b)[\w-]+\.[\w.-]+/i, 'an email address'],
  [/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[\w.-]{20,}|eyJ[\w-]{20,}\.[\w-]{10,})/, 'a token'],
];

function subsetMatch(actual, expected, pathLabel = '') {
  if (expected === null || typeof expected !== 'object') {
    assert.deepEqual(actual, expected, `mismatch at ${pathLabel || 'root'}`);
    return;
  }
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `expected array at ${pathLabel}`);
    assert.equal(actual.length, expected.length, `array length mismatch at ${pathLabel}`);
    for (let i = 0; i < expected.length; i += 1) subsetMatch(actual[i], expected[i], `${pathLabel}[${i}]`);
    return;
  }
  assert.ok(actual && typeof actual === 'object', `expected object at ${pathLabel}`);
  for (const [key, val] of Object.entries(expected)) {
    subsetMatch(actual[key], val, pathLabel ? `${pathLabel}.${key}` : key);
  }
}

class PipedFakeChild extends EventEmitter {
  constructor() {
    super();
    this.pid = 42000;
    this.exitCode = null;
    this.signalCode = null;
    this.killed = false;
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
    this.stdin = new EventEmitter();
    this.stdin.writable = true;
    this.inbox = [];
    this.waiters = [];
    this.methodOrder = [];
    this.stdin.write = (chunk) => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        assert.equal('jsonrpc' in msg, false, `Codex app-server JSONL must not include jsonrpc: ${line}`);
        if (msg.method) this.methodOrder.push(msg.method);
        this.inbox.push(msg);
      }
      this.flushWaiters();
      return true;
    };
    this.stdin.end = () => { this.stdin.writable = false; };
  }

  flushWaiters() {
    for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
      const waiter = this.waiters[i];
      const idx = this.inbox.findIndex(waiter.predicate);
      if (idx >= 0) {
        const [msg] = this.inbox.splice(idx, 1);
        this.waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(msg);
      }
    }
  }

  nextMessage(predicate, label, timeoutMs = 3000) {
    const idx = this.inbox.findIndex(predicate);
    if (idx >= 0) return Promise.resolve(this.inbox.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pos = this.waiters.indexOf(waiter);
        if (pos >= 0) this.waiters.splice(pos, 1);
        reject(new Error(`Timed out waiting for client message: ${label}; remaining inbox: ${JSON.stringify(this.inbox)}`));
      }, timeoutMs);
      const waiter = { predicate, resolve, timer };
      this.waiters.push(waiter);
    });
  }

  sendToClient(message) {
    this.stdout.emit('data', Buffer.from(`${JSON.stringify(message)}\n`, 'utf8'));
  }

  kill() {
    this.killed = true;
    this.exitCode = 0;
  }
}

async function replayFixture(fixture) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-codex-fixture-'));
  const child = new PipedFakeChild();
  const events = [];
  const eventWaiters = [];
  const held = new Map();

  const engine = new StreamEngine({
    cwd,
    ...(fixture.engineOptions || {}),
    codexServerFactory: (options) => new CodexAppServer({
      ...options,
      locateImpl: () => ({ agent: 'codex', path: 'codex-fixture', checked: ['codex-fixture'] }),
      spawnImpl: () => child,
    }),
  });

  const matchEvent = (ev, type, match) => {
    if (ev.type !== type) return false;
    if (!match) return true;
    return Object.entries(match).every(([k, v]) => JSON.stringify(ev[k]) === JSON.stringify(v));
  };

  engine.on('event', (event) => {
    const cloned = JSON.parse(JSON.stringify(event));
    events.push(cloned);
    for (let i = eventWaiters.length - 1; i >= 0; i -= 1) {
      const w = eventWaiters[i];
      if (matchEvent(cloned, w.type, w.match)) {
        eventWaiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(cloned);
      }
    }
  });

  let eventCursor = 0;
  const waitForEvent = (type, match, timeoutMs = 3000) => {
    for (let i = eventCursor; i < events.length; i += 1) {
      if (matchEvent(events[i], type, match)) {
        eventCursor = i + 1;
        return Promise.resolve(events[i]);
      }
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pos = eventWaiters.indexOf(w);
        if (pos >= 0) eventWaiters.splice(pos, 1);
        reject(new Error(`Timed out waiting for event ${type} ${JSON.stringify(match || {})}; saw: ${JSON.stringify(events)}`));
      }, timeoutMs);
      const w = {
        type,
        match,
        timer,
        resolve: (ev) => {
          eventCursor = events.length;
          resolve(ev);
        },
      };
      eventWaiters.push(w);
    });
  };

  try {
    for (const step of fixture.steps) {
      switch (step.action) {
        case 'start_turn':
          engine.start({ agent: 'codex', ...step.turn });
          break;
        case 'expect_request': {
          const msg = await child.nextMessage((m) => m.method === step.method && 'id' in m, `request ${step.method}`);
          if (step.paramsMatch) subsetMatch(msg.params, step.paramsMatch, `${step.method}.params`);
          if (step.holdAs) held.set(step.holdAs, msg.id);
          else {
            child.sendToClient({ id: msg.id, result: step.reply ?? {} });
            await new Promise((resolve) => setImmediate(resolve));
          }
          break;
        }
        case 'expect_notification': {
          const msg = await child.nextMessage((m) => m.method === step.method && !('id' in m), `notification ${step.method}`);
          if (step.paramsMatch) subsetMatch(msg.params, step.paramsMatch, `${step.method}.params`);
          break;
        }
        case 'expect_response': {
          const msg = await child.nextMessage((m) => !m.method && String(m.id) === String(step.id), `response id=${step.id}`);
          if ('result' in step) assert.deepEqual(msg.result, step.result, `response result mismatch for id=${step.id}`);
          if (step.errorMessageMatch) {
            assert.ok(msg.error && typeof msg.error.message === 'string', `expected JSON-RPC error for id=${step.id}`);
            assert.match(msg.error.message, new RegExp(step.errorMessageMatch, 'i'));
          }
          break;
        }
        case 'assert_no_request': {
          // Allow several microtask/macrotask ticks so any premature send would surface.
          await new Promise((resolve) => setTimeout(resolve, 25));
          const premature = child.inbox.find((m) => m.method === step.method);
          assert.equal(premature, undefined, `unexpected premature request ${step.method}: ${JSON.stringify(premature)}`);
          break;
        }
        case 'reply_held': {
          assert.ok(held.has(step.key), `unknown held request key ${step.key}`);
          const id = held.get(step.key);
          held.delete(step.key);
          child.sendToClient({ id, result: step.reply ?? {} });
          await new Promise((resolve) => setImmediate(resolve));
          break;
        }
        case 'server_notify':
          child.sendToClient({ method: step.method, params: step.params || {} });
          break;
        case 'server_request':
          child.sendToClient({ id: step.id, method: step.method, params: step.params || {} });
          break;
        case 'respond_approval':
          assert.equal(engine.respondToApproval(step.actionId, Boolean(step.approved), { always: Boolean(step.always) }), true);
          break;
        case 'respond_question':
          assert.equal(engine.respondToQuestion(step.actionId, step.answers), true);
          break;
        case 'interrupt':
          assert.equal(engine.interrupt(), true);
          break;
        case 'wait_event':
          await waitForEvent(step.type, step.match);
          break;
        default:
          throw new Error(`Unknown fixture step action: ${step.action}`);
      }
    }
    return { events, methodOrder: child.methodOrder };
  } finally {
    engine.dispose();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

assert.ok(FIXTURE_FILES.length >= 5, 'expected at least 5 Codex app-server fixtures');

for (const file of FIXTURE_FILES) {
  const fullPath = path.join(FIXTURE_DIR, file);
  const rawText = fs.readFileSync(fullPath, 'utf8');
  const fixture = JSON.parse(rawText);

  test(`codex app-server fixture ${fixture.name}: holds no personal data`, () => {
    for (const [pattern, what] of LEAKS) {
      assert.doesNotMatch(rawText, pattern, `${file} contains ${what}`);
    }
  });

  test(`codex app-server fixture ${fixture.name}: replays deterministically over piped JSONL`, async () => {
    const { events, methodOrder } = await replayFixture(fixture);
    assert.deepEqual(methodOrder, fixture.expectedRequestOrder);
    assert.deepEqual(events, fixture.expectedEvents);
  });
}
