'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
require('./model-fixture.ts').seedModels();
const { remoteWorld, findClankerd, until } = require('./remote-world.ts');
const { handlePlaceMessage } = require('../lib/remote-place-actions.ts');
const { chatFrom, HubCleanup } = require('../lib/remote-chats-elsewhere.ts');
const { ChatStore } = require('../lib/chat-store.ts');
const { ChatRecovery } = require('../lib/chat-recovery.ts');
const { mergeMessages, showSnapshot, messagesForHub, planQueue, queueFromHub, queueKey } = require('../lib/remote-chat.ts');

const load = Module._load;
let ChatWindowManager, ChatWindowHost;
/** What the stand-in for Claude's terminal prints. */
let terminalSession = '';
/** Terminals whose program is the tool itself, and what the person types when asked. */
const toolTerminals = [];
let typed = '';
let warned = '';
let pressed = '';
try {
  Module._load = function (request, ...args) {
    if (request !== 'vscode') return load.call(this, request, ...args);
    return {
      ViewColumn: { Beside: -2 }, Uri: { joinPath: (...parts) => parts.join('/'), file: (p) => p }, env: { language: 'en' },
      workspace: { isTrusted: true, getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
      window: {
        showInformationMessage: () => {}, onDidCloseTerminal: () => ({ dispose() {} }), showInputBox: async () => typed, showWarningMessage: async (text) => { warned = text; return pressed || undefined; },
        createTerminal: (options) => (options.shellPath && toolTerminals.push(options), { show() {}, shellIntegration: { executeCommand: () => ({ async *read() { yield terminalSession ? `View: https://claude.ai/code/${terminalSession}` : 'No, exit'; } }) } }),
      },
    };
  };
  ({ ChatWindowManager, ChatWindowHost } = require('../extension.ts'));
} finally { Module._load = load; }

const roles = (chat) => chat.messages.map((entry) => entry.role);

test('a reply that ended while nobody listened replaces the half that was shown', () => {
  const chat = { messages: [
    { role: 'user', id: 'u0', text: 'before' }, { role: 'assistant', id: 'a0', text: 'old' },
    { role: 'user', id: 'u1', text: 'go', attachments: ['/here/a.png'] },
    { role: 'assistant', id: 't1', text: 'half', agent: 'claude', inProgress: true, hostPid: 1 },
    { role: 'tool', event: { toolId: 'x' }, offset: 4, done: false },
  ] };
  const hub = [
    { role: 'user', id: 'u0', text: 'before' }, { role: 'assistant', id: 'a0', text: 'old' },
    { role: 'user', id: 'u1', text: 'go' },
    { role: 'assistant', id: 't1', text: 'half and whole', agent: 'claude', at: 'later', tools: [{ toolId: 'x', name: 'Bash', command: 'ls', output: 'ok', done: true, offset: 4 }], thoughts: ['hm'], thoughtOffsets: [4] },
    { role: 'user', id: 'u2', text: 'from the phone', from: 'Phone' },
    { role: 'assistant', id: 't2', text: '', agent: 'claude', inProgress: true },
  ];
  assert.equal(mergeMessages(chat, hub, 't2'), true);
  assert.deepEqual(roles(chat), ['user', 'assistant', 'user', 'assistant', 'thought', 'tool', 'user']);
  assert.equal(chat.messages[3].text, 'half and whole');
  assert.equal('inProgress' in chat.messages[3] || 'hostPid' in chat.messages[3], false);
  assert.equal(chat.messages[5].event.output, 'ok');
  assert.deepEqual(chat.messages[2].attachments, ['/here/a.png'], 'what only this computer knows stays');
  assert.equal(chat.messages[6].from, 'Phone');
  assert.equal(mergeMessages(chat, hub, 't2'), false, 'the same again changes nothing');
});

test('an error that arrived apart from the text is not lost', () => {
  const chat = { messages: [{ role: 'user', id: 'u', text: 'go' }, { role: 'assistant', id: 't', text: '' }] };
  const hub = [{ role: 'user', id: 'u', text: 'go' }, { role: 'assistant', id: 't', text: '', agent: 'gemini', error: 'no such model' }];
  assert.equal(mergeMessages(chat, hub), true);
  assert.equal(chat.messages[1].text, 'Gemini error: no such model');
  assert.equal(mergeMessages(chat, hub), false);
});

test('the running reply is only ever filled from the live connection', () => {
  const chat = { messages: [{ role: 'user', id: 'u', text: 'go' }, { role: 'assistant', id: 't', text: 'live text', inProgress: true }] };
  assert.equal(mergeMessages(chat, [{ role: 'user', id: 'u', text: 'go' }, { role: 'assistant', id: 't', text: 'old', inProgress: true }], 't'), false);
  assert.equal(chat.messages[1].text, 'live text');
  showSnapshot(chat, chat.messages[1], { text: 'live text and more', tools: [{ toolId: 'x', name: 'Bash', done: false, offset: 9 }] });
  assert.equal(chat.messages[1].text, 'live text and more');
  assert.equal(chat.messages[2].done, false);
});

test('a fork of a project is not the project', async () => {
  const { chatFrom } = require('../lib/remote-chats-elsewhere.ts');
  const root = 'a'.repeat(40);
  const nodes = (folders) => ({
    link: () => ({ call: async () => ({ chat: { messages: [] }, place: { project: root, name: 'App', origin: 'git@github.com:Me/App.git', dir: '/hub/a', branch: 'b' } }) }),
    call: async () => ({ projects: folders.map(([dir, origin]) => ({ dir, project: root, origin })) }),
  });
  const open = async (...folders) => (await chatFrom({ nodes: nodes(folders), node: { id: 'n', label: 'N' }, chatId: 'c', projects: folders.map(([dir]) => ({ id: dir, name: dir, root: dir })), blank: {} })).chat.projectId;
  assert.equal(await open(['/fork', 'github.com/you/app'], ['/mine', 'github.com/me/app']), '/mine');
  assert.equal(await open(['/fork', 'github.com/you/app']), null);
  assert.equal(await open(['/old', undefined]), '/old', 'a folder without an address still counts');
});

test('only finished words go to the other computer', () => {
  let n = 0;
  const chat = { messages: [{ role: 'user', text: 'a' }, { role: 'assistant', text: 'b', id: 'kept', agent: 'codex' }, { role: 'tool', event: {} }, { role: 'assistant', text: 'c', inProgress: true }, { role: 'user', text: ' ' }] };
  const out = messagesForHub(chat, () => `new-${++n}`);
  assert.deepEqual(out.map((entry) => entry.id), ['new-1', 'kept']);
  assert.equal(chat.messages[0].id, 'new-1', 'the id stays, so the message is recognised later');
});

test('the queue is changed there only where it differs', () => {
  const turn = (id, extra = {}) => ({ id, text: id, queued: true, modelId: 'm', ...extra });
  const sent = new Map([['a', queueKey(turn('a'))], ['b', queueKey(turn('b'))], ['gone', 'x']]);
  const hub = { order: ['a', 'b', 'phone'], paused: false };
  let plan = planQueue([turn('a'), turn('b'), turn('phone')], false, sent, hub);
  assert.deepEqual(plan, { send: [turn('phone')], put: [], remove: [], order: null, paused: null }, 'an entry nobody noted yet is offered; the hub knows its id');
  sent.set('phone', queueKey(turn('phone')));
  plan = planQueue([turn('c'), turn('b', { text: 'new words' }), turn('phone')], true, sent, hub);
  assert.deepEqual([plan.send.map((t) => t.id), plan.put.map((t) => t.id), plan.remove, plan.order, plan.paused], [['c'], ['b'], ['a'], ['c', 'b', 'phone'], true]);
  sent.delete('phone');
  const mine = [turn('a', { promptTitle: 'Title' }), turn('b'), turn('fresh')];
  const list = queueFromHub([{ id: 'b', text: 'b' }, { id: 'phone', text: 'hello', modelId: 'm' }], mine, sent);
  assert.deepEqual(list.map((t) => t.id), ['b', 'phone', 'fresh'], 'started ones leave, unsent ones stay');
  assert.deepEqual([...sent.keys()].sort(), ['b', 'phone']);
  assert.deepEqual(queueFromHub([{ id: 'b', text: 'b' }, { id: 'phone', text: 'edited there', modelId: 'm' }], list.filter((t) => t.id !== 'b'), sent).map((t) => t.text), ['edited there', 'fresh'], 'taken back here, changed there');
});

const binary = process.platform === 'win32' && !process.env.CLANKER_LIVE_SSH ? null : findClankerd();
// Each scene has its own two computers, so they run side by side.
const scenes = [];
// SCENE=phone runs only the scenes with that word in the name.
const scene = (name, run) => {
  if (!name.includes(process.env.SCENE || '')) return;
  // Before the clean-up changes it: how things stood when it failed.
  scenes.push([name, async (t) => { try { await run(t); } catch (error) { t.diagnostic(`${name}: ${t.standing?.()}`); throw error; } }]);
};

async function chatOnServer(t) {
  const world = await remoteWorld(t, binary);
  const repo = world.repo();
  const session = path.join(world.dir, 'session');
  const recovery = new ChatRecovery(session, path.join(world.dir, 'recovery'));
  const store = new ChatStore(session, recovery);
  const manager = new ChatWindowManager(null, {
    chatStore: store, workspaceDir: repo, sessionDir: session, attachmentsDir: path.join(session, 'attachments'), remoteNodes: world.nodes,
    getModels: () => ({}), getPermissionMode: () => 'fullAccess', notifyHistory: () => {},
  });
  world.last.push(async () => {
    for (const run of manager.runs.values()) run.streamEngine.dispose();
    manager.dispose();
    store.flush();
    store.searchIndex.flushSync();
    await recovery.flush().catch(() => {});
  });
  const posts = [];
  const host = (run) => {
    const window = { panel: { webview: { postMessage: (message) => posts.push(message) } }, replays: 0, replay() { this.replays++; }, postTurnQueue() {}, selectModel() {}, webviewFiles: (f) => f, attach(next) { this.run = next; next.hosts.add(this); } };
    run.hosts.add(window);
    window.run = run;
    return window;
  };
  const chat = store.save({ ...store.create(), title: 'Try it', messages: [{ role: 'user', text: 'What is this?', at: '2026-12-01T10:00:00Z' }, { role: 'assistant', text: 'A test project.', agent: 'codex', at: '2026-12-01T10:00:01Z' }] });
  const window = host(manager.runFor(chat.id));
  const run = await manager.setChatPlace(chat.id, world.node.id);
  const notices = () => posts.filter((message) => message.type === 'notice').map((message) => message.text);
  t.standing = () => JSON.stringify({ link: run.link.state, online: run.online, listening: run.listening, starting: run.starting, pushing: Boolean(run.pushing), pulling: Boolean(run.pulling), again: Boolean(run.againTimer), turn: Boolean(run.turn), paused: run.queuePaused, queue: run.queue.length, sent: run.sent.size, opened: Boolean(run.chat.place?.opened), notices: notices() });
  return { world, repo, store, manager, run, window, posts, notices, idle: (r = run) => until(() => !r.turn && !r.starting && !r.pulling, 'the turn to end') };
}
const { MODEL_CATALOG } = require('../lib/model-catalog.ts');
const claude = () => MODEL_CATALOG.find((model) => model.agent === 'claude').id;
const codex = () => MODEL_CATALOG.find((model) => model.agent === 'codex').id;

scene('a chat moves to another computer, works there and brings its changes home', async (t) => {
  const { world, repo, manager, run, window, posts, notices, idle } = await chatOnServer(t);
  assert.equal(window.run, run, 'the window shows the moved chat');
  fs.writeFileSync(path.join(repo, 'test.env'), 'KEY=0\n');
  const git = (...args) => require('node:child_process').execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
  git('add', '-f', 'test.env');
  git('commit', '-qm', 'a secret by mistake');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\nnot committed\n');
  fs.writeFileSync(path.join(repo, '.env'), 'KEY=1\n');
  await run.startTurn({ text: 'make the thing', modelId: claude(), clientTurnId: 'c1' }, { origin: window });
  await idle();
  assert.deepEqual(roles(run.chat), ['user', 'assistant', 'user', 'assistant', 'tool']);
  const reply = run.chat.messages[3];
  assert.equal(reply.text, 'Grüße 🚀 first. \n\nSecond.');
  assert.equal(run.chat.messages[4].offset, 'Grüße 🚀 first. '.length);
  assert.equal(run.chat.messages[4].event.output, 'thing made');
  assert.equal(reply.inProgress, undefined);
  assert.match(world.read('input.log'), /A test project\./, 'the agent there knows what was said here');
  assert.ok(notices().some((text) => /^Not sent .*: \.env\.$/.test(text)), notices().join('\n'));
  assert.ok(notices().some((text) => /^Sent .*part of the repository.*: test\.env\./.test(text)), notices().join('\n'));
  assert.ok(posts.some((message) => message.type === 'delta') && posts.some((message) => message.type === 'turn_complete'));

  await until(() => run.chat.place.result, 'the result');
  assert.deepEqual(run.chat.place.result.files.map((file) => file.path), ['agent.txt']);
  assert.equal(fs.existsSync(path.join(repo, 'agent.txt')), false, 'nothing changes here by itself');
  assert.equal((await run.applyResult()).applied, true);
  assert.equal(fs.readFileSync(path.join(repo, 'agent.txt'), 'utf8'), 'made by the agent\n');
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'one\nnot committed\n');
  assert.equal((await run.undoApplied()).applied, true);
  assert.equal(fs.existsSync(path.join(repo, 'agent.txt')), false);

  const back = await manager.setChatPlace(run.chat.id, null);
  assert.equal(back.chat.place, undefined);
  assert.equal(window.run, back);
  assert.equal(fs.existsSync(path.join(repo, 'agent.txt')), true, 'coming home brings the changes along');
});

