import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve('out/ui-review/gemini-api-keys');
fs.mkdirSync(outDir, { recursive: true });

const KEYS = [
  { id: 'k1', label: 'Account 1', hint: '4a2f', accountId: 'default', spentUsd: 8, remainingUsd: 0, capUsd: 8, turns: 9, estimated: 0, state: 'capped' },
  { id: 'k2', label: 'Account 2', hint: 'b91c', accountId: 'work', spentUsd: 5.9, remainingUsd: 2.1, capUsd: 8, turns: 6, estimated: 1, state: 'warn' },
  { id: 'k3', label: 'Account 3', hint: '07de', spentUsd: 1.25, remainingUsd: 6.75, capUsd: 8, turns: 2, estimated: 0, state: 'ok' },
  { id: 'k4', label: 'Account 4', hint: 'c3e8', spentUsd: 0, remainingUsd: 8, capUsd: 8, turns: 0, estimated: 0, state: 'ok' },
];
const api = {
  enabled: true, allowAutomation: false, priority: 'auto', autoSwitch: true, capUsd: 8, period: 'week',
  resetsAt: new Date(2026, 11, 14).toISOString(), keys: KEYS,
  byAccount: {
    default: { remainingUsd: 0, spentUsd: 8, capUsd: 8, count: 1, state: 'capped' },
    work: { remainingUsd: 2.1, spentUsd: 5.9, capUsd: 8, count: 1, state: 'warn' },
  },
  spentUsd: 15.15, budgetUsd: 32, remainingUsd: 16.85, unlinkedRemainingUsd: 14.75,
};

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const [width, theme] of [[900, 'dark'], [420, 'light']]) {
    const { page, problems } = await openChat(browser, { width, height: 900, theme });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await page.evaluate((t) => { document.body.classList.toggle('vscode-light', t === 'light'); document.body.classList.toggle('vscode-dark', t === 'dark'); }, theme);
    await send({ type: 'openSettings', tab: 'accounts' });
    await send({ type: 'fleet', models: [], pinged: true, services: {}, clis: { gemini: { path: '/usr/local/bin/agy', version: '1.5.18' } } });
    await send({
      type: 'cliConnections', setupNeeded: false, checking: false, geminiApi: api,
      profiles: {
        gemini: {
          active: 'default', switching: false,
          accounts: [
            { id: 'default', label: 'Default', signedInAs: 'me@gmail.com' },
            { id: 'work', label: 'Work', signedInAs: 'work@company.com' },
          ],
        },
      },
      providers: { gemini: { enabled: true, installed: true, auth: 'ready', note: '' } },
    });
    await page.locator('[data-inspect="gemini"]').click();
    const provider = page.locator('.cs-card.cs-provider[data-agent="gemini"]').first();
    const box = provider.locator('.cs-apikeys');
    await box.locator('.cs-apikey').nth(3).waitFor(); // the pane draws on the next frame, later on a busy machine
    assert.equal(await box.count(), 1);
    assert.equal(await box.locator('.cs-apikey').count(), 4);
    assert.equal(await box.locator('[data-field="label"]').count(), 0, 'no separate key name field');
    assert.deepEqual(await box.locator('.cs-apikey-name').allInnerTexts(), ['Default', 'Work', 'Any account', 'Any account']);
    assert.match(await box.locator('.cs-apikeys-sum').innerText(), /\$16\.85 left.*\$15\.15 of \$32 this week/);
    assert.match(await box.locator('.cs-apikey.is-capped .cs-apikey-spent').innerText(), /\$8 \/ \$8 · capped/);
    assert.equal(await box.locator('.cs-apikey.is-warn').count(), 1);
    assert.equal(await box.locator('.cs-apikey-bar').nth(1).getAttribute('aria-valuenow'), '74');
    // Google Spend Cap links appear at the very top of the card, above the key rows.
    const googlePos = await box.locator('.cs-apikeys-google').boundingBox();
    const listPos = await box.locator('.cs-apikeys-list').boundingBox();
    assert.ok(googlePos.y < listPos.y, 'Google Spend Cap links belong at the top of the card above the key list');
    // At rest, secondary forms (Add key & Fallback/routing) stay collapsed for a calm layout.
    assert.equal(await box.locator('.cs-apikeys-add').count(), 0, 'Add key form stays collapsed while keys exist');
    assert.equal(await box.locator('.cs-apikeys-advanced').count(), 0, 'Fallback & routing drawer stays collapsed at rest');
    // Account credit chips + unlinked pool chip render cleanly.
    assert.equal(await provider.locator('.cs-pill-credit').count(), 2);
    assert.equal(await provider.locator('.cs-pill-credit').nth(0).textContent(), 'capped');
    assert.equal(await provider.locator('.cs-pill-credit').nth(1).textContent(), '$2.10');
    assert.match(await provider.locator('.cs-pill-pool-credit').textContent(), /API \$14\.75 left/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `no horizontal overflow at ${width}`);
    // Spend text must never collide with or overlap the remove button at any width.
    const overlaps = await box.evaluate((el) => {
      const issues = [];
      for (const row of el.querySelectorAll('.cs-apikey')) {
        const spent = row.querySelector('.cs-apikey-spent')?.getBoundingClientRect();
        const trash = row.querySelector('.cs-icon-btn.is-danger')?.getBoundingClientRect();
        if (spent && trash && spent.right > trash.left + 0.5) {
          issues.push({ spentRight: spent.right, trashLeft: trash.left, text: row.querySelector('.cs-apikey-spent')?.textContent });
        }
      }
      return issues;
    });
    assert.deepEqual(overlaps, [], `no spend/trash overlap at ${width}`);
    await provider.scrollIntoViewIfNeeded();
    await provider.screenshot({ path: path.join(outDir, `keys-${theme}-${width}.png`) });

    // Manual refresh button: triggers op: 'refresh', spins, then settles to reassuring "Up to date" when unchanged
    // and "Updated" + "live" when spend changes.
    const refreshBtn = box.locator('.cs-apikeys-refresh');
    assert.equal(await refreshBtn.count(), 1);
    assert.equal(await refreshBtn.isVisible(), true);
    await refreshBtn.click();
    assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'geminiApiKey')), { type: 'geminiApiKey', op: 'refresh' });
    assert.equal(await refreshBtn.evaluate((el) => el.classList.contains('is-spinning')), true);
    assert.match(await box.locator('.cs-apikeys-sum').innerText(), /checking…/);
    const nowTs = Date.now();
    await send({ type: 'geminiApiKeyRefreshed', ok: true, checkedAt: nowTs });
    await page.waitForTimeout(480);
    assert.equal(await box.locator('.cs-apikeys-refresh').evaluate((el) => el.classList.contains('is-fresh')), true);
    assert.match(await box.locator('.cs-apikeys-sum').innerText(), /Up to date/);
    await box.locator('.cs-apikeys-head').screenshot({ path: path.join(outDir, `refresh-head-${theme}-${width}.png`) });
    await box.screenshot({ path: path.join(outDir, `keys-refreshed-${theme}-${width}.png`) });

    // Clicking again with an actual spend update shows "Updated" and reflects live in-flight spend.
    await box.locator('.cs-apikeys-refresh').click();
    const updatedKeys = KEYS.map((k, idx) => (idx === 1 ? { ...k, spentUsd: 6.45, remainingUsd: 1.55, inflightUsd: 0.55 } : k));
    await send({
      type: 'cliConnections', setupNeeded: false, checking: false,
      geminiApi: { ...api, keys: updatedKeys, spentUsd: 15.7, remainingUsd: 16.3, inflightUsd: 0.55, checkedAt: nowTs + 1000 },
      profiles: {
        gemini: {
          active: 'default', switching: false,
          accounts: [
            { id: 'default', label: 'Default', signedInAs: 'me@gmail.com' },
            { id: 'work', label: 'Work', signedInAs: 'work@company.com' },
          ],
        },
      },
      providers: { gemini: { enabled: true, installed: true, auth: 'ready', note: '' } },
    });
    await send({ type: 'geminiApiKeyRefreshed', ok: true, checkedAt: nowTs + 1000 });
    await page.waitForTimeout(480);
    assert.match(await box.locator('.cs-apikeys-sum').innerText(), /\$15\.70 of \$32 this week.*Updated/);
    assert.match(await box.locator('.cs-apikey').nth(1).locator('.cs-apikey-spent').innerText(), /\$6\.45 \/ \$8 · live/);

    // Expand Fallback & routing drawer: verify priority selector, switches, and fallback cap.
    await box.locator('[data-apikey-action="advanced"]').click();
    await box.screenshot({ path: path.join(outDir, `advanced-${theme}-${width}.png`) });
    const prioritySelect = box.locator('.cs-apikeys-priority-select');
    assert.equal(await prioritySelect.inputValue(), 'auto');
    await prioritySelect.selectOption('api-first');
    assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'geminiApiKey')), { type: 'geminiApiKey', op: 'priority', priority: 'api-first' });

    const autoSwitch = box.locator('.cs-apikeys-autoswitch [role="switch"]');
    assert.equal(await autoSwitch.getAttribute('aria-checked'), 'true');
    await autoSwitch.click();
    assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'geminiApiKey')), { type: 'geminiApiKey', op: 'autoSwitch', on: false });

    const automationSwitch = box.locator('.cs-apikeys-automation [role="switch"]');
    assert.equal(await automationSwitch.getAttribute('aria-checked'), 'false');
    await automationSwitch.click();
    assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'geminiApiKey')), { type: 'geminiApiKey', op: 'allowAutomation', on: true });

    const cap = box.locator('.cs-apikeys-usd input[type="number"]');
    await cap.fill('10');
    await cap.dispatchEvent('change');
    assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'geminiApiKey')), { type: 'geminiApiKey', op: 'cap', usd: '10' });
    await box.locator('[data-apikey-action="advanced"]').click();

    // "+ Add key" reveals the compact add form, sends once, and collapses back cleanly.
    await box.locator('[data-apikey-action="add"]').click();
    const addForm = box.locator('.cs-apikeys-add');
    await addForm.screenshot({ path: path.join(outDir, `add-key-${theme}-${width}.png`) });
    const authKey = 'AQ.' + 'example_-'.repeat(5);
    await box.locator('[data-field="key"]').fill(authKey);
    await box.locator('.cs-apikeys-add button[type="submit"]').click();
    assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'geminiApiKey')), { type: 'geminiApiKey', op: 'add', label: 'Default', key: authKey, accountId: 'default' });
    assert.equal(await box.locator('.cs-apikeys-add').count(), 0, 'add form collapses after submit');

    await box.locator('.cs-apikeys-head [role="switch"]').click();
    assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'geminiApiKey')), { type: 'geminiApiKey', op: 'enable', on: false });

    // Clicking a key's spend figure opens the single-input Google sync bar (accepts "$5.35" or "4,74 / 9,11").
    await box.locator('.cs-apikey').nth(1).locator('.cs-apikey-spent').click();
    await box.locator('.cs-apikey-cal').waitFor();
    await box.locator('.cs-apikey-cal [data-cal="expr"]').fill('4,74 / 9,11');
    assert.match(await box.locator('.cs-apikey-cal-preview').innerText(), /\$4\.80 spent · \$3\.20 left/);
    await box.screenshot({ path: path.join(outDir, `calibrate-${theme}-${width}.png`) });
    await box.locator('.cs-apikey-cal button[type="submit"]').click();
    assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.op === 'calibrate')), {
      type: 'geminiApiKey', op: 'calibrate', id: 'k2', remainingAmount: 4.74, creditTotal: 9.11, creditTotalUsd: 10,
    });

    // Top Google Spend Cap link opens Google AI Studio spend caps directly.
    await box.locator('[data-gcap="aistudio"]').click();
    assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.op === 'openGoogleSpendCap')), {
      type: 'geminiApiKey', op: 'openGoogleSpendCap', target: 'aistudio',
    });

    // Removing needs two clicks.
    const trash = box.locator('.cs-apikey').nth(2).locator('.cs-icon-btn.is-danger');
    await trash.click();
    assert.ok(!(await page.evaluate(() => window.sent.some((m) => m.op === 'remove'))), 'first click only arms');
    // The list is drawn again at any time, for example when "Updated" goes away: the first click still counts.
    await send({ type: 'geminiApiKeyError', text: '' });
    assert.equal(await trash.getAttribute('data-armed'), '1', 'a redraw keeps the first click');
    await trash.click();
    assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.op === 'remove')), { type: 'geminiApiKey', op: 'remove', id: 'k3' });

    await send({ type: 'geminiApiKeyError', text: 'That does not look like a Google AI Studio API key.' });
    assert.match(await page.locator('.cs-apikeys [role="alert"]').innerText(), /does not look like/);

    // Check API value split card in Usage & Limits tab.
    await send({ type: 'openSettings', tab: 'usage' });
    await send({
      type: 'apiValue',
      totalUsd: 1249.15, monthUsd: 315.15,
      subscriptionUsd: 1234, subscriptionMonthUsd: 300,
      apiKeyUsd: 15.15, apiKeyMonthUsd: 15.15,
      byAgent: { claude: 820, codex: 314, gemini: 115.15 },
      byAgentSubscription: { claude: 820, codex: 314, gemini: 100 },
      byAgentApiKey: { claude: 0, codex: 0, gemini: 15.15 },
      since: '2026-09-22T00:00:00Z', unpriced: 0, prices: { verified: '2026-11-15' },
    });
    const apiCard = page.locator('.cs-api-value');
    await apiCard.locator(':scope > summary').click();
    await page.waitForTimeout(100);
    assert.match(await apiCard.locator('[data-role="apiValueTotal"]').innerText(), /≈ \$1\.2k|\$1,234/);
    assert.equal(await apiCard.locator('[data-role="apiPaidTotal"]').innerText(), '$15.15');
    assert.match(await apiCard.locator('.cs-api-value-paid-sub').innerText(), /\+ \$15\.15 API key/);
    await apiCard.scrollIntoViewIfNeeded();
    await apiCard.screenshot({ path: path.join(outDir, `api-value-${theme}-${width}.png`) });

    // Close settings and verify chat inline cap-hold card.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    await send({
      type: 'apiCapHold', reason: 'midTurn', label: 'Account 1', turnUsd: 1.12, capUsd: 8,
      resetsAt: new Date(2026, 11, 14).toISOString(),
      nextKey: { id: 'k2', label: 'Account 2', left: 2.1 },
    });
    await page.waitForTimeout(100);
    const holdCard = page.locator('.auth-hold.cap-hold');
    assert.equal(await holdCard.count(), 1);
    assert.match(await holdCard.innerText(), /Stopped at Account 1’s \$8 cap/);
    await holdCard.screenshot({ path: path.join(outDir, `cap-hold-${theme}-${width}.png`) });
    await holdCard.locator('button', { hasText: 'Continue on subscription' }).click();
    assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'apiCapChoice')), { type: 'apiCapChoice', choice: 'subscription' });

    // Composer auto-scheduling: 0% Antigravity subscription quota must NOT force-schedule Gemini 4 Neon
    // when Gemini API keys are enabled with budget left, and must re-arm when keys are off/capped or on non-Neon models.
    await send({
      type: 'modelCatalog',
      catalog: [
        { id: 'gemini-4-neon-high', agent: 'gemini', model: 'gemini-4-neon-high', label: 'Gemini 4 Neon High', shortLabel: '4 Neon High' },
        { id: 'gemini-4-carbon-high', agent: 'gemini', model: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon High', shortLabel: '4 Carbon High' },
      ],
      available: [
        { id: 'gemini-4-neon-high', agent: 'gemini', model: 'gemini-4-neon-high', label: 'Gemini 4 Neon High', shortLabel: '4 Neon High' },
        { id: 'gemini-4-carbon-high', agent: 'gemini', model: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon High', shortLabel: '4 Carbon High' },
      ],
    });
    await send({ type: 'setActive', modelId: 'gemini-4-neon-high' });
    const resetAt = Math.floor(Date.now() / 1000) + 5400;
    await send({ type: 'quotas', quotas: { gemini: { remaining: 0, used: 100, resetsAt: resetAt, windowLabel: '5h' } } });
    // With API budget available from cliConnections above, Neon must NOT be auto-forced into scheduled mode.
    assert.equal(await page.locator('.composer').evaluate((el) => el.classList.contains('is-scheduled')), false, `${theme}: Neon with API budget stays unscheduled at 0% sub quota`);
    assert.doesNotMatch(await page.locator('#promptInput').getAttribute('placeholder') || '', /when quota resets/i);

    // Sending a prompt sends normally instead of calling scheduleTask.
    await page.locator('#promptInput').fill('Run on Gemini API key');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.sent.findLast((m) => m.type === 'send' || m.type === 'scheduleTask')?.type), 'send', `${theme}: sends normally instead of scheduling`);

    // When API keys are capped, Neon cleanly re-arms auto-scheduling at 0% subscription quota.
    const allCapped = { ...api, keys: KEYS.map((k) => ({ ...k, spentUsd: 8, remainingUsd: 0, state: 'capped' })), spentUsd: 32, remainingUsd: 0 };
    await send({
      type: 'cliConnections', setupNeeded: false, checking: false, geminiApi: allCapped,
      providers: { gemini: { enabled: true, installed: true, auth: 'ready', note: '' } },
    });
    assert.equal(await page.locator('.composer').evaluate((el) => el.classList.contains('is-scheduled')), true, `${theme}: Neon arms scheduling once all API keys are capped`);

    // Restoring API budget immediately disarms scheduling for Neon, while Carbon (non-Neon) still arms scheduling.
    await send({
      type: 'cliConnections', setupNeeded: false, checking: false, geminiApi: api,
      providers: { gemini: { enabled: true, installed: true, auth: 'ready', note: '' } },
    });
    assert.equal(await page.locator('.composer').evaluate((el) => el.classList.contains('is-scheduled')), false, `${theme}: Neon disarms scheduling once API budget is available`);
    await send({ type: 'setActive', modelId: 'gemini-4-carbon-high' });
    assert.equal(await page.locator('.composer').evaluate((el) => el.classList.contains('is-scheduled')), true, `${theme}: non-Neon Gemini model still auto-schedules at 0% quota`);

    assert.deepEqual(problems.filter((p) => !/favicon/i.test(String(p))), [], 'no console errors');
    await page.close();
  }
  console.log('gemini-api-keys-ui ok');
} finally {
  await browser.close();
}
