// @ts-check
'use strict';

// Encrypts bytes to a native age X25519 public key (`age1…`) with Node's own crypto, so Secure Text Transfer needs no `age`
// program on the user's machine. The output is a standard age v1 file (https://age-encryption.org/v1): the recipient, or anyone
// they trust, opens it with the usual `age -d -i key.txt file.age`. Encrypt only: nothing here can decrypt.

const crypto = require('node:crypto');

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const CHUNK = 64 * 1024;
const TAG = 16;
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

/** @param {number[]} values */
function polymod(values) {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let check = 1;
  for (const value of values) {
    const top = check >>> 25;
    check = ((check & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i += 1) if ((top >>> i) & 1) check ^= generators[i];
  }
  return check >>> 0;
}

/**
 * Decodes an `age1…` bech32 recipient into its 32 raw public-key bytes.
 * @param {string} recipient
 * @returns {Buffer}
 */
function decodeRecipient(recipient) {
  const text = String(recipient || '');
  if (text !== text.toLowerCase()) throw new Error('Invalid age public key.');
  const split = text.lastIndexOf('1');
  if (text.slice(0, split) !== 'age' || text.length - split - 1 < 6) throw new Error('Invalid age public key.');
  const data = [...text.slice(split + 1)].map((char) => CHARSET.indexOf(char));
  if (data.includes(-1)) throw new Error('Invalid age public key.');
  const hrp = [...'age'].map((char) => char.charCodeAt(0));
  if (polymod([...hrp.map((c) => c >> 5), 0, ...hrp.map((c) => c & 31), ...data]) !== 1) throw new Error('Invalid age public key.');
  let acc = 0;
  let bits = 0;
  const bytes = [];
  for (const value of data.slice(0, -6)) {
    acc = (acc << 5) | value;
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 255); acc &= (1 << bits) - 1; }
  }
  if (bytes.length !== 32 || acc !== 0) throw new Error('Invalid age public key.');
  return Buffer.from(bytes);
}

/** @param {Buffer | Uint8Array | ArrayBuffer} ikm @param {Buffer} salt @param {string} info */
const hkdf = (ikm, salt, info) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, 32));
const b64 = (/** @type {Buffer} */ bytes) => bytes.toString('base64').replace(/=+$/, '');

/** @param {Buffer} key @param {Buffer} nonce @param {Buffer} plain */
function seal(key, nonce, plain) {
  const cipher = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: TAG });
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

/**
 * @param {string} recipient Native `age1…` public key.
 * @param {Buffer | Uint8Array} plaintext
 * @returns {Buffer} A complete age file.
 */
function encryptToRecipient(recipient, plaintext) {
  const theirs = decodeRecipient(recipient);
  const fileKey = crypto.randomBytes(16);

  // One X25519 stanza: a fresh ephemeral key agrees a wrap key with the recipient and wraps the file key.
  const ephemeral = crypto.generateKeyPairSync('x25519');
  const ours = /** @type {Buffer} */ (ephemeral.publicKey.export({ type: 'spki', format: 'der' })).subarray(-32);
  const shared = crypto.diffieHellman({
    privateKey: ephemeral.privateKey,
    publicKey: crypto.createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, theirs]), format: 'der', type: 'spki' }),
  });
  if (shared.every((byte) => byte === 0)) throw new Error('Invalid age public key.');
  const wrapKey = hkdf(shared, Buffer.concat([ours, theirs]), 'age-encryption.org/v1/X25519');
  const wrapped = seal(wrapKey, Buffer.alloc(12), fileKey);

  const body = `age-encryption.org/v1\n-> X25519 ${b64(ours)}\n${b64(wrapped)}\n---`;
  const mac = crypto.createHmac('sha256', hkdf(fileKey, Buffer.alloc(0), 'header')).update(body).digest();
  const header = Buffer.from(`${body} ${b64(mac)}\n`);

  // Payload: 64 KiB chunks, each sealed with a counter nonce; the last one is flagged final.
  const nonce = crypto.randomBytes(16);
  const streamKey = hkdf(fileKey, nonce, 'payload');
  const bytes = Buffer.from(plaintext);
  const chunks = [];
  const count = Math.max(1, Math.ceil(bytes.length / CHUNK));
  for (let i = 0; i < count; i += 1) {
    const counter = Buffer.alloc(12);
    counter.writeUIntBE(i, 5, 6);
    counter[11] = i === count - 1 ? 1 : 0;
    chunks.push(seal(streamKey, counter, bytes.subarray(i * CHUNK, (i + 1) * CHUNK)));
  }
  fileKey.fill(0);
  return Buffer.concat([header, nonce, ...chunks]);
}

module.exports = { decodeRecipient, encryptToRecipient };