scene('typing stages project files once and Send rechecks the final edits', async (t) => {
  const { world, repo, run, window, idle } = await chatOnServer(t);
  await run.startTurn({ text: 'make the thing', modelId: claude() }, { origin: window });
  await idle();
  const host = Object.assign(Object.create(ChatWindowHost.prototype), { run, deps: run.deps, panel: window.panel });
  const file = path.join(repo, 'edit.txt');
  const remote = path.join(run.place.cwd, 'edit.txt');
  const stages = [];
  const call = world.nodes.call.bind(world.nodes);
  world.nodes.call = async (method, params) => {
    if (method === 'clanker/nodes.stageCode') stages.push(params);
    return call(method, params);
  };
  const type = (text) => host.handleMessage({ type: 'saveDraft', chatId: run.chat.id, text, userInput: Boolean(text) });
  fs.writeFileSync(file, 'draft');
  run.chat.private = true;
  await type('private');
  assert.equal(run.stageTimer, null);
  delete run.chat.private;
  await type('cancel');
  await type('');
  assert.equal(run.stageTimer, null);
  await type('first');
  await type('second');
  await until(() => stages.length && !run.staging, 'the background transfer');
  assert.deepEqual(stages, [run.codeParams()]);
  assert.equal(fs.existsSync(remote), false);
  await run.sendCode();
  assert.equal(run.seenCode.bytes, 0);
  assert.equal(fs.readFileSync(remote, 'utf8'), 'draft');
  fs.writeFileSync(file, 'final');
  await run.sendCode();
  assert.equal(fs.readFileSync(remote, 'utf8'), 'final');
});

scene('project files travel both ways without applying code', async (t) => {
  const { world, repo, run, window, posts, idle } = await chatOnServer(t);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'out/\n');
  fs.mkdirSync(path.join(repo, 'out'));
  const image = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(4 * 1024 * 1024, 17)]);
  fs.writeFileSync(path.join(repo, 'out', 'original image.png'), image);
  fs.mkdirSync(path.join(repo, 'tmp'));
  fs.writeFileSync(path.join(repo, 'tmp', 'frame.jpg'), 'scratch frame');
  await run.startTurn({ text: 'please-wait', modelId: claude() }, { origin: window });
  await until(() => world.read('input.log').includes('please-wait') && run.turnId, 'the remote agent');
  const pull = (name) => require('node:util').promisify(require('node:child_process').execFile)(
    binary, ['pull-file', run.chat.id, run.turnId, name, require('node:os').hostname()],
    { env: { ...process.env, CLANKER_HUB_HOME: path.join(world.home, '.clanker', 'hub') }, timeout: 15000 });
  try {
    assert.match(world.read('input.log'), /pull-file/);
    const { stdout } = await pull('out/original image.png');
    const copy = JSON.parse(stdout).path;
    assert.deepEqual(fs.readFileSync(copy), image);
    assert.equal(fs.existsSync(path.join(run.place.cwd, 'tmp', 'frame.jpg')), false);
    const frame = JSON.parse((await pull('tmp/frame.jpg')).stdout).path;
    assert.equal(fs.readFileSync(frame, 'utf8'), 'scratch frame');
    await assert.rejects(pull('../outside.png'), /relative/);
    await assert.rejects(pull('.env'), /relative/);
    fs.writeFileSync(path.join(repo, 'out', 'db.sqlite'), 'private');
    await assert.rejects(pull('out/db.sqlite'), /No connected editor/);
    const remote = path.join(run.place.cwd, 'out', 'inspector.png');
    fs.mkdirSync(path.dirname(remote), { recursive: true });
    fs.writeFileSync(remote, image);
    const host = Object.assign(Object.create(ChatWindowHost.prototype), { run, deps: run.deps, panel: window.panel, watchDocumentPreview() {} });
    for (const ref of [remote, 'out/inspector.png', copy]) {
      await host.previewFile(ref, 'preview');
      const result = posts.findLast(m => m.type === 'filePreview');
      assert.equal(result.error, undefined);
      assert.equal(result.kind, 'image');
      assert.deepEqual(fs.readFileSync(result.path), image);
      assert.ok(result.path.startsWith(run.deps.attachmentsDir));
    }
    assert.equal(fs.existsSync(path.join(repo, 'out', 'inspector.png')), false);
    await assert.rejects(run.link.call('clanker/code.readFile', { chatId: run.chat.id, path: '../outside.png' }));
    fs.symlinkSync(path.join(repo, 'a.txt'), path.join(run.place.cwd, 'out', 'link.png'));
    await assert.rejects(run.link.call('clanker/code.readFile', { chatId: run.chat.id, path: 'out/link.png' }));
  } finally { world.go(); }
  await idle();
  await assert.rejects(run.link.call('clanker/hub.requestFile', { chatId: run.chat.id, path: 'a.txt', turnId: 'stale' }), /active owner/);
});

