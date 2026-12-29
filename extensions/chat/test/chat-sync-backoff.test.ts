'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ChatSync } = require('../lib/chat-sync.ts');

function makeChatSync(callImpl: (...args: any[]) => Promise<any>) {
  const scheduled: number[] = [];
  const sync = new ChatSync({
    nodes: { call: callImpl },
    store: { list: () => [], load: () => null, written: async () => {} },
    sessionDir: '/tmp/clanker-chat-sync-backoff-test',
    device: 'Dev-Desktop',
    through: () => 'node-hub',
    projects: () => [],
    neverSend: () => [],
    busy: () => false,
    open: () => false,
    changed: () => {},
    drop: () => {},
    log: { warn() {} },
  });
  sync.soon = (ms: number) => { scheduled.push(ms); };
  return { sync, scheduled };
}

test('ChatSync rounds() failure never bypasses exponential backoff when again is set', async () => {
  let calls = 0;
  const { sync, scheduled } = makeChatSync(async () => {
    calls += 1;
    // Simulate a timer or event marking `again = true` while the failing RPC is in flight.
    sync.again = true;
    throw Object.assign(new Error('ssh: connect to host hub: Connection refused'), { code: 'NODE_UNREACHABLE' });
  });

  await sync.round();
  await sync.round();
  await sync.round();

  assert.equal(calls, 3);
  assert.equal(sync.again, false);
  assert.equal(sync.fails, 3);
  assert.deepEqual(scheduled, [30_000, 60_000, 120_000], 'backoff must grow exponentially and never drop to 0');

  sync.dispose();
});

test('ChatSync focused() and said() while offline rate-limit retries and preserve backoff state', async () => {
  const { sync, scheduled } = makeChatSync(async () => {
    throw Object.assign(new Error('unreachable'), { code: 'NODE_UNREACHABLE' });
  });

  await sync.round();
  assert.equal(sync.fails, 1);
  assert.deepEqual(scheduled, [30_000]);

  // Repeated window focus and turns immediately after failure must NOT reset fails or schedule soon(0)/soon(800).
  sync.focused();
  sync.focused();
  sync.said();
  assert.equal(sync.fails, 1, 'focused() while offline must not reset fails');
  assert.deepEqual(scheduled, [30_000], 'focused() and said() within cooldown must not bypass backoff');

  // Once the offline cooldown expires, focused() allows a single probe without resetting fails.
  sync.failedAt = Date.now() - 35_000;
  sync.focused();
  assert.equal(sync.fails, 1, 'fails stays intact until a round actually succeeds');
  assert.deepEqual(scheduled, [30_000, 0]);

  // If that probe also fails, backoff continues from fails=1 (60s), not back to 30s.
  await sync.round();
  assert.equal(sync.fails, 2);
  assert.equal(scheduled.at(-1), 60_000);

  sync.dispose();
});
