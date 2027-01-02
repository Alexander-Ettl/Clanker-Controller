'use strict';

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { StreamEngine } = require('../lib/stream-engine.ts');
const { isLimitNotice, resetsInMs, resetsAtMs, limitActive } = require('../webview-src/scripts/limit-notice.ts');

const QUOTA = 'RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h43m1s.';

function turn(engine, lines) {
  const text = [];
  const types = [];
  engine.on('event', (event) => { types.push(event.type); if (event.type === 'delta') text.push(event.text); });
  engine.agyTurnAt = Date.now();
  engine.hadText = true; // the turn already streamed work before the limit hit
  for (const line of lines) engine.consumeLine(JSON.stringify(line), 'gemini');
  return { reply: text.join(''), types };
}

test('agy: a quota error next to a partial reply ends it with a limit notice the panel recognizes', () => {
  const engine = new StreamEngine({ agyLogDir: path.join(os.tmpdir(), 'no-such-agy-log-dir') });
  const { reply, types } = turn(engine, [
    { event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', step_index: 1, text_delta: 'Now a unit test for the fault data.' } },
    { event: 'result', result: { status: 'ERROR', response: 'Now a unit test for the fault data.', error: `generating and executing: ${QUOTA}` } },
  ]);
  assert.equal(isLimitNotice(`Now a unit test.\n\n${reply.split('\n\n').at(-1)}`), true);
  assert.match(reply.split('\n\n').at(-1), /^Gemini error: RESOURCE_EXHAUSTED \(code 429\): Individual quota reached\..*Resets in 4h43m1s\.$/);
  assert.equal(types.at(-1), 'turn_complete');
});

test('agy: with no error in the stream, the quota failure on stderr still reaches the reply', () => {
  const engine = new StreamEngine({ agyLogDir: path.join(os.tmpdir(), 'no-such-agy-log-dir') });
  const events = [];
  engine.on('event', (event) => events.push(event));
  engine.agyTurnAt = Date.now();
  engine.consumeStderrLine(`E1023 11:42:27.168647 7812 errorreport.go:224] generating and executing: ${QUOTA}`, 'gemini');
  engine.consumeLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '' } }), 'gemini');
  const delta = events.find((event) => event.type === 'delta');
  assert.equal(delta.text, `Gemini error: ${QUOTA}`);
  assert.equal(delta.agyQuotaError, QUOTA);
  assert.equal(events.at(-1).type, 'turn_complete');
});

test('agy: quota evidence is tagged only on a CLI failure, not on quoted reply text', () => {
  for (const status of ['ERROR', 'SUCCESS']) {
    const engine = new StreamEngine();
    const events = [];
    engine.on('event', event => events.push(event));
    engine.consumeLine(JSON.stringify({ event: 'result', result: { status, response: status === 'SUCCESS' ? `Gemini error: ${QUOTA}` : '', error: QUOTA } }), 'gemini');
    assert.deepEqual(events.filter(event => event.agyQuotaError).map(event => event.agyQuotaError), status === 'ERROR' ? [QUOTA] : []);
  }
});

test('agy: another process log cannot turn a successful reply into a quota failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-log-'));
  try {
    fs.writeFileSync(path.join(dir, 'cli-20261023_113637.log'), `I1023 11:41:44 http_helpers.go:349] URL: x\nE1023 11:42:27.158432 7812 errorreport.go:224] agent executor error: generating and executing: ${QUOTA}\nE1023 11:42:27.168647 7812 errorreport.go:224] generating and executing: ${QUOTA}\n`);
    const engine = new StreamEngine({ agyLogDir: dir });
    const { reply } = turn(engine, [{ event: 'result', result: { status: 'SUCCESS', response: 'partial' } }]);
    assert.equal(reply, '');
    fs.utimesSync(path.join(dir, 'cli-20261023_113637.log'), new Date(Date.now() - 3600e3), new Date(Date.now() - 3600e3));
    assert.equal(turn(new StreamEngine({ agyLogDir: dir }), [{ event: 'result', result: { status: 'SUCCESS', response: 'done' } }]).reply, '', 'an older process\'s log is not this turn');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('agy: successful result-only and empty replies ignore historical quota errors', () => {
  for (const response of ['Verified cleanly.', '']) {
    const engine = new StreamEngine();
    const events = [];
    engine.on('event', event => events.push(event));
    engine.consumeLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response, error: QUOTA } }), 'gemini');
    assert.equal(events.filter(e => e.type === 'delta').map(e => e.text).join(''), response);
    assert.equal(events.at(-1).type, 'turn_complete');
  }
});

test('agy: diagnostic quotes of a previous quota error cannot poison the current turn', () => {
  const engine = new StreamEngine();
  const events = [];
  engine.on('event', event => events.push(event));
  engine.consumeStderrLine(`debug: previous result.error: ${QUOTA}`, 'gemini');
  engine.consumeLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Done.' } }), 'gemini');
  assert.equal(events.filter(e => e.type === 'delta').map(e => e.text).join(''), 'Done.');
});

test('a limit notice that names its reset decides by itself whether it is still in force', () => {
  assert.equal(resetsInMs('Resets in 4h43m1s.'), (4 * 3600 + 43 * 60 + 1) * 1000);
  assert.equal(resetsInMs('resets in 2d 3h'), (51 * 3600) * 1000);
  assert.equal(resetsInMs("You've hit your session limit · resets 2:10pm"), null);
  const codexNotice = 'Codex error: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 6:13 PM.';
  assert.equal(isLimitNotice(codexNotice), true);
  const refMorning = new Date(2026, 11, 31, 13, 57, 0, 0).getTime();
  assert.equal(resetsAtMs(codexNotice, refMorning), new Date(2026, 11, 31, 18, 14, 0, 0).getTime());
  assert.equal(resetsAtMs('try again at 1:57 AM.', refMorning), new Date(2027, 0, 1, 1, 58, 0, 0).getTime());
  assert.equal(resetsAtMs('resets Jan 2 at 3:00pm (UTC)', Date.UTC(2026, 11, 31, 13, 57, 0)), Date.UTC(2027, 0, 2, 15, 1, 0));
  assert.equal(limitActive(codexNotice, refMorning, new Date(2026, 11, 31, 15, 0, 0).getTime()), true);
  assert.equal(limitActive(codexNotice, refMorning, new Date(2026, 11, 31, 18, 15, 0).getTime()), false);
  const sent = new Date(Date.now() - 5 * 3600e3).toISOString();
  assert.equal(limitActive(`Gemini error: ${QUOTA}`, new Date().toISOString()), true);
  assert.equal(limitActive(`Gemini error: ${QUOTA}`, sent), false, 'the reset has passed since: no button on an old notice');
  assert.equal(limitActive('Quota exhausted'), null);
});

test('agy: a historical result.error on a succeeded resumed turn does not emit a fake quota error', () => {
  const engine = new StreamEngine({ agyLogDir: path.join(os.tmpdir(), 'no-such-agy-log-dir') });
  const { reply, types } = turn(engine, [
    { event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', step_index: 1, text_delta: 'Verified cleanly.' } },
    { event: 'result', result: { status: 'SUCCESS', response: 'Verified cleanly.', error: `generating and executing: ${QUOTA}` } },
  ]);
  assert.equal(reply, 'Verified cleanly.');
  assert.equal(types.at(-1), 'turn_complete');
});

test('agy: the third-party quota wording is a limit notice with a reset time', () => {
  const text = 'Gemini error: Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 4h38m6s.';
  assert.equal(isLimitNotice(text), true);
  assert.equal(resetsInMs(text), ((4 * 60 + 38) * 60 + 6) * 1000);
  const engine = new StreamEngine({ agyLogDir: path.join(os.tmpdir(), 'no-such-agy-log-dir') });
  const { reply } = turn(engine, [{ event: 'result', result: { status: 'ERROR', response: '', error: text.slice('Gemini error: '.length) } }]);
  assert.equal(isLimitNotice(reply), true);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { decodeQuestion } = require('../lib/agy-question.ts');
require('./model-fixture.ts').seedModels();
const { StreamEngine } = require('../lib/stream-engine.ts');

// Captured AGY Step layout: Step.metadata(5).tool_call(4), with
// tool_call.name(2) and tool_call.arguments_json(3). No tool_info in stdout.
const questions = [{ question: 'Pick A or B?', options: ['A', 'B'], is_multi_select: false }];
const varint = (value) => {
  const bytes = [];
  do { bytes.push((value & 127) | (value > 127 ? 128 : 0)); value = Math.floor(value / 128); } while (value);
  return Buffer.from(bytes);
};
const field = (number, data) => Buffer.concat([varint(number * 8 + 2), varint(Buffer.byteLength(data)), Buffer.from(data)]);
const payloadFor = (name, input) => field(5, field(4, Buffer.concat([field(2, name), field(3, JSON.stringify(input))])));
const rawStep = { event: 'step_update', step_update: { conversation_id: '26a0e81b-362b-4749-aec7-c396c2f46202', step_index: 2, state: 'DONE', step_type: 'unknown', duration_seconds: 0.1436815 } };
const fakeChild = () => ({ pid: 0, stdin: { writable: false }, kill() {} });

test('decodes the actual hidden tool-call layout, including Unicode and multiple selections', () => {
  assert.deepEqual(decodeQuestion(payloadFor('ask_question', { questions })), questions);
  const multi = [{ question: 'Größe wählen?', options: ['Groß', 'Klein'], is_multi_select: true }];
  assert.deepEqual(decodeQuestion(payloadFor('ask_question', { questions: multi })), multi);
  assert.equal(decodeQuestion(payloadFor('other_tool', { questions })), null);
  assert.throws(() => decodeQuestion(Buffer.from([42, 127, 1])), /Invalid AGY protobuf/);
});

test('real unknown stream event recovers a card before later result output, retries the trajectory write', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-question-'));
  const file = path.join(temp, 'trajectory.db');
  let db = new DatabaseSync(file);
  db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_payload BLOB)');
  db.prepare('INSERT INTO steps VALUES (?, ?)').run(2, payloadFor('ask_question', { questions }));
  db.close();
  let reads = 0;
  const e = new StreamEngine({ cwd: temp, interactive: true, agyQuestionReader: async (id, index) => {
    assert.equal(id, rawStep.step_update.conversation_id);
    assert.equal(index, 2);
    if (++reads === 1) return undefined;
    db = new DatabaseSync(file, { readOnly: true });
    try { return decodeQuestion(Buffer.from(db.prepare('SELECT step_payload FROM steps WHERE idx=?').get(index).step_payload)); }
    finally { db.close(); }
  } });
  const child = e.child = fakeChild();
  const events = [];
  e.on('event', event => events.push(event));
  try {
    await e.consumeAgyLine(JSON.stringify(rawStep), child);
    await e.consumeAgyLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'I have asked the question as requested.' } }), child);
    assert.deepEqual(events.map(event => event.type), ['question_required', 'turn_complete']);
    assert.equal(events[0].deferred, true);
    assert.deepEqual(events[0].questions[0].options, [{ label: 'A' }, { label: 'B' }]);
    assert.equal(e.child, null);
    assert.equal(reads, 2);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('a stale database read cannot emit a question into the replacement turn', async () => {
  let resolve;
  const e = new StreamEngine({ agyQuestionReader: () => new Promise(done => { resolve = done; }) });
  const child = e.child = fakeChild();
  const events = [];
  e.on('event', event => events.push(event));
  const pending = e.consumeAgyLine(JSON.stringify(rawStep), child);
  e.child = fakeChild();
  resolve(questions);
  await pending;
  assert.equal(events.length, 0);
});

test('unattended AGY questions leave the process running until its real result', async () => {
  const e = new StreamEngine({ agyQuestionReader: async () => questions });
  const child = e.child = fakeChild();
  const events = [];
  e.on('event', event => events.push(event));
  await e.consumeAgyLine(JSON.stringify(rawStep), child);
  assert.equal(e.child, child);
  assert.deepEqual(events, []);
  assert.equal(e.approvals.size, 0);
  await e.consumeAgyLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Completed after skipping the question.' } }), child);
  assert.equal(events.filter(event => event.type === 'turn_complete').length, 1);
  assert.ok(events.some(event => event.type === 'delta' && event.text.includes('Completed after skipping')));
});

test('unknown steps for other tools do not make question cards', async () => {
  const e = new StreamEngine({ agyQuestionReader: async () => null });
  const child = e.child = fakeChild();
  const events = [];
  e.on('event', event => events.push(event));
  await e.consumeAgyLine(JSON.stringify(rawStep), child);
  assert.equal(events.length, 0);
  assert.equal(e.child, child);
});

