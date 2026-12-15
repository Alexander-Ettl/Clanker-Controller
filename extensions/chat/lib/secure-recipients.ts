// @ts-check
'use strict';

// Public-key-only recipient registry for Secure Text Transfer, stored atomically in `<sessionDir>/secure-recipients.json`.
// Strictly validates every recipient with `decodeRecipient` and explicitly refuses any `AGE-SECRET-KEY-` private key material.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { decodeRecipient } = require('./age-x25519.ts');

const VERSION = 1;
const MAX_RECIPIENTS = 100;
const MAX_NAME_LENGTH = 60;
const SECRET_KEY_PATTERN = /age-secret-key-/i;

/**
 * @typedef {{ id: string, name: string, recipient: string, createdAt: number }} SavedRecipient
 */

/** @param {string | null | undefined} sessionDir */
function recipientsFile(sessionDir) {
  return sessionDir ? path.join(sessionDir, 'secure-recipients.json') : null;
}

/** @param {unknown} value */
function isSecretKey(value) {
  return typeof value === 'string' && SECRET_KEY_PATTERN.test(value.trim());
}

/** @param {string} recipient */
function truncateRecipient(recipient) {
  const text = String(recipient || '').trim();
  if (text.length <= 22) return text;
  return `${text.slice(0, 14)}\u2026${text.slice(-8)}`;
}

/**
 * @param {unknown} rawName
 * @returns {string}
 */
function normalizeName(rawName) {
  const name = String(rawName || '').trim().replace(/\s+/g, ' ');
  if (!name) throw new Error('Enter a recipient name.');
  if (SECRET_KEY_PATTERN.test(name)) {
    throw new Error('Never paste a private key here. Enter a display name instead.');
  }
  if (name.length > MAX_NAME_LENGTH) {
    throw new Error(`Recipient names must be at most ${MAX_NAME_LENGTH} characters.`);
  }
  return name;
}

/**
 * Validates and normalizes an `age1…` public key. Refuses any private key explicitly.
 * @param {unknown} rawRecipient
 * @returns {string}
 */
function normalizeRecipientKey(rawRecipient) {
  const key = String(rawRecipient || '').trim();
  if (!key) throw new Error('Enter an age1\u2026 public key.');
  if (SECRET_KEY_PATTERN.test(key)) {
    throw new Error('Never save a private key (AGE-SECRET-KEY-1\u2026) as a recipient. Paste an age1\u2026 public key instead.');
  }
  try {
    decodeRecipient(key);
  } catch {
    throw new Error('That is not a valid age1\u2026 public key. Check it for typos.');
  }
  return key;
}

/**
 * @param {unknown} raw
 * @returns {SavedRecipient | null}
 */
function cleanEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const record = /** @type {Record<string, unknown>} */ (raw);
  try {
    const name = normalizeName(record.name);
    const recipient = normalizeRecipientKey(record.recipient);
    const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim().slice(0, 64) : crypto.randomUUID();
    const createdAt = Number.isFinite(Number(record.createdAt)) && Number(record.createdAt) > 0
      ? Number(record.createdAt)
      : Date.now();
    return { id, name, recipient, createdAt };
  } catch {
    return null;
  }
}

/**
 * @param {string | null | undefined} file
 * @returns {{ version: number, recipients: SavedRecipient[] }}
 */
function load(file) {
  if (!file) return { version: VERSION, recipients: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const seenIds = new Set();
    const seenKeys = new Set();
    const rawList = Array.isArray(parsed?.recipients) ? parsed.recipients : [];
    /** @type {SavedRecipient[]} */
    const recipients = [];
    for (const item of rawList) {
      const cleaned = cleanEntry(item);
      if (!cleaned) continue;
      if (seenIds.has(cleaned.id) || seenKeys.has(cleaned.recipient)) continue;
      seenIds.add(cleaned.id);
      seenKeys.add(cleaned.recipient);
      recipients.push(cleaned);
      if (recipients.length >= MAX_RECIPIENTS) break;
    }
    return { version: VERSION, recipients };
  } catch {
    return { version: VERSION, recipients: [] };
  }
}

/**
 * @param {string | null | undefined} file
 * @param {{ recipients: SavedRecipient[] }} data
 */
