//! Native ACP v1 (Agent Client Protocol) JSON-RPC 2.0 `ProviderDriver`.
//!
//! Maps ACP v1 stdio JSON-RPC messages onto the frozen Clanker Core v1 `StreamEvent` schema
//! (`core/protocol/ACP-MAPPING.md`), enabling `clanker-core`, `clankerd`, and standalone
//! desktop/IDE clients to drive any ACP v1 coding agent natively without Node.

use std::collections::{BTreeMap, HashSet};

use clanker_protocol::events::{
    ApprovalRequiredPayload, ToolEndPayload, ToolProgressPayload, ToolStartPayload,
    TurnCompletePayload,
};
use clanker_protocol::{
    AcpClientCapabilities, ApprovalOption, ApprovalOptionKind, AvailableCommand, CapabilityRequest,
    CommandInput, JsonRpcError, JsonRpcId, JsonRpcMessage, ModeInfo, PlanEntry, PlanPriority,
    PlanStatus, ResolvedApproval, RespondApprovalCommand, StopReason, StreamEvent,
    ToolContentBlock, ToolInnerContent, ToolKind, ToolLocation, ToolStatus, ERR_INTERNAL_ERROR,
    ERR_INVALID_PARAMS, ERR_METHOD_NOT_FOUND,
};
use serde_json::{json, Value};

use crate::common::driver::{
    DriverAction, DriverError, DriverFinish, DriverTurnRequest, ProviderDriver, SpawnSpec,
};
use crate::common::events;

const ACP_PROTOCOL_VERSION: u64 = 1;
const ACP_WARM_IDLE_MS: u64 = 120_000;

#[derive(Debug, Clone)]
struct PendingTurn {
    prompt: String,
    cwd: String,
    resume: Option<String>,
    attachments: Vec<String>,
    pending_mode: Option<String>,
    pending_model: Option<String>,
    plan_mode: bool,
}

#[derive(Debug, Clone)]
struct PendingApproval {
    rpc_id: JsonRpcId,
    options: Vec<ApprovalOption>,
}

#[derive(Debug, Clone)]
struct PendingCapability {
    rpc_id: JsonRpcId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingRpcKind {
    Initialize,
    SessionNew,
    SessionLoad,
    SetMode,
    SetModel,
    SessionPrompt,
}

/// Native Rust ACP v1 stdio JSON-RPC 2.0 driver.
pub struct AcpDriver {
    agent_id: String,
    host_capabilities: AcpClientCapabilities,
    spawned: bool,
    initialized: bool,
    can_load_session: bool,
    session_id: Option<String>,
    current_mode_id: Option<String>,
    current_model_id: Option<String>,
    available_modes: Vec<ModeInfo>,
    in_flight_mode: Option<String>,
    in_flight_model: Option<String>,
    active: bool,
    next_id: i64,
    next_cap_seq: u64,
    pending_turn: Option<PendingTurn>,
    pending_rpcs: BTreeMap<String, PendingRpcKind>,
    pending_approvals: BTreeMap<String, PendingApproval>,
    pending_capabilities: BTreeMap<String, PendingCapability>,
    subagent_ids: HashSet<String>,
    started_subagent_ids: HashSet<String>,
}

impl AcpDriver {
    pub fn new(agent_id: impl Into<String>) -> Self {
        Self::with_host_capabilities(agent_id, AcpClientCapabilities::all_enabled())
    }

    pub fn with_host_capabilities(
        agent_id: impl Into<String>,
        host_capabilities: AcpClientCapabilities,
    ) -> Self {
        Self {
            agent_id: agent_id.into(),
            host_capabilities,
            spawned: false,
            initialized: false,
            can_load_session: false,
            session_id: None,
            current_mode_id: None,
            current_model_id: None,
            available_modes: Vec::new(),
            in_flight_mode: None,
            in_flight_model: None,
            active: false,
            next_id: 1,
            next_cap_seq: 0,
            pending_turn: None,
            pending_rpcs: BTreeMap::new(),
            pending_approvals: BTreeMap::new(),
            pending_capabilities: BTreeMap::new(),
            subagent_ids: HashSet::new(),
            started_subagent_ids: HashSet::new(),
        }
    }

    fn alloc_id(&mut self) -> JsonRpcId {
        let id = self.next_id;
        self.next_id += 1;
        JsonRpcId::Number(id)
    }

    fn rpc_key(id: &JsonRpcId) -> String {
        match id {
            JsonRpcId::Number(n) => format!("i:{n}"),
            JsonRpcId::String(s) => format!("s:{s}"),
        }
    }

    fn send_request(&mut self, method: &str, params: Value, kind: PendingRpcKind) -> DriverAction {
        let id = self.alloc_id();
        self.pending_rpcs.insert(Self::rpc_key(&id), kind);
        DriverAction::SendJsonRpc(JsonRpcMessage::Request {
            id,
            method: method.to_owned(),
            params: Some(params),
        })
    }

    fn start_or_load_session(&mut self, turn: &PendingTurn) -> DriverAction {
        if let Some(resume_id) = turn.resume.as_deref().filter(|s| !s.trim().is_empty()) {
            if self.can_load_session {
                return self.send_request(
                    "session/load",
                    json!({
                        "sessionId": resume_id,
                        "cwd": turn.cwd,
                        "mcpServers": [],
                    }),
                    PendingRpcKind::SessionLoad,
                );
            }
        }
        self.send_request(
            "session/new",
            json!({
                "cwd": turn.cwd,
                "mcpServers": [],
            }),
            PendingRpcKind::SessionNew,
        )
    }

    fn send_prompt(&mut self, session_id: &str, turn: &PendingTurn) -> DriverAction {
        let mut blocks = Vec::new();
        if !turn.prompt.is_empty() {
            blocks.push(json!({ "type": "text", "text": turn.prompt }));
        }
        for att in &turn.attachments {
            let trimmed = att.trim();
            if trimmed.is_empty() {
                continue;
            }
            let uri = if trimmed.starts_with("file://") {
                trimmed.to_owned()
            } else {
                format!("file://{}", trimmed.replace('\\', "/"))
            };
            blocks.push(json!({
                "type": "resource_link",
                "uri": uri,
                "name": trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed),
            }));
        }
        if blocks.is_empty() {
            blocks.push(json!({ "type": "text", "text": "" }));
        }
        self.send_request(
            "session/prompt",
            json!({
                "sessionId": session_id,
                "prompt": blocks,
            }),
            PendingRpcKind::SessionPrompt,
        )
    }

    fn resolve_plan_mode(&self) -> Option<String> {
        if self.available_modes.is_empty() {
            return Some("plan".to_owned());
        }
        if let Some(m) = self.available_modes.iter().find(|m| m.id == "plan") {
            return Some(m.id.clone());
        }
        self.available_modes
            .iter()
            .find(|m| m.id.to_ascii_lowercase().contains("plan"))
            .map(|m| m.id.clone())
    }

    fn advance_post_session(&mut self, session_id: &str) -> Vec<DriverAction> {
        let Some(mut turn) = self.pending_turn.clone() else {
            return Vec::new();
        };

        if let Some(mode_id) = turn.pending_mode.take() {
            self.pending_turn = Some(turn.clone());
            if self.current_mode_id.as_deref() != Some(mode_id.as_str()) {
                self.in_flight_mode = Some(mode_id.clone());
                return vec![self.send_request(
                    "session/set_mode",
                    json!({
                        "sessionId": session_id,
                        "modeId": mode_id,
                    }),
                    PendingRpcKind::SetMode,
                )];
            }
        }

        if let Some(model_id) = turn.pending_model.take() {
            self.pending_turn = Some(turn.clone());
            if self.current_model_id.as_deref() != Some(model_id.as_str()) {
                self.in_flight_model = Some(model_id.clone());
                return vec![self.send_request(
                    "session/set_model",
                    json!({
                        "sessionId": session_id,
                        "modelId": model_id,
                    }),
                    PendingRpcKind::SetModel,
                )];
            }
        }

        self.pending_turn = Some(turn.clone());
        vec![self.send_prompt(session_id, &turn)]
    }

