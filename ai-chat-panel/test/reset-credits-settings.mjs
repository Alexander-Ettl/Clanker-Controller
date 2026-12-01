import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const out = path.resolve('out/ui-review');
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const width of [320, 900]) {
    const { page, problems } = await openChat(browser, { width, height: 1400 });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'openSettings', tab: 'usage' } })));
    assert.ok(await page.evaluate(() => window.sent.some(message => message.type === 'requestResets')), 'the card asks for the stored resets');
    const now = await page.evaluate(() => Date.now()); // the harness pins the page clock
    const sec = (ms) => Math.floor(ms / 1000);
    const credits = [
      { id: 'a', provider: 'codex', source: 'synced', title: 'Full reset (Weekly + 5 hr)', description: 'Granted by Codex', expiresAt: sec(now + 1.5 * 86400000) },
      { id: 'b', provider: 'claude', source: 'manual', title: 'Claude usage reset', expiresAt: sec(now + 9 * 86400000) },
      { id: 'c', provider: 'groq', source: 'manual', title: 'Groq usage reset', expiresAt: null },
    ];
    await page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data: { type: 'resets', credits: data } })), credits);
    const card = page.locator('[data-role="resetsCard"]');
    assert.equal(await card.locator('.cs-reset-row').count(), 3);
    assert.equal(await card.locator('[data-role="resetCount"]').textContent(), '3');
    assert.equal(await card.locator('.cs-reset-row .cs-tag.is-warn').count(), 1, 'only the reset under two days is flagged');
    assert.equal(await card.locator('.cs-reset-row button').count(), 2, 'only hand-added resets can be removed');
    await card.locator('.cs-reset-row button').first().click();
    assert.deepEqual(await page.evaluate(() => window.sent.filter(message => message.type === 'removeReset').at(-1)), { type: 'removeReset', id: 'b' });
    await card.locator('[data-role="resetProvider"]').selectOption('groq');
    await card.locator('[data-role="resetExpiry"]').fill('2026-12-24');
    await card.getByRole('button', { name: 'Add', exact: true }).click();
    const added = await page.evaluate(() => window.sent.filter(message => message.type === 'addReset').at(-1));
    assert.equal(added.provider, 'groq');
    assert.equal(added.expiresAt, new Date('2026-12-24T23:59:59').getTime() / 1000);
    const toggle = card.getByRole('switch', { name: 'Reset reminders' });
    await toggle.click();
    assert.deepEqual(await page.evaluate(() => window.sent.filter(message => message.type === 'setResetNotifications').at(-1)), { type: 'setResetNotifications', enabled: false });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await card.screenshot({ path: path.join(out, `resets-${width}.png`) });
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('Usage resets card passed at 320px and 900px.');
} finally { await browser.close(); }
