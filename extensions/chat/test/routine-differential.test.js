'use strict';

// VERIFY-01 Phase 1: JS <-> Rust differential test harness for routine_reducer.
// Runs 150 deterministic seeded randomized action traces through BOTH:
//   - JS:   extensions/chat/lib/routine-reducer.js
//   - Rust: core/clanker-core/examples/routine_diff_cli.rs
// and asserts exact structural state + per-step effects equivalence, plus
// stale-attempt guard and safety invariants on every step.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const { createRunState, reduceRoutine } = require('../lib/routine-reducer.js');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'core', 'Cargo.toml');
const TRACE_COUNT = 150;

function findCargo() {
  const candidates = [
    'cargo',
    path.join(process.env.HOME || '', '.cargo', 'bin', process.platform === 'win32' ? 'cargo.exe' : 'cargo'),
  ];
  for (const bin of candidates) {
    if (!bin) continue;
    const res = spawnSync(bin, ['--version'], { encoding: 'utf8' });
    if (res.status === 0) return bin;
  }
  return null;
}

let cachedDiffCli = undefined;

function resolveDiffCli(cargoBin) {
  if (cachedDiffCli !== undefined) return cachedDiffCli;
  // 1. Explicit prebuilt binary (used by CI rust job or local dev)
  if (process.env.CLANKER_ROUTINE_DIFF_CLI && fs.existsSync(process.env.CLANKER_ROUTINE_DIFF_CLI)) {
    cachedDiffCli = process.env.CLANKER_ROUTINE_DIFF_CLI;
    return cachedDiffCli;
  }
  // 2. Skip cold cargo builds in JS-only CI jobs (the `rust` CI job builds & runs full differential directly)
  if (process.env.SKIP_RUST_DIFF === '1') {
    cachedDiffCli = null;
    return null;
  }
  // 3. Reuse an already-built binary in CARGO_TARGET_DIR when up-to-date
  const ext = process.platform === 'win32' ? '.exe' : '';
  const targetDir = process.env.CARGO_TARGET_DIR || path.join(require('node:os').homedir(), 'dev', 'clanker-cargo-target');
  const prebuilt = path.join(targetDir, 'debug', 'examples', `routine_diff_cli${ext}`);
  if (fs.existsSync(prebuilt)) {
    const binMtime = fs.statSync(prebuilt).mtimeMs;
    const rustSrcs = [
      path.join(REPO_ROOT, 'core', 'clanker-core', 'src', 'routine_reducer.rs'),
      path.join(REPO_ROOT, 'core', 'clanker-core', 'src', 'routine_reducer', 'events.rs'),
      path.join(REPO_ROOT, 'core', 'clanker-core', 'examples', 'routine_diff_cli.rs'),
    ];
    if (rustSrcs.every((f) => !fs.existsSync(f) || fs.statSync(f).mtimeMs <= binMtime)) {
      cachedDiffCli = prebuilt;
      return cachedDiffCli;
    }
  }
  if (!cargoBin) {
    cachedDiffCli = null;
    return null;
  }
  cachedDiffCli = buildDiffCli(cargoBin, targetDir);
  return cachedDiffCli;
}

function buildDiffCli(cargoBin, targetDir) {
  const res = spawnSync(
    cargoBin,
    [
      'build',
      '--example',
      'routine_diff_cli',
      '--manifest-path',
      MANIFEST_PATH,
      '--message-format=json',
    ],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, ...(targetDir ? { CARGO_TARGET_DIR: targetDir } : {}) },
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  if (res.status !== 0) {
    throw new Error(`Failed to build routine_diff_cli:\n${res.stderr || res.stdout}`);
  }
  for (const line of res.stdout.split('\n')) {
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (
      msg.reason === 'compiler-artifact' &&
      msg.target?.name === 'routine_diff_cli' &&
      typeof msg.executable === 'string' &&
      fs.existsSync(msg.executable)
    ) {
      return msg.executable;
    }
  }
  throw new Error('cargo build succeeded but routine_diff_cli executable was not reported');
}

function runRustTraces(cliPath, traces) {
  const res = spawnSync(cliPath, [], {
    input: JSON.stringify(traces),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`routine_diff_cli failed (exit ${res.status}):\n${res.stderr}`);
  }
  return JSON.parse(res.stdout);
}

