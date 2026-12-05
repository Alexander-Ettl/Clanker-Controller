'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FeedbackService, scrub, cleanReport, buildBody, newIssueUrl, parseIssueNumber, stageFiles, MARKER, REPO } = require('../lib/feedback.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-feedback-'));

test('scrub removes tokens, e-mail addresses and the home folder', () => {
  const text = scrub(`token ghp_${'a'.repeat(30)} and sk-${'b'.repeat(30)} Authorization: Bearer abcdefghijklmnop mail me@example.com at ${os.homedir()}/project api_key=hunter2hunter2`);
  assert.doesNotMatch(text, /ghp_|sk-b|abcdefghijklmnop|me@example|hunter2/);
  assert.match(text, /~\/project/);
});

test('cleanReport requires a title and some detail, and trims the rest', () => {
  assert.throws(() => cleanReport({ title: '  ', description: 'long enough text here' }), /title/);
  assert.throws(() => cleanReport({ title: 'x', description: 'short' }), /more/);
  const report = cleanReport({ type: 'feature', title: `  a${' '.repeat(5)}b `, description: 'x'.repeat(9000) });
  assert.equal(report.type, 'feature');
  assert.equal(report.title, 'a b');
  assert.equal(report.description.length, 8000);
  assert.equal(cleanReport({ type: 'nonsense', title: 't', description: 'long enough text' }).type, 'bug');
});

test('buildBody carries the marker the triage workflow and the sync both read, and scrubs the text', () => {
  const body = buildBody({ id: 'abc123', type: 'bug', description: `see ghp_${'z'.repeat(30)}`, diagnostics: 'Clanker 1', files: ['a.png'] });
  assert.match(body, MARKER);
  assert.equal(body.match(MARKER)[1], 'abc123');
  assert.doesNotMatch(body, /ghp_/);
  assert.match(body, /<details>/);
  assert.match(body, /`a\.png`/);
});

test('newIssueUrl fits the limit, keeps the marker and says when the text was cut', () => {
  const small = newIssueUrl({ title: 'T', body: 'hello <!-- clanker-report:x1 type:bug -->', type: 'bug' });
  assert.equal(small.cut, false);
  assert.match(small.url, /^https:\/\/github\.com\/Alexander-Ettl\/Clanker-Controller\/issues\/new\?template=bug_report\.md/);
  const body = `${'long text '.repeat(1500)}\n<!-- clanker-report:x2 type:feature -->`;
  const long = newIssueUrl({ title: 'T', body, type: 'feature' });
  assert.equal(long.cut, true);
  assert.ok(long.url.length <= 7000);
  assert.match(decodeURIComponent(long.url.replace(/\+/g, ' ')), /clanker-report:x2 type:feature/);
  assert.match(long.url, /feature_request\.md/);
});

test('parseIssueNumber accepts this repository\'s links and bare numbers only', () => {
  assert.equal(parseIssueNumber(`https://github.com/${REPO}/issues/42`), 42);
  assert.equal(parseIssueNumber('#7'), 7);
  assert.equal(parseIssueNumber('https://github.com/someone/else/issues/9'), null);
  assert.equal(parseIssueNumber('hello'), null);
});

test('cleanReport scrubs secrets out of the title too', () => {
  const clean = cleanReport({ title: `crash with ghp_${'a'.repeat(30)} for me@example.com`, description: 'long enough description' });
  assert.ok(!/ghp_|@example/.test(clean.title));
});

test('stageFiles keeps real files, drops oversized or empty ones and unsafe names', () => {
  const root = tmp();
  const { dir, names } = stageFiles(root, 'r1', [
    { name: '../../evil.png', data: Buffer.from('x').toString('base64') },
    { name: 'empty.txt', data: '' },
    { name: 'a.png', data: Buffer.from('abc').toString('base64') },
    { name: 'a.png', data: Buffer.from('def').toString('base64') },
    { name: '..', data: Buffer.from('x').toString('base64') },
  ]);
  assert.deepEqual(names, ['evil.png', 'a.png', '2-a.png', 'file']);
  assert.ok(fs.existsSync(path.join(dir, 'evil.png')));
  assert.ok(!fs.existsSync(path.join(root, '..', 'evil.png')));
});

