'use strict';

// Zero-copy-style, O(1)-state tool-output signal sniffer mirroring Rust
// `clanker_stream::common::tools::ToolSignalSniffer`.
//
// Scans tool stdout/results in <0.5ms without storing raw stdout, counting/flagging
// visual-worthy structured signals (`chart`, `metric`, `compare`, `map`, `diff`).

type ToolSignalSuggestedBlock = 'chart' | 'metric' | 'compare' | 'map' | 'diff' | null;

interface ToolSignalSummary {
  hasBenchmarkDelta: boolean;
  hasNumericTable: boolean;
  hasCoords: boolean;
  hasDiffRedline: boolean;
  suggestedBlock: ToolSignalSuggestedBlock;
}

const MAX_SNIFF_CHARS = 16 * 1024;
const MAX_SNIFF_LINES = 256;

const BENCH_DELTA_RE = /(?:^|[\s(\[|,:])(?:[+-]|±)\d+(?:\.\d+)?%|\b\d+(?:\.\d+)?x\s*(?:faster|slower|speedup|smaller|larger|reduction|gain)\b|\b\d+(?:\.\d+)?\s*(?:ns|us|µs|μs|ms|s|b|kb|kib|mb|mib|gb|gib|ops\/s|req\/s|tok\/s|%)\s*(?:->|→|=>)\s*\d+(?:\.\d+)?|\b\d+(?:\.\d+)?\s*(?:->|→|=>)\s*\d+(?:\.\d+)?\s*(?:ns|us|µs|μs|ms|s|b|kb|kib|mb|mib|gb|gib|ops\/s|req\/s|tok\/s|%)|±\s*\d+(?:\.\d+)?\s*(?:ns|us|µs|μs|ms|s|kb|mb|gb|%)/i;
const METRIC_UNIT_RE = /\b\d+(?:\.\d+)?\s*(?:ns|us|µs|μs|ms|s|kb|kib|mb|mib|gb|gib|%|ops\/s|req\/s|tok\/s)\b/i;
const NUM_CELL_RE = /^[~≈+-]?[$€£¥]?\d+(?:[.,]\d+)*(?:\s*(?:%|x|k|m|b|ns|us|µs|μs|ms|s|kb|kib|mb|mib|gb|gib|usd|eur|€|\$))?$/i;
const PIPE_SEP_RE = /^[|\-:\s]+$/;
const LABELED_COORD_RE = /"?(?:lat|latitude)"?\s*[:=]\s*(-?\d{1,2}\.\d{2,})[^0-9.\-]{1,40}"?(?:lng|lon|longitude)"?\s*[:=]\s*(-?\d{1,3}\.\d{2,})/gi;
const BARE_COORD_RE = /(?:^|[\s(\[=:,])(-?\d{1,2}\.\d{2,})(?:\s*°?\s*[NSns])?\s*,\s*(-?\d{1,3}\.\d{2,})(?:\s*°?\s*[EWew])?/g;
const COMPARE_KEYWORDS = new Set(['yes', 'no', 'true', 'false', 'n/a', 'supported', 'partial', 'none', 'built-in']);
const COMPARE_SYMBOLS = new Set(['✓', '✔', '✗', '✘', '—', '–', '-', '✅', '❌']);
const CLAUSE_OLD_PREFIXES = new Set(['old clause', 'original clause', 'current clause', 'original']);
const CLAUSE_NEW_PREFIXES = new Set(['new clause', 'revised clause', 'proposed clause', 'revised']);

function validLatLng(latRaw: string, lngRaw: string, allowZero: boolean): boolean {
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  if (!allowZero && lat === 0 && lng === 0) return false;
  return true;
}

function isNumericCell(raw: string): boolean {
  const s = raw.trim();
  return s.length > 0 && s.length <= 24 && NUM_CELL_RE.test(s);
}

function isCompareCell(raw: string): boolean {
  const s = raw.trim();
  if (!s || s.length > 16) return false;
  return COMPARE_SYMBOLS.has(s) || COMPARE_KEYWORDS.has(s.toLowerCase());
}

function isAsciiAlphaNum(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

class ToolSignalSniffer {
  _observations: number;
  _benchmarkHits: number;
  _sawBeforeMetric: boolean;
  _sawAfterMetric: boolean;
  _pipeNumericRows: number;
  _pipeCompareRows: number;
  _csvNumericRows: number;
  _tsvNumericRows: number;
  _coordPairs: number;
  _diffHeaderHits: number;
  _diffHunkHits: number;
  _diffPlusLines: number;
  _diffMinusLines: number;
  _clauseOldHits: number;
  _clauseNewHits: number;
  _wordDiffHits: number;

  constructor() {
    this._observations = 0;
    this._benchmarkHits = 0;
    this._sawBeforeMetric = false;
    this._sawAfterMetric = false;
    this._pipeNumericRows = 0;
    this._pipeCompareRows = 0;
    this._csvNumericRows = 0;
    this._tsvNumericRows = 0;
    this._coordPairs = 0;
    this._diffHeaderHits = 0;
    this._diffHunkHits = 0;
    this._diffPlusLines = 0;
    this._diffMinusLines = 0;
    this._clauseOldHits = 0;
    this._clauseNewHits = 0;
    this._wordDiffHits = 0;
  }

  get observations(): number {
    return this._observations;
  }

  reset(): void {
    this._observations = 0;
    this._benchmarkHits = 0;
    this._sawBeforeMetric = false;
    this._sawAfterMetric = false;
    this._pipeNumericRows = 0;
    this._pipeCompareRows = 0;
    this._csvNumericRows = 0;
    this._tsvNumericRows = 0;
    this._coordPairs = 0;
    this._diffHeaderHits = 0;
    this._diffHunkHits = 0;
    this._diffPlusLines = 0;
    this._diffMinusLines = 0;
    this._clauseOldHits = 0;
    this._clauseNewHits = 0;
    this._wordDiffHits = 0;
  }

  observeToolOutput(output: unknown): void {
    if (typeof output !== 'string' || !output) return;
    this._observations += 1;

    const slice = output.length > MAX_SNIFF_CHARS ? output.slice(0, MAX_SNIFF_CHARS) : output;
    this._scanCoords(slice);

    let lineCount = 0;
    let start = 0;
    while (start <= slice.length && lineCount < MAX_SNIFF_LINES) {
      const nl = slice.indexOf('\n', start);
      const end = nl === -1 ? slice.length : nl;
      const rawLine = end > start && slice.charCodeAt(end - 1) === 13 ? slice.slice(start, end - 1) : slice.slice(start, end);
      const trimmed = rawLine.trim();
      if (trimmed) {
        this._scanDiffLine(rawLine, trimmed);
        this._scanBenchmarkLine(trimmed);
        this._scanTableLine(trimmed);
      }
      lineCount += 1;
      if (nl === -1) break;
      start = nl + 1;
    }
  }

  summary(): ToolSignalSummary {
    const hasBenchmarkDelta = this._benchmarkHits > 0 || (this._sawBeforeMetric && this._sawAfterMetric);
    const hasNumericTable = this._pipeNumericRows >= 3 || this._csvNumericRows >= 3 || this._tsvNumericRows >= 3;
    const hasCoords = this._coordPairs >= 2;
    const hasDiffRedline = this._wordDiffHits > 0
      || (this._clauseOldHits > 0 && this._clauseNewHits > 0)
      || ((this._diffHunkHits > 0 || this._diffHeaderHits >= 2) && (this._diffPlusLines > 0 || this._diffMinusLines > 0));
    const hasCompareTable = this._pipeCompareRows >= 3;

    let suggestedBlock: ToolSignalSuggestedBlock = null;
    if (hasCoords) suggestedBlock = 'map';
    else if (hasDiffRedline) suggestedBlock = 'diff';
    else if (hasNumericTable) suggestedBlock = 'chart';
    else if (hasCompareTable) suggestedBlock = 'compare';
    else if (hasBenchmarkDelta) suggestedBlock = 'metric';

    return {
      hasBenchmarkDelta,
      hasNumericTable,
      hasCoords,
      hasDiffRedline,
      suggestedBlock,
    };
  }

  _scanDiffLine(rawLine: string, trimmed: string): void {
    if (rawLine.startsWith('diff --git ') || rawLine.startsWith('--- ') || rawLine.startsWith('+++ ')) {
      this._diffHeaderHits += 1;
      return;
    }
    if (rawLine.startsWith('@@ -') && rawLine.includes(' @@')) {
      this._diffHunkHits += 1;
      return;
    }
    if (rawLine.startsWith('+') && !rawLine.startsWith('+++')) {
      this._diffPlusLines += 1;
    } else if (rawLine.startsWith('-') && !rawLine.startsWith('---')) {
      this._diffMinusLines += 1;
    }

    if (trimmed.includes('[-') && trimmed.includes('-]') && trimmed.includes('{+') && trimmed.includes('+}')) {
      this._wordDiffHits += 1;
    }

    const colon = trimmed.indexOf(':');
    if (colon > 0 && colon < 24) {
      const prefix = trimmed.slice(0, colon).trim().toLowerCase();
      const rest = trimmed.slice(colon + 1).trim();
      if (rest.length >= 12) {
        if (CLAUSE_OLD_PREFIXES.has(prefix)) this._clauseOldHits += 1;
        else if (CLAUSE_NEW_PREFIXES.has(prefix)) this._clauseNewHits += 1;
      }
    }
  }

  _scanBenchmarkLine(trimmed: string): void {
    let hasDigit = false;
    for (let i = 0; i < trimmed.length; i += 1) {
      const c = trimmed.charCodeAt(i);
      if (c >= 48 && c <= 57) { hasDigit = true; break; }
    }
    if (!hasDigit) return;

    const maybeDelta = trimmed.includes('%')
      || trimmed.includes('->')
      || trimmed.includes('=>')
      || trimmed.includes('→')
      || trimmed.includes('±')
      || trimmed.includes('x')
      || trimmed.includes('X');

    if (maybeDelta && BENCH_DELTA_RE.test(trimmed)) {
      this._benchmarkHits += 1;
      return;
    }

    if (!(this._sawBeforeMetric && this._sawAfterMetric)) {
      const lower = trimmed.toLowerCase();
      const isBefore = lower.includes('before') || lower.includes('baseline');
      const isAfter = lower.includes('after') || lower.includes('optimized') || lower.includes('candidate') || lower.includes('current');
      if ((isBefore || isAfter) && METRIC_UNIT_RE.test(trimmed)) {
        if (isBefore) this._sawBeforeMetric = true;
        if (isAfter) this._sawAfterMetric = true;
      }
    }
  }

  _scanTableLine(trimmed: string): void {
    // 1. Pipe table row
    const firstPipe = trimmed.indexOf('|');
    if (firstPipe !== -1 && trimmed.indexOf('|', firstPipe + 1) !== -1) {
      if (PIPE_SEP_RE.test(trimmed)) return;
      const inner = trimmed.replace(/^\|+|\|+$/g, '');
      const parts = inner.split('|');
      let cells = 0;
      let numeric = 0;
      let compare = 0;
      for (const part of parts) {
        const c = part.trim();
        if (!c) continue;
        if (cells > 0) {
          if (isNumericCell(c)) numeric += 1;
          else if (isCompareCell(c)) compare += 1;
        }
        cells += 1;
      }
      if (cells >= 2) {
        if (numeric >= 1) this._pipeNumericRows += 1;
        else if (cells >= 3 && compare >= 1) this._pipeCompareRows += 1;
      }
      return;
    }

    // 2. TSV row
    if (trimmed.includes('\t')) {
      const parts = trimmed.split('\t');
      let cells = 0;
      let numeric = 0;
      for (const part of parts) {
        const c = part.trim();
        if (!c || c.length > 48) return;
        if (cells > 0 && isNumericCell(c)) numeric += 1;
        cells += 1;
      }
      if (cells >= 2 && numeric >= 1) this._tsvNumericRows += 1;
      return;
    }

    // 3. CSV row
    if (trimmed.includes(',') && !trimmed.startsWith('{') && !trimmed.startsWith('[') && !trimmed.startsWith('"')) {
      const parts = trimmed.split(',');
      let cells = 0;
      let numeric = 0;
      let firstIsNumeric = false;
      for (const part of parts) {
        const c = part.trim();
        if (!c || c.length > 40) return;
        if (cells === 0) firstIsNumeric = isNumericCell(c);
        else if (isNumericCell(c)) numeric += 1;
        cells += 1;
      }
      if (numeric >= 1 && (cells >= 3 || (cells === 2 && !firstIsNumeric))) {
        this._csvNumericRows += 1;
      }
    }
  }

  _scanCoords(slice: string): void {
    if (!slice.includes('.')) return;

    let foundLabeled = 0;
    if (slice.includes('lat') || slice.includes('Lat') || slice.includes('LAT')) {
      LABELED_COORD_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = LABELED_COORD_RE.exec(slice)) !== null) {
        if (validLatLng(m[1], m[2], true)) foundLabeled += 1;
      }
    }
    if (foundLabeled > 0) {
      this._coordPairs += foundLabeled;
      return;
    }

    if (slice.includes(',')) {
      BARE_COORD_RE.lastIndex = 0;
      let foundBare = 0;
      let m: RegExpExecArray | null;
      while ((m = BARE_COORD_RE.exec(slice)) !== null) {
        const endIdx = m.index + m[0].length;
        if (endIdx < slice.length) {
          const next = slice.charCodeAt(endIdx);
          if (next === 46 || isAsciiAlphaNum(next)) continue;
        }
        if (validLatLng(m[1], m[2], false)) foundBare += 1;
      }
      this._coordPairs += foundBare;
    }
  }
}

function sniffToolOutput(output: unknown): ToolSignalSummary {
  const sniffer = new ToolSignalSniffer();
  sniffer.observeToolOutput(output);
  return sniffer.summary();
}

module.exports = {
  ToolSignalSniffer,
  sniffToolOutput,
};
