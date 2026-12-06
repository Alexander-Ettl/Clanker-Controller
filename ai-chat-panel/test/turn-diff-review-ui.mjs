import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = fileURLToPath(new URL('../out/ui-review/diff-review/', import.meta.url));
fs.mkdirSync(outDir, { recursive: true });
const send = (page, data) => page.evaluate((payload) => window.dispatchEvent(new MessageEvent('message', { data: payload })), data);

const diff = {
  count: 1, add: 3, del: 1,
  files: [{ path: 'src/auth/token-refresh.ts', status: 'M', add: 3, del: 1 }],
};
const hunks = [{
  index: 0,
  header: '@@ -40,5 +40,7 @@ export async function refreshToken(session) {',
  oldStart: 40, oldLines: 5, newStart: 40, newLines: 7,
  hunkKey: 'src/auth/token-refresh.ts#40,5:40,7',
  lines: [
    '   const now = Date.now();',
    '-  if (session.expiresAt > now) return session.token;',
    '+  const skewMs = 30_000;',
    '+  if (session.expiresAt - skewMs > now) return session.token;',
    '+  session.refreshing = true;',
    '   return requestFreshToken(session);',
  ],
  rows: [
    { kind: 'ctx', oldLine: 40, newLine: 40, sign: ' ', text: '  const now = Date.now();', raw: '   const now = Date.now();' },
    { kind: 'del', oldLine: 41, newLine: null, sign: '-', text: '  if (session.expiresAt > now) return session.token;', raw: '-  if (session.expiresAt > now) return session.token;' },
    { kind: 'add', oldLine: null, newLine: 41, sign: '+', text: '  const skewMs = 30_000;', raw: '+  const skewMs = 30_000;' },
    { kind: 'add', oldLine: null, newLine: 42, sign: '+', text: '  if (session.expiresAt - skewMs > now) return session.token;', raw: '+  if (session.expiresAt - skewMs > now) return session.token;' },
    { kind: 'add', oldLine: null, newLine: 43, sign: '+', text: '  session.refreshing = true;', raw: '+  session.refreshing = true;' },
    { kind: 'ctx', oldLine: 42, newLine: 44, sign: ' ', text: '  return requestFreshToken(session);', raw: '   return requestFreshToken(session);' },
  ],
}];