function service({ gh = true, issues = {}, search = null, comments = {} } = {}) {
  const calls = { exec: [], opened: [], copied: [], revealed: [], fetched: [] };
  const execImpl = (file, args, options, callback) => {
    calls.exec.push({ file, args });
    const child = { stdin: { end: (input) => { child.input = input; setImmediate(() => answer(child)); } } };
    const answer = (self) => {
      if (!gh) return callback(Object.assign(new Error('gh missing'), { code: 'ENOENT' }));
      if (args[1] === 'user') return callback(null, 'octocat\n', '');
      if (args.includes('POST')) return callback(null, JSON.stringify({ number: 77, html_url: `https://github.com/${REPO}/issues/77` }), '');
      callback(null, '{}', '');
    };
    if (args.includes('--input')) return child;
    setImmediate(() => answer(child));
    return child;
  };
  const fetchImpl = async (url) => {
    calls.fetched.push(url);
    if (url.includes('/search/issues')) return { ok: true, status: 200, json: async () => ({ items: search ? [search] : [] }) };
    const commentIssue = new URL(url).pathname.match(/\/issues\/(\d+)\/comments$/);
    if (commentIssue) return { ok: true, status: 200, json: async () => comments[commentIssue[1]] || [] };
    const number = Number(url.split('/').pop());
    return issues[number] ? { ok: true, status: 200, json: async () => issues[number] } : { ok: false, status: 404, json: async () => ({}) };
  };
  const svc = new FeedbackService({
    dir: tmp(), execImpl, fetchImpl, log: () => {},
    host: { openExternal: async (url) => calls.opened.push(url), copy: async (text) => calls.copied.push(text), reveal: async (file) => calls.revealed.push(file), changed: () => calls.changed = true },
    context: () => ({ version: '9.9.9', editor: 'Code 1.0', theme: 'dark' }),
  });
  return { svc, calls };
}

const input = { type: 'bug', title: 'Chat freezes', description: 'It freezes when I attach a PDF.', diagnostics: true };

test('only replies from other people announce unread feedback, and opening marks them seen', async t => {
  const updated = '2026-12-04T15:00:00Z';
  const { svc, calls } = service({
    issues: { 77: { number: 77, state: 'open', comments: 3, updated_at: updated, user: { login: 'author' } } },
    comments: { 77: [
      { id: 21, user: { login: 'author', type: 'User' } },
      { id: 22, user: { login: 'maintainer', type: 'User' } },
      { id: 23, user: { login: 'ci', type: 'Bot' } },
    ] },
  });
  t.after(() => fs.rmSync(svc.dir, { recursive: true, force: true }));
  svc.store.put({ id: 'my-report', number: 77 });
  const [report] = await svc.refresh();
  assert.equal(report.lastReplyId, 22);
  assert.equal(report.repliesCheckedAt, updated);
  assert.equal(calls.changed, true);
  calls.changed = false;
  await svc.refresh();
  assert.equal(calls.changed, false);
  assert.equal(calls.fetched.filter(url => url.includes('/comments?')).length, 1);
  svc.markRepliesSeen(report.id);
  assert.equal(svc.store.list()[0].seenReplyId, 22);
  assert.equal(calls.changed, true);
});

test('with the GitHub CLI signed in and no files, the issue is created directly and tracked', async () => {
  const { svc, calls } = service();
  const result = await svc.submit(input, [{ source: 'webview', message: 'boom' }]);
  assert.equal(result.mode, 'cli');
  assert.equal(result.report.number, 77);
  assert.equal(calls.opened.length, 0);
  const post = calls.exec.find(call => call.args.includes('POST'));
  assert.deepEqual(post.args.slice(0, 2), ['api', `repos/${REPO}/issues`]);
  assert.equal(svc.store.list()[0].state, 'open');
});

