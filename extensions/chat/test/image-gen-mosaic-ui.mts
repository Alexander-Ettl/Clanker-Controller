// Verifies the live image-generation mosaic: borderless fuzzy edges, bare timer (no "Generating" pill),
// shared-field mosaic continuity across multiple simultaneous tiles, and dark/light rendering.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = process.env.UI_REVIEW_OUT || '';
if (out) fs.mkdirSync(out, { recursive: true });

async function renderGrid(browser: any, { width, height, theme = 'dark', count = 4 }: { width: number; height: number; theme?: 'dark' | 'light'; count?: number }) {
  const { page, problems } = await openChat(browser, { width, height, scale: 2, realTime: true });
  if (theme === 'light') {
    await page.evaluate(() => {
      document.body.classList.remove('vscode-dark');
      document.body.classList.add('vscode-light');
      document.documentElement.style.colorScheme = 'light';
    });
  }
  const send = (data: Record<string, unknown>) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

  await send({ type: 'userMessage', text: 'Generate visual concepts.' });
  await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini Neon High' });

  for (let i = 1; i <= count; i++) {
    await send({
      type: 'tool_start',
      toolId: `img-gen-${i}`,
      name: 'generate_image',
      imageGen: true,
      agent: 'gemini',
      command: `Concept ${i}`,
    });
  }

  // Wait for masonry layout + live mosaic animation frames.
  await page.waitForTimeout(300);

  // Set realistic elapsed timers (42s, 41s, 41s, 41s) for visual fidelity without sleeping 42s.
  await page.evaluate(() => {
    const times = ['42s', '41s', '41s', '41s'];
    document.querySelectorAll('.chat-image-gen-time').forEach((el, idx) => {
      el.textContent = times[idx] || '41s';
    });
  });
  await page.waitForTimeout(160);

  const metrics = await page.evaluate(() => {
    const cards = [...document.querySelectorAll<HTMLElement>('.chat-image-card.is-generating')];
    const pillCount = document.querySelectorAll('.chat-image-gen-pill').length;
    const statusTexts = [...document.querySelectorAll('.chat-image-gen-status')].map((el) => el.textContent?.trim() || '');
    const timeTexts = [...document.querySelectorAll('.chat-image-gen-time')].map((el) => el.textContent?.trim() || '');
    const tileSamples = cards.map((card) => {
      const cs = getComputedStyle(card);
      const canvas = card.querySelector<HTMLCanvasElement>('.chat-image-gen-field')!;
      const ctx = canvas.getContext('2d')!;
      const w = canvas.width;
      const h = canvas.height;
      const center = [...ctx.getImageData(Math.floor(w / 2), Math.floor(h / 2), 1, 1).data];
      const corner = [...ctx.getImageData(0, 0, 1, 1).data];
      const edgeMid = [...ctx.getImageData(Math.floor(w / 2), 0, 1, 1).data];
      // Sample 6 interior points to fingerprint each tile's unique slice of the mosaic.
      const sig = [0.25, 0.5, 0.75].flatMap((fx) => [0.35, 0.65].map((fy) => {
        const d = ctx.getImageData(Math.floor(w * fx), Math.floor(h * fy), 1, 1).data;
        return `${d[0]},${d[1]},${d[2]}`;
      })).join('|');
      return {
        borderColor: cs.borderTopColor,
        backgroundColor: cs.backgroundColor,
        boxShadow: cs.boxShadow,
        w,
        h,
        center,
        corner,
        edgeMid,
        sig,
      };
    });
    return { count: cards.length, pillCount, statusTexts, timeTexts, tileSamples };
  });

  assert.equal(metrics.count, count, `expected ${count} generating cards`);
  assert.equal(metrics.pillCount, 0, 'no Generating pill chrome');
  assert.ok(metrics.statusTexts.every((s) => s === ''), 'no visible Generating status text while running');
  assert.ok(metrics.timeTexts.every((t) => /^\d+s$/.test(t)), 'bare timer shown on every tile');

  for (const tile of metrics.tileSamples) {
    assert.equal(tile.borderColor, 'rgba(0, 0, 0, 0)', 'generating tile has no hard border');
    assert.equal(tile.backgroundColor, 'rgba(0, 0, 0, 0)', 'generating tile has transparent card background');
    assert.equal(tile.boxShadow, 'none', 'generating tile has no rectangular box shadow');
    assert.ok(tile.center[3] > 15, `center pixel is painted (alpha=${tile.center[3]})`);
    assert.equal(tile.corner[3], 0, 'outer corner pixel is fully feathered transparent');
    assert.ok(tile.edgeMid[3] < 40, `outer top edge is softly feathered (alpha=${tile.edgeMid[3]})`);
  }

  if (count > 1) {
    const uniqueSigs = new Set(metrics.tileSamples.map((t) => t.sig));
    assert.equal(uniqueSigs.size, count, 'every tile shows a distinct slice of the shared mosaic picture (no clones)');
  }

  let shotPath = '';
  if (out) {
    const grid = page.locator('.chat-image-grid.is-live-imagegen');
    const box = (await grid.boundingBox())!;
    shotPath = path.join(out, `mosaic-${count}up-${theme}.png`);
    await page.screenshot({
      path: shotPath,
      clip: {
        x: Math.max(0, box.x - 16),
        y: Math.max(0, box.y - 16),
        width: Math.min(width - Math.max(0, box.x - 16), box.width + 32),
        height: Math.min(height - Math.max(0, box.y - 16), box.height + 32),
      },
    });
  }

  assert.deepEqual(problems, [], `no console/page errors (${theme} ${count}-up)`);
  await page.close();
  return shotPath;
}

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  await renderGrid(browser, { width: 1120, height: 520, theme: 'dark', count: 4 });
  await renderGrid(browser, { width: 1120, height: 520, theme: 'light', count: 4 });
  await renderGrid(browser, { width: 640, height: 520, theme: 'dark', count: 1 });
  console.log('image-gen-mosaic-ui: PASS');
} finally {
  await browser.close();
}
