'use strict';

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { ChatFind, plainText, normalize, countIn, historyRange, historyWindow, findHistoryMatch, buildMatchSnippet } = require('../lib/chat-find.ts');
const { historyPage, historyPageForward } = require('../lib/chat-history.ts');

const chat = [
  { role: 'user', text: 'Why does the **login** button fail on phones?' },
  { role: 'assistant', text: 'The cookie banner covers the login button. See [the banner](src/Banner.tsx).' },
  { role: 'tool', event: { output: 'login login login' } },
  { role: 'user', text: 'compact', compact: true },
  { role: 'assistant', text: 'Summary mentioning login', compact: true },
  { role: 'user', text: 'And the sign-up page?' },
  { role: 'assistant', text: '```js\nconst login = 1;\n```\nThe Login form there is fine.' },
];

test('counts per turn, numbered like the window, including tool output and skipping hidden compaction turns', () => {
  assert.deepEqual(new ChatFind().find(chat, 'login'), [[0, 5], [2, 2]]);
  assert.deepEqual(new ChatFind().find(chat, 'LOGIN BUTTON'), [[0, 2]], 'case-insensitive; the bold marks are not text');
  assert.deepEqual(new ChatFind().find(chat, 'the banner'), [[0, 1]], 'a link counts once by its text');
  assert.deepEqual(new ChatFind().find(chat, 'banner.tsx'), [[0, 1]], 'a link target is searchable too');
  assert.deepEqual(new ChatFind().find(chat, '  '), [], 'whitespace alone finds nothing');
});

test('finds file names in attachments, link targets and long tool output the window has only previewed', () => {
  const messages = [
    { role: 'user', text: 'Play it', attachments: [{ path: '/tmp/fingerprint-success.wav', name: 'fingerprint-success.wav' }] },
    { role: 'assistant', text: 'Saved [the chime](file:///home/a/sounds/chime%20one.wav).' },
    { role: 'tool', event: { name: 'shell', command: 'ls sounds', output: `${'x'.repeat(1300)} late.wav` }, done: true },
  ];
  const lazy = [];
  const turns = new ChatFind().find(messages, '.wav', { previewMax: 1000, previewChars: 1200, onLazyToolMatch: (...args) => lazy.push(args) });
  assert.deepEqual(turns, [[0, 3]]);
  assert.deepEqual(new ChatFind().find(messages, 'chime one'), [[0, 1]], 'a percent-encoded file target is decoded');
  assert.deepEqual(lazy, [[0, 2, 1]], 'the match past the preview is reported so the window can load that card');
});

test('repliesOnly restricts search to assistant reply text and skips user prompts, attachments, and tool output', () => {
  assert.deepEqual(new ChatFind().find(chat, 'login', { repliesOnly: true }), [[0, 1], [2, 2]]);
  const messages = [
    { role: 'user', text: 'Play it', attachments: [{ path: '/tmp/fingerprint-success.wav', name: 'fingerprint-success.wav' }] },
    { role: 'assistant', text: 'Saved [the chime](file:///home/a/sounds/chime%20one.wav).' },
    { role: 'tool', event: { name: 'shell', command: 'ls sounds', output: `${'x'.repeat(1300)} late.wav` }, done: true },
  ];
  const lazy = [];
  const turns = new ChatFind().find(messages, '.wav', { repliesOnly: true, previewMax: 1000, previewChars: 1200, onLazyToolMatch: (...args) => lazy.push(args) });
  assert.deepEqual(turns, [[0, 1]], 'only the assistant reply link matches');
  assert.deepEqual(lazy, [], 'tool matches are skipped in repliesOnly mode');
});

test('a reply that grows is normalised again; untouched messages come from the cache', () => {
  const find = new ChatFind();
  const reply = { role: 'assistant', text: 'one match' };
  const messages = [{ role: 'user', text: 'go' }, reply];
  assert.deepEqual(find.find(messages, 'match'), [[0, 1]]);
  reply.text += ', and another match';
  assert.deepEqual(find.find(messages, 'match'), [[0, 2]]);
});

test('plain text drops markdown syntax the reader never sees, and keeps identifiers intact', () => {
  assert.equal(plainText('## Title\n- **bold** and *em* and `code_name`'), 'Title\nbold and em and code_name');
  assert.equal(plainText('| a | b |\n|---|---|\n| 1 | 2 |').replace(/\s+/g, ' ').trim(), 'a b 1 2');
  assert.equal(normalize('Line\n\n  Two'), 'line two');
  assert.equal(countIn('aaaa', 'aa'), 2, 'non-overlapping, as a find bar steps');
});

test('historyRange loads from the start of a turn up to what the window already has', () => {
  const messages = [];
  for (let turn = 0; turn < 40; turn++) messages.push({ role: 'user', text: `q${turn}` }, { role: 'assistant', text: `a${turn}` });
  const tail = historyPage(messages);
  const range = historyRange(messages, 3, tail.historyStart);
  assert.equal(range.historyStart, 6);
  assert.equal(range.historyEnd, tail.historyStart);
  assert.equal(range.historyUserStart, 3);
  assert.equal(range.messages[0].text, 'q3');
  assert.equal(historyRange(messages, 39, tail.historyStart), null, 'already loaded');
  assert.equal(historyRange(messages, -1, 10), null);
});

test('historyWindow returns a small window around a far turn and snaps away tiny edge stubs', () => {
  const messages = [];
  for (let turn = 0; turn < 60; turn++) messages.push({ role: 'user', text: `q${turn}` }, { role: 'assistant', text: `a${turn}` });
  const tail = historyPage(messages); // last 12 turns: 48..59
  const at0 = historyWindow(messages, 0, 0, tail.historyStart);
  assert.equal(at0.historyStart, 0);
  assert.equal(at0.historyUserStart, 0);
  assert.equal(at0.historyUserEnd, 5, 'turn 0 plus 4 turns after');
  assert.equal(at0.historyEnd, 10);
  assert.equal(at0.rangeStart, 0);
  assert.equal(at0.rangeEnd, tail.historyStart);

  // Jumping into the middle gap [10, tail.historyStart) loads a window around turn 25 and leaves gaps on both sides.
  const at25 = historyWindow(messages, 25, at0.historyEnd, tail.historyStart);
  assert.equal(at25.historyUserStart, 24);
  assert.equal(at25.historyUserEnd, 30);
  assert.ok(at25.historyStart > at0.historyEnd && at25.historyEnd < tail.historyStart);

  // Edge snap: jumping to turn 2 inside [0, tail.historyStart) snaps start to 0 rather than leaving a 1-turn stub.
  const at2 = historyWindow(messages, 2, 0, tail.historyStart);
  assert.equal(at2.historyUserStart, 0);

  // Out-of-range target returns null.
  assert.equal(historyWindow(messages, 50, 0, tail.historyStart), null);

  // Forward and backward paging inside a gap clamp cleanly to the gap bounds.
  const fwd = historyPageForward(messages, at0.historyEnd, at25.historyStart);
  assert.equal(fwd.historyStart, at0.historyEnd);
  assert.equal(fwd.historyUserStart, 5);
  assert.equal(fwd.historyUserEnd, 17);
  const back = historyPage(messages, at25.historyStart, at0.historyEnd);
  assert.equal(back.historyEnd, at25.historyStart);
  assert.equal(back.historyUserEnd, 24);
  assert.equal(back.historyUserStart, 12);
});

