// Real chat webview, fake host and synthetic agent/routine events. No worker or model is started.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 820, height: 900, sidebar: true });
  const send = (message) => page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), message);
  const now = await page.evaluate(() => Date.now());
  const chatId = 'book-spline-fixture';
  await send({ type: 'chatLoaded', chat: { id: chatId, modelId: 'auto', messages: [] } });
  await send({ type: 'detailLevel', level: 1 });
  await send({ type: 'userMessage', text: 'Review the layout and split the changes.' });
  await send({ type: 'delta', text: 'Checking the layout first.', model: 'gemini' });
  await send({ type: 'subagent_start', id: 'solo', agent: 'claude', description: 'Layout audit', at: now - 9000 });
  await send({ type: 'subagent_end', id: 'solo', agent: 'claude', output: 'Audit complete.', at: now - 8000 });
  await send({ type: 'delta', text: 'Council and worktree passes follow.', model: 'gemini' });
  for (const [i, agent] of ['claude', 'codex'].entries()) {
    await send({ type: 'subagent_start', id: 'review-' + agent, agent, description: 'Layout review', subagentType: 'council', at: now - 7000 + i * 100 });
  }
  await send({ type: 'subagent_end', id: 'review-claude', agent: 'claude', output: 'Reviewed.', at: now - 5000 });

  const defs = [
    { id: 'surface', title: 'Card layout', model: 'claude-opus-5-5-high' },
    { id: 'preview', title: 'Panel preview', model: 'gpt-6.1-sol-high' },
    { id: 'mobile', title: 'Narrow checks', model: 'gemini:gemini-4-neon-high' },
    { id: 'focus', title: 'Keyboard focus', model: 'gpt-6.1-sol-high' },
  ];
  await send({ type: 'routineSnapshot', chatId, run: {
    runId: 'mock-parallel', routineId: 'mock-layout', title: 'Layout implementation', parentChatId: chatId, status: 'running',
    createdAt: new Date(now - 3000).toISOString(),
    routine: { steps: [
      { id: 'split-design', kind: 'split', lanes: defs.slice(0, 2) },
      { id: 'split-verify', kind: 'split', lanes: defs.slice(2) },
    ] },
    lanes: Object.fromEntries(defs.map((lane, i) => [lane.id, { ...lane, status: i % 2 ? 'done' : 'running', worktree: { branch: 'clanker/fixture-' + lane.id } }])),
  } });
  const main = page.locator('#transcript');
  await main.locator('.ia-group').waitFor();
  await main.locator('.rtn-parallel-stage').nth(1).waitFor({ state: 'attached' });

  for (const [level, width] of [[1, 820], [2, 380], [1, 380], [2, 820]]) {
    await page.setViewportSize({ width, height: width < 400 ? 1100 : 900 });
    await send({ type: 'detailLevel', level });
    await page.waitForFunction((level) => document.body.dataset.detailLevel === String(level), level);
    const state = await main.evaluate((root) => {
      const turn = root.querySelector('.turn');
      const hidden = (el) => getComputedStyle(el).display === 'none';
      const text = (selector) => [...root.querySelectorAll(selector)].map((el) => el.innerText);
      const connectors = [...root.querySelectorAll('.ia-manifold, .ia-col-spine, .ia-node-diamond, .rtn-manifold, .rtn-lane-spine, .rtn-lane-node, .rtn-head-node')];
      const groups = [...root.querySelectorAll('.ia-group, .rtn-parallel-stage')];
      const levelName = () => '.ia-head-title';
      return {
        railHidden: ['::before', '::after'].every((pseudo) => getComputedStyle(turn, pseudo).display === 'none'),
        ringHidden: getComputedStyle(turn).backgroundImage === 'none',
        tapHidden: getComputedStyle(root.querySelector('.ia-single'), '::before').display === 'none',
        connectorCount: connectors.length,
        connectorsHidden: connectors.every(hidden),
        solo: text('.ia-single .ia-col-name'),
        council: text(levelName()),
        groupBodiesVisible: groups.slice(1).every((group) => group.getBoundingClientRect().height > 0) && root.querySelector('.ia-swarm-body').getBoundingClientRect().height > 0,
        reviewers: text('.ia-head-count'),
        reviewSeats: root.querySelectorAll('.ia-group .ia-col-btn').length,
        stageLabels: text('.rtn-stage-label'),
        laneNames: text('.rtn-lane-title'),
        laneGroups: groups.map((group) => group.querySelectorAll('.rtn-lane-trigger, .ia-col-btn').length),
        groupOverflow: groups.some((group) => group.scrollWidth > group.clientWidth + 1),
        headersSeparated: (() => {
          const label = root.querySelector('.rtn-head-main').getBoundingClientRect();
          const control = root.querySelector('.rtn-flow').getBoundingClientRect();
          return label.bottom <= control.top + 1 || label.right <= control.left + 1;
        })(),
        overflow: root.scrollWidth > root.clientWidth + 1,
      };
    });
    assert.ok(state.railHidden && state.ringHidden && state.tapHidden);
    assert.ok(state.connectorCount > 0 && state.connectorsHidden);
    assert.deepEqual(state.solo, ['Layout audit']);
    assert.deepEqual(state.council, ['Council · Layout review']);
    assert.equal(state.groupBodiesVisible, true, 'all levels retain lanes and reviewer content');
    assert.deepEqual(state.reviewers, ['2 reviewers']);
    assert.equal(state.reviewSeats, 2);
    assert.deepEqual(state.stageLabels, ['Parallel worktrees · 2', 'Parallel worktrees · 2']);
    assert.deepEqual(state.laneNames, defs.map((lane) => lane.title));
    assert.deepEqual(state.laneGroups, [2, 2, 2]);
    if (width === 380) assert.equal(state.headersSeparated, true);
    assert.ok(!state.overflow && !state.groupOverflow, `no horizontal overflow at detail ${level} / ${width}px`);
    if ((level === 1 && width === 820) || (level === 2 && width === 380)) {
      const dir = new URL('../../../out/ui-review/', import.meta.url);
      await fs.mkdir(dir, { recursive: true });
      const clip = await main.evaluate(async (root) => {
        root.scrollTop = root.scrollHeight;
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        root.scrollTop = root.scrollHeight;
        const viewport = root.getBoundingClientRect();
        const boxes = [...root.querySelectorAll('.ia-single, .ia-group, .routine-block')].map((el) => el.getBoundingClientRect());
        const x = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.left))) - 5);
        const y = Math.max(0, Math.ceil(viewport.top), Math.floor(Math.min(...boxes.map((b) => b.top))) - 5);
        return { x, y, width: Math.min(innerWidth, Math.ceil(Math.max(...boxes.map((b) => b.right))) + 5) - x, height: Math.min(innerHeight, Math.floor(viewport.bottom), Math.ceil(Math.max(...boxes.map((b) => b.bottom))) + 5) - y };
      });
      await page.screenshot({ path: fileURLToPath(new URL(`book-spline-detail-${level}.png`, dir)), clip, animations: 'disabled' });
    }
  }

  for (const level of [3, 4, 5]) {
    await send({ type: 'detailLevel', level });
    await page.waitForFunction(() => {
      const root = document.querySelector('#transcript');
      const visiblePath = (selector) => {
        const path = root.querySelector(selector);
        return path?.getBoundingClientRect().width > 0;
      };
      // The BookSpline itself (turn rail, routine spine nodes) is back from detail 3 up, not only the fork paths.
      const shown = (el, pseudo = null) => Boolean(el) && getComputedStyle(el, pseudo).display !== 'none';
      return shown(root.querySelector('.turn'), '::before')
        && shown(root.querySelector('.rtn-head-node'))
        && visiblePath('.ia-manifold.is-fork svg path')
        && visiblePath('.rtn-manifold.is-fork svg path');
    });
    assert.equal(await main.locator('.ia-head-count').isHidden(), true);
    assert.equal(await main.locator('.rtn-stage-label').first().isHidden(), true);
  }
  assert.deepEqual(problems.filter((p) => p.kind === 'page-error'), []);
  await page.close();
  console.log('BookSpline detail 1/2 single, council, worktree groups and resize; detail 3/4/5 restored.');
} finally {
  await browser.close();
}
