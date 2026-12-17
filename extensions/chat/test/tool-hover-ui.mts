import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

// Resting the pointer on a closed step floats the view an opened card would show; nothing is clicked.
const out = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || 'out/ui-review/tool-hover');
await fs.mkdir(out, { recursive: true });
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#233a6b"/><circle cx="110" cy="90" r="50" fill="#f0b64a"/></svg>').toString('base64');
const browser = await chromium.launch({ headless: true });
try {
  for (const [width, light] of [[760, false], [380, true]]) {
    const { page, problems } = await openChat(browser, { width, height: 700 });
    if (light) await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    const send = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
    await send({ type: 'chatLoaded', chat: { id: 'hover', modelId: 'auto', messages: [] } });
    await send({ type: 'routing', agentId: 'claude' });
    let n = 0;
    const tool = async (name, command, output, extra = {}) => {
      const toolId = `t${++n}`;
      await send({ type: 'tool_start', name, command, toolId });
      await send({ type: 'tool_end', toolId, output, ...extra });
      return page.locator(`.tool-card[data-tool-id="${toolId}"]`);
    };
    const shell = await tool('Bash', 'cd ~/dev/scratch && python -c "import json,sys; print(json.dumps({1: 2}))"\nls -la', 'total 8\ndrwxr-xr-x 2 a a 4096 .\n-rw-r--r-- 1 a a 12 notes.txt\nerror: missing file');
    const read = await tool('Read', 'src/app.js', '10\tfunction a() {\n11\t  return 1;\n12\t}');
    const pic = await tool('Bash', 'render', 'done', { images: [{ mime: 'image/svg+xml', data: svg }] });
    const hover = page.locator('#tool-hover-card');
    const rowOf = card => card.locator('> summary');

    // Nothing shows right away; after a second it does.
    await rowOf(shell).hover();
    await page.waitForTimeout(400);
    assert.equal(await hover.isVisible(), false, 'no card before the wait is over');
    await hover.waitFor({ state: 'visible', timeout: 2500 });
    assert.equal(await shell.getAttribute('open'), null, 'hovering does not open the step');
    assert.match(await hover.locator('.th-name').textContent(), /Bash|Shell|Terminal|Run/i);
    assert.ok(await hover.locator('.tv-cmd').count(), 'the command is drawn as in an opened card');
    assert.match(await hover.locator('.tv-out').textContent(), /notes\.txt/);
    await page.waitForTimeout(250);
    await hover.screenshot({ path: path.join(out, `shell-${light ? 'light' : 'dark'}.png`) });

    // The next row switches after a short beat, not a full second.
    const t0 = Date.now();
    await rowOf(read).hover();
    await page.waitForFunction(() => document.querySelector('#tool-hover-card .th-sub')?.textContent.includes('app.js'), null, { timeout: 900 });
    assert.ok(Date.now() - t0 < 900);
    const inlineHead = await hover.evaluate((el) => {
      const name = el.querySelector('.th-top > .th-name')?.getBoundingClientRect();
      const sub = el.querySelector('.th-top > .th-sub.is-path.is-inline')?.getBoundingClientRect();
      return {
        inTop: Boolean(sub),
        sameRow: Boolean(name && sub && Math.abs(name.top - sub.top) <= 6),
        rightOfName: Boolean(name && sub && sub.left >= name.right),
      };
    });
    assert.deepEqual(inlineHead, { inTop: true, sameRow: true, rightOfName: true }, 'file path renders inline in the popup header');
    assert.deepEqual(await hover.locator('.tv-n').allTextContents(), ['10', '11', '12']);
    await page.waitForTimeout(250);
    await hover.screenshot({ path: path.join(out, `read-${light ? 'light' : 'dark'}.png`) });

    // Pictures are drawn.
    await rowOf(pic).hover();
    await page.waitForFunction(() => document.querySelector('#tool-hover-card .th-pictures img'), null, { timeout: 900 });
    assert.ok(await hover.locator('.th-pictures img').evaluate(img => img.complete && img.naturalWidth > 0));
    await page.waitForTimeout(250);
    await hover.screenshot({ path: path.join(out, `picture-${light ? 'light' : 'dark'}.png`) });

    // It never takes the pointer, stays on screen, and leaves with the pointer or Escape.
    const box = await hover.boundingBox();
    assert.equal(await hover.evaluate(el => getComputedStyle(el).pointerEvents), 'none');
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 700, 'it stays on screen');
    await page.mouse.move(2, 2);
    await hover.waitFor({ state: 'hidden', timeout: 1500 });
    await rowOf(read).hover();
    await hover.waitFor({ state: 'visible', timeout: 2500 });
    await page.keyboard.press('Escape');
    assert.equal(await hover.isVisible(), false);

    // An opened step shows no card, and clicking a row closes one.
    await read.evaluate(el => { el.open = true; });
    await rowOf(read).hover();
    await page.waitForTimeout(1300);
    assert.equal(await hover.isVisible(), false, 'an opened step does not float a copy');
    assert.deepEqual(problems, []);
    await page.close();
  }

  for (const [width, light] of [[860, false], [360, true]]) {
    const { page, problems } = await openChat(browser, { width, height: 700, sidebar: true, reducedEffects: light });
    if (light) await page.evaluate(() => {
      document.body.classList.remove('vscode-dark');
      document.body.classList.add('vscode-light');
      document.documentElement.style.setProperty('--vscode-editor-background', '#f7f7f7');
      document.documentElement.style.setProperty('--vscode-editor-foreground', '#202020');
    });
    const send = data => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), data);
    const chatId = 'running-command';
    await send({ type: 'chatLoaded', chat: { id: chatId, modelId: 'auto', messages: [] } });
    await send({ type: 'detailLevel', level: 1 });
    await send({ type: 'userMessage', text: 'Run the speech benchmark.' });
    await send({ type: 'routing', agentId: 'codex' });
    await send({ type: 'turnQueue', chatId, paused: false, turns: [
      { id: 'q1', text: 'Compare results for the slowest sample', modelId: 'auto', attachments: [] },
    ] });
    const command = 'node scripts/compare-dictation.mjs --fixtures test/fixtures/speech --languages en,de --out results/speech-benchmark.json\nnode scripts/report-dictation.mjs results/speech-benchmark.json';
    const startedAt = await page.evaluate(() => Date.now() - 15000);
    await send({ type: 'tool_start', name: 'shell', toolId: 'benchmark', command, startedAt });
    await send({ type: 'delta', text: 'The model comparison is still running.' });
    const status = page.locator('#transcript .msg-pending.is-tool');
    await status.waitFor();
    assert.equal(await page.locator('[data-tool-id="benchmark"]').isVisible(), false, 'the source command is folded');
    assert.equal(await status.locator('.pending-detail').getAttribute('title'), null, 'the native tooltip is gone');

    assert.equal(await status.locator('.pending-detail').isVisible(), false, 'the inline command is hidden at level 1');
    await status.hover();
    const hover = page.locator('#tool-hover-card');
    await hover.waitFor({ timeout: 2500 });
    assert.equal(await hover.locator('.th-top .tv-chip').textContent(), 'Running…');
    assert.match(await hover.locator('.tv-cmd').textContent(), /report-dictation\.mjs/);
    assert.equal(await hover.locator('.tv-bar').isVisible(), false, 'avoid repeating the running status before output arrives');
    const box = await hover.boundingBox();
    const anchor = await status.boundingBox();
    const transcript = await page.locator('#transcript').boundingBox();
    assert.ok(box.y + box.height <= anchor.y && box.x + box.width <= transcript.x + transcript.width, 'the preview clears the running row, composer, and rail');

    await send({ type: 'tool_progress', toolId: 'benchmark', output: 'Loading speech fixtures…\nProcessed 24 of 60 samples.' });
    await hover.locator('.tv-out').waitFor();
    assert.match(await hover.locator('.tv-out').textContent(), /Processed 24 of 60 samples/);
    const time = await hover.locator('.th-time').textContent();
    await page.waitForFunction(time => document.querySelector('.tool-hover .th-time')?.textContent !== time, time);
    await hover.screenshot({ path: path.join(out, `running-${light ? 'light' : 'dark'}.png`), animations: 'disabled' });

    await page.keyboard.press('Escape');
    assert.equal(await hover.isVisible(), false);
    await status.focus();
    await hover.waitFor({ timeout: 1500 });
    await send({ type: 'tool_end', toolId: 'benchmark', output: 'Benchmark finished.' });
    await hover.waitFor({ state: 'hidden' });
    assert.deepEqual(problems, []);
    await page.close();
  }
} finally { await browser.close(); }
console.log('ok');
