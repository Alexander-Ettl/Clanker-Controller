'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createCadLiveTracker,
  detectCadActivityStart,
  detectCadArtifact,
} = require('../lib/cad-live-preview.js');

test('detectCadActivityStart identifies Blender, SolidCraft, build123d, and CAD scripts without hijacking image gen', () => {
  const tracker = createCadLiveTracker();

  const sc = detectCadActivityStart({ name: 'mcp__solidcraft__batch', toolId: 't1' }, tracker);
  assert.deepEqual(sc, { active: true, engine: 'solidcraft', stepLabel: 'SolidCraft batch', targetFile: '' });

  const bl = detectCadActivityStart({ name: 'bash', command: 'blender -b --python make_dial.py', toolId: 't2' }, tracker);
  assert.deepEqual(bl, { active: true, engine: 'blender', stepLabel: 'Running Blender', targetFile: '' });

  const b123 = detectCadActivityStart({ name: 'mcp__build123d__execute', toolId: 't3' }, tracker);
  assert.deepEqual(b123, { active: true, engine: 'build123d', stepLabel: 'build123d build', targetFile: '' });

  // Must NEVER hijack image generation tools
  assert.equal(detectCadActivityStart({ name: 'generate_image', command: 'draw a cat', toolId: 'ig1' }, tracker), null);
  assert.equal(detectCadActivityStart({ name: 'bash', command: 'python3 scripts/image_gen.py --prompt "studio"', toolId: 'ig2' }, tracker), null);
  assert.equal(detectCadActivityStart({ name: 'bash', command: 'gflow generate "desk lamp"', toolId: 'ig3' }, tracker), null);
});

test('detectCadArtifact emits live revisions when the same 3D file is overwritten on disk', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-cad-live-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const stlPath = path.join(dir, 'enclosure.stl');
  fs.writeFileSync(stlPath, 'solid v1\nendsolid v1\n');
  const tracker = createCadLiveTracker();

  detectCadActivityStart({ name: 'bash', command: 'python3 build_model.py --out enclosure.stl', toolId: 'run1' }, tracker);
  const rev1 = detectCadArtifact({
    toolId: 'run1',
    name: 'bash',
    command: 'python3 build_model.py --out enclosure.stl',
    output: `Exported ${stlPath}`,
  }, tracker, dir);
  assert.equal(rev1.kind, '3d');
  assert.equal(rev1.name, 'enclosure.stl');
  assert.equal(rev1.ext, 'stl');
  assert.equal(rev1.revision, 1);

  // Repeating the exact same unchanged file does not spam duplicate updates.
  const dup = detectCadArtifact({
    toolId: 'run1b',
    name: 'bash',
    command: 'ls enclosure.stl',
    output: stlPath,
  }, tracker, dir);
  assert.equal(dup, null);

  // Overwriting the file with new geometry emits revision 2.
  fs.writeFileSync(stlPath, 'solid v2\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid v2\n');
  const nextMtime = new Date(Date.now() + 3000);
  fs.utimesSync(stlPath, nextMtime, nextMtime);

  detectCadActivityStart({ name: 'bash', command: 'python3 build_model.py --out enclosure.stl', toolId: 'run2' }, tracker);
  const rev2 = detectCadArtifact({
    toolId: 'run2',
    name: 'bash',
    command: 'python3 build_model.py --out enclosure.stl',
    output: 'Saved enclosure.stl',
  }, tracker, dir);
  assert.equal(rev2.kind, '3d');
  assert.equal(rev2.revision, 2);
  assert.equal(rev2.filePath, stlPath);
});

test('detectCadArtifact captures inline MCP screenshots and CAD render images', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-cad-img-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const tracker = createCadLiveTracker();
  detectCadActivityStart({ name: 'mcp__solidcraft__screenshot', toolId: 'sc1' }, tracker);
  const shot = detectCadArtifact({
    toolId: 'sc1',
    name: 'mcp__solidcraft__screenshot',
    images: [{ mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }],
  }, tracker, dir);
  assert.equal(shot.kind, 'image');
  assert.equal(shot.engine, 'solidcraft');
  assert.equal(shot.revision, 1);
  assert.match(shot.imageDataUri, /^data:image\/png;base64,/);

  // Blender writing a rendered PNG emits a render update too.
  const heroPng = path.join(dir, 'hero.png');
  fs.writeFileSync(heroPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
  detectCadActivityStart({ name: 'bash', command: 'blender -b scene.blend --render-output hero.png -f 1', toolId: 'bl1' }, tracker);
  const blShot = detectCadArtifact({
    toolId: 'bl1',
    name: 'bash',
    command: 'blender -b scene.blend --render-output hero.png -f 1',
    output: `Saved: '${heroPng}'`,
  }, tracker, dir);
  assert.equal(blShot.kind, 'image');
  assert.equal(blShot.engine, 'blender');
  assert.equal(blShot.filePath, heroPng);
  assert.equal(blShot.revision, 2);
});
