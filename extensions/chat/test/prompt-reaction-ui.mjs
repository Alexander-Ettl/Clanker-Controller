// The agent's emoji reaction to a prompt: restored from history, added live, replaced, and kept clear of the text.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const send = (page, data) => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
const out = path.resolve('../out/ui-review/prompt-reaction');
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 760, height: 620, scale: 2 });
    page.setDefaultTimeout(7000);
    if (theme === 'light') await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    await send(page, { type: 'chatLoaded', chat: { id: 'reaction', messages: [
      { role: 'user', text: 'Rename the queue badge to “combined” and keep the split action.', at: '2026-03-02T07:00:00Z', reaction: { emoji: '👍', agent: 'claude', at: '2026-03-02T07:00:02Z' } },
      { role: 'assistant', text: 'Done. The badge reads “combined” and Split still restores the originals.', agent: 'claude', at: '2026-03-02T07:01:00Z' },
      { role: 'user', text: 'Now check the light theme too.', at: '2026-03-02T07:02:00Z' },
      { role: 'assistant', text: 'Checking it now.', agent: 'claude', at: '2026-03-02T07:02:30Z' },
    ] } });
    await page.clock.runFor(80);
    const groups = page.locator('.msg-group-user');
    await groups.first().locator('.msg-reaction').waitFor();
    assert.equal(await groups.first().locator('.msg-reaction').getAttribute('aria-label'), 'Claude reacted 👍');
    assert.equal(await groups.nth(1).locator('.msg-reaction').count(), 0);

    // Live: the host names the prompt by its user index.
    await send(page, { type: 'promptReaction', userIndex: 1, reaction: { emoji: '👀', agent: 'claude' } });
    const live = groups.nth(1).locator('.msg-reaction');
    await live.waitFor();
    assert.equal(await live.textContent(), '👀');
    await send(page, { type: 'promptReaction', userIndex: 1, reaction: { emoji: '🎉', agent: 'claude' } });
    assert.equal(await groups.nth(1).locator('.msg-reaction').count(), 1, 'a new reaction replaces the old one');
    assert.equal(await live.textContent(), '🎉');
    await page.waitForTimeout(500);

    // Sits on the bubble's top-left corner, never over the prompt text.
    const box = await live.boundingBox();
    const text = await groups.nth(1).locator('.msg-user-text').boundingBox();
    const bubble = await groups.nth(1).locator('.msg-user').boundingBox();
    assert.ok(box.x < bubble.x && box.y < bubble.y, 'badge overlaps the corner');
    assert.ok(box.x + box.width <= text.x + 4 || box.y + box.height <= text.y + 2, 'badge clears the text');
    assert.deepEqual(problems, []);

    const first = await groups.first().boundingBox();
    const clip = { x: first.x - 24, y: first.y - 22, width: first.width + 36, height: (await page.locator('.msg-group-user').nth(1).boundingBox()).y + 60 - (first.y - 22) };
    await page.screenshot({ path: path.join(out, `${theme}.png`), clip });
    await page.close();
  }
  console.log('prompt-reaction-ui: dark + light passed');
} finally { await browser.close(); }
