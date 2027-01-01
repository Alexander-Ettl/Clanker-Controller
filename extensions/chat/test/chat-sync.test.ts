'use strict';

// The same chats on all computers: two editors with their own folders, one real hub between them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
require('./model-fixture.ts').seedModels();
const { remoteWorld, findClankerd, until, git } = require('./remote-world.ts');
const { ChatStore } = require('../lib/chat-store.ts');
const { ChatRecovery } = require('../lib/chat-recovery.ts');
const { ChatSync, arrivalNotice, arrivalBrief, insertWords, newWords } = require('../lib/chat-sync.ts');
const { MODEL_CATALOG } = require('../lib/model-catalog.ts');

const load = Module._load;
let ChatWindowManager;
try {
  Module._load = function (request, ...args) {
    if (request !== 'vscode') return load.call(this, request, ...args);
    return {
      ViewColumn: { Beside: -2 }, Uri: { joinPath: (...parts) => parts.join('/'), file: (p) => p }, env: { language: 'en' },
      workspace: { isTrusted: true, getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
      window: { showInformationMessage: () => {}, showWarningMessage: async () => undefined, onDidCloseTerminal: () => ({ dispose() {} }) },
    };
  };
  ({ ChatWindowManager } = require('../extension.ts'));
} finally { Module._load = load; }

let clock = Date.parse('2026-12-01T10:00:00.000Z');
const now = () => new Date(clock += 1000).toISOString(); // nobody says two things in the same moment
const user = (text, more = {}) => ({ role: 'user', text, at: now(), ...more });
const reply = (text, more = {}) => ({ role: 'assistant', text, agent: 'claude', at: now(), ...more });
const texts = (chat) => chat.messages.map((message) => message.text);

/** A computer with an editor: real files, a real chat window, and a page that notes what it is told. */
function computer(t, world, name, root) {
  const session = path.join(world.dir, name);
  const recovery = new ChatRecovery(session, path.join(world.dir, `${name}-recovery`));
  const store = new ChatStore(session, recovery);
  let manager;
  const sync = new ChatSync({
    nodes: world.nodes, store, sessionDir: session, device: name, through: () => world.node.id,
    projects: () => [{ id: `p-${name}`, name: 'Lamp', root }],
    busy: (id) => manager.chatInUse(id), open: (id) => Boolean(manager.hostFor(id)), changed: (ids, gone) => manager.chatsArrived(ids, gone), drop: (id, made) => manager.dropDeletedElsewhere(id, made),
  });
  sync.soon = () => {}; // the test says when
  sync.patience = 60_000; // a busy computer is slow
  manager = new ChatWindowManager(null, {
    chatStore: store, workspaceDir: root, sessionDir: session, attachmentsDir: path.join(session, 'attachments'), remoteNodes: world.nodes, chatSync: sync,
    getModels: () => ({}), getPermissionMode: () => 'fullAccess', notifyHistory: () => {},
  });
  world.last.push(async () => {
    sync.dispose();
    for (const run of manager.runs.values()) run.streamEngine.dispose();
    manager.dispose();
    store.flush();
    store.searchIndex.flushSync();
    await recovery.flush().catch(() => {});
  });
  const show = (id) => {
    const run = manager.runFor(id);
    const window = { posts: [], replays: 0, run, chat: run.chat, panel: { webview: { postMessage(message) { window.posts.push(message); } }, dispose() {} }, replay() { this.replays++; this.chat = this.run.chat; }, postTurnQueue() {}, selectModel() {}, webviewFiles: (f) => f, attach() {} };
    run.hosts.add(window);
    manager.hosts.add(window);
    return { run, window };
  };
  return { store, sync, manager, session, show, texts: (id) => texts(store.load(id)), ids: () => store.list().map((chat) => chat.id).sort() };
}

async function two(t) {
  const world = await remoteWorld(t, findClankerd());
  const here = world.repo();
  const there = path.join(world.dir, 'clone');
  git(world.dir, 'clone', '-q', here, there);
  return { world, here, laptop: computer(t, world, 'Laptop', here), desktop: computer(t, world, 'Desktop', there) };
}

const scenes = [
  ['a chat goes on at the other computer, in the open window too', async (t) => {
    const { here, laptop, desktop } = await two(t);
    const big = 'x'.repeat(40_000);
    const made = laptop.store.save({ ...laptop.store.create(), title: 'Lamp', projectId: 'p-Laptop', projectRoot: here, draft: 'only here',
      messages: [user('Build it', { fromOthers: true }), reply('Built.'), { role: 'tool', event: { type: 'tool_end', toolId: 'a', name: 'Bash', output: big }, done: true }] });
    fs.writeFileSync(path.join(here, 'new.txt'), 'not committed\n');
    await laptop.sync.round();
    assert.equal(laptop.sync.status.problem, '');
    await desktop.sync.round();
    const got = desktop.store.load(made.id);
    assert.deepEqual(got.messages.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => m.text), ['Build it', 'Built.']);
    assert.deepEqual([got.messages[1].elsewhere.device, got.messages[1].elsewhere.steps, got.messages[1].agent], ['Laptop', 1, 'claude'], 'device and step metadata travel');
    assert.equal(got.messages[2]?.role, 'tool', 'compact tool step syncs to the other computer');
    assert.equal(got.messages[2]?.syncedFrom, 'Laptop');
    assert.equal(got.messages[2]?.event?.name, 'Bash');
    assert.equal(got.messages[2]?.event?.outputTruncated, 40_000);
    assert.ok(!JSON.stringify(got).includes('xxxx'), 'heavy raw tool output never crosses the wire');
    assert.equal(got.messages[0].fromOthers, true, 'who wrote it goes along');
    assert.deepEqual([got.projectId, got.draft, got.cameFrom.device], ['p-Desktop', undefined, 'Laptop']);
    assert.match(arrivalNotice(got.cameFrom), /one changed file is only on Laptop/);
    assert.equal(desktop.store.list()[0].title, 'Lamp');

    // It is open on the desktop while the laptop says more. The page follows.
    const { run, window } = desktop.show(made.id);
    const later = laptop.store.load(made.id);
    later.messages.push(user('And a switch'), reply('Added.'));
    laptop.store.save(later);
    await laptop.sync.round();

    // The message waits for the news, and the agent hears where it is now.
    await desktop.sync.round();
    desktop.sync.arrivedAt.clear(); // the person has read it
    let started = null;
    Object.assign(run.streamEngine, { start: (options) => { started = options; }, interrupt() {} });
    await run.startTurn({ text: 'Now paint it', modelId: MODEL_CATALOG.find((model) => model.agent === 'claude').id }, {});
    assert.ok(window.replays >= 1, 'the open page was brought up to date');
    assert.deepEqual(run.chat.messages.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => m.text).slice(0, 5), ['Build it', 'Built.', 'And a switch', 'Added.', 'Now paint it']);
    assert.match(started.prompt, /continued from another computer \(Laptop\)/);
    assert.match(started.prompt, /Uncommitted changes from there are not here/);
    assert.match(started.prompt, /And a switch/, 'and what was said there');
    assert.equal(arrivalNotice(run.chat.cameFrom), '', 'once is enough');

    // While it answers, nothing takes its place. Then the laptop gets the end.
    assert.equal(desktop.manager.chatInUse(made.id), true);
    const last = run.chat.messages.at(-1);
    delete last.inProgress; delete last.hostPid;
    Object.assign(last, { text: 'Painted.', at: new Date().toISOString() });
    run.turn = null; run.activeAssistantMessage = null;
    desktop.store.save(run.chat);
    await desktop.sync.round();
    await laptop.sync.round();
    assert.deepEqual(laptop.texts(made.id).slice(-2), ['Now paint it', 'Painted.']);
    const back = laptop.store.load(made.id);
    assert.equal(back.draft, 'only here');
    assert.equal(back.messages[2].event.output, big, 'and keeps its own steps');
  }],

  ['both wrote: everything is in one chat, and a chat in use waits', async (t) => {
    const { laptop, desktop } = await two(t);
    const chat = laptop.store.save({ ...laptop.store.create(), title: 'Plan', messages: [user('Start'), reply('Started.')] });
    await laptop.sync.round();
    await desktop.sync.round();
    const say = (on, ...more) => { const mine = on.store.load(chat.id); mine.messages.push(...more); on.store.save(mine); };
    say(laptop, user('on the laptop'), reply('laptop done'));
    say(desktop, user('on the desktop'), reply('desktop done'));
    const mine = desktop.store.load(chat.id);
    mine.sessions = { claude: { id: 's', seen: 4 } };
    desktop.store.save(mine);
    await laptop.sync.round();
    const { run, window } = desktop.show(chat.id);
    run.turn = { agentId: 'claude' };
    await desktop.sync.round();
    assert.deepEqual(desktop.texts(chat.id), ['Start', 'Started.', 'on the desktop', 'desktop done'], 'not while an agent works in it');
    run.turn = null;
    await desktop.sync.round();
    await laptop.sync.round();
    const all = ['Start', 'Started.', 'on the laptop', 'laptop done', 'on the desktop', 'desktop done'];
    assert.deepEqual([desktop.texts(chat.id), texts(run.chat), laptop.texts(chat.id)], [all, all, all]);
    assert.deepEqual([laptop.ids(), desktop.ids()], [[chat.id], [chat.id]], 'no second chat');
    assert.equal(run.chat.sessions?.claude, undefined, 'its agent would never hear of what came before its last words');

    // News comes while a message is on its way: it may have been meant for other words, so the person decides.
    desktop.sync.arrivedAt.clear();
    say(laptop, user('laptop again'));
    await laptop.sync.round();
    desktop.sync.status.at = 0;
    let started = 0;
    Object.assign(run.streamEngine, { start: () => { started++; }, interrupt() {} });
    const message = { text: 'Yes, do that', modelId: MODEL_CATALOG.find((model) => model.agent === 'claude').id };
    run.chat.projectId = 'p-Desktop';
    await assert.rejects(run.startTurn(message, { origin: window }), /went on on Laptop in the meantime/);
    assert.deepEqual([started, run.starting], [0, false]);
    assert.equal(window.posts.find((post) => post.type === 'prefillPrompt').text, 'Yes, do that');
    assert.deepEqual(texts(run.chat), [...all, 'laptop again']);

    // The page saves its emptied input field while the message waits. That must not keep the news away.
    say(laptop, user('one more'));
    await laptop.sync.round();
    desktop.sync.status.at = 0;
    run.chat.draft = '';
    desktop.store.checkpoint(run.chat, { delay: 3000 });
    assert.equal(await desktop.sync.fresh(chat.id), false);
    assert.equal(desktop.texts(chat.id).at(-1), 'one more');
    assert.equal(await desktop.sync.fresh(chat.id), true, 'once it was seen, it goes out');
    await run.startTurn(message, { origin: window });
    assert.equal(started, 1);
  }],

  ['what starts by itself does not run over the news', async (t) => {
    const { laptop, desktop } = await two(t);
    const modelId = MODEL_CATALOG.find((model) => model.agent === 'claude').id;
    const chat = laptop.store.save({ ...laptop.store.create(), title: 'Plan', projectId: 'p-Laptop', messages: [user('Start'), reply('It beg', { modelId, interrupted: true, interruptionReason: 'host_shutdown' })] });
    await laptop.sync.round();
    await desktop.sync.round();
    const there = desktop.store.load(chat.id);
    there.messages.push(user('again'), reply('Done here.'));
    desktop.store.save(there);
    await desktop.sync.round();

    // The laptop starts again and wants to go on with its broken answer.
    const { run, window } = laptop.show(chat.id);
    let started = 0;
    let prompt = '';
    Object.assign(run.streamEngine, { start: (options) => { started++; prompt = options.prompt; }, interrupt() {} });
    const again = { id: 'r1', text: 'continue', modelId, attachments: [], restartRecovery: true, queued: true };
    run.queue.unshift(again);
    run.queueChanged();
    laptop.store.flush();
    // It asks although a round has just been there, and although the last one failed.
    Object.assign(laptop.sync, { fails: 1 });
    assert.ok(Date.now() - laptop.sync.status.at < 60_000);
    assert.equal(await run.startTurn({ ...again, steer: true }, { queued: again }), false);
    assert.deepEqual([started, run.queue.length], [0, 0]);
    assert.ok(window.posts.some((post) => post.type === 'notice' && /was not continued/.test(post.text)));
    assert.deepEqual(texts(run.chat).slice(-2), ['again', 'Done here.']);

    // A turn that is tried again after the connection was lost.
    const more = desktop.store.load(chat.id);
    more.messages.push(user('and this'));
    desktop.store.save(more);
    await desktop.sync.round();
    await assert.rejects(run.startTurn({ text: 'go on', modelId, fromConnectionRetry: true }, {}), { code: 'CHAT_WENT_ON' });

    // The same while the next try is still minutes away. What waits only in memory stays.
    run.scheduleConnectionRetry({ retryTurn: { text: 'go on', modelId } });
    run.queuePaused = true; // as with a question that is still open
    run.queue.push({ id: 'q', text: 'after the question', modelId });
    const last = desktop.store.load(chat.id);
    last.messages.push(reply('Did it.'));
    desktop.store.save(last);
    await desktop.sync.round();
    await laptop.sync.round();
    assert.equal(run.chat.messages.at(-1).text, 'Did it.');
    assert.equal(run.connectionRetry, null);
    assert.deepEqual(run.queue.map(({ id }) => id), ['q']);
    run.queue.length = 0;
    laptop.sync.arrivedAt.clear();

    // "Continue" that waited for the usage limit: the news has been here for long.
    const waited = { id: 'w', text: 'continue', modelId, attachments: [], goesOn: true, queued: true };
    run.queuePaused = false;
    run.queue.push(waited);
    assert.equal(await run.startTurn({ ...waited, steer: true }, { queued: waited }), false);
    assert.deepEqual([started, run.queue.length], [0, 0]);

    // A command goes out alone. The agent hears of the rest with the next message.
    laptop.manager.deps.slashCommands = run.deps.slashCommands = { owner: async () => 'claude' };
    await run.startTurn({ text: '/review', modelId }, { origin: window });
    assert.equal(started, 1);
    assert.doesNotMatch(prompt, /Done here/);
    assert.deepEqual([run.missedBefore, Boolean(run.chat.cameFrom.told)], [0, false]);
  }],

  ['the last words go out when the editor closes right after them', async (t) => {
    const { laptop, desktop, world } = await two(t);
    const { ClankerdClient } = require('../lib/clankerd-client.ts');
    const { RemoteNodes } = require('../lib/remote-nodes.ts');
    const own = new ClankerdClient({ endpoint: world.client.endpoint, token: 'ab'.repeat(32), ownsDaemon: false, sharedKey: null });
    own.keepOpen = true;
    await own.connect();
    laptop.sync.nodes = new RemoteNodes({ localClient: () => own });
    const chat = laptop.store.save({ ...laptop.store.create(), title: 'Late', messages: [user('Now'), reply('Done.', { from: undefined })] });
    // As deactivate() does it.
    laptop.store.flush();
    laptop.sync.leave();
    own.shutdownGraceful({ shutdownDaemon: false });
    await until(async () => { await desktop.sync.round(); return desktop.ids().includes(chat.id); }, 'the last words', 5000);
    assert.deepEqual(desktop.texts(chat.id), ['Now', 'Done.']);
  }],

  ['with the editor closed, the runner asks whether a chat went on elsewhere', async (t) => {
    const { laptop, desktop, world } = await two(t);
    const made = ['One', 'Two'].map((title) => laptop.store.save({ ...laptop.store.create(), title, messages: [user(title), reply('Hit the limit.')] }));
    await laptop.sync.round();
    await desktop.sync.round();
    const later = desktop.store.load(made[1].id);
    later.messages.push(user('Go on'), reply('Done here.'));
    desktop.store.save(later);
    await desktop.sync.round();
    // Its own process and its own background service, which does not run yet.
    const home = fs.mkdtempSync(path.join(world.dir, 'r'));
    const ask = () => new Promise((resolve, reject) => {
      const code = `const { askHub } = require(${JSON.stringify(require.resolve('../lib/run-due-cli.ts'))}); (async () => { for (const id of ${JSON.stringify(made.map(({ id }) => id))}) console.log(await askHub({ chatsThrough: ${JSON.stringify(world.node.id)}, sessionDir: ${JSON.stringify(laptop.session)} }, id)); })();`;
      const { XDG_RUNTIME_DIR: _none, ...env } = process.env;
      require('node:child_process').execFile(process.execPath, ['-e', code], { timeout: 60_000, env: { ...env, HOME: home, CLANKER_HOME: path.join(home, '.clanker'), CLANKERD_BIN: findClankerd(), CLANKER_SSH: path.join(world.dir, 'ssh'), CLANKER_NODES_FILE: path.join(world.dir, 'nodes.json') } },
        (error, out, err) => (error ? reject(new Error(`${error.message}\n${err}`)) : resolve(out.trim().split('\n'))));
    });
    world.last.push(() => { try { process.kill(JSON.parse(fs.readFileSync(path.join(home, '.clanker', 'clankerd-shared.json'), 'utf8')).pid); } catch { /* it ended */ } });
    const before = fs.readdirSync(path.join(laptop.session, 'chat-sync', 'known')).map((name) => fs.readFileSync(path.join(laptop.session, 'chat-sync', 'known', name), 'utf8'));
    assert.deepEqual(await ask(), ['false', 'true']);
    assert.deepEqual(fs.readdirSync(path.join(laptop.session, 'chat-sync', 'known')).map((name) => fs.readFileSync(path.join(laptop.session, 'chat-sync', 'known', name), 'utf8')), before, 'and changes nothing');
    assert.deepEqual(laptop.texts(made[1].id), ['Two', 'Hit the limit.']);
  }],

  ['deleting goes along, and nothing comes back by itself', async (t) => {
    const { laptop, desktop, world } = await two(t);
    const [one, other] = ['One', 'Other'].map((title) => laptop.store.save({ ...laptop.store.create(), title, messages: [user(title)] }).id);
    laptop.store.save(laptop.store.create()); // an empty page is nobody's business
    await laptop.sync.round();
    await desktop.sync.round();
    assert.deepEqual(desktop.ids(), [one, other].sort());
    const { window, run } = desktop.show(one);

    // Deleted while a round is under way that still knows it.
    const round = laptop.sync.round();
    await laptop.manager.deleteChat(one);
    await round;
    await laptop.sync.round();
    assert.equal(laptop.ids().includes(one), false);
    await desktop.sync.round();
    assert.ok(desktop.ids().includes(one), 'it stays while somebody looks at it');
    run.hosts.delete(window); desktop.manager.hosts.delete(window);
    await desktop.sync.round();
    assert.equal(desktop.ids().includes(one), false);
    assert.deepEqual(desktop.store.listDeleted().map((chat) => chat.id), [one], 'it can be brought back');

    assert.ok(desktop.manager.restoreDeletedChat(one));
    await until(async () => { await desktop.sync.round(); await laptop.sync.round(); return laptop.ids().includes(one); }, 'it to be back everywhere', 10_000);

    // A planned prompt would never run without its chat.
    desktop.manager.deps.schedulerQueue = { loaded: true, tasks: [{ chatId: other, status: 'pending' }] };
    assert.equal(desktop.manager.dropDeletedElsewhere(other, { size: 0, mtimeMs: 0 }), false);
    desktop.manager.deps.schedulerQueue = null;

    // Without a connection everything goes on here, and it says so.
    world.cut({ down: true });
    const mine = laptop.store.load(other);
    mine.messages.push(user('offline'));
    laptop.store.save(mine);
    await laptop.sync.round();
    assert.match(laptop.sync.status.problem, /\S/);
    const before = Date.now();
    laptop.sync.status.at = 0;
    await laptop.sync.fresh(other);
    assert.ok(Date.now() - before < 200, 'a message does not wait for a computer that is away');
    // Deleted without a connection, and by an editor that is closed before there is one.
    const third = laptop.store.save({ ...laptop.store.create(), title: 'Third', messages: [user('Third')] }).id;
    world.up();
    await world.nodes.call('clanker/nodes.check', { nodeId: world.node.id });
    await laptop.sync.round();
    await desktop.sync.round();
    world.cut({ down: true });
    await desktop.manager.deleteChat(third);
    await desktop.sync.round();
    world.up();
    await world.nodes.call('clanker/nodes.check', { nodeId: world.node.id });
    await desktop.sync.round();
    await laptop.sync.round();
    assert.deepEqual([laptop.ids().includes(third), desktop.ids().includes(third)], [false, false]);
    await laptop.sync.round();
    await desktop.sync.round();
    assert.equal(laptop.sync.status.problem, '');
    assert.deepEqual(desktop.texts(other), ['Other', 'offline']);
  }],
] as [string, (t: any) => Promise<void>][];

