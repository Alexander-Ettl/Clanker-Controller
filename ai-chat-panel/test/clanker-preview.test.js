'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const preview = require('../lib/clanker-preview.js');

/** Builds a watertight 40 × 24 × 16 mm rectangular prism ASCII STL with a cylindrical top boss. */
function makeWatertightBoxStl(w = 40, d = 24, h = 16) {
  const tris = [];
  const pushQuad = (a, b, c, dPt) => { tris.push([a, b, c], [a, c, dPt]); };
  const x0 = 0, x1 = w, y0 = 0, y1 = d, z0 = 0, z1 = h;
  pushQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]); // +Z
  pushQuad([x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0]); // -Z
  pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]); // -Y
  pushQuad([x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]); // +Y
  pushQuad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]); // +X
  pushQuad([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]); // -X
  const out = ['solid bracket'];
  for (const [a, b, c] of tris) {
    out.push('facet normal 0 0 0', 'outer loop',
      `vertex ${a[0]} ${a[1]} ${a[2]}`,
      `vertex ${b[0]} ${b[1]} ${b[2]}`,
      `vertex ${c[0]} ${c[1]} ${c[2]}`,
      'endloop', 'endfacet');
  }
  out.push('endsolid bracket');
  return out.join('\n');
}

/** Builds a clean 2D DXF mounting plate (100 × 60 mm) with 4 corner mounting holes and center cutout. */
function makePlateDxf() {
  const lines = [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
  ];
  const addLine = (layer, x1, y1, x2, y2) => {
    lines.push('0', 'LINE', '8', layer, '10', String(x1), '20', String(y1), '11', String(x2), '21', String(y2));
  };
  const addCircle = (layer, cx, cy, r) => {
    lines.push('0', 'CIRCLE', '8', layer, '10', String(cx), '20', String(cy), '40', String(r));
  };
  addLine('OUTLINE', 0, 0, 100, 0);
  addLine('OUTLINE', 100, 0, 100, 60);
  addLine('OUTLINE', 100, 60, 0, 60);
  addLine('OUTLINE', 0, 60, 0, 0);
  addCircle('HOLES', 10, 10, 3);
  addCircle('HOLES', 90, 10, 3);
  addCircle('HOLES', 90, 50, 3);
  addCircle('HOLES', 10, 50, 3);
  addCircle('CUTOUT', 50, 30, 14);
  lines.push('0', 'ENDSEC', '0', 'EOF');
  return lines.join('\n');
}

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
});

test('published launcher renders 3D STL sheet + validates watertight bounds + renders 2D DXF and SVG', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-preview-test-'));
  try {
    const launcher = preview.publish({ home: path.join(tmp, 'home') });
    assert.ok(fs.existsSync(launcher), 'launcher published');

    const stlFile = path.join(tmp, 'bracket.stl');
    fs.writeFileSync(stlFile, makeWatertightBoxStl(40, 24, 16), 'utf8');
    const sheetPng = path.join(tmp, 'bracket-sheet.png');

    // 1. Validate 3D STL + emit 2x2 sheet in one command
    const vPass = spawnSync(process.execPath, [
      launcher, 'validate', stlFile,
      '--require-watertight', '--expect-size', '40x24x16', '--tolerance', '0.1',
      '--sheet', sheetPng, '--json',
    ], { encoding: 'utf8', timeout: 60000 });
    assert.equal(vPass.status, 0, `validate pass failed: ${vPass.stderr}\n${vPass.stdout}`);
    const parsed = JSON.parse(vPass.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.meshHealth.watertight, true);
    assert.equal(parsed.meshHealth.openBoundaryEdges, 0);
    assert.equal(parsed.meshHealth.nonManifoldEdges, 0);
    assert.equal(Math.round(parsed.meshHealth.volume), 40 * 24 * 16);
    assert.ok(fs.existsSync(sheetPng) && fs.statSync(sheetPng).size > 4000, 'contact sheet PNG written');

    // 2. Expect-size mismatch exits 1 with clear diagnostic
    const vFail = spawnSync(process.execPath, [
      launcher, 'validate', stlFile, '--expect-size', '50x24x16', '--tolerance', '0.1', '--json',
    ], { encoding: 'utf8', timeout: 60000 });
    assert.equal(vFail.status, 1, 'wrong dimension must exit 1');
    const failed = JSON.parse(vFail.stdout);
    assert.equal(failed.ok, false);
    assert.match(failed.validation.failures[0], /Dimension X is 40/);

    // 3. 2D DXF render + dimension validation
    const dxfFile = path.join(tmp, 'plate.dxf');
    fs.writeFileSync(dxfFile, makePlateDxf(), 'utf8');
    const dxfPng = path.join(tmp, 'plate-2d.png');
    const dxfRun = spawnSync(process.execPath, [
      launcher, 'validate', dxfFile, '--expect-size', '100x60', '--tolerance', '0.1',
      '--min-parts', '3', '--screenshot', dxfPng, '--json',
    ], { encoding: 'utf8', timeout: 60000 });
    assert.equal(dxfRun.status, 0, `DXF validate failed: ${dxfRun.stderr}\n${dxfRun.stdout}`);
    const dxfJson = JSON.parse(dxfRun.stdout);
    assert.equal(dxfJson.ok, true);
    assert.equal(dxfJson.mode, '2d');
    assert.equal(dxfJson.parts.length, 3);
    assert.ok(fs.existsSync(dxfPng) && fs.statSync(dxfPng).size > 2000, 'DXF PNG written');

    // 4. 2D SVG render + inspect
    const svgFile = path.join(tmp, 'badge.svg');
    fs.writeFileSync(svgFile, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="10" y="10" width="180" height="80" rx="16" fill="#2563eb"/><circle cx="60" cy="50" r="22" fill="#f97316"/></svg>', 'utf8');
    const svgPng = path.join(tmp, 'badge.png');
    const svgRun = spawnSync(process.execPath, [launcher, svgFile, '--out', svgPng, '--json'], { encoding: 'utf8', timeout: 60000 });
    assert.equal(svgRun.status, 0, `SVG render failed: ${svgRun.stderr}\n${svgRun.stdout}`);
    assert.ok(fs.existsSync(svgPng) && fs.statSync(svgPng).size > 1500, 'SVG PNG written');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
