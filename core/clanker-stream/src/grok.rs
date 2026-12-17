//! Grok Build CLI (`@xai-official/grok`) stream parser & `ProviderDriver`.
//!
//! Faithful Rust port of:
//! - `extensions/chat/lib/providers/grok.js`
//! - Grok turn lifecycle, token/cost accounting, and error/retry handling in `stream-engine.js`

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

use clanker_protocol::events::{
    ToolEndPayload, ToolProgressPayload, ToolStartPayload, TurnCompletePayload,
};
use clanker_protocol::{ContextResetKind, InlineImage, PermissionMode, StreamEvent, UsageDetail};
use regex_lite::Regex;
use serde_json::{json, Value};

use crate::common::diff::{edit_diff_strings, relative_to_cwd};
use crate::common::driver::{
    DriverAction, DriverError, DriverFinish, DriverTurnRequest, ProviderDriver, SpawnSpec,
};
use crate::common::events;
use crate::common::text::{
    is_resume_failed, is_signed_out_stderr, is_transient_upstream, launch_failure, strip_vt,
    DeltaGroup, ProviderTextState,
};
use crate::common::tools::{
    extract_inline_images, field_str, steps_checklist, steps_label, tool_target,
};
use crate::common::usage::{TokenAccumulator, TokenCounts};
use crate::copilot::{format_attachment_prompt, iso_timestamp_now};

const AGENT_ID: &str = "grok";
const BACKOFF_MS: [u64; 2] = [2000, 4000];
const MAX_PROGRESS_CHARS: usize = 16_000;

#[derive(Debug, Clone)]
struct ParsedGrokEvent {
    event: StreamEvent,
    delta_group: DeltaGroup,
    checklist: Option<String>,
}

#[derive(Debug, Default)]
struct GrokState {
    cwd: String,
    active: bool,
    turn_completed: bool,
    saw_output: bool,
    unrecognized_lines: usize,
    turn_attempt: u32,
    last_diagnostic: String,
    sign_in_diagnostic: String,
    current_request: Option<DriverTurnRequest>,
    resume_retry: Option<DriverTurnRequest>,
    text_state: ProviderTextState,
    tokens: TokenAccumulator,
    checklists: HashMap<String, String>,
    subagent_ids: HashSet<String>,
}

/// Grok Build CLI (`@xai-official/grok`) `ProviderDriver`.
#[derive(Debug, Default)]
pub struct GrokDriver {
    state: Option<Box<GrokState>>,
}

/// Unit-like constructor constant matching `ClaudeDriver`/`CopilotDriver`/`CodexDriver`/`GeminiDriver`.
#[allow(non_upper_case_globals)]
pub const GrokDriver: GrokDriver = GrokDriver { state: None };

impl GrokDriver {
    pub fn new() -> Self {
        Self::default()
    }

    fn state_mut(&mut self) -> &mut GrokState {
        self.state.get_or_insert_with(Default::default)
    }

    /// Builds the CLI `SpawnSpec` for a Grok Build turn (mirrors `providers/grok.js#commandFor`).
    pub fn build_spawn_spec(req: &DriverTurnRequest) -> SpawnSpec {
        let cmd = &req.cmd;
        let command = cmd
            .binary_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("grok")
            .to_owned();
        let full_prompt = format_attachment_prompt(&cmd.prompt, &cmd.attachments);

        let mut args = vec![
            "-p".to_owned(),
            "--output-format".to_owned(),
            "streaming-json".to_owned(),
            "--no-auto-update".to_owned(),
        ];
        if let Some(model) = cmd
            .model
            .as_deref()
            .filter(|m| !m.is_empty() && *m != "grok")
        {
            args.push("-m".to_owned());
            args.push(model.to_owned());
        }
        if let Some(effort) = cmd.effort.as_deref().filter(|e| !e.is_empty()) {
            args.push("--reasoning-effort".to_owned());
            args.push(effort.to_owned());
        }
        if let Some(resume) = cmd.resume.as_deref().filter(|r| !r.is_empty()) {
            args.push("--resume".to_owned());
            args.push(resume.to_owned());
        }
        if !cmd.cwd.is_empty() {
            args.push("--cwd".to_owned());
            args.push(cmd.cwd.clone());
        }
        if cmd.plan_mode.unwrap_or(false) {
            args.push("--permission-mode".to_owned());
            args.push("plan".to_owned());
        } else {
            match cmd.permission_mode {
                Some(PermissionMode::FullAccess | PermissionMode::Auto) => {
                    args.push("--always-approve".to_owned());
                }
                Some(PermissionMode::Ask) => {
                    args.push("--permission-mode".to_owned());
                    args.push("acceptEdits".to_owned());
                }
                None => {}
            }
        }

        let mut env = cmd.env.clone();
        if !req.chat_id.is_empty() {
            env.entry("CLANKER_CHAT_ID".to_owned())
                .or_insert_with(|| req.chat_id.clone());
        }
        if cmd.compact.unwrap_or(false) || cmd.auto_compact.unwrap_or(false) {
            for key in [
                "NO_CHIME",
                "ANTIGRAVITY_NO_CHIME",
                "CLAUDE_NO_CHIME",
                "CODEX_NO_CHIME",
                "AI_CHAT_PANEL_COMPACT",
            ] {
                env.insert(key.to_owned(), "1".to_owned());
            }
        }

        SpawnSpec {
            command,
            args,
            input: format!("{full_prompt}\n"),
            keep_stdin_open: false,
            cwd: cmd.cwd.clone(),
            env,
        }
    }
}

impl ProviderDriver for GrokDriver {
    fn id(&self) -> &str {
        AGENT_ID
    }

    fn is_active(&self) -> bool {
        self.state
            .as_ref()
            .is_some_and(|s| s.active && !s.turn_completed)
    }

    fn start_turn(&mut self, req: &DriverTurnRequest) -> Result<Vec<DriverAction>, DriverError> {
        let spec = Self::build_spawn_spec(req);
        self.state_mut().reset_for_turn(req);
        Ok(vec![DriverAction::Spawn(spec)])
    }

    fn feed_stdout(&mut self, line: &str) -> Vec<DriverAction> {
        if line.trim().is_empty() {
            return Vec::new();
        }
        let state = self.state_mut();
        let mut actions = Vec::new();

        if let Some(recovery) = state.check_startup_recovery(line, false) {
            return recovery;
        }

        let raw: Option<Value> = serde_json::from_str(line).ok();
        if let Some(ref raw_val) = raw {
            if state.consume_grok_subagent_line(raw_val, &mut actions) {
                return actions;
            }
            if let Some(counts) = grok_usage(raw_val) {
                if let Some((input, output, total)) = state.tokens.apply(counts) {
                    actions.push(DriverAction::Emit(events::token_usage(
                        AGENT_ID, input, output, total,
                    )));
                }
            }
        }

        let parsed = match raw.as_ref() {
            None => vec![ParsedGrokEvent {
                event: events::delta(AGENT_ID, line),
                delta_group: DeltaGroup::Stream,
                checklist: None,
            }],
            Some(raw_val) => {
                if let Some(events_vec) = normalize_grok_events(raw_val) {
                    events_vec
                } else {
                    if !state.saw_output {
                        state.unrecognized_lines += 1;
                    }
                    return actions;
                }
            }
        };

        for item in parsed {
            state.dispatch_event(item, &mut actions);
        }
        actions
    }

    fn feed_stderr(&mut self, line: &str) -> Vec<DriverAction> {
        if line.trim().is_empty() {
            return Vec::new();
        }
        let state = self.state_mut();
        state.remember_diagnostic(line);

        if let Some(recovery) = state.check_startup_recovery(line, true) {
            return recovery;
        }

        vec![DriverAction::Emit(events::diagnostic(
            AGENT_ID,
            line,
            iso_timestamp_now(),
        ))]
    }

