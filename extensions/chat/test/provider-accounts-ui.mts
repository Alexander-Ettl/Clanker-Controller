import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const outDir = path.resolve('out/ui-review/provider-accounts');
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 900, height: 900 });
  const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  await send({ type: 'openSettings', tab: 'general' });
  await send({
    type: 'fleet',
    models: [],
    pinged: true,
    services: {},
    clis: {
      claude: { path: '/usr/local/bin/claude', version: '2.1.40' },
      codex: { path: '/usr/local/bin/codex', version: '0.114.0' },
      gemini: { path: '/usr/local/bin/agy', version: '1.5.18' },
      copilot: { path: '/usr/local/bin/copilot', version: '0.0.420' },
    },
  });
  const connections = {
    type: 'cliConnections',
    setupNeeded: false,
    checking: false,
    profiles: {
      codex: { active: 'a1', switching: false, accounts: [{ id: 'default', label: 'Personal' }, { id: 'a1', label: 'Work' }] },
      gemini: { active: 'default', switching: false, notice: 'Account already exists: me@gmail.com is already connected as "Default".',
        accounts: [{ id: 'default', label: 'Default', signedInAs: 'me@gmail.com' }, { id: 'g1', label: 'Studio', signedInAs: 'Me@gmail.com' }, { id: 'g2', label: 'Work', signedInAs: 'work@gmail.com' }] },
      copilot: { active: 'default', switching: false, accounts: [{ id: 'default', label: 'Personal' }] },
    },
    providers: {
      claude: { enabled: true, installed: true, auth: 'connected', note: '' },
      codex: { enabled: true, installed: true, auth: 'connected', note: '' },
      gemini: { enabled: true, installed: true, auth: 'ready', note: '' },
      copilot: { enabled: true, installed: true, auth: 'ready', note: '' },
    },
  };
  await send(connections);
  // Settings mounts lazily. Inactive providers are attached but hidden.
  await page.locator('.cs-provider[data-agent="codex"] .cs-accounts').waitFor({ state: 'attached' });

  assert.equal(await page.locator('.cs-provider[data-agent="claude"] .cs-accounts').count(), 0, 'Claude stays single-account');
  assert.equal(await page.locator('.cs-provider[data-agent="codex"] .cs-accounts').count(), 1);
  assert.equal(await page.locator('.cs-provider[data-agent="gemini"] .cs-accounts').count(), 1);
  assert.equal(await page.locator('.cs-provider[data-agent="copilot"] .cs-accounts').count(), 1);

  const inspect = async (agent) => {
    const button = page.locator(`[data-inspect="${agent}"]`);
    await button.click();
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await page.locator('[data-role="providers"] .cs-provider:visible').evaluateAll(cards => cards.map(c => c.dataset.agent)), [agent]);
  };
  await inspect('codex');
  await send(connections);
  assert.equal(await page.locator('[data-inspect="codex"]').getAttribute('aria-pressed'), 'true');
  await page.locator('.cs-inspector').screenshot({ path: path.join(outDir, 'providers-desktop.png') });

  await page.locator('.cs-provider[data-agent="codex"] .cs-accounts button', { hasText: 'Personal' }).click();
  assert.deepEqual(
    await page.evaluate(() => window.sent.findLast((m) => m.type === 'providerAccount')),
    { type: 'providerAccount', agent: 'codex', op: 'use', id: 'default' },
  );

  await inspect('copilot');
  await page.locator('.cs-provider[data-agent="copilot"] .cs-accounts button', { hasText: '+ Add account' }).click();
  await page.locator('.cs-provider[data-agent="copilot"] .cs-account-form input').fill('Enterprise');
  await page.locator('.cs-provider[data-agent="copilot"] .cs-account-form button[type="submit"]').click();
  assert.deepEqual(
    await page.evaluate(() => window.sent.findLast((m) => m.type === 'providerAccount')),
    { type: 'providerAccount', agent: 'copilot', op: 'add', label: 'Enterprise' },
  );

  const search = page.getByRole('combobox', { name: 'Search settings' });
  await search.fill('Antigravity');
  await search.press('Enter');
  await page.locator('[data-inspect="gemini"][aria-pressed="true"]').waitFor();
  const gemini = page.locator('.cs-provider[data-agent="gemini"] .cs-accounts');
  assert.match(await gemini.locator('button', { hasText: 'Work' }).getAttribute('title'), /^Signed in as work@gmail\.com\n/);
  assert.match(await gemini.locator('button', { hasText: 'Studio' }).getAttribute('title'), /Same account as Default/);
  assert.equal(await gemini.locator('.cs-company.is-duplicate').count(), 2);
  assert.match(await gemini.locator('.cs-account-notice').textContent(), /Account already exists/);
  await page.locator('.cs-provider[data-agent="gemini"]', { has: page.locator('.cs-accounts') }).screenshot({ path: path.join(outDir, 'gemini-duplicates.png') });
  const geminiProfiles = connections.profiles.gemini;
  const defaultPill = gemini.getByRole('button', { name: 'Default', exact: true });
  const studioPill = gemini.getByRole('button', { name: 'Studio', exact: true });
  await send({ ...connections, profiles: { ...connections.profiles, gemini: { ...geminiProfiles, notice: '', accounts: [
    { ...geminiProfiles.accounts[0], identityVerified: false },
    ...geminiProfiles.accounts.slice(1),
  ] } } });
  assert.equal(await gemini.locator('.is-duplicate').count(), 0, 'a historical sign-in cannot mark another account as a duplicate');
  assert.match(await defaultPill.getAttribute('title'), /^Last recorded sign-in: me@gmail\.com\nCurrent identity could not be verified\./);
  assert.match(await studioPill.getAttribute('title'), /^Signed in as Me@gmail\.com\n/);
  await gemini.screenshot({ path: path.join(outDir, 'gemini-account-identities.png'), animations: 'disabled' });
  await send({ ...connections, providers: { ...connections.providers, gemini: { ...connections.providers.gemini, auth: 'signin' } } });
  assert.equal(await gemini.locator('.is-duplicate').count(), 0, 'a signed-out profile cannot mark its peer as a duplicate');
  await send(connections);
  await gemini.locator('button', { hasText: 'Sign out' }).click();
  assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'geminiAccount')), { type: 'geminiAccount', op: 'signOut', id: 'default' });
  await gemini.locator('button', { hasText: 'Remove' }).click();
  assert.match(await gemini.locator('.cs-account-confirm').textContent(), /stays on this computer/);
  await gemini.locator('button.is-danger', { hasText: 'Remove' }).click();
  assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'geminiAccount')), { type: 'geminiAccount', op: 'remove', id: 'default' });

  assert.equal(await gemini.locator('.cs-account-confirm').count(), 0, 'the confirm closes once sent');
  await page.locator('.cs-provider[data-agent="gemini"]', { has: page.locator('.cs-accounts') }).screenshot({ path: path.join(outDir, 'gemini-strip.png') });
  await gemini.locator('button', { hasText: 'Studio' }).click({ button: 'right' });
  const menu = page.locator('.image-context-menu');
  assert.deepEqual(await menu.locator('.image-context-item').allTextContents(), ['Use this account', 'Show usage', 'Sign in without switching', 'Rename', 'Sign out', 'Remove']);
  const box = await page.locator('.cs-provider[data-agent="gemini"]', { has: page.locator('.cs-accounts') }).boundingBox();
  await page.screenshot({ path: path.join(outDir, 'account-menu.png'), clip: { x: box.x, y: box.y, width: Math.min(box.width, 460), height: box.height + 140 } });
  await page.evaluate(() => document.body.classList.add('vscode-light'));
  await page.waitForTimeout(80);
  await page.screenshot({ path: path.join(outDir, 'account-menu-light.png'), clip: { x: box.x, y: box.y, width: Math.min(box.width, 460), height: box.height + 140 } });
  await page.evaluate(() => document.body.classList.remove('vscode-light'));
  await menu.locator('[data-action="signIn"]').click();
  assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'geminiAccount')), { type: 'geminiAccount', op: 'signIn', id: 'g1' });
  assert.equal(await gemini.getByRole('button', { name: 'Default', exact: true }).getAttribute('aria-pressed'), 'true', 'active account stays pressed when signing into another account');

  await send({
    ...connections,
    providers: {
      ...connections.providers,
      gemini: {
        ...connections.providers.gemini,
        login: { stage: 'waiting', url: 'https://accounts.google.com/o/oauth2/auth', error: '', accountId: 'g1', accountLabel: 'Studio', background: true },
      },
    },
  });
  const geminiCard = page.locator('.cs-provider[data-agent="gemini"]', { has: page.locator('.cs-accounts') });
  const bgLogin = geminiCard.locator('.cs-login');
  assert.match(await bgLogin.textContent(), /Sign in Studio in your browser \(active account stays unchanged\)/);
  await geminiCard.screenshot({ path: path.join(outDir, 'account-bg-login.png') });
  await send(connections);

  await gemini.locator('button', { hasText: 'Studio' }).click({ button: 'right' });
  await menu.locator('[data-action="signOut"]').click();
  assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'geminiAccount')), { type: 'geminiAccount', op: 'signOut', id: 'g1' });

  await gemini.locator('button', { hasText: 'Work' }).click({ button: 'right' });
  assert.deepEqual(await menu.locator('.image-context-item').allTextContents(), ['Use this account', 'Show usage', 'Sign in without switching', 'Rename', 'Sign out', 'Remove']);
  await menu.locator('[data-action="usage"]').click();
  assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'accountUsage')), { type: 'accountUsage', agent: 'gemini', id: 'g2' });
  const pop = page.locator('.cs-acct-usage');
  assert.match(await pop.textContent(), /Reading usage/);
  const card = await page.locator('.cs-provider[data-agent="gemini"]', { has: page.locator('.cs-accounts') }).boundingBox();
  const popClip = async (file) => {
    const box = await pop.boundingBox();
    const x = Math.min(card.x, box.x), y = card.y + 50;
    await page.screenshot({ path: path.join(outDir, file), clip: { x, y, width: Math.max(box.x + box.width, card.x + 320) - x + 8, height: box.y + box.height - y + 8 } });
  };
  await page.waitForTimeout(250); // past the 180 ms entrance
  await popClip('account-usage-loading.png');
  const now = Math.floor(await page.evaluate(() => Date.now()) / 1000);
  await send({ type: 'accountUsage', agent: 'gemini', id: 'g2', windows: [
    { group: 'Gemini models', span: '5-hour', remaining: 91, resetsAt: now + 3 * 3600 + 720 },
    { group: 'Gemini models', span: 'Weekly', remaining: 5, resetsAt: now + 5 * 86400 },
    { group: 'Claude and GPT models', span: '5-hour', remaining: 100, resetsAt: null },
    { group: 'Claude and GPT models', span: 'Weekly', remaining: 32, resetsAt: now + 4 * 86400 },
  ] });
  assert.equal(await pop.locator('.cs-usage-row').count(), 4);
  assert.deepEqual(await pop.locator('h4').allTextContents(), ['Gemini models', 'Claude and GPT models']);
  assert.match(await pop.textContent(), /91% left.*Resets in 3 h 12 min/s);
  assert.equal(await pop.locator('.cs-usage-bar.is-low').count(), 1);
  await popClip('account-usage.png');
  await page.keyboard.press('Escape');
  assert.equal(await pop.count(), 0);

  await inspect('copilot');
  const copilot = page.locator('.cs-provider[data-agent="copilot"] .cs-accounts');
  assert.equal(await copilot.locator('button', { hasText: 'Remove' }).count(), 0, 'the only account cannot be removed');
  await copilot.locator('button', { hasText: 'Personal' }).click({ button: 'right' });
  assert.deepEqual(await menu.locator('.image-context-item').allTextContents(), ['Show usage', 'Rename', 'Sign out']);
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const dims = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  assert.equal(dims.sw <= dims.iw, true, `narrow viewport overflowed: ${JSON.stringify(dims)}`);
  await inspect('gemini');
  await page.locator('.cs-inspector').screenshot({ path: path.join(outDir, 'providers-narrow.png') });

  assert.deepEqual(problems, []);
  console.log('Provider accounts UI: Codex, Antigravity, Copilot account strips and Claude single-account guard passed.');
} finally {
  await browser.close();
}
