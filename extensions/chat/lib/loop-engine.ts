'use strict';

// One cycle of the full loop. It replaces the separate diagnose, find-and-fix and interface-test loops with one pipeline:
//
//   prepare   private git copy of the project, detected profile (how it is built, tested and shown)
//   check     the project's own checks, and a visual capture of its pages, at the same time (no model tokens)
//   scan      ten scouts read the project in parallel, each through one question (bugs, concurrency, security, errors,
//             recent changes, tests, contracts, interface code, performance, simplification)
//   confirm   independent verifiers try to refute every candidate against the code as it is now; only survivors continue
//   fix       confirmed problems, failing checks and measured layout problems go to editors working in parallel git worktrees,
//             each guarded by a quick gate and merged one at a time
//   verify    the checks and the capture run again; a fix that turns a passing check red is isolated and thrown out;
//             judges read every diff; a vision model looks at the pictures that changed
//   report    what was fixed, what was not, what is new, and one patch for the real project
//
// Every finished step is written to checkpoint.json in the run folder, so an interrupted run (IDE closed, crash, sleep)
// continues with the finished scouts, fixes and checks instead of starting over.

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

interface ExecOptions {
  cwd?: string;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  idleMs?: number;
  maxBytes?: number;
  onActivity?: (...args: unknown[]) => void;
}

interface ExecResult {
  code: number | null;
  output?: string;
  stderr?: string;
}

type ExecFn = (command: string, args: string[], options?: ExecOptions) => Promise<ExecResult>;

interface GitOptions {
  allowFail?: boolean;
}

interface CheckSpec {
  name: string;
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  optional?: boolean;
  gate?: boolean;
}

interface LoopProfile {
  kind: string;
  label: string;
  checks: CheckSpec[];
}

interface CheckLog {
  name: string;
  exitCode: number | null;
  output: string;
  ms: number;
  optional: boolean;
  note?: string;
}

interface EvidenceItem {
  file: string;
  line: number;
  detail: string;
}

interface FixRecord {
  status: string;
  agent?: string;
  model?: string;
  reason?: string;
  reply?: string;
  usage?: number | null;
  commit?: string;
  source?: string;
}

interface LoopFinding {
  id?: string;
  source: string;
  title: string;
  severity: string;
  status: string;
  kind: string;
  area: string;
  confidence?: number;
  evidence: EvidenceItem[];
  expected: string;
  observed: string;
  fixPrompt?: string;
  confirmation?: string;
  fingerprint?: string;
  aspects: string[];
  agreement: number;
  suggestion?: boolean;
  note?: string;
  attempts?: number;
  fix?: FixRecord;
}

interface VisualRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface VisualFindingItem {
  kind: string;
  severity: string;
  selector: string;
  text?: string;
  detail?: string;
  rect?: VisualRect;
  stress?: boolean;
  isNew?: boolean;
  fingerprint: string;
}

interface VisualPixelInfo {
  status?: string;
  ratio?: number;
}

interface VisualState {
  id: string;
  scenario: string;
  width: number;
  crop?: string;
  shot?: string;
  cropStretched?: boolean;
  pixel: VisualPixelInfo;
  ariaDiff?: string[];
  findings: VisualFindingItem[];
}

interface VisualCaptureReport {
  states: VisualState[];
  needsVision: string[];
  summary?: {
    states?: number;
    newFindings?: number;
  };
}

interface VisualCaptureMeta {
  ok: boolean;
  provider?: string;
  reason?: string;
  captureDir?: string;
  routes?: string[];
  skipped?: boolean;
}

interface VisionVerdict {
  id: string;
  verdict: string;
  reason: string;
}

interface VisionIssue {
  image: string;
  title: string;
  severity: string;
  expected: string;
  observed: string;
}

interface VisionImage {
  name: string;
  file: string;
  state: VisualState;
}

interface ScoutAspect {
  id: string;
  label: string;
  short: string;
  recent?: boolean;
  fixes?: boolean;
  needs?: (profile: LoopProfile, files: string[]) => boolean;
}

interface ScoutRecord {
  status: string;
  findings?: LoopFinding[];
  summary?: string;
  questions?: string[];
  tokens?: number | null;
  found?: number;
  reason?: string;
}

interface ConfirmSummary {
  proposed: number;
  confirmed: number;
  rejected: number;
  unchecked: number;
}

interface RegressionRecord {
  id: string | undefined;
  title: string;
  checks: string[];
}

interface CheckpointData {
  version: number;
  scouts: Record<string, ScoutRecord>;
  fixes: Record<string, FixRecord>;
  budget?: { spent: number; unknown: number };
  cycleStart?: string;
  shards?: number;
  before?: {
    checks: CheckLog[];
    visual: VisualCaptureMeta;
  };
  queue?: LoopFinding[];
  confirm?: ConfirmSummary;
  suggestions?: LoopFinding[];
  compliance?: LoopFinding[];
  unchecked?: LoopFinding[];
  fresh?: PublicFinding[];
  visionNotes?: string;
  after?: {
    checks: CheckLog[];
    regressions: RegressionRecord[];
    fixes: Record<string, FixRecord | undefined>;
  };
  visualAfter?: {
    ok: boolean;
    reason?: string;
    captureDir?: string;
  };
}

interface PublicFinding {
  title: string;
  severity: string;
  status: string;
  kind: string;
  area: string;
  source: string;
  evidence: EvidenceItem[];
  expected: string;
  observed: string;
  suspectedCause: string;
  reproduction: string;
  uncertainty: string;
  agreement: number;
  confidence: number | undefined;
  aspects: string[];
  fix?: FixRecord;
}

interface RoleTarget {
  agent: string;
  model: string;
  label?: string;
}

interface RoleSkippedEntry {
  agent: string;
  quota?: boolean;
  retryAt?: number;
  reason?: string;
}

interface RoleResolution {
  target: RoleTarget | null;
  skipped?: RoleSkippedEntry[];
}

interface AspectPacket {
  packet: string;
  files: number;
  total: number;
  shard: number;
  shards: number;
  supplied: Map<string, string>;
}

interface AnalyzeResult<TReport = Record<string, unknown>> {
  tokens: number | null;
  report: TReport;
}

interface ScoutReport {
  findings: LoopFinding[];
  summary?: string;
  questions?: string[];
}

interface ConfirmVerdict {
  id: string;
  verdict: string;
  confidence: number;
  severity?: string;
  area?: string;
  reason: string;
}

interface ConfirmReport {
  verdicts: ConfirmVerdict[];
}

interface VisionReport {
  verdicts: VisionVerdict[];
  issues: VisionIssue[];
}

interface JudgeVerdict {
  id: string;
  verdict: string;
  reason: string;
}

interface JudgeReport {
  verdicts: JudgeVerdict[];
  newIssues: LoopFinding[];
}

interface EditResult {
  reply?: string;
  tokens?: number | null;
}

interface AgentPool {
  run<T>(fn: () => Promise<T>): Promise<T>;
}

interface LiveAgentEntry {
  id: string;
  label: string;
  short: string;
  state: string;
  found?: number;
  reason?: string;
}

interface LiveFixEntry {
  id: string | undefined;
  title: string;
  state: string;
}

interface LiveProgress {
  agents: LiveAgentEntry[];
  fixes: LiveFixEntry[];
  note: string;
  resumed: boolean;
  scoutTokens?: number;
}

interface LoopJob {
  id: string;
  root: string;
  mode?: string;
  cycles?: number;
  shards?: number;
  cleanStreak?: number;
  backlog?: LoopFinding[];
  handled?: string[];
  fingerprints?: Record<string, string>;
  options?: {
    agents?: number;
    parallelFixes?: number;
    minConfidence?: number;
    packetChars?: number;
    visual?: string;
  };
  limits: {
    fixesPerCycle: number;
    maxTokensPerRun: number;
    fixMinutes: number;
  };
}

interface LoopContext {
  job: LoopJob;
  run: { resumes?: number };
  directory: string;
  signal: AbortSignal;
  onProgress?: (stage: string, state: LiveProgress) => void;
  resolveRole?: (role: string, options?: { area?: string; escalate?: boolean }) => Promise<RoleResolution>;
  slots?: unknown;
  gate?: (signal: AbortSignal) => Promise<void>;
  expired?: () => boolean;
  visorDir?: string | null;
  quotaLow?: () => boolean;
  compliance?: { scout?: boolean; redact?: boolean };
}