    fn cancel(&mut self, interrupt: bool) -> Vec<DriverAction> {
        let state = self.state_mut();
        let was_active = state.active && !state.turn_completed;
        state.active = false;
        state.subagent_ids.clear();

        let mut actions = vec![DriverAction::KillChild];
        if interrupt && was_active {
            state.turn_completed = true;
            actions.push(DriverAction::Emit(events::turn_complete_interrupted(
                AGENT_ID, None,
            )));
        }
        actions
    }

    fn finish(&mut self, status: DriverFinish) -> Vec<DriverAction> {
        let state = self.state_mut();
        state.active = false;

        let mut actions = Vec::new();
        let non_zero = status.exit_code.unwrap_or(0) != 0 || status.signal.is_some();

        let mut remaining_subagents: Vec<String> = state.subagent_ids.drain().collect();
        remaining_subagents.sort();
        for id in remaining_subagents {
            actions.push(DriverAction::Emit(StreamEvent::SubagentStatus {
                id,
                status: if non_zero { "failed" } else { "ended" }.to_owned(),
                summary: None,
                agent: Some(AGENT_ID.to_owned()),
                extra: BTreeMap::new(),
            }));
        }

        if !state.turn_completed && !state.saw_output {
            if state.turn_attempt > 0 {
                let detail = if !state.last_diagnostic.is_empty() {
                    state.last_diagnostic.clone()
                } else {
                    format!("{AGENT_ID} disconnected before replying.")
                };
                return state.fail_upstream(&detail);
            } else if non_zero {
                let code = status.exit_code.unwrap_or(1);
                let detail = if !state.sign_in_diagnostic.is_empty() {
                    format!("Grok error: Not signed in. {}", state.sign_in_diagnostic)
                } else {
                    let crash = launch_failure(&state.last_diagnostic);
                    if !crash.is_empty() {
                        format!("Grok error: {crash}")
                    } else {
                        state.last_diagnostic.clone()
                    }
                };
                let text = if !detail.is_empty() {
                    detail
                } else {
                    silent_turn_message(AGENT_ID, code, state.unrecognized_lines, "")
                        .unwrap_or_else(|| format!("{AGENT_ID} exited with code {code}."))
                };
                actions.push(DriverAction::Emit(events::delta(AGENT_ID, text)));
            } else {
                let text = if !state.last_diagnostic.is_empty() {
                    Some(state.last_diagnostic.clone())
                } else {
                    silent_turn_message(
                        AGENT_ID,
                        0,
                        state.unrecognized_lines,
                        &state.last_diagnostic,
                    )
                };
                if let Some(t) = text {
                    actions.push(DriverAction::Emit(events::delta(AGENT_ID, t)));
                }
            }
        }

        if !state.turn_completed {
            state.turn_completed = true;
            let total = state.tokens.total();
            if total > 0 {
                actions.push(DriverAction::Emit(events::turn_complete_with_usage(
                    AGENT_ID,
                    total,
                    state.tokens.detail.clone(),
                    None,
                )));
            } else {
                actions.push(DriverAction::Emit(events::turn_complete(AGENT_ID)));
            }
        }
        actions
    }
}

impl GrokState {
    fn reset_for_turn(&mut self, req: &DriverTurnRequest) {
        self.cwd = req.cmd.cwd.clone();
        self.active = true;
        self.turn_completed = false;
        self.saw_output = false;
        self.unrecognized_lines = 0;
        self.turn_attempt = req.cmd.attempt.unwrap_or(0);
        self.last_diagnostic.clear();
        self.sign_in_diagnostic.clear();
        self.current_request = Some(req.clone());
        self.resume_retry = req
            .cmd
            .resume
            .as_deref()
            .filter(|r| !r.is_empty())
            .map(|_| {
                let mut retry = req.clone();
                if let Some(fresh) = req.cmd.fresh_prompt.clone().filter(|s| !s.is_empty()) {
                    retry.cmd.prompt = fresh;
                }
                retry.cmd.resume = None;
                retry.cmd.fresh_prompt = None;
                retry
            });
        self.text_state.reset();
        self.tokens.reset();
        self.checklists.clear();
        self.subagent_ids.clear();
    }

    fn remember_diagnostic(&mut self, line: &str) {
        let cleaned_vt = strip_vt(line);
        let trimmed = cleaned_vt.trim();
        if !trimmed.is_empty() && !trimmed.to_ascii_lowercase().starts_with("warning:") {
            self.last_diagnostic = take_last_chars(trimmed, 16_384);
        }
        if self.sign_in_diagnostic.is_empty() && is_grok_signed_out(trimmed) {
            let cleaned = strip_leading_error_prefix(trimmed);
            self.sign_in_diagnostic = cleaned.chars().take(240).collect();
        }
    }

    fn check_startup_recovery(&mut self, line: &str, is_stderr: bool) -> Option<Vec<DriverAction>> {
        if self.saw_output {
            return None;
        }
        if self.resume_retry.is_some() && is_resume_failed(line) {
            let retry = self.resume_retry.take()?;
            self.active = false;
            return Some(vec![
                DriverAction::KillChild,
                DriverAction::Emit(events::context_reset(
                    AGENT_ID,
                    ContextResetKind::Resume,
                    None,
                    None,
                )),
                DriverAction::ScheduleRetry {
                    delay_ms: 0,
                    request: Box::new(retry),
                },
            ]);
        }
        let network_hit = if is_stderr {
            is_network_error(line)
        } else {
            !line.trim_start().starts_with('{') && is_network_error(line)
        };
        if is_transient_upstream(line) || network_hit {
            return Some(self.fail_upstream(line));
        }
        None
    }

    fn fail_upstream(&mut self, detail: &str) -> Vec<DriverAction> {
        let attempt = self.turn_attempt as usize;
        let current = self.current_request.clone();
        self.active = false;

        let mut actions = vec![DriverAction::KillChild];
        if let Some(mut req) = current {
            if attempt < BACKOFF_MS.len() {
                let wait = BACKOFF_MS[attempt];
                req.cmd.attempt = Some((attempt + 1) as u32);
                actions.push(DriverAction::Emit(events::notice(
                    AGENT_ID,
                    format!(
                        "{AGENT_ID} upstream is unavailable. Retrying in {}s ({}/{})…",
                        wait / 1000,
                        attempt + 1,
                        BACKOFF_MS.len()
                    ),
                )));
                actions.push(DriverAction::ScheduleRetry {
                    delay_ms: wait,
                    request: Box::new(req),
                });
                return actions;
            }
        }
        self.turn_completed = true;
        actions.push(DriverAction::Emit(events::upstream_error(
            AGENT_ID,
            detail.trim().chars().take(400).collect::<String>(),
        )));
        actions.push(DriverAction::Emit(events::turn_complete(AGENT_ID)));
        actions
    }

