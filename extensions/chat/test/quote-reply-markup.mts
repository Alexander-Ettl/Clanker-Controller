// End-to-end verification: highlight-to-Answer quote reply + AI-sent image markup attaching <stem>-edited.png with original sidecar.
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture.ts').seedModels();
const { markupPrompt } = require('../lib/markup.ts');
const uri = (file) => ({ fsPath: file, toString: () => `file://${file}` });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) }, window: { showErrorMessage() {} } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension.ts');
Module._load = originalLoad;

// 1. Host unit check: saveMarkup({ source: 'chat' }) saves <stem>-edited.png + sidecar referencing original workspace file.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-chat-markup-'));
const attachmentsDir = path.join(tmpDir, 'attachments');
const heroFile = path.join(tmpDir, 'hero-card.png');
// Valid 1x1 PNG bytes
const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
fs.writeFileSync(heroFile, tinyPng);

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: uri('/panel'), panel: {}, deps: { getModels: () => ({}), workspaceDir: tmpDir, sessionDir: tmpDir }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'gemini' });
// Built webview scripts live outside the repo (see lib/webview-assets.ts); serve them like ui-tester/boot.mts does.
const { resolveWebviewBundle, externalWebviewOutDir } = require(path.join(fileURLToPath(new URL('..', import.meta.url)), 'lib', 'webview-assets.ts'));
const webviewDirs = [path.resolve(externalWebviewOutDir()), resolveWebviewBundle()?.dir && path.resolve(resolveWebviewBundle().dir)].filter(Boolean);
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => {
  const resolved = path.resolve(value.fsPath);
  if (webviewDirs.some((dir) => resolved.startsWith(dir + path.sep))) return `${origin}/__webview_dist/${path.basename(resolved)}`;
  return origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/');
} });

