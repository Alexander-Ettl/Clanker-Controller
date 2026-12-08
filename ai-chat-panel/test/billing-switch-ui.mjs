// Visual & behavioral verification for the quiet between-turns Gemini billing-switch divider:
// - Shown ONCE when switching Antigravity CLI -> Gemini API or Gemini API -> Antigravity CLI (usage reset)
// - Never repeated on subsequent prompts staying on the same route
// - Placed in the exact between-turns slot as context handoffs, and VISIBLE at Detail levels 1, 2, 3, and 4
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const sampleChat = {
  id: 'billing-switch-demo',
  modelId: 'gemini:gemini-4-neon-high',
  messages: [
    { role: 'user', text: 'Run ship-check on the current batch.' },
    { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', text: 'Ship-check passed — 1,740 tests green.' },
    {
      role: 'user',
      text: 'Update the billing indicator so it only shows on actual switches.',
      billingSwitch: {
        from: { mode: 'subscription', label: 'Antigravity CLI' },
        to: { mode: 'api', label: 'Gemini API', hint: 'nTBQ' },
        reason: 'Quota reached',
      },
    },
    { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', text: 'Switched seamlessly onto API key …nTBQ.' },
    { role: 'user', text: 'Follow-up prompt while still on the same API key.' },
    { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', text: 'No duplicate switch notice shown here.' },
    {
      role: 'user',
      text: 'Next prompt after the 5-hour quota window resets.',
      billingSwitch: {
        from: { mode: 'api', label: 'Gemini API', hint: 'nTBQ' },
        to: { mode: 'subscription', label: 'Antigravity CLI' },
        reason: 'Usage reset',
      },
    },
    { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', text: 'Back on Antigravity CLI subscription.' },
  ],
};

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    const { page, problems } = await openChat(browser, { width: 720, height: 920, sidebar: false });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await send({ type: 'chatLoaded', chat: sampleChat });
    await page.waitForSelector('.billing-switch-divider', { timeout: 4000 });
    await page.waitForTimeout(200);

    // 1. Exactly 2 transition dividers (CLI->API and API->CLI), zero on the middle unchanged prompt
    const count = await page.locator('.billing-switch-divider').count();
    assert.equal(count, 2, `${theme}: exactly 2 billing-switch dividers rendered`);

    // 2. Visible across ALL detail levels (1, 2, 3, 4) — unlike .model-handoff-divider which hides at 1-3
    for (const level of ['1', '2', '3', '4']) {
      await page.evaluate((lvl) => { document.body.dataset.detailLevel = lvl; }, level);
      const visible = await page.locator('.billing-switch-divider').first().isVisible();
      assert.equal(visible, true, `${theme}: billing-switch divider stays visible at detail level ${level}`);
    }
    await page.evaluate(() => { document.body.dataset.detailLevel = '2'; });
    await page.waitForTimeout(80);

    // Capture a tight crop spanning both transitions and the quiet middle prompt at Detail 2
    const box = await page.evaluate(() => {
      const divs = [...document.querySelectorAll('.billing-switch-divider')];
      const first = divs[0].getBoundingClientRect();
      const lastTurn = divs[1].nextElementSibling?.getBoundingClientRect() || divs[1].getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(first.left, lastTurn.left) - 12),
        y: Math.max(0, first.top - 14),
        width: Math.min(720, Math.max(first.right, lastTurn.right) - Math.min(first.left, lastTurn.left) + 24),
        height: lastTurn.bottom - first.top + 24,
      };
    });
    assert.ok(box.width > 200 && box.height > 100);
    await page.screenshot({
      path: path.join(outDir, `billing-switch-${theme}.png`),
      clip: { x: box.x, y: box.y, width: Math.min(720 - box.x, box.width), height: Math.min(920 - box.y, box.height) },
    });

    assert.deepEqual(problems, [], `${theme}: zero console/page errors`);
    await page.close();
  }
  console.log('billing-switch-ui.mjs passed (light + dark, detail levels 1-4, once-per-transition)');
} finally {
  await browser.close();
}
