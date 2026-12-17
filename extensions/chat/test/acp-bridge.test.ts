'use strict';

// Offline round-trip tests for `extensions/chat/lib/acp-bridge.ts`:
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
  DEFAULT_CLIENT_CAPABILITIES,
  ERR_INVALID_PARAMS,
  ERR_METHOD_NOT_FOUND,
  buildPermissionResponse,
  buildPromptBlocks,
  formatAcpDiff,
  mapSessionUpdate,
  mapSessionUpdateEvents,
  probeAcpAgent,
} = require('../lib/acp-bridge.ts');
const { RustStreamEngine } = require('../lib/rust-engine.ts');
const { NdjsonByteFramer } = require('../lib/clankerd-client.ts');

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
  }, {
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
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

  // Verify unsupported Agent -> Client requests (`fs/read_text_file`, `terminal/create`) get -32601 when disabled.
  const replies = [];
  const { client, sendFromAgent } = createInMemoryAcpHarness((msg, send) => {
    if (msg.method === 'initialize') {
      send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      return;
    }
    if (msg.error || msg.result) {
      replies.push(msg);
    }
  }, {
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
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

  // Verify formatAcpDiff and non-text chunk handling (image, resource_link, unknown)
  assert.equal(formatAcpDiff('hello\n', 'hello world\n'), '-hello\n+hello world');
  assert.equal(formatAcpDiff('a\nb\nc\n', 'a\nB\nc\n'), ' a\n-b\n+B\n c');
  const imgDelta = mapSessionUpdate({
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'abc', mimeType: 'image/png' } },
  }, { agent: 'acp-img' });
  assert.equal(imgDelta.type, 'delta');
  assert.deepEqual(imgDelta.images, [{ data: 'abc', mime: 'image/png', mediaType: 'image/png' }]);

  const linkDelta = mapSessionUpdate({
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'resource_link', uri: 'file:///tmp/a.txt', name: 'a.txt' } },
  }, { agent: 'acp-img' });
  assert.equal(linkDelta.type, 'delta');
  assert.equal(linkDelta.text, '[a.txt](file:///tmp/a.txt)');
  assert.equal(linkDelta.resourceLink.uri, 'file:///tmp/a.txt');

  assert.equal(mapSessionUpdate({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'audio', data: 'xyz' } } }), null);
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
    permissionMode: 'ask',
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

test('acp-presets sanitizes entries, registers dynamic providers, and syncs live into MODEL_CATALOG', (t) => {
  const {
    ACP_STARTER_PRESETS,
    parseArgsString,
    formatArgsString,
    sanitizeAcpAgents,
    syncAcpProviders,
    listAcpAgentsForUi,
  } = require('../lib/acp-presets.ts');
  const providers = require('../lib/providers/index.ts');
  const { CliHub } = require('../lib/cli-tools.ts');
  const { MODEL_CATALOG, AVAILABLE_MODELS, setModelCatalog, setFavoriteModels, setEnabledAgents } = require('../lib/model-catalog.ts');

  const prevCatalog = [...AVAILABLE_MODELS];
  const prevFavs = [...MODEL_CATALOG];
  t.after(() => {
    syncAcpProviders({}, providers);
    setEnabledAgents(providers.ids());
    setModelCatalog(prevCatalog);
    setFavoriteModels(prevFavs);
  });

  assert.ok(ACP_STARTER_PRESETS.some((p) => p.id === 'opencode' && p.command === 'opencode'));
  assert.deepEqual(parseArgsString('acp --model "sonnet 4" --flag'), ['acp', '--model', 'sonnet 4', '--flag']);
  assert.equal(formatArgsString(['acp', '--model', 'sonnet 4']), 'acp --model "sonnet 4"');

  const cleaned = sanitizeAcpAgents({
    OpenCode: { command: 'opencode', args: 'acp --stdio', label: 'OpenCode Local', model: 'oc-1', mode: 'code' },
    'bad id!': { command: 'nope' },
    empty: { command: '   ' },
  });
  assert.deepEqual(Object.keys(cleaned), ['opencode']);
  assert.deepEqual(cleaned.opencode.args, ['acp', '--stdio']);

  const uiList = listAcpAgentsForUi(cleaned);
  assert.equal(uiList.length, 1);
  assert.equal(uiList[0].label, 'OpenCode Local');
  assert.equal(uiList[0].argsText, 'acp --stdio');

  const synced = syncAcpProviders(cleaned, providers);
  assert.deepEqual(synced.customIds, ['opencode']);
  assert.equal(providers.has('opencode'), true);
  assert.equal(providers.get('opencode').isAcp, true);

  let savedFavs = [];
  let broadcasts = [];
  const hub = new CliHub({
    store: { get: () => savedFavs, set: (v) => { savedFavs = v; } },
    promptStore: { get: () => ({}), set: () => {} },
    cacheStore: { get: () => [], set: () => {} },
    broadcast: (msg) => broadcasts.push(msg),
  });
  hub.syncAcpModels(synced.models);

  assert.ok(AVAILABLE_MODELS.some((m) => m.id === 'acp:opencode' && m.agent === 'opencode'));
  assert.ok(MODEL_CATALOG.some((m) => m.id === 'acp:opencode' && m.label === 'OpenCode Local'));
  const catalogMsg = broadcasts.find((m) => m.type === 'modelCatalog');
  assert.ok(catalogMsg?.providers?.some((p) => p.id === 'opencode' && p.isAcp === true));
  assert.ok(catalogMsg?.accentCss?.includes('--opencode-color'));

  // Removing the ACP agent unregisters the dynamic provider and strips it from MODEL_CATALOG.
  const removed = syncAcpProviders({}, providers);
  hub.syncAcpModels(removed.models);
  assert.equal(providers.has('opencode'), false);
  assert.equal(MODEL_CATALOG.some((m) => m.id === 'acp:opencode'), false);
});

