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
        assert.ok(await solo.locator('.ia-single-model').isVisible(), 'full solo identity');
        assert.ok(await council.locator('.ia-swarm-body').isVisible(), 'reviewers retained');
        assert.ok(await council.locator('.ia-col-model').first().isVisible(), 'model visible');
        if (level < 3) {
          const [text, card] = await Promise.all([chat.locator('.msg-assistant .msg-text, .msg-assistant p').first().boundingBox(), council.locator('.ia-col-btn').first().boundingBox()]);
          assert.ok(Math.abs(text!.x - card!.x) < 1.5, `the cards line up with the text (${text!.x} and ${card!.x})`);
          assert.equal(await council.evaluate((el) => getComputedStyle(el).borderTopWidth), '0px', 'no frame around the cards');
        }
        assert.ok(await routine.locator('.rtn-parallel-stage').isVisible());
        assert.ok(await routine.locator('.rtn-lane-model').first().isVisible());
        assert.ok(await routine.locator('.rtn-lane-state').first().isVisible());
        assert.equal(await routine.locator('.rtn-manifold').first().isVisible(), level >= 3);
        assert.equal(await council.locator('.ia-manifold.is-fork').isVisible(), level >= 3);
        assert.equal(await council.locator('.ia-manifold.is-converge').isVisible(), level >= 3);
        assert.ok(await routine.locator('[data-kind="turn"]').isVisible());
        assert.ok(await routine.locator('.rtn-step-model').isVisible());
        assert.ok(await result.locator('.dots-worktree-branch').isVisible());
        assert.equal(await chat.getByText('Report back', { exact: true }).count(), 0);
        assert.equal(await result.locator('button').count(), 0, 'single primary link, no inner action pills');
        assert.equal(await chat.locator('.rtn-inspector-buttons,.rtn-ghost-btn.rtn-inspect').count(), 0);
        assert.ok(await chat.evaluate(el => el.scrollWidth <= el.clientWidth + 2), 'no transcript overflow at ' + width + ' px, L' + level);
        if ([1,3].includes(level)) {
          await council.screenshot({ path:path.join(output, 'council-' + theme + '-L' + level + (width === 390 ? '' : '-900') + '.png'), animations:'disabled' });
          await routine.locator('.rtn-parallel-stage').first().screenshot({ path:path.join(output, 'lanes-' + theme + '-L' + level + (width === 390 ? '' : '-900') + '.png'), animations:'disabled' });
        }
        await chat.evaluate(el => { el.scrollTop = el.scrollHeight; });
        await page.screenshot({ path: path.join(output, `L${level}-${theme}-${width}.png`), animations: 'disabled' });
        checks.push({ level, width, theme });
      }
    }

    const menu = page.getByRole('menu');
    const lane = routine.locator('.rtn-lane-trigger').first();
    const open = routine.getByRole('button', { name: /Inspect Sidebar verification/ });
    await send({ type: 'detailLevel', level: 1 });
    await result.focus(); await page.keyboard.press('Shift+F10');
    assert.ok(await menu.getByRole('menuitem', { name: 'Apply changes' }).isVisible());
    await page.keyboard.press('Escape');
    assert.ok(await result.evaluate(el => el === document.activeElement));
    await result.press('Enter');
    assert.ok(await page.evaluate(() => (window as any).sent.some(msg => msg.type === 'gitTreeAction' && msg.action === 'diffWorktree')));
    assert.equal(await page.evaluate(() => (window as any).sent.some(msg => msg.type === 'gitTreeAction' && ['applyDot','merge'].includes(msg.action))), false);
    await open.click();
    const modal = page.locator('#agentsModal');
    await modal.waitFor();
    assert.equal(await modal.getByRole('button', { name: 'Pause routine' }).count(), 0);
    const anchor = modal.locator('.agents-title').first();
    const show = async () => { await anchor.focus(); await page.keyboard.press('Shift+F10'); await menu.waitFor(); };
    await show();
    for (const action of ['Open chat', 'Inspect diff', 'Steer lane', 'Pass context', 'Pause routine', 'Cancel routine', 'Supervise']) {
      assert.ok(await menu.getByRole('menuitem', { name: action, exact: true }).isVisible(), action);
    }
    await menu.getByRole('menuitem', { name: 'Steer lane' }).click();
    await modal.getByRole('textbox', { name: 'Steering instruction' }).waitFor();
    await page.keyboard.press('Escape');
    assert.ok(await modal.isVisible());
    assert.ok(await anchor.evaluate(el => el === document.activeElement));
    await show(); await menu.getByRole('menuitem', { name: 'Pause routine' }).click();
    assert.ok(await page.evaluate(() => (window as any).sent.some(msg => msg.type === 'routineAction' && msg.action === 'pause' && msg.runId === 'example-routine')));
    for (const [status, label] of [['paused', 'Paused'], ['pending', 'Pending'], ['queued', 'Queued']]) {
      await send({ type: 'routineSnapshot', chatId, run: { ...run, status: 'paused', lanes: { ...run.lanes, spacing: { ...run.lanes.spacing, status } } } });
      await modal.locator('.agents-status.is-' + status).waitFor();
      assert.match(await modal.locator('.agents-status').innerText(), new RegExp('^' + label + ' · '));
      assert.equal(await modal.locator('.fs-modal-count').innerText(), '1 running · 2 waiting · 3 done');
      assert.equal(await modal.locator('.agents-log').getByText('Thinking', { exact: true }).count(), 0);
      await show(); assert.ok(await menu.getByRole('menuitem', { name: 'Resume routine' }).isVisible()); await page.keyboard.press('Escape');
    }
    await modal.locator('.fs-modal-close').click();
    await lane.click({ button: 'right' }); assert.ok(await menu.getByRole('menuitem', { name: 'Resume routine' }).isVisible());
    await page.keyboard.press('Escape');
    // Use real host snapshots and the real control positions, not a staged animation.
    await send({ type: 'detailLevel', level: 3 });
    let reference: number[] | undefined;
    for (const [i, state] of ['running', 'paused', 'running', 'done'].entries()) {
      await send({type: 'routineSnapshot', chatId, run: {...run, status: state, lanes: {...run.lanes, spacing: {...run.lanes.spacing, status: state}}}});
      await page.clock.runFor(250);
      const positions = await routine.evaluate(el => {
        const box = el.getBoundingClientRect();
        return Array.from(el.querySelectorAll('.rtn-title,.rtn-lane-trigger')).flatMap(a => {
          const r = a.getBoundingClientRect(); return [r.x - box.x, r.y - box.y];
        });
      });
      if (!reference) reference = positions;
      assert.equal(positions.length, 6);
      assert.ok(positions.every((p,j) => Math.abs(p - reference![j]) <= 1), 'stationary title and lane targets: ' + JSON.stringify({state, positions, reference}));
      await routine.screenshot({path: path.join(output, 'state-' + theme + '-' + i + '.png'), animations:'disabled'});
    }
    for (const steps of [[serial], [{id:'single', kind:'split', lanes:[laneA]}, serial]]) {
      await send({type: 'routineSnapshot', chatId, run: {...run, routine:{steps}}});
      await page.clock.runFor(160);
      assert.equal(await routine.locator('.rtn-manifold').count(), 0, 'no invented fork or return');
      assert.equal(await routine.locator('.rtn-lane-spine:visible').count(), 0);
    }
    await send({ type: 'routineSnapshot', chatId, run: { ...run, status: 'awaiting_gate_trust', routine: { steps: [...run.routine.steps, { id: 'check', kind: 'gate', commands: ['npm run check'] }] } } });
    await page.clock.runFor(100);
    assert.ok(await routine.getByText('Needs you', { exact: true }).isVisible());
    assert.ok(await routine.getByRole('button', { name: /approve|allow/i }).first().isVisible());
    await routine.screenshot({path: path.join(output, 'gate-' + theme + '.png'), animations:'disabled'});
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
      assert.equal(await task.getByRole('button', { name: 'Inspect diff' }).count(), 0);
      for (const sel of ['.pp-task-update','.pp-task-input','.pp-task-atts','.pp-task-checks','.pp-job-chips','.pp-overlap-detail']) assert.ok(await task.locator(sel).isVisible(), sel);
      assert.equal(await task.locator('.pp-overlap-summary').isVisible(), true);
      assert.ok(await task.evaluate(el => el.scrollWidth <= el.clientWidth + 2), 'no Dot task overflow, L' + level);
      const title = task.locator('[data-review-title]');
      await title.scrollIntoViewIfNeeded();
      if (level === 1) {
        const card = task.locator('.pp-job-card');
        await card.screenshot({ path: path.join(output, 'handoff-' + theme + '-390.png'), animations:'disabled' });
        await title.focus(); await page.keyboard.press('Shift+F10');
        assert.ok(await menu.getByRole('menuitem',{name:'Open changes'}).isVisible());
        assert.ok(await menu.getByRole('menuitem',{name:'Apply changes'}).isVisible());
        await page.keyboard.press('Escape');
        await title.click();
        assert.ok(await page.evaluate(() => (window as any).sent.some(msg => msg.type === 'gitTreeAction' && msg.action === 'diffWorktree' && msg.contactId === 'example-dot')));
      }
    }
    assert.deepEqual(problems, []);
    await page.close();
  }
  await fs.writeFile(path.join(output, 'checks.json'), JSON.stringify({ checks, modes: 'synthetic browser, reduced motion' }, null, 2));
  console.log('Agent detail matrix: 5 levels × 2 themes × 2 viewport widths; keyboard Inspector, gating, host message parity and 10 People card checks passed.');
} finally {
  await browser.close();
}
