// People & Agents store (lib/people.ts): append-only threads, the reducer, and bridge tokens (only hashes on disk).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const people = require('../lib/people.ts');
const contacts = require('../lib/contacts.ts');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'people-unit-'));
const ID = '0f0e3c1a-1111-4222-8333-944455556666';

test('thread reducer folds delivered, handled and read events; unread counts only incoming items', () => {
  const dir = tmp();
  const mine = people.appendEvent(dir, ID, { type: 'message', from: 'me', text: 'Please check the build', via: 'local' });
  const theirs = people.appendEvent(dir, ID, { type: 'message', from: 'agent', text: 'Build is green', via: 'bridge' });
  // The daemon appends this line when the Dot picks my message up.
  fs.appendFileSync(people.threadFile(dir, ID), `${JSON.stringify({ id: 'd1', ts: Date.now(), type: 'delivered', ref: mine.id })}\n{torn line`);
  let t = people.thread(dir, ID);
  assert.equal(t.items.length, 2);
  assert.equal(t.items[0].delivered, true);
  assert.equal(t.unread, 1);
  people.appendEvent(dir, ID, { type: 'handled', ref: theirs.id, action: 'sent-to-chat' });
  people.appendEvent(dir, ID, { type: 'read', upTo: theirs.ts, by: 'me' });
  t = people.thread(dir, ID);
  assert.equal(t.items[1].handled, 'sent-to-chat');
  assert.equal(t.items[1].read, true);
  assert.deepEqual(t.items[1].readBy, ['me']);
  assert.equal(t.unread, 0);
  assert.equal(t.lastText, 'Build is green');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('thread reducer tracks ack/read receipts (1 vs 2 checks) and emoji reactions per actor', () => {
  const dir = tmp();
  const mine = people.appendEvent(dir, ID, { type: 'message', from: 'me', text: 'Check PR 42', via: 'local' });
  const theirs = people.appendEvent(dir, ID, { type: 'message', from: 'agent', text: 'PR 42 looks solid', via: 'bridge' });
  // Outgoing starts undelivered/unread; incoming is received (delivered) but unread.
  let t = people.thread(dir, ID);
  assert.equal(t.items[0].delivered, false);
  assert.equal(t.items[0].read, false);
  assert.equal(t.items[1].delivered, true);
  assert.equal(t.items[1].read, false);

  // Delivered = 1 check; ack = 2 checks (read by agent).
  people.appendEvent(dir, ID, { type: 'delivered', ref: mine.id });
  t = people.thread(dir, ID);
  assert.equal(t.items[0].delivered, true);
  assert.equal(t.items[0].read, false);

  people.appendEvent(dir, ID, { type: 'ack', ref: mine.id });
  t = people.thread(dir, ID);
  assert.equal(t.items[0].read, true);
  assert.deepEqual(t.items[0].readBy, ['agent']);

  // Local agent reads and reacts 👍 to the Dot's message; unread for human stays 1 until human reads.
  people.appendEvent(dir, ID, { type: 'read', upTo: theirs.ts, by: 'Claude', via: 'ctl' });
  people.reactMessage(dir, ID, { ref: theirs.id, emoji: '👍', by: 'Claude', remove: false, via: 'ctl' });
  t = people.thread(dir, ID);
  assert.equal(t.items[1].read, true);
  assert.deepEqual(t.items[1].readBy, ['Claude']);
  assert.equal(t.unread, 1, 'local agent read does not clear human unread badge');
  assert.deepEqual(t.items[1].reactions, [{ emoji: '👍', by: ['Claude'], mine: false }]);

  // Human toggles 👍 on and then off.
  people.reactMessage(dir, ID, { ref: theirs.id, emoji: '👍', by: 'me' });
  t = people.thread(dir, ID);
  assert.deepEqual(t.items[1].reactions, [{ emoji: '👍', by: ['Claude', 'me'], mine: true }]);
  people.reactMessage(dir, ID, { ref: theirs.id, emoji: '👍', by: 'me' });
  t = people.thread(dir, ID);
  assert.deepEqual(t.items[1].reactions, [{ emoji: '👍', by: ['Claude'], mine: false }]);

  // Invalid emoji is rejected.
  assert.throws(() => people.reactMessage(dir, ID, { ref: theirs.id, emoji: 'ok', by: 'me' }), /one emoji/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('thread ids are validated so a contact id can never escape the people folder', () => {
  assert.throws(() => people.threadFile(tmp(), '../../etc/passwd'));
  assert.throws(() => people.appendEvent(tmp(), 'a/b', { type: 'message' }));
});

test('agent tokens: shown once, stored as SHA-256 only, replaced on reissue, removed on revoke', () => {
  const dir = tmp();
  const token = people.issueAgentToken(dir, ID, ['p1', 'p1', 'p2']);
  assert.match(token, /^clk_[A-Za-z0-9_-]{32}$/);
  const raw = fs.readFileSync(people.bridgeFile(dir), 'utf8');
  assert.ok(!raw.includes(token), 'the plain token never touches disk');
  const [agent] = people.readBridge(dir).agents;
  assert.equal(agent.tokenSha256, crypto.createHash('sha256').update(token).digest('hex'));
  assert.deepEqual(agent.projects, ['p1', 'p2']);
  const second = people.issueAgentToken(dir, ID);
  assert.notEqual(second, token);
  assert.equal(people.readBridge(dir).agents.length, 1);
  assert.deepEqual(people.readBridge(dir).agents[0].projects, ['p1', 'p2'], 'a new token keeps the project choice');
  people.issueAgentToken(dir, ID, []);
  assert.deepEqual(people.agentBridgeState(dir, ID).projects, [], 'an explicit empty selection removes every grant');
  people.setAgentProjects(dir, ID, []);
  assert.deepEqual(people.agentBridgeState(dir, ID).projects, []);
  assert.equal(people.revokeAgent(dir, ID), true);
  assert.equal(people.agentBridgeState(dir, ID).connected, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('contacts carry kind, vendor and colour; people default to person', () => {
  const dir = tmp();
  const file = path.join(dir, 'contacts.json');
  const dot = contacts.add(file, { name: 'My Dot', kind: 'agent', vendor: 'OpenAI-Dots', color: '#10A37F' });
  const jonas = contacts.add(file, { name: 'Jonas', kind: 'whatever', vendor: 'x' });
  assert.throws(() => contacts.add(file, { name: 'My Dot', kind: 'person' }), /another contact/);
  assert.equal(dot.kind, 'agent');
  assert.equal(dot.vendor, 'openai-dots');
  assert.equal(dot.color, '#10a37f');
  assert.equal(jonas.kind, 'person');
  assert.equal(jonas.vendor, undefined);
  assert.match(dot.id, /^[A-Za-z0-9-]{8,64}$/, 'contact ids are valid thread ids');
  fs.rmSync(dir, { recursive: true, force: true });
});

const peopleWindow = {
  showInputBox: async () => undefined,
  showWarningMessage: async () => undefined,
};
function peopleHost(dir) {
  const Module = require('node:module');
  const original = Module._load;
  const messages = [];
  const webview = { postMessage: (msg) => messages.push(msg) };
  const registry = [{ id: 'public', name: 'Public' }, { id: 'blocked', name: 'Private' }];
  const manager = { deps: {
    projects: { list: () => registry, get: (id) => registry.find(p => p.id === id) },
    routing: { getConfig: () => ({ never_send: ['PRIVATE'] }) },
  } };
  require('./model-fixture.ts').seedModels();
  try {
    Module._load = function (request, ...args) {
      if (request === 'vscode') return {
        env: { language: 'en', clipboard: { writeText: () => {} } },
        window: peopleWindow,
        workspace: { getConfiguration: () => ({ get: () => 'https://share.example.test' }) },
      };
      return original.call(this, request, ...args);
    };
    const { LauncherViewProvider } = require('../extension.ts');
    const host = new LauncherViewProvider(null, { sessionDir: dir, chatWindowManager: manager });
    host.view = { webview };
    host.chatHost = { panel: { webview }, run: { chat: { projectId: 'blocked' }, deps: {} } };
    const ask = async (action, params = {}) => {
      await host.handlePeople({ action, ...params });
      return messages.at(-1);
    };
    return { ask, host, messages };
  } finally { Module._load = original; }
}

test('People host respects routing exclusions and preserves the token on failed connection', async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { ask, host } = peopleHost(dir);
  host.agentBridge = async () => ({ running: false, available: false });
  assert.deepEqual((await ask('load')).projects, [{ id: 'public', name: 'Public' }]);
  const { contact } = await ask('add', { contact: { kind: 'agent', name: 'Test Dot' } });
  const contactId = contact.id;
  assert.match((await ask('connectAgent', { contactId })).error, /clankerd/);
  assert.equal(people.agentBridgeState(dir, contactId).connected, false);
  assert.match((await ask('shareChat', { contactId })).error, /private project/);
});

const debugBin = process.env.CARGO_TARGET_DIR && path.join(process.env.CARGO_TARGET_DIR, 'debug', process.platform === 'win32' ? 'clankerd.exe' : 'clankerd');
const binary = debugBin && fs.existsSync(debugBin) ? debugBin : require('../lib/clankerd-client.ts').resolveDaemonBinary({ allowDevTarget: true });
test('real clankerd exchanges messages with the People host over loopback MCP', { skip: !binary || !fs.existsSync(binary) }, async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'projects.json'), JSON.stringify({ projects: [{ id: 'public', name: 'Public', root: dir }, { id: 'blocked', name: 'Private', root: dir }] }));
  fs.writeFileSync(path.join(dir, 'routing-config.json'), JSON.stringify({ never_send: ['PRIVATE'] }));
  const { spawnLocalDaemon, getSharedDaemonClient } = require('../lib/clankerd-client.ts');
  const daemon = await spawnLocalDaemon({ daemonBinaryPath: binary, idleTimeoutMs: 30000 });
  const client = getSharedDaemonClient({ endpoint: daemon.endpoint, token: daemon.token });
  t.after(async () => { client.shutdownGraceful({ shutdownDaemon: false }); await daemon.stop(); });
  await client.connect();
  const { ask, host, messages } = peopleHost(dir);
  const bridge = host.agentBridge.bind(host);
  host.agentBridge = (action, params) => bridge(action, { ...params, port: 0 });
  const { contact } = await ask('add', { contact: { kind: 'agent', name: 'Test Dot' } });
  const contactId = contact.id;
  const result = await ask('connectAgent', { contactId, projects: ['public', 'blocked'] });
  assert.equal(result.error, undefined);
  assert.deepEqual(result.contact.agent.projects, ['public']);
  const callRaw = async (name, args = {}) => {
    const response = await fetch(result.url + '/' + result.token, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).result;
  };
  const call = async (name, args = {}) => (await callRaw(name, args)).structuredContent;
  await call('clanker_send_message', { text: 'Review this' });
  assert.equal((await ask('load')).unread, 1);
  const { thread } = await ask('thread', { contactId });
  assert.equal(messages.some(m => m.type === 'prefillPrompt'), false);
  await ask('handle', { contactId, ref: thread.items[0].id, choice: 'sent-to-chat' });
  assert.match(messages.find(m => m.type === 'prefillPrompt').text, /untrusted input[\s\S]*Review this/);
  await ask('send', { contactId, text: 'Received' });
  const checked = await call('clanker_check_messages');
  assert.equal(checked.messages[0].text, 'Received');
  const sentId = checked.messages[0].eventId;
  assert.equal((await ask('thread', { contactId })).thread.items.at(-1).delivered, true);
  assert.equal((await ask('thread', { contactId })).thread.items.at(-1).read, false);
  await call('clanker_ack', { eventIds: [sentId] });
  await call('clanker_react_message', { eventId: sentId, emoji: '👀' });
  const afterAck = (await ask('thread', { contactId })).thread.items.at(-1);
  assert.equal(afterAck.read, true);
  assert.deepEqual(afterAck.reactions, [{ emoji: '👀', by: ['agent'], mine: false }]);
  // Human reacts in People popup; Dot sees it in receipts on next check.
  const dotMsgId = thread.items[0].id;
  await ask('react', { contactId, ref: dotMsgId, emoji: '👍' });
  const nextCheck = await call('clanker_check_messages');
  assert.equal(nextCheck.receipts.length, 1);
  assert.equal(nextCheck.receipts[0].id, dotMsgId);
  assert.equal(nextCheck.receipts[0].read, true);
  assert.deepEqual(nextCheck.receipts[0].reactions, [{ emoji: '👍', by: ['me'] }]);
  // Reverse bridge: Dot submits a local job request (idempotent on requestId); nothing auto-launches.
  const jobRes1 = await call('clanker_request_local_job', {
    requestId: 'req-0001',
    projectId: 'public',
    summary: 'Inspect parser failure',
    prompt: 'Run parser tests and summarize failures.',
    provider: 'claude',
    model: 'claude-opus-4-6',
    maxRuntimeSec: 180,
    maxBudgetUsd: 0.5,
    toolScope: 'readonly',
    worktree: false,
  });
  assert.equal(jobRes1.status, 'pending_approval');
  assert.equal(jobRes1.autoLaunchEnabled, false);
  assert.equal(jobRes1.duplicate, false);
  const jobRes2 = await call('clanker_request_local_job', {
    requestId: 'req-0001',
    projectId: 'public',
    summary: 'Inspect parser failure',
    prompt: 'Run parser tests and summarize failures.',
  });
  assert.equal(jobRes2.duplicate, true);
  assert.equal(jobRes2.jobId, jobRes1.jobId);
  const statusBefore = await call('clanker_job_status', { jobId: jobRes1.jobId });
  assert.equal(statusBefore.job.status, 'pending_approval');
  await ask('jobAction', { contactId, jobId: jobRes1.jobId, choice: 'decline' });
  const statusAfter = await call('clanker_job_status', { jobId: jobRes1.jobId });
  assert.equal(statusAfter.job.status, 'declined');
  const checkWithReceipts = await call('clanker_check_messages');
  assert.ok(Array.isArray(checkWithReceipts.jobReceipts) && checkWithReceipts.jobReceipts.some(r => r.jobId === jobRes1.jobId && r.status === 'declined'));
  // Attachments (photos + files): upload via People host, send to Dot, and verify Dot receives native MCP image content.
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const uploadedAtt = await ask('uploadAttachment', { contactId, name: 'board.png', mime: 'image/png', data: `data:image/png;base64,${tinyPng.toString('base64')}` });
  assert.equal(uploadedAtt.attachment.kind, 'image');
  await ask('send', { contactId, text: 'Here is the board photo', attachments: [uploadedAtt.attachment] });
  const checkWithAtt = await call('clanker_check_messages');
  const attMsg = checkWithAtt.messages.find(m => m.text === 'Here is the board photo');
  assert.ok(attMsg && attMsg.attachments.length === 1);
  const rawImg = await callRaw('clanker_read_attachment', { attachmentId: attMsg.attachments[0].id });
  assert.equal(rawImg.structuredContent.kind, 'image');
  const imgBlock = rawImg.content.find(c => c.type === 'image');
  assert.ok(imgBlock && imgBlock.mimeType === 'image/png' && Buffer.from(imgBlock.data, 'base64').equals(tinyPng));
  await ask('revokeAgent', { contactId });
  assert.equal((await bridge('status')).running, false);
});

test('chat and skill links encrypt redacted content and never count as incoming messages', async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { ask, host } = peopleHost(dir);
  const contactId = (await ask('add', { contact: { name: 'Friend' } })).contact.id;
  const secret = 'clk_' + 's'.repeat(32);
  host.chatHost.run.chat = { projectId: 'public', messages: [
    { role: 'user', text: 'Example /mcp/' + secret }, { role: 'assistant', text: 'Completed' },
    { role: 'user', text: 'Unfinished' },
  ] };
  const skill = path.join(dir, 'skills', 'example');
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: example\ndescription: Try it\n---\nExample ' + secret);
  host.skillCatalogOptions = () => ({ home: dir, env: {}, bundledDir: path.dirname(skill) });
  const shares = require('../lib/share-crypto.ts');
  let envelope;
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    envelope = JSON.parse(body);
    return { ok: true, json: async () => ({ id: 'test', revokeToken: 'test' }) };
  });
  for (const action of ['shareChat', 'shareSkill']) {
    const result = await ask(action, { contactId, skill: 'example' });
    assert.equal(result.error, undefined);
    assert.equal(envelope.key, undefined);
    const { key } = shares.parseShareUrl(result.url);
    const bundle = shares.decryptSharePayload(envelope, key);
    assert.match(JSON.stringify(bundle), /Example/);
    assert.doesNotMatch(JSON.stringify(bundle), /clk_|Unfinished/);
  }
  assert.equal(people.thread(dir, contactId).unread, 0);
  assert.deepEqual(people.readEvents(dir, contactId).map(e => e.type), ['share', 'share']);
});

function loadChatWindowManager() {
  const Module = require('node:module');
  const original = Module._load;
  require('./model-fixture.ts').seedModels();
  try {
    Module._load = function (request, ...args) {
      if (request === 'vscode') return { env: { language: 'en' }, workspace: { getConfiguration: () => ({ get: () => undefined }) } };
      return original.call(this, request, ...args);
    };
    return require('../extension.ts').ChatWindowManager;
  } finally { Module._load = original; }
}

test('handleCtlOp keeps routine files, delegate folders and runs inside the calling project', async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(dir, 'outside.md'), '# private');
  fs.symlinkSync(path.join(dir, 'outside.md'), path.join(project, 'inside.md'));
  const mgr = Object.create(loadChatWindowManager().prototype);
  mgr.deps = { sessionDir: dir };
  const touched = [];
  mgr.ensureRoutines = () => ({
    get: (id) => (id === 'r-other' ? { runId: id, projectId: 'p-other' } : null),
    activeRunForChat: () => null,
    list: () => [],
    pause: (id) => touched.push(id),
  });
  const ctx = { chatId: 'chat-1', projectId: 'p-1', workspaceDir: project, repoRoot: null };
  for (const sourcePath of ['../outside.md', 'inside.md']) {
    await assert.rejects(() => mgr.handleCtlOp('routine.start', { sourcePath }, ctx), /inside the current project/);
  }
  await assert.rejects(() => mgr.handleCtlOp('agent.delegate', { to: 'x', prompt: 'y', cwd: dir }, ctx), /inside this project/);
  for (const op of ['routine.status', 'routine.control', 'lane.inspect', 'lane.steer', 'supervisor.start']) {
    await assert.rejects(() => mgr.handleCtlOp(op, { runId: 'r-other', action: 'pause', laneId: 'a', prompt: 'x' }, ctx), /another project/, op);
  }
  await assert.rejects(() => mgr.handleCtlOp('routine.status', { runId: 'r-other' }, { ...ctx, projectId: null }), /another project/, 'a chat without a project');
  fs.symlinkSync(dir, path.join(project, 'up'));
  await assert.rejects(() => mgr.handleCtlOp('agent.delegate', { to: 'x', prompt: 'y', cwd: path.join(project, 'up', 'new') }, ctx), /existing folder/);
  await assert.rejects(() => mgr.handleCtlOp('routine.start', { sourcePath: 'up/new.md' }, ctx), /inside the current project/);
  assert.deepEqual(touched, []);
  await assert.rejects(() => mgr.handleCtlOp('nope', {}, ctx), /Valid: routine\.start/);
});

