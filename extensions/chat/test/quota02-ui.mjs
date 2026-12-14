// QUOTA-02 visual & DOM verification against the real webview harness (no CLI, no model calls).
// Verifies:
//   1. Short routine completed turn stays unobtrusive (collapsed behind a quiet toggle in .msg-actions).
//   2. Long completed run renders flat inline telemetry: elapsed, model & account, "This run" tokens/cost,
//      and explicit "Account-wide" quota with remaining % and reset time.
//   3. Quota-stopped concurrent run renders amber stop badge, elapsed, model & account, omits fabricated
//      per-run consumption, and renders exhausted "Account-wide (2 concurrent): 0% left · resets in ..."
//      plus expandable details disclaimer.
//   4. Saved-chat restore replays runTelemetry cleanly and handles legacy messages without runTelemetry.
// Saves tight dark & light crops to out/ui-review/quota02/.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const require = createRequire(import.meta.url);
const { buildRunTelemetry } = require('../lib/run-telemetry.js');
const { models } = require('./model-fixture.js');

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

  // Restore a chat containing:
  //   Turn 0: legacy message (no runTelemetry) — backwards compatibility
  //   Turn 1: short routine completed turn (< 15s, collapsed by default behind .run-telemetry-toggle)
  //   Turn 2: long completed run (inline visible, attributable per-run tokens + cost, Account-wide quota)
  //   Turn 3: quota-stopped concurrent run (inline visible, amber badge, no fake per-run usage, Account-wide (2 concurrent) 0% left)
  await send({
    type: 'chatLoaded',
    chat: {
      id: 'quota02-demo',
      title: 'QUOTA-02 Per-Run Telemetry',
      agent: 'claude',
      modelId: 'claude-sonnet-5-5-high',
      messages: [
        { role: 'user', text: 'Quick legacy check', at: new Date(nowMs - 600_000).toISOString() },
        { role: 'assistant', text: 'Legacy reply without telemetry.', agent: 'claude', modelLabel: 'Claude Sonnet 5.5 High', at: new Date(nowMs - 595_000).toISOString() },
        { role: 'user', text: 'Ping the status endpoint.', at: new Date(nowMs - 400_000).toISOString() },
        { role: 'assistant', text: 'Status endpoint responded 200 OK.', agent: 'codex', modelLabel: 'GPT-6.1 Sol High', at: new Date(nowMs - 396_000).toISOString(), runTelemetry: shortTelemetry },
        { role: 'user', text: 'Refactor the billing reconciliation pipeline and update the unit tests.', at: new Date(nowMs - 300_000).toISOString() },
        {
          role: 'assistant',
          text: 'Updated `reconcileLedger()` to isolate per-run usage deltas from shared account quota snapshots, and verified all 42 reconciliation tests pass.',
          agent: 'claude',
          modelLabel: 'Claude Opus 4.6',
          at: new Date(nowMs - 166_000).toISOString(),
          runTelemetry: longRunTelemetry,
        },
        { role: 'user', text: 'Run the full cross-repo benchmark suite across all workspaces.', at: new Date(nowMs - 250_000).toISOString() },
        {
          role: 'assistant',
          text: 'Completed 14 of 22 benchmark shards before hitting the provider window cap.\n\nIndividual quota reached. Resets in 3h 12m.',
          agent: 'gemini',
          modelLabel: 'Gemini 4 Neon High',
          at: new Date(nowMs - 5_000).toISOString(),
          runTelemetry: quotaStoppedConcurrentTelemetry,
        },
      ],
    },
  });
  await page.waitForTimeout(150);

  // Verify DOM state across all 4 turns
  const strips = page.locator('.run-telemetry');
  assert.equal(await strips.count(), 3, 'legacy turn has no strip; 3 telemetry turns have strips');

  // Turn 1 (short routine): collapsed by default, toggle exists in .msg-actions
  const shortStrip = strips.nth(0);
  assert.equal(await shortStrip.isHidden(), true, 'short routine completed turn should stay collapsed by default');
  const shortToggle = page.locator('.run-telemetry-toggle');
  assert.equal(await shortToggle.count(), 1);
  assert.equal((await shortToggle.textContent())?.trim(), '4s');
  await shortToggle.click();
  assert.equal(await shortStrip.isHidden(), false, 'clicking toggle expands short-turn telemetry');
  await shortToggle.click();
  assert.equal(await shortStrip.isHidden(), true, 'clicking toggle again collapses short-turn telemetry');

  // Turn 2 (long completed run): visible inline, no stop badge, attributable per-run, Account-wide quota
  const longStrip = strips.nth(1);
  assert.equal(await longStrip.isVisible(), true);
  assert.equal(await longStrip.locator('.rt-stop').count(), 0, 'completed run should not render an abnormal stop badge');
  assert.equal(await longStrip.locator('.rt-elapsed').textContent(), '2m 14s');
  assert.equal(await longStrip.locator('.rt-model').textContent(), 'Claude Opus 4.6');
  assert.equal(await longStrip.locator('.rt-account').textContent(), 'Work');
  assert.match((await longStrip.locator('.rt-per-run').textContent()) || '', /This run:\s*48\.2k tok · \$0\.18/);
  const longQuota = longStrip.locator('.rt-account-quota');
  assert.equal(await longQuota.getAttribute('data-scope'), 'account-wide');
  assert.match((await longQuota.textContent()) || '', /Account-wide:\s*62% left · resets in 2h 15m/);

  // Turn 3 (quota-stopped concurrent run): visible inline, amber stop badge, NO fabricated per-run, Account-wide (2 concurrent) 0% left
  const stoppedStrip = strips.nth(2);
  assert.equal(await stoppedStrip.isVisible(), true);
  assert.equal(await stoppedStrip.locator('.rt-stop').textContent(), 'Quota limit reached');
  assert.equal(await stoppedStrip.locator('.rt-elapsed').textContent(), '4m 05s');
  assert.equal(await stoppedStrip.locator('.rt-model').textContent(), 'Gemini 4 Neon High');
  assert.equal(await stoppedStrip.locator('.rt-account').textContent(), 'Personal');
  assert.equal(await stoppedStrip.locator('.rt-per-run').count(), 0, 'non-attributable run must NOT fabricate per-run usage');
  const stoppedQuota = stoppedStrip.locator('.rt-account-quota');
  assert.equal(await stoppedQuota.getAttribute('data-scope'), 'account-wide');
  assert.equal(await stoppedQuota.evaluate((el) => el.classList.contains('is-exhausted')), true);
  assert.equal(await stoppedQuota.evaluate((el) => el.classList.contains('is-concurrent')), true);
  assert.match((await stoppedQuota.textContent()) || '', /Account-wide \(2 concurrent\):\s*0% left · resets in 3h 12m/);

  // Expand Details on Turn 3 to verify explicit concurrent attribution note, and keep it open for screenshot inspection!
  await stoppedStrip.locator('.rt-more').click();
  const detailsText = (await stoppedStrip.locator('.run-telemetry-details').textContent()) || '';
  assert.match(detailsText, /Per-run token\/cost consumption not reported by provider/);
  assert.match(detailsText, /shared across 2 concurrent runs/);
  assert.match(detailsText, /not solely this run/);

  // Scroll the long run + quota-stopped run cleanly into view and capture tight crops in dark & light themes
  const turns = page.locator('.turn');
  const longTurn = turns.nth(2);
  const stoppedTurn = turns.nth(3);
  await stoppedTurn.scrollIntoViewIfNeeded();
  await page.waitForTimeout(100);

  const captureCrop = async (filename) => {
    const box1 = await longTurn.boundingBox();
    const box2 = await stoppedTurn.boundingBox();
    assert.ok(box1 && box2, 'both target turns must have visible bounding boxes');
    const pad = 16;
    const x = Math.max(0, Math.min(box1.x, box2.x) - pad);
    const y = Math.max(0, box1.y - pad);
    const right = Math.min(820, Math.max(box1.x + box1.width, box2.x + box2.width) + pad);
    const bottom = Math.min(860, box2.y + box2.height + pad);
    await page.screenshot({
      path: path.join(outDir, filename),
      clip: { x, y, width: right - x, height: bottom - y },
      animations: 'disabled',
    });
  };

  await setTheme(false);
  await captureCrop('run-telemetry-dark.png');

  await setTheme(true);
  await captureCrop('run-telemetry-light.png');

  // Also test live turn_complete event delivery
  await send({ type: 'userMessage', text: 'Live telemetry turn', at: new Date(nowMs).toISOString() });
  await send({ type: 'routing', agentId: 'claude', modelLabel: 'Claude Opus 4.6' });
  await send({ type: 'delta', text: 'Finished live turn cleanly.', agent: 'claude', modelLabel: 'Claude Opus 4.6' });
  await send({ type: 'turn_complete', agent: 'claude', runTelemetry: longRunTelemetry });
  await page.waitForTimeout(80);
  assert.equal(await page.locator('.run-telemetry').count(), 4, 'live turn_complete appends runTelemetry strip');

  assert.deepEqual(problems, [], `Unexpected webview console/page errors: ${problems.join('; ')}`);
  console.log('QUOTA-02 UI verification passed:', path.join(outDir, 'run-telemetry-dark.png'), path.join(outDir, 'run-telemetry-light.png'));
} finally {
  await browser.close();
}