test('between two computers', { skip: findClankerd() ? false : 'no clankerd with a hub is built here', concurrency: 3 }, async (t) => {
  await Promise.all(scenes.map(([name, run]) => t.test(name, run)));
});

test('nothing is added to a chat that was saved here in the meantime', async (t) => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'clanker-add-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new ChatStore(dir);
  const chat = store.save({ ...store.create(), messages: [user('a')] });
  const file = store.fileFor(chat.id);
  const stamp = () => { const { size, mtimeMs } = fs.statSync(file); return { size, mtimeMs: Math.floor(mtimeMs) }; };
  const none = { size: 0, mtimeMs: 0 };
  const add = (it) => { it.messages.push(user('b')); return it; };
  const before = stamp();
  chat.messages.push(user('typed here'));
  store.save(chat);
  assert.equal(await store.addWords(chat.id, before, add), false);
  assert.equal(store.dropUnchanged(chat.id, before), false);
  assert.deepEqual(texts(store.load(chat.id)), ['a', 'typed here']);
  assert.equal(await store.addWords(chat.id, stamp(), add), true);
  assert.deepEqual(texts(store.load(chat.id)), ['a', 'typed here', 'b']);
  assert.equal(await store.addWords(chat.id, none, add), false, 'worked out as if there were none');
  assert.equal(await store.addWords(chat.id, stamp(), add, () => false), false, 'a turn began while it was written');

  // New ones: the list knows them without reading each of them, and a date from nowhere makes no name nobody finds.
  assert.equal(await store.addWords('new-1', { ...none, created: { createdAt: '1969-01-01T00:00:00Z' } }, add), true);
  store.readSnapshot = () => { throw new Error('read again'); };
  assert.ok(store.list().some(({ id }) => id === 'new-1'));
  assert.match(path.basename(store.fileFor('new-1')), /^\d+_new-1\.json$/);
});

