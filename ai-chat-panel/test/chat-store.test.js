'use strict';

// ChatStore and the session folder: persistence, Manage Chats previews and activity, legacy folder migration.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

test('session dir: Clanker keeps its own storage and copies a legacy session folder once', () => {
  const { resolveSessionDir, DATA_FOLDER } = require('../lib/session-dir.js');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-session-'));
  const legacy = path.join(base, 'legacy');
  fs.mkdirSync(path.join(legacy, 'chats'), { recursive: true });
  fs.writeFileSync(path.join(legacy, 'chats', 'a.json'), '{}');
  fs.writeFileSync(path.join(legacy, 'batch-tasks.json'), '[]'); // someone else's file: not Clanker's to take
  const storageDir = path.join(base, 'storage');

  const dir = resolveSessionDir({ storageDir, legacyDirs: [legacy, undefined], override: '' });
  assert.equal(dir, path.join(base, DATA_FOLDER, 'session'));
  assert.ok(fs.existsSync(path.join(dir, 'chats', 'a.json')), 'chats are carried over');
  assert.ok(!fs.existsSync(path.join(dir, 'batch-tasks.json')), 'only Clanker\'s own files are copied');

  fs.writeFileSync(path.join(legacy, 'chats', 'b.json'), '{}');
  resolveSessionDir({ storageDir, legacyDirs: [legacy], override: '' });
  assert.ok(!fs.existsSync(path.join(dir, 'chats', 'b.json')), 'the legacy folder is never read a second time');
  assert.equal(resolveSessionDir({ storageDir, override: '/somewhere/else' }), '/somewhere/else');

  const profile = path.join(base, 'another-profile');
  const localStorage = path.join(profile, 'local.ai-chat-panel');
  const source = path.join(localStorage, 'session');
  const published = path.join(profile, 'publisher.ai-chat-panel');
  const attachment = path.join(source, 'projects', 'p', 'attachments', 'test.png');
  fs.mkdirSync(path.dirname(attachment), { recursive: true });
  fs.mkdirSync(path.join(source, 'chats'));
  fs.writeFileSync(attachment, 'image data');
  fs.writeFileSync(path.join(source, 'chats', 'snapshot.json'), JSON.stringify({ messages: [{ text: attachment, attachments: [attachment] }] }));
  fs.writeFileSync(path.join(source, 'projects.json'), JSON.stringify([{ id: 'p', icon: attachment }]));
  const migrated = resolveSessionDir({ storageDir: published, legacyDirs: [legacy], override: '' });
  fs.renameSync(localStorage, path.join(base, 'simulated-uninstall'));
  assert.equal(resolveSessionDir({ storageDir: published, override: '' }), migrated);
  const icon = path.join(migrated, path.relative(source, attachment));
  assert.equal(fs.readFileSync(icon, 'utf8'), 'image data');
  assert.equal(JSON.parse(fs.readFileSync(path.join(migrated, 'projects.json'), 'utf8'))[0].icon, icon);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(migrated, 'chats', 'snapshot.json'), 'utf8')).messages[0], { text: attachment, attachments: [icon] });
});

test('P13-F: ChatStore persists, lists, reloads, and deletes a session', () => {
  const { ChatStore } = require('../lib/chat-store.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-chat-'));
  const store = new ChatStore(root);
  const chat = store.create();
  chat.messages.push({ role: 'user', text: 'Persist this chat' });
  const saved = store.save(chat);
  assert.equal(store.list().length, 1);
  assert.equal(store.load(saved.id).messages[0].text, 'Persist this chat');
  assert.equal(store.delete(saved.id), true);
  assert.equal(store.list().length, 0);
});

test('a chat save retries a temporarily blocked atomic replacement', (t) => {
  const { ChatStore } = require('../lib/chat-store');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-chat-rename-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ChatStore(root);
  const chat = store.save(store.create());
  const file = store.fileFor(chat.id);
  const rename = fs.renameSync;
  let attempts = 0;
  t.mock.method(fs, 'renameSync', (source, target) => {
    if (target === file && ++attempts === 1) throw Object.assign(new Error('File is temporarily in use'), { code: 'EPERM' });
    return rename(source, target);
  });
  chat.messages.push({ role: 'user', text: 'Keep this update' });
  store.save(chat);
  assert.equal(attempts, 2);
  assert.equal(store.load(chat.id).messages[0].text, 'Keep this update');
  assert.deepEqual(JSON.parse(fs.readFileSync(file + '.bak', 'utf8')).messages, []);
});

