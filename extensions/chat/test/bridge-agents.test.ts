'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BridgeAgents } = require('../lib/bridge-agents.ts');
const { start } = require('../lib/clanker-agent.ts');

test('bridge viewer isolates chats, tracks model and detached completion, and restores jobs', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-view-'));
  try {
    const home = path.join(cwd, 'home');
    const job = await start({ cwd, from: 'chat-a', to: 'codex:fake', task: 'research', prompt: 'Read the sources' }, { inline: true, catalog: [], home });
    const events = [];
    const viewer = new BridgeAgents('chat-a', e => events.push(e), { home });
    const other = new BridgeAgents('chat-b', () => assert.fail('wrong chat'), { home });
    other.poll(cwd);
    viewer.poll(cwd);
    assert.equal(viewer.active, true);
    assert.equal(events[0].model, 'fake');
    assert.equal(events[0].prompt, 'Read the sources');
    assert.equal(events[1].status, 'background');
    viewer.poll(cwd);
    assert.equal(events.length, 2, 'polls do not duplicate events');
    fs.writeFileSync(path.join(job.dir, 'result.md'), '# Findings\n\nVerified **all sources** cleanly.\n');
    fs.writeFileSync(path.join(job.dir, 'status.json'), JSON.stringify({ id: job.id, state: 'done', finishedAt: '2025-08-03T02:03:04.000Z', resultFile: 'result.md' }));
    viewer.poll(cwd);
    assert.equal(viewer.active, false);
    assert.equal(events[2].status, 'completed');
    assert.equal(events[3].type, 'subagent_end');
    assert.equal(events[3].at, Date.parse('2025-08-03T02:03:04.000Z'));
    assert.equal(events[3].error, false);
    assert.match(events[3].output, /Verified \*\*all sources\*\* cleanly\./);
    const restored = [];
    new BridgeAgents('chat-a', e => restored.push(e), { home }).poll(cwd);
    assert.equal(restored[0].launchedAt, events[0].at);
    assert.equal(restored[1].status, 'completed');
    assert.equal(restored[2].at, events[3].at);
    assert.equal(restored[2].type, 'subagent_end');
    assert.match(restored[2].output, /Verified \*\*all sources\*\* cleanly\./);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

test('a job started under another --cwd than the chat folder still shows in that chat', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-cwd-'));
  try {
    const home = path.join(root, 'home');
    const chatFolder = path.join(root, 'project');
    const elsewhere = path.join(root, 'project', 'Research'); // where the agent pointed --cwd: no _work/clanker under chatFolder itself
    fs.mkdirSync(elsewhere, { recursive: true });
    await start({ cwd: elsewhere, from: 'chat-a', to: 'gemini:fake', task: 'web-search', prompt: 'Search' }, { inline: true, catalog: [], home });
    const events = [];
    new BridgeAgents('chat-a', e => events.push(e), { home }).poll(chatFolder);
    assert.equal(events[0].type, 'subagent_start');
    assert.equal(events[0].agent, 'gemini');
    const none = [];
    new BridgeAgents('chat-b', e => none.push(e), { home }).poll(chatFolder);
    assert.equal(none.length, 0, 'another chat does not see it');
    const [jobId] = fs.readdirSync(path.join(elsewhere, '_work', 'clanker'));
    const statusFile = path.join(elsewhere, '_work', 'clanker', jobId, 'status.json');
    const stale = JSON.stringify({ state: 'queued', createdAt: '2000-01-01T00:00:00Z' });
    fs.writeFileSync(statusFile, stale);
    const staleEvents = [];
    new BridgeAgents('chat-a', e => staleEvents.push(e), { home }).poll(chatFolder);
    assert.equal(staleEvents[1].status, 'failed');
    assert.equal(fs.readFileSync(statusFile, 'utf8'), stale, 'viewer polling leaves job files alone');
    assert.equal(fs.existsSync(path.join(path.dirname(statusFile), 'result.md')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the Copilot bridge viewer streams tool activity once and restores split JSON lines', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-copilot-'));
  try {
    const home = path.join(cwd, 'home');
    const { dir } = await start({ cwd, from: 'chat-a', to: 'copilot:auto', task: 'Copilot check', prompt: 'Check' }, { inline: true, catalog: [], home });
    const log = path.join(dir, 'log.jsonl');
    const sample = require('./fixtures/copilot-events.json');
    const lines = sample.map(record => JSON.stringify(record)).join('\n') + '\n';
    const split = lines.indexOf('Checks passed');
    const events = [];
    const viewer = new BridgeAgents('chat-a', event => events.push(event), { home });
    fs.writeFileSync(log, lines.slice(0, split));
    viewer.poll(cwd);
    fs.appendFileSync(log, `${lines.slice(split)}{"type":"unfinished`);
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ state: 'done', resultFile: 'result.md' }));
    viewer.poll(cwd);
    assert.deepEqual(events.filter(event => event.event?.type === 'tool_start').map(event => event.event.name), ['skill', 'powershell', 'edit', 'mcp__docs__lookup']);
    assert.equal(events.find(event => event.event?.type === 'tool_end' && event.event.toolId === 'shell-1').event.output, 'Starting checks\nChecks passed');
    assert.equal(events.at(-2).status, 'completed');
    const count = events.length;
    viewer.poll(cwd);
    assert.equal(events.length, count);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

test('the bridge viewer streams Claude and Gemini log.jsonl steps and renders result.md content', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-steps-'));
  try {
    const home = path.join(cwd, 'home');
    const claudeJob = await start({ cwd, from: 'chat-a', to: 'claude:claude-opus-5-5', task: 'claude-review', prompt: 'Review architecture' }, { inline: true, catalog: [], home });
    fs.writeFileSync(path.join(claudeJob.dir, 'log.jsonl'), [
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Checking the layout files first.' }] } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: path.join(cwd, 'src', 'app.js') } }] } }),
      JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'console.log("ok");' }] } }),
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(claudeJob.dir, 'result.md'), '## Review\n\nLooks clean.\n');
    fs.writeFileSync(path.join(claudeJob.dir, 'status.json'), JSON.stringify({ id: claudeJob.id, state: 'done', resultFile: 'result.md' }));

    const geminiJob = await start({ cwd, from: 'chat-a', to: 'gemini:gemini-4-neon-high', task: 'gemini-review', prompt: 'Check styles' }, { inline: true, catalog: [], home });
    fs.writeFileSync(path.join(geminiJob.dir, 'log.jsonl'), [
      JSON.stringify({ event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: path.join(cwd, 'style.css') } } } }),
      JSON.stringify({ event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'read_file', duration_seconds: 1.5, tool_info: { name: 'read_file', output: '120 lines' } } }),
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(geminiJob.dir, 'result.md'), 'Styles verified.\n');
    fs.writeFileSync(path.join(geminiJob.dir, 'status.json'), JSON.stringify({ id: geminiJob.id, state: 'done', resultFile: 'result.md' }));

    const events = [];
    const viewer = new BridgeAgents('chat-a', (e) => events.push(e), { home });
    viewer.poll(cwd);

    const claudeEvents = events.filter((e) => e.id === `bridge:${claudeJob.dir}`);
    assert.equal(claudeEvents.filter((e) => e.event?.type === 'thought').length, 1);
    assert.equal(claudeEvents.find((e) => e.event?.type === 'tool_start')?.event.file, path.join('src', 'app.js'));
    assert.equal(claudeEvents.find((e) => e.event?.type === 'tool_end')?.event.output, 'console.log("ok");');
    assert.equal(claudeEvents.find((e) => e.type === 'subagent_end')?.output, '## Review\n\nLooks clean.');

    const geminiEvents = events.filter((e) => e.id === `bridge:${geminiJob.dir}`);
    assert.equal(geminiEvents.find((e) => e.event?.type === 'tool_start')?.event.command, 'style.css');
    assert.equal(geminiEvents.find((e) => e.event?.type === 'tool_end')?.event.output, '120 lines');
    assert.equal(geminiEvents.find((e) => e.event?.type === 'tool_end')?.event.durationMs, 1500);
    assert.equal(geminiEvents.find((e) => e.type === 'subagent_end')?.output, 'Styles verified.');
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

