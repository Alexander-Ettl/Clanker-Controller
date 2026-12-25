#!/usr/bin/env node
// The CAD Stage tab and the opened chat preview fill the room they get, at every size, with the part in the middle.
// Screenshots go to out/ui-review/cad-fluid-*.png.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { renderCadStageHtml } = require('../lib/stage-manager.ts');
const { SLICER_ICONS } = require('../lib/slicer.ts');
const { resolveMediaScriptPath } = require('../lib/webview-assets.ts');
const media = path.resolve(import.meta.dirname, '../media');
const shots = path.resolve(import.meta.dirname, '../../../out/ui-review');
fs.mkdirSync(shots, { recursive: true });

// A long bar: perspective pulls it well off-centre unless the viewer corrects for it.
const obj = Buffer.from(`v 0 0 0\nv 120 0 0\nv 120 40 0\nv 0 40 0\nv 0 0 40\nv 120 0 40\nv 120 40 40\nv 0 40 40
f 1 4 3\nf 1 3 2\nf 5 6 7\nf 5 7 8\nf 1 2 6\nf 1 6 5\nf 2 3 7\nf 2 7 6\nf 3 4 8\nf 3 8 7\nf 4 1 5\nf 4 5 8\n`);
const uri = `data:model/obj;base64,${obj.toString('base64')}`;
const origin = 'https://cad.test';
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

