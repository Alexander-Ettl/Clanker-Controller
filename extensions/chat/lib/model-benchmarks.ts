'use strict';

// Objective third-party benchmark data for the Auto model router (routing.js, auto-router.js).
//
// Bundled table (verified 2026-12-01):
//   - Artificial Analysis Intelligence Index v5 (intelligence, 0..100; speed tier)
//   - Artificial Analysis Coding Agent Index / CursorBench 4.1 / SWE-bench composite (coding, 0..100)
//   - Terminal-Bench 4.1 (terminal, % accuracy on CLI & multi-step terminal engineering)
//   - WebDev Arena / LMArena (frontend, Elo rating for visual UI & web application builds)
//
// Live feeds (benchmark-feeds.js, filtered to model families in the user's catalog) add `metrics`, per-effort
// scores (`efforts`), and live blended pricing (`pricePerMtok`):
//   Daily:  BenchLeader (CC-BY-4.0, no key), Epoch AI (CC-BY, no key), LMArena (CC-BY-4.0, no key),
//           Artificial Analysis free/Pro tier (optional key).
//   Weekly: BenchCAD 2.1, EEBench (atopile), PCBBench (complete 120/120 runs), Spline Arena,
//           Design Arena via llm.ing (3D, GameDev, UI, DataViz).
//
// Resolution order (best first):
//   1. User/AI-edited overrides in `routing-config.json` (`benchmarks`) or `<session>/routing-benchmarks.json`
//   2. Live feeds (exact reasoning-effort match first, then family best)
//   3. Bundled verified table below (BENCHMARKS)

const fs = require('node:fs') as typeof import('node:fs');

type SpeedTier = 'fast' | 'medium' | 'slow';
type EffortLevel = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
type LegacyAxis = 'intelligence' | 'coding' | 'terminal' | 'frontend';

interface MetricScore {
  v: number;
  s: number;
}

interface BenchmarkRow {
  intelligence?: number;
  coding?: number;
  terminal?: number;
  frontend?: number;
  pricePerMtok?: number;
  speed?: SpeedTier;
  summary?: string;
  source?: string;
  metrics?: Record<string, MetricScore>;
  efforts?: Record<string, Record<string, MetricScore>>;
}

interface BundledBenchmarkRow {
  readonly intelligence: number;
  readonly coding: number;
  readonly terminal: number;
  readonly frontend: number;
  readonly speed: SpeedTier;
  readonly summary: string;
}

interface ResolvedBenchmark {
  key: string;
  source: string;
  effort: string | null;
  intelligence: number | null;
  coding: number | null;
  terminal: number | null;
  frontend: number | null;
  pricePerMtok: number | null;
  speed: SpeedTier | null;
  summary: string;
  metrics: Record<string, MetricScore>;
}

interface ModelLike {
  id?: string;
  model?: string;
  label?: string;
  effort?: string;
}

interface MetricDefinition {
  readonly label: string;
  readonly unit: string;
  readonly source: string;
}

interface FocusDefinition {
  readonly label: string;
  readonly weights: Readonly<Record<string, number>>;
}

interface PopulationEntry {
  family: string;
  effort?: string;
  metric: string;
  value: number;
}

interface PopulationFamilyResult {
  metrics: Record<string, MetricScore>;
  efforts?: Record<string, Record<string, MetricScore>>;
}

interface BenchmarkTableResult {
  verified: string;
  focus?: string;
  sources: string[];
  note: string;
  table: string;
}

interface AAItemLike {
  slug?: string;
  name?: string;
  reasoning_effort?: string;
  evaluations?: Record<string, unknown>;
  performance_v3?: { mean_output_tokens_per_second?: unknown };
  performance?: { median_output_tokens_per_second?: unknown };
  median_output_tokens_per_second?: unknown;
  pricing?: { price_1m_blended_3_to_1?: unknown };
  price_1m_blended_3_to_1?: unknown;
}

interface AAPayloadLike {
  data?: AAItemLike[];
  pagination?: { has_more?: boolean; has_next?: boolean; next_page?: unknown; next?: unknown; total_pages?: unknown };
  meta?: { has_more?: boolean; has_next?: boolean; next_page?: unknown; next?: unknown; total_pages?: unknown };
}

