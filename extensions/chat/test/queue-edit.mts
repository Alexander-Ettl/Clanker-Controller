import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture.ts').seedModels();
const uri = file => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension.ts');
Module._load = originalLoad;
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: {}, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: value => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 480, height: 900 } });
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
    window.acquireVsCodeApi = () => ({ postMessage(message) { window.sent.push(message); }, getState: () => ({}), setState() {} });
  });
  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  const send = message => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message);

  const draftInput = page.locator('#promptInput');
  await send({ type: 'chatLoaded', chat: { id: 'draft-chat', messages: [], draft: 'Stored unsent text' } });
  assert.equal(await draftInput.inputValue(), 'Stored unsent text');
  assert.equal(await page.evaluate(() => window.sent.some(item => item.type === 'saveDraft' && item.userInput)), false, 'restoring a draft is not a user input event');
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  assert.equal(await page.evaluate(() => window.sent.some(item => item.type === 'saveDraft' && item.userInput)), false, 'layout changes are not user input');
  await draftInput.fill('Edited unsent text');
  assert.deepEqual(await page.evaluate(() => window.sent.filter(item => item.type === 'saveDraft').at(-1)), { type: 'saveDraft', chatId: 'draft-chat', text: 'Edited unsent text', attachments: [], userInput: true });
  await send({ type: 'chatLoaded', chat: { id: 'other-chat', messages: [], draft: 'Other stored text' } });
  assert.deepEqual(await page.evaluate(() => window.sent.filter(item => item.type === 'saveDraft').at(-1)), { type: 'saveDraft', chatId: 'other-chat', text: 'Other stored text', attachments: [] });
  await send({ type: 'chatLoaded', chat: { id: 'draft-chat', messages: [], draft: 'Stored unsent text' } });
  assert.equal(await draftInput.inputValue(), 'Edited unsent text');
  await draftInput.fill('');
  assert.equal(await page.evaluate(() => window.sent.filter(item => item.type === 'saveDraft').at(-1).text), '');
  await send({ type: 'chatLoaded', chat: { id: 'untouched-chat', messages: [], draft: '', hasTypedMessage: true } });
  assert.equal(await draftInput.inputValue(), '');
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  assert.equal(await page.evaluate(() => window.sent.some(item => item.type === 'saveDraft' && item.chatId === 'untouched-chat' && item.userInput)), false, 'opening an empty chat does not count as typing');
  await send({ type: 'chatLoaded', chat: { id: 'queue-chat', modelId: 'auto', messages: [], turnQueue: { turns: [], paused: true } } });
  const image = { path: '/attachments/qt.png', name: 'qt.png', mimeType: 'image/png', uri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ZL8AAAAASUVORK5CYII=' };
  const turns = [
    { id: 'qt', text: 'Qt picture task', modelId: 'gpt-6.1-sol-high', attachments: [image.path], files: [image] },
    { id: 'other', text: 'Separate task', modelId: 'auto', attachments: [], files: [] },
  ];
  image.size = 68;
  image.mime = 'image/png';
  await send({ type: 'prefillPrompt', text: 'Forked prompt with image', files: [image] });
  assert.equal(await draftInput.inputValue(), 'Forked prompt with image');
  assert.equal(await page.locator('.attachment-strip .attachment-chip').count(), 1);
  await page.locator('.compose-row').screenshot({ path: 'out/ui-review/revert-attachments.png', animations: 'disabled' });
  await draftInput.press('Enter');
  const forkSend = await page.evaluate(() => window.sent.findLast(item => item.type === 'send'));
  assert.equal(forkSend.text, 'Forked prompt with image');
  assert.deepEqual(forkSend.attachments, [image.path]);
  await send({ type: 'chatLoaded', chat: { id: 'queue-chat', modelId: 'auto', messages: [], turnQueue: { turns: [], paused: true } } });
  await send({ type: 'prefillPrompt', text: 'Another fork', files: [image] });
  await send({ type: 'prefillPrompt', text: 'Text-only fork', files: [] });
  assert.equal(await page.locator('.attachment-strip .attachment-chip').count(), 0);
  await page.evaluate(() => { window.sent = []; });
  await send({ type: 'turnQueue', chatId: 'queue-chat', turns, paused: true });
  const input = page.locator('#promptInput');
  await input.fill('Unsent composer draft');
  const edit = async (id) => {
    const row = page.locator('.turn-queue-item[data-id="' + id + '"]');
    await row.locator('.turn-queue-text').dblclick();
  };
  await edit('qt');
  assert.equal(await input.inputValue(), 'Qt picture task');
  assert.equal(await page.locator('.attachment-strip .attachment-chip').count(), 1);
  await input.fill('Qt picture task edited');
  await edit('other');
  assert.equal(await input.inputValue(), 'Separate task');
  assert.equal(await page.locator('.attachment-strip .attachment-chip').count(), 0);
  const savedQt = await page.evaluate(() => window.sent.filter(item => item.type === 'editQueuedTurn' && item.turn.id === 'qt' && !item.editing).at(-1));
  assert.equal(savedQt.turn.text, 'Qt picture task edited');
  assert.deepEqual(savedQt.turn.attachments, [image.path]);
  assert.equal(savedQt.turn.modelId, 'gpt-6.1-sol-high');
  await input.fill('Separate task edited');
  await edit('qt');
  assert.equal(await input.inputValue(), 'Qt picture task edited');
  assert.equal(await page.locator('.attachment-strip .attachment-chip').count(), 1);
  const savedOther = await page.evaluate(() => window.sent.filter(item => item.type === 'editQueuedTurn' && item.turn.id === 'other' && !item.editing).at(-1));
  assert.equal(savedOther.turn.text, 'Separate task edited');
  assert.deepEqual(savedOther.turn.attachments, []);
  await input.press('Enter');
  assert.equal(await input.inputValue(), 'Unsent composer draft', 'the unrelated draft is restored separately');
  assert.equal(await page.locator('.attachment-strip .attachment-chip').count(), 0);
  assert.equal(await page.evaluate(() => window.sent.filter(item => item.type === 'queueTurn' || item.type === 'removeQueuedTurn').length), 0, 'edits never remove/reappend queue entries');

  await send({ type: 'restoreScheduledDraft', taskId: 'scheduled-qt', text: 'Scheduled Qt', modelId: 'gpt-6.1-sol-high', files: [image] });
  await input.fill('Scheduled Qt edited');
  await send({ type: 'restoreScheduledDraft', taskId: 'scheduled-other', text: 'Scheduled other', modelId: 'auto', files: [] });
  assert.equal(await input.inputValue(), 'Scheduled other');
  assert.equal(await page.locator('.attachment-strip .attachment-chip').count(), 0);
  const savedSchedule = await page.evaluate(() => window.sent.filter(item => item.type === 'saveScheduledDraft' && item.taskId === 'scheduled-qt' && !item.editing).at(-1));
  assert.equal(savedSchedule.turn.text, 'Scheduled Qt edited');
  assert.deepEqual(savedSchedule.turn.attachments, [image.path]);
  await input.fill('Scheduled other edited');
  await page.locator('#sendBtn').click();
  assert.equal(await input.inputValue(), 'Unsent composer draft');
  await send({ type: 'turnQueue', chatId: 'queue-chat', turns, paused: true });
  await edit('other');
  await input.fill('Schedule the edited task');
  await page.locator('#scheduleBtn').click();
  await page.locator('#sendBtn').click();
  const converted = await page.evaluate(() => window.sent.filter(item => item.type === 'scheduleQueuedTurn').at(-1));
  assert.equal(converted.id, 'other');
  assert.equal(converted.turn.text, 'Schedule the edited task');
  assert.equal(converted.task.dispatchTrigger, 'quota-reset');

  // Emptying a queued prompt (no text, no files) and saving it deletes the prompt; it is never saved or sent empty.
  await send({ type: 'turnQueue', chatId: 'queue-chat', turns, paused: true });
  await page.evaluate(() => { window.sent = []; });
  await edit('qt');
  await input.fill('');
  await page.locator('#sendBtn').click(); // the picture is still attached, so this saves instead of deleting
  assert.equal(await page.evaluate(() => window.sent.filter(item => item.type === 'removeQueuedTurn').length), 0, 'a prompt with only a picture is kept');
  assert.equal(await page.evaluate(() => window.sent.filter(item => item.type === 'editQueuedTurn' && !item.editing).length), 1);
  await send({ type: 'turnQueue', chatId: 'queue-chat', turns, paused: true });
  await edit('qt');
  await input.fill('');
  await page.getByRole('button', { name: /^Remove qt\.png/ }).click();
  await page.locator('#sendBtn').click();
  assert.deepEqual(await page.evaluate(() => window.sent.filter(item => item.type === 'removeQueuedTurn').map(item => item.id)), ['qt']);
  assert.equal(await page.evaluate(() => window.sent.filter(item => item.type === 'editQueuedTurn' && !item.editing).length), 1, 'the emptied prompt is not saved');
  await send({ type: 'turnQueue', chatId: 'queue-chat', turns: [turns[1]], paused: true });
  await edit('other');
  await input.fill('');
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => window.sent.filter(item => item.type === 'removeQueuedTurn').map(item => item.id)), ['qt', 'other']);

  const limit = { role: 'assistant', agent: 'claude', text: 'I was checking the code. '.repeat(25) + "\nYou've hit your session limit · resets 2:10pm" };
  await send({ type: 'chatLoaded', chat: { id: 'queue-chat', modelId: 'claude-sonnet-5-5-high', messages: [{ role: 'user', text: 'Original task' }, limit] } });
  assert.equal(await page.locator('.continue-at-reset').count(), 1, 'partial replies also offer Continue after reload');
  await send({ type: 'schedulerQueue', queue: [{ id: 'continued', chatId: 'queue-chat', model: 'claude', prompt: 'continue', status: 'pending', dispatchTrigger: 'quota-reset', attachments: [] }] });
  assert.equal(await page.locator('.continue-at-reset').count(), 0);
  await send({ type: 'schedulerQueue', queue: [] });
  await send({ type: 'chatLoaded', chat: { id: 'queue-chat', modelId: 'claude-sonnet-5-5-high', messages: [{ role: 'user', text: 'Original task' }, limit, { role: 'user', text: 'continue', scheduled: true }] } });
  assert.equal(await page.locator('.continue-at-reset').count(), 0, 'a sent Continue remains suppressed after restart');
  await send({ type: 'queueUsageWarning', chatId: 'queue-chat', id: 'other', agent: 'claude', text: 'Claude is out of usage. The prompt is still queued.' });
  await send({ type: 'queueUsageWarning', chatId: 'queue-chat', id: 'other', agent: 'claude', text: 'Claude is out of usage. The prompt is still queued.' });
  assert.equal(await page.locator('.queue-usage-warning').count(), 1, 'retry warnings do not stack');
  await page.getByRole('button', { name: 'Schedule at reset', exact: true }).click();
  assert.equal(await page.evaluate(() => window.sent.filter(item => item.type === 'scheduleQueuedTurn').at(-1).id), 'other');

  // Sending with a different model while scheduled prompts wait in this chat queues at #5 instead of sending immediately.
  const resetAt = new Date(Date.now() + 7080000).toISOString();
  await send({ type: 'chatLoaded', chat: { id: 'queue-order-chat', modelId: 'gemini-3.8-flash-high', messages: [{ role: 'user', text: 'Work in progress' }] } });
  await send({ type: 'quotas', quotas: { claude: { remaining: 0, resetsAt: Date.now() / 1000 + 7080 }, gemini: { remaining: 90, resetsAt: Date.now() / 1000 + 18000 } } });
  await send({
    type: 'schedulerQueue',
    queue: [
      { id: 's1', chatId: 'queue-order-chat', model: 'claude', modelId: 'claude-sonnet-5-5-high', prompt: 'continue', status: 'pending', dispatchTrigger: 'quota-reset', notBefore: resetAt, attachments: [] },
      { id: 's2', chatId: 'queue-order-chat', model: 'claude', modelId: 'claude-opus-5-5-medium', prompt: 'Deduplicate identical file previews', status: 'pending', dispatchTrigger: 'quota-reset', notBefore: resetAt, attachments: [] },
      { id: 's3', chatId: 'queue-order-chat', model: 'claude', modelId: 'claude-opus-5-5-medium', prompt: 'Redesign attached audio clip quote cards', status: 'pending', dispatchTrigger: 'quota-reset', notBefore: resetAt, attachments: [] },
      { id: 's4', chatId: 'queue-order-chat', model: 'claude', modelId: 'claude-sonnet-5-5-high', prompt: 'Add author credit to the skills list', status: 'pending', dispatchTrigger: 'quota-reset', notBefore: resetAt, attachments: [] },
    ],
  });
  await page.evaluate(() => { window.sent = []; });
  await input.fill('Fix the multi-layer liquid glass rendering.');
  assert.equal(await page.locator('#sendBtn').getAttribute('data-mode'), 'queue', 'Send button shows Queue mode while scheduled prompts wait');
  await page.locator('#sendBtn').click();
  assert.equal(await page.evaluate(() => window.sent.filter(item => item.type === 'send').length), 0, 'clicking Send must not bypass pending scheduled prompts');
  const queued5 = await page.evaluate(() => window.sent.findLast(item => item.type === 'queueTurn')?.turn);
  assert.equal(queued5?.text, 'Fix the multi-layer liquid glass rendering.');
  assert.equal(queued5?.modelId, 'gemini-3.8-flash-high');
  assert.equal(await page.locator('.turn-queue-item').count(), 5, 'new prompt lands in 5th place behind the 4 scheduled prompts');
  assert.equal(await page.locator('.turn-queue-item').nth(4).locator('.turn-queue-num').textContent(), '#5');
  assert.equal(await page.locator('.turn-queue-item').nth(4).locator('.turn-queue-text').textContent(), 'Fix the multi-layer liquid glass rendering.');
  await page.evaluate(() => { const s = document.querySelector('.turn-queue-strip'); if (s) s.scrollTop = s.scrollHeight; });
  await page.waitForTimeout(260);
  await page.locator('.compose-row').screenshot({ path: 'out/ui-review/queue-behind-scheduled.png', animations: 'disabled' });

  // Ctrl+Enter still allows explicitly steering immediately when desired.
  await input.fill('Urgent override');
  await input.press('Control+Enter');
  assert.equal(await page.evaluate(() => window.sent.findLast(item => item.type === 'send')?.text), 'Urgent override');

  // Editing a queued prompt and attaching a quoted Answer preserves the quote + photo on save, clears the composer quote chip, shows both badges in the queue row, and restores both on re-edit.
  await send({
    type: 'chatLoaded',
    chat: {
      id: 'quote-edit-chat',
      modelId: 'gemini-3.8-flash-high',
      messages: [
        { role: 'user', text: 'Fill tool – click to select an area.' },
        { role: 'assistant', agent: 'claude', text: 'Working on the 3D viewer tools now.' },
      ],
    },
  });
  await send({ type: 'schedulerQueue', queue: [] });
  await send({
    type: 'turnQueue',
    chatId: 'quote-edit-chat',
    paused: true,
    turns: [
      { id: 'q-3d', text: 'continue on the 3D Viewer', modelId: 'gemini-3.8-flash-high', attachments: [image.path], files: [image] },
      { id: 'q-other', text: 'Add author credit to skills', modelId: 'gemini-3.8-flash-high', attachments: [], files: [] },
    ],
  });
  await page.evaluate(() => { window.sent = []; });
  await page.locator('.turn-queue-item[data-id="q-3d"] .turn-queue-text').dblclick();
  assert.equal(await input.inputValue(), 'continue on the 3D Viewer');
  assert.equal(await page.locator('.attachment-strip .attachment-chip').count(), 1);
  // Right-click previous user message -> Answer
  await page.locator('.msg-user .msg-user-text').first().click({ button: 'right' });
  await page.locator('.image-context-menu button[data-action="answer"]').click();
  assert.equal(await page.locator('.reply-strip .reply-quote-chip').count(), 1, 'Answer quote chip attaches while editing queued message');
  // Click the checkmark button to save back to queue
  assert.equal(await page.locator('#sendBtn').getAttribute('data-mode'), 'edit');
  await page.locator('#sendBtn').click();
  assert.equal(await page.locator('.reply-strip .reply-quote-chip').count(), 0, 'quote chip clears from composer after saving edit');
  assert.equal(await page.locator('.attachment-strip .attachment-chip').count(), 0, 'photo chip clears from composer after saving edit');
  const savedQuoteEdit = await page.evaluate(() => window.sent.filter(item => item.type === 'editQueuedTurn' && item.turn.id === 'q-3d' && !item.editing).at(-1));
  assert.match(savedQuoteEdit.turn.text, /> \[You\](?:\(#reply-[\w-]+\))?\n> Fill tool – click to select an area\.\n\ncontinue on the 3D Viewer/);
  assert.deepEqual(savedQuoteEdit.turn.attachments, [image.path]);
  const q3dRow = page.locator('.turn-queue-item[data-id="q-3d"]');
  assert.equal(await q3dRow.locator('.turn-queue-text').textContent(), 'continue on the 3D Viewer', 'queue row shows clean prompt text without raw markdown prefix');
  assert.match(await q3dRow.locator('.turn-queue-files').textContent(), /1 photo/);
  assert.match(await q3dRow.locator('.turn-queue-files').textContent(), /1 reply/);
  await page.waitForTimeout(240);
  await page.locator('.compose-row').screenshot({ path: 'out/ui-review/queue-edit-attachments.png', animations: 'disabled' });

  // Re-editing the saved queued prompt restores BOTH the quote chip and the photo attachment cleanly!
  await q3dRow.locator('.turn-queue-text').dblclick();
  assert.equal(await input.inputValue(), 'continue on the 3D Viewer');
  assert.equal(await page.locator('.reply-strip .reply-quote-chip').count(), 1, 're-editing restores the attached quote chip');
  assert.match(await page.locator('.reply-strip .reply-quote-text').textContent(), /Fill tool – click to select an area\./);
  assert.equal(await page.locator('.attachment-strip .attachment-chip').count(), 1, 're-editing restores the attached photo');
  await page.locator('#sendBtn').click();

  // Auto mode stays Auto when scheduling (and does not auto-arm for one spent provider) and renders Auto pills in the queue strip.
  await send({ type: 'chatLoaded', chat: { id: 'auto-sched-chat', modelId: 'auto', messages: [{ role: 'user', text: 'Initial' }, { role: 'assistant', agent: 'claude', text: 'Done' }] } });
  await send({ type: 'quotas', quotas: { claude: { remaining: 0, resetsAt: Date.now() / 1000 + 3600 }, codex: { remaining: 90, resetsAt: Date.now() / 1000 + 18000 } } });
  await send({ type: 'schedulerQueue', queue: [] });
  await send({ type: 'turnQueue', chatId: 'auto-sched-chat', turns: [], paused: false });
  assert.equal(await page.locator('.composer.is-scheduled').count(), 0, 'Auto mode does not auto-arm scheduling when only one provider is out of usage');
  await page.evaluate(() => { window.sent = []; });
  await page.locator('#scheduleBtn').click(); // reset
  await page.locator('#scheduleBtn').click(); // timer
  await input.fill('Check metrics in 2 hours');
  await page.locator('#sendBtn').click();
  const autoScheduled = await page.evaluate(() => window.sent.findLast(item => item.type === 'scheduleTask')?.task);
  assert.equal(autoScheduled?.model, 'auto', 'scheduling in Auto mode keeps model=auto');
  assert.equal(autoScheduled?.modelId, 'auto', 'scheduling in Auto mode keeps modelId=auto');
  assert.equal(autoScheduled?.dispatchTrigger, 'fixed-time');
  const futureIso = new Date(Date.now() + 6 * 3600000).toISOString();
  await send({
    type: 'schedulerQueue',
    queue: [
      { id: 'auto-later', chatId: 'auto-sched-chat', model: 'auto', modelId: 'auto', prompt: 'Check metrics in 6 hours', status: 'pending', dispatchTrigger: 'fixed-time', dispatchTime: futureIso, attachments: [] },
    ],
  });
  await send({
    type: 'turnQueue',
    chatId: 'auto-sched-chat',
    paused: false,
    turns: [
      { id: 'auto-queued', text: 'Follow up after that', modelId: 'auto', attachments: [], files: [] },
    ],
  });
  const autoScheduledRow = page.locator('.turn-queue-item[data-task-id="auto-later"]');
  assert.equal(await autoScheduledRow.locator('.model-pill').getAttribute('data-brand'), 'auto');
  assert.equal(await autoScheduledRow.locator('.model-pill-label').textContent(), 'Auto');
  const autoQueuedRow = page.locator('.turn-queue-item[data-id="auto-queued"]');
  assert.equal(await autoQueuedRow.locator('.model-pill').getAttribute('data-brand'), 'auto');
  assert.equal(await autoQueuedRow.locator('.model-pill-label').textContent(), 'Auto');
  const pillStyle = await page.evaluate(() => {
    const label = document.querySelector('.turn-queue-item[data-id="auto-queued"] .model-pill-label');
    const picker = document.querySelector('.model-picker');
    const ls = getComputedStyle(label), ps = getComputedStyle(picker);
    return { label: { weight: ls.fontWeight, size: ls.fontSize, color: ls.color }, picker: { weight: ps.fontWeight, size: ps.fontSize, color: ps.color } };
  });
  assert.deepEqual(pillStyle.label, pillStyle.picker, 'queued model label matches composer model picker typography and neutral color');
  await page.waitForTimeout(260);
  await page.locator('.turn-queue-strip').screenshot({ path: 'out/ui-review/auto-queue-strip.png', animations: 'disabled' });

  // Double-left-clicking a queued prompt brings it straight into the composer for editing.
  await page.evaluate(() => { window.sent = []; });
  await autoQueuedRow.locator('.turn-queue-text').dblclick();
  assert.equal(await input.inputValue(), 'Follow up after that', 'double-clicking a queued row moves it into the composer');
  assert.equal(await page.locator('#sendBtn').getAttribute('data-mode'), 'edit');
  assert.equal(await page.evaluate(() => document.activeElement === document.getElementById('promptInput')), true, 'composer input is focused');
  assert.equal(await page.locator('.turn-queue-item[data-id="auto-queued"]').count(), 0);
  await page.locator('#sendBtn').click();
  assert.equal(await page.locator('.turn-queue-item[data-id="auto-queued"]').count(), 1);

  // Quick touch double-tap on a queued prompt also brings it into the composer.
  await page.evaluate(() => {
    const text = document.querySelector('.turn-queue-item[data-id="auto-queued"] .turn-queue-text');
    const r = text.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    for (let i = 0; i < 2; i++) {
      text.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerId: 10 + i, pointerType: 'touch', clientX: cx, clientY: cy }));
      text.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, pointerId: 10 + i, pointerType: 'touch', clientX: cx, clientY: cy }));
    }
  });
  assert.equal(await input.inputValue(), 'Follow up after that', 'double-tapping a queued row moves it into the composer');
  await page.locator('#sendBtn').click();

  // Double-left-clicking a scheduled prompt sends unscheduleToComposer exactly once.
  await page.evaluate(() => { window.sent = []; });
  await autoScheduledRow.locator('.turn-queue-text').dblclick();
  const unscheduled = await page.evaluate(() => window.sent.filter(item => item.type === 'unscheduleToComposer' && item.taskId === 'auto-later'));
  assert.equal(unscheduled.length, 1, 'double-clicking a scheduled row sends unscheduleToComposer once');

  assert.deepEqual(errors, []);
  console.log('Queue editor UI: separate prompts, edited text/model/images, quotes/answers preserved across edits, original slots, saved edits, scheduled switching, queueing behind scheduled prompts, Auto scheduling and independent composer draft passed.');
} finally {
  await browser.close();
}
