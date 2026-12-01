import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

// A Google sign-in that needs its code pasted: the field sits on the Antigravity card in Settings > General (opened for you
// when the sign-in started elsewhere), survives re-renders while you type, sends the code, shows a failure with Try again, and
// the rail's ring spins while the code is checked and the first usage reading is on the way.
const outDir = path.resolve(process.argv[2] || 'out/ui-review/paste-login');
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const { page, problems } = await openChat(browser, { width: 900, height: 860, scale: 2, sidebar: true });
  const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  const url = 'https://accounts.google.com/o/oauth2/auth?client_id=x&state=y';
  await send({ type: 'fleet', models: [], pinged: true, services: {}, clis: { claude: { path: '/usr/bin/claude', version: '2.1.326' }, codex: { path: '/usr/bin/codex', version: '0.172.0' }, gemini: { path: '/usr/bin/agy', version: '1.5.20' } } });
  await send({ type: 'modelCatalog', catalog: [{ id: 'claude-opus-5-5-high', agent: 'claude', label: 'Claude Opus 5.5 High' }, { id: 'gpt-6.2-astra-high', agent: 'codex', label: 'GPT 6.2 Astra High' }, { id: 'gemini-4-neon-high', agent: 'gemini', label: 'Gemini 4 Neon High' }] });
  await send({ type: 'quotas', quotas: { claude: { remaining: 79, resetsAt: Math.floor(Date.now() / 1000) + 6000 }, codex: { remaining: 100 }, gemini: null } });
  const connections = (gemini) => send({
    type: 'cliConnections', setupNeeded: false, checking: false,
    profiles: { gemini: { active: 'g2', switching: false, accounts: [{ id: 'default', label: 'ettl' }, { id: 'g3', label: 'ettl3' }, { id: 'g2', label: 'ettl2' }] } },
    providers: {
      claude: { enabled: true, installed: true, auth: 'connected', note: '' },
      codex: { enabled: true, installed: true, auth: 'connected', note: '' },
      gemini: { enabled: true, installed: true, auth: 'signin', note: '', settingUp: true, fault: { kind: 'signin', title: 'Not signed in', detail: 'Gemini / Antigravity has no signed-in account.', action: 'fixCli', label: 'Sign in' }, ...gemini },
    },
  });

  // Started from the rail: the host says a code is awaited, and Settings opens on General with the field focused.
  await connections({ login: { stage: 'waiting', url, error: '' } });
  await send({ type: 'loginWaiting' });
  const card = page.locator('[data-role="providers"] .cs-provider[data-agent="gemini"]');
  const field = card.locator('.cs-login-code');
  await field.waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains('cs-login-code'));
  assert.equal(await page.locator('.cs-tab[data-tab="accounts"]').getAttribute('aria-selected'), 'true', 'Settings > Accounts');
  assert.equal(await card.locator('.cs-state').textContent(), 'Waiting for the code');
  assert.equal(await card.locator('.cs-ractions .cs-btn.is-primary').count(), 0, 'the field replaces the Sign in button');
  assert.equal(await card.locator('.cs-login button[type="submit"]').isDisabled(), true, 'nothing to send yet');

  // Typing survives the host's re-renders (usage polls, checks).
  await field.fill('4/0AeanS0b');
  await connections({ login: { stage: 'waiting', url, error: '' } });
  assert.equal(await card.locator('.cs-login-code').inputValue(), '4/0AeanS0b');
  await page.waitForFunction(() => document.activeElement?.classList.contains('cs-login-code'));
  await page.waitForTimeout(350);
  await card.screenshot({ path: path.join(outDir, 'waiting.png') });

  await card.locator('.cs-login-links button', { hasText: 'Open the page again' }).click();
  assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'openLoginLink')), { type: 'openLoginLink', agent: 'gemini' });
  await card.locator('.cs-login-code').press('Enter');
  assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'submitLoginCode')), { type: 'submitLoginCode', agent: 'gemini', code: '4/0AeanS0b' });

  // Checking: the field locks and the rail's ring spins.
  await connections({ login: { stage: 'verifying', url, error: '' } });
  assert.equal(await card.locator('.cs-login-code').isDisabled(), true);
  assert.equal(await page.locator('.model-card[data-agent="gemini"]').evaluate((el) => el.classList.contains('is-loading')), true, 'ring spins while the code is checked');

  // Rejected: the reason and Try again, in the same place.
  await connections({ settingUp: false, login: { stage: 'failed', url, error: 'couldn\'t log in: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."' } });
  assert.equal(await card.locator('.cs-state').textContent(), 'Sign-in failed');
  assert.match(await card.locator('.cs-login-text').textContent(), /Malformed auth code/);
  await card.locator('.cs-login button', { hasText: 'Try again' }).click();
  assert.deepEqual(await page.evaluate(() => window.sent.findLast((m) => m.type === 'connectCli')), { type: 'connectCli', agent: 'gemini' });
  await card.screenshot({ path: path.join(outDir, 'failed.png') });

  // Signed in: no field, and the ring keeps spinning until the first reading, then shows it.
  await send({ type: 'cliConnections', setupNeeded: false, checking: false, profiles: {}, providers: { claude: { enabled: true, installed: true, auth: 'connected' }, codex: { enabled: true, installed: true, auth: 'connected' }, gemini: { enabled: true, installed: true, auth: 'ready', usagePending: true } } });
  assert.equal(await card.locator('.cs-login').count(), 0);
  assert.equal(await card.locator('.cs-state').textContent(), 'Loading usage…');
  const ring = page.locator('.model-card[data-agent="gemini"]');
  assert.equal(await ring.evaluate((el) => el.classList.contains('is-loading')), true, 'ring spins until usage arrives');
  await ring.locator('.ring').hover();
  assert.ok(Number(await ring.locator('.ring > svg').evaluate((el) => getComputedStyle(el).opacity)) > 0.5, 'hovering a spinning ring keeps the loader visible');
  await page.mouse.move(0, 0);
  await page.locator('.model-cards').screenshot({ path: path.join(outDir, 'rail-loading.png') });
  await send({ type: 'cliConnections', setupNeeded: false, checking: false, profiles: {}, providers: { claude: { enabled: true, installed: true, auth: 'connected' }, codex: { enabled: true, installed: true, auth: 'connected' }, gemini: { enabled: true, installed: true, auth: 'ready', usagePending: false } } });
  await send({ type: 'quotas', quotas: { claude: { remaining: 79 }, codex: { remaining: 100 }, gemini: { remaining: 100 } } });
  assert.equal(await ring.evaluate((el) => el.classList.contains('is-loading')), false);

  assert.deepEqual(problems, []);
  console.log('paste-login-ui ok');
} finally {
  await browser.close();
}
