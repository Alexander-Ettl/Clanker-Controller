// Browser verification for Prompt Queue search: search button beside Pause, exact matching line display,
// highlighted terms across prompt body / image names / file names, Prev/Next stepping, Escape close, and dark/light visuals.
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
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: uri('/panel'), panel: {}, deps: { getModels: () => ({}), workspaceDir: media, sessionDir: media }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'gemini' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const sampleTurns = [
  {
    id: 'q-1',
    modelId: 'gemini-3-pro',
    text: 'Check the sidebar running animation and align the badge spacing.',
    files: [{ path: '/tmp/1796000001_sidebar-anim.png', name: '1796000001_sidebar-anim.png', mime: 'image/png' }],
  },
  {
    id: 'q-2',
    modelId: 'gemini-3-pro',
    text: 'Refactor the typography scale across settings.\nMake sure the preview renders crisp lines.\nAlso test: the quick brown fox jumps over the fence in dark mode.',
    files: [{ path: '/tmp/1796000002_hero-card.png', name: '1796000002_hero-card.png', mime: 'image/png' }],
  },
  {
    id: 'q-3',
    modelId: 'claude-sonnet-4-6',
    text: 'use skill web-frontend-design\n\nAudit the color contrast on every Liquid Glass card.',
    files: [{ path: '/tmp/1796000003_budget-spec.pdf', name: '1796000003_budget-spec.pdf', mime: 'application/pdf' }],
  },
  {
    id: 'q-4',
    modelId: 'gemini-3-pro',
    text: 'Update the icon for the highlighter pen.\nTry a warm brown tint for the secondary preview border.',
    files: [{ path: '/tmp/1796000004_highlighter-mock.png', name: '1796000004_highlighter-mock.png', mime: 'image/png' }],
  },
  {
    id: 'q-5',
    modelId: 'gemini-3-pro',
    text: 'Verify the 5-hour usage reset countdown below the percentage ring.',
    files: [],
  },
];

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 760, height: 760 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route(`${origin}/**`, (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const file = path.resolve(media, '.' + pathname);
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
    });
    await page.addInitScript(({ light }) => {
      window.sent = [];
      if (light) document.addEventListener('DOMContentLoaded', () => document.body.classList.add('vscode-light'));
      window.acquireVsCodeApi = () => ({ postMessage: (m) => window.sent.push(m), getState: () => ({}), setState() {} });
    }, { light: theme === 'light' });

    await page.goto(origin);
    await page.locator('#promptInput').waitFor();
    const send = (data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent('message', { data: d })), data);

    await send({
      type: 'chatLoaded',
      running: { agentId: 'gemini' },
      chat: {
        id: `queue-search-${theme}`,
        modelId: 'auto',
        messages: [{ role: 'user', text: 'Working on queue improvements.' }],
        turnQueue: { turns: sampleTurns, paused: false },
      },
    });
    await page.locator('.turn-queue-item').nth(4).waitFor();
    await page.waitForTimeout(80);

    // 1. Search button is visible directly to the left of the Pause button.
    const pos = await page.evaluate(() => {
      const search = document.querySelector('.queue-search-btn').getBoundingClientRect();
      const pause = document.querySelector('.queue-transport').getBoundingClientRect();
      return { search, pause };
    });
    assert.ok(pos.search.width > 0 && pos.search.right <= pos.pause.left + 2, 'search button sits left of Pause button');
    assert.ok(Math.abs(pos.search.top - pos.pause.top) < 3, 'search button aligns vertically with Pause button');

    // 2. Clicking search turns the button into a pill in the header row (no extra row), focused and ready to type.
    await page.waitForTimeout(600);
    const rowTop = await page.evaluate(() => document.querySelector('.turn-queue-item').getBoundingClientRect().top);
    await page.locator('.queue-search-btn').click();
    await page.locator('.turn-queue-search-input').waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('turn-queue-search-input')), true);
    await page.waitForTimeout(300);
    const layout = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect();
      return { pill: r('.turn-queue-search'), title: r('.turn-queue-head > span'), pause: r('.queue-transport'), btnHidden: document.querySelector('.queue-search-btn').hidden, firstRow: r('.turn-queue-item').top };
    });
    assert.equal(layout.btnHidden, true, 'the pill replaces the search button');
    assert.ok(Math.abs(layout.pill.top + layout.pill.height / 2 - (layout.title.top + layout.title.height / 2)) < 6, 'the pill shares the title row');
    assert.ok(layout.pill.left >= layout.title.right - 1 && layout.pill.right <= layout.pause.left + 1, 'the pill fills the free space between title and Pause');
    assert.ok(Math.abs(layout.firstRow - rowTop) < 1.5, `opening search does not push the list down (${rowTop} -> ${layout.firstRow}, pill ${layout.pill.height}, wrap ${layout.pill.top - layout.title.top})`);

    // 3. Searching "brown" shows the EXACT matching line (not the first line) and highlights "brown".
    await page.locator('.turn-queue-search-input').fill('brown');
    await page.waitForTimeout(80);
    const brownState = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.turn-queue-item')];
      return {
        count: document.querySelector('.turn-queue-search-count').textContent,
        matches: rows.filter((r) => r.classList.contains('is-search-match')).map((r) => ({
          id: r.dataset.id,
          current: r.classList.contains('is-search-current'),
          text: r.querySelector('.turn-queue-text').textContent,
          marks: [...r.querySelectorAll('.turn-queue-text mark')].map((m) => m.textContent),
        })),
        dimmed: rows.filter((r) => r.classList.contains('is-search-dim')).map((r) => r.dataset.id),
      };
    });
    assert.equal(brownState.count, '1 of 2');
    assert.equal(brownState.matches.length, 2);
    assert.equal(brownState.matches[0].id, 'q-2');
    assert.equal(brownState.matches[0].current, true);
    assert.ok(brownState.matches[0].text.includes('the quick brown fox jumps over the fence'), `expected exact line, got: ${brownState.matches[0].text}`);
    assert.ok(!brownState.matches[0].text.startsWith('Refactor the typography'), 'should display matching line rather than prompt start');
    assert.deepEqual(brownState.matches[0].marks, ['brown']);
    assert.equal(brownState.matches[1].id, 'q-4');
    assert.ok(brownState.matches[1].text.includes('warm brown tint'));
    assert.deepEqual(brownState.dimmed, ['q-1', 'q-3', 'q-5']);

    // Capture tightly cropped screenshot of the queue with active search highlighting.
    const clip = await page.evaluate(() => {
      const r = document.querySelector('.turn-queue-strip').getBoundingClientRect();
      return {
        x: Math.max(0, Math.floor(r.left - 8)),
        y: Math.max(0, Math.floor(r.top - 8)),
        width: Math.min(760, Math.ceil(r.width + 16)),
        height: Math.min(760, Math.ceil(r.height + 16)),
      };
    });
    await page.screenshot({ path: path.join(outDir, `queue-search-${theme}.png`), clip });

    // 4. Pressing Enter steps to the 2nd match.
    await page.locator('.turn-queue-search-input').press('Enter');
    assert.equal(await page.locator('.turn-queue-search-count').textContent(), '2 of 2');
    assert.equal(await page.locator('.turn-queue-item.is-search-current').getAttribute('data-id'), 'q-4');

    // 5. Searching an image filename highlights that queued prompt & its photo badge.
    await page.locator('.turn-queue-search-input').fill('hero-card.png');
    assert.equal(await page.locator('.turn-queue-search-count').textContent(), '1 of 1');
    const imgMatch = await page.evaluate(() => {
      const r = document.querySelector('.turn-queue-item.is-search-match');
      return {
        id: r?.dataset.id,
        tag: r?.querySelector('.turn-queue-match-tag')?.textContent,
        mark: r?.querySelector('.turn-queue-match-tag mark')?.textContent,
        badgeHit: Boolean(r?.querySelector('.turn-queue-attach-part.is-photo.is-search-hit')),
      };
    });
    assert.deepEqual(imgMatch, { id: 'q-2', tag: 'hero-card.png', mark: 'hero-card.png', badgeHit: true });

    // 6. Searching a non-image file name also highlights that queued prompt & its file badge.
    await page.locator('.turn-queue-search-input').fill('budget-spec');
    assert.equal(await page.locator('.turn-queue-search-count').textContent(), '1 of 1');
    assert.equal(await page.locator('.turn-queue-item.is-search-match').getAttribute('data-id'), 'q-3');
    assert.equal(await page.locator('.turn-queue-item[data-id="q-3"] .turn-queue-attach-part.is-other.is-search-hit').count(), 1);

    // 7. Escape closes search and restores original prompt text.
    await page.locator('.turn-queue-search-input').press('Escape');
    assert.equal(await page.locator('.turn-queue-search').isVisible(), false);
    assert.equal(await page.locator('.queue-search-btn').isVisible(), true, 'the button comes back');
    assert.equal(await page.locator('.turn-queue-item.is-search-match').count(), 0);
    assert.equal(await page.locator('.turn-queue-item.is-search-dim').count(), 0);
    assert.ok((await page.locator('.turn-queue-item[data-id="q-2"] .turn-queue-text').textContent()).startsWith('Refactor the typography'));

    // 8. An empty pill folds back into the button when focus leaves it.
    await page.locator('.queue-search-btn').click();
    await page.locator('.turn-queue-search-input').waitFor({ state: 'visible' });
    await page.locator('.turn-queue-item').nth(2).click({ position: { x: 4, y: 4 } });
    await page.waitForTimeout(80);
    assert.equal(await page.locator('.turn-queue-search').isVisible(), false);

    assert.deepEqual(errors, [], `unexpected page errors in ${theme}: ${errors.join('; ')}`);
    await page.close();
  }
  console.log('queue-search.mjs passed');
} finally {
  await browser.close();
}
