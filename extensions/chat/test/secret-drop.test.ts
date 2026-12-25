'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const secretDrop = require('../lib/secret-drop.ts');
const { handleSecretDropMessage, handleSecretCtlOp } = require('../lib/secret-drop-host.ts');
const { renderSecretDrop } = require('../lib/secret-drop-panel.ts');
const clankerSecret = require('../lib/clanker-secret.ts');
const { CtlSocketServer } = require('../lib/ctl-socket.ts');
const reactionMcp = require('../lib/reaction-mcp.ts');

function makeMemorySecrets() {
  const map = new Map();
  return {
    map,
    async get(key) { return map.get(key); },
    async store(key, value) { map.set(key, String(value)); },
    async delete(key) { map.delete(key); },
  };
}

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-secret-drop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

test('validateSecretName enforces uppercase env var regex and rejects dangerous reserved names', () => {
  for (const good of ['WINDOWS_VM_PW', 'STRIPE_TEST_KEY', 'A1', 'MY_APP_2_TOKEN']) {
    const res = secretDrop.validateSecretName(good);
    assert.equal(res.ok, true, `expected ${good} to be valid`);
    assert.equal(res.name, good);
  }

  for (const bad of ['', 'A', 'lowercase', 'Bad_Name', '1_LEADING_DIGIT', 'HAS-DASH', 'HAS SPACE', 'A'.repeat(65)]) {
    const res = secretDrop.validateSecretName(bad);
    assert.equal(res.ok, false, `expected ${bad} to be rejected`);
  }

  for (const reserved of [
    'PATH', 'HOME', 'LD_PRELOAD', 'LD_LIBRARY_PATH',
    'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH',
    'NODE_OPTIONS', 'PYTHONPATH', 'IFS', 'SHELL', 'USER', 'COMSPEC', 'PATHEXT',
  ]) {
    const res = secretDrop.validateSecretName(reserved);
    assert.equal(res.ok, false, `expected reserved env var ${reserved} to be rejected`);
    assert.match(res.error, /reserved/i);
  }
});

test('setSecret stores value only in SecretStorage and writes 0o600 metadata with zero secret values', async (t) => {
  const dir = makeTempDir(t);
  const secrets = makeMemorySecrets();
  const canary = 'SuperSecret!VM/Pass+Word=2026';

  const meta = await secretDrop.setSecret({
    secrets,
    sessionDir: dir,
    name: 'WINDOWS_VM_PW',
    value: canary,
    description: 'Local test VM login',
  });

  assert.equal(meta.name, 'WINDOWS_VM_PW');
  assert.equal(meta.description, 'Local test VM login');
  assert.equal(meta.useCount, 0);
  assert.equal(Object.hasOwn(meta, 'value'), false);

  // Value is in SecretStorage under namespaced key
  assert.equal(secrets.map.get('clanker.secretDrop.v1.WINDOWS_VM_PW'), canary);

  // Metadata JSON on disk has zero secret value and 0o600 permissions on POSIX
  const metaPath = secretDrop.metaFilePath({ sessionDir: dir });
  const rawDisk = fs.readFileSync(metaPath, 'utf8');
  assert.equal(rawDisk.includes(canary), false, 'secret value must never appear in metadata JSON');
  assert.equal(rawDisk.includes('WINDOWS_VM_PW'), true);
  if (process.platform !== 'win32') {
    const mode = fs.statSync(metaPath).mode & 0o777;
    assert.equal(mode, 0o600, `expected 0o600 mode, got ${mode.toString(8)}`);
  }

  const list = secretDrop.listSecrets({ sessionDir: dir });
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'WINDOWS_VM_PW');
  assert.equal(JSON.stringify(list).includes(canary), false);
});

