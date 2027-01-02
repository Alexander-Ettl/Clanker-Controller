import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const failures of [1, 2]) {
    const { page } = await openChat(browser, { width: 1280, height: 1000, realTime: true });
    let requests = 0;
    // A script that loaded without registering an entry point used to leave only the title and close button.
    await page.route('**/settings.js', route => ++requests <= failures
      ? route.fulfill({ contentType: 'text/javascript', body: '/* interrupted build */' })
      : route.fallback());
    await page.evaluate(() => {
      const post = data => window.dispatchEvent(new MessageEvent('message', { data }));
      post({ type: 'openSettings', tab: 'models' });
      post({ type: 'fleet', models: [], services: {}, clis: { codex: { path: '/bin/codex' } } });
    });
    if (failures === 2) await page.getByRole('button', { name: 'Retry', exact: true }).click({ timeout: 5000 });
    await page.locator('#settingsModal [data-pane="models"]:visible').waitFor({ timeout: 5000 });
    assert.equal(requests, failures + 1);
    assert.equal(await page.locator('#settingsModal .cs-settings-search').count(), 1);
    await page.locator('#settingsModal [data-tab="accounts"]').click();
    await page.locator('[data-inspect="codex"]').click();
    assert.equal(await page.locator('.cs-provider[data-agent="codex"]').isVisible(), true);
    await page.close();
  }
} finally { await browser.close(); }
