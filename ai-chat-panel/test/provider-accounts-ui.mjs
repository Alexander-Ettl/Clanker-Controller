import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve('out/ui-review/provider-accounts');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 900, height: 900 });
  const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  await send({ type: 'openSettings', tab: 'general' });
  await send({
    type: 'fleet',
    models: [],
    pinged: true,
    services: {},
    clis: {
      claude: { path: '/usr/local/bin/claude', version: '2.1.40' },
      codex: { path: '/usr/local/bin/codex', version: '0.114.0' },
      gemini: { path: '/usr/local/bin/agy', version: '1.5.18' },
      copilot: { path: '/usr/local/bin/copilot', version: '0.0.420' },
    },
  });
  await send({
    type: 'cliConnections',
    setupNeeded: false,
    checking: false,
    profiles: {
      codex: { active: 'a1', switching: false, accounts: [{ id: 'default', label: 'Personal' }, { id: 'a1', label: 'Work' }] },
      gemini: { active: 'default', switching: false, accounts: [{ id: 'default', label: 'Default' }, { id: 'g1', label: 'Studio' }] },
      copilot: { active: 'default', switching: false, accounts: [{ id: 'default', label: 'Personal' }] },
    },
    providers: {
      claude: { enabled: true, installed: true, auth: 'connected', note: '' },
      codex: { enabled: true, installed: true, auth: 'connected', note: '' },
      gemini: { enabled: true, installed: true, auth: 'ready', note: '' },
      copilot: { enabled: true, installed: true, auth: 'ready', note: '' },
    },
  });

  assert.equal(await page.locator('.cs-provider[data-agent="claude"] .cs-accounts').count(), 0, 'Claude stays single-account');
  assert.equal(await page.locator('.cs-provider[data-agent="codex"] .cs-accounts').count(), 1);
  assert.equal(await page.locator('.cs-provider[data-agent="gemini"] .cs-accounts').count(), 1);
  assert.equal(await page.locator('.cs-provider[data-agent="copilot"] .cs-accounts').count(), 1);

  await page.locator('[data-role="providers"]').screenshot({ path: path.join(outDir, 'providers-desktop.png') });

  await page.locator('.cs-provider[data-agent="codex"] .cs-accounts button', { hasText: 'Personal' }).click();
  assert.deepEqual(
    await page.evaluate(() => window.sent.findLast((m) => m.type === 'providerAccount')),
    { type: 'providerAccount', agent: 'codex', op: 'use', id: 'default' },
  );

  await page.locator('.cs-provider[data-agent="copilot"] .cs-accounts button', { hasText: '+ Add account' }).click();
  await page.locator('.cs-provider[data-agent="copilot"] .cs-account-form input').fill('Enterprise');
  await page.locator('.cs-provider[data-agent="copilot"] .cs-account-form button[type="submit"]').click();
  assert.deepEqual(
    await page.evaluate(() => window.sent.findLast((m) => m.type === 'providerAccount')),
    { type: 'providerAccount', agent: 'copilot', op: 'add', label: 'Enterprise' },
  );

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.locator('[data-role="providers"]').screenshot({ path: path.join(outDir, 'providers-narrow.png') });

  assert.deepEqual(problems, []);
  console.log('Provider accounts UI: Codex, Antigravity, Copilot account strips and Claude single-account guard passed.');
} finally {
  await browser.close();
}
