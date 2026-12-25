'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// The vendor CLIs are never started: their locations are faked before the recipes load, and the worker runs a stand-in script.
const locator = require('../lib/binary-locator.ts');
locator.locate = (agent) => ({ agent, path: `C:\\fake\\${agent}.exe`, checked: [] });
const { researchSpec, fixerSpec, parseLine, projectListing } = require('../lib/investigation-fixer.ts');
const agent = require('../lib/clanker-agent.ts');

const SPEC = path.join(__dirname, 'clanker-agent-spec.ts');
const made = [];
const tmp = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agent-')); made.push(dir); return dir; };
// Jobs started here are indexed under <CLANKER_HOME>/jobs/<chat>. Without this, a test run inside a Clanker chat (which exports
// CLANKER_CHAT_ID) listed every fake job in that chat's real agents chip: 47 runs left 376 "agents" in one chat.
const TEST_HOME = tmp();
const TEST_CHAT = 'clanker-agent-test-chat';
process.env.CLANKER_HOME = TEST_HOME;
process.env.CLANKER_CHAT_ID = TEST_CHAT;
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const entry = (agentId, id, label, extra = {}) => ({ id, agent: agentId, model: id, effort: null, label, company: { claude: 'Anthropic', codex: 'OpenAI', gemini: 'Google' }[agentId], ...extra });
const CATALOG = [
  entry('gemini', 'gemini-4-argon-low', 'Gemini 4 Argon Low'), entry('gemini', 'gemini-4-argon-medium', 'Gemini 4 Argon Medium'), entry('gemini', 'gemini-4-argon-high', 'Gemini 4 Argon High'),
  entry('gemini', 'gemini:claude-sonnet-5-5-medium', 'Claude Sonnet 5.5 Medium', { model: 'claude-sonnet-5-5-medium' }),
  entry('codex', 'gpt-6.1-sol-medium', 'GPT-6.1-Sol Medium', { model: 'gpt-6.1-sol', effort: 'medium' }), entry('codex', 'gpt-6.1-sol-high', 'GPT-6.1-Sol High', { model: 'gpt-6.1-sol', effort: 'high' }),
  entry('codex', 'gpt-6-sol-medium', 'GPT-6-Sol Medium', { model: 'gpt-6-sol', effort: 'medium' }), entry('codex', 'gpt-6-sol-high', 'GPT-6-Sol High', { model: 'gpt-6-sol', effort: 'high' }),
  entry('claude', 'claude-sonnet-5-5-medium', 'Claude Sonnet 5.5 Medium', { model: 'claude-sonnet-5-5', effort: 'medium' }),
];
const CATALOG_WITH_OPUS = [
  ...CATALOG,
  entry('gemini', 'gemini:claude-opus-5-5-high', 'Claude Opus 5.5 High', { model: 'claude-opus-5-5-high' }),
  entry('claude', 'claude-opus-5-5-medium', 'Claude Opus Medium', { model: 'claude-opus-5-5', effort: 'medium', isDefault: true }),
  entry('claude', 'claude-opus-5-5-high', 'Claude Opus High', { model: 'claude-opus-5-5', effort: 'high' }),
];
const run = async (argv, extra = {}) => { const lines = []; const code = await agent.main(argv, { out: (t) => lines.push(t), err: (t) => lines.push(t), catalog: CATALOG, pollMs: 25, ...extra }); return { code, text: lines.join('\n') }; };