/**
 * Strip JS-only UI metadata fields (`supervisor`, `preview`, `steers`, `handoffs`)
 * and `routine` (whose optional omitted keys Rust serializes via skip_serializing_if)
 * so the remaining protocol-core RoutineRun state is compared 1-to-1.
 */
function normalizeState(raw) {
  const copy = JSON.parse(JSON.stringify(raw));
  delete copy.supervisor;
  delete copy.routine;
  if (copy.lanes && typeof copy.lanes === 'object') {
    for (const lane of Object.values(copy.lanes)) {
      delete lane.preview;
      delete lane.steers;
      delete lane.handoffs;
    }
  }
  return copy;
}

/** Deterministic Mulberry32 PRNG. */
function makeRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

function randInt(rng, min, max) {
  return min + Math.floor(rng() * (max - min + 1));
}

function makeRoutine(rng, traceIdx) {
  const variant = traceIdx % 3;
  const maxParallel = randInt(rng, 1, 3);
  const maxTurns = randInt(rng, 3, 12);
  const maxWallMinutes = pick(rng, [1, 5, 30, 120]);
  const maxRetries = randInt(rng, 0, 3);
  const splitOnFail = pick(rng, ['pause', 'abort']);
  const mergeOnConflict = pick(rng, ['pause', 'abort']);
  const gateOnFail = pick(rng, ['pause', 'retry', 'abort']);

  const base = {
    version: 1,
    id: `diff-routine-${traceIdx}`,
    title: `Differential Routine ${traceIdx}`,
    sourcePath: null,
    baseBranch: 'main',
    stagingBranch: rng() < 0.5 ? 'clanker/staging' : null,
    defaults: {
      model: 'claude',
      maxParallel,
      maxTurns,
      maxWallMinutes,
      maxRetries,
    },
    schedule: null,
    steps: [],
  };

  if (variant === 0) {
    base.steps = [
      {
        kind: 'split',
        id: 'workers',
        title: 'Workers',
        maxParallel: rng() < 0.5 ? randInt(rng, 1, 2) : null,
        onFail: splitOnFail,
        lanes: [
          {
            id: 'w1',
            title: 'Worker 1',
            model: 'claude',
            worktree: 'isolated',
            retries: rng() < 0.5 ? randInt(rng, 0, 2) : null,
            timeoutMinutes: null,
            prompt: 'Do W1',
            promptFile: null,
          },
          {
            id: 'w2',
            title: 'Worker 2',
            model: 'codex',
            worktree: rng() < 0.3 ? 'shared' : 'isolated',
            retries: rng() < 0.5 ? randInt(rng, 0, 2) : null,
            timeoutMinutes: null,
            prompt: 'Do W2',
            promptFile: null,
          },
          {
            id: 'w3',
            title: 'Worker 3',
            model: null,
            worktree: 'isolated',
            retries: null,
            timeoutMinutes: null,
            prompt: 'Do W3',
            promptFile: null,
          },
        ],
      },
      {
        kind: 'merge',
        id: 'integrate',
        title: 'Integrate',
        from: ['w1', 'w2', 'w3'],
        strategy: 'no-ff',
        onConflict: mergeOnConflict,
        prompt: null,
      },
      {
        kind: 'gate',
        id: 'verify',
        title: 'Verify',
        commands: ['npm run check', 'cargo test'],
        onFail: gateOnFail,
        retries: rng() < 0.5 ? randInt(rng, 0, 2) : null,
        timeoutMinutes: null,
      },
    ];
  } else if (variant === 1) {
    base.steps = [
      {
        kind: 'turn',
        id: 'prep',
        title: 'Prep',
        model: null,
        worktree: rng() < 0.5 ? 'isolated' : 'shared',
        retries: rng() < 0.5 ? 1 : null,
        timeoutMinutes: null,
        prompt: 'Prepare',
        promptFile: null,
      },
      {
        kind: 'split',
        id: 'work',
        title: 'Work',
        maxParallel: 2,
        onFail: splitOnFail,
        lanes: [
          {
            id: 'a',
            title: 'Lane A',
            model: 'claude',
            worktree: 'isolated',
            retries: null,
            timeoutMinutes: null,
            prompt: 'A',
            promptFile: null,
          },
          {
            id: 'b',
            title: 'Lane B',
            model: 'gemini',
            worktree: 'shared',
            retries: null,
            timeoutMinutes: null,
            prompt: 'B',
            promptFile: null,
          },
        ],
      },
      {
        kind: 'gate',
        id: 'check',
        title: 'Check',
        commands: ['echo ok'],
        onFail: gateOnFail,
        retries: null,
        timeoutMinutes: null,
      },
    ];
  } else {
    // Gate-free routine (tests gateTrustHash === null path).
    base.steps = [
      {
        kind: 'turn',
        id: 'solo',
        title: 'Solo',
        model: 'claude',
        retries: null,
        timeoutMinutes: null,
        prompt: 'Run solo',
        promptFile: null,
      },
      {
        kind: 'split',
        id: 'fanout',
        title: 'Fanout',
        maxParallel: 2,
        onFail: splitOnFail,
        lanes: [
          {
            id: 'l1',
            title: 'L1',
            model: null,
            retries: 1,
            timeoutMinutes: null,
            prompt: 'L1',
            promptFile: null,
          },
          {
            id: 'l2',
            title: 'L2',
            model: null,
            retries: 0,
            timeoutMinutes: null,
            prompt: 'L2',
            promptFile: null,
          },
        ],
      },
    ];
  }

  return base;
}

