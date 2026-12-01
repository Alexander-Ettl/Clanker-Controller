// Visual & behavioral verification of the cross-provider v0.2+v0.3 renderings:
// streaming Codex command progress, live in-place checklist updates, parsed subagent/task status rows (no raw JSON),
// Codex web search + MCP card, inline base64 tool-result image preview, and native compaction divider.
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const { StreamEngine } = require('../lib/stream-engine');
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
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const PNG_SAMPLE = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAWUlEQVR4nO3PQQ0AIBDAMMC/58MCP+SQoEm2z8x39gF0NQB0NQB0NQB0NQB0NQB0NQB0NQB0NQB0NQB0NQB0NQB0NQB0NQB0NQB0NQB0NQB0NQB0NQB0NQB0NQA8WQFwAAH9/V8NAAAAAElFTkSuQmCC';

const host = Object.assign(Object.create(ChatWindowHost.prototype), {
  extensionUri: '/panel',
  panel: { sidebar: false },
  deps: { getModels: () => ({}) },
  run: null,
  activeModelId: 'gpt-6.1-sol-high',
  activeAgent: 'codex',
  lastRoutedAgent: 'codex',
});
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 760, height: 920 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.route(`${origin}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.addInitScript(() => {
    window.acquireVsCodeApi = () => ({ postMessage() {}, getState: () => ({}), setState() {} });
  });
  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  const send = (data) => page.evaluate((payload) => window.dispatchEvent(new MessageEvent('message', { data: payload })), data);
  await page.evaluate(() => window.setClankerDetailLevel(4)); // Level 3 folds a stack of steps into one strip; this test reads the cards

  await send({ type: 'chatLoaded', chat: { id: 'c1', title: 'Provider Renderings', messages: [{ role: 'user', text: 'Check subagents, search docs, run tests, and capture the screenshot.' }] }, running: { agentId: 'codex', modelLabel: 'GPT-6.1-Sol High' } });

  // 1. Live Codex plan card updated in-place (must not duplicate).
  await send({ type: 'tool_start', toolId: 'plan-1', name: 'update_plan', command: 'Inspect subagents (1/3)', output: '▸ Inspect subagents\n○ Run test suite\n○ Capture visual proof', done: false, update: true });
  await send({ type: 'tool_start', toolId: 'plan-1', name: 'update_plan', command: 'Capture visual proof (3/3)', output: '✓ Inspect subagents\n✓ Run test suite\n▸ Capture visual proof', done: true, update: true });
  assert.equal(await page.locator('.tool-todo').count(), 1, 'in-place plan update does not duplicate cards');
  assert.equal(await page.locator('.tool-todo .todo-step.is-done').count(), 2);
  assert.equal(await page.locator('.tool-todo .todo-step.is-active').count(), 1);

  // 2. Clean parsed subagent status list (no raw JSON).
  await send({ type: 'tool_start', toolId: 'sa-1', name: 'manage_subagents', command: 'list' });
  await send({ type: 'tool_end', toolId: 'sa-1', output: JSON.stringify([
    { role: 'Codebase Researcher', typeName: 'research', status: 'done', summary: 'Mapped all 4 provider normalizers' },
    { role: 'Visual Verifier', typeName: 'self', status: 'running', summary: 'Rendering dark + light themes' },
    { role: 'Legacy Probe', typeName: 'self', status: 'waiting' },
  ]) });

  // 3. Codex web search + live streaming shell progress + MCP inline image result.
  const engine = new StreamEngine({ cwd: process.cwd() });
  const events = [];
  engine.on('event', event => events.push(event));
  const queries = ['PipeWire fragment size for low latency', 'PipeWire buffer configuration'];
  const url = 'https://docs.pipewire.org/';
  for (const [id, action] of [['ws-1', { type: 'search', queries }], ['ws-2', { type: 'openPage', url }]]) {
    const item = { type: 'webSearch', id, query: '', action: null };
    engine.consumeLine(JSON.stringify({ __appServer: true, method: 'item/started', params: { item } }), 'codex');
    engine.consumeLine(JSON.stringify({ __appServer: true, method: 'item/completed', params: { item: { ...item, action } } }), 'codex');
  }
  engine.dispose();
  for (const event of events) await send(event);
  const search = page.locator('[data-tool-id="ws-1"]');
  const fetch = page.locator('[data-tool-id="ws-2"]');
  assert.equal(await search.locator('.tool-label').textContent(), queries.join(' · '));
  assert.equal(await fetch.locator('.tool-name').textContent(), 'Web Fetch');
  assert.equal(await fetch.locator('.tool-label').textContent(), url);
  await search.locator('summary').click();
  const queryRows = search.locator('.tv-c');
  await queryRows.last().waitFor();
  assert.deepEqual(await queryRows.allTextContents(), queries);
  await search.screenshot({ path: path.join(outDir, 'codex-web-search.png'), animations: 'disabled' });

  await send({ type: 'tool_start', toolId: 'cmd-1', name: 'bash', command: 'npm test -- voice-capture' });
  await send({ type: 'tool_progress', toolId: 'cmd-1', output: 'PASS 1/2 probe\n', append: true });
  await send({ type: 'tool_progress', toolId: 'cmd-1', output: 'PASS 2/2 start\n', append: true });

  await send({ type: 'tool_start', toolId: 'mcp-1', name: 'mcp__playwright__screenshot', command: 'http://localhost:4173' });
  await send({ type: 'tool_end', toolId: 'mcp-1', output: 'Captured viewport preview.', images: [{ mime: 'image/png', data: PNG_SAMPLE }] });

  // Open cards to inspect rendered views.
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('.tool-card')) {
      el.open = true;
      el.dispatchEvent(new Event('toggle'));
    }
  });
  await page.waitForTimeout(120);

  assert.equal(await page.locator('.tv-status-row').count(), 3, 'subagent list renders as 3 clean status rows');
  assert.match(await page.locator('.tool-shell .tv-out').textContent(), /PASS 1\/2 probe[\s\S]*PASS 2\/2 start/, 'streaming progress appends cleanly');
  assert.equal(await page.locator('.tool-thumbs .tool-thumb img').count(), 1, 'inline tool result image renders as clickable thumb');

  await page.screenshot({ path: path.join(outDir, 'provider-renderings-dark.png') });
  await send({ type: 'chatLoaded', chat: { id: 'legacy-web', messages: [
    { role: 'user', text: 'Open the docs' },
    { role: 'tool', done: true, event: { toolId: 'old-web', name: 'web_search', command: '', output: url, agent: 'codex' } },
    { role: 'assistant', text: 'Opened the documentation.', agent: 'codex' },
  ] } });
  const legacy = page.locator('[data-tool-id="old-web"]');
  assert.equal(await legacy.locator('.tool-name').textContent(), 'Web Fetch');
  assert.equal(await legacy.locator('.tool-label').textContent(), url);
  assert.deepEqual(errors, []);
  console.log('provider renderings browser test: ok');
} finally {
  await browser.close();
}