test('without the CLI the browser opens with the text filled in, and the report waits to be linked', async () => {
  const { svc, calls } = service({ gh: false });
  const result = await svc.submit(input);
  assert.equal(result.mode, 'browser');
  assert.equal(calls.opened.length, 1);
  assert.match(decodeURIComponent(calls.opened[0].replace(/\+/g, ' ')), /Chat freezes/);
  assert.equal(svc.store.list()[0].state, 'pending');
  svc.dispose();
});

test('files always go through the browser, staged in a folder that is revealed', async () => {
  const { svc, calls } = service();
  const result = await svc.submit({ ...input, files: [{ name: 'shot.png', data: Buffer.from('png').toString('base64') }] });
  assert.equal(result.mode, 'browser');
  assert.equal(calls.revealed.length, 1);
  assert.ok(fs.existsSync(calls.revealed[0]));
  assert.match(decodeURIComponent(calls.opened[0].replace(/\+/g, ' ')), /shot\.png/);
  svc.dispose();
});

test('a browser submission is found by its marker and then followed', async () => {
  const { svc } = service({ gh: false, search: { number: 5, html_url: `https://github.com/${REPO}/issues/5`, state: 'open', comments: 0, labels: [{ name: 'bug' }] } });
  const { report } = await svc.submit(input);
  svc.dispose();
  await svc.refresh();
  const stored = svc.store.list().find(item => item.id === report.id);
  assert.equal(stored.number, 5);
  assert.deepEqual(stored.labels, ['bug']);
});

test('refresh picks up closing and deletion on GitHub', async () => {
  const { svc } = service({ issues: { 77: { number: 77, html_url: 'u', state: 'closed', state_reason: 'completed', comments: 3, labels: [] } } });
  await svc.submit(input);
  await svc.refresh();
  assert.equal(svc.store.list()[0].state, 'closed');
  assert.equal(svc.store.list()[0].comments, 3);
  const second = service();
  await second.svc.submit(input);
  await second.svc.refresh();
  assert.equal(second.svc.store.list()[0].state, 'gone');
});

test('edit and withdraw use the CLI; without it they open the issue', async () => {
  const { svc, calls } = service();
  const { report } = await svc.submit(input);
  const edited = await svc.edit(report.id, { title: 'New title', description: 'A new description of it.', diagnostics: false });
  assert.equal(edited.mode, 'cli');
  assert.equal(edited.report.title, 'New title');
  assert.ok(calls.exec.some(call => call.args.includes('PATCH')));
  const withdrawn = await svc.withdraw(report.id);
  assert.equal(withdrawn.report.state, 'closed');
  const offline = service({ gh: false });
  offline.svc.store.put({ id: 'x', type: 'bug', title: 't', number: 4, url: 'https://github.com/a/b/issues/4', created: Date.now(), state: 'open' });
  assert.equal((await offline.svc.withdraw('x')).mode, 'browser');
  assert.deepEqual(offline.calls.opened, ['https://github.com/a/b/issues/4']);
});

test('link adopts an issue by URL and refuses strangers', async () => {
  const { svc } = service({ gh: false, issues: { 12: { number: 12, html_url: 'u', state: 'open', comments: 0, labels: [] } } });
  const { report } = await svc.submit(input);
  svc.dispose();
  assert.equal((await svc.link(report.id, `https://github.com/${REPO}/issues/12`)).number, 12);
  await assert.rejects(() => svc.link(report.id, 'https://example.com/1'), /link/);
  await assert.rejects(() => svc.link(report.id, `#999`), /does not know/);
});

test('diagnostics never include the home folder or secrets', async () => {
  const { svc } = service();
  const text = svc.diagnostics([{ source: 'x', message: `failed in ${os.homedir()}/a with ghp_${'q'.repeat(30)}` }]);
  assert.doesNotMatch(text, /ghp_/);
  assert.ok(!text.includes(os.homedir()));
  assert.match(text, /Clanker Controller 9\.9\.9/);
});
