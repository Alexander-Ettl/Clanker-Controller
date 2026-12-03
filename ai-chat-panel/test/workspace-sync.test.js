'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProjectRegistry } = require('../lib/projects');
const { createWorkspaceProjectSync, isWorktreeWindow, planWorkspaceUpdate } = require('../lib/workspace-sync');

function makeFixture(t, { initialFolders = [], enabled = true, canRemove = () => true, worktreeRoot } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ws-sync-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const sessionDir = path.join(tmp, 'session');
  const projects = new ProjectRegistry(sessionDir);
  const dirs = {};
  const mkDir = (name) => {
    const dir = path.join(tmp, 'repos', name);
    fs.mkdirSync(dir, { recursive: true });
    dirs[name] = dir;
    return dir;
  };

  let workspaceFolders = initialFolders.map(({ name, dir }) => ({
    uri: { fsPath: dir },
    name,
  }));
  const calls = [];
  const warnings = [];
  const changes = [];
  let beforeCount = 0;
  let sync;

  const vscode = {
    Uri: { file: (fsPath) => ({ fsPath }) },
    workspace: {
      get workspaceFolders() { return workspaceFolders; },
      set workspaceFolders(next) { workspaceFolders = next; },
      updateWorkspaceFolders(start, deleteCount, ...toAdd) {
        calls.push({ start, deleteCount, toAdd: toAdd.map(f => ({ path: f.uri.fsPath, name: f.name })) });
        const removed = workspaceFolders.slice(start, start + deleteCount);
        const added = toAdd.map(f => ({ uri: { fsPath: f.uri.fsPath }, name: f.name }));
        workspaceFolders = [
          ...workspaceFolders.slice(0, start),
          ...added,
          ...workspaceFolders.slice(start + deleteCount),
        ];
        // Mimic VS Code emitting onDidChangeWorkspaceFolders after updateWorkspaceFolders.
        this._lastEvent = { added, removed };
        return true;
      },
    },
  };

  sync = createWorkspaceProjectSync({
    vscode,
    projects,
    isEnabled: () => enabled,
    beforeUpdate: () => { beforeCount++; },
    canRemoveProject: canRemove,
    onProjectsChanged: (info) => { changes.push(info); },
    notifyWarning: (msg) => { warnings.push(msg); },
    worktreeRoot: worktreeRoot || path.join(tmp, 'worktrees'),
  });
  t.after(() => sync.dispose());

  return {
    tmp,
    projects,
    vscode,
    sync,
    mkDir,
    calls,
    warnings,
    changes,
    get beforeCount() { return beforeCount; },
    setEnabled: (val) => { enabled = val; },
    emitLastUpdate: () => sync.handleWorkspaceChange(vscode.workspace._lastEvent),
  };
}

test('startup sync appends missing Clanker projects in one call without touching index 0 or planning projects', async (t) => {
  const f = makeFixture(t);
  const visor = f.mkDir('Visor');
  const clanker = f.mkDir('Clanker-Controller');
  const portfolio = f.mkDir('portfolio-2026');
  const ebTech = f.mkDir('e-b-tech-website');

  f.projects.add('2026', portfolio);
  f.projects.add('Visor', visor);
  f.projects.add('Clanker Controller', clanker);
  f.projects.add('E&B Tech Website', ebTech);
  f.projects.add('RPLS', null); // planning-only project has no folder

  // Explorer currently only has Visor + Clanker Controller (exact user scenario).
  f.vscode.workspace.workspaceFolders = [
    { uri: { fsPath: visor }, name: 'Visor' },
    { uri: { fsPath: clanker }, name: 'Clanker Controller' },
  ];

  const res = f.sync.syncToWorkspace();
  assert.equal(res.changed, true);
  assert.equal(res.ok, true);
  assert.equal(f.beforeCount, 1);
  assert.equal(f.calls.length, 1, 'all missing projects are added in a single updateWorkspaceFolders call');
  assert.equal(f.calls[0].start, 2, 'keeps index 0 and 1 untouched to avoid restarting the extension host');
  assert.equal(f.calls[0].deleteCount, 0);
  assert.deepEqual(f.calls[0].toAdd.map(x => x.name), ['2026', 'E&B Tech Website']);

  // Own echo event does not mutate projects.json or trigger another update.
  const echo = await f.emitLastUpdate();
  assert.equal(echo.own, true);
  assert.equal(f.projects.list().length, 5, 'planning project RPLS stays untouched');

  // Calling sync again when already in sync is a complete no-op.
  const again = f.sync.syncToWorkspace();
  assert.equal(again.changed, false);
  assert.equal(f.calls.length, 1);
});

