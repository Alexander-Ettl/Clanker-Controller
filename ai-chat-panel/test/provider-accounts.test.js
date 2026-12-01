'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  DEFAULT,
  MULTI_ACCOUNT_PROVIDERS,
  CodexAccounts,
  CopilotAccounts,
  setAccountManager,
  accountEnv,
  accountId,
  accountLabel,
} = require('../lib/provider-accounts.js');

function tmpFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-prov-acc-'));
  const home = path.join(base, 'home');
  fs.mkdirSync(path.join(home, '.codex/skills'), { recursive: true });
  fs.writeFileSync(path.join(home, '.codex/AGENTS.md'), '# rules');
  fs.writeFileSync(path.join(home, '.codex/config.toml'), 'model = "gpt-6.1-sol"\n');
  fs.writeFileSync(path.join(home, '.codex/auth.json'), '{"auth_mode":"chatgpt","tokens":{}}');
  fs.mkdirSync(path.join(home, '.copilot/skills'), { recursive: true });
  fs.writeFileSync(path.join(home, '.copilot/mcp-config.json'), '{}');
  fs.writeFileSync(path.join(home, '.copilot/config.json'), '{"lastLoggedInUser":{"host":"https://github.com","login":"personal-user"}}');
  return { base, home };
}

test('multi-account allowlist includes gemini, codex, and copilot, and excludes claude', () => {
  assert.deepEqual(MULTI_ACCOUNT_PROVIDERS, ['gemini', 'codex', 'copilot']);
  setAccountManager('claude', { env: () => ({ CLAUDE_CONFIG_DIR: '/tmp/nope' }), active: 'a1', labelOf: () => 'Work' });
  assert.deepEqual(accountEnv('claude'), {});
  assert.equal(accountId('claude'), DEFAULT);
  assert.equal(accountLabel('claude'), '');
});

