'use strict';

// A non-interrupting send to a different model forks a linked branch chat instead of steering the
// running turn (ChatRun.branchTurn). No CLI is started: the child run is a fake that records its turn.
const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');

function loadChatRun() {
  const actualLoad = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'vscode'
      ? { env: { language: 'en' }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } }
      : actualLoad.call(this, request, ...rest);
  };
  try { return require('../extension.ts').ChatRun; }
  finally { Module._load = actualLoad; }
}

const ChatRun = loadChatRun();
const { MODEL_CATALOG } = require('../lib/model-catalog.ts');
MODEL_CATALOG.push(
  { id: 'fixture-gemini-high', agent: 'gemini', model: 'gemini-fixture-high', effort: 'high', label: 'Gemini Fixture High', shortLabel: 'Gemini Fixture' },
  { id: 'fixture-gemini-low', agent: 'gemini', model: 'gemini-fixture-low', effort: 'low', label: 'Gemini Fixture Low', shortLabel: 'Gemini Fixture' },
  { id: 'fixture-codex-high', agent: 'codex', model: 'gpt-fixture', effort: 'high', label: 'GPT Fixture High', shortLabel: 'GPT Fixture' },
);

function fixture() {
  const saved = new Map();
  const posts = [];
  const childTurns = [];
  const steered = [];
  const runs = new Map();
  let nextId = 0;
  const chatStore = {
    create: () => ({ id: `child-${++nextId}`, messages: [] }),
    save: (chat) => { saved.set(chat.id, structuredClone(chat)); return chat; },
    load: (id) => structuredClone(saved.get(id)),
  };
  const assistant = { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini Fixture High', text: 'Profiling first.', inProgress: true };
  const parent = Object.assign(Object.create(ChatRun.prototype), {
    chat: { id: 'parent', projectId: 'p1', messages: [
      { role: 'user', text: 'Make the map faster.' },
      assistant,
      { role: 'tool', done: false, event: { type: 'tool_start', name: 'Bash' } },
    ] },
    turn: { agentId: 'gemini' }, turnAgent: 'gemini', turnModelId: 'fixture-gemini-high', turnModel: 'gemini-fixture-high',
    activeAssistantMessage: assistant, runningTools: new Map(), pendingSideExchanges: new Map(),
    streamEngine: { steerTurn: async (text, opts) => { steered.push({ text, opts }); return { ok: true }; } },
    post: (msg) => posts.push(msg),
    saveSoon: () => {},
  });
  const manager = {
    runs,
    hosts: [],
    runFor(id) {
      const chat = chatStore.load(id);
      const child = Object.assign(Object.create(ChatRun.prototype), {
        chat, deps: { chatStore, chatWindowManager: manager },
        startTurn: async (msg) => { childTurns.push(msg); },
      });
      runs.set(id, child);
      return child;
    },
  };
  parent.deps = { chatStore, chatWindowManager: manager, attachmentsDir: require('node:os').tmpdir() };
  runs.set('parent', parent);
  return { parent, saved, posts, childTurns, steered, runs };
}

test('a mid-turn send to another provider forks a read-only branch chat and leaves the running turn alone', async () => {
  const f = fixture();
  const ok = await ChatRun.prototype.steerWithoutInterrupt.call(f.parent, {
    type: 'steerWithoutInterrupt', chatId: 'parent', exchangeId: 'x1', text: 'How is it going?', modelId: 'fixture-codex-high', attachments: [],
  });
  assert.equal(ok, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.steered, [], 'nothing is injected into the running Gemini turn');

  const [entry] = f.parent.chat.branches;
  assert.equal(entry.status, 'running');
  assert.equal(entry.agent, 'codex');
  assert.equal(entry.modelLabel, 'GPT Fixture High');
  assert.equal(entry.parentLabel, 'Gemini Fixture High');
  assert.equal(entry.userIndex, 0);
  assert.deepEqual(f.posts.filter((m) => m.type === 'chatBranch').map((m) => m.branch.chatId), [entry.chatId]);

  const child = f.saved.get(entry.chatId);
  assert.equal(child.forkedFrom, 'parent', 'joins the parent\'s history family');
  assert.equal(child.projectId, 'p1');
  assert.equal(child.branchOf.chatId, 'parent');
  assert.equal(child.messages.length, 3);
  assert.equal(child.messages[2].done, true, 'a step still running in the parent is closed in the snapshot');
  assert.equal('inProgress' in child.messages[1], false);
  assert.equal(f.parent.chat.messages[2].done, false, 'the parent\'s own messages are untouched');

  assert.equal(f.childTurns.length, 1);
  const turn = f.childTurns[0];
  assert.equal(turn.text, 'How is it going?');
  assert.equal(turn.modelId, 'fixture-codex-high');
  assert.equal(turn.planMode, true, 'plan permission keeps the branch read-only');
  assert.deepEqual(turn.branch, { parentLabel: 'Gemini Fixture High' });
  for (const key of ['type', 'chatId', 'exchangeId']) assert.equal(key in turn, false, `${key} is transport, not part of the turn`);
});

test('an effort-only change or Auto still steers the running turn', async () => {
  for (const modelId of ['fixture-gemini-low', 'auto']) {
    const f = fixture();
    assert.equal(await ChatRun.prototype.steerWithoutInterrupt.call(f.parent, { exchangeId: 'x2', text: 'Also check the tests.', modelId, mode: 'steer' }), true);
    assert.equal(f.steered.length, 1, modelId);
    assert.equal(f.parent.chat.branches, undefined, modelId);
    assert.deepEqual(f.childTurns, [], modelId);
  }
});

test('the branch reports its first reply back to the parent card once', async () => {
  const f = fixture();
  await ChatRun.prototype.steerWithoutInterrupt.call(f.parent, { exchangeId: 'x3', text: 'Review the diff so far.', modelId: 'fixture-codex-high' });
  const entry = f.parent.chat.branches[0];
  const child = f.runs.get(entry.chatId);
  child.chat.messages.push({ role: 'user', text: 'Review the diff so far.', branch: true },
    { role: 'assistant', agent: 'codex', modelLabel: 'GPT Fixture High', text: '**Six files changed.** Tests have not run yet.' });
  child.reportBranchToParent('done');
  assert.equal(entry.status, 'done');
  assert.equal(entry.excerpt, 'Six files changed. Tests have not run yet.');
  const updates = f.posts.filter((m) => m.type === 'chatBranch');
  assert.equal(updates.at(-1).branch.status, 'done');

  child.chat.messages.push({ role: 'assistant', text: 'A later turn in the branch.' });
  child.reportBranchToParent('stopped');
  assert.equal(entry.status, 'done', 'later turns in the branch chat do not rewrite the card');
  assert.equal(f.posts.filter((m) => m.type === 'chatBranch').length, updates.length);
});
