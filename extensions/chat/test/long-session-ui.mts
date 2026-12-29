// A chat that stays open all day: the page hands distant turns back to the host, keeps the reader's place, loads them again
// on scrolling up, and a reaction on the newest reply names the message the host stored.
//   node extensions/chat/test/long-session-ui.mts            LONG_SESSION_MEASURE=1 prints the cost with and without unloading
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const { historyPage } = createRequire(import.meta.url)('../lib/chat-history.ts');
const measure = Boolean(process.env.LONG_SESSION_MEASURE);
const TURNS = 120;
const CHAT = 'all-day';

const reply = (i) => `Checking change **${i}**.\n\n\`\`\`js\nconst change = ${i};\nfor (const step of plan) run(step, change);\n\`\`\`\n\n| Check | Result |\n| --- | --- |\n${Array.from({ length: 12 }, (_, row) => `| Case ${row} of ${i} | Passed |`).join('\n')}\n\nThe change is ready.`;

async function session(browser, { answerLocate }) {
  const { page, problems } = await openChat(browser, { width: 900, height: 800, realTime: true });
  const send = (data) => page.evaluate((m) => window.dispatchEvent(new MessageEvent('message', { data: m })), data);
  const messages = [];
  await send({ type: 'chatLoaded', chat: { id: CHAT, ...historyPage(messages) } });
  let located = 0;
  const started = Date.now();
  for (let i = 0; i < TURNS; i++) {
    const clientTurnId = `turn-${i}`;
    messages.push({ role: 'user', text: `Review change ${i}`, clientTurnId, at: new Date().toISOString() });
    await send({ type: 'userMessage', text: `Review change ${i}`, clientTurnId, at: new Date().toISOString() });
    await send({ type: 'routing', agentId: 'claude', modelLabel: 'Claude Opus 5.6 High' });
    const answer = { role: 'assistant', agent: 'claude', modelLabel: 'Claude Opus 5.6 High', text: reply(i), at: new Date().toISOString() };
    messages.push(answer);
    for (let t = 0; t < 5; t++) {
      const toolId = `tool-${i}-${t}`;
      await send({ type: 'tool_start', toolId, name: 'Read', file: `/project/change-${i}-${t}.ts`, agent: 'claude' });
      await send({ type: 'tool_end', toolId, output: 'Verified source line\n'.repeat(20), agent: 'claude' });
      messages.push({ role: 'tool', offset: 0, done: true, event: { name: 'Read', file: `/project/change-${i}-${t}.ts`, toolId, output: 'Verified source line\n'.repeat(20) } });
    }
    await send({ type: 'delta', agent: 'claude', model: 'claude', text: reply(i) });
    await send({ type: 'turn_complete', agent: 'claude', replyIndex: messages.indexOf(answer) });
    if (!answerLocate) continue;
    const request = await page.evaluate(() => { const at = window.sent.findIndex((m) => m.type === 'locateUserTurn'); return at < 0 ? null : window.sent.splice(at, 1)[0]; });
    if (!request) continue;
    located++;
    let seen = -1;
    const index = messages.findIndex((entry) => entry.role === 'user' && ++seen === request.userIndex);
    await send({ type: 'userTurnLocated', chatId: CHAT, requestId: request.requestId, userIndex: request.userIndex, index, clientTurnId: messages[index].clientTurnId });
  }
  const seconds = (Date.now() - started) / 1000;
  await page.waitForTimeout(400);
  const nodes = await page.evaluate(() => document.querySelector('#transcript').getElementsByTagName('*').length);
  return { page, problems, send, messages, located, nodes, seconds };
}

/** Main-thread time of one more streamed reply, as a person watching would feel it, and what the page holds in memory. */
async function cost({ page, send }) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const task = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value;
  await send({ type: 'userMessage', text: 'One more', clientTurnId: 'measured', at: new Date().toISOString() });
  await send({ type: 'routing', agentId: 'claude', modelLabel: 'Claude Opus 5.6 High' });
  const before = await task();
  for (let i = 0; i < 60; i++) { await send({ type: 'delta', agent: 'claude', model: 'claude', text: `Line ${i} of the answer, with **some** text. ` }); await page.waitForTimeout(16); }
  const busy = Math.round((await task() - before) * 1000);
  await send({ type: 'turn_complete', agent: 'claude' });
  await cdp.send('HeapProfiler.collectGarbage');
  const { nodes } = await cdp.send('Memory.getDOMCounters');
  const heap = (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'JSHeapUsedSize').value;
  return { busyMsPer60Deltas: busy, domNodesInMemory: nodes, heapMb: Math.round(heap / 1048576) };
}

