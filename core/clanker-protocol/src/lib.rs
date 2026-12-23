//! Typed stdio NDJSON wire protocol (v1) and bidirectional JSON-RPC 2.0 peer
//! for Clanker Controller (`clanker-core`).

pub mod capabilities;
pub mod commands;
pub mod envelope;
pub mod events;
pub mod framing;
pub mod handshake;
pub mod jsonrpc;
pub mod services;

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;

pub use capabilities::{
    AcpClientCapabilities, AcpFsCapabilities, AgyCallUsage, AgyCallUsageResult, AgyContext,
    AgyContextResult, AgyLatestIdxResult, AgyQuestionResult, AgyThought, AgyThoughtsResult,
    AgyTrajectoryReadParams, CapabilityRequest, ACP_HOST_CAPABILITIES, METHOD_AGY_TRAJECTORY_READ,
    RESERVED_ACP_CAPABILITIES,
};
pub use commands::{
    ActivePidsResult, AnswerValue, ApprovalOutcome, Command, DisposeChatResult, PermissionMode,
    ReleaseIdleWarmResult, ResolvedApproval, RespondApprovalCommand, ShutdownResult,
    StartTurnCommand, SteerMode, StopMode,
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
pub use services::{
    is_service_rpc_method, AgentBridgeStartParams, AgentBridgeStatusResult, ChatDeleteParams,
    ChatDeleteResult, ChatLoadParams, ChatLoadResult, ChatSaveParams, ChatSaveResult,
    ChatSummaryRecord, ChatsListParams, ChatsListResult, CostBatchEntry, CostBatchItem,
    CostBatchParams, CostBatchResult, CtlInfoResult, CtlIssueTokenParams, CtlIssueTokenResult,
    CtlRevokeTokenParams, CtlRevokeTokenResult, DaemonQueueDispatch, DaemonQueuedTurn,
    GatewayStartParams, GatewayStatusResult, ProjectRef, ProjectsListParams, ProjectsListResult,
    ProjectsSaveParams, ProjectsSaveResult, QueueClearParams, QueueGetParams, QueueStateResult,
    QueueSyncParams, RoutineEventParams, RoutineGetParams, RoutineListParams, RoutineListResult,
    RoutineReduceParams, RoutineReduceResult, RoutineRunResult, RoutineStartParams,
    ScaffoldingAuditParams, SchedulerEvaluateParams, SchedulerEvaluateResult, SchedulerListParams,
    SchedulerListResult, SchedulerRemoveParams, SchedulerRemoveResult, SchedulerUpsertParams,
    SchedulerUpsertResult, SearchChatInput, SearchHit, SearchMessageInput, SearchMessagesParams,
    SearchMessagesResult, ServiceCapabilities, ServicePingResult, UsageSummarizeParams,
    WorkspaceFingerprintParams, METHOD_AGENT_BRIDGE_START, METHOD_AGENT_BRIDGE_STATUS,
    METHOD_AGENT_BRIDGE_STOP, METHOD_CHATS_DELETE, METHOD_CHATS_LIST, METHOD_CHATS_LOAD,
    METHOD_CHATS_SAVE, METHOD_COST_BATCH, METHOD_CTL_FORWARD, METHOD_CTL_INFO,
    METHOD_CTL_ISSUE_TOKEN, METHOD_CTL_REVOKE_TOKEN, METHOD_DOTS_DISPATCH_BATCH,
    METHOD_DOTS_GITHUB_PREVIEW, METHOD_DOTS_GITHUB_REVIEW, METHOD_DOTS_GITHUB_STAGE,
    METHOD_DOTS_LAND_TASK, METHOD_DOTS_PREVIEW_BATCH, METHOD_EXTERNAL_SESSIONS_IMPORT,
    METHOD_EXTERNAL_SESSIONS_SCAN, METHOD_GATEWAY_START, METHOD_GATEWAY_STATUS,
    METHOD_GATEWAY_STOP, METHOD_PROJECTS_LIST, METHOD_PROJECTS_SAVE, METHOD_QUEUE_CLEAR,
    METHOD_QUEUE_GET, METHOD_QUEUE_SYNC, METHOD_ROUTINE_EVENT, METHOD_ROUTINE_GET,
    METHOD_ROUTINE_LIST, METHOD_ROUTINE_REDUCE, METHOD_ROUTINE_START, METHOD_ROUTINE_UPDATE,
    METHOD_SCAFFOLDING_AUDIT, METHOD_SCHEDULER_EVALUATE, METHOD_SCHEDULER_LIST,
    METHOD_SCHEDULER_REMOVE, METHOD_SCHEDULER_UPSERT, METHOD_SEARCH_MESSAGES, METHOD_SERVICE_PING,
    METHOD_USAGE_SUMMARIZE, METHOD_WORKSPACE_FINGERPRINT, SERVICE_PREFIX,
};
