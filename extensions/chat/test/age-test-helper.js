'use strict';

// A small, independent age X25519 decryptor for tests, so encryption can be checked without the `age` program installed.
const crypto = require('node:crypto');

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');

function polymod(values) {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i += 1) if ((top >>> i) & 1) chk ^= gen[i];
  }
  return chk >>> 0;
}

function bech32(hrp, bytes) {
  const data = [];
  let acc = 0; let bits = 0;
  for (const b of bytes) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; data.push((acc >> bits) & 31); } acc &= (1 << bits) - 1; }
  if (bits) data.push((acc << (5 - bits)) & 31);
  const h = [...hrp].map((c) => c.charCodeAt(0));
  const mod = polymod([...h.map((c) => c >> 5), 0, ...h.map((c) => c & 31), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  for (let i = 0; i < 6; i += 1) data.push((mod >> (5 * (5 - i))) & 31);
  return `${hrp}1${data.map((v) => CHARSET[v]).join('')}`;
}

/** @returns {{ recipient: string, privateKey: crypto.KeyObject, publicBytes: Buffer }} */
function newIdentity() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const publicBytes = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  return { recipient: bech32('age', publicBytes), privateKey, publicBytes };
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
