'use strict';

// Near-real-time delta settings sync across all computers sharing a Clanker hub.
// Pushes only changed aiChatPanel.* keys (debounced 250ms) and pulls tiny ~55-byte
// revision checks via clanker/nodes.settings so changes like detailLevel propagate
// across machines within ~2.5s without sending full snapshots over the wire.

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { PREFIX, validate } = require('./settings-file.ts');

type Json = Record<string, any>;

const ACTIVE_POLL_MS = 2_500;
const IDLE_POLL_MS = 15_000;
const DEBOUNCE_PUSH_MS = 250;
const RETRY_MAX_MS = 60_000;
const ANSWER_MS = 15_000;
const ECHO_TTL_MS = 10_000;
const UNSUPPORTED_RETRY_MS = 5 * 60_000;

/** Settings tied to one machine (hardware, sync topology, or local security boundaries) never sync via the hub. */
const NON_SYNCABLE_SETTINGS = new Set([
  'aiChatPanel.syncChatsThrough',
  'aiChatPanel.syncSettings',
  'aiChatPanel.voiceMicDevice',
  'aiChatPanel.permissionMode',
  'aiChatPanel.verifyCommand',
  'aiChatPanel.allowedVscodeCommands',
  'aiChatPanel.policyHookEnabled',
  'aiChatPanel.policyHookCommand',
]);

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function isSyncableKey(key: string, schema: Record<string, any>): boolean {
  return key.startsWith(PREFIX) && Boolean(schema[key]) && !NON_SYNCABLE_SETTINGS.has(key);
}

interface PendingUpdate {
  value: unknown;
  at: number;
}

class SettingsSync {
  nodes: any;
  sessionDir: string;
  device: string;
  schema: Record<string, any>;
  through: () => string;
  enabled: () => boolean;
  awake: () => boolean;
  getGlobal: (key: string) => unknown;
  setGlobal: (key: string, value: unknown) => Promise<void>;
  onApplied: (keys: string[]) => void;
  onStatus: () => void;
  log: { info?(...args: unknown[]): void; warn(...args: unknown[]): void };
  activePollMs: number;
  idlePollMs: number;
  debouncePushMs: number;

  status = { rev: 0, count: 0, at: 0, unsupported: false, problem: '' };
  timer: ReturnType<typeof setTimeout> | null = null;
  due = 0;
  running: Promise<void> | null = null;
  again = false;
  closed = false;
  seeded = false;
  fails = 0;
  pending = new Map<string, PendingUpdate>();
  echoes = new Map<string, { json: string; until: number }>();
  /** Fallback cursor when local clankerd lacks clanker/nodes.settings (talks directly to hub.shelf). */
  directHub = false;
  directEpoch = '';
  directRev = 0;
  directComputer = '';
  directApplied = new Map<string, { at: number; computer: string; json: string }>();

  constructor(deps: Json) {
    this.nodes = deps.nodes;
    this.sessionDir = deps.sessionDir;
    this.device = deps.device || os.hostname().replace(/\.(local|lan|home|fritz\.box)$/i, '') || 'another computer';
    this.schema = deps.schema || {};
    this.through = deps.through;
    this.enabled = deps.enabled || (() => true);
    this.awake = deps.awake || (() => true);
    this.getGlobal = deps.getGlobal;
    this.setGlobal = deps.setGlobal;
    this.onApplied = deps.onApplied || (() => {});
    this.onStatus = deps.onStatus || (() => {});
    this.log = deps.log || { warn() {} };
    this.activePollMs = typeof deps.activePollMs === 'number' ? deps.activePollMs : ACTIVE_POLL_MS;
    this.idlePollMs = typeof deps.idlePollMs === 'number' ? deps.idlePollMs : IDLE_POLL_MS;
    this.debouncePushMs = typeof deps.debouncePushMs === 'number' ? deps.debouncePushMs : DEBOUNCE_PUSH_MS;
  }

  activeNode(): string {
    if (this.closed || !this.enabled()) return '';
    return String(this.through() || '');
  }

  start(): void {
    if (this.activeNode()) this.soon(0);
  }

