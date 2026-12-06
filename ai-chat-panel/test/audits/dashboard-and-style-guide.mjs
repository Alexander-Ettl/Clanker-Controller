import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const outDir = path.join(root, 'out', 'ui-review', 'dev-dashboard');
fs.mkdirSync(outDir, { recursive: true });

const dashboardUrl = process.argv.find((arg) => arg.startsWith('--url='))?.slice('--url='.length);
if (!dashboardUrl) throw new Error('Pass --url=<dashboard URL>.');
const baseUrl = dashboardUrl.replace(/\/$/, '');

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const errors = [];
  const failedAssets = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('response', (res) => {
    if (res.status() >= 400 && !res.url().includes('/favicon.ico')) {
      failedAssets.push(`${res.status()} ${res.url()}`);
    }
  });

  const assertNoOverflow = async (label) => {
    const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    assert.ok(m.sw <= m.iw + 1, `${label} overflow: ${m.sw} > ${m.iw}`);
  };

  // 1. Bare Dev Dashboard at /
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await assertNoOverflow('dashboard-desktop');
  assert.match(await page.locator('h1').textContent(), /Development dashboard/i);
  await page.screenshot({ path: path.join(outDir, '01-dashboard-ink.png') });
  await page.locator('button[data-theme="paper"]').click();
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(outDir, '02-dashboard-paper.png') });
  await page.locator('button[data-theme="ink"]').click();

  // 2. Atlas redirect + v0.2 vs v0.3 Style Guide
  await page.goto(`${baseUrl}/atlas`, { waitUntil: 'networkidle' });
  assert.ok(page.url().includes('/atlas/'), 'redirected /atlas -> /atlas/');
  await page.locator('button[data-page="style"]').click();
  await page.locator('#v02ColorRows tr').first().waitFor({ state: 'visible' });
  assert.ok(await page.locator('#v02ColorRows tr').count() >= 18, 'v0.2 color tokens rendered');
  assert.ok(await page.locator('#colorRows tr').count() >= 15, 'v0.3 color tokens rendered');
  assert.equal(await page.locator('#componentSpecs .spec-card').count(), 5, '5 component comparison cards rendered');
  await assertNoOverflow('style-guide-desktop');
  await page.screenshot({ path: path.join(outDir, '03-style-guide-both-ink.png') });

  // Toggle interactive v0.2 switch & filter versions
  const sw = page.frameLocator('[data-v02-part="controls"]').getByRole('switch', { name: 'Auto-continue' });
  assert.equal(await sw.getAttribute('aria-checked'), 'true');
  await sw.click();
  assert.equal(await sw.getAttribute('aria-checked'), 'false');
  await page.locator('button[data-style-ver="v02"]').click();
  assert.equal(await page.locator('[data-ver="v03"]').first().isVisible(), false, 'v0.2 filter hides v0.3 columns');
  await page.locator('button[data-style-ver="both"]').click();
  await page.locator('button[data-theme="paper"]').click();
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(outDir, '04-style-guide-both-paper.png') });

  // Scroll to Colors table and capture
  await page.locator('button[data-theme="ink"]').click();
  await page.locator('button[data-jump="colors"]').click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(outDir, '05-style-guide-colors.png') });

  // 3. Presentation redirect + load
  await page.goto(`${baseUrl}/presentation`, { waitUntil: 'networkidle' });
  assert.ok(page.url().includes('/presentation/'), 'redirected /presentation -> /presentation/');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(outDir, '06-presentation.png') });

  // 4. Narrow 390x844 check on Dashboard + Style Guide
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' });
  await assertNoOverflow('dashboard-mobile');
  await page.screenshot({ path: path.join(outDir, '07-dashboard-mobile.png') });

  await page.goto(`${baseUrl}/atlas/#style`, { waitUntil: 'networkidle' });
  await page.locator('#componentSpecs .spec-card').first().waitFor({ state: 'visible' });
  await assertNoOverflow('style-guide-mobile');
  await page.screenshot({ path: path.join(outDir, '08-style-guide-mobile.png') });

  assert.deepEqual(failedAssets, [], `Failed HTTP assets: ${failedAssets.join('; ')}`);
  assert.deepEqual(errors, [], `Browser errors: ${errors.join('; ')}`);
  console.log(`dashboard-and-style-guide: PASS (${baseUrl})`);
} finally {
  await browser.close();
}
