'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { handlePlaceMessage } = require('../lib/remote-place-actions.ts');
const { makeRemoteChatRun } = require('../lib/remote-chat-run.ts');

type Msg = Record<string, any>;

function makeRun(chatId: string, place: Msg | null) {
  const hosts = new Set<any>();
  const run: any = {
    chat: { id: chatId, ...(place ? { place } : {}) },
    label: place?.label || '',
    where: place ? `on ${place.label}` : 'here',
    hosts,
    post(message: Msg) {
      for (const host of hosts) host.panel.webview.postMessage(message);
    },
    placeMessage() {
      return { type: 'chatPlace', chatId, place };
    },
  };
  return run;
}

function makeHost(run: any) {
  const messages: Msg[] = [];
  const host: any = {
    run,
    messages,
    panel: { webview: { postMessage: (msg: Msg) => messages.push(msg) } },
    deps: {} as any,
    attach(next: any) {
      host.run?.hosts.delete(host);
      next.hosts.add(host);
      host.run = next;
    },
  };
  run.hosts.add(host);
  return host;
}

test('setPlace clears placeBusy on the newly attached run after setChatPlace swaps runs', async () => {
  const chatId = 'chat-move-1';
  const oldRun = makeRun(chatId, { nodeId: 'n1', label: 'Unraid server' });
  const hostA = makeHost(oldRun);
  const hostB = makeHost(oldRun);
  const runs = new Map<string, any>([[chatId, oldRun]]);

  const manager = {
    runs,
    async setChatPlace(id: string, nodeId: string | null) {
      assert.equal(id, chatId);
      assert.equal(nodeId, null);
      const next = makeRun(chatId, null);
      const attached = [...oldRun.hosts];
      oldRun.hosts.clear();
      runs.set(chatId, next);
      for (const h of attached) h.attach(next);
      return next;
    },
  };
  hostA.deps = { chatWindowManager: manager };
  hostB.deps = { chatWindowManager: manager };

  await handlePlaceMessage(hostA, { type: 'setPlace', chatId, nodeId: null }, {} as any);

  const busyA = hostA.messages.filter((m: Msg) => m.type === 'placeBusy').map((m: Msg) => m.text);
  const busyB = hostB.messages.filter((m: Msg) => m.type === 'placeBusy').map((m: Msg) => m.text);
  assert.deepEqual(busyA, ['Bringing the work from Unraid server here…', '']);
  assert.deepEqual(busyB, ['Bringing the work from Unraid server here…', '']);
});

test('setPlace clears placeBusy on remaining windows even if the initiating host switched chats mid-move', async () => {
  const chatId = 'chat-move-2';
  const otherChatId = 'chat-other';
  const oldRun = makeRun(chatId, { nodeId: 'n1', label: 'Unraid server' });
  const otherRun = makeRun(otherChatId, null);
  const hostA = makeHost(oldRun);
  const hostB = makeHost(oldRun);
  const runs = new Map<string, any>([[chatId, oldRun], [otherChatId, otherRun]]);

  const manager = {
    runs,
    async setChatPlace() {
      // Initiating window switches to another chat before setChatPlace finishes.
      hostA.attach(otherRun);
      const next = makeRun(chatId, null);
      const remaining = [...oldRun.hosts];
      oldRun.hosts.clear();
      runs.set(chatId, next);
      for (const h of remaining) h.attach(next);
      return next;
    },
  };
  hostA.deps = { chatWindowManager: manager };
  hostB.deps = { chatWindowManager: manager };

  await handlePlaceMessage(hostA, { type: 'setPlace', chatId, nodeId: null }, {} as any);

  const busyB = hostB.messages.filter((m: Msg) => m.type === 'placeBusy').map((m: Msg) => m.text);
  assert.deepEqual(busyB, ['Bringing the work from Unraid server here…', '']);
  assert.equal(hostA.messages.filter((m: Msg) => m.type === 'placeBusy' && m.chatId === otherChatId).length, 0);
});