  dispose(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  restart(): void {
    this.status = { rev: 0, count: 0, at: 0, unsupported: false, problem: '' };
    this.seeded = false;
    this.fails = 0;
    this.pending.clear();
    this.echoes.clear();
    this.directHub = false;
    this.directEpoch = '';
    this.directRev = 0;
    this.directApplied.clear();
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    this.onStatus();
    if (this.activeNode()) this.soon(0);
  }

  focused(): void {
    if (!this.activeNode()) return;
    this.fails = 0;
    this.soon(0);
  }

  view(): Json {
    return {
      through: this.activeNode(),
      enabled: Boolean(this.enabled()),
      ...this.status,
    };
  }

  /** Record locally changed full aiChatPanel.* keys (e.g. from onDidChangeConfiguration). */
  noteLocalChange(keys: string[], now = Date.now()): void {
    if (!this.activeNode() || !keys.length) return;
    let queued = false;
    for (const key of keys) {
      if (!isSyncableKey(key, this.schema)) continue;
      const raw = this.getGlobal(key);
      const value = raw === undefined ? null : raw;
      const encoded = JSON.stringify(value);
      const echo = this.echoes.get(key);
      if (echo) {
        if (now <= echo.until && echo.json === encoded) {
          this.echoes.delete(key);
          continue;
        }
        if (now > echo.until) this.echoes.delete(key);
      }
      this.pending.set(key, { value, at: now });
      queued = true;
    }
    if (queued) {
      this.fails = 0;
      this.soon(this.debouncePushMs);
    }
  }

  soon(ms: number): void {
    if (!this.activeNode()) return;
    const due = Date.now() + ms;
    if (this.timer && this.due <= due) return;
    if (this.timer) clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.running) { this.again = true; return; }
      void this.round();
    }, ms);
    this.timer.unref?.();
  }

  collectSeed(now = Date.now()): Record<string, { value: unknown; at: number; seed: true }> {
    const seed: Record<string, { value: unknown; at: number; seed: true }> = {};
    for (const key of Object.keys(this.schema)) {
      if (!isSyncableKey(key, this.schema)) continue;
      const raw = this.getGlobal(key);
      if (raw !== undefined) seed[key] = { value: raw, at: now, seed: true };
    }
    return seed;
  }

  round(): Promise<void> {
    this.running ??= this.runOnce().finally(() => { this.running = null; });
    return this.running;
  }

  async runOnce(): Promise<void> {
    const nodeId = this.activeNode();
    if (!nodeId) return;
    const batch = new Map(this.pending);
    this.pending.clear();
    const changes: Record<string, PendingUpdate> = {};
    for (const [k, v] of batch) changes[k] = v;
    const payload: Json = {
      nodeId,
      sessionDir: this.sessionDir,
      device: this.device,
      ...(Object.keys(changes).length ? { changes } : {}),
      ...(!this.seeded ? { seed: this.collectSeed() } : {}),
    };

    let next = this.awake() ? this.activePollMs : this.idlePollMs;
    try {
      const res = await this.call(payload);
      if (this.closed || this.activeNode() !== nodeId) return;
      if (res?.unsupported) {
        this.status = { ...this.status, unsupported: true, problem: '' };
        this.onStatus();
        next = UNSUPPORTED_RETRY_MS;
        return;
      }
      this.seeded = true;
      this.fails = 0;
      const apply = (res?.apply && typeof res.apply === 'object' && !Array.isArray(res.apply)) ? res.apply as Record<string, unknown> : {};
      const appliedKeys = await this.applyRemote(apply);
      this.status = {
        rev: Number(res?.rev || this.status.rev),
        count: Number(res?.count || this.status.count),
        at: Date.now(),
        unsupported: false,
        problem: '',
      };
      this.onStatus();
      if (appliedKeys.length) this.onApplied(appliedKeys);
      if (this.pending.size) next = this.debouncePushMs;
    } catch (error) {
      if (this.closed || this.activeNode() !== nodeId) return;
      // Restore unsent changes unless newer local edits superseded them.
      for (const [k, v] of batch) {
        if (!this.pending.has(k)) this.pending.set(k, v);
      }
      const code = String((error as { code?: unknown } | null)?.code || '');
      if (code === 'UNKNOWN_METHOD') {
        this.status = { ...this.status, unsupported: true, problem: '' };
        this.onStatus();
        next = UNSUPPORTED_RETRY_MS;
        return;
      }
      this.status = { ...this.status, problem: String((error as Error)?.message || error) };
      this.onStatus();
      next = Math.min(this.activePollMs * 2 ** Math.min(this.fails++, 5), RETRY_MAX_MS);
      if (this.fails === 1) this.log.warn('Settings could not be synced:', code, this.status.problem);
    } finally {
      if (this.again || this.pending.size) {
        this.again = false;
        this.soon(this.pending.size ? this.debouncePushMs : 0);
      } else {
        this.soon(next);
      }
    }
  }

  computerId(): string {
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

  async callDirectHub(payload: Json): Promise<Json> {
    if (typeof this.nodes?.link !== 'function') return { unsupported: true };
    const link = this.nodes.link(payload.nodeId);
    const computer = this.computerId();
    const outgoing: Record<string, any> = { ...(payload.changes || {}) };
    if (!this.seeded && !Object.keys(outgoing).length && payload.seed) {
      for (const [k, v] of Object.entries(payload.seed)) outgoing[k] = v;
    }
    const req: Json = {
      op: 'settings',
      computer,
      device: this.device,
      ...(this.directEpoch ? { since: this.directRev, epoch: this.directEpoch } : {}),
      ...(Object.keys(outgoing).length ? { changes: outgoing } : {}),
    };
    let res: Json;
    try {
      res = await link.call('clanker/hub.shelf', req);
    } catch (error) {
      const msg = String((error as Error)?.message || error);
      if (/unknown variant `settings`|UNKNOWN_METHOD/i.test(msg)) return { unsupported: true };
      throw error;
    }
    this.directEpoch = String(res?.epoch || this.directEpoch);
    this.directRev = Number(res?.rev || this.directRev);
    for (const [k, v] of Object.entries(outgoing)) {
      if (v?.seed) continue;
      this.directApplied.set(k, { at: Number(v.at || 0), computer, json: JSON.stringify(v.value) });
    }
    if (res?.unchanged) return { rev: this.directRev, count: Number(res?.count || 0), unchanged: true, apply: {} };
    const incoming = (res?.changes && typeof res.changes === 'object') ? res.changes as Record<string, any> : {};
    const apply: Record<string, unknown> = {};
    for (const [k, entry] of Object.entries(incoming)) {
      if (!isSyncableKey(k, this.schema)) continue;
      const valJson = JSON.stringify(entry?.value);
      const known = this.directApplied.get(k);
      const entryAt = Number(entry?.at || 0);
      const entryComp = String(entry?.computer || '');
      const newerOrEq = !known || entryAt > known.at || (entryAt === known.at && entryComp >= known.computer);
      if (!newerOrEq) continue;
      const same = known?.json === valJson;
      this.directApplied.set(k, { at: entryAt, computer: entryComp, json: valJson });
      if (!same) apply[k] = entry?.value;
    }
    return { rev: this.directRev, count: Number(res?.count || 0), unchanged: !Object.keys(apply).length, apply };
  }

  async call(payload: Json): Promise<Json> {
    const run = async (): Promise<Json> => {
      if (this.directHub) return this.callDirectHub(payload);
      try {
        return await this.nodes.call('clanker/nodes.settings', payload);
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
      timer = setTimeout(() => reject(new Error('Settings sync timed out.')), ANSWER_MS);
      timer.unref?.();
    });
    try { return await Promise.race([run(), late]); } finally { clearTimeout(timer); }
  }

  async applyRemote(incoming: Record<string, unknown>): Promise<string[]> {
    const entries = Object.entries(incoming).filter(([k]) => isSyncableKey(k, this.schema));
    if (!entries.length) return [];
    const candidate = Object.fromEntries(entries);
    const check = validate(JSON.stringify(candidate), this.schema);
    // Validate each key individually if batch check hits one invalid entry so valid keys still apply.
    const validEntries: [string, unknown][] = [];
    if (check.ok) {
      for (const [k, v] of Object.entries(check.values)) validEntries.push([k, v]);
    } else {
      for (const [k, v] of entries) {
        const one = validate(JSON.stringify({ [k]: v }), this.schema);
        if (one.ok && k in one.values) validEntries.push([k, one.values[k]]);
      }
    }
    const applied: string[] = [];
    const now = Date.now();
    for (const [key, val] of validEntries) {
      const next = val === null ? undefined : val;
      const current = this.getGlobal(key);
      if (sameJson(current === undefined ? null : current, val)) continue;
      this.echoes.set(key, { json: JSON.stringify(val), until: now + ECHO_TTL_MS });
      try {
        await this.setGlobal(key, next);
        applied.push(key);
      } catch (error) {
        this.echoes.delete(key);
        this.log.warn('Could not apply synced setting:', key, (error as Error)?.message || error);
      }
    }
    return applied;
  }
}

module.exports = { SettingsSync, NON_SYNCABLE_SETTINGS, isSyncableKey };