test('Manage Chats: ChatStore provides separate title and lastMessage preview, tracking user/assistant', () => {
  const { ChatStore, deriveFallbackTitle, findLastMessage } = require('../lib/chat-store.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-chat-preview-'));
  const store = new ChatStore(root);

  // 1. Fallback title derivation
  assert.equal(deriveFallbackTitle([{ role: 'user', text: 'How do I rework managed chat bubbles cleanly?' }]), 'How do I rework managed');
  assert.equal(deriveFallbackTitle([{ role: 'user', text: '/review check the diff' }]), 'check the diff');
  assert.equal(deriveFallbackTitle([]), 'New chat');

  // 2. Chat with user message and assistant reply
  const chat = store.create();
  chat.messages.push({ role: 'user', text: 'First user prompt that starts the session' });
  chat.messages.push({ role: 'tool', event: { toolId: 't1' } });
  chat.messages.push({ role: 'assistant', text: 'First assistant reply from Codex', agent: 'codex' });
  const saved = store.save(chat);

  let list = store.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'First user prompt that starts');
  assert.equal(list[0].customTitle, false);
  assert.ok(list[0].lastMessage);
  assert.equal(list[0].lastMessage.role, 'assistant');
  assert.equal(list[0].lastMessage.agent, 'codex');
  assert.equal(list[0].lastMessage.text, 'First assistant reply from Codex');

  // 3. User responds next -> lastMessage becomes user
  chat.messages.push({ role: 'user', text: 'Second user message: sounds good' });
  store.save(chat);
  list = store.list();
  assert.equal(list[0].lastMessage.role, 'user');
  assert.equal(list[0].lastMessage.text, 'Second user message: sounds good');

  // 4. Renaming sets custom title and customTitle flag
  store.rename(saved.id, 'Managed Bubble Redesign');
  list = store.list();
  assert.equal(list[0].title, 'Managed Bubble Redesign');
  assert.equal(list[0].customTitle, true);
  // lastMessage remains untouched
  assert.equal(list[0].lastMessage.text, 'Second user message: sounds good');

  // 5. Clearing title reverts customTitle
  store.rename(saved.id, '');
  list = store.list();
  assert.equal(list[0].title, 'First user prompt that starts');
  assert.equal(list[0].customTitle, false);

  fs.rmSync(root, { recursive: true, force: true });
});

test('Manage Chats: a chat is active while it runs or within five minutes of its last run', () => {
  const { markActive, ACTIVE_WINDOW_MS } = require('../lib/chat-store.js');
  const now = Date.parse('2026-09-23T12:00:00Z');
  const ago = (ms) => new Date(now - ms).toISOString();
  const [running, recent, stale, never] = markActive(
    [{ id: 'a', lastRunAt: ago(ACTIVE_WINDOW_MS * 3) }, { id: 'b', lastRunAt: ago(ACTIVE_WINDOW_MS - 1000) }, { id: 'c', lastRunAt: ago(ACTIVE_WINDOW_MS + 1000) }, { id: 'd' }],
    new Map([['a', 'waiting']]),
    now,
  );
  assert.deepEqual([running.active, running.state], [true, 'waiting']);
  assert.deepEqual([recent.active, recent.state], [true, null]);
  assert.equal(stale.active, false);
  assert.equal(never.active, false);
});

test('Manage Chats: ChatStore.searchMessages filters by user prompts and AI replies only (excluding tool output)', async () => {
  const { ChatStore } = require('../lib/chat-store.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-search-'));
  const store = new ChatStore(root);

  const c1 = store.create();
  c1.title = 'Cloudflare Pages and Email Migration';
  c1.messages.push(
    { role: 'user', text: 'Help me set up Cloudflare email routing.' },
    { role: 'assistant', agent: 'gemini', text: 'Configured Cloudflare Pages DNS and Cloudflare MX records.' },
    { role: 'assistant', agent: 'gemini', text: 'Done — created the symlink:' },
  );
  store.save(c1);

  const c2 = store.create();
  c2.title = 'Unrelated Build Fix';
  c2.messages.push(
    { role: 'user', text: 'Run the build script.' },
    { role: 'tool', event: { name: 'Bash', output: 'cloudflare wrangler output should not match' } },
    { role: 'assistant', agent: 'claude', text: 'The build succeeded cleanly.' },
  );
  store.save(c2);

  const c3 = store.create();
  c3.title = 'Domain Notes';
  c3.messages.push(
    { role: 'user', text: 'Remind me about the Cloudflare zone ID later.' },
    { role: 'assistant', agent: 'codex', text: 'Noted.' },
  );
  store.save(c3);

  const matches = await store.searchMessages('CloudFlare');
  assert.equal(matches.has(c1.id), true);
  assert.equal(matches.get(c1.id).role, 'assistant');
  assert.equal(matches.get(c1.id).agent, 'gemini');
  assert.equal(matches.get(c1.id).matchCount, 3);
  assert.match(matches.get(c1.id).snippet, /Cloudflare Pages DNS and Cloudflare MX/);

  assert.equal(matches.has(c2.id), false, 'tool-only mention must not match');

  assert.equal(matches.has(c3.id), true);
  assert.equal(matches.get(c3.id).role, 'user');
  assert.match(matches.get(c3.id).snippet, /Cloudflare zone ID/);

  // Second search hits the warm message cache with identical results.
  const cachedMatches = await store.searchMessages('cloudflare');
  assert.deepEqual([...cachedMatches.keys()].sort(), [c1.id, c3.id].sort());

  fs.rmSync(root, { recursive: true, force: true });
});

