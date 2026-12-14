// @ts-check
'use strict';

/**
 * ACP-04 · ACP usage telemetry & quota adapter.
 *
 * Tracks per-provider/per-session ACP `usage_update` context occupancy (`used` / `size`),
 * session cost (`cost.amount` / `cost.currency`), and rate-limit status, and adapts any
 * reported remaining-quota window (from ACP metadata or local OpenCode quota files) into
 * Clanker's standard usage-ring shape.
 *
 * When no remaining-quota source exists, reports an explicit, honest:
 *   `{ available: false, reason: 'Quota not reported by provider', context, sessionCost, rateLimited }`
 * so the UI never fakes a 100% ring and still surfaces live context occupancy, session cost,
 * and rate-limit status.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_UNAVAILABLE_REASON = 'Quota not reported by provider';
const DEFAULT_RATE_LIMIT_HOLD_MS = 15 * 60 * 1000;

/**
 * @typedef {{
 *   used: number | null,
 *   size: number | null,
 *   percent: number | null,
 *   model?: string | null,
 *   sessionId?: string | null,
 *   updatedAt: number,
 * }} AcpContextUsage
 */

/**
 * @typedef {{
 *   amount: number,
 *   currency: string,
 *   formatted: string,
 *   updatedAt: number,
 * }} AcpSessionCost
 */

/**
 * @typedef {{
 *   remaining: number,
 *   used: number,
 *   resetsAt: number | null,
 *   windowMinutes: number | null,
 *   windowLabel: string,
 *   plan?: string | null,
 *   source?: string | null,
 *   updatedAt: number,
 * }} AcpReportedQuotaWindow
 */

/**
 * @typedef {{
 *   limited: boolean,
 *   detail: string | null,
 *   resetsAt: number | null,
 *   updatedAt: number,
 * }} AcpRateLimitState
 */

/**
 * @typedef {{
 *   agent: string,
 *   context: AcpContextUsage | null,
 *   sessionCost: AcpSessionCost | null,
 *   quota: AcpReportedQuotaWindow | null,
 *   rateLimit: AcpRateLimitState | null,
 * }} AcpAgentTelemetry
 */

/**
 * @typedef {{
 *   agent: string,
 *   isAcp: true,
 *   available: boolean,
 *   reason: string | null,
 *   remaining: number | null,
 *   used: number | null,
 *   resetsAt: number | null,
 *   windowMinutes: number | null,
 *   windowLabel: string | null,
 *   plan?: string | null,
 *   source?: string | null,
 *   context: AcpContextUsage | null,
 *   sessionCost: AcpSessionCost | null,
 *   rateLimited: boolean,
 *   rateLimitDetail: string | null,
 *   rateLimitResetsAt: number | null,
 * }} AcpQuotaReading
 */

/** @type {Map<string, AcpAgentTelemetry>} */
const telemetryByAgent = new Map();

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function finiteNum(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function clampPercent(value) {
  const n = finiteNum(value);
  if (n === null) return null;
  return Math.round(Math.min(100, Math.max(0, n)));
}

/**
 * Normalize epoch timestamp (seconds, ms, or ISO string) into epoch seconds.
 * @param {unknown} value
 * @returns {number | null}
 */
function normalizeEpochSeconds(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? value / 1000 : value;
  }
  if (typeof value === 'string') {
    const asNum = Number(value);
    if (Number.isFinite(asNum)) return asNum > 1e12 ? asNum / 1000 : asNum;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed / 1000;
  }
  return null;
}

/**
 * Format an ACP `{ amount, currency }` cost object for compact UI display.
 * @param {{ amount?: unknown, currency?: unknown } | null | undefined} cost
 * @returns {string}
 */
function formatSessionCost(cost) {
  const amount = finiteNum(cost?.amount);
  if (amount === null || amount < 0) return '';
  const currency = String(cost?.currency || 'USD').trim().toUpperCase();
  const symbol = currency === 'USD' ? '$' : currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : `${currency} `;
  if (amount === 0) return `${symbol}0.00`;
  if (amount < 0.01) return `${symbol}${amount.toFixed(4)}`;
  return `${symbol}${amount.toFixed(2)}`;
}

/**
 * Format token counts compactly (e.g. `24k`, `1.2M`).
 * @param {number | null | undefined} tokens
 * @returns {string}
 */
function formatCompactTokens(tokens) {
  const n = finiteNum(tokens);
  if (n === null || n <= 0) return '0';
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1000) return `${Math.max(1, Math.round(n / 1000))}k`;
  return String(Math.round(n));
}