    fn consume_grok_subagent_line(&mut self, raw: &Value, actions: &mut Vec<DriverAction>) -> bool {
        let kind = field_str(Some(raw), "type");
        if kind == "tool_call" {
            let input = raw.get("rawInput").filter(|v| v.is_object());
            let title = field_str(Some(raw), "title");
            let raw_name = {
                let tn = field_str(Some(raw), "toolName");
                if !tn.is_empty() {
                    tn
                } else {
                    title
                }
            };
            let key = raw_name.to_ascii_lowercase();
            let mapped = map_tool_name(&key);

            if mapped == Some("invoke_subagent") {
                let tool_id = field_str(Some(raw), "toolCallId");
                if tool_id.is_empty() {
                    return false;
                }
                let prompt = first_non_empty(&[
                    field_str(input, "prompt"),
                    field_str(input, "task"),
                    field_str(input, "instructions"),
                ]);
                let first_line: String = prompt
                    .split('\n')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .chars()
                    .take(72)
                    .collect();
                let description = first_non_empty(&[
                    field_str(input, "description"),
                    field_str(input, "role"),
                    title,
                    &first_line,
                ]);
                let subagent_type = first_non_empty(&[
                    field_str(input, "subagent_type"),
                    field_str(input, "subagentType"),
                    field_str(input, "type"),
                    field_str(input, "agent"),
                    AGENT_ID,
                ]);
                let model = field_str(input, "model");
                let background = input.and_then(|i| {
                    i.get("background")
                        .or_else(|| i.get("run_in_background"))
                        .and_then(Value::as_bool)
                });
                self.saw_output = true;
                self.subagent_ids.insert(tool_id.to_owned());
                actions.push(DriverAction::Emit(StreamEvent::SubagentStart {
                    id: tool_id.to_owned(),
                    description: Some(description),
                    subagent_type: Some(subagent_type),
                    prompt: (!prompt.is_empty()).then_some(prompt),
                    background,
                    model: (!model.is_empty()).then(|| model.to_owned()),
                    agent: Some(AGENT_ID.to_owned()),
                    extra: BTreeMap::new(),
                }));
                return true;
            }

            if mapped == Some("killshell") {
                let target = first_non_empty(&[
                    field_str(input, "id"),
                    field_str(input, "task_id"),
                    field_str(input, "taskId"),
                    field_str(input, "subagent_id"),
                    field_str(input, "subagentId"),
                    field_str(input, "tool_call_id"),
                    field_str(input, "toolCallId"),
                    field_str(input, "target"),
                    field_str(input, "shell_id"),
                ]);
                if !target.is_empty() && self.subagent_ids.remove(&target) {
                    actions.push(DriverAction::Emit(StreamEvent::SubagentStatus {
                        id: target,
                        status: "stopped".to_owned(),
                        summary: None,
                        agent: Some(AGENT_ID.to_owned()),
                        extra: BTreeMap::new(),
                    }));
                }
                return false;
            }
            return false;
        }

        if kind == "tool_call_update" {
            let tool_id = field_str(Some(raw), "toolCallId");
            if tool_id.is_empty() || !self.subagent_ids.contains(tool_id) {
                return false;
            }
            let status = field_str(Some(raw), "status").to_ascii_lowercase();
            let (output, _) = extract_tool_output(raw.get("content"), raw.get("rawOutput"));
            if matches!(
                status.as_str(),
                "completed" | "failed" | "cancelled" | "error"
            ) {
                let exit_code = raw
                    .pointer("/rawOutput/exit_code")
                    .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
                    .unwrap_or(0);
                let timed_out = raw
                    .pointer("/rawOutput/timed_out")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let is_error = raw
                    .pointer("/rawOutput/is_error")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let failed = status != "completed" || exit_code != 0 || timed_out || is_error;
                let launched = raw
                    .pointer("/rawOutput/launched")
                    .and_then(Value::as_bool)
                    .unwrap_or_else(|| is_grok_async_launched(&output));
                if !launched {
                    self.subagent_ids.remove(tool_id);
                }
                actions.push(DriverAction::Emit(StreamEvent::SubagentEnd {
                    id: tool_id.to_owned(),
                    output: Some(output.clone()),
                    error: Some(failed),
                    launched: Some(launched),
                    model: None,
                    agent: Some(AGENT_ID.to_owned()),
                    extra: BTreeMap::new(),
                }));
                if !launched {
                    let settled = if status == "cancelled" {
                        "stopped"
                    } else if failed {
                        "failed"
                    } else {
                        "completed"
                    };
                    actions.push(DriverAction::Emit(StreamEvent::SubagentStatus {
                        id: tool_id.to_owned(),
                        status: settled.to_owned(),
                        summary: (!output.is_empty()).then(|| take_last_chars(&output, 200)),
                        agent: Some(AGENT_ID.to_owned()),
                        extra: BTreeMap::new(),
                    }));
                }
                return true;
            }

            if !output.is_empty() {
                actions.push(DriverAction::Emit(StreamEvent::SubagentEvent {
                    id: tool_id.to_owned(),
                    event: json!({
                        "type": "delta",
                        "text": take_last_chars(&output, MAX_PROGRESS_CHARS),
                    }),
                    model: None,
                    agent: Some(AGENT_ID.to_owned()),
                    extra: BTreeMap::new(),
                }));
            } else {
                let title = field_str(Some(raw), "title");
                if !title.is_empty() {
                    actions.push(DriverAction::Emit(StreamEvent::SubagentEvent {
                        id: tool_id.to_owned(),
                        event: json!({ "type": "notice", "text": title }),
                        model: None,
                        agent: Some(AGENT_ID.to_owned()),
                        extra: BTreeMap::new(),
                    }));
                }
            }
            return true;
        }

        false
    }

    fn dispatch_event(&mut self, mut item: ParsedGrokEvent, actions: &mut Vec<DriverAction>) {
        if matches!(
            item.event,
            StreamEvent::Delta { .. } | StreamEvent::ToolStart(_) | StreamEvent::Thought { .. }
        ) {
            self.saw_output = true;
        }

        if let StreamEvent::TurnComplete(ref mut payload) = item.event {
            if self.turn_completed {
                return;
            }
            let total = self.tokens.total();
            if total > 0 {
                payload.total_tokens = Some(total);
                payload.usage = Some(self.tokens.detail.clone());
            }
            self.turn_completed = true;
        }

        if let StreamEvent::ToolStart(ref mut payload) = item.event {
            if let Some(tid) = payload.tool_id.as_deref().filter(|s| !s.is_empty()) {
                if let Some(cl) = item.checklist.take().filter(|s| !s.is_empty()) {
                    self.checklists.insert(tid.to_owned(), cl);
                }
            }
            relativize_tool_start(payload, &self.cwd);
        }

        if let StreamEvent::ToolEnd(ref mut payload) = item.event {
            if let Some(tid) = payload.tool_id.as_deref() {
                if let Some(checklist) = self.checklists.remove(tid) {
                    if payload.error != Some(true) {
                        payload.output = Some(checklist);
                    }
                }
            }
            if let Some(ref mut f) = payload.file {
                *f = relative_to_cwd(f, &self.cwd);
            }
        }

        if let StreamEvent::Delta { ref mut text, .. } = item.event {
            *text = self.text_state.format_delta(text, item.delta_group);
        }

        actions.push(DriverAction::Emit(item.event));
    }
}

