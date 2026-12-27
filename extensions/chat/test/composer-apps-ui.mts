// Connected MCP servers and plugins as composer buttons: pin from the + menu or Apps & MCP, one press attaches, the prompt names the app.
// Run: node extensions/chat/test/composer-apps-ui.mts  (screenshots in out/ui-review/app-pins; APP_ICON=<file> shows a real logo)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mts';

const { imageUrl } = createRequire(import.meta.url)('../lib/link-icons.ts');
const outDir = fileURLToPath(new URL('../../../out/ui-review/app-pins/', import.meta.url));
fs.mkdirSync(outDir, { recursive: true });
const svg = (body: string) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">${body}</svg>`).toString('base64')}`;
const LOGO = process.env.APP_ICON ? imageUrl(fs.readFileSync(process.env.APP_ICON)) : svg('<rect width="32" height="32" rx="8" fill="#cf1"/><path d="M8 20c6-14 8 8 16-6" stroke="#111" stroke-width="4" fill="none"/>');
const BLACK = svg('<path d="M6 26 16 6l10 20z" fill="#000"/>');
const apps = [
  { id: 'mcp:higgsfield', kind: 'mcp', label: 'Higgsfield', agents: ['claude'] },
  { id: 'mcp:notion', kind: 'mcp', label: 'Notion', agents: ['claude', 'codex'] },
  { id: 'mcp:google drive', kind: 'mcp', label: 'Google Drive', agents: ['claude'] },
  { id: 'plugin:pdf', kind: 'plugin', label: 'PDF Tools', agents: ['codex'] },
];
const catalog = { type: 'skills', summary: { global: 1 }, skills: [{ name: 'ship-check', description: 'Check a batch', origin: 'global', providers: ['claude'], roots: [], calls: [] }], favorites: [], extensions: { mcps: [], plugins: [] }, apps };

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  await Promise.all((['dark', 'light'] as const).map(async (theme) => {
    const { page, problems } = await openChat(browser, { width: 760, height: 720, scale: 2 });
    if (theme === 'light') await page.evaluate(() => { document.body.classList.remove('vscode-dark'); document.body.classList.add('vscode-light'); });
    const send = (data: any) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const sent = (type: string) => page.evaluate((t) => (window as any).sent.filter((m: any) => m.type === t), type);
    const shot = async (name: string) => { await page.clock.runFor(500); const box = await page.evaluate(() => { const rects = [...document.querySelectorAll('.composer, .attachment-strip .attachment-chip')].map((el) => el.getBoundingClientRect()); const top = Math.min(...rects.map((r) => r.top)) - 8; const bar = document.querySelector('.composer')!.getBoundingClientRect(); return { x: bar.left - 4, y: top, width: bar.width + 8, height: bar.bottom - top + 4 }; });
      await page.screenshot({ path: path.join(outDir, `${name}-${theme}.png`), clip: box }); };
    const pin = (id: string) => page.locator(`.composer-bar [data-pin="${id}"]`);
    const press = async (id: string) => { await pin(id).click(); await page.clock.runFor(100); };

    await send({ type: 'composerLayout', layout: { pins: ['model', 'skill:ship-check'], pinsRight: ['mic'] } });
    await send(catalog);

    // The + menu lists every connected app; its pin puts it in the bar.
    await page.locator('#attachBtn').click();
    await page.locator('#plusMenu [data-app="mcp:notion"] svg').first().waitFor({ timeout: 5000 });
    assert.equal(await page.locator('#plusMenu [data-app].plus-option').count(), 4);
    assert.match(await page.locator('#plusMenu [data-app="mcp:notion"].plus-option').innerText(), /Notion\s*Claude Code, Codex/);
    assert.match(await page.locator('#plusMenu [data-app="mcp:higgsfield"] .app-mark').first().innerText(), /^Hi$/, 'an abbreviation until the logo is there');
    for (const id of ['mcp:higgsfield', 'mcp:notion', 'plugin:pdf']) await page.locator(`#plusMenu .plus-pin[data-pin="${id}"]`).dispatchEvent('click');
    assert.deepEqual((await sent('setComposerLayout')).at(-1).layout.pins, ['model', 'skill:ship-check', 'mcp:higgsfield', 'mcp:notion', 'plugin:pdf']);
    await send({ type: 'appIcon', id: 'mcp:higgsfield', icon: LOGO });
    await page.locator('#plusMenu [data-app="mcp:higgsfield"] img').first().waitFor({ timeout: 5000 });
    await page.locator('#plusMenu .model-group', { hasText: 'MCP servers' }).screenshot({ path: path.join(outDir, `menu-${theme}.png`) });
    await page.keyboard.press('Escape');

    // The host is asked once for a logo we do not ship; Notion has one of ours.
    const asked = (await sent('appIcon')).map((m: any) => m.id).sort();
    assert.deepEqual(asked, ['mcp:google drive', 'mcp:higgsfield', 'plugin:pdf']);
    await send({ type: 'appIcon', id: 'plugin:pdf', icon: BLACK });
    await pin('plugin:pdf').locator('.app-mark[data-art="dark"]').waitFor({ timeout: 5000 });
    assert.equal((await pin('mcp:higgsfield').innerText()).trim(), '', 'only the logo');
    assert.equal(await pin('mcp:higgsfield').locator('img').count(), 1);
    assert.equal(await pin('mcp:notion').locator('svg').count(), 1);
    await page.clock.runFor(500);
    await page.locator('#plusMenu').waitFor({ state: 'hidden', timeout: 5000 });
    await shot('bar');

    // One press attaches, the next takes it off; several can be on at once.
    await press('mcp:higgsfield');
    assert.equal(await pin('mcp:higgsfield').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.attachment-strip .app-chip .attachment-name').innerText(), 'Higgsfield');
    await press('mcp:higgsfield');
    assert.equal(await page.locator('.attachment-strip .app-chip').count(), 0);
    await press('skill:ship-check'); await press('mcp:notion'); await press('mcp:higgsfield');
    await page.locator('#promptInput').fill('Make a short clip of the launch notes');
    await shot('attached');

    // The prompt names them, skills first, and the sent message shows chips instead of those lines.
    await page.keyboard.press('Enter');
    await page.clock.runFor(300);
    const prompt = (await page.evaluate(() => (window as any).sent.filter((m: any) => typeof m.text === 'string' && /launch notes/.test(m.text)))).at(-1);
    assert.ok(prompt.text.startsWith('use skill ship-check\nuse MCP notion\nuse MCP higgsfield\n\nMake a short clip'), prompt.text);
    assert.equal(await pin('mcp:higgsfield').getAttribute('aria-pressed'), 'false', 'the next prompt starts clean');

    // A server that is gone leaves the bar, and comes back to its place when it returns.
    await send({ ...catalog, apps: apps.slice(1) });
    assert.equal(await pin('mcp:higgsfield').count(), 0);
    await send(catalog);
    const order = await page.locator('.composer-bar .composer-pin').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.pin));
    assert.deepEqual(order, ['skill:ship-check', 'mcp:higgsfield', 'mcp:notion', 'plugin:pdf']);

    // Apps & MCP offers the same pin on every connected server.
    await send({ type: 'atlasComposer', feature: 'extensions' });
    await page.locator('#appsModal .ah-tools').waitFor();
    const ask = (await sent('appsHub')).at(-1);
    await send({ type: 'appsHubResult', action: 'load', requestId: ask.requestId, hub: { connectors: [], categories: [], mcps: [
      { id: 'higgsfield', name: 'higgsfield', displayName: 'Higgsfield', transport: 'http', summary: 'mcp.higgsfield.ai/mcp', supportsOAuth: true, instances: [{ target: 'claude', enabled: true, file: '' }] }], plugins: [] } });
    await page.locator('[data-tab="installed"]').click();
    const hubPin = page.locator('[data-pin-app="mcp:higgsfield"]');
    assert.equal(await hubPin.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.ah-row .ah-tile img').count(), 1, 'the logo shows here too');
    await page.clock.runFor(500);
    await page.locator('#appsModal .ah-row').screenshot({ path: path.join(outDir, `hub-${theme}.png`) });
    await hubPin.click();
    assert.equal(await hubPin.getAttribute('aria-pressed'), 'false');
    assert.equal(await pin('mcp:higgsfield').count(), 0);

    assert.deepEqual(problems, []);
    await page.close();
  }));
  console.log(`composer-apps-ui: ok → ${outDir}`);
} finally { await browser.close(); }
