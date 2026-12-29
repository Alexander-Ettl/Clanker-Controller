'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProjectRegistry, sanitizeProjectFolderName } = require('../lib/projects.ts');
const { toPortableRoot, fromPortableRoot } = require('../lib/settings-sync.ts');

test('sanitizeProjectFolderName preserves readable names and guards invalid/reserved names', () => {
  assert.equal(sanitizeProjectFolderName('Trip to Tokyo!'), 'Trip to Tokyo!');
  assert.equal(sanitizeProjectFolderName('Budget: 2027 / Q1?'), 'Budget 2027 Q1');
  assert.equal(sanitizeProjectFolderName('CON'), 'CON-project');
  assert.equal(sanitizeProjectFolderName('   ...  '), 'Project');
});

test('ProjectRegistry.createManaged creates a real folder inside baseDir and deduplicates collisions', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-managed-proj-'));
  try {
    const sessionDir = path.join(tmp, 'session');
    const baseDir = path.join(tmp, 'Clanker Projects');
    const registry = new ProjectRegistry(sessionDir);

    const first = registry.createManaged('App mockups', { baseDir });
    assert.equal(first.name, 'App mockups');
    assert.equal(path.basename(first.root), 'App mockups');
    assert.equal(fs.statSync(first.root).isDirectory(), true);

    const second = registry.createManaged('App mockups', { baseDir });
    assert.equal(second.name, 'App mockups');
    assert.equal(path.basename(second.root), 'App mockups 2');
    assert.notEqual(second.id, first.id);
    assert.equal(fs.statSync(second.root).isDirectory(), true);

    assert.throws(() => registry.createManaged('   ', { baseDir }), /Enter a project name/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('clanker-projects: portable root translates Clanker Projects across Linux and Windows', () => {
  const hint = toPortableRoot('/home/dev/Clanker Projects/Trip to Tokyo', { platform: 'linux', homeDir: '/home/dev' });
  assert.equal(hint, 'clanker-projects:Trip to Tokyo');
  const winPath = fromPortableRoot(hint, { platform: 'win32', homeDir: 'C:\\Users\\dev' });
  assert.equal(winPath, 'C:\\Users\\dev\\Clanker Projects\\Trip to Tokyo');
});
