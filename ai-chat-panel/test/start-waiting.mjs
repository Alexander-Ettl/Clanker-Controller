// Real-page check: while a start waits on the model list, usage, a CLI update or memory, the pending pill itself
// switches from "Thinking" to "Getting ready" with the stage detail and elapsed clock instead of adding a second banner.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const browser = await chromium.launch({ headless: true });
try {
  const { page, problems } = await openChat(browser, { width: 760, height: 700, realTime: true });
  const send = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
  const state = () => page.evaluate(() => {
    const pill = document.querySelector('.msg-pending');
    const bar = pill?.querySelector('.pending-progress');
    return {
      hasBud: Boolean(document.querySelector('.start-wait')),
      connected: Boolean(pill),
      waiting: Boolean(pill?.classList.contains('is-waiting')),
      stage: pill?.dataset.stage || null,
      label: pill?.querySelector('.pending-label')?.textContent || '',
      detail: pill?.querySelector('.pending-detail')?.textContent || '',
      time: pill?.querySelector('.pending-time')?.textContent || '',
      title: pill?.title || '',
      progressHidden: bar ? bar.hidden : true,
      valuenow: bar?.getAttribute('aria-valuenow') || null,
    };
  });

  await send({ type: 'chatLoaded', chat: { id: 'wait-a', messages: [{ role: 'user', text: 'Hello' }, { role: 'assistant', agent: 'claude', text: 'Hi.' }],
    turnQueue: { turns: [{ id: 'q0', text: 'Sent when ready', modelId: 'claude-sonnet-5-5-high', attachments: [] }], paused: false } }, running: { agentId: 'claude', startedAt: Date.now() } });
  await page.waitForTimeout(300);
  let now = await state();
  assert.equal(now.hasBud, false, 'no separate start-wait banner above the composer');
  assert.equal(now.connected, true);
  assert.equal(now.waiting, false);
  assert.equal(now.label, 'Thinking', 'normal running state reads Thinking');

  await send({ type: 'startWaiting', chatId: 'wait-a', stage: 'update', label: 'Updating Claude Code…', since: Date.now() - 5000 });
  await page.waitForTimeout(200);
  now = await state();
  assert.equal(now.hasBud, false);
  assert.equal(now.waiting, true);
  assert.equal(now.label, 'Getting ready');
  assert.equal(now.detail, 'Updating Claude Code…');
  assert.match(now.title, /queued prompts send as soon as this finishes/i);
  assert.match(now.time, /^[5-9]s$/);

  // The next stage replaces the text; a clear followed at once by another stage does not flash back to Thinking.
  await send({ type: 'startWaiting', chatId: 'wait-a', stage: null });
  await send({ type: 'startWaiting', chatId: 'wait-a', stage: 'usage', label: 'Checking usage…', since: Date.now() });
  await page.waitForTimeout(250);
  now = await state();
  assert.equal(now.waiting, true, 'a following stage keeps Getting ready active');
  assert.equal(now.label, 'Getting ready');
  assert.equal(now.detail, 'Checking usage…');
  assert.equal(now.stage, 'usage');

  // A wait for another chat is not this chat's wait.
  await send({ type: 'startWaiting', chatId: 'some-other-chat', stage: 'memory', label: 'Waiting for free memory…' });
  await page.waitForTimeout(150);
  assert.equal((await state()).detail, 'Checking usage…', 'another chat\'s wait changes nothing here');

  // A determinate wait shows its percentage and progress hairline.
  await send({ type: 'startWaiting', chatId: 'wait-a', stage: 'update', label: 'Updating Codex…', progress: 0.4, since: Date.now() });
  await page.waitForTimeout(150);
  now = await state();
  assert.equal(now.detail, 'Updating Codex… 40%');
  assert.equal(now.progressHidden, false);
  assert.equal(now.valuenow, '40');

  // Ending the wait returns the pill cleanly to Thinking while the turn is running.
  await send({ type: 'startWaiting', chatId: 'wait-a', stage: null });
  await page.waitForFunction(() => document.querySelector('.msg-pending .pending-label')?.textContent === 'Thinking', null, { timeout: 2000 });
  now = await state();
  assert.equal(now.waiting, false);
  assert.equal(now.detail, '');
  assert.equal(now.progressHidden, true);

  // Switching chats while waiting clears it so the new chat does not inherit it.
  await send({ type: 'startWaiting', chatId: 'wait-a', stage: 'models', label: 'Loading models…', since: Date.now() });
  await page.waitForTimeout(150);
  assert.equal((await state()).label, 'Getting ready');
  await send({ type: 'chatLoaded', chat: { id: 'wait-b', messages: [{ role: 'user', text: 'Another chat' }] } });
  await page.waitForTimeout(200);
  now = await state();
  assert.equal(now.connected, false, 'an idle switched chat does not inherit the wait');
  assert.deepEqual(problems, [], 'no page errors');
  console.log('start-waiting ok');
} finally { await browser.close(); }