/// Parses Grok `usage` and `end` events into `TokenCounts` (matches `providers/grok.js#usage`).
pub fn grok_usage(raw: &Value) -> Option<TokenCounts> {
    let kind = field_str(Some(raw), "type");
    if kind != "usage" && kind != "end" {
        return None;
    }
    let u = raw.get("usage").filter(|v| v.is_object())?;
    let fresh = num_u64(u.get("input_tokens").or_else(|| u.get("inputTokens")));
    let cached_input = num_u64(
        u.get("cache_read_input_tokens")
            .or_else(|| u.get("cacheReadTokens")),
    );
    let cache_write = num_u64(
        u.get("cache_creation_input_tokens")
            .or_else(|| u.get("cacheWriteTokens")),
    );
    let output = num_u64(u.get("output_tokens").or_else(|| u.get("outputTokens")));
    let input = fresh + cached_input + cache_write;
    if input + output == 0 {
        return None;
    }
    let is_final = kind == "end";
    let id = if is_final {
        None
    } else {
        raw.get("messageId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
    };
    Some(TokenCounts {
        id,
        is_final,
        input,
        output,
        detail: UsageDetail {
            fresh,
            cached_input,
            cache_write,
            cache_write_1h: None,
            output,
            peak_prompt: None,
            extra: BTreeMap::new(),
        },
    })
}

fn map_tool_name(key: &str) -> Option<&'static str> {
    match key {
        "run_terminal_command" | "run_terminal_cmd" | "shell" | "bash" => Some("bash"),
        "read_file" | "hashline_read" | "read" => Some("read_file"),
        "search_replace" | "hashline_edit" | "strreplace" | "write" | "write_file"
        | "edit_notebook" | "editnotebook" | "delete_file" | "delete" => Some("edit"),
        "grep" | "hashline_grep" => Some("grep"),
        "list_dir" => Some("list_dir"),
        "glob" => Some("glob"),
        "todo_write" | "todowrite" => Some("update_plan"),
        "web_search" | "websearch" | "x_search" | "xsearch" => Some("web_search"),
        "web_fetch" | "webfetch" => Some("web_fetch"),
        "spawn_subagent" | "task" => Some("invoke_subagent"),
        "get_command_or_subagent_output" | "wait_tasks" | "await" | "monitor" => Some("monitor"),
        "kill_command_or_subagent" | "kill_task" => Some("killshell"),
        "image_gen" | "image_edit" | "generateimage" => Some("generate_image"),
        "ask_user_question" | "askquestion" => Some("ask_question"),
        "enter_plan_mode" => Some("enterplanmode"),
        "exit_plan_mode" => Some("exitplanmode"),
        "scheduler_create" | "scheduler_delete" | "scheduler_list" => Some("schedule"),
        "search_tool" | "get_mcp_tools" | "getmcptools" => Some("toolsearch"),
        _ => None,
    }
}

fn first_file(input: Option<&Value>, locations: Option<&Value>) -> String {
    for key in [
        "target_file",
        "file_path",
        "filePath",
        "path",
        "notebook_path",
        "directory",
    ] {
        let v = field_str(input, key);
        if !v.is_empty() {
            return v.to_owned();
        }
    }
    if let Some(arr) = locations.and_then(Value::as_array) {
        for loc in arr {
            let p = field_str(Some(loc), "path");
            if !p.is_empty() {
                return p.to_owned();
            }
        }
    }
    String::new()
}

fn format_diff_from_blocks(content: Option<&Value>, raw_output: Option<&Value>) -> String {
    if let Some(blocks) = content.and_then(Value::as_array) {
        for block in blocks {
            if field_str(Some(block), "type") != "diff" {
                continue;
            }
            if let Some(details) = block.pointer("/_meta/details").and_then(Value::as_array) {
                if !details.is_empty() {
                    let mut parts: Vec<String> = Vec::new();
                    for item in details {
                        let before = field_str(Some(item), "context_before").replace("\r\n", "\n");
                        let before = before.strip_suffix('\n').unwrap_or(&before);
                        let after = field_str(Some(item), "context_after").replace("\r\n", "\n");
                        let after = after.strip_suffix('\n').unwrap_or(&after);
                        if !before.is_empty() {
                            for l in before.split('\n') {
                                parts.push(format!(" {l}"));
                            }
                        }
                        let chunk = edit_diff_strings(
                            Some(field_str(Some(item), "old_string")),
                            Some(field_str(Some(item), "new_string")),
                        );
                        if !chunk.is_empty() {
                            parts.push(chunk);
                        }
                        if !after.is_empty() {
                            for l in after.split('\n') {
                                parts.push(format!(" {l}"));
                            }
                        }
                    }
                    if !parts.is_empty() {
                        return parts.join("\n");
                    }
                }
            }
            let diff = edit_diff_strings(
                Some(field_str(Some(block), "oldText")),
                Some(field_str(Some(block), "newText")),
            );
            if !diff.is_empty() {
                return diff;
            }
        }
    }
    if let Some(applied) = raw_output
        .and_then(|o| o.get("EditsApplied"))
        .filter(|v| v.is_object())
    {
        if applied.get("old_string").and_then(Value::as_str).is_some()
            || applied.get("new_string").and_then(Value::as_str).is_some()
        {
            return edit_diff_strings(
                Some(field_str(Some(applied), "old_string")),
                Some(field_str(Some(applied), "new_string")),
            );
        }
    }
    String::new()
}

fn extract_tool_output(
    content: Option<&Value>,
    raw_output: Option<&Value>,
) -> (String, Vec<InlineImage>) {
    let mut inner_blocks: Vec<Value> = Vec::new();
    if let Some(blocks) = content.and_then(Value::as_array) {
        for block in blocks {
            if field_str(Some(block), "type") == "content" {
                if let Some(inner) = block.get("content").filter(|v| v.is_object()) {
                    inner_blocks.push(inner.clone());
                    continue;
                }
            }
            if !block.is_null() {
                inner_blocks.push(block.clone());
            }
        }
    }
    let inner_val = Value::Array(inner_blocks);
    let images = extract_inline_images(Some(&inner_val));
    let mut text_parts: Vec<&str> = Vec::new();
    if let Some(arr) = inner_val.as_array() {
        for block in arr {
            if field_str(Some(block), "type") == "text" {
                let t = field_str(Some(block), "text");
                if !t.is_empty() {
                    text_parts.push(t);
                }
            }
        }
    }
    let mut output = text_parts.join("\n");
    if output.is_empty() {
        if let Some(obj) = raw_output.filter(|v| v.is_object()) {
            let candidates = [
                obj.get("output_for_prompt"),
                obj.pointer("/FileContent/raw_output"),
                obj.pointer("/FileContent/content"),
                obj.pointer("/EditsApplied/tool_output_for_prompt_concise"),
                obj.pointer("/EditsApplied/tool_output_for_prompt"),
                obj.get("error"),
                obj.get("message"),
                obj.get("output"),
            ];
            for c in candidates {
                if let Some(s) = c.and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    output = s.to_owned();
                    break;
                }
            }
        } else if let Some(s) = raw_output.and_then(Value::as_str) {
            output = s.to_owned();
        }
    }
    (strip_vt(&output), images)
}