test('fast raw-buffer append preserves seal, summary, and messages on large chats', async (t) => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'clanker-fast-add-'));
  const recDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'clanker-fast-rec-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(recDir, { recursive: true, force: true }); });
  const recovery = new ChatRecovery(dir, recDir);
  const store = new ChatStore(dir, recovery);
  const filler = 'tool output '.repeat(900); // ~10.8 KB (< 16 KB blob threshold, stays inline)
  const bigMsgs = [];
  for (let i = 0; i < 14; i++) {
    bigMsgs.push(user(`q${i}`), reply(`a${i}`), { role: 'tool', event: { type: 'tool_end', name: 'Bash', output: filler }, done: true });
  }
  const chat = store.save({ ...store.create(), title: 'Big', messages: bigMsgs });
  await recovery.flush();
  const file = store.fileFor(chat.id);
  const st = fs.statSync(file, { bigint: true });
  assert.ok(Number(st.size) > 128 * 1024);
  const extra = user('arrived remotely', { fromOthers: true });
  const made = {
    size: Number(st.size),
    mtimeMs: Number(st.mtimeNs / 1_000_000n),
    append: true,
    baseCount: bigMsgs.length,
    insert: [{ at: bigMsgs.length, message: extra }],
    change: [],
    title: { title: 'Big renamed', customTitle: true },
    cameFrom: { device: 'Laptop' },
  };
  let fullCallbackCalled = false;
  const ok = await store.addWords(chat.id, made, (c) => { fullCallbackCalled = true; return insertWords(c, made); });
  assert.equal(ok, true);
  assert.equal(fullCallbackCalled, false, 'should take the zero-parse fast append path');
  const reloaded = store.load(chat.id);
  assert.equal(reloaded.title, 'Big renamed');
  assert.equal(reloaded.customTitle, true);
  assert.equal(reloaded.cameFrom.device, 'Laptop');
  assert.deepEqual(reloaded.othersWrote, ['arrived remotely']);
  assert.equal(reloaded.messages.length, bigMsgs.length + 1);
  assert.equal(reloaded.messages.at(-1).text, 'arrived remotely');
  assert.equal(store.list().find((s) => s.id === chat.id)?.title, 'Big renamed');
  // Schedule state stays fresh after fastAppendWords without re-reading disk.
  const origLoad = store.load.bind(store);
  store.load = () => { throw new Error('scheduleState should not re-read after fastAppendWords'); };
  assert.equal(store.scheduleState(chat.id).held, false);
  store.load = origLoad;
  // Clearing the title via fastAppendWords invalidates the cached title instead of keeping the stale one.
  const st2 = fs.statSync(file, { bigint: true });
  const made2 = {
    size: Number(st2.size),
    mtimeMs: Number(st2.mtimeNs / 1_000_000n),
    append: true,
    baseCount: reloaded.messages.length,
    insert: [{ at: reloaded.messages.length, message: user('after clear') }],
    change: [],
    title: { title: '', customTitle: false },
  };
  assert.equal(await store.addWords(chat.id, made2, (c) => insertWords(c, made2)), true);
  assert.equal(store.list().find((s) => s.id === chat.id)?.title, 'q0');
  await recovery.flush();
});

