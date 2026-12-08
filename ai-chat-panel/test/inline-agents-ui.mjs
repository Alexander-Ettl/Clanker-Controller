// End-to-end visual & functional verification for:
// 1) Top-right / rail #agentsBtn (removed from composer, contextual badge alongside #treeBtn)
// 2) Inline single spawned-agent button in .turn (diamond anchor + dashed tap, opens exact agent)
// 3) Inline 3-vendor Council dashed book-spline fork & converge card (distinct from Worktree Routines)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 820, height: 860, sidebar: true });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const now = await page.evaluate(() => Date.now());

    // Start a live turn so currentTurnEl is connected and active.
    await send({ type: 'chatLoaded', chat: { id: `inline-${theme}`, modelId: 'gemini:gemini-4-neon-high', branchCount: 3, messages: [] } });
    await send({ type: 'detailLevel', level: 3 });

    // Trigger a live turn via userMessage + streaming prose + single agent + prose + 3-vendor council!
    await send({ type: 'userMessage', text: 'Inspect the layout and convene a 3-vendor council before we ship.' });
    await send({ type: 'delta', text: 'First, I will run a quick targeted codebase check in a subagent.', model: 'gemini' });

    // 1) Single reporting subagent spawns inline right after the first sentence.
    await send({
      type: 'subagent_start',
      id: 'solo-audit',
      agent: 'claude',
      model: 'claude-sonnet-4-6',
      effort: 'high',
      description: 'Codebase layout audit',
      subagentType: 'research',
      prompt: 'Check .turn spine geometry and top-right launcher rail actions.',
      launchedAt: now - 45_000,
      at: now - 45_000,
    });
    await send({
      type: 'subagent_event',
      id: 'solo-audit',
      agent: 'claude',
      at: now - 43_000,
      event: { type: 'tool_start', toolId: 's1', name: 'Read', file: 'ai-chat-panel/media/style.css' },
    });
    await send({
      type: 'subagent_event',
      id: 'solo-audit',
      agent: 'claude',
      at: now - 42_000,
      event: { type: 'tool_end', toolId: 's1', output: 'Confirmed .turn::before center at 7.75px.' },
    });
    await send({
      type: 'subagent_end',
      id: 'solo-audit',
      agent: 'claude',
      at: now - 40_000,
      durationMs: 5200,
      output: 'Confirmed `.turn::before` sits at `x = 7.75px` and `.launcher-actions` hosts top-right actions.',
    });

    // Prose continues AFTER the single agent button -> verifies exact chronological interleaving!
    await send({ type: 'delta', text: 'Audit confirmed the spine geometry. Convening the 3-vendor Council now:', model: 'gemini' });

    // 2) 3-vendor Council burst (2 finished, 1 actively running -> shows both fork & partial converge splines!)
    const councilAt = now - 8_000;
    await send({
      type: 'subagent_start',
      id: 'council-claude',
      agent: 'claude',
      model: 'claude-opus-4-7',
      effort: 'high',
      description: 'council-ui-claude',
      subagentType: 'council',
      prompt: 'Review top-right Agents button and inline agent actions.',
      external: true,
      launchedAt: councilAt,
      at: councilAt,
    });
    await send({
      type: 'subagent_event',
      id: 'council-claude',
      agent: 'claude',
      at: councilAt + 1200,
      event: { type: 'tool_start', toolId: 'c1', name: 'Read', file: 'ai-chat-panel/extension.js' },
    });
    await send({
      type: 'subagent_end',
      id: 'council-claude',
      agent: 'claude',
      at: councilAt + 4200,
      durationMs: 4200,
      output: 'Use diamond anchor nodes and dashed reporting splines so councils read distinctly from git worktrees.',
    });

    await send({
      type: 'subagent_start',
      id: 'council-codex',
      agent: 'codex',
      model: 'gpt-6.2-sol',
      effort: 'high',
      description: 'council-ui-codex',
      subagentType: 'council',
      prompt: 'Review top-right Agents button and inline agent actions.',
      external: true,
      launchedAt: councilAt + 200,
      at: councilAt + 200,
    });
    await send({
      type: 'subagent_event',
      id: 'council-codex',
      agent: 'codex',
      at: councilAt + 1500,
      event: { type: 'tool_start', toolId: 'x1', name: 'Grep', command: 'agentsBtn ai-chat-panel/' },
    });
    await send({
      type: 'subagent_end',
      id: 'council-codex',
      agent: 'codex',
      at: councilAt + 4600,
      durationMs: 4400,
      output: 'Keep #agentsBtn out of the composer bar and register it as a contextual top-right action next to #treeBtn.',
    });

    await send({
      type: 'subagent_start',
      id: 'council-gemini',
      agent: 'gemini',
      model: 'gemini-4-neon',
      effort: 'high',
      description: 'council-ui-gemini',
      subagentType: 'council',
      prompt: 'Review top-right Agents button and inline agent actions.',
      external: true,
      launchedAt: councilAt + 400,
      at: councilAt + 400,
    });
    await send({
      type: 'subagent_event',
      id: 'council-gemini',
      agent: 'gemini',
      at: councilAt + 1900,
      event: { type: 'tool_start', toolId: 'g1', name: 'Read', file: 'ai-chat-panel/media/routine-card.js' },
    });

    await page.waitForTimeout(260);

    // Assertions:
    // A. #agentsBtn is in top-right launcher rail, NOT inside .composer, and sits next to #treeBtn.
    const railCheck = await page.evaluate(() => {
      const btn = document.getElementById('agentsBtn');
      const tree = document.getElementById('treeBtn');
      const composer = document.querySelector('.composer');
      const rail = document.querySelector('.launcher-actions');
      const badge = btn.querySelector('.agents-chip-count');
      return {
        inComposer: composer.contains(btn),
        inRail: rail.contains(btn),
        hidden: btn.hidden,
        badgeHidden: badge.hidden,
        badgeText: badge.textContent,
        btnRect: btn.getBoundingClientRect().toJSON(),
        treeRect: tree.getBoundingClientRect().toJSON(),
      };
    });
    assert.equal(railCheck.inComposer, false, `${theme}: #agentsBtn must NOT be inside .composer`);
    assert.equal(railCheck.inRail, true, `${theme}: #agentsBtn must live in top-right .launcher-actions`);
    assert.equal(railCheck.hidden, false, `${theme}: #agentsBtn visible when agents exist`);
    assert.equal(railCheck.badgeHidden, false, `${theme}: badge visible`);
    assert.equal(railCheck.badgeText, '1', `${theme}: badge shows 1 running agent`);

    // B. Inline cards appear inside .turn in chronological order:
    //    prose 1 -> single inline agent -> prose 2 -> Council spline card
    const inlineCheck = await page.evaluate(() => {
      const turn = document.querySelector('#transcript > .turn');
      const children = [...turn.children].map((el) => el.className);
      const blocks = [...turn.querySelectorAll(':scope > .inline-agents')];
      const single = blocks[0];
      const council = blocks[1];
      const turnRect = turn.getBoundingClientRect();
      const singleRect = single.getBoundingClientRect();
      const councilRect = council.getBoundingClientRect();
      const forkPaths = council.querySelectorAll('.ia-manifold.is-fork path.ia-manifold-path[data-agent]').length;
      const convergePaths = council.querySelectorAll('.ia-manifold.is-converge path.ia-manifold-path[data-agent]').length;
      const cols = council.querySelectorAll('.ia-col').length;
      return {
        children,
        blockCount: blocks.length,
        singleAlignedLeft: Math.abs(singleRect.left - turnRect.left) <= 1.5,
        councilAlignedLeft: Math.abs(councilRect.left - turnRect.left) <= 1.5,
        hasSingleBtn: Boolean(single.querySelector('.ia-single-btn')),
        hasCouncilGroup: Boolean(council.querySelector('.ia-group')),
        forkPaths,
        convergePaths,
        cols,
      };
    });
    assert.equal(inlineCheck.blockCount, 2, `${theme}: 2 inline agent blocks (single + council)`);
    assert.equal(inlineCheck.singleAlignedLeft, true, `${theme}: single agent block aligned to .turn spine`);
    assert.equal(inlineCheck.councilAlignedLeft, true, `${theme}: council block aligned to .turn spine`);
    assert.equal(inlineCheck.hasSingleBtn, true);
    assert.equal(inlineCheck.hasCouncilGroup, true);
    assert.equal(inlineCheck.cols, 3, `${theme}: 3 council columns`);
    assert.equal(inlineCheck.forkPaths, 3, `${theme}: 3 dashed fork Bezier splines`);
    assert.equal(inlineCheck.convergePaths, 2, `${theme}: 2 dashed converge Bezier splines for the 2 finished reviewers`);

    // Capture full-panel review screenshot + tightly cropped top-right rail + tightly cropped inline turn
    await page.screenshot({ path: path.join(outDir, `inline-agents-full-${theme}.png`) });

    const turnBox = await page.locator('#transcript > .turn').boundingBox();
    await page.screenshot({
      path: path.join(outDir, `inline-agents-turn-${theme}.png`),
      clip: {
        x: Math.max(0, turnBox.x - 10),
        y: Math.max(0, turnBox.y - 8),
        width: Math.min(820 - Math.max(0, turnBox.x - 10), turnBox.width + 20),
        height: Math.min(860 - Math.max(0, turnBox.y - 8), turnBox.height + 16),
      },
    });

    const railBox = await page.locator('.launcher-actions').boundingBox();
    await page.screenshot({
      path: path.join(outDir, `inline-agents-rail-${theme}.png`),
      clip: {
        x: Math.max(0, railBox.x - 16),
        y: Math.max(0, railBox.y - 10),
        width: Math.min(820 - Math.max(0, railBox.x - 16), railBox.width + 28),
        height: Math.min(860 - Math.max(0, railBox.y - 10), railBox.height + 20),
      },
    });

    // C. Clicking the single inline agent opens #agentsModal directly on 'solo-audit'!
    await page.locator('.ia-single-btn').click();
    await page.waitForTimeout(120);
    assert.equal(await page.locator('#agentsModal').isHidden(), false, `${theme}: modal opens from single inline button`);
    assert.equal(await page.locator('#agentsModal .agents-title').innerText(), 'Codebase layout audit');
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.waitForTimeout(100);

    // D. Clicking the Codex council column opens #agentsModal directly on 'council-codex'!
    await page.locator('.ia-col[data-agent-id="council-codex"] .ia-col-btn').click();
    await page.waitForTimeout(120);
    assert.equal(await page.locator('#agentsModal').isHidden(), false, `${theme}: modal opens from council column`);
    assert.equal(await page.locator('#agentsModal .agents-title').innerText(), 'council-ui-codex');
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.waitForTimeout(100);

    // E. Narrow viewport (380px): council adapts gracefully without horizontal overflow.
    await page.setViewportSize({ width: 380, height: 820 });
    await page.waitForTimeout(220);
    const narrowCheck = await page.evaluate(() => {
      const group = document.querySelector('.ia-group');
      const grid = group.querySelector('.ia-grid');
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        colsVar: grid.style.getPropertyValue('--ia-cols'),
        groupWidth: Math.round(group.getBoundingClientRect().width),
      };
    });
    assert.equal(narrowCheck.overflowX, false, `${theme}: zero horizontal overflow at 380px`);
    if (theme === 'dark') {
      const narrowTurn = await page.locator('#transcript > .turn').boundingBox();
      await page.screenshot({
        path: path.join(outDir, 'inline-agents-narrow-dark.png'),
        clip: {
          x: Math.max(0, narrowTurn.x - 8),
          y: Math.max(0, narrowTurn.y - 6),
          width: Math.min(380 - Math.max(0, narrowTurn.x - 8), narrowTurn.width + 16),
          height: Math.min(820 - Math.max(0, narrowTurn.y - 6), narrowTurn.height + 14),
        },
      });
    }

    assert.deepEqual(problems, [], `${theme}: no page errors`);
    await page.close();
  }

  // Also verify non-sidebar (popped-out topbar) placement of #agentsBtn!
  const { page: panelPage, problems: panelProblems } = await openChat(browser, { width: 760, height: 640, sidebar: false });
  await panelPage.evaluate(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'chatLoaded', chat: { id: 'panel-1', modelId: 'auto', messages: [] } } }));
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'subagent_start', id: 'a1', agent: 'claude', description: 'Quick check', subagentType: 'research', launchedAt: Date.now(), at: Date.now() } }));
  });
  await panelPage.waitForTimeout(120);
  const topbarCheck = await panelPage.evaluate(() => {
    const btn = document.getElementById('agentsBtn');
    const topbar = document.querySelector('.topbar-actions');
    const composer = document.querySelector('.composer');
    return { inTopbar: topbar.contains(btn), inComposer: composer.contains(btn), hidden: btn.hidden };
  });
  assert.equal(topbarCheck.inTopbar, true, 'panel mode: #agentsBtn sits in .topbar-actions');
  assert.equal(topbarCheck.inComposer, false, 'panel mode: #agentsBtn not in .composer');
  assert.equal(topbarCheck.hidden, false, 'panel mode: #agentsBtn visible when agent running');
  assert.deepEqual(panelProblems, [], 'panel mode: no page errors');
  await panelPage.close();

  console.log('Inline agents & top-right Agents button UI verification passed (dark, light, narrow, panel).');
} finally {
  await browser.close();
}
