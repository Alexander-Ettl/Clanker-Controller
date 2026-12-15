'use strict';

// Scenarios across modules: each module has its own tests, but past bugs sat in the hand-off between two of them
// (storage cleanup and the scheduler's reload). These drive the real modules together on a temp folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('./model-fixture.ts').seedModels();

const tempDir = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const YEAR = 365 * 24 * 3600 * 1000;

test('a waiting scheduled prompt keeps its image through a storage sweep and a window reload, and loses it only once finished', async t => {
  const { SchedulerQueue } = require('../lib/scheduler-queue.ts');
  const { sweepStorage } = require('../lib/storage-gc.ts');
  const root = tempDir(t, 'scenario-sweep-');
  const sessionDir = path.join(root, 'session');
  const image = path.join(root, 'screenshot.png');
  fs.writeFileSync(image, 'png-bytes');
  const options = { workspaceDir: root, sessionDir };

  const task = await new SchedulerQueue(options).enqueue({ model: 'claude', prompt: 'Fix the layout', dispatchTrigger: 'fixed-time', dispatchTime: '2099-01-01T00:00:00.000Z' }, [image]);
  const staged = task.attachments[0].absolutePath;
  fs.unlinkSync(image); // the composer's copy is gone; the queue must not rely on it

  const later = { now: Date.now() + YEAR };
  assert.equal(sweepStorage(sessionDir, later).staging, 0, 'a pending task\'s staging is still referenced');
  const reloaded = await new SchedulerQueue(options).getQueue();
  assert.equal(reloaded[0].status, 'pending', 'the reload does not report the image as missing');
  assert.equal(fs.readFileSync(staged, 'utf8'), 'png-bytes');

  const queue = new SchedulerQueue(options);
  await queue.markCompleted(task.id, 'done');
  const finished = (await queue.getQueue())[0];
  assert.equal(sweepStorage(sessionDir, { now: Date.parse(finished.completedAt) + YEAR }).staging, 1, 'a finished task\'s staging goes after the grace period');
  assert.ok(!fs.existsSync(staged));
  assert.equal((await new SchedulerQueue(options).getQueue())[0].status, 'done', 'and the finished task stays finished, not "attachment missing"');
});

test('a briefing for another CLI points into the transcript ChatStore wrote, and each pointer lands on the omitted text', t => {
  const { ChatStore } = require('../lib/chat-store.ts');
  const { buildHandoff } = require('../lib/chat-handoff.ts');
  const { sweepStorage } = require('../lib/storage-gc.ts');
  const dir = tempDir(t, 'scenario-briefing-');
  const store = new ChatStore(dir);
  const chat = store.create();
  const prose = (label, count) => Array.from({ length: count }, (_, i) => `${label} paragraph ${i}: ${'lorem ipsum '.repeat(12)}`).join('\n');
  chat.messages = [
    { role: 'user', text: `Plan the migration\n${prose('request', 120)}`, agent: 'claude' },
    { role: 'assistant', text: prose('claude answer', 150), agent: 'claude' },
    { role: 'user', text: 'Now continue on Codex', agent: 'codex' },
  ];
  store.save(chat);
  const transcript = store.transcript(chat);

  const handoff = buildHandoff(chat.messages, 'codex', { transcript });
  const pointers = [...handoff.matchAll(/full text: (.+?) line (\d+), turn (\d+)/g)].filter(m => m[1] !== '<file>');
  assert.ok(pointers.length >= 2, `the long request and the long answer were shortened (${pointers.length} pointers)`);
  sweepStorage(dir, { now: Date.now() + YEAR, graceMs: 0 });
  for (const [, file, line] of pointers) {
    assert.equal(path.resolve(file), transcript.file, 'the pointer names the file ChatStore wrote');
    const target = fs.readFileSync(file, 'utf8').split('\n')[Number(line) - 1];
    assert.ok(target && chat.messages.some(message => message.text.includes(target)), `line ${line} on disk is real chat text: ${target}`);
  }
});

test('a usage-limit notice spends that CLI at once, so Auto routes the next turn to another CLI until the reset', async () => {
  process.env.AI_CHAT_PANEL_QUOTA_CACHE = path.join(os.tmpdir(), `ai-chat-panel-scenario-quota-${process.pid}.json`);
  const { shapeQuotas, recordUsageLimit } = require('../lib/quota-bridge.ts');
  const { Router } = require('../lib/routing.ts');
  const soon = Math.floor(Date.now() / 1000) + 3600;
  let usage = {};
  const router = new Router({ getConfig: () => ({ router_mode: 'auto', tiers: ['deterministic'] }), secrets: { get: async () => '' }, store: { get: () => usage, set: value => { usage = value; } }, fetchImpl: async () => { throw new Error('no network in tests'); }, log() {} });
  const equal = [{ id: 'claude', agent: 'claude', effort: 'low', context: 10000, vision: true, complexity: 0.25 }, { id: 'codex', agent: 'codex', effort: 'low', context: 10000, vision: true, complexity: 0.25 }];
  // The last usage file still says Claude has plenty left; the limit notice arrived after it.
  const readings = { claude: { used: 10, remaining: 90, resetsAt: soon, windowMinutes: 300 }, codex: { used: 10, remaining: 90, resetsAt: soon, windowMinutes: 300 } };
  for (let i = 0; i < 3; i++) router.recordDestination('codex'); // balance alone would pick Claude
  assert.equal((await router.route({ prompt: 'Simple edit' }, equal, shapeQuotas(readings))).pick, 'claude');

  recordUsageLimit('claude', { resetsAtMs: soon * 1000 });
  const spent = shapeQuotas(readings);
  assert.equal(spent.claude.remaining, 0);
  assert.equal((await router.route({ prompt: 'Simple edit' }, equal, spent)).pick, 'codex');

  const afterReset = shapeQuotas({ ...readings, claude: { used: 0, remaining: 100, resetsAt: soon + 18000, windowMinutes: 300 } });
  assert.equal((await router.route({ prompt: 'Simple edit' }, equal, afterReset)).pick, 'claude', 'a fresh window after the reset ends the hold');
  fs.rmSync(process.env.AI_CHAT_PANEL_QUOTA_CACHE, { force: true });
});
