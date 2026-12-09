import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const out = process.env.STAGE_P2_OUT
  ? path.resolve(process.env.STAGE_P2_OUT)
  : path.resolve('out/ui-review/stage-part2');
await fs.mkdir(out, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 820, height: 780, scale: 2, realTime: true, sidebar: true });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
      });
    }
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const now = new Date().toISOString();

    // 1) Attention-state ring + jump-to-waiting-agent button & Alt+Shift+U shortcut
    await send({
      type: 'history',
      sessions: [
        { id: 'chat-active', title: 'Main review', selected: true, latestAgent: 'gemini', updatedAt: now },
        { id: 'chat-wait', title: 'Deploy approval needed', state: 'waiting', latestAgent: 'claude', updatedAt: now },
        { id: 'chat-run', title: 'Rust proptest soak', state: 'running', latestAgent: 'codex', updatedAt: now },
      ],
      folders: [],
    });

    const attnBtn = page.locator('#attentionBtn');
    await attnBtn.waitFor({ state: 'visible' });
    assert.equal(await attnBtn.locator('.attention-count').textContent(), '1');
    assert.match(await attnBtn.getAttribute('aria-label'), /Deploy approval needed/);

    await attnBtn.click();
    const restoredByClick = await page.evaluate(() => window.sent.findLast((m) => m.type === 'restoreChat'));
    assert.equal(restoredByClick?.id, 'chat-wait', 'clicking attention button jumps to waiting chat');

    await page.evaluate(() => { window.sent.length = 0; });
    await page.keyboard.press('Alt+Shift+U');
    const restoredByKey = await page.evaluate(() => window.sent.findLast((m) => m.type === 'restoreChat'));
    assert.equal(restoredByKey?.id, 'chat-wait', 'Alt+Shift+U jumps to waiting chat');

    // Move cursor off the button so the hover tooltip closes cleanly before cropping the rail.
    await page.mouse.move(10, 10);
    await page.waitForTimeout(120);
    const railTop = page.locator('.rail-top');
    await railTop.screenshot({ path: path.join(out, `rail-attention-${theme}.png`), animations: 'disabled' });

    // 2) 1-click GitHub Stage links from PR/Issue URLs and #N mention hover card
    await send({
      type: 'githubRefs',
      items: [{
        kind: 'pr',
        number: 42,
        token: '#42',
        title: 'Add StageManager multi-slot CAD & GitHub views',
        state: 'OPEN',
        author: 'Alexander-Ettl',
        headRefName: 'feat/stage-manager',
        baseRefName: 'main',
        additions: 412,
        deletions: 28,
        changedFiles: 6,
        url: 'https://github.com/Alexander-Ettl/Clanker-Controller/pull/42',
      }],
    });
    await send({ type: 'userMessage', text: 'Check PR #42' });
    await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini 4' });
    await send({
      type: 'delta',
      text: 'Reviewed #42 — see https://github.com/Alexander-Ettl/Clanker-Controller/pull/42 for the full diff.',
    });

    const prLink = page.locator('a.is-gh-stage-link').first();
    await prLink.waitFor();
    await page.evaluate(() => { window.sent.length = 0; });
    await prLink.click();
    const openedStage = await page.evaluate(() => window.sent.findLast((m) => m.type === 'openGithubStage'));
    assert.equal(openedStage?.kind, 'pr');
    assert.equal(openedStage?.number, 42);
    assert.equal(openedStage?.url, 'https://github.com/Alexander-Ettl/Clanker-Controller/pull/42');

    // Shift+click still opens external browser
    await page.evaluate(() => { window.sent.length = 0; });
    await prLink.click({ modifiers: ['Shift'] });
    const openedExternal = await page.evaluate(() => window.sent.findLast((m) => m.type === 'openUrl'));
    assert.equal(openedExternal?.url, 'https://github.com/Alexander-Ettl/Clanker-Controller/pull/42');

    // Hover #42 chip -> 1-click "Open in Stage" button
    const refChip = page.locator('.sent-mention[data-ref-num="42"]').first();
    await refChip.hover();
    const hoverStageBtn = page.locator('[data-gh-act="stage"]');
    await hoverStageBtn.waitFor({ state: 'visible' });
    if (theme === 'dark') {
      const hoverBox = await page.locator('.gh-hover-card').boundingBox();
      if (hoverBox) {
        await page.screenshot({
          path: path.join(out, 'gh-hover-stage-dark.png'),
          clip: { x: Math.max(0, hoverBox.x - 8), y: Math.max(0, hoverBox.y - 8), width: hoverBox.width + 16, height: hoverBox.height + 16 },
          animations: 'disabled',
        });
      }
    }
    await page.evaluate(() => { window.sent.length = 0; });
    await hoverStageBtn.click();
    const openedFromHover = await page.evaluate(() => window.sent.findLast((m) => m.type === 'openGithubStage'));
    assert.equal(openedFromHover?.number, 42);

    assert.deepEqual(problems, [], `zero page errors in ${theme}`);
    await page.close();
  }
  console.log('stage-part2-ui: PASS (dark + light)');
} finally {
  await browser.close();
}
