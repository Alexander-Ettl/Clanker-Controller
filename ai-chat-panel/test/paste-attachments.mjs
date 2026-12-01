// Real composer with a deliberately delayed host acknowledgement; no model calls.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';
const browser = await chromium.launch();
try {
  const { page, problems } = await openChat(browser, { width: 900, height: 900 });
  await page.clock.resume();
  const post = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
  await post({ type: 'chatLoaded', chat: { id: 'paste-test', messages: [] } });
  const paste = () => page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 250;
    canvas.getContext('2d').fillRect(0, 0, 400, 250);
    const blob = await new Promise(resolve => canvas.toBlob(resolve));
    const transfer = new DataTransfer(); transfer.items.add(new File([blob], 'paste.png', { type: 'image/png' }));
    document.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true }));
    return !!document.querySelector('.attachment-chip.is-attaching img[src^="blob:"]');
  });
  await page.locator('textarea').first().fill('Inspect this image');
  assert.equal(await paste(), true, 'preview is inserted synchronously in the paste handler');
  await page.locator('textarea').first().press('Enter');
  await page.waitForFunction(() => window.sent.some(m => m.type === 'attachmentData'));
  const request = await page.evaluate(() => window.sent.findLast(m => m.type === 'attachmentData'));
  assert.equal(await page.evaluate(() => window.sent.filter(m => m.type === 'send' || m.type === 'queueTurn').length), 0, 'Enter must wait for the host save');
  await post({ type: 'attachmentSaved', chatId: 'paste-test', requestId: request.requestId, attachment: { path: 'saved.png', name: 'paste.png', mime: 'image/png', uri: request.data } });
  await page.waitForFunction(() => window.sent.some(m => m.type === 'send'));
  const sends = await page.evaluate(() => window.sent.filter(m => m.type === 'send'));
  assert.equal(sends.length, 1);
  assert.deepEqual(sends[0].attachments, ['saved.png']);
  await post({ type: 'chatLoaded', chat: { id: 'paste-failure', messages: [] } });
  await page.locator('textarea').first().fill('Keep this draft');
  assert.equal(await paste(), true);
  await page.locator('textarea').first().press('Enter');
  await page.waitForFunction(() => window.sent.filter(m => m.type === 'attachmentData').length === 2);
  const failed = await page.evaluate(() => window.sent.findLast(m => m.type === 'attachmentData'));
  await post({ type: 'attachmentFailed', requestId: failed.requestId, error: 'Disk unavailable' });
  await page.waitForTimeout(50);
  assert.equal(await page.locator('textarea').first().inputValue(), 'Keep this draft');
  assert.equal(await page.evaluate(() => window.sent.filter(m => m.type === 'send').length), 1, 'failed save never sends the draft');
  await post({ type: 'chatLoaded', chat: { id: 'paste-batch', messages: [] } });
  await page.locator('textarea').first().fill('Two images');
  await paste(); await paste();
  await page.locator('textarea').first().press('Enter');
  await page.waitForFunction(() => window.sent.filter(m => m.type === 'attachmentData').length === 4);
  const batch = await page.evaluate(() => window.sent.filter(m => m.type === 'attachmentData').slice(-2));
  for (const [index, name] of [[1, 'second.png'], [0, 'first.png']]) {
    await post({ type: 'attachmentSaved', chatId: 'paste-batch', requestId: batch[index].requestId, attachment: { path: name, name, mime: 'image/png', uri: batch[index].data } });
    if (index === 1) assert.equal(await page.evaluate(() => window.sent.filter(m => m.type === 'send').length), 1);
  }
  await page.waitForFunction(() => window.sent.filter(m => m.type === 'send').length === 2);
  assert.deepEqual(await page.evaluate(() => window.sent.filter(m => m.type === 'send').at(-1).attachments), ['first.png', 'second.png']);
  await post({ type: 'chatLoaded', chat: { id: 'paste-navigation', messages: [] } });
  await page.locator('textarea').first().fill('Keep in original chat');
  await paste();
  await page.locator('textarea').first().press('Enter');
  await page.waitForFunction(() => window.sent.filter(m => m.type === 'attachmentData').length === 5);
  const navigation = await page.evaluate(() => window.sent.findLast(m => m.type === 'attachmentData'));
  await post({ type: 'chatLoaded', chat: { id: 'different-chat', messages: [] } });
  assert.equal(await page.locator('textarea').first().evaluate(el => el.readOnly), false, 'the new chat is immediately editable');
  await post({ type: 'attachmentSaved', chatId: 'paste-navigation', requestId: navigation.requestId, attachment: { path: 'original.png', name: 'original.png', mime: 'image/png', uri: navigation.data } });
  await page.waitForTimeout(50);
  assert.equal(await page.locator('.attachment-strip .attachment-chip').count(), 0);
  assert.equal(await page.evaluate(() => window.sent.filter(m => m.type === 'send').length), 2, 'navigation cancels the waiting send');
  const composer = page.locator('textarea').first();
  await composer.fill('Keep this chat separate');
  await post({ type: 'insertMentions', chatId: 'paste-navigation', paths: ['docs/', 'src/index.js'], dropId: 'inactive-drop' });
  assert.deepEqual(await page.evaluate(() => window.sent.find(m => m.dropId === 'inactive-drop')), {
    type: 'saveDraft', chatId: 'paste-navigation', dropId: 'inactive-drop',
  });
  assert.equal(await composer.inputValue(), 'Keep this chat separate', 'late mentions cannot enter the displayed chat');
  await post({ type: 'chatLoaded', chat: { id: 'paste-navigation', messages: [] } });
  assert.equal((await composer.inputValue()).trim(), 'Keep in original chat @docs/ @src/index.js');
  await composer.fill('Read these files');
  const dropSaves = () => page.evaluate(() => window.sent.filter(m => m.type === 'saveDraft' && m.text?.startsWith('Read @')));
  await composer.evaluate(el => el.setSelectionRange(5, 5));
  await post({ type: 'insertMentions', chatId: 'paste-navigation', paths: ['docs/', 'src/index.js'], dropId: 'active-drop' });
  const applied = await dropSaves();
  assert.equal(applied.length, 1, 'one snapshot includes the entire drop and its receipt');
  assert.equal(applied[0].dropId, 'active-drop');
  assert.equal(applied[0].text, 'Read @docs/ @src/index.js these files');

  const uncachedFile = { path: 'fresh.txt', name: 'fresh.txt', mime: 'text/plain' };
  await post({ type: 'attachmentSaved', chatId: 'uncached', attachment: uncachedFile, dropId: 'uncached-drop' });
  assert.deepEqual(await page.evaluate(() => window.sent.find(m => m.dropId === 'uncached-drop')), {
    type: 'saveDraft', chatId: 'uncached', dropId: 'uncached-drop',
  });
  await post({ type: 'chatLoaded', chat: { id: 'uncached', messages: [], draft: 'Saved offline', draftFiles: [uncachedFile] } });
  assert.equal(await composer.inputValue(), 'Saved offline');
  assert.equal(await page.locator('.attachment-strip .attachment-chip').count(), 1);

  const stageUriDrop = (mime = 'text/uri-list', uri = 'file:///photo.png') => page.evaluate(({ mime, uri }) => {
    const data = new DataTransfer();
    data.setData(mime, uri);
    document.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    return window.sent.findLast(m => m.type === 'attachUris' || m.type === 'dropIdeUris');
  }, { mime, uri });
  const dispatches = () => page.evaluate(() => window.sent.filter(m => m.type === 'send' || m.type === 'queueTurn'));
  const waitForSend = async () => {
    await composer.press('Enter');
    assert.equal(await composer.evaluate(el => el.readOnly), true, 'Enter waits for the URI batch');
  };
  const finishUriDrop = (request, ok) => post({ type: 'uriDropFinished', chatId: request.chatId, uriDropId: request.uriDropId, ok });
  const file = { path: 'photo.png', name: 'photo.png', mime: 'image/png', uri: request.data };
  await post({ type: 'chatLoaded', chat: { id: 'uri-batch', messages: [] } });
  await composer.fill('Read both');
  let initial = (await dispatches()).length;
  const mixed = await stageUriDrop('application/vnd.code.uri-list', 'file:///photo.png\nfile:///docs');
  assert.equal(mixed.type, 'dropIdeUris');
  await waitForSend();
  await composer.press('Enter');
  await post({ type: 'attachmentSaved', chatId: mixed.chatId, attachment: file, dropId: 'uri-file' });
  await post({ type: 'insertMentions', chatId: mixed.chatId, uriDropId: mixed.uriDropId, paths: ['docs/'], dropId: 'uri-folder' });
  await post({ type: 'uriDropFinished', chatId: 'other-chat', uriDropId: mixed.uriDropId, ok: true });
  assert.equal((await dispatches()).length, initial);
  await finishUriDrop(mixed, true);
  assert.equal((await dispatches()).length, initial + 1);
  assert.equal((await dispatches()).at(-1).text, 'Read both @docs/');
  assert.deepEqual((await dispatches()).at(-1).attachments, [file.path]);

  await post({ type: 'chatLoaded', chat: { id: 'uri-partial', messages: [] } });
  await composer.fill('Keep the staged image');
  initial = (await dispatches()).length;
  const firstUri = await stageUriDrop();
  await waitForSend();
  const lateFailure = await stageUriDrop('text/uri-list', 'file:///missing.png');
  await finishUriDrop(lateFailure, false);
  await post({ type: 'attachmentSaved', chatId: firstUri.chatId, attachment: file, dropId: 'partial-file' });
  await finishUriDrop(firstUri, true);
  assert.equal((await dispatches()).length, initial, 'a batch that fails during the wait cancels auto-send');
  assert.equal(await composer.inputValue(), 'Keep the staged image');
  assert.equal(await page.locator('.attachment-strip .attachment-chip').count(), 1);

  const beforeSwitch = await stageUriDrop();
  await waitForSend();
  await post({ type: 'chatLoaded', chat: { id: 'uri-next', messages: [] } });
  await composer.fill('Keep the next chat separate');
  await finishUriDrop(beforeSwitch, true);
  assert.equal((await dispatches()).length, initial);
  assert.equal(await composer.inputValue(), 'Keep the next chat separate');
  assert.equal(await composer.evaluate(el => el.readOnly), false);

  await post({ type: 'turnQueue', chatId: 'uri-next', paused: true, turns: [{ id: 'earlier', text: 'Earlier prompt', modelId: 'auto', attachments: [] }] });
  const clipboard = await composer.evaluate(el => {
    const data = new DataTransfer();
    data.setData('text/uri-list', 'file:///photo.png');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    return window.sent.findLast(m => m.type === 'attachUris');
  });
  await waitForSend();
  await post({ type: 'attachmentSaved', chatId: clipboard.chatId, attachment: file, dropId: 'queued-file' });
  await finishUriDrop(clipboard, true);
  assert.equal((await dispatches()).length, initial + 1);
  const queued = (await dispatches()).at(-1);
  assert.equal(queued.type, 'queueTurn');
  assert.deepEqual(queued.turn.attachments, [file.path]);

  await post({ type: 'chatLoaded', chat: { id: 'uri-timeout', messages: [] } });
  await composer.fill('Keep after timeout');
  await stageUriDrop();
  await waitForSend();
  await page.clock.fastForward(61000);
  assert.equal(await composer.evaluate(el => el.readOnly), false);
  assert.equal(await composer.inputValue(), 'Keep after timeout');
  assert.equal((await dispatches()).length, initial + 1);

  await post({ type: 'chatLoaded', chat: { id: 'large-obj-drop', messages: [] } });
  const uploads = await page.evaluate(() => window.sent.filter(m => m.type === 'attachmentData').length);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/uri-list', 'file:///large.obj');
    data.items.add(new File([new ArrayBuffer(window.ATTACHMENT_UPLOAD_LIMIT + 1)], 'large.obj'));
    document.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => window.sent.some(m => m.type === 'attachUris' && m.chatId === 'large-obj-drop' && m.uris[0] === 'file:///large.obj'));
  assert.equal(await page.evaluate(() => window.sent.filter(m => m.type === 'attachmentData').length), uploads, 'large OBJ uses the file URI before base64 encoding');
  assert.deepEqual(problems, []);
  console.log('Paste and URI drop: Enter waits, failure keeps the draft, and navigation cancels waiting sends.');
} finally { await browser.close(); }
