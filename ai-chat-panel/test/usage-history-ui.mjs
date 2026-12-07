// Visual + interaction test for Settings > Usage History tab (dark, light, and narrow 480px).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const out = process.argv[2] || 'out/ui-review/usage-history';
fs.mkdirSync(out, { recursive: true });

const send = (page, data) => page.evaluate((d) => window.dispatchEvent(new MessageEvent('message', { data: d })), data);

function sampleUsageHistory(range = '30d') {
  const days = range === '7d' ? 7 : range === 'all' ? 6 : 14;
  const series = Array.from({ length: days }, (_, i) => {
    const label = range === 'all' ? ['Jul \'26', 'Aug \'26', 'Sep \'26', 'Oct \'26', 'Nov \'26', 'Dec \'26'][i] : `Dec ${i + 1}`;
    const cTok = (4_200_000 + (i % 4) * 1_900_000);
    const xTok = (3_100_000 + ((i + 1) % 3) * 1_600_000);
    const gTok = (2_400_000 + ((i + 2) % 4) * 1_300_000);
    const total = cTok + xTok + gTok;
    const input = Math.round(total * 0.08);
    const output = Math.round(total * 0.03);
    const cache = total - input - output;
    const cUsd = (cTok / 1e6) * 2.4;
    const xUsd = (xTok / 1e6) * 1.9;
    const gUsd = (gTok / 1e6) * 1.3;
    return {
      key: `2026-12-${String(i + 1).padStart(2, '0')}`,
      label,
      input,
      output,
      cacheRead: Math.round(cache * 0.92),
      cacheWrite: Math.round(cache * 0.08),
      cache,
      total,
      usd: cUsd + xUsd + gUsd,
      byProvider: {
        claude: { total: cTok, usd: cUsd },
        codex: { total: xTok, usd: xUsd },
        gemini: { total: gTok, usd: gUsd },
      },
    };
  });

  return {
    range,
    bucketUnit: range === 'all' ? 'month' : 'day',
    since: '2026-07-04T10:00:00Z',
    generatedAt: '2026-12-08T00:45:00Z',
    prices: { verified: '2026-11-15', liveAt: Date.parse('2026-12-07T20:00:00Z') },
    totals: {
      input: 12_400_000,
      output: 4_820_000,
      cacheRead: 121_500_000,
      cacheWrite: 9_500_000,
      cache: 131_000_000,
      total: 148_220_000,
      usd: 412.8,
      subscriptionUsd: 406.4,
      apiKeyUsd: 6.4,
      cacheSavingsUsd: 186.4,
      turns: 1420,
      chats: 64,
      estimatedTurns: 12,
      unpricedTurns: 0,
    },
    byProvider: [
      { provider: 'claude', label: 'Claude Code', input: 5_200_000, output: 2_100_000, cache: 58_400_000, total: 65_700_000, usd: 214.5, turns: 610 },
      { provider: 'codex', label: 'Codex', input: 4_100_000, output: 1_620_000, cache: 42_100_000, total: 47_820_000, usd: 124.2, turns: 480 },
      { provider: 'gemini', label: 'Antigravity', input: 3_100_000, output: 1_100_000, cache: 30_500_000, total: 34_700_000, usd: 74.1, turns: 330 },
    ],
    byModel: [
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'claude', input: 3_400_000, output: 1_450_000, cache: 41_200_000, total: 46_050_000, usd: 168.4, turns: 380 },
      { id: 'gpt-6.2-sol', label: 'GPT 6.2 Sol', provider: 'codex', input: 4_100_000, output: 1_620_000, cache: 42_100_000, total: 47_820_000, usd: 124.2, turns: 480 },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', provider: 'gemini', input: 3_100_000, output: 1_100_000, cache: 30_500_000, total: 34_700_000, usd: 74.1, turns: 330 },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', provider: 'claude', input: 1_800_000, output: 650_000, cache: 17_200_000, total: 19_650_000, usd: 46.1, turns: 230 },
    ],
    byComponent: [
      { id: 'backend', label: 'Backend', input: 4_900_000, output: 1_900_000, cache: 52_000_000, total: 58_800_000, usd: 164.2, chats: 22, turns: 540 },
      { id: 'frontend', label: 'Interface', input: 3_400_000, output: 1_400_000, cache: 38_100_000, total: 42_900_000, usd: 121.5, chats: 18, turns: 410 },
      { id: 'agents', label: 'AI agents', input: 2_300_000, output: 860_000, cache: 24_900_000, total: 28_060_000, usd: 76.3, chats: 13, turns: 290 },
      { id: 'research', label: 'Research', input: 1_800_000, output: 660_000, cache: 16_000_000, total: 18_460_000, usd: 50.8, chats: 11, turns: 180 },
    ],
    series,
  };
}

