import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const require = createRequire(import.meta.url);
const { ACP_STARTER_PRESETS, resolveAcpIcon, resolveAcpPreset } = require('../lib/acp-presets.js');
const { mapSessionUpdateEvents } = require('../lib/acp-bridge.js');
const { formatAcpPlanAsTodo } = require('../lib/acp-tools.js');

const outDir = path.resolve(process.env.ACP_UI_OUT || 'out/ui-acp');
fs.mkdirSync(outDir, { recursive: true });

const sampleAgents = [
  { id: 'opencode', command: 'opencode', args: ['acp'], model: 'claude-sonnet-4-6', mode: 'code', installed: true },
  { id: 'goose', command: 'goose', args: ['acp'], installed: true },
  { id: 'mistral-vibe', command: 'vibe-acp', args: [], installed: false },
  { id: 'kiro', command: 'kiro-cli', args: ['acp'], installed: false },
].map((entry) => {
  const preset = resolveAcpPreset(entry.id);
  return {
    id: entry.id,
    label: preset?.label || entry.id,
    vendor: preset?.vendor || 'ACP',
    command: entry.command,
    args: entry.args,
    argsText: entry.args.join(' '),
    model: entry.model || '',
    mode: entry.mode || '',
    color: preset?.color || '#14b8a6',
    icon: resolveAcpIcon(entry.id, entry.command),
    installed: entry.installed,
    installHint: preset?.installHint || '',
  };
});

