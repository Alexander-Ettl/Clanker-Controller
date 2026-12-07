'use strict';

// Phase 4 verification: validates docs/plans/v0.5-slice2-routine.md parses cleanly,
// dry-runs against a real temp git repo + fake HostAdapter, and verifies SchedulerQueue recurring routine launches.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseRoutineMarkdown } = require('../lib/routine-parser.js');
const { RoutineRunner } = require('../lib/routine-runner.js');
const { SchedulerQueue } = require('../lib/scheduler-queue.js');

const SLICE2_ROUTINE = path.resolve(__dirname, '..', '..', 'docs', 'plans', 'v0.5-slice2-routine.md');
const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

test('docs/plans/v0.5-slice2-routine.md parses cleanly and dry-runs end-to-end on a temp git repo', async (t) => {
  const md = fs.readFileSync(SLICE2_ROUTINE, 'utf8');
  const parsed = parseRoutineMarkdown(md, { sourcePath: SLICE2_ROUTINE, baseDir: path.dirname(SLICE2_ROUTINE) });
  assert.equal(parsed.ok, true, `Slice 2 routine parse errors: ${JSON.stringify(parsed.errors)}`);
  assert.equal(parsed.routine.id, 'v0.5-slice2-clankerd');
  assert.equal(parsed.routine.steps.length, 3);
  assert.deepEqual(parsed.routine.steps.map((s) => s.kind), ['split', 'merge', 'gate']);
  assert.equal(parsed.routine.steps[0].lanes.length, 3);

  // Swap gate commands to a portable offline Node check for the temp-repo dry run (works on Linux & Windows)
  const dryRoutine = JSON.parse(JSON.stringify(parsed.routine));
  dryRoutine.steps[2].commands = [
    'node -e "const fs=require(\'fs\'); for (const f of [\'rust/clankerd/src/lib.rs\',\'rust/clanker-core/src/run.rs\',\'ai-chat-panel/lib/acp-bridge.js\']) if (!fs.existsSync(f)) process.exit(1)"',
  ];

  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'slice2-dry-')));
  const repo = path.join(base, 'repo');
  const sessionDir = path.join(base, 'session');
  const managed = path.join(base, 'managed');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* windows temp cleanup */ } });

  git(['init', '-q', '-b', 'main'], repo);
  git(['config', 'user.email', 't@t'], repo);
  git(['config', 'user.name', 'T'], repo);
  fs.writeFileSync(path.join(repo, 'README.md'), 'Clanker\n');
  git(['add', '.'], repo);
  git(['commit', '-qm', 'init'], repo);

  const laneFiles = {
    w1: 'rust/clankerd/src/lib.rs',
    w2: 'rust/clanker-core/src/run.rs',
    w3: 'ai-chat-panel/lib/acp-bridge.js',
  };

  const runner = new RoutineRunner({
    sessionDir,
    hostAdapter: {
      gitEnv: { ...process.env, CLANKER_WORKTREES: managed },
      async runTurn({ lane, workspaceDir }) {
        const target = path.join(workspaceDir, laneFiles[lane.id]);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, `// ${lane.id}\n`, 'utf8');
        return { ok: true, summary: `Implemented ${lane.id}` };
      },
    },
  });

  const run = runner.start({ routine: dryRoutine, parentChatId: 'chat-slice2', projectId: 'proj-1', repoRoot: repo, trustApproved: true });
  const done = await runner.waitForSettled(run.runId, { timeoutMs: 20_000 });
  assert.equal(done.status, 'done', `expected done, got ${done.status}: ${done.error || done.endReason}`);
  assert.equal(fs.existsSync(path.join(repo, 'rust/clankerd/src/lib.rs')), false, 'main untouched');
  assert.equal(fs.existsSync(path.join(done.stagingWorktree.path, 'rust/clankerd/src/lib.rs')), true);
  assert.equal(fs.existsSync(path.join(done.stagingWorktree.path, 'rust/clanker-core/src/run.rs')), true);
  assert.equal(fs.existsSync(path.join(done.stagingWorktree.path, 'ai-chat-panel/lib/acp-bridge.js')), true);
});

test('SchedulerQueue persists recurring routinePath launches with bounded recurrence and cancellation', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rtn-sched-'));
  t.after(() => { try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* windows temp cleanup */ } });
  const queue = new SchedulerQueue({ workspaceDir: base, sessionDir: path.join(base, 'session') });
  const firstAt = new Date(Date.now() + 60_000).toISOString();
  const saved = await queue.enqueue({
    model: 'auto',
    modelId: 'auto',
    prompt: 'Routine: Nightly Check',
    chatId: 'c1',
    projectId: 'p1',
    routinePath: SLICE2_ROUTINE,
    dispatchTrigger: 'fixed-time',
    dispatchTime: firstAt,
    recurrence: { everyMinutes: 60, maxRuns: 5 },
  });
  assert.equal(saved.routinePath, SLICE2_ROUTINE);
  assert.equal(saved.recurrence.everyMinutes, 60);
  assert.equal(saved.recurrence.maxRuns, 5);

  // Completing occurrence #1 schedules occurrence #2 carrying the same routinePath
  await queue.markDispatched(saved.id);
  await queue.markCompleted(saved.id, 'Started routine (rtn_1)');
  await queue.reload();
  const next = queue.tasks.find((item) => item.status === 'pending');
  assert.ok(next, 'next recurring occurrence scheduled');
  assert.equal(next.recurrence.run, 2);
  assert.equal(next.routinePath, SLICE2_ROUTINE);

  // Stopping repeating tasks cancels future occurrences cleanly
  const stopped = await queue.stopRepeating('c1');
  assert.equal(stopped, 1);
  await queue.reload();
  assert.equal(queue.tasks.filter((item) => item.status === 'pending').length, 0);
});
