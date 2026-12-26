'use strict';

// Host orchestrator for Markdown & parallel-queue Routines (LOOP-04 / LOOP-05).
// Persists atomic run state to <sessionDir>/routines/<runId>.json and drives routine-reducer.ts
// against real git worktrees, zero-token allow/deny checks, shell gates, and injected child ChatRuns.

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { spawn } = require('node:child_process') as typeof import('node:child_process');

interface CreatedWorktree {
  path: string;
  branch: string;
  base: string;
  baseCommit: string;
  repoRoot: string;
}

interface WorktreeChange {
  file: string;
}

interface WorktreeStatusResult {
  dirty: number;
}

interface ChatWorktreeModule {
  createWorktreeAsync: (opts: {
    repoRoot: string;
    title: string;
    chatId: string;
    base: string;
    branch: string;
    env: NodeJS.ProcessEnv;
  }) => Promise<CreatedWorktree>;
  realPath: (targetPath: string) => string;
  changesAgainstBase: (opts: { path: string; baseCommit: string; env: NodeJS.ProcessEnv }) => WorktreeChange[];
  worktreeStatusAsync: (opts: { path: string; baseCommit?: string; env: NodeJS.ProcessEnv }) => Promise<WorktreeStatusResult>;
  removeWorktreeAsync: (opts: {
    path?: string;
    branch?: string;
    base?: string;
    baseCommit?: string;
    managed?: boolean;
    repoRoot: string;
    force: boolean;
    env: NodeJS.ProcessEnv;
  }) => Promise<unknown>;
}

interface GitTreeModule {
  withRepoLock: <T>(repoRoot: string, fn: () => Promise<T>) => Promise<T>;
  execGit: (cwd: string, args: string[]) => Promise<string>;
  gitEnv: (env?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
}

interface RoutineParserModule {
  verifyPathScope: (files: string[], opts: { allow: string[]; deny: string[] }) => { ok: boolean; violations: string[] };
  expandEnvTemplates: (envMap: Record<string, string>, vars: Record<string, string>) => Record<string, string>;
  slugId: (raw: unknown, fallback?: string) => string;
}

type RoutineRunStatus =
  | 'pending'
  | 'awaiting_gate_trust'
  | 'running'
  | 'paused'
  | 'waiting_conflict'
  | 'waiting_quota'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'capped';

interface RoutineWorktree {
  path?: string;
  branch?: string;
  base?: string;
  baseCommit?: string;
  repoRoot?: string;
  managed?: boolean;
}

interface RoutineTurnStep {
  kind: 'turn';
  id: string;
  title: string;
  model?: string | null;
  worktree?: string;
  allow?: string[];
  deny?: string[];
  env?: Record<string, string>;
  retries?: number | null;
  timeoutMinutes?: number | null;
  prompt?: string;
}

interface RoutineSplitLaneDef {
  id: string;
  title: string;
  model?: string | null;
  worktree?: string;
  allow?: string[];
  deny?: string[];
  env?: Record<string, string>;
  retries?: number | null;
  timeoutMinutes?: number | null;
  prompt?: string;
}

interface RoutineSplitStep {
  kind: 'split';
  id: string;
  title: string;
  maxParallel?: number | null;
  onFail?: string;
  env?: Record<string, string>;
  lanes: RoutineSplitLaneDef[];
}

interface RoutineMergeStep {
  kind: 'merge';
  id: string;
  title: string;
  from: string[];
  strategy?: string;
  onConflict?: string;
  env?: Record<string, string>;
}

interface RoutineGateStep {
  kind: 'gate';
  id: string;
  title: string;
  commands: string[];
  env?: Record<string, string>;
  onFail?: string;
  retries?: number | null;
  timeoutMinutes?: number | null;
}

type RoutineStep = RoutineTurnStep | RoutineSplitStep | RoutineMergeStep | RoutineGateStep;

interface RoutineBudget {
  maxTokens?: number | null;
  maxUsd?: number | null;
  reservePercent?: number | null;
  editorReservePercent?: number | null;
  hourlyTokens?: number | null;
}

interface RoutineSpec {
  version: number;
  id: string;
  title: string;
  baseBranch?: string | null;
  stagingBranch?: string | null;
  defaults?: { model?: string; env?: Record<string, string> };
  budget?: RoutineBudget | null;
  steps: RoutineStep[];
}

interface LaneState {
  id: string;
  stepId: string;
  title: string;
  model: string;
  chatId: string | null;
  status: string;
  attempts: number;
  worktree: RoutineWorktree | null;
  headCommit: string | null;
  changedFiles: string[];
  violations: string[];
  currentTool: string | null;
  summary: string | null;
  error: string | null;
}

interface StepState {
  id: string;
  kind: RoutineStep['kind'];
  status: string;
  mergedLanes?: string[];
  gateResults?: GateCommandResult[];
}

interface RoutineRunState {
  version: number;
  runId: string;
  routineId: string;
  title: string;
  parentChatId: string;
  projectId: string | null;
  repoRoot: string | null;
  status: RoutineRunStatus;
  stagingBranch: string | null;
  stagingWorktree: RoutineWorktree | null;
  gateTrustHash: string | null;
  gateTrustApproved: boolean;
  routine: RoutineSpec;
  stepStates: Record<string, StepState>;
  lanes: Record<string, LaneState>;
  budgetUsage?: { tokens: number; usd: number };
  updatedAt: string;
}

type RoutineEffect =
  | { type: 'CREATE_STAGING_WORKTREE'; runId: string }
  | { type: 'CREATE_LANE_WORKTREE'; runId: string; stepId: string; laneId: string }
  | { type: 'DISPATCH_TURN'; runId: string; stepId: string; laneId: string }
  | { type: 'VERIFY_LANE_FILES'; runId: string; stepId: string; laneId: string }
  | { type: 'MERGE_LANES'; runId: string; stepId: string; laneIds: string[] }
  | { type: 'RUN_GATE'; runId: string; stepId: string }
  | { type: 'STOP_ACTIVE_LANES'; runId: string }
  | { type: 'PERSIST'; runId: string }
  | { type: 'NOTIFY_UI'; runId: string };

interface RoutineEvent {
  type: string;
  now?: number;
  [key: string]: unknown;
}

interface ClankerdRoutineClient {
  dead?: boolean;
  state?: string;
  isReady?: boolean;
  supportsService?: (service: string, version: number) => boolean;
  routineReduce?: (params: { state: RoutineRunState; event: RoutineEvent }) => Promise<{ state?: RoutineRunState; effects?: RoutineEffect[] } | null>;
  routineStart?: (params: {
    sessionDir: string;
    runId?: string;
    routine: unknown;
    parentChatId: string;
    projectId?: string | null;
    repoRoot?: string | null;
    gateTrustApproved?: boolean;
    defaultAgent?: string;
    defaultModel?: string;
    permissionMode?: string;
    env?: Record<string, string>;
  }) => Promise<{ run: unknown } | null>;
  routineList?: (params?: {
    sessionDir?: string;
    parentChatId?: string;
    projectId?: string;
    activeOnly?: boolean;
  }) => Promise<{ runs: unknown[] } | null>;
  routineGet?: (runId: string) => Promise<{ run: unknown | null } | null>;
  routineEvent?: (runId: string, event: unknown) => Promise<{ run: unknown | null } | null>;
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  off?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => unknown;
}

interface RoutineReducerModule {
  TERMINAL_RUN_STATUSES: Set<string>;
  createRunState: (opts: {
    runId: string;
    routine: RoutineSpec;
    parentChatId: string;
    projectId?: string | null;
    repoRoot?: string | null;
    gateTrustApproved?: boolean;
    now?: number;
  }) => RoutineRunState;
  reduceRoutine: (prevState: RoutineRunState, event: RoutineEvent) => { state: RoutineRunState; effects: RoutineEffect[] };
  reduceRoutineViaDaemon: (
    prevState: RoutineRunState,
    event: RoutineEvent,
    opts?: { daemonClient?: ClankerdRoutineClient | null },
  ) => Promise<{ source: 'clankerd' | 'js'; state: RoutineRunState; effects: RoutineEffect[] }>;
}

interface QuotaGateEvaluation {
  allow: boolean;
  reason?: string;
  waitForReset?: boolean;
  resetsAt?: string | null;
}

interface LoopRoutineBridgeModule {
  evaluateQuotaBudgetGate: (params: {
    quotas: unknown;
    budget: RoutineBudget | null;
    spentTokens: number;
    spentUsd: number;
    agent: string;
    role: string;
  }) => QuotaGateEvaluation;
}

interface GateCommandOptions {
  command: string;
  cwd: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  logPath?: string | null;
  signal?: AbortSignal | null;
}

interface GateCommandResult {
  command: string;
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  tail: string;
  logPath: string | null;
}

type ReadQuotasFn = (params: {
  run: RoutineRunState;
  step: RoutineStep;
  lane: RoutineTurnStep | RoutineSplitLaneDef;
  agent: string;
  role: string;
}) => unknown | Promise<unknown>;

type QuotaGateFn = (params: {
  quotas: unknown;
  budget: RoutineBudget | null;
  spentTokens: number;
  spentUsd: number;
  agent: string;
  role: string;
  run: RoutineRunState;
  step: RoutineStep;
  lane: RoutineTurnStep | RoutineSplitLaneDef;
}) => QuotaGateEvaluation | null | Promise<QuotaGateEvaluation | null>;

interface RunQuotaHooks {
  readQuotas?: ReadQuotasFn | null;
  quotaGate?: QuotaGateFn | null;
}

interface HostTurnResult {
  ok?: boolean;
  error?: string;
  noRetry?: boolean;
  summary?: string;
  tokens?: number;
  tokensUsed?: number;
  costUsd?: number;
  usd?: number;
  usage?: { totalTokens?: number; tokens?: number; costUsd?: number };
  quotaHold?: { agent?: string; resetsAt?: string | null; reason?: string } | null;
}

interface HostRunTurnParams {
  run: RoutineRunState;
  step: RoutineStep;
  lane: RoutineTurnStep | RoutineSplitLaneDef;
  laneState: LaneState;
  workspaceDir: string | null;
  modelId: string;
  prompt: string | undefined;
  env: Record<string, string>;
  onStarted: (info: { chatId?: string }) => void;
  onTool: (tool: string | null) => void;
}

interface RoutineHostAdapter {
  runTurn: (params: HostRunTurnParams) => Promise<HostTurnResult | null | undefined>;
  /** The user's permission setting, for lanes the background service starts by itself. */
  getPermissionMode?: () => string;
  stopLane?: (run: RoutineRunState, lane: LaneState) => unknown | Promise<unknown>;
  onUpdate?: (state: RoutineRunState, event: RoutineEvent) => void;
  gitEnv?: NodeJS.ProcessEnv;
  extensionPath?: string;
  getMediaBinEnv?: (run: RoutineRunState) => { CLANKER_MEDIA_DIR?: string; CLANKER_MEDIA_MANIFEST?: string } | null | undefined;
  readQuotas?: ReadQuotasFn;
  quotaGate?: QuotaGateFn;
  clankerdClient?: ClankerdRoutineClient | null;
}

interface RoutineRunnerOptions {
  sessionDir?: string;
  hostAdapter?: RoutineHostAdapter;
  now?: () => number;
  readQuotas?: ReadQuotasFn | null;
  quotaGate?: QuotaGateFn | null;
  clankerdClient?: ClankerdRoutineClient | null;
  deferReconcile?: boolean;
  useDaemonOrchestrator?: boolean;
}

interface StartRoutineOptions {
  routine?: RoutineSpec;
  parentChatId?: string;
  projectId?: string | null;
  repoRoot?: string | null;
  trustApproved?: boolean;
  readQuotas?: ReadQuotasFn | null;
  quotaGate?: QuotaGateFn | null;
  defaultAgent?: string;
  defaultModel?: string;
  permissionMode?: string;
  env?: Record<string, string>;
}

interface TrustFileShape {
  trusted?: string[];
}

type MergeTreePrecheck =
  | { supported: false }
  | { supported: true; ok: boolean; out: string; err: string };

const chatWorktree = require('./chat-worktree.ts') as ChatWorktreeModule;
const gitTree = require('./git-tree.ts') as GitTreeModule;
const {
  verifyPathScope,
  expandEnvTemplates,
  slugId,
} = require('./routine-parser.ts') as RoutineParserModule;
const {
  TERMINAL_RUN_STATUSES,
  createRunState,
  reduceRoutine,
  reduceRoutineViaDaemon,
} = require('./routine-reducer.ts') as RoutineReducerModule;
const { evaluateQuotaBudgetGate } = require('./loop-routine-bridge.ts') as LoopRoutineBridgeModule;

const GATE_TAIL_BYTES = 16 * 1024;
const PROTECTED_BRANCHES = new Set<string>(['main', 'master']);

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe<T>(filePath: string, fallback: T): T;
function readJsonSafe<T = unknown>(filePath: string): T | null;
function readJsonSafe<T>(filePath: string, fallback: T | null = null): T | null {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function makeRunId(routineId: string): string {
  const short = crypto.randomBytes(4).toString('hex');
  return `rtn_${slugId(routineId, 'run').slice(0, 24)}_${short}`;
}

function parseMergeTreeConflicts(stdout: unknown): string[] {
  const files = new Set<string>();
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Git merge-tree --write-tree prints `CONFLICT (...): Merge conflict in <path>`
    const m = trimmed.match(/Merge conflict in (.+)$/);
    if (m) files.add(m[1].trim());
    const m2 = trimmed.match(/CONFLICT \([^)]+\): (.+?) (?:deleted|modified|added)/);
    if (m2) files.add(m2[1].trim());
  }
  return [...files];
}

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error && (error as { message?: unknown }).message) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

