// @ts-check
'use strict';

/**
 * QUOTA-02 · Per-run telemetry model & formatters.
 *
 * Keeps per-run facts (elapsed time, model/account, stop reason, directly measured
 * per-run tokens/cost) strictly separated from account-wide quota readings so concurrent
 * runs sharing one account never misattribute account-level quota movement to a single run.
 */

/** Turns at or above this elapsed duration surface compact telemetry inline by default. */
const LONG_RUN_THRESHOLD_MS = 15_000;

/**
 * @typedef {'completed' | 'interrupted' | 'quota_limit' | 'timeout' | 'max_turns' | 'error'} StopReason
 *
 * @typedef {{
 *   reason: StopReason,
 *   label: string,
 *   abnormal: boolean,
 * }} NormalizedStopReason
 *
 * @typedef {{
 *   input: number,
 *   output: number,
 *   cacheRead: number,
 *   cacheWrite: number,
 *   total: number,
 * }} PerRunTokens
 *
 * @typedef {{
 *   attributable: boolean,
 *   tokens: PerRunTokens | null,
 *   costUsd: number | null,
 * }} PerRunConsumption
 *
 * @typedef {{
 *   windowLabel: string | null,
 *   remainingPercent: number | null,
 *   resetsAt: number | null,
 * }} AccountQuotaSecondary
 *
 * @typedef {{
 *   scope: 'account-wide',
 *   provider: string | null,
 *   accountLabel: string | null,
 *   windowLabel: string | null,
 *   remainingPercent: number | null,
 *   resetsAt: number | null,
 *   unlimited: boolean,
 *   unavailable: boolean,
 *   exhausted: boolean,
 *   unavailableReason: string | null,
 *   concurrentRuns: number,
 *   sharedWithConcurrent: boolean,
 *   secondary: AccountQuotaSecondary | null,
 * }} AccountQuotaTelemetry
 *
 * @typedef {{
 *   v: 1,
 *   startedAt: number | null,
 *   endedAt: number | null,
 *   elapsedMs: number | null,
 *   agent: string | null,
 *   model: string | null,
 *   modelLabel: string | null,
 *   accountId: string | null,
 *   accountLabel: string | null,
 *   stopReason: StopReason,
 *   stopLabel: string,
 *   stopDetail: string | null,
 *   perRun: PerRunConsumption,
 *   accountQuota: AccountQuotaTelemetry | null,
 * }} RunTelemetry
 */

/** @type {Readonly<Record<StopReason, string>>} */
const STOP_REASON_LABELS = Object.freeze({
  completed: 'Completed',
  interrupted: 'Stopped by user',
  quota_limit: 'Quota limit reached',
  timeout: 'Timed out',
  max_turns: 'Max turns reached',
  error: 'Failed',
});

/** @type {Readonly<Record<StopReason, string>>} */
const STOP_REASON_COMPACT_LABELS = Object.freeze({
  completed: '',
  interrupted: 'Stopped by user',
  quota_limit: 'Stopped (Quota limit)',
  timeout: 'Timed out',
  max_turns: 'Max turns reached',
  error: 'Failed',
});

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function cleanString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function cleanDetail(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  return normalized.length > 240 ? `${normalized.slice(0, 239)}…` : normalized;
}

/**
 * Normalizes epoch ms, Unix seconds, Date, or ISO timestamp to epoch ms.
 * @param {unknown} value
 * @returns {number | null}
 */
function toEpochMs(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    // Quota bridge stores Unix seconds (~1.7e9); JS timestamps are ms (~1.7e12).
    return value < 1e11 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) return toEpochMs(Number(trimmed));
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function nonNegNum(value) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Canonicalizes turn stop signals into one canonical code and human label.
 *
 * @param {{
 *   interrupted?: boolean,
 *   error?: unknown,
 *   quotaLimited?: boolean,
 *   timedOut?: boolean,
 *   maxTurns?: boolean,
 *   stopReason?: string | null,
 * } | string | null | undefined} [input]
 * @returns {NormalizedStopReason}
 */
