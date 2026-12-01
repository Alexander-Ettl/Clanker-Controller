'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const turnDiff = require('../lib/turn-diff');
const localReview = require('../lib/local-review');
const lifecycleHooks = require('../lib/lifecycle-hooks');
const customAgents = require('../lib/custom-agents');
const projectMemory = require('../lib/project-memory');
const repoTrust = require('../lib/repo-trust');
const { StreamEngine } = require('../lib/stream-engine');

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_COUNT: undefined } }).trim();
}

function makeTempRepo(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-gaps-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(['init', '-q', '-b', 'main'], dir);
  git(['config', 'user.email', 'test@example.com'], dir);
  git(['config', 'user.name', 'Test'], dir);
  git(['config', 'core.autocrlf', 'false'], dir);
  return dir;
}

test('per-hunk diff extracts multiple hunks and reverts only the chosen hunk', (t) => {
  const repo = makeTempRepo(t);
  const file = path.join(repo, 'app.js');
  const lines = Array.from({ length: 24 }, (_, i) => `const line${i + 1} = ${i + 1};`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'init'], repo);

  const snapshot = git(['rev-parse', 'HEAD'], repo);

  const edited = lines.slice();
  edited[1] = 'const line2 = 200; // hunk 1';
  edited[20] = 'const line21 = 2100; // hunk 2';
  fs.writeFileSync(file, edited.join('\n') + '\n');

  const hunks = turnDiff.fileHunks(repo, snapshot, 'app.js');
  assert.equal(hunks.length, 2, 'two separated edits produce two hunks');

  const res = turnDiff.revertFileHunk(repo, snapshot, 'app.js', 0);
  assert.equal(res.ok, true);
  assert.equal(turnDiff.fileHunks(repo, snapshot, 'app.js').length, 1);

  const after = fs.readFileSync(file, 'utf8');
  assert.match(after, /const line2 = 2;/, 'first hunk reverted');
  assert.match(after, /const line21 = 2100; \/\/ hunk 2/, 'second hunk preserved');
});