test('Clanker rename, relocate, and remove mirror cleanly to VS Code Explorer', async (t) => {
  const f = makeFixture(t);
  const a = f.mkDir('A');
  const b = f.mkDir('B');
  const bMoved = f.mkDir('B-moved');
  const c = f.mkDir('C');

  const pA = f.projects.add('Alpha', a);
  const pB = f.projects.add('Beta', b);
  const pC = f.projects.add('Gamma', c);

  f.sync.syncToWorkspace();
  await f.emitLastUpdate();
  assert.deepEqual(f.vscode.workspace.workspaceFolders.map(x => x.name), ['Alpha', 'Beta', 'Gamma']);

  // Rename Beta -> Beta Renamed in-place (index 1 only).
  f.projects.update(pB.id, { name: 'Beta Renamed' });
  f.sync.syncToWorkspace();
  assert.equal(f.calls.at(-1).start, 1);
  assert.equal(f.calls.at(-1).deleteCount, 1);
  assert.equal(f.calls.at(-1).toAdd[0].name, 'Beta Renamed');
  await f.emitLastUpdate();

  // Relocate Beta Renamed from b -> bMoved in-place (index 1 only).
  f.projects.update(pB.id, { root: bMoved });
  f.sync.syncToWorkspace({ replaced: [{ from: b, to: bMoved }] });
  assert.equal(f.calls.at(-1).start, 1);
  assert.equal(f.calls.at(-1).deleteCount, 1);
  assert.equal(f.calls.at(-1).toAdd[0].path, fs.realpathSync.native(bMoved));
  await f.emitLastUpdate();

  // Remove Beta Renamed -> removed at index 1 only.
  f.projects.remove(pB.id);
  f.sync.syncToWorkspace({ removeRoots: [bMoved] });
  assert.equal(f.calls.at(-1).start, 1);
  assert.equal(f.calls.at(-1).deleteCount, 1);
  assert.equal(f.calls.at(-1).toAdd.length, 0);
  await f.emitLastUpdate();
  assert.deepEqual(f.vscode.workspace.workspaceFolders.map(x => x.name), ['Alpha', 'Gamma']);
  assert.ok(f.projects.get(pA.id) && f.projects.get(pC.id));
});

test('VS Code Explorer add, rename, and remove mirror cleanly back to Clanker projects', async (t) => {
  const f = makeFixture(t);
  const a = f.mkDir('A');
  const b = f.mkDir('B');
  const pA = f.projects.add('Alpha', a);
  f.vscode.workspace.workspaceFolders = [{ uri: { fsPath: a }, name: 'Alpha' }];

  // User adds B in VS Code Explorer.
  f.vscode.workspace.workspaceFolders.push({ uri: { fsPath: b }, name: 'Beta' });
  const addRes = await f.sync.handleWorkspaceChange({ added: [{ uri: { fsPath: b }, name: 'Beta' }], removed: [] });
  assert.equal(addRes.own, false);
  assert.equal(addRes.added.length, 1);
  assert.equal(f.projects.list().length, 2);

  // User renames Alpha -> Alpha Two in .code-workspace (VS Code emits same path in removed & added).
  f.vscode.workspace.workspaceFolders[0] = { uri: { fsPath: a }, name: 'Alpha Two' };
  const renRes = await f.sync.handleWorkspaceChange({
    removed: [{ uri: { fsPath: a }, name: 'Alpha' }],
    added: [{ uri: { fsPath: a }, name: 'Alpha Two' }],
  });
  assert.equal(renRes.renamed.length, 1);
  assert.equal(f.projects.get(pA.id).name, 'Alpha Two', 'preserves project identity on Explorer rename');
  assert.equal(f.projects.list().length, 2);

  // User removes Beta from VS Code Explorer -> unregistered from Clanker.
  f.vscode.workspace.workspaceFolders = [{ uri: { fsPath: a }, name: 'Alpha Two' }];
  const remRes = await f.sync.handleWorkspaceChange({
    added: [],
    removed: [{ uri: { fsPath: b }, name: 'Beta' }],
  });
  assert.equal(remRes.removed.length, 1);
  assert.deepEqual(f.projects.list().map(p => p.name), ['Alpha Two']);
});

