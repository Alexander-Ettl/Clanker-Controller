#!/usr/bin/env node
// Real headless Chromium E2E test for `clanker-preview` 3D (STL/OBJ) & 2D (DXF/SVG) rendering.
// Triggered surgically by CI (`preview-e2e` job) when CAD/preview files change, or locally via `npm run test:preview-ui`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const preview = require('../lib/clanker-preview.ts');

function readPngDimensions(file) {
  const buf = fs.readFileSync(file);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'valid PNG signature');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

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
  return { width: w, height: h, contentW, contentH, fillX: contentW / w, fillY: contentH / h, nonBg, darkInk, centre: [...pixels.subarray((h >> 1) * stride + (w >> 1) * bpp, (h >> 1) * stride + (w >> 1) * bpp + 3)] };
}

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

function makeWatertightBoxStl(w = 40, d = 24, h = 16) {
  const tris = [];
  const pushQuad = (a, b, c, dPt) => { tris.push([a, b, c], [a, c, dPt]); };
  pushQuad([0, 0, h], [w, 0, h], [w, d, h], [0, d, h]);
  pushQuad([0, d, 0], [w, d, 0], [w, 0, 0], [0, 0, 0]);
  pushQuad([0, 0, 0], [w, 0, 0], [w, 0, h], [0, 0, h]);
  pushQuad([w, d, 0], [0, d, 0], [0, d, h], [w, d, h]);
  pushQuad([w, 0, 0], [w, d, 0], [w, d, h], [w, 0, h]);
  pushQuad([0, d, 0], [0, 0, 0], [0, 0, h], [0, d, h]);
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

function makePlateDxf() {
  const lines = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  const addLine = (layer, x1, y1, x2, y2) => lines.push('0', 'LINE', '8', layer, '10', String(x1), '20', String(y1), '11', String(x2), '21', String(y2));
  const addCircle = (layer, cx, cy, r) => lines.push('0', 'CIRCLE', '8', layer, '10', String(cx), '20', String(cy), '40', String(r));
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

const t0 = performance.now();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-preview-e2e-'));
const clankerHome = path.join(tmp, 'home');
const prevHome = process.env.CLANKER_HOME;
process.env.CLANKER_HOME = clankerHome;
let browser = null;

try {
  const launcher = preview.publish({ home: clankerHome });
  const env = { ...process.env, CLANKER_HOME: clankerHome };
  const boxFile = path.join(tmp, 'bracket.stl');
  fs.writeFileSync(boxFile, makeWatertightBoxStl(40, 24, 16), 'utf8');
  const asmFile = path.join(tmp, 'asm.obj');
  fs.writeFileSync(asmFile, makeAssemblyObj(), 'utf8');
  const dxfFile = path.join(tmp, 'plate.dxf');
  fs.writeFileSync(dxfFile, makePlateDxf(), 'utf8');
  const svgFile = path.join(tmp, 'badge.svg');
  fs.writeFileSync(svgFile, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="10" y="10" width="180" height="80" rx="16" fill="#2563eb"/><circle cx="60" cy="50" r="22" fill="#f97316"/></svg>', 'utf8');

  // 1. Real published launcher subprocess E2E: validate 3D STL + 2x2 contact sheet + JSON output
  const sheetPng = path.join(tmp, 'bracket-sheet.png');
  const vPass = spawnSync(process.execPath, [
    launcher, 'validate', boxFile,
    '--require-watertight', '--expect-size', '40x24x16', '--tolerance', '0.1',
    '--sheet', sheetPng, '--size', '700x460', '--json',
  ], { encoding: 'utf8', timeout: 60000, env });
  assert.equal(vPass.status, 0, `validate pass failed: ${vPass.stderr}\n${vPass.stdout}`);
  const parsed = JSON.parse(vPass.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.meshHealth.watertight, true);
  assert.equal(Math.round(parsed.meshHealth.volume), 40 * 24 * 16);
  assert.ok(fs.existsSync(sheetPng) && fs.statSync(sheetPng).size > 3000, 'contact sheet PNG written');

  // 2. Shared-browser parallel 3D & 2D rendering checks
  browser = await preview.launchBrowser();
  const cadOpts = (extra) => ({ ...preview.parseArgs(['render', boxFile]).opts, ...extra, browser, skipLock: true });

  const dxfPng = path.join(tmp, 'plate-2d.png');
  const svgPng = path.join(tmp, 'badge.png');
  const tinyPng = path.join(tmp, 'tiny.png');
  const subNoExpPng = path.join(tmp, 'sub-noexp.png');
  const subExpPng = path.join(tmp, 'sub-exp.png');
  const lw1Png = path.join(tmp, 'lw1.png');
  const lw3Png = path.join(tmp, 'lw3.png');
  const lw3CropPng = path.join(tmp, 'lw3-crop.png');
  const secPng = path.join(tmp, 'sec-sliver.png');
  const planePng = path.join(tmp, 'plane-auto.png');
  const hairSubsetPng = path.join(tmp, 'hair-subset.png');
  const cartoonSubsetPng = path.join(tmp, 'cartoon-subset.png');

  const [dxfOut, svgOut, tinyOut, subNoExp, subExp, secOut] = await Promise.all([
    preview.runCadSession('validate', dxfFile, cadOpts({ screenshot: dxfPng, size: '560x400' })),
    preview.runSvgAction('render', svgFile, { out: svgPng, size: '400x200', browser, skipLock: true }),
    preview.runCadSession('render', asmFile, cadOpts({ mode: 'hairline', only: ['TinyScrew'], noOverlay: true, size: '560x420', out: tinyPng })),
    preview.runCadSession('render', asmFile, cadOpts({ only: ['BracketA', 'BracketB'], mode: 'hairline', noOverlay: true, size: '560x420', out: subNoExpPng })),
    preview.runCadSession('render', asmFile, cadOpts({ only: ['BracketA', 'BracketB'], explode: 0.5, mode: 'hairline', noOverlay: true, size: '560x420', out: subExpPng })),
    preview.runCadSession('render', boxFile, cadOpts({ section: preview.parseSection('x:0.8:flip'), mode: 'hairline', noOverlay: true, size: '560x420', out: secPng })),
  ]);

  const [, , lw3CropOut, planeOut] = await Promise.all([
    preview.runCadSession('render', boxFile, cadOpts({ mode: 'hairline', lineWidth: 1, noOverlay: true, size: '600x400', out: lw1Png })),
    preview.runCadSession('render', boxFile, cadOpts({ mode: 'hairline', lineWidth: 3, noOverlay: true, size: '600x400', out: lw3Png })),
    preview.runCadSession('render', boxFile, cadOpts({ mode: 'hairline', lineWidth: 3, noOverlay: true, cropToContent: true, size: '600x400', out: lw3CropPng })),
    preview.runCadSession('render', boxFile, cadOpts({ sectionPlane: preview.parseSectionPlane('1,1,0:25'), view: 'auto', mode: 'studio', noOverlay: true, size: '480x360', out: planePng })),
    preview.runCadSession('render', asmFile, cadOpts({ only: ['BracketA', 'BracketB'], explode: 0.5, mode: 'hairline', noOverlay: true, cropToContent: true, size: '560x420', out: hairSubsetPng })),
    preview.runCadSession('render', asmFile, cadOpts({ only: ['BracketA', 'BracketB'], explode: 0.5, mode: 'cartoon', noOverlay: true, cropToContent: true, size: '560x420', out: cartoonSubsetPng })),
  ]);

  assert.equal(preview.runValidation(dxfOut.report, { expectSize: [100, 60], tolerance: 0.1, minParts: 3 }).ok, true);
  assert.equal(dxfOut.report.mode, '2d');
  assert.equal(dxfOut.report.parts.length, 3);
  assert.ok(fs.existsSync(dxfPng) && fs.statSync(dxfPng).size > 1500);

  assert.equal(svgOut.report.mode, '2d');
  assert.ok(fs.existsSync(svgPng) && fs.statSync(svgPng).size > 1000);

  assert.ok(tinyOut.report.visibleBounds.size[0] <= 5.5);
  const tinyStats = analyzePng(tinyPng);
  assert.ok(Math.max(tinyStats.fillX, tinyStats.fillY) >= 0.60);

  assert.ok(subExp.report.visibleBounds.size[2] > subNoExp.report.visibleBounds.size[2] + 5);
  assert.ok(subExp.report.visibleBounds.size[0] < 50);

  const lw1Stats = analyzePng(lw1Png);
  const lw3Stats = analyzePng(lw3Png);
  assert.ok(lw3Stats.darkInk > lw1Stats.darkInk * 1.6);
  const cropDims = readPngDimensions(lw3CropPng);
  assert.equal(lw3CropOut.outputSize.cropped, true);
  assert.equal(lw3CropOut.outputSize.width, cropDims.width);
  assert.equal(lw3CropOut.outputSize.height, cropDims.height);
  assert.ok(cropDims.width < 600 || cropDims.height < 400);
  const cropStats = analyzePng(lw3CropPng);
  assert.ok(cropStats.fillX >= 0.90 && cropStats.fillY >= 0.90);

  assert.ok(secOut.report.visibleBounds.size[0] <= 8.5);
  const secStats = analyzePng(secPng);
  assert.ok(Math.max(secStats.fillX, secStats.fillY) >= 0.60);

  assert.ok(planeOut.resolvedAngle && Number.isFinite(planeOut.resolvedAngle.yawDeg));

  const hairStats = analyzePng(hairSubsetPng);
  const cartoonStats = analyzePng(cartoonSubsetPng);
  assert.ok(cartoonStats.darkInk > hairStats.darkInk * 1.45);

  // Two cubes that touch, one of them #E8632B: colours stay what the file says, touching is not a mesh fault, one load gives both views.
  const pair = path.join(import.meta.dirname, 'fixtures', 'touching-colours.step'), cli = path.join(import.meta.dirname, '..', 'lib', 'clanker-preview.ts');
  const batch = spawnSync(process.execPath, [cli, 'render', pair, '--views', 'front,iso', '--only', 'Orange', '--no-overlay', '--size', '300x300', '--out', path.join(tmp, 'pair.png'), '--json'], { encoding: 'utf8', timeout: 60000 });
  assert.equal(batch.status, 0, batch.stderr);
  for (const view of ['front', 'iso']) assert.ok(fs.existsSync(path.join(tmp, `pair-${view}.png`)), `${view} of the batch`);
  const [r, g, b] = analyzePng(path.join(tmp, 'pair-front.png')).centre;
  assert.ok(r > 170 && g / r > 0.3 && g / r < 0.6 && b / r < 0.35, `orange stays orange, got ${[r, g, b]}`);
  const health = spawnSync(process.execPath, [cli, 'validate', pair, '--require-watertight', '--json'], { encoding: 'utf8', timeout: 60000 });
  assert.equal(health.status, 0, `touching parts are watertight: ${health.stdout}${health.stderr}`);

  console.log(`clanker-preview E2E passed (13 renders + CLI sheet validate) in ${((performance.now() - t0) / 1000).toFixed(2)}s`);
} finally {
  if (browser) await browser.close().catch(() => {});
  if (prevHome === undefined) delete process.env.CLANKER_HOME;
  else process.env.CLANKER_HOME = prevHome;
  fs.rmSync(tmp, { recursive: true, force: true });
}
