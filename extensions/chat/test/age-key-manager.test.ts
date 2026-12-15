'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const {
  bech32Encode,
  bech32Decode,
  decodeRecipient,
  decodeSecretKey,
  generateIdentity,
  encryptToRecipient,
  decryptWithIdentity,
} = require('../lib/age-x25519.ts');
const {
  createRecipientStore,
  isSecretKey,
  truncateRecipient,
} = require('../lib/secure-recipients.ts');
const {
  handleSecureTransferMessage,
  clearDecryptCache,
} = require('../lib/secure-transfer-host.ts');
const { openSecureTransfer, renderSecureTransfer } = require('../lib/secure-transfer-panel.ts');
const { newIdentity, decrypt: helperDecrypt } = require('./age-test-helper.ts');

test('generateIdentity produces valid age1… public key and uppercase AGE-SECRET-KEY-1… private key', () => {
  const id1 = generateIdentity();
  const id2 = generateIdentity();
  assert.match(id1.recipient, /^age1[023456789acdefghjklmnpqrstuvwxyz]{58}$/);
  assert.match(id1.secretKey, /^AGE-SECRET-KEY-1[023456789ACDEFGHJKLMNPQRSTUVWXYZ]{58}$/);
  assert.notEqual(id1.recipient, id2.recipient);
  assert.notEqual(id1.secretKey, id2.secretKey);
  assert.equal(decodeRecipient(id1.recipient).length, 32);
  assert.equal(decodeSecretKey(id1.secretKey).length, 32);

  // Bech32 round-trip helper check
  const sample = crypto.randomBytes(32);
  const encLower = bech32Encode('age', sample);
  assert.deepEqual(bech32Decode(encLower, 'age', { caseMode: 'lower' }), sample);
  const encUpper = bech32Encode('age-secret-key-', sample, { uppercase: true });
  assert.deepEqual(bech32Decode(encUpper, 'age-secret-key-', { caseMode: 'upper' }), sample);
});

test('encryptToRecipient + decryptWithIdentity round-trips empty, small, Unicode, and multi-chunk >64 KiB payloads', () => {
  const id = generateIdentity();

  // Empty, small, Unicode
  for (const text of ['', 'x', 'api_token_12345', 'Schlüssel 🔐 日本語 — multiline\nline 2\r\nline 3']) {
    const plain = Buffer.from(text, 'utf8');
    const ct = encryptToRecipient(id.recipient, plain);
    const pt = decryptWithIdentity(ct, id.secretKey);
    assert.deepEqual(pt, plain);
    assert.equal(pt.toString('utf8'), text);
    if (plain.length > 8) {
      assert.equal(ct.includes(plain), false, 'plaintext must never appear in ciphertext');
    }
  }

  // Exact 64 KiB chunk boundaries and multi-chunk >64 KiB
  for (const size of [0, 1, 65535, 65536, 65537, 131072, 200001]) {
    const plain = crypto.randomBytes(size);
    const ct = encryptToRecipient(id.recipient, plain);
    assert.deepEqual(decryptWithIdentity(ct, id.secretKey), plain, `boundary size ${size}`);
  }
});

test('interop with independent test/age-test-helper.js in both directions', () => {
  const helperId = newIdentity();
  const payload = Buffer.from('Cross-check payload with helper 🔑 ' + 'A'.repeat(70000), 'utf8');
  const ct = encryptToRecipient(helperId.recipient, payload);
  assert.deepEqual(helperDecrypt(helperId, ct), payload);
  assert.deepEqual(decryptWithIdentity(ct, helperId.secretKey), payload);
});

