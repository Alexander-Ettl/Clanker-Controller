'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { wipApply, wipUndo, wipUpload, wipWorktree, looksSecret } = require('../lib/wip-handoff.ts');
const { arrivalBanner, arrivalBrief } = require('../lib/chat-sync.ts');

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_TERMINAL_PROMPT: '0',
    },
  }).trim();
}

function makeTwinRepos(t: any): { laptop: string; desktop: string; worktrees: string; head: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-wip-test-'));
  const laptop = path.join(root, 'laptop');
  const desktop = path.join(root, 'desktop');
  const worktrees = path.join(root, 'worktrees');
  fs.mkdirSync(laptop, { recursive: true });
  fs.mkdirSync(worktrees, { recursive: true });
  const prevWt = process.env.CLANKER_WORKTREES;
  process.env.CLANKER_WORKTREES = worktrees;
  t.after(() => {
    if (prevWt === undefined) delete process.env.CLANKER_WORKTREES;
    else process.env.CLANKER_WORKTREES = prevWt;
    fs.rmSync(root, { recursive: true, force: true });
  });

  git(laptop, ['init', '-b', 'main']);
  fs.writeFileSync(path.join(laptop, 'app.ts'), 'export const version = 1;\nexport const mode = "base";\n');
  fs.writeFileSync(path.join(laptop, 'other.ts'), 'export const untouched = true;\n');
  git(laptop, ['add', '.']);
  git(laptop, ['commit', '-m', 'init']);
  const head = git(laptop, ['rev-parse', 'HEAD']);
  git(root, ['clone', laptop, desktop]);
  return { laptop, desktop, worktrees, head };
}

function makeMockNodes() {
  const shelfWip = new Map<string, any>();
  return {
    shelfWip,
    call(method: string) {
      if (method === 'clanker/nodes.wip') {
        const err: any = new Error('unknown method clanker/nodes.wip');
        err.code = 'UNKNOWN_METHOD';
        return Promise.reject(err);
      }
      return Promise.reject(new Error(`unexpected call ${method}`));
    },
    link() {
      return {
        call(method: string, params: any) {
          assert.equal(method, 'clanker/hub.shelf');
          if (params.op === 'putWip') {
            shelfWip.set(params.id, {
              meta: {
                commit: params.commit,
                base: params.base,
                branch: params.branch,
                device: params.device,
                computer: params.computer,
                files: params.files || [],
                skipped: params.skipped || [],
                bytes: Buffer.from(params.bundle, 'base64').length,
                at: params.at || Date.now(),
              },
              bundle: params.bundle,
            });
            return Promise.resolve({ stored: true, commit: params.commit, base: params.base });
          }
          if (params.op === 'getWip') {
            const hit = shelfWip.get(params.id);
            return Promise.resolve(hit ? { found: true, ...hit } : { found: false });
          }
          if (params.op === 'clearWip') {
            shelfWip.delete(params.id);
            return Promise.resolve({ cleared: true });
          }
          return Promise.reject(new Error(`unexpected shelf op ${params.op}`));
        },
      };
    },
  };
}

test('secret detector filters env and key files while allowing templates', () => {
  assert.equal(looksSecret('.env'), true);
  assert.equal(looksSecret('apps/api/.env.local'), true);
  assert.equal(looksSecret('certs/server.pem'), true);
  assert.equal(looksSecret('.env.example'), false);
  assert.equal(looksSecret('extensions/chat/lib/wip-handoff.ts'), false);
});

test('auto-sync applies cleanly on clean matching tree, excludes secrets, and supports atomic Undo', async (t) => {
  const { laptop, desktop } = makeTwinRepos(t);
  const nodes = makeMockNodes();

  // Laptop edits tracked file, adds untracked file, and creates a secret .env file.
  fs.writeFileSync(path.join(laptop, 'app.ts'), 'export const version = 2;\nexport const mode = "wip";\n');
  fs.writeFileSync(path.join(laptop, 'notes.txt'), 'untracked wip note\n');
  fs.writeFileSync(path.join(laptop, '.env'), 'API_KEY=super-secret\n');

  const up = await wipUpload({ nodes, nodeId: 'hub', chatId: 'chat-1', dir: laptop, device: 'Zenbook' });
  assert.equal(up.stored, true);
  assert.equal(up.skipped.length, 1);
  assert.equal(up.skipped[0].path, '.env');
  assert.equal(up.skipped[0].reason, 'secret');

  // Desktop is clean on matching base commit -> auto-apply succeeds.
  const applied = await wipApply({ nodes, nodeId: 'hub', chatId: 'chat-1', dir: desktop, auto: true });
  assert.equal(applied.status, 'applied');
  assert.equal(applied.applied, true);
  assert.equal(applied.hasUndo, true);
  assert.match(fs.readFileSync(path.join(desktop, 'app.ts'), 'utf8'), /version = 2/);
  assert.equal(fs.readFileSync(path.join(desktop, 'notes.txt'), 'utf8'), 'untracked wip note\n');
  assert.equal(fs.existsSync(path.join(desktop, '.env')), false, 'secrets must never transfer');

  // Undo restores desktop cleanly while preserving HEAD.
  const undone = await wipUndo({ nodes, nodeId: 'hub', chatId: 'chat-1', dir: desktop });
  assert.equal(undone.applied, true);
  assert.match(fs.readFileSync(path.join(desktop, 'app.ts'), 'utf8'), /version = 1/);
  assert.equal(fs.existsSync(path.join(desktop, 'notes.txt')), false);
});