scene('changes that cannot be fetched keep the chat where it is', async (t) => {
  const { repo, manager, run, idle, window } = await chatOnServer(t);
  await run.startTurn({ text: 'make the thing', modelId: claude(), clientTurnId: 'c1' }, { origin: window });
  await idle();
  run.enqueue({ id: 'q1', text: 'waits for me', modelId: claude(), queued: true, editing: true });
  await until(() => run.hubQueue.order.join() === 'q1' && !run.pushing, 'the queue to arrive there');
  const { link } = run;
  const there = async () => (await link.call('clanker/hub.chat', { chatId: run.chat.id })).chat;
  const fetchResult = run.fetchResult;
  run.fetchResult = async () => { throw new Error('No space left on device'); };
  await assert.rejects(manager.setChatPlace(run.chat.id, null), (error) => error.code === 'NOT_BROUGHT' && /No space left/.test(error.message));
  assert.ok(run.chat.place, 'it stays there');
  const kept = await there();
  assert.deepEqual([kept.queue.map((item) => item.id), Boolean(kept.queuePaused), kept.movedTo], [['q1'], false, undefined], 'its waiting message too');

  // The line drops at the same moment: they go on with the next connection.
  const { call } = link;
  run.fetchResult = async () => { link.call = async () => { throw Object.assign(new Error('Gone.'), { code: 'NODE_UNREACHABLE' }); }; throw new Error('Gone.'); };
  await assert.rejects(manager.setChatPlace(run.chat.id, null), /Gone/);
  link.call = call;
  assert.equal((await there()).queuePaused, true);
  await run.pull();
  assert.deepEqual([Boolean((await there()).queuePaused), run.queuePaused, run.chat.place.leaving], [false, false, undefined]);
  run.fetchResult = fetchResult;

  // The same change is here already, so there is nothing to undo.
  fs.writeFileSync(path.join(repo, 'agent.txt'), 'made by the agent\n');
  assert.equal((await run.applyResult()).applied, true);
  assert.equal(run.chat.place.applied.same, true);
  const home = await manager.setChatPlace(run.chat.id, null);
  assert.equal(home.chat.place, undefined);
  assert.deepEqual([home.queue.map((turn) => turn.id), home.queuePaused], [['q1'], false]);
  const left = await there();
  assert.deepEqual([left.queue || [], left.archived], [[], true]);
  assert.ok(left.movedTo, 'a phone starts nothing in it any more');
});

scene('leaving takes every waiting message along, also from a computer that is away', async (t) => {
  const { world, manager, run, idle, window } = await chatOnServer(t);
  const told = [];
  const cleanup = new HubCleanup({ nodes: world.nodes, file: path.join(world.dir, 'session', 'deleted.json'), tell: (text) => told.push(text) });
  cleanup.waitMs = 50;
  Object.assign(manager.deps, { hubCleanup: cleanup });
  await run.startTurn({ text: 'make the thing', modelId: claude(), clientTurnId: 'c1' }, { origin: window });
  await idle();
  const { link } = run;
  const chatId = run.chat.id;
  const phone = (id, more = {}) => link.call('clanker/hub.send', { chatId, id, text: `from the phone ${id}`, agent: 'claude', queue: true, hold: true, ...more });
  // One arrives after the last look at the queue there.
  const takeHome = run.takeHome;
  run.takeHome = async (options) => { await takeHome.call(run, options); run.adoptQueue = () => false; await phone('p1', { fromOthers: true, from: 'Sam' }); };
  const home = await manager.setChatPlace(chatId, null);
  assert.deepEqual(home.queue.map((turn) => [turn.id, turn.from, turn.fromOthers, turn.pauseBefore]), [['p1', 'Sam', true, true]], 'what somebody else wrote waits to be read');
  const there = async () => (await link.call('clanker/hub.chat', { chatId })).chat;
  assert.deepEqual((await there()).queue, []);

  // Back there, and then away without a connection.
  home.queue = [];
  const again = await manager.setChatPlace(chatId, world.node.id);
  await until(() => again.online, 'the connection');
  await again.startTurn({ text: 'make the thing', modelId: claude(), clientTurnId: 'c2' }, { origin: window });
  await idle(again);
  assert.equal((await there()).movedTo, undefined);
  again.enqueue({ id: 'q1', text: 'comes along', modelId: claude(), queued: true, editing: true });
  await until(() => again.hubQueue.order.join() === 'q1' && !again.pushing, 'the queue to arrive there');
  world.cut({ down: true });
  await until(() => !again.online, 'the loss');
  const gone = await manager.setChatPlace(chatId, null, { withoutChanges: true });
  assert.deepEqual(gone.queue.map((turn) => turn.id), ['q1']);
  world.up();
  await link.retryNow();
  await until(async () => (await there().catch(() => ({}))).movedTo, 'the other computer to hear of it');
  assert.deepEqual([(await there()).queue, cleanup.moves(), told], [[], {}, []]);
});

scene('an answer that is lost while a chat moves costs no message', async (t) => {
  const { world, manager, run, idle, window, notices } = await chatOnServer(t);
  await run.startTurn({ text: 'make the thing', modelId: claude(), clientTurnId: 'c1' }, { origin: window });
  await idle();
  const { link } = run;
  const chatId = run.chat.id;
  const there = async () => (await link.call('clanker/hub.chat', { chatId })).chat;
  run.enqueue({ id: 'q1', text: 'from here', modelId: claude(), queued: true, editing: true });
  await until(() => run.hubQueue.order.join() === 'q1' && !run.pushing, 'the queue to arrive there');
  const files = path.join(world.home, '.clanker/hub/attachments', chatId);
  fs.mkdirSync(files, { recursive: true });
  fs.writeFileSync(path.join(files, 'photo.png'), 'x');
  await link.call('clanker/hub.send', { chatId, id: 'p1', text: 'look at this', agent: 'claude', queue: true, hold: true, attachments: [path.join(files, 'photo.png')] });
  await until(() => run.queue.length === 2, 'the message of the phone');

  const { call } = link;
  // An edit that is refused there is not taken for one that arrived.
  link.call = async (method, params, ...more) => {
    if (params?.put) throw Object.assign(new Error('Refused.'), { code: 'HUB_RULES' });
    return call.call(link, method, params, ...more);
  };
  run.editQueuedTurn({ turn: { id: 'q1', text: 'edited', modelId: claude(), attachments: [] }, editing: true });
  await until(() => notices().some((text) => text.includes('Refused.')) && !run.pushing, 'the refusal');
  link.call = call;
  run.pauseQueue(false);
  await until(async () => (await there()).queue.find((item) => item.id === 'q1')?.text === 'edited', 'the edit to arrive after all');

  // It breaks when the chat leaves, and once more while it is brought back.
  let handed = [];
  let broken = 0;
  link.call = async (method, params, ...more) => {
    if (params?.movedTo === '' && !broken++) throw Object.assign(new Error('Once more.'), { code: 'NODE_UNREACHABLE' });
    const answer = await call.call(link, method, params, ...more);
    if (params?.movedTo) handed = answer.left.map((item) => item.id);
    if (params?.movedTo) throw Object.assign(new Error('The line broke.'), { code: 'NODE_UNREACHABLE' });
    return answer;
  };
  await assert.rejects(manager.setChatPlace(chatId, null), /The line broke/);
  await until(async () => { await run.pull(); return broken >= 1; }, 'the second loss');
  assert.deepEqual(run.queue.map((turn) => turn.id), ['q1', 'p1'], 'they are still shown');
  await run.pull();
  link.call = call;
  assert.deepEqual(handed, ['q1', 'p1'], 'over there it had left');
  await run.pull();
  await until(async () => !(await there()).movedTo, 'the chat to be there again');
  await run.pull();
  assert.deepEqual([run.queue.map((turn) => turn.id), (await there()).queue.map((item) => item.id)], [['q1', 'p1'], ['q1', 'p1']]);

  assert.equal(Boolean((await there()).queuePaused), false, 'and they go on there');

  // The receipt is for the computer it left, also when it gets lost.
  const moved = [];
  for (const deps of [manager.deps, run.deps]) Object.assign(deps, { hubCleanup: { moved: (...args) => moved.push(args), cameBack() {} } });
  link.call = async (method, params, ...more) => {
    if (params?.took) throw new Error('Gone.');
    return call.call(link, method, params, ...more);
  };
  const home = await manager.setChatPlace(chatId, null);
  await until(() => moved.length, 'the lost receipt');
  assert.deepEqual([moved[0][0], moved[0][1], moved[0][3]], [world.node.id, chatId, ['q1', 'p1']]);
  link.call = call;
  await link.call('clanker/hub.update', { chatId, took: ['q1', 'p1'] });
  assert.deepEqual(home.queue.map((turn) => [turn.id, Boolean(turn.pauseBefore)]), [['q1', false], ['p1', true]], 'the file is not here, so its message waits');
  assert.ok(notices().some((text) => /^Files sent from a phone stayed on /.test(text)), notices().join('\n'));
  await until(async () => !(await there()).left, 'the other computer to let go of them');
});

scene('a chat that comes back brings along what was said meanwhile, and a pause stays a pause', async (t) => {
  const { world, manager, run, idle, window } = await chatOnServer(t);
  await run.startTurn({ text: 'make the thing', modelId: claude(), clientTurnId: 'c1' }, { origin: window });
  await idle();
  const { link } = run;
  const chatId = run.chat.id;
  const there = async () => (await link.call('clanker/hub.chat', { chatId })).chat;
  const home = await manager.setChatPlace(chatId, null);
  home.chat.messages.push({ role: 'user', text: 'Call it Pelikan.', at: '2026-12-02T10:00:00Z' }, { role: 'assistant', text: 'Noted: Pelikan.', agent: 'codex', at: '2026-12-02T10:00:01Z' });
  home.queuePaused = true;
  home.queue = [{ id: 'q1', text: 'not yet', modelId: claude(), queued: true }];
  home.save();
  const { call } = link, asked = [];
  link.call = (method, ...more) => { asked.push(method); return call.call(link, method, ...more); };
  const back = await manager.setChatPlace(chatId, world.node.id);
  await until(() => back.chat.place.opened, 'it to be open there');
  link.call = call;
  assert.ok(!asked.slice(0, asked.indexOf('clanker/hub.open')).includes('clanker/hub.chat'), 'an answer from before must not count after');
  await until(async () => (await there()).queue?.length === 1 && !back.pushing && !back.pulling, 'the waiting message to arrive');
  assert.deepEqual([(await there()).queuePaused, back.queuePaused, world.read('input.log').includes('not yet')], [true, true, false]);
  assert.ok((await there()).messages.some((message) => message.text === 'Noted: Pelikan.'));
  await back.startTurn({ text: 'What is its name?', modelId: claude() }, { origin: window });
  await until(() => world.read('input.log').includes('What is its name?'), 'the turn there');
  assert.match(world.read('input.log'), /Noted: Pelikan\./, 'the agent there knows it');
});

