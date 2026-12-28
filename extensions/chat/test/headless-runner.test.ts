'use strict';


const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const WIN = process.platform === 'win32';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-headless-'));
process.env.CLANKER_HOME = path.join(root, 'home');
process.env.AI_CHAT_PANEL_QUOTA_CACHE = path.join(root, 'quota-cache.json');

const FAKE = path.join(root, 'bin', 'claude');
fs.mkdirSync(path.dirname(FAKE), { recursive: true });
fs.writeFileSync(FAKE, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const here = __dirname;
fs.appendFileSync(path.join(here, 'calls.log'), JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + '\\n');
const mode = fs.existsSync(path.join(here, 'mode')) ? fs.readFileSync(path.join(here, 'mode'), 'utf8').trim() : 'ok';
const say = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
say({ type: 'system', subtype: 'init', session_id: 'fake-session-1' });
if (mode === 'fail') { process.stderr.write('Failed to authenticate. API Error: 401 Unauthorized, please log in again\\n'); process.exit(1); }
say({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done at night.' }] } });
setTimeout(() => { say({ type: 'result', result: 'Done at night.', usage: { input_tokens: 3, output_tokens: 4 } }); process.exit(0); }, 150);
`, { mode: 0o755 });
const locator = require('../lib/binary-locator.ts');
locator.locate = (agent) => ({ agent, path: FAKE, checked: [] });

const { runDue } = require('../lib/headless-runner.ts');
const { SchedulerQueue } = require('../lib/scheduler-queue.ts');
const { ChatStore } = require('../lib/chat-store.ts');
const { ProjectRegistry } = require('../lib/projects.ts');
const { IdePresence } = require('../lib/runner-lock.ts');

const skip = WIN ? 'the stand-in CLI is a shebang script; Windows has no equivalent here' : false;
const calls = () => (fs.existsSync(path.join(path.dirname(FAKE), 'calls.log')) ? fs.readFileSync(path.join(path.dirname(FAKE), 'calls.log'), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
const setMode = (mode) => fs.writeFileSync(path.join(path.dirname(FAKE), 'mode'), mode);
const quotas = async () => ({ claude: { remaining: 80, used: 20 } });

async function world() {
  fs.rmSync(path.join(path.dirname(FAKE), 'calls.log'), { force: true });
  setMode('ok');
  const sessionDir = fs.mkdtempSync(path.join(root, 'session-'));
  const projectDir = fs.mkdtempSync(path.join(root, 'project-'));
  const projects = new ProjectRegistry(sessionDir);
  const project = projects.add('Demo', projectDir);
  const queue = new SchedulerQueue({ workspaceDir: projectDir, sessionDir });
  const chats = new ChatStore(sessionDir);
  const past = () => new Date(Date.now() - 60000).toISOString();
  const schedule = (extra = {}) => queue.enqueue({ model: 'claude', prompt: 'continue', dispatchTrigger: 'fixed-time', dispatchTime: past(), projectId: project.id, ...extra });
  const settings = { sessionDir, workspaceDir: projectDir, enabledAgents: ['claude'], models: {}, permissionMode: 'fullAccess' };
  const run = (extra = {}) => runDue({ settings, readQuotas: quotas, ...extra });
  const fresh = () => new SchedulerQueue({ workspaceDir: projectDir, sessionDir });
  return { sessionDir, projectDir, project, queue, chats, schedule, settings, run, fresh, past };
}

test('a due prompt runs with the editor closed and lands in a chat that shows its reply', { skip }, async () => {
  const w = await world();
  const task = await w.schedule({ prompt: 'write the changelog' });
  const notes = [];
  const result = await w.run({ notify: (agent, text, title) => notes.push({ agent, text, title }) });
  assert.deepEqual(result.ran, [{ id: task.id, status: 'done' }]);
  const [saved] = await w.fresh().getQueue();
  assert.equal(saved.status, 'done');
  assert.equal(saved.outputPreview, 'Done at night.');
  const [summary] = w.chats.list();
  const chat = w.chats.load(summary.id);
  assert.equal(chat.projectId, w.project.id);
  assert.equal(chat.title, 'Scheduled: write the changelog');
  assert.deepEqual(chat.messages.map((m) => m.role), ['user', 'assistant']);
  assert.equal(chat.messages[1].text, 'Done at night.');
  assert.ok(chat.messages[1].historyRunId);
  assert.equal(chat.messages[1].historyMetrics.scheduled, true);
  assert.ok(Number.isInteger(chat.messages[1].historyMetrics.firstTextMs));
  assert.ok(Number.isInteger(chat.messages[1].historyMetrics.queueMs));
  assert.equal(chat.messages[1].runTelemetry.stopReason, 'completed');
  assert.equal(chat.messages[1].runTelemetry.startedAt, chat.messages[1].historyStartedAt);
  assert.equal(chat.messages[1].inProgress, undefined, 'a finished reply is not left looking busy');
  assert.equal(chat.messages[0].scheduled, true);
  assert.equal(chat.sessions.claude.id, 'fake-session-1');
  assert.equal(fs.realpathSync(calls()[0].cwd), fs.realpathSync(w.projectDir), 'the turn ran in the project\'s own folder');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].title, 'Scheduled task');
});

test('a prompt for a chat resumes that chat\'s own session and adds to it', { skip }, async () => {
  const w = await world();
  const chat = w.chats.save({ ...w.chats.create(), projectId: w.project.id, title: 'Release work', sessions: { claude: { id: 'earlier-session', seen: 2 } },
    messages: [{ role: 'user', text: 'start the release', agent: 'claude' }, { role: 'assistant', text: 'Hit the limit.', agent: 'claude' }] });
  await w.schedule({ chatId: chat.id, prompt: 'continue' });
  const result = await w.run();
  assert.equal(result.ran[0].status, 'done');
  const args = calls()[0].args;
  assert.ok(args.includes('--resume') && args[args.indexOf('--resume') + 1] === 'earlier-session', `resumed the chat's session: ${args.join(' ')}`);
  const after = w.chats.load(chat.id);
  assert.deepEqual(after.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.equal(after.title, 'Release work');
  assert.equal(after.messages[3].text, 'Done at night.');
  assert.equal(w.chats.list().length, 1, 'no second chat was made');
});

test('what a limit stopped is not picked up when the chat went on on another computer', { skip }, async () => {
  const w = await world();
  const chat = w.chats.save({ ...w.chats.create(), projectId: w.project.id, title: 'Shared', messages: [{ role: 'user', text: 'work', agent: 'claude' }, { role: 'assistant', text: 'Hit the limit.', agent: 'claude' }] });
  const late = { chatId: chat.id, dispatchTrigger: 'quota-reset', dispatchTime: undefined, fromLimit: true };
  await w.schedule({ ...late, prompt: 'continue' });
  await w.schedule({ ...late, prompt: 'work', unrun: true });
  await w.schedule({ ...late, prompt: 'and then this' });
  const asked = [];
  const result = await w.run({ wentOnElsewhere: async (id) => { asked.push(id); return true; } });
  assert.deepEqual(result.ran.map(({ status }) => status), ['failed', 'failed', 'done'], 'what the user queued still runs');
  assert.deepEqual(asked, [chat.id, chat.id]);
  assert.equal(calls().length, 1);
  assert.match((await w.fresh().getQueue()).find((task) => task.prompt === 'work').error, /went on on another computer/);
  // The news may be here already, so the other computer has nothing new to say.
  const known = w.chats.save({ ...w.chats.create(), projectId: w.project.id, title: 'Known', messages: [{ role: 'user', text: 'work', agent: 'claude' }, { role: 'assistant', text: 'Done there.', agent: 'claude', elsewhere: { device: 'Desktop' } }] });
  await w.fresh().enqueue({ model: 'claude', projectId: w.project.id, ...late, chatId: known.id, prompt: 'continue' });
  assert.equal((await w.run({ wentOnElsewhere: async () => false })).ran[0].status, 'failed');
  // Without an answer it goes ahead.
  await w.fresh().enqueue({ model: 'claude', projectId: w.project.id, ...late, prompt: 'continue' });
  assert.equal((await w.run({ wentOnElsewhere: async () => { throw new Error('offline'); } })).ran[0].status, 'done');
});

test('a chat with a worktree runs its scheduled turn in the worktree, not the project folder', { skip }, async () => {
  const w = await world();
  const tree = fs.mkdtempSync(path.join(root, 'tree-'));
  const chat = w.chats.save({ ...w.chats.create(), projectId: w.project.id, title: 'Isolated', worktree: { path: tree, branch: 'clanker/isolated', baseCommit: 'a'.repeat(40) },
    messages: [{ role: 'user', text: 'work', agent: 'claude' }, { role: 'assistant', text: 'ok', agent: 'claude' }] });
  await w.schedule({ chatId: chat.id });
  assert.equal((await w.run()).ran[0].status, 'done');
  assert.equal(fs.realpathSync(calls()[0].cwd), fs.realpathSync(tree));
  assert.equal(w.chats.load(chat.id).worktree.branch, 'clanker/isolated', 'the reply did not lose the record');
});

test('a chat whose worktree folder is gone is left pending, never run in the project folder instead', { skip }, async () => {
  const w = await world();
  const chat = w.chats.save({ ...w.chats.create(), projectId: w.project.id, title: 'Lost', worktree: { path: path.join(root, 'no-such-tree') }, messages: [{ role: 'user', text: 'hi' }] });
  await w.schedule({ chatId: chat.id });
  assert.deepEqual((await w.run()).ran, []);
  assert.equal(calls().length, 0);
});

test('with the editor open the runner stands down and touches nothing', { skip }, async () => {
  const w = await world();
  await w.schedule();
  const presence = new IdePresence(w.sessionDir);
  presence.start();
  try {
    const result = await w.run();
    assert.equal(result.skipped, 'ide-open');
    assert.equal(calls().length, 0);
    assert.equal((await w.fresh().getQueue())[0].status, 'pending');
  } finally { presence.dispose(); }
  assert.equal((await w.run()).ran.length, 1, 'once the editor is closed it runs');
});

test('two runners starting together run the task once', { skip }, async () => {
  const w = await world();
  await w.schedule();
  const [a, b] = await Promise.all([w.run(), w.run()]);
  assert.equal(a.ran.length + b.ran.length, 1);
  assert.equal([a.skipped, b.skipped].filter(Boolean)[0], 'runner-active');
  assert.equal(calls().length, 1);
});

test('a runner that died leaves a lock that does not block the next one', { skip }, async () => {
  const w = await world();
  await w.schedule();
  const child = spawn(process.execPath, ['-e', '0']);
  await new Promise((resolve) => child.on('exit', resolve));
  fs.writeFileSync(path.join(w.sessionDir, 'runner.lock'), JSON.stringify({ pid: child.pid, at: new Date().toISOString() }));
  assert.equal((await w.run()).ran.length, 1);
  assert.equal(fs.existsSync(path.join(w.sessionDir, 'runner.lock')), false, 'the lock is released afterwards');
});

test('only what is due runs: a future time, an exhausted model and a removed CLI all wait', { skip }, async () => {
  const w = await world();
  await w.schedule({ dispatchTime: new Date(Date.now() + 3600000).toISOString() });
  assert.deepEqual((await w.run()).ran, []);
  await w.schedule({ prompt: 'second' });
  assert.deepEqual((await w.run({ readQuotas: async () => ({ claude: { remaining: 0 } }) })).ran, [], 'no usage left: it waits for the reset');
  assert.deepEqual((await w.run({ settings: { ...w.settings, enabledAgents: ['codex'] } })).ran, [], 'a CLI taken out of Clanker is left alone');
  assert.equal(calls().length, 0);
  assert.equal((await w.run()).ran.length, 1);
});

test('a failing turn says so in the chat and keeps the task for a retry', { skip }, async () => {
  const w = await world();
  await w.schedule({ prompt: 'try this' });
  setMode('fail');
  const result = await w.run();
  assert.equal(result.ran[0].status, 'failed');
  const [saved] = await w.fresh().getQueue();
  assert.equal(saved.status, 'pending');
  assert.equal(saved.retryCount, 1);
  assert.match(saved.error, /./);
  const chat = w.chats.load(w.chats.list()[0].id);
  assert.match(chat.messages[1].text, /failed|sign|log in/i, 'the chat explains it instead of showing an empty reply');
});

test('a task whose project folder is gone is left pending', { skip }, async () => {
  const w = await world();
  await w.schedule();
  fs.rmSync(w.projectDir, { recursive: true, force: true });
  assert.deepEqual((await w.run()).ran, []);
  assert.equal(calls().length, 0);
});

test('a chat that another process is still writing is not touched', { skip }, async () => {
  const w = await world();
  const chat = w.chats.save({ ...w.chats.create(), projectId: w.project.id, title: 'Busy', messages: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'partial', inProgress: true, hostPid: process.ppid || 1 }] });
  await w.schedule({ chatId: chat.id });
  const result = await w.run();
  assert.deepEqual(result.ran, []);
  assert.equal((await w.fresh().getQueue())[0].status, 'pending');
  assert.equal(calls().length, 0);
});

