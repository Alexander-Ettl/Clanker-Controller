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
// A folder of packages is fine too: this machine's own package is taken, else the universal one (scripts/pick-vsix.mts).
// A package that brings the Rust engine for this machine must also start it, not fall back to the JavaScript one.
//
// Usage: node extensions/chat/test/vscode-smoke.mts --vsix <file.vsix|folder> [--vscode-exe <path>] [--workspace <dir>]
//        [--out <dir>] [--timeout-ms 90000]
// Env:   VSCODE_EXE overrides the editor; otherwise the latest stable is downloaded via @vscode/test-electron.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { chromium } from 'playwright';
import { pickVsix } from '../../../scripts/pick-vsix.mts';

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const vsixSource = arg('vsix', '') ? path.resolve(arg('vsix', '')) : '';
const outDir = path.resolve(arg('out', 'out/vscode-smoke'));
const timeoutMs = Number(arg('timeout-ms', '90000'));
if (!vsixSource || !fs.existsSync(vsixSource)) {
  console.error('vscode-smoke: pass --vsix <path to ai-chat-panel-x.y.z.vsix, or the folder it is in>');
  process.exit(2);
}
const { file: vsix, target: vsixTarget } = pickVsix(vsixSource);
fs.mkdirSync(outDir, { recursive: true });

const mac = process.platform === 'darwin';
// A socket path on macOS holds 103 characters, and its own temporary folder already takes half of them.
const sandbox = fs.mkdtempSync(path.join(mac ? '/tmp' : os.tmpdir(), 'clanker-vscode-smoke-'));
const userDataDir = path.join(sandbox, 'user-data');
const extensionsDir = path.join(sandbox, 'extensions');
const workspace = path.resolve(arg('workspace', path.join(sandbox, 'workspace')));
const sandboxHome = path.join(sandbox, 'home');
fs.mkdirSync(sandboxHome, { recursive: true });
const runtimeDir = path.join(sandbox, 'run');
fs.mkdirSync(runtimeDir, { mode: 0o700 });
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

const cleanEnv = () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_') || key === 'ELECTRON_NO_ATTACH_CONSOLE') delete env[key];
  // The extension writes launchers into ~/.clanker and skill links into the agents' skills folders at every start. A smoke run must
  // not do that to the real home (it left ~/.clanker/clanker-ctl.js pointing into this run's deleted temporary install).
  env.HOME = sandboxHome;
  env.USERPROFILE = sandboxHome;
  // clankerd is shared per user through this folder. The smoke run needs its own, or it joins (and may replace) the one in daily use.
  if (process.platform !== 'win32') env.XDG_RUNTIME_DIR = runtimeDir;
  return env;
};
const log = (...parts) => console.log('[vscode-smoke]', ...parts);
log('package', path.basename(vsix), vsixTarget ? `(for ${vsixTarget})` : '(universal)');

async function resolveEditor() {
  const given = process.env.VSCODE_EXE || arg('vscode-exe', '');
  const { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath } = await import('@vscode/test-electron');
  // Microsoft's server sometimes does not answer a runner at all. That says nothing about the extension, so it gets three tries.
  const download = async (tries = 3): Promise<string> => {
    try { return await downloadAndUnzipVSCode({ version: process.env.VSCODE_VERSION || 'stable' }); } catch (error) {
      if (tries <= 1) throw error;
      console.log(`Downloading VS Code failed (${(error as Error)?.message || error}); trying again.`);
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      return download(tries - 1);
    }
  };
  const exe = given || await download();
  const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(exe);
  return { exe, cli, cliArgs };
}

