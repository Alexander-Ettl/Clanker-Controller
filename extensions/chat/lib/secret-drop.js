// @ts-check
'use strict';

// SECRET-01 · Secret Drop vault, output scrubber, audited process runner, and metadata store.
// Security invariants:
//   1. Secret values live ONLY in VS Code SecretStorage (OS keychain) under `clanker.secretDrop.v1.<NAME>`.
//   2. `<sessionDir>/secret-drop-meta.json` stores ONLY non-secret metadata & append-only audit entries (atomic 0o600).
//   3. Every process execution requires explicit per-use editor approval and injects env[NAME] ONLY into that child.
//   4. stdout, stderr, and error text are scrubbed of the raw value + encoded variants + generic secret patterns before returning.

const { spawn: nodeSpawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { redactSecrets } = require('./share-redact');

const SECRET_KEY_PREFIX = 'clanker.secretDrop.v1.';
const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const META_FILENAME = 'secret-drop-meta.json';
const MAX_AUDIT_ENTRIES = 200;
const MAX_SECRET_BYTES = 64 * 1024;
const MAX_DESCRIPTION_CHARS = 160;
const MAX_COMMAND_CHARS = 240;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 600_000;

/** Dangerous environment variables that must never be overridden via Secret Drop. */
const RESERVED_ENV_NAMES = new Set([
  'PATH',
  'HOME',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'NODE_OPTIONS',
  'PYTHONPATH',
  'IFS',
  'SHELL',
  'USER',
  'COMSPEC',
  'PATHEXT',
]);

const RESERVED_ENV_PREFIXES = ['DYLD_'];

/**
 * @typedef {{
 *   get: (key: string) => Promise<string | undefined> | string | undefined,
 *   store: (key: string, value: string) => Promise<void> | void,
 *   delete: (key: string) => Promise<void> | void,
 * }} SecretStorageLike
 */

/**
 * @typedef {{
 *   name: string,
 *   description?: string,
 *   createdAt: number,
 *   lastUsedAt?: number,
 *   useCount: number,
 * }} SecretMeta
 */

/**
 * @typedef {'approved' | 'denied' | 'revoked' | 'error'} AuditOutcome
 */

/**
 * @typedef {{
 *   at: number,
 *   name: string,
 *   command: string,
 *   outcome: AuditOutcome,
 *   exitCode?: number,
 *   chatId?: string,
 * }} AuditEntry
 */

/**
 * @typedef {{
 *   version: number,
 *   secrets: Record<string, SecretMeta>,
 *   audit: AuditEntry[],
 * }} MetaStoreData
 */

/**
 * @typedef {{
 *   name: string,
 *   command: string,
 *   argv: string[],
 *   cwd: string,
 * }} ApprovalRequest
 */

/**
 * @typedef {{
 *   ok: boolean,
 *   outcome: AuditOutcome,
 *   exitCode: number,
 *   stdout: string,
 *   stderr: string,
 *   error?: string,
 *   auditEntry: AuditEntry,
 * }} RunSecretResult
 */

/**
 * Normalizes user input into a candidate uppercase secret name (for UI inputs).
 * Does not bypass `validateSecretName`.
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeSecretName(raw) {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
}

/**
 * Checks whether a secret name is reserved / dangerous as an env var.
 * @param {string} name
 * @returns {boolean}
 */
function isReservedEnvName(name) {
  if (RESERVED_ENV_NAMES.has(name)) return true;
  for (const prefix of RESERVED_ENV_PREFIXES) {
    if (name.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * Strictly validates a Secret Drop name (`/^[A-Z][A-Z0-9_]{1,63}$/`, non-reserved).
 * @param {unknown} raw
 * @returns {{ ok: true, name: string } | { ok: false, error: string }}
 */
function validateSecretName(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Secret name must be a string.' };
  }
  if (!SECRET_NAME_RE.test(raw)) {
    return {
      ok: false,
      error: 'Secret name must be 2-64 characters of A-Z, 0-9, and _, starting with A-Z (e.g. WINDOWS_VM_PW).',
    };
  }
  if (isReservedEnvName(raw)) {
    return {
      ok: false,
      error: `Secret name "${raw}" is reserved and cannot be used as an environment variable.`,
    };
  }
  return { ok: true, name: raw };
}

/**
 * Returns the namespaced VS Code SecretStorage key for a validated secret name.
 * @param {string} name
 * @returns {string}
 */
function secretStorageKey(name) {
  const check = validateSecretName(name);
  if (!check.ok) throw new Error(check.error);
  return `${SECRET_KEY_PREFIX}${check.name}`;
}

/**
 * Resolves the metadata JSON path from either `metaFile` or `sessionDir`.
 * @param {{ sessionDir?: string | null, metaFile?: string | null }} opts
 * @returns {string}
 */
function metaFilePath({ sessionDir, metaFile } = {}) {
  if (metaFile && typeof metaFile === 'string') return path.resolve(metaFile);
  if (sessionDir && typeof sessionDir === 'string') return path.join(path.resolve(sessionDir), META_FILENAME);
  throw new Error('Secret Drop requires sessionDir or metaFile.');
}

/** @returns {MetaStoreData} */
function emptyStore() {
  return { version: 1, secrets: {}, audit: [] };
}

/**
 * Sanitizes a secret metadata entry so only safe non-secret fields are ever kept.
 * @param {string} key
 * @param {any} raw
 * @returns {SecretMeta | null}
 */
function sanitizeMetaEntry(key, raw) {
  const check = validateSecretName(raw?.name ?? key);
  if (!check.ok) return null;
  const createdAt = Number.isFinite(Number(raw?.createdAt)) ? Number(raw.createdAt) : Date.now();
  const useCount = Number.isFinite(Number(raw?.useCount)) && Number(raw.useCount) >= 0 ? Math.floor(Number(raw.useCount)) : 0;
  /** @type {SecretMeta} */
  const clean = {
    name: check.name,
    createdAt,
    useCount,
  };
  const desc = typeof raw?.description === 'string' ? raw.description.trim().slice(0, MAX_DESCRIPTION_CHARS) : '';
  if (desc) clean.description = desc;
  if (Number.isFinite(Number(raw?.lastUsedAt)) && Number(raw.lastUsedAt) > 0) {
    clean.lastUsedAt = Number(raw.lastUsedAt);
  }
  return clean;
}

/**
 * Sanitizes an audit entry so only allowed fields are ever persisted.
 * @param {any} raw
 * @returns {AuditEntry | null}
 */
function sanitizeAuditEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const outcome = raw.outcome;
  if (outcome !== 'approved' && outcome !== 'denied' && outcome !== 'revoked' && outcome !== 'error') {
    return null;
  }
  const name = typeof raw.name === 'string' ? raw.name.slice(0, 64) : '';
  if (!name) return null;
  const at = Number.isFinite(Number(raw.at)) ? Number(raw.at) : Date.now();
  const command = typeof raw.command === 'string'
    ? redactSecrets(raw.command).slice(0, MAX_COMMAND_CHARS)
    : '';
  /** @type {AuditEntry} */
  const clean = { at, name, command, outcome };
  if (typeof raw.exitCode === 'number' && Number.isFinite(raw.exitCode)) {
    clean.exitCode = Math.trunc(raw.exitCode);
  }
  if (typeof raw.chatId === 'string' && raw.chatId.trim()) {
    clean.chatId = raw.chatId.trim().slice(0, 128);
  }
  return clean;
}

/**
 * Reads and sanitizes `<sessionDir>/secret-drop-meta.json`.
 * @param {string} filePath
 * @returns {MetaStoreData}
 */
function readMetaStore(filePath) {
  try {
    if (!fs.existsSync(filePath)) return emptyStore();
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!raw || typeof raw !== 'object') return emptyStore();
    /** @type {Record<string, SecretMeta>} */
    const secrets = {};
    if (raw.secrets && typeof raw.secrets === 'object' && !Array.isArray(raw.secrets)) {
      for (const [k, v] of Object.entries(raw.secrets)) {
        const clean = sanitizeMetaEntry(k, v);
        if (clean) secrets[clean.name] = clean;
      }
    }
    /** @type {AuditEntry[]} */
    const audit = [];
    if (Array.isArray(raw.audit)) {
      for (const item of raw.audit) {
        const clean = sanitizeAuditEntry(item);
        if (clean) audit.push(clean);
      }
    }
    return {
      version: 1,
      secrets,
      audit: audit.slice(-MAX_AUDIT_ENTRIES),
    };
  } catch {
    return emptyStore();
  }
}

/**
 * Atomically writes `<sessionDir>/secret-drop-meta.json` with `0o600` permissions on POSIX.
 * @param {string} filePath
 * @param {MetaStoreData} data
 */
function writeMetaStore(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const payload = `${JSON.stringify({
    version: 1,
    secrets: data.secrets,
    audit: data.audit.slice(-MAX_AUDIT_ENTRIES),
  }, null, 2)}\n`;
  fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(tmp, 0o600); } catch { /* ignore */ }
  }
  fs.renameSync(tmp, filePath);
  if (process.platform !== 'win32') {
    try { fs.chmodSync(filePath, 0o600); } catch { /* ignore */ }
  }
}

