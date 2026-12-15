'use strict';

const crypto = require('node:crypto');

const SHARE_ENVELOPE_VERSION = 1;
const SHARE_ENVELOPE_ALG = 'A256GCM';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_PLAINTEXT_BYTES = 5 * 1024 * 1024;
const DEFAULT_TTL_SECONDS = 7 * 86400;
const DEFAULT_SHARE_ENDPOINT = 'https://clanker-share-worker.ettl-alexander.workers.dev';
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const SHARE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function decodeBase64Url(value, fieldName) {
  if (typeof value !== 'string' || !value.length || !BASE64URL_RE.test(value) || value.length % 4 === 1) {
    throw new Error(`Invalid base64url ${fieldName}.`);
  }
  const buf = Buffer.from(value, 'base64url');
  if (buf.toString('base64url') !== value) {
    throw new Error(`Non-canonical base64url ${fieldName}.`);
  }
  return buf;
}

function normalizeEndpoint(baseUrl) {
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
    throw new Error('Share endpoint URL is required.');
  }
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error('Invalid share endpoint URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Share endpoint URL must use http or https.');
  }
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

/**
 * Encrypts a share payload (object or UTF-8 string, max 5 MiB) using AES-256-GCM
 * with a WebCrypto-compatible layout (`ciphertext || 16-byte authTag`).
 */
function encryptSharePayload(payload) {
  let serialized;
  if (typeof payload === 'string') {
    serialized = payload;
  } else if (payload !== null && typeof payload === 'object') {
    serialized = JSON.stringify(payload);
  } else {
    throw new TypeError('Share payload must be an object or string.');
  }
  if (typeof serialized !== 'string' || serialized.length === 0) {
    throw new Error('Share payload must not be empty.');
  }
  const plaintext = Buffer.from(serialized, 'utf8');
  if (plaintext.length > MAX_PLAINTEXT_BYTES) {
    throw new Error('Share payload exceeds the 5 MiB size limit.');
  }

  const keyBuf = crypto.randomBytes(KEY_BYTES);
  const ivBuf = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, ivBuf);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // WebCrypto SubtleCrypto AES-GCM expects ciphertext immediately followed by the 16-byte tag.
  const combined = Buffer.concat([encrypted, authTag]);

  return {
    version: SHARE_ENVELOPE_VERSION,
    alg: SHARE_ENVELOPE_ALG,
    iv: ivBuf.toString('base64url'),
    ciphertext: combined.toString('base64url'),
    key: keyBuf.toString('base64url'),
    plaintextBytes: plaintext.length,
  };
}

/**
 * Decrypts and authenticates an AES-256-GCM share envelope produced by encryptSharePayload
 * (or WebCrypto SubtleCrypto with `ciphertext || 16-byte authTag`).
 */
function decryptSharePayload(envelope, keyB64Url, { raw = false } = {}) {
  if (!envelope || typeof envelope !== 'object') {
    throw new Error('Invalid encrypted share envelope.');
  }
  if (envelope.version !== SHARE_ENVELOPE_VERSION || envelope.alg !== SHARE_ENVELOPE_ALG) {
    throw new Error('Unsupported encrypted share envelope version or algorithm.');
  }

  const keyBuf = decodeBase64Url(keyB64Url, 'key');
  if (keyBuf.length !== KEY_BYTES) {
    throw new Error('Invalid share key length.');
  }
  const ivBuf = decodeBase64Url(envelope.iv, 'iv');
  if (ivBuf.length !== IV_BYTES) {
    throw new Error('Invalid share IV length.');
  }
  const combined = decodeBase64Url(envelope.ciphertext, 'ciphertext');
  if (combined.length <= TAG_BYTES) {
    throw new Error('Invalid share ciphertext length.');
  }
  if (combined.length - TAG_BYTES > MAX_PLAINTEXT_BYTES) {
    throw new Error('Encrypted share payload exceeds the 5 MiB size limit.');
  }

  const ciphertext = combined.subarray(0, combined.length - TAG_BYTES);
  const authTag = combined.subarray(combined.length - TAG_BYTES);

  let plaintext;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, ivBuf);
    decipher.setAuthTag(authTag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('Unable to decrypt share payload (invalid key or tampered ciphertext).');
  }

  const text = new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
  if (raw) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Builds a zero-knowledge share link with the decryption key placed strictly in the URL fragment (`#k=`).
 */
