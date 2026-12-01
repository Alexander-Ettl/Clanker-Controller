'use strict';

// lib/chat-transcript.js: the readable Markdown transcript and its line index.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
require('./model-fixture').seedModels();

test('chat transcript: complete, readable, and its line index matches the file', () => {
  const { renderTranscript } = require('../lib/chat-transcript.js');
  const long = `Intro\n${'filler\n'.repeat(30)}Middle part\n${'filler\n'.repeat(30)}Last part`;
  const user = { role: 'user', text: 'Q1 with ``` backticks', agent: 'claude', at: '2026-10-23T10:00:00Z', attachments: ['shot.png'] };
  const reply = { role: 'assistant', text: long, agent: 'claude', modelLabel: 'Opus' };
  const tool = { role: 'tool', done: true, error: true, offset: long.indexOf('Middle part'), event: { name: 'Bash', command: 'npm test -- --grep "a b"\n&& echo done', output: 'fail ``` here\nsecond line', exitCode: 3, diff: '-a\n+b' } };
  const capped = { role: 'tool', done: true, error: false, offset: long.length, event: { name: 'Bash', command: 'big', output: 'z'.repeat(16000) } };
  const second = { role: 'user', text: 'Q2' };
  const reply2 = { role: 'assistant', text: 'A2a' };
  const reply3 = { role: 'assistant', text: 'A2b', interrupted: true };
  const model = renderTranscript({ id: 'c-9', title: 'My chat', createdAt: '2026-10-23', messages: [user, reply, tool, capped, second, reply2, reply3] });
  for (const part of ['# Clanker chat transcript: My chat', '## Turn 1 · Q1 with', '## Turn 2 · Q2', 'Attachments: shot.png', 'A2a', 'A2b', 'stopped by the user', 'npm test -- --grep "a b"\n&& echo done', 'second line', '```diff\n-a\n+b', '#### Tool 1 · Bash · exit 3: fail ``` here', 'truncated when recorded at 16000 characters']) {
    assert.ok(model.text.includes(part), `transcript contains ${JSON.stringify(part)}`);
  }
  assert.ok(model.text.includes('````\nfail ``` here'), 'a longer fence protects output that contains backticks');
  const lines = model.text.split('\n');
  const at = (message, offset) => lines[model.locate(message, offset).line - 1];
  assert.equal(at(user, 0), 'Q1 with ``` backticks');
  assert.equal(at(reply, 0), 'Intro');
  assert.equal(at(reply, long.indexOf('Middle part')), 'Middle part', 'text after a tool call is located past the tool block');
  assert.equal(at(reply, long.indexOf('Last part')), 'Last part');
  assert.equal(at(reply, long.indexOf('filler', 10) ), 'filler');
  assert.deepEqual({ turn: model.locate(reply2).turn, message: model.locate(reply2).message }, { turn: 2, message: 1 });
  assert.equal(model.locate(reply3).message, 2);
  assert.equal(lines[model.turnOf(second).line - 1], '## Turn 2 · Q2');
  assert.ok(lines[model.turnOf(user).toolLine - 1].startsWith('#### Tool 1 · Bash'));
  assert.equal(model.locate({ role: 'assistant', text: 'not in the chat' }), null);
});

test('chat transcript: ChatStore writes it beside the chats, rewrites only on change, and the storage sweep leaves it alone', () => {
  const { ChatStore } = require('../lib/chat-store.js');
  const { sweepStorage } = require('../lib/storage-gc.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-transcript-'));
  try {
    const store = new ChatStore(dir);
    const chat = store.create();
    chat.messages = [{ role: 'user', text: 'Hello transcript' }, { role: 'assistant', text: 'Hi', agent: 'claude' }];
    store.save(chat);
    const first = store.transcript(chat);
    assert.equal(first.file, path.join(dir, 'chats', 'transcripts', `${chat.id}.md`));
    assert.match(fs.readFileSync(first.file, 'utf8'), /## Turn 1 · Hello transcript/);
    fs.utimesSync(first.file, new Date(1e12), new Date(1e12));
    store.transcript(chat);
    assert.equal(Math.round(fs.statSync(first.file).mtimeMs), 1e12, 'unchanged chat: file not rewritten');
    chat.messages.push({ role: 'user', text: 'Second' });
    store.transcript(chat);
    assert.match(fs.readFileSync(first.file, 'utf8'), /## Turn 2 · Second/);
    assert.ok(fs.statSync(first.file).mtimeMs > 1e12 + 1000, 'changed chat: file rewritten');
    assert.deepEqual(store.list().map(entry => entry.id), [chat.id], 'the transcript folder is not mistaken for a chat');
    const old = new Date(Date.now() - 365 * 24 * 3600 * 1000);
    fs.utimesSync(first.file, old, old);
    assert.deepEqual(sweepStorage(dir, { graceMs: 0 }), { attachments: 0, staging: 0, bytes: 0 });
    assert.ok(fs.existsSync(first.file), 'the sweep never touches a transcript a briefing may point at');
    assert.equal(store.delete(chat.id), true);
    assert.ok(!fs.existsSync(first.file), 'deleting a chat removes its transcript');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
