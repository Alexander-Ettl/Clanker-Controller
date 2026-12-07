'use strict';

// Offline round-trip tests for `ai-chat-panel/lib/acp-bridge.js`:
// - Golden fixture parity against `fixtures/acp/v1-session-lifecycle.{jsonl,expected.json}`
// - `session/load` history replay (`user_message_chunk`, failed `tool_call_update`, fallback to `session/new`)
// - `session/request_permission` ACP & legacy response variants + cancellation
// - Unsupported Agent -> Client capability RPC rejection (`-32601`)
// - `session/cancel` grace-timeout fallback killing an unresponsive child process
// - Prompt content blocks with image & file attachments
// - Optional `acpAgents` wiring through `RustStreamEngine`

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');

const {
  AcpClient,
  ERR_METHOD_NOT_FOUND,
  buildPermissionResponse,
  buildPromptBlocks,
  formatAcpDiff,
  mapSessionUpdate,
} = require('../lib/acp-bridge.js');
const { RustStreamEngine } = require('../lib/rust-engine.js');
const { NdjsonByteFramer } = require('../lib/clankerd-client.js');

const ACP_FIXTURE_DIR = path.join(__dirname, 'fixtures', 'acp');

/** Helper creating an in-memory duplex ACP transport with a scripted fake agent callback. */
function createInMemoryAcpHarness(onClientMessage, clientOptions = {}) {
  const clientToAgent = new PassThrough();
  const agentToClient = new PassThrough();
  const framer = new NdjsonByteFramer();
  const receivedByAgent = [];

  const sendFromAgent = (msg) => {
    agentToClient.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  };

  clientToAgent.on('data', (chunk) => {
    framer.push(chunk, (line) => {
      const parsed = JSON.parse(line);
      receivedByAgent.push(parsed);
      onClientMessage(parsed, sendFromAgent);
    });
  });

  const client = new AcpClient({
    agent: 'acp-synthetic',
    cwd: '/home/user/workspace',
    stdin: clientToAgent,
    stdout: agentToClient,
    ...clientOptions,
  });

  return { client, sendFromAgent, receivedByAgent, clientToAgent, agentToClient };
}

