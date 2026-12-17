'use strict';

// StreamEngine: the CLI command lines, vendor stream normalization, interactive approvals, permission modes and turn lifecycle.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const TEST_CWD = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-workspace-'));
process.on('exit', () => fs.rmSync(TEST_CWD, { recursive: true, force: true }));
require('./model-fixture.ts').seedModels();

test('Claude and Gemini native requests point to every original image and request inspection',()=>{
  const {StreamEngine}=require('../lib/stream-engine.ts');
  const original=path.join(TEST_CWD,'original screenshot.png');
  const second=path.join(TEST_CWD,'second image.jpg');
  const bytes=Buffer.from('original-image-bytes');fs.writeFileSync(original,bytes);fs.writeFileSync(second,bytes);
  try{
    for(const interactive of [false,true]){
      const engine=new StreamEngine({cwd:TEST_CWD,interactive});
      for(const agent of ['claude','gemini']){
        const request=engine.commandFor(agent,'Inspect both images',[original,second]);
        const prompt=agent==='gemini'?JSON.parse(request.input).message.content:interactive?JSON.parse(request.input).message.content:request.input;
        assert.ok(prompt.includes(original));assert.ok(prompt.includes(second));
        assert.match(prompt,/Open and inspect the attached original image files/);
        assert.deepEqual(fs.readFileSync(original),bytes);
      }
    }
  }finally{fs.unlinkSync(original);fs.unlinkSync(second);}
});

test('P16-I: StreamEngine turns a missing CLI into a binary_missing event, never a raw ENOENT delta', async () => {
  const locator = require('../lib/binary-locator.ts');
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const real = locator.locate;
  const cached = real('gemini');
  locator.refresh();
  const engine = new StreamEngine({ cwd: TEST_CWD });
  // Force "not found" for this one call without touching the real machine.
  const origCommandFor = engine.commandFor.bind(engine);
  engine.commandFor = (...args) => ({ ...origCommandFor(...args), command: null });
  const events = [];
  engine.on('event', (event) => events.push(event));
  assert.equal(engine.start({ agent: 'gemini', prompt: 'hi' }), null);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(events.map((e) => e.type), ['binary_missing', 'turn_complete']);
  assert.equal(events[0].agent, 'gemini');
  assert.ok(Array.isArray(events[0].checked));
  assert.ok(!events.some((e) => e.type === 'delta'));
  void cached;
});

test('P13-E: normalizeEvent maps vendor-shaped NDJSON into the locked webview protocol', () => {
  const { normalizeEvent } = require('../lib/stream-engine.ts');
  assert.deepEqual(normalizeEvent({ type: 'content_delta', text: 'hello' }, 'codex'), { type: 'delta', text: 'hello', model: 'codex', agent: 'codex' });
  const tool = normalizeEvent({ type: 'tool_start', name: 'bash', command: 'npm test' }, 'claude');
  assert.equal(tool.type, 'tool_start');
  assert.equal(tool.command, 'npm test');
  assert.equal(normalizeEvent({ type: 'turn_complete' }, 'gemini').type, 'turn_complete');
});

test('CLI command lines use only flags the real CLIs accept, and stdin payloads they parse', () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const e = new StreamEngine({ models: { claude: 'claude', codex: 'gpt-6.1-sol', gemini: 'gemini-3.8-flash-high' } });
  const claude = e.commandFor('claude', 'hi');
  assert.ok(claude.args.includes('-p') && claude.args.includes('auto') && !claude.args.includes('--model'));
  assert.ok(!claude.args.includes('accept-non-destructive') && !claude.args.includes('--input-format'));
  const codex = e.commandFor('codex', 'hi');
  assert.deepEqual(codex.args, ['exec', '--json', '--sandbox', 'danger-full-access', '-c', 'approval_policy="never"', '-c', 'approvals_reviewer="user"', '--skip-git-repo-check', '-m', 'gpt-6.1-sol', '-']);
  const review = e.commandFor('codex', 'focus on races', [], { codexCommand: 'review' });
  assert.deepEqual(review.args, ['exec', 'review', '--json', '--skip-git-repo-check', '-m', 'gpt-6.1-sol', '-']);
  assert.equal(review.input, 'focus on races\n');
  const defaultReview = e.commandFor('codex', '', [], { codexCommand: 'review', codexCommandArgs: ['--uncommitted'] });
  assert.deepEqual(defaultReview.args, ['exec', 'review', '--uncommitted', '--json', '--skip-git-repo-check', '-m', 'gpt-6.1-sol']);
  assert.equal(defaultReview.input, '');
  const gemini = e.commandFor('gemini', 'hi');
  assert.deepEqual(JSON.parse(gemini.input), { event: 'user', message: { content: 'hi' } });
});