scene('messages that arrive after a chat has left wait where it went', async (t) => {
  const { manager, run } = await chatOnServer(t);
  const chatId = manager.deps.chatStore.save({ ...manager.deps.chatStore.create(), title: 'At home' }).id;
  const calls = [];
  let running = 1, asks = 0, otherWindowBusy = true;
  const link = { call: async (_method, params) => {
    calls.push(params);
    if (!params.movedTo) return {};
    if (running-- > 0) throw Object.assign(new Error('A turn is running.'), { code: 'CHAT_RUNNING' });
    return { left: [{ id: 'q1', text: 'came along' }, { id: 'p1', text: 'from the phone', from: 'Sam', fromOthers: true }] };
  } };
  const nodes = { on() {}, get: () => ({ label: 'Home server' }), link: () => link };
  const cleanup = new HubCleanup({ nodes, file: path.join(manager.deps.sessionDir || manager.deps.workspaceDir, 'moves.json'), arrived: (...items) => (otherWindowBusy ? (asks++, 'later') : manager.takeWaiting(...items)) });
  cleanup.againMs = 20;
  cleanup.moved('n', chatId, 'laptop', ['q1']);
  await cleanup.tellMoved('n', chatId);
  assert.ok(cleanup.moves().n, 'asked again as long as something runs there');
  await until(() => asks >= 1, 'the end of the turn there');
  assert.ok(cleanup.moves().n && !calls.some((params) => params.took), 'kept there until this window may add them');
  otherWindowBusy = false;
  await until(() => !cleanup.moves().n, 'the other window to be done');
  assert.deepEqual(calls[0], { chatId, remove: ['q1'], paused: true }, 'nothing starts after the running turn');
  assert.deepEqual(calls.at(-1), { chatId, took: ['q1', 'p1'] });
  const home = manager.runFor(chatId);
  assert.deepEqual(home.queue.map((turn) => [turn.id, turn.from, turn.fromOthers, turn.pauseBefore]), [['p1', 'Sam', true, true]]);
  assert.equal(manager.takeWaiting('no-such-chat', [{ id: 'x', text: 'x' }], 'x'), false);
  assert.ok(run);
});

scene('a computer that is not what it seems cannot steer the editor', async (t) => {
  const { manager, run, posts, notices, idle, window } = await chatOnServer(t);
  await run.startTurn({ text: 'make the thing', modelId: claude(), clientTurnId: 'c1' }, { origin: window });
  await idle();
  posts.length = 0;
  for (const event of [
    { type: 'restoreScheduledDraft', sendNow: true, text: 'send this', modelId: 'auto' }, { type: 'openSettings', updateAll: true },
    { type: 'acpAgents', providers: [{ id: 'x', icon: '<img>' }] }, { type: 'livePreview', url: 'http://127.0.0.1:1' }, { type: 'session', agent: 'claude', sessionId: 'x' },
  ]) run.handleStreamEvent(event);
  assert.deepEqual(posts, []);
  run.handleStreamEvent({ type: 'upstream_error', kind: 'verify', agent: 'gemini', url: 'https://example.com/login', detail: 'Overloaded', retries: 1 });
  run.handleStreamEvent({ type: 'notice', kind: 'side_answer', text: 'Only words' });
  assert.deepEqual(posts[0], { type: 'upstream_error', agent: 'gemini', detail: 'Overloaded', retries: 1, autoRetry: null });
  assert.deepEqual(notices(), ['Only words']);

  // Words from Slack do not become the title of a chat that leaves before anything was sent.
  const other = manager.runFor(manager.deps.chatStore.save({ ...manager.deps.chatStore.create(), title: 'From somebody', messages: [], place: { nodeId: run.chat.place.nodeId, label: 'x', opened: false, borrowedTitle: true, code: false } }).id);
  const home = await manager.setChatPlace(other.chat.id, null, { withoutChanges: true });
  assert.equal(home.chat.title, undefined);
});

scene('the line breaks during a turn and the queue goes on without this computer', async (t) => {
  const { world, manager, run, store, idle, posts } = await chatOnServer(t);
  const model = claude();
  await run.startTurn({ text: 'please-wait', modelId: model });
  await until(() => run.chat.messages.some((entry) => entry.role === 'tool'), 'the first step');
  run.enqueue({ id: 'q1', text: 'and then this', modelId: model, queued: true });
  await until(() => run.sent.has('q1') && !run.pushing, 'the queue to arrive there');

  world.cut({ down: true });
  await until(() => !run.online, 'the loss to be noticed');
  assert.ok(run.turn, 'the turn still counts as running');
  world.go();
  await until(() => world.read('input.log').includes('and then this'), 'the second turn there');
  world.up();
  await run.link.retryNow();
  await until(() => run.chat.messages.filter((entry) => entry.role === 'assistant').length === 3 && !run.turn, 'both replies');
  await idle();
  const said = run.chat.messages.filter((entry) => entry.role !== 'tool').map((entry) => entry.text);
  assert.deepEqual(said.slice(2), ['please-wait', 'Grüße 🚀 first. \n\nSecond.', 'and then this', 'Grüße 🚀 first. \n\nSecond.']);
  assert.equal(run.queue.length, 0);
  assert.ok(posts.some((message) => message.type === 'turn_complete'));

  // The editor restarts in the middle of a turn.
  await run.startTurn({ text: 'please-wait again', modelId: model });
  await until(() => run.activeAssistantMessage?.text, 'its first words');
  run.save();
  run.streamEngine.dispose();
  manager.runs.delete(run.chat.id);
  assert.ok(store.list().find((chat) => chat.id === run.chat.id).recoveryPending);
  const again = manager.runFor(run.chat.id);
  assert.ok(again.turn, 'it is shown as running right away');
  assert.equal(again.queue.length, 0, 'no "continue" is sent: nothing was interrupted');
  await until(() => again.listening, 'the connection');
  world.go();
  await idle(again);
  assert.equal(again.chat.messages.filter((entry) => entry.role === 'assistant').at(-1).text, 'Grüße 🚀 first. \n\nSecond.');
});

scene('a message waits while the other computer is away, and goes out once', async (t) => {
  const { world, run, notices, idle } = await chatOnServer(t);
  world.cut({ down: true });
  await until(() => run.link.state === 'offline', 'the loss');
  assert.equal(await run.startTurn({ text: 'later please', modelId: claude() }), false);
  assert.equal(run.queue.length, 1);
  assert.match(notices().at(-1), /cannot be reached/);
  world.up();
  await run.link.retryNow();
  await until(() => run.chat.messages.some((entry) => entry.role === 'assistant' && /Second/.test(entry.text)), 'the answer');
  await idle();
  assert.equal(run.queue.length, 0);
  assert.equal(world.read('input.log').match(/later please/g).length, 1);
});

scene('a message goes out although only the line for the files broke', async (t) => {
  const { world, run, idle } = await chatOnServer(t);
  const { nodes } = world;
  const call = nodes.call;
  let broken = 3;
  nodes.call = function (method, params) {
    if (method === 'clanker/nodes.sendCode' && broken-- > 0) return Promise.reject(Object.assign(new Error('hub does not answer.'), { code: 'NODE_UNREACHABLE' }));
    return call.call(this, method, params);
  };
  assert.equal(await run.startTurn({ text: 'later please', modelId: claude() }), false);
  assert.equal(run.link.state, 'online');
  await until(() => run.chat.messages.some((entry) => entry.role === 'assistant' && /Second/.test(entry.text)), 'the answer');
  await idle();
  assert.equal(run.queue.length, 0);
  assert.equal(world.read('input.log').match(/later please/g).length, 1);

  // Back again, but the computer there is too busy at first to let the chat listen or read.
  const { link } = run;
  const ask = link.call;
  const busy = new Set(['clankerd/attach_session', 'clanker/hub.chat']);
  link.call = function (method, ...rest) {
    if (busy.delete(method)) return Promise.reject(Object.assign(new Error('busy'), { code: 'SERVICE_BUSY' }));
    return ask.call(this, method, ...rest);
  };
  world.cut();
  await until(() => !run.online, 'the loss');
  await until(() => run.listening && !busy.size && !run.againTimer, 'the chat to listen again');
  await run.startTurn({ text: 'and now', modelId: claude() });
  await idle();
  assert.equal(run.chat.messages.filter((entry) => entry.role === 'assistant').length, 3);
});

scene('the queue stops at a spent limit instead of knocking again', async (t) => {
  const { world, run, idle } = await chatOnServer(t);
  const model = claude();
  await run.startTurn({ text: 'please-wait hit-limit', modelId: model });
  run.enqueue({ id: 'q1', text: 'one more', modelId: model, queued: true });
  run.enqueue({ id: 'q2', text: 'and one more', modelId: model, queued: true });
  await until(() => run.sent.size === 2 && !run.pushing, 'the queue to arrive there');
  run.editQueuedTurn({ turn: { id: 'q1', text: 'changed words', modelId: model } });
  run.removeQueuedTurn('q2');
  await until(() => run.hubQueue.order.join() === 'q1' && !run.pushing, 'the changes to arrive there');
  world.go();
  await idle();
  await until(() => run.queuePaused, 'the pause');
  assert.equal(run.queue.length, 1);
  assert.doesNotMatch(world.read('input.log'), /one more|changed words/);
  run.pauseQueue(false);
  await until(() => world.read('input.log').includes('changed words'), 'the resumed queue');
  await idle();
});