function installVsix({ cli, cliArgs }) {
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
  const daemon = path.join(extensionsDir, installed[0], 'bin', `${process.platform}-${process.arch}`, process.platform === 'win32' ? 'clankerd.exe' : 'clankerd');
  const bundled = fs.existsSync(daemon);
  if (vsixTarget) assert.ok(bundled, `the package for ${vsixTarget} has no ${daemon}`);
  return bundled;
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
const bringsRust = installVsix(editor);

const mainLog = [];
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  server.on('error', reject);
});
const cdpPort = await freePort();
const child = cp.spawn(editor.exe, [
  workspace,
  '--user-data-dir', userDataDir,
  '--extensions-dir', extensionsDir,
  `--remote-debugging-port=${cdpPort}`,
  '--skip-welcome', '--skip-release-notes',
  '--disable-telemetry', '--disable-updates', '--disable-gpu', '--no-sandbox',
  '--password-store=basic', // a throwaway profile needs no keyring, and waiting for one that never answers blocks old versions
  // The same on macOS, where a dialog for the missing Keychain of the sandbox's home would block the whole editor.
  ...(mac ? ['--use-mock-keychain', '--disable-extension', 'vscode.github-authentication'] : []),
], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false, env: cleanEnv() });
child.stdout.on('data', (d) => mainLog.push(String(d)));
child.stderr.on('data', (d) => mainLog.push(String(d)));
const killEditor = () => {
  if (process.platform === 'win32') cp.spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else { try { child.kill('SIGKILL'); } catch {   } }
};
/** Ends the sandbox's own daemon, which would wait 15 minutes for a next window, and removes the sandbox. Also for runs that broke off early. */
const tidy = () => {
  const pids = new Set([enginePid]);
  try { pids.add(Number(JSON.parse(fs.readFileSync(path.join(runtimeDir, 'clankerd/session.json'), 'utf8')).pid)); } catch { /* none was started */ }
  for (const pid of pids) if (pid) try { process.kill(pid); } catch { /* it ended with the editor */ }
  // Windows holds on to the files of a process for a moment after it ended. What is left then says nothing about the package.
  for (let tries = 0; ; tries++) {
    try { fs.rmSync(sandbox, { recursive: true, force: true }); return; } catch (error) {
      if (tries >= 40) { log(`left behind: ${sandbox} (${(error as NodeJS.ErrnoException).code})`); return; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
};
let enginePid = 0;
let browser;
let attachError;
for (let i = 0; i < 120 && !browser; i++) {
  try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, { timeout: 2000 }); }
  catch (error) { attachError = error; await new Promise((r) => setTimeout(r, 500)); }
}
if (!browser) { killEditor(); tidy(); console.error('[vscode-smoke] FAIL: could not attach to VS Code over CDP: ' + String(attachError?.message).slice(0, 600) + '\n' + mainLog.join('').slice(-1500)); process.exit(1); }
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

  const icon = page.locator('.activitybar a.action-label[aria-label*="Clanker"], .activitybar .action-item[aria-label*="Clanker"] a').first();
  await icon.waitFor({ state: 'visible', timeout: timeoutMs });
  await icon.click();
  log('clicked Clanker activity bar icon');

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
  // What a person sees at the first start: the guide slides open and fills.
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(outDir, 'ready.png') });

  // The optional modules of this version are offered, straight from the packaged catalog. --install-modules also installs them,
  // for a package whose catalog names archives that can be downloaded already.
  await ready.evaluate(() => { window.dispatchEvent(new MessageEvent('message', { data: { type: 'openSettings', tab: 'skills' } })); });
  const offered = ready.locator('[data-role="modulesList"] .module-row');
  await offered.first().waitFor({ state: 'visible', timeout: 15_000 });
  const moduleIds = await offered.evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.moduleId));
  log('modules offered:', moduleIds.join(', '));
  if (argv.includes('--install-modules')) {
    for (const id of moduleIds) {
      const row = ready.locator(`[data-role="modulesList"] [data-module-id="${id}"]`);
      await row.locator(`[data-module="${id}:install"]`).click();
      await row.locator('[role="switch"][aria-checked="true"]').waitFor({ timeout: 30_000 });
    }
    log('modules installed');
    await page.screenshot({ path: path.join(outDir, 'modules.png') });
  }

  // The extension says which engine it runs on. Without a binary for this machine the JavaScript engine is the expected one.
  const engineLine = () => readLogs().flatMap(({ text }) => text.split(/\r?\n/)).find((line) => /clankerd (ready \(pid|unavailable)|No clankerd binary/.test(line)) || '';
  if (bringsRust) {
    for (let i = 0; i < 40 && !engineLine(); i++) await page.waitForTimeout(500);
    enginePid = Number(/clankerd ready \(pid (\d+)/.exec(engineLine())?.[1]) || 0;
    assert.ok(enginePid, `the bundled Rust engine did not start: ${engineLine() || 'the log never mentions it'}`);
    log('engine: Rust, clankerd pid', enginePid);
  } else log('engine: JavaScript, this package has no binary for', `${process.platform}-${process.arch}`);

  // VS Code's own tunnel service logs its binary path, which matches /clanker/ via the CI checkout dir.
  const errors = readLogs().filter(({ file }) => path.basename(file) !== 'remoteTunnelService.log')
    .flatMap(({ file, text }) => text.split(/\r?\n/)
    // The sandbox's own path says "clanker" as well, and VS Code's messages about its files are not ours.
    .filter((line) => /\[error\]/i.test(line) && /ai-chat-panel|clanker/i.test(line.replaceAll(sandbox, ''))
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
  tidy();
}
if (failure) {
  console.error('[vscode-smoke] FAIL:', failure.message);
  process.exit(1);
}
