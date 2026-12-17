import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = process.env.COMPACT_ACTIVITY_OUT;
if (out) fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 290, height: 600, scale: 2 });
    const send = (data: object) => page.evaluate(msg => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
        document.documentElement.style.setProperty('--vscode-editor-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-editor-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-foreground', '#1f1f1f');
      });
    }
    await send({ type: 'detailLevel', level: 1 });
    await send({ type: 'statusWording', mode: 'emote' });
    const pill = page.locator('#transcript .msg-pending');
    const dots = pill.locator('.pending-activity-dots');
    const emote = pill.locator('.pending-emote');
    const live = pill.locator('.pending-live');

    // No motion for a waiting, not-yet-started prompt.
    await send({ type: 'startWaiting', source: 'turn', stage: 'loading', label: 'Getting ready' });
    await pill.waitFor({ state: 'visible' });
    assert.equal(await live.textContent(), 'Getting ready');
    assert.equal(await dots.locator('i').first().evaluate(el => getComputedStyle(el).animationName), 'none');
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

    // Bridge words in a command/output do not turn a shell action into a bridge contact.
    await send({ type: 'tool_start', toolId: 'shell-1', name: 'Bash', command: 'echo clanker_read_file', output: 'clanker_send_message', startedAt: (await now()) - 3000 });
    await page.clock.runFor(3400);
    assert.ok(['🔧', '🔨'].includes((await emote.textContent())!), `actual status: ${await live.textContent()} ${await emote.textContent()}`);
    assert.equal(await live.textContent(), 'Running command');
    assert.equal(await pill.locator('.pending-detail').textContent(), '');
    await send({ type: 'tool_end', toolId: 'shell-1', name: 'Bash', output: '' });
    await send({ type: 'tool_start', toolId: 'bridge-1', name: 'mcp__clanker__clanker_check_messages', startedAt: (await now()) - 3000 });
    // Keep the glyph through an immediate tool transition, then settle to the new context.
    assert.equal(await live.textContent(), 'Running command');
    await page.clock.runFor(3200);
    assert.equal(await emote.textContent(), '📡');
    assert.equal(await live.textContent(), 'Contacting Clanker');
    assert.equal(await pill.getAttribute('tabindex'), '0');
    assert.equal(await pill.getAttribute('aria-label'), 'Contacting Clanker');
    await pill.focus();
    assert.equal(await pill.evaluate(el => document.activeElement === el && el.matches(':focus-visible')), true);
    await pill.blur();
    assert.equal(await dots.getAttribute('aria-hidden'), 'true');
    assert.equal(await dots.locator('i').count(), 3);

    const geometry = await pill.evaluate(el => {
      const box = el.getBoundingClientRect();
      const bounds = (sel: string) => el.querySelector(sel)!.getBoundingClientRect().toJSON();
      return { x: box.x, y: box.y, w: box.width, h: box.height,
        radius: parseFloat(getComputedStyle(el).borderTopLeftRadius),
        shapeAnimation: getComputedStyle(el).animationName, emote: bounds('.pending-emote'), dots: bounds('.pending-activity-dots') };
    });
    assert.ok(geometry.radius >= geometry.h / 2 && geometry.w >= 56 && geometry.x + geometry.w < 290, JSON.stringify(geometry));
    assert.ok(geometry.emote.right < geometry.dots.left && geometry.dots.right < geometry.x + geometry.w);
    assert.equal(geometry.shapeAnimation, 'none');
    const animations = () => dots.locator('i').evaluateAll(elements => elements.map(el => {
      const style = getComputedStyle(el);
      return [style.animationName, style.animationDelay];
    }));
    assert.deepEqual(await animations(), [['compact-activity-wave', '0s'], ['compact-activity-wave', '0.14s'], ['compact-activity-wave', '0.28s']]);

    if (out) {
      await page.screenshot({ path: path.join(out, `Compact-Activity-${theme}.png`), clip: {
        x: Math.max(0, Math.floor(geometry.x) - 5), y: Math.max(0, Math.floor(geometry.y) - 6),
        width: Math.ceil(geometry.w) + 10, height: Math.ceil(geometry.h) + 12,
      } });
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.deepEqual((await animations()).map(a => a[0]), ['none', 'none', 'none']);
    assert.equal(await dots.isVisible(), true);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => document.documentElement.setAttribute('data-reduced-effects', ''));
    assert.deepEqual((await animations()).map(a => a[0]), ['none', 'none', 'none']);
    await page.evaluate(() => document.documentElement.removeAttribute('data-reduced-effects'));

    for (const level of [2, 4]) {
      await send({ type: 'detailLevel', level });
      assert.equal(await dots.isVisible(), false);
      assert.equal(await emote.textContent(), '🔌');
      const label = (await pill.locator('.pending-label').textContent())!;
      if (level === 2) assert.equal(label, 'Connecting');
      else assert.match(label, /^Running tool · /);
    }

    await send({ type: 'detailLevel', level: 1 });
    await send({ type: 'statusWording', mode: 'plain' });
    assert.equal(await dots.isVisible(), false);
    await send({ type: 'statusWording', mode: 'emote' });
    assert.equal(await dots.isVisible(), true);
    await send({ type: 'tool_end', toolId: 'bridge-1', name: 'mcp__clanker__clanker_check_messages', output: '' });
    await send({ type: 'turn_complete' });
    await pill.waitFor({ state: 'detached' });
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('compact-activity-ui passed (dark, light, narrow, reduced motion, details 2/4)');
} finally {
  await browser.close();
}
