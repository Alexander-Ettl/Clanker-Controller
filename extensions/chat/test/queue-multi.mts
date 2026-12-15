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
require('./model-fixture.ts').seedModels();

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
const { ChatWindowHost } = require('../extension.ts');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = path.resolve(fileURLToPath(new URL('../../../out/ui-review', import.meta.url)));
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

    // A plain click only highlights one row, and clicking another moves the highlight; nothing else happens.
    const selectedRows = () => page.locator('.turn-queue-item.is-selected');
    await rows.nth(2).click();
    assert.equal(await selectedRows().count(), 1);
    assert.ok(await rows.nth(2).evaluate((el) => el.classList.contains('is-selected')));
    await rows.nth(4).click();
    assert.equal(await selectedRows().count(), 1);
    assert.ok(await rows.nth(4).evaluate((el) => el.classList.contains('is-selected')));
    assert.equal(await page.locator('#promptInput').evaluate((el) => el.value || ''), '');
    await rows.nth(4).screenshot({ path: path.join(outDir, `queue-row-highlight-${theme}.png`) });
    // Clicking anywhere outside the prompt queue (transcript message or composer) clears the selection like a file list.
    await page.locator('#transcript .msg').first().click();
    assert.equal(await selectedRows().count(), 0, 'clicking the transcript clears queue selection');
    if (theme === 'light') await rows.nth(4).screenshot({ path: path.join(outDir, 'queue-row-unselected-light.png') });
    await rows.nth(2).click();
    assert.equal(await selectedRows().count(), 1);
    await page.locator('#promptInput').click();
    assert.equal(await selectedRows().count(), 0, 'clicking the composer clears queue selection');
    await rows.nth(4).click();
    assert.equal(await selectedRows().count(), 1);
    await page.keyboard.press('Escape');
    assert.equal(await selectedRows().count(), 0);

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
    const picker = page.locator('.image-context-menu.is-model-picker');
    await picker.waitFor({ state: 'visible' });
    assert.match(await picker.locator('.image-context-heading').innerText(), /3 queued prompts/);
    assert.equal(await page.locator('.model-menu.is-open').count(), 0, 'the composer menu stays closed');
    await page.waitForTimeout(300);
    if (theme === 'dark') await picker.screenshot({ path: path.join(outDir, `queue-multi-model-${theme}.png`) });
    await picker.locator('.image-context-item', { hasText: 'Opus' }).first().click();
    const sentModels = await lastMsg('setQueuedModels');
    assert.equal(sentModels.changes.length, 3);
    assert.ok(sentModels.changes.every((c) => /opus/i.test(c.modelId)));
    const labels = await page.evaluate(() => [...document.querySelectorAll('.turn-queue-item .model-pill-label')].map((el) => el.textContent));
    assert.equal(labels.filter((l) => /Opus/i.test(l)).length, 3, `three rows now show Opus: ${labels.join(', ')}`);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(150);
    const undone = await lastMsg('setQueuedModels');
    assert.ok(undone.changes.every((c) => c.modelId === 'claude-sonnet-5-5:high'), 'Ctrl+Z restores the previous model');
    if (theme === 'dark') {
      await page.keyboard.press('Control+z'); // nothing else to undo; harmless
    }

    // Clicking a model pill opens the same small menu in place (no composer edit); with a selection it covers every selected prompt.
    await page.keyboard.press('Escape');
    await rows.nth(0).locator('.model-pill').click();
    const pillPicker = page.locator('.image-context-menu.is-model-picker');
    await pillPicker.waitFor({ state: 'visible' });
    assert.match(await pillPicker.locator('.image-context-heading').innerText(), /this prompt/);
    assert.equal(await page.locator('.turn-queue-item.is-editing').count(), 0, 'the pill does not open the composer editor');
    await pillPicker.locator('.image-context-item', { hasText: 'Opus' }).first().click();
    assert.equal((await lastMsg('setQueuedModels')).changes.length, 1);
    await rows.nth(1).click({ modifiers: ['Control'] });
    await rows.nth(2).click({ modifiers: ['Control'] });
    await rows.nth(2).locator('.model-pill').click();
    assert.match(await page.locator('.image-context-heading').innerText(), /2 queued prompts/);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // Scheduled rows remain selectable and reorderable even when there are zero queued prompts.
    const tasks = ['Review the release notes', 'Check the attached screenshot', 'Verify the setup guide', 'Update the changelog']
      .map((prompt, i) => ({
        id: `s-${i}`, chatId, prompt, model: 'claude', modelId: initialTurns[0].modelId,
        status: 'pending', dispatchTrigger: 'fixed-time', dispatchTime: new Date(Date.now() + 1800000).toISOString(),
      }));
    await page.keyboard.press('Escape');
    await send({ type: 'turnQueue', chatId, turns: [], order: tasks.map(task => `scheduled:${task.id}`), paused: true });
    await send({ type: 'schedulerQueue', queue: tasks });
    const scheduledRow = id => page.locator(`[data-queue-key="scheduled:${id}"]`);
    await scheduledRow('s-1').click({ modifiers: ['Control'] });
    await scheduledRow('s-3').click({ modifiers: ['Shift'] });
    assert.equal(await page.locator('.turn-queue-item.is-selected').count(), 3);
    assert.equal(await page.locator('.qc-combine-btn').isVisible(), false);
    assert.equal(await page.getByText('Scheduled prompts cannot be combined with queued prompts.').count(), 0);
    await page.getByRole('button', { name: 'Move 3 to top' }).click();
    assert.deepEqual((await lastMsg('reorderScheduledTasks')).ids, ['s-1', 's-2', 's-3', 's-0']);
    assert.deepEqual((await lastMsg('setQueueOrder')).order, ['scheduled:s-1', 'scheduled:s-2', 'scheduled:s-3', 'scheduled:s-0']);
    assert.equal(await page.locator('.turn-queue-item.is-selected').count(), 3);
    if (theme === 'dark') await page.locator('.turn-queue-strip').screenshot({ path: path.join(outDir, 'scheduled-multi-selection.png'), animations: 'disabled' });

    await page.keyboard.press('Escape');
    const mixedOrder = ['scheduled:s-1', 'turn:s-1', 'scheduled:s-2', 'scheduled:s-3', 'scheduled:s-0'];
    await send({ type: 'turnQueue', chatId, turns: [{ ...initialTurns[0], id: 's-1' }], order: mixedOrder, paused: true });
    await scheduledRow('s-1').click({ modifiers: ['Control'] });
    await scheduledRow('s-2').click({ modifiers: ['Shift'] });
    assert.deepEqual(await page.locator('.turn-queue-item.is-selected').evaluateAll(items => items.map(item => item.dataset.queueKey)), mixedOrder.slice(0, 3));
    assert.equal(await page.locator('.qc-combine-btn').isVisible(), false, 'a mixed range keeps its scheduled and queued identities');
    // Change model on a mixed selection: queued and scheduled rows all get the pick, even ones already on it, and nothing opens the composer.
    for (const pass of [1, 2]) {
      await scheduledRow('s-2').click({ button: 'right' });
      await page.locator('.image-context-item[data-action="changeModelSelected"]').click();
      await page.locator('.image-context-menu.is-model-picker').waitFor({ state: 'visible' });
      await page.locator('.image-context-menu.is-model-picker .image-context-item').first().click();
      const q = await lastMsg('setQueuedModels'); const sc = await lastMsg('setScheduledModels');
      assert.equal(q.changes.length, 1, `pass ${pass}: queued prompt`); assert.equal(sc.changes.length, 2, `pass ${pass}: scheduled prompts`);
      assert.ok([...q.changes, ...sc.changes].every((c) => c.modelId === 'auto'), `pass ${pass}: everyone is Auto`);
      assert.equal(await page.locator('.turn-queue-item.is-editing').count(), 0, 'the composer stays closed');
    }
    const mixedGrab = await scheduledRow('s-2').boundingBox();
    const mixedBottom = await scheduledRow('s-0').boundingBox();
    await page.mouse.move(mixedGrab.x + 120, mixedGrab.y + mixedGrab.height / 2);
    await page.mouse.down();
    await page.mouse.move(mixedGrab.x + 120, mixedBottom.y + mixedBottom.height - 2, { steps: 12 });
    assert.equal(await page.locator('.turn-queue-drag-count').innerText(), '3');
    await page.mouse.up();
    assert.deepEqual((await lastMsg('setQueueOrder')).order, [...mixedOrder.slice(3), ...mixedOrder.slice(0, 3)]);
    // Speed and truth: 25 queued + 25 scheduled prompts change model in under 100 ms on screen, and a stale host snapshot cannot undo the pick.
    await page.keyboard.press('Escape');
    const bigTurns = Array.from({ length: 25 }, (_, i) => ({ id: `b-${i}`, modelId: 'claude-sonnet-5-5:high', text: `Prompt ${i}.`, files: [] }));
    const bigTasks = Array.from({ length: 25 }, (_, i) => ({ id: `bs-${i}`, chatId, prompt: `Sched ${i}`, model: 'claude', modelId: 'claude-sonnet-5-5:high', status: 'pending', dispatchTrigger: 'fixed-time', dispatchTime: new Date(Date.now() + 1800000).toISOString() }));
    const bigOrder = [...bigTurns.map((t) => `turn:${t.id}`), ...bigTasks.map((t) => `scheduled:${t.id}`)];
    await send({ type: 'turnQueue', chatId, turns: bigTurns, order: bigOrder, paused: true });
    await send({ type: 'schedulerQueue', queue: bigTasks });
    const bigRows = page.locator('.turn-queue-item');
    await bigRows.first().click();
    await bigRows.last().click({ modifiers: ['Shift'] });
    assert.equal(await page.locator('.turn-queue-item.is-selected').count(), 50);
    await bigRows.nth(3).click({ button: 'right' });
    await page.locator('.image-context-item[data-action="changeModelSelected"]').click();
    await page.locator('.image-context-menu.is-model-picker').waitFor({ state: 'visible' });
    const ms = await page.evaluate(() => new Promise((resolve) => {
      const item = document.querySelector('.image-context-menu.is-model-picker .image-context-item');
      const t0 = performance.now();
      item.click();
      const done = () => {
        const labels = [...document.querySelectorAll('.turn-queue-item .model-pill-label')].map((el) => el.textContent);
        return labels.length === 50 && labels.every((l) => /Auto/i.test(l));
      };
      if (done()) return resolve(performance.now() - t0);
      const timer = setInterval(() => { if (done()) { clearInterval(timer); resolve(performance.now() - t0); } }, 4);
      setTimeout(() => { clearInterval(timer); resolve(9999); }, 3000);
    }));
    assert.ok(ms < 100, `50 prompts changed on screen in ${ms.toFixed(0)} ms`);
    await send({ type: 'schedulerQueue', queue: bigTasks }); // the host has not applied the change yet: old model comes back
    await send({ type: 'turnQueue', chatId, turns: bigTurns, order: bigOrder, paused: true });
    await page.waitForTimeout(150);
    const bigAfter = await page.evaluate(() => [...document.querySelectorAll(".turn-queue-item .model-pill-label")].map((el) => el.textContent));
    assert.ok(bigAfter.length === 50 && bigAfter.every((l) => /Auto/i.test(l)), 'a stale host snapshot does not undo the pick');
    console.log(`queue-multi: 50 prompts changed in ${ms.toFixed(0)} ms (${theme})`);
    assert.deepEqual(errors, [], `No runtime page errors in ${theme} theme`);
    await page.close();
  }
  console.log('queue-multi: dark + light passed');
} finally {
  await browser.close();
}
