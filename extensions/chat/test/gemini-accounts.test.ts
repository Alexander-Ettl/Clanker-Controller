'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { GeminiAccounts, DEFAULT, setCurrent, accountEnv, accountId } = require('../lib/gemini-accounts.ts');

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-gemini-'));
  const home = path.join(base, 'home');
  fs.mkdirSync(path.join(home, '.gemini/antigravity-cli/conversations'), { recursive: true });
  fs.mkdirSync(path.join(home, '.gemini/config/rules'), { recursive: true });
  fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini/antigravity-cli/conversations/chat.pb'), 'chat');
  fs.writeFileSync(path.join(home, '.gemini/antigravity-cli/settings.json'), '{}');
  fs.writeFileSync(path.join(home, '.gemini/antigravity-cli/cache.token'), 'account A only');
  fs.writeFileSync(path.join(home, '.gitconfig'), '[user]');
  let saved;
  const switched = [];
  const accounts = new GeminiAccounts({ store: { get: () => saved, set: async (value) => { saved = value; } }, root: path.join(base, 'accounts'), home, onSwitch: async (kind) => { switched.push(kind); } });
  return { accounts, home, switched, saved: () => saved, reopen: () => new GeminiAccounts({ store: { get: () => saved, set: async () => {} }, root: path.join(base, 'accounts'), home }), base };
}

test('the default account changes nothing about how agy starts', () => {
  const { accounts } = fixture();
  assert.deepEqual(accounts.env(), {});
  assert.equal(accounts.snapshot().active, DEFAULT);
  setCurrent(accounts);
  assert.deepEqual(accountEnv('gemini'), {});
  assert.deepEqual(accountEnv('claude'), {});
  assert.equal(accountId('claude'), DEFAULT);
});

