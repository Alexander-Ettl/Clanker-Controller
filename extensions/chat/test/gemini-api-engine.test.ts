'use strict';
// The pool's key reaches one agy process only: its environment, never process.env; a capped pool stops the turn.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./model-fixture.ts').seedModels();
const { StreamEngine } = require('../lib/stream-engine.ts');
const { GeminiApiKeys, setCurrent } = require('../lib/gemini-api-keys.ts');
const { subscriptionBilled } = require('../lib/billing-mode.ts');

const KEY_A = 'AIzaSyA' + 'a'.repeat(32);
const KEY_B = 'AQ.' + 'b'.repeat(46);

async function pool({ priority = 'api-first', autoSwitch = true } = {}) {
  let saved;
  const secrets = new Map();
  const keys = new GeminiApiKeys({
    store: { get: () => saved, set: (v) => { saved = JSON.parse(JSON.stringify(v)); } },
    secrets: { get: async (k) => secrets.get(k), store: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } },
  });
  await keys.add('One', KEY_A);
  await keys.add('Two', KEY_B);
  await keys.setPriority(priority);
  await keys.setAutoSwitch(autoSwitch);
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

test('with every key capped and autoSwitch off, the turn stops with a message instead of using the subscription', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-gemini-api-'));
  const keys = await pool({ priority: 'api-first', autoSwitch: false });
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
  assert.match(capEv.text, /reached its \$8 cap this month/);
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
  assert.match(autoCapped.fallbackNotice, /Antigravity subscription/);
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
  assert.equal(capEv.spentUsd, keys.spent(capEv.keyId), 'spentUsd is not double-counted');
  assert.equal(capEv.autoSwitch, true, 'carries autoSwitch flag for automatic continuation');
  void killed;
});

test('cumulative agy result.usage does not double-count earlier turns in the key ledger', async (t) => {
  const { EventEmitter } = require('node:events');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-gemini-nodup-'));
  const keys = await pool({ priority: 'api-first', autoSwitch: true });
  setCurrent(keys);
  t.after(() => { setCurrent(null); fs.rmSync(cwd, { recursive: true, force: true }); });

  let fakeChild = null;
  let turnNumber = 0;
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { writable: true, write() {}, end() {} });
    child.kill = () => { child.killed = true; child.exitCode = 0; };
    child.pid = 99998;
    child.exitCode = null;
    child.signalCode = null;
    fakeChild = child;
    return child;
  };
  // Each turn actually costs $1.50 in trajectory DB (500k fresh input at $3/M), while agy result.usage is cumulative ($1.50, then $3.00).
  const engine = new StreamEngine({
    cwd,
    keepAgyWarm: false,
    locateImpl: () => ({ agent: 'gemini', path: '/fake/agy', checked: [] }),
    spawnImpl,
    agyLatestIdxReader: () => turnNumber * 10,
    agyUsageReader: () => ({ calls: 1, lastIdx: turnNumber * 10 + 1, fresh: 500000, cachedInput: 0, output: 0, lastCall: { fresh: 500000, cachedInput: 0, output: 0 } }),
    costPricer: ({ usage }) => ({ usd: ((usage.fresh || 0) * 3 + (usage.cachedInput || 0) * 0.15 + (usage.output || 0) * 15) / 1e6, source: 'test' }),
  });

  // Turn 1: actual $1.50, cumulative result.usage $1.50
  turnNumber = 1;
  engine.start({ agent: 'gemini', prompt: 'turn 1', model: 'gemini-4-neon-high', resume: '11111111-1111-4111-8111-111111111111' });
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'result', result: { status: 'OK', usage: { input_tokens: 500000, cache_read_tokens: 0, output_tokens: 0 } } }) + '\n'));
  fakeChild.emit('close', 0);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(keys.snapshot().spentUsd, 1.5);

  // Turn 2: actual $1.50, cumulative result.usage $3.00 (1,000,000 input) — must record $1.50, total $3.00 (not $4.50!)
  turnNumber = 2;
  engine.start({ agent: 'gemini', prompt: 'turn 2', model: 'gemini-4-neon-high', resume: '11111111-1111-4111-8111-111111111111' });
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'result', result: { status: 'OK', usage: { input_tokens: 1000000, cache_read_tokens: 0, output_tokens: 0 } } }) + '\n'));
  fakeChild.emit('close', 0);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(keys.snapshot().spentUsd, 3, 'cumulative result.usage never double-counts prior turns');
});

