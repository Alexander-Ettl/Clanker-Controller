// @ts-check
'use strict';

// Native age X25519 key generation, encryption (`age1…`), and in-memory decryption (`AGE-SECRET-KEY-1…`) using Node's
// built-in crypto so Secure Text Transfer needs no external `age` binary. Interoperates with standard age v1 files
// (https://age-encryption.org/v1). Private keys are never logged or persisted by this module.

const crypto = require('node:crypto');

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const CHUNK = 64 * 1024;
const TAG = 16;
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const BASE64_CANONICAL = /^[A-Za-z0-9+/]*$/;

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
 * Encodes bytes into BIP-0173 bech32 with the given HRP.
 * @param {string} hrp
 * @param {Buffer | Uint8Array} bytes
 * @param {{ uppercase?: boolean }} [options]
 * @returns {string}
 */
function bech32Encode(hrp, bytes, { uppercase = false } = {}) {
  const hrpLower = String(hrp || '').toLowerCase();
  if (!hrpLower) throw new Error('Invalid bech32 HRP.');
  const data = [];
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      data.push((acc >> bits) & 31);
    }
    acc &= (1 << bits) - 1;
  }
  if (bits) data.push((acc << (5 - bits)) & 31);
  const h = [...hrpLower].map((c) => c.charCodeAt(0));
  const mod = polymod([...h.map((c) => c >> 5), 0, ...h.map((c) => c & 31), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  for (let i = 0; i < 6; i += 1) data.push((mod >>> (5 * (5 - i))) & 31);
  const encoded = `${hrpLower}1${data.map((v) => CHARSET[v]).join('')}`;
  return uppercase ? encoded.toUpperCase() : encoded;
}

/**
 * Decodes a BIP-0173 bech32 string and verifies its HRP, case, checksum, and byte padding.
 * @param {string} input
 * @param {string} expectedHrp
 * @param {{ caseMode?: 'lower' | 'upper' | 'any', errorMessage?: string }} [options]
 * @returns {Buffer}
 */
function bech32Decode(input, expectedHrp, { caseMode = 'lower', errorMessage = 'Invalid bech32 value.' } = {}) {
  const text = String(input || '');
  if (!text) throw new Error(errorMessage);
  const lower = text.toLowerCase();
  const upper = text.toUpperCase();
  if (caseMode === 'lower' && text !== lower) throw new Error(errorMessage);
  if (caseMode === 'upper' && text !== upper) throw new Error(errorMessage);
  if (caseMode === 'any' && text !== lower && text !== upper) throw new Error(errorMessage);
  const split = lower.lastIndexOf('1');
  if (split <= 0 || lower.slice(0, split) !== expectedHrp.toLowerCase() || lower.length - split - 1 < 6) {
    throw new Error(errorMessage);
  }
  const data = [...lower.slice(split + 1)].map((char) => CHARSET.indexOf(char));
  if (data.includes(-1)) throw new Error(errorMessage);
  const hrp = [...expectedHrp.toLowerCase()].map((char) => char.charCodeAt(0));
  if (polymod([...hrp.map((c) => c >> 5), 0, ...hrp.map((c) => c & 31), ...data]) !== 1) {
    throw new Error(errorMessage);
  }
  let acc = 0;
  let bits = 0;
  const bytes = [];
  for (const value of data.slice(0, -6)) {
    acc = (acc << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 255);
      acc &= (1 << bits) - 1;
    }
  }
  if (bits >= 5 || acc !== 0) throw new Error(errorMessage);
  return Buffer.from(bytes);
}

/**
 * Decodes an `age1…` bech32 recipient into its 32 raw public-key bytes.
 * @param {string} recipient
 * @returns {Buffer}
 */
function decodeRecipient(recipient) {
  const bytes = bech32Decode(recipient, 'age', { caseMode: 'lower', errorMessage: 'Invalid age public key.' });
  if (bytes.length !== 32) throw new Error('Invalid age public key.');
  return bytes;
}

