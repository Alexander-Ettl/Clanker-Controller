'use strict';

// Where the quota numbers come from: Antigravity's language server (Gemini and Claude/GPT), Claude Code's own files and
// local usage cache (Claude), and Codex's session logs (Codex). Ported from the retired usage status-bar
// extension, so the panel no longer needs a second extension for its gauges. lib/quota-bridge.js shapes
// what this returns; nothing here touches `vscode`.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const accountEnv = (...args) => require('./provider-accounts.ts').accountEnv(...args);
const fetchQuotaSummary = (...args) => require('./antigravity-quota.ts').fetchQuotaSummary(...args);
const readCopilotUsage = (...args) => require('./copilot-usage.ts').readCopilotUsage(...args);
const readCodexLiveUsage = (...args) => require('./codex-live-usage.ts').readCodexLiveUsage(...args);
const readGrokUsage = (...args) => require('./grok-usage.ts').readGrokUsage(...args);
const readAllAcpQuotas = (...args) => require('./acp-quota.ts').readAllAcpQuotas(...args);
const getProviders = () => require('./providers/index.ts');

const POLL_INTERVAL_MS = 5_000;
const CODEX_TAIL_BYTES = 512 * 1024;
// Claude Code keeps `.claude.json` beside its config folder (`~/.claude.json`) unless CLAUDE_CONFIG_DIR moves everything
// into one folder. The synced Nextcloud folder is only the fallback for machines that have no home-folder install.
function claudeFiles(home = os.homedir(), configDir = process.env.CLAUDE_CONFIG_DIR) {
  const inDir = (dir) => ({ dir, state: path.join(dir, '.claude.json') });
  if (configDir) return inDir(configDir);
  const dir = path.join(home, '.claude');
  if (fs.existsSync(path.join(home, '.claude.json'))) return { dir, state: path.join(home, '.claude.json') };
  return inDir(path.join(home, 'Nextcloud', 'ClaudeConfig'));
}
const claudeConfigPath = () => claudeFiles().dir;
const codexSessionsPath = () => path.join(accountEnv('codex').CODEX_HOME || process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
const stripBom = (text) => text.replace(/^﻿/, '');

// ---- Parsers (pure) -------------------------------------------------------------------------------------

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function percent(value) {
  const number = finiteNumber(value);
  if (number === null) return null;
  return Math.round(Math.min(100, Math.max(0, number)));
}

function parseClaudeCache(value) {
  if (!value || value.hasData !== true) return null;
  const used = percent(value.used);
  const resetsAt = finiteNumber(value.resetsAt);
  if (used === null || resetsAt === null) return null;
  const suppliedRemaining = percent(value.remaining);
  return {
    model: typeof value.model === 'string' ? value.model : null,
    used,
    remaining: suppliedRemaining === null ? 100 - used : suppliedRemaining,
    resetsAt,
    updatedAt: finiteNumber(value.updatedAt),
    windowMinutes: 300,
  };
}

function parseClaudeFiveHourState(value) {
  const fiveHour = value?.cachedUsageUtilization?.utilization?.five_hour;
  if (!fiveHour) return null;
  const used = percent(fiveHour.utilization ?? fiveHour.used_percentage);
  const reset = fiveHour.resets_at ?? fiveHour.resetsAt;
  const resetMilliseconds = Date.parse(reset);
  // No reset time means no window is running yet (nothing used): full, not unknown.
  if (used === null || (reset != null && !Number.isFinite(resetMilliseconds))) return null;
  return {
    model: null,
    used,
    remaining: 100 - used,
    resetsAt: reset == null ? null : resetMilliseconds / 1000,
    updatedAt: finiteNumber(value?.cachedUsageUtilization?.fetchedAtMs),
    windowMinutes: 300,
  };
}

// `key` 'seven_day_opus' reads the account's Opus-only weekly cap (null on plans without one).
function parseClaudeWeeklyState(value, key = 'seven_day') {
  const weekly = value?.cachedUsageUtilization?.utilization?.[key];
  if (!weekly) return null;
  const used = percent(weekly.utilization ?? weekly.used_percentage);
  const resetMilliseconds = Date.parse(weekly.resets_at ?? weekly.resetsAt);
  if (used === null || !Number.isFinite(resetMilliseconds)) return null;
  return { used, remaining: 100 - used, resetsAt: resetMilliseconds / 1000, windowMinutes: 7 * 24 * 60 };
}

function normalizeWindow(window) {
  if (!window) return null;
  const used = percent(window.used_percent ?? window.usedPercent);
  const windowMinutes = finiteNumber(window.window_minutes ?? window.windowDurationMins);
  const resetsAt = finiteNumber(window.resets_at ?? window.resetsAt);
  if (used === null || windowMinutes === null || resetsAt === null) return null;
  return { used, remaining: 100 - used, windowMinutes, resetsAt };
}

function parseCodexRateLimitLine(line) {
  let event;
  try { event = JSON.parse(line); } catch { return null; }
  const rateLimits =
    event?.payload?.rate_limits ??
    event?.payload?.rateLimits ??
    event?.payload?.info?.rate_limits ??
    event?.payload?.info?.rateLimits ??
    event?.rate_limits ??
    event?.rateLimits ??
    null;
  const primary = normalizeWindow(rateLimits?.primary);
  if (!primary) return null;
  return {
    ...primary,
    secondary: normalizeWindow(rateLimits.secondary),
    observedAt: typeof event.timestamp === 'string' ? event.timestamp : null,
    planType: rateLimits.plan_type ?? rateLimits.planType ?? null,
  };
}

// Codex rounds down and logs its last reading before the call that runs the window dry, so a spent plan reads
// 99% used. The turn then ends with a `usage_limit_exceeded` error and no further reading: that error is the
// proof the fullest window is at 100%, and without it the gauge sits on "1% left" until the reset.
function spentWindows(usage) {
  const secondaryFuller = usage.secondary && usage.secondary.used > usage.used;
  const spend = (window) => ({ ...window, used: 100, remaining: 0 });
  return secondaryFuller
    ? { ...usage, secondary: spend(usage.secondary) }
    : { ...usage, ...spend(usage) };
}

function findLatestCodexRateLimit(text) {
  const lines = text.split(/\r?\n/);
  let limitHit = false;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line.includes('"codex_error_info":"usage_limit_exceeded"')) limitHit = true;
    if (!line.includes('rate_limits') && !line.includes('rateLimits')) continue;
    const usage = parseCodexRateLimitLine(line);
    if (usage) return limitHit ? spentWindows(usage) : usage;
  }
  return null;
}

function normalizeAntigravityBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') return null;
  const rawReset = bucket.resetTime ?? bucket.reset_time;
  const resetMs = typeof rawReset === 'number'
    ? (rawReset > 1e12 ? rawReset : rawReset * 1000)
    : Date.parse(rawReset);
  const hasReset = Number.isFinite(resetMs);
  const description = bucket.description ?? null;
  const rawFraction = bucket.remainingFraction ?? bucket.remaining_fraction;
  let remainingFraction = finiteNumber(rawFraction);
  // Proto3 JSON omits 0-valued numeric fields: an active or limit-hit bucket with no remainingFraction means 0% left.
  if (remainingFraction === null && rawFraction == null && (hasReset || /hit your .* limit|exhausted|depleted|\b0%/i.test(String(description || '')))) {
    remainingFraction = 0;
  }
  if (remainingFraction === null) return null;
  const bucketId = String(bucket.bucketId ?? bucket.bucket_id ?? '');
  const weekly = bucket.window === 'weekly' || /weekly|7d/i.test(bucketId);
  const rounded = percent(remainingFraction * 100);
  if (rounded === null) return null;
  // Keep 0% for exhausted weekly buckets so a positive fraction cannot block the 5h display.
  const remaining = weekly && remainingFraction > 0 ? Math.max(1, rounded) : rounded;
  // An untouched bucket has remainingFraction 1 and no "You have used..." description (and may omit resetTime altogether).
  return {
    used: 100 - remaining,
    remaining,
    windowMinutes: weekly ? 7 * 24 * 60 : 300,
    resetsAt: !hasReset || (remainingFraction >= 1 && !description) ? null : resetMs / 1000,
    displayName: bucket.displayName ?? bucket.display_name ?? null,
    description,
  };
}

