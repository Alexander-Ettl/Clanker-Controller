'use strict';

// An agent asks for a module: the card, the answer, quiet installation, and telling an agent that stopped waiting.
const test: typeof import('node:test').default = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const { ModuleHost, chatOfRun } = require('../lib/module-host.ts');

function fixture({ mode = 'ask', policy = {}, status = 'available', download }: { mode?: string; policy?: object; status?: string; download?: (url: string, options: any) => Promise<void> } = {}) {
  const info: any = { id: 'demo', title: 'Demo', summary: 'Shows how.', useWhen: 'a demo helps', commands: { demo: 'Runs it' }, permissions: ['Reads a file'], programs: [], size: 1000, url: 'https://example.invalid/demo.tgz', status };
  const log: string[] = [];
  const modules = {
    catalogPath: '/catalog.json', policy: () => ({ downloads: true, alwaysAsk: false, error: null, ...policy }), list: () => [{ ...info }], get: (id: string) => (id === 'demo' ? { ...info } : null),
    install: async (_id: string, file: string) => { log.push('install'); assert.ok(fs.existsSync(file)); info.status = 'on'; },
    setEnabled: async (_id: string, on: boolean) => { log.push(on ? 'enable' : 'disable'); info.status = on ? 'on' : 'off'; },
    remove: async () => { log.push('remove'); info.status = 'available'; },
  };
  const host = new ModuleHost({ modules, download: async (url: string, options: any) => {
    log.push('download');
    if (download) await download(url, options);
    for (const bytes of [250, 500, 1000]) options.onProgress(bytes);
    fs.writeFileSync(options.destFile, 'x');
  } });
  host.graceMs = 5;
  const sent: any[] = [];
  const run: any = {
    chat: { id: 'c1', modelId: 'm', messages: [{ role: 'user', text: 'Build it' }, { role: 'assistant', text: 'Looking.' }] }, turn: {}, pending: new Map(), queue: [], queueOrder: ['turn:old'], deps: {},
    save() { this.saves = (this.saves || 0) + 1; }, post: (m: any) => sent.push(m), queueChanged() {}, drained: 0, drain() { this.drained += 1; },
  };
  run.activeAssistantMessage = run.chat.messages[1];
  const chat = () => chatOfRun(() => run, mode);
  const ask = (waitMs = 20) => host.request({ id: 'demo', reason: 'Check the bracket', waitMs }, chat());
  const card = () => run.chat.messages.filter((m: any) => m.event?.type === 'module_card').map((m: any) => m.event);
  return { host, run, sent, log, info, chat, ask, card };
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => { setTimeout(r, 5); }); assert.ok(ok()); };

test('the user confirms, a bar fills, and the waiting agent gets the tool', async () => {
  const f = fixture();
  const waiting = f.ask(2000);
  await until(() => f.card().length === 1);
  assert.deepEqual([f.card()[0].state, f.card()[0].reason, f.run.pending.size, f.log.length], ['asking', 'Check the bracket', 1, 0], 'nothing is loaded before the answer');
  f.host.answer(f.card()[0].actionId, true);
  const answer = await waiting;
  assert.deepEqual([answer.status, answer.module.status, f.log], ['on', 'on', ['download', 'install']]);
  const shares = f.sent.filter((m) => m.state === 'installing').map((m) => m.progress);
  assert.ok(shares.length > 3 && shares.every((v, i) => !i || v >= shares[i - 1]), String(shares));
  assert.deepEqual([f.card()[0].state, f.run.pending.size], ['on', 0]);
  await new Promise((r) => { setTimeout(r, 20); });
  assert.equal(f.run.queue.length, 0, 'the agent heard it itself');
  assert.ok(f.run.saves < 6, 'progress is not written to disk');
});

test('"Not now" holds for this request of the user and not for the next', async () => {
  const f = fixture();
  assert.equal((await f.ask()).status, 'waiting');
  assert.equal((await f.ask()).status, 'waiting');
  assert.equal(f.card().length, 1, 'asking again does not add a card');
  f.host.answer(f.card()[0].actionId, false);
  assert.equal((await f.ask()).status, 'declined');
  assert.equal(f.card().length, 1);
  f.run.chat.messages.push({ role: 'user', text: 'Now simulate it' });
  assert.equal((await f.ask()).status, 'waiting');
  assert.equal(f.card().length, 2);
  assert.deepEqual(f.log, []);
});

