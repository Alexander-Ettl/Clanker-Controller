// The agent's name sits under the prompt, above the steps, even when the turn was closed out before its steps and answer arrived.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const send = (page, data) => page.evaluate((message) => window.dispatchEvent(new MessageEvent('message', { data: message })), data);
const browser = await chromium.launch({ headless: true });
try {
  const { page, problems } = await openChat(browser, { width: 700, height: 600 });
  await page.clock.resume();
  await send(page, { type: 'userMessage', text: 'hi' });
  await send(page, { type: 'turn_complete' }); // closes the turn early
  await send(page, { type: 'routing', agentId: 'claude', modelLabel: 'Claude Sonnet High' });
  await send(page, { type: 'tool_start', toolId: 'a', name: 'Bash', command: 'ls', agent: 'claude' });
  await send(page, { type: 'tool_end', toolId: 'a', output: 'ok', agent: 'claude' });
  await send(page, { type: 'delta', text: 'Probably yes.', model: 'claude' });
  await page.waitForTimeout(300);
  assert.equal(await page.locator('.msg-assistant .msg-role').count(), 0, 'the name must not sit inside the answer');
  const before = await page.evaluate(() => {
    const role = document.querySelector('.turn > .msg-role');
    const steps = document.querySelector('.work-summary.is-thought-steps, .tool-card');
    return Boolean(role && steps && (role.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING));
  });
  assert.equal(before, true, 'the name comes before the steps');
  if (process.env.SHOT) await page.locator('.turn').first().screenshot({ path: process.env.SHOT });
  assert.deepEqual(problems, []);
  console.log('role-label-closed-turn ok');
} finally { await browser.close(); }
