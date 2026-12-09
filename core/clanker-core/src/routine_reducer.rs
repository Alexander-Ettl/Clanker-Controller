//! Pure state and transitions for the v1 Routine protocol.

mod clock;
mod events;
mod trust;
mod types;

pub use clock::Timestamp;
pub use events::{Effect, EventKind, MergeConflict, RoutineEvent};
pub use trust::gate_trust_fingerprint;
pub use types::*;

use clock::parse_iso_millis;

#[derive(Clone, Debug, Default)]
pub struct RunOptions {
    pub project_id: Option<String>,
    pub repo_root: Option<String>,
    pub gate_trust_approved: bool,
    pub now: Timestamp,
}

pub fn create_run_state(
    run_id: impl Into<String>,
    routine: Routine,
    parent_chat_id: impl Into<String>,
    options: RunOptions,
) -> RoutineRun {
    let created_at = options.now.iso();
    let mut step_states = std::collections::BTreeMap::new();
    let mut lanes = std::collections::BTreeMap::new();
    for step in &routine.steps {
        let id = step.id();
        let kind = step.kind();
        step_states.insert(
            id.to_owned(),
            StepState {
                id: id.to_owned(),
                kind,
                status: StepStatus::Pending,
                attempts: 0,
                started_at: None,
                ended_at: None,
                summary: None,
                error: None,
                gate_results: (kind == StepKind::Gate).then(Vec::new),
                merged_lanes: (kind == StepKind::Merge).then(Vec::new),
            },
        );
        let definitions = match step {
            Step::Turn(lane) => std::slice::from_ref(lane),
            Step::Split(step) => &step.lanes,
            _ => continue,
        };
        for definition in definitions {
            let model = nonempty(definition.model.as_deref())
                .or_else(|| nonempty(routine.defaults.model.as_deref()))
                .unwrap_or("auto");
            lanes.insert(
                definition.id.clone(),
                LaneState {
                    id: definition.id.clone(),
                    step_id: id.to_owned(),
                    title: definition.title.clone(),
                    model: Some(model.to_owned()),
                    chat_id: None,
                    status: LaneStatus::Pending,
                    attempts: 0,
                    worktree: None,
                    head_commit: None,
                    changed_files: Vec::new(),
                    violations: Vec::new(),
                    current_tool: None,
                    summary: None,
                    error: None,
                    started_at: None,
                    ended_at: None,
                },
            );
        }
    }

    let gate_trust_hash = gate_trust_fingerprint(&routine);
    let caps = Caps {
        max_parallel: cap(routine.defaults.max_parallel, 3, 6),
        max_turns: cap(routine.defaults.max_turns, 24, 100),
        max_wall_minutes: cap(routine.defaults.max_wall_minutes, 120, 1440),
        max_retries: routine.defaults.max_retries.unwrap_or(2).min(10),
    };
    RoutineRun {
        version: V1,
        run_id: run_id.into(),
        routine_id: routine.id.clone(),
        title: routine.title.clone(),
        parent_chat_id: parent_chat_id.into(),
        project_id: options.project_id,
        repo_root: options.repo_root,
        source_path: nonempty(routine.source_path.as_deref()).map(str::to_owned),
        source_hash: nonempty(routine.source_hash.as_deref()).map(str::to_owned),
        status: RunStatus::Pending,
        staging_branch: nonempty(routine.staging_branch.as_deref()).map(str::to_owned),
        staging_worktree: None,
        gate_trust_approved: gate_trust_hash.is_none() || options.gate_trust_approved,
        gate_trust_hash,
        current_step_index: 0,
        routine,
        step_states,
        lanes,
        caps,
        counters: Counters::default(),
        created_at: created_at.clone(),
        started_at: None,
        updated_at: created_at,
        ended_at: None,
        end_reason: None,
        error: None,
        conflict: None,
        quota_hold: None,
    }
}

fn cap(value: Option<u32>, default: u32, max: u32) -> u32 {
    value
        .filter(|value| *value != 0)
        .unwrap_or(default)
        .clamp(1, max)
}

fn nonempty(value: Option<&str>) -> Option<&str> {
    value.filter(|s| !s.is_empty())
}

fn text_or(value: Option<String>, fallback: &str) -> String {
    value
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| fallback.to_owned())
}

