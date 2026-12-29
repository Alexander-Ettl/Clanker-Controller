// The local MCP server: which tools it offers to whom, what they accept, which operation they reach, and that the
// places describing host operations (registry, handler, CLI, Rust list, present kinds) agree.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const ops = require('../lib/clanker-ops.ts');
const mcp = require('../lib/reaction-mcp.ts');
const { CtlSocketServer } = require('../lib/ctl-socket.ts');
const { ctlRequest, runCli } = require('../lib/clanker-ctl.ts');

const root = path.join(__dirname, '..', '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const CTL = { CLANKER_CTL_TOKEN: 't', CLANKER_CTL_SOCKET: '/nowhere' };
const names = (options) => mcp.listTools(options).map((tool) => tool.name);
const HOST = ['clanker_inspect', 'clanker_open', 'clanker_message', 'clanker_routine_start', 'clanker_routine_control', 'clanker_worktree_create', 'clanker_module_install', 'clanker_vscode_command', 'clanker_3d_build'];

/** A control server that records what reaches the host. */
async function host(t, reply: any = () => ({ fine: true }), token = {}) {
  const calls: any[] = [];
  const server = new CtlSocketServer({ handler: async (op, params) => { calls.push({ op, params }); return reply(op, params); } });
  await server.start();
  t.after(() => server.close());
  const { env } = server.issueTurnToken({ chatId: 'c1', ...token });
  const call = (name, args) => mcp.handle({ id: 1, method: 'tools/call', params: { name, arguments: args } }, { env });
  return { calls, env, call, server };
}

test('each agent is offered only the tools it can use', () => {
  assert.deepEqual(names({ env: {} }), ['react', 'clanker_present']);
  assert.deepEqual(names({ env: CTL }), ['react', 'clanker_present', ...HOST]);
  assert.deepEqual(names({ env: CTL, react: false }), ['clanker_present', ...HOST], 'emoji off keeps the rest');
  assert.deepEqual(names({ env: CTL, ui: false }), HOST, 'no drawing tools where the panel does not draw them');
  assert.deepEqual(names({ env: { ...CTL, CLANKER_CTL_WORKER: '1' }, ui: false }), ['clanker_inspect', 'clanker_open'], 'a worker lane');
  assert.throws(() => mcp.handle({ id: 1, method: 'tools/call', params: { name: 'clanker_message', arguments: {} } }, { env: { ...CTL, CLANKER_CTL_WORKER: '1' } }), { code: -32602 });
});

test('tool hints tell the truth about what a tool can reach', () => {
  for (const tool of ops.TOOLS) {
    assert.ok(tool.ops.every((op) => ops.OPS[op]), tool.name);
    const effects = new Set(tool.ops.map((op) => ops.OPS[op].effect));
    if (tool.annotations.readOnlyHint) {
      assert.deepEqual([...effects].filter((e) => e !== 'read'), tool.name === 'clanker_inspect' ? ['external'] : [], tool.name);
    } else {
      assert.equal(effects.has('external') && !tool.annotations.openWorldHint, false, `${tool.name} reaches outside`);
    }
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
  // people.read is the one shared operation: inspecting must never leave a read receipt.
  const inspect = ops.TOOLS.find((tool) => tool.name === 'clanker_inspect');
  assert.equal(inspect.plan({ target: 'people', contact: 'Ada' }).params.markRead, false);
  for (const target of Object.keys(ops.INSPECT_TARGETS)) assert.equal(ops.OPS[inspect.plan({ target }).op].effect, 'read', target);
});

test('arguments are checked before anything reaches the host, and the error says what to do', async (t) => {
  const h = await host(t);
  for (const [name, args, expected] of [
    ['clanker_inspect', {}, /Missing "target"/],
    ['clanker_inspect', { target: 'nope' }, /must be one of: queue, routine/],
    ['clanker_inspect', { target: 'queue', contact: 'Ada' }, /"contact" does not apply to target "queue"/],
    ['clanker_inspect', { target: 'routine', waitSec: 600 }, /between 1 and 50/],
    ['clanker_open', { kind: 'web', target: ' ' }, /"target" must not be empty/],
    ['clanker_message', { contact: 'Dot', text: 'a', emoji: '👍' }, /exactly one of/],
    ['clanker_message', { contact: 'Dot', markRead: false }, /must be one of: true/],
    ['clanker_routine_start', { lanes: [{ id: 'a' }] }, /Missing "lanes\[0\]\.prompt"/],
    ['clanker_routine_start', { lanes: [{ id: 'a', prompt: 'x', cmd: 'rm' }] }, /Unknown field "lanes\[0\]\.cmd"\. Fields: id, title/],
    ['clanker_routine_start', { file: 'a.md', lanes: [{ id: 'a', prompt: 'x' }] }, /either "file" or "lanes"/],
    ['clanker_routine_control', { action: 'pause', laneId: 'a' }, /only go with action "retry"/],
    ['clanker_vscode_command', { id: 'x', op: 'secret.run' }, /Unknown field "op"/],
    ['clanker_worktree_create', { name: 5 }, /"name" must be a string, not integer/],
  ] as any[]) {
    const res = await h.call(name, args);
    assert.equal(res.isError, true, name);
    assert.match(res.content[0].text, expected);
  }
  assert.deepEqual(h.calls, []);
  assert.throws(() => h.call('clanker_apply', { op: 'secret.run' }), { code: -32602 }, 'no way to name an operation freely');
});

test('valid calls reach exactly one operation and return structured results', async (t) => {
  const h = await host(t, (op) => (op === 'vscode.command' ? { ok: false, error: 'not allowlisted' } : { op }));
  const cases: any[] = [
    ['clanker_inspect', { target: 'lanes', laneId: 'a' }, 'lane.inspect', { laneId: 'a' }],
    ['clanker_inspect', { target: 'people', contact: 'Ada', limit: 3 }, 'people.read', { contact: 'Ada', limit: 3, markRead: false }],
    ['clanker_open', { kind: 'file', target: 'a.md' }, 'stage.open', { kind: 'file', target: 'a.md' }],
    ['clanker_message', { contact: 'Dot', text: 'hi' }, 'people.send', { contact: 'Dot', text: 'hi' }],
    ['clanker_message', { contact: 'Dot', emoji: '👍' }, 'people.react', { contact: 'Dot', emoji: '👍' }],
    ['clanker_routine_start', { file: 'r.md' }, 'routine.start', { sourcePath: 'r.md' }],
    ['clanker_routine_start', { lanes: [{ id: 'a', prompt: 'x' }], merge: false }, 'queue.split', { lanes: [{ id: 'a', prompt: 'x' }], merge: false }],
    ['clanker_routine_control', { action: 'retry', laneId: 'a' }, 'routine.control', { action: 'retry', laneId: 'a' }],
    ['clanker_worktree_create', { name: 'x' }, 'wt.create', { name: 'x' }],
  ];
  for (const [name, args, op, params] of cases) {
    const res = await h.call(name, args);
    assert.deepEqual(res.structuredContent, { op });
    assert.deepEqual(JSON.parse(res.content[0].text), { op });
    assert.deepEqual(h.calls.at(-1), { op, params });
  }
  const refused = await h.call('clanker_vscode_command', { id: 'x.y' });
  assert.deepEqual([refused.isError, refused.content[0].text], [true, 'not allowlisted']);
});

test('a wait that runs out reports the run, and a huge answer is cut with a way out', async (t) => {
  const h = await host(t, (op) => {
    if (op === 'routine.wait') throw new Error('Routine r1 did not settle within 1000ms.');
    return op === 'routine.status' ? { runId: 'r1', status: 'running' } : { items: ['x'.repeat(60_000)] };
  });
  const waited = await h.call('clanker_inspect', { target: 'routine', runId: 'r1', waitSec: 1 });
  assert.equal(waited.structuredContent.status, 'running');
  const big = await h.call('clanker_inspect', { target: 'media' });
  assert.equal(big.structuredContent, undefined);
  assert.match(big.content[0].text.slice(-120), /Cut: \d+ characters\. Ask for less/);
  assert.ok(big.content[0].text.length < 49_000);
});

test('a worker lane is refused by the socket too, not only by the tool list', async (t) => {
  const h = await host(t, undefined, { isWorker: true });
  assert.equal(h.env.CLANKER_CTL_WORKER, '1');
  for (const op of ops.WORKER_FORBIDDEN_OPS) assert.match((await ctlRequest(op, {}, { env: h.env })).error, /not permitted from a routine worker lane/, op);
  assert.deepEqual(h.calls, []);
});

test('a request that reached the host is never sent a second time', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-mcp-'));
  const socket = process.platform === 'win32' ? `\\\\.\\pipe\\clanker-mcp-${process.pid}` : path.join(dir, 's.sock');
  const server = net.createServer((conn) => conn.once('data', () => conn.destroy())); // takes the request, never answers
  await new Promise<void>((resolve) => server.listen(socket, () => resolve()));
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const mailbox = path.join(dir, 'mail');
  const res = await ctlRequest('people.send', {}, { env: { CLANKER_CTL_TOKEN: 't', CLANKER_CTL_SOCKET: socket, CLANKER_CTL_MAILBOX: mailbox }, timeoutMs: 3000 });
  assert.equal(res.ok, false);
  assert.match(res.error, /may still have run/);
  assert.equal(fs.existsSync(mailbox), false);
});

test('the server speaks the stateless revision and the older ones, over stdio', async () => {
  const child = spawn(process.execPath, [path.join(__dirname, '../lib/reaction-mcp.ts'), '--react', 'off', '--version', '9.9.9'], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, CLANKER_CTL_TOKEN: '' } });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  const meta = (protocolVersion) => ({ _meta: { 'io.modelcontextprotocol/protocolVersion': protocolVersion } });
  const lines = [
    { id: 1, method: 'server/discover', params: meta('2026-07-28') },
    { id: 2, method: 'tools/list', params: meta('2026-07-28') },
    { id: 3, method: 'tools/list', params: meta('1900-01-01') },
    { id: 4, method: 'initialize', params: { protocolVersion: '1999-01-01' } },
    { id: 5, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
    { id: 6, method: 'tools/list' },
    { id: 7, method: 'ping', params: meta('2026-07-28') },
  ].map((m) => JSON.stringify({ jsonrpc: '2.0', ...m }));
  child.stdin.end([...lines, '{broken', '[]', '{"jsonrpc":"2.0","method":"notifications/cancelled"}', ''].join('\n'));
  await new Promise((resolve) => child.on('exit', resolve));
  const replies = out.trim().split('\n').map((line) => JSON.parse(line));
  const by = (id) => replies.find((r) => r.id === id);
  assert.equal(replies.length, 9, 'one answer per request, none for the notification');
  assert.equal(by(1).result.supportedVersions[0], '2026-07-28');
  assert.deepEqual(by(1).result._meta['io.modelcontextprotocol/serverInfo'], { name: 'clanker', title: 'Clanker Controller', version: '9.9.9' });
  assert.deepEqual([by(2).result.resultType, by(2).result.cacheScope, by(2).result.tools.map((x) => x.name)], ['complete', 'private', ['clanker_present']]);
  assert.deepEqual([by(3).error.code, by(3).error.data.requested], [-32022, '1900-01-01']);
  assert.equal(by(4).result.protocolVersion, '2025-11-25', 'never agrees to a version it does not know');
  assert.equal(by(5).result.protocolVersion, '2025-03-26');
  assert.ok(by(4).result.instructions.length > 100);
  assert.equal('resultType' in by(6).result, false);
  assert.equal(by(7).error.code, -32601);
  assert.deepEqual(replies.filter((r) => r.id === null).map((r) => r.error.code).sort(), [-32600, -32700].sort());
});