test('E2E spawned OpenCode-style ACP agent: initialize -> session/new -> set_mode/set_model/set_config_option -> prompt + -32601 tolerance', async (t) => {
  assert.deepEqual(DEFAULT_CLIENT_CAPABILITIES, {
    fs: { readTextFile: true, writeTextFile: true },
    terminal: true,
  });

  const serverScript = `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
    let curMode = 'code';
    let curModel = 'oc-default';
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const m = JSON.parse(line);
      if (m.method === 'initialize') {
        send({
          id: m.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
            agentInfo: { name: 'opencode-mock', title: 'OpenCode Mock', version: '2.0.0' },
            authMethods: [],
          },
        });
      } else if (m.method === 'session/new') {
        send({
          id: m.id,
          result: {
            sessionId: 'oc-sess-1',
            modes: {
              currentModeId: 'code',
              availableModes: [
                { id: 'code', name: 'Code' },
                { id: 'plan', name: 'Plan' },
              ],
            },
            models: {
              currentModelId: 'oc-default',
              availableModels: [
                { modelId: 'oc-default', name: 'Default' },
                { modelId: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
              ],
            },
            configOptions: [{ id: 'thinking', name: 'Thinking', currentValue: 'medium' }],
          },
        });
      } else if (m.method === 'session/set_mode') {
        curMode = m.params.modeId;
        send({ id: m.id, result: {} });
        send({ method: 'session/update', params: { sessionId: 'oc-sess-1', update: { sessionUpdate: 'current_mode_update', currentModeId: curMode } } });
      } else if (m.method === 'session/set_model') {
        curModel = m.params.modelId;
        send({ id: m.id, result: {} });
      } else if (m.method === 'session/set_config_option') {
        const nextOpts = [{ id: m.params.configId, name: 'Thinking', currentValue: m.params.value }];
        send({ id: m.id, result: { configOptions: nextOpts } });
      } else if (m.method === 'session/prompt') {
        send({ method: 'session/update', params: { sessionId: 'oc-sess-1', update: { sessionUpdate: 'session_info_update', title: 'Refactor Plan', updatedAt: '2026-12-09T12:00:00Z' } } });
        send({ method: 'session/update', params: { sessionId: 'oc-sess-1', update: { sessionUpdate: 'config_option_update', configOptions: [{ id: 'thinking', name: 'Thinking', currentValue: 'high' }] } } });
        send({ method: 'session/update', params: { sessionId: 'oc-sess-1', update: { sessionUpdate: 'usage_update', used: 4200, size: 128000 } } });
        send({ method: 'session/update', params: { sessionId: 'oc-sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'mode=' + curMode + ',model=' + curModel } } } });
        send({ id: m.id, result: { stopReason: 'end_turn' } });
      }
    });
  `;

  const client = new AcpClient({
    agent: 'opencode',
    command: process.execPath,
    args: ['-e', serverScript],
    mode: 'plan',
    model: 'claude-sonnet-4',
  });
  t.after(() => client.dispose());

  const events = [];
  client.on('event', (ev) => events.push(ev));

  const res = await client.prompt('Draft plan');
  assert.equal(res.stopReason, 'end_turn');
  assert.equal(client.sessionId, 'oc-sess-1');
  assert.equal(client.currentModeId, 'plan');
  assert.equal(client.currentModelId, 'claude-sonnet-4');
  assert.equal(client.availableModes.length, 2);
  assert.equal(client.availableModels.length, 2);
  assert.equal(client.sessionInfo?.title, 'Refactor Plan');

  const delta = events.find((e) => e.type === 'delta');
  assert.equal(delta?.text, 'mode=plan,model=claude-sonnet-4');
  const usage = events.find((e) => e.type === 'usage');
  assert.equal(usage?.contextTokens, 4200);
  assert.equal(usage?.contextWindow, 128000);
  assert.equal(usage?.tokens, 4200);
  assert.equal(usage?.limit, 128000);

  await client.setConfigOption('thinking', 'high');
  assert.equal(client.configOptions[0]?.currentValue, 'high');

  // Verify -32601 on session/set_mode and session/set_model is tolerated gracefully without failing the turn.
  const noModeScript = `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const m = JSON.parse(line);
      if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (m.method === 'session/new') send({ id: m.id, result: { sessionId: 'no-mode-1' } });
      else if (m.method === 'session/set_mode' || m.method === 'session/set_model') {
        send({ id: m.id, error: { code: -32601, message: 'Method not found: ' + m.method } });
      } else if (m.method === 'session/prompt') {
        send({ method: 'session/update', params: { sessionId: 'no-mode-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Still succeeded' } } } });
        send({ id: m.id, result: { stopReason: 'end_turn' } });
      }
    });
  `;
  const tolerant = new AcpClient({
    agent: 'acp-minimal',
    command: process.execPath,
    args: ['-e', noModeScript],
    mode: 'plan',
    model: 'my-model',
  });
  t.after(() => tolerant.dispose());
  const diags = [];
  const tEvents = [];
  tolerant.on('diagnostic', (d) => diags.push(d.text));
  tolerant.on('event', (e) => tEvents.push(e));

  const res2 = await tolerant.prompt('Hello');
  assert.equal(res2.stopReason, 'end_turn');
  assert.equal(tEvents.find((e) => e.type === 'delta')?.text, 'Still succeeded');
  assert.ok(diags.some((d) => d.includes('session/set_mode')));
  assert.ok(diags.some((d) => d.includes('session/set_model')));
});

