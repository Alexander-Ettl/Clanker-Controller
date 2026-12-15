'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { saveSecureTransfer, saveToTransferFolder } = require('../lib/secure-transfer.ts');
const { newIdentity, decrypt } = require('./age-test-helper.ts');
const { openSecureTransfer, renderSecureTransfer } = require('../lib/secure-transfer-panel.ts');

test('secure transfer rejects plaintext paths, age plugins and oversized messages', async () => {
  const file = path.join(os.tmpdir(), 'demo.age');
  assert.match(await saveSecureTransfer({ file: path.join(os.tmpdir(), '.env') }), /\.age/);
  assert.match(await saveSecureTransfer({ file, recipient: 'age1plugin1abc', text: 'demo' }), /public key/);
  assert.match(await saveSecureTransfer({ file, recipient: 'age1' + 'q'.repeat(58), text: '🔒'.repeat(262145) }), /1 MiB/);
  assert.match(renderSecureTransfer('<script>demo</script>.age'), /&lt;script&gt;demo&lt;\/script&gt;/);
});

test('the isolated panel saves only age ciphertext to the approved destination', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-secure-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const identity = newIdentity();
  const recipient = identity.recipient;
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
  assert.equal(decrypt(identity, encrypted).toString(), text);
  assert.deepEqual((await fs.readdir(root)).sort(), ['text.age']);

  const collision = path.join(root, 'existing.age');
  await fs.writeFile(collision, 'existing');
  if (process.platform !== 'win32') {
    await fs.unlink(collision);
    await fs.symlink(file, collision);
  }
  assert.match(await saveSecureTransfer({ file: collision, recipient, text }), /already exists/);
  assert.deepEqual(await fs.readFile(file), encrypted);

  t.mock.method(fs, 'link', async () => { throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' }); });
  assert.equal(await saveSecureTransfer({ file: other, recipient, text }), null);
  assert.equal(decrypt(identity, await fs.readFile(other)).toString(), text);
  assert.match(await saveSecureTransfer({ file: collision, recipient, text }), /already exists/);
  assert.deepEqual(await fs.readFile(file), encrypted);
  assert.equal((await fs.readdir(root)).some(name => name.endsWith('.tmp')), false);
});

test('the inline box saves into one private folder under home and reports bad keys without writing', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'clanker-secure-home-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const identity = newIdentity();
  const saved = await saveToTransferFolder({ recipient: identity.recipient, text: 'gibberish ∆', home });
  assert.equal(saved.ok, true);
  assert.equal(path.dirname(saved.file), path.join(home, 'Clanker Secure Transfer'));
  assert.match(path.basename(saved.file), /^secure-transfer-\d{8}-\d{6}-[0-9a-f]{4}\.age$/);
  assert.equal(decrypt(identity, await fs.readFile(saved.file)).toString(), 'gibberish ∆');
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.dirname(saved.file))).mode & 0o777, 0o700);
  const typo = identity.recipient.slice(0, -1) + (identity.recipient.endsWith('q') ? 'p' : 'q');
  assert.match((await saveToTransferFolder({ recipient: typo, text: 'x', home })).error, /not a valid age public key/);
  assert.equal((await saveToTransferFolder({ recipient: 'nope', text: 'x', home })).ok, false);
  assert.equal((await fs.readdir(path.dirname(saved.file))).length, 1);
});
