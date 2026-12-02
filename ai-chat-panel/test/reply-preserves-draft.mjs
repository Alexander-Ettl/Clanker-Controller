// Regression check: replying to assistant/user messages, images, or editor quotes never clears typed or dictated composer text,
// and user messages keep just Copy + Revert-to-here (while right-click still provides Answer).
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
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) }, window: { showErrorMessage() {} } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: uri('/panel'), panel: {}, deps: { getModels: () => ({}), workspaceDir: media, sessionDir: media }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'gemini' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 720, height: 760 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(`${origin}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.addInitScript(() => {
    window.sent = [];
    window.acquireVsCodeApi = () => ({ postMessage: (m) => window.sent.push(m), getState: () => ({}), setState() {} });
  });

  await page.goto(origin);
  await page.locator('#promptInput').waitFor();
  const send = (data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent('message', { data: d })), data);

  await send({
    type: 'chatLoaded',
    chat: {
      id: 'reply-draft-test',
      modelId: 'auto',
      messages: [
        { role: 'user', text: 'Change the header spacing to 12px.', at: '2026-12-02T09:00:00Z' },
        { role: 'assistant', agent: 'gemini', text: 'Updated the header spacing to 12px across dark and light modes.', at: '2026-12-02T09:01:00Z' },
      ],
    },
  });
  await page.waitForTimeout(80);

  // 1. Type text + dictate text, then click Answer on the user message AND the assistant message.
  await page.locator('#promptInput').fill('Keep this typed draft intact.');
  await send({ type: 'micState', state: 'recording', target: true });
  await send({ type: 'micState', state: 'processing', target: true });
  await send({ type: 'micState', state: 'idle', target: true });
  await send({ type: 'voiceResult', output: { cleanedPrompt: 'And keep this dictated line too.' } });
  const expectedDraft = 'Keep this typed draft intact.\nAnd keep this dictated line too.';
  assert.equal(await page.locator('#promptInput').inputValue(), expectedDraft);

  // User message has [Copy, Revert to here] — no redundant inline Reply/Answer button.
  const userActions = await page.locator('.msg-group-user .msg-action').evaluateAll((els) => els.map((e) => e.title));
  assert.equal(userActions.length, 2);
  assert.equal(userActions[0], 'Copy');
  assert.match(userActions[1], /^Revert to here/);

  // Right-clicking user message -> Answer attaches reply chip and preserves draft.
  await page.locator('.msg-group-user .msg-user-text').click({ button: 'right' });
  await page.locator('.image-context-menu button', { hasText: 'Answer' }).first().click();
  assert.equal(await page.locator('#promptInput').inputValue(), expectedDraft);
  assert.equal(await page.locator('.reply-quote-chip').count(), 1);
  assert.equal(await page.evaluate(() => window.sent.some((m) => m.type === 'revertToMessage')), false);

  // Clicking Answer on assistant message also appends reply chip and preserves draft.
  await page.locator('.msg-assistant .msg-action[title="Answer this message"]').click({ force: true });
  assert.equal(await page.locator('#promptInput').inputValue(), expectedDraft);
  assert.equal(await page.locator('.reply-quote-chip').count(), 2);

  // Editor hook addReplyQuote with a default draft must NOT overwrite existing composer text.
  await send({ type: 'addReplyQuote', kind: 'diagnostic', source: 'main.js:12', text: 'Error: unused var', draft: 'Fix this error.' });
  assert.equal(await page.locator('#promptInput').inputValue(), expectedDraft);
  assert.equal(await page.locator('.reply-quote-chip').count(), 3);

  // Clicking Revert while composer has unsent text asks for confirmation instead of silently wiping the draft.
  await page.locator('.msg-group-user .msg-action[title^="Revert to here"]').click({ force: true });
  await page.locator('.clanker-confirm-dialog').waitFor({ state: 'visible' });
  await page.locator('.clanker-confirm-dialog button', { hasText: 'Keep draft' }).click();
  assert.equal(await page.locator('#promptInput').inputValue(), expectedDraft);
  assert.equal(await page.evaluate(() => window.sent.some((m) => m.type === 'revertToMessage')), false);

  // Hover user bubble to expose actions and capture tightly cropped review screenshot.
  await page.locator('.msg-group-user').hover();
  await page.waitForTimeout(260);
  const clip = await page.evaluate(() => {
    const u = document.querySelector('.msg-group-user .msg-actions').getBoundingClientRect();
    const g = document.querySelector('.msg-group-user').getBoundingClientRect();
    return {
      x: Math.max(0, Math.floor(Math.min(u.left, g.left) - 16)),
      y: Math.max(0, Math.floor(g.top - 10)),
      width: Math.min(720, Math.ceil(Math.max(u.right, g.right) - Math.min(u.left, g.left) + 32)),
      height: Math.ceil(Math.max(u.bottom, g.bottom) - g.top + 30),
    };
  });
  await page.screenshot({ path: path.join(outDir, 'user-message-reply-actions.png'), clip });

  // When composer is empty, Revert fires immediately without a confirm dialog.
  await page.locator('#promptInput').fill('');
  while (await page.locator('.reply-quote-dismiss').count()) {
    await page.locator('.reply-quote-dismiss').first().click();
  }
  await page.locator('.msg-group-user .msg-action[title^="Revert to here"]').click({ force: true });
  assert.equal(await page.locator('.clanker-confirm-dialog').count(), 0);
  assert.equal(await page.evaluate(() => window.sent.some((m) => m.type === 'revertToMessage' && m.index === 0)), true);

  // During active voice recording with empty composer, addReplyQuote with draft must not inject draft text.
  await send({ type: 'micState', state: 'recording', target: true });
  await send({ type: 'addReplyQuote', kind: 'diagnostic', source: 'app.js:3', text: 'Warn', draft: 'Fix this error.' });
  assert.equal(await page.locator('#promptInput').inputValue(), '');

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  console.log('reply-preserves-draft.mjs passed');
} finally {
  await browser.close();
}
