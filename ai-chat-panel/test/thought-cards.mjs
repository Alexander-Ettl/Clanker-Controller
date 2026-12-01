// Thoughts stay open across tool calls so you can read what the model is thinking while tools run.
// When the next thought arrives, the previous thought collapses and the tools between them bundle into "N steps".
// When reply text arrives or the turn ends, all thoughts and their tool bundles collapse together above the answer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const send = (page, data) => page.evaluate((message) => window.dispatchEvent(new MessageEvent('message', { data: message })), data);
const out = process.argv[2] || 'out/ui-review';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
const LONG = 'The register values REG_FINGER and REG_MCU_STATUS before initialization are unexpectedly returning non-zero values, indicating an issue with the initial state or reset. This contradicts the expected behavior in omgrant-ft9201.c, where REG_FINGER should be zero.\n\nThe bench test seems to hang or crash after printing "Reopened! new bg_sd=8.9" but before printing the "Verify tap" message. The code flow suggests a hang in wait_and_capture or a crash within elanpress_pose_graph_match_pose.';
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 560, height: 760 });
    if (theme === 'light') await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    await page.evaluate(() => { document.body.dataset.detailLevel = '4'; }); // this test drives the fold mechanics, which Level 3 hides once a step expires
    await page.clock.resume();
    await send(page, { type: 'userMessage', text: 'Why does the bench hang?' });
    await send(page, { type: 'routing', agentId: 'gemini', modelLabel: 'Gemini' });
    const cards = page.locator('.thought-fold');

    // 1. A thought is open from its first word, renders Markdown, shows the brain icon with no "Thinking" flash,
    //    and has no top-edge mask fading the first line when un-scrolled.
    await send(page, { type: 'thought', text: '**First** I will inspect `REG_FINGER` and `omgrant-ft9201.c`. ', agent: 'gemini' });
    await page.waitForTimeout(150);
    assert.equal(await cards.count(), 1);
    assert.equal(await cards.first().evaluate((el) => el.open), true, 'open at the start');
    assert.equal(await cards.first().locator('.thought-label').isVisible(), false, 'no "Thinking" flash while live');
    assert.equal(await cards.first().locator('.thought-icon svg').isVisible(), true, 'brain icon rendered');
    assert.equal(await cards.first().locator('.thought-body strong').textContent(), 'First', 'Markdown bold renders inside thought');
    assert.ok(await cards.first().locator('.thought-body code').count() >= 1, 'Markdown inline code renders inside thought');
    assert.equal(await cards.first().locator('.thought-body').evaluate((el) => getComputedStyle(el).maskImage), 'none', 'first line is never masked when un-scrolled');
    assert.equal(await page.locator('.msg-pending').count(), 0, 'the pill steps aside while the card is the status');
    await send(page, { type: 'thought', text: LONG, agent: 'gemini' });
    await page.waitForTimeout(150);
    assert.match(await cards.first().locator('.thought-body').textContent(), /Verify tap/);
    if (theme === 'dark') await page.screenshot({ path: `${out}/thought-live-${theme}.png` });

    // 2. Tool usage settles the live shimmer but keeps the thought open so you can still read it.
    await send(page, { type: 'tool_start', toolId: 's1', name: 'bash', command: 'ls', agent: 'gemini' });
    await send(page, { type: 'tool_end', toolId: 's1', output: 'x', agent: 'gemini' });
    await send(page, { type: 'tool_start', toolId: 's2', name: 'read_file', command: 'omgrant-ft9201.c', agent: 'gemini' });
    await send(page, { type: 'tool_end', toolId: 's2', output: 'int reg = 0;', agent: 'gemini' });
    await page.waitForTimeout(250);
    assert.equal(await cards.first().evaluate((el) => el.open), true, 'tool usage does not close the open thought');
    assert.equal(await cards.first().evaluate((el) => el.classList.contains('is-live')), false);
    assert.equal(await cards.first().locator('.thought-label').isVisible(), false, 'settled Thought process label is hidden');

    // 3. A second thought auto-collapses the first and bundles the tools between them into "2 steps".
    await send(page, { type: 'thought', text: 'Now checking the capture loop timeout.', agent: 'gemini' });
    await page.waitForTimeout(550);
    assert.equal(await cards.count(), 2);
    assert.deepEqual(await cards.evaluateAll((els) => els.map((el) => el.open)), [false, true], 'previous thought collapsed, newest stays open');
    assert.match(await cards.first().locator('.thought-preview').textContent(), /^First I will inspect REG_FINGER/);
    const midBundles = page.locator('.work-summary.is-thought-steps');
    assert.equal(await midBundles.count(), 1, 'tools between thoughts bundle into one collapsed summary');
    assert.equal(await midBundles.first().locator('.work-label').textContent(), '2 steps');
    assert.equal(await midBundles.first().evaluate((el) => el.open), false);

    // Clicking the bundled "2 steps" expands the hidden tools again.
    await midBundles.first().locator('> summary').click();
    assert.equal(await midBundles.first().evaluate((el) => el.open), true);
    assert.equal(await midBundles.first().locator('.tool-card').count(), 2);
    await midBundles.first().locator('> summary').click();
    assert.equal(await midBundles.first().evaluate((el) => el.open), false);

    // 4. Update Steps sits in the same bucket as thoughts: opens uncollapsed with non-code checklist UI,
    // closes the previous thought, bundles prior tools, stays open across its own tools, and auto-collapses when the next thought arrives.
    for (const i of [1, 2, 3]) {
      await send(page, { type: 'tool_start', toolId: `b${i}`, name: 'bash', command: `echo ${i}`, agent: 'gemini' });
      await send(page, { type: 'tool_end', toolId: `b${i}`, output: String(i), agent: 'gemini' });
    }
    await send(page, { type: 'tool_start', toolId: 'plan1', name: 'update_steps', command: 'Refine nested thought-step styles (2/4)', agent: 'gemini' });
    await send(page, { type: 'tool_end', toolId: 'plan1', output: '✓ Update thought and tool bundling logic\n▸ Refine nested thought-step styles\n○ Update and add UI verification tests\n○ Verify tests and inspect screenshots', agent: 'gemini' });
    await send(page, { type: 'tool_start', toolId: 'p1', name: 'edit_file', command: 'ai-chat-panel/media/style.css', agent: 'gemini' });
    await send(page, { type: 'tool_end', toolId: 'p1', output: 'updated', agent: 'gemini' });
    await page.waitForTimeout(550);
    const todoCard = page.locator('.tool-card.tool-todo').first();
    assert.equal(await todoCard.evaluate((el) => el.open), true, 'Update Steps stays uncollapsed across tool calls');
    assert.deepEqual(await cards.evaluateAll((els) => els.map((el) => el.open)), [false, false], 'Update Steps collapsed the prior thought');
    assert.equal(await todoCard.locator('.todo-step').count(), 4);
    assert.equal(await todoCard.locator('.todo-step.is-done').count(), 1);
    assert.equal(await todoCard.locator('.todo-step.is-active').count(), 1);
    assert.equal(await todoCard.locator('.todo-step.is-pending').count(), 2);
    assert.equal(await todoCard.locator('.todo-step-dot').count(), 4, 'each step renders a simple dot');
    assert.equal(await todoCard.locator('.todo-step-num').count(), 0, 'no step numbers');
    assert.equal(await todoCard.locator('> summary').isVisible(), false, 'open checklist hides redundant top icon and header title');
    const bodyFont = await todoCard.locator('.todo-steps').evaluate((el) => getComputedStyle(el).fontFamily);
    const monoFont = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim());
    assert.notEqual(bodyFont, monoFont, 'Update Steps uses proportional UI font, not monospace code font');
    assert.equal(await todoCard.locator('.tool-name').isVisible(), false, 'Update Steps prefix label is hidden when step text is present');
    await page.screenshot({ path: `${out}/thought-update-steps-${theme}.png` });

    // A third thought does NOT collapse the latest Update Steps checklist; it only bundles trailing tool steps.
    await send(page, { type: 'thought', text: 'Applying the reset fix and verifying.', agent: 'gemini' });
    await send(page, { type: 'tool_start', toolId: 'c1', name: 'bash', command: 'make test', agent: 'gemini' });
    await send(page, { type: 'tool_end', toolId: 'c1', output: 'ok', agent: 'gemini' });
    await page.waitForTimeout(550);
    assert.equal(await todoCard.evaluate((el) => el.open), true, 'a new thought never collapses Update Steps');
    assert.deepEqual(await cards.evaluateAll((els) => els.map((el) => el.open)), [false, false, true], 'only the latest thought stays open across tools');
    assert.deepEqual(await page.locator('.work-summary.is-thought-steps > summary .work-label').allTextContents(), ['2 steps', '3 steps', '1 step']);
    await page.screenshot({ path: `${out}/thought-midturn-${theme}.png` });

    // A newer Update Steps supersedes and collapses the earlier checklist, while staying open itself across another thought & tool.
    await send(page, { type: 'tool_start', toolId: 'plan2', name: 'update_steps', command: 'Verify rendered screens in Chromium (4/4)', agent: 'gemini' });
    await send(page, { type: 'tool_end', toolId: 'plan2', output: '✓ Update thought and tool bundling logic\n✓ Refine nested thought-step styles\n✓ Update and add UI verification tests\n▸ Verify rendered screens in Chromium', agent: 'gemini' });
    await send(page, { type: 'thought', text: 'Running final verification pass.', agent: 'gemini' });
    await send(page, { type: 'tool_start', toolId: 'c2', name: 'bash', command: 'npm run check', agent: 'gemini' });
    await send(page, { type: 'tool_end', toolId: 'c2', output: 'ok', agent: 'gemini' });
    await page.waitForTimeout(550);
    const finalTodo = page.locator('.tool-card.tool-todo').last();
    assert.equal(await todoCard.evaluate((el) => el.open), false, 'a newer Update Steps collapses the superseded checklist');
    assert.equal(await finalTodo.evaluate((el) => el.open), true, 'the latest Update Steps stays open even after a thinking step and tool');
    if (theme === 'dark') {
      const turnBox = await page.locator('.turn').last().boundingBox();
      await page.screenshot({
        path: `${out}/update-steps-live-crop.png`,
        clip: { x: 0, y: Math.max(0, Math.floor(turnBox.y - 4)), width: 560, height: Math.min(760, Math.ceil(turnBox.height + 16)) },
      });
    }

    // 5. Final reply text collapses thoughts & earlier steps, while keeping the final Update Steps visible and open above the answer.
    await send(page, { type: 'delta', text: 'The hang happens because REG_FINGER is read before reset completes.', model: 'gemini', agent: 'gemini' });
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.thought-fold[open]').count(), 0, 'all thoughts collapse when the final answer arrives');
    assert.equal(await page.locator('.turn > .tool-todo').count(), 1, 'final Update Steps remains directly visible outside collapsed summaries');
    assert.equal(await page.locator('.turn > .tool-todo').evaluate((el) => el.open), true, 'final Update Steps remains open when the final answer arrives');
    const outerSummaries = page.locator('.turn > .work-summary:not(.is-empty)');
    assert.equal(await outerSummaries.count(), 2, 'steps before and after the final Update Steps fold into collapsed summaries');
    assert.equal(await outerSummaries.first().evaluate((el) => el.open), false);

    // Expanding the first outer summary shows the superseded thoughts, earlier Update Steps, and bundled tools inside.
    await outerSummaries.first().locator('> summary').click();
    assert.equal(await outerSummaries.first().locator('> .work-steps > .thought-fold').count(), 3);
    assert.equal(await outerSummaries.first().locator('> .work-steps > .tool-todo').count(), 1);
    const first = outerSummaries.first().locator('.thought-fold').first();
    await first.locator('summary').click();
    await page.waitForTimeout(250);
    assert.equal(await first.evaluate((el) => el.open), true);
    assert.match(await first.locator('.thought-body').textContent(), /inspect REG_FINGER/);

    // The visible final Update Steps can still be collapsed manually via its corner chevron or checklist body and re-opened.
    const visibleFinalTodo = page.locator('.turn > .tool-todo').first();
    assert.equal(await visibleFinalTodo.locator('> .todo-close').isVisible(), true, 'subtle corner chevron is available when checklist is open');
    await visibleFinalTodo.locator('> .todo-close').click();
    await page.waitForTimeout(480);
    assert.equal(await visibleFinalTodo.evaluate((el) => el.open), false, 'clicking corner chevron collapses Update Steps');
    await visibleFinalTodo.locator('> summary').click();
    assert.equal(await visibleFinalTodo.evaluate((el) => el.open), true);
    await visibleFinalTodo.locator('.todo-steps').click();
    await page.waitForTimeout(480);
    assert.equal(await visibleFinalTodo.evaluate((el) => el.open), false, 'clicking open checklist body also collapses Update Steps');
    await visibleFinalTodo.locator('> summary').click();
    assert.equal(await visibleFinalTodo.evaluate((el) => el.open), true);

    await page.screenshot({ path: `${out}/thought-after-${theme}.png` });

    // 6. The end of the turn closes a thought that was still open, while keeping the final Update Steps open.
    await send(page, { type: 'thought', text: 'Still thinking when it ends.', agent: 'gemini' });
    await send(page, { type: 'thought', text: '   ', agent: 'gemini' });
    assert.equal(await page.locator('.thought-fold.is-live').count(), 1);
    await send(page, { type: 'turn_complete', agent: 'gemini' });
    await page.waitForTimeout(400);
    assert.equal(await page.locator('.thought-fold.is-live').count(), 0);
    assert.equal(await page.locator('.thought-fold[open]').evaluateAll((els) => els.filter((el) => el.querySelector('.thought-body').textContent.includes('Still thinking')).length), 0);
    assert.equal(await visibleFinalTodo.evaluate((el) => el.open), true, 'turn_complete keeps the final Update Steps open');
    if (theme === 'dark') {
      await page.evaluate(() => document.body.setAttribute('data-detail-level', '2'));
      await page.waitForTimeout(120);
      assert.equal(await visibleFinalTodo.isVisible(), true, 'final Update Steps stays visible at Detail Level 2');
      const doneTurnBox = await page.locator('.turn').last().boundingBox();
      await page.screenshot({
        path: `${out}/update-steps-done-crop.png`,
        clip: { x: 0, y: Math.max(0, Math.floor(doneTurnBox.y - 4)), width: 560, height: Math.min(760, Math.ceil(doneTurnBox.height + 16)) },
      });
    }
    assert.deepEqual(problems, []);
    await page.context().close();
  }
  console.log('thought-cards ok');
} finally { await browser.close(); }