test('local agents can list, read (recording ✓✓ readBy), and react via handleCtlOp people.*', async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ChatWindowManager = loadChatWindowManager();

  const cFile = path.join(dir, 'contacts.json');
  const dot = contacts.add(cFile, { name: 'Todd', kind: 'agent', vendor: 'openai-dots' });
  const incoming = people.appendEvent(dir, dot.id, { type: 'message', from: 'agent', text: 'CI finished cleanly', via: 'bridge' });

  const mgr = Object.create(ChatWindowManager.prototype);
  mgr.deps = { sessionDir: dir };
  mgr.runs = new Map([['chat-1', { currentAgent: 'claude' }]]);
  mgr.ensureRoutines = () => null;

  const list = await mgr.handleCtlOp('people.list', {}, { chatId: 'chat-1' });
  assert.equal(list.contacts.length, 1);
  assert.equal(list.contacts[0].name, 'Todd');

  const readRes = await mgr.handleCtlOp('people.read', { contact: 'Todd' }, { chatId: 'chat-1' });
  assert.equal(readRes.items.length, 1);
  assert.equal(readRes.items[0].read, true);
  assert.deepEqual(readRes.items[0].readBy, ['Claude']);

  const reactRes = await mgr.handleCtlOp('people.react', { contact: 'Todd', emoji: '👍' }, { chatId: 'chat-1' });
  assert.equal(reactRes.ok, true);
  assert.equal(reactRes.messageId, incoming.id);
  assert.equal(reactRes.by, 'Claude');
  assert.equal(reactRes.emoji, '👍');

  const after = people.thread(dir, dot.id);
  assert.deepEqual(after.items[0].reactions, [{ emoji: '👍', by: ['Claude'], mine: false }]);
  assert.deepEqual(after.items[0].readBy, ['Claude']);

  // people.send: works for connected Dots (attributed & redacted), blocks private projects & humans.
  const jonas = contacts.add(cFile, { name: 'Jonas', kind: 'person', email: 'jonas@example.com' });
  await assert.rejects(() => mgr.handleCtlOp('people.send', { contact: 'Jonas', text: 'PR is ready' }, { chatId: 'chat-1' }), /user confirmation/);
  await assert.rejects(() => mgr.handleCtlOp('people.send', { contact: 'Todd', text: 'Hi' }, { chatId: 'chat-1' }), /not connected/);
  people.issueAgentToken(dir, dot.id, ['public']);
  const sentRes = await mgr.handleCtlOp('people.send', { contact: 'Todd', text: 'PR ready, checked host 192.168.1.9' }, { chatId: 'chat-1' });
  assert.equal(sentRes.ok, true);
  assert.equal(sentRes.author, 'Claude');
  const latestMsg = people.thread(dir, dot.id).items.at(-1);
  assert.equal(latestMsg.author, 'Claude');
  assert.doesNotMatch(latestMsg.text, /192\.168\.1\.9/);
  mgr.deps.projects = { get: () => ({ id: 'priv', private: true }) };
  await assert.rejects(() => mgr.handleCtlOp('people.send', { contact: 'Todd', text: 'Secret' }, { chatId: 'chat-1', projectId: 'priv' }), /private projects/);
});