test('the editor\'s settings are published once and read back', () => {
  const { publishSettings, readSettings } = require('../lib/headless-runner.ts');
  assert.equal(readSettings(), null);
  assert.equal(publishSettings({ sessionDir: '/x/session', workspaceDir: '/x', models: { claude: 'opus' } }), true);
  assert.equal(publishSettings({ sessionDir: '/x/session', workspaceDir: '/x', models: { claude: 'opus' } }), false, 'unchanged: no rewrite');
  assert.equal(readSettings().models.claude, 'opus');
  fs.rmSync(path.join(process.env.CLANKER_HOME, 'runner.json'));
});

test('the editor\'s queue refuses to load while a runner owns it, and reads the runner\'s work afterwards', { skip }, async () => {
  const w = await world();
  await w.schedule();
  const editor = w.fresh();
  let blocked = true;
  editor.guard = () => { if (blocked) throw new Error('owned by the runner'); };
  await assert.rejects(editor.getQueue(), /owned by the runner/);
  assert.equal(editor.loaded, false, 'nothing half-loaded');
  blocked = false;
  assert.equal((await editor.getQueue())[0].status, 'pending');
  await w.run();
  assert.equal((await editor.getQueue())[0].status, 'pending', 'its in-memory copy is stale until it reloads');
  await editor.reload();
  assert.equal((await editor.getQueue())[0].status, 'done');
});