const browser = await chromium.launch({ headless: true });
try {
  // 1. Settings > Models > ACP v1 Agents (dark + light)
  for (const theme of ['dark', 'light']) {
    const { page, problems } = await openChat(browser, { width: 820, height: 760 });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    if (theme === 'light') {
      await page.evaluate(() => {
        document.body.classList.remove('vscode-dark');
        document.body.classList.add('vscode-light');
        document.documentElement.style.setProperty('--vscode-editor-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-sideBar-background', '#f2f1ed');
        document.documentElement.style.setProperty('--vscode-editor-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-foreground', '#1f1f1f');
        document.documentElement.style.setProperty('--vscode-descriptionForeground', '#666666');
      });
    }

    await send({ type: 'openSettings', tab: 'models' });
    await send({ type: 'acpAgents', agents: sampleAgents, presets: ACP_STARTER_PRESETS });
    await send({
      type: 'acpProbeResult',
      id: 'opencode',
      ok: true,
      commandFound: true,
      agentInfo: { name: 'OpenCode', version: '0.4.2' },
      latencyMs: 38,
    });
    await page.clock.runFor(150);

    const group = page.locator('[data-role="acpAgentsGroup"]');
    await group.waitFor({ state: 'visible' });
    await group.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));

    const chipAudit = await group.evaluate((el) => {
      const chips = [...el.querySelectorAll('.cs-acp-presets:not(.is-more) .cs-acp-chip:not(.is-more-toggle)')];
      const logos = [...el.querySelectorAll('.cs-acp-list .cs-acp-logo svg')];
      const svgs = [...el.querySelectorAll('.cs-acp-chip-icon svg, .cs-acp-logo svg')];
      const zeroSized = svgs.filter((svg) => {
        const r = svg.getBoundingClientRect();
        return r.width < 10 || r.height < 10;
      }).length;
      const probeOk = el.querySelector('[data-acp-id="opencode"] .cs-acp-state.is-ok')?.textContent || '';
      const wrappedActions = [...el.querySelectorAll('.cs-acp-item > .cs-actions')].filter((box) => {
        const btns = [...box.querySelectorAll('button')].map((b) => b.getBoundingClientRect());
        return btns.length > 1 && btns.some((b) => Math.abs(b.top - btns[0].top) > 4);
      }).length;
      return {
        chipCount: chips.length,
        logoCount: logos.length,
        svgCount: svgs.length,
        zeroSized,
        wrappedActions,
        probeOk,
      };
    });
    assert.ok(chipAudit.chipCount >= 8, `expected >= 8 featured preset chips, got ${chipAudit.chipCount}`);
    assert.equal(chipAudit.logoCount, sampleAgents.length, 'each configured agent row renders its SVG logo');
    assert.equal(chipAudit.zeroSized, 0, 'all rendered ACP SVGs must have non-zero size');
    assert.equal(chipAudit.wrappedActions, 0, 'action buttons in configured ACP rows must stay on one line');
    assert.match(chipAudit.probeOk, /Connected · v0\.4\.2 · 38ms/);

    if (theme === 'dark') {
      await group.screenshot({ path: path.join(outDir, 'acp-settings-dark.png'), animations: 'disabled' });
    } else {
      await group.screenshot({ path: path.join(outDir, 'acp-settings-light.png'), animations: 'disabled' });
    }

    // Open "+ N more" catalog and verify search filter + all 32 SVGs render cleanly.
    const moreBtn = group.locator('[data-role="acpMoreToggle"]');
    await moreBtn.click();
    await page.clock.runFor(100);
    const catalogAudit = await group.evaluate((el) => {
      const moreChips = [...el.querySelectorAll('[data-role="acpMorePresets"] .cs-acp-chip')];
      const bad = moreChips.filter((c) => {
        const svg = c.querySelector('svg');
        if (!svg) return true;
        const r = svg.getBoundingClientRect();
        return r.width < 10 || r.height < 10;
      }).length;
      return { moreCount: moreChips.length, bad };
    });
    assert.ok(catalogAudit.moreCount >= 20, `expected >= 20 expandable ACP registry agents, got ${catalogAudit.moreCount}`);
    assert.equal(catalogAudit.bad, 0, 'every expandable catalog preset must render a crisp SVG icon');

    await group.locator('[data-role="acpSearch"]').fill('gitlab');
    await page.clock.runFor(50);
    assert.equal(await group.locator('[data-role="acpMorePresets"] .cs-acp-chip').count(), 1);
    assert.match(await group.locator('[data-role="acpMorePresets"] .cs-acp-chip').textContent(), /GitLab Duo/);

    // Verify Test button posts testAcpAgent.
    await group.locator('[data-acp-id="goose"] button', { hasText: 'Test' }).click();
    const sentProbe = await page.evaluate(() => window.sent.findLast((m) => m.type === 'testAcpAgent'));
    assert.equal(sentProbe?.id, 'goose');
    assert.equal(sentProbe?.command, 'goose');

    assert.deepEqual(problems, []);
    await page.close();
  }

  // 2. Chat Transcript: Real ACP wire events -> rendered Clanker tool cards + plan checklist + brand icon
  {
    const { page, problems } = await openChat(browser, { width: 640, height: 900 });
    const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
    const providers = [
      { id: 'opencode', name: 'OpenCode', company: 'Anomaly', color: '#14b8a6', cli: 'opencode', icon: resolveAcpIcon('opencode', 'opencode'), isAcp: true },
    ];
    await send({
      type: 'acpAgents',
      agents: sampleAgents,
      presets: ACP_STARTER_PRESETS,
      providers,
      accentCss: `:root { --opencode-color: #14b8a6; } [data-agent='opencode'] { --agent: var(--opencode-color); }`,
    });
    await send({
      type: 'chatLoaded',
      chat: { id: 'acp-tools-demo', modelId: 'acp:opencode', messages: [{ role: 'user', text: 'Audit drivers.rs across our ACP tools.' }] },
      running: { agentId: 'opencode', startedAt: Date.now() - 3000 },
    });
    await send({ type: 'detailLevel', level: 4 });
    await send({ type: 'routing', agentId: 'opencode', label: 'OpenCode' });

    const wireUpdates = [
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't-shell',
        kind: 'execute',
        status: 'completed',
        title: 'Run ACP unit tests',
        _meta: { toolName: 'developer__shell' },
        rawInput: { command: 'node --test extensions/chat/test/acp-bridge.test.js' },
        rawOutput: { stdout: '✔ 14 passed (0 failed)', exitCode: 0 },
      },
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't-edit',
        kind: 'edit',
        status: 'in_progress',
        title: 'Update ACP driver',
        _meta: { toolName: 'StrReplaceFile' },
        locations: [{ path: '/repo/core/clanker-stream/src/acp/mod.rs', line: 42 }],
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 't-edit',
        status: 'completed',
        content: [{ type: 'diff', path: '/repo/core/clanker-stream/src/acp/mod.rs', oldText: 'const V: u64 = 0;\n', newText: 'const V: u64 = 1;\nconst MODE: bool = true;\n' }],
      },
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't-move',
        kind: 'move',
        status: 'completed',
        rawInput: { old_path: 'lib/acp-tools.js', new_path: 'media/acp-tools.js' },
        rawOutput: 'Moved lib/acp-tools.js -> media/acp-tools.js',
      },
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't-delete',
        kind: 'delete',
        status: 'completed',
        rawInput: { path: 'tmp/stale-cache.json' },
        rawOutput: 'Removed tmp/stale-cache.json',
      },
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't-lsp',
        kind: 'other',
        status: 'completed',
        _meta: { toolName: 'get_diagnostics' },
        rawInput: { path: 'extensions/chat/lib/acp-bridge.js' },
        rawOutput: '0 errors, 0 warnings',
      },
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't-mem',
        kind: 'other',
        status: 'completed',
        _meta: { toolName: 'memory__remember' },
        rawInput: { query: 'ACP uses JSON-RPC 2.0 over stdio' },
        rawOutput: 'Saved memory note.',
      },
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't-web',
        kind: 'fetch',
        status: 'completed',
        _meta: { toolName: 'SearchWeb' },
        rawInput: { query: 'agent client protocol registry v1' },
        rawOutput: '1. Agent Client Protocol Registry — https://agentclientprotocol.com',
      },
    ];

    for (const update of wireUpdates) {
      const events = mapSessionUpdateEvents({ update }, { agent: 'opencode', cwd: '/repo' });
      for (const ev of events) await send(ev);
    }

    // Also render an ACP plan as Clanker's interactive checklist card.
    const todo = formatAcpPlanAsTodo([
      { content: 'Pull real SVG brand marks from ACP Registry', status: 'completed' },
      { content: 'Wire fs/* and terminal/* client capabilities', status: 'in_progress' },
      { content: 'Verify rendered tool cards in Playwright', status: 'pending' },
    ]);
    await send({
      type: 'tool_start',
      toolId: 'acp-plan-1',
      name: 'update_steps',
      command: todo.label,
      output: todo.text,
      done: false,
      agent: 'opencode',
    });
    await page.clock.runFor(250);

    const rendered = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.tool-card')];
      return cards.map((card) => ({
        id: card.dataset.toolId,
        classes: [...card.classList].filter((c) => c.startsWith('tool-')),
        name: card.querySelector('.tool-name')?.textContent || '',
        meta: card.querySelector('.diff-stat')?.textContent || card.querySelector('.tool-meta')?.textContent || '',
        hasDiff: card.dataset.diff === '1',
      }));
    });

    const byId = Object.fromEntries(rendered.map((r) => [r.id, r]));
    assert.ok(byId['t-shell'].classes.includes('tool-shell') && byId['t-shell'].name === 'Run');
    assert.ok(byId['t-edit'].classes.includes('tool-edit') && byId['t-edit'].hasDiff && byId['t-edit'].meta.includes('+2'));
    assert.ok(byId['t-move'].classes.includes('tool-move') && byId['t-move'].name === 'Move');
    assert.ok(byId['t-delete'].classes.includes('tool-delete') && byId['t-delete'].name === 'Delete');
    assert.ok(byId['t-lsp'].classes.includes('tool-lsp') && byId['t-lsp'].name === 'Diagnostics');
    assert.ok(byId['t-mem'].classes.includes('tool-memory') && byId['t-mem'].name === 'Memory');
    assert.ok(byId['t-web'].classes.includes('tool-web') && byId['t-web'].name === 'Web Search');
    assert.ok(byId['acp-plan-1'].classes.includes('tool-todo'), 'ACP plan renders as interactive todo checklist');

    const shotBox = await page.evaluate(() => {
      document.querySelectorAll('.turn .work-summary').forEach((d) => { d.open = true; });
      const transcript = document.getElementById('transcript');
      if (transcript) transcript.scrollTop = transcript.scrollHeight;
      const turn = document.querySelector('.turn:last-child');
      const role = turn?.querySelector('.msg-role');
      const first = role || turn?.querySelector('.work-summary, .tool-card');
      const last = turn?.querySelector('.msg-pending') || turn?.querySelector('.tool-card:last-of-type');
      const tr = turn.getBoundingClientRect();
      const r1 = first.getBoundingClientRect();
      const r2 = last.getBoundingClientRect();
      return {
        x: Math.max(0, Math.floor(tr.left - 8)),
        y: Math.max(0, Math.floor(r1.top - 10)),
        width: Math.min(620, Math.ceil(tr.width + 16)),
        height: Math.min(860, Math.ceil(r2.bottom - r1.top + 18)),
      };
    });
    await page.screenshot({ path: path.join(outDir, 'acp-chat-tools.png'), clip: shotBox, animations: 'disabled' });

    assert.deepEqual(problems, []);
    await page.close();
  }

  console.log('acp-ui ok');
} finally {
  await browser.close();
}