test('agy ask_question becomes a deferred question card that ends the turn instead of being auto-skipped', () => {
  const { StreamEngine, normalizeEvent } = require('../lib/stream-engine.ts');
  const step = (state) => ({ event: 'step_update', step_update: { step_type: 'tool', step_index: 7, tool_name: 'ask_question', state, tool_info: { parameters: { questions: [{ question: 'Layout?', options: ['A', 'B (Recommended)'], is_multi_select: false }, { question: 'Extras?', options: ['X', 'Y'], is_multi_select: true }] } } } });
  const card = normalizeEvent(step('ACTIVE'), 'gemini');
  assert.equal(card.type, 'question_required');
  assert.equal(card.deferred, true);
  assert.deepEqual(card.questions[0], { question: 'Layout?', multiSelect: false, options: [{ label: 'A' }, { label: 'B (Recommended)' }] });
  assert.equal(card.questions[1].multiSelect, true);
  assert.equal(normalizeEvent(step('DONE'), 'gemini'), null, 'the auto-skipped result shows nothing');

  const e = new StreamEngine({ cwd: process.cwd(), models: {}, interactive: true });
  const events = [];
  e.on('event', (event) => events.push(event));
  let killed = false;
  e.child = { killed: false, pid: 0, stdin: { writable: false }, kill() { killed = true; } };
  e.consumeLine(JSON.stringify(step('ACTIVE')), 'gemini');
  assert.deepEqual(events.map((event) => event.type), ['question_required', 'turn_complete'], 'card, then the turn ends');
  assert.equal(e.approvals.size, 0, 'nothing waits on the process');
  assert.equal(e.child, null);
  e.consumeLine(JSON.stringify(step('DONE')), 'gemini');
  assert.equal(events.length, 2, 'no further output from the stopped turn');
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const out = require('../lib/agy-step-output.ts');
require('./model-fixture.ts').seedModels();
const { StreamEngine, normalizeEvent } = require('../lib/stream-engine.ts');

const CONVERSATION = 'd339801c-5d02-4072-a0b4-b744a9185104';
const BACKGROUND = `Created At: 2026-11-25T12:57:27+01:00
Tool is running as a background task with task id: ${CONVERSATION}/task-262
Task Description: LD_LIBRARY_PATH="/usr/local/lib" "/opt/enroll" --help 2>&1 || true
echo "=== second line ==="
Task logs are available at: file:///x/task-262.log
Log output:
Choose the finger to enroll:
> `;

/** A throwaway ~/.gemini with one conversation's .system_generated folder. */
function brain({ steps = {}, transcript = [], logs = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-brain-'));
  const dir = path.join(home, '.gemini', 'antigravity-cli', 'brain', CONVERSATION, '.system_generated');
  fs.mkdirSync(path.join(dir, 'steps'), { recursive: true }); fs.mkdirSync(path.join(dir, 'tasks'), { recursive: true }); fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  for (const [index, text] of Object.entries(steps)) { fs.mkdirSync(path.join(dir, 'steps', index)); fs.writeFileSync(path.join(dir, 'steps', index, 'output.txt'), text); }
  for (const [name, text] of Object.entries(logs)) fs.writeFileSync(path.join(dir, 'tasks', `${name}.log`), text);
  if (transcript.length) fs.writeFileSync(path.join(dir, 'logs', 'transcript_full.jsonl'), transcript.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return home;
}

test('a step result is read from its output file without the Created/Completed header', () => {
  const home = brain({ steps: { 150: 'Created At: 2026-11-25T11:33:32+01:00\nCompleted At: 2026-11-25T11:33:36+01:00\nCommand exited with code 0.\n\nOK\n' } });
  assert.deepEqual(out.readStepResult(CONVERSATION, 150, { home }), { text: 'Command exited with code 0.\n\nOK', task: null });
});

test('a step with no output file is found in the transcript, newest entry first, and a half line at the cut is ignored', () => {
  const home = brain({ transcript: [{ step_index: 7, type: 'GENERIC', content: 'old' }, { step_index: 8, type: 'PLANNER_RESPONSE', content: 'not a tool result' }, { step_index: 8, type: 'GENERIC', content: 'Created At: x\nfrom the transcript' }] });
  assert.equal(out.readStepResult(CONVERSATION, 8, { home }).text, 'from the transcript');
  assert.equal(out.readStepResult(CONVERSATION, 9, { home }), null, 'an unknown step is nothing');
});

test('a step that starts a background task reports the task and what it runs', () => {
  const home = brain({ steps: { 262: BACKGROUND } });
  const result = out.readStepResult(CONVERSATION, 262, { home });
  assert.equal(result.task.id, `${CONVERSATION}/task-262`);
  assert.match(result.task.description, /^LD_LIBRARY_PATH=.*--help 2>&1 \|\| true\necho "=== second line ==="$/);
  assert.match(result.text, /Choose the finger to enroll/);
});

test('nothing is read for an id that is not a conversation, a bad index, or a missing folder', () => {
  const home = brain({ steps: { 1: 'x' } });
  assert.equal(out.readStepResult('../../etc', 1, { home }), null);
  assert.equal(out.readStepResult(`${CONVERSATION}/..`, 1, { home }), null);
  assert.equal(out.readStepResult(CONVERSATION, -1, { home }), null);
  assert.equal(out.readStepResult(CONVERSATION, 1.5, { home }), null);
  assert.equal(out.readStepResult('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 1, { home }), null);
  assert.equal(out.readTaskLog(CONVERSATION, '../../etc/passwd', { home }), '');
});

test('a very long result is cut at the read limit, not read whole', () => {
  const home = brain({ steps: { 5: 'x'.repeat(2 * 1024 * 1024) } });
  assert.ok(out.readStepResult(CONVERSATION, 5, { home }).text.length <= 256 * 1024);
});

test('a task log shows its last lines with spinner overwrites folded away', () => {
  const home = brain({ logs: { 'task-9': 'one\ntwo\nprogress 10%\rprogress 90%\n\nthree\n' } });
  assert.equal(out.readTaskLog(CONVERSATION, `${CONVERSATION}/task-9`, { home, lines: 3 }), 'two\nprogress 90%\nthree');
  assert.equal(out.readTaskLog(CONVERSATION, `${CONVERSATION}/task-9`, { home, lines: 2, head: true }), 'one\ntwo', 'the head says what it is');
  assert.equal(out.readTaskLog(CONVERSATION, 'task-404', { home }), '');
});

test('a task is called by the first line of what it runs, shortened', () => {
  assert.equal(out.taskLabel('\n  make -j8  \nmore', ''), 'make -j8');
  assert.equal(out.taskLabel('', 'compiling\nlinking'), 'compiling');
  assert.equal(out.taskLabel('x'.repeat(200), '').length, 90);
  assert.equal(out.taskLabel('', ''), '');
  assert.equal(out.taskLabel('export PATH="/x/bin:$PATH"\ncd /home/user/dev\nnode --input-type=module - <<\'EOF\'\nimport x', 'Node.js crash'), 'node --input-type=module -', 'setup lines and the heredoc marker are skipped');
});

test('a still-running background task is named by the step that started it, not by its first line of output', () => {
  const home = brain({ transcript: [{ step_index: 140, type: 'GENERIC', status: 'RUNNING', content: BACKGROUND }], logs: { 'task-262': 'node:internal/modules/run_main:107\n' } });
  assert.match(out.findTaskDescription(CONVERSATION, `${CONVERSATION}/task-262`, { home }), /^LD_LIBRARY_PATH=/);
  assert.equal(out.findTaskDescription(CONVERSATION, `${CONVERSATION}/task-9`, { home }), '');
});

// ---- in the engine ----
const fakeChild = () => ({ pid: 0, stdin: { writable: false }, kill() {} });
const step = (index, name, parameters, state = 'ACTIVE') => JSON.stringify({ event: 'step_update', step_update: { conversation_id: CONVERSATION, step_index: index, step_type: 'tool', state, tool_name: name, tool_info: { parameters } } });
async function run(home, lines) {
  const engine = new StreamEngine({ agyThoughtReader: () => [], agyContextReader: () => null, agyHome: home });
  const child = engine.child = fakeChild();
  const events = [];
  engine.on('event', (event) => events.push(event));
  for (const line of lines) await engine.consumeAgyLine(line, child);
  return events;
}

test('a finished Gemini tool card carries the step result, an unknown one stays empty', async () => {
  const home = brain({ steps: { 3: 'Created At: a\nCommand exited with code 0.\n\nhello' } });
  const events = await run(home, [step(3, 'run_command', { CommandLine: 'echo hello' }), step(3, 'run_command', {}, 'DONE'), step(4, 'view_file', { AbsolutePath: '/a' }), step(4, 'view_file', {}, 'DONE')]);
  const ends = events.filter((e) => e.type === 'tool_end');
  assert.equal(ends[0].output, 'Command exited with code 0.\n\nhello');
  assert.equal(ends[1].output, '');
});

test('a failed step still shows what it printed', async () => {
  const home = brain({ steps: { 3: 'Created At: a\nbash: nope: command not found' } });
  const events = await run(home, [step(3, 'run_command', { CommandLine: 'nope' }), step(3, 'run_command', { x: 1 }, 'ERROR')]);
  assert.equal(events.at(-1).output, 'bash: nope: command not found');
  assert.equal(events.at(-1).error, true);
});

test('manage_task names the task by what it runs, learned from the step that started it', async () => {
  const home = brain({ steps: { 262: BACKGROUND, 265: 'Created At: a\nTask "x/task-262" cancelled.' } });
  const events = await run(home, [
    step(262, 'run_command', { CommandLine: 'enroll --help', toolSummary: 'Check the enroll tool' }), step(262, 'run_command', {}, 'DONE'),
    step(265, 'manage_task', { Action: 'kill', TaskId: `${CONVERSATION}/task-262` }), step(265, 'manage_task', {}, 'DONE'),
  ]);
  const kill = events.find((e) => e.type === 'tool_start' && e.name === 'manage_task');
  assert.equal(kill.command, 'kill Check the enroll tool (task-262)');
  assert.equal(events.at(-1).output, 'Task "x/task-262" cancelled.');
});

test('without a summary the task is named by its command; a task from an earlier turn by the first line of its log', async () => {
  const home = brain({ steps: { 262: BACKGROUND }, logs: { 'task-77': '=== [1/3] Compiling benchmark ===\nmore\n' } });
  const events = await run(home, [
    step(262, 'run_command', { CommandLine: 'x' }), step(262, 'run_command', {}, 'DONE'),
    step(270, 'manage_task', { Action: 'status', TaskId: `${CONVERSATION}/task-262` }),
    step(271, 'manage_task', { Action: 'status', TaskId: `${CONVERSATION}/task-77` }),
    step(272, 'manage_task', { Action: 'status', TaskId: `${CONVERSATION}/task-5` }),
  ]);
  const starts = events.filter((e) => e.type === 'tool_start' && e.name === 'manage_task').map((e) => e.command);
  assert.equal(starts[0], 'status LD_LIBRARY_PATH="/usr/local/lib" "/opt/enroll" --help 2>&1 || true (task-262)');
  assert.equal(starts[1], 'status === [1/3] Compiling benchmark === (task-77)');
  assert.equal(starts[2], 'status task-5', 'nothing known: the short id, not the conversation id');
});

test('with no agy folder at all the cards are exactly as before', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-empty-'));
  const events = await run(home, [step(3, 'run_command', { CommandLine: 'ls' }), step(3, 'run_command', {}, 'DONE')]);
  assert.deepEqual(events.map((e) => [e.type, e.output ?? e.command]), [['tool_start', 'ls'], ['tool_end', '']]);
});

test("a call's own one-line summary rides on the start event when it says something the command does not", () => {
  const event = (parameters) => normalizeEvent(JSON.parse(step(1, 'run_command', parameters)), 'gemini');
  assert.equal(event({ CommandLine: 'sha256sum a b', toolSummary: 'Hash release artifacts' }).summary, 'Hash release artifacts');
  assert.equal('summary' in event({ CommandLine: 'ls' }), false);
  assert.equal('summary' in event({ CommandLine: 'ls', toolSummary: 'ls' }), false);
  assert.equal(normalizeEvent(JSON.parse(step(1, 'manage_task', { Action: 'status', TaskId: 'c/task-1' })), 'gemini').command, 'status task-1');
});

test('newer agy file tools are edits that name their file: write_file, edit_file, create_file', () => {
  const start = (name, parameters) => normalizeEvent(JSON.parse(step(1, name, parameters)), 'gemini');
  const write = start('write_file', { Path: 'dual-reader/pam.c', Content: 'a\nb', Overwrite: 'True' });
  assert.deepEqual([write.name, write.command, write.file, write.diff], ['edit', 'dual-reader/pam.c', 'dual-reader/pam.c', '+a\n+b']);
  // The old text is called Target, which a path guess must never take for a path, whatever order the keys arrive in.
  const edit = start('edit_file', { Target: 'old line', Replacement: 'new line', Path: '/src/a.c' });
  assert.deepEqual([edit.name, edit.command, edit.file, edit.diff], ['edit', '/src/a.c', '/src/a.c', '-old line\n+new line']);
  assert.equal(start('create_file', { path: 'x.txt', content: 'hi' }).name, 'edit');
  assert.equal(start('read_file', { Path: '/src/a.c' }).name, 'read_file');
  assert.equal(start('write_to_file', { TargetFile: 'b.txt', CodeContent: 'hi' }).file, 'b.txt', 'older agy as before');
});

test('agy-step-output resolves subagent roles for send_message/manage_subagents and parses subagent 429 SYSTEM_MESSAGE errors', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-subagent-err-'));
  const parentId = '43fa54da-2da0-4e9b-9933-e800c9c90e56';
  const childId = '659714b5-fea5-4859-bfb6-198af418d222';
  const logsDir = path.join(home, '.gemini', 'antigravity-cli', 'brain', parentId, '.system_generated', 'logs');
  const stepDir = path.join(home, '.gemini', 'antigravity-cli', 'brain', parentId, '.system_generated', 'steps', '903');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(stepDir, { recursive: true });
  const sysContent = `The following is a <SYSTEM_MESSAGE>\n<SYSTEM_MESSAGE>\n[Message] sender=system priority=MESSAGE_PRIORITY_HIGH content=The subagent Rust Parity and Grok/ACP Engineer (self) with id "${childId}" encountered an error and has either stopped or failed to start execution: RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 19h46m0s.\n</SYSTEM_MESSAGE>`;
  fs.writeFileSync(path.join(logsDir, 'transcript.jsonl'), [
    JSON.stringify({ step_index: 896, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: `You have 1 active subagent(s):\n[{"role":"Rust Parity and Grok/ACP Engineer","type":"self","conversationId":"${childId}"}]` }),
    JSON.stringify({ step_index: 907, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', content: sysContent }),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(stepDir, 'output.txt'), `Created At: 2026-12-14T17:27:21+01:00\nMessage sent to "${childId}".`);

  assert.equal(out.findSubagentRole(parentId, childId, { home }), 'Rust Parity and Grok/ACP Engineer');
  const readSys = out.readStepSystemMessage(parentId, 907, { home });
  const parsed = out.parseSubagentErrorSystemMessage(readSys);
  assert.equal(parsed?.role, 'Rust Parity and Grok/ACP Engineer');
  assert.equal(parsed?.conversationId, childId);
  assert.match(out.formatSubagentErrorNotice(parsed.role, parsed.error), /Rust Parity and Grok\/ACP Engineer.*resets in 19h46m0s/i);
  assert.equal(out.formatSubagentErrorShort(parsed.error), 'Quota limit (resets in 19h46m0s)');

  const engine = new StreamEngine({ cwd: home });
  engine.agyHome = home;
  const fakeChild = { agyConversationId: parentId, agyHome: home };
  const rawActive = { event: 'step_update', step_update: { conversation_id: parentId, step_index: 903, state: 'ACTIVE', step_type: 'tool', tool_name: 'send_message', tool_info: { parameters: { Recipient: childId, Message: 'Continue!' } } } };
  const enrichedActive = JSON.parse(engine.enrichAgyStep(fakeChild, rawActive, rawActive.step_update));
  assert.equal(normalizeEvent(enrichedActive, 'gemini').command, 'Rust Parity and Grok/ACP Engineer: Continue!');

  const rawDone = { event: 'step_update', step_update: { conversation_id: parentId, step_index: 903, state: 'DONE', step_type: 'tool', tool_name: 'send_message', tool_info: { parameters: {} } } };
  const enrichedDone = JSON.parse(engine.enrichAgyStep(fakeChild, rawDone, rawDone.step_update));
  assert.equal(normalizeEvent(enrichedDone, 'gemini').output, 'Message sent to "Rust Parity and Grok/ACP Engineer".');

  const events = [];
  engine.on('event', (ev) => events.push(ev));
  engine.emitAgySubagentSystemError(fakeChild, 907, parsed);
  engine.emitAgySubagentSystemError(fakeChild, 907, parsed); // deduped
  const notices = events.filter((e) => e.type === 'provider_notice' && e.kind === 'subagent_error');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].warning, true);
  assert.match(notices[0].text, /Rust Parity and Grok\/ACP Engineer.*19h46m0s/);

  fs.rmSync(home, { recursive: true, force: true });
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AgySubagents, transcriptEvents, plainArgs } = require('../lib/agy-subagents.ts');
const { StreamEngine, geminiToolTarget } = require('../lib/stream-engine.ts');

// The shapes below are what agy 's subagent conversations write to brain/<id>/.system_generated/logs/transcript.jsonl.
const PARENT = '93ec19e4-4110-465e-82ed-d5ecb0131e56';
const CHILD = '5301a03f-ccc3-42f5-ac4c-6debf532c16f';
const PROMPT = 'Transcribe pages 73 to 104 (inclusive) into `C:\\Users\\me\\seiten\\073.md`.\n\n### Rules\n1. Check the plan.';
const step = (n, extra) => JSON.stringify({ step_index: n, source: 'MODEL', status: 'DONE', created_at: '2026-10-30T11:07:05Z', ...extra }) + '\n';
const first = JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-10-30T11:07:04Z sender=${PARENT} priority=MESSAGE_PRIORITY_HIGH content=${PROMPT}\n</SYSTEM_MESSAGE>` }) + '\n';

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-sub-'));
  const logs = path.join(home, '.gemini', 'antigravity-cli', 'brain', CHILD, '.system_generated', 'logs');
  fs.mkdirSync(logs, { recursive: true });
  const file = path.join(logs, 'transcript.jsonl');
  fs.writeFileSync(file, first);
  return { home, file };
}

test('transcript steps become viewer events, tool results pair up in call order', () => {
  const state = { pending: [] };
  const describe = (name, params) => geminiToolTarget(name, params);
  const plan = transcriptEvents(JSON.parse(step(1, { type: 'PLANNER_RESPONSE', thinking: 'Check the plan first.', tool_calls: [{ name: 'read_file', args: { Path: '"C:\\\\a\\\\plan.csv"' } }, { name: 'run_command', args: { CommandLine: '"dir"' } }] })), state, describe);
  assert.deepEqual(plan.events.map((e) => e.type), ['thought', 'tool_start', 'tool_start']);
  assert.deepEqual([plan.events[1].name, plan.events[1].command, plan.events[2].name, plan.events[2].command], ['read_file', 'C:\\a\\plan.csv', 'bash', 'dir']);
  const ok = transcriptEvents(JSON.parse(step(2, { type: 'GENERIC', content: 'Created At: x\nCompleted At: y\nShowing lines 1-2 of 2\n1: a' })), state, describe);
  assert.deepEqual(ok.events, [{ type: 'tool_end', toolId: '1-0', output: 'Showing lines 1-2 of 2\n1: a', error: false }]);
  const bad = transcriptEvents(JSON.parse(step(3, { type: 'GENERIC', status: 'ERROR', error: 'file does not exist', content: 'Encountered error' })), state, describe);
  assert.deepEqual([bad.events[0].toolId, bad.events[0].error, bad.events[0].output], ['1-1', true, 'file does not exist']);
  assert.equal(transcriptEvents(JSON.parse(step(4, { type: 'GENERIC', content: 'stray' })), state, describe).events.length, 0, 'a result with no call is ignored');
  const done = transcriptEvents(JSON.parse(step(5, { type: 'PLANNER_RESPONSE', content: 'All 32 files are done.' })), state, describe);
  assert.deepEqual([done.events[0].type, done.finished], ['delta', true]);
  assert.equal(transcriptEvents(JSON.parse(step(6, { type: 'PLANNER_RESPONSE', content: 'Working.', tool_calls: [{ name: 'view_file', args: {} }] })), state, describe).finished, false);
  assert.deepEqual(plainArgs({ a: '"x"', b: 'plain', c: 3 }), { a: 'x', b: 'plain', c: 3 });
});

test('agy invoke_subagent steps put the subagent in the chip and follow its transcript to completion', () => {
  const { home, file } = fixture();
  const e = new StreamEngine({ cwd: os.tmpdir(), interactive: true });
  const events = [];
  e.on('event', (ev) => events.push(ev));
  e.agySubagents = new AgySubagents({ emit: (event) => e.emit('event', { ...event, agent: 'gemini' }), describe: geminiToolTarget, home, pollMs: 3600000 });
  const line = (raw) => e.consumeLine(JSON.stringify(raw), 'gemini');
  const call = { event: 'step_update', step_update: { step_index: 7, step_type: 'tool', tool_name: 'invoke_subagent', conversation_id: PARENT, state: 'ACTIVE', tool_info: { parameters: { Role: 'Transcriber Pages 73-104', TypeName: 'self', Prompt: PROMPT, Model: 'inherit' } } } };
  line(call);
  const start = events.find((ev) => ev.type === 'subagent_start');
  assert.deepEqual([start.id, start.description, start.subagentType, start.prompt], [`agy-${PARENT}-7`, 'Transcriber Pages 73-104', 'self', PROMPT]);
  assert.ok(events.some((ev) => ev.type === 'tool_start' && ev.toolId === 'step-7'), 'the call still shows as a step in the reply');

  line({ event: 'step_update', step_update: { ...call.step_update, state: 'DONE', tool_info: { ...call.step_update.tool_info, output: `Created the following subagent:\n{ "conversationId": "${CHILD}" }` } } });
  assert.equal(events.find((ev) => ev.type === 'subagent_end').launched, true);
  assert.equal(events.filter((ev) => ev.type === 'subagent_start').length, 1, 'the DONE update does not launch it twice');

  fs.appendFileSync(file, step(1, { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'read_file', args: { Path: '"C:\\\\a.csv"' } }] }) + step(2, { type: 'GENERIC', content: 'ok' }));
  e.agySubagents.poll(e.agySubagents.watchers.get(`agy-${PARENT}-7`));
  assert.deepEqual(events.filter((ev) => ev.type === 'subagent_event').map((ev) => ev.event.type), ['tool_start', 'tool_end']);
  assert.ok(!events.some((ev) => ev.type === 'subagent_status'));

  // A half-written last line waits for the rest instead of being lost.
  const last = step(3, { type: 'PLANNER_RESPONSE', content: 'Finished all pages.' });
  fs.appendFileSync(file, last.slice(0, 40));
  e.agySubagents.poll(e.agySubagents.watchers.get(`agy-${PARENT}-7`));
  assert.ok(!events.some((ev) => ev.type === 'subagent_status'));
  fs.appendFileSync(file, last.slice(40));
  e.agySubagents.poll(e.agySubagents.watchers.get(`agy-${PARENT}-7`));
  assert.deepEqual([events.at(-1).type, events.at(-1).status, events.at(-1).id], ['subagent_status', 'completed', `agy-${PARENT}-7`]);
  assert.equal(e.agySubagents.watchers.size, 0);
  fs.rmSync(home, { recursive: true, force: true });
});

test('without a conversation id the transcript is found by its parent and prompt; two launches never share one', () => {
  const { home, file } = fixture();
  const out = [];
  const subs = new AgySubagents({ emit: (event) => out.push(event), describe: geminiToolTarget, home, pollMs: 3600000 });
  subs.launch({ id: 'other', parentId: PARENT, role: 'Other', typeName: 'self', prompt: 'A different task entirely' });
  subs.launch({ id: 'a', parentId: PARENT, role: 'A', typeName: 'self', prompt: PROMPT });
  assert.equal(subs.watchers.get('other').file, null, 'a transcript for another prompt is not taken');
  assert.equal(subs.watchers.get('a').file, file);
  subs.launch({ id: 'b', parentId: PARENT, role: 'B', typeName: 'self', prompt: PROMPT });
  assert.equal(subs.watchers.get('b').file, null, 'already followed');
  fs.appendFileSync(file, step(1, { type: 'PLANNER_RESPONSE', content: 'Done.' }));
  subs.poll(subs.watchers.get('a'));
  assert.deepEqual(out.filter((ev) => ev.type === 'subagent_status').map((ev) => [ev.id, ev.status]), [['a', 'completed']]);
  // The process ending closes what is left, after one last look at the files.
  subs.endAll('ended');
  assert.deepEqual(out.filter((ev) => ev.type === 'subagent_status').map((ev) => [ev.id, ev.status]), [['a', 'completed'], ['other', 'ended'], ['b', 'ended']]);
  assert.equal(subs.watchers.size, 0);
  fs.rmSync(home, { recursive: true, force: true });
});

test('an invoke_subagent that errors, and the flat Role parameters, read sensibly', () => {
  const e = new StreamEngine({ cwd: os.tmpdir(), interactive: true });
  const events = [];
  e.on('event', (ev) => events.push(ev));
  e.consumeLine(JSON.stringify({ event: 'step_update', step_update: { step_index: 2, step_type: 'tool', tool_name: 'invoke_subagent', conversation_id: PARENT, state: 'ERROR', tool_info: { parameters: { Role: 'R', Prompt: 'P' }, error: { message: 'no quota' } } } }), 'gemini');
  assert.deepEqual(events.find((ev) => ev.type === 'subagent_end'), { type: 'subagent_end', id: `agy-${PARENT}-2`, output: 'no quota', error: true, launched: false, agent: 'gemini' });
  assert.equal(geminiToolTarget('invoke_subagent', { Role: 'Transcriber', TypeName: 'self', Prompt: 'x' }), 'Transcriber');
});

test('agy 1.5.30 step_type: subagent with subagent_info + log_uri launches, tails immediately, and settles on manage_subagents kill', () => {
  const { home, file } = fixture();
  const { pathToFileURL } = require('node:url');
  const e = new StreamEngine({ cwd: os.tmpdir(), interactive: true });
  const events = [];
  e.on('event', (ev) => events.push(ev));
  // Point agySubagents at an unrelated home so we prove log_uri resolves directly without home matching.
  e.agySubagents = new AgySubagents({ emit: (event) => e.emit('event', { ...event, agent: 'gemini' }), describe: geminiToolTarget, home: path.join(home, 'unrelated'), pollMs: 3600000 });
  const line = (raw) => e.consumeLine(JSON.stringify(raw), 'gemini');

  line({
    event: 'step_update',
    step_update: {
      conversation_id: PARENT,
      step_index: 357,
      state: 'ACTIVE',
      step_type: 'subagent',
      subagent_info: {
        type_name: 'self',
        role: 'Webview Critical-Path Lazy-Loader',
        initial_prompt: PROMPT,
      },
    },
  });
  const start = events.find((ev) => ev.type === 'subagent_start');
  assert.deepEqual([start.id, start.description, start.subagentType, start.prompt], [`agy-${PARENT}-357`, 'Webview Critical-Path Lazy-Loader', 'self', PROMPT]);

  fs.appendFileSync(file, step(1, { type: 'PLANNER_RESPONSE', thinking: 'Checking scripts', tool_calls: [{ name: 'read_file', args: { Path: '"a.js"' } }] }));
  line({
    event: 'step_update',
    step_update: {
      conversation_id: PARENT,
      step_index: 357,
      state: 'DONE',
      step_type: 'subagent',
      subagent_info: {
        type_name: 'self',
        role: 'Webview Critical-Path Lazy-Loader',
        initial_prompt: PROMPT,
        conversation_id: CHILD,
        log_uri: pathToFileURL(file).href,
      },
    },
  });
  assert.equal(events.find((ev) => ev.type === 'subagent_end')?.launched, true);
  assert.ok(events.some((ev) => ev.type === 'subagent_event' && ev.id === `agy-${PARENT}-357` && ev.event.type === 'thought'));
  assert.ok(events.some((ev) => ev.type === 'subagent_event' && ev.id === `agy-${PARENT}-357` && ev.event.type === 'tool_start'));

  line({
    event: 'step_update',
    step_update: {
      conversation_id: PARENT,
      step_index: 384,
      state: 'DONE',
      step_type: 'tool',
      tool_name: 'manage_subagents',
      tool_info: { parameters: { Action: 'kill', ConversationIds: [CHILD] } },
    },
  });
  assert.ok(events.some((ev) => ev.type === 'subagent_status' && ev.id === `agy-${PARENT}-357` && ev.status === 'stopped'));
  assert.equal(e.agySubagents.watchers.size, 0);
  fs.rmSync(home, { recursive: true, force: true });
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { AuthGate } = require('../lib/auth-gate.ts');
const { showAuthPrompt } = require('../lib/auth-prompt.ts');
const { fakeAccounts } = require('./auth-fixture.ts');

// The gate runs on the real CliAccounts, the object behind the rail's rings; only the CLI process is faked (test/auth-fixture.ts).
function fixture({ pollMs = 5, ...options } = {}) {
  const f = fakeAccounts(options);
  const prompts = [];
  const showPrompt = (block) => {
    const handle = { block, answer: null, closed: false, close() { this.closed = true; this.answer?.('later'); } };
    handle.result = new Promise((resolve) => { handle.answer = resolve; });
    prompts.push(handle);
    return handle;
  };
  const gate = new AuthGate({ accounts: f.accounts, showPrompt, pending: () => 3, pollMs, freshMs: 100 });
  const events = []; gate.on('resolved', (agent) => events.push(['resolved', agent])); gate.on('change', (block) => events.push(['change', block.kind]));
  const resolved = () => events.filter(([type]) => type === 'resolved');
  return { ...f, gate, prompts, events, resolved };
}
const until = async (condition) => { for (let i = 0; i < 200 && !condition(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(condition(), 'condition not reached'); };
const rail = (f, agent = 'codex') => f.accounts.snapshot().providers[agent].fault;

test('a signed-in CLI passes without a popup, and the look is reused for a short while', async () => {
  const f = fixture();
  assert.equal(await f.gate.check('codex'), null);
  assert.equal(await f.gate.check('codex'), null);
  assert.equal(f.calls.look, 1, 'most of the time you are signed in: one cheap look, not one per prompt');
  assert.equal(f.prompts.length, 0);
  f.clock.tick(500);
  await f.gate.check('codex');
  assert.equal(f.calls.look, 2, 'the look expires');
});

test('a signed-out CLI blocks before anything is sent and opens one popup for any number of prompts', async () => {
  const f = fixture({ status: { codex: 'signin' }, pollMs: 5000 });
  const [a, b] = await Promise.all([f.gate.check('codex'), f.gate.check('codex')]);
  assert.equal(a.kind, 'signin'); assert.equal(b.kind, 'signin');
  assert.equal(f.calls.look, 1, 'concurrent callers share one look');
  assert.equal(f.prompts.length, 1, 'one popup per incident');
  const { block } = f.prompts[0];
  assert.match(block.title, /Codex · Not signed in/);
  assert.match(block.message, /3 prompts are waiting/);
  assert.equal(block.button, 'Sign in to Codex');
  assert.equal((await f.gate.check('codex')).kind, 'signin');
  assert.equal(f.calls.look, 1, 'an open incident answers without asking the CLI again');
  f.gate.dispose();
});

test('the gate and the rail read one state: what either finds, the other already knows', async () => {
  // The rail's own round (startup, every 30 minutes, a closed terminal) finds Codex signed out ...
  const f = fixture({ status: { codex: 'signin' }, pollMs: 5000 });
  await f.accounts.check();
  assert.equal(f.calls.look, 1);
  // ... so the next send is blocked from that, without another status command.
  const block = await f.gate.check('codex');
  assert.equal(block.kind, 'signin');
  assert.equal(f.calls.look, 1, 'no second look inside the same half minute');
  assert.equal(block.title.split(' · ')[1], rail(f).title, 'the popup says what the ring says');
  assert.match(block.message, new RegExp(rail(f).detail.slice(0, 30)));
  // And the other way round: a sign-in that ended during a turn turns the ring red too.
  const g = fixture();
  assert.equal(rail(g), null);
  g.gate.expired('codex', '401');
  assert.deepEqual([rail(g).kind, rail(g).expired, rail(g).title], ['signin', true, 'Sign-in expired']);
  f.gate.dispose(); g.gate.dispose();
});

test('the popup button signs in through the browser, then the held prompts are released once', async () => {
  const f = fixture({ status: { codex: 'signin' }, signIn: async (agent, state) => { state[agent] = 'connected'; return { ok: true }; } });
  await f.gate.check('codex');
  f.prompts[0].answer('act');
  await until(() => f.resolved().length);
  assert.equal(f.calls.signIn, 1);
  assert.deepEqual(f.resolved(), [['resolved', 'codex']]);
  assert.equal(await f.gate.check('codex'), null, 'sending is allowed again straight away');
  assert.equal(rail(f), null, 'and the ring is clear');
  f.gate.dispose();
});

test('a sign-in that does not finish asks again with the reason instead of sending', async () => {
  let attempts = 0;
  const f = fixture({ status: { codex: 'signin' }, signIn: async (agent, state) => { if (++attempts > 1) state[agent] = 'connected'; return { ok: attempts > 1 }; } });
  await f.gate.check('codex');
  f.prompts[0].answer('act');
  await until(() => f.prompts.length === 2);
  assert.match(f.prompts[1].block.error, /did not finish.*"codex login"/);
  assert.equal(f.resolved().length, 0);
  f.prompts[1].answer('act');
  await until(() => f.resolved().length);
  f.gate.dispose();
});

test('signing in by hand is noticed by the background look, and "Not now" keeps the prompts held', async () => {
  const f = fixture({ status: { codex: 'signin' } });
  await f.gate.check('codex');
  f.prompts[0].answer('later');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.resolved().length, 0, 'dismissing the popup does not release anything');
  assert.ok(f.gate.incident('codex'));
  f.state.codex = 'connected';
  await until(() => f.resolved().length);
  assert.equal(f.gate.incident('codex'), null);
  f.gate.dispose();
});

test('a sign-in that ends mid-run is only cleared by a sign-in, since the status command may still say "logged in"', async () => {
  const f = fixture(); // status says connected the whole time
  const block = f.gate.expired('codex', 'unexpected status 401 Unauthorized');
  assert.equal(block.expired, true);
  assert.match(f.prompts[0].block.title, /Sign-in expired/);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(f.resolved().length, 0, 'a passing status check alone must not resend into the same 401');
  f.prompts[0].answer('act');
  await until(() => f.resolved().length);
  assert.equal(f.calls.signIn, 1);
  assert.equal(rail(f), null);
  f.gate.dispose();
});

test('an expired sign-in also ends when the CLI is seen signed out and then signed in again', async () => {
  const f = fixture();
  f.gate.expired('codex');
  f.state.codex = 'signin';
  await until(() => f.accounts.expired.codex?.sawBad);
  f.state.codex = 'connected'; // signed in again by hand (its own app, a terminal)
  await until(() => f.resolved().length);
  f.gate.dispose();
});

test('"Check again" trusts a sign-in you did yourself after an expired token', async () => {
  const f = fixture({ pollMs: 5000 });
  f.gate.expired('codex');
  await f.gate.recheck('codex');
  assert.deepEqual(f.resolved(), [['resolved', 'codex']]);
  f.gate.dispose();
});

test('"Check again" while still signed out says so and keeps holding', async () => {
  const f = fixture({ status: { codex: 'signin' }, pollMs: 5000 });
  await f.gate.check('codex');
  await f.gate.recheck('codex');
  assert.equal(f.gate.incident('codex').error, 'Still not signed in.');
  assert.equal(f.resolved().length, 0);
  f.gate.dispose();
});

test('a broken install, a missing CLI and an ended plan each get their own fix', async () => {
  const broken = fixture({ status: { codex: 'broken' }, pollMs: 5000 });
  assert.equal((await broken.gate.check('codex')).kind, 'broken');
  assert.match(broken.prompts[0].block.message, /Missing optional dependency/);
  assert.equal(broken.prompts[0].block.button, 'Repair & sign in');
  broken.prompts[0].answer('act');
  await until(() => broken.calls.terminals === 1);
  broken.gate.dispose();

  const missing = fixture({ status: { codex: 'missing' }, pollMs: 5000 });
  assert.equal((await missing.gate.check('codex')).kind, 'missing');
  assert.equal(missing.prompts[0].block.button, 'Install & sign in');
  missing.gate.dispose();

  const plan = fixture({ pollMs: 5000 });
  await plan.accounts.markUnavailable('codex', { kind: 'plan', reason: 'Needs ChatGPT Plus or above.', detail: 'Free plan.' });
  assert.equal((await plan.gate.check('codex')).kind, 'plan');
  assert.match(plan.prompts[0].block.message, /Free plan/);
  plan.prompts[0].answer('act');
  await until(() => plan.resolved().length);
  assert.equal(plan.accounts.isUnavailable('codex'), false);
  plan.gate.dispose();
});

test('an inconclusive check lets the prompt go: the turn\'s own error is read afterwards', async () => {
  const f = fixture({ status: { codex: 'unknown' } });
  assert.equal(await f.gate.check('codex'), null);
  assert.equal(f.prompts.length, 0);
});

test('CLIs that were not added, and other CLIs, are not held by one that is signed out', async () => {
  const f = fixture({ status: { codex: 'signin' }, pollMs: 5000 });
  await f.gate.check('codex');
  assert.equal(await f.gate.check('claude'), null, 'agents not in the account list are not this gate\'s business');
  const g = fixture({ status: { codex: 'signin' }, agents: ['claude', 'codex'], pollMs: 5000 });
  await g.gate.check('codex');
  assert.equal(await g.gate.check('claude'), null, 'a signed-in CLI still sends while another one is held');
  f.gate.dispose(); g.gate.dispose();
});

test('Antigravity signs in from its own setup terminal (no IDE needed) and is released when it works', async () => {
  const f = fixture({ agents: ['gemini'], status: { gemini: 'signin' } });
  const block = await f.gate.check('gemini');
  assert.equal(block.action, 'fixCli');
  assert.equal(f.prompts[0].block.button, 'Sign in to Gemini / Antigravity');
  f.state.gemini = 'connected';
  await until(() => f.resolved().length);
  f.gate.dispose();
});

test('pressing the rail\'s button with nothing held signs in without opening a popup', async () => {
  const f = fixture({ status: { codex: 'signin' }, signIn: async (agent, state) => { state[agent] = 'connected'; return { ok: true }; } });
  await f.accounts.check();
  assert.equal(rail(f).action, 'fixCli');
  await f.gate.act('codex');
  assert.equal(f.calls.signIn, 1);
  assert.equal(rail(f), null);
  assert.equal(f.prompts.length, 0);
  f.gate.dispose();
});

test('the Windows popup passes its text through the environment and maps the exit to a choice', async () => {
  const spawned = [];
  const spawnImpl = (cmd, args, options) => {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.kill = () => { child.killed = true; };
    spawned.push({ cmd, args, options, child });
    return child;
  };
  assert.equal(showAuthPrompt({ title: 'x' }, { platform: 'darwin' }), null); // Linux has its own notification popup: test/linux-integration.test.ts
  const prompt = showAuthPrompt({ title: 'Codex is signed out', message: 'it is `$(calc)` "quoted"', steps: ['one', 'two'], button: 'Sign in to Codex' }, { platform: 'win32', spawnImpl });
  const { cmd, args, options } = spawned[0];
  assert.equal(cmd, 'powershell.exe');
  assert.ok(args.includes('-STA') && args.includes('-File'));
  assert.equal(args.some((arg) => arg.includes('calc')), false, 'text is never part of the command line');
  assert.equal(options.env.AUTH_MESSAGE, 'it is `$(calc)` "quoted"');
  assert.equal(options.env.AUTH_STEPS, 'one\ntwo');
  spawned[0].child.stdout.emit('data', 'act\r\n'); spawned[0].child.emit('close');
  assert.equal(await prompt.result, 'act');
  const dismissed = showAuthPrompt({ title: 'x' }, { platform: 'win32', spawnImpl });
  spawned[1].child.emit('close');
  assert.equal(await dismissed.result, 'later');
  const broken = showAuthPrompt({ title: 'x' }, { platform: 'win32', spawnImpl });
  spawned[2].child.emit('error', new Error('spawn powershell.exe ENOENT'));
  assert.equal(await broken.result, 'later');
  broken.close();
  assert.equal(spawned[2].child.killed, true);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { subscriptionBilled } = require('../lib/billing-mode.ts');

const home = path.join('C:', 'Users', 'me');
const files = (map) => (file) => map[path.relative(home, file).split(path.sep).join('/')] ?? null;
const opts = (map, env = {}) => ({ env, home, readFile: files(map) });

test('Claude counts as a subscription only when it is signed in with an account and no API key is configured', () => {
  const signedIn = { '.claude.json': { oauthAccount: {} } };
  assert.equal(subscriptionBilled('claude', opts(signedIn)), true);
  assert.equal(subscriptionBilled('claude', opts({ '.claude/.credentials.json': { claudeAiOauth: {} } })), false, 'does not use stored credentials to detect billing');
  assert.equal(subscriptionBilled('claude', opts({})), false, 'no sign-in seen: not assumed');
  assert.equal(subscriptionBilled('claude', opts(signedIn, { ANTHROPIC_API_KEY: 'sk-x' })), false);
  assert.equal(subscriptionBilled('claude', opts(signedIn, { CLAUDE_CODE_USE_BEDROCK: '1' })), false);
  assert.equal(subscriptionBilled('claude', opts(signedIn, { CLAUDE_CODE_USE_BEDROCK: '0' })), true);
  assert.equal(subscriptionBilled('claude', opts({ ...signedIn, '.claude/settings.json': { apiKeyHelper: 'get-key' } })), false);
  assert.equal(subscriptionBilled('claude', opts({ ...signedIn, '.claude/settings.json': { env: { ANTHROPIC_API_KEY: 'sk-x' } } })), false);
});

test('Codex counts as a subscription only in ChatGPT sign-in mode without an API key', () => {
  assert.equal(subscriptionBilled('codex', opts({ '.codex/auth.json': { auth_mode: 'chatgpt', OPENAI_API_KEY: null } })), true);
  assert.equal(subscriptionBilled('codex', opts({ '.codex/auth.json': { auth_mode: 'apikey', OPENAI_API_KEY: 'sk-x' } })), false);
  assert.equal(subscriptionBilled('codex', opts({ '.codex/auth.json': { auth_mode: 'chatgpt' } }, { OPENAI_API_KEY: 'sk-x' })), false);
  assert.equal(subscriptionBilled('codex', opts({})), false);
});

test('Antigravity counts as a subscription unless a Google API key or Vertex is configured', () => {
  assert.equal(subscriptionBilled('gemini', opts({})), true);
  assert.equal(subscriptionBilled('gemini', opts({}, { GEMINI_API_KEY: 'k' })), false);
  assert.equal(subscriptionBilled('gemini', opts({}, { GOOGLE_GENAI_USE_VERTEXAI: 'true' })), false);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { claudeFiles } = require('../lib/quota-sources.ts');

test('Claude state: CLAUDE_CONFIG_DIR wins, then ~/.claude.json, then the synced folder', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-files-'));
  try {
    assert.equal(claudeFiles('/h', '/custom').state, path.join('/custom', '.claude.json'));
    assert.equal(claudeFiles(home, '').dir, path.join(home, 'Nextcloud', 'ClaudeConfig'), 'nothing installed here: the synced folder');
    fs.writeFileSync(path.join(home, '.claude.json'), '{}');
    assert.deepEqual(claudeFiles(home, ''), {
      dir: path.join(home, '.claude'), state: path.join(home, '.claude.json'),
    });
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseVersion, parseAgyLatest, isNewer, parseCodexModels, parseClaudeModels, parseAgyModels, CliHub } = require('../lib/cli-tools.ts');
const { MODEL_CATALOG, AVAILABLE_MODELS, setModelCatalog, setFavoriteModels, modelOption, defaultModel } = require('../lib/model-catalog.ts');

test('parseVersion: pulls x.y.z out of each CLI\'s --version line', () => {
  assert.equal(parseVersion('codex-cli 0.159.2'), '0.159.2');
  assert.equal(parseVersion('2.1.284 (Claude Code)'), '2.1.284');
  assert.equal(parseVersion('1.2.14\n'), '1.2.14');
  assert.equal(parseVersion('no version here'), null);
});

test('automatic version checks expose progress and deduplicate overlapping checks for every provider', async () => {
  let finish;
  let calls = 0;
  const broadcasts = [];
  const hub = new CliHub({ store: { get: () => [] }, promptStore: { get: () => ({}) }, broadcast: (message) => broadcasts.push(message),
    checkVersionsImpl: () => { calls++; return new Promise((resolve) => { finish = resolve; }); } });
  const first = hub.check();
  assert.equal(hub.snapshot().checking, true);
  assert.equal(hub.check(), first);
  assert.equal(calls, 1);
  finish({ claude: { version: '2.1.286', latest: '2.1.286', outdated: false },
    codex: { version: '0.159.3', latest: '0.159.4', outdated: true },
    gemini: { version: '1.2.14', latest: null, outdated: false } });
  await first;
  assert.equal(hub.snapshot().checking, false);
  assert.deepEqual(hub.snapshot().updates, ['codex']);
  assert.equal(broadcasts.find((message) => message.type === 'cliStatus').checking, true);
  assert.equal(broadcasts.at(-1).checking, false);
});

test('update all starts outdated enabled CLIs in parallel and isolates failures', async () => {
  const started = [], finish = {};
  const hub = new CliHub({ store: { get: () => [] }, promptStore: { get: () => ({}) }, broadcast() {} });
  hub.accounts = { isEnabled: (agent) => agent !== 'gemini' };
  hub.versions = Object.fromEntries(['claude', 'codex', 'gemini'].map(agent => [agent, { outdated: true }]));
  hub.update = agent => { started.push(agent); return new Promise((resolve, reject) => { finish[agent] = { resolve, reject }; }); };
  const pending = hub.updateAll();
  assert.deepEqual(started, ['claude', 'codex'], 'both start before either finishes; disabled CLI is skipped');
  finish.claude.reject(new Error('Update failed'));
  finish.codex.resolve();
  assert.deepEqual((await pending).map(result => result.status), ['rejected', 'fulfilled']);
  hub.versions = { claude: { outdated: false }, codex: { outdated: false } };
  started.length = 0;
  await hub.updateAll();
  assert.deepEqual(started, [], 'current CLIs are skipped');
});

test('favorite editors persist individual permissions and carry configuration when reasoning changes', () => {
  const memory = (initial) => { let value = initial; return { get: () => value, set: (next) => { value = next; } }; };
  const models = parseCodexModels(JSON.stringify({ models: [{ slug: 'gpt-9-sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }] }] }));
  const store = memory([models[0]]), settingsStore = memory({}), promptStore = memory({});
  const hub = new CliHub({ store, settingsStore, promptStore, cacheStore: memory(models), broadcast() {} });
  hub.setModelSettings(models[0].id, 'ask');
  hub.setModelSettings(models[1].id, 'fullAccess');
  assert.equal(hub.modelSettings[models[1].id], undefined, 'only favorites may be configured');
  hub.setPrompt(models[0].id, models[0].label, 'Check sources.');
  hub.changeFavorite(models[0].id, models[1].id);
  assert.equal(store.get()[0].effort, 'high');
  assert.equal(settingsStore.get()[models[1].id].permissionMode, 'ask');
  assert.equal(promptStore.get()[models[1].id].text, 'Check sources.');
  hub.setModelSettings(models[1].id, 'inherit');
  assert.equal(settingsStore.get()[models[1].id], undefined);
  hub.setModelSettings(models[1].id, 'invalid');
  assert.equal(settingsStore.get()[models[1].id], undefined);
  const blankStore = memory([models[0]]);
  const blankHub = new CliHub({ store: blankStore, promptStore: memory({ [models[0].model]: { text: 'Legacy shared prompt' } }), cacheStore: memory(models), broadcast() {} });
  blankHub.setPrompt(models[0].id, models[0].label, '');
  blankHub.changeFavorite(models[0].id, models[1].id);
  assert.equal(blankHub.prompts[models[1].id].text, '', 'reasoning changes retain an explicit cleared prompt');
});

test('parseAgyLatest: the stable version, but only once it is rolled out to everyone', () => {
  assert.equal(parseAgyLatest('Antigravity CLI auto updater is running! Stable Version: 1.2.14. Rolled out to 100%'), '1.2.14');
  assert.equal(parseAgyLatest('Stable Version: 1.3.0. Rolled out to 20%'), null);
  assert.equal(parseAgyLatest('<html>404</html>'), null);
});

test('isNewer: compares numerically, not as text', () => {
  assert.equal(isNewer('0.159.3', '0.159.2'), true);
  assert.equal(isNewer('2.1.286', '2.1.284'), true);
  assert.equal(isNewer('1.10.0', '1.9.0'), true);
  assert.equal(isNewer('1.2.14', '1.2.14'), false);
  assert.equal(isNewer('0.9.0', '0.159.2'), false);
});

test('parseCodexModels: one entry per listed model and effort, hidden models dropped', () => {
  const json = JSON.stringify({ models: [
    { slug: 'gpt-6.1-sol', display_name: 'GPT-6.1-Sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }] },
    { slug: 'codex-auto-review', display_name: 'Auto Review', visibility: 'hide', supported_reasoning_levels: [{ effort: 'high' }] },
  ] });
  const entries = parseCodexModels(json);
  assert.deepEqual(entries.map((e) => e.id), ['gpt-6.1-sol-low', 'gpt-6.1-sol-high']);
  assert.equal(entries[1].model, 'gpt-6.1-sol');
  assert.equal(entries[1].effort, 'high');
  assert.equal(entries[1].label, 'GPT 6.1 Sol High');
  assert.equal(entries[1].shortLabel, 'Sol');
  assert.deepEqual(parseCodexModels('not json'), []);
});

test('parseAgyModels: tab-separated id and label, banner line ignored', () => {
  const entries = parseAgyModels('Fetching available models...\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)\n');
  assert.equal(entries.length, 1);
  assert.deepEqual([entries[0].id, entries[0].agent, entries[0].model, entries[0].effort], ['gemini-3.8-flash-high', 'gemini', 'gemini-3.8-flash-high', null]);
  assert.equal(entries[0].shortLabel, 'Flash');
  assert.equal(entries[0].label, 'Gemini 3.8 Flash High');
});

test('picker has no built-ins; shuffled favorites group a model\'s efforts together', () => {
  setModelCatalog([]);
  setFavoriteModels([]);
  assert.equal(MODEL_CATALOG.length, 0);
  const models = parseCodexModels(JSON.stringify({ models: [
    { slug: 'gpt-6.1-sol', display_name: 'GPT-6.1-Sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'high' }, { effort: 'medium' }] },
    { slug: 'gpt-6-astra', display_name: 'GPT-6-Astra', visibility: 'list', supported_reasoning_levels: [{ effort: 'high' }] },
  ] }));
  setModelCatalog(models);
  const solHigh = models.find((entry) => entry.id === 'gpt-6.1-sol-high');
  const solMedium = models.find((entry) => entry.id === 'gpt-6.1-sol-medium');
  const astraHigh = models.find((entry) => entry.id === 'gpt-6-astra-high');
  setFavoriteModels([solHigh, astraHigh, { ...solMedium, label: 'GPT-6.1-Sol Medium' }, solHigh]);
  assert.deepEqual(MODEL_CATALOG.map((entry) => entry.label), ['GPT 6.1 Sol Medium', 'GPT 6.1 Sol High', 'GPT 6 Astra High']);
  setFavoriteModels([]);
  assert.equal(MODEL_CATALOG.length, 0);
  assert.equal(modelOption(solHigh.id).effort, 'high', 'a saved chat still resolves an unfavorited model');
});

test('Claude initialize discovery deduplicates aliases and uses reported efforts and versions', () => {
  const response = { type: 'control_response', response: { request_id: 'model-discovery', response: { models: [
    { value: 'default', resolvedModel: 'claude-opus-9-2', displayName: 'Default (recommended)', supportedEffortLevels: ['medium', 'high'] },
    { value: 'opus', resolvedModel: 'claude-opus-9-2', displayName: 'Opus 9.2', supportedEffortLevels: ['medium', 'high'] },
    { value: 'haiku', resolvedModel: 'claude-haiku-7', displayName: 'Haiku 7' },
  ] } } };
  const entries = parseClaudeModels('startup noise\n' + JSON.stringify(response));
  assert.equal(entries.length, 3);
  assert.equal(entries.find((entry) => entry.isDefault).label, 'Claude Opus 9.2 Medium');
  assert.equal(entries.find((entry) => entry.effort === 'high').brand, 'opus');
  assert.equal(entries.find((entry) => entry.model === 'claude-haiku-7').effort, null);
  assert.deepEqual(parseClaudeModels('invalid'), []);
});

test('CLI hub refresh updates cached names, preserves favorites and survives a provider failure', async () => {
  const memory = (initial) => { let value = initial; return { get: () => value, set: (next) => { value = next; } }; };
  const codex = parseCodexModels(JSON.stringify({ models: [{ slug: 'gpt-9-sol', display_name: 'GPT-9-Sol', visibility: 'list', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }] }] }));
  const store = memory([{ ...codex[1], label: 'old-name' }]);
  const cacheStore = memory(codex);
  const seenProvidersStore = memory([]);
  const broadcasts = [];
  let discovered = { codex, claude: null, gemini: null };
  const options = { store, cacheStore, seenProvidersStore, promptStore: memory({}), broadcast: (message) => broadcasts.push(message), discover: async () => discovered };
  const hub = new CliHub(options);
  await hub.refreshModels();
  assert.equal(MODEL_CATALOG[0].label, 'GPT 9 Sol High');
  assert.equal(defaultModel('codex').effort, 'high');
  discovered = { codex: null, claude: null, gemini: null };
  await hub.refreshModels();
  assert.equal(AVAILABLE_MODELS.length, 2, 'failed discovery keeps cache');
  assert.ok(broadcasts.some((message) => message.type === 'modelCatalog'));
  hub.toggleFavorite(codex[1].id);
  assert.equal(MODEL_CATALOG.length, 0, 'every model can be removed');
  await hub.refreshModels();
  assert.equal(MODEL_CATALOG.length, 0, 'refresh never re-adds removed favorites');
  discovered = { codex: { error: 'discovery failed' } };
  await hub.refreshModels();
  const restored = new CliHub(options);
  assert.equal(restored.fetched.length, 0, 'restart has an empty discovery cache');
  discovered = { codex };
  await restored.refreshModels();
  assert.equal(MODEL_CATALOG.length, 0, 'rediscovery after restart respects the empty favorites');
  restored.toggleFavorite(codex[0].id);
  assert.equal(MODEL_CATALOG[0].label, 'GPT 9 Sol Medium');
  assert.equal(new CliHub(options).fetched.length, 2, 'restart loads dynamic cache before discovery');
  assert.equal(MODEL_CATALOG[0].effort, 'medium');
});

test('CLI hub reports a discovery error and drops that provider\'s cached list instead of showing stale models', async () => {
  const memory = (initial) => { let value = initial; return { get: () => value, set: (next) => { value = next; } }; };
  const copilot = [{ id: 'copilot-old', agent: 'copilot', model: 'old', effort: null, label: 'Copilot · Old' }];
  const codex = parseCodexModels(JSON.stringify({ models: [{ slug: 'gpt-9-sol', display_name: 'GPT-9-Sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'medium' }] }] }));
  let discovered = { codex, copilot: { error: 'Could not discover Copilot models: not authenticated' } };
  const hub = new CliHub({ store: memory([]), cacheStore: memory([...codex, ...copilot]), promptStore: memory({}), broadcast() {}, discover: async () => discovered });
  await hub.refreshModels();
  assert.deepEqual(hub.snapshot().modelErrors, { copilot: 'Could not discover Copilot models: not authenticated' });
  assert.equal(hub.fetched.some((entry) => entry.agent === 'copilot'), false);
  assert.equal(hub.fetched.length, codex.length);
  discovered = { codex, copilot };
  await hub.refreshModels();
  assert.deepEqual(hub.snapshot().modelErrors, {}, 'a later success clears the error');
  assert.equal(hub.fetched.some((entry) => entry.id === 'copilot-old'), true);
});

})();

(() => {
// Replays deterministic bidirectional Codex `app-server` JSON-RPC fixtures
// (extensions/chat/test/fixtures/codex-app-server/*.json) through the real
// `CodexAppServer` stdio transport and `StreamEngine`.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CodexAppServer } = require('../lib/codex-app-server.ts');
const { StreamEngine } = require('../lib/stream-engine.ts');
require('./model-fixture.ts').seedModels();

const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'codex-app-server');
const FIXTURE_FILES = fs.readdirSync(FIXTURE_DIR).filter((name) => name.endsWith('.json')).sort();

const LEAKS = [
  [/\/home\/(?!user\b)[a-z][\w.-]*/i, 'a home directory'],
  [/[A-Z]:\\Users\\(?!user\b)[^\\"\s]+/i, 'a Windows user folder'],
  [/\/Users\/(?!user\b)[a-z][\w.-]*/i, 'a macOS user folder'],
  [/[\w.+-]+@(?!example\.(com|org)\b)[\w-]+\.[\w.-]+/i, 'an email address'],
  [/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[\w.-]{20,}|eyJ[\w-]{20,}\.[\w-]{10,})/, 'a token'],
];

function subsetMatch(actual, expected, pathLabel = '') {
  if (expected === null || typeof expected !== 'object') {
    assert.deepEqual(actual, expected, `mismatch at ${pathLabel || 'root'}`);
    return;
  }
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `expected array at ${pathLabel}`);
    assert.equal(actual.length, expected.length, `array length mismatch at ${pathLabel}`);
    for (let i = 0; i < expected.length; i += 1) subsetMatch(actual[i], expected[i], `${pathLabel}[${i}]`);
    return;
  }
  assert.ok(actual && typeof actual === 'object', `expected object at ${pathLabel}`);
  for (const [key, val] of Object.entries(expected)) {
    subsetMatch(actual[key], val, pathLabel ? `${pathLabel}.${key}` : key);
  }
}

class PipedFakeChild extends EventEmitter {
  constructor() {
    super();
    this.pid = 42000;
    this.exitCode = null;
    this.signalCode = null;
    this.killed = false;
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
    this.stdin = new EventEmitter();
    this.stdin.writable = true;
    this.inbox = [];
    this.waiters = [];
    this.methodOrder = [];
    this.stdin.write = (chunk) => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        assert.equal('jsonrpc' in msg, false, `Codex app-server JSONL must not include jsonrpc: ${line}`);
        if (msg.method) this.methodOrder.push(msg.method);
        this.inbox.push(msg);
      }
      this.flushWaiters();
      return true;
    };
    this.stdin.end = () => { this.stdin.writable = false; };
  }

  flushWaiters() {
    for (let i = this.waiters.length - 1; i >= 0; i -= 1) {
      const waiter = this.waiters[i];
      const idx = this.inbox.findIndex(waiter.predicate);
      if (idx >= 0) {
        const [msg] = this.inbox.splice(idx, 1);
        this.waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(msg);
      }
    }
  }

  nextMessage(predicate, label, timeoutMs = 3000) {
    const idx = this.inbox.findIndex(predicate);
    if (idx >= 0) return Promise.resolve(this.inbox.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pos = this.waiters.indexOf(waiter);
        if (pos >= 0) this.waiters.splice(pos, 1);
        reject(new Error(`Timed out waiting for client message: ${label}; remaining inbox: ${JSON.stringify(this.inbox)}`));
      }, timeoutMs);
      const waiter = { predicate, resolve, timer };
      this.waiters.push(waiter);
    });
  }

  sendToClient(message) {
    this.stdout.emit('data', Buffer.from(`${JSON.stringify(message)}\n`, 'utf8'));
  }

  kill() {
    this.killed = true;
    this.exitCode = 0;
  }
}

async function replayFixture(fixture) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-codex-fixture-'));
  const child = new PipedFakeChild();
  const events = [];
  const eventWaiters = [];
  const held = new Map();

  const engine = new StreamEngine({
    cwd,
    ...(fixture.engineOptions || {}),
    codexServerFactory: (options) => new CodexAppServer({
      ...options,
      locateImpl: () => ({ agent: 'codex', path: 'codex-fixture', checked: ['codex-fixture'] }),
      spawnImpl: () => child,
    }),
  });

  const matchEvent = (ev, type, match) => {
    if (ev.type !== type) return false;
    if (!match) return true;
    return Object.entries(match).every(([k, v]) => JSON.stringify(ev[k]) === JSON.stringify(v));
  };

  engine.on('event', (event) => {
    const cloned = JSON.parse(JSON.stringify(event));
    events.push(cloned);
    for (let i = eventWaiters.length - 1; i >= 0; i -= 1) {
      const w = eventWaiters[i];
      if (matchEvent(cloned, w.type, w.match)) {
        eventWaiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(cloned);
      }
    }
  });

  let eventCursor = 0;
  const waitForEvent = (type, match, timeoutMs = 3000) => {
    for (let i = eventCursor; i < events.length; i += 1) {
      if (matchEvent(events[i], type, match)) {
        eventCursor = i + 1;
        return Promise.resolve(events[i]);
      }
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pos = eventWaiters.indexOf(w);
        if (pos >= 0) eventWaiters.splice(pos, 1);
        reject(new Error(`Timed out waiting for event ${type} ${JSON.stringify(match || {})}; saw: ${JSON.stringify(events)}`));
      }, timeoutMs);
      const w = {
        type,
        match,
        timer,
        resolve: (ev) => {
          eventCursor = events.length;
          resolve(ev);
        },
      };
      eventWaiters.push(w);
    });
  };

  try {
    for (const step of fixture.steps) {
      switch (step.action) {
        case 'start_turn':
          engine.start({ agent: 'codex', ...step.turn });
          break;
        case 'expect_request': {
          const msg = await child.nextMessage((m) => m.method === step.method && 'id' in m, `request ${step.method}`);
          if (step.paramsMatch) subsetMatch(msg.params, step.paramsMatch, `${step.method}.params`);
          if (step.holdAs) held.set(step.holdAs, msg.id);
          else {
            child.sendToClient({ id: msg.id, result: step.reply ?? {} });
            await new Promise((resolve) => setImmediate(resolve));
          }
          break;
        }
        case 'expect_notification': {
          const msg = await child.nextMessage((m) => m.method === step.method && !('id' in m), `notification ${step.method}`);
          if (step.paramsMatch) subsetMatch(msg.params, step.paramsMatch, `${step.method}.params`);
          break;
        }
        case 'expect_response': {
          const msg = await child.nextMessage((m) => !m.method && String(m.id) === String(step.id), `response id=${step.id}`);
          if ('result' in step) assert.deepEqual(msg.result, step.result, `response result mismatch for id=${step.id}`);
          if (step.errorMessageMatch) {
            assert.ok(msg.error && typeof msg.error.message === 'string', `expected JSON-RPC error for id=${step.id}`);
            assert.match(msg.error.message, new RegExp(step.errorMessageMatch, 'i'));
          }
          break;
        }
        case 'assert_no_request': {
          // Allow several microtask/macrotask ticks so any premature send would surface.
          await new Promise((resolve) => setTimeout(resolve, 25));
          const premature = child.inbox.find((m) => m.method === step.method);
          assert.equal(premature, undefined, `unexpected premature request ${step.method}: ${JSON.stringify(premature)}`);
          break;
        }
        case 'reply_held': {
          assert.ok(held.has(step.key), `unknown held request key ${step.key}`);
          const id = held.get(step.key);
          held.delete(step.key);
          child.sendToClient({ id, result: step.reply ?? {} });
          await new Promise((resolve) => setImmediate(resolve));
          break;
        }
        case 'server_notify':
          child.sendToClient({ method: step.method, params: step.params || {} });
          break;
        case 'server_request':
          child.sendToClient({ id: step.id, method: step.method, params: step.params || {} });
          break;
        case 'respond_approval':
          assert.equal(engine.respondToApproval(step.actionId, Boolean(step.approved), { always: Boolean(step.always) }), true);
          break;
        case 'respond_question':
          assert.equal(engine.respondToQuestion(step.actionId, step.answers), true);
          break;
        case 'interrupt':
          assert.equal(engine.interrupt(), true);
          break;
        case 'wait_event':
          await waitForEvent(step.type, step.match);
          break;
        default:
          throw new Error(`Unknown fixture step action: ${step.action}`);
      }
    }
    return { events, methodOrder: child.methodOrder };
  } finally {
    engine.dispose();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

assert.ok(FIXTURE_FILES.length >= 5, 'expected at least 5 Codex app-server fixtures');

for (const file of FIXTURE_FILES) {
  const fullPath = path.join(FIXTURE_DIR, file);
  const rawText = fs.readFileSync(fullPath, 'utf8');
  const fixture = JSON.parse(rawText);

  test(`codex app-server fixture ${fixture.name}: holds no personal data`, () => {
    for (const [pattern, what] of LEAKS) {
      assert.doesNotMatch(rawText, pattern, `${file} contains ${what}`);
    }
  });

  test(`codex app-server fixture ${fixture.name}: replays deterministically over piped JSONL`, async () => {
    const { events, methodOrder } = await replayFixture(fixture);
    assert.deepEqual(methodOrder, fixture.expectedRequestOrder);
    assert.deepEqual(events, fixture.expectedEvents);
  });
}

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { CodexThreadTitles, codexThreadTitle } = require('../lib/codex-thread-titles.ts');

test('saved title repair stays outside activation and yields between chats', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const reads = [], calls = [];
  const sync = new CodexThreadTitles({ server: { async request(method, params) { calls.push({ method, ...params }); }, dispose() {} } });
  sync.repairSaved({
    list: () => [{ id: 'a', models: ['codex'] }, { id: 'skip', models: ['claude'] }, { id: 'b', models: ['codex'] }, { id: 'c', models: ['codex'] }],
    load: id => { reads.push(id); return { projectId: 'p', title: id, sessions: { codex: { id } } }; },
  }, { get: () => ({ name: 'Project' }) });
  assert.deepEqual(reads, []);
  t.mock.timers.tick(3000); await sync.queue;
  assert.deepEqual(reads, ['a']);
  t.mock.timers.tick(10); await sync.queue;
  assert.deepEqual(reads, ['a', 'b']);
  assert.ok(calls.every(call => call.method === 'thread/name/set'));
  sync.dispose();
  t.mock.timers.tick(10000);
  assert.deepEqual(reads, ['a', 'b'], 'disposal cancels remaining repair');
});

test('Codex names use the Clanker marker, project and chat title, never the handoff', () => {
  assert.equal(codexThreadTitle({ title: 'Customer edit mode', taskState: { latestRequest: 'PRIVATE HANDOFF' } }, { name: 'Visor' }), '🤖 Visor · Customer edit mode');
  assert.equal(codexThreadTitle({ messages: [{ role: 'user', text: 'Fix login' }] }, { name: 'Project\nName' }), '🤖 Project Name · Fix login');
});

test('metadata sync deduplicates saves, updates renames and session replacements, and retries errors', async () => {
  const calls = [], errors = [];
  let fail = false;
  const server = { async request(method, params) { calls.push({ method, params }); if (fail) throw new Error('offline'); }, dispose() {} };
  const sync = new CodexThreadTitles({ server, onError: error => errors.push(error.message) });
  const chat = { title: 'Fix login', sessions: { codex: { id: 'thread-one' } } };
  const project = { name: 'Clanker Controller' };
  await sync.sync({}, project);
  await Promise.all([sync.sync(chat, project), sync.sync(chat, project)]);
  assert.deepEqual(calls, [{ method: 'thread/name/set', params: { threadId: 'thread-one', name: '🤖 Clanker Controller · Fix login' } }]);
  chat.title = 'Login repaired';
  await sync.sync(chat, project);
  project.name = 'New project';
  await sync.sync(chat, project);
  chat.sessions.codex.id = 'thread-two';
  fail = true;
  await sync.sync(chat, project);
  assert.deepEqual(errors, ['offline']);
  fail = false;
  await sync.sync(chat, project);
  assert.equal(calls.at(-1).params.threadId, 'thread-two');
  assert.equal(calls.at(-1).params.name, '🤖 New project · Login repaired');
  assert.ok(calls.every(call => call.method === 'thread/name/set'), 'no turns are started');
  const count = calls.length;
  sync.dispose();
  await sync.sync({ ...chat, title: 'Later' }, project);
  assert.equal(calls.length, count);
});

test('rapid name edits retain the latest requested title', async () => {
  const calls = [];
  const sync = new CodexThreadTitles({ server: { async request(_method, params) { calls.push(params); } } });
  const chat = { title: 'Old title', sessions: { codex: { id: 'thread' } } };
  const first = sync.sync(chat, { name: 'Visor' });
  chat.title = 'New title';
  await sync.sync(chat, { name: 'Visor' });
  await first;
  assert.deepEqual(calls, [{ threadId: 'thread', name: '🤖 Visor · New title' }]);
});

test('a settled name is not sent again after a restart, and a thread this computer never had is not retried or logged', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-titles-'));
  try {
    const stateFile = path.join(dir, 'codex-thread-titles.json');
    const calls = [], errors = [];
    const server = { async request(_method, params) { calls.push(params.threadId); if (params.threadId === 'gone') throw new Error('no rollout found for thread id gone'); }, dispose() {} };
    const first = new CodexThreadTitles({ server, stateFile, onError: error => errors.push(error.message) });
    const project = { name: 'P' };
    await first.sync({ id: 'a', title: 'One', sessions: { codex: { id: 'ta' } } }, project);
    await first.sync({ id: 'b', title: 'Two', sessions: { codex: { id: 'gone' } } }, project);
    assert.deepEqual(errors, [], 'a missing thread is settled, not an error');
    const loads = [];
    const restarted = new CodexThreadTitles({ server, stateFile });
    const list = () => [{ id: 'a', title: 'One', projectId: 'p', models: ['codex'] }, { id: 'b', title: 'Two', projectId: 'p', models: ['codex'] }, { id: 'c', title: 'Three', projectId: 'p', models: ['codex'] }];
    restarted.repairSaved({ list, load: id => { loads.push(id); return null; } }, { get: () => project });
    t.mock.timers.tick(3000);
    restarted.dispose();
    assert.deepEqual(loads, ['c'], 'only the chat that was never settled is loaded');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { GeminiApiKeys, covers, periodStart, periodEnd, describeBillingTransition, UNPRICED_TURN_USD } = require('../lib/gemini-api-keys.ts');

const KEYS = ['AIzaSyA' + 'a'.repeat(32), 'AIzaSyB' + 'b'.repeat(32), 'AIzaSyC' + 'c'.repeat(32), 'AIzaSyD' + 'd'.repeat(32)];
const MONDAY = new Date(2026, 11, 7, 10, 0).getTime(); // Mon 2026-12-07 local
const NEXT_MONDAY = new Date(2026, 11, 14, 0, 5).getTime();

function fixture(clock = { t: MONDAY }) {
  let saved;
  const secrets = new Map();
  const api = { secrets: { get: async (k) => secrets.get(k), store: async (k, v) => { secrets.set(k, v); }, delete: async (k) => { secrets.delete(k); } } };
  const make = () => new GeminiApiKeys({ store: { get: () => saved, set: (v) => { saved = JSON.parse(JSON.stringify(v)); } }, secrets: api.secrets, now: () => clock.t });
  return { make, secrets, clock, saved: () => saved };
}

async function four(f) {
  const pool = f.make();
  for (const [i, key] of KEYS.entries()) assert.equal((await pool.add(`Account ${i + 1}`, key)).ok, true);
  return pool;
}

test('only Gemini 4 Neon is covered', () => {
  for (const id of ['gemini-4-neon-high', 'gemini-4-neon-xhigh', 'gemini:gemini-4-neon-low']) assert.equal(covers(id), true, id);
  for (const id of ['gemini-4-carbon-high', 'gemini-4-hydrogen-high', 'claude-opus-5-5-high', '', undefined]) assert.equal(covers(id), false, String(id));
});

test('adding validates the key, rejects duplicates, and the first key switches the pool on', async () => {
  const f = fixture();
  const pool = f.make();
  assert.equal(pool.enabled, false);
  assert.match((await pool.add('x', 'not a key')).error, /AI Studio/);
  assert.equal((await pool.add('Main', KEYS[0])).ok, true);
  assert.equal(pool.enabled, true);
  assert.match((await pool.add('Again', KEYS[0])).error, /already in the pool as Main/);
  const saved = JSON.stringify(f.saved());
  assert.ok(!saved.includes(KEYS[0]), 'the key never reaches globalState');
  assert.equal([...f.secrets.values()][0], KEYS[0]);
  assert.equal(pool.snapshot().keys[0].hint, KEYS[0].slice(-4));
  const authKey = 'AQ.' + 'example_-'.repeat(5);
  assert.match((await pool.add('Incomplete', 'AQ.short')).error, /AI Studio/);
  assert.match((await pool.add('Spaces', authKey + ' extra')).error, /AI Studio/);
  const added = await pool.add('Auth', authKey);
  assert.equal(added.ok, true);
  assert.equal(f.secrets.get('geminiApiKey.' + added.id), authKey);
  assert.ok(!JSON.stringify(f.saved()).includes(authKey), 'the authorization key never reaches globalState');
});

test('four keys at $8 each: in api-first mode a Neon turn runs on the key with the most room, until each is capped', async () => {
  const f = fixture();
  const pool = await four(f);
  await pool.setPriority('api-first');
  await pool.setAutoSwitch(false);
  assert.equal(pool.snapshot().budgetUsd, 32);
  const used = [];
  for (let i = 0; i < 40; i++) {
    const plan = pool.plan('gemini-4-neon-high');
    if (!plan.use) break;
    used.push(plan.id);
    await pool.record(plan.id, 2); // $2 a turn: four turns fill one key
  }
  assert.equal(used.length, 16, 'four keys x four turns of $2');
  assert.equal(pool.snapshot().spentUsd, 32);
  assert.deepEqual(new Set(used.slice(0, 4)).size, 4, 'the first four turns spread over all four keys');
  const blocked = pool.plan('gemini-4-neon-high');
  assert.equal(blocked.use, false);
  assert.match(blocked.blocked, /reached its \$8 cap this month/);
  assert.deepEqual(pool.snapshot().keys.map((k) => k.state), ['capped', 'capped', 'capped', 'capped']);
  // With autoSwitch on (the default), a capped pool falls back to subscription with a notice instead of blocking.
  await pool.setAutoSwitch(true);
  const switched = pool.plan('gemini-4-neon-high');
  assert.equal(switched.use, false);
  assert.equal(switched.blocked, undefined);
  assert.match(switched.fallbackNotice, /Switched to Antigravity subscription/);
});

test('priority modes: auto & subscription-first drain subscription to 0% before spilling to API; api-first drains API first', async () => {
  const f = fixture();
  const pool = await four(f);
  assert.equal(pool.priority, 'auto', 'auto (save API budget) is the default');
  assert.equal(pool.autoSwitch, true, 'automatic switching is the default');

  // Auto mode: stays on Antigravity subscription all the way down to 1% so 5h quota is never stranded; spills at 0%.
  assert.equal(pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 60 } } }).use, false);
  assert.equal(pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 15 } } }).use, false);
  assert.equal(pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 10 } } }).use, false);
  assert.equal(pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 1 } } }).use, false);
  const zeroSpill = pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 0 } } });
  assert.equal(zeroSpill.use, true);
  assert.match(zeroSpill.switchNotice, /subscription quota reached/);

  // Subscription-first mode: stays on subscription even at 1%, only spills at 0%.
  assert.equal((await pool.act({ op: 'priority', priority: 'subscription-first' })).ok, true);
  assert.equal(pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 1 } } }).use, false);
  const subZero = pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 0 } } });
  assert.equal(subZero.use, true);
  assert.match(subZero.switchNotice, /subscription quota reached/);

  // Auto-switch off prevents spilling from subscription to API.
  await pool.act({ op: 'autoSwitch', on: false });
  assert.equal(pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 0 } } }).use, false);
  assert.equal(pool.hasAvailableBudget('gemini-4-neon-high', { source: 'manual' }), false);

  // Turning autoSwitch + allowAutomation back on exposes budget to Auto-Routing.
  await pool.act({ op: 'autoSwitch', on: true });
  await pool.act({ op: 'allowAutomation', on: true });
  assert.equal(pool.hasAvailableBudget('gemini-4-neon-high', { source: 'auto' }), true);
  assert.equal(pool.budgetRemainingPct('gemini-4-neon-high', { source: 'auto' }), 100);
});

test('plan() never switches from Gemini API back to Antigravity CLI until sign-in and positive usage are confirmed', async () => {
  const f = fixture();
  const pool = await four(f);
  assert.equal(pool.priority, 'auto');

  // Switching to a new agy account clears quota (null) and marks auth unsigned/unknown:
  // a chat already on Gemini API must stay on the API key instead of failing on CLI.
  const stayUnknown = pool.plan('gemini-4-neon-high', { quotas: { gemini: null }, subSignedIn: 'unknown', prevMode: 'api' });
  assert.equal(stayUnknown.use, true, 'stays on API key while new agy account usage is unknown');

  const staySignedOut = pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 100 } }, subSignedIn: false, prevMode: 'api' });
  assert.equal(staySignedOut.use, true, 'stays on API key when agy account is not signed in, even with stale cached quota');

  const stayZero = pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 0 } }, subSignedIn: true, prevMode: 'api' });
  assert.equal(stayZero.use, true, 'stays on API key when signed-in agy account has 0% quota');

  // Even starting fresh, an explicitly signed-out agy account spills to API when autoSwitch is on.
  const freshSignedOut = pool.plan('gemini-4-neon-high', { quotas: null, subSignedIn: false, prevMode: null });
  assert.equal(freshSignedOut.use, true, 'explicitly signed-out CLI falls back to available API key');
  assert.equal(freshSignedOut.subSignedOut, true);

  // Once the switched agy account is confirmed signed in AND has confirmed remaining usage > 0, return to CLI.
  const confirmedReady = pool.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 80 } }, subSignedIn: true, prevMode: 'api' });
  assert.equal(confirmedReady.use, false, 'switches back to Antigravity CLI once signed in and quota > 0 is confirmed');
});

test('a key over 70% warns, and a model that is not Neon never uses or is blocked by the pool', async () => {
  const f = fixture();
  const pool = await four(f);
  const id = pool.snapshot().keys[0].id;
  await pool.record(id, 5.7);
  assert.equal(pool.snapshot().keys[0].state, 'warn');
  assert.deepEqual(pool.plan('gemini-4-carbon-high'), { use: false });
  for (const k of pool.snapshot().keys) await pool.record(k.id, 8);
  assert.deepEqual(pool.plan('gemini-4-carbon-high'), { use: false }, 'a capped pool does not block other models');
});

test('turned off, or with no keys, nothing changes', async () => {
  const f = fixture();
  const pool = await four(f);
  await pool.setEnabled(false);
  assert.deepEqual(pool.plan('gemini-4-neon-high'), { use: false });
  const empty = fixture().make();
  await empty.setEnabled(true);
  assert.equal(empty.enabled, false, 'cannot be on without a key');
});

test('the ledger defaults to month, resets per period, and preserves active spend when switching week <-> month', async () => {
  const f = fixture();
  const pool = await four(f);
  assert.equal(pool.snapshot().period, 'month', 'new pools default to monthly caps matching Google AI Studio credits');
  const [id, secondId] = pool.snapshot().keys.map((k) => k.id);

  // Spend earlier in the month (Dec 2) and in the current week (Dec 7).
  f.clock.t = new Date(2026, 11, 2, 10, 0).getTime();
  await pool.record(id, 3);
  f.clock.t = MONDAY; // Mon 2026-12-07
  await pool.record(id, 2);
  assert.equal(pool.spent(id), 5);

  // Switching month -> week keeps this week's $2, and switching back week -> month restores the full $5.
  await pool.setPeriod('week');
  assert.equal(pool.snapshot().period, 'week');
  assert.equal(pool.spent(id), 2, 'switching to week scopes daily history to the current week');
  await pool.setPeriod('month');
  assert.equal(pool.spent(id), 5, 'switching back to month restores earlier-in-month spend');

  // Legacy row (no per-day history) saved under week must NEVER reset to $0 when switching week -> month!
  await pool.setPeriod('week');
  pool.ledger[secondId] = { since: periodStart('week', MONDAY).toISOString(), usd: 6.45, turns: 7, estimated: 0 };
  await pool.setPeriod('month');
  assert.equal(pool.spent(secondId), 6.45, 'legacy weekly spend carries forward into month instead of wiping to $0');

  // Calibrated row also stays intact across period switches.
  await pool.calibrate(secondId, { spentUsd: 4.8 });
  await pool.setPeriod('week');
  assert.equal(pool.spent(secondId), 4.8);
  await pool.setPeriod('month');
  assert.equal(pool.spent(secondId), 4.8);

  // Normal period rollovers still start fresh at $0.
  await pool.setPeriod('week');
  await pool.record(id, 8);
  f.clock.t = NEXT_MONDAY;
  assert.equal(pool.remaining(id), 8, 'a new week starts empty');
  assert.equal(periodStart('week', MONDAY).getDay(), 1);
  assert.equal(periodEnd('week', MONDAY).getTime() - periodStart('week', MONDAY).getTime() > 6.9 * 864e5, true);
  assert.equal(periodStart('month', MONDAY).getDate(), 1);
  await pool.setPeriod('month');
  f.clock.t = new Date(2027, 0, 1, 0, 5).getTime(); // Jan 1 2027
  assert.equal(pool.remaining(id), 8, 'a new month starts empty');
});

test('a turn with no usable usage is charged at a typical turn, so a key never goes uncounted', async () => {
  const f = fixture();
  const pool = await four(f);
  const id = pool.snapshot().keys[0].id;
  await pool.record(id, null);
  const row = pool.snapshot().keys[0];
  assert.equal(row.spentUsd, UNPRICED_TURN_USD);
  assert.equal(row.estimated, 1);
});

test('caps, labels and removal; state survives a restart, and a key the keychain does not return stays on the list', async () => {
  const f = fixture();
  const pool = await four(f);
  assert.equal((await pool.act({ op: 'cap', usd: 'abc' })).ok, false);
  assert.equal((await pool.act({ op: 'cap', usd: '10' })).ok, true);
  assert.equal(pool.snapshot().capUsd, 10);
  const [first, second] = pool.snapshot().keys;
  await pool.record(first.id, 3);
  assert.equal(await pool.rename(second.id, 'Work'), true);
  const again = await f.make().load();
  assert.equal(again.snapshot().keys.length, 4);
  assert.equal(again.snapshot().keys[0].spentUsd, 3);
  assert.equal(again.snapshot().keys[1].label, 'Work');
  assert.equal(again.plan('gemini-4-neon-high', { quotas: { gemini: { remaining: 0 } } }).use, true);
  f.secrets.delete(`geminiApiKey.${second.id}`);
  const lost = await f.make().load([]);
  assert.equal(lost.snapshot().keys.length, 4);
  assert.equal(lost.snapshot().keys[1].state, 'unreadable');
  assert.equal(f.saved().keys.length, 4, 'nor is it dropped from what is saved');
  assert.notEqual(lost.pick({ excludeId: null }).id, second.id);
  assert.equal(await lost.remove(first.id), true);
  assert.equal(lost.snapshot().keys.length, 3);
  assert.ok(![...f.secrets.keys()].includes(`geminiApiKey.${first.id}`));
});

test('a keychain that opens late gives the keys back; until then nothing claims a cap was reached', async () => {
  const f = fixture();
  const pool = f.make();
  const secret = `AIza${'x'.repeat(31)}LAST`;
  assert.equal((await pool.add('Work', secret)).ok, true);
  const { id } = pool.snapshot().keys[0];
  await pool.record(id, 2);
  await pool.act({ op: 'priority', priority: 'api-first' });
  await pool.act({ op: 'autoSwitch', on: false });
  f.secrets.clear();
  const locked = await f.make().load([5]);
  assert.match(locked.plan('gemini-4-neon-high').blocked, /keychain does not return your Gemini API key/);
  f.secrets.set(`geminiApiKey.${id}`, secret);
  for (let i = 0; i < 100 && locked.snapshot().keys[0].state === 'unreadable'; i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(locked.plan('gemini-4-neon-high').use, true, 'read again on its own');

  f.secrets.clear();
  const again = await f.make().load([]);
  assert.deepEqual(await again.add('', secret), { ok: true, id }, 'typed in again it is the same entry');
  assert.equal(again.snapshot().keys.length, 1);
  assert.equal(again.snapshot().keys[0].spentUsd, 2);
});

test('Auto is marked as full access where a CLI approves every tool in it', () => {
  const { displayList } = require('../lib/providers/index.ts');
  const registry = require('../lib/providers/index.ts');
  for (const { id, autoApprovesAll } of displayList()) {
    const provider = registry.get(id);
    if (typeof provider?.commandFor !== 'function') continue;
    const args = (permissionMode) => provider.commandFor({ command: id, fullPrompt: 'hi', permissionMode, choice: {} }).args.join(' ');
    let same; try { same = args('auto') === args('fullAccess'); } catch { continue; }
    assert.equal(Boolean(autoApprovesAll), same, `${id}: the settings page must say what Auto does`);
  }
  assert.deepEqual(displayList().filter((p) => p.autoApprovesAll).map((p) => p.id).sort(), ['copilot', 'grok']);
});

test('describeBillingTransition emits once per actual route change and stays quiet when route is unchanged', () => {
  const sub = { mode: 'subscription' };
  const apiA = { mode: 'api', keyId: 'k1', hint: 'nTBQ', label: 'Primary' };
  const apiB = { mode: 'api', keyId: 'k2', hint: '9xYz', label: 'Backup' };

  assert.equal(describeBillingTransition(null, sub), null, 'normal start on CLI emits no divider');
  assert.equal(describeBillingTransition(sub, sub), null, 'staying on CLI emits no divider');

  const toApi = describeBillingTransition(sub, apiA, { reason: 'Quota reached' });
  assert.deepEqual(toApi, {
    from: { mode: 'subscription', label: 'Antigravity CLI' },
    to: { mode: 'api', label: 'Gemini API', hint: 'nTBQ' },
    reason: 'Quota reached',
  });

  assert.equal(describeBillingTransition(apiA, apiA, { reason: 'Quota reached' }), null, 'subsequent prompt on same API key emits no divider');

  const keySwap = describeBillingTransition(apiA, apiB, { reason: 'Key cap reached' });
  assert.equal(keySwap.from.hint, 'nTBQ');
  assert.equal(keySwap.to.hint, '9xYz');
  assert.equal(keySwap.reason, 'Key cap reached');

  const backToCli = describeBillingTransition(apiB, sub, { reason: 'Usage reset' });
  assert.deepEqual(backToCli, {
    from: { mode: 'api', label: 'Gemini API', hint: '9xYz' },
    to: { mode: 'subscription', label: 'Antigravity CLI' },
    reason: 'Usage reset',
  });
});

test('refresh() reconciles live in-flight spend, clears expired cooldowns, merges store updates, and stamps checkedAt', async () => {
  const f = fixture();
  let changeCount = 0;
  const pool = new GeminiApiKeys({
    store: { get: () => f.saved(), set: (v) => { /* replaced below */ void v; } },
    secrets: { get: async (k) => f.secrets.get(k), store: async (k, v) => { f.secrets.set(k, v); }, delete: async (k) => { f.secrets.delete(k); } },
    now: () => f.clock.t,
    onChange: () => { changeCount += 1; },
  });
  let backing;
  pool.store = { get: () => backing, set: (v) => { backing = JSON.parse(JSON.stringify(v)); } };
  await pool.add('Primary', KEYS[0]);
  await pool.add('Backup', KEYS[1]);
  const [first, second] = pool.snapshot().keys;

  // Cooldown that expires before refresh should clear during refresh().
  await pool.markExhausted(first.id, { cooldownMs: 60_000, reason: '429' });
  assert.equal(pool.snapshot().keys[0].state, 'capped');

  // Another window recorded $1.25 on Backup in shared storage.
  backing.ledger[second.id] = { since: pool.since(), usd: 1.25, turns: 1, estimated: 0 };

  // Advance clock past cooldown expiry and simulate a live in-flight turn discovered on refresh.
  f.clock.t += 120_000;
  let pricesRefreshed = false;
  pool.reserve(first.id, 'live-turn-1', 0);
  const beforeChanges = changeCount;
  const res = await pool.act(
    { op: 'refresh' },
    {
      refreshPrices: async () => { pricesRefreshed = true; },
      syncActive: () => { pool.updateInflight('live-turn-1', 2.4); },
    },
  );
  assert.equal(res.ok, true);
  assert.equal(pricesRefreshed, true);
  assert.equal(res.checkedAt, f.clock.t);
  assert.ok(changeCount > beforeChanges, 'refresh notifies listeners');

  const snap = pool.snapshot();
  assert.equal(snap.checkedAt, f.clock.t);
  assert.equal(snap.keys[0].state, 'ok', 'expired cooldown cleared on refresh');
  assert.equal(snap.keys[0].spentUsd, 2.4, 'live in-flight spend included in snapshot');
  assert.equal(snap.keys[0].inflightUsd, 2.4);
  assert.equal(snap.keys[0].remainingUsd, 5.6);
  assert.equal(snap.keys[1].spentUsd, 1.25, 'merged higher spend from shared store');
  assert.equal(snap.spentUsd, 3.65);
  assert.equal(snap.inflightUsd, 2.4);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const providers = require('../lib/providers/index.ts');
const grok = require('../lib/providers/grok.ts');
const { normalizeEvents } = require('../lib/stream-engine.ts');
const unrenderedTracker = require('../lib/unrendered-tracker.ts');
const { subscriptionBilled } = require('../lib/billing-mode.ts');
const { fixerSpec, researchSpec, parseLine } = require('../lib/investigation-fixer.ts');
const { chatTotal } = require('../lib/api-cost.ts');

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

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { isLimitNotice } = require('../webview-src/scripts/limit-notice.ts');

test('Claude limit notices at the end of long partial replies are recognized', () => {
  for (const period of ['5-hour', '5\u2011hour']) {
    assert.equal(isLimitNotice('Status: work done.\n\nYou\'ve hit your ' + period + ' limit · resets 11:40am (Europe/Berlin)'), true);
  }
  assert.equal(isLimitNotice('You\u2019ve hit your 5-hour limit'), true);
  assert.equal(isLimitNotice('Work completed so far. '.repeat(40) + "\nYou've hit your session limit · resets 2:10pm (Europe/Berlin)"), true);
  assert.equal(isLimitNotice("You've hit your usage limit"), true);
  assert.equal(isLimitNotice('This long explanation discusses the session limit. '.repeat(40)), false);
  assert.equal(isLimitNotice('Work completed so far. '.repeat(40) + '\nExplain what happens when you have hit your session limit.'), false);
  assert.equal(isLimitNotice(''), false);
  assert.equal(isLimitNotice('A rate limit caps the number of requests per minute.'), false);
  assert.equal(isLimitNotice('The session limit controls how much context is available.'), false);
  assert.equal(isLimitNotice('Quota exhausted'), true);
});

test('Codex limit errors appended to a long partial reply are recognized', () => {
  const error = "Codex error: You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 8:20 PM.";
  assert.equal(isLimitNotice('The installer has finished building. '.repeat(30) + '\n\n' + error), true);
  assert.equal(isLimitNotice(error), true);
  assert.equal(isLimitNotice('The installer has finished building. '.repeat(30) + '\n\nCodex error: request failed'), false);
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeModels, MODEL_CATALOG } = require('../lib/model-catalog.ts');
const { CliHub, releaseStatus, parseClaudeModels, parseAgyModels } = require('../lib/cli-tools.ts');

const memory = (initial) => { let value = initial; return { get: () => value, set: (next) => { value = next; } }; };
const native = parseClaudeModels(JSON.stringify({ type: 'control_response', response: { request_id: 'model-discovery', response: { models: [
  { value: 'default', resolvedModel: 'claude-future-42', supportedEffortLevels: ['medium'] },
] } } }));
const hosted = parseAgyModels('claude-future-42-medium\tClaude Future 42 Medium');

test('image-capable favorites expose vision metadata without overriding explicit discovery',()=>{
  const models=normalizeModels([
    {id:'sonnet',agent:'claude',model:'claude-sonnet-5-5'},
    {id:'flash',agent:'gemini',model:'gemini-3.8-flash-high'},
    {id:'disabled-vision',agent:'claude',model:'claude-opus-5-5',vision:false},
    {id:'text-only',agent:'gemini',model:'gpt-oss-120b'},
    {id:'sol',agent:'codex',model:'gpt-6.1-sol'},
    {id:'codex',agent:'codex',model:'gpt-5.3-codex'},
    {id:'codex-text-only',agent:'codex',model:'gpt-6.1-sol',vision:false},
    {id:'unknown',agent:'codex',model:'future-model'},
  ]);
  assert.equal(models.find(m=>m.model==='claude-sonnet-5-5').vision,true);
  assert.equal(models.find(m=>m.model==='gemini-3.8-flash-high').vision,true);
  assert.equal(models.find(m=>m.model==='claude-opus-5-5').vision,false);
  assert.notEqual(models.find(m=>m.model==='gpt-oss-120b').vision,true);
  assert.equal(models.find(m=>m.id==='sol').vision,true);
  assert.equal(models.find(m=>m.id==='codex').vision,true);
  assert.equal(models.find(m=>m.id==='codex-text-only').vision,false);
  assert.notEqual(models.find(m=>m.id==='unknown').vision,true);
});

test('identical upstream models retain both CLI routes in either discovery order', () => {
  for (const entries of [[...native, ...hosted], [...hosted, ...native]]) {
    const models = normalizeModels(entries);
    assert.equal(models.length, 2);
    assert.equal(models.find((m) => m.agent === 'claude').id, 'claude-future-42-medium');
    assert.equal(models.find((m) => m.agent === 'gemini').id, 'gemini:claude-future-42-medium');
    assert.equal(models.find((m) => m.agent === 'gemini').model, 'claude-future-42-medium');
    assert.ok(models.every((m) => m.company === 'Anthropic'));
    assert.deepEqual(normalizeModels(models), models, 'cache normalization is idempotent');
  }
});

test('unknown shared model namespaces preserve every route without depending on discovery order', () => {
  const entries = ['claude', 'codex', 'gemini'].map((agent) => ({ id: 'future-42', model: 'future-42', agent }));
  const models = normalizeModels(entries);
  assert.equal(models.length, 3);
  assert.deepEqual(normalizeModels(entries.toReversed()), models);
  assert.deepEqual(normalizeModels(models), models);
});

test('normalizeModels orders newest model versions first while keeping effort progression within each model', () => {
  const sorted = normalizeModels([
    { id: 'gpt-5.3-codex', agent: 'codex', model: 'gpt-5.3-codex', effort: 'high' },
    { id: 'gpt-5.6-luna-low', agent: 'codex', model: 'gpt-5.6-luna', effort: 'low' },
    { id: 'gpt-5.6-luna-high', agent: 'codex', model: 'gpt-5.6-luna', effort: 'high' },
    { id: 'gpt-6-astra-low', agent: 'codex', model: 'gpt-6-astra', effort: 'low' },
    { id: 'gpt-6.1-sol-high', agent: 'codex', model: 'gpt-6.1-sol', effort: 'high' },
    { id: 'gpt-6.1-sol-low', agent: 'codex', model: 'gpt-6.1-sol', effort: 'low' },
    { id: 'gpt-oss-120b', agent: 'codex', model: 'gpt-oss-120b' },
    { id: 'claude-haiku-4-5', agent: 'claude', model: 'claude-haiku-4-5' },
    { id: 'claude-sonnet-4-6', agent: 'claude', model: 'claude-sonnet-4-6' },
    { id: 'claude-opus-5-5', agent: 'claude', model: 'claude-opus-5-5' },
    { id: 'gemini-3.8-flash-high', agent: 'gemini', model: 'gemini-3.8-flash-high' },
    { id: 'gemini-4-hydrogen-high', agent: 'gemini', model: 'gemini-4-hydrogen-high' },
    { id: 'gemini-4-neon-high', agent: 'gemini', model: 'gemini-4-neon-high' },
  ]);
  const byAgent = (agent) => sorted.filter((m) => m.agent === agent).map((m) => m.id);
  assert.deepEqual(byAgent('codex'), [
    'gpt-6.1-sol-low',
    'gpt-6.1-sol-high',
    'gpt-6-astra-low',
    'gpt-5.6-luna-low',
    'gpt-5.6-luna-high',
    'gpt-5.3-codex',
    'gpt-oss-120b',
  ]);
  assert.deepEqual(byAgent('claude'), [
    'claude-opus-5-5',
    'claude-sonnet-4-6',
    'claude-haiku-4-5',
  ]);
  assert.deepEqual(byAgent('gemini'), [
    'gemini-4-neon-high',
    'gemini-4-hydrogen-high',
    'gemini-3.8-flash-high',
  ]);
});

test('refresh restores missing native favorites and migrates hosted favorites without rerouting', async () => {
  const oldHosted = { ...hosted[0], id: 'claude-future-42-medium' };
  const store = memory([native[0], oldHosted]);
  const cache = memory([oldHosted]);
  const promptStore = memory({ [oldHosted.id]: { text: 'Keep my instructions' } });
  const settingsStore = memory({ [oldHosted.id]: { permissionMode: 'ask' } });
  const hub = new CliHub({ store, cacheStore: cache, promptStore, settingsStore, broadcast() {},
    discover: async () => ({ claude: native, gemini: hosted, codex: null }) });
  await hub.refreshModels();
  assert.deepEqual(MODEL_CATALOG.map((m) => m.agent), ['claude', 'gemini']);
  assert.equal(new Set(MODEL_CATALOG.map((m) => m.id)).size, 2);
  assert.deepEqual(hub.snapshot().favorites, MODEL_CATALOG.map((m) => m.id));
  assert.equal(promptStore.get()[hosted[0].id].text, 'Keep my instructions');
  assert.equal(settingsStore.get()[hosted[0].id].permissionMode, 'ask');
  hub.toggleFavorite(hosted[0].id);
  assert.deepEqual(MODEL_CATALOG.map((m) => m.agent), ['claude']);
  assert.equal(cache.get().length, 2);
});

test('release checks retain network and HTTP failures and recover for every provider', async () => {
  for (const agent of ['claude', 'codex', 'gemini']) {
    assert.deepEqual(await releaseStatus(agent, async () => { throw new Error('Offline'); }), { latest: null, error: 'Offline' });
    assert.deepEqual(await releaseStatus(agent, async () => ({ ok: false, status: 503 })), { latest: null, error: 'Release service returned HTTP 503' });
    const result = await releaseStatus(agent, async () => ({ ok: true, json: async () => ({ version: '99.4.2' }),
      text: async () => 'Stable Version: 99.4.2. Rolled out to 100%' }));
    assert.deepEqual(result, { latest: '99.4.2', error: null });
  }
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { withPrompt, promptFor, permissionFor, modelRows, retiredPrompts, appendInstructions, resolveSystemPrompt, DEFAULT_SYSTEM_PROMPT, MAX_PROMPT } = require('../webview-src/scripts/model-prompts.ts');

const catalog = [
  { id: 'claude-sonnet-5-5-high', agent: 'claude', model: 'claude-sonnet-5-5', effort: 'high', label: 'Claude Sonnet 5.5 High' },
  { id: 'claude-sonnet-5-5-medium', agent: 'claude', model: 'claude-sonnet-5-5', effort: 'medium', label: 'Claude Sonnet 5.5 Medium' },
  { id: 'gemini-3.8-flash-high', agent: 'gemini', model: 'gemini-3.8-flash-high', effort: null, label: 'Gemini 3.8 Flash High' },
];

test('each favorite has its own prompt and permissions while older shared prompts remain compatible', () => {
  const prompts = { [catalog[0].model]: { text: 'Shared instructions' }, [catalog[0].id]: { text: 'High instructions' } };
  assert.equal(promptFor(prompts, catalog[0]), 'High instructions');
  assert.equal(promptFor(prompts, catalog[1]), 'Shared instructions');
  prompts[catalog[0].id].text = '';
  assert.equal(promptFor(prompts, catalog[0]), '', 'clearing overrides an inherited shared prompt');
  const settings = { [catalog[0].id]: { permissionMode: 'ask' } };
  assert.equal(permissionFor(settings, catalog[0], 'fullAccess'), 'ask');
  assert.equal(permissionFor(settings, catalog[1], 'fullAccess'), 'fullAccess');
  settings[catalog[0].id].permissionMode = 'invalid';
  assert.equal(permissionFor(settings, catalog[0], 'auto'), 'auto');
});

test('live Claude turns apply permission changes before sending the prompt', async () => {
  const { StreamEngine } = require('../lib/stream-engine.ts');
  const engine = new StreamEngine({ permissionMode: 'fullAccess', interactive: true });
  const writes = [];
  const child = { permissionMode: 'fullAccess', stdin: { writable: true, write: (text) => writes.push(JSON.parse(text)) } };
  engine.live = child;
  engine.sendToLive({ agent: 'claude', prompt: 'Check sources', attachments: [], permissionMode: 'ask' });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].request.subtype, 'set_permission_mode');
  assert.equal(writes[0].request.mode, 'default');
  engine.consumeLine(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: writes[0].request_id, response: {} } }), 'claude');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes[1].type, 'user');
  assert.equal(child.permissionMode, 'ask');
  const events = [];
  engine.on('event', (event) => events.push(event));
  engine.sendToLive({ agent: 'claude', prompt: 'Blocked turn', attachments: [], permissionMode: 'fullAccess' });
  engine.consumeLine(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: writes[2].request_id, error: 'Mode unavailable' } }), 'claude');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(writes.length, 3, 'refused permission changes never send the prompt');
  assert.equal(events.at(-1).type, 'turn_complete');
});

test('withPrompt: saves, trims, caps, and removes on empty text, without touching the old map', () => {
  const before = {};
  const saved = withPrompt(before, 'claude-sonnet-5-5', 'Claude Sonnet 5.5', '  Verify designs by rendering them.  ');
  assert.deepEqual(before, {});
  assert.equal(saved['claude-sonnet-5-5'].text, 'Verify designs by rendering them.');
  assert.equal(saved['claude-sonnet-5-5'].label, 'Claude Sonnet 5.5');
  assert.deepEqual(withPrompt(saved, 'claude-sonnet-5-5', 'x', '   '), {});
  assert.equal(withPrompt({}, 'm', 'M', 'x'.repeat(MAX_PROMPT + 50)).m.text.length, MAX_PROMPT);
  assert.deepEqual(withPrompt({ a: { text: 't', label: 'A' } }, '', 'x', 'y'), { a: { text: 't', label: 'A' } });
});

test('promptFor: keyed by the exact model, so a new version starts without it', () => {
  const prompts = { 'claude-sonnet-5-5': { text: 'Render designs.', label: 'Sonnet 5.5' } };
  assert.equal(promptFor(prompts, catalog[0]), 'Render designs.');
  assert.equal(promptFor(prompts, catalog[1]), 'Render designs.'); // any effort of the same model
  assert.equal(promptFor(prompts, { model: 'claude-sonnet-5-6' }), '');
  assert.equal(promptFor(prompts, null), '');
  assert.equal(promptFor(undefined, catalog[0]), '');
});

test('modelRows: one row per model, the effort dropped from its name', () => {
  assert.deepEqual(modelRows(catalog).map((row) => [row.model, row.label]), [['claude-sonnet-5-5', 'Claude Sonnet 5.5'], ['gemini-3.8-flash-high', 'Gemini 3.8 Flash High']]);
});

test('retiredPrompts: the prompts of models that left the catalog', () => {
  const prompts = { 'claude-sonnet-5-5': { text: 'a', label: 'Sonnet 5.5' }, 'claude-sonnet-5-4': { text: 'b', label: 'Sonnet 5.4' } };
  assert.deepEqual(retiredPrompts(prompts, catalog), [{ model: 'claude-sonnet-5-4', text: 'b', label: 'Sonnet 5.4' }]);
});

test('appendInstructions: your text, optional system prompt, model prompt, then Auto-Verify last', () => {
  assert.equal(appendInstructions('Fix it', { modelPrompt: 'Render designs.', verify: '[Auto-Verify] run tests' }), 'Fix it\n\nRender designs.\n\n[Auto-Verify] run tests');
  assert.equal(appendInstructions('Fix it', { systemPrompt: 'Crop screenshots.', modelPrompt: 'Render designs.', verify: '[Auto-Verify] run tests' }), 'Fix it\n\nCrop screenshots.\n\nRender designs.\n\n[Auto-Verify] run tests');
  assert.equal(appendInstructions('Fix it', { systemPrompt: 'Crop screenshots.' }), 'Fix it\n\nCrop screenshots.');
  assert.equal(appendInstructions('Fix it', { verify: '[Auto-Verify] x' }), 'Fix it\n\n[Auto-Verify] x');
  assert.equal(appendInstructions('Fix it', { modelPrompt: 'Render.' }), 'Fix it\n\nRender.');
  assert.equal(appendInstructions('Fix it'), 'Fix it');
});

test('resolveSystemPrompt: on by default with built-in prompt, customizable, and silent when off', () => {
  assert.equal(resolveSystemPrompt(), DEFAULT_SYSTEM_PROMPT);
  assert.match(DEFAULT_SYSTEM_PROMPT, /tightly cropped screenshot/i);
  assert.equal(resolveSystemPrompt({ enabled: true, text: '' }), DEFAULT_SYSTEM_PROMPT);
  assert.equal(resolveSystemPrompt({ enabled: true, text: '  Custom guidance.  ' }), 'Custom guidance.');
  assert.equal(resolveSystemPrompt({ enabled: false, text: 'Custom guidance.' }), '');
  assert.equal(resolveSystemPrompt({ enabled: false }), '');
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { accessFailure, cliErrorLine, networkFailure, hasPhysicalNetworkInterface, checkOnline } = require('../lib/provider-access.ts');

test('plan, credit and sign-in failures are recognised on any provider\'s error line', () => {
  const codex = accessFailure('Earlier work.\nCodex error: {"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The \'gpt-6.1-sol\' model is not supported when using Codex with a ChatGPT account."}}');
  assert.equal(codex.kind, 'plan');
  assert.equal(codex.detail, "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.");
  assert.equal(accessFailure('Claude error: Your credit balance is too low to access the API.').kind, 'credits');
  assert.equal(accessFailure('Gemini error: Please log in again. Authentication failed.').kind, 'auth');
  assert.equal(accessFailure('Unable to start codex: your subscription has expired').kind, 'plan');
  assert.equal(accessFailure('Gemini error: Account ineligible: unsupported location').kind, 'plan', 'agy: region, age or account type');
  assert.equal(accessFailure('Gemini error: Eligibility check failed: rpc error. Please log out (/logout) and log back in (/login).').kind, 'auth');
  assert.equal(accessFailure('Claude error: This organization has been disabled.').kind, 'plan');
  assert.equal(accessFailure('Some Future error: Your trial ended. Upgrade your plan to continue.').kind, 'plan');
});

test('limits that reset, ordinary errors and prose are not outages', () => {
  assert.equal(accessFailure("Codex error: You've hit your usage limit. Upgrade to Plus or try again at 18:30."), null);
  assert.equal(accessFailure('Claude error: You\'ve hit your session limit'), null);
  assert.equal(accessFailure('Codex error: stream disconnected before completion'), null);
  assert.equal(accessFailure('You are unauthorized to read that file, so I used a different path.'), null, 'only an engine error line counts');
  assert.equal(accessFailure('The plan includes an upgrade path.'), null);
  assert.equal(accessFailure(''), null);
});

test('native Claude authentication failures are caught without a Clanker prefix and Cloudflare is distinct', () => {
  const failure = accessFailure('Earlier work.\n\nFailed to authenticate. API Error: 403 Attention Required! | Cloudflare');
  assert.equal(failure.kind, 'blocked');
  assert.match(failure.reason, /Cloudflare.*403/);
  assert.match(failure.detail, /Failed to authenticate/);
  assert.equal(accessFailure('Failed to authenticate. API Error: 401 Unauthorized').kind, 'auth');
  assert.equal(accessFailure('Claude error: Failed to authenticate. API Error: 403 Attention Required! | Cloudflare').kind, 'blocked');
  assert.equal(accessFailure('The website returned 403 Attention Required! | Cloudflare'), null, 'ordinary source-page errors do not disable the provider');
});

test('networkFailure detects CLI connection and Wi-Fi errors without matching prose or usage limits', () => {
  assert.equal(networkFailure('Codex error: stream disconnected before completion').kind, 'network');
  assert.equal(networkFailure('Claude error: APIConnectionError: fetch failed (ENOTFOUND)').kind, 'network');
  assert.equal(networkFailure('Gemini error: dial tcp: lookup generativelanguage.googleapis.com: no such host').kind, 'network');
  assert.equal(networkFailure('E1127 19:58:12.123 errorreport.go:42] rpc error: code = Unavailable desc = connection error: dial tcp: no such host').kind, 'network');
  assert.equal(networkFailure('I fixed the ENOTFOUND network error and fetch failed retry logic.'), null);
  assert.equal(networkFailure("Codex error: You've hit your usage limit."), null);
  assert.equal(networkFailure(''), null);
});

test('cliErrorLine catches misleading offline CLI errors like Gemini invalid model selection', () => {
  const err = cliErrorLine('Gemini error: invalid model selection (--model "gemini-4-neon-high" --effort ""): model gemini-4-neon-high is not recognized as a known model or custom model in settings');
  assert.ok(err);
  assert.equal(err.onlyLine, true);
  assert.match(err.line, /invalid model selection/);
  assert.equal(cliErrorLine('Some partial reply.\nGemini error: invalid model selection').onlyLine, false);
  assert.equal(cliErrorLine("Gemini error: You've hit your usage limit."), null);
  assert.equal(cliErrorLine('Normal assistant prose mentioning invalid model selection.'), null);
});

test('hasPhysicalNetworkInterface ignores loopback, link-local, and virtual/Tailscale interfaces', () => {
  assert.equal(hasPhysicalNetworkInterface({
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    tailscale0: [{ address: '100.79.212.107', family: 'IPv4', internal: false }],
    docker0: [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
    wlp2s0: [{ address: 'fe80::1', family: 'IPv6', internal: false }, { address: '169.254.1.5', family: 'IPv4', internal: false }],
  }), false);
  assert.equal(hasPhysicalNetworkInterface({
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    wlp2s0: [{ address: '10.181.170.87', family: 'IPv4', internal: false }],
  }), true);
});

test('checkOnline resolves online/offline states cleanly via injectable DNS probe', async () => {
  const ok = await checkOnline({ interfaces: { wlp2s0: [{ address: '192.168.1.5', internal: false }] }, lookup: async () => ({ address: '8.8.8.8' }) });
  assert.deepEqual(ok, { online: true, physical: true });

  const fail = await checkOnline({
    interfaces: { tailscale0: [{ address: '100.79.212.107', internal: false }] },
    lookup: async () => { const e = new Error('getaddrinfo EAI_AGAIN'); e.code = 'EAI_AGAIN'; throw e; },
  });
  assert.deepEqual(fail, { online: false, code: 'EAI_AGAIN', physical: false });

  const timedOut = await checkOnline({
    interfaces: {},
    lookup: () => new Promise(() => {}),
    timeoutMs: 25,
  });
  assert.equal(timedOut.online, false);
  assert.equal(timedOut.code, 'ETIMEDOUT');
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const { silentTurnMessage } = require('../lib/provider-health.ts');
const { StreamEngine } = require('../lib/stream-engine.ts');

test('a clean exit with no reply says what to check', () => {
  const text = silentTurnMessage({ agent: 'claude', code: 0, unrecognized: 3 });
  assert.match(text, /^Claude Code ended without a reply\./);
  assert.match(text, /3 lines that Clanker does not recognise/);
  assert.match(text, /signed out or the CLI changed its output format/);
  assert.match(text, /Show Logs/);
  assert.match(silentTurnMessage({ agent: 'codex', code: 0, unrecognized: 1 }), /1 line that Clanker/);
  assert.match(silentTurnMessage({ agent: 'gemini', code: 0 }), /printed nothing Clanker could use/);
});

test('a CLI that explained itself, or crashed plainly, keeps the existing message', () => {
  assert.equal(silentTurnMessage({ agent: 'claude', code: 1, diagnostic: 'Please run /login' }), '');
  assert.equal(silentTurnMessage({ agent: 'claude', code: 0, diagnostic: 'Please run /login' }), '');
  assert.equal(silentTurnMessage({ agent: 'claude', code: 137 }), '', 'exited with code 137 is already clear');
  assert.match(silentTurnMessage({ agent: 'claude', code: 1, unrecognized: 4 }), /ended without a reply/, 'a crash after output nobody understood is the format-change case');
});

test('the engine counts JSON lines it does not recognise, not the ones it does', () => {
  const engine = new StreamEngine();
  engine.sawOutput = false;
  engine.consumeLine(JSON.stringify({ type: 'brand_new_event_v9', payload: 1 }), 'claude');
  engine.consumeLine(JSON.stringify({ type: 'another_unknown' }), 'claude');
  assert.equal(engine.unrecognizedLines, 2);
  engine.consumeLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } }), 'claude');
  assert.equal(engine.sawOutput, true);
  engine.consumeLine(JSON.stringify({ type: 'yet_another' }), 'claude');
  assert.equal(engine.unrecognizedLines, 2, 'once a reply is flowing, unknown housekeeping lines are not counted');
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const providers = require('../lib/providers/index.ts');
const { candidates } = require('../lib/binary-locator.ts');
const { terminalSpec } = require('../lib/cli-accounts.ts');
const { fetchModels, parseCodexModels } = require('../lib/cli-tools.ts');
const { normalizeModels, setEnabledAgents, defaultModel, setModelCatalog } = require('../lib/model-catalog.ts');
const { StreamEngine, normalizeEvent } = require('../lib/stream-engine.ts');

const cursor = () => ({
  id: 'cursor',
  name: 'Cursor',
  company: 'Anysphere',
  color: '#22d3ee',
  cli: 'cursor-agent',
  locate: ({ join, home }) => [join(home, '.cursor', 'bin', 'cursor-agent.exe')],
  npmPackage: 'cursor-agent',
  login: ['login'],
  authStatus: { args: ['status'], interpret: (result) => (result.ok ? 'connected' : 'signin') },
  install: 'irm https://cursor.example/install.ps1 | iex',
  discoverModels: async () => [{ id: 'cursor-fast', agent: 'cursor', model: 'cursor-fast', effort: null, label: 'Cursor Fast', isDefault: true }],
});

test('the built-in providers are registered, valid and in a stable order', () => {
  assert.deepEqual(providers.ids(), ['claude', 'codex', 'gemini', 'copilot', 'grok']);
  for (const provider of providers.all()) assert.deepEqual(providers.validate(provider), [], provider.id);
  assert.equal(providers.get('gemini').accountName, 'Gemini / Antigravity');
  assert.equal(providers.get('claude').accountName, 'Claude Code'); // defaults to the name
  assert.equal(providers.get('copilot').optional, true);
  assert.equal(providers.get('grok').optional, true);
  assert.equal(providers.get('codex').updateArgs[0], 'update');
});

test('a descriptor missing pieces is refused with every problem named', () => {
  assert.throws(() => providers.register({ id: 'Bad Id', name: 'x' }), /id must be[\s\S]*company is required[\s\S]*color must be[\s\S]*locate/);
  assert.equal(providers.has('Bad Id'), false);
});

test('a provider registered at run time flows through locating, sign-in, model discovery, the picker and the webview data', async () => {
  providers.register(cursor());
  try {
    assert.deepEqual(providers.ids(), ['claude', 'codex', 'gemini', 'copilot', 'grok', 'cursor']);
    assert.match(candidates('cursor')[0], process.platform === 'win32' ? /cursor-agent\.exe$/ : /cursor-agent$/);
    assert.deepEqual(candidates('nothing-registered'), []);

    const install = terminalSpec('cursor', null, 'win32');
    assert.equal(install.shellArgs.at(-1), 'irm https://cursor.example/install.ps1 | iex');
    assert.throws(() => terminalSpec('nothing-registered', null, 'win32'), /Unknown CLI/);

    // Discovery only runs for an installed provider (a binary the locator finds): none here, so null, and nothing breaks.
    const found = await fetchModels(['cursor']);
    assert.equal(found.cursor, null);
    const direct = normalizeModels(await providers.get('cursor').discoverModels({ file: 'x', runCli: async () => ({}) }));
    assert.equal(direct[0].label, 'Cursor Fast');

    setEnabledAgents(providers.ids());
    setModelCatalog(direct);
    assert.equal(defaultModel('cursor').id, 'cursor-fast');

    assert.equal(providers.displayList().at(-1).name, 'Cursor');
    assert.match(providers.accentCss(), /--cursor-color: #22d3ee;[\s\S]*\[data-agent='cursor'\] \{ --agent: var\(--cursor-color\); \}/);
    assert.equal(JSON.stringify(providers.displayList()).includes('locate'), false, 'no functions reach the webviews');
  } finally {
    providers.unregister('cursor');
    setModelCatalog([]);
  }
  assert.deepEqual(providers.ids(), ['claude', 'codex', 'gemini', 'copilot', 'grok']);
});

test('copilot descriptor builds commands and normalizes events', async () => {
  const engine = new StreamEngine({ cwd: 'C:/Repo', models: { copilot: 'claude-sonnet-4.5' } });
  try {
    const spec = engine.commandFor('copilot', 'Fix tests', [], { model: 'gpt-5', resume: 'sess-1', permissionMode: 'fullAccess' });
    const skillDir = spec.env.COPILOT_SKILLS_DIRS.split(',').at(-1);
    assert.ok(require('node:fs').existsSync(require('node:path').join(skillDir, 'clanker-load-agent', 'SKILL.md')));
    assert.deepEqual(spec.args, ['-p', 'Fix tests', '--output-format', 'json', '--stream', 'off', '--model', 'gpt-5', '--resume', 'sess-1', '--allow-all-tools', '--add-dir', 'C:/Repo']);
    // `copilot -p --output-format json` session events (SDK shapes).
    const event = (type, data) => normalizeEvent({ type, data, id: 'e', timestamp: '2026-11-17T00:00:00Z' }, 'copilot');
    assert.deepEqual(event('session.start', { sessionId: 'sess-1' }), { type: 'session', sessionId: 'sess-1', agent: 'copilot' });
    assert.deepEqual(event('assistant.message', { messageId: 'm1', content: 'Line one.\n\n- item', toolRequests: [] }), { type: 'delta', text: 'Line one.\n\n- item', block: true, model: 'copilot', agent: 'copilot' });
    assert.equal(event('assistant.message', { messageId: 'm2', content: '', toolRequests: [{}] }), null);
    assert.deepEqual(event('tool.execution_start', { toolCallId: 't1', toolName: 'bash', arguments: { command: 'npm test', description: 'Run tests' } }),
      { type: 'tool_start', toolId: 't1', agent: 'copilot', name: 'bash', command: 'npm test', file: '', diff: '', summary: 'Run tests' });
    assert.deepEqual(event('tool.execution_start', { toolCallId: 't2', toolName: 'edit', arguments: { path: 'a.js', old_str: 'x = 1', new_str: 'x = 2' } }),
      { type: 'tool_start', toolId: 't2', agent: 'copilot', name: 'edit', command: 'a.js', file: 'a.js', diff: '-x = 1\n+x = 2' });
    assert.equal(event('tool.execution_start', { toolCallId: 't3', toolName: 'report_intent', arguments: { intent: 'Testing' } }), null);
    assert.deepEqual(event('tool.execution_complete', { toolCallId: 't1', success: false, error: { message: 'denied' } }), { type: 'tool_end', toolId: 't1', output: 'denied', error: true, diff: '', agent: 'copilot' });
    assert.equal(event('assistant.message', { content: 'subagent reply', parentToolCallId: 't9' }), null);
    assert.equal(event('assistant.turn_start', { turnId: '0' }), null);
    assert.deepEqual(normalizeEvent({ type: 'result', sessionId: 'sess-1', exitCode: 0 }, 'copilot'), { type: 'turn_complete', agent: 'copilot' });
  } finally {
    engine.dispose();
  }
});

test('model lists still parse through the providers (Codex sample)', () => {
  const text = JSON.stringify({ models: [{ slug: 'gpt-x', display_name: 'GPT X', visibility: 'list', is_default: true, default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }] }] });
  assert.deepEqual(parseCodexModels(text).map((entry) => entry.id), ['gpt-x-low', 'gpt-x-medium']);
});

test('Copilot routes its own events to chat and native subagent events to the Agents viewer', () => {
  const engine = new StreamEngine();
  const events = [];
  engine.on('event', event => events.push(event));
  try {
    for (const raw of require('./fixtures/copilot-events.json')) engine.consumeLine(JSON.stringify(raw), 'copilot');
    assert.deepEqual(events.find(event => event.type === 'usage'), { type: 'usage', contextTokens: 2048, contextWindow: 128000, agent: 'copilot' });
    assert.equal(events.find(event => event.toolId === 'skill-1').command, 'clanker-load-agent');
    assert.ok(!JSON.stringify(events).includes('Private skill body'));
    assert.equal(events.find(event => event.toolId === 'patch-1').diff, '-pending\n+checked');
    assert.match(events.find(event => event.type === 'tool_end' && event.toolId === 'mcp-1').output, /Access denied\n\nThe docs service/);
    assert.equal(events.find(event => event.type === 'tool_end' && event.toolId === 'shell-1').output, 'Starting checks\nChecks passed');
    assert.deepEqual(events.filter(event => event.type === 'subagent_event').map(event => [event.id, event.event.type]),
      [['agent-1', 'task'], ['agent-1', 'tool_start'], ['agent-1', 'tool_end'], ['agent-1', 'delta']]);
    assert.deepEqual(events.filter(event => event.type === 'delta').map(event => event.text), ['The patch and checks passed.\n\n- Status updated\n- Checks passed']);
    assert.equal(events.find(event => event.type === 'subagent_start').description, 'Explorer');
    assert.equal(events.find(event => event.type === 'subagent_end').error, false);
    assert.equal(events.at(-1).totalTokens, 175);
  } finally { engine.dispose(); }
});

test('copilot models come only from the CLI\'s ACP session (account list); a failure is an error, not a fallback list', async () => {
  const copilot = providers.get('copilot');
  const acp = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } }),
    JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {} }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, result: { sessionId: 'not-a-uuid', models: { currentModelId: 'claude-sonnet-5.5', availableModels: [
      { modelId: 'auto', name: 'Auto' }, { modelId: 'auto', name: 'Auto', _meta: { copilotEnablement: 'enabled' } },
      { modelId: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5', _meta: { copilotEnablement: 'enabled' } },
      { modelId: 'gpt-6-sol', name: 'GPT-6 Sol' }, { modelId: 'grok-4.7', name: 'Grok 4.7', _meta: { copilotEnablement: 'disabled' } },
    ] } } }),
  ].join('\n');
  const calls = [];
  const found = await copilot.discoverModels({ file: 'copilot', runCli: async (file, args, timeout, onLine, input) => { calls.push({ args, input }); return { ok: true, stdout: acp }; } });
  assert.deepEqual(calls[0].args, ['--acp']);
  assert.match(calls[0].input, /"method":"initialize"[\s\S]*"method":"session\/new"/);
  assert.equal(calls[0].input.includes('session/prompt'), false, 'discovery never sends a prompt');
  assert.deepEqual(found.map((e) => e.model), ['auto', 'claude-sonnet-5.5', 'gpt-6-sol'], 'deduplicated, disabled models dropped');
  assert.equal(found.find((e) => e.isDefault).model, 'claude-sonnet-5.5');
  assert.equal(found[2].label, 'Copilot · GPT-6 Sol');

  const failing = (result) => copilot.discoverModels({ file: 'copilot', runCli: async () => result });
  await assert.rejects(failing({ ok: false, code: 1, stdout: '', stderr: 'boom\nError: not authenticated\n' }), /Could not discover Copilot models: Error: not authenticated/);
  await assert.rejects(failing({ ok: true, stdout: JSON.stringify({ jsonrpc: '2.0', id: 2, error: { message: 'Session limit' } }) }), /Session limit/);
  await assert.rejects(failing({ ok: true, stdout: JSON.stringify({ jsonrpc: '2.0', id: 2, result: { models: { availableModels: [] } } }) }), /no enabled models/);
});

test('the copilot model probe removes only its own empty session folder', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { removeProbeSession } = providers.get('copilot');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-home-'));
  const make = (id, files) => { const dir = path.join(home, 'session-state', id); fs.mkdirSync(dir, { recursive: true }); for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text); return dir; };
  const empty = make('11111111-1111-1111-1111-111111111111', { 'workspace.yaml': 'client_name: github/acp\n' });
  const used = make('22222222-2222-2222-2222-222222222222', { 'workspace.yaml': 'client_name: github/acp\n', 'events.jsonl': '{}' });
  const other = make('33333333-3333-3333-3333-333333333333', { 'workspace.yaml': 'client_name: cli\n' });
  for (const dir of [empty, used, other]) removeProbeSession(path.basename(dir), { COPILOT_HOME: home });
  removeProbeSession('../..', { COPILOT_HOME: home });
  assert.equal(fs.existsSync(empty), false);
  assert.equal(fs.existsSync(used), true);
  assert.equal(fs.existsSync(other), true);
  fs.rmSync(home, { recursive: true, force: true });
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  extractChatRecords,
  summarizeRecords,
  UsageHistoryAggregator,
} = require('../lib/usage-history.ts');

test('extractChatRecords splits input, output, cacheRead/cacheWrite and deduplicates Gemini running totals', () => {
  const now = Date.parse('2026-12-08T00:00:00Z');
  const chat = {
    id: 'c-1',
    workContext: { category: 'frontend' },
    messages: [
      {
        role: 'assistant',
        agent: 'claude',
        model: 'claude-opus-5-5-high',
        at: '2026-12-07T10:00:00Z',
        usage: { fresh: 100_000, cachedInput: 900_000, cacheWrite: 50_000, output: 20_000 },
      },
      // Antigravity/Gemini cumulative totals: reply 2 should only count the delta over reply 1!
      {
        role: 'assistant',
        agent: 'gemini',
        model: 'gemini-4-neon-high',
        at: '2026-12-07T11:00:00Z',
        usage: { fresh: 50_000, cachedInput: 400_000, cacheWrite: 0, output: 10_000 },
      },
      {
        role: 'assistant',
        agent: 'gemini',
        model: 'gemini-4-neon-high',
        at: '2026-12-07T11:05:00Z',
        usage: { fresh: 80_000, cachedInput: 700_000, cacheWrite: 0, output: 15_000 },
      },
    ],
  };

  const recs = extractChatRecords(chat, {}, now);
  assert.equal(recs.length, 3);
  assert.equal(recs[0].componentId, 'frontend');
  assert.equal(recs[0].componentLabel, 'Interface');
  assert.equal(recs[0].input, 100_000);
  assert.equal(recs[0].output, 20_000);
  assert.equal(recs[0].cache, 950_000);
  assert.equal(recs[0].total, 1_070_000);
  assert.ok(recs[0].usd > 0, 'claude turn priced');
  assert.ok(recs[0].cacheSavingsUsd > 0, 'cache savings computed for cachedInput');

  // Gemini turn 2 must be delta only: fresh 30k, cachedInput 300k, output 5k
  assert.equal(recs[2].input, 30_000);
  assert.equal(recs[2].cacheRead, 300_000);
  assert.equal(recs[2].output, 5_000);
});

test('summarizeRecords filters 7d/30d/all ranges, groups by provider/model/component, and separates paid API spend', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  const chats = [
    {
      id: 'c-ui',
      workContext: { category: 'design' },
      messages: [
        { role: 'assistant', agent: 'claude', model: 'claude-sonnet-5-5-high', at: '2026-12-07T12:00:00Z', usage: { fresh: 40_000, cachedInput: 500_000, cacheWrite: 10_000, output: 15_000 } },
      ],
    },
    {
      id: 'c-be',
      workContext: { category: 'backend' },
      messages: [
        { role: 'assistant', agent: 'codex', model: 'gpt-6.2-sol-high', at: '2026-11-25T12:00:00Z', usage: { fresh: 80_000, cachedInput: 1_200_000, cacheWrite: 0, output: 30_000 } },
      ],
    },
    {
      id: 'c-old',
      workContext: { category: 'research' },
      messages: [
        { role: 'assistant', agent: 'gemini', model: 'gemini-4-neon-high', at: '2026-09-10T12:00:00Z', usage: { fresh: 20_000, cachedInput: 200_000, cacheWrite: 0, output: 8_000 }, apiCost: { billing: 'apiKey' } },
      ],
    },
  ];
  const allRecs = chats.flatMap((c) => extractChatRecords(c, {}, now));

  const s7 = summarizeRecords(allRecs, { range: '7d', now });
  assert.equal(s7.totals.turns, 1);
  assert.equal(s7.series.length, 7);
  assert.equal(s7.byComponent[0].label, 'Visual design');

  const s30 = summarizeRecords(allRecs, { range: '30d', now });
  assert.equal(s30.totals.turns, 2);
  assert.equal(s30.series.length, 30);
  assert.equal(s30.byProvider.length, 2);

  const sAll = summarizeRecords(allRecs, { range: 'all', now });
  assert.equal(sAll.totals.turns, 3);
  assert.equal(sAll.totals.chats, 3);
  assert.equal(sAll.bucketUnit, 'month');
  assert.ok(sAll.totals.apiKeyUsd > 0, 'tracks paid API key spend separately');
  assert.ok(sAll.totals.subscriptionUsd > 0, 'tracks subscription equivalent value');
  assert.deepEqual(
    sAll.byComponent.map((c) => c.label).sort(),
    ['Backend', 'Research', 'Visual design'],
  );
});

test('UsageHistoryAggregator caches unchanged chats by stamp and refreshes when a chat updates', () => {
  let loads = 0;
  const backing = new Map([
    ['c1', { id: 'c1', updatedAt: '2026-12-07T10:00:00Z', workContext: { category: 'testing' }, messages: [{ role: 'assistant', agent: 'claude', model: 'claude-opus-5-5-high', at: '2026-12-07T10:00:00Z', usage: { fresh: 10_000, cachedInput: 100_000, cacheWrite: 0, output: 5_000 } }] }],
  ]);
  const chatStore = {
    list: () => [...backing.values()].map((c) => ({ id: c.id, updatedAt: c.updatedAt, messageCount: c.messages.length, workContext: c.workContext })),
    load: (id) => { loads += 1; return backing.get(id) || null; },
  };
  const agg = new UsageHistoryAggregator();
  const r1 = agg.computeFromStore({ chatStore, range: '30d', now: Date.parse('2026-12-08T00:00:00Z') });
  assert.equal(loads, 1);
  assert.equal(r1.totals.turns, 1);

  const r2 = agg.computeFromStore({ chatStore, range: '7d', now: Date.parse('2026-12-08T00:00:00Z') });
  assert.equal(loads, 1, 'range toggle reuses cached chat records without disk reload');
  assert.equal(r2.totals.turns, 1);

  backing.get('c1').updatedAt = '2026-12-07T12:00:00Z';
  backing.get('c1').messages.push({ role: 'assistant', agent: 'claude', model: 'claude-opus-5-5-high', at: '2026-12-07T12:00:00Z', usage: { fresh: 20_000, cachedInput: 200_000, cacheWrite: 0, output: 8_000 } });
  const r3 = agg.computeFromStore({ chatStore, range: '30d', now: Date.parse('2026-12-08T00:00:00Z') });
  assert.equal(loads, 2, 'updated chat invalidates cache entry');
  assert.equal(r3.totals.turns, 2);
});

test('UsageHistoryAggregator.computeFromStoreAsync loads asynchronously, skips bad chats, and honors cancellation', async () => {
  let asyncLoads = 0;
  const backing = new Map([
    ['c1', { id: 'c1', updatedAt: '2026-12-07T10:00:00Z', workContext: { category: 'testing' }, messages: [{ role: 'assistant', agent: 'claude', model: 'claude-opus-5-5-high', at: '2026-12-07T10:00:00Z', usage: { fresh: 10_000, cachedInput: 100_000, cacheWrite: 0, output: 5_000 } }] }],
    ['c2', { id: 'c2', updatedAt: '2026-12-07T11:00:00Z', workContext: { category: 'testing' }, messages: [{ role: 'assistant', agent: 'codex', model: 'gpt-5.4', at: '2026-12-07T11:00:00Z', usage: { fresh: 5_000, cachedInput: 50_000, cacheWrite: 0, output: 2_000 } }] }],
  ]);
  const chatStore = {
    list: () => [
      { id: 'c1', updatedAt: '2026-12-07T10:00:00Z', messageCount: 1, workContext: { category: 'testing' } },
      { id: 'broken', updatedAt: '2026-12-07T10:30:00Z', messageCount: 1 },
      { id: 'c2', updatedAt: '2026-12-07T11:00:00Z', messageCount: 1, workContext: { category: 'testing' } },
    ],
    loadAsync: async (id) => {
      asyncLoads += 1;
      if (id === 'broken') throw new Error('corrupt');
      return backing.get(id) || null;
    },
  };
  const agg = new UsageHistoryAggregator();
  const res = await agg.computeFromStoreAsync({ chatStore, range: '30d', now: Date.parse('2026-12-08T00:00:00Z') });
  assert.equal(asyncLoads, 3);
  assert.equal(res.totals.turns, 2);

  let cancelled = false;
  const aborted = await agg.computeFromStoreAsync({
    chatStore,
    range: '30d',
    now: Date.parse('2026-12-08T00:00:00Z'),
    isCancelled: () => { const prev = cancelled; cancelled = true; return prev; },
  });
  assert.equal(aborted, null);
});

test('summarizeRecords aggregates 30+ projects with ranks, share, most/least extremes, median, and idle projects', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  const projects = Array.from({ length: 36 }, (_, i) => ({
    id: `proj-${i + 1}`,
    name: `Project ${String(i + 1).padStart(2, '0')}`,
    root: `/work/project-${i + 1}`,
  }));
  const records = [];
  // 34 active projects with steep real-world power-law distribution, plus 2 idle registered projects
  for (let i = 0; i < 34; i++) {
    const tokens = Math.round(1_200_000 / Math.pow(i + 1, 1.35));
    const chat = {
      id: `chat-${i + 1}`,
      projectId: projects[i].id,
      messages: [{
        role: 'assistant',
        agent: i % 3 === 0 ? 'claude' : i % 3 === 1 ? 'codex' : 'gemini',
        model: 'claude-sonnet-5-5',
        at: '2026-12-07T10:00:00Z',
        usage: { fresh: Math.round(tokens * 0.1), cachedInput: Math.round(tokens * 0.85), cacheWrite: 0, output: Math.round(tokens * 0.05) },
      }],
    };
    records.push(...extractChatRecords(chat, {}, now));
  }
  const summary = summarizeRecords(records, { range: '30d', now, projects });
  assert.equal(summary.byProject.length, 34);
  assert.equal(summary.idleProjects.length, 2);
  assert.equal(summary.projectStats.activeCount, 34);
  assert.equal(summary.projectStats.registeredCount, 36);
  assert.equal(summary.projectStats.idleCount, 2);
  assert.equal(summary.projectStats.most.id, 'proj-1');
  assert.equal(summary.projectStats.most.label, 'Project 01');
  assert.equal(summary.projectStats.least.id, 'proj-34');
  assert.equal(summary.projectStats.least.label, 'Project 34');
  assert.equal(summary.byProject[0].rank, 1);
  assert.equal(summary.byProject[33].rank, 34);
  assert.ok(summary.projectStats.top3Share > 0.5 && summary.projectStats.top3Share < 0.9);
  assert.ok(summary.projectStats.medianTokens > summary.projectStats.least.total);
  assert.ok(summary.projectStats.medianTokens < summary.projectStats.most.total);
});

test('LauncherViewProvider requestUsageHistory resolves registered project names and attaches iconUri', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const Module = require('node:module');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uh-launcher-proj-'));
  const iconSvg = path.join(tmpDir, 'logo.svg');
  fs.writeFileSync(iconSvg, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#fff"/></svg>');
  const projId = '59c53ff0-5913-4e48-8287-5775375054f4';
  const origLoad = Module._load;
  Module._load = function (req, parent, isMain) {
    if (req === 'vscode') return { env: { language: 'en' }, workspace: { getConfiguration: () => ({ get: (_, d) => d }) } };
    return origLoad.call(this, req, parent, isMain);
  };
  try {
    const { LauncherViewProvider } = require('../extension.ts');
    const posted = [];
    const fakeStore = {
      list: () => [{ id: 'c1', updatedAt: '2026-12-10T10:00:00Z', messageCount: 2, projectId: projId }],
      load: () => ({
        id: 'c1',
        projectId: projId,
        updatedAt: '2026-12-10T10:00:00Z',
        messages: [{ role: 'assistant', agent: 'claude', model: 'claude-sonnet-5-5', at: new Date().toISOString(), usage: { fresh: 5000, cachedInput: 40000, cacheWrite: 0, output: 1000 } }],
      }),
      loadAsync: async () => fakeStore.load(),
    };
    const fakeProjects = { list: () => [{ id: projId, name: 'Clanker Controller', root: tmpDir, icon: iconSvg }] };
    const provider = new LauncherViewProvider(null, {
      chatStore: fakeStore,
      chatWindowManager: { deps: { projects: fakeProjects } },
      getCostMeter: () => null,
    });
    provider.view = { webview: { postMessage: (msg) => { posted.push(msg); return Promise.resolve(true); } } };
    await provider.handleMessage({ type: 'requestUsageHistory', range: '30d' });
    await new Promise((r) => setTimeout(r, 40));
    const msg = posted.find((m) => m.type === 'usageHistory');
    assert.ok(msg?.data, 'expected usageHistory message');
    assert.equal(msg.data.byProject[0].label, 'Clanker Controller');
    assert.ok(msg.data.byProject[0].iconUri?.startsWith('data:image/svg+xml;base64,'), 'expected iconUri on byProject entry');
    assert.equal(msg.data.projectStats.most.label, 'Clanker Controller');
    assert.ok(msg.data.projectStats.most.iconUri?.startsWith('data:image/svg+xml;base64,'), 'expected iconUri on projectStats.most');
  } finally {
    Module._load = origLoad;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

})();

(() => {
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
require('./model-fixture.ts').seedModels();
const { StreamEngine } = require('../lib/stream-engine.ts');
const { prepareCliEnv, findBundledRipgrepDir, configureAppRoot } = require('../lib/cli-env.ts');
const { attachmentPrompt } = require('../lib/attachments.ts');

const FAKE_AGY_BODY = `
const readline = require('node:readline');
const convId = process.env.FAKE_AGY_CONV || 'conv-warm-1';
let turn = 0;
process.stdout.write(JSON.stringify({ event: 'init', conversation_id: convId }) + '\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  turn += 1;
  const msg = JSON.parse(line);
  const content = String(msg?.message?.content || '');
  if (content.includes('TRIGGER_ERROR')) {
    process.stdout.write(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'simulated turn failure' } }) + '\\n');
    return;
  }
  process.stdout.write(JSON.stringify({
    event: 'step_update',
    step_update: { conversation_id: convId, step_index: turn, step_type: 'text', state: 'DONE', text_delta: 'pid=' + process.pid + ' turn=' + turn + ' ' + content },
  }) + '\\n');
  if (content.includes('TRIGGER_QUOTA_EXIT')) {
    process.stderr.write('RESOURCE_EXHAUSTED: Individual quota reached. Resets in 27m21s.\\n', () => process.exit(1));
    return;
  }
  process.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '' } }) + '\\n');
});
rl.on('close', () => process.exit(0));
`;

function createFakeAgy(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-fake-agy-'));
  const script = path.join(dir, 'fake-agy.js');
  fs.writeFileSync(script, FAKE_AGY_BODY, 'utf8');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, script };
}

function createFakeEngine(t, script, extra = {}) {
  const spawns = [];
  const children = [];
  const cwd = extra.cwd || fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-cwd-'));
  const engine = new StreamEngine({
    cwd,
    locateImpl: () => ({ agent: 'gemini', path: script, checked: [script] }),
    spawnImpl: (_cmd, args, options) => {
      spawns.push({ args: [...args], env: options.env });
      const child = spawn(process.execPath, [script, ...args], options);
      children.push(child);
      return child;
    },
    agyThoughtReader: () => [],
    agyContextReader: () => null,
    ...extra,
  });
  t.after(async () => {
    // Also the ones that were replaced: on Windows a process that is still ending keeps its folder from being deleted.
    const closed = Promise.all(children.filter((child) => child.exitCode === null && child.signalCode === null).map((child) => new Promise((resolve) => child.once('close', resolve))));
    engine.dispose();
    await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 15_000).unref())]); // a busy Windows needs seconds
    if (!extra.cwd) fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return { engine, spawns, cwd };
}

function runTurn(engine, options) {
  return new Promise((resolve, reject) => {
    const events = [];
    const timer = setTimeout(() => reject(new Error(`turn timed out; saw: ${JSON.stringify(events)}`)), 5000);
    const onEvent = (event) => {
      events.push(event);
      if (event.type === 'turn_complete') {
        clearTimeout(timer);
        engine.off('event', onEvent);
        resolve(events);
      }
    };
    engine.on('event', onEvent);
    engine.start({ agent: 'gemini', ...options });
  });
}

test('agy quota evidence survives a process exit after partial output', async (t) => {
  const { script } = createFakeAgy(t);
  const { engine } = createFakeEngine(t, script);
  const events = await runTurn(engine, { prompt: 'TRIGGER_QUOTA_EXIT', model: 'gemini-4-neon-high' });
  assert.equal(events.filter(event => event.type === 'delta').length, 2);
  assert.equal(events.at(-2).agyQuotaError, 'RESOURCE_EXHAUSTED: Individual quota reached. Resets in 27m21s.');
});

test('agy commandFor maps permission modes, effort, and deduplicated --add-dir flags', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-flags-cwd-'));
  const attachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-flags-att-'));
  const extraDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-flags-ext-'));
  t.after(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(attachDir, { recursive: true, force: true });
    fs.rmSync(extraDir, { recursive: true, force: true });
  });
  const fakeLocate = () => ({ agent: 'gemini', path: '/fake/agy', checked: [] });

  const full = new StreamEngine({ cwd, attachmentsDir: attachDir, permissionMode: 'fullAccess', locateImpl: fakeLocate });
  const auto = new StreamEngine({ cwd, attachmentsDir: attachDir, permissionMode: 'auto', locateImpl: fakeLocate });
  const ask = new StreamEngine({ cwd, attachmentsDir: attachDir, permissionMode: 'ask', locateImpl: fakeLocate });

  const fullSpec = full.commandFor('gemini', 'hello', [path.join(cwd, 'inside.txt'), path.join(attachDir, 'shot.png'), path.join(extraDir, 'notes.md')], { model: 'gemini-4-neon', effort: 'high' });
  assert.ok(fullSpec.args.includes('--dangerously-skip-permissions'));
  assert.ok(!fullSpec.args.includes('--mode'));
  assert.equal(fullSpec.args[fullSpec.args.indexOf('--effort') + 1], 'high');
  assert.equal(fullSpec.keepStdinOpen, true);

  const addDirs = [];
  for (let i = 0; i < fullSpec.args.length; i += 1) {
    if (fullSpec.args[i] === '--add-dir') addDirs.push(fullSpec.args[i + 1]);
  }
  assert.deepEqual(addDirs, [cwd, attachDir, extraDir], 'includes cwd, attachmentsDir, and external attachment parent without duplicating cwd');

  const bakedEffort = full.commandFor('gemini', 'hello', [], { model: 'gemini-4-neon-high', effort: 'high' });
  assert.ok(!bakedEffort.args.includes('--effort'), 'omits redundant --effort when model id already ends with -high');

  const autoSpec = auto.commandFor('gemini', 'hello', [], { model: 'gemini-4-neon' });
  assert.equal(autoSpec.args[autoSpec.args.indexOf('--mode') + 1], 'auto');
  assert.ok(!autoSpec.args.includes('--dangerously-skip-permissions'));

  const askSpec = ask.commandFor('gemini', 'hello', [], { model: 'gemini-4-neon' });
  assert.equal(askSpec.args[askSpec.args.indexOf('--mode') + 1], 'accept-edits');
  assert.ok(!askSpec.args.includes('--dangerously-skip-permissions'));

  const compactSpec = full.commandFor('gemini', 'compact', [], { model: 'gemini-4-neon', compact: true });
  assert.equal(compactSpec.keepStdinOpen, false, 'compaction turns do not stay warm');
});

test('warm agy process is reused across follow-up turns and attachments in attachmentsDir', async (t) => {
  const { script } = createFakeAgy(t);
  const attachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-attach-'));
  t.after(() => fs.rmSync(attachDir, { recursive: true, force: true }));
  const { engine, spawns } = createFakeEngine(t, script, { attachmentsDir: attachDir, agyIdleMs: 60000 });

  const turn1 = await runTurn(engine, { prompt: 'first', model: 'gemini-4-neon' });
  const delta1 = turn1.find((e) => e.type === 'delta')?.text || '';
  const session = turn1.find((e) => e.type === 'session')?.sessionId;
  assert.equal(session, 'conv-warm-1');
  assert.equal(spawns.length, 1);
  assert.match(delta1, /turn=1 first/);

  const turn2 = await runTurn(engine, { prompt: 'second', model: 'gemini-4-neon', resume: 'conv-warm-1' });
  const delta2 = turn2.find((e) => e.type === 'delta')?.text || '';
  assert.equal(spawns.length, 1, 'reuses the same warm agy process on follow-up turn');
  assert.match(delta2, /turn=2 second/);
  assert.equal(delta1.split(' ')[0], delta2.split(' ')[0], 'same OS process PID answered both turns');

  const shot = path.join(attachDir, 'shot.png');
  fs.writeFileSync(shot, 'png');
  const turn3 = await runTurn(engine, { prompt: 'check image', model: 'gemini-4-neon', resume: 'conv-warm-1', attachments: [shot] });
  const delta3 = turn3.find((e) => e.type === 'delta')?.text || '';
  assert.equal(spawns.length, 1, 'attachment inside pre-authorized attachmentsDir keeps warm agy alive');
  assert.match(delta3, /turn=3 check image/);
});

test('warm agy recycles when model, permissionMode, conversation id, or external dir changes', async (t) => {
  const { script } = createFakeAgy(t);
  const externalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-agy-ext-'));
  t.after(() => fs.rmSync(externalDir, { recursive: true, force: true }));
  const { engine, spawns } = createFakeEngine(t, script, { agyIdleMs: 60000 });

  await runTurn(engine, { prompt: 'one', model: 'gemini-4-neon', permissionMode: 'fullAccess' });
  assert.equal(spawns.length, 1);

  await runTurn(engine, { prompt: 'two', model: 'gemini-3.8-flash', permissionMode: 'fullAccess' });
  assert.equal(spawns.length, 2, 'model switch spawns a fresh process');

  await runTurn(engine, { prompt: 'three', model: 'gemini-3.8-flash', permissionMode: 'auto' });
  assert.equal(spawns.length, 3, 'permissionMode change spawns a fresh process');

  await runTurn(engine, { prompt: 'four', model: 'gemini-3.8-flash', permissionMode: 'auto', resume: 'conv-other-99' });
  assert.equal(spawns.length, 4, 'switching to another conversation id spawns a fresh process');

  const extFile = path.join(externalDir, 'spec.md');
  fs.writeFileSync(extFile, '# spec');
  await runTurn(engine, { prompt: 'five', model: 'gemini-3.8-flash', permissionMode: 'auto', attachments: [extFile] });
  assert.equal(spawns.length, 5, 'new external attachment dir restarts with --add-dir');
  assert.ok(spawns[4].args.includes(externalDir));
});

test('warm agy releases itself after the idle TTL expires', async (t) => {
  const { script } = createFakeAgy(t);
  const { engine } = createFakeEngine(t, script, { agyIdleMs: 60 });

  await runTurn(engine, { prompt: 'ping', model: 'gemini-4-neon' });
  assert.ok(engine.warmAgy, 'warm process stays alive right after turn_complete');
  const child = engine.warmAgy;
  const exited = new Promise((resolve) => child.once('close', resolve));
  await exited;
  assert.equal(engine.warmAgy, null, 'idle TTL closed stdin and cleared warmAgy');
});

test('under memory pressure an idle warm agy closes at once; a busy or absent one is left alone', async (t) => {
  const { script } = createFakeAgy(t);
  const { engine } = createFakeEngine(t, script, { agyIdleMs: 60000 });
  assert.equal(engine.releaseIdleWarm(), false, 'nothing warm yet');
  await runTurn(engine, { prompt: 'ping', model: 'gemini-4-neon' });
  const child = engine.warmAgy;
  assert.ok(child, 'warm between turns');
  child.turnCompleted = false;
  assert.equal(engine.releaseIdleWarm(), false, 'a turn in progress keeps its process');
  child.turnCompleted = true;
  const exited = new Promise((resolve) => child.once('close', resolve));
  assert.equal(engine.releaseIdleWarm(), true);
  assert.equal(engine.warmAgy, null);
  await exited; // closed now, not after the 60 s idle TTL
});

test('warm agy does not hang on ERROR result and retires the errored process', async (t) => {
  const { script } = createFakeAgy(t);
  const { engine, spawns } = createFakeEngine(t, script, { agyIdleMs: 60000 });

  const child = engine.start({ agent: 'gemini', prompt: 'TRIGGER_ERROR', model: 'gemini-4-neon' });
  const events = [];
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ERROR result hung')), 5000);
    engine.on('event', (event) => {
      events.push(event);
      if (event.type === 'turn_complete') { clearTimeout(timer); resolve(); }
    });
  });
  assert.equal(events.at(-2)?.type, 'upstream_error');
  assert.match(events.at(-2)?.detail, /simulated turn failure/);
  assert.equal(engine.warmAgy, null, 'errored warm process is retired instead of reused');
  await new Promise((resolve) => (child.exitCode !== null ? resolve() : child.once('close', resolve)));
  assert.equal(spawns.length, 1);
});

test('prepareCliEnv repairs broken GIT_CONFIG_* and appends bundled rg only when missing on PATH', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-cli-env-'));
  t.after(() => {
    configureAppRoot('');
    fs.rmSync(root, { recursive: true, force: true });
  });
  const binName = process.platform === 'win32' ? 'rg.exe' : 'rg';
  const universalDir = path.join(root, 'node_modules.asar.unpacked', '@vscode', 'ripgrep-universal', 'bin', `${process.platform}-${process.arch}`);
  fs.mkdirSync(universalDir, { recursive: true });
  fs.writeFileSync(path.join(universalDir, binName), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  configureAppRoot(root);
  assert.equal(findBundledRipgrepDir({ skipCache: true }), universalDir);

  const raw = { PATH: '/nonexistent-bin', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper' };
  const cleaned = prepareCliEnv(raw, { appRoot: root });
  assert.equal(raw.GIT_CONFIG_VALUE_0, undefined, 'does not mutate input env object');
  assert.equal(cleaned.GIT_CONFIG_VALUE_0, '', 'repairs missing GIT_CONFIG_VALUE_0');
  assert.ok(cleaned.PATH.endsWith(`${path.delimiter}${universalDir}`), 'appends bundled rg dir to the end of PATH');

  // Existing rg on PATH is never overridden or duplicated.
  const userBin = path.join(root, 'user-bin');
  fs.mkdirSync(userBin, { recursive: true });
  fs.writeFileSync(path.join(userBin, binName), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const alreadyHasRg = prepareCliEnv({ PATH: userBin }, { appRoot: root });
  assert.equal(alreadyHasRg.PATH, userBin);
});

test('image-only attachmentPrompt omits redundant document-reading boilerplate', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-img-prompt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const img = path.join(dir, 'before.png');
  const doc = path.join(dir, 'notes.md');
  fs.writeFileSync(img, 'png');
  fs.writeFileSync(doc, '# hello');

  const imageOnly = attachmentPrompt('Check this screenshot', [img]);
  assert.match(imageOnly, /Open and inspect the attached original image files/);
  assert.ok(imageOnly.includes(`Attachment available locally: ${img}`));
  assert.ok(!imageOnly.includes('Read the attached documents'), 'omits document boilerplate on image-only turns');

  const withDoc = attachmentPrompt('Check both', [img, doc]);
  assert.match(withDoc, /Open and inspect the attached original image files/);
  assert.match(withDoc, /Read the attached documents/);
});

})();

(() => {
// scripts/verify-cli-flags.mts against fake CLIs: it must pass when --help lists every flag Clanker passes, fail on a rename,
// and say "skipped" (not "ok") for a CLI that is not installed. No real CLI is run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.join(__dirname, '..', '..', '..', 'scripts', 'verify-cli-flags.mts');
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'provider-flags.json'), 'utf8'));
delete manifest['//'];
const posix = process.platform !== 'win32';

function fakeCli(flags) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-cli-'));
  const file = path.join(dir, 'fakecli');
  // Shell builtins only: the test runs with an empty PATH so no real CLI can be found.
  fs.writeFileSync(file, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "fakecli 9.9.9"; exit 0; fi\necho "Usage: fakecli [options]"\n${flags.map((flag) => `echo "  ${flag} <value>   something"`).join('\n')}\n`, { mode: 0o755 });
  return file;
}
// The script also looks in ~/.local/bin, so an empty PATH alone still finds a really installed CLI.
const noHome = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-cli-home-'));
const verify = (...argv) => spawnSync(process.execPath, [script, ...argv], { encoding: 'utf8', env: { ...process.env, PATH: '/nonexistent', HOME: noHome, USERPROFILE: noHome } });

