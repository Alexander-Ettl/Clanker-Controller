import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startAtlasServer } from './atlas-test-server.mts';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const { connectCompare } = require('../lib/atlas-compare.ts');
const COMPOSER_FEATURES = require('../webview-src/scripts/composer-features.ts');

const root = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const outDir = path.join(root, 'out', 'ui-review', 'atlas-compare');
fs.mkdirSync(outDir, { recursive: true });

const { origin, close } = await startAtlasServer();

let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });

  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()} (${msg.location().url})`);
  });

  await page.goto(`${origin}/#compare`, { waitUntil: 'networkidle' });
  await page.locator('#page-compare').waitFor({ state: 'visible' });

  const assertNoOverflow = async (label) => {
    const metrics = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    assert.ok(metrics.sw <= metrics.iw + 1, `${label} overflow: ${metrics.sw} > ${metrics.iw}`);
  };

  const market = JSON.parse(fs.readFileSync(path.join(root, 'apps/proposal/public/landscape.json'), 'utf8'));
  const tasks = page.locator('#marketTasks details');
  await tasks.first().waitFor();
  assert.equal(await tasks.count(), market.rows.length);
  for (const product of ['T3 Code', 'Conductor', 'Claude Code']) {
    await page.selectOption('#marketFilter', product);
    const matches = market.rows.filter(row => row.peers.some(([name]) => name === product));
    assert.equal(await tasks.count(), matches.length);
    assert.ok(matches.length > 0);
    assert.deepEqual(await tasks.locator('summary b').allTextContents(), matches.map(row => row.job));
    assert.equal(await tasks.locator('a[href^="https://"]').count(), matches.length);
    assert.equal(await page.locator('#marketTasks details[open]').count(), matches.length);
  }
  await page.selectOption('#marketFilter', '');
  assert.equal(await tasks.count(), market.rows.length);

  const total = await page.evaluate(() => window.COMPETITOR_MATRIX.length);
  assert.ok(total >= 30, 'baseline comparisons are present');
  assert.equal(await page.locator('#compareRows tr').count(), total);
  assert.equal((await page.locator('#compareShown').textContent()).trim(), `${total} / ${total} shown`);
  await assertNoOverflow('desktop-all');

  await page.locator('[data-cmp-kpi="have"]').click();
  const haveCount = await page.locator('#compareRows tr').count();
  assert.ok(haveCount >= 14, `have KPI filters to implemented parity rows (got ${haveCount})`);
  assert.equal(await page.evaluate(() => location.hash), '#compare/have');

  // Tight crop around KPI strip, toolbar, and top rows.
  const kpiBox = await page.locator('#compareKpis').boundingBox();
  const tableBox = await page.locator('.cmp-matrix-card').boundingBox();
  assert.ok(kpiBox && tableBox, 'compare elements have bounding boxes');
  const cropY = Math.max(0, Math.floor(kpiBox.y - 12));
  const cropH = Math.min(900 - cropY, Math.ceil((tableBox.y - kpiBox.y) + 460));
  await page.screenshot({
    path: path.join(outDir, 'compare-crop.png'),
    clip: { x: Math.max(0, Math.floor(kpiBox.x - 12)), y: cropY, width: Math.ceil(kpiBox.width + 24), height: cropH },
  });
  await page.screenshot({ path: path.join(outDir, 'compare-desktop-ink.png') });

  // Provider + search filtering
  await page.locator('[data-cmp-provider="claude"]').click();
  const claudeHaveCount = await page.locator('#compareRows tr').count();
  assert.ok(claudeHaveCount > 0 && claudeHaveCount <= haveCount, `expected Claude parity rows (got ${claudeHaveCount})`);

  const verifiedClaude = await page.evaluate(() => window.COMPETITOR_MATRIX.filter(row =>
    row.status === 'have' && ['yes', 'part'].includes(row.providers.claude[0])).length);
  assert.equal(claudeHaveCount, verifiedClaude, 'a provider filter excludes unverified cells');

  await page.locator('#compareSearch').fill('Shift+Tab');
  assert.equal(await page.locator('#compareRows tr').count(), 1, 'search narrows to Plan Mode');

  // Live Composer: full inventory, live pairing, action forwarding, and reply streaming.
  await page.locator('#composerCompare summary').click();
  assert.equal(await page.locator('#composerFeatures button').count(), COMPOSER_FEATURES.length, 'every base composer feature renders');
  assert.equal(await page.locator('#composerFeatures button').first().isDisabled(), true, 'controls stay disabled until paired');
  await page.locator('#composerFilter').fill('worktree');
  assert.equal(await page.locator('#composerFeatures button').count(), 1, 'composer filter narrows to Git worktree');
  await page.locator('#composerFilter').fill('');

  await page.locator('#composerConnect').click();
  await page.locator('#composerCode').waitFor({ state: 'visible' });
  const pairCode = await page.locator('#composerCode').inputValue();
  assert.match(pairCode, /^\d+-[0-9a-f]{32}$/, 'pairing code uses port-token format');

  const receivedActions = [];
  let hostReady;
  const readyPromise = new Promise((resolve) => { hostReady = resolve; });
  const channel = connectCompare(pairCode, (feature) => {
    receivedActions.push(feature);
    if (feature === 'connected') hostReady();
  }, () => {});
  await readyPromise;

  const streamedCatalog = [
    ...COMPOSER_FEATURES,
    ['skill:ponytail', 'ponytail', 'Attach skill'],
    ['cmd:claude:review', '/review', 'claude · Review changes'],
  ];
  channel.send('catalogStart');
  for (let i = 0; i < streamedCatalog.length; i += 16) channel.send('catalog', JSON.stringify(streamedCatalog.slice(i, i + 16)));
  channel.send('catalogEnd');

  await page.waitForFunction((expected) => document.querySelectorAll('#composerFeatures button:not(:disabled)').length === expected, streamedCatalog.length);
  await page.locator('#composerFeatures button[data-feature="worktree"]').click();
  await page.locator('#composerFeatures button[data-feature="skill:ponytail"]').click();
  await page.waitForTimeout(80);
  assert.ok(receivedActions.includes('worktree'), 'clicking Git worktree streams action to Clanker');
  assert.ok(receivedActions.includes('skill:ponytail'), 'clicking a skill streams action to Clanker');

  channel.send('tool_start', 'tool start · Read');
  channel.send('delta', 'Streaming live from Clanker Controller without opening Claude Code.');
  channel.send('turn_complete', 'turn complete');
  await page.locator('#composerFeed').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.getElementById('composerFeed')?.textContent?.includes('Streaming live from Clanker Controller'));
  await assertNoOverflow('desktop-live-composer');

  const liveBox = await page.locator('#composerCompare').boundingBox();
  assert.ok(liveBox, 'Live Composer card has a bounding box');
  await page.screenshot({
    path: path.join(outDir, 'live-composer-connected.png'),
    clip: {
      x: Math.max(0, Math.floor(liveBox.x - 10)),
      y: Math.max(0, Math.floor(liveBox.y - 10)),
      width: Math.min(1440, Math.ceil(liveBox.width + 20)),
      height: Math.min(900 - Math.max(0, Math.floor(liveBox.y - 10)), Math.ceil(liveBox.height + 20)),
    },
  });

  channel.close();
  await page.waitForFunction(() => document.getElementById('composerConnect')?.textContent === 'Connect chat');
  await page.locator('#composerCompare summary').click();

  // Real chat webview: verify atlasComposer dispatches skills (without colon bug), worktree, and extensions.
  const chat = await openChat(browser, { width: 640, height: 700, scale: 1 });
  const pushToChat = (data) => chat.page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  await pushToChat({ type: 'skills', skills: [{ name: 'ponytail', description: 'Minimal fix' }], favorites: [], extensions: { mcps: [], plugins: [] } });
  await pushToChat({ type: 'slashCommands', commands: [{ name: 'worktree', description: 'Git worktree', agent: 'claude', panel: true }] });
  await pushToChat({ type: 'atlasComposer', feature: 'connected' });
  const catalogMsg = await chat.page.evaluate(() => window.sent.findLast((m) => m.type === 'atlasCatalog'));
  assert.ok(catalogMsg?.features?.some(([id]) => id === 'skill:ponytail'), 'chat publishes skills to Atlas catalog');
  assert.ok(catalogMsg?.features?.some(([id]) => id === 'worktree'), 'chat publishes composer features to Atlas catalog');
  await pushToChat({ type: 'atlasComposer', feature: 'skill:ponytail' });
  assert.equal(await chat.page.locator('.skill-chip .attachment-name').innerText(), 'ponytail', 'skill:ponytail attaches ponytail without leading colon');
  await pushToChat({ type: 'atlasComposer', feature: 'worktree' });
  assert.deepEqual(await chat.page.evaluate(() => window.sent.findLast((m) => m.type === 'worktreeMenu')), { type: 'worktreeMenu' });
  await pushToChat({ type: 'atlasComposer', feature: 'extensions' });
  assert.equal(await chat.page.locator('#appsModal').isVisible(), true, 'extensions opens the in-panel Apps & MCP popup');
  assert.deepEqual(chat.problems, []);
  await chat.page.close();

  // Reset and verify Paper theme + mobile viewport
  await page.locator('#compareSearch').fill('');
  await page.locator('[data-cmp-provider="all"]').click();
  await page.locator('[data-cmp-status="all"]').click();
  await page.locator('[data-theme="paper"]').click();
  await page.waitForTimeout(220);
  await page.screenshot({ path: path.join(outDir, 'compare-desktop-paper.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(100);
  await assertNoOverflow('mobile-390');
  await page.screenshot({ path: path.join(outDir, 'compare-mobile-paper.png') });

  assert.equal(errors.length, 0, `Browser errors:\n${errors.join('\n')}`);
  console.log(`atlas-compare ok (${total} rows, ${claudeHaveCount} Claude parity rows, ${streamedCatalog.length} live composer items, desktop + mobile verified)`);
} finally {
  await browser?.close();
  close();
}
