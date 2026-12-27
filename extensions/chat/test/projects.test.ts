'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProjectRegistry, projectFiles } = require('../lib/projects.ts');

test('projects have stable, user-local identities independent of folder structure', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-projects-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cloud = path.join(root, 'Cloud drive', 'Website'), local = path.join(root, 'Other drive', 'Extension');
  fs.mkdirSync(cloud, { recursive: true }); fs.mkdirSync(local, { recursive: true });
  const registry = new ProjectRegistry(path.join(root, 'user-one'));
  const a = registry.add('Website', cloud), b = registry.add('Extension', local);
  assert.notEqual(a.id, b.id);
  assert.equal(registry.add('Duplicate', cloud).id, a.id);
  assert.equal(registry.forFile(path.join(local, 'main.js')).id, b.id);
  assert.equal(registry.forFile(local + '-other/main.js'), null);
  const nested = path.join(cloud, 'tools'); fs.mkdirSync(nested);
  const c = registry.add('Tools', nested);
  assert.equal(registry.forFile(path.join(nested, 'tool.js')).id, c.id);
  assert.deepEqual(new ProjectRegistry(path.join(root, 'user-two')).list(), []);
  const reopened = new ProjectRegistry(path.join(root, 'user-one'));
  assert.equal(reopened.get(a.id).root, a.root);
  const moved = path.join(root, 'Moved website'); fs.renameSync(cloud, moved);
  assert.throws(() => reopened.context(a.id), /unavailable/);
  reopened.update(a.id, { root: moved, name: 'Moved' });
  assert.equal(reopened.get(a.id).id, a.id);
  assert.equal(reopened.context(a.id).workspaceDir, fs.realpathSync.native(moved));
  assert.notEqual(reopened.context(a.id).attachmentsDir, reopened.context(b.id).attachmentsDir);
  assert.throws(() => reopened.context(null), /Choose a project/);
  const planning = reopened.add('Idea');
  assert.equal(planning.root, null);
  assert.ok(reopened.context(planning.id).workspaceDir.startsWith(path.join(root, 'user-one')));
  assert.throws(() => reopened.update(b.id, { root: moved }), /another project/);
  assert.ok(fs.existsSync(registry.file + '.bak'));
});

test('a folder that is removed and added again is the same project, so its chats stay with it', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-projects-back-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'App'), other = path.join(root, 'Other'); fs.mkdirSync(folder); fs.mkdirSync(other);
  const icon = path.join(folder, 'icon.png');
  fs.writeFileSync(icon, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  const registry = new ProjectRegistry(path.join(root, 'user'));
  const first = registry.add('App', folder);
  registry.update(first.id, { icon });
  registry.remove(first.id);
  assert.equal(registry.get(first.id), null);
  assert.notEqual(registry.add('Other', other).id, first.id);
  const back = new ProjectRegistry(path.join(root, 'user')).add('App again', folder);
  assert.deepEqual([back.id, back.name, back.icon], [first.id, 'App again', icon]);
  // Twice in a row, and with its picture gone.
  registry.remove(first.id); fs.rmSync(icon);
  const again = registry.add('App', folder);
  assert.deepEqual([again.id, again.icon], [first.id, undefined]);
  // Its id is taken when the project moved elsewhere in the meantime.
  registry.remove(first.id);
  registry.write([...registry.list(), { id: first.id, name: 'Restored', root: null }]);
  assert.notEqual(registry.add('App', folder).id, first.id);
  // A project without a folder has nothing to come back to.
  const planning = registry.add('Idea'); registry.remove(planning.id);
  assert.notEqual(registry.add('Idea').id, planning.id);
});

test('file mentions walk only the selected project even outside the Explorer', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-project-files-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const a = path.join(root, 'a'), b = path.join(root, 'b');
  fs.mkdirSync(path.join(a, 'src'), { recursive: true });
  fs.mkdirSync(path.join(a, 'node_modules')); fs.mkdirSync(b);
  fs.writeFileSync(path.join(a, 'src', 'index.js'), '');
  fs.writeFileSync(path.join(a, 'node_modules', 'dependency.js'), '');
  fs.writeFileSync(path.join(b, 'other-project.js'), '');
  fs.symlinkSync(b, path.join(a, 'linked-project'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(await projectFiles(a), ['src/index.js']);
  assert.equal((await projectFiles(a, 1)).length, 1);
});

test('a chat\'s worktree replaces the project folder as the working root and the project stays its parent', () => {
  const sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-wt-'));
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-wt-root-'));
  const worktreeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'projects-wt-tree-'));
  const registry = new ProjectRegistry(sessionDir);
  const project = registry.add('App', projectDir);
  const plain = registry.context(project.id);
  assert.equal(plain.workspaceDir, plain.projectRoot);
  assert.equal(plain.worktree, null);
  const isolated = registry.context(project.id, { worktree: { path: worktreeDir, branch: 'clanker/x' } });
  assert.equal(isolated.workspaceDir, worktreeDir);
  assert.equal(isolated.projectRoot, plain.projectRoot);
  assert.equal(isolated.worktree.branch, 'clanker/x');
  assert.equal(isolated.attachmentsDir, plain.attachmentsDir, 'attachments and the session folder belong to the project, not the worktree');
  fs.rmSync(worktreeDir, { recursive: true });
  assert.throws(() => registry.context(project.id, { worktree: { path: worktreeDir } }), /worktree for this chat .* is gone.*\/worktree remove/);
  assert.equal(registry.context(project.id, { allowMissing: true, worktree: { path: worktreeDir } }).workspaceDir, worktreeDir, 'allowMissing keeps the root so the run can be replaced cleanly');
  assert.equal(registry.context(null, { allowMissing: true, worktree: { path: worktreeDir } }).worktree, null, 'a planning chat without a folder has nothing to isolate');
});