test('a saved reply survives failure to acknowledge completion, and reload does not replay it', { skip }, async t => {
  const w = await world();
  const chat = w.chats.save({ ...w.chats.create(), projectId: w.project.id });
  const task = await w.schedule({ chatId: chat.id, prompt: 'Finish before acknowledgement' });
  const acknowledge = t.mock.method(SchedulerQueue.prototype, 'markCompleted', async () => { throw Error('simulated queue write failure'); });
  await assert.rejects(w.run(), /simulated queue write failure/);
  acknowledge.mock.restore();
  const reply = w.chats.load(chat.id).messages.at(-1);
  assert.equal(reply.text, 'Done at night.');
  assert.equal(reply.inProgress, undefined);
  const [restored] = await w.fresh().getQueue();
  assert.equal(restored.id, task.id);
  assert.equal(restored.status, 'interrupted');
  assert.deepEqual((await w.run()).ran, []);
  assert.equal(calls().length, 1);
});

function recordLaunches(launches) {
  const { EventEmitter } = require('node:events');
  return ({ cwd }) => Object.assign(new EventEmitter(), {
    start(request) {
      launches.push({ ...request, cwd });
      this.emit('event', { type: 'delta', text: 'Fixture reply' });
      this.emit('event', { type: 'turn_complete', agent: request.agent });
    },
  });
}

