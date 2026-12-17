'use strict';

// Adaptive scaffolding policy composer, anonymized local JSONL telemetry logger,
// and sunset audit engine for Clanker Controller.
// Mirrors `core/clanker-core/src/scaffolding.rs` bit-for-bit (including deterministic
// FNV-1a 64-bit + SplitMix64 holdout selection) with optional `clankerd` RPC delegation.

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

const { benchmarkFor, normalizeBenchmarkId } = require('./model-benchmarks.ts') as {
  benchmarkFor: (
    modelOrEntry: string | ModelLike | null | undefined,
    overrides?: Record<string, BenchmarkRowLike> | null,
  ) => ResolvedBenchmarkLike | null;
  normalizeBenchmarkId: (modelOrEntry: string | ModelLike | null | undefined) => string;
};

const { getDomainLens } = require('./domains/index.ts') as {
  getDomainLens: (id: unknown) => DomainLensLike;
};

type CapabilityBand = 'T1' | 'T2' | 'T3';
type Arm = 'hinted' | 'holdout';
type AuditVerdict = 'PRUNE' | 'LOWER_MAX_BAND' | 'REWRITE' | 'EXPIRED_UNMEASURED' | 'KEEP';

interface ModelLike {
  id?: string;
  model?: string;
  label?: string;
  effort?: string;
}

interface BenchmarkRowLike {
  intelligence?: number;
  coding?: number;
  terminal?: number;
  frontend?: number;
  pricePerMtok?: number;
  speed?: 'fast' | 'medium' | 'slow';
  summary?: string;
  source?: string;
  metrics?: Record<string, { v: number; s: number }>;
  efforts?: Record<string, Record<string, { v: number; s: number }>>;
}

interface ResolvedBenchmarkLike {
  key: string;
  source: string;
  effort: string | null;
  intelligence: number | null;
  coding: number | null;
  terminal: number | null;
  frontend: number | null;
  pricePerMtok: number | null;
  speed: 'fast' | 'medium' | 'slow' | null;
  summary: string;
  metrics: Record<string, { v: number; s: number }>;
}

interface DomainLensLike {
  id: string;
  label: string;
  benchmarkFocus: string;
  defaultVisuals: string[];
  suppressCapabilities: string[];
  preferredSkills: string[];
  maxSkills: number;
  lensNote: string;
}

interface SunsetWhen {
  naturalAdoptionRate?: number;
  minSampleTurns?: number;
  natural_adoption_rate?: number;
  min_sample_turns?: number;
}

interface ScaffoldingRuleInput {
  id: string;
  tier?: string;
  domains?: string[];
  minBand?: CapabilityBand;
  maxBand?: CapabilityBand;
  min_band?: CapabilityBand;
  max_band?: CapabilityBand;
  trigger?: string;
  tokenCost?: number;
  token_cost?: number;
  text?: string;
  fallbackAboveMax?: string;
  fallback_above_max?: string;
  pointerText?: string;
  pointer_text?: string;
  pointerTokenCost?: number;
  pointer_token_cost?: number;
  introducedIn?: string;
  introduced_in?: string;
  reviewAfterMonths?: number;
  review_after_months?: number;
  sunsetNaturalAdoptionRate?: number;
  sunset_natural_adoption_rate?: number;
  minSampleTurns?: number;
  min_sample_turns?: number;
  holdoutRate?: number;
  holdout_rate?: number;
  sunsetWhen?: SunsetWhen;
  sunset_when?: SunsetWhen;
}

interface ScaffoldingRule {
  id: string;
  tier: string;
  domains: string[];
  min_band: CapabilityBand;
  max_band: CapabilityBand;
  trigger: string;
  token_cost: number;
  text: string;
  fallback_above_max: string;
  pointer_text?: string;
  pointer_token_cost?: number;
  introduced_in: string;
  review_after_months: number;
  sunset_natural_adoption_rate: number;
  min_sample_turns: number;
  holdout_rate: number;
}

interface TelemetryEventInput {
  at?: string;
  model_family?: string;
  modelFamily?: string;
  band?: CapabilityBand | string;
  rule_id?: string;
  ruleId?: string;
  arm?: Arm | string;
  adopted?: boolean;
  schema_valid?: boolean;
  schemaValid?: boolean;
  user_interacted?: boolean;
  userInteracted?: boolean;
  user_collapsed?: boolean;
  userCollapsed?: boolean;
}

interface TelemetryEvent {
  at: string;
  model_family: string;
  band: CapabilityBand;
  rule_id: string;
  arm: Arm;
  adopted: boolean;
  schema_valid: boolean;
  user_interacted: boolean;
  user_collapsed: boolean;
}