function normalizeStopReason(input) {
  const opts = typeof input === 'string'
    ? { stopReason: input }
    : (input && typeof input === 'object' ? input : {});
  const raw = String(opts.stopReason || '').trim().toLowerCase().replace(/[\s-]+/g, '_');

  /** @type {StopReason} */
  let reason = 'completed';
  if (
    opts.quotaLimited === true
    || /^(?:quota_?limit|quota_?reached|quota_?exhausted|rate_?limit|limit_?reached|usage_?limit|api_?cap|cap_?stop|cap_?blocked|resource_exhausted)$/.test(raw)
  ) {
    reason = 'quota_limit';
  } else if (
    opts.timedOut === true
    || /^(?:timeout|timed_?out|deadline_?exceeded)$/.test(raw)
  ) {
    reason = 'timeout';
  } else if (
    opts.maxTurns === true
    || /^(?:max_?turns|max_?steps|turn_?limit)$/.test(raw)
  ) {
    reason = 'max_turns';
  } else if (
    opts.interrupted === true
    || /^(?:interrupted|user_?stop|stopped|cancelled|canceled|aborted|host_?shutdown)$/.test(raw)
  ) {
    reason = 'interrupted';
  } else if (
    Boolean(opts.error)
    || /^(?:error|failed|failure|upstream_?error|auth_?error|blocked)$/.test(raw)
  ) {
    reason = 'error';
  }

  return {
    reason,
    label: STOP_REASON_LABELS[reason],
    abnormal: reason !== 'completed',
  };
}

/**
 * Extracts directly measured per-run consumption. Never guesses from account quota deltas
 * or estimated counts.
 *
 * @param {{ tokenUsage?: unknown, costUsd?: unknown }} [input]
 * @returns {PerRunConsumption}
 */
function normalizePerRunConsumption({ tokenUsage = null, costUsd = null } = {}) {
  /** @type {PerRunTokens | null} */
  let tokens = null;

  if (typeof tokenUsage === 'number' && Number.isFinite(tokenUsage) && tokenUsage > 0) {
    tokens = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: Math.round(tokenUsage),
    };
  } else if (tokenUsage && typeof tokenUsage === 'object') {
    const u = /** @type {Record<string, unknown>} */ (tokenUsage);
    const unattributable = u.estimated === true
      || u.inferred === true
      || u.fromAccountDelta === true
      || u.attributable === false;
    if (!unattributable) {
      const input = Math.round(nonNegNum(u.input ?? u.fresh ?? u.input_tokens ?? u.inputTokens ?? u.promptTokens));
      const output = Math.round(nonNegNum(u.output ?? u.output_tokens ?? u.outputTokens ?? u.completionTokens));
      const cacheRead = Math.round(nonNegNum(u.cacheRead ?? u.cachedInput ?? u.cache_read_input_tokens ?? u.cached_input_tokens));
      const cacheWrite = Math.round(nonNegNum(u.cacheWrite ?? u.cache_creation_input_tokens));
      const explicitTotal = Math.round(nonNegNum(u.total ?? u.totalTokens ?? u.tokens));
      const sum = input + output + cacheRead + cacheWrite;
      const total = explicitTotal > 0 ? Math.max(explicitTotal, sum) : sum;
      if (total > 0) {
        tokens = { input, output, cacheRead, cacheWrite, total };
      }
    }
  }

  const parsedCost = typeof costUsd === 'number' && Number.isFinite(costUsd) && costUsd > 0
    ? Number(costUsd.toFixed(6))
    : null;

  return {
    attributable: Boolean(tokens !== null || parsedCost !== null),
    tokens,
    costUsd: parsedCost,
  };
}

/**
 * Shapes a provider-reported quota reading into an explicit `account-wide` telemetry block.
 *
 * @param {unknown} quotaSnapshot
 * @param {{ agent?: string | null, accountLabel?: string | null, activeConcurrentRuns?: number | null }} [opts]
 * @returns {AccountQuotaTelemetry | null}
 */
