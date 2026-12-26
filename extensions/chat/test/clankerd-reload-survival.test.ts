'use strict';


const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const Module = require('node:module');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

require('./model-fixture.ts').seedModels();
process.env.GROQ_API_KEY = '';

const {
  ClankerdClient,
  NdjsonByteFramer,
  DEFAULT_SHARED_IDLE_TIMEOUT_MS,
  hashFileSha256,
  prepareDaemonLaunchBinary,
  drainingStatePath,
  readDrainingDaemons,
  recordDrainingDaemon,
  pruneDrainingDaemons,
  ensureSharedDaemon,
  disconnectLocalDaemon,
  restartLocalDaemon,
  listAllActiveSessions,
  resolveDaemonBinary,
  shutdownSharedDaemons,
} = require('../lib/clankerd-client.ts');
const { RustStreamEngine } = require('../lib/rust-engine.ts');
const { ChatStore } = require('../lib/chat-store.ts');

function findBuiltClankerd() {
  const binName = process.platform === 'win32' ? 'clankerd.exe' : 'clankerd';
  const candidates = [
    process.env.CARGO_TARGET_DIR ? path.join(process.env.CARGO_TARGET_DIR, 'debug', binName) : '',
    process.env.CARGO_TARGET_DIR ? path.join(process.env.CARGO_TARGET_DIR, 'release', binName) : '',
    path.join(os.homedir(), 'dev', 'clanker-cargo-target', 'debug', binName),
    path.join(os.homedir(), 'dev', 'clanker-cargo-target', 'release', binName),
    path.join(os.homedir(), 'dev', 'clanker-target', 'debug', binName),
    resolveDaemonBinary({ allowDevTarget: true }),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function makeTestEndpoint(prefix = 'clankerd-surv') {
  const tag = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  if (process.platform === 'win32') {
    return { endpoint: `\\\\.\\pipe\\${prefix}-${tag}`, dir: null };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  return { endpoint: path.join(dir, 'daemon.sock'), dir };
}

async function startFakeSharedDaemon({
  token = 'a'.repeat(64),
  binarySha256 = '1'.repeat(64),
  pid = process.pid,
  sessions = [],
  attachPayloads = {},
  stateFile = null,
  onCommand = null,
  onRpc = null,
} = {}) {
  const { endpoint, dir } = makeTestEndpoint();
  const sockets = new Set();
  const receivedFrames = [];
  const receivedCommands = [];
  const receivedRpcs = [];
  let draining = false;
  let shutdownRequested = false;

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});

    let authenticated = false;
    const framer = new NdjsonByteFramer();

    const send = (frame) => {
      if (!socket.destroyed && socket.writable) {
        socket.write(`${JSON.stringify(frame)}\n`);
      }
    };

    socket.on('data', (chunk) => {
      framer.push(chunk, (line) => {
        const frame = JSON.parse(line);
        receivedFrames.push(frame);

        if (!authenticated) {
          if (frame.kind === 'req' && frame.method === 'clankerd/authenticate' && frame.params?.token === token) {
            authenticated = true;
            send({
              v: 1,
              kind: 'res',
              id: frame.id,
              ok: true,
              result: {
                daemon: 'clankerd',
                version: '0.5.0-fake',
                protocolVersion: 1,
                pid,
                binarySha256,
                core: {
                  name: 'clanker-core',
                  version: '0.5.0-fake',
                  protocolVersion: 1,
                  providers: ['claude', 'codex', 'copilot', 'gemini', 'grok'],
                  capabilities: { acpEvents: true, acpClient: true },
                },
              },
            });
          } else {
            send({ v: 1, kind: 'res', id: frame.id || 'auth', ok: false, error: { code: 'UNAUTHENTICATED', message: 'bad token' } });
            socket.end();
          }
          return;
        }

        if (frame.kind === 'req') {
          receivedRpcs.push(frame);
          if (onRpc && onRpc(frame, send, socket) === true) return;
          if (frame.method === 'clankerd/list_sessions') {
            send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { sessions } });
            return;
          }
          if (frame.method === 'clankerd/drain') {
            draining = true;
            let stateFileRemoved = false;
            if (stateFile && fs.existsSync(stateFile)) {
              try {
                fs.unlinkSync(stateFile);
                stateFileRemoved = true;
              } catch {   }
            }
            const activeCount = sessions.filter((s) => s.active !== false).length;
            send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { draining: true, activeSessions: activeCount, stateFileRemoved } });
            return;
          }
          if (frame.method === 'clankerd/attach_session') {
            const chatId = frame.params?.chatId;
            const payload = attachPayloads[chatId] || {
              chatId,
              active: sessions.some((s) => s.chatId === chatId && s.active !== false),
              turnId: 'turn-1',
              agent: 'claude',
              model: 'claude-sonnet-5-5',
              replayed: [],
              pendingApprovals: [],
            };
            send({ v: 1, kind: 'res', id: frame.id, ok: true, result: payload });
            return;
          }
          if (frame.method === 'clankerd/detach_session') {
            send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { chatId: frame.params?.chatId, detached: true } });
            return;
          }
          send({ v: 1, kind: 'res', id: frame.id, ok: false, error: { code: 'METHOD_NOT_FOUND', message: `unknown ${frame.method}` } });
          return;
        }

        if (frame.kind === 'cmd') {
          receivedCommands.push(frame);
          if (onCommand && onCommand(frame, send, socket) === true) return;
          if (frame.command?.type === 'shutdown') {
            shutdownRequested = true;
            if (stateFile && fs.existsSync(stateFile)) {
              try { fs.unlinkSync(stateFile); } catch {   }
            }
            socket.end();
            server.close();
            return;
          }
          if (frame.id) {
            send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { started: true, pids: [] } });
          }
        }
      });
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, () => resolve());
  });

  if (stateFile) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({
      endpoint,
      token,
      pid,
      protocolVersion: 1,
      startedAt: Date.now(),
      binarySha256,
    }), 'utf8');
  }

  return {
    endpoint,
    token,
    pid,
    binarySha256,
    sockets,
    receivedFrames,
    receivedCommands,
    receivedRpcs,
    isDraining: () => draining,
    wasShutdown: () => shutdownRequested,
    broadcast(frame) {
      const payload = `${JSON.stringify(frame)}\n`;
      for (const s of sockets) {
        if (!s.destroyed && s.writable) s.write(payload);
      }
    },
    async close() {
      for (const s of [...sockets]) {
        try { s.destroy(); } catch {   }
      }
      await new Promise((resolve) => server.close(() => resolve()));
      if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    },
  };
}

