// GROK-01 visual & DOM verification against the real webview harness (no CLI, no model calls).
// Verifies official xAI Grok SVG mark across surfaces and all 3 Grok usage states:
// finite (65%), exhausted finite (0%), unavailable, and unlimited (ring hidden + Settings popover).
// Saves tight dark & light screenshots to out/ui-review/grok01/.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const require = createRequire(import.meta.url);
const { parseGrokUsageJson, parseGrokUsageText } = require('../lib/grok-usage.ts');
const { shapeQuotas } = require('../lib/quota-bridge.js');
const { models } = require('./model-fixture.js');

const outDir = path.resolve('out/ui-review/grok01');
fs.mkdirSync(outDir, { recursive: true });
process.env.AI_CHAT_PANEL_QUOTA_CACHE = path.join(os.tmpdir(), `ai-chat-panel-grok01-ui-${process.pid}.json`);

const OFFICIAL_PATH_PREFIX = 'M9.27 15.29l7.978-5.897';
const LEGACY_PATH_PREFIX = 'M18.92 3.45';

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 780, height: 780, sidebar: true, realTime: true });
  const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  const setTheme = async (light) => {
    await page.evaluate((isLight) => {
      document.body.classList.toggle('vscode-light', isLight);
      document.body.classList.toggle('vscode-dark', !isLight);
    }, light);
    await page.waitForTimeout(80);
  };

  const grokModel = { id: 'grok-4.7', agent: 'grok', model: 'grok-4.7', effort: null, label: 'Grok 4.7', isDefault: true };
  const catalog = [...models, grokModel];
  const nowSec = Math.floor(await page.evaluate(() => Date.now()) / 1000);
  const nowMs = nowSec * 1000;
  const futureIso = new Date((nowSec + 2 * 3600 + 25 * 60) * 1000).toISOString();

  const stdQuota = (remaining, resetsAt) => ({
    remaining,
    used: 100 - remaining,
    resetsAt,
    windowMinutes: 300,
    windowLabel: '5h',
    secondary: { remaining: 82, used: 18, resetsAt: resetsAt + 86400 * 3, windowMinutes: 10080, windowLabel: '7d' },
  });

  const baseConnections = {
    type: 'cliConnections',
    setupNeeded: false,
    checking: false,
    profiles: {
      grok: {
        active: 'default',
        switching: false,
        accounts: [
          { id: 'default', label: 'Default', signedInAs: 'dev@x.ai' },
          { id: 'heavy', label: 'Heavy', signedInAs: 'heavy@x.ai' },
        ],
      },
    },
    providers: {
      claude: { enabled: true, installed: true, auth: 'connected', note: '' },
      codex: { enabled: true, installed: true, auth: 'connected', note: '' },
      gemini: { enabled: true, installed: true, auth: 'connected', note: '' },
      copilot: { enabled: false, installed: false, auth: 'missing', note: '' },
      grok: { enabled: true, installed: true, auth: 'connected', note: '' },
    },
  };

  await send({ type: 'modelCatalog', catalog, available: catalog });
  await send(baseConnections);
  // Select Grok in the composer so the official Grok mark is visible in the composer pill too.
  await send({ type: 'modelChanged', modelId: 'grok-4.7', agent: 'grok' });

  const railBottom = page.locator('.rail-bottom');
  const grokCard = page.locator('#modelCards .model-card[data-agent="grok"]');

  const clipRailAndPill = async (file) => {
    const railBox = await railBottom.boundingBox();
    assert.ok(railBox && railBox.width > 0 && railBox.height > 0, 'rail-bottom must have a visible box');
    const padX = 24;
    const x = Math.max(0, railBox.x - padX);
    const y = Math.max(0, railBox.y - 12);
    const width = Math.min(780 - x, railBox.width + padX + 12);
    const height = Math.min(780 - y, railBox.height + 24);
    await page.screenshot({ path: path.join(outDir, file), clip: { x, y, width, height }, animations: 'disabled' });
  };

  // --- State 1: Finite 65% left ---
  const finiteShaped = shapeQuotas({
    claude: stdQuota(92, nowSec + 12000),
    codex: stdQuota(74, nowSec + 14000),
    gemini: stdQuota(88, nowSec + 15000),
    grok: parseGrokUsageJson({ plan: 'Grok Build Pro', remainingPercent: 65, resetAt: futureIso, window: '5h' }, nowMs),
  });
  await send({ type: 'quotas', quotas: finiteShaped });
  await page.waitForTimeout(100);

  assert.equal(await grokCard.count(), 1, 'finite Grok ring must be visible');
  assert.equal(await grokCard.locator('.model-card-5h').textContent(), '65%');
  assert.equal(await grokCard.evaluate((el) => el.classList.contains('is-empty')), false);
  assert.equal(await grokCard.evaluate((el) => el.classList.contains('is-exhausted')), false);
  assert.equal(await grokCard.evaluate((el) => el.classList.contains('is-quota-unavailable')), false);

  const ringPath = await grokCard.locator('.ring-logo svg path').getAttribute('d');
  assert.ok(ringPath?.startsWith(OFFICIAL_PATH_PREFIX), `Expected official Grok SVG path in ring, got: ${ringPath}`);
  assert.ok(!ringPath.includes(LEGACY_PATH_PREFIX), 'Legacy approximate Grok SVG must not be rendered');

  await setTheme(false);
  await clipRailAndPill('grok-finite-dark.png');
  await setTheme(true);
  await clipRailAndPill('grok-finite-light.png');

  // --- State 2: Exhausted finite 0% left (MUST stay visible, NOT hidden, NOT unavailable) ---
  const exhaustedShaped = shapeQuotas({
    claude: stdQuota(92, nowSec + 12000),
    codex: stdQuota(74, nowSec + 14000),
    gemini: stdQuota(88, nowSec + 15000),
    grok: parseGrokUsageJson({ plan: 'Grok Build Free', remaining: 0, limit: 100, resetAt: futureIso, window: '5h' }, nowMs),
  });
  await send({ type: 'quotas', quotas: exhaustedShaped });
  await page.waitForTimeout(100);

  assert.equal(await grokCard.count(), 1, 'exhausted 0% Grok ring must stay visible');
  assert.equal(await grokCard.locator('.model-card-5h').textContent(), '0%');
  assert.equal(await grokCard.evaluate((el) => el.classList.contains('is-exhausted')), true);
  assert.equal(await grokCard.evaluate((el) => el.classList.contains('is-empty')), false);
  assert.equal(await grokCard.evaluate((el) => el.classList.contains('is-quota-unavailable')), false);
  assert.equal(await grokCard.locator('.ring-burn-val').textContent(), 'Usage is spent');

  await setTheme(false);
  await clipRailAndPill('grok-exhausted-0pct-dark.png');
  await setTheme(true);
  await clipRailAndPill('grok-exhausted-0pct-light.png');

  // Also verify exhausted finite with NO resetAt stays 0% exhausted (never hidden or assumed fresh)
  const exhaustedUndated = shapeQuotas({
    claude: stdQuota(92, nowSec + 12000),
    codex: stdQuota(74, nowSec + 14000),
    gemini: stdQuota(88, nowSec + 15000),
    grok: parseGrokUsageJson({ plan: 'Grok Starter', used: 50, limit: 50 }, nowMs),
  });
  await send({ type: 'quotas', quotas: exhaustedUndated });
  assert.equal(await grokCard.locator('.model-card-5h').textContent(), '0%');
  assert.equal(await grokCard.evaluate((el) => el.classList.contains('is-exhausted')), true);

  // --- State 3: Unavailable (auto-hidden by default, toggleable via right-click Usage circles menu) ---
  const unavailableShaped = shapeQuotas({
    claude: stdQuota(92, nowSec + 12000),
    codex: stdQuota(74, nowSec + 14000),
    gemini: stdQuota(88, nowSec + 15000),
    grok: parseGrokUsageText("Sorry, we can't show your plan's usage here yet.", nowMs),
  });
  await send({ type: 'quotas', quotas: unavailableShaped });
  await page.waitForTimeout(100);

  assert.equal(await grokCard.count(), 0, 'unavailable Grok circle is auto-hidden by default');
  assert.equal(await page.locator('#modelCards .model-card').count(), 3, 'live provider rings stay visible');

  // Right-click any visible usage circle to configure visibility; toggle Grok on to inspect unavailable state.
  await page.locator('#modelCards .model-card-claude .ring').click({ button: 'right' });
  const usageMenu = page.locator('.image-context-menu.is-usage-menu');
  await usageMenu.waitFor({ state: 'visible', timeout: 4000 });
  const grokToggle = usageMenu.locator('[data-action="toggleUsageRing:grok"]');
  assert.equal(await grokToggle.getAttribute('aria-checked'), 'false');
  assert.equal(await grokToggle.locator('.image-context-hint').textContent(), 'No quota');
  await grokToggle.click();
  await page.waitForTimeout(80);

  assert.equal(await usageMenu.isVisible(), true, 'usage circle menu stays open for multi-toggle');
  assert.equal(await grokToggle.getAttribute('aria-checked'), 'true');
  assert.equal(await grokCard.count(), 1, 'overriding Grok to show reveals honest unavailable ring');
  assert.equal(await grokCard.evaluate((el) => el.classList.contains('is-quota-unavailable')), true);
  assert.equal(await grokCard.evaluate((el) => el.classList.contains('is-exhausted')), false);
  assert.equal(await grokCard.locator('.model-card-5h').textContent(), '—');
  assert.equal(await grokCard.locator('.model-card-reset').textContent(), 'No quota');
  assert.match((await grokCard.getAttribute('title')) || '', /Quota unavailable.*can't show your plan's usage here yet/i);

  // Also test hiding a live provider and resetting to automatic.
  const codexToggle = usageMenu.locator('[data-action="toggleUsageRing:codex"]');
  await codexToggle.click();
  await page.waitForTimeout(60);
  assert.equal(await page.locator('#modelCards .model-card-codex').count(), 0, 'unchecking Codex hides its circle');
  await usageMenu.locator('[data-action="resetUsageRings"]').click();
  await page.waitForTimeout(80);
  assert.equal(await usageMenu.count(), 0, 'Reset to automatic closes menu');
  assert.equal(await page.locator('#modelCards .model-card-codex').count(), 1, 'Reset restores live Codex circle');
  assert.equal(await grokCard.count(), 0, 'Reset re-hides unavailable Grok circle');

  // Re-enable Grok briefly to keep the unavailable screenshot coverage intact, then reset before State 4.
  await send({ type: 'usageRingVisibility', value: { grok: 'show' } });
  await page.waitForTimeout(80);
  await setTheme(false);
  await clipRailAndPill('grok-unavailable-dark.png');
  await setTheme(true);
  await clipRailAndPill('grok-unavailable-light.png');
  await send({ type: 'usageRingVisibility', value: {} });
  await page.waitForTimeout(60);

  // --- State 4: Unlimited (usage ring hidden entirely) ---
  const unlimitedShaped = shapeQuotas({
    claude: stdQuota(92, nowSec + 12000),
    codex: stdQuota(74, nowSec + 14000),
    gemini: stdQuota(88, nowSec + 15000),
    grok: parseGrokUsageJson({ unlimited: true, plan: 'SuperGrok Heavy' }, nowMs),
  });
  await send({ type: 'quotas', quotas: unlimitedShaped });
  await page.waitForTimeout(100);

  assert.equal(await grokCard.count(), 0, 'unlimited Grok plan must hide its usage ring entirely');
  assert.equal(await page.locator('#modelCards .model-card').count(), 3, 'other provider rings stay intact');

  await setTheme(false);
  await clipRailAndPill('grok-unlimited-hidden-dark.png');
  await setTheme(true);
  await clipRailAndPill('grok-unlimited-hidden-light.png');

  // --- Settings -> Accounts: Official Grok mark + Unlimited usage popover ---
  await setTheme(false);
  await send({ type: 'openSettings', tab: 'general' });
  await send({
    type: 'fleet',
    models: catalog,
    pinged: true,
    services: {},
    clis: {
      claude: { path: '/usr/local/bin/claude', version: '2.1.40' },
      codex: { path: '/usr/local/bin/codex', version: '0.114.0' },
      gemini: { path: '/usr/local/bin/agy', version: '1.5.18' },
      grok: { path: '/usr/local/bin/grok', version: '0.4.2' },
    },
  });
  await send(baseConnections);
  await page.waitForTimeout(120);

  const settingsGrokCard = page.locator('.cs-provider[data-agent="grok"]', { has: page.locator('.cs-accounts') });
  await settingsGrokCard.scrollIntoViewIfNeeded();
  const settingsPath = await settingsGrokCard.locator('.cs-icon svg path').getAttribute('d');
  assert.ok(settingsPath?.startsWith(OFFICIAL_PATH_PREFIX), `Expected official Grok SVG path in Settings, got: ${settingsPath}`);

  // Right-click Grok account pill -> Show usage -> Unlimited popover
  await settingsGrokCard.locator('.cs-accounts button', { hasText: 'Heavy' }).click({ button: 'right' });
  const ctxMenu = page.locator('.image-context-menu');
  await ctxMenu.locator('[data-action="usage"]').click();
  await send({
    type: 'accountUsage',
    agent: 'grok',
    id: 'heavy',
    unlimited: true,
    unavailable: false,
    windows: [],
    plan: 'SuperGrok Heavy',
  });
  await page.waitForTimeout(120);

  const pop = page.locator('.cs-acct-usage');
  assert.equal(await pop.locator('.cs-acct-usage-unlimited').textContent(), 'Unlimited');
  assert.equal(await pop.locator('.cs-usage-row').count(), 0, 'unlimited popover has no misleading quota bar');
  assert.equal(await pop.locator('.cs-acct-usage-error').count(), 0, 'unlimited popover is not an error');
  assert.match((await pop.textContent()) || '', /SuperGrok Heavy/);

  const clipSettingsPopover = async (file) => {
    const cardBox = await settingsGrokCard.boundingBox();
    const popBox = await pop.boundingBox();
    assert.ok(cardBox && popBox, 'settings card and usage popover must be visible');
    const x = Math.max(0, Math.min(cardBox.x, popBox.x) - 10);
    const y = Math.max(0, Math.min(cardBox.y, popBox.y) - 10);
    const right = Math.min(780, Math.max(cardBox.x + cardBox.width, popBox.x + popBox.width) + 10);
    const bottom = Math.min(780, Math.max(cardBox.y + cardBox.height, popBox.y + popBox.height) + 10);
    await page.screenshot({ path: path.join(outDir, file), clip: { x, y, width: right - x, height: bottom - y }, animations: 'disabled' });
  };

  await setTheme(false);
  await clipSettingsPopover('grok-settings-unlimited-dark.png');
  await setTheme(true);
  await clipSettingsPopover('grok-settings-unlimited-light.png');

  assert.deepEqual(problems, [], `Unexpected webview errors: ${JSON.stringify(problems)}`);
  console.log(`GROK-01 UI verification passed (dark + light screenshots saved in ${outDir}).`);
} finally {
  await browser.close();
}
