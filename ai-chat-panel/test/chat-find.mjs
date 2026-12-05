// Find in chat, in the real chat page: Ctrl+F, typing, stepping, a match in history the window has not loaded, Esc.
// The host side is the real lib/chat-find.js and historyRange, answered from this script. Run: node ai-chat-panel/test/chat-find.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const require = createRequire(import.meta.url);
const { ChatFind, historyWindow } = require('../lib/chat-find.js');
const { historyPage, historyPageForward } = require('../lib/chat-history.js');

// 60 turns. "kiwi" appears in old turns, middle turns and the loaded tail; "zebra" only in turn 5, far outside the first page.
const messages = [];
for (let turn = 0; turn < 60; turn++) {
  messages.push({ role: 'user', text: turn === 5 ? 'Tell me about the **zebra** crossing.' : `Question ${turn}${turn % 7 === 0 ? ' about kiwi' : ''}?`, at: new Date(Date.UTC(2026, 2, 1, 8, turn)).toISOString() });
  messages.push({ role: 'assistant', agent: 'claude', text: `Answer ${turn}.\n\n${turn % 7 === 0 ? 'A Kiwi is a bird; kiwi is also a fruit.' : 'Nothing special here.'}\n\n${'Filler line for height. '.repeat(12)}` });
}
messages.push({ role: 'assistant', agent: 'claude', text: 'Played [fingerprint-success.wav](/home/a/sounds/fingerprint-success.wav).' });
messages.push({ role: 'tool', event: { name: 'shell', command: 'ls sounds', toolId: 'ls-sounds', output: 'beep.wav\nnotes.txt' }, offset: 0, done: true });
const finder = new ChatFind();

