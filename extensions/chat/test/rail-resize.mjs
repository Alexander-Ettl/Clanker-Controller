import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const svgUri = (fill, shape) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${shape.replace('FILL', fill)}</svg>`).toString('base64')}`;
const now = Date.now();
const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();

const projects = [
  { id: 'clanker', name: 'Clanker Controller', root: '/workspace/Clanker-Controller', iconUri: svgUri('#f97316', '<rect width="32" height="32" rx="8" fill="FILL"/><path d="M9 12h14v8H9z" fill="#fff"/>') },
  { id: 'visor', name: 'Visor', root: '/workspace/Visor', iconUri: svgUri('#38bdf8', '<rect width="32" height="32" rx="8" fill="FILL"/><circle cx="16" cy="16" r="6" fill="#0f172a"/>') },
  { id: 'portfolio', name: 'Portfolio 2026', root: '/workspace/Portfolio' },
];
const sessions = [
  { id: 'c1', projectId: 'clanker', touchedProjectIds: ['clanker'], projectName: 'Clanker Controller', projectNames: ['Clanker Controller'], title: 'Sidebar drag resize', lastMessage: { role: 'assistant', agent: 'claude', text: 'Resizable rail ready.' }, latestAgent: 'claude', models: ['claude'], updatedAt: iso(1), selected: true, state: null, pinned: true },
  { id: 'c2', projectId: 'clanker', touchedProjectIds: ['clanker'], projectName: 'Clanker Controller', projectNames: ['Clanker Controller'], title: 'Bridge quota sync', lastMessage: { role: 'assistant', agent: 'codex', text: 'Updated polling loop.' }, latestAgent: 'codex', models: ['codex'], updatedAt: iso(6), state: 'running' },
  { id: 'c3', projectId: 'clanker', touchedProjectIds: ['clanker'], projectName: 'Clanker Controller', projectNames: ['Clanker Controller'], title: 'Liquid glass polish', lastMessage: { role: 'assistant', agent: 'gemini', text: 'Matched surface depth.' }, latestAgent: 'gemini', models: ['gemini'], updatedAt: iso(18), state: null },
  { id: 'v1', projectId: 'visor', touchedProjectIds: ['visor'], projectName: 'Visor', projectNames: ['Visor'], title: 'Overlay focus ring', lastMessage: { role: 'assistant', agent: 'claude', text: 'Waiting on approval.' }, latestAgent: 'claude', models: ['claude'], updatedAt: iso(10), state: 'waiting' },
];
const quotaWindow = (remaining, seconds, windowMinutes = 300) => ({ remaining, used: 100 - remaining, resetsAt: Math.floor(now / 1000) + seconds, windowMinutes });
const quotas = {
  claude: { ...quotaWindow(78, 7200), secondary: quotaWindow(84, 250000, 10080) },
  codex: { ...quotaWindow(94, 10800), secondary: quotaWindow(90, 320000, 10080) },
  gemini: { ...quotaWindow(88, 5400), secondary: quotaWindow(92, 400000, 10080) },
  antigravityClaudeGpt: { ...quotaWindow(72, 9600), secondary: quotaWindow(86, 360000, 10080) },
};