fn normalize_tool_call(raw: &Value) -> ParsedGrokEvent {
    let input = raw.get("rawInput").filter(|v| v.is_object());
    let title = field_str(Some(raw), "title");
    let raw_name = {
        let tn = field_str(Some(raw), "toolName");
        if !tn.is_empty() {
            tn
        } else if !title.is_empty() {
            title
        } else {
            "tool"
        }
    };
    let key = raw_name.to_ascii_lowercase();
    let mut name = map_tool_name(&key).unwrap_or(raw_name).to_owned();
    if key == "use_tool" || key == "callmcptool" {
        let tool = {
            let a = field_str(input, "tool_name");
            if !a.is_empty() {
                a
            } else {
                field_str(input, "name")
            }
        };
        if !tool.is_empty() {
            let server = {
                let a = field_str(input, "server");
                if !a.is_empty() {
                    a
                } else {
                    field_str(input, "server_name")
                }
            };
            name = if !server.is_empty() {
                format!("mcp__{server}__{tool}")
            } else {
                format!("mcp__grok__{tool}")
            };
        }
    }

    let file = first_file(input, raw.get("locations"));
    let tool_id = field_str(Some(raw), "toolCallId").to_owned();

    if name == "update_plan" {
        let todos = input
            .and_then(|i| i.get("todos").filter(|v| v.is_array()))
            .or_else(|| input.and_then(|i| i.get("steps").filter(|v| v.is_array())))
            .or_else(|| input.and_then(|i| i.get("items").filter(|v| v.is_array())));
        let checklist = todos.map(|t| steps_checklist(Some(t))).unwrap_or_default();
        let label = todos
            .map(|t| steps_label(Some(t)))
            .filter(|s| !s.is_empty())
            .or_else(|| (!title.is_empty()).then(|| title.to_owned()))
            .unwrap_or_else(|| "Todo".to_owned());
        let mut extra = BTreeMap::new();
        if !checklist.is_empty() {
            extra.insert("checklist".to_owned(), Value::String(checklist.clone()));
        }
        return ParsedGrokEvent {
            event: events::tool_start(ToolStartPayload {
                tool_id: Some(tool_id),
                name: "update_plan".to_owned(),
                command: Some(label),
                file: Some(String::new()),
                diff: Some(String::new()),
                output: (!checklist.is_empty()).then(|| checklist.clone()),
                agent: Some(AGENT_ID.to_owned()),
                extra,
                ..Default::default()
            }),
            delta_group: DeltaGroup::Stream,
            checklist: (!checklist.is_empty()).then_some(checklist),
        };
    }

    if name == "edit" {
        let old_str = input
            .and_then(|i| i.get("old_string").or_else(|| i.get("old_str")))
            .and_then(Value::as_str)
            .unwrap_or("");
        let new_str = input
            .and_then(|i| {
                i.get("new_string")
                    .or_else(|| i.get("new_str"))
                    .or_else(|| i.get("contents"))
                    .or_else(|| i.get("content"))
            })
            .and_then(Value::as_str)
            .unwrap_or("");
        let diff = {
            let d = edit_diff_strings(Some(old_str), Some(new_str));
            if !d.is_empty() {
                d
            } else {
                format_diff_from_blocks(raw.get("content"), None)
            }
        };
        let command = if !file.is_empty() {
            file.clone()
        } else {
            title.to_owned()
        };
        return wrap_simple(events::tool_start(ToolStartPayload {
            tool_id: Some(tool_id),
            name: "edit".to_owned(),
            command: Some(command),
            file: Some(file),
            diff: Some(diff),
            agent: Some(AGENT_ID.to_owned()),
            ..Default::default()
        }));
    }

    let target = tool_target(input);
    let command = match name.as_str() {
        "bash" => first_non_empty(&[field_str(input, "command"), target.as_str(), title]),
        "web_search" => first_non_empty(&[
            field_str(input, "query"),
            field_str(input, "search_term"),
            target.as_str(),
            title,
        ]),
        "web_fetch" => first_non_empty(&[field_str(input, "url"), target.as_str(), title]),
        "grep" => first_non_empty(&[
            field_str(input, "pattern"),
            field_str(input, "query"),
            target.as_str(),
            file.as_str(),
            title,
        ]),
        _ => first_non_empty(&[
            file.as_str(),
            field_str(input, "prompt"),
            field_str(input, "description"),
            field_str(input, "question"),
            target.as_str(),
            title,
        ]),
    };
    let summary = field_str(input, "description");
    let summary_opt = if !summary.is_empty() && command != summary {
        Some(summary.chars().take(200).collect())
    } else {
        None
    };
    let file_field = if name == "read_file" || name == "list_dir" {
        file
    } else {
        String::new()
    };

    wrap_simple(events::tool_start(ToolStartPayload {
        tool_id: Some(tool_id),
        name,
        command: Some(command),
        file: Some(file_field),
        diff: Some(String::new()),
        summary: summary_opt,
        agent: Some(AGENT_ID.to_owned()),
        ..Default::default()
    }))
}

/// Pure normalization of one `grok -p --output-format streaming-json` event
/// (matches `providers/grok.js#normalizeEvent`).
/// Returns `None` for benign/ignored events, or `Some(events)` for emitted events.
fn normalize_grok_events(raw: &Value) -> Option<Vec<ParsedGrokEvent>> {
    if !raw.is_object() {
        return None;
    }
    match field_str(Some(raw), "type") {
        "thought" => {
            let data = field_str(Some(raw), "data");
            (!data.is_empty()).then(|| vec![wrap_simple(events::thought(AGENT_ID, data))])
        }
        "text" => {
            let data = field_str(Some(raw), "data");
            (!data.is_empty()).then(|| {
                vec![ParsedGrokEvent {
                    event: events::delta(AGENT_ID, data),
                    delta_group: DeltaGroup::Stream,
                    checklist: None,
                }]
            })
        }
        "tool_call" => Some(vec![normalize_tool_call(raw)]),
        "tool_call_update" => {
            let tool_id = field_str(Some(raw), "toolCallId");
            if tool_id.is_empty() {
                return None;
            }
            let status = field_str(Some(raw), "status").to_ascii_lowercase();
            if status == "in_progress" {
                let (output, _) = extract_tool_output(raw.get("content"), raw.get("rawOutput"));
                if output.is_empty() {
                    return None;
                }
                return Some(vec![wrap_simple(events::tool_progress(
                    ToolProgressPayload {
                        tool_id: tool_id.to_owned(),
                        output: Some(take_last_chars(&output, MAX_PROGRESS_CHARS)),
                        agent: Some(AGENT_ID.to_owned()),
                        ..Default::default()
                    },
                ))]);
            }
            if matches!(
                status.as_str(),
                "completed" | "failed" | "cancelled" | "error"
            ) {
                let (output, images) =
                    extract_tool_output(raw.get("content"), raw.get("rawOutput"));
                let diff = format_diff_from_blocks(raw.get("content"), raw.get("rawOutput"));
                let diff_path = raw
                    .get("content")
                    .and_then(Value::as_array)
                    .and_then(|arr| {
                        arr.iter()
                            .find(|b| field_str(Some(b), "type") == "diff")
                            .map(|b| field_str(Some(b), "path"))
                    })
                    .unwrap_or("");
                let edits_path = raw
                    .pointer("/rawOutput/EditsApplied/absolute_path")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let loc_file = first_file(None, raw.get("locations"));
                let file = first_non_empty(&[loc_file.as_str(), diff_path, edits_path]);

                let exit_code = raw
                    .pointer("/rawOutput/exit_code")
                    .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
                    .unwrap_or(0);
                let timed_out = raw
                    .pointer("/rawOutput/timed_out")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let is_error = raw
                    .pointer("/rawOutput/is_error")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let failed = status != "completed" || exit_code != 0 || timed_out || is_error;

                return Some(vec![wrap_simple(events::tool_end(ToolEndPayload {
                    tool_id: Some(tool_id.to_owned()),
                    output: Some(output),
                    diff: Some(diff),
                    file: (!file.is_empty()).then_some(file),
                    images: (!images.is_empty()).then_some(images),
                    error: Some(failed),
                    agent: Some(AGENT_ID.to_owned()),
                    ..Default::default()
                }))]);
            }
            None
        }
        "plan" => {
            let entries = raw.get("entries");
            let checklist = steps_checklist(entries);
            if checklist.is_empty() {
                return None;
            }
            let label = {
                let l = steps_label(entries);
                if l.is_empty() {
                    "Plan".to_owned()
                } else {
                    l
                }
            };
            let mut extra = BTreeMap::new();
            extra.insert("checklist".to_owned(), Value::String(checklist.clone()));
            Some(vec![ParsedGrokEvent {
                event: events::tool_start(ToolStartPayload {
                    tool_id: Some("grok-plan-current".to_owned()),
                    name: "update_plan".to_owned(),
                    command: Some(label),
                    output: Some(checklist.clone()),
                    done: Some(true),
                    update: Some(true),
                    agent: Some(AGENT_ID.to_owned()),
                    extra,
                    ..Default::default()
                }),
                delta_group: DeltaGroup::Stream,
                checklist: Some(checklist),
            }])
        }
        "usage" => {
            let u = raw.get("usage").filter(|v| v.is_object())?;
            let context_tokens = num_u64(u.get("input_tokens"))
                + num_u64(u.get("cache_read_input_tokens"))
                + num_u64(u.get("cache_creation_input_tokens"))
                + num_u64(u.get("output_tokens"));
            (context_tokens > 0).then(|| {
                vec![wrap_simple(events::usage(
                    AGENT_ID,
                    Some(context_tokens),
                    None,
                    None,
                ))]
            })
        }
        "auto_compact_complete" | "auto_compact_end" => Some(vec![wrap_simple(
            events::context_reset(AGENT_ID, ContextResetKind::Native, None, None),
        )]),
        "max_turns_reached" => Some(vec![wrap_simple(events::notice(
            AGENT_ID,
            "Grok reached the maximum turn limit.",
        ))]),
        "end" => {
            let mut out = Vec::new();
            let sid = field_str(Some(raw), "sessionId");
            if !sid.is_empty() {
                out.push(wrap_simple(events::session(AGENT_ID, sid)));
            }
            let err = field_str(Some(raw), "error");
            if !err.is_empty() {
                out.push(ParsedGrokEvent {
                    event: events::delta(AGENT_ID, format!("Grok error: {err}")),
                    delta_group: DeltaGroup::Block,
                    checklist: None,
                });
            }
            let cost_usd = raw
                .get("total_cost_usd")
                .and_then(Value::as_f64)
                .filter(|c| c.is_finite() && *c > 0.0);
            out.push(wrap_simple(StreamEvent::TurnComplete(Box::new(
                TurnCompletePayload {
                    agent: Some(AGENT_ID.to_owned()),
                    cost_usd,
                    ..Default::default()
                },
            ))));
            Some(out)
        }
        "error" => {
            let msg = {
                let m = field_str(Some(raw), "message");
                if m.is_empty() {
                    "request failed"
                } else {
                    m
                }
            };
            Some(vec![ParsedGrokEvent {
                event: events::delta(AGENT_ID, format!("Grok error: {msg}")),
                delta_group: DeltaGroup::Block,
                checklist: None,
            }])
        }
        "available_commands" | "auto_compact_start" => None,
        _ => None,
    }
}

