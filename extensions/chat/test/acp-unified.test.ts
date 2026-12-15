'use strict';

// ACP-02, ACP-03 & ACP-04 unified provider catalog, individual ACP model discovery,
// harness attribution, session/set_model forwarding, and ACP usage/quota tests.
// Uses local mock Node scripts — never calls real external CLIs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const providers = require('../lib/providers/index.ts');
const {
  ACP_CATALOG,
  sanitizeAcpAgents,
  syncAcpProviders,
  listAcpAgentsForUi,
} = require('../lib/acp-presets.ts');
const {
  buildUnifiedProviderCatalog,
  searchUnifiedProviders,
  getProviderLifecycle,
  detectAcpAuthState,
  buildInstallTerminalCommand,
  getAcpAuthSpec,
} = require('../lib/provider-catalog.ts');
const {
  extractModelsFromAcpResult,
  parseOpenCodeModelsOutput,
  readOpenCodeLocalConfig,
  formatAcpModelEntries,
  discoverAcpAgentModels,
} = require('../lib/acp-models.ts');
const {
  DEFAULT_UNAVAILABLE_REASON,
  recordAcpUsage,
  recordAcpRateLimit,
  clearAcpTelemetry,
  readAcpQuota,
  readAllAcpQuotas,
  formatAcpQuotaTooltip,
  formatSessionCost,
} = require('../lib/acp-quota.ts');
const { probeAcpAgent } = require('../lib/acp-bridge.ts');
const { RustStreamEngine } = require('../lib/rust-engine.ts');
const { CliHub } = require('../lib/cli-tools.ts');
const { MODEL_CATALOG, AVAILABLE_MODELS, modelOption } = require('../lib/model-catalog.ts');
const { getQuotas } = require('../lib/quota-sources.ts');
const { shapeQuotas } = require('../lib/quota-bridge.ts');

