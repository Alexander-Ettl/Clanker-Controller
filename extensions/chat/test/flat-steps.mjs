// Steps and the checklist read as flat rows on the transcript (Atlas v0.3): no card around them, no icon chip, no divider boxes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const send = (page, data) => page.evaluate((message) => window.dispatchEvent(new MessageEvent('message', { data: message })), data);
const out = process.argv[2] || 'out/ui-review/flat-steps';
const tag = process.argv[3] || 'after';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 560, height: 640, scale: 2 });
    if (theme === 'light') await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    await page.evaluate(() => { document.body.dataset.detailLevel = '5'; });
    await page.clock.resume();
    await send(page, { type: 'userMessage', text: 'Add skeleton loading' });
    await send(page, { type: 'routing', agentId: 'gemini', modelLabel: 'Gemini' });
    await send(page, { type: 'tool_start', toolId: 'plan1', name: 'update_steps', command: 'Verify behavior, tests, and visual screenshots (4/4)', agent: 'gemini' });
    await send(page, { type: 'tool_end', toolId: 'plan1', output: '✓ Add skeleton builders for media and CAD previews\n✓ Show image skeletons and stabilize scroll layout\n✓ Style Liquid Glass skeletons across themes\n▸ Verify behavior, tests, and visual screenshots', agent: 'gemini' });
    await send(page, { type: 'tool_start', toolId: 'e1', name: 'edit_file', command: 'ai-chat-panel/media/style.css', file: 'ai-chat-panel/media/style.css', diff: '+a\n-b', agent: 'gemini' });
    await send(page, { type: 'tool_end', toolId: 'e1', output: 'updated', agent: 'gemini' });
    await send(page, { type: 'tool_start', toolId: 'b1', name: 'bash', command: 'export PATH="$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | tail -n 1):$PATH" && npm run check', agent: 'gemini' });
    await send(page, { type: 'tool_end', toolId: 'b1', output: 'ok', agent: 'gemini' });
    await send(page, { type: 'tool_start', toolId: 'r1', name: 'read_file', command: 'ai-chat-panel/media/main.js', file: 'ai-chat-panel/media/main.js', agent: 'gemini' });
    await send(page, { type: 'tool_end', toolId: 'r1', output: 'x', agent: 'gemini' });
    await page.waitForTimeout(500);
    await page.locator('.tool-card:not(.tool-todo) > summary').nth(1).click(); // open the shell step to see its body
    await page.waitForTimeout(400);

    if (tag === 'after') {
      for (const card of await page.locator('.tool-card').all()) {
        const cs = await card.evaluate((el) => { const s = getComputedStyle(el); return { border: s.borderTopWidth, bg: s.backgroundColor, img: s.backgroundImage, shadow: s.boxShadow }; });
        assert.equal(cs.border, '0px', `no border (${theme})`);
        assert.equal(cs.bg, 'rgba(0, 0, 0, 0)', `no fill (${theme})`);
        assert.equal(cs.img, 'none', `no sheen (${theme})`);
        assert.equal(cs.shadow, 'none', `no shadow (${theme})`);
      }
      assert.equal(await page.locator('.tool-icon').first().evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', 'no icon chip');
      assert.equal(await page.locator('.tool-todo .tool-name').first().textContent(), 'Update To-Dos', `update_steps renders as Update To-Dos (${theme})`);
    }
    await page.locator('.turn').last().screenshot({ path: `${out}/steps-${tag}-${theme}.png` });
    assert.deepEqual(problems, []);
    await page.close();
  }
  // Narrow window: a failed step, a folded group and a closed checklist stay flat and readable.
  {
    const { page, problems } = await openChat(browser, { width: 390, height: 560, scale: 2 });
    await page.evaluate(() => { document.body.dataset.detailLevel = '5'; });
    await page.clock.resume();
    await send(page, { type: 'userMessage', text: 'Run the checks' });
    await send(page, { type: 'routing', agentId: 'claude', modelLabel: 'Claude' });
    await send(page, { type: 'thought', text: 'Plan the run.', agent: 'claude' });
    for (const [id, cmd] of [['a', 'npm run check'], ['b', 'npm test']]) {
      await send(page, { type: 'tool_start', toolId: id, name: 'bash', command: cmd, agent: 'claude' });
      await send(page, { type: 'tool_end', toolId: id, output: id === 'b' ? 'Error: 2 failed' : 'ok', error: id === 'b', agent: 'claude' });
    }
    await send(page, { type: 'thought', text: 'Now read the failure.', agent: 'claude' });
    await send(page, { type: 'tool_start', toolId: 'p', name: 'update_steps', command: 'Fix the failing tests (2/3)', agent: 'claude' });
    await send(page, { type: 'tool_end', toolId: 'p', output: '✓ Run the checks\n▸ Fix the failing tests\n○ Re-run everything', agent: 'claude' });
    await send(page, { type: 'tool_start', toolId: 'q', name: 'read_file', command: 'src/a.js', file: 'src/a.js', agent: 'claude' });
    await send(page, { type: 'tool_end', toolId: 'q', output: 'x', agent: 'claude' });
    await page.waitForTimeout(600);
    await page.locator('.turn').last().screenshot({ path: `${out}/steps-${tag}-narrow.png` });
    assert.deepEqual(problems, []);
  }
  console.log('flat-steps ok');
} finally { await browser.close(); }
