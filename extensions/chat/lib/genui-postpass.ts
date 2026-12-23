'use strict';

// Opt-in visual UI post-processing pass (GENUI-02).
//
// Strictly OFF by default (`aiChatPanel.visualUiPostPass === false`): zero latency,
// zero API calls unless the user explicitly opts in.
//
// When enabled:
// 1. `shouldRunVisualPostPass(prompt, reply)` gates out short, errored, interrupted,
//    already-visual, code/diff-heavy, or plain-prose replies (<1ms locally).
// 2. Sends the completed reply + an ultra-compact `clanker-ui` schema (~330 tokens)
//    to the configured fast model via an injectable `complete` callback (Groq / OpenAI-compatible).
// 3. `validatePostPassOutput(originalReply, candidateReply)` strictly validates every
//    fenced ```clanker-ui block (schema, finite numbers, safe math AST, zero prototype keys,
//    zero fabricated `secure` blocks) AND verifies verbatim link, number, and caveat fidelity.
// 4. On ANY failure, timeout, invalid output, or `{ enhance: false }`: returns
//    `{ applied: false, text: originalReply, reason, latencyMs, blockTypes: [] }`
//    so the user always receives the exact original reply unharmed.

const { detectUiIntent } = require('./ui-intent.ts') as {
  detectUiIntent: (prompt: string) => {
    matched: boolean;
    confidence: number;
    blockType: string | null;
    ambiguous: boolean;
    reason: string;
  };
};
const {
  MAX_JSON_BYTES,
  utf8ByteLength,
  compileMath,
  parseSpec,
  prepareSpec,
} = require('../webview-src/scripts/clanker-ui-blocks.ts') as {
  MAX_JSON_BYTES: number;
  utf8ByteLength: (text: string) => number;
  compileMath: (expr: string) => (vars: Record<string, number>) => number;
  parseSpec: (raw: string) => { ok: boolean; spec?: any; error?: string };
  prepareSpec: (spec: any, opts?: { allowGroup?: boolean }) => { ok: boolean; skipped: number; warnings?: string[]; normalized?: any; error?: string };
};

const DEFAULT_POSTPASS_MODEL = 'openai/gpt-oss-120b';
const DEFAULT_TIMEOUT_MS = 8000;
const MIN_REPLY_CHARS = 120;
const MAX_REPLY_CHARS = 16000;
const MAX_POSTPASS_BLOCKS = 4;

/** Allowed visual block types for post-pass (`secure` is explicitly forbidden). */
const ALLOWED_POSTPASS_TYPES = Object.freeze(['chart', 'plot', 'calc', 'metric', 'compare', 'map', 'flowchart', 'timeline', 'diff', 'checklist', 'group']);
const ALLOWED_POSTPASS_TYPE_SET = new Set<string>(ALLOWED_POSTPASS_TYPES);

const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RE_FORBIDDEN_RAW_KEY = /["'](?:__proto__|constructor|prototype)["']\s*:/;

const RE_CLANKER_UI_FENCE = /```clanker-ui\b/i;
const RE_PROVIDER_ERROR = /^(?:Claude|Gemini|Codex|Copilot|Grok)\s+error:/i;
const RE_DIFF_HEADER = /^diff --git |^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@|^(?:\+\+\+|---) [ab]\//m;
const RE_MARKDOWN_TABLE = /^\|[^\n]+\|\s*\r?\n\|[\s:|-]+\|\s*\r?\n(?:\|[^\n]+\|\s*(?:\r?\n|$)){2,}/m;
const RE_COORDS = /(?:lat(?:itude)?\s*[:=]?\s*-?\d{1,2}\.\d+\s*[,;\s]+(?:lng|lon(?:gitude)?)\s*[:=]?\s*-?\d{1,3}\.\d+|\d{1,2}\.\d+\s*°?\s*[NS]\s*[,;\s]+\d{1,3}\.\d+\s*°?\s*[EW])/gi;
const RE_COORD_PAIR = /\(\s*-?\d{1,2}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}\s*\)/g;
const RE_MATH_EQUATION = /(?:[fg]\s*\(\s*[xt]\s*\)\s*=|\by\s*(?:\(\s*[xt]\s*\))?\s*=\s*[^\n]{2,60}(?:sin|cos|tan|exp|log|ln|sqrt|\^|\*\*|[xt]\s*[*/+-]))/i;
const RE_STRUCTURED_NUMERIC_LINE = /(?:^|\r?\n)\s*(?:[-*•]|\d+[.)])?\s*[^:\r\n]{2,48}[:–—-]\s*[$€£¥~≈+-]?\d[\d.,]*(?:\s*(?:%|k|m|b|ms|s|gb|mb|kb|usd|eur|€|\$))?/gi;
const RE_DELTA_SIGNAL = /(?:[+-]\d+(?:\.\d+)?%|\b(?:kpi|uptime|churn|mrr|arr|nps|p95|p99|latency|delta|yoy|mom|qoq|kennzahlen)\b)/i;
const RE_CAVEAT_MARKERS = /\b(however|caveat|warning|note:|approximate(?:ly)?|approx\.?|estimated?|excluding|subject to|depends on|assuming|important:|jedoch|hinweis:|achtung:|ungefähr|geschätzt|ausgenommen|abhängig von|unter vorbehalt)\b/gi;
const RE_URL_LINK = /\b(?:https?:\/\/|file:\/\/\/)[^\s<>()[\]"'`]+/gi;

const CODE_GUARDRAIL_REASONS = new Set([
  'code_block',
  'stack_trace',
  'git_vcs',
  'code_syntax',
  'code_task',
  'code_file_ref',
  'code_gen_task',
]);

// Ultra-compact (~330 token) system prompt for the opt-in visual UI post-pass.
const POSTPASS_SYSTEM_PROMPT = [
  'Optional visual-UI enhancer for Clanker Controller. Reply ONLY with valid JSON:',
  '{"enhance":false} if prose reads better or lacks structured data;',
  '{"enhance":true,"blocks":[{...}],"position":"append"|"prepend"} (preferred: keeps prose verbatim); or',
  '{"enhance":true,"markdown":"..."} preserving EVERY fact, number, caveat, and https:///file:// link verbatim.',
  'Schemas (NEVER emit "secure"; finite numbers & safe math +-*/%^ sin/cos/tan/exp/ln/log/sqrt/abs/pow/min/max/clamp pi/e/tau; no JS/prototype keys):',
  'chart: {"type":"chart","variant":"bar|hbar|line|area|donut","title":"...","data":[{"label":"...","value":1}]} or "labels":[...],"series":[{"name":"...","values":[1]}]',
  'plot: {"type":"plot","title":"...","domain":[min,max],"curves":[{"label":"...","expr":"sin(x)"}],"params":[{"name":"a","min":0,"max":5,"step":0.1,"value":1}]}',
  'calc: {"type":"calc","title":"...","inputs":[{"name":"x","label":"...","min":0,"max":100,"step":1,"value":10}],"outputs":[{"label":"...","expr":"x*12","highlight":true}]}',
  'metric: {"type":"metric","title":"...","items":[{"label":"...","value":"...","delta":"+5%","trend":"up|down|flat","sparkline":[1,2]}]}',
  'compare: {"type":"compare","title":"...","columns":[{"label":"A","highlight":true},{"label":"B"}],"rows":[{"feature":"...","values":[true,"..."]}]}',
  'flowchart: {"type":"flowchart","nodes":[{"id":"a","label":"Start"},{"id":"b","label":"Review"}],"edges":[["a","b"]]} Preserve every branch and its direction.',
  'map: {"type":"map","title":"...","route":true,"pins":[{"label":"...","lat":48.137,"lng":11.575}]}',
  'group: {"type":"group","layout":"stack|grid|tabs","title":"...","items":[<1-6 non-group/non-secure blocks>]}',
  'Never invent numbers or coordinates not present in the reply.',
].join('\n');