/**
 * Decodes an uppercase `AGE-SECRET-KEY-1…` bech32 identity into its 32 raw X25519 private scalar bytes.
 * @param {string} secretKey
 * @returns {Buffer}
 */
function decodeSecretKey(secretKey) {
  const trimmed = String(secretKey || '').trim();
  const bytes = bech32Decode(trimmed, 'age-secret-key-', { caseMode: 'upper', errorMessage: 'Invalid age private key.' });
  if (bytes.length !== 32) throw new Error('Invalid age private key.');
  return bytes;
}

/**
 * Generates a fresh X25519 age identity in memory. Never logs or persists the private key.
 * @returns {{ recipient: string, secretKey: string }}
 */
function generateIdentity() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const pkcs8 = /** @type {Buffer} */ (privateKey.export({ type: 'pkcs8', format: 'der' }));
  const spki = /** @type {Buffer} */ (publicKey.export({ type: 'spki', format: 'der' }));
  const privBytes = Buffer.from(pkcs8.subarray(-32));
  const pubBytes = Buffer.from(spki.subarray(-32));
  try {
    return {
      recipient: bech32Encode('age', pubBytes),
      secretKey: bech32Encode('age-secret-key-', privBytes, { uppercase: true }),
    };
  } finally {
    privBytes.fill(0);
    pkcs8.fill(0);
  }
}

/** @param {Buffer | Uint8Array | ArrayBuffer} ikm @param {Buffer} salt @param {string} info */
const hkdf = (ikm, salt, info) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, 32));
const b64 = (/** @type {Buffer} */ bytes) => bytes.toString('base64').replace(/=+$/, '');

/**
 * Decodes strict unpadded standard base64 as required by the age v1 specification.
 * @param {string} text
 * @returns {Buffer | null}
 */
function strictB64Decode(text) {
  if (typeof text !== 'string' || !BASE64_CANONICAL.test(text)) return null;
  if (text.length % 4 === 1) return null;
  const out = Buffer.from(text, 'base64');
  if (b64(out) !== text) return null;
  return out;
}

/** @param {Buffer} key @param {Buffer} nonce @param {Buffer} plain */
function seal(key, nonce, plain) {
  const cipher = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: TAG });
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

/** @param {Buffer} key @param {Buffer} nonce @param {Buffer} sealed */
function open(key, nonce, sealed) {
  if (sealed.length < TAG) throw new Error('Truncated ciphertext.');
  const decipher = crypto.createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: TAG });
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG));
  return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG)), decipher.final()]);
}

/**
 * @param {string} recipient Native `age1…` public key.
 * @param {Buffer | Uint8Array} plaintext
 * @returns {Buffer} A complete age file.
 */