test('an added account gets its own home with file token storage and shared chats', async () => {
  const { accounts, home, switched } = fixture();
  await accounts.act({ op: 'add', label: '  Work  ' });
  const [, work] = accounts.snapshot().accounts;
  assert.equal(work.label, 'Work');
  assert.equal(accounts.active, work.id);
  assert.deepEqual(switched, ['add']);
  const env = accounts.env();
  assert.equal(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1');
  assert.equal(env.HOME, accounts.homeOf(work.id));
  const folder = path.join(env.HOME, '.gemini/antigravity-cli');
  assert.equal(fs.readFileSync(path.join(folder, 'conversations/chat.pb'), 'utf8'), 'chat', 'chats are shared');
  assert.ok(fs.lstatSync(path.join(env.HOME, '.ssh')).isSymbolicLink(), 'git and ssh keep working');
  const gitconfigPath = path.join(env.HOME, '.gitconfig');
  if (process.platform === 'win32') {
    assert.equal(fs.readFileSync(gitconfigPath, 'utf8'), '[user]', '.gitconfig is linked or copied on Windows');
  } else {
    assert.ok(fs.lstatSync(gitconfigPath).isSymbolicLink());
  }
  assert.ok(!fs.existsSync(path.join(folder, 'cache.token')), 'nothing outside the shared list is carried over');
  fs.writeFileSync(path.join(folder, 'new.token'), 'account B');
  assert.ok(!fs.existsSync(path.join(home, '.gemini/antigravity-cli/new.token')), 'a new file stays inside the account');
});

test('switching, cycling and persistence', async () => {
  const f = fixture();
  await f.accounts.act({ op: 'add', label: 'Work' });
  await f.accounts.act({ op: 'add', label: '' });
  const [base, work, second] = f.accounts.snapshot().accounts;
  assert.equal(second.label, 'Account 3');
  assert.equal(await f.accounts.act({ op: 'use', id: base.id }), DEFAULT);
  assert.equal(await f.accounts.act({ op: 'next' }), work.id);
  assert.equal(await f.accounts.act({ op: 'next' }), second.id);
  assert.equal(await f.accounts.act({ op: 'next' }), DEFAULT, 'it wraps to the default sign-in');
  assert.equal(await f.accounts.act({ op: 'use', id: 'nope' }), DEFAULT);
  assert.deepEqual(f.switched, ['add', 'add', 'use', 'use', 'use', 'use']);
  await f.accounts.act({ op: 'use', id: work.id });
  assert.equal(f.reopen().active, work.id);
  assert.equal(f.reopen().snapshot().accounts.length, 3);
});

test('removing an account deletes its folder, never what its links point at', async () => {
  const f = fixture();
  await f.accounts.act({ op: 'add', label: 'Work' });
  const id = f.accounts.active;
  const folder = path.join(f.base, 'accounts', id);
  assert.ok(fs.existsSync(folder));
  await f.accounts.act({ op: 'remove', id });
  assert.equal(fs.existsSync(folder), false);
  assert.equal(f.accounts.active, DEFAULT);
  assert.equal(fs.readFileSync(path.join(f.home, '.gemini/antigravity-cli/conversations/chat.pb'), 'utf8'), 'chat');
  assert.ok(fs.existsSync(path.join(f.home, '.ssh')));
  assert.equal(await f.accounts.act({ op: 'remove', id: DEFAULT }), DEFAULT, 'the default sign-in cannot be removed');
});

test('adding an account opens the sign-in terminal with that account\'s environment', async () => {
  const { CliAccounts, terminalSpec } = require('../lib/cli-accounts.ts');
  const f = fixture();
  const terminals = [], messages = [];
  let cli;
  const accounts = new GeminiAccounts({ store: { get: () => undefined, set: async () => {} }, root: path.join(f.base, 'accounts2'), home: f.home,
    onSwitch: async (kind) => { await cli.accountChanged('gemini'); if (kind === 'add') await cli.connect('gemini', { force: true }); } });
  setCurrent(accounts);
  cli = new CliAccounts({ store: { get: () => ({ enabled: ['gemini'], completed: true }), set: async () => {} }, profiles: { gemini: accounts }, languageServer: async () => null,
    vscode: { window: { terminals, createTerminal(options) { const t = { options, show() {}, sendText() {}, dispose() {} }; terminals.push(t); return t; } } },
    find: () => ({ path: '/bin/agy' }), reset() {}, spec: (agent, file) => terminalSpec(agent, file, 'linux'), broadcast: (m) => messages.push(m),
    run: async () => ({ ok: true, stdout: '' }) });
  await accounts.act({ op: 'add', label: 'Work' });
  await accounts.switched;
  cli.dispose();
  setCurrent(null);
  assert.equal(terminals.length, 1);
  assert.equal(terminals[0].options.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1');
  assert.equal(terminals[0].options.env.HOME, accounts.homeOf(accounts.active));
  assert.equal(messages.at(-1).profiles.gemini.accounts.at(-1).label, 'Work');
});

test('agy 1.5.32 hubs find an added account\'s token, and the default sign-in never leaks into it', { skip: process.platform === 'win32' }, async () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.home, '.gemini/jetski-standalone-oauth-token'), 'default account token');
  await f.accounts.act({ op: 'add', label: 'Work' });
  const gemini = path.join(f.accounts.homeOf(f.accounts.active), '.gemini');
  const hubToken = path.join(gemini, 'jetski-standalone-oauth-token');
  assert.equal(fs.readlinkSync(hubToken), 'antigravity-cli/antigravity-oauth-token');
  assert.equal(fs.existsSync(hubToken), false); // not signed in yet: no token, and not the default one
  fs.writeFileSync(path.join(gemini, 'antigravity-cli/antigravity-oauth-token'), '{"id_token_email":"work@example.com"}');
  assert.match(fs.readFileSync(hubToken, 'utf8'), /work@example\.com/);
});

test('Windows hubs get an added account\'s token as a copy that follows sign-in, hub refresh and sign-out', () => {
  const { shareTokenWithHub } = require('../lib/gemini-accounts.ts');
  const gemini = path.join(fixture().base, 'profile/.gemini');
  const cli = path.join(gemini, 'antigravity-cli/antigravity-oauth-token');
  const hub = path.join(gemini, 'jetski-standalone-oauth-token');
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  const write = (file, text, at) => { fs.writeFileSync(file, text); fs.utimesSync(file, at, at); };
  const share = () => shareTokenWithHub(gemini, 'win32');

  share();
  assert.equal(fs.existsSync(hub), false);
  write(cli, 'first sign-in', 1000);
  share();
  assert.equal(fs.readFileSync(hub, 'utf8'), 'first sign-in');
  assert.equal(fs.lstatSync(hub).isSymbolicLink(), false);
  write(hub, 'refreshed by the hub', 2000);
  share();
  assert.equal(fs.readFileSync(hub, 'utf8'), 'refreshed by the hub');
  write(cli, 'second sign-in', 3000);
  share();
  assert.equal(fs.readFileSync(hub, 'utf8'), 'second sign-in');
  fs.rmSync(cli);
  share();
  assert.equal(fs.existsSync(hub), false);
});

