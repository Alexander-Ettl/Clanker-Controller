'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { findAge, saveSecureTransfer } = require('../lib/secure-transfer');
const { openSecureTransfer, renderSecureTransfer } = require('../lib/secure-transfer-panel');

test('secure transfer rejects plaintext paths, age plugins and oversized messages', async () => {
  const file = path.join(os.tmpdir(), 'demo.age');
  assert.match(await saveSecureTransfer({ file: path.join(os.tmpdir(), '.env') }), /\.age/);
  assert.match(await saveSecureTransfer({ file, recipient: 'age1plugin1abc', text: 'demo' }), /public key/);
  assert.match(await saveSecureTransfer({ file, recipient: 'age1' + 'q'.repeat(58), text: '🔒'.repeat(262145) }), /1 MiB/);
  assert.match(renderSecureTransfer('<script>demo</script>.age'), /&lt;script&gt;demo&lt;\/script&gt;/);
});

test('a writable PATH entry cannot auto-approve a symlink to a system executable', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-age-path-'));
  const previous = process.env.PATH;
  t.after(async () => {
    process.env.PATH = previous;
    await fs.rm(dir, { recursive: true, force: true });
  });
  const shell = await fs.realpath('/bin/sh');
  await fs.symlink(shell, path.join(dir, 'age'));
  process.env.PATH = dir;
  const result = await findAge();
  assert.ok(result?.file !== shell || !result.systemProtected);
});

test('the isolated panel saves only age ciphertext to the approved destination', async (t) => {
  const age = (await findAge())?.file;
  const keygen = age && path.join(path.dirname(age), process.platform === 'win32' ? 'age-keygen.exe' : 'age-keygen');
  if (!keygen || !(await fs.stat(keygen).catch(() => null))) return t.skip('age and age-keygen are not on PATH');

  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-secure-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const identity = path.join(root, 'test.key');
  execFileSync(keygen, ['-o', identity], { stdio: 'pipe' });
  const recipient = execFileSync(keygen, ['-y', identity], { encoding: 'utf8' }).trim();
  const text = 'CANARY-for-secure-transfer-only\nsecond line 🔒\n';
  const file = path.join(root, 'text.age');
  const other = path.join(root, 'elsewhere.age');
  const notifications = [];
  let submit, dispose, change;
  const panel = {
    active: true,
    webview: {
      onDidReceiveMessage: handler => { submit = handler; },
      postMessage: message => notifications.push(message),
    },
    onDidDispose: handler => { dispose = handler; },
    onDidChangeViewState: handler => { change = handler; },
    dispose: () => { panel.active = false; dispose(); },
  };
  const vscode = { env: {}, Uri: { file: fsPath => ({ fsPath, scheme: 'file' }) }, window: {
    showWarningMessage: async () => 'Continue',
    showSaveDialog: async () => vscode.Uri.file(file),
    createWebviewPanel: (_id, _title, _column, options) => {
      assert.deepEqual(options, { enableScripts: true, localResourceRoots: [] });
      panel.active = true;
      return panel;
    },
    showInformationMessage: message => notifications.push(message),
    showErrorMessage: message => notifications.push(message),
  } };

  await openSecureTransfer(vscode, 1);
  change({ webviewPanel: { visible: false } });
  await submit({ type: 'save', recipient, text });
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  await openSecureTransfer(vscode, 1);
  const message = { type: 'save', recipient, text, file: other };
  await Promise.all([submit(message), submit(message)]);
  assert.deepEqual(notifications, ['Encrypted text saved.']);
  const encrypted = await fs.readFile(file);
  assert.equal(encrypted.includes(Buffer.from(text)), false);
  assert.equal(execFileSync(age, ['-d', '-i', identity, file], { encoding: 'utf8' }), text);
  assert.deepEqual((await fs.readdir(root)).sort(), ['test.key', 'text.age']);

  const collision = path.join(root, 'existing.age');
  await fs.writeFile(collision, 'existing');
  if (process.platform !== 'win32') {
    await fs.unlink(collision);
    await fs.symlink(file, collision);
  }
  assert.match(await saveSecureTransfer({ age, file: collision, recipient, text }), /already exists/);
  assert.deepEqual(await fs.readFile(file), encrypted);

  t.mock.method(fs, 'link', async () => { throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' }); });
  assert.equal(await saveSecureTransfer({ age, file: other, recipient, text }), null);
  assert.equal(execFileSync(age, ['-d', '-i', identity, other], { encoding: 'utf8' }), text);
  assert.match(await saveSecureTransfer({ age, file: collision, recipient, text }), /already exists/);
  assert.deepEqual(await fs.readFile(file), encrypted);
  assert.equal((await fs.readdir(root)).some(name => name.endsWith('.tmp')), false);
});
