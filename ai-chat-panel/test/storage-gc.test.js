'use strict';

// lib/storage-gc.js: the storage sweep keeps anything a chat or task still references.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

test('storage sweep removes only old, unreferenced attachments and finished tasks\' staging', () => {
  const { sweepStorage, GRACE_MS } = require('../lib/storage-gc.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-chat-panel-gc-'));
  const now = Date.now();
  const old = new Date(now - GRACE_MS - 1000);
  const put = (rel, text, when) => { const file = path.join(root, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); fs.utimesSync(file, when, when); };
  put('attachments/1_inchat.png', 'x', old);
  put('attachments/2_inqueue.png', 'x', old);
  put('attachments/3_orphan.png', 'x', old);
  put('attachments/4_young.png', 'x', new Date(now));
  put('chats/1_a.json', JSON.stringify({ messages: [{ attachments: [path.join('C:', 's', 'attachments', '1_inchat.png')] }] }), old);
  const day = 864e5;
  const tasks = [
    { id: 'sched_done', status: 'done', completedAt: new Date(now - GRACE_MS - day).toISOString(), attachments: ['2_inqueue.png'] },
    { id: 'sched_fresh_done', status: 'done', completedAt: new Date(now - day).toISOString() },
    { id: 'sched_pending', status: 'pending' },
    { id: 'sched_failed', status: 'failed', completedAt: new Date(now - GRACE_MS - day).toISOString() },
  ];
  put('scheduler-queue.json', JSON.stringify(tasks), old);
  for (const id of ['sched_done', 'sched_fresh_done', 'sched_pending', 'sched_failed']) put(`scheduler/${id}/attachments/f.txt`, 'x', old);
  put('scheduler/sched_gone/attachments/f.txt', 'x', old);
  fs.utimesSync(path.join(root, 'scheduler/sched_gone'), old, old);
  fs.utimesSync(path.join(root, 'scheduler/sched_fresh_done'), old, old);

  const removed = sweepStorage(root, { now });
  const left = (dir) => fs.readdirSync(path.join(root, dir)).sort();
  assert.deepEqual(left('attachments'), ['1_inchat.png', '2_inqueue.png', '4_young.png'], 'only the old orphan goes: used by a chat, named in the queue, or too young stay');
  assert.deepEqual(left('scheduler'), ['sched_failed', 'sched_fresh_done', 'sched_pending'], 'finished-long-ago and vanished tasks lose their staging; pending, failed and recent ones keep it');
  assert.equal(removed.attachments, 1);
  assert.equal(removed.staging, 2);
  assert.doesNotThrow(() => sweepStorage(path.join(root, 'does-not-exist')));
  fs.rmSync(root, { recursive: true, force: true });
});
