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

    // Start a live turn with a long-running shell command.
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

    // 2. Detail Level 4: inline Background button IS visible on the running tool card!
    await send({ type: 'detailLevel', level: 4 });
    await page.clock.runFor(100);
    assert.equal(await bgBtn.isVisible(), true, 'Level 4 shows inline Background button');

    // 3. Ctrl+Enter while busy sends steerWithoutInterrupt (does NOT interrupt running tool!).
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

    // Simulate live streaming side reply inside the active turn while the build keeps running!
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

    // Capture tight screenshot of Level 4 running card (with Background button) + inline Side Reply!
    const cardBox = await toolCard.boundingBox();
    const sideBox = await sideCard.boundingBox();
    assert.ok(cardBox && sideBox);
    const cropY = Math.max(0, cardBox.y - 12);
    const cropH = Math.min(640 - cropY, (sideBox.y + sideBox.height) - cropY + 14);
    await page.screenshot({
      path: path.join(outDir, `level4-bg-and-side-reply-${theme}.png`),
      clip: { x: 14, y: cropY, width: 632, height: cropH },
    });

    // 4. Clicking the inline Background button posts backgroundShellTool and marks card Backgrounded on ack.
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

    // 5. Queue ••• menu while busy shows BOTH "Send without interrupting" AND "Send & interrupt"!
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

    // Verify clicking "Send without interrupting" sends steerQueuedTurn with mode: 'steer'.
    await clearSent();
    await sendSteerItem.click();
    await page.clock.runFor(80);
    sent = await getSent();
    const qSteerMsg = sent.find((m: any) => m.type === 'steerQueuedTurn');
    assert.ok(qSteerMsg, 'Queue menu Send without interrupting posts steerQueuedTurn');
    assert.equal(qSteerMsg.mode, 'steer');

    assert.deepEqual(problems, [], `Unexpected console/page errors (${theme}): ${JSON.stringify(problems)}`);
    await page.close();
  }
  console.log('background-steer-ui.mts PASS');
} finally {
  await browser.close();
}
