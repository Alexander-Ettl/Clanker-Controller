'use strict';
// The pool's key reaches one agy process only: its environment, never process.env; a capped pool stops the turn.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./model-fixture').seedModels();
const { StreamEngine } = require('../lib/stream-engine.js');
const { GeminiApiKeys, setCurrent } = require('../lib/gemini-api-keys.js');
const { subscriptionBilled } = require('../lib/billing-mode.js');

const KEY_A = 'AIzaSyA' + 'a'.repeat(32);
const KEY_B = 'AIzaSyB' + 'b'.repeat(32);

async function pool() {
  let saved;
  const secrets = new Map();
  const keys = new GeminiApiKeys({
    store: { get: () => saved, set: (v) => { saved = JSON.parse(JSON.stringify(v)); } },
    secrets: { get: async (k) => secrets.get(k), store: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } },
  });
  await keys.add('One', KEY_A);
  await keys.add('Two', KEY_B);
  return keys;
}

test('a Neon turn runs on a pool key in its own environment and API-provider settings', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-gemini-api-'));
  const keys = await pool();
  setCurrent(keys);
  t.after(() => { setCurrent(null); fs.rmSync(cwd, { recursive: true, force: true }); });
  const engine = new StreamEngine({ cwd, permissionMode: 'fullAccess', locateImpl: () => ({ agent: 'gemini', path: '/fake/agy', checked: [] }) });

  const spec = engine.commandFor('gemini', 'hi', [], { model: 'gemini-4-neon-high' });
  assert.equal(spec.env.GEMINI_API_KEY, KEY_A, 'the first key with the most room');
  assert.ok(spec.apiKeyId);
  assert.deepEqual(JSON.parse(spec.args[spec.args.indexOf('--settings') + 1]).modelProvider, 'gemini');
  assert.equal(spec.args.filter((a) => a === '--settings').length, 1, 'one --settings flag, merged with the telemetry one');
  assert.equal(spec.agyWarmConfig.apiKeyId, spec.apiKeyId);
  assert.equal(process.env.GEMINI_API_KEY, undefined, 'never process-wide');
  assert.equal(subscriptionBilled('gemini', { env: {} }), true, 'warm-up pings stay on the subscription');

  // Key one fills up: the next turn takes key two, and a warm process on key one is not reused.
  await keys.record(spec.apiKeyId, 8);
  const next = engine.commandFor('gemini', 'hi', [], { model: 'gemini-4-neon-high' });
  assert.equal(next.env.GEMINI_API_KEY, KEY_B);
  engine.warmAgy = { killed: false, exitCode: null, signalCode: null, stdin: { writable: true }, turnCompleted: true, agyWarmConfig: spec.agyWarmConfig };
  assert.equal(engine.canReuseWarmAgy({ model: 'gemini-4-neon-high' }), false);
  engine.warmAgy.agyWarmConfig = next.agyWarmConfig;
  assert.equal(engine.canReuseWarmAgy({ model: 'gemini-4-neon-high' }), true);

  // Other Gemini models and other agents are untouched.
  const carbon = engine.commandFor('gemini', 'hi', [], { model: 'gemini-4-carbon-high' });
  assert.equal(carbon.env, undefined);
  assert.ok(!carbon.args.includes('modelProvider'));
});

