// @ts-check
'use strict';

// Grok Build (`@xai-official/grok`) plan usage reader.
// Runs `grok usage --json` (falling back to plain `grok usage` text output) without ever sending a prompt.
// Classifies every reading into one of three explicit states:
//   - `finite`      — finite allowance with exact remaining share (including `0%` exhausted, never hidden)
//   - `unlimited`   — plan explicitly reports unlimited usage (`hideRing: true` hides the ring entirely)
//   - `unavailable` — CLI missing, signed out, unsupported plan message, timeout, or unparseable output

const { execFile } = require('node:child_process');
const { stripVTControlCharacters } = require('node:util');
const { locate, resolveShim, headlessEnv } = require('./binary-locator.js');
const { accountEnv } = require('./provider-accounts.js');
const { cliTelemetry } = require('./cli-telemetry.js');

const FRESH_MS = 5 * 60 * 1000;
const RETRY_MS = 2 * 60 * 1000;
const TIMEOUT_MS = 8000;

/**
 * @typedef {{
 *   plan: string | null,
 *   what?: string | null,
 *   entitlement?: number | null,
 *   used?: number | null,
 *   remaining?: number | null,
 * }} GrokUsageDetail
 */

/**
 * @typedef {{
 *   state: 'finite' | 'unlimited' | 'unavailable',
 *   unlimited: boolean,
 *   unavailable: boolean,
 *   exhausted: boolean,
 *   hideRing: boolean,
 *   remaining: number | null,
 *   used: number | null,
 *   remainingPercent: number | null,
 *   remainingFraction: number | null,
 *   resetsAt: number | null,
 *   windowMinutes: number | null,
 *   windowLabel: string | null,
 *   plan: string | null,
 *   reason: string | null,
 *   detail?: GrokUsageDetail,
 *   secondary?: GrokUsageReading | null,
 * }} GrokUsageReading
 */

/**
 * @typedef {{
 *   ok: boolean,
 *   code: number | null,
 *   stdout: string,
 *   stderr: string,
 *   timedOut?: boolean,
 *   spawnError?: string | null,
 * }} CliRunResult
 */

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function finiteNum(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function textOf(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown> | null}
 */
function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : null;
}

/**
 * @param {number} nowMs
 * @returns {number}
 */
function monthMinutesFor(nowMs) {
  const start = new Date(nowMs);
  return new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate() * 1440;
}

/**
 * @param {string | null} [plan]
 * @returns {GrokUsageReading}
 */
function unlimitedReading(plan = null) {
  return {
    state: 'unlimited',
    unlimited: true,
    unavailable: false,
    exhausted: false,
    hideRing: true,
    remaining: null,
    used: null,
    remainingPercent: null,
    remainingFraction: null,
    resetsAt: null,
    windowMinutes: null,
    windowLabel: null,
    plan: plan || null,
    reason: null,
  };
}

/**
 * @param {string} reason
 * @param {string | null} [plan]
 * @returns {GrokUsageReading}
 */
function unavailableReading(reason, plan = null) {
  return {
    state: 'unavailable',
    unlimited: false,
    unavailable: true,
    exhausted: false,
    hideRing: false,
    remaining: null,
    used: null,
    remainingPercent: null,
    remainingFraction: null,
    resetsAt: null,
    windowMinutes: null,
    windowLabel: null,
    plan: plan || null,
    reason: textOf(reason) || 'Grok usage is unavailable.',
  };
}

/**
 * @param {{
 *   remainingFraction: number,
 *   forceExhausted?: boolean,
 *   resetsAt?: number | null,
 *   windowMinutes?: number | null,
 *   windowLabel?: string | null,
 *   plan?: string | null,
 *   detail?: GrokUsageDetail | null,
 *   secondary?: GrokUsageReading | null,
 * }} input
 * @returns {GrokUsageReading}
 */
