//! Codex `app-server` bidirectional JSON-RPC driver (Phase 2 · W2).
//!
//! Built strictly on `clanker_protocol::JsonRpcPeer` with `WireDialect::CodexAppServer`.

pub mod commands;

use std::collections::{BTreeMap, HashMap, VecDeque};

use clanker_protocol::events::TurnCompletePayload;
use clanker_protocol::{
    AnswerValue, ContextResetKind, IncomingRpc, JsonRpcId, JsonRpcMessage, JsonRpcPeer,
    PermissionMode, QuestionItem, RespondApprovalCommand, StreamEvent, WireDialect,
    ERR_METHOD_NOT_FOUND,
};
use clanker_stream::codex::{
    codex_attachment_input, codex_result_text, is_clear_goal_arg, is_missing_session_error,
    is_supported_app_server_request, is_transient_codex_error, is_writer_lock_error,
    normalize_app_server_notification, normalize_app_server_request, review_target,
    CodexNormalizer, CODEX_AGENT, CODEX_CONTINUE,
};
use clanker_stream::common::driver::{
    DriverAction, DriverError, DriverFinish, DriverTurnRequest, ProviderDriver, SpawnSpec,
};
use clanker_stream::common::events::{
    context_reset, diagnostic, notice, session, turn_complete_interrupted, upstream_error,
};
use clanker_stream::common::mcp::codex_mcp_config;
use clanker_stream::common::text::launch_failure;
use clanker_stream::common::tools::field_str;
use serde_json::{json, Value};

pub use commands::{commands_for_methods, AppServerCommandSpec, APP_SERVER_COMMANDS};

const MAX_RETIRED_TURNS: usize = 64;
const DEFAULT_CODEX_IDLE_MS: u64 = 5 * 60 * 1000;
const WRITER_LOCK_RETRY_MS: u64 = 5_000;
const BACKOFF_MS: &[u64] = &[2_000, 4_000];
const WRITER_LOCK_NOTICE: &str = "This conversation is open in another Codex app. Close it in that app, or quit the app if the lock stays. Your prompt is kept. Clanker retries without touching the other session. Stop cancels this waiting send.";

fn writer_wait_event(wait: Option<(u64, u64)>) -> StreamEvent {
    // Keep the existing wire Notice variant for older daemons and panels.
    // The new client consumes the structured data; the old client ignores empty notice text.
    StreamEvent::Notice {
        text: String::new(),
        kind: Some("codex_writer_wait".to_owned()),
        detail: None,
        agent: Some(CODEX_AGENT.to_owned()),
        extra: [(
            "wait".to_owned(),
            wait.map_or(
                Value::Null,
                |(since, retry_at)| json!({ "since": since, "retryAt": retry_at }),
            ),
        )]
        .into(),
    }
}

/// Configuration options for `CodexAppServerDriver`.
#[derive(Debug, Clone)]
pub struct CodexServerOptions {
    pub cwd: String,
    pub interactive: bool,
    pub permission_mode: Option<PermissionMode>,
    pub codex_idle_ms: u64,
    pub binary_path: Option<String>,
}

