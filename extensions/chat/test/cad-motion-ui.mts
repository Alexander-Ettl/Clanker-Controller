#!/usr/bin/env node
// Drives the 3D viewer's timeline in Chromium with the real export host behind it: playback, scrubbing, keys, joints,
// loads, camera paths, recording, fly and walk, the exact view for the AI, MP4 and GLB export, and the compact layout.
// Screenshots go to out/ui-review/cad-motion-*.png.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { resolveMediaScriptPath } = require('../lib/webview-assets.ts');
const { createMotionExporter } = require('../lib/motion-export.ts');
const media = path.resolve(import.meta.dirname, '../media');
const shots = path.resolve(import.meta.dirname, '../../../out/ui-review');
fs.mkdirSync(shots, { recursive: true });

type P3 = number[];
const box = ([x0, y0, z0]: P3, [x1, y1, z1]: P3): P3[][] => ([
  [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
  [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]], [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]],
]).flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]]);
const solid = (name: string, tris: P3[][]) => `solid ${name}\n${tris.map((t) => `facet normal 0 0 0\nouter loop\n${t.map((v) => `vertex ${v.join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n')}\nendsolid ${name}\n`;
const caseStl = Buffer.from(solid('Base', box([0, 0, 0], [80, 50, 20])) + solid('Board', box([6, 6, 21], [74, 44, 24])) + solid('Chip', box([25, 15, 24.5], [45, 35, 28])) + solid('Lid', box([0, 0, 30], [80, 50, 36])));

/** A cantilever as `cad solve` writes it: bent shape, stress and displacement vectors, Y up, metres. */
function beamGlb(soft = 1): Buffer {
  const N = 30, L = 0.1, H = 0.01, scale = 8, pos: number[] = [], stress: number[] = [], bend: number[] = [], face: number[] = [], index: number[] = [];
  const quad = (corners: P3[], id: number) => {
    const at = pos.length / 3;
    for (const [x, y, z] of corners) {
      const w = -0.0012 * soft * x * x * (3 * L - x) / (2 * L ** 3);
      pos.push(x, y + w * scale, z); bend.push(0, w, 0); stress.push(24 * soft * (1 - x / L) * Math.abs(y - H / 2) / (H / 2)); face.push(id);
    }
    index.push(at, at + 1, at + 2, at, at + 2, at + 3);
  };
  for (let i = 0; i < N; i++) {
    const a = L * i / N, b = L * (i + 1) / N;
    quad([[a, 0, 0], [a, 0, H], [b, 0, H], [b, 0, 0]].reverse(), 2); quad([[a, H, 0], [a, H, H], [b, H, H], [b, H, 0]], 2);
    for (const [y0, y1] of [[0, H / 2], [H / 2, H]]) { quad([[a, y0, H], [b, y0, H], [b, y1, H], [a, y1, H]], 2); quad([[b, y0, 0], [a, y0, 0], [a, y1, 0], [b, y1, 0]], 2); }
  }
  quad([[0, 0, 0], [0, 0, H], [0, H, H], [0, H, 0]], 0); quad([[L, 0, H], [L, 0, 0], [L, H, 0], [L, H, H]], 1);
  const arrays: [number[], string, number][] = [[pos, 'VEC3', 3], [stress, 'SCALAR', 1], [bend, 'VEC3', 3], [face, 'SCALAR', 1]];
  const parts = [...arrays.map(([a]) => Buffer.from(Float32Array.from(a).buffer)), Buffer.from(Uint32Array.from(index).buffer)];
  let at = 0;
  const bufferViews = parts.map((p) => { const v = { buffer: 0, byteOffset: at, byteLength: p.length }; at += p.length; return v; });
  const json = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'Beam' }], buffers: [{ byteLength: at }], bufferViews,
    accessors: [...arrays.map(([a, type, n], i) => ({ bufferView: i, componentType: 5126, count: a.length / n, type })), { bufferView: 4, componentType: 5125, count: index.length, type: 'SCALAR' }],
    meshes: [{ extras: { generator: 'cad solve', deformation_scale: scale, safety_factor: 2.1, faces: ['BEAM/face 1', 'BEAM/face 2', 'BEAM/face 3'], fields: [{ attribute: '_VON_MISES', max: 24 * soft }, { attribute: '_DISPLACEMENT', max: 1.2 }],
      study: { loads: [{ type: 'force', vector_N: [0, 0, -5], faces: ['BEAM/face 2'] }], fixtures: [{ type: 'fixed', faces: ['BEAM/face 1'] }] } }, primitives: [{ attributes: { POSITION: 0, _VON_MISES: 1, _DISPLACEMENT: 2, _FACE: 3 }, indices: 4 }] }] };
  const text = JSON.stringify(json), head = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4)), bin = Buffer.concat(parts);
  const u32 = (...n: number[]) => { const b = Buffer.alloc(n.length * 4); n.forEach((v, i) => b.writeUInt32LE(v, i * 4)); return b; };
  return Buffer.concat([u32(0x46546c67, 2, 28 + head.length + bin.length), u32(head.length, 0x4e4f534a), head, u32(bin.length, 0x004e4942), bin]);
}

