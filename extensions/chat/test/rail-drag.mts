import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture.ts').seedModels();
const uri = file => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension.ts');
Module._load = originalLoad;
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = fileURLToPath(new URL('../../../out/ui-review/rail-drag/', import.meta.url));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: { sidebar: true }, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: value => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const svgUri = (fill) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${fill}"/><rect x="10" y="10" width="12" height="12" rx="2" fill="#fff"/></svg>`).toString('base64')}`;
const now = Date.now();
const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();
const projects = [
  { id: 'clanker', name: 'Clanker Controller', root: '/w/Clanker', iconUri: svgUri('#f97316') },
  { id: 'c1', name: 'Course 1', root: '/w/Course1', iconUri: svgUri('#22c55e') },
  { id: 'c2', name: 'Course 2', root: '/w/Course2', iconUri: svgUri('#38bdf8') },
  { id: 'px', name: 'Project X', root: '/w/PX', iconUri: svgUri('#a855f7') },
  { id: 'py', name: 'Project Y', root: '/w/PY', iconUri: svgUri('#ec4899') },
];
const folder = (id, name, projectIds) => ({ id, name, projectIds, parentId: null, pinned: false, pinnedAt: null, createdAt: iso(500), updatedAt: iso(300) });
const projectFolders = [folder('hw', 'Homework', ['c1', 'c2'])];
const chat = (id, projectId, title, agent, minAgo) => ({ id, projectId, touchedProjectIds: [projectId], projectName: projects.find(p => p.id === projectId).name, projectNames: [], title, lastMessage: { role: 'assistant', agent, text: title }, latestAgent: agent, models: [agent], updatedAt: iso(minAgo), state: null });
const sessions = [
  chat('k1', 'clanker', 'Rail drag preview', 'claude', 1),
  chat('k4', 'px', 'Landing page', 'claude', 14),
];