for (const [name, state] of [
  ['saved manual pause', { turnQueue: { turns: [], paused: true } }],
  ['saved deferred question', { messages: [{ role: 'tool', event: { type: 'question_required', actionId: 'ask', deferred: true } }] }],
]) {
  test(`the closed-editor runner waits on a ${name}`, async () => {
    const w = await world();
    const chat = w.chats.save({ ...w.chats.create(), projectId: w.project.id, ...state });
    const task = await w.schedule({ chatId: chat.id, prompt: 'Scheduled while away' });
    const launches = [];
    assert.deepEqual((await w.run({ createEngine: recordLaunches(launches) })).ran, []);
    assert.equal(launches.length, 0);
    assert.equal((await w.fresh().getQueue())[0].status, 'pending');
  });
}

test('the closed-editor runner releases an observed early reset', async () => {
  const w = await world();
  const notBefore = new Date(Date.now() + 3600000).toISOString();
  const task = await w.schedule({ dispatchTrigger: 'quota-reset', notBefore });
  const launches = [];
  let quotaReads = 0;
  const readQuotas = async () => {
    quotaReads++;
    return { claude: { remaining: 100, resetsAt: Date.parse(notBefore) / 1000 + 3600 } };
  };
  assert.deepEqual((await w.run({ createEngine: recordLaunches(launches), readQuotas })).ran, [{ id: task.id, status: 'done' }]);
  assert.equal(quotaReads, 1);
  assert.equal(launches.length, 1);
  const [saved] = await w.fresh().getQueue();
  assert.equal(saved.id, task.id);
  assert.equal(saved.notBefore, notBefore);
  assert.equal(saved.status, 'done');
});