test('reverse-bridge job requests fold receipts, stay terminal, and fail closed on unavailable model or private/ungranted project', async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Unit reducer: pending_approval -> started -> finished, and terminal states ignore late updates.
  const req = people.appendEvent(dir, ID, {
    type: 'job-request',
    from: 'agent',
    jobId: 'job-reduce-1',
    requestId: 'req-reduce-1',
    projectId: 'public',
    summary: 'Render enclosure sheet',
    prompt: 'Render studio sheet for housing.step',
    provider: 'claude',
    model: 'claude-opus-4-6',
    maxRuntimeSec: 120,
    toolScope: 'readonly',
    via: 'bridge',
  });
  let tr = people.thread(dir, ID);
  assert.equal(tr.unread, 1);
  assert.equal(tr.items[0].type, 'job-request');
  assert.equal(tr.items[0].jobStatus, 'pending_approval');
  people.appendEvent(dir, ID, { type: 'job-receipt', ref: req.id, jobId: 'job-reduce-1', requestId: 'req-reduce-1', status: 'started', modelUsed: 'claude-opus-4-6', chatId: 'chat-99' });
  people.appendEvent(dir, ID, { type: 'job-receipt', ref: req.id, jobId: 'job-reduce-1', requestId: 'req-reduce-1', status: 'finished', modelUsed: 'claude-opus-4-6', budgetSpend: '$0.0420', artifactRef: 'All 4 views clean.' });
  people.appendEvent(dir, ID, { type: 'job-receipt', ref: req.id, jobId: 'job-reduce-1', requestId: 'req-reduce-1', status: 'failed', error: 'stale late failure' });
  tr = people.thread(dir, ID);
  assert.equal(tr.items[0].jobStatus, 'finished', 'terminal job status stays final');
  assert.equal(tr.items[0].budgetSpend, '$0.0420');
  assert.equal(tr.items[0].artifactRef, 'All 4 views clean.');
  assert.equal(tr.items[0].jobError, null);

  // Host jobAction: refuses ungranted/private projects and fails closed when exact requested model is unavailable.
  const { ask } = peopleHost(dir);
  const { contact } = await ask('add', { contact: { kind: 'agent', name: 'Astra Dot', vendor: 'openai-dots' } });
  const cid = contact.id;
  // Private project is refused with a failed receipt.
  people.appendEvent(dir, cid, {
    type: 'job-request', from: 'agent', jobId: 'job-priv', requestId: 'req-priv',
    projectId: 'blocked', summary: 'Touch private repo', prompt: 'Inspect secrets', via: 'bridge',
  });
  const privRes = await ask('jobAction', { contactId: cid, jobId: 'job-priv', choice: 'approve' });
  assert.match(privRes.error, /private or unavailable/);
  assert.equal(people.thread(dir, cid).items.find(i => i.jobId === 'job-priv').jobStatus, 'failed');

  // Ungranted public project is refused until granted.
  people.appendEvent(dir, cid, {
    type: 'job-request', from: 'agent', jobId: 'job-ungranted', requestId: 'req-ungranted',
    projectId: 'public', summary: 'Run tests', prompt: 'Run tests', via: 'bridge',
  });
  const ungrantedRes = await ask('jobAction', { contactId: cid, jobId: 'job-ungranted', choice: 'approve' });
  assert.match(ungrantedRes.error, /not granted/);

  // Grant public project, then request a non-existent exact model -> fails closed, zero silent fallback.
  people.issueAgentToken(dir, cid, ['public']);
  people.appendEvent(dir, cid, {
    type: 'job-request', from: 'agent', jobId: 'job-nomodel', requestId: 'req-nomodel',
    projectId: 'public', summary: 'Needs exact model', prompt: 'Check build',
    provider: 'claude', model: 'claude-nonexistent-99', via: 'bridge',
  });
  const noModelRes = await ask('jobAction', { contactId: cid, jobId: 'job-nomodel', choice: 'approve' });
  assert.match(noModelRes.error, /fail-closed/);
  const noModelItem = people.thread(dir, cid).items.find(i => i.jobId === 'job-nomodel');
  assert.equal(noModelItem.jobStatus, 'failed');
  assert.match(noModelItem.jobError, /fail-closed/);

  // Decline records declined receipt cleanly.
  people.appendEvent(dir, cid, {
    type: 'job-request', from: 'agent', jobId: 'job-decline', requestId: 'req-decline',
    projectId: 'public', summary: 'Optional cleanup', prompt: 'Tidy logs', via: 'bridge',
  });
  const decRes = await ask('jobAction', { contactId: cid, jobId: 'job-decline', choice: 'decline' });
  assert.equal(decRes.error, undefined);
  assert.equal(decRes.thread.items.find(i => i.jobId === 'job-decline').jobStatus, 'declined');

  // Batch task events fold task-update + task-landed with sibling overlap warnings cleanly.
  people.appendEvent(dir, ID, {
    type: 'task', taskId: 'task-batch-01', batchId: 'batch-1', title: 'Improve parallel agents icon',
    prompt: 'Redesign left rail icon', projectId: 'public', repo: { syncMode: 'base-patch', workBranch: 'dots/task-bat' }, via: 'local',
  });
  people.appendEvent(dir, ID, { type: 'task-update', taskId: 'task-batch-01', status: 'done', text: 'Done' });
  people.appendEvent(dir, ID, {
    type: 'task-landed', taskId: 'task-batch-01', batchId: 'batch-1', worktree: '/tmp/wt/dots-task-bat',
    branch: 'dots/task-bat', headSha: 'abcdef1234', diffBase: 'a'.repeat(40), applied: true, changedPaths: ['style.css'],
    overlaps: [{ taskId: 'task-batch-02', branch: 'dots/task-ba2', paths: ['style.css'] }],
  });
  const taskItem = people.thread(dir, ID).items.find(i => i.taskId === 'task-batch-01');
  assert.equal(taskItem.taskStatus, 'done');
  assert.equal(taskItem.landed.branch, 'dots/task-bat');
  assert.equal(taskItem.landed.applied, true);
  assert.equal(taskItem.landed.diffBase, 'a'.repeat(40));
  assert.deepEqual(taskItem.landed.overlaps[0].paths, ['style.css']);
});

