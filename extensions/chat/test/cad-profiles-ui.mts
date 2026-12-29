#!/usr/bin/env node
// Drives the 3D viewer's domain profiles in Chromium: detection, the override pill, panels, checks,
// multi-plane cuts, version compare, point clouds, and the same options through `clanker-preview`.
// Screenshots go to out/ui-review/cad-profile-*.png.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { resolveMediaScriptPath } = require('../lib/webview-assets.ts');
const preview = require('../lib/clanker-preview.ts');
const media = path.resolve(import.meta.dirname, '../media');
const shots = path.resolve(import.meta.dirname, '../../../out/ui-review');
fs.mkdirSync(shots, { recursive: true });

type P3 = [number, number, number];
const box = ([x0, y0, z0]: P3, [x1, y1, z1]: P3): P3[][] => ([
  [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
  [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
  [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]], [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]],
] as P3[][]).flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]]);
function stl(tris: P3[][]): Buffer {
  const out = Buffer.alloc(84 + tris.length * 50);
  out.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => t.flat().forEach((v, k) => out.writeFloatLE(v, 84 + i * 50 + 12 + k * 4)));
  return out;
}
function sphereGlb(): Buffer {
  const pos: number[] = [], uv: number[] = [], index: number[] = [], U = 32, V = 16;
  for (let v = 0; v <= V; v++) for (let u = 0; u <= U; u++) {
    const a = u / U * 2 * Math.PI, b = v / V * Math.PI;
    pos.push(Math.sin(b) * Math.cos(a), Math.cos(b), -Math.sin(b) * Math.sin(a)); uv.push(u / U, v / V);
    if (u < U && v < V) { const i = v * (U + 1) + u; index.push(i, i + U + 1, i + 1, i + 1, i + U + 1, i + U + 2); }
  }
  const parts = [Buffer.from(Float32Array.from(pos).buffer), Buffer.from(Float32Array.from(uv).buffer), Buffer.from(Uint32Array.from(index).buffer)];
  let at = 0;
  const bufferViews = parts.map((p) => { const view = { buffer: 0, byteOffset: at, byteLength: p.length }; at += p.length; return view; });
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'Ball' }], buffers: [{ byteLength: at }], bufferViews,
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ name: 'Gold', pbrMetallicRoughness: { baseColorFactor: [0.95, 0.7, 0.25, 1], metallicFactor: 1, roughnessFactor: 0.25 } }],
    accessors: [{ bufferView: 0, componentType: 5126, count: pos.length / 3, type: 'VEC3', min: [-1, -1, -1], max: [1, 1, 1] }, { bufferView: 1, componentType: 5126, count: uv.length / 2, type: 'VEC2' }, { bufferView: 2, componentType: 5125, count: index.length, type: 'SCALAR' }],
  };
  const text = JSON.stringify(json), head = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4)), bin = Buffer.concat(parts);
  const u32 = (...n: number[]) => { const b = Buffer.alloc(n.length * 4); n.forEach((v, i) => b.writeUInt32LE(v, i * 4)); return b; };
  return Buffer.concat([u32(0x46546c67, 2, 28 + head.length + bin.length), u32(head.length, 0x4e4f534a), head, u32(bin.length, 0x004e4942), bin]);
}
function plyCloud(): Buffer {
  const rows: string[] = [];
  for (let i = 0; i < 60; i++) for (let j = 0; j < 60; j++) rows.push(`${i / 20} ${j / 20} ${(Math.sin(i / 8) * Math.cos(j / 8) * 0.4).toFixed(4)} ${i * 4} ${j * 4} 160`);
  return Buffer.from(`ply\nformat ascii 1.0\nelement vertex ${rows.length}\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n${rows.join('\n')}\n`);
}