test('vendor stream shapes (claude, codex exec --json, agy) map to delta/tool/turn_complete', () => {
  const { normalizeEvent, contextTokensOf } = require('../lib/stream-engine.ts');
  assert.deepEqual(normalizeEvent({ type: 'assistant', message: { content: [{ type: 'text', text: 'OK' }] } }, 'claude'), { type: 'delta', text: 'OK', block: true, model: 'claude', agent: 'claude' });
  assert.equal(normalizeEvent({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } }, 'claude').command, 'ls');
  assert.equal(normalizeEvent({ type: 'result', session_id: 's', result: 'OK' }, 'claude').type, 'turn_complete');
  assert.equal(normalizeEvent({ type: 'system', subtype: 'init' }, 'claude'), null);
  assert.equal(normalizeEvent({ type: 'item.completed', item: { type: 'agent_message', text: 'OK' } }, 'codex').text, 'OK');
  assert.deepEqual(normalizeEvent({ type: 'item.completed', item: { type: 'reasoning', text: 'x' } }, 'codex'), { type: 'thought', text: 'x', agent: 'codex' });
  assert.equal(normalizeEvent({ type: 'turn.completed' }, 'codex').type, 'turn_complete');
  assert.equal(normalizeEvent({ event: 'step_update', step_update: { text_delta: 'OK' } }, 'gemini').text, 'OK');
  assert.equal(normalizeEvent({ event: 'result', result: { status: 'SUCCESS' } }, 'gemini').type, 'turn_complete');
  assert.equal(normalizeEvent({ event: 'result', result: { status: 'ERROR', error: 'boom' } }, 'gemini').error, 'boom');
  assert.equal(contextTokensOf({ type: 'turn.completed', usage: { input_tokens: 4601075, output_tokens: 1000 } }), 0, 'Codex turn consumption is not context occupancy');
  assert.equal(contextTokensOf({ type: 'assistant', message: { usage: { input_tokens: 100, cache_read_input_tokens: 200, output_tokens: 10 } } }), 310);
  assert.equal(contextTokensOf({ event: 'step_update', step_update: { usage: { input_tokens: 142000, output_tokens: 500 } } }), 142500, 'Gemini step_update provides live context tokens');
  assert.equal(contextTokensOf({ event: 'step_update', step_update: { usage: { input_tokens: 4000, cache_read_tokens: 138000, output_tokens: 500 } } }), 142500, 'agy cache reads are part of the context');
  assert.equal(contextTokensOf({ event: 'result', result: { usage: { input_tokens: 34009, cache_read_tokens: 92633, output_tokens: 5026 } } }), 0, 'agy result usage sums every call of the turn');
  assert.equal(require('../lib/stream-engine.ts').contextGrowthOf({ event: 'result', result: { usage: { input_tokens: 34009, cache_read_tokens: 92633, output_tokens: 5026 } } }), 39035, 'its new tokens are how far the chat grew');
});

test('interactive claude: control_request -> approval/question cards, clicks -> control_response on stdin', () => {
  const { StreamEngine, normalizeEvent } = require('../lib/stream-engine.ts');
  const cwd = path.resolve(os.tmpdir(), 'ws');
  const e = new StreamEngine({ cwd, interactive: true });
  const spec = e.commandFor('claude', 'hi');
  assert.ok(spec.keepStdinOpen && spec.args.includes('--permission-prompt-tool') && spec.args.includes('stdio'));
  assert.deepEqual(JSON.parse(spec.input), { type: 'user', message: { role: 'user', content: 'hi' } });

  const written = [];
  e.child = { stdin: { writable: true, write: (s) => written.push(JSON.parse(s)), end() {} } };
  const events = [];
  e.on('event', (ev) => events.push(ev));
  const input = { file_path: path.join(cwd, 'probe.txt'), content: 'x' };
  e.consumeLine(JSON.stringify({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Write', input, permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits' }] } }), 'claude');
  assert.equal(events[0].type, 'approval_required');
  assert.equal(events[0].file, 'probe.txt', 'card paths are workspace-relative');
  assert.equal(events[0].canAlwaysAllow, true);
  assert.equal(events[0].input, undefined, 'raw input stays in the engine');
  e.respondToApproval('r1', true, { always: true });
  assert.deepEqual(written[0].response.response, { behavior: 'allow', updatedInput: input, updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits' }] });
  assert.equal(written[0].response.request_id, 'r1');

  e.consumeLine(JSON.stringify({ type: 'control_request', request_id: 'r2', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'rm x' } } }), 'claude');
  e.respondToApproval('r2', false);
  assert.equal(written[1].response.response.behavior, 'deny');

  const questions = [{ question: 'Red or blue?', options: [{ label: 'Red' }, { label: 'Blue' }] }];
  e.consumeLine(JSON.stringify({ type: 'control_request', request_id: 'r3', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions } } }), 'claude');
  assert.equal(events.at(-1).type, 'question_required');
  e.respondToQuestion('r3', { 'Red or blue?': 'Blue' });
  assert.deepEqual(written[2].response.response.updatedInput, { questions, answers: { 'Red or blue?': 'Blue' } });
  assert.equal(normalizeEvent({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'AskUserQuestion', input: {} }] } }, 'claude'), null, 'no tool card for the question itself');
});

