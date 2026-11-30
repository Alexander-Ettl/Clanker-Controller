'use strict';

// Objective third-party benchmark data for the Auto model router (routing.js, auto-router.js).
//
// Bundled table (verified 2026-11-25):
//   - Artificial Analysis Intelligence Index v5 (intelligence, 0..100; speed tier)
//   - Artificial Analysis Coding Agent Index / CursorBench 4.1 / SWE-bench composite (coding, 0..100)
//   - Terminal-Bench 4.1 (terminal, % accuracy on CLI & multi-step terminal engineering)
//   - WebDev Arena / LMArena (frontend, Elo rating for visual UI & web application builds)
//
// Live feeds (benchmark-feeds.js, refreshed daily, only for model families in the user's catalog) add `metrics`:
//   LMArena categories, Epoch AI (GPQA Diamond, FrontierMath, SimpleQA Verified, CursorBench, ARC-AGI-2) and the
//   Artificial Analysis free tier (Intelligence, Coding, Agentic and domain indexes, speed).
//
// Resolution order (best first):
//   1. User/AI-edited overrides in `routing-config.json` (`benchmarks`) or `<session>/routing-benchmarks.json`
//   2. Live feeds
//   3. Bundled verified table below (BENCHMARKS)

const fs = require('node:fs');

const VERIFIED = '2026-11-25';
const SOURCES = Object.freeze([
  'Artificial Analysis Intelligence Index v5',
  'Coding Agent / CursorBench / SWE-bench',
  'Terminal-Bench 4.1',
  'WebDev Arena (LMArena)',
  'LMArena leaderboard dataset (CC-BY-4.0)',
  'Epoch AI Benchmarking Hub (CC-BY)',
]);
// Free tier endpoint; `/api/v2/language/models` is Pro+ only.
const AA_API_URL = 'https://artificialanalysis.ai/api/v2/language/models/free';
const FEED_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const EFFORT_DELTA = Object.freeze({ none: -3, minimal: -2.5, low: -2, medium: 0, high: 1, xhigh: 2, max: 2.5, ultra: 2.5 });
const SPEED_SCORE = Object.freeze({ fast: 92, medium: 66, slow: 38 });