test('Auto-Routing keeps Gemini 4 Neon eligible at 0% subscription when API key budget is available', async (t) => {
  const { capped } = require('../lib/routing.ts');
  const { quotaAvailable } = require('../lib/turn-record.ts');
  const keys = await pool({ priority: 'auto', autoSwitch: true });
  await keys.setAllowAutomation(true);
  setCurrent(keys);
  t.after(() => setCurrent(null));

  const neon = { id: 'gemini-4-neon-high', agent: 'gemini', model: 'gemini-4-neon-high' };
  const carbon = { id: 'gemini-4-carbon-high', agent: 'gemini', model: 'gemini-4-carbon-high' };
  const zeroQuotas = { gemini: { remaining: 0 } };
  assert.equal(capped(neon, zeroQuotas), false, 'Neon stays eligible with API budget');
  assert.equal(keys.budgetRemainingPct(neon.model, { source: 'auto' }), 100);
  assert.equal(quotaAvailable(zeroQuotas, { model: 'gemini', modelId: neon.id }), true);
  assert.equal(capped(carbon, zeroQuotas), true, 'non-Neon models still respect 0% subscription quota');
});

test('api-cost CostMeter separates subscription value from paid API key spend', () => {
  const { CostMeter } = require('../lib/api-cost.ts');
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

test('agy usage parsing never double-counts thinking_tokens already included in output_tokens', () => {
  const { StreamEngine: Engine } = require('../lib/stream-engine.ts');
  const eng = new Engine({ cwd: os.tmpdir(), keepAgyWarm: false });
  // In real agy gen_metadata (2,009/2,009 calls), output_tokens (f3) === thinking_tokens (f9) + response_tokens (f10).
  const parsed = eng.parseAgyUsage({ input_tokens: 10000, cache_read_tokens: 200000, output_tokens: 1888, thinking_tokens: 647 });
  assert.deepEqual(parsed, { fresh: 10000, cachedInput: 200000, output: 1888 });
  const fallback = eng.parseAgyUsage({ input_tokens: 1000, cache_read_tokens: 0, output_tokens: 0, thinking_tokens: 420 });
  assert.deepEqual(fallback, { fresh: 1000, cachedInput: 0, output: 420 });
  const events = [];
  eng.on('event', (e) => events.push(e));
  eng.consumeLine(JSON.stringify({
    event: 'result',
    result: { status: 'SUCCESS', usage: { input_tokens: 10000, cache_read_tokens: 200000, output_tokens: 1888, thinking_tokens: 647 } },
  }), 'gemini');
  const done = events.find((e) => e.type === 'turn_complete');
  assert.equal(done?.usage?.output, 1888, 'turn_complete usage must not double-count agy thinking_tokens');
});

test('resumed API-key turn with missing pre-turn DB baseline never re-bills prior turns from idx 0', async (t) => {
  const { EventEmitter } = require('node:events');
  const keys = await pool({ priority: 'api-first', capUsd: 9 });
  setCurrent(keys);
  t.after(() => setCurrent(null));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-baseline-guard-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

  let usageReaderCalled = false;
  let fakeChild;
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.pid = 99002;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { writable: true, write() {}, end() {}, on() {} };
    child.kill = () => {};
    fakeChild = child;
    return child;
  };
  const engine = new StreamEngine({
    cwd,
    keepAgyWarm: false,
    locateImpl: () => ({ agent: 'gemini', path: '/fake/agy', checked: [] }),
    spawnImpl,
    agyLatestIdxReader: () => -1, // simulates unreadable/missing pre-turn DB on resumed conversation
    agyUsageReader: () => {
      usageReaderCalled = true;
      return { calls: 99, lastIdx: 98, fresh: 900000, cachedInput: 0, output: 0 }; // would falsely charge $2.70!
    },
    costPricer: ({ usage }) => ({ usd: ((usage.fresh || 0) * 3 + (usage.cachedInput || 0) * 0.15 + (usage.output || 0) * 15) / 1e6, source: 'test' }),
  });

  engine.start({ agent: 'gemini', prompt: 'short follow-up', model: 'gemini-4-neon-high', resume: '22222222-2222-4222-8222-222222222222' });
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({
    event: 'step_update',
    step_update: { step_index: 1, step_type: 'agent_response', state: 'DONE', usage: { input_tokens: 20000, cache_read_tokens: 400000, output_tokens: 4000, thinking_tokens: 1500 } },
  }) + '\n'));
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({
    event: 'result',
    result: { status: 'OK', usage: { input_tokens: 920000, cache_read_tokens: 400000, output_tokens: 4000, thinking_tokens: 1500 } },
  }) + '\n'));
  fakeChild.emit('close', 0);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(usageReaderCalled, false, 'must not sum gen_metadata from -1 on a resumed conversation');
  // 20k*$3 + 400k*$0.15 + 4k*$15 = $0.06 + $0.06 + $0.06 = $0.18 (NOT $2.70!)
  assert.equal(keys.snapshot().spentUsd, 0.18);
});