const files: Record<string, Buffer> = { 'case.stl': caseStl, 'beam.glb': beamGlb(), 'beam-old.glb': beamGlb(2) };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-motion-'));
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const errors: string[] = [];
const near = (a: number[], b: number[], tol: number, note: string) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= tol, `${note}: ${a} vs ${b}`));

async function open(width: number, height: number, theme = 'dark') {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('pageerror', (e: Error) => errors.push(e.stack || e.message));
  let target = '';
  const exporter = createMotionExporter({
    vscode: { Uri: { file: (fsPath: string) => ({ fsPath }) }, window: { showSaveDialog: async () => (target ? { fsPath: target } : undefined) }, commands: { executeCommand: async () => {} } },
    post: (m: unknown) => page.evaluate((data: unknown) => window.postMessage(data, '*'), m).catch(() => {}),
  });
  await page.exposeFunction('hostMessage', (m: any) => { exporter.handleWebviewMessage(m.data ? { ...m, data: new Uint8Array(Buffer.from(m.data, 'base64')) } : m); });
  await page.route('https://cad.test/**', (route: any) => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/media/style.css"><link rel="stylesheet" href="/media/attachment-docs.css"><style>body{margin:0!important;padding:0!important;background:#15171d}.cad-viewport,.cad-stage{width:${width}px;height:${height}px!important;max-height:none!important;margin:0!important}.cad-canvas{height:100%!important}</style><body class="vscode-${theme}"><div id="host"></div><script>window.OBJ_PREVIEW_LIMIT=window.ATTACHMENT_UPLOAD_LIMIT=2e8;window.CAD_UP_AXIS='z';window.CAD_AUTO_ORIENT=false;window.acquireVsCodeApi=()=>({postMessage(m){if(m.type!=='motionExport')return;let data;if(m.data){const b=new Uint8Array(m.data);let s='';for(let i=0;i<b.length;i+=32768)s+=String.fromCharCode(...b.subarray(i,i+32768));data=btoa(s)}hostMessage({...m,data})}})</script><script src="/media/cad-parsers.js"></script><script src="/media/cad-viewer.js"></script>` });
    if (p.startsWith('/f/')) return route.fulfill({ contentType: 'application/octet-stream', body: files[path.basename(p)] });
    const rel = p.replace('/media/', ''), file = path.join(media, rel);
    const hit = fs.existsSync(file) && fs.statSync(file).isFile() ? file : rel.endsWith('.js') ? resolveMediaScriptPath(path.basename(rel))?.file : null;
    return hit ? route.fulfill({ path: hit }) : route.fulfill({ status: 404 });
  });
  await page.goto('https://cad.test/');
  const load = async (name: string, camera: Record<string, unknown> | null = null, compact = false, as = name) => {
    await page.evaluate(async ({ name, camera, compact, as }: any) => {
      const w = window as any;
      w.vp?.dispose(); w.sent = null;
      w.vp = w.cadViewer.createViewport({ uri: `/f/${name}`, name, filePath: `/work/${as}`, size: 1000, compact, initialCamera: camera, onAttachView: (snap: any) => { w.sent = snap; } });
      document.getElementById('host')!.replaceChildren(w.vp.element);
      if (!await w.vp.ready) throw new Error(`${name} did not load`);
    }, { name, camera, compact, as });
    await page.waitForTimeout(150);
  };
  const motion = (id: string) => page.locator(`.cad-timeline [data-motion="${id}"]`);
  const pill = (label: string) => page.locator('.cad-tool-drawer .cad-drawer-pill', { hasText: new RegExp(`^${label}$`) }).first();
  const state = <T,>(run: (s: any) => T): Promise<T> => page.evaluate(`(${run})(window.vp.state)`);
  return { page, load, motion, pill, state, exporter, saveTo: (file: string) => { target = file; } };
}