interface LoopDeps {
  exec?: ExecFn;
  analyze?: <T = Record<string, unknown>>(params: Record<string, unknown>) => Promise<AnalyzeResult<T>>;
  edit?: (params: Record<string, unknown>) => Promise<EditResult>;
  capture?: (params: Record<string, unknown>) => Promise<VisualCaptureMeta>;
  now?: () => number;
}

const { git, run, nodeCommand } = require('./loop-exec.ts') as {
  git: (cwd: string, args: string[], options?: GitOptions) => string;
  run: ExecFn;
  nodeCommand: () => { command: string; env?: NodeJS.ProcessEnv };
};
const { detectProfile } = require('./loop-profile.ts') as {
  detectProfile: (checkout: string) => LoopProfile;
};
const { prepareWorkspace, addWorktree, removeWorktree, dirty, revert, head, baselineOf } = require('./loop-workspace.ts') as {
  prepareWorkspace: (root: string, workspace: string, options: { signal: AbortSignal }) => Promise<string>;
  addWorktree: (checkout: string, workspace: string, root: string, id: string) => string;
  removeWorktree: (checkout: string, worktree: string, id: string) => void;
  dirty: (cwd: string) => boolean;
  revert: (cwd: string) => void;
  head: (cwd: string) => string;
  baselineOf: (cwd: string) => string;
};
const { readContents, recentChanges, buildAspectPacket, excerptAround, digest } = require('./loop-source.ts') as {
  readContents: (checkout: string) => Map<string, string>;
  recentChanges: (root: string) => { files: string[]; diff: string };
  buildAspectPacket: (contents: Map<string, string>, aspect: ScoutAspect, options: { budget: number; cycle: number; recent: string[] }) => AspectPacket;
  excerptAround: (contents: Map<string, string>, evidence: EvidenceItem[]) => string;
  digest: (text: string) => string;
};
const { ASPECTS, COMPLIANCE_ASPECT, FIND_SCHEMA, CONFIRM_SCHEMA, JUDGE_SCHEMA, VISION_SCHEMA, scoutTask, schemaNote, CONFIRM_TASK, JUDGE_TASK, VISION_TASK } = require('./loop-aspects.ts') as {
  ASPECTS: ScoutAspect[];
  COMPLIANCE_ASPECT: ScoutAspect;
  FIND_SCHEMA: unknown;
  CONFIRM_SCHEMA: unknown;
  JUDGE_SCHEMA: unknown;
  VISION_SCHEMA: unknown;
  scoutTask: (aspect: ScoutAspect, label: string) => string;
  schemaNote: (schema: unknown) => string;
  CONFIRM_TASK: string;
  JUDGE_TASK: string;
  VISION_TASK: string;
};
const { redactPersonalData, redactText, scanCompliance } = require('./loop-compliance.ts') as {
  redactPersonalData: (contents: Map<string, string>) => { contents: Map<string, string>; [key: string]: unknown };
  redactText: (text: string) => string;
  scanCompliance: (contents: Map<string, string>, redacted: unknown) => LoopFinding[];
};
const agents = require('./loop-agents.ts') as {
  analyze: <T = Record<string, unknown>>(params: Record<string, unknown>) => Promise<AnalyzeResult<T>>;
  edit: (params: Record<string, unknown>) => Promise<EditResult>;
  createPool: (options: { limit: number; slots: unknown; signal: AbortSignal; onRetry?: (error: Error, attempt: number) => void }) => AgentPool;
};
const visual = require('./loop-visual.ts') as {
  capture: (params: Record<string, unknown>) => Promise<VisualCaptureMeta>;
};

const SEVERITY: Record<string, number> = { high: 0, medium: 1, low: 2 };
const KIND: Record<string, number> = { security: 0, bug: 1, review: 2, compliance: 2, simplify: 3 };
const MAX_ATTEMPTS = 2, MAX_BACKLOG = 40, MAX_CANDIDATES = 24, VERIFY_BATCH = 6, JUDGE_BATCH = 3, MAX_VISUAL = 8, MIN_CALL_TOKENS = 60000;
const FINAL = new Set(['applied', 'nochange', 'failed', 'rejected', 'conflict', 'skipped']);
const SHORT_CHECK = new Set(['syntax', 'compile']);
void SHORT_CHECK;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const words = (text: unknown): Set<string> => new Set(String(text).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(word => word.length > 3));
const similar = (a: unknown, b: unknown): number => { const x = words(a), y = words(b); if (!x.size || !y.size) return 0; let shared = 0; for (const word of x) if (y.has(word)) shared++; return shared / (x.size + y.size - shared); };
const tail = (text: unknown, n: number): string => String(text || '').slice(-n);

function errMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined;
}

class Mutex {
  last: Promise<unknown>;
  constructor() { this.last = Promise.resolve(); }
  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.last.then(fn, fn);
    this.last = next.catch(() => {});
    return next;
  }
}

/** Run-folder checkpoint: small JSON, replaced atomically after every finished step. */
function openCheckpoint(directory: string): { data: CheckpointData; save(): void } {
  const file = path.join(directory, 'checkpoint.json');
  let data: CheckpointData = { version: 1, scouts: {}, fixes: {} };
  try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<CheckpointData> | null; if (saved?.version === 1) data = saved as CheckpointData; } catch { /* a first run */ }
  data.scouts ||= {}; data.fixes ||= {};
  return { data, save() { fs.mkdirSync(directory, { recursive: true }); const temporary = `${file}.tmp`; fs.writeFileSync(temporary, JSON.stringify(data)); fs.renameSync(temporary, file); } };
}

/** Token accounting for one cycle. Unknown usage is charged at the call's allowance so the total never under-reports. */
class Budget {
  total: number;
  spent: number;
  unknown: number;
  constructor(total: number) { this.total = total; this.spent = 0; this.unknown = 0; }
  get remaining(): number { return Math.max(0, this.total - this.spent); }
  charge(tokens: number | null | undefined, allowance: number): void { if (typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0) this.spent += tokens; else { this.spent += allowance; this.unknown++; } }
}

/** The project's own checks. Output lands in `<directory>/checks/<prefix><name>.txt`. A missing tool or a timeout is "inconclusive" (exitCode null), never a failure. */
async function runChecks({ profile, checkout, directory, signal, prefix = '', only = null, onActivity, exec = run }: {
  profile: LoopProfile;
  checkout: string;
  directory: string;
  signal: AbortSignal;
  prefix?: string;
  only?: string[] | null;
  onActivity?: (...args: unknown[]) => void;
  exec?: ExecFn;
}): Promise<CheckLog[]> {
  const logs: CheckLog[] = [];
  fs.mkdirSync(path.join(directory, 'checks'), { recursive: true });
  for (const check of profile.checks) {
    if (only && !only.includes(check.name)) continue;
    signal.throwIfAborted();
    const started = Date.now();
    let result: ExecResult, note = '';
    try { result = await exec(check.command, check.args, { cwd: checkout, signal, env: check.env, timeoutMs: check.timeoutMs, idleMs: 10 * 60000, maxBytes: 4 * 1024 * 1024, onActivity }); }
    catch (error) {
      signal.throwIfAborted();
      const message = errMessage(error);
      note = errCode(error) === 'ENOENT' ? `${check.command} is not installed` : /time limit|No activity/.test(message) ? 'timed out' : message;
      result = { code: null, output: '', stderr: note };
    }
    const text = (result.output || '') + (result.stderr || '');
    fs.writeFileSync(path.join(directory, 'checks', `${prefix}${check.name.replace(/[^\w.-]+/g, '_')}.txt`), text);
    logs.push({ name: check.name, exitCode: result.code, output: tail(text, 10000), ms: Date.now() - started, optional: Boolean(check.optional), ...(note ? { note } : {}) });
  }
  return logs;
}
const passed = (log: Pick<CheckLog, 'exitCode'>): boolean => log.exitCode === 0;
const failed = (log: Pick<CheckLog, 'exitCode'>): boolean => typeof log.exitCode === 'number' && Number.isInteger(log.exitCode) && log.exitCode > 0;
const checkLine = (logs: CheckLog[]): string => logs.map(({ name, exitCode, note }) => `${name}: ${exitCode === 0 ? 'passed' : failed({ exitCode }) ? 'FAILED' : `inconclusive${note ? ` (${note})` : ''}`}`).join('; ') || 'no automatic checks found';