test('sqlite db is never symlinked and settings.json is copied', async () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.home, '.gemini/antigravity-cli/conversation_summaries.db'), 'sqlite');
  await f.accounts.act({ op: 'add', label: 'Work' });
  const dir = path.join(f.accounts.homeOf(f.accounts.active), '.gemini/antigravity-cli');
  assert.equal(fs.lstatSync(path.join(dir, 'settings.json')).isSymbolicLink(), false);
  assert.equal(fs.existsSync(path.join(dir, 'conversation_summaries.db')), false);
  let linkedDb = false;
  try {
    fs.symlinkSync(path.join(f.home, '.gemini/antigravity-cli/conversation_summaries.db'), path.join(dir, 'conversation_summaries.db'));
    linkedDb = true;
  } catch (err) {
    if (process.platform !== 'win32' || (err?.code !== 'EPERM' && err?.code !== 'EACCES')) throw err;
  }
  f.accounts.prepare(f.accounts.active);
  if (linkedDb) assert.equal(fs.existsSync(path.join(dir, 'conversation_summaries.db')), false);

  setCurrent(f.accounts);
  const { commandFor } = require('../lib/session-warmup.ts');
  const warm = commandFor('gemini', { model: 'gemini-4-neon-low', label: 'Gemini' }, '/bin/agy');
  assert.equal(warm.env.HOME, f.accounts.homeOf(f.accounts.active));
  assert.equal(warm.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1');
  setCurrent(null);
});

test('a switch returns before the slow follow-up work finishes', async () => {
  const f = fixture();
  let release;
  const accounts = new GeminiAccounts({ store: { get: () => undefined, set: async () => {} }, root: path.join(f.base, 'slow'), home: f.home, onSwitch: () => new Promise((resolve) => { release = resolve; }) });
  await accounts.act({ op: 'add', label: 'Work' });
  assert.notEqual(accounts.active, DEFAULT, 'the new account is active while its sign-in check still runs');
  release();
  await accounts.switched;
});

test('accounts, the default one included, can be renamed', async () => {
  const f = fixture();
  await f.accounts.act({ op: 'add', label: 'Work' });
  const id = f.accounts.active;
  await f.accounts.act({ op: 'rename', id, label: '  Uni  ' });
  await f.accounts.act({ op: 'rename', id: DEFAULT, label: 'Private' });
  await f.accounts.act({ op: 'rename', id, label: '   ' });
  assert.deepEqual(f.reopen().snapshot().accounts.map((a) => a.label), ['Private', 'Uni']);
  assert.deepEqual(f.switched, ['add'], 'renaming is no switch');
});

test('quota readings are kept per account and a stale one is dropped', () => {
  const f = fixture();
  const prev = process.env.AI_CHAT_PANEL_QUOTA_CACHE;
  process.env.AI_CHAT_PANEL_QUOTA_CACHE = path.join(f.base, 'quota-cache.json');
  try {
    const { shapeQuotas } = require('../lib/quota-bridge.ts');
    const reading = (remaining) => ({ remaining, used: 100 - remaining, resetsAt: Date.now() / 1000 + 3600, windowMinutes: 300 });
    const second = new GeminiAccounts({ store: { get: () => ({ active: 'a2', accounts: [{ id: 'a2', label: 'Work' }] }), set: async () => {} }, root: path.join(f.base, 'q'), home: f.home });
    setCurrent(f.accounts);
    assert.equal(shapeQuotas({ gemini: reading(40), antigravityAccount: DEFAULT }).gemini.remaining, 40);
    setCurrent(second);
    const late = shapeQuotas({ gemini: reading(40), antigravityAccount: DEFAULT });
    assert.equal(late.gemini, null, 'the default account\'s reading never shows for the second one');
    assert.deepEqual(late.antigravityAccount, { id: 'a2', label: 'Work', needsVerify: false });
    assert.equal(shapeQuotas({ gemini: reading(90), antigravityAccount: 'a2' }).gemini.remaining, 90);
    setCurrent(f.accounts);
    assert.equal(shapeQuotas({}).gemini.remaining, 40, 'switching back shows the remembered reading at once');
  } finally {
    setCurrent(null);
    if (prev === undefined) delete process.env.AI_CHAT_PANEL_QUOTA_CACHE; else process.env.AI_CHAT_PANEL_QUOTA_CACHE = prev;
  }
});

