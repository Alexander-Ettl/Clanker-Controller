import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const outDir = path.resolve('out/ui-review');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['light', 'dark']) {
    const { page, problems } = await openChat(browser, { width: 900, height: 700, theme, sidebar: true });
    await page.evaluate((t) => {
      document.body.classList.toggle('vscode-light', t === 'light');
      document.body.classList.toggle('vscode-dark', t === 'dark');
    }, theme);

    const cards = page.locator('#modelCards');
    assert.match(await cards.getAttribute('class'), /\bis-loading\b/, `${theme}: starts in loading state`);
    assert.equal(await cards.locator('.model-card').count(), 3, `${theme}: shows Claude, Codex, Antigravity rings`);

    // Every loading ring must keep both concentric loader tracks (r=15 outer, r=10 inner)
    // and animate continuously (iterations === Infinity) so it never freezes into a static stale state.
    const state = await cards.evaluate((el) => {
      return [...el.querySelectorAll('.model-card')].map((card) => {
        const circles = [...card.querySelectorAll('.ring-loader circle')];
        return {
          agent: card.dataset.agent,
          radii: circles.map((c) => c.getAttribute('r')),
          iterations: circles.map((c) => getComputedStyle(c).animationIterationCount),
          playStates: circles.map((c) => getComputedStyle(c).animationPlayState),
          webAnims: circles.map((c) => c.getAnimations().map((a) => ({
            playState: a.playState,
            iterations: a.effect?.getTiming().iterations,
          }))),
        };
      });
    });

    for (const item of state) {
      assert.deepEqual(item.radii, ['15', '10'], `${theme}/${item.agent}: loader keeps outer r=15 and inner r=10`);
      assert.deepEqual(item.iterations, ['infinite', 'infinite'], `${theme}/${item.agent}: loader spins infinitely`);
      assert.deepEqual(item.playStates, ['running', 'running'], `${theme}/${item.agent}: loader animation running`);
      for (const anims of item.webAnims) {
        assert.ok(anims.length >= 1, `${theme}/${item.agent}: active CSS animation present`);
        assert.equal(anims[0].playState, 'running');
        assert.equal(anims[0].iterations, Infinity, `${theme}/${item.agent}: never finishes after 4/3 turns`);
      }
    }

    // Fast-forward animations past 10 seconds to prove they never stop at the old 5.6s/6.3s mark.
    const stillRunningAt10s = await cards.evaluate((el) => {
      const anims = [...el.querySelectorAll('.ring-loader circle')].flatMap((c) => c.getAnimations());
      for (const a of anims) a.currentTime = 10_000;
      return anims.every((a) => a.playState === 'running');
    });
    assert.equal(stillRunningAt10s, true, `${theme}: loader still actively spinning at 10s`);

    await page.waitForTimeout(250);
    await cards.screenshot({ path: path.join(outDir, `usage-ring-loader-${theme}.png`) });

    // Once real quotas arrive, loading clears cleanly and real fills render.
    await page.evaluate(() => {
      const now = Date.now() / 1000;
      const win = (remaining, reset, minutes = 300) => ({ remaining, used: 100 - remaining, windowMinutes: minutes, resetsAt: now + reset });
      window.dispatchEvent(new MessageEvent('message', {
        data: {
          type: 'quotas',
          quotas: {
            claude: { ...win(72, 7200), secondary: win(60, 400000, 10080) },
            codex: { ...win(88, 5400), secondary: win(91, 350000, 10080) },
            gemini: { ...win(45, 3600), secondary: win(80, 300000, 10080) },
          },
        },
      }));
    });
    await page.waitForTimeout(150);
    assert.doesNotMatch(await cards.getAttribute('class') || '', /\bis-loading\b/, `${theme}: loading clears when quotas arrive`);
    assert.deepEqual(
      await cards.locator('.model-card-5h').allInnerTexts(),
      ['72%', '88%', '45%'],
      `${theme}: real usage values render immediately after loading`,
    );

    // Reduced-effects mode: loading ring still rotates continuously instead of freezing after 1ms.
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-reduced-effects', '1');
      window.dispatchEvent(new MessageEvent('message', {
        data: {
          type: 'cliConnections',
          providers: {
            claude: { enabled: true, installed: true, auth: 'connected' },
            codex: { enabled: true, installed: true, auth: 'connected' },
            gemini: { enabled: true, installed: true, auth: 'connected' },
          },
          profiles: { gemini: { active: 'a1', switching: true, accounts: [{ id: 'default', label: 'A' }, { id: 'a1', label: 'B' }] } },
        },
      }));
    });
    const reducedEffects = await page.locator('.model-card[data-agent="gemini"] .ring-loader circle').evaluateAll((els) => els.map((el) => ({
      r: el.getAttribute('r'),
      iter: getComputedStyle(el).animationIterationCount,
      state: getComputedStyle(el).animationPlayState,
    })));
    assert.deepEqual(reducedEffects.map((c) => c.r), ['15', '10'], `${theme}: reduced-effects preserves concentric radii`);
    assert.deepEqual(reducedEffects.map((c) => c.iter), ['infinite', 'infinite'], `${theme}: reduced-effects spins infinitely`);
    assert.deepEqual(reducedEffects.map((c) => c.state), ['running', 'running']);

    assert.deepEqual(problems.filter((p) => !/favicon/i.test(String(p))), [], `${theme}: zero console errors`);
    await page.close();
  }
  console.log('usage-ring-loader ok');
} finally {
  await browser.close();
}