interface EvaluatedRule {
  rule_id: string;
  tier: string;
  arm: Arm;
  mode: 'full' | 'pointer_only' | 'holdout_suppressed';
  included: boolean;
  token_cost: number;
  text: string;
}

interface ComposeTurnSteeringParams {
  domainId?: string | null;
  model?: string | ModelLike | null;
  benchmarks?: Record<string, BenchmarkRowLike> | null;
  freshSession?: boolean;
  triggers?: string[];
  sessionId?: string;
  turnIndex?: number;
  rules?: ScaffoldingRuleInput[];
  maxTokens?: number;
}

interface ComposedSteering {
  domainId: string;
  band: CapabilityBand;
  modelFamily: string;
  budget: number;
  usedTokens: number;
  text: string;
  evaluated: EvaluatedRule[];
  hintedRuleIds: string[];
  holdoutRuleIds: string[];
}

interface AuditRow {
  rule_id: string;
  model_family: string;
  band?: CapabilityBand;
  hinted_rate: number;
  holdout_rate: number;
  lift: number;
  sample_hinted: number;
  sample_holdout: number;
  schema_valid_rate: number;
  interaction_rate: number;
  collapse_rate: number;
  verdict: AuditVerdict;
  reason: string;
}

interface AuditReport {
  now_ym: string;
  total_rules: number;
  total_events: number;
  rows: AuditRow[];
}

interface DaemonRpcLike {
  sendRpc(method: string, params?: Record<string, unknown>): Promise<unknown>;
  supportsService?(name: string, minVersion?: number): boolean;
}

interface RunScaffoldingAuditOptions {
  rules?: ScaffoldingRuleInput[];
  nowYm?: string;
  daemonClient?: DaemonRpcLike | null;
}

const FRESH_SESSION_MAX_TOKENS = 230;
const RESUMED_SESSION_MAX_TOKENS = 140;
const TELEMETRY_FILENAME = 'scaffolding-telemetry.jsonl';

const BAND_RANK: Readonly<Record<CapabilityBand, number>> = Object.freeze({
  T1: 1,
  T2: 2,
  T3: 3,
});

// Short display codenames that users/tests may pass without a provider prefix.
const SHORT_MODEL_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  luna: 'gpt-6-luna',
  astra: 'gpt-6.2-astra',
  sol: 'gpt-6.2-sol',
  terra: 'gpt-5.6-terra',
  neon: 'gemini-4-neon',
  carbon: 'gemini-4-carbon',
  hydrogen: 'gemini-4-hydrogen',
  argon: 'gemini-4-argon',
  flash: 'gemini-3.8-flash',
  fable: 'claude-fable-5-2',
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-4-5',
});

const DEFAULT_RULES_RAW = require('./scaffolding-rules.json') as ScaffoldingRuleInput[];

function normalizeBand(raw: unknown, fallback: CapabilityBand = 'T2'): CapabilityBand {
  if (raw === 'T1' || raw === 'T2' || raw === 'T3') return raw;
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (upper === 'T1' || upper === 'T2' || upper === 'T3') return upper;
  return fallback;
}

function normalizeRule(raw: ScaffoldingRuleInput): ScaffoldingRule {
  const sunset = raw.sunsetWhen || raw.sunset_when;
  const naturalRate = raw.sunset_natural_adoption_rate
    ?? raw.sunsetNaturalAdoptionRate
    ?? sunset?.naturalAdoptionRate
    ?? sunset?.natural_adoption_rate
    ?? 0.80;
  const minSamples = raw.min_sample_turns
    ?? raw.minSampleTurns
    ?? sunset?.minSampleTurns
    ?? sunset?.min_sample_turns
    ?? 20;
  const pointerText = raw.pointer_text ?? raw.pointerText;
  const pointerTokenCost = raw.pointer_token_cost ?? raw.pointerTokenCost;
  const out: ScaffoldingRule = {
    id: String(raw.id || '').trim(),
    tier: String(raw.tier || 'cue'),
    domains: Array.isArray(raw.domains) ? raw.domains.map(String) : ['*'],
    min_band: normalizeBand(raw.min_band ?? raw.minBand, 'T1'),
    max_band: normalizeBand(raw.max_band ?? raw.maxBand, 'T3'),
    trigger: String(raw.trigger || 'always'),
    token_cost: Math.max(0, Math.round(Number(raw.token_cost ?? raw.tokenCost ?? 0))),
    text: String(raw.text || ''),
    fallback_above_max: String(raw.fallback_above_max ?? raw.fallbackAboveMax ?? 'skip'),
    introduced_in: String(raw.introduced_in ?? raw.introducedIn ?? '2026-12'),
    review_after_months: Math.max(1, Math.round(Number(raw.review_after_months ?? raw.reviewAfterMonths ?? 6))),
    sunset_natural_adoption_rate: Math.max(0, Math.min(1, Number(naturalRate))),
    min_sample_turns: Math.max(1, Math.round(Number(minSamples))),
    holdout_rate: Math.max(0, Math.min(1, Number(raw.holdout_rate ?? raw.holdoutRate ?? 0.15))),
  };
  if (typeof pointerText === 'string' && pointerText.trim()) out.pointer_text = pointerText;
  if (typeof pointerTokenCost === 'number' && Number.isFinite(pointerTokenCost)) {
    out.pointer_token_cost = Math.max(0, Math.round(pointerTokenCost));
  }
  return out;
}