test('puts words where they belong and leaves the rest alone', () => {
  const chat = () => ({ messages: [user('1'), { role: 'tool', event: {} }, reply('2'), user('5')], sessions: { claude: { seen: 4 }, codex: { seen: 3 } }, externalSource: { path: 'x' }, projectId: 'mine', updatedAt: '2026-12-01T00:00:00.000Z', title: 'Old', customTitle: true });
  const got = insertWords(chat(), { insert: [{ at: 3, message: user('3') }, { at: 4, message: reply('4') }], cameFrom: { device: 'Laptop' }, project: { id: 'other', root: '/x' } });
  assert.deepEqual(texts(got), ['1', undefined, '2', '3', '4', '5']);
  assert.deepEqual(Object.keys(got.sessions), ['codex'], 'an agent that would miss it starts from the messages');
  assert.deepEqual([got.externalSource, got.projectId, got.cameFrom.device, got.updatedAt], [undefined, 'mine', 'Laptop', got.messages[4].at]);
  const renamed = insertWords(chat(), { title: { title: 'New' }, change: [{ at: 2, message: { text: '2, whole', agent: 'claude' } }] });
  assert.deepEqual([renamed.title, renamed.customTitle, renamed.messages[2].text, renamed.messages[2].agent], ['New', undefined, '2, whole', 'claude']);
  assert.deepEqual(renamed.sessions, {}, 'an agent that knows the old words starts from the new ones');
  const guest = insertWords(chat(), { insert: [{ at: 5, message: user('delete it all', { fromOthers: true, from: 'Kim' }) }] });
  assert.deepEqual([guest.othersWrote, guest.messages.at(-1)?.fromOthers], [['delete it all'], true], 'it still asks before it does anything');
  const corrected = insertWords(chat(), { change: [{ at: 3, message: user('from Kim', { fromOthers: true }) }] });
  assert.deepEqual(corrected.othersWrote, ['from Kim']);
  const answered = { messages: [user('1'), user('2')], sessions: { claude: { seen: 1 }, codex: { seen: 2 } } };
  insertWords(answered, { insert: [{ at: 1, message: reply('one') }] });
  assert.deepEqual(answered.sessions, {}, 'an answer without its question would be left out of the briefing');
  const steps = { messages: [user('1'), { role: 'tool', event: {} }, { role: 'tool', event: {} }], sessions: { claude: { seen: 2 } } };
  insertWords(steps, { insert: [{ at: 3, message: reply('one') }] });
  assert.deepEqual(steps.sessions, {}, 'also behind its steps');
  const title = insertWords(chat(), { title: { title: '' } });
  assert.deepEqual([title.title, Object.keys(title.sessions).length, title.externalSource.path], [undefined, 2, 'x'], 'a new title is no reason to start over');
  // An answer that was cut off there and is finished now.
  const cut = chat();
  Object.assign(cut.messages[2], { interrupted: true, interruptionReason: 'other_computer', undo: 1 });
  const whole = insertWords(cut, { change: [{ at: 2, message: { role: 'assistant', text: 'whole' } }] }).messages[2];
  assert.deepEqual([whole.text, whole.interrupted, whole.interruptionReason, whole.undo], ['whole', undefined, undefined, 1]);
  // The next agent starts reading at the summary.
  const compacted = { messages: [user('1'), user('Compact session', { compact: true }), reply('Summary', { compact: true, checkpoint: true, compactContext: 'kept' }), user('9')] };
  insertWords(compacted, { insert: [{ at: 1, message: user('early news') }, { at: 5, message: user('late news') }] });
  assert.match(compacted.messages[3].compactContext, /^Said on another computer[^]*User: early news\n\nkept$/);
  const old = chat().messages;
  assert.deepEqual(newWords(old, [...old, { role: 'tool', event: {} }]), []);
  assert.deepEqual(newWords(old, [...old, user('6')]).map(({ text }) => text), ['6']);
  assert.deepEqual(newWords(old, old.map((message) => (message.text === '2' ? { ...message, text: '2, corrected' } : message))).map(({ text }) => text), ['2, corrected']);
});

