'use strict';

// A pool of Google AI Studio API keys for Gemini 4 Neon, billed per token against each key's own spending cap.
// Keys live in SecretStorage only; this file keeps their labels, optional Google account link, automation opt-in,
// and a per-period ledger (what each key has spent, priced by api-cost.js). While the pool is on, a manual Neon turn
// runs `agy` with the key that has the most room left, and that key goes into that one process's environment only,
// never process.env, so billing-mode.js keeps warm-up pings off.

const crypto = require('node:crypto') as typeof import('node:crypto');
const log = require('./log.ts') as { warn: (source: string, ...parts: unknown[]) => void };
const { computeCalibratedSpentUsd, readGoogleSpendCapStatus, syncGoogleSpendCap, probeGeminiApiKeyHealth } = require('./google-spend-cap.ts') as {
  computeCalibratedSpentUsd: (input?: {
    spentUsd?: number | string;
    remainingAmount?: number | string;
    creditTotal?: number | string;
    creditTotalUsd?: number | string;
  }) => number | null;
  readGoogleSpendCapStatus: (options: { billingAccount: string; projectId: string }) => Promise<GoogleSpendCapStatusResult>;
  syncGoogleSpendCap: (options: { billingAccount: string; projectId: string; capUsd: number; displayName?: string }) => Promise<GoogleSpendCapSyncResult>;
  probeGeminiApiKeyHealth: (apiKey: string) => Promise<ProbeKeyResult>;
};

type PriorityMode = 'auto' | 'api-first' | 'subscription-first';
type CapPeriod = 'week' | 'month';
type KeyHealthState = 'ok' | 'warn' | 'capped' | 'unreadable';
/** When a key the keychain did not return is asked for again: a keychain still locked at start-up opens a little later. */
const SECRET_RETRY_MS = [5_000, 30_000, 120_000, 600_000];

interface GoogleSpendCapStatusResult {
  ok: boolean;
  found?: boolean;
  outputState?: string;
  capUsd?: number;
  error?: string;
}

interface GoogleSpendCapSyncResult {
  ok: boolean;
  budgetName?: string;
  billingAccount?: string;
  projectId?: string;
  capUsd?: number;
  outputState?: string;
  reconciling?: boolean;
  verifiedAt?: number;
  error?: string;
}

interface ProbeKeyResult {
  ok: boolean;
  exhausted?: boolean;
  capSource?: 'google';
  status?: number;
  reason?: string;
  skipped?: boolean;
}

interface GoogleCapConfig {
  capUsd?: number;
  outputState: string;
  projectId?: string;
  billingAccount?: string;
  budgetName?: string;
  source: 'api' | 'manual';
  verifiedAt: number;
}

interface GoogleCapInput {
  capUsd?: number | string;
  outputState?: string;
  projectId?: string;
  billingAccount?: string;
  budgetName?: string;
  source?: string;
  verifiedAt?: number | string;
}

interface GeminiKeyRecord {
  id: string;
  label: string;
  hint?: string;
  accountId?: string;
  googleCap?: GoogleCapConfig;
}

interface DaySpendEntry {
  usd: number;
  turns: number;
  estimated: number;
}

interface LedgerRow {
  since: string;
  usd: number;
  turns: number;
  estimated: number;
  calibratedAt?: number;
  cooldownUntil?: number;
  cooldownReason?: string;
  days?: Record<string, DaySpendEntry>;
}

interface PersistedGeminiApiKeys {
  enabled?: boolean;
  allowAutomation?: boolean;
  priority?: string;
  autoSwitch?: boolean;
  capUsd?: number;
  period?: string;
  keys?: GeminiKeyRecord[];
  ledger?: Record<string, LedgerRow>;
}

interface GeminiApiKeysStore {
  get: () => PersistedGeminiApiKeys | null | undefined;
  set: (value: PersistedGeminiApiKeys) => unknown;
}

interface SecretStorageLike {
  get: (key: string) => Promise<string | undefined> | string | undefined;
  store: (key: string, value: string) => Promise<void> | void;
  delete: (key: string) => Promise<void> | void;
}

interface QuotaBucketLike {
  remaining?: number;
  secondary?: { remaining?: number };
}

interface QuotasLike {
  gemini?: QuotaBucketLike;
}

interface HealthCacheEntry {
  ok: boolean;
  checkedAt: number;
  reason?: string;
}

interface InflightEntry {
  keyId: string;
  usd: number;
}

interface PickedKey {
  id: string;
  label: string;
  hint: string;
  key: string;
  left: number;
}

interface KeyHealthResult {
  ok: boolean;
  cached?: boolean;
  skipped?: boolean;
  exhausted?: boolean;
  capSource?: 'google';
  status?: number;
  reason?: string;
}

interface PickHealthyResult {
  key: PickedKey | null;
  rejected: Array<{ id: string; label: string; hint: string; reason?: string }>;
}

interface PlanOptions {
  source?: string;
  skipApiKey?: boolean;
  keyId?: string | null;
  quotas?: QuotasLike | null;
  subSignedIn?: boolean;
  prevMode?: 'api' | 'subscription' | null;
}

type PlanResult =
  | {
      use: true;
      id: string;
      label: string;
      hint: string;
      key: string;
      left: number;
      capUsd: number;
      subSignedOut?: boolean;
      switchNotice?: string;
    }
  | {
      use: false;
      resetsAt?: string;
      fallbackNotice?: string;
      capUsd?: number;
      period?: CapPeriod;
      blocked?: string;
    };

interface CalibrateInput {
  spentUsd?: number | string;
  remainingAmount?: number | string;
  creditTotal?: number | string;
  creditTotalUsd?: number | string;
}

interface SyncGoogleCapHooks {
  syncGoogleCap?: (options: { billingAccount: string; projectId: string; capUsd: number; displayName?: string }) => Promise<GoogleSpendCapSyncResult>;
}

interface RefreshOptions {
  syncActive?: (() => Promise<unknown> | unknown) | null;
  refreshPrices?: (() => Promise<unknown> | unknown) | null;
  checkGoogleCap?: ((options: { billingAccount: string; projectId: string }) => Promise<GoogleSpendCapStatusResult>) | null;
}

interface ActParams {
  op?: string;
  id?: string;
  label?: string;
  key?: string;
  accountId?: string | null;
  on?: boolean;
  usd?: number | string;
  period?: string;
  priority?: string;
  spentUsd?: number | string;
  remainingAmount?: number | string;
  creditTotal?: number | string;
  creditTotalUsd?: number | string;
  googleCap?: GoogleCapInput | null;
  billingAccount?: string;
  projectId?: string;
  capUsd?: number | string;
}

interface AccountSnapshot {
  remainingUsd: number;
  spentUsd: number;
  capUsd: number;
  count: number;
  state: KeyHealthState;
}

