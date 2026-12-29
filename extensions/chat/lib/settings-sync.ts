'use strict';

// Near-real-time delta settings sync across all computers sharing a Clanker hub.
// Pushes only changed aiChatPanel.* keys (debounced 250ms) and pulls tiny ~55-byte
// revision checks via clanker/nodes.settings so changes like detailLevel propagate
// across machines within ~2.5s without sending full snapshots over the wire.

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const zlib = require('node:zlib') as typeof import('node:zlib');
const { PREFIX, validate } = require('./settings-file.ts');

type Json = Record<string, any>;

const ACTIVE_POLL_MS = 2_500;
const IDLE_POLL_MS = 15_000;
const LONG_POLL_WAIT_MS = 10_000;
const DEBOUNCE_PUSH_MS = 250;
const RETRY_MAX_MS = 60_000;
const FOCUS_COOLDOWN_MS = 15_000;
const ANSWER_MS = 15_000;
const ECHO_TTL_MS = 10_000;
const UNSUPPORTED_RETRY_MS = 5 * 60_000;

/** Settings tied to one machine (hardware, OS paths, sync topology, or local security boundaries) never sync via the hub. */
const NON_SYNCABLE_SETTINGS = new Set([
  'aiChatPanel.syncChatsThrough',
  'aiChatPanel.syncSettings',
  'aiChatPanel.syncCategories',
  'aiChatPanel.syncUsageHistory',
  'aiChatPanel.voiceMicDevice',
  'aiChatPanel.acpAgents',
  'aiChatPanel.permissionMode',
  'aiChatPanel.verifyCommand',
  'aiChatPanel.allowedVscodeCommands',
  'aiChatPanel.policyHookEnabled',
  'aiChatPanel.policyHookCommand',
]);

type SyncCategory = 'preferences' | 'projects' | 'composer' | 'voiceAndRefs';
type SyncCategories = Record<SyncCategory, boolean>;

const DEFAULT_SYNC_CATEGORIES: SyncCategories = Object.freeze({
  preferences: true,
  projects: true,
  composer: true,
  voiceAndRefs: true,
});

const STATE_KEY_CATEGORIES: Record<string, SyncCategory> = Object.freeze({
  'clankerState.projects': 'projects',
  'clankerState.projectFolders': 'projects',
  'clankerState.pinnedProjectIds': 'projects',
  'clankerState.chatFolders': 'projects',
  'clankerState.pinnedChatIds': 'projects',
  'clankerState.favoriteModels': 'composer',
  'clankerState.favoriteModelSettings': 'composer',
  'clankerState.modelPrompts': 'composer',
  'clankerState.skillPrefs': 'composer',
  'clankerState.skillPinMeta': 'composer',
  'clankerState.composerLayout': 'composer',
  'clankerState.queueHeight': 'composer',
  'clankerState.scheduleMode': 'composer',
  'clankerState.voiceDictionary': 'voiceAndRefs',
  'clankerState.routingConfig': 'voiceAndRefs',
  'clankerState.contacts': 'voiceAndRefs',
  'clankerState.knowledge': 'voiceAndRefs',
  'clankerState.antigravityProjects': 'voiceAndRefs',
});

function normalizeSyncCategories(raw: unknown): SyncCategories {
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw as Record<string, unknown> : {};
  return {
    preferences: src.preferences !== false,
    projects: src.projects !== false,
    composer: src.composer !== false,
    voiceAndRefs: src.voiceAndRefs !== false,
  };
}

function categoryForSyncKey(key: string): SyncCategory | null {
  if (key in STATE_KEY_CATEGORIES) return STATE_KEY_CATEGORIES[key];
  if (key.startsWith(PREFIX) && !NON_SYNCABLE_SETTINGS.has(key)) return 'preferences';
  return null;
}

