// End-to-end verification: Manage Chats message-only search, highlighted reply snippets, and Choose Work Category icon.
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const { ChatStore } = require('../lib/chat-store');

const uri = (file) => ({ fsPath: file, toString: () => `file://${file}` });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-history-search-'));

const store = new ChatStore(tmpDir);
const c1 = store.create();
c1.title = 'Cloudflare Pages and Email Migration';
c1.projectId = 'p1';
c1.messages.push(
  { role: 'user', text: 'Migrate DNS and email routing to Cloudflare Pages.' },
  { role: 'assistant', agent: 'gemini', text: 'First I inspected the legacy DNS zone.' },
  { role: 'assistant', agent: 'gemini', text: 'Updated Cloudflare Pages custom domain and verified Cloudflare email routing rules are live.' },
  { role: 'user', text: 'Now create the symlink.' },
  { role: 'assistant', agent: 'gemini', text: 'Done — created the symlink:' },
);
store.save(c1);

const c2 = store.create();
c2.title = 'Domain Notes and Billing';
c2.projectId = 'p1';
c2.messages.push(
  { role: 'user', text: 'Can we verify our Cloudflare DNS records before switching hosts?' },
  { role: 'assistant', agent: 'claude', text: 'Checked the records and confirmed propagation is complete.' },
);
store.save(c2);

const c3 = store.create();
c3.title = 'Local Vite Build Issue';
c3.projectId = 'p2';
c3.messages.push(
  { role: 'user', text: 'Fix the production bundle error.' },
  { role: 'tool', event: { name: 'Bash', output: 'cloudflare wrangler cache hit in tool stdout' } },
  { role: 'assistant', agent: 'codex', text: 'Fixed the Rollup alias so the bundle builds cleanly.' },
);
store.save(c3);

const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), {
  extensionUri: uri('/panel'),
  panel: { sidebar: true },
  deps: { getModels: () => ({}) },
  run: null,
  activeModelId: 'auto',
  activeAgent: 'auto',
  lastRoutedAgent: 'gemini',
});
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 560, height: 740 }, deviceScaleFactor: 2 });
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
    window.acquireVsCodeApi = () => ({
      postMessage(message) {
        window.sent.push(message);
        if (message.type === 'searchHistory' && window.__onSearchHistory) window.__onSearchHistory(message);
      },
      getState: () => ({}),
      setState() {},
    });
  });

  await page.exposeFunction('__hostSearchHistory', async (query) => {
    const map = await store.searchMessages(query);
    return Object.fromEntries(map);
  });

  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  await page.evaluate(() => {
    window.__onSearchHistory = async (message) => {
      const matches = message.query ? await window.__hostSearchHistory(message.query) : {};
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'historySearchResults', requestId: message.requestId, query: message.query, matches },
      }));
    };
  });

  const send = (message) => page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), message);
  const projects = [
    { id: 'p1', name: 'portfolio 2026', root: '/tmp/portfolio' },
    { id: 'p2', name: 'Clanker Controller', root: '/tmp/clanker' },
  ];
  const summaries = store.list().map((s) => ({
    ...s,
    projectName: projects.find((p) => p.id === s.projectId)?.name || '',
    projectNames: [projects.find((p) => p.id === s.projectId)?.name].filter(Boolean),
  }));

  await send({ type: 'project', project: projects[0], projects, chatId: c1.id, required: false });
  await send({ type: 'history', sessions: summaries });
  await page.locator('#historyBtn').click();
  await page.locator('#historyModal .history-card').first().waitFor();

  // 1. Choose Work Category icon must be distinct from Rename icon.
  const icons = await page.locator(`#historyModal .history-card[data-id="${c1.id}"] .history-icon-btn`).evaluateAll((btns) =>
    Object.fromEntries(btns.map((b) => [b.getAttribute('aria-label'), b.innerHTML])),
  );
  assert.ok(icons['Rename'], 'Rename button exists');
  assert.ok(icons['Choose work category'], 'Choose work category button exists');
  assert.notEqual(icons['Choose work category'], icons['Rename'], 'Choose work category icon must differ from Rename pencil icon');

  // 2. Search for "cloudflare": filters by replies + prompts only (c3 tool-only is excluded!), highlights matches.
  await page.fill('.history-search', 'cloudflare');
  await page.waitForFunction((id) => {
    const card = document.querySelector(`#historyModal .history-card[data-id="${id}"]`);
    return Boolean(card && card.querySelectorAll('.history-preview mark.history-search-hit').length === 2);
  }, c1.id);

  const visibleIds = await page.locator('#historyModal .history-card').evaluateAll((els) => els.map((el) => el.dataset.id));
  assert.deepEqual(visibleIds.sort(), [c1.id, c2.id].sort(), 'only chats matching in AI replies or user prompts appear; tool-only chat is excluded');

  // Card 1 displays the last AI reply containing Cloudflare (not "Done — created the symlink:") with both occurrences highlighted.
  const c1Preview = await page.locator(`#historyModal .history-card[data-id="${c1.id}"] .history-preview`).innerText();
  assert.match(c1Preview, /^Gemini:\s+Updated Cloudflare Pages custom domain and verified Cloudflare email routing/);
  assert.equal(await page.locator(`#historyModal .history-card[data-id="${c1.id}"] .history-preview mark.history-search-hit`).count(), 2);
  assert.equal(await page.locator(`#historyModal .history-card[data-id="${c1.id}"] .history-title mark.history-search-hit`).count(), 1);
  assert.equal(await page.locator(`#historyModal .history-card[data-id="${c1.id}"] .history-match-count`).innerText(), '3 matches');

  // Card 2 falls back to the user prompt mentioning Cloudflare with highlight.
  const c2Preview = await page.locator(`#historyModal .history-card[data-id="${c2.id}"] .history-preview`).innerText();
  assert.match(c2Preview, /^You:\s+Can we verify our Cloudflare DNS records/);
  assert.equal(await page.locator(`#historyModal .history-card[data-id="${c2.id}"] .history-preview mark.history-search-hit`).count(), 1);

  // Save tightly cropped screenshots in dark and light themes for visual review.
  const sheet = page.locator('#historyModal .fs-modal-sheet');
  await page.waitForTimeout(120);
  const box = await sheet.boundingBox();
  const clip = { x: Math.max(0, box.x - 4), y: Math.max(0, box.y - 4), width: box.width + 8, height: Math.min(box.height + 8, 430) };
  await page.screenshot({ path: path.join(outDir, 'manage-chats-search-dark.png'), clip });

  await page.evaluate(() => document.body.classList.add('vscode-light'));
  await page.waitForTimeout(100);
  await page.screenshot({ path: path.join(outDir, 'manage-chats-search-light.png'), clip });

  // Clearing search restores all 3 chats and normal lastMessage preview.
  await page.fill('.history-search', '');
  await page.waitForFunction(() => document.querySelectorAll('#historyModal .history-card').length === 3);
  const restoredPreview = await page.locator(`#historyModal .history-card[data-id="${c1.id}"] .history-preview`).innerText();
  assert.match(restoredPreview, /Done — created the symlink:/);

  assert.deepEqual(errors, []);
  console.log('history search ok');
} finally {
  await browser.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
