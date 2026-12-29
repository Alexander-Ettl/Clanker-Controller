'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { WorkspaceSync, mergeQueueState, mergeSchedulerTasks, exportAttachmentMeta } = require('../lib/live-workspace-sync.ts');
const { SchedulerQueue, ownedHere } = require('../lib/scheduler-queue.ts');

test('mergeQueueState merges LWW edits, honors tombstones, and preserves local attachment paths', () => {
  const local = {
    turns: [
      { id: 'q1', text: 'Run all tests', attachments: ['C:\\Dev\\shot.png'], syncedUpdatedAt: 1000, queued: true },
      { id: 'q2', text: 'Deploy build', syncedUpdatedAt: 1000, queued: true },
    ],
    paused: false,
    order: ['turn:q1', 'turn:q2'],
    pausedAt: 1000,
    orderAt: 1000,
    tombstones: new Map(),
  };

  // Phone edits q1 text (without attachment paths), deletes q2, pauses queue, and adds q3.
  const remote = {
    paused: true,
    pausedAt: 2000,
    order: ['turn:q3', 'turn:q1'],
    orderAt: 2000,
    turns: {
      q1: { id: 'q1', text: 'Run ONLY unit tests', updatedAt: 2000, device: 'iPhone' },
      q2: { id: 'q2', text: '', deleted: true, deletedAt: 2001, updatedAt: 2001 },
      q3: { id: 'q3', text: 'Check logs first', updatedAt: 2002, device: 'iPhone' },
    },
  };

  const merged = mergeQueueState(local, remote);
  assert.equal(merged.changed, true);
  assert.equal(merged.paused, true);
  assert.deepEqual(merged.turns.map((t) => t.id), ['q3', 'q1']);
  assert.equal(merged.turns[1].text, 'Run ONLY unit tests');
  assert.deepEqual(merged.turns[1].attachments, ['C:\\Dev\\shot.png'], 'local attachment paths preserved');

  // Stale peer resending q2 with older timestamp cannot resurrect tombstoned turn.
  const stale = mergeQueueState(
    { turns: merged.turns, paused: merged.paused, order: merged.order, pausedAt: merged.pausedAt, orderAt: merged.orderAt, tombstones: local.tombstones },
    { turns: { q2: { id: 'q2', text: 'Zombie', updatedAt: 1500 } } },
  );
  assert.equal(stale.changed, false);
  assert.deepEqual(stale.turns.map((t) => t.id), ['q3', 'q1']);
});