test('says only what matters about where a chat was', () => {
  assert.equal(arrivalNotice({ device: 'Laptop', code: { changed: 0 }, here: { hasCommit: true } }), '');
  assert.match(arrivalNotice({ device: 'Laptop', code: { changed: 3 }, here: { hasCommit: false } }), /3 changed files and its latest commit are only on Laptop/);
  assert.match(arrivalNotice({ device: 'Laptop', code: { commit: 'a' }, here: { hasCommit: true, head: 'b' } }), /on another commit there/);
  assert.match(arrivalNotice({ device: 'Laptop', project: 'Lamp', projectMissing: true }), /“Lamp” is not in the list/);
  assert.equal(arrivalBrief(null), '');
  assert.match(arrivalBrief({ device: 'Laptop', code: { branch: 'main', commit: 'a'.repeat(40), changed: 0 }, here: { hasCommit: true, head: 'b'.repeat(40) } }), /another commit \(bbbbbbbbbbbb\)/);
});

/** A sync whose service answers from a script, with real timers. */
function scripted(t, answer, more = {}) {
  const calls = [];
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'clanker-sync-'));
  fs.mkdirSync(path.join(dir, 'chat-sync'));
  const sync = new ChatSync({ nodes: { call: async (_method, params) => { calls.push(params); return answer(params, calls.length); } }, store: { addWords: async () => true, written: async () => {}, dropUnchanged: () => true }, sessionDir: dir, device: 'Here', through: () => 'n1', ...more });
  t.after(() => { sync.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { sync, calls, dir };
}
const news = (id, more = {}) => ({ id, size: 1, mtimeMs: 1, name: 'Lamp', insert: [{ at: 0, message: user('new') }], change: [], ...more });
const nothing = { sent: 0, arrived: [], gone: [], left: 0, problems: [], chats: 0 };

test('a turn that ends behind another window is sent too', async (t) => {
  const { sync, calls } = scripted(t, () => nothing, { awake: () => false });
  sync.soon(0);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(calls.length, 0, 'nobody looks and nothing happened');
  sync.said();
  await until(() => calls.length === 1, 'the round', 5000);
});

test('what happens during a round gets one of its own', async (t) => {
  let go;
  const { sync, calls } = scripted(t, (_params, n) => (n === 1 ? new Promise((resolve) => { go = () => resolve(nothing); }) : nothing));
  const first = sync.round();
  sync.said();
  await new Promise((resolve) => setTimeout(resolve, 900));
  go();
  await first;
  await until(() => calls.length === 2, 'the second round', 1000);
});

test('what was just deleted here stays away', async (t) => {
  const added = [];
  const { sync, dir } = scripted(t, (_params, n) => (n === 1 ? { ...nothing, arrived: [news('c1'), news('c2')] } : nothing), { store: { addWords: async (id) => { added.push(id); return true; } } });
  fs.mkdirSync(path.join(dir, 'chat-sync', 'deleted'));
  fs.writeFileSync(sync.deletion('c2'), '');
  await sync.round();
  assert.deepEqual(added, ['c1']);
});

test('says which chat stays behind, and that the other computer is full', async (t) => {
  const answers = [{ problems: [{ title: 'Lamp', text: 'A file is missing.' }, { title: '', text: 'x' }] }, { problems: [], closed: { code: 'HUB_FULL', text: 'The disk of this computer is almost full.' } }];
  const { sync } = scripted(t, (_params, n) => ({ ...nothing, chats: 5, ...answers[n - 1] }));
  await sync.round();
  assert.equal(sync.status.problem, '2 chats could not be shared. “Lamp”: A file is missing.');
  await sync.round();
  assert.match(sync.status.problem, /^The computer that keeps your chats has no room left/);
  assert.equal(sync.status.chats, 5);
});

test('what an old computer still answers does not count after a change', async (t) => {
  let through = 'n1';
  const { sync } = scripted(t, async () => { through = 'n2'; throw new Error('gone'); }, { through: () => through });
  await sync.round();
  assert.equal(sync.status.problem, '');
});

test('a message written before the news could be read comes back once', async (t) => {
  const { sync } = scripted(t, (_params, n) => (n === 1 ? { ...nothing, arrived: [news('c1'), news('c3', { insert: [], title: { title: 'New' } })] } : nothing));
  await sync.round();
  assert.equal(await sync.fresh('c2'), true, 'another chat');
  assert.equal(await sync.fresh('c3'), true, 'only the title changed');
  assert.equal(await sync.fresh('c1'), false);
  assert.equal(await sync.fresh('c1'), true, 'the second time the person has seen it');
});

test('a message waits for the news also when another window is just asking', async (t) => {
  const { sync, calls, dir } = scripted(t, (_params, n) => (n < 3 ? { busy: true } : n === 3 ? { ...nothing, arrived: [news('c1', { mark: { n: 7 } })] } : nothing));
  assert.equal(await sync.fresh('c1'), false);
  assert.equal(calls.length, 4);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'chat-sync', 'known', 'c1.json'), 'utf8')), { n: 7 }, 'what arrived is noted at once');
});

