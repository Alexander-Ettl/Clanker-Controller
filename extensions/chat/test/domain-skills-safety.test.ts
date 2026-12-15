'use strict';

// === Consolidated from feedback.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FeedbackService, scrub, cleanReport, buildBody, newIssueUrl, parseIssueNumber, stageFiles, MARKER, REPO } = require('../lib/feedback.ts');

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

})();

// === Consolidated from skill-files.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readSkillEntry } = require('../lib/skill-files.ts');

function fixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skill-files-'));
  const dir = path.join(tmp, 'demo');
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: demo\n---\n# Demo\n');
  fs.writeFileSync(path.join(dir, 'zeta.py'), 'print(1)\n');
  fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([1, 0, 2, 0]));
  fs.writeFileSync(path.join(dir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  fs.writeFileSync(path.join(dir, 'references', 'a.md'), 'A');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'top secret');
  return { tmp, file: path.join(dir, 'SKILL.md'), dir };
}

test('lists a skill folder with SKILL.md first, then folders, then files', () => {
  const { tmp, file } = fixture();
  try {
    const result = readSkillEntry(file, '');
    assert.equal(result.kind, 'dir');
    assert.deepEqual(result.entries.map((e) => e.name), ['SKILL.md', 'references', 'blob.bin', 'logo.svg', 'zeta.py']);
    assert.equal(result.entries[1].count, 1);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('reads text, image and binary files', () => {
  const { tmp, file } = fixture();
  try {
    assert.deepEqual({ ...readSkillEntry(file, 'zeta.py') }, { kind: 'file', mode: 'text', size: 9, text: 'print(1)\n', truncated: false });
    assert.match(readSkillEntry(file, 'logo.svg').dataUri, /^data:image\/svg\+xml;base64,/);
    assert.equal(readSkillEntry(file, 'blob.bin').mode, 'binary');
    assert.equal(readSkillEntry(file, 'references').entries[0].name, 'a.md');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('refuses paths that leave the skill folder, including through symlinks', () => {
  const { tmp, file, dir } = fixture();
  try {
    for (const rel of ['../secret.txt', 'references/../../secret.txt', '/etc/passwd', '..']) {
      assert.ok(readSkillEntry(file, rel).error, rel);
    }
    try { fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(dir, 'link.txt')); } catch { return; }
    assert.ok(readSkillEntry(file, 'link.txt').error);
    assert.ok(!readSkillEntry(file, '').entries.some((e) => e.name === 'link.txt'));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('reports a missing file and a missing skill folder', () => {
  const { tmp, file } = fixture();
  try {
    assert.ok(readSkillEntry(file, 'nope.md').error);
    assert.ok(readSkillEntry(path.join(tmp, 'gone', 'SKILL.md'), '').error);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

})();

// === Consolidated from skill-import.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseImport, previewImport, readSharedSkill, discoverOnline, repoStats } = require('../lib/skill-import.ts');
const { discoverSkills } = require('../lib/skills-catalog.ts');

const sha = 'a'.repeat(40);
const source = 'https://skills.sh/sample/skills/review-code';
const manifest = '---\nname: review-code\ndescription: Check readability.\n---\nRead the notes.';
const makeEntry = (file, text) => ({
  type: 'blob', mode: '100644', path: `skills/review/${file}`, size: Buffer.byteLength(text),
  sha: createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex'),
});

function fixture({ corrupt = false, extra = [] } = {}) {
  const tree = [makeEntry('SKILL.md', manifest), makeEntry('notes.md', 'Review checklist'), ...extra];
  return async input => {
    const url = new URL(input);
    if (url.pathname.endsWith('/commits/main') || url.pathname.endsWith(`/commits/${sha}`)) return Response.json({ sha });
    if (url.pathname.endsWith('/skills') && url.hostname === 'api.github.com') return Response.json({ default_branch: 'main' });
    if (url.pathname.endsWith(`/git/trees/${sha}`)) return Response.json({ tree });
    if (url.pathname.endsWith('/SKILL.md')) return new Response(manifest);
    if (url.pathname.endsWith('/notes.md')) return new Response(corrupt ? 'Different text!!' : 'Review checklist');
    throw Error(`Unexpected fixture URL: ${url}`);
  };
}

test('interprets source links and install commands without accepting shell syntax', () => {
  assert.deepEqual(parseImport('npx -y skills add sample/skills --skill review-code -g'), { owner: 'sample', repo: 'skills', skill: 'review-code' });
  assert.deepEqual(parseImport(source), { owner: 'sample', repo: 'skills', skill: 'review-code' });
  for (const invalid of ['npx skills add sample/skills; rm -rf ~', 'https://evil.example/x/y', 'https://github.com/x/y/tree/main/..', 'npx skills add sample/skills --agent all']) assert.throws(() => parseImport(invalid));
});

test('preview resolves catalog names and installs one shared copy without overwriting existing skills', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-skill-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const plan = await previewImport(source, { home, env: {}, fetchImpl: fixture() });
  const uri = { path: '/skills/import', query: `source=${Buffer.from(plan.review.source).toString('base64url')}` };
  const pinned = readSharedSkill(uri);
  assert.equal(pinned, `https://github.com/sample/skills/blob/${sha}/skills/review/SKILL.md`);
  assert.deepEqual((await previewImport(pinned, { home, env: {}, fetchImpl: fixture() })).review, plan.review);
  assert.deepEqual(plan.review.files, ['SKILL.md', 'notes.md']);
  await assert.rejects(fs.stat(plan.review.canonical), { code: 'ENOENT' });
  await plan.install();
  await fs.writeFile(path.join(plan.review.canonical, 'notes.md'), 'Updated');
  for (const destination of plan.review.destinations) assert.equal(await fs.readFile(path.join(destination.path, 'notes.md'), 'utf8'), 'Updated');
  assert.equal(discoverSkills({ home, env: {}, bundledDir: '' }).skills.find(skill => skill.name === 'review-code').providers.length, 5);
  await assert.rejects(plan.install(), /already exists/);
});

test('shared skill links accept only exact GitHub SKILL.md permalinks', () => {
  const parse = (input) => readSharedSkill({ path: '/skills/import', query: `source=${Buffer.from(input).toString('base64url')}` });
  assert.equal(parse(`https://github.com/sample/skills/blob/${sha}/a%20b/SKILL.md`), `https://github.com/sample/skills/blob/${sha}/a%20b/SKILL.md`);
  for (const input of [
    'https://github.com/sample/skills/blob/main/SKILL.md',
    `https://github.com/sample/skills/tree/${sha}/skills/review`,
    `https://other.example/sample/skills/blob/${sha}/SKILL.md`,
    `https://github.com/sample/skills/blob/${sha}/%2e%2e/SKILL.md`,
    'npx skills add sample/skills',
  ]) assert.equal(parse(input), null);
});

test('rejects unsafe entries and hash changes before writing anything', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-skill-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  for (const item of [makeEntry('../out.md', 'x'), { ...makeEntry('link', 'x'), mode: '120000' }, makeEntry('NOTES.md', 'x')]) {
    await assert.rejects(previewImport(source, { home, env: {}, fetchImpl: fixture({ extra: [item] }) }), /unsupported|conflicting/);
  }
  const plan = await previewImport(source, { home, env: {}, fetchImpl: fixture({ corrupt: true }) });
  await assert.rejects(plan.install(), /differs/);
  assert.deepEqual(await fs.readdir(home), []);
});

test('discovery keeps install counts, trends and the official mark, and browses a ranking when no query is given', async () => {
  const urls = [];
  const fetchImpl = async url => {
    urls.push(String(url));
    return Response.json({ hasMore: true, skills: [
      { source: 'a/b', skillId: 'one', name: 'one', installs: 5000, weeklyInstalls: [1, 2, 3, 4, 5, 6, 7, 8, 9], isOfficial: true },
      { source: 'a/b', skillId: 'two', name: 'two', installs: -4, weeklyInstalls: ['x', 2] },
      { source: '../evil', skillId: 'bad', installs: 9 },
      { source: 'c/d', skillId: 'three', change: 124 },
    ] });
  };
  const ranking = await discoverOnline({ list: 'trending', page: 2 }, fetchImpl);
  assert.equal(urls[0], 'https://skills.sh/api/skills/trending/2');
  assert.equal(ranking.hasMore, true);
  assert.deepEqual(ranking.skills.map(item => item.name), ['one', 'two', 'three']);
  assert.deepEqual(ranking.skills[0], { name: 'one', repo: 'a/b', source: 'https://skills.sh/a/b/one', installs: 5000, weekly: [2, 3, 4, 5, 6, 7, 8, 9], official: true });
  assert.equal(ranking.skills[1].installs, undefined);
  assert.equal(ranking.skills[1].weekly, undefined);
  assert.equal(ranking.skills[2].today, 124);
  const search = await discoverOnline({ query: 'pdf' }, fetchImpl);
  assert.match(urls[1], /^https:\/\/skills\.sh\/api\/search\?q=pdf&limit=100$/);
  assert.equal(search.hasMore, false, 'search results are one page');
});

test('repository stats are cached, skip unsafe names and stop at the first rate limit', async () => {
  let calls = 0;
  const fetchImpl = async url => {
    calls++;
    if (String(url).endsWith('/limited/repo')) return new Response('', { status: 403 });
    return Response.json({ stargazers_count: 42, forks_count: 3, pushed_at: '2026-12-01T00:00:00Z', license: { spdx_id: 'MIT' }, archived: false });
  };
  const first = await repoStats(['stat-owner/stat-repo', '../x/y', 'a/b/c'], { fetchImpl, env: {} });
  assert.deepEqual(first.stats['stat-owner/stat-repo'], { stars: 42, forks: 3, pushed: '2026-12-01T00:00:00Z', license: 'MIT', archived: undefined });
  assert.equal(calls, 1);
  assert.equal(first.limited, false);
  await repoStats(['stat-owner/stat-repo'], { fetchImpl, env: {} });
  assert.equal(calls, 1, 'a second request is served from the cache');
  const limited = await repoStats(['limited/repo'], { fetchImpl, env: {} });
  assert.equal(limited.limited, true);
  assert.deepEqual(limited.stats, {});
});

})();

// === Consolidated from skill-matcher.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { Router } = require('../lib/routing.ts');
const {
  normalizeSkillPrefs,
  isSkillAutoExcludedByDefault,
  isSkillAutoEnabled,
} = require('../lib/skill-prefs.ts');
const { reconcileSkillPins } = require('../lib/composer-layout.ts');
const {
  LIMITS,
  shouldMatchSkills,
  eligibleSkills,
  buildSkillQuestion,
  alreadyUsedSkillsInSession,
  readSkillChoice,
  decideSkill,
  resolvePiggybackedSkill,
  matchSkillStandalone,
} = require('../lib/skill-matcher.ts');

const SAMPLE_SKILLS = [
  { name: '2d-visual-design', description: 'Design, refine, and visually verify 2D layouts for apps, websites, slides, and diagrams.', origin: 'global' },
  { name: 'solidcraft-modeling', description: 'Build a new 3D solid part, enclosure, bracket, plate, or flange in SolidCraft CAD.', origin: 'global' },
  { name: 'council', description: 'Convene independent Claude, Codex and Gemini reviewers for a council decision.', origin: 'global' },
  { name: 'claude-config-sync', description: 'Cross-platform developer environment syncer and doctor.', origin: 'global' },
  { name: 'custom-no-auto', description: 'Manual-only workflow.', disableModelInvocation: true, origin: 'workspace' },
  { name: 'empty-desc', description: '', origin: 'global' },
];

test('default auto-exclusion rules and explicit user overrides', () => {
  assert.equal(isSkillAutoExcludedByDefault(SAMPLE_SKILLS[0]), false);
  assert.equal(isSkillAutoExcludedByDefault(SAMPLE_SKILLS[1]), false);
  assert.equal(isSkillAutoExcludedByDefault(SAMPLE_SKILLS[2]), true, 'council is excluded by default');
  assert.equal(isSkillAutoExcludedByDefault(SAMPLE_SKILLS[3]), true, 'claude-config-sync is excluded by default');
  assert.equal(isSkillAutoExcludedByDefault(SAMPLE_SKILLS[4]), true, 'disableModelInvocation is excluded by default');

  assert.equal(isSkillAutoEnabled(SAMPLE_SKILLS[0], {}), true);
  assert.equal(isSkillAutoEnabled(SAMPLE_SKILLS[2], {}), false);
  assert.equal(isSkillAutoEnabled(SAMPLE_SKILLS[0], { '2d-visual-design': false }), false, 'explicit opt-out disables skill');
  assert.equal(isSkillAutoEnabled(SAMPLE_SKILLS[2], { council: true }), true, 'explicit opt-in enables excluded skill');

  const prefs = normalizeSkillPrefs({ favorites: ['2d-visual-design'], autoMatch: { council: true, '2d-visual-design': false, bogus: 'yes' } });
  assert.deepEqual(prefs.autoMatch, { council: true, '2d-visual-design': false });
});

test('reconcileSkillPins migrates skillPrefs.autoMatch when a skill is renamed', () => {
  const result = reconcileSkillPins({
    layout: { pins: ['skill:web-frontend-design'], pinsRight: [] },
    skills: [{ name: '2d-visual-design', replaces: ['web-frontend-design'] }],
    skillPrefs: { favorites: ['web-frontend-design'], icons: {}, autoMatch: { 'web-frontend-design': false } },
  });
  assert.equal(result.skillPrefsChanged, true);
  assert.deepEqual(result.skillPrefs.autoMatch, { '2d-visual-design': false });
});

test('shouldMatchSkills skips slash commands, manual skills, and short acknowledgements', () => {
  assert.equal(shouldMatchSkills('/plan build a feature').skip, true);
  assert.equal(shouldMatchSkills('use skill 2d-visual-design\n\nRedesign the header').skip, true);
  assert.equal(shouldMatchSkills('continue').skip, true);
  assert.equal(shouldMatchSkills('yes looks good thanks').skip, true);
  assert.equal(shouldMatchSkills('ok').skip, true);
  assert.equal(shouldMatchSkills('Build a new settings dashboard layout', { compact: true }).skip, true);
  assert.equal(shouldMatchSkills('Build a new settings dashboard layout', { restartRecovery: true }).skip, true);
  assert.equal(shouldMatchSkills('Design a clean dashboard card layout for our analytics page').skip, false);
  assert.equal(shouldMatchSkills('> Earlier answer\n\nRedesign the hero section spacing and typography').skip, false);
  assert.equal(shouldMatchSkills('> Long quoted text here from an earlier reply\n\nyes').skip, true, 'quoted text does not make a bare yes substantive');
});

test('eligibleSkills filters defaults, overrides, and descriptionless entries', () => {
  const defaultList = eligibleSkills(SAMPLE_SKILLS, {});
  assert.deepEqual(defaultList.map((s) => s.name), ['2d-visual-design', 'solidcraft-modeling']);

  const customList = eligibleSkills(SAMPLE_SKILLS, { autoMatch: { council: true, 'solidcraft-modeling': false } });
  assert.deepEqual(customList.map((s) => s.name), ['2d-visual-design', 'council']);

  const q = buildSkillQuestion(defaultList);
  assert.equal(q.type, 'choice');
  assert.ok(q.criteria.none);
  assert.ok(q.criteria['2d-visual-design']);
  assert.ok(q.criteria['solidcraft-modeling']);
  assert.equal(buildSkillQuestion([]), null);
});

test('alreadyUsedSkillsInSession deduplicates within the active CLI session only', () => {
  const messages = [
    { role: 'user', agent: 'codex', text: 'use skill solidcraft-modeling\n\nMake a bracket' },
    { role: 'assistant', agent: 'codex', text: 'Done' },
    { role: 'user', agent: 'claude', text: 'Redesign the sidebar', autoSkill: { name: '2d-visual-design', confidence: 0.91 } },
    { role: 'assistant', agent: 'claude', text: 'Updated' },
  ];
  assert.deepEqual([...alreadyUsedSkillsInSession(messages, 'claude', 'continue')], ['2d-visual-design']);
  assert.deepEqual([...alreadyUsedSkillsInSession(messages, 'claude', 'new')], []);
  assert.deepEqual([...alreadyUsedSkillsInSession(messages, 'codex', 'continue')], [], 'stops when another agent ran more recently');

  const compacted = [
    ...messages,
    { role: 'user', compact: true, text: 'compact' },
    { role: 'user', agent: 'claude', text: 'Next task' },
  ];
  assert.deepEqual([...alreadyUsedSkillsInSession(compacted, 'claude', 'continue')], [], 'stops at compaction boundary');
});

test('readSkillChoice and decideSkill enforce confidence, margin, none, and dedup gates', () => {
  const names = ['2d-visual-design', 'solidcraft-modeling'];

  // Clear match passes
  const good = readSkillChoice({ choice: '2d-visual-design', probabilities: { '2d-visual-design': 0.88, none: 0.09, 'solidcraft-modeling': 0.03 } }, names);
  assert.deepEqual(decideSkill(good), { name: '2d-visual-design', confidence: 0.88 });

  // None wins -> attach nothing
  const nonePick = readSkillChoice({ choice: 'none', probabilities: { none: 0.84, '2d-visual-design': 0.12, 'solidcraft-modeling': 0.04 } }, names);
  assert.equal(decideSkill(nonePick), null);

  // Below minProbability (0.75) -> attach nothing
  const lowConf = readSkillChoice({ choice: '2d-visual-design', probabilities: { '2d-visual-design': 0.72, none: 0.22, 'solidcraft-modeling': 0.06 } }, names);
  assert.equal(decideSkill(lowConf), null);

  // Ambiguous margin vs runner-up (< 0.20) -> attach nothing
  const close = readSkillChoice({ choice: '2d-visual-design', probabilities: { '2d-visual-design': 0.56, 'solidcraft-modeling': 0.41, none: 0.03 } }, names);
  assert.equal(decideSkill(close), null);

  // Margin vs none too small (< 0.20) -> attach nothing
  const closeToNone = readSkillChoice({ choice: '2d-visual-design', probabilities: { '2d-visual-design': 0.76, none: 0.60, 'solidcraft-modeling': 0.01 } }, names);
  assert.equal(decideSkill(closeToNone), null);

  // Already used in this session -> suppress re-attaching
  assert.equal(decideSkill(good, { alreadyUsed: new Set(['2d-visual-design']) }), null);

  // Unknown skill id outside allowlist -> ignored
  const unknown = readSkillChoice({ choice: 'hallucinated-skill', probabilities: { 'hallucinated-skill': 0.99 } }, names);
  assert.equal(unknown, null);
});

test('Router.route piggybacks questions.skill into a single System-One forward pass', async () => {
  let calls = 0;
  let capturedQuestions = null;
  const models = [
    { id: 'claude:sonnet', agent: 'claude', model: 'sonnet', label: 'Claude Sonnet', vision: true, context: 200000 },
    { id: 'codex:gpt', agent: 'codex', model: 'gpt-5', label: 'Codex GPT', vision: true, context: 200000 },
  ];
  const localDecision = {
    async decide(payload) {
      calls++;
      capturedQuestions = Object.keys(payload.questions);
      return {
        answers: {
          focus: { choice: 'visual', probabilities: { visual: 0.86, general: 0.14 }, confidence: 0.8 },
          complexity: { score: 1.5 },
          needs_vision: { noul: 0.05 },
          needs_long_context: { noul: 0.1 },
          continuation: { noul: 0.9 },
          skill: { choice: '2d-visual-design', probabilities: { '2d-visual-design': 0.91, none: 0.07, 'solidcraft-modeling': 0.02 } },
        },
      };
    },
  };
  const router = new Router({
    getDecisionBackend: () => 'local',
    getLocalDecisionModel: () => 'h2o-lightning-4b',
    localDecision,
    getConfig: () => ({ router_mode: 'auto', logging: false }),
  });

  const eligible = eligibleSkills(SAMPLE_SKILLS, {});
  const decision = await router.route({
    prompt: 'Redesign the analytics dashboard cards with better visual hierarchy',
    project: '/tmp/app',
    skill_question: buildSkillQuestion(eligible),
  }, models);

  assert.equal(calls, 1, 'piggybacks in a single System-One forward pass');
  assert.ok(capturedQuestions.includes('skill'));
  assert.equal(decision.benchmark_focus, 'visual');
  assert.ok(models.some((m) => m.id === decision.pick));
  const matched = resolvePiggybackedSkill(decision.skill_answer, eligible);
  assert.deepEqual(matched, { name: '2d-visual-design', confidence: 0.91 });
});

test('matchSkillStandalone routes manual-model turns via Local Decision or Cloudflare Clef and fails open', async () => {
  const eligible = eligibleSkills(SAMPLE_SKILLS, {});

  // Local decision backend
  const localRouter = new Router({
    getDecisionBackend: () => 'local',
    getLocalDecisionModel: () => 'h2o-lightning-4b',
    localDecision: {
      async decide(payload) {
        assert.ok(payload.questions.skill.criteria['solidcraft-modeling']);
        assert.ok(payload.questions.skill.criteria.none);
        return {
          answers: {
            skill: { choice: 'solidcraft-modeling', probabilities: { 'solidcraft-modeling': 0.89, none: 0.08, '2d-visual-design': 0.03 } },
          },
        };
      },
    },
    getConfig: () => ({ router_mode: 'manual', logging: false, never_send: ['/tmp/private'] }),
  });
  const localHit = await matchSkillStandalone({
    router: localRouter,
    prompt: 'Model an aluminum mounting flange with four M4 countersunk holes in SolidCraft',
    project: '/tmp/private',
    eligible,
  });
  assert.deepEqual(localHit, { name: 'solidcraft-modeling', confidence: 0.89 }, 'local decision works even for private projects');

  // Cloudflare Clef backend respects privateProject and uses clef-flash
  let cfUrl = '';
  const cfRouter = new Router({
    getDecisionBackend: () => 'cloudflare',
    getConfig: () => ({ router_mode: 'manual', logging: false, never_send: ['/tmp/secret-proj'] }),
    secrets: {
      get: async (key) => (key === 'routingCloudflareAccount' ? 'a'.repeat(32) : key === 'routingCloudflareToken' ? 'tok' : ''),
    },
    fetchImpl: async (url) => {
      cfUrl = url;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: {
            answers: {
              skill: { choice: '2d-visual-design', probabilities: { '2d-visual-design': 0.86, none: 0.11, 'solidcraft-modeling': 0.03 } },
            },
            usage: { input_tokens: 420 },
          },
        }),
      };
    },
  });

  const skippedPrivate = await matchSkillStandalone({
    router: cfRouter,
    prompt: 'Redesign the landing page typography and layout grid',
    project: '/tmp/secret-proj',
    eligible,
  });
  assert.equal(skippedPrivate, null, 'cloud skill matcher skips private projects');
  assert.equal(cfUrl, '');

  const cfHit = await matchSkillStandalone({
    router: cfRouter,
    prompt: 'Redesign the landing page typography and layout grid',
    project: '/tmp/public-proj',
    eligible,
  });
  assert.deepEqual(cfHit, { name: '2d-visual-design', confidence: 0.86 });
  assert.match(cfUrl, /@cf\/cloudflare\/clef-flash$/);

  // Fail-open on backend error
  const brokenRouter = new Router({
    getDecisionBackend: () => 'local',
    localDecision: { async decide() { throw new Error('server crashed'); } },
    getConfig: () => ({ router_mode: 'manual', logging: false }),
  });
  const failOpen = await matchSkillStandalone({
    router: brokenRouter,
    prompt: 'Build a new UI layout for the billing page',
    project: '/tmp/public-proj',
    eligible,
  });
  assert.equal(failOpen, null, 'errors fail open without blocking turn');
});

})();

