// Playwright check for acting on several queued prompts at once: dragging a selection as one stack and changing its model.
// (original header of the harness this was cut from:)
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

const models = ['claude-sonnet-5-5:high', 'claude-sonnet-5-5:high', 'claude-sonnet-5-5:high', 'claude-sonnet-5-5:high', 'claude-sonnet-5-5:high', 'claude-sonnet-5-5:high', 'claude-sonnet-5-5:high', 'claude-sonnet-5-5:high'];
const titles = ['Fix padding on sidebar cards', 'Align badge spacing', 'Raise hover contrast on close buttons', 'Audit the model picker icons', 'Tighten the queue header', 'Add a focus ring to the composer', 'Round the attachment chips', 'Check the light theme borders'];
const initialTurns = titles.map((text, i) => ({ id: `q-${i + 1}`, modelId: models[i], text: `${text}.`, files: [] }));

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
    const chatId = `multi-${theme}`;
    await send({ type: 'chatLoaded', running: null, chat: { id: chatId, modelId: 'claude-sonnet-5-5:high', messages: [{ role: 'user', text: 'Working.' }] } });
    await send({ type: 'turnQueue', chatId, turns: initialTurns, order: initialTurns.map((t) => `turn:${t.id}`), paused: false });
    const rows = page.locator('.turn-queue-item');
    await rows.nth(7).waitFor();
    const texts = () => page.evaluate(() => [...document.querySelectorAll('.turn-queue-item .turn-queue-text')].map((el) => el.textContent.replace(/\.$/, '')));
    const lastMsg = (type) => page.evaluate((t) => [...window.sent].reverse().find((m) => m.type === t), type);

    // Select the bottom three with click + Shift+click, then drag the middle one to the top: all three travel together.
    await rows.nth(5).click({ modifiers: ['Control'] });
    await rows.nth(7).click({ modifiers: ['Shift'] });
    assert.equal(await page.locator('.turn-queue-item.is-selected').count(), 3);
    const grab = await rows.nth(6).boundingBox();
    const top = await rows.nth(0).boundingBox();
    await page.mouse.move(grab.x + 200, grab.y + grab.height / 2);
    await page.mouse.down();
    await page.mouse.move(grab.x + 200, grab.y - 60, { steps: 6 });
    await page.mouse.move(grab.x + 200, top.y + 6, { steps: 10 });
    await page.waitForTimeout(450);
    assert.equal(await page.locator('.turn-queue-item.is-drag-follower').count(), 2, 'the other picked rows fold into the grabbed one');
    assert.equal(await page.locator('.turn-queue-drag-count').innerText(), '3');
    if (theme === 'dark') await page.locator('.turn-queue-strip').screenshot({ path: path.join(outDir, 'queue-multi-drag-dark.png') });
    await page.mouse.up();
    await page.waitForTimeout(500);
    assert.deepEqual((await texts()).slice(0, 4), ['Add a focus ring to the composer', 'Round the attachment chips', 'Check the light theme borders', 'Fix padding on sidebar cards']);
    const reorder = await lastMsg('reorderQueuedTurns');
    assert.deepEqual(reorder.ids.slice(0, 4), ['q-6', 'q-7', 'q-8', 'q-1']);
    assert.equal(await page.locator('.turn-queue-item.is-selected').count(), 3, 'the selection survives the move');
    assert.equal(await page.locator('.turn-queue-item.is-dragging, .turn-queue-item.is-drag-follower').count(), 0);

    // Gathering: picked rows that were apart land next to each other at the drop point.
    await page.keyboard.press('Escape');
    await rows.nth(1).click({ modifiers: ['Control'] });
    await rows.nth(4).click({ modifiers: ['Control'] });
    const g1 = await rows.nth(1).boundingBox();
    const bottom = await rows.nth(7).boundingBox();
    await page.mouse.move(g1.x + 200, g1.y + g1.height / 2);
    await page.mouse.down();
    await page.mouse.move(g1.x + 200, g1.y + 40, { steps: 5 });
    await page.mouse.move(g1.x + 200, bottom.y + bottom.height, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    const after = await texts();
    assert.deepEqual(after.slice(-2), ['Round the attachment chips', 'Align badge spacing'], `picked rows gather at the drop point: ${after.join(' | ')}`);

    // Move to top from the menu.
    await page.keyboard.press('Escape');
    await rows.nth(3).click({ modifiers: ['Control'] });
    await rows.nth(5).click({ modifiers: ['Control'] });
    const wantTop = [(await texts())[3], (await texts())[5]];
    await rows.nth(3).click({ button: 'right' });
    await page.locator('.image-context-item[data-action="moveSelectedTop"]').click();
    await page.waitForTimeout(500);
    assert.deepEqual((await texts()).slice(0, 2), wantTop);

    // Change the model of the three selected prompts from the context menu.
    await page.keyboard.press('Escape');
    await rows.nth(2).click({ modifiers: ['Control'] });
    await rows.nth(4).click({ modifiers: ['Shift'] });
    assert.equal(await page.locator('.turn-queue-item.is-selected').count(), 3);
    await rows.nth(3).click({ button: 'right' });
    const changeItem = page.locator('.image-context-item[data-action="changeModelSelected"]');
    assert.match(await changeItem.innerText(), /Change model for 3 prompts/);
    await changeItem.click();
    const menu = page.locator('#modelMenu, .model-menu.is-open').first();
    await page.locator('.model-bulk-head').waitFor({ state: 'visible' });
    assert.match(await page.locator('.model-bulk-head').innerText(), /3 queued prompts/);
    await page.waitForTimeout(700);
    if (theme === 'dark') await page.screenshot({ path: path.join(outDir, `queue-multi-model-${theme}.png`), clip: { x: 0, y: 190, width: 820, height: 630 } });
    const target = page.locator('.model-option', { hasText: 'Opus' }).first();
    const targetId = await target.getAttribute('data-model-id');
    await target.click();
    const sentModels = await lastMsg('setQueuedModels');
    assert.equal(sentModels.changes.length, 3);
    assert.ok(sentModels.changes.every((c) => c.modelId === targetId));
    const labels = await page.evaluate(() => [...document.querySelectorAll('.turn-queue-item .model-pill-label')].map((el) => el.textContent));
    assert.equal(labels.filter((l) => /Opus/i.test(l)).length, 3, `three rows now show Opus: ${labels.join(', ')}`);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(150);
    const undone = await lastMsg('setQueuedModels');
    assert.ok(undone.changes.every((c) => c.modelId === 'claude-sonnet-5-5:high'), 'Ctrl+Z restores the previous model');
    if (theme === 'dark') {
      await page.keyboard.press('Control+z'); // nothing else to undo; harmless
    }

    assert.deepEqual(errors, [], `No runtime page errors in ${theme} theme`);
    await page.close();
  }
  console.log('queue-multi: dark + light passed');
} finally {
  await browser.close();
}