function buildShareUrl(baseUrl, id, keyB64Url) {
  const base = normalizeEndpoint(baseUrl);
  if (typeof id !== 'string' || !SHARE_ID_RE.test(id)) {
    throw new Error('Invalid share ID.');
  }
  const keyBuf = decodeBase64Url(keyB64Url, 'key');
  if (keyBuf.length !== KEY_BYTES) {
    throw new Error('Invalid share key length.');
  }
  return `${base}/s/${id}#k=${keyB64Url}`;
}

/**
 * Extracts `{ id, key }` from a share URL, reading the key exclusively from the `#k=` fragment.
 */
function parseShareUrl(url) {
  let parsed;
  try {
    parsed = url instanceof URL ? url : new URL(String(url));
  } catch {
    throw new Error('Invalid share URL.');
  }
  const match = parsed.pathname.match(/\/s\/([A-Za-z0-9_-]+)\/?$/);
  if (!match || !SHARE_ID_RE.test(match[1])) {
    throw new Error('Share URL is missing a valid share ID.');
  }
  const fragment = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : '';
  const params = new URLSearchParams(fragment);
  const key = params.get('k');
  if (!key) {
    throw new Error('Share URL is missing the #k= decryption key fragment.');
  }
  const keyBuf = decodeBase64Url(key, 'key');
  if (keyBuf.length !== KEY_BYTES) {
    throw new Error('Invalid share key length in URL fragment.');
  }
  return { id: match[1], key };
}

async function readErrorMessage(response, fallback) {
  try {
    const data = await response.json();
    if (data && typeof data.error === 'string' && data.error.trim()) {
      return data.error.trim();
    }
  } catch {
    // Ignore non-JSON error bodies.
  }
  return fallback;
}

/**
 * Encrypts `payload` locally and uploads ONLY the ciphertext envelope (never the key) to `${endpoint}/api/shares`.
 */
async function uploadEncryptedShare({ endpoint, payload, ttlSeconds = DEFAULT_TTL_SECONDS, fetchImpl = fetch }: Record<string, any> = {}) {
  const base = normalizeEndpoint(endpoint);
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('fetchImpl must be a function.');
  }
  if (typeof ttlSeconds !== 'number' || !Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error('ttlSeconds must be a positive finite number.');
  }

  const encrypted = encryptSharePayload(payload);
  // Strictly omit `encrypted.key` from the outbound payload.
  const requestBody = {
    version: encrypted.version,
    alg: encrypted.alg,
    iv: encrypted.iv,
    ciphertext: encrypted.ciphertext,
    ttlSeconds: Math.floor(ttlSeconds),
  };

  const response = await fetchImpl(`${base}/api/shares`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(requestBody),
  });
  if (!response.ok) {
    const msg = await readErrorMessage(response, `Share upload failed with status ${response.status}.`);
    const err: any = new Error(msg);
    err.status = response.status;
    throw err;
  }

  const data: any = await response.json();
  if (!data || typeof data.id !== 'string' || typeof data.revokeToken !== 'string') {
    throw new Error('Share server returned an invalid upload response.');
  }

  return {
    id: data.id,
    url: buildShareUrl(base, data.id, encrypted.key),
    revokeToken: data.revokeToken,
    expiresAt: data.expiresAt,
    plaintextBytes: encrypted.plaintextBytes,
  };
}

/**
 * Revokes an uploaded encrypted share using its bearer revoke token.
 */
async function revokeEncryptedShare({ endpoint, id, revokeToken, fetchImpl = fetch }: Record<string, any> = {}) {
  const base = normalizeEndpoint(endpoint);
  if (typeof id !== 'string' || !SHARE_ID_RE.test(id)) {
    throw new Error('Invalid share ID.');
  }
  if (typeof revokeToken !== 'string' || !revokeToken.trim()) {
    throw new Error('Revoke token is required.');
  }
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('fetchImpl must be a function.');
  }

  const response = await fetchImpl(`${base}/api/shares/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${revokeToken}` },
  });
  if (!response.ok) {
    const msg = await readErrorMessage(response, `Share revocation failed with status ${response.status}.`);
    const err: any = new Error(msg);
    err.status = response.status;
    throw err;
  }

  const data: any = await response.json().catch(() => ({ revoked: true }));
  return { revoked: data?.revoked !== false, id };
}

module.exports = {
  SHARE_ENVELOPE_VERSION,
  SHARE_ENVELOPE_ALG,
  MAX_PLAINTEXT_BYTES,
  DEFAULT_TTL_SECONDS,
  DEFAULT_SHARE_ENDPOINT,
  encryptSharePayload,
  decryptSharePayload,
  buildShareUrl,
  parseShareUrl,
  uploadEncryptedShare,
  revokeEncryptedShare,
};
