import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve(process.env.STATUS_WORDS_OUT || 'out/ui-status-words');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    const { page, problems } = await openChat(browser, { width: 720, height: 640 });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
        document.documentElement.style.setProperty('--vscode-editor-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-sideBar-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-editor-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-descriptionForeground', '#666666');
      });
    }
    const now = await page.evaluate(() => Date.now());
    await send({
      type: 'chatLoaded',
      chat: { id: 'status-words-demo', modelId: 'gemini-4-neon-high', messages: [{ role: 'user', text: 'Refactor the parser and check all edge cases.' }] },
      running: { agentId: 'gemini', startedAt: now - 25_000 },
    });
    await page.clock.runFor(100);
    const pill = page.locator('.msg-pending');
    await pill.waitFor({ state: 'visible' });

    // Accessibility: no nested role="status", decorative label hidden from AT, single live region stays stable.
    const a11y = await pill.evaluate((el) => ({
      outerRole: el.getAttribute('role'),
      nestedStatusCount: el.querySelectorAll('[role="status"]').length,
      labelHidden: el.querySelector('.pending-label')?.getAttribute('aria-hidden'),
      labelText: el.querySelector('.pending-label')?.textContent,
      liveText: el.querySelector('.pending-live')?.textContent,
    }));
    assert.equal(a11y.outerRole, null, '.msg-pending must not wrap a nested role=status');
    assert.equal(a11y.nestedStatusCount, 1, 'exactly one live status node inside .msg-pending');
    assert.equal(a11y.labelHidden, 'true', 'decorative rotating label is aria-hidden');
    assert.notEqual(a11y.labelText, 'Thinking', `25s idle turn should show mid-phase workshop phrase, got "${a11y.labelText}"`);
    assert.equal(a11y.liveText, 'Thinking', 'cosmetic phrase must not spam live region');

    const pillBox = await pill.boundingBox();
    await page.screenshot({
      path: path.join(outDir, `pill-mid-${theme}.png`),
      clip: { x: Math.max(0, pillBox.x - 12), y: Math.max(0, pillBox.y - 10), width: Math.min(720, pillBox.width + 24), height: pillBox.height + 20 },
    });

    // Honest state: thought stream hides the pill while the live thought block is shown,
    // then streaming text folds the thought and brings the pill back with "Working".
    await send({ type: 'thought', text: 'Inspecting parser tokens.' });
    await page.clock.runFor(200);
    assert.equal(await pill.count(), 0, 'pill hides while live thought block is open');

    await send({ type: 'delta', text: 'Here is the updated parser:', model: 'gemini' });
    await page.clock.runFor(1100);
    await pill.waitFor({ state: 'visible' });
    assert.equal(await pill.locator('.pending-label').textContent(), 'Working');
    assert.equal(await pill.locator('.pending-live').textContent(), 'Working');

    // Fact always wins: active shell command after 2s -> Running command.
    await send({ type: 'tool_start', toolId: 't-sh', name: 'run_command', command: 'npm test', startedAt: (await page.evaluate(() => Date.now())) - 3000 });
    await page.clock.runFor(1100);
    assert.equal(await pill.locator('.pending-label').textContent(), 'Running command');
    assert.equal(await pill.locator('.pending-live').textContent(), 'Running command');

    // Tool finishes -> Reading results (0-3.5s), then Planning next step (3.5-12s).
    await send({ type: 'tool_end', toolId: 't-sh', output: 'ok' });
    await page.clock.runFor(2600);
    assert.equal(await pill.locator('.pending-label').textContent(), 'Reading results');
    assert.equal(await pill.locator('.pending-live').textContent(), 'Reading results');
    await page.clock.runFor(2000);
    assert.equal(await pill.locator('.pending-label').textContent(), 'Planning next step');
    assert.equal(await pill.locator('.pending-live').textContent(), 'Planning next step');

    // Switching statusWording to silly / unhinged / plain updates live immediately while keeping calm AT announcements.
    await send({ type: 'statusWording', mode: 'silly' });
    const sillyLabel = await pill.locator('.pending-label').textContent();
    assert.ok(sillyLabel && sillyLabel !== 'Planning next step', `silly mode shows fun phrase, got "${sillyLabel}"`);
    assert.equal(await pill.locator('.pending-live').textContent(), 'Planning next step');

    await send({ type: 'statusWording', mode: 'unhinged' });
    const unhingedLabel = await pill.locator('.pending-label').textContent();
    assert.ok(unhingedLabel && unhingedLabel !== 'Planning next step', `unhinged mode shows fun phrase, got "${unhingedLabel}"`);
    assert.equal(await pill.locator('.pending-live').textContent(), 'Planning next step');
    if (theme === 'dark') {
      const unhingedBox = await pill.boundingBox();
      await page.screenshot({
        path: path.join(outDir, 'pill-unhinged-dark.png'),
        clip: { x: Math.max(0, unhingedBox.x - 12), y: Math.max(0, unhingedBox.y - 10), width: Math.min(720, unhingedBox.width + 24), height: unhingedBox.height + 20 },
      });
    }

    await send({ type: 'statusWording', mode: 'plain' });
    const plainLabel = await pill.locator('.pending-label').textContent();
    assert.ok(['Working', 'Thinking', 'Busy', 'Active', 'Running', 'Processing', 'In progress', 'On it', 'Still working', 'Handling it'].includes(plainLabel), `plain mode shows neutral word, got "${plainLabel}"`);
    await send({ type: 'statusWording', mode: 'expressive' });

    // Continuity regression: adding new steps must never detach/re-insert .msg-pending,
    // replay .is-entering, or reset the orb spinner clock.
    await page.evaluate(() => {
      window.__pillMutations = { removed: 0, added: 0 };
      const pillEl = document.querySelector('.msg-pending');
      window.__pillRef = pillEl;
      window.__pillObs = new MutationObserver((records) => {
        for (const r of records) {
          for (const n of r.removedNodes) if (n === pillEl) window.__pillMutations.removed += 1;
          for (const n of r.addedNodes) if (n === pillEl) window.__pillMutations.added += 1;
        }
      });
      window.__pillObs.observe(document.getElementById('transcript'), { childList: true, subtree: true });
    });

    await send({ type: 'tool_start', toolId: 't-step-1', name: 'read_file', command: 'extensions/chat/media/main.js' });
    await page.clock.runFor(200);
    await send({ type: 'tool_end', toolId: 't-step-1', output: 'ok' });
    await page.clock.runFor(200);
    await send({ type: 'tool_start', toolId: 't-step-2', name: 'grep', command: 'syncPending' });
    await page.clock.runFor(200);
    await send({ type: 'tool_end', toolId: 't-step-2', output: '3 matches' });
    await page.clock.runFor(200);
    await send({ type: 'notice', text: 'Reusing cached index' });
    await page.clock.runFor(250);

    const stepStability = await page.evaluate(() => {
      window.__pillObs?.disconnect();
      const pillEl = document.querySelector('.msg-pending');
      const anims = pillEl
        ? pillEl.getAnimations({ subtree: true })
          .filter((a) => a.animationName?.startsWith('pending-') && a.animationName !== 'pending-in' && a.animationName !== 'pending-label-swap')
          .map((a) => ({ name: a.animationName, startTime: a.startTime, currentTime: a.currentTime }))
        : [];
      return {
        sameNode: pillEl === window.__pillRef,
        isLast: Boolean(pillEl && pillEl.parentElement?.lastElementChild === pillEl),
        isEntering: Boolean(pillEl?.classList.contains('is-entering')),
        mutations: window.__pillMutations,
        anims,
      };
    });
    assert.equal(stepStability.sameNode, true, 'pill node must remain the exact same DOM node');
    assert.equal(stepStability.isLast, true, 'pill must stay at the end of the turn');
    assert.equal(stepStability.isEntering, false, 'pill must not replay entrance animation on new steps');
    assert.deepEqual(stepStability.mutations, { removed: 0, added: 0 }, 'adding steps must never detach or re-insert .msg-pending');
    const spinAnim = stepStability.anims.find((a) => a.name === 'pending-spin');
    assert.ok(spinAnim, 'pending-spin animation should be active');
    assert.equal(spinAnim.startTime, 0, 'pending-spin must stay pinned to document timeline origin (startTime=0)');

    // Hidden thoughts (detail level 1) must never hide the pill while reasoning streams.
    await send({ type: 'detailLevel', level: 1 });
    await send({ type: 'thought', text: 'Checking detail level fallback.' });
    await page.clock.runFor(200);
    assert.equal(await pill.count(), 1, 'pill stays visible when thought block is hidden by detail level');
    await send({ type: 'tool_start', toolId: 't-step-3', name: 'edit_file', command: 'extensions/chat/media/main.js' });
    await send({ type: 'tool_end', toolId: 't-step-3', output: 'edited' });
    await send({ type: 'detailLevel', level: 3 });
    await page.clock.runFor(200);
    assert.equal(await pill.evaluate((el) => el.classList.contains('is-entering')), false, 'pill must not flicker back in with .is-entering mid-turn');

    // Settings > Appearance exposes escalating Plain / Expressive / Silly / Unhinged slider and posts setStatusWording.
    await send({ type: 'openSettings', tab: 'look' });
    const row = page.locator('[data-role="statusWordingRow"]');
    await row.waitFor({ state: 'visible' });
    await row.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));

    // Preview pill is intentionally removed from Settings.
    assert.equal(await row.locator('[data-role="statusWordingPreview"]').count(), 0, 'preview pill must not be rendered');

    // Drag/step slider through all 5 stops and capture escalating progression on dark & light.
    for (const [idx, mode] of [[0, 'plain'], [1, 'emote'], [2, 'expressive'], [3, 'silly'], [4, 'unhinged']]) {
      await row.locator(`[data-status-wording="${mode}"]`).click();
      await page.clock.runFor(220);
      assert.equal(await row.getAttribute('data-level'), String(idx));
      assert.equal(await row.locator('[data-role="statusWordingRange"]').inputValue(), String(idx));
      assert.deepEqual(
        await page.evaluate(() => window.sent.findLast((m) => m.type === 'setStatusWording')),
        { type: 'setStatusWording', mode },
      );
      if (theme === 'dark' || mode === 'unhinged') {
        await row.screenshot({ path: path.join(outDir, `slider-${mode}-${theme}.png`), animations: 'disabled' });
      }
    }

    await row.locator('[data-status-wording="silly"]').click();
    assert.deepEqual(
      await page.evaluate(() => window.sent.findLast((m) => m.type === 'setStatusWording')),
      { type: 'setStatusWording', mode: 'silly' },
    );
    await row.locator('[data-status-wording="plain"]').click();
    assert.deepEqual(
      await page.evaluate(() => window.sent.findLast((m) => m.type === 'setStatusWording')),
      { type: 'setStatusWording', mode: 'plain' },
    );

    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('status-words-ui ok');
} finally {
  await browser.close();
}