// === Consolidated from skill-prefs.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  PRESET_LIST,
  presetIcons,
  sanitizeSkillSvg,
  normalizeSkillPrefs,
  resolveSkillIconSvg,
  generateSkillIcon,
} = require('../lib/skill-prefs.ts');
const { discoverCliExtensions, addMcpServer } = require('../lib/cli-extensions.ts');
const { normalizeEvent } = require('../lib/stream-engine.ts');

test('presetIcons loads all 97 safe monochrome SVGs and sanitizes untrusted SVG', () => {
  const presets = presetIcons();
  assert.equal(PRESET_LIST.length, 97);
  assert.equal(Object.keys(presets).length, PRESET_LIST.length);
  const normalizedBodies = new Set(Object.values(presets).map((svg) => svg.replace(/\s+/g, ' ').trim()));
  assert.equal(normalizedBodies.size, PRESET_LIST.length, 'every picker preset must have distinct SVG geometry');
  for (const [id, svg] of Object.entries(presets)) {
    assert.ok(sanitizeSkillSvg(svg).includes('<svg'), `preset ${id} survives SVG sanitizer`);
  }
  // Ensure picker presets do not reuse the sidebar rail button path data (WorkTree, Settings, Find, Agents).
  const extSrc = fs.readFileSync(path.join(__dirname, '..', 'extension.ts'), 'utf8');
  const railSlice = extSrc.slice(extSrc.indexOf('const CHAT_BUTTONS'), extSrc.indexOf('function railMarkup') + 3500);
  const railPaths = new Set([...railSlice.matchAll(/\bd="([^"]{12,})"/g)].map((m) => m[1].replace(/\s+/g, ' ').trim()));
  for (const [id, svg] of Object.entries(presets)) {
    for (const m of svg.matchAll(/\bd="([^"]{12,})"/g)) {
      assert.equal(railPaths.has(m[1].replace(/\s+/g, ' ').trim()), false, `preset ${id} duplicates a sidebar rail SVG path`);
    }
  }
  assert.match(presets.frontend, /^<svg viewBox=/);
  assert.match(presets.council, /<circle.*<circle.*<circle/, 'council icon depicts multiple people/agents');
  assert.equal(sanitizeSkillSvg('<svg viewBox="0 0 16 16"><script>alert(1)</script><path d="M2 2h12" onclick="evil()"/></svg>'),
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 2h12"/></svg>');
  assert.equal(sanitizeSkillSvg('<svg viewBox="0 0 16 16"><path d="M2 2h12"/><img/src=x/onerror=alert(1)><animate onbegin="alert(1)"/><scr<script></script>ipt>alert(1)</script></svg>'),
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 2h12"/></svg>');
  assert.equal(sanitizeSkillSvg('<svg viewBox="bad"><path d="M2 2h12" style="background:url(javascript:alert(1))"/></svg>'),
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 2h12"/></svg>');
  assert.equal(sanitizeSkillSvg('<div>not svg</div>'), '');
});

test('normalizeSkillPrefs and generateSkillIcon work with AI response and offline fallback', async () => {
  const prefs = normalizeSkillPrefs({
    favorites: ['web-frontend-design', 'web-frontend-design', ''],
    icons: {
      'web-frontend-design': { kind: 'preset', id: 'frontend' },
      'bad': { kind: 'preset', id: 'does-not-exist' },
      'custom': { kind: 'svg', svg: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/></svg>' },
    },
  });
  assert.deepEqual(prefs.favorites, ['web-frontend-design']);
  assert.equal(prefs.icons.bad, undefined);
  assert.ok(resolveSkillIconSvg(prefs.icons['web-frontend-design']).includes('<svg'));

  const ai = await generateSkillIcon({
    skill: { name: 'web-frontend-design', description: 'Build web UIs' },
    complete: async () => '<svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" rx="2"/></svg>',
  });
  assert.equal(ai.source, 'ai');
  assert.match(ai.svg, /<rect/);

  const fallback1 = await generateSkillIcon({ skill: { name: 'council', description: 'Convene independent Claude, Codex and Gemini reviewers' } });
  const fallback2 = await generateSkillIcon({
    skill: { name: 'council', description: 'Convene independent Claude, Codex and Gemini reviewers' },
    previousSvg: fallback1.svg,
    avoidSvgs: [fallback1.svg],
  });
  const fallback3 = await generateSkillIcon({
    skill: { name: 'council', description: 'Convene independent Claude, Codex and Gemini reviewers' },
    previousSvg: fallback2.svg,
    avoidSvgs: [fallback1.svg, fallback2.svg],
  });
  assert.equal(fallback1.source, 'synth');
  assert.match(fallback1.svg, /^<svg viewBox="0 0 16 16"/);
  assert.notEqual(fallback2.svg, fallback1.svg, 'repeated AI generate produces a new variation');
  assert.notEqual(fallback3.svg, fallback1.svg, 'third AI generate stays distinct from first');
  assert.notEqual(fallback3.svg, fallback2.svg, 'third AI generate stays distinct from second');
  assert.doesNotMatch(fallback1.svg, /M6 8h4M8 6v4/, 'council icon is not a generic box with a plus sign');

  // Verify AI request passes high temperature, variation seed, and retries if LLM repeats previousSvg
  const seenPrompts = [];
  let aiCall = 0;
  const aiVaried = await generateSkillIcon({
    skill: { name: 'council', description: 'Debate across independent reviewers' },
    previousSvg: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/></svg>',
    complete: async (body) => {
      seenPrompts.push({ temp: body.temperature, user: body.messages[1].content });
      aiCall++;
      const svg = aiCall === 1
        ? '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5"/></svg>'
        : '<svg viewBox="0 0 16 16"><circle cx="4" cy="6" r="2"/><circle cx="12" cy="6" r="2"/></svg>';
      return svg;
    },
  });
  assert.equal(aiVaried.source, 'ai');
  assert.equal(aiCall, 2, 'retries when LLM repeats previousSvg');
  assert.ok(seenPrompts[0].temp >= 0.85, 'uses creative high temperature for variations');
  assert.match(seenPrompts[0].user, /seed #/i, 'includes fresh variation seed in prompt');
  assert.match(aiVaried.svg, /cx="4".*cx="12"/);
});

test('cli-extensions discovers and writes MCP servers across workspace, Claude, Codex, Gemini, and Copilot', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ext-home-'));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ext-ws-'));
  try {
    addMcpServer({ target: 'workspace', name: 'figma', transport: 'http', url: 'https://mcp.figma.com/mcp', workspaceDir: ws, home, env: {} });
    addMcpServer({ target: 'claude', name: 'github', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], workspaceDir: ws, home, env: {} });
    addMcpServer({ target: 'codex', name: 'postgres', transport: 'stdio', command: 'npx', args: ['-y', 'pg-mcp'], workspaceDir: ws, home, env: {} });
    addMcpServer({ target: 'gemini', name: 'blender', transport: 'stdio', command: 'uvx', args: ['blender-mcp'], workspaceDir: ws, home, env: {} });
    addMcpServer({ target: 'copilot', name: 'linear', transport: 'http', url: 'https://mcp.linear.app', workspaceDir: ws, home, env: {} });
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'figma@official': true } }));
    fs.mkdirSync(path.join(home, '.copilot', 'installed-plugins', 'copilot-review'), { recursive: true });

    const found = discoverCliExtensions({ workspaceDir: ws, home, env: {} });
    assert.deepEqual(found.mcps.map((m) => `${m.provider}:${m.name}`).sort(), [
      'claude:github',
      'codex:postgres',
      'copilot:linear',
      'gemini:blender',
      'workspace:figma',
    ]);
    assert.deepEqual(found.plugins.map((p) => `${p.provider}:${p.name}`).sort(), [
      'claude:figma@official',
      'copilot:copilot-review',
    ]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('cli-extensions honors CLAUDE_CONFIG_DIR, project-local MCPs, BOM JSON, and layered Claude plugin overrides', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ext-claude-home-'));
  const claudeDir = path.join(home, 'custom-claude');
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ext-claude-ws-'));
  try {
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.mkdirSync(path.join(ws, '.claude'), { recursive: true });
    const resolvedWs = path.resolve(ws).split(path.sep).join('/');
    fs.writeFileSync(path.join(claudeDir, '.claude.json'), '\uFEFF' + JSON.stringify({
      mcpServers: { userMcp: { type: 'http', url: 'https://user.example/mcp' } },
      projects: { [resolvedWs]: { mcpServers: { localMcp: { command: 'node', args: ['srv.js'] } } } },
    }));
    fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'keep@mp': true, 'drop-local@mp': true, 'drop-proj@mp': true } }));
    fs.writeFileSync(path.join(claudeDir, 'settings.local.json'), JSON.stringify({ enabledPlugins: { 'drop-local@mp': false, 'user-local@mp': true } }));
    fs.writeFileSync(path.join(ws, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'drop-proj@mp': false, 'proj-only@mp': true } }));
    fs.writeFileSync(path.join(ws, '.claude', 'settings.local.json'), JSON.stringify({ enabledPlugins: { 'proj-local@mp': true } }));

    addMcpServer({ target: 'claude', name: 'added', transport: 'http', url: 'https://added.example/mcp', workspaceDir: ws, home, env: { CLAUDE_CONFIG_DIR: claudeDir } });
    const found = discoverCliExtensions({ workspaceDir: ws, home, env: { CLAUDE_CONFIG_DIR: claudeDir } });
    assert.deepEqual(found.mcps.map(m => `${m.provider}:${m.name}`).sort(), [
      'claude (local):localMcp',
      'claude:added',
      'claude:userMcp',
    ]);
    assert.deepEqual(found.plugins.map(p => p.name).sort(), [
      'keep@mp',
      'proj-local@mp',
      'proj-only@mp',
      'user-local@mp',
    ]);

    const init = normalizeEvent({
      type: 'system',
      subtype: 'init',
      session_id: 'sess-ext',
      plugins: [{ name: 'figma@official', status: 'loaded' }, 'local-skill@skills-dir'],
      mcp_servers: [{ name: 'github', status: 'connected' }, { name: 'broken', status: 'failed' }],
    }, 'claude');
    assert.deepEqual(init.claudeExtensions, {
      plugins: [{ name: 'figma@official', status: 'loaded' }, { name: 'local-skill@skills-dir', status: 'loaded' }],
      mcps: [{ name: 'github', status: 'connected' }, { name: 'broken', status: 'failed' }],
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

})();

