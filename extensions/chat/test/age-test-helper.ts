'use strict';

// A small, independent age X25519 decryptor for tests, so encryption can be checked without the `age` program installed.
const crypto = require('node:crypto');
const { bech32Encode } = require('../lib/age-x25519.ts');

const SPKI = Buffer.from('302a300506032b656e032100', 'hex');

function bech32(hrp, bytes) {
  return bech32Encode(hrp, bytes);
}

/** @returns {{ recipient: string, secretKey: string, privateKey: crypto.KeyObject, publicBytes: Buffer }} */
function newIdentity() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const publicBytes = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  const privateBytes = privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32);
  return {
    recipient: bech32Encode('age', publicBytes),
    secretKey: bech32Encode('age-secret-key-', privateBytes, { uppercase: true }),
    privateKey,
    publicBytes,
  };
}

const hkdf = (ikm, salt, info) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, 32));
function open(key, nonce, sealed) {
  const d = crypto.createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  d.setAuthTag(sealed.subarray(-16));
  return Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
}

function decrypt(identity, file) {
  const end = file.indexOf('\n---');
  const lines = file.subarray(0, end).toString().split('\n');
  assert(lines[0] === 'age-encryption.org/v1' && lines.length === 3 && lines[1].startsWith('-> X25519 '), 'header');
  const eph = Buffer.from(lines[1].slice(10), 'base64');
  const wrapped = Buffer.from(lines[2], 'base64');
  const shared = crypto.diffieHellman({ privateKey: identity.privateKey, publicKey: crypto.createPublicKey({ key: Buffer.concat([SPKI, eph]), format: 'der', type: 'spki' }) });
  const fileKey = open(hkdf(shared, Buffer.concat([eph, identity.publicBytes]), 'age-encryption.org/v1/X25519'), Buffer.alloc(12), wrapped);
  const macLine = file.subarray(end + 1, file.indexOf('\n', end + 1)).toString();
  const mac = crypto.createHmac('sha256', hkdf(fileKey, Buffer.alloc(0), 'header')).update(file.subarray(0, end + 4)).digest();
  if (macLine !== `--- ${mac.toString('base64').replace(/=+$/, '')}`) throw new Error('bad header MAC');
  const rest = file.subarray(file.indexOf('\n', end + 1) + 1);
  const key = hkdf(fileKey, rest.subarray(0, 16), 'payload');
  const body = rest.subarray(16);
  const out = [];
  for (let i = 0, n = 0; i < body.length || n === 0; i += 64 * 1024 + 16, n += 1) {
    const chunk = body.subarray(i, i + 64 * 1024 + 16);
    const last = i + chunk.length >= body.length;
    const nonce = Buffer.alloc(12);
    nonce.writeUIntBE(n, 5, 6);
    nonce[11] = last ? 1 : 0;
    out.push(open(key, nonce, chunk));
    if (last) break;
  }
  return Buffer.concat(out);
}
const assert = (ok, what) => { if (!ok) throw new Error(what); };

module.exports = { newIdentity, decrypt, bech32 };
