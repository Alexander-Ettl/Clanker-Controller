// Before/after chart: a dashed arrow runs from "before" to "after", its dashes travel towards the head, and the
// exported SVG and reduced motion keep a still arrow.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = process.env.DUMBBELL_OUT;
if (out) await fs.mkdir(out, { recursive: true });
const spec = { type: 'chart', variant: 'dumbbell', title: 'Benchmark time before and after (sum of all cases)', data: [
  { label: 'All 40 cases', before: 1256, after: 474, unit: ' s', delta: '-62%' },
  { label: 'Contact without friction (6)', before: 384, after: 100, unit: ' s', delta: '-74%' },
  { label: 'Got slower', before: 300, after: 900, unit: ' s', positive: false },
  { label: 'Nearly the same', before: 512, after: 500, unit: ' s' },
  { label: 'A short step', before: 560, after: 480, unit: ' s' },
  { label: 'Same', before: 360, after: 360, unit: ' s' },
] };

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  await Promise.all(([['dark', 780], ['light', 780], ['dark', 360]] as const).map(async ([theme, width]) => {
    const { page, problems } = await openChat(browser, { width, height: 900, scale: 2, realTime: true });
    const send = (data: object) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate((t) => { document.body.classList.remove('vscode-light', 'vscode-dark'); document.body.classList.add('vscode-' + t); }, theme);
    await send({ type: 'userMessage', text: 'Show the timings' });
    await send({ type: 'delta', text: '```clanker-ui\n' + JSON.stringify(spec) + '\n```' });
    await send({ type: 'turn_complete' });
    const card = page.locator('.cui-variant-dumbbell');
    await card.waitFor();

    if (out) await card.screenshot({ path: path.join(out, `${theme}-${width}.png`) });
    const rows = await card.locator('.cui-dumbbell-row').evaluateAll((all) => all.map((row) => {
      const mid = (sel: string) => { const b = row.querySelector(sel)!.getBoundingClientRect(); return b.x + b.width / 2; };
      const head = row.querySelector('.cui-dumbbell-head');
      const strip = row.querySelector('.cui-dumbbell-flow svg');
      const shown = (node: Element | null) => Boolean(node && getComputedStyle(node).visibility === 'visible');
      let travel = 0;
      if (strip) {
        const [motion] = strip.getAnimations();
        motion.pause();
        motion.currentTime = 100; const early = strip.getBoundingClientRect().x;
        motion.currentTime = 600; travel = strip.getBoundingClientRect().x - early;
        motion.play();
      }
      return { before: mid('.is-before'), after: mid('.is-after'), head: shown(head) ? mid('.cui-dumbbell-head') : null, dashes: shown(strip), travel };
    }));
    for (const row of rows) {
      if (row.head === null) continue;
      assert.ok(Math.abs(row.head - row.after) < Math.abs(row.head - row.before) || Math.abs(row.after - row.before) < 36, `the head sits at "after": ${JSON.stringify(row)}`);
      assert.equal(Math.sign(row.travel), Math.sign(row.after - row.before), `the dashes travel towards "after": ${JSON.stringify(row)}`);
    }
    assert.ok(rows.slice(0, 3).every((row) => row.head !== null && row.dashes), 'long spans have dashes and a head');
    assert.deepEqual([rows[5].head, rows[5].dashes], [null, false], 'no change, no arrow');

    assert.equal(await card.evaluate((el) => el.scrollWidth > el.clientWidth + 1), false, 'nothing sticks out');
    await card.click({ button: 'right', position: { x: 40, y: 10 } });
    await page.getByRole('menuitem', { name: 'Download SVG' }).click();
    await page.waitForFunction(() => (window as any).sent.some((m: any) => m.type === 'downloadAttachment'));
    const url: string = await page.evaluate(() => (window as any).sent.findLast((m: any) => m.type === 'downloadAttachment').dataUrl);
    const svg = Buffer.from(url.split(',')[1], 'base64').toString('utf8');
    const count = (part: RegExp) => (svg.match(part) || []).length;
    assert.equal(count(/stroke-dasharray="5, 8"/g), rows.filter((row) => row.dashes).length, 'the file has the dashes');
    assert.equal(count(/ d="M[27] 1\.5L/g), rows.filter((row) => row.head !== null).length, 'and the heads');
    if (out) await fs.writeFile(path.join(out, `${theme}-${width}.svg`), svg);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await card.evaluate((el) => el.getAnimations({ subtree: true }).length), 0, 'reduced motion rests the dashes');
    assert.equal(await card.locator('.cui-dumbbell-head').first().isVisible(), true);
    assert.deepEqual(problems, []);
    await page.close();
  }));
} finally { await browser.close(); }
console.log('Before/after arrows passed.');