/** Portable Clanker state blobs synced alongside aiChatPanel.* settings over the same delta channel. */
const SYNCABLE_STATE_KEYS = new Set([
  'clankerState.projects',
  'clankerState.projectFolders',
  'clankerState.pinnedProjectIds',
  'clankerState.chatFolders',
  'clankerState.pinnedChatIds',
  'clankerState.voiceDictionary',
  'clankerState.routingConfig',
  'clankerState.favoriteModels',
  'clankerState.favoriteModelSettings',
  'clankerState.modelPrompts',
  'clankerState.skillPrefs',
  'clankerState.skillPinMeta',
  'clankerState.composerLayout',
  'clankerState.queueHeight',
  'clankerState.scheduleMode',
  'clankerState.contacts',
  'clankerState.knowledge',
  'clankerState.antigravityProjects',
]);

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

interface PortablePathOpts {
  platform?: NodeJS.Platform;
  homeDir?: string;
  devRoot?: string;
  nextcloudRoot?: string;
  existsSync?: (p: string) => boolean;
}

function defaultRoots(opts: PortablePathOpts = {}): { devRoot: string; nextcloudRoot: string; managedRoot: string; sep: string; icase: boolean } {
  const platform = opts.platform || process.platform;
  const home = opts.homeDir || os.homedir();
  const win = platform === 'win32';
  const sep = win ? '\\' : '/';
  const devRoot = opts.devRoot || (win ? 'C:\\Dev' : path.posix.join(home.replace(/\\/g, '/'), 'dev'));
  const nextcloudRoot = opts.nextcloudRoot || (win ? `${home.replace(/[\\/]+$/, '')}\\Nextcloud` : path.posix.join(home.replace(/\\/g, '/'), 'Nextcloud'));
  const managedRoot = win ? `${home.replace(/[\\/]+$/, '')}\\Clanker Projects` : path.posix.join(home.replace(/\\/g, '/'), 'Clanker Projects');
  return { devRoot, nextcloudRoot, managedRoot, sep, icase: win };
}

function relativeUnder(target: string, base: string, icase: boolean): string | null {
  if (!target || !base) return null;
  const normT = target.replace(/\\/g, '/').replace(/\/+$/, '');
  const normB = base.replace(/\\/g, '/').replace(/\/+$/, '');
  const cmpT = icase ? normT.toLowerCase() : normT;
  const cmpB = icase ? normB.toLowerCase() : normB;
  if (cmpT === cmpB) return '';
  if (cmpT.startsWith(cmpB + '/')) return normT.slice(normB.length + 1);
  return null;
}

function toPortableRoot(root: string, opts: PortablePathOpts = {}): string {
  if (!root) return '';
  const { devRoot, nextcloudRoot, managedRoot, icase } = defaultRoots(opts);
  const relDev = relativeUnder(root, devRoot, icase);
  if (relDev !== null && relDev !== '') return `dev:${relDev}`;
  const relNc = relativeUnder(root, nextcloudRoot, icase);
  if (relNc !== null && relNc !== '') return `nextcloud:${relNc}`;
  const relManaged = relativeUnder(root, managedRoot, icase);
  if (relManaged !== null && relManaged !== '') return `clanker-projects:${relManaged}`;
  return '';
}

function fromPortableRoot(hint: string, opts: PortablePathOpts = {}): string | null {
  if (!hint) return '';
  const { devRoot, nextcloudRoot, managedRoot, sep } = defaultRoots(opts);
  let base = '';
  let rel = '';
  if (hint.startsWith('dev:')) { base = devRoot; rel = hint.slice(4); }
  else if (hint.startsWith('nextcloud:')) { base = nextcloudRoot; rel = hint.slice(10); }
  else if (hint.startsWith('clanker-projects:')) { base = managedRoot; rel = hint.slice(17); }
  else return null;
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || parts.some((part) => part === '.' || part === '..' || part.includes('\\'))) return null;
  return base.replace(/[\\/]+$/, '') + sep + parts.join(sep);
}