function parseAntigravityQuota(data, groupName = 'Gemini Models') {
  const groups = data?.response?.groups ?? data?.groups;
  if (!Array.isArray(groups)) return null;
  const want = groupName.toLowerCase();
  let group = groups.find(
    (g) => g.displayName === groupName ||
      (typeof g.displayName === 'string' && g.displayName.toLowerCase().includes(want)),
  );
  // Fall back to the 3p bucket / Claude+GPT description if Google renames the "Claude and GPT models" group title.
  if (!group && want.includes('claude')) {
    group = groups.find((g) => Array.isArray(g.buckets) && (
      g.buckets.some((b) => /^3p[-_]/i.test(String(b?.bucketId ?? b?.bucket_id ?? ''))) ||
      (/\b(?:claude|gpt)\b/i.test(`${g.displayName || ''} ${g.description || ''}`) && !/^gemini\b/i.test(String(g.displayName || '')))
    ));
  }
  if (!group || !Array.isArray(group.buckets)) return null;

  const isWeekly = (b) => b?.window === 'weekly' || /weekly|7d/i.test(String(b?.bucketId ?? b?.bucket_id ?? ''));
  const isFiveHour = (b) => b?.window === '5h' || /5h|five[_-]?hour/i.test(String(b?.bucketId ?? b?.bucket_id ?? ''));
  const fiveHourUsage = normalizeAntigravityBucket(group.buckets.find(isFiveHour));
  const weeklyUsage = normalizeAntigravityBucket(group.buckets.find(isWeekly));
  // The language server sometimes reports only the weekly bucket: that is then the one window there is.
  const primary = fiveHourUsage ?? weeklyUsage;
  if (!primary) return null;
  return {
    ...primary,
    primary,
    secondary: fiveHourUsage ? weeklyUsage : null,
    displayName: group.displayName,
    description: group.description,
  };
}

/**
 * Banked resets in Antigravity's quota summary (`QuotaSummary.bankedResets`; field names from the agy binary's schema, and
 * absent from the reply while you hold none). One row per remaining count. null when the summary was not read.
 */
function parseAntigravityResets(data) {
  const summary = data?.response ?? data;
  if (!summary || typeof summary !== 'object') return null;
  const rows = [];
  for (const reset of Array.isArray(summary.bankedResets) ? summary.bankedResets : []) {
    const id = String(reset?.resetId ?? reset?.reset_id ?? '');
    const expires = Date.parse(reset?.expireTime ?? reset?.expire_time ?? '');
    const count = Math.min(10, Math.max(1, finiteNumber(reset?.remainingCount ?? reset?.remaining_count) ?? 1));
    if (!id) continue;
    for (let index = 0; index < count; index += 1) {
      rows.push({ id: `${id}#${index}`, title: String(reset.displayLabel ?? reset.display_label ?? '') || 'Antigravity usage reset', description: '', grantedAt: null, expiresAt: Number.isFinite(expires) ? Math.floor(expires / 1000) : null });
    }
  }
  return rows;
}

// ---- Readers (disk and network) ---------------------------------------------------------------------------