function normalizeAccountQuota(quotaSnapshot, { agent = null, accountLabel = null, activeConcurrentRuns = 1 } = {}) {
  if (!quotaSnapshot || typeof quotaSnapshot !== 'object') return null;
  const q = /** @type {Record<string, unknown>} */ (quotaSnapshot);

  const rawConcurrent = Number(activeConcurrentRuns);
  const concurrentRuns = Number.isFinite(rawConcurrent) && rawConcurrent >= 1 ? Math.floor(rawConcurrent) : 1;
  const sharedWithConcurrent = concurrentRuns > 1;
  const provider = cleanString(q.provider) || cleanString(q.agent) || cleanString(agent);
  const resolvedAccountLabel = cleanString(q.accountLabel) || cleanString(accountLabel);

  const resetsAt = toEpochMs(q.resetsAt ?? q.resetAt ?? q.rateLimitResetsAt ?? null);
  const unlimited = q.unlimited === true || q.state === 'unlimited';
  const unavailable = !unlimited && (q.unavailable === true || q.state === 'unavailable' || q.available === false);

  const rawRemaining = typeof q.remainingPercent === 'number' && Number.isFinite(q.remainingPercent)
    ? q.remainingPercent
    : (typeof q.remaining === 'number' && Number.isFinite(q.remaining) ? q.remaining : null);

  if (!unlimited && !unavailable && rawRemaining === null && resetsAt === null) {
    return null;
  }

  const windowLabel = cleanString(q.windowLabel)
    || (q.windowMinutes === 10080 ? '7d' : q.windowMinutes === 300 ? '5h' : null);

  if (unlimited) {
    return {
      scope: 'account-wide',
      provider,
      accountLabel: resolvedAccountLabel,
      windowLabel,
      remainingPercent: null,
      resetsAt: null,
      unlimited: true,
      unavailable: false,
      exhausted: false,
      unavailableReason: null,
      concurrentRuns,
      sharedWithConcurrent,
      secondary: null,
    };
  }

  if (unavailable) {
    return {
      scope: 'account-wide',
      provider,
      accountLabel: resolvedAccountLabel,
      windowLabel,
      remainingPercent: null,
      resetsAt,
      unlimited: false,
      unavailable: true,
      exhausted: false,
      unavailableReason: cleanString(q.reason) || cleanString(q.unavailableReason) || 'Quota not reported by provider',
      concurrentRuns,
      sharedWithConcurrent,
      secondary: null,
    };
  }

  const remainingPercent = rawRemaining !== null
    ? Math.max(0, Math.min(100, Math.round(rawRemaining)))
    : null;
  const exhausted = remainingPercent === 0 && q.assumedReset !== true;

  /** @type {AccountQuotaSecondary | null} */
  let secondary = null;
  if (q.secondary && typeof q.secondary === 'object') {
    const sec = /** @type {Record<string, unknown>} */ (q.secondary);
    const secRem = typeof sec.remainingPercent === 'number' && Number.isFinite(sec.remainingPercent)
      ? sec.remainingPercent
      : (typeof sec.remaining === 'number' && Number.isFinite(sec.remaining) ? sec.remaining : null);
    const secReset = toEpochMs(sec.resetsAt ?? sec.resetAt ?? null);
    if (secRem !== null || secReset !== null) {
      secondary = {
        windowLabel: cleanString(sec.windowLabel) || (sec.windowMinutes === 10080 ? '7d' : null),
        remainingPercent: secRem !== null ? Math.max(0, Math.min(100, Math.round(secRem))) : null,
        resetsAt: secReset,
      };
    }
  }

  return {
    scope: 'account-wide',
    provider,
    accountLabel: resolvedAccountLabel,
    windowLabel,
    remainingPercent,
    resetsAt,
    unlimited: false,
    unavailable: false,
    exhausted,
    unavailableReason: null,
    concurrentRuns,
    sharedWithConcurrent,
    secondary,
  };
}

/**
 * Builds a persisted, serializable per-run telemetry snapshot for a finished turn.
 *
 * @param {{
 *   startedAt?: number | string | Date | null,
 *   endedAt?: number | string | Date | null,
 *   elapsedMs?: number | null,
 *   agent?: string | null,
 *   model?: string | null,
 *   modelLabel?: string | null,
 *   accountId?: string | null,
 *   accountLabel?: string | null,
 *   stopReason?: string | null,
 *   stopDetail?: string | null,
 *   interrupted?: boolean,
 *   error?: unknown,
 *   quotaLimited?: boolean,
 *   timedOut?: boolean,
 *   maxTurns?: boolean,
 *   tokenUsage?: unknown,
 *   costUsd?: number | null,
 *   quotaSnapshot?: unknown,
 *   activeConcurrentRuns?: number | null,
 *   now?: number,
 * }} [input]
 * @returns {RunTelemetry}
 */
