'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readSkillEntry } = require('../lib/skill-files.js');

function fixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-skill-files-'));
  const dir = path.join(tmp, 'demo');
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: demo\n---\n# Demo\n');
  fs.writeFileSync(path.join(dir, 'zeta.py'), 'print(1)\n');
  fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([1, 0, 2, 0]));
  fs.writeFileSync(path.join(dir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  fs.writeFileSync(path.join(dir, 'references', 'a.md'), 'A');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'top secret');
  return { tmp, file: path.join(dir, 'SKILL.md'), dir };
}

test('lists a skill folder with SKILL.md first, then folders, then files', () => {
  const { tmp, file } = fixture();
  try {
    const result = readSkillEntry(file, '');
    assert.equal(result.kind, 'dir');
    assert.deepEqual(result.entries.map((e) => e.name), ['SKILL.md', 'references', 'blob.bin', 'logo.svg', 'zeta.py']);
    assert.equal(result.entries[1].count, 1);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('reads text, image and binary files', () => {
  const { tmp, file } = fixture();
  try {
    assert.deepEqual({ ...readSkillEntry(file, 'zeta.py') }, { kind: 'file', mode: 'text', size: 9, text: 'print(1)\n', truncated: false });
    assert.match(readSkillEntry(file, 'logo.svg').dataUri, /^data:image\/svg\+xml;base64,/);
    assert.equal(readSkillEntry(file, 'blob.bin').mode, 'binary');
    assert.equal(readSkillEntry(file, 'references').entries[0].name, 'a.md');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('refuses paths that leave the skill folder, including through symlinks', () => {
  const { tmp, file, dir } = fixture();
  try {
    for (const rel of ['../secret.txt', 'references/../../secret.txt', '/etc/passwd', '..']) {
      assert.ok(readSkillEntry(file, rel).error, rel);
    }
    try { fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(dir, 'link.txt')); } catch { return; }
    assert.ok(readSkillEntry(file, 'link.txt').error);
    assert.ok(!readSkillEntry(file, '').entries.some((e) => e.name === 'link.txt'));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('reports a missing file and a missing skill folder', () => {
  const { tmp, file } = fixture();
  try {
    assert.ok(readSkillEntry(file, 'nope.md').error);
    assert.ok(readSkillEntry(path.join(tmp, 'gone', 'SKILL.md'), '').error);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
