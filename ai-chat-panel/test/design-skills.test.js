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
const NAMES = ['cad-design', 'electrical-engineering', 'onshape-featurescript', 'blender'];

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

test('blender skill scripts: pure math, offline asset ledger, zip-slip guard, and AI-photo dry-run', { skip: spawnSync('python3', ['--version']).status !== 0 }, () => {
  const scriptsDir = path.join(SKILLS, 'blender', 'scripts');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blender-skill-'));
  const py = (code, env = {}) => spawnSync('python3', ['-I', '-B', '-c', code], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', ...env },
  });

  // 1. blender_kit pure helpers (Blender 4.x and 5.x look resolution, framing distance, AABB overlap)
  const kitCheck = py(`
import sys, json
sys.path.insert(0, ${JSON.stringify(scriptsDir)})
import blender_kit as bk
assert bk.mm(85) == 0.085
assert bk.cm(12) == 0.12
d = bk.compute_camera_distance((0.1, 0.1, 0.2), lens_mm=85.0, res_x=1536, res_y=1024, margin=1.2)
assert 0.5 < d < 2.0, d
assert bk.resolve_look_name(['None', 'High Contrast', 'Medium High Contrast'], 'AgX - Medium High Contrast') == 'Medium High Contrast'
assert bk.resolve_look_name(['None', 'AgX - Punchy', 'AgX - Medium High Contrast'], 'Medium High Contrast') == 'AgX - Medium High Contrast'
assert bk.aabb_overlap_mm(((0,0,0),(0.1,0.1,0.1)), ((0.09,0,0),(0.2,0.1,0.1))) == (10.0, 100.0, 100.0)
assert bk.aabb_overlap_mm(((0,0,0),(0.1,0.1,0.1)), ((0.1,0,0),(0.2,0.1,0.1))) is None
for p in ('raw_aluminum', 'gunmetal_anodized', 'obsidian_anodized', 'international_orange', 'matte_chalk', 'sage_olive', 'frosted_polycarb'):
    assert p in bk.MATERIAL_PRESETS, p
print('KIT_OK')
`);
  assert.equal(kitCheck.status, 0, kitCheck.stderr);
  assert.match(kitCheck.stdout, /KIT_OK/);

  // 2. asset-fetch offline search ranking, zip-slip protection, and attribution ledger
  const cacheDir = path.join(tmp, 'cache');
  const outDir = path.join(tmp, 'assets');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, 'polyhaven_models.json'), JSON.stringify({
    ArmChair_01: { name: 'Midcentury Walnut Armchair', categories: ['furniture'], tags: ['chair', 'walnut'], dimensions: [700.0, 720.0, 820.0], polycount: 14000, download_count: 85000 },
    Stone_01: { name: 'Mossy Boulder', categories: ['nature'], tags: ['rock'], download_count: 12000 },
  }));
  const fetchCheck = py(`
import sys, zipfile
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(scriptsDir)})
import importlib.util
spec = importlib.util.spec_from_file_location('asset_fetch', Path(${JSON.stringify(scriptsDir)}) / 'asset-fetch.py')
af = importlib.util.module_from_spec(spec); spec.loader.exec_module(af)
hits = af.search_polyhaven('walnut chair', 'model', 5, Path(${JSON.stringify(cacheDir)}))
assert len(hits) == 1 and hits[0]['id'] == 'polyhaven:ArmChair_01'
assert hits[0]['dimensions_mm'] == [700.0, 720.0, 820.0]
bad_zip = Path(${JSON.stringify(tmp)}) / 'bad.zip'
with zipfile.ZipFile(bad_zip, 'w') as zf:
    zf.writestr('../escape.txt', 'nope')
try:
    af.safe_extract_zip(bad_zip, Path(${JSON.stringify(outDir)}))
    raise AssertionError('should have rejected zip-slip')
except RuntimeError as e:
    assert 'unsafe zip member' in str(e)
af.record_download(Path(${JSON.stringify(outDir)}), {
    'id': 'polyhaven:ArmChair_01', 'source': 'polyhaven', 'type': 'model',
    'license': 'CC0 1.0 Public Domain', 'author': 'Poly Haven',
    'url': 'https://polyhaven.com/a/ArmChair_01', 'primary_path': '/tmp/ArmChair_01.gltf', 'files': []
})
attr = (Path(${JSON.stringify(outDir)}) / 'ATTRIBUTIONS.md').read_text(encoding='utf-8')
assert 'polyhaven:ArmChair_01' in attr and 'CC0' in attr
print('FETCH_OK')
`);
  assert.equal(fetchCheck.status, 0, fetchCheck.stderr);
  assert.match(fetchCheck.stdout, /FETCH_OK/);

  // 3. ai-photo dry-run CLI with real-world metadata
  const refImg = path.join(tmp, 'blockout.png');
  fs.writeFileSync(refImg, Buffer.from('89504e470d0a1a0a', 'hex'));
  const metaFile = path.join(tmp, 'meta.json');
  fs.writeFileSync(metaFile, JSON.stringify({
    resolution: [1536, 1024],
    camera: { lens_mm: 85.0, dof_fstop: 4.0 },
    subjects: [{ name: 'Espresso_Tamper', dims_mm: [58, 58, 92] }],
  }));
  const photoOut = path.join(tmp, 'hero_photo.png');
  const photoRun = spawnSync('python3', [
    '-I', '-B', path.join(scriptsDir, 'ai-photo.py'), 'generate',
    '--ref', refImg,
    '--ref-role', '3D Blender geometry & proportions lock',
    '--meta', metaFile,
    '--style', 'daylight-editorial',
    '--prompt', 'Bead-blasted matte black aluminum on travertine stone, morning window light.',
    '--provider', 'dry-run',
    '--out', photoOut,
    '--json',
  ], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(photoRun.status, 0, photoRun.stderr);
  const manifest = JSON.parse(photoRun.stdout);
  assert.equal(manifest.provider, 'dry-run');
  assert.equal(manifest.style, 'daylight-editorial');
  assert.equal(manifest.aspect, '3:2');
  assert.match(manifest.prompt, /LeManoosh|Hasselblad/i);
  assert.match(manifest.prompt, /Espresso_Tamper \(58x58x92 mm\)/);
  assert.match(manifest.prompt, /85(?:\.0)?mm lens at f\/4(?:\.0)?/);
  assert.ok(fs.existsSync(path.join(tmp, 'hero_photo.prompt.txt')));
  assert.ok(fs.existsSync(path.join(tmp, 'hero_photo.manifest.json')));
});