test('the names a person types find the model, including the two from the failed run', () => {
  assert.deepEqual(agent.resolveTarget('Gemini 4 Argon Medium', CATALOG), { agent: 'gemini', model: 'gemini-4-argon-medium', effort: null, label: 'Gemini 4 Argon Medium' });
  assert.deepEqual(agent.resolveTarget('Codex Sol 6.1 Medium', CATALOG), { agent: 'codex', model: 'gpt-6.1-sol', effort: 'medium', label: 'GPT-6.1-Sol Medium' });
  assert.equal(agent.resolveTarget('gpt-6.1-sol-high', CATALOG).effort, 'high');
  assert.equal(agent.resolveTarget('codex:gpt-6.1-sol', CATALOG).effort, 'medium', 'only the effort is open: medium');
  assert.equal(agent.resolveTarget('Gemini 4 Argon', CATALOG).model, 'gemini-4-argon-medium');
  assert.equal(agent.resolveTarget('Claude Sonnet 5.5', CATALOG).agent, 'claude', 'the native CLI wins over the same model reached through Antigravity');
  assert.deepEqual(agent.resolveTarget('Claude Opus 5.5 High', CATALOG_WITH_OPUS), { agent: 'claude', model: 'claude-opus-5-5', effort: 'high', label: 'Claude Opus High' }, 'versioned Claude names with dots still prefer native Claude over Antigravity');
  assert.equal(agent.resolveTarget('gemini:claude-sonnet-5-5-medium', CATALOG).agent, 'gemini');
  assert.equal(agent.resolveTarget('gemini:claude-opus-5-5-high', CATALOG_WITH_OPUS).agent, 'gemini', 'explicit gemini: scope still selects Antigravity-hosted Claude');
  assert.deepEqual(agent.resolveTarget('claude:claude-opus-5-5', CATALOG_WITH_OPUS, { effort: 'high' }), { agent: 'claude', model: 'claude-opus-5-5', effort: 'high', label: 'Claude Opus High' }, '--effort selects the matching effort variant instead of defaulting to medium');
  assert.deepEqual(agent.resolveTarget('claude', CATALOG_WITH_OPUS, { effort: 'high' }), { agent: 'claude', model: 'claude-opus-5-5', effort: 'high', label: 'Claude Opus High' }, 'vendor-only target applies explicit --effort to the default model family');
  assert.deepEqual(agent.resolveTarget('claude:opus', CATALOG, { effort: 'high' }), { agent: 'claude', model: 'opus', effort: 'high', label: 'opus' }, 'unlisted passthrough models keep explicit --effort');
  assert.throws(() => agent.resolveTarget('claude:claude-opus-5-5', CATALOG_WITH_OPUS, { effort: 'turbo' }), /Invalid --effort/);
  assert.deepEqual(agent.resolveTarget('claude:opus', CATALOG), { agent: 'claude', model: 'opus', effort: null, label: 'opus' }, 'an unlisted model passes through');
  assert.throws(() => agent.resolveTarget('sol', CATALOG), /fits 2 models.*codex:gpt-6\.1-sol-medium/, 'an ambiguous name lists the candidates');
  assert.throws(() => agent.resolveTarget('mistral large', CATALOG), /No model matches/);
});

test('CLI --effort flag is parsed and persisted in request.json and status.json', async () => {
  const cwd = tmp();
  const parsed = agent.parseArgs(['run', '--to', 'claude:claude-opus-5-5', '--effort', 'high', '--task', 'review', '--prompt', 'hi']);
  assert.equal(parsed.flags.effort, 'high');
  assert.deepEqual(parsed.rest, ['run']);
  const started = await run(['run', '--to', 'claude:claude-opus-5-5', '--effort', 'high', '--task', 'effort-check', '--prompt', 'MODE:ok check', '--cwd', cwd], { inline: true, catalog: CATALOG_WITH_OPUS, spec: require(SPEC) });
  assert.equal(started.code, 0, started.text);
  assert.match(started.text, /started\s+effort-check\s+claude:claude-opus-5-5 \(high\)/);
  const dir = path.join(cwd, '_work', 'clanker', 'effort-check');
  const status = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));
  assert.equal(status.agent, 'claude');
  assert.equal(status.model, 'claude-opus-5-5');
  assert.equal(status.effort, 'high');
});

test('each vendor gets a read-only research recipe with its effort', () => {
  const args = (vendor, extra) => researchSpec(vendor, { cwd: 'C:\\p', prompt: 'x', ...extra }).args;
  const claude = args('claude', { model: 'claude-opus-5-5', effort: 'high' });
  assert.deepEqual(claude.slice(claude.indexOf('--permission-mode'), claude.indexOf('--permission-mode') + 4), ['--permission-mode', 'dontAsk', '--allowedTools', 'WebSearch,WebFetch,Read,Glob,Grep']);
  assert.ok(claude.join(' ').includes('--model claude-opus-5-5 --effort high'));
  const codex = args('codex', { model: 'gpt-6.1-sol', effort: 'medium' }).join(' ');
  assert.ok(codex.includes('--sandbox read-only') && codex.includes('web_search="live"') && codex.includes('-m gpt-6.1-sol -c model_reasoning_effort="medium"'));
  const gemini = researchSpec('gemini', { model: 'gemini-4-argon-medium', cwd: 'C:\\p', prompt: 'hi' });
  assert.ok(gemini.args.join(' ').includes('--model gemini-4-argon-medium --mode plan --sandbox'));
  assert.match(JSON.parse(gemini.input).message.content, /Terminal commands are unavailable[\s\S]*Do not assume a URL-reading tool is available[\s\S]*hi$/);
  assert.ok(!fixerSpec('codex', { model: 'm', effort: 'low', cwd: 'C:\\p', prompt: 'x' }).args.includes('read-only'), 'edit recipe still edits');
});

