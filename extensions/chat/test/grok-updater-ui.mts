// Real update pill with synthetic host messages. Never starts Grok, a model or an installer.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const output = process.env.CLANKER_GROK_UPDATE_SHOTS;
if (output) await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CLANKER_TEST_CHROMIUM ? { executablePath: process.env.CLANKER_TEST_CHROMIUM }
    : process.platform === 'win32' ? { channel: 'msedge' } : {}),
});
try {
  const { page, problems } = await openChat(browser, { width: 410, height: 660, sidebar: true, realTime: true });
  const button = page.locator('#updatesBtn');
  const row = button.locator('.upd-row');
  const name = row.locator('.upd-name');
  const old = '1.0.106', next = '1.0.110';
  const notice = 'Grok update timed out. Close other Grok sessions, then retry or run grok update in a terminal.';
  const send = async (version: string, running: boolean, note?: { ok: boolean; text: string }) => {
    await page.evaluate(({ version, running, note, next }) => {
      const now = Date.now();
      window.dispatchEvent(new MessageEvent('message', { data: {
        type: 'cliStatus', checking: false, favorites: [], fetched: [], prompts: {}, modelSettings: {}, catalog: [],
        modelsBusy: false, modelErrors: {}, appUpdating: {}, appNotes: {}, apps: {},
        versions: { grok: { version, latest: next, outdated: version !== next } },
        updates: version === next ? [] : ['grok'],
        updating: running ? { grok: { startedAt: now - 2500, estimateMs: 20000 } } : {},
        notes: note ? { grok: { ...note, completedAt: now } } : {},
      } }));
    }, { version, running, note, next });
  };
  await send(old, true);
  await send(old, false, { ok: false, text: notice });
  await name.waitFor();
  assert.equal(await row.locator('.upd-pct').textContent(), '!');
  assert.equal(await name.textContent(), 'Grok: update failed');
  assert.equal(await row.getAttribute('title'), notice);
  assert.equal(await button.getAttribute('aria-label'), notice);
  assert.equal(await button.evaluate(el => el.classList.contains('is-updating')), false);
  for (const theme of ['dark', 'light']) {
    await page.evaluate(selected => {
      document.body.classList.toggle('vscode-dark', selected === 'dark');
      document.body.classList.toggle('vscode-light', selected === 'light');
    }, theme);
    await page.waitForTimeout(150);
    if (output) await button.locator('.upd-pill').screenshot({ path: path.join(output, 'grok-update-failed-' + theme + '.png'), animations: 'disabled' });
  }
  await button.evaluate((el: HTMLButtonElement) => el.click());
  assert.equal(await page.evaluate(() => (window as Window & { sent?: Array<{ type: string }> }).sent?.at(-1)?.type), 'updateAllClis');
  await send(old, true);
  assert.equal(await row.count(), 1);
  assert.equal(await row.evaluate(el => el.classList.contains('is-failed')), false);
  await send(next, false, { ok: true, text: 'Grok updated to ' + next + '.' });
  assert.equal(await name.textContent(), 'Grok: update is done');
  assert.equal(await row.locator('.upd-pct').textContent(), '✓');

  await send(next, true);
  await send(next, false, { ok: true, text: 'Grok is already up to date (' + next + ').' });
  assert.equal(await name.textContent(), 'Grok is up to date');
  assert.equal(await row.count(), 1);
  assert.deepEqual(problems.filter(problem => problem.kind === 'page-error'), []);
  console.log('Grok updater: dark/light failure, accessible reason, retry, success and no-op passed.');
} finally {
  await browser.close();
}
