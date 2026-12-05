import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const uri = file => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;
const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: {}, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: value => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });
const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const width = Number(process.env.CLANKER_GUIDE_WIDTH) || 480;
  const page = await browser.newPage({ viewport: { width, height: width < 400 ? 650 : 900 }, reducedMotion: width < 400 ? 'reduce' : 'no-preference' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(`${origin}/**`, route => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.addInitScript(theme => {
    if (theme) document.addEventListener('DOMContentLoaded', () => {
      document.body.classList.remove('vscode-dark');
      document.body.classList.add(theme);
    }, { once: true });
    window.sent = [];
    window.acquireVsCodeApi = () => ({ postMessage(message) { window.sent.push(message); }, getState: () => ({}), setState() {} });
  }, process.env.CLANKER_GUIDE_THEME);
  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  const send = message => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message);
  const initial = { type: 'cliConnections', setupNeeded: true, checking: false, providers: {
    claude: { enabled: false, installed: true, auth: 'unknown' },
    codex: { enabled: false, installed: true, auth: 'unknown' },
    gemini: { enabled: false, installed: false, auth: 'unknown' },
    copilot: { enabled: false, installed: false, auth: 'unknown' },
  } };
  assert.equal(await page.evaluate(() => window.sent.some(message => message.type === 'requestCliConnections')), true);
  await send(initial);
  const setup = page.locator('#cliSetupModal');
  await setup.waitFor({ state: 'visible' });
  assert.equal(await setup.locator('.fs-modal-sheet').evaluate(node => getComputedStyle(node).backgroundColor),
    await setup.evaluate(node => {
      const sample = document.createElement('span');
      node.append(sample);
      sample.style.backgroundColor = 'var(--popup-surface)';
      const color = getComputedStyle(sample).backgroundColor;
      sample.remove();
      return color;
    }), 'the guide uses a solid surface in both themes');
  const capture = async name => {
    if (!process.argv[2]) return;
    await setup.locator('.fs-modal-sheet').screenshot({ path: path.join(process.argv[2], name), animations: 'disabled' });
  };
  await setup.locator('.cs-guide-mascot .clanker-rig').waitFor();
  await page.evaluate(() => { window.sent.length = 0; });
  assert.equal(await setup.getByRole('heading', { name: 'Hey, I’m Clanker.' }).evaluate(node => document.activeElement === node), true);
  assert.equal(await setup.locator('.cs-guide-tool details').getAttribute('open'), '');
  assert.equal(await setup.locator('.cs-guide-copy strong').textContent(), 'one line');
  assert.equal(await setup.locator('.cs-guide-tool .tool-peek').count(), 0, 'the practice file cannot be opened in the workspace');
  await setup.locator('.cs-guide-tool .tv-row').first().waitFor();
  assert.equal(await setup.locator('.cs-guide-tool .tv-row').count(), 2);
  assert.equal(await setup.locator('.cs-guide-tool').evaluate(node =>
    node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= node.closest('.cs-setup').getBoundingClientRect().right),
  true, 'the diff stays in the guide');
  await capture('guide-welcome.png');
  await setup.locator('.cs-guide-tool summary').focus();
  await page.keyboard.press('Space');
  assert.equal(await setup.locator('.cs-guide-tool details').getAttribute('open'), null);
  await page.keyboard.press('Space');
  assert.equal(await setup.locator('.cs-guide-tool details').getAttribute('open'), '');
  await setup.getByRole('button', { name: 'Undo example edit' }).click();
  assert.equal(await setup.locator('.cs-guide-tool').isVisible(), false);
  assert.equal(await setup.getByRole('status', { name: '' }).filter({ hasText: 'Example edit undone.' }).isVisible(), true);
  await setup.getByRole('button', { name: 'Show edit again' }).click();
  assert.equal(await setup.locator('.cs-guide-tool').isVisible(), true);
  assert.deepEqual(await page.evaluate(() => window.sent.filter(({ type }) => !['windowActive', 'clientLog'].includes(type))), [],
    'practice sends no model, workspace or setup actions');
  await setup.getByRole('button', { name: 'Go to setup' }).click();
  // Step 1: setup style. Recommended is preselected but nothing changes until Continue.
  const mode = setup.getByRole('radiogroup', { name: 'Setup style' });
  const recommended = mode.getByRole('radio', { name: /Recommended/ });
  const custom = mode.getByRole('radio', { name: /Custom/ });
  assert.equal(await recommended.getAttribute('aria-checked'), 'true');
  assert.equal(await setup.locator('.cs-impact-row.is-on').count(), 6);
  assert.match(await setup.locator('[data-role="setupDisclaimer"]').innerText(), /changes VS Code/);
  const setMessages = () => page.evaluate(() => window.sent.filter(message => /^set(WorkspaceSync|EditorShortcuts|OpenChatOnStartup|OomGuard|AutoUpdateClis|SessionWarmup)$/.test(message.type)));
  assert.deepEqual(await setMessages(), []);
  await recommended.focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await custom.getAttribute('aria-checked'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.mode), 'custom', 'arrow keys move focus with the choice');
  assert.equal(await setup.locator('.cs-impact-row.is-on').count(), 0);
  assert.match(await setup.locator('[data-role="setupDisclaimer"]').innerText(), /Nothing outside Clanker changes/);
  if (process.argv[2]) await setup.locator('.fs-modal-sheet').screenshot({ path: path.join(process.argv[2], 'setup-style-custom.png') });
  await recommended.click();
  if (process.argv[2]) await setup.locator('.fs-modal-sheet').screenshot({ path: path.join(process.argv[2], 'setup-style-recommended.png') });
  await custom.click();
  await setup.getByRole('button', { name: 'Continue with Custom', exact: true }).click();
  assert.deepEqual(await setMessages(), [], 'Custom changes nothing');
  assert.equal(await setup.locator('.cs-provider').count(), 5);
  assert.equal(await setup.locator('[data-agent="copilot"] .cs-title').innerText(), 'GitHub Copilot');
  assert.equal(await setup.getByRole('button', { name: 'Next: favorite models', exact: true }).isDisabled(), true);
  await setup.getByText('More setup options', { exact: true }).click();
  await setup.getByRole('button', { name: 'Set up all', exact: true }).click();
  assert.equal(await page.evaluate(() => window.sent.some(message => message.type === 'connectAllClis')), true);
  await setup.locator('[data-agent="codex"]').getByRole('button', { name: 'Sign in / Sign up' }).click();
  assert.equal(await page.evaluate(() => window.sent.some(message => message.type === 'connectCli' && message.agent === 'codex')), true);
  if (process.argv[2]) await setup.locator('.fs-modal-sheet').screenshot({ path: path.join(process.argv[2], 'cli-welcome.png') });
  const connected = { ...initial, providers: { ...initial.providers, codex: { enabled: true, installed: true, auth: 'connected' } } };
  await send(connected);
  assert.equal(await setup.getByRole('button', { name: 'Next: favorite models', exact: true }).isEnabled(), true);
  assert.match(await setup.locator('[data-role="setupProgress"]').innerText(), /1 of 5 assistants ready/);
  await setup.getByRole('button', { name: 'Next: favorite models', exact: true }).click();
  assert.equal(await setup.locator('[data-role="setupModels"]').isVisible(), true);
  assert.equal(await page.evaluate(() => window.sent.some(message => message.type === 'completeCliSetup')), false, 'Step 1 does not finish onboarding');
  await setup.getByRole('button', { name: 'Back', exact: true }).click();
  assert.equal(await setup.locator('[data-role="setupProviders"]').isVisible(), true);
  await setup.getByRole('button', { name: 'Next: favorite models', exact: true }).click();
  await setup.getByRole('button', { name: 'Next: optional settings' }).click();
  const auxiliaryModels = setup.locator('[data-role="setupAuxiliaryModels"]');
  await send({ type: 'fleet', models: [], services: { localTextModel: '', groqTextModel: 'openai/gpt-oss-120b', routing: {
    config: require('../lib/routing').config({}), models: [], reset: Date.now(), connected: {},
  } } });
  assert.equal(await auxiliaryModels.locator('[data-role="groqAccount"] summary').isVisible(), true);
  assert.equal(await auxiliaryModels.locator('[data-role="cloudflareAccount"] summary').isVisible(), true);
  await auxiliaryModels.getByText('Local models', { exact: true }).click();
  await auxiliaryModels.getByLabel('Ollama model').selectOption('qwen3.8:27b');
  await auxiliaryModels.getByRole('button', { name: 'Use local text and voice' }).click();
  assert.deepEqual(await page.evaluate(() => window.sent.filter(message => message.type === 'setLocalTextModel').at(-1)),
    { type: 'setLocalTextModel', model: 'qwen3.8:27b', localVoice: true });
  await send({ type: 'localTextModelResult', model: 'qwen3.8:27b', error: 'Start Ollama and download the selected model, then try again.' });
  assert.match(await auxiliaryModels.getByRole('status').filter({ hasText: 'Start Ollama' }).innerText(), /Start Ollama/);
  await auxiliaryModels.getByRole('button', { name: 'Use local text and voice' }).click();
  await send({ type: 'localTextModelResult', model: 'qwen3.8:27b' });
  await send({ type: 'voice', voice: { groq: { today: { calls: 0 }, limits: {} }, provider: 'local', localModel: 'small', localStt: { ready: false } } });
  assert.equal(await auxiliaryModels.getByLabel('Groq text model').isDisabled(), true);
  await auxiliaryModels.getByRole('button', { name: 'Install Whisper' }).click();
  assert.deepEqual(await page.evaluate(() => window.sent.find(message => message.type === 'installLocalStt')), { type: 'installLocalStt', model: 'small' });
  if (process.argv[2]) await auxiliaryModels.screenshot({ path: path.join(process.argv[2], 'auxiliary-models.png'), animations: 'disabled' });
  const choices = setup.getByRole('switch');
  assert.equal(await choices.count(), 6);
  assert.deepEqual(await choices.evaluateAll(items => items.map(item => item.getAttribute('aria-checked'))), Array(6).fill('false'));
  const sync = setup.getByRole('switch', { name: 'Sync projects with Explorer' });
  await sync.focus();
  await page.keyboard.press('Space');
  assert.equal(await sync.getAttribute('aria-checked'), 'true');
  assert.deepEqual(await page.evaluate(() => window.sent.filter(message => message.type === 'setWorkspaceSync')), [{ type: 'setWorkspaceSync', enabled: true }]);
  await send({ type: 'fleet', models: [], clis: {}, services: { syncWorkspaceFolders: true, sessionWarmup: { enabled: true } } });
  assert.equal(await setup.getByRole('switch', { name: 'Start usage windows early' }).getAttribute('aria-checked'), 'true');
  await setup.getByRole('button', { name: 'Start chatting', exact: true }).click();
  assert.equal(await page.evaluate(() => window.sent.some(message => message.type === 'completeCliSetup')), true);
  await send({ ...connected, setupNeeded: false });
  await setup.waitFor({ state: 'hidden' });
  await send({ type: 'openSettings', tab: 'general' });
  await send({ type: 'fleet', models: [], clis: { claude: { path: 'claude.exe' }, codex: { path: 'codex.exe' }, gemini: { path: null } }, services: {} });
  await send({ ...connected, setupNeeded: false });
  const settings = page.locator('#settingsModal');
  await settings.waitFor({ state: 'visible' });
  assert.equal(await settings.getByText('Local models', { exact: true }).isVisible(), true, 'setup returns the same controls to Settings');
  const codex = settings.locator('[data-role="providers"] [data-agent="codex"]');
  assert.equal(await codex.locator('.cs-state').innerText() !== 'Sign in', true);
  await codex.getByRole('button', { name: 'Remove Codex', exact: true }).click(); // the trash can asks first
  assert.equal(await page.evaluate(() => window.sent.some(message => message.type === 'removeCli')), false);
  await codex.getByRole('button', { name: 'Cancel', exact: true }).click();
  await codex.getByRole('button', { name: 'Remove Codex', exact: true }).click();
  await codex.getByRole('button', { name: 'Remove', exact: true }).click();
  assert.equal(await page.evaluate(() => window.sent.some(message => message.type === 'removeCli' && message.agent === 'codex')), true);
  await send({ ...connected, setupNeeded: false, providers: { ...connected.providers, codex: { ...connected.providers.codex, enabled: false } } });
  await codex.getByRole('button', { name: 'Add CLI', exact: true }).click();
  await settings.getByRole('button', { name: 'Check', exact: true }).click();
  assert.equal(await page.evaluate(() => window.sent.some(message => message.type === 'checkCliConnections')), true);
  await send({ ...connected, setupNeeded: false, checking: true });
  assert.equal(await settings.getByRole('button', { name: 'Checking…', exact: true }).isDisabled(), true);
  assert.equal(await setup.isVisible(), false, 'updates never reopen a completed welcome');
  await settings.getByRole('button', { name: 'Setup guide', exact: true }).click();
  await setup.waitFor({ state: 'visible' });
  await setup.getByRole('button', { name: 'Go to setup' }).click();
  // Recommended switches on what is off (sync and warm-up already are), and a return to Custom undoes only those.
  await send({ type: 'fleet', models: [], clis: {}, services: { syncWorkspaceFolders: true, sessionWarmup: { enabled: true } } });
  await page.evaluate(() => { window.sent.length = 0; });
  await setup.getByRole('radio', { name: /Recommended/ }).click();
  await setup.getByRole('button', { name: 'Continue with Recommended', exact: true }).click();
  assert.deepEqual((await setMessages()).map(message => `${message.type}:${message.enabled}`).sort(),
    ['setAutoUpdateClis:true', 'setEditorShortcuts:true', 'setOomGuard:true', 'setOpenChatOnStartup:true']);
  await send({ ...connected, setupNeeded: false });
  await setup.getByRole('button', { name: 'Next: favorite models', exact: true }).click();
  await setup.getByRole('button', { name: 'Next: optional settings' }).click();
  assert.equal(await setup.getByRole('heading', { name: 'Recommended settings are on' }).isVisible(), true);
  assert.deepEqual(await setup.getByRole('switch').evaluateAll(items => items.map(item => item.getAttribute('aria-checked'))), Array(6).fill('true'));
  await setup.getByRole('switch', { name: 'Protect against low memory' }).click(); // opted out by hand
  if (process.argv[2]) await setup.locator('.fs-modal-sheet').screenshot({ path: path.join(process.argv[2], 'setup-options-recommended.png') });
  for (const name of ['Back', 'Back', 'Back']) await setup.getByRole('button', { name, exact: true }).click();
  await setup.getByRole('radio', { name: /Custom/ }).click();
  await page.evaluate(() => { window.sent.length = 0; });
  await setup.getByRole('button', { name: 'Continue with Custom', exact: true }).click();
  assert.deepEqual((await setMessages()).map(message => `${message.type}:${message.enabled}`).sort(),
    ['setAutoUpdateClis:false', 'setEditorShortcuts:false', 'setOpenChatOnStartup:false']);
  await setup.getByRole('button', { name: 'Set up with AI', exact: true }).click();
  await setup.waitFor({ state: 'hidden' });
  assert.match(await page.locator('#promptInput').inputValue(), /copilot\.js/);
  await page.reload();
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  await send({ ...connected, setupNeeded: false });
  assert.equal(await setup.isVisible(), false, 'returning users do not see the welcome');
  await send(initial);
  await setup.waitFor({ state: 'visible' });
  await setup.getByRole('button', { name: 'Set up later', exact: true }).click();
  assert.equal(await page.evaluate(() => window.sent.some(message => message.type === 'completeCliSetup')), true);
  assert.deepEqual(errors, []);
  console.log('CLI setup UI: first-run welcome, individual/all sign-in, readiness, skip, Settings remove/readd/check and returning users passed.');
} finally {
  await browser.close();
}
