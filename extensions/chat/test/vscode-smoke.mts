#!/usr/bin/env node
// Real-editor smoke test: installs the packaged ai-chat-panel .vsix into a throwaway VS Code, opens the
// Clanker Controller sidebar chat and requires the webview to finish loading (composer present, no
// "could not finish loading" notice, no activation errors in the extension host log).
//
// Workspace Trust stays ON (the real default), so an extension that is disabled in Restricted Mode fails here.
//
// This is the test that catches "installs fine, sidebar spins forever" on a clean machine, which the
// unit tests and the binary-only vsix-smoke job cannot see.
//
// Usage: node extensions/chat/test/vscode-smoke.mjs --vsix <file.vsix> [--vscode-exe <path>] [--workspace <dir>]
//        [--out <dir>] [--timeout-ms 90000]
// Env:   VSCODE_EXE overrides the editor; otherwise the latest stable is downloaded via @vscode/test-electron.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { chromium } from 'playwright';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const vsix = arg('vsix', '') ? path.resolve(arg('vsix', '')) : '';
const outDir = path.resolve(arg('out', 'out/vscode-smoke'));
const timeoutMs = Number(arg('timeout-ms', '90000'));
if (!vsix || !fs.existsSync(vsix)) {
  console.error('vscode-smoke: pass --vsix <path to ai-chat-panel-x.y.z.vsix>');
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-vscode-smoke-'));
const userDataDir = path.join(sandbox, 'user-data');
const extensionsDir = path.join(sandbox, 'extensions');
const workspace = path.resolve(arg('workspace', path.join(sandbox, 'workspace')));
const sandboxHome = path.join(sandbox, 'home');
fs.mkdirSync(sandboxHome, { recursive: true });
fs.mkdirSync(path.join(userDataDir, 'User'), { recursive: true });
fs.mkdirSync(workspace, { recursive: true });
if (!fs.readdirSync(workspace).length) fs.writeFileSync(path.join(workspace, 'README.md'), '# smoke\n');
fs.writeFileSync(path.join(userDataDir, 'User', 'settings.json'), JSON.stringify({
  'workbench.startupEditor': 'none',
  'update.mode': 'none',
  'telemetry.telemetryLevel': 'off',
  'extensions.autoUpdate': false,
  'extensions.autoCheckUpdates': false,
  'window.titleBarStyle': 'custom',
}, null, 2));

// When launched from inside VS Code (or any Electron host) these make the editor binary behave as plain node.
const cleanEnv = () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_') || key === 'ELECTRON_NO_ATTACH_CONSOLE') delete env[key];
  // The extension writes launchers into ~/.clanker and skill links into the agents' skills folders at every start. A smoke run must
  // not do that to the real home (it left ~/.clanker/clanker-ctl.js pointing into this run's deleted temporary install).
  env.HOME = sandboxHome;
  env.USERPROFILE = sandboxHome;
  return env;
};
const log = (...parts) => console.log('[vscode-smoke]', ...parts);

async function resolveEditor() {
  const given = process.env.VSCODE_EXE || arg('vscode-exe', '');
  const { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath } = await import('@vscode/test-electron');
  const exe = given || await downloadAndUnzipVSCode({ version: process.env.VSCODE_VERSION || 'stable' });
  const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(exe);
  return { exe, cli, cliArgs };
}

function installVsix({ cli, cliArgs }) {
  // On Windows the CLI is a .cmd file, which needs a shell; quote every argument so paths with spaces survive.
  const win = process.platform === 'win32';
  const quote = (value) => (win && /[\s&()^%!]/.test(value) ? `"${value}"` : value);
  const result = cp.spawnSync(quote(cli), [
    ...cliArgs, '--install-extension', vsix, '--force',
    '--extensions-dir', extensionsDir, '--user-data-dir', userDataDir,
  ].map(quote), { encoding: 'utf8', shell: win, timeout: 180_000, env: cleanEnv() });
  log('install exit', result.status, (result.stdout || '').trim(), (result.stderr || '').trim().slice(0, 600));
  assert.equal(result.status, 0, 'code --install-extension must succeed');
  const installed = fs.readdirSync(extensionsDir).filter((d) => /ai-chat-panel/i.test(d));
  assert.ok(installed.length, `extension folder missing in ${extensionsDir}: ${fs.readdirSync(extensionsDir)}`);
}

function readLogs() {
  const found = [];
  const walk = (dir, depth = 0) => {
    if (depth > 6 || !fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (/\.log$/.test(entry.name)) found.push(full);
    }
  };
  walk(path.join(userDataDir, 'logs'));
  return found.map((file) => ({ file, text: fs.readFileSync(file, 'utf8') }));
}

function saveLogs() {
  const logsOut = path.join(outDir, 'logs');
  fs.mkdirSync(logsOut, { recursive: true });
  for (const { file, text } of readLogs()) {
    const rel = path.relative(path.join(userDataDir, 'logs'), file).split(path.sep).join('__');
    fs.writeFileSync(path.join(logsOut, rel), text);
  }
}

