//! Typed daemon service RPC payloads (`clanker/*` methods) shared by `clankerd`,
//! `clanker-client` (GPUI desktop app), and the VS Code extension host.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const METHOD_SERVICE_PING: &str = "clanker/ping";
pub const METHOD_SEARCH_MESSAGES: &str = "clanker/search.messages";
pub const METHOD_USAGE_SUMMARIZE: &str = "clanker/usage.summarize";
pub const METHOD_COST_BATCH: &str = "clanker/cost.batch";
pub const METHOD_CHATS_LIST: &str = "clanker/chats.list";
pub const METHOD_CHATS_LOAD: &str = "clanker/chats.load";
pub const METHOD_CHATS_SAVE: &str = "clanker/chats.save";
pub const METHOD_CHATS_DELETE: &str = "clanker/chats.delete";
pub const METHOD_SCHEDULER_LIST: &str = "clanker/scheduler.list";
pub const METHOD_SCHEDULER_UPSERT: &str = "clanker/scheduler.upsert";
pub const METHOD_SCHEDULER_REMOVE: &str = "clanker/scheduler.remove";
pub const METHOD_SCHEDULER_EVALUATE: &str = "clanker/scheduler.evaluate";
pub const METHOD_GATEWAY_START: &str = "clanker/gateway.start";
pub const METHOD_GATEWAY_STATUS: &str = "clanker/gateway.status";
pub const METHOD_GATEWAY_STOP: &str = "clanker/gateway.stop";
pub const METHOD_AGENT_BRIDGE_START: &str = "clanker/agentBridge.start";
pub const METHOD_AGENT_BRIDGE_STATUS: &str = "clanker/agentBridge.status";
pub const METHOD_AGENT_BRIDGE_STOP: &str = "clanker/agentBridge.stop";
pub const METHOD_DOTS_PREVIEW_BATCH: &str = "clanker/dots.previewBatch";
pub const METHOD_DOTS_DISPATCH_BATCH: &str = "clanker/dots.dispatchBatch";
pub const METHOD_DOTS_GITHUB_PREVIEW: &str = "clanker/dots.githubPreview";
pub const METHOD_DOTS_GITHUB_REVIEW: &str = "clanker/dots.githubReview";
pub const METHOD_DOTS_GITHUB_STAGE: &str = "clanker/dots.githubStage";
pub const METHOD_DOTS_LAND_TASK: &str = "clanker/dots.landTask";
pub const METHOD_ROUTINE_REDUCE: &str = "clanker/routine.reduce";
pub const METHOD_PROJECTS_LIST: &str = "clanker/projects.list";
pub const METHOD_PROJECTS_SAVE: &str = "clanker/projects.save";
pub const METHOD_QUEUE_SYNC: &str = "clanker/queue.sync";
pub const METHOD_QUEUE_GET: &str = "clanker/queue.get";
pub const METHOD_QUEUE_CLEAR: &str = "clanker/queue.clear";
pub const METHOD_CTL_INFO: &str = "clanker/ctl.info";
pub const METHOD_CTL_ISSUE_TOKEN: &str = "clanker/ctl.issue_token";
pub const METHOD_CTL_REVOKE_TOKEN: &str = "clanker/ctl.revoke_token";
pub const METHOD_CTL_FORWARD: &str = "clanker/ctl.forward";
pub const METHOD_ROUTINE_START: &str = "clanker/routine.start";
pub const METHOD_ROUTINE_LIST: &str = "clanker/routine.list";
pub const METHOD_ROUTINE_GET: &str = "clanker/routine.get";
pub const METHOD_ROUTINE_EVENT: &str = "clanker/routine.event";
pub const METHOD_ROUTINE_UPDATE: &str = "clanker/routine.update";
pub const METHOD_WORKSPACE_FINGERPRINT: &str = "clanker/workspace.fingerprint";
pub const METHOD_SCAFFOLDING_AUDIT: &str = "clanker/scaffolding.audit";
pub const METHOD_EXTERNAL_SESSIONS_SCAN: &str = "clanker/external_sessions.scan";
pub const METHOD_EXTERNAL_SESSIONS_IMPORT: &str = "clanker/external_sessions.import";

pub const SERVICE_PREFIX: &str = "clanker/";

pub fn is_service_rpc_method(method: &str) -> bool {
    method.starts_with(SERVICE_PREFIX)
}