scene('remote usage limit schedules continue on the hub and dispatches it after reset', async (t) => {
  const { SchedulerQueue } = require('../lib/scheduler-queue.ts');
  const { world, repo, run, idle } = await chatOnServer(t);
  const scheduler = new SchedulerQueue({ workspaceDir: repo, sessionDir: path.join(world.dir, 'session') });
  t.after(() => scheduler.dispose());
  run.deps.schedulerQueue = scheduler;
  const model = claude();
  const startedAt = Date.now();
  await run.startTurn({ text: 'hit-limit-soon', modelId: model });
  await until(() => run.chat.messages.some((m) => m.role === 'user' && m.text === 'continue'), 'hub auto-continue user message', 15_000);
  assert.ok(Date.now() - startedAt >= 800, 'hub waited until reset before dispatching continue');
  await until(() => {
    const idx = run.chat.messages.findIndex((m) => m.role === 'user' && m.text === 'continue');
    return idx >= 0 && run.chat.messages.slice(idx + 1).some((m) => m.role === 'assistant' && !m.inProgress && m.text.includes('Second.'));
  }, 'hub auto-continue reply to complete', 15_000);
  await idle();
  assert.match(world.read('input.log'), /"continue/);
});

scene('verified AI auto-merge retries a bad seal, rejects failed verification, and applies cleanly with undo', async (t) => {
  const { resolveRemoteMerge, parseMergeReplacements, buildMergePrompt } = require('../lib/remote-merge.ts');
  const { repo, run, idle } = await chatOnServer(t);
  await run.startTurn({ text: 'make the thing', modelId: claude() });
  await idle();
  // Create conflicting edits on hub vs local
  fs.writeFileSync(path.join(run.place.cwd, 'a.txt'), 'server version\n');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'local version\n');
  const fetched = await run.fetchResult();
  assert.ok(fetched.result?.commit);

  // 1) Failed verification leaves active file untouched
  await assert.rejects(
    resolveRemoteMerge({
      remoteNodes: run.deps.remoteNodes,
      codeParams: run.codeParams(),
      resultCommit: fetched.result.commit,
      resolveHunks: async () => ['merged both'],
      verify: async () => { throw new Error('typecheck failed'); },
    }),
    /typecheck failed/,
  );
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'local version\n');

  // 2) First seal attempt fails with a conflict marker; ticket stays alive for attempt 2 and applies cleanly
  let attempts = 0;
  run.deps.resolveMergeOverride = async (r, commit) => resolveRemoteMerge({
    remoteNodes: r.deps.remoteNodes,
    codeParams: r.codeParams(),
    resultCommit: commit,
    resolveHunks: async (hunks, { previousError }) => {
      attempts++;
      assert.match(buildMergePrompt(hunks, previousError), /a\.txt/);
      if (attempts === 1) return ['<<<<<<< leftover marker'];
      assert.match(previousError, /conflict markers/i);
      return parseMergeReplacements('```json\n{"replacements":["local + server merged"]}\n```', hunks.length);
    },
    verify: async (dir) => {
      assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'local + server merged\n');
    },
  });
  const done = await run.applyResult();
  assert.equal(done.applied, true);
  assert.equal(done.autoMerged, true);
  assert.equal(attempts, 2);
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'local + server merged\n');
  const undone = await run.undoApplied();
  assert.equal(undone.applied, true);
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'local version\n');
});

test('remote fallback auto-continue schedules at Codex wall-clock reset without touching local quotas', async (t) => {
  const { SchedulerQueue } = require('../lib/scheduler-queue.ts');
  const { SchedulerWatchdog } = require('../extension.ts');
  const { makeRemoteChatRun } = require('../lib/remote-chat-run.ts');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'clanker-remote-auto-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const scheduler = new SchedulerQueue({ workspaceDir: dir, sessionDir: dir });
  t.after(() => scheduler.dispose());
  await scheduler.load();

  class FakeBase {
    chat: any; deps: any; queue: any[] = []; queueOrder: string[] = []; queuePaused = false;
    schedulingReset = 0; startVersion = 0; disposed = false; hosts = new Set(); pending = new Map();
    runningTools = new Map(); activeAssistantMessage: any = null; activeThought: any = null;
    turn: any = null; turnAgent: any = null; turnModelId: any = null; streamEngine = { dispose() {} };
    constructor(chat: any, deps: any) { this.chat = chat; this.deps = deps; }
    post() {}
    postEvent() {}
    save() {}
    flushDelta() {}
    queueChanged() {}
    handleStreamEvent(e: any) { if (e.type === 'delta' && this.activeAssistantMessage) this.activeAssistantMessage.text += e.text; }
  }
  const RemoteRun = makeRemoteChatRun(FakeBase, {
    workspaceTrusted: () => true,
    autoContinueOnLimit: () => true,
    isFromOthers: () => false,
    chatModelFor: () => ({ id: 'codex-gpt-5-3-high', agent: 'codex' }),
    modelOption: (id: string) => ({ id, agent: 'codex' }),
    defaultModel: () => ({ id: 'codex-gpt-5-3-high', agent: 'codex' }),
    favoriteAgents: () => ['codex'],
    promptFor: (_r: any, text: string) => text,
    permissionFor: () => 'fullAccess',
    promptAllowed: async () => ({ blocked: false }),
    attachments: () => [],
    agentName: () => 'Codex',
    lastText: (r: any) => r.text,
    taskState: () => null,
    startClaudeSession: async () => '',
    geminiProject: () => '',
    startGemini: async () => {},
    allowPublic: async () => false,
    finishThought: () => null,
    log: { warn() {} },
  });
  const chat = { id: 'c-remote', projectId: 'p1', place: { nodeId: 'unraid', label: 'Unraid', opened: true }, messages: [] as any[] };
  const link = { client: { welcome: { hub: {} } }, watch() {}, unwatch() {}, call: async () => ({}) };
  const run = new RemoteRun(chat, { workspaceDir: dir, schedulerQueue: scheduler, remoteNodes: { link: () => link, get: () => ({ id: 'unraid', label: 'Unraid' }) }, chatStore: { checkpoint() {} } });
  const futureTime = new Date(Date.now() + 2 * 3600_000);
  const hh12 = ((futureTime.getHours() + 11) % 12) + 1;
  const mm = String(futureTime.getMinutes()).padStart(2, '0');
  const ampm = futureTime.getHours() >= 12 ? 'PM' : 'AM';
  run.openTurn('t-codex', { agent: 'codex', modelId: 'codex-gpt-5-3-high', modelLabel: 'Codex' });
  run.handleStreamEvent({ type: 'error', agent: 'codex', message: `You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at ${hh12}:${mm} ${ampm}.` });
  run.turnEnded({ type: 'turn_complete', agent: 'codex' });
  await until(async () => (await scheduler.getQueue()).length === 1, 'remote continue task to be scheduled', 5000);
  const [task] = await scheduler.getQueue();
  assert.equal(task.prompt, 'continue');
  assert.equal(task.model, 'codex');
  assert.equal(task.dispatchTrigger, 'quota-reset');
  assert.equal(task.fromLimit, true);
  assert.ok(Date.parse(task.notBefore) > Date.now() + 3600_000, `expected future reset time, got ${task.notBefore}`);

  // Watchdog must NOT release a remote chat's task early on local quota reset / account switch,
  // and MUST dispatch it when notBefore passes even if local codex is disabled/signed out.
  const resumed: any[] = [];
  const watchdog = new SchedulerWatchdog({
    queue: scheduler,
    workspaceDir: dir,
    getModels: () => ({}),
    isAgentEnabled: () => false, // local codex disabled
    authGate: { check: async () => true }, // local codex signed out
    getChatMeta: () => ({ held: false, projectId: 'p1', place: { nodeId: 'unraid', cloud: false }, turnQueue: {} }),
    getQueueState: () => ({ paused: false, turns: [], order: [] }),
    resumeInChat: (t: any) => { resumed.push(t); return true; },
  });
  t.after(() => watchdog.stop());
  await watchdog.releaseObservedResets();
  await watchdog.releaseOnAccountSwitch('codex', { codex: { remaining: 100 } });
  const stillWaiting = (await scheduler.getQueue())[0];
  assert.ok(Date.parse(stillWaiting.notBefore) > Date.now() + 3600_000, 'local quota must not release remote continue early');
  await scheduler.update(task.id, (item: any) => { item.notBefore = new Date(Date.now() - 1000).toISOString(); });
  await watchdog.tick();
  assert.equal(resumed.length, 1, 'remote continue dispatches once notBefore arrives even when local codex is disabled');
  assert.equal(resumed[0].id, task.id);
});

scene('a tool that does not start says so in the reply', async (t) => {
  const { run, idle } = await chatOnServer(t);
  await run.startTurn({ text: 'break-down', modelId: claude() });
  await idle();
  const reply = run.chat.messages.findLast((entry) => entry.role === 'assistant');
  assert.equal(reply.text, 'the tool broke');

  // What will never work is said at once, and the message does not wait for a better connection.
  const codex = require('../lib/model-catalog.ts').MODEL_CATALOG.find((model) => model.agent === 'codex').id;
  await assert.rejects(run.startTurn({ text: 'with codex', modelId: codex }), /Codex is not installed on Home server/);
  assert.equal(run.queue.length, 0);
  assert.equal(run.starting, false);
});

scene('Stop ends the turn over there and holds the queue', async (t) => {
  const { world, run, idle, notices } = await chatOnServer(t);
  const model = claude();
  await run.startTurn({ text: 'please-wait', modelId: model });
  await until(() => run.activeAssistantMessage?.text, 'its first words');
  run.enqueue({ id: 'q1', text: 'next', modelId: model, queued: true });
  await until(() => run.sent.has('q1') && !run.pushing, 'the queue to arrive there');
  run.stop();
  await idle();
  assert.equal(run.chat.messages.findLast((entry) => entry.role === 'assistant').interrupted, true);
  await until(() => run.hubQueue.paused && !run.pushing, 'the pause there');
  assert.equal(run.queue.length, 1);
  assert.doesNotMatch(world.read('input.log'), /"next"/);
  assert.deepEqual(notices(), []);
});