const editor = await resolveEditor();
log('editor', editor.exe);
installVsix(editor);

const mainLog = [];
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  server.on('error', reject);
});
// Playwright's electron launcher passes --inspect, which VS Code's fuses reject; drive it over CDP instead.
const cdpPort = await freePort();
const child = cp.spawn(editor.exe, [
  workspace,
  '--user-data-dir', userDataDir,
  '--extensions-dir', extensionsDir,
  `--remote-debugging-port=${cdpPort}`,
  '--skip-welcome', '--skip-release-notes',
  '--disable-telemetry', '--disable-updates', '--disable-gpu', '--no-sandbox',
], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false, env: cleanEnv() });
child.stdout.on('data', (d) => mainLog.push(String(d)));
child.stderr.on('data', (d) => mainLog.push(String(d)));
const killEditor = () => {
  if (process.platform === 'win32') cp.spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else { try { child.kill('SIGKILL'); } catch { /* gone */ } }
};
let browser;
for (let i = 0; i < 120 && !browser; i++) {
  try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, { timeout: 2000 }); }
  catch { await new Promise((r) => setTimeout(r, 500)); }
}
if (!browser) { killEditor(); console.error('[vscode-smoke] FAIL: could not attach to VS Code over CDP\n' + mainLog.join('').slice(-1500)); process.exit(1); }
const app = { close: async () => { await browser.close().catch(() => {}); killEditor(); } };

let failure = null;
let page;
try {
  for (let i = 0; i < 120 && !page; i++) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => /workbench|index/.test(p.url()) || p.url().startsWith('vscode-file:'));
    if (!page) await new Promise((r) => setTimeout(r, 500));
  }
  assert.ok(page, 'VS Code workbench page not found over CDP');
  await page.setViewportSize({ width: 1400, height: 900 }).catch(() => {});
  await page.waitForSelector('.monaco-workbench', { timeout: timeoutMs });
  log('workbench up');

  // Older VS Code (1.100) asks "Do you trust the authors?" in a modal that blocks every click. A real user answers it, and
  // "No" is the harder case for us: the folder stays in Restricted Mode and the extension must still start.
  const distrust = page.getByRole('button', { name: /don.t trust/i }).first();
  if (await distrust.waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false)) {
    await distrust.click();
    log('declined the workspace trust prompt (Restricted Mode)');
  }

  // The activity bar icon is only a doorway; it focuses aiChatPanel.chatView in the secondary sidebar.
  const icon = page.locator('.activitybar a.action-label[aria-label*="Clanker"], .activitybar .action-item[aria-label*="Clanker"] a').first();
  await icon.waitFor({ state: 'visible', timeout: timeoutMs });
  await icon.click();
  log('clicked Clanker activity bar icon');

  // Wait for the chat webview: nested iframes are flattened by page.frames().
  const deadline = Date.now() + timeoutMs;
  let ready = null;
  let lastState = 'no frame with #promptInput yet';
  while (Date.now() < deadline && !ready) {
    for (const frame of page.frames()) {
      try {
        const state = await frame.evaluate(() => ({
          hasPrompt: Boolean(document.getElementById('promptInput')),
          loading: document.documentElement.hasAttribute('data-ui-loading'),
          startupError: document.querySelector('.startup-error')?.textContent || '',
        }));
        if (state.hasPrompt || state.startupError) lastState = JSON.stringify(state);
        if (state.startupError) throw new Error(`webview startup error: ${state.startupError}`);
        if (state.hasPrompt && !state.loading) { ready = frame; break; }
      } catch (error) {
        if (/startup error/.test(String(error.message))) throw error;
        // frame navigating or not a webview document
      }
    }
    if (!ready) await page.waitForTimeout(500);
  }
  assert.ok(ready, `Clanker chat webview never finished loading within ${timeoutMs}ms (${lastState})`);
  log('chat webview ready');
  await page.screenshot({ path: path.join(outDir, 'ready.png') });

  const errors = readLogs().flatMap(({ file, text }) => text.split(/\r?\n/)
    .filter((line) => /\[error\]/i.test(line) && /ai-chat-panel|clanker/i.test(line)
      && !/ENOENT.*(?:\.claude|\.codex|\.gemini|\.copilot)/i.test(line))
    .map((line) => `${path.basename(file)}: ${line}`));
  if (!argv.includes('--allow-log-errors')) assert.deepEqual(errors, [], `extension host logged errors:\n${errors.slice(0, 10).join('\n')}`);
  log('PASS');
} catch (error) {
  failure = error;
  await page?.screenshot({ path: path.join(outDir, 'failure.png') }).catch(() => {});
} finally {
  await app.close().catch(() => {});
  saveLogs();
  fs.writeFileSync(path.join(outDir, 'electron-main.log'), mainLog.join(''));
  fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
if (failure) {
  console.error('[vscode-smoke] FAIL:', failure.message);
  process.exit(1);
}
