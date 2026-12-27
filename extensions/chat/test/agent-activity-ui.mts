// Cards of parallel agents say what each agent does right now: the tool, what it works on, and what comes between tools.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const output = path.resolve(process.env.CLANKER_AGENT_ACTIVITY_OUT || 'out/ui-review/agent-activity');
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 900, height: 700, sidebar: true, reducedEffects: true });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate((t) => { document.body.classList.remove('vscode-dark', 'vscode-light'); document.body.classList.add(`vscode-${t}`); }, theme);
    const send = (data: unknown) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const now = await page.evaluate(() => Date.now());
    await send({ type: 'chatLoaded', chat: { id: 'example-activity', modelId: 'auto', messages: [] } });
    await send({ type: 'detailLevel', level: 3 });
    await send({ type: 'userMessage', text: 'Compare the three layouts.' });
    await send({ type: 'delta', text: 'Three agents are looking at the layouts.', model: 'claude' });
    const agents = [['claude', 'claude-opus-5-5', 'Check spacing'], ['codex', 'gpt-6.1-sol', 'Check keyboard use'], ['gemini', 'gemini-4-neon', 'Compare competitors']];
    for (const [agent, model, description] of agents) await send({ type: 'subagent_start', id: agent, agent, model, description, at: now - 5000 });
    const event = (id: string, ev: Record<string, unknown>) => send({ type: 'subagent_event', id, agent: id, event: ev });
    const start = (id: string, toolId: string, name: string, more: Record<string, unknown>) => event(id, { type: 'tool_start', toolId, name, ...more });
    const end = (id: string, toolId: string, more = {}) => event(id, { type: 'tool_end', toolId, error: false, ...more });
    const show = async (ms = 1100) => {
      await page.clock.runFor(ms);
      return page.evaluate(() => [...document.querySelectorAll('#transcript .ia-col')].map((col) => {
        const text = (name: string) => { const el = col.querySelector<HTMLElement>(name)!; return el.hidden || getComputedStyle(el).display === 'none' ? '' : el.textContent; };
        return [col.querySelector('.ia-col-meta .ia-spinner')!.getAttribute('activity'), text('.ia-col-status-label'), text('.ia-col-detail')].join(' | ');
      }));
    };
    const shot = (name: string) => page.locator('#transcript .ia-group').screenshot({ path: path.join(output, `${name}-${theme}.png`), animations: 'disabled' });

    assert.deepEqual(await show(), Array(3).fill('working | Thinking | '));
    await start('claude', 'a1', 'Read', { command: 'extensions/chat/media/style.css' });
    await start('codex', 'b1', 'bash', { command: 'npm test -- keyboard' });
    await start('gemini', 'c1', 'web_search', { command: 'agent status design' });
    assert.deepEqual(await show(), ['read | Reading | style.css', 'test | Running tests | ', 'web | Web search | agent status design']);
    await shot('tools');
    assert.match((await page.locator('.ia-col-btn').nth(1).getAttribute('title'))!, /Running tests: npm test -- keyboard/, 'the command itself is in the tooltip');
    await send({ type: 'detailLevel', level: 4 });
    assert.equal((await show())[1], 'test | Running tests | npm test -- keyboard', 'and in the card from detail level 4 on, as in the chat');
    await send({ type: 'detailLevel', level: 3 });

    // A bridged agent reports a quick step's start and end together. It must not read as "Thinking".
    await end('claude', 'a1');
    await start('claude', 'a2', 'Edit', { command: 'extensions/chat/media/place-menu.css' });
    await end('claude', 'a2');
    await event('codex', { type: 'tool_progress', toolId: 'b1', text: '12 of 40' });
    await end('gemini', 'c1');
    await event('gemini', { type: 'thought', text: '**Comparing three status lines**\n\nThe second one names the tool.' });
    assert.deepEqual(await show(), ['read | Reading results | place-menu.css', 'test | Running tests | ', 'working | Thinking | Comparing three status lines']);
    await shot('between');
    await event('gemini', { type: 'delta', text: 'First part.\n\nThe second layout is the clearest.' });
    assert.equal((await show())[2], 'writing | Writing | The second layout is the clearest.');
    assert.deepEqual((await show(5000)).filter((_, i) => i !== 1), ['plan | Planning next step | ', 'working | Thinking | ']);
    assert.equal((await show(9000))[0], 'working | Thinking | ');

    // Minutes in one command are work; minutes without anything are not.
    assert.deepEqual((await show(120_000)).slice(0, 2), ['working |  | ', 'test | Running tests | ']);
    assert.equal(await page.locator('.ia-col').first().locator('.ia-col-meta-text').textContent(), 'Quiet');

    // Narrow: the detail has its own line, and nothing sticks out.
    await start('claude', 'a3', 'mcp__clanker__clanker_present', { command: 'chart of the three layouts' });
    await start('gemini', 'c2', 'WebFetch', { command: 'https://www.example.com/a/very/long/page?x=1' });
    await end('codex', 'b1');
    await start('codex', 'b2', 'bash', { command: 'git diff --stat' });
    await page.setViewportSize({ width: 390, height: 700 });
    const narrow = await show();
    assert.deepEqual(narrow, ['chart | Clanker present | chart of the three layouts', 'diff | Viewing diff | ', 'web | Reading web | example.com']);
    const fits = await page.evaluate(() => [...document.querySelectorAll('#transcript .ia-col-btn')].map((btn) => {
      const box = btn.getBoundingClientRect();
      const [label, detail] = ['.ia-col-status-label', '.ia-col-detail'].map((name) => btn.querySelector(name)!.getBoundingClientRect());
      return { inside: [label, detail].every((r) => !r.width || (r.left >= box.left && r.right <= box.right + 0.5)), below: !detail.width || detail.top >= label.bottom - 1 };
    }));
    assert.ok(fits.every((f) => f.inside && f.below), JSON.stringify(fits));
    await shot('narrow');

    // The composer's sign and the agents window agree with the card.
    await page.locator('.ia-col-btn').first().click();
    await page.clock.runFor(1100);
    assert.equal(await page.locator('#agentsModal .agents-tab .agents-rail-state dot-matrix').first().getAttribute('activity'), 'chart');
    await page.keyboard.press('Escape');

    // More than four agents share one short line each; a single agent has it in its row.
    await page.setViewportSize({ width: 900, height: 700 });
    for (const id of ['d4', 'd5']) await send({ type: 'subagent_start', id, agent: 'gemini', model: 'gemini-4-neon', description: `Look at ${id}`, at: now });
    await send({ type: 'subagent_event', id: 'd4', agent: 'gemini', event: { type: 'tool_start', toolId: 'd', name: 'read_file', command: 'docs/features.md' } });
    await page.clock.runFor(1100);
    assert.equal(await page.locator('.ia-col[data-agent-id="d4"] .ia-col-swarm-sub').textContent(), 'Gemini 4 Neon · Reading features.md');
    await shot('swarm');
    for (const id of ['d4', 'd5']) await send({ type: 'subagent_end', id, agent: 'gemini', output: 'Done.' });

    for (const [id] of agents) await send({ type: 'subagent_end', id, agent: id, output: 'Done.' });
    await page.clock.runFor(1100);
    assert.equal(await page.locator('#transcript .ia-col-detail:not([hidden])').count(), 0, 'a finished agent works on nothing');
    await send({ type: 'chatLoaded', chat: { id: 'example-single', modelId: 'auto', messages: [] } });
    await send({ type: 'userMessage', text: 'Check the spacing.' });
    await send({ type: 'subagent_start', id: 'one', agent: 'claude', model: 'claude-opus-5-5', description: 'Check spacing', at: await page.evaluate(() => Date.now()) });
    await send({ type: 'subagent_event', id: 'one', agent: 'claude', event: { type: 'tool_start', toolId: 'o', name: 'Grep', command: 'row-gap' } });
    await page.clock.runFor(1100);
    const single = page.locator('#transcript .ia-single');
    assert.match(await single.locator('.ia-status-pill').innerText(), /Searching\s*row-gap/);
    await single.screenshot({ path: path.join(output, `single-${theme}.png`), animations: 'disabled' });
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('PASS agent activity');
} finally { await browser.close(); }
