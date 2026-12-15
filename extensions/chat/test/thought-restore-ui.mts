// Verifies THOUGHT-01 restored thought folds: chronological interleaving, N steps bundles, deferred Markdown hydration,
// copy button, live mid-turn reattach, and dark/light rendering.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const send = (page, data) => page.evaluate((message) => window.dispatchEvent(new MessageEvent('message', { data: message })), data);
const out = process.argv[2] || 'out/ui-review/thought-restore';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true });

try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 560, height: 760 });
    if (theme === 'light') await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    await page.evaluate(() => { document.body.dataset.detailLevel = '4'; });
    await page.clock.resume();

    const messages = [
      { role: 'user', text: 'Why does the bench hang after reopening?', at: '2026-12-06T12:00:00Z' },
      { role: 'assistant', text: 'The hang happens because `wait_and_capture` never clears `REG_FINGER` on reopen.', agent: 'gemini', modelLabel: 'Gemini 4 Neon', at: '2026-12-06T12:00:14Z' },
      { role: 'thought', text: '**Step 1:** Inspect `REG_FINGER` and `omgrant-ft9201.c` to verify reset state before init.', agent: 'gemini', offset: 0, startedAt: 1000, durationMs: 4200, done: true },
      { role: 'tool', event: { toolId: 't1', name: 'read_file', command: 'omgrant-ft9201.c', output: 'int reg = 0;' }, offset: 0, done: true },
      { role: 'tool', event: { toolId: 't2', name: 'bash', command: 'rg REG_FINGER', output: 'line 42: REG_FINGER = 1' }, offset: 0, done: true },
      { role: 'thought', text: '**Investigating Potential Conflicts**\n\nI\'m now diving into `chat-share.test.js` and `core/*/Cargo.toml`, simultaneously. The focus is ensuring JavaScript and Rust remain in sync, especially concerning `RetryStep` and `SkipStep` within `routine-reducer.js`. My goal is to maintain consistency and pinpoint potential discrepancies. I\'m also examining the relevant crates, to be thorough.', agent: 'gemini', offset: 0, startedAt: 6000, durationMs: 2800, done: true, truncated: 19400 },
      { role: 'tool', event: { toolId: 't3', name: 'bash', command: 'npm test', output: 'ok' }, offset: 0, done: true },
    ];

    await send(page, { type: 'chatLoaded', chat: { id: 'c-thought', messages, historyStart: 0, historyEnd: messages.length, historyUserStart: 0, historyUserEnd: 1 } });
    await page.waitForTimeout(200);

    // Outer turn fold starts collapsed above the assistant reply (distinct from the non-interactive "Worked for" row).
    const outer = page.locator('.turn > .work-summary:not(.is-empty)').first();
    assert.equal(await outer.count(), 1, 'restored turn collapses into outer work-summary');
    assert.equal(await outer.evaluate((el) => el.open), false);

    // Expand outer work-summary: 2 collapsed thoughts + 2 bundled tool groups ('2 steps', '1 step').
    await outer.locator(':scope > summary').click();
    await page.waitForTimeout(150);
    const thoughts = outer.locator('.thought-fold');
    assert.equal(await thoughts.count(), 2, 'both persisted thoughts restored');
    assert.deepEqual(await thoughts.evaluateAll((els) => els.map((el) => el.open)), [false, false], 'restored thoughts start collapsed');
    assert.match(await thoughts.nth(0).locator('.thought-preview').textContent(), /^Step 1: Inspect REG_FINGER/);
    assert.equal(await thoughts.nth(1).locator('.thought-title').textContent(), 'Investigating Potential Conflicts');
    assert.equal(await thoughts.nth(0).locator('.thought-time').textContent(), '4s');
    assert.equal(await thoughts.nth(1).locator('.thought-time').textContent(), '3s');
    const stepBundles = outer.locator('.work-summary.is-thought-steps .work-label');
    assert.deepEqual(await stepBundles.allTextContents(), ['2 steps', '1 step'], 'interleaved tool bundles match live order');

    // Deferred hydration: before opening, body holds plain text (searchable by Ctrl+F); opening hydrates Markdown + truncation note.
    assert.equal(await thoughts.nth(0).locator('.thought-body strong').count(), 0, 'Markdown deferred while collapsed');
    await thoughts.nth(0).locator(':scope > summary').click();
    await page.waitForTimeout(100);
    assert.equal(await thoughts.nth(0).locator('.thought-body strong').textContent(), 'Step 1:', 'Markdown hydrated on first open');
    // Untitled open thought: no copy/chevron buttons, text sits beside the icon (no gap row), clicking the text folds it.
    assert.equal(await thoughts.nth(0).locator('.thought-copy').count(), 0, 'no copy button');
    const iconBox = await thoughts.nth(0).locator('.thought-icon').boundingBox();
    const bodyBox = await thoughts.nth(0).locator('.thought-body').boundingBox();
    assert.ok(iconBox && bodyBox && iconBox.x >= bodyBox.x && iconBox.x + iconBox.width <= bodyBox.x + 34 && Math.abs(iconBox.y - bodyBox.y) < 8, 'untitled open thought text is on the icon row');
    await thoughts.nth(0).screenshot({ path: `${out}/untitled-thought-${theme}.png`, animations: 'disabled' });
    await thoughts.nth(0).locator('.thought-body').click({ position: { x: 40, y: 8 } });
    await page.waitForTimeout(100);
    assert.equal(await thoughts.nth(0).evaluate((el) => el.open), false, 'clicking the thought text folds it');
    await thoughts.nth(1).locator(':scope > summary').click();
    await page.waitForTimeout(100);
    assert.equal(await thoughts.nth(1).locator('.thought-body strong').count(), 0, 'promoted heading is not duplicated inside body');
    assert.match(await thoughts.nth(1).locator('.thought-body').textContent(), /^I'm now diving into/);
    assert.equal(await thoughts.nth(1).locator('.thought-body').evaluate((el) => getComputedStyle(el).borderLeftWidth), '0px', 'no left spine line on thought body');
    assert.match(await thoughts.nth(1).locator('.thought-truncated').textContent(), /19,400 characters/, 'truncation note shown');

    // Tight crop of the titled thought card (matches user review surface).
    await thoughts.nth(1).screenshot({ path: `${out}/titled-thought-${theme}.png`, animations: 'disabled' });

    // Screenshot of expanded restored turn showing interleaved thoughts + step bundles.
    const turnBox = await page.locator('.turn').first().boundingBox();
    assert.ok(turnBox, 'turn visible');
    await page.screenshot({
      path: `${out}/restored-thoughts-${theme}.png`,
      clip: { x: Math.max(0, turnBox.x - 10), y: Math.max(0, turnBox.y - 10), width: Math.min(560, turnBox.width + 20), height: Math.min(720, turnBox.height + 24) },
    });

    // Mid-turn live reattach: an open trailing thought stays live and lifts standalone heading on newline.
    const liveMessages = [
      { role: 'user', text: 'Run checks', at: '2026-12-06T12:05:00Z' },
      { role: 'assistant', text: '', agent: 'codex', modelLabel: 'GPT 6.2 Sol', inProgress: true },
      { role: 'thought', text: '**Checking Test Output**\n\nRunning suite', agent: 'codex', offset: 0, startedAt: Date.now() - 2000, done: false },
    ];
    await send(page, { type: 'chatLoaded', chat: { id: 'c-live', messages: liveMessages, historyStart: 0, historyEnd: liveMessages.length, historyUserStart: 0, historyUserEnd: 1 }, running: { agentId: 'codex', modelLabel: 'GPT 6.2 Sol' } });
    await page.waitForTimeout(150);
    assert.equal(await page.locator('.thought-fold.is-live').count(), 1, 'live trailing thought restored open');
    assert.equal(await page.locator('.thought-fold.is-live .thought-title').textContent(), 'Checking Test Output');
    await send(page, { type: 'thought', text: ' and verifying exit code.', agent: 'codex' });
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.thought-fold').count(), 1, 'subsequent delta appends to same live fold');
    assert.match(await page.locator('.thought-fold .thought-body').textContent(), /^Running suite and verifying exit code\./);

    assert.deepEqual(problems, [], `no console/page errors (${theme})`);
    await page.close();
  }
  console.log('PASS thought-restore-ui');
} finally {
  await browser.close();
}
