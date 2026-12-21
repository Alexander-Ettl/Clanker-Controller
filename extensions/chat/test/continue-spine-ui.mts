#!/usr/bin/env node
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const browser = await chromium.launch({ headless: true });
try {
  const { page, problems } = await openChat(browser, { width: 760, height: 900, realTime: true });
  const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  const raf = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  const chat = {
    id: 'continue-spine-test',
    messages: [
      { role: 'user', text: 'Implement all 3 phases of background daemon survival.', at: '2026-12-15T22:30:00Z' },
      { role: 'assistant', text: 'Gemini error: RESOURCE_EXHAUSTED: Individual quota reached. Resets in 4h32m3s.', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', at: '2026-12-15T22:32:00Z' },
      { role: 'user', text: 'continue', at: '2026-12-15T22:35:00Z', scheduled: true },
      { role: 'assistant', text: '', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', interrupted: true, at: '2026-12-15T22:35:08Z' },
      { role: 'tool', event: { name: 'Read', file: 'core/clankerd/src/hub.rs', toolId: 't1', output: 'ok' }, done: true, offset: 0 },
      { role: 'user', text: 'continue', at: '2026-12-15T22:36:00Z' },
      { role: 'assistant', text: 'Picked up where we left off and finished cleanly.', agent: 'claude', modelLabel: 'Claude Sonnet 4.6', at: '2026-12-15T22:37:12Z' },
      { role: 'tool', event: { name: 'Bash', command: 'cargo test --workspace', toolId: 't2', output: 'all passed' }, done: true, offset: 0 },
    ],
  };

  await send({ type: 'chatLoaded', chat });
  await raf();

  const restored = await page.evaluate(() => {
    const turns = [...document.querySelectorAll('#transcript > .turn')];
    const userBubbles = [...document.querySelectorAll('.msg-group-user')];
    const markers = [...document.querySelectorAll('.turn-continue-marker')];
    const roles = [...document.querySelectorAll('.msg-role')];
    const modelChips = [...document.querySelectorAll('.turn-continue-model:not([hidden])')].map((el) => el.textContent.trim());
    const hasDots = markers.some((m) => Boolean(m.querySelector('.turn-continue-dot')));
    const arrowStems = markers.map((m) => {
      const tRect = m.closest('.turn').getBoundingClientRect();
      const aRect = m.querySelector('.turn-continue-ico').getBoundingClientRect();
      return Number(((aRect.left + 3.25) - tRect.left).toFixed(2));
    });
    const labelLefts = markers.map((m) => {
      const aRect = m.querySelector('.turn-continue-ico').getBoundingClientRect();
      const lRect = m.querySelector('.turn-continue-label').getBoundingClientRect();
      return Number((lRect.left - aRect.left).toFixed(2));
    });
    return {
      turnCount: turns.length,
      userBubbleCount: userBubbles.length,
      markerCount: markers.length,
      roleCount: roles.length,
      topRole: roles[0]?.textContent?.trim(),
      modelChips,
      hasDots,
      arrowStems,
      labelLefts,
      turnDone: turns[0]?.classList.contains('is-done'),
      userIndices: [userBubbles[0]?.dataset.userIndex, ...markers.map((m) => m.dataset.userIndex)],
    };
  });

  assert.equal(restored.turnCount, 1, 'continuations stay inside one unbroken .turn');
  assert.equal(restored.userBubbleCount, 1, 'standalone continue does not render a user speech bubble');
  assert.equal(restored.markerCount, 2, 'two continuation seams rendered');
  assert.equal(restored.roleCount, 1, 'same-model continuation does not duplicate top role header');
  assert.deepEqual(restored.modelChips, ['Claude Sonnet 4.6'], 'model switch chip shown only where model changed');
  assert.equal(restored.hasDots, false, 'waypoint dot is removed');
  assert.deepEqual(restored.arrowStems, [7.75, 7.75], 'breakout arrow stems align dead-center on the 7.75px spine');
  assert.ok(restored.labelLefts.every((d) => d > 12), 'Continued label sits to the right of the breakout arrow');
  assert.deepEqual(restored.userIndices, ['0', '1', '2'], 'user indices stay aligned for revert/fork');
  assert.equal(restored.turnDone, true);

  await send({ type: 'userMessage', text: 'continue', clientTurnId: 'live-c1', at: '2026-12-15T22:38:00Z' });
  await send({ type: 'userMessage', text: 'continue', clientTurnId: 'live-c1', at: '2026-12-15T22:38:00Z' });
  await send({ type: 'streamStart', agent: 'claude', modelLabel: 'Claude Sonnet 4.6' });
  await send({ type: 'delta', model: 'claude', text: 'Live continued reply.' });
  await raf();

  const live = await page.evaluate(() => ({
    turnCount: document.querySelectorAll('#transcript > .turn').length,
    markerCount: document.querySelectorAll('.turn-continue-marker').length,
    isDone: document.querySelector('#transcript > .turn')?.classList.contains('is-done'),
    modelChips: [...document.querySelectorAll('.turn-continue-model:not([hidden])')].map((el) => el.textContent.trim()),
  }));
  assert.equal(live.turnCount, 1);
  assert.equal(live.markerCount, 3, 'duplicate clientTurnId does not add a second marker');
  assert.equal(live.isDone, false, 'live continue re-activates the flowing spine');
  assert.deepEqual(live.modelChips, ['Claude Sonnet 4.6'], 'continuing with same Claude model does not repeat chip');

  await page.setViewportSize({ width: 340, height: 800 });
  await raf();
  const overflow = await page.evaluate(() => {
    const tr = document.getElementById('transcript');
    return tr ? tr.scrollWidth - tr.clientWidth : 0;
  });
  assert.ok(overflow <= 2, `narrow sidebar should not overflow horizontally (overflow=${overflow}px)`);
  assert.deepEqual(problems, []);
  console.log('continue-spine-ui ok');
} finally {
  await browser.close();
}
