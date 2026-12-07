// Verifies that the right-side Projects rail hydrates cleanly on startup without stacked-icon bounce/jitter
// or mid-flight animation restarts, while preserving interactive expand/collapse and post-settle glides.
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
const outDir = fileURLToPath(new URL('../../out/ui-review/rail-startup-stability/', import.meta.url));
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
  asWebviewUri: (value) => `${origin}/${path.relative('/panel/media', value.fsPath).replaceAll('\\', '/')}`,
});

const svgUri = (fill, shape) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${shape.replace('FILL', fill)}</svg>`).toString('base64')}`;
const now = Date.now();
const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();

const projects = [
  { id: 'clanker', name: 'Clanker Controller', root: '/workspace/Clanker-Controller', iconUri: svgUri('#f97316', '<rect width="32" height="32" rx="8" fill="FILL"/><path d="M9 12h14v8H9z" fill="#fff"/>') },
  { id: 'visor', name: 'Visor', root: '/workspace/Visor', iconUri: svgUri('#38bdf8', '<rect width="32" height="32" rx="8" fill="FILL"/><circle cx="16" cy="16" r="6" fill="#0f172a"/>') },
  { id: 'ls', name: 'Liquid Studio', root: '/workspace/LiquidStudio' },
  { id: 'mp', name: 'Model Printer', root: '/workspace/ModelPrinter' },
];
const projectFolders = [
  { id: 'f-tools', name: 'Tools', projectIds: ['visor'], pinned: true, pinnedAt: 1000, createdAt: iso(120), updatedAt: iso(10) },
];
const sessions = [
  { id: 'c1', projectId: 'clanker', title: 'Fix startup rail jitter', models: ['gemini'], latestAgent: 'gemini', updatedAt: iso(1), selected: true, state: null },
  { id: 'c2', projectId: 'clanker', title: 'Rust core release', models: ['claude'], latestAgent: 'claude', updatedAt: iso(8), state: null },
  { id: 'c3', projectId: 'clanker', title: 'Keep-awake lid guard', models: ['codex'], latestAgent: 'codex', updatedAt: iso(25), state: null },
  { id: 'v1', projectId: 'visor', title: 'Overlay focus ring', models: ['claude'], latestAgent: 'claude', updatedAt: iso(6), state: null },
  { id: 'u1', projectId: null, title: 'Scratch chat', models: ['codex'], latestAgent: 'codex', updatedAt: iso(12), state: null },
];
const quotas = {
  claude: { fiveHour: { remaining: 82, resetsAt: Math.floor(now / 1000) + 7200 }, sevenDay: { remaining: 88, resetsAt: Math.floor(now / 1000) + 250000 } },
  codex: { fiveHour: { remaining: 94, resetsAt: Math.floor(now / 1000) + 10800 }, sevenDay: { remaining: 90, resetsAt: Math.floor(now / 1000) + 320000 } },
  gemini: { fiveHour: { remaining: 79, resetsAt: Math.floor(now / 1000) + 5400 }, sevenDay: { remaining: 85, resetsAt: Math.floor(now / 1000) + 400000 } },
};

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width: 540, height: 920 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route(`${origin}/**`, (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const file = path.resolve(media, `.${pathname}`);
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({
        contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream',
        body: fs.readFileSync(file),
      });
    });
    await page.addInitScript(() => {
      window.acquireVsCodeApi = () => ({ postMessage() {}, getState: () => ({}), setState() {} });
      window.__railAnimLog = [];
      const origAnimate = Element.prototype.animate;
      Element.prototype.animate = function (keyframes, options) {
        if (this.closest?.('.project-pill')) {
          window.__railAnimLog.push({
            cls: this.className,
            id: this.dataset?.id || this.dataset?.folderId || '',
            keyframes,
            duration: options?.duration,
          });
        }
        return origAnimate.call(this, keyframes, options);
      };
    });

    await page.goto(origin);
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ui-loading'));
    await page.evaluate((t) => {
      document.body.classList.toggle('vscode-light', t === 'light');
      document.body.classList.toggle('vscode-dark', t === 'dark');
    }, theme);
    const send = (message) => page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), message);

    // 1. Simulate the full VS Code cold-start message burst:
    //    project (before history) -> history -> duplicate project -> duplicate history -> railLimits -> quotas -> history
    await send({ type: 'project', project: projects[0], projects, projectFolders, pinnedProjectIds: [], chatId: 'c1', required: false });
    await page.waitForTimeout(30);
    assert.equal(await page.locator('.project-pill .is-opening').count(), 0, `${theme}: no .is-opening on initial project hydration`);

    await send({ type: 'history', sessions });
    await page.waitForTimeout(40);
    await send({ type: 'project', project: projects[0], projects, projectFolders, pinnedProjectIds: [], chatId: 'c1', required: false });
    await page.waitForTimeout(40);
    await send({ type: 'history', sessions });
    await page.waitForTimeout(40);
    await send({ type: 'railLimits', value: { projects: 5, chats: 3 } });
    await page.waitForTimeout(40);
    await send({ type: 'quotas', quotas });
    await page.waitForTimeout(40);
    await send({ type: 'history', sessions });
    await page.waitForTimeout(40);

    const startupAnims = await page.evaluate(() => window.__railAnimLog.length);
    assert.equal(startupAnims, 0, `${theme}: zero WAAPI glide/bounce animations during startup storm (got ${startupAnims})`);
    assert.equal(await page.locator('.project-pill .is-opening').count(), 0, `${theme}: zero .is-opening animations during startup storm`);
    assert.equal(await page.locator('.project-branch[data-id="clanker"] .project-chats-tray .history-item').count(), 3, `${theme}: active project chats rendered`);
    assert.equal(await page.locator('.project-branch[data-id="__unassigned__"]').count(), 1, `${theme}: unassigned group rendered`);

    // Capture a tightly cropped screenshot of the settled project pill on the right rail.
    const pillBox = await page.locator('.project-pill').boundingBox();
    assert.ok(pillBox && pillBox.height > 100, `${theme}: project pill is laid out`);
    await page.screenshot({
      path: path.join(outDir, `rail-pill-${theme}.png`),
      clip: {
        x: Math.max(0, Math.floor(pillBox.x - 16)),
        y: Math.max(0, Math.floor(pillBox.y - 16)),
        width: Math.min(540 - Math.max(0, Math.floor(pillBox.x - 16)), Math.ceil(pillBox.width + 32)),
        height: Math.min(920 - Math.max(0, Math.floor(pillBox.y - 16)), Math.ceil(pillBox.height + 32)),
      },
    });

    // 2. Interactive collapse/expand still animates crisply and resists mid-flight duplicate refreshes.
    await page.locator('.project-item[data-id="clanker"] > .project-tile').evaluate((el) => el.click());
    const afterCollapse = await page.evaluate(() => window.__railAnimLog.length);
    assert.ok(afterCollapse > 0, `${theme}: user-triggered collapse glides sibling tiles`);

    // Duplicate history 40ms mid-flight must be a no-op and NEVER restart animations.
    await page.waitForTimeout(40);
    await send({ type: 'history', sessions });
    assert.equal(await page.evaluate(() => window.__railAnimLog.length), afterCollapse, `${theme}: mid-flight duplicate history does not restart animations`);

    // Re-expand interactively -> .is-opening plays.
    await page.waitForTimeout(300);
    await page.locator('.project-item[data-id="clanker"] > .project-tile').evaluate((el) => el.click());
    assert.equal(await page.locator('.project-branch[data-id="clanker"] .project-chats-tray.is-opening').count(), 1, `${theme}: interactive expand plays .is-opening`);

    // 3. Re-check post-settle live reorder (after quiet window, non-interactive live update still glides once).
    const beforeLive = await page.evaluate(() => window.__railAnimLog.length);
    await page.waitForTimeout(300);
    const reordered = sessions.map((s) => (s.id === 'c3' ? { ...s, selected: true, updatedAt: iso(0) } : s.id === 'c1' ? { ...s, selected: false } : s));
    await send({ type: 'history', sessions: reordered });
    const afterLive = await page.evaluate(() => window.__railAnimLog.length);
    assert.ok(afterLive > beforeLive, `${theme}: post-settle live chat switch glides smoothly`);

    // Identical follow-up history push does not re-animate.
    await page.waitForTimeout(40);
    await send({ type: 'history', sessions: reordered });
    assert.equal(await page.evaluate(() => window.__railAnimLog.length), afterLive, `${theme}: duplicate post-settle history is a no-op`);

    assert.deepEqual(errors, [], `${theme}: zero page errors`);
    await page.close();
  }

  // 4. Pre-reveal startup messages (dispatched while data-ui-loading is still set) never produce stacked-at-y=0 flyouts.
  {
    const page = await browser.newPage({ viewport: { width: 540, height: 920 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let releaseStyle;
    const styleHeld = new Promise((resolve) => { releaseStyle = resolve; });
    await page.route(`${origin}/**`, async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const file = path.resolve(media, `.${pathname}`);
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (pathname === '/launcher.css') await styleHeld;
      if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({
        contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream',
        body: fs.readFileSync(file),
      });
    });
    await page.addInitScript(() => {
      window.acquireVsCodeApi = () => ({ postMessage() {}, getState: () => ({}), setState() {} });
      window.__railAnimLog = [];
      const origAnimate = Element.prototype.animate;
      Element.prototype.animate = function (keyframes, options) {
        if (this.closest?.('.project-pill')) window.__railAnimLog.push({ id: this.dataset?.id || this.dataset?.folderId || '' });
        return origAnimate.call(this, keyframes, options);
      };
    });
    const nav = page.goto(origin);
    await page.waitForTimeout(80);
    releaseStyle();
    await nav;
    // Dispatch immediately on load before reveal completes, then again after reveal.
    await page.evaluate(({ p, f, s }) => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'project', project: p[0], projects: p, projectFolders: f, pinnedProjectIds: [], chatId: 'c1', required: false } }));
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'history', sessions: s } }));
    }, { p: projects, f: projectFolders, s: sessions });
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-ui-loading'));
    await page.evaluate(({ p, f, s }) => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'project', project: p[0], projects: p, projectFolders: f, pinnedProjectIds: [], chatId: 'c1', required: false } }));
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'history', sessions: s } }));
    }, { p: projects, f: projectFolders, s: sessions });
    assert.equal(await page.evaluate(() => window.__railAnimLog.length), 0, 'pre-reveal startup never triggers stacked-at-y=0 flyout');
    assert.deepEqual(errors, [], 'pre-reveal startup has zero page errors');
    await page.close();
  }

  console.log('rail-startup-stability ok (dark, light, pre-reveal verified)');
} finally {
  await browser.close();
}