// Normalized family rows: scores reflect standard high/default reasoning settings; effortDelta nudges variants.
const BENCHMARKS = Object.freeze({
  // Google / Antigravity
  'gemini-4-neon':   { intelligence: 61, coding: 94, terminal: 65.2, frontend: 1765, speed: 'fast',   summary: 'Frontier coding, agentic tool use & reasoning with fast efficiency (1M ctx)' },
  'gemini-4-carbon': { intelligence: 60, coding: 91, terminal: 63.5, frontend: 1769, speed: 'medium', summary: 'Frontier generalist & strong UI/long-context reasoning (1M ctx)' },
  'gemini-4-hydrogen':{ intelligence: 56, coding: 86, terminal: 60.0, frontend: 1735, speed: 'fast',   summary: 'Fast mid-tier Gemini 4 for everyday coding and research (1M ctx)' },
  'gemini-4-argon':  { intelligence: 52, coding: 82, terminal: 56.0, frontend: 1710, speed: 'fast',   summary: 'Solid long-context engineering workhorse (1M ctx)' },
  'gemini-3.8-flash':{ intelligence: 44, coding: 74, terminal: 48.0, frontend: 1660, speed: 'fast',   summary: 'Very fast, low-cost model for docs, research & quick edits' },
  'gemini-3.7-flash':{ intelligence: 42, coding: 71, terminal: 45.0, frontend: 1640, speed: 'fast',   summary: 'Fast model for quick lookups & lightweight tasks' },
  'gemini-3.6-flash':{ intelligence: 40, coding: 68, terminal: 42.0, frontend: 1620, speed: 'fast',   summary: 'Fast legacy Flash tier for quick tasks' },
  'gemini-3.1-pro':  { intelligence: 46, coding: 76, terminal: 50.0, frontend: 1675, speed: 'medium', summary: 'Previous-gen long-context Pro model' },
  'gemini-2.5-pro':  { intelligence: 41, coding: 70, terminal: 44.0, frontend: 1630, speed: 'medium', summary: 'Older Pro generation' },
  'gemini-2.5-flash':{ intelligence: 34, coding: 60, terminal: 35.0, frontend: 1560, speed: 'fast',   summary: 'Older lightweight Flash generation' },

  // Anthropic / Claude
  'claude-fable-5-2': { intelligence: 64, coding: 96, terminal: 66.5, frontend: 1822, speed: 'slow',   summary: 'Top frontier reasoning, architecture & frontend design' },
  'claude-fable-5-1': { intelligence: 62, coding: 94, terminal: 65.5, frontend: 1815, speed: 'slow',   summary: 'Frontier flagship for complex builds & design' },
  'claude-fable-5':   { intelligence: 60, coding: 92, terminal: 64.5, frontend: 1805, speed: 'slow',   summary: 'Heavy flagship for architecture & deep tasks' },
  'claude-opus-5-5':  { intelligence: 59, coding: 93, terminal: 65.8, frontend: 1820, speed: 'slow',   summary: 'Top-tier terminal debugging, architecture & frontend UI' },
  'claude-opus-5':    { intelligence: 56, coding: 90, terminal: 63.0, frontend: 1795, speed: 'slow',   summary: 'Strong flagship for deep engineering & UI' },
  'claude-opus-4-8':  { intelligence: 53, coding: 87, terminal: 60.0, frontend: 1765, speed: 'slow',   summary: 'Previous-gen Opus flagship' },
  'claude-opus-4-7':  { intelligence: 51, coding: 85, terminal: 58.0, frontend: 1750, speed: 'slow',   summary: 'Previous-gen Opus flagship' },
  'claude-opus-4-6':  { intelligence: 49, coding: 83, terminal: 56.0, frontend: 1735, speed: 'slow',   summary: 'Older Opus generation' },
  'claude-sonnet-5-5':{ intelligence: 57, coding: 88, terminal: 61.0, frontend: 1773, speed: 'fast',   summary: 'Fast everyday coding & strong visual/UI workhorse' },
  'claude-sonnet-5':  { intelligence: 54, coding: 85, terminal: 58.5, frontend: 1750, speed: 'fast',   summary: 'Balanced daily coding & UI model' },
  'claude-sonnet-4-6':{ intelligence: 50, coding: 82, terminal: 55.0, frontend: 1720, speed: 'fast',   summary: 'Previous-gen Sonnet coding workhorse' },
  'claude-sonnet-4-5':{ intelligence: 48, coding: 80, terminal: 53.0, frontend: 1705, speed: 'fast',   summary: 'Older Sonnet coding model' },
  'claude-haiku-4-5': { intelligence: 42, coding: 72, terminal: 44.0, frontend: 1620, speed: 'fast',   summary: 'Ultra-fast lightweight model for simple edits & lookup' },

  // OpenAI / Codex
  'gpt-6.2-astra': { intelligence: 62, coding: 93, terminal: 64.5, frontend: 1764, speed: 'slow',   summary: 'Frontier reasoning, science & complex backend engineering' },
  'gpt-6-astra':   { intelligence: 60, coding: 91, terminal: 63.0, frontend: 1761, speed: 'slow',   summary: 'High-reasoning flagship for architecture & deep debugging' },
  'gpt-6.2-sol':   { intelligence: 58, coding: 89, terminal: 61.5, frontend: 1755, speed: 'fast',   summary: 'Fast high-capability coding & backend workhorse' },
  'gpt-6.1-sol':   { intelligence: 56, coding: 87, terminal: 60.0, frontend: 1740, speed: 'fast',   summary: 'Strong everyday backend & tooling model' },
  'gpt-6-sol':     { intelligence: 54, coding: 85, terminal: 58.5, frontend: 1725, speed: 'fast',   summary: 'Balanced coding workhorse' },
  'gpt-6-luna':    { intelligence: 40, coding: 70, terminal: 43.0, frontend: 1600, speed: 'fast',   summary: 'Fast, low-cost model for simple tasks & quick checks' },
  'gpt-5.6-sol':   { intelligence: 51, coding: 83, terminal: 56.0, frontend: 1700, speed: 'fast',   summary: 'Previous-gen Codex workhorse' },
  'gpt-5.6-terra': { intelligence: 48, coding: 79, terminal: 52.0, frontend: 1675, speed: 'fast',   summary: 'Previous-gen mid-tier Codex model' },
  'gpt-5.6-luna':  { intelligence: 38, coding: 66, terminal: 40.0, frontend: 1580, speed: 'fast',   summary: 'Previous-gen lightweight Codex model' },
  'gpt-5.5':       { intelligence: 50, coding: 81, terminal: 54.0, frontend: 1690, speed: 'medium', summary: 'Previous-gen GPT flagship' },
  'gpt-5.4':       { intelligence: 48, coding: 79, terminal: 52.0, frontend: 1670, speed: 'medium', summary: 'Older GPT-5 generation' },
});

const ALIASES = Object.freeze({
  'gemini-flash': 'gemini-3.8-flash',
  'gemini-pro': 'gemini-3.1-pro',
  'gemini-neon': 'gemini-4-neon',
  'gemini-carbon': 'gemini-4-carbon',
  'gemini-argon': 'gemini-4-argon',
  'gemini-hydrogen': 'gemini-4-hydrogen',
  'gpt-sol': 'gpt-6.2-sol',
  'gpt-astra': 'gpt-6.2-astra',
  'gpt-luna': 'gpt-6-luna',
  'gpt-terra': 'gpt-5.6-terra',
  'gpt-reserve': 'gpt-6.1-sol',
  'codex-auto-review': 'gpt-5.6-sol',
});