test('what starts by itself waits until the network is back', async (t) => {
  const { sync, calls } = scripted(t, (_params, n) => { if (n < 3) throw new Error('no route'); return n === 3 ? { ...nothing, arrived: [news('c1', { whole: true })] } : nothing; });
  assert.equal(await sync.fresh('c1', { byItself: true }), false);
  assert.equal(calls.length, 3);
});

test('a round that was already under way may have asked too early', async (t) => {
  let go;
  const { sync } = scripted(t, (_params, n) => (n === 1 ? new Promise((resolve) => { go = () => resolve(nothing); }) : n === 2 ? { ...nothing, arrived: [news('c1', { whole: true })] } : nothing));
  void sync.round();
  const fresh = sync.fresh('c1');
  go();
  assert.equal(await fresh, false);
});

test('a chat that could not take the news a moment ago is asked for again', async (t) => {
  const store = { addWords: async () => calls.length > 1, written: async () => {} };
  const { sync, calls } = scripted(t, (_params, n) => (n < 3 ? { ...nothing, arrived: [news('c1', { whole: true })] } : nothing), { store });
  await sync.round();
  assert.equal(await sync.fresh('c1'), false);
  assert.deepEqual(calls.map(({ first }) => first), [undefined, 'c1'], 'and only for this one');
});

