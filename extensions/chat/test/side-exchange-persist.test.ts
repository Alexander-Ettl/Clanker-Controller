'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { recordSideExchange, updateSideExchange, removeSideExchange } = require('../lib/turn-record.ts');
const { ChatStore, recoverInterruptedChat } = require('../lib/chat-store.ts');

test('recordSideExchange and updateSideExchange persist mid-turn steer and side_question entries at reply offset', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-side-exchange-'));
  try {
    const store = new ChatStore(dir);
    const chat = store.create();
    const reply = { role: 'assistant', text: 'Checking tests…', agent: 'claude', modelLabel: 'Claude Opus', inProgress: true };
    chat.messages.push({ role: 'user', text: 'Run tests', at: '2026-12-28T18:00:00.000Z' }, reply);

    const steer = recordSideExchange(chat, reply, {
      id: 'sx-steer',
      prompt: 'Also run clippy please',
      mode: 'steer',
      agent: 'claude',
      modelLabel: 'Claude Opus',
      at: '2026-12-28T18:00:05.000Z',
    });
    assert.equal(steer.offset, 'Checking tests…'.length);
    assert.equal(steer.status, 'running');
    updateSideExchange(chat, 'sx-steer', { status: 'injected', note: 'Delivered to Claude without interrupting' });

    reply.text += ' Running build…';
    recordSideExchange(chat, reply, {
      id: 'sx-q',
      prompt: 'How long does this take?',
      mode: 'side_question',
      agent: 'claude',
      modelLabel: 'Claude Opus',
      at: '2026-12-28T18:00:10.000Z',
    });
    updateSideExchange(chat, 'sx-q', { status: 'streaming', delta: 'About ' });
    updateSideExchange(chat, 'sx-q', { status: 'streaming', delta: '2 minutes.' });
    updateSideExchange(chat, 'sx-q', { status: 'done', answer: 'About 2 minutes.' });

    reply.inProgress = false;
    reply.at = '2026-12-28T18:01:00.000Z';
    store.save(chat);

    const reloaded = store.load(chat.id);
    const saved = reloaded.messages.filter((m: any) => m.role === 'side_exchange');
    assert.equal(saved.length, 2);
    assert.equal(saved[0].id, 'sx-steer');
    assert.equal(saved[0].status, 'injected');
    assert.equal(saved[0].prompt, 'Also run clippy please');
    assert.equal(saved[0].offset, 'Checking tests…'.length);
    assert.equal(saved[1].id, 'sx-q');
    assert.equal(saved[1].status, 'done');
    assert.equal(saved[1].answer, 'About 2 minutes.');
    assert.equal(saved[1].offset, 'Checking tests… Running build…'.length);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('recoverInterruptedChat settles unfinished side_exchange entries after host shutdown', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-side-recover-'));
  try {
    const store = new ChatStore(dir);
    const chat = store.create();
    const reply = { role: 'assistant', text: 'Working…', agent: 'claude', inProgress: true, hostPid: 99999999 };
    chat.messages.push(
      { role: 'user', text: 'Build', at: '2026-12-28T18:00:00.000Z' },
      reply,
      { role: 'side_exchange', id: 'sx-partial', prompt: 'Status?', mode: 'side_question', status: 'streaming', answer: 'Halfway done', offset: 8, at: '2026-12-28T18:00:02.000Z' },
      { role: 'side_exchange', id: 'sx-empty', prompt: 'Hello?', mode: 'side_question', status: 'running', offset: 8, at: '2026-12-28T18:00:03.000Z' },
    );
    store.save(chat);

    const freshStore = new ChatStore(dir);
    const recovered = freshStore.load(chat.id);
    assert.equal(recoverInterruptedChat(recovered), true);
    const entries = recovered.messages.filter((m: any) => m.role === 'side_exchange');
    assert.equal(entries[0].status, 'done');
    assert.equal(entries[0].answer, 'Halfway done');
    assert.equal(entries[1].status, 'error');
    assert.match(entries[1].error, /Interrupted/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('removeSideExchange deletes an escalated side_exchange without disturbing other messages', () => {
  const chat = {
    messages: [
      { role: 'user', text: 'Build a slide deck', at: '2026-12-28T18:00:00.000Z' },
      { role: 'assistant', text: 'Drafting slides…', inProgress: true },
      { role: 'side_exchange', id: 'sx-keep', prompt: 'How is it going?', mode: 'side_question', status: 'done', answer: 'Halfway done.', offset: 16, at: '2026-12-28T18:00:05.000Z' },
      { role: 'side_exchange', id: 'sx-escalate', prompt: 'Make the background dark navy instead', mode: 'side_question', status: 'running', offset: 16, at: '2026-12-28T18:00:08.000Z' },
    ],
  };
  assert.equal(removeSideExchange(chat, 'sx-escalate'), true);
  assert.equal(removeSideExchange(chat, 'sx-missing'), false);
  const remaining = chat.messages.filter((m: any) => m.role === 'side_exchange');
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, 'sx-keep');
});

test('escalateSideExchangeToInterrupt redirects silently inline and preserves manual stop semantics', async () => {
  const Module = require('node:module');
  const actualLoad = Module._load;
  Module._load = function (request: string, ...rest: unknown[]) {
    return request === 'vscode'
      ? { env: { language: 'en' }, workspace: { getConfiguration: () => ({ get: (_k: string, fallback: unknown) => fallback }) } }
      : actualLoad.call(this, request, ...rest);
  };
  let ChatRun: any;
  try { ChatRun = require('../extension.ts').ChatRun; }
  finally { Module._load = actualLoad; }

  const posts: any[] = [];
  const startedTurns: any[] = [];
  const assistant = { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini Neon High', text: 'Scanning domains…', inProgress: true };
  const run = Object.assign(Object.create(ChatRun.prototype), {
    chat: {
      id: 'c-redirect',
      messages: [
        { role: 'user', text: 'Find domain names' },
        assistant,
        { role: 'side_exchange', id: 'sx-1', prompt: 'Focus on the name first', mode: 'side_question', status: 'running', offset: 17 },
      ],
    },
    turn: { agentId: 'gemini', startedAt: Date.now() - 2000 },
    turnAgent: 'gemini',
    activeAssistantMessage: assistant,
    _pendingInterruptReason: null,
    _pendingInterruptReply: null,
    queue: [],
    startVersion: 0,
    streamEngine: { interrupt: () => true },
    post: (msg: any) => posts.push(msg),
    saveSoon: () => {},
    clearConnectionRetry: () => {},
    pauseQueue: () => {},
    startTurn: async (msg: any) => { startedTurns.push(msg); return true; },
  });

  await ChatRun.prototype.escalateSideExchangeToInterrupt.call(run, 'sx-1', { text: 'Focus on the name first' }, 'Focus on the name first');
  assert.equal(run.chat.messages.some((m: any) => m.role === 'side_exchange'), false, 'temporary side_exchange removed');
  assert.deepEqual(posts, [{ type: 'sideExchangeEscalating', id: 'sx-1' }], 'posts escalating instead of ripping out the bubble');
  assert.equal(startedTurns.length, 1);
  assert.equal(startedTurns[0].aiRedirect, true);
  assert.equal(startedTurns[0].sideExchangeId, 'sx-1');
  assert.equal(startedTurns[0].steer, true);

  // Manual stop clears any pending silent redirect reason so explicit user stops still show "Interrupted by user".
  run._pendingInterruptReason = 'ai_redirect';
  run._pendingInterruptReply = assistant;
  ChatRun.prototype.stop.call(run);
  assert.equal(run._pendingInterruptReason, null);
  assert.equal(run._pendingInterruptReply, null);

  // Failed startTurn cleans up the bubble and settles busy cleanly without an "Interrupted by user" notice.
  posts.length = 0;
  run.turn = null;
  run.startTurn = async () => false;
  await ChatRun.prototype.escalateSideExchangeToInterrupt.call(run, 'sx-2', { text: 'Retry' }, 'Retry');
  assert.equal(posts.some((m) => m.type === 'sideExchangeRemove' && m.id === 'sx-2'), true);
  assert.equal(posts.some((m) => m.type === 'turn_complete' && m.interruptionReason === 'ai_redirect' && m.silentInterrupt === false), true);
});
