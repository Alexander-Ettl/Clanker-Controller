import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = process.env.QUEUE_CLIPBOARD_SCREENSHOT_DIR
  ? path.resolve(process.env.QUEUE_CLIPBOARD_SCREENSHOT_DIR)
  : path.resolve('out/ui-review/queue-clipboard');
await fs.mkdir(outDir, { recursive: true });

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'chrome' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 860, height: 760, scale: 2, realTime: true });
  const send = (data: any) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

  await page.evaluate(() => {
    document.body.classList.remove('vscode-light', 'vscode-dark');
    document.body.classList.add('vscode-dark');
  });

  // Load Chat A with 3 queued prompts (2 with attachments).
  await send({ type: 'chatLoaded', chat: { id: 'chat-a', title: 'Atlas Video Studio', messages: [] } });
  await send({
    type: 'turnQueue',
    chatId: 'chat-a',
    paused: true,
    turns: [
      {
        id: 'q1',
        text: 'Apply the hardware unit-economics model from our pricing discussion',
        promptTitle: 'Apply unit-economics model',
        modelId: 'auto',
        files: [{ name: 'pricing-sheet.pdf', mime: 'application/pdf' }, { name: 'mockup.png', mime: 'image/png' }],
      },
      {
        id: 'q2',
        text: 'Export interactive HTML for sales review',
        promptTitle: 'Export sales HTML',
        modelId: 'auto',
        files: [{ name: 'brand-palette.svg', mime: 'image/svg+xml' }],
      },
      {
        id: 'q3',
        text: 'Run Playwright verification and capture screenshots',
        promptTitle: 'Verify with Playwright',
        modelId: 'auto',
        files: [],
      },
    ],
  });

  const rows = page.locator('.turn-queue-strip .turn-queue-item:not(.turn-queue-skeleton)');
  await rows.nth(2).waitFor();

  // 1. Plain-click row 1, then press Ctrl+A to select ALL queued prompts!
  await rows.first().locator('.turn-queue-text').click();
  assert.equal(await page.locator('.turn-queue-item.is-selected').count(), 1);
  await page.keyboard.press('Control+a');
  assert.equal(await page.locator('.turn-queue-item.is-selected').count(), 3, 'Ctrl+A must select all 3 queued prompts');

  // Verify selection bar shows Copy & Cut buttons
  const selectBar = page.locator('.turn-queue-select-bar');
  await selectBar.waitFor({ state: 'visible' });
  assert.equal(await selectBar.locator('.qc-copy-sel-btn').isVisible(), true);
  assert.equal(await selectBar.locator('.qc-cut-sel-btn').isVisible(), true);

  // 2. Press Ctrl+C -> sends copyQueuedPrompts (cut: false) with all 3 keys in order!
  await page.keyboard.press('Control+c');
  await page.waitForFunction(() => (window as any).sent.some((m: any) => m.type === 'copyQueuedPrompts' && m.cut === false && m.keys?.length === 3));
  const copyMsg = await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'copyQueuedPrompts' && m.cut === false));
  assert.deepEqual(copyMsg.keys, ['turn:q1', 'turn:q2', 'turn:q3']);

  // Host acknowledges clipboard state so Paste button & context menu item appear.
  const clipSummary = {
    id: 'clip-1',
    mode: 'copy',
    count: 3,
    attachmentCount: 3,
    sourceChatId: 'chat-a',
    sourceChatTitle: 'Atlas Video Studio',
    sourceProjectName: 'Clanker Controller',
    plainText: 'Apply the hardware unit-economics model from our pricing discussion\n\n---\n\nExport interactive HTML for sales review\n\n---\n\nRun Playwright verification and capture screenshots',
  };
  await send({ type: 'queuePromptsCopied', chatId: 'chat-a', cut: false, clipboard: clipSummary });

  // Right-click a selected row to show the upgraded context menu (Copy 3 prompts, Cut 3 prompts, Paste 3 prompts, Select all)
  await rows.nth(1).click({ button: 'right' });
  const menu = page.locator('.image-context-menu').first();
  await menu.waitFor();
  const menuText = await menu.textContent();
  assert.match(menuText || '', /Copy 3 prompts/);
  assert.match(menuText || '', /Cut 3 prompts/);
  assert.match(menuText || '', /Paste 3 prompts/);

  // Tightly cropped screenshot of selected queue + Copy/Cut/Paste controls + context menu
  const queueBox = await page.locator('.turn-queue-strip').boundingBox();
  const menuBox = await menu.boundingBox();
  if (queueBox && menuBox) {
    const x = Math.max(0, Math.floor(Math.min(queueBox.x, menuBox.x) - 10));
    const y = Math.max(0, Math.floor(Math.min(queueBox.y, menuBox.y) - 10));
    const r = Math.min(860, Math.ceil(Math.max(queueBox.x + queueBox.width, menuBox.x + menuBox.width) + 10));
    const b = Math.min(760, Math.ceil(Math.max(queueBox.y + queueBox.height, menuBox.y + menuBox.height) + 10));
    await page.screenshot({
      path: path.join(outDir, 'queue-select-copy-cut.png'),
      clip: { x, y, width: Math.max(200, r - x), height: Math.max(160, b - y) },
      animations: 'disabled',
    });
  }
  await page.keyboard.press('Escape');

  // 3. Press Ctrl+X -> cuts all 3 selected prompts!
  await page.locator('.image-context-menu').waitFor({ state: 'detached' });
  await rows.first().locator('.turn-queue-text').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+x');
  await page.waitForFunction(() => (window as any).sent.some((m: any) => m.type === 'copyQueuedPrompts' && m.cut === true && m.keys?.length === 3));
  assert.equal(await rows.count(), 0, 'cut prompts are immediately removed from Chat A queue');

  // 4. Switch to Chat B (in a different project!) where the queue is EMPTY, and press Ctrl+V!
  await send({ type: 'chatLoaded', chat: { id: 'chat-b', title: 'Sales Pitch Deck', messages: [] } });
  await send({ type: 'turnQueue', chatId: 'chat-b', paused: false, turns: [] });
  await send({ type: 'queueClipboardState', clipboard: { ...clipSummary, mode: 'cut' } });

  // Focus body (like right after clicking another chat in the sidebar) and press Ctrl+V
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur?.());
  await page.keyboard.press('Control+v');
  await page.waitForFunction(() => (window as any).sent.some((m: any) => m.type === 'pasteQueuedPrompts' && m.chatId === 'chat-b'));

  // Host sends back pasted turns with preserved attachments AND cross-chat sourceChat link!
  await send({
    type: 'turnQueue',
    chatId: 'chat-b',
    paused: true,
    turns: [
      {
        id: 'p1',
        text: 'Apply the hardware unit-economics model from our pricing discussion',
        promptTitle: 'Apply unit-economics model',
        modelId: 'auto',
        files: [{ name: 'pricing-sheet.pdf', mime: 'application/pdf' }, { name: 'mockup.png', mime: 'image/png' }],
        sourceChat: { chatId: 'chat-a', title: 'Atlas Video Studio', projectName: 'Clanker Controller' },
      },
      {
        id: 'p2',
        text: 'Export interactive HTML for sales review',
        promptTitle: 'Export sales HTML',
        modelId: 'auto',
        files: [{ name: 'brand-palette.svg', mime: 'image/svg+xml' }],
        sourceChat: { chatId: 'chat-a', title: 'Atlas Video Studio', projectName: 'Clanker Controller' },
      },
    ],
  });
  await send({
    type: 'queuePromptsPasted',
    chatId: 'chat-b',
    pastedIds: ['p1', 'p2'],
    count: 2,
    attachmentCount: 3,
    linkedSourceChat: { chatId: 'chat-a', title: 'Atlas Video Studio', projectName: 'Clanker Controller' },
  });

  const srcBadges = page.locator('.turn-queue-source-badge');
  await srcBadges.nth(1).waitFor();
  assert.equal(await srcBadges.count(), 2);
  assert.match((await srcBadges.first().textContent()) || '', /From: Atlas Video Studio/);

  // Tightly cropped screenshot of pasted cross-chat queue with preserved attachments + source-chat link badges
  await page.locator('.turn-queue-strip').screenshot({ path: path.join(outDir, 'queue-cross-chat-pasted.png'), animations: 'disabled' });

  // 5. Clicking the source-chat badge unlinks it cleanly
  await srcBadges.first().click();
  await page.waitForFunction(() => (window as any).sent.some((m: any) => m.type === 'clearQueuedSourceChat' && m.id === 'p1'));
  assert.equal(await page.locator('.turn-queue-source-badge').count(), 1);

  // 6. Test smart paste into empty composer when clipboard plain text matches queue clipboard
  const pasteBefore = await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'pasteQueuedPrompts').length);
  await page.locator('#promptInput').evaluate((el, txt) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', txt);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, clipSummary.plainText);
  await page.waitForFunction((prev) => (window as any).sent.filter((m: any) => m.type === 'pasteQueuedPrompts').length > prev, pasteBefore);

  assert.deepEqual(problems, [], `zero console/page errors: ${JSON.stringify(problems)}`);
  await page.close();
  console.log('queue-clipboard-ui: PASS (Ctrl+A/C/X/V + empty-composer smart paste + cross-chat badge + unlink)');
} finally {
  await browser.close();
}
