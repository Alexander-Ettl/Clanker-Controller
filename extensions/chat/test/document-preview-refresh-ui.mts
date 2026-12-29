import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { unwatchFile } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { PDFDocument } = require('../lib/vendor/pdf-lib/pdf-lib.min.js');
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-preview-refresh-'));
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const narrow = process.argv.includes('--narrow');
  const { page, problems } = await openChat(browser, { width: narrow ? 390 : 900, height: 850, realTime: true });
  if (narrow) await page.evaluate(() => document.body.classList.replace('vscode-dark', 'vscode-light'));
  const { ChatWindowHost } = require('../extension.ts');
  const emit = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
  const sessionDir = path.join(root, 'session');
  await fs.mkdir(sessionDir);
  const servedFiles = new Map();
  await page.route('http://127.0.0.1/preview-test/**', route =>
    route.fulfill({ contentType: 'application/pdf', path: servedFiles.get(route.request().url()) }));
  const host = Object.assign(Object.create(ChatWindowHost.prototype), {
    deps: { workspaceDir: root, sessionDir },
    panel: { webview: {
      postMessage: emit,
      asWebviewUri(uri) {
        const url = `http://127.0.0.1/preview-test/${path.basename(uri.fsPath)}`;
        servedFiles.set(url, uri.fsPath);
        return url;
      },
    } },
  });
  const pdfPath = path.join(root, 'report.pdf');
  const pngPath = path.join(root, 'diagram.png');
  async function pdfBytes(pages) {
    const doc = await PDFDocument.create();
    for (let n = 1; n <= pages; n++) doc.addPage([340, 140]).drawText(`Report page ${n}`, { x: 30, y: 80 });
    return doc.save();
  }
  async function pngBytes(color) {
    const uri = await page.evaluate(color => {
      const canvas = document.createElement('canvas');
      canvas.width = 120;
      canvas.height = 65;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL();
    }, color);
    return Buffer.from(uri.split(',')[1], 'base64');
  }
  try {
    await fs.writeFile(pdfPath, await pdfBytes(1));
    await fs.writeFile(pngPath, await pngBytes('#c04b32'));
    await page.exposeFunction('serveDocumentPreview', message => host.previewFile(message.path, message.requestId, false, false, message.fallbackPaths, message.imageSize));
    await page.evaluate(() => {
      const push = window.sent.push.bind(window.sent);
      window.sent.push = (...messages) => {
        for (const message of messages) if (message.type === 'previewFile') void window.serveDocumentPreview(message);
        return push(...messages);
      };
    });
    await emit({ type: 'chatLoaded', chat: { id: 'preview-refresh', modelId: 'auto', messages: [
      { role: 'assistant', text: 'Updated [report.pdf](./report.pdf) and [diagram.png](./diagram.png).' },
    ] } });
    const card = page.locator('.chat-media-card[data-ext="pdf"]');
    const image = page.locator('.chat-image-card[data-ext="png"] img');
    await card.locator('.chat-pdf-sheet.has-page').waitFor();
    assert.equal(await card.getAttribute('data-pages'), '1');
    await image.waitFor();
    const before = await image.getAttribute('src');

    const replacement = path.join(root, 'replacement.pdf');
    await fs.writeFile(replacement, await pdfBytes(2));
    await fs.rename(replacement, pdfPath);
    await fs.unlink(pngPath);
    const updatedPng = await pngBytes('#367d8b');
    await fs.writeFile(pngPath, updatedPng);

    await page.waitForFunction(() => document.querySelector('.chat-media-card[data-ext="pdf"]')?.getAttribute('data-pages') === '2');
    const updatedUri = `data:image/png;base64,${updatedPng.toString('base64')}`;
    assert.notEqual(updatedUri, before);
    await page.locator(`.chat-image-card[data-ext="png"] img[src="${updatedUri}"]`).waitFor();
    assert.equal(servedFiles.size, 2);
    await card.locator('.chat-pdf-expand').click();
    const preview = page.locator('.image-lightbox.is-open .pdf-preview');
    await preview.getByText('Page 1 of 2').waitFor();
    await preview.getByRole('button', { name: 'Next page' }).click();
    await preview.getByText('Page 2 of 2').waitFor();
    const screenshot = process.argv.slice(2).find(arg => !arg.startsWith('--'));
    if (screenshot) {
      const previous = await preview.getByRole('button', { name: 'Previous page' }).boundingBox();
      const next = await preview.getByRole('button', { name: 'Next page' }).boundingBox();
      await page.screenshot({ path: screenshot, clip: {
        x: previous.x - 8, y: previous.y - 6, width: next.x + next.width - previous.x + 16, height: previous.height + 12,
      } });
    }

    // Reopening must read the file even when the inline card has yet to hear about a change.
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'detached' });
    unwatchFile(pdfPath, host.documentPreviewWatches.get(pdfPath));
    await fs.writeFile(pdfPath, await pdfBytes(3));
    assert.equal(await card.getAttribute('data-pages'), '2');
    await card.locator('.chat-pdf-expand').click();
    await preview.getByText('Page 1 of 3').waitFor();
    assert.deepEqual(problems, []);
  } finally {
    host.panelDisposed = true;
    for (const [file, onChange] of host.documentPreviewWatches || []) unwatchFile(file, onChange);
  }
} finally {
  await browser.close();
  await fs.rm(root, { recursive: true, force: true });
}