test('E2E spawned Goose-style ACP agent: session/load error falls back cleanly to session/new', async (t) => {
  const gooseScript = `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const m = JSON.parse(line);
      if (m.method === 'initialize') {
        send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'goose-mock', version: '1.2.0' } } });
      } else if (m.method === 'session/load') {
        send({ id: m.id, error: { code: -32002, message: 'Session not found on disk' } });
      } else if (m.method === 'session/new') {
        send({ id: m.id, result: { sessionId: 'goose-fresh-99' } });
      } else if (m.method === 'session/prompt') {
        send({ method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered on ' + m.params.sessionId } } } });
        send({ id: m.id, result: { stopReason: 'end_turn' } });
      }
    });
  `;

  const client = new AcpClient({
    agent: 'goose',
    command: process.execPath,
    args: ['-e', gooseScript],
  });
  t.after(() => client.dispose());

  const diags = [];
  const events = [];
  client.on('diagnostic', (d) => diags.push(d.text));
  client.on('event', (e) => events.push(e));

  const res = await client.prompt('Continue work', { resume: 'stale-sess-404' });
  assert.equal(res.stopReason, 'end_turn');
  assert.equal(client.sessionId, 'goose-fresh-99');
  assert.equal(events.find((e) => e.type === 'delta')?.text, 'Recovered on goose-fresh-99');
  assert.ok(diags.some((d) => d.includes('session/load') && d.includes('falling back to session/new')));
});