async function readAntigravityUsage() {
  try {
    const summary = await fetchQuotaSummary();
    const observedAtMs = Date.now();
    const tagLive = (win) => (win ? { ...win, live: true, observedAtMs } : win);
    const group = (name) => {
      const parsed = summary?.data ? parseAntigravityQuota(summary.data, name) : null;
      if (!parsed) return null;
      return {
        ...parsed,
        primary: tagLive(parsed.primary),
        secondary: tagLive(parsed.secondary),
        live: true,
        observedAtMs,
        source: `Antigravity Language Server (127.0.0.1:${summary.port})`,
      };
    };
    return { gemini: group('Gemini Models'), antigravityClaudeGpt: group('Claude and GPT models'), antigravityArgon: group('Gemini 4 Argon'), account: summary?.account, resets: summary?.data ? parseAntigravityResets(summary.data) : null };
  } catch {
    return {};
  }
}

function readClaudeState() {
  return fs.promises.readFile(claudeFiles().state, 'utf8')
    .then((content) => JSON.parse(stripBom(content)))
    .catch(() => null);
}

async function readClaudeUsage(claudeState) {
  const cachePath = path.join(claudeConfigPath(), 'usage-cache.json');
  let cacheUsage = null;
  try {
    const parsed = parseClaudeCache(JSON.parse(stripBom(await fs.promises.readFile(cachePath, 'utf8'))));
    if (parsed) cacheUsage = { ...parsed, source: cachePath };
  } catch {
    // The cache may not exist yet or be locked for a moment.
  }
  const parsedState = claudeState && parseClaudeFiveHourState(claudeState);
  const stateUsage = parsedState && { ...parsedState, source: claudeFiles().state };

  if (cacheUsage && stateUsage) {
    if ((stateUsage.updatedAt || 0) > (cacheUsage.updatedAt || 0) + 5_000) {
      if (cacheUsage.model && !stateUsage.model) stateUsage.model = cacheUsage.model;
      return stateUsage;
    }
    return cacheUsage;
  }
  return cacheUsage || stateUsage || null;
}

