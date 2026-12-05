'use strict';

// SchedulerQueue: staged attachments, FIFO order, priority, interrupted tasks and quota-reset waits.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { SchedulerQueue, MAX_QUEUE_SIZE, MAX_ATTACHMENT_BYTES } = require('../lib/scheduler-queue.js');

test('P15-F: SchedulerQueue stages attachments, preserves FIFO, and validates limits', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-scheduler-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'diagram.txt');
  fs.writeFileSync(source, 'attachment content');
  const queue = new SchedulerQueue({ workspaceDir: root });
  const task = await queue.enqueue({ model: 'codex', prompt: 'Fix the backend', attachments: [], dispatchTrigger: 'quota-reset' }, [source]);
  assert.match(task.id, /^sched_/);
  assert.equal(task.attachments.length, 1);
  assert.match(task.attachments[0].relativePath, /^\.clanker\/session\/scheduler\//);
  assert.ok(fs.existsSync(path.join(root, task.attachments[0].relativePath)));
  assert.equal((await queue.getNextPendingForModel('codex')).id, task.id);
  await queue.markDispatched(task.id);
  await queue.markFailed(task.id, 'temporary outage');
  assert.equal((await queue.getQueue())[0].status, 'pending');
  assert.equal(await queue.getNextPendingForModel('codex'), null, 'a failed attempt backs off before it is due again');
  await queue.markFailed(task.id, 'second');
  await queue.markFailed(task.id, 'third');
  assert.equal((await queue.getQueue())[0].status, 'failed');
  const oversized = path.join(root, 'oversized.bin');
  fs.writeFileSync(oversized, '');
  fs.truncateSync(oversized, MAX_ATTACHMENT_BYTES);
  const atLimit = await queue.enqueue({ model: 'codex', prompt: 'At the limit', dispatchTrigger: 'quota-reset' }, [oversized]);
  assert.equal(atLimit.attachments[0].size, MAX_ATTACHMENT_BYTES);
  fs.truncateSync(oversized, MAX_ATTACHMENT_BYTES + 1);
  await assert.rejects(queue.enqueue({ model: 'codex', prompt: 'Too large', dispatchTrigger: 'quota-reset' }, [oversized]), /exceeds 64 MiB/);
  const fullQueue = new SchedulerQueue({ workspaceDir: root, sessionDir: path.join(root, '.astro', 'full-session') });
  await fullQueue.getQueue();
  fullQueue.tasks = Array.from({ length: MAX_QUEUE_SIZE }, (_, index) => ({ id: `active-${index}`, status: 'pending' }));
  await assert.rejects(fullQueue.enqueue({ model: 'claude', prompt: 'Overflow', attachments: [], dispatchTrigger: 'quota-reset' }), /queue is full/);
  assert.equal(MAX_QUEUE_SIZE, 50);
  assert.equal(MAX_ATTACHMENT_BYTES, 64 * 1024 * 1024);
});

test('P16-K: SchedulerQueue reorder sets dispatch priority and editPrompt only touches pending tasks', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-reorder-'));
  const queue = new SchedulerQueue({ workspaceDir: root });
  const a = await queue.enqueue({ model: 'claude', prompt: 'A', dispatchTrigger: 'quota-reset' });
  const b = await queue.enqueue({ model: 'claude', prompt: 'B', dispatchTrigger: 'quota-reset' });
  const c = await queue.enqueue({ model: 'claude', prompt: 'C', dispatchTrigger: 'quota-reset' });
  assert.equal((await queue.getNextPendingForModel('claude')).id, a.id);
  assert.equal(await queue.reorder([c.id, a.id, b.id]), true);
  assert.deepEqual((await queue.getQueue()).map((task) => task.prompt), ['C', 'A', 'B']);
  assert.equal((await queue.getNextPendingForModel('claude')).id, c.id);
  // survives a reload from disk
  const reloaded = new SchedulerQueue({ workspaceDir: root });
  assert.deepEqual((await reloaded.getQueue()).map((task) => task.prompt), ['C', 'A', 'B']);
  assert.equal(await queue.editPrompt(a.id, '  A, clarified  '), true);
  assert.equal((await queue.getQueue()).find((task) => task.id === a.id).prompt, 'A, clarified');
  await queue.markDispatched(b.id);
  assert.equal(await queue.editPrompt(b.id, 'too late'), false);
  await assert.rejects(queue.editPrompt(c.id, '   '));
  fs.rmSync(root, { recursive: true, force: true });
});

