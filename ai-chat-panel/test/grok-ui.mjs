import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { openChat } from './ui-tester/boot.mjs';

const require = createRequire(import.meta.url);
const { normalizeEvents } = require('../lib/stream-engine.js');
const grok = require('../lib/providers/grok.js');

const send = (page, data) => page.evaluate((payload) => window.dispatchEvent(new MessageEvent('message', { data: payload })), data);

// Real wire shapes captured from `grok -p --output-format streaming-json -m grok-4.7`
const SAMPLE_STREAM = [
  { type: 'available_commands', tools: ['run_terminal_command', 'read_file', 'search_replace'] },
  { type: 'thought', data: 'Let me read cli-telemetry.js, run echo grok-ok, and update the test file.' },
  { type: 'tool_call', toolCallId: 'g1', title: 'read_file', kind: 'read', status: 'pending', toolName: 'read_file', rawInput: { target_file: 'ai-chat-panel/lib/cli-telemetry.js' } },
  { type: 'tool_call_update', toolCallId: 'g1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: "1→'use strict';\n2→// 24 lines" } }] },
  { type: 'tool_call', toolCallId: 'g2', title: 'run_terminal_command', kind: 'execute', status: 'pending', toolName: 'run_terminal_command', rawInput: { command: 'echo grok-ok', description: 'Print grok-ok' } },
  { type: 'tool_call_update', toolCallId: 'g2', status: 'in_progress', content: [{ type: 'content', content: { type: 'text', text: 'grok-ok\n' } }], rawOutput: { type: 'Bash', exit_code: 0 } },
  { type: 'tool_call_update', toolCallId: 'g2', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'grok-ok\n' } }], rawOutput: { type: 'Bash', exit_code: 0 } },
  { type: 'tool_call', toolCallId: 'g3', title: 'search_replace', kind: 'edit', status: 'pending', toolName: 'search_replace', rawInput: { file_path: 'notes.txt', old_string: 'beta', new_string: 'BETA' } },
  {
    type: 'tool_call_update',
    toolCallId: 'g3',
    status: 'completed',
    content: [{
      type: 'diff',
      path: 'notes.txt',
      oldText: 'beta',
      newText: 'BETA',
      _meta: { details: [{ old_string: 'beta', new_string: 'BETA', context_before: 'alpha\n', context_after: 'gamma\n' }] },
    }],
  },
  { type: 'text', data: 'Updated `notes.txt` and confirmed `grok-ok` (24 lines in `cli-telemetry.js`).' },
  { type: 'usage', usage: { input_tokens: 459, output_tokens: 85, cache_read_input_tokens: 19456, cache_creation_input_tokens: 0 } },
  { type: 'end', stopReason: 'end_turn', sessionId: 'sess-grok-1', total_cost_usd: 0.038072, usage: { input_tokens: 11431, cache_read_input_tokens: 28032, cache_creation_input_tokens: 0, output_tokens: 199 } },
];

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined, headless: true });
const outDir = path.resolve('out/ui-review');
fs.mkdirSync(outDir, { recursive: true });