/** The files a failing check points at, when its output names any (stack traces and compiler messages). */
function evidenceFromOutput(output: unknown, contents: Map<string, string>): EvidenceItem[] {
  const found: EvidenceItem[] = [], seen = new Set<string>();
  for (const match of String(output).matchAll(/([\w./\\@-]+\.(?:[cm]?[jt]sx?|py|go|rs|swift|cs|java|kt|css|html))[:(](\d+)/g)) {
    const file = match[1].replace(/\\/g, '/').replace(/^.*?\/(?=(?:src|lib|app|ai-chat-panel|test|tests|scripts)\/)/, '');
    const key = [...contents.keys()].find(name => name === file || name.endsWith(`/${file}`) || file.endsWith(`/${name}`));
    if (!key || seen.has(`${key}:${match[2]}`)) continue;
    seen.add(`${key}:${match[2]}`); found.push({ file: key, line: Math.max(1, Number(match[2])), detail: 'Named by the failing check output' });
    if (found.length >= 4) break;
  }
  return found;
}

function checkFinding(log: CheckLog, contents: Map<string, string>): LoopFinding {
  const evidence = evidenceFromOutput(log.output, contents);
  return { source: 'check', title: `Check "${log.name}" fails`, severity: 'high', status: 'observed', kind: 'bug', area: 'backend', confidence: 10,
    evidence: evidence.length ? evidence : [{ file: `check:${log.name}`, line: 1, detail: 'Output of the failing check' }],
    expected: `The project's "${log.name}" check passes.`, observed: tail(log.output, 900).trim() || 'The check exited with a failure.',
    fixPrompt: `The project's "${log.name}" check fails in this copy of the project. Read the failure output below, find the root cause in the project's source, and make the check pass with the smallest correct change. Never weaken, skip or delete a test or the check itself to make it pass.\n\nOutput (end):\n${tail(log.output, 2500)}`,
    aspects: ['checks'], agreement: 1 };
}

/** Candidates from several scouts that describe the same problem become one, remembering how many scouts agreed. */
function mergeFindings(found: LoopFinding[]): LoopFinding[] {
  const clusters: LoopFinding[] = [];
  for (const finding of found.slice().sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity] || (b.confidence || 0) - (a.confidence || 0))) {
    // The same lines with any wording in common are one problem; nearby lines need clearly similar titles.
    const nearby = (cluster: LoopFinding, span: number): boolean => cluster.evidence.some(a => finding.evidence.some(b => a.file === b.file && Math.abs(a.line - b.line) <= span));
    const near = clusters.find(cluster => similar(cluster.title, finding.title) >= 0.55 || (nearby(cluster, 2) && similar(cluster.title, finding.title) > 0) || (nearby(cluster, 6) && similar(cluster.title, finding.title) >= 0.25));
    if (near) {
      near.aspects = [...new Set([...near.aspects, ...finding.aspects])]; near.agreement = near.aspects.length;
      near.confidence = Math.max(near.confidence || 0, finding.confidence || 0);
      if ((finding.fixPrompt || '').length > (near.fixPrompt || '').length) near.fixPrompt = finding.fixPrompt;
    } else clusters.push({ ...finding, aspects: [...finding.aspects], agreement: finding.aspects.length });
  }
  return clusters;
}
const priority = (item: Pick<LoopFinding, 'severity' | 'kind' | 'agreement' | 'source'>): number => (SEVERITY[item.severity] ?? 2) * 10 + (KIND[item.kind] ?? 2) * 2 - Math.min(3, (item.agreement || 1) - 1) - (item.source === 'check' ? 4 : 0) - (item.source === 'visual' ? 1 : 0);

const evidenceLine = (item: EvidenceItem): string => `${item.file}:${item.line} ${item.detail}`;
function fixPromptFor(item: LoopFinding, cwd: string): string {
  return `You are fixing one problem in an isolated copy of a project at ${cwd}. Edit only files inside this folder.
Do not run git, touch node_modules, or start long-running processes. Make the smallest correct change and, where practical, add or extend
a regression test in the project's existing test folder. Never weaken, skip or delete an existing test. Do not fix anything else.

PROBLEM (${item.kind}, ${item.severity} severity): ${item.title}
Expected: ${item.expected}
Observed: ${item.observed}
Evidence:
${(item.evidence || []).map(evidenceLine).join('\n')}
${item.note ? `A previous attempt did not resolve this: ${item.note}\n` : ''}${item.confirmation ? `A reviewer who tried to refute this problem concluded: ${item.confirmation}\n` : ''}
TASK:
${item.fixPrompt}

When you are done, reply with one short paragraph that starts with "fixed" or "not fixed" and says what you changed and why.`;
}

const summarize = (item: LoopFinding, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id: item.id, title: item.title, severity: item.severity, kind: item.kind, area: item.area, source: item.source,
  agent: item.fix?.agent, model: item.fix?.model, reason: item.fix?.reason, agreement: item.agreement, ...extra });
const carry = (item: LoopFinding, note?: string): LoopFinding => { const { fix: _fix, id: _id, ...rest } = item; void _fix; void _id; return { ...rest, ...(note ? { note } : {}) }; };
const publicFinding = (item: LoopFinding): PublicFinding => ({ title: item.title, severity: item.severity, status: item.status, kind: item.kind, area: item.area, source: item.source, evidence: item.evidence,
  expected: item.expected, observed: item.observed, suspectedCause: '', reproduction: '', uncertainty: item.confirmation || (item.source === 'check' ? 'Measured: the project’s own check fails.' : item.source === 'visual' ? 'Measured in a headless browser.' : ''),
  agreement: item.agreement, confidence: item.confidence, aspects: item.aspects, ...(item.fix ? { fix: item.fix } : {}) });

// ---------------------------------------------------------------------------------------------------------------------
// Visual helpers

const slugOf = (route: string): string => route === '/' ? 'home' : route.replace(/^\/|\/$/g, '').replace(/[^\w-]+/g, '-').slice(0, 40);
const LABEL: Record<string, string> = { overlap: 'Overlapping elements', 'clipped-text': 'Clipped text', 'covered-control': 'Covered control', offscreen: 'Control off screen', 'page-overflow': 'Page scrolls sideways',
  'unnamed-control': 'Control without a name', 'tiny-target': 'Very small control', 'page-error': 'Script error', 'console-error': 'Console error', 'request-failed': 'Failed request' };
const SEVERE = (item: Pick<VisualFindingItem, 'severity'>): boolean => item.severity === 'error' || item.severity === 'warn';

