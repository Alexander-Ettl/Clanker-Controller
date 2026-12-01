'use strict';

// lib/repair.js and the settings file's repair()/resetAll(): "Reset & repair" in Settings > Developer.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { repairStorage, describe, TEMP_GRACE_MS } = require('../lib/repair.js');
const { schemaFrom, createSettingsFile, FILE } = require('../lib/settings-file.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-repair-'));
const put = (root, rel, text, when) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (when) fs.utimesSync(file, when, when);
  return file;
};

test('repair removes old temp files and dead locks but leaves live ones, young temps and chats alone', () => {
  const root = tmp();
  const now = Date.now();
  const old = new Date(now - TEMP_GRACE_MS - 1000);
  put(root, 'chat-summaries.json.abc.tmp', 'x', old);
  put(root, 'chats/1_a.json.def.tmp', 'x', old);
  put(root, 'chats/1_a.json', '{"id":"a"}', old);
  put(root, 'young.tmp', 'x', new Date(now));
  put(root, 'ide.999999999.lock', JSON.stringify({ pid: 999999999 }));
  put(root, `ide.${process.pid}.lock`, JSON.stringify({ pid: process.pid }));
  put(root, 'ide.1.lock', 'not json');
  put(root, 'runner.lock', JSON.stringify({ pid: 999999998 }));
  const result = repairStorage(root, { now });
  assert.equal(result.tempFiles, 2);
  assert.equal(result.locks, 3);
  assert.deepEqual(fs.readdirSync(root).sort(), ['chats', `ide.${process.pid}.lock`, 'young.tmp']);
  assert.deepEqual(fs.readdirSync(path.join(root, 'chats')), ['1_a.json']);
  assert.match(describe(result).join('; '), /2 leftover temporary files.*3 stale locks/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('repair sets a damaged state file aside, restoring its backup when that one is fine', () => {
  const root = tmp();
  put(root, 'projects.json', '{"truncated":');
  put(root, 'projects.json.bak', '{"projects":[]}');
  put(root, 'scheduler-queue.json', '[broken');
  put(root, 'routing-config.json', '{"ok":true}');
  const result = repairStorage(root, { now: Date.UTC(2026, 11, 1) });
  assert.deepEqual(result.restored, ['projects.json']);
  assert.deepEqual(result.movedAside.sort(), ['projects.json', 'scheduler-queue.json']);
  assert.equal(fs.readFileSync(path.join(root, 'projects.json'), 'utf8'), '{"projects":[]}');
  assert.ok(!fs.existsSync(path.join(root, 'scheduler-queue.json')));
  assert.equal(fs.readFileSync(path.join(root, 'scheduler-queue.json.broken-2026-12-01T00-00-00-000Z'), 'utf8'), '[broken');
  assert.equal(fs.readFileSync(path.join(root, 'routing-config.json'), 'utf8'), '{"ok":true}');
  assert.match(describe(result).join('; '), /restored projects\.json.*set aside damaged scheduler-queue\.json/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('repair on a healthy folder fixes nothing and says nothing', () => {
  const root = tmp();
  put(root, 'projects.json', '{}');
  const result = repairStorage(root);
  assert.deepEqual(describe(result), []);
  assert.deepEqual(repairStorage(path.join(root, 'missing')).failed, []);
  fs.rmSync(root, { recursive: true, force: true });
});

function settingsFixture() {
  const schema = schemaFrom(require('../package.json'));
  const dir = tmp();
  const live = {};
  const get = (key) => (key in live ? live[key] : schema[key].default);
  const set = async (key, value) => { if (value === undefined) delete live[key]; else live[key] = value; };
  const settings = createSettingsFile({ dir, schema, get, set });
  return { dir, live, settings, schema, file: path.join(dir, FILE), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('settings file repair moves a typo-ridden file aside and writes a fresh one; a good file is left alone', () => {
  const f = settingsFixture();
  f.settings.sync();
  assert.equal(f.settings.repair(), null);
  fs.writeFileSync(f.file, '{ "aiChatPanel.detailLevel": 3,, }');
  const aside = f.settings.repair(Date.UTC(2026, 11, 1));
  assert.match(aside, /clanker-settings\.json\.broken-2026-12-01/);
  assert.equal(fs.readFileSync(aside, 'utf8'), '{ "aiChatPanel.detailLevel": 3,, }');
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(f.file, 'utf8')));
  f.cleanup();
});

test('resetAll saves the old values, resets every setting including protected ones, and the backup imports back', async () => {
  const f = settingsFixture();
  f.live['aiChatPanel.detailLevel'] = 5;
  f.live['aiChatPanel.permissionMode'] = f.schema['aiChatPanel.permissionMode'].enum.find((v) => v !== f.schema['aiChatPanel.permissionMode'].default);
  const result = await f.settings.resetAll(Date.UTC(2026, 11, 1));
  assert.equal(result.ok, true);
  assert.deepEqual(result.applied.sort(), ['aiChatPanel.detailLevel', 'aiChatPanel.permissionMode']);
  assert.deepEqual(f.live, {});
  assert.equal(path.basename(result.backup), 'clanker-settings.backup-2026-12-01T00-00-00-000Z.json');
  const backup = JSON.parse(fs.readFileSync(result.backup, 'utf8'));
  assert.equal(backup['aiChatPanel.detailLevel'], 5);
  const restored = await f.settings.applyText(fs.readFileSync(result.backup, 'utf8'), { trusted: true, source: 'import' });
  assert.equal(restored.ok, true);
  assert.equal(f.live['aiChatPanel.detailLevel'], 5);
  f.cleanup();
});