/**
 * Appends one sanitized audit entry to the bounded audit log on disk.
 * @param {string} filePath
 * @param {AuditEntry} entry
 * @returns {AuditEntry}
 */
function appendAuditEntry(filePath, entry) {
  const store = readMetaStore(filePath);
  const clean = sanitizeAuditEntry(entry);
  if (!clean) throw new Error('Invalid Secret Drop audit entry.');
  store.audit.push(clean);
  if (store.audit.length > MAX_AUDIT_ENTRIES) {
    store.audit = store.audit.slice(-MAX_AUDIT_ENTRIES);
  }
  writeMetaStore(filePath, store);
  return clean;
}

/**
 * Formats an argv array into a compact display command string (for approval & audit).
 * @param {string[]} argv
 * @returns {string}
 */
function formatCommandForDisplay(argv) {
  return argv
    .map((part) => {
      const s = String(part);
      if (!s) return '""';
      return /[\s"'\\]/.test(s) ? JSON.stringify(s) : s;
    })
    .join(' ')
    .slice(0, MAX_COMMAND_CHARS);
}

/**
 * Escapes a literal string for use in a RegExp.
 * @param {string} value
 * @returns {string}
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Builds candidate secret representations (raw, trimmed, multiline segments, base64, base64url, URL-encoded)
 * sorted longest-first so replacements never leave fragments behind.
 * @param {string} secretValue
 * @returns {string[]}
 */
function buildSecretVariants(secretValue) {
  if (typeof secretValue !== 'string' || !secretValue.length) return [];
  const candidates = new Set();
  /** @param {string} variant @param {number} [minLen] */
  const add = (variant, minLen = 1) => {
    if (typeof variant === 'string' && variant.length >= minLen) {
      candidates.add(variant);
    }
  };

  add(secretValue, 1);
  const trimmed = secretValue.trim();
  if (trimmed && trimmed !== secretValue) {
    add(trimmed, Math.min(4, trimmed.length));
  }

  const baseSources = trimmed && trimmed !== secretValue ? [secretValue, trimmed] : [secretValue];
  for (const src of baseSources) {
    const minEncoded = src.length >= 3 ? 4 : 1;
    // Standard base64 & unpadded base64 & base64url
    const b64 = Buffer.from(src, 'utf8').toString('base64');
    add(b64, minEncoded);
    const b64NoPad = b64.replace(/=+$/g, '');
    if (b64NoPad.length >= 6) add(b64NoPad, 6);
    const b64Url = Buffer.from(src, 'utf8').toString('base64url');
    if (b64Url.length >= 6) add(b64Url, 6);

    // URL-encoded variants (%20 and + form encoding)
    try {
      const uri = encodeURIComponent(src);
      add(uri, minEncoded);
      const uriPlus = uri.replace(/%20/g, '+');
      add(uriPlus, minEncoded);
      // Lowercase hex escapes variant (some tools emit %2f instead of %2F)
      const uriLower = uri.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
      add(uriLower, minEncoded);
    } catch { /* ignore malformed surrogate */ }

    // JSON-escaped string body (e.g. if secret contains quotes or backslashes)
    const jsonInner = JSON.stringify(src).slice(1, -1);
    if (jsonInner !== src) add(jsonInner, minEncoded);
  }

  // Multiline secrets: also scrub individual substantial lines (>= 6 chars)
  if (secretValue.includes('\n') || secretValue.includes('\r')) {
    for (const line of secretValue.split(/\r?\n/)) {
      const t = line.trim();
      if (t.length >= 6) {
        add(t, 6);
        add(Buffer.from(t, 'utf8').toString('base64'), 8);
        try { add(encodeURIComponent(t), 6); } catch { /* ignore */ }
      }
    }
  }

  return [...candidates].sort((a, b) => b.length - a.length);
}

/**
 * Scrubs every occurrence of a secret value (raw, trimmed, URL-encoded, base64, JSON-escaped)
 * replacing it with `[REDACTED:<NAME>]`, and also runs `share-redact.js` secret pattern redaction.
 * @param {string} text
 * @param {string} secretValue
 * @param {string} secretName
 * @param {{ useShareRedact?: boolean }} [options]
 * @returns {string}
 */
function scrubSecretOutput(text, secretValue, secretName, { useShareRedact = true } = {}) {
  let out = String(text ?? '');
  if (!out) return '';
  const tag = `[REDACTED:${secretName}]`;
  const variants = buildSecretVariants(secretValue);
  if (variants.length) {
    const pattern = new RegExp(variants.map(escapeRegExp).join('|'), 'g');
    out = out.replace(pattern, tag);
  }
  if (useShareRedact) {
    out = redactSecrets(out);
  }
  return out;
}

/**
 * Stores a secret value in VS Code SecretStorage and updates non-secret metadata on disk.
 * Never writes the secret value to disk or returns it.
 * @param {{
 *   secrets: SecretStorageLike,
 *   sessionDir?: string | null,
 *   metaFile?: string | null,
 *   name: string,
 *   value: string,
 *   description?: string,
 * }} opts
 * @returns {Promise<SecretMeta>}
 */
async function setSecret({ secrets, sessionDir, metaFile, name, value, description = '' }) {
  if (!secrets || typeof secrets.store !== 'function') {
    throw new Error('VS Code SecretStorage is unavailable.');
  }
  const check = validateSecretName(name);
  if (!check.ok) throw new Error(check.error);
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('Secret value must be a non-empty string.');
  }
  if (Buffer.byteLength(value, 'utf8') > MAX_SECRET_BYTES) {
    throw new Error(`Secret value exceeds the ${Math.round(MAX_SECRET_BYTES / 1024)} KiB limit.`);
  }
  const key = secretStorageKey(check.name);
  await secrets.store(key, value);

  const filePath = metaFilePath({ sessionDir, metaFile });
  const store = readMetaStore(filePath);
  const existing = store.secrets[check.name];
  const cleanDesc = typeof description === 'string' ? description.trim().slice(0, MAX_DESCRIPTION_CHARS) : '';
  /** @type {SecretMeta} */
  const meta = {
    name: check.name,
    createdAt: existing?.createdAt || Date.now(),
    useCount: existing?.useCount || 0,
  };
  if (cleanDesc) meta.description = cleanDesc;
  else if (existing?.description && description === undefined) meta.description = existing.description;
  if (existing?.lastUsedAt) meta.lastUsedAt = existing.lastUsedAt;

  store.secrets[check.name] = meta;
  writeMetaStore(filePath, store);
  return { ...meta };
}

