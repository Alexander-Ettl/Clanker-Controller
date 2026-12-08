import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve(process.env.STATUS_WORDS_OUT || 'out/ui-status-words');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    const { page, problems } = await openChat(browser, { width: 720, height: 640 });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.replace('vscode-dark', 'vscode-light');
        document.documentElement.style.setProperty('--vscode-editor-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-sideBar-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-editor-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-descriptionForeground', '#666666');
      });
    }
    const now = await page.evaluate(() => Date.now());
    await send({
      type: 'chatLoaded',
      chat: { id: 'status-words-demo', modelId: 'gemini-4-neon-high', messages: [{ role: 'user', text: 'Refactor the parser and check all edge cases.' }] },
      running: { agentId: 'gemini', startedAt: now - 25_000 },
    });
    await page.clock.runFor(100);
    const pill = page.locator('.msg-pending');
    await pill.waitFor({ state: 'visible' });

    // Accessibility: no nested role="status", decorative label hidden from AT, single live region stays stable.
    const a11y = await pill.evaluate((el) => ({
      outerRole: el.getAttribute('role'),
      nestedStatusCount: el.querySelectorAll('[role="status"]').length,
      labelHidden: el.querySelector('.pending-label')?.getAttribute('aria-hidden'),
      labelText: el.querySelector('.pending-label')?.textContent,
      liveText: el.querySelector('.pending-live')?.textContent,
    }));
    assert.equal(a11y.outerRole, null, '.msg-pending must not wrap a nested role=status');
    assert.equal(a11y.nestedStatusCount, 1, 'exactly one live status node inside .msg-pending');
    assert.equal(a11y.labelHidden, 'true', 'decorative rotating label is aria-hidden');
    assert.notEqual(a11y.labelText, 'Thinking', `25s idle turn should show mid-phase workshop phrase, got "${a11y.labelText}"`);
    assert.equal(a11y.liveText, 'Thinking', 'cosmetic phrase must not spam live region');

    const pillBox = await pill.boundingBox();
    await page.screenshot({
      path: path.join(outDir, `pill-mid-${theme}.png`),
      clip: { x: Math.max(0, pillBox.x - 12), y: Math.max(0, pillBox.y - 10), width: Math.min(720, pillBox.width + 24), height: pillBox.height + 20 },
    });

    // Honest state: thought stream hides the pill while the live thought block is shown,
    // then streaming text folds the thought and brings the pill back with "Writing reply".
    await send({ type: 'thought', text: 'Inspecting parser tokens.' });
    await page.clock.runFor(200);
    assert.equal(await pill.count(), 0, 'pill hides while live thought block is open');

    await send({ type: 'delta', text: 'Here is the updated parser:', model: 'gemini' });
    await page.clock.runFor(1100);
    await pill.waitFor({ state: 'visible' });
    assert.equal(await pill.locator('.pending-label').textContent(), 'Writing reply');
    assert.equal(await pill.locator('.pending-live').textContent(), 'Writing reply');

    // Fact always wins: active shell command after 2s -> Running command.
    await send({ type: 'tool_start', toolId: 't-sh', name: 'run_command', command: 'npm test', startedAt: (await page.evaluate(() => Date.now())) - 3000 });
    await page.clock.runFor(1100);
    assert.equal(await pill.locator('.pending-label').textContent(), 'Running command');
    assert.equal(await pill.locator('.pending-live').textContent(), 'Running command');

    // Tool finishes -> Reading results (0-3.5s), then Planning next step (3.5-12s).
    await send({ type: 'tool_end', toolId: 't-sh', output: 'ok' });
    await page.clock.runFor(2600);
    assert.equal(await pill.locator('.pending-label').textContent(), 'Reading results');
    assert.equal(await pill.locator('.pending-live').textContent(), 'Reading results');
    await page.clock.runFor(2000);
    assert.equal(await pill.locator('.pending-label').textContent(), 'Planning next step');
    assert.equal(await pill.locator('.pending-live').textContent(), 'Planning next step');

    // Switching statusWording to plain snaps immediately back to Thinking.
    await send({ type: 'statusWording', mode: 'plain' });
    assert.equal(await pill.locator('.pending-label').textContent(), 'Thinking');
    await send({ type: 'statusWording', mode: 'expressive' });

    // Settings > Appearance exposes the Expressive / Plain toggle and posts setStatusWording.
    await send({ type: 'openSettings', tab: 'look' });
    const row = page.locator('[data-role="statusWordingPills"]').locator('..');
    await row.waitFor({ state: 'visible' });
    const rowBox = await row.boundingBox();
    if (theme === 'dark') {
      await page.screenshot({
        path: path.join(outDir, 'settings-wording-dark.png'),
        clip: { x: Math.max(0, rowBox.x - 10), y: Math.max(0, rowBox.y - 8), width: Math.min(720, rowBox.width + 20), height: rowBox.height + 16 },
      });
    }
    await row.locator('[data-status-wording="plain"]').click();
    assert.deepEqual(
      await page.evaluate(() => window.sent.findLast((m) => m.type === 'setStatusWording')),
      { type: 'setStatusWording', mode: 'plain' },
    );

    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('status-words-ui ok');
} finally {
  await browser.close();
}