    fn handle_session_update(&mut self, params: &Value) -> Vec<DriverAction> {
        let Some(update) = params.get("update").and_then(Value::as_object) else {
            return Vec::new();
        };
        let Some(kind) = update.get("sessionUpdate").and_then(Value::as_str) else {
            return Vec::new();
        };
        let agent = self.agent_id.clone();

        // ACP v2 / nested child routing: route updates tagged with parentToolCallId to their subagent card.
        if let Some(parent_id) = extract_parent_tool_call_id(params, update) {
            if self.started_subagent_ids.contains(&parent_id)
                && matches!(
                    kind,
                    "agent_message_chunk"
                        | "agent_thought_chunk"
                        | "tool_call"
                        | "tool_call_update"
                )
            {
                let inner_events = map_standard_session_update(&agent, kind, update);
                return inner_events
                    .into_iter()
                    .filter_map(|ev| serde_json::to_value(&ev).ok())
                    .map(|event_val| {
                        DriverAction::Emit(StreamEvent::SubagentEvent {
                            id: parent_id.clone(),
                            event: event_val,
                            model: None,
                            agent: Some(agent.clone()),
                            extra: BTreeMap::new(),
                        })
                    })
                    .collect();
            }
        }

        // ACP v2 native subagent_update upsert.
        if kind == "subagent_update" {
            return self.handle_subagent_update(update);
        }

        // ACP v1 delegated subagent tool_call / tool_call_update interception.
        if kind == "tool_call" && is_acp_subagent_tool(update) {
            let tool_id = str_field(update, "toolCallId").unwrap_or_default();
            if !tool_id.is_empty() {
                let status = parse_tool_status(str_field(update, "status").as_deref());
                let content = parse_tool_content(update.get("content"));
                let output = extract_tool_output(content.as_deref(), update.get("rawOutput"));
                let (description, subagent_type, prompt, background, model) =
                    extract_acp_subagent_start_fields(update);
                let terminal = matches!(status, Some(ToolStatus::Completed | ToolStatus::Failed));
                self.started_subagent_ids.insert(tool_id.clone());
                if !terminal {
                    self.subagent_ids.insert(tool_id.clone());
                } else {
                    self.subagent_ids.remove(&tool_id);
                }
                let mut actions = vec![DriverAction::Emit(StreamEvent::SubagentStart {
                    id: tool_id.clone(),
                    description,
                    subagent_type,
                    prompt,
                    background,
                    model: model.clone(),
                    agent: Some(agent.clone()),
                    extra: BTreeMap::new(),
                })];
                if terminal {
                    actions.push(DriverAction::Emit(StreamEvent::SubagentEnd {
                        id: tool_id,
                        output,
                        error: Some(status == Some(ToolStatus::Failed)),
                        launched: Some(false),
                        model,
                        agent: Some(agent),
                        extra: BTreeMap::new(),
                    }));
                }
                return actions;
            }
        }

        if kind == "tool_call_update" {
            let tool_id = str_field(update, "toolCallId").unwrap_or_default();
            let tracked = !tool_id.is_empty()
                && (self.subagent_ids.contains(&tool_id)
                    || self.started_subagent_ids.contains(&tool_id));
            if !tool_id.is_empty() && (tracked || is_acp_subagent_tool(update)) {
                let status = parse_tool_status(str_field(update, "status").as_deref());
                let title = str_field(update, "title");
                let content = parse_tool_content(update.get("content"));
                let output = extract_tool_output(content.as_deref(), update.get("rawOutput"));
                let mut actions = Vec::new();
                if self.started_subagent_ids.insert(tool_id.clone()) {
                    self.subagent_ids.insert(tool_id.clone());
                    let (description, subagent_type, prompt, background, model) =
                        extract_acp_subagent_start_fields(update);
                    actions.push(DriverAction::Emit(StreamEvent::SubagentStart {
                        id: tool_id.clone(),
                        description,
                        subagent_type,
                        prompt,
                        background,
                        model,
                        agent: Some(agent.clone()),
                        extra: BTreeMap::new(),
                    }));
                }
                if matches!(status, Some(ToolStatus::Completed | ToolStatus::Failed)) {
                    self.subagent_ids.remove(&tool_id);
                    actions.push(DriverAction::Emit(StreamEvent::SubagentEnd {
                        id: tool_id,
                        output,
                        error: Some(status == Some(ToolStatus::Failed)),
                        launched: Some(false),
                        model: None,
                        agent: Some(agent),
                        extra: BTreeMap::new(),
                    }));
                } else if let Some(text) = output {
                    actions.push(DriverAction::Emit(StreamEvent::SubagentEvent {
                        id: tool_id,
                        event: json!({ "type": "delta", "text": text }),
                        model: None,
                        agent: Some(agent),
                        extra: BTreeMap::new(),
                    }));
                } else if let Some(t) = title {
                    actions.push(DriverAction::Emit(StreamEvent::SubagentEvent {
                        id: tool_id,
                        event: json!({ "type": "notice", "text": t }),
                        model: None,
                        agent: Some(agent),
                        extra: BTreeMap::new(),
                    }));
                }
                return actions;
            }
        }

        if kind == "current_mode_update" {
            if let Some(mode_id) = str_field(update, "currentModeId") {
                self.current_mode_id = Some(mode_id.clone());
                return vec![DriverAction::Emit(events::mode_change(
                    &agent, mode_id, None,
                ))];
            }
            return Vec::new();
        }

        map_standard_session_update(&agent, kind, update)
            .into_iter()
            .map(DriverAction::Emit)
            .collect()
    }

    fn handle_subagent_update(
        &mut self,
        update: &serde_json::Map<String, Value>,
    ) -> Vec<DriverAction> {
        let Some(id) = first_str_field(
            update,
            &[
                "subagentId",
                "subagent_id",
                "sessionId",
                "session_id",
                "toolCallId",
                "id",
            ],
        ) else {
            return Vec::new();
        };
        let agent = self.agent_id.clone();
        let description = first_str_field(update, &["title", "description", "role", "name"]);
        let subagent_type = first_str_field(
            update,
            &["subagentType", "subagent_type", "agentType", "role"],
        )
        .or_else(|| Some("subagent".to_owned()));
        let prompt = first_str_field(update, &["prompt", "task", "instructions"]);
        let model = str_field(update, "model");
        let raw_status = str_field(update, "status").unwrap_or_default();
        let status_norm: String = raw_status
            .to_ascii_lowercase()
            .chars()
            .filter(|c| *c != '_' && *c != '-')
            .collect();
        let content_blocks = parse_tool_content(update.get("content"));
        let output = extract_tool_output(
            content_blocks.as_deref(),
            update.get("output").or_else(|| update.get("rawOutput")),
        )
        .or_else(|| {
            let chunk = extract_chunk_text(update.get("content"));
            (!chunk.is_empty()).then_some(chunk)
        })
        .or_else(|| first_str_field(update, &["text", "summary"]));

        let mut actions = Vec::new();
        let was_started = self.started_subagent_ids.contains(&id);
        if !was_started {
            self.started_subagent_ids.insert(id.clone());
            self.subagent_ids.insert(id.clone());
            actions.push(DriverAction::Emit(StreamEvent::SubagentStart {
                id: id.clone(),
                description: description.clone(),
                subagent_type,
                prompt,
                background: None,
                model: model.clone(),
                agent: Some(agent.clone()),
                extra: BTreeMap::new(),
            }));
        }

        match status_norm.as_str() {
            "completed" | "done" | "succeeded" => {
                self.subagent_ids.remove(&id);
                actions.push(DriverAction::Emit(StreamEvent::SubagentEnd {
                    id: id.clone(),
                    output: output.clone(),
                    error: Some(false),
                    launched: Some(false),
                    model,
                    agent: Some(agent.clone()),
                    extra: BTreeMap::new(),
                }));
                actions.push(DriverAction::Emit(StreamEvent::SubagentStatus {
                    id,
                    status: "completed".to_owned(),
                    summary: output,
                    agent: Some(agent),
                    extra: BTreeMap::new(),
                }));
            }
            "failed" | "error" | "errored" => {
                self.subagent_ids.remove(&id);
                actions.push(DriverAction::Emit(StreamEvent::SubagentEnd {
                    id: id.clone(),
                    output: output.clone(),
                    error: Some(true),
                    launched: Some(false),
                    model,
                    agent: Some(agent.clone()),
                    extra: BTreeMap::new(),
                }));
                actions.push(DriverAction::Emit(StreamEvent::SubagentStatus {
                    id,
                    status: "failed".to_owned(),
                    summary: output,
                    agent: Some(agent),
                    extra: BTreeMap::new(),
                }));
            }
            "cancelled" | "canceled" | "stopped" | "closed" => {
                self.subagent_ids.remove(&id);
                actions.push(DriverAction::Emit(StreamEvent::SubagentStatus {
                    id,
                    status: "stopped".to_owned(),
                    summary: output,
                    agent: Some(agent),
                    extra: BTreeMap::new(),
                }));
            }
            _ => {
                if let Some(text) = output {
                    actions.push(DriverAction::Emit(StreamEvent::SubagentEvent {
                        id: id.clone(),
                        event: json!({ "type": "delta", "text": text }),
                        model,
                        agent: Some(agent.clone()),
                        extra: BTreeMap::new(),
                    }));
                } else if was_started {
                    if let Some(desc) = description {
                        actions.push(DriverAction::Emit(StreamEvent::SubagentEvent {
                            id: id.clone(),
                            event: json!({ "type": "notice", "text": desc }),
                            model,
                            agent: Some(agent.clone()),
                            extra: BTreeMap::new(),
                        }));
                    } else if !raw_status.is_empty() {
                        actions.push(DriverAction::Emit(StreamEvent::SubagentStatus {
                            id,
                            status: raw_status.to_ascii_lowercase(),
                            summary: None,
                            agent: Some(agent),
                            extra: BTreeMap::new(),
                        }));
                    }
                }
            }
        }
        actions
    }

    fn handle_permission_request(
        &mut self,
        rpc_id: JsonRpcId,
        params: &Value,
    ) -> Vec<DriverAction> {
        let action_id = match &rpc_id {
            JsonRpcId::Number(n) => n.to_string(),
            JsonRpcId::String(s) => s.clone(),
        };
        let tool_call = params.get("toolCall").and_then(Value::as_object);
        let tool_id = tool_call.and_then(|tc| str_field(tc, "toolCallId"));
        let title = tool_call.and_then(|tc| str_field(tc, "title"));
        let kind = parse_tool_kind(tool_call.and_then(|tc| str_field(tc, "kind")).as_deref());
        let locations = parse_locations(tool_call.and_then(|tc| tc.get("locations")));
        let file = locations
            .as_ref()
            .and_then(|l| l.first())
            .map(|l| l.path.clone());
        let options = parse_approval_options(params.get("options"));
        let can_always = options
            .iter()
            .any(|opt| opt.kind == ApprovalOptionKind::AllowAlways);

        self.pending_approvals.insert(
            action_id.clone(),
            PendingApproval {
                rpc_id,
                options: options.clone(),
            },
        );

        vec![DriverAction::Emit(events::approval_required(
            ApprovalRequiredPayload {
                action_id,
                tool: tool_kind_name(kind).or_else(|| title.clone()),
                tool_id,
                description: title,
                file,
                kind,
                locations,
                options: if options.is_empty() {
                    None
                } else {
                    Some(options)
                },
                can_always_allow: Some(can_always),
                agent: Some(self.agent_id.clone()),
                ..Default::default()
            },
        ))]
    }
}

impl Default for AcpDriver {
    fn default() -> Self {
        Self::new("acp")
    }
}

impl ProviderDriver for AcpDriver {
    fn id(&self) -> &str {
        &self.agent_id
    }

    fn is_active(&self) -> bool {
        self.active
    }

    fn start_turn(&mut self, req: &DriverTurnRequest) -> Result<Vec<DriverAction>, DriverError> {
        let command = req
            .cmd
            .acp_command
            .as_deref()
            .or(req.cmd.binary_path.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                DriverError::InvalidState(
                    "ACP turn requires acpCommand or binaryPath to spawn the agent".to_owned(),
                )
            })?
            .to_owned();