test('mid-run text is kept from Claude and Codex, not from a sub-agent', () => {
  const state = { reply: '', partial: '' };
  parseLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'main' }] } }), state);
  parseLine(JSON.stringify({ type: 'assistant', parent_tool_use_id: 't1', message: { content: [{ type: 'text', text: 'child' }] } }), state);
  assert.equal(state.partial, 'main');
  parseLine(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'codex says' } }), state);
  assert.equal(state.partial, 'codex says');
});

test('a Copilot delegation keeps the default model, project root, permissions and final JSONL reply', async () => {
  const cwd = tmp();
  const home = tmp();
  const copilot = entry('copilot', 'copilot-auto', 'Copilot · Auto', { model: 'auto', isDefault: true });
  agent.publish({ home, models: [entry('copilot', 'copilot-fast', 'Copilot · Fast', { model: 'fast' }), copilot] });
  const catalog = agent.readCatalog(home);
  assert.equal(agent.resolveTarget('copilot', catalog).model, 'auto');
  assert.equal(agent.resolveTarget('copilot:new-model', catalog).model, 'new-model');
  const launch = { cwd, model: 'auto', prompt: 'Read the status file' };
  const read = researchSpec('copilot', launch);
  const edit = fixerSpec('copilot', launch);
  assert.ok(read.args.includes('--available-tools=view,glob,grep,web_fetch,web_search'));
  assert.ok(read.args.includes('--deny-tool=write,shell') && !read.args.includes('--allow-all-tools'));
  assert.ok(edit.args.includes('--allow-tool=read,write') && !edit.args.includes('--allow-all-tools'));
  assert.deepEqual(read.args.slice(read.args.indexOf('--add-dir'), read.args.indexOf('--add-dir') + 2), ['--add-dir', cwd]);
  const records = require('./fixtures/copilot-events.json');
  const spec = () => ({ command: process.execPath, args: ['-e', `process.stdout.write(${JSON.stringify(records.map(record => JSON.stringify(record)).join('\n'))})`], env: {}, input: '' });
  const result = await run(['run', '--to', 'copilot', '--task', 'status', '--prompt', 'Read the status file', '--cwd', cwd], { inline: true, catalog, spec });
  assert.equal(result.code, 0, result.text);
  const dir = agent.jobDir('status', cwd);
  assert.equal(agent.readStatus(dir).tokens, 175);
  assert.equal(fs.readFileSync(path.join(dir, 'result.md'), 'utf8'), 'The patch and checks passed.\n\n- Status updated\n- Checks passed\n');
});

test('Copilot API errors keep their diagnostic and partial reply in the failed job', async () => {
  const cwd = tmp();
  const records = [
    { type: 'assistant.message', data: { content: 'I found the file.', toolRequests: [{ toolCallId: 'view-1' }] } },
    { type: 'session.error', data: { message: '401 authentication expired' } },
    { type: 'result', exitCode: 1 },
  ];
  const spec = () => ({ command: process.execPath, args: ['-e', `process.stdout.write(${JSON.stringify(records.map(record => JSON.stringify(record)).join('\n'))})`], env: {}, input: '' });
  const result = await run(['run', '--to', 'copilot:auto', '--task', 'expired', '--prompt', 'Read the file', '--cwd', cwd], { inline: true, spec });
  assert.equal(result.code, 1);
  const dir = agent.jobDir('expired', cwd);
  assert.match(agent.readStatus(dir).hint, /Sign in to copilot/);
  assert.match(fs.readFileSync(path.join(dir, 'result.md'), 'utf8'), /^> INCOMPLETE:.*401 authentication expired\n\nI found the file\./);
});

