import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = path.resolve('out/ui-review/queue-place');
await fs.mkdir(out, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  args: ['--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader'],
});

try {
  const { page, problems } = await openChat(browser, { width: 720, height: 640, scale: 2, realTime: true });
  const send = (data: unknown) =>
    page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

  const chatId = await page.evaluate(() => (window as any).currentChatId || 'chat-1');

  await send({
    type: 'chatLoaded',
    chat: {
      id: chatId,
      title: 'Offload heavy build',
      messages: [
        { role: 'user', text: 'Inspect the queue logic.', at: '2026-12-28T20:00:00Z' },
        { role: 'assistant', agent: 'claude', modelLabel: 'Claude Opus High', text: 'Ready.', at: '2026-12-28T20:00:05Z' },
      ],
    },
  });

  await send({
    type: 'chatPlace',
    chatId,
    place: null,
    others: 2,
    cloud: true,
  });

  await send({
    type: 'turnQueue',
    chatId,
    paused: false,
    usageWait: false,
    turns: [
      { id: 'q1', text: 'Run full Rust + Playwright verification suite', modelId: 'auto', queued: true },
      { id: 'q2', text: 'Build Windows release bundle and inspect logs', modelId: 'auto', queued: true },
      { id: 'q3', text: 'Quick polish note locally', modelId: 'auto', queued: true },
    ],
  });
  await page.waitForTimeout(80);

  // Multi-select prompts 1 & 2, then right-click prompt 1 and pick "Run 2 prompts on…"
  await page.locator('.turn-queue-item[data-id="q1"] .turn-queue-rank').click();
  await page.locator('.turn-queue-item[data-id="q2"] .turn-queue-rank').click({ modifiers: ['Control'] });
  await page.locator('.turn-queue-item[data-id="q1"]').click({ button: 'right' });
  await page.waitForTimeout(80);

  const runOnItem = page.locator('.image-context-menu .image-context-item', { hasText: 'Run 2 prompts on…' });
  await runOnItem.waitFor({ state: 'visible' });
  await runOnItem.click();

  // Host responds with queuePlaceOptions
  await send({
    type: 'queuePlaceOptions',
    chatId,
    current: null,
    nodes: [
      { id: 'win-pc', label: 'Windows PC', host: 'desktop-win.local', platform: 'win32-x64', state: 'online', busy: '', problem: '', code: '' },
      { id: 'mac-air', label: 'MacBook Air', host: 'macbook.local', platform: 'darwin-arm64', state: 'idle', busy: '', problem: '', code: '' },
    ],
    cloud: { id: 'cloud', label: 'Cloud', host: 'Runs with the lid closed', off: false },
  });
  await page.waitForTimeout(80);

  const winOption = page.locator('.image-context-menu.is-place-picker .image-context-item', { hasText: 'Windows PC' });
  await winOption.waitFor({ state: 'visible' });

  // Screenshot open picker menu over selected queue rows
  const pickerBox = await page.evaluate(() => {
    const strip = document.querySelector('.turn-queue-item')!.parentElement!.getBoundingClientRect();
    const menu = document.querySelector('.image-context-menu.is-place-picker')!.getBoundingClientRect();
    return {
      x: Math.max(0, Math.floor(Math.min(strip.left, menu.left) - 12)),
      y: Math.max(0, Math.floor(Math.min(strip.top, menu.top) - 12)),
      right: Math.min(720, Math.ceil(Math.max(strip.right, menu.right) + 12)),
      bottom: Math.min(640, Math.ceil(Math.max(strip.bottom, menu.bottom) + 12)),
    };
  });
  await page.screenshot({
    path: path.join(out, 'picker-open.png'),
    clip: { x: pickerBox.x, y: pickerBox.y, width: pickerBox.right - pickerBox.x, height: pickerBox.bottom - pickerBox.y },
  });

  // Pick Windows PC
  await winOption.click();
  await page.waitForTimeout(80);

  const sentPlace = await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'setQueuedPlaces'));
  assert.ok(sentPlace, 'Host received setQueuedPlaces message');
  assert.deepEqual(
    sentPlace.changes.map((c: any) => [c.id, c.placeId, c.placeLabel, c.placePlatform]),
    [
      ['q1', 'win-pc', 'Windows PC', 'win32-x64'],
      ['q2', 'win-pc', 'Windows PC', 'win32-x64'],
    ],
  );

  // Verify badges rendered on q1 & q2 (and not q3)
  const badges = await page.evaluate(() =>
    ['q1', 'q2', 'q3'].map((id) => ({
      id,
      badge: document.querySelector(`.turn-queue-item[data-id="${id}"] .turn-queue-place-badge`)?.textContent?.trim() || '',
    })),
  );
  assert.deepEqual(badges, [
    { id: 'q1', badge: 'Windows PC' },
    { id: 'q2', badge: 'Windows PC' },
    { id: 'q3', badge: '' },
  ]);

  // Screenshot resulting queue strip with Windows PC badges
  const stripBox = await page.evaluate(() => {
    const strip = document.querySelector('.turn-queue-item')!.parentElement!.getBoundingClientRect();
    return { x: strip.left, y: strip.top, width: strip.width, height: strip.height };
  });
  assert.ok(stripBox);
  await page.screenshot({
    path: path.join(out, 'queue-badges.png'),
    clip: {
      x: Math.max(0, Math.floor(stripBox.x - 10)),
      y: Math.max(0, Math.floor(stripBox.y - 10)),
      width: Math.min(720, Math.ceil(stripBox.width + 20)),
      height: Math.ceil(stripBox.height + 20),
    },
  });

  assert.deepEqual(problems, []);
  console.log('queue-place-ui.mts PASS');
} finally {
  await browser.close();
}