let cachedDefaultRules: ScaffoldingRule[] | null = null;

/** Loads the declarative default rules from `extensions/chat/lib/scaffolding-rules.json`. */
function loadDefaultScaffoldingRules(): ScaffoldingRule[] {
  if (cachedDefaultRules) return cachedDefaultRules.map((r) => ({ ...r, domains: [...r.domains] }));
  cachedDefaultRules = DEFAULT_RULES_RAW.map(normalizeRule);
  return cachedDefaultRules.map((r) => ({ ...r, domains: [...r.domains] }));
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function resolveBenchmarkForModel(
  model: string | ModelLike | null | undefined,
  benchmarks?: Record<string, BenchmarkRowLike> | null,
): { family: string; bench: ResolvedBenchmarkLike | null } {
  const direct = benchmarkFor(model, benchmarks || null);
  if (direct) return { family: direct.key, bench: direct };

  const norm = normalizeBenchmarkId(model);
  if (norm && SHORT_MODEL_ALIASES[norm]) {
    const aliasKey = SHORT_MODEL_ALIASES[norm];
    const aliased = benchmarkFor(aliasKey, benchmarks || null);
    if (aliased) return { family: aliased.key, bench: aliased };
  }
  // Match codename token inside display strings like "GPT Luna" or "Claude Fable".
  const tokens = norm.split('-').filter(Boolean);
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const aliasKey = SHORT_MODEL_ALIASES[tokens[i]];
    if (aliasKey) {
      const aliased = benchmarkFor(aliasKey, benchmarks || null);
      if (aliased) return { family: aliased.key, bench: aliased };
    }
  }
  return { family: norm || 'unknown', bench: null };
}

/**
 * Derives `T1` / `T2` / `T3` dynamically from `model-benchmarks.ts` (`benchmarkFor()`).
 * - `T3`: frontier composite >= 80 (e.g. Astra, Neon, Carbon, Fable, Opus 5.5)
 * - `T2`: balanced workhorse composite 55..79.9 (e.g. Sonnet, Sol, Hydrogen, Argon)
 * - `T1`: fast/lightweight composite < 55 (e.g. Luna, Haiku, Flash 3.8)
 */
function capabilityBandForModel(
  model: string | ModelLike | null | undefined,
  benchmarks?: Record<string, BenchmarkRowLike> | null,
): CapabilityBand {
  const { bench } = resolveBenchmarkForModel(model, benchmarks);
  if (!bench) return 'T2';

  let weighted = 0;
  let weightSum = 0;

  if (bench.intelligence != null) {
    const intelNorm = clamp(((bench.intelligence - 30) / 40) * 100, 0, 100);
    weighted += 0.40 * intelNorm;
    weightSum += 0.40;
  }
  if (bench.coding != null) {
    const codingNorm = clamp(bench.coding, 0, 100);
    weighted += 0.35 * codingNorm;
    weightSum += 0.35;
  }
  if (bench.terminal != null) {
    const termNorm = clamp(((bench.terminal - 30) / 42) * 100, 0, 100);
    weighted += 0.25 * termNorm;
    weightSum += 0.25;
  }
  if (weightSum === 0 && bench.frontend != null) {
    const frontNorm = clamp(((bench.frontend - 1500) / 360) * 100, 0, 100);
    weighted += frontNorm;
    weightSum += 1;
  }
  if (weightSum === 0) return 'T2';

  const composite = weighted / weightSum;
  if (composite >= 80) return 'T3';
  if (composite >= 55) return 'T2';
  return 'T1';
}

const U64_MASK = 0xffffffffffffffffn;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x00000100000001b3n;

/**
 * Deterministic `[0.0, 1.0)` bucket matching Rust `stable_holdout_bucket()` bit-for-bit.
 */