const browser = await chromium.launch({ headless: true });
try {
  if (measure) {
    for (const answerLocate of [false, true]) {
      const run = await session(browser, { answerLocate });
      console.log(answerLocate ? 'unloading' : 'keeping everything', JSON.stringify({ elements: run.nodes, seconds: run.seconds, ...await cost(run) }));
      await run.page.close();
    }
  } else {
    const { page, problems, send, messages, located, nodes } = await session(browser, { answerLocate: true });
    assert.ok(located >= 1, 'a heavy chat asks the host where to cut');
    assert.ok(nodes < 14000, `the page stays light after ${TURNS} turns, has ${nodes} elements`);
    const state = () => page.evaluate(() => {
      const el = document.querySelector('#transcript');
      return { fromEnd: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop), first: Number(el.querySelector('[data-user-index]').dataset.userIndex), last: Number([...el.querySelectorAll('[data-user-index]')].at(-1).dataset.userIndex), turns: el.querySelectorAll(':scope > .turn').length };
    });
    await page.waitForFunction(() => { const el = document.querySelector('#transcript'); return el.scrollHeight - el.clientHeight - el.scrollTop <= 2; }, null, { timeout: 4000 })
      .catch(async () => assert.fail(`the newest reply stays in view, ${(await state()).fromEnd}px off`));
    const settled = await state();
    assert.equal(settled.last, TURNS - 1);
    assert.ok(settled.turns >= 12);

    // A reaction on the newest reply names its stored message, although the page never saw the first hundred.
    await page.locator('.msg-assistant[data-reply-reactable="1"]').last().locator('.msg-body').click({ button: 'right' });
    await page.locator('.image-context-menu').getByRole('menuitem', { name: 'React' }).click();
    await page.locator('.reply-react-picker .reply-react-opt[data-emoji="👎"]').click();
    const reaction = await page.evaluate(() => window.sent.findLast((m) => m.type === 'setReplyReaction'));
    assert.equal(messages[reaction.messageIndex]?.text, reply(TURNS - 1), 'the reaction belongs to the newest reply');
    assert.equal(reaction.assistantIndex, undefined, 'a count of what the page happens to have loaded is never sent');

    // Scrolling up brings the turns back, in order and without a hole.
    await page.evaluate(() => { document.querySelector('#transcript').scrollTop = 600; });
    await page.evaluate(() => { document.querySelector('#transcript').scrollTop = 200; });
    await page.waitForFunction(() => window.sent.some((m) => m.type === 'requestChatHistory'));
    const request = await page.evaluate(() => window.sent.findLast((m) => m.type === 'requestChatHistory'));
    assert.equal(messages[request.before].text, `Review change ${settled.first}`, 'the next page ends where the loaded part begins');
    await send({ type: 'chatHistory', chatId: CHAT, requestId: request.requestId, ...historyPage(messages, request.before), rangeStart: 0, rangeEnd: request.before });
    const indexes = await page.evaluate(() => [...document.querySelectorAll('#transcript [data-user-index]')].map((el) => Number(el.dataset.userIndex)));
    assert.deepEqual(indexes, Array.from({ length: indexes.length }, (_, i) => indexes[0] + i), 'turns come back in order');
    assert.equal(indexes.at(-1), TURNS - 1);

    // The reader's own wheel still lets go at once, even while a new message glides in.
    await page.evaluate(() => { const el = document.querySelector('#transcript'); el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(100);
    await send({ type: 'userMessage', text: 'Next', clientTurnId: 'next', at: new Date().toISOString() });
    await page.mouse.move(400, 300);
    await page.mouse.wheel(0, -500);
    await send({ type: 'delta', agent: 'claude', model: 'claude', text: reply(1) });
    await page.waitForTimeout(500);
    assert.ok((await state()).fromEnd > 200, 'scrolling up stops following');

    // A reader further up is left alone: finishing a turn unloads nothing.
    await page.evaluate(() => { window.sent.length = 0; });
    await send({ type: 'turn_complete', agent: 'claude' });
    assert.equal(await page.evaluate(() => window.sent.some((m) => m.type === 'locateUserTurn')), false);
    assert.deepEqual(problems, []);
    console.log(`long session ok (${nodes} elements after ${TURNS} turns)`);
  }
} finally { await browser.close(); }