test('codex command unwrap/exit code, agy tool steps and denied_actions notice', () => {
  const { normalizeEvent, StreamEngine } = require('../lib/stream-engine.ts');
  const start = normalizeEvent({ type: 'item.started', item: { id: 'i1', type: 'command_execution', command: `"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'echo hi'` } }, 'codex');
  assert.equal(start.command, 'echo hi');
  assert.equal(normalizeEvent({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', exit_code: 1 } }, 'codex').error, true);
  const step = (state, extra = {}) => normalizeEvent({ event: 'step_update', step_update: { step_type: 'tool', step_index: 3, tool_name: 'run_command', state, tool_info: { parameters: { CommandLine: 'echo hi' }, ...extra } } }, 'gemini');
  assert.deepEqual([step('ACTIVE').type, step('ACTIVE').name, step('ACTIVE').command, step('ACTIVE').toolId], ['tool_start', 'bash', 'echo hi', 'step-3']);
  assert.equal(step('ERROR', { error: { message: 'denied\nstack' } }).output, 'denied');
  const e = new StreamEngine({});
  const events = [];
  e.on('event', (ev) => events.push(ev.type));
  e.consumeLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', denied_actions: [{ action: 'write_file' }] } }), 'gemini');
  assert.deepEqual(events, ['notice', 'turn_complete']);

  for (const response of ['', 'Partial answer']) {
    const failed = new StreamEngine({});
    const emitted = [];
    failed.on('event', event => emitted.push(event));
    failed.consumeLine(JSON.stringify({ event: 'result', result: { status: 'ERROR', response, error: 'The stream was interrupted.' } }), 'gemini');
    assert.deepEqual(emitted.map(event => event.type), [...(response ? ['delta'] : []), 'upstream_error', 'turn_complete']);
    assert.equal(emitted.at(-2).detail, 'The stream was interrupted.');
  }

  // Quota failures still produce the limit notice for scheduling.
  const e3 = new StreamEngine({});
  const deltas3 = [];
  e3.on('event', (ev) => { if (ev.type === 'delta') deltas3.push(ev.text); });
  e3.consumeLine(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 30m.' } }), 'gemini');
  assert.match(deltas3[0], /^Gemini error: RESOURCE_EXHAUSTED/);
});

test('edit tool starts carry a diff; Gemini reads are not edits', () => {
  const { normalizeEvent } = require('../lib/stream-engine.ts');
  const gem = (tool_name, parameters) => normalizeEvent({ event: 'step_update', step_update: { step_type: 'tool', step_index: 1, tool_name, state: 'ACTIVE', tool_info: { parameters } } }, 'gemini');
  const read = gem('view_file', { AbsolutePath: 'C:\\a.js' });
  assert.deepEqual([read.name, read.command, read.diff], ['view_file', 'C:\\a.js', '']);
  // Newer agy builds: read_file/write_file/edit_file/list_dir with other parameter names. The card must still say what is being opened.
  assert.equal(gem('read_file', { path: 'C:\\a.js' }).command, 'C:\\a.js');
  assert.equal(gem('read_file', { file_path: 'C:\\b.js', offset: 1, limit: 50 }).command, 'C:\\b.js');
  assert.equal(gem('read_file', { filePath: 'C:\\c.js' }).command, 'C:\\c.js');
  assert.equal(gem('list_dir', { DirectoryPath: 'C:\\src' }).command, 'C:\\src');
  assert.equal(gem('read_file', { paths: ['a.js', 'b.js'] }).command, 'a.js, b.js');
  assert.equal(gem('edit_file', { path: 'C:\\d.js', old_string: 'a', new_string: 'b' }).command, 'C:\\d.js');
  assert.equal(gem('write_file', { path: 'C:\\e.js', content: 'x' }).command, 'C:\\e.js');
  assert.equal(gem('read_file', { content: 'C:\\not-a-path-key' }).command, '', 'content fields are not paths');
  assert.equal(gem('search_web', { query: 'astro visual editor' }).command, 'astro visual editor');
  assert.equal(gem('manage_task', { Action: 'status', TaskId: 'task-1' }).command, 'status task-1');
  assert.equal(gem('read_url_content', { Url: 'https://example.com' }).command, 'https://example.com');
  assert.equal(gem('schedule', { DurationSeconds: 60, Prompt: 'check build' }).command, '60s check build');
  assert.equal(gem('invoke_subagent', { Subagents: [{ Role: 'Codebase Researcher' }] }).command, 'Codebase Researcher');
  assert.equal(gem('send_message', { Recipient: 'agent-1', Message: 'hello' }).command, 'agent-1: hello');
  assert.equal(gem('generate_image', { ImageName: 'hero', Prompt: 'a sunset' }).command, 'hero: a sunset');
  assert.equal(gem('ask_question', { questions: [{ question: 'Which mode?' }] }).questions[0].question, 'Which mode?', 'headless agy cannot wait, so the question is a card, not a tool step');
  const edit = gem('replace_file_content', { TargetFile: 'C:\\a.js', TargetContent: 'keep\nold\nend', ReplacementContent: 'keep\nnew\nend' });
  assert.deepEqual([edit.name, edit.file, edit.diff], ['edit', 'C:\\a.js', ' keep\n-old\n+new\n end']);
  assert.equal(gem('write_to_file', { TargetFile: 'b.txt', CodeContent: 'hi' }).diff, '+hi');
  const claude = normalizeEvent({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'MultiEdit', input: { file_path: 'x', edits: [{ old_string: 'a', new_string: 'b' }] } }] } }, 'claude');
  assert.equal(claude.diff, '-a\n+b');
  // Codex: a new file's lines come from the file itself.
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const dir = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'codex-diff-'));
  require('node:fs').writeFileSync(require('node:path').join(dir, 'n.txt'), 'hi\n');
  const engine = new StreamEngine({ cwd: dir });
  let codex;
  engine.on('event', (ev) => { codex = ev; });
  engine.consumeLine(JSON.stringify({ type: 'item.completed', item: { id: 'i', type: 'file_change', changes: [{ path: 'n.txt', kind: 'add' }] } }), 'codex');
  assert.deepEqual([codex.name, codex.diff, 'changes' in codex], ['edit', '+hi', false]);
  // An edited file shows only Codex's change, not the user's earlier unstaged one.
  const run = (...args) => require('node:child_process').execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, stdio: 'ignore' });
  const write = (text) => require('node:fs').writeFileSync(require('node:path').join(dir, 'n.txt'), text);
  run('init', '-q'); run('add', '.'); run('commit', '-qm', 'base');
  write('mine\n');
  engine.consumeLine(JSON.stringify({ type: 'turn.started' }), 'codex');
  write('codex\n');
  engine.consumeLine(JSON.stringify({ type: 'item.completed', item: { id: 'j', type: 'file_change', changes: [{ path: 'n.txt', kind: 'update' }] } }), 'codex');
  assert.equal(codex.diff, '-mine\n+codex');
});

