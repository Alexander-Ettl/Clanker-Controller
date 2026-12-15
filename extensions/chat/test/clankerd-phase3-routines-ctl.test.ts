'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const { ClankerdClient, NdjsonByteFramer } = require('../lib/clankerd-client.ts');
const { RoutineRunner } = require('../lib/routine-runner.ts');

function makeTestEndpoint(prefix = 'clankerd-p3') {
  const tag = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  if (process.platform === 'win32') {
    return { endpoint: `\\\\.\\pipe\\${prefix}-${tag}`, dir: null };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
  return { endpoint: path.join(dir, 'daemon.sock'), dir };
}

async function startFakePhase3Daemon({
  token = 'c'.repeat(64),
  pid = process.pid,
  services = { routineOrchestrator: 1, ctl: 1 },
  onRpc = null,
} = {}) {
  const { endpoint, dir } = makeTestEndpoint();
  const sockets = new Set();
  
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
      framer.push(chunk, async (line) => {
        const frame = JSON.parse(line);
        if (!authenticated) {
          if (frame.kind === 'req' && frame.method === 'clankerd/authenticate' && frame.params?.token === token) {
            authenticated = true;
            send({
              v: 1, kind: 'res', id: frame.id, ok: true,
              result: { daemon: 'clankerd', version: '0.7.0-phase3', protocolVersion: 1, pid, services }
            });
          }
          return;
        }

        if (frame.kind === 'req') {
          if (onRpc) {
            const handled = await onRpc(frame, send, socket);
            if (handled) return;
          }
          send({ v: 1, kind: 'res', id: frame.id, ok: false, error: { code: 'NOT_FOUND', message: 'Unknown RPC' } });
        }
      });
    });
  });

  await new Promise((resolve) => server.listen(endpoint, resolve));

  return {
    endpoint, token,
    async close() {
      for (const s of [...sockets]) { try { s.destroy(); } catch {} }
      await new Promise((resolve) => server.close(resolve));
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    },
    pushRoutineUpdate(params) {
      for (const s of sockets) {
        if (!s.destroyed && s.writable) {
          s.write(`${JSON.stringify({ v: 1, kind: 'req', id: `clankerd-notify:${crypto.randomUUID()}`, method: 'clanker/routine.update', params })}\n`);
        }
      }
    },
    async pushCtlForward(params) {
      return new Promise((resolve, reject) => {
        const id = `ctl-fwd-${crypto.randomUUID()}`;
        const timeout = setTimeout(() => reject(new Error('timeout')), 1000);
        const req = { v: 1, kind: 'req', id, method: 'clanker/ctl.forward', params };
        
        const listener = (chunk) => {
            const str = chunk.toString();
            if (str.includes(id) && str.includes('"res"')) {
                clearTimeout(timeout);
                for(const s of sockets) s.removeListener('data', listener);
                try { resolve(JSON.parse(str.trim())); } catch(e) { reject(e); }
            }
        };
        for(const s of sockets) s.on('data', listener);

        for (const s of sockets) {
          if (!s.destroyed && s.writable) {
            s.write(`${JSON.stringify(req)}\n`);
            break;
          }
        }
      });
    }
  };
}