test('runWithSecret enforces per-use approval, injects env only into child, and scrubs raw + encoded variants + generic secrets', async (t) => {
  const dir = makeTempDir(t);
  const secrets = makeMemorySecrets();
  const canary = '  Top$ecret/Key With+Spaces=42!  ';
  const trimmed = canary.trim();
  const b64 = Buffer.from(trimmed, 'utf8').toString('base64');
  const urlEnc = encodeURIComponent(trimmed);
  const urlPlus = urlEnc.replace(/%20/g, '+');

  await secretDrop.setSecret({
    secrets,
    sessionDir: dir,
    name: 'STRIPE_TEST_KEY',
    value: canary,
    description: 'Stripe sandbox key',
  });

  const auditEvents = [];

  // 1. Denied run never spawns child and logs 'denied'
  let spawnedOnDeny = false;
  const denied = await secretDrop.runWithSecret({
    secrets,
    sessionDir: dir,
    name: 'STRIPE_TEST_KEY',
    argv: [process.execPath, '-e', 'console.log("should-not-run")'],
    cwd: dir,
    chatId: 'chat-1',
    approve: async (req) => {
      assert.equal(req.name, 'STRIPE_TEST_KEY');
      assert.match(req.command, /should-not-run/);
      return false;
    },
    spawnImpl: (...args) => {
      spawnedOnDeny = true;
      return require('node:child_process').spawn(...args);
    },
    onAudit: (entry) => auditEvents.push(entry),
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.outcome, 'denied');
  assert.equal(denied.exitCode, 126);
  assert.equal(spawnedOnDeny, false, 'denied run must never spawn a child process');
  assert.equal(auditEvents.length, 1);
  assert.equal(auditEvents[0].outcome, 'denied');

  // 2. Approved run injects env[NAME] into child only and scrubs stdout + stderr thoroughly
  const childScript = `
    const v = process.env.STRIPE_TEST_KEY || '';
    const t = v.trim();
    const b64 = Buffer.from(t, 'utf8').toString('base64');
    const url = encodeURIComponent(t);
    const plus = url.replace(/%20/g, '+');
    process.stdout.write('ok=' + (v.length > 0) + '\\n');
    process.stdout.write('raw=' + v + '\\n');
    process.stdout.write('trimmed=' + t + '\\n');
    process.stdout.write('b64=' + b64 + '\\n');
    process.stdout.write('url=' + url + '\\n');
    process.stdout.write('plus=' + plus + '\\n');
    process.stdout.write('other=sk-ant-api03-abcdefghijklmnopqrstuvwx123456\\n');
    process.stderr.write('err_raw=' + t + ' err_b64=' + b64 + '\\n');
  `;

  const approved = await secretDrop.runWithSecret({
    secrets,
    sessionDir: dir,
    name: 'STRIPE_TEST_KEY',
    argv: [process.execPath, '-e', childScript],
    cwd: dir,
    chatId: 'chat-1',
    approve: async () => true,
    onAudit: (entry) => auditEvents.push(entry),
  });

  assert.equal(approved.ok, true);
  assert.equal(approved.outcome, 'approved');
  assert.equal(approved.exitCode, 0);
  assert.equal(process.env.STRIPE_TEST_KEY, undefined, 'parent process.env must never be mutated');

  assert.match(approved.stdout, /ok=true/);
  assert.equal(approved.stdout.includes(canary), false, 'raw secret must be scrubbed from stdout');
  assert.equal(approved.stdout.includes(trimmed), false, 'trimmed secret must be scrubbed from stdout');
  assert.equal(approved.stdout.includes(b64), false, 'base64 secret must be scrubbed from stdout');
  assert.equal(approved.stdout.includes(urlEnc), false, 'URL-encoded secret must be scrubbed from stdout');
  assert.equal(approved.stdout.includes(urlPlus), false, 'plus URL-encoded secret must be scrubbed from stdout');
  assert.equal(approved.stdout.includes('sk-ant-api03-abcdefghijklmnopqrstuvwx123456'), false, 'share-redact patterns must also be scrubbed');
  assert.match(approved.stdout, /raw=\[REDACTED:STRIPE_TEST_KEY\]/);
  assert.match(approved.stdout, /b64=\[REDACTED:STRIPE_TEST_KEY\]/);
  assert.match(approved.stdout, /url=\[REDACTED:STRIPE_TEST_KEY\]/);

  assert.equal(approved.stderr.includes(trimmed), false, 'trimmed secret must be scrubbed from stderr');
  assert.equal(approved.stderr.includes(b64), false, 'base64 secret must be scrubbed from stderr');
  assert.match(approved.stderr, /err_raw=\[REDACTED:STRIPE_TEST_KEY\]/);

  // Metadata updated with useCount + lastUsedAt, zero secret value on disk
  const list = secretDrop.listSecrets({ sessionDir: dir });
  assert.equal(list[0].useCount, 1);
  assert.ok(list[0].lastUsedAt > 0);
  const rawDisk = fs.readFileSync(secretDrop.metaFilePath({ sessionDir: dir }), 'utf8');
  assert.equal(rawDisk.includes(trimmed), false);
  assert.equal(rawDisk.includes(b64), false);

  const audit = secretDrop.getAuditLog({ sessionDir: dir });
  assert.equal(audit.length, 2);
  assert.equal(audit[0].outcome, 'denied');
  assert.equal(audit[1].outcome, 'approved');
  assert.equal(audit[1].exitCode, 0);
});

test('revokeSecret removes value from SecretStorage, deletes metadata, and blocks future runs', async (t) => {
  const dir = makeTempDir(t);
  const secrets = makeMemorySecrets();

  await secretDrop.setSecret({
    secrets,
    sessionDir: dir,
    name: 'DEPLOY_TOKEN',
    value: 'deploy-canary-987654',
  });

  const rev = await secretDrop.revokeSecret({ secrets, sessionDir: dir, name: 'DEPLOY_TOKEN' });
  assert.equal(rev.revoked, true);
  assert.equal(secrets.map.has('clanker.secretDrop.v1.DEPLOY_TOKEN'), false);
  assert.deepEqual(secretDrop.listSecrets({ sessionDir: dir }), []);

  let approveCalled = false;
  const runAfter = await secretDrop.runWithSecret({
    secrets,
    sessionDir: dir,
    name: 'DEPLOY_TOKEN',
    argv: [process.execPath, '-e', 'console.log(1)'],
    cwd: dir,
    approve: async () => { approveCalled = true; return true; },
  });
  assert.equal(runAfter.ok, false);
  assert.equal(runAfter.outcome, 'error');
  assert.equal(approveCalled, false, 'approval should not be prompted for a missing/revoked secret');

  const audit = secretDrop.getAuditLog({ sessionDir: dir });
  assert.equal(audit[0].outcome, 'revoked');
  assert.equal(audit[1].outcome, 'error');
});

test('renderSecretDrop enforces strict CSP nonce, password masking, and reserved-name guard', () => {
  const html = renderSecretDrop({ allowInsertRef: true, defaultInsertRef: true });
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /default-src 'none'/);
  assert.match(html, /type="password"/);
  assert.match(html, /LD_PRELOAD/);
  assert.match(html, /insertRef/);
});