test('DEFAULT_SHARED_IDLE_TIMEOUT_MS is 15 minutes and hashFileSha256 caches by path + mtime', (t) => {
  assert.equal(DEFAULT_SHARED_IDLE_TIMEOUT_MS, 15 * 60 * 1000);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-sha-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const bin = path.join(tmp, 'clankerd');
  fs.writeFileSync(bin, 'binary-v1');
  const expected1 = crypto.createHash('sha256').update('binary-v1').digest('hex');
  assert.equal(hashFileSha256(bin), expected1);
  assert.equal(hashFileSha256(bin), expected1);

  fs.writeFileSync(bin, 'binary-v2-longer');
  const expected2 = crypto.createHash('sha256').update('binary-v2-longer').digest('hex');
  assert.equal(hashFileSha256(bin), expected2);
});

test('Windows shadow-copy launcher copies to hashed path, reuses existing hash, prunes old unlocked copies, and ignores EBUSY locked copies', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-shadow-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const srcBin = path.join(tmp, 'clankerd.exe');
  const localAppData = path.join(tmp, 'LocalAppData');
  fs.writeFileSync(srcBin, 'fake-win-binary-v1');

  assert.equal(prepareDaemonLaunchBinary(srcBin, { platform: 'linux' }), srcBin);

  const expectedSha12 = hashFileSha256(srcBin).slice(0, 12);
  const shadow1 = prepareDaemonLaunchBinary(srcBin, {
    platform: 'win32',
    env: { LOCALAPPDATA: localAppData },
  });
  const shadowDir = path.join(localAppData, 'clanker', 'bin');
  assert.equal(shadow1, path.join(shadowDir, `clankerd-${expectedSha12}.exe`));
  assert.equal(fs.readFileSync(shadow1, 'utf8'), 'fake-win-binary-v1');

  const beforeMtime = fs.statSync(shadow1).mtimeMs;
  const shadow1Again = prepareDaemonLaunchBinary(srcBin, {
    platform: 'win32',
    env: { LOCALAPPDATA: localAppData },
  });
  assert.equal(shadow1Again, shadow1);
  assert.equal(fs.statSync(shadow1Again).mtimeMs, beforeMtime);

  const oldUnlocked = path.join(shadowDir, 'clankerd-000000000001.exe');
  const oldLocked = path.join(shadowDir, 'clankerd-000000000002.exe');
  fs.writeFileSync(oldUnlocked, 'old-unlocked');
  fs.writeFileSync(oldLocked, 'old-locked');

  const origUnlink = fs.unlinkSync;
  fs.unlinkSync = function patchedUnlink(targetPath) {
    if (path.resolve(String(targetPath)) === path.resolve(oldLocked)) {
      const err = new Error('EBUSY: resource busy or locked');
      err.code = 'EBUSY';
      throw err;
    }
    return origUnlink.call(this, targetPath);
  };
  t.after(() => { fs.unlinkSync = origUnlink; });

  fs.writeFileSync(srcBin, 'fake-win-binary-v2-updated');
  const expectedSha12V2 = hashFileSha256(srcBin).slice(0, 12);
  const shadow2 = prepareDaemonLaunchBinary(srcBin, {
    platform: 'win32',
    env: { LOCALAPPDATA: localAppData },
  });
  assert.equal(shadow2, path.join(shadowDir, `clankerd-${expectedSha12V2}.exe`));
  assert.equal(fs.existsSync(shadow2), true);
  assert.equal(fs.existsSync(oldUnlocked), false, 'unlocked older copy must be pruned');
  assert.equal(fs.existsSync(shadow1), false, 'previous unlocked copy must be pruned');
  assert.equal(fs.existsSync(oldLocked), true, 'EBUSY locked copy must be silently skipped');
});

