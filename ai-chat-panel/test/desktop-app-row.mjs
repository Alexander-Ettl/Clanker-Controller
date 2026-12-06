import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const { CliHub } = createRequire(import.meta.url)('../lib/cli-tools.js');
const out = path.resolve('out/ui-review');
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const width of [320, 900]) {
    const { page, problems } = await openChat(browser, { width, height: 1400, sidebar: true });
    const deliveries = [];
    const resolvers = {};
    let currentApps = {
      claude: { name: 'Claude Desktop', version: '18.19841.1', latest: '18.35363.2', size: 195787872, outdated: true },
      codex: { name: 'ChatGPT', version: '26.1123.101703', latest: '26.1201.41126', size: 492303866, outdated: true },
    };
    const hub = new CliHub({ store: { get: () => [] }, promptStore: { get: () => ({}) },
      checkAppsImpl: async () => currentApps,
      updateAppImpl: (agent, { onProgress }) => new Promise((resolve) => {
        if (agent === 'claude') onProgress({ line: 'Downloading… 102 / 196 MB', progress: 0.42 });
        else onProgress({ line: 'Unpacking chatgpt (26.1201.41126)', progress: 0.9 });
        resolvers[agent] = () => {
          currentApps = { ...currentApps, [agent]: { ...currentApps[agent], version: currentApps[agent].latest, outdated: false } };
          resolve({ ok: true, message: `Updated to ${currentApps[agent].latest}. Restart ${currentApps[agent].name} to finish.` });
        };
      }),
      beforeUpdate: async () => {}, installedVersionImpl: async () => '0.174.0',
      broadcast: message => deliveries.push(page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message)) });
    hub.versions = {
      claude: { version: '2.1.332', latest: '2.1.332', outdated: false },
      codex: { version: '0.174.0', latest: '0.174.0', outdated: false },
    };
    hub.apps = currentApps;
    await page.evaluate(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'openSettings', tab: 'accounts' } }));
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'fleet', clis: { claude: { path: '/home/me/.local/bin/claude' }, codex: { path: '/home/me/.nvm/bin/codex' } } } }));
    });
    hub.push();
    await Promise.all(deliveries.splice(0));
    const claudeCard = page.locator('.cs-provider[data-agent=claude]');
    const card = page.locator('.cs-provider[data-agent=codex]');
    const button = card.locator('.cs-ractions button', { hasText: 'ChatGPT 26.1201.41126' });
    assert.equal(await button.count(), 1, 'an outdated app gets its own update button');
    assert.equal(await claudeCard.locator('.cs-state').innerText(), '', 'outdated desktop app does not say Up to date');
    assert.equal(await card.locator('.cs-state').innerText(), '', 'outdated ChatGPT app does not say Up to date');
    assert.equal(await card.locator('.cs-dot.is-warn').count(), 1, 'dot reflects pending desktop app update');
    assert.equal(await page.locator('#updatesBtn').isHidden(), false, 'the sidebar badge counts the app');
    await page.locator('[data-role="providers"]').screenshot({ path: path.join(out, `app-update-before-${width}.png`) });
    const runningClaude = hub.updateApp('claude');
    const runningCodex = hub.updateApp('codex');
    await new Promise((resolve) => setTimeout(resolve, 20));
    await Promise.all(deliveries.splice(0));
    assert.match(await claudeCard.locator('.cs-state').innerText(), /Updating/);
    assert.match(await claudeCard.locator('.cs-progress-time').innerText(), /42%/);
    assert.match(await claudeCard.locator('.cs-progress-line').innerText(), /Downloading… 102 \/ 196 MB/);
    assert.match(await card.locator('.cs-state').innerText(), /Queued/);
    assert.match(await card.locator('.cs-progress-time').innerText(), /Queued/);
    assert.match(await card.locator('.cs-progress-line').innerText(), /Waiting for Claude Desktop/);
    assert.equal(await card.locator('.cs-ractions button:disabled').count(), 1);
    await page.locator('[data-role="providers"]').screenshot({ path: path.join(out, `app-update-running-${width}.png`) });
    resolvers.claude();
    await runningClaude;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await Promise.all(deliveries.splice(0));
    assert.match(await claudeCard.locator('.cs-state').innerText(), /Up to date/);
    assert.match(await claudeCard.locator('.cs-update-note.is-ok').innerText(), /Restart Claude Desktop/);
    assert.match(await card.locator('.cs-progress-line').innerText(), /Unpacking chatgpt/);
    resolvers.codex();
    await runningCodex;
    await Promise.all(deliveries.splice(0));
    assert.match(await card.locator('.cs-state').innerText(), /Up to date/);
    assert.match(await card.locator('.cs-update-note.is-ok').innerText(), /Restart ChatGPT/);
    assert.equal(await card.locator('.cs-ractions button').count(), 0);
    await page.waitForTimeout(400);
    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log('A desktop app update shows its own button, progress and restart note at 320px and 900px.');
} finally { await browser.close(); }
