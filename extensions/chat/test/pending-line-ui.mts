// The status line at the end of a running turn: bare, on one line, and quick to move from one step to the next.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';
import dotMatrix from '../webview-src/scripts/dot-matrix.ts';

const out = process.env.PENDING_LINE_OUT;
if (out) fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const { theme, width } of [{ theme: 'dark', width: 640 }, { theme: 'light', width: 640 }, { theme: 'dark', width: 300 }] as const) {
    const { page, problems } = await openChat(browser, { width, height: 760, scale: 2 });
    const name = `${theme}-${width}`;
    const send = (data: object) => page.evaluate(msg => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const now = () => page.evaluate(() => Date.now());
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
        for (const [key, value] of [['editor-background', '#f2f1ed'], ['sideBar-background', '#f2f1ed'], ['editor-foreground', '#1f1f1f'], ['foreground', '#1f1f1f']]) {
          document.documentElement.style.setProperty(`--vscode-${key}`, value);
        }
      });
    }
    const line = page.locator('#transcript .msg-pending');
    // The dots move inside their own element, which a subtree query does not enter.
    await page.evaluate(() => { (window as any).motion = (el: Element) => [...el.getAnimations({ subtree: true }), ...el.querySelector('.pending-glyph')!.shadowRoot!.getAnimations()]; });
    const text = (part: string) => line.locator(`.pending-${part}`).textContent();
    async function shot(state: string) {
      if (!out) return;
      const box = (await line.boundingBox())!;
      await page.screenshot({ path: path.join(out, `${name}-${state}.png`), clip: { x: Math.max(0, box.x - 8), y: box.y - 6, width: Math.min(width - Math.max(0, box.x - 8), 440), height: box.height + 12 } });
    }
    /** Script-driven motion only (dots, words, clock); the endless CSS loops do not count. */
    const moving = () => line.evaluate(el => (window as any).motion(el).filter((a: Animation) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).length);
    const settled = () => page.waitForFunction(() => !(window as any).motion(document.querySelector('#transcript .msg-pending'))
      .some((a: Animation) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)), null, { polling: 20 });
    let id = 0;
    /** Starts a step and ends the one before it; its status takes over in the same tick, so motion can be read right away. */
    async function step(tool: string, command: string, at?: number) {
      const last = `step-${id}`;
      id += 1;
      const startedAt = (await now()) - 4000;
      return page.evaluate(({ msgs, freeze }) => {
        for (const data of msgs) window.dispatchEvent(new MessageEvent('message', { data }));
        document.dispatchEvent(new CustomEvent('clanker-webview-visibility')); // paints the status now instead of on the next second
        const el = document.querySelector('#transcript .msg-pending')!;
        const anims: Animation[] = (window as any).motion(el).filter((a: Animation) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition));
        const longest = Math.max(0, ...anims.map(a => Number(a.effect!.getComputedTiming().endTime)));
        if (freeze !== undefined) for (const a of anims) { a.pause(); a.currentTime = freeze; }
        return { count: anims.length, longest, label: el.querySelector('.pending-label')!.textContent, detail: el.querySelector('.pending-detail')!.textContent,
          cut: [...el.querySelectorAll('.pending-label, .pending-detail')].some(part => getComputedStyle(part).overflowX !== 'visible'),
          ghosts: [...el.querySelectorAll<HTMLElement>('.pending-ghost')].map(g => g.dataset.text) };
      }, { msgs: [
        { type: 'tool_start', toolId: `step-${id}`, name: tool, command, startedAt },
        ...(id > 1 ? [{ type: 'tool_end', toolId: last, output: 'ok' }] : []),
      ], freeze: at });
    }
    const resume = () => line.evaluate(el => (window as any).motion(el).forEach((a: Animation) => { if (a.playState === 'paused') a.play(); }));

    await send({ type: 'detailLevel', level: 4 });
    await send({ type: 'statusWording', mode: 'plain' });
    await send({
      type: 'chatLoaded',
      chat: { id: `pending-line-${name}`, modelId: 'auto', messages: [{ role: 'user', text: 'Fix the header parser.' }] },
      running: { agentId: 'claude', startedAt: (await now()) - 25_000 },
    });
    await line.waitFor({ state: 'visible' });
    assert.equal(await moving(), 0, 'a line that just appeared does not move on from an older text');
    await page.waitForFunction(() => !document.querySelector('.msg-pending.is-entering'), null, { polling: 20 });

    // One bare line in every mode, with the activity sign at the same place.
    const layout = () => line.evaluate((el) => {
      const css = getComputedStyle(el);
      const boxes = [...el.querySelectorAll('.pending-glyph, .pending-emote, .pending-label, .pending-detail, .pending-time, .pending-total-time')]
        .map(part => part.getBoundingClientRect()).filter(box => box.width);
      return {
        capsule: [css.borderTopWidth, css.backgroundImage, css.backgroundColor, css.boxShadow, css.backdropFilter],
        height: el.getBoundingClientRect().height,
        ordered: boxes.map(box => box.x),
        spread: Math.max(...boxes.map(box => Math.abs(box.y + box.height / 2 - (el.getBoundingClientRect().y + el.getBoundingClientRect().height / 2)))),
        right: el.getBoundingClientRect().right,
        overflow: document.querySelector('#transcript')!.scrollWidth - document.querySelector('#transcript')!.clientWidth,
      };
    });
    await step('read_file', 'src/parser.ts');
    await settled();
    const signs: number[] = [];
    for (const mode of ['plain', 'emote', 'expressive']) {
      await send({ type: 'statusWording', mode });
      await settled();
      const look = await layout();
      assert.deepEqual(look.capsule, ['0px', 'none', 'rgba(0, 0, 0, 0)', 'none', 'none'], mode);
      assert.ok(look.height <= 24 && look.spread < 3, `${mode}: one line ${JSON.stringify(look)}`);
      assert.ok(look.right <= width && look.overflow <= 0, `${mode}: inside the panel ${JSON.stringify(look)}`);
      signs.push(look.ordered[0]);
      const order = await line.evaluate(el => ['label', 'detail', 'time', 'total-time'].map(part => el.querySelector(`.pending-${part}`)!.getBoundingClientRect()).filter(box => box.width).map(box => box.x));
      assert.deepEqual(order, [...order].sort((a, b) => a - b), `${mode}: what, on what, how long`);
      await shot(mode);
    }
    assert.ok(Math.max(...signs) - Math.min(...signs) < 1.5, `the sign keeps its place: ${signs}`);
    assert.equal(await text('detail'), 'parser.ts', 'a file goes by its name, not run together with its folder');

    // Dots fly, words swap, all within 0.35s; the text is the new one from the first frame.
    await send({ type: 'statusWording', mode: 'plain' });
    await settled();
    const search = await step('grep', 'parseHeader', 110);
    assert.ok(search.count >= 9, `every dot and word moves: ${search.count}`);
    assert.ok(search.longest <= 350, `quick: ${search.longest}ms`);
    assert.equal(search.detail, 'parseHeader');
    assert.ok(search.label!.startsWith('Running tool · '), search.label!);
    assert.equal(search.ghosts.length, 2, JSON.stringify(search));
    assert.equal(search.cut, false, 'the leaving text is not clipped by the box of the new one');
    assert.ok(!search.ghosts.some(ghost => ghost!.includes('Running')), 'words that stay keep still');
    await shot('moving');
    await resume();
    await settled();
    assert.equal(await line.locator('.pending-ghost, .pending-part').count(), 0, 'nothing is left behind');
    assert.equal(await line.locator('.pending-glyph circle').count(), dotMatrix.svgFor('search').split('<circle').length - 1);
    // Interrupted halfway, the next step still ends clean.
    await step('edit_file', 'src/parser.ts');
    await step('read_file', 'src/lexer.ts');
    assert.equal(await text('detail'), 'lexer.ts');
    await settled();
    assert.equal(await line.locator('.pending-ghost, .pending-part').count(), 0);

    // The clock ticks without moving.
    const before = await text('time');
    await page.clock.runFor(1100);
    assert.notEqual(await text('time'), before);
    assert.equal(await moving(), 0, 'a tick is no step');

    // The emoji turns into the next one.
    await send({ type: 'statusWording', mode: 'emote' });
    await settled();
    const emoji = await step('grep', 'parseHeader', 60);
    assert.ok(emoji.ghosts.length >= 2 && emoji.longest <= 350);
    await shot('emoji-moving');
    await resume();
    await settled();

    // No motion where it is unwanted.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal((await step('read_file', 'src/parser.ts')).count, 0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await send({ type: 'reducedEffects', enabled: true });
    assert.equal((await step('grep', 'parseHeader')).count, 0);
    await send({ type: 'reducedEffects', enabled: false });

    // A long command gives way to the clock instead of leaving the panel.
    await step('run_command', 'node scripts/compare-dictation.mjs --input recordings/2026 --output reports/dictation --verbose');
    await settled();
    const long = await layout();
    assert.ok(long.right <= width && long.overflow <= 0 && long.height <= 24, JSON.stringify(long));
    assert.equal(await line.locator('.pending-time').isVisible(), true);
    assert.equal(await line.locator('.pending-label').evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().width >= (() => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().width;
    })() - 0.02), true, 'the command gives way, not the label');
    await shot('long');

    // Loading before a turn: same line, with a thin bar; its percentage counts up in place.
    await send({ type: 'turn_complete' });
    await line.waitFor({ state: 'detached' });
    await send({ type: 'startWaiting', source: 'turn', stage: 'loading', label: 'Loading model', progress: 0.4 });
    await line.waitFor({ state: 'visible' });
    await send({ type: 'startWaiting', source: 'turn', stage: 'loading', label: 'Loading model', progress: 0.62 });
    assert.equal(await text('detail'), 'Loading model 62%');
    assert.equal(await moving(), 0);
    await shot('loading');
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('pending-line-ui passed: bare single line, dots, words, emoji, clock, reduced motion, narrow panel');
} finally {
  await browser.close();
}
