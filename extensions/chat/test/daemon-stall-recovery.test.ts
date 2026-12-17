'use strict';

// Tests for daemon freeze detection (`daemon_stalled` / `daemon_recovered`) and targeted
// primary-only hard-kill restart (`restartLocalDaemon({ force: true, scope: 'primary' })`).

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

require('./model-fixture.ts').seedModels();
process.env.GROQ_API_KEY = '';

const {
  readDrainingDaemons,
  recordDrainingDaemon,
  restartLocalDaemon,
} = require('../lib/clankerd-client.ts');
const { RustStreamEngine } = require('../lib/rust-engine.ts');

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeFakeDaemonClient(pid: number, onSendCommand: (cmd: any) => Promise<unknown>) {
  const engines = new Map<string, any>();
  return {
    transport: 'daemon',
    dead: false,
    isReady: true,
    pid,
    providers: new Set(['claude', 'gemini', 'codex']),
    registerEngine(chatId: string, engine: any) { engines.set(chatId, engine); },
    unregisterEngine(chatId: string) { engines.delete(chatId); },
    updateTrackedPids() {},
    sendCommand(_chatId: string | null, _turnId: string | null, command: Record<string, unknown>, opts?: { expectReply?: boolean }) {
      if (!opts?.expectReply) return null;
      return onSendCommand(command);
    },
    async attachSession(chatId: string) {
      return {
        chatId,
        active: true,
        turnId: 'turn-reattached-1',
        agent: 'claude',
        model: 'claude-opus-4-6',
        replayed: [],
        pendingApprovals: [],
      };
    },
  };
}

test('RustStreamEngine emits daemon_stalled when daemon never acknowledges start_turn and clears on recovery', async () => {
  const events: any[] = [];
  const fakeClient = makeFakeDaemonClient(664294, () => new Promise(() => { /* intentionally wedged */ }));
  const engine = new RustStreamEngine({
    chatId: 'stall-test-1',
    daemonStartAckTimeoutMs: 60,
    locateImpl: () => ({ path: '/usr/bin/fake-claude', ok: true }),
  });
  engine._ensureClient = () => fakeClient as any;
  engine.on('event', (ev: any) => events.push(ev));

  engine.start({ agent: 'claude', prompt: 'type back 1' });
  await sleep(110);

  const stalled = events.find((e) => e.type === 'daemon_stalled');
  assert.ok(stalled, 'should emit daemon_stalled when start_turn gets no reply');
  assert.equal(stalled.pid, 664294);
  assert.equal(stalled.chatId, 'stall-test-1');

  // If an event later arrives from the daemon, emit daemon_recovered.
  engine._onCoreEvent({ type: 'delta', text: 'recovered', agent: 'claude' }, engine._currentTurnId);
  assert.ok(events.some((e) => e.type === 'daemon_recovered'), 'should emit daemon_recovered on subsequent event');

  engine.dispose();
});

test('RustStreamEngine does not emit daemon_stalled when start_turn is acknowledged promptly', async () => {
  const events: any[] = [];
  const fakeClient = makeFakeDaemonClient(664295, async () => ({ ok: true, pids: [12345], idleWarm: false }));
  const engine = new RustStreamEngine({
    chatId: 'stall-test-ok',
    daemonStartAckTimeoutMs: 60,
    locateImpl: () => ({ path: '/usr/bin/fake-claude', ok: true }),
  });
  engine._ensureClient = () => fakeClient as any;
  engine.on('event', (ev: any) => events.push(ev));

  engine.start({ agent: 'claude', prompt: 'hello' });
  await sleep(110);

  assert.equal(events.some((e) => e.type === 'daemon_stalled'), false, 'promptly acknowledged start_turn must not trip watchdog');
  engine.dispose();
});