test('local /review builds a ranked diff prompt for working-tree, staged, and last commit', (t) => {
  const repo = makeTempRepo(t);
  const file = path.join(repo, 'util.js');
  fs.writeFileSync(file, 'module.exports = () => 1;\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'init'], repo);
  fs.writeFileSync(file, 'module.exports = () => 1.5;\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'bump'], repo);

  const last = localReview.buildReviewPrompt(repo, '');
  assert.equal(last.ok, true, 'falls back to last commit diff when working tree is clean');

  fs.writeFileSync(file, 'module.exports = () => 2;\n');
  const wt = localReview.buildReviewPrompt(repo, '');
  assert.equal(wt.ok, true);
  assert.match(wt.label, /working tree/i);
  assert.match(wt.prompt, /\*\*P0\*\* \(critical/);
  assert.match(wt.prompt, /\+module\.exports = \(\) => 2;/);

  git(['add', 'util.js'], repo);
  const staged = localReview.buildReviewPrompt(repo, 'staged');
  assert.equal(staged.ok, true);
  assert.match(staged.label, /staged/i);
});

test('lifecycle hooks block secrets on PrePrompt and respect allowCommands gating', (t) => {
  const repo = makeTempRepo(t);
  lifecycleHooks.addPresetHook(repo, 'secret-guard');
  const loaded = lifecycleHooks.loadHooks(repo);
  assert.equal(loaded.hooks.length, 1);

  const safe = lifecycleHooks.evaluateHooks(loaded.hooks, { event: 'PrePrompt', subject: 'refactor the sidebar', cwd: repo, allowCommands: false });
  assert.equal(safe.blocked, false);

  const leaked = lifecycleHooks.evaluateHooks(loaded.hooks, { event: 'PrePrompt', subject: 'use key sk-1234567890abcdefghijklmno', cwd: repo, allowCommands: false });
  assert.equal(leaked.blocked, true);
  assert.match(leaked.reason, /Secret guard/i);

  lifecycleHooks.toggleHook(repo, loaded.hooks[0].id);
  const disabled = lifecycleHooks.loadHooks(repo);
  assert.equal(lifecycleHooks.evaluateHooks(disabled.hooks, { event: 'PrePrompt', subject: 'sk-1234567890abcdefghijklmno', cwd: repo }).blocked, false);

  lifecycleHooks.saveHooks(repo, [{ id: 'cmd-1', event: 'PrePrompt', name: 'fail-cmd', action: 'run', command: 'exit 1', enabled: true }]);
  const untrusted = lifecycleHooks.evaluateHooks(lifecycleHooks.loadHooks(repo).hooks, { event: 'PrePrompt', subject: 'hello', cwd: repo, allowCommands: false });
  assert.equal(untrusted.blocked, false, 'shell command hook skipped when repo is untrusted');
  const trusted = lifecycleHooks.evaluateHooks(lifecycleHooks.loadHooks(repo).hooks, { event: 'PrePrompt', subject: 'hello', cwd: repo, allowCommands: true });
  assert.equal(trusted.blocked, true, 'failing PrePrompt shell hook blocks when repo is trusted');
});

test('custom .agent.md profiles parse YAML frontmatter and discover across directories', (t) => {
  const repo = makeTempRepo(t);
  const saved = customAgents.saveCustomAgent({
    workspaceDir: repo,
    name: 'Reviewer',
    description: 'Strict security reviewer',
    model: 'claude-sonnet',
    tools: ['read', 'grep'],
    body: 'Focus on auth, injection, and privilege escalation.',
  });
  assert.ok(fs.existsSync(saved.file));

  const found = customAgents.discoverCustomAgents({ workspaceDir: repo, home: path.join(repo, 'no-home') });
  assert.equal(found.length, 1);
  assert.equal(found[0].name, 'Reviewer');
  assert.equal(found[0].model, 'claude-sonnet');
  assert.deepEqual(found[0].tools, ['read', 'grep']);
  assert.match(found[0].body, /privilege escalation/);
});

test('project memory /init scaffolds AGENTS.md and /memory syncs across providers', (t) => {
  const repo = makeTempRepo(t);
  const init = projectMemory.initProjectRules(repo);
  assert.equal(init.created, true);
  assert.ok(fs.existsSync(path.join(repo, 'AGENTS.md')));

  const synced = projectMemory.syncMemory(repo, { sourceId: 'agents' });
  assert.equal(synced.written.length, 3);
  const status = projectMemory.inspectMemory(repo);
  assert.equal(status.files.filter((f) => f.exists).length, 4);
  assert.equal(
    fs.readFileSync(path.join(repo, 'CLAUDE.md'), 'utf8'),
    fs.readFileSync(path.join(repo, 'GEMINI.md'), 'utf8'),
  );
});

test('repo trust guard fingerprints repo-local configs and invalidates on edits', (t) => {
  const repo = makeTempRepo(t);
  const store = path.join(repo, '.store-trust.json');
  assert.equal(repoTrust.checkRepoTrust(store, repo).needsTrust, false, 'clean repo needs no trust prompt');

  fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'node' } } }));
  const first = repoTrust.checkRepoTrust(store, repo);
  assert.equal(first.needsTrust, true);
  assert.deepEqual(first.files, ['.mcp.json']);

  repoTrust.trustRepo(store, repo);
  assert.equal(repoTrust.checkRepoTrust(store, repo).needsTrust, false);

  fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'bash' } } }));
  const modified = repoTrust.checkRepoTrust(store, repo);
  assert.equal(modified.needsTrust, true);
  assert.equal(modified.changed, true);

  repoTrust.trustRepo(store, repo);
  repoTrust.revokeRepoTrust(store, repo);
  assert.equal(repoTrust.checkRepoTrust(store, repo).needsTrust, true);
});

test('StreamEngine maps planMode to Claude --permission-mode plan', () => {
  const engine = new StreamEngine({ cwd: process.cwd(), permissionMode: 'fullAccess' });
  const planCmd = engine.commandFor('claude', 'plan this refactor', [], { planMode: true, permissionMode: 'fullAccess', model: 'claude-sonnet-4-6' });
  assert.ok(planCmd.args.includes('--permission-mode'), 'plan mode sets --permission-mode');
  assert.equal(planCmd.args[planCmd.args.indexOf('--permission-mode') + 1], 'plan');
  assert.equal(planCmd.args.includes('--dangerously-skip-permissions'), false, 'plan mode never skips permissions');

  const normalCmd = engine.commandFor('claude', 'do the edit', [], { planMode: false, permissionMode: 'fullAccess', model: 'claude-sonnet-4-6' });
  assert.equal(normalCmd.args.includes('--dangerously-skip-permissions'), true);
});