test('clanker-secret CLI list & run work end-to-end over authenticated local IPC socket', async (t) => {
  const dir = makeTempDir(t);
  const secrets = makeMemorySecrets();
  const canary = 'vm-pass-canary-774411';

  await secretDrop.setSecret({
    secrets,
    sessionDir: dir,
    name: 'WINDOWS_VM_PW',
    value: canary,
    description: 'Windows VM admin',
  });

  let allowNext = true;
  const mockVscode = {
    workspace: { isTrusted: true },
    window: {
      showWarningMessage: async () => (allowNext ? 'Allow once' : undefined),
    },
  };

  const socketPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\clanker-secret-test-${process.pid}-${Date.now()}`
    : path.join(dir, 'ctl.sock');

  const server = new CtlSocketServer({
    socketPath,
    handler: async (op, params, ctx) => {
      if (op === 'secret.list' || op === 'secret.run') {
        return handleSecretCtlOp({
          op,
          params,
          ctx,
          vscode: mockVscode,
          secrets,
          sessionDir: dir,
          defaultCwd: dir,
        });
      }
      throw new Error(`Unexpected op ${op}`);
    },
  });
  await server.start();
  t.after(() => server.close());

  const turn = server.issueTurnToken({ chatId: 'chat-e2e', workspaceDir: dir });
  const env = { ...process.env, ...turn.env };

  // 1. clanker-secret list prints names only, zero values
  let out1 = '';
  let err1 = '';
  const code1 = await clankerSecret.runCli(['list'], {
    env,
    cwd: dir,
    stdout: { write: (s) => { out1 += s; } },
    stderr: { write: (s) => { err1 += s; } },
  });
  assert.equal(code1, 0);
  assert.equal(err1, '');
  assert.match(out1, /WINDOWS_VM_PW/);
  assert.equal(out1.includes(canary), false);

  // 2. clanker-secret run approved: injects value, scrubs output, preserves exit code
  allowNext = true;
  let out2 = '';
  let err2 = '';
  const code2 = await clankerSecret.runCli(
    ['run', 'WINDOWS_VM_PW', '--', process.execPath, '-e', 'console.log("len=" + process.env.WINDOWS_VM_PW.length + " val=" + process.env.WINDOWS_VM_PW)'],
    {
      env,
      cwd: dir,
      stdout: { write: (s) => { out2 += s; } },
      stderr: { write: (s) => { err2 += s; } },
    },
  );
  assert.equal(code2, 0);
  assert.equal(err2, '');
  assert.match(out2, new RegExp(`len=${canary.length}`));
  assert.match(out2, /val=\[REDACTED:WINDOWS_VM_PW\]/);
  assert.equal(out2.includes(canary), false);

  // 3. clanker-secret run denied: exits 126 and reports denial
  allowNext = false;
  let out3 = '';
  let err3 = '';
  const code3 = await clankerSecret.runCli(
    ['run', 'WINDOWS_VM_PW', '--', process.execPath, '-e', 'console.log("nope")'],
    {
      env,
      cwd: dir,
      stdout: { write: (s) => { out3 += s; } },
      stderr: { write: (s) => { err3 += s; } },
    },
  );
  assert.equal(code3, 126);
  assert.equal(out3, '');
  assert.match(err3, /denied/i);

  // 4. reaction-mcp clanker_inspect target="secrets" returns names only (never values)
  const mcpReply = await reactionMcp.handle({
    id: 1,
    method: 'tools/call',
    params: { name: 'clanker_inspect', arguments: { target: 'secrets' } },
  }, { env });
  assert.equal(mcpReply.isError, undefined);
  const parsed = JSON.parse(mcpReply.content[0].text);
  assert.equal(parsed.secrets.length, 1);
  assert.equal(parsed.secrets[0].name, 'WINDOWS_VM_PW');
  assert.equal(mcpReply.content[0].text.includes(canary), false);

  // 5. Host webview message handler lists & revokes cleanly without values
  const posted = [];
  await handleSecretDropMessage({
    secrets,
    sessionDir: dir,
    webview: { postMessage: (m) => posted.push(m) },
    message: { type: 'secretDropList' },
  });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].type, 'secretDropState');
  assert.equal(posted[0].secrets[0].name, 'WINDOWS_VM_PW');
  assert.equal(JSON.stringify(posted[0]).includes(canary), false);

  await handleSecretDropMessage({
    secrets,
    sessionDir: dir,
    webview: { postMessage: (m) => posted.push(m) },
    message: { type: 'secretDropRevoke', name: 'WINDOWS_VM_PW' },
  });
  const lastState = posted.filter((m) => m.type === 'secretDropState').at(-1);
  assert.equal(lastState.secrets.length, 0);
  assert.equal(lastState.revokedName, 'WINDOWS_VM_PW');
});

test('clanker-secret publishLauncher creates executable shims in custom home', (t) => {
  const dir = makeTempDir(t);
  const home = path.join(dir, '.clanker');
  const launcher = clankerSecret.publishLauncher({ home });
  assert.ok(fs.existsSync(launcher));
  assert.ok(fs.existsSync(path.join(home, 'clanker-secret.js')));
  assert.ok(fs.existsSync(path.join(home, 'clanker-secret')));
  assert.ok(fs.existsSync(path.join(home, 'clanker-secret.cmd')));
});
