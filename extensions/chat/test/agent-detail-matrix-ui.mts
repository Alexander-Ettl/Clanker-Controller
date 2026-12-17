import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const output = path.resolve(process.env.CLANKER_AGENT_MATRIX_OUT || 'out/ui-review/agent-detail-matrix');
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
const checks: { level: number; width: number; theme: string }[] = [];
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 900, height: 1180, sidebar: true, reducedEffects: true });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(t => {
      document.body.classList.remove('vscode-dark', 'vscode-light');
      document.body.classList.add('vscode-' + t);
    }, theme);
    const send = (data: unknown) => page.evaluate(msg => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const now = await page.evaluate(() => Date.now());
    const chatId = 'example-agent-review';
    await send({ type: 'chatLoaded', chat: { id: chatId, modelId: 'auto', messages: [] } });
    await send({ type: 'detailLevel', level: 2 });
    await send({ type: 'userMessage', text: 'Review the sidebar, then split the remaining checks.' });
    await send({ type: 'delta', text: 'The layout audit is ready. Two reviewers will compare the follow-up options.', model: 'gemini' });
    await send({ type: 'subagent_start', id: 'example-solo', agent: 'claude', model: 'claude-opus-5-5', description: 'Layout audit', at: now - 60_000 });
    await send({ type: 'subagent_end', id: 'example-solo', agent: 'claude', output: 'The reading area fits.', at: now - 38_000 });
    await send({ type: 'delta', text: 'The review team is checking spacing and keyboard behavior.', model: 'gemini' });
    for (const [i, provider] of ['claude', 'codex'].entries()) {
      await send({ type: 'subagent_start', id: 'example-review-' + i, agent: provider, model: i ? 'gpt-6.1-sol' : 'claude-opus-5-5', description: 'Sidebar review', subagentType: 'council', at: now - 21_000 + i * 100 });
    }
    await send({ type: 'subagent_end', id: 'example-review-0', agent: 'claude', output: 'Review complete.', at: now - 17_000 });
    const laneA = { id: 'spacing', title: 'Check spacing', model: 'claude-opus-5-5-high' };
    const laneB = { id: 'keyboard', title: 'Check keyboard focus', model: 'gpt-6.1-sol-high' };
    const serial = { id: 'final', title: 'Summarize verification', kind: 'turn', model: 'gemini:gemini-4-neon-high' };
    const run = {
      runId: 'example-routine', routineId: 'example-review', title: 'Sidebar verification', parentChatId: chatId, status: 'running',
      createdAt: new Date(now - 12_000).toISOString(),
      routine: { steps: [{ id: 'split-review', kind: 'split', lanes: [laneA, laneB] }, serial] },
      lanes: {
        spacing: { ...laneA, status: 'running', worktree: { branch: 'fixture/spacing', path: '/example/spacing' }, chatId: 'example-spacing-chat', changedFiles: ['fixture.css'] },
        keyboard: { ...laneB, status: 'done', worktree: { branch: 'fixture/keyboard', path: '/example/keyboard' }, summary: 'Focus restored.' },
        final: { ...serial, status: 'pending' },
      },
    };
    await send({ type: 'routineSnapshot', chatId, run });
    await send({ type: 'dotsWorktreeReady', chatId, worktree: '/example/dot-review', branch: 'fixture/dot-review', diffBase: 'example', contactId: 'example-dot', taskId: 'example-task' });
    await page.clock.runFor(450);

    const chat = page.locator('#transcript');
    const routine = chat.locator('.routine-block');
    const solo = chat.locator('.ia-single');
    const council = chat.locator('.ia-group');
    const result = chat.locator('.dots-worktree-bar');
    await solo.waitFor();
    await council.waitFor();
    await routine.locator('.rtn-parallel-stage').waitFor();
    await result.waitFor();
    for (const width of [900, 390]) {
      await page.setViewportSize({ width, height: 1180 });
      for (const level of [1, 2, 3, 4, 5]) {
        await send({ type: 'detailLevel', level });
        await page.waitForFunction(t => document.body.dataset.detailLevel === String(t), level);
        await page.clock.runFor(130);
        assert.equal(await solo.locator('.ia-agent-identity').isVisible(), level === 1);
        assert.equal(await solo.locator('.ia-single-model').isVisible(), level >= 4);
        assert.equal(await council.locator('.ia-swarm-body').isVisible(), level > 1);
        assert.equal(await council.locator('.ia-roster-row').first().isVisible(), level === 2 || level === 3);
        assert.equal(await routine.locator('.rtn-parallel-stage').isVisible(), level > 1);
        assert.equal(await routine.locator('.rtn-lane-plain').first().isVisible(), level === 2);
        assert.equal(await routine.locator('.rtn-lane-model').first().isVisible(), level >= 4);
        assert.equal(await routine.locator('.rtn-manifold').first().isVisible(), level >= 3);
        assert.equal(await routine.locator('[data-kind="turn"]').isVisible(), level > 1);
        assert.equal(await routine.locator('.rtn-step-model').isVisible(), level >= 4);
        assert.equal(await result.locator('.dots-worktree-branch').first().isVisible(), level >= 4);
        assert.equal(await routine.getByRole('button', { name: /Supervise|Pause routine|Cancel routine|Steer lane|Pass context/ }).count(), 0);
        assert.equal(await result.getByRole('button', { name: 'Apply' }).isVisible(), false);
        assert.ok(await chat.evaluate(el => el.scrollWidth <= el.clientWidth + 2), 'no transcript overflow at ' + width + ' px, L' + level);
        await chat.evaluate(el => { el.scrollTop = el.scrollHeight; });
        await page.screenshot({ path: path.join(output, `L${level}-${theme}-${width}.png`), animations: 'disabled' });
        checks.push({ level, width, theme });
      }
    }

    const open = routine.getByRole('button', { name: /Inspect Sidebar verification/ });
    // Level 5 goes directly to the advanced Inspector, unlike the collapsed low-detail entry.
    await open.click();
    const highInspector = page.locator('#agentsModal');
    assert.equal(await highInspector.locator('.rtn-inspector-actions').evaluate((el: HTMLDetailsElement) => el.open), true);
    await page.screenshot({ path: path.join(output, `L5-inspector-${theme}-390.png`), animations: 'disabled' });
    await highInspector.locator('.fs-modal-close').click();

    // The low-detail Inspector path is usable using Tab/Enter; actions are not lost.
    await send({ type: 'detailLevel', level: 1 });
    await open.focus();
    await page.keyboard.press('Enter');
    const modal = page.locator('#agentsModal');
    await modal.waitFor();
    let controls = modal.locator('.rtn-inspector-actions');
    const summary = controls.locator('summary');
    await summary.focus();
    await page.keyboard.press('Enter');
    assert.equal(await controls.evaluate((el: HTMLDetailsElement) => el.open), true);
    for (const action of ['focusLane', 'diffLane', 'steer', 'pass', 'pause', 'cancel', 'toggleSupervisor']) {
      assert.equal(await controls.locator('[data-inspect-action="' + action + '"]').isVisible(), true, action + ' is accessible in Inspector');
    }
    const steer = controls.locator('[data-inspect-action="steer"]');
    await steer.focus();
    await page.keyboard.press('Enter');
    await modal.getByRole('textbox', { name: 'Steering instruction' }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await modal.isVisible(), true, 'closing the lane popover does not close Inspector');
    assert.equal(await steer.evaluate(el => el === document.activeElement), true, 'keyboard focus returns to lane control');
    if (theme === 'dark') await page.screenshot({ path: path.join(output, 'L1-keyboard-inspector-dark-390.png'), animations: 'disabled' });
    await controls.locator('[data-inspect-action="pause"]').click();
    assert.ok(await page.evaluate(() => (window as any).sent.some(msg => msg.type === 'routineAction' && msg.action === 'pause' && msg.runId === 'example-routine')));
    await send({ type: 'routineSnapshot', chatId, run: { ...run, status: 'paused', lanes: { ...run.lanes, spacing: { ...run.lanes.spacing, status: 'paused' } } } });
    await controls.getByRole('button', { name: 'Resume routine' }).waitFor();
    assert.equal(await controls.locator('summary').evaluate(el => el === document.activeElement), true, 'focus stays inside Inspector after the active action disappears');
    assert.equal(await controls.getByRole('button', { name: 'Retry lane' }).isVisible(), true);
    for (const [status, label] of [['paused', 'Paused'], ['pending', 'Pending'], ['queued', 'Queued']]) {
      await send({ type: 'routineSnapshot', chatId, run: { ...run, status: 'paused', lanes: { ...run.lanes, spacing: { ...run.lanes.spacing, status } } } });
      await modal.locator('.agents-status.is-' + status).waitFor();
      assert.match(await modal.locator('.agents-status').innerText(), new RegExp('^' + label + ' · '));
      assert.equal(await modal.locator('.fs-modal-count').innerText(), '1 running · 2 waiting · 3 done');
      assert.equal(await modal.locator('.agents-log .agents-turn').evaluate(el => el.classList.contains('is-done')), false);
      assert.equal(await modal.locator('.agents-log').getByText('Thinking', { exact: true }).count(), 0);
    }
    await modal.locator('.fs-modal-close').click();

    // A real decision signal remains inline even at level 1; only nonessential controls moved.
    await send({ type: 'routineSnapshot', chatId, run: { ...run, status: 'awaiting_gate_trust', routine: { steps: [...run.routine.steps, { id: 'check', kind: 'gate', commands: ['npm run check'] }] } } });
    await page.clock.runFor(100);
    assert.equal(await routine.getByText('Needs you', { exact: true }).isVisible(), true);
    assert.equal(await routine.getByRole('button', { name: /approve|allow/i }).first().isVisible(), true);
    await page.screenshot({ path: path.join(output, `L1-decision-${theme}-390.png`), animations: 'disabled' });

    // A routine with no lane yet must not retain stale operation buttons.
    const emptyRun = { ...run, runId: 'example-empty-run', title: 'Validate draft inputs', lanes: {}, routine: { steps: [] } };
    await send({ type: 'routineSnapshot', chatId, run: emptyRun });
    await chat.getByRole('button', { name: 'Inspect Validate draft inputs' }).click();
    await modal.locator('.rtn-inspector-actions > summary').click();
    await modal.getByRole('button', { name: 'Pause routine' }).focus();
    await send({ type: 'routineSnapshot', chatId, run: { ...emptyRun, status: 'done' } });
    assert.equal(await modal.getByRole('button', { name: 'Pause routine' }).count(), 0);
    assert.equal(await modal.locator('.fs-modal-close').evaluate(el => el === document.activeElement), true);
    await modal.locator('.fs-modal-close').click();

    // The real People card uses the same tiers; a blocker is never hidden with optional detail.
    const dot = { id: 'example-dot', name: 'Example Dot', kind: 'agent', vendor: 'openai-dots', unread: 0, agent: { connected: true } };
    const peopleTask = {
      id: 'example-people-task', taskId: 'example-people-task', type: 'task', ts: now,
      title: 'Review the revised layout', prompt: 'Check the narrow sidebar using the attached draft.',
      taskStatus: 'done', taskResult: { summary: 'The header fits without clipping.', tests: 'Checks were run in a mock.', blockers: 'One related proposal still needs your decision.' },
      repo: { syncMode: 'clean' },
      attachments: [{ id: 'example-note', name: 'Layout notes.txt', mime: 'text/plain', size: 128, kind: 'file' }],
      landed: { branch: 'fixture/sidebar-review', worktree: '/example/sidebar-review', diffBase: 'example', changedPaths: ['fixture.css'], overlaps: [{ branch: 'fixture/other-review', paths: ['fixture.css'] }] },
    };
    async function answerPeople() {
      const sent = await page.evaluate(() => {
        const queue = (window as any).sent.filter(msg => msg.type === 'people' && !msg.matrixAnswered);
        queue.forEach(msg => { msg.matrixAnswered = true; });
        return queue;
      });
      for (const msg of sent) {
        const result = msg.action === 'thread' ? { thread: { items: [peopleTask], unread: 0 } } : msg.action === 'load' ? { contacts: [dot], unread: 0, projects: [], bridge: { available: true, running: true } } : {};
        await send({ type: 'peopleResult', action: msg.action, requestId: msg.requestId, ...result });
      }
    }
    await answerPeople();
    const dotButton = page.locator('#peopleDock [data-contact="example-dot"]');
    await dotButton.waitFor();
    await dotButton.click();
    const task = page.locator('#peopleModal [data-msg-id="example-people-task"]');
    for (let i = 0; i < 5; i++) { await answerPeople(); await page.clock.runFor(100); }
    await task.waitFor();
    for (const level of [1, 2, 3, 4, 5]) {
      await send({ type: 'detailLevel', level });
      await page.waitForFunction(t => document.body.dataset.detailLevel === String(t), level);
      assert.equal(await task.locator('.pp-task-blocker').isVisible(), true);
      assert.equal(await task.getByRole('button', { name: 'Inspect diff' }).isVisible(), true);
      assert.equal(await task.locator('.pp-task-update').isVisible(), level > 1);
      assert.equal(await task.locator('.pp-task-input').isVisible(), level > 2);
      assert.equal(await task.locator('.pp-task-atts').isVisible(), level > 2);
      assert.equal(await task.locator('.pp-task-checks').isVisible(), level > 3);
      assert.equal(await task.locator('.pp-job-chips').isVisible(), level > 3);
      assert.equal(await task.locator('.pp-overlap-summary').isVisible(), level < 5);
      assert.equal(await task.locator('.pp-overlap-detail').isVisible(), level === 5);
      assert.ok(await task.evaluate(el => el.scrollWidth <= el.clientWidth + 2), 'no Dot task overflow, L' + level);
      await task.getByRole('button', { name: 'Inspect diff' }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(output, `L${level}-People-${theme}-390.png`), animations: 'disabled' });
    }
    assert.deepEqual(problems, []);
    await page.close();
  }
  await fs.writeFile(path.join(output, 'checks.json'), JSON.stringify({ checks, modes: 'synthetic browser, reduced motion' }, null, 2));
  console.log('Agent detail matrix: 5 levels × 2 themes × 2 viewport widths; keyboard Inspector, gating, host message parity and 10 People card checks passed.');
} finally {
  await browser.close();
}