        let plan_mode = req.cmd.plan_mode.unwrap_or(false);
        let pending_model = req
            .cmd
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != self.agent_id)
            .map(ToOwned::to_owned);
        let pending_mode = if plan_mode {
            self.resolve_plan_mode()
        } else {
            None
        };

        let turn = PendingTurn {
            prompt: req.cmd.prompt.clone(),
            cwd: req.cmd.cwd.clone(),
            resume: req.cmd.resume.clone(),
            attachments: req.cmd.attachments.clone(),
            pending_mode,
            pending_model,
            plan_mode,
        };
        self.active = true;
        self.pending_turn = Some(turn.clone());

        let mut actions = Vec::new();
        if !self.spawned {
            if let Some(caps) = req.cmd.acp_client_capabilities {
                self.host_capabilities = caps;
            }
            self.spawned = true;
            actions.push(DriverAction::Spawn(SpawnSpec {
                command,
                args: req.cmd.acp_command_args.clone(),
                input: String::new(),
                keep_stdin_open: true,
                cwd: req.cmd.cwd.clone(),
                env: req.cmd.env.clone(),
            }));
            actions.push(self.send_request(
                "initialize",
                json!({
                    "protocolVersion": ACP_PROTOCOL_VERSION,
                    "clientCapabilities": {
                        "fs": {
                            "readTextFile": self.host_capabilities.fs.read_text_file,
                            "writeTextFile": self.host_capabilities.fs.write_text_file,
                        },
                        "terminal": self.host_capabilities.terminal,
                    },
                    "clientInfo": {
                        "name": "clanker-controller",
                        "title": "Clanker Controller",
                        "version": env!("CARGO_PKG_VERSION"),
                    },
                }),
                PendingRpcKind::Initialize,
            ));
            return Ok(actions);
        }

        if self.initialized {
            if let Some(sid) = self.session_id.clone() {
                if turn.resume.is_none() || turn.resume.as_deref() == Some(sid.as_str()) {
                    actions.extend(self.advance_post_session(&sid));
                    return Ok(actions);
                }
            }
            actions.push(self.start_or_load_session(&turn));
        }

        Ok(actions)
    }

    fn feed_stdout(&mut self, line: &str) -> Vec<DriverAction> {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        match JsonRpcMessage::parse_line(trimmed) {
            Ok(msg) => self.feed_jsonrpc(msg),
            Err(_) => Vec::new(),
        }
    }

    fn feed_stderr(&mut self, _line: &str) -> Vec<DriverAction> {
        Vec::new()
    }

    fn feed_jsonrpc(&mut self, msg: JsonRpcMessage) -> Vec<DriverAction> {
        match msg {
            JsonRpcMessage::Notification { method, params } => {
                if method == "session/update" {
                    return self.handle_session_update(&params.unwrap_or(Value::Null));
                }
                Vec::new()
            }
            JsonRpcMessage::Request { id, method, params } => {
                if method == "session/request_permission" {
                    return self.handle_permission_request(id, &params.unwrap_or(Value::Null));
                }
                if CapabilityRequest::is_acp_capability(&method)
                    && self.host_capabilities.supports(&method)
                {
                    self.next_cap_seq += 1;
                    let cap_id = format!("acp-cap-{}", self.next_cap_seq);
                    self.pending_capabilities
                        .insert(cap_id.clone(), PendingCapability { rpc_id: id });
                    return vec![DriverAction::RequestCapability {
                        id: cap_id,
                        method,
                        params: params.unwrap_or_else(|| json!({})),
                    }];
                }
                vec![DriverAction::SendJsonRpc(JsonRpcMessage::ErrorResponse {
                    id,
                    error: JsonRpcError {
                        code: ERR_METHOD_NOT_FOUND,
                        message: format!("Host capability not enabled: {method}"),
                        data: None,
                    },
                })]
            }
            JsonRpcMessage::Response { id, result } => {
                let Some(kind) = self.pending_rpcs.remove(&Self::rpc_key(&id)) else {
                    return Vec::new();
                };
                match kind {
                    PendingRpcKind::Initialize => {
                        self.initialized = true;
                        self.can_load_session = result
                            .pointer("/agentCapabilities/loadSession")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        if let Some(turn) = self.pending_turn.clone() {
                            return vec![self.start_or_load_session(&turn)];
                        }
                        Vec::new()
                    }
                    PendingRpcKind::SessionNew | PendingRpcKind::SessionLoad => {
                        let sid = result
                            .get("sessionId")
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned)
                            .or_else(|| self.pending_turn.as_ref().and_then(|t| t.resume.clone()))
                            .unwrap_or_else(|| "acp-session".to_owned());
                        self.session_id = Some(sid.clone());
                        let mut out =
                            vec![DriverAction::Emit(events::session(&self.agent_id, &sid))];
                        if let Some(modes_obj) = result.get("modes").and_then(Value::as_object) {
                            let available = parse_modes(modes_obj.get("availableModes"));
                            if let Some(list) = available.as_ref() {
                                self.available_modes = list.clone();
                            }
                            if let Some(mode_id) = str_field(modes_obj, "currentModeId") {
                                self.current_mode_id = Some(mode_id.clone());
                                out.push(DriverAction::Emit(events::mode_change(
                                    &self.agent_id,
                                    mode_id,
                                    available,
                                )));
                            }
                        }
                        if let Some(models_obj) = result.get("models").and_then(Value::as_object) {
                            if let Some(model_id) = str_field(models_obj, "currentModelId") {
                                self.current_model_id = Some(model_id);
                            }
                        }
                        let resolved_plan = self.resolve_plan_mode();
                        if let Some(turn) = self.pending_turn.as_mut() {
                            if turn.plan_mode {
                                turn.pending_mode = resolved_plan;
                            }
                        }
                        out.extend(self.advance_post_session(&sid));
                        out
                    }
                    PendingRpcKind::SetMode => {
                        let mut out = Vec::new();
                        if let Some(mode_id) = self.in_flight_mode.take() {
                            let changed = self.current_mode_id.as_deref() != Some(mode_id.as_str());
                            self.current_mode_id = Some(mode_id.clone());
                            if changed {
                                let avail = if self.available_modes.is_empty() {
                                    None
                                } else {
                                    Some(self.available_modes.clone())
                                };
                                out.push(DriverAction::Emit(events::mode_change(
                                    &self.agent_id,
                                    mode_id,
                                    avail,
                                )));
                            }
                        }
                        if let Some(sid) = self.session_id.clone() {
                            out.extend(self.advance_post_session(&sid));
                        }
                        out
                    }
                    PendingRpcKind::SetModel => {
                        if let Some(model_id) = self.in_flight_model.take() {
                            self.current_model_id = Some(model_id);
                        }
                        if let Some(sid) = self.session_id.clone() {
                            self.advance_post_session(&sid)
                        } else {
                            Vec::new()
                        }
                    }
                    PendingRpcKind::SessionPrompt => {
                        self.active = false;
                        self.pending_turn = None;
                        self.pending_approvals.clear();
                        let stop_reason =
                            parse_stop_reason(result.get("stopReason").and_then(Value::as_str));
                        let interrupted = stop_reason == Some(StopReason::Cancelled);
                        vec![
                            DriverAction::Emit(StreamEvent::TurnComplete(Box::new(
                                TurnCompletePayload {
                                    agent: Some(self.agent_id.clone()),
                                    stop_reason,
                                    interrupted: if interrupted { Some(true) } else { None },
                                    ..Default::default()
                                },
                            ))),
                            DriverAction::ArmIdleWarm {
                                idle_ms: ACP_WARM_IDLE_MS,
                            },
                        ]
                    }
                }
            }
            JsonRpcMessage::ErrorResponse { id, error } => {
                let Some(kind) = self.pending_rpcs.remove(&Self::rpc_key(&id)) else {
                    return Vec::new();
                };
                if kind == PendingRpcKind::SessionLoad {
                    // Fall back to fresh session/new if resume failed.
                    if let Some(mut turn) = self.pending_turn.clone() {
                        turn.resume = None;
                        self.pending_turn = Some(turn.clone());
                        return vec![self.start_or_load_session(&turn)];
                    }
                }
                if matches!(kind, PendingRpcKind::SetMode | PendingRpcKind::SetModel)
                    && error.code == ERR_METHOD_NOT_FOUND
                {
                    let label = if kind == PendingRpcKind::SetMode {
                        self.in_flight_mode = None;
                        "session/set_mode"
                    } else {
                        self.in_flight_model = None;
                        "session/set_model"
                    };
                    let mut out = vec![DriverAction::Emit(events::diagnostic(
                        &self.agent_id,
                        format!("ACP agent does not implement {label} (ignored)"),
                        "",
                    ))];
                    if let Some(sid) = self.session_id.clone() {
                        out.extend(self.advance_post_session(&sid));
                    }
                    return out;
                }
                self.active = false;
                self.pending_turn = None;
                self.in_flight_mode = None;
                self.in_flight_model = None;
                self.pending_approvals.clear();
                vec![
                    DriverAction::Emit(StreamEvent::Error {
                        code: None,
                        message: error.message,
                        fatal: Some(true),
                        agent: Some(self.agent_id.clone()),
                        extra: BTreeMap::new(),
                    }),
                    DriverAction::Emit(events::turn_complete(&self.agent_id)),
                ]
            }
        }
    }

    fn feed_capability_response(
        &mut self,
        id: &str,
        ok: bool,
        payload: Value,
    ) -> Vec<DriverAction> {
        let Some(pending) = self.pending_capabilities.remove(id) else {
            return Vec::new();
        };
        if ok {
            return vec![DriverAction::SendJsonRpc(JsonRpcMessage::Response {
                id: pending.rpc_id,
                result: payload,
            })];
        }
        let message = payload
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("Host capability failed")
            .to_owned();
        let code = resolve_capability_error_code(&payload);
        let data = extract_capability_error_data(&payload);
        vec![DriverAction::SendJsonRpc(JsonRpcMessage::ErrorResponse {
            id: pending.rpc_id,
            error: JsonRpcError {
                code,
                message,
                data,
            },
        })]
    }

    fn respond_approval(
        &mut self,
        cmd: &RespondApprovalCommand,
    ) -> Result<Vec<DriverAction>, DriverError> {
        let pending = self
            .pending_approvals
            .remove(&cmd.action_id)
            .ok_or_else(|| {
                DriverError::InvalidState(format!(
                    "no pending ACP approval for action_id {}",
                    cmd.action_id
                ))
            })?;

        cmd.validate()
            .map_err(|e| DriverError::Protocol(e.to_owned()))?;
        let resolved = cmd.resolve();

        let outcome_val = match resolved {
            ResolvedApproval::Cancelled => json!({ "outcome": "cancelled" }),
            ResolvedApproval::AllowOnce { option_id } => {
                let picked = option_id.or_else(|| {
                    find_option_id(
                        &pending.options,
                        &[
                            ApprovalOptionKind::AllowOnce,
                            ApprovalOptionKind::AllowAlways,
                        ],
                    )
                });
                match picked {
                    Some(oid) => json!({ "outcome": "selected", "optionId": oid }),
                    None => json!({ "outcome": "cancelled" }),
                }
            }
            ResolvedApproval::AllowAlways { option_id } => {
                let picked = option_id.or_else(|| {
                    find_option_id(
                        &pending.options,
                        &[
                            ApprovalOptionKind::AllowAlways,
                            ApprovalOptionKind::AllowOnce,
                        ],
                    )
                });
                match picked {
                    Some(oid) => json!({ "outcome": "selected", "optionId": oid }),
                    None => json!({ "outcome": "cancelled" }),
                }
            }
            ResolvedApproval::RejectOnce { option_id } => {
                let picked = option_id.or_else(|| {
                    find_option_id(
                        &pending.options,
                        &[
                            ApprovalOptionKind::RejectOnce,
                            ApprovalOptionKind::RejectAlways,
                        ],
                    )
                });
                match picked {
                    Some(oid) => json!({ "outcome": "selected", "optionId": oid }),
                    None => json!({ "outcome": "cancelled" }),
                }
            }
            ResolvedApproval::RejectAlways { option_id } => {
                let picked = option_id.or_else(|| {
                    find_option_id(
                        &pending.options,
                        &[
                            ApprovalOptionKind::RejectAlways,
                            ApprovalOptionKind::RejectOnce,
                        ],
                    )
                });
                match picked {
                    Some(oid) => json!({ "outcome": "selected", "optionId": oid }),
                    None => json!({ "outcome": "cancelled" }),
                }
            }
        };

        Ok(vec![DriverAction::SendJsonRpc(JsonRpcMessage::Response {
            id: pending.rpc_id,
            result: json!({ "outcome": outcome_val }),
        })])
    }

    fn cancel(&mut self, interrupt: bool) -> Vec<DriverAction> {
        let was_active = self.active;
        self.active = false;
        self.pending_turn = None;
        self.pending_approvals.clear();
        self.pending_capabilities.clear();
        self.subagent_ids.clear();
        self.started_subagent_ids.clear();

        let mut actions = Vec::new();
        if let Some(sid) = self.session_id.clone() {
            actions.push(DriverAction::SendJsonRpc(JsonRpcMessage::Notification {
                method: "session/cancel".to_owned(),
                params: Some(json!({ "sessionId": sid })),
            }));
        }
        actions.push(DriverAction::KillChild);
        self.spawned = false;
        self.initialized = false;
        self.session_id = None;
        self.current_mode_id = None;
        self.current_model_id = None;
        self.available_modes.clear();
        self.in_flight_mode = None;
        self.in_flight_model = None;
        if interrupt && was_active {
            actions.push(DriverAction::Emit(events::turn_complete_interrupted(
                &self.agent_id,
                Some(StopReason::Cancelled),
            )));
        }
        actions
    }

    fn finish(&mut self, status: DriverFinish) -> Vec<DriverAction> {
        let was_active = self.active;
        self.spawned = false;
        self.initialized = false;
        self.session_id = None;
        self.current_mode_id = None;
        self.current_model_id = None;
        self.available_modes.clear();
        self.in_flight_mode = None;
        self.in_flight_model = None;
        self.active = false;
        self.pending_turn = None;
        self.pending_rpcs.clear();
        self.pending_approvals.clear();
        self.pending_capabilities.clear();
        let mut remaining_subagents: Vec<String> = self.subagent_ids.drain().collect();
        remaining_subagents.sort();
        self.started_subagent_ids.clear();

        if !was_active {
            return Vec::new();
        }
        let mut actions = Vec::new();
        let non_zero = status.exit_code.unwrap_or(0) != 0 || status.signal.is_some();
        for id in remaining_subagents {
            actions.push(DriverAction::Emit(StreamEvent::SubagentStatus {
                id,
                status: if non_zero { "failed" } else { "ended" }.to_owned(),
                summary: None,
                agent: Some(self.agent_id.clone()),
                extra: BTreeMap::new(),
            }));
        }
        if let Some(code) = status.exit_code.filter(|c| *c != 0) {
            actions.push(DriverAction::Emit(StreamEvent::Error {
                code: Some(format!("EXIT_{code}")),
                message: format!("ACP agent exited with code {code}"),
                fatal: Some(true),
                agent: Some(self.agent_id.clone()),
                extra: BTreeMap::new(),
            }));
        }
        actions.push(DriverAction::Emit(events::turn_complete(&self.agent_id)));
        actions
    }
}