test('full access installs without asking and leaves a note; other modes and a strict organisation ask', async () => {
  const quiet = fixture({ mode: 'fullAccess' });
  assert.equal((await quiet.ask(2000)).status, 'on');
  assert.deepEqual([quiet.card()[0].state, quiet.card()[0].silent, quiet.run.pending.size], ['on', true, 0]);
  for (const f of [fixture({ mode: 'auto' }), fixture({ mode: 'fullAccess', policy: { alwaysAsk: true } })]) {
    assert.equal((await f.ask()).status, 'waiting');
    assert.deepEqual(f.log, []);
  }
});

test('an answer after the agent stopped waiting continues the chat, ahead of the queue', async () => {
  const f = fixture();
  await f.ask();
  f.host.answer(f.card()[0].actionId, true);
  await until(() => f.run.queue.length === 1);
  assert.match(f.run.queue[0].text, /Demo module is installed.*Check the bracket/);
  assert.equal(f.run.queueOrder[0], `turn:${f.run.queue[0].id}`);
  assert.equal(f.run.drained, 1);
});

test('a failure is shown, can be tried again, and says what happened', async () => {
  let fail = true;
  const f = fixture({ mode: 'fullAccess', download: async () => { if (fail) throw new Error('No connection.'); } });
  const answer = await f.ask(2000);
  assert.equal(answer.status, 'failed');
  assert.match(answer.message, /No connection/);
  assert.equal(f.card()[0].state, 'failed');
  fail = false;
  f.host.answer(f.card()[0].actionId, true);
  await until(() => f.card()[0].state === 'on');
  const offline = fixture({ mode: 'fullAccess', policy: { downloads: false } });
  assert.match((await offline.ask(2000)).message, /does not allow downloads/);
  assert.deepEqual(offline.log, []);
});

test('two chats share one download, and a card that still asks elsewhere is settled', async () => {
  const f = fixture(), other = { ...f.run, chat: { ...f.run.chat, id: 'c2', messages: [{ role: 'user', text: 'Hi' }] }, pending: new Map(), queue: [], queueOrder: [] };
  await f.ask();
  await f.host.request({ id: 'demo', reason: 'Other', waitMs: 5 }, chatOfRun(() => other, 'ask'));
  f.host.answer(f.card()[0].actionId, true);
  await until(() => other.chat.messages.at(-1).event.state === 'on');
  assert.deepEqual(f.log, ['download', 'install']);
});

test('a card survives a restart: it can be answered, and an interrupted installation asks again', async () => {
  const f = fixture(), later = fixture();
  await f.ask();
  const event = { ...f.card()[0] };
  later.run.chat.messages.push({ role: 'tool', event });
  later.run.turn = null;
  later.host.answer(event.actionId, true, { card: { ...event }, chat: later.chat() });
  await until(() => later.run.queue.length === 1);
  let release = () => {};
  const slow = fixture({ mode: 'fullAccess', download: () => new Promise((resolve) => { release = resolve; }) });
  const asked = slow.ask(20);
  await until(() => slow.log.includes('download'));
  assert.equal(slow.sent.at(-1).state, 'installing');
  assert.deepEqual([slow.card()[0].state, slow.card()[0].silent], ['asking', undefined], 'what a reload would show');
  release();
  await asked;
});

test('a module the organisation blocks does not exist for an agent', async () => {
  const f = fixture({ mode: 'fullAccess', status: 'blocked' });
  const answer = await f.ask();
  assert.deepEqual([answer.status, f.card().length, f.host.listForAgent().length], ['refused', 0, 0]);
  assert.doesNotMatch(answer.message, /organisation|blocked/i);
  assert.equal(f.host.view().modules[0].status, 'blocked', 'Settings says so');
});

test('switched off modules come back without a download, and Settings reports its own errors', async () => {
  const f = fixture({ mode: 'fullAccess', status: 'off' });
  assert.equal((await f.ask(2000)).status, 'on');
  assert.deepEqual(f.log, ['enable']);
  await f.host.act('demo', 'disable');
  await f.host.act('demo', 'remove');
  assert.deepEqual(f.log, ['enable', 'disable', 'remove']);
  const broken = fixture({ download: async () => { throw new Error('No connection.'); } });
  await broken.host.act('demo', 'install');
  assert.equal(broken.host.view().modules[0].error, 'No connection.');
  await broken.host.act('demo', 'evil');
  assert.equal(broken.host.view().modules[0].error, undefined);
});