fn replace_nonempty(slot: &mut Option<String>, value: Option<String>) {
    if value.as_ref().is_some_and(|s| !s.is_empty()) {
        *slot = value;
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Transition {
    pub state: RoutineRun,
    pub effects: Vec<Effect>,
}

/// Compute the next snapshot and ordered effects. The caller owns persistence and execution.
pub fn reduce_routine(previous: &RoutineRun, event: RoutineEvent) -> Transition {
    let mut transition = Transition {
        state: previous.clone(),
        effects: Vec::new(),
    };
    transition.state.updated_at = event.now.iso();
    transition.apply(event.kind, event.now.millis());
    let run_id = transition.state.run_id.clone();
    transition.effects.push(Effect::Persist {
        run_id: run_id.clone(),
    });
    transition.effects.push(Effect::NotifyUi { run_id });
    transition
}

impl Transition {
    fn schedule(&mut self, now: i64) {
        let state = &mut self.state;
        let ts = &state.updated_at;
        if state.status != RunStatus::Running {
            return;
        }
        if let Some(started) = nonempty(state.started_at.as_deref()) {
            let elapsed = now.saturating_sub(parse_iso_millis(started).unwrap_or_default());
            if elapsed >= i64::from(state.caps.max_wall_minutes) * 60_000 {
                state.status = RunStatus::Capped;
                state.ended_at = Some(ts.clone());
                state.end_reason = Some(format!(
                    "Wall-clock cap reached ({} min).",
                    state.caps.max_wall_minutes
                ));
                self.stop_active_lanes();
                return;
            }
        }

        loop {
            let Some(step) = state.routine.steps.get(state.current_step_index) else {
                state.status = RunStatus::Done;
                state.ended_at = Some(ts.clone());
                state.end_reason = Some("All routine steps completed.".to_owned());
                return;
            };
            let Some(ss) = state.step_states.get_mut(step.id()) else {
                return;
            };
            if matches!(ss.status, StepStatus::Done | StepStatus::Skipped) {
                state.current_step_index += 1;
                continue;
            }

            let turn_cap = state.caps.max_turns;
            let turn_limit = |state: &mut RoutineRun| {
                state.status = RunStatus::Capped;
                state.ended_at = Some(state.updated_at.clone());
                state.end_reason = Some(format!("Turn cap reached ({turn_cap} turns)."));
            };
            let has_repo = nonempty(state.repo_root.as_deref()).is_some();
            match step {
                Step::Turn(definition) => {
                    let Some(lane) = state.lanes.get_mut(&definition.id) else {
                        return;
                    };
                    if lane.status == LaneStatus::Done {
                        ss.status = StepStatus::Done;
                        ss.ended_at = Some(ts.clone());
                        state.current_step_index += 1;
                        continue;
                    }
                    if lane.status.is_active() {
                        return;
                    }
                    if state.counters.turns_dispatched >= turn_cap {
                        ss.status = StepStatus::Paused;
                        turn_limit(state);
                        return;
                    }
                    ss.status = StepStatus::Running;
                    ss.started_at.get_or_insert_with(|| ts.clone());
                    ss.attempts += 1;
                    state.counters.turns_dispatched += 1;
                    self.effects.push(dispatch_lane(
                        lane,
                        &state.run_id,
                        ts,
                        has_repo && definition.worktree == Some(WorktreeMode::Isolated),
                    ));
                }
                Step::Split(step) => {
                    ss.status = StepStatus::Running;
                    ss.started_at.get_or_insert_with(|| ts.clone());
                    if step.lanes.iter().all(|l| {
                        state.lanes.get(&l.id).is_some_and(|lane| {
                            matches!(lane.status, LaneStatus::Done | LaneStatus::Merged)
                        })
                    }) {
                        ss.status = StepStatus::Done;
                        ss.ended_at = Some(ts.clone());
                        state.current_step_index += 1;
                        continue;
                    }
                    let parallel = state.caps.max_parallel.min(
                        step.max_parallel
                            .filter(|n| *n != 0)
                            .unwrap_or(state.caps.max_parallel),
                    ) as usize;
                    let mut in_flight = step
                        .lanes
                        .iter()
                        .filter(|l| {
                            state
                                .lanes
                                .get(&l.id)
                                .is_some_and(|lane| lane.status.is_active())
                        })
                        .count();
                    for definition in &step.lanes {
                        if in_flight >= parallel {
                            break;
                        }
                        let Some(lane) = state.lanes.get_mut(&definition.id) else {
                            continue;
                        };
                        if lane.status != LaneStatus::Pending {
                            continue;
                        }
                        if state.counters.turns_dispatched >= turn_cap {
                            if in_flight == 0 {
                                ss.status = StepStatus::Paused;
                                turn_limit(state);
                            }
                            break;
                        }
                        state.counters.turns_dispatched += 1;
                        in_flight += 1;
                        self.effects.push(dispatch_lane(
                            lane,
                            &state.run_id,
                            ts,
                            has_repo && definition.worktree != Some(WorktreeMode::Shared),
                        ));
                    }
                }
                Step::Merge(step) if ss.status != StepStatus::Running => {
                    start_step(ss, ts);
                    self.effects.push(Effect::MergeLanes {
                        run_id: state.run_id.clone(),
                        step_id: step.id.clone(),
                        lane_ids: step.from.clone(),
                    });
                }
                Step::Gate(step) if ss.status != StepStatus::Running => {
                    if nonempty(state.gate_trust_hash.as_deref()).is_some()
                        && !state.gate_trust_approved
                    {
                        state.status = RunStatus::AwaitingGateTrust;
                        return;
                    }
                    start_step(ss, ts);
                    state.counters.gates_run += 1;
                    self.effects.push(Effect::RunGate {
                        run_id: state.run_id.clone(),
                        step_id: step.id.clone(),
                    });
                }
                _ => {}
            }
            return;
        }
    }

    fn stage_or_schedule(&mut self, now: i64) {
        if nonempty(self.state.repo_root.as_deref()).is_some()
            && self.state.staging_worktree.is_none()
        {
            self.effects.push(Effect::CreateStagingWorktree {
                run_id: self.state.run_id.clone(),
            });
        } else {
            self.schedule(now);
        }
    }

    fn stop_active_lanes(&mut self) {
        self.effects.push(Effect::StopActiveLanes {
            run_id: self.state.run_id.clone(),
        });
    }
}

fn start_step(step: &mut StepState, ts: &str) {
    step.status = StepStatus::Running;
    step.started_at.get_or_insert_with(|| ts.to_owned());
    step.attempts += 1;
    step.error = None;
}

fn is_stale_attempt(lane: &LaneState, attempt: Option<u32>) -> bool {
    match attempt {
        Some(a) => a == 0 || a != lane.attempts || lane.status == LaneStatus::Pending,
        None => false,
    }
}

fn dispatch_lane(lane: &mut LaneState, run_id: &str, ts: &str, isolated: bool) -> Effect {
    lane.attempts += 1;
    lane.error = None;
    lane.violations.clear();
    let (run_id, step_id, lane_id) = (run_id.to_owned(), lane.step_id.clone(), lane.id.clone());
    if isolated && lane.worktree.is_none() {
        lane.status = LaneStatus::Queued;
        Effect::CreateLaneWorktree {
            run_id,
            step_id,
            lane_id,
        }
    } else {
        lane.status = LaneStatus::Running;
        lane.started_at.get_or_insert_with(|| ts.to_owned());
        Effect::DispatchTurn {
            run_id,
            step_id,
            lane_id,
        }
    }
}

impl Transition {
    fn apply(&mut self, event: EventKind, now: i64) {
        use EventKind::*;

        let s = &mut self.state;
        let ts = &s.updated_at;
        let terminal = s.status.is_terminal();
        match event {
            Start if s.status == RunStatus::Pending => {
                if nonempty(s.gate_trust_hash.as_deref()).is_some() && !s.gate_trust_approved {
                    s.status = RunStatus::AwaitingGateTrust;
                    return;
                }
                s.status = RunStatus::Running;
                s.started_at = Some(ts.clone());
                self.stage_or_schedule(now);
            }
            ApproveGateTrust if s.status == RunStatus::AwaitingGateTrust => {
                s.gate_trust_approved = true;
                s.status = RunStatus::Running;
                s.started_at.get_or_insert_with(|| ts.clone());
                self.stage_or_schedule(now);
            }
            RejectGateTrust if s.status == RunStatus::AwaitingGateTrust => {
                s.status = RunStatus::Cancelled;
                s.ended_at = Some(ts.clone());
                s.end_reason = Some("Gate trust approval was declined.".to_owned());
            }
            StagingReady { worktree, error } if s.status == RunStatus::Running => {
                if let Some(error) = error.filter(|e| !e.is_empty()) {
                    s.status = RunStatus::Failed;
                    s.ended_at = Some(ts.clone());
                    s.end_reason = Some(format!("Staging worktree failed: {error}"));
                    s.error = Some(error);
                    return;
                }
                if let Some(tree) = &worktree {
                    replace_nonempty(&mut s.staging_branch, Some(tree.branch.clone()));
                }
                s.staging_worktree = worktree;
                self.schedule(now);
            }
            LaneWorktreeReady {
                lane_id,
                worktree,
                error,
                attempt,
            } if !terminal => {
                let Some(lane) = s.lanes.get_mut(&lane_id) else {
                    return;
                };
                if is_stale_attempt(lane, attempt) {
                    return;
                }
                if let Some(error) = error.filter(|e| !e.is_empty()) {
                    let abort = s
                        .routine
                        .steps
                        .get(s.current_step_index)
                        .is_some_and(Step::aborts_on_lane_failure);
                    let reason = format!("Lane \"{lane_id}\" worktree setup failed.");
                    let step_id = fail_lane(lane, error.clone(), ts);
                    self.lane_failure(&step_id, abort, error, reason);
                    if abort {
                        self.stop_active_lanes();
                    }
                } else {
                    lane.worktree = worktree;
                    if s.status == RunStatus::Running {
                        lane.status = LaneStatus::Running;
                        lane.started_at.get_or_insert_with(|| ts.clone());
                        self.effects.push(Effect::DispatchTurn {
                            run_id: s.run_id.clone(),
                            step_id: lane.step_id.clone(),
                            lane_id,
                        });
                    } else {
                        lane.status = LaneStatus::Paused;
                    }
                }
            }
            LaneTurnStarted {
                lane_id,
                chat_id,
                attempt,
            } => {
                if let Some(lane) = s.lanes.get_mut(&lane_id) {
                    if is_stale_attempt(lane, attempt) {
                        return;
                    }
                    replace_nonempty(&mut lane.chat_id, chat_id);
                    lane.started_at.get_or_insert_with(|| ts.clone());
                }
            }
            LaneToolProgress {
                lane_id,
                tool,
                attempt,
            } => {
                if let Some(lane) = s.lanes.get_mut(&lane_id) {
                    if is_stale_attempt(lane, attempt) {
                        return;
                    }
                    lane.current_tool = tool.filter(|tool| !tool.is_empty());
                }
            }
            LaneTurnDone {
                lane_id,
                summary,
                head_commit,
                attempt,
            } if !terminal => {
                let Some(lane) = s.lanes.get_mut(&lane_id) else {
                    return;
                };
                if is_stale_attempt(lane, attempt) {
                    return;
                }
                lane.current_tool = None;
                replace_nonempty(&mut lane.summary, summary);
                replace_nonempty(&mut lane.head_commit, head_commit);
                lane.status = LaneStatus::Verifying;
                self.effects.push(Effect::VerifyLaneFiles {
                    run_id: s.run_id.clone(),
                    step_id: lane.step_id.clone(),
                    lane_id,
                });
            }
            LaneFilesVerified {
                lane_id,
                ok,
                changed_files,
                violations,
                head_commit,
                error,
                attempt,
            } if !terminal => {
                let Some(lane) = s.lanes.get_mut(&lane_id) else {
                    return;
                };
                if is_stale_attempt(lane, attempt) {
                    return;
                }
                lane.changed_files = changed_files;
                lane.violations = violations;
                replace_nonempty(&mut lane.head_commit, head_commit);
                if ok {
                    lane.status = LaneStatus::Done;
                    lane.ended_at = Some(ts.clone());
                    self.schedule(now);
                } else {
                    let error = if lane.violations.is_empty() {
                        text_or(error, "File verification failed.")
                    } else {
                        format!("File scope violation: {}", lane.violations.join("; "))
                    };
                    let abort = s
                        .routine
                        .steps
                        .get(s.current_step_index)
                        .is_some_and(Step::aborts_on_lane_failure);
                    let step_id = fail_lane(lane, error.clone(), ts);
                    self.lane_failure(&step_id, abort, error.clone(), error);
                    self.stop_active_lanes();
                }
            }
            LaneTurnFailed {
                lane_id,
                error,
                no_retry,
                attempt,
            } if !terminal => {
                let Some(lane) = s.lanes.get_mut(&lane_id) else {
                    return;
                };
                if is_stale_attempt(lane, attempt) {
                    return;
                }
                lane.current_tool = None;
                let error = text_or(error, "Turn failed.");
                lane.error = Some(error.clone());
                let step = s
                    .routine
                    .steps
                    .iter()
                    .find(|step| step.id() == lane.step_id);
                let lane_retries = match step {
                    Some(Step::Turn(definition)) => definition.retries,
                    Some(Step::Split(step)) => step
                        .lanes
                        .iter()
                        .find(|l| l.id == lane_id)
                        .and_then(|l| l.retries),
                    _ => None,
                }
                .unwrap_or(s.caps.max_retries);
                if !no_retry
                    && lane.attempts <= lane_retries
                    && s.counters.retries_used < s.caps.max_retries
                    && s.status == RunStatus::Running
                {
                    s.counters.retries_used += 1;
                    lane.status = LaneStatus::Pending;
                    self.schedule(now);
                } else {
                    let abort = step.is_some_and(Step::aborts_on_lane_failure);
                    let step_id = fail_lane(lane, error.clone(), ts);
                    let reason = format!("Lane \"{lane_id}\" failed: {error}");
                    self.lane_failure(&step_id, abort, error, reason);
                    if abort {
                        self.stop_active_lanes();
                    }
                }
            }
            MergeResult {
                step_id,
                ok,
                merged_lanes,
                conflict,
                error,
            } if !terminal => {
                self.merge_result(step_id, ok, merged_lanes, conflict, error, now);
            }
            ConflictResolved if s.status == RunStatus::WaitingConflict => {
                if let Some(conflict) = s.conflict.take() {
                    if let Some(step) = s.step_states.get_mut(&conflict.step_id) {
                        step.status = StepStatus::Pending;
                        step.error = None;
                    }
                }
                s.error = None;
                s.status = RunStatus::Running;
                self.schedule(now);
            }
            GateResult {
                step_id,
                ok,
                results,
                error,
            } if !terminal => {
                self.gate_result(step_id, ok, results, error, now);
            }
            QuotaHold {
                agent,
                resets_at,
                reason,
            } if !terminal
                && !matches!(s.status, RunStatus::Pending | RunStatus::AwaitingGateTrust) =>
            {
                s.status = RunStatus::WaitingQuota;
                s.quota_hold = Some(types::QuotaHold {
                    agent: Some(text_or(agent, "unknown")),
                    resets_at: resets_at.filter(|v| !v.is_empty()),
                    reason: Some(text_or(reason, "Provider quota reached.")),
                });
                for lane in s.lanes.values_mut().filter(|lane| lane.status.is_active()) {
                    lane.status = LaneStatus::Pending;
                }
                self.stop_active_lanes();
            }
            QuotaResumed if s.status == RunStatus::WaitingQuota => {
                s.quota_hold = None;
                s.status = RunStatus::Running;
                self.schedule(now);
            }
            Pause if s.status == RunStatus::Running => {
                s.status = RunStatus::Paused;
                for lane in s.lanes.values_mut().filter(|lane| lane.status.is_active()) {
                    lane.status = LaneStatus::Paused;
                }
                if let Some(step) = s
                    .routine
                    .steps
                    .get(s.current_step_index)
                    .and_then(|step| s.step_states.get_mut(step.id()))
                {
                    if step.status == StepStatus::Running {
                        step.status = StepStatus::Paused;
                    }
                }
                self.stop_active_lanes();
            }
            Resume if matches!(s.status, RunStatus::Paused | RunStatus::WaitingQuota) => {
                s.status = RunStatus::Running;
                s.error = None;
                s.quota_hold = None;
                if let Some(step) = s.routine.steps.get(s.current_step_index) {
                    if let Some(ss) = s.step_states.get_mut(step.id()) {
                        if ss.status == StepStatus::Paused {
                            ss.status = StepStatus::Pending;
                        }
                    }
                    for lane in s.lanes.values_mut().filter(|l| {
                        l.step_id == step.id()
                            && matches!(l.status, LaneStatus::Paused | LaneStatus::Failed)
                    }) {
                        lane.status = LaneStatus::Pending;
                        lane.error = None;
                    }
                }
                self.stage_or_schedule(now);
            }
            RetryStep { step_id, lane_id }
                if !terminal
                    && !matches!(s.status, RunStatus::Pending | RunStatus::AwaitingGateTrust) =>
            {
                let Some(step_id) = nonempty(step_id.as_deref())
                    .or_else(|| s.routine.steps.get(s.current_step_index).map(Step::id))
                else {
                    return;
                };
                let Some(index) = s.routine.steps.iter().position(|step| step.id() == step_id)
                else {
                    return;
                };
                s.current_step_index = index;
                s.status = RunStatus::Running;
                s.error = None;
                s.conflict = None;
                if let Some(ss) = s.step_states.get_mut(step_id) {
                    ss.status = StepStatus::Pending;
                    ss.error = None;
                }
                let lane_id = nonempty(lane_id.as_deref());
                for lane in s.lanes.values_mut().filter(|l| {
                    l.step_id == step_id
                        && lane_id.is_none_or(|id| l.id == id)
                        && !matches!(l.status, LaneStatus::Done | LaneStatus::Merged)
                }) {
                    lane.status = LaneStatus::Pending;
                    lane.error = None;
                    lane.violations.clear();
                }
                self.schedule(now);
            }
            SkipStep
                if !terminal
                    && !matches!(s.status, RunStatus::Pending | RunStatus::AwaitingGateTrust) =>
            {
                let Some(step) = s.routine.steps.get(s.current_step_index) else {
                    return;
                };
                if let Some(ss) = s.step_states.get_mut(step.id()) {
                    ss.status = StepStatus::Skipped;
                    ss.ended_at = Some(ts.clone());
                }
                s.error = None;
                s.conflict = None;
                s.status = RunStatus::Running;
                s.current_step_index += 1;
                self.schedule(now);
            }
            Cancel { reason } if !terminal => {
                s.status = RunStatus::Cancelled;
                s.ended_at = Some(ts.clone());
                s.end_reason = Some(text_or(reason, "Cancelled by user."));
                for step in s
                    .step_states
                    .values_mut()
                    .filter(|ss| matches!(ss.status, StepStatus::Running | StepStatus::Paused))
                {
                    step.status = StepStatus::Cancelled;
                }
                for lane in s
                    .lanes
                    .values_mut()
                    .filter(|l| l.status.is_active() || l.status == LaneStatus::Paused)
                {
                    lane.status = LaneStatus::Cancelled;
                }
                self.stop_active_lanes();
            }
            CrashReconcile if matches!(s.status, RunStatus::Running | RunStatus::WaitingQuota) => {
                s.status = RunStatus::Paused;
                s.end_reason = Some(
                    "Interrupted by window reload or restart; click Resume to continue.".to_owned(),
                );
                for step in s
                    .step_states
                    .values_mut()
                    .filter(|ss| ss.status == StepStatus::Running)
                {
                    step.status = StepStatus::Paused;
                }
                for lane in s.lanes.values_mut().filter(|l| l.status.is_active()) {
                    lane.status = LaneStatus::Paused;
                    lane.current_tool = None;
                }
            }
            _ => {}
        }
    }

    fn lane_failure(&mut self, step_id: &str, abort: bool, error: String, end_reason: String) {
        let s = &mut self.state;
        if let Some(step) = s.step_states.get_mut(step_id) {
            step.status = if abort {
                StepStatus::Failed
            } else {
                StepStatus::Paused
            };
            step.error = Some(error.clone());
            if abort {
                step.ended_at = Some(s.updated_at.clone());
            }
        }
        s.error = Some(error);
        s.status = if abort {
            RunStatus::Failed
        } else {
            RunStatus::Paused
        };
        if abort {
            s.ended_at = Some(s.updated_at.clone());
            s.end_reason = Some(end_reason);
        }
    }

    fn merge_result(
        &mut self,
        step_id: String,
        ok: bool,
        merged: Vec<String>,
        conflict: Option<MergeConflict>,
        error: Option<String>,
        now: i64,
    ) {
        let s = &mut self.state;
        if s.status != RunStatus::Running {
            return;
        }
        let Some(Step::Merge(step)) = s.routine.steps.get(s.current_step_index) else {
            return;
        };
        if step.id != step_id {
            return;
        }
        let Some(ss) = s.step_states.get_mut(&step_id) else {
            return;
        };
        if ss.status != StepStatus::Running {
            return;
        }
        let merged_lanes = ss.merged_lanes.get_or_insert_with(Vec::new);
        for id in merged {
            if let Some(lane) = s.lanes.get_mut(&id) {
                lane.status = LaneStatus::Merged;
            }
            if !merged_lanes.contains(&id) {
                merged_lanes.push(id);
            }
        }
        if ok {
            s.conflict = None;
            s.error = None;
            ss.status = StepStatus::Done;
            ss.ended_at = Some(s.updated_at.clone());
            let count = merged_lanes.len();
            let plural = if count == 1 { "" } else { "s" };
            let branch = nonempty(s.staging_branch.as_deref()).unwrap_or("staging");
            ss.summary = Some(format!("Merged {count} lane{plural} into {branch}."));
            s.current_step_index += 1;
            self.schedule(now);
        } else if let Some(conflict) = conflict {
            let lane_branch = s
                .lanes
                .get_mut(&conflict.lane_id)
                .and_then(|lane| {
                    lane.status = LaneStatus::Conflict;
                    lane.worktree.as_ref().map(|tree| tree.branch.as_str())
                })
                .unwrap_or("");
            let message = text_or(conflict.message, "Merge conflict detected.");
            s.conflict = Some(Conflict {
                step_id,
                lane_id: conflict.lane_id,
                branch: text_or(conflict.branch, lane_branch),
                files: conflict.files,
                message: Some(message.clone()),
            });
            ss.error = Some(message.clone());
            s.error = Some(message.clone());
            if step.on_conflict == Some(FailurePolicy::Abort) {
                ss.status = StepStatus::Failed;
                ss.ended_at = Some(s.updated_at.clone());
                s.status = RunStatus::Failed;
                s.ended_at = Some(s.updated_at.clone());
                s.end_reason = Some(message);
            } else {
                ss.status = StepStatus::Paused;
                s.status = RunStatus::WaitingConflict;
            }
        } else {
            ss.status = StepStatus::Paused;
            s.status = RunStatus::Paused;
            let error = text_or(error, "Merge failed.");
            ss.error = Some(error.clone());
            s.error = Some(error);
        }
    }

    fn gate_result(
        &mut self,
        step_id: String,
        ok: bool,
        results: Vec<types::GateResult>,
        error: Option<String>,
        now: i64,
    ) {
        let s = &mut self.state;
        if s.status != RunStatus::Running {
            return;
        }
        let Some(Step::Gate(step)) = s.routine.steps.get(s.current_step_index) else {
            return;
        };
        if step.id != step_id {
            return;
        }
        let Some(ss) = s.step_states.get_mut(&step_id) else {
            return;
        };
        if ss.status != StepStatus::Running {
            return;
        }
        if ok {
            let count = results.len();
            let plural = if count == 1 { "" } else { "s" };
            ss.summary = Some(format!("All {count} gate command{plural} passed."));
            ss.gate_results = Some(results);
            ss.status = StepStatus::Done;
            ss.ended_at = Some(s.updated_at.clone());
            ss.error = None;
            s.error = None;
            s.current_step_index += 1;
            self.schedule(now);
        } else {
            let message = results
                .iter()
                .find(|r| !r.ok)
                .map(|result| {
                    let exit = result
                        .exit_code
                        .map_or_else(|| "null".to_owned(), |code| code.to_string());
                    format!("Gate command failed (exit {exit}): {}", result.command)
                })
                .unwrap_or_else(|| text_or(error, "Gate failed."));
            ss.gate_results = Some(results);
            ss.error = Some(message.clone());
            s.error = Some(message.clone());
            match step.on_fail {
                Some(GateFailurePolicy::Retry)
                    if ss.attempts <= step.retries.unwrap_or(s.caps.max_retries)
                        && s.counters.retries_used < s.caps.max_retries =>
                {
                    s.counters.retries_used += 1;
                    ss.status = StepStatus::Pending;
                    self.schedule(now);
                }
                Some(GateFailurePolicy::Abort) => {
                    ss.status = StepStatus::Failed;
                    ss.ended_at = Some(s.updated_at.clone());
                    s.status = RunStatus::Failed;
                    s.ended_at = Some(s.updated_at.clone());
                    s.end_reason = Some(message);
                }
                _ => {
                    ss.status = StepStatus::Paused;
                    s.status = RunStatus::Paused;
                }
            }
        }
    }
}

fn fail_lane(lane: &mut LaneState, error: String, ts: &str) -> String {
    lane.status = LaneStatus::Failed;
    lane.error = Some(error);
    lane.ended_at = Some(ts.to_owned());
    lane.step_id.clone()
}