function finiteReading(input) {
  const rawFrac = Number.isFinite(input.remainingFraction)
    ? Math.max(0, Math.min(1, input.remainingFraction))
    : 0;
  const isExhausted = Boolean(input.forceExhausted) || rawFrac <= 0;
  const remainingFraction = isExhausted ? 0 : rawFrac;
  const rounded = Math.round(remainingFraction * 100);
  const remainingPercent = isExhausted ? 0 : (remainingFraction > 0 && rounded === 0 ? 1 : Math.max(0, Math.min(100, rounded)));
  const used = 100 - remainingPercent;
  /** @type {GrokUsageReading} */
  const reading = {
    state: 'finite',
    unlimited: false,
    unavailable: false,
    exhausted: remainingPercent === 0,
    hideRing: false,
    remaining: remainingPercent,
    used,
    remainingPercent,
    remainingFraction: remainingPercent === 0 ? 0 : Number(remainingFraction.toFixed(4)),
    resetsAt: typeof input.resetsAt === 'number' && Number.isFinite(input.resetsAt) ? input.resetsAt : null,
    windowMinutes: typeof input.windowMinutes === 'number' && input.windowMinutes > 0 ? input.windowMinutes : null,
    windowLabel: input.windowLabel || 'quota',
    plan: input.plan || null,
    reason: null,
  };
  if (input.detail) reading.detail = input.detail;
  if (input.secondary) reading.secondary = input.secondary;
  return reading;
}

/**
 * @param {unknown} value
 * @param {number} nowMs
 * @returns {number | null}
 */
function parseResetTimestamp(value, nowMs) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value <= 0) return null;
    if (value > 1e12) return Math.floor(value / 1000);
    if (value > 1e9) return Math.floor(value);
    return Math.floor(nowMs / 1000 + value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || /^(?:never|none|n\/a|-)$/i.test(trimmed)) return null;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) return parseResetTimestamp(Number(trimmed), nowMs);
    const parsedMs = Date.parse(trimmed);
    if (Number.isFinite(parsedMs)) return Math.floor(parsedMs / 1000);
    const rel = parseRelativeDurationSeconds(trimmed);
    if (rel !== null) return Math.floor(nowMs / 1000) + rel;
  }
  return null;
}

/**
 * @param {string} text
 * @returns {number | null}
 */
function parseRelativeDurationSeconds(text) {
  const match = text.match(/(?:(\d+)\s*d(?:ays?)?)?\s*(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:utes?|s)?)?)?\s*(?:(\d+)\s*s(?:ec(?:onds?|s)?)?)?/i);
  if (!match) return null;
  const d = Number(match[1] || 0);
  const h = Number(match[2] || 0);
  const m = Number(match[3] || 0);
  const s = Number(match[4] || 0);
  const total = d * 86400 + h * 3600 + m * 60 + s;
  return total > 0 ? total : null;
}

/**
 * @param {Record<string, unknown> | null} node
 * @param {string} textHint
 * @param {number} nowMs
 * @returns {{ windowMinutes: number | null, windowLabel: string }}
 */
function resolveWindowMeta(node, textHint, nowMs) {
  const explicitMinutes = finiteNum(
    node?.windowMinutes ?? node?.window_minutes ?? node?.windowDurationMins ?? node?.window_duration_mins,
  );
  const explicitHours = finiteNum(node?.windowHours ?? node?.window_hours);
  const explicitSeconds = finiteNum(node?.windowSeconds ?? node?.window_seconds);
  const rawLabel = textOf(
    node?.windowLabel ?? node?.window_label ?? node?.window ?? node?.period ?? node?.interval ?? node?.bucket ?? node?.name,
  );
  const hint = `${rawLabel} ${textHint}`.trim();

  let minutes = explicitMinutes
    ?? (explicitHours !== null && explicitHours > 0 ? Math.round(explicitHours * 60) : null)
    ?? (explicitSeconds !== null && explicitSeconds > 0 ? Math.round(explicitSeconds / 60) : null);

  let label = '';
  if (/\b(?:month|monthly|30\s*d(?:ay)?s?)\b/i.test(hint)) {
    minutes = minutes ?? monthMinutesFor(nowMs);
    label = 'month';
  } else if (/\b(?:week|weekly|7\s*d(?:ay)?s?)\b/i.test(hint)) {
    minutes = minutes ?? 10080;
    label = '7d';
  } else if (/\b(?:daily|24\s*h(?:ours?)?|per\s+day|1\s*d(?:ay)?)\b/i.test(hint)) {
    minutes = minutes ?? 1440;
    label = '24h';
  } else if (/\b(?:5\s*h(?:ours?)?|five[\s-]?hour)\b/i.test(hint)) {
    minutes = minutes ?? 300;
    label = '5h';
  } else if (/\b(?:2\s*h(?:ours?)?|two[\s-]?hour)\b/i.test(hint)) {
    minutes = minutes ?? 120;
    label = '2h';
  } else if (/\b(?:hourly|1\s*h(?:our)?|per\s+hour)\b/i.test(hint)) {
    minutes = minutes ?? 60;
    label = '1h';
  } else if (minutes !== null && minutes > 0) {
    if (minutes >= 40000) label = 'month';
    else if (minutes === 10080) label = '7d';
    else if (minutes === 1440) label = '24h';
    else if (minutes >= 60 && minutes % 60 === 0) label = `${minutes / 60}h`;
    else label = `${minutes}m`;
  } else {
    label = 'quota';
  }
  return { windowMinutes: minutes, windowLabel: label };
}

