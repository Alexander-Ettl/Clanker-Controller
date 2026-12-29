'use strict';

// Zero-knowledge end-to-end encrypted (E2EE) API key vault synced via the Clanker hub.
// The hub stores only an opaque AES-256-GCM ciphertext envelope (vault.json) with optimistic
// concurrency (baseRev). Key derivation (scrypt) and encryption/decryption happen exclusively
// on the user's machines; the derived key is cached in each machine's native OS keychain via
// VS Code SecretStorage so the passphrase is only entered once per computer.
//
// Strictly syncs user-owned API keys (Gemini/Neon pool, Groq, Cloudflare Workers AI,
// Artificial Analysis, Custom OpenAI-compatible provider). OAuth/subscription CLI sessions,
// SSH keys, Telegram bot tokens, and local security policies never enter the vault.

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');

type Json = Record<string, any>;

const VAULT_KDF = 'scrypt-32768-8-1';
const VAULT_AAD = Buffer.from('clanker-vault-v1', 'utf8');
const VAULT_KEY_SECRET = 'clanker.vaultKey.v1';
const MIN_PASSPHRASE_LEN = 8;
const POLL_MS = 60_000;
const RETRY_MAX_MS = 300_000;
const FOCUS_COOLDOWN_MS = 15_000;
const DEBOUNCE_PUSH_MS = 500;
const ANSWER_MS = 15_000;
const MAX_CONFLICT_RETRIES = 3;

const SYNCED_SECRET_KEYS = [
  'groqApiKey',
  'routingCloudflareAccount',
  'routingCloudflareToken',
  'routingArtificialAnalysisKey',
  'customOpenAiApiKey',
] as const;

const GEMINI_SECRET_PREFIX = 'geminiApiKey.';

interface VaultSecretEntry {
  value: string | null;
  at: number;
  device: string;
}

interface GeminiPoolPortable {
  enabled: boolean;
  allowAutomation: boolean;
  priority: string;
  autoSwitch: boolean;
  capUsd: number;
  period: string;
  keys: Json[];
}

interface VaultPlaintext {
  version: 1;
  secrets: Record<string, VaultSecretEntry>;
  geminiPool?: {
    value: GeminiPoolPortable | null;
    at: number;
    device: string;
  };
}

interface VaultEnvelope {
  rev?: number;
  kdf: string;
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
  keyCount: number;
  updatedAt: number;
  device?: string;
  computer?: string;
}

type VaultStateKind = 'off' | 'unsupported' | 'not_setup' | 'locked' | 'unlocked';

interface VaultStatus {
  state: VaultStateKind;
  rev: number;
  keyCount: number;
  at: number;
  updatedBy: string;
  busy: boolean;
  problem: string;
}

