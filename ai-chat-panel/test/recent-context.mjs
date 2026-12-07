// Sidebar chat icon mode: choose between each chat's agent vendor logo or its Clef topic symbol (never both at once).
// Offline: no provider is called. Saves dark/light review crops under out/ui-review/chat-icon-mode/.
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
let categoryPick = 'camera';
let categoryOptions;
const windowApi = { showQuickPick: async choices => {
  categoryOptions = choices;
  return choices.find(({ id }) => id === categoryPick);
} };
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { window: windowApi, env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost, ChatWindowManager } = require('../extension');
Module._load = originalLoad;
// Restore before routing exists, then initialize it: the cached run must find the live service.
{
  const chats = Array.from({ length: 7 }, (_, i) => ({ id: `restore-${i}`, messages: [{ role: 'user', text: 'Improve the sidebar spacing and colours.' }] }));
  const calls = [];
  const manager = Object.assign(Object.create(ChatWindowManager.prototype), {
    runs: new Map(), idleChats: new Map(), deps: { workspaceDir: process.cwd(), getModels: () => ({}), chatStore: { load: id => chats.find(chat => chat.id === id), list: () => chats } },
  });
  const restored = manager.runFor(chats[0].id);
  assert.equal(restored.deps.routing, undefined);
  manager.deps.routing = { workContext: { enabled: () => true, consider: run => calls.push(run.chat.id) } };
  manager.refreshWorkContexts();
  assert.ok(calls.includes(restored.chat.id), 'pre-initialization run uses the manager routing service');
  assert.equal(new Set(calls).size, 5, 'startup seeds only five recent chats');
  calls.length = 0;
  manager.deps.routing.workContext.enabled = () => false;
  manager.refreshWorkContexts();
  assert.equal(calls.length, 0, 'disabled startup does not classify');
  manager.deps.routing.workContext.enabled = () => true;
  manager.runFor(chats[6].id);
  assert.deepEqual(calls, [chats[6].id], 'opening an older chat requests its first icon');
  // The category is predicted from the prompt the moment it is sent (before the answer exists), and a finished turn asks nothing.
  const events = [];
  manager.deps.routing.workContext.consider = run => events.push(`consider:${run.chat.id}:${run.chat.messages.at(-2)?.text}`);
  const finishing = manager.runFor(chats[1].id);
  Object.assign(finishing.deps, { notify: () => events.push('chime'), notifyHistory: () => {}, chatWindowManager: manager, getModels: () => [], routing: { ...manager.deps.routing, router: {} } });
  manager.release = () => {};
  Object.assign(finishing, { save() {}, post() {}, syncAwake() {}, drain() {} });
  finishing.streamEngine.start = () => events.push('stream');
  const send = (text, reply = {}) => finishing.begin({ agent: 'claude', user: { role: 'user', text, at: new Date().toISOString() }, reply: { role: 'assistant', agent: 'claude', text: '', ...reply }, routing: { agentId: 'claude' }, run: {} });
  events.length = 0;
  send('Make the sidebar spacing consistent');
  assert.deepEqual(events, ['consider:restore-1:Make the sidebar spacing consistent', 'stream'], 'a sent prompt asks at once, before the turn runs');
  events.length = 0;
  send('Summarise the thread so far', { compact: true });
  assert.ok(!events.some(event => event.startsWith('consider')), 'a compaction is not new work');
  events.length = 0;
  finishing.activeAssistantMessage = { role: 'assistant', agent: 'claude', text: 'All done.', inProgress: true };
  finishing.turn = { startedAt: 1 };
  finishing.handleStreamEvent({ type: 'turn_complete' });
  assert.ok(!events.some(event => event.startsWith('consider')), 'a finished turn does not ask');
  for (const run of manager.runs.values()) run.streamEngine.dispose();
}
const manualChat = { id: 'manual-chat' };
const manualHost = Object.assign(Object.create(ChatWindowHost.prototype), {
  deps: {
    chatWindowManager: { runs: new Map() },
    chatStore: { load: () => manualChat, save: chat => assert.equal(chat, manualChat) },
    notifyHistory() {},
  },
});
await manualHost.handleMessage({ type: 'setChatCategory', id: manualChat.id });
assert.equal(categoryOptions[0].label, 'Automatic');
assert.equal(categoryOptions.length, 97);
assert.equal(manualChat.workContext.categoryId, 'camera');
assert.equal(manualChat.workContext.manual, true);
const manualContext = manualChat.workContext;
categoryPick = null;
await manualHost.handleMessage({ type: 'setChatCategory', id: manualChat.id });
assert.equal(manualChat.workContext, undefined);

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = fileURLToPath(new URL('../../out/ui-review/chat-icon-mode/', import.meta.url));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: { sidebar: true }, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: value => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });
const ago = minutes => new Date(Date.now() - minutes * 60000).toISOString();
const context = categoryId => ({ version: 1, categoryId, sourceRevision: 3, updatedAt: ago(1) });
const svgUri = (fill, shape) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${shape.replace('FILL', fill)}</svg>`).toString('base64')}`;
const projects = [
  { id: 'cc', name: 'Clanker Controller', root: '/workspace/Clanker', iconUri: svgUri('#111827', '<rect width="32" height="32" rx="8" fill="FILL"/><path d="M8 12h16v8H8z" fill="#fff"/>') },
  { id: 'st', name: 'Studio', root: '/workspace/Studio' },
  { id: 'bi', name: 'Billing', root: '/workspace/Billing' },
];
const sessions = [
  { id: 'c1', projectId: 'cc', selected: true, title: 'Rail icons for recent chats', projectName: 'Clanker Controller', models: ['claude', 'codex'], latestAgent: 'claude', workContext: context('design'), updatedAt: ago(0), state: 'running', recentUntil: Date.now() + 60000, lastMessage: { role: 'assistant', agent: 'claude', text: 'Topic symbol sits cleanly in the tile.' } },
  { id: 'c2', projectId: 'cc', title: 'Context classifier against Cloudflare', projectName: 'Clanker Controller', models: ['codex'], latestAgent: 'codex', workContext: context('backend'), updatedAt: ago(4), state: null, lastMessage: { role: 'assistant', agent: 'codex', text: 'Updated the worker endpoint.' } },
  { id: 'c3', projectId: 'cc', title: 'Auth key rotation flow', projectName: 'Clanker Controller', models: ['claude'], latestAgent: 'claude', workContext: context('auth'), updatedAt: ago(35), state: null, lastMessage: { role: 'assistant', agent: 'claude', text: 'Rotated the signing secret.' } },
  { id: 'c4', projectId: 'cc', title: 'Fresh chat, nothing classified yet', projectName: 'Clanker Controller', models: ['gemini'], latestAgent: 'gemini', workContext: null, updatedAt: ago(90), state: null },
];
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width: 900, height: 860 }, deviceScaleFactor: 2 });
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
      window.acquireVsCodeApi = () => ({ postMessage(msg) { window.sent.push(msg); }, getState: () => ({}), setState() {} });
    });
    await page.goto(origin);
    await page.locator('#stopBtn').waitFor({ state: 'attached' });
    await page.evaluate((t) => {
      document.body.classList.toggle('vscode-light', t === 'light');
      document.body.classList.toggle('vscode-dark', t === 'dark');
    }, theme);
    const send = message => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message);
    assert.equal(await page.evaluate(() => window.CONTEXT_ASSETS.categories.length), 96, 'the page carries the full icon catalog');
    assert.equal(await page.evaluate(() => Object.keys(window.CONTEXT_ASSETS.icons).length), 96, 'and their icons');
    await send({ type: 'railLimits', value: { projects: 3, chats: 5, projectFolders: true, chatIcon: 'agent' } });
    await send({ type: 'project', project: projects[0], projects, pinnedProjectIds: ['cc'], chatId: 'c1' });
    await send({ type: 'history', sessions });
    await page.waitForTimeout(200);

    const tray = page.locator('.project-branch[data-id="cc"] .project-chats-tray');
    const items = tray.locator('.history-item');
    assert.equal(await items.count(), 4);

    // 1. Agent mode: every chat shows only its agent vendor logo, never a topic symbol or corner badge.
    assert.equal(await tray.locator('.history-lead .agent-mark').count(), 4, 'agent mode shows all 4 vendor logos');
    assert.equal(await tray.locator('.history-lead .context-mark').count(), 0, 'agent mode shows zero topic symbols');
    assert.equal(await page.locator('.history-context').count(), 0, 'corner mini-badge is removed');
    assert.equal(await items.nth(0).locator('.history-peek-context').isHidden(), true, 'agent mode hides context chip in peek');
    assert.equal(await items.nth(0).locator('.history-peek-mark .agent-mark').count(), 1);

    const pillBox = await page.locator('.project-pill').boundingBox();
    const pillClip = { x: Math.max(0, Math.floor(pillBox.x - 10)), y: Math.max(0, Math.floor(pillBox.y - 10)), width: Math.ceil(pillBox.width + 20), height: Math.ceil(pillBox.height + 20) };
    await page.screenshot({ path: path.join(outDir, `rail-agent-${theme}.png`), clip: pillClip });

    // 2. Switch via Settings > Sidebar > Chat icon picker to Topic symbol.
    await page.locator('#settingsBtn').click();
    await page.locator('#settingsModal .cs-tab[data-tab="sidebar"]').click();
    await send({ type: 'fleet', clis: [], accounts: {}, services: { workContextIcons: false, rail: { projects: 3, chats: 5, projectFolders: true, chatIcon: 'agent' } } });
    const picker = page.locator('#settingsModal [data-role="workContextIcons"]');
    const agentPill = picker.locator('[data-chat-icon="agent"]');
    const contextPill = picker.locator('[data-chat-icon="context"]');
    assert.equal(await agentPill.getAttribute('aria-checked'), 'true');
    assert.equal(await contextPill.getAttribute('aria-checked'), 'false');
    await contextPill.click();
    assert.equal(await contextPill.getAttribute('aria-checked'), 'true');
    assert.equal(await agentPill.getAttribute('aria-checked'), 'false');
    assert.deepEqual(await page.evaluate(() => window.sent.findLast(m => m.type === 'setWorkContextIcons')), { type: 'setWorkContextIcons', enabled: true });

    // Capture Settings > Sidebar row crop (dark desktop + light narrow).
    const card = page.locator('#settingsModal [data-pane="sidebar"] .cs-card:has([data-role="workContextIcons"])');
    await card.scrollIntoViewIfNeeded();
    if (theme === 'dark') {
      await card.screenshot({ path: path.join(outDir, 'settings-sidebar-dark.png') });
    } else {
      await page.setViewportSize({ width: 420, height: 860 });
      await card.scrollIntoViewIfNeeded();
      await card.screenshot({ path: path.join(outDir, 'settings-sidebar-light-narrow.png') });
      await page.setViewportSize({ width: 900, height: 860 });
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);

    // 3. Topic symbol mode: classified chats replace the agent logo with a full-size topic symbol; unclassified falls back to agent logo.
    assert.equal(await tray.locator('.history-lead .context-mark svg').count(), 3, 'classified chats show topic symbols');
    assert.equal(await tray.locator('.history-lead .agent-mark').count(), 1, 'unclassified chat falls back to agent logo');
    assert.equal(await page.locator('.history-context').count(), 0, 'never both at once: no corner badge');
    assert.equal(await items.nth(0).locator('.history-lead .context-mark').getAttribute('data-context'), 'design');
    assert.equal(await items.nth(1).locator('.history-lead .context-mark').getAttribute('data-context'), 'backend');
    assert.equal(await items.nth(2).locator('.history-lead .context-mark').getAttribute('data-context'), 'auth');
    assert.equal(await items.nth(3).locator('.history-lead .agent-mark').count(), 1, 'unclassified fallback');
    assert.match(await items.nth(0).locator('.history-row').getAttribute('aria-label'), /Claude Code · Visual design/, 'accessible label keeps both provider and category');
    assert.equal(await items.nth(0).locator('.history-peek-context').innerText(), 'Visual design');
    assert.equal(await items.nth(0).locator('.history-peek-mark .context-mark svg').count(), 1);
    assert.equal(await items.nth(3).locator('.history-peek-context').isHidden(), true);

    const iconBox = await items.nth(1).locator('.history-lead .context-mark svg').boundingBox();
    assert.ok(iconBox.width >= 15 && iconBox.height >= 15, `topic symbol is full tile size, got ${iconBox.width}x${iconBox.height}`);

    const pillBox2 = await page.locator('.project-pill').boundingBox();
    const pillClip2 = { x: Math.max(0, Math.floor(pillBox2.x - 10)), y: Math.max(0, Math.floor(pillBox2.y - 10)), width: Math.ceil(pillBox2.width + 20), height: Math.ceil(pillBox2.height + 20) };
    await page.screenshot({ path: path.join(outDir, `rail-context-${theme}.png`), clip: pillClip2 });

    // Hover peek in dark theme: shows full-size symbol on the right and category label in header.
    if (theme === 'dark') {
      await items.nth(1).hover();
      await page.waitForTimeout(450);
      assert.equal(await items.nth(1).locator('.history-peek-context').innerText(), 'Backend');
      assert.equal(await items.nth(1).locator('.history-peek-mark .context-mark svg').isVisible(), true);
      const peekBox = await items.nth(1).locator('.history-peek').boundingBox();
      await page.screenshot({
        path: path.join(outDir, 'rail-context-hover-dark.png'),
        clip: { x: Math.max(0, Math.floor(peekBox.x - 12)), y: Math.max(0, Math.floor(peekBox.y - 16)), width: Math.ceil(pillBox2.x + pillBox2.width - peekBox.x + 24), height: Math.ceil(peekBox.height + 32) },
      });
      await page.mouse.move(5, 5);
    }

    const newIcons = [
      ['print3d', 'Print the mount'],
      ['slides', 'Review the pitch deck'],
      ['robot', 'Tune the robot arm'],
      ['camera', 'Pick a camera lens'],
    ];
    await page.setViewportSize({ width: 360, height: 860 });
    await send({ type: 'history', sessions: sessions.map((session, index) => {
      const [id, title] = newIcons[index];
      return { ...session, title, workContext: id === 'camera' ? manualContext : context(id) };
    }) });
    for (const [id] of newIcons) {
      assert.equal(await tray.locator(`.history-lead [data-context="${id}"] svg`).isVisible(), true);
    }
    await tray.screenshot({ path: path.join(outDir, `expanded-icons-${theme}.png`) });
    await page.setViewportSize({ width: 900, height: 860 });

    // 4. Unknown category ID degrades cleanly to the agent logo (allowlist enforced).
    await send({ type: 'history', sessions: [{ ...sessions[0], workContext: { version: 1, categoryId: '../../evil' } }] });
    assert.equal(await tray.locator('.history-lead .context-mark').count(), 0, 'only allowlisted ids render');
    assert.equal(await tray.locator('.history-lead .agent-mark').count(), 1, 'unknown id falls back to agent logo');

    // 5. Switching back to Agent via Settings immediately restores agent logos.
    await send({ type: 'history', sessions });
    await page.locator('#settingsBtn').click();
    await page.locator('#settingsModal .cs-tab[data-tab="sidebar"]').click();
    await agentPill.click();
    assert.deepEqual(await page.evaluate(() => window.sent.findLast(m => m.type === 'setWorkContextIcons')), { type: 'setWorkContextIcons', enabled: false });
    await page.keyboard.press('Escape');
    assert.equal(await tray.locator('.history-lead .agent-mark').count(), 4);
    assert.equal(await tray.locator('.history-lead .context-mark').count(), 0);

    await page.locator('body').evaluate(body => body.style.setProperty('--vscode-sideBar-border', '#333'));
    assert.equal(await page.evaluate(() => getComputedStyle(document.body, '::after').content), 'none');
    if (theme === 'light') {
      await page.setViewportSize({ width: 360, height: 500 });
      await send({ type: 'chatLoaded', chat: { id: 'c1', messages: [
        { role: 'user', text: 'Can you review the layout?' },
        { role: 'assistant', agent: 'claude', text: 'The chat edge now follows the editor theme.' },
      ] } });
      await page.getByText('The chat edge now follows the editor theme.').waitFor();
      await page.screenshot({ path: path.join(outDir, 'chat-edge-light.png'), clip: { x: 0, y: 0, width: 210, height: 58 } });
    }

    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('recent context ok');
} finally { await browser.close(); }