function buildRunTelemetry(input = {}) {
  const startedAt = toEpochMs(input.startedAt);
  const endedAt = toEpochMs(input.endedAt)
    ?? (startedAt !== null ? (typeof input.now === 'number' && Number.isFinite(input.now) ? Math.round(input.now) : Date.now()) : null);

  let elapsedMs = null;
  if (typeof input.elapsedMs === 'number' && Number.isFinite(input.elapsedMs) && input.elapsedMs >= 0) {
    elapsedMs = Math.round(input.elapsedMs);
  } else if (startedAt !== null && endedAt !== null) {
    elapsedMs = Math.max(0, Math.round(endedAt - startedAt));
  }

  const stop = normalizeStopReason({
    interrupted: input.interrupted,
    error: input.error,
    quotaLimited: input.quotaLimited,
    timedOut: input.timedOut,
    maxTurns: input.maxTurns,
    stopReason: input.stopReason,
  });

  const agent = cleanString(input.agent);
  const model = cleanString(input.model);
  const modelLabel = cleanString(input.modelLabel) || model;
  const accountId = cleanString(input.accountId);
  const accountLabel = cleanString(input.accountLabel);

  const perRun = normalizePerRunConsumption({
    tokenUsage: input.tokenUsage,
    costUsd: input.costUsd,
  });

  const accountQuota = normalizeAccountQuota(input.quotaSnapshot, {
    agent,
    accountLabel,
    activeConcurrentRuns: input.activeConcurrentRuns,
  });

  return {
    v: 1,
    startedAt,
    endedAt,
    elapsedMs,
    agent,
    model,
    modelLabel,
    accountId,
    accountLabel,
    stopReason: stop.reason,
    stopLabel: stop.label,
    stopDetail: cleanDetail(input.stopDetail),
    perRun,
    accountQuota,
  };
}

/**
 * True when telemetry should be rendered inline by default (long runs or abnormal stops);
 * short routine turns remain accessible via hover/expand details.
 *
 * @param {Partial<RunTelemetry> | null | undefined} telemetry
 * @returns {boolean}
 */
function shouldShowRunTelemetryInline(telemetry) {
  if (!telemetry || typeof telemetry !== 'object') return false;
  if (telemetry.stopReason && telemetry.stopReason !== 'completed') return true;
  if (typeof telemetry.elapsedMs === 'number' && Number.isFinite(telemetry.elapsedMs) && telemetry.elapsedMs >= LONG_RUN_THRESHOLD_MS) {
    return true;
  }
  return false;
}

/**
 * @param {number | null | undefined} elapsedMs
 * @returns {string}
 */
function formatElapsedMs(elapsedMs) {
  if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs < 0) return '';
  if (elapsedMs === 0) return '0s';
  if (elapsedMs < 1000) return '<1s';
  const totalSeconds = Math.round(elapsedMs / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

/**
 * @param {number | null | undefined} total
 * @returns {string}
 */
function formatTokenCount(total) {
  if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0) return '';
  if (total >= 1_000_000) {
    const val = (total / 1_000_000).toFixed(1).replace(/\.0$/, '');
    return `${val}M tok`;
  }
  if (total >= 1_000) {
    const val = (total / 1_000).toFixed(1).replace(/\.0$/, '');
    return `${val}k tok`;
  }
  return `${Math.round(total)} tok`;
}

/**
 * @param {number | null | undefined} costUsd
 * @returns {string}
 */
function formatUsd(costUsd) {
  if (typeof costUsd !== 'number' || !Number.isFinite(costUsd) || costUsd <= 0) return '';
  if (costUsd < 0.01) return '<$0.01';
  return `$${costUsd.toFixed(2)}`;
}

/**
 * @param {number | null | undefined} resetsAtMs
 * @param {{ now?: number, resetStyle?: 'relative' | 'clock', locale?: string, hourCycle?: 'h11' | 'h12' | 'h23' | 'h24', timeZone?: string }} [options]
 * @returns {string}
 */
