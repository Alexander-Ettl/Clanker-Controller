import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const { DEFAULTS } = require('../lib/routing');
const { LOCAL_DECISION_MODELS } = require('../lib/local-decision');
const uri = file => ({ fsPath: file, toString: () => file });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review/local-decision/', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });
const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), { extensionUri: '/panel', panel: {}, deps: { getModels: () => ({}) }, run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'codex' });
const html = host.renderHtml({ cspSource: origin, asWebviewUri: value => origin + '/' + path.relative('/panel/media', value.fsPath).replaceAll('\\', '/') });

const baseLocalDecision = (overrides = {}) => ({
  dir: '/home/user/.cache/clanker-controller/local-decision',
  externalUrl: '',
  runtime: { installed: false, path: '', source: '' },
  running: false,
  runningModel: '',
  models: LOCAL_DECISION_MODELS.map((m) => ({
    id: m.id, label: m.label, sizeMb: m.sizeMb, ramGb: m.ramGb, vision: m.vision, license: m.license, description: m.description,
    installed: false, visionInstalled: false, bytes: 0,
  })),
  selectedModel: 'h2o-lightning-4b',
  ready: false,
  busy: false,
  progress: null,
  error: '',
  ...overrides,
});

const routingPayload = (decisionBackend, localDecision, connected = {}) => ({
  type: 'fleet',
  sessions: [],
  services: {
    routing: {
      config: { ...DEFAULTS, router_mode: 'auto' },
      configFile: '/tmp/routing-config.json',
      usage: { neurons: 0, groq_requests: 0, groq_tokens: 0, destination_turns: {} },
      models: [{ id: 'codex-high', label: 'Codex High', agent: 'codex', vision: true }],
      connected: { local: false, localDecision: decisionBackend === 'local' && localDecision.ready, localDecisionReady: localDecision.ready, decisionBackend, cloudflare: false, groq: false, ...connected },
      decisionBackend,
      localDecision,
      reset: new Date(Date.now() + 3600_000).toISOString(),
    },
  },
});

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width: 780, height: 840 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route(`${origin}/**`, route => {
      const pathname = new URL(route.request().url()).pathname;
      const file = path.resolve(media, '.' + pathname);
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
    });
    await page.addInitScript(t => {
      document.addEventListener('DOMContentLoaded', () => {
        document.body.classList.remove('vscode-dark', 'vscode-light');
        document.body.classList.add(t === 'light' ? 'vscode-light' : 'vscode-dark');
      }, { once: true });
      window.sent = [];
      window.acquireVsCodeApi = () => ({ postMessage(message) { window.sent.push(message); }, getState: () => ({}), setState() {} });
    }, theme);

    await page.goto(origin);
    await page.locator('#stopBtn').waitFor({ state: 'attached' });
    const send = message => page.evaluate(data => window.dispatchEvent(new MessageEvent('message', { data })), message);

    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'openSettings', tab: 'routing' } })));
    await send(routingPayload('cloudflare', baseLocalDecision()));
    const routingTab = page.locator('#settingsModal .cs-tab[data-tab="routing"]');
    await routingTab.click();

    const card = page.locator('#settingsModal .cs-decision-engine');
    await card.waitFor({ state: 'visible' });

    // 1. Switch to Local backend -> sends setDecisionBackend and reveals local model controls.
    await card.locator('.provider-pill[data-backend="local"]').click();
    assert.equal(await card.locator('[data-role="decisionLocalPanel"]').isVisible(), true);
    assert.equal(await page.evaluate(() => window.sent.some(m => m.type === 'setDecisionBackend' && m.backend === 'local')), true);

    // 2. Click Install & download -> sends installLocalDecision for default H2O-Lightning 4B.
    await card.locator('[data-role="decisionLocalInstall"]').click();
    assert.equal(await page.evaluate(() => window.sent.some(m => m.type === 'installLocalDecision' && m.model === 'h2o-lightning-4b')), true);

    // 3. Stream download progress -> shows progress bar and percentage without flickering.
    await send({
      type: 'localDecision',
      decisionBackend: 'local',
      localDecision: baseLocalDecision({
        busy: true,
        progress: { stage: 'model', percent: 62, message: 'Downloading H2O-Lightning 4B · Recommended (1680 / 2710 MB)…' },
      }),
    });
    assert.equal(await card.locator('[data-role="decisionLocalProgress"]').isVisible(), true);
    assert.equal(await card.locator('[data-role="decisionLocalTag"]').textContent(), 'Installing…');

    // 4. Ready + Running state -> shows Test, Unload, Remove, and hides Install button.
    const installedModels = LOCAL_DECISION_MODELS.map((m) => ({
      id: m.id, label: m.label, sizeMb: m.sizeMb, ramGb: m.ramGb, vision: m.vision, license: m.license, description: m.description,
      installed: m.id === 'h2o-lightning-4b', visionInstalled: m.id === 'h2o-lightning-4b', bytes: m.id === 'h2o-lightning-4b' ? 3380_000_000 : 0,
    }));
    const readyLocal = baseLocalDecision({
      runtime: { installed: true, path: '/home/user/.cache/clanker-controller/local-decision/bin/llama-server', source: 'managed' },
      running: true,
      runningModel: 'h2o-lightning-4b',
      models: installedModels,
      ready: true,
    });
    await send(routingPayload('local', readyLocal));
    assert.equal(await card.locator('[data-role="decisionLocalTag"]').textContent(), 'Running');
    assert.equal(await card.locator('[data-role="decisionLocalInstall"]').isVisible(), false);
    assert.equal(await card.locator('[data-role="decisionLocalTest"]').isVisible(), true);
    assert.equal(await card.locator('[data-role="decisionLocalStop"]').isVisible(), true);
    assert.equal(await card.locator('[data-role="decisionLocalRemove"]').isVisible(), true);

    await card.screenshot({ path: path.join(outDir, `${theme}.png`) });
    assert.deepEqual(errors, [], `page errors in ${theme} theme`);
    await page.close();
  }
  console.log('local-decision-ui: dark and light passed');
} finally {
  await browser.close();
}
