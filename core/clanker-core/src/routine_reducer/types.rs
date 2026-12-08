use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

pub type Env = BTreeMap<String, String>;

/// The frozen protocol version, serialized as the number 1.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct V1;

impl TryFrom<u8> for V1 {
    type Error = &'static str;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        (value == 1)
            .then_some(Self)
            .ok_or("expected routine version 1")
    }
}

impl From<V1> for u8 {
    fn from(_: V1) -> Self {
        1
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorktreeMode {
    Isolated,
    Shared,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoutineDefaults {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_parallel: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_turns: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_wall_minutes: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_retries: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_mode: Option<WorktreeMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub env: Option<Env>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoutineSchedule {
    pub every_minutes: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_runs: Option<u32>,
    pub expires_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Lane {
    pub id: String,
    pub title: String,
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree: Option<WorktreeMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deny: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub env: Option<Env>,
    pub retries: Option<u32>,
    pub timeout_minutes: Option<u32>,
    pub prompt: String,
    pub prompt_file: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailurePolicy {
    Pause,
    Abort,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SplitStep {
    pub id: String,
    pub title: String,
    pub max_parallel: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub on_fail: Option<FailurePolicy>,
    pub lanes: Vec<Lane>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MergeStrategy {
    NoFf,
    Squash,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MergeStep {
    pub id: String,
    pub title: String,
    pub from: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub strategy: Option<MergeStrategy>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub on_conflict: Option<FailurePolicy>,
    pub prompt: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GateFailurePolicy {
    Pause,
    Retry,
    Abort,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GateStep {
    pub id: String,
    pub title: String,
    pub commands: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub env: Option<Env>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub on_fail: Option<GateFailurePolicy>,
    pub retries: Option<u32>,
    pub timeout_minutes: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Routine {
    pub version: V1,
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub source_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_hash: Option<String>,
    pub base_branch: Option<String>,
    pub staging_branch: Option<String>,
    pub defaults: RoutineDefaults,
    pub schedule: Option<RoutineSchedule>,
    pub steps: Vec<Step>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorktreeRef {
    pub path: String,
    pub branch: String,
    pub base: Option<String>,
    pub base_commit: Option<String>,
    pub repo_root: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub managed: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GateResult {
    pub command: String,
    pub ok: bool,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub exit_code: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tail: Option<String>,
    pub log_path: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepKind {
    Turn,
    Split,
    Merge,
    Gate,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepStatus {
    Pending,
    Running,
    Done,
    Failed,
    Paused,
    Skipped,
    Cancelled,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StepState {
    pub id: String,
    pub kind: StepKind,
    pub status: StepStatus,
    #[serde(default)]
    pub attempts: u32,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub summary: Option<String>,
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gate_results: Option<Vec<GateResult>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub merged_lanes: Option<Vec<String>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LaneStatus {
    Pending,
    Queued,
    Running,
    Verifying,
    Done,
    Failed,
    Paused,
    Merged,
    Conflict,
    Cancelled,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LaneState {
    pub id: String,
    pub step_id: String,
    pub title: String,
    pub model: Option<String>,
    pub chat_id: Option<String>,
    pub status: LaneStatus,
    #[serde(default)]
    pub attempts: u32,
    pub worktree: Option<WorktreeRef>,
    pub head_commit: Option<String>,
    #[serde(default)]
    pub changed_files: Vec<String>,
    #[serde(default)]
    pub violations: Vec<String>,
    pub current_tool: Option<String>,
    pub summary: Option<String>,
    pub error: Option<String>,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    Pending,
    AwaitingGateTrust,
    Running,
    Paused,
    WaitingConflict,
    WaitingQuota,
    Done,
    Failed,
    Cancelled,
    Capped,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Caps {
    pub max_parallel: u32,
    pub max_turns: u32,
    pub max_wall_minutes: u32,
    pub max_retries: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Counters {
    pub turns_dispatched: u32,
    pub retries_used: u32,
    pub gates_run: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Conflict {
    pub step_id: String,
    pub lane_id: String,
    pub branch: String,
    pub files: Vec<String>,
    pub message: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuotaHold {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    pub resets_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoutineRun {
    pub version: V1,
    pub run_id: String,
    pub routine_id: String,
    pub title: String,
    pub parent_chat_id: String,
    pub project_id: Option<String>,
    pub repo_root: Option<String>,
    pub source_path: Option<String>,
    pub source_hash: Option<String>,
    pub status: RunStatus,
    pub staging_branch: Option<String>,
    pub staging_worktree: Option<WorktreeRef>,
    pub gate_trust_hash: Option<String>,
    #[serde(default)]
    pub gate_trust_approved: bool,
    pub current_step_index: usize,
    pub routine: Routine,
    pub step_states: BTreeMap<String, StepState>,
    pub lanes: BTreeMap<String, LaneState>,
    pub caps: Caps,
    pub counters: Counters,
    pub created_at: String,
    pub started_at: Option<String>,
    pub updated_at: String,
    pub ended_at: Option<String>,
    pub end_reason: Option<String>,
    pub error: Option<String>,
    pub conflict: Option<Conflict>,
    pub quota_hold: Option<QuotaHold>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Step {
    Turn(Lane),
    Split(SplitStep),
    Merge(MergeStep),
    Gate(GateStep),
}

impl Step {
    pub fn id(&self) -> &str {
        match self {
            Self::Turn(step) => &step.id,
            Self::Split(step) => &step.id,
            Self::Merge(step) => &step.id,
            Self::Gate(step) => &step.id,
        }
    }

    pub fn kind(&self) -> StepKind {
        match self {
            Self::Turn(_) => StepKind::Turn,
            Self::Split(_) => StepKind::Split,
            Self::Merge(_) => StepKind::Merge,
            Self::Gate(_) => StepKind::Gate,
        }
    }

    pub(super) fn aborts_on_lane_failure(&self) -> bool {
        matches!(self, Self::Split(step) if step.on_fail == Some(FailurePolicy::Abort))
    }
}

impl RunStatus {
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Done | Self::Failed | Self::Cancelled | Self::Capped
        )
    }
}

impl LaneStatus {
    pub fn is_active(self) -> bool {
        matches!(self, Self::Queued | Self::Running | Self::Verifying)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum RoutineMessage {
    RoutineSnapshot {
        #[serde(skip_serializing_if = "Option::is_none")]
        chat_id: Option<String>,
        run: Box<RoutineRun>,
    },
    RoutinePatch {
        #[serde(skip_serializing_if = "Option::is_none")]
        chat_id: Option<String>,
        run_id: String,
        patch: Box<RoutinePatch>,
    },
    RoutineAction {
        action: RoutineAction,
        #[serde(skip_serializing_if = "Option::is_none")]
        run_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        step_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        lane_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        remember_trust: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        source_path: Option<String>,
    },
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutinePatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_step_index: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub ended_at: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub end_reason: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub error: Option<Option<String>>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub conflict: Option<Option<Map<String, Value>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lane: Option<Map<String, Value>>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RoutineAction {
    Start,
    ApproveTrust,
    RejectTrust,
    Pause,
    Resume,
    Cancel,
    Retry,
    Skip,
    FocusLane,
    DiffLane,
    OpenStaging,
    ConflictResolved,
}
