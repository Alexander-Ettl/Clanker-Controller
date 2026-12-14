// @ts-check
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

const { detectUiIntent } = require('./ui-intent.js');
const {
  MAX_JSON_BYTES,
  utf8ByteLength,
  compileMath,
  parseSpec,
  prepareSpec,
} = require('../media/clanker-ui-blocks.js');

const DEFAULT_POSTPASS_MODEL = 'openai/gpt-oss-120b';
const DEFAULT_TIMEOUT_MS = 8000;
const MIN_REPLY_CHARS = 120;
const MAX_REPLY_CHARS = 16000;
const MAX_POSTPASS_BLOCKS = 4;

/** Allowed visual block types for post-pass (`secure` is explicitly forbidden). */
const ALLOWED_POSTPASS_TYPES = Object.freeze(['chart', 'plot', 'calc', 'metric', 'compare', 'map', 'group']);
const ALLOWED_POSTPASS_TYPE_SET = new Set(ALLOWED_POSTPASS_TYPES);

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
  'map: {"type":"map","title":"...","route":true,"pins":[{"label":"...","lat":48.137,"lng":11.575}]}',
  'group: {"type":"group","layout":"stack|grid|tabs","title":"...","items":[<1-6 non-group/non-secure blocks>]}',
  'Never invent numbers or coordinates not present in the reply.',
].join('\n');

/**
 * Counts characters inside fenced code blocks and checks for unified diff patterns.
 * Carefully distinguishes Markdown bullet lists (`- item`) from real unified diffs.
 * @param {string} text
 */