test('mergeSchedulerTasks preserves ownerComputer, local staged attachments, and prevents double-dispatch', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ws-sched-'));
  try {
    const queue = new SchedulerQueue({
      workspaceDir: tmp,
      sessionDir: path.join(tmp, 'session'),
      computerId: () => 'comp-desktop',
      deviceName: () => 'Desktop PC',
    });
    const img = path.join(tmp, 'spec.png');
    fs.writeFileSync(img, Buffer.from([137, 80, 78, 71]));

    const created = await queue.enqueue({
      model: 'claude',
      prompt: 'Audit CSS',
      dispatchTrigger: 'fixed-time',
      dispatchTime: '2026-12-30T03:00:00Z',
    }, [img]);
    assert.equal(created.ownerComputer, 'comp-desktop');
    assert.equal(created.ownerDevice, 'Desktop PC');
    assert.equal(ownedHere(created, 'comp-desktop'), true);
    assert.equal(ownedHere(created, 'comp-laptop'), false, 'laptop must not auto-dispatch desktop task');

    // Phone edits prompt text and creates a brand-new unowned scheduled task.
    const changed = await queue.mergeSynced({
      order: ['sched_phone', created.id],
      orderAt: Date.now() + 5000,
      tasks: [
        {
          id: created.id,
          model: 'claude',
          prompt: 'Audit CSS and tokens',
          dispatchTrigger: 'fixed-time',
          dispatchTime: '2026-12-30T03:00:00Z',
          status: 'pending',
          updatedAt: Date.now() + 5000,
        },
        {
          id: 'sched_phone',
          model: 'codex',
          prompt: 'Run nightly check',
          dispatchTrigger: 'quota-reset',
          status: 'pending',
          ownerComputer: '',
          updatedAt: Date.now() + 5001,
        },
      ],
    });
    assert.equal(changed, true);
    const list = await queue.getQueue();
    assert.deepEqual(list.map((t) => t.id), ['sched_phone', created.id]);
    assert.equal(list[1].prompt, 'Audit CSS and tokens');
    assert.equal(list[1].attachments.length, 1, 'local staged attachment survives remote text edit');
    assert.equal(list[1].ownerComputer, 'comp-desktop');
    assert.equal(ownedHere(list[0], 'comp-desktop'), true, 'unowned phone-created task can be dispatched by PC');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('WorkspaceSync batches queue/draft/presence pushes, emits tombstones, and filters private chats', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-ws-sync-'));
  const sent = [];
  const remoteQueues = [];
  const remoteDrafts = [];
  const presenceUpdates = [];
  try {
    const sync = new WorkspaceSync({
      nodes: {
        call: async (method, payload) => {
          sent.push({ method, payload });
          if (payload.op === 'poll') {
            return {
              epoch: 'e1',
              rev: 2,
              presenceRev: 2,
              unchanged: false,
              delta: {
                queues: { 'c-pub': { chatId: 'c-pub', computer: 'other-pc', turns: { q9: { id: 'q9', text: 'From laptop', updatedAt: 5000 } } } },
                drafts: { 'c-pub': { chatId: 'c-pub', computer: 'other-pc', device: 'Laptop', text: 'Draft from laptop', updatedAt: 5001 } },
                presence: [{ computer: 'other-pc', device: 'Laptop', chatId: 'c-pub', typing: true }],
              },
            };
          }
          return { rev: 1, presenceRev: 1, epoch: 'e1', changed: true };
        },
      },
      sessionDir: tmp,
      device: 'Desktop PC',
      through: () => 'hub-1',
      isPrivateChat: (id) => id === 'c-secret',
      isPrivateProject: (id) => id === 'p-secret',
      onRemoteQueue: (id, q) => remoteQueues.push({ id, q }),
      onRemoteDraft: (id, d) => remoteDrafts.push({ id, d }),
      onPresence: (peers) => presenceUpdates.push(peers),
      longPollWaitMs: 0,
      idlePollMs: 60_000,
    });

    // Private chat is completely ignored.
    sync.pushQueue('c-secret', { turns: [{ id: 's1', text: 'Secret' }], paused: false, order: [] }, { immediate: true });
    sync.pushDraft('c-secret', 'Top secret', { immediate: true });
    await sync.flushNow();
    assert.equal(sent.length, 0);

    // Public chat queue + draft + presence batch into one compact RPC.
    sync.pushQueue('c-pub', { turns: [{ id: 'q1', text: 'First', attachments: ['C:\\img.png'] }], paused: false, order: ['turn:q1'] }, { immediate: true });
    sync.pushDraft('c-pub', 'Hello world', { immediate: true });
    sync.updatePresence({ chatId: 'c-pub', typing: true });
    await sync.flushNow();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].method, 'clanker/nodes.workspace');
    assert.equal(sent[0].payload.queues[0].turns[0].attachments[0].name, 'img.png');
    assert.equal(sent[0].payload.drafts[0].text, 'Hello world');
    assert.equal(sent[0].payload.presence.typing, true);

    // Removing q1 emits a delete tombstone automatically.
    sync.pushQueue('c-pub', { turns: [], paused: false, order: [] }, { immediate: true });
    await sync.flushNow();
    assert.equal(sent[1].payload.queues[0].turns[0].id, 'q1');
    assert.equal(sent[1].payload.queues[0].turns[0].deleted, true);

    // Poll delivers remote queue, draft, and presence callbacks.
    await sync.pollNow();
    assert.equal(remoteQueues.length, 1);
    assert.equal(remoteDrafts[0].d.text, 'Draft from laptop');
    assert.equal(presenceUpdates.at(-1)[0].device, 'Laptop');
    sync.dispose();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('exportAttachmentMeta strips raw OS paths and preserves safe metadata', () => {
  const meta = exportAttachmentMeta(
    [{ absolutePath: 'C:\\Users\\alex\\secret\\diagram.png', size: 1234, mimeType: 'image/png' }, '/home/alex/notes.md'],
    'Desktop PC',
  );
  assert.deepEqual(meta, [
    { name: 'diagram.png', size: 1234, mimeType: 'image/png', originDevice: 'Desktop PC' },
    { name: 'notes.md', size: 0, mimeType: '', originDevice: 'Desktop PC' },
  ]);
});