const outDir = path.resolve('out/ui-review/rail-resize');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true });
try {
  const { page, problems } = await openChat(browser, { width: 760, height: 850, sidebar: true, realTime: true });
  const send = (data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent('message', { data: d })), data);
  await page.evaluate(() => {
    document.body.classList.remove('vscode-light');
    document.body.classList.add('vscode-dark');
    localStorage.removeItem('clanker.railSize.v1');
  });
  await send({ type: 'chatLoaded', chat: { id: 'c1', projectId: 'clanker', messages: [], turnQueue: { turns: [], paused: false } } });
  await send({ type: 'project', project: projects[0], projects, projectFolders: [], pinnedProjectIds: ['visor'], chatId: 'c1', required: false });
  await send({ type: 'history', sessions });
  await send({ type: 'quotas', quotas });
  await page.waitForTimeout(250);

  await page.locator('.project-item[data-id="visor"]').click();
  await page.waitForTimeout(200);
  await page.mouse.move(20, 20);
  await page.waitForTimeout(200);

  const rail = page.locator('.rail');
  const resizer = page.locator('.rail-resizer');
  const reopen = page.locator('.rail-reopen-btn');
  const railState = () => rail.evaluate(el => {
    const rect = selector => el.querySelector(selector).getBoundingClientRect();
    const [first, second] = el.querySelectorAll('.launcher-actions .round-btn:not([hidden])');
    const railBox = el.getBoundingClientRect();
    return {
      width: Math.round(el.getBoundingClientRect().width),
      label: rect('.project-wide-name').width && rect('.project-wide-info').width,
      iconRight: Math.round(rect('.project-tile').right),
      stacked: first.getBoundingClientRect().x === second.getBoundingClientRect().x,
      button: Math.round(first.getBoundingClientRect().width),
      ring: Math.round(rect('.ring').width),
      row: Math.round(rect('.project-tile').width),
      overflow: [...el.querySelectorAll('.project-tile, .history-row, .launcher-actions .round-btn:not([hidden]), .ring')].some(node => {
        const box = node.getBoundingClientRect();
        return box.width && (box.left < railBox.left - 1 || box.right > railBox.right + 1);
      }),
    };
  });
  const dragTo = async (target, grabOffset = 0) => {
    const width = (await railState()).width;
    const box = await resizer.boundingBox();
    const x = box.x + box.width / 2 + grabOffset;
    await page.mouse.move(x, 260);
    await page.mouse.down();
    await page.mouse.move(x - 5, 260); // clear the drag gesture's initial movement threshold
    await page.mouse.move(x + width - target, 260, { steps: 8 });
    await page.mouse.up();
    await page.mouse.move(100, 100);
  };
  const capture = async name => {
    const box = await rail.boundingBox();
    await page.screenshot({ path: path.join(outDir, name), clip: { x: box.x - 4, y: 0, width: box.width + 4, height: box.height } });
  };

  const slim = await railState();
  assert.deepEqual(slim, { width: 58, label: 0, iconRight: slim.iconRight, stacked: true, button: 30, ring: 34, row: 34, overflow: false });
  assert.equal(await page.locator('.rail-resizer-grip').count(), 0, 'resting drag handle pill is removed');
  await capture('slim-dark.png');

  await dragTo(103, 3);
  const mid = await railState();
  assert.equal(mid.width, 103, 'the edge follows the drag without jumping to the pointer');
  assert.ok(mid.label > 0);
  assert.equal(mid.stacked, true);
  assert.equal(mid.button, slim.button);
  assert.equal(mid.ring, slim.ring);
  assert.equal(mid.overflow, false);
  await dragTo(122);
  await capture('stretch-dark.png');

  for (const target of [147, 148, 183, 270, 403]) {
    await dragTo(target);
    const st = await railState();
    assert.equal(st.width, target, 'no snap when labels appear');
    assert.equal(st.iconRight, slim.iconRight);
    assert.equal(st.stacked, true);
    assert.ok(st.label >= mid.label);
    assert.equal(st.overflow, false, `no horizontal overflow at ${target}px`);
  }
  assert.equal((await railState()).row, slim.row);
  assert.equal((await railState()).ring, mid.ring);

  await dragTo(232);
  await page.waitForTimeout(300);
  assert.equal(await rail.locator('.project-wide-name').first().isVisible(), true);
  assert.equal(await rail.locator('.history-wide-title').first().isVisible(), true);
  assert.equal(await rail.locator('.project-branch[data-id="visor"].is-expanded').count(), 1, 'open branches survive resizing');
  const tree = await rail.locator('.project-pill').boundingBox();
  const labels = await rail.locator('.project-wide-info, .history-wide-title').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().left));
  const left = Math.min(tree.x, ...labels) - 5;
  await page.screenshot({ path: path.join(outDir, 'projects-and-chats.png'), clip: {
    x: left, y: tree.y - 5, width: tree.x + tree.width + 5 - left, height: tree.height + 10,
  } });
  await rail.locator('.model-card-gemini .ring').hover();
  await page.waitForTimeout(280);
  const usagePeek = await rail.locator('.model-card-gemini .ring-pill').boundingBox();
  assert.ok(usagePeek.x >= 0 && usagePeek.x + usagePeek.width <= 760, 'the usage peek stays in the webview');
  await page.mouse.move(100, 100);
  await page.waitForTimeout(260);
  await capture('expanded-dark.png');
  await page.evaluate(() => document.body.classList.replace('vscode-dark', 'vscode-light'));
  await capture('expanded-light.png');
  await page.evaluate(() => document.body.classList.replace('vscode-light', 'vscode-dark'));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.querySelector('.rail-resizer').getAttribute('aria-valuenow') === '130');
  await page.waitForTimeout(260);
  assert.equal((await railState()).width, 130, 'the rail leaves space for chat in a narrow host');
  const narrow = await rail.boundingBox();
  await page.screenshot({ path: path.join(outDir, 'narrow-host.png'), clip: { x: narrow.x, y: 0, width: narrow.width, height: 844 } });
  await page.setViewportSize({ width: 760, height: 850 });
  await page.waitForTimeout(280);
  assert.equal((await railState()).width, 232, 'widening the host restores the preferred width');

  await dragTo(12);
  await page.waitForTimeout(280);
  assert.equal((await railState()).width, 0);
  assert.equal(await reopen.isVisible(), true);
  assert.equal(await rail.evaluate(el => el.inert), true);
  await reopen.click();
  await page.waitForTimeout(280);
  assert.equal((await railState()).width, 232);

  await dragTo(44);
  assert.equal((await railState()).overflow, false, 'controls fit at the minimum width');
  await dragTo(12);
  await reopen.waitFor();
  const reopenBox = await reopen.boundingBox();
  await page.mouse.move(reopenBox.x + reopenBox.width / 2, reopenBox.y + reopenBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(568, 20, { steps: 12 });
  await page.mouse.up();
  assert.equal((await railState()).width, 192, 'dragging the reopen control grows the rail continuously');

  const handle = await resizer.boundingBox();
  await page.mouse.dblclick(handle.x + handle.width / 2, 260);
  await page.waitForTimeout(280);
  assert.equal((await railState()).width, 58, 'double-click restores the slim rail');
  // Sidebar hover flyouts must sit above .rail-resizer so sweeping left across the divider never steals hover.
  const chatTile = page.locator('.history-item').first();
  const chatBox = await chatTile.boundingBox();
  if (chatBox) {
    const slimHandle = await resizer.boundingBox();
    await page.mouse.move(chatBox.x + chatBox.width / 2, chatBox.y + chatBox.height / 2);
    await page.waitForTimeout(220);
    await page.mouse.move(slimHandle.x + slimHandle.width / 2, chatBox.y + chatBox.height / 2, { steps: 4 });
    await page.waitForTimeout(100);
    const hoverCheck = await page.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      const item = document.querySelector('.history-item');
      const res = document.querySelector('.rail-resizer');
      return { itemHovered: Boolean(item?.matches(':hover')), resizerHovered: Boolean(res?.matches(':hover')), hitItem: Boolean(item?.contains(el)) };
    }, { x: slimHandle.x + slimHandle.width / 2, y: chatBox.y + chatBox.height / 2 });
    assert.deepEqual(hoverCheck, { itemHovered: true, resizerHovered: false, hitItem: true }, 'hovered chat flyout must sit above the sidebar resize handle');
    await page.mouse.move(100, 100);
  }
  await resizer.focus();
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(280);
  assert.equal((await railState()).width, 70);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(280);
  assert.equal((await railState()).width, 70, 'keyboard hide and reopen restore the previous width');
  assert.equal(await resizer.evaluate(el => document.activeElement === el), true);

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('clanker.railSize.v1')));
  assert.deepEqual(saved, { width: 70, collapsed: false });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('.rail-resizer')?.getAttribute('aria-valuenow') === '70');
  assert.deepEqual(problems, []);
  console.log('rail-resize ok');
} finally {
  await browser.close();
}