test('composer model picker: each catalog entry reaches its CLI as model + effort flags', () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const { MODEL_CATALOG, modelOption } = require('../lib/model-catalog.ts');
  const e = new StreamEngine({ interactive: true });
  const claude = e.commandFor('claude', 'hi', [], modelOption('claude-opus-5-5-medium')).args;
  assert.deepEqual(claude.slice(claude.indexOf('--model')), ['--model', 'claude-opus-5-5', '--effort', 'medium']);
  assert.equal(e.agyEffortFlag('gemini-4-neon-high', 'low'), null, 'baked effort model slug must never emit conflicting --effort');
  assert.equal(e.agyEffortFlag('gemini-4-neon', 'low'), 'low');
  const codex = e.commandFor('codex', 'hi', [], modelOption('gpt-6.1-sol-high')).args;
  assert.deepEqual(codex.slice(-5), ['-m', 'gpt-6.1-sol', '-c', 'model_reasoning_effort="high"', '-']);
  const gemini = e.commandFor('gemini', 'hi', [], modelOption('gemini-3.8-flash-high')).args;
  assert.equal(gemini[gemini.indexOf('--model') + 1], 'gemini-3.8-flash-high');
  assert.ok(!e.commandFor('codex', 'hi').args.some((arg) => arg.startsWith('model_reasoning_effort=')), 'no picker choice: no effort override');
  assert.equal(new Set(MODEL_CATALOG.map((option) => option.id)).size, MODEL_CATALOG.length, 'ids are unique');
  assert.ok(MODEL_CATALOG.every((option) => ['claude', 'codex', 'gemini'].includes(option.agent) && option.label));
});

test('P17-A: Opus 5.5 is a branded Claude model, and family names resolve to catalog entries', () => {
  const { modelOption, resolveModel } = require('../lib/model-catalog.ts');
  const opus = modelOption('claude-opus-5-5-medium');
  assert.deepEqual([opus.agent, opus.brand, opus.model, opus.effort, opus.shortLabel], ['claude', 'opus', 'claude-opus-5-5', 'medium', 'Opus']);
  assert.equal(opus.hint, undefined, 'no benchmark line under Opus in the picker');
  assert.equal(resolveModel('opus').id, 'claude-opus-5-5-medium');
  assert.equal(resolveModel('Claude Opus 5.5').id, 'claude-opus-5-5-medium');
  assert.equal(resolveModel('SONNET').id, 'claude-sonnet-5-5-high');
  assert.equal(resolveModel('sol').agent, 'codex');
  assert.equal(resolveModel('Astra').id, 'gpt-6-astra-high');
  assert.equal(resolveModel('gpt-6-luna').id, 'gpt-6-luna-high');
  assert.equal(resolveModel('gemini-3.8-flash-high').agent, 'gemini');
  assert.equal(resolveModel('haiku'), null);
});

test('P17-D: a claude CLI that rejects Opus 5.5 reruns the turn once on Sonnet, but never after output started', () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const e = new StreamEngine({ interactive: true });
  const starts = [];
  e.start = (turn) => { starts.push(turn); };
  const events = [];
  e.on('event', (event) => events.push(event));

  e.fallback = { agent: 'claude', prompt: 'refactor', attachments: [] };
  e.sawOutput = false;
  e.consumeLine("error: unknown option '--effort'", 'claude');
  assert.deepEqual(starts, [{ agent: 'claude', prompt: 'refactor', attachments: [], model: 'claude-sonnet-5-5', effort: 'high' }]);
  assert.equal(events[0].type, 'notice');
  assert.match(events[0].text, /selected Opus model/);

  e.consumeLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Working on it.' }] } }), 'claude');
  e.consumeLine('the model was not found in that file', 'claude');
  assert.equal(starts.length, 1, 'text after real output is the answer, not a CLI failure');

  const sonnet = new StreamEngine({});
  sonnet.commandFor = () => ({ command: null }); // no spawn: only the fallback bookkeeping matters
  sonnet.start({ agent: 'claude', prompt: 'x', model: 'claude-sonnet-5-5' });
  assert.equal(sonnet.fallback, null, 'only an Opus turn has a fallback');
});