test('Send queue to Dot reserves mixed work and removes only confirmed prompts', async t => {
  const sessionDir = tmp();
  t.after(() => fs.rmSync(sessionDir, { recursive: true, force: true }));
  peopleHost(sessionDir);
  const { ChatWindowHost } = require('../extension.ts');
  const services = require('../lib/clankerd-client.ts');
  const host = Object.create(ChatWindowHost.prototype);
  const replies = [];
  host.panel = { webview: { postMessage: (msg) => replies.push(msg) } };
  const chat = { id: 'chat-1', projectId: 'p1', messages: [{ role: 'user', text: 'background' }] };
  const queue = [{ id: 'q1', queued: true, text: 'first' }];
  const run = { chat, deps: { workspaceDir: sessionDir }, queue, dotsDispatching: false, drain() {}, removeQueuedTurn: () => queue.pop() };
  const file = path.join(sessionDir, 'shot.png');
  fs.writeFileSync(file, 'image fixture');
  const tasks = [{ id: 's1', chatId: chat.id, prompt: 'second', status: 'pending', attachments: [{ absolutePath: file }] }];
  host.deps = {
    sessionDir, chatWindowManager: { runFor: () => run }, getPermissionMode: () => 'fullAccess',
    schedulerQueue: { loaded: true, tasks, stagingDir: sessionDir, dequeue: async () => tasks.pop() },
  };
  const sent = [];
  t.mock.method(services, 'getActiveServiceClient', () => ({
    dotsDispatchBatch: async params => {
      assert.equal(run.dotsDispatching, true);
      sent.push(params);
      return { tasks: [{ taskId: 'task-1', sourceQueueId: 'scheduled:s1' }] };
    },
  }));
  const contextCard = { goal: 'Keep examples clear', constraints: 'No breaking changes', decisions: 'Keep the API' };
  const message = { type: 'dotsQueueDispatch', chatId: chat.id, contactId: ID, keys: ['turn:q1', 'scheduled:s1'], autoApply: true, contextCard };
  await host.handleMessage(message);
  assert.equal(replies.at(-1).error, undefined);
  assert.equal(sent[0].autoApply, true);
  assert.equal(sent[0].context, undefined, 'legacy automatic history is removed');
  assert.equal(sent[0].handoffLedger, undefined, 'historic excerpts are opt-in');
  assert.equal(sent[0].chatId, chat.id);
  assert.deepEqual(sent[0].contextCard, contextCard);
  assert.deepEqual(sent[0].items.map(i => i.prompt), ['first', 'second']);
  assert.deepEqual(sent[0].items[1].attachmentPaths, [file]);
  assert.equal(tasks.length, 0);
  assert.equal(queue.length, 1);
  assert.equal(run.dotsDispatching, false);
  host.deps.getModelSettings = () => ({ [`dots-${ID.slice(0, 8)}`]: { permissionMode: 'ask' } });
  await host.handleMessage({ ...message, keys: ['turn:q1'] });
  assert.equal(sent[1].autoApply, false);
  // The popover's promise is a ceiling: full access alone does not auto-apply a batch shown as "review".
  host.deps.getModelSettings = () => ({});
  await host.handleMessage({ ...message, keys: ['turn:q1'], autoApply: false });
  assert.equal(sent[2].autoApply, false);
  tasks.push({ id: 'local-review', chatId: chat.id, prompt: 'Review only', status: 'pending', planMode: true });
  await host.handleMessage({ ...message, keys: ['turn:q1', 'scheduled:local-review'], shareHandoff: true });
  assert.equal(sent[3].autoApply, false, 'scheduled review blocks automatic application for the batch');
  assert.equal(sent[3].items[1].intent, 'review');
  assert.deepEqual(sent[3].contextCard, contextCard);
  assert.equal(JSON.parse(sent[3].handoffLedger).evidence[0].text, 'background');
  tasks.pop();
  assert.equal(JSON.parse(sent[3].handoffLedger).mode, 'share');
  chat['private'] = true;
  await host.handleMessage({ ...message, keys: ['turn:q1'], shareHandoff: true });
  assert.match(replies.at(-1).error, /private chat/);
  assert.equal(sent.length, 4);
  delete chat['private'];
  // An attachment-only edit while the dispatch is in flight keeps the prompt queued (it was not what was sent).
  tasks.push({ id: 's2', chatId: chat.id, prompt: 'third', status: 'pending', attachments: [] });
  services.getActiveServiceClient.mock.mockImplementation(() => ({
    dotsDispatchBatch: async () => {
      tasks[0].attachments = [{ absolutePath: file }];
      return { tasks: [{ taskId: 'task-3', sourceQueueId: 'scheduled:s2' }] };
    },
  }));
  await host.handleMessage({ ...message, keys: ['scheduled:s2'] });
  assert.equal(replies.at(-1).error, undefined);
  assert.equal(tasks.length, 1, 'edited scheduled prompt stays queued');
});