/**
 * @param {Record<string, unknown> | null} root
 * @returns {string | null}
 */
function extractPlan(root) {
  if (!root) return null;
  const direct = textOf(root.plan)
    || textOf(root.planName)
    || textOf(root.plan_name)
    || textOf(root.tier)
    || textOf(root.subscription);
  if (direct) return direct;
  const planObj = asRecord(root.plan) || asRecord(root.subscription);
  if (planObj) {
    return textOf(planObj.name) || textOf(planObj.label) || textOf(planObj.tier) || textOf(planObj.id) || null;
  }
  return null;
}

/**
 * @param {Record<string, unknown> | null} node
 * @returns {boolean}
 */
function isExplicitlyUnlimitedObject(node) {
  if (!node) return false;
  if (node.unlimited === true || node.isUnlimited === true || node.is_unlimited === true) return true;
  if (node.hasLimit === false || node.has_limit === false) return true;
  const fields = [
    node.status,
    node.state,
    node.type,
    node.quotaType,
    node.quota_type,
    node.allowance,
    node.quota,
    node.limit,
    node.remaining,
    node.tier,
    node.label,
  ];
  for (const field of fields) {
    if (typeof field === 'string' && /^\s*(?:unlimited|no[\s_-]?limit|uncapped)\s*$/i.test(field)) return true;
  }
  const hasNullLimit = ('limit' in node && node.limit === null)
    || ('entitlement' in node && node.entitlement === null)
    || ('max' in node && node.max === null);
  if (hasNullLimit) {
    const contextText = [node.status, node.state, node.tier, node.plan, node.planName, node.plan_name, node.message, node.description]
      .filter((v) => typeof v === 'string')
      .join(' ');
    if (/(?<!not\s)\bunlimited\b|\bno\s+(?:usage\s+)?limits?\b|\buncapped\b/i.test(contextText)) return true;
  }
  return false;
}

/**
 * @param {Record<string, unknown> | null} node
 * @returns {string | null}
 */
function extractUnavailableReason(node) {
  if (!node) return null;
  const errText = textOf(node.error)
    || textOf(asRecord(node.error)?.message)
    || (node.ok === false || node.supported === false || node.available === false || node.unavailable === true
      ? (textOf(node.reason) || textOf(node.message) || textOf(node.detail) || 'Grok usage is unavailable for this plan.')
      : '');
  if (errText) return errText;
  const status = textOf(node.status || node.state).toLowerCase();
  if (status === 'unavailable' || status === 'unsupported' || status === 'error') {
    return textOf(node.reason) || textOf(node.message) || textOf(node.detail) || 'Grok usage is unavailable for this plan.';
  }
  const msg = textOf(node.message) || textOf(node.detail);
  if (msg && isUnavailableMessage(msg)) return msg;
  return null;
}

/**
 * @param {string} raw
 * @returns {boolean}
 */