// === Consolidated from skills-catalog.test.js ===
(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { discoverSkills, parseSkillFrontmatter, resolveAttachedSkillNotes, skillWatchDirs } = require('../lib/skills-catalog.ts');

function writeSkill(root, name, content) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

test('discoverSkills classifies global, workspace, provider-reserved, and model-reserved skills with call syntax', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-test-'));
  try {
    const home = path.join(tmp, 'home');
    const workspace = path.join(tmp, 'workspace');
    const bundled = path.join(tmp, 'bundled');

    writeSkill(path.join(home, '.agents', 'skills'), 'ponytail', `---
name: ponytail
description: >
  Lazy senior dev mode.
  Smallest change that solves the task.
argument-hint: "[lite|full|ultra]"
---
Body`);
    writeSkill(path.join(home, '.claude', 'skills'), 'ponytail', `---
name: ponytail
description: Duplicate mirror
---`);
    writeSkill(path.join(home, '.claude', 'skills'), 'claude-only', `---
name: claude-only
description: Reserved for Claude Code.
---`);
    writeSkill(path.join(home, '.codex', 'skills', '.system'), 'openai-docs', `---
name: openai-docs
description: Codex documentation skill.
---`);
    writeSkill(path.join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'), 'conversations', `---
name: conversations
description: Manage local Antigravity conversations.
disable-slash-command: true
---`);
    writeSkill(path.join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'), 'agy-customizations', `---
name: agy-customizations
description: Antigravity customization guide.
---`);
    writeSkill(path.join(workspace, '.agents', 'skills'), 'clanker-ui', `---
name: clanker-ui
description: Verify Clanker UI changes.
---`);
    writeSkill(path.join(home, '.agents', 'skills'), 'tesler-flash', `---
name: tesler-flash
description: Tailored for a single model.
providers: [gemini]
models: [gemini-3.8-flash-high]
---`);
    writeSkill(bundled, 'clanker-load-agent', `---
name: clanker-load-agent
description: Delegate to another model.
---`);

    const result = discoverSkills({ workspaceDir: workspace, home, env: {}, bundledDir: bundled });
    const byName = new Map(result.skills.map((s) => [s.name, s]));

    assert.equal(result.summary.total, 8);
    assert.equal(result.summary.global, 3);
    assert.equal(result.summary.model, 1);
    assert.equal(result.summary.provider, 4);
    assert.equal(result.summary.workspace, 1);

    const ponytail = byName.get('ponytail');
    assert.equal(ponytail.scope, 'global');
    assert.equal(ponytail.description, 'Lazy senior dev mode. Smallest change that solves the task.');
    assert.deepEqual(ponytail.calls, [
      { command: '/ponytail [lite|full|ultra]', note: 'Claude · Antigravity · Copilot' },
      { command: '$ponytail', note: 'Codex' },
    ]);
    assert.equal(ponytail.insert, '/ponytail ');
    assert.equal(ponytail.insertByAgent.codex, '$ponytail ');

    const clankerUi = byName.get('clanker-ui');
    assert.equal(clankerUi.scope, 'global');
    assert.equal(clankerUi.origin, 'workspace');

    const codexSkill = byName.get('openai-docs');
    assert.equal(codexSkill.scope, 'provider');
    assert.deepEqual(codexSkill.providers, ['codex']);
    assert.equal(codexSkill.origin, 'builtin');
    assert.deepEqual(codexSkill.calls, [{ command: '$openai-docs', note: 'Codex' }]);
    assert.equal(codexSkill.insert, '$openai-docs ');

    const claudeSkill = byName.get('claude-only');
    assert.equal(claudeSkill.scope, 'provider');
    assert.deepEqual(claudeSkill.providers, ['claude']);
    assert.deepEqual(claudeSkill.calls, [{ command: '/claude-only', note: 'Claude Code' }]);

    const convSkill = byName.get('conversations');
    assert.equal(convSkill.scope, 'provider');
    assert.deepEqual(convSkill.providers, ['gemini']);
    assert.equal(convSkill.disableSlashCommand, true);
    assert.deepEqual(convSkill.calls, [{ command: 'use the conversations skill', note: 'Mention in prompt' }]);
    assert.equal(convSkill.insert, 'Use the conversations skill: ');

    const modelSkill = byName.get('tesler-flash');
    assert.equal(modelSkill.scope, 'model');
    assert.deepEqual(modelSkill.models, ['gemini-3.8-flash-high']);
    assert.deepEqual(modelSkill.providers, ['gemini']);
    assert.deepEqual(modelSkill.calls, [{ command: '/tesler-flash', note: 'Antigravity' }]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('discoverSkills follows symlinked skill directories and skips dotfiles', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-link-'));
  try {
    const home = path.join(tmp, 'home');
    const source = path.join(tmp, 'synced');
    writeSkill(source, 'web-frontend-design', '---\nname: web-frontend-design\ndescription: Polished UI design.\n---\n');
    const agentsDir = path.join(home, '.agents', 'skills');
    fs.mkdirSync(path.join(agentsDir, '.trash', 'deleted'), { recursive: true });
    fs.writeFileSync(path.join(agentsDir, '.trash', 'deleted', 'SKILL.md'), '---\nname: deleted\n---\n');
    fs.symlinkSync(path.join(source, 'web-frontend-design'), path.join(agentsDir, 'web-frontend-design'), 'dir');

    const result = discoverSkills({ home, env: {}, bundledDir: path.join(tmp, 'empty') });
    assert.deepEqual(result.skills.map((s) => s.name), ['web-frontend-design']);
    assert.equal(result.skills[0].scope, 'global');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('parseSkillFrontmatter supports YAML list providers and models', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-fm-'));
  try {
    const file = writeSkill(tmp, 'custom', `---
name: custom-skill
description: Multi-line list test
author: Dietrich Gebert
source: https://github.com/DietrichGebert/ponytail
providers:
  - claude
  - antigravity
models:
  - claude-opus-5-5
---`);
    const meta = parseSkillFrontmatter(file);
    assert.equal(meta.name, 'custom-skill');
    assert.equal(meta.author, 'Dietrich Gebert');
    assert.equal(meta.authorUrl, 'https://github.com/DietrichGebert/ponytail');
    assert.deepEqual(meta.providers, ['claude', 'gemini']);
    assert.deepEqual(meta.models, ['claude-opus-5-5']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('discoverSkills resolves authors from frontmatter, LICENSE fallback, and built-in vendors', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-authors-'));
  try {
    const home = path.join(tmp, 'home');
    const bundled = path.join(tmp, 'bundled');
    writeSkill(path.join(home, '.agents', 'skills'), 'council', '---\nname: council\ndescription: Multi-model council.\n---\n');
    fs.writeFileSync(path.join(home, '.agents', 'skills', 'council', 'LICENSE'), 'MIT License\n\nCopyright (c) 2026 Example Author\n');
    writeSkill(path.join(home, '.agents', 'skills'), 'nested-meta', '---\nname: nested-meta\ndescription: Nested metadata author.\nmetadata:\n  author: Google Gemini\n  source: https://github.com/google-gemini/demolab\n---\n');
    writeSkill(path.join(home, '.codex', 'skills', '.system'), 'imagegen', '---\nname: imagegen\ndescription: Generate images.\n---\n');
    fs.writeFileSync(path.join(home, '.codex', 'skills', '.system', 'imagegen', 'LICENSE.txt'), 'Apache License\n"Licensor" shall mean the copyright owner or entity authorized by the copyright owner.\n');
    writeSkill(path.join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'), 'agy-customizations', '---\nname: agy-customizations\ndescription: Guide.\n---\n');
    writeSkill(bundled, 'clanker-load-agent', '---\nname: clanker-load-agent\ndescription: Delegate.\n---\n');

    const { skills } = discoverSkills({ home, env: {}, bundledDir: bundled });
    const byName = new Map(skills.map((s) => [s.name, s]));
    assert.equal(byName.get('council').author, 'Example Author');
    assert.equal(byName.get('nested-meta').author, 'Google Gemini');
    assert.equal(byName.get('nested-meta').authorUrl, 'https://github.com/google-gemini/demolab');
    assert.equal(byName.get('imagegen').author, 'OpenAI');
    assert.equal(byName.get('agy-customizations').author, 'Google Antigravity');
    assert.equal(byName.get('clanker-load-agent').author, 'Clanker Controller');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('discoverSkills scans enabled Claude and Codex plugins and skips disabled/unenabled cache entries', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-plugins-'));
  try {
    const home = path.join(tmp, 'home');
    const claudePluginDir = path.join(home, '.claude', 'plugins', 'cache', 'earthtojake', 'text-to-cad', '0.11.21');
    const codexOldDir = path.join(home, '.codex', 'plugins', 'cache', 'earthtojake', 'text-to-cad', '0.10.0');
    const codexNewDir = path.join(home, '.codex', 'plugins', 'cache', 'earthtojake', 'text-to-cad', '0.11.21');
    const codexDisabledDir = path.join(home, '.codex', 'plugins', 'cache', 'openai-curated-remote', 'unused-pack', '0.1.0');
    const codexBuiltinDir = path.join(home, '.codex', 'plugins', 'cache', 'openai-primary-runtime', 'pdf', '26.1123.11515');

    writeSkill(path.join(claudePluginDir, 'skills'), 'cad', '---\nname: cad\ndescription: 3D CAD modeling.\n---\n');
    writeSkill(path.join(claudePluginDir, 'skills'), 'fea', '---\nname: fea\ndescription: Structural FEA.\n---\n');
    writeSkill(path.join(codexOldDir, 'skills'), 'cad', '---\nname: cad\ndescription: Old version.\n---\n');
    writeSkill(path.join(codexNewDir, 'skills'), 'cad', '---\nname: cad\ndescription: 3D CAD modeling.\n---\n');
    writeSkill(path.join(codexNewDir, 'skills'), 'print3d', '---\nname: print3d\ndescription: 3D printing prep.\n---\n');
    writeSkill(path.join(codexDisabledDir, 'skills'), 'never-shown', '---\nname: never-shown\ndescription: Cached but disabled.\n---\n');
    writeSkill(path.join(codexBuiltinDir, 'skills'), 'pdf', '---\nname: pdf\ndescription: PDF tools.\n---\n');

    fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({
      enabledPlugins: { 'text-to-cad@earthtojake': true, 'disabled@other': false },
    }), 'utf8');
    fs.writeFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({
      version: 2,
      plugins: {
        'text-to-cad@earthtojake': [{ scope: 'user', installPath: claudePluginDir, version: '0.11.21' }],
      },
    }), 'utf8');

    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(home, '.codex', 'config.toml'), [
      '[plugins."text-to-cad@earthtojake"]',
      'enabled = true',
      '',
      '[plugins."pdf@openai-primary-runtime"]',
      'enabled = true',
      '',
      '[plugins."unused-pack@openai-curated-remote"]',
      'enabled = false',
    ].join('\n'), 'utf8');

    const { skills } = discoverSkills({ home, env: {}, bundledDir: path.join(tmp, 'empty') });
    const byName = new Map(skills.map((s) => [s.name, s]));

    assert.equal(byName.has('never-shown'), false, 'disabled cached Codex plugin must not appear');
    assert.deepEqual(byName.get('cad').providers, ['claude', 'codex']);
    assert.equal(byName.get('cad').origin, 'user');
    assert.equal(byName.get('cad').plugin, 'text-to-cad@earthtojake');
    assert.deepEqual(byName.get('fea').providers, ['claude']);
    assert.deepEqual(byName.get('print3d').providers, ['codex']);
    assert.ok(byName.get('print3d').file.includes('0.11.21'), 'picks latest Codex plugin version');
    assert.equal(byName.get('pdf').origin, 'builtin');

    // Cross-agent attached skill resolution:
    // - Gemini does not have text-to-cad natively -> receives exact SKILL.md path.
    const forGemini = resolveAttachedSkillNotes('use skill cad\nuse skill print3d\n\nBuild a bracket', 'gemini', { home, env: {}, bundledDir: path.join(tmp, 'empty') });
    assert.ok(forGemini.includes('Attached skill "cad":'), 'injects cad path for Gemini');
    assert.ok(forGemini.includes('Attached skill "print3d":'), 'injects print3d path for Gemini');
    assert.ok(forGemini.includes('SKILL.md'));
    // - Codex has cad and print3d natively -> no redundant note injected.
    const forCodex = resolveAttachedSkillNotes('use skill cad\nuse skill print3d\n\nBuild a bracket', 'codex', { home, env: {}, bundledDir: path.join(tmp, 'empty') });
    assert.equal(forCodex, '');
    // - Codex running Claude-only fea -> receives exact SKILL.md path.
    const feaForCodex = resolveAttachedSkillNotes('use skill fea\n\nCheck stress', 'codex', { home, env: {}, bundledDir: path.join(tmp, 'empty') });
    assert.ok(feaForCodex.includes(path.join(claudePluginDir, 'skills', 'fea', 'SKILL.md')));
    // - Normal prompt without skill chip -> empty string.
    assert.equal(resolveAttachedSkillNotes('Just a normal prompt', 'gemini', { home, env: {}, bundledDir: path.join(tmp, 'empty') }), '');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('discoverSkills parses replaces/aliases frontmatter and skillWatchDirs resolves symlinked pinned skill targets', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skills-watch-'));
  try {
    const home = path.join(tmp, 'home');
    const synced = path.join(tmp, 'synced');
    const targetFile = writeSkill(synced, '2d-visual-design', [
      '---',
      'name: 2d-visual-design',
      'description: Functional 2D layouts.',
      'replaces: [web-frontend-design]',
      '---',
    ].join('\n'));
    const agentsDir = path.join(home, '.agents', 'skills');
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.symlinkSync(path.join(synced, '2d-visual-design'), path.join(agentsDir, '2d-visual-design'), 'dir');

    const { skills } = discoverSkills({ home, env: {}, bundledDir: path.join(tmp, 'empty') });
    assert.deepEqual(skills[0].replaces, ['web-frontend-design']);

    const dirs = skillWatchDirs({ home, env: {}, bundledDir: path.join(tmp, 'empty'), pinnedFiles: [skills[0].file] });
    assert.ok(dirs.includes(path.resolve(agentsDir)), 'watches user skill root');
    assert.ok(dirs.includes(fs.realpathSync(path.dirname(targetFile))), 'watches pinned skill real folder');
    assert.ok(dirs.includes(fs.realpathSync(synced)), 'watches parent of symlinked skill target');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('bundled council skill ships with Theo Browne MIT attribution and delivers across all providers', () => {
  const { isSkillAutoEnabled } = require('../lib/skill-prefs.ts');
  const bundledDir = path.resolve(__dirname, '..', 'skills');
  const licensePath = path.join(bundledDir, 'council', 'LICENSE');
  assert.ok(fs.existsSync(licensePath), 'council MIT LICENSE file must be bundled');
  const licenseText = fs.readFileSync(licensePath, 'utf8');
  assert.match(licenseText, /MIT License/);
  assert.match(licenseText, /Theo Browne/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-bundled-council-'));
  try {
    const home = path.join(tmp, 'home');
    const opts = { home, env: {}, bundledDir };
    const { skills } = discoverSkills(opts);
    const council = skills.find((s) => s.name === 'council');
    assert.ok(council, 'bundled council skill must be discovered');
    assert.equal(council.origin, 'bundled');
    assert.equal(council.author, 'Theo Browne (t3.gg)');
    assert.equal(council.authorUrl, 'https://github.com/t3dotgg/tstack');
    assert.equal(isSkillAutoEnabled(council, {}), false, 'council stays opt-in for Auto Skill Matcher');

    for (const provider of ['claude', 'codex', 'gemini', 'copilot']) {
      const note = resolveAttachedSkillNotes('use skill council\n\nReview this PR', provider, opts);
      assert.ok(note.includes('Attached skill "council":'), `bundled council skill path must be injected for ${provider}`);
      assert.ok(note.includes(path.join('council', 'SKILL.md')));
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

})();
