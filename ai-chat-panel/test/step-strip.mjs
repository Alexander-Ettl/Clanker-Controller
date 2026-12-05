// Detail level 3: the current stretch of steps is one strip (chevron, count, facts) that folds its cards.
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
  for (const theme of ['dark', 'light', 'reduced']) {
    const { page, problems } = await openChat(browser, { width: theme === 'reduced' ? 320 : 560, height: 520, scale: 2 });
    if (theme === 'reduced') await send(page, { type: 'reducedEffects', enabled: true });
    if (theme === 'light') await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    await page.clock.resume();
    await send(page, { type: 'detailLevel', level: 3 });
    await send(page, { type: 'userMessage', text: 'Prove the retry timing with real numbers' });
    await send(page, { type: 'routing', agentId: 'claude', modelLabel: 'Claude' });
    await send(page, { type: 'tool_start', toolId: 's0', name: 'bash', command: 'sleep 1', agent: 'claude' });
    await send(page, { type: 'tool_end', toolId: 's0', output: 'ok', durationMs: 1000, agent: 'claude' });
    await page.waitForTimeout(150);
    assert.equal(await page.locator('.step-strip').count(), 0, 'one step stays a plain row');
    const strip = page.locator('.step-strip');
    const readPosition = () => page.locator('.turn').last().evaluate(turn => [
      turn.getBoundingClientRect().top,
      turn.getBoundingClientRect().height,
      turn.querySelector('.step-strip').getBoundingClientRect().top,
    ]);
    for (const [i, [name, command, output, durationMs, error]] of STEPS.entries()) {
      const before = i === 1 || i === 2 ? await readPosition() : null;
      await send(page, { type: 'tool_start', toolId: `s${i + 1}`, name, command, file: name === 'bash' ? undefined : command, agent: 'claude' });
      if (before) {
        await page.waitForFunction(count => document.querySelector('.step-count')?.textContent === `${count} steps`, i + 2);
        assert.deepEqual(await readPosition(), before, 'starting a folded step preserves the transcript geometry');
        const animating = await strip.locator('.step-count').evaluate((count, capture) => {
          const animation = count.getAnimations()[0];
          if (animation && capture) { animation.pause(); animation.currentTime = 90; }
          return Boolean(animation);
        }, theme === 'dark' && i === 1);
        assert.equal(animating, theme !== 'reduced');
        if (theme === 'dark' && i === 1) {
          await strip.screenshot({ path: `${out}/count-update.png` });
          await strip.locator('.step-count').evaluate(count => count.getAnimations().forEach(animation => animation.play()));
        }
      }
      await send(page, { type: 'tool_end', toolId: `s${i + 1}`, output, durationMs, error: Boolean(error), agent: 'claude' });
      if (before) assert.deepEqual(await readPosition(), before, 'finishing a folded step preserves the transcript geometry');
      await page.waitForTimeout(100);
    }
    await send(page, { type: 'tool_start', toolId: 'live', name: 'bash', command: 'node simulate.js --jobs 500', agent: 'claude' });
    await page.waitForTimeout(300);
    assert.equal(await strip.count(), 1);
    assert.equal(await strip.locator('.step-count').textContent(), '8 steps');
    assert.equal(await strip.locator('.step-facts').textContent(), '1 failed');
    assert.equal(await page.locator('.step-bars').count(), 0, 'step bars are removed');
    assert.equal(await page.locator('.tool-card:visible').count(), 0, 'closed, running and finished steps stay folded');
    await page.locator('.turn').last().screenshot({ path: `${out}/step-strip-closed-${theme}.png` });
    await strip.click();
    await page.waitForTimeout(250);
    assert.equal(await strip.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('.tool-card:visible').count(), 8, 'open, every step shows');
    await page.locator('.turn').last().screenshot({ path: `${out}/step-strip-open-${theme}.png` });
    await send(page, { type: 'tool_end', toolId: 'live', output: 'ok', durationMs: 3000, agent: 'claude' });
    await page.waitForTimeout(200);
    await send(page, { type: 'thought', text: 'Now reading the failure.', agent: 'claude' });
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.step-strip').count(), 0, 'a new thought retires the strip');
    const bundle = page.locator('.turn > .work-summary').first();
    assert.match(await bundle.locator('> summary .step-facts').textContent(), /1 failed/, 'the folded row keeps the facts');
    assert.equal(await bundle.locator('> summary .step-bars').count(), 0, 'folded row has no step bars');
    await page.locator('.turn').last().screenshot({ path: `${out}/step-strip-folded-${theme}.png` });
    await page.evaluate(() => window.setClankerDetailLevel(4));
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.step-strip:visible').count(), 0, 'other levels keep the plain cards');
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('step-strip ok');
} finally { await browser.close(); }