function stableHoldoutBucket(sessionId: string, turnIndex: number, ruleId: string): number {
  const payload = Buffer.concat([
    Buffer.from(String(sessionId || ''), 'utf8'),
    Buffer.from([0]),
    Buffer.from(String(Math.max(0, Math.trunc(Number(turnIndex) || 0))), 'utf8'),
    Buffer.from([0]),
    Buffer.from(String(ruleId || ''), 'utf8'),
  ]);
  let hash = FNV_OFFSET;
  for (let i = 0; i < payload.length; i += 1) {
    hash ^= BigInt(payload[i]);
    hash = (hash * FNV_PRIME) & U64_MASK;
  }
  hash ^= hash >> 30n;
  hash = (hash * 0xbf58476d1ce4e5b9n) & U64_MASK;
  hash ^= hash >> 27n;
  hash = (hash * 0x94d049bb133111ebn) & U64_MASK;
  hash ^= hash >> 31n;
  return Number(hash % 10000n) / 10000;
}

/** Deterministically selects `'holdout'` or `'hinted'` for `(sessionId, turnIndex, ruleId)`. */
function selectHoldoutArm(sessionId: string, turnIndex: number, ruleId: string, holdoutRate: number): Arm {
  const rate = clamp(Number(holdoutRate) || 0, 0, 1);
  if (rate <= 0) return 'hinted';
  if (rate >= 1) return 'holdout';
  return stableHoldoutBucket(sessionId, turnIndex, ruleId) < rate ? 'holdout' : 'hinted';
}

function interpolateRuleText(text: string, lens: DomainLensLike): string {
  return text
    .replace(/\{domainLabel\}/g, lens.label)
    .replace(/\{lensNote\}/g, lens.lensNote);
}

function domainMatches(rule: ScaffoldingRule, domainId: string): boolean {
  if (!rule.domains.length) return true;
  const target = domainId.toLowerCase();
  return rule.domains.some((d) => d === '*' || d.toLowerCase() === 'all' || d.toLowerCase() === target);
}

function triggerMatches(rule: ScaffoldingRule, freshSession: boolean, triggers: readonly string[]): boolean {
  const trig = rule.trigger.trim().toLowerCase();
  if (!trig || trig === 'always') return true;
  if (trig === 'fresh_session' && freshSession) return true;
  return triggers.some((t) => String(t).trim().toLowerCase() === trig);
}

/**
 * Composes per-turn adaptive steering text respecting domain lens suppression, capability band,
 * hard token budgets (`<= 230` fresh / `<= 140` resumed), and deterministic 15% holdout arms.
 */
function composeTurnSteering(params: ComposeTurnSteeringParams = {}): ComposedSteering {
  const lens = getDomainLens(params.domainId);
  const { family: modelFamily } = resolveBenchmarkForModel(params.model, params.benchmarks);
  const band = capabilityBandForModel(params.model, params.benchmarks);
  const freshSession = Boolean(params.freshSession);
  const triggers = Array.isArray(params.triggers) ? params.triggers : [];
  const sessionId = String(params.sessionId || '');
  const turnIndex = Math.max(0, Math.trunc(Number(params.turnIndex) || 0));
  const budget = typeof params.maxTokens === 'number' && Number.isFinite(params.maxTokens)
    ? Math.max(0, Math.trunc(params.maxTokens))
    : (freshSession ? FRESH_SESSION_MAX_TOKENS : RESUMED_SESSION_MAX_TOKENS);

  const rules = Array.isArray(params.rules)
    ? params.rules.map(normalizeRule)
    : loadDefaultScaffoldingRules();

  const suppressed = new Set(lens.suppressCapabilities.map((s) => s.toLowerCase()));
  const evaluated: EvaluatedRule[] = [];
  const hintedRuleIds: string[] = [];
  const holdoutRuleIds: string[] = [];
  const injectedParts: string[] = [];
  let usedTokens = 0;

  for (const rule of rules) {
    if (!rule.id || suppressed.has(rule.id.toLowerCase())) continue;
    if (!domainMatches(rule, lens.id) || !triggerMatches(rule, freshSession, triggers)) continue;

    const curRank = BAND_RANK[band];
    const minRank = BAND_RANK[rule.min_band];
    const maxRank = BAND_RANK[rule.max_band];
    if (curRank < minRank) continue;

    let mode: 'full' | 'pointer_only' = 'full';
    let effectiveCost = rule.token_cost;
    let effectiveText = interpolateRuleText(rule.text, lens);

    if (curRank > maxRank) {
      if (rule.fallback_above_max.toLowerCase() === 'pointer_only') {
        mode = 'pointer_only';
        effectiveText = rule.pointer_text
          ? interpolateRuleText(rule.pointer_text, lens)
          : `[pointer: ${rule.id}]`;
        effectiveCost = rule.pointer_token_cost ?? clamp(Math.floor(rule.token_cost / 4), 6, 20);
      } else {
        continue;
      }
    }

    if (usedTokens + effectiveCost > budget) continue;

    const arm = selectHoldoutArm(sessionId, turnIndex, rule.id, rule.holdout_rate);
    if (arm === 'holdout') {
      holdoutRuleIds.push(rule.id);
      evaluated.push({
        rule_id: rule.id,
        tier: rule.tier,
        arm: 'holdout',
        mode: 'holdout_suppressed',
        included: false,
        token_cost: 0,
        text: '',
      });
    } else {
      usedTokens += effectiveCost;
      hintedRuleIds.push(rule.id);
      if (effectiveText.trim()) injectedParts.push(effectiveText.trim());
      evaluated.push({
        rule_id: rule.id,
        tier: rule.tier,
        arm: 'hinted',
        mode,
        included: true,
        token_cost: effectiveCost,
        text: effectiveText,
      });
    }
  }

  return {
    domainId: lens.id,
    band,
    modelFamily,
    budget,
    usedTokens,
    text: injectedParts.join('\n'),
    evaluated,
    hintedRuleIds,
    holdoutRuleIds,
  };
}