/// Versioned service capabilities advertised in `clankerd`'s authentication welcome payload.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceCapabilities {
    #[serde(default)]
    pub ping: u32,
    #[serde(default)]
    pub search: u32,
    #[serde(default)]
    pub usage: u32,
    #[serde(default)]
    pub cost: u32,
    #[serde(default)]
    pub chats: u32,
    #[serde(default)]
    pub scheduler: u32,
    #[serde(default)]
    pub gateway: u32,
    #[serde(default)]
    pub agent_bridge: u32,
    #[serde(default)]
    pub routine: u32,
    #[serde(default)]
    pub projects: u32,
    #[serde(default)]
    pub queue: u32,
    #[serde(default)]
    pub ctl: u32,
    #[serde(default)]
    pub routine_orchestrator: u32,
    #[serde(default)]
    pub workspace: u32,
    #[serde(default)]
    pub scaffolding: u32,
    #[serde(default)]
    pub external_sessions: u32,
    /// Other machines: `clanker/nodes.*`, and `clanker/hub.*` and `clanker/code.*` on a hub.
    #[serde(default)]
    pub nodes: u32,
}

impl ServiceCapabilities {
    pub fn current() -> Self {
        Self {
            ping: 1,
            search: 1,
            usage: 1,
            cost: 1,
            chats: 1,
            scheduler: 1,
            gateway: 1,
            agent_bridge: 1,
            routine: 1,
            projects: 1,
            queue: 1,
            ctl: 1,
            routine_orchestrator: 1,
            workspace: 1,
            scaffolding: 1,
            external_sessions: 1,
            nodes: 1,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServicePingResult {
    pub pong: bool,
    pub services: ServiceCapabilities,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMessageInput {
    pub role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default)]
    pub compact: bool,
    #[serde(default)]
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchChatInput {
    pub id: String,
    #[serde(default)]
    pub messages: Vec<SearchMessageInput>,
}

/// Request for `clanker/search.messages`.
/// Searches `session_dir` (direct `*.json` chat files, cached incrementally in `clankerd`
/// by file size + mtime) plus optional `live_chats` overlays (whose ids take precedence).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMessagesParams {
    pub query: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub live_chats: Vec<SearchChatInput>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub exclude_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub role: String,
    pub agent: Option<String>,
    pub snippet: String,
    pub match_count: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMessagesResult {
    pub matches: BTreeMap<String, SearchHit>,
    pub candidate_files: usize,
    pub indexed_files: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRef {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub root: Option<String>,
}

/// Request for `clanker/usage.summarize`.
/// Either supplies `chats` directly (already verified by the caller) or a `session_dir`
/// to scan/cache chat snapshots in parallel on the Rust service worker pool.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummarizeParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub chats: Vec<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub projects: Vec<ProjectRef>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub live_prices: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_at: Option<u64>,
    #[serde(default = "default_usage_range")]
    pub range: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now: Option<i64>,
}

fn default_usage_range() -> String {
    "30d".to_owned()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CostBatchItem {
    #[serde(default)]
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reported_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CostBatchParams {
    pub items: Vec<CostBatchItem>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub live_prices: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CostBatchEntry {
    pub usd: f64,
    pub source: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CostBatchResult {
    pub results: Vec<Option<CostBatchEntry>>,
}

// ---- Durable ChatStore RPC payloads (CORE-01 Tier 2) ----

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatsListParams {
    pub session_dir: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub exclude_project_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSummaryRecord {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub updated_ms: i64,
    #[serde(default)]
    pub message_count: usize,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub preview: String,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatsListResult {
    pub chats: Vec<ChatSummaryRecord>,
    pub quarantined: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatLoadParams {
    pub session_dir: String,
    pub chat_id: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatLoadResult {
    pub chat: Option<Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSaveParams {
    pub session_dir: String,
    pub chat: Value,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSaveResult {
    pub saved: bool,
    pub summary: ChatSummaryRecord,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatDeleteParams {
    pub session_dir: String,
    pub chat_id: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatDeleteResult {
    pub deleted: bool,
}

// ---- Durable Scheduler RPC payloads (CORE-01 Tier 2) ----

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerListParams {
    pub file: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerListResult {
    pub tasks: Vec<Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerUpsertParams {
    pub file: String,
    pub task: Value,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerUpsertResult {
    pub task: Value,
    pub total: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerRemoveParams {
    pub file: String,
    pub id: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerRemoveResult {
    pub removed: bool,
    pub total: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerEvaluateParams {
    pub file: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reset_agents: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub exhausted_agents: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchedulerEvaluateResult {
    pub due: Vec<Value>,
    pub waiting: Vec<Value>,
    pub active_count: usize,
    pub interrupted_count: usize,
}

// ---- Tokio HTTP Remote Gateway RPC payloads (CORE-01 Tier 2) ----

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayStartParams {
    #[serde(default)]
    pub bind: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub allow_lan: bool,
    pub session_dir: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheduler_file: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub private_project_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayStatusResult {
    pub running: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
}

// ---- People & Agents MCP bridge RPC payloads (docs/plans/dots-bridge-and-people.md) ----

/// Request for `clanker/agentBridge.start`. `port` 0 or absent binds an OS-assigned loopback port.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentBridgeStartParams {
    pub session_dir: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
}

/// Result of `clanker/agentBridge.start|status|stop`. `url` is `http://127.0.0.1:<port>/mcp`
/// while running; `port` is 0 and `url` empty when stopped.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentBridgeStatusResult {
    pub running: bool,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub url: String,
}

// ---- Routine Reducer RPC payloads (LOOP-05 / CORE-01) ----

/// Request for `clanker/routine.reduce`: pure deterministic Routine v1 state transition.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineReduceParams {
    pub state: Value,
    pub event: Value,
}

/// Result payload of `clanker/routine.reduce`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineReduceResult {
    pub state: Value,
    pub effects: Vec<Value>,
}

// ---- Durable Projects Registry RPC payloads (CORE-01) ----

/// Request for `clanker/projects.list`: reads, normalizes, and heals `projects.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectsListParams {
    pub file: String,
}

/// Result payload of `clanker/projects.list`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectsListResult {
    pub projects: Vec<Value>,
    #[serde(default)]
    pub quarantined: usize,
    #[serde(default)]
    pub recovered_from_backup: bool,
}

/// Request for `clanker/projects.save`: normalizes and atomically writes `projects.json`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectsSaveParams {
    pub file: String,
    #[serde(default)]
    pub projects: Vec<Value>,
}

/// Result payload of `clanker/projects.save`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectsSaveResult {
    pub saved: bool,
    pub projects: Vec<Value>,
    pub count: usize,
}

// ---- Daemon-side Queued Multi-Turn Continuity RPC payloads (Phase 2) ----

/// Dispatch configuration carried by each queued follow-up turn so `clankerd` can
/// start the next turn autonomously while detached.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonQueueDispatch {
    pub agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub prompt: String,
    pub cwd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_roots: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    #[serde(default)]
    pub plan_mode: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<String>,
    #[serde(default)]
    pub inherit_session_id: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume: Option<String>,
    #[serde(flatten, default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, Value>,
}

/// One queued follow-up turn synced to `clankerd`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonQueuedTurn {
    pub id: String,
    #[serde(default)]
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default)]
    pub pause_before: bool,
    #[serde(default)]
    pub priority: bool,
    #[serde(default)]
    pub editing: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dispatch: Option<DaemonQueueDispatch>,
}

/// Request for `clanker/queue.sync`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueSyncParams {
    pub chat_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_dir: Option<String>,
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub order: Vec<String>,
    #[serde(default)]
    pub turns: Vec<DaemonQueuedTurn>,
}

/// Request for `clanker/queue.get`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueGetParams {
    pub chat_id: String,
}

/// Request for `clanker/queue.clear`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueClearParams {
    pub chat_id: String,
}

/// Result payload returned by `clanker/queue.sync`, `clanker/queue.get`, and `clanker/queue.clear`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueStateResult {
    pub chat_id: String,
    pub paused: bool,
    #[serde(default)]
    pub order: Vec<String>,
    #[serde(default)]
    pub turns: Vec<DaemonQueuedTurn>,
    #[serde(default)]
    pub dispatched_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_queue_id: Option<String>,
}

// ---- Daemon-hosted `clanker-ctl` & Routine Orchestrator RPC payloads (Phase 3) ----

/// Result payload of `clanker/ctl.info`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CtlInfoResult {
    pub socket_path: String,
    #[serde(default)]
    pub active_tokens: usize,
}

/// Request payload of `clanker/ctl.issue_token`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CtlIssueTokenParams {
    pub chat_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_dir: Option<String>,
    #[serde(default)]
    pub is_worker: bool,
}

/// Result payload of `clanker/ctl.issue_token`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CtlIssueTokenResult {
    pub token: String,
    pub socket_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mailbox_dir: Option<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

/// Request payload of `clanker/ctl.revoke_token`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CtlRevokeTokenParams {
    pub token: String,
}

/// Result payload of `clanker/ctl.revoke_token`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CtlRevokeTokenResult {
    pub revoked: bool,
}

/// Request payload of `clanker/routine.start`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineStartParams {
    pub session_dir: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    pub routine: Value,
    pub parent_chat_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo_root: Option<String>,
    #[serde(default)]
    pub gate_trust_approved: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
}

/// Request payload of `clanker/routine.list`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineListParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_chat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default)]
    pub active_only: bool,
}

/// Request payload of `clanker/routine.get`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineGetParams {
    pub run_id: String,
}

