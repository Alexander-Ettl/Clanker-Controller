'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { StreamEngine, normalizeEvents, geminiToolTarget } = require('../lib/stream-engine.ts');
const { recordProviderNotice, recordToolEnd } = require('../lib/turn-record.ts');
const toolFormat = require('../webview-src/scripts/tool-format.ts');

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

test('Claude multi-block assistant messages and parallel tool results emit every block in order', () => {
  const engine = new StreamEngine({ cwd: os.tmpdir() });
  const events = [];
  engine.on('event', (ev) => events.push(ev));

  engine.consumeLine(JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: 'Check both files.' },
        { type: 'text', text: 'Inspecting both files now.' },
        { type: 'tool_use', id: 'u1', name: 'Read', input: { file_path: 'a.js' } },
        { type: 'tool_use', id: 'u2', name: 'TodoWrite', input: { todos: [{ content: 'Read files', status: 'completed' }, { content: 'Fix bug', status: 'in_progress' }] } },
      ],
    },
  }), 'claude');

  assert.deepEqual(events.map((e) => e.type), ['thought', 'delta', 'tool_start', 'tool_start']);
  assert.equal(events[0].text, 'Check both files.');
  assert.equal(events[1].text, 'Inspecting both files now.');
  assert.equal(events[2].toolId, 'u1');
  assert.equal(events[3].toolId, 'u2');
  assert.equal(events[3].command, 'Fix bug (2/2)');
  assert.match(events[3].output, /✓ Read files\n▸ Fix bug/);

  events.length = 0;
  engine.consumeLine(JSON.stringify({
    type: 'user',
    message: {
      content: [
        { type: 'tool_result', tool_use_id: 'u1', content: [{ type: 'text', text: 'rendered' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_1X1 } }] },
        { type: 'tool_result', tool_use_id: 'u2', content: 'Todos have been modified successfully' },
      ],
    },
  }), 'claude');

  assert.equal(events.length, 2);
  assert.equal(events[0].toolId, 'u1');
  assert.equal(events[0].output, 'rendered');
  assert.deepEqual(events[0].images, [{ mime: 'image/png', data: PNG_1X1 }]);
  assert.equal(events[1].toolId, 'u2');
  assert.match(events[1].output, /✓ Read files\n▸ Fix bug/, 'TodoWrite preserves formatted checklist on tool_end');

  // Failed hook surfaces a notice; successful hook stays silent.
  events.length = 0;
  engine.consumeLine(JSON.stringify({ type: 'system', subtype: 'hook_response', hook_name: 'lint', outcome: 'success', exit_code: 0 }), 'claude');
  assert.equal(events.length, 0);
  engine.consumeLine(JSON.stringify({ type: 'system', subtype: 'hook_response', hook_name: 'lint', outcome: 'error', exit_code: 1, stderr: 'ESLint failed' }), 'claude');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'notice');
  assert.match(events[0].text, /Hook failed \(lint\): ESLint failed/);
  engine.dispose();
});