test('step_update error_message with Google monthly spending cap stops the turn immediately, marks key exhausted, and offers nextKey', async (t) => {
  const { EventEmitter } = require('node:events');
  const keys = await pool({ priority: 'api-first', autoSwitch: true });
  setCurrent(keys);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-google-cap-err-'));
  const agyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-home-'));
  t.after(() => {
    setCurrent(null);
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(agyHome, { recursive: true, force: true });
  });

  const convId = '33333333-3333-4333-8333-333333333333';
  const logsDir = path.join(agyHome, '.gemini', 'antigravity-cli', 'brain', convId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(path.join(logsDir, 'transcript.jsonl'), JSON.stringify({
    step_index: 7750,
    source: 'SYSTEM',
    type: 'ERROR_MESSAGE',
    status: 'DONE',
    error: 'API error (attempt 1): Error 429, Message: Your project is temporarily rate-limited to prevent exceeding its monthly spending cap. Please raise your project spend cap or wait before retrying., Status: RESOURCE_EXHAUSTED, Details: []',
  }) + '\n');

  let killed = false;
  let fakeChild;
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.pid = 99003;
    child.exitCode = null;
    child.signalCode = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { writable: true, write() {}, end() {}, on() {} };
    child.kill = () => { killed = true; };
    fakeChild = child;
    return child;
  };
  const engine = new StreamEngine({
    cwd,
    agyHome,
    keepAgyWarm: false,
    locateImpl: () => ({ agent: 'gemini', path: '/fake/agy', checked: [] }),
    spawnImpl,
    agyLatestIdxReader: () => -1,
  });
  const events = [];
  engine.on('event', (e) => events.push(e));

  engine.start({ agent: 'gemini', prompt: 'continue', model: 'gemini-4-neon-high' });
  const activeKeyId = engine.turnApiKeyId;
  assert.ok(activeKeyId);

  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'init', conversation_id: convId }) + '\n'));
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({
    event: 'step_update',
    step_update: { conversation_id: convId, step_index: 7750, state: 'DONE', step_type: 'error_message' },
  }) + '\n'));

  // The transcript is read off the host thread; poll instead of a fixed sleep so slow CI runners do not miss it.
  for (const end = Date.now() + 5000; !killed && Date.now() < end;) await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(killed, true, 'hung/retrying agy process must be terminated immediately');
  assert.equal(keys.isCooledDown(activeKeyId), true, 'exhausted key must be cooled down immediately');
  const capEv = events.find((e) => e.type === 'api_cap');
  assert.ok(capEv, 'must emit api_cap event');
  assert.equal(capEv.reason, 'midTurn');
  assert.equal(capEv.capSource, 'google');
  assert.match(capEv.text, /monthly spending cap/i);
  assert.ok(capEv.nextKey && capEv.nextKey.id !== activeKeyId, 'must suggest the second available API key');
  assert.ok(events.some((e) => e.type === 'turn_complete' && e.capStop && e.interrupted), 'must end the running state cleanly');
});

