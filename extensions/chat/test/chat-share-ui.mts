import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { buildShare, forkMessages, shareHtml } = require('../lib/chat-share.ts');
const out = path.resolve('out/ui-review/chat-share');
await fs.mkdir(out, { recursive: true });
const chat = { id: 'release-notes', title: 'Release notes', messages: [
  { role: 'user', text: 'Can you check the launch checklist?' },
  { role: 'assistant', text: 'The build and smoke checks passed.' },
  { role: 'user', text: 'Prepare the release notes for alyssa@acme-corp.com.' },
  { role: 'assistant', text: 'The release notes are ready. I removed the staging password from the example.' },
  { role: 'tool', done: true, event: { name: 'Search', output: 'STAGING_PASSWORD="example password"; release notes found' } },
] };
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const [width, theme] of [[850, 'dark'], [390, 'light']]) {
    const { page, problems } = await openChat(browser, { width, height: 760, scale: 2, realTime: true });
    const send = data => page.evaluate(msg => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const request = action => page.waitForFunction(a => window.sent.findLast(msg => msg.type === 'chatShare' && msg.action === a), action).then(handle => handle.jsonValue());
    await page.evaluate(t => document.body.classList.add('vscode-' + t), theme);
    await send({ type: 'history', sessions: [{ id: chat.id, title: chat.title, updatedAt: new Date().toISOString() }] });
    await send({ type: 'openHistory' });
    if (theme === 'dark') {
      await page.locator('#historyModal .history-tools').screenshot({ path: path.join(out, 'manage-toolbar-dark.png'), animations: 'disabled' });
    }
    await page.locator('#historyModal .history-card[data-id="release-notes"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Share chat…' }).click();
    const list = await request('list');
    assert.equal(list.id, chat.id);
    await send({ type: 'chatShare', state: 'select', requestId: list.requestId, id: chat.id, turns: [
      { id: 0, label: chat.messages[0].text },
      { id: 2, label: 'Prepare the release notes for [email].' },
    ] });
    const share = page.getByRole('dialog', { name: 'Share chat' });
    assert.equal(await share.getByRole('checkbox').count(), 5);
    for (const label of ['Tool output', 'Thoughts', 'Text attachments']) assert.equal(await share.getByRole('checkbox', { name: label }).isChecked(), false);
    await share.getByRole('checkbox', { name: 'Tool output' }).check();
    if (theme === 'dark') {
      await share.locator('.fs-modal-sheet').screenshot({ path: path.join(out, 'select-dark.png'), animations: 'disabled' });
    }
    await share.getByRole('button', { name: 'Review share' }).click();
    const msg = await request('review');
    assert.deepEqual(msg.turns, [2]);
    assert.equal(msg.tools, true);
    const { bundle } = await buildShare(chat, msg.turns, msg, {});
    await send({ type: 'chatShare', state: 'review', requestId: msg.requestId, bundle, token: 'reviewed' });
    await share.getByRole('heading', { name: 'Review redactions' }).waitFor();
    assert.deepEqual(await share.locator('mark').allTextContents(), ['[email]', '[secret]']);
    assert.doesNotMatch(await share.innerText(), /example password|\[secret\] password/);
    assert.equal(await share.evaluate(node => [...node.querySelectorAll('.share-scroll, .qc-footer-actions')].some(item => item.scrollWidth > item.clientWidth + 1)), false);
    await share.locator('.fs-modal-sheet').screenshot({ path: path.join(out, `review-${theme}.png`), animations: 'disabled' });
    await share.getByRole('button', { name: 'Save HTML…' }).click();
    const saveHtmlReq = await request('saveHtml');
    assert.equal(saveHtmlReq.token, 'reviewed');
    await send({ type: 'chatShare', state: 'cancelled', requestId: saveHtmlReq.requestId });
    await share.getByRole('button', { name: 'Copy encrypted link' }).click();
    const copyLinkReq = await request('copyLink');
    assert.equal(copyLinkReq.token, 'reviewed');
    assert.match(await share.locator('.share-status').textContent(), /Encrypting & uploading/);
    await send({ type: 'chatShare', state: 'error', requestId: copyLinkReq.requestId, text: 'Temporary network error.' });
    assert.equal(await share.locator('.share-status').textContent(), 'Temporary network error.');
    assert.equal(await share.getByRole('button', { name: 'Copy encrypted link' }).isDisabled(), false);
    await share.getByRole('button', { name: 'Copy encrypted link' }).click();
    const copyLinkOk = await request('copyLink');
    assert.equal(copyLinkOk.token, 'reviewed');
    await send({ type: 'chatShare', state: 'linkCopied', requestId: copyLinkOk.requestId, url: 'https://clanker-share-worker.ettl-alexander.workers.dev/s/demo#k=abc' });
    await share.waitFor({ state: 'hidden' });

    // Re-open review briefly to confirm Copy Markdown still works as before.
    await send({ type: 'openHistory' });
    await page.locator('#historyModal .history-card[data-id="release-notes"]').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Share chat…' }).click();
    const list2 = await request('list');
    await send({ type: 'chatShare', state: 'select', requestId: list2.requestId, id: chat.id, turns: [
      { id: 2, label: 'Prepare the release notes for [email].' },
    ] });
    await share.getByRole('button', { name: 'Review share' }).click();
    const msg2 = await request('review');
    await send({ type: 'chatShare', state: 'review', requestId: msg2.requestId, bundle, token: 'reviewed-2' });
    await share.getByRole('button', { name: 'Copy Markdown' }).press('Enter');
    const copy = await request('copy');
    assert.equal(copy.token, 'reviewed-2');
    await send({ type: 'chatShare', state: 'copied', requestId: copy.requestId });
    await share.waitFor({ state: 'hidden' });

    if (theme === 'dark') {
      const htmlPage = await browser.newPage({ viewport: { width: 880, height: 680 } });
      const htmlErrors = [];
      htmlPage.on('pageerror', e => htmlErrors.push(e.message));
      await htmlPage.setContent(shareHtml(bundle), { waitUntil: 'load' });
      assert.equal(await htmlPage.evaluate(() => window.pwned || 0), 0);
      await htmlPage.locator('#themeBtn').click();
      assert.equal(await htmlPage.evaluate(() => document.documentElement.classList.contains('paper')), true);
      await htmlPage.locator('#themeBtn').click();
      assert.equal(await htmlPage.evaluate(() => document.documentElement.classList.contains('paper')), false);
      await htmlPage.screenshot({ path: path.join(out, 'exported-html-dark.png'), animations: 'disabled' });
      assert.deepEqual(htmlErrors, []);
      await htmlPage.close();
    }

    const received = { title: 'Release notes', turns: [[{ role: 'user', text: 'Check the notes' }, {
      role: 'assistant', text: '![Poster](https://example.com/image.png)\n\n<script>Never run this</script>',
    }]] };
    await send({ type: 'openHistory' });
    await page.getByRole('button', { name: 'Open shared chat' }).click();
    const open = await request('import');
    await send({ type: 'chatShare', state: 'imported', requestId: open.requestId, bundle: received, token: 'read-only' });
    const reader = page.getByRole('dialog', { name: 'Shared chat' });
    await reader.getByText('Read-only transcript').waitFor();
    assert.equal(await reader.locator('.share-text img, .share-text a, .share-text script').count(), 0);
    await reader.locator('.fs-modal-sheet').screenshot({ path: path.join(out, `imported-${theme}.png`), animations: 'disabled' });
    await reader.getByRole('button', { name: 'Fork into new chat' }).click();
    const fork = await request('fork');
    assert.equal(fork.token, 'read-only');
    await send({ type: 'chatShare', state: 'forked', requestId: fork.requestId });
    await send({ type: 'chatLoaded', chat: { id: 'fork', messages: forkMessages(received) } });
    const reply = page.locator('.msg-assistant .shared-plain-text');
    await reply.waitFor();
    assert.match(await reply.textContent(), /<script>Never run this<\/script>/);
    assert.equal(await reply.locator('img, a, script').count(), 0);
    assert.deepEqual(problems.filter(item => item.kind === 'page-error'), []);
    await page.close();
  }
} finally { await browser.close(); }