/** Runs one shell command in `cwd` with bounded in-memory tail and full log saved to `logPath`. */
function runGateCommand({
  command,
  cwd,
  env,
  timeoutMs = 15 * 60_000,
  logPath = null,
  signal = null,
}: GateCommandOptions): Promise<GateCommandResult> {
  return new Promise((resolve) => {
    const started = Date.now();

    let logStream: import('node:fs').WriteStream | null = null;
    if (logPath) {
      try {
        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        logStream = fs.createWriteStream(logPath, { flags: 'w' });
      } catch { logStream = null; }
    }

    const child = spawn(command, {
      cwd,
      env: { ...process.env, ...(env || {}) },
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let tail = '';
    let timedOut = false;
    let aborted = false;

    const append = (chunk: Buffer | string): void => {
      const str = chunk.toString('utf8');
      if (logStream) logStream.write(str);
      tail += str;
      if (tail.length > GATE_TAIL_BYTES) tail = tail.slice(tail.length - GATE_TAIL_BYTES);
    };

    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    const killChild = (): void => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 1500).unref?.();
    };

    const timer: ReturnType<typeof setTimeout> | null = timeoutMs > 0
      ? setTimeout(() => { timedOut = true; killChild(); }, timeoutMs)
      : null;
    timer?.unref?.();

    const onAbort = (): void => { aborted = true; killChild(); };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    const finish = (code: number | null, errMsg = ''): void => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (errMsg) append(`\n${errMsg}\n`);
      if (logStream) { try { logStream.end(); } catch { /* ignore */ } }
      resolve({
        command,
        ok: code === 0 && !timedOut && !aborted,
        exitCode: typeof code === 'number' ? code : null,
        durationMs: Date.now() - started,
        tail: tail.trim(),
        logPath: logPath || null,
      });
    };

    child.on('error', (err) => finish(null, `Failed to spawn gate command: ${err.message}`));
    child.on('close', (code) => {
      if (timedOut) finish(code, `Timed out after ${Math.round(timeoutMs / 1000)}s.`);
      else if (aborted) finish(code, 'Aborted.');
      else finish(code);
    });
  });
}

class RoutineRunner {
  sessionDir: string;
  routinesDir: string;
  trustFile: string;
  hostAdapter: RoutineHostAdapter;
  now: () => number;
  readQuotas: ReadQuotasFn | null;
  quotaGate: QuotaGateFn | null;
  clankerdClient: ClankerdRoutineClient | null;
  deferReconcile: boolean;
  useDaemonOrchestrator: boolean;
  daemonOwnedRuns: Set<string>;
  lastReducerSource: 'clankerd' | 'js' | null;
  reducerStats: { clankerd: number; js: number };
  runs: Map<string, RoutineRunState>;
  runHooks: Map<string, RunQuotaHooks>;
  activeControllers: Map<string, AbortController>;
  waiters: Map<string, Array<() => boolean>>;
  _dispatchQueues: Map<string, Promise<RoutineRunState | null>>;
  _pendingDispatches: Map<string, number>;
  _stateEpoch: Map<string, number>;
  _subscribedDaemonClient: ClankerdRoutineClient | null;
  _onDaemonRoutineUpdate: (payload: unknown) => void;