/**
 * Parse a quota object reported by an ACP event or local OpenCode quota file.
 * Supports `remainingPercent` / `remaining` / `remainingFraction` / `usedPercent` / `used`+`limit`.
 * @param {unknown} raw
 * @param {{ source?: string | null, nowMs?: number }} [opts]
 * @returns {AcpReportedQuotaWindow | null}
 */
function normalizeAcpQuotaWindow(raw, { source = null, nowMs = Date.now() } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = /** @type {Record<string, any>} */ (raw);

  /** @type {number | null} */
  let remaining = clampPercent(obj.remainingPercent ?? obj.remaining_percent ?? obj.remaining);
  if (remaining === null) {
    const frac = finiteNum(obj.remainingFraction ?? obj.remaining_fraction);
    if (frac !== null) remaining = clampPercent(frac * 100);
  }
  if (remaining === null) {
    const usedPct = clampPercent(obj.usedPercent ?? obj.used_percent ?? obj.utilization);
    if (usedPct !== null) remaining = 100 - usedPct;
  }
  if (remaining === null) {
    const usedAmt = finiteNum(obj.used);
    const limitAmt = finiteNum(obj.limit ?? obj.entitlement ?? obj.total);
    if (usedAmt !== null && limitAmt !== null && limitAmt > 0) {
      remaining = clampPercent(((limitAmt - usedAmt) / limitAmt) * 100);
    }
  }
  if (remaining === null) return null;

  const resetsAt = normalizeEpochSeconds(obj.resetsAt ?? obj.resets_at ?? obj.resetTime ?? obj.reset_time);
  const windowMinutes = finiteNum(obj.windowMinutes ?? obj.window_minutes ?? obj.windowDurationMins) ?? 300;
  const windowLabel = typeof obj.windowLabel === 'string' && obj.windowLabel.trim()
    ? obj.windowLabel.trim()
    : (windowMinutes >= 28 * 24 * 60 ? 'month' : windowMinutes >= 7 * 24 * 60 ? '7d' : `${Math.max(1, Math.round(windowMinutes / 60))}h`);

  // If the reset window has already passed, treat the window as refilled.
  if (resetsAt !== null && resetsAt * 1000 <= nowMs) {
    return {
      remaining: 100,
      used: 0,
      resetsAt: null,
      windowMinutes,
      windowLabel,
      plan: typeof obj.plan === 'string' ? obj.plan : null,
      source: typeof obj.source === 'string' ? obj.source : source,
      updatedAt: nowMs,
    };
  }

  return {
    remaining,
    used: 100 - remaining,
    resetsAt,
    windowMinutes,
    windowLabel,
    plan: typeof obj.plan === 'string' ? obj.plan : null,
    source: typeof obj.source === 'string' ? obj.source : source,
    updatedAt: finiteNum(obj.updatedAt ?? obj.updated_at) ?? nowMs,
  };
}

/**
 * Record an ACP `usage_update` (or normalized `usage` event) for an ACP provider.
 * @param {string} agentId
 * @param {Record<string, any> | null | undefined} usage
 * @param {{ sessionId?: string | null, model?: string | null, nowMs?: number }} [meta]
 * @returns {AcpAgentTelemetry | null}
 */
function recordAcpUsage(agentId, usage, { sessionId = null, model = null, nowMs = Date.now() } = {}) {
  const id = String(agentId || '').trim().toLowerCase();
  if (!id || !usage || typeof usage !== 'object') return null;

  const existing = telemetryByAgent.get(id) || {
    agent: id,
    context: null,
    sessionCost: null,
    quota: null,
    rateLimit: null,
  };

  const used = finiteNum(usage.contextTokens ?? usage.used ?? usage.tokens);
  const size = finiteNum(usage.contextWindow ?? usage.size ?? usage.limit) ?? existing.context?.size ?? null;
  if (used !== null || size !== null) {
    const effUsed = used ?? existing.context?.used ?? null;
    const pct = effUsed !== null && size !== null && size > 0
      ? Math.min(100, Math.round((effUsed / size) * 100))
      : null;
    existing.context = {
      used: effUsed,
      size,
      percent: pct,
      model: model || existing.context?.model || null,
      sessionId: sessionId || existing.context?.sessionId || null,
      updatedAt: nowMs,
    };
  }

  if (usage.cost && typeof usage.cost === 'object') {
    const amount = finiteNum(usage.cost.amount);
    if (amount !== null && amount >= 0) {
      const currency = String(usage.cost.currency || 'USD').trim().toUpperCase() || 'USD';
      existing.sessionCost = {
        amount,
        currency,
        formatted: formatSessionCost({ amount, currency }),
        updatedAt: nowMs,
      };
    }
  }

  const reportedQuota = normalizeAcpQuotaWindow(usage.quota ?? usage.rateLimitQuota ?? usage.allowance, {
    source: `acp:${id}`,
    nowMs,
  });
  if (reportedQuota) {
    existing.quota = reportedQuota;
  }

  if (usage.rateLimited === true || usage.rateLimit?.limited === true) {
    existing.rateLimit = {
      limited: true,
      detail: String(usage.rateLimit?.detail || usage.rateLimitDetail || 'Rate limited by provider').trim(),
      resetsAt: normalizeEpochSeconds(usage.rateLimit?.resetsAt ?? usage.rateLimitResetsAt),
      updatedAt: nowMs,
    };
  }

  telemetryByAgent.set(id, existing);
  return existing;
}

