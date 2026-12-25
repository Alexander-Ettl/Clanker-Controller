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
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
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

  await page.goto(`${origin}/atlas/#context`);
  await page.locator('#page-context[data-context-ready="1"]').waitFor();
  assert.equal(await page.locator('[data-page="context"]').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#contextKpis .ctx-kpi').count(), 5);
  assert.equal(await page.locator('#ctxSecPrompts tbody tr').count(), 7);
  assert.equal(await page.locator('#ctxSecMcp tbody tr').count(), 10);
  assert.ok((await page.locator('#ctxSecSkills tbody tr').count()) >= 12);
  assert.equal(await page.locator('#ctxSecPlan .ctx-plan-card').count(), 5);

  // Interactive turns slider updates simulated savings.
  const beforeSaved = await page.locator('#ctxSimSaved').textContent();
  await page.locator('#ctxTurnsSlider').fill('40');
  await page.locator('#ctxTurnsSlider').dispatchEvent('input');
  const afterSaved = await page.locator('#ctxSimSaved').textContent();
  assert.notEqual(beforeSaved, afterSaved, 'changing turns slider should update cumulative savings');
  await page.locator('#ctxTurnsSlider').fill('20');
  await page.locator('#ctxTurnsSlider').dispatchEvent('input');

  // Left-rail section filters hide/show cleanly.
  await page.locator('#contextList [data-ctx-view="skills"]').click();
  assert.equal(await page.locator('#ctxSecSkills').isVisible(), true);
  assert.equal(await page.locator('#ctxSecMcp').isVisible(), false);
  if (out) {
    await fs.mkdir(out, { recursive: true });
    await page.screenshot({ path: path.join(out, 'context-skills-dark.png') });
  }
  await page.locator('#contextList [data-ctx-view="all"]').click();
  assert.equal(await page.locator('#ctxSecPrompts').isVisible(), true);

  // Verbatim disclosure expands real text.
  const firstDetails = page.locator('#ctxSecPrompts details').first();
  await firstDetails.locator('summary').click();
  assert.ok(((await firstDetails.locator('pre').textContent()) || '').includes('Clanker Controller'));
  await firstDetails.locator('summary').click();

  if (out) {
    await page.locator('#contextDoc').evaluate((e) => { e.scrollTop = 0; });
    await page.screenshot({ path: path.join(out, 'context-dark.png') });
    await page.locator('[data-theme="paper"]').click();
    await page.waitForTimeout(80);
    await page.screenshot({ path: path.join(out, 'context-light.png') });
    await page.locator('[data-theme="ink"]').click();
  }

  // Mobile layout check (no horizontal overflow).
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(80);
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'Context page must not overflow horizontally at 390px',
  );

  assert.deepEqual(errors, [], `Unexpected browser errors: ${errors.join('; ')}`);
  assert.deepEqual([...new Set(network)], [], 'No external network requests allowed');
  console.log('Atlas Agent Context & Skills page passed (7 injections, 10 MCP tools, 12 skill files, dark/light/mobile).');
} finally {
  await browser?.close();
  server?.close();
}
