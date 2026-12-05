'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { normalizeComposerLayout, togglePin, pinnedSkills, reconcileSkillPins, DEFAULT_PINS } = require('../lib/composer-layout.js');
const { discoverSkills } = require('../lib/skills-catalog.js');

test('a first layout is the default bar plus the old + menu favorites', () => {
  assert.deepEqual(normalizeComposerLayout(null, { favorites: ['ponytail'] }), { pins: [...DEFAULT_PINS, 'skill:ponytail'], pinsRight: ['mic'], showSkillNames: true });
});

test('a stored layout keeps its order, drops unknown ids and duplicates, and ignores favorites', () => {
  const layout = normalizeComposerLayout({ pins: ['mic', 'bogus', 'skill:a', 'mic', 'skill:has space', 'perm'], showSkillNames: true }, { favorites: ['b'] });
  assert.deepEqual(layout, { pins: ['skill:a', 'perm'], pinsRight: ['mic'], showSkillNames: true }, 'an old layout moves dictate next to send');
  assert.deepEqual(normalizeComposerLayout({ pins: ['mic', 'model'], pinsRight: ['model', 'perm'] }), { pins: ['mic'], pinsRight: ['model', 'perm'], showSkillNames: true }, 'two ends, no item on both');
  assert.deepEqual(normalizeComposerLayout({ pins: [] }).pins, [], 'an empty bar is a valid choice');
});

test('togglePin appends, removes, honours an explicit state and refuses unknown ids', () => {
  let layout = normalizeComposerLayout({ pins: ['model'], pinsRight: ['mic'] });
  assert.deepEqual(togglePin(layout, 'mic', true), layout, 'pinning a pinned item keeps its end');
  assert.deepEqual(togglePin(layout, 'mic').pinsRight, []);
  layout = togglePin(layout, 'skill:x');
  assert.deepEqual(layout.pins, ['model', 'skill:x']);
  assert.deepEqual(togglePin(layout, 'skill:x', true).pins, ['model', 'skill:x']);
  assert.deepEqual(togglePin(layout, 'model').pins, ['skill:x']);
  assert.equal(togglePin(layout, 'nope'), layout);
  assert.deepEqual(pinnedSkills(layout), ['x']);
});

test('reconcileSkillPins drops deleted/unknown skills from both ends of the bar', () => {
  const layout = normalizeComposerLayout({
    pins: ['model', 'skill:ship-check', 'skill:web-frontend-design', 'skill:council'],
    pinsRight: ['skill:gone-skill', 'mic'],
    showSkillNames: false,
  });
  const skills = [
    { name: 'ship-check', file: '/tmp/skills/ship-check/SKILL.md', origin: 'user' },
    { name: 'council', file: '/tmp/skills/council/SKILL.md', origin: 'user' },
  ];
  const res = reconcileSkillPins({ layout, skills });
  assert.equal(res.layoutChanged, true);
  assert.deepEqual(res.layout, {
    pins: ['model', 'skill:ship-check', 'skill:council'],
    pinsRight: ['mic'],
    showSkillNames: false,
  });
  assert.deepEqual(res.renames, {});
});