async function listRecentCodexSessionFiles() {
  const files = [];
  const root = codexSessionsPath();
  for (let daysBack = 0; daysBack < 3; daysBack += 1) {
    const date = new Date(Date.now() - daysBack * 24 * 60 * 60 * 1000);
    const directory = path.join(root, String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0'));
    try {
      for (const entry of await fs.promises.readdir(directory, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
        const filePath = path.join(directory, entry.name);
        try {
          files.push({ filePath, mtimeMs: (await fs.promises.stat(filePath)).mtimeMs });
        } catch {
          // A session can move while Codex archives it.
        }
      }
    } catch {
      // No directory for a day Codex did not run.
    }
  }
  return files.sort((left, right) => right.mtimeMs - left.mtimeMs).slice(0, 20);
}

async function readFileTail(filePath) {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, CODEX_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

async function readCodexUsage() {
  try {
    const candidates = [];
    for (const file of await listRecentCodexSessionFiles()) {
      try {
        const usage = findLatestCodexRateLimit(await readFileTail(file.filePath));
        if (!usage) continue;
        const observedAt = usage.observedAt ? Date.parse(usage.observedAt) : file.mtimeMs;
        candidates.push({ ...usage, observedAtMs: Number.isFinite(observedAt) ? observedAt : file.mtimeMs, source: file.filePath });
      } catch {
        // Concurrent writes and archive moves are not errors.
      }
    }
    candidates.sort((left, right) => right.observedAtMs - left.observedAtMs);
    return candidates[0] || null;
  } catch {
    return null;
  }
}

// ---- Snapshot and live updates ----------------------------------------------------------------------------

// The caches are snapshots: a window whose reset time has passed has refilled since, so it reads as full.
function refilled(window, nowMs = Date.now()) {
  if (!window || !(window.resetsAt * 1000 <= nowMs)) return window;
  return { ...window, used: 0, remaining: 100, resetsAt: null };
}

// Claude's snapshots only come from Claude Code. One taken before the window
// reset says nothing about use since, so it is "waiting for data" rather than a made-up 100% left.
function claudeWindow(window, nowMs) {
  if (!window || window.resetsAt == null || !(window.resetsAt * 1000 <= nowMs)) return window;
  return { ...window, used: null, remaining: null, stale: true };
}

function withRefills(usage, nowMs) {
  const current = refilled(usage, nowMs);
  if (!current) return current;
  for (const key of ['primary', 'secondary']) if (usage[key]) current[key] = refilled(usage[key], nowMs);
  return current;
}

let inFlightQuotas = null;

type QuotaFlight = { result: Promise<unknown>; expired: boolean };
const quotaFlights = new WeakMap<object, QuotaFlight>();
const QUOTA_SOURCE_DEADLINE_MS = 15_000;

// A wedged provider cannot hold all the other rings. Continue polling healthy
// sources, but do not pile up another request while the timed-out source runs.
function boundedQuotaRead<T>(read: () => T | Promise<T>, fallback: T, ms = QUOTA_SOURCE_DEADLINE_MS, source: object = read): Promise<T> {
  const existing = quotaFlights.get(source);
  if (existing) return existing.expired ? Promise.resolve(fallback) : existing.result as Promise<T>;
  let resolve: (value: T) => void;
  const result = new Promise<T>(done => { resolve = done; });
  const flight: QuotaFlight = { result, expired: false };
  quotaFlights.set(source, flight);
  const timer = setTimeout(() => { flight.expired = true; resolve(fallback); }, ms);
  const settle = (value: T) => {
    clearTimeout(timer);
    quotaFlights.delete(source);
    resolve(value);
  };
  void Promise.resolve().then(read).then(settle, () => settle(fallback));
  return result;
}

async function readAllQuotas({ readAntigravity = readAntigravityUsage, readGemini, readCopilot = readGemini ? async () => null : readCopilotUsage, readCodexLive = readGemini ? async () => null : readCodexLiveUsage, readGrok = readGemini ? async () => null : readGrokUsage, readAcp = null }: Record<string, any> = {}) {
  const codexAccount = require('./provider-accounts.ts').accountId('codex');
  const [antigravity, claudeState, codexLogged, codexLive, copilotUsage, grokUsage] = await Promise.all([
    readGemini ? boundedQuotaRead(readGemini, null).then((gemini): Record<string, any> => ({ gemini })) : boundedQuotaRead(readAntigravity, {} as Record<string, any>),
    boundedQuotaRead(readClaudeState, null), boundedQuotaRead(readCodexUsage, null), boundedQuotaRead(readCodexLive, null),
    boundedQuotaRead(readCopilot, null), boundedQuotaRead(readGrok, null),
  ]);
  // The logs only move while a turn runs; the live read sees a reset redeemed elsewhere. The newer reading wins.
  const codexLiveTagged = codexLive
    ? { ...codexLive, live: true, observedAtMs: codexLive.observedAtMs || Date.now(), ...(codexLive.secondary ? { secondary: { ...codexLive.secondary, live: true, observedAtMs: codexLive.observedAtMs || Date.now() } } : {}) }
    : null;
  const codexUsage = codexLiveTagged && !((codexLogged?.observedAtMs || 0) > codexLiveTagged.observedAtMs) ? codexLiveTagged : codexLogged;
  // The snapshot closure changes every poll, but the Claude reader is one source.
  const claudeUsage = await boundedQuotaRead(() => readClaudeUsage(claudeState), null, QUOTA_SOURCE_DEADLINE_MS, readClaudeUsage);
  const now = Date.now();
  const copilotLive = copilotUsage ? { ...copilotUsage, live: true, observedAtMs: copilotUsage.observedAtMs || now } : null;
  const grokLive = grokUsage ? { ...grokUsage, live: true, observedAtMs: grokUsage.observedAtMs || now } : null;
  // A weekly snapshot from before its reset is simply unknown (the 5h window carries the "waiting" state).
  const weekly = (key) => {
    const window = parseClaudeWeeklyState(claudeState, key);
    return claudeWindow(window, now)?.stale ? null : window;
  };
  const acpIds = getProviders().all().filter((p) => p?.isAcp).map((p) => p.id);
  const acpQuotas = typeof readAcp === 'function'
    ? (await Promise.resolve(readAcp(acpIds)).catch(() => ({}))) || {}
    : (acpIds.length ? readAllAcpQuotas(acpIds, { nowMs: now }) : {});
  return {
    gemini: withRefills(antigravity.gemini, now),
    antigravityClaudeGpt: withRefills(antigravity.antigravityClaudeGpt, now),
    antigravityArgon: withRefills(antigravity.antigravityArgon, now),
    antigravityAccount: antigravity.account,
    claude: claudeWindow(claudeUsage, now),
    claudeWeekly: weekly('seven_day'),
    claudeOpus: weekly('seven_day_opus'),
    codex: withRefills(codexUsage, now),
    codexForecastAccount: require('./provider-accounts.ts').accountId('codex') === codexAccount ? codexAccount : null,
    copilot: copilotLive,
    grok: grokLive,
    acp: acpQuotas,
    resetCredits: { codex: codexLive ? codexLive.resetCredits : null, antigravity: antigravity.resets ?? null },
  };
}

/**
 * Live Antigravity model pools, Claude Code and Codex readings.
 * Default calls coalesce onto one in-flight read so concurrent startup/panel requests never duplicate disk & IPC work.
 * @param {{ readAntigravity?: () => Promise<object>, readGemini?: () => Promise<object|null> }} [sources] swap the language-server read (tests).
 */
async function getQuotas(sources?: Record<string, any>) {
  if (sources && Object.keys(sources).length) return readAllQuotas(sources);
  if (!inFlightQuotas) {
    inFlightQuotas = readAllQuotas().then((result) => {
      lastPolledQuotas = { ...result, polledAt: Date.now() };
      return result;
    }).finally(() => { inFlightQuotas = null; });
  }
  return inFlightQuotas;
}

function cachedQuotas(maxAgeMs = POLL_INTERVAL_MS) {
  if (!lastPolledQuotas.polledAt) return null;
  return Date.now() - lastPolledQuotas.polledAt <= maxAgeMs ? lastPolledQuotas : null;
}

// One shared poll for every listener, running only while somebody listens.
const quotaEvents = new EventEmitter();
let lastPolledQuotas: Record<string, any> = {};
function republishQuotas() {
  quotaEvents.emit('change', lastPolledQuotas);
}
let timer = null;
let polling = false;
let pollAgain = false;
/** A poll asked for while one runs (an account switch) follows it rather than being dropped. */
async function poll() {
  if (polling) { pollAgain = true; return; }
  polling = true;
  try {
    lastPolledQuotas = { ...(await getQuotas()), polledAt: Date.now() };
    republishQuotas();
  } catch { /* the next tick tries again */ } finally {
    polling = false;
    if (pollAgain) { pollAgain = false; void poll(); }
  }
}

/** @returns {{dispose: () => void}} */
function onDidChangeQuotas(listener) {
  quotaEvents.on('change', listener);
  if (!timer) {
    timer = setInterval(() => void poll(), POLL_INTERVAL_MS);
    void poll();
  }
  return {
    dispose() {
      quotaEvents.off('change', listener);
      if (!quotaEvents.listenerCount('change') && timer) { clearInterval(timer); timer = null; }
    },
  };
}

module.exports = {
  getQuotas,
  boundedQuotaRead,
  cachedQuotas,
  onDidChangeQuotas,
  republishQuotas,
  pollQuotas: poll,
  parseAntigravityQuota,
  parseAntigravityResets,
  parseClaudeCache,
  parseClaudeFiveHourState,
  parseClaudeWeeklyState,
  findLatestCodexRateLimit,
  claudeFiles,
  refilled,
};