const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width: 420, height: 860 }, deviceScaleFactor: 2 });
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
      let saved = {};
      window.acquireVsCodeApi = () => ({ postMessage(message) { window.sent.push(message); }, getState: () => saved, setState(next) { saved = next; } });
    });
    await page.goto(origin);
    await page.locator('#stopBtn').waitFor({ state: 'attached' });
    const send = message => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message);
    await page.evaluate((t) => { document.body.classList.toggle('vscode-light', t === 'light'); document.body.classList.toggle('vscode-dark', t === 'dark'); }, theme);
    await send({ type: 'chatLoaded', chat: { id: 'k1', projectId: 'clanker', messages: [], turnQueue: { turns: [], paused: false } } });
    await send({ type: 'project', project: projects[0], projects, projectFolders, pinnedProjectIds: [], chatId: 'k1', required: false });
    await send({ type: 'railLimits', value: { projects: 8, chats: 8 } });
    await send({ type: 'history', sessions });
    await page.waitForTimeout(300);
    const sent = type => page.evaluate(t => window.sent.filter(m => m.type === t), type);
    const center = async (sel) => { const b = await page.locator(sel).first().boundingBox(); assert.ok(b, `${sel} is on screen`); return { x: b.x + b.width / 2, y: b.y + Math.min(b.height, 40) / 2 }; };
    // A real pointer drag: press, nudge past the threshold, travel, optionally hold, then (unless told not to) release.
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
    const caption = () => page.locator('.rail-drag-caption').innerText();
    const shotGhost = async (name) => {
      const rail = await page.locator('.rail').boundingBox();
      const ghost = await page.locator('.rail-drag-ghost').boundingBox();
      const cap = await page.locator('.rail-drag-caption').boundingBox();
      const top = Math.max(0, Math.min(ghost.y, cap.y) - 90), bottom = Math.min(860, Math.max(ghost.y + ghost.height, cap.y + cap.height) + 90);
      const left = Math.max(0, Math.min(cap.x, rail.x) - 10);
      await page.screenshot({ path: path.join(outDir, `${name}-${theme}.png`), clip: { x: left, y: top, width: 420 - left, height: bottom - top } });
    };
    const projectTile = id => `.project-item[data-id="${id}"] > .project-tile`;
    const folderTile = id => `.project-item[data-folder-id="${id}"] > .project-tile`;

    // 1. The reported case: open the accidental folder and drag a project out over its header. The caption says what
    //    happens, including that the folder dissolves because one project would be left.
    await page.locator(folderTile('hw')).click({ force: true });
    await page.waitForTimeout(260);
    assert.equal(await page.locator('.project-branch[data-id="c1"]').count(), 1, 'Homework is open');
    await drag(projectTile('c1'), folderTile('hw'), { release: false });
    assert.match(await caption(), /Move out of Homework/);
    assert.match(await caption(), /Ungroups “Homework”: one project would be left/);
    assert.ok(await page.locator('.project-folder-group[data-folder-id="hw"]').evaluate(el => el.classList.contains('is-drop-leaving')), 'the folder being left is outlined');
    await shotGhost('out-of-folder');
    await page.mouse.up();
    assert.deepEqual((await sent('setProjectFolder')).at(-1), { type: 'setProjectFolder', projectId: 'c1', folderId: null, tidy: 'hw' });
    await page.locator('.rail-undo-toast').waitFor({ state: 'visible' });
    assert.match(await page.locator('.rail-undo-toast').innerText(), /Moved Course 1 out of Homework/);
    await page.waitForTimeout(260);
    await page.screenshot({ path: path.join(outDir, `undo-${theme}.png`), clip: await page.locator('.rail-undo-toast').boundingBox().then(b => ({ x: b.x - 12, y: b.y - 12, width: b.width + 24, height: b.height + 24 })) });
    await page.locator('.rail-undo-toast button').click();
    assert.deepEqual((await sent('restoreProjectFolders')).at(-1)?.folders?.map(f => [f.id, f.projectIds]), [['hw', ['c1', 'c2']]], 'Undo restores the folder exactly');
    assert.equal(await page.locator('.rail-drag-ghost').count() <= 1, true);

    // 2. Dropping on a top-level project (not just the empty rail) also takes it out.
    await drag(projectTile('c2'), projectTile('px'), { release: false });
    assert.match(await caption(), /Move out of Homework/);
    assert.match(await caption(), /Hold to make a folder with Project X/);
    await page.mouse.up();
    assert.deepEqual((await sent('setProjectFolder')).at(-1), { type: 'setProjectFolder', projectId: 'c2', folderId: null, tidy: 'hw' });

    // 3. No more accidental folders: a quick drop on another loose project does nothing; holding makes the folder.
    const createdBefore = (await sent('createProjectFolder')).length;
    await drag(projectTile('px'), projectTile('py'), { release: false });
    assert.match(await caption(), /Hold to make a folder\s+with Project Y/);
    assert.ok(await page.locator('.rail-drag-hold').isVisible(), 'a ring counts the hold down');
    await shotGhost('hold');
    await page.mouse.up();
    assert.equal((await sent('createProjectFolder')).length, createdBefore, 'a quick drop makes no folder');
    await drag(projectTile('px'), projectTile('py'), { hold: 700, release: false });
    assert.match(await caption(), /New folder with Project Y/);
    assert.ok(await page.locator('.project-item[data-id="py"]').evaluate(el => el.classList.contains('is-drop-group')));
    await shotGhost('group');
    await page.mouse.up();
    assert.deepEqual((await sent('createProjectFolder')).at(-1), { type: 'createProjectFolder', name: 'New folder', projectIds: ['py', 'px'] });

    // 4. Into a folder, and Escape cancels a drag without doing anything.
    await page.locator(folderTile('hw')).click({ force: true }); // close Homework
    await page.waitForTimeout(260);
    await drag(projectTile('px'), folderTile('hw'), { release: false });
    assert.match(await caption(), /Move into Homework/);
    await shotGhost('into');
    const movesBefore = (await sent('setProjectFolder')).length;
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.equal((await sent('setProjectFolder')).length, movesBefore, 'Escape cancels');
    await drag(projectTile('px'), folderTile('hw'));
    assert.deepEqual((await sent('setProjectFolder')).at(-1), { type: 'setProjectFolder', projectId: 'px', folderId: 'hw' });

    // 5. A plain click still opens a project (the drag code must not eat clicks).
    await page.waitForTimeout(300);
    await page.locator(projectTile('py')).click({ force: true });
    await page.waitForTimeout(260);
    assert.equal(await page.locator('.project-branch[data-id="py"].is-expanded').count(), 1, 'a click still expands');

    assert.equal(await page.locator('.rail-drag-ghost').count(), 0, 'no ghost is left behind');
    assert.deepEqual(errors, [], `no page errors: ${errors.join('; ')}`);
    await page.close();
  }
  console.log('rail-drag ok');
} finally {
  await browser.close();
}