/**
 * Counts characters inside fenced code blocks and checks for unified diff patterns.
 * Carefully distinguishes Markdown bullet lists (`- item`) from real unified diffs.
 */
function analyzeCodeDensity(text: string): { fencedChars: number; fencedRatio: number; hasCodeFence: boolean; isDiff: boolean } {
  const lines = text.split(/\r?\n/);
  let inFence = false;
  let fenceLen = 0;
  let fencedChars = 0;
  let maxConsecutiveDiffLines = 0;
  let curDiffLines = 0;
  let hasPlusDiff = false;
  let hasMinusDiff = false;

  for (const line of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (!inFence && fenceMatch) {
      inFence = true;
      fenceLen = fenceMatch[1].length;
      fencedChars += line.length + 1;
      continue;
    }
    if (inFence) {
      fencedChars += line.length + 1;
      const closeMatch = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (closeMatch && closeMatch[1].length >= fenceLen) {
        inFence = false;
        fenceLen = 0;
      }
    }
    // Unified diff lines either lack a space after +/- (e.g. `-const x = 1;`, `+const x = 2;`)
    // or pair `+` and `-` lines; never treat pure Markdown `- bullet` lists as diffs.
    const isPlusLine = /^\+(?!\+\+\s)\S/.test(line);
    const isMinusLine = /^-(?!--\s)\S/.test(line);
    if (isPlusLine || isMinusLine) {
      curDiffLines += 1;
      if (isPlusLine) hasPlusDiff = true;
      if (isMinusLine) hasMinusDiff = true;
      if (curDiffLines > maxConsecutiveDiffLines) maxConsecutiveDiffLines = curDiffLines;
    } else {
      curDiffLines = 0;
    }
  }

  return {
    fencedChars,
    fencedRatio: text.length > 0 ? fencedChars / text.length : 0,
    hasCodeFence: fencedChars > 0,
    isDiff: RE_DIFF_HEADER.test(text) || (hasPlusDiff && hasMinusDiff && maxConsecutiveDiffLines >= 3),
  };
}

/** Fast (<1ms) trigger gate deciding whether an opt-in visual UI post-pass should run. */
function shouldRunVisualPostPass(
  prompt: string,
  reply: string,
  { interrupted = false, error = false, compact = false }: { interrupted?: boolean; error?: boolean; compact?: boolean } = {},
): { run: boolean; reason: string; suggestedType: string | null } {
  if (interrupted || error || compact) {
    return { run: false, reason: 'interrupted_or_error', suggestedType: null };
  }
  if (typeof reply !== 'string' || reply.trim().length < MIN_REPLY_CHARS) {
    return { run: false, reason: 'too_short', suggestedType: null };
  }
  if (reply.length > MAX_REPLY_CHARS) {
    return { run: false, reason: 'too_long', suggestedType: null };
  }
  const trimmedReply = reply.trim();
  if (RE_PROVIDER_ERROR.test(trimmedReply)) {
    return { run: false, reason: 'provider_error', suggestedType: null };
  }
  if (RE_CLANKER_UI_FENCE.test(trimmedReply)) {
    return { run: false, reason: 'already_visual', suggestedType: null };
  }

  const code = analyzeCodeDensity(trimmedReply);
  if (code.isDiff || code.fencedRatio >= 0.45) {
    return { run: false, reason: 'code_or_diff_heavy', suggestedType: null };
  }

  const promptText = typeof prompt === 'string' ? prompt : '';
  const uiIntent = promptText.trim() ? detectUiIntent(promptText) : { matched: false, ambiguous: false, blockType: null, reason: 'empty' };
  if (uiIntent.reason === 'requested_format') return { run: false, reason: uiIntent.reason, suggestedType: null };
  if (CODE_GUARDRAIL_REASONS.has(uiIntent.reason) && code.hasCodeFence) {
    return { run: false, reason: 'code_task', suggestedType: null };
  }

  // Positive signal 1: prompt itself expressed clear or borderline visual UI intent.
  if (uiIntent.matched || uiIntent.ambiguous) {
    return { run: true, reason: 'prompt_ui_intent', suggestedType: uiIntent.blockType };
  }

  // Positive signal 2: reply contains a structured Markdown comparison / data table.
  if (RE_MARKDOWN_TABLE.test(trimmedReply)) {
    return { run: true, reason: 'reply_markdown_table', suggestedType: 'compare' };
  }

  // Positive signal 3: reply contains geographic coordinates (>= 2 pins).
  const coordMatches = (trimmedReply.match(RE_COORDS) || []).length;
  const pairMatches = /\b(?:map|route|coordinates?|lat(?:itude)?|lng|lon(?:gitude)?|km|miles|karte|strecke|koordinaten)\b/i.test(trimmedReply)
    ? (trimmedReply.match(RE_COORD_PAIR) || []).length
    : 0;
  if (coordMatches >= 2 || pairMatches >= 2) {
    return { run: true, reason: 'reply_coordinates', suggestedType: 'map' };
  }

  // Positive signal 4: reply contains a mathematical function curve or explicit equation.
  if (RE_MATH_EQUATION.test(trimmedReply)) {
    return { run: true, reason: 'reply_math_formula', suggestedType: 'plot' };
  }

  // Positive signal 5: reply contains >= 3 structured label-to-number entries (series or KPIs).
  const numericLines = trimmedReply.match(RE_STRUCTURED_NUMERIC_LINE) || [];
  if (numericLines.length >= 3) {
    const suggestedType = RE_DELTA_SIGNAL.test(trimmedReply) ? 'metric' : 'chart';
    return { run: true, reason: 'reply_numeric_series', suggestedType };
  }

  return { run: false, reason: 'no_structured_visual_data', suggestedType: null };
}

/** Builds the compact chat-completion messages for the visual UI post-pass. */
function buildPostPassPrompt(
  prompt: string,
  reply: string,
  { suggestedType = null }: { suggestedType?: string | null } = {},
): { messages: Array<{ role: 'system' | 'user'; content: string }> } {
  const clippedPrompt = String(prompt || '').trim().slice(0, 600);
  const hint = suggestedType && ALLOWED_POSTPASS_TYPE_SET.has(suggestedType)
    ? `Suggested block type (if appropriate): "${suggestedType}".\n`
    : '';
  const userContent = [
    hint ? hint.trimEnd() : '',
    clippedPrompt ? `User prompt:\n${clippedPrompt}` : '',
    `Assistant reply:\n${String(reply || '').trim()}`,
  ].filter(Boolean).join('\n\n');
  return {
    messages: [
      { role: 'system', content: POSTPASS_SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
  };
}

/** Recursively checks a parsed JSON structure for forbidden prototype keys or non-finite numbers. */
function findUnsafeJsonValue(value: any, depth: number = 0): string | null {
  if (depth > 32) return 'max_depth_exceeded';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? null : 'non_finite_number';
  }
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const err = findUnsafeJsonValue(item, depth + 1);
      if (err) return err;
    }
    return null;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_JSON_KEYS.has(key)) return `forbidden_key:${key}`;
    const err = findUnsafeJsonValue(value[key], depth + 1);
    if (err) return err;
  }
  return null;
}

