import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = process.env.COMPACT_ACTIVITY_OUT;
if (out) fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const { theme, width } of [
    { theme: 'dark', width: 390 }, { theme: 'light', width: 390 },
    { theme: 'dark', width: 250 }, { theme: 'light', width: 250 },
  ] as const) {
    const { page, problems } = await openChat(browser, { width, height: 600, scale: 2 });
    const send = (data: object) => page.evaluate(msg => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
        document.documentElement.style.setProperty('--vscode-editor-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-sideBar-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-editor-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-foreground', '#1f1f1f');
      });
    }
    await send({ type: 'detailLevel', level: 1 });
    await send({ type: 'statusWording', mode: 'emote' });

    const pill = page.locator('#transcript .msg-pending');
    const emote = pill.locator('.pending-emote');
    const live = pill.locator('.pending-live');
    const breath = () => emote.evaluate(el => getComputedStyle(el).animationName);
    // The endless motion only, not the one-off entrance and emoji swap.
    const animations = () => pill.evaluate(el => el.getAnimations({ subtree: true }).map(a => (a as CSSAnimation).animationName).filter(name => name && name !== 'pending-in'));

    // The emoji stands alone on the chat surface: no capsule, no rim, inside the panel.
    async function checkBare(active: boolean) {
      const look = await pill.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const text = el.querySelector('.pending-emote')!.getBoundingClientRect();
        const css = getComputedStyle(el);
        return {
          x: box.x, right: box.right, h: (el as HTMLElement).offsetHeight, textLeft: text.left, textRight: text.right, htmlWidth: document.documentElement.clientWidth,
          border: css.borderTopWidth, background: `${css.backgroundImage} ${css.backgroundColor}`, shadow: css.boxShadow, blur: css.backdropFilter,
          rim: getComputedStyle(el, '::before').content,
        };
      });
      assert.ok(look.x >= 0 && look.right <= look.htmlWidth, JSON.stringify(look));
      assert.ok(look.textLeft > look.x && look.textRight < look.right);
      assert.equal(look.h, 22);
      assert.deepEqual([look.border, look.background, look.shadow, look.blur, look.rim], ['0px', 'none rgba(0, 0, 0, 0)', 'none', 'none', 'none']);
      assert.equal(await pill.locator('.pending-glyph').isVisible(), false);
      assert.equal(await breath(), active ? 'compact-emote-breathe' : 'none');
    }

    async function shot(state: string) {
      if (!out || width !== 390) return;
      const bounds = await pill.boundingBox();
      assert.ok(bounds);
      await page.screenshot({ path: path.join(out, `${theme}-${state}.png`), clip: {
        x: Math.max(0, Math.floor(bounds.x) - 6), y: Math.max(0, Math.floor(bounds.y) - 7), width: 74, height: 44,
      } });
    }

    // An approved but not started prompt shows a stationary, distinct cue.
    await send({ type: 'startWaiting', source: 'turn', stage: 'loading', label: 'Getting ready' });
    await pill.waitFor({ state: 'visible' });
    assert.equal(await live.textContent(), 'Getting ready');
    await checkBare(false);
    assert.deepEqual(await animations(), []);
    await shot('waiting');
    await send({ type: 'startWaiting', source: 'turn' });
    await page.clock.runFor(250);
    await pill.waitFor({ state: 'detached' });

    const now = () => page.evaluate(() => Date.now());
    await send({
      type: 'chatLoaded',
      chat: { id: `compact-activity-${theme}`, modelId: 'auto', messages: [{ role: 'user', text: 'Check the Clanker inbox.' }] },
      running: { agentId: 'claude', startedAt: (await now()) - 500 },
    });
    await pill.waitFor({ state: 'visible' });
    assert.equal(await emote.textContent(), '💡');
    assert.equal(await live.textContent(), 'Working');
    // Bridge words in shell arguments/output do not count as bridge contacts.
    await send({ type: 'tool_start', toolId: 'shell-1', name: 'Bash', command: 'echo clanker_read_file', output: 'clanker_send_message', startedAt: (await now()) - 3000 });
    await page.clock.runFor(3400);
    assert.equal(await emote.textContent(), '🚀');
    assert.equal(await live.textContent(), 'Running command');
    await shot('command');
    assert.equal(await pill.locator('.pending-detail').textContent(), '');
    await send({ type: 'tool_end', toolId: 'shell-1', name: 'Bash', output: '' });
    await send({ type: 'tool_start', toolId: 'bridge-1', name: 'mcp__clanker__clanker_check_messages', startedAt: (await now()) - 3000 });
    assert.equal(await live.textContent(), 'Running command', 'automatic emotes still dwell during a tool change');
    await page.clock.runFor(3200);
    assert.equal(await emote.textContent(), '📡');
    assert.equal(await live.textContent(), 'Contacting Clanker');
    assert.equal(await pill.getAttribute('tabindex'), '0');
    assert.equal(await pill.getAttribute('aria-label'), 'Contacting Clanker');
    await pill.focus();
    assert.equal(await pill.evaluate(el => document.activeElement === el && el.matches(':focus-visible')), true);
    await pill.blur();

    await checkBare(true);
    assert.deepEqual(await animations(), ['compact-emote-breathe']);
    await shot('working');
    if (out && width === 390) {
      // Sample actual browser-rendered phases; publish crops, not the fixture transcript.
      for (let frame = 0; frame < 16; frame++) {
        await pill.evaluate((el, phase) => {
          const motion = el.getAnimations({ subtree: true }).find(a => (a as CSSAnimation).animationName)!;
          motion.pause();
          motion.currentTime = phase * 1800 / 16;
        }, frame);
        await shot(`phase-${String(frame).padStart(2, '0')}`);
      }
      await pill.evaluate(el => el.getAnimations({ subtree: true }).forEach(a => a.play()));
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.deepEqual(await animations(), []);
    await checkBare(false);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    for (const [hide, show] of [
      [{ type: 'reducedEffects', enabled: true }, { type: 'reducedEffects', enabled: false }],
      [{ type: 'webviewVisibility', visible: false }, { type: 'webviewVisibility', visible: true }],
    ]) {
      await send(hide);
      assert.equal(await breath(), 'none');
      assert.deepEqual(await animations(), []);
      await send(show);
      assert.equal(await breath(), 'compact-emote-breathe');
    }

    for (const level of [2, 3, 4, 5]) {
      await send({ type: 'detailLevel', level });
      assert.notEqual(await breath(), 'compact-emote-breathe');
      assert.equal(await emote.textContent(), '🔌');
      const label = (await pill.locator('.pending-label').textContent())!;
      if (level === 2) assert.equal(label, 'Connecting');
      else assert.match(label, /^Running tool · /);
    }

    await send({ type: 'detailLevel', level: 1 });
    await send({ type: 'statusWording', mode: 'plain' });
    assert.notEqual(await breath(), 'compact-emote-breathe');
    await send({ type: 'statusWording', mode: 'emote' });
    assert.equal(await breath(), 'compact-emote-breathe');
    await send({ type: 'tool_end', toolId: 'bridge-1', name: 'mcp__clanker__clanker_check_messages', output: '' });
    await send({ type: 'turn_complete' });
    await pill.waitFor({ state: 'detached' });
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('compact-activity-ui passed: bare emoji at 390/250px, dark/light, working/waiting, motion, keyboard, detail 2–5');
} finally {
  await browser.close();
}