fn wrap_simple(event: StreamEvent) -> ParsedGrokEvent {
    ParsedGrokEvent {
        event,
        delta_group: DeltaGroup::Stream,
        checklist: None,
    }
}

fn first_non_empty(items: &[&str]) -> String {
    items
        .iter()
        .copied()
        .find(|s| !s.is_empty())
        .unwrap_or("")
        .to_owned()
}

fn num_u64(v: Option<&Value>) -> u64 {
    v.and_then(Value::as_u64)
        .or_else(|| {
            v.and_then(Value::as_f64)
                .filter(|f| f.is_finite() && *f >= 0.0)
                .map(|f| f as u64)
        })
        .unwrap_or(0)
}

fn relativize_tool_start(payload: &mut ToolStartPayload, cwd: &str) {
    if cwd.is_empty() {
        return;
    }
    if let Some(ref mut f) = payload.file {
        *f = relative_to_cwd(f, cwd);
    }
    if let Some(ref mut c) = payload.command {
        *c = relative_to_cwd(c, cwd);
    }
}

fn is_grok_async_launched(output: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)async agent launched|running in the background|running in background|subagent launched").unwrap()
    })
    .is_match(output)
}

fn is_grok_signed_out(line: &str) -> bool {
    if is_signed_out_stderr(line) {
        return true;
    }
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)not authenticated|not logged in|please log in|authentication required|run.*grok login|invalid api key|unauthorized",
        )
        .unwrap()
    })
    .is_match(line)
}

fn is_network_error(line: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|ERR_NETWORK|UND_ERR_CONNECT_TIMEOUT)\b|fetch failed|getaddrinfo|socket hang up|network error|connection (?:refused|reset|timed out)|could not resolve host|failed to connect").unwrap()
    })
    .is_match(line)
}

fn strip_leading_error_prefix(s: &str) -> &str {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"(?i)^error:\s*").unwrap());
    match re.find(s) {
        Some(m) => &s[m.end()..],
        None => s,
    }
}

fn take_last_chars(s: &str, max_chars: usize) -> String {
    let count = s.chars().count();
    if count <= max_chars {
        s.to_owned()
    } else {
        s.chars().skip(count - max_chars).collect()
    }
}

fn silent_turn_message(
    agent: &str,
    code: i32,
    unrecognized_lines: usize,
    diagnostic: &str,
) -> Option<String> {
    if !diagnostic.trim().is_empty() {
        return None;
    }
    if unrecognized_lines > 0 {
        return Some(format!(
            "{agent} emitted {unrecognized_lines} JSON event(s) that could not be rendered."
        ));
    }
    if code != 0 {
        return Some(format!("{agent} exited with code {code}."));
    }
    None
}

#[cfg(test)]
mod tests {
    use clanker_protocol::StartTurnCommand;
    use serde_json::json;

    use super::*;

    fn emit_events(actions: Vec<DriverAction>) -> Vec<Value> {
        actions
            .into_iter()
            .filter_map(|a| match a {
                DriverAction::Emit(ev) => Some(serde_json::to_value(ev).unwrap()),
                _ => None,
            })
            .collect()
    }

    fn base_req() -> DriverTurnRequest {
        DriverTurnRequest {
            chat_id: "chat-grok-1".to_owned(),
            turn_id: Some("turn-1".to_owned()),
            cmd: StartTurnCommand {
                agent: "grok".to_owned(),
                prompt: "update the changelog".to_owned(),
                cwd: "/repo".to_owned(),
                attachments: Vec::new(),
                attachments_dir: None,
                knowledge_dirs: Vec::new(),
                model: Some("grok-4.7".to_owned()),
                effort: Some("high".to_owned()),
                resume: Some("01a2369d-8257-74c3-829a-8692fb4776ec".to_owned()),
                fresh_prompt: Some("fresh prompt".to_owned()),
                permission_mode: Some(PermissionMode::FullAccess),
                interactive: None,
                plan_mode: Some(false),
                session_name: None,
                compact: None,
                auto_compact: None,
                keep_agy_warm: None,
                agy_idle_ms: None,
                codex_idle_ms: None,
                prompt_reactions: None,
                codex_command: None,
                codex_command_args: Vec::new(),
                acp_command: None,
                acp_command_args: Vec::new(),
                acp_client_capabilities: None,
                attempt: None,
                account_id: None,
                env: BTreeMap::from([("XAI_API_KEY".to_owned(), "xai-test-key".to_owned())]),
                binary_path: Some("/usr/bin/grok".to_owned()),
                agy_home: None,
                session_dir: None,
                workspace_roots: None,
            },
        }
    }