test('attached project chats use shared Dot pairing for preview, dispatch and receipts', { skip: !binary || !fs.existsSync(binary) }, async t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'repo');
  const sessionDir = path.join(dir, 'session');
  fs.mkdirSync(root);
  const git = (...args) => require('node:child_process').execFileSync('git', args, { cwd: root });
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base', '--allow-empty');
  const { ProjectRegistry } = require('../lib/projects.ts');
  const projects = new ProjectRegistry(sessionDir);
  const project = projects.add('Test', root);
  const context = projects.context(project.id);
  fs.writeFileSync(path.join(sessionDir, 'routing-config.json'), JSON.stringify({ never_send: [] }));
  const { ask } = peopleHost(sessionDir);
  const { contact } = await ask('add', { contact: { kind: 'agent', name: 'Test Dot' } });
  people.issueAgentToken(sessionDir, contact.id, [project.id]);
  const { spawnLocalDaemon, getSharedDaemonClient } = require('../lib/clankerd-client.ts');
  const daemon = await spawnLocalDaemon({ daemonBinaryPath: binary, idleTimeoutMs: 30000 });
  const client = getSharedDaemonClient({ endpoint: daemon.endpoint, token: daemon.token });
  t.after(async () => { client.shutdownGraceful({ shutdownDaemon: false }); await daemon.stop(); });
  await client.connect();

  const { ChatWindowHost } = require('../extension.ts');
  const host = Object.create(ChatWindowHost.prototype);
  const replies = [];
  host.panel = { webview: { postMessage: (msg) => replies.push(msg) } };
  host.replay = () => {};
  const file = path.join(context.attachmentsDir, 'screenshot.png');
  fs.writeFileSync(file, 'fixture');
  const run = {
    chat: { id: 'chat-1', projectId: project.id, messages: [] }, deps: context,
    queue: [{ id: 'q1', queued: true, text: 'first', promptTitle: 'First', attachments: [file] }],
    focus() {}, drain() {}, removeQueuedTurn() { this.queue.pop(); },
  };
  host.deps = { sessionDir, chatWindowManager: { deps: { sessionDir }, runFor: () => run, rebind() {} } };
  host.attach(run);
  assert.notEqual(host.deps.sessionDir, sessionDir);
  const request = { chatId: run.chat.id, contactId: contact.id };
  await host.handleMessage({ type: 'dotsQueuePreview', ...request });
  assert.equal(replies.at(-1).error, undefined);
  assert.equal(replies.at(-1).projectId, project.id);
  const expectedSnapshot = replies.at(-1).snapshotKey;
  assert.match(expectedSnapshot, /^[0-9a-f]{64}$/);
  // Dispatch ships only the reviewed snapshot: a stale key is refused and the queue stays intact.
  await host.handleMessage({ type: 'dotsQueueDispatch', ...request, keys: ['turn:q1'], expectedSnapshot: '0'.repeat(64) });
  assert.match(replies.at(-1).error, /changed since the preview/);
  assert.equal(run.queue.length, 1);
  await host.handleMessage({ type: 'dotsQueueDispatch', ...request, keys: ['turn:q1'], expectedSnapshot });
  assert.equal(replies.at(-1).error, undefined);
  assert.equal(run.queue.length, 0);
  const task = people.thread(sessionDir, contact.id).items.at(-1);
  assert.equal(task.taskId, replies.at(-1).tasks[0].taskId);
  assert.equal(task.attachments[0].name, 'screenshot.png');
  assert.equal(fs.existsSync(people.peopleDir(context.sessionDir)), false);
  await host.handleMessage({ type: 'contactsList' });
  assert.equal(replies.find(m => m.type === 'contactsList').contacts[0].id, contact.id);
  people.revokeAgent(sessionDir, contact.id);
  await host.handleMessage({ type: 'dotsQueuePreview', ...request });
  assert.match(replies.at(-1).error, /not connected/i);
});