  constructor({
    sessionDir,
    hostAdapter,
    now = () => Date.now(),
    readQuotas = null,
    quotaGate = null,
    clankerdClient = null,
    deferReconcile = false,
    useDaemonOrchestrator = false,
  }: RoutineRunnerOptions = {}) {
    if (!sessionDir) throw new Error('RoutineRunner requires sessionDir.');
    if (!hostAdapter || typeof hostAdapter.runTurn !== 'function') {
      throw new Error('RoutineRunner requires hostAdapter.runTurn.');
    }
    this.sessionDir = path.resolve(sessionDir);
    this.routinesDir = path.join(this.sessionDir, 'routines');
    this.trustFile = path.join(this.sessionDir, 'routine-trust.json');
    this.hostAdapter = hostAdapter;
    this.now = now;
    this.readQuotas = typeof readQuotas === 'function'
      ? readQuotas
      : (typeof hostAdapter.readQuotas === 'function' ? hostAdapter.readQuotas : null);
    this.quotaGate = typeof quotaGate === 'function'
      ? quotaGate
      : (typeof hostAdapter.quotaGate === 'function' ? hostAdapter.quotaGate : null);
    this.clankerdClient = clankerdClient || hostAdapter.clankerdClient || null;
    this.deferReconcile = Boolean(deferReconcile);
    this.useDaemonOrchestrator = Boolean(useDaemonOrchestrator);
    this.daemonOwnedRuns = new Set();
    this.lastReducerSource = null;
    this.reducerStats = { clankerd: 0, js: 0 };
    this.runs = new Map();
    this.runHooks = new Map(); // runId -> { readQuotas?, quotaGate? }
    this.activeControllers = new Map(); // runId -> AbortController
    this.waiters = new Map(); // runId -> Array<() => boolean>
    this._dispatchQueues = new Map(); // runId -> Promise
    this._pendingDispatches = new Map(); // runId -> number
    this._stateEpoch = new Map(); // runId -> number
    this._subscribedDaemonClient = null;
    this._onDaemonRoutineUpdate = (payload: unknown) => {
      this._handleDaemonRoutineUpdate(payload);
    };
    if (this.clankerdClient) {
      this.subscribeDaemonClient(this.clankerdClient);
    }
    if (this.deferReconcile) {
      this.loadPersistedRuns();
    } else {
      this.loadAndReconcile();
    }
  }

  /** Subscribes to live `'routineUpdate'` notifications from a `ClankerdClient`. */
  subscribeDaemonClient(client: ClankerdRoutineClient | null | undefined): void {
    const next = client || null;
    if (this._subscribedDaemonClient === next) return;
    if (this._subscribedDaemonClient) {
      if (typeof this._subscribedDaemonClient.off === 'function') {
        this._subscribedDaemonClient.off('routineUpdate', this._onDaemonRoutineUpdate);
      } else if (typeof this._subscribedDaemonClient.removeListener === 'function') {
        this._subscribedDaemonClient.removeListener('routineUpdate', this._onDaemonRoutineUpdate);
      }
      this._subscribedDaemonClient = null;
    }
    if (next && typeof next.on === 'function') {
      next.on('routineUpdate', this._onDaemonRoutineUpdate);
      this._subscribedDaemonClient = next;
    }
  }

  /** Attaches or detaches a live `ClankerdClient` for daemon-first routine orchestration & transitions. */
  setClankerdClient(client: ClankerdRoutineClient | null | undefined): void {
    this.clankerdClient = client || null;
    this.subscribeDaemonClient(this.clankerdClient);
  }

  _handleDaemonRoutineUpdate(payload: unknown): void {
    if (!payload || typeof payload !== 'object') return;
    const rec = payload as Record<string, unknown>;
    const rawRun = 'run' in rec ? rec.run : rec;
    if (!rawRun || typeof rawRun !== 'object') return;
    const run = rawRun as RoutineRunState;
    if (typeof run.runId !== 'string' || !run.runId) return;
    const rawEvent = rec.event && typeof rec.event === 'object'
      ? (rec.event as RoutineEvent)
      : { type: 'DAEMON_UPDATE' };
    this.daemonOwnedRuns.add(run.runId);
    this._stateEpoch.set(run.runId, (this._stateEpoch.get(run.runId) || 0) + 1);
    this.runs.set(run.runId, run);
    try { this.hostAdapter.onUpdate?.(run, rawEvent); } catch { /* ignore UI observer errors */ }
    this.notifyWaiters(run.runId);
  }

  _resolveDaemonClient(): ClankerdRoutineClient | null {
    const client = this.clankerdClient;
    if (!client) return null;
    if (client.dead || client.state === 'closed') return null;
    if (typeof client.supportsService === 'function' && !client.supportsService('routine', 1)) return null;
    if (typeof client.routineReduce !== 'function') return null;
    return client;
  }

  _resolveDaemonOrchestrator(): ClankerdRoutineClient | null {
    if (!this.useDaemonOrchestrator) return null;
    const client = this.clankerdClient;
    if (!client) return null;
    if (client.dead || client.state === 'closed' || client.isReady === false) return null;
    if (typeof client.supportsService === 'function' && !client.supportsService('routineOrchestrator', 1)) return null;
    if (typeof client.routineStart !== 'function') return null;
    return client;
  }

  _resolveDaemonEventClient(): ClankerdRoutineClient | null {
    const client = this.clankerdClient;
    if (!client) return null;
    if (client.dead || client.state === 'closed' || client.isReady === false) return null;
    if (typeof client.supportsService === 'function' && !client.supportsService('routineOrchestrator', 1)) return null;
    if (typeof client.routineEvent !== 'function') return null;
    return client;
  }

  runFile(runId: string): string {
    return path.join(this.routinesDir, `${runId}.json`);
  }

  loadTrustSet(): Set<string> {
    const data = readJsonSafe<TrustFileShape>(this.trustFile, { trusted: [] });
    return new Set(Array.isArray(data?.trusted) ? data.trusted : []);
  }

  saveTrustHash(hash: string | null | undefined): void {
    if (!hash) return;
    const set = this.loadTrustSet();
    set.add(hash);
    atomicWriteJson(this.trustFile, { trusted: [...set] });
  }

  isGateTrusted(hash: string | null | undefined): boolean {
    if (!hash) return true;
    return this.loadTrustSet().has(hash);
  }

  /** Loads persisted routine JSONs into memory without running CRASH_RECONCILE. */
  loadPersistedRuns({ overwrite = true }: { overwrite?: boolean } = {}): void {
    if (!fs.existsSync(this.routinesDir)) return;
    for (const name of fs.readdirSync(this.routinesDir)) {
      if (!name.endsWith('.json')) continue;
      const loaded = readJsonSafe<RoutineRunState>(path.join(this.routinesDir, name));
      if (!loaded?.runId || loaded.version !== 1) continue;
      if (!overwrite && this.runs.has(loaded.runId)) continue;
      this.runs.set(loaded.runId, loaded);
    }
  }

  /** Reloads persisted runs on boot and reconciles any interrupted in-flight runs to `paused`. */
  loadAndReconcile(): void {
    if (!fs.existsSync(this.routinesDir)) return;
    for (const name of fs.readdirSync(this.routinesDir)) {
      if (!name.endsWith('.json')) continue;
      const loaded = readJsonSafe<RoutineRunState>(path.join(this.routinesDir, name));
      if (!loaded?.runId || loaded.version !== 1) continue;
      if (['running', 'waiting_quota'].includes(loaded.status)) {
        const { state } = reduceRoutine(loaded, { type: 'CRASH_RECONCILE', now: this.now() });
        this.runs.set(state.runId, state);
        atomicWriteJson(this.runFile(state.runId), state);
      } else {
        this.runs.set(loaded.runId, loaded);
      }
    }
  }