export async function chatFindCheck(page, { quiet = false } = {}) {
  const chat = { id: 'find-chat', modelId: 'claude-sonnet-5-5-high', ...historyPage(messages), messages: historyPage(messages).messages };
  await page.exposeFunction('__findHost', async (message) => {
    let reply = null;
    if (message.type === 'findInChat') reply = { type: 'findResults', chatId: 'find-chat', requestId: message.requestId, turns: finder.find(messages, message.query, { repliesOnly: Boolean(message.repliesOnly) }) };
    if (message.type === 'requestChatHistory') {
      const after = Number.isSafeInteger(message.after) && message.after >= 0 && message.after < message.before ? message.after : 0;
      const range = Number.isSafeInteger(message.fromTurn)
        ? historyWindow(messages, message.fromTurn, after, message.before)
        : message.direction === 'down'
          ? { ...historyPageForward(messages, after, message.before), rangeStart: after, rangeEnd: message.before }
          : { ...historyPage(messages, message.before, after), rangeStart: after, rangeEnd: message.before };
      if (range) reply = { type: 'chatHistory', chatId: 'find-chat', requestId: message.requestId, ...range };
    }
    if (reply) await page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), reply);
  });
  await page.evaluate((chat) => {
    const push = window.sent.push.bind(window.sent);
    window.sent.push = (message) => { push(message); window.__findHost(message); return window.sent.length; };
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'chatLoaded', chat } }));
  }, chat);
  await page.waitForTimeout(300);
  const loadedTurns = () => page.locator('.msg-group-user[data-user-index]').count();
  const firstPage = await loadedTurns();
  assert.ok(firstPage < 20, `only the last page is rendered at first (${firstPage} turns)`);

  const state = () => page.evaluate(() => {
    const current = CSS.highlights.get('chat-find-current');
    const range = current ? [...current][0] : null;
    const box = document.getElementById('transcript').getBoundingClientRect();
    const rect = range?.getBoundingClientRect();
    return {
      count: document.querySelector('.chat-find-count').textContent,
      text: range ? range.toString() : null,
      turn: range ? Number(range.startContainer.parentElement.closest('.turn')?.querySelector('.msg-group-user')?.dataset.userIndex) : null,
      visible: Boolean(rect && rect.height > 0 && rect.top >= box.top && rect.bottom <= box.bottom),
      others: CSS.highlights.get('chat-find')?.size ?? 0,
      gaps: document.querySelectorAll('.history-gap').length,
    };
  });
  const waitVisibleTurn = (expectedTurn) => page.waitForFunction((t) => {
    const c = CSS.highlights.get('chat-find-current');
    const r = c ? [...c][0] : null;
    if (!r) return false;
    const turn = Number(r.startContainer.parentElement.closest('.turn')?.querySelector('.msg-group-user')?.dataset.userIndex);
    const box = document.getElementById('transcript').getBoundingClientRect();
    const rect = r.getBoundingClientRect();
    return turn === t && rect.height > 0 && rect.top >= box.top && rect.bottom <= box.bottom;
  }, expectedTurn);

  // Clicking the Search button opens the bar with focus in the input, clear of the header; Esc closes it.
  const searchBtn = page.locator('#findBtn');
  await searchBtn.click();
  assert.equal(await page.locator('.chat-find').isVisible(), true, 'search button opens find bar');
  assert.equal(await page.evaluate(() => document.activeElement?.className), 'chat-find-input');
  const clearOfHeader = await page.evaluate(() => {
    const bar = document.querySelector('.chat-find').getBoundingClientRect();
    const header = document.querySelector('.topbar');
    const h = header?.getBoundingClientRect();
    return !h || h.height === 0 || bar.top >= h.bottom;
  });
  assert.equal(clearOfHeader, true, 'find bar sits below the header buttons without overlapping them');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.chat-find').isVisible(), false);

  // Ctrl+F also opens the bar with the caret in it.
  await page.locator('#promptInput').focus();
  await page.keyboard.press('Control+f');
  assert.equal(await page.locator('.chat-find').isVisible(), true);
  assert.equal(await page.evaluate(() => document.activeElement?.className), 'chat-find-input');

  // Typing: the loaded matches answer at once; the host adds the older ones.
  const started = Date.now();
  await page.keyboard.type('kiwi');
  await page.waitForFunction(() => CSS.highlights.get('chat-find-current')?.size === 1);
  const firstPaintMs = Date.now() - started;
  await page.waitForFunction(() => !/\+|…/.test(document.querySelector('.chat-find-count').textContent));
  let now = await state();
  const hostTurns = finder.find(messages, 'kiwi');
  const total = hostTurns.reduce((sum, [, count]) => sum + count, 0);
  const [lastTurn, lastCount] = hostTurns.at(-1);
  // Searching starts on the page you are looking at: the first match of the latest turn that has one (you are at the bottom).
  assert.equal(now.count, `${total - lastCount + 1} of ${total}`);
  assert.equal(now.turn, lastTurn);
  assert.equal(now.text.toLowerCase(), 'kiwi');
  assert.equal(now.visible, true, 'the match is scrolled into view');
  assert.ok(now.others >= 1, 'other matches nearby are painted too');

  // Stepping: Enter goes forward and wraps to the oldest match; Shift+Enter and the up button go back.
  for (let i = 1; i < lastCount; i++) await page.keyboard.press('Enter');
  assert.equal((await state()).count, `${total} of ${total}`);
  await page.keyboard.press('Enter');
  await waitVisibleTurn(0);
  now = await state();
  assert.equal(now.count, `1 of ${total}`, 'wraps to the oldest match');
  assert.equal(now.turn, 0);
  assert.equal(now.visible, true, 'the oldest match was in history the window had not loaded');
  assert.ok(await page.evaluate(() => window.sent.some((m) => m.type === 'requestChatHistory' && m.fromTurn === 0)), 'loaded from that turn in one request');
  assert.ok(now.gaps >= 1, 'skipped middle turns stay in a lazy gap instead of bloating the DOM');
  const renderedAfterTurn0 = await loadedTurns();
  assert.ok(renderedAfterTurn0 < 30, `only a small window loaded around turn 0 (${renderedAfterTurn0} turns)`);

  // Every match is brought to the middle of the visible chat (or as close as the chat's start/end allows) and is never clipped.
  const middles = [];
  for (let i = 1; i < total; i++) {
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.chat-find-count').textContent && !document.querySelector('.chat-find-count').textContent.includes('…'));
    await page.waitForTimeout(260);
    const m = await page.evaluate(() => {
      const c = CSS.highlights.get('chat-find-current'); const r = c ? [...c][0]?.getBoundingClientRect() : null;
      const t = document.getElementById('transcript'); const box = t.getBoundingClientRect();
      const dock = document.querySelector('.compose-row')?.getBoundingClientRect();
      const bottom = dock && dock.top > box.top && dock.top < box.bottom ? dock.top : box.bottom;
      const tb = document.querySelector('.topbar')?.getBoundingClientRect();
      const top = tb && tb.height > 0 && tb.bottom > box.top && tb.bottom < box.bottom ? tb.bottom : box.top;
      return r ? { off: Math.abs(r.top + r.height / 2 - (top + bottom) / 2), clipped: r.top < top || r.bottom > bottom, edge: t.scrollTop <= 1 || t.scrollTop + t.clientHeight >= t.scrollHeight - 1 } : null;
    });
    assert.ok(m && !m.clipped, `match ${i + 1} is fully on screen`);
    assert.ok(m.off <= 3 || m.edge, `match ${i + 1} is centered (off by ${m?.off}px)`);
    middles.push(m.off);
  }
  await page.keyboard.press('Enter'); // back to the first match for the steps below
  await waitVisibleTurn(0);

  // Stepping forward into turn 7 (inside the gap!) loads a small window around turn 7 and splits/shrinks the gap.
  const turn0Count = hostTurns[0][1];
  for (let i = 0; i < turn0Count; i++) await page.keyboard.press('Enter');
  await waitVisibleTurn(7);
  now = await state();
  assert.equal(now.turn, 7);
  assert.equal(now.visible, true);

  // Clicking a remaining gap loads a page on demand without errors.
  const beforeGapClick = await loadedTurns();
  if (await page.locator('.history-gap').count() > 0) {
    await page.locator('.history-gap').first().click();
    await page.waitForFunction((n) => document.querySelectorAll('.msg-group-user[data-user-index]').length > n, beforeGapClick);
  }

  // Stepping back from match 1 wraps to the newest match, and the prev button steps back one more.
  await page.locator('.chat-find-input').focus();
  for (let i = 0; i < turn0Count; i++) await page.keyboard.press('Shift+Enter');
  await waitVisibleTurn(0);
  await page.keyboard.press('Shift+Enter');
  await waitVisibleTurn(lastTurn);
  assert.equal((await state()).count, `${total} of ${total}`);
  await page.locator('.chat-find [data-find="prev"]').click();
  now = await state();
  assert.equal(now.count, `${total - 1} of ${total}`);
  assert.equal(now.text.toLowerCase(), 'kiwi');
  assert.equal(now.visible, true);

  // A word only in history that was never sent to the window: fetched as a small window in one request, then shown.
  // The chat opens again first, so only its last page is on screen (the bar stays open and searches it anew).
  await page.evaluate((chat) => window.dispatchEvent(new MessageEvent('message', { data: { type: 'chatLoaded', chat } })), chat);
  await page.waitForTimeout(200);
  assert.equal(await loadedTurns(), firstPage);
  const before = (await page.evaluate(() => window.sent.filter((m) => m.type === 'requestChatHistory').length));
  await page.locator('.chat-find-input').fill('zebra');
  await waitVisibleTurn(5);
  now = await state();
  assert.equal(now.count, '1 of 1');
  assert.equal(now.turn, 5);
  assert.equal(now.visible, true, 'the far match is on screen after the load');
  const requests = await page.evaluate(() => window.sent.filter((m) => m.type === 'requestChatHistory'));
  assert.equal(requests.length - before, 1, `exactly one windowed load for the far match (${requests.length - before})`);
  assert.ok(requests.some((m) => m.fromTurn === 5));
  assert.ok(await loadedTurns() < 30, 'far match did not render the entire chat');

  // File badges and tool output are searchable: the file name on a badge and a line in a step's output.
  await page.locator('.chat-find-input').fill('.wav');
  await page.waitForFunction(() => document.querySelector('.chat-find-count').textContent === '1 of 2');
  if (process.env.CHAT_FIND_SHOT) {
    await page.locator('.chat-find').screenshot({ path: `${process.env.CHAT_FIND_SHOT}-all.png` });
    await page.locator('.turn').last().screenshot({ path: `${process.env.CHAT_FIND_SHOT}.png` });
  }
  const wavHits = await page.evaluate(() => [...CSS.highlights.get('chat-find'), ...CSS.highlights.get('chat-find-current')]
    .map((r) => r.startContainer.parentElement.closest('.file-badge, .tool-card') ? 'found' : 'other'));
  assert.deepEqual(wavHits, ['found', 'found'], 'the badge and the tool output both match');

  // Replies filter excludes tool output, user prompts, and thoughts: only the assistant reply match stays.
  const filterBtn = page.locator('.chat-find [data-find="replies"]');
  await filterBtn.click();
  assert.equal(await filterBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.className), 'chat-find-input', 'toggling filter keeps focus in input');
  await page.waitForFunction(() => document.querySelector('.chat-find-count').textContent === '1 of 1');
  if (process.env.CHAT_FIND_SHOT) {
    await page.locator('.chat-find').screenshot({ path: `${process.env.CHAT_FIND_SHOT}-replies.png` });
    await page.evaluate(() => document.body.classList.add('vscode-light'));
    await page.waitForTimeout(80);
    await page.locator('.chat-find').screenshot({ path: `${process.env.CHAT_FIND_SHOT}-replies-light.png` });
    await page.evaluate(() => document.body.classList.remove('vscode-light'));
  }
  // A phrase only in a user prompt ("zebra") has no matches when Replies filter is on, then reappears when toggled off.
  await page.locator('.chat-find-input').fill('zebra');
  await page.waitForFunction(() => document.querySelector('.chat-find-count').textContent === 'No results');
  await filterBtn.click();
  assert.equal(await filterBtn.getAttribute('aria-pressed'), 'false');
  await page.waitForFunction(() => document.querySelector('.chat-find-count').textContent === '1 of 1');

  // Nothing found says so; Esc closes and clears every highlight.
  await page.locator('.chat-find-input').fill('no such phrase anywhere');
  await page.waitForFunction(() => document.querySelector('.chat-find-count').textContent === 'No results');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.chat-find').isVisible(), false);
  assert.equal(await page.evaluate(() => (CSS.highlights.get('chat-find')?.size ?? 0) + (CSS.highlights.get('chat-find-current')?.size ?? 0)), 0);
  if (!quiet) console.log(`Find in chat: button + Ctrl+F, ${total} matches across loaded and gapped turns, stepping/wrap/gap-split, far match in 1 window request, Esc clears. First highlight ${firstPaintMs} ms.`);
  return { firstPaintMs };
}

const direct = import.meta.url === `file://${process.argv[1]}`;
if (direct) {
  const browser = await chromium.launch();
  try {
    const { page, problems } = await openChat(browser, { width: 420, height: 860 });
    await chatFindCheck(page);
    assert.deepEqual(problems, []);
    await page.close();
  } finally { await browser.close(); }
}