function sanitizeTelemetryEvent(raw: TelemetryEventInput): TelemetryEvent {
  const rawArm = String(raw.arm || 'hinted').trim().toLowerCase();
  const arm: Arm = rawArm === 'holdout' ? 'holdout' : 'hinted';
  const modelFamily = String(raw.model_family ?? raw.modelFamily ?? 'unknown').trim().slice(0, 96) || 'unknown';
  const ruleId = String(raw.rule_id ?? raw.ruleId ?? '').trim().slice(0, 96);
  const atRaw = typeof raw.at === 'string' && raw.at.trim() ? raw.at.trim().slice(0, 40) : new Date().toISOString();
  // Strict allowlist: never persist prompt text, user content, or arbitrary extra fields.
  return {
    at: atRaw,
    model_family: modelFamily,
    band: normalizeBand(raw.band, 'T2'),
    rule_id: ruleId,
    arm,
    adopted: Boolean(raw.adopted),
    schema_valid: raw.schema_valid !== undefined
      ? Boolean(raw.schema_valid)
      : (raw.schemaValid !== undefined ? Boolean(raw.schemaValid) : true),
    user_interacted: Boolean(raw.user_interacted ?? raw.userInteracted ?? false),
    user_collapsed: Boolean(raw.user_collapsed ?? raw.userCollapsed ?? false),
  };
}

/**
 * Appends one anonymized telemetry record to `<sessionDir>/scaffolding-telemetry.jsonl`.
 * Strictly strips all non-schema fields so zero prompt text can ever be written.
 */
function recordScaffoldingOutcome(
  sessionDir: string,
  event: TelemetryEventInput & Record<string, unknown>,
): { filePath: string; event: TelemetryEvent } {
  if (!sessionDir || typeof sessionDir !== 'string') {
    throw new Error('sessionDir must be a non-empty path');
  }
  const clean = sanitizeTelemetryEvent(event);
  if (!clean.rule_id) {
    throw new Error('scaffolding telemetry event requires rule_id');
  }
  fs.mkdirSync(sessionDir, { recursive: true });
  const filePath = path.join(sessionDir, TELEMETRY_FILENAME);
  fs.appendFileSync(filePath, `${JSON.stringify(clean)}\n`, 'utf8');
  return { filePath, event: clean };
}