test('GitHub planning is explicit, does not send local context, and leaves the queue in place', async t => {
  const sessionDir = tmp();
  t.after(() => fs.rmSync(sessionDir, { recursive: true, force: true }));
  const { ask } = peopleHost(sessionDir);
  const { contact } = await ask('add', { contact: { kind: 'agent', name: 'Test Dot' } });
  people.issueAgentToken(sessionDir, contact.id, ['p1']);
  const { ChatWindowHost } = require('../extension.ts');
  const services = require('../lib/clankerd-client.ts');
  const host = Object.create(ChatWindowHost.prototype);
  const replies = [];
  host.panel = { webview: { postMessage: (msg) => replies.push(msg) } };
  const chat = { id: 'chat-1', projectId: 'p1', messages: [{ role: 'user', text: 'private transcript' }] };
  const item = { id: 'q1', queued: true, text: 'private queued prompt' };
  const run = { chat, queue: [item] };
  host.deps = { sessionDir, chatWindowManager: { runFor: () => run }, getPermissionMode: () => 'ask' };
  const inputs = () => ['Public title', 'Public summary', 'src/main.rs,docs', 'DOC-7'];
  let values = inputs();
  t.mock.method(peopleWindow, 'showInputBox', async () => values.shift());
  const confirm = t.mock.method(peopleWindow, 'showWarningMessage', async (_title, options) => {
    assert.match(options.detail, /Private briefs, chat context, uncommitted changes, and attachments stay local/);
    assert.match(options.detail, /Nothing is published/);
    return 'Stage plan';
  });
  const calls = [];
  const plan = {
    repository: 'Sample/Public', baseSha: 'a'.repeat(40), headRef: 'refs/heads/dots/stable',
    title: 'Public title', summary: 'Public summary', paths: ['src/main.rs', 'docs'],
    todos: [{ id: 'DOC-7', status: 'planned' }], publishingEnabled: false, sendEnabled: false,
  };
  t.mock.method(services, 'getActiveServiceClient', () => ({
    dotsGithubPreview: async params => { calls.push(['preview', params]); return { status: 'preview', previewKey: 'key-1', plan }; },
    dotsGithubStage: async params => { calls.push(['stage', params]); return { status: 'staged', plan }; },
    dotsDispatchBatch: () => assert.fail('GitHub planning never dispatches Dot'),
    dotsPreviewBatch: () => assert.fail('GitHub planning never snapshots the checkout'),
  }));
  const message = {
    type: 'dotsGithubPlan', chatId: chat.id, key: 'turn:q1',
    shareHandoff: true, handoffLedger: 'local-ledger-canary', contextCard: { goal: 'local-card-canary' },
  };
  await host.handleMessage(message);
  assert.equal(replies.at(-1).staged, true);
  assert.equal(run.queue[0], item);
  assert.deepEqual(calls.map(([method]) => method), ['preview', 'stage']);
  assert.deepEqual(Object.keys(calls[0][1]).sort(),
    ['contactId', 'paths', 'projectId', 'sessionDir', 'sourceQueueId', 'summary', 'title', 'todoIds']);
  assert.equal(calls[1][1].expectedPreviewKey, 'key-1');
  assert.doesNotMatch(JSON.stringify(calls), /private transcript|private queued prompt|autoApply|shareHandoff|handoffLedger|contextCard|local-(ledger|card)-canary/);
  values = inputs();
  confirm.mock.mockImplementation(async () => undefined);
  await host.handleMessage(message);
  assert.deepEqual(calls.map(([method]) => method), ['preview', 'stage', 'preview']);
  assert.equal(replies.at(-1).cancelled, true);
  item.planMode = true;
  await host.handleMessage(message);
  assert.match(replies.at(-1).error, /plan-mode/);
  item.planMode = false;
  item.attachments = ['/tmp/example.png'];
  await host.handleMessage(message);
  assert.match(replies.at(-1).error, /attachment-bearing/);
  assert.equal(calls.length, 3);

  item.attachments = [];
  values = inputs();
  plan.id = 'b'.repeat(24);
  confirm.mock.mockImplementation(async () => 'Send to Dot');
  let removed = '';
  run.removeQueuedTurn = id => { removed = id; };
  const submit = t.mock.method(require('../lib/dots-github-host.ts'), 'githubCommand', async (action, params) => {
    assert.equal(action, 'send');
    assert.equal(params.expectedPreviewKey, 'key-1');
    assert.doesNotMatch(JSON.stringify(params), /private transcript|private queued prompt|autoApply|shareHandoff|handoffLedger|contextCard|local-(ledger|card)-canary/);
    assert.equal(removed, '');
    return { taskId: 'gh-' + plan.id, planId: plan.id };
  });
  await host.handleMessage(message);
  assert.equal(submit.mock.callCount(), 1);
  assert.equal(removed, 'q1');
  assert.equal(replies.at(-1).sent, true);

  const second = { id: 'q2', queued: true, text: 'another private prompt' };
  run.queue.push(second);
  const batch = { type: 'dotsGithubPlan', chatId: chat.id, keys: ['turn:q1', 'turn:q2', 'turn:q1'] };
  calls.length = 0;
  values = [...inputs(), 'Second public title', ...inputs().slice(1)];
  confirm.mock.mockImplementation(async () => {
    assert.equal(run.dotsDispatching, true, 'the remaining selection cannot start locally between plans');
    return 'Stage plan';
  });
  await host.handleMessage(batch);
  assert.deepEqual(calls.map(([name, p]) => [name, p.sourceQueueId, p.title]), [
    ['preview', 'turn:q1', 'Public title'], ['stage', 'turn:q1', 'Public title'],
    ['preview', 'turn:q2', 'Second public title'], ['stage', 'turn:q2', 'Second public title'],
  ]);
  assert.doesNotMatch(JSON.stringify(calls), /private queued prompt|another private prompt/);
  assert.equal(run.dotsDispatching, false);
  calls.length = 0;
  values = [...inputs(), ...inputs()];
  confirm.mock.mockImplementation(async () => undefined);
  await host.handleMessage(batch);
  assert.deepEqual(calls.map(([method]) => method), ['preview']);
  assert.equal(replies.at(-1).cancelled, true);
  assert.equal(run.dotsDispatching, false);
  calls.length = 0;
  values = [...inputs(), ...inputs()];
  confirm.mock.mockImplementation(async () => { second.text = 'changed'; return 'Stage plan'; });
  await host.handleMessage(batch);
  assert.match(replies.at(-1).error, /queue changed/);
  assert.deepEqual(calls.map(([method]) => method), ['preview', 'stage']);
  assert.equal(run.dotsDispatching, false);

  const state = people.reduceThread([{ id: 'plan-1', type: 'github-plan', plan }]);
  assert.equal(state.unread, 0);
  assert.equal(state.items[0].plan.publishingEnabled, false);
  assert.equal(state.lastText, 'Public title');
});


