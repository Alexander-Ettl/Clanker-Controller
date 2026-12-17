use std::collections::BTreeMap;

use clanker_protocol::{
    AnswerValue, JsonRpcMessage, RespondApprovalCommand, StartTurnCommand, SteerMode, StreamEvent,
};
use serde_json::Value;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum DriverError {
    #[error("unsupported driver operation: {0}")]
    UnsupportedOperation(&'static str),
    #[error("invalid driver state: {0}")]
    InvalidState(String),
    #[error("driver protocol error: {0}")]
    Protocol(String),
}

/// Provider-neutral turn request passed to `ProviderDriver::start_turn`.
#[derive(Debug, Clone, PartialEq)]
pub struct DriverTurnRequest {
    pub chat_id: String,
    pub turn_id: Option<String>,
    pub cmd: StartTurnCommand,
}

/// Child process specification returned by a driver when spawning a CLI turn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpawnSpec {
    pub command: String,
    pub args: Vec<String>,
    pub input: String,
    pub keep_stdin_open: bool,
    pub cwd: String,
    pub env: BTreeMap<String, String>,
}

/// Exit details passed to `ProviderDriver::finish` when a child process exits.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct DriverFinish {
    pub exit_code: Option<i32>,
    pub signal: Option<String>,
}

/// Provider-neutral side effects requested by a `ProviderDriver` and executed by `clanker-core`.
#[derive(Debug, Clone, PartialEq)]
pub enum DriverAction {
    /// Emit a normalized Core -> Host stream event.
    Emit(StreamEvent),
    /// Spawn a CLI child process according to `SpawnSpec`.
    Spawn(SpawnSpec),
    /// Write a UTF-8 payload to the active child's stdin.
    WriteStdin(String),
    /// Close the active child's stdin cleanly (EOF).
    CloseStdin,
    /// Send a bidirectional JSON-RPC message over the shared JSON-RPC peer.
    SendJsonRpc(JsonRpcMessage),
    /// Invoke a named Host Capability RPC (e.g. `agy_trajectory_read`, future `fs/*`/`terminal/*`).
    RequestCapability {
        id: String,
        method: String,
        params: Value,
    },
    /// Immediately terminate the active child process tree.
    KillChild,
    /// Keep the finished child process warm until `idle_ms` of inactivity.
    ArmIdleWarm { idle_ms: u64 },
    /// Schedule a follow-up retry turn after `delay_ms` (0 for immediate fallback/resume retry).
    ScheduleRetry {
        delay_ms: u64,
        request: Box<DriverTurnRequest>,
    },
}

/// Provider-neutral interface implemented by every CLI driver (`claude`, `copilot`,
/// `codex`, `gemini`, and v0.5 ACP drivers).
///
/// No provider-specific types may appear in this trait or in `clanker-core`'s multiplexer.
pub trait ProviderDriver: Send {
    /// Stable provider identifier (e.g. `"claude"`, `"codex"`, `"copilot"`, `"gemini"`).
    fn id(&self) -> &str;

    /// Returns true while a turn is currently active on this driver.
    fn is_active(&self) -> bool {
        false
    }

    /// Starts a new turn and returns the initial actions (e.g. `Spawn`, `WriteStdin`, `SendJsonRpc`).
    fn start_turn(&mut self, req: &DriverTurnRequest) -> Result<Vec<DriverAction>, DriverError>;

    /// Feeds one complete stdout line from the child process.
    fn feed_stdout(&mut self, line: &str) -> Vec<DriverAction>;

    /// Feeds one complete stderr line from the child process.
    fn feed_stderr(&mut self, line: &str) -> Vec<DriverAction>;

    /// Feeds a parsed bidirectional JSON-RPC message (used by Codex `app-server` and v0.5 ACP).
    fn feed_jsonrpc(&mut self, _msg: JsonRpcMessage) -> Vec<DriverAction> {
        Vec::new()
    }

    /// Delivers the Host's reply to a prior `DriverAction::RequestCapability`.
    fn feed_capability_response(
        &mut self,
        _id: &str,
        _ok: bool,
        _payload: Value,
    ) -> Vec<DriverAction> {
        Vec::new()
    }

    /// Answers a pending `approval_required` prompt.
    fn respond_approval(
        &mut self,
        _cmd: &RespondApprovalCommand,
    ) -> Result<Vec<DriverAction>, DriverError> {
        Err(DriverError::UnsupportedOperation(
            "this provider does not support interactive approvals",
        ))
    }

    /// Answers a pending `question_required` prompt.
    fn respond_question(
        &mut self,
        _action_id: &str,
        _answers: &BTreeMap<String, AnswerValue>,
    ) -> Result<Vec<DriverAction>, DriverError> {
        Err(DriverError::UnsupportedOperation(
            "this provider does not support interactive questions",
        ))
    }

    /// Moves a running foreground command/task to the background without interrupting it.
    fn background_task(
        &mut self,
        _tool_use_id: Option<&str>,
    ) -> Result<Vec<DriverAction>, DriverError> {
        Err(DriverError::UnsupportedOperation(
            "this provider does not support moving running tasks to the background",
        ))
    }

    /// Sends a mid-turn follow-up or side question without interrupting the active turn.
    fn steer_turn(
        &mut self,
        _prompt: &str,
        _attachments: &[String],
        _mode: SteerMode,
    ) -> Result<Vec<DriverAction>, DriverError> {
        Err(DriverError::UnsupportedOperation(
            "this provider does not support non-interrupting mid-turn steering",
        ))
    }

    /// Cancels or interrupts the active turn. When `interrupt` is true, drivers emit
    /// `turn_complete { interrupted: true }`.
    fn cancel(&mut self, interrupt: bool) -> Vec<DriverAction>;

    /// Called when the underlying child process exits.
    fn finish(&mut self, status: DriverFinish) -> Vec<DriverAction>;

    /// Periodic housekeeping hook (e.g. polling subagent transcripts). Default no-op.
    fn poll(&mut self) -> Vec<DriverAction> {
        Vec::new()
    }
}