test('E2E spawned Cline-style ACP agent: workspace-confined fs/read_text_file (line/limit), fs/write_text_file, and path traversal/symlink rejection (-32602)', async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-acp-ws-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-acp-out-'));
  let client = null;
  t.after(async () => {
    const pid = client?.pid;
    try { client?.dispose(); } catch { /* ignore */ }
    if (Number.isInteger(pid) && pid > 1) {
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        try { process.kill(pid, 0); } catch { break; }
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    fs.rmSync(outsideDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const outsideSecret = path.join(outsideDir, 'secret.txt');
  fs.writeFileSync(outsideSecret, 'TOP_SECRET', 'utf8');
  const escapeLink = path.join(workspace, 'escape-link.txt');
  fs.symlinkSync(outsideSecret, escapeLink);

  const clineScript = `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
    const pending = new Map();
    let reqSeq = 500;
    const callClient = (method, params) => new Promise((resolve) => {
      const id = 'srv-' + (++reqSeq);
      pending.set(id, resolve);
      send({ id, method, params });
    });
    rl.on('line', async (line) => {
      if (!line.trim()) return;
      const m = JSON.parse(line);
      if (m.id && !m.method && pending.has(m.id)) {
        const resolve = pending.get(m.id);
        pending.delete(m.id);
        resolve(m);
        return;
      }
      if (m.method === 'initialize') {
        send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'cline-mock', version: '1.0.0' } } });
      } else if (m.method === 'session/new') {
        send({ id: m.id, result: { sessionId: 'cline-1' } });
      } else if (m.method === 'session/prompt') {
        const w = await callClient('fs/write_text_file', {
          path: 'nested/notes.txt',
          content: 'line1\\nline2\\nline3\\nline4\\n',
        });
        const r = await callClient('fs/read_text_file', {
          path: 'nested/notes.txt',
          line: 2,
          limit: 2,
        });
        const travRead = await callClient('fs/read_text_file', {
          path: '../../etc/passwd',
        });
        const travWrite = await callClient('fs/write_text_file', {
          path: '../outside-pwn.txt',
          content: 'nope',
        });
        const symRead = await callClient('fs/read_text_file', {
          path: 'escape-link.txt',
        });
        const summary = JSON.stringify({
          writeOk: !w.error,
          sliced: r.result?.content,
          travReadCode: travRead.error?.code,
          travWriteCode: travWrite.error?.code,
          symReadCode: symRead.error?.code,
        });
        send({ method: 'session/update', params: { sessionId: 'cline-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: summary } } } });
        send({ id: m.id, result: { stopReason: 'end_turn' } });
      }
    });
  `;

  client = new AcpClient({
    agent: 'cline',
    cwd: workspace,
    command: process.execPath,
    args: ['-e', clineScript],
  });

  const events = [];
  client.on('event', (ev) => events.push(ev));

  const res = await client.prompt('Verify workspace fs');
  assert.equal(res.stopReason, 'end_turn');

  const summary = JSON.parse(events.find((e) => e.type === 'delta')?.text || '{}');
  assert.equal(summary.writeOk, true);
  assert.equal(summary.sliced, 'line2\nline3');
  assert.equal(summary.travReadCode, ERR_INVALID_PARAMS);
  assert.equal(summary.travWriteCode, ERR_INVALID_PARAMS);
  assert.equal(summary.symReadCode, ERR_INVALID_PARAMS);
  assert.equal(fs.readFileSync(path.join(workspace, 'nested', 'notes.txt'), 'utf8'), 'line1\nline2\nline3\nline4\n');
});

test('E2E spawned Kimi-style ACP agent: terminal/* lifecycle, bounded output, and tool_call_update terminal block resolution', async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-acp-term-'));
  let client = null;
  t.after(async () => {
    const pid = client?.pid;
    try { client?.dispose(); } catch { /* ignore */ }
    if (Number.isInteger(pid) && pid > 1) {
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        try { process.kill(pid, 0); } catch { break; }
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const kimiScript = `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
    const pending = new Map();
    let seq = 1;
    const callClient = (method, params) => new Promise((resolve) => {
      const id = 'k-' + (++seq);
      pending.set(id, resolve);
      send({ id, method, params });
    });
    rl.on('line', async (line) => {
      if (!line.trim()) return;
      const m = JSON.parse(line);
      if (m.id && !m.method && pending.has(m.id)) {
        const resolve = pending.get(m.id);
        pending.delete(m.id);
        resolve(m);
        return;
      }
      if (m.method === 'initialize') {
        send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'kimi-mock', version: '1.0.0' } } });
      } else if (m.method === 'session/new') {
        send({ id: m.id, result: { sessionId: 'kimi-1' } });
      } else if (m.method === 'session/prompt') {
        const created = await callClient('terminal/create', {
          command: process.execPath,
          args: ['-e', 'process.stdout.write("TERMINAL_OK_" + process.env.KIMI_TOKEN)'],
          env: [{ name: 'KIMI_TOKEN', value: '42' }],
        });
        const tid = created.result.terminalId;
        send({
          method: 'session/update',
          params: {
            sessionId: 'kimi-1',
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'tc-term-1',
              title: 'Run check',
              kind: 'execute',
              status: 'in_progress',
              _meta: { claudeCode: { toolName: 'Bash' } },
            },
          },
        });
        const waited = await callClient('terminal/wait_for_exit', { terminalId: tid });
        const out = await callClient('terminal/output', { terminalId: tid });
        await callClient('terminal/release', { terminalId: tid });

        // Reference the released terminalId in tool_call_update to verify output still resolves.
        send({
          method: 'session/update',
          params: {
            sessionId: 'kimi-1',
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'tc-term-1',
              status: 'completed',
              content: [{ type: 'terminal', terminalId: tid }],
            },
          },
        });

        // Also test bounded outputByteLimit truncation.
        const bounded = await callClient('terminal/create', {
          command: process.execPath,
          args: ['-e', 'process.stdout.write("A".repeat(120) + "TAIL")'],
          outputByteLimit: 16,
        });
        await callClient('terminal/wait_for_exit', { terminalId: bounded.result.terminalId });
        const boundedOut = await callClient('terminal/output', { terminalId: bounded.result.terminalId });
        await callClient('terminal/release', { terminalId: bounded.result.terminalId });

        send({
          method: 'session/update',
          params: {
            sessionId: 'kimi-1',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: {
                type: 'text',
                text: JSON.stringify({
                  exitCode: waited.result.exitCode,
                  output: out.result.output,
                  truncated: boundedOut.result.truncated,
                  tail: boundedOut.result.output,
                }),
              },
            },
          },
        });
        send({ id: m.id, result: { stopReason: 'end_turn' } });
      }
    });
  `;

  client = new AcpClient({
    agent: 'kimi',
    cwd: workspace,
    command: process.execPath,
    args: ['-e', kimiScript],
  });

  const events = [];
  client.on('event', (ev) => events.push(ev));

  const res = await client.prompt('Run terminal');
  assert.equal(res.stopReason, 'end_turn');

  const toolStart = events.find((e) => e.type === 'tool_start');
  const toolEnd = events.find((e) => e.type === 'tool_end');
  assert.equal(toolStart?.name, 'Bash');
  assert.equal(toolEnd?.output, 'TERMINAL_OK_42');
  assert.equal(toolEnd?.error, false);

  const summary = JSON.parse(events.find((e) => e.type === 'delta')?.text || '{}');
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.output, 'TERMINAL_OK_42');
  assert.equal(summary.truncated, true);
  assert.ok(summary.tail.endsWith('TAIL'));
  assert.ok(Buffer.byteLength(summary.tail, 'utf8') <= 16);
});

test('ACP wire mapping handles single-shot terminal tool_call, rawOutput objects, diff blocks, plan, and usage_update', () => {
  const singleShot = mapSessionUpdateEvents({
    sessionId: 's-1',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-done',
      title: 'Run tests',
      kind: 'execute',
      status: 'completed',
      _meta: { claudeCode: { toolName: 'Bash' } },
      rawInput: { command: 'npm test' },
      rawOutput: { stdout: '5 passed', stderr: '' },
    },
  }, { agent: 'opencode', cwd: '/repo' });

  assert.equal(singleShot.length, 2);
  assert.equal(singleShot[0].type, 'tool_start');
  assert.equal(singleShot[0].name, 'Bash');
  assert.equal(singleShot[0].command, 'npm test');
  assert.equal(singleShot[0].output, '5 passed');
  assert.equal(singleShot[1].type, 'tool_end');
  assert.equal(singleShot[1].name, 'Bash');
  assert.equal(singleShot[1].error, false);
  assert.equal(singleShot[1].output, '5 passed');

  const singleFail = mapSessionUpdateEvents({
    sessionId: 's-1',
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-fail',
      title: 'Read missing',
      kind: 'read',
      status: 'failed',
      _meta: { toolName: 'ReadFile' },
      rawInput: { file_path: 'missing.txt' },
      rawOutput: { error: 'ENOENT' },
    },
  }, { agent: 'opencode', cwd: '/repo' });
  assert.equal(singleFail.length, 2);
  assert.equal(singleFail[0].name, 'ReadFile');
  assert.equal(singleFail[0].file, 'missing.txt');
  assert.equal(singleFail[1].type, 'tool_end');
  assert.equal(singleFail[1].error, true);
  assert.equal(singleFail[1].output, 'ENOENT');

  const diffEnd = mapSessionUpdate({
    sessionId: 's-1',
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-edit',
      status: 'completed',
      content: [{ type: 'diff', path: 'a.js', oldText: 'const x = 1;\n', newText: 'const x = 2;\n' }],
    },
  }, { agent: 'opencode' });
  assert.equal(diffEnd.type, 'tool_end');
  assert.equal(diffEnd.diff, '-const x = 1;\n+const x = 2;');

  const planEv = mapSessionUpdate({
    sessionId: 's-1',
    update: {
      sessionUpdate: 'plan',
      entries: [{ content: 'Step 1', priority: 'high', status: 'in_progress' }],
    },
  }, { agent: 'opencode' });
  assert.equal(planEv.type, 'plan');
  assert.equal(planEv.entries[0].content, 'Step 1');

  const usageEv = mapSessionUpdate({
    sessionId: 's-1',
    update: { sessionUpdate: 'usage_update', used: 9000, size: 200000 },
  }, { agent: 'opencode' });
  assert.deepEqual(usageEv, {
    type: 'usage',
    contextTokens: 9000,
    tokens: 9000,
    contextWindow: 200000,
    limit: 200000,
    agent: 'opencode',
  });
});

test('RustStreamEngine ACP fullAccess auto-approves vs ask prompts UI, forwards env/model/planMode, and disposes on acpAgents change', async (t) => {
  const permServerScript = `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
    let curMode = 'code';
    let curModel = 'default';
    let pendingPromptId = null;
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const m = JSON.parse(line);
      if (m.method === 'initialize') {
        send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      } else if (m.method === 'session/new') {
        send({
          id: m.id,
          result: {
            sessionId: 'perm-sess-1',
            modes: { currentModeId: 'code', availableModes: [{ id: 'code', name: 'Code' }, { id: 'plan', name: 'Plan' }] },
          },
        });
      } else if (m.method === 'session/set_mode') {
        curMode = m.params.modeId;
        send({ id: m.id, result: {} });
      } else if (m.method === 'session/set_model') {
        curModel = m.params.modelId;
        send({ id: m.id, result: {} });
      } else if (m.method === 'session/prompt') {
        pendingPromptId = m.id;
        send({
          id: 777,
          method: 'session/request_permission',
          params: {
            sessionId: 'perm-sess-1',
            toolCall: { toolCallId: 'tc-perm', title: 'Run build', kind: 'execute' },
            options: [
              { optionId: 'opt-allow-once', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'opt-reject', name: 'Reject', kind: 'reject_once' },
            ],
          },
        });
      } else if (m.id === 777 && m.result) {
        const picked = m.result?.outcome?.optionId || 'none';
        send({
          method: 'session/update',
          params: {
            sessionId: 'perm-sess-1',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: {
                type: 'text',
                text: JSON.stringify({ picked, mode: curMode, model: curModel, env: process.env.CUSTOM_ACP_FLAG }),
              },
            },
          },
        });
        send({ id: pendingPromptId, result: { stopReason: 'end_turn' } });
      }
    });
  `;

  // 1. fullAccess auto-approves immediately without emitting approval_required to UI.
  const fullEngine = new RustStreamEngine({
    cwd: process.cwd(),
    permissionMode: 'fullAccess',
    acpAgents: {
      'acp-auto': {
        command: process.execPath,
        args: ['-e', permServerScript],
        env: { CUSTOM_ACP_FLAG: 'yes-env' },
        model: 'spec-model',
      },
    },
  });
  t.after(() => fullEngine.dispose());

  const fullEvents = [];
  const fullDone = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fullAccess ACP turn timed out')), 5000);
    fullEngine.on('event', (ev) => {
      fullEvents.push(ev);
      if (ev.type === 'turn_complete') {
        clearTimeout(timer);
        resolve(ev);
      }
    });
  });

  fullEngine.start({ agent: 'acp-auto', prompt: 'Build it', planMode: true, model: 'override-model' });
  await fullDone;

  assert.equal(fullEvents.some((e) => e.type === 'approval_required'), false, 'fullAccess must auto-approve without stalling UI');
  const fullInfo = JSON.parse(fullEvents.find((e) => e.type === 'delta')?.text || '{}');
  assert.equal(fullInfo.picked, 'opt-allow-once');
  assert.equal(fullInfo.mode, 'plan');
  assert.equal(fullInfo.model, 'override-model');
  assert.equal(fullInfo.env, 'yes-env');

  // Verify setAcpMode / setAcpModel passthrough on the warm client.
  assert.equal(await fullEngine.setAcpMode('code', 'acp-auto'), true);
  assert.equal(await fullEngine.setAcpModel('next-model', 'acp-auto'), true);

  // Verify changing acpAgents config cleanly disposes the previous client.
  const prevClient = fullEngine._acpClients.get('acp-auto');
  assert.ok(prevClient && !prevClient._closed);
  fullEngine.acpAgents = {};
  assert.equal(prevClient._closed, true);
  assert.equal(fullEngine._acpClients.size, 0);

  // 2. ask mode surfaces approval_required to UI and waits for respondToApproval.
  const askEngine = new RustStreamEngine({
    cwd: process.cwd(),
    permissionMode: 'ask',
    acpAgents: {
      'acp-ask': {
        command: process.execPath,
        args: ['-e', permServerScript],
        env: { CUSTOM_ACP_FLAG: 'ask-env' },
      },
    },
  });
  t.after(() => askEngine.dispose());

  let sawApprovalUi = false;
  const askEvents = [];
  const askDone = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ask ACP turn timed out')), 5000);
    askEngine.on('event', (ev) => {
      askEvents.push(ev);
      if (ev.type === 'approval_required') {
        sawApprovalUi = true;
        assert.equal(askEngine.respondToApproval(ev.actionId, true), true);
      }
      if (ev.type === 'turn_complete') {
        clearTimeout(timer);
        resolve(ev);
      }
    });
  });

  askEngine.start({ agent: 'acp-ask', prompt: 'Build it' });
  await askDone;
  assert.equal(sawApprovalUi, true, 'ask mode must surface approval_required to UI');
  const askInfo = JSON.parse(askEvents.find((e) => e.type === 'delta')?.text || '{}');
  assert.equal(askInfo.picked, 'opt-allow-once');
  assert.equal(askInfo.env, 'ask-env');
});

