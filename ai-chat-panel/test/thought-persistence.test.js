'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { recordThought, finishThought, THOUGHT_MAX_CHARS } = require('../lib/turn-record.js');
const { ChatStore, recoverInterruptedChat } = require('../lib/chat-store.js');
const { historyPage } = require('../lib/chat-history.js');
const { turnsOf, renderTranscript } = require('../lib/chat-transcript.js');
const { providerBriefing } = require('../lib/chat-handoff.js');
const { ChatFind } = require('../lib/chat-find.js');
const { textAfterLastTool } = require('../lib/notify.js');

test('recordThought + finishThought coalesce deltas, separate discrete blocks, drop blank, cap length', () => {
  const chat = { messages: [{ role: 'user', text: 'Fix it' }, { role: 'assistant', text: 'Checking.', agent: 'claude' }] };
  const reply = chat.messages[1];
  let active = null;
  active = recordThought(chat, active, { text: '   ', agent: 'claude' }, { reply, now: 1000 });
  assert.equal(active, null);
  assert.equal(chat.messages.length, 2);

  active = recordThought(chat, active, { text: 'First step', agent: 'claude' }, { reply, now: 1000 });
  active = recordThought(chat, active, { text: ' continues', agent: 'claude' }, { reply, now: 1200 });
  active = recordThought(chat, active, { text: 'Discrete block', agent: 'claude', discrete: true }, { reply, now: 1500 });
  assert.equal(chat.messages.length, 3);
  assert.equal(active.offset, 9);
  assert.equal(active.done, false);

  active = finishThought(chat, active, { now: 3500 });
  assert.equal(active, null);
  const saved = chat.messages[2];
  assert.equal(saved.role, 'thought');
  assert.equal(saved.text, 'First step continues\n\nDiscrete block');
  assert.equal(saved.durationMs, 2500);
  assert.equal(saved.done, true);

  // Compaction turns are skipped.
  const compactReply = { role: 'assistant', text: '', compact: true };
  assert.equal(recordThought(chat, null, { text: 'Skip me' }, { reply: compactReply, now: 4000 }), null);

  // Long thoughts are capped cleanly keeping head and tail.
  const huge = 'A'.repeat(13000) + 'MIDDLE' + 'Z'.repeat(5000);
  let big = recordThought(chat, null, { text: huge, agent: 'gemini' }, { reply, now: 5000 });
  finishThought(chat, big, { now: 6000 });
  assert.ok(big.text.length <= THOUGHT_MAX_CHARS + 16);
  assert.equal(big.truncated, huge.length);
  assert.ok(big.text.startsWith('AAAA'));
  assert.ok(big.text.endsWith('ZZZZ'));
});

test('thoughts survive ChatStore round-trip, recoverInterruptedChat, and stay excluded from handoff/summary/Replies', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-thought-'));
  try {
    const store = new ChatStore(dir);
    const chat = store.create('proj-1');
    chat.messages = [
      { role: 'user', text: 'Investigate bug', at: '2026-12-06T10:00:00Z' },
      { role: 'assistant', text: 'BeforeAfter', agent: 'claude', inProgress: true },
      { role: 'thought', text: 'SentinelThoughtXYZ checking config', agent: 'claude', offset: 6, startedAt: 1000, done: false },
      { role: 'tool', event: { name: 'Read', file: 'a.js', output: 'ok' }, offset: 6, done: true },
    ];
    store.save(chat);
    const loaded = store.load(chat.id);
    assert.equal(loaded.messages[2].role, 'thought');

    // Interrupt recovery marks unfinished thought done + interrupted.
    assert.equal(recoverInterruptedChat(loaded), true);
    assert.equal(loaded.messages[2].done, true);
    assert.equal(loaded.messages[2].interrupted, true);

    // Summary excludes thoughts from messageCount and lastMessage.
    const summary = store.list().find(c => c.id === chat.id);
    assert.equal(summary.messageCount, 2);
    assert.equal(summary.lastMessage?.text, 'BeforeAfter');

    // History paging keeps user indices exact.
    const page = historyPage(loaded.messages);
    assert.equal(page.historyUserStart, 0);
    assert.equal(page.historyUserEnd, 1);

    // Transcript and cross-vendor handoff exclude thoughts completely.
    const turns = turnsOf(loaded.messages);
    assert.equal(turns.length, 1);
    const transcript = renderTranscript(loaded).text;
    assert.ok(!transcript.includes('SentinelThoughtXYZ'));
    const briefing = providerBriefing(loaded.messages, 'codex', 0, 'Demo', () => null);
    assert.ok(!briefing.includes('SentinelThoughtXYZ'));

    // ChatFind: includes thoughts when repliesOnly=false, excludes when repliesOnly=true.
    const finder = new ChatFind();
    assert.deepEqual(finder.find(loaded.messages, 'SentinelThoughtXYZ', { repliesOnly: false }), [[0, 1]]);
    assert.deepEqual(finder.find(loaded.messages, 'SentinelThoughtXYZ', { repliesOnly: true }), []);

    // textAfterLastTool respects thought offset and stops at next user.
    const nextTurn = [...loaded.messages, { role: 'user', text: 'Next' }, { role: 'thought', text: 'Later', offset: 99 }];
    assert.equal(textAfterLastTool(nextTurn[1], nextTurn), 'After');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
