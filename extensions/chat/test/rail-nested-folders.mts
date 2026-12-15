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
const outDir = fileURLToPath(new URL('../../../out/ui-review/rail-nested-folders/', import.meta.url));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: { sidebar: true }, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: value => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const svgUri = (fill, shape) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${shape.replace('FILL', fill)}</svg>`).toString('base64')}`;
const mark = (fill, glyph) => svgUri(fill, `<rect width="32" height="32" rx="8" fill="FILL"/>${glyph}`);
const now = Date.now();
const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();
const sq = '<rect x="10" y="10" width="12" height="12" rx="2" fill="#fff"/>';
const projects = [
  { id: 'clanker', name: 'Clanker Controller', root: '/w/Clanker', iconUri: mark('#f97316', sq) },
  { id: 'c1', name: 'Course 1', root: '/w/Course1', iconUri: mark('#22c55e', sq) },
  { id: 'c2', name: 'Course 2', root: '/w/Course2', iconUri: mark('#38bdf8', sq) },
  { id: 'px', name: 'Project X', root: '/w/PX', iconUri: mark('#a855f7', sq) },
  { id: 'py', name: 'Project Y', root: '/w/PY', iconUri: mark('#ec4899', sq) },
  { id: 'pz', name: 'Project Z', root: '/w/PZ', iconUri: mark('#eab308', sq) },
];
const folder = (id, name, projectIds, parentId = null, extra = {}) => ({ id, name, projectIds, parentId, pinned: false, pinnedAt: null, createdAt: iso(500), updatedAt: iso(300), ...extra });
const projectFolders = [
  folder('hw', 'Homework', ['c1', 'c2']),
  folder('pp', 'Personal Projects', []),
  folder('sa', 'Subfolder A', ['px'], 'pp'),
  folder('sb', 'Subfolder B', ['py'], 'pp'),
  folder('ar', 'Archive', ['pz'], 'sa'),
];
const chat = (id, projectId, title, agent, minAgo, state = null) => ({ id, projectId, touchedProjectIds: [projectId], projectName: projects.find(p => p.id === projectId).name, projectNames: [], title, lastMessage: { role: 'assistant', agent, text: title }, latestAgent: agent, models: [agent], updatedAt: iso(minAgo), state });
const sessions = [
  chat('k1', 'clanker', 'Nested folders', 'claude', 1),
  chat('h1', 'c1', 'Essay outline', 'gemini', 30),
  chat('x1', 'px', 'Landing page', 'claude', 50),
  chat('z1', 'pz', 'Old experiment', 'codex', 90, 'waiting'),
];
const flat = (rows) => rows.map(r => r.trim()).join('|');

