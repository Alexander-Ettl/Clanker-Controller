'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CliAccounts, terminalSpec } = require('../lib/cli-accounts.ts');
const { CliHub } = require('../lib/cli-tools.ts');
const { route } = require('../lib/auto-router.ts');
const { MODEL_CATALOG, defaultModel, modelOption, setEnabledAgents } = require('../lib/model-catalog.ts');

function fixture(saved, existingUser = false) {
  const terminals = [], messages = [], checks = [];
  let value = saved;
  const paths = { claude: 'C:/Program Files/Claude/claude.exe', codex: 'C:/Codex/codex.exe', gemini: null };
  const accounts = new CliAccounts({
    languageServer: async () => null, home: require('node:path').join(require('node:os').tmpdir(), 'clanker-no-home'), store: { get: () => value, set: async next => { value = next; } }, existingUser, cwd: 'C:/Work space',
    vscode: { window: { terminals, createTerminal(options) {
      const terminal = { options, show() {}, dispose() { terminals.splice(terminals.indexOf(terminal), 1); } };
      terminals.push(terminal); return terminal;
    } } },
    find: agent => ({ path: paths[agent] }), reset() {}, spec: (agent, file) => terminalSpec(agent, file, 'win32'),
    broadcast: message => messages.push(message),
    run: async (file, args) => { checks.push({ file, args }); return { ok: true, stdout: file.includes('agy') ? 'gemini-flash\tGemini Flash' : '{"loggedIn":true,"secret":"never sent"}' }; },
  });
  return { accounts, terminals, messages, checks, paths, saved: () => value };
}

test('new profiles start with a welcome, legacy profiles keep their providers', async () => {
  const fresh = fixture();
  assert.equal(fresh.accounts.snapshot().setupNeeded, true);
  assert.deepEqual(fresh.accounts.enabledAgents(), []);
  await fresh.accounts.check();
  assert.equal(fresh.checks.length, 0, 'unselected CLIs never start an auth flow');
  const legacy = fixture(undefined, true);
  assert.deepEqual(legacy.accounts.enabledAgents(), ['claude', 'codex', 'gemini']);
  assert.equal(legacy.accounts.snapshot().setupNeeded, false);
  await fresh.accounts.complete();
  const restored = fixture(fresh.saved());
  assert.equal(restored.accounts.snapshot().setupNeeded, false, 'Set up later is remembered');
});

test('one or all CLIs open native sign-in; duplicate clicks reuse setup terminals', async () => {
  const f = fixture();
  const signedIn = f.accounts.run;
  f.accounts.run = async () => ({ ok: false, code: 1, stdout: '{"loggedIn":false}' });
  await f.accounts.connect('claude');
  assert.deepEqual(f.terminals[0].options.shellArgs, ['auth', 'login']);
  assert.equal(f.terminals[0].options.shellPath, f.paths.claude);
  await f.accounts.connect('claude');
  assert.equal(f.terminals.length, 1);
  await f.accounts.connectAll();
  assert.equal(f.terminals.length, 3);
  assert.deepEqual(f.accounts.enabledAgents(), ['claude', 'codex', 'gemini']);
  assert.match(f.terminals[2].options.shellArgs.at(-1), /antigravity.google\/cli\/install.ps1/);
  assert.deepEqual(f.terminals[1].options.shellArgs, ['login']);
  assert.equal(f.accounts.snapshot().providers.claude.auth, 'signin', 'opening login is not authentication success');
  await f.accounts.connect('codex; Remove-Item C:/');
  assert.equal(f.terminals.length, 3);
  f.accounts.run = signedIn;
  await f.accounts.check();
  assert.equal(f.accounts.snapshot().providers.claude.auth, 'connected');
  assert.equal(f.accounts.snapshot().providers.gemini.auth, 'missing');
  assert.equal(JSON.stringify(f.messages).includes('never sent'), false);
  f.paths.gemini = 'C:/agy/agy.exe';
  await f.accounts.check();
  assert.equal(f.accounts.snapshot().providers.gemini.auth, 'ready', 'AGY readiness is not advertised as verified account authentication');
  await f.accounts.remove('codex');
  assert.equal(f.accounts.isEnabled('codex'), false);
  assert.equal(f.checks.some(check => check.args.includes('logout')), false);
  assert.equal(f.paths.codex, 'C:/Codex/codex.exe', 'remove keeps the installation');
  assert.deepEqual(fixture(f.saved()).accounts.enabledAgents(), ['claude', 'gemini']);
});

test('adding a CLI that is already signed in asks for no second sign-in', async () => {
  const f = fixture();
  await f.accounts.connect('claude');
  assert.equal(f.terminals.length, 0);
  assert.equal(f.accounts.snapshot().providers.claude.auth, 'connected');
  assert.deepEqual(f.accounts.enabledAgents(), ['claude']);
  assert.ok(f.checks.every((check) => !check.args.includes('login')));
  await f.accounts.connect('claude', { force: true });
  assert.equal(f.terminals.length, 1, 'signing in again on purpose still works');
});