  /**
   * Reconciles persisted runs against a live `clankerd` `routineOrchestrator` on boot.
   * Routines still active in `clankerd` are reattached and NEVER auto-paused; genuinely
   * orphaned/dead runs on disk are cleanly crash-reconciled to `paused`.
   */
  async reconcileWithDaemon(client?: ClankerdRoutineClient | null): Promise<{ reattached: string[]; paused: string[] }> {
    const targetClient = client !== undefined ? client : this.clankerdClient;
    if (client) {
      this.setClankerdClient(client);
    }
    this.loadPersistedRuns({ overwrite: false });

    const activeDaemonIds = new Set<string>();
    const reattached: string[] = [];
    const paused: string[] = [];

    const canQueryDaemon = Boolean(
      targetClient
      && !targetClient.dead
      && targetClient.state !== 'closed'
      && targetClient.isReady !== false
      && (typeof targetClient.supportsService !== 'function' || targetClient.supportsService('routineOrchestrator', 1))
      && typeof targetClient.routineList === 'function',
    );

    if (canQueryDaemon && targetClient) {
      let listed: { runs: unknown[] } | null = null;
      try {
        listed = await targetClient.routineList!({ sessionDir: this.sessionDir });
      } catch {
        listed = null;
      }
      const daemonRuns = Array.isArray(listed?.runs) ? listed.runs : [];
      for (const raw of daemonRuns) {
        if (!raw || typeof raw !== 'object') continue;
        const run = raw as RoutineRunState;
        if (typeof run.runId !== 'string' || !run.runId) continue;
        this.runs.set(run.runId, run);
        this._stateEpoch.set(run.runId, (this._stateEpoch.get(run.runId) || 0) + 1);
        if (!TERMINAL_RUN_STATUSES.has(run.status)) {
          activeDaemonIds.add(run.runId);
          this.daemonOwnedRuns.add(run.runId);
          reattached.push(run.runId);
          try { this.hostAdapter.onUpdate?.(run, { type: 'DAEMON_REATTACH' }); } catch { /* ignore UI observer errors */ }
          this.notifyWaiters(run.runId);
        } else {
          // Run may have completed while the host was reloading; notify UI of its fresh terminal state.
          try { this.hostAdapter.onUpdate?.(run, { type: 'DAEMON_REATTACH' }); } catch { /* ignore UI observer errors */ }
          this.notifyWaiters(run.runId);
        }
      }
    }

    for (const [runId, loaded] of this.runs.entries()) {
      if ((loaded.status === 'running' || loaded.status === 'waiting_quota') && !activeDaemonIds.has(runId)) {
        const { state } = reduceRoutine(loaded, { type: 'CRASH_RECONCILE', now: this.now() });
        this.runs.set(state.runId, state);
        this._stateEpoch.set(state.runId, (this._stateEpoch.get(state.runId) || 0) + 1);
        atomicWriteJson(this.runFile(state.runId), state);
        paused.push(state.runId);
        try { this.hostAdapter.onUpdate?.(state, { type: 'CRASH_RECONCILE' }); } catch { /* ignore UI observer errors */ }
        this.notifyWaiters(state.runId);
      }
    }

    return { reattached, paused };
  }

  get(runId: string): RoutineRunState | null {
    return this.runs.get(runId) || null;
  }