test('the chat token never lands in the shared config file', () => {
  const old = { ...process.env };
  Object.assign(process.env, { CLANKER_CTL_TOKEN: 'super-secret' });
  try {
    assert.equal(mcp.reactionMcpConfig().includes('super-secret'), false);
    assert.equal(JSON.stringify(mcp.codexMcpConfig()).includes('super-secret'), false);
  } finally { process.env = old; }
  const entry = mcp.reactionMcpEntry({ react: false, chatEnv: { CLANKER_CTL_TOKEN: 'tok', AWS_SECRET: 'x' } });
  assert.deepEqual(entry.env.map((v) => v.name), ['ELECTRON_RUN_AS_NODE', 'CLANKER_CTL_TOKEN'], 'an ACP agent gets the control values by name, nothing else');
  assert.equal(entry.args[entry.args.indexOf('--react') + 1], 'off');
});

test('registry, handler, CLI, Rust list, and drawing kinds agree', async () => {
  const handler = read('extensions/chat/extension.ts').split('async handleCtlOp(')[1].split('async ensureCtlServer(')[0];
  const cases = [...handler.matchAll(/^ {6}case '([a-z]+\.[a-zA-Z]+)'/gm)].map((m) => m[1]);
  assert.deepEqual([...new Set(cases)].sort(), Object.keys(ops.OPS).sort(), 'every operation has a case, every case an entry');

  const cli = read('extensions/chat/lib/clanker-ctl.ts');
  for (const [, op] of cli.matchAll(/op = '([a-zA-Z.]+)'/g)) assert.ok(ops.OPS[op], op);
  let help = '';
  await runCli(['help'], { stdout: { write: (text) => { help += text; } } });
  assert.deepEqual(JSON.parse(help).usage, ops.ctlUsage());

  const rust = read('core/clankerd/src/ctl_server.rs').split('WORKER_FORBIDDEN_OPS: &[&str] = &[')[1].split('];')[0];
  assert.deepEqual([...rust.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort(), [...ops.WORKER_FORBIDDEN_OPS].sort());

  const kinds = read('core/clanker-stream/src/common/tools.rs').split('pub fn extract_present_markdown')[1].split('return None;\n    }\n    let spec_val')[0].split('matches!(\n        kind.as_str()')[1];
  assert.deepEqual([...kinds.matchAll(/"([a-z]+)"/g)].map((m) => m[1]).sort(), [...mcp.PRESENT_KINDS].sort());
  for (const kind of mcp.PRESENT_KINDS) assert.match(mcp.presentSchemaHint(kind), new RegExp(`^${kind} spec:`));
});

test('the whole tool list stays small', () => {
  const size = JSON.stringify(mcp.listTools({ env: CTL })).length;
  assert.ok(size < 12_000, `${size} characters; every agent without deferred loading pays for this on each turn`);
});