test("Claude's setup terminal closes itself once signed in, and VS Code never brings it back", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };
  const f = fixture();
  let signedIn = false, checked = 0;
  f.accounts.run = async () => ({ ok: signedIn, code: signedIn ? 0 : 1, stdout: `{"loggedIn":${signedIn}}` });
  f.accounts.onChecked = async () => { checked++; };
  await f.accounts.connect('claude');
  assert.equal(f.terminals[0].options.isTransient, true, 'a restored terminal would run "claude auth login" again');
  t.mock.timers.tick(4000); await settle();
  assert.equal(f.terminals.length, 1, 'still waiting for the browser');
  signedIn = true;
  t.mock.timers.tick(4000); await settle();
  assert.equal(f.terminals.length, 0);
  assert.equal(f.accounts.snapshot().providers.claude.auth, 'connected');
  assert.equal(checked, 1, 'the usage is read after this check');
  f.accounts.dispose();

  // A sign-in that ended while the status still says "signed in": closing on that status would cut the new sign-in off.
  const ended = fixture({ enabled: ['claude'], completed: true });
  await ended.accounts.check();
  await ended.accounts.connect('claude', { force: true });
  t.mock.timers.tick(8000); await settle();
  assert.equal(ended.terminals.length, 1);
  ended.accounts.dispose();
});

test('signing in from an error message reports it, so the usage is read', async () => {
  const f = fixture({ enabled: ['claude'], completed: true });
  let signedIn = false;
  const reported = [];
  f.accounts.onSignedIn = (agent) => { reported.push(agent); };
  f.accounts.run = async (file, args) => { if (args.includes('login')) signedIn = true; return { ok: signedIn, code: signedIn ? 0 : 1, stdout: '{}' }; };
  await f.accounts.check();
  assert.deepEqual(await f.accounts.fix('claude'), { ok: true });
  assert.deepEqual(reported, ['claude']);
});

const CRASH = `file:///C:/npm/codex.js:107
  throw new Error(
        ^

Error: Missing optional dependency @openai/codex-win32-x64. Reinstall Codex: npm install -g @openai/codex@latest
    at findCodexExecutable (file:///C:/npm/codex.js:107:9)

Node.js v24.18.0`;

test('a Codex install that cannot start shows its real error and the sign-in button repairs it', async () => {
  const f = fixture();
  f.accounts.run = async () => ({ ok: false, stdout: '', stderr: CRASH });
  await f.accounts.connect('codex');
  assert.equal(f.accounts.snapshot().providers.codex.auth, 'broken');
  assert.match(f.accounts.snapshot().providers.codex.note, /Missing optional dependency @openai\/codex-win32-x64/);
  assert.equal(f.terminals[0].options.shellPath, 'powershell.exe', 'the terminal reinstalls, then signs in');
  assert.match(f.terminals[0].options.shellArgs.at(-1), /npm.cmd install -g @openai\/codex@latest.*login/);
  f.accounts.run = async () => ({ ok: false, stdout: '', stderr: 'Not logged in' });
  await f.accounts.check();
  assert.equal(f.accounts.snapshot().providers.codex.auth, 'signin', 'signed out is not a damaged install');
});
test('native terminal specs quote shims and offer Windows installs without WSL', () => {
  assert.throws(() => terminalSpec('unknown', null), /Unknown/);
  assert.match(terminalSpec('claude', null, 'win32').shellArgs.at(-1), /claude.ai\/install.ps1/);
  assert.match(terminalSpec('codex', null, 'win32').shellArgs.at(-1), /npm.cmd install -g @openai\/codex/);
  assert.match(terminalSpec('codex', "C:/O'Brien tools/codex.cmd", 'win32').shellArgs.at(-1), /O''Brien/);
  assert.match(terminalSpec('gemini', null, 'linux').shellArgs.at(-1), /antigravity.google\/cli\/install.sh/);
  assert.deepEqual(terminalSpec('gemini', '/home/me/.local/bin/agy', 'linux'), { shellPath: '/home/me/.local/bin/agy', shellArgs: [] }, 'sign-in is the bare CLI');
});

test('an older Antigravity without a sign-in link signs in from its own terminal: the browser menu is chosen for you and the terminal closes once it works', async () => {
  const timers = [];
  const realSet = global.setTimeout;
  global.setTimeout = (fn) => { const t = { fn, unref() {} }; timers.push(t); return t; };
  try {
    const f = fixture({ enabled: ['gemini'] });
    f.paths.gemini = '/home/me/.local/bin/agy';
    f.accounts.loginWithCode = async () => ({ ok: false, noLink: true });
    let signedIn = false; const sent = [];
    f.accounts.run = async () => (signedIn ? { ok: true, stdout: 'gemini-flash\tGemini Flash' } : { ok: false, stdout: '', stderr: 'Please sign in to view available models.' });
    await f.accounts.check();
    const fault = f.accounts.fault('gemini');
    assert.equal(fault.action, 'fixCli', 'a signed-out Antigravity gets a sign-in button, not "use the IDE"');
    f.accounts.vscode.window.createTerminal = (options) => { const t = { options, sendText: (...a) => sent.push(a), show() {}, dispose() { f.terminals.splice(f.terminals.indexOf(t), 1); } }; f.terminals.push(t); return t; };
    assert.deepEqual(await f.accounts.fix('gemini'), { ok: false });
    assert.equal(f.terminals.length, 1);
    assert.equal(f.terminals[0].options.shellPath, '/home/me/.local/bin/agy');
    timers.shift().fn();
    assert.deepEqual(sent, [['', true]]);
    await timers.shift().fn();
    assert.equal(f.terminals.length, 1);
    signedIn = true;
    await timers.shift().fn();
    assert.equal(f.terminals.length, 0, 'the setup terminal closes once the account works');
    assert.equal(f.accounts.fault('gemini'), null);
  } finally { global.setTimeout = realSet; }
});