scene('the buttons above the composer: both versions, undo, look, and leaving a computer that is away', async (t) => {
  const { world, repo, manager, run, window, posts, notices, idle } = await chatOnServer(t);
  const { RemotePanel } = require('../lib/remote-panel.ts');
  const panel = new RemotePanel({ nodes: world.nodes, fetchDaemon: async () => '', openTerminal: () => {}, confirmRemove: async () => true });
  window.deps = { chatWindowManager: manager };
  const asked = [], shown = [];
  let answer;
  const tools = { panel, origin: async () => '', ask: async (text, detail, ...choices) => { asked.push(text); return answer === undefined ? undefined : choices.find((choice) => choice === answer); }, pick: async (list) => list[0], showDiff: async (...args) => { shown.push(args); }, openSettings: () => {} };
  const press = (message) => handlePlaceMessage(window, { chatId: run.chat.id, ...message }, tools);
  const mine = () => fs.readFileSync(path.join(repo, 'agent.txt'), 'utf8');

  await until(() => run.online, 'the connection');
  await press({ type: 'placeMenu' });
  const menu = posts.findLast((message) => message.type === 'placePopover');
  assert.deepEqual([menu.current.label, menu.nodes.map((node) => [node.label, node.state])], ['Home server', [['Home server', 'online']]]);
  assert.equal(menu.cloud.off, true, 'a project that is not on GitHub is told why it cannot go to the cloud');

  await run.startTurn({ text: 'make the thing', modelId: claude() }, { origin: window });
  await idle();
  await until(() => run.chat.place.result, 'the result');
  await press({ type: 'placeAction', action: 'show' });
  assert.deepEqual([shown[0][0], shown[0][3].path, shown[0][3].status], [repo, 'agent.txt', 'added']);

  fs.writeFileSync(path.join(repo, 'agent.txt'), 'my own words\n');
  await press({ type: 'placeAction', action: 'apply' });
  assert.match(asked.at(-1), /^One file was changed both here and on Home server/);
  assert.equal(mine(), 'my own words\n', 'closing the question changes nothing');
  answer = 'Bring both versions';
  await press({ type: 'placeAction', action: 'apply' });
  assert.match(mine(), /<<<<<<<[^]*my own words[^]*made by the agent/);
  assert.equal(window.run.placeMessage().place.result.applied, true);
  await press({ type: 'placeAction', action: 'undo' });
  assert.equal(mine(), 'my own words\n');

  // Going home asks the same question.
  answer = undefined;
  await press({ type: 'setPlace', nodeId: null });
  assert.equal(window.run, run, 'the chat stays when the question is closed');
  world.cut({ down: true });
  await until(() => !run.online, 'the loss');
  answer = 'Move anyway';
  await press({ type: 'setPlace', nodeId: null });
  assert.match(asked.at(-1), /cannot be reached/);
  assert.equal(window.run.chat.place, undefined);
  assert.equal(mine(), 'my own words\n');
  assert.deepEqual(notices(), []);
  assert.equal(posts.findLast((message) => message.type === 'chatPlace').place, null);
  assert.equal(posts.findLast((message) => message.type === 'placeBusy')?.text, '', 'moving home clears placeBusy on the newly attached run');
});

scene('the same changes come here once, and later ones build on them', async (t) => {
  const { repo, run, window, idle } = await chatOnServer(t);
  const file = path.join(repo, 'agent.txt');
  const marks = () => (fs.readFileSync(file, 'utf8').match(/^<<<<<<< /gm) || []).length;
  await run.startTurn({ text: 'make the thing', modelId: claude() }, { origin: window });
  await idle();
  const there = path.join(run.chat.place.cwd, 'agent.txt');
  const again = async () => {
    const { commit } = (await run.fetchResult()).result;
    await new Promise((resolve) => setTimeout(resolve, 1100)); // commit ids change with the second
    assert.equal((await run.fetchResult()).result.commit, commit, 'the same content keeps its id');
  };
  await again();
  assert.equal((await run.applyResult({ autoMerge: false })).applied, true);

  // Nobody edited anything here, so what the agent changes next is no conflict.
  fs.writeFileSync(there, 'made by the agent, improved\n');
  assert.equal((await run.applyResult({ autoMerge: false })).applied, true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'made by the agent, improved\n');

  // Both versions, and then home with the same result: the marks are not doubled, and Undo stays.
  fs.writeFileSync(file, 'my own words\n');
  fs.writeFileSync(there, 'the agent once more\n');
  await run.fetchResult(); // the answer to a question is about the result it was asked for
  assert.equal((await run.applyResult({ marks: true, autoMerge: false })).applied, true);
  assert.equal(marks(), 1);
  assert.equal(await run.takeHome(), false);
  assert.equal(marks(), 1);
  assert.equal(run.chat.place.applied.same, undefined, 'Undo is still offered');

  // Something newer does not go on top of open marks.
  fs.writeFileSync(there, 'and again\n');
  await run.fetchResult();
  await assert.rejects(run.applyResult({ marks: true, autoMerge: false }), /agent\.txt still has conflict marks/);
  assert.equal(marks(), 1);
  assert.equal((await run.undoApplied()).applied, true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'my own words\n');
  assert.equal((await run.applyResult({ marks: true, autoMerge: false })).applied, true);
  assert.equal(marks(), 1);
});

