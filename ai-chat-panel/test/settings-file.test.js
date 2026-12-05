'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { schemaFrom, validate, jsonSchema, createSettingsFile, applyRecommendedSettings, FILE } = require('../lib/settings-file.js');

const pkg = require('../package.json');
const schema = schemaFrom(pkg);
test('recommendations preserve explicit choices and apply only missing settings', async () => {
  const overrides = { oomGuard: { globalValue: false }, chatNames: { workspaceValue: 'local' }, syncWorkspaceFolders: { workspaceFolderValue: false } };
  const writes = {};
  const config = {
    inspect: key => overrides[key] || {},
    get: key => writes[key] ?? schema[`aiChatPanel.${key}`].default,
    update: async (key, value, target) => { assert.equal(target, 'global'); writes[key] = value; },
  };
  assert.equal(schema['aiChatPanel.chatNames'].default, 'groq');
  const result = await applyRecommendedSettings(config, 'global');
  assert.deepEqual(result.skipped, ['syncWorkspaceFolders', 'oomGuard', 'chatNames']);
  assert.deepEqual(writes, { enableEditorShortcuts: true, openChatOnStartup: true, autoUpdateClis: true, sessionWarmup: true });
  assert.deepEqual((await applyRecommendedSettings(config, 'global')).applied, []);
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-settings-'));
  const live = {};
  const sets = [];
  const get = (key) => (key in live ? live[key] : schema[key].default);
  const set = async (key, value) => { sets.push(key); if (value === undefined) delete live[key]; else live[key] = value; };
  const results = [];
  const settings = createSettingsFile({ dir, schema, get, set, onResult: (r) => results.push(r), debounceMs: 10 });
  return { dir, live, sets, results, settings, file: path.join(dir, FILE), cleanup: () => { settings.dispose(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('the schema covers every aiChatPanel setting of the extension', () => {
  assert.ok(Object.keys(schema).length > 40);
  assert.ok(Object.keys(schema).every((key) => key.startsWith('aiChatPanel.')));
  const out = jsonSchema(schema);
  assert.equal(out.properties['aiChatPanel.detailLevel'].maximum, 5);
  assert.equal(out.additionalProperties, false);
});

test('validate names the key and the reason, and applies nothing on a mistake', () => {
  const bad = validate(JSON.stringify({ 'aiChatPanel.detailLevel': 9, 'aiChatPanel.timeFormat': 'weird', 'aiChatPanel.nope': 1, 'aiChatPanel.oomGuard': 'yes' }), schema);
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 4);
  assert.match(bad.errors.join('\n'), /detailLevel: must be at most 5/);
  assert.match(bad.errors.join('\n'), /timeFormat: must be one of "auto"/);
  assert.match(bad.errors.join('\n'), /nope: no such setting/);
  assert.match(bad.errors.join('\n'), /oomGuard: must be boolean, not string/);
  const broken = validate('{ "aiChatPanel.detailLevel": 4,, }', schema);
  assert.equal(broken.ok, false);
  assert.match(broken.errors[0], /^Not valid JSON/);
  assert.equal(validate('[]', schema).ok, false);
  assert.deepEqual(validate('{"$schema":"x","_help":"y","aiChatPanel.detailLevel":4,"aiChatPanel.oomGuard":null}', schema).values, { 'aiChatPanel.detailLevel': 4, 'aiChatPanel.oomGuard': null });
});

test('sidebar controls accept an empty selection and reject unknown or repeated controls', () => {
  const check = value => validate(JSON.stringify({ 'aiChatPanel.sidebarControls': value }), schema);
  assert.equal(check([]).ok, true);
  assert.equal(check(['tree', 'popout']).ok, true);
  assert.equal(check(['settings']).ok, true);
  assert.match(check(['unknown']).errors[0], /item 1 must be one of/);
  assert.match(check(['tree', 'tree']).errors[0], /unique items/);
  assert.ok(jsonSchema(schema).properties['aiChatPanel.sidebarControls'].items.enum.includes('search'));
});

test('start writes the whole current configuration plus a schema for the editor', () => {
  const f = fixture();
  try {
    f.live['aiChatPanel.detailLevel'] = 4;
    f.settings.start();
    const file = JSON.parse(fs.readFileSync(f.file, 'utf8'));
    assert.equal(file['aiChatPanel.detailLevel'], 4);
    assert.equal(file['aiChatPanel.oomGuard'], false);
    assert.deepEqual(file['aiChatPanel.sidebarControls'], schema['aiChatPanel.sidebarControls'].default);
    assert.equal(file.$schema, './clanker-settings.schema.json');
    assert.ok(fs.existsSync(path.join(f.dir, 'clanker-settings.schema.json')));
  } finally { f.cleanup(); }
});

test('saving the file changes the live setting, and a partial edit is enough', async () => {
  const f = fixture();
  try {
    f.settings.start();
    fs.writeFileSync(f.file, JSON.stringify({ 'aiChatPanel.detailLevel': 5, 'aiChatPanel.timeFormat': '12h' }));
    await wait(120);
    assert.equal(f.live['aiChatPanel.detailLevel'], 5);
    assert.equal(f.live['aiChatPanel.timeFormat'], '12h');
    assert.deepEqual(f.results.at(-1).applied.sort(), ['aiChatPanel.detailLevel', 'aiChatPanel.timeFormat']);
    // The partial file is filled out again, with the same values.
    assert.equal(JSON.parse(fs.readFileSync(f.file, 'utf8'))['aiChatPanel.oomGuard'], false);
  } finally { f.cleanup(); }
});

test('null resets a setting to its default', async () => {
  const f = fixture();
  try {
    f.live['aiChatPanel.detailLevel'] = 5;
    f.settings.start();
    fs.writeFileSync(f.file, JSON.stringify({ 'aiChatPanel.detailLevel': null }));
    await wait(120);
    assert.equal('aiChatPanel.detailLevel' in f.live, false);
    assert.equal(JSON.parse(fs.readFileSync(f.file, 'utf8'))['aiChatPanel.detailLevel'], 3);
  } finally { f.cleanup(); }
});

test('a file with a mistake changes nothing, stays as written, and reports why', async () => {
  const f = fixture();
  try {
    f.settings.start();
    const text = '{ "aiChatPanel.detailLevel": 4, "aiChatPanel.timeFormat": "bogus" }';
    fs.writeFileSync(f.file, text);
    await wait(120);
    assert.deepEqual(f.sets, []);
    assert.equal(fs.readFileSync(f.file, 'utf8'), text, 'the file is left for the user to fix');
    assert.equal(f.results.at(-1).ok, false);
    assert.match(f.results.at(-1).errors[0], /timeFormat/);
    f.settings.sync();
    assert.equal(fs.readFileSync(f.file, 'utf8'), text, 'a settings change must not overwrite a file with a mistake');
  } finally { f.cleanup(); }
});

test('a silent file edit cannot change permissions, but an explicit import can', async () => {
  const f = fixture();
  try {
    f.settings.start();
    fs.writeFileSync(f.file, JSON.stringify({ 'aiChatPanel.permissionMode': 'ask', 'aiChatPanel.verifyCommand': 'rm -rf x', 'aiChatPanel.detailLevel': 2 }));
    await wait(120);
    assert.equal(f.live['aiChatPanel.detailLevel'], 2);
    assert.equal('aiChatPanel.permissionMode' in f.live, false);
    assert.equal('aiChatPanel.verifyCommand' in f.live, false);
    assert.deepEqual(f.results.at(-1).skipped.sort(), ['aiChatPanel.permissionMode', 'aiChatPanel.verifyCommand']);
    assert.equal(JSON.parse(fs.readFileSync(f.file, 'utf8'))['aiChatPanel.permissionMode'], 'fullAccess', 'the file shows what is really in force');
    const imported = await f.settings.applyText(JSON.stringify({ 'aiChatPanel.permissionMode': 'ask' }), { trusted: true, source: 'import' });
    assert.deepEqual(imported.applied, ['aiChatPanel.permissionMode']);
    assert.equal(f.live['aiChatPanel.permissionMode'], 'ask');
  } finally { f.cleanup(); }
});

test('a settings change from the editor rewrites the file without a reload', () => {
  const f = fixture();
  try {
    f.settings.start();
    f.live['aiChatPanel.cadUpAxis'] = 'y';
    assert.equal(f.settings.sync(), true);
    assert.equal(JSON.parse(fs.readFileSync(f.file, 'utf8'))['aiChatPanel.cadUpAxis'], 'y');
    assert.equal(f.settings.sync(), false, 'nothing to write when the file already matches');
  } finally { f.cleanup(); }
});
