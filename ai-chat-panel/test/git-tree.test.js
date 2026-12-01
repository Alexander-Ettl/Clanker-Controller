'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const gitTree = require('../lib/git-tree');
const { SchedulerQueue } = require('../lib/scheduler-queue');
const { ChatStore } = require('../lib/chat-store');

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
