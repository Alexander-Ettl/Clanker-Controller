// Permission and question cards: the request stays informed, keyboard use works, and a settled card is one row.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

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

  assert.deepEqual(await page.locator('.approval-card, .question-card').evaluateAll(els => els.filter(el => el.scrollWidth > el.clientWidth + 1).length), 0);
  assert.deepEqual(problems, []);
  console.log('decision cards UI passed');
} finally { await browser.close(); }