/** Left/right and top/bottom margins around the bright part, measured on real pixels inside the viewport. */
async function margins(page: any, selector: string) {
  const box = await page.locator(selector).boundingBox();
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async ({ png, box }: any) => {
    const img = new Image(); img.src = `data:image/png;base64,${png}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d')!; ctx.drawImage(img, 0, 0);
    // Skip the toolbars along the top and the cube and labels along the bottom.
    const x0 = Math.ceil(box.x), y0 = Math.ceil(box.y + 110), w = Math.floor(box.width), h = Math.floor(box.height - 220), d = ctx.getImageData(x0, y0, w, h).data;
    let l = w, r = 0, t = h, b = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; if (d[i] > 125 && d[i + 1] > 125) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); } }
    return { left: l, right: w - 1 - r, top: t + 110, bottom: h - 1 - b + 110, width: r - l };
  }, { png, box });
}
const settle = (page: any) => page.waitForTimeout(350);

async function stage() {
  const page = await browser.newPage({ viewport: { width: 780, height: 1000 } });
  const errors: string[] = [], posted: any[] = [];
  page.on('pageerror', (e: Error) => errors.push(e.stack || e.message));
  await page.exposeFunction('__post', (m: any) => posted.push(m));
  await page.addInitScript(() => { (window as any).acquireVsCodeApi = () => ({ postMessage: (m: any) => (window as any).__post(JSON.parse(JSON.stringify(m))) }); });
  await page.route(`${origin}/**`, (route: any) => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/') {
      return route.fulfill({ contentType: 'text/html', body: renderCadStageHtml({
        cspSource: origin, styleUri: `${origin}/media/style.css`, attachmentDocsCssUri: `${origin}/media/attachment-docs.css`, mediaRootUri: `${origin}/media/`,
        cadParsersUri: `${origin}/js/cad-parsers.js`, cadAnalysisUri: `${origin}/js/cad-analysis.js`, cadLookdevUri: `${origin}/js/cad-lookdev.js`, cadPanelsUri: `${origin}/js/cad-panels.js`, cadViewerUri: `${origin}/js/cad-viewer.js`,
        model: { name: 'long.bar.obj', filePath: '/tmp/long.bar.obj', ext: 'obj', uri },
        slicers: [{ id: 'bambu-studio', label: 'Bambu Studio', icon: SLICER_ICONS['bambu-studio'] }], revision: 1,
      }) });
    }
    const file = p.startsWith('/js/') ? resolveMediaScriptPath(path.basename(p))?.file : path.join(media, p.replace('/media/', ''));
    if (!file || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ path: file, contentType: file.endsWith('.css') ? 'text/css' : 'text/javascript' });
  });
  await page.goto(`${origin}/`);
  await page.locator('.cad-hud [data-action="settings"]').waitFor({ timeout: 15000 });

  for (const [width, height] of [[780, 1000], [1500, 900], [420, 860]]) {
    await page.setViewportSize({ width, height });
    await settle(page);
    const canvas = await page.locator('.cad-canvas').boundingBox();
    assert.deepEqual(canvas, { x: 0, y: 0, width, height }, `the model fills the ${width}×${height} tab, edge to edge`);
    const m = await margins(page, '.cad-canvas');
    assert.ok(m.width > Math.min(width, height) * 0.5, `the part grows with the ${width}×${height} tab: ${JSON.stringify(m)}`);
    assert.ok(Math.abs(m.left - m.right) <= 12 && Math.abs(m.top - m.bottom) <= 12, `centred at ${width}×${height}: ${JSON.stringify(m)}`);
    const [title, actions, hud] = await Promise.all(['.cad-stage-ident', '.cad-stage-actions', '.cad-hud'].map((s) => page.locator(s).boundingBox()));
    assert.ok(title.x + title.width <= actions.x, 'the file name and the actions do not collide');
    assert.ok(actions.y + actions.height <= hud.y, 'the toolbar starts below the header');
    await page.screenshot({ path: path.join(shots, `cad-fluid-stage-${width}.png`) });
  }

  assert.equal(await page.locator('#cadStageTitle').textContent(), 'long.bar.obj');
  assert.equal(await page.locator('#cadStageRev').isVisible(), false, 'the first revision is not worth a label');
  // Icons only at this width, yet every action keeps its name, and a slicer still reports back in words.
  assert.equal(await page.locator('#cadStageSlicers .cad-stage-label').isVisible(), false);
  for (const name of ['Open long.bar.obj in Bambu Studio', 'Reload from disk', 'Open file in editor', 'Send this view to the chat']) await page.getByRole('button', { name }).waitFor();
  await page.locator('[data-slicer="bambu-studio"]').click();
  assert.equal(await page.locator('#cadStageSlicers .cad-stage-label').innerText(), 'Opening…');
  const ask = posted.findLast((m) => m.type === 'openInSlicer');
  await page.evaluate((id: string) => window.postMessage({ type: 'openInSlicerResult', requestId: id }, '*'), ask.requestId);
  await page.waitForFunction(() => document.querySelector('#cadStageSlicers .cad-stage-label')?.textContent === 'Bambu Studio', null, { timeout: 5000 });

  // A view the user moved is theirs: resizing must not pull it back to the middle.
  await page.setViewportSize({ width: 780, height: 1000 });
  await settle(page);
  await page.locator('.cad-viewport').focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight');
  await settle(page);
  const moved = await margins(page, '.cad-canvas');
  assert.ok(Math.abs(moved.left - moved.right) > 60, `a pan is kept: ${JSON.stringify(moved)}`);
  await page.setViewportSize({ width: 780, height: 940 });
  await settle(page);
  const kept = await margins(page, '.cad-canvas');
  assert.ok(Math.abs(kept.left - kept.right) > 60, `a pan survives a resize: ${JSON.stringify(kept)}`);
  await page.keyboard.press('Home');
  await page.waitForTimeout(700);
  const back = await margins(page, '.cad-canvas');
  assert.ok(Math.abs(back.left - back.right) <= 12, `Home centres it again: ${JSON.stringify(back)}`);

  // Tool panels open below the header, inside the tab.
  await page.locator('.cad-hud [data-action="settings"]').click();
  const [drawer, hud] = await Promise.all(['.cad-tool-drawer', '.cad-hud'].map((s) => page.locator(s).boundingBox()));
  assert.ok(drawer.y >= hud.y + hud.height - 2 && drawer.y + drawer.height <= 940, 'the settings panel sits below the toolbar and inside the tab');
  assert.deepEqual(errors, []);
  await page.close();
}

async function chat() {
  const { page, problems } = await openChat(browser, { width: 1190, height: 1000, realTime: true });
  const emit = (data: any) => page.evaluate((data: any) => window.dispatchEvent(new MessageEvent('message', { data })), data);
  await emit({ type: 'chatLoaded', chat: { id: 'fluid', modelId: 'auto', messages: [] } });
  await emit({ type: 'attachmentSaved', chatId: 'fluid', attachment: { name: 'bar.obj', path: '/tmp/bar.obj', uri, mime: 'model/obj', size: obj.length } });
  await page.locator('.attachment-chip').last().click({ position: { x: 18, y: 20 } });
  const box = page.locator('.image-lightbox.is-open');
  await box.locator('.cad-hud [data-action="settings"]').waitFor({ timeout: 15000 });
  for (const [width, height] of [[1190, 1000], [1900, 1060], [420, 860]]) {
    await page.setViewportSize({ width, height });
    await settle(page);
    const frame = await box.locator('.image-lightbox-frame').boundingBox();
    assert.ok(width - frame.width <= 34 && height - frame.height <= 34, `the preview fills the ${width}×${height} panel: ${JSON.stringify(frame)}`);
    const canvas = await box.locator('.cad-canvas').boundingBox();
    assert.ok(canvas.height > height - 130, `the 3D view takes the height too: ${canvas.height} of ${height}`);
    const [close, head, info] = await Promise.all(['.image-lightbox-close', '.doc-preview-head', '.doc-preview-info'].map((s) => box.locator(s).boundingBox()));
    assert.ok(close.y >= head.y && close.y + close.height <= head.y + head.height && info.x + info.width <= close.x, 'Close sits in the header without covering the file details');
    await page.screenshot({ path: path.join(shots, `cad-fluid-chat-${width}.png`) });
  }
  await box.getByRole('button', { name: 'Comment on a spot' }).waitFor();
  await box.getByRole('button', { name: /Capture and annotate/ }).waitFor();
  await box.locator('.image-lightbox-close').click();
  await box.waitFor({ state: 'detached' });
  assert.deepEqual(problems, []);
  await page.close();
}

try {
  await Promise.all([stage(), chat()]);
  console.log('cad-fluid-size-ui ok');
} finally {
  await browser.close();
}