    #[test]
    fn builds_spawn_spec_matching_grok_js_command_for() {
        let req = base_req();
        let spec = GrokDriver::build_spawn_spec(&req);
        assert_eq!(spec.command, "/usr/bin/grok");
        assert_eq!(spec.input, "update the changelog\n");
        assert!(!spec.keep_stdin_open);
        assert_eq!(
            spec.args,
            vec![
                "-p",
                "--output-format",
                "streaming-json",
                "--no-auto-update",
                "-m",
                "grok-4.7",
                "--reasoning-effort",
                "high",
                "--resume",
                "01a2369d-8257-74c3-829a-8692fb4776ec",
                "--cwd",
                "/repo",
                "--always-approve",
            ]
        );
        assert_eq!(
            spec.env.get("XAI_API_KEY").map(String::as_str),
            Some("xai-test-key")
        );
        assert_eq!(
            spec.env.get("CLANKER_CHAT_ID").map(String::as_str),
            Some("chat-grok-1")
        );

        // Plan mode overrides permissionMode and omits --always-approve.
        let mut plan_req = base_req();
        plan_req.cmd.plan_mode = Some(true);
        plan_req.cmd.model = Some("grok".to_owned());
        plan_req.cmd.effort = None;
        plan_req.cmd.resume = None;
        let plan_spec = GrokDriver::build_spawn_spec(&plan_req);
        assert!(plan_spec.args.contains(&"--permission-mode".to_owned()));
        assert!(plan_spec.args.contains(&"plan".to_owned()));
        assert!(!plan_spec.args.contains(&"--always-approve".to_owned()));
        assert!(!plan_spec.args.contains(&"-m".to_owned()));

        // Ask mode maps to --permission-mode acceptEdits.
        let mut ask_req = base_req();
        ask_req.cmd.plan_mode = Some(false);
        ask_req.cmd.permission_mode = Some(PermissionMode::Ask);
        let ask_spec = GrokDriver::build_spawn_spec(&ask_req);
        let idx = ask_spec
            .args
            .iter()
            .position(|a| a == "--permission-mode")
            .unwrap();
        assert_eq!(ask_spec.args[idx + 1], "acceptEdits");
    }

