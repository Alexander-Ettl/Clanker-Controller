'use strict';
// Knowledge bases against real git and local bare repos (file://), so nothing touches the network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { KnowledgeStore, parseRepo, classify, runGit } = require('../lib/knowledge.ts');

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'pipe' }).toString();

function origin() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-origin-'));
  const bare = path.join(base, 'ai-context.git');
  const work = path.join(base, 'work');
  git(base, 'init', '--bare', bare);
  git(base, 'clone', bare, work);
  fs.writeFileSync(path.join(work, 'README.md'), '# AI context\n');
  fs.mkdirSync(path.join(work, 'specs'));
  fs.writeFileSync(path.join(work, 'specs', 'api.md'), 'v1\n');
  git(work, 'add', '.'); git(work, 'commit', '-m', 'first'); git(work, 'push', 'origin', 'HEAD:main');
  const commit = (file, text, message) => { fs.writeFileSync(path.join(work, file), text); git(work, 'add', '.'); git(work, 'commit', '-m', message); git(work, 'push', 'origin', 'HEAD:main'); };
  return { base, bare, commit };
}

function store(o, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-store-'));
  return new KnowledgeStore({ file: path.join(dir, 'knowledge.json'), root: path.join(dir, 'clones'), remoteOf: () => `file://${o.bare}`, ...extra });
}

test('repo addresses: owner/name, github.com, Enterprise with a branch, SSH', () => {
  assert.deepEqual(parseRepo('acme/ai-context'), { host: 'github.com', owner: 'acme', repo: 'ai-context', remote: 'https://github.com/acme/ai-context.git', branch: '' });
  assert.equal(parseRepo('https://ghe.corp.example/team/specs/tree/release').branch, 'release');
  assert.equal(parseRepo('https://ghe.corp.example/team/specs').remote, 'https://ghe.corp.example/team/specs.git');
  assert.equal(parseRepo('git@ghe.corp.example:team/specs.git').remote, 'git@ghe.corp.example:team/specs.git');
  assert.throws(() => parseRepo('just words'), /owner\/name/);
  assert.throws(() => parseRepo('../evil'), /GitHub repo address/);
  assert.throws(() => parseRepo('-flag/repo'), /GitHub repo address/);
  assert.throws(() => parseRepo('https://-host/team/specs'), /GitHub repo address/);
});

test('git errors become offline, sign-in, missing or error', () => {
  assert.equal(classify({ stderr: "fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com" }).status, 'offline');
  assert.equal(classify({ stderr: 'fatal: could not read Username for https://github.com: terminal prompts disabled' }).status, 'auth');
  assert.equal(classify({ stderr: 'git@ghe: Permission denied (publickey).\nfatal: Could not read from remote repository.' }).status, 'auth');
  assert.equal(classify({ stderr: 'remote: Repository not found.' }).status, 'missing');
});

test('first sync clones the whole tree, then follows new commits on the remote', async () => {
  const o = origin();
  const kb = store(o);
  const source = kb.add({ url: 'acme/ai-context' });
  await kb.sync(source.id);
  let s = kb.get(source.id);
  assert.equal(s.status, 'ready', s.message);
  assert.equal(s.resolvedBranch, 'main');
  assert.equal(fs.readFileSync(path.join(kb.dirOf(s), 'specs', 'api.md'), 'utf8').replace(/\r\n/g, '\n'), 'v1\n');
  assert.ok(s.sizeBytes > 0);
  const first = s.commit;
  o.commit('specs/api.md', 'v2\n', 'second');
  await kb.sync(source.id);
  s = kb.get(source.id);
  assert.notEqual(s.commit, first);
  assert.equal(fs.readFileSync(path.join(kb.dirOf(s), 'specs', 'api.md'), 'utf8').replace(/\r\n/g, '\n'), 'v2\n');
  assert.equal(s.subject, 'second');
});

