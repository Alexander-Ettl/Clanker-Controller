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
  GrokAccounts,
  setAccountManager,
  accountEnv,
  accountId,
  accountLabel,
} = require('../lib/provider-accounts.ts');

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

test('multi-account allowlist includes gemini, codex, copilot, and grok, and excludes claude', () => {
  assert.deepEqual(MULTI_ACCOUNT_PROVIDERS, ['gemini', 'codex', 'copilot', 'grok']);
  setAccountManager('claude', { env: () => ({ CLAUDE_CONFIG_DIR: '/tmp/nope' }), active: 'a1', labelOf: () => 'Work' });
  assert.deepEqual(accountEnv('claude'), {});
  assert.equal(accountId('claude'), DEFAULT);
  assert.equal(accountLabel('claude'), '');
});

test('GrokAccounts isolates GROK_HOME while sharing skills and copying config.toml', async () => {
  const { base, home } = tmpFixture();
  fs.mkdirSync(path.join(home, '.grok/skills'), { recursive: true });
  fs.writeFileSync(path.join(home, '.grok/config.toml'), 'model = "grok-4.7"\n');
  const prevGrokHome = process.env.GROK_HOME;
  delete process.env.GROK_HOME;
  try {
    let saved;
    const grokAcc = new GrokAccounts({
      store: { get: () => saved, set: async (v) => { saved = v; } },
      root: path.join(base, 'grok-accounts'),
      home,
    });
    setAccountManager('grok', grokAcc);
    assert.deepEqual(accountEnv('grok'), {});
    await grokAcc.act({ op: 'add', label: 'Free' });
    const env = accountEnv('grok');
    assert.ok(env.GROK_HOME && env.GROK_HOME.startsWith(path.join(base, 'grok-accounts')));
    assert.equal(accountLabel('grok'), 'Free');
    assert.equal(fs.readFileSync(path.join(env.GROK_HOME, 'config.toml'), 'utf8'), 'model = "grok-4.7"\n');
    assert.ok(fs.lstatSync(path.join(env.GROK_HOME, 'skills')).isSymbolicLink());
  } finally {
    setAccountManager('grok', null);
    if (prevGrokHome !== undefined) process.env.GROK_HOME = prevGrokHome;
    fs.rmSync(base, { recursive: true, force: true });
  }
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

    const { subscriptionBilled } = require('../lib/billing-mode.ts');
    assert.equal(subscriptionBilled('codex', { env: {}, home }), false, 'unsigned work account is not billed as default chatgpt');
    fs.writeFileSync(path.join(env.CODEX_HOME, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' }));
    assert.equal(subscriptionBilled('codex', { env: {}, home }), true);

    const { commandFor } = require('../lib/session-warmup.ts');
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
    const { copilotLogin } = require('../lib/copilot-usage.ts');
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
  const { StreamEngine } = require('../lib/stream-engine.ts');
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
  const { StreamEngine } = require('../lib/stream-engine.ts');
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
    const { StreamEngine } = require('../lib/stream-engine.ts');
    const { GeminiAccounts } = require('../lib/gemini-accounts.ts');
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

test('the default account can be removed while another is left, and the first one left takes over', async () => {
  const { base, home } = tmpFixture();
  let saved = null;
  const store = { get: () => saved, set: async (value) => { saved = value; } };
  const accounts = new CodexAccounts({ store, root: path.join(base, 'codex-accounts'), home });
  assert.equal(await accounts.remove(DEFAULT), false, 'the only account stays');
  const work = await accounts.add('Work');
  await accounts.act({ op: 'use', id: DEFAULT });
  assert.equal(await accounts.act({ op: 'remove', id: DEFAULT }), work);
  assert.deepEqual(accounts.snapshot().accounts.map((a) => a.id), [work]);
  assert.equal(accounts.has(DEFAULT), false);
  assert.equal(fs.existsSync(path.join(home, '.codex/auth.json')), true, 'the CLI keeps its own sign-in');
  assert.equal(await accounts.remove(work), false, 'the last account stays');
  const reloaded = new CodexAccounts({ store, root: path.join(base, 'codex-accounts'), home });
  assert.equal(reloaded.active, work);
  assert.equal(reloaded.has(DEFAULT), false);
  const studio = await reloaded.add('Studio');
  await reloaded.act({ op: 'remove', id: work });
  assert.deepEqual(reloaded.snapshot(), { active: studio, switching: false, notice: '', accounts: [{ id: studio, label: 'Studio', signedInAs: '' }] });
  fs.rmSync(base, { recursive: true, force: true });
});

test('sign out chooses the account and hands it to the sign-out hook; sign in acts on the chosen one', async () => {
  const { base, home } = tmpFixture();
  const calls = [];
  const switches = [];
  const accounts = new CodexAccounts({ store: { get: () => null, set: async () => {} }, root: path.join(base, 'codex-accounts'), home,
    onSwitch: async (kind, id) => switches.push([kind, id]),
    onSignOut: async (id) => calls.push(['out', id]), onSignIn: async (id) => calls.push(['in', id]) });
  const work = await accounts.add('Work');
  await accounts.act({ op: 'signOut', id: DEFAULT });
  assert.equal(accounts.active, DEFAULT);
  await accounts.act({ op: 'signIn' });
  await accounts.act({ op: 'signOut', id: 'missing' });
  // Signing into a non-active account by id must NOT switch active or trigger onSwitch.
  const switchesBefore = switches.length;
  await accounts.act({ op: 'signIn', id: work });
  assert.equal(accounts.active, DEFAULT, 'active account stays unchanged when signing into another account');
  assert.equal(switches.length, switchesBefore, 'signing into another account does not trigger onSwitch');
  await accounts.act({ op: 'signIn', id: 'missing' });
  assert.deepEqual(calls, [['out', DEFAULT], ['in', DEFAULT], ['in', work]]);
  assert.ok(work);
  fs.rmSync(base, { recursive: true, force: true });
});

test('onSwitched runs once the new account is in place, for a switch but not for adding an account', async () => {
  const { base, home } = tmpFixture();
  const order = [];
  const accounts = new CodexAccounts({ store: { get: () => null, set: async () => {} }, root: path.join(base, 'codex-accounts'), home,
    onSwitch: async (kind) => { await new Promise((resolve) => setTimeout(resolve, 5)); order.push(`switch:${kind}`); },
    onSwitched: async (id) => { order.push(`switched:${id}`); } });
  await accounts.add('Work');
  await accounts.act({ op: 'use', id: DEFAULT });
  await accounts.switched;
  assert.deepEqual(order, ['switch:use', `switched:${DEFAULT}`]);
  await accounts.act({ op: 'add', label: 'Studio' });
  await accounts.switched;
  assert.deepEqual(order.slice(2), ['switch:add'], 'adding signs out first: nothing to release yet');
  fs.rmSync(base, { recursive: true, force: true });
});

test('each account shows who it is signed in as, and a sign-in to an account already on the list is caught once', async () => {
  const { base, home } = tmpFixture();
  const jwt = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;
  fs.writeFileSync(path.join(home, '.codex/auth.json'), JSON.stringify({ tokens: { id_token: jwt({ email: 'Me@Example.com' }) } }));
  const accounts = new CodexAccounts({ store: { get: () => null, set: async () => {} }, root: path.join(base, 'codex-accounts'), home });
  assert.equal(accounts.snapshot().accounts[0].signedInAs, 'Me@Example.com');
  await accounts.act({ op: 'add', label: 'Work' });
  const work = accounts.active;
  assert.equal(accounts.duplicateSignIn(), null, 'not signed in yet: nothing to compare');
  fs.writeFileSync(path.join(accounts.dirOf(work), 'auth.json'), JSON.stringify({ tokens: { id_token: jwt({ email: 'me@example.com' }) } }));
  assert.deepEqual(accounts.duplicateSignIn(), { id: work, text: 'me@example.com', existing: 'Default', previous: DEFAULT, added: true });
  assert.equal(accounts.duplicateSignIn(), null, 'reported once');
  await accounts.act({ op: 'add', label: 'Other' });
  fs.writeFileSync(path.join(accounts.dirOf(accounts.active), 'auth.json'), JSON.stringify({ tokens: { id_token: jwt({ email: 'other@example.com' }) } }));
  assert.equal(accounts.duplicateSignIn(), null, 'a new account passes');
  fs.rmSync(base, { recursive: true, force: true });
});

test('identities come from each CLI\'s own files, never a token', () => {
  const { identityOf } = require('../lib/account-identity.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-identity-'));
  fs.mkdirSync(path.join(dir, '.gemini/antigravity-cli/log'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.gemini/antigravity-cli/log/cli-1.log'), 'I1 server_oauth.go:226] OAuth: authenticated successfully as old@gmail.com\n');
  fs.writeFileSync(path.join(dir, '.gemini/antigravity-cli/log/cli-2.log'), 'I1 server_oauth.go:226] OAuth: authenticated successfully as new@gmail.com\n');
  assert.deepEqual(identityOf('gemini', dir, { keyring: true }), { text: 'new@gmail.com', verified: false });
  assert.equal(identityOf('gemini', dir), null, 'an added profile only trusts its token file');
  fs.writeFileSync(path.join(dir, '.gemini/antigravity-cli/antigravity-oauth-token'), JSON.stringify({ token: { access_token: 'secret' }, id_token_email: 'file@gmail.com' }));
  assert.deepEqual(identityOf('gemini', dir), { key: 'file@gmail.com', text: 'file@gmail.com' });
  fs.writeFileSync(path.join(dir, 'config.json'), '// managed\n{"lastLoggedInUser":{"host":"https://github.com","login":"octo"}}');
  assert.equal(identityOf('copilot', dir).text, 'octo (github.com)');
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ 'https://auth.x.ai::id': { key: 'secret', email: 'g@x.ai' } }));
  assert.equal(identityOf('grok', dir).text, 'g@x.ai');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Antigravity does not reject a profile based on the default account’s OAuth history', async (t) => {
  const { GeminiAccounts } = require('../lib/gemini-accounts.ts');
  const { base, home } = tmpFixture();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const log = path.join(home, '.gemini/antigravity-cli/log');
  fs.mkdirSync(log, { recursive: true });
  fs.writeFileSync(path.join(log, 'cli.log'), 'OAuth: authenticated successfully as me@example.com\n');
  const accounts = new GeminiAccounts({ home, root: path.join(base, 'gemini'), store: { get: () => null, set: async () => {} } });
  assert.deepEqual(accounts.snapshot().accounts[0], {
    id: DEFAULT, label: 'Default', signedInAs: 'me@example.com', identityVerified: false,
  });
  const add = async (label) => {
    await accounts.act({ op: 'add', label });
    const cli = path.join(accounts.homeOf(accounts.active), '.gemini/antigravity-cli');
    fs.writeFileSync(path.join(cli, 'antigravity-oauth-token'), '{"id_token_email":"Me@example.com"}');
  };
  await add('Work');
  assert.equal(accounts.duplicateSignIn(), null);
  await add('Studio');
  assert.equal(accounts.duplicateSignIn()?.existing, 'Work', 'two stored sign-ins with the same identity still match');
});

test('sign-ins of added accounts survive the editor deleting the extension folder', async (t) => {
  const { resolveAccountsRoot, DATA_FOLDER } = require('../lib/session-dir.ts');
  const { GeminiAccounts } = require('../lib/gemini-accounts.ts');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-accounts-root-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const storageDir = path.join(base, 'publisher.ai-chat-panel');
  const old = path.join(storageDir, 'gemini-accounts');
  const token = path.join('home', '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
  const write = (dir, text) => { fs.mkdirSync(path.dirname(path.join(dir, token)), { recursive: true }); fs.writeFileSync(path.join(dir, token), text); };
  const read = (dir) => fs.readFileSync(path.join(dir, token), 'utf8');
  write(path.join(old, 'a1'), 'one');
  write(path.join(base, 'local.ai-chat-panel', 'gemini-accounts', 'a2'), 'two');

  const root = resolveAccountsRoot({ storageDir, name: 'gemini-accounts' });
  assert.equal(root, path.join(base, DATA_FOLDER, 'gemini-accounts'));
  assert.equal(read(path.join(root, 'a1')), 'one');
  assert.equal(read(path.join(root, 'a2')), 'two');
  write(path.join(old, 'a1'), 'refreshed by an older window');
  assert.equal(read(path.join(root, 'a1')), 'refreshed by an older window', 'the old path leads to the same sign-in');
  assert.equal(resolveAccountsRoot({ storageDir, name: 'gemini-accounts' }), root);

  fs.rmSync(storageDir, { recursive: true, force: true });
  assert.equal(read(path.join(root, 'a1')), 'refreshed by an older window', 'deleting the extension folder leaves the sign-in');

  // A folder that is in use on Windows cannot be moved: it is used in place, moved on a later start, and removed for real.
  write(path.join(old, 'a3'), 'three');
  const rename = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
  resolveAccountsRoot({ storageDir, name: 'gemini-accounts' });
  assert.equal(read(path.join(root, 'a3')), 'three');
  assert.ok(fs.lstatSync(path.join(root, 'a3')).isSymbolicLink());
  let saved: any = { active: 'a3', accounts: [{ id: 'a3', label: 'Busy' }] };
  const accounts = new GeminiAccounts({ store: { get: () => saved, set: (value) => { saved = value; } }, root, home: path.join(base, 'user') });
  await accounts.remove('a3');
  assert.ok(!fs.existsSync(path.join(old, 'a3', token)), 'removing the account deletes the sign-in, not only the link');
  write(path.join(old, 'a4'), 'four');
  resolveAccountsRoot({ storageDir, name: 'gemini-accounts' });
  rename.mock.restore();
  resolveAccountsRoot({ storageDir, name: 'gemini-accounts' });
  assert.ok(!fs.lstatSync(path.join(root, 'a4')).isSymbolicLink(), 'moved once it is free');
  assert.equal(read(path.join(root, 'a4')), 'four');
});