const suites: Record<string, () => Promise<void>> = {
  async timeline() {
    const { page, load, motion, pill, state } = await open(860, 560);
    await load('case.stl', { yaw: 0.6, pitch: 0.4, projection: 'perspective' });
    assert.equal(await page.locator('.cad-timeline').isVisible(), false, 'no permanent controls');
    await page.locator('[data-action="motion"]').click();
    assert.equal(await page.locator('.cad-timeline').isVisible(), true);
    assert.deepEqual(await page.evaluate(() => (window as any).vp.motionDoc().tracks.map((t: any) => t.type)), ['explode']);
    await motion('play').click();
    await page.waitForFunction(() => (window as any).vp.state.motion.time > 0.15, null, { timeout: 20000 });
    await motion('play').click();
    const t2 = await state((s) => s.motion.time);
    await page.waitForTimeout(150);
    assert.equal(await state((s) => s.motion.time), t2, 'paused');
    const ruler = (await page.locator('.cad-tl-line').boundingBox())!;
    await page.mouse.click(ruler.x + ruler.width * 0.5, ruler.y + 2);
    assert.ok(Math.abs(await state((s) => s.motion.time) - 3) < 0.05);
    assert.ok(await state((s) => s.explodeOffsets?.some((v: number) => v !== 0)), 'the middle of the clip is exploded');
    const key = (await page.locator('.cad-tl-key').nth(1).boundingBox())!;
    await page.mouse.move(key.x + 4, key.y + 4); await page.mouse.down(); await page.mouse.move(key.x - ruler.width * 0.15, key.y + 4, { steps: 4 }); await page.mouse.up();
    const moved = await page.evaluate(() => (window as any).vp.motionDoc().tracks[0].keys.map((k: any) => k.t));
    assert.ok(moved[1] < 1.8 && moved[1] > 1.1, `key moved to ${moved[1]}`);
    await motion('next').click();
    // Joints, with a collision the check has to find.
    await pill('Explode').click(); await pill('Joints').click();
    await page.evaluate(() => (window as any).vp.loadMotion({ name: 'Press', duration: 2, tracks: [{ type: 'joint', joint: 'slide', name: 'Lid', axis: 'z', bodies: [3], min: -12, max: 40, keys: [{ t: 0, v: 0 }, { t: 1, v: 30 }, { t: 2, v: -9 }] }] }));
    await pill('Animate').click();
    await pill('Check for collisions').click();
    await page.waitForSelector('.cad-tool-drawer .cad-bom-row', { timeout: 20000 });
    assert.ok(await page.locator('.cad-tl-mark.is-bad').count() >= 1, 'red marks on the timeline');
    await page.locator('.cad-tool-drawer .cad-bom-row').first().click();
    assert.ok(await state((s) => s.motion.time) > 1.3);
    await page.screenshot({ path: path.join(shots, 'cad-motion-joints.png') });
    // Closing gives everything back.
    await motion('close').click();
    assert.deepEqual(await state((s) => [s.motion, s.pose, s.frame, s.explode.on, s.explodeOffsets, s.hiddenParts.size, s.selectedParts.size]), [null, null, null, false, null, 0, 0]);
    await page.locator('[data-action="motion"]').click();
    assert.equal(await page.evaluate(() => (window as any).vp.motionDoc().name), 'Press', 'the motion is still there after reopening');
    await page.evaluate(() => { const vp = (window as any).vp; vp.presetMotion('assemble'); vp.seekMotion(2); });
    assert.ok(await state((s) => s.hiddenParts.size > 0 && s.selectedParts.size === 1), 'one part arrives while later ones are hidden');
    await page.locator('[data-tool="measure"]').click();
    assert.equal(await state((s) => s.motion), null, 'measuring uses the resting model');
    assert.equal(await state((s) => s.hiddenParts.size), 0);
    await page.close();
  },

  async camera() {
    const { page, load, motion, pill, state } = await open(860, 560);
    await load('case.stl', { yaw: 0.6, pitch: 0.4, projection: 'perspective' });
    const camera = () => page.evaluate(() => (window as any).vp.metadata().camera);
    const drag = async (dx: number, dy: number, steps = 6) => { await page.mouse.move(300, 300); await page.mouse.down(); await page.mouse.move(300 + dx, 300 + dy, { steps }); await page.mouse.up(); };
    await page.evaluate(() => (window as any).vp.presetMotion('turntable'));
    const first = await camera();
    await motion('key').click();
    await drag(160, -40);
    const second = await camera();
    await motion('key').click();
    assert.deepEqual(await page.evaluate(() => (window as any).vp.motionDoc().tracks.map((t: any) => [t.type, t.keys.length])), [['camera', 2]]);
    await page.evaluate(() => (window as any).vp.seekMotion(0));
    near((await camera()).position, first.position, 0.01, 'first key');
    await motion('play').click(); await page.waitForTimeout(250); await motion('play').click();
    const mid = await camera();
    // Grabbing the picture must not make it jump.
    await page.mouse.move(300, 300); await page.mouse.down(); await page.mouse.move(306, 300, { steps: 2 });
    const grabbed = await camera(), size = Math.hypot(...mid.position);
    near(grabbed.position, mid.position, size * 0.12, 'no jump'); await page.mouse.up();
    assert.equal(await state((s) => s.motion.follow), false);
    await page.locator('[data-action="motion"]').click(); await pill('Camera').click();
    await page.screenshot({ path: path.join(shots, 'cad-motion-path.png') });
    await page.locator('.cad-tool-drawer .cad-bom-row').nth(1).click();
    near((await camera()).position, second.position, 0.01, 'second key from the list');
    // Record a hand-made orbit.
    await page.evaluate(() => (window as any).vp.presetMotion('turntable'));
    await motion('record').click();
    assert.equal(await state((s) => s.motion.recording), true);
    await drag(200, 30, 25); await page.waitForTimeout(150);
    await motion('record').click();
    const recorded = await page.evaluate(() => (window as any).vp.motionDoc());
    assert.equal(recorded.tracks[0].recorded, true); assert.ok(recorded.duration > 0.1 && recorded.duration < 20, `duration ${recorded.duration}`); assert.ok(recorded.tracks[0].keys.length >= 2);
    // Fly forward, look around, and walk on the ground.
    await pill('Fly').click();
    const before = await camera();
    await page.keyboard.down('w'); await page.waitForFunction((p: number[]) => Math.hypot(...(window as any).vp.metadata().camera.position.map((v: number, i: number) => v - p[i])) > 2, before.position, { timeout: 20000 }); await page.keyboard.up('w');
    const after = await camera(), step = after.position.map((v: number, i: number) => v - before.position[i]), along = step.reduce((n: number, v: number, i: number) => n + v * before.forward[i], 0);
    assert.ok(along > 1 && Math.abs(along - Math.hypot(...step)) < 0.05 * along, `flew ${step} along ${before.forward}`);
    await drag(80, 0);
    const looked = await camera();
    near(looked.position, after.position, 0.01, 'looking does not move'); assert.ok(Math.hypot(...looked.forward.map((v: number, i: number) => v - after.forward[i])) > 0.1);
    await pill('Walk').click(); await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    assert.equal(await state((s) => s.motion.nav), 'orbit');
    // The view for the AI.
    await page.evaluate(() => { const vp = (window as any).vp; vp.presetMotion('explode'); vp.seekMotion(2); });
    await motion('send').click();
    await page.waitForFunction(() => (window as any).sent);
    const sent = await page.evaluate(() => { const { sent, vp } = window as any; return { size: [sent.width, sent.height], cad: sent.cad, live: vp.metadata().camera }; });
    assert.equal(sent.cad.motion.time, 2); near(sent.cad.camera.position, sent.live.position, 1e-6, 'sent camera'); assert.equal(sent.cad.camera.unit, 'mm');
    assert.ok(Math.abs(sent.size[0] / sent.size[1] - sent.cad.camera.aspect) < 0.01, 'the picture has the shape the camera describes');
    await page.close();
  },

  async load() {
    const { page, load, pill, state } = await open(860, 560);
    await load('beam.glb', { yaw: 0.5, pitch: 0.3 });
    await page.locator('[data-action="motion"]').click();
    assert.deepEqual(await page.evaluate(() => (window as any).vp.motionDoc().tracks.map((t: any) => t.type)), ['load']);
    const lowest = () => state((s) => { const p = s.pose.positions; let z = Infinity; for (let i = 2; i < p.length; i += 3) z = Math.min(z, p[i]); return z; });
    const sag: number[] = [];
    for (const t of [0, 1, 2]) { await page.evaluate((at: number) => (window as any).vp.seekMotion(at), t); sag.push(await lowest()); }
    assert.ok(Math.abs(sag[0]) < 1e-6 && sag[1] < -1e-4 && sag[2] < sag[1], `sag ${sag}`);
    assert.ok(await state((s) => s.ghost?.length > 0));
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(shots, 'cad-motion-load.png') });
    await page.locator('.cad-tool-drawer .cad-drawer-mini').first().click(); await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(shots, 'cad-motion-load-clear.png') });
    await page.locator('.cad-timeline [data-motion="export"]').click(); await pill('Animate').click();
    await pill('Ghost').click(); assert.equal(await state((s) => s.ghost), null);
    await pill('Deflection').click(); assert.equal(await state((s) => s.analysis.kind), 'displacement');
    await page.locator('.cad-timeline [data-motion="close"]').click();
    assert.equal(await state((s) => s.analysis.kind), 'stress', 'the solver view comes back');
    // Two revisions under the same load share one colour scale and one exaggeration.
    await load('beam-old.glb', null, false, 'part.glb'); await load('beam.glb', { yaw: 0.5, pitch: 0.3 }, false, 'part.glb');
    await page.evaluate(async () => { const vp = (window as any).vp; await vp.setCompare('split'); vp.presetMotion('load'); vp.seekMotion(2); });
    await page.locator('.cad-compare-divider').waitFor({ state: 'visible' }); await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, 'cad-motion-revisions.png') });
    await page.close();
  },

  async export() {
    const { page, load, motion, pill, state, saveTo, exporter } = await open(860, 560, 'light');
    await load('case.stl', { yaw: 0.6, pitch: 0.4, projection: 'perspective' });
    await page.evaluate(() => (window as any).vp.presetMotion('explode', { duration: 1 }));
    await motion('export').click();
    await pill('720').click(); await pill('16:9').click(); await pill('24 fps').click();
    await page.screenshot({ path: path.join(shots, 'cad-motion-export.png') });
    const mp4 = path.join(tmp, 'case.mp4'); saveTo(mp4);
    await page.locator('[data-action="motion-export"]').click();
    await page.waitForSelector('text=Saved case.mp4', { timeout: 60000 });
    const probe = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,width,height,nb_read_frames,r_frame_rate', '-of', 'csv=p=0', mp4], { encoding: 'utf8' });
    assert.equal(probe.stdout.trim().replace(/,$/, ''), 'h264,1280,720,24/1,24');
    const gray = (t: number) => spawnSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', mp4, '-frames:v', '1', '-vf', 'scale=64:36,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1e7 }).stdout as Buffer;
    const a = gray(0), b = gray(0.5); let changed = 0; a.forEach((v, i) => { if (Math.abs(v - b[i]) > 12) changed++; });
    assert.ok(changed > 40, `the film moves (${changed} of ${a.length} samples)`);
    // Stopping leaves nothing behind, and the live view goes on.
    saveTo(path.join(tmp, 'stopped.mp4'));
    await page.locator('[data-action="motion-export"]').click();
    await page.waitForFunction(() => /Frame [2-9]/.test(document.querySelector('.cad-film-count')?.textContent || ''), null, { timeout: 30000 });
    await pill('Stop').click();
    await page.waitForSelector('text=Export stopped', { timeout: 20000 });
    for (let i = 0; i < 100 && fs.readdirSync(tmp).length > 1; i++) await page.waitForTimeout(100); // the file goes once ffmpeg has ended
    assert.deepEqual(fs.readdirSync(tmp).sort(), ['case.mp4']);
    await motion('play').click(); const t = await state((s) => s.motion.time); await page.waitForFunction((was: number) => (window as any).vp.state.motion.time !== was, t, { timeout: 20000 });
    // The GLB opens in the same viewer and has its own clip.
    const glb = path.join(tmp, 'case.glb'); saveTo(glb);
    await motion('export').click(); await pill('GLB').click(); await page.locator('[data-action="motion-export"]').click();
    await page.waitForSelector('text=Saved case.glb', { timeout: 20000 });
    files['again.glb'] = fs.readFileSync(glb);
    await load('again.glb');
    await page.locator('[data-action="motion"]').click();
    assert.deepEqual(await page.evaluate(() => (window as any).vp.motionDoc().tracks.map((x: any) => x.type)), ['clip']);
    exporter.dispose(); await page.close();

    // A print already has a timeline. Export directly from the card without opening the Motion tools first.
    const card = await open(435, 268);
    files['tower.gcode'] = Buffer.from(require('./cad-gcode-samples.ts').tower({ layers: 30 }));
    await card.load('tower.gcode', null, true);
    await card.motion('export').click();
    const drawer = card.page.locator('.cad-tool-drawer');
    assert.ok(await drawer.evaluate((el: HTMLElement) => el.scrollHeight <= el.clientHeight + 1), 'the compact print export options fit without scrolling');
    await card.page.screenshot({ path: path.join(shots, 'cad-motion-compact-export.png') });
    await card.page.evaluate(() => (window as any).vp.presetMotion('program', { duration: 0.1 }));
    await card.pill('720').click();
    const go = drawer.locator('[data-action="motion-export"]');
    const video = path.join(tmp, 'print.mp4');
    card.saveTo(video);
    await go.click();
    await drawer.getByText('Saved print.mp4').waitFor();
    assert.equal(fs.readFileSync(video).toString('ascii', 4, 8), 'ftyp');
    await card.pill('PNGs').click();
    const frames = path.join(tmp, 'print-frames');
    card.saveTo(frames);
    await go.click();
    await drawer.getByText('Saved print-frames').waitFor();
    assert.deepEqual(fs.readdirSync(frames).sort(), ['frame-00001.png', 'frame-00002.png', 'frame-00003.png', 'frame-00004.png']);
    card.exporter.dispose(); await card.page.close();
  },

  // A card two abreast in the chat (366 px): the profile button once hung below the picture's edge.
  async narrowCard() {
    const { page, load } = await open(366, 268);
    await load('case.stl', null, true);
    const [stage, profile, tools] = await Promise.all(['.cad-stage', '.cad-profile', '.cad-hud > .cad-hud-group:last-child'].map((s) => page.locator(s).boundingBox()));
    assert.ok(profile!.y + profile!.height <= tools!.y + 1 || profile!.x >= tools!.x + tools!.width, 'the profile button is clear of the toolbar');
    assert.ok(profile!.y + profile!.height <= stage!.y + stage!.height, `the profile button stays in the picture: ${JSON.stringify({ stage, profile })}`);
    await page.close();
  },

  async compact() {
    for (const [width, height, compact] of [[420, 268, true], [360, 380, false], [560, 360, false]] as [number, number, boolean][]) {
      const { page, load, motion } = await open(width, height);
      await load(compact ? 'beam.glb' : 'case.stl', null, compact);
      await page.locator('[data-action="motion"]').click();
      if (compact) {
        await page.locator('.cad-tool-drawer .cad-drawer-mini').first().click();
        await motion('export').click();
        const exp = await page.evaluate(() => {
          const box = (q: string) => { const r = document.querySelector(q)!.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
          return { stage: box('.cad-stage'), drawer: box('.cad-tool-drawer'), bar: box('.cad-timeline'), go: box('[data-action="motion-export"]') };
        });
        assert.ok(exp.drawer.t >= exp.stage.t && exp.drawer.b <= exp.bar.t + 1 && exp.drawer.r <= exp.stage.r + 1, `${width}: compact export drawer fits inside stage above timeline ${JSON.stringify(exp)}`);
        assert.ok(exp.go.t >= exp.drawer.t && exp.go.b <= exp.drawer.b + 1, `${width}: Export button stays visible inside compact drawer ${JSON.stringify(exp)}`);
        await page.locator('.cad-tool-drawer .cad-drawer-mini').first().click();
      }
      // The canvases follow the drawer on the next drawn frame; a picture that stays stretched is a layout bug.
      await page.waitForFunction(() => [...document.querySelectorAll('.cad-canvas,.cad-overlay')].every((c: any) => Math.abs((c.clientWidth / c.clientHeight) / (c.width / c.height) - 1) < 0.03), null, { timeout: 15000 }).catch(() => assert.fail(`${width}: the picture stays stretched`));
      const layout = await page.evaluate(() => {
        const box = (q: string) => { const e = document.querySelector(q); if (!e || !(e as HTMLElement).offsetParent) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
        const row = document.querySelector('.cad-tl-row') as HTMLElement;
        return { bar: box('.cad-timeline'), hud: box('.cad-hud > .cad-hud-group:last-child'), profile: box('.cad-profile'), drawer: box('.cad-tool-drawer'), over: row.scrollWidth - row.clientWidth, shifted: document.querySelector('.cad-stage')!.scrollLeft };
      });
      const clear = (a: any, b: any) => !a || !b || a.r <= b.l || b.r <= a.l || a.b <= b.t + 1 || b.b <= a.t + 1;
      await page.screenshot({ path: path.join(shots, `cad-motion-${width}.png`) });
      assert.ok(compact || (layout.hud!.l >= 0 && layout.hud!.r <= width), `${width}: the toolbar leaves the panel ${JSON.stringify(layout.hud)}`);
      assert.equal(layout.shifted, 0);
      assert.ok(layout.over <= 1, `${width}: the row overflows by ${layout.over}`);
      for (const part of ['hud', 'profile', 'drawer'] as const) assert.ok(clear(layout.bar, layout[part]), `${width}: timeline overlaps ${part} ${JSON.stringify(layout)}`);
      await motion('play').click(); await page.waitForTimeout(120);
      await page.close();
    }
  },
};

try {
  const only = process.argv.slice(2), names = Object.keys(suites).filter((n) => !only.length || only.includes(n));
  const results = await Promise.allSettled(names.map((n) => suites[n]()));
  results.forEach((r, i) => { console.log(`${r.status === 'fulfilled' ? 'ok' : 'FAIL'} ${names[i]}`); if (r.status === 'rejected') { console.error(r.reason?.stack || r.reason); process.exitCode = 1; } });
  assert.deepEqual(errors, [], 'no page errors');
} finally {
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
