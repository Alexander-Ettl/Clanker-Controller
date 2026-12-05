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
const outDir = fileURLToPath(new URL('../../out/ui-review/gemini-pill/', import.meta.url));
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

const nowSec = Date.now() / 1000;
const q = (remaining, minutes, resetSec) => ({ remaining, used: 100 - remaining, windowMinutes: minutes, resetsAt: nowSec + resetSec });

const browser = await chromium.launch({ headless: true });
try {
  for (const cfg of [
    { name: 'two-pool-light', theme: 'light', width: 640, height: 760, withArgon: false },
    { name: 'two-pool-dark', theme: 'dark', width: 640, height: 760, withArgon: false },
    { name: 'three-pool-light', theme: 'light', width: 780, height: 760, withArgon: true },
    { name: 'narrow-two-pool-light', theme: 'light', width: 460, height: 760, withArgon: false },
  ]) {
    const page = await browser.newPage({ viewport: { width: cfg.width, height: cfg.height }, deviceScaleFactor: 2 });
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
      window.sent = [];
      window.acquireVsCodeApi = () => ({ postMessage(m) { window.sent.push(m); }, getState: () => ({}), setState() {} });
    });
    await page.goto(origin);
    await page.locator('#stopBtn').waitFor({ state: 'attached' });
    await page.evaluate((t) => {
      document.body.classList.toggle('vscode-light', t === 'light');
      document.body.classList.toggle('vscode-dark', t === 'dark');
    }, cfg.theme);
    await page.evaluate(({ quotas }) => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'quotas', quotas } }));
    }, {
      quotas: {
        claude: { fiveHour: q(82, 300, 7200), sevenDay: q(88, 10080, 250000) },
        codex: { fiveHour: q(100, 300, 10800), sevenDay: q(94, 10080, 320000) },
        gemini: { ...q(34, 300, 780), secondary: q(34, 10080, 550800) },
        antigravityClaudeGpt: { ...q(0, 300, 489600), secondary: q(0, 10080, 489600) },
        ...(cfg.withArgon ? { antigravityArgon: q(100, 10080, 610000) } : {}),
      },
    });
    await page.waitForTimeout(250);

    await page.locator('.model-card-gemini .ring').hover();
    await page.waitForTimeout(550);

    const check = await page.evaluate(() => {
      const card = document.querySelector('.model-card-gemini');
      const pill = card.querySelector('.ring-pill');
      const pr = pill.getBoundingClientRect();
      const logo = card.querySelector('.ring-logo .agent-logo').getBoundingClientRect();
      const burn = card.querySelector('.ring-burn');
      const br = getComputedStyle(burn).display !== 'none' ? burn.getBoundingClientRect() : null;
      const groups = [...card.querySelectorAll('.ring-rows')].filter((g) => !g.hidden && getComputedStyle(g).display !== 'none');
      const groupRects = groups.map((g) => g.getBoundingClientRect());
      const names = groups.map((g) => g.querySelector('.ring-group-name').getBoundingClientRect());
      const rows = groups.flatMap((g) => [...g.querySelectorAll('.ring-row')].filter((r) => !r.hidden).map((r) => ({
        rect: r.getBoundingClientRect(),
        barW: r.querySelector('.ring-bar').getBoundingClientRect().width,
      })));
      const splitOpacity = parseFloat(getComputedStyle(card.querySelector('.model-card-split')).opacity);
      return { pr, logo, br, groupRects, names, rows, splitOpacity, vw: window.innerWidth, vh: window.innerHeight };
    });

    assert.ok(check.pr.height >= 70, `${cfg.name}: pill expanded to full multi-pool height (${check.pr.height})`);
    assert.ok(check.pr.bottom <= check.vh + 1, `${cfg.name}: pill stays inside viewport bottom (${check.pr.bottom} <= ${check.vh})`);
    assert.ok(check.pr.left >= 0, `${cfg.name}: pill stays inside viewport left (${check.pr.left} >= 0)`);
    assert.equal(check.splitOpacity, 0, `${cfg.name}: caption under ring fades out cleanly while hovered`);
    if (check.br) {
      assert.ok(check.br.top >= check.pr.top + 4 && check.br.bottom <= check.pr.bottom - 4, `${cfg.name}: burn pill stays concentrically inside outer pill`);
      assert.ok(check.br.left >= check.pr.left + 4, `${cfg.name}: burn pill inset cleanly from left edge`);
    }
    for (const [i, gr] of check.groupRects.entries()) {
      assert.ok(gr.top >= check.pr.top + 4 && gr.bottom <= check.pr.bottom - 4, `${cfg.name}: group ${i} stays vertically inside pill (${gr.top}..${gr.bottom} in ${check.pr.top}..${check.pr.bottom})`);
      if (i > 0) {
        assert.ok(Math.abs(gr.top - check.groupRects[0].top) <= 1, `${cfg.name}: group ${i} aligns horizontally with group 0`);
        assert.ok(gr.left >= check.groupRects[i - 1].right - 1, `${cfg.name}: group ${i} sits cleanly to the right of group ${i - 1}`);
      }
      assert.ok(gr.right <= check.logo.left - 6, `${cfg.name}: group ${i} clears the right Gemini logo (${gr.right} <= ${check.logo.left - 6})`);
    }
    for (const [i, nr] of check.names.entries()) {
      assert.ok(nr.height <= 18, `${cfg.name}: group ${i} heading stays on a single line (${nr.height}px)`);
      assert.ok(nr.top >= check.pr.top + 4, `${cfg.name}: group ${i} heading stays inside pill top`);
    }
    for (const [i, row] of check.rows.entries()) {
      assert.ok(row.rect.bottom <= check.pr.bottom - 4, `${cfg.name}: row ${i} stays inside pill bottom`);
      assert.ok(row.barW >= 16, `${cfg.name}: row ${i} progress bar is clearly visible (${row.barW}px)`);
    }

    const clipX = Math.max(0, Math.floor(check.pr.left - 14));
    const clipY = Math.max(0, Math.floor(check.pr.top - 16));
    await page.screenshot({
      path: path.join(outDir, `gemini-pill-${cfg.name}.png`),
      clip: {
        x: clipX,
        y: clipY,
        width: Math.min(cfg.width - clipX, Math.ceil(check.pr.width + 28)),
        height: Math.min(cfg.height - clipY, Math.ceil(check.pr.height + 28)),
      },
    });
    if (cfg.name === 'two-pool-dark' || cfg.name === 'narrow-two-pool-light') {
      const card = page.locator('.model-card-gemini');
      const send = (data) => page.evaluate((message) => window.dispatchEvent(new MessageEvent('message', { data: message })), data);
      const setWeekly = (remaining) => send({ type: 'quotas', quotas: {
        gemini: { ...q(100, 300, 7200), secondary: q(remaining, 10080, 352800) },
        antigravityArgon: q(80, 10080, 352800),
      } });
      await page.mouse.move(10, 10);
      await setWeekly(0);
      const gemini = card.locator('[data-pool="gemini"]');
      assert.equal(await gemini.locator('.split-pct').textContent(), '0');
      assert.equal(await gemini.locator('.split-eta').textContent(), '4d2h');
      assert.equal(await card.locator('.seg-fill').first().evaluate((el) => el.style.visibility), 'hidden');
      assert.equal(await card.locator('[data-pool="argon"] .split-pct').textContent(), '80');
      await send({ type: 'antigravityRing', value: 'gemini' });
      assert.equal(await card.locator('.model-card-5h').textContent(), '0%');
      assert.equal(await card.locator('.model-card-reset').textContent(), '4d 2h');
      assert.equal(await card.locator('.ring-fill').first().evaluate((el) => el.style.visibility), 'hidden');
      assert.match(await card.getAttribute('title'), /100% of the 5h window left.*7d 0% left/);
      assert.equal(await card.locator('.ring-row-pct').first().textContent(), '100%');
      assert.equal(await card.locator('.ring-burn-val').textContent(), 'Usage is spent');
      await page.waitForTimeout(200);
      await card.screenshot({ path: path.join(outDir, `gemini-weekly-exhausted-${cfg.theme}.png`) });
      await setWeekly(1);
      assert.equal(await card.locator('.model-card-5h').textContent(), '100%');
      assert.equal(await card.locator('.model-card-reset').textContent(), '2h 0m');
      await send({ type: 'quotas', quotas: { gemini: q(42, 10080, 352800) } });
      assert.match(await card.getAttribute('title'), /42% of the week left/);
      assert.equal(await card.locator('.ring-row').first().getAttribute('hidden'), '');
      assert.equal(await card.locator('.ring-row-pct').nth(1).textContent(), '42%');
    }
    assert.deepEqual(errors, [], `${cfg.name}: zero page errors`);
    await page.close();
  }
  console.log('PASS: gemini-usage-pill (all 4 layouts & geometry assertions passed)');
} finally {
  await browser.close();
}