function currentUtcYearMonth(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function parseYm(raw: string): [number, number] | null {
  const trimmed = String(raw || '').trim();
  const match = /^(\d{4})-(\d{2})/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return [year, month];
}

function monthsBetween(fromYm: string, toYm: string): number | null {
  const a = parseYm(fromYm);
  const b = parseYm(toYm);
  if (!a || !b) return null;
  return (b[0] - a[0]) * 12 + (b[1] - a[1]);
}

interface BucketStats {
  hintedTotal: number;
  hintedAdopted: number;
  holdoutTotal: number;
  holdoutAdopted: number;
  schemaValidCount: number;
  interactedCount: number;
  collapsedCount: number;
  band?: CapabilityBand;
}

function createBucket(): BucketStats {
  return {
    hintedTotal: 0,
    hintedAdopted: 0,
    holdoutTotal: 0,
    holdoutAdopted: 0,
    schemaValidCount: 0,
    interactedCount: 0,
    collapsedCount: 0,
  };
}

function recordBucket(b: BucketStats, ev: TelemetryEvent): void {
  b.band = ev.band;
  const validAdoption = ev.adopted && ev.schema_valid;
  if (ev.arm === 'holdout') {
    b.holdoutTotal += 1;
    if (validAdoption) b.holdoutAdopted += 1;
  } else {
    b.hintedTotal += 1;
    if (validAdoption) b.hintedAdopted += 1;
  }
  if (ev.schema_valid) b.schemaValidCount += 1;
  if (ev.user_interacted) b.interactedCount += 1;
  if (ev.user_collapsed) b.collapsedCount += 1;
}

const bucketTotal = (b: BucketStats): number => b.hintedTotal + b.holdoutTotal;
const bucketHintedRate = (b: BucketStats): number => (b.hintedTotal ? b.hintedAdopted / b.hintedTotal : 0);
const bucketHoldoutRate = (b: BucketStats): number => (b.holdoutTotal ? b.holdoutAdopted / b.holdoutTotal : 0);
const bucketLift = (b: BucketStats): number => bucketHintedRate(b) - bucketHoldoutRate(b);
const round4 = (v: number): number => Math.round(v * 10000) / 10000;

function minThresholds(rule: ScaffoldingRule): { minHinted: number; minHoldout: number } {
  const minSamples = Math.max(1, rule.min_sample_turns);
  const minHoldout = Math.min(minSamples, Math.max(2, Math.round(minSamples * clamp(rule.holdout_rate, 0.05, 0.5))));
  const minHinted = Math.min(minSamples, Math.max(2, Math.floor(minSamples / 2)));
  return { minHinted, minHoldout };
}

/** Pure TypeScript scaffolding auditor mirroring Rust `audit_scaffolding()`. */
function auditScaffolding(
  rawRules: ScaffoldingRuleInput[],
  rawEvents: TelemetryEventInput[],
  nowYm = currentUtcYearMonth(),
): AuditReport {
  const rules = rawRules.map(normalizeRule);
  const events = rawEvents.map(sanitizeTelemetryEvent).filter((e) => Boolean(e.rule_id));

  const ruleMap = new Map<string, ScaffoldingRule>();
  for (const r of rules) ruleMap.set(r.id, r);

  const byRuleModel = new Map<string, Map<string, BucketStats>>();
  const byRuleBand = new Map<string, Map<CapabilityBand, BucketStats>>();
  const totalByRule = new Map<string, number>();

  for (const ev of events) {
    totalByRule.set(ev.rule_id, (totalByRule.get(ev.rule_id) || 0) + 1);
    let modelMap = byRuleModel.get(ev.rule_id);
    if (!modelMap) {
      modelMap = new Map<string, BucketStats>();
      byRuleModel.set(ev.rule_id, modelMap);
    }
    let mStats = modelMap.get(ev.model_family);
    if (!mStats) {
      mStats = createBucket();
      modelMap.set(ev.model_family, mStats);
    }
    recordBucket(mStats, ev);

    let bandMap = byRuleBand.get(ev.rule_id);
    if (!bandMap) {
      bandMap = new Map<CapabilityBand, BucketStats>();
      byRuleBand.set(ev.rule_id, bandMap);
    }
    let bStats = bandMap.get(ev.band);
    if (!bStats) {
      bStats = createBucket();
      bandMap.set(ev.band, bStats);
    }
    recordBucket(bStats, ev);
  }

  const allRuleIds: string[] = [];
  const seen = new Set<string>();
  for (const r of rules) {
    if (!seen.has(r.id)) {
      seen.add(r.id);
      allRuleIds.push(r.id);
    }
  }
  for (const rid of [...byRuleModel.keys()].sort()) {
    if (!seen.has(rid)) {
      seen.add(rid);
      allRuleIds.push(rid);
    }
  }

  const rows: AuditRow[] = [];

  for (const ruleId of allRuleIds) {
    const rule = ruleMap.get(ruleId);
    const totalForRule = totalByRule.get(ruleId) || 0;
    const ageMonths = rule ? (monthsBetween(rule.introduced_in, nowYm) ?? 0) : 0;
    const reviewAfter = rule ? rule.review_after_months : 6;
    const expiredUnmeasured = ageMonths >= reviewAfter && totalForRule < 5;

    const modelMap = byRuleModel.get(ruleId);
    const modelEntries = modelMap
      ? [...modelMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))
      : [];

    if (!modelEntries.length) {
      rows.push({
        rule_id: ruleId,
        model_family: 'all',
        hinted_rate: 0,
        holdout_rate: 0,
        lift: 0,
        sample_hinted: 0,
        sample_holdout: 0,
        schema_valid_rate: 0,
        interaction_rate: 0,
        collapse_rate: 0,
        verdict: expiredUnmeasured ? 'EXPIRED_UNMEASURED' : 'KEEP',
        reason: expiredUnmeasured
          ? `age ${ageMonths}m >= review window ${reviewAfter}m with ${totalForRule} events (< 5)`
          : 'awaiting telemetry samples',
      });
      continue;
    }

    const { minHinted, minHoldout } = rule
      ? minThresholds(rule)
      : { minHinted: 10, minHoldout: 3 };
    const minSamples = rule ? Math.max(1, rule.min_sample_turns) : 20;
    const sunsetRate = rule ? rule.sunset_natural_adoption_rate : 0.80;

    const bandMap = byRuleBand.get(ruleId);
    const t3 = bandMap?.get('T3');
    const t1 = bandMap?.get('T1');
    const lowerMaxBand = Boolean(
      t3 && t1
      && bucketTotal(t3) >= minSamples && t3.hintedTotal >= minHinted && t3.holdoutTotal >= minHoldout
      && bucketTotal(t1) >= minSamples && t1.hintedTotal >= minHinted && t1.holdoutTotal >= minHoldout
      && bucketLift(t3) < 0.05 && bucketLift(t1) >= 0.20,
    );

    const sampledModels = modelEntries
      .map(([, s]) => s)
      .filter((s) => bucketTotal(s) >= minSamples && s.hintedTotal >= minHinted && s.holdoutTotal >= minHoldout);
    const allTestedLowLift = sampledModels.length > 0 && sampledModels.every((s) => bucketLift(s) < 0.05);

    for (const [modelFamily, stats] of modelEntries) {
      const total = bucketTotal(stats);
      const hintedRate = bucketHintedRate(stats);
      const holdoutRate = bucketHoldoutRate(stats);
      const lift = bucketLift(stats);
      const hasEnoughBoth = total >= minSamples && stats.hintedTotal >= minHinted && stats.holdoutTotal >= minHoldout;
      const hasEnoughHinted = total >= minSamples && stats.hintedTotal >= minHinted;

      let verdict: AuditVerdict = 'KEEP';
      let reason = `collecting samples (${total}/${minSamples} turns)`;

      if (expiredUnmeasured) {
        verdict = 'EXPIRED_UNMEASURED';
        reason = `age ${ageMonths}m >= review window ${reviewAfter}m with ${totalForRule} total events (< 5)`;
      } else if (lowerMaxBand && stats.band === 'T3') {
        verdict = 'LOWER_MAX_BAND';
        reason = `T3 lift ${(lift * 100).toFixed(1)}% (< 5%) while T1 lift ${((t1 ? bucketLift(t1) : 0) * 100).toFixed(1)}% (>= 20%)`;
      } else if (hasEnoughBoth && holdoutRate >= sunsetRate && !lowerMaxBand) {
        verdict = 'PRUNE';
        reason = `natural holdout adoption ${(holdoutRate * 100).toFixed(1)}% >= sunset threshold ${(sunsetRate * 100).toFixed(1)}%`;
      } else if (hasEnoughHinted && hintedRate < 0.45) {
        verdict = 'REWRITE';
        reason = `hinted adoption ${(hintedRate * 100).toFixed(1)}% (< 45%) across ${stats.hintedTotal} hinted turns`;
      } else if (hasEnoughBoth && allTestedLowLift) {
        verdict = 'PRUNE';
        reason = `lift ${(lift * 100).toFixed(1)}% (< 5%) across all sufficiently sampled models`;
      } else if (hasEnoughBoth) {
        verdict = 'KEEP';
        reason = `positive lift ${lift >= 0 ? '+' : ''}${(lift * 100).toFixed(1)}% (hinted ${(hintedRate * 100).toFixed(1)}% vs holdout ${(holdoutRate * 100).toFixed(1)}%)`;
      }

      const denom = Math.max(1, total);
      rows.push({
        rule_id: ruleId,
        model_family: modelFamily,
        ...(stats.band ? { band: stats.band } : {}),
        hinted_rate: round4(hintedRate),
        holdout_rate: round4(holdoutRate),
        lift: round4(lift),
        sample_hinted: stats.hintedTotal,
        sample_holdout: stats.holdoutTotal,
        schema_valid_rate: round4(stats.schemaValidCount / denom),
        interaction_rate: round4(stats.interactedCount / denom),
        collapse_rate: round4(stats.collapsedCount / denom),
        verdict,
        reason,
      });
    }
  }

  return {
    now_ym: nowYm,
    total_rules: rules.length,
    total_events: events.length,
    rows,
  };
}

