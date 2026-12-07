'use strict';

// End-to-end offline tests for RoutineRunner on real temporary git repos with a fake HostAdapter.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseRoutineMarkdown, compileAdHocSplit } = require('../lib/routine-parser.js');
const { RoutineRunner } = require('../lib/routine-runner.js');

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const write = (root, rel, text) => {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
};

function makeFixture(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rtn-run-')));
  const repo = path.join(base, 'repo');
  const sessionDir = path.join(base, 'session');
  const managedDir = path.join(base, 'managed');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  git(['init', '-q', '-b', 'main'], repo);
  git(['config', 'user.email', 'test@local'], repo);
  git(['config', 'user.name', 'Test'], repo);
  git(['config', 'core.autocrlf', 'false'], repo);
  write(repo, 'README.md', '# Repo\n');
  write(repo, 'shared.txt', 'line 1\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'initial'], repo);
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* windows temp cleanup */ } });
  return { base, repo, sessionDir, gitEnv: { ...process.env, CLANKER_WORKTREES: managedDir } };
}

test('3-lane parallel split edits disjoint files, verifies allowlists, merges into staging trunk, and passes gate', async (t) => {
  const f = makeFixture(t);
  const envSeen = {};
  const runner = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: {
      gitEnv: f.gitEnv,
      async runTurn({ lane, workspaceDir, env, onStarted, onTool }) {
        envSeen[lane.id] = env;
        onStarted?.({ chatId: `chat-${lane.id}` });
        onTool?.('write_file');
        write(workspaceDir, `src/${lane.id}.txt`, `hello from ${lane.id}\n`);
        return { ok: true, summary: `Wrote src/${lane.id}.txt` };
      },
    },
  });

  const md = `---
id: three-lanes
title: Three Parallel Lanes
maxParallel: 3
env.CARGO_TARGET_DIR: /tmp/shared-target
---

## [split] work: Fan out 3 workers
### w1: Worker 1
> allow: src/w1.txt
> env.CARGO_TARGET_DIR: \${CARGO_TARGET_DIR}-\${LANE}
Write w1.

### w2: Worker 2
> allow: src/w2.txt
Write w2.

### w3: Worker 3
> allow: src/w3.txt
Write w3.

## [merge] join: Merge all workers
> strategy: no-ff

## [gate] check: Verify files exist
> cmd: node -e "const fs=require('fs'); for (const f of ['src/w1.txt','src/w2.txt','src/w3.txt']) if (!fs.existsSync(f)) process.exit(1)"
`;
  const parsed = parseRoutineMarkdown(md);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));

  const started = runner.start({ routine: parsed.routine, parentChatId: 'parent-1', projectId: 'proj-1', repoRoot: f.repo });
  assert.equal(started.status, 'awaiting_gate_trust', 'routine with shell gate requires gate-trust approval first');

  runner.approveGateTrust(started.runId, { remember: true });
  const done = await runner.waitForSettled(started.runId, { timeoutMs: 15_000 });
  assert.equal(done.status, 'done', `expected done, got ${done.status}: ${done.error || done.endReason}`);
  assert.equal(envSeen.w1.CARGO_TARGET_DIR, '/tmp/shared-target-w1', 'per-lane env templating expanded');
  assert.equal(fs.existsSync(path.join(f.repo, 'src/w1.txt')), false, 'main repo working tree stays untouched');
  assert.equal(fs.existsSync(path.join(done.stagingWorktree.path, 'src/w1.txt')), true);
  assert.equal(fs.existsSync(path.join(done.stagingWorktree.path, 'src/w2.txt')), true);
  assert.equal(fs.existsSync(path.join(done.stagingWorktree.path, 'src/w3.txt')), true);
  assert.equal(done.stepStates.check.gateResults[0].ok, true);
  assert.equal(fs.existsSync(done.stepStates.check.gateResults[0].logPath), true, 'gate log file saved under _work/');

  // Second run with the same gate fingerprint should be auto-trusted!
  const second = runner.start({ routine: parsed.routine, parentChatId: 'parent-1', projectId: 'proj-1', repoRoot: f.repo });
  assert.equal(second.status, 'running', 'remembered trust hash auto-approves identical gates');
  const secondDone = await runner.waitForSettled(second.runId, { timeoutMs: 15_000 });
  assert.equal(secondDone.status, 'done');
});

