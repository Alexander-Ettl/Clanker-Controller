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