function encryptToRecipient(recipient, plaintext) {
  const theirs = decodeRecipient(recipient);
  const fileKey = crypto.randomBytes(16);
  const ephemeral = crypto.generateKeyPairSync('x25519');
  const ours = /** @type {Buffer} */ (ephemeral.publicKey.export({ type: 'spki', format: 'der' })).subarray(-32);
  let shared;
  let wrapKey;
  let headerKey;
  let streamKey;
  try {
    // One X25519 stanza: a fresh ephemeral key agrees a wrap key with the recipient and wraps the file key.
    shared = crypto.diffieHellman({
      privateKey: ephemeral.privateKey,
      publicKey: crypto.createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, theirs]), format: 'der', type: 'spki' }),
    });
    if (shared.every((byte) => byte === 0)) throw new Error('Invalid age public key.');
    wrapKey = hkdf(shared, Buffer.concat([ours, theirs]), 'age-encryption.org/v1/X25519');
    const wrapped = seal(wrapKey, Buffer.alloc(12), fileKey);

    const body = `age-encryption.org/v1\n-> X25519 ${b64(ours)}\n${b64(wrapped)}\n---`;
    headerKey = hkdf(fileKey, Buffer.alloc(0), 'header');
    const mac = crypto.createHmac('sha256', headerKey).update(body).digest();
    const header = Buffer.from(`${body} ${b64(mac)}\n`);

    // Payload: 64 KiB chunks, each sealed with a counter nonce; the last one is flagged final.
    const nonce = crypto.randomBytes(16);
    streamKey = hkdf(fileKey, nonce, 'payload');
    const bytes = Buffer.from(plaintext);
    const chunks = [];
    const count = Math.max(1, Math.ceil(bytes.length / CHUNK));
    for (let i = 0; i < count; i += 1) {
      const counter = Buffer.alloc(12);
      counter.writeUIntBE(i, 5, 6);
      counter[11] = i === count - 1 ? 1 : 0;
      chunks.push(seal(streamKey, counter, bytes.subarray(i * CHUNK, (i + 1) * CHUNK)));
    }
    return Buffer.concat([header, nonce, ...chunks]);
  } finally {
    fileKey.fill(0);
    shared?.fill(0);
    wrapKey?.fill(0);
    headerKey?.fill(0);
    streamKey?.fill(0);
  }
}

/**
 * Parses an age v1 header into stanzas, the exact MAC-covered prefix, the MAC base64 string, and the payload start offset.
 * @param {Buffer} file
 */
function parseAgeHeader(file) {
  const versionPrefix = 'age-encryption.org/v1\n';
  if (file.length < versionPrefix.length || file.subarray(0, versionPrefix.length).toString('utf8') !== versionPrefix) {
    throw new Error('Invalid age file format.');
  }
  let pos = versionPrefix.length;
  /** @type {Array<{ args: string[], body: string }>} */
  const stanzas = [];

  while (pos < file.length) {
    const nl = file.indexOf(0x0a, pos);
    if (nl === -1) throw new Error('Invalid age file format.');
    const line = file.subarray(pos, nl).toString('utf8');
    if (line.includes('\r')) throw new Error('Invalid age file format.');

    if (line.startsWith('--- ')) {
      if (!stanzas.length) throw new Error('Invalid age file format.');
      return {
        stanzas,
        headerUpToDashes: file.subarray(0, pos + 3),
        macB64: line.slice(4),
        payloadStart: nl + 1,
      };
    }

    if (!line.startsWith('-> ')) throw new Error('Invalid age file format.');
    const args = line.slice(3).split(' ');
    if (!args.length || args.some((a) => !a || /[^\x21-\x7e]/.test(a))) {
      throw new Error('Invalid age file format.');
    }
    pos = nl + 1;

    const bodyParts = [];
    while (true) {
      const bNl = file.indexOf(0x0a, pos);
      if (bNl === -1) throw new Error('Invalid age file format.');
      const bLine = file.subarray(pos, bNl).toString('utf8');
      if (bLine.includes('\r') || bLine.length > 64 || !BASE64_CANONICAL.test(bLine)) {
        throw new Error('Invalid age file format.');
      }
      bodyParts.push(bLine);
      pos = bNl + 1;
      if (bLine.length < 64) break;
    }
    stanzas.push({ args, body: bodyParts.join('') });
  }
  throw new Error('Invalid age file format.');
}

/**
 * Decrypts a standard age v1 X25519 ciphertext strictly in memory using an `AGE-SECRET-KEY-1…` identity.
 * @param {Buffer | Uint8Array} ciphertext
 * @param {string} secretKey Uppercase `AGE-SECRET-KEY-1…` private key.
 * @returns {Buffer}
 */
