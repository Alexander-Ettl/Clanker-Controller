import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const { SchedulerQueue } = require('../lib/scheduler-queue');

// 1. Unit-verify SchedulerQueue.restore brings a cancelled scheduled prompt back at its exact index.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-sched-restore-'));
  try {
    const sq = new SchedulerQueue({ workspaceDir: tmp, sessionDir: path.join(tmp, 'session') });
    const t1 = await sq.enqueue({ model: 'claude', prompt: 'First scheduled', chatId: 'c1', dispatchTrigger: 'quota-reset' });
    const t2 = await sq.enqueue({ model: 'claude', prompt: 'Second scheduled', chatId: 'c1', dispatchTrigger: 'quota-reset' });
    const t3 = await sq.enqueue({ model: 'claude', prompt: 'Third scheduled', chatId: 'c1', dispatchTrigger: 'quota-reset' });
    await sq.dequeue(t2.id);
    assert.deepEqual((await sq.getQueue()).filter(t => t.status === 'pending').map(t => t.id), [t1.id, t3.id]);
    assert.equal(await sq.restore(t2.id), true);
    assert.deepEqual((await sq.getQueue()).filter(t => t.status === 'pending').map(t => t.id), [t1.id, t2.id, t3.id], 'restored scheduled task returns to its exact original slot');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 2. Playwright UI verification: hover move up/down + right-click 7-item menu + double-click edit + Ctrl+Z delete undo.
const uri = file => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = fileURLToPath(new URL('../../out/ui-review/queue-actions/', import.meta.url));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: { sidebar: true }, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: value => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 680 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(`${origin}/**`, route => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.addInitScript(() => {
    window.sent = [];
    window.copied = [];
    window.acquireVsCodeApi = () => ({ postMessage(message) { window.sent.push(message); }, getState: () => ({}), setState() {} });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => { window.copied.push(text); } },
    });
  });
  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  await page.evaluate(() => { document.body.classList.add('vscode-light'); document.body.classList.remove('vscode-dark'); });
  const send = message => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message);

  const turns = [
    { id: 'q1', text: 'First queued prompt about layouts', modelId: 'gemini-3.8-flash-high', files: [], attachments: [] },
    { id: 'q2', text: "I'm still confused by the agents panel. The prompt is rendered...", modelId: 'gemini-3.8-flash-high', files: [{ path: '/tmp/shot.png', name: 'shot.png', mime: 'image/png' }], attachments: ['/tmp/shot.png'] },
    { id: 'q3', text: 'Third queued prompt for verification', modelId: 'auto', files: [], attachments: [] },
  ];
  await send({ type: 'chatLoaded', chat: { id: 'q-chat', messages: [{ role: 'user', text: 'Working' }], turnQueue: { turns, paused: true } } });
  await send({ type: 'turnQueue', chatId: 'q-chat', turns: structuredClone(turns), paused: true });
  await page.waitForTimeout(260);

  // 1. Hover middle row: Prompt actions and Send Now are the only controls on the row (no up, down, delete or edit buttons).
  const row2 = page.locator('.turn-queue-item[data-id="q2"]');
  await row2.hover();
  await page.waitForTimeout(240);
  const actionLabels = await row2.locator('.turn-queue-actions button').evaluateAll(btns => btns.map(b => b.getAttribute('aria-label')));
  assert.deepEqual(actionLabels, ['Prompt actions', 'Send Now']);
  assert.equal(await row2.locator('.turn-queue-actions button[aria-label="Move back into the composer"]').count(), 0, 'inline edit button is removed');

  // Capture hovered row screenshot
  const rowBox = await row2.boundingBox();
  await page.screenshot({
    path: path.join(outDir, 'queue-hover-light.png'),
    clip: { x: Math.max(0, Math.floor(rowBox.x - 6)), y: Math.max(0, Math.floor(rowBox.y - 6)), width: Math.ceil(rowBox.width + 12), height: Math.ceil(rowBox.height + 12) },
  });

  // 2. Right-click the middle row and check the queue and title actions.
  await row2.locator('.turn-queue-text').click({ button: 'right' });
  await page.waitForTimeout(160);
  const menu = page.locator('.image-context-menu');
  assert.equal(await menu.isVisible(), true);
  const menuTexts = await menu.locator('.image-context-item span').allTextContents();
  assert.deepEqual(menuTexts, ['Move up', 'Move down', 'Edit', 'Delete', 'Send', 'Copy', 'Change model', 'Rename prompt…', 'Generate title with AI', 'Select prompt']);

  const menuBox = await menu.boundingBox();
  const stripBox = await page.locator('.turn-queue-strip').boundingBox();
  const clipX = Math.max(0, Math.floor(Math.min(stripBox.x, menuBox.x) - 8));
  const clipY = Math.max(0, Math.floor(Math.min(stripBox.y, menuBox.y) - 8));
  const clipRight = Math.min(640, Math.ceil(Math.max(stripBox.x + stripBox.width, menuBox.x + menuBox.width) + 8));
  const clipBottom = Math.min(680, Math.ceil(Math.max(stripBox.y + stripBox.height, menuBox.y + menuBox.height) + 8));
  await page.screenshot({
    path: path.join(outDir, 'queue-context-menu-light.png'),
    clip: { x: clipX, y: clipY, width: clipRight - clipX, height: clipBottom - clipY },
  });

  // 3. Test Copy from context menu.
  await menu.locator('[data-action="copy"]').click();
  assert.equal(await page.evaluate(() => window.copied.at(-1)), turns[1].text);

  // 4. Test Move up from the menu -> q2 moves to index 0, then Move down puts it back at index 1.
  await row2.locator('.turn-queue-text').click({ button: 'right' });
  await page.locator('.image-context-menu [data-action="moveUp"]').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await page.locator('.turn-queue-item').evaluateAll(rs => rs.map(r => r.dataset.id)), ['q2', 'q1', 'q3']);
  await page.locator('.turn-queue-item[data-id="q2"] .turn-queue-text').click({ button: 'right' });
  await page.locator('.image-context-menu [data-action="moveDown"]').click();
  await page.waitForTimeout(120);
  assert.deepEqual(await page.locator('.turn-queue-item').evaluateAll(rs => rs.map(r => r.dataset.id)), ['q1', 'q2', 'q3']);

  // 5. Delete the middle prompt (#2) from the menu, then press Ctrl+Z -> restored to exact slot #2 with attachments intact!
  await page.locator('.turn-queue-item[data-id="q2"] .turn-queue-text').click({ button: 'right' });
  await page.locator('.image-context-menu [data-action="delete"]').click();
  await page.waitForTimeout(80);
  assert.deepEqual(await page.locator('.turn-queue-item').evaluateAll(rs => rs.map(r => r.dataset.id)), ['q1', 'q3']);
  assert.equal(await page.evaluate(() => window.sent.filter(m => m.type === 'removeAttachment').length), 0, 'attachments stay intact so Ctrl+Z can restore them');

  await page.keyboard.press('Control+z');
  await page.waitForTimeout(100);
  assert.deepEqual(await page.locator('.turn-queue-item').evaluateAll(rs => rs.map(r => r.dataset.id)), ['q1', 'q2', 'q3'], 'Ctrl+Z restores deleted prompt to exact original slot #2');
  const restoreMsg = await page.evaluate(() => window.sent.findLast(m => m.type === 'restoreQueuedTurn'));
  assert.equal(restoreMsg.turn.id, 'q2');
  assert.equal(restoreMsg.index, 1);
  assert.deepEqual(restoreMsg.turn.attachments, ['/tmp/shot.png']);

  // 6. Test Change model from right-click menu opens the floating queue model picker and updates the row.
  await page.locator('.turn-queue-item[data-id="q2"] .turn-queue-text').click({ button: 'right' });
  await page.locator('.image-context-menu [data-action="changeModel"]').click();
  await page.waitForTimeout(160);
  const picker = page.locator('.image-context-menu.is-model-picker');
  assert.equal(await picker.isVisible(), true, 'Change model opens the queue model picker');
  await picker.locator('[data-action="queueModel"]').first().click();
  await page.waitForTimeout(160);
  assert.equal(await page.evaluate(() => window.sent.some(m => m.type === 'setQueuedTurnModels' || m.type === 'setQueuedModels')), true, 'picking a model updates the queued turn');

  // 7. Test Delete via right-click menu on a scheduled prompt -> Ctrl+Z sends restoreScheduledTask!
  const sched = { id: 's1', chatId: 'q-chat', model: 'claude', prompt: 'Scheduled nightly check', status: 'pending', dispatchTrigger: 'quota-reset', attachments: [] };
  await send({ type: 'schedulerQueue', queue: [sched] });
  await page.waitForTimeout(100);
  await page.locator('.turn-queue-item[data-task-id="s1"] .turn-queue-text').click({ button: 'right' });
  await page.locator('.image-context-menu [data-action="delete"]').click();
  await page.waitForTimeout(80);
  assert.equal(await page.evaluate(() => window.sent.findLast(m => m.type === 'cancelScheduledTask')?.taskId), 's1');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(80);
  assert.equal(await page.evaluate(() => window.sent.findLast(m => m.type === 'restoreScheduledTask')?.taskId), 's1');

  assert.deepEqual(errors, [], 'zero page errors');
  console.log('queue-context-undo ok');
} finally {
  await browser.close();
}
