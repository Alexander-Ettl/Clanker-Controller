'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const projectFolders = require('../lib/project-folders.js');

test('createFolder normalizes name, moves claimed projects, and creates a folder', () => {
  const existing = new Set(['p1', 'p2', 'p3']);
  const r1 = projectFolders.createFolder([], '  Core   Apps  ', ['p1', 'p2', 'p1', 'missing'], existing, 1000);
  assert.equal(r1.folders.length, 1);
  assert.equal(r1.folder.name, 'Core Apps');
  assert.deepEqual(r1.folder.projectIds, ['p1', 'p2']);

  // Creating a second folder with p2 moves p2 out of the first folder.
  const r2 = projectFolders.createFolder(r1.folders, 'Web', ['p2', 'p3'], existing, 2000);
  assert.equal(r2.folders.length, 2);
  assert.deepEqual(r2.folders[0].projectIds, ['p2', 'p3']);
  assert.deepEqual(r2.folders[1].projectIds, ['p1']);
});

test('setProjectFolder moves a project between folders and ungroups on null', () => {
  const existing = new Set(['p1', 'p2']);
  const r1 = projectFolders.createFolder([], 'Work', ['p1'], existing, 1000);
  const r2 = projectFolders.createFolder(r1.folders, 'Side', ['p2'], existing, 2000);
  const sideId = r2.folder.id;
  const workId = r1.folder.id;

  const moved = projectFolders.setProjectFolder(r2.folders, 'p1', sideId, existing, 3000);
  assert.deepEqual(moved.find(f => f.id === sideId).projectIds, ['p1', 'p2']);
  assert.deepEqual(moved.find(f => f.id === workId).projectIds, []);

  const ungrouped = projectFolders.setProjectFolder(moved, 'p1', null, existing, 4000);
  assert.deepEqual(ungrouped.find(f => f.id === sideId).projectIds, ['p2']);
});

test('renameFolder, pinFolder, deleteFolder, setFolderProjects, and pruneDeletedProjects', () => {
  const existing = new Set(['p1', 'p2', 'p3']);
  const r1 = projectFolders.createFolder([], 'Alpha', ['p1'], existing, 1000);
  const id = r1.folder.id;

  const renamed = projectFolders.renameFolder(r1.folders, id, 'Renamed', 1500);
  assert.equal(renamed[0].name, 'Renamed');

  const pinned = projectFolders.pinFolder(renamed, id, true, 2000);
  assert.equal(pinned[0].pinned, true);
  assert.equal(pinned[0].pinnedAt, 2000);

  const bulk = projectFolders.setFolderProjects(pinned, id, ['p1', 'p2', 'p3'], existing, 2500);
  assert.deepEqual(bulk[0].projectIds, ['p1', 'p2', 'p3']);

  const pruned = projectFolders.pruneDeletedProjects(bulk, new Set(['p1', 'p3']));
  assert.equal(pruned.changed, true);
  assert.deepEqual(pruned.folders[0].projectIds, ['p1', 'p3']);

  const deleted = projectFolders.deleteFolder(pruned.folders, id);
  assert.deepEqual(deleted, []);
});

