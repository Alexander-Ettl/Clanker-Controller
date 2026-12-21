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
    const rimStyle = (property: string) => pill.evaluate((el, prop) => getComputedStyle(el, '::before').getPropertyValue(prop), property);
    const animations = () => pill.evaluate(el => el.getAnimations({ subtree: true }).map(a => (a as CSSAnimation).animationName));

    async function checkRim(active: boolean) {
      const geometry = await pill.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const text = el.querySelector('.pending-emote')!.getBoundingClientRect();
        return {
          x: box.x, right: box.right, w: box.width, h: box.height,
          radius: parseFloat(getComputedStyle(el).borderTopLeftRadius),
          textLeft: text.left, textRight: text.right, htmlWidth: document.documentElement.clientWidth,
        };
      });
      assert.ok(geometry.x >= 0 && geometry.right <= geometry.htmlWidth && geometry.radius >= geometry.h / 2, JSON.stringify(geometry));
      assert.ok(geometry.textLeft > geometry.x && geometry.textRight < geometry.right);
      assert.equal(geometry.h, 30);
      assert.equal(geometry.w, 62);
      assert.equal(await pill.locator('.pending-orb').isVisible(), false);
      assert.equal((await rimStyle('background-image')).includes('conic-gradient'), active);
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
    await checkRim(false);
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

    await checkRim(true);
    assert.deepEqual(await animations(), ['compact-rim-turn']);
    await shot('working');
    if (out && width === 390) {
      // Sample actual browser-rendered phases; publish crops, not the fixture transcript.
      for (let frame = 0; frame < 16; frame++) {
        await pill.evaluate((el, phase) => {
          const motion = el.getAnimations({ subtree: true })[0];
          motion.pause();
          motion.currentTime = phase * 3400 / 16;
        }, frame);
        await shot(`phase-${String(frame).padStart(2, '0')}`);
      }
      await pill.evaluate(el => el.getAnimations({ subtree: true })[0].play());
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.deepEqual(await animations(), []);
    await checkRim(true);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    for (const [hide, show] of [
      [{ type: 'reducedEffects', enabled: true }, { type: 'reducedEffects', enabled: false }],
      [{ type: 'webviewVisibility', visible: false }, { type: 'webviewVisibility', visible: true }],
    ]) {
      await send(hide);
      assert.equal(await rimStyle('animation-name'), 'none');
      assert.deepEqual(await animations(), []);
      await send(show);
      assert.equal(await rimStyle('animation-name'), 'compact-rim-turn');
    }

    for (const level of [2, 3, 4, 5]) {
      await send({ type: 'detailLevel', level });
      assert.notEqual(await rimStyle('animation-name'), 'compact-rim-turn');
      assert.equal(await emote.textContent(), '🔌');
      const label = (await pill.locator('.pending-label').textContent())!;
      if (level === 2) assert.equal(label, 'Connecting');
      else assert.match(label, /^Running tool · /);
    }

    await send({ type: 'detailLevel', level: 1 });
    await send({ type: 'statusWording', mode: 'plain' });
    assert.notEqual(await rimStyle('animation-name'), 'compact-rim-turn');
    await send({ type: 'statusWording', mode: 'emote' });
    assert.equal(await rimStyle('animation-name'), 'compact-rim-turn');
    await send({ type: 'tool_end', toolId: 'bridge-1', name: 'mcp__clanker__clanker_check_messages', output: '' });
    await send({ type: 'turn_complete' });
    await pill.waitFor({ state: 'detached' });
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('compact-activity-ui passed: Glass Rim at 390/250px, dark/light, working/waiting, motion, keyboard, detail 2–5');
} finally {
  await browser.close();
}