test('failed checks never report connected; overlapping checks share one run and refresh', async () => {
  const f = fixture({ enabled: ['claude'], completed: false });
  let resolveCheck, refreshed = 0, calls = 0;
  f.accounts.run = () => { calls++; return new Promise(resolve => { resolveCheck = resolve; }); };
  f.accounts.onChecked = async () => { refreshed++; };
  const first = f.accounts.check();
  assert.equal(f.accounts.check(), first);
  assert.equal(f.accounts.snapshot().checking, true);
  resolveCheck({ ok: false, stdout: 'private error detail' });
  await first;
  assert.equal(calls, 1);
  assert.equal(refreshed, 1);
  assert.equal(f.accounts.snapshot().providers.claude.auth, 'signin');
  assert.equal(f.accounts.snapshot().checking, false);
  assert.equal(JSON.stringify(f.messages).includes('private error detail'), false);
  f.accounts.dispose();
  await f.accounts.check();
  assert.equal(calls, 1, 'disposal stops checks');
});

test('removing and readding a CLI preserves favorites and excludes it from Auto', async () => {
  const f = fixture({ enabled: ['claude', 'codex'], completed: true });
  const entries = [{ id: 'claude-test', model: 'claude-test', agent: 'claude', label: 'Claude Test' }, { id: 'codex-test', model: 'gpt-test', agent: 'codex', label: 'GPT Test' }];
  const memory = initial => { let value = initial; return { get: () => value, set: next => { value = next; } }; };
  const store = memory(entries);
  const hub = new CliHub({ accounts: f.accounts, store, cacheStore: memory(entries), promptStore: memory({}), broadcast() {}, discover: async enabled => {
    assert.deepEqual(enabled, ['claude']);
    return { claude: [entries[0]], codex: null, gemini: null };
  } });
  try {
    await f.accounts.remove('codex');
    hub.connectionsChanged();
    assert.deepEqual(MODEL_CATALOG.map(entry => entry.agent), ['claude']);
    assert.equal(defaultModel('codex'), null);
    assert.equal(modelOption('codex-test').model, 'gpt-test', 'saved chats retain their exact model metadata');
    assert.equal(route('Fix the backend parser', {}, 'auto', f.accounts.enabledAgents()).agent, 'claude');
    assert.throws(() => route('Hello', {}, 'auto', []), /Add a CLI/);
    await hub.refreshModels();
    assert.deepEqual(hub.snapshot().fetched.map(entry => entry.agent), ['claude']);
    assert.equal(store.get().length, 2);
    await f.accounts.connect('codex');
    hub.connectionsChanged();
    assert.equal(MODEL_CATALOG.length, 2);
  } finally { setEnabledAgents(['claude', 'codex', 'gemini']); }
});

test('a CLI whose plan ended drops out of the picker and Auto, stays listed in Settings, and comes back on request', async () => {
  const f = fixture(undefined, true);
  const store = { value: [{ id: 'claude-test', agent: 'claude', model: 'claude-test', effort: 'medium', label: 'Claude Test' }, { id: 'codex-test', agent: 'codex', model: 'gpt-test', effort: 'medium', label: 'GPT Test' }], get() { return this.value; }, set(next) { this.value = next; } };
  const hub = new CliHub({ store, promptStore: { get: () => ({}), set() {} }, cacheStore: { get: () => store.value, set() {} }, broadcast() {}, accounts: f.accounts });
  try {
    await f.accounts.markUnavailable('codex', { kind: 'plan', reason: 'Your plan or subscription no longer covers it.', detail: 'not supported' });
    hub.connectionsChanged();
    assert.deepEqual(f.accounts.enabledAgents(), ['claude', 'gemini']);
    assert.equal(f.accounts.isEnabled('codex'), false);
    assert.equal(f.accounts.isUnavailable('codex'), true);
    assert.deepEqual(MODEL_CATALOG.map(entry => entry.agent), ['claude']);
    assert.deepEqual(hub.available().map(entry => entry.agent), ['claude']);
    const provider = f.messages.at(-1).providers.codex;
    assert.equal(provider.enabled, true, 'Settings still lists it as added');
    assert.equal(provider.unavailable.kind, 'plan');
    assert.equal(route('Fix the backend parser', {}, 'auto', f.accounts.enabledAgents()).agent, 'claude');
    assert.equal(fixture(f.saved()).accounts.isUnavailable('codex'), true, 'remembered across restarts');
    await f.accounts.check();
    assert.equal(f.checks.some(check => check.file === f.paths.codex), true, 'its sign-in is still checked');
    await f.accounts.restore('codex');
    hub.connectionsChanged();
    assert.equal(MODEL_CATALOG.length, 2);
    assert.equal(f.accounts.snapshot().providers.codex.unavailable, null);
    await f.accounts.markUnavailable('codex', { kind: 'auth', reason: 'x', detail: '' });
    await f.accounts.connect('codex');
    assert.equal(f.accounts.isUnavailable('codex'), false, 'signing in again clears it');
    await f.accounts.markUnavailable('codex', { kind: 'auth', reason: 'x', detail: '' });
    await f.accounts.remove('codex');
    assert.equal(f.accounts.snapshot().providers.codex.unavailable, null, 'removing a CLI forgets it');
    await f.accounts.markUnavailable('codex', { kind: 'plan', reason: 'x', detail: '' });
    assert.equal(f.accounts.isUnavailable('codex'), false, 'a CLI that was not added cannot become unavailable');
  } finally { setEnabledAgents(['claude', 'codex', 'gemini']); }
});

