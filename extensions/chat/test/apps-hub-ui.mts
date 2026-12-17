// Apps & MCP popup: opens inside the panel (not a VS Code quick pick), lists connectors, connects one, and renders in both themes.
// Run: node extensions/chat/test/apps-hub-ui.mts  (screenshots in out/ui-review/apps-hub)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const require = createRequire(import.meta.url);
const cli = require('../lib/cli-extensions.ts');
const outDir = path.resolve(process.env.APPS_HUB_OUT || 'out/ui-review/apps-hub');
fs.mkdirSync(outDir, { recursive: true });

// A throwaway home so the screenshots never show real config.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'apps-hub-'));
fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { github: { type: 'http', url: 'https://api.githubcopilot.com/mcp/' } } }));
fs.mkdirSync(path.join(home, '.codex'));
fs.writeFileSync(path.join(home, '.codex', 'config.toml'), '[mcp_servers.playwright]\ncommand = "npx"\nargs = ["-y", "@playwright/mcp@latest"]\n\n[mcp_servers.github]\nurl = "https://api.githubcopilot.com/mcp/"\n\n[plugins."browser@openai-bundled"]\nenabled = true\n');
const cfg = { workspaceDir: '', home, env: {}, geminiHome: home };

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light'] as const) {
    const { page, problems } = await openChat(browser, { width: 900, height: 760 });
    if (theme === 'light') await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    const settle = () => page.clock.runFor(400);
    const send = (data: any) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    // Answer the popup's host requests from the real library against the fixture home.
    const answer = async () => {
      const asks = await page.evaluate(() => { const w = window as any; const out = w.sent.filter((m: any) => m.type === 'appsHub' && !m.__done); out.forEach((m: any) => { m.__done = true; }); return out; });
      for (const ask of asks) {
        let result: any = {};
        if (ask.action === 'load') result = { hub: cli.discoverExtensionsHub(cfg) };
        else if (ask.action === 'search') result = { search: cli.searchMarketplacePlugins(cfg, { query: ask.query }) };
        else if (ask.action === 'connect') {
          const c = require('../lib/mcp-catalog.ts').getConnectorById(ask.id);
          for (const target of ask.targets) cli.addMcpServer({ target, name: c.id, transport: c.transport, url: c.url || '', command: c.command || '', args: c.args || [], ...cfg });
          result = { ok: true, hub: cli.discoverExtensionsHub(cfg) };
        }
        await send({ type: 'appsHubResult', action: ask.action, requestId: ask.requestId, ...result });
      }
    };

    await send({ type: 'atlasComposer', feature: 'extensions' });
    await page.locator('#appsModal').waitFor({ state: 'visible' });
    await page.locator('#appsModal .ah-tools').waitFor({ state: 'visible' });
    await answer();
    await page.locator('.ah-card').first().waitFor();
    assert.ok(await page.locator('.ah-card').count() >= 10, 'shows the connector gallery');
    assert.match(await page.locator('.ah-card[data-open="github"]').innerText(), /Connected/, 'GitHub marked connected from fixture config');
    await page.screenshot({ path: path.join(outDir, `discover-${theme}.png`) });

    // Detail: Linear → connect to Claude + Codex writes both configs.
    await page.locator('.ah-card[data-open="linear"]').click();
    await page.locator('.ah-detail').waitFor();
    await settle();
    await page.screenshot({ path: path.join(outDir, `detail-${theme}.png`) });
    if (theme === 'dark') {
      await page.locator('[data-connect="linear"]').click();
      await answer();
      await page.waitForFunction(() => document.querySelector('.ah-status')?.textContent?.includes('ready'));
      assert.ok(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).mcpServers.linear, 'Linear added to Claude');
      assert.match(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8'), /\[mcp_servers\.linear\]\nurl = "https:\/\/mcp\.linear\.app\/mcp"/, 'Linear added to Codex');
    }

    await page.locator('[data-tab="installed"]').click();
    await page.locator('.ah-list').first().waitFor();
    await settle();
    await page.screenshot({ path: path.join(outDir, `connected-${theme}.png`) });

    await page.locator('[data-tab="custom"]').click();
    await page.locator('.ah-form').waitFor();
    await settle();
    await page.screenshot({ path: path.join(outDir, `custom-${theme}.png`) });

    // Narrow pane: nothing overflows sideways.
    await page.setViewportSize({ width: 380, height: 720 });
    await page.locator('[data-tab="discover"]').click();
    const overflow = await page.evaluate(() => { const v = document.querySelector('.ah-view') as HTMLElement; return v.scrollWidth - v.clientWidth; });
    assert.ok(overflow <= 1, `no horizontal overflow at 380px (got ${overflow})`);
    await settle();
    await page.screenshot({ path: path.join(outDir, `narrow-${theme}.png`) });

    assert.deepEqual(problems, []);
    await page.close();
  }
  console.log(`apps-hub-ui: ok → ${outDir}`);
} finally {
  await browser.close();
  fs.rmSync(home, { recursive: true, force: true });
}
