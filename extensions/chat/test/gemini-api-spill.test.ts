'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChatStore } = require('../lib/chat-store.ts');
const { ProjectRegistry } = require('../lib/projects.ts');
const { GeminiApiKeys, setCurrent } = require('../lib/gemini-api-keys.ts');
const { parseAgyModels } = require('../lib/cli-tools.ts');
const { setModelCatalog, setFavoriteModels } = require('../lib/model-catalog.ts');
const { models: baseModels } = require('./model-fixture.ts');

const NEON_MODELS = [...baseModels, ...parseAgyModels('gemini-4-neon-high\tGemini 4 Neon (High)')];
const NEON = NEON_MODELS.find((m) => /neon/i.test(m.id)).id;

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
    if (this.running) {
      this.running = false;
      this.emit('event', { type: 'turn_complete', interrupted: true });
    }
  }
  complete(interrupted = false) {
    this.running = false;
    this.emit('event', { type: 'turn_complete', interrupted });
  }
  dispose() {}
}

let quotaImpl = async () => ({ gemini: { remaining: 100 } });
const originalLoad = Module._load;
const vscodeStub = {
  env: { language: 'en' },
  workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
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
      readQuotas: (...args) => quotaImpl(...args),
      claudeUsageAge: () => 0,
      recordClaudeUsage() {},
      recordUsageLimit() {},
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowManager, setStreamEngineForTests } = require('../extension.ts');
Module._load = originalLoad;
setStreamEngineForTests(FakeEngine);

const KEY_A = 'AIzaSyA' + 'a'.repeat(32);

async function makePool({ allowAutomation = false, autoSwitch = true } = {}) {
  let saved;
  const secrets = new Map();
  const keys = new GeminiApiKeys({
    store: { get: () => saved, set: async (v) => { saved = v; } },
    secrets: { get: async (k) => secrets.get(k), store: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } },
  });
  await keys.add('Primary', KEY_A);
  await keys.setPriority('auto');
  await keys.setAutoSwitch(autoSwitch);
  await keys.setAllowAutomation(allowAutomation);
  return keys;
}