test('local edits are never overwritten; discarding them lets the update through', async () => {
  const o = origin();
  const kb = store(o);
  const { id } = kb.add({ url: 'acme/ai-context' });
  await kb.sync(id);
  const dir = kb.dirOf(kb.get(id));
  fs.writeFileSync(path.join(dir, 'README.md'), '# edited by an agent\n');
  o.commit('specs/api.md', 'v2\n', 'second');
  await kb.sync(id);
  assert.equal(kb.get(id).status, 'local-changes');
  assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), '# edited by an agent\n');
  assert.equal(fs.readFileSync(path.join(dir, 'specs', 'api.md'), 'utf8').replace(/\r\n/g, '\n'), 'v1\n');
  await kb.discardLocalChanges(id);
  assert.equal(kb.get(id).status, 'ready');
  assert.equal(fs.readFileSync(path.join(dir, 'specs', 'api.md'), 'utf8').replace(/\r\n/g, '\n'), 'v2\n');
});

test('offline keeps the last copy and says so; sign-in failures name the gh command for the host', async () => {
  const o = origin();
  let offline = false;
  const kb = store(o, { git: (args, opts) => (offline && args[0] === 'ls-remote' ? Promise.reject(Object.assign(new Error('fail'), { stderr: 'Could not resolve host: github.com' })) : runGit(args, opts)) });
  const { id } = kb.add({ url: 'acme/ai-context', scope: 'projects', projects: ['p1'] });
  await kb.sync(id);
  offline = true;
  await kb.sync(id);
  assert.equal(kb.get(id).status, 'offline');
  assert.ok(fs.existsSync(path.join(kb.dirOf(kb.get(id)), 'README.md')));
  assert.match(kb.promptNote('p1'), /offline copy/);

  const auth = store(o, { git: () => Promise.reject(Object.assign(new Error('x'), { stderr: 'fatal: could not read Username for https://ghe.corp.example: terminal prompts disabled' })) });
  const ghe = auth.add({ url: 'https://ghe.corp.example/team/specs' });
  await auth.sync(ghe.id);
  assert.equal(auth.get(ghe.id).status, 'auth');
  assert.match(auth.get(ghe.id).message, /gh auth login --hostname ghe\.corp\.example/);
});