interface KeySnapshot {
  id: string;
  label: string;
  hint: string;
  accountId?: string;
  spentUsd: number;
  remainingUsd: number;
  capUsd: number;
  inflightUsd?: number;
  calibratedAt?: number;
  cooldownReason?: string;
  googleCap?: GoogleCapConfig;
  capSource?: 'google' | 'clanker';
  turns: number;
  estimated: number;
  state: KeyHealthState;
}

interface GeminiApiKeysSnapshot {
  enabled: boolean;
  allowAutomation: boolean;
  priority: PriorityMode;
  autoSwitch: boolean;
  capUsd: number;
  period: CapPeriod;
  resetsAt: string;
  keys: KeySnapshot[];
  byAccount: Record<string, AccountSnapshot>;
  spentUsd: number;
  budgetUsd: number;
  remainingUsd: number;
  unlinkedRemainingUsd: number;
  inflightUsd?: number;
  checkedAt?: number;
}

interface GeminiApiKeysConstructorOptions {
  store: GeminiApiKeysStore;
  secrets: SecretStorageLike;
  now?: () => number;
  onChange?: () => void;
  probeKey?: ((apiKey: string) => Promise<ProbeKeyResult>) | null;
}

interface BillingRoute {
  mode?: 'api' | 'subscription' | string;
  keyId?: string;
  hint?: string;
}

interface BillingTransitionEndpoint {
  mode: 'subscription' | 'api';
  label: string;
  hint?: string;
}

interface BillingTransition {
  from: BillingTransitionEndpoint;
  to: BillingTransitionEndpoint;
  reason: string;
}

const KEY_HEALTH_TTL_MS = 60_000;

const DEFAULT_CAP_USD = 8;
const MIN_START_USD = 0.25; // never start a turn on a key with only pennies left
const WARN_AT = 0.7;
const MAX_KEYS = 8;
const MAX_LABEL = 40;
const UNPRICED_TURN_USD = 0.8; // charged when a turn reports no usable usage (median Neon turn, 2026-12-04), so a key never goes uncounted
const KEY_SHAPE = /^(?:AQ\.[A-Za-z0-9_-]{27,}|[A-Za-z0-9_-]{30,})$/;
const NEON = /^(?:gemini:)?gemini-4-neon(?:-|$)/i;
const PRIORITIES: readonly PriorityMode[] = ['auto', 'api-first', 'subscription-first'];
// Drain Antigravity subscription all the way to 0% before spilling to API keys; mid-turn exhaustion
// auto-continues seamlessly on an API key without stranding the last 1–14% of every 5-hour window.
const AUTO_SUB_LOW_PCT = 0;

const round = (n: number): number => Math.round(n * 10000) / 10000;
const secretName = (id: string): string => `geminiApiKey.${id}`;
const keyTag = (k: { hint?: string; label?: string } | null | undefined): string => (k?.hint ? `…${k.hint}` : k?.label || 'API key');

function subQuotaPct(quotas: QuotasLike | null | undefined): number | null {
  const q = quotas?.gemini;
  if (!q || typeof q !== 'object') return null;
  const vals = [q.remaining, q.secondary?.remaining].filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return vals.length ? Math.min(...vals) : null;
}

/** The model ids the pool pays for. Only Neon has a price in api-prices.js, so only Neon can be counted. */
const covers = (model: unknown): boolean => NEON.test(String(model || ''));

/** Start of the ledger period containing `now`: Monday 00:00 local for a week, the 1st for a month. */
function periodStart(period: string, now: number | Date): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (period === 'month') d.setDate(1);
  else d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

function periodEnd(period: string, now: number | Date): Date {
  const d = periodStart(period, now);
  if (period === 'month') d.setMonth(d.getMonth() + 1);
  else d.setDate(d.getDate() + 7);
  return d;
}

const HISTORY_RETENTION_DAYS = 65;

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function pruneDays(days: Record<string, DaySpendEntry> | null | undefined, now: number): Record<string, DaySpendEntry> | undefined {
  if (!days || typeof days !== 'object') return undefined;
  const cutoff = dayKey(now - HISTORY_RETENTION_DAYS * 86400_000);
  const kept: Record<string, DaySpendEntry> = {};
  for (const [day, entry] of Object.entries(days)) {
    if (day >= cutoff && entry && typeof entry === 'object') kept[day] = entry;
  }
  return Object.keys(kept).length ? kept : undefined;
}

class GeminiApiKeys {
  store: GeminiApiKeysStore;
  secrets: SecretStorageLike;
  now: () => number;
  onChange: () => void;
  probeKey: (apiKey: string) => Promise<ProbeKeyResult>;
  healthCache: Map<string, HealthCacheEntry>;
  enabled: boolean;
  allowAutomation: boolean;
  priority: PriorityMode;
  autoSwitch: boolean;
  capUsd: number;
  period: CapPeriod;
  keys: GeminiKeyRecord[];
  ledger: Record<string, LedgerRow>;
  secretsCache: Map<string, string>;
  inflight: Map<string, InflightEntry>;
  recordedTurns: Set<string>;
  lastCheckedAt: number | null;
  lastInflightPushAt: number;

  constructor({ store, secrets, now = Date.now, onChange = () => {}, probeKey = null }: GeminiApiKeysConstructorOptions) {
    this.store = store;
    this.secrets = secrets;
    this.now = now;
    this.onChange = onChange;
    this.probeKey = typeof probeKey === 'function' ? probeKey : probeGeminiApiKeyHealth;
    this.healthCache = new Map(); // id -> { ok, checkedAt, reason }
    const saved = store.get() || {};
    this.enabled = saved.enabled === true;
    this.allowAutomation = saved.allowAutomation === true;
    this.priority = PRIORITIES.includes(saved.priority as PriorityMode) ? (saved.priority as PriorityMode) : 'auto';
    this.autoSwitch = saved.autoSwitch !== false;
    this.capUsd = typeof saved.capUsd === 'number' && Number.isFinite(saved.capUsd) && saved.capUsd > 0 ? saved.capUsd : DEFAULT_CAP_USD;
    this.period = saved.period === 'week' ? 'week' : 'month';
    this.keys = (saved.keys || []).filter((k) => k?.id && typeof k.label === 'string').slice(0, MAX_KEYS);
    this.ledger = saved.ledger && typeof saved.ledger === 'object' ? saved.ledger : {}; // id -> { since, usd, turns, estimated }
    this.secretsCache = new Map(); // id -> key; filled by load(), so a turn can pick a key synchronously
    this.inflight = new Map(); // turnId -> { keyId, usd }
    this.recordedTurns = new Set(); // idempotent settlement guard per turnId
    this.lastCheckedAt = null;
    this.lastInflightPushAt = 0;
  }

