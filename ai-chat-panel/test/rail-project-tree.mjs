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
  { id: 'archive', name: 'Old Sandbox', root: '/workspace/Archive' },
];
const projectFolders = [
  { id: 'f-tools', name: 'Dev Tools', projectIds: ['visor', 'portfolio'], pinned: true, pinnedAt: 1000, createdAt: iso(120), updatedAt: iso(5) },
];
const sessions = [
  { id: 'c1', projectId: 'clanker', touchedProjectIds: ['clanker'], projectName: 'Clanker Controller', projectNames: ['Clanker Controller'], title: 'Sidebar tree redesign', lastMessage: { role: 'assistant', agent: 'claude', text: 'Nested project folders and chat dropdowns are ready.' }, latestAgent: 'claude', models: ['claude'], updatedAt: iso(1), selected: true, state: null, pinned: true, pinOrder: 0 },
  { id: 'c2', projectId: 'clanker', touchedProjectIds: ['visor', 'clanker'], projectName: 'Clanker Controller', projectNames: ['Visor', 'Clanker Controller'], title: 'Bridge quota sync', lastMessage: { role: 'assistant', agent: 'codex', text: 'Updated the Visor quota polling loop.' }, latestAgent: 'codex', models: ['codex'], updatedAt: iso(8), state: 'running' },
  { id: 'c3', projectId: 'clanker', touchedProjectIds: ['clanker'], projectName: 'Clanker Controller', projectNames: ['Clanker Controller'], title: 'Glass attachment opacity', lastMessage: { role: 'assistant', agent: 'gemini', text: 'Matched bud veil opacity to the composer.' }, latestAgent: 'gemini', models: ['gemini'], updatedAt: iso(25), state: null },
  { id: 'c4', projectId: 'clanker', touchedProjectIds: ['clanker'], projectName: 'Clanker Controller', projectNames: ['Clanker Controller'], title: 'Older archived chat 4', lastMessage: { role: 'assistant', agent: 'claude', text: 'Should be hidden by default limit of 3.' }, latestAgent: 'claude', models: ['claude'], updatedAt: iso(120), state: null },
  { id: 'c5', projectId: 'clanker', touchedProjectIds: ['clanker'], projectName: 'Clanker Controller', projectNames: ['Clanker Controller'], title: 'Older archived chat 5', lastMessage: { role: 'assistant', agent: 'codex', text: 'Should also be hidden without a +N chip.' }, latestAgent: 'codex', models: ['codex'], updatedAt: iso(240), state: null },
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
    await send({
      type: 'quotas',
      quotas: {
        claude: { fiveHour: { remaining: 76, resetsAt: Math.floor(now / 1000) + 7200 }, sevenDay: { remaining: 82, resetsAt: Math.floor(now / 1000) + 250000 } },
        codex: { fiveHour: { remaining: 92, resetsAt: Math.floor(now / 1000) + 10800 }, sevenDay: { remaining: 88, resetsAt: Math.floor(now / 1000) + 320000 } },
        gemini: { fiveHour: { remaining: 84, resetsAt: Math.floor(now / 1000) + 5400 }, sevenDay: { remaining: 90, resetsAt: Math.floor(now / 1000) + 400000 } },
      },
    });
    await page.waitForTimeout(250);

    // 0. 3-zone fixed/scroll/fixed rail geometry: top (buttons + detail slider), middle (scrollable projects), bottom (fixed usage).
    const topBox = await page.locator('.rail-top').boundingBox();
    const midBox = await page.locator('.rail-scroll').boundingBox();
    const botBox = await page.locator('.rail-bottom').boundingBox();
    const railRect = await page.locator('.rail').boundingBox();
    assert.equal(railRect.width, 58, 'the rail opens as a slim vertical dock');
    assert.ok(topBox.y < midBox.y && midBox.y + midBox.height <= botBox.y + 1, 'top buttons+slider -> middle projects -> bottom usage');
    assert.equal(await page.locator('.rail-top #detailSlider').count(), 1, 'detail slider pinned in top zone');
    assert.equal(await page.locator('.rail-bottom #modelCards').count(), 1, 'usage circles pinned in bottom zone');

    // 1. Standalone Recent list is gone; top-level projects default to 3, chats per project default to 3, and no +N chip.
    assert.equal(await page.locator('#historyList').count(), 0, 'standalone Recent pill removed');
    assert.equal(await page.locator('.project-pill > :is(.project-branch, .project-folder-group)').count(), 3, 'default limit caps top-level rail projects to 3');
    assert.equal(await page.locator('.project-branch[data-id="archive"]').count(), 0, 'older 4th project stays tucked in All projects');
    const clankerBranch = page.locator('.project-branch[data-id="clanker"]');
    assert.equal(await clankerBranch.locator('.project-chats-tray').count(), 1, 'active project auto-expands its chats dropdown');
    assert.equal(await clankerBranch.locator('.project-chats-tray .history-item').count(), 3, 'default limit caps project chats to 3');
    assert.equal(await clankerBranch.locator('.project-chats-more').count(), 0, 'no +N overflow button');

    // Full rail screenshot (fixed top + scrollable middle + fixed bottom)
    await page.screenshot({
      path: path.join(outDir, `rail-full-${theme}.png`),
      clip: { x: Math.max(0, Math.floor(railRect.x - 10)), y: 0, width: Math.ceil(railRect.width + 10), height: 920 },
    });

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

    // 5. Click folder to expand -> click Visor to toggle its dropdown -> Clanker STAYS open alongside Visor!
    await folderItem.click();
    await page.waitForTimeout(260);
    assert.equal(await page.locator('.project-folder-group[data-folder-id="f-tools"].is-expanded').count(), 1, 'folder expanded');
    await page.locator('.project-item[data-id="visor"]').click();
    await page.waitForTimeout(260);
    assert.equal(await page.evaluate(() => window.sent.filter(m => m.type === 'openProject').length), 0, 'clicking a project tile only toggles its dropdown, never fires openProject');
    assert.equal(await page.locator('.project-branch[data-id="visor"] .project-chats-tray .history-item').count(), 1, 'Visor dropdown expanded inside folder');
    assert.equal(await page.locator('.project-branch[data-id="clanker"] .project-chats-tray .history-item').count(), 3, 'Clanker stays expanded while Visor is also open');
    await page.locator('.project-item[data-id="portfolio"]').click();
    await page.waitForTimeout(180);
    assert.equal(await page.locator('.project-branch[data-id="portfolio"] .project-chats-tray .history-item').count(), 1, 'Portfolio also opens alongside Visor and Clanker');
    assert.equal(await page.locator('.project-branch[data-id="visor"] .project-chats-tray .history-item').count(), 1, 'Visor still stays open');
    assert.equal(await page.locator('.project-branch[data-id="clanker"] .project-chats-tray .history-item').count(), 3, 'Clanker still stays open');

    await page.mouse.move(5, 5);
    await page.waitForTimeout(260);
    const railBox2 = await page.locator('.project-toolbar.is-rail').boundingBox();
    await page.screenshot({
      path: path.join(outDir, `rail-expanded-folder-${theme}.png`),
      clip: { x: Math.max(0, Math.floor(railBox2.x - 16)), y: Math.max(0, Math.floor(railBox2.y - 12)), width: Math.ceil(railBox2.width + 24), height: Math.min(920 - Math.max(0, Math.floor(railBox2.y - 12)), Math.ceil(railBox2.height + 24)) },
    });

    // 6. Redundant + buttons inside project trays and hover peeks are gone; clicking v1 still emits restoreChat.
    assert.equal(await page.locator('.project-chats-add').count(), 0, 'no redundant + button under project trays');
    assert.equal(await page.locator('.project-new-chat').count(), 0, 'no redundant + button inside project hover peeks');
    await page.locator('.project-branch[data-id="visor"] .history-item[data-id="v1"]').click();
    assert.deepEqual(await page.evaluate(() => window.sent.filter(m => m.type === 'restoreChat').at(-1)), { type: 'restoreChat', id: 'v1' });

    // 7. Hover a chat tile inside the expanded Clanker tray (already open) to verify clean hover peek without redundant project icon.
    if (theme === 'light') {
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

    // 9. Visiting many projects in sequence never accumulates past the railProjects limit (3).
    await page.keyboard.press('Escape');
    const manyProjects = [
      { id: 'p1', name: 'Clanker Controller', root: '/dev/clanker', iconUri: projects[0].iconUri },
      { id: 'p2', name: 'MP', root: '/dev/mp' },
      { id: 'p3', name: 'Visor', root: '/dev/visor', iconUri: projects[1].iconUri },
      { id: 'p4', name: 'Website', root: '/dev/web' },
      { id: 'p5', name: 'Billing', root: '/dev/billing' },
      { id: 'p6', name: 'Local Sync', root: '/dev/local-sync' },
    ];
    const manySessions = manyProjects.map((p, i) => ({
      id: `s-${p.id}`,
      projectId: p.id,
      title: `${p.name} chat`,
      models: [i % 2 ? 'claude' : 'codex'],
      latestAgent: i % 2 ? 'claude' : 'codex',
      updatedAt: new Date(now - (i + 1) * 60000).toISOString(),
    }));
    await send({ type: 'railLimits', value: { projects: 3, chats: 3 } });
    await send({ type: 'history', sessions: manySessions });
    // Visit older projects one by one (which auto-expands each project) and then return to p1.
    for (const active of [manyProjects[5], manyProjects[4], manyProjects[3], manyProjects[2], manyProjects[1], manyProjects[0]]) {
      await send({ type: 'project', project: active, projects: manyProjects, projectFolders: [], pinnedProjectIds: [], chatId: `s-${active.id}`, required: false });
    }
    await page.waitForTimeout(180);
    const topIds = await page.locator('.project-pill > .project-branch').evaluateAll((els) => els.map((el) => el.dataset.id));
    assert.deepEqual(topIds, ['p1', 'p2', 'p3'], 'visiting 6 projects still caps the sidebar strictly to the 3 most recent');
    if (theme === 'dark') {
      const capBox = await page.locator('.project-pill').boundingBox();
      await page.screenshot({
        path: path.join(outDir, 'rail-capped-3-dark.png'),
        clip: { x: Math.max(0, Math.floor(capBox.x - 10)), y: Math.max(0, Math.floor(capBox.y - 10)), width: Math.ceil(capBox.width + 20), height: Math.min(900 - Math.max(0, Math.floor(capBox.y - 10)), Math.ceil(capBox.height + 20)) },
      });
    }

    assert.deepEqual(errors, [], `zero page errors in ${theme} theme`);
    await page.close();
  }
  console.log('rail-project-tree ok (dark & light verified, screenshots saved to out/ui-review/rail-project-tree)');
} finally {
  await browser.close();
}