/// Request payload of `clanker/routine.event`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineEventParams {
    pub run_id: String,
    pub event: Value,
}

/// Result payload of `clanker/routine.start`, `clanker/routine.get`, and `clanker/routine.event`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineRunResult {
    pub run: Option<Value>,
}

/// Result payload of `clanker/routine.list`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutineListResult {
    #[serde(default)]
    pub runs: Vec<Value>,
}

/// Request payload of `clanker/workspace.fingerprint`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFingerprintParams {
    pub root: String,
}

/// Request payload of `clanker/scaffolding.audit`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScaffoldingAuditParams {
    #[serde(default)]
    pub rules: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rules_file: Option<String>,
    #[serde(default)]
    pub events: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub events_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now_ym: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn service_methods_and_capabilities_round_trip() {
        assert!(is_service_rpc_method(METHOD_SERVICE_PING));
        assert!(is_service_rpc_method(METHOD_SEARCH_MESSAGES));
        assert!(is_service_rpc_method(METHOD_USAGE_SUMMARIZE));
        assert!(is_service_rpc_method(METHOD_COST_BATCH));
        assert!(is_service_rpc_method(METHOD_ROUTINE_REDUCE));
        assert!(is_service_rpc_method(METHOD_PROJECTS_LIST));
        assert!(is_service_rpc_method(METHOD_PROJECTS_SAVE));
        assert!(is_service_rpc_method(METHOD_QUEUE_SYNC));
        assert!(is_service_rpc_method(METHOD_QUEUE_GET));
        assert!(is_service_rpc_method(METHOD_QUEUE_CLEAR));
        assert!(is_service_rpc_method(METHOD_CTL_INFO));
        assert!(is_service_rpc_method(METHOD_CTL_ISSUE_TOKEN));
        assert!(is_service_rpc_method(METHOD_CTL_REVOKE_TOKEN));
        assert!(is_service_rpc_method(METHOD_CTL_FORWARD));
        assert!(is_service_rpc_method(METHOD_ROUTINE_START));
        assert!(is_service_rpc_method(METHOD_ROUTINE_LIST));
        assert!(is_service_rpc_method(METHOD_ROUTINE_GET));
        assert!(is_service_rpc_method(METHOD_ROUTINE_EVENT));
        assert!(is_service_rpc_method(METHOD_ROUTINE_UPDATE));
        assert!(is_service_rpc_method(METHOD_WORKSPACE_FINGERPRINT));
        assert!(is_service_rpc_method(METHOD_SCAFFOLDING_AUDIT));
        assert!(is_service_rpc_method(METHOD_EXTERNAL_SESSIONS_SCAN));
        assert!(is_service_rpc_method(METHOD_EXTERNAL_SESSIONS_IMPORT));
        assert!(!is_service_rpc_method("clankerd/list_sessions"));

        let caps = ServiceCapabilities::current();
        assert_eq!(caps.routine, 1);
        assert_eq!(caps.projects, 1);
        assert_eq!(caps.queue, 1);
        assert_eq!(caps.ctl, 1);
        assert_eq!(caps.routine_orchestrator, 1);
        assert_eq!(caps.workspace, 1);
        assert_eq!(caps.scaffolding, 1);
        assert_eq!(caps.external_sessions, 1);
        let json = serde_json::to_string(&caps).unwrap();
        let back: ServiceCapabilities = serde_json::from_str(&json).unwrap();
        assert_eq!(back, caps);
    }
}