fn str_field(obj: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn first_str_field(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(s) = str_field(obj, key) {
            return Some(s);
        }
    }
    None
}

fn is_truthy_json(val: &Value) -> bool {
    match val {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        Value::String(s) => {
            let t = s.trim();
            !t.is_empty() && !t.eq_ignore_ascii_case("false") && t != "0"
        }
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    }
}

fn strip_tool_namespace(name: &str) -> String {
    let trimmed = name.trim();
    let after_dunder = trimmed.rsplit("__").next().unwrap_or(trimmed);
    let after_sep = after_dunder
        .rsplit(['/', ':', '.'])
        .next()
        .unwrap_or(after_dunder);
    after_sep.trim().to_ascii_lowercase()
}

pub fn is_acp_subagent_tool_name(name: &str) -> bool {
    let norm = strip_tool_namespace(name);
    matches!(
        norm.as_str(),
        "task"
            | "subagent"
            | "delegate"
            | "new_task"
            | "newtask"
            | "spawn_agent"
            | "spawnagent"
            | "spawn_subagent"
            | "spawnsubagent"
            | "invoke_subagent"
            | "invokesubagent"
            | "run_subagent"
            | "runsubagent"
            | "agent"
    )
}

fn is_acp_subagent_tool(update: &serde_json::Map<String, Value>) -> bool {
    if str_field(update, "kind").is_some_and(|k| k.eq_ignore_ascii_case("subagent")) {
        return true;
    }
    if update
        .get("_meta")
        .and_then(|m| m.get("subagent"))
        .is_some_and(is_truthy_json)
    {
        return true;
    }
    let candidates = [
        extract_meta_tool_name(update),
        str_field(update, "toolName"),
        str_field(update, "name"),
        str_field(update, "title"),
    ];
    for candidate in candidates.into_iter().flatten() {
        if is_acp_subagent_tool_name(&candidate) {
            return true;
        }
    }
    false
}

fn extract_parent_tool_call_id(
    params: &Value,
    update: &serde_json::Map<String, Value>,
) -> Option<String> {
    if let Some(id) = first_str_field(update, &["parentToolCallId", "parent_tool_call_id"]) {
        return Some(id);
    }
    if let Some(meta) = update.get("_meta").and_then(Value::as_object) {
        if let Some(id) = first_str_field(meta, &["parentToolCallId", "parent_tool_call_id"]) {
            return Some(id);
        }
    }
    if let Some(obj) = params.as_object() {
        if let Some(id) = first_str_field(obj, &["parentToolCallId", "parent_tool_call_id"]) {
            return Some(id);
        }
    }
    None
}

type AcpSubagentStartFields = (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<bool>,
    Option<String>,
);

fn extract_acp_subagent_start_fields(
    update: &serde_json::Map<String, Value>,
) -> AcpSubagentStartFields {
    let raw_input = update.get("rawInput");
    let title = str_field(update, "title");
    let prompt = raw_str_any(raw_input, &["prompt", "task", "instructions", "message"]);
    let first_line = prompt
        .as_deref()
        .and_then(|p| p.split('\n').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(72).collect::<String>());
    let description = raw_str_any(raw_input, &["description", "role"])
        .or_else(|| title.clone())
        .or(first_line);
    let raw_tool_name = extract_meta_tool_name(update)
        .or_else(|| str_field(update, "toolName"))
        .or_else(|| str_field(update, "name"))
        .or(title);
    let subagent_type = raw_str_any(
        raw_input,
        &["subagent_type", "subagentType", "agent", "type"],
    )
    .or_else(|| raw_tool_name.as_deref().map(strip_tool_namespace))
    .or_else(|| Some("subagent".to_owned()));
    let background = raw_input
        .and_then(Value::as_object)
        .and_then(|o| o.get("run_in_background").or_else(|| o.get("background")))
        .and_then(Value::as_bool);
    let model = raw_str_any(raw_input, &["model"]).or_else(|| {
        update
            .get("_meta")
            .and_then(Value::as_object)
            .and_then(|m| str_field(m, "model"))
    });
    (description, subagent_type, prompt, background, model)
}

