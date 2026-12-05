import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Settings > Developer: the Settings file row with Export, Edit and Import, and the status line under it.
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const shots = path.resolve(fileURLToPath(new URL('../../out/ui-review/', import.meta.url)));
const read = (file) => fs.readFileSync(path.join(media, file), 'utf8');
const html = `<!doctype html><meta charset="utf-8"><style>${['style.css', 'launcher.css', 'settings.css'].map(read).join('\n')}</style>
<body style="margin:0;padding:12px;width:520px"><div class="fs-modal" style="position:static;display:block"><div class="fs-modal-sheet glass"><div class="fs-modal-body" id="csBody"></div></div></div>
<script>window.sent = []; window.acquireVsCodeApi = () => ({ postMessage: (message) => window.sent.push(message) });</script>
<script>${read('agent-icons.js')}</script><script>${read('model-prompts.js')}</script><script>${read('voice-hotkey.js')}</script><script>${read('settings.js')}</script>
<script>window.api = window.initChatSettings({ vscode: window.acquireVsCodeApi(), body: document.getElementById('csBody') }); window.api.showTab('developer');</script>`;
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 560, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent(html);
  const row = page.locator('[data-role=settingsFileExport]').locator('xpath=ancestor::div[contains(@class,"cs-row")]');
  const status = page.locator('[data-role=settingsFileStatus]');
  const sent = () => page.evaluate(() => window.sent.map((m) => m.type));
  const result = (r) => page.evaluate((x) => window.api.settingsFileResult(x), r);
  const recommend = page.getByRole('button', { name: 'Apply recommendations' });
  await recommend.click();
  assert.ok(await recommend.isDisabled());
  assert.equal((await sent()).at(-1), 'applyRecommendedSettings');
  await result({ action: 'recommend', ok: true, applied: ['enableEditorShortcuts'], skipped: ['chatNames'] });
  assert.ok(await recommend.isEnabled());
  const recommendationStatus = page.locator('[data-role=recommendedSettingsStatus]');
  assert.equal(await recommendationStatus.innerText(), 'Applied 1 recommendation. Your configured settings were kept.');
  fs.mkdirSync(shots, { recursive: true });
  const recommendationRow = await recommend.locator('xpath=..').boundingBox();
  const recommendationMessage = await recommendationStatus.boundingBox();
  await page.screenshot({ path: path.join(shots, 'recommended-settings.png'), clip: {
    x: recommendationRow.x, y: recommendationRow.y, width: recommendationRow.width,
    height: recommendationMessage.y + recommendationMessage.height - recommendationRow.y + 4,
  } });

  assert.equal(await status.isVisible(), false, 'no message until something happens');
  for (const name of ['Export', 'Edit', 'Import']) await page.locator(`[data-role=settingsFile${name}]`).click();
  assert.deepEqual((await sent()).filter((t) => t.startsWith('settingsFile')), ['settingsFileExport', 'settingsFileEdit', 'settingsFileImport']);

  await result({ action: 'import', ok: true, applied: ['aiChatPanel.detailLevel', 'aiChatPanel.timeFormat'], skipped: [], errors: [], path: '/x/s.json' });
  assert.match(await status.innerText(), /Imported: detailLevel, timeFormat\./);
  assert.equal(await status.evaluate((el) => el.classList.contains('is-ok')), true);

  await result({ action: 'watch', ok: true, applied: [], skipped: ['aiChatPanel.permissionMode'], errors: [] });
  assert.match(await status.innerText(), /Held back \(use Import to change\): permissionMode/);

  await result({ action: 'import', ok: false, applied: [], skipped: [], errors: ['aiChatPanel.detailLevel: must be at most 5', 'aiChatPanel.nope: no such setting'] });
  assert.match(await status.innerText(), /Import changed nothing: aiChatPanel\.detailLevel: must be at most 5/);
  assert.equal(await status.evaluate((el) => el.classList.contains('is-error')), true);

  await result({ action: 'export', ok: true, path: '/home/a/Downloads/clanker-settings.json' });
  assert.equal(await status.innerText(), 'Exported to clanker-settings.json.');

  await result({ action: 'import', ok: false, applied: [], skipped: [], errors: ['Not valid JSON: Unexpected token , (line 1, column 31)'] });
  const card = row.locator('xpath=ancestor::section');
  await card.scrollIntoViewIfNeeded();
  fs.mkdirSync(shots, { recursive: true });
  const a = await row.boundingBox(); const b = await status.boundingBox();
  await page.screenshot({ path: path.join(shots, 'settings-file-row.png'), clip: { x: a.x, y: a.y, width: a.width, height: b.y + b.height - a.y + 4 } });
  assert.equal(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, 'the row does not overflow');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
console.log('settings-file-ui ok');