function collectIds(routine) {
  const stepIds = [];
  const laneIds = [];
  const mergeStepIds = [];
  const gateStepIds = [];
  for (const step of routine.steps) {
    stepIds.push(step.id);
    if (step.kind === 'turn') laneIds.push(step.id);
    if (step.kind === 'split') {
      for (const l of step.lanes) laneIds.push(l.id);
    }
    if (step.kind === 'merge') mergeStepIds.push(step.id);
    if (step.kind === 'gate') gateStepIds.push(step.id);
  }
  return { stepIds, laneIds, mergeStepIds, gateStepIds };
}

function chooseAttempt(rng, lane) {
  const cur = lane ? lane.attempts : 0;
  const r = rng();
  if (r < 0.25) return undefined; // backwards-compat omitted attempt
  if (r < 0.65) return cur > 0 ? cur : 1; // usually current attempt
  if (r < 0.80) return Math.max(0, cur - 1); // stale previous attempt (or 0)
  if (r < 0.90) return 0; // explicitly invalid attempt 0
  return cur + 1; // stale future attempt
}

function buildTrace(traceIdx) {
  const rng = makeRng(0x5eed0000 + traceIdx * 7919);
  const routine = makeRoutine(rng, traceIdx);
  const { stepIds, laneIds, mergeStepIds, gateStepIds } = collectIds(routine);
  const hasRepo = rng() < 0.65;
  const gateTrustApproved = rng() < 0.35;
  const startNow = 1_700_000_000_000 + traceIdx * 10_000;
  let now = startNow;

  const opts = {
    runId: `diff-${traceIdx}`,
    parentChatId: `parent-${traceIdx}`,
    projectId: hasRepo ? `proj-${traceIdx}` : null,
    repoRoot: hasRepo ? '/tmp/diff-repo' : null,
    gateTrustApproved,
    now: startNow,
    routine,
  };

  // Drive a shadow JS state while generating actions so the random generator
  // exercises realistic transitions (active lanes, retries, conflicts, gates)
  // mixed with adversarial/stale/out-of-order events.
  let shadow = createRunState(opts);
  const actionCount = randInt(rng, 18, 42);
  const actions = [];

  for (let i = 0; i < actionCount; i++) {
    // Occasional big time jump to hit wall-clock cap on some traces.
    now += rng() < 0.04 ? 90 * 60_000 : randInt(rng, 100, 5_000);
    const laneId = pick(rng, laneIds);
    const lane = shadow.lanes[laneId];
    const roll = rng();

    let ev;
    if (i === 0 && rng() < 0.85) {
      ev = { type: 'START', now };
    } else if (shadow.status === 'awaiting_gate_trust' && rng() < 0.7) {
      ev = { type: rng() < 0.85 ? 'APPROVE_GATE_TRUST' : 'REJECT_GATE_TRUST', now };
    } else if (shadow.status === 'running' && shadow.repoRoot && !shadow.stagingWorktree && rng() < 0.7) {
      ev = rng() < 0.88
        ? {
            type: 'STAGING_READY',
            worktree: {
              path: '/tmp/wt/staging',
              branch: 'clanker/stg',
              base: 'main',
              baseCommit: 'base0',
              repoRoot: '/tmp/diff-repo',
              managed: true,
            },
            now,
          }
        : { type: 'STAGING_READY', error: 'git worktree add failed', now };
    } else if (roll < 0.06) {
      ev = { type: 'START', now };
    } else if (roll < 0.11) {
      ev = { type: rng() < 0.75 ? 'APPROVE_GATE_TRUST' : 'REJECT_GATE_TRUST', now };
    } else if (roll < 0.21) {
      const attempt = chooseAttempt(rng, lane);
      ev = rng() < 0.8
        ? {
            type: 'LANE_WORKTREE_READY',
            laneId,
            worktree: {
              path: `/tmp/wt/${laneId}`,
              branch: `clanker/${laneId}`,
              base: 'main',
              baseCommit: 'base0',
              repoRoot: '/tmp/diff-repo',
              managed: true,
            },
            ...(attempt !== undefined ? { attempt } : {}),
            now,
          }
        : {
            type: 'LANE_WORKTREE_READY',
            laneId,
            error: 'worktree locked',
            ...(attempt !== undefined ? { attempt } : {}),
            now,
          };
    } else if (roll < 0.28) {
      const attempt = chooseAttempt(rng, lane);
      ev = {
        type: 'LANE_TURN_STARTED',
        laneId,
        chatId: `chat-${laneId}-${i}`,
        ...(attempt !== undefined ? { attempt } : {}),
        now,
      };
    } else if (roll < 0.36) {
      const attempt = chooseAttempt(rng, lane);
      ev = {
        type: 'LANE_TOOL_PROGRESS',
        laneId,
        tool: rng() < 0.75 ? pick(rng, ['Read', 'Edit', 'Bash', 'Grep']) : null,
        ...(attempt !== undefined ? { attempt } : {}),
        now,
      };
    } else if (roll < 0.48) {
      const attempt = chooseAttempt(rng, lane);
      ev = {
        type: 'LANE_TURN_DONE',
        laneId,
        summary: `Finished ${laneId} at step ${i}`,
        headCommit: `sha-${laneId}-${i}`,
        ...(attempt !== undefined ? { attempt } : {}),
        now,
      };
    } else if (roll < 0.59) {
      const attempt = chooseAttempt(rng, lane);
      const ok = rng() < 0.78;
      ev = ok
        ? {
            type: 'LANE_FILES_VERIFIED',
            laneId,
            ok: true,
            changedFiles: [`src/${laneId}.rs`],
            violations: [],
            headCommit: `sha-${laneId}-${i}`,
            ...(attempt !== undefined ? { attempt } : {}),
            now,
          }
        : {
            type: 'LANE_FILES_VERIFIED',
            laneId,
            ok: false,
            changedFiles: [`forbidden/${laneId}.rs`],
            violations: rng() < 0.6 ? [`outside allowlist: forbidden/${laneId}.rs`] : [],
            error: 'scope check failed',
            ...(attempt !== undefined ? { attempt } : {}),
            now,
          };
    } else if (roll < 0.69) {
      const attempt = chooseAttempt(rng, lane);
      ev = {
        type: 'LANE_TURN_FAILED',
        laneId,
        error: pick(rng, ['timeout', 'provider 500', '']),
        noRetry: rng() < 0.35,
        ...(attempt !== undefined ? { attempt } : {}),
        now,
      };
    } else if (roll < 0.75 && mergeStepIds.length > 0) {
      const stepId = rng() < 0.85 ? pick(rng, mergeStepIds) : pick(rng, stepIds);
      const outcome = rng();
      if (outcome < 0.5) {
        ev = {
          type: 'MERGE_RESULT',
          stepId,
          ok: true,
          mergedLanes: laneIds.slice(0, 2),
          now,
        };
      } else if (outcome < 0.85) {
        ev = {
          type: 'MERGE_RESULT',
          stepId,
          ok: false,
          mergedLanes: [laneIds[0]],
          conflict: {
            laneId,
            branch: `clanker/${laneId}`,
            files: ['src/shared.rs'],
            message: 'conflict in src/shared.rs',
          },
          now,
        };
      } else {
        ev = {
          type: 'MERGE_RESULT',
          stepId,
          ok: false,
          mergedLanes: [],
          error: 'git merge exited 2',
          now,
        };
      }
    } else if (roll < 0.78) {
      ev = { type: 'CONFLICT_RESOLVED', now };
    } else if (roll < 0.84 && gateStepIds.length > 0) {
      const stepId = rng() < 0.85 ? pick(rng, gateStepIds) : pick(rng, stepIds);
      const ok = rng() < 0.55;
      ev = {
        type: 'GATE_RESULT',
        stepId,
        ok,
        results: ok
          ? [{ command: 'npm run check', ok: true, exitCode: 0, durationMs: 12, tail: 'ok', logPath: null }]
          : [{ command: 'npm run check', ok: false, exitCode: 1, durationMs: 15, tail: 'err', logPath: null }],
        error: ok ? undefined : 'gate command failed',
        now,
      };
    } else if (roll < 0.87) {
      ev = { type: 'QUOTA_HOLD', agent: 'claude', resetsAt: '2026-12-09T06:00:00.000Z', reason: '5h cap', now };
    } else if (roll < 0.90) {
      ev = { type: 'QUOTA_RESUMED', now };
    } else if (roll < 0.92) {
      ev = { type: 'PAUSE', now };
    } else if (roll < 0.95) {
      ev = { type: 'RESUME', now };
    } else if (roll < 0.97) {
      ev = {
        type: 'RETRY_STEP',
        stepId: rng() < 0.7 ? pick(rng, stepIds) : undefined,
        laneId: rng() < 0.5 ? laneId : undefined,
        now,
      };
    } else if (roll < 0.985) {
      ev = { type: 'SKIP_STEP', now };
    } else if (roll < 0.993) {
      ev = { type: 'CRASH_RECONCILE', now };
    } else {
      ev = { type: 'CANCEL', reason: 'user aborted', now };
    }

    actions.push(ev);
    shadow = reduceRoutine(shadow, ev).state;
  }

  return {
    ...opts,
    actions,
  };
}