/** Export non-private projects in an OS-portable form (never leaks private projects or raw OS paths). */
function exportPortableProjects(list: Json[], removed: Json[] = [], opts: PortablePathOpts = {}): Json {
  const { icase } = defaultRoots(opts);
  const projects = [];
  for (const p of list || []) {
    if (!p?.id || p.private || p.isPrivate) continue;
    const root = String(p.root || '');
    const rootHint = toPortableRoot(root, opts);
    let iconRel = '';
    if (p.icon && root) {
      const rel = relativeUnder(String(p.icon), root, icase);
      if (rel) iconRel = rel;
    }
    projects.push({ id: String(p.id), name: String(p.name || ''), rootHint, ...(iconRel ? { iconRel } : {}) });
  }
  const removedIds = [...new Set((removed || []).map((r) => String(r?.id || r || '')).filter(Boolean))].slice(-200);
  return { version: 1, projects, removedIds };
}

/** Merge remote portable projects into the local list without clobbering local OS roots or private projects. */
function mergePortableProjects(localList: Json[], remote: Json, opts: PortablePathOpts = {}): { changed: boolean; next: Json[] } {
  if (!remote || typeof remote !== 'object' || !Array.isArray(remote.projects)) return { changed: false, next: localList };
  const exists = opts.existsSync || ((p: string) => fs.existsSync(p));
  const { sep } = defaultRoots(opts);
  const removedSet = new Set(Array.isArray(remote.removedIds) ? remote.removedIds.map(String) : []);
  const next: Json[] = [];
  const byId = new Map<string, Json>();
  let changed = false;

  for (const p of localList || []) {
    if (!p?.id) continue;
    if (!p.private && !p.isPrivate && removedSet.has(String(p.id))) {
      changed = true;
      continue;
    }
    const copy = { ...p };
    next.push(copy);
    byId.set(String(copy.id), copy);
  }

  for (const rp of remote.projects) {
    if (!rp?.id || removedSet.has(String(rp.id))) continue;
    const id = String(rp.id);
    const existing = byId.get(id);
    if (existing) {
      if (rp.name && existing.name !== rp.name) {
        existing.name = String(rp.name);
        changed = true;
      }
      if (rp.iconRel && existing.root && !String(rp.iconRel).includes('..')) {
        const iconPath = String(existing.root).replace(/[\\/]+$/, '') + sep + String(rp.iconRel).split('/').filter(Boolean).join(sep);
        if (exists(iconPath) && existing.icon !== iconPath) {
          existing.icon = iconPath;
          changed = true;
        }
      }
      continue;
    }
    const resolved = fromPortableRoot(String(rp.rootHint || ''), opts);
    if (resolved === null) continue;
    if (resolved && !exists(resolved)) continue;
    const entry: Json = { id, name: String(rp.name || ''), root: resolved };
    if (rp.iconRel && resolved && !String(rp.iconRel).includes('..')) {
      const iconPath = resolved.replace(/[\\/]+$/, '') + sep + String(rp.iconRel).split('/').filter(Boolean).join(sep);
      if (exists(iconPath)) entry.icon = iconPath;
    }
    next.push(entry);
    byId.set(id, entry);
    changed = true;
  }

  return { changed, next };
}

interface StateStoreAdapter {
  get: () => unknown;
  set: (value: unknown) => Promise<void> | void;
}