fn map_standard_session_update(
    agent: &str,
    kind: &str,
    update: &serde_json::Map<String, Value>,
) -> Vec<StreamEvent> {
    match kind {
        "agent_message_chunk" => {
            let text = extract_chunk_text(update.get("content"));
            if text.is_empty() {
                Vec::new()
            } else {
                vec![events::delta(agent, text)]
            }
        }
        "agent_thought_chunk" => {
            let text = extract_chunk_text(update.get("content"));
            if text.is_empty() {
                Vec::new()
            } else {
                vec![events::thought(agent, text)]
            }
        }
        "user_message_chunk" => {
            let text = extract_chunk_text(update.get("content"));
            if text.is_empty() {
                Vec::new()
            } else {
                vec![StreamEvent::UserMessage {
                    text,
                    agent: Some(agent.to_owned()),
                    extra: BTreeMap::new(),
                }]
            }
        }
        "tool_call" => {
            let tool_id = str_field(update, "toolCallId").unwrap_or_default();
            let title = str_field(update, "title");
            let tool_kind = parse_tool_kind(str_field(update, "kind").as_deref());
            let status = parse_tool_status(str_field(update, "status").as_deref());
            let locations = parse_locations(update.get("locations"));
            let content = parse_tool_content(update.get("content"));
            let output = extract_tool_output(content.as_deref(), update.get("rawOutput"));
            let diff = extract_tool_diff(content.as_deref());
            let raw_input = update.get("rawInput");
            let file = locations
                .as_ref()
                .and_then(|l| l.first())
                .map(|l| l.path.clone())
                .or_else(|| {
                    raw_str_any(
                        raw_input,
                        &[
                            "path",
                            "file",
                            "filePath",
                            "file_path",
                            "target",
                            "new_path",
                            "old_path",
                        ],
                    )
                });
            let command = raw_str_any(
                raw_input,
                &[
                    "command",
                    "cmd",
                    "commandLine",
                    "script",
                    "query",
                    "pattern",
                    "url",
                ],
            )
            .or_else(|| title.clone());
            let meta_name = extract_meta_tool_name(update);
            let name = meta_name
                .clone()
                .or_else(|| tool_kind_name(tool_kind))
                .or_else(|| title.clone())
                .unwrap_or_else(|| "tool".to_owned());

            let mut out = vec![events::tool_start(ToolStartPayload {
                tool_id: Some(tool_id.clone()),
                name: name.clone(),
                command,
                file,
                title: title.clone(),
                kind: tool_kind,
                status,
                locations: locations.clone(),
                content: content.clone(),
                output: output.clone(),
                diff: diff.clone(),
                agent: Some(agent.to_owned()),
                ..Default::default()
            })];

            if matches!(status, Some(ToolStatus::Completed | ToolStatus::Failed)) {
                out.push(events::tool_end(ToolEndPayload {
                    tool_id: Some(tool_id),
                    name: Some(name),
                    output,
                    error: Some(status == Some(ToolStatus::Failed)),
                    diff,
                    title,
                    kind: tool_kind,
                    status,
                    locations,
                    content,
                    agent: Some(agent.to_owned()),
                    ..Default::default()
                }));
            }
            out
        }
        "tool_call_update" => {
            let tool_id = str_field(update, "toolCallId").unwrap_or_default();
            let title = str_field(update, "title");
            let tool_kind = parse_tool_kind(str_field(update, "kind").as_deref());
            let status = parse_tool_status(str_field(update, "status").as_deref());
            let locations = parse_locations(update.get("locations"));
            let content = parse_tool_content(update.get("content"));
            let output = extract_tool_output(content.as_deref(), update.get("rawOutput"));
            let diff = extract_tool_diff(content.as_deref());
            let meta_name = extract_meta_tool_name(update);

            match status {
                Some(ToolStatus::Completed | ToolStatus::Failed) => {
                    vec![events::tool_end(ToolEndPayload {
                        tool_id: Some(tool_id),
                        name: meta_name,
                        output,
                        error: Some(status == Some(ToolStatus::Failed)),
                        diff,
                        title,
                        kind: tool_kind,
                        status,
                        locations,
                        content,
                        agent: Some(agent.to_owned()),
                        ..Default::default()
                    })]
                }
                _ => vec![events::tool_progress(ToolProgressPayload {
                    tool_id,
                    output,
                    title,
                    kind: tool_kind,
                    status,
                    locations,
                    content,
                    agent: Some(agent.to_owned()),
                    ..Default::default()
                })],
            }
        }
        "plan" => {
            let entries = parse_plan_entries(update.get("entries"));
            vec![events::plan(agent, entries)]
        }
        "available_commands_update" => {
            let commands = parse_available_commands(update.get("availableCommands"));
            vec![events::available_commands(agent, commands)]
        }
        "usage_update" => {
            let context_tokens =
                first_u64(update, &["used", "tokens", "contextTokens", "totalTokens"]);
            let context_window =
                first_u64(update, &["size", "limit", "contextWindow", "maxTokens"]);
            if context_tokens.is_some() || context_window.is_some() {
                vec![events::usage(agent, context_tokens, context_window, None)]
            } else {
                Vec::new()
            }
        }
        "config_option_update" | "session_info_update" => Vec::new(),
        _ => Vec::new(),
    }
}

fn raw_str_any(val: Option<&Value>, keys: &[&str]) -> Option<String> {
    let obj = val?.as_object()?;
    for key in keys {
        if let Some(s) = str_field(obj, key) {
            return Some(s);
        }
    }
    None
}

fn extract_chunk_text(content: Option<&Value>) -> String {
    let Some(val) = content else {
        return String::new();
    };
    if let Some(s) = val.as_str() {
        return s.to_owned();
    }
    if let Some(obj) = val.as_object() {
        if let Some(s) = obj.get("text").and_then(Value::as_str) {
            return s.to_owned();
        }
    }
    String::new()
}

fn parse_tool_kind(raw: Option<&str>) -> Option<ToolKind> {
    match raw? {
        "read" => Some(ToolKind::Read),
        "edit" => Some(ToolKind::Edit),
        "delete" => Some(ToolKind::Delete),
        "move" => Some(ToolKind::Move),
        "search" => Some(ToolKind::Search),
        "execute" => Some(ToolKind::Execute),
        "think" => Some(ToolKind::Think),
        "fetch" => Some(ToolKind::Fetch),
        "switch_mode" => Some(ToolKind::SwitchMode),
        "other" => Some(ToolKind::Other),
        _ => None,
    }
}

fn tool_kind_name(kind: Option<ToolKind>) -> Option<String> {
    let s = match kind? {
        ToolKind::Read => "Read",
        ToolKind::Edit => "Edit",
        ToolKind::Delete => "Delete",
        ToolKind::Move => "Move",
        ToolKind::Search => "Search",
        ToolKind::Execute => "Bash",
        ToolKind::Think => "Think",
        ToolKind::Fetch => "Fetch",
        ToolKind::SwitchMode => "Mode",
        ToolKind::Other => "Tool",
    };
    Some(s.to_owned())
}

fn parse_tool_status(raw: Option<&str>) -> Option<ToolStatus> {
    match raw? {
        "pending" => Some(ToolStatus::Pending),
        "in_progress" => Some(ToolStatus::InProgress),
        "completed" => Some(ToolStatus::Completed),
        "failed" => Some(ToolStatus::Failed),
        _ => None,
    }
}

fn parse_stop_reason(raw: Option<&str>) -> Option<StopReason> {
    match raw? {
        "end_turn" => Some(StopReason::EndTurn),
        "max_tokens" => Some(StopReason::MaxTokens),
        "max_turn_requests" => Some(StopReason::MaxTurnRequests),
        "refusal" => Some(StopReason::Refusal),
        "cancelled" => Some(StopReason::Cancelled),
        _ => None,
    }
}

fn parse_locations(val: Option<&Value>) -> Option<Vec<ToolLocation>> {
    let arr = val?.as_array()?;
    let out: Vec<ToolLocation> = arr
        .iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            let path = str_field(obj, "path")?;
            let line = obj.get("line").and_then(Value::as_u64);
            Some(ToolLocation {
                path,
                line,
                extra: BTreeMap::new(),
            })
        })
        .collect();
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn parse_tool_content(val: Option<&Value>) -> Option<Vec<ToolContentBlock>> {
    let arr = val?.as_array()?;
    let out: Vec<ToolContentBlock> = arr
        .iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            match obj.get("type").and_then(Value::as_str)? {
                "content" => {
                    let inner = obj.get("content")?.as_object()?;
                    let content_type = inner
                        .get("type")
                        .and_then(Value::as_str)
                        .unwrap_or("text")
                        .to_owned();
                    Some(ToolContentBlock::Content {
                        content: ToolInnerContent {
                            content_type,
                            text: inner
                                .get("text")
                                .and_then(Value::as_str)
                                .map(ToOwned::to_owned),
                            mime_type: inner
                                .get("mimeType")
                                .and_then(Value::as_str)
                                .map(ToOwned::to_owned),
                            data: inner
                                .get("data")
                                .and_then(Value::as_str)
                                .map(ToOwned::to_owned),
                            uri: inner
                                .get("uri")
                                .and_then(Value::as_str)
                                .map(ToOwned::to_owned),
                            extra: BTreeMap::new(),
                        },
                        extra: BTreeMap::new(),
                    })
                }
                "diff" => Some(ToolContentBlock::Diff {
                    path: str_field(obj, "path")?,
                    old_text: obj
                        .get("oldText")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned),
                    new_text: obj
                        .get("newText")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned(),
                    extra: BTreeMap::new(),
                }),
                "terminal" => Some(ToolContentBlock::Terminal {
                    terminal_id: str_field(obj, "terminalId")?,
                    extra: BTreeMap::new(),
                }),
                _ => None,
            }
        })
        .collect();
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn extract_meta_tool_name(update: &serde_json::Map<String, Value>) -> Option<String> {
    let from_meta = update.get("_meta").and_then(|meta| {
        meta.pointer("/claudeCode/toolName")
            .and_then(Value::as_str)
            .or_else(|| meta.get("toolName").and_then(Value::as_str))
    });
    let from_input = update
        .get("rawInput")
        .and_then(|ri| ri.get("tool_name"))
        .and_then(Value::as_str);
    from_meta
        .or(from_input)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn first_u64(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<u64> {
    for key in keys {
        if let Some(n) = obj.get(*key).and_then(Value::as_u64) {
            return Some(n);
        }
    }
    None
}

fn extract_tool_output(
    blocks: Option<&[ToolContentBlock]>,
    raw_output: Option<&Value>,
) -> Option<String> {
    let mut parts = Vec::new();
    if let Some(list) = blocks {
        for b in list {
            if let ToolContentBlock::Content { content, .. } = b {
                if let Some(t) = content.text.as_deref().filter(|s| !s.is_empty()) {
                    parts.push(t.to_owned());
                }
            }
        }
    }
    if !parts.is_empty() {
        return Some(parts.join("\n"));
    }
    if let Some(v) = raw_output {
        if let Some(s) = v.as_str().filter(|s| !s.is_empty()) {
            return Some(s.to_owned());
        }
        if let Some(obj) = v.as_object() {
            let mut streams = Vec::new();
            if let Some(stdout) = obj
                .get("stdout")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                streams.push(stdout.to_owned());
            }
            if let Some(stderr) = obj
                .get("stderr")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                streams.push(stderr.to_owned());
            }
            if !streams.is_empty() {
                return Some(streams.join("\n"));
            }
            for key in ["output", "text", "error", "content", "message"] {
                if let Some(s) = obj
                    .get(key)
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    return Some(s.to_owned());
                }
            }
        }
    }
    None
}

fn extract_tool_diff(blocks: Option<&[ToolContentBlock]>) -> Option<String> {
    let list = blocks?;
    let mut parts = Vec::new();
    for b in list {
        if let ToolContentBlock::Diff {
            path,
            old_text,
            new_text,
            ..
        } = b
        {
            let mut hunk = format!("--- {path}\n+++ {path}\n");
            if let Some(old) = old_text {
                for line in old.lines() {
                    hunk.push('-');
                    hunk.push_str(line);
                    hunk.push('\n');
                }
            }
            for line in new_text.lines() {
                hunk.push('+');
                hunk.push_str(line);
                hunk.push('\n');
            }
            parts.push(hunk);
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n"))
    }
}

fn parse_plan_entries(val: Option<&Value>) -> Vec<PlanEntry> {
    let Some(arr) = val.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            let content = str_field(obj, "content")?;
            let status = match obj
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("pending")
            {
                "in_progress" => PlanStatus::InProgress,
                "completed" => PlanStatus::Completed,
                _ => PlanStatus::Pending,
            };
            let priority = match obj.get("priority").and_then(Value::as_str) {
                Some("high") => Some(PlanPriority::High),
                Some("medium") => Some(PlanPriority::Medium),
                Some("low") => Some(PlanPriority::Low),
                _ => None,
            };
            Some(PlanEntry {
                content,
                priority,
                status,
                extra: BTreeMap::new(),
            })
        })
        .collect()
}

