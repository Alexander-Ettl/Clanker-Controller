'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { ColabAccounts, parseUsageOutput, resolveColabPython, slugFromEmail } = require('../lib/colab-accounts.ts');

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-colab-accounts-'));
}

test('resolveColabPython unwraps uv/pip /bin/sh trampolines instead of returning /bin/sh', () => {
  const root = mkTmp();
  try {
    const venvBin = path.join(root, 'venv with spaces', 'bin');
    fs.mkdirSync(venvBin, { recursive: true });
    const py = path.join(venvBin, 'python');
    const colab = path.join(venvBin, 'colab');
    fs.writeFileSync(py, '', { mode: 0o755 });
    fs.writeFileSync(
      colab,
      `#!/bin/sh\n'''exec' '${py}' "$0" "$@"\n' '''\n# -*- coding: utf-8 -*-\nimport sys\n`,
      { mode: 0o755 },
    );
    assert.equal(resolveColabPython(colab), py);

    // If trampoline target is missing, fall back to sibling python in venv bin — never /bin/sh
    const brokenColab = path.join(venvBin, 'colab-broken');
    fs.writeFileSync(
      brokenColab,
      `#!/bin/sh\n'''exec' '/nonexistent/python' "$0" "$@"\n' '''\n`,
      { mode: 0o755 },
    );
    assert.equal(resolveColabPython(brokenColab), py);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resolveColabPython unwraps Windows PE uv launcher shebangs and UV_TOOL_DIR venv without system Python', () => {
  const root = mkTmp();
  try {
    const scriptsDir = path.join(root, 'uv-tools', 'google-colab-cli', 'Scripts');
    const localBin = path.join(root, '.local', 'bin');
    fs.mkdirSync(scriptsDir, { recursive: true });
    fs.mkdirSync(localBin, { recursive: true });
    const pyExe = path.join(scriptsDir, 'python.exe');
    fs.writeFileSync(pyExe, 'MZ');

    // Case 1: PE launcher .exe embeds #!<path>\python.exe inside binary payload
    const launcher = path.join(localBin, 'colab.exe');
    fs.writeFileSync(launcher, Buffer.concat([Buffer.from('MZ\x90\x00\x03\x00'), Buffer.from(`#!${pyExe}\r\nPK\x03\x04`)]));
    assert.equal(resolveColabPython(launcher, {}), pyExe);

    // Case 2: launcher without embedded path still finds UV_TOOL_DIR venv python
    const plainLauncher = path.join(localBin, 'colab-plain.exe');
    fs.writeFileSync(plainLauncher, Buffer.from('MZ\x90\x00'));
    const expectedUv = path.join(root, 'uv-tools', 'google-colab-cli', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python3');
    fs.mkdirSync(path.dirname(expectedUv), { recursive: true });
    fs.writeFileSync(expectedUv, '');
    assert.equal(resolveColabPython(plainLauncher, { UV_TOOL_DIR: path.join(root, 'uv-tools') }), expectedUv);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('slugFromEmail derives clean unique account names', () => {
  const existing = new Set(['alex.ettl']);
  assert.equal(slugFromEmail('alex.ettl@gmail.com', new Set()), 'alex.ettl');
  assert.equal(slugFromEmail('alex.ettl@company.de', existing), 'alex.ettl-2');
  assert.equal(slugFromEmail('default@gmail.com', new Set()), 'acct');
  assert.equal(slugFromEmail('Alex+Render@gmail.com', new Set()), 'alex-render');
});

test('parseUsageOutput handles both JSON and plain text Colab status', () => {
  const fromJson = parseUsageOutput(JSON.stringify({ compute_units_balance: 96.5, consumption_rate_hourly: 1.8, assignments: [{ id: 'a' }] }));
  assert.equal(fromJson.balance, 96.5);
  assert.equal(fromJson.ratePerHour, 1.8);
  assert.equal(fromJson.activeAssignments, 1);

  const fromText = parseUsageOutput('Compute Units Balance: 42.25\nRate: 1.96/hr\nActive assignments: 2\n');
  assert.equal(fromText.balance, 42.25);
  assert.equal(fromText.ratePerHour, 1.96);
  assert.equal(fromText.activeAssignments, 2);
});

test('ColabAccounts browser signIn opens URL, writes isolated 0600 adc.json, deduplicates email, checks usage, and removes', async () => {
  const root = mkTmp();
  const binDir = path.join(root, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const fakeBin = path.join(binDir, process.platform === 'win32' ? 'colab.exe' : 'colab');
  fs.writeFileSync(fakeBin, '#!/usr/bin/env python3\n', { mode: 0o755 });

  const openedUrls: string[] = [];
  const spawnImpl = (cmd: string, args: string[]) => {
    const child: any = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      if (args[0] === '-c') {
        child.stdout.emit('data', Buffer.from('CLANKER_COLAB_AUTH_URL https://accounts.google.com/o/oauth2/auth?test=1\n'));
        const payload = {
          adc: { type: 'authorized_user', client_id: 'cid', client_secret: 'csec', refresh_token: 'rt-123' },
          email: 'alex.render@gmail.com',
          displayName: 'Alex',
        };
        child.stdout.emit('data', Buffer.from(`CLANKER_COLAB_LOGIN_JSON ${JSON.stringify(payload)}\n`));
        child.emit('close', 0);
      } else {
        child.stdout.emit('data', Buffer.from(JSON.stringify({ compute_units_balance: 100, consumption_rate_hourly: 1.9, assignments: [] })));
        child.emit('close', 0);
      }
    });
    return child;
  };

  try {
    const mgr = new ColabAccounts({
      env: { ...process.env, CLANKER_HOME: root, CLANKER_COLAB_BIN: fakeBin },
      spawnImpl,
    });
    assert.equal(mgr.snapshot().installed, true);
    assert.deepEqual(mgr.list(), []);

    const res = await mgr.signIn({ openUrl: (url: string) => openedUrls.push(url) });
    assert.equal(res.ok, true);
    assert.equal(openedUrls[0], 'https://accounts.google.com/o/oauth2/auth?test=1');
    assert.equal(res.account.name, 'alex.render');
    assert.equal(res.account.email, 'alex.render@gmail.com');

    const adcPath = path.join(root, 'colab', 'accounts', 'alex.render', 'adc.json');
    assert.equal(fs.existsSync(adcPath), true);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(adcPath).mode & 0o777, 0o600, 'credentials file must be 0600');
    }

    // Re-signing in with the same email updates in place instead of creating alex.render-2
    const again = await mgr.signIn({ openUrl: () => {} });
    assert.equal(again.ok, true);
    assert.equal(mgr.list().length, 1);

    const usage = await mgr.checkUsage();
    assert.equal(usage.ok, true);
    assert.equal(usage.accounts[0].usage.balance, 100);
    assert.equal(usage.accounts[0].usage.activeAssignments, 0);

    assert.equal(mgr.removeAccount('alex.render'), true);
    assert.deepEqual(mgr.list(), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