test('Binary drift detection: matching hash reuses daemon; mismatch + 0 active recycles; mismatch + >0 active drains and spawns side-by-side', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-drift-'));
  const binPath = path.join(tmp, 'clankerd-dummy');
  fs.writeFileSync(binPath, 'dummy-daemon-v1');
  const shaV1 = hashFileSha256(binPath);

  const statePath = path.join(tmp, 'clankerd-shared.json');
  const drainPath = drainingStatePath({ statePath });
  const daemon1 = await startFakeSharedDaemon({ binarySha256: shaV1, stateFile: statePath, sessions: [] });

  t.after(async () => {
    await disconnectLocalDaemon();
    shutdownSharedDaemons({ shutdownDaemon: false });
    await daemon1.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  let spawnCalls = 0;
  const reused = await ensureSharedDaemon({
    daemonBinaryPath: binPath,
    statePath,
    drainingPath: drainPath,
    spawnSharedImpl: async () => {
      spawnCalls++;
      throw new Error('must not spawn when hash matches');
    },
  });
  assert.ok(reused);
  assert.equal(reused.reused, true);
  assert.equal(reused.endpoint, daemon1.endpoint);
  assert.equal(spawnCalls, 0);
  assert.equal(daemon1.wasShutdown(), false);
  assert.equal(daemon1.isDraining(), false);

  fs.writeFileSync(binPath, 'dummy-daemon-v2-idle-recycle');
  const shaV2 = hashFileSha256(binPath);
  const daemon2 = await startFakeSharedDaemon({ binarySha256: shaV2, pid: process.pid, sessions: [{ chatId: 'chat-busy-1', active: true, agent: 'claude', turnId: 'turn-1' }] });
  t.after(async () => { await daemon2.close(); });

  const lockPath = path.join(tmp, 'clankerd-shared.lock');
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 99999999, acquiredAt: Date.now() - 60_000 }));

  const recycled = await ensureSharedDaemon({
    daemonBinaryPath: binPath,
    statePath,
    drainingPath: drainPath,
    spawnSharedImpl: async ({ statePath: sp }) => {
      spawnCalls++;
      fs.writeFileSync(sp, JSON.stringify({
        endpoint: daemon2.endpoint,
        token: daemon2.token,
        pid: process.pid,
        protocolVersion: 1,
        startedAt: Date.now(),
        binarySha256: shaV2,
      }));
      return {
        endpoint: daemon2.endpoint,
        token: daemon2.token,
        pid: process.pid,
        version: '0.5.0-fake',
        transport: 'unix',
        authMethod: 'clankerd/authenticate',
        binPath,
        binarySha256: shaV2,
        shared: true,
        child: null,
        dead: false,
        stop: async () => {},
      };
    },
  });
  assert.ok(recycled);
  assert.equal(spawnCalls, 1);
  assert.equal(recycled.recycledPrevious, true);
  assert.equal(recycled.drainedPrevious, false);
  assert.equal(daemon1.wasShutdown(), true, 'idle old daemon must receive shutdown');
  assert.equal(daemon1.isDraining(), false);
  assert.deepEqual(readDrainingDaemons(drainPath), []);

  fs.writeFileSync(binPath, 'dummy-daemon-v3-active-drain');
  const shaV3 = hashFileSha256(binPath);
  const daemon3 = await startFakeSharedDaemon({ binarySha256: shaV3, sessions: [] });
  t.after(async () => { await daemon3.close(); });

  const drainedAndSpawned = await ensureSharedDaemon({
    daemonBinaryPath: binPath,
    statePath,
    drainingPath: drainPath,
    spawnSharedImpl: async ({ statePath: sp }) => {
      spawnCalls++;
      fs.writeFileSync(sp, JSON.stringify({
        endpoint: daemon3.endpoint,
        token: daemon3.token,
        pid: process.pid,
        protocolVersion: 1,
        startedAt: Date.now(),
        binarySha256: shaV3,
      }));
      return {
        endpoint: daemon3.endpoint,
        token: daemon3.token,
        pid: process.pid,
        version: '0.5.0-fake',
        transport: 'unix',
        authMethod: 'clankerd/authenticate',
        binPath,
        binarySha256: shaV3,
        shared: true,
        child: null,
        dead: false,
        stop: async () => {},
      };
    },
  });
  assert.ok(drainedAndSpawned);
  assert.equal(spawnCalls, 2);
  assert.equal(drainedAndSpawned.drainedPrevious, true);
  assert.equal(drainedAndSpawned.endpoint, daemon3.endpoint);
  assert.equal(daemon2.isDraining(), true, 'active old daemon must receive clankerd/drain');
  assert.equal(daemon2.wasShutdown(), false, 'active old daemon must NOT receive shutdown');

  const drainingEntries = readDrainingDaemons(drainPath);
  assert.equal(drainingEntries.length, 1);
  assert.equal(drainingEntries[0].endpoint, daemon2.endpoint);
  assert.equal(drainingEntries[0].binarySha256, shaV2);

  const allActive = await listAllActiveSessions({ statePath, drainingPath: drainPath, timeoutMs: 1500 });
  assert.equal(allActive.primaryLive, true);
  assert.equal(allActive.drainingActiveCount, 1);
  assert.ok(allActive.sessions.has('chat-busy-1'));
  assert.equal(allActive.sessions.get('chat-busy-1').daemon.endpoint, daemon2.endpoint);
  assert.equal(allActive.sessions.get('chat-busy-1').daemon.draining, true);
});

