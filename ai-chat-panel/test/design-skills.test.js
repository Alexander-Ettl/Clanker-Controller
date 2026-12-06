'use strict';
// Bundled engineering skills: catalog discovery, referenced files, the FeatureScript linter, the Onshape sync CLI against an in-memory
// Onshape, and the electrical calculator. No network and no real Onshape account are used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { discoverSkills } = require('../lib/skills-catalog');
const { lintSource } = require('../skills/onshape-featurescript/scripts/fs-lint.js');
const cli = require('../skills/onshape-featurescript/scripts/onshape-fs.js');

const SKILLS = path.join(__dirname, '..', 'skills');
const NAMES = ['cad-design', 'electrical-engineering', 'onshape-featurescript'];

test('bundled engineering skills are discovered with their descriptions', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-home-'));
  const { skills } = discoverSkills({ home, env: {}, bundledDir: SKILLS });
  for (const name of NAMES) {
    const skill = skills.find((s) => s.name === name);
    assert.ok(skill, `${name} is listed`);
    assert.ok(skill.description.length > 80, `${name} has a real description`);
    assert.equal(skill.origin, 'bundled');
  }
});

test('every file a SKILL.md points at exists', () => {
  for (const name of NAMES) {
    const text = fs.readFileSync(path.join(SKILLS, name, 'SKILL.md'), 'utf8');
    const refs = new Set([...text.matchAll(/(?:reference|scripts|templates)\/[A-Za-z0-9._-]+/g)].map((m) => m[0]));
    assert.ok(refs.size > 0, `${name} references files`);
    for (const ref of refs) assert.ok(fs.existsSync(path.join(SKILLS, name, ref)), `${name}: ${ref} exists`);
  }
  if (process.platform !== 'win32') assert.ok(fs.statSync(path.join(SKILLS, 'cad-design', 'scripts', 'review-shots.sh')).mode & 0o111, 'review-shots.sh is executable');
});

const GOOD = `FeatureScript 2960;
import(path : "onshape/std/common.fs", version : "2960.0");

annotation { "Feature Type Name" : "Thing" }
export const thing = defineFeature(function(context is Context, id is Id, definition is map)
    precondition
    {
        annotation { "Name" : "Size" }
        isLength(definition.size, LENGTH_BOUNDS);
    }
    {
        var s = newSketchOnPlane(context, id + "sketch1", { "sketchPlane" : XY_PLANE });
        opExtrude(context, id + "extrude1", { "entities" : qSketchRegion(id + "sketch1") });
    });
`;

test('fs-lint accepts a well-formed feature and the bundled template', () => {
  assert.deepEqual(lintSource(GOOD), []);
  const template = fs.readFileSync(path.join(SKILLS, 'onshape-featurescript', 'templates', 'feature.fs'), 'utf8')
    .replace(/\{\{STD\}\}/g, '2960').replace(/\{\{NAME\}\}/g, 'Block').replace(/\{\{FEATURE\}\}/g, 'block');
  assert.deepEqual(lintSource(template), []);
});

test('fs-lint finds the mistakes Onshape rejects late or ignores', () => {
  const rules = (src) => lintSource(src).map((f) => `${f.severity}:${f.rule}`);
  assert.ok(rules(GOOD.replace('FeatureScript 2960;', '')).includes('error:header'));
  assert.ok(rules(GOOD.replace('"Size"', '"Size 5°"')).includes('error:non-ascii'));
  assert.ok(rules(GOOD.replace(/\}\);\s*$/, ');')).includes('error:brackets'));
  assert.ok(rules(GOOD.replace('"Name" : "Size"', '"Nmae" : "Size", "Defualt" : 1')).includes('warning:annotation-key'));
  assert.ok(rules(GOOD.replace('opExtrude(', 'var z = definition.height; opExtrude(')).includes('warning:parameter-id'));
  assert.ok(rules(GOOD.replace('id + "extrude1", { "entities" : qSketchRegion(id + "sketch1") });', 'id + "e", {});\n        opExtrude(context, id + "e", {});')).includes('warning:duplicate-id'));
  assert.ok(rules(GOOD.replace('version : "2960.0"', 'version : "2800.0"')).includes('warning:std-version'));
  assert.ok(rules(GOOD.replace('annotation { "Feature Type Name" : "Thing" }\n', '')).includes('warning:feature-name'));
  assert.deepEqual(rules('FeatureScript 2960;\n// ) unbalanced in a comment and "(" in a string\nconst a = "(";'), []);
});

