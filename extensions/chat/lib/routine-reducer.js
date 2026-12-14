'use strict';

// Pure deterministic state machine for Routine runs (LOOP-04 / LOOP-05).
// Zero I/O, zero Date.now() — all timestamps come from event.now. Ready for 1:1 Rust port in Slice 2.

const { gateTrustFingerprint } = require('./routine-parser.js');

const TERMINAL_RUN_STATUSES = new Set(['done', 'failed', 'cancelled', 'capped']);
const ACTIVE_LANE_STATUSES = new Set(['queued', 'running', 'verifying']);

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function isoNow(now) {
  if (typeof now === 'string') return now;
  const ms = Number.isFinite(now) ? now : 0;
  return new Date(ms).toISOString();
}

function nowMs(now) {
  if (Number.isFinite(now)) return now;
  const parsed = Date.parse(String(now || ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Creates the initial RoutineRun state conforming to rust/protocol/schema/routine-run.schema.json. */
function createRunState({
  runId,
  routine,
  parentChatId,
  projectId = null,
  repoRoot = null,
  gateTrustApproved = false,
  now = 0,
}) {
  const createdAt = isoNow(now);
  const stepStates = {};
  const lanes = {};
  for (const step of routine.steps || []) {
    stepStates[step.id] = {
      id: step.id,
      kind: step.kind,
      status: 'pending',
      attempts: 0,
      startedAt: null,
      endedAt: null,
      summary: null,
      error: null,
      ...(step.kind === 'gate' ? { gateResults: [] } : {}),
      ...(step.kind === 'merge' ? { mergedLanes: [] } : {}),
    };
    if (step.kind === 'split') {
      for (const lane of step.lanes) {
        lanes[lane.id] = {
          id: lane.id,
          stepId: step.id,
          title: lane.title,
          model: lane.model || routine.defaults?.model || 'auto',
          chatId: null,
          status: 'pending',
          attempts: 0,
          worktree: null,
          headCommit: null,
          changedFiles: [],
          violations: [],
          currentTool: null,
          preview: null,
          steers: [],
          handoffs: [],
          summary: null,
          error: null,
          startedAt: null,
          endedAt: null,
        };
      }
    } else if (step.kind === 'turn') {
      lanes[step.id] = {
        id: step.id,
        stepId: step.id,
        title: step.title,
        model: step.model || routine.defaults?.model || 'auto',
        chatId: null,
        status: 'pending',
        attempts: 0,
        worktree: null,
        headCommit: null,
        changedFiles: [],
        violations: [],
        currentTool: null,
        summary: null,
        error: null,
        startedAt: null,
        endedAt: null,
      };
    }
  }

  const trustHash = gateTrustFingerprint(routine);
  return {
    version: 1,
    runId,
    routineId: routine.id,
    title: routine.title,
    parentChatId,
    projectId,
    repoRoot,
    sourcePath: routine.sourcePath || null,
    sourceHash: routine.sourceHash || null,
    status: 'pending',
    stagingBranch: routine.stagingBranch || null,
    stagingWorktree: null,
    gateTrustHash: trustHash,
    gateTrustApproved: trustHash ? Boolean(gateTrustApproved) : true,
    currentStepIndex: 0,
    routine,
    stepStates,
    lanes,
    caps: {
      maxParallel: Math.min(6, Math.max(1, Number(routine.defaults?.maxParallel) || 3)),
      maxTurns: Math.min(100, Math.max(1, Number(routine.defaults?.maxTurns) || 24)),
      maxWallMinutes: Math.min(1440, Math.max(1, Number(routine.defaults?.maxWallMinutes) || 120)),
      maxRetries: Math.min(10, Math.max(0, Number(routine.defaults?.maxRetries ?? 2))),
    },
    counters: {
      turnsDispatched: 0,
      retriesUsed: 0,
      gatesRun: 0,
    },
    supervisor: {
      enabled: false,
      model: null,
      intervalSec: 45,
      maxTicks: 12,
      tickCount: 0,
      status: 'idle',
      autoResolveConflicts: true,
      lastTickAt: null,
      lastNote: null,
    },
    createdAt,
    startedAt: null,
    updatedAt: createdAt,
    endedAt: null,
    endReason: null,
    error: null,
    conflict: null,
    quotaHold: null,
  };
}

function checkWallCap(state, now) {
  if (!state.startedAt) return false;
  const elapsedMs = nowMs(now) - nowMs(state.startedAt);
  return elapsedMs >= state.caps.maxWallMinutes * 60_000;
}

function scheduleCurrentStep(state, effects, now) {
  if (state.status !== 'running') return;

  if (checkWallCap(state, now)) {
    state.status = 'capped';
    state.endedAt = isoNow(now);
    state.endReason = `Wall-clock cap reached (${state.caps.maxWallMinutes} min).`;
    effects.push({ type: 'STOP_ACTIVE_LANES', runId: state.runId });
    return;
  }

  const step = state.routine.steps[state.currentStepIndex];
  if (!step) {
    state.status = 'done';
    state.endedAt = isoNow(now);
    state.endReason = 'All routine steps completed.';
    return;
  }

  const ss = state.stepStates[step.id];
  if (ss.status === 'done' || ss.status === 'skipped') {
    state.currentStepIndex += 1;
    scheduleCurrentStep(state, effects, now);
    return;
  }

  if (step.kind === 'turn') {
    const lane = state.lanes[step.id];
    if (lane.status === 'done') {
      ss.status = 'done';
      ss.endedAt = isoNow(now);
      state.currentStepIndex += 1;
      scheduleCurrentStep(state, effects, now);
      return;
    }
    if (ACTIVE_LANE_STATUSES.has(lane.status)) return;
    if (state.counters.turnsDispatched >= state.caps.maxTurns) {
      state.status = 'capped';
      ss.status = 'paused';
      state.endedAt = isoNow(now);
      state.endReason = `Turn cap reached (${state.caps.maxTurns} turns).`;
      return;
    }
    ss.status = 'running';
    ss.startedAt = ss.startedAt || isoNow(now);
    ss.attempts += 1;
    lane.attempts += 1;
    lane.error = null;
    lane.violations = [];
    state.counters.turnsDispatched += 1;
    if (state.repoRoot && step.worktree === 'isolated' && !lane.worktree) {
      lane.status = 'queued';
      effects.push({ type: 'CREATE_LANE_WORKTREE', runId: state.runId, stepId: step.id, laneId: lane.id });
    } else {
      lane.status = 'running';
      lane.startedAt = lane.startedAt || isoNow(now);
      effects.push({ type: 'DISPATCH_TURN', runId: state.runId, stepId: step.id, laneId: lane.id });
    }
    return;
  }

  if (step.kind === 'split') {
    ss.status = 'running';
    ss.startedAt = ss.startedAt || isoNow(now);
    const maxPar = Math.min(state.caps.maxParallel, step.maxParallel || state.caps.maxParallel);
    const stepLanes = step.lanes.map((l) => state.lanes[l.id]);

    if (stepLanes.every((l) => l.status === 'done' || l.status === 'merged')) {
      ss.status = 'done';
      ss.endedAt = isoNow(now);
      state.currentStepIndex += 1;
      scheduleCurrentStep(state, effects, now);
      return;
    }

    let inFlight = stepLanes.filter((l) => ACTIVE_LANE_STATUSES.has(l.status)).length;
    for (const laneDef of step.lanes) {
      if (inFlight >= maxPar) break;
      const lane = state.lanes[laneDef.id];
      if (lane.status !== 'pending') continue;
      if (state.counters.turnsDispatched >= state.caps.maxTurns) {
        if (inFlight === 0) {
          state.status = 'capped';
          ss.status = 'paused';
          state.endedAt = isoNow(now);
          state.endReason = `Turn cap reached (${state.caps.maxTurns} turns).`;
        }
        break;
      }
      lane.attempts += 1;
      lane.error = null;
      lane.violations = [];
      state.counters.turnsDispatched += 1;
      inFlight += 1;
      if (state.repoRoot && laneDef.worktree !== 'shared' && !lane.worktree) {
        lane.status = 'queued';
        effects.push({ type: 'CREATE_LANE_WORKTREE', runId: state.runId, stepId: step.id, laneId: lane.id });
      } else {
        lane.status = 'running';
        lane.startedAt = lane.startedAt || isoNow(now);
        effects.push({ type: 'DISPATCH_TURN', runId: state.runId, stepId: step.id, laneId: lane.id });
      }
    }
    return;
  }

  if (step.kind === 'merge') {
    if (ss.status === 'running') return;
    ss.status = 'running';
    ss.startedAt = ss.startedAt || isoNow(now);
    ss.attempts += 1;
    ss.error = null;
    effects.push({ type: 'MERGE_LANES', runId: state.runId, stepId: step.id, laneIds: [...step.from] });
    return;
  }

  if (step.kind === 'gate') {
    if (ss.status === 'running') return;
    if (state.gateTrustHash && !state.gateTrustApproved) {
      state.status = 'awaiting_gate_trust';
      return;
    }
    ss.status = 'running';
    ss.startedAt = ss.startedAt || isoNow(now);
    ss.attempts += 1;
    ss.error = null;
    state.counters.gatesRun += 1;
    effects.push({ type: 'RUN_GATE', runId: state.runId, stepId: step.id });
  }
}

function isStaleAttempt(lane, attempt) {
  if (attempt === undefined || attempt === null) return false;
  return attempt === 0 || attempt !== lane.attempts || lane.status === 'pending';
}

/**
 * Pure transition: `(prevState, event) => { state, effects }`.
 */
function reduceRoutine(prevState, event) {
  const state = clone(prevState);
  const effects = [];
  const now = event?.now ?? 0;
  const ts = isoNow(now);
  state.updatedAt = ts;

  const isTerminal = TERMINAL_RUN_STATUSES.has(state.status);

  switch (event?.type) {
    case 'START': {
      if (state.status !== 'pending') break;
      if (state.gateTrustHash && !state.gateTrustApproved) {
        state.status = 'awaiting_gate_trust';
        break;
      }
      state.status = 'running';
      state.startedAt = ts;
      if (state.repoRoot && !state.stagingWorktree) {
        effects.push({ type: 'CREATE_STAGING_WORKTREE', runId: state.runId });
      } else {
        scheduleCurrentStep(state, effects, now);
      }
      break;
    }

    case 'APPROVE_GATE_TRUST': {
      if (state.status !== 'awaiting_gate_trust') break;
      state.gateTrustApproved = true;
      state.status = 'running';
      state.startedAt = state.startedAt || ts;
      if (state.repoRoot && !state.stagingWorktree) {
        effects.push({ type: 'CREATE_STAGING_WORKTREE', runId: state.runId });
      } else {
        scheduleCurrentStep(state, effects, now);
      }
      break;
    }

    case 'REJECT_GATE_TRUST': {
      if (state.status !== 'awaiting_gate_trust') break;
      state.status = 'cancelled';
      state.endedAt = ts;
      state.endReason = 'Gate trust approval was declined.';
      break;
    }

    case 'STAGING_READY': {
      if (state.status !== 'running') break;
      if (event.error) {
        state.status = 'failed';
        state.endedAt = ts;
        state.error = String(event.error);
        state.endReason = `Staging worktree failed: ${state.error}`;
        break;
      }
      state.stagingWorktree = event.worktree || null;
      state.stagingBranch = event.worktree?.branch || state.stagingBranch;
      scheduleCurrentStep(state, effects, now);
      break;
    }

    case 'LANE_WORKTREE_READY': {
      const lane = state.lanes[event.laneId];
      if (!lane || isTerminal || isStaleAttempt(lane, event.attempt)) break;
      if (event.error) {
        lane.status = 'failed';
        lane.error = String(event.error);
        lane.endedAt = ts;
        const step = state.routine.steps[state.currentStepIndex];
        const ss = state.stepStates[lane.stepId];
        if (step?.onFail === 'abort') {
          state.status = 'failed';
          if (ss) { ss.status = 'failed'; ss.error = lane.error; ss.endedAt = ts; }
          state.endedAt = ts;
          state.error = lane.error;
          state.endReason = `Lane "${lane.id}" worktree setup failed.`;
          effects.push({ type: 'STOP_ACTIVE_LANES', runId: state.runId });
        } else {
          state.status = 'paused';
          if (ss) { ss.status = 'paused'; ss.error = lane.error; }
          state.error = lane.error;
        }
        break;
      }
      lane.worktree = event.worktree || null;
      if (state.status === 'running') {
        lane.status = 'running';
        lane.startedAt = lane.startedAt || ts;
        effects.push({ type: 'DISPATCH_TURN', runId: state.runId, stepId: lane.stepId, laneId: lane.id });
      } else {
        lane.status = 'paused';
      }
      break;
    }

    case 'LANE_TURN_STARTED': {
      const lane = state.lanes[event.laneId];
      if (!lane || isStaleAttempt(lane, event.attempt)) break;
      lane.chatId = event.chatId || lane.chatId;
      lane.startedAt = lane.startedAt || ts;
      break;
    }

    case 'LANE_TOOL_PROGRESS': {
      const lane = state.lanes[event.laneId];
      if (!lane || isStaleAttempt(lane, event.attempt)) break;
      lane.currentTool = event.tool || null;
      break;
    }

    case 'LANE_TURN_DONE': {
      const lane = state.lanes[event.laneId];
      if (!lane || isTerminal || isStaleAttempt(lane, event.attempt)) break;
      lane.currentTool = null;
      lane.summary = event.summary || lane.summary;
      lane.headCommit = event.headCommit || lane.headCommit;
      lane.status = 'verifying';
      effects.push({ type: 'VERIFY_LANE_FILES', runId: state.runId, stepId: lane.stepId, laneId: lane.id });
      break;
    }

    case 'LANE_FILES_VERIFIED': {
      const lane = state.lanes[event.laneId];
      if (!lane || isTerminal || isStaleAttempt(lane, event.attempt)) break;
      lane.changedFiles = Array.isArray(event.changedFiles) ? event.changedFiles : [];
      lane.violations = Array.isArray(event.violations) ? event.violations : [];
      lane.headCommit = event.headCommit || lane.headCommit;
      if (event.ok) {
        lane.status = 'done';
        lane.endedAt = ts;
        scheduleCurrentStep(state, effects, now);
      } else {
        lane.status = 'failed';
        lane.error = lane.violations.length
          ? `File scope violation: ${lane.violations.join('; ')}`
          : String(event.error || 'File verification failed.');
        lane.endedAt = ts;
        const step = state.routine.steps[state.currentStepIndex];
        const ss = state.stepStates[lane.stepId];
        if (step?.onFail === 'abort') {
          state.status = 'failed';
          if (ss) { ss.status = 'failed'; ss.error = lane.error; ss.endedAt = ts; }
          state.endedAt = ts;
          state.error = lane.error;
          state.endReason = lane.error;
          effects.push({ type: 'STOP_ACTIVE_LANES', runId: state.runId });
        } else {
          state.status = 'paused';
          if (ss) { ss.status = 'paused'; ss.error = lane.error; }
          state.error = lane.error;
          effects.push({ type: 'STOP_ACTIVE_LANES', runId: state.runId });
        }
      }
      break;
    }

    case 'LANE_TURN_FAILED': {
      const lane = state.lanes[event.laneId];
      if (!lane || isTerminal || isStaleAttempt(lane, event.attempt)) break;
      lane.currentTool = null;
      lane.error = String(event.error || 'Turn failed.');
      const step = state.routine.steps.find((s) => s.id === lane.stepId);
      const laneDef = step?.kind === 'split' ? step.lanes.find((l) => l.id === lane.id) : step;
      const laneMaxRetries = laneDef?.retries ?? state.caps.maxRetries;
      if (!event.noRetry && lane.attempts <= laneMaxRetries && state.counters.retriesUsed < state.caps.maxRetries && state.status === 'running') {
        state.counters.retriesUsed += 1;
        lane.status = 'pending';
        scheduleCurrentStep(state, effects, now);
        break;
      }
      lane.status = 'failed';
      lane.endedAt = ts;
      const ss = state.stepStates[lane.stepId];
      if (step?.onFail === 'abort') {
        state.status = 'failed';
        if (ss) { ss.status = 'failed'; ss.error = lane.error; ss.endedAt = ts; }
        state.endedAt = ts;
        state.error = lane.error;
        state.endReason = `Lane "${lane.id}" failed: ${lane.error}`;
        effects.push({ type: 'STOP_ACTIVE_LANES', runId: state.runId });
      } else {
        state.status = 'paused';
        if (ss) { ss.status = 'paused'; ss.error = lane.error; }
        state.error = lane.error;
      }
      break;
    }

    case 'MERGE_RESULT': {
      if (state.status !== 'running') break;
      const step = state.routine.steps[state.currentStepIndex];
      if (!step || step.kind !== 'merge' || step.id !== event.stepId) break;
      const ss = state.stepStates[event.stepId];
      if (!ss || ss.status !== 'running') break;
      if (Array.isArray(event.mergedLanes)) {
        ss.mergedLanes = [...new Set([...(ss.mergedLanes || []), ...event.mergedLanes])];
        for (const id of event.mergedLanes) {
          if (state.lanes[id]) state.lanes[id].status = 'merged';
        }
      }
      if (event.ok) {
        state.conflict = null;
        state.error = null;
        ss.status = 'done';
        ss.endedAt = ts;
        ss.summary = `Merged ${ss.mergedLanes.length} lane${ss.mergedLanes.length === 1 ? '' : 's'} into ${state.stagingBranch || 'staging'}.`;
        state.currentStepIndex += 1;
        scheduleCurrentStep(state, effects, now);
      } else if (event.conflict) {
        const c = event.conflict;
        if (state.lanes[c.laneId]) state.lanes[c.laneId].status = 'conflict';
        state.conflict = {
          stepId: step.id,
          laneId: c.laneId,
          branch: c.branch || state.lanes[c.laneId]?.worktree?.branch || '',
          files: Array.isArray(c.files) ? c.files : [],
          message: c.message || 'Merge conflict detected.',
        };
        if (step.onConflict === 'abort') {
          state.status = 'failed';
          ss.status = 'failed';
          ss.error = state.conflict.message;
          ss.endedAt = ts;
          state.endedAt = ts;
          state.error = state.conflict.message;
          state.endReason = state.conflict.message;
        } else {
          state.status = 'waiting_conflict';
          ss.status = 'paused';
          ss.error = state.conflict.message;
          state.error = state.conflict.message;
        }
      } else {
        state.status = 'paused';
        ss.status = 'paused';
        ss.error = String(event.error || 'Merge failed.');
        state.error = ss.error;
      }
      break;
    }

    case 'CONFLICT_RESOLVED': {
      if (state.status !== 'waiting_conflict') break;
      const stepId = state.conflict?.stepId;
      state.conflict = null;
      state.error = null;
      state.status = 'running';
      if (stepId && state.stepStates[stepId]) {
        state.stepStates[stepId].status = 'pending';
        state.stepStates[stepId].error = null;
      }
      scheduleCurrentStep(state, effects, now);
      break;
    }

    case 'GATE_RESULT': {
      if (state.status !== 'running') break;
      const step = state.routine.steps[state.currentStepIndex];
      if (!step || step.kind !== 'gate' || step.id !== event.stepId) break;
      const ss = state.stepStates[event.stepId];
      if (!ss || ss.status !== 'running') break;
      ss.gateResults = Array.isArray(event.results) ? event.results : [];
      if (event.ok) {
        ss.status = 'done';
        ss.endedAt = ts;
        ss.error = null;
        ss.summary = `All ${ss.gateResults.length} gate command${ss.gateResults.length === 1 ? '' : 's'} passed.`;
        state.error = null;
        state.currentStepIndex += 1;
        scheduleCurrentStep(state, effects, now);
      } else {
        const failed = ss.gateResults.find((r) => !r.ok);
        const msg = failed ? `Gate command failed (exit ${failed.exitCode}): ${failed.command}` : String(event.error || 'Gate failed.');
        ss.error = msg;
        state.error = msg;
        const maxRetries = step.retries ?? state.caps.maxRetries;
        if (step.onFail === 'retry' && ss.attempts <= maxRetries && state.counters.retriesUsed < state.caps.maxRetries) {
          state.counters.retriesUsed += 1;
          ss.status = 'pending';
          scheduleCurrentStep(state, effects, now);
        } else if (step.onFail === 'abort') {
          ss.status = 'failed';
          ss.endedAt = ts;
          state.status = 'failed';
          state.endedAt = ts;
          state.endReason = msg;
        } else {
          ss.status = 'paused';
          state.status = 'paused';
        }
      }
      break;
    }

    case 'QUOTA_HOLD': {
      if (isTerminal || state.status === 'pending' || state.status === 'awaiting_gate_trust') break;
      state.status = 'waiting_quota';
      state.quotaHold = {
        agent: String(event.agent || 'unknown'),
        resetsAt: event.resetsAt || null,
        reason: String(event.reason || 'Provider quota reached.'),
      };
      for (const lane of Object.values(state.lanes)) {
        if (ACTIVE_LANE_STATUSES.has(lane.status)) lane.status = 'pending';
      }
      effects.push({ type: 'STOP_ACTIVE_LANES', runId: state.runId });
      break;
    }

    case 'QUOTA_RESUMED': {
      if (state.status !== 'waiting_quota') break;
      state.quotaHold = null;
      state.status = 'running';
      scheduleCurrentStep(state, effects, now);
      break;
    }

    case 'PAUSE': {
      if (state.status !== 'running') break;
      state.status = 'paused';
      for (const lane of Object.values(state.lanes)) {
        if (ACTIVE_LANE_STATUSES.has(lane.status)) lane.status = 'paused';
      }
      const cur = state.routine.steps[state.currentStepIndex];
      if (cur && state.stepStates[cur.id]?.status === 'running') state.stepStates[cur.id].status = 'paused';
      effects.push({ type: 'STOP_ACTIVE_LANES', runId: state.runId });
      break;
    }

    case 'RESUME': {
      if (!['paused', 'waiting_quota'].includes(state.status)) break;
      state.status = 'running';
      state.error = null;
      state.quotaHold = null;
      const cur = state.routine.steps[state.currentStepIndex];
      if (cur) {
        const ss = state.stepStates[cur.id];
        if (ss && ss.status === 'paused') ss.status = 'pending';
        for (const lane of Object.values(state.lanes)) {
          if (lane.stepId === cur.id && (lane.status === 'paused' || lane.status === 'failed')) {
            lane.status = 'pending';
            lane.error = null;
          }
        }
      }
      if (state.repoRoot && !state.stagingWorktree) {
        effects.push({ type: 'CREATE_STAGING_WORKTREE', runId: state.runId });
      } else {
        scheduleCurrentStep(state, effects, now);
      }
      break;
    }

    case 'RETRY_STEP': {
      if (isTerminal || state.status === 'pending' || state.status === 'awaiting_gate_trust') break;
      const stepId = event.stepId || state.routine.steps[state.currentStepIndex]?.id;
      const idx = state.routine.steps.findIndex((s) => s.id === stepId);
      if (idx < 0) break;
      state.currentStepIndex = idx;
      state.status = 'running';
      state.error = null;
      state.conflict = null;
      const ss = state.stepStates[stepId];
      if (ss) { ss.status = 'pending'; ss.error = null; }
      for (const lane of Object.values(state.lanes)) {
        if (lane.stepId !== stepId) continue;
        if (event.laneId && lane.id !== event.laneId) continue;
        if (lane.status !== 'done' && lane.status !== 'merged') {
          lane.status = 'pending';
          lane.error = null;
          lane.violations = [];
        }
      }
      scheduleCurrentStep(state, effects, now);
      break;
    }

    case 'SKIP_STEP': {
      if (isTerminal || state.status === 'pending' || state.status === 'awaiting_gate_trust') break;
      const step = state.routine.steps[state.currentStepIndex];
      if (!step) break;
      const ss = state.stepStates[step.id];
      if (ss) { ss.status = 'skipped'; ss.endedAt = ts; }
      state.error = null;
      state.conflict = null;
      state.status = 'running';
      state.currentStepIndex += 1;
      scheduleCurrentStep(state, effects, now);
      break;
    }

    case 'CANCEL': {
      if (isTerminal) break;
      state.status = 'cancelled';
      state.endedAt = ts;
      state.endReason = String(event.reason || 'Cancelled by user.');
      for (const ss of Object.values(state.stepStates)) {
        if (ss.status === 'running' || ss.status === 'paused') ss.status = 'cancelled';
      }
      for (const lane of Object.values(state.lanes)) {
        if (ACTIVE_LANE_STATUSES.has(lane.status) || lane.status === 'paused') lane.status = 'cancelled';
      }
      effects.push({ type: 'STOP_ACTIVE_LANES', runId: state.runId });
      break;
    }

    case 'CRASH_RECONCILE': {
      if (!['running', 'waiting_quota'].includes(state.status)) break;
      state.status = 'paused';
      state.endReason = 'Interrupted by window reload or restart; click Resume to continue.';
      for (const ss of Object.values(state.stepStates)) {
        if (ss.status === 'running') ss.status = 'paused';
      }
      for (const lane of Object.values(state.lanes)) {
        if (ACTIVE_LANE_STATUSES.has(lane.status)) {
          lane.status = 'paused';
          lane.currentTool = null;
        }
      }
      break;
    }

    case 'LANE_PREVIEW_UPDATE': {
      const lane = state.lanes[event.laneId];
      if (!lane || !event.preview || typeof event.preview !== 'object') break;
      const p = event.preview;
      lane.preview = {
        kind: String(p.kind || 'web').slice(0, 16),
        label: String(p.label || '').slice(0, 80),
        path: p.path ? String(p.path) : null,
        imagePath: p.imagePath ? String(p.imagePath) : null,
        imageUri: p.imageUri ? String(p.imageUri) : null,
        url: p.url ? String(p.url) : null,
        status: p.status ? String(p.status).slice(0, 32) : null,
        detail: p.detail ? String(p.detail).slice(0, 120) : null,
        updatedAt: ts,
      };
      break;
    }

    case 'LANE_STEERED': {
      const lane = state.lanes[event.laneId];
      if (!lane) break;
      lane.steers = Array.isArray(lane.steers) ? lane.steers : [];
      lane.steers.push({
        by: String(event.by || 'user').slice(0, 40),
        note: String(event.prompt || '').trim().slice(0, 200),
        at: ts,
      });
      if (lane.steers.length > 8) lane.steers = lane.steers.slice(-8);
      break;
    }

    case 'LANE_HANDOFF': {
      const lane = state.lanes[event.toLaneId];
      if (!lane) break;
      lane.handoffs = Array.isArray(lane.handoffs) ? lane.handoffs : [];
      lane.handoffs.push({
        fromLaneId: String(event.fromLaneId || ''),
        note: String(event.note || '').trim().slice(0, 180),
        at: ts,
      });
      if (lane.handoffs.length > 8) lane.handoffs = lane.handoffs.slice(-8);
      break;
    }

    case 'SUPERVISOR_UPDATE': {
      const prev = state.supervisor || {};
      const patch = event.patch && typeof event.patch === 'object' ? event.patch : {};
      state.supervisor = {
        enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : Boolean(prev.enabled),
        model: patch.model !== undefined ? (patch.model ? String(patch.model) : null) : (prev.model || null),
        intervalSec: Number.isFinite(Number(patch.intervalSec)) ? Math.max(10, Math.min(600, Math.round(Number(patch.intervalSec)))) : (prev.intervalSec || 45),
        maxTicks: Number.isFinite(Number(patch.maxTicks)) ? Math.max(1, Math.min(60, Math.round(Number(patch.maxTicks)))) : (prev.maxTicks || 12),
        tickCount: Number.isFinite(Number(patch.tickCount)) ? Math.max(0, Math.round(Number(patch.tickCount))) : (prev.tickCount || 0),
        status: patch.status !== undefined ? String(patch.status).slice(0, 32) : (prev.status || 'idle'),
        autoResolveConflicts: patch.autoResolveConflicts !== undefined ? Boolean(patch.autoResolveConflicts) : (prev.autoResolveConflicts !== false),
        lastTickAt: patch.lastTickAt !== undefined ? patch.lastTickAt : (prev.lastTickAt || null),
        lastNote: patch.lastNote !== undefined ? (patch.lastNote ? String(patch.lastNote).slice(0, 200) : null) : (prev.lastNote || null),
      };
      break;
    }
  }

  effects.push({ type: 'PERSIST', runId: state.runId });
  effects.push({ type: 'NOTIFY_UI', runId: state.runId });
  return { state, effects };
}

const JS_ONLY_ROUTINE_EVENTS = new Set([
  'LANE_PREVIEW_UPDATE',
  'LANE_STEERED',
  'LANE_HANDOFF',
  'SUPERVISOR_UPDATE',
]);

function stripUiExtrasForRust(state) {
  const clean = clone(state);
  const savedSupervisor = Object.hasOwn(clean, 'supervisor') ? clean.supervisor : undefined;
  delete clean.supervisor;
  const savedLaneExtras = {};
  for (const [laneId, lane] of Object.entries(clean.lanes || {})) {
    const extras = {};
    for (const key of ['preview', 'steers', 'handoffs']) {
      if (Object.hasOwn(lane, key)) {
        extras[key] = lane[key];
        delete lane[key];
      }
    }
    if (Object.keys(extras).length > 0) savedLaneExtras[laneId] = extras;
  }
  return { clean, savedSupervisor, savedLaneExtras };
}

function restoreUiExtrasFromRust(state, savedSupervisor, savedLaneExtras) {
  if (savedSupervisor !== undefined) state.supervisor = savedSupervisor;
  for (const [laneId, extras] of Object.entries(savedLaneExtras || {})) {
    if (state.lanes && state.lanes[laneId]) Object.assign(state.lanes[laneId], extras);
  }
  return state;
}

/**
 * Executes a deterministic Routine v1 transition via Rust `clankerd` (`clanker/routine.reduce`)
 * when available, falling back transparently to local JS `reduceRoutine`.
 */
async function reduceRoutineViaDaemon(prevState, event, { daemonClient = null } = {}) {
  const type = event && typeof event.type === 'string' ? event.type : '';
  const svc = daemonClient || (() => {
    try { return require('./clankerd-client.js').getActiveServiceClient('routine', 1); } catch { return null; }
  })();
  if (svc && typeof svc.routineReduce === 'function' && !JS_ONLY_ROUTINE_EVENTS.has(type)) {
    try {
      const { clean, savedSupervisor, savedLaneExtras } = stripUiExtrasForRust(prevState);
      const res = await svc.routineReduce({ state: clean, event });
      if (res && res.state && Array.isArray(res.effects)) {
        return {
          source: 'clankerd',
          state: restoreUiExtrasFromRust(res.state, savedSupervisor, savedLaneExtras),
          effects: res.effects,
        };
      }
    } catch { /* fall back to local JS reducer */ }
  }
  const local = reduceRoutine(prevState, event);
  return { source: 'js', ...local };
}

module.exports = {
  TERMINAL_RUN_STATUSES,
  ACTIVE_LANE_STATUSES,
  createRunState,
  reduceRoutine,
  reduceRoutineViaDaemon,
};
