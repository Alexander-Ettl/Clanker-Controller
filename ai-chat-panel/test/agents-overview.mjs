// End-to-end verification: Agents overview renders like normal chat (Prompt -> Collapsible chat steps -> Rendered answer)
// with working Details slider (1..5), Show full prompt & steps, and real BridgeAgents log.jsonl + result.md loading.
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
require('./model-fixture').seedModels();
const { BridgeAgents } = require('../lib/bridge-agents');
const { start } = require('../lib/clanker-agent');

const uri = (file) => ({ fsPath: file, toString: () => `file://${file}` });
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return { env: { language: 'en' }, Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(String(base.fsPath || base), ...parts)) }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  return originalLoad.call(this, request, parent, isMain);
};
const { ChatWindowHost } = require('../extension');
Module._load = originalLoad;

const media = path.resolve(fileURLToPath(new URL('../media/', import.meta.url)));
const outDir = path.resolve(fileURLToPath(new URL('../../out/ui-review', import.meta.url)));
fs.mkdirSync(outDir, { recursive: true });
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agents-overview-'));

// Seed two realistic cross-vendor council jobs (Claude + Gemini) with multi-line prompts, real tool steps, and Markdown result.md.
const longPrompt = [
  '# Council Design Review: Right Sidebar Projects, Project Tree, and Rail Navigation',
  '',
  'Inspect `ai-chat-panel/media/main.js`, `ai-chat-panel/media/launcher.js`, and `ai-chat-panel/lib/projects.js`.',
  'Verify how project folders, pinned projects, and per-project chat trees interact when switching projects.',
  'List concrete regressions to avoid and recommend the cleanest unified layout.',
].join('\n');

const home = path.join(tmpDir, 'home');
const claudeJob = await start({ cwd: tmpDir, from: 'chat-council', to: 'claude:claude-opus-5-5', effort: 'high', task: 'rail-council-claude', prompt: longPrompt }, { inline: true, catalog: [], home });
fs.writeFileSync(path.join(claudeJob.dir, 'log.jsonl'), [
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Reading the rail renderer and project registry first to check how clicks and folders interact.' }] } }),
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: path.join(tmpDir, 'ai-chat-panel/media/main.js') } }] } }),
  JSON.stringify({ type: 'user', message: { content: [{ tool_use_id: 'tu-1', type: 'tool_result', content: 'const RAIL_LIMIT_DEFAULTS = { railProjects: 3, railChats: 5 };' }] } }),
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu-2', name: 'Grep', input: { pattern: 'openProject', path: path.join(tmpDir, 'ai-chat-panel/extension.js') } }] } }),
  JSON.stringify({ type: 'user', message: { content: [{ tool_use_id: 'tu-2', type: 'tool_result', content: '2741: async openProject(project) {' }] } }),
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu-3', name: 'Read', input: { file_path: path.join(tmpDir, 'ai-chat-panel/lib/projects.js') } }] } }),
  JSON.stringify({ type: 'user', message: { content: [{ tool_use_id: 'tu-3', type: 'tool_result', content: 'class ProjectRegistry { list() { ... } }' }] } }),
].join('\n') + '\n');
fs.writeFileSync(path.join(claudeJob.dir, 'result.md'), [
  '### Findings and recommendation',
  '',
  '- **Separate dropdown toggle from `openProject`.** Clicking a project tile currently rebinds untouched chats and updates workspace folders, so expanding the project tree must stay purely local.',
  '- **Unify the rail list.** Keep `projects.json` as a plain array while grouping folders and pinned projects inside a single tree renderer.',
  '- **Preserve draft cleanup bounds.** Scope empty-chat cleanup per visible tree section so typed drafts are never dropped early.',
].join('\n') + '\n');
fs.writeFileSync(path.join(claudeJob.dir, 'status.json'), JSON.stringify({
  id: claudeJob.id, state: 'done', agent: 'claude', model: 'claude-opus-5-5', effort: 'high',
  startedAt: '2026-12-01T18:14:29.000Z', finishedAt: '2026-12-01T18:16:49.000Z', resultFile: 'result.md',
}));

const geminiJob = await start({ cwd: tmpDir, from: 'chat-council', to: 'gemini:gemini-4-neon-high', task: 'rail-council-gemini', prompt: longPrompt }, { inline: true, catalog: [], home });
fs.writeFileSync(path.join(geminiJob.dir, 'log.jsonl'), [
  JSON.stringify({ event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: path.join(tmpDir, 'ai-chat-panel/media/launcher.css') } } } }),
  JSON.stringify({ event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'read_file', duration_seconds: 1.8, tool_info: { name: 'read_file', output: '190 lines read' } } }),
].join('\n') + '\n');
fs.writeFileSync(path.join(geminiJob.dir, 'result.md'), '### Gemini review\n\nConfirmed the glass pill styles and dock magnification layout.\n');
fs.writeFileSync(path.join(geminiJob.dir, 'status.json'), JSON.stringify({
  id: geminiJob.id, state: 'done', agent: 'gemini', model: 'gemini-4-neon-high',
  startedAt: '2026-12-01T18:14:30.000Z', finishedAt: '2026-12-01T18:15:40.000Z', resultFile: 'result.md',
}));