test('work from another branch: a separate folder is offered first, this folder only when it is chosen', async () => {
  const conflict = () => Object.assign(new Error('One file was changed both here and on Unraid server: a.txt.'), { code: 'CONFLICTS', conflicts: ['a.txt'], apart: true });
  const go = async (answers: (string | undefined)[], message: Msg, fails: (options: Msg) => boolean, applied?: (options?: Msg) => Msg) => {
    const run = makeRun('chat-apart', { nodeId: 'n1', label: 'Unraid server' });
    run.applyResult = async (options?: Msg) => applied!(options);
    const host = makeHost(run);
    const moves: Msg[] = [];
    host.deps = { chatWindowManager: { runs: new Map([['chat-apart', run]]), async setChatPlace(_id: string, _node: null, options: Msg) { moves.push(options); if (fails(options)) throw conflict(); } } };
    const asked: string[][] = [];
    await handlePlaceMessage(host, { chatId: 'chat-apart', ...message }, { ask: async (_t: string, _d: string, ...choices: string[]) => { asked.push(choices); return answers.shift(); } } as any);
    return { moves, asked };
  };
  const home = { type: 'setPlace', nodeId: null };
  const plain = (options: Msg) => !Object.keys(options).length;
  let done = await go(['Use a separate folder'], home, plain);
  assert.deepEqual(done.moves, [{}, { worktree: true }]);
  assert.deepEqual(done.asked, [['Use a separate folder', 'Merge into this folder', 'Move without the changes']]);
  assert.deepEqual((await go(['Merge into this folder'], home, plain)).moves, [{}, { here: true }]);
  assert.deepEqual((await go([undefined], home, plain)).moves, [{}], 'nothing happens without an answer');

  const button = { type: 'placeAction', action: 'apply' };
  const calls: any[] = [];
  const applied = (options?: Msg) => { calls.push(options); return options?.here ? { applied: true } : { applied: false, conflicts: ['a.txt'], apart: true }; };
  done = await go(['Use a separate folder'], button, () => false, applied);
  assert.deepEqual([done.moves, calls.splice(0)], [[{ worktree: true }], [undefined]]);
  done = await go(['Merge into this folder'], button, () => false, applied);
  assert.deepEqual([done.moves, calls.splice(0)], [[], [undefined, { here: true }]]);
});

test('RemoteChatRun.stop clears startWaiting immediately when stopping during startTurn gate', () => {
  const posted: Msg[] = [];
  class FakeChatRun {
    chat: any;
    deps: any;
    queue: any[] = [];
    queuePaused = false;
    starting = false;
    startVersion = 0;
    turn: any = null;
    streamEngine = { dispose() {} };
    constructor(chat: any, deps: any) {
      this.chat = chat;
      this.deps = deps;
    }
    post(msg: Msg) { posted.push(msg); }
    pauseQueue() {}
  }
  const RemoteChatRun = makeRemoteChatRun(FakeChatRun, {
    workspaceTrusted: () => true,
    modelOption: () => null,
    defaultModel: () => null,
    favoriteAgents: () => [],
    promptFor: (_r: any, t: string) => t,
    permissionFor: () => 'ask',
    promptAllowed: async () => ({ blocked: false }),
    attachments: () => [],
    agentName: (a: string) => a,
    lastText: () => '',
    taskState: () => null,
    startClaudeSession: async () => '',
    geminiProject: () => '',
    startGemini: async () => {},
    allowPublic: async () => true,
    finishThought: () => null,
    log: { warn() {} },
  });

  const run = new RemoteChatRun(
    { id: 'chat-stop-1', messages: [], place: { nodeId: 'n1', label: 'Unraid server' } },
    { remoteNodes: { link: () => ({ watch() {}, unwatch() {} }) } },
  );
  run.starting = true;
  run.stop();
  assert.equal(run.starting, false);
  assert.deepEqual(
    posted.filter((m) => m.type === 'startWaiting'),
    [{ type: 'startWaiting', chatId: 'chat-stop-1', stage: null }],
  );
});
