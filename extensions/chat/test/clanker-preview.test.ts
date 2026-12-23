'use strict';


const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const preview = require('../lib/clanker-preview.ts');

test('parseArgs handles shorthand render, sheet, section, and validation flags', () => {
  const a = preview.parseArgs(['part.stl']);
  assert.equal(a.cmd, 'render');
  assert.equal(path.basename(a.file), 'part.stl');

  const b = preview.parseArgs(['sheet', 'box.step', '--views', 'iso,front,top', '--section', 'y:0.5:flip', '--explode', '0.6']);
  assert.equal(b.cmd, 'sheet');
  assert.deepEqual(b.opts.views, ['iso', 'front', 'top']);
  assert.deepEqual(b.opts.section, { axis: 'y', frac: 0.5, absolute: null, sign: -1 });
  assert.equal(b.opts.explode, 0.6);

  const c = preview.parseArgs(['validate', 'plate.dxf', '--expect-size', '100x60', '--tolerance', '0.2', '--require-watertight', '--json']);
  assert.equal(c.cmd, 'validate');
  assert.deepEqual(c.opts.expectSize, [100, 60]);
  assert.equal(c.opts.tolerance, 0.2);
  assert.equal(c.opts.requireWatertight, true);
  assert.equal(c.opts.json, true);

  const d = preview.parseArgs([
    'render', 'asm.step', '--mode', 'hairline', '--line-width', '3', '--no-overlay',
    '--crop-to-content', '--fit', 'all', '--margin', '0.05', '--zoom', '1.4',
    '--scale', '2', '--view', 'auto', '--section-plane', '1,0,0:25mm:flip', '--timeout', '45',
  ]);
  assert.equal(d.opts.lineWidth, 3);
  assert.equal(d.opts.noOverlay, true);
  assert.equal(d.opts.cropToContent, true);
  assert.equal(d.opts.fit, 'all');
  assert.equal(d.opts.margin, 0.05);
  assert.equal(d.opts.zoom, 1.4);
  assert.equal(d.opts.scale, 2);
  assert.equal(d.opts.view, 'auto');
  assert.equal(d.opts.timeout, 45);
  assert.deepEqual(d.opts.sectionPlane, { n: [-1, 0, 0], d: -25 });

  const clamped = preview.parseSize('9000x5910', 1280, 800);
  assert.equal(clamped.clamped, true);
  assert.equal(clamped.w, 8192);
  assert.equal(clamped.h, Math.round(5910 * (8192 / 9000)));
  assert.match(clamped.warning, /9000x5910/);
});

test('runValidation enforces watertightness, dimension tolerances, and part counts', () => {
  const report3d = {
    mode: '3d',
    bounds: { size: [40, 24, 16] },
    stats: { triangles: 12 },
    meshHealth: { watertight: true, openBoundaryEdges: 0, nonManifoldEdges: 0, volume: 15360 },
    parts: [{ name: 'Body' }],
  };
  assert.equal(preview.runValidation(report3d, { requireWatertight: true, expectSize: [40, 24, 16], tolerance: 0.1 }).ok, true);

  const badDim = preview.runValidation(report3d, { expectSize: [50, 24, 16], tolerance: 0.1 });
  assert.equal(badDim.ok, false);
  assert.match(badDim.failures[0], /Dimension X is 40/);

  const openMesh = preview.runValidation(
    { ...report3d, meshHealth: { watertight: false, openBoundaryEdges: 4, nonManifoldEdges: 0 } },
    { requireWatertight: true },
  );
  assert.equal(openMesh.ok, false);

  const report2d = { mode: '2d', bounds: { size: [100, 60, 0] }, stats: { entities: 9 }, parts: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] };
  assert.equal(preview.runValidation(report2d, { expectSize: [100, 60], tolerance: 0.1, minParts: 3 }).ok, true);
  assert.equal(preview.runValidation(report2d, { minParts: 5 }).ok, false);
});

test('acquireRenderLock serializes concurrent renders and cleans up the lock file', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-preview-lock-'));
  const prevHome = process.env.CLANKER_HOME;
  process.env.CLANKER_HOME = tmp;
  try {
    const order = [];
    const rel1 = await preview.acquireRenderLock({ timeoutMs: 3000 });
    order.push('acquired-1');
    const p2 = preview.acquireRenderLock({ timeoutMs: 3000 }).then((rel2) => {
      order.push('acquired-2');
      return rel2;
    });
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(order, ['acquired-1'], 'second caller waits while first holds render.lock');
    order.push('released-1');
    rel1();
    const rel2 = await p2;
    assert.deepEqual(order, ['acquired-1', 'released-1', 'acquired-2']);
    rel2();
    assert.equal(fs.existsSync(path.join(tmp, 'render.lock')), false, 'render lock cleaned up');
  } finally {
    if (prevHome === undefined) delete process.env.CLANKER_HOME;
    else process.env.CLANKER_HOME = prevHome;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('publish writes self-resolving launcher and wrapper whose --help works without nvm PATH', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-preview-pub-'));
  const clankerHome = path.join(tmp, 'home');
  try {
    const launcher = preview.publish({ home: clankerHome });
    const wrapper = path.join(clankerHome, preview.WRAPPER);
    assert.ok(fs.existsSync(launcher), 'launcher published');
    assert.ok(fs.existsSync(wrapper), 'self-resolving wrapper published');

    const cmd = process.platform === 'win32' ? process.execPath : wrapper;
    const args = process.platform === 'win32' ? [launcher, '--help'] : ['--help'];
    const env = process.platform === 'win32' ? { ...process.env, CLANKER_HOME: clankerHome } : { HOME: clankerHome, PATH: '/usr/bin:/bin' };
    const help = spawnSync(cmd, args, { encoding: 'utf8', timeout: 15000, env });
    assert.equal(help.status, 0, `wrapper --help failed: ${help.stderr}`);
    assert.match(help.stdout, /--up z.*right = \+X/i, '--help documents axis & --up conventions');
    assert.match(help.stdout, /--section-plane/, '--help documents --section-plane');
    assert.match(help.stdout, /cartoon/, '--help documents cartoon mode');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('fea distinguishes a setup from a study and cannot silently solve an edited mesh', async () => {
  const cmd = preview.parseArgs(['fea', 'beam.step', '--study', 'beam.json', '--out', 'result']);
  assert.equal(cmd.cmd, 'fea');
  assert.equal(cmd.opts.study, path.resolve('beam.json'));
  assert.equal(preview.parseArgs(['fea', 'arm.step', '--occurrence', 'pin']).opts.occurrence, 'pin');
  await assert.rejects(preview.main(['fea', __filename, '--controls', 'size.json']), /source geometry/);
  await assert.rejects(preview.main(['fea', __filename]), /STEP or XBF/);
});