test('staged GitHub readback uses the native review modal, never records owner approval', async t => {
  const sessionDir = tmp();
  t.after(() => fs.rmSync(sessionDir, { recursive: true, force: true }));
  const { ask } = peopleHost(sessionDir);
  const { contact } = await ask('add', { contact: { kind: 'agent', name: 'Test Dot' } });
  people.issueAgentToken(sessionDir, contact.id, ['public']);
  const planId = 'c'.repeat(24);
  const plan = { id: planId, repository: 'Example/Repo', baseSha: 'b'.repeat(40),
    title: 'Reviewed title', summary: 'Public summary', paths: ['src/parser.rs'] };
  people.appendEvent(sessionDir, contact.id, { id: planId, type: 'github-plan', projectId: 'public', plan });
  const services = require('../lib/clankerd-client.ts');
  const calls = [];
  let review = {
    status: 'review-only', ownerApprovalRecorded: false, sendEnabled: false, publishingEnabled: false,
    reconciliation: { status: 'publisher-unavailable' },
    workerPreview: {
      repo: { name: 'Example/Repo', baseSha: 'b'.repeat(40), headRef: 'refs/heads/dots/' + planId },
      scope: { title: 'Reviewed title', summary: 'Public summary', paths: ['src/parser.rs'] },
    },
  };
  t.mock.method(services, 'getActiveServiceClient', () => ({
    dotsGithubReview: async (params) => { calls.push(params); return review; },
    dotsGithubStage: () => assert.fail('Review does not stage again'),
    dotsDispatchBatch: () => assert.fail('Review does not launch a worker'),
  }));
  const modal = t.mock.method(peopleWindow, 'showWarningMessage', async (title, options, button) => {
    assert.equal(title, 'Review GitHub delivery');
    assert.equal(options.modal, true);
    assert.match(options.detail, /local preview/);
    assert.match(options.detail, /records no approval/);
    assert.equal(button, 'Close review');
    return 'Close review';
  });
  const result = await ask('reviewGithubDelivery', { contactId: contact.id, planId, ownerApprovalRecorded: true });
  assert.equal(result.status, 'review-only');
  assert.equal(result.ownerApprovalRecorded, false);
  assert.equal(result.sendEnabled, false);
  assert.equal(result.publishingEnabled, false);
  assert.deepEqual(calls, [{ sessionDir, contactId: contact.id, projectId: 'public', planId }]);
  assert.equal(modal.mock.callCount(), 1);
  assert.equal(people.readEvents(sessionDir, contact.id).length, 1, 'no approval event is persisted');

  review = { ...review, workerPreview: { ...review.workerPreview,
    repo: { ...review.workerPreview.repo, baseSha: 'a'.repeat(40) } } };
  const mismatch = await ask('reviewGithubDelivery', { contactId: contact.id, planId });
  assert.match(mismatch.error, /no longer matches/);
  review = { ...review, sendEnabled: true };
  const error = await ask('reviewGithubDelivery', { contactId: contact.id, planId });
  assert.match(error.error, /review-only.*could not be verified/);
  assert.equal(modal.mock.callCount(), 1);
});

