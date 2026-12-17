// QUOTA-02 visual & DOM verification against the real webview harness (no CLI, no model calls).
// Verifies:
//   1. No separate bottom .run-telemetry strip or .run-telemetry-toggle button is rendered.
//   2. Completed turns place time · tokens · cost inline inside .msg-actions before the action buttons
//      (Copy, Reply, Undo), omitting redundant elapsed/model/provider/account text from the row.
//   3. Non-attributable runs keep the timestamp only (zero fabricated tokens/cost) while still exposing
//      full stats on hover (title) and right-click "Copy stats".
//   4. Hovering non-button areas of .msg-actions exposes full debug details via title, while action
//      buttons retain their own button titles; right-clicking non-button areas shows "Copy stats" and
//      copies the full details text (buttons do not show "Copy stats").
//   5. Live turn_complete and saved-chat restore both work cleanly, including legacy turns without telemetry.
// Saves tight dark & light crops to out/ui-review/quota02/.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { buildRunTelemetry } = require('../lib/run-telemetry.ts');
const { models } = require('./model-fixture.ts');

const outDir = path.resolve('out/ui-review/quota02');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 820, height: 860, sidebar: false, realTime: true });
  const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  const setTheme = async (light) => {
    await page.evaluate((isLight) => {
      document.body.classList.toggle('vscode-light', isLight);
      document.body.classList.toggle('vscode-dark', !isLight);
    }, light);
    await page.waitForTimeout(80);
  };

  await page.evaluate(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => { window.__copied.push(text); },
      },
    });
  });

  await send({ type: 'modelCatalog', catalog: models, available: models });

  const nowMs = await page.evaluate(() => Date.now());
  const shortTelemetry = buildRunTelemetry({
    startedAt: nowMs - 4_000,
    endedAt: nowMs,
    agent: 'codex',
    model: 'gpt-6.1-sol-high',
    modelLabel: 'GPT-6.1 Sol High',
    accountId: 'default',
    accountLabel: 'Personal',
    tokenUsage: { input: 1_200, output: 300 },
    costUsd: 0.01,
    quotaSnapshot: { remaining: 88, resetsAt: nowMs + 4 * 3600_000, windowLabel: '5h' },
    activeConcurrentRuns: 1,
  });

  const longRunTelemetry = buildRunTelemetry({
    startedAt: nowMs - 134_000,
    endedAt: nowMs,
    agent: 'claude',
    model: 'claude-opus-4-6',
    modelLabel: 'Claude Opus 4.6',
    accountId: 'work',
    accountLabel: 'Work',
    tokenUsage: { fresh: 12_000, output: 4_200, cachedInput: 32_000 },
    costUsd: 0.18,
    quotaSnapshot: {
      remaining: 62,
      resetsAt: nowMs + (2 * 3600 + 15 * 60) * 1000,
      windowLabel: '5h',
      secondary: { remaining: 79, windowLabel: '7d' },
    },
    activeConcurrentRuns: 1,
  });

  const quotaStoppedConcurrentTelemetry = buildRunTelemetry({
    startedAt: nowMs - 245_000,
    endedAt: nowMs,
    agent: 'gemini',
    model: 'gemini-4-neon-high',
    modelLabel: 'Gemini 4 Neon High',
    accountId: 'personal',
    accountLabel: 'Personal',
    quotaLimited: true,
    stopDetail: 'Individual quota reached. Resets in 3h 12m.',
    quotaSnapshot: {
      remaining: 0,
      resetsAt: nowMs + (3 * 3600 + 12 * 60) * 1000,
      windowLabel: '5h',
    },
    activeConcurrentRuns: 2,
  });

  await send({
    type: 'chatLoaded',
    chat: {
      id: 'quota02-demo',
      title: 'QUOTA-02 Inline Footer Stats',
      agent: 'claude',
      modelId: 'claude-sonnet-5-5-high',
      messages: [
        { role: 'user', text: 'Quick legacy check', at: new Date(nowMs - 600_000).toISOString() },
        { role: 'assistant', text: 'Legacy reply without telemetry.', agent: 'claude', modelLabel: 'Claude Sonnet 5.5 High', at: new Date(nowMs - 595_000).toISOString() },
        { role: 'user', text: 'Ping the status endpoint.', at: new Date(nowMs - 400_000).toISOString() },
        { role: 'assistant', text: 'Status endpoint responded 200 OK.', agent: 'codex', modelLabel: 'GPT-6.1 Sol High', at: new Date(nowMs - 396_000).toISOString(), runTelemetry: shortTelemetry },
        { role: 'user', text: 'Run the full cross-repo benchmark suite across all workspaces.', at: new Date(nowMs - 250_000).toISOString() },
        {
          role: 'assistant',
          text: 'Completed 14 of 22 benchmark shards before hitting the provider window cap.',
          agent: 'gemini',
          modelLabel: 'Gemini 4 Neon High',
          at: new Date(nowMs - 150_000).toISOString(),
          runTelemetry: quotaStoppedConcurrentTelemetry,
        },
        { role: 'user', text: 'Refactor the billing reconciliation pipeline and update the unit tests.', at: new Date(nowMs - 100_000).toISOString() },
        {
          role: 'assistant',
          text: 'Updated `reconcileLedger()` to isolate per-run usage deltas from shared account quota snapshots, and verified all 42 reconciliation tests pass.',
          agent: 'claude',
          modelLabel: 'Claude Opus 4.6',
          at: new Date(nowMs - 5_000).toISOString(),
          runTelemetry: longRunTelemetry,
        },
      ],
    },
  });
  // Attach Undo button to the latest turn so we verify exact order: time · tokens · cost · Copy · Reply · Undo
  await send({ type: 'undoOffer', count: 1 });
  await page.waitForTimeout(150);

  // 1. No separate bottom strip or toggle button exists anywhere
  assert.equal(await page.locator('.run-telemetry').count(), 0, 'separate bottom .run-telemetry strip must be removed');
  assert.equal(await page.locator('.run-telemetry-toggle').count(), 0, 'separate .run-telemetry-toggle must be removed');

  const turns = page.locator('.turn');
  const legacyActions = turns.nth(0).locator('.msg-assistant .msg-actions');
  const shortActions = turns.nth(1).locator('.msg-assistant .msg-actions');
  const stoppedActions = turns.nth(2).locator('.msg-assistant .msg-actions');
  const longActions = turns.nth(3).locator('.msg-assistant .msg-actions');

  // Legacy turn has no run telemetry metadata
  assert.equal(await legacyActions.evaluate((el) => el.classList.contains('has-run-telemetry')), false);
  assert.equal(await legacyActions.getAttribute('data-run-stats'), null);

  // Detail slider gating: levels 1-3 hide inline tokens & cost (keeping timestamp, hover details & Copy stats);
  // levels 4-5 show inline time · tokens · cost.
  for (const lvl of [1, 2, 3]) {
    await send({ type: 'detailLevel', level: lvl });
    await page.waitForTimeout(40);
    assert.equal(await longActions.locator('.msg-meta-stats .rt-tokens').isVisible(), false, `level ${lvl} hides inline tokens`);
    assert.equal(await longActions.locator('.msg-meta-stats .rt-cost').isVisible(), false, `level ${lvl} hides inline cost`);
    assert.equal(await longActions.locator('.msg-meta-stats .msg-time').isVisible(), true, `level ${lvl} keeps timestamp`);
  }

  // Capture tight Level 3 (Balanced default) crop before switching to Level 4
  const longTurn = turns.nth(3);
  await longTurn.scrollIntoViewIfNeeded();
  await page.waitForTimeout(80);
  const captureCrop = async (filename, includeMenu = false) => {
    const box = await longTurn.boundingBox();
    assert.ok(box, 'target turn must have a visible bounding box');
    const padX = 16;
    const padTop = 12;
    const padBottom = includeMenu ? 48 : 14;
    const x = Math.max(0, box.x - padX);
    const y = Math.max(0, box.y - padTop);
    const right = Math.min(820, box.x + box.width + padX);
    const bottom = Math.min(860, box.y + box.height + padBottom);
    await page.screenshot({
      path: path.join(outDir, filename),
      clip: { x, y, width: right - x, height: bottom - y },
      animations: 'disabled',
    });
  };

  await setTheme(false);
  await captureCrop('run-telemetry-level3-dark.png');

  for (const lvl of [4, 5]) {
    await send({ type: 'detailLevel', level: lvl });
    await page.waitForTimeout(40);
    assert.equal(await longActions.locator('.msg-meta-stats .rt-tokens').isVisible(), true, `level ${lvl} shows inline tokens`);
    assert.equal(await longActions.locator('.msg-meta-stats .rt-cost').isVisible(), true, `level ${lvl} shows inline cost`);
  }
  await send({ type: 'detailLevel', level: 4 });
  await page.waitForTimeout(40);

  // Short turn shows time · 1.5k tok · $0.01 before buttons at level 4
  assert.equal(await shortActions.locator('.msg-meta-stats .rt-tokens').textContent(), '1.5k tok');
  assert.equal(await shortActions.locator('.msg-meta-stats .rt-cost').textContent(), '$0.01');

  // Non-attributable quota-stopped turn does NOT fabricate tokens or cost, but still exposes full details on hover
  assert.equal(await stoppedActions.evaluate((el) => el.classList.contains('has-run-telemetry')), true);
  assert.equal(await stoppedActions.locator('.rt-tokens').count(), 0, 'non-attributable run must not fabricate tokens');
  assert.equal(await stoppedActions.locator('.rt-cost').count(), 0, 'non-attributable run must not fabricate cost');
  const stoppedTitle = (await stoppedActions.getAttribute('title')) || '';
  assert.match(stoppedTitle, /Status: Quota limit reached/);
  assert.match(stoppedTitle, /Per-run token\/cost consumption not reported by provider/);
  assert.match(stoppedTitle, /shared across 2 concurrent runs/);

  // Long turn order & content: [time · 48.2k tok · $0.18] followed by Copy, Reply, Undo buttons
  assert.equal(await longActions.locator('.msg-meta-stats .rt-tokens').textContent(), '48.2k tok');
  assert.equal(await longActions.locator('.msg-meta-stats .rt-cost').textContent(), '$0.18');
  const longMetaText = (await longActions.locator('.msg-meta-stats').textContent()) || '';
  assert.doesNotMatch(longMetaText, /Claude Opus|Work|2m 14s|Account-wide|This run:/, 'inline row must stay minimal (time · tokens · cost only)');

  const childOrder = await longActions.evaluate((row) =>
    [...row.children].map((c) => (c.classList.contains('msg-meta-stats') ? 'meta' : c.getAttribute('title') || c.textContent?.trim())),
  );
  assert.equal(childOrder[0], 'meta', 'meta stats cluster must come first');
  assert.equal(childOrder[1], 'Copy', 'Copy button follows meta cluster');
  assert.equal(childOrder[2], 'Answer this message', 'Reply button follows Copy');
  assert.equal(childOrder[3], 'React to this reply', 'React button follows Reply');
  assert.match(String(childOrder[4]), /^Undo this turn:/, 'Undo button stays at the end');

  // Hover title on row/meta vs button titles
  const longTitle = (await longActions.getAttribute('title')) || '';
  assert.match(longTitle, /Elapsed: 2m 14s/);
  assert.match(longTitle, /Model: Claude Opus 4\.6 · Account: Work/);
  assert.match(longTitle, /This run: 48\.2k tok \(in 12k, out 4\.2k, cache 32k\) · \$0\.18/);
  assert.match(longTitle, /Account-wide: 62% left \(5h\), resets in 2h 15m/);
  assert.equal(await longActions.locator('.msg-meta-stats').getAttribute('title'), longTitle);
  assert.equal(await longActions.locator('button[title="Copy"]').getAttribute('title'), 'Copy');

  // Right-click on a button must NOT show "Copy stats"
  await longActions.locator('button[title="Copy"]').click({ button: 'right' });
  await page.waitForTimeout(60);
  const buttonMenuTexts = await page.locator('.context-menu button, .ctx-menu button').allTextContents();
  assert.equal(buttonMenuTexts.some((t) => /Copy stats/i.test(t)), false, 'right-clicking action buttons must not offer Copy stats');
  await page.keyboard.press('Escape');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.waitForTimeout(40);

  await longTurn.scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);

  await setTheme(false);
  await captureCrop('run-telemetry-dark.png');

  await setTheme(true);
  await captureCrop('run-telemetry-light.png');

  // Right-click on the timestamp inside .msg-meta-stats -> opens "Copy stats", capture menu crop, then click to copy
  await setTheme(false);
  await longActions.locator('.msg-time').click({ button: 'right' });
  await page.waitForTimeout(80);
  const copyStatsBtn = page.locator('button', { hasText: 'Copy stats' });
  assert.equal(await copyStatsBtn.count(), 1, 'right-clicking timestamp/stats row must offer Copy stats');
  await captureCrop('run-telemetry-contextmenu-dark.png', true);
  await copyStatsBtn.click();
  await page.waitForTimeout(80);
  const copied = await page.evaluate(() => window.__copied);
  assert.equal(copied.length, 1);
  assert.equal(copied[0], longTitle, 'Copy stats must copy the exact multi-line debug details');

  // Constrained sidebar width check: zero horizontal overflow
  await page.setViewportSize({ width: 340, height: 860 });
  await page.waitForTimeout(60);
  const overflowPx = await longActions.evaluate((el) => el.scrollWidth - el.clientWidth);
  assert.ok(overflowPx <= 1, `footer row must wrap cleanly at 340px sidebar width (overflow=${overflowPx}px)`);
  await page.setViewportSize({ width: 820, height: 860 });
  await page.waitForTimeout(40);

  // Also test live turn_complete event delivery
  await send({ type: 'userMessage', text: 'Live telemetry turn', at: new Date(nowMs).toISOString() });
  await send({ type: 'routing', agentId: 'claude', modelLabel: 'Claude Opus 4.6' });
  await send({ type: 'delta', text: 'Finished live turn cleanly.', agent: 'claude', modelLabel: 'Claude Opus 4.6' });
  await send({ type: 'turn_complete', agent: 'claude', runTelemetry: longRunTelemetry });
  await page.waitForTimeout(80);
  assert.equal(await page.locator('.msg-actions.has-run-telemetry').count(), 4, 'live turn_complete attaches inline run stats to .msg-actions');
  assert.equal(await page.locator('.run-telemetry').count(), 0);

  assert.deepEqual(problems, [], `Unexpected webview console/page errors: ${problems.join('; ')}`);
  console.log('QUOTA-02 UI verification passed:', path.join(outDir, 'run-telemetry-dark.png'), path.join(outDir, 'run-telemetry-light.png'), path.join(outDir, 'run-telemetry-contextmenu-dark.png'));
} finally {
  await browser.close();
}