const browser = await chromium.launch({ headless: true });
try {
  const configs = [
    { name: 'desktop-dark', width: 960, height: 820, theme: 'dark' },
    { name: 'desktop-light', width: 960, height: 820, theme: 'light' },
    { name: 'narrow-dark', width: 520, height: 780, theme: 'dark' },
  ];

  for (const cfg of configs) {
    const { page, problems } = await openChat(browser, { width: cfg.width, height: cfg.height, scale: 2, sidebar: false });
    if (cfg.theme === 'light') {
      await page.evaluate(() => { document.documentElement.classList.add('is-light'); document.body.classList.add('vscode-light'); });
    }
    await send(page, { type: 'chatLoaded', chat: { id: 'c1', messages: [] } });
    await send(page, { type: 'openSettings', tab: 'usageHistory' });
    await page.locator('#settingsModal').waitFor({ state: 'visible' });
    await send(page, { type: 'usageHistory', data: sampleUsageHistory('30d') });

    const pane = page.locator('#cs-pane-usageHistory');
    await pane.waitFor({ state: 'visible' });
    await page.waitForTimeout(100);

    assert.equal(await pane.locator('[data-role="uhTotalTokens"]').innerText(), '148M');
    assert.equal(await pane.locator('[data-role="uhTotalUsd"]').innerText(), '≈ $412.8');
    assert.equal(await pane.locator('.cs-uh-bar-col').count(), 14);
    assert.equal(await pane.locator('[data-role="uhTable"] .cs-uh-row:not(.is-head)').count(), 4);
    assert.equal(await pane.locator('[data-role="uhCompTable"] .cs-uh-row:not(.is-head)').count(), 4);

    // Screenshot full Usage History Settings view tightly
    if (cfg.name === 'desktop-dark' || cfg.name === 'desktop-light') {
      await page.locator('#settingsModal .fs-modal-sheet').screenshot({ path: path.join(out, `usage-history-${cfg.name}.png`) });
      if (cfg.name === 'desktop-dark') {
        await pane.locator('.cs-uh-table-card').scrollIntoViewIfNeeded();
        await pane.locator('.cs-uh-table-card').screenshot({ path: path.join(out, 'usage-history-models-dark.png') });
        await pane.locator('.cs-uh-comp-card').scrollIntoViewIfNeeded();
        await pane.locator('.cs-uh-comp-card').screenshot({ path: path.join(out, 'usage-history-components-dark.png') });
        await pane.locator('[data-role="uhKpis"]').scrollIntoViewIfNeeded();
      }
    } else {
      await pane.screenshot({ path: path.join(out, `usage-history-${cfg.name}.png`) });
    }

    // Exercise interactive controls: In/Out/Cache stack, API cost metric, Providers table, and 7D range
    await pane.locator('[data-uh-stack="type"]').click();
    assert.equal(await pane.locator('.cs-uh-legend .cs-uh-leg-item').count(), 3, 'In/Out/Cache legend shows 3 items');
    if (cfg.name === 'desktop-dark') {
      await pane.locator('.cs-uh-chart-card').screenshot({ path: path.join(out, 'usage-history-token-types-dark.png') });
    }

    await pane.locator('[data-uh-metric="cost"]').click();
    assert.match(await pane.locator('[data-role="uhChartTitle"]').innerText(), /Equivalent API cost/);

    await pane.locator('[data-uh-group="provider"]').click();
    assert.equal(await pane.locator('[data-role="uhTable"] .cs-uh-row:not(.is-head)').count(), 3);

    await pane.locator('[data-uh-range="7d"]').click();
    const req = await page.evaluate(() => window.sent.findLast((m) => m.type === 'requestUsageHistory'));
    assert.equal(req?.range, '7d');

    assert.deepEqual(problems, [], `No browser errors in ${cfg.name}`);
    await page.close();
  }
  console.log('usage-history-ui ok');
} finally {
  await browser.close();
}