test('interop with real age / age-keygen CLI in both directions when installed', (t) => {
  try {
    execFileSync('age', ['--version'], { stdio: 'pipe' });
    execFileSync('age-keygen', ['--version'], { stdio: 'pipe' });
  } catch {
    return t.skip('age / age-keygen is not installed');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-key01-interop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Direction 1: Clanker generateIdentity + encryptToRecipient -> real `age -d`
  const clankerId = generateIdentity();
  const keyFile1 = path.join(dir, 'clanker.key');
  fs.writeFileSync(keyFile1, `${clankerId.secretKey}\n`, { mode: 0o600 });
  const msg1 = Buffer.from('Clanker -> real age CLI 🔐\n' + 'Z'.repeat(72000), 'utf8');
  const file1 = path.join(dir, 'from-clanker.age');
  fs.writeFileSync(file1, encryptToRecipient(clankerId.recipient, msg1));
  const decByAge = execFileSync('age', ['-d', '-i', keyFile1, file1], { maxBuffer: 2 << 20 });
  assert.deepEqual(decByAge, msg1);

  // Verify `age-keygen -y` derives the exact same public key from our generated secret key!
  const derivedPub = execFileSync('age-keygen', ['-y', keyFile1], { encoding: 'utf8' }).trim();
  assert.equal(derivedPub, clankerId.recipient);

  // Direction 2: real `age-keygen` + real `age -r` (including multi-recipient) -> Clanker decryptWithIdentity
  const keyFile2 = path.join(dir, 'cli.key');
  execFileSync('age-keygen', ['-o', keyFile2], { stdio: 'pipe' });
  const cliKeyLines = fs.readFileSync(keyFile2, 'utf8').split(/\r?\n/);
  const cliSecret = cliKeyLines.find((l) => l.startsWith('AGE-SECRET-KEY-1'));
  const cliPub = execFileSync('age-keygen', ['-y', keyFile2], { encoding: 'utf8' }).trim();
  const otherId = generateIdentity();

  const msg2 = Buffer.from('Real age CLI -> Clanker decryptWithIdentity 🎉\n' + 'Q'.repeat(140000), 'utf8');
  const plainFile2 = path.join(dir, 'plain2.bin');
  const file2 = path.join(dir, 'from-age-cli.age');
  fs.writeFileSync(plainFile2, msg2);
  execFileSync('age', ['-r', otherId.recipient, '-r', cliPub, '-o', file2, plainFile2], { stdio: 'pipe' });

  const ct2 = fs.readFileSync(file2);
  assert.deepEqual(decryptWithIdentity(ct2, cliSecret), msg2);
  assert.deepEqual(decryptWithIdentity(ct2, otherId.secretKey), msg2);
});

test('decryptWithIdentity throws clear, non-leaking errors on wrong key, tampered header MAC, tampered payload, and bad format', () => {
  const alice = generateIdentity();
  const bob = generateIdentity();
  const canaryPlain = 'ULTRA-SECRET-CANARY-VALUE-987654';
  const ct = encryptToRecipient(alice.recipient, Buffer.from(canaryPlain, 'utf8'));

  const assertNonLeakingError = (fn, pattern, label) => {
    let caught = null;
    try {
      fn();
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof Error, `expected error for ${label}`);
    assert.match(caught.message, pattern, `unexpected message for ${label}: ${caught.message}`);
    assert.equal(caught.message.includes(alice.secretKey), false, `error leaked alice key (${label})`);
    assert.equal(caught.message.includes(bob.secretKey), false, `error leaked bob key (${label})`);
    assert.equal(caught.message.includes(canaryPlain), false, `error leaked plaintext (${label})`);
  };

  // Wrong key
  assertNonLeakingError(() => decryptWithIdentity(ct, bob.secretKey), /does not match/, 'wrong key');

  // Invalid private key formats
  assertNonLeakingError(() => decryptWithIdentity(ct, alice.secretKey.toLowerCase()), /Invalid age private key/, 'lowercase key');
  assertNonLeakingError(() => decryptWithIdentity(ct, alice.recipient), /Invalid age private key/, 'public key as secret');
  assertNonLeakingError(() => decryptWithIdentity(ct, 'AGE-SECRET-KEY-1' + 'Q'.repeat(58)), /Invalid age private key/, 'bad checksum key');

  // Tampered header MAC
  const macPos = ct.indexOf('\n--- ') + 5;
  const tamperedMac = Buffer.from(ct);
  tamperedMac[macPos] = tamperedMac[macPos] === 0x41 ? 0x42 : 0x41;
  assertNonLeakingError(() => decryptWithIdentity(tamperedMac, alice.secretKey), /header is corrupted or tampered/, 'tampered header MAC');

  // Tampered payload (single chunk)
  const tamperedPayload = Buffer.from(ct);
  tamperedPayload[tamperedPayload.length - 1] ^= 0x01;
  assertNonLeakingError(() => decryptWithIdentity(tamperedPayload, alice.secretKey), /payload is corrupted or tampered/, 'tampered payload');

  // Tampered multi-chunk payload (flip byte in first chunk)
  const multi = encryptToRecipient(alice.recipient, crypto.randomBytes(80000));
  const tamperedMulti = Buffer.from(multi);
  const headerEnd = tamperedMulti.indexOf('\n--- ');
  const payloadStart = tamperedMulti.indexOf('\n', headerEnd + 1) + 1;
  tamperedMulti[payloadStart + 32] ^= 0xff;
  assertNonLeakingError(() => decryptWithIdentity(tamperedMulti, alice.secretKey), /payload is corrupted or tampered/, 'tampered multi-chunk');

  // Truncated payload
  const truncated = ct.subarray(0, ct.length - 20);
  assertNonLeakingError(() => decryptWithIdentity(truncated, alice.secretKey), /truncated|corrupted/, 'truncated payload');

  // Invalid format
  assertNonLeakingError(() => decryptWithIdentity(Buffer.from('not an age file'), alice.secretKey), /Invalid age file format/, 'invalid format');
  assertNonLeakingError(() => decryptWithIdentity(Buffer.alloc(0), alice.secretKey), /Invalid age file format/, 'empty file');
});

test('secure-recipients store persists only public keys, resolves names case-insensitively, and explicitly refuses AGE-SECRET-KEY-1…', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-recipients-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = createRecipientStore(dir);
  assert.deepEqual(store.list(), []);

  const idMe = generateIdentity();
  const idSam = generateIdentity();

  // Defense-in-depth: refuse any private key in recipient OR name!
  assert.equal(isSecretKey(idMe.secretKey), true);
  assert.equal(isSecretKey(idMe.secretKey.toLowerCase()), true);
  assert.equal(isSecretKey(idMe.recipient), false);

  assert.throws(() => store.add({ name: 'Oops', recipient: idMe.secretKey }), /Never save a private key/);
  assert.throws(() => store.add({ name: 'Oops lower', recipient: idMe.secretKey.toLowerCase() }), /Never save a private key/);
  assert.throws(() => store.add({ name: idMe.secretKey, recipient: idMe.recipient }), /Never paste a private key/);
  assert.throws(() => store.add({ name: 'BadKey', recipient: 'age1' + 'q'.repeat(58) }), /not a valid age1/);
  assert.equal(store.resolve(idMe.secretKey), null);

  // Add, list, rename, resolve, remove
  const me = store.add({ name: 'Me', recipient: idMe.recipient });
  const sam = store.add({ name: 'Sam', recipient: idSam.recipient });
  assert.equal(store.list().length, 2);
  assert.match(truncateRecipient(me.recipient), /^age1.+\u2026.+$/);

  // Duplicate key or case-insensitive duplicate name rejected
  assert.throws(() => store.add({ name: 'Me Duplicate', recipient: idMe.recipient }), /already saved/);
  assert.throws(() => store.add({ name: 'me', recipient: generateIdentity().recipient }), /already exists/);

  // Resolve by exact public key, case-insensitive name, or valid unsaved public key
  assert.equal(store.resolve('sam')?.recipient, idSam.recipient);
  assert.equal(store.resolve('SAM')?.name, 'Sam');
  assert.equal(store.resolve(idMe.recipient)?.name, 'Me');
  const unsaved = generateIdentity();
  assert.equal(store.resolve(unsaved.recipient)?.recipient, unsaved.recipient);
  assert.equal(store.resolve(unsaved.recipient)?.name, null);
  assert.equal(store.resolve('NonExistent'), null);

  // Rename
  const renamed = store.rename(sam.id, 'Sam Work');
  assert.equal(renamed.name, 'Sam Work');
  assert.equal(store.resolve('sam work')?.recipient, idSam.recipient);
  assert.equal(store.resolve('sam'), null);

  // Verify zero secret key material on disk
  const rawDisk = fs.readFileSync(store.file, 'utf8');
  assert.equal(rawDisk.includes('AGE-SECRET-KEY-'), false);
  assert.equal(rawDisk.includes(idMe.secretKey), false);
  assert.equal(rawDisk.includes(idSam.secretKey), false);
  assert.equal(rawDisk.includes(idMe.recipient), true);

  // Remove
  assert.equal(store.remove(sam.id), true);
  assert.equal(store.remove('missing-id'), false);
  assert.equal(store.list().length, 1);
});