function isSyncableKey(key: string, schema: Record<string, any>, stateStores?: Record<string, StateStoreAdapter>): boolean {
  if (SYNCABLE_STATE_KEYS.has(key) && Boolean(stateStores?.[key])) return true;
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
  stateStores: Record<string, StateStoreAdapter>;
  through: () => string;
  enabled: () => boolean;
  categories: () => SyncCategories;
  awake: () => boolean;
  getGlobal: (key: string) => unknown;
  setGlobal: (key: string, value: unknown) => Promise<void>;
  onApplied: (keys: string[]) => void;
  onStatus: () => void;
  log: { info?(...args: unknown[]): void; warn(...args: unknown[]): void };
  activePollMs: number;
  idlePollMs: number;
  longPollWaitMs: number;
  debouncePushMs: number;
  focusCooldownMs: number;

  status = { rev: 0, count: 0, at: 0, unsupported: false, problem: '' };
  timer: ReturnType<typeof setTimeout> | null = null;
  due = 0;
  running: Promise<void> | null = null;
  pushing: Promise<void> | null = null;
  pushTimer: ReturnType<typeof setTimeout> | null = null;
  again = false;
  closed = false;
  seeded = false;
  fails = 0;
  failedAt = 0;
  pending = new Map<string, PendingUpdate>();
  echoes = new Map<string, { json: string; until: number }>();
  lastSentJson = new Map<string, string>();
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
    this.stateStores = deps.stateStores || {};
    this.through = deps.through;
    this.enabled = deps.enabled || (() => true);
    this.categories = deps.categories || (() => ({ ...DEFAULT_SYNC_CATEGORIES }));
    this.awake = deps.awake || (() => true);
    this.getGlobal = deps.getGlobal;
    this.setGlobal = deps.setGlobal;
    this.onApplied = deps.onApplied || (() => {});
    this.onStatus = deps.onStatus || (() => {});
    this.log = deps.log || { warn() {} };
    this.activePollMs = typeof deps.activePollMs === 'number' ? deps.activePollMs : ACTIVE_POLL_MS;
    this.idlePollMs = typeof deps.idlePollMs === 'number' ? deps.idlePollMs : IDLE_POLL_MS;
    this.longPollWaitMs = typeof deps.longPollWaitMs === 'number'
      ? deps.longPollWaitMs
      : (this.activePollMs >= 1000 ? LONG_POLL_WAIT_MS : 0);
    this.debouncePushMs = typeof deps.debouncePushMs === 'number' ? deps.debouncePushMs : DEBOUNCE_PUSH_MS;
    this.focusCooldownMs = typeof deps.focusCooldownMs === 'number' ? deps.focusCooldownMs : FOCUS_COOLDOWN_MS;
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
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.timer = null;
    this.pushTimer = null;
  }

  restart(): void {
    this.status = { rev: 0, count: 0, at: 0, unsupported: false, problem: '' };
    this.seeded = false;
    this.fails = 0;
    this.failedAt = 0;
    this.pending.clear();
    this.echoes.clear();
    this.lastSentJson.clear();
    this.directHub = false;
    this.directEpoch = '';
    this.directRev = 0;
    this.directApplied.clear();
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.pushTimer) { clearTimeout(this.pushTimer); this.pushTimer = null; }
    this.onStatus();
    if (this.activeNode()) this.soon(0);
  }

  focused(): void {
    if (!this.activeNode()) return;
    if (this.fails > 0) {
      if (Date.now() - this.failedAt < this.focusCooldownMs) return;
      // Probe once without clearing fails so backoff stays elevated if the hub is still unreachable.
      this.soon(0);
      return;
    }
    this.soon(0);
  }

  /** Explicit user-initiated sync: clears failure cooldown and runs a round immediately. */
  syncNow(): void {
    if (!this.activeNode()) return;
    this.fails = 0;
    this.failedAt = 0;
    this.soon(0);
  }

  isKeyAllowed(key: string): boolean {
    if (!isSyncableKey(key, this.schema, this.stateStores)) return false;
    const cat = categoryForSyncKey(key);
    if (!cat) return false;
    const cats = normalizeSyncCategories(this.categories());
    return cats[cat] !== false;
  }

  view(): Json {
    return {
      through: this.activeNode(),
      enabled: Boolean(this.enabled()),
      categories: normalizeSyncCategories(this.categories()),
      ...this.status,
    };
  }

  readKey(key: string): unknown {
    if (this.stateStores[key]) return this.stateStores[key].get();
    return this.getGlobal(key);
  }

  /** Record locally changed full aiChatPanel.* or clankerState.* keys. */
  noteLocalChange(keys: string[], now = Date.now()): void {
    if (!this.activeNode() || !keys.length) return;
    let queued = false;
    for (const key of keys) {
      if (!this.isKeyAllowed(key)) continue;
      const raw = this.readKey(key);
      if (this.stateStores[key] && raw === undefined) continue;
      const value = raw === undefined ? null : raw;
      const encoded = JSON.stringify(value);
      const echo = this.echoes.get(key);
      if (echo) {
        if (now <= echo.until && echo.json === encoded) {
          this.echoes.delete(key);
          this.lastSentJson.set(key, encoded);
          continue;
        }
        if (now > echo.until) this.echoes.delete(key);
      }
      if (this.stateStores[key] && this.lastSentJson.get(key) === encoded) continue;
      this.pending.set(key, { value, at: now });
      this.lastSentJson.set(key, encoded);
      queued = true;
    }
    if (queued) {
      if (this.fails > 0 && now - this.failedAt < this.focusCooldownMs) {
        // Keep edits queued in `this.pending` and let the active exponential backoff timer carry them.
        return;
      }
      if (this.running && this.longPollWaitMs > 0 && this.fails === 0) {
        if (this.pushTimer) clearTimeout(this.pushTimer);
        this.pushTimer = setTimeout(() => {
          this.pushTimer = null;
          void this.flushPush();
        }, this.debouncePushMs);
        this.pushTimer.unref?.();
        return;
      }
      this.soon(this.debouncePushMs);
    }
  }

  async flushPush(): Promise<void> {
    if (this.closed || this.pushing || !this.pending.size) return;
    const nodeId = this.activeNode();
    if (!nodeId) return;
    const batch = new Map(this.pending);
    this.pending.clear();
    const changes: Record<string, PendingUpdate> = {};
    for (const [k, v] of batch) changes[k] = v;
    let pushFailed = false;
    const run = async (): Promise<void> => {
      try {
        const res = await this.call({ nodeId, sessionDir: this.sessionDir, device: this.device, changes });
        if (this.closed || this.activeNode() !== nodeId) return;
        this.fails = 0;
        this.failedAt = 0;
        const apply = (res?.apply && typeof res.apply === 'object' && !Array.isArray(res.apply)) ? res.apply as Record<string, unknown> : {};
        const appliedKeys = await this.applyRemote(apply);
        this.status = {
          rev: Math.max(this.status.rev, Number(res?.rev || 0)),
          count: Number(res?.count || this.status.count),
          at: Date.now(),
          unsupported: false,
          problem: '',
        };
        this.onStatus();
        if (appliedKeys.length) this.onApplied(appliedKeys);
      } catch (error) {
        pushFailed = true;
        for (const [k, v] of batch) if (!this.pending.has(k)) this.pending.set(k, v);
        if (this.closed || this.activeNode() !== nodeId) return;
        this.failedAt = Date.now();
        const backoff = Math.min(this.activePollMs * 2 ** Math.min(this.fails++, 5), RETRY_MAX_MS);
        this.status = { ...this.status, problem: String((error as Error)?.message || error) };
        this.onStatus();
        this.soon(backoff);
      }
    };
    this.pushing = run().finally(() => {
      this.pushing = null;
      if (!pushFailed && this.pending.size && !this.closed) {
        this.pushTimer = setTimeout(() => { this.pushTimer = null; void this.flushPush(); }, this.debouncePushMs);
        this.pushTimer.unref?.();
      }
    });
    return this.pushing;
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
      if (!this.isKeyAllowed(key)) continue;
      const raw = this.getGlobal(key);
      if (raw !== undefined) seed[key] = { value: raw, at: now, seed: true };
    }
    for (const key of Object.keys(this.stateStores)) {
      if (!this.isKeyAllowed(key)) continue;
      const raw = this.stateStores[key].get();
      if (raw !== undefined && raw !== null) {
        seed[key] = { value: raw, at: now, seed: true };
        this.lastSentJson.set(key, JSON.stringify(raw));
      }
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
    const wantWait = !Object.keys(changes).length && this.seeded && this.longPollWaitMs > 0 && this.awake();
    const payload: Json = {
      nodeId,
      sessionDir: this.sessionDir,
      device: this.device,
      ...(Object.keys(changes).length ? { changes } : {}),
      ...(!this.seeded ? { seed: this.collectSeed() } : {}),
      ...(wantWait ? { waitMs: this.longPollWaitMs } : {}),
    };

    let next = wantWait ? 150 : (this.awake() ? this.activePollMs : this.idlePollMs);
    let failed = false;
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
      this.failedAt = 0;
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
      failed = true;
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
      this.failedAt = Date.now();
      this.status = { ...this.status, problem: String((error as Error)?.message || error) };
      this.onStatus();
      next = Math.min(this.activePollMs * 2 ** Math.min(this.fails++, 5), RETRY_MAX_MS);
      if (this.fails === 1) this.log.warn('Settings could not be synced:', code, this.status.problem);
    } finally {
      const again = this.again;
      this.again = false;
      if (!failed && (again || this.pending.size)) {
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
      z: true,
      ...(this.directEpoch ? { since: this.directRev, epoch: this.directEpoch } : {}),
      ...(Object.keys(outgoing).length ? { changes: outgoing } : {}),
      ...(Number(payload.waitMs) > 0 && !Object.keys(outgoing).length && this.directEpoch ? { waitMs: Number(payload.waitMs) } : {}),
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
    let incoming: Record<string, any> = {};
    if (typeof res?.z === 'string' && res.z) {
      incoming = JSON.parse(zlib.inflateRawSync(Buffer.from(res.z, 'base64')).toString('utf8'));
    } else if (res?.changes && typeof res.changes === 'object') {
      incoming = res.changes as Record<string, any>;
    }
    const apply: Record<string, unknown> = {};
    for (const [k, entry] of Object.entries(incoming)) {
      if (!this.isKeyAllowed(k)) continue;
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
    const waitMs = Number(payload.waitMs || 0);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Settings sync timed out.')), ANSWER_MS + waitMs);
      timer.unref?.();
    });
    try { return await Promise.race([run(), late]); } finally { clearTimeout(timer); }
  }

  async applyRemote(incoming: Record<string, unknown>): Promise<string[]> {
    const entries = Object.entries(incoming).filter(([k]) => this.isKeyAllowed(k));
    if (!entries.length) return [];
    const settingEntries = entries.filter(([k]) => !this.stateStores[k]);
    const stateEntries = entries.filter(([k]) => Boolean(this.stateStores[k]));
    const validEntries: [string, unknown][] = [];

    if (settingEntries.length) {
      const candidate = Object.fromEntries(settingEntries);
      const check = validate(JSON.stringify(candidate), this.schema);
      if (check.ok) {
        for (const [k, v] of Object.entries(check.values)) validEntries.push([k, v]);
      } else {
        for (const [k, v] of settingEntries) {
          const one = validate(JSON.stringify({ [k]: v }), this.schema);
          if (one.ok && k in one.values) validEntries.push([k, one.values[k]]);
        }
      }
    }
    for (const [k, v] of stateEntries) {
      if (v !== undefined) validEntries.push([k, v]);
    }

    const applied: string[] = [];
    const now = Date.now();
    for (const [key, val] of validEntries) {
      const adapter = this.stateStores[key];
      const encoded = JSON.stringify(val);
      const current = adapter ? adapter.get() : this.getGlobal(key);
      if (sameJson(current === undefined ? null : current, val)) {
        this.lastSentJson.set(key, encoded);
        continue;
      }
      this.echoes.set(key, { json: encoded, until: now + ECHO_TTL_MS });
      this.lastSentJson.set(key, encoded);
      try {
        if (adapter) {
          await adapter.set(val);
        } else {
          await this.setGlobal(key, val === null ? undefined : val);
        }
        applied.push(key);
      } catch (error) {
        this.echoes.delete(key);
        this.log.warn('Could not apply synced setting:', key, (error as Error)?.message || error);
      }
    }
    return applied;
  }
}

module.exports = { SettingsSync, NON_SYNCABLE_SETTINGS, SYNCABLE_STATE_KEYS, DEFAULT_SYNC_CATEGORIES, normalizeSyncCategories, categoryForSyncKey, isSyncableKey, toPortableRoot, fromPortableRoot, exportPortableProjects, mergePortableProjects };