// A stand-in agy: each run appends its argv and stdin to `calls`, then denies (empty SUCCESS) until `answerOnRun`.
const fakeAgy = (calls, answerOnRun) => () => ({ command: process.execPath, env: {}, input: `${JSON.stringify({ event: 'user', message: { content: 'p' } })}\n`, args: ['-e', `
  const fs = require('node:fs');
  const stdin = fs.readFileSync(0, 'utf8');
  fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ argv: process.argv.slice(1), stdin }) + '\\n');
  const run = fs.readFileSync(${JSON.stringify(calls)}, 'utf8').trim().split('\\n').length;
  const result = run >= ${answerOnRun}
    ? { status: 'SUCCESS', response: 'Answer after resume.', conversation_id: 'conv-1', usage: { input_tokens: 5, output_tokens: 5 } }
    : { status: 'SUCCESS', response: '', conversation_id: 'conv-1', denied_actions: [{ action: 'read_file', display_name: 'ReadFile' }], usage: { input_tokens: 10, output_tokens: 0 } };
  console.log(JSON.stringify({ event: 'result', result }));
`, '--'] });

test('Gemini resumes its conversation after a denied action and saves the answer instead of failing', async () => {
  const cwd = tmp();
  const calls = path.join(tmp(), 'calls.jsonl');
  const result = await run(['run', '--to', 'Gemini 4 Argon Medium', '--task', 'resumed', '--prompt', 'p', '--cwd', cwd], { inline: true, spec: fakeAgy(calls, 2) });
  assert.equal(result.code, 0, result.text);
  const runs = fs.readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(runs.length, 2);
  assert.ok(!runs[0].argv.includes('--conversation'));
  assert.deepEqual(runs[1].argv.slice(-2), ['--conversation', 'conv-1'], 'the resume continues the same conversation');
  assert.match(JSON.parse(runs[1].stdin).message.content, /denied: ReadFile[\s\S]*do not call them again[\s\S]*final answer/);
  const dir = path.join(cwd, '_work', 'clanker', 'resumed');
  assert.equal(fs.readFileSync(path.join(dir, 'result.md'), 'utf8').trim(), 'Answer after resume.');
  assert.equal(agent.readStatus(dir).tokens, 20, 'tokens of the denied turn are kept');
});

test('Gemini that keeps hitting denials fails after two resumes with provider diagnostics, not a fabricated answer', async () => {
  const cwd = tmp();
  const calls = path.join(tmp(), 'calls.jsonl');
  const result = await run(['run', '--to', 'Gemini 4 Argon Medium', '--task', 'denied', '--prompt', 'p', '--cwd', cwd], { inline: true, spec: fakeAgy(calls, 99) });
  assert.equal(result.code, 1);
  assert.equal(fs.readFileSync(calls, 'utf8').trim().split('\n').length, 3, 'one run plus two resumes, then stop');
  const dir = path.join(cwd, '_work', 'clanker', 'denied');
  const status = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));
  assert.equal(status.partialChars, 0);
  assert.match(status.error, /no final answer.*SUCCESS.*denied actions: ReadFile.*conv-1/);
  assert.deepEqual(status.providerResult.deniedActions, [{ action: 'read_file', display_name: 'ReadFile' }]);
  assert.match(fs.readFileSync(path.join(dir, 'result.md'), 'utf8'), /^> INCOMPLETE:.*denied actions: ReadFile/);
});

test('Gemini completed responses are saved, while an empty response without denial still fails', async () => {
  for (const response of ['A completed Gemini answer.', '']) {
    const cwd = tmp();
    const raw = { event: 'result', result: { status: 'SUCCESS', response } };
    const spec = () => ({ command: process.execPath, args: ['-e', `console.log(${JSON.stringify(JSON.stringify(raw))})`], env: {}, input: '' });
    const result = await run(['run', '--to', 'Gemini 4 Argon Medium', '--task', 'response', '--prompt', 'p', '--cwd', cwd], { inline: true, spec });
    assert.equal(result.code, response ? 0 : 1);
    const saved = fs.readFileSync(path.join(cwd, '_work', 'clanker', 'response', 'result.md'), 'utf8');
    assert.match(saved, response ? /A completed Gemini answer/ : /no final answer \(provider status: SUCCESS\)/);
  }
});