test('secure-transfer-host keeps private keys and decrypted plaintext strictly in memory with zero logs or disk writes', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'clanker-st-host-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));

  const logged = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    t.mock.method(console, method, (...args) => logged.push(args.join(' ')));
  }

  const sent = [];
  const webview = { postMessage: (msg) => sent.push(msg) };
  const decryptCache = new Map();

  // 1. Keygen
  await handleSecureTransferMessage({
    vscode: { env: {} },
    webview,
    sessionDir: dir,
    decryptCache,
    message: { type: 'secureKeygen', requestId: 'kg-1' },
  });
  const kg = sent.pop();
  assert.equal(kg.type, 'secureKeygenResult');
  assert.equal(kg.ok, true);
  assert.match(kg.recipient, /^age1/);
  assert.match(kg.secretKey, /^AGE-SECRET-KEY-1/);

  // 2. Save ONLY public key as "Me"
  await handleSecureTransferMessage({
    vscode: { env: {} },
    webview,
    sessionDir: dir,
    decryptCache,
    message: { type: 'secureRecipientsAdd', requestId: 'add-1', name: 'Me', recipient: kg.recipient, autoName: true },
  });
  const addedMsg = sent.pop();
  assert.equal(addedMsg.type, 'secureRecipientsList');
  assert.equal(addedMsg.recipients.length, 1);
  assert.equal(addedMsg.recipients[0].name, 'Me');

  // 3. Encrypt a secret file to "Me" and decrypt strictly in memory via host handler
  const secretPlain = 'TOP-SECRET-MEMORY-ONLY-CANARY-42 🔐\nsecond line';
  const ageFile = path.join(dir, 'sample.age');
  await fsp.writeFile(ageFile, encryptToRecipient(kg.recipient, Buffer.from(secretPlain, 'utf8')));

  const vscode = {
    env: {},
    window: {
      showOpenDialog: async () => [{ fsPath: ageFile, scheme: 'file' }],
    },
  };
  await handleSecureTransferMessage({
    vscode,
    webview,
    sessionDir: dir,
    decryptCache,
    message: { type: 'secureDecryptPickFile', requestId: 'pick-1' },
  });
  const picked = sent.pop();
  assert.equal(picked.type, 'secureDecryptFilePicked');
  assert.equal(picked.ok, true);
  assert.equal(picked.fileName, 'sample.age');

  await handleSecureTransferMessage({
    vscode,
    webview,
    sessionDir: dir,
    decryptCache,
    message: { type: 'secureDecryptRun', requestId: 'dec-1', token: picked.token, secretKey: kg.secretKey },
  });
  const dec = sent.pop();
  assert.equal(dec.type, 'secureDecryptResult');
  assert.equal(dec.ok, true);
  assert.equal(dec.plaintext, secretPlain);

  // 4. Close clears in-memory cache
  await handleSecureTransferMessage({
    vscode,
    webview,
    sessionDir: dir,
    decryptCache,
    message: { type: 'secureDecryptClose', token: picked.token },
  });
  assert.equal(decryptCache.size, 0);
  clearDecryptCache(decryptCache);

  // 5. Audit disk & logs: ZERO secret key or plaintext anywhere!
  const entries = await fsp.readdir(dir);
  assert.deepEqual(entries.sort(), ['sample.age', 'secure-recipients.json']);
  for (const name of entries) {
    const buf = await fsp.readFile(path.join(dir, name));
    assert.equal(buf.includes(Buffer.from(kg.secretKey)), false, `${name} must not contain secret key`);
    assert.equal(buf.includes(Buffer.from(secretPlain)), false, `${name} must not contain plaintext`);
  }
  const allLogs = logged.join('\n');
  assert.equal(allLogs.includes('AGE-SECRET-KEY-'), false, 'logs must not contain private key');
  assert.equal(allLogs.includes(secretPlain), false, 'logs must not contain plaintext');
});

