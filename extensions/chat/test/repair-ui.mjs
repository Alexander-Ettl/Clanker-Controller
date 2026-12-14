import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Settings > Developer: the Reset & repair row. Repair posts at once; Reset asks in place first; the result lands in the status line.
const { resolveMediaScriptPath } = createRequire(import.meta.url)('../lib/webview-assets.js');
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const shots = path.resolve(fileURLToPath(new URL('../../../out/ui-review/', import.meta.url)));
const read = (file) => {
  const direct = path.join(media, file);
  if (fs.existsSync(direct)) return fs.readFileSync(direct, 'utf8');
  const compiled = resolveMediaScriptPath(file);
  if (compiled && fs.existsSync(compiled.file)) return fs.readFileSync(compiled.file, 'utf8');
  return fs.readFileSync(direct, 'utf8');
};
const html = (theme) => `<!doctype html><meta charset="utf-8"><style>${['style.css', 'launcher.css', 'settings.css'].map(read).join('\n')}</style>
<body class="${theme}" style="margin:0;padding:12px;width:520px"><div class="fs-modal" style="position:static;display:block"><div class="fs-modal-sheet glass"><div class="fs-modal-body" id="csBody"></div></div></div>
<script>window.sent = []; window.acquireVsCodeApi = () => ({ postMessage: (message) => window.sent.push(message) });</script>
<script>${read('agent-icons.js')}</script><script>${read('model-prompts.js')}</script><script>${read('voice-hotkey.js')}</script><script>${read('settings.js')}</script>
<script>window.api = window.initChatSettings({ vscode: window.acquireVsCodeApi(), body: document.getElementById('csBody') }); window.api.showTab('developer');</script>`;
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 560, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent(html(''));
  const status = page.locator('[data-role=repairStatus]');
  const sent = () => page.evaluate(() => window.sent.map((m) => m.type).filter((t) => /^(repair|reset)Clanker$/.test(t)));
  const result = (r) => page.evaluate((x) => window.api.repairResult(x), r);
  const repair = page.locator('[data-role=repairClanker]');
  const reset = page.locator('[data-role=resetClanker]');

  assert.equal(await status.isVisible(), false, 'no message until something happens');
  await repair.click();
  assert.deepEqual(await sent(), ['repairClanker']);
  assert.equal(await repair.isDisabled(), true, 'both buttons wait for the answer');
  assert.equal(await reset.isDisabled(), true);
  await result({ action: 'repair', ok: true, fixed: [] });
  assert.match(await status.innerText(), /Nothing was broken/);
  assert.equal(await repair.isDisabled(), false);
  assert.equal(await repair.innerText(), 'Repair');

  await repair.click();
  await result({ action: 'repair', ok: true, fixed: ['removed 2 leftover temporary files', 'cleared 1 stale lock'] });
  assert.match(await status.innerText(), /Repaired: removed 2 leftover temporary files; cleared 1 stale lock\./);

  // Reset asks first, and Cancel / Escape send nothing.
  await reset.click();
  const confirm = page.locator('.cs-confirm[data-for=reset]');
  assert.equal(await confirm.isVisible(), true);
  await confirm.locator('[data-act=cancel]').click();
  assert.equal(await confirm.count(), 0);
  await reset.click();
  await page.keyboard.press('Escape');
  assert.equal(await confirm.count(), 0);
  assert.deepEqual((await sent()).filter((t) => t === 'resetClanker'), []);

  await reset.click();
  await confirm.locator('[data-act=reset]').click();
  assert.deepEqual((await sent()).filter((t) => t === 'resetClanker'), ['resetClanker']);
  await result({ action: 'reset', ok: true, fixed: ['reset 3 settings and the saved layout'], backup: 'clanker-settings.backup-2026-12-01T10-00-00-000Z.json' });
  assert.match(await status.innerText(), /Reset: reset 3 settings and the saved layout\. Your old settings are saved as clanker-settings\.backup-/);

  await repair.click();
  await result({ action: 'repair', ok: false, fixed: ['cleared 1 stale lock'], errors: ['projects.json (EACCES)'] });
  assert.equal(await status.evaluate((el) => el.classList.contains('is-error')), true);
  assert.match(await status.innerText(), /Repair hit a problem: projects\.json \(EACCES\)\. Fixed so far: cleared 1 stale lock/);

  fs.mkdirSync(shots, { recursive: true });
  for (const [theme, name] of [['', 'dark'], ['vscode-light', 'light']]) {
    await page.setContent(html(theme));
    await page.locator('[data-role=resetClanker]').click();
    const card = page.locator('[data-role=repairClanker]').locator('xpath=ancestor::section');
    const row = page.locator('[data-role=repairClanker]').locator('xpath=ancestor::div[contains(@class,"cs-row")]');
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500); // the pane fades in
    await card.screenshot({ path: path.join(shots, `repair-card-${name}.png`) });
    await page.locator('.cs-confirm[data-for=reset] [data-act=cancel]').click();
    await page.evaluate(() => window.api.repairResult({ action: 'repair', ok: true, fixed: ['removed 2 leftover temporary files', 'cleared 1 stale lock'] }));
    await page.waitForTimeout(300);
    await card.screenshot({ path: path.join(shots, `repair-row-${name}.png`) });
    assert.equal(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, 'the row does not overflow');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
console.log('repair-ui ok');