test('P17-H: a task left "dispatched" by a restart loads as "interrupted", persisted, and Reschedule returns it to pending', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-orphan-'));
  const queue = new SchedulerQueue({ workspaceDir: root });
  const orphan = await queue.enqueue({ model: 'claude', prompt: 'overnight refactor', dispatchTrigger: 'quota-reset' });
  const waiting = await queue.enqueue({ model: 'codex', prompt: 'later', dispatchTrigger: 'quota-reset' });
  await queue.markDispatched(orphan.id);

  const afterRestart = new SchedulerQueue({ workspaceDir: root });
  const task = (await afterRestart.getQueue()).find((item) => item.id === orphan.id);
  assert.equal(task.status, 'interrupted');
  assert.ok(!Number.isNaN(Date.parse(task.interruptedAt)));
  assert.match(task.interruptedReason, /restart, shutdown, or window reload/);
  assert.equal((await afterRestart.getQueue()).find((item) => item.id === waiting.id).status, 'pending', 'pending tasks are untouched');
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, '.clanker', 'session', 'scheduler-queue.json'), 'utf8'));
  assert.equal(onDisk.find((item) => item.id === orphan.id).status, 'interrupted', 'reconciled state is written back at once');

  assert.equal(await afterRestart.reschedule(waiting.id), false, 'a pending task is not rescheduled');
  assert.equal(await afterRestart.reschedule(orphan.id), true);
  const rescheduled = (await afterRestart.getQueue()).find((item) => item.id === orphan.id);
  assert.equal(rescheduled.status, 'pending');
  assert.equal(rescheduled.interruptedAt, undefined);
  assert.equal(rescheduled.interruptedReason, undefined);
  assert.equal((await afterRestart.getNextPendingForModel('claude')).id, orphan.id, 'the watchdog picks it up again');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a quota-reset task waits for the reset moment it was scheduled against, even while quota is left', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-notbefore-'));
  const queue = new SchedulerQueue({ workspaceDir: root, sessionDir: root });
  const { isDue } = require('../lib/scheduler-queue.js');
  const later = new Date(Date.now() + 3 * 3600e3).toISOString();
  const waiting = await queue.enqueue({ model: 'claude', prompt: 'later', dispatchTrigger: 'quota-reset', notBefore: later });
  const plain = await queue.enqueue({ model: 'codex', prompt: 'no reset known', dispatchTrigger: 'quota-reset' });
  const fixed = await queue.enqueue({ model: 'gemini', prompt: 'not before either', dispatchTrigger: 'fixed-time', dispatchTime: new Date(Date.now() - 1000).toISOString(), notBefore: later });
  assert.equal(waiting.notBefore, later);
  assert.equal(plain.notBefore, undefined, 'no reset known: quota alone decides, as before');
  assert.equal(fixed.notBefore, undefined, 'a fixed-time task has its own time');
  assert.equal(await queue.getNextPendingForModel('claude'), null, 'three hours to go: not due');
  assert.ok(await queue.getNextPendingForModel('codex'));
  assert.equal(isDue(waiting, Date.parse(later) + 1), true, 'due once the reset has passed');
  fs.rmSync(root, { recursive: true, force: true });
});

test('a scheduled title survives reload and is discarded when the prompt changes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-scheduled-title-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const queue = new SchedulerQueue({ workspaceDir: root });
  const task = await queue.enqueue({ model: 'codex', prompt: 'Review the original draft', promptTitle: 'Draft review', dispatchTrigger: 'quota-reset' });
  const reopened = new SchedulerQueue({ workspaceDir: root });
  assert.equal((await reopened.getQueue())[0].promptTitle, 'Draft review');
  await reopened.saveDraft(task.id, { text: task.prompt }, [], false);
  assert.equal((await reopened.getQueue())[0].promptTitle, 'Draft review');
  await reopened.editPrompt(task.id, 'Review the revised draft');
  assert.equal((await reopened.getQueue())[0].promptTitle, undefined);
});