test('model status stands in when the quota summary is refused', () => {
  const { userStatusGroups } = require('../lib/antigravity-quota.ts');
  const { parseAntigravityQuota } = require('../lib/quota-sources.ts');
  const now = Date.parse('2026-11-27T21:00:00Z');
  const status = (fraction, resetTime) => ({ userStatus: { cascadeModelConfigData: { clientModelConfigs: [
    { label: 'Gemini 4 Neon (High)', quotaInfo: { remainingFraction: fraction, resetTime } },
    { label: 'Gemini 3.8 Flash (Low)', quotaInfo: { remainingFraction: 1, resetTime } },
    { label: 'Claude Opus 5.5 (High)', quotaInfo: { remainingFraction: 1, resetTime } },
  ] } } });
  const fiveHour = parseAntigravityQuota(userStatusGroups(status(0.25, '2026-11-28T01:00:00Z'), now));
  assert.equal(fiveHour.remaining, 25);
  assert.equal(fiveHour.windowMinutes, 300);
  assert.equal(parseAntigravityQuota(userStatusGroups(status(0.02, '2026-12-03T08:00:00Z'), now)).windowMinutes, 10080);
  assert.equal(parseAntigravityQuota(userStatusGroups(status(1, '2026-11-28T01:00:00Z'), now)).resetsAt, null, 'an untouched pool has no countdown');
  assert.equal(parseAntigravityQuota(userStatusGroups(status(0.25, '2026-11-28T01:00:00Z'), now), 'Claude and GPT models'), null);
  assert.equal(userStatusGroups({ userStatus: {} }), null);
});

test('an account Google wants verified is reported with its link, not retried as an outage', async () => {
  const f = fixture();
  await f.accounts.act({ op: 'add', label: 'ettl3' });
  const log = path.join(f.accounts.homeOf(f.accounts.active), '.gemini/antigravity-cli/log');
  fs.mkdirSync(log, { recursive: true });
  fs.writeFileSync(path.join(log, 'cli-20261127_222229.log'), '"validation_url": "https://accounts.google.com/v3/signin/continue?plt=abc&continue=x"\n"validation_url": "https://evil.example/phish"\n');
  setCurrent(f.accounts);
  try {
    const gemini = require('../lib/providers/gemini.ts');
    const refused = async (rpc) => (rpc === 'RetrieveUserQuotaSummary' ? { error: 'HTTP 500: {"message":"internal: PERMISSION_DENIED (code 403): Verify your account to continue."}' } : null);
    const found = await gemini.entitlement({ languageServer: refused });
    assert.equal(found.kind, 'verify');
    assert.equal(found.reason, 'ettl3 needs verifying at Google.');
    assert.equal(found.url, 'https://accounts.google.com/v3/signin/continue?plt=abc&continue=x', 'only a Google link is offered');

    // `agy models` itself refuses an unverified account: that is "signed in, needs verifying", never "Could not check this CLI".
    const refusedModels = { ok: false, stdout: '', stderr: 'Error: Eligibility check failed: Your current account is not eligible for Antigravity. Verify your account to continue.' };
    assert.equal(gemini.authStatus.interpret(refusedModels), 'ready');
    assert.equal((await gemini.entitlement({ result: refusedModels })).kind, 'verify', 'the CLI output alone raises the verify card');

    const { CliAccounts } = require('../lib/cli-accounts.ts');
    const cli = new CliAccounts({ store: { get: () => ({ enabled: ['gemini'], completed: true }), set: async () => {} }, vscode: { window: { terminals: [] } }, broadcast() {}, find: () => ({ path: '/bin/agy' }) });
    cli.unavailable.gemini = { ...found, at: Date.now(), source: 'plan' };
    assert.deepEqual([cli.fault('gemini').action, cli.fault('gemini').label], ['verifyAccount', 'Verify account']);
    cli.dispose();

    const { StreamEngine } = require('../lib/stream-engine.ts');
    const events = [];
    const engine = { cancel() {}, emit: (_, event) => events.push(event) };
    assert.equal(StreamEngine.prototype.failVerify.call(engine, 'gemini', 'Eligibility check failed: service unavailable'), false, 'a plain eligibility outage is still retried');
    assert.equal(StreamEngine.prototype.failVerify.call(engine, 'gemini', 'Eligibility check failed: Verify your account to continue.'), true);
    assert.deepEqual(events.map((e) => [e.type, e.kind, e.account]), [['upstream_error', 'verify', 'ettl3'], ['turn_complete', undefined, undefined]]);
    assert.equal(StreamEngine.prototype.failVerify.call(engine, 'claude', 'Verify your account'), false);
  } finally { setCurrent(null); }
});