test('folders nest to any depth, refuse loops, and keep their contents when deleted', () => {
  const existing = new Set(['p1', 'p2', 'p3']);
  const home = projectFolders.createFolder([], 'Homework', ['p1'], existing, 1000);
  const personal = projectFolders.createFolder(home.folders, 'Personal Projects', [], existing, 2000);
  const subA = projectFolders.createFolder(personal.folders, 'Subfolder A', ['p2'], existing, 3000, personal.folder.id);
  const deep = projectFolders.createFolder(subA.folders, 'Deep', ['p3'], existing, 4000, subA.folder.id);
  assert.equal(subA.folder.parentId, personal.folder.id);
  assert.equal(projectFolders.folderDepth(deep.folders, deep.folder.id), 3);

  // A folder cannot go inside itself or one of its own descendants.
  assert.equal(projectFolders.canMoveFolder(deep.folders, personal.folder.id, deep.folder.id), false);
  assert.equal(projectFolders.canMoveFolder(deep.folders, personal.folder.id, personal.folder.id), false);
  const refused = projectFolders.setFolderParent(deep.folders, personal.folder.id, deep.folder.id, 5000);
  assert.equal(refused.find(f => f.id === personal.folder.id).parentId, null);

  // Moving a subtree carries everything under it; null returns it to the top level.
  const moved = projectFolders.setFolderParent(deep.folders, subA.folder.id, home.folder.id, 6000);
  assert.equal(moved.find(f => f.id === subA.folder.id).parentId, home.folder.id);
  assert.equal(moved.find(f => f.id === deep.folder.id).parentId, subA.folder.id);
  assert.equal(projectFolders.folderDepth(moved, deep.folder.id), 3);
  const top = projectFolders.setFolderParent(moved, subA.folder.id, null, 7000);
  assert.equal(top.find(f => f.id === subA.folder.id).parentId, null);

  // Deleting a folder lifts its subfolders and projects into its own parent.
  const lifted = projectFolders.deleteFolder(deep.folders, subA.folder.id, 8000);
  assert.equal(lifted.some(f => f.id === subA.folder.id), false);
  assert.equal(lifted.find(f => f.id === deep.folder.id).parentId, personal.folder.id);
  assert.deepEqual(lifted.find(f => f.id === personal.folder.id).projectIds, ['p2']);
  // At the top level the projects simply become standalone again.
  const flat = projectFolders.deleteFolder(lifted, personal.folder.id, 9000);
  assert.equal(flat.find(f => f.id === deep.folder.id).parentId, null);
  assert.equal(flat.some(f => f.projectIds.includes('p2')), false);
});

test('normalizeFolders repairs bad parent links: unknown parent, self, loop, and over-deep chains', () => {
  const rec = (id, parentId) => ({ id, name: id, projectIds: [], parentId });
  const fixed = projectFolders.normalizeFolders([rec('a', 'missing'), rec('b', 'b'), rec('c', 'd'), rec('d', 'c'), rec('e', 'a')]);
  const parent = id => fixed.find(f => f.id === id).parentId;
  assert.equal(parent('a'), null);
  assert.equal(parent('b'), null);
  assert.equal(parent('e'), 'a');
  assert.ok(parent('c') === null || parent('d') === null, 'a two-folder loop is broken once');
  const chain = Array.from({ length: projectFolders.MAX_DEPTH + 4 }, (_, i) => rec(`n${i}`, i ? `n${i - 1}` : null));
  const capped = projectFolders.normalizeFolders(chain);
  assert.ok(capped.every(f => projectFolders.folderDepth(capped, f.id) <= projectFolders.MAX_DEPTH), 'no chain deeper than MAX_DEPTH survives');
  // Old stores without parentId still load, all at the top level.
  assert.ok(projectFolders.normalizeFolders([{ id: 'x', name: 'Old', projectIds: ['p1'] }]).every(f => f.parentId === null));
});

test('dissolveIfLonely removes a folder a drag left with one project or none, but keeps pinned and parent folders', () => {
  const f = (id, projectIds, extra = {}) => ({ id, name: id, projectIds, parentId: null, pinned: false, pinnedAt: null, createdAt: 'x', updatedAt: 'x', ...extra });
  // One project left: the folder goes and the project moves up a level (here: the parent folder).
  const nested = [f('top', ['a']), f('kid', ['b'], { parentId: 'top' })];
  const dissolved = projectFolders.dissolveIfLonely(nested, 'kid', 1000);
  assert.deepEqual(dissolved.map(x => [x.id, x.projectIds]), [['top', ['a', 'b']]]);
  // Two projects left, pinned, or holding a subfolder: the folder stays.
  assert.equal(projectFolders.dissolveIfLonely([f('two', ['a', 'b'])], 'two').length, 1);
  assert.equal(projectFolders.dissolveIfLonely([f('pin', ['a'], { pinned: true, pinnedAt: 1 })], 'pin').length, 1);
  assert.equal(projectFolders.dissolveIfLonely(nested, 'top').length, 2);
  // An empty folder goes too; an unknown id changes nothing.
  assert.deepEqual(projectFolders.dissolveIfLonely([f('empty', [])], 'empty'), []);
  assert.equal(projectFolders.dissolveIfLonely([f('x', [])], 'nope').length, 1);
});
