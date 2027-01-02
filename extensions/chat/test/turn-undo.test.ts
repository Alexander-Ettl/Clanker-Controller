'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { planUndo, applyUndo, fileCount, parseNameStatus } = require('../lib/turn-undo.ts');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const read = (root, name) => fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');
const run = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

test('parseNameStatus: NUL-separated status and path pairs', () => {
  assert.deepEqual(parseNameStatus('M\0a b.txt\0D\0gone.txt\0'), [['M', 'a b.txt'], ['D', 'gone.txt']]);
});

test('undo: puts back what the turn changed and leaves the rest alone', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'turn-undo-')));
  try {
    run(['init', '-q'], root);
    run(['config', 'user.email', 't@t'], root);
    run(['config', 'user.name', 't'], root);
    fs.writeFileSync(path.join(root, 'a.txt'), 'a1\n');
    fs.writeFileSync(path.join(root, 'b.txt'), 'b1\n');
    fs.writeFileSync(path.join(root, 'c.txt'), 'c1\n');
    run(['add', '.'], root);
    run(['commit', '-qm', 'base'], root);
    fs.writeFileSync(path.join(root, 'b.txt'), 'b-dirty\n');
    fs.writeFileSync(path.join(root, 'mine.txt'), 'mine\n');
    await sleep(60);
    const startedAt = Date.now();
    const snapshot = run(['stash', 'create'], root);
    // File times come from a coarser clock than Date.now() (a few ms on Linux, up to ~16 ms on NTFS), so a file written
    // right after startedAt can look older than the turn. A real agent never writes that fast.
    await sleep(60);

    fs.writeFileSync(path.join(root, 'a.txt'), 'a-agent\n');
    fs.rmSync(path.join(root, 'b.txt'));
    fs.writeFileSync(path.join(root, 'new.txt'), 'n\n');
    fs.writeFileSync(path.join(root, 'mine.txt'), 'mine+agent\n');

    const plans = planUndo([[root, snapshot]], startedAt);
    assert.equal(fileCount(plans), 3);
    const done = applyUndo(plans);
    assert.deepEqual([done.restored, done.removed, done.failed.length], [2, 1, 0]);
    assert.equal(read(root, 'a.txt'), 'a1\n');
    assert.equal(read(root, 'b.txt'), 'b-dirty\n');
    assert.equal(read(root, 'c.txt'), 'c1\n');
    assert.equal(fs.existsSync(path.join(root, 'new.txt')), false);
    assert.equal(read(root, 'mine.txt'), 'mine+agent\n'); // untracked and pre-existing: never deleted
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('undo: new files from before the turn come back after a clean, and the user hears what a reset discarded', async () => {
  const { summarizeTurn } = require('../lib/turn-diff.ts');
  const { lostFiles } = require('../lib/shared-folder.ts');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'turn-undo-')));
  try {
    run(['init', '-q'], root);
    run(['config', 'user.email', 't@t'], root);
    run(['config', 'user.name', 't'], root);
    fs.writeFileSync(path.join(root, 'a.txt'), 'a1\n');
    fs.writeFileSync(path.join(root, 'b.txt'), 'b1\n');
    run(['add', '.'], root);
    run(['commit', '-qm', 'base'], root);
    fs.writeFileSync(path.join(root, 'a.txt'), 'theirs\n');
    fs.writeFileSync(path.join(root, 'new one.txt'), 'x\ny\n');
    // What the core does before a turn: a stash without new files, and a full copy.
    const snapshot = run(['stash', 'create'], root);
    run(['add', '-A'], root);
    const kept = run(['commit-tree', run(['write-tree'], root), '-p', 'HEAD', '-m', 'kept'], root);
    run(['reset', '-q'], root);
    await sleep(60);
    const startedAt = Date.now();
    await sleep(60);
    run(['reset', '-q', '--hard'], root);
    run(['clean', '-fdq'], root);
    fs.writeFileSync(path.join(root, 'b.txt'), 'agent\n');

    const bases = [[root, snapshot, kept]];
    const plans = planUndo(bases, startedAt);
    assert.deepEqual(lostFiles(plans), ['a.txt', 'new one.txt']);
    const summary = summarizeTurn(bases, startedAt, root);
    assert.deepEqual(summary.files.map((f) => [f.path, f.status, f.del, f.snapshot]), [['a.txt', 'M', 1, snapshot], ['b.txt', 'M', 1, snapshot], ['new one.txt', 'D', 2, kept]]);
    assert.equal(summary.count, fileCount(plans));
    assert.deepEqual(applyUndo(plans), { restored: 3, removed: 0, failed: [] });
    assert.deepEqual(['a.txt', 'b.txt', 'new one.txt'].map((name) => read(root, name)), ['theirs\n', 'b1\n', 'x\ny\n']);
    assert.equal(run(['diff', '--cached', '--name-only'], root), '', 'nothing is staged');
    assert.equal(fileCount(planUndo(bases, startedAt)), 0);
    // A copy that is gone takes nothing from the rest.
    assert.deepEqual(planUndo([[root, snapshot, 'f'.repeat(40)]], startedAt)[0].revive, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('undo: a snapshot git no longer has is reported, not guessed at', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'turn-undo-')));
  try {
    run(['init', '-q'], root);
    const [plan] = planUndo([[root, '0'.repeat(40)]], Date.now());
    assert.equal(plan.missing, true);
    assert.equal(fileCount([plan]), 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('retry after partial undo preserves later edits to successfully restored paths', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'undo-retry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  run(['init', '-q'], root);
  fs.writeFileSync(path.join(root, 'a[1].txt'), 'before');
  run(['add', '.'], root);
  run(['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base'], root);
  fs.writeFileSync(path.join(root, 'a[1].txt'), 'after');
  fs.mkdirSync(path.join(root, 'blocked'));
  const first = applyUndo([{ root, snapshot: 'HEAD', restore: ['a[1].txt'], remove: ['blocked'] }]);
  assert.deepEqual(first.failed, [path.join(root, 'blocked')]);
  assert.equal(read(root, 'a[1].txt'), 'before');
  fs.writeFileSync(path.join(root, 'a[1].txt'), 'later edit');
  fs.rmdirSync(path.join(root, 'blocked'));
  fs.writeFileSync(path.join(root, 'blocked'), 'retry');
  const retry = planUndo([[root, 'HEAD']], 0, first.failed);
  assert.deepEqual(applyUndo(retry), { restored: 0, removed: 1, failed: [] });
  assert.equal(read(root, 'a[1].txt'), 'later edit');
});
