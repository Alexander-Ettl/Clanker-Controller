// End-to-end Playwright verification for Queue Prompt Compression (Phases 0-3):
// multi-select (Ctrl+Click, Shift+Click, Esc), right-click Combine / disabled reason / Split back,
// header Group similar button, Preview & Confirm modal (edit, toggle, tighten, apply, auto-pause),
// atomic Ctrl+Z batch undo, and Phase 3 combined-turn Follow-through bar with 1-click Re-queue.
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const qc = require('../lib/queue-compress.js');

const uri = (file) => ({ fsPath: file, toString: () => `file://${file}` });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') {
    return {
      env: { language: 'en' },
      Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) },
      workspace: { getConfiguration: () => ({ get: (_k, fallback) => fallback }) },
      window: { showErrorMessage() {} },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), {
  extensionUri: uri('/panel'),
  panel: {},
  deps: { getModels: () => ({}), workspaceDir: media, sessionDir: media },
  run: null,
  activeModelId: 'auto',
  activeAgent: 'auto',
  lastRoutedAgent: 'claude',
});
const html = host.renderHtml({
  cspSource: origin,
  asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/'),
});

const initialTurns = [
  { id: 'q-1', modelId: 'claude-sonnet-5-5:high', text: 'Fix padding on the Liquid Glass sidebar cards in dark mode.', files: [{ path: '/tmp/1796000001_sidebar.png', name: '1796000001_sidebar.png', mime: 'image/png' }] },
  { id: 'q-2', modelId: 'claude-sonnet-5-5:high', text: 'Align the badge spacing inside sidebar cards on narrow panes.', files: [] },
  { id: 'q-3', modelId: 'claude-sonnet-5-5:high', text: 'Fix hover contrast on sidebar card close buttons.', files: [] },
  { id: 'q-4', modelId: 'gemini-3.8-flash-high', text: 'Audit the model picker icons for Grok Build.', files: [] },
];

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width: Number(process.env.QC_WIDTH) || 820, height: 820 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route(`${origin}/**`, (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const file = path.resolve(media, '.' + pathname);
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({
        contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream',
        body: fs.readFileSync(file),
      });
    });
    await page.addInitScript(({ light }) => {
      window.sent = [];
      if (light) document.addEventListener('DOMContentLoaded', () => document.body.classList.add('vscode-light'));
      window.acquireVsCodeApi = () => ({ postMessage: (m) => window.sent.push(m), getState: () => ({}), setState() {} });
    }, { light: theme === 'light' });

    await page.goto(origin);
    await page.locator('#promptInput').waitFor();
    const send = (data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent('message', { data: d })), data);
    const chatId = `qc-test-${theme}`;

    await send({
      type: 'chatLoaded',
      running: null,
      chat: {
        id: chatId,
        modelId: 'claude-sonnet-5-5:high',
        messages: [
          { role: 'user', text: 'Combined request: Sidebar fixes (3 queued items).' },
          {
            role: 'assistant',
            agent: 'claude',
            modelLabel: 'Claude Sonnet 4.6',
            text: 'Finished the first tweak; item #2 is partial and item #3 needs the updated SVG asset.',
            combinedOutcome: {
              items: [
                { number: 1, index: 1, status: 'done', note: 'media/style.css · Playwright check passed', source: { id: 'prev-1', text: 'Fix sidebar header alignment', modelId: 'claude-sonnet-5-5:high', attachments: [] } },
                { number: 2, index: 2, status: 'partial', note: 'media/style.css · Light mode contrast pending', source: { id: 'prev-2', text: 'Tune glass border contrast in light theme', modelId: 'claude-sonnet-5-5:high', attachments: [] } },
                { number: 3, index: 3, status: 'blocked', note: 'media/icons.svg · Waiting on updated vector icon', source: { id: 'prev-3', text: 'Swap highlighter icon SVG', modelId: 'claude-sonnet-5-5:high', attachments: [] } },
              ],
              unfinished: [
                { number: 2, index: 2, status: 'partial', source: { id: 'prev-2', text: 'Tune glass border contrast in light theme', modelId: 'claude-sonnet-5-5:high', attachments: [] } },
                { number: 3, index: 3, status: 'blocked', source: { id: 'prev-3', text: 'Swap highlighter icon SVG', modelId: 'claude-sonnet-5-5:high', attachments: [] } },
              ],
            },
          },
          { role: 'user', text: 'Working through the next queued UI tweaks.' },
        ],
      },
    });
    await send({ type: 'turnQueue', chatId, turns: initialTurns, order: initialTurns.map((t) => `turn:${t.id}`), paused: false });

    // Verify Group similar button sits beside Search and Pause
    const compactBtn = page.locator('.queue-compact-btn');
    await compactBtn.waitFor({ state: 'visible' });
    const headerOrder = await page.evaluate(() => {
      const c = document.querySelector('.queue-compact-btn').getBoundingClientRect();
      const s = document.querySelector('.queue-search-btn').getBoundingClientRect();
      const p = document.querySelector('.queue-transport').getBoundingClientRect();
      return { compactBeforeSearch: c.right <= s.left + 2, searchBeforePause: s.right <= p.left + 2 };
    });
    assert.equal(headerOrder.compactBeforeSearch, true, 'Group similar button must sit left of Search');
    assert.equal(headerOrder.searchBeforePause, true, 'Search button must sit left of Pause');

    // Verify Phase 3 Follow-through bar rendered from saved chatLoaded message + 1-click Re-queue works
    const outcomeBar = page.locator('.combined-outcome-bar');
    await outcomeBar.waitFor({ state: 'visible' });
    assert.equal(await outcomeBar.locator('.combined-outcome-item').count(), 3);
    assert.equal(await outcomeBar.locator('.combined-outcome-status.is-done').count(), 1);
    assert.equal(await outcomeBar.locator('.combined-outcome-status.is-partial').count(), 1);
    assert.equal(await outcomeBar.locator('.combined-outcome-status.is-blocked').count(), 1);
    if (theme === 'dark') {
      await outcomeBar.locator('xpath=..').screenshot({ path: path.join(outDir, 'queue-compress-outcome-dark.png') });
    }
    await outcomeBar.locator('.combined-outcome-requeue:not(.is-all)').first().click();
    const requeuedMsg = await page.evaluate(() => window.sent.find((m) => m.type === 'requeueCombinedItems'));
    assert.ok(requeuedMsg, 'Clicking Re-queue should post requeueCombinedItems');
    assert.equal(requeuedMsg.sources.length, 1);
    assert.equal(requeuedMsg.sources[0].id, 'prev-2');

    // Verify multi-select: Ctrl+Click row 1 and Shift+Click row 3 -> selects 3 compatible rows
    const rows = page.locator('.turn-queue-item');
    await rows.nth(0).click({ modifiers: ['Control'] });
    await rows.nth(2).click({ modifiers: ['Shift'] });
    assert.equal(await page.locator('.turn-queue-item.is-selected').count(), 3);
    const selectBar = page.locator('.turn-queue-select-bar');
    await selectBar.waitFor({ state: 'visible' });
    assert.equal(await selectBar.locator('.qc-combine-btn').innerText(), 'Combine 3');
    assert.equal(await selectBar.locator('.qc-combine-btn').isDisabled(), false);

    // Screenshot multi-select + header Group button
    await page.locator('.turn-queue-strip').screenshot({ path: path.join(outDir, `queue-compress-select-${theme}.png`) });

    // Test mismatched model disables Combine with exact tooltip reason
    await rows.nth(3).click({ modifiers: ['Control'] });
    assert.equal(await page.locator('.turn-queue-item.is-selected').count(), 4);
    assert.equal(await selectBar.locator('.qc-combine-btn').isDisabled(), true);
    assert.match(await selectBar.locator('.qc-combine-btn').getAttribute('title'), /different models/i);
    // Right-click menu also shows disabled Combine with exact reason
    await rows.nth(0).click({ button: 'right' });
    const combineMenuBtn = page.locator('.image-context-item[data-action="combine"]');
    await combineMenuBtn.waitFor({ state: 'visible' });
    assert.equal(await combineMenuBtn.isDisabled(), true);
    assert.match(await combineMenuBtn.getAttribute('title'), /different models/i);
    await page.keyboard.press('Escape');

    // Deselect row 4 back to 3 compatible rows, open Combine via right-click
    await rows.nth(3).click({ modifiers: ['Control'] });
    assert.equal(await page.locator('.turn-queue-item.is-selected').count(), 3);
    await rows.nth(1).click({ button: 'right' });
    await page.locator('.image-context-item[data-action="combine"]').click();

    // Host should receive pauseTurnQueue(true) and previewQueueCombine
    const previewReq = await page.evaluate(() => window.sent.find((m) => m.type === 'previewQueueCombine'));
    assert.ok(previewReq, 'Combine should request previewQueueCombine');
    const pausedReq = await page.evaluate(() => window.sent.find((m) => m.type === 'pauseTurnQueue' && m.paused === true));
    assert.ok(pausedReq, 'Opening Preview should auto-pause the queue');

    // Feed host preview response
    const built = qc.buildCombinedPrompt(initialTurns.slice(0, 3), { title: 'Sidebar card fixes' });
    await send({
      type: 'queueCompressPreview',
      requestId: previewReq.requestId,
      mode: 'manual',
      provider: 'groq',
      beforeCount: 4,
      afterCount: 2,
      groups: [{
        title: 'Sidebar card fixes',
        indices: [0, 1, 2],
        sourceIds: ['q-1', 'q-2', 'q-3'],
        modelId: 'claude-sonnet-5-5:high',
        text: built.text,
        attachments: built.attachments,
        sources: built.sources,
        reason: 'All three edit Liquid Glass sidebar card CSS',
        warnings: [],
      }],
      skipped: [{ index: 3, id: 'q-4', reason: 'Different model (Gemini 3 Pro)' }],
      note: '',
    });

    const modalSheet = page.locator('#queueCompressModal .fs-modal-sheet');
    await modalSheet.waitFor({ state: 'visible' });
    assert.match(await page.locator('#queueCompressModal .fs-modal-count').innerText(), /4 → 2 prompts/);

    // Both sides are visible immediately, with full originals and an editable result.
    assert.equal(await modalSheet.locator('.qc-sources').getAttribute('open'), '');
    assert.equal(await modalSheet.locator('.qc-source-list li').count(), 3);
    await modalSheet.screenshot({ path: path.join(outDir, `queue-compress-modal-${theme}${process.env.QC_WIDTH ? `-${process.env.QC_WIDTH}` : ''}.png`) });

    // Click Tighten wording and simulate host response + Revert to verbatim
    await modalSheet.locator('.qc-tighten-btn').click();
    const tightenReq = await page.evaluate(() => window.sent.find((m) => m.type === 'tightenQueueBundle'));
    assert.ok(tightenReq, 'Tighten wording should post tightenQueueBundle');
    await send({
      type: 'queueTightenResult',
      requestId: tightenReq.requestId,
      groupIndex: 0,
      provider: 'groq',
      text: 'Complete all 3 sidebar card fixes:\n\n1. Fix dark-mode padding [Attached: sidebar.png].\n2. Align badge spacing on narrow panes.\n3. Fix hover contrast on close buttons.',
    });
    assert.match(await modalSheet.locator('.qc-tighten-btn').innerText(), /Revert to verbatim/);
    await modalSheet.locator('.qc-tighten-btn').click();
    assert.match(await modalSheet.locator('.qc-tighten-btn').innerText(), /Tighten wording/);

    // Click Apply (4 -> 2)
    await modalSheet.locator('.qc-apply-btn').click();
    const applyReq = await page.evaluate(() => window.sent.find((m) => m.type === 'applyQueueCombine'));
    assert.ok(applyReq, 'Apply should post applyQueueCombine');
    assert.equal(applyReq.groups.length, 1);

    // Simulate host applying combine and pushing updated turnQueue with combined row
    const combinedTurn = {
      id: 'q-combined-1',
      modelId: 'claude-sonnet-5-5:high',
      text: built.text,
      files: initialTurns[0].files,
      combined: {
        title: 'Sidebar card fixes',
        by: 'auto',
        sources: built.sources,
      },
    };
    await send({
      type: 'turnQueue',
      chatId,
      turns: [combinedTurn, initialTurns[3]],
      order: ['turn:q-combined-1', 'turn:q-4'],
      paused: true,
    });
    await send({
      type: 'queueCombineApplied',
      requestId: applyReq.requestId,
      ok: true,
      beforeCount: 4,
      afterCount: 2,
      beforeTurns: initialTurns,
      beforeOrder: initialTurns.map((t) => `turn:${t.id}`),
      afterIds: ['q-combined-1'],
    });

    // Modal closed, auto-pause released, combined badge visible
    await page.locator('#queueCompressModal').waitFor({ state: 'hidden' });
    const resumedReq = await page.evaluate(() => window.sent.find((m) => m.type === 'pauseTurnQueue' && m.paused === false));
    assert.ok(resumedReq, 'Closing after apply must release auto-pause');
    const badge = page.locator('.turn-queue-combined-badge');
    await badge.waitFor({ state: 'visible' });
    assert.equal(await badge.innerText(), '3 prompts');
    if (theme === 'dark') {
      await page.locator('.turn-queue-strip').screenshot({ path: path.join(outDir, 'queue-compress-combined-dark.png') });
    }

    // The tag is a button: a click opens the same menu with Split back first
    await badge.click();
    const firstItem = page.locator('.image-context-item').first();
    await firstItem.waitFor({ state: 'visible' });
    assert.equal(await firstItem.getAttribute('data-action'), 'splitCombined');
    await page.keyboard.press('Escape');

    // Right-click combined row shows Split back into 3 prompts
    await page.locator('.turn-queue-item').first().click({ button: 'right' });
    const splitMenuBtn = page.locator('.image-context-item[data-action="splitCombined"]');
    await splitMenuBtn.waitFor({ state: 'visible' });
    assert.equal(await splitMenuBtn.innerText(), 'Split back into 3 prompts');
    await splitMenuBtn.click();
    const splitReq = await page.evaluate(() => window.sent.find((m) => m.type === 'splitCombinedTurn'));
    assert.ok(splitReq && splitReq.id === 'q-combined-1', 'Split back must post splitCombinedTurn');

    // Ctrl+Z triggers atomic batch undo (restoreQueuedBatch)
    await page.keyboard.press('Control+z');
    const undoReq = await page.evaluate(() => window.sent.find((m) => m.type === 'restoreQueuedBatch'));
    assert.ok(undoReq, 'Ctrl+Z after combine must post restoreQueuedBatch');
    assert.equal(undoReq.beforeTurns.length, 4);

    // Clicking Group similar header button triggers suggestQueueGroups
    await compactBtn.click();
    const suggestReq = await page.evaluate(() => window.sent.find((m) => m.type === 'suggestQueueGroups'));
    assert.ok(suggestReq, 'Header Group similar button must post suggestQueueGroups');
    await send({
      type: 'queueCompressPreview', requestId: suggestReq.requestId, mode: 'auto', beforeCount: 4,
      queue: initialTurns.map((turn, index) => ({ ...turn, index })), groups: qc.suggestGroupsDeterministic(initialTurns).groups,
    });
    assert.match(await modalSheet.locator('.qc-skipped-hint summary').innerText(), /Unchanged in both views · 1 prompt$/);
    await modalSheet.locator('.qc-skipped-hint summary').click();
    assert.match(await modalSheet.locator('.qc-skipped-hint li').innerText(), /Audit the model picker icons/);
    assert.equal(await page.evaluate(() => window.sent.filter(m => m.type === 'applyQueueCombine').length), 1, 'automatic grouping waits for confirmation');
    await page.keyboard.press('Escape');

    assert.deepEqual(errors, [], `No runtime page errors in ${theme} theme`);
    await page.close();
  }
  console.log('queue-compress-ui: dark + light passed');
} finally {
  await browser.close();
}