const CARGO_BIN = findCargo();
const DIFF_CLI = resolveDiffCli(CARGO_BIN);

test(`JS <-> Rust routine_reducer exact differential equivalence across ${TRACE_COUNT} seeded traces`, () => {
  const traces = [];
  for (let i = 0; i < TRACE_COUNT; i++) {
    traces.push(buildTrace(i));
  }

  // Run all traces in Rust in a single batch invocation when available (JS-only CI sets SKIP_RUST_DIFF=1 and runs full Rust diff in the `rust` job).
  const rustResults = DIFF_CLI ? runRustTraces(DIFF_CLI, traces) : null;
  if (rustResults) assert.equal(rustResults.length, TRACE_COUNT);

  let totalActions = 0;
  let staleAttemptRejections = 0;

  for (let t = 0; t < TRACE_COUNT; t++) {
    const trace = traces[t];
    let jsState = createRunState(trace);
    const jsStepEffects = [];

    for (let s = 0; s < trace.actions.length; s++) {
      const action = trace.actions[s];
      const beforeLane = action.laneId ? JSON.parse(JSON.stringify(jsState.lanes[action.laneId] || null)) : null;
      const tr = reduceRoutine(jsState, action);
      jsState = tr.state;
      jsStepEffects.push(tr.effects);
      totalActions += 1;

      // Safety invariants checked on every single step:
      const unapprovedGate = Boolean(jsState.gateTrustHash) && !jsState.gateTrustApproved;
      if (unapprovedGate) {
        assert.equal(
          tr.effects.some((e) => e.type === 'RUN_GATE'),
          false,
          `trace ${t} step ${s}: RUN_GATE emitted without gate trust approval`,
        );
      }
      assert.ok(
        jsState.counters.turnsDispatched <= jsState.caps.maxTurns,
        `trace ${t} step ${s}: turnsDispatched exceeded maxTurns`,
      );
      assert.ok(
        jsState.counters.retriesUsed <= jsState.caps.maxRetries,
        `trace ${t} step ${s}: retriesUsed exceeded maxRetries`,
      );
      assert.ok(
        jsState.currentStepIndex <= jsState.routine.steps.length,
        `trace ${t} step ${s}: currentStepIndex out of bounds`,
      );

      // Verify stale attempt events never mutate the target lane.
      if (
        beforeLane &&
        action.attempt !== undefined &&
        action.attempt !== null &&
        (action.attempt === 0 || action.attempt !== beforeLane.attempts || beforeLane.status === 'pending')
      ) {
        staleAttemptRejections += 1;
        assert.deepStrictEqual(
          jsState.lanes[action.laneId],
          beforeLane,
          `trace ${t} step ${s}: stale attempt ${action.attempt} mutated lane ${action.laneId} (current attempts=${beforeLane.attempts}, status=${beforeLane.status})`,
        );
        assert.deepStrictEqual(
          tr.effects.map((e) => e.type),
          ['PERSIST', 'NOTIFY_UI'],
          `trace ${t} step ${s}: stale attempt emitted unexpected effects`,
        );
      }
    }

    if (rustResults) {
      const rustOut = rustResults[t];
      assert.deepStrictEqual(
        jsStepEffects,
        rustOut.stepEffects,
        `trace ${t}: per-step effects diverged between JS and Rust`,
      );
      assert.deepStrictEqual(
        normalizeState(jsState),
        normalizeState(rustOut.state),
        `trace ${t}: final RoutineRun state diverged between JS and Rust`,
      );
    }
  }

  assert.ok(totalActions >= TRACE_COUNT * 18, `expected substantial action coverage, got ${totalActions}`);
  assert.ok(staleAttemptRejections > 0, 'expected randomized traces to exercise stale-attempt rejections');
});