/** Checks whether a value is a strict finite number (or finite numeric string; rejects booleans/null/empty/NaN). */
function isStrictFiniteNumber(v: any): boolean {
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'string' && v.trim() !== '') return Number.isFinite(Number(v));
  return false;
}

/**
 * Strictly validates a single `clanker-ui` block spec object for post-pass safety.
 * Rejects `secure`, prototype keys, malformed/skipped entries, non-finite numbers,
 * and broken math expressions.
 */
function validateUiBlockSpec(
  spec: any,
  { allowGroup = true, rawJson = '' }: { allowGroup?: boolean; rawJson?: string } = {},
): { ok: boolean; type?: string; error?: string } {
  if (rawJson && RE_FORBIDDEN_RAW_KEY.test(rawJson)) {
    return { ok: false, error: 'forbidden_prototype_key' };
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { ok: false, error: 'spec_not_object' };
  }
  const unsafe = findUnsafeJsonValue(spec);
  if (unsafe) return { ok: false, error: unsafe };

  const type = String(spec.type || '').trim().toLowerCase();
  if (type === 'secure') {
    return { ok: false, error: 'forbidden_secure_block' };
  }
  if (!ALLOWED_POSTPASS_TYPE_SET.has(type)) {
    return { ok: false, error: `unsupported_type:${type || 'none'}` };
  }
  if (type === 'group' && !allowGroup) {
    return { ok: false, error: 'nested_group_not_allowed' };
  }

  const prepared = prepareSpec(spec, { allowGroup });
  if (!prepared.ok) {
    return { ok: false, error: prepared.error || 'prepare_spec_failed' };
  }
  if (prepared.skipped > 0) {
    return { ok: false, error: `skipped_invalid_items:${(prepared.warnings || []).join(';')}` };
  }

  if (type === 'chart') {
    if (Array.isArray(spec.series) && spec.series.length > 0) {
      const labelLen = Array.isArray(spec.labels) ? spec.labels.length : 0;
      for (const s of spec.series) {
        if (!s || !Array.isArray(s.values) || s.values.length === 0) {
          return { ok: false, error: 'chart_empty_series' };
        }
        if (labelLen > 0 && s.values.length !== labelLen) {
          return { ok: false, error: 'chart_series_label_mismatch' };
        }
        for (const v of s.values) {
          if (!isStrictFiniteNumber(v)) return { ok: false, error: 'chart_non_finite_value' };
        }
      }
    } else if (Array.isArray(spec.data) && spec.data.length > 0) {
      for (const d of spec.data) {
        if (!d || typeof d !== 'object' || !isStrictFiniteNumber(d.value)) {
          return { ok: false, error: 'chart_invalid_data_row' };
        }
        if (!String(d.label ?? d.name ?? '').trim()) {
          return { ok: false, error: 'chart_missing_label' };
        }
      }
    } else {
      return { ok: false, error: 'chart_missing_data' };
    }
  }

  if (type === 'plot') {
    const norm = prepared.normalized;
    const vars: Record<string, number> = Object.create(null);
    for (const p of norm.params || []) {
      vars[p.name] = p.value;
    }
    for (const c of norm.compiled || []) {
      let finiteSamples = 0;
      for (let i = 0; i <= 4; i += 1) {
        const x = norm.xMin + (i / 4) * (norm.xMax - norm.xMin);
        const y = c.evalFn({ ...vars, x });
        if (Number.isFinite(y)) finiteSamples += 1;
      }
      if (finiteSamples === 0) {
        return { ok: false, error: 'plot_curve_evaluates_nan' };
      }
    }
  }

  if (type === 'calc') {
    const norm = prepared.normalized;
    const vars: Record<string, number> = Object.create(null);
    for (const inp of norm.inputs || []) {
      vars[inp.name] = inp.value;
    }
    for (const o of norm.outputs || []) {
      try {
        const fn = compileMath(o.expr);
        const val = fn(vars);
        if (!Number.isFinite(val)) return { ok: false, error: 'calc_output_not_finite' };
      } catch {
        return { ok: false, error: 'calc_invalid_expr' };
      }
    }
  }

  if (type === 'metric') {
    for (const item of spec.items || []) {
      if (!item || typeof item !== 'object' || !String(item.label || '').trim()) {
        return { ok: false, error: 'metric_missing_label' };
      }
      if (Array.isArray(item.sparkline) && item.sparkline.some((v: any) => !isStrictFiniteNumber(v))) {
        return { ok: false, error: 'metric_non_finite_sparkline' };
      }
    }
  }

  if (type === 'compare') {
    const colCount = prepared.normalized.cols.length;
    if (colCount < 2) return { ok: false, error: 'compare_needs_two_columns' };
    for (const row of prepared.normalized.rows) {
      if (!Array.isArray(row.values) || row.values.length !== colCount) {
        return { ok: false, error: 'compare_row_column_mismatch' };
      }
    }
  }

  if (type === 'map') {
    const rawPins = spec.pins || spec.points || spec.markers;
    if (!Array.isArray(rawPins) || rawPins.length === 0) {
      return { ok: false, error: 'map_missing_pins' };
    }
    for (const p of rawPins) {
      if (!p || typeof p !== 'object') return { ok: false, error: 'map_invalid_pin' };
      const lat = Number(p.lat);
      const lng = Number(p.lng ?? p.lon);
      if (!isStrictFiniteNumber(p.lat) || !isStrictFiniteNumber(p.lng ?? p.lon) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        return { ok: false, error: 'map_pin_out_of_range' };
      }
    }
  }

  if (type === 'group') {
    const rawChildren = Array.isArray(spec.items) ? spec.items : (Array.isArray(spec.blocks) ? spec.blocks : []);
    if (!rawChildren.length || rawChildren.length > 6) {
      return { ok: false, error: 'group_invalid_item_count' };
    }
    for (const child of rawChildren) {
      const childRes = validateUiBlockSpec(child, { allowGroup: false });
      if (!childRes.ok) {
        return { ok: false, error: `group_child_invalid:${childRes.error}` };
      }
    }
  }

  return { ok: true, type };
}

