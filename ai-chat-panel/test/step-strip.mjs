// Detail level 3: the current stretch of steps is one strip (chevron, count, facts, one bar per step) that folds its cards.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const send = (page, data) => page.evaluate((message) => window.dispatchEvent(new MessageEvent('message', { data: message })), data);
const out = process.argv[2] || 'out/ui-review/step-strip';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
const STEPS = [
  ['bash', 'npm run check', 'ok', 4200], ['read_file', 'ai-chat-panel/media/main.js', 'x', 300], ['edit_file', 'ai-chat-panel/media/style.css', 'updated', 900],
  ['bash', 'npm test', 'Error: 2 failed', 12100, true], ['bash', 'npm test -- --retry', 'ok', 8800], ['read_file', 'docs/README.md', 'x', 200],
];
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 560, height: 520, scale: 2 });
    if (theme === 'light') await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    await page.clock.resume();
    await send(page, { type: 'detailLevel', level: 3 });
    await send(page, { type: 'userMessage', text: 'Prove the retry timing with real numbers' });
    await send(page, { type: 'routing', agentId: 'claude', modelLabel: 'Claude' });
    await send(page, { type: 'tool_start', toolId: 's0', name: 'bash', command: 'sleep 1', agent: 'claude' });
    await send(page, { type: 'tool_end', toolId: 's0', output: 'ok', durationMs: 1000, agent: 'claude' });
    await page.waitForTimeout(150);
    assert.equal(await page.locator('.step-strip').count(), 0, 'one step stays a plain row');
    for (const [i, [name, command, output, durationMs, error]] of STEPS.entries()) {
      await send(page, { type: 'tool_start', toolId: `s${i + 1}`, name, command, file: name === 'bash' ? undefined : command, agent: 'claude' });
      await send(page, { type: 'tool_end', toolId: `s${i + 1}`, output, durationMs, error: Boolean(error), agent: 'claude' });
    }
    await send(page, { type: 'tool_start', toolId: 'live', name: 'bash', command: 'node simulate.js --jobs 500', agent: 'claude' });
    await page.waitForTimeout(300);
    const strip = page.locator('.step-strip');
    assert.equal(await strip.count(), 1);
    assert.equal(await strip.locator('.step-count').textContent(), '8 steps');
    assert.match(await strip.locator('.step-facts').textContent(), /^5 commands · 1 failed · 28s$/);
    assert.deepEqual(await strip.locator('.step-bars > i').evaluateAll((els) => els.map((el) => el.className)), ['ok', 'ok', 'ok', 'ok', 'bad', 'ok', 'ok', 'run']);
    assert.equal(await page.locator('.tool-card:visible').count(), 1, 'closed, only the running step shows');
    await page.locator('.turn').last().screenshot({ path: `${out}/step-strip-closed-${theme}.png` });
    await strip.click();
    await page.waitForTimeout(250);
    assert.equal(await strip.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('.tool-card:visible').count(), 8, 'open, every step shows');
    await page.locator('.turn').last().screenshot({ path: `${out}/step-strip-open-${theme}.png` });
    await send(page, { type: 'tool_end', toolId: 'live', output: 'ok', durationMs: 3000, agent: 'claude' });
    await page.waitForTimeout(200);
    assert.deepEqual(await strip.locator('.step-bars > i').evaluateAll((els) => els.slice(-1).map((el) => el.className)), ['ok'], 'a finished step stops pulsing');
    await send(page, { type: 'thought', text: 'Now reading the failure.', agent: 'claude' });
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.step-strip').count(), 0, 'a new thought retires the strip');
    const bundle = page.locator('.turn > .work-summary').first();
    assert.match(await bundle.locator('> summary .step-facts').textContent(), /1 failed/, 'the folded row keeps the facts');
    assert.equal(await bundle.locator('> summary .step-bars > i').count(), 8);
    await page.locator('.turn').last().screenshot({ path: `${out}/step-strip-folded-${theme}.png` });
    await page.evaluate(() => window.setClankerDetailLevel(4));
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.step-strip:visible, .step-bars:visible').count(), 0, 'other levels keep the plain cards');
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('step-strip ok');
} finally { await browser.close(); }