/**
 * Lists stored Secret Drop metadata entries (never reads or returns secret values).
 * @param {{ sessionDir?: string | null, metaFile?: string | null }} opts
 * @returns {SecretMeta[]}
 */
function listSecrets({ sessionDir, metaFile } = {}) {
  const filePath = metaFilePath({ sessionDir, metaFile });
  const store = readMetaStore(filePath);
  return Object.values(store.secrets)
    .map((m) => ({ ...m }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Revokes a secret from VS Code SecretStorage, removes its metadata, and appends a `'revoked'` audit entry.
 * @param {{
 *   secrets: SecretStorageLike,
 *   sessionDir?: string | null,
 *   metaFile?: string | null,
 *   name: string,
 *   chatId?: string,
 *   onAudit?: (entry: AuditEntry) => void,
 * }} opts
 * @returns {Promise<{ revoked: boolean, name: string, auditEntry: AuditEntry }>}
 */
async function revokeSecret({ secrets, sessionDir, metaFile, name, chatId, onAudit }) {
  if (!secrets || typeof secrets.delete !== 'function') {
    throw new Error('VS Code SecretStorage is unavailable.');
  }
  const check = validateSecretName(name);
  if (!check.ok) throw new Error(check.error);

  await secrets.delete(secretStorageKey(check.name));

  const filePath = metaFilePath({ sessionDir, metaFile });
  const store = readMetaStore(filePath);
  const existed = Boolean(store.secrets[check.name]);
  delete store.secrets[check.name];
  /** @type {AuditEntry} */
  const entry = {
    at: Date.now(),
    name: check.name,
    command: '',
    outcome: 'revoked',
    ...(chatId ? { chatId } : {}),
  };
  store.audit.push(entry);
  if (store.audit.length > MAX_AUDIT_ENTRIES) {
    store.audit = store.audit.slice(-MAX_AUDIT_ENTRIES);
  }
  writeMetaStore(filePath, store);
  try { onAudit?.(entry); } catch { /* ignore */ }
  return { revoked: existed, name: check.name, auditEntry: entry };
}

/**
 * Returns the bounded append-only audit log (oldest to newest; pass `limit` to take the latest N).
 * @param {{ sessionDir?: string | null, metaFile?: string | null, limit?: number }} opts
 * @returns {AuditEntry[]}
 */
function getAuditLog({ sessionDir, metaFile, limit } = {}) {
  const filePath = metaFilePath({ sessionDir, metaFile });
  const store = readMetaStore(filePath);
  const list = store.audit.map((e) => ({ ...e }));
  if (typeof limit === 'number' && Number.isFinite(limit) && limit > 0) {
    return list.slice(-Math.floor(limit));
  }
  return list;
}

/**
 * Runs a single child command with the requested secret injected ONLY into that child's `env[name]`.
 * Enforces strict name validation, per-use approval, timeout, output scrubbing, and audit logging.
 * @param {{
 *   secrets: SecretStorageLike,
 *   sessionDir?: string | null,
 *   metaFile?: string | null,
 *   name: string,
 *   argv: string[],
 *   cwd?: string,
 *   approve: (req: ApprovalRequest) => Promise<boolean> | boolean,
 *   spawnImpl?: typeof nodeSpawn,
 *   timeoutMs?: number,
 *   chatId?: string,
 *   onAudit?: (entry: AuditEntry) => void,
 * }} opts
 * @returns {Promise<RunSecretResult>}
 */
async function runWithSecret({
  secrets,
  sessionDir,
  metaFile,
  name,
  argv,
  cwd = process.cwd(),
  approve,
  spawnImpl = nodeSpawn,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  chatId,
  onAudit,
}) {
  const check = validateSecretName(name);
  if (!check.ok) {
    throw new Error(check.error);
  }
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((a) => typeof a === 'string') || !argv[0].trim()) {
    throw new Error('Command argv must be a non-empty array of strings.');
  }
  if (!secrets || typeof secrets.get !== 'function') {
    throw new Error('VS Code SecretStorage is unavailable.');
  }
  if (typeof approve !== 'function') {
    throw new Error('Per-use approval callback is required.');
  }

  const filePath = metaFilePath({ sessionDir, metaFile });
  const resolvedCwd = path.resolve(cwd || process.cwd());
  const command = formatCommandForDisplay(argv);
  const safeTimeout = Math.min(MAX_TIMEOUT_MS, Math.max(1_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

  const value = await secrets.get(secretStorageKey(check.name));
  if (typeof value !== 'string' || value.length === 0) {
    const auditEntry = appendAuditEntry(filePath, {
      at: Date.now(),
      name: check.name,
      command,
      outcome: 'error',
      exitCode: 1,
      ...(chatId ? { chatId } : {}),
    });
    try { onAudit?.(auditEntry); } catch { /* ignore */ }
    return {
      ok: false,
      outcome: 'error',
      exitCode: 1,
      stdout: '',
      stderr: '',
      error: `Secret "${check.name}" is not stored in Secret Drop.`,
      auditEntry,
    };
  }

  let approved = false;
  try {
    approved = (await approve({
      name: check.name,
      command,
      argv: [...argv],
      cwd: resolvedCwd,
    })) === true;
  } catch {
    approved = false;
  }

  if (!approved) {
    const auditEntry = appendAuditEntry(filePath, {
      at: Date.now(),
      name: check.name,
      command,
      outcome: 'denied',
      exitCode: 126,
      ...(chatId ? { chatId } : {}),
    });
    try { onAudit?.(auditEntry); } catch { /* ignore */ }
    return {
      ok: false,
      outcome: 'denied',
      exitCode: 126,
      stdout: '',
      stderr: '',
      error: `Use of secret "${check.name}" was denied.`,
      auditEntry,
    };
  }

  // Build isolated child environment: copy current env and set ONLY this secret.
  const childEnv = { ...process.env, [check.name]: value };
  const [bin, ...args] = argv;

  /** @type {{ stdout: string, stderr: string, exitCode: number, spawnError: string, timedOut: boolean }} */
  const execResult = await new Promise((resolve) => {
    let stdoutChunks = '';
    let stderrChunks = '';
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let settled = false;

    /** @param {{ stdout: string, stderr: string, exitCode: number, spawnError: string, timedOut: boolean }} result */
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let child;
    try {
      child = spawnImpl(bin, args, {
        cwd: resolvedCwd,
        env: childEnv,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      finish({
        stdout: '',
        stderr: '',
        exitCode: 1,
        spawnError: err instanceof Error ? err.message : String(err),
        timedOut: false,
      });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, safeTimeout);
    timer.unref?.();

    child.stdout?.on('data', (chunk) => {
      if (stdoutTruncated) return;
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      if (Buffer.byteLength(stdoutChunks, 'utf8') + Buffer.byteLength(text, 'utf8') > MAX_OUTPUT_BYTES) {
        stdoutTruncated = true;
        stdoutChunks += '\n[Secret Drop: stdout truncated at 1 MiB]\n';
        return;
      }
      stdoutChunks += text;
    });

    child.stderr?.on('data', (chunk) => {
      if (stderrTruncated) return;
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      if (Buffer.byteLength(stderrChunks, 'utf8') + Buffer.byteLength(text, 'utf8') > MAX_OUTPUT_BYTES) {
        stderrTruncated = true;
        stderrChunks += '\n[Secret Drop: stderr truncated at 1 MiB]\n';
        return;
      }
      stderrChunks += text;
    });

    child.on('error', (err) => {
      finish({
        stdout: stdoutChunks,
        stderr: stderrChunks,
        exitCode: 1,
        spawnError: err instanceof Error ? err.message : String(err),
        timedOut,
      });
    });

    child.on('close', (code, signal) => {
      const exitCode = typeof code === 'number' ? code : (timedOut ? 124 : (signal ? 128 : 1));
      finish({
        stdout: stdoutChunks,
        stderr: stderrChunks,
        exitCode,
        spawnError: timedOut ? `Command timed out after ${safeTimeout}ms.` : '',
        timedOut,
      });
    });
  });

  // Always scrub stdout, stderr, and any error message BEFORE returning to caller/model.
  const scrubbedStdout = scrubSecretOutput(execResult.stdout, value, check.name);
  const scrubbedStderr = scrubSecretOutput(execResult.stderr, value, check.name);
  const scrubbedError = execResult.spawnError ? scrubSecretOutput(execResult.spawnError, value, check.name) : '';

  const hadExecError = Boolean(execResult.spawnError || execResult.timedOut);
  /** @type {AuditOutcome} */
  const outcome = hadExecError ? 'error' : 'approved';

  const store = readMetaStore(filePath);
  const now = Date.now();
  const prevMeta = store.secrets[check.name] || { name: check.name, createdAt: now, useCount: 0 };
  store.secrets[check.name] = {
    ...prevMeta,
    name: check.name,
    lastUsedAt: now,
    useCount: (prevMeta.useCount || 0) + 1,
  };
  /** @type {AuditEntry} */
  const auditEntry = {
    at: now,
    name: check.name,
    command,
    outcome,
    exitCode: execResult.exitCode,
    ...(chatId ? { chatId } : {}),
  };
  store.audit.push(auditEntry);
  if (store.audit.length > MAX_AUDIT_ENTRIES) {
    store.audit = store.audit.slice(-MAX_AUDIT_ENTRIES);
  }
  writeMetaStore(filePath, store);
  try { onAudit?.(auditEntry); } catch { /* ignore */ }

  return {
    ok: !hadExecError,
    outcome,
    exitCode: execResult.exitCode,
    stdout: scrubbedStdout,
    stderr: scrubbedStderr,
    ...(scrubbedError ? { error: scrubbedError } : {}),
    auditEntry,
  };
}

/**
 * Formats the safe composer reference string containing ONLY the secret name (never the value).
 * @param {string} name
 * @returns {string}
 */
function formatSafeChatReference(name) {
  const check = validateSecretName(name);
  if (!check.ok) throw new Error(check.error);
  return `Secret \`${check.name}\` stored in Secret Drop (use \`clanker-secret run ${check.name} -- <command>\`)`;
}

module.exports = {
  SECRET_KEY_PREFIX,
  SECRET_NAME_RE,
  RESERVED_ENV_NAMES,
  RESERVED_ENV_PREFIXES,
  META_FILENAME,
  MAX_AUDIT_ENTRIES,
  MAX_SECRET_BYTES,
  normalizeSecretName,
  isReservedEnvName,
  validateSecretName,
  secretStorageKey,
  metaFilePath,
  scrubSecretOutput,
  formatSafeChatReference,
  setSecret,
  listSecrets,
  revokeSecret,
  getAuditLog,
  runWithSecret,
};