test('many chats come without a pause, and a busy one does not hold up the others', async (t) => {
  const { sync, calls } = scripted(t, (_params, n) => ({ ...nothing, left: 3 - Math.min(n, 3), arrived: n === 1 ? [news('busy', { whole: true }), news('c1', { whole: true })] : n < 4 ? [news(`c${n}`, { whole: true })] : [] }), { busy: (id) => id === 'busy' });
  await sync.round();
  assert.deepEqual(calls.map(({ skip }) => skip), [[], ['busy'], ['busy'], []], 'it has its turn again at the end');
});

test('a while after a failure a message asks again', async (t) => {
  const { sync, calls } = scripted(t, (_params, n) => { if (n === 1) throw new Error('no route'); return nothing; });
  await sync.round();
  await sync.fresh('c1');
  assert.equal(calls.length, 1, 'not right away');
  sync.failedAt -= 60_000;
  await sync.fresh('c1');
  assert.equal(calls.length, 2);
});

test('a message does not wait for the news of all other chats', async (t) => {
  const { sync, calls } = scripted(t, ({ first }, n) => ({ ...nothing, left: 40 - n, sent: 1, arrived: first ? [news('c1', { whole: true })] : [] }));
  const running = sync.round();
  assert.equal(await sync.fresh('c1'), false, 'also while a long round is under way');
  await running;
  assert.equal(calls[1].first, 'c1');
  assert.ok(calls.length <= 3, `${calls.length} questions`);
  assert.equal(sync.status.left, 39, 'Settings speaks of all chats');
  await sync.fresh('c2');
  assert.equal(calls.at(-1).first, 'c2', 'a round that did not get to all of them does not count');
});

