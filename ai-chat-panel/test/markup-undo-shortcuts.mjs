// Browser verification for Sketch & Image Markup Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y undo/redo:
// verifies both direct keyboard events (window capture) and VS Code / Electron native execCommand('undo'/'redo').
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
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

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: uri('/panel'), panel: {}, deps: { getModels: () => ({}), workspaceDir: media, sessionDir: media }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'gemini' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

async function drawStroke(page, x0, y0, x1, y1) {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(30);
}

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${origin}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.addInitScript(() => {
    window.sent = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => window.sent.push(m), getState: () => ({}), setState() {} });
  });

  await page.goto(origin);
  await page.locator('#promptInput').waitFor();

  // 1. Open Sketch mode, draw 3 strokes, test direct Ctrl+Z, Ctrl+Shift+Z, and native Electron execCommand('undo'/'redo').
  await page.evaluate(() => {
    window._lastResult = null;
    void window.attachmentMarkup.open({ sketch: true, name: 'sketch.png', onDone: (r) => { window._lastResult = r; } });
  });
  await page.locator('.markup-editor.is-open canvas').waitFor({ state: 'visible' });
  await page.waitForTimeout(50);

  const box = await page.locator('.markup-editor canvas').boundingBox();
  const cx = box.x + box.width * 0.3, cy = box.y + box.height * 0.3;
  await drawStroke(page, cx, cy, cx + 80, cy + 20);
  await drawStroke(page, cx, cy + 50, cx + 80, cy + 70);
  await drawStroke(page, cx, cy + 100, cx + 80, cy + 120);

  const hintText = () => page.locator('.markup-hint').textContent();
  assert.match(await hintText(), /^3 strokes\./);

  // Direct keyboard Ctrl+Z undoes 3 -> 2
  await page.keyboard.press('Control+z');
  assert.match(await hintText(), /^2 strokes\./);

  // Direct keyboard Ctrl+Shift+Z redoes 2 -> 3
  await page.keyboard.press('Control+Shift+Z');
  assert.match(await hintText(), /^3 strokes\./);

  // Simulate VS Code / Electron Edit->Undo menu (document.execCommand('undo') without keydown!)
  // Must undo all 3 strokes one by one: 3 -> 2 -> 1 -> 0!
  await page.evaluate(() => document.execCommand('undo'));
  assert.match(await hintText(), /^2 strokes\./);
  await page.evaluate(() => document.execCommand('undo'));
  assert.match(await hintText(), /^1 stroke\./);
  await page.evaluate(() => document.execCommand('undo'));
  assert.ok(!(await hintText()).includes('stroke'), `expected 0 strokes, got: ${await hintText()}`);

  // Native Electron execCommand('redo') restores 0 -> 1
  await page.evaluate(() => document.execCommand('redo'));
  assert.match(await hintText(), /^1 stroke\./);

  // Click another tool (arrow) with mouse, draw a mark, then undo via execCommand('undo')!
  await page.locator('.markup-tool[title^="Arrow"]').click();
  await drawStroke(page, cx + 20, cy + 20, cx + 120, cy + 90);
  await page.locator('.markup-tool[title^="Pen"]').click();
  assert.match(await hintText(), /^2 strokes\./);
  await page.evaluate(() => document.execCommand('undo'));
  assert.match(await hintText(), /^1 stroke\./);

  // Close sketch
  await page.locator('.markup-cancel').click();
  await page.waitForTimeout(260);

  // 2. Open Image Markup mode and verify Ctrl+Z + execCommand('undo') work there too!
  await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 200;
    const g = c.getContext('2d'); g.fillStyle = '#1f2937'; g.fillRect(0, 0, 320, 200);
    void window.attachmentMarkup.open({ src: c.toDataURL('image/png'), name: 'mock.png', items: [] });
  });
  await page.locator('.markup-editor.is-open canvas').waitFor({ state: 'visible' });
  await page.waitForTimeout(50);

  const mbox = await page.locator('.markup-editor canvas').boundingBox();
  await drawStroke(page, mbox.x + 40, mbox.y + 40, mbox.x + 140, mbox.y + 80);
  await drawStroke(page, mbox.x + 40, mbox.y + 100, mbox.x + 140, mbox.y + 130);
  assert.match(await hintText(), /^2 marks\./);

  await page.keyboard.press('Control+z');
  assert.match(await hintText(), /^1 mark\./);

  await page.evaluate(() => document.execCommand('undo'));
  assert.ok(!(await hintText()).includes('mark.'), `expected 0 marks, got: ${await hintText()}`);

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  console.log('markup-undo-shortcuts.mjs passed');
} finally {
  await browser.close();
}