const polled = [];
new BridgeAgents('chat-council', (ev) => polled.push(ev), { home }).poll(tmpDir);

const origin = 'http://127.0.0.1';
const host = Object.assign(Object.create(ChatWindowHost.prototype), {
  extensionUri: uri('/panel'), panel: { sidebar: true }, deps: { getModels: () => ({}) },
  run: null, activeModelId: 'auto', activeAgent: 'auto', lastRoutedAgent: 'claude',
});
const html = host.renderHtml({ cspSource: origin, asWebviewUri: (v) => origin + '/' + path.relative('/panel/media', v.fsPath).replaceAll('\\', '/') });

const browser = await chromium.launch({ headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined });
try {
  const page = await browser.newPage({ viewport: { width: 820, height: 760 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(`${origin}/**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const file = path.resolve(media, '.' + pathname);
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!file.startsWith(media + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.addInitScript(() => {
    window.__posted = [];
    window.acquireVsCodeApi = () => ({ postMessage(msg) { window.__posted.push(msg); }, getState: () => ({}), setState: () => {} });
  });

  await page.goto(origin);
  await page.locator('#stopBtn').waitFor({ state: 'attached' });
  await page.evaluate(() => document.body.classList.add('vscode-light'));
  const send = (data) => page.evaluate((msg) => window.dispatchEvent(new MessageEvent('message', { data: msg })), data);
  await send({ type: 'chatLoaded', chat: { id: 'chat-council', modelId: 'auto', messages: [] } });
  await send({ type: 'detailLevel', level: 3 });

  // Replay polled events TWICE + inject a legacy stale result.md delta to verify deduplication & cleanup!
  for (const ev of polled) await send(ev);
  await send({ type: 'subagent_event', id: `bridge:${claudeJob.dir}`, agent: 'claude', event: { type: 'delta', text: `done\nResult: ${path.join(claudeJob.dir, 'result.md')}` } });
  for (const ev of polled) await send(ev);

  await page.locator('#agentsBtn').click();
  await page.locator('#agentsModal .agents-tab', { hasText: 'rail-council-claude' }).click();
  await page.waitForTimeout(160);

  // 1. Verify steps count (3 steps, NOT 0 steps!) and zero result.md stub!
  assert.equal(await page.locator('.agents-steps').innerText(), '3 steps');
  const logText = await page.locator('.agents-log').innerText();
  assert.ok(!/Result:\s+.*result\.md/i.test(logText), 'must not show raw result.md stub');
  assert.match(logText, /Findings and recommendation/, 'must render result.md markdown directly');
  assert.match(logText, /Separate dropdown toggle from openProject/);

  // 2. Verify 1:1 real chat renderer: .transcript > .turn with .msg-group-user (.has-shape), .msg-role, .work-summary, .msg-assistant + .msg-actions.
  assert.equal(await page.locator('.agents-log.transcript').count(), 1, 'agents pane uses real .transcript container');
  assert.equal(await page.locator('.agents-turn > .msg-group-user.has-shape').count(), 1, 'user prompt lives inside .turn with real speech-bubble SVG shape');
  assert.equal(await page.locator('.agents-turn > .msg-role').count(), 1, 'agent turn renders real .msg-role header');
  assert.match(await page.locator('.agents-turn > .msg-role').innerText(), /Claude Opus 5\.5/);
  assert.equal(await page.locator('.agents-turn > .msg-assistant .msg-actions').count(), 1, 'assistant reply renders real Copy/Answer action row');
  const summary = page.locator('.agents-turn > .work-summary');
  assert.equal(await summary.count(), 1, 'steps folded into regular chat work-summary');
  assert.equal(await summary.isVisible(), true);
  assert.equal(await summary.evaluate((el) => el.open), false, 'collapsed by default at Detail Level 3');

  // Capture Level 3 overview screenshot (Real User Bubble -> Role -> Collapsed Steps -> Rendered Answer).
  const sheet = await page.locator('#agentsModal .fs-modal-sheet').boundingBox();
  await page.screenshot({
    path: path.join(outDir, 'agents-overview-level3-light.png'),
    clip: { x: Math.max(0, sheet.x - 4), y: Math.max(0, sheet.y - 4), width: sheet.width + 8, height: Math.min(sheet.height + 8, 580) },
  });

  // 3. Real Liquid Glass .msg-clamp-toggle expands & collapses long prompts identically to main chat.
  const clampBtn = page.locator('.agents-turn .msg-user .msg-clamp-toggle');
  await clampBtn.waitFor({ state: 'visible' });
  await clampBtn.click();
  await page.waitForTimeout(120);
  assert.equal(await page.locator('.agents-turn .msg-user').evaluate((el) => el.classList.contains('is-expanded')), true, 'prompt expanded via real clamp toggle');

  await page.screenshot({
    path: path.join(outDir, 'agents-overview-expanded-light.png'),
    clip: { x: Math.max(0, sheet.x - 4), y: Math.max(0, sheet.y - 4), width: sheet.width + 8, height: Math.min(sheet.height + 8, 660) },
  });

  await clampBtn.click();
  assert.equal(await page.locator('.agents-turn .msg-user').evaluate((el) => el.classList.contains('is-expanded')), false, 'prompt collapsed back');

  // 4. Shared transcript interactions work inside the Agents panel (clicking a file badge opens the file in VS Code).
  await page.locator('.agents-turn .msg-assistant .file-badge').first().click();
  const openedFile = await page.evaluate(() => window.__posted.findLast((m) => m.type === 'openFile'));
  assert.ok(openedFile?.path, 'clicking a file badge in the Agents transcript posts openFile');

  // 5. Details slider works identically: Level 1 hides steps, Level 4 auto-opens steps, Level 3 collapses again!
  await send({ type: 'detailLevel', level: 1 });
  assert.equal(await summary.isVisible(), false, 'Detail Level 1 hides work-summary');
  assert.equal(await page.locator('.agents-turn .msg-assistant').isVisible(), true, 'Detail Level 1 still shows rendered answer');

  await send({ type: 'detailLevel', level: 4 });
  assert.equal(await summary.isVisible(), true, 'Detail Level 4 shows work-summary');
  assert.equal(await summary.evaluate((el) => el.open), true, 'Detail Level 4 auto-opens work-summary');

  await send({ type: 'detailLevel', level: 3 });
  assert.equal(await summary.evaluate((el) => el.open), false, 'Detail Level 3 collapses auto-opened work-summary');

  // A busy sibling can hit the retention limit while the reader keeps a finished report open.
  await summary.evaluate(el => { el.open = true; });
  const report = await page.locator('.agents-log').elementHandle();
  await send({ type: 'subagent_start', id: 'active', agent: 'gemini', description: 'Verify the release', subagentType: 'Cross-vendor task', external: true });
  const burst = (count) => page.evaluate(count => {
    for (let i = 0; i < count; i++) {
      window.dispatchEvent(new MessageEvent('message', { data: {
        type: 'subagent_event', id: 'active', event: { type: 'tool_progress', toolId: 'live', output: String(i) },
      } }));
    }
  }, count);
  await burst(325);
  await page.getByText('1 running · 2 done', { exact: true }).waitFor();
  const activeTab = page.getByRole('tab', { name: /Verify the release/ });
  await activeTab.waitFor();
  assert.equal(await report.evaluate(el => el.isConnected), true, 'another agent trimming history keeps the report mounted');
  assert.equal(await summary.evaluate(el => el.open), true, 'expanded steps stay open during background activity');
  const tabOrder = await page.locator('.agents-tab-name').allTextContents();
  await send({ type: 'subagent_event', id: `bridge:${geminiJob.dir}`, at: Date.now() + 1000, event: { type: 'tool_progress', toolId: 'late' } });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await page.locator('.agents-tab-name').allTextContents(), tabOrder, 'activity leaves open tab groups in place');
  await summary.evaluate(el => { el.open = false; });
  await page.screenshot({
    path: path.join(outDir, 'agents-live-update-light.png'),
    animations: 'disabled',
    clip: { x: sheet.x, y: sheet.y, width: sheet.width, height: Math.min(sheet.height, 485) },
  });

  await activeTab.click();
  await page.locator('.agents-log .msg-pending').waitFor();
  const liveLog = await page.locator('.agents-log').elementHandle();
  await burst(20);
  assert.equal(await liveLog.evaluate(el => el.isConnected), true, 'buffer headroom avoids a replay after each event');
  await send({ type: 'subagent_end', id: 'active', output: 'Release verified.', durationMs: 1200 });
  await page.locator('.agents-turn.is-done').waitFor();
  assert.equal(await liveLog.evaluate(el => el.isConnected), true, 'completion keeps the live log mounted');
  assert.equal(await page.locator('.agents-log .msg-pending').count(), 0);
  assert.match(await page.locator('.agents-turn .msg-assistant').last().innerText(), /Release verified/);

  assert.deepEqual(errors, []);
  console.log('agents overview ok');
} finally {
  await browser.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