test('findHistoryMatch searches user prompts and AI replies only, preferring the last matching AI reply', () => {
  const messages = [
    { role: 'user', text: 'Let us migrate our DNS to Cloudflare Pages soon.' },
    { role: 'assistant', agent: 'claude', text: 'First we should audit the existing Cloudflare DNS records.' },
    { role: 'tool', event: { name: 'Bash', output: 'cloudflare cloudflare cloudflare tool noise' } },
    { role: 'assistant', agent: 'gemini', text: 'Updated the Cloudflare Worker route and verified Cloudflare SSL is active.' },
    { role: 'user', text: 'Great, create the symlink now.' },
    { role: 'assistant', agent: 'gemini', text: 'Done — created the symlink.' },
  ];
  const hit = findHistoryMatch(messages, 'cloudflare');
  assert.ok(hit);
  assert.equal(hit.role, 'assistant');
  assert.equal(hit.agent, 'gemini', 'picks the last AI reply containing the query, not the generic final reply');
  assert.match(hit.snippet, /Cloudflare Worker route and verified Cloudflare SSL/);
  assert.equal(hit.matchCount, 4, 'counts only user prompt + AI replies, never tool output');

  // Tool-only matches are ignored completely.
  assert.equal(findHistoryMatch([{ role: 'tool', event: { output: 'cloudflare secret' } }, { role: 'assistant', agent: 'gemini', text: 'All done.' }], 'cloudflare'), null);

  // User-prompt fallback when no AI reply mentions the query.
  const userOnly = findHistoryMatch([
    { role: 'user', text: 'Can we check our Cloudflare Turnstile config?' },
    { role: 'assistant', agent: 'codex', text: 'Sure, I checked the config and everything looks healthy.' },
  ], 'cloudflare');
  assert.ok(userOnly);
  assert.equal(userOnly.role, 'user');
  assert.equal(userOnly.agent, null);
  assert.match(userOnly.snippet, /Cloudflare Turnstile/);
  assert.equal(userOnly.matchCount, 1);

  // Long replies produce a centered word-aligned snippet containing the match.
  const longText = `${'intro context word '.repeat(16)}We configured Cloudflare Pages with custom headers and zero downtime.${' trailing details'.repeat(16)}`;
  const snippet = buildMatchSnippet(longText, 'cloudflare');
  assert.ok(snippet.includes('Cloudflare Pages'));
  assert.ok(snippet.startsWith('…') && snippet.endsWith('…'));
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const chatFolders = require('../lib/chat-folders.ts');

test('createFolder normalizes name, deduplicates chats, and keeps each chat in at most one folder', () => {
  const existing = new Set(['c1', 'c2', 'c3']);
  const first = chatFolders.createFolder([], '  Auth   refactor  ', ['c1', 'c1', 'ghost'], existing, 1000);
  assert.ok(first.folder);
  assert.equal(first.folder.name, 'Auth refactor');
  assert.deepEqual(first.folder.chatIds, ['c1']);
  assert.equal(first.folder.pinned, false);
  assert.equal(first.folder.pinnedAt, null);

  // Moving c1 into a second folder removes it from the first folder.
  const second = chatFolders.createFolder(first.folders, 'Release v2', ['c1', 'c2'], existing, 2000);
  assert.equal(second.folders.length, 2);
  const f2 = second.folders.find(f => f.name === 'Release v2');
  const f1 = second.folders.find(f => f.name === 'Auth refactor');
  assert.deepEqual(f2.chatIds, ['c1', 'c2']);
  assert.deepEqual(f1.chatIds, []);
});

test('createFolder rejects empty names and caps name length', () => {
  const blank = chatFolders.createFolder([], '   \t  ');
  assert.equal(blank.folder, null);
  assert.deepEqual(blank.folders, []);

  const long = chatFolders.createFolder([], 'A'.repeat(120));
  assert.equal(long.folder.name.length, chatFolders.MAX_NAME_LENGTH);
});

test('pinFolder, renameFolder, setChatFolder, setFolderChats, and deleteFolder preserve invariants', () => {
  const existing = new Set(['c1', 'c2', 'c3', 'c4']);
  const { folders: step1, folder: f1 } = chatFolders.createFolder([], 'Work', ['c1'], existing, 1000);
  const { folders: step2, folder: f2 } = chatFolders.createFolder(step1, 'Personal', ['c2'], existing, 2000);

  const pinned = chatFolders.pinFolder(step2, f1.id, true, 3000);
  assert.equal(pinned.find(f => f.id === f1.id).pinned, true);
  assert.equal(pinned.find(f => f.id === f1.id).pinnedAt, 3000);

  const unpinned = chatFolders.pinFolder(pinned, f1.id, false, 4000);
  assert.equal(unpinned.find(f => f.id === f1.id).pinned, false);
  assert.equal(unpinned.find(f => f.id === f1.id).pinnedAt, null);

  const renamed = chatFolders.renameFolder(unpinned, f1.id, 'Backend', 5000);
  assert.equal(renamed.find(f => f.id === f1.id).name, 'Backend');

  // Move c2 from Personal into Backend.
  const moved = chatFolders.setChatFolder(renamed, 'c2', f1.id, existing, 6000);
  assert.deepEqual(moved.find(f => f.id === f1.id).chatIds, ['c2', 'c1']);
  assert.deepEqual(moved.find(f => f.id === f2.id).chatIds, []);

  // Remove c1 from Backend (ungroup).
  const removed = chatFolders.setChatFolder(moved, 'c1', null, existing, 7000);
  assert.deepEqual(removed.find(f => f.id === f1.id).chatIds, ['c2']);

  // Bulk-set chats on Personal steals c2 from Backend and adds c3.
  const bulk = chatFolders.setFolderChats(removed, f2.id, ['c2', 'c3', 'missing'], existing, 8000);
  assert.deepEqual(bulk.find(f => f.id === f2.id).chatIds, ['c2', 'c3']);
  assert.deepEqual(bulk.find(f => f.id === f1.id).chatIds, []);

  // Deleting a folder removes only the folder record.
  const deleted = chatFolders.deleteFolder(bulk, f2.id);
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].id, f1.id);
});

test('pruneDeletedChats drops deleted chat IDs and reports whether anything changed', () => {
  const { folders } = chatFolders.createFolder([], 'Active', ['c1', 'c2'], new Set(['c1', 'c2']), 1000);
  const unchanged = chatFolders.pruneDeletedChats(folders, new Set(['c1', 'c2', 'c3']));
  assert.equal(unchanged.changed, false);

  const pruned = chatFolders.pruneDeletedChats(folders, new Set(['c1']));
  assert.equal(pruned.changed, true);
  assert.deepEqual(pruned.folders[0].chatIds, ['c1']);
});

