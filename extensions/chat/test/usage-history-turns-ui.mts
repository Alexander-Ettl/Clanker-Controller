import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { extractChatRecords, summarizeRecords, peakPromptPreview } = require('../lib/usage-history.ts');
const out = path.resolve(process.argv[2] || 'out/ui-review/usage-turns');
fs.mkdirSync(out, { recursive: true });

const now = Date.parse('2026-12-25T14:00:00Z');
const chat = {
  id: 'demo', projectId: 'demo', projectName: 'Clanker Controller',
  messages: [1200, 2400, 8100].flatMap((cachedInput, i) => [
    { role: 'user', text: ['Update the timeline labels.', 'Check the release notes.', 'Find the slowest tool calls in my chat history and suggest ways to speed them up.'][i] },
    { role: 'assistant', agent: 'claude', model: 'claude-sonnet-4-6', at: new Date(now - [1, 2, 10][i] * 86400000).toISOString(),
      usage: { fresh: 1200, cachedInput, output: 400 } },
  ]),
};
async function summary(range: string) {
  const data = summarizeRecords(extractChatRecords(chat, {}, now), { range, now });
  data.peakPrompt = await peakPromptPreview({ loadAsync: async () => chat }, data.turnStats.peak);
  return data;
}
const browser = await chromium.launch({ args: ['--disable-dev-shm-usage', '--disable-gpu'] });
try {
  for (const [theme, width] of [['dark', 860], ['light', 860], ['dark', 384]] as const) {
    const { page, problems } = await openChat(browser, { width, height: 960, scale: 2, realTime: true, reducedEffects: width < 400 });
    if (theme === 'light') await page.evaluate(() => {
      document.body.classList.remove('vscode-dark');
      document.body.classList.add('vscode-light');
    });
    const send = (msg) => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), msg);
    const el = (role) => page.locator(`[data-role="${role}"]`);
    await send({ type: 'openSettings', tab: 'usageHistory' });
    await send({ type: 'usageHistory', data: await summary('30d') });
    const card = el('uhTurns');
    await card.waitFor({ state: 'visible' });
    await page.waitForTimeout(300);
    assert.equal(await el('uhAverage').textContent(), '5,500');
    assert.equal(await el('uhPeak').textContent(), '9,700');
    assert.equal(await el('uhPeakPrompt').textContent(), chat.messages[4].text);
    assert.equal(await card.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    await card.screenshot({ path: path.join(out, `turns-${theme}-${width}.png`), animations: 'disabled' });
    await el('uhKpis').screenshot({ path: path.join(out, `usage-${theme}-${width}.png`), animations: 'disabled' });

    await page.locator('[data-uh-range="7d"]').click();
    assert.equal(await el('uhPeakDetail').isVisible(), false);
    await send({ type: 'usageHistory', data: await summary('7d') });
    assert.equal(await el('uhAverage').textContent(), '3,400');
    assert.equal(await el('uhPeak').textContent(), '4,000');
    assert.equal(await el('uhPeakPrompt').textContent(), chat.messages[2].text);
    await send({ type: 'usageHistory', data: { ...await summary('all'), peakPrompt: '<img src=x>'.repeat(20) } });
    assert.equal(await el('uhPeakPrompt').locator('img').count(), 0);
    assert.equal(await card.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    await send({ type: 'usageHistory', data: summarizeRecords([], { now }) });
    assert.equal(await el('uhAverage').textContent(), '—');
    assert.equal(await el('uhPeakDetail').isVisible(), false);
    assert.deepEqual(problems, []);
    await page.close();
  }
} finally { await browser.close(); }