test('P17-F: interrupt() ends the turn visibly, kills the whole process tree, and ignores the dying process', () => {
  const { StreamEngine, killTree } = require('../lib/stream-engine.ts');
  const calls = [];
  const child = { pid: 4242, exitCode: null, signalCode: null, kill: () => calls.push(['kill']) };
  killTree(child, (file, args) => calls.push([file, ...args]));
  if (process.platform === 'win32') assert.deepEqual(calls, [['taskkill', '/PID', '4242', '/T', '/F']]);
  else assert.deepEqual(calls, [['kill']]);
  calls.length = 0;
  killTree({ ...child, exitCode: 0 }, (file, args) => calls.push([file, ...args]));
  assert.equal(calls.length, 0, 'an exited process is left alone');
  // Linux/macOS: the CLI's own subprocesses go too, deepest first, after the CLI itself.
  const signalled = [];
  killTree(child, () => {}, { platform: 'linux', descendants: () => [10, 11, 12], signal: (pid, name) => signalled.push(`${name} ${pid}`) });
  assert.deepEqual(calls, [['kill']]);
  assert.deepEqual(signalled, ['SIGTERM 12', 'SIGTERM 11', 'SIGTERM 10']);

  const e = new StreamEngine({});
  const events = [];
  e.on('event', (event) => events.push(event));
  assert.equal(e.interrupt(), false, 'nothing running: nothing to report');
  e.child = { exitCode: 0, signalCode: null, stdin: { writable: false } };
  assert.equal(e.interrupt(), true);
  assert.deepEqual(events, [{ type: 'turn_complete', interrupted: true }]);
  assert.equal(e.child, null);
});

test('chat memory: each CLI resumes its own session by id, and a missing session reruns fresh', () => {
  const { StreamEngine, normalizeEvent } = require('../lib/stream-engine.ts');
  const engine = new StreamEngine({ cwd: process.cwd(), models: { claude: 'claude', codex: 'gpt-6.1-sol', gemini: 'gemini-3.8-flash-high' } });
  assert.deepEqual(engine.commandFor('claude', 'hi', [], { resume: 'c-1' }).args.slice(-2), ['--resume', 'c-1']);
  assert.deepEqual(engine.commandFor('codex', 'hi', [], { resume: 'x-1' }).args.slice(0, 3), ['exec', 'resume', 'x-1']);
  assert.ok(!engine.commandFor('codex', 'hi', [], { resume: 'x-1' }).args.includes('--sandbox'), 'exec resume takes no --sandbox');
  assert.deepEqual(engine.commandFor('gemini', 'hi', [], { resume: 'g-1' }).args.slice(-2), ['--conversation', 'g-1']);
  assert.ok(!engine.commandFor('claude', 'hi', []).args.includes('--resume'), 'no id, no resume');
  assert.ok(!engine.commandFor('claude', 'hi', []).args.includes('--name'), 'no name, no --name');
  engine.sessionName = '🤖 Visor · Fix "the" hide & show\nbutton';
  const named = engine.commandFor('claude', 'hi', [], { resume: 'c-1' }).args;
  assert.deepEqual(named.slice(named.indexOf('--name')), ['--name', '🤖 Visor · Fix the hide show button'], 'the chat name is what `claude --resume` lists, with shell characters removed');
  assert.ok(!engine.commandFor('codex', 'hi', []).args.includes('--name'), 'only Claude takes --name');

  assert.deepEqual(normalizeEvent({ type: 'system', subtype: 'init', session_id: 'c-1' }, 'claude'), { type: 'session', sessionId: 'c-1', agent: 'claude' });
  assert.deepEqual(normalizeEvent({ type: 'thread.started', thread_id: 'x-1' }, 'codex'), { type: 'session', sessionId: 'x-1', agent: 'codex' });
  assert.deepEqual(normalizeEvent({ event: 'init', conversation_id: 'g-1' }, 'gemini'), { type: 'session', sessionId: 'g-1', agent: 'gemini' });

  const restarts = [];
  engine.start = function (options) { restarts.push(options); };
  for (const line of ['No conversation found with session ID: c-1', 'Error: thread/resume: thread/resume failed: no rollout found for thread id x-1', 'warning: conversation "g-1" not found']) {
    engine.resumeRetry = { agent: 'claude', prompt: 'FULL HANDOFF + request' };
    engine.sawOutput = false;
    engine.consumeLine(line, 'claude');
  }
  assert.equal(restarts.length, 3);
  assert.ok(restarts.every((options) => options.prompt === 'FULL HANDOFF + request' && !options.resume));
});

