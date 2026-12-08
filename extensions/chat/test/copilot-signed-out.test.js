'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { StreamEngine } = require('../lib/stream-engine.js');
const { accessFailure } = require('../lib/provider-access.js');
const copilot = require('../lib/providers/copilot.js');
const { CliAccounts } = require('../lib/cli-accounts.js');
const { AuthGate } = require('../lib/auth-gate.js');

// Recorded from copilot 1.0.121 with no sign-in: stdout is only a result line (exitCode 1); the reason is on stderr.
const STDOUT = fs.readFileSync(path.join(__dirname, 'fixtures/providers/copilot/1.0.121/signed-out.jsonl'), 'utf8');
const STDERR = [
  'Error: No authentication information found.',
  '',
  'Copilot can be authenticated with GitHub using an OAuth Token or a Fine-Grained Personal Access Token.',
  '',
  'To authenticate, you can use any of the following methods:',
  "  • Start 'copilot' and run the '/login' command",
  '  • Set the COPILOT_GITHUB_TOKEN, GH_TOKEN, or GITHUB_TOKEN environment variable',
  "  • Run 'gh auth login' to authenticate with the GitHub CLI",
  '',
].join('\n');

const ACP_INIT = JSON.stringify({
  jsonrpc: '2.0', id: 1,
  result: { authMethods: [{ id: 'copilot-login', description: 'Run `copilot login` in the terminal' }] },
});

test('a signed-out Copilot turn reports the sign-in failure instead of a blank reply', async () => {
  const engine = new StreamEngine({ cwd: process.cwd() });
  const script = `process.stdout.write(${JSON.stringify(STDOUT)}); process.stderr.write(${JSON.stringify(STDERR)}); process.exitCode = 1;`;
  engine.commandFor = () => ({ command: process.execPath, args: ['-e', script], input: '' });
  const events = [];
  const done = new Promise((resolve) => engine.on('event', (event) => {
    events.push(event);
    if (event.type === 'turn_complete') resolve();
  }));
  engine.start({ agent: 'copilot', prompt: 'Reply with five words.' });
  await done;
  const reply = events.filter((e) => e.type === 'delta').map((e) => e.text).join('');
  assert.equal(reply, 'GitHub Copilot error: Not signed in. No authentication information found.');
  assert.equal(accessFailure(reply)?.kind, 'auth', 'the chat holds the turn and asks to sign in');
  assert.equal(events.filter((e) => e.type === 'turn_complete').length, 1);
});

test('Copilot ACP sign-in check distinguishes signed-in, signed-out, offline, broken, and cleans up its probe session', () => {
  const copilotHome = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-auth-probe-'));
  try {
    const sid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const sessionDir = path.join(copilotHome, 'session-state', sid);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, 'workspace.yaml'), 'client_name: github/acp\n');

    // Signed-in: id=2 includes `models`, even though id=1 authMethods mentions `copilot login`.
    const okOut = `${ACP_INIT}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { sessionId: sid, models: { availableModels: [{ modelId: 'gpt-5', name: 'GPT-5' }] } } })}\n`;
    assert.equal(copilot.authStatus.interpret({ ok: true, code: 0, stdout: okOut, stderr: '' }, { env: { COPILOT_HOME: copilotHome } }), 'connected');
    assert.equal(fs.existsSync(sessionDir), false, 'empty ACP probe session folder is removed');

    // Signed-out / invalid token: id=2 succeeds without `models`.
    const noAuthOut = `${ACP_INIT}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { sessionId: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee', modes: {} } })}\n`;
    assert.equal(copilot.authStatus.interpret({ ok: true, code: 0, stdout: noAuthOut, stderr: '' }, { env: { COPILOT_HOME: copilotHome } }), 'signin');

    // Explicit ACP auth error (-32000 or 401).
    const rpcAuthErr = `${ACP_INIT}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'Authentication required' } })}\n`;
    assert.equal(copilot.authStatus.interpret({ ok: true, code: 0, stdout: rpcAuthErr, stderr: '' }), 'signin');

    // Offline / connection refused: must report unknown so Clanker does not falsely mark the user signed out.
    const offlineErr = `${ACP_INIT}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32603, message: 'error sending request: Connection refused [ECONNREFUSED]', data: { category: 'connection', status: null } } })}\n`;
    assert.equal(copilot.authStatus.interpret({ ok: true, code: 0, stdout: offlineErr, stderr: '' }), 'unknown');

    // Only id=1 answered with no id=2 (e.g. interrupted): unknown, not false signin from authMethods text.
    assert.equal(copilot.authStatus.interpret({ ok: true, code: 0, stdout: `${ACP_INIT}\n`, stderr: '' }), 'unknown');

    // Broken binary / missing shim.
    assert.equal(copilot.authStatus.interpret({ ok: false, code: 1, stdout: '', stderr: 'Cannot find module something' }), 'broken');
    assert.equal(copilot.authStatus.interpret({ ok: false, code: 127, stdout: '', stderr: 'GitHub Copilot CLI was not found.' }), 'missing');
  } finally {
    fs.rmSync(copilotHome, { recursive: true, force: true });
  }
});

test('AuthGate blocks a signed-out Copilot send before starting a turn and clears once signed in', async () => {
  let reply = {
    ok: true, code: 0,
    stdout: `${ACP_INIT}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { sessionId: 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee', modes: {} } })}\n`,
    stderr: '',
  };
  const accounts = new CliAccounts({
    languageServer: async () => null,
    store: { get: () => ({ enabled: ['copilot'], completed: true }), set: async () => {} },
    vscode: { window: { terminals: [], createTerminal: () => ({ show() {}, dispose() {} }) } },
    find: () => ({ path: '/usr/local/bin/copilot' }), reset() {}, broadcast() {},
    run: async () => reply,
    spec: (_agent, file) => ({ shellPath: file, shellArgs: ['login'] }),
  });
  const gate = new AuthGate({ accounts, pollMs: 60_000 });
  try {
    const blocked = await gate.check('copilot');
    assert.ok(blocked, 'pre-send gate blocks when Copilot ACP probe reports signed out');
    assert.equal(blocked.kind, 'signin');

    reply = {
      ok: true, code: 0,
      stdout: `${ACP_INIT}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { sessionId: 'dddddddd-bbbb-4ccc-8ddd-eeeeeeeeeeee', models: { availableModels: [{ modelId: 'gpt-5', name: 'GPT-5' }] } } })}\n`,
      stderr: '',
    };
    await gate.recheck('copilot');
    assert.equal(await gate.check('copilot'), null, 'gate clears once Copilot ACP probe returns models');
  } finally {
    gate.dispose();
    accounts.dispose();
  }
});