scene('work from another branch comes into a folder of its own', async (t) => {
  const { execFileSync } = require('node:child_process');
  const { repo, manager, run, window, notices, idle } = await chatOnServer(t);
  const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const worktrees = path.join(path.dirname(repo), 'worktrees');
  process.env.CLANKER_WORKTREES = worktrees;
  t.after(() => { delete process.env.CLANKER_WORKTREES; });
  await run.startTurn({ text: 'make the thing', modelId: claude() }, { origin: window });
  await idle();
  const began = git(repo, 'rev-parse', 'HEAD');
  assert.equal((await run.fetchResult()).result.apart, undefined, 'the same commit');

  // Here the folder goes on to another line of work, which has the same file.
  const tree = git(repo, 'rev-parse', 'HEAD^{tree}');
  git(repo, 'checkout', '-q', '-b', 'other', git(repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit-tree', tree, '-m', 'another line'));
  fs.writeFileSync(path.join(repo, 'agent.txt'), 'my own words\n');
  const { result } = await run.fetchResult();
  assert.deepEqual([result.apart, result.head], [true, began]);
  let merges = 0;
  run.deps.resolveMergeOverride = async () => { merges++; throw new Error('no'); };
  const tried = await run.applyResult();
  assert.deepEqual([tried.applied, tried.apart, tried.conflicts, merges], [false, true, ['agent.txt'], 0]);
  await assert.rejects(manager.setChatPlace(run.chat.id, null), { code: 'CONFLICTS', apart: true });
  assert.ok((await run.applyResult({ here: true })).autoMergeError);
  assert.equal(merges, 1, 'this folder was chosen, so the merge is tried');

  const chatId = run.chat.id;
  const { ProjectRegistry } = require('../lib/projects.ts');
  const projects = new ProjectRegistry(path.join(path.dirname(repo), 'session'));
  run.chat.projectId = projects.add('App', repo).id;
  manager.deps.projects = projects;
  const next = await manager.setChatPlace(chatId, null, { worktree: true });
  const { worktree, place } = next.chat;
  assert.equal(place, undefined);
  assert.ok(worktree.path.startsWith(worktrees), worktree.path);
  assert.equal(next.deps.workspaceDir, worktree.path);
  assert.equal(git(worktree.path, 'rev-parse', 'HEAD'), began);
  assert.equal(git(worktree.path, 'status', '--porcelain'), '?? agent.txt');
  assert.equal(fs.readFileSync(path.join(worktree.path, 'agent.txt'), 'utf8').includes('made by the agent'), true);
  assert.equal(fs.readFileSync(path.join(repo, 'agent.txt'), 'utf8'), 'my own words\n', 'this folder stays as it was');
  assert.equal(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'other');
  assert.match(notices().at(-1), /is in its own folder on clanker\//);
});

scene('a guest reads one chat, suggests a message, and only the owner sends it', async (t) => {
  const { world, manager, run, window, posts, notices, idle } = await chatOnServer(t);
  const { RemotePanel } = require('../lib/remote-panel.ts');
  const panel = new RemotePanel({ nodes: world.nodes, fetchDaemon: async () => '', openTerminal: () => {}, confirmRemove: async () => true });
  window.deps = { chatWindowManager: manager };
  const told = [], listed = [], copied = [];
  let settings = 0, choose = (items) => items[0], press = 'Open Settings';
  const tools = {
    panel, ask: async () => undefined, pick: async () => null, showDiff: async () => {}, openSettings: () => { settings++; },
    choose: async (items) => { listed.push(items.map((item) => item.label)); return choose(items); }, input: async () => ' Sam ',
    tell: async (text, detail, ...choices) => { told.push(`${text}\n${detail}`); return choices.find((choice) => choice === press); }, copy: async (text) => { copied.push(text); },
  };
  const guests = () => handlePlaceMessage(window, { type: 'placeAction', chatId: run.chat.id, action: 'guests' }, tools);
  const web = (params) => run.link.call('clanker/hub.web', params);

  await run.startTurn({ text: 'make the thing', modelId: claude() }, { origin: window });
  await idle();
  await guests();
  assert.match(told[0], /Turn on “Phone and browser” for Home server/);
  assert.equal(settings, 1, 'the page is off until the owner turns it on');

  const { url } = await web({ action: 'set', enabled: true, reach: 'local', port: 0 });
  press = 'Copy link';
  await guests();
  assert.deepEqual(copied, [told[1].match(/http:\S+/)[0]]);
  assert.match(told[1], /Send this link to Sam/);
  assert.equal(panel.statusOf(world.node.id).phone.invite, null, 'a guest’s link does not show up as a code for the owner’s phone');

  let cookie = '';
  const page = async (at, body) => {
    const res = await fetch(url + at, body ? { method: 'POST', headers: { origin: url, 'x-clanker': '1', cookie }, body: JSON.stringify(body) } : { headers: { cookie } });
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0], body: await res.json().catch(() => null) };
  };
  ({ cookie } = await page('/api/pair', { code: copied[0].split('pair=')[1], name: 'Phone' }));
  const seen = await page(`/api/chats/${run.chat.id}`);
  assert.equal(seen.status, 200);
  assert.doesNotMatch(JSON.stringify(seen.body), /thing made|make thing/, 'no commands and no output');
  assert.equal((await page(`/api/chats/${run.chat.id}/send`, { id: 'x1', text: 'do it now' })).status, 403);
  assert.equal((await page(`/api/chats/${run.chat.id}/suggest`, { text: 'add a test' })).status, 200);

  await until(() => run.chat.suggestions?.length, 'the suggestion');
  const [suggestion] = run.placeMessage().place.suggestions;
  assert.deepEqual([suggestion.from, suggestion.text], ['Sam', 'add a test']);
  assert.doesNotMatch(world.read('input.log'), /add a test/, 'nothing runs before the owner says so');
  await handlePlaceMessage(window, { type: 'decideSuggestion', chatId: run.chat.id, id: suggestion.id, accept: true }, tools);
  await until(() => run.chat.messages.some((entry) => entry.role === 'user' && entry.text === 'add a test'), 'the message');
  await idle();
  assert.equal(run.chat.messages.findLast((entry) => entry.role === 'user').from, 'Sam');
  assert.equal(world.read('input.log').split('"add a test"').length, 2, 'sent once');
  assert.deepEqual(run.placeMessage().place.suggestions, []);

  choose = (items) => items.find((item) => item.act === 'remove');
  await guests();
  assert.deepEqual(listed.at(-1), ['Invite somebody…', 'Sam']);
  assert.match(notices().at(-1), /Sam no longer opens this chat/);
  assert.equal((await page(`/api/chats/${run.chat.id}`)).status, 401);
  assert.ok(posts.length);
});

const CLOUD_CODEX = `#!/bin/sh
case "$1" in --version) echo "codex-cli 0.180.0"; exit 0 ;; login) exit 0 ;; esac
printf '%s\n' "$*" >> "$HOME/codex.log"
input=$(cat)
echo '{"type":"thread.started","thread_id":"6b2f1b92-9454-83eb-bdbf-8dddd377206f"}'
echo '{"type":"turn.started"}'
case "$input" in
  *"as a patch"*) printf '%s' '{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"~~~~~~patch\\ndiff --git a/made.txt b/made.txt\\nnew file mode 100644\\nindex 0000000000000000000000000000000000000000..fa95caf7410473f81cee3fa1929025d796b5d3f0\\n--- /dev/null\\n+++ b/made.txt\\n@@ -0,0 +1 @@\\n+pelican\\n~~~~~~"}}'; echo ;;
  *) echo '{"type":"item.completed","item":{"id":"i","type":"agent_message","text":"Done in the cloud."}}' ;;
esac
echo '{"type":"turn.completed","usage":{"input_tokens":0,"output_tokens":0}}'
`;
const CLOUD_CLAUDE = `#!/bin/sh
case "$1" in --version) echo "2.1.358 (Claude Code)"; exit 0 ;; auth) echo '{"loggedIn": true}'; exit 0 ;; esac
cat >> "$HOME/claude-input.log"
echo '{"ok":true,"session_id":"session_01H5WNSAQCy19m72DDsXCdJw","url":"https://claude.ai/code/session_01H5WNSAQCy19m72DDsXCdJw"}'
`;
const pressIn = (window, world, extra = {}) => {
  const { RemotePanel } = require('../lib/remote-panel.ts');
  const panel = new RemotePanel({ nodes: world.nodes, fetchDaemon: async () => '', openTerminal: () => {}, confirmRemove: async () => true });
  const tools = { panel, ask: async () => undefined, openSettings: () => {}, origin: async () => 'https://github.com/me/project.git', ...extra };
  return (message) => handlePlaceMessage(window, { chatId: window.run.chat.id, ...message }, tools);
};

scene('a chat works in Codex’s cloud and its changes come here after a check', async (t) => {
  const { world, repo, manager, window, posts, notices, idle } = await chatOnServer(t);
  world.github(repo);
  world.tool('codex', CLOUD_CODEX);
  window.deps = { chatWindowManager: manager };
  const asked = [];
  const press = pressIn(window, world, { ask: async (text) => { asked.push(text); } });
  await press({ type: 'placeMenu' });
  const menu = posts.findLast((message) => message.type === 'placePopover');
  assert.deepEqual([menu.cloud.id, menu.cloud.off], ['cloud', false]);
  window.run.chat.modelId = codex();
  await press({ type: 'setPlace', nodeId: 'cloud' });
  assert.deepEqual(notices(), []);
  const { run } = window;
  assert.equal(run.placeMessage().place.nodeId, 'cloud');
  assert.equal(run.chat.modelId, codex(), 'the model stays, and names the cloud');

  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\nonly here\n');
  MODEL_CATALOG.push({ id: 'no-cloud', agent: 'grok', label: 'Grok', model: 'grok' });
  t.after(() => MODEL_CATALOG.splice(MODEL_CATALOG.findIndex((model) => model.id === 'no-cloud'), 1));
  await assert.rejects(run.startTurn({ text: 'go', modelId: 'no-cloud' }, { origin: window }), /has no cloud\. Choose a model of Claude/);
  await run.startTurn({ text: 'go', modelId: run.chat.modelId }, { origin: window });
  await idle(run);
  assert.equal(run.chat.messages.findLast((entry) => entry.role === 'assistant').text, 'Done in the cloud.');
  assert.match(notices().at(-1), /It does not see your uncommitted changes/);
  const log = fs.readFileSync(path.join(world.laptop, 'codex.log'), 'utf8');
  assert.match(log, /^exec --cloud --json -m \S+/);
  assert.doesNotMatch(world.read('input.log'), /go/, 'the other computer has nothing to do with it');

  await until(() => run.placeMessage().place.notices[0]?.actions[0]?.action === 'cloudFetch', 'the offer to get the changes');
  await press({ type: 'setPlace', nodeId: null });
  assert.match(asked.at(-1), /keeps its latest changes in its cloud/);
  assert.equal(window.run, run, 'the chat stays when the question is closed');
  await press({ type: 'placeAction', action: 'cloudFetch' });
  await until(() => run.chat.place.result, 'the changes');
  assert.deepEqual(run.chat.place.result.files.map((file) => file.path), ['made.txt']);
  assert.deepEqual(run.placeMessage().place.notices, []);
  await press({ type: 'placeAction', action: 'apply' });
  assert.equal(fs.readFileSync(path.join(repo, 'made.txt'), 'utf8'), 'pelican\n');
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'one\nonly here\n');
  await press({ type: 'setPlace', nodeId: null });
  assert.equal(window.run.chat.place, undefined);
});

