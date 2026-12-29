import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = path.resolve('out/ui-review/billing-switch-align');
await fs.mkdir(out, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  args: ['--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader'],
});

try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 680, height: 680, scale: 2, realTime: true });
    await page.evaluate((t) => {
      document.body.classList.toggle('vscode-light', t === 'light');
      document.body.classList.toggle('vscode-dark', t === 'dark');
    }, theme);

    const send = (data: unknown) =>
      page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);

    const now = new Date('2026-12-25T13:47:00Z').toISOString();
    const later = new Date('2026-12-25T13:49:00Z').toISOString();

    await send({ type: 'detailLevel', level: 3 });

    // Turn 1: completed turn
    await send({ type: 'userMessage', text: 'Update the settings.', at: now });
    await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini Neon High' });
    await send({ type: 'delta', text: 'Done.', model: 'gemini' });
    await send({ type: 'turn_complete', agent: 'gemini', at: now });

    // Notice between turns (direct child of #transcript when currentTurnEl is done/null or after turn_complete)
    await send({
      type: 'notice',
      text: 'Antigravity subscription quota reached — continuing on Gemini API key (…9lYY).',
    });

    // Turn 2: new turn with billingSwitch (inserted BEFORE turn -> direct child of #transcript)
    await send({
      type: 'userMessage',
      text: 'Continue with the verification.',
      at: now,
      billingSwitch: {
        from: { mode: 'subscription', label: 'Antigravity CLI' },
        to: { mode: 'api', label: 'Gemini API', hint: '9lYY' },
        reason: 'Quota reached',
      },
      contextHandoff: {
        from: { agent: 'claude', label: 'Claude Opus High' },
        to: { agent: 'gemini', label: 'Gemini Neon High' },
      },
    });
    await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini Neon High' });
    await send({ type: 'tool_start', toolId: 't1', name: 'read_file', command: 'extensions/chat/media/style.css' });
    await send({ type: 'tool_end', toolId: 't1', output: 'ok' });
    await send({ type: 'interrupted', reason: 'api_cap' });
    await send({ type: 'turn_complete', agent: 'gemini', at: now });

    // Continuation inside Turn 2: standalone "continue" attaches to Turn 2 with a turn-continue-marker,
    // inserting the second billingSwitch INSIDE .turn right after the marker.
    await send({
      type: 'userMessage',
      text: 'continue',
      at: later,
      billingSwitch: {
        from: { mode: 'api', label: 'Gemini API', hint: '9lYY' },
        to: { mode: 'subscription', label: 'Antigravity CLI' },
        reason: 'API cap reached',
      },
    });
    await send({ type: 'routing', agentId: 'gemini', modelLabel: 'Gemini Neon High' });
    await send({ type: 'tool_start', toolId: 't2', name: 'read_file', command: 'extensions/chat/webview-src/scripts/main.ts' });
    await page.waitForTimeout(220);

    // Verify exact horizontal icon alignment across EVERY detail level (1..5)
    for (const level of [1, 2, 3, 4, 5]) {
      await send({ type: 'detailLevel', level });
      await page.waitForTimeout(60);
      const xs = await page.evaluate((lvl) => {
        const leftOf = (sel: string) => {
          const el = document.querySelector(sel);
          return el ? Math.round(el.getBoundingClientRect().left * 2) / 2 : null;
        };
        const switches = [...document.querySelectorAll('.billing-switch-divider > .billing-switch-status > svg')].map(
          (el) => Math.round(el.getBoundingClientRect().left * 2) / 2,
        );
        return {
          switches,
          switchParents: [...document.querySelectorAll('.billing-switch-divider')].map((el) => el.parentElement?.className || ''),
          noticeIcon: leftOf('.chat-notice:not(.is-interrupted) > svg'),
          interruptedIcon: leftOf('.chat-notice.is-interrupted > svg'),
          roleIcon: leftOf('.turn:last-child > .msg-role .agent-logo'),
          handoffIcon: lvl >= 4 ? leftOf('.model-handoff-divider > .model-handoff-status > svg') : null,
          pendingDot: leftOf('.turn:last-child > .msg-pending dot-matrix, .turn:last-child > .msg-pending .pending-glyph'),
          footerTime: leftOf('.turn:last-child > .msg-actions .msg-time'),
        };
      }, level);

      assert.equal(xs.switches.length, 2, `${theme} L${level}: both billing switches rendered`);
      assert.match(xs.switchParents[0], /\btranscript\b/, `${theme} L${level}: first billing switch is between turns (#transcript child)`);
      assert.match(xs.switchParents[1], /\bturn\b/, `${theme} L${level}: second billing switch is inside a continued .turn`);
      assert.equal(
        xs.switches[0],
        xs.switches[1],
        `${theme} L${level}: top (${xs.switches[0]}) and in-turn (${xs.switches[1]}) billing credit-card icons must align identically`,
      );
      if (xs.noticeIcon !== null) {
        assert.equal(xs.noticeIcon, xs.switches[0], `${theme} L${level}: info notice icon aligns with billing card`);
      }
      if (xs.interruptedIcon !== null) {
        assert.equal(xs.interruptedIcon, xs.switches[0], `${theme} L${level}: interrupted icon aligns with billing card`);
      }
      if (xs.roleIcon !== null) {
        assert.ok(
          Math.abs(xs.roleIcon - xs.switches[0]) <= 1.5,
          `${theme} L${level}: model role icon (${xs.roleIcon}) aligns with billing card (${xs.switches[0]})`,
        );
      }
      if (xs.handoffIcon !== null) {
        assert.equal(xs.handoffIcon, xs.switches[0], `${theme} L${level}: model handoff icon aligns with billing card`);
      }
      if (xs.footerTime !== null) {
        assert.equal(xs.footerTime, xs.switches[0], `${theme} L${level}: tool-only footer timestamp aligns with column`);
      }
    }

    await send({ type: 'detailLevel', level: 4 });
    await page.waitForTimeout(100);

    // Verify every switch endpoint renders its provider icon before the label name.
    const iconCheck = await page.evaluate(() => {
      const endpoints = [...document.querySelectorAll('.billing-switch-divider .model-handoff-model, .model-handoff-divider .model-handoff-model')];
      return endpoints.map((el) => {
        const icon = el.querySelector('.model-handoff-icon svg');
        const label = el.querySelector('.model-handoff-label');
        const ir = icon?.getBoundingClientRect();
        const lr = label?.getBoundingClientRect();
        return {
          text: label?.textContent || '',
          hasSvg: Boolean(icon),
          iconBeforeLabel: Boolean(ir && lr && ir.width >= 12 && ir.right <= lr.left + 1),
        };
      });
    });
    assert.ok(iconCheck.length >= 6, `${theme}: expected billing + model switch endpoints, got ${JSON.stringify(iconCheck)}`);
    for (const item of iconCheck) {
      assert.equal(item.hasSvg, true, `${theme}: missing brand icon for ${item.text}`);
      assert.equal(item.iconBeforeLabel, true, `${theme}: brand icon must appear before label for ${item.text}`);
    }

    // Capture tightly cropped screenshot covering both billing dividers + model handoff
    const bounds = await page.evaluate(() => {
      const topEl = document.querySelector('.model-handoff-divider') || document.querySelector('.billing-switch-divider');
      const botEl = document.querySelector('.turn:last-child');
      if (!topEl || !botEl) return null;
      const t = topEl.getBoundingClientRect();
      const b = botEl.getBoundingClientRect();
      return {
        y: Math.max(0, Math.floor(t.top - 14)),
        bottom: Math.min(680, Math.ceil(b.bottom + 14)),
      };
    });
    assert.ok(bounds);
    await page.screenshot({
      path: path.join(out, `aligned-${theme}.png`),
      clip: { x: 0, y: bounds.y, width: 680, height: Math.max(120, bounds.bottom - bounds.y) },
    });

    assert.deepEqual(problems, [], `${theme}: zero runtime errors`);
    await page.close();
  }
  console.log('billing-switch-align-ui: OK (dark + light, levels 1-5)');
} finally {
  await browser.close();
}