test('ChatStore.scheduleState caches hold/queue metadata by file stamp without re-reading unchanged chats', () => {
  const { ChatStore } = require('../lib/chat-store.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-schedule-state-'));
  const store = new ChatStore(root);
  const chat = store.create();
  chat.turnQueue = { paused: true, order: ['turn:a'], turns: [{ id: 'a', text: 'later' }] };
  store.save(chat);

  // Fresh store instance simulates a cold restart where the chat is not yet open in memory.
  const cold = new ChatStore(root);
  let loads = 0;
  const origLoad = cold.load.bind(cold);
  cold.load = (id) => { loads += 1; return origLoad(id); };

  const first = cold.scheduleState(chat.id);
  assert.equal(loads, 1);
  assert.equal(first.held, true);
  assert.equal(first.turnQueue.paused, true);
  assert.deepEqual(first.turnQueue.turns, [{ id: 'a' }]);

  const second = cold.scheduleState(chat.id);
  assert.equal(loads, 1, 'unchanged file stamp must hit cache without re-reading');
  assert.equal(second.held, true);

  // An update on disk invalidates the cached stamp.
  chat.turnQueue = { paused: false, order: [], turns: [] };
  store.save(chat);
  const afterSave = cold.scheduleState(chat.id);
  assert.equal(loads, 2, 'modified file stamp refreshes schedule state');
  assert.equal(afterSave.held, false);
  assert.equal(afterSave.turnQueue.paused, false);

  fs.rmSync(root, { recursive: true, force: true });
});

test('ChatStore.trimMemory keeps scheduleStates and preserves settled heads on soft trim; save(settled) trusts loaded stamps', (t) => {
  const { ChatStore } = require('../lib/chat-store.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-trim-settled-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new ChatStore(root);
  const chat = store.create();
  chat.messages = [
    { role: 'user', text: 'first' },
    { role: 'assistant', text: 'reply' },
  ];
  chat.turnQueue = { paused: true, turns: [{ id: 'q1', text: 'queued' }] };
  store.save(chat);

  const reopened = new ChatStore(root);
  const loaded = reopened.load(chat.id);
  assert.ok(loaded);
  assert.equal(reopened.scheduleStates.has(chat.id), true, 'load() seeds scheduleStates');

  // First settled save builds the head cache and skips re-reading the trusted snapshot.
  const file = reopened.fileFor(chat.id);
  const origRead = fs.readFileSync;
  let primaryReads = 0;
  t.mock.method(fs, 'readFileSync', (...args) => {
    if (args[0] === file) primaryReads += 1;
    return origRead(...args);
  });
  reopened.save(loaded, { settled: loaded.messages.length });
  assert.equal(primaryReads, 0, 'trusted stamp from load() skips re-reading primary snapshot on save()');
  assert.equal(reopened.heads.has(chat.id), true, 'save({ settled }) populates settled head cache');

  // Soft trim preserves both scheduleStates and settled heads.
  reopened.trimMemory({ critical: false });
  assert.equal(reopened.scheduleStates.has(chat.id), true);
  assert.equal(reopened.heads.has(chat.id), true);

  // Critical trim drops settled heads to reclaim RAM, but still preserves tiny scheduleStates.
  reopened.trimMemory({ critical: true });
  assert.equal(reopened.scheduleStates.has(chat.id), true);
  assert.equal(reopened.heads.has(chat.id), false);

  // scheduleState includes projectId and worktree metadata so watchdog ticks never load full chats.
  const meta = reopened.scheduleState(chat.id);
  assert.equal(meta.projectId, null);
  assert.equal(meta.worktree, null);
  assert.equal(meta.held, true);
});