function extractEffort(entry) {
  if (entry?.effort && EFFORTS.includes(String(entry.effort).toLowerCase())) {
    return String(entry.effort).toLowerCase();
  }
  const raw = String(entry?.model || entry?.id || entry?.label || '').toLowerCase();
  const match = /(?:[-\s(])(none|minimal|low|medium|high|xhigh|max|ultra)\)?$/.exec(raw);
  return match ? match[1] : '';
}

/** Normalizes any CLI model id or label into the benchmark table key (without provider prefix or effort suffix). */
function normalizeBenchmarkId(modelOrEntry) {
  const raw = typeof modelOrEntry === 'string'
    ? modelOrEntry
    : (modelOrEntry?.model || modelOrEntry?.id || modelOrEntry?.label || '');
  let id = String(raw).trim().toLowerCase();
  // Strip cross-provider route prefix like `gemini:` or `copilot:`
  id = id.replace(/^(?:claude|codex|gemini|copilot):/, '');
  id = id.replace(/[()]/g, ' ').replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  for (let i = 0; i < 3; i++) {
    id = id.replace(/-(none|minimal|low|medium|high|xhigh|max|ultra|thinking|preview|latest|\d{8})$/, '');
  }
  if (id.startsWith('claude-')) id = id.replace(/(\d)\.(\d)/g, '$1-$2');
  return ALIASES[id] || id;
}

const num = (v, min, max) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Math.max(min, Math.min(max, Number(v))) : null);

function sanitizeRow(row) {
  if (!row || typeof row !== 'object') return null;
  const intelligence = num(row.intelligence, 0, 100);
  const coding = num(row.coding, 0, 100);
  const terminal = num(row.terminal, 0, 100);
  const frontend = num(row.frontend, 800, 2600);
  if (intelligence == null && coding == null && terminal == null && frontend == null) return null;
  const out = { intelligence, coding, terminal, frontend };
  if (['fast', 'medium', 'slow'].includes(row.speed)) out.speed = row.speed;
  if (typeof row.summary === 'string' && row.summary) out.summary = row.summary.slice(0, 140);
  return out;
}

// Live metric registry. `s` (0..100) is relative to the fetched population: 0 = median, 100 = leader.
const METRICS = Object.freeze({
  intelligence:     { label: 'AA-Intelligence', unit: '', source: 'Artificial Analysis Intelligence Index' },
  coding:           { label: 'Coding', unit: '', source: 'Artificial Analysis Coding Index / CursorBench / SWE-bench' },
  terminal:         { label: 'Terminal-Bench', unit: '%', source: 'Terminal-Bench' },
  frontend:         { label: 'WebDev-Arena', unit: '', source: 'WebDev Arena (bundled)' },
  agentic:          { label: 'AA-Agentic', unit: '', source: 'Artificial Analysis Agentic Index' },
  legal:            { label: 'AA-Legal', unit: '', source: 'Artificial Analysis Legal Index' },
  medical:          { label: 'AA-Healthcare', unit: '', source: 'Artificial Analysis Healthcare & Medical Index' },
  finance:          { label: 'AA-Finance', unit: '', source: 'Artificial Analysis Finance & Accounting Index' },
  engineering:      { label: 'AA-Engineering', unit: '', source: 'Artificial Analysis Engineering Index' },
  economics:        { label: 'AA-Economics', unit: '', source: 'Artificial Analysis Economics Index' },
  strategy:         { label: 'AA-Strategy', unit: '', source: 'Artificial Analysis Strategy & Ops Index' },
  security:         { label: 'AA-Cyber', unit: '', source: 'Artificial Analysis Cyber Index' },
  long_context:     { label: 'AA-LongContext', unit: '%', source: 'Artificial Analysis Long Context Reasoning' },
  multilingual:     { label: 'AA-Multilingual', unit: '', source: 'Artificial Analysis Multilingual Index' },
  arena_overall:    { label: 'Arena-Text', unit: '', source: 'LMArena' },
  arena_coding:     { label: 'Arena-Coding', unit: '', source: 'LMArena' },
  arena_math:       { label: 'Arena-Math', unit: '', source: 'LMArena' },
  writing:          { label: 'Arena-CreativeWriting', unit: '', source: 'LMArena' },
  instructions:     { label: 'Arena-InstructionFollowing', unit: '', source: 'LMArena' },
  hard_prompts:     { label: 'Arena-HardPrompts', unit: '', source: 'LMArena' },
  expert:           { label: 'Arena-Expert', unit: '', source: 'LMArena' },
  multi_turn:       { label: 'Arena-MultiTurn', unit: '', source: 'LMArena' },
  long_query:       { label: 'Arena-LongerQuery', unit: '', source: 'LMArena' },
  language:         { label: 'Arena-YourLanguage', unit: '', source: 'LMArena' },
  arena_legal:      { label: 'Arena-Legal', unit: '', source: 'LMArena' },
  arena_medical:    { label: 'Arena-Medicine', unit: '', source: 'LMArena' },
  arena_business:   { label: 'Arena-Business', unit: '', source: 'LMArena' },
  arena_science:    { label: 'Arena-Science', unit: '', source: 'LMArena' },
  webdev:           { label: 'Arena-WebDev', unit: '', source: 'LMArena' },
  screenshot_to_ui: { label: 'Arena-ImageToWebDev', unit: '', source: 'LMArena' },
  vision:           { label: 'Arena-Vision', unit: '', source: 'LMArena' },
  search:           { label: 'Arena-Search', unit: '', source: 'LMArena' },
  documents:        { label: 'Arena-Document', unit: '', source: 'LMArena' },
  science:          { label: 'GPQA-Diamond', unit: '%', source: 'Epoch AI' },
  math:             { label: 'FrontierMath', unit: '%', source: 'Epoch AI' },
  factuality:       { label: 'SimpleQA-Verified', unit: '%', source: 'Epoch AI' },
  cursorbench:      { label: 'CursorBench', unit: '%', source: 'Epoch AI' },
  arc_agi_2:        { label: 'ARC-AGI-2', unit: '%', source: 'Epoch AI' },
});