  /**
   * Reads every key from SecretStorage at start-up. An empty answer does not mean the key is gone: a locked or slow keychain
   * says the same. So it stays on the list, is not used, shows as unreadable, and is asked for again a few times.
   */
  async load(retries: number[] = SECRET_RETRY_MS): Promise<this> {
    const before = this.unreadableKeys().length;
    for (const { id } of this.keys) {
      if (this.secretsCache.has(id)) continue;
      const key = await Promise.resolve(this.secrets.get(secretName(id))).catch((error: unknown) => { log.warn('gemini keys', 'The keychain failed:', error); return ''; });
      if (key && this.keys.some((k) => k.id === id)) this.secretsCache.set(id, key);
    }
    const missing = this.unreadableKeys();
    if (missing.length) {
      log.warn('gemini keys', `The keychain returned nothing for ${missing.map((k) => `"${k.label}"`).join(', ')}. ${missing.length === 1 ? 'It stays' : 'They stay'} on the list and ${missing.length === 1 ? 'is' : 'are'} not used.`);
      if (retries.length) setTimeout(() => void this.load(retries.slice(1)), retries[0]).unref?.();
    }
    if (missing.length !== before) this.onChange();
    return this;
  }

  /** Keys on the list whose secret the keychain has not returned. */
  unreadableKeys(): GeminiKeyRecord[] { return this.keys.filter((k) => !this.secretsCache.has(k.id)); }

  /** Re-reads pool metadata and secrets from storage (used when an E2EE vault sync delivers updated keys). */
  async reloadFromStorage(): Promise<this> {
    const saved = this.store.get() || {};
    this.enabled = saved.enabled === true;
    this.allowAutomation = saved.allowAutomation === true;
    this.priority = PRIORITIES.includes(saved.priority as PriorityMode) ? (saved.priority as PriorityMode) : 'auto';
    this.autoSwitch = saved.autoSwitch !== false;
    this.capUsd = typeof saved.capUsd === 'number' && Number.isFinite(saved.capUsd) && saved.capUsd > 0 ? saved.capUsd : DEFAULT_CAP_USD;
    this.period = saved.period === 'week' ? 'week' : 'month';
    this.keys = (saved.keys || []).filter((k) => k?.id && typeof k.label === 'string').slice(0, MAX_KEYS);
    this.ledger = saved.ledger && typeof saved.ledger === 'object' ? saved.ledger : {};
    this.secretsCache.clear();
    this.healthCache.clear();
    for (const { id } of this.keys) {
      const key = await Promise.resolve(this.secrets.get(secretName(id))).catch(() => '');
      if (key) this.secretsCache.set(id, key);
    }
    this.onChange();
    return this;
  }

  save(): unknown {
    const result = this.store.set({
      enabled: this.enabled, allowAutomation: this.allowAutomation,
      priority: this.priority, autoSwitch: this.autoSwitch,
      capUsd: this.capUsd, period: this.period, keys: this.keys, ledger: this.ledger,
    });
    this.onChange();
    return result;
  }

  since(): string { return periodStart(this.period, this.now()).toISOString(); }

  /** One key's row of the ledger for the current period; a row from an earlier period counts as empty. */
  row(id: string): LedgerRow {
    const row = this.ledger[id];
    return row && row.since === this.since() ? row : { since: this.since(), usd: 0, turns: 0, estimated: 0 };
  }

  spent(id: string): number { return this.row(id).usd; }

  /** True when a Google Cloud Spend Cap budget on this key's project is actively enforced. */
  isGoogleEnforced(id: string): boolean {
    const key = this.keys.find((k) => k.id === id);
    return key?.googleCap?.outputState === 'ENFORCED';
  }

  /** True while a key is cooling down after an upstream Google 429 / spend-cap rejection or Google-enforced Spend Cap. */
  isCooledDown(id: string): boolean {
    if (this.isGoogleEnforced(id)) return true;
    const until = Number(this.row(id).cooldownUntil) || 0;
    return until > this.now();
  }

  /**
   * Calibrates a key's current-period spend to match Google AI Studio / GCP Billing exactly
   * (accepts direct USD spent OR remaining/total credit in any currency, e.g. 4.74 € of 9.11 € for a $10 credit).
   */
  async calibrate(id: string, input: CalibrateInput = {}): Promise<{ ok: true; id: string; spentUsd: number; remainingUsd: number } | { ok: false; error: string }> {
    if (!this.keys.some((k) => k.id === id)) return { ok: false, error: 'Key not found.' };
    const usd = computeCalibratedSpentUsd(input);
    if (usd === null) return { ok: false, error: 'Enter a valid spent USD amount or remaining/total credit balance.' };
    const row: LedgerRow = { ...this.row(id), usd: round(usd), estimated: 0, calibratedAt: this.now() };
    delete row.days;
    if (usd < this.capUsd && !this.isGoogleEnforced(id)) {
      delete row.cooldownUntil;
      delete row.cooldownReason;
    }
    this.healthCache.delete(id);
    this.ledger[id] = row;
    await this.save();
    return { ok: true, id, spentUsd: row.usd, remainingUsd: this.remaining(id) };
  }

  /** Records Google-side Spend Cap metadata (either synced via Cloud Billing Budgets API or confirmed in AI Studio). */
  async setGoogleCap(id: string, cap: GoogleCapInput | null = null): Promise<{ ok: true; id: string; googleCap: GoogleCapConfig | null } | { ok: false; error: string }> {
    const key = this.keys.find((k) => k.id === id);
    if (!key) return { ok: false, error: 'Key not found.' };
    if (!cap) {
      delete key.googleCap;
      await this.save();
      return { ok: true, id, googleCap: null };
    }
    const capUsd = Number(cap.capUsd);
    key.googleCap = {
      ...(Number.isFinite(capUsd) && capUsd > 0 ? { capUsd: round(capUsd) } : {}),
      outputState: String(cap.outputState || 'CONFIGURED'),
      ...(cap.projectId ? { projectId: String(cap.projectId).trim() } : {}),
      ...(cap.billingAccount ? { billingAccount: String(cap.billingAccount).trim() } : {}),
      ...(cap.budgetName ? { budgetName: String(cap.budgetName).trim() } : {}),
      source: cap.source === 'api' ? 'api' : 'manual',
      verifiedAt: Number(cap.verifiedAt) || this.now(),
    };
    await this.save();
    return { ok: true, id, googleCap: key.googleCap };
  }

  /** Programmatically creates/updates a real Google Cloud Spend Cap Budget for `id` via Cloud Billing Budgets API. */
  async syncGoogleCap(
    id: string,
    { billingAccount, projectId, capUsd }: { billingAccount?: string; projectId?: string; capUsd?: number | string } = {},
    hooks: SyncGoogleCapHooks = {},
  ): Promise<{ ok: true; id: string; googleCap: GoogleCapConfig | undefined } | { ok: false; error: string }> {
    const key = this.keys.find((k) => k.id === id);
    if (!key) return { ok: false, error: 'Key not found.' };
    const targetCap = Number.isFinite(Number(capUsd)) && Number(capUsd) > 0 ? Number(capUsd) : this.capUsd;
    const syncFn = typeof hooks.syncGoogleCap === 'function' ? hooks.syncGoogleCap : syncGoogleSpendCap;
    const res = await syncFn({
      billingAccount: billingAccount || key.googleCap?.billingAccount || '',
      projectId: projectId || key.googleCap?.projectId || '',
      capUsd: targetCap,
      displayName: `Clanker Gemini Cap (${key.label || key.hint || key.id})`,
    });
    if (!res?.ok) return { ok: false, error: res?.error || 'Could not sync Google Spend Cap.' };
    await this.setGoogleCap(id, { ...res, source: 'api' });
    return { ok: true, id, googleCap: key.googleCap };
  }