function save(file, data) {
  if (!file) return;
  for (const item of data.recipients) {
    if (SECRET_KEY_PATTERN.test(item.recipient) || SECRET_KEY_PATTERN.test(item.name)) {
      throw new Error('Refusing to persist private key material.');
    }
    decodeRecipient(item.recipient);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const payload = `${JSON.stringify({ version: VERSION, recipients: data.recipients }, null, 2)}\n`;
  fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * @param {string | null | undefined} file
 * @returns {SavedRecipient[]}
 */
function list(file) {
  return load(file).recipients;
}

/**
 * @param {string | null | undefined} file
 * @param {{ name: string, recipient: string }} entry
 * @returns {SavedRecipient}
 */
function add(file, entry) {
  const name = normalizeName(entry?.name);
  const recipient = normalizeRecipientKey(entry?.recipient);
  const data = load(file);
  const byKey = data.recipients.find((r) => r.recipient === recipient);
  if (byKey) {
    throw new Error(`This public key is already saved as "${byKey.name}".`);
  }
  const byName = data.recipients.find((r) => r.name.toLowerCase() === name.toLowerCase());
  if (byName) {
    throw new Error(`A recipient named "${byName.name}" already exists.`);
  }
  if (data.recipients.length >= MAX_RECIPIENTS) {
    throw new Error(`Recipient limit (${MAX_RECIPIENTS}) reached.`);
  }
  /** @type {SavedRecipient} */
  const created = {
    id: crypto.randomUUID(),
    name,
    recipient,
    createdAt: Date.now(),
  };
  data.recipients.push(created);
  save(file, data);
  return created;
}

/**
 * @param {string | null | undefined} file
 * @param {string} id
 * @param {string} nextName
 * @returns {SavedRecipient}
 */
function rename(file, id, nextName) {
  const targetId = String(id || '').trim();
  const name = normalizeName(nextName);
  const data = load(file);
  const entry = data.recipients.find((r) => r.id === targetId);
  if (!entry) throw new Error('Recipient not found.');
  const conflict = data.recipients.find((r) => r.id !== targetId && r.name.toLowerCase() === name.toLowerCase());
  if (conflict) throw new Error(`A recipient named "${conflict.name}" already exists.`);
  entry.name = name;
  save(file, data);
  return entry;
}

/**
 * @param {string | null | undefined} file
 * @param {string} id
 * @returns {boolean}
 */
function remove(file, id) {
  const targetId = String(id || '').trim();
  if (!targetId) return false;
  const data = load(file);
  const before = data.recipients.length;
  data.recipients = data.recipients.filter((r) => r.id !== targetId);
  if (data.recipients.length === before) return false;
  save(file, data);
  return true;
}

/**
 * Resolves either an exact `age1…` public key or a case-insensitive saved recipient name.
 * Never resolves `AGE-SECRET-KEY-…` strings.
 * @param {string | null | undefined} file
 * @param {string} nameOrKey
 * @returns {{ id: string | null, name: string | null, recipient: string } | null}
 */
function resolve(file, nameOrKey) {
  const needle = String(nameOrKey || '').trim();
  if (!needle || SECRET_KEY_PATTERN.test(needle)) return null;
  const saved = list(file);
  const byExactKey = saved.find((r) => r.recipient === needle);
  if (byExactKey) return { id: byExactKey.id, name: byExactKey.name, recipient: byExactKey.recipient };
  const byName = saved.find((r) => r.name.toLowerCase() === needle.toLowerCase());
  if (byName) return { id: byName.id, name: byName.name, recipient: byName.recipient };
  try {
    decodeRecipient(needle);
    return { id: null, name: null, recipient: needle };
  } catch {
    return null;
  }
}

/**
 * Picks a non-colliding default name for "Me" ("Me", "Me (2)", "Me (3)", ...).
 * @param {string | null | undefined} file
 * @param {string} [baseName]
 */
function nextAvailableName(file, baseName = 'Me') {
  const saved = list(file);
  const names = new Set(saved.map((r) => r.name.toLowerCase()));
  if (!names.has(baseName.toLowerCase())) return baseName;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${baseName} (${i})`;
    if (!names.has(candidate.toLowerCase())) return candidate;
  }
  return `${baseName} (${Date.now().toString(36)})`;
}

/**
 * Convenience store wrapper bound to a `<sessionDir>/secure-recipients.json` path.
 * @param {string} fileOrSessionDir
 */
function createRecipientStore(fileOrSessionDir) {
  const file = fileOrSessionDir.endsWith('.json') ? fileOrSessionDir : path.join(fileOrSessionDir, 'secure-recipients.json');
  return {
    file,
    list: () => list(file),
    /** @param {{ name: string, recipient: string }} entry */
    add: (entry) => add(file, entry),
    /** @param {string} id @param {string} name */
    rename: (id, name) => rename(file, id, name),
    /** @param {string} id */
    remove: (id) => remove(file, id),
    /** @param {string} nameOrKey */
    resolve: (nameOrKey) => resolve(file, nameOrKey),
    /** @param {string} [baseName] */
    nextAvailableName: (baseName) => nextAvailableName(file, baseName),
  };
}

module.exports = {
  MAX_RECIPIENTS,
  recipientsFile,
  isSecretKey,
  truncateRecipient,
  list,
  add,
  rename,
  remove,
  resolve,
  nextAvailableName,
  createRecipientStore,
};
