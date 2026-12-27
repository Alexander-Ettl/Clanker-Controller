// The version, its update and the switch for betas, as Settings > Accounts shows them in every state.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const out = path.resolve(process.argv[2] || 'out/ui-review/beta-updates');
fs.mkdirSync(out, { recursive: true });
const base = { on: true, follows: true, version: '0.8.0-beta.1', state: 'idle', next: '', error: '', blocked: '', checkedAt: Date.now() - 12 * 60_000 };
const browser = await chromium.launch({ args: ['--disable-dev-shm-usage', '--disable-gpu'] });
try {
  for (const [theme, width] of [['dark', 860], ['light', 860], ['dark', 384]] as const) {
    const { page, problems } = await openChat(browser, { width, height: 960, scale: 2, realTime: true, reducedEffects: width < 400 });
    if (theme === 'light') await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    const send = (msg) => page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), msg);
    const show = (change) => send({ type: 'fleet', models: [], clis: {}, services: { clankerUpdate: { ...base, ...change } } });
    const el = (role: string) => page.locator(`[data-role="${role}"]`);
    const button = el('clankerUpdateBtn'), text = el('clankerUpdateDesc'), beta = el('betaUpdates');
    const sent = (type: string) => page.evaluate((wanted) => (window as any).sent.filter((m) => m.type === wanted), type);
    await send({ type: 'openSettings', tab: 'accounts' });
    await show({});
    await beta.waitFor({ state: 'visible' });
    assert.equal(await el('clankerVersion').textContent(), 'Clanker Controller 0.8.0-beta.1');
    assert.equal(await text.textContent(), 'No newer version. Checked 12 min ago.');
    await button.click();
    assert.equal((await sent('checkClankerUpdate')).length, 1);
    await show({ state: 'installing', next: '0.8.0-beta.2' });
    assert.equal(await button.isDisabled(), true);
    await show({ state: 'error', error: 'getaddrinfo ENOTFOUND api.github.com' });
    assert.equal(await button.textContent(), 'Try again');
    await show({ state: 'ready', next: '0.8.0-beta.2' });
    assert.match((await text.textContent())!, /^0\.8\.0-beta\.2 is installed/);
    const card = page.locator('[data-role="accountsUpdatesGrp"]');
    assert.equal(await card.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
    await card.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    await card.screenshot({ path: path.join(out, `updates-${theme}-${width}.png`), animations: 'disabled' });
    await button.click();
    assert.equal((await sent('useClankerUpdate')).length, 1);
    await beta.click();
    assert.deepEqual((await sent('setBetaUpdates')).map((m) => m.enabled), [false]);
    await show({ on: false, follows: false, version: '0.8.0' });
    assert.deepEqual([await text.textContent(), await button.isVisible(), await beta.getAttribute('aria-checked')], ['Your editor keeps it up to date.', false, 'false']);
    await show({ blocked: 'Your organisation does not allow downloads.' });
    assert.deepEqual([await beta.isDisabled(), await button.isVisible()], [true, false]);
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('beta updates UI: ok');
} finally { await browser.close(); }