function isUnavailableMessage(raw) {
  return /(?:can['’]?t|cannot|unable\s+to)\s+(?:show|display|fetch|get|load|retrieve|check)\b.*(?:usage|quota|limit)/i.test(raw)
    || /(?:usage|quota)\b.*(?:not\s+available|unavailable|not\s+supported|here\s+yet|coming\s+soon)/i.test(raw)
    || /not\s+authenticated|not\s+logged\s+in|please\s+log\s+in|authentication\s+required|run\s+["'`]?grok\s+login/i.test(raw)
    || /unknown\s+(?:sub)?command|no\s+such\s+command/i.test(raw);
}

/**
 * Attempts to parse a single window object as a finite allowance reading.
 * Returns null if the object does not contain finite numeric allowance data.
 *
 * @param {Record<string, unknown> | null} node
 * @param {string | null} plan
 * @param {number} nowMs
 * @returns {GrokUsageReading | null}
 */
function parseFiniteNode(node, plan, nowMs) {
  if (!node) return null;

  const remainingPctRaw = finiteNum(
    node.remainingPercent ?? node.remaining_percent ?? node.percentRemaining ?? node.percent_remaining ?? node.pctRemaining,
  );
  const usedPctRaw = finiteNum(
    node.usedPercent ?? node.used_percent ?? node.percentUsed ?? node.percent_used ?? node.pctUsed,
  );
  const remainingFracRaw = finiteNum(node.remainingFraction ?? node.remaining_fraction);
  const usedFracRaw = finiteNum(node.usedFraction ?? node.used_fraction ?? node.utilization);

  const limitCount = finiteNum(node.limit ?? node.total ?? node.entitlement ?? node.max ?? node.cap ?? node.quotaLimit ?? node.quota_limit);
  const remainingCount = finiteNum(node.remaining ?? node.left ?? node.available);
  const usedCount = finiteNum(node.used ?? node.consumed ?? node.spent ?? node.count);

  const resetsAt = parseResetTimestamp(
    node.resetsAt ?? node.resets_at ?? node.resetAt ?? node.reset_at ?? node.resetTime ?? node.reset_time ?? node.nextReset ?? node.next_reset ?? node.windowEndsAt ?? node.window_ends_at,
    nowMs,
  ) ?? (() => {
    const secs = finiteNum(node.resetsInSeconds ?? node.resets_in_seconds ?? node.resetInSeconds ?? node.reset_in_seconds);
    if (secs !== null && secs >= 0) return Math.floor(nowMs / 1000 + secs);
    const ms = finiteNum(node.resetsInMs ?? node.resets_in_ms ?? node.resetInMs);
    if (ms !== null && ms >= 0) return Math.floor((nowMs + ms) / 1000);
    return null;
  })();

  const meta = resolveWindowMeta(node, '', nowMs);
  const unit = textOf(node.unit ?? node.what ?? node.metric) || null;
  const effectivePlan = extractPlan(node) || plan;

  /** @type {number | null} */
  let remainingFraction = null;
  let forceExhausted = false;

  if (limitCount !== null && limitCount > 0 && remainingCount !== null) {
    remainingFraction = Math.max(0, Math.min(1, remainingCount / limitCount));
    if (remainingCount <= 0) forceExhausted = true;
  } else if (limitCount !== null && limitCount > 0 && usedCount !== null) {
    const rem = Math.max(0, limitCount - usedCount);
    remainingFraction = Math.max(0, Math.min(1, rem / limitCount));
    if (usedCount >= limitCount) forceExhausted = true;
  } else if (remainingPctRaw !== null) {
    remainingFraction = Math.max(0, Math.min(1, remainingPctRaw / 100));
    if (remainingPctRaw <= 0) forceExhausted = true;
  } else if (usedPctRaw !== null) {
    remainingFraction = Math.max(0, Math.min(1, (100 - usedPctRaw) / 100));
    if (usedPctRaw >= 100) forceExhausted = true;
  } else if (remainingFracRaw !== null) {
    const frac = remainingFracRaw > 1 && remainingFracRaw <= 100 ? remainingFracRaw / 100 : remainingFracRaw;
    remainingFraction = Math.max(0, Math.min(1, frac));
    if (remainingFracRaw <= 0) forceExhausted = true;
  } else if (usedFracRaw !== null) {
    const frac = usedFracRaw > 1 && usedFracRaw <= 100 ? usedFracRaw / 100 : usedFracRaw;
    remainingFraction = Math.max(0, Math.min(1, 1 - frac));
    if (frac >= 1) forceExhausted = true;
  }

  if (remainingFraction === null) return null;

  /** @type {GrokUsageDetail | null} */
  const detail = (effectivePlan || limitCount !== null || usedCount !== null || remainingCount !== null || unit)
    ? {
        plan: effectivePlan,
        ...(unit ? { what: unit } : {}),
        ...(limitCount !== null ? { entitlement: limitCount } : {}),
        ...(usedCount !== null ? { used: usedCount } : (limitCount !== null && remainingCount !== null ? { used: Math.max(0, limitCount - remainingCount) } : {})),
        ...(remainingCount !== null ? { remaining: Math.max(0, remainingCount) } : (limitCount !== null && usedCount !== null ? { remaining: Math.max(0, limitCount - usedCount) } : {})),
      }
    : null;

  return finiteReading({
    remainingFraction,
    forceExhausted,
    resetsAt,
    windowMinutes: meta.windowMinutes,
    windowLabel: meta.windowLabel,
    plan: effectivePlan,
    detail,
  });
}

/**
 * Parses a JSON object (or JSON string) returned by `grok usage --json`.
 * Always returns one of the three explicit states: `finite`, `unlimited`, or `unavailable`.
 *
 * @param {unknown} input
 * @param {number} [nowMs]
 * @returns {GrokUsageReading}
 */
function parseGrokUsageJson(input, nowMs = Date.now()) {
  let payload = input;
  if (typeof payload === 'string') {
    const cleaned = stripVTControlCharacters(payload).trim();
    if (!cleaned) return unavailableReading('Grok usage returned empty output.');
    try {
      payload = JSON.parse(cleaned);
    } catch {
      return unavailableReading('Could not parse Grok usage JSON output.');
    }
  }

  const root = asRecord(payload);
  if (!root) return unavailableReading('Unexpected Grok usage JSON format.');

  const plan = extractPlan(root)
    || extractPlan(asRecord(root.usage))
    || extractPlan(asRecord(root.quota))
    || extractPlan(asRecord(root.data));

  const rootReason = extractUnavailableReason(root)
    || extractUnavailableReason(asRecord(root.usage))
    || extractUnavailableReason(asRecord(root.quota))
    || extractUnavailableReason(asRecord(root.data));
  if (rootReason) return unavailableReading(rootReason, plan);

  // Check arrays of windows/limits/buckets (e.g. `{ windows: [...], plan: '...' }`)
  const listCandidates = [
    root.windows,
    root.limits,
    root.buckets,
    asRecord(root.usage)?.windows,
    asRecord(root.usage)?.limits,
    asRecord(root.quota)?.windows,
    asRecord(root.data)?.windows,
  ];
  for (const list of listCandidates) {
    if (!Array.isArray(list) || !list.length) continue;
    const records = list.map(asRecord).filter(/** @returns {v is Record<string, unknown>} */ (v) => v !== null);
    if (!records.length) continue;
    const finiteWindows = records
      .map((item) => parseFiniteNode(item, plan, nowMs))
      .filter(/** @returns {v is GrokUsageReading} */ (v) => v !== null);
    if (finiteWindows.length) {
      const sorted = [...finiteWindows].sort((a, b) => (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity));
      const primary = sorted[0];
      const secondary = sorted.length > 1 ? sorted[1] : null;
      return secondary ? { ...primary, secondary } : primary;
    }
    if (records.every(isExplicitlyUnlimitedObject)) {
      return unlimitedReading(plan);
    }
  }

  // Check primary/secondary structure (e.g. `{ primary: {...}, secondary: {...} }`)
  const container = asRecord(root.usage) || asRecord(root.quota) || asRecord(root.allowance) || asRecord(root.data) || root;
  const primaryNode = asRecord(container.primary) || asRecord(root.primary);
  const secondaryNode = asRecord(container.secondary) || asRecord(root.secondary);
  if (primaryNode) {
    const primary = parseFiniteNode(primaryNode, plan, nowMs);
    if (primary) {
      const secondary = secondaryNode ? parseFiniteNode(secondaryNode, plan, nowMs) : null;
      return secondary ? { ...primary, secondary } : primary;
    }
    if (isExplicitlyUnlimitedObject(primaryNode)) return unlimitedReading(plan);
  }

  // Try direct finite allowance on nested container first, then root
  const directFinite = parseFiniteNode(container, plan, nowMs)
    || (container !== root ? parseFiniteNode(root, plan, nowMs) : null);
  if (directFinite) return directFinite;

  // Explicit unlimited flags / status on container or root
  if (isExplicitlyUnlimitedObject(container) || isExplicitlyUnlimitedObject(root) || isExplicitlyUnlimitedObject(asRecord(root.plan))) {
    return unlimitedReading(plan);
  }

  return unavailableReading('Grok usage did not report a recognizable allowance.', plan);
}

/**
 * Parses plain-text output from `grok usage`.
 * Always returns one of the three explicit states: `finite`, `unlimited`, or `unavailable`.
 *
 * @param {string} rawText
 * @param {number} [nowMs]
 * @returns {GrokUsageReading}
 */
function parseGrokUsageText(rawText, nowMs = Date.now()) {
  const cleaned = stripVTControlCharacters(String(rawText || '')).trim();
  if (!cleaned) return unavailableReading('Grok usage returned no output.');

  // Extract plan line if present
  const planMatch = cleaned.match(/^\s*(?:plan|tier|subscription)\s*[:=-]\s*(.+?)\s*$/im);
  const plan = planMatch ? planMatch[1].trim() : null;

  // 1. Explicit unavailable / unsupported / auth-error text always wins over guesses.
  if (isUnavailableMessage(cleaned)) {
    const line = cleaned.split(/\r?\n/).map((l) => l.trim()).find((l) => isUnavailableMessage(l)) || cleaned;
    return unavailableReading(line, plan);
  }

  // Extract reset time if mentioned
  let resetsAt = null;
  const isoReset = cleaned.match(/resets?\s*(?:at|on)?\s*[:=-]?\s*(\d{4}-\d{2}-\d{2}T[\d:.+-]+(?:Z|[+-]\d{2}:?\d{2})?)/i);
  if (isoReset) {
    resetsAt = parseResetTimestamp(isoReset[1], nowMs);
  } else {
    const relReset = cleaned.match(/resets?\s+in\s+([^\r\n.,;]+)/i);
    if (relReset) resetsAt = parseResetTimestamp(relReset[1], nowMs);
  }

  const meta = resolveWindowMeta(null, cleaned, nowMs);

  // 2. Finite numeric allowance patterns (explicit percentages or ratios)
  const remainingPctMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*%\s*(?:left|remaining|available)\b/i)
    || cleaned.match(/\b(?:remaining|left|available)\s*[:=-]\s*(\d+(?:\.\d+)?)\s*%/i);
  if (remainingPctMatch) {
    const pct = Number(remainingPctMatch[1]);
    if (Number.isFinite(pct)) {
      return finiteReading({
        remainingFraction: pct / 100,
        forceExhausted: pct <= 0,
        resetsAt,
        windowMinutes: meta.windowMinutes,
        windowLabel: meta.windowLabel,
        plan,
        detail: plan ? { plan } : null,
      });
    }
  }

  const usedPctMatch = cleaned.match(/(\d+(?:\.\d+)?)\s*%\s*(?:used|consumed|spent|utilized)\b/i)
    || cleaned.match(/\b(?:used|usage|utilization|consumed)\s*[:=-]\s*(\d+(?:\.\d+)?)\s*%/i);
  if (usedPctMatch) {
    const usedPct = Number(usedPctMatch[1]);
    if (Number.isFinite(usedPct)) {
      return finiteReading({
        remainingFraction: (100 - usedPct) / 100,
        forceExhausted: usedPct >= 100,
        resetsAt,
        windowMinutes: meta.windowMinutes,
        windowLabel: meta.windowLabel,
        plan,
        detail: plan ? { plan } : null,
      });
    }
  }

  const remainingRatioMatch = cleaned.match(/\b(?:remaining|left|available)\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*(?:\/|of)\s*(\d+(?:\.\d+)?)/i)
    || cleaned.match(/(\d+(?:\.\d+)?)\s*(?:\/|of)\s*(\d+(?:\.\d+)?)\s*(?:[a-z]+\s+)?(?:left|remaining|available)\b/i);
  if (remainingRatioMatch) {
    const rem = Number(remainingRatioMatch[1]);
    const limit = Number(remainingRatioMatch[2]);
    if (Number.isFinite(rem) && Number.isFinite(limit) && limit > 0) {
      return finiteReading({
        remainingFraction: rem / limit,
        forceExhausted: rem <= 0,
        resetsAt,
        windowMinutes: meta.windowMinutes,
        windowLabel: meta.windowLabel,
        plan,
        detail: { plan, entitlement: limit, remaining: Math.max(0, rem), used: Math.max(0, limit - rem) },
      });
    }
  }

  const usedRatioMatch = cleaned.match(/\b(?:used|usage|requests|messages|queries|credits|prompts)\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*(?:\/|of)\s*(\d+(?:\.\d+)?)/i)
    || cleaned.match(/(\d+(?:\.\d+)?)\s*(?:\/|of)\s*(\d+(?:\.\d+)?)\s*(?:[a-z]+\s+)?(?:used|consumed|spent)\b/i);
  if (usedRatioMatch) {
    const usedCount = Number(usedRatioMatch[1]);
    const limit = Number(usedRatioMatch[2]);
    if (Number.isFinite(usedCount) && Number.isFinite(limit) && limit > 0) {
      return finiteReading({
        remainingFraction: Math.max(0, limit - usedCount) / limit,
        forceExhausted: usedCount >= limit,
        resetsAt,
        windowMinutes: meta.windowMinutes,
        windowLabel: meta.windowLabel,
        plan,
        detail: { plan, entitlement: limit, used: usedCount, remaining: Math.max(0, limit - usedCount) },
      });
    }
  }

  // 3. Explicit unlimited text (never matched if negated like "not unlimited")
  if (/(?<!not\s)(?:\bunlimited\b|\bno\s+(?:usage\s+)?limits?\b|\bno\s+cap\b|\buncapped\b)/i.test(cleaned)) {
    return unlimitedReading(plan);
  }

  // 4. Unrecognized or error output -> honest unavailable
  const firstLine = cleaned.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || 'Grok usage is unavailable.';
  return unavailableReading(firstLine, plan);
}

/**
 * Parses combined CLI output (JSON preferred, falling back to plain text).
 *
 * @param {string} stdout
 * @param {string} [stderr]
 * @param {{ nowMs?: number }} [opts]
 * @returns {GrokUsageReading}
 */
function parseGrokUsage(stdout, stderr = '', opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const cleanOut = stripVTControlCharacters(String(stdout || '')).trim();
  const cleanErr = stripVTControlCharacters(String(stderr || '')).trim();

  if (cleanOut.startsWith('{') || cleanOut.startsWith('[')) {
    try {
      const parsed = JSON.parse(cleanOut);
      return parseGrokUsageJson(parsed, nowMs);
    } catch {
      // Fall through to text parser
    }
  }
  const combined = [cleanOut, cleanErr].filter(Boolean).join('\n');
  return parseGrokUsageText(combined, nowMs);
}

/**
 * Resolves a Grok binary + args safely, unwrapping Windows `.cmd` npm shims directly
 * via `resolveShim` so no cmd.exe console window is opened.
 *
 * @param {string} file
 * @param {string[]} args
 * @param {(cmdFile: string) => { command: string, args: string[] } | null} [resolveShimImpl]
 * @returns {{ command: string, args: string[], shell: boolean }}
 */
function resolveGrokSpawn(file, args, resolveShimImpl = resolveShim) {
  const isCmd = /\.(?:cmd|bat)$/i.test(file);
  const shim = isCmd ? resolveShimImpl(file) : null;
  const shell = isCmd && !shim;
  return {
    command: shim ? shim.command : shell ? `"${file}"` : file,
    args: [...(shim ? shim.args : []), ...args],
    shell,
  };
}

/**
 * Runs a single `grok` subcommand (never sends prompts).
 *
 * @param {string} file
 * @param {string[]} args
 * @param {{ env?: Record<string, string | undefined> | null, timeoutMs?: number }} [opts]
 * @returns {Promise<CliRunResult>}
 */
function runGrokCli(file, args, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const telemetry = cliTelemetry('grok');
  const spec = resolveGrokSpawn(file, [...telemetry.args, ...args]);
  const mergedEnv = {
    ...process.env,
    ...headlessEnv(file),
    ...telemetry.env,
    ...(opts.env || accountEnv('grok')),
  };
  return new Promise((resolve) => {
    const child = execFile(
      spec.command,
      spec.args,
      { windowsHide: true, timeout: timeoutMs, shell: spec.shell, maxBuffer: 1024 * 1024, env: mergedEnv },
      (error, stdout, stderr) => {
        const errObj = /** @type {(Error & { code?: number | string, killed?: boolean }) | null} */ (error);
        resolve({
          ok: !errObj,
          code: errObj ? (typeof errObj.code === 'number' ? errObj.code : null) : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || errObj?.message || ''),
          timedOut: Boolean(errObj?.killed),
          spawnError: errObj && typeof errObj.code === 'string' ? errObj.code : null,
        });
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end();
  });
}

/**
 * @param {CliRunResult} result
 * @returns {boolean}
 */
function jsonFlagRejected(result) {
  const combined = stripVTControlCharacters(`${result.stdout || ''}\n${result.stderr || ''}`);
  return !result.ok && /(?:unknown|unexpected|unrecognized|invalid)\s+(?:option|flag|argument)\b.*--json|--json\b.*(?:unknown|unexpected|unrecognized|not\s+supported)/i.test(combined);
}

/**
 * One uncached read of Grok plan usage (tries `grok usage --json`, falling back cleanly to `grok usage`).
 *
 * @param {{
 *   binary?: string | null,
 *   locateImpl?: (agent: string) => { path: string | null },
 *   runCliImpl?: (file: string, args: string[], opts: { env?: Record<string, string | undefined> | null, timeoutMs?: number }) => Promise<CliRunResult>,
 *   env?: Record<string, string | undefined> | null,
 *   timeoutMs?: number,
 *   now?: number,
 * }} [opts]
 * @returns {Promise<GrokUsageReading>}
 */
async function fetchGrokUsage(opts = {}) {
  const now = opts.now ?? Date.now();
  const locateImpl = opts.locateImpl || locate;
  const runCliImpl = opts.runCliImpl || runGrokCli;
  const file = opts.binary !== undefined ? opts.binary : locateImpl('grok')?.path;
  if (!file) return unavailableReading('Grok CLI is not installed.');

  const first = await runCliImpl(file, ['usage', '--json'], { env: opts.env, timeoutMs: opts.timeoutMs });
  if (first.spawnError === 'ENOENT') return unavailableReading('Grok CLI binary could not be launched.');
  if (first.timedOut) return unavailableReading('Grok usage check timed out.');

  if (jsonFlagRejected(first)) {
    const fallback = await runCliImpl(file, ['usage'], { env: opts.env, timeoutMs: opts.timeoutMs });
    if (fallback.spawnError === 'ENOENT') return unavailableReading('Grok CLI binary could not be launched.');
    if (fallback.timedOut) return unavailableReading('Grok usage check timed out.');
    return parseGrokUsage(fallback.stdout, fallback.stderr, { nowMs: now });
  }

  const parsed = parseGrokUsage(first.stdout, first.stderr, { nowMs: now });
  // If `--json` exited non-zero without returning JSON or an explicit plan/auth reason, try plain `grok usage` once.
  if (parsed.unavailable && !first.ok && !isUnavailableMessage(`${first.stdout}\n${first.stderr}`)) {
    const cleanOut = stripVTControlCharacters(first.stdout || '').trim();
    if (!cleanOut.startsWith('{') && !cleanOut.startsWith('[')) {
      const fallback = await runCliImpl(file, ['usage'], { env: opts.env, timeoutMs: opts.timeoutMs });
      if (!fallback.timedOut && fallback.spawnError !== 'ENOENT') {
        const retryParsed = parseGrokUsage(fallback.stdout, fallback.stderr, { nowMs: now });
        if (!retryParsed.unavailable || retryParsed.reason) return retryParsed;
      }
    }
  }
  return parsed;
}

/** @type {Map<string, { at: number, value: GrokUsageReading }>} */
const cacheByKey = new Map();
/** @type {Map<string, Promise<GrokUsageReading>>} */
const inflightByKey = new Map();

/**
 * Cached active-account Grok usage reader for the shared quota poll.
 *
 * @param {{
 *   binary?: string | null,
 *   locateImpl?: (agent: string) => { path: string | null },
 *   runCliImpl?: (file: string, args: string[], opts: { env?: Record<string, string | undefined> | null, timeoutMs?: number }) => Promise<CliRunResult>,
 *   env?: Record<string, string | undefined> | null,
 *   timeoutMs?: number,
 *   now?: number,
 *   force?: boolean,
 * }} [opts]
 * @returns {Promise<GrokUsageReading>}
 */
async function readGrokUsage(opts = {}) {
  const now = opts.now ?? Date.now();
  const effectiveEnv = opts.env || accountEnv('grok');
  const key = String(effectiveEnv?.GROK_HOME || process.env.GROK_HOME || 'default');
  const cached = cacheByKey.get(key);
  if (!opts.force && cached) {
    const ttl = cached.value.unavailable ? RETRY_MS : FRESH_MS;
    if (now - cached.at < ttl) return cached.value;
  }
  let pending = inflightByKey.get(key);
  if (!pending) {
    pending = fetchGrokUsage({ ...opts, env: effectiveEnv, now })
      .catch((error) => unavailableReading(String(error?.message || error || 'Grok usage check failed.')))
      .then((value) => {
        cacheByKey.set(key, { at: now, value });
        return value;
      })
      .finally(() => {
        inflightByKey.delete(key);
      });
    inflightByKey.set(key, pending);
  }
  return pending;
}

function resetGrokUsageCache() {
  cacheByKey.clear();
  inflightByKey.clear();
}

module.exports = {
  parseGrokUsageJson,
  parseGrokUsageText,
  parseGrokUsage,
  resolveGrokSpawn,
  fetchGrokUsage,
  readGrokUsage,
  resetGrokUsageCache,
};