function makeRun(t, { geminiApiKeys }) {
  setModelCatalog(NEON_MODELS);
  setFavoriteModels(NEON_MODELS);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-api-spill-'));
  const workspaceDir = path.join(root, 'workspace');
  const sessionDir = path.join(root, 'session');
  const attachmentsDir = path.join(sessionDir, 'attachments');
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const projects = new ProjectRegistry(sessionDir);
  const project = projects.add('Workspace', workspaceDir);
  const chatStore = new ChatStore(sessionDir);
  const manager = new ChatWindowManager('/panel', {
    workspaceDir,
    sessionDir,
    attachmentsDir,
    projects,
    chatStore,
    geminiApiKeys,
    notifyHistory() {},
    getModels: () => ({ gemini: 'gemini-4-neon-high' }),
    getPermissionMode: () => 'fullAccess',
  });
  const saved = chatStore.save({ ...chatStore.create(), projectId: project.id, title: 'API spill test' });
  const run = manager.runFor(saved.id);
  t.after(() => {
    setCurrent(null);
    clearTimeout(manager.openTimer);
    for (const r of manager.runs.values()) r.streamEngine.dispose();
    chatStore.flush();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { run, attachmentsDir };
}

async function waitFor(check, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('subscription limit spill preserves attachments and does not let queued turns race ahead', async (t) => {
  quotaImpl = async () => ({ gemini: { remaining: 100 } });
  const keys = await makePool({ allowAutomation: false, autoSwitch: true });
  setCurrent(keys);
  const { run } = makeRun(t, { geminiApiKeys: keys });
  fs.mkdirSync(run.deps.attachmentsDir, { recursive: true });
  const shot = path.join(run.deps.attachmentsDir, 'diagram.png');
  fs.writeFileSync(shot, 'fake-png');

  await run.startTurn({ text: 'Inspect this diagram', modelId: NEON, attachments: [shot] });
  assert.equal(run.streamEngine.runs.length, 1);

  // Queue a follow-up while the first turn is running.
  await run.startTurn({ text: 'Follow up after diagram', modelId: NEON, steer: false });
  assert.equal(run.queue.length, 1);

  // First turn hits Antigravity subscription limit immediately (unrun prompt).
  run.streamEngine.emitStep({ type: 'delta', agent: 'gemini', text: 'Usage limit reached. Your quota will reset in 2 hours.' });
  run.streamEngine.complete(false);

  await waitFor(() => run.streamEngine.runs.length === 2);
  assert.equal(run.streamEngine.runs.length, 2);
  const spillRun = run.streamEngine.runs[1];
  assert.match(spillRun.prompt, /Inspect this diagram/, 'the unrun prompt is retried before any queued follow-up');
  assert.deepEqual(spillRun.attachments, [shot], 'attachments are preserved on the API-key spill turn');
  assert.equal(spillRun.billing.keyId, keys.snapshot().keys[0].id);
  assert.equal(run.queue.length, 1, 'queued follow-up stayed queued behind the spill turn');
});

test('API-key upstream RESOURCE_EXHAUSTED cools down that key and fails over to the next API key instead of subscription reset', async (t) => {
  quotaImpl = async () => ({ gemini: { remaining: 0 } });
  const KEY_B = 'AIzaSyB' + 'b'.repeat(32);
  const keys = await makePool({ allowAutomation: true, autoSwitch: true });
  await keys.add('Backup', KEY_B);
  setCurrent(keys);
  const [keyA, keyB] = keys.snapshot().keys;
  const { run } = makeRun(t, { geminiApiKeys: keys });
  const notices = [];
  const origPost = run.post.bind(run);
  run.post = (m) => { if (m?.type === 'notice') notices.push(m.text); return origPost(m); };

  await run.startTurn({ text: 'Run work', modelId: NEON, apiKeyId: keyA.id });
  assert.equal(run.streamEngine.runs.length, 1);

  // Turn ran on Key A, spent $2.14, then hit Google Cloud monthly spending cap (RESOURCE_EXHAUSTED).
  run.streamEngine.emitStep({ type: 'api_key_spend', agent: 'gemini', keyId: keyA.id, label: 'Primary', usd: 2.14, estimated: false });
  run.streamEngine.emitStep({ type: 'delta', agent: 'gemini', text: 'Gemini error: RESOURCE_EXHAUSTED, Details: []' });
  run.streamEngine.complete(false);

  await waitFor(() => run.streamEngine.runs.length === 2);
  assert.equal(run.streamEngine.runs.length, 2, 'immediately failed over to backup API key');
  assert.equal(keys.isCooledDown(keyA.id), true, 'exhausted key is cooled down so it will not be re-picked');
  assert.equal(run.streamEngine.runs[1].billing.keyId, keyB.id, 'backup key takes over');
  assert.match(notices.at(-1), /hit its Google rate\/spend limit — continuing on Gemini API key/);
});

test('queued/scheduled Gemini Neon limit does not spill to paid API key when allowAutomation is off', async (t) => {
  quotaImpl = async () => ({ gemini: { remaining: 100 } });
  const keys = await makePool({ allowAutomation: false, autoSwitch: true });
  setCurrent(keys);
  const { run } = makeRun(t, { geminiApiKeys: keys });

  await run.startTurn({ text: 'Nightly report', modelId: NEON, scheduled: true });
  assert.equal(run.streamEngine.runs.length, 1);

  run.streamEngine.emitStep({ type: 'delta', agent: 'gemini', text: 'Usage limit reached. Your quota will reset in 2 hours.' });
  run.streamEngine.complete(false);

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(run.streamEngine.runs.length, 1, 'scheduled turn must not auto-spill onto paid API keys when allowAutomation is false');
});

test('mid-turn api_cap async readQuotas auto-switch aborts if user starts a new turn first', async (t) => {
  let resolveQuotas;
  quotaImpl = () => new Promise((resolve) => { resolveQuotas = resolve; });
  const keys = await makePool({ allowAutomation: false, autoSwitch: true });
  setCurrent(keys);
  const { run } = makeRun(t, { geminiApiKeys: keys });

  // Simulate an active turn hitting its API cap with no nextKey, kicking off async readQuotas().
  run.chat.modelId = NEON;
  run.streamEngine.emitStep({
    type: 'api_cap',
    agent: 'gemini',
    reason: 'midTurn',
    keyId: keys.snapshot().keys[0].id,
    label: 'Primary',
    hint: 'aaaa',
    capUsd: 8,
    period: 'week',
    autoSwitch: true,
    nextKey: null,
  });
  run.streamEngine.complete(true);
  assert.ok(resolveQuotas, 'readQuotas was called for mid-turn auto-switch');

  // Before readQuotas resolves, the user sends a fresh turn.
  const previousResolve = resolveQuotas;
  quotaImpl = async () => ({ gemini: { remaining: 100 } });
  await run.startTurn({ text: 'Never mind, do something else', modelId: NEON });
  assert.equal(run.streamEngine.runs.length, 1);

  // Now the stale readQuotas resolves: it must NOT interrupt the user's new turn.
  previousResolve({ gemini: { remaining: 80 } });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(run.streamEngine.runs.length, 1, 'stale mid-turn auto-switch never clobbers a newer turn');
});

test('CLI spill-to-API preflight detects AI Studio spend cap before switching and never claims continuing on dead key', async (t) => {
  quotaImpl = async () => ({ gemini: { remaining: 100 } });
  const aiStudioErr = 'Your project is temporarily rate-limited to prevent exceeding its monthly spending cap. Please raise your project spend cap or wait before retrying.';
  const keys = await makePool({ allowAutomation: true, autoSwitch: true });
  keys.probeKey = async () => ({ ok: false, exhausted: true, capSource: 'google', status: 429, reason: aiStudioErr });
  setCurrent(keys);
  const { run } = makeRun(t, { geminiApiKeys: keys });
  const notices = [];
  const origPost = run.post.bind(run);
  run.post = (m) => { if (m?.type === 'notice') notices.push(m.text); return origPost(m); };

  await run.startTurn({ text: 'Fix feedback modal', modelId: NEON });
  assert.equal(run.streamEngine.runs.length, 1);

  run.streamEngine.emitStep({ type: 'delta', agent: 'gemini', text: 'Usage limit reached. Your quota will reset in 2 hours.' });
  run.streamEngine.complete(false);

  await waitFor(() => notices.some((n) => /Cannot spill to Gemini API key/i.test(n)));
  assert.equal(run.streamEngine.runs.length, 1, 'must NOT launch a doomed turn on an AI Studio capped key');
  assert.equal(notices.some((n) => /continuing on Gemini API key/i.test(n)), false, 'must NOT claim continuing on dead API key');
  assert.match(notices.find((n) => /Cannot spill to Gemini API key/i.test(n)), /monthly spending cap/i);
  assert.equal(keys.isCooledDown(keys.snapshot().keys[0].id), true, 'key is marked exhausted with AI Studio reason');
});

test('CLI spill-to-API preflight skips AI Studio capped primary key and hands over directly to healthy backup key', async (t) => {
  quotaImpl = async () => ({ gemini: { remaining: 100 } });
  const KEY_B = 'AIzaSyB' + 'b'.repeat(32);
  const keys = await makePool({ allowAutomation: true, autoSwitch: true });
  await keys.add('Backup', KEY_B);
  keys.probeKey = async (secret) => secret === KEY_B
    ? { ok: true, status: 200 }
    : { ok: false, exhausted: true, capSource: 'google', status: 429, reason: 'Monthly spending cap exceeded.' };
  setCurrent(keys);
  const [keyA, keyB] = keys.snapshot().keys;
  const { run } = makeRun(t, { geminiApiKeys: keys });

  await run.startTurn({ text: 'Inspect layout', modelId: NEON });
  run.streamEngine.emitStep({ type: 'delta', agent: 'gemini', text: 'Usage limit reached. Your quota will reset in 2 hours.' });
  run.streamEngine.complete(false);

  await waitFor(() => run.streamEngine.runs.length === 2);
  assert.equal(keys.isCooledDown(keyA.id), true, 'capped primary key cooled down before handover');
  assert.equal(run.streamEngine.runs[1].billing.keyId, keyB.id, 'healthy backup key takes over immediately');
});