fn parse_modes(val: Option<&Value>) -> Option<Vec<ModeInfo>> {
    let arr = val?.as_array()?;
    let out: Vec<ModeInfo> = arr
        .iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            Some(ModeInfo {
                id: str_field(obj, "id")?,
                name: str_field(obj, "name")?,
                description: str_field(obj, "description"),
                extra: BTreeMap::new(),
            })
        })
        .collect();
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn parse_available_commands(val: Option<&Value>) -> Vec<AvailableCommand> {
    let Some(arr) = val.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            let input = obj
                .get("input")
                .and_then(Value::as_object)
                .and_then(|inp| str_field(inp, "hint"))
                .map(|hint| CommandInput {
                    hint,
                    extra: BTreeMap::new(),
                });
            Some(AvailableCommand {
                name: str_field(obj, "name")?,
                description: str_field(obj, "description"),
                input,
                extra: BTreeMap::new(),
            })
        })
        .collect()
}

fn parse_approval_options(val: Option<&Value>) -> Vec<ApprovalOption> {
    let Some(arr) = val.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            let kind = match obj.get("kind").and_then(Value::as_str)? {
                "allow_once" => ApprovalOptionKind::AllowOnce,
                "allow_always" => ApprovalOptionKind::AllowAlways,
                "reject_once" => ApprovalOptionKind::RejectOnce,
                "reject_always" => ApprovalOptionKind::RejectAlways,
                _ => return None,
            };
            Some(ApprovalOption {
                option_id: str_field(obj, "optionId")?,
                name: str_field(obj, "name")?,
                kind,
                extra: BTreeMap::new(),
            })
        })
        .collect()
}

fn find_option_id(options: &[ApprovalOption], preferred: &[ApprovalOptionKind]) -> Option<String> {
    for want in preferred {
        if let Some(opt) = options.iter().find(|o| o.kind == *want) {
            return Some(opt.option_id.clone());
        }
    }
    None
}

fn resolve_capability_error_code(payload: &Value) -> i64 {
    if let Some(rpc_code) = payload.pointer("/data/rpcCode").and_then(Value::as_i64) {
        return rpc_code;
    }
    if let Some(code_num) = payload.get("code").and_then(Value::as_i64) {
        return code_num;
    }
    if let Some(code_str) = payload.get("code").and_then(Value::as_str) {
        match code_str {
            "INVALID_PARAMS" | "PATH_ESCAPE" | "-32602" => return ERR_INVALID_PARAMS,
            "METHOD_NOT_IMPLEMENTED" | "METHOD_NOT_FOUND" | "-32601" => {
                return ERR_METHOD_NOT_FOUND;
            }
            other => {
                if let Ok(parsed) = other.parse::<i64>() {
                    return parsed;
                }
            }
        }
    }
    ERR_INTERNAL_ERROR
}