test('probeAcpAgent succeeds against a real spawned mock ACP server and reports missing commands cleanly', async () => {
  const probeScript = `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const m = JSON.parse(line);
      if (m.method === 'initialize') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: m.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
            agentInfo: { name: 'probe-agent', title: 'Probe Agent', version: '3.1.4' },
            authMethods: [{ id: 'api-key', name: 'API Key' }],
          },
        }) + '\\n');
      }
    });
  `;

  const okRes = await probeAcpAgent({
    id: 'probe-test',
    command: process.execPath,
    args: ['-e', probeScript],
    timeoutMs: 5000,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.commandFound, true);
  assert.equal(okRes.resolvedPath, process.execPath);
  assert.equal(okRes.protocolVersion, 1);
  assert.deepEqual(okRes.agentInfo, { name: 'probe-agent', title: 'Probe Agent', version: '3.1.4' });
  assert.equal(okRes.agentCapabilities.loadSession, true);
  assert.equal(okRes.authMethods.length, 1);
  assert.equal(typeof okRes.latencyMs, 'number');
  assert.equal(okRes.error, null);

  const missingRes = await probeAcpAgent({
    id: 'missing-test',
    command: 'definitely-nonexistent-acp-command-99999',
    timeoutMs: 2000,
  });
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.commandFound, false);
  assert.equal(missingRes.resolvedPath, null);
  assert.equal(missingRes.error.includes('Command not found'), true);
});