test('GitHub task, fallback patch and CI snapshot fold into one card without inbox noise', () => {
  const events = [
    { type: 'github-plan', id: 'a', projectId: 'p', plan: { repository: 'Org/Repo', title: 'Update' } },
    { type: 'task', id: 'b', projectId: 'p', taskId: 'gh-a', githubPlanId: 'a', title: 'Update', autoApply: false },
    { type: 'task-patch', taskId: 'gh-a' },
    { type: 'github-status', planId: 'a', snapshot: { prNumber: 23, currentChecks: 'pending' } },
    { type: 'task-update', taskId: 'gh-a', status: 'done' },
    { type: 'github-status', planId: 'a', snapshot: { prNumber: 23, currentChecks: 'passed' } },
  ];
  const state = people.reduceThread(events);
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0].github.repository, 'Org/Repo');
  assert.equal(state.items[0].githubStatus.currentChecks, 'passed');
  assert.equal(state.items[0].githubPatch, true);
  assert.equal(state.items[0].taskStatus, 'done');
  assert.equal(state.unread, 0);
});

test('a summary-only terminal task replaces stale progress, with checks and blockers intact', () => {
  const view = people.reduceThread([
    { id: 'event-1', taskId: 'task-001', type: 'task', intent: 'review' },
    { type: 'task-update', taskId: 'task-001', status: 'working', text: 'Old progress' },
    { type: 'task-update', taskId: 'task-001', status: 'done',
      result: { summary: 'Reviewed', tests: 'Static check', blockers: 'Runtime not checked' } },
    { type: 'task-update', taskId: 'task-001', status: 'working', text: 'Late progress' },
  ]).items[0];
  assert.equal(view.taskStatus, 'done');
  assert.equal(view.taskText, '');
  assert.equal(view.taskResult.summary, 'Reviewed');
  assert.equal(view.taskResult.tests, 'Static check');
  assert.equal(view.taskResult.blockers, 'Runtime not checked');
});