// 2. Browser flow in both dark and light modes.
const outDir = path.resolve(fileURLToPath(new URL('../../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

// Generate a crisp 320x200 raster PNG in browser canvas so attachment-markup.js draws on a real PNG!
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width: 760, height: 860 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route(`${origin}/**`, (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const file = path.resolve(media, '.' + pathname);
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (pathname.startsWith('/__webview_dist/')) {
        const built = webviewDirs.map((dir) => path.join(dir, path.basename(pathname))).find((f) => fs.existsSync(f));
        return built ? route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(built) }) : route.fulfill({ status: 404 });
      }
      if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
    });

    await page.addInitScript(({ light }) => {
      window.sent = [];
      if (light) document.addEventListener('DOMContentLoaded', () => document.body.classList.add('vscode-light'));
      const makeCardPng = () => {
        const c = document.createElement('canvas'); c.width = 360; c.height = 200;
        const g = c.getContext('2d');
        g.fillStyle = '#1f2937'; g.fillRect(0, 0, 360, 200);
        g.fillStyle = '#3b82f6'; g.fillRect(24, 24, 140, 64);
        g.fillStyle = '#f8fafc'; g.font = 'bold 18px sans-serif'; g.fillText('Hero Mockup', 40, 62);
        return c.toDataURL('image/png');
      };
      window.acquireVsCodeApi = () => ({
        postMessage(message) {
          window.sent.push(message);
          if (message.type === 'previewFile') {
            const dataUrl = makeCardPng();
            setTimeout(() => {
              window.dispatchEvent(new MessageEvent('message', {
                data: { type: 'filePreview', requestId: message.requestId, path: message.path, uri: dataUrl, mime: 'image/png', kind: 'image', name: 'hero-card.png', pathResolved: message.path },
              }));
            }, 10);
          } else if (message.type === 'saveMarkup' && message.source === 'chat') {
            setTimeout(() => {
              window.dispatchEvent(new MessageEvent('message', {
                data: {
                  type: 'attachmentSaved',
                  chatId: message.chatId,
                  attachment: { path: '/tmp/1795800000_hero-card-edited.png', name: '1795800000_hero-card-edited.png', mime: 'image/png', uri: message.data, size: 12000, dims: '360 × 200', markup: message.markup },
                },
              }));
            }, 10);
          }
        },
        getState: () => ({}),
        setState() {},
      });
    }, { light: theme === 'light' });

    await page.goto(origin);
    await page.locator('#stopBtn').waitFor({ state: 'attached' });
    const send = (message) => page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), message);

    await send({
      type: 'chatLoaded',
      chat: {
        id: `quote-${theme}`,
        modelId: 'auto',
        messages: [
          { role: 'user', text: 'Design the landing card and explain the trade-offs.' },
          {
            role: 'assistant',
            agent: 'gemini',
            text: [
              'Here are three architecture options for the card layout:',
              '',
              '1. Use a floating Liquid Glass pill with translucent backdrop blur and a subtle orange accent hairline.',
              '2. Keep a flat opaque header to maximize contrast in low-light rooms.',
              '',
              '![Hero Mockup](out/hero-card.png)',
            ].join('\n'),
          },
        ],
      },
    });

    await page.locator('.chat-image-card.is-ready').first().waitFor({ timeout: 5000 });
    await page.waitForTimeout(150);

    // A. Highlight part of the assistant's text, right-click, choose "Answer".
    const li = page.locator('.msg-assistant li').first();
    const box = await li.boundingBox();
    await page.evaluate((el) => {
      const range = document.createRange();
      const tn = el.firstChild;
      range.setStart(tn, 6);
      range.setEnd(tn, 46);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }, await li.elementHandle());
    await page.mouse.click(box.x + 80, box.y + box.height / 2, { button: 'right' });
    const answerItem = page.locator('.image-context-menu button[data-action="answer"]');
    await answerItem.waitFor();
    assert.equal(await answerItem.locator('span').first().textContent(), 'Answer');
    await answerItem.click();

    // Reply quote chip appears above the composer!
    const chip = page.locator('.reply-strip .reply-quote-chip').first();
    await chip.waitFor();
    assert.match(await chip.locator('.reply-quote-text').textContent(), /floating Liquid Glass pill/);

    // Enlarge / collapse composer text reply chip without jumping, and click chip to jump to the original reply.
    const expandBtn = chip.locator('.reply-quote-expand');
    await expandBtn.click();
    assert.equal(await chip.evaluate((el) => el.classList.contains('is-expanded')), true, 'reply chip enlarges');
    assert.equal(await expandBtn.getAttribute('aria-expanded'), 'true');
    assert.match(await chip.locator('.reply-quote-full').textContent(), /floating Liquid Glass pill/);
    if (theme === 'light') {
      const cb = await chip.boundingBox();
      await page.screenshot({ path: path.join(outDir, 'composer-text-reply-expanded-light.png'), clip: { x: Math.max(0, Math.floor(cb.x) - 10), y: Math.max(0, Math.floor(cb.y) - 8), width: Math.ceil(cb.width) + 20, height: Math.ceil(cb.height) + 16 } });
    }
    await expandBtn.click();
    assert.equal(await chip.evaluate((el) => el.classList.contains('is-expanded')), false, 'reply chip collapses');
    await chip.locator('.reply-quote-text').click();
    await page.waitForFunction(() => document.activeElement?.matches('.msg-assistant.quote-jump-target'));

    // Right-clicking an inline image and choosing "Answer" adds a media reply chip whose thumbnail stays strictly inside its square box,
    // previews on click, and jumps to the original reply when clicking its "reply" sub-button.
    await page.locator('.chat-image-stage img').first().click({ button: 'right' });
    await page.locator('.image-context-menu button[data-action="answer"]').click();
    const mediaChip = page.locator('.reply-strip .reply-quote-chip.is-media').first();
    await mediaChip.locator('.quote-media-img').waitFor({ state: 'visible' });
    const thumbMetrics = await mediaChip.evaluate((el) => {
      const thumb = el.querySelector('.quote-media-thumb').getBoundingClientRect();
      const img = el.querySelector('.quote-media-img').getBoundingClientRect();
      return { w: thumb.width, h: thumb.height, overB: img.bottom - thumb.bottom, overR: img.right - thumb.right };
    });
    assert.ok(Math.abs(thumbMetrics.w - thumbMetrics.h) <= 0.5, 'media reply thumbnail box stays square');
    assert.ok(thumbMetrics.overB <= 0.5 && thumbMetrics.overR <= 0.5, 'media reply thumbnail stays inside its square box');
    await mediaChip.locator('.reply-quote-name').click();
    const mediaLightbox = page.locator('.image-lightbox.is-open');
    await mediaLightbox.locator('.image-zoom-viewport img').waitFor({ state: 'visible' });
    await mediaLightbox.getByRole('button', { name: 'Close preview' }).click();
    await mediaChip.locator('.reply-quote-jump').click();
    await page.waitForFunction(() => document.activeElement?.matches('.msg-assistant.quote-jump-target'));
    await mediaChip.locator('.reply-quote-dismiss').click();

    await page.locator('.chat-image-stage').click();
    const preview = page.locator('.image-zoom-viewport');
    await preview.hover();
    await preview.getByRole('button', { name: 'Zoom in' }).click();
    const image = preview.locator('img');
    const before = await image.boundingBox();
    await preview.hover();
    await page.mouse.wheel(0, -180);
    await page.waitForFunction(width => document.querySelector('.image-zoom-viewport img').getBoundingClientRect().width > width, before.width);
    const zoomed = await image.boundingBox();
    await page.mouse.down();
    await page.mouse.move(zoomed.x + zoomed.width / 2 + 24, zoomed.y + zoomed.height / 2 + 12, { steps: 3 });
    await page.mouse.up();
    assert.ok((await image.boundingBox()).x > zoomed.x);
    await page.locator('.image-lightbox-markup').click();
    await page.locator('.markup-editor.is-open .markup-stage-wrap.is-zoomed').waitFor();
    const canvas = page.locator('.markup-stage canvas');
    const center = await page.locator('.markup-stage-wrap').boundingBox();
    const x = center.x + center.width / 2, y = center.y + center.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(x - 35, y + 16, { steps: 4 });
    await page.mouse.up({ button: 'middle' });
    const bounds = await canvas.boundingBox();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 20, y + 10, { steps: 6 });
    await page.mouse.up();
    await page.getByRole('button', { name: 'Attach to Message', exact: true }).click();

    // Verify saveMarkup payload & attached -edited.png chip in composer!
    await page.locator('.attachment-strip .attachment-chip').waitFor();
    const saveMsg = await page.evaluate(() => window.sent.findLast((m) => m.type === 'saveMarkup'));
    assert.equal(saveMsg.source, 'chat');
    assert.equal(saveMsg.path, 'out/hero-card.png');
    assert.equal(saveMsg.markup.items.length, 1);
    const [firstX, firstY] = saveMsg.markup.items[0].points[0];
    assert.ok(Math.abs(firstX - (x - bounds.x) * saveMsg.markup.width / bounds.width) < 0.2);
    assert.ok(Math.abs(firstY - (y - bounds.y) * saveMsg.markup.height / bounds.height) < 0.2);
    assert.match(await page.locator('.attachment-strip .attachment-name').textContent(), /hero-card-edited\.png/);

    // Verify the real host saveMarkup() writes <stem>-edited.png + sidecar pointing to original hero-card.png!
    if (theme === 'dark') {
      const posted = [];
      const testHost = Object.assign(Object.create(ChatWindowHost.prototype), {
        extensionUri: uri('/panel'),
        panel: { webview: { postMessage: (m) => posted.push(m), asWebviewUri: (u) => ({ toString: () => `webview://${u.fsPath}` }) } },
        deps: { workspaceDir: tmpDir, chatWindowManager: { runFor: () => ({ chat: { id: 'quote-dark' }, deps: { workspaceDir: tmpDir, attachmentsDir } }) } },
      });
      await testHost.saveMarkup({ chatId: 'quote-dark', path: 'hero-card.png', data: saveMsg.data, markup: saveMsg.markup, source: 'chat' });
      assert.equal(posted.length, 1);
      assert.equal(posted[0].type, 'attachmentSaved');
      assert.match(posted[0].attachment.name, /hero-card-edited\.png$/);
      const promptNote = markupPrompt(posted[0].attachment.path);
      assert.match(promptNote, /hero-card-edited\.png/);
      assert.match(promptNote, /hero-card\.png/);
      assert.match(promptNote, /red pen marks around/);
    }

    // Type an answer in the composer and capture the screenshot BEFORE sending (showing quote chip + hero-card-edited.png chip together!)
    await page.locator('#promptInput').fill('Make this blue box match the orange accent hairline.');
    await page.waitForTimeout(120);
    await page.screenshot({ path: path.join(outDir, `quote-reply-markup-${theme}.png`) });

    // Send the prompt and verify the sent message contains the blockquote + answer!
    await page.locator('#sendBtn').click();
    await page.waitForTimeout(150);
    const sentPrompt = await page.evaluate(() => window.sent.findLast((m) => m.type === 'send' || m.type === 'sendPrompt'));
    assert.ok(sentPrompt, 'prompt sent');
    assert.match(sentPrompt.text, /^> .*floating Liquid Glass pill/m);
    assert.match(sentPrompt.text, /Make this blue box match the orange accent hairline\./);
    assert.equal(await page.locator('.reply-strip .reply-quote-chip').count(), 0, 'reply strip clears after send');
    assert.equal(await page.locator('.msg-user blockquote').count(), 1, 'sent user bubble renders styled blockquote');

    assert.match(sentPrompt.text, /\(#reply-0-1\)/, 'selection records the exact source bubble');
    const imagePath = 'out/hero-card.png';
    const imageSource = { role: 'assistant', agent: 'gemini', text: `![Hero Mockup](${imagePath})` };
    const imageQuote = { role: 'user', text: `> [hero-card.png]${theme === 'dark' ? '(#reply-0-1)' : ''}\n> Image: ${imagePath}\n\nUse this render.` };
    await page.setViewportSize({ width: theme === 'light' ? 380 : 760, height: 860 });
    await send({ type: 'chatLoaded', chat: { id: `image-quote-${theme}`, messages: [
      { role: 'user', text: 'Show me the render.' }, imageSource, imageQuote, imageQuote,
    ] } });
    const imageChip = page.locator('.msg-quotes .is-previewable').last();
    const menu = page.getByRole('menu', { name: 'Quote actions' });
    await imageChip.locator('.quote-media-img').click({ button: 'right' });
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Preview', 'Jump to message', 'Answer', 'Copy message']);
    if (theme === 'light') {
      const { x, y, width, height } = await menu.boundingBox();
      await page.screenshot({ path: path.join(outDir, 'quote-actions.png'), clip: {
        x: Math.floor(x) - 6, y: Math.floor(y) - 6, width: Math.ceil(width) + 12, height: Math.ceil(height) + 12,
      } });
    }
    await menu.getByRole('menuitem', { name: 'Preview', exact: true }).press('Enter');
    const quotePreview = page.locator('.image-lightbox.is-open');
    await quotePreview.locator('.image-zoom-viewport img').waitFor();
    await quotePreview.getByRole('button', { name: 'Close preview' }).click();
    await imageChip.locator('.quote-card-name').click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Jump to message' }).click();
    await page.waitForFunction(() => document.activeElement.matches('.msg-assistant.quote-jump-target'));
    await page.setViewportSize({ width: 760, height: 860 });

    const original = { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', text: 'The login listener is waiting for the browser callback.' };
    const prompt = { role: 'user', text: 'Check my sync.' };
    const recent = Array.from({ length: 12 }, () => [prompt, { ...original, text: 'Checking the sync status.' }]).flat();
    const quoted = { role: 'user', text: '> [Gemini 4 Neon High](#reply-0-1)\n> The login listener is waiting for the browser callback.\n\nHow do I log in for sync?' };
    const chatId = `jump-${theme}`;
    await send({ type: 'chatLoaded', chat: { id: chatId, messages: [prompt, original, prompt, original, ...recent, quoted] } });
    const card = page.locator('.msg-quotes .is-reply').last();
    await card.hover();
    if (theme === 'dark') await card.screenshot({ path: path.join(outDir, 'jump-to-quoted-answer.png') });
    await card.locator('.quote-card-body').click();
    const firstAnswer = page.locator('.msg-assistant').first();
    await page.waitForFunction(() => document.activeElement === document.querySelector('.msg-assistant'));
    await firstAnswer.waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const box = document.activeElement.getBoundingClientRect();
      const view = document.querySelector('#transcript').getBoundingClientRect();
      return box.top >= view.top && box.bottom <= view.bottom;
    });

    // Old chats only saved the quote text and attribution. Exercise that path across a history gap.
    await send({ type: 'chatLoaded', chat: { id: chatId, historyStart: 10, historyUserStart: 5,
      messages: [...recent, { ...quoted, text: quoted.text.replace('(#reply-0-1)', '') }] } });
    await card.getByRole('button', { name: /Jump to quoted message/ }).press('Enter');
    const find = await page.evaluate(() => window.sent.findLast(m => m.type === 'findInChat'));
    assert.equal(find.query, original.text);
    await send({ type: 'findResults', chatId, requestId: find.requestId, turns: [[0, 1]] });
    const fetch = await page.evaluate(() => window.sent.findLast(m => m.type === 'requestChatHistory'));
    assert.equal(fetch.fromTurn, 0);
    await send({ type: 'chatHistory', chatId, requestId: fetch.requestId, rangeStart: 0, rangeEnd: 10,
      historyStart: 0, historyEnd: 2, historyUserStart: 0, historyUserEnd: 1, messages: [prompt, original] });
    await page.waitForFunction(() => document.activeElement.matches('.msg-assistant.quote-jump-target'));
    assert.equal(await firstAnswer.getAttribute('data-raw'), original.text);

    // Short quoted answer stays unclamped with no Show more toggle.
    assert.equal(await card.locator('.msg-clamp-toggle').count(), 0, 'short quoted answer must not show a clamp toggle');

    // Long quoted answer clamps to a few lines with Show more / Show less and expands/collapses without jumping.
    const longQuotedLines = [
      'Why 46 Auto-routing turns burned ~7,029 Neurons',
      'Three compounding issues in routing.js:',
      '100% retry rate to full clef (6.3× pricier) — and 95% still fell back anyway (routing.js:373): confidence threshold is 0.40, but Clef’s average top probability today was 0.100.',
      '43 of 43 successful Cloudflare turns hit answer.confidence < 0.4, triggering a second call on full @cf/cloudflare/clef — and 41 of 43 still fell below 0.40.',
      'Screenshot turns ran full clef + image twice (routing.js:218, routing.js:373): retrying with regular = true sent the exact same full clef + image request twice.',
      'Timed-out / failed calls do not refund reserve (routing.js:228, routing.js:256).',
      'Want me to fix these in routing.js? That alone would cut Auto-routing’s Neuron usage by ~80–90%.',
      '```js\nconst budget = 100;\n```',
    ];
    const longOriginal = { role: 'assistant', agent: 'gemini', modelLabel: 'Gemini 4 Neon High', text: longQuotedLines.join('\n\n') };
    const longQuotedMsg = { role: 'user', text: `use skill web-frontend-design\n\n> [Gemini 4 Neon High](#reply-0-1)\n${longQuotedLines.join('\n\n').split('\n').map(line => `> ${line}`).join('\n')}\n\n**Fix** these issues.` };
    await send({ type: 'chatLoaded', chat: { id: `long-quote-${theme}`, messages: [prompt, longOriginal, longQuotedMsg] } });
    const longBubble = page.locator('.msg-group-user').last().locator('.msg-user');
    const longCard = longBubble.locator('.msg-quotes .quote-card.is-reply').first();
    const quoteToggle = longCard.locator('.quote-card-main > .msg-clamp-toggle');
    await quoteToggle.waitFor({ state: 'visible' });
    await page.waitForTimeout(180);
    assert.equal(await quoteToggle.textContent(), 'Show more');
    assert.equal(await quoteToggle.getAttribute('aria-expanded'), 'false');
    const quoteBody = longCard.locator('.quote-card-body');
    const quoteViewport = longCard.locator('.msg-clamp-viewport');
    assert.match(await quoteBody.textContent(), /^Why 46 Auto-routing/);
    assert.equal(await quoteToggle.getAttribute('aria-controls'), await quoteViewport.getAttribute('id'));
    assert.equal(await longBubble.locator('.msg-user-text strong').textContent(), 'Fix');
    const collapsedBox = await quoteViewport.boundingBox();
    const naturalQuoteHeight = await quoteBody.evaluate(el => el.scrollHeight);
    const disclosureBox = await quoteToggle.boundingBox();
    assert.ok(naturalQuoteHeight > collapsedBox.height + 20, `${theme}: long quoted answer must be clamped by default`);
    assert.ok(disclosureBox.y >= collapsedBox.y + collapsedBox.height + 1, `${theme}: no overlap between the answer and Show more`);
    const reviewDir = path.resolve('out/ui-review');
    fs.mkdirSync(reviewDir, { recursive: true });
    await longBubble.screenshot({ path: path.join(reviewDir, `answer-clamp-collapsed-${theme}.png`) });

    // Expanding shows the full answer and does NOT trigger reply-jump.
    await quoteToggle.click();
    await page.waitForTimeout(180);
    assert.equal(await quoteToggle.textContent(), 'Show less');
    assert.equal(await quoteToggle.getAttribute('aria-expanded'), 'true');
    assert.match(await quoteBody.locator('pre').textContent(), /const budget = 100/);
    assert.equal(await page.locator('.msg-assistant.quote-jump-target').count(), 0, 'Show more must not jump to the original answer');
    const expandedBox = await quoteViewport.boundingBox();
    assert.ok(expandedBox.height > collapsedBox.height + 40, `${theme}: Show more must expand the quoted answer`);
    const expandedNaturalHeight = await quoteBody.evaluate(el => el.scrollHeight);
    assert.ok(Math.abs(expandedBox.height - expandedNaturalHeight) <= 2, `${theme}: expanded quote reaches its current unclipped height`);
    await longBubble.screenshot({ path: path.join(reviewDir, `answer-clamp-expanded-${theme}.png`) });

    // Clicking Show less collapses back to the truncated view.
    await quoteToggle.click();
    await page.waitForTimeout(450);
    assert.equal(await quoteToggle.textContent(), 'Show more');
    assert.equal(await quoteToggle.getAttribute('aria-expanded'), 'false');
    const recollapsedBox = await quoteViewport.boundingBox();
    assert.ok(Math.abs(recollapsedBox.height - collapsedBox.height) < 4, `${theme}: Show less must restore the truncated height`);

    // Assistant markdown blockquotes render as quiet Apple-style typographic quotes (no box/shadow) and override VS Code's default blockquote rule.
    await page.evaluate(() => {
      const style = document.createElement('style');
      style.textContent = 'blockquote { background: rgba(127, 127, 127, 0.14); border-left: 5px solid rgba(0, 122, 204, 0.5); padding: 0 7px 0 5px; }';
      document.head.prepend(style);
    });
    await send({
      type: 'chatLoaded',
      chat: {
        id: `md-quote-${theme}`,
        messages: [
          { role: 'user', text: 'Pitch options' },
          { role: 'assistant', agent: 'claude', modelLabel: 'Claude Opus 5.5 High', text: '- **Konzept A:**\n  > „Verbindet Zielen und Auslösen in einem Gerät.“\n  - *Offene Fragen:* Passt die Auflage?\n\n> `Error 429: RESOURCE_EXHAUSTED`' },
        ],
      },
    });
    const mdQuote = page.locator('.msg-assistant blockquote').first();
    await mdQuote.waitFor();
    const qStyles = await mdQuote.evaluate(el => {
      const cs = getComputedStyle(el);
      const rail = getComputedStyle(el, '::before');
      return {
        left: cs.borderLeftWidth,
        top: cs.borderTopWidth,
        bg: cs.backgroundColor,
        shadow: cs.boxShadow,
        radius: cs.borderRadius,
        pad: cs.padding,
        railWidth: rail.width,
        pMargin: getComputedStyle(el.firstElementChild).margin,
      };
    });
    assert.equal(qStyles.left, '0px', `${theme}: overrides VS Code default 5px border-left`);
    assert.equal(qStyles.top, '0px');
    assert.equal(qStyles.bg, 'rgba(0, 0, 0, 0)', `${theme}: transparent typographic quote without background box`);
    assert.equal(qStyles.shadow, 'none', `${theme}: no glass drop shadow on markdown blockquote`);
    assert.equal(qStyles.radius, '0px');
    assert.equal(qStyles.pad, '1px 0px 1px 13px');
    assert.equal(qStyles.railWidth, '2px');
    assert.equal(qStyles.pMargin, '0px');
    const codeQuote = page.locator('.msg-assistant blockquote.is-code-quote').first();
    assert.equal(await codeQuote.count(), 1, `${theme}: code-only blockquote gets .is-code-quote`);
    assert.equal(await codeQuote.locator('code').evaluate(el => getComputedStyle(el).boxShadow), 'none');

    assert.deepEqual(errors, [], `zero page errors in ${theme}`);
    await page.close();
  }
  console.log('quote-reply-markup ok');
} finally {
  await browser.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