test('CodexAccounts isolates CODEX_HOME auth and sqlite while sharing AGENTS.md and skills', async () => {
  const { base, home } = tmpFixture();
  const prevCodexHome = process.env.CODEX_HOME;
  delete process.env.CODEX_HOME;
  try {
    let saved;
    const codex = new CodexAccounts({
      store: { get: () => saved, set: async (v) => { saved = v; } },
      root: path.join(base, 'codex-accounts'),
      home,
    });
    setAccountManager('codex', codex);
    assert.deepEqual(codex.env(), {});
    assert.deepEqual(accountEnv('codex'), {});

    await codex.act({ op: 'add', label: 'Work' });
    const env = accountEnv('codex');
    assert.ok(env.CODEX_HOME && env.CODEX_HOME.startsWith(path.join(base, 'codex-accounts')));
    assert.equal(accountLabel('codex'), 'Work');
    assert.equal(fs.readFileSync(path.join(env.CODEX_HOME, 'AGENTS.md'), 'utf8'), '# rules');
    assert.ok(fs.lstatSync(path.join(env.CODEX_HOME, 'skills')).isSymbolicLink());
    assert.equal(fs.lstatSync(path.join(env.CODEX_HOME, 'config.toml')).isSymbolicLink(), false);
    assert.equal(fs.existsSync(path.join(env.CODEX_HOME, 'auth.json')), false, 'default auth.json never leaks into added account');

    const { subscriptionBilled } = require('../lib/billing-mode.js');
    assert.equal(subscriptionBilled('codex', { env: {}, home }), false, 'unsigned work account is not billed as default chatgpt');
    fs.writeFileSync(path.join(env.CODEX_HOME, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' }));
    assert.equal(subscriptionBilled('codex', { env: {}, home }), true);

    const { commandFor } = require('../lib/session-warmup.js');
    const warm = commandFor('codex', { model: 'gpt-5.5-mini', effort: 'low' }, '/bin/codex');
    assert.equal(warm.env.CODEX_HOME, env.CODEX_HOME);

    const id = codex.active;
    await codex.act({ op: 'remove', id });
    assert.equal(codex.active, DEFAULT);
    assert.equal(fs.existsSync(path.join(home, '.codex/AGENTS.md')), true, 'removing account preserves shared targets');
  } finally {
    setAccountManager('codex', null);
    if (prevCodexHome !== undefined) process.env.CODEX_HOME = prevCodexHome;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('CopilotAccounts isolates COPILOT_HOME config while sharing skills and mcp-config', async () => {
  const { base, home } = tmpFixture();
  const prevCopilotHome = process.env.COPILOT_HOME;
  delete process.env.COPILOT_HOME;
  try {
    let saved;
    const copilot = new CopilotAccounts({
      store: { get: () => saved, set: async (v) => { saved = v; } },
      root: path.join(base, 'copilot-accounts'),
      home,
    });
    setAccountManager('copilot', copilot);
    const { copilotLogin } = require('../lib/copilot-usage.js');
    assert.equal(copilotLogin(home), 'personal-user');

    await copilot.act({ op: 'add', label: 'Enterprise' });
    const env = accountEnv('copilot');
    assert.ok(env.COPILOT_HOME && env.COPILOT_HOME.startsWith(path.join(base, 'copilot-accounts')));
    assert.ok(fs.lstatSync(path.join(env.COPILOT_HOME, 'skills')).isSymbolicLink());
    assert.ok(fs.lstatSync(path.join(env.COPILOT_HOME, 'mcp-config.json')).isSymbolicLink());
    assert.equal(fs.existsSync(path.join(env.COPILOT_HOME, 'config.json')), false);
    assert.equal(copilotLogin(home), null);

    fs.writeFileSync(path.join(env.COPILOT_HOME, 'config.json'), JSON.stringify({ lastLoggedInUser: { host: 'https://github.com', login: 'corp-user' } }));
    assert.equal(copilotLogin(home), 'corp-user');

    await copilot.act({ op: 'use', id: DEFAULT });
    assert.equal(copilotLogin(home), 'personal-user');
  } finally {
    setAccountManager('copilot', null);
    if (prevCopilotHome !== undefined) process.env.COPILOT_HOME = prevCopilotHome;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('StreamEngine recycles idle CodexAppServer when active Codex account switches', async () => {
  const { base, home } = tmpFixture();
  const { StreamEngine } = require('../lib/stream-engine.js');
  try {
    const codex = new CodexAccounts({
      store: { get: () => undefined, set: async () => {} },
      root: path.join(base, 'codex-srv'),
      home,
    });
    setAccountManager('codex', codex);
    const created = [];
    const engine = new StreamEngine({
      cwd: base,
      codexServerFactory: (opts) => {
        const srv = { opts, disposed: false, on() {}, dispose() { this.disposed = true; } };
        created.push(srv);
        return srv;
      },
    });
    const first = engine.getCodexServer();
    assert.equal(first.opts.env.CODEX_HOME, process.env.CODEX_HOME);

    await codex.act({ op: 'add', label: 'Work' });
    const second = engine.getCodexServer();
    assert.equal(first.disposed, true);
    assert.notEqual(second, first);
    assert.equal(second.opts.env.CODEX_HOME, codex.dirOf(codex.active));
  } finally {
    setAccountManager('codex', null);
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Codex switches servers after an active turn and briefs the new account if resume is missing', async t => {
  const { base, home } = tmpFixture();
  const { EventEmitter } = require('node:events');
  const { StreamEngine } = require('../lib/stream-engine');
  const accounts = new CodexAccounts({ store: { get() {}, set() {} }, root: path.join(base, 'switch'), home });
  setAccountManager('codex', accounts);
  const servers = [], events = [];
  const engine = new StreamEngine({ cwd: base, codexServerFactory(opts) {
    const server = new EventEmitter();
    const id = servers.length + 1;
    server.opts = opts;
    server.calls = [];
    server.connect = async () => {};
    server.request = async (method, params) => {
      server.calls.push([method, params]);
      if (method === 'thread/resume') throw Error('missing session');
      if (method === 'thread/start') return { thread: { id: `thread-${id}` } };
      if (method === 'turn/start') return { turn: { id: `turn-${id}` } };
      return {};
    };
    server.dispose = () => { server.disposed = true; };
    servers.push(server);
    return server;
  } });
  t.after(() => { engine.dispose(); setAccountManager('codex', null); fs.rmSync(base, { recursive: true, force: true }); });
  engine.on('event', event => events.push(event));
  engine.start({ agent: 'codex', prompt: 'Original account' });
  await new Promise(resolve => setImmediate(resolve));
  const [first] = servers;
  assert.equal(engine.codexTurnId, 'turn-1');
  await accounts.act({ op: 'add', label: 'Work' });
  assert.equal(engine.codexServer, first);
  assert.ok(!first.disposed);
  first.emit('notification', { method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } });
  assert.equal(events.at(-1).type, 'turn_complete');

  engine.start({ agent: 'codex', prompt: 'Resume only', resume: 'thread-1', freshPrompt: 'Full briefing and new prompt' });
  await new Promise(resolve => setImmediate(resolve));
  const [, second] = servers;
  assert.equal(second.opts.env.CODEX_HOME, accounts.dirOf(accounts.active));
  assert.deepEqual(second.calls.map(([method]) => method), ['thread/resume', 'thread/start', 'turn/start']);
  assert.equal(second.calls.at(-1)[1].input[0].text, 'Full briefing and new prompt');
  assert.equal(events.filter(event => event.type === 'context_reset' && event.kind === 'resume').length, 1);
  assert.equal(first.disposed, true);
  first.emit('request', { id: 'stale-approval', method: 'item/commandExecution/requestApproval', params: {} });
  assert.equal(engine.approvals.size, 0);

  second.emit('notification', { method: 'item/agentMessage/delta', params: { threadId: 'thread-2', turnId: 'turn-2', delta: 'Partial work' } });
  second.emit('notification', { method: 'turn/completed', params: {
    threadId: 'thread-2', turn: { id: 'turn-2', status: 'failed', error: { message: 'The service is busy', codexErrorInfo: 'serverOverloaded' } },
  } });
  assert.ok(engine.retryTimer);
  await accounts.act({ op: 'use', id: DEFAULT });
  const retry = engine.retryTimer._onTimeout;
  clearTimeout(engine.retryTimer);
  retry();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(servers.length, 2);
  assert.equal(second.calls.at(-1)[0], 'turn/start');
  assert.equal(second.calls.at(-1)[1].threadId, 'thread-2');
  assert.equal(events.filter(event => event.type === 'context_reset' && event.kind === 'resume').length, 1);
});

for (const [agent, key] of [['gemini', 'HOME'], ['copilot', 'COPILOT_HOME']]) {
  test(`${agent} uses the switched profile on the next launch without changing the running process`, async t => {
    const { base, home } = tmpFixture();
    const { EventEmitter } = require('node:events');
    const { PassThrough } = require('node:stream');
    const { StreamEngine } = require('../lib/stream-engine');
    const { GeminiAccounts } = require('../lib/gemini-accounts');
    const Accounts = agent === 'gemini' ? GeminiAccounts : CopilotAccounts;
    const accounts = new Accounts({ store: { get() {}, set() {} }, root: path.join(base, 'switch'), home });
    setAccountManager(agent, accounts);
    const launches = [], events = [];
    const engine = new StreamEngine({ cwd: base, locateImpl: () => ({ path: process.execPath }), spawnImpl(_command, _args, { env }) {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        exitCode: null, signalCode: null, kill() { this.killed = true; },
      });
      launches.push({ child, profile: env[key] });
      return child;
    } });
    t.after(() => { engine.dispose(); setAccountManager(agent, null); fs.rmSync(base, { recursive: true, force: true }); });
    engine.on('event', event => events.push(event));
    const request = { agent, prompt: 'Before switch', model: 'fixture-model' };
    engine.start(request);
    const [first] = launches;
    await accounts.act({ op: 'add', label: 'Work' });
    assert.equal(engine.child, first.child);
    assert.ok(!first.child.killed);
    assert.notEqual(first.profile, accounts.env()[key]);
    if (agent === 'gemini') {
      first.child.turnCompleted = true;
      first.child.agyConversationId = 'old-session';
    }
    else first.child.emit('close', 0);
    engine.start({ ...request, prompt: 'After switch', resume: 'old-session', freshPrompt: 'Full briefing after switch' });
    assert.equal(launches.length, 2);
    assert.equal(launches[1].profile, accounts.env()[key]);
    launches[1].child.stderr.write('No conversation found with session ID old-session\n');
    assert.equal(launches.length, 3);
    assert.equal(launches[2].profile, accounts.env()[key]);
    assert.equal(engine.turn.prompt, 'Full briefing after switch');
    assert.equal(engine.turn.resume, null);
    assert.equal(events.filter(event => event.type === 'context_reset' && event.kind === 'resume').length, 1);
  });
}
