'use strict';

// Local @person contact registry persisted in `<sessionDir>/contacts.json`.
// Powers @person autocomplete and host-owned "share with @Person" post-turn confirmation bars.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const VERSION = 1;
const MAX_CONTACTS = 200;

function normalizeHandle(raw) {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function cleanEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const handle = normalizeHandle(raw.handle || raw.name);
  if (!handle) return null;
  const name = String(raw.name || handle).trim().slice(0, 80);
  const email = typeof raw.email === 'string' ? raw.email.trim().slice(0, 120) : '';
  const channel = typeof raw.channel === 'string' ? raw.channel.trim().slice(0, 40) : 'share-file';
  const note = typeof raw.note === 'string' ? raw.note.trim().slice(0, 160) : '';
  // People & Agents: a contact is a co-worker (`person`) or a 24/7 vendor agent (`agent`, e.g. vendor `openai-dots`).
  const kind = raw.kind === 'agent' ? 'agent' : 'person';
  const vendor = kind === 'agent' && typeof raw.vendor === 'string' ? raw.vendor.trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32) : '';
  const color = typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color.toLowerCase() : '';
  return {
    id: String(raw.id || crypto.randomUUID()),
    handle,
    name: name || handle,
    ...(email ? { email } : {}),
    channel: channel || 'share-file',
    ...(note ? { note } : {}),
    kind,
    ...(vendor ? { vendor } : {}),
    ...(color ? { color } : {}),
    createdAt: Number(raw.createdAt) || Date.now(),
  };
}

function load(file) {
  if (!file) return { version: VERSION, contacts: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const seen = new Set();
    const contacts = (Array.isArray(parsed?.contacts) ? parsed.contacts : [])
      .map(cleanEntry)
      .filter((c) => c && !seen.has(c.handle.toLowerCase()) && seen.add(c.handle.toLowerCase()))
      .slice(0, MAX_CONTACTS);
    return { version: VERSION, contacts };
  } catch {
    return { version: VERSION, contacts: [] };
  }
}

function save(file, data) {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: VERSION, contacts: data.contacts }, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

function list(file) {
  return load(file).contacts;
}

function add(file, entry) {
  const cleaned = cleanEntry(entry);
  if (!cleaned) throw new Error('Enter a valid contact handle or name.');
  const data = load(file);
  const low = cleaned.handle.toLowerCase();
  const idx = data.contacts.findIndex((c) => c.handle.toLowerCase() === low);
  if (idx >= 0) {
    if (data.contacts[idx].kind !== cleaned.kind) throw new Error('That handle belongs to another contact. Choose a different name.');
    data.contacts[idx] = { ...data.contacts[idx], ...cleaned, id: data.contacts[idx].id };
  } else {
    if (data.contacts.length >= MAX_CONTACTS) throw new Error(`Contact limit (${MAX_CONTACTS}) reached.`);
    data.contacts.push(cleaned);
  }
  save(file, data);
  return idx >= 0 ? data.contacts[idx] : cleaned;
}

function remove(file, idOrHandle) {
  const needle = String(idOrHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!needle) return false;
  const data = load(file);
  const before = data.contacts.length;
  data.contacts = data.contacts.filter((c) => c.id !== idOrHandle && c.handle.toLowerCase() !== needle);
  if (data.contacts.length !== before) {
    save(file, data);
    return true;
  }
  return false;
}

function findByHandle(file, handle) {
  const needle = normalizeHandle(handle).toLowerCase();
  if (!needle) return null;
  return list(file).find((c) => c.handle.toLowerCase() === needle || c.name.toLowerCase() === needle) || null;
}

module.exports = {
  normalizeHandle,
  list,
  add,
  remove,
  findByHandle,
  MAX_CONTACTS,
};