function readTelemetryFile(sessionDir: string): TelemetryEvent[] {
  const filePath = path.join(sessionDir, TELEMETRY_FILENAME);
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const events: TelemetryEvent[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as TelemetryEventInput;
      const clean = sanitizeTelemetryEvent(parsed);
      if (clean.rule_id) events.push(clean);
    } catch {
      // Skip corrupted JSONL lines rather than failing the audit.
    }
  }
  return events;
}

/**
 * Runs a scaffolding audit against `<sessionDir>/scaffolding-telemetry.jsonl`.
 * Uses Rust `clankerd` (`clanker/scaffolding.audit`) when a daemon client is provided and reachable,
 * otherwise runs the identical local TypeScript auditor.
 */
async function runScaffoldingAudit(
  sessionDir: string,
  opts: RunScaffoldingAuditOptions = {},
): Promise<AuditReport> {
  const rules = Array.isArray(opts.rules) ? opts.rules.map(normalizeRule) : loadDefaultScaffoldingRules();
  const nowYm = opts.nowYm || currentUtcYearMonth();
  const eventsPath = path.join(sessionDir, TELEMETRY_FILENAME);

  const client = opts.daemonClient;
  if (client && typeof client.sendRpc === 'function') {
    const supported = typeof client.supportsService === 'function' ? client.supportsService('scaffolding', 1) : true;
    if (supported) {
      try {
        const remote = (await client.sendRpc('clanker/scaffolding.audit', {
          rules,
          eventsFile: eventsPath,
          nowYm,
        })) as AuditReport | null;
        if (remote && typeof remote === 'object' && Array.isArray(remote.rows)) {
          return remote;
        }
      } catch {
        // Fall back to local auditor.
      }
    }
  }

  const events = readTelemetryFile(sessionDir);
  return auditScaffolding(rules, events, nowYm);
}