test('ACP golden lifecycle fixture round-trips 1-to-1 with v1-session-lifecycle.expected.json', async (t) => {
  const rawLines = fs.readFileSync(path.join(ACP_FIXTURE_DIR, 'v1-session-lifecycle.jsonl'), 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const expected = JSON.parse(fs.readFileSync(path.join(ACP_FIXTURE_DIR, 'v1-session-lifecycle.expected.json'), 'utf8'));

  // Group agent lines from the golden fixture by trigger message so the fake agent replays exact wire lines.
  const initRes = rawLines[1];
  const sessionNewRes = rawLines[3];
  const postSessionUpdates = [rawLines[4], rawLines[5]];
  const turn1PrePermUpdates = [rawLines[7], rawLines[8], rawLines[9]];
  const permReq = rawLines[10];
  const turn1PostPermUpdates = [rawLines[12], rawLines[13], rawLines[14], rawLines[15], rawLines[16]];
  const turn1Res = rawLines[17];
  const turn2PreCancel = rawLines[19];
  const turn2Res = rawLines[21];

  let promptCount = 0;
  let pendingTurn1Id = null;
  let pendingTurn2Id = null;

  const { client, receivedByAgent } = createInMemoryAcpHarness((msg, send) => {
    if (msg.method === 'initialize') {
      send({ id: msg.id, result: initRes.result });
      return;
    }
    if (msg.method === 'session/new') {
      send({ id: msg.id, result: sessionNewRes.result });
      for (const u of postSessionUpdates) send(u);
      return;
    }
    if (msg.method === 'session/prompt') {
      promptCount += 1;
      if (promptCount === 1) {
        pendingTurn1Id = msg.id;
        for (const u of turn1PrePermUpdates) send(u);
        send(permReq);
      } else {
        pendingTurn2Id = msg.id;
        send(turn2PreCancel);
      }
      return;
    }
    if (msg.id === permReq.id && msg.result) {
      assert.deepEqual(msg.result, rawLines[11].result);
      for (const u of turn1PostPermUpdates) send(u);
      send({ id: pendingTurn1Id, result: turn1Res.result });
      return;
    }
    if (msg.method === 'session/cancel') {
      send({ id: pendingTurn2Id, result: turn2Res.result });
    }
  });
  t.after(() => client.dispose());

  const collectedEvents = [];
  client.on('event', (ev) => {
    collectedEvents.push(JSON.parse(JSON.stringify(ev)));
    if (ev.type === 'approval_required') {
      const ok = client.respondToPermission(ev.actionId, { outcome: 'selected', optionId: 'allow-once' });
      assert.equal(ok, true);
    }
    if (ev.type === 'thought' && ev.text.includes('Starting full repository audit')) {
      const ok = client.cancel();
      assert.equal(ok, true);
    }
  });

  // Turn 1: triggers initialize + session/new + prompt + permission + tool updates + deltas + end_turn
  const res1 = await client.prompt('Update hello.txt and verify it.');
  assert.equal(res1.stopReason, 'end_turn');
  assert.equal(client.sessionId, 'acp-sess-0001');
  assert.equal(client.agentCapabilities.loadSession, true);

  // Turn 2: reuses open session, streams thought, gets cancelled via `session/cancel`
  const res2 = await client.prompt('Run a full exhaustive audit.');
  assert.equal(res2.stopReason, 'cancelled');

  // Verify the exact frozen event sequence matches `v1-session-lifecycle.expected.json`!
  assert.deepEqual(collectedEvents, expected.events);

  // Verify outgoing wire requests include JSON-RPC 2.0 and expected methods in order.
  const methodsSent = receivedByAgent.filter((m) => m.method).map((m) => m.method);
  assert.deepEqual(methodsSent, [
    'initialize',
    'session/new',
    'session/prompt',
    'session/prompt',
    'session/cancel',
  ]);
  assert.equal(receivedByAgent[0].jsonrpc, '2.0');
  assert.equal(receivedByAgent[0].params.protocolVersion, 1);
  assert.deepEqual(receivedByAgent[0].params.clientCapabilities, {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
  });
});

test('ACP session/load replays user_message_chunk and failed tool_call_update, and falls back when loadSession=false', async (t) => {
  const { client } = createInMemoryAcpHarness((msg, send) => {
    if (msg.method === 'initialize') {
      send({
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true },
          agentInfo: { name: 'replay-agent', version: '1.0.0' },
        },
      });
      return;
    }
    if (msg.method === 'session/load') {
      const sid = msg.params.sessionId;
      send({
        method: 'session/update',
        params: {
          sessionId: sid,
          update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Previous user turn' } },
        },
      });
      send({
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call-fail-1',
            title: 'Run tests',
            kind: 'execute',
            status: 'in_progress',
            rawInput: { command: 'npm test' },
          },
        },
      });
      send({
        method: 'session/update',
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call-fail-1',
            status: 'failed',
            content: [{ type: 'content', content: { type: 'text', text: '1 test failed' } }],
          },
        },
      });
      send({
        id: msg.id,
        result: {
          modes: { currentModeId: 'plan', availableModes: [{ id: 'plan', name: 'Plan' }] },
        },
      });
      return;
    }
    if (msg.method === 'session/prompt') {
      send({
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Resumed!' } },
        },
      });
      send({ id: msg.id, result: { stopReason: 'end_turn' } });
    }
  }, { agent: 'acp-replay' });
  t.after(() => client.dispose());

  const events = [];
  client.on('event', (ev) => events.push(ev));

  await client.prompt('Continue', { resume: 'sess-prev-42' });

  assert.equal(client.sessionId, 'sess-prev-42');
  assert.deepEqual(events[0], { type: 'user_message', text: 'Previous user turn', agent: 'acp-replay' });
  assert.equal(events[1].type, 'tool_start');
  assert.equal(events[1].command, 'npm test');
  assert.equal(events[1].name, 'execute');
  assert.equal(events[2].type, 'tool_end');
  assert.equal(events[2].error, true);
  assert.equal(events[2].status, 'failed');
  assert.equal(events[2].output, '1 test failed');
  assert.deepEqual(events[3], { type: 'session', sessionId: 'sess-prev-42', agent: 'acp-replay' });
  assert.equal(events[4].type, 'mode_change');
  assert.equal(events[4].modeId, 'plan');
  assert.equal(events[5].type, 'delta');
  assert.equal(events[5].text, 'Resumed!');
  assert.equal(events[6].type, 'turn_complete');

  // Now verify fallback to session/new when agentCapabilities.loadSession is false.
  const methodsCalled = [];
  const noLoad = createInMemoryAcpHarness((msg, send) => {
    if (msg.method) methodsCalled.push(msg.method);
    if (msg.method === 'initialize') {
      send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } });
    } else if (msg.method === 'session/new') {
      send({ id: msg.id, result: { sessionId: 'fresh-sess-1' } });
    }
  });
  t.after(() => noLoad.client.dispose());
  await noLoad.client.ensureSession({ resume: 'cannot-load-me' });
  assert.deepEqual(methodsCalled, ['initialize', 'session/new']);
  assert.equal(noLoad.client.sessionId, 'fresh-sess-1');
});

