'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const providers = require('../lib/providers/index.js');
const grok = require('../lib/providers/grok.js');
const { normalizeEvents } = require('../lib/stream-engine.js');
const unrenderedTracker = require('../lib/unrendered-tracker.js');
const { subscriptionBilled } = require('../lib/billing-mode.js');
const { fixerSpec, researchSpec, parseLine } = require('../lib/investigation-fixer.js');
const { chatTotal } = require('../lib/api-cost.js');

test('grok provider is registered and passes validation', () => {
  assert.equal(providers.has('grok'), true);
  assert.deepEqual(providers.validate(grok), []);
  assert.equal(grok.optional, true);
  assert.equal(grok.terminalLogin, true);
  assert.equal(grok.watchSignIn, true);
  assert.equal(grok.nativeAutoCompaction, true);
  assert.equal(grok.headlessApprovals, false);
});

test('grok authStatus interprets logged-in, logged-out, and broken output', () => {
  assert.equal(grok.authStatus.interpret({ ok: true, stdout: 'You are logged in with grok.com.\n\nDefault model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n', stderr: '' }), 'connected');
  assert.equal(grok.authStatus.interpret({ ok: true, stdout: 'You are not authenticated.\n\nDefault model: grok-4.6\n', stderr: '' }), 'signin');
  assert.equal(grok.authStatus.interpret({ ok: false, stdout: '', stderr: 'Cannot find module something' }), 'broken');
});

test('grok parseModels parses free-tier and multi-model listings', () => {
  const single = grok.parseModels('You are logged in with grok.com.\n\nDefault model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n');
  assert.deepEqual(single, [
    { id: 'grok-4.7', agent: 'grok', model: 'grok-4.7', effort: null, label: 'Grok 4.7', isDefault: true },
  ]);

  const multi = grok.parseModels('Default model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n');
  assert.equal(multi.length, 2);
  assert.equal(multi[0].isDefault, true);
  assert.equal(multi[1].model, 'grok-4.5');
  assert.equal(multi[1].label, 'Grok 4.5');
  assert.equal(multi[1].isDefault, false);
});

test('grok commandFor passes prompt via stdin and maps permissions, model, effort, resume', () => {
  const spec = grok.commandFor({
    command: '/usr/bin/grok',
    fullPrompt: 'update the changelog',
    model: 'grok-4.7',
    effort: 'high',
    resume: '01a2369d-8257-74c3-829a-8692fb4776ec',
    permissionMode: 'fullAccess',
    cwd: '/repo',
    choice: {},
  });
  assert.equal(spec.command, '/usr/bin/grok');
  assert.equal(spec.input, 'update the changelog\n');
  assert.deepEqual(spec.args, [
    '-p', '--output-format', 'streaming-json', '--no-auto-update',
    '-m', 'grok-4.7',
    '--reasoning-effort', 'high',
    '--resume', '01a2369d-8257-74c3-829a-8692fb4776ec',
    '--cwd', '/repo',
    '--always-approve',
  ]);

  const planSpec = grok.commandFor({ command: 'grok', fullPrompt: 'plan', permissionMode: 'fullAccess', choice: { planMode: true } });
  assert.ok(planSpec.args.includes('--permission-mode'));
  assert.ok(planSpec.args.includes('plan'));
  assert.ok(!planSpec.args.includes('--always-approve'));
});