/**
 * Record a rate-limit condition on an ACP provider (e.g. HTTP 429 / provider throttle error).
 * @param {string} agentId
 * @param {string} [detail]
 * @param {{ resetsAt?: number | string | null, retryAfterMs?: number | null, nowMs?: number }} [opts]
 * @returns {AcpAgentTelemetry | null}
 */
function recordAcpRateLimit(agentId, detail = 'Rate limit reached', { resetsAt = null, retryAfterMs = null, nowMs = Date.now() } = {}) {
  const id = String(agentId || '').trim().toLowerCase();
  if (!id) return null;
  const existing = telemetryByAgent.get(id) || {
    agent: id,
    context: null,
    sessionCost: null,
    quota: null,
    rateLimit: null,
  };
  let resetSec = normalizeEpochSeconds(resetsAt);
  if (resetSec === null) {
    const delayMs = finiteNum(retryAfterMs);
    resetSec = ((delayMs !== null && delayMs > 0 ? nowMs + delayMs : nowMs + DEFAULT_RATE_LIMIT_HOLD_MS)) / 1000;
  }
  existing.rateLimit = {
    limited: true,
    detail: String(detail || 'Rate limit reached').trim(),
    resetsAt: resetSec,
    updatedAt: nowMs,
  };
  telemetryByAgent.set(id, existing);
  return existing;
}

/**
 * Clear stored ACP telemetry (all agents or one agent).
 * @param {string} [agentId]
 */
function clearAcpTelemetry(agentId) {
  if (agentId) telemetryByAgent.delete(String(agentId).trim().toLowerCase());
  else telemetryByAgent.clear();
}

/**
 * Get the raw in-memory telemetry for an ACP agent.
 * @param {string} agentId
 * @returns {AcpAgentTelemetry | null}
 */
function getAcpTelemetry(agentId) {
  return telemetryByAgent.get(String(agentId || '').trim().toLowerCase()) || null;
}

/**
 * Read optional local OpenCode quota file (`~/.local/share/opencode/quota.json` or `$XDG_DATA_HOME/opencode/quota.json`).
 * Returns null if no local quota file exists or does not contain remaining quota data.
 *
 * @param {{ home?: string, env?: NodeJS.ProcessEnv, nowMs?: number }} [opts]
 * @returns {AcpReportedQuotaWindow | null}
 */
function readOpenCodeLocalQuota({ home = os.homedir(), env = process.env, nowMs = Date.now() } = {}) {
  const xdgData = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  const candidates = [
    path.join(xdgData, 'opencode', 'quota.json'),
    path.join(home, '.opencode', 'quota.json'),
  ];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const win = normalizeAcpQuotaWindow(parsed?.quota ?? parsed?.primary ?? parsed, { source: file, nowMs });
      if (win) return win;
    } catch {
      // Ignore missing/corrupt optional local files
    }
  }
  return null;
}

/**
 * Compute the unified quota & usage snapshot for an ACP provider.
 * Uses reported quota metadata when available, and otherwise returns an honest
 * `{ available: false, reason: 'Quota not reported by provider', context, sessionCost, rateLimited }`.
 *
 * @param {string} agentId
 * @param {{
 *   telemetry?: AcpAgentTelemetry | null,
 *   reportedQuota?: unknown,
 *   home?: string,
 *   env?: NodeJS.ProcessEnv,
 *   nowMs?: number,
 * }} [opts]
 * @returns {AcpQuotaReading}
 */