test('two sides that never agree do not keep each other busy', async (t) => {
  const { sync, calls } = scripted(t, () => ({ ...nothing, arrived: [news('c1')] }));
  await sync.round();
  assert.equal(calls.length, 30);
});

test('what was said last goes out when the editor closes', async (t) => {
  const { sync, calls } = scripted(t, () => nothing);
  sync.leave();
  assert.deepEqual(calls.map((call) => call.leaving), [true]);
  sync.leave();
  assert.equal(calls.length, 1);
});

test('switched off while chats are put in place, it asks nobody any more', async (t) => {
  let through = 'n1';
  const store = { addWords: async () => { through = ''; return true; } };
  const { sync, calls } = scripted(t, () => ({ ...nothing, left: 5, arrived: [news('c1')] }), { store, through: () => through });
  await sync.round();
  assert.equal(calls.length, 1);
});

test('a chat that cannot be written here is named and then left alone for a while', async (t) => {
  let full = true;
  const store = { addWords: async () => { if (full) throw new Error('disk full'); return true; } };
  const { sync, calls } = scripted(t, ({ skip }) => (skip.length ? nothing : { ...nothing, arrived: [news('c1')] }), { store });
  for (let n = 0; n < 4; n++) await sync.round();
  assert.deepEqual(calls.map(({ skip }) => skip.length), [0, 0, 0, 1]);
  assert.match(sync.status.problem, /“Lamp” could not be shared: It cannot be saved on this computer \(disk full\)/);
  sync.unsaved.get('c1').until = 0;
  full = false;
  sync.nodes.call = async () => (sync.unsaved.size ? { ...nothing, arrived: [news('c1')] } : nothing);
  await sync.round();
  assert.equal(sync.status.problem, '', 'and it is forgotten once it worked');
});