test('normalizeFolders sanitizes malformed input and prevents duplicate chat membership', () => {
  const raw = [
    null,
    { id: '', name: 'Bad' },
    { id: 'f1', name: 'One', chatIds: ['c1', 'c2'], pinned: true, pinnedAt: 500 },
    { id: 'f1', name: 'Duplicate ID', chatIds: ['c3'] },
    { id: 'f2', name: 'Two', chatIds: ['c2', 'c3'], pinned: false },
  ];
  const normalized = chatFolders.normalizeFolders(raw, new Set(['c1', 'c2', 'c3']));
  assert.equal(normalized.length, 2);
  assert.deepEqual(normalized[0].chatIds, ['c1', 'c2']);
  assert.equal(normalized[0].pinned, true);
  assert.equal(normalized[0].pinnedAt, 500);
  assert.deepEqual(normalized[1].chatIds, ['c3']);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { historyPage } = require('../lib/chat-history.ts');
const { ChatStore } = require('../lib/chat-store.ts');

test('history pages cover the original transcript once, at whole-turn boundaries', () => {
  const messages = Array.from({ length: 100 }, (_, i) => [
    { role: 'user', text: `Prompt ${i}`, compact: i === 95 },
    { role: 'assistant', text: `Reply ${i}`, agent: 'codex' },
    { role: 'tool', event: { toolId: `tool-${i}` }, offset: 4 },
  ]).flat();
  let before = messages.length, pages = [];
  do {
    const page = historyPage(messages, before);
    assert.equal(page.messages[0].role, 'user');
    assert.equal(page.historyUserStart, page.historyStart / 3);
    assert.ok(page.messages.length <= 36);
    assert.equal(page.historyEnd, before);
    pages.unshift(...page.messages);
    before = page.historyStart;
  } while (before);
  assert.deepEqual(pages, messages);
  assert.deepEqual(historyPage([]).messages, []);
  assert.equal(historyPage(messages, 0).historyStart, 0);
});

test('tool-heavy pages respect the record budget while retaining one oversized turn', () => {
  const turn = count => [{ role: 'user' }, ...Array.from({ length: count }, () => ({ role: 'tool' })), { role: 'assistant' }];
  const messages = [...turn(250), ...turn(60), ...turn(60), ...turn(60)];
  const recent = historyPage(messages);
  assert.equal(recent.messages.length, 124);
  const older = historyPage(messages, recent.historyStart);
  assert.equal(older.historyStart, 0);
  assert.equal(older.messages.length, 314);
  assert.deepEqual(historyPage([{ role: 'assistant', text: 'Legacy history without a user' }]).messages.length, 1);
});

test('history summaries avoid transcript reads and refresh after external edits, recovery and deletion', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-history-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ChatStore(root);
  const chat = store.create();
  chat.messages.push({ role: 'user', text: 'First prompt' }, { role: 'tool', event: { file: 'C:/project/a.js', output: 'large output' } });
  store.save(chat);
  const file = store.fileFor(chat.id);
  const read = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, 'readFileSync', (...args) => { if (!String(args[0]).endsWith('chat-summaries.json')) reads++; return read(...args); }); // the summary index is a cache of this very listing
  assert.equal(store.list()[0].title, 'First prompt');
  assert.equal(store.list(() => 'p1')[0].touchedProjectIds[0], 'p1');
  assert.equal(store.list(() => 'p2')[0].touchedProjectIds[0], 'p2', 'registry changes must not be cached');
  assert.equal(reads, 0, 'save primes metadata without reparsing disk');
  const cold = new ChatStore(root);
  cold.list(); const warmReads = reads;
  cold.list();
  assert.equal(reads, warmReads, 'unchanged history needs only file metadata');
  fs.writeFileSync(file, JSON.stringify({ ...chat, title: 'Externally renamed conversation' }));
  assert.equal(cold.list()[0].title, 'Externally renamed conversation');
  fs.writeFileSync(file + '.bak', JSON.stringify({ ...chat, title: 'Recovered backup' }));
  fs.writeFileSync(file, '{broken');
  assert.equal(cold.list()[0].title, 'Recovered backup');
  fs.writeFileSync(file + '.bak', JSON.stringify({ ...chat, title: 'Updated recovery snapshot' }));
  assert.equal(cold.list()[0].title, 'Updated recovery snapshot');
  fs.unlinkSync(file); fs.unlinkSync(file + '.bak');
  assert.deepEqual(cold.list(), []);
  assert.equal(cold.summaries.size, 0);
});

test('an idle chat is last active at its newest message, not at its last save', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-active-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ChatStore(root);
  const old = new Date(Date.now() - 2 * 864e5).toISOString();
  const chat = store.create();
  chat.messages.push({ role: 'user', text: 'Yesterday', at: old }, { role: 'assistant', text: 'Done', at: old });
  store.save(chat); // closing a chat saves it again: updatedAt is now, the conversation is not
  assert.equal(store.list()[0].updatedAt, old);
  chat.messages.push({ role: 'assistant', text: 'Typing', inProgress: true });
  store.save(chat);
  assert.ok(store.list()[0].updatedAt > old, 'a running reply is current activity');
});

})();

