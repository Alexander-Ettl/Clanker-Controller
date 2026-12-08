// Verifies that updating a queued prompt's title plays the same subtle 180ms upward fade-in
// animation used for live step-count increments, without animating on initial mount or unchanged updates.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 760, height: 640, sidebar: false });
  const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

  const turns = [
    { id: 't1', text: 'Add a very subtle animation when the queue title updates after naming finishes.', modelId: 'claude-sonnet-5-5-high', attachments: [], files: [] },
    { id: 't2', text: 'Keep sibling queue rows completely still when only one title updates.', promptTitle: 'Sibling stays still', modelId: 'auto', attachments: [], files: [] },
  ];

  await send({
    type: 'chatLoaded',
    chat: { id: 'queue-title-anim', messages: [{ role: 'user', text: 'Working...' }], turnQueue: { turns, paused: false } },
    running: { agentId: 'claude', startedAt: Date.now() },
  });
  await page.waitForSelector('.turn-queue-item[data-id="t1"] .turn-queue-text', { timeout: 4000 });

  // 1. Initial mount must NOT run the text-swap animation on .turn-queue-text
  const initialAnims = await page.evaluate(() => document.querySelector('[data-id="t1"] .turn-queue-text').getAnimations().length);
  assert.equal(initialAnims, 0, 'initial render does not animate .turn-queue-text');

  // 2. Intercept Element.prototype.animate to verify exact keyframes + timing when promptTitle arrives
  await page.evaluate(() => {
    window.__animCalls = [];
    const origAnimate = Element.prototype.animate;
    Element.prototype.animate = function patchedAnimate(keyframes, options) {
      if (this.classList?.contains('turn-queue-text')) {
        window.__animCalls.push({
          id: this.closest('.turn-queue-item')?.dataset.id || '',
          text: this.textContent,
          keyframes,
          options,
        });
      }
      return origAnimate.call(this, keyframes, options);
    };
  });

  // Simulate backend naming the queued prompt ~1s later
  turns[0] = { ...turns[0], promptTitle: 'Subtle queue title animation' };
  await send({ type: 'turnQueue', chatId: 'queue-title-anim', turns, paused: false });

  const animInfo = await page.evaluate(() => {
    const el = document.querySelector('[data-id="t1"] .turn-queue-text');
    const sibling = document.querySelector('[data-id="t2"] .turn-queue-text');
    return {
      calls: window.__animCalls,
      t1Text: el?.textContent,
      t1Running: el?.getAnimations().length || 0,
      t2Running: sibling?.getAnimations().length || 0,
    };
  });

  assert.equal(animInfo.t1Text, 'Subtle queue title animation');
  assert.equal(animInfo.calls.length, 1, 'only the updated row animates');
  assert.equal(animInfo.calls[0].id, 't1');
  assert.deepEqual(animInfo.calls[0].keyframes, [
    { opacity: 0.6, transform: 'translateY(2px)' },
    { opacity: 1, transform: 'translateY(0)' },
  ]);
  assert.deepEqual(animInfo.calls[0].options, { duration: 180, easing: 'ease-out' });
  assert.equal(animInfo.t2Running, 0, 'unchanged sibling row does not animate');

  // 3. Re-sending the identical snapshot must NOT re-trigger the animation
  await send({ type: 'turnQueue', chatId: 'queue-title-anim', turns: structuredClone(turns), paused: false });
  const afterEcho = await page.evaluate(() => window.__animCalls.length);
  assert.equal(afterEcho, 1, 'identical title echo does not re-animate');

  // Capture a tight crop of the queue strip with the settled updated title
  await page.waitForTimeout(240);
  const stripBox = await page.locator('.turn-queue-strip').boundingBox();
  assert.ok(stripBox && stripBox.width > 200 && stripBox.height > 40);
  await page.screenshot({
    path: path.join(outDir, 'queue-title-update-dark.png'),
    clip: {
      x: Math.max(0, stripBox.x - 10),
      y: Math.max(0, stripBox.y - 10),
      width: Math.min(760 - Math.max(0, stripBox.x - 10), stripBox.width + 20),
      height: Math.min(640 - Math.max(0, stripBox.y - 10), stripBox.height + 20),
    },
  });

  // 4. Verify reduced-motion suppresses the animation
  await page.emulateMedia({ reducedMotion: 'reduce' });
  turns[0] = { ...turns[0], promptTitle: 'Reduced motion title' };
  await send({ type: 'turnQueue', chatId: 'queue-title-anim', turns, paused: false });
  const reducedCalls = await page.evaluate(() => window.__animCalls.length);
  assert.equal(reducedCalls, 1, 'prefers-reduced-motion suppresses title update animation');

  assert.deepEqual(problems, [], 'zero uncaught page/console errors');
  await page.close();
  console.log('queue-title-animation.mjs passed');
} finally {
  await browser.close();
}
