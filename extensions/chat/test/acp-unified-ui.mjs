import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const require = createRequire(import.meta.url);
const { ACP_STARTER_PRESETS, resolveAcpIcon, resolveAcpPreset } = require('../lib/acp-presets.ts');
const { buildUnifiedProviderCatalog } = require('../lib/provider-catalog.ts');
const { formatAcpModelEntries } = require('../lib/acp-models.ts');
const { DEFAULT_UNAVAILABLE_REASON } = require('../lib/acp-quota.ts');

const outDir = path.resolve(process.env.ACP_UNIFIED_OUT || 'out/ui-review/acp-unified');
fs.mkdirSync(outDir, { recursive: true });

const opencodeSpec = { command: 'opencode', args: ['acp'], label: 'OpenCode' };
const opencodeModels = formatAcpModelEntries([
  { modelId: 'anthropic/claude-sonnet-4-5', name: 'Claude Sonnet 4.5', isDefault: true },
  { modelId: 'openai/gpt-5', name: 'GPT-5' },
  { modelId: 'google/gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
], { id: 'opencode', spec: opencodeSpec });

const baseBuiltins = [
  { id: 'claude', name: 'Claude Code', accountName: 'Claude Code', company: 'Anthropic', color: '#D97757', cli: 'claude' },
  { id: 'codex', name: 'Codex', accountName: 'Codex', company: 'OpenAI', color: '#6366f1', cli: 'codex' },
  { id: 'gemini', name: 'Antigravity', accountName: 'Gemini / Antigravity', company: 'Google', color: '#3186ff', cli: 'agy' },
  { id: 'copilot', name: 'GitHub Copilot', accountName: 'GitHub Copilot', company: 'GitHub', color: '#10b981', cli: 'copilot', optional: true },
  { id: 'grok', name: 'Grok', accountName: 'Grok Build', company: 'xAI', color: '#788496', cli: 'grok', optional: true },
];

const openCodeProvider = {
  id: 'opencode',
  name: 'OpenCode',
  accountName: 'OpenCode (ACP)',
  company: 'Anomaly',
  color: '#14b8a6',
  cli: 'opencode',
  icon: resolveAcpIcon('opencode', 'opencode'),
  isAcp: true,
};

const sampleCatalog = buildUnifiedProviderCatalog({
  builtins: baseBuiltins,
  acpAgents: { opencode: opencodeSpec },
  connections: {
    claude: { enabled: true, installed: true, auth: 'connected' },
    codex: { enabled: true, installed: true, auth: 'connected' },
    gemini: { enabled: false, installed: false, auth: 'missing' },
  },
  probeResults: {
    opencode: { ok: true, commandFound: true, agentInfo: { name: 'OpenCode', version: '0.9.0' }, latencyMs: 34 },
  },
  discoveredModels: opencodeModels,
  resolvePath: (cmd) => (['opencode', 'goose', 'kimi'].includes(cmd)
    ? { found: true, resolvedPath: `/usr/local/bin/${cmd}` }
    : { found: false, resolvedPath: null }),
});

const sampleAgents = [
  {
    id: 'opencode',
    label: 'OpenCode',
    vendor: 'Anomaly',
    command: 'opencode',
    args: ['acp'],
    argsText: 'acp',
    model: '',
    mode: '',
    color: '#14b8a6',
    icon: resolveAcpIcon('opencode', 'opencode'),
    installed: true,
    resolvedPath: '/usr/local/bin/opencode',
    installHint: resolveAcpPreset('opencode')?.installHint || '',
  },
];

const sampleQuotas = {
  claude: { remaining: 84, used: 16, windowLabel: '5h', windowMinutes: 300, resetsAt: Math.floor(Date.now() / 1000) + 7200 },
  codex: { remaining: 91, used: 9, windowLabel: '5h', windowMinutes: 300, resetsAt: Math.floor(Date.now() / 1000) + 9600 },
  opencode: {
    agent: 'opencode',
    isAcp: true,
    available: false,
    reason: DEFAULT_UNAVAILABLE_REASON,
    remaining: null,
    used: null,
    resetsAt: null,
    context: { used: 24000, size: 200000, percent: 12, updatedAt: Date.now() },
    sessionCost: { amount: 0.14, currency: 'USD', formatted: '$0.14', updatedAt: Date.now() },
    rateLimited: false,
    rateLimitDetail: null,
    rateLimitResetsAt: null,
  },
};

const applyLightTheme = (page) => page.evaluate(() => {
  document.body.classList.remove('vscode-dark');
  document.body.classList.add('vscode-light');
  document.documentElement.style.setProperty('--vscode-editor-background', '#f2f1ed');
  document.documentElement.style.setProperty('--vscode-sideBar-background', '#f2f1ed');
  document.documentElement.style.setProperty('--vscode-editor-foreground', '#1f1f1f');
  document.documentElement.style.setProperty('--vscode-foreground', '#1f1f1f');
  document.documentElement.style.setProperty('--vscode-descriptionForeground', '#666666');
});

const browser = await chromium.launch({ headless: true });
try {
  // 1. Settings -> Accounts: Unified Searchable Provider Catalog (Dark & Light)
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 880, height: 820 });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    if (theme === 'light') await applyLightTheme(page);

    await send({ type: 'openSettings', tab: 'accounts' });
    await send({
      type: 'acpAgents',
      agents: sampleAgents,
      presets: ACP_STARTER_PRESETS,
      catalog: sampleCatalog,
      providers: [...baseBuiltins, openCodeProvider],
      accentCss: `:root { --opencode-color: #14b8a6; } [data-agent='opencode'] { --agent: var(--opencode-color); }`,
    });
    await send({
      type: 'acpProbeResult',
      id: 'opencode',
      ok: true,
      commandFound: true,
      agentInfo: { name: 'OpenCode', version: '0.9.0' },
      latencyMs: 34,
    });
    await send({ type: 'quotas', quotas: sampleQuotas });
    await page.clock.runFor(160);

    const group = page.locator('[data-role="unifiedProvidersGroup"]');
    await group.waitFor({ state: 'visible' });
    await group.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));

    const audit = await group.evaluate((el) => {
      const rows = [...el.querySelectorAll('.cs-up-row')];
      const svgs = [...el.querySelectorAll('.cs-up-logo svg')];
      const zeroSized = svgs.filter((svg) => {
        const r = svg.getBoundingClientRect();
        return r.width < 10 || r.height < 10;
      }).length;
      const wrappedActions = [...el.querySelectorAll('.cs-up-row > .cs-actions')].filter((box) => {
        const btns = [...box.querySelectorAll('button')].map((b) => b.getBoundingClientRect());
        return btns.length > 1 && btns.some((b) => Math.abs(b.top - btns[0].top) > 4);
      }).length;
      const openRow = el.querySelector('.cs-up-row[data-provider-id="opencode"]');
      const openText = openRow?.textContent || '';
      const advOpen = Boolean(el.querySelector('[data-role="acpAdvancedDetails"]')?.open);
      return { rowCount: rows.length, svgCount: svgs.length, zeroSized, wrappedActions, openText, advOpen };
    });

    assert.ok(audit.rowCount >= 4, `expected >= 4 unified provider rows, got ${audit.rowCount}`);
    assert.equal(audit.zeroSized, 0, 'all unified provider SVG logos must have non-zero size');
    assert.equal(audit.wrappedActions, 0, 'action buttons in unified provider rows must stay on one line');
    assert.match(audit.openText, /OpenCode/);
    assert.match(audit.openText, /Connected v0\.9\.0/);
    assert.match(audit.openText, /3 models/);
    assert.match(audit.openText, /Quota unavailable/);
    assert.match(audit.openText, /\$0\.14/);
    assert.equal(audit.advOpen, false, 'raw transport/command details stay collapsed inside Advanced');

    await group.screenshot({
      path: path.join(outDir, `accounts-unified-${theme}.png`),
      animations: 'disabled',
    });

    // Verify search finds both built-ins and non-featured ACP presets
    await group.locator('[data-role="unifiedProviderSearch"]').fill('gitlab');
    await page.clock.runFor(60);
    assert.equal(await group.locator('.cs-up-row').count(), 1);
    assert.match(await group.locator('.cs-up-row').textContent(), /GitLab Duo/);

    await group.locator('[data-role="unifiedProviderSearch"]').fill('claude');
    await page.clock.runFor(60);
    assert.ok((await group.locator('.cs-up-row[data-provider-id="claude"]').count()) === 1, 'search finds built-in Claude Code too');

    assert.deepEqual(problems, []);
    await page.close();
  }

  // 2. Chat Model Picker + Active OpenCode Individual Model & Harness Attribution (Dark & Light)
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 680, height: 760 });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    if (theme === 'light') await applyLightTheme(page);

    const catalogModels = [
      { id: 'claude-sonnet-4-6', agent: 'claude', model: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', company: 'Anthropic', isDefault: true },
      { id: 'gpt-5-codex', agent: 'codex', model: 'gpt-5-codex', label: 'GPT-5 Codex', company: 'OpenAI', isDefault: true },
      ...opencodeModels,
    ];

    await send({
      type: 'modelCatalog',
      catalog: catalogModels,
      available: catalogModels,
      providers: [...baseBuiltins, openCodeProvider],
      accentCss: `:root { --opencode-color: #14b8a6; } [data-agent='opencode'] { --agent: var(--opencode-color); }`,
    });
    await send({ type: 'quotas', quotas: sampleQuotas });
    await send({
      type: 'chatLoaded',
      chat: {
        id: 'opencode-model-demo',
        modelId: 'acp:opencode/anthropic/claude-sonnet-4-5',
        messages: [
          { role: 'user', text: 'Summarize the ACP provider unification changes.' },
        ],
      },
      running: {
        agentId: 'opencode',
        modelLabel: 'Claude Sonnet 4.5',
        harness: 'OpenCode',
        startedAt: Date.now() - 2500,
      },
    });
    await send({
      type: 'routing',
      agentId: 'opencode',
      modelLabel: 'Claude Sonnet 4.5',
      harness: 'OpenCode',
    });
    await send({
      type: 'usage',
      agent: 'opencode',
      contextTokens: 24000,
      contextWindow: 200000,
      cost: { amount: 0.14, currency: 'USD' },
    });
    await send({
      type: 'delta',
      model: 'opencode',
      text: 'OpenCode is connected via ACP v1 with **Claude Sonnet 4.5**, **GPT-5**, and **Gemini 2.5 Pro** available directly in the model picker.',
    });
    await page.clock.runFor(200);

    // Open the chat model picker above the composer
    await page.locator('#modelPill').click();
    await page.clock.runFor(150);

    const pickerAudit = await page.evaluate(() => {
      const pill = document.getElementById('modelPill');
      const menu = document.getElementById('modelMenu');
      const ocOptions = [...(menu?.querySelectorAll('.model-option[data-agent="opencode"]') || [])];
      const ocGroupHead = ocOptions[0]?.closest('.model-group')?.querySelector('.model-group-head');
      const roleHeader = document.querySelector('.msg-role[data-agent="opencode"]');
      const pendingTok = document.querySelector('.pending-tokens')?.textContent || '';
      return {
        pillText: pill?.textContent?.trim() || '',
        pillTitle: pill?.title || '',
        ocCount: ocOptions.length,
        ocLabels: ocOptions.map((o) => o.querySelector('.model-option-label')?.textContent || ''),
        ocHints: ocOptions.map((o) => o.querySelector('.model-option-hint')?.textContent || ''),
        groupHeadText: ocGroupHead?.textContent || '',
        quotaTip: ocGroupHead?.querySelector('.model-group-quota')?.title || '',
        roleText: roleHeader?.textContent?.trim() || '',
        pendingTok,
      };
    });

    assert.equal(pickerAudit.ocCount, 3, 'all 3 individual OpenCode models appear in the chat model picker');
    assert.deepEqual(pickerAudit.ocLabels, ['Claude Sonnet 4.5', 'GPT-5', 'Gemini 2.5 Pro']);
    assert.ok(pickerAudit.ocHints.every((h) => /via OpenCode/.test(h)), 'every option attributes OpenCode as harness');
    assert.match(pickerAudit.pillText, /Claude Sonnet 4\.5/);
    assert.match(pickerAudit.pillText, /via OpenCode/);
    assert.match(pickerAudit.groupHeadText, /OpenCode/);
    assert.match(pickerAudit.groupHeadText, /ACP/);
    assert.match(pickerAudit.groupHeadText, /Quota unavailable · \$0\.14/);
    assert.match(pickerAudit.quotaTip, /Context: 24k \/ 200k \(12%\)/);
    assert.match(pickerAudit.roleText, /Claude Sonnet 4\.5/);
    assert.match(pickerAudit.roleText, /via OpenCode/);
    assert.match(pickerAudit.pendingTok, /24k \/ 200k Token Context · \$0\.14/);

    const cropBox = await page.evaluate(() => {
      const menu = document.getElementById('modelMenu');
      const pill = document.getElementById('modelPill');
      const role = document.querySelector('.msg-role[data-agent="opencode"]');
      const rects = [menu, pill, role].filter(Boolean).map((el) => el.getBoundingClientRect());
      const top = Math.max(0, Math.floor(Math.min(...rects.map((r) => r.top)) - 14));
      const bottom = Math.min(window.innerHeight, Math.ceil(Math.max(...rects.map((r) => r.bottom)) + 16));
      const left = Math.max(0, Math.floor(Math.min(...rects.map((r) => r.left)) - 18));
      const right = Math.min(window.innerWidth, Math.ceil(Math.max(...rects.map((r) => r.right)) + 24));
      return { x: left, y: top, width: Math.max(320, right - left), height: Math.max(240, bottom - top) };
    });

    await page.screenshot({
      path: path.join(outDir, `model-picker-opencode-${theme}.png`),
      clip: cropBox,
      animations: 'disabled',
    });

    assert.deepEqual(problems, []);
    await page.close();
  }

  // 3. First-run onboarding: OpenCode searchable & unlocks "Next: favorite models" without a built-in CLI
  {
    const { page, problems } = await openChat(browser, { width: 820, height: 760 });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    await send({
      type: 'cliConnections',
      setupNeeded: true,
      checking: false,
      providers: {
        claude: { enabled: false, installed: false, auth: 'missing' },
        codex: { enabled: false, installed: false, auth: 'missing' },
        gemini: { enabled: false, installed: false, auth: 'missing' },
      },
    });
    await page.clock.runFor(150);
    // Advance welcome -> style -> accounts step
    await page.locator('[data-role="setupDemoNext"]').click();
    await page.locator('[data-role="setupStyleNext"]').click();
    await send({
      type: 'acpAgents',
      agents: sampleAgents,
      presets: ACP_STARTER_PRESETS,
      catalog: sampleCatalog,
      providers: [...baseBuiltins, openCodeProvider],
    });
    await send({
      type: 'acpProbeResult',
      id: 'opencode',
      ok: true,
      commandFound: true,
      agentInfo: { name: 'OpenCode', version: '0.9.0' },
      latencyMs: 28,
    });
    await page.clock.runFor(100);
    const continueDisabled = await page.locator('[data-role="setupContinue"]').isDisabled();
    assert.equal(continueDisabled, false, 'verified OpenCode unlocks Next: favorite models in first-run onboarding');
    await page.locator('[data-role="setupAcpSearch"]').fill('opencode');
    await page.clock.runFor(50);
    assert.match(await page.locator('[data-role="setupAcpList"]').textContent(), /OpenCode/);
    assert.deepEqual(problems, []);
    await page.close();
  }

  console.log('acp-unified-ui ok');
} finally {
  await browser.close();
}