test('step_update error_message post-error silence watchdog terminates hung agy cleanly when result never arrives', async (t) => {
  const { EventEmitter } = require('node:events');
  setCurrent(null);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-err-hang-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));

  let killed = false;
  let fakeChild;
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.pid = 99004;
    child.exitCode = null;
    child.signalCode = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { writable: true, write() {}, end() {}, on() {} };
    child.kill = () => { killed = true; };
    fakeChild = child;
    return child;
  };
  const engine = new StreamEngine({
    cwd,
    keepAgyWarm: false,
    locateImpl: () => ({ agent: 'gemini', path: '/fake/agy', checked: [] }),
    spawnImpl,
    agyErrorReader: () => 'API error (attempt 8): Error 500 Internal Server Error',
    agyErrorHangMs: 60,
  });
  const events = [];
  engine.on('event', (e) => events.push(e));

  engine.start({ agent: 'gemini', prompt: 'hello', model: 'gemini-4-neon-high' });
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({
    event: 'step_update',
    step_update: { conversation_id: '44444444-4444-4444-8444-444444444444', step_index: 12, state: 'DONE', step_type: 'error_message' },
  }) + '\n'));

  const deadline = Date.now() + 2000;
  while (!killed && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 15));
  }

  assert.equal(killed, true, 'hung agy must be killed when no result arrives after error_message');
  assert.ok(events.some((e) => e.type === 'provider_notice' && /Error 500/.test(e.text)), 'surfaces retry error visibly');
  assert.ok(events.some((e) => e.type === 'delta' && /Gemini error:.*Error 500/.test(e.text)), 'reports final error text');
  assert.ok(events.some((e) => e.type === 'turn_complete' && e.interrupted), 'completes turn so UI never stays stuck');
});

test('silent error_message + empty result on resumed API-key turn probes AI Studio error, emits api_cap, and bills $0', async (t) => {
  const { probeGeminiApiKeyHealth } = require('../lib/google-spend-cap.ts');
  // Unit-check probeGeminiApiKeyHealth directly with a mocked 429 response.
  const probed = await probeGeminiApiKeyHealth(KEY_A, {
    fetchImpl: async () => ({
      ok: false,
      status: 429,
      json: async () => ({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Your project is temporarily rate-limited to prevent exceeding its monthly spending cap.' } }),
    }),
  });
  assert.equal(probed.ok, false);
  assert.equal(probed.exhausted, true);
  assert.match(probed.reason, /monthly spending cap/i);

  const { EventEmitter } = require('node:events');
  const keys = await pool({ priority: 'api-first' });
  await keys.setCap(9);
  keys.probeKey = async () => probed;
  setCurrent(keys);
  t.after(() => setCurrent(null));
  const keyOne = keys.snapshot().keys[0];
  let fakeChild = null;
  let killed = false;
  const engine = new StreamEngine({
    cwd: process.cwd(),
    keepAgyWarm: false,
    locateImpl: () => ({ agent: 'gemini', path: '/usr/bin/agy', checked: [] }),
    agyLatestIdxReader: () => 50,
    agyUsageReader: () => null,
    // Simulate agy not writing the ERROR_MESSAGE step into transcript.jsonl (generic fallback).
    agyErrorReader: () => null,
    spawnImpl: () => {
      fakeChild = new EventEmitter();
      fakeChild.pid = 99005;
      fakeChild.exitCode = null;
      fakeChild.signalCode = null;
      fakeChild.stdout = new EventEmitter();
      fakeChild.stderr = new EventEmitter();
      fakeChild.stdin = Object.assign(new EventEmitter(), { writable: true, end() {}, write() {} });
      fakeChild.kill = () => { killed = true; };
      return fakeChild;
    },
  });
  const events = [];
  engine.on('event', (e) => events.push(e));

  engine.start({
    agent: 'gemini',
    prompt: 'continue',
    model: 'gemini-4-neon-high',
    resume: '55555555-5555-4555-8555-555555555555',
    billing: { keyId: keyOne.id },
  });
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({
    event: 'step_update',
    step_update: { conversation_id: '55555555-5555-4555-8555-555555555555', step_index: 51, state: 'DONE', step_type: 'error_message' },
  }) + '\n'));
  // 4 seconds later agy emits result with huge cumulative tokens from previous subscription turns and 0 new text.
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({
    event: 'result',
    usage: { input_tokens: 400000, cache_read_tokens: 9000000, output_tokens: 20000 },
  }) + '\n'));

  const deadline = Date.now() + 5000;
  while ((!killed || !events.some((e) => e.type === 'api_cap')) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 15));
  }

  const capEvent = events.find((e) => e.type === 'api_cap');
  assert.ok(capEvent, 'must emit api_cap instead of finishing silently as empty turn');
  assert.equal(capEvent.capSource, 'google');
  assert.match(capEvent.text, /monthly spending cap/i, 'surfaces real Google AI Studio spend cap message');
  assert.equal(keys.spent(keyOne.id), 0, 'failed zero-output turn must NEVER charge cumulative $6.98 or $0.80 to key ledger');
  assert.equal(keys.isCooledDown(keyOne.id), true, 'key is marked cooled down');
  assert.equal(killed, true);
});
