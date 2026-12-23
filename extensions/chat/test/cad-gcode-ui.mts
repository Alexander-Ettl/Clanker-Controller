#!/usr/bin/env node
// Drives the G-code view in Chromium: a milled plate, a turned shaft, a laser job and a print. Covers the picture itself,
// playback by line, click to line, checks, layers, colours, another machine, and narrow layouts.
// Screenshots go to out/ui-review/cad-gcode-*.png.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { resolveMediaScriptPath } = require('../lib/webview-assets.ts');
const samples = require('./cad-gcode-samples.ts');
const media = path.resolve(import.meta.dirname, '../media'), shots = path.resolve(import.meta.dirname, '../../../out/ui-review');
fs.mkdirSync(shots, { recursive: true });
const files: Record<string, string> = { 'plate.nc': samples.plate, 'shaft.nc': samples.shaft, 'sign.gcode': samples.sign, 'tower.gcode': samples.tower({ layers: 30 }), 'notes.nc': 'only words here\n' };
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const errors: string[] = [];

async function open(width: number, height: number, theme = 'dark') {
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('pageerror', (e: Error) => errors.push(e.stack || e.message));
  await page.route('https://cad.test/**', (route: any) => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/media/style.css"><link rel="stylesheet" href="/media/attachment-docs.css"><style>body{margin:0!important;padding:0!important;background:#15171d}.cad-viewport,.cad-stage{width:${width}px;height:${height}px!important;max-height:none!important;margin:0!important}.cad-canvas{height:100%!important}</style><body class="vscode-${theme}"><div id="host"></div><script>window.OBJ_PREVIEW_LIMIT=window.ATTACHMENT_UPLOAD_LIMIT=2e8;window.CAD_UP_AXIS='z';window.CAD_AUTO_ORIENT=false;</script><script src="/media/cad-parsers.js"></script><script src="/media/cad-viewer.js"></script>` });
    if (p.startsWith('/f/')) return route.fulfill({ contentType: 'text/plain', body: files[path.basename(p)] });
    const rel = p.replace('/media/', ''), file = path.join(media, rel);
    const hit = fs.existsSync(file) && fs.statSync(file).isFile() ? file : rel.endsWith('.js') ? resolveMediaScriptPath(path.basename(rel))?.file : null;
    return hit ? route.fulfill({ path: hit }) : route.fulfill({ status: 404 });
  });
  await page.goto('https://cad.test/');
  const load = (name: string, compact = false) => page.evaluate(async ({ name, compact }: any) => {
    const w = window as any;
    w.vp?.dispose(); w.sent = null;
    w.vp = w.cadViewer.createViewport({ uri: `/f/${name}`, name, filePath: `/work/${name}`, size: 1000, compact, onAttachView: (snap: any) => { w.sent = snap; } });
    document.getElementById('host')!.replaceChildren(w.vp.element);
    const ok = await w.vp.ready;
    await new Promise((r) => setTimeout(r, 250));
    return Boolean(ok);
  }, { name, compact });
  const look = <T,>(run: (p: any, tp: any) => T): Promise<T> => page.evaluate(`(${run})(window.vp.state.program, window.vp.getScene().toolpath)`);
  /** Share of the picture in roughly this colour, in percent. */
  const ink = (r: number, g: number, b: number, tol = 60): Promise<number> => page.evaluate(async ({ r, g, b, tol }: any) => {
    const img = new Image(), canvas = Object.assign(document.createElement('canvas'), { width: 400, height: 300 }), ctx = canvas.getContext('2d')!;
    img.src = (await (window as any).vp.captureView(400, 300, { noOverlay: true })).dataUrl;
    await img.decode(); ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, 400, 300).data;
    let hits = 0;
    for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i] - r) + Math.abs(data[i + 1] - g) + Math.abs(data[i + 2] - b) < tol) hits++;
    return hits / 1200;
  }, { r, g, b, tol });
  return { page, load, look, ink, seek: (share: number) => page.evaluate((s: number) => { const { vp } = window as any; vp.seekMotion(s * vp.motionDoc().duration); }, share),
    tl: (id: string) => page.locator(`.cad-timeline [data-motion="${id}"]`), badge: page.locator('.cad-program-now'), pill: (label: string) => page.locator('.cad-tool-drawer .cad-drawer-pill', { hasText: new RegExp(`^${label}$`) }).first(),
    shot: (name: string) => page.screenshot({ path: path.join(shots, `cad-gcode-${name}.png`) }) };
}