test('a finished task leaves result.md, a done status and tagged sources', async () => {
  const cwd = tmp();
  const r = await run(['run', '--to', 'Codex Sol 6.1 Medium', '--task', 'Amazon Reviews', '--prompt', 'MODE:ok find reviews', '--cwd', cwd], { inline: true, spec: require(SPEC) });
  assert.equal(r.code, 0, r.text);
  const dir = path.join(cwd, '_work', 'clanker', 'amazon-reviews');
  const status = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));
  assert.deepEqual([status.state, status.agent, status.model, status.effort, status.resultFile, status.warnings], ['done', 'codex', 'gpt-6.1-sol', 'medium', 'result.md', []]);
  assert.match(fs.readFileSync(path.join(dir, 'result.md'), 'utf8'), /\[READ\] https:\/\/example\.com\/a/);
  assert.match(fs.readFileSync(path.join(dir, 'prompt.md'), 'utf8'), /Never tag a page \[READ\] that you did not open[\s\S]*find reviews/);
  assert.ok(!fs.existsSync(path.join(dir, 'result.partial.md')));
  assert.match(r.text, /DONE\s+amazon-reviews\s+codex:gpt-6\.1-sol \(medium\)/);
  assert.equal((await run(['result', 'amazon-reviews', '--cwd', cwd])).text.split('\n')[0], 'Finding one.');
});

test('a failed task still saves what was said, says why, and says what to do', async () => {
  const cwd = tmp();
  const r = await run(['run', '--to', 'Gemini 4 Argon Medium', '--task', 'reddit', '--prompt', 'MODE:fail x', '--cwd', cwd], { inline: true, spec: require(SPEC) });
  assert.equal(r.code, 1);
  const dir = path.join(cwd, '_work', 'clanker', 'reddit');
  const status = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));
  assert.equal(status.state, 'failed');
  assert.match(status.hint, /Sign in to gemini/);
  const saved = fs.readFileSync(path.join(dir, 'result.md'), 'utf8');
  assert.match(saved, /^> INCOMPLETE: .*401/);
  assert.match(saved, /Half an answer so far\./);
  assert.match(r.text, /FAILED[\s\S]*hint\s+Not signed in/);
});

test('an answer with URLs but no source tags is flagged', async () => {
  const cwd = tmp();
  const untagged = (request, args) => ({ command: process.execPath, args: ['-e', "console.log(JSON.stringify({type:'result',result:'see https://x.example/p'}))"], env: {}, input: '' });
  await run(['run', '--to', 'codex:gpt-6.1-sol', '--task', 't', '--prompt', 'p', '--cwd', cwd], { inline: true, spec: untagged });
  assert.match(JSON.parse(fs.readFileSync(path.join(cwd, '_work', 'clanker', 't', 'status.json'), 'utf8')).warnings[0], /no \[READ\]/);
});

test('start returns at once, the detached worker finishes, and wait reports the file', async () => {
  const cwd = tmp();
  process.env.CLANKER_AGENT_SPEC_MODULE = SPEC;
  try {
    const started = await run(['start', '--to', 'Codex Sol 6.1 Medium', '--task', 'bg', '--prompt', 'MODE:ok', '--cwd', cwd]);
    assert.equal(started.code, 0, started.text);
    assert.match(started.text, /started\s+bg/);
    const waited = await run(['wait', 'bg', '--cwd', cwd, '--timeout', '30']);
    assert.equal(waited.code, 0, waited.text);
    assert.match(waited.text, /DONE[\s\S]*result\s+.*result\.md/);
    assert.equal((await run(['list', '--cwd', cwd])).text.split('\n')[0].slice(0, 4), 'DONE');
  } finally { delete process.env.CLANKER_AGENT_SPEC_MODULE; }
});