test('the bridge viewer streams reconnect notices, provider notices, deltas, and live activity heartbeats', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-reconnect-'));
  try {
    const home = path.join(cwd, 'home');
    const claudeJob = await start({ cwd, from: 'chat-a', to: 'claude:claude-opus-5-5', task: 'claude-net', prompt: 'Audit' }, { inline: true, catalog: [], home });
    const codexJob = await start({ cwd, from: 'chat-a', to: 'codex:gpt-6.2-astra', task: 'codex-net', prompt: 'Audit' }, { inline: true, catalog: [], home });
    fs.writeFileSync(path.join(claudeJob.dir, 'status.json'), JSON.stringify({ id: claudeJob.id, state: 'running', pid: process.pid, startedAt: '2026-12-05T12:00:00.000Z', lastActivityAt: '2026-12-05T12:01:00.000Z' }));
    fs.writeFileSync(path.join(codexJob.dir, 'status.json'), JSON.stringify({ id: codexJob.id, state: 'running', pid: process.pid, startedAt: '2026-12-05T12:00:00.000Z', lastActivityAt: '2026-12-05T12:01:00.000Z' }));
    fs.writeFileSync(path.join(claudeJob.dir, 'log.jsonl'), [
      JSON.stringify({ type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, retry_delay_ms: 1200 }),
      JSON.stringify({ type: 'clanker_notice', kind: 'reconnecting', text: 'Reconnecting · waiting for Wi-Fi or internet connection…' }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Interim findings.' }] } }),
    ].join('\n') + '\n');
    fs.writeFileSync(path.join(codexJob.dir, 'log.jsonl'), [
      JSON.stringify({ type: 'error', message: 'Reconnecting... 2/5 (request timed out)' }),
      JSON.stringify({ type: 'error', message: 'Reconnecting... waiting for network (Connection failed: error sending request)' }),
      JSON.stringify({ type: 'item.completed', item: { id: 'item_31', type: 'error', message: 'Falling back from WebSockets to HTTPS transport.' } }),
    ].join('\n') + '\n');

    const events = [];
    const viewer = new BridgeAgents('chat-a', (e) => events.push(e), { home });
    viewer.poll(cwd);

    const claudeEvents = events.filter((e) => e.id === `bridge:${claudeJob.dir}` && e.type === 'subagent_event').map((e) => e.event);
    assert.equal(claudeEvents.find((e) => e.type === 'provider_notice')?.kind, 'reconnecting');
    assert.equal(claudeEvents.find((e) => e.type === 'notice')?.kind, 'reconnecting');
    assert.equal(claudeEvents.find((e) => e.type === 'delta')?.text, 'Interim findings.');

    const codexEvents = events.filter((e) => e.id === `bridge:${codexJob.dir}` && e.type === 'subagent_event').map((e) => e.event);
    assert.equal(codexEvents.filter((e) => e.type === 'notice' && e.kind === 'reconnecting').length, 2);
    assert.equal(codexEvents.find((e) => e.type === 'provider_notice')?.warning, true);

    // Silent log growth (e.g. Claude thinking_tokens heartbeat) still advances activity so the agent does not appear Quiet.
    const beforeCount = events.length;
    fs.appendFileSync(path.join(claudeJob.dir, 'log.jsonl'), `${JSON.stringify({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 100 })}\n`);
    fs.writeFileSync(path.join(claudeJob.dir, 'status.json'), JSON.stringify({ id: claudeJob.id, state: 'running', pid: process.pid, startedAt: '2026-12-05T12:00:00.000Z', lastActivityAt: '2026-12-05T12:02:00.000Z' }));
    viewer.poll(cwd);
    const heartbeat = events.slice(beforeCount).find((e) => e.id === `bridge:${claudeJob.dir}` && e.type === 'subagent_status');
    assert.equal(heartbeat?.status, 'background');
    assert.ok(heartbeat.at >= Date.parse('2026-12-05T12:02:00.000Z'));
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

test('the bridge viewer settles a running job if its task folder is cleaned up before the next poll', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-vanished-'));
  try {
    const home = path.join(cwd, 'home');
    const job = await start({ cwd, from: 'chat-a', to: 'claude:claude-opus-5-5', effort: 'high', task: 'ephemeral-review', prompt: 'Review' }, { inline: true, catalog: [], home });
    fs.writeFileSync(path.join(job.dir, 'status.json'), JSON.stringify({ id: job.id, state: 'running', pid: process.pid, startedAt: new Date(Date.now() - 5000).toISOString() }));
    const events = [];
    const viewer = new BridgeAgents('chat-a', (e) => events.push(e), { home });
    viewer.poll(cwd);
    assert.equal(viewer.active, true);
    assert.equal(events.at(-1).status, 'background');

    // Transient missing status.json while folder + request.json remain must keep polling, not falsely settle.
    const statusPath = path.join(job.dir, 'status.json');
    const savedStatus = fs.readFileSync(statusPath, 'utf8');
    fs.rmSync(statusPath);
    const countBeforeTransient = events.length;
    viewer.poll(cwd);
    assert.equal(viewer.active, true);
    assert.equal(events.length, countBeforeTransient);
    fs.writeFileSync(statusPath, savedStatus);

    // Deleting the whole job folder settles the card cleanly once and stops active polling.
    fs.rmSync(job.dir, { recursive: true, force: true });
    viewer.poll(cwd);
    assert.equal(viewer.active, false);
    const settled = events.slice(countBeforeTransient);
    assert.equal(settled.length, 2);
    assert.equal(settled[0].type, 'subagent_status');
    assert.equal(settled[0].status, 'completed');
    assert.equal(settled[1].type, 'subagent_end');
    assert.equal(settled[1].error, false);
    assert.equal(settled[1].launched, false);
    assert.equal(settled[1].effort, 'high');

    // Subsequent polls do not duplicate settlement events.
    viewer.poll(cwd);
    assert.equal(events.length, countBeforeTransient + 2);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});

test('readJobLog coalesces hundreds of token-by-token Gemini delta chunks without dropping tool steps', () => {
  const { readJobLog } = require('../lib/bridge-agents.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-gemini-coalesce-'));
  try {
    const lines = [
      JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'read_file', tool_info: { name: 'read_file', parameters: { Path: path.join(dir, 'a.js') } } } }),
      JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'read_file', duration_seconds: 0.2, tool_info: { name: 'read_file', output: 'ok' } } }),
    ];
    const body = '## Findings\n\n```js\nconst X = [\n' + Array.from({ length: 420 }, (_, i) => `  'item-${i}',\n`).join('') + '];\n```\n\n**Why it works:** intact.\n';
    for (let i = 0; i < body.length; i += 16) {
      lines.push(JSON.stringify({ event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: body.slice(i, i + 16) } }));
    }
    fs.writeFileSync(path.join(dir, 'log.jsonl'), `${lines.join('\n')}\n`);

    const emitted = [];
    const cursor = { offset: 0, startedTools: new Set() };
    const drained = readJobLog(dir, 'gemini', dir, cursor, true, (ev) => emitted.push(ev));
    assert.equal(drained, true);
    assert.deepEqual(emitted.map((e) => e.type), ['tool_start', 'tool_end', 'delta']);
    assert.equal(emitted[2].text, body);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