// A live axis nobody has data for falls back to the closest bundled axis.
const FALLBACK = Object.freeze({
  webdev: 'frontend', cursorbench: 'coding', arena_coding: 'coding', agentic: 'terminal',
  arena_overall: 'intelligence', hard_prompts: 'intelligence', expert: 'intelligence',
});

// Task focus -> benchmark weights. Missing axes are skipped and the remaining weights renormalized.
const FOCUS = Object.freeze({
  visual:   { label: 'Visual design and UI', weights: { webdev: 0.40, coding: 0.20, arena_coding: 0.05, intelligence: 0.15, vision: 0.10, speed: 0.10 } },
  backend:  { label: 'Backend and debugging', weights: { terminal: 0.30, coding: 0.25, cursorbench: 0.15, arena_coding: 0.10, agentic: 0.05, intelligence: 0.10, speed: 0.05 } },
  build:    { label: 'New builds and features', weights: { coding: 0.25, cursorbench: 0.15, intelligence: 0.20, arc_agi_2: 0.10, terminal: 0.10, agentic: 0.10, webdev: 0.10 } },
  devops:   { label: 'Build, deploy and setup', weights: { terminal: 0.40, agentic: 0.20, coding: 0.15, cursorbench: 0.10, intelligence: 0.10, speed: 0.05 } },
  security: { label: 'Security', weights: { security: 0.30, terminal: 0.20, coding: 0.15, hard_prompts: 0.15, intelligence: 0.15, cursorbench: 0.05 } },
  research: { label: 'Research and lookup', weights: { search: 0.25, factuality: 0.20, science: 0.15, expert: 0.10, intelligence: 0.10, speed: 0.20 } },
  planning: { label: 'Planning and ideas', weights: { hard_prompts: 0.25, arc_agi_2: 0.15, intelligence: 0.20, strategy: 0.15, expert: 0.10, multi_turn: 0.10, speed: 0.05 } },
  writing:  { label: 'Writing and documentation', weights: { writing: 0.30, instructions: 0.25, long_query: 0.10, documents: 0.10, arena_overall: 0.10, speed: 0.15 } },
  language: { label: 'Language and translation', weights: { language: 0.40, multilingual: 0.15, writing: 0.15, instructions: 0.15, speed: 0.15 } },
  math:     { label: 'Math', weights: { math: 0.35, arena_math: 0.25, science: 0.15, intelligence: 0.15, arc_agi_2: 0.10 } },
  study:    { label: 'Studying and science', weights: { science: 0.25, expert: 0.20, arena_science: 0.15, factuality: 0.15, instructions: 0.10, intelligence: 0.15 } },
  legal:    { label: 'Legal', weights: { legal: 0.35, arena_legal: 0.30, factuality: 0.15, instructions: 0.10, intelligence: 0.10 } },
  medical:  { label: 'Medicine and health', weights: { medical: 0.35, arena_medical: 0.30, factuality: 0.15, science: 0.10, intelligence: 0.10 } },
  finance:  { label: 'Finance and business', weights: { finance: 0.25, arena_business: 0.25, economics: 0.10, strategy: 0.10, math: 0.10, factuality: 0.10, intelligence: 0.10 } },
  data:     { label: 'Data analysis', weights: { coding: 0.25, intelligence: 0.25, arena_math: 0.15, math: 0.10, cursorbench: 0.10, speed: 0.15 } },
  general:  { label: 'General', weights: { arena_overall: 0.30, intelligence: 0.20, coding: 0.15, instructions: 0.10, speed: 0.25 } },
});
const CATEGORY_WEIGHTS = Object.freeze(Object.fromEntries(Object.entries(FOCUS).map(([id, f]) => [id, f.weights])));