test('reconcileSkillPins follows a real folder rename (mv) through symlinks and migrates custom icons', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-pin-rename-'));
  try {
    const home = path.join(tmp, 'home');
    const source = path.join(tmp, 'synced');
    const empty = path.join(tmp, 'empty');
    const agentsDir = path.join(home, '.agents', 'skills');
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.mkdirSync(path.join(source, 'web-frontend-design'), { recursive: true });
    fs.writeFileSync(path.join(source, 'web-frontend-design', 'SKILL.md'), '---\nname: web-frontend-design\ndescription: Old\n---\n', 'utf8');
    fs.mkdirSync(path.join(source, 'ship-check'), { recursive: true });
    fs.writeFileSync(path.join(source, 'ship-check', 'SKILL.md'), '---\nname: ship-check\ndescription: Check\n---\n', 'utf8');
    fs.symlinkSync(path.join(source, 'web-frontend-design'), path.join(agentsDir, 'web-frontend-design'), 'dir');
    fs.symlinkSync(path.join(source, 'ship-check'), path.join(agentsDir, 'ship-check'), 'dir');

    const initialCatalog = discoverSkills({ home, env: {}, bundledDir: empty });
    const initialLayout = normalizeComposerLayout({ pins: ['model', 'skill:web-frontend-design', 'skill:ship-check'], pinsRight: ['mic'] });
    const initialPrefs = { favorites: [], icons: { 'web-frontend-design': { kind: 'preset', id: 'design' } } };
    const snap = reconcileSkillPins({ layout: initialLayout, skills: initialCatalog.skills, pinMeta: {}, skillPrefs: initialPrefs });
    assert.equal(snap.layoutChanged, false);
    assert.ok(snap.pinMeta['web-frontend-design'].dirId, 'recorded filesystem identity');

    // Rename the real folder and update the symlink and frontmatter name.
    fs.renameSync(path.join(source, 'web-frontend-design'), path.join(source, '2d-visual-design'));
    fs.unlinkSync(path.join(agentsDir, 'web-frontend-design'));
    fs.symlinkSync(path.join(source, '2d-visual-design'), path.join(agentsDir, '2d-visual-design'), 'dir');
    fs.writeFileSync(path.join(source, '2d-visual-design', 'SKILL.md'), '---\nname: 2d-visual-design\ndescription: New\n---\n', 'utf8');

    const renamedCatalog = discoverSkills({ home, env: {}, bundledDir: empty });
    const after = reconcileSkillPins({
      layout: snap.layout,
      skills: renamedCatalog.skills,
      pinMeta: snap.pinMeta,
      skillPrefs: initialPrefs,
    });
    assert.equal(after.layoutChanged, true);
    assert.deepEqual(after.layout.pins, ['model', 'skill:2d-visual-design', 'skill:ship-check'], 'new skill appears in the exact same slot');
    assert.deepEqual(after.renames, { 'web-frontend-design': '2d-visual-design' });
    assert.equal(after.skillPrefsChanged, true);
    assert.deepEqual(after.skillPrefs.icons, { '2d-visual-design': { kind: 'preset', id: 'design' } });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('reconcileSkillPins matches in-place frontmatter rename, explicit replaces, unique origin URL, and avoids duplicates', () => {
  const layout = normalizeComposerLayout({
    pins: ['model', 'skill:old-path', 'skill:old-alias', 'skill:old-origin', 'skill:stale-dup', 'skill:already-pinned'],
    pinsRight: ['mic'],
  });
  const pinMeta = {
    'old-path': { file: '/s/folder/SKILL.md', realFile: '/s/folder/SKILL.md', realDir: '/s/folder', dirId: '', fileId: '', authorUrl: '', origin: 'user', workspaceDir: '' },
    'old-origin': { file: '/s/a/SKILL.md', realFile: '/s/a/SKILL.md', realDir: '/s/a', dirId: '', fileId: '', authorUrl: 'https://example.com/origin/SKILL.md', origin: 'user', workspaceDir: '' },
    'stale-dup': { file: '/s/dup/SKILL.md', realFile: '/s/dup/SKILL.md', realDir: '/s/dup', dirId: '', fileId: '', authorUrl: 'https://example.com/dup/SKILL.md', origin: 'user', workspaceDir: '' },
  };
  const skills = [
    { name: 'new-path', file: '/s/folder/SKILL.md', origin: 'user' },
    { name: 'new-alias', file: '/s/b/SKILL.md', origin: 'user', replaces: ['old-alias'] },
    { name: 'new-origin', file: '/s/c/SKILL.md', origin: 'user', authorUrl: 'https://example.com/origin/SKILL.md' },
    { name: 'already-pinned', file: '/s/d/SKILL.md', origin: 'user', authorUrl: 'https://example.com/dup/SKILL.md' },
  ];
  const res = reconcileSkillPins({ layout, skills, pinMeta });
  assert.deepEqual(res.layout.pins, ['model', 'skill:new-path', 'skill:new-alias', 'skill:new-origin', 'skill:already-pinned']);
  assert.deepEqual(res.renames, {
    'old-path': 'new-path',
    'old-alias': 'new-alias',
    'old-origin': 'new-origin',
    'stale-dup': 'already-pinned',
  });
});

test('reconcileSkillPins keeps a workspace skill when viewing another workspace if its file still exists', () => {
  const layout = normalizeComposerLayout({ pins: ['model', 'skill:proj-a-skill', 'skill:deleted-ws-skill'], pinsRight: ['mic'] });
  const pinMeta = {
    'proj-a-skill': { file: '/work/a/.agents/skills/proj-a-skill/SKILL.md', origin: 'workspace', workspaceDir: '/work/a' },
    'deleted-ws-skill': { file: '/work/a/.agents/skills/deleted-ws-skill/SKILL.md', origin: 'workspace', workspaceDir: '/work/a' },
  };
  const res = reconcileSkillPins({
    layout,
    skills: [],
    pinMeta,
    workspaceDir: '/work/b',
    fileExists: (p) => p === '/work/a/.agents/skills/proj-a-skill/SKILL.md',
  });
  assert.deepEqual(res.layout.pins, ['model', 'skill:proj-a-skill']);
});
