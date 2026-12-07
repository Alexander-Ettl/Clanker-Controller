//! Typed stdio NDJSON wire protocol (v1) and bidirectional JSON-RPC 2.0 peer
//! for Clanker Controller (`clanker-core`).

pub mod capabilities;
pub mod commands;
pub mod envelope;
pub mod events;
pub mod framing;
pub mod handshake;
pub mod jsonrpc;

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;

pub use capabilities::{
    AgyCallUsage, AgyCallUsageResult, AgyContext, AgyContextResult, AgyLatestIdxResult,
    AgyQuestionResult, AgyThought, AgyThoughtsResult, AgyTrajectoryReadParams, CapabilityRequest,
    METHOD_AGY_TRAJECTORY_READ, RESERVED_ACP_CAPABILITIES,
};
pub use commands::{
    ActivePidsResult, AnswerValue, ApprovalOutcome, Command, DisposeChatResult, PermissionMode,
    ReleaseIdleWarmResult, ResolvedApproval, RespondApprovalCommand, ShutdownResult,
    StartTurnCommand, StopMode,
};
pub use envelope::{Envelope, RpcError};
pub use events::{
    ApprovalOption, ApprovalOptionKind, AvailableCommand, ClaudeExtensionEntry, ClaudeExtensions,
    CommandInput, ContextResetKind, InlineImage, ModeInfo, PlanEntry, PlanPriority, PlanStatus,
    QuestionItem, QuestionOption, RateLimitWindow, RateLimitWindows, StopReason, StreamEvent,
    ToolContentBlock, ToolInnerContent, ToolKind, ToolLocation, ToolStatus, TurnBaseEntry,
    UsageDetail,
};
pub use framing::{FramingError, NdjsonFramer, NdjsonReader, NdjsonWriter};
pub use handshake::{Handshake, HandshakeCapabilities};
pub use jsonrpc::{
    IncomingRpc, JsonRpcError, JsonRpcId, JsonRpcMessage, JsonRpcPeer, WireDialect,
    ERR_INTERNAL_ERROR, ERR_INVALID_PARAMS, ERR_INVALID_REQUEST, ERR_METHOD_NOT_FOUND,
    ERR_PARSE_ERROR, ERR_REQUEST_CANCELLED,
};