/** Extracts all fenced ```clanker-ui blocks from a Markdown string and strips them for prose checks. */
function extractClankerUiBlocks(markdown: string): { ok: boolean; blocks: Array<{ raw: string }>; proseWithoutBlocks: string; error?: string } {
  const lines = String(markdown || '').split(/\r?\n/);
  const blocks: Array<{ raw: string }> = [];
  const proseLines: string[] = [];

  let inUiBlock = false;
  let uiFenceLen = 0;
  let uiBuf: string[] = [];

  for (const line of lines) {
    if (!inUiBlock) {
      const open = /^ {0,3}(`{3,})\s*clanker-ui\s*$/i.exec(line);
      if (open) {
        inUiBlock = true;
        uiFenceLen = open[1].length;
        uiBuf = [];
        continue;
      }
      proseLines.push(line);
    } else {
      const close = /^ {0,3}(`{3,})\s*$/.exec(line);
      if (close && close[1].length >= uiFenceLen) {
        blocks.push({ raw: uiBuf.join('\n').trim() });
        inUiBlock = false;
        uiFenceLen = 0;
        uiBuf = [];
      } else {
        uiBuf.push(line);
      }
    }
  }

  if (inUiBlock) {
    return { ok: false, blocks: [], proseWithoutBlocks: '', error: 'unclosed_clanker_ui_fence' };
  }

  return { ok: true, blocks, proseWithoutBlocks: proseLines.join('\n') };
}

/** Extracts unique `https://`, `http://`, and `file://` URLs from text, stripping trailing punctuation. */
function extractUrls(text: string): string[] {
  const matches = String(text || '').match(RE_URL_LINK) || [];
  const seen = new Set<string>();
  for (const raw of matches) {
    const clean = raw.replace(/[.,;:!?)\]}'"*]+$/, '');
    if (clean) seen.add(clean);
  }
  return [...seen];
}

/**
 * Extracts normalized significant numeric values from text for factual preservation checks.
 * Ignores trivial single-digit list indices (1, 2, 3) unless paired with units/currency/decimals.
 */
function extractSignificantNumbers(text: string): Set<string> {
  const stripped = String(text || '').replace(RE_URL_LINK, ' ');
  const out = new Set<string>();
  const re = /(?:[$€£¥])?\b\d{1,3}(?:,\d{3})+(?:\.\d+)?|\b\d+\.\d+|\b\d{2,}\b|\b\d+(?=%|\s*(?:ms|s|k|m|b|gb|mb|kb)\b)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    const raw = m[0].replace(/^[$€£¥]/, '').replace(/,/g, '');
    const num = Number(raw);
    if (Number.isFinite(num)) {
      out.add(String(num));
    }
  }
  return out;
}

/** Extracts lowercase caveat keywords present in text. */
function extractCaveatMarkers(text: string): Set<string> {
  const out = new Set<string>();
  RE_CAVEAT_MARKERS.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = RE_CAVEAT_MARKERS.exec(String(text || ''))) !== null) {
    out.add(m[1].toLowerCase().replace(/[:.]$/, ''));
  }
  return out;
}

/**
 * Strictly validates a post-pass candidate reply against the original reply:
 * 1. Every fenced ```clanker-ui JSON block parses cleanly and passes strict schema,
 *    finite numeric, safe math AST, prototype-key, and no-`secure` checks.
 * 2. Every `https://`, `http://`, and `file://` link from `originalReply` is preserved verbatim.
 * 3. Significant numbers, caveat qualifications, and non-table prose are preserved.
 */
function validatePostPassOutput(
  originalReply: string,
  candidateReply: string,
): { ok: boolean; reason: string; blocks?: Array<{ type: string; spec: any }>; error?: string } {
  if (typeof originalReply !== 'string' || typeof candidateReply !== 'string' || !candidateReply.trim()) {
    return { ok: false, reason: 'empty_candidate', error: 'Candidate reply is empty.' };
  }

  const extracted = extractClankerUiBlocks(candidateReply);
  if (!extracted.ok) {
    return { ok: false, reason: extracted.error || 'invalid_fence', error: 'Malformed clanker-ui fence.' };
  }
  if (!extracted.blocks.length) {
    return { ok: false, reason: 'no_ui_blocks', error: 'Candidate reply contains no clanker-ui blocks.' };
  }
  if (extracted.blocks.length > MAX_POSTPASS_BLOCKS) {
    return { ok: false, reason: 'too_many_ui_blocks', error: `Exceeds max ${MAX_POSTPASS_BLOCKS} blocks.` };
  }

  const validatedBlocks: Array<{ type: string; spec: any }> = [];
  for (const block of extracted.blocks) {
    if (!block.raw) {
      return { ok: false, reason: 'empty_ui_block', error: 'Empty clanker-ui JSON block.' };
    }
    if (utf8ByteLength(block.raw) > MAX_JSON_BYTES) {
      return { ok: false, reason: 'block_too_large', error: 'Visual block exceeds 64 KiB limit.' };
    }
    if (RE_FORBIDDEN_RAW_KEY.test(block.raw)) {
      return { ok: false, reason: 'forbidden_prototype_key', error: 'Forbidden prototype key in JSON.' };
    }
    const parsed = parseSpec(block.raw);
    if (!parsed.ok) {
      return { ok: false, reason: 'invalid_block_json', error: parsed.error || 'Invalid JSON block.' };
    }
    const check = validateUiBlockSpec(parsed.spec, { allowGroup: true, rawJson: block.raw });
    if (!check.ok || !check.type) {
      return { ok: false, reason: check.error || 'invalid_block_schema', error: `Block failed strict schema validation: ${check.error}` };
    }
    validatedBlocks.push({ type: check.type, spec: parsed.spec });
  }

  // Fidelity check 1: every URL (https://, http://, file://) from originalReply must be preserved verbatim.
  const originalUrls = extractUrls(originalReply);
  for (const url of originalUrls) {
    if (!candidateReply.includes(url)) {
      return { ok: false, reason: 'dropped_url', error: `Missing original URL: ${url}` };
    }
  }

  // Fidelity check 2: significant numeric values from originalReply must be preserved.
  const origNums = extractSignificantNumbers(originalReply);
  if (origNums.size > 0) {
    const candNums = extractSignificantNumbers(candidateReply);
    let kept = 0;
    for (const num of origNums) {
      if (candNums.has(num)) kept += 1;
    }
    const minRatio = origNums.size <= 4 ? 1.0 : 0.85;
    if (kept / origNums.size < minRatio) {
      return { ok: false, reason: 'dropped_numbers', error: `Only ${kept}/${origNums.size} original numeric values preserved.` };
    }
  }

  // Fidelity check 3: prose outside visual blocks must not be empty or severely truncated,
  // and caveat/qualification signals from originalReply must survive.
  const prose = extracted.proseWithoutBlocks.trim();
  if (prose.length < 20) {
    return { ok: false, reason: 'missing_prose_takeaway', error: 'Candidate stripped explanatory prose.' };
  }

  const origNonTableProse = originalReply.replace(RE_MARKDOWN_TABLE, '').trim();
  if (origNonTableProse.length >= 120 && prose.length < Math.min(80, Math.floor(origNonTableProse.length * 0.25))) {
    return { ok: false, reason: 'truncated_prose', error: 'Candidate severely truncated original prose.' };
  }

  const origCaveats = extractCaveatMarkers(originalReply);
  if (origCaveats.size > 0) {
    const candCaveats = extractCaveatMarkers(prose);
    let keptCaveats = 0;
    for (const marker of origCaveats) {
      if (candCaveats.has(marker)) keptCaveats += 1;
    }
    if (keptCaveats === 0) {
      return { ok: false, reason: 'dropped_caveats', error: 'Candidate stripped caveat/qualification prose.' };
    }
  }

  return { ok: true, reason: 'valid', blocks: validatedBlocks };
}

