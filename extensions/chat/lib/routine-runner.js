'use strict';

// Host orchestrator for Markdown & parallel-queue Routines (LOOP-04 / LOOP-05).
// Persists atomic run state to <sessionDir>/routines/<runId>.json and drives routine-reducer.js
// against real git worktrees, zero-token allow/deny checks, shell gates, and injected child ChatRuns.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const chatWorktree = require('./chat-worktree.js');
const gitTree = require('./git-tree.js');
const {
  verifyPathScope,
  expandEnvTemplates,
  slugId,
} = require('./routine-parser.js');
const {
  TERMINAL_RUN_STATUSES,
  createRunState,
  reduceRoutine,
  reduceRoutineViaDaemon,
} = require('./routine-reducer.js');
const { evaluateQuotaBudgetGate } = require('./loop-routine-bridge.js');

const GATE_TAIL_BYTES = 16 * 1024;
const PROTECTED_BRANCHES = new Set(['main', 'master']);

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function makeRunId(routineId) {
  const short = crypto.randomBytes(4).toString('hex');
  return `rtn_${slugId(routineId, 'run').slice(0, 24)}_${short}`;
}

function parseMergeTreeConflicts(stdout) {
  const files = new Set();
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

/** Runs one shell command in `cwd` with bounded in-memory tail and full log saved to `logPath`. */
function runGateCommand({ command, cwd, env, timeoutMs = 15 * 60_000, logPath = null, signal = null }) {
  return new Promise((resolve) => {
    const started = Date.now();

    let logStream = null;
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

    const append = (chunk) => {
      const str = chunk.toString('utf8');
      if (logStream) logStream.write(str);
      tail += str;
      if (tail.length > GATE_TAIL_BYTES) tail = tail.slice(tail.length - GATE_TAIL_BYTES);
    };

    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

    const killChild = () => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 1500).unref?.();
    };

    const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; killChild(); }, timeoutMs) : null;
    timer?.unref?.();

    const onAbort = () => { aborted = true; killChild(); };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    const finish = (code, errMsg = '') => {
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
  /**
   * @param {object} opts
   * @param {string} opts.sessionDir
   * @param {object} opts.hostAdapter - `{ runTurn, stopLane?, onUpdate?, gitEnv?, extensionPath? }`
   * @param {() => number} [opts.now]
   * @param {object | null} [opts.clankerdClient]
   */
  constructor({ sessionDir, hostAdapter, now = () => Date.now(), readQuotas = null, quotaGate = null, clankerdClient = null } = {}) {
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
    this.lastReducerSource = null;
    this.reducerStats = { clankerd: 0, js: 0 };
    this.runs = new Map();
    this.runHooks = new Map(); // runId -> { readQuotas?, quotaGate? }
    this.activeControllers = new Map(); // runId -> AbortController
    this.waiters = new Map(); // runId -> Array<() => void>
    this._dispatchQueues = new Map(); // runId -> Promise
    this._pendingDispatches = new Map(); // runId -> number
    this._stateEpoch = new Map(); // runId -> number
    this.loadAndReconcile();
  }

  /** Attaches or detaches a live `ClankerdClient` for daemon-first `clanker/routine.reduce` transitions. */
  setClankerdClient(client) {
    this.clankerdClient = client || null;
  }

  _resolveDaemonClient() {
    const client = this.clankerdClient;
    if (!client) return null;
    if (client.dead || client.state === 'closed') return null;
    if (typeof client.supportsService === 'function' && !client.supportsService('routine', 1)) return null;
    if (typeof client.routineReduce !== 'function') return null;
    return client;
  }

  runFile(runId) {
    return path.join(this.routinesDir, `${runId}.json`);
  }

  loadTrustSet() {
    const data = readJsonSafe(this.trustFile, { trusted: [] });
    return new Set(Array.isArray(data?.trusted) ? data.trusted : []);
  }

  saveTrustHash(hash) {
    if (!hash) return;
    const set = this.loadTrustSet();
    set.add(hash);
    atomicWriteJson(this.trustFile, { trusted: [...set] });
  }

  isGateTrusted(hash) {
    if (!hash) return true;
    return this.loadTrustSet().has(hash);
  }

  /** Reloads persisted runs on boot and reconciles any interrupted in-flight runs to `paused`. */
  loadAndReconcile() {
    if (!fs.existsSync(this.routinesDir)) return;
    for (const name of fs.readdirSync(this.routinesDir)) {
      if (!name.endsWith('.json')) continue;
      const loaded = readJsonSafe(path.join(this.routinesDir, name));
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

  get(runId) {
    return this.runs.get(runId) || null;
  }

  list({ parentChatId = null, projectId = null } = {}) {
    const all = [...this.runs.values()];
    return all
      .filter((r) => (!parentChatId || r.parentChatId === parentChatId) && (!projectId || r.projectId === projectId))
      .sort((a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || ''));
  }

  /** Returns the active (non-terminal) routine run blocking a parent chat, if any. */
  activeRunForChat(parentChatId) {
    if (!parentChatId) return null;
    for (const run of this.runs.values()) {
      if (run.parentChatId === parentChatId && !TERMINAL_RUN_STATUSES.has(run.status)) return run;
    }
    return null;
  }

  _prepareInitialRun({ routine, parentChatId, projectId = null, repoRoot = null, trustApproved = false, readQuotas = null, quotaGate = null } = {}) {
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
  start(opts = {}) {
    const runId = this._prepareInitialRun(opts);
    this.dispatch(runId, { type: 'START' });
    return this.runs.get(runId);
  }

  /** Starts a new routine run via `dispatchAsync` (using live `clankerd` `routine.reduce` when attached). */
  async startAsync(opts = {}) {
    const runId = this._prepareInitialRun(opts);
    await this.dispatchAsync(runId, { type: 'START' });
    return this.runs.get(runId);
  }

  approveGateTrust(runId, { remember = false } = {}) {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`Unknown routine run "${runId}".`);
    if (remember && run.gateTrustHash) this.saveTrustHash(run.gateTrustHash);
    return this.dispatch(runId, { type: 'APPROVE_GATE_TRUST' });
  }

  rejectGateTrust(runId) {
    return this.dispatch(runId, { type: 'REJECT_GATE_TRUST' });
  }

  pause(runId) { return this.dispatch(runId, { type: 'PAUSE' }); }
  resume(runId) { return this.dispatch(runId, { type: 'RESUME' }); }
  cancel(runId, reason = 'Cancelled by user.') { return this.dispatch(runId, { type: 'CANCEL', reason }); }
  retryStep(runId, { stepId = null, laneId = null } = {}) { return this.dispatch(runId, { type: 'RETRY_STEP', stepId, laneId }); }
  skipStep(runId) { return this.dispatch(runId, { type: 'SKIP_STEP' }); }
  conflictResolved(runId) { return this.dispatch(runId, { type: 'CONFLICT_RESOLVED' }); }
  quotaHold(runId, { agent, resetsAt, reason }) { return this.dispatch(runId, { type: 'QUOTA_HOLD', agent, resetsAt, reason }); }
  quotaResumed(runId) { return this.dispatch(runId, { type: 'QUOTA_RESUMED' }); }
  updateLanePreview(runId, laneId, preview) { return this.dispatch(runId, { type: 'LANE_PREVIEW_UPDATE', laneId, preview }); }
  recordLaneSteer(runId, laneId, { by = 'user', prompt = '' } = {}) { return this.dispatch(runId, { type: 'LANE_STEERED', laneId, by, prompt }); }
  recordLaneHandoff(runId, { fromLaneId, toLaneId, note = '' } = {}) { return this.dispatch(runId, { type: 'LANE_HANDOFF', fromLaneId, toLaneId, note }); }
  updateSupervisor(runId, patch) { return this.dispatch(runId, { type: 'SUPERVISOR_UPDATE', patch }); }

  /** Resolves once the run reaches a non-running state (terminal, paused, waiting_conflict, waiting_quota, or awaiting_gate_trust). */
  waitForSettled(runId, { timeoutMs = 0 } = {}) {
    const isSettled = (r) => (!r || r.status !== 'running') && !(this._pendingDispatches.get(runId) > 0);
    const cur = this.runs.get(runId);
    if (isSettled(cur)) return Promise.resolve(cur || null);
    return new Promise((resolve, reject) => {
      let timer = null;
      const check = () => {
        const latest = this.runs.get(runId);
        if (isSettled(latest)) {
          if (timer) clearTimeout(timer);
          resolve(latest || null);
          return true;
        }
        return false;
      };
      if (!this.waiters.has(runId)) this.waiters.set(runId, []);
      this.waiters.get(runId).push(check);
      if (timeoutMs > 0) {
        timer = setTimeout(() => reject(new Error(`Routine ${runId} did not settle within ${timeoutMs}ms.`)), timeoutMs);
        timer.unref?.();
      }
    });
  }

  notifyWaiters(runId) {
    const list = this.waiters.get(runId);
    if (!list?.length) return;
    const remaining = list.filter((fn) => !fn());
    if (remaining.length) this.waiters.set(runId, remaining);
    else this.waiters.delete(runId);
  }

  _applyTransition(runId, state, effects, event, source = 'js') {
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

  dispatch(runId, event) {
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
  dispatchAsync(runId, event) {
    const svc = this._resolveDaemonClient();
    if (!svc) {
      return Promise.resolve(this.dispatch(runId, event));
    }
    this._pendingDispatches.set(runId, (this._pendingDispatches.get(runId) || 0) + 1);
    const tail = this._dispatchQueues.get(runId) || Promise.resolve();
    const runTask = async () => {
      const prev = this.runs.get(runId);
      if (!prev) return null;
      const stampedEvent = { ...event, now: this.now() };
      const epochBefore = this._stateEpoch.get(runId) || 0;
      const activeSvc = this._resolveDaemonClient();
      let res = activeSvc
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

  _dispatchTransition(runId, event) {
    return this._resolveDaemonClient()
      ? this.dispatchAsync(runId, event)
      : Promise.resolve(this.dispatch(runId, event));
  }

  gitEnv() {
    return this.hostAdapter.gitEnv || process.env;
  }

  buildEnv(run, { step = null, lane = null, worktreePath = null } = {}) {
    const mediaInfo = typeof this.hostAdapter.getMediaBinEnv === 'function'
      ? (this.hostAdapter.getMediaBinEnv(run) || {})
      : {};
    const vars = {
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

  async executeEffect(runId, effect) {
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
      const msg = String(error?.message || error);
      if (effect.type === 'CREATE_STAGING_WORKTREE') await this._dispatchTransition(runId, { type: 'STAGING_READY', error: msg });
      else if (effect.type === 'CREATE_LANE_WORKTREE') await this._dispatchTransition(runId, { type: 'LANE_WORKTREE_READY', laneId: effect.laneId, error: msg });
      else if (effect.type === 'DISPATCH_TURN') await this._dispatchTransition(runId, { type: 'LANE_TURN_FAILED', laneId: effect.laneId, error: msg });
      else if (effect.type === 'VERIFY_LANE_FILES') await this._dispatchTransition(runId, { type: 'LANE_FILES_VERIFIED', laneId: effect.laneId, ok: false, error: msg });
      else if (effect.type === 'MERGE_LANES') await this._dispatchTransition(runId, { type: 'MERGE_RESULT', stepId: effect.stepId, ok: false, error: msg });
      else if (effect.type === 'RUN_GATE') await this._dispatchTransition(runId, { type: 'GATE_RESULT', stepId: effect.stepId, ok: false, results: [], error: msg });
    }
  }

  async handleCreateStaging(runId) {
    const run = this.runs.get(runId);
    if (!run || !run.repoRoot) {
      await this._dispatchTransition(runId, { type: 'STAGING_READY', worktree: null });
      return;
    }
    const base = run.routine.baseBranch || 'HEAD';
    const stagingBranch = run.routine.stagingBranch || `clanker/routine-${slugId(run.routineId, 'run').slice(0, 24)}-${run.runId.slice(-6)}`;
    if (PROTECTED_BRANCHES.has(stagingBranch.toLowerCase())) {
      throw new Error(`Refusing to use protected branch "${stagingBranch}" as staging trunk.`);
    }
    const made = await gitTree.withRepoLock(run.repoRoot, () => chatWorktree.createWorktreeAsync({
      repoRoot: run.repoRoot,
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

  async handleCreateLaneWorktree(runId, stepId, laneId) {
    const run = this.runs.get(runId);
    if (!run || !run.repoRoot) {
      await this._dispatchTransition(runId, { type: 'LANE_WORKTREE_READY', laneId, worktree: null });
      return;
    }
    // Base each lane off the staging trunk HEAD so multi-step routines build sequentially on prior steps.
    const baseRef = run.stagingWorktree?.branch || run.routine.baseBranch || 'HEAD';
    const laneBranch = `clanker/rtn-${run.runId.slice(-6)}-${slugId(laneId, 'lane').slice(0, 24)}`;
    const made = await gitTree.withRepoLock(run.repoRoot, () => chatWorktree.createWorktreeAsync({
      repoRoot: run.repoRoot,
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

  async handleDispatchTurn(runId, stepId, laneId) {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return;
    const step = run.routine.steps.find((s) => s.id === stepId);
    const laneState = run.lanes[laneId];
    const laneDef = step?.kind === 'split' ? step.lanes.find((l) => l.id === laneId) : step;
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
      const effectiveBudget = readQuotasFn || quotaGateFn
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

    let headCommit = null;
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

  async handleVerifyLaneFiles(runId, stepId, laneId) {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return;
    const step = run.routine.steps.find((s) => s.id === stepId);
    const laneDef = step?.kind === 'split' ? step.lanes.find((l) => l.id === laneId) : step;
    const laneState = run.lanes[laneId];
    if (!laneDef || !laneState) return;

    const wt = laneState.worktree || run.stagingWorktree;
    if (!wt?.path || !run.repoRoot) {
      await this._dispatchTransition(runId, { type: 'LANE_FILES_VERIFIED', laneId, ok: true, changedFiles: [], violations: [] });
      return;
    }

    const baseCommit = wt.baseCommit || 'HEAD';
    const changes = chatWorktree.changesAgainstBase({ path: wt.path, baseCommit, env: this.gitEnv() });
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
    const status = await chatWorktree.worktreeStatusAsync({ path: wt.path, baseCommit, env: this.gitEnv() });
    if (status.dirty > 0 && laneState.worktree?.managed) {
      await gitTree.withRepoLock(run.repoRoot, async () => {
        await gitTree.execGit(wt.path, ['add', '-A']);
        const staged = (await gitTree.execGit(wt.path, ['diff', '--cached', '--name-only'])).trim();
        if (staged) {
          await gitTree.execGit(wt.path, ['commit', '-m', `routine(${run.routineId}/${laneId}): ${laneDef.title}`]);
        }
      });
    }
    try {
      headCommit = (await gitTree.execGit(wt.path, ['rev-parse', 'HEAD'])).trim();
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

  async handleMergeLanes(runId, stepId, laneIds) {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return;
    const step = run.routine.steps.find((s) => s.id === stepId);
    const stepState = run.stepStates[stepId];
    if (!step || !stepState) return;

    const staging = run.stagingWorktree;
    if (!staging?.path || !run.repoRoot) {
      await this._dispatchTransition(runId, { type: 'MERGE_RESULT', stepId, ok: true, mergedLanes: laneIds });
      return;
    }

    const alreadyMerged = new Set(stepState.mergedLanes || []);
    const mergedNow = [];

    for (const laneId of laneIds) {
      if (alreadyMerged.has(laneId)) continue;
      const lane = run.lanes[laneId];
      if (!lane?.worktree?.branch) {
        mergedNow.push(laneId);
        continue;
      }
      const laneBranch = lane.worktree.branch;
      // Check if lane has any new commits relative to staging HEAD
      const aheadOut = (await gitTree.execGit(staging.path, ['rev-list', '--count', `HEAD..${laneBranch}`]).catch(() => '0')).trim();
      if (Number(aheadOut) === 0) {
        mergedNow.push(laneId);
        continue;
      }

      // 1. Pre-check with `git merge-tree --write-tree` (non-destructive conflict check, Git >= 2.38)
      const precheck = await new Promise((resolve) => {
        const child = spawn('git', ['merge-tree', '--write-tree', 'HEAD', laneBranch], {
          cwd: staging.path,
          env: gitTree.gitEnv(this.gitEnv()),
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        let out = '';
        let err = '';
        child.stdout?.on('data', (c) => { out += c.toString('utf8'); });
        child.stderr?.on('data', (c) => { err += c.toString('utf8'); });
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
      const mergeErr = await gitTree.withRepoLock(run.repoRoot, async () => {
        try {
          if (step.strategy === 'squash') {
            await gitTree.execGit(staging.path, ['merge', '--squash', laneBranch]);
            await gitTree.execGit(staging.path, ['commit', '-m', `routine(${run.routineId}): squash ${laneId} (${laneBranch})`]);
          } else {
            await gitTree.execGit(staging.path, ['merge', '--no-ff', '-m', `routine(${run.routineId}): merge ${laneId} (${laneBranch})`, laneBranch]);
          }
          return null;
        } catch (err) {
          let conflictFiles = [];
          try {
            const unmerged = (await gitTree.execGit(staging.path, ['diff', '--name-only', '--diff-filter=U'])).trim();
            conflictFiles = unmerged ? unmerged.split(/\r?\n/).filter(Boolean) : [];
          } catch { /* ignore */ }
          try { await gitTree.execGit(staging.path, ['merge', '--abort']); } catch { /* ignore */ }
          return { files: conflictFiles, message: String(err.message || err) };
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
      if (lane.worktree?.managed && lane.worktree?.path) {
        try {
          await gitTree.withRepoLock(run.repoRoot, async () => {
            const st = await chatWorktree.worktreeStatusAsync({ path: lane.worktree.path, baseCommit: lane.worktree.baseCommit, env: this.gitEnv() });
            if (st.dirty === 0) {
              await chatWorktree.removeWorktreeAsync({ ...lane.worktree, repoRoot: run.repoRoot, force: false, env: this.gitEnv() });
            }
          });
        } catch { /* non-fatal cleanup */ }
      }
    }

    await this._dispatchTransition(runId, { type: 'MERGE_RESULT', stepId, ok: true, mergedLanes: mergedNow });
  }

  async handleRunGate(runId, stepId) {
    const run = this.runs.get(runId);
    if (!run || run.status !== 'running') return;
    const step = run.routine.steps.find((s) => s.id === stepId);
    if (!step) return;

    const cwd = run.stagingWorktree?.path || run.repoRoot || this.sessionDir;
    const env = this.buildEnv(run, { step, worktreePath: cwd });
    const timeoutMs = (step.timeoutMinutes || 15) * 60_000;
    const ctrl = new AbortController();
    this.activeControllers.set(runId, ctrl);

    const results = [];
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
