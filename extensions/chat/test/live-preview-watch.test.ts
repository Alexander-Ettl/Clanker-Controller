const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');

const {
  probeLoopbackLive,
  createLivePreviewWatch,
} = require('../lib/live-preview.ts');

function startEphemeralServer() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('probeLoopbackLive returns true while listening and false once closed', async () => {
  const { server, url } = await startEphemeralServer();
  try {
    assert.equal(await probeLoopbackLive(url), true);
    assert.equal(await probeLoopbackLive('https://example.com:8080/'), false);
  } finally {
    await closeServer(server);
  }
  assert.equal(await probeLoopbackLive(url), false);
});

test('createLivePreviewWatch auto-emits live:false and stops watching once server closes', async () => {
  const { server, url } = await startEphemeralServer();
  const events = [];
  const watch = createLivePreviewWatch({
    intervalMs: 60_000,
    onChange: (ev) => events.push(ev),
  });
  try {
    assert.equal(watch.watch(url, { chatId: 'chat-1' }), true);
    assert.equal(watch.size(), 1);

    await watch.tick();
    assert.deepEqual(events, []);
    assert.equal(watch.size(), 1);

    await closeServer(server);
    await watch.tick();

    assert.deepEqual(events, [{ chatId: 'chat-1', url, live: false }]);
    assert.equal(watch.size(), 0);
  } finally {
    watch.dispose();
    if (server.listening) await closeServer(server);
  }
});

test('createLivePreviewWatch.checkNow reports current state and resumes watching when live', async () => {
  const { server, url } = await startEphemeralServer();
  const events = [];
  const watch = createLivePreviewWatch({
    intervalMs: 60_000,
    onChange: (ev) => events.push(ev),
  });
  try {
    assert.equal(await watch.checkNow(url, { chatId: 'chat-2' }), true);
    assert.equal(watch.size(), 1);
    assert.deepEqual(events, [{ chatId: 'chat-2', url, live: true }]);

    await closeServer(server);
    assert.equal(await watch.checkNow(url, { chatId: 'chat-2' }), false);
    assert.equal(watch.size(), 0);
    assert.deepEqual(events[events.length - 1], { chatId: 'chat-2', url, live: false });
  } finally {
    watch.dispose();
    if (server.listening) await closeServer(server);
  }
});