try {
  // 1. Render a full Grok turn (thought + read + shell + edit diff + reply) inside the real chat panel.
  const { page, problems } = await openChat(browser, { width: 900, height: 900 });
  await send(page, { type: 'detailLevel', level: 4 });
  await send(page, {
    type: 'chatLoaded',
    chat: {
      id: 'grok-live-render',
      agent: 'grok',
      modelId: 'grok-4.7',
      messages: [{ role: 'user', text: 'Inspect cli-telemetry.js, run echo grok-ok, and capitalize beta in notes.txt.' }],
    },
    running: { agentId: 'grok', modelLabel: 'Grok 4.7', startedAt: Date.now() - 2500 },
  });
  for (const raw of SAMPLE_STREAM) {
    for (const ev of normalizeEvents(raw, 'grok')) {
      if (ev.type === 'thought') await send(page, { type: 'thought', agent: 'grok', text: ev.text });
      else if (ev.type === 'tool_start') await send(page, { type: 'toolStart', ...ev });
      else if (ev.type === 'tool_progress') await send(page, { type: 'toolProgress', ...ev });
      else if (ev.type === 'tool_end') await send(page, { type: 'toolEnd', ...ev });
      else if (ev.type === 'delta') await send(page, { type: 'delta', agent: 'grok', model: 'grok', modelLabel: 'Grok 4.7', text: ev.text });
      else if (ev.type === 'turn_complete') await send(page, { type: 'done', agent: 'grok', modelLabel: 'Grok 4.7' });
    }
  }
  await page.waitForTimeout(250);

  const turn = page.locator('.turn').first();
  await turn.locator('.msg-assistant').waitFor({ state: 'visible' });
  assert.match(await turn.locator('.msg-role').textContent(), /Grok 4\.7/);
  assert.equal(await turn.locator('.tool-card').count(), 3, 'all 3 Grok tool calls (View, Run, Edit) must render as tool cards');
  // Open the work summary and the Edit card so all 3 tools + the unified diff are visually verified!
  const workSummary = turn.locator('.work-summary').first();
  if (await workSummary.count()) await workSummary.click();
  const editCard = turn.locator('.tool-card.tool-edit').first();
  await editCard.locator('summary').click();
  await page.waitForTimeout(180);
  const diffText = await editCard.textContent();
  assert.match(diffText, /notes\.txt/);
  assert.match(diffText, /BETA/);
  await turn.screenshot({ path: path.join(outDir, 'grok-turn-rendered.png') });
  assert.deepEqual(problems, []);
  await page.close();

  // 2. Verify Grok appears in Settings → Accounts & Telemetry copy mentions Grok.
  const settings = await openChat(browser, { width: 960, height: 860, sidebar: true });
  await send(settings.page, { type: 'openSettings', tab: 'accounts' });
  await send(settings.page, {
    type: 'fleet',
    models: grok.parseModels('Default model: grok-4.7\n* grok-4.7 (default)\n'),
    pinged: true,
    services: {},
    clis: {
      claude: { path: '/usr/local/bin/claude', version: '2.1.40' },
      codex: { path: '/usr/local/bin/codex', version: '0.114.0' },
      gemini: { path: '/usr/local/bin/agy', version: '1.5.18' },
      copilot: { path: '/usr/local/bin/copilot', version: '0.0.420' },
      grok: { path: '/usr/local/bin/grok', version: '1.0.98' },
    },
  });
  await send(settings.page, {
    type: 'cliConnections',
    setupNeeded: false,
    checking: false,
    profiles: {
      codex: { active: 'default', switching: false, accounts: [{ id: 'default', label: 'Default' }] },
      gemini: { active: 'default', switching: false, accounts: [{ id: 'default', label: 'Default' }] },
      copilot: { active: 'default', switching: false, accounts: [{ id: 'default', label: 'Default' }] },
      grok: { active: 'default', switching: false, accounts: [{ id: 'default', label: 'Free Tier' }] },
    },
    providers: {
      claude: { enabled: true, installed: true, auth: 'connected', note: '' },
      codex: { enabled: true, installed: true, auth: 'connected', note: '' },
      gemini: { enabled: true, installed: true, auth: 'ready', note: '' },
      copilot: { enabled: true, installed: true, auth: 'ready', note: '' },
      grok: { enabled: true, installed: true, auth: 'connected', note: '' },
    },
  });
  await settings.page.waitForTimeout(350);
  const grokCard = settings.page.locator('.cs-provider[data-agent="grok"]').first();
  await grokCard.waitFor({ state: 'visible' });
  assert.equal(await grokCard.locator('.cs-accounts').count(), 1, 'Grok supports multi-account switcher');
  await grokCard.screenshot({ path: path.join(outDir, 'grok-settings-account.png') });
  await send(settings.page, { type: 'openSettings', tab: 'safety' });
  await settings.page.waitForTimeout(180);
  const telemetryDesc = await settings.page.locator('#cs-cli-telemetry-desc').textContent();
  assert.match(telemetryDesc, /Grok/);
  assert.match(telemetryDesc, /GitHub Copilot/);
  assert.deepEqual(settings.problems, []);
  await settings.page.close();

  console.log('grok-ui ok');
} finally {
  await browser.close();
}