test('links: every project or chosen ones; the prompt note lists paths, and the top level on a fresh session', async () => {
  const o = origin();
  const kb = store(o);
  const { id } = kb.add({ url: 'acme/ai-context', scope: 'projects', projects: ['p1'] });
  await kb.sync(id);
  assert.deepEqual(kb.dirsFor('p1'), [kb.dirOf(kb.get(id))]);
  assert.deepEqual(kb.dirsFor('p2'), []);
  assert.equal(kb.promptNote('p2'), '');
  const note = kb.promptNote('p1', { fresh: true });
  assert.match(note, /acme\/ai-context \(main, commit [0-9a-f]{7}/);
  assert.match(note, /Top level: README\.md, specs\//);
  assert.match(note, /read-only reference/);
  assert.doesNotMatch(kb.promptNote('p1'), /Top level/);
  kb.update(id, { scope: 'all' });
  assert.equal(kb.dirsFor('p2').length, 1);
  // Adding the same repo again widens its links instead of making a second copy.
  kb.update(id, { scope: 'projects', projects: ['p1'] });
  kb.add({ url: 'https://github.com/acme/ai-context', scope: 'projects', projects: ['p3'] });
  assert.equal(kb.list().length, 1);
  assert.deepEqual(kb.get(id).projects, ['p1', 'p3']);
});

test('sync waits while a linked project has a running turn; removing deletes the copy', async () => {
  const o = origin();
  let busy = true;
  const kb = store(o, { isBusy: () => busy });
  const { id } = kb.add({ url: 'acme/ai-context' });
  await kb.sync(id);
  assert.equal(kb.get(id).deferred, true);
  assert.equal(kb.hasCheckout(kb.get(id)), false);
  busy = false;
  await kb.sync(id);
  const dir = kb.dirOf(kb.get(id));
  assert.ok(fs.existsSync(dir));
  assert.equal(kb.remove(id), true);
  assert.equal(fs.existsSync(dir), false);
  assert.deepEqual(new KnowledgeStore({ file: kb.file, root: kb.root }).list(), []);
});

test('the interval and back-off decide when a repo is due', () => {
  let now = Date.parse('2026-12-07T10:00:00Z');
  const kb = store({ bare: '/nowhere' }, { now: () => now });
  const s = { lastAttempt: '2026-12-07T10:00:00Z', status: 'ready' };
  now += 29 * 60000; assert.equal(kb.due(s), false);
  now += 60000; assert.equal(kb.due(s), true);
  const failing = { lastAttempt: '2026-12-07T10:30:00Z', status: 'offline', failures: 1 };
  now = Date.parse('2026-12-07T10:35:00Z'); assert.equal(kb.due(failing), true, 'first retry after 5 minutes');
  failing.failures = 3; assert.equal(kb.due(failing), false, 'third failure waits 20 minutes');
  kb.setSyncMinutes(0); assert.equal(kb.due(s), false, 'manual only');
});

test('linked knowledge folders reach Claude Code (--add-dir before --model) and Antigravity', () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-engine-'));
  const kbA = path.join(os.tmpdir(), 'kb-a'), kbB = path.join(os.tmpdir(), 'kb-b');
  for (const permissionMode of ['auto', 'fullAccess']) {
    const engine = new StreamEngine({ cwd, permissionMode, locateImpl: (agent) => ({ agent, path: `/fake/${agent}`, checked: [] }) });
    engine.knowledgeDirs = [kbA, kbB];
    const claude = engine.commandFor('claude', 'hello', [], { model: 'claude-opus-5-5' });
    const at = claude.args.indexOf('--add-dir');
    assert.deepEqual(claude.args.slice(at, at + 4), ['--add-dir', kbA, kbB, '--model'], permissionMode);
    const agy = engine.commandFor('gemini', 'hello', [], { model: 'gemini-4-neon' });
    const dirs = agy.args.flatMap((arg, i) => (arg === '--add-dir' ? [agy.args[i + 1]] : []));
    assert.deepEqual(dirs, [cwd, kbA, kbB]);
    engine.knowledgeDirs = [];
    assert.equal(engine.commandFor('claude', 'hello', [], { model: 'claude-opus-5-5' }).args.includes('--add-dir'), false);
  }
  fs.rmSync(cwd, { recursive: true, force: true });
});

test('team skills stay scoped to the linked project and require review again when a script changes', async t => {
  const o = origin();
  const kb = store(o);
  t.after(() => {
    fs.rmSync(o.base, { recursive: true, force: true });
    fs.rmSync(path.dirname(kb.file), { recursive: true, force: true });
  });
  const { id } = kb.add({ url: 'acme/ai-context', scope: 'projects', projects: ['p1'] });
  assert.equal(kb.skillsTrustStatus(kb.get(id)), '', 'a repo without a checkout yet has no skills trust status');
  await kb.sync(id);
  const source = kb.get(id);
  assert.equal(kb.skillsTrustStatus(source), '', 'a repo without skills/ or .agents/skills/ has no skills trust status');
  const root = path.join(kb.dirOf(source), '.agents', 'skills', 'team-example');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'SKILL.md'), '---\nname: team-example\ndescription: Check documentation\n---\nSee helper.sh.\n');
  const script = path.join(root, 'helper.sh');
  fs.writeFileSync(script, 'echo reviewed\n');
  const review = kb.reviewSkills(id);
  assert.deepEqual(kb.skillRootsFor('p1'), []);
  kb.setSkillsTrust(id, review.digest);
  assert.equal(kb.skillsTrustStatus(source), 'trusted');
  assert.deepEqual(kb.skillRootsFor('p2'), []);
  const opts = { teamSkillRoots: kb.skillRootsFor('p1'), workspaceDir: '', home: path.dirname(kb.file), bundledDir: '' };
  const { discoverSkills, resolveAttachedSkillNotes } = require('../lib/skills-catalog.ts');
  assert.equal(discoverSkills(opts).skills.find(skill => skill.name === 'team-example').origin, 'team');
  assert.match(resolveAttachedSkillNotes('use skill team-example', 'codex', opts), /SKILL\.md/);
  fs.writeFileSync(script, 'echo updated\n');
  assert.equal(kb.skillsTrustStatus(source), 'changed');
  assert.deepEqual(kb.skillRootsFor('p1'), []);
  assert.throws(() => kb.setSkillsTrust(id, review.digest), /changed/);
  const text = require('../lib/team-skills.ts').teamSkillsReviewText(kb.reviewSkills(id), kb.previouslyReviewedSkills(source));
  assert.match(text, /- echo reviewed\n\+ echo updated/);
  kb.setSkillsTrust(id, kb.reviewSkills(id).digest);
  kb.setSkillsTrust(id);
  assert.deepEqual(kb.skillRootsFor('p1'), []);
});