function decryptWithIdentity(ciphertext, secretKey) {
  if (!(ciphertext instanceof Uint8Array) || ciphertext.length === 0) {
    throw new Error('Invalid age file format.');
  }
  const file = Buffer.isBuffer(ciphertext) ? ciphertext : Buffer.from(ciphertext);
  const scalar = decodeSecretKey(secretKey);
  const pkcs8 = Buffer.concat([X25519_PKCS8_PREFIX, scalar]);
  /** @type {Buffer | null} */
  let fileKey = null;
  /** @type {Buffer | null} */
  let headerKey = null;
  /** @type {Buffer | null} */
  let streamKey = null;

  try {
    const parsed = parseAgeHeader(file);
    const privKey = crypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
    const ourPub = /** @type {Buffer} */ (crypto.createPublicKey(privKey).export({ type: 'spki', format: 'der' })).subarray(-32);

    for (const stanza of parsed.stanzas) {
      if (stanza.args[0] !== 'X25519' || stanza.args.length !== 2) continue;
      const eph = strictB64Decode(stanza.args[1]);
      const wrapped = strictB64Decode(stanza.body);
      if (!eph || eph.length !== 32 || !wrapped || wrapped.length !== 32) continue;

      let shared;
      let wrapKey;
      try {
        shared = crypto.diffieHellman({
          privateKey: privKey,
          publicKey: crypto.createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, eph]), format: 'der', type: 'spki' }),
        });
        if (shared.every((byte) => byte === 0)) continue;
        wrapKey = hkdf(shared, Buffer.concat([eph, ourPub]), 'age-encryption.org/v1/X25519');
        const unwrapped = open(wrapKey, Buffer.alloc(12), wrapped);
        if (unwrapped.length === 16) {
          fileKey = unwrapped;
          break;
        }
        unwrapped.fill(0);
      } catch {
        // Stanza did not match this identity; try remaining stanzas.
      } finally {
        shared?.fill(0);
        wrapKey?.fill(0);
      }
    }

    if (!fileKey) {
      throw new Error('Could not decrypt: this private key does not match the encrypted file.');
    }

    const actualMac = strictB64Decode(parsed.macB64);
    headerKey = hkdf(fileKey, Buffer.alloc(0), 'header');
    const expectedMac = crypto.createHmac('sha256', headerKey).update(parsed.headerUpToDashes).digest();
    if (!actualMac || actualMac.length !== expectedMac.length || !crypto.timingSafeEqual(actualMac, expectedMac)) {
      throw new Error('Could not decrypt: file header is corrupted or tampered.');
    }

    const payload = file.subarray(parsed.payloadStart);
    if (payload.length < 16 + TAG) {
      throw new Error('Could not decrypt: file payload is truncated or corrupted.');
    }
    const streamNonce = payload.subarray(0, 16);
    streamKey = hkdf(fileKey, streamNonce, 'payload');
    const body = payload.subarray(16);

    const out = [];
    for (let offset = 0, index = 0; offset < body.length || index === 0; offset += CHUNK + TAG, index += 1) {
      const chunk = body.subarray(offset, offset + CHUNK + TAG);
      const isLast = offset + chunk.length >= body.length;
      if (chunk.length < TAG || (isLast && index > 0 && chunk.length === TAG)) {
        throw new Error('Could not decrypt: file payload is corrupted or tampered.');
      }
      const nonce = Buffer.alloc(12);
      nonce.writeUIntBE(index, 5, 6);
      nonce[11] = isLast ? 1 : 0;
      try {
        out.push(open(streamKey, nonce, chunk));
      } catch {
        throw new Error('Could not decrypt: file payload is corrupted or tampered.');
      }
      if (isLast) break;
    }

    return Buffer.concat(out);
  } finally {
    scalar.fill(0);
    pkcs8.fill(0);
    fileKey?.fill(0);
    headerKey?.fill(0);
    streamKey?.fill(0);
  }
}

module.exports = {
  bech32Encode,
  bech32Decode,
  decodeRecipient,
  decodeSecretKey,
  generateIdentity,
  encryptToRecipient,
  decryptWithIdentity,
};