scene('Claude’s cloud starts in a terminal, and the answer comes back through GitHub', async (t) => {
  const { world, repo, manager, window, posts, idle } = await chatOnServer(t);
  const bare = world.github(repo);
  world.tool('claude', CLOUD_CLAUDE);
  window.deps = { chatWindowManager: manager };
  const opened = [];
  const press = pressIn(window, world, { openPage: async (url) => { opened.push(url); } });
  window.run.chat.modelId = claude();
  await press({ type: 'setPlace', nodeId: 'cloud' });
  const { run } = window;
  await assert.rejects(run.startTurn({ text: 'fix it', modelId: run.chat.modelId }, { origin: window }), /Your message was not sent: me\/project is public/);
  assert.equal(world.nodes.get('local').label, 'This computer');
  assert.match(warned, /me\/project is public on GitHub/);
  const agreed = [];
  run.deps.publicClouds = { get: (repo) => agreed.includes(repo), add: (repo) => agreed.push(repo) };
  pressed = 'Send anyway';
  await assert.rejects(run.startTurn({ text: 'fix it', modelId: run.chat.modelId }, { origin: window }), /No session was started/);
  assert.deepEqual(agreed, ['me/project']);
  terminalSession = 'session_01H5WNSAQCy19m72DDsXCdJw';
  await run.startTurn({ text: 'fix it', modelId: run.chat.modelId }, { origin: window });
  await idle(run);
  await until(() => run.placeMessage().place.notices[0]?.strong === 'Claude is working in its cloud.', 'the state');
  const input = fs.readFileSync(path.join(world.laptop, 'claude-input.log'), 'utf8');
  assert.match(input, /A test project\.[^]*fix it[^]*push it to the branch `(claude\/clanker-\w+)`/, 'Claude knows what was said before');
  await press({ type: 'placeAction', action: 'cloudOpen', provider: 'claude' });
  assert.deepEqual(opened, ['https://claude.ai/code/session_01H5WNSAQCy19m72DDsXCdJw']);

  const { git } = require('./remote-world.ts');
  const work = path.join(world.dir, 'elsewhere');
  git(world.dir, 'clone', '-q', bare, work);
  fs.writeFileSync(path.join(work, 'fixed.txt'), 'yes\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'Fixed the button.');
  git(work, 'push', '-q', 'origin', `HEAD:${/`(claude\/[\w-]+)`/.exec(input)[1]}`);
  await until(() => run.chat.place.result, 'the answer');
  assert.equal(run.chat.messages.findLast((entry) => entry.role === 'assistant').text, 'Fixed the button.');
  assert.deepEqual(run.chat.place.result.files.map((file) => file.path), ['fixed.txt']);
  assert.deepEqual(run.placeMessage().place.notices, []);
  assert.ok(posts.length);
});

scene('in the cloud every message goes to the provider of its model', async (t) => {
  const { world, repo, manager, window, notices, idle } = await chatOnServer(t);
  const bare = world.github(repo);
  world.tool('codex', CLOUD_CODEX);
  world.tool('agy', '#!/bin/sh\ncase "$1" in --version) echo 1.6.4 ;; models) echo gemini-4-neon-high ;; esac\n');
  const { PATH } = process.env;
  const locator = require('../lib/binary-locator.ts');
  process.env.PATH = `${path.join(world.laptop, '.local', 'bin')}${path.delimiter}${PATH}`;
  locator.refresh();
  t.after(() => { process.env.PATH = PATH; locator.refresh(); });
  const projects = {};
  manager.deps.publicClouds = { get: () => true, add: () => {} };
  manager.deps.cloudProjects = { get: (id) => projects[id] || '', set: (id, name) => { projects[id] = name; } };
  window.deps = { chatWindowManager: manager };
  const press = pressIn(window, world);
  await press({ type: 'setPlace', nodeId: 'cloud' });
  const { run } = window;
  await run.startTurn({ text: 'count the files', modelId: codex() }, { origin: window });
  await idle(run);
  // The next model is Google's. Nobody switches the place of the chat.
  const gemini = MODEL_CATALOG.find((model) => model.agent === 'gemini' && model.model);
  await run.startTurn({ text: 'make it blue', modelId: gemini.id }, { origin: window });
  await idle(run);
  assert.ok(notices().some((text) => /not the files Codex changed/.test(text)), notices().join('\n'));
  const row = (provider) => run.placeMessage().place.notices.find((notice) => notice.provider === provider);
  await until(() => row('gemini')?.actions[0]?.action === 'cloudStart', 'the question that nobody answered');
  assert.equal(toolTerminals.length, 0);
  assert.equal(row('codex').actions[0].action, 'cloudFetch', 'Codex keeps its own row');
  typed = 'My site';
  void press({ type: 'placeAction', action: 'cloudStart', provider: 'gemini' });
  await until(() => toolTerminals.length === 1 && row('gemini')?.strong === 'Gemini is working in its cloud.', 'the terminal');
  const [{ shellPath, shellArgs }] = toolTerminals;
  assert.equal(shellPath, path.join(world.laptop, '.local', 'bin', 'agy'));
  assert.deepEqual(shellArgs.slice(0, 2), ['--remote-agent', '--project=My site']);
  assert.equal(shellArgs[shellArgs.indexOf('--model') + 1], gemini.model);
  const prompt = shellArgs.at(-1);
  assert.match(prompt, /count the files[^]*Done in the cloud\.[^]*make it blue[^]*github\.com\/me\/project[^]*`gemini\/clanker-\w+`/);

  const { git } = require('./remote-world.ts');
  const work = path.join(world.dir, 'elsewhere');
  git(world.dir, 'clone', '-q', bare, work);
  fs.writeFileSync(path.join(work, 'blue.txt'), 'yes\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '-m', 'It is blue.');
  git(work, 'push', '-q', 'origin', `HEAD:${/`(gemini\/[\w-]+)`/.exec(prompt)[1]}`);
  await until(() => run.chat.place.result, 'the answer');
  const answer = run.chat.messages.findLast((entry) => entry.role === 'assistant');
  assert.deepEqual([answer.text, answer.agent], ['It is blue.', 'gemini']);
  assert.deepEqual(run.chat.place.result.files.map((file) => file.path), ['blue.txt']);
});

scene('a chat that began on the phone opens here, and a deleted one is gone over there', async (t) => {
  const { world, repo, store, manager, run, window, posts, notices, idle } = await chatOnServer(t);
  const cleanup = new HubCleanup({ nodes: world.nodes, file: path.join(world.dir, 'session', 'deleted.json') });
  cleanup.waitMs = 50;
  Object.assign(manager.deps, { hubCleanup: cleanup });
  await run.startTurn({ text: 'make the thing', modelId: claude() }, { origin: window });
  await idle();
  await until(() => run.chat.place.result, 'the result');
  const { link } = run;
  const there = async () => (await link.call('clanker/hub.chats')).chats;
  // The phone starts one in the same project: the hub gives it its own folder.
  const known = JSON.parse(world.read(`.clanker/hub/places/${run.chat.id}.json`));
  const place = (await link.call('clanker/code.prepare', { project: known.project, name: known.name, chatId: 'from-phone', commit: known.base })).place;
  await link.call('clanker/hub.send', { chatId: 'from-phone', id: 'p1', text: 'from the sofa', title: 'Sofa', agent: 'claude', cwd: place.dir });
  await until(async () => (await there()).find((card) => card.id === 'from-phone')?.state === 'idle', 'the turn of the phone');

  const projects = [{ id: 'other', name: 'Other', root: world.dir }, { id: 'mine', name: 'Mine', root: repo }];
  assert.equal((await chatFrom({ nodes: world.nodes, node: world.node, chatId: 'from-phone', projects, blank: store.create() })).chat.projectId, 'mine', 'found by its history, not by its folder name');
  assert.equal((await chatFrom({ nodes: world.nodes, node: world.node, chatId: 'from-phone', projects: projects.slice(0, 1), blank: store.create() })).missing, known.name || 'its project');

  const asked = [];
  const tools = { panel: { nodes: world.nodes, view: () => ({ nodes: [], available: true, error: '' }), load: async () => {} }, origin: async () => '', choose: async (items) => { asked.push(items); return items[0]; } };
  window.deps = { chatWindowManager: manager };
  window.restoreChat = async (id) => { window.run = manager.runFor(id); window.run.hosts.add(window); };
  await handlePlaceMessage(window, { type: 'placeMenu' }, tools);
  const row = await until(() => posts.findLast((message) => message.type === 'placePopover')?.elsewhere[0], 'the row for it');
  assert.equal(row.label, 'One more chat on Home server');
  await handlePlaceMessage(window, { type: 'setPlace', nodeId: row.id }, tools);
  assert.deepEqual(asked[0].map((item) => item.label), ['Sofa']);
  const opened = window.run;
  assert.equal(opened.chat.id, 'from-phone');
  assert.deepEqual(roles(opened.chat), ['user', 'assistant', 'tool']);
  assert.equal(opened.chat.messages[1].text, 'Grüße 🚀 first. \n\nSecond.');
  await until(() => opened.online, 'the connection');
  assert.deepEqual((await opened.lookAtResult()).files.map((file) => file.path), ['agent.txt']);
  await opened.startTurn({ text: 'and now from the desk', modelId: claude() }, { origin: window });
  await idle(opened);
  assert.equal(opened.chat.messages.filter((entry) => entry.role === 'user').length, 2);
  await handlePlaceMessage(window, { type: 'placeMenu' }, tools);
  assert.deepEqual(notices(), []);

  // A chat that comes home is put away over there.
  await manager.setChatPlace(run.chat.id, null);
  assert.equal((await there()).find((card) => card.id === run.chat.id).archived, true);

  // Deleted while it works and the line is down: it goes as soon as the computer answers.
  await opened.startTurn({ text: 'please-wait' }, { origin: window });
  world.cut({ down: true });
  await until(() => !opened.online, 'the end of the line');
  window.run = null; opened.hosts.clear();
  await manager.deleteChat('from-phone');
  assert.equal(cleanup.isWaiting('from-phone'), true);
  assert.equal(manager.knowsChat('from-phone'), true, 'it does not come back as a chat to open');
  world.up();
  await world.nodes.link(world.node.id).retryNow();
  await until(() => !cleanup.isWaiting('from-phone'), 'the clean-up');
  assert.equal((await there()).some((card) => card.id === 'from-phone'), false);
  assert.equal(fs.existsSync(place.dir), false, 'its folder is gone too');

  // Out of the bin again: the conversation is still here and goes there anew.
  assert.ok(manager.restoreDeletedChat('from-phone'));
  const again = manager.runFor('from-phone');
  window.attach(again);
  await until(() => again.online && !again.pulling && !again.chat.place.opened, 'it to notice');
  world.go(); // the conversation it gets contains the word the stand-in waits at
  await again.startTurn({ text: 'once more', modelId: claude() });
  await idle(again);
  assert.match(world.read('input.log').split('\n').at(-2), /from the sofa/, 'the agent there knows the conversation');
});

test('planQueue stops at the first queued prompt assigned to another computer', () => {
  const { planQueue, queueFromHub, queueKey, turnMatchesPlace } = require('../lib/remote-chat.ts');
  assert.equal(turnMatchesPlace({ id: 'a' }, 'win-pc'), true);
  assert.equal(turnMatchesPlace({ id: 'a', placeId: 'win-pc' }, 'win-pc'), true);
  assert.equal(turnMatchesPlace({ id: 'a', placeId: 'here' }, 'win-pc'), false);
  assert.equal(turnMatchesPlace({ id: 'a', placeId: 'here' }, null), true);

  const q1 = { id: 'q1', text: 'first on win', queued: true, placeId: 'win-pc' };
  const q2 = { id: 'q2', text: 'back local', queued: true, placeId: 'here' };
  const q3 = { id: 'q3', text: 'later on win', queued: true, placeId: 'win-pc' };
  const sent = new Map([[q1.id, queueKey(q1)], [q2.id, queueKey(q2)]]);
  const plan = planQueue([q1, q2, q3], false, sent, { order: ['q1', 'q2'], paused: false }, 'win-pc');
  assert.deepEqual(plan.send.map((t) => t.id), [], 'does not push past q2 barrier');
  assert.deepEqual(plan.remove, ['q2'], 'removes retargeted prompt from current hub');

  // Once q2 is removed from sent + hub, queueFromHub preserves q2 and q3 locally.
  sent.delete('q2');
  const merged = queueFromHub([{ id: 'q1', text: 'first on win' }], [q1, q2, q3], sent);
  assert.deepEqual(merged.map((t) => [t.id, t.placeId]), [['q1', 'win-pc'], ['q2', 'here'], ['q3', 'win-pc']]);
});

test('with another computer', { skip: binary ? false : 'no clankerd with a hub is built here', concurrency: 10 }, async (t) => {
  // Over a real connection there is one account for all of them, so only the first one, the whole way there and back.
  await Promise.all((process.env.CLANKER_LIVE_SSH ? scenes.slice(0, 1) : scenes).map(([name, run]) => t.test(name, run)));
});
