// End-to-end visual & functional verification for:
// 1) Top-right / rail #agentsBtn (removed from composer, contextual badge alongside #treeBtn)
// 2) Inline single spawned-agent button in .turn (diamond anchor + dashed tap, opens exact agent)
// 3) Inline 3-vendor Council dashed book-spline fork & converge card (distinct from Worktree Routines)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve(fileURLToPath(new URL('../../../out/ui-review', import.meta.url)));
const universalOutDir = path.join(outDir, 'inline-agents-universal');
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(universalOutDir, { recursive: true });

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
      const forkBus = council.querySelector('.ia-manifold.is-fork path.ia-manifold-bus');
      const convergeBus = council.querySelector('.ia-manifold.is-converge path.ia-manifold-bus');
      const forkBusDash = forkBus ? getComputedStyle(forkBus).strokeDasharray : 'none';
      const convergeBusDash = convergeBus ? getComputedStyle(convergeBus).strokeDasharray : 'none';
      const forkGradStops = council.querySelectorAll('.ia-manifold.is-fork linearGradient stop').length;
      const convergePaths = council.querySelectorAll('.ia-manifold.is-converge path.ia-manifold-path[data-agent]').length;
      const cols = council.querySelectorAll('.ia-col').length;
      const excerptCount = council.querySelectorAll('.ia-col-excerpt').length;
      const diamondRect = council.querySelector('.ia-head .ia-node-diamond').getBoundingClientRect();
      const headIconRect = council.querySelector('.ia-head-icon').getBoundingClientRect();
      const diamondCenterY = diamondRect.top + diamondRect.height / 2;
      const headIconCenterY = headIconRect.top + headIconRect.height / 2;
      const headTitle = council.querySelector('.ia-head-title').textContent;
      const colNames = [...council.querySelectorAll('.ia-col-name')].map((el) => el.textContent);
      const colTopsHidden = [...council.querySelectorAll('.ia-col-top')].every((el) => el.hidden);
      const modelRowsInline = [...council.querySelectorAll('.ia-col-model')].every((row) => {
        const icon = row.querySelector('.ia-mark svg');
        const label = row.querySelector('.ia-col-model-text');
        if (!icon || !label) return false;
        const ir = icon.getBoundingClientRect();
        const lr = label.getBoundingClientRect();
        return lr.left >= ir.right - 1 && Math.abs((ir.top + ir.height / 2) - (lr.top + lr.height / 2)) <= 3;
      });
      const runningCol = council.querySelector('.ia-col[data-agent-id="council-gemini"]');
      const doneCol = council.querySelector('.ia-col[data-agent-id="council-claude"]');
      const runningSpinnerVisible = !runningCol.querySelector('.ia-spinner').hidden;
      const runningDotHidden = runningCol.querySelector('.ia-dot').hidden;
      const runningStatusLabel = runningCol.querySelector('.ia-col-status-label').textContent;
      const runningStats = runningCol.querySelector('.ia-col-stats').textContent;
      const runningTime = runningCol.querySelector('.ia-col-time').textContent;
      const doneSpinnerHidden = doneCol.querySelector('.ia-spinner').hidden;
      const doneDotVisible = !doneCol.querySelector('.ia-dot').hidden;
      const doneStats = doneCol.querySelector('.ia-col-stats').textContent;
      const doneTime = doneCol.querySelector('.ia-col-time').textContent;
      const spineDotReady = [...council.querySelectorAll('.ia-col')].every((col) => {
        const after = getComputedStyle(col.querySelector('.ia-col-spine'), '::after');
        if (col.classList.contains('is-connected')) return after.display === 'none';
        return after.content !== 'none' && after.display !== 'none' && parseFloat(after.width) >= 5 && parseFloat(after.height) >= 5;
      });
      const connectedDotHidden = doneCol.classList.contains('is-connected') && getComputedStyle(doneCol.querySelector('.ia-col-spine'), '::after').display === 'none';
      const endpointDotShown = !runningCol.classList.contains('is-connected') && getComputedStyle(runningCol.querySelector('.ia-col-spine'), '::after').display !== 'none';
      return {
        children,
        blockCount: blocks.length,
        singleAlignedLeft: Math.abs(singleRect.left - turnRect.left) <= 1.5,
        councilAlignedLeft: Math.abs(councilRect.left - turnRect.left) <= 1.5,
        diamondIconDeltaY: Math.abs(diamondCenterY - headIconCenterY),
        headTitle,
        colNames,
        colTopsHidden,
        modelRowsInline,
        runningSpinnerVisible,
        runningDotHidden,
        runningStatusLabel,
        runningStats,
        runningTime,
        doneSpinnerHidden,
        doneDotVisible,
        doneStats,
        doneTime,
        spineDotReady,
        connectedDotHidden,
        endpointDotShown,
        excerptCount,
        forkBusGradient: Boolean(forkBus && /^url\(#ia-bus-/.test(forkBus.getAttribute('stroke') || '') && forkGradStops >= 3),
        forkBusDashed: Boolean(forkBusDash && forkBusDash !== 'none'),
        convergeBusDashed: Boolean(convergeBusDash && convergeBusDash !== 'none'),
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
    assert.ok(inlineCheck.diamondIconDeltaY <= 1.25, `${theme}: split diamond aligned vertically with Council icon (delta=${inlineCheck.diamondIconDeltaY.toFixed(2)}px)`);
    assert.match(inlineCheck.headTitle, /Council · Review top-right Agents button/i, `${theme}: council header shows shared human-readable prompt title`);
    assert.equal(inlineCheck.colTopsHidden, true, `${theme}: shared-topic council cards avoid repeating the identical heading 3x`);
    assert.ok(inlineCheck.colNames.every((n) => !/council-ui/i.test(n)), `${theme}: raw AI slugs replaced with human-readable titles (${JSON.stringify(inlineCheck.colNames)})`);
    assert.equal(inlineCheck.modelRowsInline, true, `${theme}: provider icon and model name sit side-by-side`);
    assert.equal(inlineCheck.runningSpinnerVisible, true, `${theme}: running card uses standard .pending-orb spinner`);
    assert.equal(inlineCheck.runningDotHidden, true, `${theme}: running card hides static running dot`);
    assert.equal(inlineCheck.runningStatusLabel, 'Reading files', `${theme}: running card shows clean activity label`);
    assert.match(inlineCheck.runningStats, /1 step · \d+s/, `${theme}: running card shows steps and elapsed time (${inlineCheck.runningStats})`);
    assert.match(inlineCheck.runningTime, /\d{1,2}:\d{2}/, `${theme}: running card shows timestamp (${inlineCheck.runningTime})`);
    assert.match(inlineCheck.doneStats, /1 step · \d+s/, `${theme}: finished card shows steps and duration (${inlineCheck.doneStats})`);
    assert.match(inlineCheck.doneTime, /\d{1,2}:\d{2}/, `${theme}: finished card shows timestamp (${inlineCheck.doneTime})`);
    assert.equal(inlineCheck.excerptCount, 0, `${theme}: noisy command/comment preview removed from parallel agent cards`);
    assert.equal(inlineCheck.spineDotReady, true, `${theme}: terminal dots appear only on unconnected branch endpoints`);
    assert.equal(inlineCheck.connectedDotHidden, true, `${theme}: connected finished columns hide intermediate spine dot`);
    assert.equal(inlineCheck.endpointDotShown, true, `${theme}: unconnected running column keeps endpoint spine dot`);
    assert.equal(inlineCheck.forkBusGradient, true, `${theme}: top handle uses multi-color provider gradient`);
    assert.equal(inlineCheck.forkBusDashed, true, `${theme}: top handle bus is dashed/dotted when agents do not use a worktree`);
    assert.equal(inlineCheck.convergeBusDashed, true, `${theme}: bottom converge bus is dashed/dotted when agents do not use a worktree`);
    assert.equal(inlineCheck.doneSpinnerHidden, true, `${theme}: finished card hides spinner`);
    assert.equal(inlineCheck.doneDotVisible, true, `${theme}: finished card shows settled dot`);
    assert.equal(inlineCheck.hasSingleBtn, true);
    assert.equal(inlineCheck.hasCouncilGroup, true);
    assert.equal(inlineCheck.cols, 3, `${theme}: 3 council columns`);
    assert.equal(inlineCheck.forkPaths, 3, `${theme}: 3 dashed fork Bezier splines`);
    assert.equal(inlineCheck.convergePaths, 2, `${theme}: 2 dashed converge Bezier splines for the 2 finished reviewers`);

    // Capture full-panel review screenshot + tightly cropped top-right rail + tightly cropped inline turn + tight council crop
    await page.screenshot({ path: path.join(outDir, `inline-agents-full-${theme}.png`) });

    const councilBox = await page.locator('.ia-group').first().boundingBox();
    await page.screenshot({
      path: path.join(outDir, `inline-agents-council-${theme}.png`),
      clip: {
        x: Math.max(0, councilBox.x - 10),
        y: Math.max(0, councilBox.y - 8),
        width: Math.min(820 - Math.max(0, councilBox.x - 10), councilBox.width + 20),
        height: Math.min(860 - Math.max(0, councilBox.y - 8), councilBox.height + 16),
      },
    });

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
      const iconRect = group.querySelector('.ia-head-icon').getBoundingClientRect();
      const titleRect = group.querySelector('.ia-head-title').getBoundingClientRect();
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        colsVar: grid.style.getPropertyValue('--ia-cols'),
        groupWidth: Math.round(group.getBoundingClientRect().width),
        headLeadSameRow: Math.abs((iconRect.top + iconRect.height / 2) - (titleRect.top + titleRect.height / 2)) <= 3,
      };
    });
    assert.equal(narrowCheck.overflowX, false, `${theme}: zero horizontal overflow at 380px`);
    assert.equal(narrowCheck.headLeadSameRow, true, `${theme}: council icon and title stay on the same line at 380px`);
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

  // Regression: opening a chat replays its whole subagent log (a real one: 657 events, 22 agents, 2 MB). Rendering the inline
  // cards and splines per event re-laid out the page hundreds of times and froze the window for seconds; one render per frame.
  const { page: replayPage, problems: replayProblems } = await openChat(browser, { width: 820, height: 860, sidebar: true });
  await replayPage.clock.resume();
  const replayMs = await replayPage.evaluate(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'chatLoaded', chat: { id: 'replay-1', modelId: 'auto', messages: [{ role: 'user', text: 'Council' }, { role: 'assistant', agent: 'claude', text: 'Started.' }] } } }));
    const base = Date.now() - 600_000;
    const events = [];
    for (let a = 0; a < 22; a++) {
      const id = `bridge:/work/council-${a}`;
      events.push({ type: 'subagent_start', id, agent: ['claude', 'codex', 'gemini'][a % 3], external: true, description: `Council seat ${a}`, subagentType: 'council', launchedAt: base + a, at: base + a });
      for (let e = 0; e < 28; e++) events.push({ type: 'subagent_event', id, at: base + a * 100 + e, event: e % 2 ? { type: 'tool_end', toolId: `t${e}`, output: 'x'.repeat(2000) } : { type: 'tool_start', toolId: `t${e + 1}`, name: 'Bash', command: 'npm test' } });
      events.push({ type: 'subagent_end', id, at: base + a * 100 + 99, output: 'Verdict: fine.' });
    }
    const started = performance.now();
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'subagentReplay', events } }));
    return performance.now() - started;
  });
  await replayPage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const replayCols = await replayPage.evaluate(() => document.querySelectorAll('.ia-col').length);
  assert.ok(replayCols >= 22, `replay: all 22 agents get inline columns (got ${replayCols})`);
  assert.ok(replayMs < 1500, `replay: 660 subagent events dispatch in ${Math.round(replayMs)} ms (inline cards render once per frame, not per event)`);
  assert.deepEqual(replayProblems, [], 'replay: no page errors');
  await replayPage.close();

  // Regression: multi-turn reload & paginated history — inline agents and historical routine pointers must stay
  // inside their own turn right next to the tools/thinking steps that spawned them (BEFORE that turn's final reply),
  // NEVER dumped in a stack after the newest message.
  const { page: histPage, problems: histProblems } = await openChat(browser, { width: 820, height: 860, sidebar: true });
  const sendHist = (data) => histPage.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  const t0 = Date.parse('2026-12-08T01:00:00.000Z');
  const t1 = Date.parse('2026-12-08T01:20:00.000Z');
  const t2 = Date.parse('2026-12-08T01:40:00.000Z');

  // Initial tail load (historyStart: 4 -> Turn 0 & Routine 0 are in unloaded earlier history!)
  await sendHist({
    type: 'chatLoaded',
    chat: {
      id: 'hist-1',
      modelId: 'gemini:gemini-4-neon-high',
      historyStart: 4,
      historyUserStart: 1,
      messages: [
        { role: 'user', text: 'Run a 2-vendor review on the composer layout.', at: new Date(t1).toISOString() },
        {
          role: 'assistant',
          agent: 'gemini',
          modelLabel: 'Gemini 4 Neon High',
          text: 'Starting the review.\n\nBoth reviewers agreed on moving the Agents button out of the composer.',
          at: new Date(t1 + 90_000).toISOString(),
        },
        { role: 'thought', offset: 20, startedAt: t1 + 2_000, durationMs: 3_000, text: 'Spawning Claude and Codex to inspect the composer bar.' },
        {
          role: 'tool',
          offset: 20,
          startedAt: t1 + 6_000,
          durationMs: 2_000,
          done: true,
          event: { toolId: 'bash-council-1', name: 'Bash', command: 'clanker-agent start --task hist-council-claude && clanker-agent start --task hist-council-codex', output: 'started' },
        },
        { role: 'user', text: 'Great, summarize the status now.', at: new Date(t2).toISOString() },
        {
          role: 'assistant',
          agent: 'gemini',
          modelLabel: 'Gemini 4 Neon High',
          text: 'Everything is verified and ready to reload.',
          at: new Date(t2 + 12_000).toISOString(),
        },
      ],
    },
  });
  await sendHist({ type: 'detailLevel', level: 3 });

  // Replay historical routine from unloaded Turn 0 with appendIfMissing: false (matching extension.js postRoutineSnapshots)
  const oldRoutine = {
    runId: 'rtn-old-slice2',
    routineId: 'slice2',
    title: 'Slice 2 · Historical Routine',
    status: 'done',
    parentChatId: 'hist-1',
    createdAt: new Date(t0 + 10_000).toISOString(),
    updatedAt: new Date(t0 + 40_000).toISOString(),
    routine: { id: 'slice2', title: 'Slice 2 · Historical Routine', steps: [{ id: 's1', kind: 'split', lanes: [{ id: 'w1', title: 'Daemon', model: 'claude-opus-5-5-high' }] }] },
    stepStates: { s1: { status: 'done' } },
    lanes: { w1: { id: 'w1', title: 'Daemon', status: 'merged', worktree: { branch: 'clanker/rtn-old-w1' }, changedFiles: ['a.rs'] } },
  };
  await sendHist({ type: 'routineSnapshot', chatId: 'hist-1', run: oldRoutine, appendIfMissing: false });

  // Replay subagents from BOTH unloaded Turn 0 and loaded Turn 1!
  await sendHist({
    type: 'subagentReplay',
    events: [
      { type: 'subagent_start', id: 'bridge:/work/old-turn0-agent', agent: 'codex', model: 'gpt-6.2-sol', effort: 'high', external: true, description: 'old-turn0-agent', subagentType: 'Cross-vendor task', launchedAt: t0 + 5_000, at: t0 + 5_000 },
      { type: 'subagent_end', id: 'bridge:/work/old-turn0-agent', agent: 'codex', external: true, at: t0 + 25_000, durationMs: 20_000, output: 'Old turn 0 finding.' },
      { type: 'subagent_start', id: 'bridge:/work/hist-council-claude', agent: 'claude', model: 'claude-opus-5-5', effort: 'high', external: true, description: 'hist-council-claude', subagentType: 'council', launchedAt: t1 + 7_000, at: t1 + 7_000 },
      { type: 'subagent_end', id: 'bridge:/work/hist-council-claude', agent: 'claude', external: true, at: t1 + 35_000, durationMs: 28_000, output: 'Move #agentsBtn to the top-right rail.' },
      { type: 'subagent_start', id: 'bridge:/work/hist-council-codex', agent: 'codex', model: 'gpt-6.2-sol', effort: 'high', external: true, description: 'hist-council-codex', subagentType: 'council', launchedAt: t1 + 7_500, at: t1 + 7_500 },
      { type: 'subagent_end', id: 'bridge:/work/hist-council-codex', agent: 'codex', external: true, at: t1 + 38_000, durationMs: 30_500, output: 'Keep inline agent cards aligned with steps.' },
    ],
  });
  await histPage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  const histCheck = await histPage.evaluate(() => {
    const turns = [...document.querySelectorAll('#transcript > .turn')];
    const t1El = turns[0];
    const t2El = turns[1];
    const t1Kids = [...t1El.children];
    const inlineIdx = t1Kids.findIndex((el) => el.classList.contains('inline-agents'));
    const lastReplyIdx = t1Kids.findLastIndex((el) => el.classList.contains('msg-assistant'));
    const workIdx = t1Kids.findIndex((el) => el.classList.contains('work-summary'));
    return {
      turnCount: turns.length,
      t1InlineCount: t1El.querySelectorAll(':scope > .inline-agents').length,
      t2InlineCount: t2El.querySelectorAll(':scope > .inline-agents').length,
      inlineAfterWork: workIdx >= 0 && inlineIdx > workIdx,
      inlineBeforeFinalReply: inlineIdx >= 0 && lastReplyIdx > inlineIdx,
      dumpedRoutineCount: document.querySelectorAll('#transcript > .routine-block').length,
      unloadedAgentRendered: Boolean(document.querySelector('[data-agent-id="bridge:/work/old-turn0-agent"]')),
      agentsBadge: document.getElementById('agentsBadge')?.textContent,
    };
  });
  assert.equal(histCheck.turnCount, 2, 'hist: 2 turns in initial tail');
  assert.equal(histCheck.t1InlineCount, 1, 'hist: Turn 1 holds its own Council inline');
  assert.equal(histCheck.t2InlineCount, 0, 'hist: Turn 2 (latest turn) has ZERO stale agents dumped on it');
  assert.equal(histCheck.inlineAfterWork, true, 'hist: Turn 1 Council sits right after its tool/thinking steps');
  assert.equal(histCheck.inlineBeforeFinalReply, true, 'hist: Turn 1 Council sits BEFORE Turn 1 final assistant reply');
  assert.equal(histCheck.dumpedRoutineCount, 0, 'hist: historical routine from unloaded Turn 0 is NOT dumped at the bottom');
  assert.equal(histCheck.unloadedAgentRendered, false, 'hist: agent from unloaded Turn 0 is NOT dumped onto Turn 1/2');
  assert.equal(histCheck.agentsBadge, '4', 'hist: top-right Agents badge still counts all chat agents including unloaded history');

  // Capture tightly cropped screenshot of the multi-turn reload!
  const histTurnsBox = await histPage.evaluate(() => {
    const turns = [...document.querySelectorAll('#transcript > .turn')];
    const r1 = turns[0].getBoundingClientRect();
    const r2 = turns[1].getBoundingClientRect();
    return { x: Math.min(r1.x, r2.x), y: r1.y, width: Math.max(r1.width, r2.width), height: r2.bottom - r1.y };
  });
  await histPage.screenshot({
    path: path.join(outDir, 'inline-agents-multiturn-dark.png'),
    clip: {
      x: Math.max(0, histTurnsBox.x - 10),
      y: Math.max(0, histTurnsBox.y - 8),
      width: Math.min(820 - Math.max(0, histTurnsBox.x - 10), histTurnsBox.width + 20),
      height: Math.min(860 - Math.max(0, histTurnsBox.y - 8), histTurnsBox.height + 16),
    },
  });

  // Now simulate scrolling up and receiving Turn 0 + Routine 0 via chatHistory prepend!
  await histPage.evaluate(() => {
    const t = document.getElementById('transcript');
    t.scrollTop = 0;
    t.dispatchEvent(new Event('scroll'));
  });
  await histPage.waitForFunction(() => window.sent.some((m) => m.type === 'requestChatHistory' && m.chatId === 'hist-1'));
  const reqId = await histPage.evaluate(() => window.sent.findLast((m) => m.type === 'requestChatHistory' && m.chatId === 'hist-1')?.requestId);
  await sendHist({
    type: 'chatHistory',
    chatId: 'hist-1',
    requestId: reqId,
    rangeStart: 0,
    rangeEnd: 4,
    historyStart: 0,
    historyEnd: 4,
    historyUserStart: 0,
    historyUserEnd: 1,
    messages: [
      { role: 'user', text: 'Kick off historical turn 0 and Slice 2 routine.', at: new Date(t0).toISOString() },
      { role: 'assistant', agent: 'claude', modelLabel: 'Claude Opus High', text: 'Turn 0 finished.', at: new Date(t0 + 30_000).toISOString() },
      { role: 'routine', runId: 'rtn-old-slice2', routineId: 'slice2', title: 'Slice 2 · Historical Routine', at: new Date(t0 + 10_000).toISOString() },
    ],
  });
  await histPage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const afterPrepend = await histPage.evaluate(() => {
    const kids = [...document.getElementById('transcript').children];
    const t0El = kids.find((el) => el.classList.contains('turn'));
    const routineIdx = kids.findIndex((el) => el.classList.contains('routine-block') && el.dataset.runId === 'rtn-old-slice2');
    const lastTurnIdx = kids.findLastIndex((el) => el.classList.contains('turn'));
    return {
      t0HasAgent: Boolean(t0El?.querySelector('[data-agent-id="bridge:/work/old-turn0-agent"]')),
      routineBeforeLatestTurn: routineIdx >= 0 && routineIdx < lastTurnIdx,
      t2StillClean: kids[lastTurnIdx]?.querySelectorAll(':scope > .inline-agents').length === 0,
    };
  });
  assert.equal(afterPrepend.t0HasAgent, true, 'prepend: Turn 0 agent snaps into Turn 0 once Turn 0 loads');
  assert.equal(afterPrepend.routineBeforeLatestTurn, true, 'prepend: Slice 2 routine renders in its historical slot before Turn 1/2');
  assert.equal(afterPrepend.t2StillClean, true, 'prepend: latest Turn 2 remains completely clean');

  // Regression: while a brand-new live `continue` turn is active (e.g. after CLI -> Gemini API billing switch),
  // late/duplicate historical `subagent_start` events from earlier turns must NEVER dump into the live turn
  // or flip settled agents back to `running`.
  const liveNow = Date.now();
  await sendHist({ type: 'userMessage', text: 'continue', at: new Date(liveNow).toISOString() });
  await sendHist({ type: 'streamStart', agent: 'gemini', modelLabel: 'Gemini 4 Neon High' });
  await sendHist({
    type: 'subagent_start',
    id: 'bridge:/work/old-turn0-agent',
    agent: 'claude',
    model: 'claude-opus-5-5-high',
    description: 'council-old-turn0',
    subagentType: 'Cross-vendor task',
    external: true,
    launchedAt: t0 + 5_000,
    at: t0 + 5_000,
  });
  await sendHist({
    type: 'subagent_start',
    id: 'bridge:/work/unloaded-historical-council',
    agent: 'codex',
    model: 'gpt-6.2-sol-high',
    description: 'council-rail-codex',
    subagentType: 'Cross-vendor task',
    external: true,
    historical: true,
    launchedAt: t0 - 3_600_000,
    at: t0 - 3_600_000,
  });
  await histPage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const liveGuard = await histPage.evaluate(() => {
    const turns = [...document.querySelectorAll('#transcript > .turn')];
    const liveTurn = turns.at(-1);
    return {
      liveInlineCount: liveTurn ? liveTurn.querySelectorAll(':scope > .inline-agents').length : -1,
      agentsBtnText: document.getElementById('agentsBtn')?.title || '',
      hasRunningCount: /\d+\s+running/i.test(document.querySelector('#agentsModal .fs-modal-count')?.textContent || ''),
    };
  });
  assert.equal(liveGuard.liveInlineCount, 0, 'live continue turn must not receive historical/duplicate council cards');
  assert.equal(liveGuard.hasRunningCount, false, 'duplicate start for settled historical agent must not flip it back to running');

  assert.deepEqual(histProblems, [], 'hist: no page errors');
  await histPage.close();

  // Universal Subagents:
  // (a) 3 parallel Gemini 4 Neon High subagents running live inline with live tool activity + Agents sheet inspection
  for (const theme of ['dark', 'light']) {
    const { page: gemPage, problems: gemProblems } = await openChat(browser, { width: 820, height: 860, sidebar: true });
    if (theme === 'light') {
      await gemPage.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    const sendGem = (data) => gemPage.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const now = await gemPage.evaluate(() => Date.now());
    await sendGem({ type: 'chatLoaded', chat: { id: `universal-gemini-${theme}`, modelId: 'gemini:gemini-4-neon-high', messages: [] } });
    await sendGem({ type: 'detailLevel', level: 3 });
    await sendGem({ type: 'userMessage', text: 'Audit core, host persistence, and webview layout in parallel.', at: new Date(now - 12_000).toISOString() });
    await sendGem({ type: 'streamStart', agent: 'gemini', modelLabel: 'Gemini 4 Neon High' });
    await sendGem({ type: 'delta', text: 'Spawning 3 parallel Gemini 4 Neon High subagents to inspect each layer.', model: 'gemini' });

    const gemWorkers = [
      { id: 'gem-sub-1', desc: 'Core protocol audit', prompt: 'Inspect core/clanker-protocol subagent frames.', toolId: 'gt1', toolName: 'Read', file: 'core/clanker-protocol/src/lib.rs', delta: 'Scanning protocol frame schemas…' },
      { id: 'gem-sub-2', desc: 'Host persistence check', prompt: 'Verify ChatRun subagent snapshot persistence and hydration.', toolId: 'gt2', toolName: 'Grep', command: 'subagentLog extensions/chat/extension.ts', delta: 'Confirmed chat.subagents snapshot writes on lifecycle edges.' },
      { id: 'gem-sub-3', desc: 'Webview layout check', prompt: 'Verify inline agent splines and #agentsBtn counts.', toolId: 'gt3', toolName: 'Bash', command: 'node --test extensions/chat/test/universal-subagents.test.ts', delta: 'Checking inline manifold lane colors and badge counters.' },
    ];
    for (let i = 0; i < gemWorkers.length; i++) {
      const w = gemWorkers[i];
      await sendGem({
        type: 'subagent_start',
        id: w.id,
        agent: 'gemini',
        model: 'gemini-4-neon',
        effort: 'high',
        description: w.desc,
        subagentType: 'research',
        prompt: w.prompt,
        launchedAt: now - 9_000 + i * 250,
        at: now - 9_000 + i * 250,
      });
      await sendGem({
        type: 'subagent_event',
        id: w.id,
        agent: 'gemini',
        at: now - 6_500 + i * 200,
        event: { type: 'tool_start', toolId: w.toolId, name: w.toolName, ...(w.file ? { file: w.file } : { command: w.command }) },
      });
      await sendGem({
        type: 'subagent_event',
        id: w.id,
        agent: 'gemini',
        at: now - 3_500 + i * 200,
        event: { type: 'delta', text: w.delta },
      });
    }
    await gemPage.waitForTimeout(260);

    const gemCheck = await gemPage.evaluate(() => {
      const btn = document.getElementById('agentsBtn');
      const badge = btn?.querySelector('.agents-chip-count');
      const cols = [...document.querySelectorAll('#transcript > .turn .ia-col')];
      return {
        btnHidden: btn?.hidden,
        badgeHidden: badge?.hidden,
        badgeText: badge?.textContent,
        colCount: cols.length,
        providers: cols.map((c) => c.dataset.agent),
        models: cols.map((c) => c.querySelector('.ia-col-model-text')?.textContent),
        activities: cols.map((c) => c.querySelector('.ia-col-status-label')?.textContent),
        allSpinning: cols.every((c) => !c.querySelector('.ia-spinner')?.hidden),
      };
    });
    assert.equal(gemCheck.btnHidden, false, `universal-gemini-${theme}: #agentsBtn visible`);
    assert.equal(gemCheck.badgeHidden, false, `universal-gemini-${theme}: #agentsBtn badge visible`);
    assert.equal(gemCheck.badgeText, '3', `universal-gemini-${theme}: #agentsBtn badge shows 3 running`);
    assert.equal(gemCheck.colCount, 3, `universal-gemini-${theme}: 3 inline Gemini subagent columns`);
    assert.deepEqual(gemCheck.providers, ['gemini', 'gemini', 'gemini']);
    assert.ok(gemCheck.models.every((m) => /Gemini 4 Neon High/i.test(m || '')), `universal-gemini-${theme}: models show Gemini 4 Neon High (${JSON.stringify(gemCheck.models)})`);
    assert.deepEqual(gemCheck.activities, ['Reading files', 'Searching', 'Running command']);
    assert.equal(gemCheck.allSpinning, true, `universal-gemini-${theme}: all 3 live subagents show running spinner`);

    const gemTurnBox = await gemPage.locator('#transcript > .turn').boundingBox();
    await gemPage.screenshot({
      path: path.join(universalOutDir, `parallel-gemini-${theme}.png`),
      clip: {
        x: Math.max(0, gemTurnBox.x - 10),
        y: Math.max(0, gemTurnBox.y - 8),
        width: Math.min(820 - Math.max(0, gemTurnBox.x - 10), gemTurnBox.width + 20),
        height: Math.min(860 - Math.max(0, gemTurnBox.y - 8), gemTurnBox.height + 16),
      },
    });

    if (theme === 'dark') {
      await gemPage.locator('.ia-col[data-agent-id="gem-sub-2"] .ia-col-btn').click();
      await gemPage.waitForTimeout(160);
      const sheetCheck = await gemPage.evaluate(() => ({
        hidden: document.getElementById('agentsModal')?.hidden,
        title: document.querySelector('#agentsModal .agents-title')?.textContent,
        tabCount: document.querySelectorAll('#agentsModal .agents-tab').length,
        hasLogText: /Confirmed chat\.subagents snapshot writes/i.test(document.querySelector('#agentsModal .agents-log')?.textContent || ''),
        hasToolCard: document.querySelectorAll('#agentsModal .agents-log .tool-card').length >= 1,
      }));
      assert.equal(sheetCheck.hidden, false, 'agents-sheet: modal opens from Gemini inline card');
      assert.equal(sheetCheck.title, 'Host persistence check', 'agents-sheet: selects clicked subagent');
      assert.equal(sheetCheck.tabCount, 3, 'agents-sheet: lists all 3 parallel subagents');
      assert.equal(sheetCheck.hasLogText, true, 'agents-sheet: shows streamed subagent transcript');
      assert.equal(sheetCheck.hasToolCard, true, 'agents-sheet: shows live tool activity');
      await gemPage.screenshot({ path: path.join(universalOutDir, 'agents-sheet-dark.png') });
      await gemPage.keyboard.press('Escape');
      await gemPage.waitForTimeout(80);
    }

    assert.deepEqual(gemProblems, [], `universal-gemini-${theme}: no page errors`);
    await gemPage.close();
  }

  // (b) Multi-provider parallel subagents (Claude + Codex + OpenCode ACP + Grok) + chatSynced + subagentReplay round-trip
  const { page: multiPage, problems: multiProblems } = await openChat(browser, { width: 820, height: 860, sidebar: true });
  const sendMulti = (data) => multiPage.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  const multiNow = await multiPage.evaluate(() => Date.now());
  const multiTurnAt = new Date(multiNow - 20_000).toISOString();

  await sendMulti({ type: 'chatLoaded', chat: { id: 'universal-multi-1', modelId: 'auto', messages: [] } });
  await sendMulti({ type: 'detailLevel', level: 3 });
  await sendMulti({ type: 'userMessage', text: 'Run a 4-provider check with Claude, Codex, OpenCode ACP, and Grok.', at: multiTurnAt });
  await sendMulti({ type: 'streamStart', agent: 'claude', modelLabel: 'Claude Opus 4.7 High' });
  await sendMulti({ type: 'delta', text: 'Dispatching Claude, Codex, OpenCode, and Grok in parallel.', model: 'claude' });

  const multiStart = multiNow - 12_000;
  const multiLiveEvents = [
    { type: 'subagent_start', id: 'mp-claude', agent: 'claude', model: 'claude-opus-4-7', effort: 'high', external: true, description: 'Claude security audit', subagentType: 'review', prompt: 'Audit auth boundaries.', launchedAt: multiStart, at: multiStart },
    { type: 'subagent_event', id: 'mp-claude', agent: 'claude', at: multiStart + 900, event: { type: 'tool_start', toolId: 'mc1', name: 'Read', file: 'extensions/chat/extension.ts' } },
    { type: 'subagent_event', id: 'mp-claude', agent: 'claude', at: multiStart + 1600, event: { type: 'tool_end', toolId: 'mc1', output: 'Auth checks OK.' } },
    { type: 'subagent_end', id: 'mp-claude', agent: 'claude', external: true, at: multiStart + 3200, durationMs: 3200, output: 'No security regressions found.' },

    { type: 'subagent_start', id: 'mp-codex', agent: 'codex', model: 'gpt-6.2-sol', effort: 'high', external: true, description: 'Codex perf review', subagentType: 'review', prompt: 'Check snapshot byte limits.', launchedAt: multiStart + 150, at: multiStart + 150 },
    { type: 'subagent_event', id: 'mp-codex', agent: 'codex', at: multiStart + 1100, event: { type: 'tool_start', toolId: 'mx1', name: 'Bash', command: 'node --test extensions/chat/test/universal-subagents.test.ts' } },
    { type: 'subagent_event', id: 'mp-codex', agent: 'codex', at: multiStart + 2100, event: { type: 'tool_end', toolId: 'mx1', output: 'All tests passed.' } },
    { type: 'subagent_end', id: 'mp-codex', agent: 'codex', external: true, at: multiStart + 3600, durationMs: 3450, output: 'Snapshot stays well under 220 KB.' },

    { type: 'subagent_start', id: 'mp-opencode', agent: 'opencode', external: true, description: 'OpenCode ACP verification', subagentType: 'acp', prompt: 'Verify ACP bridge events.', launchedAt: multiStart + 300, at: multiStart + 300 },
    { type: 'subagent_event', id: 'mp-opencode', agent: 'opencode', at: multiStart + 1400, event: { type: 'tool_start', toolId: 'mo1', name: 'Read', file: 'extensions/chat/lib/acp-bridge.ts' } },

    { type: 'subagent_start', id: 'mp-grok', agent: 'grok', model: 'grok-4.7', external: true, description: 'Grok edge-case scan', subagentType: 'research', prompt: 'Scan edge cases on reload.', launchedAt: multiStart + 450, at: multiStart + 450 },
    { type: 'subagent_event', id: 'mp-grok', agent: 'grok', at: multiStart + 1700, event: { type: 'tool_start', toolId: 'mg1', name: 'Grep', command: 'chatSynced extensions/chat/webview-src/scripts/main.ts' } },
  ];
  for (const ev of multiLiveEvents) await sendMulti(ev);
  await multiPage.waitForTimeout(260);

  const multiCheck = await multiPage.evaluate(() => {
    const cols = [...document.querySelectorAll('#transcript > .turn .ia-col')];
    const badge = document.querySelector('#agentsBtn .agents-chip-count');
    return {
      colCount: cols.length,
      providers: cols.map((c) => c.dataset.agent),
      models: cols.map((c) => c.querySelector('.ia-col-model-text')?.textContent),
      allHaveSvgMark: cols.every((c) => Boolean(c.querySelector('.ia-mark svg'))),
      badgeText: badge?.textContent,
    };
  });
  assert.equal(multiCheck.colCount, 4, 'multi-provider: 4 inline columns rendered');
  assert.deepEqual(multiCheck.providers, ['claude', 'codex', 'opencode', 'grok'], 'multi-provider: distinct provider attributes');
  assert.equal(multiCheck.models[2], 'OpenCode', 'multi-provider: ACP provider displays clean human name OpenCode');
  assert.match(multiCheck.models[3] || '', /Grok 4\.7/i, 'multi-provider: Grok model label rendered');
  assert.equal(multiCheck.allHaveSvgMark, true, 'multi-provider: every provider renders an SVG icon mark');
  assert.equal(multiCheck.badgeText, '2', 'multi-provider: badge shows 2 actively running agents');

  const multiTurnBox = await multiPage.locator('#transcript > .turn').boundingBox();
  await multiPage.screenshot({
    path: path.join(universalOutDir, 'multi-provider-dark.png'),
    clip: {
      x: Math.max(0, multiTurnBox.x - 10),
      y: Math.max(0, multiTurnBox.y - 8),
      width: Math.min(820 - Math.max(0, multiTurnBox.x - 10), multiTurnBox.width + 20),
      height: Math.min(860 - Math.max(0, multiTurnBox.y - 8), multiTurnBox.height + 16),
    },
  });

  // Same-chat chatSynced MUST preserve live subagents even before subagentReplay arrives!
  await sendMulti({
    type: 'chatSynced',
    running: { agentId: 'claude', modelLabel: 'Claude Opus 4.7 High', startedAt: multiNow - 20_000 },
    chat: {
      id: 'universal-multi-1',
      modelId: 'auto',
      messages: [
        { role: 'user', text: 'Run a 4-provider check with Claude, Codex, OpenCode ACP, and Grok.', at: multiTurnAt },
        { role: 'assistant', agent: 'claude', modelLabel: 'Claude Opus 4.7 High', text: 'Dispatching Claude, Codex, OpenCode, and Grok in parallel.', inProgress: true, at: new Date(multiNow - 15_000).toISOString() },
      ],
    },
  });
  await multiPage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const afterSync = await multiPage.evaluate(() => ({
    colCount: document.querySelectorAll('#transcript > .turn .ia-col').length,
    badgeText: document.querySelector('#agentsBtn .agents-chip-count')?.textContent,
  }));
  assert.equal(afterSync.colCount, 4, 'chatSynced: preserves all 4 live inline subagents without wiping');
  assert.equal(afterSync.badgeText, '2', 'chatSynced: preserves live running badge count');

  // Follow-up subagentReplay (e.g. settled hydrated history) replaces cleanly with zero stuck spinners!
  await sendMulti({
    type: 'subagentReplay',
    events: [
      ...multiLiveEvents.map((e) => (e.type === 'subagent_start' ? { ...e, historical: true } : e)),
      { type: 'subagent_end', id: 'mp-opencode', agent: 'opencode', external: true, at: multiStart + 4200, durationMs: 3900, output: 'ACP subagent replay verified.' },
      { type: 'subagent_end', id: 'mp-grok', agent: 'grok', external: true, at: multiStart + 4500, durationMs: 4050, output: 'No reload race conditions found.' },
    ],
  });
  await multiPage.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const afterReplay = await multiPage.evaluate(() => {
    const cols = [...document.querySelectorAll('#transcript > .turn .ia-col')];
    return {
      colCount: cols.length,
      anySpinning: cols.some((c) => !c.querySelector('.ia-spinner')?.hidden),
      badgeText: document.querySelector('#agentsBtn .agents-chip-count')?.textContent,
    };
  });
  assert.equal(afterReplay.colCount, 4, 'subagentReplay: all 4 multi-provider cards remain mounted');
  assert.equal(afterReplay.anySpinning, false, 'subagentReplay: settled historical agents never show stuck spinners');
  assert.equal(afterReplay.badgeText, '4', 'subagentReplay: badge shows all 4 finished agents');

  await multiPage.locator('.ia-col[data-agent-id="mp-opencode"] .ia-col-btn').click();
  await multiPage.waitForTimeout(120);
  assert.equal(await multiPage.locator('#agentsModal').isHidden(), false, 'subagentReplay: clicking OpenCode ACP card opens Agents sheet');
  assert.equal(await multiPage.locator('#agentsModal .agents-title').innerText(), 'OpenCode ACP verification');
  assert.match(await multiPage.locator('#agentsModal .agents-log').innerText(), /ACP subagent replay verified/i);

  assert.deepEqual(multiProblems, [], 'multi-provider: no page errors');
  await multiPage.close();

  console.log('Inline agents & top-right Agents button UI verification passed (dark, light, narrow, panel, replay, multiturn, universal).');
} finally {
  await browser.close();
}