function formatResetTime(resetsAtMs, options = {}) {
  if (typeof resetsAtMs !== 'number' || !Number.isFinite(resetsAtMs) || resetsAtMs <= 0) return '';
  const nowMs = typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now();
  const diffMs = resetsAtMs - nowMs;
  if (diffMs <= 0) return 'resetting';

  if (options.resetStyle === 'clock') {
    try {
      const fmt = new Intl.DateTimeFormat(options.locale || undefined, {
        hour: '2-digit',
        minute: '2-digit',
        ...(options.hourCycle ? { hourCycle: options.hourCycle } : {}),
        ...(options.timeZone ? { timeZone: options.timeZone } : {}),
      });
      return `resets ${fmt.format(new Date(resetsAtMs))}`;
    } catch {
      // Fall back to relative duration below if Intl options are rejected.
    }
  }

  if (diffMs < 60_000) return 'resets in <1m';
  const totalMinutes = Math.round(diffMs / 60_000);
  if (totalMinutes < 60) return `resets in ${totalMinutes}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (totalHours < 24) {
    return remMinutes > 0 ? `resets in ${totalHours}h ${remMinutes}m` : `resets in ${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `resets in ${days}d ${remHours}h` : `resets in ${days}d`;
}

/**
 * Formats the account-wide quota segment with explicit `Account-wide` prefix and concurrency note.
 *
 * @param {AccountQuotaTelemetry | null | undefined} accountQuota
 * @param {{ now?: number, resetStyle?: 'relative' | 'clock', locale?: string, hourCycle?: 'h11' | 'h12' | 'h23' | 'h24', timeZone?: string }} [options]
 * @returns {string}
 */
function formatAccountQuotaCompact(accountQuota, options = {}) {
  if (!accountQuota || typeof accountQuota !== 'object') return '';
  const prefix = accountQuota.sharedWithConcurrent
    ? `Account-wide (${accountQuota.concurrentRuns} concurrent runs)`
    : 'Account-wide';

  if (accountQuota.unlimited) return `${prefix}: Unlimited`;
  if (accountQuota.unavailable) return `${prefix}: Quota unavailable`;

  /** @type {string[]} */
  const statusParts = [];
  if (typeof accountQuota.remainingPercent === 'number' && Number.isFinite(accountQuota.remainingPercent)) {
    statusParts.push(`${accountQuota.remainingPercent}% left`);
  }
  const reset = formatResetTime(accountQuota.resetsAt, options);
  if (reset) {
    if (options.resetStyle === 'clock' && statusParts.length) {
      return `${prefix}: ${statusParts[0]} (${reset})`;
    }
    statusParts.push(reset);
  }
  if (!statusParts.length) return '';
  return `${prefix}: ${statusParts.join(', ')}`;
}

/**
 * Crisp single-line summary for a finished run.
 *
 * @param {Partial<RunTelemetry> | null | undefined} telemetry
 * @param {{ now?: number, resetStyle?: 'relative' | 'clock', locale?: string, hourCycle?: 'h11' | 'h12' | 'h23' | 'h24', timeZone?: string }} [options]
 * @returns {string}
 */
function formatRunTelemetryCompact(telemetry, options = {}) {
  if (!telemetry || typeof telemetry !== 'object') return '';
  /** @type {string[]} */
  const parts = [];

  if (telemetry.stopReason && telemetry.stopReason !== 'completed') {
    const compactStop = STOP_REASON_COMPACT_LABELS[telemetry.stopReason] || telemetry.stopLabel || telemetry.stopReason;
    if (compactStop) parts.push(compactStop);
  }

  const elapsed = formatElapsedMs(telemetry.elapsedMs);
  if (elapsed) parts.push(elapsed);

  const modelName = cleanString(telemetry.modelLabel) || cleanString(telemetry.model) || cleanString(telemetry.agent);
  const acctLabel = cleanString(telemetry.accountLabel);
  if (modelName && acctLabel) parts.push(`${modelName} (${acctLabel})`);
  else if (modelName) parts.push(modelName);
  else if (acctLabel) parts.push(acctLabel);

  if (telemetry.perRun?.attributable) {
    const tokStr = formatTokenCount(telemetry.perRun.tokens?.total);
    const costStr = formatUsd(telemetry.perRun.costUsd);
    if (tokStr) parts.push(tokStr);
    if (costStr) parts.push(costStr);
  }

  const quotaStr = formatAccountQuotaCompact(telemetry.accountQuota, options);
  if (quotaStr) parts.push(quotaStr);

  return parts.join(' · ');
}

/**
 * Multi-line breakdown for hover tooltips and expandable details panels.
 * Explicitly separates per-run measurements from shared account-wide quota readings.
 *
 * @param {Partial<RunTelemetry> | null | undefined} telemetry
 * @param {{ now?: number, locale?: string, hourCycle?: 'h11' | 'h12' | 'h23' | 'h24', timeZone?: string }} [options]
 * @returns {string}
 */
function formatRunTelemetryDetails(telemetry, options = {}) {
  if (!telemetry || typeof telemetry !== 'object') return '';
  /** @type {string[]} */
  const lines = [];

  const statusLabel = telemetry.stopLabel || (telemetry.stopReason ? STOP_REASON_LABELS[telemetry.stopReason] : 'Completed');
  lines.push(`Status: ${statusLabel}${telemetry.stopDetail ? ` — ${telemetry.stopDetail}` : ''}`);

  const elapsed = formatElapsedMs(telemetry.elapsedMs);
  if (elapsed) lines.push(`Elapsed: ${elapsed}`);

  const modelName = cleanString(telemetry.modelLabel) || cleanString(telemetry.model) || cleanString(telemetry.agent);
  const acctLabel = cleanString(telemetry.accountLabel);
  if (modelName || acctLabel) {
    const identity = [modelName ? `Model: ${modelName}` : '', acctLabel ? `Account: ${acctLabel}` : ''].filter(Boolean);
    lines.push(identity.join(' · '));
  }

  if (telemetry.perRun?.attributable) {
    /** @type {string[]} */
    const runParts = [];
    const t = telemetry.perRun.tokens;
    if (t && t.total > 0) {
      /** @type {string[]} */
      const breakdown = [];
      if (t.input > 0) breakdown.push(`in ${formatTokenCount(t.input).replace(/ tok$/, '')}`);
      if (t.output > 0) breakdown.push(`out ${formatTokenCount(t.output).replace(/ tok$/, '')}`);
      if (t.cacheRead > 0) breakdown.push(`cache ${formatTokenCount(t.cacheRead).replace(/ tok$/, '')}`);
      if (t.cacheWrite > 0) breakdown.push(`write ${formatTokenCount(t.cacheWrite).replace(/ tok$/, '')}`);
      runParts.push(breakdown.length
        ? `${formatTokenCount(t.total)} (${breakdown.join(', ')})`
        : formatTokenCount(t.total));
    }
    const costStr = formatUsd(telemetry.perRun.costUsd);
    if (costStr) runParts.push(costStr);
    lines.push(`This run: ${runParts.join(' · ')}`);
  } else {
    lines.push('This run: Per-run token/cost consumption not reported by provider');
  }

  const aq = telemetry.accountQuota;
  if (aq) {
    const scopeNote = aq.sharedWithConcurrent
      ? `Account-wide (shared across ${aq.concurrentRuns} concurrent runs)`
      : 'Account-wide';
    if (aq.unlimited) {
      lines.push(`${scopeNote}: Unlimited plan`);
    } else if (aq.unavailable) {
      lines.push(`${scopeNote}: Quota unavailable${aq.unavailableReason ? ` (${aq.unavailableReason})` : ''}`);
    } else {
      const pct = typeof aq.remainingPercent === 'number' ? `${aq.remainingPercent}% left` : 'Quota reported';
      const win = aq.windowLabel ? ` (${aq.windowLabel})` : '';
      const rel = formatResetTime(aq.resetsAt, { ...options, resetStyle: 'relative' });
      const clk = formatResetTime(aq.resetsAt, { ...options, resetStyle: 'clock' });
      const resetPart = rel && clk && rel !== clk ? `, ${rel} (${clk})` : (rel ? `, ${rel}` : '');
      lines.push(`${scopeNote}: ${pct}${win}${resetPart}`);
      if (aq.secondary && typeof aq.secondary.remainingPercent === 'number') {
        const secWin = aq.secondary.windowLabel || 'secondary';
        const secRel = formatResetTime(aq.secondary.resetsAt, { ...options, resetStyle: 'relative' });
        lines.push(`Account-wide (${secWin}): ${aq.secondary.remainingPercent}% left${secRel ? `, ${secRel}` : ''}`);
      }
    }
    lines.push(aq.sharedWithConcurrent
      ? 'Note: Account-wide quota reflects all concurrent runs on this account, not solely this run.'
      : 'Note: Account-wide quota reflects total account usage, not solely this run.');
  }

  return lines.join('\n');
}

module.exports = {
  LONG_RUN_THRESHOLD_MS,
  STOP_REASON_LABELS,
  STOP_REASON_COMPACT_LABELS,
  normalizeStopReason,
  normalizePerRunConsumption,
  normalizeAccountQuota,
  buildRunTelemetry,
  shouldShowRunTelemetryInline,
  formatElapsedMs,
  formatTokenCount,
  formatUsd,
  formatResetTime,
  formatAccountQuotaCompact,
  formatRunTelemetryCompact,
  formatRunTelemetryDetails,
};