test('a deleted target chat holds scheduled work for review', async () => {
  const w = await world();
  const chat = w.chats.save({ ...w.chats.create(), projectId: w.project.id });
  const task = await w.schedule({ chatId: chat.id, prompt: 'Prompt attached to deleted chat' });
  assert.equal(w.chats.delete(chat.id), true);
  const launches = [];
  assert.deepEqual((await w.run({ createEngine: recordLaunches(launches) })).ran, []);
  assert.deepEqual(launches, []);
  assert.deepEqual(w.chats.list(), []);
  assert.equal((await w.fresh().getQueue()).find(row => row.id === task.id).status, 'pending');
});

test('a mismatched project never receives the chat prompt and does not hold an unrelated task', async () => {
  const w = await world();
  const otherDir = fs.mkdtempSync(path.join(root, 'other-project-'));
  const other = new ProjectRegistry(w.sessionDir).add('Other project', otherDir);
  const chat = w.chats.save({ ...w.chats.create(), projectId: w.project.id });
  const mismatch = await w.schedule({ chatId: chat.id, projectId: other.id, prompt: 'Wrong project' });
  const unrelated = await w.schedule({ prompt: 'Valid project' });
  const launches = [];
  assert.deepEqual((await w.run({ createEngine: recordLaunches(launches) })).ran, [
    { id: mismatch.id, status: 'failed' }, { id: unrelated.id, status: 'done' },
  ]);
  assert.deepEqual(launches.map(launch => launch.cwd), [w.project.root]);
  assert.deepEqual(w.chats.load(chat.id).messages, []);
  assert.match((await w.fresh().getQueue()).find(task => task.id === mismatch.id).error, /does not match/);
});

test('the closed-editor runner uses staged attachments after the original is removed', async () => {
  const w = await world();
  const original = path.join(w.projectDir, 'notes.txt');
  fs.writeFileSync(original, 'Scheduled notes');
  const task = await w.queue.enqueue({ model: 'claude', projectId: w.project.id, prompt: 'Read the notes',
    dispatchTrigger: 'fixed-time', dispatchTime: w.past() }, [original]);
  fs.unlinkSync(original);
  const launches = [];
  assert.deepEqual((await w.run({ createEngine: recordLaunches(launches) })).ran, [{ id: task.id, status: 'done' }]);
  assert.deepEqual(launches[0].attachments, [task.attachments[0].absolutePath]);
  assert.equal(fs.readFileSync(launches[0].attachments[0], 'utf8'), 'Scheduled notes');
});

test('baseline: a due repeat runs without the editor and schedules the next instance', async () => {
  const w = await world();
  const task = await w.schedule({ prompt: 'Repeat while away', recurrence: { everyMinutes: 5, maxRuns: 2 } });
  const launches = [];
  assert.deepEqual((await w.run({ createEngine: recordLaunches(launches) })).ran, [{ id: task.id, status: 'done' }]);
  assert.equal(launches.length, 1);
  const [finished, next] = await w.fresh().getQueue();
  assert.equal(finished.status, 'done');
  assert.equal(next.status, 'pending');
  assert.equal(next.recurrence.run, 2);
  assert.equal(next.prompt, task.prompt);
});

test('baseline: a live PID with an expired runner heartbeat can be replaced', async () => {
  const w = await world();
  const oldAt = new Date(0).toISOString();
  const lock = path.join(w.sessionDir, 'runner.lock');
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: oldAt }));
  const task = await w.schedule({ prompt: 'After expired heartbeat' });
  const launches = [];
  const launch = recordLaunches(launches);
  const createEngine = opts => {
    assert.notEqual(JSON.parse(fs.readFileSync(lock, 'utf8')).at, oldAt);
    return launch(opts);
  };
  assert.deepEqual((await w.run({ createEngine })).ran, [{ id: task.id, status: 'done' }]);
  assert.equal(launches.length, 1);
  assert.equal(fs.existsSync(lock), false);
});

