import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const uri = (file) => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') {
    return {
      env: { language: 'en' },
      Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) },
      workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = fileURLToPath(new URL('../../out/ui-review/scrollbars/', import.meta.url));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), {
  extensionUri: '/panel',
  panel: { sidebar: true },
  deps: { getModels: () => ({}) },
  run: null,
  activeModelId: 'auto',
  activeAgent: 'auto',
  lastRoutedAgent: 'codex',
});
const html = host.renderHtml({
  cspSource: origin,
  asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/'),
});

// Launch with real visible scrollbars (Playwright passes --hide-scrollbars by default).
const browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] });
try {
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 580, height: 680 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${origin}/**`, (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const file = path.resolve(media, '.' + pathname);
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({
        contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream',
        body: fs.readFileSync(file),
      });
    });
    await page.addInitScript(() => {
      window.acquireVsCodeApi = () => ({ postMessage() {}, getState: () => ({}), setState() {} });
    });
    await page.goto(origin);
    await page.locator('#attachBtn').waitFor({ state: 'visible' });

    // Inject VS Code's real _defaultStyles (which sets scrollbar-color on html and ::-webkit-scrollbar) AFTER style.css
    // to prove our unified floating thumb-only scrollbar beats VS Code's defaults even after live theme switches.
    await page.evaluate((t) => {
      document.body.classList.toggle('vscode-light', t === 'light');
      document.body.classList.toggle('vscode-dark', t === 'dark');
      const s = document.createElement('style');
      s.id = '_defaultStyles';
      s.textContent = `
        html { scrollbar-color: ${t === 'light' ? 'rgba(100,100,100,0.4) #f3f3f3' : 'rgba(121,121,121,0.4) #1e1e1e'}; }
        ::-webkit-scrollbar { width: 10px; height: 10px; }
        ::-webkit-scrollbar-thumb { background-color: rgba(121,121,121,0.4); }
      `;
      document.head.append(s);
    }, theme);

    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const turns = Array.from({ length: 8 }, (_, i) => ({
      id: `q-${i}`,
      text: `Queued task ${i + 1}: polish UI scrollbar consistency across every panel`,
      model: 'auto',
      agent: 'gemini',
      modelLabel: 'Neon',
      createdAt: new Date(Date.now() - i * 60000).toISOString(),
    }));
    await send({
      type: 'chatLoaded',
      chat: {
        id: 'sb-test',
        messages: Array.from({ length: 12 }, (_, i) => ({
          role: i % 2 === 0 ? 'user' : 'assistant',
          text: `Message ${i + 1}: Checking unified floating pill scrollbars across the transcript, queue strip, and menus.`,
          agent: 'gemini',
        })),
        turnQueue: { turns, paused: false },
      },
      running: true,
    });
    await page.waitForTimeout(220);

    // Open #plusMenu so BOTH #plusMenu and .turn-queue-strip show active vertical scrollbars simultaneously (exact repro of user screenshot!)
    await page.locator('#attachBtn').click();
    await page.locator('#plusMenu.is-open').waitFor({ state: 'visible' });
    await page.waitForTimeout(280);

    const checks = await page.evaluate(() => {
      const sel = (q) => document.querySelector(q);
      const sc = (q) => getComputedStyle(sel(q)).scrollbarColor;
      const sw = (q) => getComputedStyle(sel(q)).scrollbarWidth;
      const plus = sel('#plusMenu');
      const queue = sel('.turn-queue-strip');
      return {
        htmlColor: getComputedStyle(document.documentElement).scrollbarColor,
        bodyColor: sc('body'),
        plusColor: sc('#plusMenu'),
        queueColor: sc('.turn-queue-strip'),
        transcriptColor: sc('.transcript'),
        railWidth: sw('.rail-scroll'),
        toolsWidth: sw('.composer-tools'),
        plusScrollable: plus.scrollHeight > plus.clientHeight,
        queueScrollable: queue.scrollHeight > queue.clientHeight,
        plusBox: plus.getBoundingClientRect(),
        queueBox: queue.getBoundingClientRect(),
      };
    });

    assert.equal(checks.htmlColor, 'auto', `${theme}: html resets VS Code scrollbar-color to auto`);
    assert.equal(checks.bodyColor, 'auto', `${theme}: body scrollbar-color is auto`);
    assert.equal(checks.plusColor, 'auto', `${theme}: #plusMenu scrollbar-color is auto`);
    assert.equal(checks.queueColor, 'auto', `${theme}: .turn-queue-strip scrollbar-color is auto`);
    assert.equal(checks.transcriptColor, 'auto', `${theme}: .transcript scrollbar-color is auto`);
    assert.equal(checks.railWidth, 'none', `${theme}: .rail-scroll stays scrollbar-free`);
    assert.equal(checks.toolsWidth, 'none', `${theme}: .composer-tools stays scrollbar-free`);
    assert.equal(checks.plusScrollable, true, `${theme}: #plusMenu is overflowing so scrollbar renders`);
    assert.equal(checks.queueScrollable, true, `${theme}: .turn-queue-strip is overflowing so scrollbar renders`);

    const y0 = Math.max(0, Math.floor(Math.min(checks.plusBox.top, checks.queueBox.top) - 10));
    const y1 = Math.min(680, Math.ceil(Math.max(checks.plusBox.bottom, checks.queueBox.bottom) + 52));
    await page.screenshot({
      path: path.join(outDir, `scrollbars-${theme}.png`),
      clip: { x: 0, y: y0, width: 530, height: Math.max(120, y1 - y0) },
    });

    assert.deepEqual(errors, [], `${theme}: zero page errors`);
    await page.close();
  }
  console.log('PASS: unified-scrollbars (VS Code _defaultStyles overridden, floating thumb-only scrollbars verified in light & dark)');
} finally {
  await browser.close();
}