test('a switch is marked as switching until its sign-in check and usage read end', async () => {
  const f = fixture();
  let release;
  const seen = [];
  const accounts = new GeminiAccounts({ store: { get: () => undefined, set: async () => {} }, root: path.join(f.base, 'sw'), home: f.home,
    onChange: () => seen.push(accounts.snapshot().switching), onSwitch: () => new Promise((resolve) => { release = resolve; }) });
  await accounts.act({ op: 'add', label: 'Work' });
  assert.equal(accounts.snapshot().switching, true);
  release();
  await accounts.switched;
  assert.equal(accounts.snapshot().switching, false);
  assert.deepEqual(seen, [true, false], 'the UI hears both edges');
  await accounts.act({ op: 'rename', id: accounts.active, label: 'Day job' });
  assert.equal(accounts.snapshot().switching, false, 'a rename is no switch');
});

test('a one-off quota read for another profile runs its own hub under that HOME and always stops it', async () => {
  const { readQuotaOnce } = require('../lib/antigravity-quota.ts');
  if (process.platform !== 'linux') return;
  const { EventEmitter } = require('node:events');
  let spawned = null;
  const spawnFn = (file, args, options) => { const child = new EventEmitter(); child.pid = 999999; child.kill = () => { child.killed = true; }; spawned = { file, args, options, child }; setTimeout(() => child.emit('exit'), 5); return child; };
  await assert.rejects(readQuotaOnce({ account: 'a2', env: { HOME: '/profiles/a2' }, agyPath: '/bin/agy', spawnFn, attempts: 3, waitMs: 10 }), /not signed in/);
  assert.equal(spawned.file, 'script');
  assert.equal(spawned.options.env.HOME, '/profiles/a2');
  assert.match(spawned.args[1], /--hub --hub-port \d+ --csrf_token /);
  assert.equal(spawned.child.killed, true);
});

test('readQuotaOnce retries RetrieveUserQuotaSummary after startup ECONNREFUSED instead of degrading to 1-stat GetUserStatus', async () => {
  const { readQuotaOnce } = require('../lib/antigravity-quota.ts');
  if (process.platform !== 'linux') return;
  const http = require('node:http');
  const { EventEmitter } = require('node:events');

  const fullSummary = {
    groups: [
      { displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', remainingFraction: 0.85, resetTime: '2026-12-09T08:00:00Z' }, { bucketId: 'gemini-weekly', remainingFraction: 0.03, resetTime: '2026-12-13T13:29:00Z' }] },
      { displayName: 'Claude and GPT models', buckets: [{ bucketId: '3p-5h', remainingFraction: 1 }, { bucketId: '3p-weekly', remainingFraction: 0.42, resetTime: '2026-12-13T13:29:00Z' }] },
    ],
  };
  let server = null;
  const hits = [];
  const spawnFn = (_file, args) => {
    const port = Number(args[1].match(/--hub-port (\d+)/)[1]);
    const child = new EventEmitter();
    child.pid = 999998;
    child.kill = () => { server?.close(); };
    setTimeout(() => {
      server = http.createServer((req, res) => {
        hits.push(req.url);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (req.url.endsWith('RetrieveUserQuotaSummary')) res.end(JSON.stringify(fullSummary));
        else res.end(JSON.stringify({ userStatus: { cascadeModelConfigData: { clientModelConfigs: [{ label: 'Gemini 4 Neon', quotaInfo: { remainingFraction: 0.03, resetTime: '2026-12-13T13:29:00Z' } }] } } }));
      });
      server.listen(port, '127.0.0.1');
    }, 45);
    return child;
  };
  try {
    const data = await readQuotaOnce({ account: 'ettl4', env: { HOME: '/profiles/ettl4' }, agyPath: '/bin/agy', spawnFn, attempts: 12, waitMs: 20 });
    assert.deepEqual(data, fullSummary, 'must return full multi-group summary once hub finishes starting');
    assert.ok(hits.some((u) => u.endsWith('RetrieveUserQuotaSummary')), 'must retry RetrieveUserQuotaSummary');
    assert.ok(!hits.some((u) => u.endsWith('GetUserStatus')), 'must not degrade to 1-stat GetUserStatus after ECONNREFUSED');
  } finally {
    server?.close();
  }
});