test('with every key capped the turn stops with a message instead of using the subscription', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-gemini-api-'));
  const keys = await pool();
  for (const k of keys.snapshot().keys) await keys.record(k.id, 8);
  setCurrent(keys);
  t.after(() => { setCurrent(null); fs.rmSync(cwd, { recursive: true, force: true }); });
  const spawned = [];
  const engine = new StreamEngine({ cwd, locateImpl: () => ({ agent: 'gemini', path: '/fake/agy', checked: [] }), spawnImpl: (...a) => { spawned.push(a); throw Error('must not spawn'); } });
  const events = [];
  engine.on('event', (e) => events.push(e));
  const result = engine.start({ agent: 'gemini', prompt: 'hi', model: 'gemini-4-neon-high' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(result, null);
  assert.equal(spawned.length, 0);
  const capEv = events.find((e) => e.type === 'api_cap');
  assert.ok(capEv, 'emits structured api_cap event instead of raw error delta');
  assert.equal(capEv.reason, 'start');
  assert.match(capEv.text, /reached its \$8 cap this week/);
  assert.ok(events.some((e) => e.type === 'turn_complete' && e.capBlocked));
});

test('automation opt-in keeps Auto/queued/scheduled turns on subscription by default and skipApiKey overrides one turn', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-gemini-auto-'));
  const keys = await pool();
  setCurrent(keys);
  t.after(() => { setCurrent(null); fs.rmSync(cwd, { recursive: true, force: true }); });
  const engine = new StreamEngine({ cwd, permissionMode: 'fullAccess', locateImpl: () => ({ agent: 'gemini', path: '/fake/agy', checked: [] }) });

  // Automation off by default: auto/queued/scheduled stay on subscription.
  assert.equal(keys.plan('gemini-4-neon-high', { source: 'auto' }).use, false);
  assert.equal(keys.plan('gemini-4-neon-high', { source: 'queued' }).use, false);
  assert.equal(keys.plan('gemini-4-neon-high', { source: 'scheduled' }).use, false);
  assert.equal(keys.plan('gemini-4-neon-high', { source: 'manual' }).use, true);

  // One-turn subscription override never toggles the global switch and rejects warm key reuse.
  const keySpec = engine.commandFor('gemini', 'hi', [], { model: 'gemini-4-neon-high' });
  const subPlan = keys.plan('gemini-4-neon-high', { source: 'manual', skipApiKey: true });
  assert.equal(subPlan.use, false);
  assert.equal(keys.enabled, true);
  engine.warmAgy = { killed: false, exitCode: null, signalCode: null, stdin: { writable: true }, turnCompleted: true, agyWarmConfig: keySpec.agyWarmConfig };
  assert.equal(engine.canReuseWarmAgy({ model: 'gemini-4-neon-high', keyPlan: subPlan }), false);

  // Turning on allowAutomation enables keys for Auto/scheduled; if all capped, automated falls back quietly.
  await keys.setAllowAutomation(true);
  assert.equal(keys.plan('gemini-4-neon-high', { source: 'scheduled' }).use, true);
  for (const k of keys.snapshot().keys) await keys.record(k.id, 8);
  const autoCapped = keys.plan('gemini-4-neon-high', { source: 'scheduled' });
  assert.equal(autoCapped.use, false);
  assert.equal(autoCapped.blocked, undefined);
  assert.match(autoCapped.fallbackNotice, /Ran on subscription/);
});

test('mid-turn cap stop halts a running agy turn when live usage crosses the key cap and settles once', async (t) => {
  const { EventEmitter } = require('node:events');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-gemini-midcap-'));
  const keys = await pool();
  await keys.setCap(1); // $1 cap per key
  setCurrent(keys);
  t.after(() => { setCurrent(null); fs.rmSync(cwd, { recursive: true, force: true }); });

  let killed = false;
  let fakeChild = null;
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { writable: true, write() {}, end() {} });
    child.kill = () => { killed = true; child.killed = true; child.exitCode = 0; };
    child.pid = 99999;
    child.exitCode = null;
    child.signalCode = null;
    fakeChild = child;
    return child;
  };
  const engine = new StreamEngine({
    cwd,
    locateImpl: () => ({ agent: 'gemini', path: '/fake/agy', checked: [] }),
    spawnImpl,
    agyUsageReader: () => null,
    costPricer: ({ usage }) => ({ usd: ((usage.fresh || 0) * 3 + (usage.output || 0) * 15) / 1e6, source: 'test' }),
  });
  const events = [];
  engine.on('event', (e) => events.push(e));
  engine.start({ agent: 'gemini', prompt: 'heavy task', model: 'gemini-4-neon-high' });
  // Emit a step whose usage costs $1.05 (350k input -> $1.05 > $1 cap).
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({
    event: 'step_update',
    step_update: { step_index: 1, step_type: 'tool', state: 'DONE', usage: { input_tokens: 350000, output_tokens: 0 } },
  }) + '\n'));
  await new Promise((resolve) => setTimeout(resolve, 40));

  const capEv = events.find((e) => e.type === 'api_cap' && e.reason === 'midTurn');
  assert.ok(capEv, 'emits midTurn api_cap');
  assert.equal(capEv.nextKey?.label, 'Two', 'offers second key with room left');
  assert.ok(events.some((e) => e.type === 'turn_complete' && e.capStop === true));
  assert.equal(events.filter((e) => e.type === 'api_key_spend').length, 1, 'settles spend exactly once');
  assert.equal(engine.warmAgy, null, 'evicts warm process');
  assert.ok(keys.spent(capEv.keyId) >= 1, 'recorded spend into key ledger');
  void killed;
});

test('api-cost CostMeter separates subscription value from paid API key spend', () => {
  const { CostMeter } = require('../lib/api-cost.js');
  let ledger = null;
  const meter = new CostMeter({
    store: { get: () => ledger, set: (v) => { ledger = v; } },
    priceStore: { get: () => null, set: () => {} },
    broadcast: () => {},
    now: () => Date.UTC(2026, 11, 6),
  });
  meter.record('claude', { usd: 12.5 }, { billing: 'subscription' });
  meter.record('gemini', { usd: 4.2 }, { billing: 'apiKey' });
  const msg = meter.message();
  assert.equal(msg.totalUsd, 16.7);
  assert.equal(msg.subscriptionUsd, 12.5);
  assert.equal(msg.apiKeyUsd, 4.2);
  assert.equal(msg.byAgentApiKey.gemini, 4.2);
  assert.equal(msg.byAgentSubscription.gemini, 0);
  assert.equal(msg.byAgentSubscription.claude, 12.5);
});
