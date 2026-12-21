import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';
import { startAtlasServer } from './atlas-test-server.mts';

const server = process.argv[2] ? null : await startAtlasServer();
const origin = process.argv[2] || server!.origin;
const out = process.env.ATLAS_SEARCH_SHOT_OUT;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: 2 });

  // Start on Screens tab and test global Ctrl+F shortcut into Component Map search.
  await page.goto(origin + '/atlas/#screens');
  await page.locator('#page-screens').waitFor({ state: 'visible' });
  await page.keyboard.press('Control+f');
  await page.locator('#page-style').waitFor({ state: 'visible' });

  const searchInput = page.locator('#componentMap .map-search-input');
  await searchInput.waitFor({ state: 'visible' });
  assert.equal(await searchInput.evaluate(el => document.activeElement === el), true, 'Ctrl+F must focus map search input');

  // Verify search bar sits in the top-right of the Component Map header.
  const layout = await page.evaluate(() => {
    const tools = document.querySelector('#componentMap .map-tools')!.getBoundingClientRect();
    const search = document.querySelector('#componentMap .map-search')!.getBoundingClientRect();
    return {
      rightGap: Math.abs(tools.right - search.right),
      topDelta: Math.abs(tools.top - search.top),
      onRightHalf: search.left > tools.left + tools.width * 0.45,
    };
  });
  assert.ok(layout.onRightHalf && layout.rightGap <= 20, `search bar should be top-right in header (${JSON.stringify(layout)})`);

  // Type natural-language query using invisible tags.
  const query = 'inline prompts that I sent without interrupting the agent';
  await searchInput.fill(query);
  const options = page.locator('#componentMap .map-search-opt');
  await options.first().waitFor({ state: 'visible' });

  const count = await options.count();
  assert.ok(count >= 2 && count <= 5, `balanced result count expected 2..5, got ${count}`);
  const firstText = await options.nth(0).textContent();
  const secondText = await options.nth(1).textContent();
  assert.match(firstText || '', /Foxtrot 1.*Queued prompt/);
  assert.match(secondText || '', /Foxtrot 2.*Paused queue/);

  if (out) {
    await fs.mkdir(out, { recursive: true });
    const clip = await page.evaluate(() => {
      const m = document.querySelector('#componentMap')!.getBoundingClientRect();
      const menu = document.querySelector('#componentMap .map-search-menu')!.getBoundingClientRect();
      return {
        x: Math.max(0, m.left),
        y: Math.max(0, m.top),
        width: m.width,
        height: Math.min(m.height, Math.ceil(menu.bottom - m.top + 16)),
      };
    });
    await page.screenshot({ path: out + '/popover-dark.png', clip });
  }

  // Measure Enter-to-jump latency (< 100ms).
  const jumpMs = await page.evaluate(async () => {
    const input = document.querySelector<HTMLInputElement>('#componentMap .map-search-input')!;
    const t0 = performance.now();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return performance.now() - t0;
  });
  assert.ok(jumpMs < 100, `jump must complete in <100ms (measured ${jumpMs.toFixed(1)}ms)`);

  // Verify landed card is visible inside viewport and highlighted.
  const landed = await page.evaluate(() => {
    const vp = document.querySelector('#componentMap .map-viewport')!.getBoundingClientRect();
    const card = document.querySelector('#componentMap [data-specimen="queued-turn"]')!;
    const cr = card.getBoundingClientRect();
    const select = document.querySelector<HTMLSelectElement>('#componentMap select')!;
    return {
      selectVal: select.value,
      hasHit: card.classList.contains('is-search-hit'),
      inView: cr.left >= vp.left - 4 && cr.right <= vp.right + 4 && cr.top >= vp.top - 4 && cr.bottom <= vp.bottom + 4,
    };
  });
  assert.equal(landed.selectVal, 'specimen:queued-turn');
  assert.equal(landed.hasHit, true, 'landed card should pulse with is-search-hit');
  assert.equal(landed.inView, true, 'landed card must be inside the map viewport');

  // Wait for native preview inside Foxtrot 1 to settle, then screenshot landed state + light mode popover.
  await page.waitForFunction(
    () => document.querySelector('[data-specimen="queued-turn"] .map-sample')?.getAttribute('data-preview') === 'ready',
    null, { timeout: 10000 },
  );
  if (out) {
    // Re-trigger highlight so screenshot captures the live highlight ring cleanly on the settled card.
    await searchInput.focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(40);
    const cardClip = await page.evaluate(() => {
      const m = document.querySelector('#componentMap')!.getBoundingClientRect();
      return { x: Math.max(0, m.left), y: Math.max(0, m.top), width: m.width, height: Math.min(480, m.height) };
    });
    await page.screenshot({ path: out + '/landed-dark.png', clip: cardClip });

    // Light theme popover check
    await page.locator('[data-theme="paper"]').click();
    await searchInput.focus();
    await searchInput.fill('viewcube xyz triad');
    await options.first().waitFor({ state: 'visible' });
    const lightClip = await page.evaluate(() => {
      const m = document.querySelector('#componentMap')!.getBoundingClientRect();
      const menu = document.querySelector('#componentMap .map-search-menu')!.getBoundingClientRect();
      return {
        x: Math.max(0, m.left),
        y: Math.max(0, m.top),
        width: m.width,
        height: Math.min(m.height, Math.ceil(menu.bottom - m.top + 16)),
      };
    });
    await page.screenshot({ path: out + '/popover-light.png', clip: lightClip });
  }

  // Narrow viewport (390px) overflow check
  await page.setViewportSize({ width: 390, height: 844 });
  await searchInput.fill('waveform pill');
  await options.first().waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no horizontal overflow at 390px');
  console.log(`Atlas search UI passed (jump=${jumpMs.toFixed(1)}ms, count=${count}).`);
} finally {
  await browser?.close();
  server?.close();
}
