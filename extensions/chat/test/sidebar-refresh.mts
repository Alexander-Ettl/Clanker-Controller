// End-to-end verification: top-right sidebar Refresh button re-renders open chats, refreshes usage/history/queues/CLI state.
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
require('./model-fixture.ts').seedModels();
const uri = (file) => ({ fsPath: file, toString: () => `file://${file}` });
const configuration = new Map();
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) }, workspace: { getConfiguration: () => ({
    get: (key, fallback) => configuration.get(key) ?? fallback,
    update: async (key, value) => { await Promise.resolve(); configuration.set(key, value); },
  }) }, ConfigurationTarget: { Global: 1 }, window: { showErrorMessage() {} } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost, LauncherViewProvider } = require('../extension.ts');
Module._load = originalLoad;

const settings = Object.create(LauncherViewProvider.prototype);
const toggleSidebar = (id, enabled) => settings.handleMessage({ type: 'setSidebarControl', id, enabled });
await Promise.all([toggleSidebar('tree', true), toggleSidebar('popout', true), toggleSidebar('search', false), toggleSidebar('newChat', false)]);
assert.deepEqual(configuration.get('sidebarControls'), ['new', 'history', 'settings', 'detail', 'usage', 'tree', 'popout']);
await settings.handleMessage({ type: 'setSidebarControl', id: 'popout', enabled: true, before: 'history' });
assert.deepEqual(configuration.get('sidebarControls'), ['new', 'popout', 'history', 'settings', 'detail', 'usage', 'tree']);
configuration.clear();

// 1. Host check: ChatWindowHost.refreshSidebar() replays every open host, refreshes history, quotas, routing, scheduler, theme & CLI state.
{
  const calls = [];
  const posted = [];
  const makeHost = (label) => Object.assign(Object.create(ChatWindowHost.prototype), {
    panelDisposed: false,
    panel: { webview: { postMessage: (m) => posted.push([label, m.type, m]) } },
    replay: () => calls.push(`${label}:replay`),
    postHistory: () => calls.push(`${label}:history`),
    pushQuotas: async ({ force }) => { calls.push(`${label}:quotas:${force}`); },
    pushRoutingMode: async () => { calls.push(`${label}:routing`); },
    pushSchedulerQueue: async () => { calls.push(`${label}:scheduler`); },
  });
  const h1 = makeHost('sidebar');
  const h2 = makeHost('tab');
  h1.deps = {
    chatWindowManager: { hosts: new Set([h1, h2]) },
    getEditorTheme: () => ({ name: 'Paper' }),
    getCostMeter: () => ({ message: () => ({ type: 'apiValue', totalUsd: 1.23 }) }),
    cliAccounts: { check: () => calls.push('cliAccounts:check') },
    cliHub: { modelsBusy: false, refreshModels: () => calls.push('cliHub:refreshModels'), refreshInstalled: () => calls.push('cliHub:refreshInstalled') },
  };
  await h1.handleMessage({ type: 'refreshSidebar' });
  assert.ok(calls.includes('sidebar:replay') && calls.includes('tab:replay'), 'replays every open chat window');
  assert.ok(calls.includes('sidebar:history') && calls.includes('tab:history'), 'refreshes chat list');
  assert.ok(calls.includes('sidebar:quotas:true') && calls.includes('tab:quotas:true'), 'forces quota refresh');
  assert.ok(calls.includes('sidebar:routing') && calls.includes('sidebar:scheduler'), 'refreshes routing and scheduler');
  assert.ok(calls.includes('cliAccounts:check') && calls.includes('cliHub:refreshModels') && calls.includes('cliHub:refreshInstalled'), 'refreshes CLI accounts, models, and installed versions');
  assert.ok(posted.some(([who, type]) => who === 'sidebar' && type === 'sidebarRefreshed'), 'notifies sidebar when refresh completes');
  assert.ok(posted.some(([who, type]) => who === 'sidebar' && type === 'editorTheme'), 'refreshes editor theme');
  assert.ok(posted.some(([who, type]) => who === 'sidebar' && type === 'apiValue'), 'refreshes API cost meter');
}