test('opening the editor during the first quota read hands both pending tasks to the editor', async t => {
  const w = await world();
  const first = await w.schedule({ prompt: 'First scheduled prompt' });
  const second = await w.schedule({ prompt: 'Second scheduled prompt' });
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const launches = [];
  const readQuotas = async () => { entered.resolve(); await release.promise; return quotas(); };
  const running = w.run({ createEngine: recordLaunches(launches), readQuotas });
  await Promise.race([entered.promise, running]);
  const presence = new IdePresence(w.sessionDir);
  t.after(() => presence.dispose());
  try { presence.start(); } finally { release.resolve(); }
  assert.deepEqual(await running, { skipped: 'ide-opened', ran: [] });
  assert.equal(launches.length, 0);
  assert.deepEqual((await w.fresh().getQueue()).map(task => [task.id, task.status]), [[first.id, 'pending'], [second.id, 'pending']]);
});

for (const phase of ['quota read', 'active turn']) {
  test(`a runner waking during ${phase} after lock takeover leaves the queue to its replacement`, { timeout: 10000 }, async t => {
    const w = await world();
    const chat = w.chats.save({ ...w.chats.create(), projectId: w.project.id });
    const task = await w.schedule({ chatId: chat.id, prompt: 'Only once' });
    const followup = phase === 'active turn' ? await w.schedule({ prompt: 'Replacement only' }) : null;
    const lockFile = path.join(w.sessionDir, 'runner.lock');

    function runner(waitDuringTurn) {
      const child = spawn(process.execPath, ['-e', `
        const { EventEmitter, once } = require('node:events');
        const { runDue } = require(process.argv[1]);
        const settings = JSON.parse(process.argv[2]);
        const launches = [];
        const waitDuringTurn = process.argv[3] === 'true';
        async function waitForResume() {
          const gate = once(process, 'message');
          process.send({ type: 'waiting' });
          await gate;
        }
        runDue({
          settings,
          async readQuotas() {
            if (!waitDuringTurn) await waitForResume();
            return { claude: { remaining: 80 } };
          },
          createEngine() {
            return Object.assign(new EventEmitter(), {
              start(request) {
                launches.push(request.prompt);
                const finish = () => {
                  if (waitDuringTurn) this.emit('event', { type: 'tool_start', toolId: 'late', name: 'Read' });
                  this.emit('event', { type: 'delta', text: 'Finished' });
                  this.emit('event', { type: 'turn_complete', agent: request.agent });
                };
                if (waitDuringTurn) void waitForResume().then(finish);
                else finish();
              },
            });
          },
        }).then(result => process.send({ type: 'done', result, launches }, () => process.disconnect()))
          .catch(error => process.send({ type: 'error', message: error.message }, () => process.disconnect()));
      `, require.resolve('../lib/headless-runner.ts'), JSON.stringify(w.settings), String(waitDuringTurn)], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
      t.after(() => { if (child.exitCode === null) child.kill(); });
      return child;
    }
    const { once } = require('node:events');
    async function receive(child, expected) {
      const [message] = await once(child, 'message', { signal: AbortSignal.timeout(4000) });
      assert.equal(message.type, expected, message.message);
      return message;
    }

    const first = runner(phase === 'active turn');
    await receive(first, 'waiting');
    const old = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    assert.equal(old.pid, first.pid);
    fs.writeFileSync(lockFile, JSON.stringify({ ...old, at: new Date(0).toISOString() }));
    const replacement = runner(false);
    await receive(replacement, 'waiting');
    assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid, replacement.pid);
    const beforeResume = fs.readFileSync(w.queue.filePath, 'utf8');

    const firstDone = receive(first, 'done');
    first.send('resume');
    const superseded = await firstDone;
    assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid, replacement.pid);
    assert.equal(fs.readFileSync(w.queue.filePath, 'utf8'), beforeResume);
    assert.equal(w.chats.load(chat.id).messages.some(message => message.event?.toolId === 'late'), false);
    const replacementDone = receive(replacement, 'done');
    replacement.send('resume');
    const completed = await replacementDone;

    assert.deepEqual(superseded.result, { skipped: 'ownership-lost', ran: [] });
    assert.equal(superseded.launches.length, followup ? 1 : 0);
    assert.deepEqual(completed.result.ran, [{ id: (followup || task).id, status: 'done' }]);
    assert.equal(completed.launches.length, 1);
    const saved = w.chats.load(chat.id);
    assert.deepEqual(saved.messages.filter(message => message.role === 'user').map(message => message.text), ['Only once']);
    const [row] = await w.fresh().getQueue();
    assert.equal(row.status, followup ? 'interrupted' : 'done');
    assert.equal(saved.messages.at(-1).text, followup ? '' : 'Finished');
  });
}

