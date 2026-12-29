import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve(process.env.REPLY_REACTIONS_OUT || 'out/ui-review/reply-reactions');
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
    const { page, problems } = await openChat(browser, { width: 640, height: 520 });
    const send = (data: any) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await applyTheme(page, theme);

    await send({
      type: 'chatLoaded',
      chat: {
        id: `reply-reactions-${theme}`,
        modelId: 'gemini-4-neon-high',
        messages: [
          { role: 'user', text: 'Render the new enclosure lighting.' },
          {
            role: 'assistant',
            agent: 'gemini',
            modelLabel: 'Gemini 4 Neon High',
            text: 'Updated the key light elevation and exported `enclosure-v2.png`.',
            at: '2026-12-15T20:10:00Z',
            userReaction: { emoji: '❤️', at: '2026-12-15T20:10:12Z', delivered: true },
          },
          { role: 'user', text: 'Try a darker matte finish.' },
          {
            role: 'assistant',
            agent: 'gemini',
            modelLabel: 'Gemini 4 Neon High',
            text: 'Switched the anodized finish to matte charcoal and re-rendered the studio angle.',
            at: '2026-12-15T20:11:00Z',
          },
        ],
      },
    });
    await page.clock.runFor(140);

    const firstBadge = page.locator('.msg-assistant').nth(0).locator('.reply-user-reaction');
    await firstBadge.waitFor({ state: 'visible' });
    assert.equal(await firstBadge.textContent(), '❤️', 'restored user reaction renders on saved reply');

    const latestReply = page.locator('.msg-assistant').nth(1);
    assert.equal(await latestReply.locator('.msg-react-btn').count(), 0, 'inline emoji button removed from reply action bar');

    // Right-click reply to open context menu with React
    await latestReply.locator('.msg-body').click({ button: 'right' });
    await page.clock.runFor(100);
    const contextMenu = page.locator('.image-context-menu');
    await contextMenu.waitFor({ state: 'visible' });
    const menuLabels = await contextMenu.getByRole('menuitem').allTextContents();
    assert.ok(menuLabels.includes('React'), `Expected React in context menu, got ${JSON.stringify(menuLabels)}`);

    const menuBox = await contextMenu.boundingBox();
    const replyBoxForMenu = await latestReply.boundingBox();
    assert.ok(menuBox && replyBoxForMenu);
    const menuTop = Math.max(0, Math.min(menuBox.y, replyBoxForMenu.y) - 10);
    const menuBottom = Math.min(520, Math.max(menuBox.y + menuBox.height, replyBoxForMenu.y + replyBoxForMenu.height) + 12);
    await page.screenshot({
      path: path.join(outDir, `reply-menu-${theme}.png`),
      clip: {
        x: Math.max(0, replyBoxForMenu.x - 16),
        y: menuTop,
        width: Math.min(640 - Math.max(0, replyBoxForMenu.x - 16), replyBoxForMenu.width + 32),
        height: Math.max(80, menuBottom - menuTop),
      },
    });

    await contextMenu.getByRole('menuitem', { name: 'React' }).click();
    await page.clock.runFor(120);

    const picker = page.locator('.reply-react-picker');
    await picker.waitFor({ state: 'visible' });
    const emojis = await picker.locator('.reply-react-opt').allTextContents();
    assert.deepEqual(emojis, ['❤️', '👍', '👎', '‼️', '😂', '✅'], 'picker shows exact 6 Dot emojis');

    const pickerBox = await picker.boundingBox();
    const replyBox = await latestReply.boundingBox();
    assert.ok(pickerBox && replyBox, 'picker and reply bounding boxes present');
    const cropTop = Math.max(0, Math.min(pickerBox.y, replyBox.y) - 12);
    const cropBottom = Math.min(520, Math.max(pickerBox.y + pickerBox.height, replyBox.y + replyBox.height) + 14);
    await page.screenshot({
      path: path.join(outDir, `reply-picker-${theme}.png`),
      clip: {
        x: Math.max(0, replyBox.x - 16),
        y: cropTop,
        width: Math.min(640 - Math.max(0, replyBox.x - 16), replyBox.width + 32),
        height: Math.max(60, cropBottom - cropTop),
      },
    });

    await picker.locator('.reply-react-opt[data-emoji="👎"]').click();
    await page.clock.runFor(120);
    assert.equal(await page.locator('.reply-react-picker').count(), 0, 'picker closes on selection');
    assert.equal(await latestReply.locator('.reply-user-reaction').textContent(), '👎');
    const redoChip = latestReply.locator('.reply-redo-chip');
    await redoChip.waitFor({ state: 'visible' });
    assert.equal(await redoChip.textContent(), 'Ask to redo');

    const sentReaction = await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'setReplyReaction'));
    assert.equal(sentReaction?.emoji, '👎');
    assert.equal(sentReaction?.messageIndex, 3);
    assert.equal(
      await page.evaluate(() => (window as any).sent.filter((m: any) => m.type === 'send').length),
      0,
      'reacting with 👎 does not auto-send a turn blindly',
    );

    const afterBox = await latestReply.boundingBox();
    assert.ok(afterBox, 'reply box after reaction');
    await page.screenshot({
      path: path.join(outDir, `reply-thumbsdown-${theme}.png`),
      clip: {
        x: Math.max(0, afterBox.x - 16),
        y: Math.max(0, afterBox.y - 10),
        width: Math.min(640 - Math.max(0, afterBox.x - 16), afterBox.width + 32),
        height: Math.min(520 - Math.max(0, afterBox.y - 10), afterBox.height + 18),
      },
    });

    await latestReply.locator('.reply-user-reaction').click();
    await page.clock.runFor(100);
    assert.equal(await page.locator('.reply-react-opt[data-emoji="👎"].is-active').count(), 1, 'active emoji highlighted');
    await page.locator('.reply-react-opt[data-emoji="👎"]').click();
    await page.clock.runFor(100);
    assert.equal(await latestReply.locator('.reply-user-reaction').count(), 0, 'clicking active emoji toggles it off');
    assert.equal(await latestReply.locator('.reply-redo-chip').count(), 0, 'redo chip disappears when reaction removed');

    assert.deepEqual(problems, [], `no console/page errors (${theme})`);
    await page.close();
  }
  console.log('reply-reactions-ui ok');
} finally {
  await browser.close();
}