function readAcpQuota(agentId, { telemetry = null, reportedQuota = null, home = os.homedir(), env = process.env, nowMs = Date.now() } = {}) {
  const id = String(agentId || '').trim().toLowerCase();
  const data = telemetry || telemetryByAgent.get(id) || null;

  const rateLimitActive = Boolean(
    data?.rateLimit?.limited
    && (data.rateLimit.resetsAt === null || data.rateLimit.resetsAt * 1000 > nowMs)
  );
  const rateLimitDetail = rateLimitActive ? (data?.rateLimit?.detail || 'Rate limited by provider') : null;
  const rateLimitResetsAt = rateLimitActive ? (data?.rateLimit?.resetsAt ?? null) : null;

  let window = normalizeAcpQuotaWindow(reportedQuota, { source: `acp:${id}`, nowMs })
    || (data?.quota ? normalizeAcpQuotaWindow(data.quota, { source: data.quota.source || `acp:${id}`, nowMs }) : null);

  if (!window && (id === 'opencode' || id.startsWith('opencode-'))) {
    window = readOpenCodeLocalQuota({ home, env, nowMs });
  }

  if (window) {
    const effectiveRemaining = rateLimitActive ? 0 : window.remaining;
    return {
      agent: id,
      isAcp: true,
      available: true,
      reason: null,
      remaining: effectiveRemaining,
      used: 100 - effectiveRemaining,
      resetsAt: rateLimitActive && rateLimitResetsAt ? rateLimitResetsAt : window.resetsAt,
      windowMinutes: window.windowMinutes,
      windowLabel: window.windowLabel,
      plan: window.plan || null,
      source: window.source || null,
      context: data?.context || null,
      sessionCost: data?.sessionCost || null,
      rateLimited: rateLimitActive,
      rateLimitDetail,
      rateLimitResetsAt,
    };
  }

  return {
    agent: id,
    isAcp: true,
    available: false,
    reason: DEFAULT_UNAVAILABLE_REASON,
    remaining: null,
    used: null,
    resetsAt: null,
    windowMinutes: null,
    windowLabel: null,
    plan: null,
    source: null,
    context: data?.context || null,
    sessionCost: data?.sessionCost || null,
    rateLimited: rateLimitActive,
    rateLimitDetail,
    rateLimitResetsAt,
  };
}

/**
 * Read quota snapshots for every registered ACP provider ID.
 * @param {ReadonlyArray<string>} acpAgentIds
 * @param {{ home?: string, env?: NodeJS.ProcessEnv, nowMs?: number }} [opts]
 * @returns {Record<string, AcpQuotaReading>}
 */
function readAllAcpQuotas(acpAgentIds, opts = {}) {
  /** @type {Record<string, AcpQuotaReading>} */
  const out = {};
  for (const id of acpAgentIds || []) {
    if (!id) continue;
    out[id] = readAcpQuota(id, opts);
  }
  return out;
}

/**
 * Build a clear, honest tooltip description for an ACP provider's usage ring / status.
 * @param {string} agentName
 * @param {AcpQuotaReading | null | undefined} reading
 * @returns {string}
 */
function formatAcpQuotaTooltip(agentName, reading) {
  const who = agentName || reading?.agent || 'ACP Agent';
  if (!reading) return `${who}: Quota unavailable`;
  const lines = [];
  if (reading.available && typeof reading.remaining === 'number') {
    const win = reading.windowLabel ? ` (${reading.windowLabel})` : '';
    lines.push(`${who}: ${Math.round(reading.remaining)}% remaining${win}`);
  } else {
    lines.push(`${who}: Quota unavailable — ${reading.reason || DEFAULT_UNAVAILABLE_REASON}`);
  }
  if (reading.context && reading.context.used !== null) {
    const usedText = formatCompactTokens(reading.context.used);
    const sizeText = reading.context.size ? ` / ${formatCompactTokens(reading.context.size)}` : '';
    const pctText = reading.context.percent !== null ? ` (${reading.context.percent}%)` : '';
    lines.push(`Context: ${usedText}${sizeText}${pctText}`);
  }
  if (reading.sessionCost?.formatted) {
    lines.push(`Session cost: ${reading.sessionCost.formatted}`);
  }
  if (reading.rateLimited) {
    lines.push(`Rate limited: ${reading.rateLimitDetail || 'Provider rate limit active'}`);
  }
  return lines.join('\n');
}

module.exports = {
  DEFAULT_UNAVAILABLE_REASON,
  formatSessionCost,
  formatCompactTokens,
  normalizeAcpQuotaWindow,
  recordAcpUsage,
  recordAcpRateLimit,
  clearAcpTelemetry,
  getAcpTelemetry,
  readOpenCodeLocalQuota,
  readAcpQuota,
  readAllAcpQuotas,
  formatAcpQuotaTooltip,
};