function pct(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

function signedPct(rate: number): string {
  const n = Math.round(rate * 100);
  return `${n >= 0 ? '+' : ''}${n}%`;
}

/**
 * Formats an `AuditReport` into concise Markdown plus a schema-valid `clanker-ui` `compare` block
 * ready for `/audit-scaffolding`.
 */
function formatAuditReport(report: AuditReport): string {
  const counts: Record<AuditVerdict, number> = {
    PRUNE: 0,
    LOWER_MAX_BAND: 0,
    REWRITE: 0,
    EXPIRED_UNMEASURED: 0,
    KEEP: 0,
  };
  for (const row of report.rows) {
    if (row.verdict in counts) counts[row.verdict] += 1;
  }

  const lines: string[] = [
    `## Scaffolding Audit (${report.now_ym})`,
    '',
    `Evaluated **${report.total_rules}** rules across **${report.total_events}** anonymized turns — `
      + `PRUNE: ${counts.PRUNE}, LOWER_MAX_BAND: ${counts.LOWER_MAX_BAND}, REWRITE: ${counts.REWRITE}, `
      + `EXPIRED_UNMEASURED: ${counts.EXPIRED_UNMEASURED}, KEEP: ${counts.KEEP}.`,
  ];

  const actionable = report.rows.filter((r) => r.verdict !== 'KEEP');
  if (actionable.length > 0) {
    lines.push('', '### Actionable Findings');
    for (const row of actionable) {
      lines.push(`- **${row.verdict}** \`${row.rule_id}\` (${row.model_family}): ${row.reason}`);
    }
  }

  if (report.rows.length > 0) {
    const compareBlock = {
      type: 'compare',
      title: `Scaffolding Audit (${report.now_ym})`,
      columns: ['Model', 'Band', 'Hinted', 'Holdout', 'Lift', 'Samples', 'Verdict'],
      rows: report.rows.slice(0, 40).map((row) => ({
        feature: row.rule_id,
        values: [
          row.model_family,
          row.band || '-',
          row.sample_hinted > 0 ? pct(row.hinted_rate) : '-',
          row.sample_holdout > 0 ? pct(row.holdout_rate) : '-',
          row.sample_hinted > 0 && row.sample_holdout > 0 ? signedPct(row.lift) : '-',
          `${row.sample_hinted}/${row.sample_holdout}`,
          row.verdict,
        ],
      })),
    };
    lines.push('', '```clanker-ui', JSON.stringify(compareBlock, null, 2), '```');
  } else {
    lines.push('', '_No scaffolding rules or telemetry rows to display yet._');
  }

  return lines.join('\n');
}

module.exports = {
  FRESH_SESSION_MAX_TOKENS,
  RESUMED_SESSION_MAX_TOKENS,
  TELEMETRY_FILENAME,
  loadDefaultScaffoldingRules,
  capabilityBandForModel,
  stableHoldoutBucket,
  selectHoldoutArm,
  composeTurnSteering,
  recordScaffoldingOutcome,
  auditScaffolding,
  runScaffoldingAudit,
  formatAuditReport,
};