test('the manifest covers claude, codex and agy and lists only real long flags', () => {
  assert.deepEqual(Object.keys(manifest).sort(), ['agy', 'claude', 'codex']);
  for (const spec of Object.values(manifest)) {
    assert.ok(spec.help.length && spec.flags.length);
    for (const flag of spec.flags) assert.match(flag, /^--[a-z][a-z-]+$/);
  }
});

test('every flag in the manifest is one the code really passes', () => {
  const source = ['../lib/stream-engine.ts', '../lib/providers/gemini.ts', '../lib/providers/claude.ts', '../lib/providers/codex.ts'].map((file) => fs.readFileSync(path.join(__dirname, file), 'utf8')).join('\n');
  const spoken = new Set(['--config']); // passed as `-c`
  for (const spec of Object.values(manifest)) for (const flag of spec.flags) {
    if (!spoken.has(flag) && flag !== '--model' && flag !== '--print') assert.ok(source.includes(`'${flag}'`) || source.includes(`"${flag}"`), `${flag} is not passed anywhere in the code any more`);
  }
});

test('a CLI that lists every flag passes, one that renamed a flag is reported as drift', { skip: !posix && 'needs a #! shell script' }, () => {
  const all = manifest.claude.flags;
  const ok = verify('claude', '--bin', `claude=${fakeCli(all)}`);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, new RegExp(`ok\\s+claude fakecli 9\\.9\\.9: all ${all.length} flags`));
  const drift = verify('claude', '--bin', `claude=${fakeCli(all.map((flag) => (flag === '--output-format' ? '--format' : flag)))}`);
  assert.equal(drift.status, 1);
  assert.match(drift.stdout, /DRIFT\s+claude.*--output-format/);
});

test('a longer flag does not satisfy a shorter one, and a missing CLI is skipped, not passed', { skip: !posix && 'needs a #! shell script' }, () => {
  const near = verify('claude', '--bin', `claude=${fakeCli(manifest.claude.flags.map((flag) => (flag === '--model' ? '--model-name' : flag)))}`);
  assert.equal(near.status, 1);
  assert.match(near.stdout, /--model(\s|$)/);
  const none = verify('codex');
  assert.equal(none.status, 0);
  assert.match(none.stdout, /skipped\s+codex: not installed/);
});

})();