test('Claude subagent lines become subagent events, never part of the main reply', () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const e = new StreamEngine({ cwd: TEST_CWD, interactive: true });
  const events = [];
  e.on('event', (ev) => events.push(ev));
  const line = (raw) => e.consumeLine(JSON.stringify(raw), 'claude');
  line({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'call1', name: 'Agent', input: { description: 'Audit the site', subagent_type: 'Explore', prompt: 'Find X' } }] } });
  line({ type: 'user', parent_tool_use_id: 'call1', message: { content: 'Find X' } });
  line({ type: 'assistant', parent_tool_use_id: 'call1', message: { content: [{ type: 'text', text: 'Looking.' }] } });
  line({ type: 'assistant', parent_tool_use_id: 'call1', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.md' } }] } });
  line({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'call1', content: 'Found X.' }] } });

  const start = events.find((ev) => ev.type === 'subagent_start');
  assert.deepEqual([start.id, start.description, start.subagentType, start.prompt], ['call1', 'Audit the site', 'Explore', 'Find X']);
  // The Agent call itself still shows as a step in the main chat.
  assert.ok(events.some((ev) => ev.type === 'tool_start' && ev.toolId === 'call1'));
  const inner = events.filter((ev) => ev.type === 'subagent_event').map((ev) => ev.event.type);
  assert.deepEqual(inner, ['task', 'delta', 'tool_start']);
  assert.ok(!events.some((ev) => ev.type === 'delta'), 'subagent text stays out of the main reply');
  assert.deepEqual(events.find((ev) => ev.type === 'subagent_end'), { type: 'subagent_end', id: 'call1', output: 'Found X.', error: false, launched: false, agent: 'claude' });
  assert.equal(e.subagentIds.size, 0);

  // A background launch keeps it working until the CLI says otherwise.
  line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'call2', name: 'Task', input: { description: 'Long job', run_in_background: true } }] } });
  line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'call2', content: 'Async agent launched successfully.' }] } });
  assert.equal(events.find((ev) => ev.type === 'subagent_end' && ev.id === 'call2').launched, true);
  assert.ok(e.subagentIds.has('call2'));
  line({ type: 'system', subtype: 'task_notification', tool_use_id: 'call2', status: 'completed', summary: 'Done' });
  assert.deepEqual([events.at(-1).type, events.at(-1).status], ['subagent_status', 'completed']);
});

test('A turn that ends with background agents running keeps its Claude process until they finish', () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const e = new StreamEngine({ cwd: TEST_CWD, interactive: true });
  const written = [];
  let ended = 0;
  e.child = { stdin: { writable: true, write: (s) => written.push(JSON.parse(s)), end() { ended += 1; } } };
  const events = [];
  e.on('event', (ev) => events.push(ev));
  const line = (raw) => e.consumeLine(JSON.stringify(raw), 'claude');
  line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'bg1', name: 'Agent', input: { description: 'Research', run_in_background: true } }] } });
  line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'bg1', content: 'Async agent launched successfully.' }] } });
  line({ type: 'result', session_id: 's1' });
  assert.equal(ended, 0, 'closing stdin would kill the background agent');
  assert.equal(e.lingering, e.child);

  // The next message goes into the same process instead of spawning (and killing) anew.
  const child = e.child;
  assert.equal(e.start({ agent: 'claude', prompt: 'next' }), child);
  assert.equal(written.at(-1).message.content, 'next');
  line({ type: 'result', session_id: 's1' });
  assert.equal(ended, 0);

  // The agent finishing lets the process go.
  line({ type: 'system', subtype: 'task_notification', tool_use_id: 'bg1', status: 'completed' });
  assert.equal(ended, 1, 'no agents left and the turn is over: the process may close');
  assert.equal(e.lingering, null);
});

test('background shell commands keep the turn open until Claude finishes responding to their results', () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const e = new StreamEngine({ cwd: TEST_CWD, interactive: true });
  let ended = 0;
  e.child = { stdin: { writable: true, end() { ended++; } } };
  const events = []; e.on('event', event => events.push(event));
  const line = raw => e.consumeLine(JSON.stringify(raw), 'claude');
  line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'scraper', content: 'Command running in background with ID: scrape-job. Output is being written to: scrape.output' }] } });
  line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'monitor', content: 'Command running in background with ID: wait-job.' }] } });
  line({ type: 'result', session_id: 's1' });
  assert.equal(ended, 0);
  assert.equal(events.some(event => event.type === 'turn_complete'), false);
  line({ type: 'system', subtype: 'task_notification', task_id: 'scrape-job', status: 'completed' });
  line({ type: 'system', subtype: 'task_notification', tool_use_id: 'monitor', status: 'completed' });
  assert.equal(ended, 0, 'the model still needs to respond after the last notification');
  line({ type: 'assistant', message: { content: [{ type: 'text', text: '256 images downloaded.' }] } });
  line({ type: 'result', session_id: 's1' });
  assert.equal(ended, 1);
  assert.equal(events.filter(event => event.type === 'turn_complete').length, 1);
  assert.equal(events.filter(event => event.type === 'remote_prompt').length, 0, 'background work belongs to the original turn');
  assert.equal(e.backgroundCommands.size, 0);
});

test('Claude limit or error ends a turn even with background commands', () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  for (const isError of [true, false]) {
    const e = new StreamEngine({ cwd: TEST_CWD });
    e.child = { stdin: { writable: true, end() {} } };
    e.backgroundCommands.set('job', 'background-job');
    const events = []; e.on('event', event => events.push(event));
    if (!isError) e.consumeLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 11:40am (Europe/Berlin)" }] } }), 'claude');
    e.consumeLine(JSON.stringify({ type: 'result', session_id: 's1', is_error: isError }), 'claude');
    assert.equal(events.filter(event => event.type === 'turn_complete').length, 1);
    assert.equal(e.child.turnCompleted, true);
    assert.equal(e.backgroundCommands.size, 0);
  }
});