/** Parses the raw response returned by the fast post-pass model. */
function parsePostPassResponse(raw: any): { ok: boolean; obj?: any; rawText?: string; error?: string } {
  if (raw === null || raw === undefined) return { ok: false, error: 'empty_response' };
  if (typeof raw === 'object') {
    if (typeof raw.content === 'string') return parsePostPassResponse(raw.content);
    if (typeof raw.text === 'string') return parsePostPassResponse(raw.text);
    if (typeof raw.enhance === 'boolean') return { ok: true, obj: raw, rawText: JSON.stringify(raw) };
    return { ok: false, error: 'unrecognized_object_response' };
  }
  if (typeof raw !== 'string') return { ok: false, error: 'non_string_response' };
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  if (!cleaned) return { ok: false, error: 'empty_response' };
  if (RE_FORBIDDEN_RAW_KEY.test(cleaned)) return { ok: false, error: 'forbidden_prototype_key' };
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return { ok: false, error: 'malformed_json' };
  const slice = cleaned.slice(start, end + 1);
  try {
    const obj = JSON.parse(slice);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return { ok: false, error: 'response_not_object' };
    }
    return { ok: true, obj, rawText: slice };
  } catch {
    return { ok: false, error: 'malformed_json' };
  }
}

/** Runs a promise-returning function under a hard timeout with abort propagation. */
async function withTimeout<T>(
  fn: (signal: AbortSignal) => T | Promise<T>,
  timeoutMs: number,
  externalSignal: AbortSignal | null,
): Promise<T> {
  const controller = new AbortController();
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
  const combinedSignal = externalSignal && typeof AbortSignal?.any === 'function'
    ? AbortSignal.any([externalSignal, controller.signal])
    : controller.signal;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = Object.assign(new Error('Visual UI post-pass timed out'), { code: 'POSTPASS_TIMEOUT' });
      controller.abort(err);
      reject(err);
    }, ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => fn(combinedSignal)),
      timeoutPromise,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type PostPassCompleter = (payload: {
  model: string;
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  max_tokens: number;
  temperature: number;
  timeout_ms: number;
  signal: AbortSignal;
}) => any;

/**
 * Executes the opt-in visual UI post-processing pass on a completed reply.
 * Strictly no-op when `enabled !== true`. Never throws; always falls back verbatim to `reply`.
 */
async function runVisualPostPass({
  prompt = '',
  reply = '',
  enabled = false,
  model = DEFAULT_POSTPASS_MODEL,
  complete = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal = null,
  interrupted = false,
  error = false,
  compact = false,
}: {
  prompt?: string;
  reply?: string;
  enabled?: boolean;
  model?: string;
  complete?: PostPassCompleter | null;
  timeoutMs?: number;
  signal?: AbortSignal | null;
  interrupted?: boolean;
  error?: boolean;
  compact?: boolean;
} = {}): Promise<{ applied: boolean; text: string; reason: string; latencyMs: number; blockTypes: string[] }> {
  const startedAt = performance.now();
  const originalReply = typeof reply === 'string' ? reply : '';
  const done = (applied: boolean, text: string, reason: string, blockTypes: string[] = []) => ({
    applied,
    text,
    reason,
    latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
    blockTypes,
  });

  if (enabled !== true) {
    return done(false, originalReply, 'disabled');
  }

  const gate = shouldRunVisualPostPass(prompt, originalReply, { interrupted, error, compact });
  if (!gate.run) {
    return done(false, originalReply, gate.reason);
  }

  if (typeof complete !== 'function') {
    return done(false, originalReply, 'no_completer');
  }
  if (signal?.aborted) {
    return done(false, originalReply, 'aborted');
  }

  const { messages } = buildPostPassPrompt(prompt, originalReply, { suggestedType: gate.suggestedType });
  const chosenModel = typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_POSTPASS_MODEL;

  let rawResponse: any;
  try {
    rawResponse = await withTimeout(
      (combinedSignal) => complete({
        model: chosenModel,
        messages,
        max_tokens: 1400,
        temperature: 0.1,
        timeout_ms: timeoutMs,
        signal: combinedSignal,
      }),
      timeoutMs,
      signal,
    );
  } catch (err: any) {
    const isTimeout = Boolean(err && (err.code === 'POSTPASS_TIMEOUT' || /timed?\s*out|abort/i.test(String(err.message || ''))));
    return done(false, originalReply, isTimeout ? 'timeout' : 'completion_error');
  }

  const parsed = parsePostPassResponse(rawResponse);
  if (!parsed.ok || !parsed.obj) {
    return done(false, originalReply, parsed.error || 'malformed_json');
  }

  const payload = parsed.obj;
  if (payload.enhance === false) {
    return done(false, originalReply, 'model_declined');
  }
  if (payload.enhance !== true) {
    return done(false, originalReply, 'invalid_response_shape');
  }

  let candidateReply = '';
  if (Array.isArray(payload.blocks) && payload.blocks.length > 0) {
    if (payload.blocks.length > MAX_POSTPASS_BLOCKS) {
      return done(false, originalReply, 'too_many_ui_blocks');
    }
    const fenced = payload.blocks.map((block: any) => `\`\`\`clanker-ui\n${JSON.stringify(block, null, 2)}\n\`\`\``).join('\n\n');
    candidateReply = payload.position === 'prepend'
      ? `${fenced}\n\n${originalReply}`
      : `${originalReply}\n\n${fenced}`;
  } else if (typeof payload.markdown === 'string' && payload.markdown.trim()) {
    candidateReply = payload.markdown.trim();
  } else {
    return done(false, originalReply, 'empty_enhancement');
  }

  const validation = validatePostPassOutput(originalReply, candidateReply);
  if (!validation.ok) {
    return done(false, originalReply, `validation_failed:${validation.reason}`);
  }

  return done(
    true,
    candidateReply,
    'enhanced',
    (validation.blocks || []).map((b) => b.type),
  );
}

const RE_HAS_URL = /\b(?:https?:\/\/|file:\/\/\/)/i;
const RE_GEO_CONTEXT = /\b(?:map|route|stops?|coordinates?|wgs84|gps|lat(?:itude)?|lng|lon(?:gitude)?|km|miles|distance|location|city|cities|campus|airport|hotel|station|karte|strecke|koordinaten|standort|entfernung)\b/i;
const RE_ROUTE_CONTEXT = /\b(?:route|itinerary|trip|stops?|driving|walking|cycling|flight|strecke|etappe|zwischenstopp)\b/i;
const RE_BAD_CELL_VALUE = /^(?:nan|[+-]?infinity|undefined|null)$/i;
const RE_HTML_TAG = /<\/?(?:script|iframe|object|embed|style|svg)\b/i;
const RE_CODE_LINE_PREFIX = /^(?:const|let|var|function|class|import|export|return|if|for|while|switch|def|fn|pub|struct|enum)\s+/i;

interface DeterministicLiftToolSignals {
  hasBenchmarkDelta?: boolean;
  hasNumericTable?: boolean;
  hasCoords?: boolean;
}