test('Binary drift with an unknown session count drains instead of shutting down', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-drift-unknown-'));
  const binPath = path.join(tmp, 'clankerd-dummy');
  fs.writeFileSync(binPath, 'dummy-daemon-old');
  const statePath = path.join(tmp, 'clankerd-shared.json');
  const drainPath = drainingStatePath({ statePath });
  const failList = (frame, send) => {
    if (frame.method !== 'clankerd/list_sessions') return false;
    send({ v: 1, kind: 'res', id: frame.id, ok: false, error: { code: 'INTERNAL', message: 'list failed' } });
    return true;
  };
  const old = await startFakeSharedDaemon({ binarySha256: hashFileSha256(binPath), stateFile: statePath, onRpc: failList });
  fs.writeFileSync(binPath, 'dummy-daemon-new');
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(binPath, later, later);
  const sha = hashFileSha256(binPath);
  const fresh = await startFakeSharedDaemon({ binarySha256: sha });
  t.after(async () => {
    await disconnectLocalDaemon();
    shutdownSharedDaemons({ shutdownDaemon: false });
    await old.close();
    await fresh.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  const handle = await ensureSharedDaemon({
    daemonBinaryPath: binPath,
    statePath,
    drainingPath: drainPath,
    spawnSharedImpl: async ({ statePath: sp }) => {
      fs.writeFileSync(sp, JSON.stringify({ endpoint: fresh.endpoint, token: fresh.token, pid: process.pid, protocolVersion: 1, startedAt: Date.now(), binarySha256: sha }));
      return { endpoint: fresh.endpoint, token: fresh.token, pid: process.pid, version: '0.5.0-fake', transport: 'unix', authMethod: 'clankerd/authenticate', binPath, binarySha256: sha, shared: true, child: null, dead: false, stop: async () => {} };
    },
  });
  assert.equal(handle.drainedPrevious, true);
  assert.equal(old.isDraining(), true);
  assert.equal(old.wasShutdown(), false, 'a daemon whose sessions cannot be listed must not be shut down');

  // A drained daemon that authenticates but cannot list stays recorded; only unreachable ones are pruned.
  assert.equal(readDrainingDaemons(drainPath).length, 1);
  await listAllActiveSessions({ statePath, drainingPath: drainPath, timeoutMs: 1500 });
  assert.equal(readDrainingDaemons(drainPath).length, 1, 'list error on a reachable draining daemon keeps its record');
});

test('Binary drift with a stalled session listing drains after a bounded wait', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-drift-stall-'));
  const binPath = path.join(tmp, 'clankerd-dummy');
  fs.writeFileSync(binPath, 'dummy-daemon-old');
  const statePath = path.join(tmp, 'clankerd-shared.json');
  const drainPath = drainingStatePath({ statePath });
  const stallList = (frame) => frame.method === 'clankerd/list_sessions';
  const old = await startFakeSharedDaemon({ binarySha256: hashFileSha256(binPath), stateFile: statePath, onRpc: stallList });
  fs.writeFileSync(binPath, 'dummy-daemon-new');
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(binPath, later, later);
  const sha = hashFileSha256(binPath);
  const fresh = await startFakeSharedDaemon({ binarySha256: sha });
  t.after(async () => {
    await disconnectLocalDaemon();
    shutdownSharedDaemons({ shutdownDaemon: false });
    await old.close();
    await fresh.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  const started = Date.now();
  const handle = await ensureSharedDaemon({
    daemonBinaryPath: binPath,
    statePath,
    drainingPath: drainPath,
    spawnSharedImpl: async ({ statePath: sp }) => {
      fs.writeFileSync(sp, JSON.stringify({ endpoint: fresh.endpoint, token: fresh.token, pid: process.pid, protocolVersion: 1, startedAt: Date.now(), binarySha256: sha }));
      return { endpoint: fresh.endpoint, token: fresh.token, pid: process.pid, version: '0.5.0-fake', transport: 'unix', authMethod: 'clankerd/authenticate', binPath, binarySha256: sha, shared: true, child: null, dead: false, stop: async () => {} };
    },
  });
  assert.ok(Date.now() - started < 8000, 'the stalled listing is bounded');
  assert.equal(handle.drainedPrevious, true);
  assert.equal(old.wasShutdown(), false);
});

test('Binary drift with a stalled drain still hands over to the new daemon without a shutdown', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-drift-drainstall-'));
  const binPath = path.join(tmp, 'clankerd-dummy');
  fs.writeFileSync(binPath, 'dummy-daemon-old');
  const statePath = path.join(tmp, 'clankerd-shared.json');
  const drainPath = drainingStatePath({ statePath });
  const stallDrain = (frame) => frame.method === 'clankerd/drain';
  const old = await startFakeSharedDaemon({ binarySha256: hashFileSha256(binPath), stateFile: statePath, sessions: [{ chatId: 'busy', active: true }], onRpc: stallDrain });
  fs.writeFileSync(binPath, 'dummy-daemon-new');
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(binPath, later, later);
  const sha = hashFileSha256(binPath);
  const fresh = await startFakeSharedDaemon({ binarySha256: sha });
  t.after(async () => {
    await disconnectLocalDaemon();
    shutdownSharedDaemons({ shutdownDaemon: false });
    await old.close();
    await fresh.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  const started = Date.now();
  const handle = await ensureSharedDaemon({
    daemonBinaryPath: binPath,
    statePath,
    drainingPath: drainPath,
    spawnSharedImpl: async ({ statePath: sp }) => {
      fs.writeFileSync(sp, JSON.stringify({ endpoint: fresh.endpoint, token: fresh.token, pid: process.pid, protocolVersion: 1, startedAt: Date.now(), binarySha256: sha }));
      return { endpoint: fresh.endpoint, token: fresh.token, pid: process.pid, version: '0.5.0-fake', transport: 'unix', authMethod: 'clankerd/authenticate', binPath, binarySha256: sha, shared: true, child: null, dead: false, stop: async () => {} };
    },
  });
  assert.ok(Date.now() - started < 8000, 'the stalled drain is bounded');
  assert.equal(handle.endpoint, fresh.endpoint);
  assert.equal(handle.drainedPrevious, true);
  assert.equal(old.wasShutdown(), false);
  assert.equal(readDrainingDaemons(drainPath).length, 1);
});

test('disconnectLocalDaemon and RustStreamEngine.detach/dispose detach without killing clankerd and pass sessionDir on start_turn', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-detach-'));
  const sessionDir = path.join(tmp, 'sessions');
  fs.mkdirSync(sessionDir, { recursive: true });
  const daemon = await startFakeSharedDaemon();

  t.after(async () => {
    await disconnectLocalDaemon();
    shutdownSharedDaemons({ shutdownDaemon: false });
    await daemon.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  const engine = new RustStreamEngine({
    cwd: tmp,
    chatId: 'chat-detach-1',
    sessionDir,
    locateImpl: () => ({ path: '/usr/bin/true', checked: [] }),
    clankerd: {
      endpoint: daemon.endpoint,
      token: daemon.token,
      ownsDaemon: false,
      requireDaemon: true,
    },
  });

  await engine.connectDaemon();
  engine.start({ agent: 'claude', prompt: 'Keep running after reload', model: 'claude-sonnet-5-5' });

  await new Promise((resolve) => setTimeout(resolve, 60));
  const startCmd = daemon.receivedCommands.find((c) => c.command?.type === 'start_turn');
  assert.ok(startCmd, 'start_turn command must be sent');
  assert.equal(startCmd.command.sessionDir, sessionDir, 'start_turn must include sessionDir for detached write-through');
  assert.equal(engine.isSurvivingInDaemon(), true);

  engine.detach();
  await disconnectLocalDaemon();
  await new Promise((resolve) => setTimeout(resolve, 60));

  assert.equal(
    daemon.receivedRpcs.some((r) => r.method === 'clankerd/detach_session' && r.params?.chatId === 'chat-detach-1'),
    true,
    'detach must call clankerd/detach_session',
  );
  assert.equal(
    daemon.receivedCommands.some((c) => c.command?.type === 'stop_turn' || c.command?.type === 'dispose_chat' || c.command?.type === 'shutdown'),
    false,
    'detach + disconnectLocalDaemon must NEVER send stop_turn, dispose_chat, or shutdown',
  );
  assert.equal(daemon.wasShutdown(), false);
});

test('RustStreamEngine.attachToExistingTurn restores snapshot text, buffered events, pending approvals, and live stream', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-reattach-'));
  const daemon = await startFakeSharedDaemon({
    sessions: [{ chatId: 'chat-reattach-1', active: true, turnId: 'turn-7', agent: 'claude', model: 'claude-sonnet-5-5' }],
    attachPayloads: {
      'chat-reattach-1': {
        chatId: 'chat-reattach-1',
        active: true,
        turnId: 'turn-7',
        agent: 'claude',
        model: 'claude-sonnet-5-5',
        snapshot: { text: 'Snapshot prefix + buffered' },
        replayed: [
          { v: 1, kind: 'event', chatId: 'chat-reattach-1', turnId: 'turn-7', event: { type: 'delta', text: ' + buffered', agent: 'claude' } },
          { v: 1, kind: 'event', chatId: 'chat-reattach-1', turnId: 'turn-7', event: { type: 'tool_start', toolId: 't-1', name: 'Read', agent: 'claude' } },
        ],
        pendingApprovals: [
          { v: 1, kind: 'event', chatId: 'chat-reattach-1', turnId: 'turn-7', event: { type: 'approval_required', actionId: 'act-42', tool: 'Bash', agent: 'claude' } },
        ],
      },
    },
  });

  t.after(async () => {
    await disconnectLocalDaemon();
    shutdownSharedDaemons({ shutdownDaemon: false });
    await daemon.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  const engine = new RustStreamEngine({
    cwd: tmp,
    chatId: 'chat-reattach-1',
    clankerd: { endpoint: daemon.endpoint, token: daemon.token, ownsDaemon: false },
  });
  const events = [];
  engine.on('event', (ev) => events.push(ev));

  const res = await engine.attachToExistingTurn({
    chatId: 'chat-reattach-1',
    daemonEndpoint: daemon.endpoint,
    daemonToken: daemon.token,
  });
  assert.equal(res.attached, true);
  assert.equal(res.active, true);
  assert.equal(events[0].type, 'reattached');

  const deltaTextBeforeLive = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
  assert.equal(deltaTextBeforeLive, 'Snapshot prefix + buffered');
  assert.ok(events.some((e) => e.type === 'tool_start' && e.toolId === 't-1'));
  assert.ok(events.some((e) => e.type === 'approval_required' && e.actionId === 'act-42'));

  assert.equal(engine.respondToApproval('act-42', true), true);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(daemon.receivedCommands.some((c) => c.command?.type === 'respond_approval' && c.command?.actionId === 'act-42' && c.command?.approved === true));

  daemon.broadcast({ v: 1, kind: 'event', chatId: 'chat-reattach-1', turnId: 'turn-7', event: { type: 'delta', text: ' + live!', agent: 'claude' } });
  daemon.broadcast({ v: 1, kind: 'event', chatId: 'chat-reattach-1', turnId: 'turn-7', event: { type: 'turn_complete', agent: 'claude' } });
  await new Promise((resolve) => setTimeout(resolve, 50));

  const fullText = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
  assert.equal(fullText, 'Snapshot prefix + buffered + live!');
  assert.equal(events.at(-1).type, 'turn_complete');
  engine.detach();
});

test('Boot recovery skips recoverInterruptedChat for live clankerd sessions and reattaches them, while recovering truly dead chats', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-boot-reattach-'));
  const sessionDir = path.join(tmp, 'session');
  const workspaceDir = path.join(tmp, 'ws');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });

  const daemon = await startFakeSharedDaemon({
    sessions: [{ chatId: 'chat-live', active: true, turnId: 'turn-9', agent: 'claude', model: 'claude-sonnet-5-5' }],
    attachPayloads: {
      'chat-live': {
        chatId: 'chat-live',
        active: true,
        turnId: 'turn-9',
        agent: 'claude',
        model: 'claude-sonnet-5-5',
        replayed: [
          { v: 1, kind: 'event', chatId: 'chat-live', turnId: 'turn-9', event: { type: 'delta', text: 'Hello ', agent: 'claude' } },
          { v: 1, kind: 'event', chatId: 'chat-live', turnId: 'turn-9', event: { type: 'delta', text: 'world', agent: 'claude' } },
        ],
        pendingApprovals: [
          { v: 1, kind: 'event', chatId: 'chat-live', turnId: 'turn-9', event: { type: 'approval_required', actionId: 'boot-act-1', tool: 'Bash', agent: 'claude' } },
        ],
      },
    },
  });

  const origLoad = Module._load;
  const testConfig = { continueAfterCrash: false, experimentalRustCore: true, experimentalClankerd: true };
  (globalThis as any).__clankerReloadTestConfig = testConfig;
  const vscodeStub = {
    env: { language: 'en', appName: 'VS Code' },
    workspace: { getConfiguration: () => ({ get: (key, fallback) => testConfig[key] ?? fallback }) },
    window: { showInformationMessage: () => {} },
    Uri: {
      file: (file) => ({ scheme: 'file', fsPath: file, toString: () => file }),
      joinPath: (base, ...parts) => ({ scheme: 'file', fsPath: path.join(String(base), ...parts), toString: () => path.join(String(base), ...parts) }),
    },
  };
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeStub;
    if (request === './lib/quota-bridge.ts') {
      return {
        readQuotas: async () => ({ claude: { remaining: 100 } }),
        cachedQuotas: () => ({ claude: { remaining: 100 } }),
        claudeUsageAge: () => 0,
        recordClaudeUsage() {},
        recordUsageLimit() {},
        recordAntigravityLimit() {},
      };
    }
    return origLoad.call(this, request, parent, isMain);
  };
  const { ChatWindowManager, setStreamEngineForTests } = require('../extension.ts');
  Module._load = origLoad;

  class TestRustStreamEngine extends RustStreamEngine {
    constructor(opts) {
      super({
        ...opts,
        clankerd: { endpoint: daemon.endpoint, token: daemon.token, ownsDaemon: false },
      });
    }
  }
  setStreamEngineForTests(TestRustStreamEngine);

  const store = new ChatStore(sessionDir);
  const now = new Date().toISOString();
  store.save({
    id: 'chat-live',
    createdAt: now,
    updatedAt: now,
    messages: [
      { role: 'user', text: 'Write a greeting', at: now },
      { role: 'assistant', agent: 'claude', modelId: 'claude-sonnet-5-5', text: 'Hello ', inProgress: true },
    ],
  });
  store.save({
    id: 'chat-dead',
    createdAt: now,
    updatedAt: now,
    messages: [
      { role: 'user', text: 'Interrupted task', at: now },
      { role: 'assistant', agent: 'claude', modelId: 'claude-sonnet-5-5', text: 'Partial before crash', inProgress: true },
    ],
  });

  const manager = new ChatWindowManager('/panel', {
    chatStore: store,
    workspaceDir,
    sessionDir,
    attachmentsDir: path.join(sessionDir, 'attachments'),
    getModels: () => ({ claude: 'claude-sonnet-5-5' }),
    getPermissionMode: () => 'fullAccess',
    notifyHistory: () => {},
    onActivityChanged: () => {},
  });

  t.after(async () => {
    setStreamEngineForTests(null);
    manager.dispose();
    await disconnectLocalDaemon();
    shutdownSharedDaemons({ shutdownDaemon: false });
    await daemon.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  const activeMap = new Map([
    ['chat-live', {
      chatId: 'chat-live',
      daemon: { endpoint: daemon.endpoint, token: daemon.token, pid: daemon.pid, draining: false },
      session: { chatId: 'chat-live', active: true, turnId: 'turn-9', agent: 'claude', model: 'claude-sonnet-5-5' },
    }],
  ]);

  manager.recoverCrashedChats(activeMap);

  const deadAfter = store.load('chat-dead');
  assert.equal(deadAfter.messages[1].inProgress, undefined);
  assert.equal(deadAfter.messages[1].interrupted, true);
  assert.equal(deadAfter.messages[1].interruptionReason, 'host_shutdown');

  const liveRun = manager.runs.get('chat-live');
  assert.ok(liveRun, 'live chat must stay registered in manager.runs');
  await liveRun.reattachPromise;

  assert.equal(liveRun.activeAssistantMessage.inProgress, true);
  assert.equal(liveRun.activeAssistantMessage.interrupted, undefined);
  assert.equal(liveRun.activeAssistantMessage.text, 'Hello world', 'disk checkpoint prefix "Hello " must not be duplicated on replay');
  assert.ok(liveRun.pending.has('boot-act-1'), 'pending approval must be restored on ChatRun');

  daemon.broadcast({ v: 1, kind: 'event', chatId: 'chat-live', turnId: 'turn-9', event: { type: 'delta', text: '!', agent: 'claude' } });
  daemon.broadcast({ v: 1, kind: 'event', chatId: 'chat-live', turnId: 'turn-9', event: { type: 'turn_complete', agent: 'claude' } });
  await new Promise((resolve) => setTimeout(resolve, 60));

  const liveFinal = store.load('chat-live');
  assert.equal(liveFinal.messages[1].inProgress, undefined);
  assert.equal(liveFinal.messages[1].interrupted, undefined);
  assert.equal(liveFinal.messages[1].text, 'Hello world!');
});

test('Opening a live chat before clankerd boot discovery finishes does not queue a spurious continueAfterCrash turn', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-reload-race-'));
  const sessionDir = path.join(tmp, 'session');
  const workspaceDir = path.join(tmp, 'ws');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });

  const daemon = await startFakeSharedDaemon({
    sessions: [{ chatId: 'chat-race-live', active: true, turnId: 'turn-race-1', agent: 'claude', model: 'claude-sonnet-5-5' }],
    attachPayloads: {
      'chat-race-live': {
        chatId: 'chat-race-live',
        active: true,
        turnId: 'turn-race-1',
        agent: 'claude',
        model: 'claude-sonnet-5-5',
        replayed: [
          { v: 1, kind: 'event', chatId: 'chat-race-live', turnId: 'turn-race-1', event: { type: 'delta', text: 'Still working', agent: 'claude' } },
        ],
        pendingApprovals: [],
      },
    },
  });

  const testConfig = (globalThis as any).__clankerReloadTestConfig;
  const prevContinue = testConfig.continueAfterCrash;
  testConfig.continueAfterCrash = true;

  const { ChatWindowManager, setStreamEngineForTests } = require('../extension.ts');
  class TestRustStreamEngine extends RustStreamEngine {
    constructor(opts) {
      super({
        ...opts,
        clankerd: { endpoint: daemon.endpoint, token: daemon.token, ownsDaemon: false },
      });
    }
  }
  setStreamEngineForTests(TestRustStreamEngine);

  const store = new ChatStore(sessionDir);
  const now = new Date().toISOString();
  store.save({
    id: 'chat-race-live',
    createdAt: now,
    updatedAt: now,
    title: 'Race live chat',
    modelId: 'claude-sonnet-5-5',
    messages: [
      { role: 'user', text: 'fix crash', agent: 'claude', at: now },
      { role: 'assistant', text: 'Still ', agent: 'claude', modelId: 'claude-sonnet-5-5', inProgress: true },
    ],
  });
  store.save({
    id: 'chat-race-dead',
    createdAt: now,
    updatedAt: now,
    title: 'Race dead chat',
    modelId: 'claude-sonnet-5-5',
    messages: [
      { role: 'user', text: 'lost work', agent: 'claude', at: now },
      { role: 'assistant', text: 'Partial', agent: 'claude', modelId: 'claude-sonnet-5-5', inProgress: true },
    ],
  });

  const manager = new ChatWindowManager('/panel', {
    chatStore: store,
    workspaceDir,
    sessionDir,
    attachmentsDir: path.join(sessionDir, 'attachments'),
    getModels: () => ({ claude: 'claude-sonnet-5-5' }),
    getPermissionMode: () => 'fullAccess',
    notifyHistory: () => {},
    onActivityChanged: () => {},
  });

  t.after(async () => {
    testConfig.continueAfterCrash = prevContinue;
    setStreamEngineForTests(null);
    manager.dispose();
    await disconnectLocalDaemon();
    shutdownSharedDaemons({ shutdownDaemon: false });
    await daemon.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  // Simulate startup where bootProbe is still in flight when the sidebar opens both chats.
  let resolveProbe: () => void = () => {};
  manager.daemonDiscoveryPromise = new Promise((resolve) => { resolveProbe = () => resolve({ sessions: new Map() }); });

  const liveRun = manager.runFor('chat-race-live');
  const deadRun = manager.runFor('chat-race-dead');
  assert.equal(liveRun.queue.length, 0, 'must not enqueue continue while daemon discovery is still pending');
  assert.equal(deadRun.queue.length, 0, 'must wait for daemon discovery before declaring chat crashed');
  assert.equal(liveRun._deferredCrashRecovery, true);
  assert.equal(deadRun._deferredCrashRecovery, true);

  // Prevent deadRun.drain() from actually spawning a turn while still letting deferred recovery enqueue the continue turn.
  deadRun.drain = async () => {};

  // Now boot discovery resolves: chat-race-live is active in clankerd, chat-race-dead is not.
  const activeMap = new Map([
    ['chat-race-live', {
      chatId: 'chat-race-live',
      daemon: { endpoint: daemon.endpoint, token: daemon.token, pid: daemon.pid, draining: false },
      session: { chatId: 'chat-race-live', active: true, turnId: 'turn-race-1', agent: 'claude', model: 'claude-sonnet-5-5' },
    }],
  ]);
  resolveProbe();
  manager.recoverCrashedChats(activeMap);
  await liveRun.reattachPromise;

  assert.equal(liveRun.queue.length, 0, 'live daemon chat must not have a synthetic continue queued after reattach');
  assert.equal(liveRun.activeAssistantMessage.inProgress, true);
  assert.equal(liveRun.activeAssistantMessage.text, 'Still working');

  // Finishing the live daemon turn must NOT trigger a phantom continue turn.
  daemon.broadcast({ v: 1, kind: 'event', chatId: 'chat-race-live', turnId: 'turn-race-1', event: { type: 'turn_complete', agent: 'claude' } });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(liveRun.queue.length, 0);
  const liveFinal = store.load('chat-race-live');
  assert.equal(liveFinal.messages.filter((m) => m.role === 'user').length, 1, 'no synthetic continue user message created');

  // Meanwhile the genuinely crashed chat must have completed deferred crash recovery and queued continue.
  const deadAfter = store.load('chat-race-dead');
  assert.equal(deadAfter.messages[1].interrupted, true);
  assert.equal(deadAfter.messages[1].interruptionReason, 'host_shutdown');
  assert.equal(deadRun.queue.length, 1, 'genuinely dead chat still queues restartRecovery continue once discovery confirms no live session');
  assert.equal(deadRun.queue[0].text, 'continue');
  assert.equal(deadRun.queue[0].restartRecovery, true);
});

test('Real clankerd binary survives disconnectLocalDaemon in shared mode and prunes dead draining entries', async (t) => {
  const bin = findBuiltClankerd();
  if (!bin) {
    t.skip('clankerd binary not built in CARGO_TARGET_DIR');
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-real-shared-'));
  const statePath = path.join(tmp, 'clankerd-shared.json');
  const drainPath = drainingStatePath({ statePath });

  recordDrainingDaemon({ endpoint: path.join(tmp, 'gone.sock'), token: 'dead-tok', pid: 99999998, drainedAt: Date.now() }, drainPath);
  const pruned = pruneDrainingDaemons({ filePath: drainPath });
  assert.equal(pruned.removed.length, 1);
  assert.equal(readDrainingDaemons(drainPath).length, 0);

  const handle = await ensureSharedDaemon({
    daemonBinaryPath: bin,
    statePath,
    drainingPath: drainPath,
    idleTimeoutMs: 30_000,
  });
  assert.ok(handle && handle.endpoint && handle.token && handle.pid > 1);
  assert.equal(handle.shared, true);

  t.after(async () => {
    await disconnectLocalDaemon();
    await handle.stop().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  // Connect a client, then call disconnectLocalDaemon() — real clankerd must stay alive!
  const client1 = new ClankerdClient({ endpoint: handle.endpoint, token: handle.token, ownsDaemon: false });
  await client1.connect();
  client1.shutdownGraceful({ shutdownDaemon: false });
  await disconnectLocalDaemon();

  await new Promise((resolve) => setTimeout(resolve, 100));
  const listed = await listAllActiveSessions({ statePath, drainingPath: drainPath, timeoutMs: 2000 });
  assert.equal(listed.primaryLive, true, 'real shared clankerd must remain alive after disconnectLocalDaemon');

  const restarted = await restartLocalDaemon({
    daemonBinaryPath: bin,
    statePath,
    drainingPath: drainPath,
    idleTimeoutMs: 30_000,
  });
  assert.equal(restarted.mode, 'restarted');
  assert.ok(restarted.handle && restarted.handle.pid > 1);
  assert.notEqual(restarted.handle.pid, handle.pid, 'restartLocalDaemon must spawn a fresh daemon PID');
  await restarted.handle.stop().catch(() => {});
});