fn extract_capability_error_data(payload: &Value) -> Option<Value> {
    let data = payload.get("data")?;
    if let Some(obj) = data.as_object() {
        if let Some(detail) = obj.get("detail") {
            return Some(detail.clone());
        }
        if obj.len() == 1 && obj.contains_key("rpcCode") {
            return None;
        }
    }
    Some(data.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use clanker_protocol::StartTurnCommand;

    fn sample_req(prompt: &str, resume: Option<&str>) -> DriverTurnRequest {
        DriverTurnRequest {
            chat_id: "chat-1".to_owned(),
            turn_id: Some("t-1".to_owned()),
            cmd: StartTurnCommand {
                agent: "acp:opencode".to_owned(),
                prompt: prompt.to_owned(),
                cwd: "/workspace".to_owned(),
                attachments: Vec::new(),
                attachments_dir: None,
                knowledge_dirs: Vec::new(),
                model: None,
                effort: None,
                resume: resume.map(ToOwned::to_owned),
                fresh_prompt: None,
                permission_mode: None,
                interactive: None,
                plan_mode: None,
                session_name: None,
                compact: None,
                auto_compact: None,
                keep_agy_warm: None,
                agy_idle_ms: None,
                codex_idle_ms: None,
                prompt_reactions: None,
                codex_command: None,
                codex_command_args: Vec::new(),
                acp_command: Some("opencode".to_owned()),
                acp_command_args: vec!["acp".to_owned()],
                acp_client_capabilities: None,
                attempt: None,
                account_id: None,
                env: BTreeMap::new(),
                binary_path: None,
                agy_home: None,
                session_dir: None,
                workspace_roots: None,
            },
        }
    }

    #[test]
    fn full_acp_v1_lifecycle_and_approval_roundtrip() {
        let mut drv = AcpDriver::new("acp:opencode");
        let start = drv.start_turn(&sample_req("Fix the build", None)).unwrap();
        assert_eq!(start.len(), 2);
        assert!(
            matches!(&start[0], DriverAction::Spawn(s) if s.command == "opencode" && s.args == ["acp"])
        );
        let init_id = match &start[1] {
            DriverAction::SendJsonRpc(JsonRpcMessage::Request { id, method, .. }) => {
                assert_eq!(method, "initialize");
                id.clone()
            }
            other => panic!("expected initialize request, got {other:?}"),
        };

        // 1. initialize response -> session/new
        let after_init = drv.feed_jsonrpc(JsonRpcMessage::Response {
            id: init_id,
            result: json!({
                "protocolVersion": 1,
                "agentCapabilities": { "loadSession": true }
            }),
        });
        let new_id = match &after_init[0] {
            DriverAction::SendJsonRpc(JsonRpcMessage::Request { id, method, .. }) => {
                assert_eq!(method, "session/new");
                id.clone()
            }
            other => panic!("expected session/new, got {other:?}"),
        };

        // 2. session/new response -> session + mode_change + session/prompt
        let after_new = drv.feed_jsonrpc(JsonRpcMessage::Response {
            id: new_id,
            result: json!({
                "sessionId": "sess-42",
                "modes": {
                    "currentModeId": "code",
                    "availableModes": [{ "id": "code", "name": "Code" }]
                }
            }),
        });
        assert!(
            matches!(&after_new[0], DriverAction::Emit(StreamEvent::Session { session_id, .. }) if session_id == "sess-42")
        );
        assert!(
            matches!(&after_new[1], DriverAction::Emit(StreamEvent::ModeChange { mode_id, .. }) if mode_id == "code")
        );
        let prompt_id = match &after_new[2] {
            DriverAction::SendJsonRpc(JsonRpcMessage::Request { id, method, .. }) => {
                assert_eq!(method, "session/prompt");
                id.clone()
            }
            other => panic!("expected session/prompt, got {other:?}"),
        };

        // 3. Streaming updates: thought, tool_call, permission request, approval response, tool_end w/ diff, plan, delta
        let thought = drv.feed_stdout(&json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": { "sessionId": "sess-42", "update": { "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "Checking Cargo.toml" } } }
        }).to_string());
        assert!(
            matches!(&thought[0], DriverAction::Emit(StreamEvent::Thought { text, .. }) if text == "Checking Cargo.toml")
        );

        let tool_start = drv.feed_stdout(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": { "sessionId": "sess-42", "update": {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "tc-1",
                    "title": "Edit src/main.rs",
                    "kind": "edit",
                    "status": "pending",
                    "locations": [{ "path": "src/main.rs", "line": 12 }]
                } }
            })
            .to_string(),
        );
        assert!(
            matches!(&tool_start[0], DriverAction::Emit(StreamEvent::ToolStart(p)) if p.tool_id.as_deref() == Some("tc-1") && p.file.as_deref() == Some("src/main.rs"))
        );

        let perm = drv.feed_stdout(&json!({
            "jsonrpc": "2.0",
            "id": 99,
            "method": "session/request_permission",
            "params": {
                "sessionId": "sess-42",
                "toolCall": { "toolCallId": "tc-1", "title": "Edit src/main.rs", "kind": "edit" },
                "options": [
                    { "optionId": "allow-once", "name": "Allow once", "kind": "allow_once" },
                    { "optionId": "allow-all", "name": "Always allow", "kind": "allow_always" }
                ]
            }
        }).to_string());
        assert!(
            matches!(&perm[0], DriverAction::Emit(StreamEvent::ApprovalRequired(a)) if a.action_id == "99" && a.can_always_allow == Some(true))
        );

        let reply = drv
            .respond_approval(&RespondApprovalCommand {
                action_id: "99".to_owned(),
                option_id: None,
                outcome: None,
                approved: Some(true),
                always: Some(true),
            })
            .unwrap();
        assert!(matches!(
            &reply[0],
            DriverAction::SendJsonRpc(JsonRpcMessage::Response { id: JsonRpcId::Number(99), result })
            if result.pointer("/outcome/optionId").and_then(Value::as_str) == Some("allow-all")
        ));

        let tool_end = drv.feed_stdout(&json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": { "sessionId": "sess-42", "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "tc-1",
                "status": "completed",
                "content": [{ "type": "diff", "path": "src/main.rs", "oldText": "old()", "newText": "new()" }]
            } }
        }).to_string());
        assert!(
            matches!(&tool_end[0], DriverAction::Emit(StreamEvent::ToolEnd(p)) if p.error == Some(false) && p.diff.as_deref().unwrap_or("").contains("+new()"))
        );

        let delta = drv.feed_stdout(&json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": { "sessionId": "sess-42", "update": { "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "Build fixed." } } }
        }).to_string());
        assert!(
            matches!(&delta[0], DriverAction::Emit(StreamEvent::Delta { text, .. }) if text == "Build fixed.")
        );

        let done = drv.feed_jsonrpc(JsonRpcMessage::Response {
            id: prompt_id,
            result: json!({ "stopReason": "end_turn" }),
        });
        assert!(
            matches!(&done[0], DriverAction::Emit(StreamEvent::TurnComplete(p)) if p.stop_reason == Some(StopReason::EndTurn))
        );
        assert!(!drv.is_active());
    }

    #[test]
    fn unsupported_host_capability_returns_method_not_found_and_cancel_notifies() {
        let mut drv =
            AcpDriver::with_host_capabilities("acp:goose", AcpClientCapabilities::disabled());
        let _ = drv.start_turn(&sample_req("Hello", None)).unwrap();
        let reject = drv.feed_stdout(
            &json!({
                "jsonrpc": "2.0",
                "id": "fs-1",
                "method": "fs/read_text_file",
                "params": { "path": "/etc/passwd" }
            })
            .to_string(),
        );
        assert!(matches!(
            &reject[0],
            DriverAction::SendJsonRpc(JsonRpcMessage::ErrorResponse { id: JsonRpcId::String(s), error })
            if s == "fs-1" && error.code == ERR_METHOD_NOT_FOUND
        ));

        let cancelled = drv.cancel(true);
        assert!(cancelled
            .iter()
            .any(|a| matches!(a, DriverAction::KillChild)));
        assert!(cancelled.iter().any(|a| matches!(a, DriverAction::Emit(StreamEvent::TurnComplete(p)) if p.interrupted == Some(true))));
    }

    #[test]
    fn forwards_fs_and_terminal_host_capabilities_and_preserves_invalid_params_code() {
        let mut drv = AcpDriver::new("acp:cline");
        let start = drv.start_turn(&sample_req("Inspect files", None)).unwrap();

        // initialize advertises fs.readTextFile, fs.writeTextFile, and terminal = true
        match &start[1] {
            DriverAction::SendJsonRpc(JsonRpcMessage::Request { method, params, .. }) => {
                assert_eq!(method, "initialize");
                let caps = params
                    .as_ref()
                    .and_then(|p| p.get("clientCapabilities"))
                    .expect("clientCapabilities");
                assert_eq!(caps.pointer("/fs/readTextFile"), Some(&json!(true)));
                assert_eq!(caps.pointer("/fs/writeTextFile"), Some(&json!(true)));
                assert_eq!(caps.get("terminal"), Some(&json!(true)));
            }
            other => panic!("expected initialize request, got {other:?}"),
        }

        // 1. fs/read_text_file -> RequestCapability -> ok response -> JSON-RPC Response
        let read_req = drv.feed_stdout(
            &json!({
                "jsonrpc": "2.0",
                "id": "fs-read-1",
                "method": "fs/read_text_file",
                "params": { "path": "README.md", "line": 1, "limit": 10 }
            })
            .to_string(),
        );
        let cap_id = match &read_req[0] {
            DriverAction::RequestCapability { id, method, params } => {
                assert_eq!(method, "fs/read_text_file");
                assert_eq!(params["path"], "README.md");
                id.clone()
            }
            other => panic!("expected RequestCapability, got {other:?}"),
        };
        let read_res = drv.feed_capability_response(&cap_id, true, json!({ "content": "hello\n" }));
        assert!(matches!(
            &read_res[0],
            DriverAction::SendJsonRpc(JsonRpcMessage::Response {
                id: JsonRpcId::String(s),
                result
            }) if s == "fs-read-1" && result["content"] == "hello\n"
        ));

        // 2. fs/write_text_file path-escape error preserves JSON-RPC -32602
        let escape_req = drv.feed_stdout(
            &json!({
                "jsonrpc": "2.0",
                "id": 77,
                "method": "fs/write_text_file",
                "params": { "path": "../../etc/passwd", "content": "nope" }
            })
            .to_string(),
        );
        let escape_cap_id = match &escape_req[0] {
            DriverAction::RequestCapability { id, method, .. } => {
                assert_eq!(method, "fs/write_text_file");
                id.clone()
            }
            other => panic!("expected RequestCapability, got {other:?}"),
        };
        let escape_res = drv.feed_capability_response(
            &escape_cap_id,
            false,
            json!({
                "code": "INVALID_PARAMS",
                "message": "Path escapes workspace root: ../../etc/passwd",
                "data": { "rpcCode": -32602 }
            }),
        );
        assert!(matches!(
            &escape_res[0],
            DriverAction::SendJsonRpc(JsonRpcMessage::ErrorResponse {
                id: JsonRpcId::Number(77),
                error
            }) if error.code == ERR_INVALID_PARAMS
                && error.message.contains("Path escapes workspace root")
                && error.data.is_none()
        ));

        // 3. All 5 terminal/* methods forward and roundtrip
        for (idx, (method, params, reply)) in [
            (
                "terminal/create",
                json!({ "command": "echo hi" }),
                json!({ "terminalId": "term-1" }),
            ),
            (
                "terminal/output",
                json!({ "terminalId": "term-1" }),
                json!({ "output": "hi\n", "truncated": false }),
            ),
            (
                "terminal/wait_for_exit",
                json!({ "terminalId": "term-1" }),
                json!({ "exitCode": 0, "signal": null }),
            ),
            (
                "terminal/kill",
                json!({ "terminalId": "term-1" }),
                json!({}),
            ),
            (
                "terminal/release",
                json!({ "terminalId": "term-1" }),
                json!({}),
            ),
        ]
        .into_iter()
        .enumerate()
        {
            let rpc_id = (200 + idx) as i64;
            let req_acts = drv.feed_stdout(
                &json!({
                    "jsonrpc": "2.0",
                    "id": rpc_id,
                    "method": method,
                    "params": params,
                })
                .to_string(),
            );
            let cid = match &req_acts[0] {
                DriverAction::RequestCapability { id, method: m, .. } => {
                    assert_eq!(m, method);
                    id.clone()
                }
                other => panic!("expected RequestCapability for {method}, got {other:?}"),
            };
            let res_acts = drv.feed_capability_response(&cid, true, reply.clone());
            assert!(matches!(
                &res_acts[0],
                DriverAction::SendJsonRpc(JsonRpcMessage::Response {
                    id: JsonRpcId::Number(n),
                    result
                }) if *n == rpc_id && *result == reply
            ));
        }
    }

    #[test]
    fn respects_partial_acp_client_capabilities_override_on_start_turn() {
        let mut drv = AcpDriver::new("acp:readonly");
        let mut req = sample_req("Read only", None);
        req.cmd.acp_client_capabilities = Some(AcpClientCapabilities {
            fs: clanker_protocol::AcpFsCapabilities {
                read_text_file: true,
                write_text_file: false,
            },
            terminal: false,
        });
        let start = drv.start_turn(&req).unwrap();
        match &start[1] {
            DriverAction::SendJsonRpc(JsonRpcMessage::Request { params, .. }) => {
                let caps = params.as_ref().unwrap().get("clientCapabilities").unwrap();
                assert_eq!(caps.pointer("/fs/readTextFile"), Some(&json!(true)));
                assert_eq!(caps.pointer("/fs/writeTextFile"), Some(&json!(false)));
                assert_eq!(caps.get("terminal"), Some(&json!(false)));
            }
            other => panic!("expected initialize request, got {other:?}"),
        }

        // Read is forwarded
        let read = drv.feed_stdout(
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "fs/read_text_file",
                "params": { "path": "a.txt" }
            })
            .to_string(),
        );
        assert!(matches!(
            &read[0],
            DriverAction::RequestCapability { method, .. } if method == "fs/read_text_file"
        ));

        // Write and terminal are rejected with -32601
        for method in ["fs/write_text_file", "terminal/create"] {
            let rej = drv.feed_stdout(
                &json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": method,
                    "params": {}
                })
                .to_string(),
            );
            assert!(matches!(
                &rej[0],
                DriverAction::SendJsonRpc(JsonRpcMessage::ErrorResponse { error, .. })
                if error.code == ERR_METHOD_NOT_FOUND
            ));
        }
    }

    #[test]
    fn set_mode_and_set_model_chain_and_ignore_method_not_found() {
        let mut drv = AcpDriver::new("acp:opencode");
        let mut req = sample_req("Plan refactor", None);
        req.cmd.plan_mode = Some(true);
        req.cmd.model = Some("claude-sonnet-4".to_owned());

        let start = drv.start_turn(&req).unwrap();
        let init_id = match &start[1] {
            DriverAction::SendJsonRpc(JsonRpcMessage::Request { id, .. }) => id.clone(),
            other => panic!("expected initialize, got {other:?}"),
        };

        let after_init = drv.feed_jsonrpc(JsonRpcMessage::Response {
            id: init_id,
            result: json!({ "protocolVersion": 1, "agentCapabilities": {} }),
        });
        let new_id = match &after_init[0] {
            DriverAction::SendJsonRpc(JsonRpcMessage::Request { id, method, .. }) => {
                assert_eq!(method, "session/new");
                id.clone()
            }
            other => panic!("expected session/new, got {other:?}"),
        };

        // session/new returns code + plan modes; plan_mode=true triggers session/set_mode first.
        let after_new = drv.feed_jsonrpc(JsonRpcMessage::Response {
            id: new_id,
            result: json!({
                "sessionId": "sess-mode-1",
                "modes": {
                    "currentModeId": "code",
                    "availableModes": [
                        { "id": "code", "name": "Code" },
                        { "id": "plan", "name": "Plan" }
                    ]
                }
            }),
        });
        let set_mode_id = match after_new.last().unwrap() {
            DriverAction::SendJsonRpc(JsonRpcMessage::Request { id, method, params }) => {
                assert_eq!(method, "session/set_mode");
                assert_eq!(
                    params
                        .as_ref()
                        .and_then(|p| p.get("modeId"))
                        .and_then(Value::as_str),
                    Some("plan")
                );
                id.clone()
            }
            other => panic!("expected session/set_mode, got {other:?}"),
        };

        // Agent returns -32601 for session/set_mode -> driver ignores gracefully and advances to session/set_model.
        let after_mode_err = drv.feed_jsonrpc(JsonRpcMessage::ErrorResponse {
            id: set_mode_id,
            error: clanker_protocol::JsonRpcError {
                code: ERR_METHOD_NOT_FOUND,
                message: "Method not found".to_owned(),
                data: None,
            },
        });
        assert!(
            drv.is_active(),
            "turn must not abort on -32601 for session/set_mode"
        );
        let set_model_id = match after_mode_err.last().unwrap() {
            DriverAction::SendJsonRpc(JsonRpcMessage::Request { id, method, params }) => {
                assert_eq!(method, "session/set_model");
                assert_eq!(
                    params
                        .as_ref()
                        .and_then(|p| p.get("modelId"))
                        .and_then(Value::as_str),
                    Some("claude-sonnet-4")
                );
                id.clone()
            }
            other => panic!("expected session/set_model, got {other:?}"),
        };

        // session/set_model succeeds -> driver sends session/prompt.
        let after_model = drv.feed_jsonrpc(JsonRpcMessage::Response {
            id: set_model_id,
            result: json!({}),
        });
        assert!(matches!(
            &after_model[0],
            DriverAction::SendJsonRpc(JsonRpcMessage::Request { method, .. }) if method == "session/prompt"
        ));
    }

    #[test]
    fn single_shot_terminal_tool_call_meta_name_raw_output_and_usage_update() {
        let mut drv = AcpDriver::new("acp:kimi");

        // Single-shot completed tool_call with _meta.claudeCode.toolName and rawOutput object
        let single_shot = drv.feed_stdout(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "s-1",
                    "update": {
                        "sessionUpdate": "tool_call",
                        "toolCallId": "tc-instant",
                        "title": "Run pytest",
                        "kind": "execute",
                        "status": "completed",
                        "_meta": { "claudeCode": { "toolName": "Bash" } },
                        "rawInput": { "command": "pytest -q" },
                        "rawOutput": { "stdout": "3 passed", "stderr": "1 warning" }
                    }
                }
            })
            .to_string(),
        );
        assert_eq!(
            single_shot.len(),
            2,
            "terminal tool_call must emit both tool_start and tool_end"
        );
        assert!(matches!(
            &single_shot[0],
            DriverAction::Emit(StreamEvent::ToolStart(p))
            if p.name == "Bash" && p.command.as_deref() == Some("pytest -q") && p.output.as_deref() == Some("3 passed\n1 warning")
        ));
        assert!(matches!(
            &single_shot[1],
            DriverAction::Emit(StreamEvent::ToolEnd(p))
            if p.name.as_deref() == Some("Bash") && p.error == Some(false) && p.output.as_deref() == Some("3 passed\n1 warning")
        ));

        // usage_update emits StreamEvent::Usage
        let usage = drv.feed_stdout(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "s-1",
                    "update": {
                        "sessionUpdate": "usage_update",
                        "used": 12400,
                        "size": 200000
                    }
                }
            })
            .to_string(),
        );
        assert!(matches!(
            &usage[0],
            DriverAction::Emit(StreamEvent::Usage {
                context_tokens: Some(12400),
                context_window: Some(200000),
                ..
            })
        ));

        // config_option_update & session_info_update handled cleanly without error
        let cfg = drv.feed_stdout(
            &json!({
                "jsonrpc": "2.0",
                "method": "session/update",
                "params": {
                    "sessionId": "s-1",
                    "update": {
                        "sessionUpdate": "config_option_update",
                        "configOptions": [{ "id": "mode", "name": "Mode", "currentValue": "code" }]
                    }
                }
            })
            .to_string(),
        );
        assert!(cfg.is_empty());
    }

    #[test]
    fn acp_v1_delegated_subagent_and_v2_native_subagent_and_parent_routing() {
        // Non-subagent plan/todo tools must NOT be misclassified.
        for non_sub in [
            "update_plan",
            "todowrite",
            "task_list",
            "manage_task",
            "mcp__x__task_list",
        ] {
            assert!(
                !is_acp_subagent_tool_name(non_sub),
                "misclassified {non_sub}"
            );
        }
        for sub in [
            "task",
            "subagent",
            "delegate",
            "new_task",
            "newtask",
            "spawn_agent",
            "spawnagent",
            "spawn_subagent",
            "spawnsubagent",
            "invoke_subagent",
            "invokesubagent",
            "run_subagent",
            "runsubagent",
            "agent",
            "mcp__opencode__task",
            "cline/new_task",
            "goose.delegate",
        ] {
            assert!(is_acp_subagent_tool_name(sub), "failed to detect {sub}");
        }

        let mut drv = AcpDriver::new("opencode");
        let emit_vals = |actions: Vec<DriverAction>| -> Vec<Value> {
            actions
                .into_iter()
                .filter_map(|a| match a {
                    DriverAction::Emit(e) => Some(serde_json::to_value(e).unwrap()),
                    _ => None,
                })
                .collect()
        };

        // 1. ACP v1 delegated subagent tool_call -> subagent_start (raw tool_start suppressed)
        let start = emit_vals(
            drv.feed_stdout(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "s-1",
                        "update": {
                            "sessionUpdate": "tool_call",
                            "toolCallId": "tc-sub-1",
                            "title": "Research auth",
                            "status": "in_progress",
                            "_meta": { "toolName": "mcp__opencode__task" },
                            "rawInput": {
                                "description": "Audit auth routes",
                                "subagent_type": "explorer",
                                "prompt": "List all unprotected endpoints"
                            }
                        }
                    }
                })
                .to_string(),
            ),
        );
        assert_eq!(start.len(), 1);
        assert_eq!(start[0]["type"], "subagent_start");
        assert_eq!(start[0]["id"], "tc-sub-1");
        assert_eq!(start[0]["description"], "Audit auth routes");
        assert_eq!(start[0]["subagentType"], "explorer");
        assert_eq!(start[0]["prompt"], "List all unprotected endpoints");
        assert_eq!(start[0]["agent"], "opencode");

        // 2. Child routing via parentToolCallId (message chunk + child tool_call)
        let child_msg = emit_vals(
            drv.feed_stdout(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "s-1",
                        "update": {
                            "sessionUpdate": "agent_message_chunk",
                            "parentToolCallId": "tc-sub-1",
                            "content": { "type": "text", "text": "Checking routes..." }
                        }
                    }
                })
                .to_string(),
            ),
        );
        assert_eq!(child_msg.len(), 1);
        assert_eq!(child_msg[0]["type"], "subagent_event");
        assert_eq!(child_msg[0]["id"], "tc-sub-1");
        assert_eq!(child_msg[0]["event"]["type"], "delta");
        assert_eq!(child_msg[0]["event"]["text"], "Checking routes...");

        let child_tool = emit_vals(
            drv.feed_stdout(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "s-1",
                        "update": {
                            "sessionUpdate": "tool_call",
                            "_meta": { "parentToolCallId": "tc-sub-1" },
                            "toolCallId": "inner-read-1",
                            "kind": "read",
                            "title": "Read routes.ts",
                            "rawInput": { "path": "src/routes.ts" }
                        }
                    }
                })
                .to_string(),
            ),
        );
        assert_eq!(child_tool.len(), 1);
        assert_eq!(child_tool[0]["type"], "subagent_event");
        assert_eq!(child_tool[0]["id"], "tc-sub-1");
        assert_eq!(child_tool[0]["event"]["type"], "tool_start");
        assert_eq!(child_tool[0]["event"]["toolId"], "inner-read-1");

        // 3. ACP v1 tool_call_update progress & completion
        let prog = emit_vals(
            drv.feed_stdout(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "s-1",
                        "update": {
                            "sessionUpdate": "tool_call_update",
                            "toolCallId": "tc-sub-1",
                            "status": "in_progress",
                            "rawOutput": { "output": "Found 1 open route" }
                        }
                    }
                })
                .to_string(),
            ),
        );
        assert_eq!(prog.len(), 1);
        assert_eq!(prog[0]["type"], "subagent_event");
        assert_eq!(prog[0]["id"], "tc-sub-1");
        assert_eq!(prog[0]["event"]["text"], "Found 1 open route");

        let end = emit_vals(
            drv.feed_stdout(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "s-1",
                        "update": {
                            "sessionUpdate": "tool_call_update",
                            "toolCallId": "tc-sub-1",
                            "status": "completed",
                            "rawOutput": { "output": "Audit complete" }
                        }
                    }
                })
                .to_string(),
            ),
        );
        assert_eq!(end.len(), 1);
        assert_eq!(end[0]["type"], "subagent_end");
        assert_eq!(end[0]["id"], "tc-sub-1");
        assert_eq!(end[0]["output"], "Audit complete");
        assert_eq!(end[0]["error"], false);
        assert_eq!(end[0]["launched"], false);

        // 4. Normal update_plan tool_call stays a normal tool_start (NOT subagent)
        let plan_tool = emit_vals(
            drv.feed_stdout(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "s-1",
                        "update": {
                            "sessionUpdate": "tool_call",
                            "toolCallId": "tc-plan",
                            "title": "update_plan",
                            "_meta": { "toolName": "update_plan" }
                        }
                    }
                })
                .to_string(),
            ),
        );
        assert_eq!(plan_tool.len(), 1);
        assert_eq!(plan_tool[0]["type"], "tool_start");

        // 5. ACP v2 native subagent_update upsert lifecycle
        let v2_start = emit_vals(
            drv.feed_stdout(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "s-1",
                        "update": {
                            "sessionUpdate": "subagent_update",
                            "subagentId": "sa-v2-1",
                            "title": "Security Reviewer",
                            "status": "running",
                            "prompt": "Review crypto utils",
                            "model": "qwen3-coder"
                        }
                    }
                })
                .to_string(),
            ),
        );
        assert_eq!(v2_start.len(), 1);
        assert_eq!(v2_start[0]["type"], "subagent_start");
        assert_eq!(v2_start[0]["id"], "sa-v2-1");
        assert_eq!(v2_start[0]["description"], "Security Reviewer");
        assert_eq!(v2_start[0]["model"], "qwen3-coder");

        let v2_mid = emit_vals(
            drv.feed_stdout(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "s-1",
                        "update": {
                            "sessionUpdate": "subagent_update",
                            "subagentId": "sa-v2-1",
                            "status": "running",
                            "output": "Verified HMAC timing-safe compare"
                        }
                    }
                })
                .to_string(),
            ),
        );
        assert_eq!(v2_mid.len(), 1);
        assert_eq!(v2_mid[0]["type"], "subagent_event");
        assert_eq!(v2_mid[0]["id"], "sa-v2-1");
        assert_eq!(
            v2_mid[0]["event"]["text"],
            "Verified HMAC timing-safe compare"
        );

        let v2_done = emit_vals(
            drv.feed_stdout(
                &json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "s-1",
                        "update": {
                            "sessionUpdate": "subagent_update",
                            "subagentId": "sa-v2-1",
                            "status": "completed",
                            "output": "All crypto checks passed"
                        }
                    }
                })
                .to_string(),
            ),
        );
        assert_eq!(v2_done.len(), 2);
        assert_eq!(v2_done[0]["type"], "subagent_end");
        assert_eq!(v2_done[0]["id"], "sa-v2-1");
        assert_eq!(v2_done[0]["output"], "All crypto checks passed");
        assert_eq!(v2_done[0]["error"], false);
        assert_eq!(v2_done[1]["type"], "subagent_status");
        assert_eq!(v2_done[1]["id"], "sa-v2-1");
        assert_eq!(v2_done[1]["status"], "completed");
    }
}
