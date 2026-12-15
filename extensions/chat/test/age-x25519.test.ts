'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { decodeRecipient, encryptToRecipient } = require('../lib/age-x25519.ts');
const { newIdentity, decrypt, bech32 } = require('./age-test-helper.ts');

test('age encryption round-trips at every chunk boundary and keeps the plaintext out of the file', () => {
  const id = newIdentity();
  for (const size of [0, 1, 17, 65535, 65536, 65537, 131072, 200001]) {
    const plain = crypto.randomBytes(size);
    const file = encryptToRecipient(id.recipient, plain);
    assert.ok(file.subarray(0, 22).equals(Buffer.from('age-encryption.org/v1\n')));
    assert.deepEqual(decrypt(id, file), plain, `size ${size}`);
    if (size > 16) assert.equal(file.includes(plain.subarray(0, 16)), false);
  }
  assert.notDeepEqual(encryptToRecipient(id.recipient, Buffer.from('same')), encryptToRecipient(id.recipient, Buffer.from('same')));
});

test('a file for one recipient cannot be opened with another identity, and tampering is detected', () => {
  const a = newIdentity();
  const b = newIdentity();
  const file = encryptToRecipient(a.recipient, Buffer.from('secret'));
  assert.throws(() => decrypt(b, file));
  const bent = Buffer.from(file);
  bent[bent.length - 1] ^= 1;
  assert.throws(() => decrypt(a, bent));
});

test('recipient keys are checked, not just pattern-matched', () => {
  const id = newIdentity();
  assert.deepEqual(decodeRecipient(id.recipient), id.publicBytes);
  const typo = id.recipient.slice(0, -1) + (id.recipient.endsWith('q') ? 'p' : 'q');
  for (const bad of [typo, id.recipient.toUpperCase(), 'age1' + 'q'.repeat(58), bech32('xyz', id.publicBytes), '', 'age1plugin1abc']) {
    assert.throws(() => encryptToRecipient(bad, Buffer.from('x')), /Invalid age public key/, bad);
  }
});

test('the real age program opens our file when it is installed', (t) => {
  let age;
  try { age = execFileSync('age', ['--version'], { stdio: 'pipe' }) && 'age'; } catch { return t.skip('age is not installed'); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-age-real-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const key = path.join(dir, 'k.txt');
  execFileSync('age-keygen', ['-o', key], { stdio: 'pipe' });
  const recipient = execFileSync('age-keygen', ['-y', key], { encoding: 'utf8' }).trim();
  const plain = crypto.randomBytes(70000);
  fs.writeFileSync(path.join(dir, 'x.age'), encryptToRecipient(recipient, plain));
  assert.deepEqual(execFileSync(age, ['-d', '-i', key, path.join(dir, 'x.age')], { maxBuffer: 1 << 20 }), plain);
});
