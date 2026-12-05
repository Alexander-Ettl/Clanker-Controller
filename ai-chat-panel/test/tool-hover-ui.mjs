import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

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
} finally { await browser.close(); }
console.log('ok');
