import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const { resolveMediaScriptPath } = createRequire(import.meta.url)('../lib/webview-assets.ts');
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = path.resolve(fileURLToPath(new URL('../out/ui-review/colab-settings/', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });

const read = (file: string) => {
  const direct = path.join(media, file);
  if (fs.existsSync(direct)) return fs.readFileSync(direct, 'utf8');
  const compiled = resolveMediaScriptPath(file);
  if (compiled && fs.existsSync(compiled.file)) return fs.readFileSync(compiled.file, 'utf8');
  return fs.readFileSync(direct, 'utf8');
};

const html = `<!doctype html><meta charset="utf-8"><style>${['style.css', 'launcher.css', 'settings.css'].map(read).join('\n')}</style>
<body class="vscode-dark" style="margin:0;padding:12px;background:#18191c;width:760px"><div class="fs-modal" style="position:static;display:block"><div class="fs-modal-sheet glass"><div class="fs-modal-body" id="csBody"></div></div></div>
<script>window.sent = []; window.acquireVsCodeApi = () => ({ postMessage: (message) => window.sent.push(message) });</script>
<script>${read('agent-icons.js')}</script><script>${read('model-prompts.js')}</script><script>${read('voice-hotkey.js')}</script><script>${read('settings.js')}</script>
<script>window.api = window.initChatSettings({ vscode: window.acquireVsCodeApi(), body: document.getElementById('csBody') }); window.api.showTab('accounts');</script>`;

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 784, height: 1100 } });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setContent(html);

  // Open the Colab card and render 3 connected accounts with GPU balances
  await page.evaluate(() => {
    const card = document.querySelector('.cs-colab') as HTMLDetailsElement;
    card.open = true;
    (window as any).api.colab({
      installed: true,
      signingIn: false,
      installing: false,
      checking: false,
      authUrl: '',
      status: 'Updated usage for 3 accounts.',
      error: '',
      accounts: [
        { name: 'alex.main', email: 'alex.main@gmail.com', updatedAt: '2026-12-28T21:00:00Z', usage: { balance: 98.4, ratePerHour: 1.9, activeAssignments: 1 } },
        { name: 'alex.render2', email: 'alex.render2@gmail.com', updatedAt: '2026-12-28T21:01:00Z', usage: { balance: 100, ratePerHour: 1.9, activeAssignments: 0 } },
        { name: 'alex.render3', email: 'alex.render3@gmail.com', updatedAt: '2026-12-28T21:02:00Z', usage: { balance: 84.5, ratePerHour: 1.9, activeAssignments: 0 } },
      ],
    });
  });
  await page.waitForTimeout(80);

  const card = page.locator('.cs-colab');
  await card.screenshot({ path: path.join(outDir, 'colab-connected-dark.png') });

  // Verify clicking Add Google account sends colabSignIn
  await page.locator('[data-role="colabSignIn"]').click();
  assert.ok(await page.evaluate(() => (window as any).sent.some((m: any) => m.type === 'colabSignIn')));

  // Verify clicking Remove sends colabRemoveAccount
  await page.locator('.cs-colab-row[data-account="alex.render3"] button', { hasText: 'Remove' }).click();
  assert.ok(await page.evaluate(() => (window as any).sent.some((m: any) => m.type === 'colabRemoveAccount' && m.name === 'alex.render3')));

  // Render signing-in state with browser link + cancel button
  await page.evaluate(() => {
    (window as any).api.colab({
      installed: true,
      signingIn: true,
      installing: false,
      checking: false,
      authUrl: 'https://accounts.google.com/o/oauth2/auth?mock=1',
      status: 'Finish signing in with Google in your browser…',
      error: '',
      accounts: [
        { name: 'alex.main', email: 'alex.main@gmail.com', updatedAt: '2026-12-28T21:00:00Z', usage: { balance: 98.4, ratePerHour: 1.9, activeAssignments: 1 } },
      ],
    });
  });
  await page.waitForTimeout(60);
  await page.locator('[data-role="colabOpenUrl"]').waitFor({ state: 'visible' });
  await page.locator('[data-role="colabCancel"]').waitFor({ state: 'visible' });
  await card.screenshot({ path: path.join(outDir, 'colab-signing-in-dark.png') });

  assert.deepEqual(errors, []);
  console.log('colab-settings-ui.mts PASS');
} finally {
  await browser.close();
}