const base = [...box([0, 0, 0], [60, 40, 4]), ...box([5, 5, 4], [15, 35, 20])];
const table = [...box([0, 0, 0], [6, 40, 20]), ...box([0, 0, 20], [60, 40, 24])];
const files: Record<string, Buffer> = {
  'print.stl': stl(table), 'v1.stl': stl(base), 'v2.stl': stl([...base, ...box([40, 10, 4], [52, 30, 14])]), 'ball.glb': sphereGlb(), 'scan.ply': plyCloud(),
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-profiles-'));
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: 760, height: 480 } });
  const errors: string[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.stack || e.message));
  await page.route('https://cad.test/**', (route: any) => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/media/style.css"><link rel="stylesheet" href="/media/attachment-docs.css"><style>body{margin:0;background:#15171d}.cad-viewport,.cad-stage{width:760px;height:480px!important;max-height:none!important}.cad-canvas{height:100%!important}</style><body class="vscode-dark"><div id="host"></div><script>window.OBJ_PREVIEW_LIMIT=window.ATTACHMENT_UPLOAD_LIMIT=2e8;window.CAD_UP_AXIS='z';window.CAD_AUTO_ORIENT=false</script><script src="/media/cad-parsers.js"></script><script src="/media/cad-viewer.js"></script>` });
    if (p.startsWith('/f/')) return route.fulfill({ contentType: 'application/octet-stream', body: files[path.basename(p)] });
    const rel = p.replace('/media/', ''), file = path.join(media, rel);
    const hit = fs.existsSync(file) && fs.statSync(file).isFile() ? file : rel.endsWith('.js') ? resolveMediaScriptPath(path.basename(rel))?.file : null;
    return hit ? route.fulfill({ path: hit }) : route.fulfill({ status: 404 });
  });
  await page.goto('https://cad.test/');

  const open = (file: string, filePath = `/work/${file}`) => page.evaluate(async ({ file, filePath }: any) => {
    const w = window as any;
    w.vp?.dispose();
    w.vp = w.cadViewer.createViewport({ uri: `https://cad.test/f/${file}`, name: file, filePath, onMarkup() {}, onAttachView() {}, onOpenSlicer: async () => ({ message: '' }) });
    document.getElementById('host')!.replaceChildren(w.vp.element);
    const scene = await w.vp.ready;
    if (!scene) throw new Error(w.vp.element.textContent);
    const s = w.vp.state;
    return { profile: s.profile, auto: s.profileAuto, mode: s.renderMode, projection: s.projection, bed: Boolean(s.bedLines), previous: Boolean(s.previous) };
  }, { file, filePath });
  const tools = () => page.$$eval('.cad-hud [data-panel], .cad-hud [data-action], .cad-hud [data-tool]', (all: any[]) => all.filter((b) => b.offsetParent).map((b) => b.dataset.panel || b.dataset.action || b.dataset.tool));
  const shot = async (name: string) => { await page.waitForTimeout(250); await page.locator('.cad-viewport').screenshot({ path: path.join(shots, `cad-profile-${name}.png`) }); };
  const call = (code: string) => page.evaluate(`(async()=>{const vp=window.vp;${code}})()`) as Promise<any>;

  // Print: detected from .stl, shows the bed, hides sculpt looks, finds the ceiling.
  assert.deepEqual(await open('print.stl'), { profile: 'print', auto: true, mode: 'studio', projection: 'perspective', bed: true, previous: false });
  const printTools = await tools();
  const overhang = await call("return (await vp.runCheck('overhang')).stats");
  assert.ok(overhang.severe > 2000 && overhang.bedContact > 200, JSON.stringify(overhang));
  await shot('print');

  await open('v1.stl');
  await page.click('[data-action="design"]');
  const move = async (label: string, value: string) => {
    const input = page.getByRole('slider', { name: label, exact: true });
    await input.fill(value);
    await input.dispatchEvent('change');
  };
  await move('X', '75');
  assert.equal(await call('return vp.getScene().bounds.size[0]'), 75);
  assert.equal(await call('return vp.state.analysis'), null);
  await page.getByText('Reset', { exact: true }).click();
  assert.equal(await call('return vp.getScene().bounds.size[0]'), 60);
  await page.click('[data-choice="Design:joint"]');
  await move('Angle', '30');
  assert.ok(await call('return vp.getScene().bounds.size[2] > 20'));
  await page.getByText('Check clearance', { exact: true }).click();
  assert.equal(await call('return vp.state.analysis.kind'), 'clearance');
  await shot('joint');
  await page.addStyleTag({ content: '.cad-viewport.narrow,.cad-viewport.narrow .cad-stage{width:340px!important}' });
  await call('vp.element.classList.add("narrow"); vp.setCompact(true)');
  await shot('joint-compact');
  assert.ok(await call('return Math.abs(vp.element.querySelector(".cad-overlay").clientHeight - vp.element.querySelector(".cad-canvas").clientHeight) < 2'));
  assert.ok(await call('return vp.element.querySelector(".cad-tool-drawer").clientWidth > 295'));
  await call('vp.element.classList.remove("narrow"); vp.setCompact(false)');
  await page.click('[data-choice="Design:steps"]');
  await move('Step', '1');
  assert.ok(await call('return vp.state.hiddenParts.size > 0 && vp.state.selectedParts.size > 0'));
  await move('Step', '0');
  assert.equal(await call('return vp.state.hiddenParts.size'), 0);
  await page.locator('.cad-tool-drawer input[type=file]').setInputFiles({
    name: 'study.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ controls: [
      { type: 'slide', axis: 'z', bodies: [1], name: 'Lift', min: 0, max: 30, value: 0, step: 1 },
    ], order: [1, 0] })),
  });
  await move('Lift', '12');
  assert.equal(await call('return vp.getScene().bounds.size[2]'), 32);
  await page.getByText('Reset', { exact: true }).click();
  await page.click('[data-action="design"]');

  await open('print.stl');
  // The pill overrides the detected profile, remembers it for this file, and Auto undoes it.
  await page.click('.cad-profile-pill');
  await page.click('.cad-profile-item[data-profile="engineering"]');
  assert.deepEqual(await call('return [vp.state.profile, vp.state.profileAuto, Boolean(vp.state.bedLines)]'), ['engineering', false, false]);
  assert.notDeepEqual(await tools(), printTools, 'each profile has its own tool set');
  const reopened = await open('print.stl');
  assert.deepEqual([reopened.profile, reopened.auto, reopened.projection], ['engineering', false, 'isometric']);
  await call("vp.setSection(true, { cuts: 2 })");
  assert.equal(await call('return vp.state.section.also.length'), 1);
  await shot('engineering');
  await page.click('.cad-profile-pill');
  await page.click('.cad-profile-item[data-profile="auto"]');
  assert.equal((await open('print.stl')).profile, 'print');

  // A changed file at the same path offers the version before it.
  assert.equal((await open('v1.stl', '/work/part.stl')).previous, false);
  assert.equal((await open('v2.stl', '/work/part.stl')).previous, true);
  const diff = await call("return (await vp.setCompare('diff')).stats");
  assert.ok(Math.abs(diff.addedArea - 880) < 1 && diff.removedArea < 1 && Math.abs(diff.volumeDelta - 2400) < 1, JSON.stringify(diff));
  await shot('compare');
  await call("await vp.setCompare('split')");
  await page.locator('.cad-compare-divider').waitFor({ state: 'visible' });
  await shot('split');

  const look = await open('ball.glb');
  assert.deepEqual([look.profile, look.mode, look.projection], ['lookdev', 'pbr', 'perspective']);
  await call("vp.setLook({ wire: true })");
  await shot('lookdev');
  // 3D Brush stamps surface decal geometry on triangle meshes (not just point clouds).
  await page.click('[data-tool="brush"]');
  await page.click('.cad-swatch[title="red"]');
  await page.mouse.move(320, 240);
  await page.mouse.down();
  await page.mouse.move(440, 240, { steps: 6 });
  await page.mouse.up();
  assert.ok(await call('return (vp.state.brushStrokes[0]?.pos?.length || 0) > 0'), 'expected 3D brush decal vertices on mesh');

  if (process.env.CLANKER_FEA_GLB) {
    files['result.glb'] = fs.readFileSync(process.env.CLANKER_FEA_GLB);
    assert.equal((await open('result.glb')).profile, 'engineering');
    await page.click('[data-action="inspect"]');
    await call('vp.state.panX = -85; vp.setRenderMode("hairline")');
    await page.mouse.move(280, 223);
    await shot('stress');
    if (await page.locator('.cad-findings').count()) {
      await page.click('.cad-findings summary');
      assert.ok(await page.locator('.cad-findings p').count());
      await page.click('.cad-findings summary');
    }
    await page.click('[data-choice="Field:displacement"]');
    assert.equal(await call('return vp.report().fea.unit'), 'mm');
    await shot('deflection');
  }
  const cloud = await open('scan.ply');
  assert.equal(cloud.profile, 'spatial');
  assert.equal((await call('return vp.report()')).points, 3600);
  const cloudTools = await tools();
  assert.ok(!cloudTools.includes('section') && !cloudTools.includes('explode'), cloudTools.join());
  await shot('spatial');
  await page.click('[data-tool="brush"]');
  await page.mouse.move(320, 240);
  await page.mouse.down();
  await page.mouse.move(420, 240, { steps: 4 });
  await page.mouse.up();
  assert.ok(await call('return Boolean(vp.state.cloudColors)'), 'expected 3D brush to tint point cloud');
  assert.deepEqual(errors, []);
  await page.close();

  // The command line shows the same thing.
  const at = (name: string) => { const file = path.join(tmp, name); fs.writeFileSync(file, files[name]); return file; };
  const cli = (args: string[]) => { const { cmd, file, opts } = preview.parseArgs(args); return preview.runCadSession(cmd, file, { ...opts, browser, skipLock: true }); };
  const [v1, v2, ball, scan] = ['v1.stl', 'v2.stl', 'ball.glb', 'scan.ply'].map(at);
  const controls = path.join(tmp, 'controls.json');
  fs.writeFileSync(controls, JSON.stringify({ controls: [{ name: 'Lift', axis: 'z', type: 'slide', bodies: [1], min: 0, max: 30, value: 0, at: 15, step: 1 }] }));
  const shifted = await cli(['inspect', v1, '--controls', controls, '--check', 'clearance']);
  assert.equal(shifted.report.bounds.size[2], 35);
  assert.match(shifted.report.summary.design, /Lift.*15 mm/);
  const pdf = await cli(['sheet', v1, '--out', path.join(tmp, 'sheet.pdf'), '--size', '800x600']);
  assert.equal(pdf.report.renderMode, 'technical');
  assert.equal(fs.readFileSync(pdf.outPath).subarray(0, 5).toString(), '%PDF-');
  await assert.rejects(cli(['inspect', ball, '--check', 'stress']), /result.glb/);
  const compared = await cli(['render', v2, '--compare', v1, '--size', '480x320', '--out', path.join(tmp, 'diff.png')]);
  assert.equal(Math.round(compared.report.compare.volumeDelta), 2400);
  assert.ok(fs.statSync(compared.outPath).size > 1500);
  const checked = await cli(['inspect', v2, '--profile', 'engineering', '--check', 'thickness', '--limit', '5']);
  assert.equal(checked.report.profile, 'engineering');
  assert.ok(Math.abs(checked.report.check.thinnest - 4) < 0.01, `plate is 4 mm, got ${checked.report.check.thinnest}`);
  assert.equal((await cli(['inspect', ball])).report.renderMode, 'pbr');
  assert.equal((await cli(['inspect', ball, '--mode', 'clay'])).report.renderMode, 'clay');
  await assert.rejects(cli(['inspect', scan, '--check', 'thickness']), /needs a 3D model with surfaces/);
  console.log('cad-profiles UI: ok');
} finally {
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
