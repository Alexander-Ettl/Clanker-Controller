// Antigravity's manage_task cards: named for what they do, the task's command and id on the row, its state on the right, and a
// stop that came after the task had ended shown calmly instead of as a failure.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const out = path.resolve(process.argv[2] || 'out/ui-review/manage-task');
await fs.mkdir(out, { recursive: true });
const send = (page, data) => page.evaluate((message) => window.dispatchEvent(new MessageEvent('message', { data: message })), data);
const browser = await chromium.launch({ headless: true });
try {
  for (const light of [false, true]) {
    const { page, problems } = await openChat(browser, { width: 640, height: 520 });
    if (light) await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    await page.evaluate(() => { document.body.dataset.detailLevel = '4'; }); // every step on its own row
    await send(page, { type: 'userMessage', text: 'check the build' });
    const card = async (id, name, command, output, error = false) => {
      await send(page, { type: 'tool_start', toolId: id, name, command, agent: 'gemini' });
      await send(page, { type: 'tool_end', toolId: id, output, error, agent: 'gemini' });
    };
    await card('r', 'run_command', 'npm run check', 'Tool is running as a background task with task id: c/task-140');
    await card('s', 'manage_task', 'status npm run check (task-140)', 'Task: c/task-140\nStatus: RUNNING\nLog: file:///x/task-140.log');
    await card('d', 'manage_task', 'status npm run check (task-140)', 'Task: c/task-140\nStatus: DONE');
    await card('k', 'manage_task', 'kill npm run check (task-140)', 'cannot kill task "c/task-140": task is not running (status: DONE)', true);
    await page.waitForTimeout(250);
    const rows = page.locator('.tool-task');
    assert.equal(await rows.count(), 3);
    assert.deepEqual(await rows.locator('.tool-name').allTextContents(), ['Check task', 'Check task', 'Stop task']);
    assert.deepEqual(await rows.locator('.tool-meta').allTextContents(), ['Running', 'Finished', 'Already finished']);
    assert.equal(await rows.nth(0).locator('.tool-label').textContent(), 'npm run checktask-140');
    assert.equal(await rows.nth(2).evaluate((el) => el.classList.contains('is-error')), false, 'a late stop is not a failure');
    const boxes = (await Promise.all((await rows.all()).map((row) => row.boundingBox()))).filter(Boolean);
    const top = Math.min(...boxes.map((b) => b.y)), bottom = Math.max(...boxes.map((b) => b.y + b.height));
    await page.screenshot({ path: path.join(out, `cards-${light ? 'light' : 'dark'}.png`), clip: { x: boxes[0].x - 4, y: top - 4, width: boxes[0].width + 8, height: bottom - top + 8 } });
    assert.deepEqual(problems.filter((p) => p.kind === 'page-error'), []);
    await page.close();
  }
} finally { await browser.close(); }
console.log('manage-task cards: ok');