test('ACP permission response mapping supports ACP options, cancellation, legacy booleans, and rejects unsupported host RPCs', async (t) => {
  const pending = {
    rawId: 7,
    actionId: '7',
    options: [
      { optionId: 'o-once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'o-always', name: 'Allow always', kind: 'allow_always' },
      { optionId: 'r-once', name: 'Reject once', kind: 'reject_once' },
    ],
  };

  assert.deepEqual(buildPermissionResponse(pending, { outcome: 'selected', optionId: 'o-once' }), {
    outcome: { outcome: 'selected', optionId: 'o-once' },
  });
  assert.deepEqual(buildPermissionResponse(pending, { outcome: 'cancelled' }), {
    outcome: { outcome: 'cancelled' },
  });
  assert.deepEqual(buildPermissionResponse(pending, { approved: true, always: true }), {
    outcome: { outcome: 'selected', optionId: 'o-always' },
  });
  assert.deepEqual(buildPermissionResponse(pending, { approved: false }), {
    outcome: { outcome: 'selected', optionId: 'r-once' },
  });

  // Verify unsupported Agent -> Client requests (`fs/read_text_file`, `terminal/create`) get -32601.
  const replies = [];
  const { client, sendFromAgent } = createInMemoryAcpHarness((msg, send) => {
    if (msg.method === 'initialize') {
      send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      return;
    }
    if (msg.error || msg.result) {
      replies.push(msg);
    }
  });
  t.after(() => client.dispose());

  await client.initialize();
  sendFromAgent({ id: 'host-req-1', method: 'fs/read_text_file', params: { path: '/etc/passwd' } });
  sendFromAgent({ id: 'host-req-2', method: 'terminal/create', params: { command: 'ls' } });

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(replies.length, 2);
  assert.equal(replies[0].id, 'host-req-1');
  assert.equal(replies[0].error.code, ERR_METHOD_NOT_FOUND);
  assert.equal(replies[1].id, 'host-req-2');
  assert.equal(replies[1].error.code, ERR_METHOD_NOT_FOUND);
});

test('ACP session/cancel falls back to killing unresponsive child process after cancelGraceMs', async (t) => {
  // Spawn a minimal fake ACP agent that responds to initialize/session/new, then hangs on session/prompt
  // and ignores session/cancel so the grace timeout must reap it.
  const script = [
    'const readline = require("node:readline");',
    'const rl = readline.createInterface({ input: process.stdin });',
    'rl.on("line", (line) => {',
    '  const m = JSON.parse(line);',
    '  if (m.method === "initialize") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } }) + "\\n");',
    '  else if (m.method === "session/new") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { sessionId: "hang-1" } }) + "\\n");',
    '  else if (m.method === "session/prompt") process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "hang-1", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Hanging..." } } } }) + "\\n");',
    '});',
  ].join('\n');

  const client = new AcpClient({
    agent: 'acp-hang',
    command: process.execPath,
    args: ['-e', script],
    cancelGraceMs: 120,
  });
  t.after(() => client.dispose());

  const events = [];
  let sawThought;
  const thoughtPromise = new Promise((resolve) => { sawThought = resolve; });
  let sawComplete;
  const completePromise = new Promise((resolve) => { sawComplete = resolve; });

  client.on('event', (ev) => {
    events.push(ev);
    if (ev.type === 'thought') sawThought();
    if (ev.type === 'turn_complete') sawComplete(ev);
  });

  const promptPromise = client.prompt('Please hang').catch(() => {});
  await thoughtPromise;

  const childPid = client.pid;
  assert.ok(childPid > 1, 'spawned ACP child process must have a PID');

  client.cancel();
  const done = await completePromise;
  assert.equal(done.type, 'turn_complete');
  assert.equal(done.interrupted, true);
  assert.equal(done.stopReason, 'cancelled');
  await promptPromise;

  // Confirm child process actually exited after grace-timeout termination.
  const deadline = Date.now() + 3000;
  let alive = true;
  while (Date.now() < deadline) {
    try { process.kill(childPid, 0); } catch { alive = false; break; }
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.equal(alive, false, 'hanging ACP child process must be reaped after cancelGraceMs');
});

test('buildPromptBlocks encodes image attachments inline when supported and resource_link otherwise', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-acp-att-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const imgPath = path.join(dir, 'sample.png');
  const txtPath = path.join(dir, 'notes.txt');
  fs.writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.writeFileSync(txtPath, 'hello', 'utf8');

  const blocksWithImage = buildPromptBlocks('Look at this', [imgPath, txtPath], {
    capabilities: { promptCapabilities: { image: true } },
    cwd: dir,
  });
  assert.equal(blocksWithImage.length, 3);
  assert.deepEqual(blocksWithImage[0], { type: 'text', text: 'Look at this' });
  assert.equal(blocksWithImage[1].type, 'image');
  assert.equal(blocksWithImage[1].mimeType, 'image/png');
  assert.equal(blocksWithImage[1].data, Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'));
  assert.equal(blocksWithImage[2].type, 'resource_link');
  assert.equal(blocksWithImage[2].name, 'notes.txt');

  const blocksNoImage = buildPromptBlocks('Look at this', [imgPath], {
    capabilities: { promptCapabilities: { image: false } },
    cwd: dir,
  });
  assert.equal(blocksNoImage[1].type, 'resource_link');
  assert.equal(blocksNoImage[1].name, 'sample.png');

  // Verify formatAcpDiff and non-text chunk handling
  assert.equal(formatAcpDiff('hello\n', 'hello world\n'), '-hello\n+hello world');
  assert.equal(formatAcpDiff('a\nb\nc\n', 'a\nB\nc\n'), ' a\n-b\n+B\n c');
  assert.equal(mapSessionUpdate({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'abc' } } }), null);
});