test('cancel stops a running task, keeps its partial answer and a dead worker is not reported as running', async () => {
  const cwd = tmp();
  process.env.CLANKER_AGENT_SPEC_MODULE = SPEC;
  try {
    await run(['start', '--to', 'codex:gpt-6.1-sol', '--task', 'hang', '--prompt', 'MODE:hang', '--cwd', cwd]);
    const dir = path.join(cwd, '_work', 'clanker', 'hang');
    const progress = /^RUNNING[\s\S]*progress\s+\d+ chars so far/;
    let running = await run(['status', 'hang', '--cwd', cwd]);
    for (let i = 0; i < 120 && !progress.test(running.text); i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      running = await run(['status', 'hang', '--cwd', cwd]);
    }
    assert.match(running.text, progress);
    const timedOut = await run(['wait', 'hang', '--cwd', cwd, '--timeout', '0.15']);
    assert.equal(timedOut.code, 2, 'still running is its own exit code');
    const cancelled = await run(['cancel', 'hang', '--cwd', cwd]);
    assert.match(cancelled.text, /^CANCELLED/);
    assert.match(fs.readFileSync(path.join(dir, 'result.md'), 'utf8'), /INCOMPLETE: cancelled[\s\S]*Half an answer/);

    // A worker that vanished without a word (restart, sandbox) must turn into "failed" with the partial kept.
    const orphan = path.join(cwd, '_work', 'clanker', 'orphan');
    fs.mkdirSync(orphan, { recursive: true });
    fs.writeFileSync(path.join(orphan, 'result.partial.md'), 'a few lines');
    const dead = spawnSync(process.execPath, ['-e', '0']).pid;
    fs.writeFileSync(path.join(orphan, 'status.json'), JSON.stringify({ id: 'orphan', state: 'running', pid: dead, agent: 'codex', model: 'm', createdAt: new Date().toISOString() }));
    const checked = await run(['status', 'orphan', '--cwd', cwd]);
    assert.match(checked.text, /^FAILED[\s\S]*worker process ended/);
    assert.match(fs.readFileSync(path.join(orphan, 'result.md'), 'utf8'), /INCOMPLETE[\s\S]*a few lines/);
  } finally { delete process.env.CLANKER_AGENT_SPEC_MODULE; }
});

test('the extension publishes a launcher at a fixed place and the model list the picker shows', async () => {
  const home = tmp();
  const launcher = agent.publish({ models: CATALOG, home });
  assert.equal(launcher, path.join(home, 'clanker-agent.js'));
  const again = fs.statSync(launcher).mtimeMs;
  agent.publish({ models: CATALOG, home });
  assert.equal(fs.statSync(launcher).mtimeMs, again, 'an unchanged file is not rewritten');
  const listed = spawnSync(process.execPath, [launcher, 'models', 'argon', 'medium'], { encoding: 'utf8', env: { ...process.env, CLANKER_HOME: home } });
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /gemini\s+Gemini 4 Argon Medium/);
  assert.doesNotMatch(listed.stdout, /Low|has not published/);
});

test('the published wrapper finds Node itself when it is not in PATH', { skip: process.platform === 'win32' }, () => {
  const home = tmp();
  agent.publish({ models: CATALOG, home, nodeBin: process.execPath });
  const listed = spawnSync(path.join(home, 'clanker-agent'), ['models', 'argon'], { encoding: 'utf8', env: { HOME: home, CLANKER_HOME: home, PATH: '/usr/bin:/bin' } });
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /Gemini 4 Argon/);
});

test('steps count as progress before the first word, for every vendor', () => {
  const step = (line) => { const state: any = { reply: '', partial: '' }; parseLine(JSON.stringify(line), state); return [state.steps, state.activity]; };
  assert.deepEqual(step({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'a.ts' } }] } }), [1, 'Read a.ts']);
  assert.equal(step({ type: 'item.started', item: { type: 'command_execution', command: 'ls' } })[0], 1);
  assert.equal(step({ event: 'step_update', step_update: { state: 'ACTIVE', step_type: 'tool', tool_name: 'view_file', tool_info: { parameters: {} } } })[0], 1);
});

test('Gemini is told which files exist, without secrets or dependencies', () => {
  const dir = tmp();
  for (const file of ['src/part.ts', '.env', 'node_modules/x/index.ts']) { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), ''); }
  const listing = projectListing(dir);
  assert.match(listing, /src\/part\.ts/);
  assert.doesNotMatch(listing, /\.env|node_modules\/x/);
});