  /** Marks a key temporarily unavailable after an upstream Google rate/spend-cap 429 so other keys take over. */
  async markExhausted(id: string, { cooldownMs = 6 * 3600_000, reason = '' }: { cooldownMs?: number; reason?: string } = {}): Promise<boolean> {
    if (!this.keys.some((k) => k.id === id)) return false;
    const ms = Math.max(60_000, Math.min(7 * 86400_000, Number(cooldownMs) || 6 * 3600_000));
    const row: LedgerRow = { ...this.row(id), cooldownUntil: this.now() + ms, ...(reason ? { cooldownReason: String(reason).slice(0, 200) } : {}) };
    this.healthCache.delete(id);
    this.ledger[id] = row;
    await this.save();
    return true;
  }

  /**
   * Preflight-checks whether `id` is actually usable on Google AI Studio right now (not blocked by a
   * Google-side project spend cap, billing hold, or 429 quota limit). Healthy results are cached briefly
   * so consecutive turns add zero latency; exhausted keys are immediately marked cooled down with Google's reason.
   */
  async checkKeyHealth(
    id: string,
    {
      force = false,
      probeImpl = null,
      readCapImpl = null,
    }: {
      force?: boolean;
      probeImpl?: ((apiKey: string) => Promise<ProbeKeyResult>) | null;
      readCapImpl?: ((options: { billingAccount: string; projectId: string }) => Promise<GoogleSpendCapStatusResult>) | null;
    } = {},
  ): Promise<KeyHealthResult> {
    const key = this.keys.find((k) => k.id === id);
    if (!key) return { ok: false, exhausted: true, capSource: 'google', reason: 'API key not found.' };
    if (this.isCooledDown(id)) {
      const reason = this.isGoogleEnforced(id)
        ? 'Google Cloud Spend Cap is enforced on this project.'
        : (this.row(id).cooldownReason || 'Google AI Studio spend cap or quota reached.');
      return { ok: false, exhausted: true, capSource: 'google', reason };
    }
    const now = this.now();
    const cached = this.healthCache.get(id);
    if (!force && cached?.ok && now - cached.checkedAt < KEY_HEALTH_TTL_MS) {
      return { ok: true, cached: true };
    }
    if (key.googleCap?.source === 'api' && key.googleCap.billingAccount && key.googleCap.projectId) {
      try {
        const readCap = typeof readCapImpl === 'function' ? readCapImpl : readGoogleSpendCapStatus;
        const status = await readCap({ billingAccount: key.googleCap.billingAccount, projectId: key.googleCap.projectId });
        if (status?.ok && status.found && status.outputState === 'ENFORCED') {
          await this.setGoogleCap(id, { ...key.googleCap, outputState: 'ENFORCED', ...(status.capUsd ? { capUsd: status.capUsd } : {}), verifiedAt: now });
          const reason = `Google Cloud Spend Cap${status.capUsd ? ` ($${status.capUsd})` : ''} is enforced on this project.`;
          await this.markExhausted(id, { reason });
          return { ok: false, exhausted: true, capSource: 'google', reason };
        }
      } catch { /* fall through to lightweight key probe */ }
    }
    const secret = this.secretsCache.get(id);
    if (!secret) return { ok: false, exhausted: true, capSource: 'google', reason: 'The keychain does not return this API key. Enter it again in Settings.' };
    const probe = typeof probeImpl === 'function' ? probeImpl : this.probeKey;
    if (typeof probe !== 'function') return { ok: true, skipped: true };
    const res = await probe(secret);
    if (res && res.ok === false && res.exhausted) {
      const reason = res.reason || 'Google AI Studio spend cap or quota reached.';
      await this.markExhausted(id, { reason });
      return { ok: false, exhausted: true, capSource: 'google', status: res.status, reason };
    }
    if (!res?.skipped) this.healthCache.set(id, { ok: true, checkedAt: now });
    return { ok: true, ...(res?.skipped ? { skipped: true } : {}) };
  }

  /** Picks the best available API key that passes Google AI Studio preflight; skips and marks exhausted any capped keys. */
  async pickHealthy({
    excludeId = null,
    force = false,
    probeImpl = null,
    readCapImpl = null,
  }: {
    excludeId?: string | null;
    force?: boolean;
    probeImpl?: ((apiKey: string) => Promise<ProbeKeyResult>) | null;
    readCapImpl?: ((options: { billingAccount: string; projectId: string }) => Promise<GoogleSpendCapStatusResult>) | null;
  } = {}): Promise<PickHealthyResult> {
    const excluded = new Set<string>(excludeId ? [excludeId] : []);
    const rejected: Array<{ id: string; label: string; hint: string; reason?: string }> = [];
    for (let i = 0; i < this.keys.length; i++) {
      let candidate: PickedKey | null = null;
      const floor = Math.min(MIN_START_USD, this.capUsd);
      for (const { id, label, hint } of this.keys) {
        if (excluded.has(id) || this.isCooledDown(id)) continue;
        const secret = this.secretsCache.get(id);
        const left = this.remaining(id);
        if (secret && left >= floor && (!candidate || left > candidate.left)) {
          candidate = { id, label, hint: hint || '', key: secret, left };
        }
      }
      if (!candidate) break;
      const health = await this.checkKeyHealth(candidate.id, { force, probeImpl, readCapImpl });
      if (health.ok) return { key: candidate, rejected };
      excluded.add(candidate.id);
      rejected.push({ id: candidate.id, label: candidate.label, hint: candidate.hint, reason: health.reason });
    }
    return { key: null, rejected };
  }

  /** Total live in-flight spend reserved on `id`, optionally excluding one turnId (the caller's own turn). */
  inflightForKey(id: string, excludeTurnId: string | null = null): number {
    let sum = 0;
    for (const [turnId, entry] of this.inflight) {
      if (entry.keyId === id && turnId !== excludeTurnId) sum += entry.usd;
    }
    return round(sum);
  }

  remaining(id: string, { includeInflight = true, excludeTurnId = null }: { includeInflight?: boolean; excludeTurnId?: string | null } = {}): number {
    const busy = includeInflight ? this.inflightForKey(id, excludeTurnId) : 0;
    return Math.max(0, round(this.capUsd - this.spent(id) - busy));
  }

