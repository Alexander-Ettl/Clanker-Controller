import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const uri = file => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = fileURLToPath(new URL('../../out/ui-review/rail-project-tree/', import.meta.url));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: { sidebar: true }, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: value => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const svgUri = (fill, shape) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${shape.replace('FILL', fill)}</svg>`).toString('base64')}`;
const now = Date.now();
const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();

const projects = [
  { id: 'clanker', name: 'Clanker Controller', root: '/workspace/Clanker-Controller', iconUri: svgUri('#f97316', '<rect width="32" height="32" rx="8" fill="FILL"/><path d="M9 12h14v8H9z" fill="#fff"/>') },
  { id: 'visor', name: 'Visor', root: '/workspace/Visor', iconUri: svgUri('#38bdf8', '<rect width="32" height="32" rx="8" fill="FILL"/><circle cx="16" cy="16" r="6" fill="#0f172a"/>') },
  { id: 'portfolio', name: 'Portfolio 2026', root: '/workspace/Portfolio' },
  { id: 'hardware', name: 'Hydro Pod', root: '/workspace/HydroPod' },
];
const projectFolders = [
  { id: 'f-tools', name: 'Dev Tools', projectIds: ['visor', 'portfolio'], pinned: true, pinnedAt: 1000, createdAt: iso(120), updatedAt: iso(5) },
];
const sessions = [
  { id: 'c1', projectId: 'clanker', touchedProjectIds: ['clanker'], projectName: 'Clanker Controller', projectNames: ['Clanker Controller'], title: 'Sidebar tree redesign', lastMessage: { role: 'assistant', agent: 'claude', text: 'Nested project folders and chat dropdowns are ready.' }, latestAgent: 'claude', models: ['claude'], updatedAt: iso(1), selected: true, state: null, pinned: true, pinOrder: 0 },
  { id: 'c2', projectId: 'clanker', touchedProjectIds: ['visor', 'clanker'], projectName: 'Clanker Controller', projectNames: ['Visor', 'Clanker Controller'], title: 'Bridge quota sync', lastMessage: { role: 'assistant', agent: 'codex', text: 'Updated the Visor quota polling loop.' }, latestAgent: 'codex', models: ['codex'], updatedAt: iso(8), state: 'running' },
  { id: 'c3', projectId: 'clanker', touchedProjectIds: ['clanker'], projectName: 'Clanker Controller', projectNames: ['Clanker Controller'], title: 'Glass attachment opacity', lastMessage: { role: 'assistant', agent: 'gemini', text: 'Matched bud veil opacity to the composer.' }, latestAgent: 'gemini', models: ['gemini'], updatedAt: iso(25), state: null },
  { id: 'v1', projectId: 'visor', touchedProjectIds: ['visor'], projectName: 'Visor', projectNames: ['Visor'], title: 'Overlay focus ring', lastMessage: { role: 'assistant', agent: 'claude', text: 'Waiting for approval to run build.' }, latestAgent: 'claude', models: ['claude'], updatedAt: iso(4), state: 'waiting' },
  { id: 'p1', projectId: 'portfolio', touchedProjectIds: ['portfolio'], projectName: 'Portfolio 2026', projectNames: ['Portfolio 2026'], title: 'Hero typography', lastMessage: { role: 'user', text: 'Tighten the display tracking.' }, latestAgent: 'gemini', models: ['gemini'], updatedAt: iso(90), state: null },
];

