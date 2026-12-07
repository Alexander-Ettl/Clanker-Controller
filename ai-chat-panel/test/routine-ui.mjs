// Visual + interaction test for Book-Spline Routine Flow, Agents Panel Worktree Sync,
// Queued Parallel Splits, Detail Levels, Partial Merges, and 20-Agent Scale.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const out = process.argv[2] || 'out/ui-review/routine-ui';
fs.mkdirSync(out, { recursive: true });

const send = (page, data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent('message', { data: d })), data);

function sampleRun(status = 'running', extra = {}) {
  return {
    version: 1,
    runId: 'rtn_slice2_abc123',
    routineId: 'slice2',
    title: 'Slice 2 · ChatRun + clankerd + ACP v1',
    parentChatId: 'c1',
    projectId: 'p1',
    repoRoot: '/dev/Clanker-Controller',
    status,
    stagingBranch: 'clanker/routine-slice2-abc123',
    stagingWorktree: { path: '/home/u/.clanker/worktrees/app/staging', branch: 'clanker/routine-slice2-abc123', managed: true },
    gateTrustHash: 'deadbeef',
    gateTrustApproved: status !== 'awaiting_gate_trust',
    currentStepIndex: status === 'waiting_conflict' ? 1 : status === 'done' ? 3 : 0,
    routine: {
      version: 1,
      id: 'slice2',
      title: 'Slice 2 · ChatRun + clankerd + ACP v1',
      defaults: { model: 'claude-opus-5-5-high', maxParallel: 3, maxTurns: 12, maxWallMinutes: 60, maxRetries: 2, worktreeMode: 'isolated', env: {} },
      steps: [
        {
          kind: 'split',
          id: 'workers',
          title: 'Parallel Rust Slice 2 crate implementation',
          lanes: [
            { id: 'w1', title: 'clankerd IPC daemon', model: 'claude-opus-5-5-high', allow: ['rust/clankerd/**', 'rust/protocol/**'], prompt: 'Implement rust/clankerd IPC daemon' },
            { id: 'w2', title: 'ChatRun state machine', model: 'gpt-6.2-sol-high', allow: ['rust/clanker-core/**'], prompt: 'Port ChatRun & routine-reducer to Rust' },
            { id: 'w3', title: 'ACP v1 client adapter', model: 'gemini-4-neon-high', allow: ['ai-chat-panel/lib/acp-bridge.js'], prompt: 'Wire ACP v1 bridge & clankerd client' },
          ],
        },
        { kind: 'merge', id: 'integrate', title: 'Merge worker branches into staging trunk', from: ['w1', 'w2', 'w3'], strategy: 'no-ff' },
        {
          kind: 'gate',
          id: 'verify',
          title: 'Build, typecheck & offline tests',
          commands: [
            'PATH="$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.nvm/versions/node/v24.22.3/bin:$PATH" cargo test --workspace --manifest-path rust/Cargo.toml',
            'PATH="$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.nvm/versions/node/v24.22.3/bin:$PATH" npm run check',
            'PATH="$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.nvm/versions/node/v24.22.3/bin:$PATH" CI=true npm run typecheck',
          ],
        },
      ],
    },
    stepStates: {
      workers: { id: 'workers', kind: 'split', status: status === 'running' ? 'running' : status === 'awaiting_gate_trust' ? 'pending' : 'done' },
      integrate: { id: 'integrate', kind: 'merge', status: status === 'waiting_conflict' ? 'paused' : status === 'done' ? 'done' : 'pending', mergedLanes: status === 'done' ? ['w1', 'w2', 'w3'] : ['w1'] },
      verify: {
        id: 'verify',
        kind: 'gate',
        status: status === 'done' ? 'done' : 'pending',
        gateResults: status === 'done' ? [
          { command: 'cargo test --workspace --manifest-path rust/Cargo.toml', ok: true, exitCode: 0, durationMs: 4120, tail: 'test result: ok. 42 passed; 0 failed' },
          { command: 'npm run check', ok: true, exitCode: 0, durationMs: 530, tail: 'all checks ok' },
        ] : [],
      },
    },
    lanes: {
      w1: { id: 'w1', stepId: 'workers', title: 'clankerd IPC daemon', model: 'claude-opus-5-5-high', chatId: 'chat-w1', status: status === 'awaiting_gate_trust' ? 'pending' : 'done', worktree: { path: '/wt/w1', branch: 'clanker/rtn-abc123-w1', managed: true }, changedFiles: ['rust/clankerd/src/main.rs', 'rust/clankerd/src/ipc.rs'] },
      w2: { id: 'w2', stepId: 'workers', title: 'ChatRun state machine', model: 'gpt-6.2-sol-high', chatId: 'chat-w2', status: status === 'running' ? 'running' : status === 'waiting_conflict' ? 'conflict' : status === 'done' ? 'merged' : 'pending', currentTool: status === 'running' ? 'edit_file' : null, worktree: { path: '/wt/w2', branch: 'clanker/rtn-abc123-w2', managed: true }, changedFiles: ['rust/clanker-core/src/run.rs'] },
      w3: { id: 'w3', stepId: 'workers', title: 'ACP v1 client adapter', model: 'gemini-4-neon-high', chatId: 'chat-w3', status: status === 'running' ? 'running' : status === 'done' ? 'merged' : 'pending', currentTool: status === 'running' ? 'run_command' : null, worktree: { path: '/wt/w3', branch: 'clanker/rtn-abc123-w3', managed: true }, changedFiles: [] },
    },
    caps: { maxParallel: 3, maxTurns: 12, maxWallMinutes: 60, maxRetries: 2 },
    counters: { turnsDispatched: 3, retriesUsed: 0, gatesRun: status === 'done' ? 1 : 0 },
    createdAt: '2026-12-07T20:00:00.000Z',
    updatedAt: '2026-12-07T20:05:00.000Z',
    endReason: status === 'done' ? 'All routine steps completed.' : null,
    conflict: status === 'waiting_conflict' ? { stepId: 'integrate', laneId: 'w2', branch: 'clanker/rtn-abc123-w2', files: ['rust/protocol/src/lib.rs'], message: 'Merge conflict in rust/protocol/src/lib.rs' } : null,
    ...extra,
  };
}

