// Visual + interaction test for Live In-Chat Routine Card, Parallel Queue Strip, and Split Popover.
// Tests 900px (desktop), 420px (sidebar), and 360px (narrow) in dark & light themes + reduced effects.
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
    title: 'Slice 2 · ChatRun + clankerd',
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
      title: 'Slice 2 · ChatRun + clankerd',
      defaults: { model: 'claude-opus-4-6-high', maxParallel: 3, maxTurns: 12, maxWallMinutes: 60, maxRetries: 2, worktreeMode: 'isolated', env: {} },
      steps: [
        {
          kind: 'split',
          id: 'workers',
          title: 'Parallel crate implementation',
          lanes: [
            { id: 'w1', title: 'Daemon transport', model: 'claude-opus-4-6-high', prompt: 'w1' },
            { id: 'w2', title: 'ChatRun state machine', model: 'gpt-6.2-sol-high', prompt: 'w2' },
            { id: 'w3', title: 'ACP v1 bridge', model: 'gemini-4-neon-high', prompt: 'w3' },
          ],
        },
        { kind: 'merge', id: 'integrate', title: 'Merge worker branches', from: ['w1', 'w2', 'w3'], strategy: 'no-ff' },
        { kind: 'gate', id: 'verify', title: 'Build & test staging', commands: ['cargo test --workspace', 'npm run check'] },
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
          { command: 'cargo test --workspace', ok: true, exitCode: 0, durationMs: 4120, tail: 'test result: ok. 42 passed; 0 failed' },
          { command: 'npm run check', ok: true, exitCode: 0, durationMs: 530, tail: 'all checks ok' },
        ] : [],
      },
    },
    lanes: {
      w1: { id: 'w1', stepId: 'workers', title: 'Daemon transport', model: 'claude-opus-4-6-high', chatId: 'chat-w1', status: status === 'awaiting_gate_trust' ? 'pending' : 'done', worktree: { path: '/wt/w1', branch: 'clanker/rtn-abc123-w1', managed: true }, changedFiles: ['rust/clankerd/src/main.rs', 'rust/clankerd/src/ipc.rs'] },
      w2: { id: 'w2', stepId: 'workers', title: 'ChatRun state machine', model: 'gpt-6.2-sol-high', chatId: 'chat-w2', status: status === 'running' ? 'running' : status === 'waiting_conflict' ? 'conflict' : status === 'done' ? 'merged' : 'pending', currentTool: status === 'running' ? 'edit_file' : null, worktree: { path: '/wt/w2', branch: 'clanker/rtn-abc123-w2', managed: true }, changedFiles: ['rust/clanker-core/src/run.rs'] },
      w3: { id: 'w3', stepId: 'workers', title: 'ACP v1 bridge', model: 'gemini-4-neon-high', chatId: 'chat-w3', status: status === 'running' ? 'running' : status === 'done' ? 'merged' : 'pending', currentTool: status === 'running' ? 'run_command' : null, worktree: { path: '/wt/w3', branch: 'clanker/rtn-abc123-w3', managed: true }, changedFiles: [] },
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

const browser = await chromium.launch({ headless: true });
try {
  const configs = [
    { name: 'desktop-dark', width: 900, height: 740, sidebar: false, theme: 'dark' },
    { name: 'desktop-light', width: 900, height: 740, sidebar: false, theme: 'light' },
    { name: 'sidebar-dark', width: 420, height: 740, sidebar: true, theme: 'dark' },
    { name: 'narrow-light', width: 360, height: 700, sidebar: false, theme: 'light', reduced: true },
  ];

  for (const cfg of configs) {
    const { page, problems } = await openChat(browser, { width: cfg.width, height: cfg.height, scale: 2, sidebar: cfg.sidebar });
    if (cfg.theme === 'light') await page.evaluate(() => { document.documentElement.classList.add('is-light'); document.body.classList.add('vscode-light'); });
    if (cfg.reduced) await page.evaluate(() => { document.body.classList.add('effects-low'); });

    await send(page, { type: 'chatLoaded', chat: { id: 'c1', messages: [{ role: 'routine', runId: 'rtn_slice2_abc123', title: 'Slice 2 · ChatRun + clankerd' }] } });

    // 1. Gate-trust approval state
    await send(page, { type: 'routineSnapshot', chatId: 'c1', run: sampleRun('awaiting_gate_trust') });
    const card = page.locator('.routine-block[data-run-id="rtn_slice2_abc123"]');
    await card.waitFor({ state: 'visible' });
    assert.equal(await card.locator('.rtn-trust-cmd').count(), 2, 'shows both shell gate commands for approval');
    await card.locator('button', { hasText: 'Approve & Run' }).click();
    assert.equal(await page.evaluate(() => window.sent.findLast((m) => m.type === 'routineAction')?.action), 'approveTrust');

    // 2. Active parallel running state + queue lane strip
    await send(page, { type: 'routineSnapshot', chatId: 'c1', run: sampleRun('running') });
    const queueBar = page.locator('.rtn-queue-bar');
    await queueBar.waitFor({ state: 'visible' });
    assert.equal(await queueBar.locator('.rtn-queue-lane').count(), 3, 'parallel queue strip shows all 3 active lanes');

    // Screenshot running routine card + queue lane bar tightly on desktop dark/light & narrow
    if (cfg.name === 'desktop-dark' || cfg.name === 'desktop-light' || cfg.name === 'narrow-light') {
      await card.screenshot({ path: path.join(out, `routine-card-running-${cfg.name}.png`) });
      await queueBar.screenshot({ path: path.join(out, `routine-queue-bar-${cfg.name}.png`) });
    }

    // Verify no horizontal overflow on card or queue bar
    const viewW = cfg.width;
    const cardBox = await card.boundingBox();
    assert.ok(cardBox.x >= 0 && cardBox.x + cardBox.width <= viewW + 1, `routine card fits inside ${viewW}px viewport`);

    // Click lane in queue bar -> focusLane
    await queueBar.locator('.rtn-queue-lane', { hasText: 'ChatRun state machine' }).click();
    assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'routineAction')), {
      type: 'routineAction', action: 'focusLane', runId: 'rtn_slice2_abc123', laneId: 'w2',
    });

    // 3. Conflict banner state
    await send(page, { type: 'routineSnapshot', chatId: 'c1', run: sampleRun('waiting_conflict') });
    assert.match(await card.locator('.rtn-banner.is-err').innerText(), /rust\/protocol\/src\/lib\.rs/);
    if (cfg.name === 'desktop-dark') {
      await card.screenshot({ path: path.join(out, 'routine-card-conflict-dark.png') });
    }

    // 4. Done state with gate results + open Split popover
    await send(page, { type: 'routineSnapshot', chatId: 'c1', run: sampleRun('done') });
    assert.equal(await card.locator('.rtn-gate-row.is-ok').count(), 2);

    // Test Split popover opened via + Split button in queue strip (show queue strip with 1 queued turn first)
    await send(page, { type: 'turnQueue', chatId: 'c1', turns: [{ id: 't1', text: 'Build transport', modelId: 'auto', queued: true }], paused: false });
    await page.locator('.turn-queue-strip .queue-split-btn').click();
    const splitPop = page.locator('#splitComposerPopover');
    await splitPop.waitFor({ state: 'visible' });
    const popBox = await splitPop.boundingBox();
    assert.ok(popBox.x >= 0 && popBox.x + popBox.width <= viewW + 1, `split popover fits inside ${viewW}px viewport`);
    if (cfg.name === 'desktop-dark' || cfg.name === 'desktop-light') {
      await splitPop.screenshot({ path: path.join(out, `split-popover-${cfg.name}.png`) });
    }
    await splitPop.locator('textarea').nth(1).fill('Build ChatRun');
    await splitPop.locator('button', { hasText: 'Run Parallel' }).click();
    const startMsg = await page.evaluate(() => window.sent.findLast((m) => m.type === 'routineAction'));
    assert.equal(startMsg.action, 'start');
    assert.equal(startMsg.lanes.length, 2, `expected 2 lanes in ${cfg.name}, got ${JSON.stringify(startMsg)}`);

    // 5. Return-to-routine breadcrumb when viewing child worker chat
    await send(page, { type: 'chatLoaded', chat: { id: 'chat-w2', messages: [] } });
    await send(page, { type: 'routineSnapshot', chatId: 'c1', run: sampleRun('running') });
    const crumb = page.locator('.routine-breadcrumb');
    await crumb.waitFor({ state: 'visible' });
    assert.match(await crumb.innerText(), /Back to Slice 2/);

    assert.deepEqual(problems, [], `No browser errors in ${cfg.name}`);
    await page.close();
  }
  console.log('routine-ui ok (desktop dark/light, sidebar 420px, narrow 360px + reduced effects)');
} finally {
  await browser.close();
}
