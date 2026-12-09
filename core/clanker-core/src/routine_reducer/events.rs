use serde::{Deserialize, Serialize};

use super::{GateResult, Timestamp, WorktreeRef};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineEvent {
    #[serde(default)]
    pub now: Timestamp,
    #[serde(flatten)]
    pub kind: EventKind,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "SCREAMING_SNAKE_CASE",
    rename_all_fields = "camelCase"
)]
pub enum EventKind {
    Start,
    ApproveGateTrust,
    RejectGateTrust,
    StagingReady {
        #[serde(skip_serializing_if = "Option::is_none")]
        worktree: Option<WorktreeRef>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    LaneWorktreeReady {
        lane_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        worktree: Option<WorktreeRef>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attempt: Option<u32>,
    },
    LaneTurnStarted {
        lane_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        chat_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attempt: Option<u32>,
    },
    LaneToolProgress {
        lane_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        tool: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attempt: Option<u32>,
    },
    LaneTurnDone {
        lane_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        summary: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        head_commit: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attempt: Option<u32>,
    },
    LaneFilesVerified {
        lane_id: String,
        ok: bool,
        #[serde(default)]
        changed_files: Vec<String>,
        #[serde(default)]
        violations: Vec<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        head_commit: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attempt: Option<u32>,
    },
    LaneTurnFailed {
        lane_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
        #[serde(default)]
        no_retry: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attempt: Option<u32>,
    },
    MergeResult {
        step_id: String,
        ok: bool,
        #[serde(default)]
        merged_lanes: Vec<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        conflict: Option<MergeConflict>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    ConflictResolved,
    GateResult {
        step_id: String,
        ok: bool,
        #[serde(default)]
        results: Vec<GateResult>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    QuotaHold {
        #[serde(skip_serializing_if = "Option::is_none")]
        agent: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        resets_at: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    QuotaResumed,
    Pause,
    Resume,
    RetryStep {
        #[serde(skip_serializing_if = "Option::is_none")]
        step_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        lane_id: Option<String>,
    },
    SkipStep,
    Cancel {
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    CrashReconcile,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeConflict {
    pub lane_id: String,
    pub branch: Option<String>,
    #[serde(default)]
    pub files: Vec<String>,
    pub message: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "SCREAMING_SNAKE_CASE",
    rename_all_fields = "camelCase"
)]
pub enum Effect {
    CreateStagingWorktree {
        run_id: String,
    },
    CreateLaneWorktree {
        run_id: String,
        step_id: String,
        lane_id: String,
    },
    DispatchTurn {
        run_id: String,
        step_id: String,
        lane_id: String,
    },
    VerifyLaneFiles {
        run_id: String,
        step_id: String,
        lane_id: String,
    },
    MergeLanes {
        run_id: String,
        step_id: String,
        lane_ids: Vec<String>,
    },
    RunGate {
        run_id: String,
        step_id: String,
    },
    StopActiveLanes {
        run_id: String,
    },
    Persist {
        run_id: String,
    },
    NotifyUi {
        run_id: String,
    },
}