function samplePartialMergeRun() {
  const base = sampleRun('running', { runId: 'rtn_partial_1', title: 'Partial Merge · w1+w2 merge, w3 continues' });
  base.routine.steps = [
    base.routine.steps[0],
    { kind: 'merge', id: 'merge_ab', title: 'Merge w1 & w2 into staging', from: ['w1', 'w2'], strategy: 'no-ff' },
    { kind: 'gate', id: 'verify', title: 'Quick check while w3 continues', commands: ['npm run check'] },
  ];
  base.stepStates = {
    workers: { id: 'workers', kind: 'split', status: 'done' },
    merge_ab: { id: 'merge_ab', kind: 'merge', status: 'done', mergedLanes: ['w1', 'w2'] },
    verify: { id: 'verify', kind: 'gate', status: 'running' },
  };
  base.lanes.w1.status = 'merged';
  base.lanes.w2.status = 'merged';
  base.lanes.w3.status = 'running';
  base.lanes.w3.currentTool = 'cargo test';
  return base;
}

function sampleLargeScaleRun(count = 20) {
  const models = ['claude-opus-5-5-high', 'gpt-6.2-sol-high', 'gemini-4-neon-high'];
  const lanesDef = [];
  const lanesMap = {};
  for (let i = 1; i <= count; i++) {
    const id = `w${i}`;
    const model = models[(i - 1) % models.length];
    const st = i <= 6 ? 'running' : i <= 16 ? 'done' : i === 17 ? 'failed' : 'pending';
    lanesDef.push({ id, title: `Worker shard #${i}`, model, prompt: `Process shard ${i}` });
    lanesMap[id] = {
      id,
      stepId: 'swarm',
      title: `Worker shard #${i}`,
      model,
      chatId: `chat-s-${i}`,
      status: st,
      currentTool: st === 'running' ? 'edit_file' : null,
      worktree: { path: `/wt/shard-${i}`, branch: `clanker/shard-${i}`, managed: true },
      changedFiles: st === 'done' ? [`src/shard_${i}.rs`] : [],
      error: st === 'failed' ? 'Test assertion failed in shard_17' : null,
    };
  }
  return {
    ...sampleRun('running', { runId: 'rtn_scale20', title: 'High-Scale Audit · 20 Parallel Worktrees' }),
    routine: {
      version: 1,
      id: 'scale20',
      title: 'High-Scale Audit · 20 Parallel Worktrees',
      defaults: { model: 'claude-opus-5-5-high', maxParallel: 20, maxTurns: 60, maxWallMinutes: 120, maxRetries: 1, worktreeMode: 'isolated', env: {} },
      steps: [
        { kind: 'split', id: 'swarm', title: '20 parallel audit shards', lanes: lanesDef },
        { kind: 'merge', id: 'join', title: 'Merge verified shards', from: lanesDef.map((l) => l.id), strategy: 'no-ff' },
        { kind: 'gate', id: 'check', title: 'Workspace test gate', commands: ['npm test'] },
      ],
    },
    stepStates: {
      swarm: { id: 'swarm', kind: 'split', status: 'running' },
      join: { id: 'join', kind: 'merge', status: 'pending', mergedLanes: [] },
      check: { id: 'check', kind: 'gate', status: 'pending' },
    },
    lanes: lanesMap,
  };
}

