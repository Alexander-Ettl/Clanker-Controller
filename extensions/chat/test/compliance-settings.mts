import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Settings > Loops in a real browser with the real settings.js and stylesheets: the two loop switches send the right
// messages and follow the saved setting, the old Compliance tab is gone, and nothing overflows the narrow window. Pictures go to a temp folder for a human look (the Loops pane, light and dark).
const { resolveMediaScriptPath } = createRequire(import.meta.url)('../lib/webview-assets.ts');
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const read = (file) => {
  const direct = path.join(media, file);
  if (fs.existsSync(direct)) return fs.readFileSync(direct, 'utf8');
  const compiled = resolveMediaScriptPath(file);
  if (compiled && fs.existsSync(compiled.file)) return fs.readFileSync(compiled.file, 'utf8');
  return fs.readFileSync(direct, 'utf8');
};
const html = `<!doctype html><meta charset="utf-8"><style>${['style.css', 'launcher.css', 'settings.css'].map(read).join('\n')}</style>
<body style="margin:0;padding:12px;width:340px"><div class="fs-modal" style="position:static;display:block"><div class="fs-modal-sheet glass"><div class="fs-modal-body" id="csBody"></div></div></div>
<script>window.sent = []; window.acquireVsCodeApi = () => ({ postMessage: (message) => window.sent.push(message) });</script>
<script>${read('agent-icons.js')}</script><script>${read('model-prompts.js')}</script><script>${read('voice-hotkey.js')}</script><script>${read('settings.js')}</script>
<script>window.api = window.initChatSettings({ vscode: window.acquireVsCodeApi(), body: document.getElementById('csBody') }); window.api.showTab('safety');</script>`;
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-compliance-'));
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const errors = [];
  for (const width of [364, 560]) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent(html);
    const sent = (type) => page.evaluate((type) => window.sent.filter((message) => message.type === type), type);

    assert.ok(await page.locator('.cs-tab').count() >= 10, 'settings tabs rendered');
    assert.equal(await page.locator('.cs-pane:not([hidden])').count(), 1, 'exactly one active pane visible');
    assert.equal(await page.locator('.cs-tab[data-tab=safety]').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('.cs-tab[data-tab=compliance], [data-pane=compliance]').count(), 0, 'no Compliance tab');
    assert.equal(await page.locator('[data-pane=safety]').isVisible(), true);
    assert.equal(await page.locator('[data-pane=usage]').isVisible(), false);
    assert.match(await page.locator('[data-pane=safety] .cs-note').first().innerText(), /not legal advice/);

    await page.click('.cs-tab[data-tab=usage]'); // auto Continue lives under Usage & Limits
    const autoContinue = page.locator('[data-role=autoContinueOnLimit]');
    assert.equal(await autoContinue.getAttribute('aria-checked'), 'true');
    await autoContinue.click();
    assert.deepEqual((await sent('setAutoContinueOnLimit')).at(-1), { type: 'setAutoContinueOnLimit', enabled: false });
    await page.evaluate(() => window.api.fleet({ models: [], clis: {}, services: { autoContinueOnLimit: false } }));
    assert.equal(await autoContinue.getAttribute('aria-checked'), 'false');
    await autoContinue.click();
    assert.deepEqual((await sent('setAutoContinueOnLimit')).at(-1), { type: 'setAutoContinueOnLimit', enabled: true });
    await page.evaluate(() => window.api.fleet({ models: [], clis: {}, services: { autoContinueOnLimit: true } }));
    assert.equal(await autoContinue.getAttribute('aria-checked'), 'true');
    await page.click('.cs-tab[data-tab=safety]');

    // Both switches default on, send their message, and follow what the host reports.
    for (const [role, key] of [['complianceScout', 'scout'], ['complianceRedact', 'redact']]) {
      assert.equal(await page.locator(`[data-role=${role}]`).getAttribute('aria-checked'), 'true', `${role} is on by default`);
      await page.click(`[data-role=${role}]`);
      assert.equal(await page.locator(`[data-role=${role}]`).getAttribute('aria-checked'), 'false');
      assert.deepEqual((await sent('setCompliance')).at(-1), { type: 'setCompliance', key, value: false });
      await page.click(`[data-role=${role}]`);
      assert.deepEqual((await sent('setCompliance')).at(-1), { type: 'setCompliance', key, value: true });
    }
    await page.evaluate(() => window.api.fleet({ models: [], clis: {}, services: { compliance: { scout: false, redact: true } } }));
    assert.equal(await page.locator('[data-role=complianceScout]').getAttribute('aria-checked'), 'false');
    assert.equal(await page.locator('[data-role=complianceRedact]').getAttribute('aria-checked'), 'true');

    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `no horizontal overflow at ${width}px`);
    await page.screenshot({ path: path.join(out, `loops-${width}.png`), fullPage: true });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.screenshot({ path: path.join(out, `loops-${width}-light.png`), fullPage: true });
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log(`Settings loops: tab and switches passed. Pictures: ${out}`);
} finally { await browser.close(); }