const suites: Record<string, () => Promise<void>> = {
  async mill() {
    const { page, load, look, ink, seek, tl, badge, shot } = await open(1000, 680);
    assert.ok(await load('plate.nc'));
    assert.equal(await page.locator('.cad-timeline').isVisible(), true, 'the player opens by itself');
    assert.equal(await look((p) => p.at), null, 'the finished part is shown first');
    await page.waitForFunction(() => /runs through material/.test(document.querySelector('.cad-program-now')?.textContent || ''));
    assert.ok(await ink(237, 51, 51, 90) > 0.15, 'the collision is red on the part');
    await badge.click();
    await page.locator('.cad-path-check.is-error').click();
    assert.equal(await page.locator('.cad-code li.is-now i').textContent(), '84', 'a finding jumps to its line');
    await tl('prev').click();
    assert.equal(await page.locator('.cad-code li.is-now i').textContent(), '83', 'one line back');
    await tl('next').click();
    assert.equal(await page.locator('.cad-code li.is-now i').textContent(), '84', 'and forward again');
    await page.locator('.cad-bom-row', { hasText: 'POCKET' }).click();
    assert.match(await badge.innerText(), /POCKET/);
    assert.ok(await ink(237, 51, 51, 90) < 0.02, 'the collision has not happened yet');
    await seek(0.62);
    await shot('mill');
    const from = await look((p) => p.at);
    await tl('play').click();
    await page.waitForFunction((at: number) => (window as any).vp.state.program.at > at, from);
    await tl('play').click();
    // A click on a drawn move goes to its line.
    await seek(1);
    const spot = await page.evaluate(() => {
      const { vp } = window as any, tp = vp.getScene().toolpath, i = tp.lines.findIndex((l: number) => l === 19), P = tp.points, rect = document.querySelector('.cad-canvas')!.getBoundingClientRect();
      const cam = vp.metadata().camera, mid = [0, 1, 2].map((c) => (P[i * 3 + c] * 0.97 + P[i * 3 + 3 + c] * 0.03));
      const sub = (a: number[], b: number[]) => a.map((v, k) => v - b[k]), dot = (a: number[], b: number[]) => a.reduce((s, v, k) => s + v * b[k], 0), len = (a: number[]) => Math.hypot(...a);
      const f = sub(cam.target, cam.position).map((v, _, a) => v / len(a)), r = [f[1] * cam.up[2] - f[2] * cam.up[1], f[2] * cam.up[0] - f[0] * cam.up[2], f[0] * cam.up[1] - f[1] * cam.up[0]].map((v, _, a) => v / len(a)), u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
      const d = sub(mid, cam.position), k = rect.height / 2 / Math.tan(cam.fovDeg * Math.PI / 360) / dot(d, f);
      return { x: rect.left + rect.width / 2 + dot(d, r) * k, y: rect.top + rect.height / 2 - dot(d, u) * k };
    });
    await page.mouse.click(spot.x, spot.y);
    assert.equal(await page.locator('.cad-code li.is-now i').textContent(), '19', 'clicking a move finds its line');
    await tl('send').click();
    await page.waitForFunction(() => (window as any).sent);
    const sent = await page.evaluate(() => (window as any).vp.metadata().program);
    assert.equal(sent.line, 19); assert.equal(sent.machine, 'mill');
    assert.ok(sent.findings.some((f: string) => /line 84/.test(f)));
    await page.close();
  },
  async lathe() {
    const { load, look, seek, badge, pill, shot, page } = await open(1000, 680, 'light');
    assert.ok(await load('shaft.nc'));
    await badge.click();
    await seek(0.72);
    assert.match(await badge.innerText(), /GROOVE/);
    assert.equal(await look((p) => p.block.mode), 'lathe');
    await shot('lathe');
    await pill('Mill').click();
    assert.equal(await look((_, tp) => tp.machine), 'mill', 'the machine can be corrected');
    await pill('Lathe').click();
    assert.equal(await look((p, tp) => tp.machine + p.block.mode), 'lathelathe');
    await page.close();
  },
  async laser() {
    const { load, badge, seek, shot, ink, page, look } = await open(1000, 680);
    assert.ok(await load('sign.gcode'));
    assert.match(await badge.innerText(), /Cuts inside an outline/);
    assert.ok(await ink(255, 92, 56, 90) > 0.3, 'the cut is drawn');
    await badge.click();
    await seek(0.6);
    await page.locator('.cad-path-row', { hasText: 'High power' }).click();
    assert.ok(await look((p, tp) => !((p.show >>> tp.kinds[1]) & 1)), 'a kind can be hidden');
    await page.locator('.cad-path-row', { hasText: 'High power' }).click();
    await shot('laser');
    await page.close();
  },
  async print() {
    const { load, badge, look, ink, pill, shot, page } = await open(1000, 680);
    assert.ok(await load('tower.gcode'));
    assert.match(await badge.innerText(), /30 layers/);
    const top = () => ink(176, 124, 240, 120);
    const closed = await top();
    assert.ok(closed > 1, 'the closed top layer is on screen');
    await badge.click();
    await page.locator('.cad-layer-range').evaluate((n: HTMLInputElement) => { n.value = '12'; n.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.match(await badge.innerText(), /Layer 12 \/ 30/);
    // Only the floor still shows through the infill.
    assert.ok(await top() < closed / 2, 'the upper layers are gone');
    await shot('print');
    await pill('One layer').click();
    assert.equal(await look((p) => p.only), true);
    await pill('Speed').click();
    assert.match(await page.locator('.cad-field-scale').innerText(), /mm\/s/);
    await page.close();
  },
  async narrow() {
    for (const [width, height, compact, tag] of [[360, 520, false, 'narrow'], [560, 360, true, 'compact']] as [number, number, boolean, string][]) {
      const { load, badge, seek, shot, page } = await open(width, height);
      assert.ok(await load('plate.nc', compact));
      await seek(0.6);
      const a = (await badge.boundingBox())!, b = (await page.locator('.cad-hud > .cad-hud-group').last().boundingBox())!, bar = (await page.locator('.cad-timeline').boundingBox())!;
      assert.ok(a.x + a.width <= b.x + 1 || a.y + a.height <= b.y + 1, `${tag}: the status does not run under the buttons`);
      assert.ok(bar.x >= 0 && bar.x + bar.width <= width, `${tag}: the player fits`);
      await shot(tag);
      await badge.click();
      assert.equal(await page.locator('.cad-code').isVisible(), true);
      await page.close();
    }
  },
  async errors() {
    const { load, page } = await open(500, 300);
    assert.equal(await load('notes.nc'), false);
    assert.match(await page.locator('.cad-status').innerText(), /no moves/);
    await page.close();
  },
};

try {
  const only = process.argv.slice(2), names = Object.keys(suites).filter((n) => !only.length || only.includes(n));
  const results = await Promise.allSettled(names.map((n) => suites[n]()));
  results.forEach((r, i) => { console.log(`${r.status === 'fulfilled' ? 'ok' : 'FAIL'} ${names[i]}`); if (r.status === 'rejected') { console.error(r.reason?.stack || r.reason); process.exitCode = 1; } });
  assert.deepEqual(errors, [], 'no page errors');
} finally {
  await browser.close();
}