test('RustStreamEngine _handleHostCapability shares workspace-confined fs/*, -32602 path-escape, and terminal/* with cleanup on dispose', async (t) => {
  const { RustStreamEngine } = require('../lib/rust-engine.ts');
  const { ERR_INVALID_PARAMS } = require('../lib/acp-host-capabilities.ts');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-rust-acp-cap-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-rust-acp-out-'));
  t.after(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  const engine = new RustStreamEngine({ cwd: tmp });
  t.after(() => engine.dispose());

  // 1. fs/write_text_file + fs/read_text_file (with line/limit)
  await engine._handleHostCapability('fs/write_text_file', {
    path: 'nested/hello.txt',
    content: 'line1\nline2\nline3\n',
  });
  const readRes = await engine._handleHostCapability('fs/read_text_file', {
    path: 'nested/hello.txt',
    line: 2,
    limit: 1,
  });
  assert.equal(readRes.content, 'line2');

  // 2. Path traversal and symlink escape throw JSON-RPC -32602
  await assert.rejects(
    () => engine._handleHostCapability('fs/read_text_file', { path: '../outside.txt' }),
    (err) => err && err.code === ERR_INVALID_PARAMS && /escapes workspace root/i.test(err.message),
  );
  const outsideFile = path.join(outside, 'secret.txt');
  fs.writeFileSync(outsideFile, 'secret', 'utf8');
  const linkPath = path.join(tmp, 'escape-link.txt');
  try {
    fs.symlinkSync(outsideFile, linkPath);
    await assert.rejects(
      () => engine._handleHostCapability('fs/read_text_file', { path: 'escape-link.txt' }),
      (err) => err && err.code === ERR_INVALID_PARAMS && /symlink|escapes workspace root/i.test(err.message),
    );
  } catch (err) {
    if (err?.code !== 'EPERM' && err?.code !== 'EACCES') throw err;
  }

  // 3. terminal/create -> wait_for_exit -> output -> release
  const created = await engine._handleHostCapability('terminal/create', {
    command: process.execPath,
    args: ['-e', 'process.stdout.write("rust-cap-term-ok\\n")'],
  });
  assert.ok(created.terminalId);
  const exitStatus = await engine._handleHostCapability('terminal/wait_for_exit', {
    terminalId: created.terminalId,
  });
  assert.equal(exitStatus.exitCode, 0);
  const out = await engine._handleHostCapability('terminal/output', {
    terminalId: created.terminalId,
  });
  assert.match(out.output, /rust-cap-term-ok/);
  await engine._handleHostCapability('terminal/release', { terminalId: created.terminalId });

  // 4. Long-lived terminal is killed cleanly on engine.dispose()
  const sleeper = await engine._handleHostCapability('terminal/create', {
    command: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 60000)'],
  });
  assert.equal(engine._acpHostCapabilities._terminals.has(sleeper.terminalId), true);
  engine.dispose();
  assert.equal(engine._acpHostCapabilities, null);
});