test('allowlist violation pauses the lane and refuses to merge disallowed edits', async (t) => {
  const f = makeFixture(t);
  const runner = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: {
      gitEnv: f.gitEnv,
      async runTurn({ workspaceDir }) {
        write(workspaceDir, 'forbidden/oops.txt', 'bad\n');
        return { ok: true, summary: 'Edited forbidden file' };
      },
    },
  });

  const ir = compileAdHocSplit({
    title: 'Scope Guard',
    lanes: [{ id: 'w1', prompt: 'edit', allow: ['allowed/**'] }],
    merge: true,
  });
  const started = runner.start({ routine: ir, parentChatId: 'p1', repoRoot: f.repo });
  const settled = await runner.waitForSettled(started.runId, { timeoutMs: 10_000 });
  assert.equal(settled.status, 'paused');
  assert.equal(settled.lanes.w1.status, 'failed');
  assert.match(settled.lanes.w1.violations[0], /Outside allowlist: forbidden\/oops\.txt/);
  assert.equal(settled.stepStates['merge-1'].status, 'pending', 'merge never ran');
});

test('merge conflict pauses in waiting_conflict with conflicted files and resumes after resolution', async (t) => {
  const f = makeFixture(t);
  const runner = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: {
      gitEnv: f.gitEnv,
      async runTurn({ lane, workspaceDir }) {
        write(workspaceDir, 'shared.txt', `conflict edit from ${lane.id}\n`);
        return { ok: true };
      },
    },
  });

  const ir = compileAdHocSplit({
    title: 'Conflict Test',
    lanes: [{ id: 'w1', prompt: 'edit shared' }, { id: 'w2', prompt: 'edit shared differently' }],
    merge: true,
  });
  const started = runner.start({ routine: ir, parentChatId: 'p1', repoRoot: f.repo });
  const conflicted = await runner.waitForSettled(started.runId, { timeoutMs: 15_000 });
  assert.equal(conflicted.status, 'waiting_conflict');
  assert.ok(conflicted.conflict);
  assert.equal(conflicted.conflict.laneId, 'w2');
  assert.ok(conflicted.conflict.files.includes('shared.txt'), `expected shared.txt in ${JSON.stringify(conflicted.conflict.files)}`);

  // Manually resolve conflict on w2 by merging staging into w2 with ours/theirs, then resume!
  const w2Path = conflicted.lanes.w2.worktree.path;
  write(w2Path, 'shared.txt', 'conflict edit from w1\n');
  git(['add', '-A'], w2Path);
  git(['commit', '-qm', 'align with w1'], w2Path);
  // Make w2 fast-forwardable by resetting to staging branch + clean commit
  git(['reset', '--hard', conflicted.stagingWorktree.branch], w2Path);
  write(w2Path, 'shared.txt', 'resolved cleanly\n');
  git(['add', '-A'], w2Path);
  git(['commit', '-qm', 'resolved'], w2Path);

  runner.conflictResolved(conflicted.runId);
  const finished = await runner.waitForSettled(conflicted.runId, { timeoutMs: 15_000 });
  assert.equal(finished.status, 'done');
  assert.equal(fs.readFileSync(path.join(finished.stagingWorktree.path, 'shared.txt'), 'utf8'), 'resolved cleanly\n');
});

test('crash reconciliation pauses persisted running routine on reboot and refuses protected staging branch', async (t) => {
  const f = makeFixture(t);
  const ir = compileAdHocSplit({ lanes: [{ id: 'w1', prompt: 'hi' }], merge: false });
  ir.stagingBranch = 'main';
  const runner1 = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: { gitEnv: f.gitEnv, async runTurn() { return { ok: true }; } },
  });
  assert.throws(() => runner1.start({ routine: ir, parentChatId: 'p1', repoRoot: f.repo }), /protected branch/);

  // Simulate an in-flight persisted run before crash
  const safeIr = compileAdHocSplit({ lanes: [{ id: 'w1', prompt: 'hi' }], merge: false });
  let releaseTurn;
  let turnStartedResolve;
  const turnStarted = new Promise((r) => { turnStartedResolve = r; });
  const holdPromise = new Promise((r) => { releaseTurn = r; });
  t.after(() => releaseTurn?.());
  const runner2 = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: {
      gitEnv: f.gitEnv,
      async runTurn() { turnStartedResolve(); await holdPromise; return { ok: true }; },
    },
  });
  const running = runner2.start({ routine: safeIr, parentChatId: 'p1', repoRoot: f.repo });
  // Wait deterministically until staging + lane worktree creation finish and runTurn is in flight
  await turnStarted;
  assert.equal(runner2.get(running.runId).status, 'running');

  // Boot a fresh RoutineRunner against the same sessionDir (simulates window reload/crash)
  const runner3 = new RoutineRunner({
    sessionDir: f.sessionDir,
    hostAdapter: { gitEnv: f.gitEnv, async runTurn() { return { ok: true }; } },
  });
  const recovered = runner3.get(running.runId);
  assert.equal(recovered.status, 'paused');
  assert.match(recovered.endReason, /Interrupted by window reload or restart/);

  // Resume on runner3 completes cleanly
  runner3.resume(running.runId);
  const done = await runner3.waitForSettled(running.runId, { timeoutMs: 10_000 });
  assert.equal(done.status, 'done');
  releaseTurn();
});
