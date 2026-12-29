import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve(process.env.BG_STEER_OUT || 'out/ui-review/background-steer');
fs.mkdirSync(outDir, { recursive: true });

async function applyTheme(page: any, theme: 'dark' | 'light') {
  if (theme !== 'light') return;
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

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 660, height: 640 });
    const send = (data: any) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const clearSent = () => page.evaluate(() => { (window as any).sent.length = 0; });
    const getSent = () => page.evaluate(() => [...(window as any).sent]);
    await applyTheme(page, theme);

    await send({
      type: 'chatLoaded',
      chat: {
        id: `bg-steer-${theme}`,
        modelId: 'claude-opus-4-6-high',
        messages: [
          { role: 'user', text: 'Run the full Rust workspace release build and test suite.' },
        ],
      },
    });
    await page.clock.runFor(100);

    await send({ type: 'routing', agentId: 'claude', modelLabel: 'Claude Opus 4.6 High' });
    await send({
      type: 'tool_start',
      toolId: 'toolu_bash_long',
      name: 'Bash',
      command: 'cargo test --workspace --release --manifest-path core/Cargo.toml',
      startedAt: Date.now() - 612_000,
    });
    await page.clock.runFor(120);

    // 1. Detail Level 3: inline Background button must be HIDDEN, right-click menu must show "Move to background".
    await send({ type: 'detailLevel', level: 3 });
    await page.clock.runFor(80);
    const toolCard = page.locator('.tool-card[data-tool-id="toolu_bash_long"]');
    await toolCard.waitFor({ state: 'visible' });
    const bgBtn = toolCard.locator('.tool-bg-btn');
    assert.equal(await bgBtn.isVisible(), false, 'Level 3 hides inline Background button');

    await toolCard.locator('> summary').click({ button: 'right' });
    await page.clock.runFor(100);
    const ctxMenu = page.locator('.image-context-menu').first();
    await ctxMenu.waitFor({ state: 'visible' });
    const bgMenuItem = ctxMenu.locator('[data-action="background-task"]');
    await bgMenuItem.waitFor({ state: 'visible' });
    assert.match(await bgMenuItem.textContent() || '', /Move to background/i);

    if (theme === 'dark') {
      const cardBox = await toolCard.boundingBox();
      const menuBox = await ctxMenu.boundingBox();
      assert.ok(cardBox && menuBox);
      const y = Math.max(0, Math.min(cardBox.y, menuBox.y) - 10);
      const h = Math.min(640 - y, Math.max(cardBox.y + cardBox.height, menuBox.y + menuBox.height) - y + 14);
      await page.screenshot({ path: path.join(outDir, 'level3-context-menu-dark.png'), clip: { x: 14, y, width: 632, height: h } });
    }
    await page.keyboard.press('Escape');
    await page.clock.runFor(60);

    await send({ type: 'detailLevel', level: 4 });
    await page.clock.runFor(100);
    assert.equal(await bgBtn.isVisible(), true, 'Level 4 shows inline Background button');

    await clearSent();
    const input = page.locator('#promptInput');
    await input.fill('Hey, is it normal that this release build takes 10 minutes?');
    await input.press('Control+Enter');
    await page.clock.runFor(100);
    let sent = await getSent();
    const steerMsg = sent.find((m: any) => m.type === 'steerWithoutInterrupt');
    assert.ok(steerMsg, 'Ctrl+Enter sends steerWithoutInterrupt by default');
    assert.equal(sent.some((m: any) => m.type === 'stop'), false, 'Ctrl+Enter must NOT stop the active turn');
    assert.equal(await toolCard.evaluate((el: Element) => el.classList.contains('is-running')), true, 'Running tool card stays running');

    await send({
      type: 'sideExchangeStart',
      id: 'sx-1',
      prompt: 'Hey, is it normal that this release build takes 10 minutes?',
      mode: 'side_question',
      modelLabel: 'Claude Opus 4.6 High',
    });
    await send({
      type: 'sideExchangeUpdate',
      id: 'sx-1',
      status: 'done',
      answer: 'Yes — a cold `--release` build across all 5 crates with LTO normally takes 8–12 minutes. The build is still running undisturbed above.',
      modelLabel: 'Claude Opus 4.6 High',
    });
    await page.clock.runFor(100);

    const sideCard = page.locator('.side-exchange[data-exchange-id="sx-1"]');
    await sideCard.waitFor({ state: 'visible' });
    assert.match(await sideCard.textContent() || '', /8–12 minutes/);
    // Your mid-task message is a normal bubble: tail, right aligned, room on the left, and still inside the running turn.
    const look = await sideCard.evaluate((card: HTMLElement) => {
      const turn = card.parentElement!;
      const box = (el: Element) => el.getBoundingClientRect();
      const mine = box(card.querySelector('.msg-group-user')!);
      return {
        tail: card.querySelector('.msg-group-user')!.classList.contains('has-shape'),
        gapLeft: mine.left - box(card).left, offRight: Math.abs(mine.right - box(card).right),
        note: card.querySelector('.side-exchange-note')!.textContent,
        names: turn.querySelectorAll('.msg-role').length, inTurn: turn.querySelector('.tool-card.is-running') !== null,
      };
    });
    assert.equal(look.tail, true);
    assert.ok(look.gapLeft > 60 && look.offRight < 1, JSON.stringify(look));
    assert.equal(look.note, 'Answered without interrupting');
    assert.ok(look.names <= 1 && look.inTurn, 'no second model name, same task');

    const cardBox = await toolCard.boundingBox();
    const sideBox = await sideCard.boundingBox();
    assert.ok(cardBox && sideBox);
    const cropY = Math.max(0, cardBox.y - 12);
    const cropH = Math.min(640 - cropY, (sideBox.y + sideBox.height) - cropY + 14);
    await page.screenshot({
      path: path.join(outDir, `level4-bg-and-side-reply-${theme}.png`),
      clip: { x: 14, y: cropY, width: 632, height: cropH },
    });

    await clearSent();
    await bgBtn.click();
    await page.clock.runFor(80);
    sent = await getSent();
    const bgPosted = sent.find((m: any) => m.type === 'backgroundShellTool');
    assert.ok(bgPosted, 'Clicking Background button posts backgroundShellTool');
    assert.equal(bgPosted.toolId, 'toolu_bash_long');

    await send({ type: 'taskBackgrounded', toolId: 'toolu_bash_long', native: true, ok: true });
    await page.clock.runFor(80);
    assert.equal(await toolCard.locator('.tool-bg-badge').isVisible(), true, 'Backgrounded badge appears after ack');
    assert.equal(await bgBtn.isVisible(), false, 'Background button hides once backgrounded');

    await send({
      type: 'turnQueue',
      chatId: `bg-steer-${theme}`,
      turns: [
        { id: 'q-1', text: 'Summarize the benchmark diff after the build finishes.', modelId: 'claude-opus-4-6-high', queued: true },
      ],
      scheduled: [],
      paused: false,
    });
    await page.clock.runFor(160);
    const moreBtn = page.locator('.turn-queue-item .is-more').first();
    await moreBtn.waitFor({ state: 'visible' });
    await moreBtn.click();
    await page.clock.runFor(100);
    const qMenu = page.locator('.is-queue-menu').first();
    await qMenu.waitFor({ state: 'visible' });
    const sendSteerItem = qMenu.locator('[data-action="sendSteer"]');
    const sendInterruptItem = qMenu.locator('[data-action="sendInterrupt"]');
    await sendSteerItem.waitFor({ state: 'visible' });
    await sendInterruptItem.waitFor({ state: 'visible' });

    if (theme === 'dark') {
      const qBox = await page.locator('.turn-queue-strip').boundingBox();
      const mBox = await qMenu.boundingBox();
      assert.ok(qBox && mBox);
      const y = Math.max(0, Math.min(qBox.y, mBox.y) - 10);
      const h = Math.min(640 - y, Math.max(qBox.y + qBox.height, mBox.y + mBox.height) - y + 12);
      await page.screenshot({
        path: path.join(outDir, 'queue-menu-steer-vs-interrupt-dark.png'),
        clip: { x: 14, y, width: 632, height: h },
      });
    }

    await clearSent();
    await sendSteerItem.click();
    await page.clock.runFor(80);
    sent = await getSent();
    const qSteerMsg = sent.find((m: any) => m.type === 'steerQueuedTurn');
    assert.ok(qSteerMsg, 'Queue menu Send without interrupting posts steerQueuedTurn');
    assert.equal(qSteerMsg.mode, 'steer');

    // Steps finished before a mid-task message keep their "N steps" row once the task moves on.
    await send({ type: 'detailLevel', level: 3 });
    await send({ type: 'tool_end', toolId: 'toolu_bash_long', output: 'ok' });
    await send({ type: 'delta', text: 'The build passed.' });
    await send({ type: 'turn_complete' });
    await page.clock.runFor(300);
    assert.equal(await sideCard.evaluate((card: HTMLElement) => card.previousElementSibling?.matches('.work-summary') && card.previousElementSibling.querySelector('summary')?.textContent?.includes('1 step')), true);
    assert.equal(await sideCard.locator('xpath=preceding-sibling::*[1]').isVisible(), true);

    // Switching to another chat and back must restore both mid-turn steer and side-question messages in place,
    // and live deltas must keep updating a streaming side question after returning.
    await send({
      type: 'chatLoaded',
      chat: {
        id: `other-chat-${theme}`,
        modelId: 'claude-opus-4-6-high',
        messages: [{ role: 'user', text: 'Unrelated chat' }, { role: 'assistant', text: 'All good.', at: '2026-12-28T18:05:00.000Z' }],
      },
    });
    await page.clock.runFor(100);
    assert.equal(await page.locator('.side-exchange').count(), 0, 'other chat has no side exchanges');

    await send({
      type: 'chatLoaded',
      running: { agentId: 'claude', startedAt: Date.now() - 5000 },
      chat: {
        id: `bg-steer-${theme}`,
        modelId: 'claude-opus-4-6-high',
        messages: [
          { role: 'user', text: 'Run the full Rust workspace release build and test suite.', at: '2026-12-28T18:00:00.000Z' },
          { role: 'assistant', text: 'Starting build…\n\nBuild continues.', agent: 'claude', modelLabel: 'Claude Opus 4.6 High', inProgress: true },
          { role: 'side_exchange', id: 'sx-steer-1', prompt: 'Also check clippy warnings when done', mode: 'steer', status: 'injected', note: 'Delivered to Claude without interrupting', offset: 15, at: '2026-12-28T18:00:10.000Z' },
          { role: 'side_exchange', id: 'sx-live-2', prompt: 'How long left?', mode: 'side_question', status: 'streaming', answer: 'Roughly ', modelLabel: 'Claude Opus 4.6 High', offset: 15, at: '2026-12-28T18:00:20.000Z' },
        ],
      },
    });
    await page.clock.runFor(120);

    const restoredSteer = page.locator('.side-exchange[data-exchange-id="sx-steer-1"]');
    const restoredLive = page.locator('.side-exchange[data-exchange-id="sx-live-2"]');
    await restoredSteer.waitFor({ state: 'visible' });
    await restoredLive.waitFor({ state: 'visible' });
    assert.match(await restoredSteer.textContent() || '', /Also check clippy warnings when done/);
    assert.match(await restoredSteer.locator('.side-exchange-note').textContent() || '', /Delivered without interrupting/);
    assert.match(await restoredLive.textContent() || '', /Roughly/);

    // Subsequent live completion updates the restored streaming card without duplicating it.
    await send({ type: 'sideExchangeUpdate', id: 'sx-live-2', status: 'done', answer: 'Roughly 30 seconds left.', modelLabel: 'Claude Opus 4.6 High' });
    await page.clock.runFor(100);
    assert.equal(await page.locator('.side-exchange[data-exchange-id="sx-live-2"]').count(), 1);
    assert.match(await restoredLive.textContent() || '', /Roughly 30 seconds left\./);

    // Model-driven interrupt escalation removes the temporary side-exchange card cleanly before the real turn renders.
    await send({
      type: 'sideExchangeStart',
      id: 'sx-escalate',
      prompt: 'Actually make the presentation dark mode instead.',
      mode: 'side_question',
      modelLabel: 'Claude Opus 4.6 High',
    });
    await page.clock.runFor(60);
    assert.equal(await page.locator('.side-exchange[data-exchange-id="sx-escalate"]').count(), 1);
    await send({ type: 'sideExchangeRemove', id: 'sx-escalate' });
    await send({ type: 'userMessage', clientTurnId: 'sx-escalate', text: 'Actually make the presentation dark mode instead.' });
    await send({ type: 'routing', agentId: 'claude', modelLabel: 'Claude Opus 4.6 High' });
    await send({ type: 'delta', text: 'Switching the presentation to dark mode now.' });
    await page.clock.runFor(100);
    assert.equal(await page.locator('.side-exchange[data-exchange-id="sx-escalate"]').count(), 0, 'escalated side card is removed');
    assert.equal(await page.locator('.msg-user', { hasText: 'Actually make the presentation dark mode instead.' }).count(), 1, 'real user turn renders once without duplication');

    if (theme === 'dark') {
      await page.mouse.move(4, 4);
      await page.clock.runFor(220);
      const sBox = await restoredSteer.boundingBox();
      const lBox = await restoredLive.boundingBox();
      assert.ok(sBox && lBox);
      const y = Math.max(0, sBox.y - 12);
      const h = Math.min(640 - y, (lBox.y + lBox.height) - y + 14);
      await page.screenshot({
        path: path.join(outDir, 'restored-after-chat-switch-dark.png'),
        clip: { x: 14, y, width: 632, height: h },
      });
    }

    assert.deepEqual(problems, [], `Unexpected console/page errors (${theme}): ${JSON.stringify(problems)}`);
    await page.close();
  }
  console.log('background-steer-ui.mts PASS');
} finally {
  await browser.close();
}