test('removing a folder from Explorer with a running chat keeps the project and restores Explorer', async (t) => {
  let busyId = null;
  const f = makeFixture(t, { canRemove: (project) => project.id !== busyId });
  const a = f.mkDir('A');
  const pA = f.projects.add('Alpha', a);
  busyId = pA.id;
  f.vscode.workspace.workspaceFolders = [];

  const res = await f.sync.handleWorkspaceChange({
    added: [],
    removed: [{ uri: { fsPath: a }, name: 'Alpha' }],
  });
  assert.equal(res.removed.length, 0);
  assert.ok(f.projects.get(pA.id), 'running project stays registered');
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0], /running work/);
  assert.equal(f.vscode.workspace.workspaceFolders.length, 1, 'restored back into Explorer');
});

test('overlapping sync calls queue until onDidChangeWorkspaceFolders arrives', async (t) => {
  const f = makeFixture(t);
  const a = f.mkDir('A');
  const b = f.mkDir('B');
  f.projects.add('Alpha', a);

  const first = f.sync.syncToWorkspace();
  assert.equal(first.changed, true);
  assert.equal(f.calls.length, 1);

  // Second mutation arrives before VS Code emits onDidChangeWorkspaceFolders for the first.
  f.projects.add('Beta', b);
  const second = f.sync.syncToWorkspace();
  assert.equal(second.queued, true);
  assert.equal(f.calls.length, 1, 'does not call updateWorkspaceFolders twice before confirmation');

  // Once the first event arrives, the queued sync flushes automatically.
  await f.emitLastUpdate();
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.vscode.workspace.workspaceFolders.map(x => x.name), ['Alpha', 'Beta']);
});

test('isolated /worktree open windows neither import into projects nor pull all projects into Explorer', async (t) => {
  const f = makeFixture(t);
  const wtRoot = path.join(f.tmp, 'worktrees');
  const wtFolder = path.join(wtRoot, 'clanker', 'fix-bug');
  fs.mkdirSync(wtFolder, { recursive: true });
  const repo = f.mkDir('Repo');
  f.projects.add('Repo', repo);

  f.vscode.workspace.workspaceFolders = [{ uri: { fsPath: wtFolder }, name: 'fix-bug' }];
  assert.equal(isWorktreeWindow(f.vscode.workspace.workspaceFolders, wtRoot), true);
  assert.deepEqual(f.sync.importWorkspaceFolders(), []);
  assert.equal(f.projects.list().length, 1, 'worktree folder is not registered as a project');

  const res = f.sync.syncToWorkspace();
  assert.equal(res.skipped, true);
  assert.equal(f.calls.length, 0);
});

test('disabling syncWorkspaceFolders preserves project names and still allows manual sync', async (t) => {
  const f = makeFixture(t, { enabled: false });
  const a = f.mkDir('A');
  const project = f.projects.add('Alpha', a);

  await f.sync.handleWorkspaceChange({
    removed: [{ uri: { fsPath: a }, name: 'Alpha' }],
    added: [{ uri: { fsPath: a }, name: 'Editor label' }],
  });
  assert.equal(f.projects.get(project.id).name, 'Alpha');

  assert.equal(f.sync.syncToWorkspace().skipped, true);
  assert.equal(f.calls.length, 0);

  assert.equal(f.sync.syncToWorkspace({ force: true }).changed, true);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.vscode.workspace.workspaceFolders.map(x => x.name), ['Alpha']);
});

test('planWorkspaceUpdate returns null when Explorer and Clanker already match', (t) => {
  const f = makeFixture(t);
  const a = f.mkDir('A');
  const cur = [{ uri: { fsPath: a }, name: 'Alpha' }];
  const desired = [{ id: '1', name: 'Alpha', root: a, key: process.platform === 'win32' ? fs.realpathSync.native(a).toLowerCase() : fs.realpathSync.native(a) }];
  assert.equal(planWorkspaceUpdate(cur, desired), null);
});
