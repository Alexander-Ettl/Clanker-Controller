// The mouse wheel scrolls what is under the pointer: the prompt queue over the queue, the chat over the chat. While a queue
// row is held, the wheel moves the queue wherever the pointer is; that must end with the press, also when the row itself is
// gone by then (its prompt has started) or the release never reached the page.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const browser = await chromium.launch();
try {
  const { page, problems } = await openChat(browser, { width: 900, height: 800 });
  const send = (data) => page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), data);
  const turns = Array.from({ length: 24 }, (_, i) => ({ id: `q${i}`, text: `Queued prompt number ${i}`, modelId: 'auto', attachments: [], files: [] }));
  const messages = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `Message ${i}\n\n${'A line of the conversation. '.repeat(30)}` }));
  await send({ type: 'chatLoaded', chat: { id: 'wheel', messages, turnQueue: { turns, paused: true } } });
  const settle = async () => { await page.clock.runFor(800); await page.waitForTimeout(150); };
  await settle();

  const tops = () => page.evaluate(() => ({ chat: document.querySelector('#transcript').scrollTop, queue: document.querySelector('.turn-queue-strip').scrollTop }));
  // The browser scrolls a moment after the wheel event; wait for that, then for the end of it.
  const moved = async (before) => {
    for (let i = 0; i < 20; i++) { await settle(); const now = await tops(); if (now.chat !== before.chat || now.queue !== before.queue) break; }
    await settle();
  };
  const chat = await page.locator('#transcript').boundingBox();
  const overChat = () => page.mouse.move(chat.x + chat.width / 2, chat.y + 120, { steps: 3 });
  const rowMiddle = async (id) => { const box = await page.locator(`[data-id="${id}"] .turn-queue-text`).boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2] as const; };
  const wheel = async (delta) => { const before = await tops(); await page.mouse.wheel(0, delta); await moved(before); const after = await tops(); return { chat: after.chat - before.chat, queue: after.queue - before.queue }; };
  const chatScrollsAlone = async (when) => {
    await overChat();
    const up = await wheel(-200);
    assert.ok(up.chat < 0, `${when}: the wheel over the chat scrolls the chat (${JSON.stringify(up)})`);
    const down = await wheel(100);
    assert.ok(down.chat > 0, `${when}: and back down (${JSON.stringify(down)})`);
    assert.equal(up.queue, 0, `${when}: the queue stays where it is`);
    assert.equal(down.queue, 0, `${when}: the queue stays where it is`);
  };

  await page.mouse.move(...await rowMiddle('q1'));
  const overQueue = await wheel(60);
  assert.ok(overQueue.queue > 0, 'the wheel over the queue scrolls the queue');
  assert.equal(overQueue.chat, 0, 'and leaves the chat alone');
  await wheel(-400);
  await chatScrollsAlone('untouched queue');

  // The prompt under the pressed button starts, so its row leaves the queue before the button comes up.
  await page.mouse.move(...await rowMiddle('q1'));
  await page.mouse.down();
  await send({ type: 'turnQueue', chatId: 'wheel', turns: turns.filter((turn) => turn.id !== 'q1'), paused: true });
  await settle();
  assert.equal(await page.locator('[data-id="q1"]').count(), 0, 'the pressed row is gone');
  await page.mouse.up();
  await chatScrollsAlone('row gone while pressed');
  await page.mouse.click(chat.x + chat.width / 2, chat.y + 120);
  await chatScrollsAlone('after a click in the chat');

  // The release happened outside the page (another window took it): the next move without a button ends the press.
  await page.mouse.move(...await rowMiddle('q2'));
  await page.evaluate(() => window.addEventListener('pointerup', (event) => event.stopImmediatePropagation(), { capture: true, once: true }));
  await page.mouse.down();
  await page.mouse.up();
  await chatScrollsAlone('release never arrived');

  // A real drag still takes the wheel, wherever the pointer is, and hands it back on release.
  const [x, y] = await rowMiddle('q2');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 12, { steps: 3 });
  assert.equal(await page.locator('[data-id="q2"].is-dragging').count(), 1);
  const dragging = await wheel(80);
  assert.ok(dragging.queue > 0, 'the wheel moves the queue under a held row');
  await page.mouse.up();
  await settle();
  assert.equal(await page.locator('.is-dragging, .is-sorting').count(), 0, 'nothing is left of the drag');
  await chatScrollsAlone('after a drag');
  assert.deepEqual(problems, []);
  console.log('PASS queue wheel: scrolls what is under the pointer, also after a lost release');
} finally { await browser.close(); }