// Router task-profile purpose -> focus. Custom profiles whose id is a focus id map to it directly.
const PURPOSE_FOCUS = Object.freeze({ visual: 'visual', backend: 'backend', build: 'build', information: 'research', unspecified: 'general' });

// `word*` matches a prefix. Domain focuses beat task profiles; secondary focuses only refine an unspecified purpose.
const kw = (words) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map((w) => w.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*$/, '[\\p{L}\\p{N}]*')).join('|')})(?![\\p{L}\\p{N}])`, 'iu');
const DOMAIN_FOCUS = Object.freeze([
  ['security', kw(['security', 'vulnerab*', 'exploit*', 'cve', 'xss', 'csrf', 'sql injection', 'pentest*', 'malware', 'threat model', 'sicherheitslücke*', 'schwachstelle*'])],
  ['legal', kw(['legal', 'lawyer', 'law firm', 'court', 'gdpr', 'dsgvo', 'terms of service', 'privacy policy', 'impressum', 'datenschutzerklärung', 'vertrag*', 'anwalt', 'rechtlich*'])],
  ['medical', kw(['medical', 'medicine', 'healthcare', 'diagnos*', 'symptom*', 'clinical', 'patient*', 'medizin*', 'arzt', 'krankheit*'])],
  ['finance', kw(['finance', 'financial', 'accounting', 'invoice*', 'budget*', 'tax', 'taxes', 'bookkeeping', 'revenue', 'steuer*', 'rechnung*', 'buchhaltung', 'finanz*'])],
  ['math', kw(['math', 'maths', 'mathematics', 'equation*', 'integral*', 'derivative*', 'theorem*', 'probability', 'statistics', 'statistical', 'algebra', 'calculus', 'mathe', 'gleichung*', 'beweis*'])],
  ['language', kw(['translate', 'translation*', 'übersetz*', 'grammar', 'grammatik', 'proofread*', 'rechtschreib*'])],
  ['data', kw(['spreadsheet*', 'csv', 'excel', 'pandas', 'dataframe*', 'data analysis', 'datenanalyse', 'pivot table'])],
]);
const SECONDARY_FOCUS = Object.freeze([
  ['devops', kw(['deploy*', 'docker*', 'kubernetes', 'github actions', 'ci pipeline', 'wrangler', 'nginx', 'shell script', 'bash script', 'install*', 'setup', 'set up'])],
  ['writing', kw(['draft', 'email', 'e-mail', 'blog', 'article', 'readme', 'documentation', 'summarize', 'summary', 'meeting notes', 'minutes', 'protokoll', 'cover letter', 'anschreiben', 'essay', 'newsletter', 'zusammenfass*'])],
  ['study', kw(['study', 'exam', 'lecture', 'flashcard*', 'anki', 'homework', 'physics', 'chemistry', 'biology', 'lernen', 'prüfung', 'klausur', 'vorlesung'])],
  ['planning', kw(['plan', 'planning', 'roadmap', 'strategy', 'brainstorm*', 'idea', 'ideas', 'proposal', 'konzept', 'ideen', 'strategie'])],
  ['research', kw(['research', 'look up', 'find out', 'compare', 'sources', 'recherch*', 'vergleich*'])],
]);

/** Picks the benchmark focus for a request: specific domains first, then the task profile, then softer cues. */
function benchmarkFocus(prompt, purpose = 'unspecified') {
  const text = String(prompt || '');
  const domain = DOMAIN_FOCUS.find(([, re]) => re.test(text));
  if (domain) return domain[0];
  if (FOCUS[purpose]) return purpose;
  if (PURPOSE_FOCUS[purpose] && purpose !== 'unspecified') return PURPOSE_FOCUS[purpose];
  return SECONDARY_FOCUS.find(([, re]) => re.test(text))?.[0] || 'general';
}

const focusOf = (focus, purpose) => (FOCUS[focus] ? focus : FOCUS[purpose] ? purpose : PURPOSE_FOCUS[purpose] || 'general');

function focusWeights(focus, { screenshot = false, difficulty = 0.5 } = {}) {
  const weights = { ...(FOCUS[focus] || FOCUS.general).weights };
  if (screenshot) { weights.screenshot_to_ui = (weights.screenshot_to_ui || 0) + 0.15; weights.vision = (weights.vision || 0) + 0.10; }
  // Trivial requests prefer fast models.
  if (difficulty <= 0.3 && focus !== 'research') weights.speed = (weights.speed || 0) + 0.25;
  return weights;
}

function sanitizeMetrics(metrics) {
  if (!metrics || typeof metrics !== 'object') return null;
  const out = {};
  for (const [key, raw] of Object.entries(metrics)) {
    if (!METRICS[key]) continue;
    const v = num(typeof raw === 'object' ? raw?.v : raw, -1e6, 1e6);
    const s = num(typeof raw === 'object' ? raw?.s ?? raw?.v : raw, 0, 100);
    if (v != null && s != null) out[key] = { v, s };
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Looks up third-party benchmark metrics for a discovered model entry.
 * Returns null for unknown/synthetic ids so unit tests and custom unknown models keep clean fallback behavior.
 */
function benchmarkFor(modelOrEntry, overrides = null) {
  const rawId = typeof modelOrEntry === 'string' ? modelOrEntry : (modelOrEntry?.id || '');
  const norm = normalizeBenchmarkId(modelOrEntry);
  const labelNorm = typeof modelOrEntry === 'object' && modelOrEntry?.label ? normalizeBenchmarkId(modelOrEntry.label) : '';
  const candidates = [rawId, norm, labelNorm].filter(Boolean);

  let base = null;
  let source = 'bundled';
  let matchedKey = norm;
  let metrics = null;
  for (const key of candidates) {
    if (BENCHMARKS[key]) { base = { ...BENCHMARKS[key] }; matchedKey = key; break; }
  }
  if (overrides && typeof overrides === 'object') {
    for (const key of candidates) {
      const row = overrides[key];
      if (!row || typeof row !== 'object') continue;
      const clean = sanitizeRow(row);
      const live = sanitizeMetrics(row.metrics);
      if (!clean && !live) continue;
      if (clean) {
        base = { ...(base || {}), ...Object.fromEntries(Object.entries(clean).filter(([, v]) => v != null)) };
        source = row.source || 'override';
      }
      metrics = live;
      matchedKey = key;
      break;
    }
  }
  if (!base && !metrics) return null;
  base ||= {};

  const effort = extractEffort(modelOrEntry);
  const delta = effort ? (EFFORT_DELTA[effort] ?? 0) : 0;
  const nudge = (val, scale = 1, max = 100) => (val == null ? null : Number(Math.max(0, Math.min(max, val + delta * scale)).toFixed(1)));
  return {
    key: matchedKey,
    source,
    effort: effort || null,
    intelligence: nudge(base.intelligence, 0.7, 100),
    coding: nudge(base.coding, 0.8, 100),
    terminal: nudge(base.terminal, 0.6, 100),
    frontend: base.frontend == null ? null : Math.round(base.frontend + delta * 5),
    speed: base.speed || (Object.keys(base).length ? 'medium' : null),
    summary: base.summary || '',
    metrics: metrics || {},
  };
}

// Normalize the bundled scales onto 0..100 for category weighting.
const LEGACY_NORM = Object.freeze({
  intelligence: (v) => Math.max(0, Math.min(100, ((v - 30) / 40) * 100)),
  coding: (v) => Math.max(0, Math.min(100, v)),
  terminal: (v) => Math.max(0, Math.min(100, ((v - 30) / 42) * 100)),
  frontend: (v) => Math.max(0, Math.min(100, ((v - 1500) / 360) * 100)),
});

/** `{ value, score }` for one axis, without fallback. */
function axisValue(b, axis) {
  if (!b) return null;
  if (axis === 'speed') return b.speed ? { value: b.speed, score: SPEED_SCORE[b.speed] ?? SPEED_SCORE.medium } : null;
  if (LEGACY_NORM[axis]) return b[axis] == null ? null : { value: b[axis], score: LEGACY_NORM[axis](b[axis]) };
  const m = b.metrics?.[axis];
  return m ? { value: m.v, score: m.s } : null;
}
const resolveAxis = (b, axis) => axisValue(b, axis) || (FALLBACK[axis] ? axisValue(b, FALLBACK[axis]) : null);

const formatValue = (axis, value) => {
  if (axis === 'speed') return value;
  const unit = METRICS[axis]?.unit || '';
  return `${unit === '%' ? Number(value).toFixed(1) : Math.round(value)}${unit}`;
};

/** Focus axes (heaviest first) that at least one model has data for; a fallback axis stands in when nobody has the live one. */
function tableAxes(benches, weights, max) {
  const axes = [];
  for (const [axis] of Object.entries(weights).filter(([a, w]) => a !== 'speed' && w > 0).sort((x, y) => y[1] - x[1])) {
    const direct = benches.some((b) => axisValue(b, axis));
    const use = direct ? axis : FALLBACK[axis] && benches.some((b) => axisValue(b, FALLBACK[axis])) ? FALLBACK[axis] : null;
    if (use && !axes.includes(use)) axes.push(use);
    if (axes.length >= max) break;
  }
  return axes;
}

/** Compact one-line benchmark summary for a single candidate's description sent to Clef/Groq. */
function benchmarkBrief(model, { quotaPct = null, overrides = null, focus = 'general', screenshot = false } = {}) {
  const b = benchmarkFor(model, overrides);
  const parts = [];
  if (b) {
    const axes = tableAxes([b], focusWeights(focusOf(focus), { screenshot }), 4);
    const scores = axes.map((a) => `${METRICS[a].label} ${formatValue(a, axisValue(b, a).value)}`);
    if (scores.length) parts.push(`Benchmarks: ${scores.join(', ')}`);
    if (b.speed) parts.push(`speed ${b.speed}`);
  }
  if (Number.isFinite(quotaPct)) parts.push(`quota ${Math.round(quotaPct)}% left`);
  return parts.join('; ');
}

/**
 * Objective, easy-to-read table handed to Clef / Groq: only eligible candidates, only the benchmarks that matter for
 * the request's focus, plus real remaining quota. Returns null if no candidate has benchmark entries.
 */
function benchmarkTable(models, { quotaPctFor = () => null, overrides = null, focus = 'general', screenshot = false, maxColumns = 5 } = {}) {
  const list = models || [];
  const id = focusOf(focus);
  const benches = list.map((m) => benchmarkFor(m, overrides));
  if (!benches.some(Boolean)) return null;
  const axes = tableAxes(benches, focusWeights(id, { screenshot }), maxColumns);
  const header = ['Model', ...axes.map((a) => METRICS[a].label), 'Speed', 'Quota-Left'].join(' | ');
  const lines = list.map((m, i) => {
    const b = benches[i];
    const q = quotaPctFor(m);
    const cells = axes.map((a) => { const r = axisValue(b, a); return r ? formatValue(a, r.value) : '-'; });
    return [m.id, ...cells, b?.speed || '-', Number.isFinite(q) ? `${Math.round(q)}%` : 'unknown'].join(' | ');
  });
  return {
    verified: VERIFIED,
    focus: FOCUS[id].label,
    sources: [...new Set(axes.map((a) => METRICS[a].source))],
    note: 'Higher is better; "-" means no published result, not zero. Arena columns are Elo ratings, % columns are accuracy.',
    table: [header, ...lines].join('\n'),
  };
}

/**
 * Objective 0..100 fit score for a model on a given task focus (or router purpose), difficulty (0..1), and remaining quota (%).
 * Returns null if the model has no benchmark data.
 */
function categoryFitScore(model, { purpose = 'unspecified', focus = null, difficulty = 0.5, quotaPct = null, overrides = null, screenshot = false } = {}) {
  const b = benchmarkFor(model, overrides);
  if (!b) return null;
  const id = focusOf(focus, purpose);
  let weighted = 0;
  let totalWeight = 0;
  for (const [axis, w] of Object.entries(focusWeights(id, { screenshot, difficulty }))) {
    const r = w > 0 ? resolveAxis(b, axis) : null;
    if (r) { weighted += r.score * w; totalWeight += w; }
  }
  if (!totalWeight) return null;
  let score = weighted / totalWeight;

  // Quota health modulation: keep high-capability models ahead when healthy, gently steer away as quota gets tight.
  if (Number.isFinite(quotaPct)) {
    if (quotaPct <= 0) score -= 100;
    else if (quotaPct < 15) score -= 18;
    else if (quotaPct < 30) score -= (30 - quotaPct) * 0.4;
  }
  return Number(score.toFixed(2));
}

/** Collapses `[{ family, metric, value }]` to the best variant per family, then scores each metric against its population. */
function scorePopulation(entries) {
  const best = new Map();
  for (const e of entries) {
    if (!e.family || !Number.isFinite(e.value) || /fallback/.test(e.family)) continue;
    const key = `${e.metric}\u0000${e.family}`;
    if (!best.has(key) || best.get(key).value < e.value) best.set(key, e);
  }
  const byMetric = new Map();
  for (const e of best.values()) {
    if (!byMetric.has(e.metric)) byMetric.set(e.metric, []);
    byMetric.get(e.metric).push(e);
  }
  const out = {};
  for (const [metric, list] of byMetric) {
    const sorted = list.map((e) => e.value).sort((a, b) => a - b);
    const median = sorted[Math.floor((sorted.length - 1) / 2)];
    const max = sorted[sorted.length - 1];
    for (const e of list) {
      const s = max > median ? Math.max(0, Math.min(100, ((e.value - median) / (max - median)) * 100)) : 100;
      out[e.family] ||= { metrics: {} };
      out[e.family].metrics[metric] = { v: Number(e.value.toFixed(3)), s: Math.round(s) };
    }
  }
  return out;
}

const AA_METRICS = Object.freeze({
  agentic: 'artificial_analysis_agentic_index',
  legal: 'artificial_analysis_legal_index',
  medical: 'artificial_analysis_healthcare_and_medical_index',
  finance: 'artificial_analysis_finance_and_accounting_index',
  engineering: 'artificial_analysis_engineering_index',
  economics: 'artificial_analysis_economics_index',
  strategy: 'artificial_analysis_strategy_and_ops_index',
  // Pro tier only; used when the key has them.
  security: 'artificial_analysis_cyber_index',
  long_context: 'aa_lcr',
  multilingual: 'artificial_analysis_multilingual_index',
});
const pct = (v) => (v != null && Number(v) <= 1 ? Number(v) * 100 : v);

/** Parses Artificial Analysis Data API v2 responses (`{ data: [...] }`) into Clanker's override map. */
function parseArtificialAnalysisResponse(payload) {
  const list = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : [];
  const rows = {};
  const entries = [];
  for (const item of list) {
    const slug = normalizeBenchmarkId(item?.slug || item?.name || '');
    if (!slug) continue;
    const evals = item?.evaluations || {};
    const intelligence = evals.artificial_analysis_intelligence_index ?? evals.intelligence_index;
    const coding = evals.artificial_analysis_coding_index ?? evals.coding_index;
    const terminal = evals.terminalbench_hard ?? evals.terminal_bench_hard ?? evals.terminal_bench;
    const tps = Number(item?.performance_v3?.mean_output_tokens_per_second ?? item?.performance?.median_output_tokens_per_second ?? item?.median_output_tokens_per_second);
    const speed = Number.isFinite(tps) && tps > 0 ? (tps >= 85 ? 'fast' : tps >= 40 ? 'medium' : 'slow') : undefined;
    const existing = BENCHMARKS[slug] || {};
    const row = sanitizeRow({
      intelligence: intelligence ?? existing.intelligence,
      coding: coding != null ? pct(coding) : existing.coding,
      terminal: terminal != null ? pct(terminal) : existing.terminal,
      frontend: existing.frontend,
      speed: speed || existing.speed,
      summary: existing.summary,
    });
    // Several AA variants (e.g. reasoning on/off) share a family; keep the strongest.
    if (row && (!rows[slug] || (row.intelligence ?? 0) > (rows[slug].intelligence ?? 0))) rows[slug] = { ...row, source: 'artificial-analysis-live' };
    for (const [metric, field] of Object.entries(AA_METRICS)) {
      const value = Number(metric === 'long_context' ? pct(evals[field]) : evals[field]);
      if (evals[field] != null && Number.isFinite(value)) entries.push({ family: slug, metric, value });
    }
  }
  const scored = scorePopulation(entries);
  for (const [slug, { metrics }] of Object.entries(scored)) rows[slug] = { ...(rows[slug] || {}), metrics };
  return rows;
}

async function fetchArtificialAnalysis(apiKey, fetchImpl = globalThis.fetch) {
  if (!apiKey || typeof fetchImpl !== 'function') return null;
  const data = [];
  for (let page = 1; page <= 5; page++) {
    const response = await fetchImpl(page === 1 ? AA_API_URL : `${AA_API_URL}?page=${page}`, {
      headers: { 'x-api-key': apiKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`Artificial Analysis API HTTP ${response.status}`);
    const payload = await response.json();
    const items = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : [];
    data.push(...items);
    const p = payload?.pagination || payload?.meta || {};
    const more = p.has_more === true || p.has_next === true || Boolean(p.next_page || p.next) || Number(p.total_pages) > page;
    if (!more || !items.length) break;
  }
  return parseArtificialAnalysisResponse({ data });
}

/** Reads an optional user/AI-edited JSON override file (`<session>/routing-benchmarks.json`). */
function loadOverrideFile(file) {
  if (!file) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = raw?.models && typeof raw.models === 'object' ? raw.models : raw;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return {};
    const out = {};
    for (const [id, row] of Object.entries(entries)) {
      const clean = sanitizeRow(row);
      const metrics = sanitizeMetrics(row?.metrics);
      if (clean || metrics) out[normalizeBenchmarkId(id) || id] = { ...(clean || {}), ...(metrics ? { metrics } : {}), source: 'custom' };
    }
    return out;
  } catch {
    return {};
  }
}

module.exports = {
  AA_API_URL,
  BENCHMARKS,
  CATEGORY_WEIGHTS,
  FEED_MAX_AGE_MS,
  FOCUS,
  METRICS,
  SOURCES,
  VERIFIED,
  benchmarkBrief,
  benchmarkFocus,
  benchmarkFor,
  benchmarkTable,
  categoryFitScore,
  fetchArtificialAnalysis,
  loadOverrideFile,
  normalizeBenchmarkId,
  parseArtificialAnalysisResponse,
  scorePopulation,
};