test('JS <-> Rust stale-attempt guard rejects old epochs after RetryStep and auto-retry', () => {
  const routine = {
    version: 1,
    id: 'stale-attempt-check',
    title: 'Stale Attempt Check',
    sourcePath: null,
    baseBranch: 'main',
    stagingBranch: null,
    defaults: { model: 'claude', maxParallel: 2, maxTurns: 10, maxWallMinutes: 60, maxRetries: 2 },
    schedule: null,
    steps: [
      {
        kind: 'turn',
        id: 'work',
        title: 'Work',
        model: null,
        retries: 2,
        timeoutMinutes: null,
        prompt: 'Implement',
        promptFile: null,
      },
    ],
  };

  const trace = {
    runId: 'stale-1',
    parentChatId: 'p1',
    projectId: null,
    repoRoot: null,
    gateTrustApproved: true,
    now: 1000,
    routine,
    actions: [
      // Pre-start attempt 1 is stale (attempts == 0)
      { type: 'LANE_TOOL_PROGRESS', laneId: 'work', tool: 'Read', attempt: 1, now: 1001 },
      // Start dispatches attempt 1
      { type: 'START', now: 1002 },
      // Matching attempt 1 progress is accepted
      { type: 'LANE_TOOL_PROGRESS', laneId: 'work', tool: 'Edit', attempt: 1, now: 1003 },
      // Attempt 1 fails -> auto-retry dispatches attempt 2
      { type: 'LANE_TURN_FAILED', laneId: 'work', error: 'transient', attempt: 1, now: 1004 },
      // Late stale attempt 1 events must be ignored completely
      { type: 'LANE_TOOL_PROGRESS', laneId: 'work', tool: 'StaleTool', attempt: 1, now: 1005 },
      { type: 'LANE_TURN_DONE', laneId: 'work', summary: 'stale', headCommit: 'old-sha', attempt: 1, now: 1006 },
      { type: 'LANE_FILES_VERIFIED', laneId: 'work', ok: false, violations: ['stale'], attempt: 1, now: 1007 },
      { type: 'LANE_TURN_FAILED', laneId: 'work', error: 'stale-fail', noRetry: true, attempt: 1, now: 1008 },
      // RetryStep bumps attempt to 3
      { type: 'RETRY_STEP', stepId: 'work', laneId: 'work', now: 1009 },
      // Stale attempt 2 ignored; fresh attempt 3 accepted
      { type: 'LANE_TURN_DONE', laneId: 'work', summary: 'stale-2', attempt: 2, now: 1010 },
      { type: 'LANE_TURN_DONE', laneId: 'work', summary: 'fresh-3', headCommit: 'sha3', attempt: 3, now: 1011 },
      { type: 'LANE_FILES_VERIFIED', laneId: 'work', ok: true, changedFiles: ['ok.rs'], attempt: 3, now: 1012 },
    ],
  };

  let jsState = createRunState(trace);
  const jsStepEffects = [];
  for (const action of trace.actions) {
    const tr = reduceRoutine(jsState, action);
    jsState = tr.state;
    jsStepEffects.push(tr.effects);
  }

  if (DIFF_CLI) {
    const [rustOut] = runRustTraces(DIFF_CLI, [trace]);
    assert.deepStrictEqual(jsStepEffects, rustOut.stepEffects);
    assert.deepStrictEqual(normalizeState(jsState), normalizeState(rustOut.state));
  }
  assert.equal(jsState.status, 'done');
  assert.equal(jsState.lanes.work.attempts, 3);
  assert.equal(jsState.lanes.work.summary, 'fresh-3');
  assert.equal(jsState.lanes.work.headCommit, 'sha3');
});