test('Codex renders web_search, mcp_tool_call, todo_list, plan updates, streaming output deltas, image_view, and collab agents', () => {
  const engine = new StreamEngine({ cwd: os.tmpdir() });
  const events = [];
  engine.on('event', (ev) => events.push(ev));

  // Exec-style completed-only web_search synthesizes tool_start + tool_end cleanly.
  engine.consumeLine(JSON.stringify({ type: 'item.completed', item: { id: 'ws1', type: 'web_search', query: 'pipewire fragment size', action: { type: 'search', query: 'pipewire fragment size' } } }), 'codex');
  assert.deepEqual(events.map((e) => e.type), ['tool_start', 'tool_end']);
  assert.equal(events[0].name, 'web_search');
  assert.equal(events[0].command, 'pipewire fragment size');

  // App-server mcpToolCall with inline image result.
  events.length = 0;
  engine.consumeLine(JSON.stringify({ __appServer: true, method: 'item/started', params: { item: { id: 'm1', type: 'mcpToolCall', server: 'playwright', tool: 'screenshot', arguments: { url: 'http://localhost:3000' } } } }), 'codex');
  engine.consumeLine(JSON.stringify({ __appServer: true, method: 'item/completed', params: { item: { id: 'm1', type: 'mcpToolCall', server: 'playwright', tool: 'screenshot', status: 'completed', result: { content: [{ type: 'text', text: 'Captured.' }, { type: 'image', mimeType: 'image/png', data: PNG_1X1 }] } } } }), 'codex');
  assert.deepEqual(events.map((e) => e.type), ['tool_start', 'tool_end']);
  assert.equal(events[0].name, 'mcp__playwright__screenshot');
  assert.equal(events[0].command, 'http://localhost:3000');
  assert.deepEqual(events[1].images, [{ mime: 'image/png', data: PNG_1X1 }]);

  // Live command output delta.
  events.length = 0;
  engine.consumeLine(JSON.stringify({ __appServer: true, method: 'item/commandExecution/outputDelta', params: { itemId: 'cmd1', delta: '\u001b[32mok\u001b[0m\n' } }), 'codex');
  assert.deepEqual(events, [{ type: 'tool_progress', toolId: 'cmd1', output: 'ok\n', append: true, agent: 'codex' }]);

  // Live plan updates use update: true + checklist format.
  events.length = 0;
  engine.consumeLine(JSON.stringify({ __appServer: true, method: 'turn/plan/updated', params: { turnId: 't7', plan: [{ step: 'Inspect parser', status: 'completed' }, { step: 'Run tests', status: 'inProgress' }] } }), 'codex');
  assert.equal(events.length, 1);
  assert.equal(events[0].name, 'update_plan');
  assert.equal(events[0].update, true);
  assert.equal(events[0].command, 'Run tests (2/2)');
  assert.match(events[0].output, /✓ Inspect parser\n▸ Run tests/);

  // Image view maps to view_file.
  events.length = 0;
  engine.consumeLine(JSON.stringify({ __appServer: true, method: 'item/completed', params: { item: { id: 'img1', type: 'imageView', path: 'out/shot.png' } } }), 'codex');
  assert.equal(events[0].name, 'view_file');
  assert.equal(events[0].file, 'out/shot.png');

  // Built-in Codex imageGeneration maps to imageGen tool_start/tool_end with savedPath.
  events.length = 0;
  engine.consumeLine(JSON.stringify({ __appServer: true, method: 'item/started', params: { item: { id: 'ig1', type: 'imageGeneration', revisedPrompt: 'Cat in space' } } }), 'codex');
  assert.equal(events[0].type, 'tool_start');
  assert.equal(events[0].name, 'generate_image');
  assert.equal(events[0].imageGen, true);
  assert.equal(events[0].command, 'Cat in space');
  events.length = 0;
  engine.consumeLine(JSON.stringify({ __appServer: true, method: 'item/completed', params: { item: { id: 'ig1', type: 'imageGeneration', status: 'completed', revisedPrompt: 'Cat in space', savedPath: 'out/cat.png' } } }), 'codex');
  assert.equal(events[0].type, 'tool_end');
  assert.equal(events[0].imageGen, true);
  assert.equal(events[0].generatedImage, 'out/cat.png');
  assert.equal(events[0].error, false);

  // Collab subagent status list.
  events.length = 0;
  engine.consumeLine(JSON.stringify({ __appServer: true, method: 'item/completed', params: { item: { id: 'col1', type: 'collabAgentToolCall', tool: 'wait', status: 'completed', agentsStates: { 'agent-a': { role: 'UI Researcher', status: 'completed', message: 'Found 3 issues' } } } } }), 'codex');
  const parsed = toolFormat.parseStatusList(events[1].output);
  assert.equal(parsed?.items.length, 1);
  assert.equal(parsed.items[0].title, 'UI Researcher');
  assert.equal(parsed.items[0].tone, 'ok');
  engine.dispose();
});