test('RustStreamEngine routes optional acpAgents through AcpClient with approval round-trip', async (t) => {
  const { client } = createInMemoryAcpHarness((msg, send) => {
    if (msg.method === 'initialize') {
      send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
      return;
    }
    if (msg.method === 'session/new') {
      send({ id: msg.id, result: { sessionId: 'engine-acp-1' } });
      return;
    }
    if (msg.method === 'session/prompt') {
      send({
        id: 55,
        method: 'session/request_permission',
        params: {
          sessionId: 'engine-acp-1',
          toolCall: { toolCallId: 'tc-1', title: 'Run lint', kind: 'execute' },
          options: [{ optionId: 'ok-1', name: 'Allow', kind: 'allow_once' }],
        },
      });
      client._promptId = msg.id;
      return;
    }
    if (msg.id === 55 && msg.result) {
      assert.deepEqual(msg.result, { outcome: { outcome: 'selected', optionId: 'ok-1' } });
      send({
        method: 'session/update',
        params: {
          sessionId: 'engine-acp-1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All clean.' } },
        },
      });
      send({ id: client._promptId, result: { stopReason: 'end_turn' } });
    }
  }, { agent: 'acp-custom' });

  const engine = new RustStreamEngine({
    cwd: '/home/user/workspace',
    acpAgents: {
      'acp-custom': () => client,
    },
  });
  t.after(() => engine.dispose());

  const events = [];
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ACP turn timed out')), 4000);
    engine.on('event', (ev) => {
      events.push(ev);
      if (ev.type === 'approval_required') {
        assert.equal(engine.respondToApproval(ev.actionId, true), true);
      }
      if (ev.type === 'turn_complete') {
        clearTimeout(timer);
        resolve(ev);
      }
    });
  });

  engine.start({ agent: 'acp-custom', prompt: 'Lint repo' });
  const complete = await done;
  assert.equal(engine._transport, 'acp');
  assert.equal(complete.stopReason, 'end_turn');
  assert.equal(events.find((e) => e.type === 'delta')?.text, 'All clean.');
});
