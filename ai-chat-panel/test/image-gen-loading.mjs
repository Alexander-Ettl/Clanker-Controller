import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Verifies the live loading picture animation for Gemini (image-generator subagent) and Codex (built-in imageGeneration),
// smooth replacement when the generated image arrives, deduplication with markdown image cards, and dark/light rendering.
const outDir = path.resolve(process.argv[2] || 'out/ui-review/image-gen-loading');
fs.mkdirSync(outDir, { recursive: true });

const sampleUri = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1e3a8a"/><stop offset="100%" stop-color="#7c3aed"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><text x="320" y="190" text-anchor="middle" fill="#fff" font-family="sans-serif" font-size="28" font-weight="600">Cat in space</text></svg>').toString('base64')}`;

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const uri = (file) => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: {}, deps: { getModels: () => ({}) }, run: null, activeModelId: 'gemini-4-neon-high', activeAgent: 'gemini', lastRoutedAgent: 'gemini' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 820, height: 820 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(`${origin}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.addInitScript(({ previewUri }) => {
    window.sent = [];
    window.acquireVsCodeApi = () => ({
      postMessage(message) {
        window.sent.push(message);
        if (message.type === 'previewFile') {
          setTimeout(() => {
            window.dispatchEvent(new MessageEvent('message', {
              data: { type: 'filePreview', requestId: message.requestId, path: message.path, uri: previewUri, name: message.path.split('/').pop(), hash: 'sample-cat-hash' },
            }));
          }, 25);
        }
      },
      getState: () => ({}),
      setState() {},
    });
  }, { previewUri: sampleUri });

  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

  // 1. Gemini image-generator subagent flow: loading animation -> revealed image -> markdown dedup.
  await send({ type: 'chatLoaded', chat: { id: 'ig-test', modelId: 'gemini-4-neon-high', messages: [{ role: 'user', text: 'generate a picture of a cat in space' }] } });
  await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4 Neon High' });
  await send({ type: 'subagent_start', id: 'sa-1', agent: 'gemini', subagentType: 'image-generator', description: 'Image Generator', prompt: 'Generate a vivid picture of a cat in space wearing an astronaut helmet' });
  await send({ type: 'delta', model: 'gemini', text: 'Generating the cat in space image now...' });
  await page.waitForTimeout(1200);

  const geminiCard = page.locator('.chat-image-card.is-generating[data-agent="gemini"]');
  await geminiCard.waitFor();
  assert.equal(await geminiCard.locator('.chat-image-gen-dots').count(), 1, 'dot-matrix canvas renders');
  assert.equal(await geminiCard.locator('.chat-image-gen-status').textContent(), 'Generating');
  assert.match(await geminiCard.locator('.chat-image-gen-time').textContent(), /\d+s/, 'elapsed seconds tick');
  const orderOk = await page.evaluate(() => {
    const grid = document.querySelector('.chat-image-grid.is-live-imagegen');
    const host = grid?.parentElement;
    const children = [...(host?.children || [])];
    const msgIdx = children.findIndex((el) => el.classList.contains('msg-assistant'));
    const gridIdx = children.indexOf(grid);
    return msgIdx >= 0 && gridIdx > msgIdx;
  });
  assert.equal(orderOk, true, 'live generating card stays below status text');
  await geminiCard.screenshot({ path: path.join(outDir, 'gemini-loading-dark.png') });

  // Light theme check on the same live Gemini loading card.
  await page.evaluate(() => document.body.classList.add('vscode-light'));
  await page.waitForTimeout(100);
  await geminiCard.screenshot({ path: path.join(outDir, 'gemini-loading-light.png') });
  await page.evaluate(() => document.body.classList.remove('vscode-light'));

  // Subagent finishes with saved path -> card reveals the real image smoothly.
  const outPath = '/tmp/cat_in_space_v2.jpg';
  await send({ type: 'subagent_event', id: 'sa-1', event: { type: 'tool_end', toolId: '2-0', output: `Generated image is saved at ${outPath}` } });
  await send({ type: 'subagent_status', id: 'sa-1', status: 'completed' });
  const readyLive = page.locator('.chat-image-grid.is-live-imagegen .chat-image-card.is-ready');
  await readyLive.waitFor();
  await page.waitForTimeout(600);
  assert.equal(await readyLive.locator('.chat-image-stage img').count(), 1);
  assert.equal(await readyLive.locator('.chat-image-gen-canvas').count(), 0, 'loading canvas cleaned up after cross-fade');
  assert.equal(await readyLive.locator('.chat-image-markup').count(), 1, 'markup action appears once ready');
  await readyLive.screenshot({ path: path.join(outDir, 'gemini-revealed.png') });

  // Assistant then outputs markdown ![Cat in space](...) -> adopts without duplicating.
  await send({ type: 'delta', model: 'gemini', text: `\n\nHere's your cat in space:\n\n![Cat in space](${outPath})\n\nSaved to [cat_in_space_v2.jpg](${outPath}).` });
  await send({ type: 'turn_complete' });
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.chat-image-card.is-ready').count(), 1, 'no duplicate image card when markdown repeats path');
  assert.equal(await page.locator('.chat-image-grid.is-live-imagegen').count(), 0, 'temporary live grid removed after adoption');

  // 2. Codex built-in imageGeneration flow (no markdown image in final text -> revealed card stays in place).
  await send({ type: 'routing', agentId: 'codex', modelLabel: 'GPT 6.2 Astra High' });
  await send({ type: 'tool_start', toolId: 'ig-codex-1', agent: 'codex', name: 'generate_image', command: 'Isometric studio icon of a glowing glass cube', imageGen: true });
  await page.waitForTimeout(1100);
  const codexCard = page.locator('.chat-image-card.is-generating[data-agent="codex"]');
  await codexCard.waitFor();
  await codexCard.screenshot({ path: path.join(outDir, 'codex-loading-dark.png') });

  await send({ type: 'tool_end', toolId: 'ig-codex-1', agent: 'codex', imageGen: true, generatedImage: '/tmp/codex_cube.png', output: '/tmp/codex_cube.png', error: false });
  const codexReady = page.locator('.chat-image-grid.is-live-imagegen .chat-image-card.is-ready');
  await codexReady.waitFor();
  await send({ type: 'delta', model: 'codex', text: 'Generated the studio icon.' });
  await send({ type: 'turn_complete' });
  assert.equal(await codexReady.locator('.chat-image-stage img').count(), 1, 'Codex revealed image stays when prose has no markdown image');

  // 3. Interrupted image generation removes stuck loader cleanly.
  await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4 Neon High' });
  await send({ type: 'tool_start', toolId: 'ig-cancel', agent: 'gemini', name: 'generate_image', command: 'Cancelled scene', imageGen: true });
  await page.locator('.chat-image-card.is-generating[data-image-gen="tool:ig-cancel"]').waitFor();
  await send({ type: 'turn_complete', interrupted: true });
  assert.equal(await page.locator('.chat-image-card.is-generating').count(), 0, 'interrupted turn clears loading card');

  assert.deepEqual(errors, []);
  console.log('image-gen-loading ok');
} finally {
  await browser.close();
}
