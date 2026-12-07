'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { buildShare, completedTurns, parseShare, shareMarkdown, forkMessages } = require('../lib/chat-share');
const { scrub, redactPersonalData } = require('../lib/share-redact');

const secret = '-----BEGIN PRIVATE KEY-----\nfixture-key\n-----END PRIVATE KEY-----';
const sample = [
  { role: 'user', text: 'Send the report to alyssa@acme-corp.com.' },
  { role: 'assistant', text: 'The service uses postgresql://alex:examplepass@db.local/report.' },
  { role: 'tool', event: { name: 'Search', output: 'AKIAABCDEFGHIJKLMNOP' }, done: true },
  { role: 'thought', text: 'Look for the release notes.', done: true },
  { role: 'user', text: 'Waiting on an answer' },
  { role: 'assistant', text: 'What version?' },
  { role: 'tool', event: { type: 'question_required', deferred: true } },
  { role: 'user', text: 'Still running' },
  { role: 'assistant', text: 'Partial response', inProgress: true },
];

test('the shared scrubber removes multiline keys, JWTs, AWS IDs and connection credentials', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.fixtureSig';
  const original = [secret, jwt, 'AKIAABCDEFGHIJKLMNOP', 'STAGING_PASSWORD="example pass";Database=demo', 'postgres://name:password@db.internal/app'].join('\n');
  const redacted = scrub(original);
  for (const value of ['fixture-key', jwt, 'AKIAABCDEFGHIJKLMNOP', 'example pass', 'name:password']) assert.ok(!redacted.includes(value));
  const result = redactPersonalData(new Map([['src/config.js', original]]));
  assert.equal(result.counts.secret, 5);
  assert.equal(result.contents.get('src/config.js').split('\n').length, original.split('\n').length);
});

test('share includes only selected completed turns and explicitly enabled, scrubbed details', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-share-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const files = path.join(dir, 'attachments');
  await fs.mkdir(files);
  const local = path.join(files, '123_report.txt');
  const outside = path.join(dir, 'secret.txt');
  const binary = path.join(files, 'photo.png');
  await Promise.all([fs.writeFile(local, secret), fs.writeFile(outside, 'outside'), fs.writeFile(binary, 'image')]);
  const chat = { title: 'Send release notes', messages: sample.map((row, i) => i ? row : { ...row, attachments: [local, outside, binary] }), sessions: { codex: { id: 'hidden' } } };
  assert.deepEqual([...completedTurns(chat.messages).keys()], [0]);
  const { bundle } = await buildShare(chat, [0, 4, 7], {}, { workspaceDir: dir, attachmentsDir: files });
  assert.deepEqual(bundle.turns[0].map(row => row.role), ['user', 'assistant']);
  assert.match(bundle.turns[0][0].text, /\[email\]/);
  assert.match(bundle.turns[0][1].text, /postgresql:\/\/\[secret\]@db.local/);
  const enriched = await buildShare(chat, [0], { tools: true, thoughts: true, attachments: true }, { workspaceDir: dir, attachmentsDir: files });
  assert.equal(enriched.omittedAttachments, 2);
  assert.deepEqual(enriched.bundle.turns[0].map(row => row.role), ['user', 'attachment', 'assistant', 'tool', 'thought']);
  const serialized = JSON.stringify(enriched.bundle);
  for (const value of ['fixture-key', 'outside', 'photo.png', 'hidden', dir]) assert.ok(!serialized.includes(value));
  const imported = parseShare(serialized);
  assert.deepEqual(imported.turns, enriched.bundle.turns);
  assert.match(shareMarkdown(imported), /    \[secret\]/);
  assert.deepEqual(forkMessages(imported).map(({ role, importedShare }) => [role, importedShare]), [['user', true], ['assistant', true]]);
  assert.throws(() => parseShare(serialized.replace('"version":1', '"version":2')), /unsupported/);
  assert.equal(parseShare('![no request](https://example.com/image)', { markdown: true }).turns[0][0].role, 'assistant');
  await assert.rejects(() => buildShare(chat, [4, 7], {}, {}), /completed turn/);
});

test('host exports the reviewed snapshot only, rechecks project privacy, and forks a read-only import explicitly', async t => {
  const originalLoad = Module._load;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-share-host-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'chat.clanker-share');
  const uri = { fsPath: file, scheme: 'file' };
  let clipboard;
  let privateProject = false;
  const vscode = {
    Uri: { file: () => uri },
    env: { language: 'en', clipboard: { writeText: async value => { clipboard = value; } } },
    window: { showSaveDialog: async () => uri, showOpenDialog: async () => [uri] },
  };
  require('./model-fixture').seedModels();
  Module._load = function (request, ...rest) {
    return request === 'vscode' ? vscode : originalLoad.call(this, request, ...rest);
  };
  let Host;
  try { ({ ChatWindowHost: Host } = require('../extension')); }
  finally { Module._load = originalLoad; }
  const chat = { id: 'original', projectId: 'p1', title: 'Share test', messages: sample.map(row => ({ ...row })) };
  const chatStore = { loadAsync: async () => chat, create: () => ({ id: 'fork' }), save: value => { saved.push(value); return value; } };
  const saved = [];
  const opened = [];
  const posted = [];
  const manager = { runs: new Map(), deps: { workspaceDir: dir, routing: { getConfig: () => ({ never_send: privateProject ? ['p1'] : [] }) } }, open: id => opened.push(id) };
  const host = Object.assign(Object.create(Host.prototype), {
    webviewReady: true, run: { chat }, deps: { chatWindowManager: manager, chatStore },
    panel: { reveal() {}, webview: { postMessage: message => posted.push(message) } },
  });
  const action = (name, args = {}) => host.handleChatShare({ action: name, id: chat.id, ...args });
  await action('review', { turns: [0] });
  const token = posted.at(-1).token;
  assert.ok(token);
  chat.messages[0].text = 'Unreviewed edit';
  await action('save', { token: 'forged' });
  assert.equal(posted.at(-1).state, 'error');
  privateProject = true;
  await action('copy', { token });
  assert.match(posted.at(-1).text, /private project/);
  assert.equal(clipboard, undefined);
  privateProject = false;
  await action('copy', { token });
  assert.match(clipboard, /Send the report/);
  assert.doesNotMatch(clipboard, /Unreviewed edit/);
  await action('save', { token });
  await action('import');
  assert.equal(posted.at(-1).state, 'imported');
  assert.equal(saved.length, 0);
  await action('fork', { token: posted.at(-1).token });
  assert.equal(saved.length, 1);
  assert.deepEqual(opened, ['fork']);
  assert.equal(saved[0].messages[0].importedShare, true);
});
