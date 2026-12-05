'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseImport, previewImport, readSharedSkill, discoverOnline, repoStats } = require('../lib/skill-import');
const { discoverSkills } = require('../lib/skills-catalog');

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
