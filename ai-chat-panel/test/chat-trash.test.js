'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChatRecovery } = require('../lib/chat-recovery.js');
const { ChatStore, DELETED_RETENTION_MS } = require('../lib/chat-store.js');
const { sweepStorage } = require('../lib/storage-gc.js');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-trash-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const session = path.join(root, 'session');
  const archive = path.join(root, 'recovery');
  const open = () => {
    const recovery = new ChatRecovery(session, archive);
    return { recovery, store: new ChatStore(session, recovery) };
  };
  return { root, session, archive, open };
}

test('deleted chats stay recoverable for 7 days and restore cleanly with ChatRecovery', async (t) => {
  const { open } = fixture(t);
  const { recovery, store } = open();
  const baseNow = Date.parse('2026-11-01T12:00:00Z');
  const chat = store.save({
    ...store.create(),
    title: 'Important architecture notes',
    customTitle: true,
    messages: [
      { role: 'user', text: 'Keep these design notes', at: '2026-11-01T11:55:00Z' },
      { role: 'assistant', agent: 'claude', text: 'Saved every constraint.', at: '2026-11-01T11:56:00Z' },
    ],
  });
  await recovery.flush();

  assert.equal(store.delete(chat.id, baseNow), true);
  assert.equal(store.load(chat.id), null);
  assert.equal(store.list().length, 0);

  const deleted = store.listDeleted(null, baseNow + 60_000);
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].id, chat.id);
  assert.equal(deleted[0].title, 'Important architecture notes');
  assert.equal(deleted[0].messageCount, 2);
  assert.equal(Date.parse(deleted[0].expiresAt) - Date.parse(deleted[0].deletedAt), DELETED_RETENTION_MS);

  const restored = store.restoreDeleted(chat.id, baseNow + 3 * 24 * 60 * 60 * 1000);
  assert.ok(restored);
  assert.equal(restored.title, 'Important architecture notes');
  assert.equal(restored.messages.length, 2);
  assert.equal(restored.messages[1].text, 'Saved every constraint.');
  assert.equal(store.listDeleted(null, baseNow + 3 * 24 * 60 * 60 * 1000).length, 0);
  await recovery.flush();

  const restarted = open();
  assert.equal(restarted.store.list().length, 1);
  assert.equal(restarted.store.load(chat.id).messages[1].text, 'Saved every constraint.');
});

test('trashed chats expire after 7 days and support purge and emptyTrash', (t) => {
  const { open } = fixture(t);
  const { store } = open();
  const t0 = Date.parse('2026-11-01T12:00:00Z');
  const c1 = store.save({ ...store.create(), title: 'Older deleted', messages: [{ role: 'user', text: 'One' }] });
  const c2 = store.save({ ...store.create(), title: 'Newer deleted', messages: [{ role: 'user', text: 'Two' }] });
  const c3 = store.save({ ...store.create(), title: 'Third deleted', messages: [{ role: 'user', text: 'Three' }] });

  store.delete(c1.id, t0);
  store.delete(c2.id, t0 + 2 * 24 * 60 * 60 * 1000);
  store.delete(c3.id, t0 + 2 * 24 * 60 * 60 * 1000);

  // At 7 days + 1ms after t0, c1 expires while c2 and c3 remain.
  const remaining = store.listDeleted(null, t0 + DELETED_RETENTION_MS + 1);
  assert.deepEqual(remaining.map((c) => c.id).sort(), [c2.id, c3.id].sort());
  assert.equal(store.restoreDeleted(c1.id, t0 + DELETED_RETENTION_MS + 1), null);

  assert.equal(store.purgeDeleted(c2.id), true);
  assert.deepEqual(store.listDeleted(null, t0 + DELETED_RETENTION_MS + 1).map((c) => c.id), [c3.id]);

  assert.equal(store.emptyTrash(), 1);
  assert.equal(store.listDeleted(null, t0 + DELETED_RETENTION_MS + 1).length, 0);
});

test('storage sweep keeps attachments referenced by recoverable trashed chats', (t) => {
  const { session, open } = fixture(t);
  const { store } = open();
  const attachmentsDir = path.join(session, 'attachments');
  fs.mkdirSync(attachmentsDir, { recursive: true });
  const attachedFile = path.join(attachmentsDir, 'keep-me.png');
  fs.writeFileSync(attachedFile, 'png bytes');
  const oldTime = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
  fs.utimesSync(attachedFile, oldTime, oldTime);

  const chat = store.save({
    ...store.create(),
    messages: [{ role: 'user', text: 'See image', attachments: [attachedFile] }],
  });
  store.delete(chat.id);

  const sweptWhileTrashed = sweepStorage(session);
  assert.equal(sweptWhileTrashed.attachments, 0);
  assert.equal(fs.existsSync(attachedFile), true);

  store.purgeDeleted(chat.id);
  const sweptAfterPurge = sweepStorage(session);
  assert.equal(sweptAfterPurge.attachments, 1);
  assert.equal(fs.existsSync(attachedFile), false);
});