test('a retired heartbeat and release leave the current lock intact even in the same process', async t => {
  const { RunnerLock } = require('../lib/runner-lock.ts');
  const { sessionDir } = await world();
  const old = new RunnerLock(sessionDir), current = new RunnerLock(sessionDir, { beatMs: 30000 });
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.after(() => { old.release(); current.release(); });
  assert.equal(old.acquire().ok, true);
  const contents = JSON.parse(fs.readFileSync(old.file, 'utf8'));
  fs.writeFileSync(old.file, JSON.stringify({ ...contents, at: new Date(0).toISOString() }));
  assert.equal(current.acquire().ok, true);
  t.mock.timers.tick(15000);
  assert.equal(old.timer, null);
  assert.equal(old.owns(), false);
  old.release();
  assert.equal(current.owns(), true);
});

test('shutdown during the quota read leaves the scheduled task pending', async () => {
  const w = await world();
  const task = await w.schedule();
  const launches = [];
  const controller = new AbortController();
  const readQuotas = async () => { controller.abort(); return quotas(); };
  assert.deepEqual(await w.run({ signal: controller.signal, createEngine: recordLaunches(launches), readQuotas }), { ran: [] });
  assert.deepEqual(launches, []);
  const [saved] = await w.fresh().getQueue();
  assert.equal(saved.id, task.id);
  assert.equal(saved.status, 'pending');
});

test('shutdown after recording dispatch interrupts the row before starting the provider', async t => {
  const w = await world();
  const task = await w.schedule();
  const launches = [];
  const controller = new AbortController();
  const markDispatched = SchedulerQueue.prototype.markDispatched;
  t.mock.method(SchedulerQueue.prototype, 'markDispatched', async function (id) {
    await markDispatched.call(this, id);
    controller.abort();
  });
  assert.deepEqual((await w.run({ signal: controller.signal, createEngine: recordLaunches(launches) })).ran, [
    { id: task.id, status: 'failed' },
  ]);
  assert.deepEqual(launches, []);
  assert.equal((await w.fresh().getQueue())[0].status, 'interrupted');
});

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('a scheduled resume includes missed turns and keeps the full history for a missing session', async () => {
  const w = await world();
  const chat = w.chats.save({ ...w.chats.create(), projectId: w.project.id, sessions: { claude: { id: 'old', seen: 2 } }, messages: [
    { role: 'user', text: 'original brief' }, { role: 'assistant', agent: 'claude', text: 'initial findings' },
    { role: 'user', text: 'changed requirement' }, { role: 'assistant', agent: 'codex', text: 'new decisions' },
  ] });
  await w.schedule({ chatId: chat.id });
  const launches = [];
  await w.run({ createEngine: recordLaunches(launches) });
  assert.equal(launches[0].resume, 'old');
  assert.match(launches[0].prompt, /new decisions/);
  assert.doesNotMatch(launches[0].prompt, /initial findings/);
  assert.match(launches[0].freshPrompt, /initial findings/);
});

test('a closed-editor reply can be recovered from the signed archive alone', async () => {
  const w = await world();
  const { ChatRecovery } = require('../lib/chat-recovery.ts');
  const archive = new ChatRecovery(w.sessionDir, fs.mkdtempSync(path.join(root, 'archive-')));
  fs.unlinkSync(archive.localKey);
  await w.schedule();
  await w.run({ settings: { ...w.settings, recoveryDir: archive.dir }, createEngine: recordLaunches([]) });
  const store = new ChatStore(w.sessionDir, archive);
  const [chat] = store.list();
  const file = store.fileFor(chat.id);
  fs.rmSync(file);
  fs.rmSync(file + '.bak', { force: true });
  assert.equal(store.load(chat.id)?.messages.at(-1)?.text, 'Fixture reply');
});