/** Create an executable mock `opencode` CLI that supports both `opencode models` and `opencode acp`. */
function createMockOpenCodeBinary(dir, {
  modelsStdout = 'anthropic/claude-sonnet-4-5\nopenai/gpt-5\ngoogle/gemini-2.5-pro\n',
  acpModels = [
    { modelId: 'anthropic/claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
    { modelId: 'openai/gpt-5', name: 'GPT-5' },
  ],
  logFile = null,
} = {}) {
  const scriptPath = path.join(dir, process.platform === 'win32' ? 'opencode.cmd' : 'opencode');
  const jsPath = path.join(dir, 'opencode-mock.cjs');
  const scriptBody = `
'use strict';
const fs = require('node:fs');
const readline = require('node:readline');

const args = process.argv.slice(2);
const logFile = ${JSON.stringify(logFile)};
const record = (entry) => {
  if (!logFile) return;
  fs.appendFileSync(logFile, JSON.stringify(entry) + '\\n');
};

if (args[0] === 'models') {
  process.stdout.write(${JSON.stringify(modelsStdout)});
  process.exit(0);
}

if (args[0] === '--version') {
  process.stdout.write('opencode 0.9.0-mock\\n');
  process.exit(0);
}

const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let currentModel = ${JSON.stringify(acpModels[0]?.modelId || 'anthropic/claude-sonnet-4-5')};

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch { return; }
  record({ method: msg.method, params: msg.params });

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'OpenCode', version: '0.9.0' },
        agentCapabilities: { loadSession: true },
        authMethods: [{ id: 'opencode-auth', name: 'OpenCode Auth' }],
      },
    });
    return;
  }

  if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'oc-mock-session-1',
        models: {
          currentModelId: currentModel,
          availableModels: ${JSON.stringify(acpModels)},
        },
        configOptions: [
          {
            id: 'model',
            category: 'model',
            name: 'Model',
            currentValue: currentModel,
            options: ${JSON.stringify(acpModels.map((m) => ({ value: m.modelId, name: m.name })))},
          },
        ],
      },
    });
    return;
  }

  if (msg.method === 'session/set_model') {
    currentModel = msg.params?.modelId || currentModel;
    send({ jsonrpc: '2.0', id: msg.id, result: { modelId: currentModel } });
    return;
  }

  if (msg.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params?.sessionId || 'oc-mock-session-1',
        update: {
          sessionUpdate: 'usage_update',
          used: 18400,
          size: 200000,
          cost: { amount: 0.042, currency: 'USD' },
        },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params?.sessionId || 'oc-mock-session-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Reply from ' + currentModel },
        },
      },
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    return;
  }

  if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
`;
  fs.writeFileSync(jsPath, scriptBody, 'utf8');
  if (process.platform === 'win32') {
    fs.writeFileSync(scriptPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, 'utf8');
  } else {
    fs.writeFileSync(scriptPath, `#!/usr/bin/env bash\nexec "${process.execPath}" "${jsPath}" "$@"\n`, { mode: 0o755 });
  }
  return { binPath: scriptPath, jsPath };
}

function makeMemoryHub() {
  let favs = [];
  let cached = [];
  const messages = [];
  const hub = new CliHub({
    accounts: { enabledAgents: () => providers.ids(), isEnabled: () => true },
    store: { get: () => favs, set: (v) => { favs = v; } },
    promptStore: { get: () => ({}), set: () => {} },
    settingsStore: { get: () => ({}), set: () => {} },
    cacheStore: { get: () => cached, set: (v) => { cached = v; } },
    seenProvidersStore: { get: () => [], set: () => {} },
    broadcast: (msg) => messages.push(msg),
    discover: async () => [],
  });
  return { hub, getFavs: () => favs, messages };
}

test('ACP-02: unified searchable catalog combines built-ins, flagship OpenCode, all 32 ACP presets, and preserves custom acpAgents', () => {
  const builtins = providers.displayList().filter((p) => !p.isAcp);
  assert.ok(builtins.length >= 5, 'includes built-in CLIs');

  const existingAcp = sanitizeAcpAgents({
    opencode: { command: 'opencode', args: ['acp'], label: 'OpenCode' },
    'my-internal-agent': { command: '/opt/corp/agent', args: ['--acp'], label: 'Corp Agent', env: { CORP_TOKEN: 'secret' } },
  });

  const catalog = buildUnifiedProviderCatalog({
    builtins,
    acpAgents: existingAcp,
    connections: {
      claude: { enabled: true, installed: true, auth: 'connected' },
      codex: { enabled: false, installed: true, auth: 'signin' },
    },
    probeResults: {
      opencode: { ok: true, agentInfo: { name: 'OpenCode', version: '0.9.0' } },
    },
    discoveredModels: [
      { id: 'acp:opencode/anthropic/claude-sonnet-4-5', agent: 'opencode' },
      { id: 'acp:opencode/openai/gpt-5', agent: 'opencode' },
    ],
    resolvePath: (cmd) => (cmd === 'opencode' || cmd === '/opt/corp/agent'
      ? { found: true, resolvedPath: `/mock/bin/${path.basename(cmd)}` }
      : { found: false, resolvedPath: null }),
  });

  // 5 built-ins + 32 ACP presets + 1 custom user entry = 38 total
  assert.equal(catalog.length, builtins.length + ACP_CATALOG.length + 1);

  const opencode = catalog.find((e) => e.id === 'opencode');
  assert.ok(opencode);
  assert.equal(opencode.kind, 'acp');
  assert.equal(opencode.flagship, true);
  assert.equal(opencode.configured, true);
  assert.equal(opencode.installed, true);
  assert.equal(opencode.verified, true);
  assert.equal(opencode.modelCount, 2);
  assert.equal(opencode.lifecycle.install, 'done');
  assert.equal(opencode.lifecycle.verify, 'done');
  assert.equal(opencode.lifecycle.chooseModel, 'done');
  assert.ok(opencode.icon.includes('<svg'));
  assert.deepEqual(opencode.authCommand, ['auth', 'login']);

  const custom = catalog.find((e) => e.id === 'my-internal-agent');
  assert.ok(custom, 'existing custom aiChatPanel.acpAgents entry carried forward');
  assert.equal(custom.name, 'Corp Agent');
  assert.deepEqual(custom.advanced.envKeys, ['CORP_TOKEN']);
  assert.equal(custom.advanced.command, '/opt/corp/agent');

  // Search tests
  const openHits = searchUnifiedProviders(catalog, 'opencode');
  assert.equal(openHits[0].id, 'opencode');

  const multiHits = searchUnifiedProviders(catalog, 'moonshot kimi');
  assert.equal(multiHits.length, 1);
  assert.equal(multiHits[0].id, 'kimi');

  const builtinHits = searchUnifiedProviders(catalog, 'claude', { kind: 'builtin' });
  assert.equal(builtinHits.length, 1);
  assert.equal(builtinHits[0].id, 'claude');

  const configuredHits = searchUnifiedProviders(catalog, '', { configuredOnly: true });
  assert.ok(configuredHits.some((e) => e.id === 'claude'));
  assert.ok(configuredHits.some((e) => e.id === 'opencode'));
  assert.ok(configuredHits.some((e) => e.id === 'my-internal-agent'));

  // Lifecycle & install plan checks
  const missingLifecycle = getProviderLifecycle({
    kind: 'acp', configured: false, installed: false, verified: false, authState: 'missing', modelCount: 0, hasAuthCommand: true,
  });
  assert.equal(missingLifecycle.nextAction, 'install');

  const installPlanLinux = buildInstallTerminalCommand(opencode, 'linux');
  assert.match(installPlanLinux.command || '', /opencode\.ai\/install/);
  const installPlanWin = buildInstallTerminalCommand(opencode, 'win32');
  assert.equal(installPlanWin.command, 'npm install -g opencode-ai');
  assert.ok(getAcpAuthSpec('opencode')?.args.includes('login'));
});

test('ACP-02: detectAcpAuthState detects OpenCode auth.json and env vars without exposing secret values', () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-auth-'));
  try {
    const authDir = path.join(tmpHome, '.local', 'share', 'opencode');
    fs.mkdirSync(authDir, { recursive: true });
    fs.writeFileSync(path.join(authDir, 'auth.json'), JSON.stringify({
      anthropic: { type: 'api', key: 'sk-ant-super-secret-value' },
    }));

    const fromFile = detectAcpAuthState('opencode', null, { home: tmpHome, env: {} });
    assert.equal(fromFile.configured, true);
    assert.equal(fromFile.source, 'auth-file');
    assert.deepEqual(fromFile.providers, ['anthropic']);
    assert.ok(!JSON.stringify(fromFile).includes('super-secret'), 'secret value must never appear in auth state');

    const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-auth-empty-'));
    try {
      const fromEnv = detectAcpAuthState('opencode', null, { home: emptyHome, env: { OPENAI_API_KEY: 'sk-test-secret' } });
      assert.equal(fromEnv.configured, true);
      assert.equal(fromEnv.source, 'env');
      assert.deepEqual(fromEnv.providers, ['OPENAI_API_KEY']);
      assert.ok(!JSON.stringify(fromEnv).includes('sk-test-secret'));

      const none = detectAcpAuthState('opencode', null, { home: emptyHome, env: {} });
      assert.equal(none.configured, false);
      assert.equal(none.source, 'none');
    } finally {
      try { fs.rmSync(emptyHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {}
    }
  } finally {
    try { fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {}
  }
});

test('ACP-02 + ACP-03: fresh OpenCode detect -> probe -> model discovery -> sync -> session/set_model forwarding', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-e2e-'));
  const logFile = path.join(tmpDir, 'rpc-log.jsonl');
  t.after(() => {
    syncAcpProviders({}, providers);
    clearAcpTelemetry();
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {}
  });

  const { binPath } = createMockOpenCodeBinary(tmpDir, {
    modelsStdout: [
      'anthropic/claude-sonnet-4-5',
      'openai/gpt-5',
      'google/gemini-2.5-pro',
    ].join('\n') + '\n',
    acpModels: [
      { modelId: 'anthropic/claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
      { modelId: 'openai/gpt-5', name: 'GPT-5' },
      { modelId: 'google/gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
    ],
    logFile,
  });

  const spec = { command: binPath, args: ['acp'], label: 'OpenCode' };
  const acpAgents = { opencode: spec };

  // 1. Detect on PATH / resolved path
  const uiList = listAcpAgentsForUi(acpAgents);
  assert.equal(uiList.length, 1);
  assert.equal(uiList[0].installed, true);
  assert.equal(uiList[0].resolvedPath, binPath);

  // 2. Verify live ACP handshake
  const probe = await probeAcpAgent({ id: 'opencode', command: binPath, args: ['acp'], cwd: tmpDir });
  assert.equal(probe.ok, true);
  assert.equal(probe.agentInfo?.name, 'OpenCode');
  assert.equal(probe.agentInfo?.version, '0.9.0');

  // 3. Discover individual OpenCode models (zero-prompt CLI path)
  const discovered = await discoverAcpAgentModels({
    id: 'opencode',
    spec,
    cwd: tmpDir,
    home: tmpDir,
    probeResult: probe,
  });
  assert.equal(discovered.source, 'opencode-cli');
  assert.equal(discovered.discoveredCount, 3);
  assert.deepEqual(
    discovered.models.map((m) => m.model),
    ['anthropic/claude-sonnet-4-5', 'openai/gpt-5', 'google/gemini-2.5-pro']
  );
  assert.ok(discovered.models.every((m) => m.harness === 'OpenCode' && m.harnessId === 'opencode' && m.isAcp === true));
  assert.equal(discovered.models[0].id, 'acp:opencode/anthropic/claude-sonnet-4-5');
  assert.equal(discovered.models[0].label, 'Claude Sonnet 4.5');
  assert.equal(discovered.models[0].company, 'Anthropic');
  assert.match(discovered.models[0].hint, /via OpenCode/);
  assert.equal(discovered.models[1].label, 'GPT-5');
  assert.equal(discovered.models[1].company, 'OpenAI');

  // 4. Sync into provider registry and CliHub / MODEL_CATALOG
  const synced = syncAcpProviders(acpAgents, providers, { opencode: discovered.models });
  const { hub } = makeMemoryHub();
  hub.syncAcpModels(synced.models);

  const selected = modelOption('acp:opencode/openai/gpt-5');
  assert.ok(selected, 'individual OpenCode model is addressable in MODEL_CATALOG');
  assert.equal(selected.agent, 'opencode');
  assert.equal(selected.model, 'openai/gpt-5');
  assert.equal(selected.label, 'GPT-5');
  assert.equal(selected.harness, 'OpenCode');
  assert.ok(MODEL_CATALOG.some((m) => m.id === 'acp:opencode/openai/gpt-5'));
  assert.ok(AVAILABLE_MODELS.some((m) => m.id === 'acp:opencode/google/gemini-2.5-pro'));

  // 5. Run a turn selecting `openai/gpt-5` and verify `session/set_model` receives `openai/gpt-5`
  const engine = new RustStreamEngine({ cwd: tmpDir, acpAgents });
  const events = [];
  const done = new Promise((resolve) => {
    engine.on('event', (ev) => {
      events.push(ev);
      if (ev.type === 'turn_complete') resolve();
    });
  });

  engine.start({
    agent: 'opencode',
    model: selected.model,
    prompt: 'Hello OpenCode',
  });
  await done;
  engine.dispose();

  const text = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
  assert.equal(text, 'Reply from openai/gpt-5');

  const rpcLog = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const setModelCall = rpcLog.find((r) => r.method === 'session/set_model');
  assert.ok(setModelCall, 'selecting individual OpenCode model forwards model to ACP session/set_model');
  assert.equal(setModelCall.params?.modelId, 'openai/gpt-5');

  // Verify usage_update emitted context + cost
  const usageEvent = events.find((e) => e.type === 'usage');
  assert.equal(usageEvent?.contextTokens, 18400);
  assert.equal(usageEvent?.contextWindow, 200000);
  assert.deepEqual(usageEvent?.cost, { amount: 0.042, currency: 'USD' });

  // 6. Refresh after sign-in / config change updates catalog cleanly
  const refreshed = formatAcpModelEntries([
    { modelId: 'anthropic/claude-opus-4-6', name: 'Claude Opus 4.6', isDefault: true },
    { modelId: 'openai/gpt-5', name: 'GPT-5' },
  ], { id: 'opencode', spec });
  hub.syncAcpModels(refreshed);
  assert.ok(AVAILABLE_MODELS.some((m) => m.id === 'acp:opencode/anthropic/claude-opus-4-6'));
  assert.ok(!AVAILABLE_MODELS.some((m) => m.id === 'acp:opencode/google/gemini-2.5-pro'), 'removed models drop on refresh');
});

test('ACP-03: parses ACP configOptions (flat + grouped), models.availableModels, opencode models formats, and opencode.json', () => {
  // Grouped configOptions + currentValue
  const fromConfig = extractModelsFromAcpResult({
    configOptions: [
      {
        id: 'mode',
        category: 'mode',
        currentValue: 'code',
        options: [{ value: 'code', name: 'Code' }],
      },
      {
        id: 'model',
        category: 'model',
        currentValue: 'openai/gpt-5',
        options: [
          {
            group: 'Anthropic',
            name: 'Anthropic',
            options: [{ value: 'anthropic/claude-sonnet-4-5', name: 'Claude Sonnet 4.5' }],
          },
          {
            group: 'OpenAI',
            name: 'OpenAI',
            options: [{ value: 'openai/gpt-5', name: 'GPT-5', description: 'Flagship reasoning' }],
          },
        ],
      },
    ],
  });
  assert.equal(fromConfig.currentModelId, 'openai/gpt-5');
  assert.equal(fromConfig.models.length, 2);
  assert.equal(fromConfig.models.find((m) => m.modelId === 'openai/gpt-5')?.isDefault, true);

  // Plain + ANSI + verbose `opencode models` output
  const parsedCli = parseOpenCodeModelsOutput([
    '\x1b[32manthropic/claude-sonnet-4-5\x1b[0m',
    '{',
    '  "id": "claude-sonnet-4-5",',
    '  "name": "Claude Sonnet 4.5"',
    '}',
    'openai/gpt-5.1-codex',
    'INFO ignored status line',
  ].join('\n'));
  assert.equal(parsedCli.length, 2);
  assert.equal(parsedCli[0].modelId, 'anthropic/claude-sonnet-4-5');
  assert.equal(parsedCli[0].name, 'Claude Sonnet 4.5');
  assert.equal(parsedCli[1].modelId, 'openai/gpt-5.1-codex');

  // Local `opencode.jsonc` with comments + enabled/disabled providers
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-cfg-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'opencode.jsonc'), `{
      // default model
      "model": "anthropic/claude-sonnet-4-5",
      "enabled_providers": ["anthropic", "openai"],
      "disabled_providers": ["xai"],
      "provider": {
        "anthropic": { "models": { "claude-sonnet-4-5": { "name": "Claude Sonnet 4.5" } } }
      },
    }`);
    const cfg = readOpenCodeLocalConfig({ home: tmpDir, cwd: tmpDir, env: { XDG_CONFIG_HOME: tmpDir } });
    assert.equal(cfg.defaultModel, 'anthropic/claude-sonnet-4-5');
    assert.deepEqual(cfg.enabledProviders, ['anthropic', 'openai']);
    assert.deepEqual(cfg.disabledProviders, ['xai']);
    assert.equal(cfg.models[0].modelId, 'anthropic/claude-sonnet-4-5');
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {}
  }
});

test('ACP-04: quota ring when reported vs honest Quota unavailable fallback with context, session cost, and rate-limit status', async (t) => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-quota-'));
  t.after(() => {
    clearAcpTelemetry();
    syncAcpProviders({}, providers);
    try { fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch {}
  });

  const now = Date.now();
  // 1. No quota reported -> honest unavailable state + live context & cost
  recordAcpUsage('opencode', {
    contextTokens: 24000,
    contextWindow: 200000,
    cost: { amount: 0.14, currency: 'USD' },
  }, { model: 'anthropic/claude-sonnet-4-5', nowMs: now });

  const unavail = readAcpQuota('opencode', { home: tmpHome, env: {}, nowMs: now });
  assert.equal(unavail.available, false);
  assert.equal(unavail.reason, DEFAULT_UNAVAILABLE_REASON);
  assert.equal(unavail.remaining, null);
  assert.equal(unavail.context?.used, 24000);
  assert.equal(unavail.context?.size, 200000);
  assert.equal(unavail.context?.percent, 12);
  assert.equal(unavail.sessionCost?.formatted, '$0.14');
  assert.equal(unavail.rateLimited, false);

  const unavailTip = formatAcpQuotaTooltip('OpenCode', unavail);
  assert.match(unavailTip, /Quota unavailable/);
  assert.match(unavailTip, /Context: 24k \/ 200k \(12%\)/);
  assert.match(unavailTip, /Session cost: \$0\.14/);

  // 2. Rate-limited while quota unavailable
  recordAcpRateLimit('opencode', 'HTTP 429 Too Many Requests', { retryAfterMs: 60_000, nowMs: now });
  const limited = readAcpQuota('opencode', { home: tmpHome, env: {}, nowMs: now + 10_000 });
  assert.equal(limited.available, false);
  assert.equal(limited.rateLimited, true);
  assert.match(limited.rateLimitDetail || '', /429/);
  assert.match(formatAcpQuotaTooltip('OpenCode', limited), /Rate limited:/);

  // 3. Quota IS reported (e.g. OpenCode local quota.json or ACP quota metadata)
  clearAcpTelemetry('opencode');
  recordAcpUsage('opencode', {
    contextTokens: 50000,
    contextWindow: 200000,
    cost: { amount: 0.0045, currency: 'USD' },
  }, { nowMs: now });
  const quotaDir = path.join(tmpHome, '.local', 'share', 'opencode');
  fs.mkdirSync(quotaDir, { recursive: true });
  const resetsAt = Math.floor((now + 2 * 3600_000) / 1000);
  fs.writeFileSync(path.join(quotaDir, 'quota.json'), JSON.stringify({
    remainingPercent: 72,
    resetsAt,
    windowMinutes: 300,
    plan: 'OpenCode Pro',
  }));

  const reported = readAcpQuota('opencode', { home: tmpHome, env: {}, nowMs: now });
  assert.equal(reported.available, true);
  assert.equal(reported.remaining, 72);
  assert.equal(reported.used, 28);
  assert.equal(reported.windowLabel, '5h');
  assert.equal(reported.resetsAt, resetsAt);
  assert.equal(reported.sessionCost?.formatted, '$0.0045');
  assert.match(formatAcpQuotaTooltip('OpenCode', reported), /72% remaining \(5h\)/);

  // 4. Integration with quota-sources.js & quota-bridge.js
  syncAcpProviders({ opencode: { command: 'opencode', args: ['acp'] } }, providers);
  const rawQuotas = await getQuotas({
    readGemini: async () => null,
    readAcp: async (ids) => readAllAcpQuotas(ids, { home: tmpHome, env: {}, nowMs: now }),
  });
  assert.ok(rawQuotas.acp?.opencode);
  const shaped = shapeQuotas(rawQuotas);
  assert.equal(shaped.opencode?.isAcp, true);
  assert.equal(shaped.opencode?.available, true);
  assert.equal(shaped.opencode?.remaining, 72);
  assert.equal(shaped.opencode?.context?.percent, 25);
  assert.equal(shaped.opencode?.sessionCost?.formatted, '$0.0045');

  // Verify unavailable ACP quota passes cleanly through shapeQuotas without faking a percentage
  const shapedUnavail = shapeQuotas({
    acp: {
      goose: {
        agent: 'goose',
        isAcp: true,
        available: false,
        reason: DEFAULT_UNAVAILABLE_REASON,
        remaining: null,
        used: null,
        resetsAt: null,
        context: { used: 8000, size: 128000, percent: 6, updatedAt: Date.now() },
        sessionCost: { amount: 0.02, currency: 'USD', formatted: '$0.02', updatedAt: Date.now() },
        rateLimited: false,
        rateLimitDetail: null,
        rateLimitResetsAt: null,
      },
    },
  });
  assert.equal(shapedUnavail.goose?.available, false);
  assert.equal(shapedUnavail.goose?.remaining, null);
  assert.equal(shapedUnavail.goose?.reason, DEFAULT_UNAVAILABLE_REASON);
  assert.equal(shapedUnavail.goose?.sessionCost?.formatted, '$0.02');
  assert.equal(formatSessionCost({ amount: 1.5, currency: 'EUR' }), '€1.50');
});