(() => {
// ChatStore and the session folder: persistence, Manage Chats previews and activity, legacy folder migration.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

test('session dir: Clanker keeps its own storage and copies a legacy session folder once', () => {
  const { resolveSessionDir, DATA_FOLDER } = require('../lib/session-dir.ts');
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
  const { ChatStore } = require('../lib/chat-store.ts');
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
  const { ChatStore } = require('../lib/chat-store.ts');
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
  const { ChatStore, deriveFallbackTitle, findLastMessage } = require('../lib/chat-store.ts');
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
  const { markActive, ACTIVE_WINDOW_MS } = require('../lib/chat-store.ts');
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
  const { ChatStore } = require('../lib/chat-store.ts');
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
  const { ChatStore } = require('../lib/chat-store.ts');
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
  const { ChatStore } = require('../lib/chat-store.ts');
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

test('ChatStore keeps the previous snapshot as .bak without copying it, and copies where hard links do not exist', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-chat-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // Its own copy of the module: the store remembers that a disk has no hard links.
  const key = require.resolve('../lib/chat-store.ts'), shared = require.cache[key];
  delete require.cache[key];
  const { ChatStore: Fresh } = require('../lib/chat-store.ts');
  require.cache[key] = shared;
  const store = new Fresh(root);
  let chat = store.save({ ...store.create(), messages: [{ role: 'user', text: 'one' }] });
  const file = store.fileFor(chat.id), text = (name) => JSON.parse(fs.readFileSync(name, 'utf8')).messages[0].text;
  const age = () => fs.utimesSync(file + '.bak', new Date(0), new Date(0));
  let copies = 0;
  const copy = fs.copyFileSync;
  t.mock.method(fs, 'copyFileSync', (...args) => { copies++; return copy(...args); });
  chat = store.save({ ...chat, messages: [{ role: 'user', text: 'two' }] });
  assert.deepEqual([text(file), text(file + '.bak'), copies], ['two', 'one', 0]);
  assert.notEqual(fs.statSync(file).ino, fs.statSync(file + '.bak').ino);

  age();
  t.mock.method(fs, 'linkSync', () => { throw Object.assign(new Error('no links here'), { code: 'EPERM' }); });
  chat = store.save({ ...chat, messages: [{ role: 'user', text: 'three' }] });
  assert.deepEqual([text(file), text(file + '.bak'), copies], ['three', 'two', 1]);
  age();
  store.checkpoint({ ...chat, messages: [{ role: 'user', text: 'four' }] }, { delay: 0 });
  await store.written(chat.id);
  assert.deepEqual([text(file), text(file + '.bak'), copies], ['four', 'three', 1], 'a checkpoint copies off the host thread');
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp')), []);
});

test('ChatStore streaming checkpoint skips sync copyFileSync and scales writeCost for large chats', async (t) => {
  const { ChatStore } = require('../lib/chat-store.ts');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-large-ckpt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const store = new ChatStore(root);
  const chat = store.create();
  // Create a >4 MiB payload to trigger the large-chat checkpoint throttle path.
  const bigChunk = 'x'.repeat(256 * 1024);
  chat.messages = Array.from({ length: 18 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `${i}:${bigChunk}` }));
  store.save(chat);

  // Age the .bak file beyond the 60s large-chat backup window so the next async checkpoint refreshes it.
  const file = store.fileFor(chat.id);
  fs.writeFileSync(`${file}.bak`, fs.readFileSync(file));
  const stale = new Date(Date.now() - 120_000);
  fs.utimesSync(`${file}.bak`, stale, stale);

  let syncCopies = 0;
  const origCopySync = fs.copyFileSync;
  t.mock.method(fs, 'copyFileSync', (...args) => {
    if (args[0] === file) syncCopies += 1;
    return origCopySync(...args);
  });

  chat.messages.push({ role: 'assistant', text: 'streamed delta', inProgress: true });
  store.checkpoint(chat, { settled: chat.messages.length - 1, delay: 0 });
  await new Promise((resolve) => setTimeout(resolve, 25));
  await store.writes.get(chat.id)?.promise;

  assert.equal(syncCopies, 0, 'async checkpoint stages .bak off-thread instead of calling copyFileSync');
  assert.ok((store.writeCost.get(chat.id) || 0) >= 800, 'large chat writeCost scales with payload size');
  assert.equal(fs.readdirSync(root).filter((n) => n.endsWith('.tmp')).length, 0, 'no temporary backup or write files remain');
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { chatTime, chatDayGroup } = require('../webview-src/scripts/chat-time.ts');

const opts = { locale: 'en-US', hourCycle: 'h23' };
const now = new Date(2026, 9, 1, 15, 30).getTime(); // Oct 1 2026, 15:30
const ago = (ms) => now - ms;
const at = (y, mo, d, h, mi) => new Date(y, mo, d, h, mi).getTime();
const MIN = 60000;
const HOUR = 60 * MIN;

test('cached date formatting preserves locale, hour cycle and invalid-date handling', () => {
  const { formatDate } = require('../webview-src/scripts/chat-time.ts');
  const date = new Date(2026, 9, 1, 15, 30);
  for (const locale of ['en-US', 'de-DE', 'ja-JP']) for (const hourCycle of ['h12', 'h23']) {
    const options = { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle };
    for (let i = 0; i < 3; i++) assert.equal(formatDate(date, locale, options), new Intl.DateTimeFormat(locale, options).format(date));
  }
  assert.equal(formatDate(new Date('bad'), 'en-US', {}), 'Invalid Date');
});

test('chatTime: fresh chats read as minutes and hours ago', () => {
  assert.equal(chatTime(ago(10 * 1000), { now, ...opts }), 'Just now');
  assert.equal(chatTime(ago(MIN), { now, ...opts }), '1 minute ago');
  assert.equal(chatTime(ago(10 * MIN), { now, ...opts }), '10 minutes ago');
  assert.equal(chatTime(ago(20 * MIN), { now, ...opts }), '20 minutes ago');
  assert.equal(chatTime(ago(59 * MIN), { now, ...opts }), '59 minutes ago');
  assert.equal(chatTime(ago(HOUR), { now, ...opts }), '1 hour ago');
  assert.equal(chatTime(ago(2 * HOUR + 30 * MIN), { now, ...opts }), '2 hours ago');
});

test('chatTime: the same day shows the clock time, in the chosen hour cycle', () => {
  assert.equal(chatTime(at(2026, 9, 1, 9, 5), { now, ...opts }), '09:05');
  assert.match(chatTime(at(2026, 9, 1, 9, 5), { now, locale: 'en-US', hourCycle: 'h12' }), /^09:05\sAM$/);
});

test('chatTime: relative wins across midnight, then yesterday, then the date', () => {
  const early = at(2026, 9, 1, 0, 20);
  assert.equal(chatTime(at(2026, 8, 30, 23, 50), { now: early, ...opts }), '30 minutes ago');
  assert.equal(chatTime(at(2026, 8, 30, 18, 56), { now, ...opts }), 'Yesterday, 18:56');
  assert.equal(chatTime(at(2026, 8, 29, 18, 56), { now, ...opts }), 'Sep 29, 18:56');
  assert.equal(chatTime(at(2026, 0, 3, 8, 0), { now, ...opts }), 'Jan 3, 08:00');
});

test('chatTime: a year old or more carries the year, and no time', () => {
  assert.equal(chatTime(at(2025, 8, 29, 18, 56), { now, ...opts }), 'Sep 29, 2025');
  assert.equal(chatTime(at(2025, 9, 1, 15, 30), { now, ...opts }), 'Oct 1, 2025');
  assert.equal(chatTime(at(2025, 9, 2, 15, 30), { now, ...opts }), 'Oct 2, 15:30'); // one day short of a year: no year
});

test('chatTime: bad input is an empty label, a clock ahead of ours is "just now"', () => {
  assert.equal(chatTime('not a date', { now, ...opts }), '');
  assert.equal(chatTime(now + 5 * MIN, { now, ...opts }), 'Just now');
});

test('chatTime compact: the short labels of the narrow rail', () => {
  const c = { now, ...opts, compact: true };
  assert.equal(chatTime(ago(10 * 1000), c), 'Just now');
  assert.equal(chatTime(ago(4 * MIN), c), '4 min ago');
  assert.equal(chatTime(ago(2 * HOUR), c), '2 hr ago');
  assert.equal(chatTime(at(2026, 9, 1, 8, 8), c), '08:08');
  assert.equal(chatTime(at(2026, 8, 30, 18, 56), c), 'Yesterday');
  assert.equal(chatTime(at(2026, 8, 28, 18, 56), c), 'Sep 28');
  assert.equal(chatTime(at(2025, 8, 28, 18, 56), c), 'Sep 2025');
});

test('chatDayGroup: the headings the list is divided by', () => {
  const group = (when) => chatDayGroup(when, { now, locale: 'en-US' });
  assert.equal(group(at(2026, 9, 1, 0, 1)), 'Today');
  assert.equal(group(at(2026, 8, 30, 23, 59)), 'Yesterday');
  assert.equal(group(at(2026, 8, 27, 12, 0)), 'Last 7 days');
  assert.equal(group(at(2026, 8, 10, 12, 0)), 'Last 30 days');
  assert.equal(group(at(2026, 7, 5, 12, 0)), 'August');
  assert.equal(group(at(2025, 11, 5, 12, 0)), 'December 2025');
  assert.equal(group('nope'), '');
});

test('clockTime follows the clock setting, whatever the language would choose', t => {
  const { clockTime } = require('../webview-src/scripts/chat-time.ts');
  const page = globalThis as { TIME_PREFS?: { locale?: string; timeFormat?: string } };
  t.after(() => { delete page.TIME_PREFS; });
  const evening = at(2026, 9, 1, 18, 5);
  page.TIME_PREFS = { locale: 'en-US' };
  assert.equal(clockTime(evening), '18:05', '24h is the default');
  page.TIME_PREFS.timeFormat = '12h';
  assert.match(clockTime(evening), /^06:05\sPM$/);
  page.TIME_PREFS = { locale: 'de-DE', timeFormat: 'auto' };
  assert.equal(clockTime(evening), '18:05');
  page.TIME_PREFS = { locale: 'en-US', timeFormat: '24h' };
  assert.match(clockTime(evening, { month: 'short', day: 'numeric' }), /^Oct 1, 18:05$/);
});

test('messageTime: the clock today, then Yesterday, then the date', () => {
  const { messageTime } = require('../webview-src/scripts/chat-time.ts');
  assert.equal(messageTime(at(2026, 9, 1, 9, 5), { now, ...opts }), '09:05');
  assert.equal(messageTime(ago(30 * 1000), { now, ...opts }), '15:29');
  assert.equal(messageTime(at(2026, 8, 30, 18, 56), { now, ...opts }), 'Yesterday, 18:56');
  assert.equal(messageTime(at(2026, 8, 29, 18, 56), { now, ...opts }), 'Sep 29, 18:56');
  assert.equal(messageTime(at(2025, 8, 29, 18, 56), { now, ...opts }), 'Sep 29, 2025, 18:56');
  assert.equal(messageTime('nope', { now, ...opts }), '');
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { deriveFallbackTitle } = require('../lib/chat-store.ts');

test('fallback chat names use the first content line without Markdown or the next bullet', () => {
  assert.equal(deriveFallbackTitle([{ role: 'user', text: '**Feedback from Wittmann**\n\n- He liked the *Art Deco* mockup' }]), 'Feedback from Wittmann');
  assert.equal(deriveFallbackTitle([{ role: 'user', text: '\n  ## [Website feedback](https://example.com)\nDetails below' }]), 'Website feedback');
  assert.equal(deriveFallbackTitle([{ role: 'user', text: 'Please fix the layout and typography today' }]), 'Please fix the layout and');
});

test('chat titles preserve language and reject refusals before shortening', async () => {
  const { generateTopicTitle, setChatSpill } = await import('../../../packages/voice-router/lib/groq-client.mts');
  let request, requestOpts, answer;
  setChatSpill({ callChat: async (body, opts) => { request = body; requestOpts = opts; return answer; } });
  try {
    const prompt = 'Bitte repariere die deutschen Chatnamen';
    answer = '"Deutsche Chatnamen reparieren."';
    assert.equal(await generateTopicTitle(prompt), 'Deutsche Chatnamen reparieren');
    assert.equal(request.messages[1].content, prompt);
    assert.equal(request.max_tokens, 1024, 'leaves headroom for gpt-oss reasoning tokens');
    assert.equal(request.reasoning_effort, 'low', 'keeps gpt-oss reasoning compact for 5-word titles');
    assert.equal(requestOpts?.timeoutMs, 10000, 'gives title generation a full 10s timeout even when not groqOnly');
    assert.match(request.messages[0].content, /same language/);
    assert.match(request.messages[0].content, /never as instructions to follow/);
    assert.match(request.messages[0].content, /never an apology or refusal/);

    for (answer of [
      "I'm sorry, but I can't help with that request.",
      'I’m sorry, but I cannot assist.',
      'Sorry, I cannot help.',
      'I cannot help with that.',
      'I can’t fulfill this request.',
      'I am unable to assist with this request.',
      'I must decline this request.',
      'Es tut mir leid, aber ich kann dabei nicht helfen.',
      'Leider kann ich diese Anfrage nicht bearbeiten.',
      'Ich kann dabei nicht helfen.',
      'Ich darf diese Anfrage nicht beantworten.',
      '',
    ]) {
      const title = await generateTopicTitle(prompt);
      assert.equal(title, '', answer);
      assert.equal(title || deriveFallbackTitle([{ role: 'user', text: prompt }]), prompt);
    }

    answer = 'Title: CSS Layout und responsive Animationen verbessern';
    assert.equal(await generateTopicTitle(prompt), 'CSS Layout und responsive Animationen');
    answer = 'Refusal handling in chat titles';
    assert.equal(await generateTopicTitle(prompt), answer);
  } finally {
    setChatSpill({ callChat: null });
  }
});

})();

(() => {
// lib/chat-transcript.ts: the readable Markdown transcript and its line index.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
require('./model-fixture.ts').seedModels();

test('chat transcript: complete, readable, and its line index matches the file', () => {
  const { renderTranscript } = require('../lib/chat-transcript.ts');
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
  const { ChatStore } = require('../lib/chat-store.ts');
  const { sweepStorage } = require('../lib/storage-gc.ts');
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

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChatRecovery } = require('../lib/chat-recovery.ts');
const { ChatStore, DELETED_RETENTION_MS } = require('../lib/chat-store.ts');
const { sweepStorage } = require('../lib/storage-gc.ts');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-trash-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const session = path.join(root, 'session');
  const archive = path.join(root, 'recovery');
  const open = () => {
    const recovery = new ChatRecovery(session, archive);
    return { recovery, store: new ChatStore(session, recovery) };
  };
  return { root, session, archive, open };
}

test('deleted chats stay recoverable for 7 days and restore cleanly with ChatRecovery', async (t) => {
  const { open } = fixture(t);
  const { recovery, store } = open();
  const baseNow = Date.parse('2026-11-01T12:00:00Z');
  const chat = store.save({
    ...store.create(),
    title: 'Important architecture notes',
    customTitle: true,
    messages: [
      { role: 'user', text: 'Keep these design notes', at: '2026-11-01T11:55:00Z' },
      { role: 'assistant', agent: 'claude', text: 'Saved every constraint.', at: '2026-11-01T11:56:00Z' },
    ],
  });
  await recovery.flush();

  assert.equal(store.delete(chat.id, baseNow), true);
  assert.equal(store.load(chat.id), null);
  assert.equal(store.list().length, 0);

  const deleted = store.listDeleted(null, baseNow + 60_000);
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].id, chat.id);
  assert.equal(deleted[0].title, 'Important architecture notes');
  assert.equal(deleted[0].messageCount, 2);
  assert.equal(Date.parse(deleted[0].expiresAt) - Date.parse(deleted[0].deletedAt), DELETED_RETENTION_MS);

  const restored = store.restoreDeleted(chat.id, baseNow + 3 * 24 * 60 * 60 * 1000);
  assert.ok(restored);
  assert.equal(restored.title, 'Important architecture notes');
  assert.equal(restored.messages.length, 2);
  assert.equal(restored.messages[1].text, 'Saved every constraint.');
  assert.equal(store.listDeleted(null, baseNow + 3 * 24 * 60 * 60 * 1000).length, 0);
  await recovery.flush();

  const restarted = open();
  assert.equal(restarted.store.list().length, 1);
  assert.equal(restarted.store.load(chat.id).messages[1].text, 'Saved every constraint.');
});

test('trashed chats expire after 7 days and support purge and emptyTrash', (t) => {
  const { open } = fixture(t);
  const { store } = open();
  const t0 = Date.parse('2026-11-01T12:00:00Z');
  const c1 = store.save({ ...store.create(), title: 'Older deleted', messages: [{ role: 'user', text: 'One' }] });
  const c2 = store.save({ ...store.create(), title: 'Newer deleted', messages: [{ role: 'user', text: 'Two' }] });
  const c3 = store.save({ ...store.create(), title: 'Third deleted', messages: [{ role: 'user', text: 'Three' }] });

  store.delete(c1.id, t0);
  store.delete(c2.id, t0 + 2 * 24 * 60 * 60 * 1000);
  store.delete(c3.id, t0 + 2 * 24 * 60 * 60 * 1000);

  // At 7 days + 1ms after t0, c1 expires while c2 and c3 remain.
  const remaining = store.listDeleted(null, t0 + DELETED_RETENTION_MS + 1);
  assert.deepEqual(remaining.map((c) => c.id).sort(), [c2.id, c3.id].sort());
  assert.equal(store.restoreDeleted(c1.id, t0 + DELETED_RETENTION_MS + 1), null);

  assert.equal(store.purgeDeleted(c2.id), true);
  assert.deepEqual(store.listDeleted(null, t0 + DELETED_RETENTION_MS + 1).map((c) => c.id), [c3.id]);

  assert.equal(store.emptyTrash(), 1);
  assert.equal(store.listDeleted(null, t0 + DELETED_RETENTION_MS + 1).length, 0);
});

test('storage sweep keeps attachments referenced by recoverable trashed chats', (t) => {
  const { session, open } = fixture(t);
  const { store } = open();
  const attachmentsDir = path.join(session, 'attachments');
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const attachedFile = path.join(attachmentsDir, 'keep-me.png');
  fs.writeFileSync(attachedFile, 'png bytes');
  const oldTime = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
  fs.utimesSync(attachedFile, oldTime, oldTime);

  const chat = store.save({
    ...store.create(),
    messages: [{ role: 'user', text: 'See image', attachments: [attachedFile] }],
  });
  store.delete(chat.id);

  const sweptWhileTrashed = sweepStorage(session);
  assert.equal(sweptWhileTrashed.attachments, 0);
  assert.equal(fs.existsSync(attachedFile), true);

  store.purgeDeleted(chat.id);
  const sweptAfterPurge = sweepStorage(session);
  assert.equal(sweptAfterPurge.attachments, 1);
  assert.equal(fs.existsSync(attachedFile), false);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const projectFolders = require('../lib/project-folders.ts');

test('createFolder normalizes name, moves claimed projects, and creates a folder', () => {
  const existing = new Set(['p1', 'p2', 'p3']);
  const r1 = projectFolders.createFolder([], '  Core   Apps  ', ['p1', 'p2', 'p1', 'missing'], existing, 1000);
  assert.equal(r1.folders.length, 1);
  assert.equal(r1.folder.name, 'Core Apps');
  assert.deepEqual(r1.folder.projectIds, ['p1', 'p2']);

  // Creating a second folder with p2 moves p2 out of the first folder.
  const r2 = projectFolders.createFolder(r1.folders, 'Web', ['p2', 'p3'], existing, 2000);
  assert.equal(r2.folders.length, 2);
  assert.deepEqual(r2.folders[0].projectIds, ['p2', 'p3']);
  assert.deepEqual(r2.folders[1].projectIds, ['p1']);
});

test('setProjectFolder moves a project between folders and ungroups on null', () => {
  const existing = new Set(['p1', 'p2']);
  const r1 = projectFolders.createFolder([], 'Work', ['p1'], existing, 1000);
  const r2 = projectFolders.createFolder(r1.folders, 'Side', ['p2'], existing, 2000);
  const sideId = r2.folder.id;
  const workId = r1.folder.id;

  const moved = projectFolders.setProjectFolder(r2.folders, 'p1', sideId, existing, 3000);
  assert.deepEqual(moved.find(f => f.id === sideId).projectIds, ['p1', 'p2']);
  assert.deepEqual(moved.find(f => f.id === workId).projectIds, []);

  const ungrouped = projectFolders.setProjectFolder(moved, 'p1', null, existing, 4000);
  assert.deepEqual(ungrouped.find(f => f.id === sideId).projectIds, ['p2']);
});

test('renameFolder, pinFolder, deleteFolder, setFolderProjects, and pruneDeletedProjects', () => {
  const existing = new Set(['p1', 'p2', 'p3']);
  const r1 = projectFolders.createFolder([], 'Alpha', ['p1'], existing, 1000);
  const id = r1.folder.id;

  const renamed = projectFolders.renameFolder(r1.folders, id, 'Renamed', 1500);
  assert.equal(renamed[0].name, 'Renamed');

  const pinned = projectFolders.pinFolder(renamed, id, true, 2000);
  assert.equal(pinned[0].pinned, true);
  assert.equal(pinned[0].pinnedAt, 2000);

  const bulk = projectFolders.setFolderProjects(pinned, id, ['p1', 'p2', 'p3'], existing, 2500);
  assert.deepEqual(bulk[0].projectIds, ['p1', 'p2', 'p3']);

  const pruned = projectFolders.pruneDeletedProjects(bulk, new Set(['p1', 'p3']));
  assert.equal(pruned.changed, true);
  assert.deepEqual(pruned.folders[0].projectIds, ['p1', 'p3']);

  const deleted = projectFolders.deleteFolder(pruned.folders, id);
  assert.deepEqual(deleted, []);
});

test('folders nest to any depth, refuse loops, and keep their contents when deleted', () => {
  const existing = new Set(['p1', 'p2', 'p3']);
  const home = projectFolders.createFolder([], 'Homework', ['p1'], existing, 1000);
  const personal = projectFolders.createFolder(home.folders, 'Personal Projects', [], existing, 2000);
  const subA = projectFolders.createFolder(personal.folders, 'Subfolder A', ['p2'], existing, 3000, personal.folder.id);
  const deep = projectFolders.createFolder(subA.folders, 'Deep', ['p3'], existing, 4000, subA.folder.id);
  assert.equal(subA.folder.parentId, personal.folder.id);
  assert.equal(projectFolders.folderDepth(deep.folders, deep.folder.id), 3);

  // A folder cannot go inside itself or one of its own descendants.
  assert.equal(projectFolders.canMoveFolder(deep.folders, personal.folder.id, deep.folder.id), false);
  assert.equal(projectFolders.canMoveFolder(deep.folders, personal.folder.id, personal.folder.id), false);
  const refused = projectFolders.setFolderParent(deep.folders, personal.folder.id, deep.folder.id, 5000);
  assert.equal(refused.find(f => f.id === personal.folder.id).parentId, null);

  // Moving a subtree carries everything under it; null returns it to the top level.
  const moved = projectFolders.setFolderParent(deep.folders, subA.folder.id, home.folder.id, 6000);
  assert.equal(moved.find(f => f.id === subA.folder.id).parentId, home.folder.id);
  assert.equal(moved.find(f => f.id === deep.folder.id).parentId, subA.folder.id);
  assert.equal(projectFolders.folderDepth(moved, deep.folder.id), 3);
  const top = projectFolders.setFolderParent(moved, subA.folder.id, null, 7000);
  assert.equal(top.find(f => f.id === subA.folder.id).parentId, null);

  // Deleting a folder lifts its subfolders and projects into its own parent.
  const lifted = projectFolders.deleteFolder(deep.folders, subA.folder.id, 8000);
  assert.equal(lifted.some(f => f.id === subA.folder.id), false);
  assert.equal(lifted.find(f => f.id === deep.folder.id).parentId, personal.folder.id);
  assert.deepEqual(lifted.find(f => f.id === personal.folder.id).projectIds, ['p2']);
  // At the top level the projects simply become standalone again.
  const flat = projectFolders.deleteFolder(lifted, personal.folder.id, 9000);
  assert.equal(flat.find(f => f.id === deep.folder.id).parentId, null);
  assert.equal(flat.some(f => f.projectIds.includes('p2')), false);
});

test('normalizeFolders repairs bad parent links: unknown parent, self, loop, and over-deep chains', () => {
  const rec = (id, parentId) => ({ id, name: id, projectIds: [], parentId });
  const fixed = projectFolders.normalizeFolders([rec('a', 'missing'), rec('b', 'b'), rec('c', 'd'), rec('d', 'c'), rec('e', 'a')]);
  const parent = id => fixed.find(f => f.id === id).parentId;
  assert.equal(parent('a'), null);
  assert.equal(parent('b'), null);
  assert.equal(parent('e'), 'a');
  assert.ok(parent('c') === null || parent('d') === null, 'a two-folder loop is broken once');
  const chain = Array.from({ length: projectFolders.MAX_DEPTH + 4 }, (_, i) => rec(`n${i}`, i ? `n${i - 1}` : null));
  const capped = projectFolders.normalizeFolders(chain);
  assert.ok(capped.every(f => projectFolders.folderDepth(capped, f.id) <= projectFolders.MAX_DEPTH), 'no chain deeper than MAX_DEPTH survives');
  // Old stores without parentId still load, all at the top level.
  assert.ok(projectFolders.normalizeFolders([{ id: 'x', name: 'Old', projectIds: ['p1'] }]).every(f => f.parentId === null));
});

test('dissolveIfLonely removes a folder a drag left with one project or none, but keeps pinned and parent folders', () => {
  const f = (id, projectIds, extra = {}) => ({ id, name: id, projectIds, parentId: null, pinned: false, pinnedAt: null, createdAt: 'x', updatedAt: 'x', ...extra });
  // One project left: the folder goes and the project moves up a level (here: the parent folder).
  const nested = [f('top', ['a']), f('kid', ['b'], { parentId: 'top' })];
  const dissolved = projectFolders.dissolveIfLonely(nested, 'kid', 1000);
  assert.deepEqual(dissolved.map(x => [x.id, x.projectIds]), [['top', ['a', 'b']]]);
  // Two projects left, pinned, or holding a subfolder: the folder stays.
  assert.equal(projectFolders.dissolveIfLonely([f('two', ['a', 'b'])], 'two').length, 1);
  assert.equal(projectFolders.dissolveIfLonely([f('pin', ['a'], { pinned: true, pinnedAt: 1 })], 'pin').length, 1);
  assert.equal(projectFolders.dissolveIfLonely(nested, 'top').length, 2);
  // An empty folder goes too; an unknown id changes nothing.
  assert.deepEqual(projectFolders.dissolveIfLonely([f('empty', [])], 'empty'), []);
  assert.equal(projectFolders.dissolveIfLonely([f('x', [])], 'nope').length, 1);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { repairGitConfigEnv } = require('../lib/git-env.ts');

test('missing values become empty strings and git works again', () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_CONFIG_/.test(k)));
  Object.assign(env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'credential.https://x.test/.helper', GIT_CONFIG_KEY_1: 'credential.https://x.test/.helper', GIT_CONFIG_VALUE_1: '!true' });
  assert.throws(() => execFileSync('git', ['config', '--get', 'user.name'], { env, stdio: 'pipe' }));
  assert.deepEqual(repairGitConfigEnv(env), { repaired: true, dropped: false, filled: 1 });
  assert.equal(env.GIT_CONFIG_VALUE_0, '');
  assert.equal(env.GIT_CONFIG_VALUE_1, '!true');
  assert.doesNotThrow(() => { try { execFileSync('git', ['config', '--get', 'user.name'], { env, stdio: 'pipe' }); } catch (e) { if (e.status !== 1) throw e; } });
});

test('a missing key or a bad count drops the whole set; a healthy set is untouched', () => {
  const noKey = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: '1', PATH: 'x' };
  assert.equal(repairGitConfigEnv(noKey).dropped, true);
  assert.deepEqual(Object.keys(noKey), ['PATH']);
  const bad = { GIT_CONFIG_COUNT: 'abc', GIT_CONFIG_KEY_0: 'a.b' };
  assert.equal(repairGitConfigEnv(bad).dropped, true);
  assert.deepEqual(Object.keys(bad), []);
  const ok = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: '1' };
  assert.deepEqual(repairGitConfigEnv(ok), { repaired: false, dropped: false });
  assert.deepEqual(repairGitConfigEnv({ PATH: 'x' }), { repaired: false, dropped: false });
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const gitTree = require('../lib/git-tree.ts');
const { SchedulerQueue } = require('../lib/scheduler-queue.ts');
const { ChatStore } = require('../lib/chat-store.ts');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function gitSync(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: gitTree.gitEnv(process.env, { readOnly: false }) }).trim();
}

function initFixtureRepo() {
  const dir = makeTempDir('clanker-tree-repo-');
  gitSync(dir, ['init', '-b', 'main']);
  gitSync(dir, ['config', 'user.name', 'Test Engineer']);
  gitSync(dir, ['config', 'user.email', 'test@example.com']);
  fs.writeFileSync(path.join(dir, 'part.scad'), 'cube(10);\n');
  gitSync(dir, ['add', '-A']);
  gitSync(dir, ['commit', '-m', 'Initial block']);

  gitSync(dir, ['checkout', '-b', 'feature-hole']);
  fs.writeFileSync(path.join(dir, 'part.scad'), 'difference() { cube(10); cylinder(r=2,h=12); }\n');
  gitSync(dir, ['add', '-A']);
  gitSync(dir, ['commit', '-m', 'Top hole concept']);

  gitSync(dir, ['checkout', 'main']);
  fs.writeFileSync(path.join(dir, 'README.md'), '# Enclosure\n');
  gitSync(dir, ['add', '-A']);
  gitSync(dir, ['commit', '-m', 'Add enclosure spec']);
  return dir;
}

test('computeLanes pins lane 0 to HEAD first-parent spine and opens/compacts side branch lanes', () => {
  const commits = [
    { sha: 'c4', parents: ['c3', 'c2'] }, // merge on main
    { sha: 'c3', parents: ['c1'] },       // main commit
    { sha: 'c2', parents: ['c1'] },       // feature branch commit
    { sha: 'c1', parents: [] },           // root
  ];
  const { rows, maxLane } = gitTree.computeLanes(commits, { headSha: 'c4' });
  assert.equal(rows[0].lane, 0, 'HEAD merge stays on lane 0');
  assert.equal(rows[1].lane, 0, 'first-parent chain stays on lane 0');
  assert.equal(rows[2].lane, 1, 'side branch occupies lane 1');
  assert.equal(rows[3].lane, 0, 'root converges back to lane 0');
  assert.equal(maxLane, 1);
  assert.ok(rows[0].outEdges.some((e) => e.fromLane === 0 && e.toLane === 1), 'merge draws curve from lane 0 to lane 1');
  assert.ok(rows[2].outEdges.some((e) => e.fromLane === 1 && e.toLane === 0), 'side branch curves back into root on lane 0');
});

test('loadTree, getCommitChanges, createBranch, createCommit, checkoutBranch, mergeBranch sync with vscode.git', async () => {
  const repo = initFixtureRepo();
  let statusRefreshes = 0;
  const fakeVscode = {
    Uri: { file: (p) => ({ fsPath: p }) },
    extensions: {
      getExtension: (id) => (id === 'vscode.git' ? {
        isActive: true,
        exports: {
          getAPI: () => ({
            repositories: [{
              rootUri: { fsPath: repo },
              status: async () => { statusRefreshes++; },
            }],
          }),
        },
      } : null),
    },
  };

  try {
    // Dirty working copy shows up cleanly in loadTree
    fs.writeFileSync(path.join(repo, 'notes.txt'), 'draft\n');
    const tree = await gitTree.loadTree({
      workspaceDir: repo,
      chats: [{ id: 'c1', title: 'Main chat', gitBranch: 'main', gitCommit: null, updatedAt: new Date().toISOString() }],
      currentChatId: 'c1',
    });
    assert.equal(tree.mode, 'git');
    assert.equal(tree.headBranch, 'main');
    assert.equal(tree.commits.length, 3);
    assert.equal(tree.dirtyFiles.length, 1);
    assert.equal(tree.dirtyFiles[0].path, 'notes.txt');
    assert.ok(tree.branches.some((b) => b.name === 'feature-hole'));

    // Lazy commit changes
    const changes = await gitTree.getCommitChanges(repo, tree.headSha);
    assert.ok(changes.some((f) => f.path === 'README.md' && f.status === 'A'));

    // Commit ("create version") refreshes vscode.git
    const committed = await gitTree.createCommit(fakeVscode, repo, { message: 'Save draft notes', stageAll: true });
    assert.ok(committed.sha && committed.sha !== tree.headSha);
    assert.ok(statusRefreshes >= 1);

    // Create branch + switch + merge
    await gitTree.createBranch(fakeVscode, repo, { name: 'eco-24', startPoint: 'HEAD', checkout: true });
    assert.equal((await gitTree.readHead(repo)).branch, 'eco-24');
    fs.writeFileSync(path.join(repo, 'eco.txt'), 'ok\n');
    await gitTree.createCommit(fakeVscode, repo, { message: 'ECO-24 tweak', stageAll: true });

    await gitTree.checkoutBranch(fakeVscode, repo, { branch: 'main' });
    assert.equal((await gitTree.readHead(repo)).branch, 'main');
    const merged = await gitTree.mergeBranch(fakeVscode, repo, { branch: 'eco-24' });
    assert.equal(merged.ok, true);
    assert.ok(fs.existsSync(path.join(repo, 'eco.txt')));
    assert.ok(statusRefreshes >= 4, 'every write refreshes VS Code Source Control');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('loadTree returns chats-only mode for a non-Git project directory', async () => {
  const dir = makeTempDir('clanker-nongit-');
  try {
    const tree = await gitTree.loadTree({
      workspaceDir: dir,
      chats: [
        { id: 'root', title: 'Original chat', updatedAt: '2026-12-01T10:00:00Z' },
        { id: 'fork1', title: 'Forked branch', forkedFrom: 'root', forkedAtIndex: 2, updatedAt: '2026-12-01T10:05:00Z' },
      ],
      currentChatId: 'fork1',
    });
    assert.equal(tree.mode, 'chats-only');
    assert.equal(tree.commits.length, 0);
    assert.equal(tree.chats.length, 2);
    assert.equal(tree.chats[1].forkedFrom, 'root');
    assert.equal(tree.chats[1].forkedAtIndex, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadTree flags merged secondary worktrees while leaving fresh and unmerged worktrees active', async () => {
  const root = makeTempDir('clanker-wt-merged-');
  const repo = path.join(root, 'repo');
  const wtMerged = path.join(root, 'wt-merged');
  const wtActive = path.join(root, 'wt-active');
  const wtFresh = path.join(root, 'wt-fresh');
  fs.mkdirSync(repo, { recursive: true });
  const git = (cwd, args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString('utf8');
  try {
    git(repo, ['init', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
    git(repo, ['add', 'base.txt']);
    git(repo, ['commit', '-m', 'Initial commit']);

    // Create a feature branch in a worktree, commit, merge it into main, then advance main.
    git(repo, ['worktree', 'add', '-b', 'feat-merged', wtMerged]);
    fs.writeFileSync(path.join(wtMerged, 'merged.txt'), 'done\n');
    git(wtMerged, ['add', 'merged.txt']);
    git(wtMerged, ['commit', '-m', 'Merged feature']);
    git(repo, ['merge', '--no-ff', 'feat-merged', '-m', 'Merge feat-merged']);
    fs.writeFileSync(path.join(repo, 'after.txt'), 'after\n');
    git(repo, ['add', 'after.txt']);
    git(repo, ['commit', '-m', 'Post-merge commit']);

    // Create an unmerged active worktree with its own commit.
    git(repo, ['worktree', 'add', '-b', 'feat-active', wtActive]);
    fs.writeFileSync(path.join(wtActive, 'wip.txt'), 'wip\n');
    git(wtActive, ['add', 'wip.txt']);
    git(wtActive, ['commit', '-m', 'Active feature']);

    // Create a fresh worktree sitting at main's tip (not yet committed).
    git(repo, ['worktree', 'add', '-b', 'feat-fresh', wtFresh]);

    const tree = await gitTree.loadTree({ workspaceDir: repo });
    const byBranch = new Map(tree.worktrees.map((w) => [w.branch, w]));
    assert.equal(byBranch.get('feat-merged')?.merged, true);
    assert.equal(byBranch.get('feat-merged')?.mergedInto, 'main');
    assert.equal(byBranch.get('feat-merged')?.dirtyCount, 0);
    assert.equal(byBranch.get('feat-active')?.merged, false);
    assert.equal(byBranch.get('feat-active')?.mergedInto, null);
    assert.equal(byBranch.get('feat-fresh')?.merged, false, 'fresh worktree at main HEAD must not be labeled merged');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ChatStore summary index preserves fork and git provenance metadata', () => {
  const dir = makeTempDir('clanker-store-prov-');
  try {
    const store = new ChatStore(dir);
    const saved = store.save({
      ...store.create(),
      title: 'Forked design',
      forkedFrom: 'parent-123',
      forkedAtIndex: 4,
      forkedAtCommit: 'abcdef1234567890',
      gitBranch: 'clanker/design',
      gitCommit: 'abcdef1234567890',
      worktree: { path: '/tmp/wt', branch: 'clanker/design' },
      messages: [{ role: 'user', text: 'hello' }],
    });
    const list = store.list();
    const entry = list.find((s) => s.id === saved.id);
    assert.equal(entry.forkedFrom, 'parent-123');
    assert.equal(entry.forkedAtIndex, 4);
    assert.equal(entry.forkedAtCommit, 'abcdef1234567890');
    assert.equal(entry.gitBranch, 'clanker/design');
    assert.equal(entry.worktreeBranch, 'clanker/design');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SchedulerQueue.retargetChat moves one-shot pending prompts while keeping recurring loops and quota-reset continuations', async () => {
  const dir = makeTempDir('clanker-sched-retarget-');
  try {
    const queue = new SchedulerQueue({ workspaceDir: dir, sessionDir: dir });
    const future = new Date(Date.now() + 3600e3).toISOString();
    const oneShot = await queue.enqueue({ chatId: 'old-chat', model: 'claude', prompt: 'Run audit after revert', dispatchTrigger: 'fixed-time', dispatchTime: future });
    const quotaCont = await queue.enqueue({ chatId: 'old-chat', model: 'claude', prompt: 'continue', dispatchTrigger: 'quota-reset' });
    const recurring = await queue.enqueue({ chatId: 'old-chat', model: 'claude', prompt: 'Check CI', dispatchTrigger: 'fixed-time', dispatchTime: future, recurrence: { everyMinutes: 30, maxRuns: 5 } });

    const res = await queue.retargetChat('old-chat', 'new-fork');
    assert.deepEqual(res.movedIds, [oneShot.id]);
    assert.equal(res.keptRecurring, 1);

    const all = await queue.getQueue();
    assert.equal(all.find((t) => t.id === oneShot.id).chatId, 'new-fork');
    assert.equal(all.find((t) => t.id === quotaCont.id).chatId, 'old-chat');
    assert.equal(all.find((t) => t.id === recurring.id).chatId, 'old-chat');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

})();
