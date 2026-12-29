import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve(fileURLToPath(new URL('../out/ui-review/composer-squircle', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

async function screenshotComposer(page, name, pad = 16) {
  const box = await page.evaluate(() => {
    const row = document.querySelector('.compose-row');
    const r = row.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  const clip = {
    x: Math.max(0, Math.floor(box.x - pad)),
    y: Math.max(0, Math.floor(box.y - pad)),
    width: Math.ceil(box.w + pad * 2),
    height: Math.ceil(box.h + pad * 2),
  };
  await page.screenshot({ path: path.join(outDir, `${name}.png`), clip });
  // Tight bottom-left corner crop (56x56 CSS px = 112x112 real px at 2x)
  const blClip = {
    x: Math.max(0, Math.floor(box.x - 10)),
    y: Math.max(0, Math.floor(box.y + box.h - 46)),
    width: 56,
    height: 56,
  };
  await page.screenshot({ path: path.join(outDir, `${name}-bl.png`), clip: blClip });
  // Tight bottom-right corner crop
  const brClip = {
    x: Math.max(0, Math.floor(box.x + box.w - 46)),
    y: Math.max(0, Math.floor(box.y + box.h - 46)),
    width: 56,
    height: 56,
  };
  await page.screenshot({ path: path.join(outDir, `${name}-br.png`), clip: brClip });
}

async function assertSquircleAlignment(page, label) {
  const info = await page.evaluate(() => {
    const composer = document.querySelector('.composer');
    const slab = document.querySelector('.island-glass.is-css-slab');
    const frost = slab?.querySelector('.ig-frost');
    const cRect = composer.getBoundingClientRect();
    const sRect = slab.getBoundingClientRect();
    const cCs = getComputedStyle(composer);
    const sCs = getComputedStyle(slab);
    const fCs = frost ? getComputedStyle(frost) : null;
    const afterCs = getComputedStyle(composer, '::after');
    return {
      composerCorner: (cCs as any).cornerShape,
      composerRadius: cCs.borderBottomLeftRadius,
      slabCorner: (sCs as any).cornerShape,
      slabRadius: sCs.borderBottomLeftRadius,
      frostCorner: fCs ? (fCs as any).cornerShape : null,
      afterCorner: (afterCs as any).cornerShape,
      afterRadius: afterCs.borderBottomLeftRadius,
      afterTop: afterCs.top,
      afterLeft: afterCs.left,
      dxLeft: Math.abs(cRect.left - sRect.left),
      dxRight: Math.abs(cRect.right - sRect.right),
      dyBottom: Math.abs(cRect.bottom - sRect.bottom),
      isRefracted: slab.classList.contains('is-refracted'),
      hasLgIsland: document.body.classList.contains('lg-island'),
    };
  });
  assert.equal(info.hasLgIsland, true, `${label}: body.lg-island active`);
  const isSquircle = /^(squircle|superellipse\(1\.6\))$/;
  assert.match(String(info.composerCorner), isSquircle, `${label}: composer corner-shape`);
  assert.match(String(info.slabCorner), isSquircle, `${label}: slab corner-shape`);
  assert.match(String(info.frostCorner), isSquircle, `${label}: frost corner-shape`);
  assert.equal(info.composerRadius, info.slabRadius, `${label}: matching bottom-left border-radius`);
  assert.ok(info.dxLeft <= 0.5, `${label}: left edge aligned (${info.dxLeft})`);
  assert.ok(info.dxRight <= 0.5, `${label}: right edge aligned (${info.dxRight})`);
  assert.ok(info.dyBottom <= 0.5, `${label}: bottom edge aligned (${info.dyBottom})`);
  return info;
}

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const [glassRendering, suffix] of [['lightweight', ''], ['refractive', '-refractive']] as const) {
    for (const theme of ['dark', 'light'] as const) {
      if (glassRendering === 'refractive' && theme === 'light') continue; // cover dark refractive + dark/light lightweight
      const { page, problems } = await openChat(browser, {
        width: 560,
        height: 420,
        sidebar: false,
        scale: 2,
        realTime: true,
        glassRendering,
      });
      if (glassRendering === 'refractive') {
        await page.addInitScript(() => {
          Object.defineProperty(window, 'CLANKER_GLASS_RENDERING', { get: () => 'refractive', set: () => {}, configurable: true });
        });
        await page.goto('http://127.0.0.1/');
        await page.locator('#stopBtn').waitFor({ state: 'attached' });
        await page.waitForFunction(() => !document.body.inert && !document.documentElement.hasAttribute('data-ui-loading'));
      }
      if (theme === 'light') {
        await page.evaluate(() => {
          document.body.classList.remove('vscode-dark');
          document.body.classList.add('vscode-light');
        });
      }
      const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
      await send({
        type: 'chatLoaded',
        chat: {
          id: `sq-${theme}${suffix}`,
          modelId: 'gemini:gemini-4-neon-high',
          messages: [
            { role: 'user', text: 'Check the composer squircle corners across all modes.' },
            { role: 'assistant', agent: 'gemini', text: 'The glass slab, dictation ring, and scheduled ring should all share the exact same squircle contour.' },
          ],
        },
      });
      await page.waitForTimeout(350);

      // 1. Dictating mode (live red ring)
      await send({ type: 'micState', state: 'recording', target: true });
      await page.waitForTimeout(320);
      for (const lvl of [0.35, 0.72, 0.58, 0.85]) {
        await send({ type: 'micVolume', level: 0.75, displayLevel: lvl });
        await page.waitForTimeout(40);
      }
      if (glassRendering === 'refractive') {
        await page.waitForTimeout(600);
      } else {
        await page.waitForTimeout(250);
      }
      const dictInfo = await assertSquircleAlignment(page, `dictating-${theme}${suffix}`);
      assert.match(String(dictInfo.afterCorner), /^(squircle|superellipse\(1\.6\))$/, 'dictation ring corner-shape');
      assert.equal(dictInfo.afterLeft, '-1px', 'dictation ring aligned to border-box');
      if (glassRendering === 'refractive') {
        const refDiag = await page.evaluate(() => ({
          mode: (window as any).CLANKER_GLASS_RENDERING,
          body: document.body.className,
          slab: document.querySelector('.island-glass.is-css-slab')?.className,
          rimCount: document.querySelectorAll('.island-glass.is-css-slab .ig-rim').length,
        }));
        console.log('refractive check:', refDiag);
        assert.equal(refDiag.mode, 'refractive', 'refractive mode active');
        assert.equal(dictInfo.isRefracted, true, 'refractive mode settled');
        assert.ok(refDiag.rimCount > 0, 'refractive rim elements mounted');
      }
      await screenshotComposer(page, `dictating-${theme}${suffix}`);

      // Exit dictation
      await send({ type: 'micState', state: 'idle' });
      await page.waitForTimeout(250);

      // 2. Scheduled mode (cyan ring)
      await page.evaluate(() => {
        const composer = document.querySelector('.composer');
        composer.classList.add('is-scheduled');
      });
      await page.waitForTimeout(250);
      await assertSquircleAlignment(page, `scheduled-${theme}${suffix}`);
      await screenshotComposer(page, `scheduled-${theme}${suffix}`);

      // 3. Buds stacked above (queued prompt) + scheduled AND dictating (dark lightweight)
      if (theme === 'dark' && glassRendering === 'lightweight') {
        const chatId = `sq-${theme}${suffix}`;
        const now = Date.now();
        await send({
          type: 'schedulerQueue',
          queue: [
            { id: 'q1', chatId, model: 'gemini', modelId: 'gemini:gemini-4-neon-high', prompt: 'Follow up once this finishes', status: 'pending', dispatchTrigger: 'time', notBefore: new Date(now + 600_000).toISOString(), attachments: [] },
          ],
        });
        await page.waitForSelector('.turn-queue-item', { state: 'visible', timeout: 3000 });
        await page.waitForTimeout(450);
        await assertSquircleAlignment(page, 'scheduled-buds-dark');
        await screenshotComposer(page, 'scheduled-buds-dark');

        // Now switch to dictating with the queue bud still stacked above
        await page.evaluate(() => document.querySelector('.composer').classList.remove('is-scheduled'));
        await send({ type: 'micState', state: 'recording', target: true });
        await page.waitForTimeout(320);
        await send({ type: 'micVolume', level: 0.8, displayLevel: 0.8 });
        await page.waitForTimeout(250);
        await assertSquircleAlignment(page, 'dictating-buds-dark');
        await screenshotComposer(page, 'dictating-buds-dark');

        // Clear dictation and open model menu to check upper slab squircle alignment
        await send({ type: 'micState', state: 'idle' });
        await page.waitForTimeout(200);
        await page.locator('#modelPill').click();
        await page.waitForTimeout(400);
        await screenshotComposer(page, 'menu-open-dark');
      }

      assert.deepEqual(problems, [], `no console/page errors for ${theme}${suffix}`);
      await page.close();
    }
  }
  console.log('composer-squircle-ui: PASS');
} finally {
  await browser.close();
}
