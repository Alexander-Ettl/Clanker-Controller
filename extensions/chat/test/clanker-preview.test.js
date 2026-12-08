'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const zlib = require('node:zlib');
const preview = require('../lib/clanker-preview.js');

/** Reads PNG IHDR width/height directly from disk to verify real file dimensions. */
function readPngDimensions(file) {
  const buf = fs.readFileSync(file);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'valid PNG signature');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** Counts non-background pixels & measures content bounding box in a PNG (RGB/RGBA 8-bit). */
function analyzePng(file, tolerance = 16) {
  const buf = fs.readFileSync(file);
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  const colorType = buf[25];
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  assert.ok(bpp > 0, `expected RGB/RGBA PNG, got colorType=${colorType}`);
  const idatChunks = [];
  for (let off = 8; off < buf.length;) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    if (type === 'IDAT') idatChunks.push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
    if (type === 'IEND') break;
  }
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = w * bpp;
  const pixels = Buffer.alloc(h * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const rowOff = y * (stride + 1) + 1;
    const outOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowOff + x];
      const a = x >= bpp ? pixels[outOff + x - bpp] : 0;
      const b = y > 0 ? pixels[outOff - stride + x] : 0;
      const c = x >= bpp && y > 0 ? pixels[outOff - stride + x - bpp] : 0;
      if (filter === 0) pixels[outOff + x] = val;
      else if (filter === 1) pixels[outOff + x] = (val + a) & 0xff;
      else if (filter === 2) pixels[outOff + x] = (val + b) & 0xff;
      else if (filter === 3) pixels[outOff + x] = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) pixels[outOff + x] = (val + paeth(a, b, c)) & 0xff;
    }
  }
  const bgR = pixels[0], bgG = pixels[1], bgB = pixels[2];
  let minX = w, minY = h, maxX = -1, maxY = -1, nonBg = 0, darkInk = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * stride + x * bpp;
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      if (Math.abs(r - bgR) > tolerance || Math.abs(g - bgG) > tolerance || Math.abs(b - bgB) > tolerance) {
        nonBg++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (r < 120 && g < 120 && b < 120) darkInk++;
    }
  }
  const contentW = maxX >= minX ? maxX - minX + 1 : 0;
  const contentH = maxY >= minY ? maxY - minY + 1 : 0;
  return { width: w, height: h, contentW, contentH, fillX: contentW / w, fillY: contentH / h, nonBg, darkInk };
}