test('grok normalizeEvents maps real streaming-json thoughts, tools, diffs, progress, usage, and end cleanly', () => {
  // Thought & text
  assert.deepEqual(normalizeEvents({ type: 'thought', data: 'Checking file' }, 'grok'), [{ type: 'thought', text: 'Checking file', agent: 'grok' }]);
  assert.deepEqual(normalizeEvents({ type: 'text', data: 'Done.' }, 'grok'), [{ type: 'delta', text: 'Done.', model: 'grok', agent: 'grok' }]);

  // read_file
  const readStart = normalizeEvents({
    type: 'tool_call',
    toolCallId: 'c1',
    title: 'read_file',
    kind: 'read',
    status: 'pending',
    toolName: 'read_file',
    rawInput: { target_file: '/repo/a.js' },
    content: [],
    locations: [],
  }, 'grok');
  assert.equal(readStart[0].type, 'tool_start');
  assert.equal(readStart[0].name, 'read_file');
  assert.equal(readStart[0].file, '/repo/a.js');
  assert.equal(readStart[0].command, '/repo/a.js');

  // run_terminal_command + live progress + completion
  const bashStart = normalizeEvents({
    type: 'tool_call',
    toolCallId: 'c2',
    title: 'run_terminal_command',
    kind: 'execute',
    status: 'pending',
    toolName: 'run_terminal_command',
    rawInput: { command: 'echo grok-ok', description: 'Print grok-ok' },
  }, 'grok');
  assert.equal(bashStart[0].name, 'bash');
  assert.equal(bashStart[0].command, 'echo grok-ok');
  assert.equal(bashStart[0].summary, 'Print grok-ok');

  const bashProgress = normalizeEvents({
    type: 'tool_call_update',
    toolCallId: 'c2',
    status: 'in_progress',
    content: [{ type: 'content', content: { type: 'text', text: 'grok-ok\n' } }],
    rawOutput: { type: 'Bash', output_for_prompt: 'grok-ok\n', exit_code: 0 },
  }, 'grok');
  assert.deepEqual(bashProgress, [{ type: 'tool_progress', toolId: 'c2', output: 'grok-ok\n', agent: 'grok' }]);

  const bashEnd = normalizeEvents({
    type: 'tool_call_update',
    toolCallId: 'c2',
    status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: 'grok-ok\n' } }],
    rawOutput: { type: 'Bash', exit_code: 0 },
  }, 'grok');
  assert.equal(bashEnd[0].type, 'tool_end');
  assert.equal(bashEnd[0].error, false);
  assert.equal(bashEnd[0].output, 'grok-ok\n');

  // search_replace with rich diff block
  const editStart = normalizeEvents({
    type: 'tool_call',
    toolCallId: 'c3',
    title: 'search_replace',
    kind: 'edit',
    toolName: 'search_replace',
    rawInput: { file_path: '/repo/a.txt', old_string: 'beta', new_string: 'BETA' },
  }, 'grok');
  assert.equal(editStart[0].name, 'edit');
  assert.equal(editStart[0].file, '/repo/a.txt');
  assert.match(editStart[0].diff, /-beta/);
  assert.match(editStart[0].diff, /\+BETA/);

  const editEnd = normalizeEvents({
    type: 'tool_call_update',
    toolCallId: 'c3',
    status: 'completed',
    content: [{
      type: 'diff',
      path: '/repo/a.txt',
      oldText: 'beta',
      newText: 'BETA',
      _meta: { details: [{ old_string: 'beta', new_string: 'BETA', context_before: 'alpha\n', context_after: 'gamma\n' }] },
    }],
  }, 'grok');
  assert.equal(editEnd[0].type, 'tool_end');
  assert.equal(editEnd[0].file, '/repo/a.txt');
  assert.match(editEnd[0].diff, / alpha/);
  assert.match(editEnd[0].diff, /-beta/);
  assert.match(editEnd[0].diff, /\+BETA/);
  assert.match(editEnd[0].diff, / gamma/);

  // Usage + End (session + turn_complete + costUsd)
  const usageEv = normalizeEvents({
    type: 'usage',
    usage: { input_tokens: 459, output_tokens: 85, cache_read_input_tokens: 19456, cache_creation_input_tokens: 0 },
  }, 'grok');
  assert.deepEqual(usageEv, [{ type: 'usage', agent: 'grok', contextTokens: 20000 }]);

  const endEvs = normalizeEvents({
    type: 'end',
    stopReason: 'end_turn',
    sessionId: 'sess-123',
    total_cost_usd: 0.038072,
    usage: { input_tokens: 11431, cache_read_input_tokens: 28032, cache_creation_input_tokens: 0, output_tokens: 199 },
  }, 'grok');
  assert.deepEqual(endEvs, [
    { type: 'session', sessionId: 'sess-123', agent: 'grok' },
    { type: 'turn_complete', agent: 'grok', costUsd: 0.038072 },
  ]);

  // Usage counts & API cost
  const finalCounts = grok.usage({
    type: 'end',
    usage: { input_tokens: 11431, cache_read_input_tokens: 28032, cache_creation_input_tokens: 0, output_tokens: 199 },
  });
  assert.equal(finalCounts.final, true);
  assert.equal(finalCounts.input, 39463);
  assert.equal(finalCounts.output, 199);
  assert.equal(chatTotal({ agent: 'grok', messages: [{ role: 'assistant', agent: 'grok', costUsd: 0.038072 }] }), 0.038072);

  // Benign events produce zero unrendered gaps
  assert.equal(unrenderedTracker.inspect('grok', { type: 'available_commands', tools: ['read_file'] }, null), null);
  assert.equal(unrenderedTracker.inspect('grok', { type: 'tool_call_update', toolCallId: 'c1', status: null, locations: [] }, null), null);
});

test('grok billing mode and investigation-fixer parseLine work', () => {
  assert.equal(subscriptionBilled('grok', { env: {}, readFile: () => ({ 'https://auth.x.ai::id': {} }) }), true);
  assert.equal(subscriptionBilled('grok', { env: { XAI_API_KEY: 'xai-test' }, readFile: () => null }), false);

  const state = {};
  parseLine(JSON.stringify({ type: 'text', data: 'Hello ' }), state, 'grok');
  parseLine(JSON.stringify({ type: 'text', data: 'world' }), state, 'grok');
  parseLine(JSON.stringify({ type: 'end', usage: { input_tokens: 100, output_tokens: 20 } }), state, 'grok');
  assert.equal(state.reply, 'Hello world');
  assert.equal(state.errored, false);
  assert.equal(state.tokens, 120);
  assert.equal(typeof fixerSpec, 'function');
  assert.equal(typeof researchSpec, 'function');
});