function visualFinding(state: VisualState, item: VisualFindingItem, verdict: VisionVerdict | null | undefined, routeOf: (state: VisualState) => string): LoopFinding {
  const name = item.text ? `"${item.text}"` : item.selector.split(' > ').slice(-1)[0];
  const where = `${routeOf(state)} at ${state.width}px${item.stress ? ' with text 45% longer' : ''}`;
  const rect = item.rect ? ` at x${item.rect.x} y${item.rect.y}, ${item.rect.w}x${item.rect.h}px` : '';
  return { source: 'visual', title: `${LABEL[item.kind] || item.kind}: ${name} (${state.id})`.slice(0, 190), severity: item.severity === 'error' ? 'high' : 'medium', status: 'observed', kind: 'bug', area: 'visual', confidence: verdict?.verdict === 'real' ? 9 : 7,
    evidence: [{ file: `ui:${state.id}`, line: 1, detail: `${item.selector}${rect}${item.detail ? `; ${item.detail}` : ''}`.slice(0, 380) }],
    expected: 'The page has no overlap, clipping, covered controls or script errors.', observed: item.detail || `${LABEL[item.kind] || item.kind} measured in a headless browser on ${where}.`,
    fixPrompt: `A headless browser measured a layout problem on the page ${where}: ${LABEL[item.kind] || item.kind} on ${item.selector}${rect}${item.detail ? ` (${item.detail})` : ''}. Find the markup and styles responsible in this project, fix the layout so it holds at that width and with longer text, and keep every other page unchanged.`,
    confirmation: verdict ? `A vision model looked at the picture and judged this ${verdict.verdict}: ${verdict.reason}` : '', fingerprint: item.fingerprint, aspects: ['visual'], agreement: 1 };
}
function pickImages(report: VisualCaptureReport, captureDir: string, visionDir: string, limit: number): VisionImage[] {
  const rank = (state: VisualState): number => state.findings.some(item => item.isNew && item.severity === 'error') ? 0 : state.findings.some(item => item.isNew && item.severity === 'warn') ? 1 : state.pixel.status === 'changed' ? 2 : 3;
  const ordered = (report.states || []).filter(state => report.needsVision.includes(state.id) && (state.crop || state.shot)).sort((a, b) => rank(a) - rank(b) || (b.pixel.ratio || 0) - (a.pixel.ratio || 0)).slice(0, limit);
  fs.mkdirSync(visionDir, { recursive: true });
  return ordered.map((state, index) => {
    const from = path.join(captureDir, state.crop ? 'crops' : 'shots', (state.crop || state.shot) as string);
    const name = `img-${index + 1}.png`; fs.copyFileSync(from, path.join(visionDir, name));
    return { name, file: path.join(visionDir, name), state };
  });
}
function visionPrompt(images: VisionImage[]): string {
  const blocks = images.map(({ name, file, state }) => {
    const lines = [`${name}  (${state.id})  open with view_file at: ${file}`];
    for (const item of state.findings.filter(item => item.isNew && SEVERE(item))) lines.push(`  measured id=${item.fingerprint}: ${item.severity} ${item.kind}${item.stress ? ' (only when text is 45% longer)' : ''} on ${item.selector.split(' > ').slice(-1)[0]}${item.text ? ` "${item.text}"` : ''}${item.detail ? `: ${item.detail}` : ''}`);
    if (state.cropStretched) lines.push('  this picture was taken with all text lengthened by 45% on purpose, to test other languages');
    if (state.pixel.status === 'changed') lines.push(`  picture changed since the last accepted run: ${((state.pixel.ratio || 0) * 100).toFixed(2)}% of pixels`);
    if (state.ariaDiff?.length) lines.push(`  accessibility tree changes:\n    ${state.ariaDiff.slice(0, 6).join('\n    ')}`);
    return lines.join('\n');
  });
  return `${schemaNote(VISION_SCHEMA)}\nPictures:\n${blocks.join('\n')}`;
}
const adoptBaseline = (captureDir: string | undefined, baselineDir: string): void => { if (!captureDir) return; const staged = path.join(captureDir, 'next-baseline'); if (fs.existsSync(staged)) { fs.mkdirSync(baselineDir, { recursive: true }); fs.cpSync(staged, baselineDir, { recursive: true, force: true }); } };

// ---------------------------------------------------------------------------------------------------------------------