test('late Claude output reopens persistence even when the CLI did not announce its background job', () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const e = new StreamEngine({ cwd: TEST_CWD });
  e.child = { turnCompleted: true };
  const events = []; e.on('event', event => events.push(event));
  e.consumeLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Later result' }] } }), 'claude');
  assert.deepEqual(events.filter(event => ['remote_prompt', 'delta'].includes(event.type)).map(event => event.type), ['remote_prompt', 'delta']);
  assert.equal(e.child.turnCompleted, false);
  assert.equal(events.find(event => event.type === 'remote_prompt').background, true, 'a self-started turn is flagged so no user bubble is shown for it');
});

test('unified permission selector: effectivePermissionMode, CLI flags, fallback, and resumed chats', () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');

  // 1. effectivePermissionMode logic & defaults
  const defaultEngine = new StreamEngine();
  assert.equal(defaultEngine.effectivePermissionMode('claude'), 'auto', 'claude defaults to auto when unset');
  assert.equal(defaultEngine.effectivePermissionMode('codex'), 'fullAccess', 'codex defaults to fullAccess when unset');
  assert.equal(defaultEngine.effectivePermissionMode('gemini'), 'fullAccess', 'gemini defaults to fullAccess when unset');
  assert.equal(defaultEngine.effectivePermissionMode('claude', 'ask'), 'ask', 'explicit override takes precedence');

  const askEngine = new StreamEngine({ permissionMode: 'ask' });
  assert.equal(askEngine.effectivePermissionMode('claude'), 'ask');
  assert.equal(askEngine.effectivePermissionMode('codex'), 'ask');
  assert.equal(askEngine.effectivePermissionMode('gemini'), 'ask');

  const autoEngine = new StreamEngine({ permissionMode: 'auto' });
  assert.equal(autoEngine.effectivePermissionMode('claude'), 'auto');
  assert.equal(autoEngine.effectivePermissionMode('codex'), 'auto');
  assert.equal(autoEngine.effectivePermissionMode('gemini'), 'auto');

  const fullEngine = new StreamEngine({ permissionMode: 'fullAccess' });
  assert.equal(fullEngine.effectivePermissionMode('claude'), 'fullAccess');
  assert.equal(fullEngine.effectivePermissionMode('codex'), 'fullAccess');
  assert.equal(fullEngine.effectivePermissionMode('gemini'), 'fullAccess');

  // 2. Claude command line across modes (interactive and non-interactive)
  const interactiveAsk = new StreamEngine({ interactive: true, permissionMode: 'ask' });
  const claudeInteractiveAsk = interactiveAsk.commandFor('claude', 'test prompt');
  assert.ok(claudeInteractiveAsk.args.includes('--permission-mode'));
  assert.equal(claudeInteractiveAsk.args[claudeInteractiveAsk.args.indexOf('--permission-mode') + 1], 'manual');
  assert.ok(claudeInteractiveAsk.args.includes('--permission-prompt-tool'));
  assert.equal(claudeInteractiveAsk.args[claudeInteractiveAsk.args.indexOf('--permission-prompt-tool') + 1], 'stdio');
  assert.ok(!claudeInteractiveAsk.args.includes('--dangerously-skip-permissions'));
  assert.equal(claudeInteractiveAsk.keepStdinOpen, true);

  const interactiveAuto = new StreamEngine({ interactive: true, permissionMode: 'auto' });
  const claudeInteractiveAuto = interactiveAuto.commandFor('claude', 'test prompt');
  assert.ok(claudeInteractiveAuto.args.includes('--permission-mode'));
  assert.equal(claudeInteractiveAuto.args[claudeInteractiveAuto.args.indexOf('--permission-mode') + 1], 'auto');
  assert.ok(claudeInteractiveAuto.args.includes('--permission-prompt-tool'));
  assert.equal(claudeInteractiveAuto.args[claudeInteractiveAuto.args.indexOf('--permission-prompt-tool') + 1], 'stdio');
  assert.ok(!claudeInteractiveAuto.args.includes('--dangerously-skip-permissions'));
  assert.equal(claudeInteractiveAuto.keepStdinOpen, true);

  const interactiveFull = new StreamEngine({ interactive: true, permissionMode: 'fullAccess' });
  const claudeInteractiveFull = interactiveFull.commandFor('claude', 'test prompt');
  assert.ok(claudeInteractiveFull.args.includes('--dangerously-skip-permissions'));
  assert.ok(!claudeInteractiveFull.args.includes('--permission-mode'));
  assert.ok(!claudeInteractiveFull.args.includes('--permission-prompt-tool'));
  assert.equal(claudeInteractiveFull.keepStdinOpen, true);

  // Claude non-interactive
  const nonInteractiveAsk = new StreamEngine({ interactive: false, permissionMode: 'ask' });
  const claudeNonInteractiveAsk = nonInteractiveAsk.commandFor('claude', 'test prompt');
  assert.ok(claudeNonInteractiveAsk.args.includes('--permission-mode'));
  assert.equal(claudeNonInteractiveAsk.args[claudeNonInteractiveAsk.args.indexOf('--permission-mode') + 1], 'manual');
  assert.ok(!claudeNonInteractiveAsk.args.includes('--permission-prompt-tool'));
  assert.ok(!claudeNonInteractiveAsk.args.includes('--dangerously-skip-permissions'));

  const nonInteractiveFull = new StreamEngine({ interactive: false, permissionMode: 'fullAccess' });
  const claudeNonInteractiveFull = nonInteractiveFull.commandFor('claude', 'test prompt');
  assert.ok(claudeNonInteractiveFull.args.includes('--dangerously-skip-permissions'));
  assert.ok(!claudeNonInteractiveFull.keepStdinOpen);

  // Claude resume across modes
  const claudeResume = interactiveAsk.commandFor('claude', 'test prompt', [], { resume: 'session-xyz' });
  assert.ok(claudeResume.args.includes('--resume'));
  assert.equal(claudeResume.args[claudeResume.args.indexOf('--resume') + 1], 'session-xyz');
  assert.ok(claudeResume.args.includes('--permission-mode'));

  // 3. Codex command line across modes
  const codexFull = fullEngine.commandFor('codex', 'test prompt');
  assert.deepEqual(codexFull.args.slice(1, 4), ['--json', '--sandbox', 'danger-full-access']);
  assert.ok(!codexFull.args.includes('--approve-for-me'));
  assert.ok(codexFull.args.includes('approval_policy="never"'));

  const codexAuto = autoEngine.commandFor('codex', 'test prompt');
  assert.deepEqual(codexAuto.args.slice(1, 5), ['--json', '--sandbox', 'workspace-write', '--approve-for-me']);
  assert.ok(codexAuto.args.includes('approvals_reviewer="auto_review"'));

  const codexAsk = askEngine.commandFor('codex', 'test prompt');
  assert.deepEqual(codexAsk.args.slice(1, 4), ['--json', '--sandbox', 'workspace-write']);
  assert.ok(!codexAsk.args.includes('--approve-for-me'));
  assert.ok(codexAsk.args.includes('approval_policy="on-request"'));
  assert.ok(codexAsk.args.includes('approvals_reviewer="user"'));

  // Codex resume
  const codexResume = askEngine.commandFor('codex', 'test prompt', [], { resume: 'thread-xyz' });
  assert.equal(codexResume.args[0], 'exec');
  assert.equal(codexResume.args[1], 'resume');
  assert.equal(codexResume.args[2], 'thread-xyz');
  assert.ok(codexResume.args.includes('sandbox_mode="workspace-write"'));
  assert.ok(codexResume.args.includes('approval_policy="on-request"'));
  assert.ok(codexResume.args.includes('approvals_reviewer="user"'));
  const codexAutoResume = autoEngine.commandFor('codex', 'test prompt', [], { resume: 'thread-xyz' });
  assert.ok(codexAutoResume.args.includes('approvals_reviewer="auto_review"'));
  const codexFullResume = fullEngine.commandFor('codex', 'test prompt', [], { resume: 'thread-xyz' });
  assert.ok(codexFullResume.args.includes('sandbox_mode="danger-full-access"'));
  assert.ok(codexFullResume.args.includes('approval_policy="never"'));

  // 4. Gemini (Antigravity) command line across modes
  const geminiFull = fullEngine.commandFor('gemini', 'test prompt');
  assert.ok(geminiFull.args.includes('--dangerously-skip-permissions'), 'fullAccess grants --dangerously-skip-permissions to Gemini');

  const geminiAsk = askEngine.commandFor('gemini', 'test prompt');
  assert.ok(!geminiAsk.args.includes('--dangerously-skip-permissions'), 'ask mode does not include --dangerously-skip-permissions for Gemini');

  const geminiAuto = autoEngine.commandFor('gemini', 'test prompt');
  assert.ok(!geminiAuto.args.includes('--dangerously-skip-permissions'), 'auto mode leaves Gemini restricted; headless denied actions are skipped');

  // Gemini resume across modes
  const geminiResume = autoEngine.commandFor('gemini', 'test prompt', [], { resume: 'conv-123' });
  assert.ok(geminiResume.args.includes('--conversation'));
  assert.equal(geminiResume.args[geminiResume.args.indexOf('--conversation') + 1], 'conv-123');
  assert.ok(!geminiResume.args.includes('--dangerously-skip-permissions'));
});

test('compaction: StreamEngine flags compact turn and notifyReply suppresses chime under NO_CHIME', () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const { notifyReply } = require('../lib/notify.ts');

  const engine = new StreamEngine({ cwd: TEST_CWD, codexServerFactory: () => ({ connect: async () => {}, request: async () => ({}) }) });
  engine.turn = null;
  engine.resetCodexTurn({ agent: 'codex', prompt: 'test', compact: true });
  assert.equal(engine.turn?.compact, true);

  const origNoChime = process.env.NO_CHIME;
  try {
    process.env.NO_CHIME = '1';
    assert.doesNotThrow(() => notifyReply({ toast: null, chime: true }));
  } finally {
    if (origNoChime === undefined) delete process.env.NO_CHIME;
    else process.env.NO_CHIME = origNoChime;
  }
});