test('Codex completion fills in late web actions and saves them on the original card', () => {
  const engine = new StreamEngine({ cwd: os.tmpdir() });
  const events = [];
  engine.on('event', (ev) => events.push(ev));
  const send = (method, item) => engine.consumeLine(JSON.stringify({ __appServer: true, method, params: { item } }), 'codex');
  for (const [action, name, command, output] of [
    [{ type: 'search', queries: ['Workers asset bindings', 'Workers asset cache'] }, 'web_search', 'Workers asset bindings\nWorkers asset cache', ''],
    [{ type: 'openPage', url: 'https://example.com/docs' }, 'web_fetch', 'https://example.com/docs', 'https://example.com/docs'],
    [{ type: 'findInPage', url: 'https://example.com/docs', pattern: 'assets' }, 'web_fetch', 'https://example.com/docs', 'https://example.com/docs\nFind: assets'],
  ]) {
    events.length = 0;
    const item = { type: 'webSearch', id: action.type, query: '', action: null };
    send('item/started', item);
    send('item/completed', { ...item, action });
    assert.deepEqual(events.map(ev => ev.type), ['tool_start', 'tool_end']);
    const [started, finished] = events;
    assert.equal(started.command, '');
    assert.equal(finished.name, name);
    assert.equal(finished.command, command);
    assert.equal(finished.output, output);
    const step = { role: 'tool', event: started };
    recordToolEnd({ messages: [step] }, finished);
    assert.equal(step.done, true);
    assert.equal(step.event.name, name);
    assert.equal(step.event.command, command);
    assert.equal(step.event.output, output);
  }
  engine.dispose();
});

test('Codex search completion keeps unique, safe sources on the original card', () => {
  const [result] = normalizeEvents({ __appServer: true, method: 'item/completed', params: { item: {
    type: 'webSearch', id: 'search', query: 'renderer', results: [
      { url: 'https://example.com/guide', title: 'Renderer guide', snippet: 'Untrusted snippet' },
      { url: 'https://example.com/guide', title: 'Duplicate' },
      { url: 'https://user:password@example.com/' },
      { url: 'javascript:alert(1)' },
    ],
  } } }, 'codex');
  const entry = { role: 'tool', event: result.fallbackStart };
  recordToolEnd({ messages: [entry] }, result);
  assert.deepEqual(toolFormat.parseSearch(entry.event.output).links, [{ url: 'https://example.com/guide', title: 'Renderer guide' }]);
  assert.doesNotMatch(entry.event.output, /snippet|password|javascript/i);
});

test('provider notices preserve actionable facts without copying raw error payloads', () => {
  const mcp = status => normalizeEvents({ __appServer: true, method: 'mcpServer/startupStatus/updated', params: {
    name: 'example', status, error: 'sensitive endpoint', failureReason: 'reauthenticationRequired',
  } }, 'codex');
  assert.deepEqual(mcp('ready'), []);
  const [failure] = mcp('failed');
  assert.equal(failure.detail, 4);
  assert.match(failure.text, /example.*Sign in/);
  assert.doesNotMatch(JSON.stringify(failure), /sensitive endpoint/);
  const claude = (subtype, data) => normalizeEvents({ type: 'system', subtype, ...data }, 'claude')[0];
  const retry = claude('api_retry', { attempt: 2, max_retries: 5, retry_delay_ms: 2500 });
  assert.equal(retry.text, 'Claude Code is retrying in 3s (attempt 2 of 5).');
  assert.equal(retry.kind, 'reconnecting');
  assert.equal(claude('permission_denied', { tool_name: 'Edit' }).warning, true);
  assert.equal(claude('code_change_published', { url: 'https://example.com/pull/42' }).url, 'https://example.com/pull/42');
  assert.equal(claude('code_change_published', { url: 'file:///private.txt' }), undefined);
  const [codexRetry] = normalizeEvents({ type: 'error', message: 'Reconnecting... 2/5 (request timed out)' }, 'codex');
  assert.deepEqual(codexRetry, { type: 'notice', kind: 'reconnecting', text: 'Reconnecting... 2/5 (request timed out)', agent: 'codex' });
  const [codexWait] = normalizeEvents({ type: 'error', message: 'Reconnecting... waiting for network (Connection failed: error sending request)' }, 'codex');
  assert.equal(codexWait.type, 'notice');
  assert.equal(codexWait.kind, 'reconnecting');
  const [codexFallback] = normalizeEvents({ type: 'item.completed', item: { id: 'item_31', type: 'error', message: 'Falling back from WebSockets to HTTPS transport.' } }, 'codex');
  assert.equal(codexFallback.type, 'provider_notice');
  assert.equal(codexFallback.warning, true);
  const reply = { role: 'assistant', text: 'Working' };
  const chat = { messages: [{ role: 'user' }, reply] };
  assert.equal(recordProviderNotice(chat, failure, reply), true);
  assert.equal(recordProviderNotice(chat, failure, reply), false);
  assert.equal(chat.messages[2].offset, 7);
  chat.messages.push({ role: 'user' });
  assert.equal(recordProviderNotice(chat, failure, reply), true);
});