interface DeterministicLiftOptions {
  toolSignals?: DeterministicLiftToolSignals;
  interrupted?: boolean;
  error?: boolean;
  compact?: boolean;
}

interface DeterministicLiftResult {
  applied: boolean;
  text: string;
  reason: string;
  blockTypes: string[];
  tier: 'deterministic';
  latencyMs: number;
}

function stripInlineMd(raw: string): string {
  return String(raw || '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Computes a per-line boolean mask indicating which lines are outside fenced code blocks. */
function computeOutsideFenceMask(lines: string[]): boolean[] {
  const mask = new Array<boolean>(lines.length).fill(true);
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inFence) {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (open) {
        inFence = true;
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        mask[i] = false;
      }
    } else {
      mask[i] = false;
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
    }
  }
  return mask;
}

function inferLiftTitle(lines: string[], beforeLine: number, fallback: string): string {
  let checked = 0;
  for (let i = beforeLine - 1; i >= 0 && checked < 3; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    checked += 1;
    const heading = /^#{1,4}\s+(.+)$/.exec(line);
    if (heading) {
      const clean = stripInlineMd(heading[1]).replace(/:\s*$/, '').trim();
      if (clean && clean.length <= 64 && !RE_HAS_URL.test(clean)) return clean;
    }
    if (line.endsWith(':') && line.length <= 68 && !RE_HAS_URL.test(line)) {
      const clean = stripInlineMd(line.slice(0, -1)).trim();
      if (clean && clean.length >= 4 && clean.length <= 64) return clean;
    }
    break;
  }
  return fallback.slice(0, 64);
}

function splitMarkdownTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return null;
  let body = trimmed;
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1);
  const rawCells = body.split(/(?<!\\)\|/);
  if (rawCells.length < 2) return null;
  return rawCells.map((c) => c.replace(/\\\|/g, '|').trim());
}

function isMarkdownTableSeparator(cells: string[]): boolean {
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c.trim()));
}

function parsePureNumericCell(raw: string): { value: number; prefix: string; unit: string } | null {
  const cleaned = stripInlineMd(raw);
  if (!cleaned || RE_BAD_CELL_VALUE.test(cleaned)) return null;
  const m = /^([$€£¥])?\s*([+-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(%|ms|s|k|K|M|B|KB|MB|GB|TB|req\/s|ops\/s|tok\/s|MB\/s|USD|EUR|€|\$|x|×|km|m|px|pts|pp)?$/.exec(cleaned);
  if (!m) return null;
  const numStr = m[2].replace(/−/g, '-').replace(/,/g, '');
  const value = Number(numStr);
  if (!Number.isFinite(value)) return null;
  let prefix = m[1] || '';
  let unit = m[3] || '';
  if (!prefix && (unit === '$' || unit === '€')) {
    prefix = unit;
    unit = '';
  }
  return { value, prefix, unit };
}

function normalizeCompareCell(raw: string): string | boolean {
  const cleaned = stripInlineMd(raw);
  if (!cleaned) return '—';
  const low = cleaned.toLowerCase();
  if (low === 'yes' || low === 'true' || cleaned === '✓' || cleaned === '✅') return true;
  if (low === 'no' || low === 'false' || cleaned === '✗' || cleaned === '❌') return false;
  return cleaned;
}

function hasUnsafeCellContent(raw: string): boolean {
  const cleaned = stripInlineMd(raw);
  if (RE_BAD_CELL_VALUE.test(cleaned)) return true;
  if (RE_HTML_TAG.test(raw)) return true;
  if (FORBIDDEN_JSON_KEYS.has(cleaned)) return true;
  return false;
}

/**
 * Extractor (a): Lifts a clean Markdown table outside code fences to:
 * - `chart` (`bar`/`hbar`) when strictly 2 columns and column 2 is purely numeric (consistent unit), or
 * - `compare` when >= 3 columns and >= 2 data rows.
 */
function extractMarkdownTableCandidate(
  lines: string[],
  outsideFence: boolean[],
): { spec: Record<string, any>; startLine: number; endLine: number; kind: 'compare' | 'chart'; rawTable: string } | null {
  for (let i = 0; i < lines.length - 2; i++) {
    if (!outsideFence[i] || !outsideFence[i + 1]) continue;
    const header = splitMarkdownTableRow(lines[i]);
    if (!header || header.length < 2 || header.length > 9) continue;
    const sep = splitMarkdownTableRow(lines[i + 1]);
    if (!sep || sep.length !== header.length || !isMarkdownTableSeparator(sep)) continue;

    // Collect contiguous table rows until blank line, non-table line, or code fence.
    let endLine = i + 1;
    const rawRows: string[][] = [];
    let malformed = false;

    for (let j = i + 2; j < lines.length; j++) {
      if (!outsideFence[j]) break;
      const line = lines[j].trim();
      if (!line || !line.includes('|')) break;
      const row = splitMarkdownTableRow(lines[j]);
      if (!row || row.length !== header.length) {
        malformed = true;
        break;
      }
      rawRows.push(row);
      endLine = j;
    }

    if (malformed) {
      i = endLine;
      continue;
    }
    if (rawRows.length < 2 || rawRows.length > 25) {
      i = endLine;
      continue;
    }

    const cleanHeaders = header.map(stripInlineMd);
    // A blank corner above row names is common in comparison matrices. Keep option headers mandatory.
    if (header.length >= 3 && !header[0]) cleanHeaders[0] = 'Criteria';
    if (cleanHeaders.some((h) => !h || hasUnsafeCellContent(h))) {
      i = endLine;
      continue;
    }
    if (rawRows.some((r) => !stripInlineMd(r[0]) || r.some((cell) => hasUnsafeCellContent(cell)))) {
      i = endLine;
      continue;
    }

    const rawTable = lines.slice(i, endLine + 1).join('\n');

    // Case a1: Strictly 2 columns where column 2 is purely numeric -> chart (bar/hbar).
    if (header.length === 2) {
      if (rawRows.length > 20) {
        i = endLine;
        continue;
      }
      const parsedNums: Array<{ label: string; value: number; prefix: string; unit: string }> = [];
      let allNumeric = true;
      for (const row of rawRows) {
        const parsed = parsePureNumericCell(row[1]);
        if (!parsed) {
          allNumeric = false;
          break;
        }
        parsedNums.push({
          label: stripInlineMd(row[0]).slice(0, 48),
          value: parsed.value,
          prefix: parsed.prefix,
          unit: parsed.unit,
        });
      }
      if (!allNumeric) {
        i = endLine;
        continue;
      }
      const nonEmptyPrefixes = new Set(parsedNums.map((r) => r.prefix).filter(Boolean));
      const nonEmptyUnits = new Set(parsedNums.map((r) => r.unit).filter(Boolean));
      if (nonEmptyPrefixes.size > 1 || nonEmptyUnits.size > 1) {
        i = endLine;
        continue;
      }
      const prefix = [...nonEmptyPrefixes][0] || '';
      const unit = [...nonEmptyUnits][0] || '';
      const maxLabelLen = parsedNums.reduce((m, r) => Math.max(m, r.label.length), 0);
      const variant = parsedNums.length > 5 || maxLabelLen > 14 ? 'hbar' : 'bar';
      const title = inferLiftTitle(lines, i, `${cleanHeaders[0]} — ${cleanHeaders[1]}`);
      return {
        spec: {
          type: 'chart',
          variant,
          title,
          ...(prefix ? { prefix } : {}),
          ...(unit ? { unit } : {}),
          data: parsedNums.map((r) => ({ label: r.label, value: r.value })),
        },
        startLine: i,
        endLine,
        kind: 'chart',
        rawTable,
      };
    }

    // Case a2: >= 3 columns -> compare block.
    const columns = cleanHeaders.slice(1).map((label) => ({ label: label.slice(0, 48) }));
    const rows = rawRows.map((row) => ({
      feature: stripInlineMd(row[0]).slice(0, 80),
      values: row.slice(1).map(normalizeCompareCell),
    }));
    const title = inferLiftTitle(lines, i, `${cleanHeaders[0]} Comparison`);
    return {
      spec: {
        type: 'compare',
        title,
        featureLabel: cleanHeaders[0],
        columns,
        rows,
      },
      startLine: i,
      endLine,
      kind: 'compare',
      rawTable,
    };
  }
  return null;
}

/**
 * Extractor (b): Lifts >= 3 structured KPI delta lines (label + value + +/-% delta)
 * outside code fences into a `metric` block.
 */
function extractKpiDeltaCandidate(
  lines: string[],
  outsideFence: boolean[],
): { spec: Record<string, any>; firstLine: number } | null {
  const reKpiLine = /^\s*(?:(?:[-*•]|\d+[.)])\s+)?([^:\r\n–—|]{2,56}?)\s*(?::|\s+[–—-]\s+)\s*([$€£¥~≈+-]?\d[\d.,]*(?:\s*(?:%|ms|s|k|K|M|B|KB|MB|GB|TB|req\/s|ops\/s|tok\/s|MB\/s|USD|EUR|€|\$|x|×|pts|pp))?)\s*(?:\(\s*([+-−]\d+(?:\.\d+)?%(?:\s+[A-Za-z]{2,10})?)\s*\)|,\s*([+-−]\d+(?:\.\d+)?%(?:\s+[A-Za-z]{2,10})?))\s*\.?\s*$/;

  const items: Array<{ label: string; value: string; delta: string; trend: 'up' | 'down' | 'flat' }> = [];
  let firstLine = -1;

  for (let i = 0; i < lines.length; i++) {
    if (!outsideFence[i]) continue;
    const rawLine = lines[i];
    if (RE_HAS_URL.test(rawLine)) continue;
    const m = reKpiLine.exec(rawLine);
    if (!m) continue;

    const label = stripInlineMd(m[1]);
    const value = stripInlineMd(m[2]);
    const rawDelta = (m[3] || m[4] || '').replace(/−/g, '-').trim();
    if (!label || label.length < 2 || RE_CODE_LINE_PREFIX.test(label) || FORBIDDEN_JSON_KEYS.has(label)) continue;
    if (!value || !rawDelta) continue;

    const deltaNum = Number(rawDelta.replace(/%.*$/, ''));
    if (!Number.isFinite(deltaNum)) continue;
    const trend: 'up' | 'down' | 'flat' = deltaNum > 0 ? 'up' : deltaNum < 0 ? 'down' : 'flat';

    if (firstLine === -1) firstLine = i;
    items.push({ label: label.slice(0, 48), value: value.slice(0, 32), delta: rawDelta.slice(0, 24), trend });
    if (items.length >= 12) break;
  }

  if (items.length < 3) return null;
  const title = inferLiftTitle(lines, firstLine, 'Key Metrics');
  return {
    spec: {
      type: 'metric',
      title,
      items,
    },
    firstLine,
  };
}

function cleanPinLabel(raw: string): string {
  let label = stripInlineMd(raw);
  const dotIdx = label.lastIndexOf('. ');
  if (dotIdx !== -1) label = label.slice(dotIdx + 2);
  label = label
    .replace(/^(?:[-*•]|\d+[.)])\s+/, '')
    .replace(/^(?:and|or|und|oder|to|from|at|near|via|then)\s+/i, '')
    .replace(/[:–—-]+\s*$/, '')
    .trim();
  if (label.length < 2 || label.length > 60) return '';
  if (!/[A-Za-zÀ-ÖØ-öø-ÿ]{2}/.test(label)) return '';
  if (RE_HAS_URL.test(label) || FORBIDDEN_JSON_KEYS.has(label)) return '';
  if (/^(?:coordinates?|lat(?:itude)?|lng|lon(?:gitude)?|point|pin)$/i.test(label)) return '';
  return label;
}

