// Visual & functional verification for narrow Agents Panel vertical icon rail,
// per-agent state badges (spinner/done), parallel group indicators, hover tooltip,
// and unclipped focus/selection border at wide width.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve(fileURLToPath(new URL('../../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

async function seedAgents(page) {
  await page.evaluate(() => {
    const post = (data) => window.dispatchEvent(new MessageEvent('message', { data }));
    const now = Date.now();
    post({
      type: 'chatLoaded',
      chat: {
        id: 'agents-narrow-chat',
        modelId: 'auto',
        messages: [
          { role: 'user', text: 'Run council review and parallel worktree implementation.' },
          { role: 'assistant', text: 'Launched agents.' },
        ],
      },
    });
    // 1. Solo running agent (newest -> top of rail)
    post({
      type: 'subagent_start',
      id: 'ag-running',
      agent: 'claude',
      model: 'claude-opus-5-5-high',
      description: 'layout-audit-claude',
      subagentType: 'Explore',
      prompt: 'Audit narrow panel layout and check border clipping.',
      launchedAt: now - 45_000,
      at: now - 45_000,
    });
    post({
      type: 'subagent_event',
      id: 'ag-running',
      at: now - 3_000,
      event: { type: 'delta', text: 'Inspecting CSS container rules for Agents Panel.' },
    });

    // 2. Council group (2 agents launched together: both done)
    const councilAt = now - 12 * 60_000;
    post({
      type: 'subagent_start',
      id: 'ag-council-1',
      agent: 'claude',
      model: 'claude-opus-5-5-high',
      description: 'ui-council-claude',
      subagentType: 'Cross-vendor task',
      launchedAt: councilAt,
      at: councilAt,
    });
    post({
      type: 'subagent_end',
      id: 'ag-council-1',
      output: 'Council review from Claude: keep left icon rail vertical.',
      at: councilAt + 40_000,
    });
    post({
      type: 'subagent_start',
      id: 'ag-council-2',
      agent: 'codex',
      model: 'gpt-6.1-sol-high',
      description: 'ui-council-codex',
      subagentType: 'Cross-vendor task',
      launchedAt: councilAt + 1000,
      at: councilAt + 1000,
    });
    post({
      type: 'subagent_end',
      id: 'ag-council-2',
      output: 'Council review from Codex: inset focus ring prevents clipping.',
      at: councilAt + 55_000,
    });

    // 3. Worktree parallel routine (2 lanes: 1 running, 1 done)
    const wtAt = new Date(now - 5 * 60_000).toISOString();
    post({
      type: 'routineSnapshot',
      run: {
        runId: 'rtn-narrow',
        routineId: 'parallel-impl',
        title: 'Narrow Rail Refactor',
        parentChatId: 'agents-narrow-chat',
        status: 'running',
        createdAt: wtAt,
        updatedAt: new Date(now - 2_000).toISOString(),
        routine: {
          steps: [
            {
              kind: 'split',
              lanes: [
                { id: 'w1', title: 'CSS icon rail', model: 'gemini:gemini-4-neon-high', prompt: 'Build vertical narrow icon rail' },
                { id: 'w2', title: 'Tooltip & tests', model: 'gpt-6.1-sol-high', prompt: 'Wire floating tooltip and tests' },
              ],
            },
          ],
        },
        lanes: {
          w1: {
            title: 'CSS icon rail',
            model: 'gemini:gemini-4-neon-high',
            status: 'running',
            worktree: { branch: 'clanker/rtn-narrow-w1', path: '/tmp/wt-1' },
            changedFiles: ['ai-chat-panel/media/style.css'],
          },
          w2: {
            title: 'Tooltip & tests',
            model: 'gpt-6.1-sol-high',
            status: 'done',
            summary: 'Tooltip and Playwright tests complete.',
            worktree: { branch: 'clanker/rtn-narrow-w2', path: '/tmp/wt-2' },
            changedFiles: ['ai-chat-panel/media/main.js'],
          },
        },
      },
    });

    document.getElementById('agentsBtn').click();
  });
  await page.locator('#agentsModal').waitFor({ state: 'visible' });
  await page.waitForTimeout(220);
}

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    for (const width of [480, 380]) {
      const { page, problems } = await openChat(browser, { width, height: 760, sidebar: false });
      if (theme === 'light') {
        await page.evaluate(() => {
          document.body.classList.remove('vscode-dark');
          document.body.classList.add('vscode-light');
        });
      }
      await seedAgents(page);

      const layout = await page.evaluate(() => {
        const sheet = document.querySelector('#agentsModal .fs-modal-sheet');
        const nav = sheet.querySelector('.agents-tabs');
        const pane = sheet.querySelector('.agents-pane');
        const nr = nav.getBoundingClientRect();
        const pr = pane.getBoundingClientRect();
        const tabs = [...nav.querySelectorAll('.agents-tab')];
        const r0 = tabs[0].getBoundingClientRect();
        const r1 = tabs[1].getBoundingClientRect();
        const markRect = tabs[0].querySelector('.agents-mark').getBoundingClientRect();
        const nameDisplay = getComputedStyle(tabs[0].querySelector('.agents-tab-name')).display;
        const metaDisplay = getComputedStyle(tabs[0].querySelector('.agents-tab-meta')).display;
        const runState = nav.querySelector('.agents-tab[data-id="ag-running"] .agents-rail-state');
        const doneState = nav.querySelector('.agents-tab[data-id="ag-council-1"] .agents-rail-state');
        const runAfter = getComputedStyle(runState, '::after');
        const doneStyle = getComputedStyle(doneState);
        const councilLabel = nav.querySelector('.agents-launch-label.is-council');
        const wtLabel = nav.querySelector('.agents-launch-label.is-worktree');
        return {
          sideBySide: nr.right <= pr.left + 2,
          verticalTabs: r1.top > r0.top + 10 && Math.abs(r1.left - r0.left) <= 2,
          markVisible: markRect.width >= 14 && markRect.height >= 14,
          labelsHidden: nameDisplay === 'none' && metaDisplay === 'none',
          runHasSpinner: runState.classList.contains('is-running') && runAfter.animationName === 'agents-rail-spin' && runAfter.animationIterationCount === 'infinite',
          doneVisible: doneState.classList.contains('is-done') && doneStyle.display !== 'none' && doneState.getBoundingClientRect().width >= 7,
          councilGroupVisible: Boolean(councilLabel && councilLabel.getBoundingClientRect().height >= 14 && councilLabel.dataset.count === '2' && councilLabel.textContent === 'Council · 2'),
          wtGroupVisible: Boolean(wtLabel && wtLabel.getBoundingClientRect().height >= 14 && wtLabel.dataset.count === '2' && wtLabel.textContent === 'Worktrees · 2'),
          overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });

      assert.equal(layout.sideBySide, true, `${theme} ${width}px: agents rail sits on the left of pane`);
      assert.equal(layout.verticalTabs, true, `${theme} ${width}px: agent tabs stack vertically`);
      assert.equal(layout.markVisible, true, `${theme} ${width}px: agent provider icons remain visible`);
      assert.equal(layout.labelsHidden, true, `${theme} ${width}px: text labels hidden in narrow icon rail`);
      assert.equal(layout.runHasSpinner, true, `${theme} ${width}px: running agent shows thinking spinner`);
      assert.equal(layout.doneVisible, true, `${theme} ${width}px: done agent shows green dot`);
      assert.equal(layout.councilGroupVisible, true, `${theme} ${width}px: Council parallel group header preserved`);
      assert.equal(layout.wtGroupVisible, true, `${theme} ${width}px: Worktrees parallel group header preserved`);
      assert.equal(layout.overflowX, false, `${theme} ${width}px: zero horizontal overflow`);

      // Hovering a narrow icon tab reveals the floating tooltip cleanly to the right of the rail.
      const wtLane = page.locator('#agentsModal .agents-tab[data-id="routine:rtn-narrow:w1"]');
      await wtLane.hover();
      await page.waitForTimeout(160);
      const tip = await page.evaluate(() => {
        const el = document.querySelector('#agentsModal .agents-tab-tip');
        const tab = document.querySelector('#agentsModal .agents-tab[data-id="routine:rtn-narrow:w1"]');
        const tr = tab.getBoundingClientRect();
        const pr = el.getBoundingClientRect();
        return {
          hidden: el.hidden,
          name: el.querySelector('.agents-tab-tip-name')?.textContent?.trim(),
          meta: el.querySelector('.agents-tab-tip-meta')?.textContent?.trim(),
          rightOfTab: pr.left >= tr.right,
          verticallyAligned: Math.abs((pr.top + pr.height / 2) - (tr.top + tr.height / 2)) <= 3,
          inViewport: pr.right <= window.innerWidth && pr.top >= 0 && pr.bottom <= window.innerHeight,
          nativeTitleSuppressed: !tab.hasAttribute('title'),
        };
      });
      assert.equal(tip.hidden, false, `${theme} ${width}px: hover tooltip appears`);
      assert.equal(tip.name, 'CSS icon rail', `${theme} ${width}px: tooltip shows hovered agent title`);
      assert.match(tip.meta, /Running/, `${theme} ${width}px: tooltip shows state`);
      assert.equal(tip.rightOfTab, true, `${theme} ${width}px: tooltip sits to the right of rail`);
      assert.equal(tip.verticallyAligned, true, `${theme} ${width}px: tooltip vertically aligned`);
      assert.equal(tip.inViewport, true, `${theme} ${width}px: tooltip stays inside viewport`);
      assert.equal(tip.nativeTitleSuppressed, true, `${theme} ${width}px: suppresses duplicate native browser title`);

      if (width === 480) {
        const sheetBox = await page.locator('#agentsModal .fs-modal-sheet').boundingBox();
        await page.screenshot({
          path: path.join(outDir, `agents-narrow-rail-${theme}.png`),
          clip: {
            x: Math.max(0, Math.floor(sheetBox.x)),
            y: Math.max(0, Math.floor(sheetBox.y)),
            width: Math.min(width - Math.max(0, Math.floor(sheetBox.x)), Math.ceil(sheetBox.width)),
            height: Math.min(480, Math.ceil(sheetBox.height)),
          },
        });
      }

      // Clicking switches detail pane and dismisses tooltip.
      await wtLane.click();
      await page.waitForTimeout(140);
      assert.equal(await page.locator('#agentsModal .agents-title').innerText(), 'CSS icon rail');
      assert.equal(await page.locator('#agentsModal .agents-tab-tip').isHidden(), true);

      assert.deepEqual(problems.filter((p) => p.kind === 'page-error'), [], `${theme} ${width}px: zero page errors`);
      await page.close();
    }
  }

  // Wide width (780px, light): full labels shown, narrow state dots hidden, and focus/selection border unclipped on all 4 sides.
  const { page: widePage, problems: wideProblems } = await openChat(browser, { width: 780, height: 760, sidebar: false });
  await widePage.evaluate(() => {
    document.body.classList.remove('vscode-dark');
    document.body.classList.add('vscode-light');
  });
  await seedAgents(widePage);
  const firstTab = widePage.locator('#agentsModal .agents-tab').first();
  await firstTab.focus();
  await widePage.waitForTimeout(160);
  const wideCheck = await widePage.evaluate(() => {
    const nav = document.querySelector('#agentsModal .agents-tabs');
    const tab = nav.querySelector('.agents-tab');
    const nr = nav.getBoundingClientRect();
    const tr = tab.getBoundingClientRect();
    const cs = getComputedStyle(tab);
    return {
      nameVisible: getComputedStyle(tab.querySelector('.agents-tab-name')).display !== 'none',
      railDotHidden: getComputedStyle(tab.querySelector('.agents-rail-state')).display === 'none',
      tipHidden: document.querySelector('#agentsModal .agents-tab-tip').hidden,
      topInset: tr.top - nr.top,
      leftInset: tr.left - nr.left,
      outlineOffset: cs.outlineOffset,
    };
  });
  assert.equal(wideCheck.nameVisible, true, 'wide: full agent labels visible');
  assert.equal(wideCheck.railDotHidden, true, 'wide: narrow corner badge hidden');
  assert.equal(wideCheck.tipHidden, true, 'wide: floating narrow tooltip hidden');
  assert.ok(wideCheck.topInset >= 3, `wide: first tab has top breathing room (${wideCheck.topInset}px)`);
  assert.ok(wideCheck.leftInset >= 3, `wide: first tab has left breathing room (${wideCheck.leftInset}px)`);
  assert.equal(wideCheck.outlineOffset, '-2px', 'wide: focus outline is inset so it never clips');

  // Keyboard-trigger :focus-visible cleanly for the wide screenshot.
  await widePage.keyboard.press('ArrowDown');
  await widePage.keyboard.press('ArrowUp');
  await widePage.waitForTimeout(180);
  const navBox = await widePage.locator('#agentsModal .agents-tabs').boundingBox();
  await widePage.screenshot({
    path: path.join(outDir, 'agents-wide-focus-light.png'),
    clip: {
      x: Math.max(0, Math.floor(navBox.x - 10)),
      y: Math.max(0, Math.floor(navBox.y - 12)),
      width: Math.ceil(navBox.width + 20),
      height: Math.min(340, Math.ceil(navBox.height + 16)),
    },
  });
  assert.deepEqual(wideProblems.filter((p) => p.kind === 'page-error'), [], 'wide: zero page errors');
  await widePage.close();

  console.log('agents-narrow-rail ok');
} finally {
  await browser.close();
}