async function fullCycle(context: LoopContext, deps: LoopDeps = {}): Promise<Record<string, unknown>> {
  const { job, run: runRecord, directory, signal, onProgress = () => {}, resolveRole = async () => ({ target: null, skipped: [] }), slots = null, gate = async () => {}, expired = () => false, visorDir = null, quotaLow = () => false } = context;
  // No new model call starts once the time budget is used up or the Gemini pool is nearly empty (editors are gated by their own quota).
  const halted = (): boolean => expired() || quotaLow();
  const haltReason = (): string => expired() ? 'Time budget used up' : quotaLow() ? 'Gemini quota is low' : 'Token budget used up';
  // EU compliance (Settings > Loops): the extra scout and the static indicators, and redaction of personal data in model input. Both default on.
  const eu = { scout: true, redact: true, ...(context.compliance || {}) };
  const scrub = (text: string): string => eu.redact ? redactText(text) : text;
  const exec = deps.exec || run, analyze = deps.analyze || agents.analyze, edit = deps.edit || agents.edit, capture = deps.capture || visual.capture, now = deps.now || Date.now;
  void now;
  const options = { agents: 10, parallelFixes: 3, minConfidence: 6, packetChars: 160000, visual: 'auto', ...(job.options || {}) };
  const fixLimit = job.mode === 'find' ? 0 : job.limits.fixesPerCycle;
  const cycle = job.cycles || 0;
  signal.throwIfAborted();
  fs.mkdirSync(directory, { recursive: true });
  const cp = openCheckpoint(directory);
  // Editors out of quota: scouting more would only grow a queue nobody can work on and spend the Gemini pool for nothing. Wait for the
  // reset without scanning. Only a quota shortfall waits; an editor that is not installed or switched off still skips as before.
  if (fixLimit && !cp.data.queue) {
    const editors = await Promise.all(['editor', 'visualEditor'].map(role => resolveRole(role, { area: role === 'editor' ? 'backend' : 'visual' })));
    const blocked = editors.flatMap(pick => pick.target ? [] : (pick.skipped || []).filter(entry => entry.quota));
    if (editors.every(pick => !pick.target) && blocked.length) {
      const times = blocked.map(entry => entry.retryAt).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const agentLabels: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };
      const names = [...new Set(blocked.map(entry => agentLabels[entry.agent] || entry.agent))].join(' and ');
      return { skipped: true, waiting: true, reason: `${names} ${blocked.length > 1 ? 'are' : 'is'} short on quota for fixes; nothing was scanned`, retryAt: times.length ? Math.min(...times) : null };
    }
  }
  const live: LiveProgress = { agents: [], fixes: [], note: '', resumed: Boolean(runRecord.resumes) };
  const report = (stage: string, patch: Partial<LiveProgress> = {}): void => { Object.assign(live, patch); onProgress(stage, clone(live)); };
  const budget = new Budget(job.limits.maxTokensPerRun);
  Object.assign(budget, cp.data.budget || {});
  const saveBudget = (): void => { cp.data.budget = { spent: budget.spent, unknown: budget.unknown }; cp.save(); };
  const pool = agents.createPool({ limit: options.agents, slots, signal, onRetry: (error, attempt) => report('scan', { note: `Retrying after: ${error.message.slice(0, 80)} (${attempt})` }) });

  // ---- prepare
  report('prepare', { note: 'Copying the project' });
  const workspace = path.join(path.dirname(directory), 'workspaces', job.id);
  const checkout = await prepareWorkspace(job.root, workspace, { signal });
  const profile = detectProfile(checkout);
  const baseline = baselineOf(checkout);
  const resumed = Boolean(cp.data.cycleStart);
  const cycleStart = cp.data.cycleStart || head(checkout);
  const backlog = (job.backlog || []).slice();
  const shardHint = job.shards || 1;
  const fingerprint = digest(`${cycleStart}:${cycle % shardHint}:${fixLimit ? 'fix' : 'find'}`);
  if (!backlog.length && cycle > 0 && job.fingerprints?.full === fingerprint && !resumed) return { skipped: true, finished: true, reason: 'Nothing changed since the last cycle' };
  cp.data.cycleStart = cycleStart; cp.save();
  if (resumed) restoreApplied(checkout, cycleStart, cp.data.after?.fixes || cp.data.fixes);
  const contents = readContents(checkout);
  // Cloud models see `shown`, never `contents`: real e-mail addresses, IBANs and phone numbers are replaced inside their lines.
  const redacted = redactPersonalData(contents);
  const shown = eu.redact ? redacted.contents : contents;
  const changes = recentChanges(job.root);
  const recent = eu.redact ? { ...changes, diff: redactText(changes.diff) } : changes;
  const baselineDir = path.join(workspace, 'ui-baselines');

  // ---- check + capture, in parallel (no model tokens)
  report('check', { note: profile.checks.length ? `${profile.label}: ${profile.checks.map(check => check.name).join(', ')}` : `${profile.label}: no automatic checks found` });
  if (!cp.data.before) {
    const [checks, shot] = await Promise.all([
      runChecks({ profile, checkout, directory, signal, exec }),
      capture({ profile, checkout, directory, name: 'capture', signal, choice: options.visual, baselineDir, accept: true, visorDir }).catch((error: unknown) => { signal.throwIfAborted(); return { ok: false, provider: 'none', reason: errMessage(error) } as VisualCaptureMeta; }),
    ]);
    cp.data.before = { checks, visual: { ok: shot.ok, provider: shot.provider, reason: shot.reason, captureDir: shot.captureDir, routes: shot.routes || [], skipped: shot.skipped } }; cp.save();
  }
  const before = cp.data.before.checks, visualBefore = cp.data.before.visual;
  const readCapture = (info: { ok?: boolean; captureDir?: string } | null | undefined): VisualCaptureReport | null => { try { return info?.ok && info.captureDir ? JSON.parse(fs.readFileSync(path.join(info.captureDir, 'report.json'), 'utf8')) as VisualCaptureReport : null; } catch { return null; } };
  const captureBefore = readCapture(visualBefore);
  const routeOf = (state: VisualState): string => (visualBefore.routes || []).find(route => `page-${slugOf(route)}` === state.scenario) || state.scenario.replace(/^page-/, '/');

  // ---- scan
  const scout = await resolveRole('scout');
  const aspects = [...ASPECTS.filter(aspect => !aspect.needs || aspect.needs(profile, [...contents.keys()])).slice(0, options.agents), ...(eu.scout ? [COMPLIANCE_ASPECT] : [])];
  live.agents = aspects.map(aspect => ({ id: aspect.id, label: aspect.label, short: aspect.short, state: cp.data.scouts[aspect.id]?.status === 'done' ? 'done' : 'queued', found: cp.data.scouts[aspect.id]?.found }));
  report('scan', { note: scout.target ? `${aspects.length} scouts on ${scout.target.label}` : 'No model available for scouts' });
  const known = [...(job.handled || []), ...backlog.map(item => item.title)].slice(-40);
  const failingChecks = before.filter(failed);
  let shards = cp.data.shards || 1;
  const stateReasons: Record<string, string> = { running: 'Model output received', waiting: 'Waiting for model output', queued: 'Waiting for an available scout slot', paused: 'Waiting for foreground work to finish' };
  const runScout = async (aspect: ScoutAspect): Promise<void> => {
    if (cp.data.scouts[aspect.id]?.status === 'done') return;
    const mark = (state: string, extra: Partial<LiveAgentEntry> = {}): void => {
      const entry = live.agents.find(item => item.id === aspect.id);
      if (!entry) return;
      if (entry.state === state && !Object.keys(extra).length) return;
      const reason = stateReasons[state];
      Object.assign(entry, { state, reason }, extra);
      const counts = ([['running', 'responding'], ['waiting', 'awaiting response'], ['queued', 'queued'], ['paused', 'waiting for idle'], ['done', 'done'], ['failed', 'failed'], ['skipped', 'skipped']] as const)
        .map(([key, label]) => { const n = live.agents.filter(item => item.state === key).length; return n ? `${n} ${label}` : ''; }).filter(Boolean);
      const scoutTokens = Object.values(cp.data.scouts).reduce((total, s) => total + (typeof s.tokens === 'number' && Number.isFinite(s.tokens) ? s.tokens : 0), 0);
      report('scan', { note: `${aspects.length} scouts on ${scout.target?.label || 'unavailable model'}: ${counts.join(', ')}`, scoutTokens });
    };
    if (!scout.target) { cp.data.scouts[aspect.id] = { status: 'skipped', reason: 'No scout model' }; mark('skipped'); return; }
    if (halted() || budget.remaining < MIN_CALL_TOKENS) { cp.data.scouts[aspect.id] = { status: 'skipped', reason: haltReason() }; mark('skipped'); return; }
    const dir = path.join(directory, 'scouts', aspect.id); fs.mkdirSync(dir, { recursive: true });
    const packet = buildAspectPacket(shown, aspect, { budget: options.packetChars, cycle, recent: recent.files });
    shards = Math.max(shards, packet.shards);
    const withOutput = aspect.id === 'tests' || aspect.id === 'bugs' || aspect.id === 'regression';
    const prompt = `${schemaNote(FIND_SCHEMA)}\nProject: ${profile.label}\nYour question: ${aspect.label}\nChecks before any fix: ${checkLine(before)}\n`
      + `${withOutput && failingChecks.length ? `Failing check output:\n${failingChecks.map(log => `--- ${log.name}\n${scrub(tail(log.output, 3500))}`).join('\n')}\n` : ''}`
      + `${aspect.recent && recent.diff ? `RECENT CHANGES (context only; cite lines from the FILE excerpts below, not from the diff):\n${recent.diff}\n` : ''}`
      + `${known.length ? `Already known or fixed, do not report again: ${JSON.stringify(known)}\n` : ''}`
      + `Source excerpts (${packet.files} of ${packet.total} files${packet.shards > 1 ? `, slice ${packet.shard + 1} of ${packet.shards}` : ''}; may be truncated):\n${packet.packet}`;
    fs.writeFileSync(path.join(dir, 'prompt.txt'), prompt);
    mark('paused', { reason: 'Waiting for foreground work to finish' });
    try {
      await gate(signal);
      mark('queued', { reason: 'Waiting for an available scout slot' });
      const result = await pool.run(() => {
        mark('waiting', { reason: 'Starting request; waiting for model output' });
        return analyze<ScoutReport>({ target: scout.target, cwd: dir, prompt, task: scoutTask(aspect, profile.label), schema: FIND_SCHEMA, supplied: packet.supplied, signal,
          maxTokens: Math.min(450000, budget.remaining), logFile: path.join(dir, 'log.jsonl'),
          onStatus: (state: string) => mark(state) });
      });
      budget.charge(result.tokens, 150000);
      const findings: LoopFinding[] = result.report.findings.map(finding => ({ ...finding, source: 'scout', aspects: [aspect.id], agreement: 1, suggestion: aspect.fixes === false }));
      cp.data.scouts[aspect.id] = { status: 'done', findings, summary: result.report.summary, questions: result.report.questions, tokens: result.tokens, found: findings.length };
      saveBudget(); mark('done', { found: findings.length });
    } catch (error) {
      signal.throwIfAborted();
      const tokenUsage = error && typeof error === 'object' && 'tokenUsage' in error ? (error as { tokenUsage?: unknown }).tokenUsage : undefined;
      if (typeof tokenUsage === 'number' && Number.isFinite(tokenUsage)) budget.charge(tokenUsage, 0); else budget.charge(null, 20000);
      const msg = errMessage(error);
      cp.data.scouts[aspect.id] = { status: 'failed', reason: msg.slice(0, 300) }; saveBudget(); mark('failed', { reason: msg.slice(0, 120) });
    }
  };
  await Promise.all(aspects.map(runScout));
  cp.data.shards = shards; cp.save();
  const scouted = Object.values(cp.data.scouts);
  if (scout.target && scouted.length && scouted.every(entry => entry.status === 'failed')) throw new Error(`Every scout failed: ${scouted[0].reason}`);
  const questions = scouted.flatMap(entry => entry.questions || []).slice(0, 8);

  // ---- confirm
  report('confirm', { note: 'Verifiers are trying to refute each candidate' });
  if (!cp.data.queue) {
    const raw = scouted.flatMap(entry => entry.findings || []);
    const isEu = (item: LoopFinding): boolean => item.aspects.includes('compliance');
    const suggestions = mergeFindings(raw.filter(item => item.suggestion && !isEu(item))).slice(0, 8);
    // Indicators from the text rules and the EU scout. They get their own list so the other suggestions cannot crowd them out.
    const compliance = eu.scout ? mergeFindings([...scanCompliance(contents, eu.redact ? redacted : null), ...raw.filter(isEu)]).slice(0, 12) : [];
    const proposed = mergeFindings(raw.filter(item => !item.suggestion)).sort((a, b) => priority(a) - priority(b)).slice(0, MAX_CANDIDATES);
    proposed.forEach((item, index) => { item.id = `C${index + 1}`; });
    const confirmed: LoopFinding[] = [];
    let rejected = 0;
    let unchecked: LoopFinding[] = [];
    const verifier = proposed.length ? await resolveRole('scout') : { target: null };
    if (proposed.length && verifier.target) {
      const batches: LoopFinding[][] = []; for (let index = 0; index < proposed.length; index += VERIFY_BATCH) batches.push(proposed.slice(index, index + VERIFY_BATCH));
      const verdicts = new Map<string, ConfirmVerdict>();
      await Promise.all(batches.map(async (batchItems, index) => {
        if (halted() || budget.remaining < MIN_CALL_TOKENS) { unchecked.push(...batchItems); return; }
        const dir = path.join(directory, 'verify', String(index + 1)); fs.mkdirSync(dir, { recursive: true });
        const prompt = `${schemaNote(CONFIRM_SCHEMA)}\nProject: ${profile.label}\n\n${batchItems.map(item => `CANDIDATE ${item.id}: ${item.title}\nSeverity: ${item.severity}. Found by: ${item.aspects.join(', ')}.\nClaim: ${item.observed}\nExpected: ${item.expected}\n`
          + `Scout's evidence:\n${item.evidence.map(evidenceLine).join('\n')}\nCurrent text around the evidence:\n${excerptAround(shown, item.evidence)}`).join('\n\n')}`;
        fs.writeFileSync(path.join(dir, 'prompt.txt'), prompt);
        try {
          await gate(signal);
          const result = await pool.run(() => analyze<ConfirmReport>({ target: verifier.target, cwd: dir, prompt, task: CONFIRM_TASK, schema: CONFIRM_SCHEMA, signal, maxTokens: Math.min(450000, budget.remaining), logFile: path.join(dir, 'log.jsonl') }));
          budget.charge(result.tokens, 120000); saveBudget();
          for (const verdict of result.report.verdicts) verdicts.set(verdict.id, verdict);
        } catch { signal.throwIfAborted(); budget.charge(null, 20000); unchecked.push(...batchItems); }
      }));
      for (const item of proposed) {
        const verdict = item.id ? verdicts.get(item.id) : undefined;
        if (!verdict) { if (!unchecked.includes(item)) unchecked.push(item); continue; }
        if (verdict.verdict === 'confirmed' && verdict.confidence >= options.minConfidence) {
          confirmed.push({ ...item, severity: verdict.severity || item.severity, area: verdict.area || item.area, confidence: verdict.confidence, confirmation: `Confirmed ${verdict.confidence}/10: ${verdict.reason}` });
        } else rejected++;
      }
    } else unchecked = proposed;
    // Failing checks and measured layout problems are evidence in themselves: they skip the refutation step.
    const measured = failingChecks.map(log => checkFinding(log, contents));
    let visionNotes = '';
    const visionRole = captureBefore ? await resolveRole('vision') : { target: null };
    const visualItems: LoopFinding[] = [];
    if (captureBefore) {
      const images = visionRole.target && captureBefore.needsVision?.length && visualBefore.captureDir ? pickImages(captureBefore, visualBefore.captureDir, path.join(directory, 'vision-before'), 10) : [];
      let review: { report: VisionReport; images: VisionImage[] } | null = null;
      if (images.length && !halted() && budget.remaining >= MIN_CALL_TOKENS) {
        report('confirm', { note: `Reviewing ${images.length} screenshots` });
        try {
          await gate(signal);
          const dir = path.join(directory, 'vision-before');
          const result = await pool.run(() => analyze<VisionReport>({ target: visionRole.target, cwd: dir, prompt: visionPrompt(images), task: VISION_TASK, schema: VISION_SCHEMA, signal, maxTokens: Math.min(300000, budget.remaining),
            tools: ['view_file'], readRoot: dir, maxViews: images.length, logFile: path.join(dir, 'log.jsonl') }));
          budget.charge(result.tokens, 80000); saveBudget();
          const ids = new Set(captureBefore.states.flatMap(state => state.findings.map(item => item.fingerprint)));
          if (result.report.verdicts.every(verdict => ids.has(verdict.id)) && result.report.issues.every(issue => images.some(image => image.name === issue.image))) review = { report: result.report, images };
          else visionNotes = 'The screenshot review cited something it was not given and was ignored.';
        } catch (error) { signal.throwIfAborted(); visionNotes = `Screenshot review failed: ${errMessage(error).slice(0, 120)}`; }
      } else if (captureBefore.needsVision?.length && !visionRole.target) visionNotes = 'No Antigravity model for screenshots; layout measurements are reported without a visual second opinion.';
      const verdictOf = new Map<string, VisionVerdict>((review?.report.verdicts || []).map(verdict => [verdict.id, verdict]));
      for (const state of captureBefore.states) for (const item of state.findings) {
        if (!SEVERE(item) || !item.isNew) continue;
        const verdict = verdictOf.get(item.fingerprint);
        if (verdict?.verdict === 'false-positive') continue;
        visualItems.push(visualFinding(state, item, verdict, routeOf));
      }
      for (const issue of review?.report.issues || []) {
        const matched = review!.images.find(image => image.name === issue.image);
        if (!matched) continue;
        const state = matched.state;
        visualItems.push({ source: 'visual', title: `${issue.title} (${state.id})`.slice(0, 190), severity: issue.severity, status: 'observed', kind: 'bug', area: 'visual', confidence: 7,
          evidence: [{ file: `ui:${state.id}`, line: 1, detail: `Seen in ${issue.image} on ${routeOf(state)} at ${state.width}px` }], expected: issue.expected, observed: issue.observed,
          fixPrompt: `A vision model looking at the page ${routeOf(state)} at ${state.width}px saw: ${issue.title}. Observed: ${issue.observed} Expected: ${issue.expected} Find the markup and styles responsible, fix them, and keep every other page unchanged.`,
          confirmation: 'Seen by a vision model in a cropped screenshot; no script measured it.', aspects: ['visual'], agreement: 1 });
      }
    }
    const fresh = [...measured, ...confirmed, ...visualItems.slice(0, MAX_VISUAL)];
    const queue = [...backlog.map(item => ({ ...item, agreement: item.agreement || 1, aspects: item.aspects || [] })), ...fresh].sort((a, b) => priority(a) - priority(b));
    queue.forEach((item, index) => { item.id = `F${index + 1}`; });
    cp.data.queue = queue; cp.data.confirm = { proposed: proposed.length, confirmed: confirmed.length, rejected, unchecked: unchecked.length };
    cp.data.suggestions = suggestions; cp.data.compliance = compliance; cp.data.unchecked = unchecked.slice(0, 12); cp.data.fresh = fresh.map(publicFinding); cp.data.visionNotes = visionNotes; cp.save();
  }

  // ---- fix
  const queue = cp.data.queue || [];
  const batch = queue.slice(0, fixLimit), rest = queue.slice(fixLimit);
  const mutex = new Mutex();
  const fixPool = agents.createPool({ limit: options.parallelFixes, slots, signal });
  live.fixes = batch.map(item => ({ id: item.id, title: item.title, state: (item.id && cp.data.fixes[item.id]?.status) || 'queued' }));
  if (batch.length) report('fix', { note: `${batch.length} fix${batch.length === 1 ? '' : 'es'}, up to ${options.parallelFixes} at a time` });
  const setFixState = (item: LoopFinding, state: string): void => { const entry = live.fixes.find(fix => fix.id === item.id); if (entry) entry.state = state; report('fix'); };
  const fixOne = async (item: LoopFinding): Promise<void> => {
    const itemId = item.id || '';
    const saved = cp.data.fixes[itemId];
    if (saved && FINAL.has(saved.status)) { item.fix = saved; return; }
    // The first attempt uses the cheaper editor (Sonnet); a finding that already failed once goes to the stronger model.
    const role = await resolveRole(item.area === 'visual' ? 'visualEditor' : 'editor', { area: item.area, escalate: (item.attempts || 0) >= 1 });
    if (!role.target) { item.fix = cp.data.fixes[itemId] = { status: 'skipped', reason: role.skipped?.[0]?.reason || 'No editor with spare quota is available for this kind of work' }; cp.save(); setFixState(item, 'skipped'); return; }
    if (expired()) { item.fix = cp.data.fixes[itemId] = { status: 'skipped', reason: 'Time budget used up' }; cp.save(); setFixState(item, 'skipped'); return; }
    await gate(signal);
    item.fix = { status: 'running', agent: role.target.agent, model: role.target.model };
    setFixState(item, 'running');
    // One attempt: a private worktree, the editor, a quick gate, then a one-at-a-time merge into the loop's copy.
    const attempt = async (): Promise<FixRecord> => {
      const worktree = addWorktree(checkout, workspace, job.root, itemId);
      try {
        const done = await edit({ target: role.target, cwd: worktree, prompt: fixPromptFor(item, worktree), signal, timeoutMs: job.limits.fixMinutes * 60000, logFile: path.join(directory, `fix-${itemId}.jsonl`) });
        const answer = { reply: String(done.reply || '').slice(0, 1500), usage: done.tokens };
        if (!dirty(worktree)) return { ...answer, status: 'nochange', reason: 'The editor changed nothing' };
        const rejectedReason = await quickGate({ profile, cwd: worktree, signal, exec });
        if (rejectedReason) return { ...answer, status: 'rejected', reason: rejectedReason };
        git(worktree, ['add', '-A']); git(worktree, ['commit', '-q', '-m', `${itemId}: ${item.title}`.slice(0, 200)]);
        const sha = head(worktree);
        return await mutex.run<FixRecord>(async () => {
          try { git(checkout, ['cherry-pick', sha]); return { ...answer, status: 'applied', commit: head(checkout), source: sha }; }
          catch { git(checkout, ['cherry-pick', '--abort'], { allowFail: true }); revert(checkout); return { ...answer, status: 'conflict', reason: 'The change collided with another fix and will be retried next cycle' }; }
        });
      } finally { removeWorktree(checkout, worktree, itemId); }
    };
    try {
      const outcome = await fixPool.run(attempt);
      if (outcome.status !== 'conflict') item.attempts = (item.attempts || 0) + 1;
      Object.assign(item.fix, outcome);
    } catch (error) {
      signal.throwIfAborted();
      item.attempts = (item.attempts || 0) + 1;
      Object.assign(item.fix, { status: 'failed', reason: errMessage(error).slice(0, 240) });
    }
    cp.data.fixes[itemId] = item.fix; cp.save(); setFixState(item, item.fix.status);
  };
  await Promise.all(batch.map(fixOne));

  // ---- verify
  let applied = batch.filter(item => item.fix?.status === 'applied');
  let after: CheckLog[] = [];
  let verification: { verdicts: Map<string, JudgeVerdict>; newIssues: LoopFinding[] } | null = null;
  let regressions: RegressionRecord[] = [];
  let visualAfter: { ok: boolean; reason?: string; captureDir?: string } | null | undefined = null;
  const newVisual: LoopFinding[] = [];
  if (applied.length) {
    report('verify', { note: 'Running the checks again' });
    if (!cp.data.after) {
      let afterChecks = await runChecks({ profile, checkout, directory, signal, prefix: 'after-', exec });
      const broke = afterChecks.filter(log => failed(log) && before.some(was => was.name === log.name && passed(was)));
      if (broke.length) {
        report('verify', { note: `${broke.map(log => log.name).join(', ')} turned red; isolating the change that did it` });
        const names = broke.map(log => log.name);
        git(checkout, ['reset', '--hard', '-q', cycleStart]);
        for (const item of applied) {
          const fix = item.fix!;
          try { git(checkout, ['cherry-pick', fix.source as string]); } catch { git(checkout, ['cherry-pick', '--abort'], { allowFail: true }); revert(checkout); Object.assign(fix, { status: 'conflict', reason: 'The change collided while re-checking' }); continue; }
          const test = await runChecks({ profile, checkout, directory, signal, prefix: 'isolate-', only: names, exec });
          const bad = test.filter(failed);
          if (bad.length) { git(checkout, ['reset', '--hard', '-q', 'HEAD~1']); regressions.push({ id: item.id, title: item.title, checks: bad.map(log => log.name) }); Object.assign(fix, { status: 'regressed', reason: `Made the "${bad[0].name}" check fail, so it was thrown out` }); }
          else fix.commit = head(checkout);
        }
        afterChecks = await runChecks({ profile, checkout, directory, signal, prefix: 'after-', exec });
        applied = applied.filter(item => item.fix?.status === 'applied');
      }
      cp.data.after = { checks: afterChecks, regressions, fixes: Object.fromEntries(batch.map(item => [item.id || '', item.fix])) }; cp.save();
    } else { after = cp.data.after.checks; regressions = cp.data.after.regressions; for (const item of batch) if (item.id && cp.data.after.fixes[item.id]) item.fix = cp.data.after.fixes[item.id]; applied = batch.filter(item => item.fix?.status === 'applied'); }
    after = cp.data.after.checks;

    if (applied.length && captureBefore && !cp.data.visualAfter) {
      report('verify', { note: 'Looking at the pages again' });
      const shot = await capture({ profile, checkout, directory, name: 'capture-after', signal, choice: options.visual, baselineDir, accept: true, visorDir }).catch((error: unknown) => { signal.throwIfAborted(); return { ok: false, reason: errMessage(error) } as VisualCaptureMeta; });
      cp.data.visualAfter = { ok: shot.ok, reason: shot.reason, captureDir: shot.captureDir }; cp.save();
    }
    visualAfter = cp.data.visualAfter;
    const captureAfter = readCapture(visualAfter);
    if (captureAfter && captureBefore) {
      const was = new Set(captureBefore.states.flatMap(state => state.findings.map(item => item.fingerprint)));
      for (const state of captureAfter.states) for (const item of state.findings) if (SEVERE(item) && !was.has(item.fingerprint)) newVisual.push(visualFinding(state, item, null, routeOf));
    }

    // Judges read every diff. They are an extra opinion; the checks above are the hard evidence.
    const judge = applied.length ? await resolveRole('scout') : { target: null };
    if (judge.target && applied.length && !halted() && budget.remaining >= MIN_CALL_TOKENS) {
      const groups: LoopFinding[][] = []; for (let index = 0; index < applied.length; index += JUDGE_BATCH) groups.push(applied.slice(index, index + JUDGE_BATCH));
      const supplied = readContents(checkout);
      const verdicts = new Map<string, JudgeVerdict>(), more: LoopFinding[] = [];
      await Promise.all(groups.map(async (group, index) => {
        const dir = path.join(directory, 'judge', String(index + 1)); fs.mkdirSync(dir, { recursive: true });
        const blocks = group.map(item => `FIX ${item.id}: ${item.title}\nProblem: ${item.observed}\nExpected: ${item.expected}\nEditor (${item.fix?.agent}) said: ${item.fix?.reply}\nDiff:\n${scrub(git(checkout, ['show', '--format=', '-U15', item.fix?.commit as string]).slice(0, 9000))}`);
        const prompt = `${schemaNote(JUDGE_SCHEMA)}\nChecks before the fixes: ${JSON.stringify(before.map(({ name, exitCode, output }) => ({ name, exitCode, output: scrub(tail(output, 1500)) })))}\nChecks after the fixes: ${JSON.stringify(after.map(({ name, exitCode, output }) => ({ name, exitCode, output: scrub(tail(output, 1500)) })))}\n\n${blocks.join('\n\n').slice(0, 50000)}`;
        fs.writeFileSync(path.join(dir, 'prompt.txt'), prompt);
        try {
          await gate(signal);
          const result = await pool.run(() => analyze<JudgeReport>({ target: judge.target, cwd: dir, prompt, task: JUDGE_TASK, schema: JUDGE_SCHEMA, supplied, signal, maxTokens: Math.min(450000, budget.remaining), logFile: path.join(dir, 'log.jsonl') }));
          budget.charge(result.tokens, 100000); saveBudget();
          for (const verdict of result.report.verdicts) verdicts.set(verdict.id, verdict);
          more.push(...result.report.newIssues);
        } catch { signal.throwIfAborted(); budget.charge(null, 20000); }
      }));
      verification = { verdicts, newIssues: more };
    }
    for (const item of applied) {
      const fix = item.fix!;
      const verdict = item.id ? verification?.verdicts.get(item.id) : undefined;
      if (!verdict) { fix.status = 'unverified'; fix.reason = fix.reason || (after.length ? 'The checks ran, but no reviewer judged the diff' : 'No checks and no reviewer'); }
      else { fix.status = verdict.verdict; fix.reason = verdict.reason; }
    }
  }

  // ---- report
  report('report', { note: 'Writing the report' });
  const status = (name: string): LoopFinding[] => batch.filter(item => item.fix?.status === name);
  const retry = batch.filter(item => !['fixed', 'unverified', 'applied'].includes(item.fix?.status || ''));
  const newIssues: LoopFinding[] = [...(verification?.newIssues || []).map(issue => ({ ...issue, source: 'judge', aspects: ['judge'], agreement: 1 })), ...newVisual.slice(0, 4)].map((issue, index) => Object.assign(issue, { id: `N${index + 1}` }));
  const nextBacklog = [...retry.filter(item => (item.attempts || 0) < MAX_ATTEMPTS && item.fix?.status !== 'skipped').map(item => carry(item, item.fix?.reason)), ...retry.filter(item => item.fix?.status === 'skipped').map(item => carry(item)),
    ...newIssues.map(issue => carry(issue)), ...rest.map(item => carry(item))].slice(0, MAX_BACKLOG);
  const extra = [...(cp.data.compliance || []), ...(cp.data.suggestions || []), ...(cp.data.unchecked || [])].map((item, index) => ({ ...item, id: `S${index + 1}` }));
  const patch = git(checkout, ['diff', baseline, 'HEAD']);
  if (patch) fs.writeFileSync(path.join(directory, 'changes.patch'), patch);
  const agentsList = aspects.map(aspect => ({ id: aspect.id, label: aspect.label, short: aspect.short, ...(cp.data.scouts[aspect.id] ? { status: cp.data.scouts[aspect.id].status, found: cp.data.scouts[aspect.id].found || 0, reason: cp.data.scouts[aspect.id].reason } : { status: 'skipped' }) }));
  const loop0 = { mode: fixLimit ? 'fix' : 'find' };
  const fixedSummaries = status('fixed').map(item => summarize(item));
  const loop = { lens: 'full', mode: loop0.mode, fixed: fixedSummaries, unverified: status('unverified').map(item => summarize(item)),
    unfixed: retry.map(item => summarize(item, { gaveUp: (item.attempts || 0) >= MAX_ATTEMPTS })), newIssues: newIssues.map(issue => summarize(issue)),
    found: loop0.mode === 'find' ? queue.map(item => summarize(item)) : [],
    additional: [...(loop0.mode === 'fix' ? rest.map(item => summarize(item)) : []), ...extra.map(item => summarize(item, { reason: item.kind === 'compliance' ? 'An indicator for you to judge, not a legal verdict; never changed automatically' : item.suggestion ? 'Suggestion only; never changed automatically' : 'Not confirmed by a verifier' }))],
    verified: Boolean(verification), checksBefore: before.map(({ name, exitCode }) => ({ name, exitCode })), checksAfter: after.map(({ name, exitCode }) => ({ name, exitCode })),
    patch: patch ? 'changes.patch' : null, agents: agentsList, confirm: cp.data.confirm, regressions,
    visual: { provider: visualBefore.provider, ok: Boolean(visualBefore.ok), reason: visualBefore.reason || cp.data.visionNotes || '', routes: visualBefore.routes || [], states: captureBefore?.summary?.states || 0, measured: captureBefore?.summary?.newFindings || 0, afterOk: Boolean(visualAfter?.ok) },
    profile: { kind: profile.kind, label: profile.label, checks: profile.checks.map(check => check.name) }, tokens: { spent: budget.spent, unknown: budget.unknown } };
  // A cycle whose scouts failed or were skipped (quota, time, tokens) has not read the whole project: it is neither clean nor finished.
  const covered = aspects.every(aspect => cp.data.scouts[aspect.id]?.status === 'done') || !scout.target;
  const confirmedCount = cp.data.confirm?.confirmed || 0;
  const summary = [`${aspects.length} scouts read ${profile.label}: ${cp.data.confirm?.proposed || 0} candidates, ${confirmedCount} confirmed, ${cp.data.confirm?.rejected || 0} refuted.`,
    loop.mode === 'fix' ? `${loop.fixed.length} fixed and verified, ${loop.unverified.length} applied but unverified, ${loop.unfixed.length} unfixed, ${loop.newIssues.length} new from verification, ${rest.length} queued.` : `Find only: ${queue.length} problem${queue.length === 1 ? '' : 's'} listed, nothing edited.`,
    cp.data.compliance?.length ? `${cp.data.compliance.length} EU compliance indicator${cp.data.compliance.length === 1 ? '' : 's'} to review (not legal advice).` : '',
    regressions.length ? `${regressions.length} fix${regressions.length === 1 ? ' was' : 'es were'} thrown out for breaking a check.` : '', cp.data.visionNotes || '',
    covered ? '' : `Incomplete: ${aspects.filter(aspect => cp.data.scouts[aspect.id]?.status !== 'done').length} of ${aspects.length} scouts did not finish (${[...new Set(Object.values(cp.data.scouts).filter(entry => entry.status !== 'done').map(entry => entry.reason || entry.status))].slice(0, 2).join('; ')}), so the project was not fully reviewed.`].filter(Boolean).join(' ');
  fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify({ summary, loop, findings: cp.data.fresh || [] }, null, 2));
  if (captureBefore || visualAfter?.ok) adoptBaseline(visualAfter?.ok ? visualAfter.captureDir : visualBefore.captureDir, baselineDir);
  const clean = covered && !queue.length && !newIssues.length;
  const cleanStreak = clean ? (job.cleanStreak || 0) + 1 : 0;
  const done = covered && (loop.mode === 'find' ? cycle + 1 >= shards : cleanStreak >= shards && !nextBacklog.length);
  const artifacts = ['report.json', 'changes.patch', 'capture.txt', 'capture-after.txt'].map(name => path.join(directory, name)).filter(file => fs.existsSync(file));
  for (const name of fs.existsSync(path.join(directory, 'checks')) ? fs.readdirSync(path.join(directory, 'checks')) : []) artifacts.push(path.join(directory, 'checks', name));
  return { summary, findings: cp.data.fresh || [], questions, loop, backlog: nextBacklog, cleanStreak, done, finishedReason: done ? (loop.mode === 'find' ? 'Finished: every part of the project was reviewed' : 'Finished: nothing left to fix') : '',
    handled: [...(job.handled || []), ...loop.fixed.map(item => String(item.title || ''))].slice(-40), tokens: budget.spent, fingerprint, fingerprintKey: 'full', shards, snapshotHash: cycleStart, artifacts };
}