const browser = await chromium.launch({ headless: true });
try {
  for (const [theme, wide] of [['dark', false], ['light', false], ['dark', true], ['light', true]]) {
    const tag = `${theme}${wide ? '-wide' : ''}`;
    const page = await browser.newPage({ viewport: { width: wide ? 760 : 380, height: 820 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route(`${origin}/**`, route => {
      const pathname = new URL(route.request().url()).pathname;
      const file = path.resolve(media, '.' + pathname);
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
    });
    await page.addInitScript((wideRail) => {
      window.sent = [];
      let saved = {};
      if (wideRail) localStorage.setItem('clanker.railSize.v1', JSON.stringify({ width: 250, collapsed: false }));
      window.acquireVsCodeApi = () => ({ postMessage(message) { window.sent.push(message); }, getState: () => saved, setState(next) { saved = next; window.savedState = next; } });
    }, wide);
    await page.goto(origin);
    await page.locator('#stopBtn').waitFor({ state: 'attached' });
    const send = message => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message);
    await page.evaluate((t) => { document.body.classList.toggle('vscode-light', t === 'light'); document.body.classList.toggle('vscode-dark', t === 'dark'); }, theme);
    await send({ type: 'chatLoaded', chat: { id: 'k1', projectId: 'clanker', messages: [], turnQueue: { turns: [], paused: false } } });
    await send({ type: 'project', project: projects[0], projects, projectFolders, pinnedProjectIds: [], chatId: 'k1', required: false });
    await send({ type: 'history', sessions });
    await page.waitForTimeout(300);
    const folderGroup = id => page.locator(`.project-folder-group[data-folder-id="${id}"]`);
    const folderTile = id => page.locator(`.project-item[data-folder-id="${id}"] .project-tile`);
    // A real pointer drag (media/rail-drag.js): press on the source tile, travel to the target tile, release.
    const dnd = async (sourceSel, targetSel) => {
      const box = async (sel) => { const b = await page.locator(sel).first().boundingBox(); return { x: b.x + b.width / 2, y: b.y + Math.min(b.height, 34) / 2 }; };
      // Both tiles on screen in the rail's scroll area, as a person would have them before dragging.
      for (const sel of [targetSel, sourceSel]) await page.locator(sel).first().evaluate(el => el.scrollIntoView({ block: 'nearest' }));
      const a = await box(sourceSel);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(a.x - 6, a.y + 6, { steps: 2 });
      const b = await box(targetSel);
      await page.mouse.move(b.x, b.y, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(60);
    };
    const sent = type => page.evaluate(t => window.sent.filter(m => m.type === t), type);
    if (wide) assert.ok(await page.locator('.project-wide-info').first().isVisible(), 'the extended rail reveals names');

    // 1. Only the top level shows; nothing below is rendered until its folder opens.
    assert.equal(await page.locator('.project-folder-group[data-depth="0"]').count(), 2, 'two top-level folders');
    assert.equal(await page.locator('.project-folder-group[data-depth="1"]').count(), 0, 'subfolders stay hidden inside a closed folder');
    // The deep project's waiting state rolls up through two levels to the top-level tile.
    assert.equal(await folderTile('pp').evaluate(el => el.classList.contains('is-waiting')), true, 'Personal Projects rolls up a waiting chat three levels down');
    assert.equal(await folderTile('hw').evaluate(el => el.classList.contains('is-waiting')), false);

    // 2. Open Personal Projects: its subfolders appear, one level deeper, closed.
    await folderTile('pp').click({ force: true });
    await page.waitForTimeout(240);
    assert.equal(await folderGroup('sa').count(), 1);
    assert.equal(await folderGroup('sb').count(), 1);
    assert.equal(await folderGroup('sa').getAttribute('data-depth'), '1');
    assert.equal(await page.locator('.project-item[data-folder-id="sa"]').getAttribute('aria-level'), '2');
    assert.equal(await folderTile('sa').evaluate(el => el.classList.contains('is-waiting')), true, 'the waiting state is shown on the subfolder that holds it');
    assert.equal(await page.locator('.project-branch[data-id="px"]').count(), 0, 'Subfolder A is closed, so Project X is not shown');

    // 3. Several folders open at once (Explorer style): Homework opens beside Personal Projects, and closes on its own.
    await folderTile('hw').click({ force: true });
    await page.waitForTimeout(240);
    assert.equal(await page.locator('.project-branch[data-id="c1"]').count(), 1);
    assert.equal(await folderGroup('sa').count(), 1, 'Personal Projects stays open while Homework opens');
    await folderTile('hw').click({ force: true });
    await page.waitForTimeout(240);
    assert.equal(await page.locator('.project-branch[data-id="c1"]').count(), 0, 'Homework closes on its own');
    assert.equal(await folderGroup('sa').count(), 1, 'and leaves Personal Projects open');

    // 4. Go three levels down.
    await folderTile('sa').click({ force: true });
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.project-branch[data-id="px"]').count(), 1);
    assert.equal(await folderGroup('ar').getAttribute('data-depth'), '2');
    await folderTile('ar').click({ force: true });
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.project-branch[data-id="pz"]').count(), 1, 'Project Z, three folders deep');
    assert.equal(await page.locator('.project-branch[data-id="pz"] .project-item').getAttribute('aria-level'), '4');

    // 5. Collapsing a parent keeps its children's open/closed state for next time, like the Explorer.
    await folderTile('pp').click({ force: true });
    await page.waitForTimeout(240);
    assert.equal(await folderGroup('sa').count(), 0);
    await folderTile('pp').click({ force: true });
    await page.waitForTimeout(240);
    assert.equal(await page.locator('.project-branch[data-id="pz"]').count(), 1, 'reopening restores the nested state');
    assert.ok((await page.evaluate(() => window.savedState?.railExpandedFolderIds || [])).includes('ar'), 'open folders are remembered');

    // Screenshot of the full tree
    const toolbar = await page.locator('.project-toolbar.is-rail').boundingBox();
    const railBox = await page.locator('.rail').boundingBox();
    await page.mouse.move(380, 780);
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(outDir, `tree-${tag}.png`), clip: { x: Math.max(0, railBox.x - 6), y: Math.max(0, toolbar.y - 8), width: Math.ceil(railBox.width + 12), height: Math.min(820 - Math.max(0, toolbar.y - 8), Math.ceil(toolbar.height + 16)) } });

    // 6. Keyboard: Left closes an open folder, Left again on a closed one steps up to its parent, Right reopens.
    await folderTile('ar').focus();
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.project-branch[data-id="pz"]').count(), 0, 'Left arrow closes Archive');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.evaluate(() => document.activeElement?.closest('.project-item')?.dataset.folderId), 'sa', 'Left on a closed folder moves focus to its parent');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => document.activeElement?.closest('.project-item')?.dataset.folderId), 'sa');
    await folderTile('ar').focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.project-branch[data-id="pz"]').count(), 1, 'Right arrow reopens Archive');

    // 7. Right-click menus.
    await page.locator('.project-item[data-folder-id="sb"]').click({ button: 'right', force: true });
    const menuTexts = await page.locator('.image-context-menu .image-context-item span').allTextContents();
    assert.ok(menuTexts.includes('New subfolder'), `folder menu offers New subfolder: ${menuTexts}`);
    assert.ok(menuTexts.includes('Move out to top level'), 'a nested folder can move back to the top');
    assert.ok(menuTexts.includes('Move into Homework'), 'and into another folder');
    assert.ok(menuTexts.includes('Move into Personal Projects / Subfolder A'), 'destinations show their full path');
    assert.ok(!menuTexts.includes('Move into Personal Projects / Subfolder B'), 'never into itself');
    assert.ok(!menuTexts.includes('Pin folder'), 'only top-level folders pin');
    await page.locator('.image-context-menu [data-action="newSubfolder"]').click();
    assert.deepEqual((await sent('createProjectFolder')).at(-1), { type: 'createProjectFolder', name: 'New folder', projectIds: [], parentId: 'sb' });
    await page.locator('.project-item[data-folder-id="pp"]').click({ button: 'right', force: true });
    const ppMenu = await page.locator('.image-context-menu .image-context-item span').allTextContents();
    assert.ok(!ppMenu.some(t => /Move into Personal Projects/.test(t)), 'a folder is never offered itself or its own subfolders');
    assert.ok(ppMenu.includes('Move into Homework') && ppMenu.includes('Pin folder'));
    await page.keyboard.press('Escape');
    await page.locator('.project-branch[data-id="px"] .project-item').click({ button: 'right', force: true });
    const projMenu = await page.locator('.image-context-menu .image-context-item span').allTextContents();
    assert.ok(projMenu.includes('Remove from Subfolder A') && projMenu.includes('Move to Personal Projects / Subfolder B'), `project menu uses folder paths: ${projMenu}`);
    await page.keyboard.press('Escape');

    // 8. Drag and drop: a folder onto another folder nests it; onto its own descendant does nothing.
    await folderTile('hw').click({ force: true }); // open Homework so it can take the drop
    await page.waitForTimeout(220);
    await dnd('.project-item[data-folder-id="sb"] > .project-tile', '.project-item[data-folder-id="hw"] > .project-tile');
    assert.deepEqual((await sent('setProjectFolderParent')).at(-1), { type: 'setProjectFolderParent', id: 'sb', parentId: 'hw' }, 'dropping a folder on a folder nests it');
    const before = (await sent('setProjectFolderParent')).length;
    await dnd('.project-item[data-folder-id="pp"] > .project-tile', '.project-item[data-folder-id="ar"] > .project-tile');
    assert.equal((await sent('setProjectFolderParent')).length, before, 'a folder cannot be dropped into its own subfolder');

    // 9. Flat mode lists projects directly and keeps folder commands out of the rail.
    const flatRail = { type: 'railLimits', value: { projects: 3, chats: 3, projectFolders: false } };
    await send(flatRail);
    assert.equal(await page.locator('.project-folder-group').count(), 0);
    assert.equal(await page.locator('.project-branch[data-id="pz"] .project-item').getAttribute('aria-level'), '1');
    assert.equal(await page.locator('.project-branch[data-id]').count(), 3, 'flat mode applies the project limit');
    await page.locator('.project-branch[data-id="pz"] .project-item').click({ button: 'right', force: true });
    assert.equal(await page.locator('.image-context-menu [data-action="newFolderWithProject"], .image-context-menu [data-action="removeFromFolder"], .image-context-menu [data-action="moveToFolder"]').count(), 0);
    await page.keyboard.press('Escape');
    await send({ ...flatRail, value: { ...flatRail.value, projectFolders: true } });
    assert.equal(await folderGroup('ar').count(), 1, 'turning folders back on restores the tree');
    await send(flatRail);
    await page.mouse.move(30, 780);
    await page.waitForTimeout(300);
    await page.locator('.project-toolbar.is-rail').screenshot({ path: path.join(outDir, `flat-${tag}.png`) });

    // 10. All Projects keeps nested sections in flat mode, and its folder editor still works.
    if (!wide) {
      await page.keyboard.press('Escape');
      await page.locator('#allProjectsBtn').dispatchEvent('click'); // a hover peek can sit over the button, so skip the pointer
      const sheet = page.locator('#projectsModal');
      await sheet.locator('.project-folder-card').first().waitFor();
      await page.waitForTimeout(250);
      assert.equal(await sheet.locator('.project-folder-card[data-depth="0"]').count(), 2);
      assert.equal(await sheet.locator('.project-folder-card[data-folder-id="pp"] .project-folder-card[data-folder-id="sa"]').count(), 1, 'Subfolder A sits inside Personal Projects');
      assert.equal(await sheet.locator('.project-folder-card[data-folder-id="sa"] .project-folder-card[data-folder-id="ar"]').count(), 1, 'Archive sits inside Subfolder A');
      assert.match(await sheet.locator('.project-folder-card[data-folder-id="pp"] > .project-folder-card-head .project-folder-card-title span').innerText(), /3 projects · 2 folders/);
      await page.screenshot({ path: path.join(outDir, `gallery-${tag}.png`), clip: { x: 0, y: 0, width: 380, height: 820 } });
      await sheet.locator('.project-folder-card[data-folder-id="sa"] > .project-folder-card-head button[aria-label^="Edit"]').click();
      const options = await sheet.locator('.project-folder-parent option').allTextContents();
      assert.ok(options.includes('Top level') && options.includes('Inside Homework'), `location options: ${options}`);
      assert.ok(!options.includes('Inside Personal Projects / Subfolder A') && !options.some(o => /Archive/.test(o)), 'never inside itself or its own subfolders');
      await sheet.locator('.project-folder-parent').selectOption({ label: 'Inside Homework' });
      await sheet.locator('.project-folder-save').click();
      assert.deepEqual((await sent('setProjectFolderParent')).at(-1), { type: 'setProjectFolderParent', id: 'sa', parentId: 'hw' });
    }

    assert.deepEqual(errors, [], `zero page errors (${tag})`);
    await page.close();
  }
  console.log('rail-nested-folders ok');
} finally {
  await browser.close();
}