test('Phase 3 ClankerdClient RPCs and notifications', async (t) => {
  let latestRpc = null;
  const daemon = await startFakePhase3Daemon({
    onRpc(frame, send) {
      latestRpc = frame;
      if (frame.method === 'clanker/ctl.info') {
        send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { socketPath: '/tmp/ctl.sock', activeTokens: 5 } });
        return true;
      }
      if (frame.method === 'clanker/ctl.issue_token') {
        send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { token: 't123', socketPath: '/tmp/ctl.sock', env: { VAR: '1' } } });
        return true;
      }
      if (frame.method === 'clanker/ctl.revoke_token') {
        send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { revoked: true } });
        return true;
      }
      if (frame.method === 'clanker/routine.start') {
        send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { run: { runId: 'r1', status: 'running' } } });
        return true;
      }
      if (frame.method === 'clanker/routine.list') {
        send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { runs: [{ runId: 'r1', status: 'running' }] } });
        return true;
      }
      if (frame.method === 'clanker/routine.get') {
        send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { run: { runId: 'r1', status: 'paused' } } });
        return true;
      }
      if (frame.method === 'clanker/routine.event') {
        send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { run: { runId: 'r1', status: 'paused' } } });
        return true;
      }
      return false;
    }
  });

  t.after(() => daemon.close());

  const client = new ClankerdClient({ endpoint: daemon.endpoint, token: daemon.token });
  await client.connect();

  const ctlInfo = await client.ctlInfo();
  assert.equal(ctlInfo.socketPath, '/tmp/ctl.sock');
  assert.equal(ctlInfo.activeTokens, 5);

  const issued = await client.ctlIssueToken({ chatId: 'c1' });
  assert.equal(issued.token, 't123');
  assert.equal(issued.env.VAR, '1');

  const revoked = await client.ctlRevokeToken('t123');
  assert.equal(revoked, true);

  const startRes = await client.routineStart({ sessionDir: '/a', parentChatId: 'c1', routine: { version: 1 } });
  assert.equal(startRes.run.runId, 'r1');

  const listRes = await client.routineList();
  assert.equal(listRes.runs[0].runId, 'r1');

  const getRes = await client.routineGet('r1');
  assert.equal(getRes.run.status, 'paused');

  const eventRes = await client.routineEvent('r1', { type: 'PAUSE' });
  assert.equal(eventRes.run.status, 'paused');

  // Test notifications
  const updates = [];
  client.on('routineUpdate', u => updates.push(u));
  daemon.pushRoutineUpdate({ run: { runId: 'r2' } });
  
  await new Promise(r => setTimeout(r, 50));
  assert.equal(updates.length, 1);
  assert.equal(updates[0].run.runId, 'r2');

  // Test ctl.forward
  const unhandledFwd = await daemon.pushCtlForward({ op: 'test', params: {}, ctx: {} });
  assert.equal(unhandledFwd.ok, false);
  assert.equal(unhandledFwd.error.code, 'NO_HOST_CLIENT');

  client.setCtlForwardHandler(async (op, params) => {
    return { hi: op };
  });
  
  const handledFwd = await daemon.pushCtlForward({ op: 'test2', params: {}, ctx: {} });
  assert.equal(handledFwd.ok, true);
  assert.equal(handledFwd.result.hi, 'test2');
});

test('RoutineRunner.reconcileWithDaemon avoids auto-pausing live runs and recovers dead runs', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'routine-runner-'));
  const routinesDir = path.join(tmp, 'routines');
  fs.mkdirSync(routinesDir);
  
  fs.writeFileSync(path.join(routinesDir, 'r-live.json'), JSON.stringify({ version: 1, runId: 'r-live', status: 'running', lanes: {}, stepStates: {}, routine: { steps: [] } }));
  fs.writeFileSync(path.join(routinesDir, 'r-dead.json'), JSON.stringify({ version: 1, runId: 'r-dead', status: 'running', lanes: {}, stepStates: {}, routine: { steps: [] } }));

  const daemon = await startFakePhase3Daemon({
    onRpc(frame, send) {
      if (frame.method === 'clanker/routine.list') {
        send({ v: 1, kind: 'res', id: frame.id, ok: true, result: { runs: [{ version: 1, runId: 'r-live', status: 'running', lanes: {}, stepStates: {}, routine: { steps: [] } }] } });
        return true;
      }
      return false;
    }
  });
  t.after(() => { daemon.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

  const client = new ClankerdClient({ endpoint: daemon.endpoint, token: daemon.token });
  await client.connect();

  const runner = new RoutineRunner({
    sessionDir: tmp,
    deferReconcile: true, // Phase 3 opt-in
    useDaemonOrchestrator: true,
    hostAdapter: { runTurn: () => {} },
  });

  const res = await runner.reconcileWithDaemon(client);
  assert.deepEqual(res.reattached, ['r-live']);
  assert.deepEqual(res.paused, ['r-dead']);

  assert.equal(runner.get('r-live').status, 'running');
  assert.equal(runner.get('r-dead').status, 'paused');
  assert.equal(runner.daemonOwnedRuns.has('r-live'), true);
  assert.equal(runner.daemonOwnedRuns.has('r-dead'), false);
});