function deriveVaultKey(passphrase: string, salt: Buffer): Buffer {
  return crypto.scryptSync(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

function encryptVault(plaintext: VaultPlaintext, key: Buffer, salt: Buffer, meta: { keyCount: number; device: string }): VaultEnvelope {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(VAULT_AAD);
  const raw = Buffer.from(JSON.stringify(plaintext), 'utf8');
  const encrypted = Buffer.concat([cipher.update(raw), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    kdf: VAULT_KDF,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
    keyCount: meta.keyCount,
    updatedAt: Date.now(),
    device: meta.device,
  };
}

function decryptVault(envelope: VaultEnvelope, key: Buffer): VaultPlaintext {
  if (!envelope || typeof envelope !== 'object') throw new Error('Invalid vault envelope.');
  const iv = Buffer.from(String(envelope.iv || ''), 'base64');
  const tag = Buffer.from(String(envelope.tag || ''), 'base64');
  const ciphertext = Buffer.from(String(envelope.ciphertext || ''), 'base64');
  if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length) {
    throw new Error('Corrupted vault envelope.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(VAULT_AAD);
  decipher.setAuthTag(tag);
  let text: string;
  try {
    text = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Wrong vault passphrase.');
  }
  let parsed: Json;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Vault payload could not be parsed.');
  }
  if (!parsed || parsed.version !== 1 || !parsed.secrets || typeof parsed.secrets !== 'object') {
    throw new Error('Unsupported vault payload format.');
  }
  return parsed as VaultPlaintext;
}

function extractPortableGeminiPool(raw: Json | null | undefined): GeminiPoolPortable | null {
  if (!raw || typeof raw !== 'object') return null;
  const keys = Array.isArray(raw.keys)
    ? raw.keys.filter((k: Json) => k?.id && typeof k.label === 'string').map((k: Json) => ({
        id: String(k.id),
        label: String(k.label),
        ...(k.hint ? { hint: String(k.hint) } : {}),
        ...(k.accountId ? { accountId: String(k.accountId) } : {}),
        ...(k.googleCap && typeof k.googleCap === 'object' ? { googleCap: k.googleCap } : {}),
      }))
    : [];
  if (!keys.length && !raw.enabled) return null;
  return {
    enabled: raw.enabled === true,
    allowAutomation: raw.allowAutomation === true,
    priority: typeof raw.priority === 'string' ? raw.priority : 'auto',
    autoSwitch: raw.autoSwitch !== false,
    capUsd: typeof raw.capUsd === 'number' && Number.isFinite(raw.capUsd) && raw.capUsd > 0 ? raw.capUsd : 8,
    period: raw.period === 'week' ? 'week' : 'month',
    keys,
  };
}

function isAllowedVaultKey(key: string): boolean {
  if ((SYNCED_SECRET_KEYS as readonly string[]).includes(key)) return true;
  return key.startsWith(GEMINI_SECRET_PREFIX) && /^geminiApiKey\.[A-Za-z0-9_-]{1,64}$/.test(key);
}

function pickNewer<T>(
  a: { value: T; at: number; device: string } | undefined,
  b: { value: T; at: number; device: string } | undefined,
): { winner: 'a' | 'b'; entry: { value: T; at: number; device: string } } | null {
  if (!a && !b) return null;
  if (a && !b) return { winner: 'a', entry: a };
  if (!a && b) return { winner: 'b', entry: b };
  const av = a!;
  const bv = b!;
  if (av.at !== bv.at) return av.at > bv.at ? { winner: 'a', entry: av } : { winner: 'b', entry: bv };
  const aHas = av.value !== null && av.value !== '';
  const bHas = bv.value !== null && bv.value !== '';
  if (aHas !== bHas) return aHas ? { winner: 'a', entry: av } : { winner: 'b', entry: bv };
  return String(av.device || '') >= String(bv.device || '') ? { winner: 'a', entry: av } : { winner: 'b', entry: bv };
}

function countConfiguredKeys(plain: VaultPlaintext): number {
  let count = 0;
  const s = plain.secrets || {};
  if (s.groqApiKey?.value) count += 1;
  if (s.routingCloudflareAccount?.value && s.routingCloudflareToken?.value) count += 1;
  if (s.routingArtificialAnalysisKey?.value) count += 1;
  if (s.customOpenAiApiKey?.value) count += 1;
  const geminiKeys = plain.geminiPool?.value?.keys || [];
  for (const k of geminiKeys) {
    if (k?.id && s[`${GEMINI_SECRET_PREFIX}${k.id}`]?.value) count += 1;
  }
  return count;
}

/** Per-key LWW merge between local secrets and decrypted remote vault. */
function mergeVaultPlaintext(
  local: VaultPlaintext,
  remote: VaultPlaintext | null,
): {
  merged: VaultPlaintext;
  applySecrets: Record<string, string | null>;
  applyGeminiPool: GeminiPoolPortable | null | undefined;
  needsUpload: boolean;
} {
  if (!remote) {
    return {
      merged: local,
      applySecrets: {},
      applyGeminiPool: undefined,
      needsUpload: true,
    };
  }

  const mergedSecrets: Record<string, VaultSecretEntry> = {};
  const applySecrets: Record<string, string | null> = {};
  let needsUpload = false;

  const allKeys = new Set<string>([
    ...Object.keys(local.secrets || {}),
    ...Object.keys(remote.secrets || {}),
  ]);

  for (const key of allKeys) {
    if (!isAllowedVaultKey(key)) continue;
    const loc = local.secrets?.[key];
    const rem = remote.secrets?.[key];
    const chosen = pickNewer(loc, rem);
    if (!chosen) continue;
    mergedSecrets[key] = chosen.entry;
    if (chosen.winner === 'b') {
      if ((loc?.value ?? null) !== (rem?.value ?? null)) {
        applySecrets[key] = rem?.value ?? null;
      }
    } else if ((loc?.value ?? null) !== (rem?.value ?? null) || (loc?.at || 0) > (rem?.at || 0)) {
      needsUpload = true;
    }
  }

  let mergedGeminiPool: VaultPlaintext['geminiPool'] = undefined;
  let applyGeminiPool: GeminiPoolPortable | null | undefined = undefined;
  const poolChoice = pickNewer(local.geminiPool, remote.geminiPool);
  if (poolChoice) {
    mergedGeminiPool = poolChoice.entry;
    const locJson = JSON.stringify(local.geminiPool?.value ?? null);
    const remJson = JSON.stringify(remote.geminiPool?.value ?? null);
    if (poolChoice.winner === 'b') {
      if (locJson !== remJson) applyGeminiPool = poolChoice.entry.value;
    } else if (locJson !== remJson) {
      needsUpload = true;
    }
  }

  return {
    merged: {
      version: 1,
      secrets: mergedSecrets,
      ...(mergedGeminiPool ? { geminiPool: mergedGeminiPool } : {}),
    },
    applySecrets,
    applyGeminiPool,
    needsUpload,
  };
}

class VaultSync {
  nodes: any;
  secrets: { get(k: string): Promise<string | undefined>; store(k: string, v: string): Promise<void>; delete(k: string): Promise<void> };
  sessionDir: string;
  device: string;
  through: () => string;
  getTimestamps: () => Record<string, number>;
  setTimestamps: (next: Record<string, number>) => Promise<void> | void;
  getGeminiStore: () => Json | null | undefined;
  setGeminiStore: (next: Json) => Promise<void> | void;
  onApplied: (changedKeys: string[]) => Promise<void> | void;
  onStatus: () => void;
  log: { info?(...args: unknown[]): void; warn(...args: unknown[]): void };
  pollMs: number;
  debouncePushMs: number;

  status: VaultStatus = { state: 'off', rev: 0, keyCount: 0, at: 0, updatedBy: '', busy: false, problem: '' };
  timer: ReturnType<typeof setTimeout> | null = null;
  pushTimer: ReturnType<typeof setTimeout> | null = null;
  running: Promise<void> | null = null;
  closed = false;
  directHub = false;
  directComputer = '';
  epoch = '';
  lastRev = 0;
  cachedKey: Buffer | null = null;
  cachedSaltHex = '';
  applying = false;
  fails = 0;
  failedAt = 0;

  constructor(deps: Json) {
    this.nodes = deps.nodes;
    this.secrets = deps.secrets;
    this.sessionDir = deps.sessionDir;
    this.device = deps.device || os.hostname().replace(/\.(local|lan|home|fritz\.box)$/i, '') || 'another computer';
    this.through = deps.through;
    this.getTimestamps = deps.getTimestamps || (() => ({}));
    this.setTimestamps = deps.setTimestamps || (() => {});
    this.getGeminiStore = deps.getGeminiStore || (() => null);
    this.setGeminiStore = deps.setGeminiStore || (() => {});
    this.onApplied = deps.onApplied || (() => {});
    this.onStatus = deps.onStatus || (() => {});
    this.log = deps.log || { warn() {} };
    this.pollMs = typeof deps.pollMs === 'number' ? deps.pollMs : POLL_MS;
    this.debouncePushMs = typeof deps.debouncePushMs === 'number' ? deps.debouncePushMs : DEBOUNCE_PUSH_MS;
  }

  activeNode(): string {
    if (this.closed) return '';
    return String(this.through() || '');
  }

  view(): Json {
    return {
      through: this.activeNode(),
      ...this.status,
    };
  }

  setStatus(patch: Partial<VaultStatus>): void {
    this.status = { ...this.status, ...patch };
    this.onStatus();
  }

  start(): void {
    if (!this.activeNode()) {
      this.setStatus({ state: 'off', problem: '' });
      return;
    }
    void this.check();
  }

  restart(): void {
    this.epoch = '';
    this.lastRev = 0;
    this.directHub = false;
    this.fails = 0;
    this.failedAt = 0;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.pushTimer) { clearTimeout(this.pushTimer); this.pushTimer = null; }
    if (!this.activeNode()) {
      this.setStatus({ state: 'off', rev: 0, keyCount: 0, at: 0, updatedBy: '', busy: false, problem: '' });
      return;
    }
    void this.check();
  }

  focused(): void {
    if (!this.activeNode() || this.running) return;
    if (this.fails > 0 && Date.now() - this.failedAt < FOCUS_COOLDOWN_MS) return;
    if (this.status.state !== 'unsupported') {
      void this.check();
    }
  }

  dispose(): void {
    this.closed = true;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.pushTimer) { clearTimeout(this.pushTimer); this.pushTimer = null; }
    if (this.cachedKey) { this.cachedKey.fill(0); this.cachedKey = null; }
  }

  scheduleNextPoll(): void {
    if (this.closed || !this.activeNode() || this.pollMs <= 0) return;
    if (this.timer) clearTimeout(this.timer);
    const delay = this.fails > 0
      ? Math.min(this.pollMs * 2 ** Math.min(this.fails - 1, 3), RETRY_MAX_MS)
      : this.pollMs;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.closed && this.activeNode() && !this.running) void this.check();
    }, delay);
    this.timer.unref?.();
  }

  /** Record that local API keys changed so an unlocked vault pushes the encrypted delta shortly. */
  noteLocalChange(keys: string[], now = Date.now()): void {
    if (this.applying || !keys.length) return;
    const prev = { ...(this.getTimestamps() || {}) };
    let touched = false;
    for (const key of keys) {
      if (key === 'geminiPool' || isAllowedVaultKey(key)) {
        prev[key] = Math.max(now, (prev[key] || 0) + 1);
        touched = true;
      }
    }
    if (!touched) return;
    void Promise.resolve(this.setTimestamps(prev)).catch(() => {});
    if (this.fails > 0 && now - this.failedAt < FOCUS_COOLDOWN_MS) return;
    if (this.activeNode() && this.status.state === 'unlocked') {
      if (this.pushTimer) clearTimeout(this.pushTimer);
      this.pushTimer = setTimeout(() => {
        this.pushTimer = null;
        void this.syncNow({ forcePush: true });
      }, this.debouncePushMs);
      this.pushTimer.unref?.();
    }
  }

  private async loadKeyFromKeychain(): Promise<{ key: Buffer; saltHex: string } | null> {
    if (this.cachedKey && this.cachedSaltHex) {
      return { key: this.cachedKey, saltHex: this.cachedSaltHex };
    }
    try {
      const raw = await this.secrets.get(VAULT_KEY_SECRET);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (typeof parsed?.keyHex !== 'string' || typeof parsed?.saltHex !== 'string') return null;
      const key = Buffer.from(parsed.keyHex, 'hex');
      if (key.length !== 32) return null;
      this.cachedKey = key;
      this.cachedSaltHex = parsed.saltHex;
      return { key, saltHex: parsed.saltHex };
    } catch {
      return null;
    }
  }

  private async saveKeyToKeychain(key: Buffer, saltHex: string): Promise<void> {
    this.cachedKey = Buffer.from(key);
    this.cachedSaltHex = saltHex;
    await this.secrets.store(VAULT_KEY_SECRET, JSON.stringify({ keyHex: key.toString('hex'), saltHex, kdf: VAULT_KDF }));
  }

  private async clearKeyFromKeychain(): Promise<void> {
    if (this.cachedKey) { this.cachedKey.fill(0); this.cachedKey = null; }
    this.cachedSaltHex = '';
    await this.secrets.delete(VAULT_KEY_SECRET).catch(() => {});
  }

  private async snapshotLocal(): Promise<VaultPlaintext> {
    const timestamps = this.getTimestamps() || {};
    const secretsOut: Record<string, VaultSecretEntry> = {};
    const fallbackAt = 1;

    for (const key of SYNCED_SECRET_KEYS) {
      const val = String((await this.secrets.get(key)) || '').trim();
      const ts = Number(timestamps[key]) || 0;
      if (val) {
        secretsOut[key] = { value: val, at: ts || fallbackAt, device: this.device };
      } else if (ts > 0) {
        secretsOut[key] = { value: null, at: ts, device: this.device };
      }
    }

    const rawGemini = this.getGeminiStore();
    const portableGemini = extractPortableGeminiPool(rawGemini);
    const geminiKeys = portableGemini?.keys || [];
    for (const entry of geminiKeys) {
      const skey = `${GEMINI_SECRET_PREFIX}${entry.id}`;
      const val = String((await this.secrets.get(skey)) || '').trim();
      const ts = Number(timestamps[skey]) || Number(timestamps.geminiPool) || 0;
      if (val) {
        secretsOut[skey] = { value: val, at: ts || fallbackAt, device: this.device };
      } else if (ts > 0) {
        secretsOut[skey] = { value: null, at: ts, device: this.device };
      }
    }

    // Preserve explicit tombstones for deleted geminiApiKey.<id> entries.
    for (const [key, ts] of Object.entries(timestamps)) {
      if (key.startsWith(GEMINI_SECRET_PREFIX) && isAllowedVaultKey(key) && !secretsOut[key] && Number(ts) > 0) {
        secretsOut[key] = { value: null, at: Number(ts), device: this.device };
      }
    }

    const poolTs = Number(timestamps.geminiPool) || 0;
    const geminiPool = portableGemini
      ? { value: portableGemini, at: poolTs || fallbackAt, device: this.device }
      : (poolTs > 0 ? { value: null, at: poolTs, device: this.device } : undefined);

    return {
      version: 1,
      secrets: secretsOut,
      ...(geminiPool ? { geminiPool } : {}),
    };
  }

  private async applyMergedLocally(
    applySecrets: Record<string, string | null>,
    applyGeminiPool: GeminiPoolPortable | null | undefined,
    merged: VaultPlaintext,
  ): Promise<string[]> {
    const changed: string[] = [];
    const nextTs = { ...(this.getTimestamps() || {}) };
    this.applying = true;
    try {
      for (const [key, value] of Object.entries(applySecrets)) {
        if (!isAllowedVaultKey(key)) continue;
        if (value) await this.secrets.store(key, value);
        else await this.secrets.delete(key);
        nextTs[key] = merged.secrets[key]?.at || Date.now();
        changed.push(key);
      }
      if (applyGeminiPool !== undefined) {
        const currentRaw = this.getGeminiStore() || {};
        const nextLedger: Record<string, Json> = {};
        if (applyGeminiPool && currentRaw.ledger && typeof currentRaw.ledger === 'object') {
          const keepIds = new Set(applyGeminiPool.keys.map((k: Json) => k.id));
          for (const [id, row] of Object.entries(currentRaw.ledger)) {
            if (keepIds.has(id)) nextLedger[id] = row as Json;
          }
        }
        const nextStore = applyGeminiPool
          ? { ...applyGeminiPool, ledger: nextLedger }
          : { enabled: false, allowAutomation: false, priority: 'auto', autoSwitch: true, capUsd: 8, period: 'month', keys: [], ledger: {} };
        await this.setGeminiStore(nextStore);
        nextTs.geminiPool = merged.geminiPool?.at || Date.now();
        changed.push('geminiPool');
      }
      await this.setTimestamps(nextTs);
    } finally {
      this.applying = false;
    }
    if (changed.length) {
      await this.onApplied(changed);
    }
    return changed;
  }

  private computerId(): string {
    if (this.directComputer) return this.directComputer;
    const file = path.join(this.sessionDir, 'chat-sync', 'computer');
    try {
      const existing = fs.readFileSync(file, 'utf8').trim();
      if (existing) { this.directComputer = existing; return existing; }
    } catch { /* generate below */ }
    const generated = crypto.randomBytes(8).toString('hex');
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, generated, 'utf8');
    } catch { /* in-memory fallback */ }
    this.directComputer = generated;
    return generated;
  }

  private async callDirectHub(payload: Json): Promise<Json> {
    if (typeof this.nodes?.link !== 'function') return { unsupported: true };
    const link = this.nodes.link(payload.nodeId);
    const req: Json = {
      op: 'vault',
      computer: this.computerId(),
      device: this.device,
      ...(payload.since !== undefined ? { since: payload.since } : {}),
      ...(payload.epoch ? { epoch: payload.epoch } : {}),
      ...(payload.baseRev !== undefined ? { baseRev: payload.baseRev } : {}),
      ...(payload.put ? { put: payload.put } : {}),
    };
    try {
      return await link.call('clanker/hub.shelf', req);
    } catch (error) {
      const msg = String((error as Error)?.message || error);
      if (/unknown variant `vault`|UNKNOWN_METHOD/i.test(msg)) return { unsupported: true };
      throw error;
    }
  }

  private async call(payload: Json): Promise<Json> {
    const run = async (): Promise<Json> => {
      if (this.directHub) return this.callDirectHub(payload);
      try {
        return await this.nodes.call('clanker/nodes.vault', payload);
      } catch (error) {
        const code = String((error as { code?: unknown } | null)?.code || '');
        if (code === 'UNKNOWN_METHOD' && typeof this.nodes?.link === 'function') {
          this.directHub = true;
          return this.callDirectHub(payload);
        }
        throw error;
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Vault sync timed out.')), ANSWER_MS);
      timer.unref?.();
    });
    try { return await Promise.race([run(), late]); } finally { clearTimeout(timer); }
  }

  async check(): Promise<void> {
    return this.syncNow({ forcePush: false });
  }

  async syncNow({ forcePush = false }: { forcePush?: boolean } = {}): Promise<void> {
    if (this.running) return this.running;
    const nodeId = this.activeNode();
    if (!nodeId) {
      this.setStatus({ state: 'off', busy: false, problem: '' });
      return;
    }
    const task = (async () => {
      try {
        const keychain = await this.loadKeyFromKeychain();
        const useCursor = Boolean(keychain && this.epoch && this.lastRev > 0 && !forcePush);
        const res = await this.call({
          nodeId,
          sessionDir: this.sessionDir,
          device: this.device,
          ...(useCursor ? { since: this.lastRev, epoch: this.epoch } : {}),
        });
        if (this.closed || this.activeNode() !== nodeId) return;
        if (res?.unsupported) {
          this.fails = 0;
          this.failedAt = 0;
          this.setStatus({ state: 'unsupported', busy: false, problem: '' });
          return;
        }
        this.fails = 0;
        this.failedAt = 0;
        if (res?.epoch) this.epoch = String(res.epoch);
        if (!res?.exists) {
          this.lastRev = 0;
          this.setStatus({ state: 'not_setup', rev: 0, keyCount: 0, updatedBy: '', busy: false, problem: '' });
          return;
        }
        if (res?.unchanged && keychain) {
          this.setStatus({ state: 'unlocked', at: Date.now(), busy: false, problem: '' });
          return;
        }
        const envelope = res.vault as VaultEnvelope;
        const remoteSaltHex = Buffer.from(String(envelope?.salt || ''), 'base64').toString('hex');
        if (!keychain || (remoteSaltHex && keychain.saltHex !== remoteSaltHex)) {
          this.lastRev = Number(res.rev || envelope?.rev || 0);
          this.setStatus({
            state: 'locked',
            rev: this.lastRev,
            keyCount: Number(envelope?.keyCount || 0),
            updatedBy: String(envelope?.device || ''),
            busy: false,
            problem: '',
          });
          return;
        }
        await this.mergeAndPush(nodeId, keychain.key, Buffer.from(keychain.saltHex, 'hex'), envelope, Number(res.rev || envelope?.rev || 0));
      } catch (error) {
        if (this.closed || this.activeNode() !== nodeId) return;
        this.fails += 1;
        this.failedAt = Date.now();
        this.setStatus({ busy: false, problem: String((error as Error)?.message || error) });
      } finally {
        this.scheduleNextPoll();
      }
    })();
    this.running = task.finally(() => { this.running = null; });
    return this.running;
  }

  private async mergeAndPush(
    nodeId: string,
    key: Buffer,
    salt: Buffer,
    initialEnvelope: VaultEnvelope | null,
    initialRev: number,
  ): Promise<void> {
    let envelope = initialEnvelope;
    let baseRev = initialRev;

    for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt++) {
      let remotePlain: VaultPlaintext | null = null;
      if (envelope) {
        try {
          remotePlain = decryptVault(envelope, key);
        } catch {
          // Hub vault was re-keyed with a different passphrase; lock locally so user can re-enter it.
          await this.clearKeyFromKeychain();
          this.setStatus({
            state: 'locked',
            rev: baseRev,
            keyCount: Number(envelope.keyCount || 0),
            updatedBy: String(envelope.device || ''),
            busy: false,
            problem: 'Vault passphrase changed on another computer. Unlock with the new passphrase.',
          });
          return;
        }
      }

      const localPlain = await this.snapshotLocal();
      const { merged, applySecrets, applyGeminiPool, needsUpload } = mergeVaultPlaintext(localPlain, remotePlain);
      await this.applyMergedLocally(applySecrets, applyGeminiPool, merged);

      const keyCount = countConfiguredKeys(merged);
      if (!needsUpload && envelope) {
        this.lastRev = baseRev;
        this.setStatus({
          state: 'unlocked',
          rev: baseRev,
          keyCount,
          at: Date.now(),
          updatedBy: String(envelope.device || this.device),
          busy: false,
          problem: '',
        });
        return;
      }

      const nextEnvelope = encryptVault(merged, key, salt, { keyCount, device: this.device });
      const putRes = await this.call({
        nodeId,
        sessionDir: this.sessionDir,
        device: this.device,
        baseRev,
        put: nextEnvelope,
      });
      if (putRes?.epoch) this.epoch = String(putRes.epoch);
      if (putRes?.conflict) {
        envelope = (putRes.vault || null) as VaultEnvelope | null;
        baseRev = Number(putRes.rev || 0);
        continue;
      }
      const savedRev = Number(putRes?.rev || baseRev + 1);
      this.lastRev = savedRev;
      this.setStatus({
        state: 'unlocked',
        rev: savedRev,
        keyCount,
        at: Date.now(),
        updatedBy: this.device,
        busy: false,
        problem: '',
      });
      return;
    }
    throw new Error('Vault sync conflicted too many times; try again.');
  }

  /** Creates a new E2EE vault on the hub (or unlocks it if one already exists there). */
  async setup(passphrase: string): Promise<{ ok: true; keyCount: number } | { ok: false; error: string }> {
    const clean = String(passphrase || '');
    if (clean.length < MIN_PASSPHRASE_LEN) {
      return { ok: false, error: `Use a passphrase of at least ${MIN_PASSPHRASE_LEN} characters.` };
    }
    const nodeId = this.activeNode();
    if (!nodeId) return { ok: false, error: 'Choose a sync hub computer first.' };
    this.setStatus({ busy: true, problem: '' });
    try {
      const probe = await this.call({ nodeId, sessionDir: this.sessionDir, device: this.device });
      if (probe?.unsupported) {
        this.setStatus({ state: 'unsupported', busy: false, problem: 'Update the hub computer to enable the encrypted API key vault.' });
        return { ok: false, error: 'Update the hub computer to enable the encrypted API key vault.' };
      }
      if (probe?.epoch) this.epoch = String(probe.epoch);
      if (probe?.exists && probe.vault) {
        return await this.unlockWithEnvelope(nodeId, clean, probe.vault as VaultEnvelope, Number(probe.rev || 0));
      }
      const salt = crypto.randomBytes(32);
      const key = deriveVaultKey(clean, salt);
      await this.mergeAndPush(nodeId, key, salt, null, 0);
      await this.saveKeyToKeychain(key, salt.toString('hex'));
      this.scheduleNextPoll();
      return { ok: true, keyCount: this.status.keyCount };
    } catch (error) {
      const msg = String((error as Error)?.message || error);
      this.setStatus({ busy: false, problem: msg });
      return { ok: false, error: msg };
    }
  }

  /** Unlocks an existing hub vault on this computer and caches the derived key in the OS keychain. */
  async unlock(passphrase: string): Promise<{ ok: true; keyCount: number } | { ok: false; error: string }> {
    const clean = String(passphrase || '');
    if (!clean) return { ok: false, error: 'Enter your vault passphrase.' };
    const nodeId = this.activeNode();
    if (!nodeId) return { ok: false, error: 'Choose a sync hub computer first.' };
    this.setStatus({ busy: true, problem: '' });
    try {
      const probe = await this.call({ nodeId, sessionDir: this.sessionDir, device: this.device });
      if (probe?.unsupported) {
        this.setStatus({ state: 'unsupported', busy: false, problem: 'Update the hub computer to enable the encrypted API key vault.' });
        return { ok: false, error: 'Update the hub computer to enable the encrypted API key vault.' };
      }
      if (probe?.epoch) this.epoch = String(probe.epoch);
      if (!probe?.exists || !probe.vault) {
        this.setStatus({ state: 'not_setup', busy: false, problem: '' });
        return { ok: false, error: 'No encrypted vault exists on the hub yet.' };
      }
      return await this.unlockWithEnvelope(nodeId, clean, probe.vault as VaultEnvelope, Number(probe.rev || 0));
    } catch (error) {
      const msg = String((error as Error)?.message || error);
      this.setStatus({ busy: false, problem: msg });
      return { ok: false, error: msg };
    }
  }

  private async unlockWithEnvelope(
    nodeId: string,
    passphrase: string,
    envelope: VaultEnvelope,
    rev: number,
  ): Promise<{ ok: true; keyCount: number } | { ok: false; error: string }> {
    const salt = Buffer.from(String(envelope.salt || ''), 'base64');
    if (salt.length < 16) throw new Error('Invalid vault salt.');
    const key = deriveVaultKey(passphrase, salt);
    // Verify passphrase against GCM auth tag BEFORE storing key in OS keychain.
    decryptVault(envelope, key);
    await this.saveKeyToKeychain(key, salt.toString('hex'));
    await this.mergeAndPush(nodeId, key, salt, envelope, rev);
    this.scheduleNextPoll();
    return { ok: true, keyCount: this.status.keyCount };
  }

  /** Removes the cached derived key from this machine's OS keychain without touching hub or local API keys. */
  async lock(): Promise<void> {
    await this.clearKeyFromKeychain();
    this.lastRev = 0;
    const nextState: VaultStateKind = this.activeNode() ? (this.status.rev > 0 ? 'locked' : 'not_setup') : 'off';
    this.setStatus({ state: nextState, busy: false, problem: '' });
  }
}

module.exports = {
  VaultSync,
  VAULT_KDF,
  VAULT_KEY_SECRET,
  SYNCED_SECRET_KEYS,
  deriveVaultKey,
  encryptVault,
  decryptVault,
  mergeVaultPlaintext,
  countConfiguredKeys,
  extractPortableGeminiPool,
};