test('a CLI the sidebar shows as signed out is refused at once, with the hint, and no worker starts', async () => {
  const home = tmp(), cwd = tmp();
  agent.publish({ models: CATALOG, home, faults: { codex: { title: 'Signed out', detail: 'Codex needs you to sign in again.' }, claude: null } });
  const refused = await agent.start({ to: 'Codex Sol 6.1 Medium', task: 'x', prompt: 'hi', cwd }, { catalog: CATALOG, home });
  const status = agent.readStatus(refused.dir);
  assert.equal(status.state, 'failed');
  assert.match(status.error, /Signed out: Codex needs you to sign in/);
  assert.match(status.hint, /Sign in to codex/);
  assert.equal(status.pid, undefined, 'no worker ran');
  assert.match(fs.readFileSync(path.join(refused.dir, 'result.md'), 'utf8'), /INCOMPLETE[\s\S]*not started/);
  assert.equal(agent.publishedFault('claude', home), null, 'a vendor without a fault is untouched');
  // A published fault that is old is not trusted: the editor may be closed and the CLI signed in again since.
  const file = path.join(home, 'agent-bridge.json');
  const stale = JSON.parse(fs.readFileSync(file, 'utf8')); stale.publishedAt = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  fs.writeFileSync(file, JSON.stringify(stale));
  assert.equal(agent.publishedFault('codex', home), null);
});

test('mistakes are explained, not thrown', async () => {
  assert.match((await run(['start', '--to', 'Codex Sol 6.1 Medium', '--cwd', tmp()], { inline: true })).text, /No prompt/);
  assert.match((await run(['status', 'nope', '--cwd', tmp()])).text, /No task "nope"/);
  assert.match((await run([])).text, /hand a task to a model/);
});

test('jobs started by a test are indexed in the test home, never in the real ~/.clanker', async () => {
  const cwd = tmp();
  await agent.start({ to: 'codex:gpt-6.1-sol', task: 'isolated', prompt: 'x', cwd }, { catalog: CATALOG, inline: true });
  assert.ok(agent.indexedJobs(TEST_CHAT, TEST_HOME).includes(path.join(cwd, '_work', 'clanker', 'isolated')));
  assert.notEqual(process.env.CLANKER_HOME, path.join(os.homedir(), '.clanker'));
});

test('a worker waits for connectivity and retries after a network drop, logging reconnect notices', async () => {
  const cwd = tmp();
  const job = await agent.start({ to: 'codex:gpt-6.1-sol', task: 'wifi-drop', prompt: 'Check docs', cwd }, { catalog: CATALOG, inline: true });
  let attempts = 0;
  let probes = 0;
  const spec = () => {
    attempts += 1;
    if (attempts === 1) {
      return { command: process.execPath, args: ['-e', 'console.error("fetch failed: EAI_AGAIN"); process.exit(1);'], env: {}, input: '' };
    }
    return { command: process.execPath, args: ['-e', 'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"Recovered cleanly."}}));'], env: {}, input: '' };
  };
  await agent.runJob(job.dir, {
    spec,
    checkOnline: async () => ({ online: ++probes >= 2, physical: true }),
    retryBackoffMs: [10, 10],
    offlinePollMs: 5,
    offlineWaitMs: 500,
    sleep: () => Promise.resolve(),
  });
  const status = agent.readStatus(job.dir);
  assert.equal(status.state, 'done');
  assert.equal(attempts, 2);
  assert.equal(fs.readFileSync(path.join(job.dir, 'result.md'), 'utf8').trim(), 'Recovered cleanly.');
  const log = fs.readFileSync(path.join(job.dir, 'log.jsonl'), 'utf8');
  assert.match(log, /clanker_notice.*waiting for Wi-Fi or internet connection/);
  assert.match(log, /Connection restored/);
});