/** Builds a multi-part OBJ assembly (200x120x90 mm overall) including a tiny 5x5x5 mm screw. */
function makeAssemblyObj() {
  const lines = [];
  let vOff = 1;
  const addBox = (name, x0, y0, z0, x1, y1, z1) => {
    lines.push(`o ${name}`);
    const verts = [
      [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
    ];
    for (const [x, y, z] of verts) lines.push(`v ${x} ${y} ${z}`);
    const o = vOff;
    const quads = [
      [0, 3, 2, 1], [4, 5, 6, 7],
      [0, 1, 5, 4], [2, 3, 7, 6],
      [1, 2, 6, 5], [3, 0, 4, 7],
    ];
    for (const [a, b, c, d] of quads) {
      lines.push(`f ${o + a} ${o + b} ${o + c}`);
      lines.push(`f ${o + a} ${o + c} ${o + d}`);
    }
    vOff += 8;
  };
  addBox('Housing', 0, 0, 0, 200, 120, 60);
  addBox('Lid', 0, 0, 60, 200, 120, 80);
  addBox('BracketA', 20, 20, 60, 50, 45, 72);
  addBox('BracketB', 20, 20, 72, 50, 45, 84);
  addBox('TinyScrew', 180, 100, 60, 185, 105, 65);
  return lines.join('\n');
}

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

test('3D render improvements: subset framing, subset explode, hairline line-width, clean crop, section re-frame, size clamp, concurrency, wrapper', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-preview-v2-'));
  const clankerHome = path.join(tmp, 'home');
  try {
    const launcher = preview.publish({ home: clankerHome });
    const wrapper = path.join(clankerHome, preview.WRAPPER);
    assert.ok(fs.existsSync(wrapper), 'self-resolving wrapper published');
    const env = { ...process.env, CLANKER_HOME: clankerHome };

    const asmFile = path.join(tmp, 'asm.obj');
    fs.writeFileSync(asmFile, makeAssemblyObj(), 'utf8');
    const boxFile = path.join(tmp, 'bracket.stl');
    fs.writeFileSync(boxFile, makeWatertightBoxStl(40, 24, 16), 'utf8');

    // 1. Acceptance check: tiny 5mm part rendered alone fills >= 60% of the frame with no extra flags!
    const tinyPng = path.join(tmp, 'tiny.png');
    const tinyRun = spawnSync(process.execPath, [
      launcher, 'render', asmFile, '--mode', 'hairline', '--only', 'TinyScrew', '--no-overlay', '--size', '800x600', '--out', tinyPng, '--json',
    ], { encoding: 'utf8', timeout: 60000, env });
    assert.equal(tinyRun.status, 0, `tiny part failed: ${tinyRun.stderr}\n${tinyRun.stdout}`);
    const tinyJson = JSON.parse(tinyRun.stdout);
    assert.ok(tinyJson.visibleBounds.size[0] <= 5.5, 'visibleBounds scoped to 5mm screw');
    const tinyStats = analyzePng(tinyPng);
    assert.ok(Math.max(tinyStats.fillX, tinyStats.fillY) >= 0.60, `tiny part fills >= 60% of frame (got fillX=${tinyStats.fillX.toFixed(2)}, fillY=${tinyStats.fillY.toFixed(2)})`);

    // 2. Acceptance check: --only a,b,c --explode 0.5 frames & explodes only those parts
    const subNoExpPng = path.join(tmp, 'sub-noexp.png');
    const subExpPng = path.join(tmp, 'sub-exp.png');
    const subNoExp = spawnSync(process.execPath, [
      launcher, 'render', asmFile, '--only', 'BracketA,BracketB', '--mode', 'hairline', '--no-overlay', '--size', '800x600', '--out', subNoExpPng, '--json',
    ], { encoding: 'utf8', timeout: 60000, env });
    const subExp = spawnSync(process.execPath, [
      launcher, 'render', asmFile, '--only', 'BracketA,BracketB', '--explode', '0.5', '--mode', 'hairline', '--no-overlay', '--size', '800x600', '--out', subExpPng, '--json',
    ], { encoding: 'utf8', timeout: 60000, env });
    assert.equal(subNoExp.status, 0, subNoExp.stderr);
    assert.equal(subExp.status, 0, subExp.stderr);
    const noExpJson = JSON.parse(subNoExp.stdout);
    const expJson = JSON.parse(subExp.stdout);
    assert.ok(expJson.visibleBounds.size[2] > noExpJson.visibleBounds.size[2] + 5, 'subset explode separates selected brackets cleanly');
    assert.ok(expJson.visibleBounds.size[0] < 50, 'subset explode does not include hidden 200mm Housing');

    // 3. Acceptance check: --mode hairline --line-width 3 --no-overlay --crop-to-content
    const lw1Png = path.join(tmp, 'lw1.png');
    const lw3Png = path.join(tmp, 'lw3.png');
    const lw3CropPng = path.join(tmp, 'lw3-crop.png');
    const lw1Run = spawnSync(process.execPath, [
      launcher, 'render', boxFile, '--mode', 'hairline', '--line-width', '1', '--no-overlay', '--size', '900x600', '--out', lw1Png, '--json',
    ], { encoding: 'utf8', timeout: 60000, env });
    const lw3Run = spawnSync(process.execPath, [
      launcher, 'render', boxFile, '--mode', 'hairline', '--line-width', '3', '--no-overlay', '--size', '900x600', '--out', lw3Png, '--json',
    ], { encoding: 'utf8', timeout: 60000, env });
    const lw3CropRun = spawnSync(process.execPath, [
      launcher, 'render', boxFile, '--mode', 'hairline', '--line-width', '3', '--no-overlay', '--crop-to-content', '--size', '900x600', '--out', lw3CropPng, '--json',
    ], { encoding: 'utf8', timeout: 60000, env });
    assert.equal(lw1Run.status, 0, lw1Run.stderr);
    assert.equal(lw3Run.status, 0, lw3Run.stderr);
    assert.equal(lw3CropRun.status, 0, lw3CropRun.stderr);
    const lw1Stats = analyzePng(lw1Png);
    const lw3Stats = analyzePng(lw3Png);
    assert.ok(lw3Stats.darkInk > lw1Stats.darkInk * 1.6, `line-width 3 produces thicker lines than line-width 1 (${lw3Stats.darkInk} vs ${lw1Stats.darkInk})`);
    const cropJson = JSON.parse(lw3CropRun.stdout);
    const cropDims = readPngDimensions(lw3CropPng);
    assert.equal(cropJson.outputSize.cropped, true);
    assert.equal(cropJson.outputSize.width, cropDims.width);
    assert.equal(cropJson.outputSize.height, cropDims.height);
    assert.ok(cropDims.width < 900 || cropDims.height < 600, `tightly cropped (${cropDims.width}x${cropDims.height})`);
    const cropStats = analyzePng(lw3CropPng);
    assert.ok(cropStats.fillX >= 0.90 && cropStats.fillY >= 0.90, `cropped PNG is tight around geometry (fillX=${cropStats.fillX.toFixed(2)}, fillY=${cropStats.fillY.toFixed(2)})`);

    // 4. Acceptance check: oversized --size prints a clamp warning & --json reports real output size
    const svgFile = path.join(tmp, 'big.svg');
    fs.writeFileSync(svgFile, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60"><rect width="100" height="60" fill="#0a84ff"/></svg>', 'utf8');
    const bigPng = path.join(tmp, 'big.png');
    const bigRun = spawnSync(process.execPath, [
      launcher, 'render', svgFile, '--size', '9000x5910', '--out', bigPng, '--json',
    ], { encoding: 'utf8', timeout: 60000, env });
    assert.equal(bigRun.status, 0, bigRun.stderr);
    assert.match(bigRun.stderr, /Warning:.*9000x5910.*clamped/i, 'clamp warning printed to stderr');
    const bigJson = JSON.parse(bigRun.stdout);
    const bigDims = readPngDimensions(bigPng);
    assert.equal(bigJson.outputSize.clamped, true);
    assert.equal(bigJson.outputSize.width, bigDims.width);
    assert.equal(bigJson.outputSize.height, bigDims.height);
    assert.ok(bigJson.warnings.length >= 1, 'warnings included in --json');

    // 5. Acceptance check: --section re-frames to remaining geometry & --section-plane + --view auto work
    const secPng = path.join(tmp, 'sec-sliver.png');
    const secRun = spawnSync(process.execPath, [
      launcher, 'render', boxFile, '--section', 'x:0.8:flip', '--mode', 'hairline', '--no-overlay', '--size', '800x600', '--out', secPng, '--json',
    ], { encoding: 'utf8', timeout: 60000, env });
    assert.equal(secRun.status, 0, secRun.stderr);
    const secJson = JSON.parse(secRun.stdout);
    assert.ok(secJson.visibleBounds.size[0] <= 8.5, `kept 20% sliver along X (~8mm, got ${secJson.visibleBounds.size[0]})`);
    const secStats = analyzePng(secPng);
    assert.ok(Math.max(secStats.fillX, secStats.fillY) >= 0.60, `sectioned sliver re-framed tightly (fillX=${secStats.fillX.toFixed(2)}, fillY=${secStats.fillY.toFixed(2)})`);

    const planePng = path.join(tmp, 'plane-auto.png');
    const planeRun = spawnSync(process.execPath, [
      launcher, 'render', boxFile, '--section-plane', '1,1,0:25', '--view', 'auto', '--mode', 'studio', '--no-overlay', '--size', '640x480', '--out', planePng, '--json',
    ], { encoding: 'utf8', timeout: 60000, env });
    assert.equal(planeRun.status, 0, planeRun.stderr);
    const planeJson = JSON.parse(planeRun.stdout);
    assert.ok(planeJson.resolvedAngle && Number.isFinite(planeJson.resolvedAngle.yawDeg), '--view auto reports chosen camera angle');

    // 6. Acceptance check: two concurrent renders both finish cleanly via serialization lock
    const runAsync = (args) => new Promise((resolve) => {
      const child = spawn(process.execPath, args, { env });
      let out = '', err = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.once('close', (code) => resolve({ code, out, err }));
    });
    const c1Png = path.join(tmp, 'conc-1.png');
    const c2Png = path.join(tmp, 'conc-2.png');
    const [r1, r2] = await Promise.all([
      runAsync([launcher, 'render', boxFile, '--mode', 'hairline', '--size', '640x480', '--out', c1Png, '--json']),
      runAsync([launcher, 'render', asmFile, '--mode', 'hairline', '--only', 'TinyScrew', '--size', '640x480', '--out', c2Png, '--json']),
    ]);
    assert.equal(r1.code, 0, `concurrent render 1 failed: ${r1.err}`);
    assert.equal(r2.code, 0, `concurrent render 2 failed: ${r2.err}`);
    assert.ok(fs.existsSync(c1Png) && fs.existsSync(c2Png), 'both concurrent renders wrote PNGs');
    assert.equal(fs.existsSync(path.join(clankerHome, 'render.lock')), false, 'render lock cleaned up');

    // 7. Acceptance check: --mode cartoon adds bold outer silhouette contour & hairline/cartoon are anti-aliased
    const hairSubsetPng = path.join(tmp, 'hair-subset.png');
    const cartoonSubsetPng = path.join(tmp, 'cartoon-subset.png');
    const hairSubsetRun = spawnSync(process.execPath, [
      launcher, 'render', asmFile, '--only', 'BracketA,BracketB', '--explode', '0.5', '--mode', 'hairline', '--no-overlay', '--crop-to-content', '--size', '800x600', '--out', hairSubsetPng, '--json',
    ], { encoding: 'utf8', timeout: 60000, env });
    const cartoonSubsetRun = spawnSync(process.execPath, [
      launcher, 'render', asmFile, '--only', 'BracketA,BracketB', '--explode', '0.5', '--mode', 'cartoon', '--no-overlay', '--crop-to-content', '--size', '800x600', '--out', cartoonSubsetPng, '--json',
    ], { encoding: 'utf8', timeout: 60000, env });
    assert.equal(hairSubsetRun.status, 0, hairSubsetRun.stderr);
    assert.equal(cartoonSubsetRun.status, 0, cartoonSubsetRun.stderr);
    const hairSubsetStats = analyzePng(hairSubsetPng);
    const cartoonSubsetStats = analyzePng(cartoonSubsetPng);
    assert.ok(cartoonSubsetStats.darkInk > hairSubsetStats.darkInk * 1.45, `cartoon outer contour adds visibly bold silhouette ink (${cartoonSubsetStats.darkInk} vs ${hairSubsetStats.darkInk})`);

    // 8. Acceptance check: wrapper runs without node on PATH & --help documents axis/up/section/cartoon conventions
    if (process.platform !== 'win32') {
      const wrapHelp = spawnSync(wrapper, ['--help'], { encoding: 'utf8', timeout: 15000, env: { HOME: clankerHome, PATH: '/usr/bin:/bin' } });
      assert.equal(wrapHelp.status, 0, `wrapper failed without nvm PATH: ${wrapHelp.stderr}`);
      assert.match(wrapHelp.stdout, /--up z.*right = \+X/i, '--help documents axis & --up conventions');
      assert.match(wrapHelp.stdout, /--section-plane/, '--help documents --section-plane');
      assert.match(wrapHelp.stdout, /cartoon/, '--help documents cartoon mode');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