test('dirty tree skips auto-sync, supports 1-click merge, flags conflicts, and isolates in worktree', async (t) => {
  const { laptop, desktop } = makeTwinRepos(t);
  const nodes = makeMockNodes();

  fs.writeFileSync(path.join(laptop, 'app.ts'), 'export const version = 2;\nexport const mode = "laptop";\n');
  await wipUpload({ nodes, nodeId: 'hub', chatId: 'chat-2', dir: laptop, device: 'Zenbook' });

  // Desktop has a local edit in another file -> auto-sync skips without modifying anything.
  fs.writeFileSync(path.join(desktop, 'other.ts'), 'export const untouched = false;\n');
  const skipped = await wipApply({ nodes, nodeId: 'hub', chatId: 'chat-2', dir: desktop, auto: true });
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.reason, 'dirty');
  assert.match(fs.readFileSync(path.join(desktop, 'app.ts'), 'utf8'), /version = 1/);

  // 1-click Apply merges cleanly without losing Desktop's other.ts edit.
  const merged = await wipApply({ nodes, nodeId: 'hub', chatId: 'chat-2', dir: desktop, auto: false });
  assert.equal(merged.status, 'applied');
  assert.match(fs.readFileSync(path.join(desktop, 'app.ts'), 'utf8'), /version = 2/);
  assert.match(fs.readFileSync(path.join(desktop, 'other.ts'), 'utf8'), /untouched = false/);

  // Undo, then create an overlapping conflict in app.ts.
  await wipUndo({ nodes, nodeId: 'hub', chatId: 'chat-2', dir: desktop });
  fs.writeFileSync(path.join(desktop, 'app.ts'), 'export const version = 99;\nexport const mode = "desktop";\n');
  const conflict = await wipApply({ nodes, nodeId: 'hub', chatId: 'chat-2', dir: desktop, auto: false, marks: false });
  assert.equal(conflict.status, 'conflicts');
  assert.equal(conflict.applied, false);
  assert.match(fs.readFileSync(path.join(desktop, 'app.ts'), 'utf8'), /version = 99/, 'conflict must not clobber local file');

  // Open in worktree checks out Laptop's WIP uncommitted into a new managed worktree, leaving desktop untouched.
  const wt = await wipWorktree({ nodes, nodeId: 'hub', chatId: 'chat-2', dir: desktop, title: 'Settings Sync' });
  assert.equal(wt.status, 'worktree');
  assert.ok(wt.worktree?.path && fs.existsSync(wt.worktree.path));
  assert.match(fs.readFileSync(path.join(wt.worktree.path, 'app.ts'), 'utf8'), /version = 2/);
  assert.match(fs.readFileSync(path.join(desktop, 'app.ts'), 'utf8'), /version = 99/, 'main folder stays untouched');
});

test('different commit skips auto-sync safely', async (t) => {
  const { laptop, desktop } = makeTwinRepos(t);
  const nodes = makeMockNodes();

  fs.writeFileSync(path.join(laptop, 'app.ts'), 'export const version = 2;\nexport const mode = "laptop";\n');
  await wipUpload({ nodes, nodeId: 'hub', chatId: 'chat-3', dir: laptop, device: 'Zenbook' });

  fs.writeFileSync(path.join(desktop, 'other.ts'), 'export const untouched = false;\n');
  git(desktop, ['add', 'other.ts']);
  git(desktop, ['commit', '-m', 'local advance']);

  const skipped = await wipApply({ nodes, nodeId: 'hub', chatId: 'chat-3', dir: desktop, auto: true });
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.reason, 'different_commit');
});

test('arrivalBanner and arrivalBrief reflect auto-applied, dirty-ready, conflicts, and undone states', () => {
  const baseFrom = {
    device: 'alexander-zenbook',
    code: {
      branch: 'wip/windows-handoff',
      commit: '4bf279039deb35e2bae062ed55f7281fc1bfed14',
      changed: 2,
      files: ['extensions/chat/lib/wip-handoff.ts', 'core/clankerd/src/hub_shelf.rs'],
      wip: { commit: 'c'.repeat(40), base: '4bf279039deb35e2bae062ed55f7281fc1bfed14', skipped: [{ path: '.env', reason: 'secret' }] },
    },
    here: { hasCommit: true, head: '4bf279039deb35e2bae062ed55f7281fc1bfed14' },
  };

  const applied = arrivalBanner({ ...baseFrom, wipState: 'applied', wipHasUndo: true });
  assert.equal(applied.state, 'applied');
  assert.equal(applied.canUndo, true);
  assert.equal(applied.skippedSecrets, 1);
  assert.match(applied.title, /Synced 2 uncommitted files from alexander-zenbook/);
  assert.match(arrivalBrief({ ...baseFrom, wipState: 'applied' }), /synced into this folder automatically/);

  const ready = arrivalBanner({ ...baseFrom, wipState: 'ready', wipReason: 'dirty' });
  assert.equal(ready.state, 'ready');
  assert.equal(ready.canApply, true);
  assert.equal(ready.canWorktree, true);
  assert.match(ready.detail, /local edits/);

  const conflicts = arrivalBanner({ ...baseFrom, wipState: 'conflicts', wipConflicts: ['extensions/chat/lib/wip-handoff.ts'] });
  assert.equal(conflicts.state, 'conflicts');
  assert.equal(conflicts.canWorktree, true);
  assert.equal(conflicts.canApplyMarks, true);

  const undone = arrivalBanner({ ...baseFrom, wipState: 'undone' });
  assert.equal(undone.state, 'undone');
  assert.equal(undone.canApply, true);

  assert.equal(arrivalBanner({ ...baseFrom, told: true }), null);
});