    #[test]
    fn normalizes_streaming_json_thoughts_tools_diffs_progress_usage_and_end() {
        let mut driver = GrokDriver::new();
        let req = base_req();
        let _ = driver.start_turn(&req).unwrap();
        assert!(driver.is_active());

        // Thought & text
        let t_evs = emit_events(
            driver.feed_stdout(&json!({ "type": "thought", "data": "Checking file" }).to_string()),
        );
        assert_eq!(
            t_evs,
            vec![json!({ "type": "thought", "text": "Checking file", "agent": "grok" })]
        );

        let d_evs = emit_events(
            driver.feed_stdout(&json!({ "type": "text", "data": "Done." }).to_string()),
        );
        assert_eq!(
            d_evs,
            vec![json!({ "type": "delta", "text": "Done.", "model": "grok", "agent": "grok" })]
        );

        // read_file (relativized against /repo)
        let read_evs = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "tool_call",
                    "toolCallId": "c1",
                    "title": "read_file",
                    "kind": "read",
                    "status": "pending",
                    "toolName": "read_file",
                    "rawInput": { "target_file": "/repo/a.js" },
                    "content": [],
                    "locations": []
                })
                .to_string(),
            ),
        );
        assert_eq!(read_evs[0]["type"], "tool_start");
        assert_eq!(read_evs[0]["name"], "read_file");
        assert_eq!(read_evs[0]["file"], "a.js");
        assert_eq!(read_evs[0]["command"], "a.js");

        // run_terminal_command + live progress + completion
        let bash_start = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "tool_call",
                    "toolCallId": "c2",
                    "title": "run_terminal_command",
                    "kind": "execute",
                    "status": "pending",
                    "toolName": "run_terminal_command",
                    "rawInput": { "command": "echo grok-ok", "description": "Print grok-ok" }
                })
                .to_string(),
            ),
        );
        assert_eq!(bash_start[0]["name"], "bash");
        assert_eq!(bash_start[0]["command"], "echo grok-ok");
        assert_eq!(bash_start[0]["summary"], "Print grok-ok");

        let bash_prog = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "tool_call_update",
                    "toolCallId": "c2",
                    "status": "in_progress",
                    "content": [{ "type": "content", "content": { "type": "text", "text": "\x1b[32mgrok-ok\x1b[0m\n" } }],
                    "rawOutput": { "type": "Bash", "output_for_prompt": "grok-ok\n", "exit_code": 0 }
                })
                .to_string(),
            ),
        );
        assert_eq!(
            bash_prog,
            vec![
                json!({ "type": "tool_progress", "toolId": "c2", "output": "grok-ok\n", "agent": "grok" })
            ]
        );

        let bash_end = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "tool_call_update",
                    "toolCallId": "c2",
                    "status": "completed",
                    "content": [{ "type": "content", "content": { "type": "text", "text": "grok-ok\n" } }],
                    "rawOutput": { "type": "Bash", "exit_code": 0 }
                })
                .to_string(),
            ),
        );
        assert_eq!(bash_end[0]["type"], "tool_end");
        assert_eq!(bash_end[0]["error"], false);
        assert_eq!(bash_end[0]["output"], "grok-ok\n");

        // search_replace + rich diff block
        let edit_start = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "tool_call",
                    "toolCallId": "c3",
                    "title": "search_replace",
                    "kind": "edit",
                    "toolName": "search_replace",
                    "rawInput": { "file_path": "/repo/a.txt", "old_string": "beta", "new_string": "BETA" }
                })
                .to_string(),
            ),
        );
        assert_eq!(edit_start[0]["name"], "edit");
        assert_eq!(edit_start[0]["file"], "a.txt");
        assert!(edit_start[0]["diff"].as_str().unwrap().contains("-beta"));
        assert!(edit_start[0]["diff"].as_str().unwrap().contains("+BETA"));

        let edit_end = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "tool_call_update",
                    "toolCallId": "c3",
                    "status": "completed",
                    "content": [{
                        "type": "diff",
                        "path": "/repo/a.txt",
                        "oldText": "beta",
                        "newText": "BETA",
                        "_meta": { "details": [{ "old_string": "beta", "new_string": "BETA", "context_before": "alpha\n", "context_after": "gamma\n" }] }
                    }]
                })
                .to_string(),
            ),
        );
        assert_eq!(edit_end[0]["type"], "tool_end");
        assert_eq!(edit_end[0]["file"], "a.txt");
        let diff_str = edit_end[0]["diff"].as_str().unwrap();
        assert!(diff_str.contains(" alpha"));
        assert!(diff_str.contains("-beta"));
        assert!(diff_str.contains("+BETA"));
        assert!(diff_str.contains(" gamma"));

        // Usage + End (session + turn_complete + costUsd + totalTokens)
        let usage_evs = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "usage",
                    "messageId": "m-1",
                    "usage": { "input_tokens": 459, "output_tokens": 85, "cache_read_input_tokens": 19456, "cache_creation_input_tokens": 0 }
                })
                .to_string(),
            ),
        );
        assert!(usage_evs
            .iter()
            .any(|e| e["type"] == "token_usage" && e["totalTokens"] == 20000));
        assert!(usage_evs
            .iter()
            .any(|e| e["type"] == "usage" && e["contextTokens"] == 20000));

        let end_evs = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "end",
                    "stopReason": "end_turn",
                    "sessionId": "sess-123",
                    "total_cost_usd": 0.038072,
                    "usage": { "input_tokens": 11431, "cache_read_input_tokens": 28032, "cache_creation_input_tokens": 0, "output_tokens": 199 }
                })
                .to_string(),
            ),
        );
        assert!(end_evs
            .iter()
            .any(|e| e["type"] == "session" && e["sessionId"] == "sess-123"));
        let tc = end_evs
            .iter()
            .find(|e| e["type"] == "turn_complete")
            .unwrap();
        assert_eq!(tc["agent"], "grok");
        assert_eq!(tc["costUsd"], 0.038072);
        assert_eq!(tc["totalTokens"], 39662);
        assert!(!driver.is_active());
    }

    #[test]
    fn handles_mcp_tools_plan_compaction_and_errors() {
        let mut driver = GrokDriver::new();
        let _ = driver.start_turn(&base_req()).unwrap();

        let mcp = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "tool_call",
                    "toolCallId": "m1",
                    "toolName": "use_tool",
                    "rawInput": { "server": "github", "tool_name": "list_issues", "query": "bug" }
                })
                .to_string(),
            ),
        );
        assert_eq!(mcp[0]["name"], "mcp__github__list_issues");

        let plan = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "plan",
                    "entries": [
                        { "content": "Inspect", "status": "completed" },
                        { "content": "Implement", "status": "in_progress" }
                    ]
                })
                .to_string(),
            ),
        );
        assert_eq!(plan[0]["type"], "tool_start");
        assert_eq!(plan[0]["name"], "update_plan");
        assert_eq!(plan[0]["done"], true);
        assert_eq!(plan[0]["update"], true);
        assert!(plan[0]["output"].as_str().unwrap().contains("✓ Inspect"));

        let compact = emit_events(
            driver.feed_stdout(&json!({ "type": "auto_compact_complete" }).to_string()),
        );
        assert_eq!(compact[0]["type"], "context_reset");
        assert_eq!(compact[0]["kind"], "native");

        let max_turns =
            emit_events(driver.feed_stdout(&json!({ "type": "max_turns_reached" }).to_string()));
        assert_eq!(max_turns[0]["type"], "notice");

        let err = emit_events(
            driver.feed_stdout(&json!({ "type": "error", "message": "rate limited" }).to_string()),
        );
        assert_eq!(err[0]["type"], "delta");
        assert!(err[0]["text"]
            .as_str()
            .unwrap()
            .contains("Grok error: rate limited"));

        // Benign ignored events produce zero actions.
        assert!(driver
            .feed_stdout(
                &json!({ "type": "available_commands", "tools": ["read_file"] }).to_string()
            )
            .is_empty());
        assert!(driver
            .feed_stdout(&json!({ "type": "auto_compact_start" }).to_string())
            .is_empty());
    }

    #[test]
    fn reports_sign_in_failure_and_resume_retry_cleanly() {
        // 1. Sign-in failure on stderr + non-zero exit
        let mut driver = GrokDriver::new();
        let mut req = base_req();
        req.cmd.resume = None;
        let _ = driver.start_turn(&req).unwrap();
        let _ = driver.feed_stderr("You are not authenticated. Please run `grok login --oauth`.");
        let done = emit_events(driver.finish(DriverFinish {
            exit_code: Some(1),
            signal: None,
        }));
        assert!(done.iter().any(|e| e["type"] == "delta"
            && e["text"]
                .as_str()
                .unwrap()
                .contains("Grok error: Not signed in.")));
        assert_eq!(
            done.iter().filter(|e| e["type"] == "turn_complete").count(),
            1
        );

        // 2. Resume failure triggers immediate fresh retry without resume
        let mut driver2 = GrokDriver::new();
        let _ = driver2.start_turn(&base_req()).unwrap();
        let actions = driver2.feed_stderr("Error: No session found for id");
        assert!(actions.iter().any(|a| matches!(a, DriverAction::KillChild)));
        assert!(actions.iter().any(|a| matches!(
            a,
            DriverAction::Emit(StreamEvent::ContextReset {
                kind: ContextResetKind::Resume,
                ..
            })
        )));
        let retry_req = actions
            .iter()
            .find_map(|a| match a {
                DriverAction::ScheduleRetry {
                    delay_ms: 0,
                    request,
                } => Some(request),
                _ => None,
            })
            .expect("expected immediate resume retry");
        assert_eq!(retry_req.cmd.resume, None);
        assert_eq!(retry_req.cmd.prompt, "fresh prompt");
    }

    #[test]
    fn plain_text_stdout_and_failed_exit_code_tool_end() {
        let mut driver = GrokDriver::new();
        let _ = driver.start_turn(&base_req()).unwrap();

        let plain = emit_events(driver.feed_stdout("Plain text fallback line"));
        assert_eq!(plain[0]["type"], "delta");
        assert_eq!(plain[0]["text"], "Plain text fallback line");

        let failed_tool = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "tool_call_update",
                    "toolCallId": "c-fail",
                    "status": "completed",
                    "rawOutput": { "exit_code": 2, "error": "boom" }
                })
                .to_string(),
            ),
        );
        assert_eq!(failed_tool[0]["type"], "tool_end");
        assert_eq!(failed_tool[0]["error"], true);
        assert_eq!(failed_tool[0]["output"], "boom");
    }

    #[test]
    fn spawn_subagent_and_kill_emit_first_class_subagent_events() {
        let mut driver = GrokDriver::new();
        let _ = driver.start_turn(&base_req()).unwrap();

        // spawn_subagent emits subagent_start and suppresses duplicate tool_start
        let start = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "tool_call",
                    "toolCallId": "sub-1",
                    "toolName": "spawn_subagent",
                    "rawInput": {
                        "description": "Explore auth flow",
                        "subagent_type": "researcher",
                        "prompt": "Find every JWT verifier"
                    }
                })
                .to_string(),
            ),
        );
        assert_eq!(start.len(), 1);
        assert_eq!(start[0]["type"], "subagent_start");
        assert_eq!(start[0]["id"], "sub-1");
        assert_eq!(start[0]["description"], "Explore auth flow");
        assert_eq!(start[0]["subagentType"], "researcher");
        assert_eq!(start[0]["prompt"], "Find every JWT verifier");
        assert_eq!(start[0]["agent"], "grok");

        // tool_call_update in_progress emits subagent_event and suppresses tool_progress
        let prog = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "tool_call_update",
                    "toolCallId": "sub-1",
                    "status": "in_progress",
                    "rawOutput": { "output": "Scanned 4 files" }
                })
                .to_string(),
            ),
        );
        assert_eq!(prog.len(), 1);
        assert_eq!(prog[0]["type"], "subagent_event");
        assert_eq!(prog[0]["id"], "sub-1");
        assert_eq!(prog[0]["event"]["type"], "delta");
        assert_eq!(prog[0]["event"]["text"], "Scanned 4 files");

        // tool_call_update completed emits subagent_end + subagent_status and suppresses tool_end
        let end = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "tool_call_update",
                    "toolCallId": "sub-1",
                    "status": "completed",
                    "content": [{ "type": "text", "text": "Found 2 JWT verifiers" }]
                })
                .to_string(),
            ),
        );
        assert_eq!(end.len(), 2);
        assert_eq!(end[0]["type"], "subagent_end");
        assert_eq!(end[0]["id"], "sub-1");
        assert_eq!(end[0]["output"], "Found 2 JWT verifiers");
        assert_eq!(end[0]["error"], false);
        assert_eq!(end[0]["launched"], false);
        assert_eq!(end[1]["type"], "subagent_status");
        assert_eq!(end[1]["id"], "sub-1");
        assert_eq!(end[1]["status"], "completed");

        // task + kill_command_or_subagent emits subagent_status("stopped")
        let task_start = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "tool_call",
                    "toolCallId": "sub-2",
                    "toolName": "task",
                    "rawInput": { "prompt": "Long running scan\nwith details" }
                })
                .to_string(),
            ),
        );
        assert_eq!(task_start[0]["type"], "subagent_start");
        assert_eq!(task_start[0]["description"], "Long running scan");
        assert_eq!(task_start[0]["subagentType"], "grok");

        let kill_evs = emit_events(
            driver.feed_stdout(
                &json!({
                    "type": "tool_call",
                    "toolCallId": "kill-1",
                    "toolName": "kill_command_or_subagent",
                    "rawInput": { "subagent_id": "sub-2" }
                })
                .to_string(),
            ),
        );
        assert!(kill_evs.iter().any(|e| e["type"] == "subagent_status"
            && e["id"] == "sub-2"
            && e["status"] == "stopped"));
    }
}
