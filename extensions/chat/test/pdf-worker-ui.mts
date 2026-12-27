// A PDF in the editor: the page's assets are on another origin, and the editor does not serve them to workers. PDF.js then
// waited 30 seconds for its worker before it read the document on the panel's own thread.
//   node extensions/chat/test/pdf-worker-ui.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
const require = createRequire(import.meta.url);
const { resolveMediaScriptPath } = require('../lib/webview-assets.ts');
const { PDFDocument } = require('../lib/vendor/pdf-lib/pdf-lib.min.js');

const media = path.resolve(import.meta.dirname, '..', 'media');
const PAGE = 'https://panel.test/', ASSETS = 'https://assets.test/';
const doc = await PDFDocument.create();
for (let i = 0; i < 3; i++) doc.addPage([595, 842]).drawText(`Page ${i + 1}`, { x: 60, y: 700, size: 60 });
const pdf = Buffer.from(await doc.save());

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage();
  const notes: string[] = [];
  page.on('console', (message) => notes.push(message.text()));
  page.on('pageerror', (error) => notes.push(error.message));
  await page.route(`${PAGE}**`, (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${ASSETS} 'wasm-unsafe-eval'; worker-src ${ASSETS} blob:; connect-src ${ASSETS} data: blob:; img-src data: blob:"><body>` }));
  await page.route(`${ASSETS}**`, (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    // A worker's module import; the page itself reads the same file with fetch().
    if (name.endsWith('pdf.worker.min.mjs') && route.request().resourceType() !== 'fetch') return route.abort();
    const headers = { 'access-control-allow-origin': '*' };
    if (name === 'sample.pdf') return route.fulfill({ headers, contentType: 'application/pdf', body: pdf });
    const file = name.endsWith('.js') ? resolveMediaScriptPath(path.basename(name)).file : path.join(media, name);
    return fs.existsSync(file) ? route.fulfill({ headers, contentType: /js$/.test(name) ? 'text/javascript' : 'application/octet-stream', body: fs.readFileSync(file) }) : route.fulfill({ status: 404, headers });
  });
  await page.goto(PAGE);
  await page.addScriptTag({ url: `${ASSETS}attachment-preview.js` });
  const show = () => page.evaluate(async (url) => {
    const started = performance.now();
    const { numPages, dataUrl } = await (window as any).attachmentPdf.renderPage(url, 2, 600);
    const image = new Image(); image.src = dataUrl; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0; for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 90) dark++;
    return { numPages, dark, ms: performance.now() - started };
  }, `${ASSETS}sample.pdf`);
  const first = await show();
  assert.equal(first.numPages, 3);
  assert.ok(first.dark > 200, `the page's text is drawn (${first.dark} dark pixels)`);
  assert.ok(first.ms < 10_000, `shown without waiting for a worker that never comes (${Math.round(first.ms)} ms)`);
  await show();
  assert.deepEqual(notes.filter((text) => /fake worker|Failed to fetch/i.test(text)), []);
  // A finished document takes its worker along.
  for (let i = 0; page.workers().length && i < 100; i++) await page.waitForTimeout(20);
  assert.equal(page.workers().length, 0);
  console.log(`PASS PDF worker across origins (${Math.round(first.ms)} ms)`);
} finally { await browser.close(); }