test('secure-transfer-panel renders saved recipients dropdown and resolves saved names on submit', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'clanker-panel-key01-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));

  const store = createRecipientStore(dir);
  const id = generateIdentity();
  const saved = store.add({ name: 'Sam', recipient: id.recipient });

  const html = renderSecureTransfer('/tmp/out.age', { recipients: store.list() });
  assert.match(html, /id="recipientSelect"/);
  assert.match(html, /Sam \(age1/);
  assert.match(html, /Paste another age1… key…/);

  // Verify openSecureTransfer resolves a saved name and rejects private keys
  const outFile = path.join(dir, 'secret.age');
  const notifications = [];
  let submit, dispose;
  const panel = {
    active: true,
    webview: {
      onDidReceiveMessage: (h) => { submit = h; },
      postMessage: (m) => notifications.push(m),
    },
    onDidDispose: (h) => { dispose = h; },
    onDidChangeViewState: () => {},
    dispose: () => { panel.active = false; dispose(); },
  };
  const vscode = {
    env: {},
    Uri: { file: (fsPath) => ({ fsPath, scheme: 'file' }) },
    window: {
      showSaveDialog: async () => vscode.Uri.file(outFile),
      createWebviewPanel: () => panel,
      showInformationMessage: (m) => notifications.push(m),
      showErrorMessage: (m) => notifications.push(m),
    },
  };

  await openSecureTransfer(vscode, 1, { recipientsFile: store.file });
  await submit({ type: 'save', recipient: id.secretKey, text: 'nope' });
  assert.equal(notifications.pop().type, 'failed');

  await submit({ type: 'save', recipient: saved.name.toLowerCase(), text: 'hello via saved name' });
  assert.equal(notifications.pop(), 'Encrypted text saved.');
  const decrypted = decryptWithIdentity(await fsp.readFile(outFile), id.secretKey).toString('utf8');
  assert.equal(decrypted, 'hello via saved name');
});