/**
 * Extractor (c): Lifts >= 2 explicit labeled geographic coordinates outside code fences
 * into a `map` block.
 */
function extractGeoCoordsCandidate(
  prompt: string,
  lines: string[],
  outsideFence: boolean[],
  hasCoordsSignal: boolean,
): { spec: Record<string, any> } | null {
  const outsideText = lines.filter((_, idx) => outsideFence[idx]).join('\n');
  const pins: Array<{ label: string; lat: number; lng: number }> = [];
  const seen = new Set<string>();

  const addPin = (rawLabel: string, lat: number, lng: number) => {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return;
    if (Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6) return;
    const label = cleanPinLabel(rawLabel);
    if (!label) return;
    const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
    if (seen.has(key)) return;
    seen.add(key);
    pins.push({ label, lat, lng });
  };

  // Pattern 1: Explicit lat/lng or lat/lon labeled lines.
  const reLatLng = /^[ \t]*(?:[-*•]|\d+[.)])?[ \t]*([^:\n(]{2,56}?)[ \t]*(?::|[–—-]|\()[ \t]*lat(?:itude)?[ \t]*[:=]?[ \t]*(-?\d{1,2}\.\d+)[ \t]*[,; \t]+(?:lng|lon(?:gitude)?)[ \t]*[:=]?[ \t]*(-?\d{1,3}\.\d+)[ \t]*\)?/gim;
  let m: RegExpExecArray | null;
  while ((m = reLatLng.exec(outsideText)) !== null && pins.length < 40) {
    addPin(m[1], Number(m[2]), Number(m[3]));
  }

  // Pattern 2: Hemisphere degree notation (e.g. "Munich: 48.1371° N, 11.5754° E").
  const reHemi = /(?:^|[\n,;])[ \t]*(?:[-*•]|\d+[.)])?[ \t]*([^:\n(,;]{2,56}?)[ \t]*(?::|[–—-]|\()[ \t]*(\d{1,2}\.\d+)[ \t]*°?[ \t]*([NS])[ \t]*[,; \t]+(\d{1,3}\.\d+)[ \t]*°?[ \t]*([EW])[ \t]*\)?/gim;
  while ((m = reHemi.exec(outsideText)) !== null && pins.length < 40) {
    const lat = Number(m[2]) * (m[3].toUpperCase() === 'S' ? -1 : 1);
    const lng = Number(m[4]) * (m[5].toUpperCase() === 'W' ? -1 : 1);
    addPin(m[1], lat, lng);
  }

  // Pattern 3: Labeled decimal pairs (requires geo context or toolSignals.hasCoords to avoid non-geo pairs).
  const hasGeoCtx = hasCoordsSignal || RE_GEO_CONTEXT.test(outsideText) || RE_GEO_CONTEXT.test(prompt);
  if (hasGeoCtx && pins.length < 2) {
    const reParenPair = /([^:\n,;()]{2,56}?)[ \t]*\([ \t]*(-?\d{1,2}\.\d{3,})[ \t]*,[ \t]*(-?\d{1,3}\.\d{3,})[ \t]*\)/g;
    while ((m = reParenPair.exec(outsideText)) !== null && pins.length < 40) {
      addPin(m[1], Number(m[2]), Number(m[3]));
    }
    const reBulletPair = /^[ \t]*(?:[-*•]|\d+[.)])[ \t]*([^:\n(]{2,56}?)[ \t]*(?::|[–—-])[ \t]*(-?\d{1,2}\.\d{2,})[ \t]*,[ \t]*(-?\d{1,3}\.\d{2,})(?=\s|$|[^0-9.])/gm;
    while ((m = reBulletPair.exec(outsideText)) !== null && pins.length < 40) {
      addPin(m[1], Number(m[2]), Number(m[3]));
    }
  }

  if (pins.length < 2) return null;
  const route = RE_ROUTE_CONTEXT.test(outsideText) || RE_ROUTE_CONTEXT.test(prompt);
  return {
    spec: {
      type: 'map',
      title: route ? 'Route Map' : 'Locations Map',
      route,
      pins,
    },
  };
}