// ---- In-memory Onshape ----
function fakeOnshape(initial) {
  const studios = new Map(Object.entries(initial)); // id -> {name, contents, mv}
  const calls = [];
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = async (url, opts) => {
    const u = new URL(url);
    const p = u.pathname.replace(/^\/api\/v10/, '');
    calls.push(`${opts.method} ${p}`);
    assert.match(opts.headers.Authorization, /^Basic /);
    let m;
    if (opts.method === 'GET' && /\/documents\/d\/\w+\/w\/\w+\/elements$/.test(p)) return json([...studios].map(([id, s]) => ({ id, name: s.name, elementType: 'FEATURESTUDIO' })));
    if (opts.method === 'GET' && (m = /\/featurestudios\/d\/\w+\/w\/\w+\/e\/(\w+)$/.exec(p))) {
      const s = studios.get(m[1]);
      return s ? json({ contents: s.contents, sourceMicroversion: `mv${s.mv}`, serializationVersion: '1.2.0', libraryVersion: 2960 }) : json({ message: 'nope' }, 404);
    }
    if (opts.method === 'POST' && (m = /\/featurestudios\/d\/\w+\/w\/\w+\/e\/(\w+)$/.exec(p))) {
      const body = JSON.parse(opts.body);
      const s = studios.get(m[1]);
      assert.equal(body.sourceMicroversion, `mv${s.mv}`, 'push sends the current microversion');
      assert.equal(body.rejectMicroversionSkew, false);
      s.contents = body.contents; s.mv += 1;
      return json({ notices: s.contents.includes('BROKEN') ? [{ message: 'Syntax error near BROKEN' }] : [] });
    }
    if (opts.method === 'POST' && /\/featurestudios\/d\/\w+\/w\/\w+$/.test(p)) {
      const id = `new${studios.size}`;
      studios.set(id, { name: JSON.parse(opts.body).name, contents: 'FeatureScript 2960;\n', mv: 1 });
      return json({ id });
    }
    if (opts.method === 'GET' && /\/featurespecs$/.test(p)) return json([{ featureType: 'thing' }]);
    if (opts.method === 'GET' && p === '/users/sessioninfo') return json({ id: 'u' });
    return json({ message: `unhandled ${opts.method} ${p}` }, 500);
  };
  return { fetchImpl, studios, calls };
}

const DID = 'a'.repeat(24);
const WID = 'b'.repeat(24);
const URL_IN = `https://cad.onshape.com/documents/${DID}/w/${WID}/e/${'c'.repeat(24)}`;

async function run(argv, ctx) {
  return cli.main(argv, { ...ctx, env: { ONSHAPE_ACCESS_KEY: 'ak', ONSHAPE_SECRET_KEY: 'sk' }, home: ctx.home });
}

test('onshape-fs: init, pull, edit, conflict detection, push and new', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'onshape-fs-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onshape-home-'));
  const api = fakeOnshape({ el1: { name: 'My Feature', contents: GOOD, mv: 1 } });
  const ctx = { cwd, home, fetchImpl: api.fetchImpl };

  assert.match(await run(['init', URL_IN], ctx), /Linked https:\/\/cad\.onshape\.com/);
  assert.match(fs.readFileSync(path.join(cwd, '.gitignore'), 'utf8'), /^\.onshape\/$/m);
  assert.match(await run(['list'], ctx), /el1  My Feature/);

  assert.match(await run(['pull', '--all'], ctx), /pull  fs[\\/]My_Feature\.fs/);
  const file = path.join(cwd, 'fs', 'My_Feature.fs');
  assert.equal(fs.readFileSync(file, 'utf8'), GOOD);
  assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, 'onshape.json'), 'utf8')).stdVersion, '2960');
  assert.match(await run(['status'], ctx), /My_Feature\s+in sync/);

  // local edit -> push
  fs.writeFileSync(file, GOOD.replace('"Size"', '"Length"'));
  assert.match(await run(['status'], ctx), /local edits to push/);
  assert.match(await run(['diff'], ctx), /-\s+annotation \{ "Name" : "Size" \}|\+\s+annotation \{ "Name" : "Length" \}/);
  const pushed = await run(['push'], ctx);
  assert.match(pushed, /push  My_Feature/);
  assert.match(pushed, /feature specs recognised: 1 \(thing\)/);
  assert.match(api.studios.get('el1').contents, /Length/);
  assert.match(await run(['status'], ctx), /in sync/);

  // somebody edits in Onshape, and we edit locally: push must refuse
  api.studios.get('el1').contents += '\n// edited in Onshape\n'; api.studios.get('el1').mv += 1;
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"Length"', '"Span"'));
  assert.match(await run(['status'], ctx), /CONFLICT/);
  await assert.rejects(run(['push'], ctx), (e) => e.exitCode === 3 && /Onshape has edits/.test(e.message));
  assert.match(api.studios.get('el1').contents, /edited in Onshape/);
  assert.match(await run(['pull'], ctx), /skip  My_Feature: local file has unpushed edits/);
  assert.match(await run(['push', '--force'], ctx), /push  My_Feature/);
  assert.match(api.studios.get('el1').contents, /Span/);

  // lint errors block the push, notices from Onshape are shown
  fs.writeFileSync(file, GOOD.replace('FeatureScript 2960;', ''));
  await assert.rejects(run(['push'], ctx), (e) => e.exitCode === 6 && /Missing `FeatureScript/.test(e.message));
  fs.writeFileSync(file, `${GOOD}\n// BROKEN\n`);
  assert.match(await run(['push'], ctx), /Syntax error near BROKEN/);

  // new studio from the template
  const made = await run(['new', 'Corner Brace'], ctx);
  assert.match(made, /new   fs[\\/]Corner_Brace\.fs -> Onshape element new1/);
  assert.match(api.studios.get('new1').contents, /Feature Type Name" : "Corner Brace"/);
  assert.match(api.studios.get('new1').contents, /export const cornerBrace = defineFeature/);
  assert.match(await run(['url', 'Corner_Brace'], ctx), new RegExp(`/documents/${DID}/w/${WID}/e/new1$`));
  assert.match(await run(['lint'], ctx), /lint: 2 file\(s\) clean/);
});

