'use strict';

// Optional early compaction policy (CONTEXT-03):
// Allows users to lower the automatic context-compaction threshold (50%–95%, default 90%)
// or trigger a manual early checkpoint with an optional focus note.

const DEFAULT_COMPACT_THRESHOLD_PERCENT = 90;
const MIN_COMPACT_THRESHOLD_PERCENT = 50;
const MAX_COMPACT_THRESHOLD_PERCENT = 95;
const MAX_FOCUS_CHARS = 400;

function normalizeCompactAtTokens(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 32_000 && value <= 1_000_000
    ? value : 0;
}

interface ShouldAutoCompactInput {
  tokens?: number;
  limit?: number;
  thresholdPercent?: unknown;
  nativeAutoCompacts?: boolean;
  interrupted?: boolean;
  compactAtTokens?: unknown;
}

/** Clamps a configured compaction threshold percentage into `50..95` (default `90`). */
function normalizeCompactThresholdPercent(value: unknown): number {
  if (value === undefined || value === null || value === '') return DEFAULT_COMPACT_THRESHOLD_PERCENT;
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_COMPACT_THRESHOLD_PERCENT;
  return Math.max(MIN_COMPACT_THRESHOLD_PERCENT, Math.min(MAX_COMPACT_THRESHOLD_PERCENT, Math.round(num)));
}

/** Converts a threshold percentage into a `0.50..0.95` ratio. */
function compactThresholdRatio(value: unknown): number {
  return normalizeCompactThresholdPercent(value) / 100;
}

/** Determines whether a completed turn should trigger automatic context compaction. */
function shouldAutoCompact({
  tokens = 0,
  limit = 0,
  thresholdPercent = DEFAULT_COMPACT_THRESHOLD_PERCENT,
  nativeAutoCompacts = false,
  interrupted = false,
  compactAtTokens = 0,
}: ShouldAutoCompactInput = {}): boolean {
  if (interrupted || nativeAutoCompacts) return false;
  if (!Number.isFinite(tokens) || !Number.isFinite(limit) || limit <= 0 || tokens <= 0) return false;
  const absolute = normalizeCompactAtTokens(compactAtTokens);
  const existing = limit * compactThresholdRatio(thresholdPercent);
  return tokens >= (absolute ? Math.min(existing, absolute) : existing);
}

/** Formats the compaction directive, appending an optional user focus note for manual `/compact <focus>`. */
function buildCompactDirective(baseDirective: string, focus: unknown = ''): string {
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
  normalizeCompactAtTokens,
  shouldAutoCompact,
  buildCompactDirective,
};