test('a signed-in CLI whose plan ended is hidden up front, and comes back once the plan does', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-plan-'));
  fs.mkdirSync(path.join(home, '.codex'));
  const token = (plan) => `x.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_plan_type: plan } })).toString('base64url')}.y`;
  const writeAuth = (plan) => fs.writeFileSync(path.join(home, '.codex', 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: token(plan) } }));
  try {
    writeAuth('free');
    let status = '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro"}';
    const f = fixture({ enabled: ['claude', 'codex'] });
    f.accounts.home = home;
    f.accounts.run = async () => ({ ok: true, stdout: status });
    await f.accounts.check();
    assert.deepEqual(f.accounts.enabledAgents(), ['claude'], 'Codex login still says signed in, the plan says Free');
    assert.equal(f.accounts.unavailable.codex.kind, 'plan');
    assert.match(f.accounts.snapshot().providers.codex.unavailable.reason, /Plus/);
    assert.equal(f.saved().unavailable.codex.source, 'plan', 'remembered across restarts');

    status = '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"free"}';
    await f.accounts.check();
    assert.deepEqual(f.accounts.enabledAgents(), [], 'any provider can declare its own plan check');

    writeAuth('plus'); status = '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}';
    await f.accounts.check();
    assert.deepEqual(f.accounts.enabledAgents(), ['claude', 'codex'], 'a plan flag clears itself');

    await f.accounts.markUnavailable('codex', { kind: 'credits', reason: 'x', detail: '' });
    await f.accounts.check();
    assert.equal(f.accounts.isUnavailable('codex'), true, 'a failed-turn flag waits for Try again');
    await f.accounts.restore('codex');
    assert.equal(f.accounts.isUnavailable('codex'), false);

    await f.accounts.markUnavailable('codex', { kind: 'credits', reason: 'x', detail: '' });
    writeAuth('free');
    await f.accounts.restore('codex');
    assert.equal(f.accounts.isUnavailable('codex'), true);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('Antigravity is checked through its language server: a tier that unlocks no model is flagged', async () => {
  const status = (tier, allowed) => ({ userStatus: { planStatus: { planInfo: { teamsTier: tier } }, cascadeModelConfigData: { clientModelConfigs: allowed.map(allowedTiers => ({ allowedTiers })) } } });
  let answer = status('TEAMS_TIER_PRO', [['TEAMS_TIER_PRO', 'TEAMS_TIER_TEAMS'], ['TEAMS_TIER_TEAMS']]);
  const f = fixture({ enabled: ['gemini'] });
  f.paths.gemini = 'C:/agy/agy.exe';
  f.accounts.languageServer = async (rpc) => (rpc === 'GetUserStatus' ? answer : null);
  await f.accounts.check();
  assert.equal(f.accounts.isUnavailable('gemini'), false, 'one allowed model is enough');
  answer = status('TEAMS_TIER_FREE', [['TEAMS_TIER_PRO'], ['TEAMS_TIER_TEAMS']]);
  await f.accounts.check();
  assert.equal(f.accounts.unavailable.gemini.kind, 'plan');
  answer = null;
  await f.accounts.check();
  assert.equal(f.accounts.isUnavailable('gemini'), true);
  answer = status('TEAMS_TIER_PRO', [['TEAMS_TIER_PRO']]);
  await f.accounts.check();
  assert.equal(f.accounts.isUnavailable('gemini'), false, 'clears itself');
});

test('an added CLI that fails its status check carries the exit code and a one-click fix for the usage ring', async () => {
  const f = fixture({ enabled: ['claude', 'codex', 'gemini'], completed: true });
  f.paths.gemini = null;
  f.accounts.run = async file => (file.includes('claude') ? { ok: true, code: 0, stdout: '{"loggedIn":true}' } : { ok: false, code: 1, stdout: '', stderr: 'private error detail' });
  await f.accounts.check();
  const { providers } = f.accounts.snapshot();
  assert.equal(providers.claude.fault, null, 'a working CLI has no fault');
  assert.deepEqual(providers.codex.fault, { kind: 'signin', expired: false, code: 1, title: 'Not signed in', detail: 'Codex has no signed-in account. Sign in with your browser and it works again.', action: 'fixCli', label: 'Sign in', steps: ['Press the button to open your browser and sign in.'] });
  assert.deepEqual([providers.gemini.fault.title, providers.gemini.fault.code, providers.gemini.fault.label], ['Not installed', null, 'Install & sign in']);
  assert.equal(JSON.stringify(f.messages).includes('private error detail'), false);

  f.accounts.run = async () => ({ ok: false, code: 1, stdout: '', stderr: CRASH });
  await f.accounts.check();
  const broken = f.accounts.snapshot().providers.codex.fault;
  assert.deepEqual([broken.title, broken.code, broken.label], ['Cannot start', 1, 'Repair & sign in']);
  assert.match(broken.detail, /Missing optional dependency @openai\/codex-win32-x64/);

  await f.accounts.markUnavailable('claude', { kind: 'plan', reason: 'Plan ended.', detail: 'Renew it.' });
  assert.deepEqual(f.accounts.snapshot().providers.claude.fault, { kind: 'plan', code: null, title: 'Plan ended.', detail: 'Renew it.', action: 'restoreCli', label: 'Try again', steps: ['Fix the plan or subscription, then press the button.'] });
  await f.accounts.remove('codex');
  assert.equal(f.accounts.snapshot().providers.codex.fault, null, 'a removed CLI shows no ring at all');
});
test('VS Code\'s copilot shim without the real CLI is "not installed", and sign-in runs in a terminal', async () => {
  const copilot = require('../lib/providers/copilot.ts');
  const shim = { ok: false, code: 127, stdout: '', stderr: 'GitHub Copilot CLI was not found. Run copilot in a terminal to install it, or see https://docs.github.com' };
  const acpInit = JSON.stringify({
    jsonrpc: '2.0', id: 1,
    result: { authMethods: [{ id: 'copilot-login', description: 'Run `copilot login` in the terminal' }] },
  });
  const signedIn = {
    ok: true, code: 0,
    stdout: `${acpInit}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { sessionId: '11111111-1111-1111-1111-111111111111', models: { availableModels: [{ modelId: 'gpt-5', name: 'GPT-5' }] } } })}\n`,
    stderr: '',
  };
  const signedOut = {
    ok: true, code: 0,
    stdout: `${acpInit}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { sessionId: '22222222-2222-2222-2222-222222222222', modes: { availableModes: [] } } })}\n`,
    stderr: '',
  };
  assert.equal(copilot.authStatus.interpret(shim), 'missing');
  assert.equal(copilot.authStatus.interpret(signedIn), 'connected');
  assert.equal(copilot.authStatus.interpret(signedOut), 'signin');
  const terminals = []; let reply = shim; const seen = [];
  const accounts = new CliAccounts({
    languageServer: async () => null, store: { get: () => ({ enabled: ['copilot'], completed: true }), set: async () => {} }, cwd: '/work',
    vscode: { window: { terminals, createTerminal(options) { const t = { options, show() {}, dispose() {} }; terminals.push(t); return t; } } },
    find: () => ({ path: '/usr/bin/copilot' }), reset() {}, broadcast() {},
    run: async (_file, args, timeout, _onLine, input) => { seen.push({ args, timeout, input }); return reply; },
    spec: (agent, file) => ({ shellPath: file, shellArgs: ['login'] }),
  });
  try {
    await accounts.check();
    assert.deepEqual(seen[0].args, ['--acp']);
    assert.ok(seen[0].input.includes('"session/new"'), 'auth check sends the ACP session/new probe on stdin');
    const fault = accounts.fault('copilot');
    assert.equal(fault.kind, 'missing');
    assert.equal(fault.code, null, 'the shim\'s 127 is not shown as a sign-in error code');
    assert.equal(accounts.snapshot().providers.copilot.installed, false);
    await accounts.fix('copilot');
    assert.deepEqual(terminals.map(t => t.options.shellArgs), [['login']], 'the shim is run in a terminal, where it offers to install');

    terminals.length = 0; accounts.terminals.clear(); reply = signedOut;
    await accounts.check();
    assert.equal(accounts.fault('copilot').kind, 'signin');
    assert.equal(accounts.fault('copilot').action, 'fixCli');
    const result = await accounts.fix('copilot');
    assert.equal(result.ok, false);
    assert.equal(terminals.length, 1, 'opens `copilot login` in a terminal');
    reply = signedIn;
    accounts.terminalClosed(terminals[0]);
    await accounts.pendingCheck;
    assert.equal(accounts.fault('copilot'), null, 'signing in clears the fault');
  } finally {
    accounts.dispose();
  }
});

// ---- a machine too busy to answer is not a signed-out CLI (2026-11-25: every ring went red in one swap-thrashing check) ----
function busyFixture(answers) {
  const queue = [...answers];
  const accounts = new CliAccounts({
    languageServer: async () => null, home: require('node:path').join(require('node:os').tmpdir(), 'clanker-no-home'), recheckMs: [20, 40],
    store: { get: () => ({ enabled: ['claude', 'codex'], completed: true }), set: async () => {} },
    vscode: { window: { terminals: [], createTerminal: () => ({ show() {}, dispose() {} }) } },
    find: (agent) => ({ path: `C:/bin/${agent}.exe` }), reset() {}, broadcast() {},
    run: async () => queue.length > 1 ? queue.shift() : queue[0],
  });
  return accounts;
}
const OK = { ok: true, code: 0, stdout: '{"loggedIn":true}' };
const TIMED_OUT = { ok: false, code: null, stdout: '', stderr: 'Command failed: claude auth status', timedOut: true, signal: 'SIGTERM' };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('a status check that timed out leaves no red ring and asks again; the real answer then stands', async () => {
  const accounts = busyFixture([TIMED_OUT, TIMED_OUT, OK]);
  await accounts.check();
  assert.equal(accounts.fault('claude'), null, 'not "Not signed in": nobody got to answer');
  assert.equal(accounts.fault('codex'), null);
  assert.match(accounts.notes.claude, /too busy/);
  assert.ok(accounts.recheckTimer, 'a recheck is scheduled');
  await wait(120);
  assert.equal(accounts.auth.claude, 'connected', 'the recheck got a real answer');
  assert.equal(accounts.recheckTimer, null);
  assert.equal(accounts.recheckCount, 0, 'and the schedule starts over');
  accounts.dispose();
});

test('Antigravity only shows Sign in when the model-list check reports a login failure', async t => {
  const f = fixture({ enabled: ['gemini'] });
  t.after(() => f.accounts.dispose());
  f.paths.gemini = '/usr/bin/agy';
  const probeError = { ok: false, code: 1, stderr: 'Error loading models: service unavailable' };
  let result = probeError;
  f.accounts.run = async () => result;

  assert.equal(await f.accounts.verify('gemini'), 'unknown');
  assert.equal(f.accounts.fault('gemini'), null);
  assert.ok(f.accounts.recheckTimer, 'pre-send status checks arrange a retry too');
  result = { ok: true, code: 0, stdout: 'gemini-flash\tGemini Flash' };
  assert.equal(await f.accounts.verify('gemini'), 'ready');
  result = probeError;
  assert.equal(await f.accounts.verify('gemini'), 'unknown');
  assert.equal(f.accounts.auth.gemini, 'ready', 'the last known sign-in stays visible');
  assert.equal(f.accounts.fault('gemini'), null);

  result = { ok: false, code: 1, stderr: 'Error: Please sign in to view available models. Launch the CLI without arguments to sign in.' };
  assert.equal(await f.accounts.verify('gemini'), 'signin');
  assert.equal(f.accounts.fault('gemini').action, 'fixCli');
  result = probeError;
  assert.equal(await f.accounts.verify('gemini'), 'unknown');
  assert.equal(f.accounts.fault('gemini').kind, 'signin', 'a failed check cannot clear a known sign-out');
});

test('a CLI that was fine stays fine through a busy check, and a signed-out one stays signed out', async () => {
  const accounts = busyFixture([OK]);
  await accounts.check();
  assert.equal(accounts.auth.claude, 'connected');
  const run = accounts.run; accounts.run = async () => TIMED_OUT;
  await accounts.check();
  assert.equal(accounts.auth.claude, 'connected', 'one starved check does not undo a known sign-in');
  assert.equal(accounts.fault('claude'), null);
  accounts.run = async () => ({ ok: false, code: 1, stdout: '', stderr: 'Not logged in' });
  clearTimeout(accounts.recheckTimer); accounts.recheckTimer = null;
  await accounts.check();
  assert.equal(accounts.fault('claude')?.kind, 'signin', 'a real "not logged in" still shows');
  accounts.run = run;
  accounts.dispose();
});

test('killed or out of memory to start counts as busy; a CLI that is not there does not', async () => {
  for (const answer of [{ ok: false, code: null, stderr: 'spawn ENOMEM', spawnError: 'ENOMEM' }, { ok: false, code: null, stderr: 'killed', signal: 'SIGKILL' }]) {
    const accounts = busyFixture([answer]);
    await accounts.check();
    assert.equal(accounts.fault('claude'), null);
    assert.ok(accounts.inconclusive.has('claude'));
    accounts.dispose();
  }
});

test('the wait between rechecks grows and holds at the last one', () => {
  const accounts = busyFixture([OK]);
  accounts.recheckMs = [1, 2, 3];
  const waits = [];
  const real = global.setTimeout;
  global.setTimeout = (fn, ms) => { waits.push(ms); return { unref() {} }; };
  try { for (let i = 0; i < 5; i++) { accounts.recheckTimer = null; accounts.scheduleRecheck(); } } finally { global.setTimeout = real; }
  assert.deepEqual(waits, [1, 2, 3, 3, 3]);
  accounts.dispose();
});

test('Antigravity signs in without a terminal: the link comes up, Settings shows the code field, the pasted code goes to agy acp --login', async () => {
  const f = fixture({ enabled: ['gemini'] });
  f.paths.gemini = '/home/me/.local/bin/agy';
  let signedIn = false, shown = 0, signed = 0, faultAtSignedIn = 'unset', finish;
  const calls = [], codes = [];
  f.accounts.run = async () => (signedIn ? { ok: true, stdout: 'gemini-flash\tGemini Flash' } : { ok: false, stdout: '', stderr: 'Please sign in to view available models.' });
  f.accounts.onLoginShown = () => { shown++; };
  f.accounts.onSignedIn = () => { signed++; faultAtSignedIn = f.accounts.fault('gemini'); };
  f.accounts.loginWithCode = async (options) => {
    calls.push(options);
    const code = await options.askCode('https://accounts.google.com/o/oauth2/auth?x=1');
    codes.push(code);
    return new Promise((resolve) => { finish = () => { signedIn = code === '4/0Acode'; resolve({ ok: signedIn }); }; });
  };
  await f.accounts.check();
  await f.accounts.connect('gemini', { force: true }); // returns once the link is up: an account switch never waits on you
  assert.deepEqual(calls[0].args, ['acp', '--login']);
  assert.equal(calls[0].openUrl, undefined, 'agy opens the page itself; Clanker does not open it a second time');
  assert.equal(shown, 1, 'the code field is brought up');
  let snap = f.accounts.snapshot().providers.gemini;
  assert.deepEqual(snap.login, { stage: 'waiting', url: 'https://accounts.google.com/o/oauth2/auth?x=1', error: '' });
  assert.equal(snap.settingUp, true);
  await f.accounts.connect('gemini', { force: true });
  assert.equal(calls.length, 1, 'pressing Sign in again shows the same field instead of a second sign-in');
  assert.equal(shown, 2);
  assert.equal(f.accounts.submitLoginCode('gemini', '  4/0Acode '), true);
  assert.equal(f.accounts.snapshot().providers.gemini.login.stage, 'verifying');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(codes, ['4/0Acode']);
  finish();
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  snap = f.accounts.snapshot().providers.gemini;
  assert.equal(snap.login, null);
  assert.equal(snap.usagePending, true, 'the ring spins until the first usage reading');
  assert.equal(typeof f.accounts.usagePending.get('gemini'), 'number');
  assert.equal(signed, 1, 'usage is fetched right away');
  assert.equal(faultAtSignedIn, null, 'fault clears immediately on sign-in, before verify finishes');
  assert.equal(f.accounts.fault('gemini'), null);
  assert.equal(f.terminals.length, 0, 'no setup terminal');
  f.accounts.usageArrived('gemini');
  assert.equal(f.accounts.snapshot().providers.gemini.usagePending, false);
  let ran = 0;
  f.accounts.run = async () => { ran++; return { ok: false, stdout: '', stderr: '' }; };
  await f.accounts.accountChanged('gemini', { signedOut: true });
  assert.equal(ran, 0, 'a brand-new account skips the multi-CLI check');
  assert.equal(f.accounts.auth.gemini, 'signin');
  f.accounts.dispose();
});

test('a rejected code stays on the card with Try again; Cancel, a switch of account, or "ask before opening" declined end it quietly', async () => {
  const f = fixture({ enabled: ['gemini'] });
  f.paths.gemini = '/home/me/.local/bin/agy';
  f.accounts.run = async () => ({ ok: false, stdout: '', stderr: 'Please sign in to view available models.' });
  await f.accounts.check();
  f.accounts.loginWithCode = async ({ askCode }) => { await askCode('https://accounts.google.com/x'); return { ok: false, error: 'couldn\'t log in: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."' }; };
  await f.accounts.connect('gemini', { force: true });
  f.accounts.submitLoginCode('gemini', 'bad');
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  const failed = f.accounts.snapshot().providers.gemini.login;
  assert.equal(failed.stage, 'failed');
  assert.match(failed.error, /Malformed auth code/);
  assert.equal(f.accounts.snapshot().providers.gemini.settingUp, false);
  let ended = null;
  f.accounts.loginWithCode = async ({ askCode }) => { const code = await askCode('https://accounts.google.com/y'); ended = code; return { ok: false, cancelled: true }; };
  await f.accounts.connect('gemini', { force: true });
  assert.equal(f.accounts.snapshot().providers.gemini.login.stage, 'waiting');
  f.accounts.cancelLogin('gemini');
  await new Promise((r) => setImmediate(r));
  assert.equal(ended, '', 'the CLI is told to stop');
  assert.equal(f.accounts.snapshot().providers.gemini.login, null);
  await f.accounts.connect('gemini', { force: true });
  await f.accounts.accountChanged('gemini');
  assert.equal(f.accounts.snapshot().providers.gemini.login, null, 'a sign-in belongs to the account that was active');
  let started = 0;
  f.accounts.confirmOpen = async () => false;
  f.accounts.loginWithCode = async () => { started++; return { ok: true }; };
  await f.accounts.connect('gemini', { force: true });
  assert.equal(started, 0, 'declined: agy is not started, so no page opens');
  assert.equal(f.terminals.length, 0);
});

test('paste login: reads the link, writes the code, reports agy\'s own failure line, and falls back when no link appears', async (t) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { pasteLogin } = require('../lib/paste-login.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-paste-login-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = path.join(dir, 'fake-agy.js');
  fs.writeFileSync(cli, `const mode = process.argv[2];
if (mode === 'nolink') { console.log('flag provided but not defined: -login'); process.exit(2); }
console.log('Open this link in a browser to log in with Google:\\n\\n  https://accounts.google.com/o/oauth2/auth?client_id=x&state=y\\n');
console.log('Then paste the authorization code, or the full URL of the page you land on, and press Enter:');
process.stdin.once('data', (d) => { const code = String(d).trim(); if (code === 'good') { console.log('Logged in.'); process.exit(0); } console.log('couldn\\'t log in: token exchange failed: oauth2: "invalid_grant" "Malformed auth code."'); process.exit(1); });`);
  const run = (mode, code) => { const opened = []; return pasteLogin({ file: process.execPath, args: [cli, mode], openUrl: (url) => opened.push(url), askCode: async (url) => { assert.equal(opened[0], url); return code; } }).then((result) => ({ result, opened })); };
  const good = await run('ok', 'good');
  assert.deepEqual(good.result, { ok: true });
  assert.equal(good.opened[0], 'https://accounts.google.com/o/oauth2/auth?client_id=x&state=y');
  const bad = await run('ok', 'nope');
  assert.equal(bad.result.ok, false);
  assert.match(bad.result.error, /^couldn't log in: .*Malformed auth code/);
  assert.deepEqual((await run('ok', '')).result, { ok: false, cancelled: true });
  const old = await run('nolink', 'good');
  assert.equal(old.result.noLink, true);
  assert.equal(old.opened.length, 0);
});

test('sign out runs the CLI sign-out command, or deletes a file token, or types /logout in a terminal', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const f = fixture({ enabled: ['codex', 'gemini'], completed: true });
  let codexIn = true;
  f.accounts.run = async (file, args) => {
    f.checks.push({ file, args });
    if (args[0] === 'logout') codexIn = false;
    if (file.includes('codex')) return { ok: codexIn, stdout: '' };
    return { ok: true, stdout: 'gemini-flash\tGemini Flash' }; // the keyring sign-in a file cannot clear
  };
  assert.deepEqual(await f.accounts.signOut('codex'), { ok: true });
  assert.deepEqual(f.checks.map((c) => c.args), [['logout'], ['login', 'status']]);
  assert.equal(f.accounts.auth.codex, 'signin');

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-signout-'));
  const token = path.join(home, '.gemini/antigravity-cli/antigravity-oauth-token');
  fs.mkdirSync(path.dirname(token), { recursive: true });
  fs.writeFileSync(token, '{}');
  f.accounts.home = home; f.paths.gemini = 'C:/agy/agy.exe';
  const sent = [];
  f.accounts.vscode.window.createTerminal = (options) => { const t = { options, sendText: (...a) => sent.push(a), show() {}, dispose() {} }; f.terminals.push(t); return t; };
  assert.deepEqual(await f.accounts.signOut('gemini'), { ok: false });
  assert.equal(fs.existsSync(token), false);
  const terminal = f.accounts.terminals.get('gemini');
  assert.match(terminal.options.name, /sign-out/);
  assert.deepEqual(terminal.options.shellArgs, []);
  f.accounts.dispose();
  fs.rmSync(home, { recursive: true, force: true });
});

test('signing into a non-active account runs in its isolated profile without switching or touching active auth', async (t) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { GeminiAccounts } = require('../lib/gemini-accounts.ts');
  const { CodexAccounts } = require('../lib/provider-accounts.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-bg-signin-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const geminiProfiles = new GeminiAccounts({ store: { get: () => null, set: async () => {} }, root: path.join(dir, 'gemini'), home });
  const altGemini = await geminiProfiles.add('Alt');
  await geminiProfiles.use('default');

  const codexProfiles = new CodexAccounts({ store: { get: () => null, set: async () => {} }, root: path.join(dir, 'codex'), home });
  const altCodex = await codexProfiles.add('Work');
  await codexProfiles.use('default');

  const f = fixture({ enabled: ['gemini', 'codex'], completed: true });
  f.paths.gemini = '/usr/local/bin/agy';
  f.accounts.profiles = { gemini: geminiProfiles, codex: codexProfiles };
  f.accounts.auth = { gemini: 'ready', codex: 'connected' };

  const signedInEvents = [];
  f.accounts.onSignedIn = (agent, accountId, opts) => signedInEvents.push({ agent, accountId, opts });

  let capturedEnv = null;
  f.accounts.loginWithCode = async ({ env, askCode }) => {
    capturedEnv = env;
    const code = await askCode('https://accounts.google.com/o/oauth2/auth?bg=1');
    return { ok: code === 'ok-code' };
  };
  await f.accounts.connect('gemini', { force: true, accountId: altGemini });
  assert.equal(geminiProfiles.active, 'default', 'active Antigravity account stays default');
  assert.equal(f.accounts.auth.gemini, 'ready', 'active auth stays ready');
  assert.equal(f.checks.length, 0, 'active auth is not re-probed when already ready');
  assert.equal(capturedEnv.HOME, geminiProfiles.homeOf(altGemini), 'paste login uses target account HOME');
  assert.equal(capturedEnv.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1');
  const snap = f.accounts.snapshot().providers.gemini;
  assert.deepEqual(snap.login, {
    stage: 'waiting',
    url: 'https://accounts.google.com/o/oauth2/auth?bg=1',
    error: '',
    accountId: altGemini,
    accountLabel: 'Alt',
    background: true,
  });
  assert.equal(f.accounts.submitLoginCode('gemini', 'ok-code'), true);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(f.accounts.snapshot().providers.gemini.login, null);
  assert.equal(f.accounts.auth.gemini, 'ready');
  assert.equal(f.checks.length, 0, 'completing background login does not trigger active check');
  assert.deepEqual(signedInEvents, [{ agent: 'gemini', accountId: altGemini, opts: { background: true } }]);

  await f.accounts.connect('codex', { force: true, accountId: altCodex });
  assert.equal(codexProfiles.active, 'default', 'active Codex account stays default');
  assert.equal(f.accounts.auth.codex, 'connected');
  const term = f.accounts.terminals.get('codex');
  assert.ok(term, 'opens setup terminal for Codex background account');
  assert.match(term.options.name, /\(Work\)/);
  assert.equal(term.options.env.CODEX_HOME, codexProfiles.dirOf(altCodex));
  f.accounts.terminalClosed(term);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(f.accounts.auth.codex, 'connected', 'closing background terminal leaves active auth untouched');
  assert.equal(f.checks.length, 0, 'closing background terminal does not run active check');
  assert.deepEqual(signedInEvents[1], { agent: 'codex', accountId: altCodex, opts: { background: true } });

  const altToken = path.join(geminiProfiles.homeOf(altGemini), '.gemini/antigravity-cli/antigravity-oauth-token');
  fs.mkdirSync(path.dirname(altToken), { recursive: true });
  fs.writeFileSync(altToken, '{"id_token_email":"dup@example.com"}');
  assert.deepEqual(await f.accounts.signOut('gemini', { accountId: altGemini }), { ok: true });
  assert.equal(fs.existsSync(altToken), false, 'removes only the target background account token');
  assert.equal(f.accounts.auth.gemini, 'ready', 'active account remains signed in');
  f.accounts.dispose();
});
