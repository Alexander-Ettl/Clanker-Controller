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
  const out = process.argv[2];
  const shot = (page, name) => out && page.locator('#feedbackModal .fs-modal-sheet').screenshot({ path: path.join(out, name) });
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width: 480, height: 940 } });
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
    if (theme === 'light') await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    const send = message => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message);
    const sent = type => page.evaluate(type => window.sent.filter(message => message.type === type), type);
    const modal = page.locator('#feedbackModal');

    // The command palette entry opens the popup too.
    await send({ type: 'openFeedback', kind: 'feature' });
    await modal.waitFor({ state: 'visible' });
    assert.equal(await modal.getByRole('radio', { name: /Request a feature/ }).getAttribute('aria-checked'), 'true');
    await modal.getByRole('radio', { name: /Report a bug/ }).click();
    assert.equal((await sent('feedbackInit')).length, 1, 'opening asks the host for sign-in state and reports');

    // Nothing can be sent before the report has a title and some detail.
    const submit = modal.locator('.fb-submit');
    assert.equal(await submit.isDisabled(), true);
    await send({ type: 'feedbackState', gh: { available: true, login: 'octocat' }, diagnostics: 'Clanker Controller 0.2.5\nEditor: Code 1.147.0\nOS: linux 7.0 (x64)', reports: [] });
    assert.match(await modal.locator('.fb-via').innerText(), /Posts as @octocat/);
    await modal.getByRole('textbox', { name: /Summary/ }).fill('Chat freezes when I attach a PDF');
    assert.equal(await submit.isDisabled(), true, 'a title alone is not enough');
    await modal.getByRole('button', { name: 'Start from an outline' }).click({ timeout: 4000 });
    assert.match(await modal.getByRole('textbox', { name: 'Details' }).inputValue(), /What happened\?/);
    await modal.getByRole('textbox', { name: 'Details' }).fill('The whole window stops responding for about ten seconds every time.');
    assert.equal(await submit.isEnabled(), true);
    assert.match(await submit.innerText(), /Send to GitHub/);
    await modal.locator('.fb-diag-details summary').click();
    assert.match(await modal.locator('.fb-pre').innerText(), /Editor: Code 1\.147\.0/);
    await shot(page, `feedback-form-${theme}.png`);

    // Switching kind keeps each draft apart.
    await modal.getByRole('radio', { name: /Request a feature/ }).click();
    assert.equal(await modal.getByRole('textbox', { name: /Summary/ }).inputValue(), '');
    await modal.getByRole('radio', { name: /Report a bug/ }).click();
    assert.match(await modal.getByRole('textbox', { name: /Summary/ }).inputValue(), /Chat freezes/);

    // Clicking anywhere on "Add screenshots or files" opens the file chooser like a button.
    const dropBtn = modal.getByRole('button', { name: /Add screenshots or files/ });
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      dropBtn.locator('b').click(),
    ]);
    // A file switches the flow to the browser and shows a thumbnail with a remove button.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
    await chooser.setFiles({ name: 'screenshot.png', mimeType: 'image/png', buffer: png });
    await modal.locator('.fb-file').waitFor();
    assert.match(await submit.innerText(), /Continue on GitHub/);
    assert.match(await modal.locator('.fb-via').innerText(), /folder to drag/);
    await shot(page, `feedback-files-${theme}.png`);
    await modal.getByRole('button', { name: 'Remove screenshot.png' }).click();
    assert.match(await submit.innerText(), /Send to GitHub/);

    // Capturing the live Clanker Controller view opens the built-in markup editor and attaches the annotated PNG.
    await modal.getByRole('button', { name: /Capture view/ }).click();
    const markupEditor = page.locator('.markup-editor');
    await markupEditor.waitFor({ state: 'visible', timeout: 5000 });
    const drawCanvas = markupEditor.locator('.markup-stage canvas');
    const box = await drawCanvas.boundingBox();
    assert.ok(box && box.width > 50 && box.height > 50, 'captured Clanker view renders in markup editor');
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.55, { steps: 6 });
    await page.mouse.up();
    if (out && theme === 'light') await page.screenshot({ path: path.join(out, 'feedback-markup-light.png') });
    await markupEditor.getByRole('button', { name: /Attach to Report/ }).click();
    await markupEditor.waitFor({ state: 'hidden' });
    await modal.locator('.fb-file').waitFor();
    assert.match(await modal.locator('.fb-file').innerText(), /Annotated/);
    if (out) await shot(page, `feedback-captured-${theme}.png`);
    await modal.locator('.fb-remove').click();
    assert.match(await submit.innerText(), /Send to GitHub/);

    // Pick view minimizes Feedback into a floating capture bar and restores on Cancel.
    await modal.getByRole('button', { name: /Pick view/ }).click();
    await modal.waitFor({ state: 'hidden' });
    const capBar = page.locator('.fb-capture-bar');
    await capBar.waitFor({ state: 'visible' });
    await capBar.getByRole('button', { name: 'Cancel' }).click();
    await capBar.waitFor({ state: 'hidden' });
    await modal.waitFor({ state: 'visible' });

    await submit.click();
    const submitted = (await sent('feedbackSubmit'))[0].report;
    assert.deepEqual({ type: submitted.type, title: submitted.title, diagnostics: submitted.diagnostics, channel: submitted.channel }, { type: 'bug', title: 'Chat freezes when I attach a PDF', diagnostics: true, channel: 'auto' });
    assert.equal(await submit.isDisabled(), true, 'cannot double-send while waiting');
    const issue = { id: 'r1', type: 'bug', title: submitted.title, description: submitted.description, number: 41, url: 'https://github.com/x/y/issues/41', state: 'open', created: Date.now(), comments: 0 };
    await send({ type: 'feedbackDone', op: 'feedbackSubmit', ok: true, mode: 'cli', report: issue, reports: [issue] });
    assert.match(await modal.locator('.fb-done h3').innerText(), /Report #41 is live/);
    await shot(page, `feedback-done-${theme}.png`);

    // Your reports: status, edit, withdraw.
    const pending = { id: 'r2', type: 'feature', title: 'Pin a model per project', description: 'A longer description of the idea.', state: 'pending', created: Date.now() - 3600e3 };
    const closed = { id: 'r3', type: 'bug', title: 'Settings search loses focus', state: 'closed', reason: 'completed', number: 12, url: 'https://github.com/x/y/issues/12', created: Date.now() - 5 * 86400e3, comments: 2 };
    await send({ type: 'feedbackDone', op: 'feedbackRefresh', ok: true, reports: [issue, pending, closed] });
    await modal.getByRole('tab', { name: /Your reports/ }).click();
    assert.equal(await modal.locator('.fb-report').count(), 3);
    assert.match(await modal.locator('.fb-report').nth(1).innerText(), /Waiting for GitHub/);
    assert.equal(await modal.locator('.fb-report').nth(2).getByRole('button', { name: 'Edit' }).count(), 0, 'closed issues are not editable');
    await shot(page, `feedback-list-${theme}.png`);
    await modal.locator('.fb-report').nth(1).getByRole('textbox').fill('https://github.com/x/y/issues/50');
    await modal.locator('.fb-report').nth(1).getByRole('button', { name: 'Link', exact: true }).click();
    assert.deepEqual((await sent('feedbackLink'))[0], { type: 'feedbackLink', id: 'r2', url: 'https://github.com/x/y/issues/50' });
    await modal.locator('.fb-report').first().getByRole('button', { name: 'Edit' }).click();
    assert.equal(await modal.getByRole('textbox', { name: /Summary/ }).inputValue(), 'Chat freezes when I attach a PDF');
    assert.equal(await modal.getByRole('radio').count(), 0, 'the kind is fixed while editing');
    await modal.getByRole('textbox', { name: /Summary/ }).fill('Chat freezes on PDFs');
    await modal.locator('.fb-submit').click();
    assert.deepEqual(await page.evaluate(() => window.sent.findLast(m => m.type === 'feedbackEdit').id), 'r1');
    await send({ type: 'feedbackDone', op: 'feedbackEdit', ok: true, mode: 'cli', report: { ...issue, title: 'Chat freezes on PDFs' }, reports: [issue] });
    assert.match(await modal.locator('.fb-done h3').innerText(), /Changes saved/);
    await modal.getByRole('tab', { name: /Your reports/ }).click();
    await modal.getByRole('button', { name: 'Withdraw' }).click();
    assert.equal((await sent('feedbackWithdraw')).length, 1);
    await send({ type: 'feedbackDone', op: 'feedbackWithdraw', ok: true, mode: 'cli', reports: [{ ...issue, state: 'closed', reason: 'not_planned' }] });
    assert.match(await modal.locator('.fb-status').innerText(), /Closed/);

    // Errors stay on the form and can be retried.
    await modal.getByRole('tab', { name: 'New' }).click();
    await modal.getByRole('textbox', { name: /Summary/ }).fill('Another thing');
    await modal.getByRole('textbox', { name: 'Details' }).fill('Something else that went wrong today.');
    await modal.locator('.fb-submit').click();
    await send({ type: 'feedbackDone', op: 'feedbackSubmit', ok: false, error: 'GitHub is not reachable.', reports: [] });
    assert.match(await modal.locator('.fb-live').innerText(), /not reachable/);
    assert.equal(await modal.locator('.fb-submit').isEnabled(), true);
    assert.equal(await modal.getByRole('textbox', { name: /Summary/ }).inputValue(), 'Another thing', 'nothing typed is lost');

    // Without the CLI the browser flow is explained and there is no "instead" button.
    await send({ type: 'feedbackState', gh: { available: false }, diagnostics: 'x', reports: [] });
    assert.match(await modal.locator('.fb-submit').innerText(), /Continue on GitHub/);
    assert.equal(await modal.getByRole('button', { name: 'Open in browser instead' }).isVisible(), false);
    await modal.locator('.fb-submit').click();
    await send({ type: 'feedbackDone', op: 'feedbackSubmit', ok: true, mode: 'browser', copied: true, folder: '/tmp/x', report: { id: 'r9', type: 'bug', title: 'Another thing', state: 'pending', created: Date.now() }, reports: [] });
    assert.match(await modal.locator('.fb-done').innerText(), /Submit new issue[\s\S]*folder[\s\S]*clipboard/);
    await shot(page, `feedback-browser-${theme}.png`);

    // Escape closes the popup.
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, [], `no page errors (${theme})`);
    await page.close();
  }
  console.log('Feedback UI: bug and feature forms, files, send, edit, withdraw, your reports and errors passed in dark and light.');
} finally {
  await browser.close();
}