test('Gemini checkpoint emits native context_reset and newer agy tools resolve targets', () => {
  const active = normalizeEvents({ event: 'step_update', step_update: { step_type: 'checkpoint', state: 'ACTIVE' } }, 'gemini');
  assert.deepEqual(active, []);
  const done = normalizeEvents({ event: 'step_update', step_update: { step_type: 'checkpoint', state: 'DONE', usage: { total_tokens: 185000 } } }, 'gemini');
  assert.deepEqual(done, [{ type: 'context_reset', kind: 'native', agent: 'gemini', trigger: 'auto', preTokens: 185000 }]);

  assert.equal(geminiToolTarget('define_subagent', { Name: 'Reviewer', Description: 'Reviews diffs' }), 'Reviewer');
  assert.equal(geminiToolTarget('swarm', { action: 'add', name: 'scout-1' }), 'add scout-1');
  assert.equal(geminiToolTarget('run_workflow', { Description: 'Audit 12 modules' }), 'Audit 12 modules');
  assert.equal(geminiToolTarget('grep_search', { Query: 'waveStep', SearchPath: 'ai-chat-panel/media' }), '"waveStep" in ai-chat-panel/media');
  assert.equal(geminiToolTarget('browser_subagent', { TaskName: 'Verify layout' }), 'Verify layout');
});

test('Copilot extracts inline tool images, todo checklists, and truncation resets', () => {
  const imgDone = normalizeEvents({
    type: 'tool.execution_complete',
    data: { toolCallId: 'c1', toolName: 'screenshot', success: true, result: { contents: [{ type: 'image', mimeType: 'image/png', data: PNG_1X1 }] } },
  }, 'copilot');
  assert.deepEqual(imgDone[0].images, [{ mime: 'image/png', data: PNG_1X1 }]);

  const trunc = normalizeEvents({ type: 'session.truncation', data: { tokensRemovedDuringTruncation: 42000 } }, 'copilot');
  assert.deepEqual(trunc, [{ type: 'context_reset', kind: 'native', preTokens: 42000, agent: 'copilot' }]);

  const todo = normalizeEvents({
    type: 'tool.execution_start',
    data: { toolCallId: 'c2', toolName: 'update_todo', arguments: { items: [{ text: 'Patch normalizer', completed: true }, { text: 'Verify UI', completed: false }] } },
  }, 'copilot');
  assert.equal(todo[0].name, 'update_plan');
  assert.match(todo[0].output, /✓ Patch normalizer\n○ Verify UI/);
});

test('toolFormat.parseStatusList parses structured worker/agent/task lists and rejects arbitrary JSON', () => {
  const workers = toolFormat.parseStatusList(JSON.stringify({
    subagents: [
      { role: 'UI Mockup Artist', typeName: 'image-generator', status: 'done' },
      { role: 'Test Runner', typeName: 'self', status: 'waiting', summary: 'Idle' },
      { role: 'Broken Worker', typeName: 'self', status: 'failed' },
    ],
  }));
  assert.equal(workers?.items.length, 3);
  assert.deepEqual(workers.items.map((i) => i.tone), ['ok', 'idle', 'err']);
  assert.equal(toolFormat.parseStatusList(JSON.stringify({ hello: 'world', count: 3 })), null);
});
