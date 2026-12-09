// @ts-check
'use strict';

// Optional early compaction policy (CONTEXT-03):
// Allows users to lower the automatic context-compaction threshold (50%–95%, default 90%)
// or trigger a manual early checkpoint with an optional focus note.

const DEFAULT_COMPACT_THRESHOLD_PERCENT = 90;
const MIN_COMPACT_THRESHOLD_PERCENT = 50;
const MAX_COMPACT_THRESHOLD_PERCENT = 95;
const MAX_FOCUS_CHARS = 400;

/**
 * Clamps a configured compaction threshold percentage into `50..95` (default `90`).
 * @param {unknown} value
 * @returns {number}
 */
function normalizeCompactThresholdPercent(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_COMPACT_THRESHOLD_PERCENT;
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_COMPACT_THRESHOLD_PERCENT;
  return Math.max(MIN_COMPACT_THRESHOLD_PERCENT, Math.min(MAX_COMPACT_THRESHOLD_PERCENT, Math.round(num)));
}

/**
 * Converts a threshold percentage into a `0.50..0.95` ratio.
 * @param {unknown} value
 * @returns {number}
 */
function compactThresholdRatio(value) {
  return normalizeCompactThresholdPercent(value) / 100;
}

/**
 * Determines whether a completed turn should trigger automatic context compaction.
 * @param {{
 *   tokens?: number,
 *   limit?: number,
 *   thresholdPercent?: unknown,
 *   nativeAutoCompacts?: boolean,
 *   interrupted?: boolean,
 * }} input
 * @returns {boolean}
 */
function shouldAutoCompact({
  tokens = 0,
  limit = 0,
  thresholdPercent = DEFAULT_COMPACT_THRESHOLD_PERCENT,
  nativeAutoCompacts = false,
  interrupted = false,
} = {}) {
  if (interrupted || nativeAutoCompacts) return false;
  if (!Number.isFinite(tokens) || !Number.isFinite(limit) || limit <= 0 || tokens <= 0) return false;
  return tokens >= limit * compactThresholdRatio(thresholdPercent);
}

/**
 * Formats the compaction directive, appending an optional user focus note for manual `/compact <focus>`.
 * @param {string} baseDirective
 * @param {unknown} focus
 * @returns {string}
 */
function buildCompactDirective(baseDirective, focus = '') {
  const base = String(baseDirective || '').trim();
  const cleanFocus = typeof focus === 'string'
    ? focus.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_FOCUS_CHARS)
    : '';
  if (!cleanFocus) return base;
  return `${base}\n\nPrioritize retaining: ${cleanFocus}`;
}

module.exports = {
  DEFAULT_COMPACT_THRESHOLD_PERCENT,
  MIN_COMPACT_THRESHOLD_PERCENT,
  MAX_COMPACT_THRESHOLD_PERCENT,
  MAX_FOCUS_CHARS,
  normalizeCompactThresholdPercent,
  compactThresholdRatio,
  shouldAutoCompact,
  buildCompactDirective,
};
