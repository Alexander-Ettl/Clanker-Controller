import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve(fileURLToPath(new URL('../out/ui-review/pending-tokens-detail', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

async function cropPending(page, name) {
  const box = await page.evaluate(() => {
    const el = document.querySelector('.msg-pending');
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  await page.screenshot({
    path: path.join(outDir, `${name}.png`),
    clip: {
      x: Math.max(0, Math.floor(box.x - 14)),
      y: Math.max(0, Math.floor(box.y - 10)),
      width: Math.min(540, Math.ceil(box.w + 28)),
      height: Math.ceil(box.h + 20),
    },
  });
}

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 580, height: 420, scale: 2, realTime: true });
  const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  const now = Date.now();
  await send({
    type: 'chatLoaded',
    chat: {
      id: 'ctx-detail',
      modelId: 'gemini:gemini-4-neon-high',
      context: { agent: 'gemini', tokens: 42000, limit: 512000 },
      messages: [{ role: 'user', text: 'Inspect the layout before rewriting.' }],
    },
    running: { agentId: 'gemini', modelLabel: 'Gemini', startedAt: now - 409_000 },
  });
  await page.waitForSelector('.msg-pending', { state: 'visible' });
  await page.waitForTimeout(150);

  for (const level of [1, 2, 3, 4, 5]) {
    await send({ type: 'detailLevel', level });
    await page.waitForTimeout(80);
    const state = await page.evaluate(() => {
      const tok = document.querySelector('.pending-tokens') as HTMLElement | null;
      const cs = tok ? getComputedStyle(tok) : null;
      return {
        bodyLevel: document.body.dataset.detailLevel,
        text: tok?.textContent || '',
        display: cs?.display || '',
        visible: Boolean(tok && tok.getBoundingClientRect().width > 0 && cs?.display !== 'none'),
      };
    });
    assert.equal(state.bodyLevel, String(level), `body detailLevel=${level}`);
    assert.match(state.text, /42k \/ 512k Token Context/, `textContent stays synced at level ${level}`);
    const expectVisible = level >= 4;
    assert.equal(state.visible, expectVisible, `token context visibility at level ${level}`);
    if (level === 2) await cropPending(page, 'level-2-hidden');
    if (level === 3) await cropPending(page, 'level-3-hidden');
    if (level === 4) await cropPending(page, 'level-4-visible');
  }

  // Verify onboarding "Continue with Recommended" switches detail level to 2, and switching back to Custom restores it.
  await send({ type: 'detailLevel', level: 3 });
  await send({ type: 'cliConnections', setupNeeded: true, providers: { codex: { enabled: false, installed: true, auth: 'unknown' } } });
  await send({ type: 'fleet', models: [], clis: {}, services: {} });
  const setup = page.locator('#cliSetupModal');
  await setup.getByRole('button', { name: 'Go to setup' }).click();
  await setup.getByRole('button', { name: 'Continue with Recommended' }).click();
  await page.waitForTimeout(80);
  const afterRec = await page.evaluate(() => ({
    level: document.body.dataset.detailLevel,
    sent: (window as any).sent.filter((m) => m.type === 'setDetailLevel'),
  }));
  assert.equal(afterRec.level, '2', 'onboarding Recommended sets detail level 2');
  assert.equal(afterRec.sent.at(-1)?.level, 2, 'onboarding Recommended persists setDetailLevel=2');

  await setup.getByRole('button', { name: 'Back' }).click();
  await setup.getByRole('radio', { name: /Custom/ }).click();
  await setup.getByRole('button', { name: 'Continue with Custom' }).click();
  await page.waitForTimeout(80);
  const afterCustom = await page.evaluate(() => document.body.dataset.detailLevel);
  assert.equal(afterCustom, '3', 'returning to Custom restores prior detail level');

  assert.deepEqual(problems, [], 'no page or console errors');
  console.log('pending-tokens-detail-ui: PASS');
  await page.close();
} finally {
  await browser.close();
}