const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 680, height: 760, scale: 2 });
    if (theme === 'light') {
      await page.evaluate(() => {
        document.documentElement.classList.add('is-light');
        document.body.classList.add('vscode-light');
      });
    }
    const messages = [
      { role: 'user', text: 'Add clock skew buffer to token refresh', at: '2026-03-02T07:00:00Z' },
      { role: 'assistant', text: 'Added a 30s skew buffer before refreshing the session token.', agent: 'claude', at: '2026-03-02T07:01:00Z' },
    ];
    await send(page, { type: 'chatLoaded', chat: { id: 'c-review', messages, historyStart: 0, historyEnd: 2, historyUserStart: 0 }, running: null });
    await page.locator('.msg-assistant').waitFor();
    await send(page, { type: 'undoOffer', count: 1, diff });
    await page.locator('.turn-diff summary').click();
    await page.locator('.turn-diff-hunks-btn').click();
    await send(page, { type: 'turnFileHunks', fileIndex: 0, turnId: 't-1', path: 'src/auth/token-refresh.ts', hunks });
    await page.locator('.turn-hunk-line').first().waitFor();

    // Select line 41 (row index 2) then Shift+click line 43 (row index 4)
    const gutters = page.locator('.turn-hunk-gutter');
    await gutters.nth(2).click();
    await gutters.nth(4).click({ modifiers: ['Shift'] });
    const box = page.locator('.turn-hunk-comment-box');
    await box.waitFor();
    assert.match(await box.locator('.turn-hunk-comment-loc').innerText(), /token-refresh\.ts · L41–43/);
    assert.equal(await page.locator('.turn-hunk-line.is-selected').count(), 3);

    const textarea = box.locator('.turn-hunk-comment-input');
    await textarea.fill('Reset session.refreshing in a finally block so a failed request does not lock future refreshes.');
    await page.waitForTimeout(80);
    // Capture cropped screenshot showing inline editor open over selected range
    const diffBox = await page.locator('.turn-diff').boundingBox();
    assert.ok(diffBox);
    await page.screenshot({
      path: path.join(outDir, `inline-editor-${theme}.png`),
      clip: { x: Math.max(0, diffBox.x - 8), y: Math.max(0, diffBox.y - 8), width: Math.min(680 - Math.max(0, diffBox.x - 8), diffBox.width + 16), height: Math.min(760 - Math.max(0, diffBox.y - 8), diffBox.height + 16) },
    });

    // Press Enter to attach review comment
    await textarea.press('Enter');
    await page.locator('.reply-quote-chip.is-diff-review').waitFor();
    assert.equal(await page.locator('.turn-hunk-comment-box').count(), 0);
    assert.equal(await page.locator('.turn-hunk-line.has-review-comment').count(), 3);
    const chipText = await page.locator('.reply-quote-chip.is-diff-review').innerText();
    assert.match(chipText, /Review/);
    assert.match(chipText, /token-refresh\.ts:L41–43/);
    assert.match(chipText, /Reset session\.refreshing in a finally block/);

    // Composer send button is enabled even with empty textarea
    assert.equal(await page.locator('#sendBtn').isDisabled(), false);

    // Capture cropped screenshot of composer + staged diff-review chip above it
    const chipBox = await page.locator('.reply-quote-chip.is-diff-review').boundingBox();
    const composerBox = await page.locator('.composer').boundingBox();
    assert.ok(chipBox && composerBox);
    const clipTop = Math.max(0, Math.min(chipBox.y, composerBox.y) - 8);
    const clipBottom = Math.min(760, Math.max(chipBox.y + chipBox.height, composerBox.y + composerBox.height) + 8);
    const clipLeft = Math.max(0, Math.min(chipBox.x, composerBox.x) - 8);
    const clipRight = Math.min(680, Math.max(chipBox.x + chipBox.width, composerBox.x + composerBox.width) + 8);
    await page.screenshot({
      path: path.join(outDir, `staged-chip-${theme}.png`),
      clip: { x: clipLeft, y: clipTop, width: clipRight - clipLeft, height: clipBottom - clipTop },
    });

    // Simulate hunk revert -> chip marked stale with Reverted badge
    await send(page, { type: 'turnFileHunks', fileIndex: 0, turnId: 't-1', path: 'src/auth/token-refresh.ts', hunks: [] });
    await page.locator('.reply-quote-chip.is-diff-review.is-stale').waitFor();
    assert.match(await page.locator('.reply-quote-stale').innerText(), /Reverted/);
    const staleBox = await page.locator('.reply-quote-chip.is-diff-review.is-stale').boundingBox();
    if (staleBox && theme === 'dark') {
      await page.screenshot({
        path: path.join(outDir, `stale-chip-${theme}.png`),
        clip: { x: Math.max(0, staleBox.x - 10), y: Math.max(0, staleBox.y - 10), width: Math.min(680 - Math.max(0, staleBox.x - 10), staleBox.width + 20), height: staleBox.height + 20 },
      });
    }

    // Sending review-only draft sends formatted review prompt
    await page.locator('#sendBtn').click();
    const sentPrompt = await page.evaluate(() => window.sent.findLast((m) => m.type === 'send'));
    assert.ok(sentPrompt, 'review-only prompt was sent');
    assert.match(sentPrompt.text, /Diff review · src\/auth\/token-refresh\.ts:L41–43/);
    assert.match(sentPrompt.text, /Note: Reset session\.refreshing in a finally block/);
    assert.match(sentPrompt.text, /Please address the review comments above\./);
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('turn-diff-review-ui ok');
} finally {
  await browser.close();
}
