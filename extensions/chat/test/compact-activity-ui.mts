import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = process.env.COMPACT_ACTIVITY_OUT;
if (out) fs.mkdirSync(out, { recursive: true });

const variants = [
  { id: 'v1', effect: 'compact-rim-turn', part: '', pseudo: '::before' },
  { id: 'v2', effect: 'compact-orb-breath', part: '.pending-orb' },
  { id: 'v3', effect: 'compact-meter-sway', part: '.pending-compact-meter i' },
  { id: 'v4', effect: 'compact-trace-pass', part: '', pseudo: '::after' },
  { id: 'v5', effect: 'compact-orbit-turn', part: '.pending-compact-orbit' },
] as const;
type Variant = typeof variants[number];

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 250, height: 600, scale: 2 });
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
    assert.equal(await page.locator('body').getAttribute('data-compact-variant'), 'v1');

    const pill = page.locator('#transcript .msg-pending');
    const emote = pill.locator('.pending-emote');
    const live = pill.locator('.pending-live');
    const select = (v: Variant) => page.evaluate(id => { document.body.dataset.compactVariant = id; }, v.id);
    const css = (v: Variant, property: string) => pill.evaluate((el, { v, property }) => {
      const part = v.part ? el.querySelector(v.part)! : el;
      return getComputedStyle(part, 'pseudo' in v ? v.pseudo : null).getPropertyValue(property);
    }, { v, property });
    const animations = () => pill.evaluate(el => el.getAnimations({ subtree: true }).map(a => (a as CSSAnimation).animationName));

    async function checkVariant(v: Variant, active: boolean) {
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
      assert.equal(geometry.h, v.id === 'v5' ? 32 : 30);
      assert.equal(geometry.w, v.id === 'v5' ? 32 : 62);
      assert.equal(await pill.locator('.pending-activity-dots').count(), 0, 'old ellipsis is removed');
      assert.equal(await pill.locator('.pending-compact-meter').isVisible(), v.id === 'v3');
      assert.equal(await pill.locator('.pending-compact-orbit').isVisible(), v.id === 'v5');
      assert.equal(await pill.locator('.pending-orb').isVisible(), v.id === 'v2');
      assert.equal(await pill.locator('.pending-compact-meter').getAttribute('aria-hidden'), 'true');
      assert.equal(await pill.locator('.pending-compact-orbit').getAttribute('aria-hidden'), 'true');
      if (v.id === 'v1') {
        assert.equal((await css(v, 'background-image')).includes('conic-gradient'), active);
      } else if (v.id === 'v2') {
        assert.equal(await css(v, 'width'), '8px');
        assert.equal(await css(v, 'height'), '8px');
        assert.equal((await css(v, 'background-image')).includes('radial-gradient'), active);
      } else if (v.id === 'v3') {
        const bars = pill.locator('.pending-compact-meter i');
        assert.deepEqual(await bars.evaluateAll(els => els.map(el => getComputedStyle(el).blockSize)), ['5px', '9px', '6px']);
        assert.deepEqual(await bars.evaluateAll(els => els.map(el => getComputedStyle(el).visibility)), Array(3).fill(active ? 'visible' : 'hidden'));
        assert.equal(await pill.locator('.pending-compact-meter').evaluate(el => getComputedStyle(el, '::before').content), active ? 'none' : '""');
      } else if (v.id === 'v4') {
        assert.equal(await css(v, 'height'), '1.5px');
        assert.match(await css(v, 'background-image'), /linear-gradient/);
      } else {
        const circle = pill.locator('.pending-compact-orbit circle');
        assert.equal(await circle.evaluate(el => getComputedStyle(el).strokeWidth), '1.5px');
        assert.equal((await circle.evaluate(el => getComputedStyle(el).strokeDasharray)) === 'none', !active);
      }
    }

    async function shot(v: Variant, state: 'working' | 'waiting') {
      if (!out) return;
      const bounds = await pill.boundingBox();
      assert.ok(bounds);
      // Fixed crop keeps the variants easy to compare without exposing any fixture chat text.
      await page.screenshot({ path: path.join(out, `${theme}-${state}-${v.id}.png`), clip: {
        x: Math.max(0, Math.floor(bounds.x) - 6), y: Math.max(0, Math.floor(bounds.y) - 6), width: 74, height: 44,
      } });
    }

    // An approved but not started prompt shows a stationary, distinct cue.
    await send({ type: 'startWaiting', source: 'turn', stage: 'loading', label: 'Getting ready' });
    await pill.waitFor({ state: 'visible' });
    assert.equal(await live.textContent(), 'Getting ready');
    for (const v of variants) {
      await select(v);
      await checkVariant(v, false);
      assert.equal(await css(v, 'animation-name'), 'none');
      assert.deepEqual(await animations(), []);
      await shot(v, 'waiting');
    }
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
    assert.ok(['🔧', '🔨'].includes((await emote.textContent())!));
    assert.equal(await live.textContent(), 'Running command');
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

    for (const v of variants) {
      await select(v);
      await checkVariant(v, true);
      assert.equal(await css(v, 'animation-name'), v.effect);
      assert.ok((await animations()).length > 0 && (await animations()).every(name => name === v.effect));
      await shot(v, 'working');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.deepEqual(await animations(), []);
      assert.equal(await css(v, 'animation-name'), 'none');
      await checkVariant(v, true);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      for (const [hide, show] of [
        [{ type: 'reducedEffects', enabled: true }, { type: 'reducedEffects', enabled: false }],
        [{ type: 'webviewVisibility', visible: false }, { type: 'webviewVisibility', visible: true }],
      ]) {
        await send(hide);
        assert.equal(await css(v, 'animation-name'), 'none');
        assert.deepEqual(await animations(), []);
        await send(show);
      }
      assert.equal(await css(v, 'animation-name'), v.effect, 'animation resumes when visible and motion is allowed');
    }

    for (const level of [2, 3, 4, 5]) {
      await send({ type: 'detailLevel', level });
      assert.equal(await pill.locator('.pending-compact-meter').isVisible(), false);
      assert.equal(await pill.locator('.pending-compact-orbit').isVisible(), false);
      assert.equal(await emote.textContent(), '🔌');
      const label = (await pill.locator('.pending-label').textContent())!;
      if (level === 2) assert.equal(label, 'Connecting');
      else assert.match(label, /^Running tool · /);
    }

    await send({ type: 'detailLevel', level: 1 });
    await send({ type: 'statusWording', mode: 'plain' });
    assert.equal(await pill.locator('.pending-compact-orbit').isVisible(), false);
    await send({ type: 'statusWording', mode: 'emote' });
    assert.equal(await pill.locator('.pending-compact-orbit').isVisible(), true);
    await send({ type: 'tool_end', toolId: 'bridge-1', name: 'mcp__clanker__clanker_check_messages', output: '' });
    await send({ type: 'turn_complete' });
    await pill.waitFor({ state: 'detached' });
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('compact-activity-ui passed: all 5 skins × 2 themes; working/waiting, motion, keyboard, detail 2–5');
} finally {
  await browser.close();
}
