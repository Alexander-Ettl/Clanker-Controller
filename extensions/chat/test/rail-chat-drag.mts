import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture.ts').seedModels();
const uri = (file) => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension.ts');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = fileURLToPath(new URL('../out/ui-review/rail-chat-drag/', import.meta.url));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: { sidebar: true }, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (value) => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const svgUri = (fill) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${fill}"/><rect x="10" y="10" width="12" height="12" rx="2" fill="#fff"/></svg>`).toString('base64')}`;
const now = Date.now();
const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();
const projects = [
  { id: 'clanker', name: 'Clanker Controller', root: '/w/Clanker', iconUri: svgUri('#f97316') },
  { id: 'px', name: 'Project X', root: '/w/PX', iconUri: svgUri('#a855f7') },
  { id: 'c1', name: 'Course 1', root: '/w/Course1', iconUri: svgUri('#22c55e') },
  { id: 'c2', name: 'Course 2', root: '/w/Course2', iconUri: svgUri('#38bdf8') },
];
const projectFolders = [{ id: 'hw', name: 'Homework', projectIds: ['c1', 'c2'], parentId: null, pinned: false, pinnedAt: null, createdAt: iso(500), updatedAt: iso(300) }];
const chat = (id, projectId, title, extra = {}) => ({
  id, projectId, touchedProjectIds: [projectId],
  projectName: projects.find((p) => p.id === projectId)?.name || '',
  projectNames: [], title,
  lastMessage: { role: 'assistant', agent: 'claude', text: title },
  latestAgent: 'claude', models: ['claude'], updatedAt: iso(2), state: null, messageCount: 4, branchCount: 1,
  ...extra,
});
const sessions = [
  chat('chat-idle', 'clanker', 'Auth refactor', { selected: true, messageCount: 6 }),
  chat('chat-wt', 'clanker', 'Worktree branch', { worktreeBranch: 'clanker/feat-wt', updatedAt: iso(5) }),
  chat('chat-other', 'px', 'Landing page', { updatedAt: iso(12) }),
];

const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width: 460, height: 820 }, deviceScaleFactor: 2 });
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
      let saved = {};
      window.acquireVsCodeApi = () => ({ postMessage(message) { window.sent.push(message); }, getState: () => saved, setState(next) { saved = next; } });
    });
    await page.goto(origin);
    await page.locator('#stopBtn').waitFor({ state: 'attached' });
    const send = (message) => page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), message);
    await page.evaluate((t) => { document.body.classList.toggle('vscode-light', t === 'light'); document.body.classList.toggle('vscode-dark', t === 'dark'); }, theme);
    await send({ type: 'chatLoaded', chat: { id: 'chat-idle', projectId: 'clanker', messages: [], turnQueue: { turns: [], paused: false } } });
    await send({ type: 'project', project: projects[0], projects, projectFolders, pinnedProjectIds: [], chatId: 'chat-idle', required: false });
    await send({ type: 'railLimits', value: { projects: 8, chats: 8 } });
    await send({ type: 'history', sessions });
    await page.waitForTimeout(260);

    const center = async (sel) => {
      const b = await page.locator(sel).first().boundingBox();
      assert.ok(b, `${sel} is visible`);
      return { x: b.x + b.width / 2, y: b.y + Math.min(b.height, 36) / 2 };
    };
    const drag = async (fromSel, toSel, { hold = 0, release = true } = {}) => {
      const a = await center(fromSel);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(a.x - 6, a.y + 6, { steps: 2 });
      const b = await center(toSel);
      await page.mouse.move(b.x, b.y, { steps: 10 });
      if (hold) await page.waitForTimeout(hold);
      if (release) await page.mouse.up();
    };
    const shotGhost = async (name) => {
      const rail = await page.locator('.rail').boundingBox();
      const ghost = await page.locator('.rail-drag-ghost').boundingBox();
      const cap = await page.locator('.rail-drag-caption').boundingBox();
      const top = Math.max(0, Math.min(ghost.y, cap.y) - 80);
      const bottom = Math.min(820, Math.max(ghost.y + ghost.height, cap.y + cap.height) + 80);
      const left = Math.max(0, Math.min(cap.x, rail.x) - 10);
      await page.screenshot({ path: path.join(outDir, `${name}-${theme}.png`), clip: { x: left, y: top, width: 460 - left, height: bottom - top } });
    };

    const idleChatSel = '.project-chats-tray .history-item[data-id="chat-idle"]';
    const wtChatSel = '.project-chats-tray .history-item[data-id="chat-wt"]';
    const pxTile = '.project-item[data-id="px"] > .project-tile';
    const hwTile = '.project-item[data-folder-id="hw"] > .project-tile';

    // 1. Drag idle chat onto Project X -> ghost data-kind="chat", caption, is-drop-chat, commit posts moveChatToProject
    await drag(idleChatSel, pxTile, { release: false });
    assert.equal(await page.locator('.rail-drag-ghost').getAttribute('data-kind'), 'chat');
    const capText = await page.locator('.rail-drag-caption').innerText();
    assert.match(capText, /Move chat to Project X/);
    assert.match(capText, /Starts a fresh CLI session/);
    assert.ok(await page.locator('.project-item[data-id="px"]').evaluate((el) => el.classList.contains('is-drop-chat')));
    await shotGhost('chat-to-project');
    await page.mouse.up();
    const moveMsg = await page.evaluate(() => window.sent.findLast((m) => m.type === 'moveChatToProject'));
    assert.deepEqual(moveMsg, { type: 'moveChatToProject', chatId: 'chat-idle', projectId: 'px' });

    // Host acknowledges move -> Undo toast appears and clicking Undo posts undoChatProjectMove
    await send({ type: 'chatMoved', ok: true, token: 'mv-tok-1', chatId: 'chat-idle', projectId: 'px', targetName: 'Project X', title: 'Auth refactor', movedCount: 1 });
    await page.locator('.rail-undo-toast').waitFor({ state: 'visible' });
    assert.match(await page.locator('.rail-undo-toast').innerText(), /Moved “Auth refactor” to Project X/);
    await page.locator('.rail-undo-toast button').click();
    const undoMsg = await page.evaluate(() => window.sent.findLast((m) => m.type === 'undoChatProjectMove'));
    assert.deepEqual(undoMsg, { type: 'undoChatProjectMove', token: 'mv-tok-1' });

    // 2. Drag worktree-blocked chat -> blocked tone, zero moveChatToProject messages on release
    const movesBefore = await page.evaluate(() => window.sent.filter((m) => m.type === 'moveChatToProject').length);
    await drag(wtChatSel, pxTile, { release: false });
    assert.equal(await page.locator('.rail-drag-caption').getAttribute('data-tone'), 'blocked');
    assert.match(await page.locator('.rail-drag-caption').innerText(), /Remove worktree first/);
    await shotGhost('chat-blocked');
    await page.mouse.up();
    const movesAfter = await page.evaluate(() => window.sent.filter((m) => m.type === 'moveChatToProject').length);
    assert.equal(movesAfter, movesBefore, 'blocked chat drop never posts moveChatToProject');

    // 3. Drag idle chat over collapsed folder -> dwell opens folder so Course 1 appears
    await drag(idleChatSel, hwTile, { hold: 680, release: false });
    assert.equal(await page.locator('.project-branch[data-id="c1"]').count(), 1, 'dwelling chat over collapsed folder opens it');
    await page.keyboard.press('Escape');

    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('rail-chat-drag ok');
} finally {
  await browser.close();
}