const VERIFIED = '2026-12-01';
const SOURCES: readonly string[] = Object.freeze([
  'Artificial Analysis Intelligence Index v5',
  'Coding Agent / CursorBench / SWE-bench',
  'Terminal-Bench 4.1',
  'WebDev Arena (LMArena)',
  'BenchLeader (CC-BY-4.0)',
  'LMArena leaderboard dataset (CC-BY-4.0)',
  'Epoch AI Benchmarking Hub (CC-BY)',
  'BenchCAD 2.1',
  'EEBench (atopile)',
  'PCBBench',
  'Spline Arena',
  'Design Arena (llm.ing)',
]);
// Free tier endpoint; `/api/v2/language/models` is Pro+ only.
const AA_API_URL = 'https://artificialanalysis.ai/api/v2/language/models/free';
const FEED_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const WEEKLY_FEED_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const EFFORTS: readonly EffortLevel[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const EFFORT_DELTA: Readonly<Record<string, number>> = Object.freeze({ none: -3, minimal: -2.5, low: -2, medium: 0, high: 1, xhigh: 2, max: 2.5, ultra: 2.5 });
const SPEED_SCORE: Readonly<Record<SpeedTier, number>> = Object.freeze({ fast: 92, medium: 66, slow: 38 });

// Normalized family rows: scores reflect standard high/default reasoning settings; effortDelta nudges variants.
const BENCHMARKS: Readonly<Record<string, BundledBenchmarkRow>> = Object.freeze({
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

const ALIASES: Readonly<Record<string, string>> = Object.freeze({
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

function extractEffort(entry: string | ModelLike | null | undefined): string {
  if (entry && typeof entry === 'object' && entry.effort && (EFFORTS as readonly string[]).includes(String(entry.effort).toLowerCase())) {
    return String(entry.effort).toLowerCase();
  }
  const raw = typeof entry === 'string'
    ? entry.trim().toLowerCase()
    : String(entry?.model || entry?.id || entry?.label || '').trim().toLowerCase();
  const match = /(?:[-_\s@(·])(none|minimal|low|medium|high|xhigh|max|ultra)\)?$/.exec(raw);
  return match ? match[1] : '';
}

/** Normalizes any CLI model id, OpenRouter slug, BenchLeader config id, or display label into a canonical family key. */
function normalizeBenchmarkId(modelOrEntry: string | ModelLike | null | undefined): string {
  const raw = typeof modelOrEntry === 'string'
    ? modelOrEntry
    : (modelOrEntry?.model || modelOrEntry?.id || modelOrEntry?.label || '');
  let id = String(raw).trim().toLowerCase();
  // Strip cross-provider route prefix (`gemini:`, `copilot:`) or OpenRouter/vendor org prefix (`openai/`, `anthropic/`, `google/`).
  id = id.replace(/^(?:claude|codex|gemini|copilot|openai|anthropic|google|deepseek|moonshot|zhipu|x-ai|meta-llama|qwen)[:/]/, '');
  // Strip BenchLeader `@effort` suffix and parenthetical / middle-dot effort labels.
  id = id.replace(/@[a-z0-9._-]+$/, '').replace(/\s*·\s*antigravity\b/g, ' ').replace(/[()·]/g, ' ');
  id = id.replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  for (let i = 0; i < 3; i++) {
    id = id.replace(/-(none|minimal|low|medium|high|xhigh|max|ultra|thinking|reasoning|preview|latest|default|unknown|\d{8})$/, '');
  }
  if (id.startsWith('claude-')) id = id.replace(/(\d)\.(\d)/g, '$1-$2');
  else if (/^(?:gpt|gemini)-\d+-\d+(?=-|$)/.test(id)) id = id.replace(/^(gpt|gemini)-(\d+)-(\d+)(?=-|$)/, '$1-$2.$3');
  return ALIASES[id] || id;
}

/** Extracts `{ family, effort }` from any benchmark publisher model string (e.g. `claude-fable-5-2@max`, `GPT-6.2 Astra · xhigh`). */
function parseModelVariant(name: unknown, explicitEffort = ''): { family: string; effort: string } {
  const effort = extractEffort({ effort: explicitEffort }) || extractEffort(String(name || ''));
  return { family: normalizeBenchmarkId(String(name || '')), effort };
}

const num = (v: unknown, min: number, max: number): number | null => (v != null && v !== '' && Number.isFinite(Number(v)) ? Math.max(min, Math.min(max, Number(v))) : null);

function sanitizeRow(row: unknown): BenchmarkRow | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  const intelligence = num(r.intelligence, 0, 100);
  const coding = num(r.coding, 0, 100);
  const terminal = num(r.terminal, 0, 100);
  const frontend = num(r.frontend, 800, 2600);
  const pricePerMtok = num(r.pricePerMtok, 0, 1000);
  const speed: SpeedTier | null = typeof r.speed === 'string' && ['fast', 'medium', 'slow'].includes(r.speed) ? (r.speed as SpeedTier) : null;
  if (intelligence == null && coding == null && terminal == null && frontend == null && pricePerMtok == null && !speed) return null;
  const out: BenchmarkRow = {};
  if (intelligence != null) out.intelligence = intelligence;
  if (coding != null) out.coding = coding;
  if (terminal != null) out.terminal = terminal;
  if (frontend != null) out.frontend = frontend;
  if (pricePerMtok != null) out.pricePerMtok = pricePerMtok;
  if (speed) out.speed = speed;
  if (typeof r.summary === 'string' && r.summary) out.summary = r.summary.slice(0, 140);
  return out;
}

// Live metric registry. `s` (0..100) is relative to the fetched population: 0 = median, 100 = leader.
const METRICS: Readonly<Record<string, MetricDefinition>> = Object.freeze({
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
  bl_index:         { label: 'BenchLeader', unit: '', source: 'BenchLeader' },
  bl_reasoning:     { label: 'BL-Reasoning', unit: '', source: 'BenchLeader' },
  bl_coding:        { label: 'BL-Coding', unit: '', source: 'BenchLeader' },
  bl_agentic:       { label: 'BL-Agentic', unit: '', source: 'BenchLeader' },
  bl_math:          { label: 'BL-Math', unit: '', source: 'BenchLeader' },
  bl_knowledge:     { label: 'BL-Knowledge', unit: '', source: 'BenchLeader' },
  frontierswe:      { label: 'FrontierSWE', unit: '%', source: 'Epoch AI' },
  frontiercode:     { label: 'FrontierCode', unit: '%', source: 'Epoch AI' },
  scicode:          { label: 'SciCode', unit: '%', source: 'Epoch AI' },
  apex_agents:      { label: 'APEX-Agents', unit: '%', source: 'Epoch AI' },
  cad:              { label: 'BenchCAD-2.1', unit: '%', source: 'BenchCAD 2.1' },
  ee:               { label: 'EEBench', unit: '%', source: 'EEBench (atopile)' },
  pcb:              { label: 'PCBBench', unit: '%', source: 'PCBBench' },
  spatial_3d:       { label: 'Spline-3D', unit: '', source: 'Spline Arena' },
  design_3d:        { label: 'DesignArena-3D', unit: '', source: 'Design Arena (llm.ing)' },
  gamedev:          { label: 'DesignArena-GameDev', unit: '', source: 'Design Arena (llm.ing)' },
  design_ui:        { label: 'DesignArena-UI', unit: '', source: 'Design Arena (llm.ing)' },
  dataviz:          { label: 'DesignArena-DataViz', unit: '', source: 'Design Arena (llm.ing)' },
});

// A live axis nobody has data for falls back to the closest bundled axis.
const FALLBACK: Readonly<Record<string, string>> = Object.freeze({
  webdev: 'frontend', cursorbench: 'coding', arena_coding: 'coding', agentic: 'terminal',
  arena_overall: 'intelligence', hard_prompts: 'intelligence', expert: 'intelligence',
  bl_index: 'intelligence', bl_reasoning: 'intelligence', bl_coding: 'coding', bl_agentic: 'terminal',
  bl_math: 'intelligence', bl_knowledge: 'intelligence', frontierswe: 'coding', frontiercode: 'coding',
  scicode: 'intelligence', apex_agents: 'intelligence', cad: 'coding', ee: 'coding', pcb: 'coding',
  spatial_3d: 'frontend', design_3d: 'frontend', gamedev: 'coding', design_ui: 'frontend', dataviz: 'frontend',
});

// Task focus -> benchmark weights. Missing axes are skipped and the remaining weights renormalized.
const FOCUS: Readonly<Record<string, FocusDefinition>> = Object.freeze({
  visual:   { label: 'Visual design and UI', weights: { webdev: 0.35, design_ui: 0.15, coding: 0.15, arena_coding: 0.05, intelligence: 0.10, vision: 0.10, speed: 0.10 } },
  backend:  { label: 'Backend and debugging', weights: { terminal: 0.25, frontierswe: 0.15, coding: 0.20, cursorbench: 0.10, bl_coding: 0.10, bl_agentic: 0.05, arena_coding: 0.05, intelligence: 0.05, speed: 0.05 } },
  build:    { label: 'New builds and features', weights: { coding: 0.20, frontierswe: 0.15, frontiercode: 0.10, cursorbench: 0.10, intelligence: 0.15, bl_agentic: 0.10, arc_agi_2: 0.05, terminal: 0.05, webdev: 0.10 } },
  devops:   { label: 'Build, deploy and setup', weights: { terminal: 0.35, bl_agentic: 0.15, agentic: 0.15, coding: 0.15, cursorbench: 0.10, intelligence: 0.05, speed: 0.05 } },
  security: { label: 'Security', weights: { security: 0.30, terminal: 0.20, coding: 0.15, hard_prompts: 0.15, intelligence: 0.15, cursorbench: 0.05 } },
  cad:      { label: 'Mechanical and parametric CAD', weights: { cad: 0.45, engineering: 0.15, spatial_3d: 0.10, coding: 0.15, intelligence: 0.10, bl_reasoning: 0.05 } },
  pcb:      { label: 'PCB design and electronics', weights: { pcb: 0.35, ee: 0.35, engineering: 0.10, coding: 0.10, intelligence: 0.10 } },
  '3d':     { label: '3D scenes and spatial', weights: { spatial_3d: 0.35, design_3d: 0.30, webdev: 0.15, vision: 0.10, coding: 0.10 } },
  gamedev:  { label: 'Game development', weights: { gamedev: 0.40, design_3d: 0.15, webdev: 0.15, coding: 0.15, bl_coding: 0.10, intelligence: 0.05 } },
  research: { label: 'Research and lookup', weights: { search: 0.25, factuality: 0.20, science: 0.15, expert: 0.10, intelligence: 0.10, speed: 0.20 } },
  planning: { label: 'Planning and ideas', weights: { hard_prompts: 0.20, bl_reasoning: 0.15, arc_agi_2: 0.15, intelligence: 0.15, strategy: 0.15, apex_agents: 0.10, multi_turn: 0.05, speed: 0.05 } },
  writing:  { label: 'Writing and documentation', weights: { writing: 0.30, instructions: 0.25, long_query: 0.10, documents: 0.10, arena_overall: 0.10, speed: 0.15 } },
  language: { label: 'Language and translation', weights: { language: 0.40, multilingual: 0.15, writing: 0.15, instructions: 0.15, speed: 0.15 } },
  math:     { label: 'Math', weights: { math: 0.30, bl_math: 0.20, arena_math: 0.20, science: 0.10, intelligence: 0.10, arc_agi_2: 0.10 } },
  study:    { label: 'Studying and science', weights: { science: 0.20, scicode: 0.15, expert: 0.15, arena_science: 0.15, bl_knowledge: 0.10, factuality: 0.10, instructions: 0.05, intelligence: 0.10 } },
  legal:    { label: 'Legal', weights: { legal: 0.30, arena_legal: 0.25, apex_agents: 0.20, factuality: 0.10, instructions: 0.10, intelligence: 0.05 } },
  medical:  { label: 'Medicine and health', weights: { medical: 0.35, arena_medical: 0.30, factuality: 0.15, science: 0.10, intelligence: 0.10 } },
  finance:  { label: 'Finance and business', weights: { finance: 0.25, arena_business: 0.20, apex_agents: 0.20, economics: 0.10, math: 0.10, factuality: 0.05, intelligence: 0.10 } },
  data:     { label: 'Data analysis', weights: { dataviz: 0.20, coding: 0.20, intelligence: 0.20, arena_math: 0.15, math: 0.10, cursorbench: 0.05, speed: 0.10 } },
  general:  { label: 'General', weights: { bl_index: 0.25, arena_overall: 0.25, intelligence: 0.15, coding: 0.10, instructions: 0.05, speed: 0.20 } },
});
const CATEGORY_WEIGHTS: Readonly<Record<string, Readonly<Record<string, number>>>> = Object.freeze(Object.fromEntries(Object.entries(FOCUS).map(([id, f]) => [id, f.weights])));

// Router task-profile purpose -> focus. Custom profiles whose id is a focus id map to it directly.
const PURPOSE_FOCUS: Readonly<Record<string, string>> = Object.freeze({ visual: 'visual', backend: 'backend', build: 'build', information: 'research', unspecified: 'general' });

// `word*` matches a prefix. Domain focuses beat task profiles; secondary focuses only refine an unspecified purpose.
const kw = (words: string[]): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.map((w) => w.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*$/, '[\\p{L}\\p{N}]*')).join('|')})(?![\\p{L}\\p{N}])`, 'iu');
const DOMAIN_FOCUS: ReadonlyArray<readonly [string, RegExp]> = Object.freeze([
  ['security', kw(['security', 'vulnerab*', 'exploit*', 'cve', 'xss', 'csrf', 'sql injection', 'pentest*', 'malware', 'threat model', 'sicherheitslücke*', 'schwachstelle*'])],
  ['cad', kw(['cad', 'build123d', 'cadquery', 'openscad', 'freecad', 'solidworks', 'parametric', '3mf', 'stl', 'step file', 'extrude*', 'fillet*', 'chamfer*', '3d print*', 'cnc', 'konstruktion*'])],
  ['pcb', kw(['pcb', 'kicad', 'gerber*', 'schematic*', 'spice', 'circuit*', 'atopile', 'drc', 'erc', 'mosfet*', 'microcontroller', 'stm32', 'esp32', 'buck converter', 'schaltplan', 'platine*'])],
  ['3d', kw(['3d scene', 'three.js', 'threejs', 'webgl', 'webgpu', 'blender', 'spline', 'shader*', 'glsl', 'wgsl', 'raymarch*'])],
  ['gamedev', kw(['gamedev', 'game dev', 'godot', 'unity', 'unreal', 'pygame', 'phaser', 'tilemap', 'physics engine', 'spielentwickl*'])],
  ['legal', kw(['legal', 'lawyer', 'law firm', 'court', 'gdpr', 'dsgvo', 'terms of service', 'privacy policy', 'impressum', 'datenschutzerklärung', 'vertrag*', 'anwalt', 'rechtlich*'])],
  ['medical', kw(['medical', 'medicine', 'healthcare', 'diagnos*', 'symptom*', 'clinical', 'patient*', 'medizin*', 'arzt', 'krankheit*'])],
  ['finance', kw(['finance', 'financial', 'accounting', 'invoice*', 'budget*', 'tax', 'taxes', 'bookkeeping', 'revenue', 'steuer*', 'rechnung*', 'buchhaltung', 'finanz*'])],
  ['math', kw(['math', 'maths', 'mathematics', 'equation*', 'integral*', 'derivative*', 'theorem*', 'probability', 'statistics', 'statistical', 'algebra', 'calculus', 'mathe', 'gleichung*', 'beweis*'])],
  ['language', kw(['translate', 'translation*', 'übersetz*', 'grammar', 'grammatik', 'proofread*', 'rechtschreib*'])],
  ['data', kw(['spreadsheet*', 'csv', 'excel', 'pandas', 'dataframe*', 'data analysis', 'datenanalyse', 'pivot table', 'dataviz', 'chart*'])],
]);
const SECONDARY_FOCUS: ReadonlyArray<readonly [string, RegExp]> = Object.freeze([
  ['devops', kw(['deploy*', 'docker*', 'kubernetes', 'github actions', 'ci pipeline', 'wrangler', 'nginx', 'shell script', 'bash script', 'install*', 'setup', 'set up'])],
  ['writing', kw(['draft', 'email', 'e-mail', 'blog', 'article', 'readme', 'documentation', 'summarize', 'summary', 'meeting notes', 'minutes', 'protokoll', 'cover letter', 'anschreiben', 'essay', 'newsletter', 'zusammenfass*'])],
  ['study', kw(['study', 'exam', 'lecture', 'flashcard*', 'anki', 'homework', 'physics', 'chemistry', 'biology', 'lernen', 'prüfung', 'klausur', 'vorlesung'])],
  ['planning', kw(['plan', 'planning', 'roadmap', 'strategy', 'brainstorm*', 'idea', 'ideas', 'proposal', 'konzept', 'ideen', 'strategie'])],
  ['research', kw(['research', 'look up', 'find out', 'compare', 'sources', 'recherch*', 'vergleich*'])],
]);

/** Picks the benchmark focus for a request: specific domains first, then the task profile, then softer cues. */
function benchmarkFocus(prompt: unknown, purpose = 'unspecified'): string {
  const text = String(prompt || '');
  const domain = DOMAIN_FOCUS.find(([, re]) => re.test(text));
  if (domain) return domain[0];
  if (FOCUS[purpose]) return purpose;
  if (PURPOSE_FOCUS[purpose] && purpose !== 'unspecified') return PURPOSE_FOCUS[purpose];
  return SECONDARY_FOCUS.find(([, re]) => re.test(text))?.[0] || 'general';
}

const focusOf = (focus?: string | null, purpose?: string): string => (focus && FOCUS[focus] ? focus : purpose && FOCUS[purpose] ? purpose : (purpose ? PURPOSE_FOCUS[purpose] : undefined) || 'general');

function focusWeights(focus: string, { screenshot = false, difficulty = 0.5 }: { screenshot?: boolean; difficulty?: number } = {}): Record<string, number> {
  const weights: Record<string, number> = { ...(FOCUS[focus] || FOCUS.general).weights };
  if (screenshot) { weights.screenshot_to_ui = (weights.screenshot_to_ui || 0) + 0.15; weights.vision = (weights.vision || 0) + 0.10; }
  // Trivial requests prefer fast models.
  if (difficulty <= 0.3 && focus !== 'research') weights.speed = (weights.speed || 0) + 0.25;
  return weights;
}

function sanitizeMetrics(metrics: unknown): Record<string, MetricScore> | null {
  if (!metrics || typeof metrics !== 'object') return null;
  const out: Record<string, MetricScore> = {};
  for (const [key, raw] of Object.entries(metrics as Record<string, unknown>)) {
    if (!METRICS[key]) continue;
    const obj = raw && typeof raw === 'object' ? (raw as { v?: unknown; s?: unknown }) : null;
    const v = num(obj ? obj.v : raw, -1e6, 1e6);
    const s = num(obj ? obj.s ?? obj.v : raw, 0, 100);
    if (v != null && s != null) out[key] = { v, s };
  }
  return Object.keys(out).length ? out : null;
}

function sanitizeEfforts(efforts: unknown): Record<string, Record<string, MetricScore>> | null {
  if (!efforts || typeof efforts !== 'object') return null;
  const out: Record<string, Record<string, MetricScore>> = {};
  for (const [effort, raw] of Object.entries(efforts as Record<string, unknown>)) {
    const key = String(effort).toLowerCase();
    if (!(EFFORTS as readonly string[]).includes(key)) continue;
    const clean = sanitizeMetrics((raw as { metrics?: unknown } | null | undefined)?.metrics || raw);
    if (clean) out[key] = clean;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Looks up third-party benchmark metrics for a discovered model entry.
 * Returns null for unknown/synthetic ids so unit tests and custom unknown models keep clean fallback behavior.
 */
function benchmarkFor(modelOrEntry: string | ModelLike | null | undefined, overrides: Record<string, BenchmarkRow> | null = null): ResolvedBenchmark | null {
  const rawId = typeof modelOrEntry === 'string' ? modelOrEntry : (modelOrEntry?.id || '');
  const norm = normalizeBenchmarkId(modelOrEntry);
  const labelNorm = typeof modelOrEntry === 'object' && modelOrEntry?.label ? normalizeBenchmarkId(modelOrEntry.label) : '';
  const candidates = [rawId, norm, labelNorm].filter(Boolean);

  let base: BenchmarkRow | null = null;
  let source = 'bundled';
  let matchedKey = norm;
  let metrics: Record<string, MetricScore> | null = null;
  let efforts: Record<string, Record<string, MetricScore>> | null = null;
  for (const key of candidates) {
    if (BENCHMARKS[key]) { base = { ...BENCHMARKS[key] }; matchedKey = key; break; }
  }
  if (overrides && typeof overrides === 'object') {
    for (const key of candidates) {
      const row = overrides[key];
      if (!row || typeof row !== 'object') continue;
      const clean = sanitizeRow(row);
      const live = sanitizeMetrics(row.metrics);
      const liveEfforts = sanitizeEfforts(row.efforts);
      if (!clean && !live && !liveEfforts) continue;
      if (clean) {
        base = { ...(base || {}), ...Object.fromEntries(Object.entries(clean).filter(([, v]) => v != null)) };
        source = row.source || 'override';
      }
      metrics = live;
      efforts = liveEfforts;
      matchedKey = key;
      break;
    }
  }
  if (!base && !metrics && !efforts) return null;
  base ||= {};

  const effort = extractEffort(modelOrEntry);
  // Exact reasoning-effort scores override the family-best metric when published for this effort tier.
  const mergedMetrics: Record<string, MetricScore> = { ...(metrics || {}), ...(effort && efforts?.[effort] ? efforts[effort] : {}) };
  const delta = effort ? (EFFORT_DELTA[effort] ?? 0) : 0;
  const nudge = (val: number | undefined, scale = 1, max = 100): number | null => (val == null ? null : Number(Math.max(0, Math.min(max, val + delta * scale)).toFixed(1)));
  return {
    key: matchedKey,
    source,
    effort: effort || null,
    intelligence: nudge(base.intelligence, 0.7, 100),
    coding: nudge(base.coding, 0.8, 100),
    terminal: nudge(base.terminal, 0.6, 100),
    frontend: base.frontend == null ? null : Math.round(base.frontend + delta * 5),
    pricePerMtok: base.pricePerMtok ?? null,
    speed: base.speed || (Object.keys(base).length ? 'medium' : null),
    summary: base.summary || '',
    metrics: mergedMetrics,
  };
}

// Normalize the bundled scales onto 0..100 for category weighting.
const LEGACY_NORM: Readonly<Record<LegacyAxis, (v: number) => number>> = Object.freeze({
  intelligence: (v: number) => Math.max(0, Math.min(100, ((v - 30) / 40) * 100)),
  coding: (v: number) => Math.max(0, Math.min(100, v)),
  terminal: (v: number) => Math.max(0, Math.min(100, ((v - 30) / 42) * 100)),
  frontend: (v: number) => Math.max(0, Math.min(100, ((v - 1500) / 360) * 100)),
});

function isLegacyAxis(axis: string): axis is LegacyAxis {
  return axis === 'intelligence' || axis === 'coding' || axis === 'terminal' || axis === 'frontend';
}

/** `{ value, score }` for one axis, without fallback. */
function axisValue(b: ResolvedBenchmark | null | undefined, axis: string): { value: number | SpeedTier; score: number } | null {
  if (!b) return null;
  if (axis === 'speed') return b.speed ? { value: b.speed, score: SPEED_SCORE[b.speed] ?? SPEED_SCORE.medium } : null;
  if (isLegacyAxis(axis)) {
    const val = b[axis];
    return val == null ? null : { value: val, score: LEGACY_NORM[axis](val) };
  }
  const m = b.metrics?.[axis];
  return m ? { value: m.v, score: m.s } : null;
}
const resolveAxis = (b: ResolvedBenchmark | null | undefined, axis: string): { value: number | SpeedTier; score: number } | null => axisValue(b, axis) || (FALLBACK[axis] ? axisValue(b, FALLBACK[axis]) : null);

const formatValue = (axis: string, value: number | SpeedTier): string => {
  if (axis === 'speed') return String(value);
  const unit = METRICS[axis]?.unit || '';
  return `${unit === '%' ? Number(value).toFixed(1) : Math.round(Number(value))}${unit}`;
};

/** Focus axes (heaviest first) that at least one model has data for; a fallback axis stands in when nobody has the live one. */
function tableAxes(benches: Array<ResolvedBenchmark | null>, weights: Record<string, number>, max: number): string[] {
  const axes: string[] = [];
  for (const [axis] of Object.entries(weights).filter(([a, w]) => a !== 'speed' && w > 0).sort((x, y) => y[1] - x[1])) {
    const direct = benches.some((b) => axisValue(b, axis));
    const use = direct ? axis : FALLBACK[axis] && benches.some((b) => axisValue(b, FALLBACK[axis])) ? FALLBACK[axis] : null;
    if (use && !axes.includes(use)) axes.push(use);
    if (axes.length >= max) break;
  }
  return axes;
}

/** All available benchmark axes that at least one model has data for (no local task pre-classification). */
function allTableAxes(benches: Array<ResolvedBenchmark | null>): string[] {
  return Object.keys(METRICS).filter((axis) => benches.some((b) => axisValue(b, axis)));
}

const CORE_AXES = ['intelligence', 'coding', 'terminal', 'frontend'];

/** Compact one-line benchmark summary for a single candidate's description sent to Clef/Groq. */
function benchmarkBrief(
  model: string | ModelLike,
  { quotaPct = null, overrides = null, focus = 'general', screenshot = false }: {
    quotaPct?: number | null;
    overrides?: Record<string, BenchmarkRow> | null;
    focus?: string | null;
    screenshot?: boolean;
  } = {},
): string {
  const b = benchmarkFor(model, overrides);
  const parts: string[] = [];
  if (b) {
    const axes = focus == null
      ? CORE_AXES.filter((a) => axisValue(b, a))
      : tableAxes([b], focusWeights(focusOf(focus), { screenshot }), 4);
    const scores = axes.map((a) => {
      const r = axisValue(b, a)!;
      return `${METRICS[a].label} ${formatValue(a, r.value)}`;
    });
    if (scores.length) parts.push(`Benchmarks: ${scores.join(', ')}`);
    if (b.speed) parts.push(`speed ${b.speed}`);
  }
  if (typeof quotaPct === 'number' && Number.isFinite(quotaPct)) parts.push(`quota ${Math.round(quotaPct)}% left`);
  return parts.join('; ');
}

/**
 * Objective, easy-to-read table handed to Clef / Groq: only eligible candidates plus real remaining quota.
 * When `focus` is null (Clef), includes every available benchmark column so Clef classifies the task itself.
 */
function benchmarkTable(
  models: Array<ModelLike & { id: string }> | null | undefined,
  { quotaPctFor = () => null, overrides = null, focus = 'general', screenshot = false, maxColumns = 5 }: {
    quotaPctFor?: (model: ModelLike & { id: string }) => number | null;
    overrides?: Record<string, BenchmarkRow> | null;
    focus?: string | null;
    screenshot?: boolean;
    maxColumns?: number;
  } = {},
): BenchmarkTableResult | null {
  const list = models || [];
  const benches = list.map((m) => benchmarkFor(m, overrides));
  if (!benches.some(Boolean)) return null;
  const id = focus == null ? null : focusOf(focus);
  const axes = id == null ? allTableAxes(benches) : tableAxes(benches, focusWeights(id, { screenshot }), maxColumns);
  const header = ['Model', ...axes.map((a) => METRICS[a].label), 'Speed', 'Cost', 'Quota-Left'].join(' | ');
  const lines = list.map((m, i) => {
    const b = benches[i];
    const q = quotaPctFor(m);
    const cells = axes.map((a) => { const r = axisValue(b, a); return r ? formatValue(a, r.value) : '-'; });
    return [m.id, ...cells, b?.speed || '-', costLabel(m, overrides), typeof q === 'number' && Number.isFinite(q) ? `${Math.round(q)}%` : 'unknown'].join(' | ');
  });
  return {
    verified: VERIFIED,
    ...(id ? { focus: FOCUS[id].label } : {}),
    sources: [...new Set(axes.map((a) => METRICS[a].source))],
    note: 'Higher is better; "-" means no published result, not zero. Arena columns are Elo ratings, % columns are accuracy. Cost is the relative price of a turn (x1 = cheapest tier, lower is better); derived from live blended API pricing when available and nudged by reasoning effort.',
    table: [header, ...lines].join('\n'),
  };
}

/** Relative price of a turn: live blended API price ($1.50/M = x1) when known, else light 1 / standard 3 / premium 5, nudged by reasoning effort. */
const COST_TIERS: ReadonlyArray<readonly [RegExp, number]> = [[/opus|fable|astra|neon|carbon|-pro\b/, 5], [/haiku|flash|luna/, 1]];
function modelCost(model: string | ModelLike, overrides: Record<string, BenchmarkRow> | null = null): number {
  const effort = extractEffort(model);
  const delta = EFFORT_DELTA[effort] ?? 0;
  const b = overrides ? benchmarkFor(model, overrides) : null;
  if (b && b.pricePerMtok !== null && Number.isFinite(b.pricePerMtok) && b.pricePerMtok > 0) {
    const base = b.pricePerMtok / 1.5;
    return Math.max(0.2, Number((base * (1 + 0.08 * delta)).toFixed(1)));
  }
  const id = normalizeBenchmarkId(model);
  const tier = COST_TIERS.find(([re]) => re.test(id))?.[1] ?? 3;
  return tier + 0.3 * delta;
}
const costLabel = (model: string | ModelLike, overrides: Record<string, BenchmarkRow> | null = null): string => `x${Number(modelCost(model, overrides).toFixed(1))}`;

/**
 * Objective 0..100 fit score for a model on a given task focus (or router purpose), difficulty (0..1), and remaining quota (%).
 * Returns null if the model has no benchmark data.
 */
function categoryFitScore(
  model: string | ModelLike,
  { purpose = 'unspecified', focus = null, difficulty = 0.5, quotaPct = null, overrides = null, screenshot = false }: {
    purpose?: string;
    focus?: string | null;
    difficulty?: number;
    quotaPct?: number | null;
    overrides?: Record<string, BenchmarkRow> | null;
    screenshot?: boolean;
  } = {},
): number | null {
  const b = benchmarkFor(model, overrides);
  if (!b) return null;
  const id = focusOf(focus, purpose);
  let weighted = 0;
  let totalWeight = 0;
  let measured = false;
  for (const [axis, w] of Object.entries(focusWeights(id, { screenshot, difficulty }))) {
    const r = w > 0 ? resolveAxis(b, axis) : null;
    if (r) { weighted += r.score * w; totalWeight += w; measured ||= axis !== 'speed'; }
  }
  // Speed alone says nothing about quality: without a benchmark result for this focus the model has no fit score.
  if (!measured) return null;
  let score = weighted / totalWeight;

  // Quota health modulation: keep high-capability models ahead when healthy, gently steer away as quota gets tight.
  if (typeof quotaPct === 'number' && Number.isFinite(quotaPct)) {
    if (quotaPct <= 0) score -= 100;
    else if (quotaPct < 15) score -= 18;
    else if (quotaPct < 30) score -= (30 - quotaPct) * 0.4;
  }
  return Number(score.toFixed(2));
}

/**
 * Scores `[{ family, effort?, metric, value }]` against each metric's family-level population (0 = median, 100 = leader).
 * Keeps the best variant per family in `metrics` for fallback, and preserves per-effort measurements in `efforts[effort]`.
 */
function scorePopulation(entries: PopulationEntry[]): Record<string, PopulationFamilyResult> {
  const bestFamily = new Map<string, PopulationEntry>();
  const bestEffort = new Map<string, PopulationEntry & { effort: string }>();
  for (const e of entries) {
    if (!e.family || !Number.isFinite(e.value) || /fallback/.test(e.family)) continue;
    const fKey = `${e.metric}\u0000${e.family}`;
    const existingFamily = bestFamily.get(fKey);
    if (!existingFamily || existingFamily.value < e.value) bestFamily.set(fKey, e);
    const effort = e.effort && (EFFORTS as readonly string[]).includes(String(e.effort).toLowerCase()) ? String(e.effort).toLowerCase() : '';
    if (effort) {
      const eKey = `${e.metric}\u0000${e.family}\u0000${effort}`;
      const existingEffort = bestEffort.get(eKey);
      if (!existingEffort || existingEffort.value < e.value) bestEffort.set(eKey, { ...e, effort });
    }
  }
  const byMetric = new Map<string, PopulationEntry[]>();
  for (const e of bestFamily.values()) {
    let bucket = byMetric.get(e.metric);
    if (!bucket) {
      bucket = [];
      byMetric.set(e.metric, bucket);
    }
    bucket.push(e);
  }
  const bounds = new Map<string, { median: number; max: number }>();
  const out: Record<string, PopulationFamilyResult> = {};
  const toScore = (value: number, { median, max }: { median: number; max: number }): number => Math.round(max > median ? Math.max(0, Math.min(100, ((value - median) / (max - median)) * 100)) : 100);
  for (const [metric, list] of byMetric) {
    const sorted = list.map((e) => e.value).sort((a, b) => a - b);
    const stat = { median: sorted[Math.floor((sorted.length - 1) / 2)], max: sorted[sorted.length - 1] };
    bounds.set(metric, stat);
    for (const e of list) {
      out[e.family] ||= { metrics: {} };
      out[e.family].metrics[metric] = { v: Number(e.value.toFixed(3)), s: toScore(e.value, stat) };
    }
  }
  for (const e of bestEffort.values()) {
    const stat = bounds.get(e.metric);
    if (!stat) continue;
    out[e.family] ||= { metrics: {} };
    out[e.family].efforts ||= {};
    out[e.family].efforts![e.effort] ||= {};
    out[e.family].efforts![e.effort][e.metric] = { v: Number(e.value.toFixed(3)), s: toScore(e.value, stat) };
  }
  return out;
}

const AA_METRICS: Readonly<Record<string, string>> = Object.freeze({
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
const pct = (v: unknown): unknown => (v != null && Number(v) <= 1 ? Number(v) * 100 : v);

/** Parses Artificial Analysis Data API v2 responses (`{ data: [...] }`) into Clanker's override map. */
function parseArtificialAnalysisResponse(payload: AAPayloadLike | AAItemLike[] | null | undefined): Record<string, BenchmarkRow> {
  const list: AAItemLike[] = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
  const rows: Record<string, BenchmarkRow> = {};
  const entries: PopulationEntry[] = [];
  for (const item of list) {
    const { family: slug, effort } = parseModelVariant(item?.slug || item?.name || '', item?.reasoning_effort || '');
    if (!slug) continue;
    const evals = item?.evaluations || {};
    const intelligence = evals.artificial_analysis_intelligence_index ?? evals.intelligence_index;
    const coding = evals.artificial_analysis_coding_index ?? evals.coding_index;
    const terminal = evals.terminalbench_hard ?? evals.terminal_bench_hard ?? evals.terminal_bench;
    const tps = Number(item?.performance_v3?.mean_output_tokens_per_second ?? item?.performance?.median_output_tokens_per_second ?? item?.median_output_tokens_per_second);
    const speed: SpeedTier | undefined = Number.isFinite(tps) && tps > 0 ? (tps >= 85 ? 'fast' : tps >= 40 ? 'medium' : 'slow') : undefined;
    const pricePerMtok = num(item?.pricing?.price_1m_blended_3_to_1 ?? item?.price_1m_blended_3_to_1, 0, 1000);
    const existing: Partial<BundledBenchmarkRow> = BENCHMARKS[slug] || {};
    const row = sanitizeRow({
      intelligence: intelligence ?? existing.intelligence,
      coding: coding != null ? pct(coding) : existing.coding,
      terminal: terminal != null ? pct(terminal) : existing.terminal,
      frontend: existing.frontend,
      pricePerMtok: pricePerMtok ?? undefined,
      speed: speed || existing.speed,
      summary: existing.summary,
    });
    // Several AA variants (e.g. reasoning on/off) share a family; keep the strongest.
    if (row && (!rows[slug] || (row.intelligence ?? 0) > (rows[slug].intelligence ?? 0))) rows[slug] = { ...row, source: 'artificial-analysis-live' };
    for (const [metric, field] of Object.entries(AA_METRICS)) {
      const value = Number(metric === 'long_context' ? pct(evals[field]) : evals[field]);
      if (evals[field] != null && Number.isFinite(value)) entries.push({ family: slug, effort, metric, value });
    }
  }
  const scored = scorePopulation(entries);
  for (const [slug, { metrics, efforts }] of Object.entries(scored)) {
    rows[slug] = { ...(rows[slug] || {}), metrics, ...(efforts ? { efforts } : {}) };
  }
  return rows;
}

async function fetchArtificialAnalysis(apiKey: string, fetchImpl: typeof fetch = globalThis.fetch): Promise<Record<string, BenchmarkRow> | null> {
  if (!apiKey || typeof fetchImpl !== 'function') return null;
  const data: AAItemLike[] = [];
  for (let page = 1; page <= 5; page++) {
    const response = await fetchImpl(page === 1 ? AA_API_URL : `${AA_API_URL}?page=${page}`, {
      headers: { 'x-api-key': apiKey, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`Artificial Analysis API HTTP ${response.status}`);
    const payload = (await response.json()) as AAPayloadLike | AAItemLike[];
    const items = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
    data.push(...items);
    const p = (!Array.isArray(payload) && (payload?.pagination || payload?.meta)) || {};
    const more = p.has_more === true || p.has_next === true || Boolean(p.next_page || p.next) || Number(p.total_pages) > page;
    if (!more || !items.length) break;
  }
  return parseArtificialAnalysisResponse({ data });
}

/** Reads an optional user/AI-edited JSON override file (`<session>/routing-benchmarks.json`). */
function loadOverrideFile(file: string | null | undefined): Record<string, BenchmarkRow> {
  if (!file) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { models?: Record<string, unknown> } & Record<string, unknown>;
    const entries = raw?.models && typeof raw.models === 'object' ? raw.models : raw;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return {};
    const out: Record<string, BenchmarkRow> = {};
    for (const [id, row] of Object.entries(entries)) {
      const r = row as { metrics?: unknown; efforts?: unknown } | null | undefined;
      const clean = sanitizeRow(row);
      const metrics = sanitizeMetrics(r?.metrics);
      const efforts = sanitizeEfforts(r?.efforts);
      if (clean || metrics || efforts) {
        out[normalizeBenchmarkId(id) || id] = {
          ...(clean || {}),
          ...(metrics ? { metrics } : {}),
          ...(efforts ? { efforts } : {}),
          source: 'custom',
        };
      }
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
  WEEKLY_FEED_MAX_AGE_MS,
  FOCUS,
  METRICS,
  SOURCES,
  VERIFIED,
  benchmarkBrief,
  benchmarkFocus,
  benchmarkFor,
  benchmarkTable,
  costLabel,
  extractEffort,
  modelCost,
  categoryFitScore,
  fetchArtificialAnalysis,
  loadOverrideFile,
  normalizeBenchmarkId,
  parseArtificialAnalysisResponse,
  parseModelVariant,
  scorePopulation,
};