  reserve(keyId: string | null | undefined, turnId: string | null | undefined, initialUsd = 0): void {
    if (!keyId || !turnId) return;
    this.inflight.set(turnId, { keyId, usd: Math.max(0, round(Number(initialUsd) || 0)) });
  }

  updateInflight(turnId: string, usd: number): void {
    const entry = this.inflight.get(turnId);
    if (!entry) return;
    const prev = entry.usd;
    const next = Math.max(prev, round(Number(usd) || 0));
    if (next === prev) return;
    entry.usd = next;
    const now = this.now();
    if (next - prev >= 0.01 && now - this.lastInflightPushAt >= 2500) {
      this.lastInflightPushAt = now;
      this.onChange();
    }
  }

  release(turnId: string | null | undefined): void {
    if (turnId) this.inflight.delete(turnId);
  }

  /** Reconciles the current period's ledger with persisted storage and clears expired cooldowns/periods. */
  syncFromStore(): boolean {
    const now = this.now();
    const currentSince = this.since();
    let changed = false;
    const saved = this.store.get?.() || null;
    if (saved && typeof saved === 'object' && saved.ledger && typeof saved.ledger === 'object') {
      for (const { id } of this.keys) {
        const stored = saved.ledger[id];
        if (!stored || stored.since !== currentSince) continue;
        const local = this.ledger[id];
        if (!local || local.since !== currentSince) {
          this.ledger[id] = { ...stored };
          changed = true;
          continue;
        }
        const mergedUsd = Math.max(Number(local.usd) || 0, Number(stored.usd) || 0);
        const mergedTurns = Math.max(Number(local.turns) || 0, Number(stored.turns) || 0);
        const mergedEst = Math.max(Number(local.estimated) || 0, Number(stored.estimated) || 0);
        const mergedCooldown = Math.max(Number(local.cooldownUntil) || 0, Number(stored.cooldownUntil) || 0);
        if (mergedUsd !== local.usd || mergedTurns !== local.turns || mergedEst !== (local.estimated || 0) || mergedCooldown !== (Number(local.cooldownUntil) || 0)) {
          this.ledger[id] = {
            ...local,
            usd: round(mergedUsd),
            turns: mergedTurns,
            estimated: mergedEst,
            ...(mergedCooldown > now ? { cooldownUntil: mergedCooldown, ...(stored.cooldownReason && !local.cooldownReason ? { cooldownReason: stored.cooldownReason } : {}) } : {}),
          };
          changed = true;
        }
      }
    }
    for (const [id, row] of Object.entries(this.ledger)) {
      if (!row || row.since !== currentSince) {
        delete this.ledger[id];
        changed = true;
        continue;
      }
      if (row.cooldownUntil && Number(row.cooldownUntil) <= now) {
        const next = { ...row };
        delete next.cooldownUntil;
        delete next.cooldownReason;
        this.ledger[id] = next;
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Immediately recalculates all key spend: reconciles persisted ledger/cooldowns, optionally refreshes
   * live pricing and polls active in-flight turns, stamps `lastCheckedAt`, and pushes a fresh snapshot.
   */
  async refresh({ syncActive = null, refreshPrices = null, checkGoogleCap = null }: RefreshOptions = {}): Promise<{ ok: true; checkedAt: number; snapshot: GeminiApiKeysSnapshot }> {
    let dirty = this.syncFromStore();
    if (typeof refreshPrices === 'function') {
      try { await refreshPrices(); } catch { /* offline or unavailable: bundled prices stand */ }
    }
    if (typeof syncActive === 'function') {
      try { await syncActive(); } catch { /* active run poll failed: keep last known spend */ }
    }
    const readCap = typeof checkGoogleCap === 'function' ? checkGoogleCap : readGoogleSpendCapStatus;
    for (const key of this.keys) {
      if (key.googleCap?.source === 'api' && key.googleCap.billingAccount && key.googleCap.projectId) {
        try {
          const status = await readCap({ billingAccount: key.googleCap.billingAccount, projectId: key.googleCap.projectId });
          if (status?.ok && status.found) {
            const nextState = status.outputState || key.googleCap.outputState;
            const nextCap = status.capUsd ?? key.googleCap.capUsd;
            if (nextState !== key.googleCap.outputState || nextCap !== key.googleCap.capUsd) {
              key.googleCap = { ...key.googleCap, outputState: nextState, ...(nextCap ? { capUsd: nextCap } : {}), verifiedAt: this.now() };
              dirty = true;
            }
          }
        } catch { /* ignore offline / gcloud unavailable */ }
      }
    }
    if (this.syncFromStore()) dirty = true;
    this.lastCheckedAt = this.now();
    if (dirty) {
      await this.store.set({
        enabled: this.enabled, allowAutomation: this.allowAutomation,
        priority: this.priority, autoSwitch: this.autoSwitch,
        capUsd: this.capUsd, period: this.period, keys: this.keys, ledger: this.ledger,
      });
    }
    this.onChange();
    return { ok: true, checkedAt: this.lastCheckedAt, snapshot: this.snapshot() };
  }

  async add(label: string | undefined, key: string | undefined, accountId: string | null = null): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
    const secret = String(key || '').trim();
    if (!KEY_SHAPE.test(secret)) return { ok: false, error: 'Enter the full Google AI Studio API key without spaces (AQ. or AIza).' };
    const twin = [...this.secretsCache].find(([, value]) => value === secret);
    if (twin) return { ok: false, error: `This key is already in the pool as ${this.keys.find((k) => k.id === twin[0])?.label}.` };
    // Entered again because the keychain lost it: the same row, with its name and what it has spent.
    const lost = this.unreadableKeys().find((k) => k.hint === secret.slice(-4));
    if (lost) {
      await this.secrets.store(secretName(lost.id), secret);
      this.secretsCache.set(lost.id, secret);
      await this.save();
      return { ok: true, id: lost.id };
    }
    if (this.keys.length >= MAX_KEYS) return { ok: false, error: `At most ${MAX_KEYS} keys.` };
    const id = `k${crypto.randomBytes(4).toString('hex')}`;
    const name = String(label || '').trim().slice(0, MAX_LABEL) || `Key ${this.keys.length + 1}`;
    const linked = typeof accountId === 'string' && accountId.trim() ? accountId.trim() : null;
    await this.secrets.store(secretName(id), secret);
    this.secretsCache.set(id, secret);
    this.keys.push({ id, label: name, hint: secret.slice(-4), ...(linked ? { accountId: linked } : {}) });
    if (this.keys.length === 1) this.enabled = true; // the first key is the user's request to use it
    await this.save();
    return { ok: true, id };
  }

  async remove(id: string): Promise<boolean> {
    if (!this.keys.some((k) => k.id === id)) return false;
    this.keys = this.keys.filter((k) => k.id !== id);
    delete this.ledger[id];
    this.secretsCache.delete(id);
    for (const [turnId, entry] of this.inflight) if (entry.keyId === id) this.inflight.delete(turnId);
    await this.secrets.delete(secretName(id));
    if (!this.keys.length) this.enabled = false;
    await this.save();
    return true;
  }

  async rename(id: string, label: string | undefined): Promise<boolean> {
    const key = this.keys.find((k) => k.id === id);
    const name = String(label || '').trim().slice(0, MAX_LABEL);
    if (!key || !name || key.label === name) return false;
    key.label = name;
    await this.save();
    return true;
  }

  async linkAccount(id: string, accountId: string | null | undefined): Promise<boolean> {
    const key = this.keys.find((k) => k.id === id);
    if (!key) return false;
    const next = typeof accountId === 'string' && accountId.trim() ? accountId.trim() : null;
    if (next) key.accountId = next;
    else delete key.accountId;
    await this.save();
    return true;
  }

  async setEnabled(on: unknown): Promise<void> { this.enabled = Boolean(on) && this.keys.length > 0; await this.save(); }
  async setAllowAutomation(on: unknown): Promise<void> { this.allowAutomation = Boolean(on); await this.save(); }
  async setPriority(priority: string | undefined): Promise<boolean> {
    if (!PRIORITIES.includes(priority as PriorityMode)) return false;
    this.priority = priority as PriorityMode;
    await this.save();
    return true;
  }
  async setAutoSwitch(on: unknown): Promise<void> { this.autoSwitch = Boolean(on); await this.save(); }

  async setCap(usd: number | string | undefined): Promise<boolean> {
    const value = Number(usd);
    if (!Number.isFinite(value) || value <= 0 || value > 1000) return false;
    this.capUsd = round(value);
    await this.save();
    return true;
  }

  /**
   * Switches the cap period (`month` <-> `week`) WITHOUT wiping active spend.
   * Re-anchors current-period rows into the new period, and uses per-day history when available
   * so switching month -> week -> month keeps earlier-in-month spend intact.
   */
  async setPeriod(period: string | undefined): Promise<void> {
    const nextPeriod: CapPeriod = period === 'week' ? 'week' : 'month';
    if (nextPeriod === this.period) return;
    const now = this.now();
    const oldSinceIso = periodStart(this.period, now).toISOString();
    const oldSinceMs = Date.parse(oldSinceIso);
    const newSinceDate = periodStart(nextPeriod, now);
    const newSinceIso = newSinceDate.toISOString();
    const newSinceMs = newSinceDate.getTime();
    const newSinceDay = dayKey(newSinceMs);
    for (const { id } of this.keys) {
      const row = this.ledger[id];
      if (!row || !row.since) continue;
      const rowSinceMs = Date.parse(row.since);
      const isActiveOld = row.since === oldSinceIso || (Number.isFinite(rowSinceMs) && rowSinceMs === oldSinceMs);
      const overlapsNew = Number.isFinite(rowSinceMs) && rowSinceMs >= newSinceMs;
      const hasDays = Boolean(row.days && typeof row.days === 'object' && Object.keys(row.days).length > 0);
      if (!isActiveOld && !overlapsNew && !hasDays) continue;

      const next: LedgerRow = { ...row, since: newSinceIso };
      if (hasDays && row.days && !row.calibratedAt) {
        let usd = 0;
        let turns = 0;
        let estimated = 0;
        for (const [day, entry] of Object.entries(row.days)) {
          if (day >= newSinceDay) {
            usd += Number(entry?.usd) || 0;
            turns += Number(entry?.turns) || 0;
            estimated += Number(entry?.estimated) || 0;
          }
        }
        if (nextPeriod === 'month' && isActiveOld && usd < (Number(row.usd) || 0)) {
          next.usd = round(Number(row.usd) || 0);
          next.turns = Math.max(turns, Number(row.turns) || 0);
          next.estimated = Math.max(estimated, Number(row.estimated) || 0);
        } else {
          next.usd = round(usd);
          next.turns = turns;
          next.estimated = estimated;
        }
      } else if (isActiveOld || overlapsNew) {
        next.usd = round(Number(row.usd) || 0);
      } else {
        continue;
      }
      this.ledger[id] = next;
    }
    this.period = nextPeriod;
    await this.save();
  }

  /** True when the pool can back a Neon turn on an API key (used by Auto-Routing and scheduler availability checks). */
  hasAvailableBudget(model: unknown, { source = 'auto' }: { source?: string } = {}): boolean {
    if (!this.enabled || !this.keys.length || !covers(model)) return false;
    if (source !== 'manual' && !this.allowAutomation) return false;
    if (this.priority !== 'api-first' && !this.autoSwitch) return false;
    return Boolean(this.pick());
  }

  /** Remaining API key budget as 0..100 for Auto-Routing quota health, or null when the pool cannot back this model. */
  budgetRemainingPct(model: unknown, { source = 'auto' }: { source?: string } = {}): number | null {
    if (!this.hasAvailableBudget(model, { source })) return null;
    const total = this.capUsd * this.keys.length;
    if (!(total > 0)) return null;
    const left = this.keys.reduce((sum, k) => sum + (this.isCooledDown(k.id) ? 0 : this.remaining(k.id)), 0);
    return Math.max(1, Math.min(100, Math.round((left / total) * 100)));
  }

  /** The key the next Neon turn uses: the one with the most room left (>= MIN_START_USD when cap permits), or null. */
  pick({ excludeId = null }: { excludeId?: string | null } = {}): PickedKey | null {
    const floor = Math.min(MIN_START_USD, this.capUsd);
    let best: PickedKey | null = null;
    for (const { id, label, hint } of this.keys) {
      if (excludeId && id === excludeId) continue;
      if (this.isCooledDown(id)) continue;
      const key = this.secretsCache.get(id);
      const left = this.remaining(id);
      if (key && left >= floor && (!best || left > best.left)) best = { id, label, hint: hint || '', key, left };
    }
    return best;
  }

  /**
   * What a turn on `model` does:
   * - `{ use: false }` when the pool is off, doesn't cover `model`, `skipApiKey` is set, an automated turn runs with
   *   `allowAutomation` off, or priority chooses Antigravity subscription for this turn.
   * - `{ use: true, id, label, hint, key, left, capUsd, switchNotice? }` with the selected key.
   * - `{ use: false, fallbackNotice, resetsAt }` when every key is capped and auto-switch (or automation) falls back to subscription.
   * - `{ use: false, blocked, resetsAt, capUsd, period }` when every key is capped on a manual turn with auto-switch off.
   */
  plan(model: unknown, { source = 'manual', skipApiKey = false, keyId = null, quotas = null, subSignedIn = true, prevMode = null }: PlanOptions = {}): PlanResult {
    if (skipApiKey || !this.enabled || !this.keys.length || !covers(model)) return { use: false };
    const isAutomated = source !== 'manual';
    if (isAutomated && !this.allowAutomation) return { use: false };
    const resets = periodEnd(this.period, this.now());
    const resetsAt = resets.toISOString();
    if (keyId) {
      const target = this.keys.find((k) => k.id === keyId);
      const secret = target && this.secretsCache.get(keyId);
      const left = target ? this.remaining(keyId) : 0;
      const floor = Math.min(MIN_START_USD, this.capUsd);
      if (target && secret && left >= floor && !this.isCooledDown(keyId)) {
        return { use: true, id: target.id, label: target.label, hint: target.hint || '', key: secret, left, capUsd: this.capUsd };
      }
    }
    const subPct = subQuotaPct(quotas);
    const subConfirmedReady = (minPct = 0): boolean => subSignedIn === true && subPct !== null && subPct > minPct;
    if (this.priority === 'subscription-first' || this.priority === 'auto') {
      const minPct = this.priority === 'auto' ? AUTO_SUB_LOW_PCT : 0;
      // Never switch off an active Gemini API key route back to Antigravity CLI until the active
      // CLI account is confirmed signed in AND has confirmed remaining quota (> minPct).
      if (prevMode === 'api' && !subConfirmedReady(minPct)) {
        if (this.autoSwitch) {
          const key = this.pick();
          if (key) {
            return { use: true, id: key.id, label: key.label, hint: key.hint, key: key.key, left: key.left, capUsd: this.capUsd };
          }
        }
        return { use: false };
      }
      // If Antigravity CLI is explicitly signed out / unavailable, prefer an API key over failing on CLI.
      if (subSignedIn === false) {
        if (!this.autoSwitch) return { use: false };
        const key = this.pick();
        if (key) {
          return {
            use: true, id: key.id, label: key.label, hint: key.hint, key: key.key, left: key.left, capUsd: this.capUsd,
            subSignedOut: true,
            switchNotice: `Switched to Gemini API key (${keyTag(key)}) — Antigravity account is not signed in.`,
          };
        }
        return { use: false };
      }
      // Save API budget: stay on Antigravity subscription even at 1% so every 5-hour window is
      // fully used; only start on API keys once subscription quota reaches 0% (a turn that hits 0%
      // mid-flight automatically continues on an API key via extension.js spill-to-API).
      if (subPct === null || subPct > minPct || !this.autoSwitch) return { use: false };
      const key = this.pick();
      if (key) {
        return {
          use: true, id: key.id, label: key.label, hint: key.hint, key: key.key, left: key.left, capUsd: this.capUsd,
          switchNotice: `Switched to Gemini API key (${keyTag(key)}) — Antigravity subscription quota reached.`,
        };
      }
      return { use: false };
    }
    // priority === 'api-first'
    const key = this.pick();
    if (key) return { use: true, id: key.id, label: key.label, hint: key.hint, key: key.key, left: key.left, capUsd: this.capUsd };
    const unreadable = this.unreadableKeys().length;
    if (unreadable === this.keys.length) {
      const why = `The keychain does not return ${unreadable === 1 ? 'your Gemini API key' : 'any of your Gemini API keys'}. Unlock it, or enter the key again in Settings.`;
      return this.autoSwitch || isAutomated
        ? { use: false, fallbackNotice: `Switched to Antigravity subscription. ${why}` }
        : { use: false, capUsd: this.capUsd, period: this.period, blocked: why };
    }
    if (this.autoSwitch || isAutomated) {
      return {
        use: false, resetsAt,
        fallbackNotice: `Switched to Antigravity subscription: every Gemini API key reached its $${this.capUsd} cap.`,
      };
    }
    return {
      use: false,
      resetsAt,
      capUsd: this.capUsd,
      period: this.period,
      blocked: `Every Gemini API key has reached its $${this.capUsd} cap this ${this.period}. The caps reset ${resets.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}.`,
    };
  }

  /**
   * Adds a finished or stopped turn's cost to its key, idempotent by `turnId`.
   * `usd` null/0 (no usable usage) is charged at UNPRICED_TURN_USD ($0.80) and marked estimated.
   */
  async record(
    id: string,
    usd: number | null | undefined,
    { turnId = null, estimated = false }: { turnId?: string | null; estimated?: boolean } = {},
  ): Promise<{ id: string; usd: number; estimated: boolean; spentUsd: number; capUsd: number } | null> {
    if (turnId) {
      this.release(turnId);
      if (this.recordedTurns.has(turnId)) return null;
      this.recordedTurns.add(turnId);
      if (this.recordedTurns.size > 500) {
        const first = this.recordedTurns.values().next();
        if (!first.done) this.recordedTurns.delete(first.value);
      }
    }
    if (!this.keys.some((k) => k.id === id)) return null;
    const row: LedgerRow = { ...this.row(id) };
    const numericUsd = Number(usd);
    const guessed = !(numericUsd > 0);
    const amount = round(guessed ? UNPRICED_TURN_USD : numericUsd);
    const now = this.now();
    const today = dayKey(now);
    const prevDays: Record<string, DaySpendEntry> = row.days && typeof row.days === 'object' ? { ...row.days } : {};
    const prevToday = prevDays[today] || { usd: 0, turns: 0, estimated: 0 };
    prevDays[today] = {
      usd: round((Number(prevToday.usd) || 0) + amount),
      turns: (Number(prevToday.turns) || 0) + 1,
      estimated: (Number(prevToday.estimated) || 0) + (guessed || estimated ? 1 : 0),
    };
    const days = pruneDays(prevDays, now);
    row.usd = round(row.usd + amount);
    row.turns += 1;
    if (guessed || estimated) row.estimated = (row.estimated || 0) + 1;
    if (days) row.days = days;
    this.ledger[id] = row;
    await this.save();
    return { id, usd: amount, estimated: guessed || Boolean(estimated), spentUsd: row.usd, capUsd: this.capUsd };
  }

  /** The Settings card's actions. */
  async act(
    { op, id, label, key, accountId, on, usd, period, priority, spentUsd, remainingAmount, creditTotal, creditTotalUsd, googleCap, billingAccount, projectId, capUsd }: ActParams = {},
    hooks: SyncGoogleCapHooks & RefreshOptions = {},
  ): Promise<unknown> {
    if (op === 'add') return this.add(label, key, accountId);
    if (op === 'remove') return { ok: await this.remove(id || '') };
    if (op === 'rename') return { ok: await this.rename(id || '', label) };
    if (op === 'link') return { ok: await this.linkAccount(id || '', accountId) };
    if (op === 'enable') return { ok: (await this.setEnabled(on), true) };
    if (op === 'allowAutomation') return { ok: (await this.setAllowAutomation(on), true) };
    if (op === 'priority') return { ok: await this.setPriority(priority) };
    if (op === 'autoSwitch') return { ok: (await this.setAutoSwitch(on), true) };
    if (op === 'cap') return (await this.setCap(usd)) ? { ok: true } : { ok: false, error: 'Enter a cap in dollars, for example 8.' };
    if (op === 'period') return { ok: (await this.setPeriod(period), true) };
    if (op === 'calibrate') return this.calibrate(id || '', { spentUsd, remainingAmount, creditTotal, creditTotalUsd });
    if (op === 'setGoogleCap') return this.setGoogleCap(id || '', googleCap ?? null);
    if (op === 'syncGoogleCap') return this.syncGoogleCap(id || '', { billingAccount, projectId, capUsd }, hooks);
    if (op === 'refresh') return this.refresh(hooks);
    return { ok: false };
  }

  snapshot(): GeminiApiKeysSnapshot {
    const now = this.now();
    const byAccount: Record<string, AccountSnapshot> = {};
    const keys: KeySnapshot[] = this.keys.map(({ id, label, hint, accountId, googleCap }) => {
      const row = this.row(id);
      const settledUsd = row.usd;
      const inflightUsd = this.inflightForKey(id);
      const spentUsd = round(settledUsd + inflightUsd);
      const remainingUsd = this.remaining(id, { includeInflight: true });
      const ratio = spentUsd / this.capUsd;
      const cooledDown = this.isCooledDown(id);
      const googleEnforced = this.isGoogleEnforced(id);
      const state: KeyHealthState = !this.secretsCache.has(id) ? 'unreadable' : cooledDown || remainingUsd < Math.min(MIN_START_USD, this.capUsd) || ratio >= 1 ? 'capped' : ratio >= WARN_AT ? 'warn' : 'ok';
      const capSource: 'google' | 'clanker' | null = googleEnforced || (cooledDown && row.cooldownReason) ? 'google' : state === 'capped' ? 'clanker' : null;
      if (accountId && state !== 'unreadable') {
        const cur = byAccount[accountId] || { remainingUsd: 0, spentUsd: 0, capUsd: 0, count: 0, state: 'ok' as KeyHealthState };
        cur.remainingUsd = round(cur.remainingUsd + remainingUsd);
        cur.spentUsd = round(cur.spentUsd + spentUsd);
        cur.capUsd = round(cur.capUsd + this.capUsd);
        cur.count += 1;
        byAccount[accountId] = cur;
      }
      return {
        id, label, hint: hint || '', ...(accountId ? { accountId } : {}),
        spentUsd, remainingUsd: round(remainingUsd), capUsd: this.capUsd,
        ...(inflightUsd > 0 ? { inflightUsd } : {}),
        ...(row.calibratedAt ? { calibratedAt: row.calibratedAt } : {}),
        ...(row.cooldownReason && cooledDown ? { cooldownReason: row.cooldownReason } : {}),
        ...(googleCap ? { googleCap } : {}),
        ...(capSource ? { capSource } : {}),
        turns: row.turns, estimated: row.estimated || 0, state,
      };
    });
    for (const acc of Object.values(byAccount)) {
      const ratio = acc.capUsd > 0 ? acc.spentUsd / acc.capUsd : 1;
      acc.state = acc.remainingUsd < Math.min(MIN_START_USD, this.capUsd) || ratio >= 1 ? 'capped' : ratio >= WARN_AT ? 'warn' : 'ok';
    }
    const spentUsd = round(keys.reduce((sum, k) => sum + k.spentUsd, 0));
    const inflightUsd = round(keys.reduce((sum, k) => sum + (k.inflightUsd || 0), 0));
    const budgetUsd = round(this.capUsd * keys.length);
    const remainingUsd = round(keys.reduce((sum, k) => sum + k.remainingUsd, 0));
    const unlinkedRemainingUsd = round(keys.filter((k) => !k.accountId).reduce((sum, k) => sum + k.remainingUsd, 0));
    return {
      enabled: this.enabled, allowAutomation: this.allowAutomation,
      priority: this.priority, autoSwitch: this.autoSwitch,
      capUsd: this.capUsd, period: this.period,
      resetsAt: periodEnd(this.period, now).toISOString(), keys, byAccount,
      spentUsd, budgetUsd, remainingUsd, unlinkedRemainingUsd,
      ...(inflightUsd > 0 ? { inflightUsd } : {}),
      ...(this.lastCheckedAt ? { checkedAt: this.lastCheckedAt } : {}),
    };
  }
}

let current: GeminiApiKeys | null = null;
const setCurrent = (instance: GeminiApiKeys | null): void => { current = instance; };
const getCurrent = (): GeminiApiKeys | null => current;

/**
 * Computes a one-time transition descriptor when a chat's Gemini billing route actually changes
 * (Antigravity CLI <-> Gemini API key, or API key A -> API key B). Returns null when staying
 * on the same route (or starting normally on Antigravity CLI) so prompts never repeat the notice.
 */
function describeBillingTransition(
  prevRoute: BillingRoute | null | undefined,
  nextRoute: BillingRoute | null | undefined,
  { reason = '' }: { reason?: string } = {},
): BillingTransition | null {
  if (!nextRoute || !nextRoute.mode) return null;
  const prev = prevRoute && prevRoute.mode ? prevRoute : null;
  if (!prev) {
    if (nextRoute.mode !== 'api') return null;
    return {
      from: { mode: 'subscription', label: 'Antigravity CLI' },
      to: { mode: 'api', label: 'Gemini API', ...(nextRoute.hint ? { hint: nextRoute.hint } : {}) },
      reason: reason || 'Quota reached',
    };
  }
  const sameRoute = prev.mode === nextRoute.mode && (nextRoute.mode !== 'api' || (prev.keyId || '') === (nextRoute.keyId || ''));
  if (sameRoute) return null;
  if (prev.mode === 'subscription' && nextRoute.mode === 'api') {
    return {
      from: { mode: 'subscription', label: 'Antigravity CLI' },
      to: { mode: 'api', label: 'Gemini API', ...(nextRoute.hint ? { hint: nextRoute.hint } : {}) },
      reason: reason || 'Quota reached',
    };
  }
  if (prev.mode === 'api' && nextRoute.mode === 'subscription') {
    return {
      from: { mode: 'api', label: 'Gemini API', ...(prev.hint ? { hint: prev.hint } : {}) },
      to: { mode: 'subscription', label: 'Antigravity CLI' },
      reason: reason || 'Usage reset',
    };
  }
  if (prev.mode === 'api' && nextRoute.mode === 'api') {
    return {
      from: { mode: 'api', label: 'Gemini API', ...(prev.hint ? { hint: prev.hint } : {}) },
      to: { mode: 'api', label: 'Gemini API', ...(nextRoute.hint ? { hint: nextRoute.hint } : {}) },
      reason: reason || 'Key cap reached',
    };
  }
  return null;
}

module.exports = { GeminiApiKeys, covers, periodStart, periodEnd, setCurrent, getCurrent, subQuotaPct, describeBillingTransition, DEFAULT_CAP_USD, MIN_START_USD, UNPRICED_TURN_USD, MAX_KEYS, PRIORITIES, AUTO_SUB_LOW_PCT };
