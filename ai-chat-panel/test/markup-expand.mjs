// End-to-end verification: Mark up auto-expands with a neutral grey background when drawing or writing notes outside the image.
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const uri = (file) => ({ fsPath: file, toString: () => `file://${file}` });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) }, window: { showErrorMessage() {} } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-markup-expand-'));
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), {
  extensionUri: uri('/panel'),
  panel: {},
  deps: { getModels: () => ({}), workspaceDir: tmpDir, sessionDir: tmpDir },
  run: null,
  activeModelId: 'auto',
  activeAgent: 'auto',
  lastRoutedAgent: 'gemini',
});
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 920, height: 760 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(`${origin}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.addInitScript(() => {
    window.acquireVsCodeApi = () => ({ postMessage() {}, getState: () => ({}), setState() {} });
  });

  await page.goto(`${origin}/`);
  await page.waitForFunction(() => Boolean(window.attachmentMarkup?.open));

  // Build a crisp 480x300 sample diagram image in browser canvas.
  const sampleSrc = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 480; c.height = 300;
    const g = c.getContext('2d');
    g.fillStyle = '#182230'; g.fillRect(0, 0, 480, 300);
    g.fillStyle = '#2563eb'; g.fillRect(36, 44, 180, 96);
    g.fillStyle = '#0ea5e9'; g.fillRect(256, 128, 184, 124);
    g.fillStyle = '#f8fafc'; g.font = 'bold 20px sans-serif'; g.fillText('Frame Assembly', 52, 98);
    g.font = '16px sans-serif'; g.fillText('Sensor Bay', 280, 196);
    return c.toDataURL('image/png');
  });

  // 1. Open Mark up and verify surrounding workspace margin exists above and to the right of the image.
  await page.evaluate((src) => {
    window.__markupResult = null;
    window.attachmentMarkup.open({
      src,
      name: 'frame-assembly.png',
      confirmLabel: 'Attach to Message',
      onDone: (res) => { window.__markupResult = res; },
    });
  }, sampleSrc);
  await page.locator('.markup-editor.is-open').waitFor();

  const wrapBox = await page.locator('.markup-stage-wrap').boundingBox();
  const stageBox = await page.locator('.markup-stage').boundingBox();
  assert.ok(stageBox.y - wrapBox.y >= 36, `expected open workspace above stage, got ${stageBox.y - wrapBox.y}px`);
  assert.ok((wrapBox.x + wrapBox.width) - (stageBox.x + stageBox.width) >= 36, 'expected open workspace right of stage');

  // 2. Draw a red pen arrow starting inside the blue box and going ABOVE and RIGHT outside the image!
  const startX = stageBox.x + stageBox.width * 0.45;
  const startY = stageBox.y + stageBox.height * 0.25;
  const outsideTopY = stageBox.y - 34;
  const outsideRightX = stageBox.x + stageBox.width + 30;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(stageBox.x + stageBox.width * 0.72, outsideTopY, { steps: 8 });
  await page.mouse.move(outsideRightX, stageBox.y + stageBox.height * 0.35, { steps: 8 });

  // While dragging outside, live SVG overlay should show the expanding neutral-grey band + live stroke.
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const livePaths = await page.locator('.markup-live-layer path').count();
  assert.ok(livePaths >= 2, `expected live preview band + live stroke in SVG overlay, got ${livePaths}`);
  await page.mouse.up();

  // After lifting pen, stage expands and marks .is-extended!
  await page.locator('.markup-stage.is-extended').waitFor();
  const expandedSize1 = await page.evaluate(() => {
    const c = document.querySelector('.markup-stage canvas');
    return { w: c.width, h: c.height };
  });
  assert.ok(expandedSize1.w > 480, `expected canvas width > 480 after drawing right, got ${expandedSize1.w}`);
  assert.ok(expandedSize1.h > 300, `expected canvas height > 300 after drawing above, got ${expandedSize1.h}`);

  // 3. Switch to Text tool, choose Black, click ABOVE the drawing, and write a 2-line note!
  await page.locator('.markup-tool[data-tool="text"]').click();
  await page.locator('.markup-swatch[data-color="#000000"]').click();
  const stageBox2 = await page.locator('.markup-stage').boundingBox();
  const noteClickX = stageBox2.x + 28;
  const noteClickY = Math.max(wrapBox.y + 12, stageBox2.y - 36);
  await page.mouse.click(noteClickX, noteClickY);
  const textarea = page.locator('.markup-text');
  await textarea.waitFor();
  await textarea.type('Notes above drawing:');
  await page.keyboard.down('Shift');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Shift');
  await textarea.type('Shift mount 6mm up + widen right flange');
  await page.keyboard.press('Enter');
  await assert.doesNotReject(() => page.waitForFunction(() => !document.querySelector('.markup-text')));

  const expandedSize2 = await page.evaluate(() => {
    const c = document.querySelector('.markup-stage canvas');
    return { w: c.width, h: c.height };
  });
  assert.ok(expandedSize2.h > expandedSize1.h, `expected canvas to expand further upward for note (${expandedSize2.h} > ${expandedSize1.h})`);

  // Capture a tightly cropped screenshot of the Mark up editor showing the expanded neutral-grey canvas + drawing + notes!
  await page.waitForTimeout(120);
  await page.locator('.markup-editor').screenshot({ path: path.join(outDir, 'markup-expand-editor.png') });

  // 4. Finish & verify exported PNG dimensions + neutral grey fill (#d4d7dc) + original image preservation.
  await page.getByRole('button', { name: 'Attach to Message', exact: true }).click();
  await page.waitForFunction(() => Boolean(window.__markupResult));
  const result = await page.evaluate(() => window.__markupResult);
  assert.equal(result.markup.width, 480);
  assert.equal(result.markup.height, 300);
  assert.ok(result.markup.canvas, 'expected extended canvas metadata');
  assert.ok(result.markup.canvas.top < 0, 'expected canvas.top < 0');
  assert.ok(result.markup.canvas.right > 480, 'expected canvas.right > 480');
  assert.equal(result.markup.items.length, 2);
  assert.equal(result.markup.items[1].text, 'Notes above drawing:\nShift mount 6mm up + widen right flange');

  // Inspect actual exported PNG pixels!
  const exportCheck = await page.evaluate(async ({ dataUrl, canvasBounds }) => {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const px = (x, y) => [...g.getImageData(x, y, 1, 1).data];
    const origOffsetX = -canvasBounds.left, origOffsetY = -canvasBounds.top;
    return {
      w: img.naturalWidth,
      h: img.naturalHeight,
      topLeftBg: px(3, 3),
      rightExtBg: px(img.naturalWidth - 4, img.naturalHeight - 4),
      origTopLeft: px(origOffsetX + 4, origOffsetY + 4),
    };
  }, { dataUrl: result.dataUrl, canvasBounds: result.markup.canvas });

  assert.equal(exportCheck.w, result.markup.canvas.right - result.markup.canvas.left);
  assert.equal(exportCheck.h, result.markup.canvas.bottom - result.markup.canvas.top);
  assert.deepEqual(exportCheck.topLeftBg, [212, 215, 220, 255], 'top extended background should be neutral grey #d4d7dc');
  assert.deepEqual(exportCheck.rightExtBg, [212, 215, 220, 255], 'right extended background should be neutral grey #d4d7dc');
  assert.deepEqual(exportCheck.origTopLeft, [24, 34, 48, 255], 'original image pixel should sit untouched at (-left, -top)');

  // Save exported PNG to outDir for direct visual inspection!
  const pngBytes = Buffer.from(result.dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64');
  fs.writeFileSync(path.join(outDir, 'markup-expand-export.png'), pngBytes);

  // 5. Re-open with original src + saved items -> restores expanded canvas, then Undo twice -> shrinks back to 480x300!
  await page.waitForTimeout(260);
  await page.evaluate(({ src, items }) => {
    window.__markupReopen = null;
    window.attachmentMarkup.open({
      src,
      items,
      name: 'frame-assembly.png',
      confirmLabel: 'Attach to Message',
      onDone: (res) => { window.__markupReopen = res; },
    });
  }, { src: sampleSrc, items: result.markup.items });
  await page.locator('.markup-editor.is-open .markup-stage.is-extended').waitFor();
  const reopenedSize = await page.evaluate(() => {
    const c = document.querySelector('.markup-stage canvas');
    return { w: c.width, h: c.height };
  });
  assert.equal(reopenedSize.w, exportCheck.w);
  assert.equal(reopenedSize.h, exportCheck.h);

  // Clear all marks -> canvas immediately shrinks back to original 480x300!
  await page.locator('button[aria-label="Remove all marks"]').click();
  const clearedSize = await page.evaluate(() => {
    const c = document.querySelector('.markup-stage canvas');
    return { w: c.width, h: c.height, extended: document.querySelector('.markup-stage').classList.contains('is-extended') };
  });
  assert.deepEqual(clearedSize, { w: 480, h: 300, extended: false });

  // Undo clear -> restores expanded canvas!
  await page.locator('button[aria-label="Undo (Ctrl+Z)"]').click();
  const undoneSize = await page.evaluate(() => {
    const c = document.querySelector('.markup-stage canvas');
    return { w: c.width, h: c.height, extended: document.querySelector('.markup-stage').classList.contains('is-extended') };
  });
  assert.deepEqual(undoneSize, { w: exportCheck.w, h: exportCheck.h, extended: true });

  // 6. Verify drawing strictly inside the image does NOT expand the canvas.
  await page.locator('button[aria-label="Remove all marks"]').click();
  const innerBox = await page.locator('.markup-stage canvas').boundingBox();
  await page.mouse.move(innerBox.x + innerBox.width * 0.25, innerBox.y + innerBox.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(innerBox.x + innerBox.width * 0.65, innerBox.y + innerBox.height * 0.65, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Attach to Message', exact: true }).click();
  await page.waitForFunction(() => Boolean(window.__markupReopen));
  const innerRes = await page.evaluate(() => window.__markupReopen);
  assert.equal(innerRes.markup.canvas, undefined, 'in-bounds drawing must not add extended canvas bounds');

  // 7. Test Arrow, Rectangle (with Shift square constraint), Circle/Oval, and Eraser on shapes!
  await page.waitForTimeout(260);
  await page.evaluate((src) => {
    window.__shapeResult = null;
    window.attachmentMarkup.open({
      src,
      name: 'frame-shapes.png',
      confirmLabel: 'Attach to Message',
      onDone: (res) => { window.__shapeResult = res; },
    });
  }, sampleSrc);
  await page.locator('.markup-editor.is-open').waitFor();
  const sStage = await page.locator('.markup-stage').boundingBox();

  // Yellow rectangle around Frame Assembly
  await page.locator('.markup-tool[data-tool="rect"]').click();
  await page.locator('.markup-swatch[data-color="#ffd60a"]').click();
  await page.mouse.move(sStage.x + sStage.width * 0.06, sStage.y + sStage.height * 0.12);
  await page.mouse.down();
  await page.mouse.move(sStage.x + sStage.width * 0.47, sStage.y + sStage.height * 0.50, { steps: 6 });
  await page.mouse.up();

  // Green circle (Shift-constrained ellipse) around Sensor Bay
  await page.locator('.markup-tool[data-tool="ellipse"]').click();
  await page.locator('.markup-swatch[data-color="#30d158"]').click();
  await page.keyboard.down('Shift');
  await page.mouse.move(sStage.x + sStage.width * 0.52, sStage.y + sStage.height * 0.40);
  await page.mouse.down();
  await page.mouse.move(sStage.x + sStage.width * 0.90, sStage.y + sStage.height * 0.65, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up('Shift');

  // Red arrow starting above the image and pointing down to the top-right corner of Frame Assembly!
  await page.locator('.markup-tool[data-tool="arrow"]').click();
  await page.locator('.markup-swatch[data-color="#ff3b30"]').click();
  await page.mouse.move(sStage.x + sStage.width * 0.62, sStage.y - 34);
  await page.mouse.down();
  await page.mouse.move(sStage.x + sStage.width * 0.48, sStage.y + sStage.height * 0.24, { steps: 8 });
  await page.mouse.up();
  await page.locator('.markup-stage.is-extended').waitFor();

  // Add a short note at the arrow's tail above the picture
  await page.locator('.markup-tool[data-tool="text"]').click();
  await page.locator('.markup-swatch[data-color="#000000"]').click();
  const sStage2 = await page.locator('.markup-stage').boundingBox();
  await page.mouse.click(sStage2.x + sStage2.width * 0.64, sStage2.y + 8);
  await page.locator('.markup-text').waitFor();
  await page.locator('.markup-text').type('Align bezel edge');
  await page.keyboard.press('Enter');

  // Select Arrow tool again so toolbar shows it cleanly, then capture editor screenshot!
  await page.locator('.markup-tool[data-tool="arrow"]').click();
  await page.waitForTimeout(120);
  await page.locator('.markup-editor').screenshot({ path: path.join(outDir, 'markup-shapes-editor.png') });

  // Verify Eraser hits rectangle border & Undo restores it
  await page.locator('.markup-tool[data-tool="erase"]').click();
  const rectEdge = await page.evaluate(() => {
    const img = document.querySelector('.markup-stage img').getBoundingClientRect();
    return { x: img.left + img.width * 0.25, y: img.top + img.height * 0.12 };
  });
  await page.mouse.click(rectEdge.x, rectEdge.y);
  await page.locator('.markup-tool[data-tool="pen"]').click();
  assert.match(await page.locator('.markup-hint').textContent(), /^3 marks\./, 'eraser removed the yellow rectangle');
  await page.locator('button[aria-label="Undo (Ctrl+Z)"]').click();
  assert.match(await page.locator('.markup-hint').textContent(), /^4 marks\./, 'undo restored the yellow rectangle');

  await page.getByRole('button', { name: 'Attach to Message', exact: true }).click();
  await page.waitForFunction(() => Boolean(window.__shapeResult));
  const shapeRes = await page.evaluate(() => window.__shapeResult);
  assert.deepEqual(shapeRes.markup.items.map((m) => m.kind), ['rect', 'ellipse', 'arrow', 'text']);
  const ellipsePts = shapeRes.markup.items[1].points;
  assert.ok(Math.abs(Math.abs(ellipsePts[1][0] - ellipsePts[0][0]) - Math.abs(ellipsePts[1][1] - ellipsePts[0][1])) < 0.3, 'Shift constrains ellipse to a circle');
  fs.writeFileSync(path.join(outDir, 'markup-shapes-export.png'), Buffer.from(shapeRes.dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'));

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  console.log('PASS: markup auto-expand, neutral grey fill, multi-line notes, arrows & shapes, reopen & undo');
} finally {
  await browser.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
