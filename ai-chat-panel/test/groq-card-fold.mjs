import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Settings > Accounts: the Groq card is open until a key is connected, then folds into one "Connected" row.
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const shots = path.resolve(fileURLToPath(new URL('../../out/ui-review/', import.meta.url)));
const read = (file) => fs.readFileSync(path.join(media, file), 'utf8');
const html = `<!doctype html><meta charset="utf-8"><style>${['style.css', 'launcher.css', 'settings.css'].map(read).join('\n')}</style>
<body style="margin:0;padding:12px;width:520px"><div class="fs-modal" style="position:static;display:block"><div class="fs-modal-sheet glass"><div class="fs-modal-body" id="csBody"></div></div></div>
<script>window.sent = []; window.acquireVsCodeApi = () => ({ postMessage: (message) => window.sent.push(message) });</script>
<script>${read('agent-icons.js')}</script><script>${read('model-prompts.js')}</script><script>${read('voice-hotkey.js')}</script><script>${read('settings.js')}</script>
<script>window.api = window.initChatSettings({ vscode: window.acquireVsCodeApi(), body: document.getElementById('csBody') }); window.api.showTab('accounts');</script>`;
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 560, height: 900 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent(html);
  const groq = (source) => ({ source, masked: 'gsk_…Cf9C', limits: {}, today: { calls: 1 } });
  const push = (source) => page.evaluate((g) => window.api.voice({ hotkey: 'Ctrl+Alt+Space', mode: 'toggle', sounds: true, micDevice: '', hotkeyActive: true, supported: true, groq: g }), groq(source));
  const card = page.locator('[data-role=groqAccount]');
  const tag = page.locator('[data-role=groqTag]');
  const open = () => card.evaluate((el) => el.open);

  await push(null);
  assert.equal(await open(), true, 'no key: the card is open');
  assert.equal(await tag.innerText(), 'No key');

  await page.evaluate(() => window.api.groqResult({ action: 'save', ok: true }));
  await push('account');
  assert.equal(await open(), false, 'saving a key folds the card');
  assert.equal(await tag.innerText(), 'Connected');
  assert.equal(await page.locator('[data-role=groqKey]').isVisible(), false);
  await card.screenshot({ path: path.join(shots, 'groq-card-connected.png') });

  await push('account');
  assert.equal(await open(), false, 'a refresh keeps it folded');
  await card.locator('summary').click();
  assert.equal(await open(), true, 'the row opens by hand');
  await push('account');
  assert.equal(await open(), true, 'a refresh keeps a hand-opened card open');
  await card.screenshot({ path: path.join(shots, 'groq-card-open.png') });

  await push(null);
  assert.equal(await open(), true, 'removing the key opens it again');
  await push('env');
  assert.equal(await open(), false);
  assert.equal(await tag.innerText(), 'Connected');
  assert.deepEqual(errors, []);
  console.log('groq card fold: ok');
} finally {
  await browser.close();
}
