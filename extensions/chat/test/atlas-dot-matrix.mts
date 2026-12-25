import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { startAtlasServer } from './atlas-test-server.mts';

const server = process.argv[2] ? null : await startAtlasServer();
const origin = process.argv[2] || server!.origin;
const out = process.env.ATLAS_EVIDENCE_OUT;

let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--disable-dev-shm-usage', '--disable-gpu'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors: string[] = [];
  const network: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) {
      network.push(url.origin);
      return route.abort();
    }
    return route.continue();
  });

  await page.goto(`${origin}/atlas/#dot-matrix`);
  await page.locator('#page-dot-matrix[data-dot-matrix-ready="1"]').waitFor();
  assert.equal(await page.locator('#page-dot-matrix').isVisible(), true);
  assert.equal(await page.locator('[data-page="dot-matrix"]').getAttribute('aria-selected'), 'true');

  // All 44 glyphs × 3 families = 132 variations rendered with non-empty SVGs.
  const cardCount = await page.locator('#dmSections .dm-card').count();
  assert.equal(cardCount, 44, `expected 44 glyphs, got ${cardCount}`);
  assert.equal(await page.locator('#dmSections .dm-cell').count(), 132, 'expected 44 × 3 family cells');
  assert.equal(await page.locator('#dmWbCols .dm-wb-col:visible').count(), 3, 'workbench shows all 3 families');
  const populatedSvgs = await page.locator('#dmSections .dm-cell svg').evaluateAll(
    (svgs) => svgs.every((s) => s.querySelectorAll('circle').length >= 3),
  );
  assert.equal(populatedSvgs, true, 'every glyph SVG across all 3 families must render dots');

  // Click a glyph card -> updates workbench.
  await page.locator('#dmSections .dm-card[data-glyph-id="fea"]').click();
  assert.equal(await page.locator('#dmWbKey').textContent(), 'fea');
  assert.equal(await page.locator('#dmWbName').textContent(), 'Strength / FEA Stress');

  // Next / Prev buttons step through glyphs.
  await page.locator('#dmWbNext').click();
  assert.equal(await page.locator('#dmWbKey').textContent(), 'pcb');
  await page.locator('#dmWbPrev').click();
  assert.equal(await page.locator('#dmWbKey').textContent(), 'fea');

  // Filter by scope (Shipped live = 13) and category.
  await page.locator('#dotMatrixList [data-dm-scope="shipped"]').click();
  assert.equal(await page.locator('#dmSections .dm-card').count(), 13, '13 shipped live glyphs');
  await page.locator('#dotMatrixList [data-dm-scope="proposed"]').click();
  assert.equal(await page.locator('#dmSections .dm-card').count(), 31, '31 proposed glyphs');
  await page.locator('#dotMatrixList [data-dm-scope="all"]').click();
  assert.equal(await page.locator('#dmSections .dm-card').count(), 44);

  // Filter by family focus.
  await page.locator('#dotMatrixList [data-dm-family="kinetic"]').click();
  assert.equal(await page.locator('#dmWbCols .dm-wb-col:visible').count(), 1);
  assert.equal(await page.locator('#dmSections .dm-cell').count(), 44);
  await page.locator('#dotMatrixList [data-dm-family="all"]').click();
  assert.equal(await page.locator('#dmWbCols .dm-wb-col:visible').count(), 3);

  // Search filter.
  await page.locator('#dmSearch').fill('quota');
  assert.equal(await page.locator('#dmSections .dm-card').count(), 1);
  assert.equal(await page.locator('#dmSections .dm-card').first().getAttribute('data-glyph-id'), 'quota');
  await page.locator('#dmSearch').fill('');
  assert.equal(await page.locator('#dmSections .dm-card').count(), 44);

  // Controls: speed, size, backplate, reduced motion.
  await page.locator('#dmSpeedSeg [data-speed="0.35"]').click();
  assert.equal(await page.locator('#dmSpeedSeg [data-speed="0.35"]').getAttribute('aria-selected'), 'true');
  await page.locator('#dmSizeSeg [data-size="20"]').click();
  assert.equal(await page.locator('#dotMatrixDoc').evaluate((e) => getComputedStyle(e).getPropertyValue('--dm-1x').trim()), '20px');
  await page.locator('#dmSizeSeg [data-size="16"]').click();
  await page.locator('#dmBackplateBtn').click();
  assert.equal(await page.locator('#dmBackplateBtn').getAttribute('aria-pressed'), 'false');
  await page.locator('#dmBackplateBtn').click();
  await page.locator('#dmReducedBtn').click();
  assert.equal(await page.locator('#dmReducedBtn').getAttribute('aria-pressed'), 'true');
  await page.locator('#dmReducedBtn').click();
  await page.locator('#dmSpeedSeg [data-speed="1"]').click();

  // Select a recognizable glyph and pause briefly for deterministic evidence captures.
  await page.locator('#dmSections .dm-card[data-glyph-id="search"]').click();
  await page.waitForTimeout(200);

  if (out) {
    await fs.mkdir(out, { recursive: true });
    await page.locator('#dmSpeedSeg [data-speed="0"]').click();
    await page.waitForTimeout(60);
    await page.screenshot({ path: path.join(out, 'page-dark.png') });
    const sections = page.locator('#dmSections .dm-section');
    const secCount = await sections.count();
    for (let i = 0; i < secCount; i++) {
      await sections.nth(i).scrollIntoViewIfNeeded();
      await page.waitForTimeout(60);
      await sections.nth(i).screenshot({ path: path.join(out, `section-${i + 1}-dark.png`) });
    }
    await page.locator('#dotMatrixDoc').evaluate((e) => { e.scrollTop = 0; });
    await page.locator('[data-theme="paper"]').click();
    await page.waitForTimeout(100);
    await page.screenshot({ path: path.join(out, 'page-light.png') });
    await page.locator('[data-theme="ink"]').click();
    await page.locator('#dmSpeedSeg [data-speed="1"]').click();
    await page.waitForTimeout(80);
  }

  // Mobile layout check (no horizontal overflow).
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(120);
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'Dot matrix page must not overflow horizontally at 390px',
  );
  await page.setViewportSize({ width: 1440, height: 960 });

  // Jump from Dot Matrix page into the Component Map's Dot matrix families cluster.
  await page.locator('#openDotMatrixInMap').click();
  await page.locator('#page-style').waitFor({ state: 'visible' });
  assert.deepEqual(errors, [], `Unexpected browser errors on Dot Matrix page: ${errors.join('; ')}`);
  await browser.close();

  // Verify Component Map families in a fresh browser instance so Chromium starts with a clean heap.
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--disable-dev-shm-usage', '--disable-gpu'],
  });
  const mapPage = await browser.newPage({ viewport: { width: 1120, height: 740 }, reducedMotion: 'reduce' });
  mapPage.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  mapPage.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  await mapPage.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== origin) {
      network.push(url.origin);
      return route.abort();
    }
    return route.continue();
  });
  await mapPage.goto(`${origin}/atlas/#style`);
  const map = mapPage.locator('#componentMap');
  const familyIds = [
    'dot-matrix-current-core',
    'dot-matrix-current-extended',
    'dot-matrix-static-core',
    'dot-matrix-static-extended',
    'dot-matrix-kinetic-core',
    'dot-matrix-kinetic-extended',
  ];
  const chooser = map.locator('select.map-jump-select');
  await chooser.waitFor();
  for (const id of familyIds) {
    await chooser.selectOption(`specimen:${id}`);
    await mapPage.waitForFunction(
      (sid) => document.querySelector(`[data-specimen="${sid}"] .map-sample`)?.getAttribute('data-preview') === 'ready',
      id,
      { timeout: 15000 },
    );
    const frame = map.locator(`[data-specimen="${id}"] iframe`).contentFrame();
    const cellCount = await frame.locator(`[data-atlas-panel="${id}"] .atlas-dm-cell`).count();
    const expected = id.endsWith('-core') ? 13 : 31;
    assert.equal(cellCount, expected, `${id} should render ${expected} glyph cells, got ${cellCount}`);
  }
  await chooser.selectOption('cluster:dot-matrix');
  await mapPage.waitForTimeout(350);
  if (out) {
    await map.scrollIntoViewIfNeeded();
    await map.screenshot({ path: path.join(out, 'component-map-families-dark.png'), animations: 'disabled' });
  }

  assert.deepEqual(errors, [], `Unexpected browser errors: ${errors.join('; ')}`);
  assert.deepEqual([...new Set(network)], [], 'No external network requests allowed');
  console.log('Atlas Dot Matrix lab + Component Map families passed (44 glyphs × 3 families, dark/light/mobile, Uniform 1–6).');
} finally {
  await browser?.close();
  server?.close();
}