test('a scheduled Auto prompt uses sign-in and quota at send time with the editor closed', async () => {
  const w = await world();
  const { models } = require('./model-fixture.ts');
  const task = await w.schedule({ model: 'auto', modelId: 'auto', prompt: 'Debug the backend crash' });
  assert.equal(task.model, 'auto');
  assert.equal(task.modelId, 'auto');
  const launches = [];
  const options = {
    settings: { ...w.settings, enabledAgents: ['claude', 'codex', 'gemini'], catalog: models },
    readQuotas: async () => ({ claude: { remaining: 0 }, opus: { remaining: 0 }, gemini: { remaining: 100 }, codex: { remaining: 95 } }),
    createEngine: recordLaunches(launches),
  };
  assert.deepEqual((await w.run({ ...options, checkAutoAgents: async () => [] })).ran, []);
  assert.equal((await w.fresh().getQueue())[0].status, 'pending');
  const res = await w.run({
    ...options,
    checkAutoAgents: async agents => {
      assert.deepEqual(agents, ['claude', 'codex', 'gemini']);
      return agents.filter(agent => agent !== 'gemini');
    },
  });
  assert.deepEqual(res.ran, [{ id: task.id, status: 'done' }]);
  assert.equal(launches.length, 1);
  assert.equal(launches[0].agent, 'codex');
  const [summary] = w.chats.list();
  const chat = w.chats.load(summary.id);
  assert.equal(chat.messages[0].modelId, 'auto');
  assert.equal(chat.messages[1].agent, 'codex');
});

test('a prompt whose model is gone, or that a project rule blocks, is not run at night', { skip }, async () => {
  const w = await world();
  const notes = [];
  const gone = await w.schedule({ modelId: 'claude-retired-9' });
  assert.deepEqual((await w.run()).ran, [{ id: gone.id, status: 'failed' }]);
  assert.match((await w.fresh().getQueue())[0].error, /claude-retired-9 is unavailable, so this prompt was not run/);
  await w.fresh().cleanupTask(gone.id);

  fs.mkdirSync(path.join(w.projectDir, '.clanker'));
  fs.writeFileSync(path.join(w.projectDir, '.clanker', 'hooks.json'), '{ broken');
  const blocked = await new SchedulerQueue({ workspaceDir: w.projectDir, sessionDir: w.sessionDir }).enqueue({ model: 'claude', prompt: 'continue', dispatchTrigger: 'fixed-time', dispatchTime: w.past(), projectId: w.project.id });
  assert.deepEqual((await w.run({ notify: (agent, text, title) => notes.push([title, text]) })).ran, [{ id: blocked.id, status: 'failed' }]);
  assert.equal(notes[0][0], 'Scheduled task not run');
  assert.match(notes[0][1], /hooks\.json cannot be used/);
  assert.equal(calls().length, 0, 'the CLI was never started');
});

test('at night Claude is started with the project\'s command rules', { skip }, async () => {
  const w = await world();
  fs.mkdirSync(path.join(w.projectDir, '.clanker'));
  fs.writeFileSync(path.join(w.projectDir, '.clanker', 'hooks.json'), JSON.stringify({ hooks: [{ name: 'No deploys', event: 'PreToolUse', matcher: 'deploy', action: 'block' }] }));
  await w.schedule();
  assert.equal((await w.run()).ran[0].status, 'done');
  const { args } = calls()[0];
  assert.ok(args.includes('--dangerously-skip-permissions'));
  assert.match(fs.readFileSync(args[args.indexOf('--settings') + 1], 'utf8'), /PreToolUse/);
});

test('the editor keeps renewing its presence file and leaves nothing behind, even when closed during a renewal', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-presence-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const presence = new IdePresence(dir, { beatMs: 5 });
  presence.start();
  const first = fs.readFileSync(presence.file, 'utf8');
  const end = Date.now() + 5000;
  while (fs.readFileSync(presence.file, 'utf8') === first && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.notEqual(fs.readFileSync(presence.file, 'utf8'), first);
  const rename = fs.promises.rename;
  let entered, release;
  const inRename = new Promise((resolve) => { entered = resolve; }), held = new Promise((resolve) => { release = resolve; });
  t.mock.method(fs.promises, 'rename', async (...args) => { entered(); await held; return rename(...args); });
  await inRename;
  presence.dispose();
  release();
  while (fs.readdirSync(dir).length && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(fs.readdirSync(dir), []);
});