test('onshape-fs: URL parsing, credentials and read-only workspace guard', () => {
  assert.deepEqual(cli.parseOnshapeUrl(URL_IN), { baseUrl: 'https://cad.onshape.com', documentId: DID, workspaceId: WID, elementId: 'c'.repeat(24) });
  assert.throws(() => cli.parseOnshapeUrl(URL_IN.replace('/w/', '/v/')), /Only workspaces/);
  assert.throws(() => cli.parseOnshapeUrl('https://example.com/nothing'), /does not contain/);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'onshape-home-'));
  assert.throws(() => cli.loadCredentials({}, home), (e) => e.exitCode === 4 && /dev-portal\.onshape\.com\/keys/.test(e.message));
  assert.equal(cli.loadCredentials({ ONSHAPE_ACCESS_KEY: 'a', ONSHAPE_SECRET_KEY: 'b' }, home).source, 'environment');
  fs.mkdirSync(path.join(home, '.config', 'onshape'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'onshape', 'credentials.json'), JSON.stringify({ accessKey: 'x', secretKey: 'y' }), { mode: 0o600 });
  assert.equal(cli.loadCredentials({}, home).accessKey, 'x');
  assert.equal(cli.featureIdentifier('Corner Brace v2'), 'cornerBraceV2');
  assert.equal(cli.safeFileName('My / Feature: 1'), 'My_Feature_1');
});

test('API errors name the cause and never echo the keys', async () => {
  const client = new cli.Onshape({ baseUrl: 'https://cad.onshape.com', credentials: { accessKey: 'SECRETAK', secretKey: 'SECRETSK' }, fetchImpl: async () => new Response('{"message":"Unauthorized"}', { status: 401 }) });
  await assert.rejects(client.session(), (e) => /401/.test(e.message) && /API key pair/.test(e.message) && !/SECRET/.test(e.message));
});

test('ee-calc computes the documented examples', { skip: spawnSync('python3', ['--version']).status !== 0 }, () => {
  const calc = path.join(SKILLS, 'electrical-engineering', 'scripts', 'ee-calc.py');
  const run = (...args) => spawnSync('python3', ['-I', calc, ...args], { encoding: 'utf8' });
  const divider = run('divider', '--vin', '12', '--vout', '3.3', '--rbottom', '10k');
  assert.equal(divider.status, 0);
  assert.match(divider.stdout, /Rt = 26\.1 kohm, Rb = 10 kohm -> Vout = 3\.3241 V/);
  assert.match(run('i2c', '--vdd', '3.3', '--cbus', '100p', '--mode', 'fast').stdout, /= 3\.541 kohm/);
  assert.match(run('i2c', '--vdd', '3.3', '--cbus', '1n', '--mode', 'fast').stdout, /NO VALID PULL-UP/);
  assert.match(run('buck', '--vin', '12', '--vout', '3.3', '--iout', '2', '--fsw', '500k').stdout, /L = .* 6\.836 uH/);
  assert.equal(run('divider', '--vin', 'abc', '--vout', '3').status, 2);
});