impl Default for CodexServerOptions {
    fn default() -> Self {
        Self {
            cwd: String::new(),
            interactive: false,
            permission_mode: None,
            codex_idle_ms: DEFAULT_CODEX_IDLE_MS,
            binary_path: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ServerState {
    Disconnected,
    Initializing,
    Ready,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StatusPart {
    Goal,
    Usage,
    RateLimits,
}

#[derive(Debug, Clone)]
enum InFlightRequest {
    Initialize,
    ThreadStart {
        generation: u64,
    },
    ThreadResume {
        generation: u64,
        requested_thread_id: String,
    },
    TurnStart {
        generation: u64,
    },
    TurnSteer {
        generation: u64,
    },
    ReviewStart {
        generation: u64,
    },
    CommandSingle {
        generation: u64,
        label: String,
    },
    UsageRead {
        generation: u64,
    },
    UsageRateLimits {
        generation: u64,
        usage: Value,
    },
    StatusPart {
        generation: u64,
        part: StatusPart,
    },
    TurnInterrupt,
}

#[derive(Debug, Clone)]
struct PendingAppServerRequest {
    rpc_id: JsonRpcId,
    method: String,
    input: Value,
    questions: Vec<QuestionItem>,
}

#[derive(Debug, Default, Clone)]
struct StatusCollector {
    generation: u64,
    thread_id: String,
    goal: Option<Value>,
    usage: Option<Value>,
    rate_limits: Option<Value>,
}

/// Live Codex `app-server` bidirectional JSON-RPC driver built on `clanker_protocol::JsonRpcPeer`.
#[derive(Debug)]
pub struct CodexAppServerDriver {
    options: CodexServerOptions,
    peer: JsonRpcPeer,
    server_state: ServerState,
    server_account: Option<String>,
    in_flight: HashMap<String, InFlightRequest>,

    codex_thread_id: Option<String>,
    codex_turn_id: Option<String>,
    codex_active: bool,
    codex_accept_events: bool,
    generation: u64,
    interrupting_req_id: Option<String>,
    retired_turns: VecDeque<String>,

    waiting_barrier_turn: Option<(u64, DriverTurnRequest)>,
    waiting_init_turn: Option<(u64, DriverTurnRequest)>,
    current_turn: Option<DriverTurnRequest>,
    status_collector: Option<StatusCollector>,

    approvals: HashMap<String, PendingAppServerRequest>,
    normalizer: CodexNormalizer,
    compaction_announced: bool,
    last_context_tokens: u64,
    codex_error: String,
    codex_error_info: Option<Value>,

    writer_wait_since_ms: Option<u64>,
    waiting_retry: bool,
    stderr_tail: VecDeque<String>,
}

impl Default for CodexAppServerDriver {
    fn default() -> Self {
        Self::new(CodexServerOptions::default())
    }
}

impl CodexAppServerDriver {
    pub fn new(options: CodexServerOptions) -> Self {
        Self {
            options,
            peer: JsonRpcPeer::new(WireDialect::CodexAppServer),
            server_state: ServerState::Disconnected,
            server_account: None,
            in_flight: HashMap::new(),
            codex_thread_id: None,
            codex_turn_id: None,
            codex_active: false,
            codex_accept_events: false,
            generation: 0,
            interrupting_req_id: None,
            retired_turns: VecDeque::new(),
            waiting_barrier_turn: None,
            waiting_init_turn: None,
            current_turn: None,
            status_collector: None,
            approvals: HashMap::new(),
            normalizer: CodexNormalizer::default(),
            compaction_announced: false,
            last_context_tokens: 0,
            codex_error: String::new(),
            codex_error_info: None,
            writer_wait_since_ms: None,
            waiting_retry: false,
            stderr_tail: VecDeque::new(),
        }
    }

    pub fn peer(&self) -> &JsonRpcPeer {
        &self.peer
    }

    pub fn thread_id(&self) -> Option<&str> {
        self.codex_thread_id.as_deref()
    }

    pub fn active_turn_id(&self) -> Option<&str> {
        self.codex_turn_id.as_deref()
    }

    pub fn is_interrupt_barrier_active(&self) -> bool {
        self.interrupting_req_id.is_some()
    }

    pub fn retired_turn_count(&self) -> usize {
        self.retired_turns.len()
    }

    pub fn is_retired_turn(&self, turn_id: &str) -> bool {
        self.retired_turns.iter().any(|t| t == turn_id)
    }

    /// Feeds raw stdout bytes through the underlying `JsonRpcPeer`'s NDJSON framer.
    pub fn feed_stdout_bytes(&mut self, chunk: &[u8]) -> Vec<DriverAction> {
        let mut actions = Vec::new();
        for res in self.peer.feed_bytes(chunk) {
            match res {
                Ok(rpc) => self.handle_incoming_rpc(rpc, &mut actions),
                Err(err) => actions.push(DriverAction::Emit(diagnostic(
                    CODEX_AGENT,
                    err.to_string(),
                    "",
                ))),
            }
        }
        actions
    }

    /// Disposes the persistent server connection (e.g., on chat close or idle timeout).
    pub fn dispose(&mut self) -> Vec<DriverAction> {
        let mut actions = self.cancel_internal(false, false);
        if self.server_state != ServerState::Disconnected {
            actions.push(DriverAction::CloseStdin);
            actions.push(DriverAction::KillChild);
        }
        self.reset_server_connection();
        actions
    }

    fn reset_server_connection(&mut self) {
        self.peer = JsonRpcPeer::new(WireDialect::CodexAppServer);
        self.server_state = ServerState::Disconnected;
        self.server_account = None;
        self.in_flight.clear();
        self.codex_thread_id = None;
        self.interrupting_req_id = None;
        self.waiting_barrier_turn = None;
        self.waiting_init_turn = None;
        self.status_collector = None;
        self.stderr_tail.clear();
    }

    fn effective_cwd<'a>(&'a self, req: &'a DriverTurnRequest) -> &'a str {
        if !req.cmd.cwd.is_empty() {
            &req.cmd.cwd
        } else {
            &self.options.cwd
        }
    }

    fn effective_permission_mode(&self, override_mode: Option<PermissionMode>) -> PermissionMode {
        override_mode
            .or(self.options.permission_mode)
            .unwrap_or(PermissionMode::FullAccess)
    }

    fn effective_interactive(&self, override_interactive: Option<bool>) -> bool {
        override_interactive.unwrap_or(self.options.interactive)
    }

    fn effective_idle_ms(&self, req: Option<&DriverTurnRequest>) -> u64 {
        req.and_then(|r| r.cmd.codex_idle_ms)
            .unwrap_or(self.options.codex_idle_ms)
    }

    fn retire_turn(&mut self, turn_id: Option<&str>) {
        let Some(tid) = turn_id.filter(|s| !s.is_empty()) else {
            return;
        };
        if !self.retired_turns.iter().any(|existing| existing == tid) {
            self.retired_turns.push_back(tid.to_owned());
            while self.retired_turns.len() > MAX_RETIRED_TURNS {
                self.retired_turns.pop_front();
            }
        }
    }

    fn unretire_turn(&mut self, turn_id: &str) {
        if let Some(pos) = self.retired_turns.iter().position(|t| t == turn_id) {
            self.retired_turns.remove(pos);
        }
    }

    fn send_request(
        &mut self,
        method: &str,
        params: Value,
        meta: InFlightRequest,
        actions: &mut Vec<DriverAction>,
    ) -> Result<JsonRpcId, DriverError> {
        let (id, line) = self
            .peer
            .prepare_request(method, params)
            .map_err(|e| DriverError::Protocol(e.to_string()))?;
        self.in_flight.insert(id.to_string(), meta);
        actions.push(DriverAction::WriteStdin(line));
        Ok(id)
    }

    fn send_notification(
        &self,
        method: &str,
        params: Value,
        actions: &mut Vec<DriverAction>,
    ) -> Result<(), DriverError> {
        let line = self
            .peer
            .encode_notification(method, params)
            .map_err(|e| DriverError::Protocol(e.to_string()))?;
        actions.push(DriverAction::WriteStdin(line));
        Ok(())
    }

    fn send_response(&self, id: JsonRpcId, result: Value, actions: &mut Vec<DriverAction>) {
        if let Ok(line) = self.peer.encode_response(id, result) {
            actions.push(DriverAction::WriteStdin(line));
        }
    }

    fn send_error(&self, id: JsonRpcId, code: i64, message: &str, actions: &mut Vec<DriverAction>) {
        if let Ok(line) = self.peer.encode_error(id, code, message) {
            actions.push(DriverAction::WriteStdin(line));
        }
    }

    fn app_server_spawn_spec(&self, req: &DriverTurnRequest) -> SpawnSpec {
        let command = req
            .cmd
            .binary_path
            .as_deref()
            .filter(|s| !s.is_empty())
            .or(self.options.binary_path.as_deref())
            .filter(|s| !s.is_empty())
            .unwrap_or("codex")
            .to_owned();
        SpawnSpec {
            command,
            args: vec!["app-server".to_owned(), "--stdio".to_owned()],
            input: String::new(),
            keep_stdin_open: true,
            cwd: self.effective_cwd(req).to_owned(),
            env: req.cmd.env.clone(),
        }
    }

    fn clear_writer_wait(&mut self, actions: &mut Vec<DriverAction>) {
        if self.writer_wait_since_ms.take().is_some() {
            actions.push(DriverAction::Emit(writer_wait_event(None)));
        }
    }

    fn reset_codex_turn(&mut self, req: &DriverTurnRequest) {
        let recovering = req.cmd.attempt.unwrap_or(0) > 0 && self.current_turn.is_some();
        let cwd = self.effective_cwd(req).to_owned();
        self.current_turn = Some(req.clone());
        self.normalizer.reset_for_turn(&cwd, recovering);
        self.codex_turn_id = None;
        if !recovering {
            self.compaction_announced = false;
        }
        self.codex_error.clear();
        self.codex_error_info = None;
        self.codex_active = true;
        self.codex_accept_events = self.interrupting_req_id.is_none();
        self.approvals.clear();
        self.status_collector = None;
        self.waiting_retry = false;
    }

    fn proceed_after_barrier(
        &mut self,
        generation: u64,
        req: DriverTurnRequest,
        actions: &mut Vec<DriverAction>,
    ) {
        if generation != self.generation || !self.codex_active {
            return;
        }
        self.codex_accept_events = true;

        // Account switch disposes the previous persistent server and thread.
        if self.server_state != ServerState::Disconnected
            && self.server_account != req.cmd.account_id
        {
            actions.push(DriverAction::CloseStdin);
            actions.push(DriverAction::KillChild);
            self.reset_server_connection();
        }

        match self.server_state {
            ServerState::Disconnected => {
                self.server_account = req.cmd.account_id.clone();
                actions.push(DriverAction::Spawn(self.app_server_spawn_spec(&req)));
                let init_params = json!({
                    "clientInfo": {
                        "name": "clanker-controller",
                        "title": "Clanker Controller",
                        "version": "1.0.0"
                    },
                    "capabilities": {
                        "experimentalApi": true
                    }
                });
                if let Err(err) = self.send_request(
                    "initialize",
                    init_params,
                    InFlightRequest::Initialize,
                    actions,
                ) {
                    self.finish_codex_turn(Some(&err.to_string()), None, actions);
                    return;
                }
                self.server_state = ServerState::Initializing;
                self.waiting_init_turn = Some((generation, req));
            }
            ServerState::Initializing => {
                self.waiting_init_turn = Some((generation, req));
            }
            ServerState::Ready => {
                self.ensure_codex_thread(generation, &req, actions);
            }
        }
    }

    fn thread_common_params(&self, req: &DriverTurnRequest) -> serde_json::Map<String, Value> {
        let perm_mode = self.effective_permission_mode(req.cmd.permission_mode);
        let interactive = self.effective_interactive(req.cmd.interactive);
        let sandbox = match perm_mode {
            PermissionMode::FullAccess => "danger-full-access",
            PermissionMode::Auto | PermissionMode::Ask => "workspace-write",
        };
        let approval_policy = match perm_mode {
            PermissionMode::FullAccess => "never",
            PermissionMode::Auto | PermissionMode::Ask => {
                if interactive {
                    "on-request"
                } else {
                    "never"
                }
            }
        };
        let mut map = serde_json::Map::new();
        map.insert(
            "cwd".to_owned(),
            Value::String(self.effective_cwd(req).to_owned()),
        );
        if let Some(model) = req.cmd.model.as_deref().filter(|s| !s.is_empty()) {
            map.insert("model".to_owned(), Value::String(model.to_owned()));
        }
        map.insert("sandbox".to_owned(), Value::String(sandbox.to_owned()));
        map.insert(
            "approvalPolicy".to_owned(),
            Value::String(approval_policy.to_owned()),
        );
        match perm_mode {
            PermissionMode::Auto => {
                map.insert(
                    "approvalsReviewer".to_owned(),
                    Value::String("auto_review".to_owned()),
                );
            }
            PermissionMode::Ask => {
                map.insert(
                    "approvalsReviewer".to_owned(),
                    Value::String("user".to_owned()),
                );
            }
            PermissionMode::FullAccess => {}
        }
        if let Some(config) = codex_mcp_config(&req.cmd.env) {
            map.insert("config".to_owned(), config);
        }
        map
    }

    fn ensure_codex_thread(
        &mut self,
        generation: u64,
        req: &DriverTurnRequest,
        actions: &mut Vec<DriverAction>,
    ) {
        if generation != self.generation || !self.codex_active {
            return;
        }
        let resume = req.cmd.resume.as_deref().filter(|s| !s.is_empty());
        if let Some(resume_id) = resume {
            if self.codex_thread_id.as_deref() != Some(resume_id) {
                let mut params = self.thread_common_params(req);
                params.insert("threadId".to_owned(), Value::String(resume_id.to_owned()));
                if let Err(err) = self.send_request(
                    "thread/resume",
                    Value::Object(params),
                    InFlightRequest::ThreadResume {
                        generation,
                        requested_thread_id: resume_id.to_owned(),
                    },
                    actions,
                ) {
                    self.handle_start_error(generation, &err.to_string(), actions);
                }
                return;
            }
        } else if self.codex_thread_id.is_none() {
            let params = self.thread_common_params(req);
            if let Err(err) = self.send_request(
                "thread/start",
                Value::Object(params),
                InFlightRequest::ThreadStart { generation },
                actions,
            ) {
                self.handle_start_error(generation, &err.to_string(), actions);
            }
            return;
        }

        // Thread is already loaded on this persistent server: announce session and start turn.
        self.on_thread_ready(generation, actions);
    }

    fn on_thread_ready(&mut self, generation: u64, actions: &mut Vec<DriverAction>) {
        if generation != self.generation || !self.codex_active {
            return;
        }
        let Some(thread_id) = self.codex_thread_id.clone() else {
            self.handle_start_error(
                generation,
                "Codex App Server did not return a thread id",
                actions,
            );
            return;
        };
        actions.push(DriverAction::Emit(session(CODEX_AGENT, &thread_id)));

        let Some(req) = self.current_turn.clone() else {
            return;
        };
        if let Some(cmd_name) = req.cmd.codex_command.as_deref().filter(|s| !s.is_empty()) {
            self.run_codex_command(generation, &thread_id, cmd_name, &req, actions);
            return;
        }

        let perm_mode = self.effective_permission_mode(req.cmd.permission_mode);
        let interactive = self.effective_interactive(req.cmd.interactive);
        let cwd = self.effective_cwd(&req).to_owned();
        let sandbox_policy = match perm_mode {
            PermissionMode::FullAccess => json!({ "type": "dangerFullAccess" }),
            PermissionMode::Auto | PermissionMode::Ask => json!({
                "type": "workspaceWrite",
                "writableRoots": [cwd],
                "networkAccess": false,
                "excludeTmpdirEnvVar": false,
                "excludeSlashTmp": false
            }),
        };
        let approval_policy = match perm_mode {
            PermissionMode::FullAccess => "never",
            PermissionMode::Auto | PermissionMode::Ask => {
                if interactive {
                    "on-request"
                } else {
                    "never"
                }
            }
        };
        let mut params = serde_json::Map::new();
        params.insert("threadId".to_owned(), Value::String(thread_id));
        params.insert(
            "input".to_owned(),
            Value::Array(codex_attachment_input(
                &req.cmd.prompt,
                &req.cmd.attachments,
            )),
        );
        params.insert("cwd".to_owned(), Value::String(cwd));
        if let Some(model) = req.cmd.model.as_deref().filter(|s| !s.is_empty()) {
            params.insert("model".to_owned(), Value::String(model.to_owned()));
        }
        if let Some(effort) = req.cmd.effort.as_deref().filter(|s| !s.is_empty()) {
            params.insert("effort".to_owned(), Value::String(effort.to_owned()));
        }
        params.insert(
            "approvalPolicy".to_owned(),
            Value::String(approval_policy.to_owned()),
        );
        params.insert("sandboxPolicy".to_owned(), sandbox_policy);
        match perm_mode {
            PermissionMode::Auto => {
                params.insert(
                    "approvalsReviewer".to_owned(),
                    Value::String("auto_review".to_owned()),
                );
            }
            PermissionMode::Ask => {
                params.insert(
                    "approvalsReviewer".to_owned(),
                    Value::String("user".to_owned()),
                );
            }
            PermissionMode::FullAccess => {}
        }

        if let Err(err) = self.send_request(
            "turn/start",
            Value::Object(params),
            InFlightRequest::TurnStart { generation },
            actions,
        ) {
            self.handle_start_error(generation, &err.to_string(), actions);
        }
    }

    fn run_codex_command(
        &mut self,
        generation: u64,
        thread_id: &str,
        name: &str,
        req: &DriverTurnRequest,
        actions: &mut Vec<DriverAction>,
    ) {
        let label = format!("/{name}");
        let cwd = self.effective_cwd(req).to_owned();
        match name {
            "review" => {
                let params = json!({
                    "threadId": thread_id,
                    "target": review_target(&req.cmd.prompt),
                    "delivery": "inline"
                });
                if let Err(err) = self.send_request(
                    "review/start",
                    params,
                    InFlightRequest::ReviewStart { generation },
                    actions,
                ) {
                    self.handle_start_error(generation, &err.to_string(), actions);
                }
            }
            "goal" => {
                let value = req.cmd.prompt.trim();
                let (method, params) = if is_clear_goal_arg(value) {
                    ("thread/goal/clear", json!({ "threadId": thread_id }))
                } else if !value.is_empty() {
                    (
                        "thread/goal/set",
                        json!({
                            "threadId": thread_id,
                            "objective": value,
                            "status": "active"
                        }),
                    )
                } else {
                    ("thread/goal/get", json!({ "threadId": thread_id }))
                };
                if let Err(err) = self.send_request(
                    method,
                    params,
                    InFlightRequest::CommandSingle { generation, label },
                    actions,
                ) {
                    self.handle_start_error(generation, &err.to_string(), actions);
                }
            }
            "status" => {
                self.status_collector = Some(StatusCollector {
                    generation,
                    thread_id: thread_id.to_owned(),
                    goal: None,
                    usage: None,
                    rate_limits: None,
                });
                let calls = [
                    (
                        "thread/goal/get",
                        json!({ "threadId": thread_id }),
                        StatusPart::Goal,
                    ),
                    ("account/usage/read", Value::Null, StatusPart::Usage),
                    (
                        "account/rateLimits/read",
                        Value::Null,
                        StatusPart::RateLimits,
                    ),
                ];
                for (method, params, part) in calls {
                    if let Err(err) = self.send_request(
                        method,
                        params,
                        InFlightRequest::StatusPart { generation, part },
                        actions,
                    ) {
                        self.handle_start_error(generation, &err.to_string(), actions);
                        return;
                    }
                }
            }
            "usage" => {
                if let Err(err) = self.send_request(
                    "account/usage/read",
                    Value::Null,
                    InFlightRequest::UsageRead { generation },
                    actions,
                ) {
                    self.handle_start_error(generation, &err.to_string(), actions);
                }
            }
            other => {
                if let Some((method, params)) = commands::single_command_rpc(other, thread_id, &cwd)
                {
                    if let Err(err) = self.send_request(
                        method,
                        params,
                        InFlightRequest::CommandSingle { generation, label },
                        actions,
                    ) {
                        self.handle_start_error(generation, &err.to_string(), actions);
                    }
                } else {
                    self.handle_start_error(
                        generation,
                        &format!("Unsupported Codex command: /{other}"),
                        actions,
                    );
                }
            }
        }
    }

    fn emit_command_result(
        &mut self,
        generation: u64,
        label: &str,
        result: &Value,
        actions: &mut Vec<DriverAction>,
    ) {
        if generation != self.generation || !self.codex_active {
            return;
        }
        let text = codex_result_text(label, Some(result));
        if let Some(norm) =
            normalize_app_server_notification("item/agentMessage/delta", &json!({ "delta": text }))
        {
            for ev in self.normalizer.dispatch(norm) {
                actions.push(DriverAction::Emit(ev));
            }
        }
        self.finish_codex_turn(None, None, actions);
    }

    fn handle_incoming_rpc(&mut self, rpc: IncomingRpc, actions: &mut Vec<DriverAction>) {
        match rpc {
            IncomingRpc::Response { id, result, .. } => {
                self.handle_response(&id, result, actions);
            }
            IncomingRpc::ErrorResponse { id, error, .. } => {
                self.handle_error_response(&id, &error.message, actions);
            }
            IncomingRpc::Notification { method, params } => {
                self.handle_notification(&method, &params, actions);
            }
            IncomingRpc::ServerRequest { id, method, params } => {
                self.handle_server_request(id, &method, &params, actions);
            }
            IncomingRpc::UnmatchedResponse { .. } => {}
        }
    }

    fn handle_response(&mut self, id: &JsonRpcId, result: Value, actions: &mut Vec<DriverAction>) {
        let key = id.to_string();
        let Some(meta) = self.in_flight.remove(&key) else {
            return;
        };

        match meta {
            InFlightRequest::TurnInterrupt => {
                if self.interrupting_req_id.as_deref() == Some(key.as_str()) {
                    self.interrupting_req_id = None;
                    if let Some((generation, req)) = self.waiting_barrier_turn.take() {
                        self.proceed_after_barrier(generation, req, actions);
                    }
                }
            }
            InFlightRequest::Initialize => {
                if let Err(err) = self.send_notification("initialized", json!({}), actions) {
                    actions.push(DriverAction::KillChild);
                    self.reset_server_connection();
                    self.finish_codex_turn(Some(&err.to_string()), None, actions);
                    return;
                }
                self.server_state = ServerState::Ready;
                if let Some((generation, req)) = self.waiting_init_turn.take() {
                    self.ensure_codex_thread(generation, &req, actions);
                }
            }
            InFlightRequest::ThreadStart { generation } => {
                if generation != self.generation || !self.codex_active {
                    return;
                }
                let tid = result
                    .pointer("/thread/id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty());
                if let Some(tid) = tid {
                    self.codex_thread_id = Some(tid.to_owned());
                    self.on_thread_ready(generation, actions);
                } else {
                    self.handle_start_error(
                        generation,
                        "Codex App Server did not return a thread id",
                        actions,
                    );
                }
            }
            InFlightRequest::ThreadResume {
                generation,
                requested_thread_id,
            } => {
                if generation != self.generation || !self.codex_active {
                    return;
                }
                let tid = result
                    .pointer("/thread/id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&requested_thread_id);
                self.codex_thread_id = Some(tid.to_owned());
                self.on_thread_ready(generation, actions);
            }
            InFlightRequest::TurnStart { generation } => {
                let returned_id = result
                    .pointer("/turn/id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty());
                if generation != self.generation || !self.codex_active {
                    self.retire_turn(returned_id);
                    return;
                }
                self.clear_writer_wait(actions);
                if let Some(tid) = returned_id {
                    self.codex_turn_id = Some(tid.to_owned());
                    // Codex can fold follow-up input into an interrupted native turn ID.
                    // An accepted turn/start makes that ID current again.
                    self.unretire_turn(tid);
                }
            }
            InFlightRequest::TurnSteer { generation } => {
                let returned_id = result
                    .get("turnId")
                    .and_then(Value::as_str)
                    .or_else(|| result.pointer("/turn/id").and_then(Value::as_str))
                    .filter(|s| !s.is_empty());
                if generation == self.generation && self.codex_active {
                    if let Some(tid) = returned_id {
                        self.codex_turn_id = Some(tid.to_owned());
                        self.unretire_turn(tid);
                    }
                }
            }
            InFlightRequest::ReviewStart { generation } => {
                let returned_id = result
                    .pointer("/turn/id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty());
                if generation != self.generation || !self.codex_active {
                    self.retire_turn(returned_id);
                    return;
                }
                if let Some(tid) = returned_id {
                    self.codex_turn_id = Some(tid.to_owned());
                    self.unretire_turn(tid);
                }
            }
            InFlightRequest::CommandSingle { generation, label } => {
                self.emit_command_result(generation, &label, &result, actions);
            }
            InFlightRequest::UsageRead { generation } => {
                if generation != self.generation || !self.codex_active {
                    return;
                }
                if let Err(err) = self.send_request(
                    "account/rateLimits/read",
                    Value::Null,
                    InFlightRequest::UsageRateLimits {
                        generation,
                        usage: result,
                    },
                    actions,
                ) {
                    self.handle_start_error(generation, &err.to_string(), actions);
                }
            }
            InFlightRequest::UsageRateLimits { generation, usage } => {
                let combined = json!({
                    "usage": usage,
                    "rateLimits": result
                });
                self.emit_command_result(generation, "/usage", &combined, actions);
            }
            InFlightRequest::StatusPart { generation, part } => {
                if generation != self.generation || !self.codex_active {
                    return;
                }
                let Some(ref mut collector) = self.status_collector else {
                    return;
                };
                if collector.generation != generation {
                    return;
                }
                match part {
                    StatusPart::Goal => collector.goal = Some(result),
                    StatusPart::Usage => collector.usage = Some(result),
                    StatusPart::RateLimits => collector.rate_limits = Some(result),
                }
                if collector.goal.is_some()
                    && collector.usage.is_some()
                    && collector.rate_limits.is_some()
                {
                    let done = self.status_collector.take().unwrap();
                    let goal_val = done
                        .goal
                        .as_ref()
                        .and_then(|g| g.get("goal"))
                        .cloned()
                        .unwrap_or(Value::Null);
                    let combined = json!({
                        "threadId": done.thread_id,
                        "goal": goal_val,
                        "usage": done.usage.unwrap_or(Value::Null),
                        "rateLimits": done.rate_limits.unwrap_or(Value::Null),
                    });
                    self.emit_command_result(generation, "/status", &combined, actions);
                }
            }
        }
    }

    fn handle_error_response(
        &mut self,
        id: &JsonRpcId,
        message: &str,
        actions: &mut Vec<DriverAction>,
    ) {
        let key = id.to_string();
        let Some(meta) = self.in_flight.remove(&key) else {
            return;
        };
        if let InFlightRequest::TurnStart { generation } = &meta {
            if *generation == self.generation && self.codex_active && is_writer_lock_error(message)
            {
                if let Some(turn) = &mut self.current_turn {
                    turn.cmd.resume.clone_from(&self.codex_thread_id);
                }
            }
        }
        match meta {
            InFlightRequest::TurnInterrupt => {
                // Interrupt barrier resolves even if turn/interrupt failed.
                if self.interrupting_req_id.as_deref() == Some(key.as_str()) {
                    self.interrupting_req_id = None;
                    if let Some((generation, req)) = self.waiting_barrier_turn.take() {
                        self.proceed_after_barrier(generation, req, actions);
                    }
                }
            }
            InFlightRequest::Initialize => {
                actions.push(DriverAction::KillChild);
                self.reset_server_connection();
                self.finish_codex_turn(Some(message), None, actions);
            }
            InFlightRequest::ThreadResume { generation, .. } => {
                if generation != self.generation || !self.codex_active {
                    return;
                }
                if !is_writer_lock_error(message) && is_missing_session_error(message) {
                    self.codex_thread_id = None;
                    actions.push(DriverAction::Emit(context_reset(
                        CODEX_AGENT,
                        ContextResetKind::Resume,
                        None,
                        None,
                    )));
                    if let Some(ref mut turn) = self.current_turn {
                        turn.cmd.resume = None;
                        if let Some(fresh) = turn.cmd.fresh_prompt.clone().filter(|s| !s.is_empty())
                        {
                            turn.cmd.prompt = fresh;
                        }
                    }
                    if let Some(req) = self.current_turn.clone() {
                        self.ensure_codex_thread(generation, &req, actions);
                    }
                    return;
                }
                self.handle_start_error(generation, message, actions);
            }
            InFlightRequest::TurnSteer { generation } => {
                if generation == self.generation && self.codex_active {
                    actions.push(DriverAction::Emit(notice(
                        CODEX_AGENT,
                        format!("Could not steer active Codex turn: {message}"),
                    )));
                }
            }
            InFlightRequest::ThreadStart { generation }
            | InFlightRequest::TurnStart { generation }
            | InFlightRequest::ReviewStart { generation }
            | InFlightRequest::CommandSingle { generation, .. }
            | InFlightRequest::UsageRead { generation }
            | InFlightRequest::UsageRateLimits { generation, .. }
            | InFlightRequest::StatusPart { generation, .. } => {
                self.handle_start_error(generation, message, actions);
            }
        }
    }

    fn handle_start_error(
        &mut self,
        generation: u64,
        message: &str,
        actions: &mut Vec<DriverAction>,
    ) {
        if generation != self.generation || !self.codex_active {
            return;
        }
        if is_writer_lock_error(message)
            && !self.normalizer.saw_output
            && self.codex_turn_id.is_none()
            && self
                .current_turn
                .as_ref()
                .is_some_and(|req| req.cmd.codex_command.is_none())
        {
            self.codex_active = false;
            self.codex_accept_events = false;
            self.codex_thread_id = None;
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64;
            let first = self.writer_wait_since_ms.is_none();
            let since = *self.writer_wait_since_ms.get_or_insert(now);
            let delay_ms = if now.saturating_sub(since) >= 60_000 {
                15_000
            } else {
                WRITER_LOCK_RETRY_MS
            };
            actions.push(DriverAction::Emit(writer_wait_event(Some((
                since,
                now.saturating_add(delay_ms),
            )))));
            if first {
                actions.push(DriverAction::Emit(notice(CODEX_AGENT, WRITER_LOCK_NOTICE)));
            }
            self.waiting_retry = true;
            if let Some(req) = self.current_turn.clone() {
                actions.push(DriverAction::ScheduleRetry {
                    delay_ms,
                    request: Box::new(req),
                });
            }
            return;
        }
        self.finish_codex_turn(Some(message), None, actions);
    }

    fn handle_notification(
        &mut self,
        method: &str,
        params: &Value,
        actions: &mut Vec<DriverAction>,
    ) {
        let turn_id = params
            .get("turnId")
            .or_else(|| params.pointer("/turn/id"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        let thread_id = params
            .get("threadId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());

        // Filter out notifications from other threads.
        if let (Some(msg_tid), Some(cur_tid)) = (thread_id, self.codex_thread_id.as_deref()) {
            if msg_tid != cur_tid {
                return;
            }
        }

        // Filter out notifications during interrupt barrier, from retired turns, or mismatched turn IDs.
        if let Some(tid) = turn_id {
            if !self.codex_accept_events
                || self.is_retired_turn(tid)
                || self.codex_turn_id.as_deref().is_some_and(|cur| cur != tid)
            {
                return;
            }
        }

        // Native mid-turn compaction announced at most once per turn.
        let is_compaction = method == "thread/compacted"
            || (method == "item/started"
                && params.pointer("/item/type").and_then(Value::as_str)
                    == Some("contextCompaction"));
        if is_compaction && self.codex_active && !self.compaction_announced {
            self.compaction_announced = true;
            actions.push(DriverAction::Emit(context_reset(
                CODEX_AGENT,
                ContextResetKind::Native,
                Some("auto".to_owned()),
                Some(self.last_context_tokens),
            )));
        }

        if method == "turn/started" {
            self.clear_writer_wait(actions);
            if let Some(tid) = params
                .pointer("/turn/id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                self.codex_turn_id = Some(tid.to_owned());
            }
            self.normalizer.snapshot_repos();
        }

        if method == "thread/tokenUsage/updated" {
            for ev in self.normalizer.tokens.apply_app_server_usage(params) {
                if let StreamEvent::Usage {
                    context_tokens: Some(ct),
                    ..
                } = ev
                {
                    self.last_context_tokens = ct;
                }
                actions.push(DriverAction::Emit(ev));
            }
            return;
        }

        if !self.codex_active && method != "thread/started" {
            return;
        }

        if method == "error" {
            let msg = params
                .pointer("/error/message")
                .or_else(|| params.get("message"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or("request failed");
            self.codex_error = msg.to_owned();
            self.codex_error_info = params.pointer("/error/codexErrorInfo").cloned();
            if params
                .get("willRetry")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                actions.push(DriverAction::Emit(notice(CODEX_AGENT, msg)));
            }
            return;
        }

        if method == "turn/completed"
            && params.pointer("/turn/status").and_then(Value::as_str) == Some("failed")
        {
            let failure = params
                .pointer("/turn/error/message")
                .and_then(Value::as_str)
                .or_else(|| params.pointer("/turn/error").and_then(Value::as_str))
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| {
                    if !self.codex_error.is_empty() {
                        self.codex_error.clone()
                    } else {
                        "turn failed".to_owned()
                    }
                });
            let info = params
                .pointer("/turn/error/codexErrorInfo")
                .cloned()
                .or_else(|| self.codex_error_info.clone());
            self.finish_codex_turn(Some(&failure), info.as_ref(), actions);
            return;
        }

        if method == "turn/completed" {
            self.clear_writer_wait(actions);
            let completed_id = turn_id
                .map(ToOwned::to_owned)
                .or_else(|| self.codex_turn_id.clone());
            self.retire_turn(completed_id.as_deref());
            self.codex_active = false;
            self.codex_accept_events = false;
            self.codex_turn_id = None;
            self.approvals.clear();
            let idle_ms = self.effective_idle_ms(self.current_turn.as_ref());
            if let Some(norm) = normalize_app_server_notification(method, params) {
                for ev in self.normalizer.dispatch(norm) {
                    actions.push(DriverAction::Emit(ev));
                }
            }
            if idle_ms > 0 {
                actions.push(DriverAction::ArmIdleWarm { idle_ms });
            }
            return;
        }

        if let Some(norm) = normalize_app_server_notification(method, params) {
            for ev in self.normalizer.dispatch(norm) {
                actions.push(DriverAction::Emit(ev));
            }
        }
    }

    fn handle_server_request(
        &mut self,
        id: JsonRpcId,
        method: &str,
        params: &Value,
        actions: &mut Vec<DriverAction>,
    ) {
        if !is_supported_app_server_request(method) {
            self.send_error(
                id,
                ERR_METHOD_NOT_FOUND,
                &format!("The AI chat panel does not provide {method}"),
                actions,
            );
            return;
        }
        if !self.codex_active {
            self.send_error(id, ERR_METHOD_NOT_FOUND, "No Codex turn is active", actions);
            return;
        }
        let turn_id = params
            .get("turnId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        let thread_id = params
            .get("threadId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());

        let wrong_thread = thread_id.is_some()
            && self.codex_thread_id.is_some()
            && thread_id != self.codex_thread_id.as_deref();
        let wrong_turn = turn_id.is_some_and(|tid| {
            self.is_retired_turn(tid) || self.codex_turn_id.as_deref().is_some_and(|cur| cur != tid)
        });
        if wrong_thread || !self.codex_accept_events || wrong_turn {
            self.send_error(
                id,
                ERR_METHOD_NOT_FOUND,
                "This Codex turn is no longer active",
                actions,
            );
            return;
        }

        let Some(norm) = normalize_app_server_request(&id, method, params) else {
            self.send_error(
                id,
                ERR_METHOD_NOT_FOUND,
                &format!("The AI chat panel does not provide {method}"),
                actions,
            );
            return;
        };

        let questions = match &norm.event {
            StreamEvent::QuestionRequired { questions, .. } => questions.clone(),
            _ => Vec::new(),
        };
        let action_id = id.to_string();
        self.approvals.insert(
            action_id,
            PendingAppServerRequest {
                rpc_id: id,
                method: method.to_owned(),
                input: params.clone(),
                questions,
            },
        );
        for ev in self.normalizer.dispatch(norm) {
            actions.push(DriverAction::Emit(ev));
        }
    }

    fn finish_codex_turn(
        &mut self,
        error: Option<&str>,
        info: Option<&Value>,
        actions: &mut Vec<DriverAction>,
    ) {
        if !self.codex_active {
            return;
        }

        self.clear_writer_wait(actions);
        let err_msg = error.filter(|s| !s.is_empty());
        let is_command = self
            .current_turn
            .as_ref()
            .and_then(|t| t.cmd.codex_command.as_deref())
            .is_some_and(|s| !s.is_empty());

        if let Some(msg) = err_msg {
            if !is_command && is_transient_codex_error(msg, info) {
                let tid = self.codex_turn_id.take();
                self.retire_turn(tid.as_deref());
                self.codex_active = false;
                self.codex_accept_events = false;
                self.approvals.clear();
                self.generation += 1;

                if let Some(mut retry_req) = self.current_turn.clone() {
                    if self.normalizer.saw_output {
                        if let Some(thread_id) = self.codex_thread_id.clone() {
                            retry_req.cmd.prompt = CODEX_CONTINUE.to_owned();
                            retry_req.cmd.attachments.clear();
                            retry_req.cmd.resume = Some(thread_id);
                        }
                    }
                    let attempt = retry_req.cmd.attempt.unwrap_or(0) as usize;
                    if attempt < BACKOFF_MS.len() {
                        let wait = BACKOFF_MS[attempt];
                        actions.push(DriverAction::Emit(notice(
                            CODEX_AGENT,
                            format!(
                                "codex upstream is unavailable. Retrying in {}s ({}/{})…",
                                wait / 1000,
                                attempt + 1,
                                BACKOFF_MS.len()
                            ),
                        )));
                        retry_req.cmd.attempt = Some((attempt + 1) as u32);
                        self.current_turn = Some(retry_req.clone());
                        self.waiting_retry = true;
                        actions.push(DriverAction::ScheduleRetry {
                            delay_ms: wait,
                            request: Box::new(retry_req),
                        });
                        return;
                    }
                }

                let detail: String = msg.trim().chars().take(400).collect();
                actions.push(DriverAction::Emit(upstream_error(CODEX_AGENT, detail)));
                let mut payload = TurnCompletePayload {
                    agent: Some(CODEX_AGENT.to_owned()),
                    ..Default::default()
                };
                self.normalizer.tokens.attach_to_turn_complete(&mut payload);
                actions.push(DriverAction::Emit(StreamEvent::TurnComplete(Box::new(
                    payload,
                ))));
                return;
            }

            if let Some(norm) =
                normalize_app_server_notification("error", &json!({ "message": msg }))
            {
                for ev in self.normalizer.dispatch(norm) {
                    actions.push(DriverAction::Emit(ev));
                }
            }
        }

        let completed_turn_id = self.codex_turn_id.take();
        self.retire_turn(completed_turn_id.as_deref());
        self.codex_active = false;
        self.codex_accept_events = false;
        self.approvals.clear();

        let idle_ms = self.effective_idle_ms(self.current_turn.as_ref());
        let mut payload = TurnCompletePayload {
            agent: Some(CODEX_AGENT.to_owned()),
            codex_turn_id: completed_turn_id,
            ..Default::default()
        };
        self.normalizer.tokens.attach_to_turn_complete(&mut payload);
        actions.push(DriverAction::Emit(StreamEvent::TurnComplete(Box::new(
            payload,
        ))));
        if idle_ms > 0 {
            actions.push(DriverAction::ArmIdleWarm { idle_ms });
        }
    }

    fn exit_message(&self, exit_code: Option<i32>) -> String {
        let base = match exit_code {
            Some(code) => format!("Codex App Server exited with code {code}"),
            None => "Codex App Server exited".to_owned(),
        };
        let joined = self
            .stderr_tail
            .iter()
            .cloned()
            .collect::<Vec<_>>()
            .join("\n");
        let crash = launch_failure(&joined);
        let detail = if !crash.is_empty() {
            crash
        } else {
            self.stderr_tail
                .iter()
                .rev()
                .find(|line| !line.to_ascii_lowercase().starts_with("warning:"))
                .cloned()
                .unwrap_or_default()
        };
        if detail.is_empty() {
            base
        } else {
            let capped: String = detail.chars().take(400).collect();
            format!("{base}: {capped}")
        }
    }

    fn cancel_internal(
        &mut self,
        interrupt: bool,
        preserve_writer_wait: bool,
    ) -> Vec<DriverAction> {
        let mut actions = Vec::new();
        if !preserve_writer_wait {
            self.clear_writer_wait(&mut actions);
        }
        self.waiting_barrier_turn = None;
        self.waiting_init_turn = None;
        self.status_collector = None;

        if self.codex_active {
            let thread_id = self.codex_thread_id.clone();
            let turn_id = self.codex_turn_id.take();
            self.retire_turn(turn_id.as_deref());
            self.codex_active = false;
            self.codex_accept_events = false;
            self.generation += 1;
            self.approvals.clear();
            self.waiting_retry = false;

            if let (Some(tid), Some(turn)) = (thread_id, turn_id) {
                if self.server_state == ServerState::Ready {
                    if let Ok(req_id) = self.send_request(
                        "turn/interrupt",
                        json!({ "threadId": tid, "turnId": turn }),
                        InFlightRequest::TurnInterrupt,
                        &mut actions,
                    ) {
                        self.interrupting_req_id = Some(req_id.to_string());
                    }
                }
            }
            if interrupt {
                actions.push(DriverAction::Emit(turn_complete_interrupted(
                    CODEX_AGENT,
                    None,
                )));
            }
            return actions;
        }

        if self.waiting_retry {
            self.waiting_retry = false;
            self.generation += 1;
            self.approvals.clear();
            if interrupt {
                actions.push(DriverAction::Emit(turn_complete_interrupted(
                    CODEX_AGENT,
                    None,
                )));
            }
        }
        actions
    }
}

impl ProviderDriver for CodexAppServerDriver {
    fn id(&self) -> &str {
        CODEX_AGENT
    }

    fn is_active(&self) -> bool {
        self.codex_active || self.waiting_retry
    }

    fn start_turn(&mut self, req: &DriverTurnRequest) -> Result<Vec<DriverAction>, DriverError> {
        let same_retry = self.waiting_retry && self.current_turn.as_ref() == Some(req);
        let mut actions = self.cancel_internal(false, same_retry);
        self.generation += 1;
        let generation = self.generation;
        self.reset_codex_turn(req);

        if self.interrupting_req_id.is_some() {
            self.waiting_barrier_turn = Some((generation, req.clone()));
            return Ok(actions);
        }

        self.proceed_after_barrier(generation, req.clone(), &mut actions);
        Ok(actions)
    }

    fn feed_stdout(&mut self, line: &str) -> Vec<DriverAction> {
        if line.trim().is_empty() {
            return Vec::new();
        }
        let mut actions = Vec::new();
        match self.peer.feed_line(line) {
            Ok(rpc) => self.handle_incoming_rpc(rpc, &mut actions),
            Err(_) => {
                actions.push(DriverAction::Emit(diagnostic(CODEX_AGENT, line, "")));
            }
        }
        actions
    }

    fn feed_stderr(&mut self, line: &str) -> Vec<DriverAction> {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        self.stderr_tail.push_back(trimmed.to_owned());
        while self.stderr_tail.len() > 40 {
            self.stderr_tail.pop_front();
        }
        vec![DriverAction::Emit(diagnostic(CODEX_AGENT, line, ""))]
    }

    fn feed_jsonrpc(&mut self, msg: JsonRpcMessage) -> Vec<DriverAction> {
        let mut actions = Vec::new();
        let rpc = self.peer.classify(msg);
        self.handle_incoming_rpc(rpc, &mut actions);
        actions
    }

    fn respond_approval(
        &mut self,
        cmd: &RespondApprovalCommand,
    ) -> Result<Vec<DriverAction>, DriverError> {
        cmd.validate()
            .map_err(|msg| DriverError::InvalidState(msg.to_owned()))?;
        let Some(pending) = self.approvals.remove(&cmd.action_id) else {
            return Err(DriverError::InvalidState(format!(
                "no pending approval for actionId {}",
                cmd.action_id
            )));
        };
        let approved = cmd.is_approved();
        let always = cmd.is_always();
        let result = match pending.method.as_str() {
            "mcpServer/elicitation/request" => {
                json!({ "action": if approved { "accept" } else { "decline" } })
            }
            "item/permissions/requestApproval" => {
                let perms = if approved {
                    pending
                        .input
                        .get("permissions")
                        .cloned()
                        .unwrap_or_else(|| json!({}))
                } else {
                    json!({})
                };
                json!({
                    "permissions": perms,
                    "scope": if always { "session" } else { "turn" }
                })
            }
            "execCommandApproval" | "applyPatchApproval" => {
                if approved {
                    json!({ "decision": if always { "approved_for_session" } else { "approved" } })
                } else {
                    json!({
                        "decision": {
                            "denied": {
                                "rejection": "The user declined this action in the chat window."
                            }
                        }
                    })
                }
            }
            _ => {
                let decision = if approved {
                    if always {
                        "acceptForSession"
                    } else {
                        "accept"
                    }
                } else {
                    "decline"
                };
                json!({ "decision": decision })
            }
        };

        let mut actions = Vec::new();
        self.send_response(pending.rpc_id, result, &mut actions);
        Ok(actions)
    }

    fn respond_question(
        &mut self,
        action_id: &str,
        answers: &BTreeMap<String, AnswerValue>,
    ) -> Result<Vec<DriverAction>, DriverError> {
        let Some(pending) = self.approvals.remove(action_id) else {
            return Err(DriverError::InvalidState(format!(
                "no pending question for actionId {action_id}"
            )));
        };
        let mut by_id = serde_json::Map::new();
        for question in &pending.questions {
            let q_id = question.id.as_deref().unwrap_or("");
            let value = answers
                .get(&question.question)
                .or_else(|| answers.get(q_id));
            let list: Vec<String> = value.map(AnswerValue::as_list).unwrap_or_default();
            by_id.insert(q_id.to_owned(), json!({ "answers": list }));
        }
        let mut actions = Vec::new();
        self.send_response(pending.rpc_id, json!({ "answers": by_id }), &mut actions);
        Ok(actions)
    }

    fn steer_turn(
        &mut self,
        prompt: &str,
        attachments: &[String],
        mode: clanker_protocol::SteerMode,
    ) -> Result<Vec<DriverAction>, DriverError> {
        if mode == clanker_protocol::SteerMode::SideQuestion {
            return Err(DriverError::UnsupportedOperation(
                "Codex app-server does not support out-of-band side questions",
            ));
        }
        let trimmed = prompt.trim();
        if trimmed.is_empty() && attachments.is_empty() {
            return Err(DriverError::InvalidState("empty steer prompt".to_owned()));
        }
        if !self.codex_active || self.server_state != ServerState::Ready {
            return Err(DriverError::InvalidState(
                "no active Codex turn to steer".to_owned(),
            ));
        }
        let Some(thread_id) = self.codex_thread_id.clone() else {
            return Err(DriverError::InvalidState(
                "Codex thread is not ready yet".to_owned(),
            ));
        };
        let Some(expected_turn_id) = self.codex_turn_id.clone() else {
            return Err(DriverError::InvalidState(
                "Codex turn ID is not ready yet".to_owned(),
            ));
        };
        let mut actions = Vec::new();
        let params = json!({
            "threadId": thread_id,
            "expectedTurnId": expected_turn_id,
            "input": codex_attachment_input(trimmed, attachments),
        });
        let generation = self.generation;
        self.send_request(
            "turn/steer",
            params,
            InFlightRequest::TurnSteer { generation },
            &mut actions,
        )?;
        Ok(actions)
    }

    fn cancel(&mut self, interrupt: bool) -> Vec<DriverAction> {
        let arm_idle = self.is_active() && self.server_state != ServerState::Disconnected;
        let mut actions = self.cancel_internal(interrupt, false);
        if arm_idle {
            let idle_ms = self.effective_idle_ms(self.current_turn.as_ref());
            if idle_ms > 0 {
                actions.push(DriverAction::ArmIdleWarm { idle_ms });
            }
        }
        actions
    }

    fn finish(&mut self, status: DriverFinish) -> Vec<DriverAction> {
        let msg = self.exit_message(status.exit_code);
        let was_active = self.codex_active;
        self.reset_server_connection();
        let mut actions = Vec::new();
        if was_active {
            self.finish_codex_turn(Some(&msg), None, &mut actions);
        }
        actions
    }
}

/// Returns true if a notification or request's `method` indicates `codex app-server` protocol traffic.
pub fn is_app_server_line(line: &str) -> bool {
    serde_json::from_str::<Value>(line)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .is_some_and(|obj| {
            !field_str(Some(&Value::Object(obj.clone())), "method").is_empty()
                || obj.contains_key("id")
        })
}

#[cfg(test)]
mod tests;
