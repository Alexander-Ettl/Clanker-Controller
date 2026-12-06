// Verifies that Combine prompts strips internal session paths to clean filenames and wraps long tokens strictly inside
// the Before column without overflowing onto the After textarea.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve('ai-chat-panel/out/ui-review/combine-modal');
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true });

try {
  for (const [width, theme] of [[780, 'dark'], [480, 'light']]) {
    const { page, problems } = await openChat(browser, { width, height: 820, theme });
    await page.clock.resume();
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate((t) => { document.body.classList.toggle('vscode-light', t === 'light'); document.body.classList.toggle('vscode-dark', t === 'dark'); }, theme);

    await send({
      type: 'chatLoaded',
      chat: {
        id: 'c-combine',
        messages: [{ role: 'user', text: 'Start', at: '2026-12-06T12:00:00Z' }, { role: 'assistant', text: 'Working…', agent: 'claude', inProgress: true }],
        turnQueue: {
          paused: false,
          turns: [
            {
              id: 't1', text: 'updating claude code and the chatgpt app doesnt seem to work. Fix', modelId: 'auto',
              attachments: ['/home/alex/.config/Code/User/globalStorage/clanker-controller-data/session/projects/59c53ff0-5913-4e48-8287-5775375054f4/attachments/1796559658093_image.png'],
            },
            {
              id: 't2', text: 'claude code and codex both say up to date, even though theyre outdated. Fix that', modelId: 'auto',
              attachments: ['/home/alex/.config/Code/User/globalStorage/clanker-controller-data/session/projects/59c53ff0-5913-4e48-8287-5775375054f4/attachments/1796480127278_very_long_unspaced_screenshot_filename_2026_12_06_preview.png'],
            },
          ],
        },
      },
      running: { agentId: 'claude', modelLabel: 'Claude' },
    });
    await page.waitForTimeout(150);

    // Select both queued rows and open the Combine prompts modal via the queue context menu.
    const rows = page.locator('.turn-queue-item');
    assert.equal(await rows.count(), 2, 'two queued prompts rendered');
    await rows.nth(0).click();
    await rows.nth(1).click({ modifiers: ['Control'] });
    await rows.nth(1).click({ button: 'right' });
    await page.waitForTimeout(100);
    await page.locator('button', { hasText: /Combine 2 prompts/ }).click();
    await page.waitForTimeout(100);
    const req = await page.evaluate(() => window.sent.findLast((m) => m.type === 'previewQueueCombine'));

    await send({
      type: 'queueCompressPreview',
      requestId: req?.requestId,
      mode: 'manual',
      beforeCount: 2,
      afterCount: 1,
      queue: [
        { id: 't1', index: 0, text: 'updating claude code and the chatgpt app doesnt seem to work. Fix' },
        { id: 't2', index: 1, text: 'claude code and codex both say up to date, even though theyre outdated. Fix that' },
      ],
      groups: [{
        id: 'g1',
        title: '2 selected prompts',
        modelId: 'auto',
        included: true,
        sourceIds: ['t1', 't2'],
        indices: [0, 1],
        sources: [
          {
            id: 't1',
            text: 'updating claude code and the chatgpt app doesnt seem to work. Fix',
            attachments: ['/home/alex/.config/Code/User/globalStorage/clanker-controller-data/session/projects/59c53ff0-5913-4e48-8287-5775375054f4/attachments/1796559658093_image.png'],
          },
          {
            id: 't2',
            text: 'claude code and codex both say up to date, even though theyre outdated. Fix that',
            attachments: ['/home/alex/.config/Code/User/globalStorage/clanker-controller-data/session/projects/59c53ff0-5913-4e48-8287-5775375054f4/attachments/1796480127278_very_long_unspaced_screenshot_filename_2026_12_06_preview.png'],
          },
        ],
        attachments: ['image.png', 'very_long_unspaced_screenshot_filename_2026_12_06_preview.png'],
        text: 'Combined from 2 queued prompts. Do each item in order; share investigation and checks.\n\n1. updating claude code and the chatgpt app doesnt seem to work. Fix\n  Attachments for item 1: image.png\n\n2. claude code and codex both say up to date, even though theyre outdated. Fix that\n  Attachments for item 2: very_long_unspaced_screenshot_filename_2026_12_06_preview.png',
      }],
    });
    await page.waitForTimeout(1000);

    const files = page.locator('.qc-source-files');
    assert.equal(await files.count(), 2);
    assert.equal(await files.nth(0).textContent(), 'image.png', 'strips session dir and timestamp prefix');
    assert.equal(await files.nth(1).textContent(), 'very_long_unspaced_screenshot_filename_2026_12_06_preview.png');

    // Assert zero horizontal overflow of .qc-sources or .qc-source-files into .qc-result.
    const geometry = await page.evaluate(() => {
      const sources = document.querySelector('.qc-sources').getBoundingClientRect();
      const result = document.querySelector('.qc-result').getBoundingClientRect();
      const beforeHead = document.querySelector('.qc-sources > summary').getBoundingClientRect();
      const afterHead = document.querySelector('.qc-column-label').getBoundingClientRect();
      const ta = document.querySelector('.qc-textarea');
      const fileRects = [...document.querySelectorAll('.qc-source-files')].map((el) => ({
        right: el.getBoundingClientRect().right,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      return {
        sources, result, beforeHead, afterHead, fileRects,
        taOverflowY: ta.scrollHeight - ta.clientHeight,
      };
    });
    for (const r of geometry.fileRects) {
      assert.ok(r.right <= geometry.sources.right + 1, `attachment text stays inside Before column (${r.right} <= ${geometry.sources.right})`);
      assert.ok(r.scrollWidth <= r.clientWidth + 1, `no horizontal overflow inside .qc-source-files (${r.scrollWidth} <= ${r.clientWidth})`);
    }
    if (width >= 700) {
      assert.ok(geometry.sources.right <= geometry.result.left, 'Before column never overlaps After column');
      assert.ok(Math.abs(geometry.beforeHead.top - geometry.afterHead.top) <= 2, 'Before and After labels align horizontally');
      assert.ok(geometry.taOverflowY <= 2, `After textarea fits content without clipping (${geometry.taOverflowY}px)`);
    }

    const modal = page.locator('#queueCompressModal .modal-dialog, #queueCompressModal').first();
    await modal.screenshot({ path: path.join(outDir, `combine-${theme}-${width}.png`) });
    if (theme === 'dark') {
      const group = page.locator('.qc-group').first();
      await group.screenshot({ path: path.join(outDir, 'combine-compare-dark.png') });
    }
    assert.deepEqual(problems.filter((p) => !/favicon/i.test(String(p))), [], 'no console errors');
    await page.close();
  }
  console.log('combine-modal-wrap-ui ok');
} finally {
  await browser.close();
}