const browser = await chromium.launch({ headless: true });
try {
  const configs = [
    { name: 'desktop-dark', width: 900, height: 780, sidebar: false, theme: 'dark' },
    { name: 'desktop-light', width: 900, height: 780, sidebar: false, theme: 'light' },
    { name: 'sidebar-dark', width: 420, height: 740, sidebar: true, theme: 'dark' },
    { name: 'narrow-light', width: 360, height: 700, sidebar: false, theme: 'light', reduced: true },
  ];

  for (const cfg of configs) {
    const { page, problems } = await openChat(browser, { width: cfg.width, height: cfg.height, scale: 2, sidebar: cfg.sidebar });
    if (cfg.theme === 'light') await page.evaluate(() => { document.documentElement.classList.add('is-light'); document.body.classList.add('vscode-light'); });
    if (cfg.reduced) await page.evaluate(() => { document.body.classList.add('effects-low'); });
    await page.evaluate(() => { document.body.dataset.detailLevel = '3'; });

    await send(page, {
      type: 'chatLoaded',
      chat: {
        id: 'c1',
        messages: [
          { role: 'user', text: 'Dogfood Rust Slice 2 across 3 parallel worktrees.' },
          { role: 'assistant', text: 'Starting the Slice 2 routine on `main` across 3 isolated worktrees.', agent: 'gemini', modelLabel: 'Gemini 4 Neon High' },
          { role: 'routine', runId: 'rtn_slice2_abc123', title: 'Slice 2 · ChatRun + clankerd + ACP v1' },
        ],
      },
    });

    // 1. Gate-trust approval state (clean wrapped commands, zero horizontal scrollbars, NO active queue bar!)
    await send(page, { type: 'routineSnapshot', chatId: 'c1', run: sampleRun('awaiting_gate_trust') });
    const card = page.locator('.routine-block[data-run-id="rtn_slice2_abc123"]');
    await card.waitFor({ state: 'visible' });
    await page.waitForTimeout(80);
    assert.equal(await card.locator('.rtn-trust-cmd').count(), 3, 'shows all 3 shell gate commands');
    const trustScrollOverflow = await card.locator('.rtn-trust-cmd').evaluateAll((els) => els.some((e) => e.scrollWidth > e.clientWidth + 2));
    assert.equal(trustScrollOverflow, false, `gate trust commands wrap cleanly with zero horizontal scrollbar in ${cfg.name}`);
    assert.equal(await page.locator('.turn-queue-strip').isHidden(), true, 'active routine must NOT open composer queue strip');
    if (cfg.name === 'desktop-light' || cfg.name === 'desktop-dark') {
      await card.screenshot({ path: path.join(out, `routine-approval-${cfg.name}.png`) });
    }
    await card.locator('button', { hasText: 'Approve & Run' }).click();
    assert.equal(await page.evaluate(() => window.sent.findLast((m) => m.type === 'routineAction')?.action), 'approveTrust');

    // 2. Active parallel running state: book-spline fork & merge, NO composer queue bar!
    await send(page, { type: 'routineSnapshot', chatId: 'c1', run: sampleRun('running') });
    await page.waitForTimeout(80);
    assert.equal(await page.locator('.turn-queue-strip').isHidden(), true, 'running routine must stay out of composer queue strip');
    assert.equal(await page.locator('.rtn-queue-bar').count(), 0, 'legacy active rtn-queue-bar is gone');

    // Verify SVG fork and merge paths exist and card fits cleanly in viewport
    assert.ok(await card.locator('.rtn-manifold.is-fork path.rtn-manifold-path').count() >= 2, 'fork SVG paths rendered');
    assert.ok(await card.locator('.rtn-manifold.is-merge path.rtn-manifold-path').count() >= 2, 'merge SVG paths rendered');
    const viewW = cfg.width;
    const cardBox = await card.boundingBox();
    assert.ok(cardBox.x >= 0 && cardBox.x + cardBox.width <= viewW + 1, `routine flow fits inside ${viewW}px viewport`);

    // Screenshot transcript context (turn spine flowing into book-spline fork/merge)
    if (cfg.name === 'desktop-dark' || cfg.name === 'desktop-light' || cfg.name === 'sidebar-dark' || cfg.name === 'narrow-light') {
      await card.screenshot({ path: path.join(out, `routine-spline-running-${cfg.name}.png`) });
    }

    // Click lane column -> focusLane
    await card.locator('.rtn-lane-col[data-lane-id="w2"] .rtn-lane-trigger').click();
    assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'routineAction')), {
      type: 'routineAction', action: 'focusLane', runId: 'rtn_slice2_abc123', laneId: 'w2',
    });

    // 3. Detail level reactivity (Level 5 reveals branch/allow/actions; Level 2 hides status/detail)
    if (cfg.name === 'desktop-dark') {
      await page.evaluate(() => { document.body.dataset.detailLevel = '5'; });
      await page.waitForTimeout(40);
      assert.equal(await card.locator('.rtn-lane-col[data-lane-id="w1"] .rtn-lane-branch').isVisible(), true, 'level 5 shows inline branch');
      await card.screenshot({ path: path.join(out, 'routine-spline-detail5-dark.png') });

      await page.evaluate(() => { document.body.dataset.detailLevel = '2'; });
      await page.waitForTimeout(40);
      assert.equal(await card.locator('.rtn-lane-col[data-lane-id="w1"] .rtn-lane-state').isHidden(), true, 'level 2 hides extra lane state');
      await page.evaluate(() => { document.body.dataset.detailLevel = '3'; });

      // Hover inspector popover on lane w2 (move pointer outside first so mouseenter fires cleanly)
      await page.mouse.move(4, 4);
      await page.waitForTimeout(30);
      await card.locator('.rtn-lane-col[data-lane-id="w2"]').hover();
      const hoverPop = page.locator('.rtn-hover-card');
      await hoverPop.waitFor({ state: 'visible' });
      assert.match(await hoverPop.innerText(), /clanker\/rtn-abc123-w2/);
      await hoverPop.screenshot({ path: path.join(out, 'routine-hover-inspector-dark.png') });
      await page.mouse.move(4, 4);
      await page.waitForTimeout(220);
    }

    // 4. Agents panel sync: worktree lanes appear with distinct worktree badge alongside normal subagent
    if (cfg.name === 'desktop-dark' || cfg.name === 'desktop-light') {
      await send(page, { type: 'subagent_start', id: 'main-sub-1', description: 'Codebase Researcher', subagentType: 'research', agent: 'claude', at: Date.now() - 5000 });
      await send(page, { type: 'routineLaneEvent', chatId: 'c1', runId: 'rtn_slice2_abc123', laneId: 'w2', event: { type: 'tool_start', toolId: 't1', name: 'edit_file', file: 'rust/clanker-core/src/run.rs' }, at: Date.now() });
      assert.equal(await page.locator('#agentsBtn').isHidden(), false, 'agents chip visible for worktree routine');
      assert.equal(await page.locator('#agentsBtn.has-worktrees').count(), 1, 'agents chip carries worktree indicator');

      await card.locator('.rtn-controls button[aria-label*="Inspect"]').click();
      await page.locator('#agentsModal').waitFor({ state: 'visible' });
      await page.waitForTimeout(100);
      assert.equal(await page.locator('#agentsModal .agents-launch-label.is-worktree').count(), 1, 'worktrees group header rendered');
      assert.equal(await page.locator('#agentsModal .agents-tab.is-worktree-lane .agents-wt-badge').count(), 3, 'all 3 worktree tabs show distinct worktree badge');
      assert.equal(await page.locator('#agentsModal .agents-wt-bar').isVisible(), true, 'selected worktree lane shows branch + open chat/diff bar');
      await page.locator('#agentsModal .fs-modal-sheet').screenshot({ path: path.join(out, `agents-worktrees-${cfg.name}.png`) });
      await page.keyboard.press('Escape');
      await page.waitForTimeout(80);
    }

    // 5. Partial merge & 20-agent high-scale topology on desktop-dark
    if (cfg.name === 'desktop-dark') {
      await send(page, { type: 'routineSnapshot', chatId: 'c1', run: samplePartialMergeRun() });
      const partialCard = page.locator('.routine-block[data-run-id="rtn_partial_1"]');
      await partialCard.waitFor({ state: 'visible' });
      await page.waitForTimeout(80);
      assert.match(await partialCard.innerText(), /2\/2 merged · 1 continuing/);
      await partialCard.screenshot({ path: path.join(out, 'routine-partial-merge-dark.png') });

      await send(page, { type: 'routineSnapshot', chatId: 'c1', run: sampleLargeScaleRun(20) });
      const scaleCard = page.locator('.routine-block[data-run-id="rtn_scale20"]');
      await scaleCard.waitFor({ state: 'visible' });
      await page.waitForTimeout(80);
      assert.match(await scaleCard.locator('.rtn-lane-col.is-bundle').innerText(), /\+17 worktrees/);
      await scaleCard.screenshot({ path: path.join(out, 'routine-scale-20-dark.png') });
      await scaleCard.locator('.rtn-lane-col.is-bundle button', { hasText: 'List' }).click();
      await scaleCard.locator('.rtn-overflow-drawer').waitFor({ state: 'visible' });
      assert.equal(await scaleCard.locator('.rtn-overflow-row').count(), 17);
    }

    // 6. Queued parallel split DOES appear inside .turn-queue-strip (only when actually queued!)
    await send(page, {
      type: 'turnQueue',
      chatId: 'c1',
      turns: [{
        id: 't-split-1',
        text: 'Queued Parallel Split (3 lanes)',
        modelId: 'auto',
        queued: true,
        routineSpec: {
          version: 1,
          id: 'queued-split',
          title: 'Queued Parallel Split (3 lanes)',
          steps: [{
            kind: 'split',
            id: 'lanes',
            title: 'Parallel lanes',
            lanes: [
              { id: 'w1', title: 'Refactor IPC framing', prompt: 'Refactor IPC framing' },
              { id: 'w2', title: 'Add unit tests', prompt: 'Add unit tests' },
              { id: 'w3', title: 'Update docs', prompt: 'Update docs' },
            ],
          }],
        },
      }],
      paused: false,
    });
    const qRow = page.locator('.turn-queue-item.is-parallel-split');
    await qRow.waitFor({ state: 'visible' });
    assert.equal(await qRow.locator('.turn-queue-split-lane').count(), 3, 'queued parallel split renders 3 upcoming lane previews inside queue');
    if (cfg.name === 'desktop-dark' || cfg.name === 'desktop-light') {
      await page.locator('.turn-queue-strip').screenshot({ path: path.join(out, `queued-split-strip-${cfg.name}.png`) });
    }

    // 7. Split authoring popover from queue strip
    await page.locator('.turn-queue-strip .queue-split-btn').click();
    const splitPop = page.locator('#splitComposerPopover');
    await splitPop.waitFor({ state: 'visible' });
    const popBox = await splitPop.boundingBox();
    assert.ok(popBox.x >= 0 && popBox.x + popBox.width <= viewW + 1, `split popover fits inside ${viewW}px viewport`);
    await splitPop.locator('textarea').nth(1).fill('Build ChatRun');
    await splitPop.locator('button', { hasText: 'Queue Parallel' }).click();
    const queueMsg = await page.evaluate(() => window.sent.findLast((m) => m.type === 'routineAction'));
    assert.equal(queueMsg.action, 'queue');
    assert.equal(queueMsg.lanes.length, 2);

    // 8. Return-to-routine breadcrumb when viewing child worker chat
    await send(page, { type: 'chatLoaded', chat: { id: 'chat-w2', messages: [] } });
    await send(page, { type: 'routineSnapshot', chatId: 'c1', run: sampleRun('running') });
    const crumb = page.locator('.routine-breadcrumb');
    await crumb.waitFor({ state: 'visible' });
    assert.match(await crumb.innerText(), /Back to Slice 2/);

    assert.deepEqual(problems, [], `No browser errors in ${cfg.name}`);
    await page.close();
  }
  console.log('routine-ui: all book-spline, queue, agents-sync, partial-merge, and 20-agent scale checks passed');
} finally {
  await browser.close();
}
