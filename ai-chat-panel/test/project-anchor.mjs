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
const outDir = fileURLToPath(new URL('../../out/ui-review/project-anchor/', import.meta.url));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: { sidebar: true }, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: value => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const clankerSvg = fs.readFileSync(path.resolve(fileURLToPath(new URL('../../site/public/favicon.svg', import.meta.url))), 'utf8');
const svgUri = svg => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
const now = Date.now();
const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();

const projects = [
  { id: 'clanker', name: 'Clanker Controller', root: '/workspace/Clanker-Controller', iconUri: svgUri(clankerSvg) },
  { id: 'visor', name: 'Visor', root: '/workspace/Visor', iconUri: svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#1e293b"/><circle cx="16" cy="16" r="6" fill="#38bdf8"/></svg>') },
  { id: 'rpls', name: 'RPLS', root: '' },
  { id: 'linux', name: 'Linux Switch', root: '/workspace/Linux-Switch' },
  { id: 'portfolio', name: 'Portfolio 2026', root: '/workspace/Portfolio' },
];
const sessions = [
  { id: 'c1', projectId: 'clanker', title: 'Top-left project switcher', latestAgent: 'gemini', models: ['gemini'], updatedAt: iso(1), selected: true, state: 'running' },
  { id: 'v1', projectId: 'visor', title: 'Overlay focus ring', latestAgent: 'claude', models: ['claude'], updatedAt: iso(6), state: 'waiting' },
  { id: 'l1', projectId: 'linux', title: 'Display scaling', latestAgent: 'codex', models: ['codex'], updatedAt: iso(20), state: null },
  { id: 'l2', projectId: 'linux', title: 'Audio device profiles', latestAgent: 'claude', models: ['claude'], updatedAt: iso(45), state: null },
];

const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 520, height: 680 }, deviceScaleFactor: 2 });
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
    await page.evaluate((t) => {
      document.body.classList.toggle('vscode-light', t === 'light');
      document.body.classList.toggle('vscode-dark', t === 'dark');
    }, theme);
    const send = message => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message);
    await send({ type: 'chatLoaded', chat: { id: 'c1', projectId: 'clanker', messages: [], turnQueue: { turns: [], paused: false } } });
    const { iconUri, ...activeProject } = projects[0];
    await send({ type: 'project', project: activeProject, projects, projectFolders: [], pinnedProjectIds: ['visor'], chatId: 'c1', required: false });
    await send({ type: 'history', sessions });
    await page.waitForTimeout(220);

    // 1. Pill is visible top-left with project name, and composer placeholder names the active project.
    const pill = page.locator('#projectAnchorBtn');
    assert.equal(await pill.isVisible(), true);
    assert.equal(await pill.locator('.project-anchor-name').textContent(), 'Clanker Controller');
    assert.equal(await pill.locator('.project-icon').getAttribute('src'), iconUri);
    await pill.screenshot({ path: path.join(outDir, `favicon-pill-${theme}.png`) });
    assert.equal(await page.locator('#promptInput').getAttribute('placeholder'), 'Ask anything in Clanker Controller, @ to mention, / for actions');

    // Capture full chat panel showing top-left pill + dynamic composer placeholder (light only for overview)
    if (theme === 'light') {
      await page.screenshot({ path: path.join(outDir, 'panel-closed-light.png') });
    }

    // 2. Click pill -> opens searchable Liquid Glass popover cleanly underneath.
    await pill.click();
    await page.waitForTimeout(220);
    const menu = page.locator('#projectAnchorMenu');
    assert.equal(await menu.isVisible(), true);
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('project-anchor-input')), true, 'search input is focused on open');
    assert.equal(await menu.locator('.project-anchor-option').count(), 5);
    assert.equal(await menu.locator('.project-anchor-option').first().dataset?.id ?? await menu.locator('.project-anchor-option').first().getAttribute('data-id'), 'clanker', 'current project sorts first');

    // Hover second option (Visor) so the subtle + button is visible in the preview shot.
    await menu.locator('.project-anchor-option[data-id="visor"]').hover();
    await page.waitForTimeout(140);
    const pillBox = await pill.boundingBox();
    const menuBox = await menu.boundingBox();
    await page.screenshot({
      path: path.join(outDir, `anchor-open-${theme}.png`),
      clip: {
        x: Math.max(0, Math.floor(pillBox.x - 12)),
        y: Math.max(0, Math.floor(pillBox.y - 10)),
        width: Math.ceil(menuBox.width + 26),
        height: Math.ceil((menuBox.y + menuBox.height) - pillBox.y + 24),
      },
    });

    // 3. Search & select Visor via Enter -> sends openProject and closes menu.
    await page.locator('.project-anchor-input').fill('vis');
    await page.waitForTimeout(60);
    assert.equal(await menu.locator('.project-anchor-option').count(), 1);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(80);
    assert.equal(await menu.isVisible(), false);
    assert.deepEqual(await page.evaluate(() => window.sent.filter(m => m.type === 'openProject').at(-1)), { type: 'openProject', projectId: 'visor' });

    // Host confirms project switch -> pill and placeholder update together.
    await send({ type: 'project', project: projects[1], projects, projectFolders: [], pinnedProjectIds: ['visor'], chatId: 'v1', required: false });
    await page.waitForTimeout(120);
    assert.equal(await pill.locator('.project-anchor-name').textContent(), 'Visor');
    assert.equal(await page.locator('#promptInput').getAttribute('placeholder'), 'Ask anything in Visor, @ to mention, / for actions');

    // 4. Redundant per-project + buttons are removed from the project selector (top-right New Chat is the single entry).
    await pill.click();
    await page.waitForTimeout(120);
    assert.equal(await menu.locator('.project-anchor-opt-new').count(), 0, 'no redundant per-project + buttons inside switcher');
    await page.keyboard.press('Escape');
    assert.equal(await menu.isVisible(), false);

    // 5. Worktree chip fuses cleanly next to pill when active.
    await send({ type: 'worktree', chatId: 'v1', worktree: { branch: 'clanker/fix-rail', path: '/tmp/wt', dirty: 2, ahead: 1, missing: false } });
    await page.waitForTimeout(80);
    assert.equal(await page.locator('#projectAnchorWt').isVisible(), true);
    assert.equal(await page.locator('#projectAnchorWt .project-anchor-wt-label').textContent(), 'fix-rail · 2');
    await page.locator('#projectAnchorWt').click();
    assert.deepEqual(await page.evaluate(() => window.sent.filter(m => m.type === 'worktreeMenu').at(-1)), { type: 'worktreeMenu' });

    assert.deepEqual(errors, [], `zero page errors in ${theme}`);
    await page.close();
  }
  console.log('project-anchor ok (light & dark verified)');
} finally {
  await browser.close();
}