/** Rewinds the copy to the start of the cycle and re-applies the fixes that were recorded as merged, so a resumed run starts from a known state. */
function restoreApplied(checkout: string, cycleStart: string, fixes: Record<string, FixRecord | undefined> | undefined): void {
  git(checkout, ['cherry-pick', '--abort'], { allowFail: true });
  git(checkout, ['reset', '--hard', '-q', cycleStart]);
  for (const fix of Object.values(fixes || {})) {
    if (fix?.status !== 'applied' || !fix.source) continue;
    try { git(checkout, ['cherry-pick', fix.source]); fix.commit = head(checkout); }
    catch { git(checkout, ['cherry-pick', '--abort'], { allowFail: true }); revert(checkout); fix.status = 'conflict'; fix.reason = 'The change could not be restored after a restart and will be retried'; }
  }
}

/** A quick guard for one fix before it is merged: changed JSON must parse, changed scripts must compile, and the profile's quick checks must pass. Returns a reason or ''. */
async function quickGate({ profile, cwd, signal, exec = run }: {
  profile: LoopProfile;
  cwd: string;
  signal: AbortSignal;
  exec?: ExecFn;
}): Promise<string> {
  const changed = git(cwd, ['status', '--porcelain']).split(/\r?\n/).filter(Boolean).map(line => line.slice(3).replace(/^"|"$/g, '')).filter(file => !file.endsWith('/'));
  const node = nodeCommand();
  for (const file of changed) {
    const full = path.join(cwd, file);
    if (!fs.existsSync(full)) continue;
    if (/\.json$/i.test(file)) { try { JSON.parse(fs.readFileSync(full, 'utf8')); } catch { return `${file} is no longer valid JSON`; } }
    if (/\.(?:[cm]?js)$/i.test(file)) {
      const result = await exec(node.command, ['--check', file], { cwd, signal, env: node.env, timeoutMs: 30000 }).catch((error: unknown) => { signal.throwIfAborted(); return { code: null, stderr: errMessage(error) } as ExecResult; });
      if (result.code) return `${file} does not compile: ${tail(result.stderr, 200).trim()}`;
    }
  }
  for (const check of profile.checks.filter(check => check.gate)) {
    const result = await exec(check.command, check.args, { cwd, signal, env: check.env, timeoutMs: check.timeoutMs, idleMs: 5 * 60000 }).catch((error: unknown) => { signal.throwIfAborted(); return { code: null, output: '', stderr: errMessage(error) } as ExecResult; });
    if (result.code) return `The "${check.name}" check failed after the change: ${tail((result.output || '') + (result.stderr || ''), 200).trim()}`;
  }
  return '';
}

module.exports = { fullCycle, runChecks, mergeFindings, checkFinding, openCheckpoint, quickGate, evidenceFromOutput, priority, Budget, fixPromptFor, similar };