function analyzeCodeDensity(text) {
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

/**
 * Fast (<1ms) trigger gate deciding whether an opt-in visual UI post-pass should run.
 *
 * @param {string} prompt
 * @param {string} reply
 * @param {{ interrupted?: boolean, error?: boolean, compact?: boolean }} [opts]
 * @returns {{ run: boolean, reason: string, suggestedType: string | null }}
 */
function shouldRunVisualPostPass(prompt, reply, { interrupted = false, error = false, compact = false } = {}) {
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

/**
 * Builds the compact chat-completion messages for the visual UI post-pass.
 *
 * @param {string} prompt
 * @param {string} reply
 * @param {{ suggestedType?: string | null }} [opts]
 * @returns {{ messages: Array<{ role: 'system'|'user', content: string }> }}
 */
function buildPostPassPrompt(prompt, reply, { suggestedType = null } = {}) {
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

/**
 * Recursively checks a parsed JSON structure for forbidden prototype keys or non-finite numbers.
 * @param {any} value
 * @param {number} [depth]
 * @returns {string | null}
 */
function findUnsafeJsonValue(value, depth = 0) {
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

/**
 * Checks whether a value is a strict finite number (or finite numeric string; rejects booleans/null/empty/NaN).
 * @param {any} v
 * @returns {boolean}
 */
function isStrictFiniteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'string' && v.trim() !== '') return Number.isFinite(Number(v));
  return false;
}

/**
 * Strictly validates a single `clanker-ui` block spec object for post-pass safety.
 * Rejects `secure`, prototype keys, malformed/skipped entries, non-finite numbers,
 * and broken math expressions.
 *
 * @param {any} spec
 * @param {{ allowGroup?: boolean, rawJson?: string }} [opts]
 * @returns {{ ok: boolean, type?: string, error?: string }}
 */
function validateUiBlockSpec(spec, { allowGroup = true, rawJson = '' } = {}) {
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
    /** @type {Record<string, number>} */
    const vars = Object.create(null);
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
    /** @type {Record<string, number>} */
    const vars = Object.create(null);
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
      if (Array.isArray(item.sparkline) && item.sparkline.some((/** @type {any} */ v) => !isStrictFiniteNumber(v))) {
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

/**
 * Extracts all fenced ```clanker-ui blocks from a Markdown string and strips them for prose checks.
 *
 * @param {string} markdown
 * @returns {{ ok: boolean, blocks: Array<{ raw: string }>, proseWithoutBlocks: string, error?: string }}
 */
function extractClankerUiBlocks(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  /** @type {Array<{ raw: string }>} */
  const blocks = [];
  /** @type {string[]} */
  const proseLines = [];

  let inUiBlock = false;
  let uiFenceLen = 0;
  /** @type {string[]} */
  let uiBuf = [];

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

/**
 * Extracts unique `https://`, `http://`, and `file://` URLs from text, stripping trailing punctuation.
 * @param {string} text
 * @returns {string[]}
 */
function extractUrls(text) {
  const matches = String(text || '').match(RE_URL_LINK) || [];
  const seen = new Set();
  for (const raw of matches) {
    const clean = raw.replace(/[.,;:!?)\]}'"*]+$/, '');
    if (clean) seen.add(clean);
  }
  return [...seen];
}

/**
 * Extracts normalized significant numeric values from text for factual preservation checks.
 * Ignores trivial single-digit list indices (1, 2, 3) unless paired with units/currency/decimals.
 * @param {string} text
 * @returns {Set<string>}
 */
function extractSignificantNumbers(text) {
  const stripped = String(text || '').replace(RE_URL_LINK, ' ');
  const out = new Set();
  const re = /(?:[$€£¥])?\b\d{1,3}(?:,\d{3})+(?:\.\d+)?|\b\d+\.\d+|\b\d{2,}\b|\b\d+(?=%|\s*(?:ms|s|k|m|b|gb|mb|kb)\b)/gi;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    const raw = m[0].replace(/^[$€£¥]/, '').replace(/,/g, '');
    const num = Number(raw);
    if (Number.isFinite(num)) {
      out.add(String(num));
    }
  }
  return out;
}

/**
 * Extracts lowercase caveat keywords present in text.
 * @param {string} text
 * @returns {Set<string>}
 */
function extractCaveatMarkers(text) {
  const out = new Set();
  RE_CAVEAT_MARKERS.lastIndex = 0;
  let m;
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
 *
 * @param {string} originalReply
 * @param {string} candidateReply
 * @returns {{ ok: boolean, reason: string, blocks?: Array<{ type: string, spec: any }>, error?: string }}
 */
function validatePostPassOutput(originalReply, candidateReply) {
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

  /** @type {Array<{ type: string, spec: any }>} */
  const validatedBlocks = [];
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

/**
 * Parses the raw response returned by the fast post-pass model.
 * @param {any} raw
 * @returns {{ ok: boolean, obj?: any, rawText?: string, error?: string }}
 */
function parsePostPassResponse(raw) {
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

/**
 * Runs a promise-returning function under a hard timeout with abort propagation.
 * @template T
 * @param {(signal: AbortSignal) => T | Promise<T>} fn
 * @param {number} timeoutMs
 * @param {AbortSignal | null} externalSignal
 * @returns {Promise<T>}
 */
async function withTimeout(fn, timeoutMs, externalSignal) {
  const controller = new AbortController();
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
  const combinedSignal = externalSignal && typeof AbortSignal?.any === 'function'
    ? AbortSignal.any([externalSignal, controller.signal])
    : controller.signal;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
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

/**
 * Executes the opt-in visual UI post-processing pass on a completed reply.
 * Strictly no-op when `enabled !== true`. Never throws; always falls back verbatim to `reply`.
 *
 * @param {object} [opts]
 * @param {string} [opts.prompt]
 * @param {string} [opts.reply]
 * @param {boolean} [opts.enabled]
 * @param {string} [opts.model]
 * @param {((payload: { model: string, messages: Array<{ role: 'system'|'user', content: string }>, max_tokens: number, temperature: number, timeout_ms: number, signal: AbortSignal }) => any) | null} [opts.complete]
 * @param {number} [opts.timeoutMs]
 * @param {AbortSignal | null} [opts.signal]
 * @param {boolean} [opts.interrupted]
 * @param {boolean} [opts.error]
 * @param {boolean} [opts.compact]
 * @returns {Promise<{ applied: boolean, text: string, reason: string, latencyMs: number, blockTypes: string[] }>}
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
} = {}) {
  const startedAt = performance.now();
  const originalReply = typeof reply === 'string' ? reply : '';
  /**
   * @param {boolean} applied
   * @param {string} text
   * @param {string} reason
   * @param {string[]} [blockTypes]
   */
  const done = (applied, text, reason, blockTypes = []) => ({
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

  let rawResponse;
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
  } catch (err) {
    const isTimeout = Boolean(err && (/** @type {any} */ (err).code === 'POSTPASS_TIMEOUT' || /timed?\s*out|abort/i.test(String(/** @type {any} */ (err).message || ''))));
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
    const fenced = payload.blocks.map((/** @type {any} */ block) => `\`\`\`clanker-ui\n${JSON.stringify(block, null, 2)}\n\`\`\``).join('\n\n');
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
  runVisualPostPass,
};