test('E2E Rust clanker-core AcpDriver round-trips fs/*, -32602 path-escape, and terminal/* through RustStreamEngine', async (t) => {
  const { RustStreamEngine, resolveCoreBinary, verifyCoreHandshake, shutdownSharedCore } = require('../lib/rust-engine.ts');
  const binName = process.platform === 'win32' ? 'clanker-core.exe' : 'clanker-core';
  const candidates = [
    process.env.CARGO_TARGET_DIR ? path.join(process.env.CARGO_TARGET_DIR, 'debug', binName) : '',
    process.env.CARGO_TARGET_DIR ? path.join(process.env.CARGO_TARGET_DIR, 'release', binName) : '',
    resolveCoreBinary({ allowDevTarget: true }) || '',
  ].filter((p) => p && fs.existsSync(p));
  const coreBin = candidates.find((p) => {
    try { return verifyCoreHandshake(p).capabilities?.acpClient === true; } catch { return false; }
  }) || null;
  if (!coreBin) {
    t.skip('acpClient-capable clanker-core binary not built in CARGO_TARGET_DIR');
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-rust-acp-e2e-'));
  fs.writeFileSync(path.join(tmp, 'input.txt'), 'alpha\nbeta\ngamma\n', 'utf8');
  t.after(() => {
    shutdownSharedCore();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const agentScript = path.join(tmp, 'mock-rust-acp-agent.js');
  fs.writeFileSync(agentScript, `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    let nextId = 100;
    const pending = new Map();
    const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
    const callHost = (method, params) => new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(String(id), { resolve, reject });
      send({ id, method, params });
    });

    rl.on('line', async (line) => {
      if (!line.trim()) return;
      const m = JSON.parse(line);
      if (m.id !== undefined && !m.method) {
        const p = pending.get(String(m.id));
        if (!p) return;
        pending.delete(String(m.id));
        if (m.error) p.reject(m.error);
        else p.resolve(m.result);
        return;
      }
      if (m.method === 'initialize') {
        send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false } } });
      } else if (m.method === 'session/new') {
        send({ id: m.id, result: { sessionId: 'rust-acp-sess-1' } });
      } else if (m.method === 'session/prompt') {
        try {
          const read1 = await callHost('fs/read_text_file', { path: 'input.txt', line: 2, limit: 1 });
          await callHost('fs/write_text_file', { path: 'out/written.txt', content: 'from-rust-acp:' + read1.content });
          let escapeCode = null;
          try {
            await callHost('fs/read_text_file', { path: '../../etc/passwd' });
          } catch (err) {
            escapeCode = err.code;
          }
          const term = await callHost('terminal/create', {
            command: process.execPath,
            args: ['-e', 'console.log("rust-acp-term-42")'],
          });
          const exit = await callHost('terminal/wait_for_exit', { terminalId: term.terminalId });
          const out = await callHost('terminal/output', { terminalId: term.terminalId });
          await callHost('terminal/release', { terminalId: term.terminalId });

          send({
            method: 'session/update',
            params: {
              sessionId: 'rust-acp-sess-1',
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: {
                  type: 'text',
                  text: JSON.stringify({
                    readContent: read1.content,
                    escapeCode,
                    exitCode: exit.exitCode,
                    termOut: out.output.trim(),
                  }),
                },
              },
            },
          });
          send({ id: m.id, result: { stopReason: 'end_turn' } });
        } catch (err) {
          send({ id: m.id, error: { code: -32603, message: String(err && err.message || err) } });
        }
      }
    });
  `, 'utf8');

  const engine = new RustStreamEngine({
    cwd: tmp,
    coreBinaryPath: coreBin,
    requireRustCore: true,
    isolatedSidecar: true,
  });
  t.after(() => engine.dispose());

  const events = [];
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out; saw: ${JSON.stringify(events)}`)), 10000);
    engine.on('event', (ev) => {
      events.push(ev);
      if (ev.type === 'turn_complete') {
        clearTimeout(timer);
        resolve();
      }
    });
  });

  engine.start({
    agent: 'acp:mock-rust',
    prompt: 'Exercise host callbacks',
    acpCommand: process.execPath,
    acpCommandArgs: [agentScript],
  });
  await done;

  const deltaText = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
  const summary = JSON.parse(deltaText);
  assert.equal(summary.readContent, 'beta');
  assert.equal(summary.escapeCode, -32602);
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.termOut, 'rust-acp-term-42');
  assert.equal(fs.readFileSync(path.join(tmp, 'out', 'written.txt'), 'utf8'), 'from-rust-acp:beta');
});
