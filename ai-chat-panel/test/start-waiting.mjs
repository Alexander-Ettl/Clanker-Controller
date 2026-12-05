// Real-page check: while a start waits on the model list, usage, a CLI update or memory, the pending pill itself
// switches from "Thinking" to "Getting ready" with the stage detail and elapsed clock instead of adding a second banner.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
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

  const thinking = page.locator('.msg-pending');
  const ring = () => thinking.locator('.pending-orb').evaluate(orb => {
    const style = getComputedStyle(orb, '::before');
    return { name: style.animationName, duration: style.animationDuration, iterations: style.animationIterationCount, angle: style.transform };
  });
  await send({ type: 'reducedEffects', enabled: true });
  const spinning = await ring();
  assert.equal(spinning.name, 'pending-spin');
  assert.equal(spinning.duration, '2.4s');
  assert.equal(spinning.iterations, 'infinite');
  await page.waitForTimeout(100);
  assert.notEqual((await ring()).angle, spinning.angle, 'the ring visibly advances in Reduced Visual Effects');
  assert.equal(await thinking.locator('.pending-orb').evaluate(orb => getComputedStyle(orb, '::after').animationIterationCount), '1');
  await mkdir('out/ui-review/start-waiting', { recursive: true });
  await thinking.screenshot({ path: 'out/ui-review/start-waiting/thinking-reduced-effects.png' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal((await ring()).name, 'none', 'the system preference still disables the rotation');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await send({ type: 'reducedEffects', enabled: false });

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

  // Scheduled-only queues can check quota before a turn exists. The status survives changes in detail level.
  await send({ type: 'turnQueue', chatId: 'wait-b', turns: [], paused: false });
  await send({ type: 'startWaiting', source: 'scheduler', chatId: 'wait-b', stage: 'usage', label: 'Checking usage…', since: Date.now() - 1500 });
  const pill = page.locator('.msg-pending');
  for (const level of [1, 2, 3, 4, 5]) {
    await send({ type: 'detailLevel', level });
    assert.equal(await pill.isVisible(), true, `scheduled checks are visible at detail level ${level}`);
    assert.equal(await pill.locator('.pending-detail').textContent(), 'Checking usage…');
  }
  await page.setViewportSize({ width: 420, height: 640 });
  await send({ type: 'detailLevel', level: 3 });
  await send({ type: 'reducedEffects', enabled: true });
  await mkdir('out/ui-review/start-waiting', { recursive: true });
  await pill.screenshot({ path: 'out/ui-review/start-waiting/scheduled-usage.png' });
  await send({ type: 'startWaiting', chatId: 'wait-b', stage: 'memory', label: 'Waiting for free memory…' });
  await send({ type: 'startWaiting', source: 'scheduler', chatId: 'wait-b', stage: null });
  await page.waitForTimeout(250);
  assert.equal((await state()).detail, 'Waiting for free memory…', 'scheduler completion leaves a turn check visible');
  await send({ type: 'startWaiting', chatId: 'wait-b', stage: null });
  await pill.waitFor({ state: 'detached' });

  const messages = Array.from({ length: 32 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `Earlier message ${i}.` }));
  await send({ type: 'chatLoaded', chat: { id: 'wait-c', messages } });
  await send({ type: 'turnQueue', chatId: 'wait-c', turns: [{ id: 'queued', text: 'Queued while reading history', attachments: [] }], paused: false });
  const heading = page.locator('.turn-queue-head > span').first();
  await heading.waitFor({ state: 'visible' });
  await page.waitForTimeout(300);
  await page.locator('#transcript').evaluate(el => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event('scroll'));
  });
  await send({ type: 'startWaiting', source: 'scheduler', chatId: 'wait-c', stage: 'usage', label: 'Checking usage…' });
  assert.equal(await heading.textContent(), 'Checking usage…', 'queue heading carries the status while reading older messages');
  await send({ type: 'startWaiting', source: 'scheduler', chatId: 'wait-c', stage: null });
  await page.waitForFunction(() => document.querySelector('.turn-queue-head > span')?.textContent.includes('queued'));
  assert.deepEqual(problems, [], 'no page errors');
  console.log('start-waiting ok');
} finally { await browser.close(); }