const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width: 540, height: 920 }, deviceScaleFactor: 2 });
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
    const send = message => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message);
    await page.evaluate((t) => {
      document.body.classList.toggle('vscode-light', t === 'light');
      document.body.classList.toggle('vscode-dark', t === 'dark');
    }, theme);
    await send({ type: 'chatLoaded', chat: { id: 'c1', projectId: 'clanker', messages: [], turnQueue: { turns: [], paused: false } } });
    await send({ type: 'project', project: projects[0], projects, projectFolders, pinnedProjectIds: [], chatId: 'c1', required: false });
    await send({ type: 'history', sessions });
    await page.waitForTimeout(250);

    // 1. Standalone Recent list is gone; chats live inside expanded Clanker Controller project dropdown.
    assert.equal(await page.locator('#historyList').count(), 0, 'standalone Recent pill removed');
    const clankerBranch = page.locator('.project-branch[data-id="clanker"]');
    assert.equal(await clankerBranch.locator('.project-chats-tray').count(), 1, 'active project auto-expands its chats dropdown');
    assert.equal(await clankerBranch.locator('.project-chats-tray .history-item').count(), 3, 'all 3 Clanker chats shown inside its dropdown');

    // 2. Chat tiles lead with provider logo, NOT redundant project icon.
    assert.equal(await clankerBranch.locator('.project-chats-tray .history-row .history-project-icon').count(), 0, 'chat tiles drop the redundant project icon');
    assert.equal(await clankerBranch.locator('.project-chats-tray .history-row .agent-logo').count(), 3, 'chat tiles lead with their provider logos');

    // 3. Hover peek omits parent project icon & name, keeping only other touched projects (Visor on c2).
    const c1Peek = clankerBranch.locator('.history-item[data-id="c1"] .history-peek');
    assert.equal(await c1Peek.locator('.history-peek-icons .history-project-icon').count(), 0, 'c1 hover peek omits parent project icon');
    assert.equal(await c1Peek.locator('.history-peek-project').textContent(), '', 'c1 hover peek omits redundant parent project name');
    const c2Peek = clankerBranch.locator('.history-item[data-id="c2"] .history-peek');
    assert.equal(await c2Peek.locator('.history-peek-icons .history-project-icon').count(), 1, 'c2 hover peek keeps cross-project touched icon (Visor)');

    // 4. Collapsed project folder shows 2x2 project mini-grid and rolls up waiting state from Visor!
    const folderItem = page.locator('.project-item[data-folder-id="f-tools"]');
    assert.equal(await folderItem.locator('.project-tile .project-folder-grid .project-folder-cell').count(), 2, 'collapsed folder shows mini-grid of member projects');
    assert.equal(await folderItem.locator('.project-tile.is-waiting').count(), 1, 'collapsed folder rolls up waiting state from child project');

    // Screenshot 1: collapsed folder + expanded active project with chats dropdown
    await page.locator('.project-toolbar.is-rail').scrollIntoViewIfNeeded();
    await page.waitForTimeout(120);
    const railBox = await page.locator('.project-toolbar.is-rail').boundingBox();
    await page.screenshot({
      path: path.join(outDir, `rail-collapsed-folder-${theme}.png`),
      clip: { x: Math.max(0, Math.floor(railBox.x - 16)), y: Math.max(0, Math.floor(railBox.y - 12)), width: Math.ceil(railBox.width + 24), height: Math.min(920 - Math.max(0, Math.floor(railBox.y - 12)), Math.ceil(railBox.height + 24)) },
    });

    // 5. Click folder to expand -> click Visor to toggle its dropdown -> does NOT send openProject!
    await folderItem.click();
    await page.waitForTimeout(260);
    assert.equal(await page.locator('.project-folder-group[data-folder-id="f-tools"].is-expanded').count(), 1, 'folder expanded');
    await page.locator('.project-item[data-id="visor"]').click();
    await page.waitForTimeout(260);
    assert.equal(await page.evaluate(() => window.sent.filter(m => m.type === 'openProject').length), 0, 'clicking a project tile only toggles its dropdown, never fires openProject');
    assert.equal(await page.locator('.project-branch[data-id="visor"] .project-chats-tray .history-item').count(), 1, 'Visor dropdown expanded inside folder');

    await page.mouse.move(5, 5);
    await page.waitForTimeout(260);
    const railBox2 = await page.locator('.project-toolbar.is-rail').boundingBox();
    await page.screenshot({
      path: path.join(outDir, `rail-expanded-folder-${theme}.png`),
      clip: { x: Math.max(0, Math.floor(railBox2.x - 16)), y: Math.max(0, Math.floor(railBox2.y - 12)), width: Math.ceil(railBox2.width + 24), height: Math.min(920 - Math.max(0, Math.floor(railBox2.y - 12)), Math.ceil(railBox2.height + 24)) },
    });

    // 6. Clicking + inside Visor dropdown emits newChat with projectId='visor', and clicking v1 emits restoreChat.
    await page.locator('.project-branch[data-id="visor"] .project-chats-add').click();
    assert.deepEqual(await page.evaluate(() => window.sent.filter(m => m.type === 'newChat').at(-1)), { type: 'newChat', projectId: 'visor' });
    await page.locator('.project-branch[data-id="visor"] .history-item[data-id="v1"]').click();
    assert.deepEqual(await page.evaluate(() => window.sent.filter(m => m.type === 'restoreChat').at(-1)), { type: 'restoreChat', id: 'v1' });

    // 7. Hover a chat tile inside the expanded tray to verify clean hover peek without redundant project icon.
    if (theme === 'light') {
      await page.locator('.project-item[data-id="clanker"]').click();
      await page.waitForTimeout(260);
      await page.locator('.project-branch[data-id="clanker"] .history-item[data-id="c1"]').hover();
      await page.waitForTimeout(350);
      const railBox3 = await page.locator('.project-toolbar.is-rail').boundingBox();
      await page.screenshot({
        path: path.join(outDir, 'rail-chat-hover-light.png'),
        clip: { x: Math.max(0, Math.floor(railBox3.x - 310)), y: Math.max(0, Math.floor(railBox3.y - 10)), width: Math.min(540, Math.ceil(railBox3.width + 320)), height: Math.min(760 - Math.max(0, Math.floor(railBox3.y - 10)), Math.ceil(railBox3.height + 20)) },
      });
      await page.mouse.move(5, 5);
    }

    // 8. Open All Projects modal and inspect folder cards + New folder creator.
    await page.locator('#allProjectsBtn').click();
    await page.waitForTimeout(220);
    assert.equal(await page.locator('#projectsModal .project-folder-card').count(), 1, 'All Projects shows folder card');
    assert.equal(await page.locator('#projectsModal .project-folder-card .project-gallery-card').count(), 2, 'folder card lists its 2 member projects');
    if (theme === 'light') {
      const sheetBox = await page.locator('#projectsModal .fs-modal-sheet').boundingBox();
      await page.screenshot({
        path: path.join(outDir, 'all-projects-folders-light.png'),
        clip: { x: Math.max(0, Math.floor(sheetBox.x - 8)), y: Math.max(0, Math.floor(sheetBox.y - 8)), width: Math.ceil(sheetBox.width + 16), height: Math.min(760 - Math.max(0, Math.floor(sheetBox.y - 8)), Math.ceil(sheetBox.height + 16)) },
      });
    }

    assert.deepEqual(errors, [], `zero page errors in ${theme} theme`);
    await page.close();
  }
  console.log('rail-project-tree ok (dark & light verified, screenshots saved to out/ui-review/rail-project-tree)');
} finally {
  await browser.close();
}