test('RustStreamEngine attachToExistingTurn probes active_pids and detects a wedged daemon after reload', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-wedged-sock-'));
  const endpoint = process.platform === 'win32'
    ? `\\\\.\\pipe\\clanker-wedged-${process.pid}-${Date.now()}`
    : path.join(tmpDir, 'wedged.sock');
  const receivedCmds: any[] = [];
  const sockets = new Set<any>();
  const server = net.createServer((socket: any) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let buf = '';
    socket.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.kind === 'req' && msg.method === 'clankerd/authenticate') {
          socket.write(`${JSON.stringify({ v: 1, kind: 'res', id: msg.id, ok: true, result: { pid: 664296, daemon: 'clankerd', version: '0.6.2', protocolVersion: 1, core: { name: 'clanker-core', version: '0.6.2', protocolVersion: 1, providers: ['claude', 'gemini', 'codex'] } } })}\n`);
        } else if (msg.kind === 'req' && msg.method === 'clankerd/attach_session') {
          socket.write(`${JSON.stringify({ v: 1, kind: 'res', id: msg.id, ok: true, result: { chatId: msg.params.chatId, active: true, turnId: 'turn-reattached-1', agent: 'claude', model: 'claude-opus-4-6', replayed: [], pendingApprovals: [] } })}\n`);
        } else if (msg.kind === 'cmd') {
          receivedCmds.push(msg.command);
          // Intentionally ignore `active_pids` to simulate a wedged multiplexer thread!
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(endpoint, resolve));
  const events: any[] = [];
  const engine = new RustStreamEngine({
    chatId: 'stall-reattach-1',
    isolatedSidecar: true,
    daemonStartAckTimeoutMs: 80,
  });
  engine.on('event', (ev: any) => events.push(ev));

  try {
    const res = await engine.attachToExistingTurn({
      daemonEndpoint: endpoint,
      daemonToken: 'fake-token',
    });
    assert.equal(res.attached, true);
    assert.equal(res.active, true);

    await sleep(140);
    assert.ok(receivedCmds.some((c) => c.type === 'active_pids'), 'attachToExistingTurn must probe active_pids on active daemon turns');
    const stalled = events.find((e) => e.type === 'daemon_stalled');
    assert.ok(stalled, 'reattached turn on a wedged daemon must emit daemon_stalled');
    assert.equal(stalled.pid, 664296);
  } finally {
    engine.dispose();
    for (const s of sockets) { try { s.destroy(); } catch {} }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('restartLocalDaemon({ force: true, scope: "primary" }) hard-kills an unresponsive primary PID and leaves draining daemons untouched', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-stall-kill-'));
  const statePath = path.join(tmpDir, 'session.json');
  const drainingPath = path.join(tmpDir, 'draining.json');
  const fakeSocket = path.join(tmpDir, 'stuck.sock');
  fs.writeFileSync(fakeSocket, '');

  // Spawn a real dummy process that ignores SIGTERM (simulating a completely frozen daemon).
  const stuckProc = spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
    { stdio: 'ignore' },
  );
  // Spawn a second dummy process representing a healthy older draining daemon.
  const drainingProc = spawn(
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000);'],
    { stdio: 'ignore' },
  );

  try {
    assert.ok(stuckProc.pid && stuckProc.pid > 1);
    assert.ok(drainingProc.pid && drainingProc.pid > 1);

    fs.writeFileSync(statePath, JSON.stringify({
      endpoint: fakeSocket,
      token: 'tok-stuck',
      pid: stuckProc.pid,
      protocolVersion: 1,
      startedAt: Date.now(),
    }));
    recordDrainingDaemon({
      endpoint: path.join(tmpDir, 'draining.sock'),
      token: 'tok-draining',
      pid: drainingProc.pid,
      binarySha256: null,
      drainedAt: Date.now(),
    }, drainingPath);

    const fakeBin = path.join(tmpDir, 'fake-clankerd');
    fs.writeFileSync(fakeBin, '#!/bin/sh\n');

    const result = await restartLocalDaemon({
      force: true,
      scope: 'primary',
      statePath,
      drainingPath,
      daemonBinaryPath: fakeBin,
      spawnSharedImpl: async () => ({
        endpoint: path.join(tmpDir, 'fresh.sock'),
        token: 'tok-fresh',
        pid: 999999,
        shared: true,
        dead: false,
        stop: async () => {},
      }),
    });

    assert.equal(result.mode, 'forced');
    assert.equal(result.previousPid, stuckProc.pid);
    assert.equal(result.preservedDraining, true);
    assert.equal(result.handle?.pid, 999999);

    // Stuck primary PID must actually be dead (SIGKILL escalation worked).
    let stuckAlive = true;
    try { process.kill(stuckProc.pid, 0); } catch { stuckAlive = false; }
    assert.equal(stuckAlive, false, 'unresponsive primary PID must be terminated');

    // Older draining daemon PID and entry must be completely untouched.
    let drainingAlive = false;
    try { process.kill(drainingProc.pid, 0); drainingAlive = true; } catch { drainingAlive = false; }
    assert.equal(drainingAlive, true, 'older draining daemon PID must remain alive');
    const keptDraining = readDrainingDaemons(drainingPath);
    assert.equal(keptDraining.length, 1);
    assert.equal(keptDraining[0].pid, drainingProc.pid);
  } finally {
    try { if (stuckProc.pid) process.kill(stuckProc.pid, 'SIGKILL'); } catch {}
    try { if (drainingProc.pid) process.kill(drainingProc.pid, 'SIGKILL'); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