/**
 * Tier-0 deterministic, zero-LLM visual lifter (<2ms locally, 0 tokens, offline-safe).
 *
 * Deterministically lifts unmistakable high-signal structures from `reply` without
 * dropping prose, URLs, numbers, or caveats, and strictly validates every output
 * through `validateUiBlockSpec` + `validatePostPassOutput` before returning.
 */
function liftDeterministicVisual(
  prompt: string,
  reply: string,
  opts: DeterministicLiftOptions = {},
): DeterministicLiftResult {
  const startedAt = performance.now();
  const originalReply = typeof reply === 'string' ? reply : '';
  const done = (applied: boolean, text: string, reason: string, blockTypes: string[] = []): DeterministicLiftResult => ({
    applied,
    text,
    reason,
    blockTypes,
    tier: 'deterministic',
    latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
  });

  if (opts?.interrupted || opts?.error || opts?.compact) {
    return done(false, originalReply, 'interrupted_or_error');
  }
  const trimmedReply = originalReply.trim();
  if (trimmedReply.length < 50) {
    return done(false, originalReply, 'too_short');
  }
  if (originalReply.length > MAX_REPLY_CHARS) {
    return done(false, originalReply, 'too_long');
  }
  if (RE_PROVIDER_ERROR.test(trimmedReply)) {
    return done(false, originalReply, 'provider_error');
  }
  if (RE_CLANKER_UI_FENCE.test(trimmedReply)) {
    return done(false, originalReply, 'already_visual');
  }

  const code = analyzeCodeDensity(trimmedReply);
  if (code.isDiff || code.fencedRatio >= 0.45) {
    return done(false, originalReply, 'code_or_diff_heavy');
  }

  const promptText = typeof prompt === 'string' ? prompt : '';
  const uiIntent = promptText.trim()
    ? detectUiIntent(promptText)
    : { matched: false, ambiguous: false, blockType: null, reason: 'empty' };
  if (uiIntent.reason === 'requested_format') return done(false, originalReply, uiIntent.reason);
  if (CODE_GUARDRAIL_REASONS.has(uiIntent.reason) && code.hasCodeFence) {
    return done(false, originalReply, 'code_task');
  }

  const lines = originalReply.split(/\r?\n/);
  const outsideFence = computeOutsideFenceMask(lines);

  const finalizeAppend = (spec: Record<string, any>, liftReason: string): DeterministicLiftResult | null => {
    const specCheck = validateUiBlockSpec(spec, { allowGroup: false });
    if (!specCheck.ok) return null;
    const fenced = `\`\`\`clanker-ui\n${JSON.stringify(spec, null, 2)}\n\`\`\``;
    const candidate = `${originalReply}\n\n${fenced}`;
    const validation = validatePostPassOutput(originalReply, candidate);
    if (!validation.ok) return null;
    return done(true, candidate, liftReason, (validation.blocks || []).map((b) => b.type));
  };

  // (a) Clean Markdown table -> compare (>=3 cols) or chart (2 cols, purely numeric col 2).
  const tableHit = extractMarkdownTableCandidate(lines, outsideFence);
  if (tableHit) {
    const specCheck = validateUiBlockSpec(tableHit.spec, { allowGroup: false });
    if (specCheck.ok) {
      const fenced = `\`\`\`clanker-ui\n${JSON.stringify(tableHit.spec, null, 2)}\n\`\`\``;
      const before = lines.slice(0, tableHit.startLine).join('\n');
      const after = lines.slice(tableHit.endLine + 1).join('\n');
      const surroundingProse = `${before}\n${after}`.trim();
      const tableHasProtectedProse = extractUrls(tableHit.rawTable).length > 0
        || extractCaveatMarkers(tableHit.rawTable).size > 0;

      // Replace only a clean table when surrounding prose is substantial and no URLs/caveats live inside the table.
      if (!tableHasProtectedProse && surroundingProse.length >= 30) {
        const replaced = [before.trimEnd(), fenced, after.trimStart()].filter(Boolean).join('\n\n');
        const checkReplaced = validatePostPassOutput(originalReply, replaced);
        if (checkReplaced.ok) {
          return done(true, replaced, `lifted_table_${tableHit.kind}`, (checkReplaced.blocks || []).map((b) => b.type));
        }
      }

      // Safe fallback: append visual block while keeping the original reply 100% verbatim.
      const appended = finalizeAppend(tableHit.spec, `lifted_table_${tableHit.kind}`);
      if (appended) return appended;
    }
  }

  // (b) Structured KPI delta list (>=3 lines with label + value + +/-% delta) -> metric block.
  const kpiHit = extractKpiDeltaCandidate(lines, outsideFence);
  if (kpiHit) {
    const lifted = finalizeAppend(kpiHit.spec, 'lifted_kpi_metric');
    if (lifted) return lifted;
  }

  // (c) Structured geo coordinates (>=2 explicit labeled lat/lng points) -> map block.
  const geoHit = extractGeoCoordsCandidate(promptText, lines, outsideFence, Boolean(opts?.toolSignals?.hasCoords));
  if (geoHit) {
    const lifted = finalizeAppend(geoHit.spec, 'lifted_geo_map');
    if (lifted) return lifted;
  }

  return done(false, originalReply, 'no_deterministic_structure');
}

module.exports = {
  DEFAULT_POSTPASS_MODEL,
  DEFAULT_TIMEOUT_MS,
  MIN_REPLY_CHARS,
  MAX_REPLY_CHARS,
  MAX_POSTPASS_BLOCKS,
  ALLOWED_POSTPASS_TYPES,
  POSTPASS_SYSTEM_PROMPT,
  shouldRunVisualPostPass,
  buildPostPassPrompt,
  validateUiBlockSpec,
  extractClankerUiBlocks,
  validatePostPassOutput,
  liftDeterministicVisual,
  runVisualPostPass,
};
