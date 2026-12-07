'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compileAdHocSplit } = require('../lib/routine-parser.js');
const { createRunState, reduceRoutine } = require('../lib/routine-reducer.js');

test('reducer enforces gate-trust approval before dispatching work when gates exist', () => {
  const routine = compileAdHocSplit({
    title: 'Gated Split',
    lanes: [{ id: 'a', prompt: 'do A' }, { id: 'b', prompt: 'do B' }],
    merge: true,
    gateCommands: ['echo ok'],
  });
  let state = createRunState({ runId: 'rtn_1', routine, parentChatId: 'c1', repoRoot: '/repo', now: 1000 });
  let res = reduceRoutine(state, { type: 'START', now: 1001 });
  assert.equal(res.state.status, 'awaiting_gate_trust');
  assert.equal(res.effects.some((e) => e.type === 'CREATE_STAGING_WORKTREE'), false);

  res = reduceRoutine(res.state, { type: 'APPROVE_GATE_TRUST', now: 1002 });
  assert.equal(res.state.status, 'running');
  assert.equal(res.state.gateTrustApproved, true);
  assert.equal(res.effects.some((e) => e.type === 'CREATE_STAGING_WORKTREE'), true);
});

test('reducer enforces maxParallel concurrency and advances split -> merge -> gate -> done', () => {
  const routine = compileAdHocSplit({
    title: '3-Lane Cap 2',
    lanes: [
      { id: 'a', prompt: 'A' },
      { id: 'b', prompt: 'B' },
      { id: 'c', prompt: 'C' },
    ],
    merge: true,
    gateCommands: ['echo ok'],
    defaults: { maxParallel: 2 },
  });
  let state = createRunState({ runId: 'rtn_2', routine, parentChatId: 'c1', repoRoot: '/repo', gateTrustApproved: true, now: 1000 });
  let res = reduceRoutine(state, { type: 'START', now: 1001 });
  res = reduceRoutine(res.state, { type: 'STAGING_READY', worktree: { path: '/wt/stg', branch: 'clanker/stg', managed: true }, now: 1002 });

  const wtEffects = res.effects.filter((e) => e.type === 'CREATE_LANE_WORKTREE');
  assert.deepEqual(wtEffects.map((e) => e.laneId), ['a', 'b'], 'only maxParallel=2 lanes start at once');

  // Complete lane a -> lane c should immediately be scheduled
  res = reduceRoutine(res.state, { type: 'LANE_WORKTREE_READY', laneId: 'a', worktree: { path: '/wt/a', branch: 'clanker/a', managed: true }, now: 1003 });
  res = reduceRoutine(res.state, { type: 'LANE_TURN_DONE', laneId: 'a', summary: 'done a', now: 1004 });
  res = reduceRoutine(res.state, { type: 'LANE_FILES_VERIFIED', laneId: 'a', ok: true, changedFiles: ['a.txt'], now: 1005 });
  assert.equal(res.effects.some((e) => e.type === 'CREATE_LANE_WORKTREE' && e.laneId === 'c'), true, 'lane c starts once a slot frees');

  // Complete b and c -> should trigger MERGE_LANES
  for (const id of ['b', 'c']) {
    res = reduceRoutine(res.state, { type: 'LANE_WORKTREE_READY', laneId: id, worktree: { path: `/wt/${id}`, branch: `clanker/${id}`, managed: true }, now: 1010 });
    res = reduceRoutine(res.state, { type: 'LANE_TURN_DONE', laneId: id, summary: `done ${id}`, now: 1011 });
    res = reduceRoutine(res.state, { type: 'LANE_FILES_VERIFIED', laneId: id, ok: true, changedFiles: [`${id}.txt`], now: 1012 });
  }
  assert.equal(res.effects.some((e) => e.type === 'MERGE_LANES'), true);

  res = reduceRoutine(res.state, { type: 'MERGE_RESULT', stepId: 'merge-1', ok: true, mergedLanes: ['a', 'b', 'c'], now: 1020 });
  assert.equal(res.effects.some((e) => e.type === 'RUN_GATE'), true);

  res = reduceRoutine(res.state, { type: 'GATE_RESULT', stepId: 'gate-1', ok: true, results: [{ command: 'echo ok', ok: true, exitCode: 0, durationMs: 5, tail: 'ok' }], now: 1025 });
  assert.equal(res.state.status, 'done');
  assert.equal(res.state.counters.turnsDispatched, 3);
  assert.equal(res.state.counters.gatesRun, 1);
});

test('reducer enforces wall-clock cap, turn cap, quota hold, and crash reconciliation', () => {
  const routine = compileAdHocSplit({
    lanes: [{ id: 'a', prompt: 'A' }, { id: 'b', prompt: 'B' }],
    merge: false,
    defaults: { maxTurns: 1, maxWallMinutes: 5 },
  });
  let state = createRunState({ runId: 'rtn_cap', routine, parentChatId: 'c1', repoRoot: null, gateTrustApproved: true, now: 1000 });
  let res = reduceRoutine(state, { type: 'START', now: 1000 });
  assert.equal(res.state.lanes.a.status, 'running');
  assert.equal(res.state.lanes.b.status, 'pending');

  // Quota hold -> waiting_quota -> crash reconcile -> paused
  res = reduceRoutine(res.state, { type: 'QUOTA_HOLD', agent: 'claude', reason: '5h limit', now: 2000 });
  assert.equal(res.state.status, 'waiting_quota');
  res = reduceRoutine(res.state, { type: 'CRASH_RECONCILE', now: 3000 });
  assert.equal(res.state.status, 'paused');

  // Resume past wall-clock cap -> capped
  res = reduceRoutine(res.state, { type: 'RESUME', now: 1000 + 6 * 60_000 });
  assert.equal(res.state.status, 'capped');
  assert.match(res.state.endReason, /Wall-clock cap/);
});