  list({ parentChatId = null, projectId = null }: { parentChatId?: string | null; projectId?: string | null } = {}): RoutineRunState[] {
    const all = [...this.runs.values()];
    return all
      .filter((r) => (!parentChatId || r.parentChatId === parentChatId) && (!projectId || r.projectId === projectId))
      .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''));
  }

  /** Returns the active (non-terminal) routine run blocking a parent chat, if any. */
  activeRunForChat(parentChatId: string | null | undefined): RoutineRunState | null {
    if (!parentChatId) return null;
    for (const run of this.runs.values()) {
      if (run.parentChatId === parentChatId && !TERMINAL_RUN_STATUSES.has(run.status)) return run;
    }
    return null;
  }

  _prepareInitialRun({
    routine,
    parentChatId,
    projectId = null,
    repoRoot = null,
    trustApproved = false,
    readQuotas = null,
    quotaGate = null,
  }: StartRoutineOptions = {}): string {
    if (!routine || routine.version !== 1) throw new Error('Invalid routine IR.');
    if (!parentChatId) throw new Error('parentChatId is required to start a routine.');
    if (routine.stagingBranch && PROTECTED_BRANCHES.has(routine.stagingBranch.toLowerCase())) {
      throw new Error(`Staging branch cannot be a protected branch ("${routine.stagingBranch}").`);
    }
    const runId = makeRunId(routine.id);
    if (typeof readQuotas === 'function' || typeof quotaGate === 'function') {
      this.runHooks.set(runId, {
        readQuotas: typeof readQuotas === 'function' ? readQuotas : null,
        quotaGate: typeof quotaGate === 'function' ? quotaGate : null,
      });
    }
    const initial = createRunState({
      runId,
      routine,
      parentChatId,
      projectId,
      repoRoot: repoRoot ? path.resolve(repoRoot) : null,
      gateTrustApproved: Boolean(trustApproved),
      now: this.now(),
    });
    if (initial.gateTrustHash && !initial.gateTrustApproved && this.isGateTrusted(initial.gateTrustHash)) {
      initial.gateTrustApproved = true;
    }
    this.runs.set(runId, initial);
    return runId;
  }

  /** Starts a new routine run and returns its initial persisted state. */
  start(opts: StartRoutineOptions = {}): RoutineRunState | undefined {
    const runId = this._prepareInitialRun(opts);
    this.dispatch(runId, { type: 'START' });
    return this.runs.get(runId);
  }

  /**
   * Starts a new routine run via `clankerd`'s `routineOrchestrator` when `useDaemonOrchestrator` is
   * active and no custom JS-only quota hook is supplied, falling back transparently to local JS execution.
   */
  async startAsync(opts: StartRoutineOptions = {}): Promise<RoutineRunState | undefined> {
    const {
      routine,
      parentChatId,
      projectId = null,
      repoRoot = null,
      trustApproved = false,
      readQuotas = null,
      quotaGate = null,
      defaultAgent,
      defaultModel,
      permissionMode = this.hostAdapter.getPermissionMode?.(),
      env: explicitEnv,
    } = opts;

    const hasCustomQuotaHooks = Boolean(
      typeof readQuotas === 'function'
      || typeof quotaGate === 'function'
      || this.readQuotas
      || this.quotaGate,
    );
    const orchestrator = !hasCustomQuotaHooks ? this._resolveDaemonOrchestrator() : null;

    if (orchestrator) {
      if (!routine || routine.version !== 1) throw new Error('Invalid routine IR.');
      if (!parentChatId) throw new Error('parentChatId is required to start a routine.');
      if (routine.stagingBranch && PROTECTED_BRANCHES.has(routine.stagingBranch.toLowerCase())) {
        throw new Error(`Staging branch cannot be a protected branch ("${routine.stagingBranch}").`);
      }
      const runId = makeRunId(routine.id);
      const resolvedRepoRoot = repoRoot ? path.resolve(repoRoot) : null;
      const previewInitial = createRunState({
        runId,
        routine,
        parentChatId,
        projectId,
        repoRoot: resolvedRepoRoot,
        gateTrustApproved: Boolean(trustApproved),
        now: this.now(),
      });
      const gateTrustApproved = Boolean(
        previewInitial.gateTrustApproved
        || (previewInitial.gateTrustHash && this.isGateTrusted(previewInitial.gateTrustHash)),
      );
      const mediaInfo = typeof this.hostAdapter.getMediaBinEnv === 'function'
        ? (this.hostAdapter.getMediaBinEnv(previewInitial) || {})
        : {};
      const mergedEnv: Record<string, string> = {
        ...(mediaInfo.CLANKER_MEDIA_DIR ? { CLANKER_MEDIA_DIR: mediaInfo.CLANKER_MEDIA_DIR } : {}),
        ...(mediaInfo.CLANKER_MEDIA_MANIFEST ? { CLANKER_MEDIA_MANIFEST: mediaInfo.CLANKER_MEDIA_MANIFEST } : {}),
        ...(explicitEnv || {}),
      };
      try {
        const res = await orchestrator.routineStart!({
          sessionDir: this.sessionDir,
          runId,
          routine,
          parentChatId,
          projectId,
          repoRoot: resolvedRepoRoot,
          gateTrustApproved,
          ...(defaultAgent ? { defaultAgent } : {}),
          ...(defaultModel ? { defaultModel } : {}),
          ...(permissionMode ? { permissionMode } : {}),
          ...(Object.keys(mergedEnv).length > 0 ? { env: mergedEnv } : {}),
        });
        const daemonRun = (res && typeof res === 'object' && 'run' in res ? res.run : res) as RoutineRunState | null;
        if (daemonRun && typeof daemonRun === 'object' && typeof daemonRun.runId === 'string') {
          this.daemonOwnedRuns.add(daemonRun.runId);
          this._stateEpoch.set(daemonRun.runId, (this._stateEpoch.get(daemonRun.runId) || 0) + 1);
          this.runs.set(daemonRun.runId, daemonRun);
          try { this.hostAdapter.onUpdate?.(daemonRun, { type: 'START' }); } catch { /* ignore UI observer errors */ }
          this.notifyWaiters(daemonRun.runId);
          return daemonRun;
        }
        throw new Error('no usable answer');
      } catch (error) {
        require('./log.ts').fallback('routines', 'The background service could not start this routine; the editor runs it instead', error);
      }
    }

    const runId = this._prepareInitialRun(opts);
    await this.dispatchAsync(runId, { type: 'START' });
    return this.runs.get(runId);
  }

  _forwardDaemonControl(runId: string, event: RoutineEvent): RoutineRunState | null {
    const prev = this.runs.get(runId) || null;
    const svc = this._resolveDaemonEventClient();
    if (!svc || !this.daemonOwnedRuns.has(runId)) {
      return this.dispatch(runId, event);
    }
    const stampedEvent: RoutineEvent = { ...event, now: this.now() };
    this._pendingDispatches.set(runId, (this._pendingDispatches.get(runId) || 0) + 1);
    const tail: Promise<unknown> = this._dispatchQueues.get(runId) || Promise.resolve();
    const next = tail.catch(() => {}).then(async (): Promise<RoutineRunState | null> => {
      try {
        const res = await svc.routineEvent!(runId, stampedEvent);
        const updated = (res && typeof res === 'object' && 'run' in res ? res.run : res) as RoutineRunState | null;
        if (updated && typeof updated === 'object' && typeof updated.runId === 'string') {
          this._stateEpoch.set(updated.runId, (this._stateEpoch.get(updated.runId) || 0) + 1);
          this.runs.set(updated.runId, updated);
          try { this.hostAdapter.onUpdate?.(updated, event); } catch { /* ignore UI observer errors */ }
          this.notifyWaiters(updated.runId);
          return updated;
        }
        return this.runs.get(runId) || null;
      } catch (error) {
        require('./log.ts').warn('routines', `The background service did not take "${event.type}" for routine ${runId}:`, error);
        return this.runs.get(runId) || null;
      }
    }).finally(() => {
      const remaining = (this._pendingDispatches.get(runId) || 1) - 1;
      if (remaining > 0) this._pendingDispatches.set(runId, remaining);
      else this._pendingDispatches.delete(runId);
      if (this._dispatchQueues.get(runId) === next) this._dispatchQueues.delete(runId);
      this.notifyWaiters(runId);
    });
    this._dispatchQueues.set(runId, next);
    return prev;
  }

  approveGateTrust(runId: string, { remember = false }: { remember?: boolean } = {}): RoutineRunState | null {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`Unknown routine run "${runId}".`);
    if (remember && run.gateTrustHash) this.saveTrustHash(run.gateTrustHash);
    return this._forwardDaemonControl(runId, { type: 'APPROVE_GATE_TRUST' });
  }

  rejectGateTrust(runId: string): RoutineRunState | null {
    return this._forwardDaemonControl(runId, { type: 'REJECT_GATE_TRUST' });
  }

  pause(runId: string): RoutineRunState | null { return this._forwardDaemonControl(runId, { type: 'PAUSE' }); }
  resume(runId: string): RoutineRunState | null { return this._forwardDaemonControl(runId, { type: 'RESUME' }); }
  cancel(runId: string, reason = 'Cancelled by user.'): RoutineRunState | null { return this._forwardDaemonControl(runId, { type: 'CANCEL', reason }); }
  retryStep(runId: string, { stepId = null, laneId = null }: { stepId?: string | null; laneId?: string | null } = {}): RoutineRunState | null { return this._forwardDaemonControl(runId, { type: 'RETRY_STEP', stepId, laneId }); }
  skipStep(runId: string): RoutineRunState | null { return this._forwardDaemonControl(runId, { type: 'SKIP_STEP' }); }
  conflictResolved(runId: string): RoutineRunState | null { return this._forwardDaemonControl(runId, { type: 'CONFLICT_RESOLVED' }); }
  quotaHold(runId: string, { agent, resetsAt, reason }: { agent?: string; resetsAt?: string | null; reason?: string }): RoutineRunState | null { return this.dispatch(runId, { type: 'QUOTA_HOLD', agent, resetsAt, reason }); }
  quotaResumed(runId: string): RoutineRunState | null { return this.dispatch(runId, { type: 'QUOTA_RESUMED' }); }
  updateLanePreview(runId: string, laneId: string, preview: Record<string, unknown>): RoutineRunState | null { return this.dispatch(runId, { type: 'LANE_PREVIEW_UPDATE', laneId, preview }); }
  recordLaneSteer(runId: string, laneId: string, { by = 'user', prompt = '' }: { by?: string; prompt?: string } = {}): RoutineRunState | null { return this.dispatch(runId, { type: 'LANE_STEERED', laneId, by, prompt }); }
  recordLaneHandoff(runId: string, { fromLaneId, toLaneId, note = '' }: { fromLaneId?: string; toLaneId?: string; note?: string } = {}): RoutineRunState | null { return this.dispatch(runId, { type: 'LANE_HANDOFF', fromLaneId, toLaneId, note }); }
  updateSupervisor(runId: string, patch: Record<string, unknown>): RoutineRunState | null { return this.dispatch(runId, { type: 'SUPERVISOR_UPDATE', patch }); }

  /** Resolves once the run reaches a non-running state (terminal, paused, waiting_conflict, waiting_quota, or awaiting_gate_trust). */
  waitForSettled(runId: string, { timeoutMs = 0 }: { timeoutMs?: number } = {}): Promise<RoutineRunState | null> {
    const isSettled = (r: RoutineRunState | undefined): boolean => (!r || r.status !== 'running') && !((this._pendingDispatches.get(runId) ?? 0) > 0);
    const cur = this.runs.get(runId);
    if (isSettled(cur)) return Promise.resolve(cur || null);
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const check = (): boolean => {
        const latest = this.runs.get(runId);
        if (isSettled(latest)) {
          if (timer) clearTimeout(timer);
          resolve(latest || null);
          return true;
        }
        return false;
      };
      let list = this.waiters.get(runId);
      if (!list) {
        list = [];
        this.waiters.set(runId, list);
      }
      list.push(check);
      if (timeoutMs > 0) {
        timer = setTimeout(() => reject(new Error(`Routine ${runId} did not settle within ${timeoutMs}ms.`)), timeoutMs);
        timer.unref?.();
      }
    });
  }

  notifyWaiters(runId: string): void {
    const list = this.waiters.get(runId);
    if (!list?.length) return;
    const remaining = list.filter((fn) => !fn());
    if (remaining.length) this.waiters.set(runId, remaining);
    else this.waiters.delete(runId);
  }

  _applyTransition(
    runId: string,
    state: RoutineRunState,
    effects: RoutineEffect[],
    event: RoutineEvent,
    source: 'clankerd' | 'js' = 'js',
  ): RoutineRunState {
    this._stateEpoch.set(runId, (this._stateEpoch.get(runId) || 0) + 1);
    this.lastReducerSource = source;
    if (source === 'clankerd') this.reducerStats.clankerd += 1;
    else this.reducerStats.js += 1;
    this.runs.set(runId, state);
    for (const effect of effects) {
      if (effect.type === 'PERSIST') {
        atomicWriteJson(this.runFile(runId), state);
      } else if (effect.type === 'NOTIFY_UI') {
        try { this.hostAdapter.onUpdate?.(state, event); } catch { /* ignore UI observer errors */ }
        this.notifyWaiters(runId);
      } else {
        void this.executeEffect(runId, effect);
      }
    }
    return state;
  }

  dispatch(runId: string, event: RoutineEvent): RoutineRunState | null {
    const prev = this.runs.get(runId);
    if (!prev) return null;
    const { state, effects } = reduceRoutine(prev, { ...event, now: this.now() });
    return this._applyTransition(runId, state, effects, event, 'js');
  }

  /**
   * Executes a transition via `clankerd` (`clanker/routine.reduce`) when a live daemon client
   * is attached, falling back transparently to local JS `reduceRoutine` on disconnect or error.
   * Serializes concurrent async transitions per `runId` so lane events never race.
   */
  dispatchAsync(runId: string, event: RoutineEvent): Promise<RoutineRunState | null> {
    const svc = this._resolveDaemonClient();
    if (!svc) {
      return Promise.resolve(this.dispatch(runId, event));
    }
    this._pendingDispatches.set(runId, (this._pendingDispatches.get(runId) || 0) + 1);
    const tail: Promise<unknown> = this._dispatchQueues.get(runId) || Promise.resolve();
    const runTask = async (): Promise<RoutineRunState | null> => {
      const prev = this.runs.get(runId);
      if (!prev) return null;
      const stampedEvent: RoutineEvent = { ...event, now: this.now() };
      const epochBefore = this._stateEpoch.get(runId) || 0;
      const activeSvc = this._resolveDaemonClient();
      let res: { source: 'clankerd' | 'js'; state: RoutineRunState; effects: RoutineEffect[] } = activeSvc
        ? await reduceRoutineViaDaemon(prev, stampedEvent, { daemonClient: activeSvc })
        : { source: 'js', ...reduceRoutine(prev, stampedEvent) };
      if ((this._stateEpoch.get(runId) || 0) !== epochBefore) {
        const latest = this.runs.get(runId);
        if (!latest) return null;
        const retrySvc = this._resolveDaemonClient();
        res = retrySvc
          ? await reduceRoutineViaDaemon(latest, stampedEvent, { daemonClient: retrySvc })
          : { source: 'js', ...reduceRoutine(latest, stampedEvent) };
      }
      return this._applyTransition(runId, res.state, res.effects, event, res.source || 'js');
    };
    const next = tail.catch(() => {}).then(runTask).finally(() => {
      const remaining = (this._pendingDispatches.get(runId) || 1) - 1;
      if (remaining > 0) this._pendingDispatches.set(runId, remaining);
      else this._pendingDispatches.delete(runId);
      if (this._dispatchQueues.get(runId) === next) this._dispatchQueues.delete(runId);
      this.notifyWaiters(runId);
    });
    this._dispatchQueues.set(runId, next);
    return next;
  }

  _dispatchTransition(runId: string, event: RoutineEvent): Promise<RoutineRunState | null> {
    return this._resolveDaemonClient()
      ? this.dispatchAsync(runId, event)
      : Promise.resolve(this.dispatch(runId, event));
  }

  gitEnv(): NodeJS.ProcessEnv {
    return this.hostAdapter.gitEnv || process.env;
  }

  buildEnv(
    run: RoutineRunState,
    {
      step = null,
      lane = null,
      worktreePath = null,
    }: {
      step?: RoutineStep | null;
      lane?: RoutineTurnStep | RoutineSplitLaneDef | null;
      worktreePath?: string | null;
    } = {},
  ): Record<string, string> {
    const mediaInfo = typeof this.hostAdapter.getMediaBinEnv === 'function'
      ? (this.hostAdapter.getMediaBinEnv(run) || {})
      : {};
    const vars: Record<string, string> = {
      HOME: os.homedir(),
      REPO: run.repoRoot || '',
      WORKTREE: worktreePath || run.stagingWorktree?.path || run.repoRoot || '',
      LANE: lane?.id || step?.id || '',
      STEP: step?.id || '',
      RUN_ID: run.runId,
      CARGO_TARGET_DIR: process.env.CARGO_TARGET_DIR || '',
      CLANKER_MEDIA_DIR: mediaInfo.CLANKER_MEDIA_DIR || '',
      CLANKER_MEDIA_MANIFEST: mediaInfo.CLANKER_MEDIA_MANIFEST || '',
    };
    const defaultEnv = expandEnvTemplates(run.routine.defaults?.env || {}, vars);
    if (defaultEnv.CARGO_TARGET_DIR) vars.CARGO_TARGET_DIR = defaultEnv.CARGO_TARGET_DIR;
    const stepEnv = expandEnvTemplates(step?.env || {}, vars);
    if (stepEnv.CARGO_TARGET_DIR) vars.CARGO_TARGET_DIR = stepEnv.CARGO_TARGET_DIR;
    const laneEnv = expandEnvTemplates(lane?.env || {}, vars);
    return {
      ...(mediaInfo.CLANKER_MEDIA_DIR ? { CLANKER_MEDIA_DIR: mediaInfo.CLANKER_MEDIA_DIR } : {}),
      ...(mediaInfo.CLANKER_MEDIA_MANIFEST ? { CLANKER_MEDIA_MANIFEST: mediaInfo.CLANKER_MEDIA_MANIFEST } : {}),
      ...defaultEnv,
      ...stepEnv,
      ...laneEnv,
    };
  }

  async executeEffect(runId: string, effect: RoutineEffect): Promise<void> {
    const run = this.runs.get(runId);
    if (!run) return;
    try {
      switch (effect.type) {
        case 'CREATE_STAGING_WORKTREE': {
          await this.handleCreateStaging(runId);
          return;
        }
        case 'CREATE_LANE_WORKTREE': {
          await this.handleCreateLaneWorktree(runId, effect.stepId, effect.laneId);
          return;
        }
        case 'DISPATCH_TURN': {
          await this.handleDispatchTurn(runId, effect.stepId, effect.laneId);
          return;
        }
        case 'VERIFY_LANE_FILES': {
          await this.handleVerifyLaneFiles(runId, effect.stepId, effect.laneId);
          return;
        }
        case 'MERGE_LANES': {
          await this.handleMergeLanes(runId, effect.stepId, effect.laneIds);
          return;
        }
        case 'RUN_GATE': {
          await this.handleRunGate(runId, effect.stepId);
          return;
        }
        case 'STOP_ACTIVE_LANES': {
          const ctrl = this.activeControllers.get(runId);
          if (ctrl) { ctrl.abort(); this.activeControllers.delete(runId); }
          const current = this.runs.get(runId);
          if (current && typeof this.hostAdapter.stopLane === 'function') {
            for (const lane of Object.values(current.lanes)) {
              try { await this.hostAdapter.stopLane(current, lane); } catch { /* ignore */ }
            }
          }
          return;
        }
      }
    } catch (error) {
      const msg = errorMessage(error);
      if (effect.type === 'CREATE_STAGING_WORKTREE') await this._dispatchTransition(runId, { type: 'STAGING_READY', error: msg });
      else if (effect.type === 'CREATE_LANE_WORKTREE') await this._dispatchTransition(runId, { type: 'LANE_WORKTREE_READY', laneId: effect.laneId, error: msg });
      else if (effect.type === 'DISPATCH_TURN') await this._dispatchTransition(runId, { type: 'LANE_TURN_FAILED', laneId: effect.laneId, error: msg });
      else if (effect.type === 'VERIFY_LANE_FILES') await this._dispatchTransition(runId, { type: 'LANE_FILES_VERIFIED', laneId: effect.laneId, ok: false, error: msg });
      else if (effect.type === 'MERGE_LANES') await this._dispatchTransition(runId, { type: 'MERGE_RESULT', stepId: effect.stepId, ok: false, error: msg });
      else if (effect.type === 'RUN_GATE') await this._dispatchTransition(runId, { type: 'GATE_RESULT', stepId: effect.stepId, ok: false, results: [], error: msg });
    }
  }

  async handleCreateStaging(runId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run || !run.repoRoot) {
      await this._dispatchTransition(runId, { type: 'STAGING_READY', worktree: null });
      return;
    }
    const repoRoot = run.repoRoot;
    const base = run.routine.baseBranch || 'HEAD';
    const stagingBranch = run.routine.stagingBranch || `clanker/routine-${slugId(run.routineId, 'run').slice(0, 24)}-${run.runId.slice(-6)}`;
    if (PROTECTED_BRANCHES.has(stagingBranch.toLowerCase())) {
      throw new Error(`Refusing to use protected branch "${stagingBranch}" as staging trunk.`);
    }
    const made = await gitTree.withRepoLock(repoRoot, () => chatWorktree.createWorktreeAsync({
      repoRoot,
      title: `routine-${run.routineId}`,
      chatId: run.runId,
      base,
      branch: stagingBranch,
      env: this.gitEnv(),
    }));
    await this._dispatchTransition(runId, {
      type: 'STAGING_READY',
      worktree: {
        path: made.path,
        branch: made.branch,
        base: made.base,
        baseCommit: made.baseCommit,
        repoRoot: made.repoRoot,
        managed: true,
      },
    });
  }

  async handleCreateLaneWorktree(runId: string, _stepId: string, laneId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run || !run.repoRoot) {
      await this._dispatchTransition(runId, { type: 'LANE_WORKTREE_READY', laneId, worktree: null });
      return;
    }
    const repoRoot = run.repoRoot;
    // Base each lane off the staging trunk HEAD so multi-step routines build sequentially on prior steps.
    const baseRef = run.stagingWorktree?.branch || run.routine.baseBranch || 'HEAD';
    const laneBranch = `clanker/rtn-${run.runId.slice(-6)}-${slugId(laneId, 'lane').slice(0, 24)}`;
    const made = await gitTree.withRepoLock(repoRoot, () => chatWorktree.createWorktreeAsync({
      repoRoot,
      title: `${run.routineId}-${laneId}`,
      chatId: `${run.runId}-${laneId}`,
      base: baseRef,
      branch: laneBranch,
      env: this.gitEnv(),
    }));
    await this._dispatchTransition(runId, {
      type: 'LANE_WORKTREE_READY',
      laneId,
      worktree: {
        path: made.path,
        branch: made.branch,
        base: made.base,
        baseCommit: made.baseCommit,
        repoRoot: made.repoRoot,
        managed: true,
      },
    });
  }

  async handleDispatchTurn(runId: string, stepId: string, laneId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return;
    const step = run.routine.steps.find((s) => s.id === stepId);
    const laneState = run.lanes[laneId];
    const laneDef: RoutineTurnStep | RoutineSplitLaneDef | undefined = step?.kind === 'split'
      ? step.lanes.find((l) => l.id === laneId)
      : (step?.kind === 'turn' ? step : undefined);
    if (!step || !laneState || !laneDef) throw new Error(`Missing step/lane definition (${stepId}/${laneId}).`);

    const workspaceDir = laneState.worktree?.path || run.stagingWorktree?.path || run.repoRoot;
    if (this.hostAdapter.extensionPath && workspaceDir && chatWorktree.realPath(workspaceDir) === chatWorktree.realPath(this.hostAdapter.extensionPath)) {
      throw new Error('Refusing to run routine turn directly inside the live extension host directory; use an isolated worktree.');
    }
    const env = this.buildEnv(run, { step, lane: laneDef, worktreePath: workspaceDir });
    const modelId = laneDef.model || run.routine.defaults?.model || 'auto';

    // Optional live quota & budget gate (opt-in when routine.budget, readQuotas, or quotaGate is supplied).
    const hooks = this.runHooks.get(runId) || {};
    const readQuotasFn = hooks.readQuotas || this.readQuotas;
    const quotaGateFn = hooks.quotaGate || this.quotaGate;
    const budget = run.routine?.budget || null;
    const hasHardBudget = Boolean(budget && (budget.maxTokens != null || budget.maxUsd != null));
    if (quotaGateFn || readQuotasFn || hasHardBudget) {
      const spentTokens = Number(run.budgetUsage?.tokens || 0);
      const spentUsd = Number(run.budgetUsage?.usd || 0);
      const role = (stepId === 'fix' || laneId === 'fix' || /^fix[-_]/.test(String(laneId || ''))) ? 'editor' : 'scout';
      const quotas = readQuotasFn ? await readQuotasFn({ run, step, lane: laneDef, agent: modelId, role }) : null;
      const effectiveBudget: RoutineBudget | null = readQuotasFn || quotaGateFn
        ? budget
        : { maxTokens: budget?.maxTokens ?? null, maxUsd: budget?.maxUsd ?? null };
      const gate = quotaGateFn
        ? await quotaGateFn({ quotas, budget: effectiveBudget, spentTokens, spentUsd, agent: modelId, role, run, step, lane: laneDef })
        : evaluateQuotaBudgetGate({ quotas, budget: effectiveBudget, spentTokens, spentUsd, agent: modelId, role });
      const stillRunning = this.runs.get(runId);
      if (!stillRunning || stillRunning.status !== 'running') return;
      if (gate && gate.allow === false) {
        if (gate.waitForReset) {
          await this._dispatchTransition(runId, {
            type: 'QUOTA_HOLD',
            agent: modelId,
            resetsAt: gate.resetsAt || null,
            reason: gate.reason || 'Provider quota below reserve floor.',
          });
        } else {
          await this._dispatchTransition(runId, {
            type: 'LANE_TURN_FAILED',
            laneId,
            error: gate.reason || 'Routine budget exhausted.',
            noRetry: true,
          });
        }
        return;
      }
    }

    const result = await this.hostAdapter.runTurn({
      run,
      step,
      lane: laneDef,
      laneState,
      workspaceDir,
      modelId,
      prompt: laneDef.prompt,
      env,
      onStarted: ({ chatId }) => { void this._dispatchTransition(runId, { type: 'LANE_TURN_STARTED', laneId, chatId }); },
      onTool: (tool) => { void this._dispatchTransition(runId, { type: 'LANE_TOOL_PROGRESS', laneId, tool }); },
    });

    const latest = this.runs.get(runId);
    if (!latest || latest.status !== 'running') return;

    // Accumulate optional turn usage telemetry on the run state so subsequent turns and loop summaries see it.
    const deltaTokens = Number(
      result?.tokens ?? result?.tokensUsed ?? result?.usage?.totalTokens ?? result?.usage?.tokens ?? 0
    );
    const deltaUsd = Number(result?.costUsd ?? result?.usd ?? result?.usage?.costUsd ?? 0);
    if ((Number.isFinite(deltaTokens) && deltaTokens > 0) || (Number.isFinite(deltaUsd) && deltaUsd > 0)) {
      const prevUsage = latest.budgetUsage || { tokens: 0, usd: 0 };
      latest.budgetUsage = {
        tokens: prevUsage.tokens + (Number.isFinite(deltaTokens) && deltaTokens > 0 ? deltaTokens : 0),
        usd: prevUsage.usd + (Number.isFinite(deltaUsd) && deltaUsd > 0 ? deltaUsd : 0),
      };
    }

    if (result?.quotaHold) {
      await this._dispatchTransition(runId, {
        type: 'QUOTA_HOLD',
        agent: result.quotaHold.agent || modelId,
        resetsAt: result.quotaHold.resetsAt || null,
        reason: result.quotaHold.reason || 'Quota reached.',
      });
      return;
    }
    if (result && result.ok === false) {
      await this._dispatchTransition(runId, {
        type: 'LANE_TURN_FAILED',
        laneId,
        error: result.error || 'Turn failed.',
        noRetry: Boolean(result.noRetry),
      });
      return;
    }

    let headCommit: string | null = null;
    if (workspaceDir && run.repoRoot) {
      try {
        headCommit = (await gitTree.execGit(workspaceDir, ['rev-parse', 'HEAD'])).trim();
      } catch { /* non-git */ }
    }
    await this._dispatchTransition(runId, {
      type: 'LANE_TURN_DONE',
      laneId,
      summary: result?.summary || 'Completed.',
      headCommit,
    });
  }

  async handleVerifyLaneFiles(runId: string, stepId: string, laneId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return;
    const step = run.routine.steps.find((s) => s.id === stepId);
    const laneDef: RoutineTurnStep | RoutineSplitLaneDef | undefined = step?.kind === 'split'
      ? step.lanes.find((l) => l.id === laneId)
      : (step?.kind === 'turn' ? step : undefined);
    const laneState = run.lanes[laneId];
    if (!laneDef || !laneState) return;

    const wt = laneState.worktree || run.stagingWorktree;
    if (!wt?.path || !run.repoRoot) {
      await this._dispatchTransition(runId, { type: 'LANE_FILES_VERIFIED', laneId, ok: true, changedFiles: [], violations: [] });
      return;
    }
    const wtPath = wt.path;
    const repoRoot = run.repoRoot;

    const baseCommit = wt.baseCommit || 'HEAD';
    const changes = chatWorktree.changesAgainstBase({ path: wtPath, baseCommit, env: this.gitEnv() });
    const changedFiles = changes.map((c) => c.file);
    const scope = verifyPathScope(changedFiles, { allow: laneDef.allow || [], deny: laneDef.deny || [] });
    if (!scope.ok) {
      await this._dispatchTransition(runId, {
        type: 'LANE_FILES_VERIFIED',
        laneId,
        ok: false,
        changedFiles,
        violations: scope.violations,
      });
      return;
    }

    // If the lane has uncommitted verified edits on its own isolated worktree branch, commit them cleanly so merge works.
    let headCommit = laneState.headCommit;
    const status = await chatWorktree.worktreeStatusAsync({ path: wtPath, baseCommit, env: this.gitEnv() });
    if (status.dirty > 0 && laneState.worktree?.managed) {
      await gitTree.withRepoLock(repoRoot, async () => {
        await gitTree.execGit(wtPath, ['add', '-A']);
        const staged = (await gitTree.execGit(wtPath, ['diff', '--cached', '--name-only'])).trim();
        if (staged) {
          await gitTree.execGit(wtPath, ['commit', '-m', `routine(${run.routineId}/${laneId}): ${laneDef.title}`]);
        }
      });
    }
    try {
      headCommit = (await gitTree.execGit(wtPath, ['rev-parse', 'HEAD'])).trim();
    } catch { /* ignore */ }

    await this._dispatchTransition(runId, {
      type: 'LANE_FILES_VERIFIED',
      laneId,
      ok: true,
      changedFiles,
      violations: [],
      headCommit,
    });
  }

  async handleMergeLanes(runId: string, stepId: string, laneIds: string[]): Promise<void> {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return;
    const step = run.routine.steps.find((s) => s.id === stepId);
    const stepState = run.stepStates[stepId];
    if (!step || step.kind !== 'merge' || !stepState) return;

    const staging = run.stagingWorktree;
    if (!staging?.path || !run.repoRoot) {
      await this._dispatchTransition(runId, { type: 'MERGE_RESULT', stepId, ok: true, mergedLanes: laneIds });
      return;
    }
    const stagingPath = staging.path;
    const repoRoot = run.repoRoot;

    const alreadyMerged = new Set(stepState.mergedLanes || []);
    const mergedNow: string[] = [];

    for (const laneId of laneIds) {
      if (alreadyMerged.has(laneId)) continue;
      const lane = run.lanes[laneId];
      if (!lane?.worktree?.branch) {
        mergedNow.push(laneId);
        continue;
      }
      const laneBranch = lane.worktree.branch;
      // Check if lane has any new commits relative to staging HEAD
      const aheadOut = (await gitTree.execGit(stagingPath, ['rev-list', '--count', `HEAD..${laneBranch}`]).catch(() => '0')).trim();
      if (Number(aheadOut) === 0) {
        mergedNow.push(laneId);
        continue;
      }

      // 1. Pre-check with `git merge-tree --write-tree` (non-destructive conflict check, Git >= 2.38)
      const precheck = await new Promise<MergeTreePrecheck>((resolve) => {
        const child = spawn('git', ['merge-tree', '--write-tree', 'HEAD', laneBranch], {
          cwd: stagingPath,
          env: gitTree.gitEnv(this.gitEnv()),
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        let out = '';
        let err = '';
        child.stdout?.on('data', (c: Buffer) => { out += c.toString('utf8'); });
        child.stderr?.on('data', (c: Buffer) => { err += c.toString('utf8'); });
        child.on('error', () => resolve({ supported: false }));
        child.on('close', (code) => {
          if (/unknown option|usage: git merge-tree/i.test(err)) resolve({ supported: false });
          else resolve({ supported: true, ok: code === 0, out, err });
        });
      });

      if (precheck.supported && !precheck.ok) {
        const files = parseMergeTreeConflicts(precheck.out);
        await this._dispatchTransition(runId, {
          type: 'MERGE_RESULT',
          stepId,
          ok: false,
          mergedLanes: mergedNow,
          conflict: {
            laneId,
            branch: laneBranch,
            files,
            message: `Merge conflict merging "${laneBranch}" into "${staging.branch}"${files.length ? `: ${files.join(', ')}` : ''}.`,
          },
        });
        return;
      }

      // 2. Execute the actual merge into the staging trunk worktree under repo lock
      const mergeErr = await gitTree.withRepoLock(repoRoot, async (): Promise<{ files: string[]; message: string } | null> => {
        try {
          if (step.strategy === 'squash') {
            await gitTree.execGit(stagingPath, ['merge', '--squash', laneBranch]);
            await gitTree.execGit(stagingPath, ['commit', '-m', `routine(${run.routineId}): squash ${laneId} (${laneBranch})`]);
          } else {
            await gitTree.execGit(stagingPath, ['merge', '--no-ff', '-m', `routine(${run.routineId}): merge ${laneId} (${laneBranch})`, laneBranch]);
          }
          return null;
        } catch (err) {
          let conflictFiles: string[] = [];
          try {
            const unmerged = (await gitTree.execGit(stagingPath, ['diff', '--name-only', '--diff-filter=U'])).trim();
            conflictFiles = unmerged ? unmerged.split(/\r?\n/).filter(Boolean) : [];
          } catch { /* ignore */ }
          try { await gitTree.execGit(stagingPath, ['merge', '--abort']); } catch { /* ignore */ }
          return { files: conflictFiles, message: errorMessage(err) };
        }
      });

      if (mergeErr) {
        await this._dispatchTransition(runId, {
          type: 'MERGE_RESULT',
          stepId,
          ok: false,
          mergedLanes: mergedNow,
          conflict: {
            laneId,
            branch: laneBranch,
            files: mergeErr.files,
            message: `Merge conflict merging "${laneBranch}" into "${staging.branch}"${mergeErr.files.length ? `: ${mergeErr.files.join(', ')}` : ''}.`,
          },
        });
        return;
      }
      mergedNow.push(laneId);
      // Clean up temporary managed lane worktree directory once its branch is safely merged into staging.
      const laneWorktree = lane.worktree;
      if (laneWorktree?.managed && laneWorktree.path) {
        const laneWtPath = laneWorktree.path;
        try {
          await gitTree.withRepoLock(repoRoot, async () => {
            const st = await chatWorktree.worktreeStatusAsync({ path: laneWtPath, baseCommit: laneWorktree.baseCommit, env: this.gitEnv() });
            if (st.dirty === 0) {
              await chatWorktree.removeWorktreeAsync({ ...laneWorktree, repoRoot, force: false, env: this.gitEnv() });
            }
          });
        } catch { /* non-fatal cleanup */ }
      }
    }

    await this._dispatchTransition(runId, { type: 'MERGE_RESULT', stepId, ok: true, mergedLanes: mergedNow });
  }

  async handleRunGate(runId: string, stepId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return;
    const step = run.routine.steps.find((s) => s.id === stepId);
    if (!step || step.kind !== 'gate') return;

    const cwd = run.stagingWorktree?.path || run.repoRoot || this.sessionDir;
    const env = this.buildEnv(run, { step, worktreePath: cwd });
    const timeoutMs = (step.timeoutMinutes || 15) * 60_000;
    const ctrl = new AbortController();
    this.activeControllers.set(runId, ctrl);

    const results: GateCommandResult[] = [];
    let allOk = true;
    for (let i = 0; i < step.commands.length; i++) {
      const command = step.commands[i];
      const logPath = path.join(cwd, '_work', 'clanker', runId, `${slugId(stepId, 'gate')}-${i + 1}.log`);
      const res = await runGateCommand({ command, cwd, env, timeoutMs, logPath, signal: ctrl.signal });
      results.push(res);
      if (!res.ok) {
        allOk = false;
        break;
      }
    }
    this.activeControllers.delete(runId);
    const latest = this.runs.get(runId);
    if (!latest || latest.status !== 'running') return;
    await this._dispatchTransition(runId, { type: 'GATE_RESULT', stepId, ok: allOk, results });
  }
}

module.exports = {
  RoutineRunner,
  runGateCommand,
  parseMergeTreeConflicts,
};