test('nested ANTIGRAVITY_* and CLAUDECODE session vars are stripped while preserving ANTIGRAVITY_NO_CHIME', async () => {
  const { stripNestedAgentEnv, prepareCliEnv } = require('../lib/cli-env.ts');
  const { run: execRun } = require('../lib/loop-exec.ts');
  const cleaned = prepareCliEnv({
    PATH: process.env.PATH,
    ANTIGRAVITY_LS_ADDRESS: 'localhost:33155',
    ANTIGRAVITY_CSRF_TOKEN: 'csrf-parent',
    ANTIGRAVITY_CONVERSATION_ID: 'conv-parent',
    ANTIGRAVITY_AGENT: '1',
    ANTIGRAVITY_APP_DATA_DIR: '/tmp/parent-agy',
    ANTIGRAVITY_NO_CHIME: '1',
    CLAUDECODE: '1',
    CLAUDE_CODE_ENTRYPOINT: 'cli',
    CODEX_THREAD_ID: 'thr-123',
  });
  assert.equal(cleaned.ANTIGRAVITY_LS_ADDRESS, undefined);
  assert.equal(cleaned.ANTIGRAVITY_CSRF_TOKEN, undefined);
  assert.equal(cleaned.ANTIGRAVITY_CONVERSATION_ID, undefined);
  assert.equal(cleaned.ANTIGRAVITY_AGENT, undefined);
  assert.equal(cleaned.ANTIGRAVITY_APP_DATA_DIR, undefined);
  assert.equal(cleaned.ANTIGRAVITY_NO_CHIME, '1');
  assert.equal(cleaned.CLAUDECODE, undefined);
  assert.equal(cleaned.CLAUDE_CODE_ENTRYPOINT, undefined);
  assert.equal(cleaned.CODEX_THREAD_ID, undefined);
  assert.equal(stripNestedAgentEnv({ ANTIGRAVITY_LS_VERSION: '1.5.30', KEEP_ME: 'ok' }).KEEP_ME, 'ok');

  // Verify loop-exec.run genuinely strips inherited parent session vars and deletes undefined overrides.
  const probe = await execRun(process.execPath, ['-e', 'console.log(JSON.stringify({ ls: process.env.ANTIGRAVITY_LS_ADDRESS || null, chime: process.env.ANTIGRAVITY_NO_CHIME || null, claude: process.env.CLAUDECODE || null, force: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE || null }))'], {
    cwd: tmp(),
    baseEnv: {
      PATH: process.env.PATH,
      ANTIGRAVITY_LS_ADDRESS: 'localhost:9999',
      ANTIGRAVITY_NO_CHIME: '1',
      CLAUDECODE: '1',
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    },
    env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: undefined },
  });
  assert.equal(probe.code, 0);
  const seen = JSON.parse(probe.output.trim());
  assert.deepEqual(seen, { ls: null, chime: '1', claude: null, force: null });
});

test('published accountEnvs propagate active isolated accounts to standalone workers and shield cross-vendor calls', () => {
  const home = tmp();
  const realHome = tmp();
  const geminiHome = path.join(tmp(), 'gemini-accounts', 'a8e8702d4', 'home');
  const codexHome = path.join(tmp(), 'codex-accounts', 'c1234', 'codex-home');
  fs.mkdirSync(geminiHome, { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });

  agent.publish({
    models: CATALOG,
    home,
    defaultHome: realHome,
    accountEnvs: {
      gemini: { HOME: geminiHome, USERPROFILE: geminiHome, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', SECRET_TOKEN: 'must-be-dropped' },
      codex: { CODEX_HOME: codexHome },
    },
  });

  const bridge = JSON.parse(fs.readFileSync(path.join(home, 'agent-bridge.json'), 'utf8'));
  assert.equal(bridge.accountEnvs.gemini.SECRET_TOKEN, undefined, 'only whitelisted account env keys are written');
  assert.equal(bridge.accountEnvs.gemini.HOME, geminiHome);
  assert.equal(bridge.defaultHome, realHome);

  // Caller is Claude/Codex (real HOME) spawning Gemini -> gets Clanker's active isolated Gemini home.
  const forGemini = agent.resolveWorkerAccountEnv('gemini', home, { HOME: realHome });
  assert.equal(forGemini.HOME, geminiHome);
  assert.equal(forGemini.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1');

  // Caller is isolated Gemini spawning Codex -> restores real HOME, clears AGY flag, applies CODEX_HOME.
  const forCodex = agent.resolveWorkerAccountEnv('codex', home, { HOME: geminiHome, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' });
  assert.equal(forCodex.HOME, realHome);
  assert.equal(forCodex.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, undefined);
  assert.equal('AGY_CLI_FORCE_FILE_TOKEN_STORAGE' in forCodex, true);
  assert.equal(forCodex.CODEX_HOME, codexHome);
});