// 2. Browser UI check in dark & light themes.
const outDir = path.resolve(fileURLToPath(new URL('../../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { sidebar: true, width: theme === 'dark' ? 460 : 300, height: 640, scale: 2, reducedEffects: theme === 'light', hasTouch: theme === 'light' });
    if (theme === 'light') await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    await page.clock.resume();
    const send = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
    const more = page.getByRole('button', { name: 'More sidebar actions' });
    const rail = page.locator('.launcher-actions');
    assert.deepEqual(await rail.locator('[data-rail-action]:visible').evaluateAll(nodes => nodes.map(node => node.dataset.railAction)), ['new', 'history', 'search', 'settings']);
    assert.deepEqual(await page.locator('#historyBtn').evaluate(el => {
      const style = getComputedStyle(el);
      return [style.backgroundImage, style.boxShadow, style.backdropFilter];
    }), ['none', 'none', 'none'], 'rail actions are flat even in the glass theme');
    await more.click();
    const flyout = page.locator('.rail-actions-menu:popover-open');
    const loops = flyout.getByRole('button', { name: 'Loops', exact: true });
    const source = await loops.boundingBox(), target = await page.locator('#historyBtn').boundingBox();
    await page.mouse.move(source.x + 14, source.y + 12);
    await page.mouse.down();
    await page.waitForTimeout(330);
    await page.mouse.move(target.x + 14, target.y + 12);
    await page.mouse.up();
    assert.equal(await rail.locator('[data-rail-action]:visible').nth(1).getAttribute('data-rail-action'), 'loops');
    const pin = await page.evaluate(() => window.sent.findLast(m => m.type === 'setSidebarControl'));
    assert.deepEqual(pin, { type: 'setSidebarControl', id: 'loops', enabled: true, before: 'history' });
    await flyout.getByRole('button', { name: 'Unpin Loops' }).click();
    const historyAction = flyout.getByRole('button', { name: 'Manage chats', exact: true });
    await historyAction.focus();
    await page.keyboard.press('Alt+ArrowUp');
    assert.equal(await rail.locator('[data-rail-action]:visible').first().getAttribute('data-rail-action'), 'history');
    await page.keyboard.press('Alt+ArrowDown');
    assert.equal(await rail.locator('[data-rail-action]:visible').first().getAttribute('data-rail-action'), 'new');
    if (theme === 'light') {
      const handle = flyout.getByRole('button', { name: 'Pin Pop out chat' });
      await handle.scrollIntoViewIfNeeded();
      const from = await handle.boundingBox(), to = await historyAction.boundingBox();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x + from.width / 2, y: from.y + from.height / 2 }] });
      await page.waitForTimeout(330);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: to.x + to.width / 2, y: to.y + 8 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      assert.equal(await rail.locator('[data-rail-action]:visible').nth(1).getAttribute('data-rail-action'), 'popout');
      await flyout.getByRole('button', { name: 'Unpin Pop out chat' }).click();
      await cdp.detach();
    }
    await page.keyboard.press('Escape');
    assert.equal(await flyout.count(), 0);
    await send({ type: 'openSettings', tab: 'sidebar' });
    const sidebarSettings = page.locator('[data-pane="sidebar"]');
    const scheduledSwitch = sidebarSettings.getByRole('switch', { name: 'Scheduled prompts' });
    await scheduledSwitch.click();
    assert.equal(await scheduledSwitch.getAttribute('aria-checked'), 'true');
    await page.locator('#queueBtn').waitFor({ state: 'visible' });
    await scheduledSwitch.click();
    await page.locator('#queueBtn').waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await send({ type: 'chatLoaded', chat: { id: 'rail-chat', branchCount: 2, messages: [] } });
    assert.equal(await page.locator('#treeBadge').textContent(), '2');
    await page.locator('#treeBtn').waitFor({ state: 'visible' });
    await send({ type: 'history', sessions: [{ id: 'rail-chat', branchCount: 3 }] });
    assert.equal(await page.locator('#treeBadge').textContent(), '3');
    await page.locator('#treeBtn').click();
    const requests = await page.evaluate(() => window.sent.filter(m => m.type === 'requestGitTree').length);
    await send({ type: 'history', sessions: [{ id: 'rail-chat', branchCount: 4 }] });
    assert.equal(await page.locator('#treeBadge').textContent(), '4');
    assert.equal(await page.evaluate(() => window.sent.filter(m => m.type === 'requestGitTree').length), requests + 1);
    await page.keyboard.press('Escape');
    await send({ type: 'cliStatus', notes: {}, updating: {}, fetched: [], modelErrors: {}, favorites: [], catalog: [], prompts: {}, updates: ['codex'], versions: { codex: { outdated: true, version: '1', latest: '2' } } });
    await page.locator('#updatesBtn').waitFor({ state: 'visible' });
    const report = { id: 'sample-reply', title: 'Preview placement', number: 12, state: 'open', lastReplyId: 25, seenReplyId: 0 };
    await send({ type: 'feedbackInbox', reports: [report] });
    await page.getByRole('button', { name: 'Feedback · 1 report has a new reply' }).waitFor();
    await page.locator('#feedbackBtn').click();
    await page.getByRole('tab', { name: /Your reports/, selected: true }).waitFor();
    await page.keyboard.press('Escape');
    await send({ type: 'feedbackInbox', reports: [{ ...report, seenReplyId: 25 }] });
    await page.locator('#feedbackBtn').waitFor({ state: 'hidden' });
    await page.evaluate(() => window.dispatchEvent(new ErrorEvent('error', { message: 'Simulated rendering error' })));
    await page.locator('#refreshBtn').waitFor({ state: 'visible' });
    await send({ type: 'sidebarRefreshed' });
    await page.locator('#refreshBtn').waitFor({ state: 'hidden' });
    await page.mouse.move(8, 8);
    await page.evaluate(() => document.activeElement.blur());
    await rail.screenshot({ path: path.join(outDir, `contextual-rail-icons-${theme}.png`) });
    await more.click();
    const a = await rail.boundingBox(), b = await flyout.boundingBox();
    await flyout.screenshot({ path: path.join(outDir, `contextual-rail-menu-${theme}.png`) });
    await page.screenshot({ path: path.join(outDir, `contextual-rail-${theme}.png`), clip: {
      x: b.x, y: a.y, width: a.x + a.width - b.x, height: b.y + b.height - a.y,
    } });
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      window.dispatchEvent(new MessageEvent('message', {
        data: {
          type: 'quotas',
          quotas: {
            claude: { remaining: 76, used: 24, resetsAt: Math.floor(Date.now() / 1000) + 7200 },
            codex: { remaining: 92, used: 8, resetsAt: Math.floor(Date.now() / 1000) + 10800 },
            gemini: { remaining: 84, used: 16, resetsAt: Math.floor(Date.now() / 1000) + 5400 },
          },
        },
      }));
    });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'sidebarControls', value: [...window.SIDEBAR_ENABLED, 'refresh'] } })));
    const refreshBtn = page.locator('#refreshBtn');
    await refreshBtn.waitFor({ state: 'visible' });
    // Tight crop of the bottom rail buttons (Settings + Refresh) at rest.
    const settingsBox = await page.locator('#settingsBtn').boundingBox();
    const refreshBox = await refreshBtn.boundingBox();
    await page.screenshot({
      path: path.join(outDir, `sidebar-refresh-icon-${theme}.png`),
      clip: {
        x: Math.max(0, Math.floor(refreshBox.x - 14)),
        y: Math.max(0, Math.floor(settingsBox.y - 10)),
        width: Math.ceil(refreshBox.width + 28),
        height: Math.ceil((refreshBox.y + refreshBox.height) - settingsBox.y + 20),
      },
    });
    await refreshBtn.hover();
    await page.waitForTimeout(180);

    // Capture a tightly cropped screenshot of the top-right sidebar action rail with Refresh button hovered!
    const actionsBox = await page.locator('.launcher-actions').boundingBox();
    const tipBox = await refreshBtn.locator('.round-btn-tip').boundingBox();
    const clipX = Math.max(0, Math.floor(Math.min(actionsBox.x, tipBox.x) - 18));
    const clipY = Math.max(0, Math.floor(actionsBox.y - 10));
    await page.screenshot({
      path: path.join(outDir, `sidebar-refresh-${theme}.png`),
      clip: {
        x: clipX,
        y: clipY,
        width: Math.ceil((actionsBox.x + actionsBox.width) - clipX + 14),
        height: Math.ceil(actionsBox.height + 24),
      },
    });

    // Click Refresh -> posts refreshSidebar, enters spinning state, and settles cleanly on sidebarRefreshed.
    await refreshBtn.click();
    assert.equal(await refreshBtn.evaluate((el) => el.classList.contains('is-refreshing')), true, 'button spins while refreshing');
    const sent = await page.evaluate(() => window.sent.filter((m) => m.type === 'refreshSidebar').length);
    assert.equal(sent, 1, 'clicking Refresh sends refreshSidebar message');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'sidebarRefreshed' } })));
    await page.waitForTimeout(560);
    assert.equal(await refreshBtn.evaluate((el) => el.classList.contains('is-refreshing')), false, 'button settles after sidebarRefreshed');
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('PASS: sidebar refresh button (host recovery + rail UI dark/light)');
} finally {
  await browser.close();
}
