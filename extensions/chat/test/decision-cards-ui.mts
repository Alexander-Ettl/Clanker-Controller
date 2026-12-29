// Permission and question cards: the request stays informed, keyboard use works, and a settled card is one row.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = process.env.UI_REVIEW_OUT || '';
if (out) fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 340, height: 900 });
  const send = (data: Record<string, unknown>) => page.evaluate(msg => { window.dispatchEvent(new MessageEvent('message', { data: msg })); }, data);
  const card = (id: string) => page.locator(`[data-action-id="${id}"]`);
  await send({ type: 'userMessage', text: 'Go.' });
  await send({ type: 'routing', agentId: 'claude', modelLabel: 'Claude' });

  await send({ type: 'approval_required', agent: 'codex', actionId: 'read', tool: 'Read', file: 'example/notes.md', description: 'Read the release notes.', canAlwaysAllow: true });
  assert.equal(await card('read').locator('.decision-title').textContent(), 'Let Codex read the release notes?');
  assert.equal(await card('read').locator('.approval-target code').textContent(), 'example/notes.md');
  assert.deepEqual(await card('read').locator('.approval-btn').allTextContents(), ['Allow', 'Allow for session', 'Deny']);
  assert.equal(await card('read').locator('.approval-approve').evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Enter');
  assert.equal(await card('read').getAttribute('open'), null);
  assert.equal(await card('read').locator('.decision-title').textContent(), 'Allowed');
  assert.ok((await card('read').boundingBox())!.height <= 40, 'a settled permission is one row');
  await card('read').locator('summary').click();
  assert.ok(await card('read').locator('.approval-target').isVisible(), 'the row unfolds to what was allowed');
  assert.ok(!(await card('read').locator('.approval-actions').isVisible()));

  // A harmless-looking description never replaces the command that will really run.
  await send({ type: 'approval_required', agent: 'claude', actionId: 'cmd', tool: 'Bash', command: 'rm -rf build', description: 'List the files', canAlwaysAllow: false });
  assert.equal(await card('cmd').locator('.approval-target code').textContent(), 'rm -rf build');
  assert.ok(await card('cmd').locator('.approval-target').isVisible());
  assert.equal(await card('cmd').locator('.decision-title').textContent(), 'Let Claude run this command?');
  assert.equal(await card('cmd').locator('.approval-text').textContent(), 'List the files');
  await page.keyboard.press('Escape');
  assert.match(await card('cmd').locator('.approval-by').textContent() || '', /rm -rf build/);
  assert.equal(await card('cmd').locator('.decision-title').textContent(), 'Denied');

  // Codex asks for wider permissions without naming a command.
  await send({ type: 'approval_required', agent: 'codex', actionId: 'bare', tool: 'bash', command: '', file: '', description: 'Codex wants additional permissions', canAlwaysAllow: true });
  assert.equal(await card('bare').locator('.decision-title').textContent(), 'Codex needs your permission');
  assert.equal(await card('bare').locator('.approval-text').textContent(), 'Codex wants additional permissions');
  await card('bare').locator('.approval-reject').click();

  await send({ type: 'question_required', agent: 'claude', actionId: 'many', questions: [{ header: 'Output', question: 'Which exports do you need?', multiSelect: true, options: [{ label: 'Drawing' }, { label: 'Assembly' }] }] });
  const many = card('many'), submit = many.locator('.question-submit');
  assert.equal(await many.locator('.decision-title').textContent(), 'Which exports do you need?');
  assert.equal(await submit.isDisabled(), true);
  await many.locator('.question-option').nth(0).click();
  await many.locator('.question-option').nth(1).click();
  await many.locator('.question-other').fill('Notes');
  await submit.click();
  assert.equal(await many.locator('.question-answer').textContent(), 'Drawing, Assembly, Notes');
  assert.ok((await many.boundingBox())!.height <= 40, 'a settled question is one row');

  await send({ type: 'question_required', agent: 'claude', actionId: 'set', questions: [{ header: 'View', question: 'Which view?', options: [{ label: 'Front' }] }, { header: 'Size', question: 'Which size?', options: [{ label: 'A3' }] }] });
  const set = card('set');
  assert.equal(await set.locator('.decision-title').textContent(), 'Claude has 2 questions');
  await set.locator('.question-option').first().click();
  assert.equal(await set.locator('.question-progress').textContent(), '1 of 2');
  await set.locator('.approval-reject').click();
  assert.equal(await set.locator('.question-answer').textContent(), 'Skipped');
  await page.evaluate(() => Promise.all([...document.querySelectorAll('.decision-chevron')].flatMap((el) => el.getAnimations().map((a) => a.finished.catch(() => {})))));

  assert.deepEqual(await page.locator('.approval-card, .question-card').evaluateAll(els => els.filter(el => el.scrollWidth > el.clientWidth + 1).length), 0);

  // Deferred question answered in live turn and restored history must never leave an orphaned timestamp row below the question card.
  const { page: page2, problems: problems2 } = await openChat(browser, { width: 680, height: 640, scale: 2 });
  const send2 = (data: Record<string, unknown>) => page2.evaluate(msg => { window.dispatchEvent(new MessageEvent('message', { data: msg })); }, data);
  await send2({ type: 'detailLevel', level: 2 });
  await send2({
    type: 'chatLoaded',
    chat: {
      id: 'deferred-q-no-time',
      modelId: 'gemini-4-neon-high',
      messages: [
        { role: 'user', text: 'Update Ctrl+Enter behavior.', at: '2026-12-29T13:59:00.000Z' },
        {
          role: 'assistant',
          agent: 'gemini',
          modelLabel: 'Gemini Neon High',
          text: '',
          at: '2026-12-29T14:00:00.000Z',
          runTelemetry: {
            startedAt: '2026-12-29T13:59:05.000Z',
            endedAt: '2026-12-29T14:00:00.000Z',
            stopReason: 'completed',
          },
        },
        {
          role: 'tool',
          offset: 0,
          event: {
            type: 'question_required',
            agent: 'gemini',
            deferred: true,
            actionId: 'q-default-ctrl-enter',
            questions: [{
              question: 'What should become the new default when a turn is running?',
              options: [{ label: 'Keep Enter = Queue, and keep Ctrl+Enter / Send Now defaulting to non-interrupting with AI agency (just update the Settings label/copy)' }],
            }],
            settled: {
              tone: 'allowed',
              text: 'Keep Enter = Queue, and keep Ctrl+Enter / Send Now defaulting to non-interrupting with AI agency (just update the Settings label/copy)',
            },
          },
        },
        {
          role: 'user',
          questionAnswer: 'q-default-ctrl-enter',
          text: 'What should become the new default when a turn is running?\nKeep Enter = Queue, and keep Ctrl+Enter / Send Now defaulting to non-interrupting with AI agency (just update the Settings label/copy)',
          at: '2026-12-29T14:00:15.000Z',
        },
        {
          role: 'assistant',
          agent: 'gemini',
          modelLabel: 'Gemini Neon High',
          text: '',
          at: '2026-12-29T14:00:20.000Z',
        },
        {
          role: 'tool',
          offset: 0,
          event: {
            toolId: 'todo-1',
            name: 'update_steps',
            command: 'Update host silent AI redirect flow (1/5)',
            output: '▸ Update host silent AI redirect flow\n○ Update webview inline rendering\n○ Update Settings label and copy\n○ Run unit and UI tests\n○ Rebuild host and webview',
          },
        },
      ],
    },
    running: { agentId: 'gemini', modelLabel: 'Gemini Neon High', startedAt: Date.now() - 5000 },
  });
  await page2.locator('.question-card.resolved').waitFor({ state: 'visible' });
  await page2.locator('.tool-todo').waitFor({ state: 'visible' });
  assert.equal(await page2.locator('.turn > .msg-actions').count(), 0, 'no orphaned timestamp/telemetry row under answered deferred question');

  if (out) {
    const turn = page2.locator('.turn').first();
    const roleBox = (await turn.locator('.msg-role').boundingBox())!;
    const todoBox = (await turn.locator('.tool-todo').boundingBox())!;
    const y = Math.max(0, roleBox.y - 10);
    const height = Math.min(640 - y, (todoBox.y + Math.min(todoBox.height, 92)) - y + 10);
    await page2.screenshot({
      path: path.join(out, 'answered-question-no-time.png'),
      clip: { x: Math.max(0, roleBox.x - 14), y, width: Math.min(680 - Math.max(0, roleBox.x - 14), 660), height },
    });
  }

  // Also check live turn_complete on a deferred question does not emit a bare turn-level timestamp row.
  await send2({ type: 'userMessage', text: 'Next check.' });
  await send2({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini Neon High' });
  await send2({
    type: 'question_required',
    agent: 'gemini',
    deferred: true,
    actionId: 'q-live',
    questions: [{ question: 'Proceed?', options: [{ label: 'Yes' }] }],
  });
  await send2({
    type: 'turn_complete',
    runTelemetry: { startedAt: '2026-12-29T14:01:00.000Z', endedAt: '2026-12-29T14:01:05.000Z', stopReason: 'completed' },
  });
  assert.equal(await page2.locator('.turn:last-child > .msg-actions').count(), 0, 'no premature timestamp row on live deferred question turn_complete');

  assert.deepEqual(problems, []);
  assert.deepEqual(problems2, []);
  console.log('decision cards UI passed');
} finally { await browser.close(); }
