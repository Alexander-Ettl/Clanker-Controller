use std::collections::{BTreeMap, HashSet};
use std::sync::OnceLock;

use clanker_protocol::events::{
    ApprovalRequiredPayload, ToolEndPayload, ToolProgressPayload, ToolStartPayload,
    TurnCompletePayload,
};
use clanker_protocol::{InlineImage, JsonRpcId, QuestionItem, StreamEvent, UsageDetail};
use regex_lite::Regex;
use serde_json::{json, Value};

use crate::codex::diff::CodexDiffState;
use crate::common::diff::{basename_any, relative_to_cwd};
use crate::common::events::{
    approval_required, delta, notice, provider_notice, question_required, session, thought,
    token_usage, tool_end, tool_progress, tool_start, turn_complete, usage,
};
use crate::common::text::strip_vt;
use crate::common::tools::{
    at, external_result_url, extract_inline_images, extract_result_text, field_str,
    steps_checklist, steps_label, tool_target,
};
use crate::common::usage::{token_counts_of, TokenAccumulator};

pub const CODEX_AGENT: &str = "codex";

/// Supported bidirectional App Server server->client request methods.
pub const APP_SERVER_APPROVAL_METHODS: &[&str] = &[
    "item/commandExecution/requestApproval",
    "item/fileChange/requestApproval",
    "item/permissions/requestApproval",
    "mcpServer/elicitation/request",
    "execCommandApproval",
    "applyPatchApproval",
];

pub const APP_SERVER_QUESTION_METHOD: &str = "item/tool/requestUserInput";

pub fn is_supported_app_server_request(method: &str) -> bool {
    method == APP_SERVER_QUESTION_METHOD || APP_SERVER_APPROVAL_METHODS.contains(&method)
}

/// Unwraps Codex's Windows PowerShell wrapper (`"<powershell.exe>" -Command '<cmd>'` -> `<cmd>`).
pub fn unwrap_powershell_command(command: &str) -> String {
    static PS_RE: OnceLock<Regex> = OnceLock::new();
    let re = PS_RE.get_or_init(|| {
        Regex::new(r#"(?i)^"[^"]*powershell\.exe"\s+-Command\s+'((?s:.*))'$"#).unwrap()
    });
    if let Some(caps) = re.captures(command) {
        if let Some(inner) = caps.get(1) {
            return inner.as_str().to_owned();
        }
    }
    command.to_owned()
}

/// Tracks paragraph-break transitions for Codex deltas, matching `StreamEngine` both in live
/// turn mode (`start_turn` / `reset_turn`) and in raw line-replay mode (`provider-fixtures`).
#[derive(Debug, Default, Clone)]
pub struct CodexTextState {
    turn_initialized: bool,
    block_count: u64,
    last_key: Option<String>,
    had_text: bool,
}

impl CodexTextState {
    pub fn reset_for_turn(&mut self, recovering: bool) {
        self.turn_initialized = true;
        self.block_count = 0;
        if !recovering {
            self.had_text = false;
        }
        self.last_key = self.had_text.then(|| "retry".to_owned());
    }

    pub fn had_text(&self) -> bool {
        self.had_text
    }

    pub fn format_delta(&mut self, text: &str, block: bool) -> String {
        let key = if block {
            if self.turn_initialized {
                self.block_count += 1;
                format!("block-{}", self.block_count)
            } else {
                // Matches `new StreamEngine()` raw `consumeLine` replay where `this.blockCount`
                // starts `undefined` (`++undefined` -> `NaN` -> `"block-NaN"`).
                "block-NaN".to_owned()
            }
        } else {
            "stream".to_owned()
        };
        let out = if self.last_key.is_some()
            && self.last_key.as_deref() != Some(key.as_str())
            && self.had_text
        {
            format!("\n\n{text}")
        } else {
            text.to_owned()
        };
        self.last_key = Some(key);
        self.had_text = true;
        out
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct CodexTurnBase {
    input_tokens: i64,
    cached_input_tokens: i64,
    cache_write_input_tokens: i64,
    output_tokens: i64,
    total_tokens: i64,
}

/// Tracks Codex token usage across both `codex exec` (`turn.completed`) and `app-server`
/// (`thread/tokenUsage/updated` with thread-base delta & `peakPrompt` preserved across retries).
#[derive(Debug, Default, Clone)]
pub struct CodexTokenState {
    acc: TokenAccumulator,
    turn_base: Option<CodexTurnBase>,
    peak_prompt: u64,
}

impl CodexTokenState {
    pub fn reset(&mut self) {
        self.acc.reset();
        self.turn_base = None;
        self.peak_prompt = 0;
    }

    pub fn total(&self) -> u64 {
        self.acc.total()
    }

    /// Processes `codex exec` raw JSON usage (`turn.completed`).
    pub fn apply_exec_raw(&mut self, raw: &Value) -> Option<StreamEvent> {
        let counts = token_counts_of(raw)?;
        let (input, output, total) = self.acc.apply(counts)?;
        Some(token_usage(CODEX_AGENT, input, output, total))
    }

    /// Processes `app-server` `thread/tokenUsage/updated` notification params.
    pub fn apply_app_server_usage(&mut self, params: &Value) -> Vec<StreamEvent> {
        let mut events = Vec::new();
        let usage_obj = params.get("tokenUsage");
        let last = usage_obj.and_then(|u| u.get("last"));
        let total = usage_obj.and_then(|u| u.get("total"));

        let context_window = num_u64(usage_obj.and_then(|u| u.get("modelContextWindow")));
        let last_total = num_u64(last.and_then(|l| l.get("totalTokens")));
        if context_window > 0 && last_total > 0 {
            events.push(usage(
                CODEX_AGENT,
                Some(last_total),
                Some(context_window),
                None,
            ));
        }

        let total_tokens_all = num_i64(total.and_then(|t| t.get("totalTokens")));
        if total_tokens_all > 0 {
            let take =
                |obj: Option<&Value>, key: &str| -> i64 { num_i64(obj.and_then(|o| o.get(key))) };
            let base = *self.turn_base.get_or_insert_with(|| CodexTurnBase {
                input_tokens: take(total, "inputTokens") - take(last, "inputTokens"),
                cached_input_tokens: take(total, "cachedInputTokens")
                    - take(last, "cachedInputTokens"),
                cache_write_input_tokens: take(total, "cacheWriteInputTokens")
                    - take(last, "cacheWriteInputTokens"),
                output_tokens: take(total, "outputTokens") - take(last, "outputTokens"),
                total_tokens: take(total, "totalTokens") - take(last, "totalTokens"),
            });

            let turn_input = (take(total, "inputTokens") - base.input_tokens).max(0) as u64;
            let turn_cached =
                (take(total, "cachedInputTokens") - base.cached_input_tokens).max(0) as u64;
            let turn_cache_write = (take(total, "cacheWriteInputTokens")
                - base.cache_write_input_tokens)
                .max(0) as u64;
            let turn_output = (take(total, "outputTokens") - base.output_tokens).max(0) as u64;
            let turn_total = (take(total, "totalTokens") - base.total_tokens).max(0) as u64;

            let last_input = take(last, "inputTokens").max(0) as u64;
            self.peak_prompt = self.peak_prompt.max(last_input);

            let fresh = turn_input
                .saturating_sub(turn_cached)
                .saturating_sub(turn_cache_write);
            let detail = UsageDetail {
                fresh,
                cached_input: turn_cached,
                cache_write: turn_cache_write,
                cache_write_1h: None,
                output: turn_output,
                peak_prompt: Some(self.peak_prompt),
                extra: BTreeMap::new(),
            };
            self.acc.input = turn_input;
            self.acc.output = turn_output;
            self.acc.last_id = None;
            self.acc.detail = detail;
            events.push(token_usage(
                CODEX_AGENT,
                turn_input,
                turn_output,
                turn_total,
            ));
        }
        events
    }

    pub fn attach_to_turn_complete(&self, payload: &mut TurnCompletePayload) {
        let total = self.acc.total();
        if total > 0 {
            payload.total_tokens = Some(total);
            payload.usage = Some(self.acc.detail.clone());
        }
    }
}

/// Normalized Codex event together with dispatch directives (paragraph block, fallback card, diffs).
#[derive(Debug, Clone)]
pub struct NormalizedCodexEvent {
    pub event: StreamEvent,
    pub block: bool,
    pub fallback: bool,
    pub fallback_start: Option<StreamEvent>,
    pub changes: Option<Vec<Value>>,
    pub collab_item: Option<Value>,
}

impl NormalizedCodexEvent {
    fn simple(event: StreamEvent) -> Self {
        Self {
            event,
            block: false,
            fallback: false,
            fallback_start: None,
            changes: None,
            collab_item: None,
        }
    }

    fn block(event: StreamEvent) -> Self {
        Self {
            event,
            block: true,
            fallback: false,
            fallback_start: None,
            changes: None,
            collab_item: None,
        }
    }
}

/// Normalizes a `codex exec --json` JSON object (or an `__appServer: true` envelope).
pub fn normalize_codex_value(raw: &Value) -> Option<NormalizedCodexEvent> {
    if raw
        .get("__appServer")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        let method = field_str(Some(raw), "method");
        let params = raw.get("params").cloned().unwrap_or_else(|| json!({}));
        if let Some(req) = raw.get("request") {
            if let Some(id_val) = req.get("id") {
                if let Ok(id) = serde_json::from_value::<JsonRpcId>(id_val.clone()) {
                    return normalize_app_server_request(&id, method, &params);
                }
            }
        }
        return normalize_app_server_notification(method, &params);
    }

    let raw_type = field_str(Some(raw), "type");

    // Top-level stream error (`Reconnecting` -> notice, otherwise provider_notice).
    if raw_type == "error" {
        let msg = first_non_empty(&[
            field_str(Some(raw), "message"),
            at(raw.pointer("/error/message")),
        ])
        .trim();
        if msg.is_empty() {
            return None;
        }
        if is_reconnecting_prefix(msg) {
            return Some(NormalizedCodexEvent::simple(StreamEvent::Notice {
                text: msg.to_owned(),
                kind: Some("reconnecting".to_owned()),
                detail: None,
                agent: Some(CODEX_AGENT.to_owned()),
                extra: BTreeMap::new(),
            }));
        }
        return Some(NormalizedCodexEvent::simple(provider_notice(
            CODEX_AGENT,
            msg,
            Some(true),
            None,
        )));
    }

    if !(raw_type.starts_with("thread.")
        || raw_type.starts_with("turn.")
        || raw_type.starts_with("item."))
    {
        return None;
    }

    if raw_type == "thread.started" {
        let thread_id = field_str(Some(raw), "thread_id");
        return (!thread_id.is_empty())
            .then(|| NormalizedCodexEvent::simple(session(CODEX_AGENT, thread_id)));
    }
    if raw_type == "turn.completed" {
        return Some(NormalizedCodexEvent::simple(turn_complete(CODEX_AGENT)));
    }
    if raw_type == "turn.failed" {
        let msg = at(raw.pointer("/error/message"));
        let detail = if msg.is_empty() { "turn failed" } else { msg };
        return Some(NormalizedCodexEvent::simple(delta(
            CODEX_AGENT,
            format!("Codex error: {detail}"),
        )));
    }

    let item = raw.get("item");
    let item_type = field_str(item, "type");
    let item_id = field_str(item, "id");

    match item_type {
        "reasoning" if raw_type == "item.completed" => {
            let text = field_str(item, "text");
            (!text.is_empty()).then(|| NormalizedCodexEvent::simple(thought(CODEX_AGENT, text)))
        }
        "agent_message" if raw_type == "item.completed" => {
            let text = field_str(item, "text");
            (!text.is_empty()).then(|| NormalizedCodexEvent::block(delta(CODEX_AGENT, text)))
        }
        "command_execution" => {
            let command = unwrap_powershell_command(field_str(item, "command"));
            if raw_type == "item.started" {
                Some(NormalizedCodexEvent::simple(tool_start(ToolStartPayload {
                    tool_id: Some(item_id.to_owned()),
                    name: "bash".to_owned(),
                    command: Some(command),
                    file: Some(String::new()),
                    agent: Some(CODEX_AGENT.to_owned()),
                    ..Default::default()
                })))
            } else {
                let exit_val = item.and_then(|v| v.get("exit_code"));
                let is_nonzero_number = exit_val.and_then(Value::as_f64).is_some_and(|n| n != 0.0);
                let exit_code = exit_val.and_then(|v| {
                    v.as_i64().map(|i| i as i32).or_else(|| {
                        v.as_f64()
                            .filter(|f| f.is_finite() && f.fract() == 0.0)
                            .map(|f| f as i32)
                    })
                });
                Some(NormalizedCodexEvent::simple(tool_end(ToolEndPayload {
                    tool_id: Some(item_id.to_owned()),
                    output: Some(field_str(item, "aggregated_output").to_owned()),
                    error: Some(is_nonzero_number),
                    exit_code,
                    diff: Some(String::new()),
                    agent: Some(CODEX_AGENT.to_owned()),
                    ..Default::default()
                })))
            }
        }
        "file_change" if raw_type == "item.completed" => {
            let changes = item
                .and_then(|v| v.get("changes"))
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let files = changes
                .iter()
                .map(|c| {
                    let kind = c
                        .get("kind")
                        .and_then(|k| k.as_str().or_else(|| k.get("type").and_then(Value::as_str)))
                        .unwrap_or("");
                    let verb = match kind {
                        "add" => "added",
                        "delete" => "deleted",
                        _ => "edited",
                    };
                    let raw_path = field_str(Some(c), "path");
                    let name = if raw_path.is_empty() {
                        ""
                    } else {
                        basename_any(raw_path)
                    };
                    format!("{verb} {name}")
                })
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(", ");
            Some(NormalizedCodexEvent {
                event: tool_start(ToolStartPayload {
                    tool_id: Some(item_id.to_owned()),
                    name: "edit".to_owned(),
                    command: Some(files.clone()),
                    file: Some(files),
                    done: Some(true),
                    agent: Some(CODEX_AGENT.to_owned()),
                    ..Default::default()
                }),
                block: false,
                fallback: false,
                fallback_start: None,
                changes: Some(changes),
                collab_item: None,
            })
        }
        "web_search" => {
            let action = item.and_then(|v| v.get("action")).filter(|v| v.is_object());
            let action_type = field_str(action, "type");
            let is_fetch = matches!(
                action_type,
                "open_page" | "openPage" | "find_in_page" | "findInPage"
            );
            let queries: Vec<&str> = action
                .and_then(|a| a.get("queries"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .filter(|q| !q.trim().is_empty())
                        .collect()
                })
                .unwrap_or_default();
            let command = if is_fetch {
                first_non_empty(&[
                    field_str(action, "url"),
                    field_str(item, "query"),
                    field_str(action, "pattern"),
                ])
                .to_owned()
            } else if !queries.is_empty() {
                queries.join("\n")
            } else {
                first_non_empty(&[
                    field_str(action, "query"),
                    field_str(item, "query"),
                    field_str(action, "url"),
                    field_str(action, "pattern"),
                ])
                .to_owned()
            };
            let name = if is_fetch { "web_fetch" } else { "web_search" };
            let start = tool_start(ToolStartPayload {
                tool_id: Some(item_id.to_owned()),
                name: name.to_owned(),
                command: Some(command.clone()),
                file: Some(String::new()),
                agent: Some(CODEX_AGENT.to_owned()),
                ..Default::default()
            });
            if raw_type == "item.started" {
                return Some(NormalizedCodexEvent::simple(start));
            }
            if raw_type != "item.completed" {
                return None;
            }
            let mut links: Vec<Value> = Vec::new();
            let mut seen = HashSet::new();
            if !is_fetch {
                if let Some(results) = item
                    .and_then(|v| v.get("results"))
                    .and_then(Value::as_array)
                {
                    for result in results.iter().take(40) {
                        let url = external_result_url(field_str(Some(result), "url"));
                        if url.is_empty() || !seen.insert(url.clone()) {
                            continue;
                        }
                        let raw_title = strip_vt(field_str(Some(result), "title"));
                        let collapsed: String = raw_title
                            .split_whitespace()
                            .collect::<Vec<_>>()
                            .join(" ")
                            .chars()
                            .take(200)
                            .collect();
                        let title = if collapsed.is_empty() {
                            url_hostname(&url)
                        } else {
                            collapsed
                        };
                        links.push(json!({ "title": title, "url": url }));
                        if links.len() == 8 {
                            break;
                        }
                    }
                }
            }
            let detail = if !links.is_empty() {
                format!(
                    "Links: {}",
                    serde_json::to_string(&links).unwrap_or_else(|_| "[]".to_owned())
                )
            } else {
                let mut lines = Vec::new();
                let u = field_str(action, "url");
                if !u.is_empty() {
                    lines.push(u.to_owned());
                }
                let pat = field_str(action, "pattern");
                if !pat.is_empty() {
                    lines.push(format!("Find: {pat}"));
                }
                lines.join("\n")
            };
            Some(NormalizedCodexEvent {
                event: tool_end(ToolEndPayload {
                    tool_id: Some(item_id.to_owned()),
                    name: (!command.is_empty()).then(|| name.to_owned()),
                    command: (!command.is_empty()).then_some(command),
                    output: Some(detail),
                    error: Some(false),
                    diff: Some(String::new()),
                    agent: Some(CODEX_AGENT.to_owned()),
                    ..Default::default()
                }),
                block: false,
                fallback: false,
                fallback_start: Some(start),
                changes: None,
                collab_item: None,
            })
        }
        "mcp_tool_call" => {
            let server = field_str(item, "server");
            let tool = first_non_empty(&[field_str(item, "tool"), field_str(item, "name")]);
            let name = if !server.is_empty() && !tool.is_empty() {
                format!("mcp__{server}__{tool}")
            } else if !tool.is_empty() {
                tool.to_owned()
            } else {
                "mcp".to_owned()
            };
            let args = item
                .and_then(|v| v.get("arguments"))
                .filter(|v| v.is_object());
            let target = tool_target(args);
            let command = if !target.is_empty() {
                target
            } else {
                args.and_then(Value::as_object)
                    .and_then(|m| {
                        m.values()
                            .find_map(|v| v.as_str().filter(|s| !s.trim().is_empty()))
                    })
                    .unwrap_or("")
                    .to_owned()
            };
            let start = tool_start(ToolStartPayload {
                tool_id: Some(item_id.to_owned()),
                name,
                command: Some(command),
                file: Some(String::new()),
                agent: Some(CODEX_AGENT.to_owned()),
                ..Default::default()
            });
            if raw_type == "item.started" {
                return Some(NormalizedCodexEvent::simple(start));
            }
            let content_blocks = item.and_then(|v| v.pointer("/result/content"));
            let images = extract_inline_images(content_blocks);
            let structured = item.and_then(|v| {
                v.pointer("/result/structured_content")
                    .or_else(|| v.pointer("/result/structuredContent"))
                    .filter(|s| !s.is_null())
            });
            let err_text = {
                let m = item
                    .and_then(|v| v.pointer("/error/message"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                if !m.is_empty() {
                    m
                } else {
                    item.and_then(|v| v.get("error"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                }
            };
            let result_text = {
                let extracted = extract_result_text(content_blocks);
                if !extracted.is_empty() {
                    extracted
                } else if let Some(s) = structured {
                    serde_json::to_string_pretty(s).unwrap_or_default()
                } else {
                    String::new()
                }
            };
            let output = if !err_text.is_empty() {
                err_text.to_owned()
            } else {
                result_text
            };
            let is_error = !err_text.is_empty() || field_str(item, "status") == "failed";
            Some(NormalizedCodexEvent {
                event: tool_end(ToolEndPayload {
                    tool_id: Some(item_id.to_owned()),
                    output: Some(output),
                    images: (!images.is_empty()).then_some(images),
                    error: Some(is_error),
                    diff: Some(String::new()),
                    agent: Some(CODEX_AGENT.to_owned()),
                    ..Default::default()
                }),
                block: false,
                fallback: false,
                fallback_start: Some(start),
                changes: None,
                collab_item: None,
            })
        }
        "todo_list" => {
            let items = item.and_then(|v| v.get("items"));
            let checklist = steps_checklist(items);
            if checklist.is_empty() {
                return None;
            }
            let lbl = steps_label(items);
            Some(NormalizedCodexEvent::simple(tool_start(ToolStartPayload {
                tool_id: Some(if item_id.is_empty() {
                    "codex-todo".to_owned()
                } else {
                    item_id.to_owned()
                }),
                name: "update_plan".to_owned(),
                command: Some(if lbl.is_empty() {
                    "Todo".to_owned()
                } else {
                    lbl
                }),
                output: Some(checklist),
                done: Some(raw_type == "item.completed"),
                update: Some(true),
                agent: Some(CODEX_AGENT.to_owned()),
                ..Default::default()
            })))
        }
        "image_view" => {
            let file = field_str(item, "path");
            if file.is_empty() {
                return None;
            }
            let start = tool_start(ToolStartPayload {
                tool_id: Some(item_id.to_owned()),
                name: "view_file".to_owned(),
                command: Some(file.to_owned()),
                file: Some(file.to_owned()),
                agent: Some(CODEX_AGENT.to_owned()),
                ..Default::default()
            });
            if raw_type == "item.started" {
                return Some(NormalizedCodexEvent::simple(start));
            }
            Some(NormalizedCodexEvent {
                event: tool_end(ToolEndPayload {
                    tool_id: Some(item_id.to_owned()),
                    output: Some(String::new()),
                    error: Some(false),
                    diff: Some(String::new()),
                    agent: Some(CODEX_AGENT.to_owned()),
                    ..Default::default()
                }),
                block: false,
                fallback: false,
                fallback_start: Some(start),
                changes: None,
                collab_item: None,
            })
        }
        "image_generation" => {
            let prompt = first_non_empty(&[
                field_str(item, "revisedPrompt"),
                field_str(item, "revised_prompt"),
                field_str(item, "prompt"),
            ]);
            let saved_path =
                first_non_empty(&[field_str(item, "savedPath"), field_str(item, "saved_path")]);
            let start = tool_start(ToolStartPayload {
                tool_id: Some(item_id.to_owned()),
                name: "generate_image".to_owned(),
                command: Some(prompt.to_owned()),
                file: Some(saved_path.to_owned()),
                image_gen: Some(true),
                agent: Some(CODEX_AGENT.to_owned()),
                ..Default::default()
            });
            if raw_type == "item.started" {
                return Some(NormalizedCodexEvent::simple(start));
            }
            let err_text = match item.and_then(|v| v.get("failure")) {
                None | Some(Value::Null) => String::new(),
                Some(Value::String(s)) => s.clone(),
                Some(other) => {
                    let msg = first_non_empty(&[
                        field_str(Some(other), "message"),
                        field_str(Some(other), "reason"),
                    ]);
                    if !msg.is_empty() {
                        msg.to_owned()
                    } else {
                        serde_json::to_string(other).unwrap_or_default()
                    }
                }
            };
            let is_error = !err_text.is_empty() || field_str(item, "status") == "failed";
            let raw_b64 = if saved_path.is_empty() {
                field_str(item, "result").trim()
            } else {
                ""
            };
            let images = if raw_b64.len() > 200
                && raw_b64.chars().take(128).all(|c| {
                    c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '=') || c.is_whitespace()
                }) {
                vec![InlineImage {
                    mime: None,
                    media_type: Some(
                        if raw_b64.starts_with("/9j/") {
                            "image/jpeg"
                        } else {
                            "image/png"
                        }
                        .to_owned(),
                    ),
                    data: raw_b64.to_owned(),
                    extra: BTreeMap::new(),
                }]
            } else {
                Vec::new()
            };
            let output =
                first_non_empty(&[&err_text, saved_path, prompt, field_str(item, "status")])
                    .to_owned();
            Some(NormalizedCodexEvent {
                event: tool_end(ToolEndPayload {
                    tool_id: Some(item_id.to_owned()),
                    output: Some(output),
                    file: (!saved_path.is_empty()).then(|| saved_path.to_owned()),
                    generated_image: (!saved_path.is_empty()).then(|| saved_path.to_owned()),
                    images: (!images.is_empty()).then_some(images),
                    image_gen: Some(true),
                    error: Some(is_error),
                    diff: Some(String::new()),
                    agent: Some(CODEX_AGENT.to_owned()),
                    ..Default::default()
                }),
                block: false,
                fallback: false,
                fallback_start: Some(start),
                changes: None,
                collab_item: None,
            })
        }
        "collab_tool_call" => {
            let action = {
                let t = field_str(item, "tool");
                if t.is_empty() {
                    "agent"
                } else {
                    t
                }
            };
            let name = if action.to_ascii_lowercase().contains("spawn") {
                "invoke_subagent"
            } else {
                "manage_subagents"
            };
            let receivers: Vec<String> = item
                .and_then(|v| {
                    v.get("receiverThreadIds")
                        .or_else(|| v.get("receiver_thread_ids"))
                })
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .map(|v| match v {
                            Value::String(s) => s.chars().take(8).collect(),
                            other => other.to_string().chars().take(8).collect(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            let first_line: String = field_str(item, "prompt")
                .split('\n')
                .next()
                .unwrap_or("")
                .chars()
                .take(120)
                .collect();
            let command = if !first_line.is_empty() {
                first_line
            } else {
                let mut parts = vec![action.to_owned()];
                parts.extend(receivers.into_iter().filter(|s| !s.is_empty()));
                parts.join(" ")
            };
            let start = tool_start(ToolStartPayload {
                tool_id: Some(item_id.to_owned()),
                name: name.to_owned(),
                command: Some(command),
                file: Some(String::new()),
                agent: Some(CODEX_AGENT.to_owned()),
                ..Default::default()
            });
            if raw_type == "item.started" {
                let mut ev = NormalizedCodexEvent::simple(start);
                ev.collab_item = item.cloned();
                return Some(ev);
            }
            let states = item
                .and_then(|v| v.get("agentsStates").or_else(|| v.get("agents_states")))
                .and_then(Value::as_object);
            let rows: Vec<Value> = states
                .map(|map| {
                    map.iter()
                        .map(|(id, state)| {
                            let short_id: String = id.chars().take(8).collect();
                            let role = first_non_empty(&[
                                field_str(Some(state), "name"),
                                field_str(Some(state), "role"),
                            ]);
                            let role = if role.is_empty() {
                                format!("Agent {short_id}")
                            } else {
                                role.to_owned()
                            };
                            let status = {
                                let s = field_str(Some(state), "status");
                                if !s.is_empty() {
                                    s
                                } else {
                                    state.as_str().unwrap_or("done")
                                }
                            };
                            let mut obj = serde_json::Map::new();
                            obj.insert("id".to_owned(), Value::String(short_id));
                            obj.insert("role".to_owned(), Value::String(role));
                            obj.insert("status".to_owned(), Value::String(status.to_owned()));
                            let msg = field_str(Some(state), "message");
                            if !msg.is_empty() {
                                obj.insert(
                                    "summary".to_owned(),
                                    Value::String(msg.chars().take(160).collect()),
                                );
                            }
                            Value::Object(obj)
                        })
                        .collect()
                })
                .unwrap_or_default();
            let output = if !rows.is_empty() {
                serde_json::to_string(&rows).unwrap_or_else(|_| "[]".to_owned())
            } else {
                field_str(item, "status").to_owned()
            };
            let is_error = field_str(item, "status") == "failed";
            Some(NormalizedCodexEvent {
                event: tool_end(ToolEndPayload {
                    tool_id: Some(item_id.to_owned()),
                    output: Some(output),
                    error: Some(is_error),
                    diff: Some(String::new()),
                    agent: Some(CODEX_AGENT.to_owned()),
                    ..Default::default()
                }),
                block: false,
                fallback: false,
                fallback_start: Some(start),
                changes: None,
                collab_item: item.cloned(),
            })
        }
        "plan" => {
            let start = tool_start(ToolStartPayload {
                tool_id: Some(item_id.to_owned()),
                name: "EnterPlanMode".to_owned(),
                command: Some("Plan".to_owned()),
                file: Some(String::new()),
                agent: Some(CODEX_AGENT.to_owned()),
                ..Default::default()
            });
            if raw_type == "item.started" {
                return Some(NormalizedCodexEvent::simple(start));
            }
            let output = field_str(item, "text");
            if output.is_empty() {
                return None;
            }
            Some(NormalizedCodexEvent {
                event: tool_end(ToolEndPayload {
                    tool_id: Some(item_id.to_owned()),
                    output: Some(output.to_owned()),
                    error: Some(false),
                    diff: Some(String::new()),
                    agent: Some(CODEX_AGENT.to_owned()),
                    ..Default::default()
                }),
                block: false,
                fallback: false,
                fallback_start: Some(start),
                changes: None,
                collab_item: None,
            })
        }
        "error" => {
            let msg = field_str(item, "message").trim();
            if msg.is_empty() {
                return None;
            }
            if is_falling_back_prefix(msg) {
                return Some(NormalizedCodexEvent::simple(provider_notice(
                    CODEX_AGENT,
                    msg,
                    Some(true),
                    Some(4),
                )));
            }
            Some(NormalizedCodexEvent::simple(delta(
                CODEX_AGENT,
                format!("Codex error: {msg}"),
            )))
        }
        _ => None,
    }
}

/// Normalizes a Codex `app-server` notification (`method` + `params`) matching `vendorEvent` in JS.
pub fn normalize_app_server_notification(
    method: &str,
    params: &Value,
) -> Option<NormalizedCodexEvent> {
    match method {
        "mcpServer/startupStatus/updated" => {
            if field_str(Some(params), "status") != "failed" {
                return None;
            }
            let name: String = field_str(Some(params), "name").chars().take(100).collect();
            let display_name = if name.is_empty() { "(unnamed)" } else { &name };
            let suffix = if field_str(Some(params), "failureReason") == "reauthenticationRequired" {
                " Sign in to the server again."
            } else {
                " Check its MCP configuration."
            };
            Some(NormalizedCodexEvent::simple(provider_notice(
                CODEX_AGENT,
                format!("Codex could not start MCP server {display_name}.{suffix}"),
                Some(true),
                Some(4),
            )))
        }
        "thread/started" => {
            let id = at(params.pointer("/thread/id"));
            (!id.is_empty()).then(|| NormalizedCodexEvent::simple(session(CODEX_AGENT, id)))
        }
        "item/agentMessage/delta" => {
            let text = field_str(Some(params), "delta");
            (!text.is_empty()).then(|| NormalizedCodexEvent::simple(delta(CODEX_AGENT, text)))
        }
        "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
            let text = field_str(Some(params), "delta");
            (!text.is_empty()).then(|| NormalizedCodexEvent::simple(thought(CODEX_AGENT, text)))
        }
        "item/commandExecution/outputDelta" => {
            let output = strip_vt(field_str(Some(params), "delta"));
            let item_id = field_str(Some(params), "itemId");
            (!output.is_empty() && !item_id.is_empty()).then(|| {
                NormalizedCodexEvent::simple(tool_progress(ToolProgressPayload {
                    tool_id: item_id.to_owned(),
                    output: Some(output),
                    append: Some(true),
                    agent: Some(CODEX_AGENT.to_owned()),
                    ..Default::default()
                }))
            })
        }
        "item/plan/delta" => {
            let text = field_str(Some(params), "delta");
            let item_id = field_str(Some(params), "itemId");
            (!text.is_empty() && !item_id.is_empty()).then(|| {
                NormalizedCodexEvent::simple(tool_progress(ToolProgressPayload {
                    tool_id: item_id.to_owned(),
                    output: Some(text.to_owned()),
                    append: Some(true),
                    agent: Some(CODEX_AGENT.to_owned()),
                    ..Default::default()
                }))
            })
        }
        "turn/plan/updated" => {
            let plan_val = params.get("plan");
            let checklist = steps_checklist(plan_val);
            if checklist.is_empty() {
                return None;
            }
            let turn_id = field_str(Some(params), "turnId");
            let lbl = steps_label(plan_val);
            let explanation = field_str(Some(params), "explanation");
            let command = if !lbl.is_empty() {
                lbl
            } else if !explanation.is_empty() {
                explanation.to_owned()
            } else {
                "Plan".to_owned()
            };
            Some(NormalizedCodexEvent::simple(tool_start(ToolStartPayload {
                tool_id: Some(format!(
                    "codex-plan-{}",
                    if turn_id.is_empty() {
                        "current"
                    } else {
                        turn_id
                    }
                )),
                name: "update_plan".to_owned(),
                command: Some(command),
                output: Some(checklist),
                done: Some(true),
                update: Some(true),
                agent: Some(CODEX_AGENT.to_owned()),
                ..Default::default()
            })))
        }
        "turn/completed" => {
            let turn_id = at(params.pointer("/turn/id"));
            Some(NormalizedCodexEvent::simple(StreamEvent::TurnComplete(
                Box::new(TurnCompletePayload {
                    agent: Some(CODEX_AGENT.to_owned()),
                    codex_turn_id: (!turn_id.is_empty()).then(|| turn_id.to_owned()),
                    ..Default::default()
                }),
            )))
        }
        "error" => {
            let msg = first_non_empty(&[
                at(params.pointer("/error/message")),
                field_str(Some(params), "message"),
            ]);
            let detail = if msg.is_empty() {
                "request failed"
            } else {
                msg
            };
            Some(NormalizedCodexEvent::block(delta(
                CODEX_AGENT,
                format!("Codex error: {detail}"),
            )))
        }
        "item/started" | "item/completed" => {
            let item = params.get("item")?;
            let item_type = field_str(Some(item), "type");
            if item_type == "agentMessage" || item_type == "reasoning" {
                return None;
            }
            if item_type == "exitedReviewMode" {
                let review = field_str(Some(item), "review");
                return (!review.is_empty()).then(|| NormalizedCodexEvent {
                    event: delta(CODEX_AGENT, review),
                    block: true,
                    fallback: true,
                    fallback_start: None,
                    changes: None,
                    collab_item: None,
                });
            }
            let mapped_type = match item_type {
                "commandExecution" => "command_execution",
                "fileChange" => "file_change",
                "webSearch" => "web_search",
                "mcpToolCall" => "mcp_tool_call",
                "todoList" => "todo_list",
                "imageView" => "image_view",
                "imageGeneration" => "image_generation",
                "collabAgentToolCall" => "collab_tool_call",
                other => other,
            };
            let mut obj = item.as_object().cloned().unwrap_or_default();
            obj.insert("type".to_owned(), Value::String(mapped_type.to_owned()));
            if let Some(val) = obj
                .get("aggregatedOutput")
                .filter(|v| !v.is_null())
                .cloned()
            {
                obj.insert("aggregated_output".to_owned(), val);
            }
            if let Some(val) = obj.get("exitCode").filter(|v| !v.is_null()).cloned() {
                obj.insert("exit_code".to_owned(), val);
            }
            let exec_type = if method == "item/started" {
                "item.started"
            } else {
                "item.completed"
            };
            normalize_codex_value(&json!({
                "type": exec_type,
                "item": Value::Object(obj),
            }))
        }
        _ => None,
    }
}

/// Normalizes a Codex `app-server` server->client request (`item/tool/requestUserInput` and all 6 approval methods).
pub fn normalize_app_server_request(
    id: &JsonRpcId,
    method: &str,
    params: &Value,
) -> Option<NormalizedCodexEvent> {
    if method == APP_SERVER_QUESTION_METHOD {
        let questions: Vec<QuestionItem> = params
            .get("questions")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        return Some(NormalizedCodexEvent::simple(question_required(
            CODEX_AGENT,
            id.to_string(),
            questions,
            None,
        )));
    }
    if APP_SERVER_APPROVAL_METHODS.contains(&method) {
        let command = match params.get("command") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Array(arr)) => arr
                .iter()
                .map(|v| match v {
                    Value::String(s) => s.clone(),
                    Value::Null => String::new(),
                    other => other.to_string(),
                })
                .collect::<Vec<_>>()
                .join(" "),
            _ => String::new(),
        };
        let tool = if method.contains("fileChange") || method.contains("Patch") {
            "edit"
        } else if method.contains("mcpServer") {
            "mcp"
        } else {
            "bash"
        };
        let reason = field_str(Some(params), "reason");
        let description = if !reason.is_empty() {
            reason.to_owned()
        } else if method.contains("mcpServer") {
            let server = field_str(Some(params), "serverName");
            let label = if server.is_empty() {
                "An MCP server"
            } else {
                server
            };
            format!("{label} is requesting input")
        } else if !command.is_empty() {
            "Codex wants to run this command".to_owned()
        } else {
            "Codex wants additional permissions".to_owned()
        };
        return Some(NormalizedCodexEvent::simple(approval_required(
            ApprovalRequiredPayload {
                action_id: id.to_string(),
                tool: Some(tool.to_owned()),
                description: Some(description),
                command: Some(command),
                file: Some(field_str(Some(params), "grantRoot").to_owned()),
                preview: Some(String::new()),
                can_always_allow: Some(true),
                agent: Some(CODEX_AGENT.to_owned()),
                ..Default::default()
            },
        )));
    }
    None
}

/// Stateful dispatcher shared between `CodexDriver` (`codex exec`) and `CodexAppServerDriver` (`app-server`).
#[derive(Debug, Default, Clone)]
pub struct CodexNormalizer {
    pub cwd: String,
    pub text: CodexTextState,
    pub tokens: CodexTokenState,
    pub diff: CodexDiffState,
    pub started_tool_ids: HashSet<String>,
    pub saw_output: bool,
    pub parent_thread_id: Option<String>,
    pub subagent_ids: HashSet<String>,
    pub started_subagent_ids: HashSet<String>,
}

impl CodexNormalizer {
    pub fn reset_for_turn(&mut self, cwd: &str, recovering: bool) {
        self.cwd = cwd.to_owned();
        if !recovering {
            self.tokens.reset();
            self.subagent_ids.clear();
            self.started_subagent_ids.clear();
        }
        self.text.reset_for_turn(recovering);
        self.saw_output = false;
        self.started_tool_ids.clear();
        self.diff.reset(cwd);
    }

    pub fn snapshot_repos(&mut self) {
        self.diff.snapshot_repos();
    }

    /// Routes notifications/events carrying a `threadId`/`thread_id` belonging to a tracked
    /// spawned Codex child thread as `subagent_event` instead of leaking into the main reply.
    pub fn consume_child_thread_event(&mut self, raw: &Value) -> Option<Vec<StreamEvent>> {
        let is_app_server = raw
            .get("__appServer")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let thread_id = if is_app_server {
            let params = raw.get("params");
            first_non_empty(&[
                field_str(params, "threadId"),
                field_str(params, "thread_id"),
                params
                    .and_then(|p| p.pointer("/thread/id"))
                    .and_then(Value::as_str)
                    .unwrap_or(""),
            ])
        } else {
            first_non_empty(&[
                field_str(Some(raw), "thread_id"),
                field_str(Some(raw), "threadId"),
            ])
        };
        if thread_id.is_empty()
            || !self.started_subagent_ids.contains(thread_id)
            || self.parent_thread_id.as_deref() == Some(thread_id)
        {
            return None;
        }

        let mut wrapped = Vec::new();
        if let Some(mut norm) = normalize_codex_value(raw) {
            let mut inner_events = Vec::new();
            if let Some(fb) = norm.fallback_start.take() {
                inner_events.push(fb);
            }
            inner_events.push(norm.event);
            for mut ev in inner_events {
                if let StreamEvent::ToolStart(ref mut payload) = ev {
                    if let Some(ref mut f) = payload.file {
                        if !f.is_empty() {
                            *f = relative_to_cwd(f, &self.cwd);
                        }
                    }
                    if let Some(ref mut c) = payload.command {
                        if !c.is_empty() {
                            *c = relative_to_cwd(c, &self.cwd);
                        }
                    }
                }
                let allowed = matches!(
                    ev,
                    StreamEvent::Delta { .. }
                        | StreamEvent::Thought { .. }
                        | StreamEvent::ToolStart(_)
                        | StreamEvent::ToolProgress(_)
                        | StreamEvent::ToolEnd(_)
                        | StreamEvent::Notice { .. }
                );
                if allowed {
                    if let Ok(event_val) = serde_json::to_value(&ev) {
                        wrapped.push(StreamEvent::SubagentEvent {
                            id: thread_id.to_owned(),
                            event: event_val,
                            model: None,
                            agent: Some(CODEX_AGENT.to_owned()),
                            extra: BTreeMap::new(),
                        });
                    }
                }
            }
        }
        Some(wrapped)
    }

    pub fn drain_active_subagents(&mut self, failed: bool) -> Vec<StreamEvent> {
        let mut remaining: Vec<String> = self.subagent_ids.drain().collect();
        remaining.sort();
        remaining
            .into_iter()
            .map(|id| StreamEvent::SubagentStatus {
                id,
                status: if failed { "failed" } else { "ended" }.to_owned(),
                summary: None,
                agent: Some(CODEX_AGENT.to_owned()),
                extra: BTreeMap::new(),
            })
            .collect()
    }

    #[allow(clippy::too_many_arguments)]
    fn ensure_codex_subagent_started(
        &mut self,
        out: &mut Vec<StreamEvent>,
        tid: &str,
        desc: &str,
        stype: &str,
        prompt: &str,
        model: &str,
        mark_active: bool,
    ) {
        if tid.is_empty() {
            return;
        }
        if mark_active {
            self.subagent_ids.insert(tid.to_owned());
        }
        if self.started_subagent_ids.insert(tid.to_owned()) {
            out.push(StreamEvent::SubagentStart {
                id: tid.to_owned(),
                description: Some(desc.to_owned()),
                subagent_type: Some(stype.to_owned()),
                prompt: (!prompt.is_empty()).then(|| prompt.to_owned()),
                background: Some(true),
                model: (!model.is_empty()).then(|| model.to_owned()),
                agent: Some(CODEX_AGENT.to_owned()),
                extra: BTreeMap::new(),
            });
        }
    }

    fn emit_collab_subagent_events(&mut self, item: &Value) -> Vec<StreamEvent> {
        let mut out = Vec::new();
        let item_id = field_str(Some(item), "id");
        let action_raw = field_str(Some(item), "tool");
        let action_norm: String = action_raw
            .to_ascii_lowercase()
            .chars()
            .filter(|c| *c != '_' && *c != '-')
            .collect();
        let prompt = field_str(Some(item), "prompt");
        let first_prompt_line: String = prompt
            .split('\n')
            .next()
            .unwrap_or("")
            .trim()
            .chars()
            .take(72)
            .collect();
        let item_desc = {
            let d = first_non_empty(&[
                field_str(Some(item), "agent_nickname"),
                field_str(Some(item), "agentNickname"),
                field_str(Some(item), "agent_role"),
                field_str(Some(item), "agentRole"),
                field_str(Some(item), "role"),
                &first_prompt_line,
            ]);
            if d.is_empty() {
                "Codex subagent"
            } else {
                d
            }
        };
        let item_type = {
            let t = first_non_empty(&[
                field_str(Some(item), "agent_type"),
                field_str(Some(item), "agentType"),
            ]);
            if t.is_empty() {
                CODEX_AGENT
            } else {
                t
            }
        };
        let item_model = field_str(Some(item), "model");
        let receiver_ids: Vec<String> = item
            .get("receiverThreadIds")
            .or_else(|| item.get("receiver_thread_ids"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()))
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let states_map = item
            .get("agentsStates")
            .or_else(|| item.get("agents_states"))
            .and_then(Value::as_object);

        if action_norm == "spawnagent" || action_norm == "spawn" {
            if !receiver_ids.is_empty() {
                for tid in &receiver_ids {
                    let state_obj = states_map.and_then(|m| m.get(tid));
                    let desc = first_non_empty(&[
                        field_str(state_obj, "agent_nickname"),
                        field_str(state_obj, "agentNickname"),
                        field_str(state_obj, "name"),
                        field_str(state_obj, "agent_role"),
                        field_str(state_obj, "agentRole"),
                        field_str(state_obj, "role"),
                        item_desc,
                    ]);
                    let stype = first_non_empty(&[
                        field_str(state_obj, "agent_type"),
                        field_str(state_obj, "agentType"),
                        item_type,
                    ]);
                    let model = first_non_empty(&[field_str(state_obj, "model"), item_model]);
                    self.ensure_codex_subagent_started(
                        &mut out, tid, desc, stype, prompt, model, true,
                    );
                }
            } else if states_map.is_none_or(|m| m.is_empty()) && !item_id.is_empty() {
                self.ensure_codex_subagent_started(
                    &mut out, item_id, item_desc, item_type, prompt, item_model, true,
                );
            }
        }

        if action_norm == "sendinput" {
            let targets: Vec<String> = if !receiver_ids.is_empty() {
                receiver_ids.clone()
            } else if let Some(map) = states_map {
                let mut keys: Vec<String> = map.keys().cloned().collect();
                keys.sort();
                keys
            } else {
                Vec::new()
            };
            for tid in &targets {
                self.ensure_codex_subagent_started(
                    &mut out, tid, item_desc, item_type, prompt, item_model, true,
                );
                if !prompt.is_empty() {
                    out.push(StreamEvent::SubagentEvent {
                        id: tid.clone(),
                        event: json!({ "type": "task", "text": prompt }),
                        model: None,
                        agent: Some(CODEX_AGENT.to_owned()),
                        extra: BTreeMap::new(),
                    });
                }
            }
        }

        let mut emitted_stopped: HashSet<String> = HashSet::new();
        if let Some(map) = states_map {
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_by_key(|(a, _)| *a);
            for (tid, state) in entries {
                let raw_status = {
                    let s = field_str(Some(state), "status");
                    if !s.is_empty() {
                        s
                    } else {
                        state.as_str().unwrap_or("")
                    }
                };
                let status_norm: String = raw_status
                    .to_ascii_lowercase()
                    .chars()
                    .filter(|c| *c != '_' && *c != '-')
                    .collect();
                let message = field_str(Some(state), "message");
                let state_desc = first_non_empty(&[
                    field_str(Some(state), "agent_nickname"),
                    field_str(Some(state), "agentNickname"),
                    field_str(Some(state), "name"),
                    field_str(Some(state), "agent_role"),
                    field_str(Some(state), "agentRole"),
                    field_str(Some(state), "role"),
                    item_desc,
                ]);
                let state_type = first_non_empty(&[
                    field_str(Some(state), "agent_type"),
                    field_str(Some(state), "agentType"),
                    item_type,
                ]);
                let state_model = first_non_empty(&[field_str(Some(state), "model"), item_model]);

                match status_norm.as_str() {
                    "inprogress" | "running" | "pending" | "queued" | "started" => {
                        self.ensure_codex_subagent_started(
                            &mut out,
                            tid,
                            state_desc,
                            state_type,
                            prompt,
                            state_model,
                            true,
                        );
                        if !message.is_empty() {
                            out.push(StreamEvent::SubagentEvent {
                                id: tid.clone(),
                                event: json!({ "type": "notice", "text": message }),
                                model: None,
                                agent: Some(CODEX_AGENT.to_owned()),
                                extra: BTreeMap::new(),
                            });
                        }
                    }
                    "completed" | "done" | "succeeded" => {
                        self.ensure_codex_subagent_started(
                            &mut out,
                            tid,
                            state_desc,
                            state_type,
                            prompt,
                            state_model,
                            false,
                        );
                        self.subagent_ids.remove(tid);
                        out.push(StreamEvent::SubagentEnd {
                            id: tid.clone(),
                            output: Some(message.to_owned()),
                            error: Some(false),
                            launched: Some(false),
                            model: (!state_model.is_empty()).then(|| state_model.to_owned()),
                            agent: Some(CODEX_AGENT.to_owned()),
                            extra: BTreeMap::new(),
                        });
                        out.push(StreamEvent::SubagentStatus {
                            id: tid.clone(),
                            status: "completed".to_owned(),
                            summary: (!message.is_empty()).then(|| message.to_owned()),
                            agent: Some(CODEX_AGENT.to_owned()),
                            extra: BTreeMap::new(),
                        });
                    }
                    "failed" | "errored" | "error" => {
                        self.ensure_codex_subagent_started(
                            &mut out,
                            tid,
                            state_desc,
                            state_type,
                            prompt,
                            state_model,
                            false,
                        );
                        self.subagent_ids.remove(tid);
                        out.push(StreamEvent::SubagentEnd {
                            id: tid.clone(),
                            output: Some(message.to_owned()),
                            error: Some(true),
                            launched: Some(false),
                            model: (!state_model.is_empty()).then(|| state_model.to_owned()),
                            agent: Some(CODEX_AGENT.to_owned()),
                            extra: BTreeMap::new(),
                        });
                        out.push(StreamEvent::SubagentStatus {
                            id: tid.clone(),
                            status: "failed".to_owned(),
                            summary: (!message.is_empty()).then(|| message.to_owned()),
                            agent: Some(CODEX_AGENT.to_owned()),
                            extra: BTreeMap::new(),
                        });
                    }
                    "shutdown" | "closed" | "stopped" | "cancelled" | "canceled" => {
                        self.subagent_ids.remove(tid);
                        emitted_stopped.insert(tid.clone());
                        out.push(StreamEvent::SubagentStatus {
                            id: tid.clone(),
                            status: "stopped".to_owned(),
                            summary: (!message.is_empty()).then(|| message.to_owned()),
                            agent: Some(CODEX_AGENT.to_owned()),
                            extra: BTreeMap::new(),
                        });
                    }
                    _ => {}
                }
            }
        }

        if action_norm == "closeagent" {
            for tid in &receiver_ids {
                if !emitted_stopped.contains(tid) {
                    self.subagent_ids.remove(tid);
                    out.push(StreamEvent::SubagentStatus {
                        id: tid.clone(),
                        status: "stopped".to_owned(),
                        summary: None,
                        agent: Some(CODEX_AGENT.to_owned()),
                        extra: BTreeMap::new(),
                    });
                }
            }
        }

        out
    }

    pub fn dispatch(&mut self, mut norm: NormalizedCodexEvent) -> Vec<StreamEvent> {
        let mut out = Vec::new();
        if let Some(fallback_start) = norm.fallback_start.take() {
            if let StreamEvent::ToolEnd(ref end) = norm.event {
                if let Some(ref tid) = end.tool_id {
                    if !tid.is_empty() && !self.started_tool_ids.contains(tid) {
                        out.extend(self.dispatch(NormalizedCodexEvent::simple(fallback_start)));
                    }
                }
            }
        }

        if let StreamEvent::Session { ref session_id, .. } = norm.event {
            if !session_id.is_empty() && self.parent_thread_id.is_none() {
                self.parent_thread_id = Some(session_id.clone());
            }
        }

        if let StreamEvent::ToolStart(ref start) = norm.event {
            if let Some(ref tid) = start.tool_id {
                if !tid.is_empty() {
                    self.started_tool_ids.insert(tid.clone());
                }
            }
        }

        if norm.fallback && self.text.had_text() {
            return out;
        }

        match &norm.event {
            StreamEvent::Delta { .. } | StreamEvent::ToolStart(_) | StreamEvent::Thought { .. } => {
                self.saw_output = true;
            }
            _ => {}
        }

        match &mut norm.event {
            StreamEvent::TurnComplete(payload) => {
                self.tokens.attach_to_turn_complete(payload);
            }
            StreamEvent::ToolStart(payload) => {
                if let Some(ref mut f) = payload.file {
                    if !f.is_empty() {
                        *f = relative_to_cwd(f, &self.cwd);
                    }
                }
                if let Some(ref mut c) = payload.command {
                    if !c.is_empty() {
                        *c = relative_to_cwd(c, &self.cwd);
                    }
                }
                if let Some(changes) = norm.changes.take() {
                    payload.diff = Some(self.diff.codex_diff(&changes));
                }
            }
            StreamEvent::ApprovalRequired(payload) => {
                if let Some(ref mut f) = payload.file {
                    if !f.is_empty() {
                        *f = relative_to_cwd(f, &self.cwd);
                    }
                }
                if let Some(ref mut c) = payload.command {
                    if !c.is_empty() {
                        *c = relative_to_cwd(c, &self.cwd);
                    }
                }
            }
            StreamEvent::Delta { text, .. } => {
                *text = self.text.format_delta(text, norm.block);
            }
            _ => {}
        }

        out.push(norm.event);
        if let Some(collab_item) = norm.collab_item.take() {
            out.extend(self.emit_collab_subagent_events(&collab_item));
        }
        out
    }

    pub fn emit_notice(&self, text: impl Into<String>) -> StreamEvent {
        notice(CODEX_AGENT, text)
    }
}

fn first_non_empty<'a>(candidates: &[&'a str]) -> &'a str {
    candidates
        .iter()
        .copied()
        .find(|s| !s.is_empty())
        .unwrap_or("")
}

fn is_reconnecting_prefix(msg: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^Reconnecting\b").unwrap())
        .is_match(msg)
}

fn is_falling_back_prefix(msg: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^Falling back from\b").unwrap())
        .is_match(msg)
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

fn num_i64(v: Option<&Value>) -> i64 {
    v.and_then(Value::as_i64)
        .or_else(|| {
            v.and_then(Value::as_f64)
                .filter(|f| f.is_finite())
                .map(|f| f as i64)
        })
        .unwrap_or(0)
}

fn url_hostname(url: &str) -> String {
    let after_scheme = match url.find("://") {
        Some(idx) => &url[idx + 3..],
        None => url,
    };
    let authority = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let host = if host_port.starts_with('[') {
        host_port
            .find(']')
            .map(|end| &host_port[..=end])
            .unwrap_or(host_port)
    } else {
        host_port.split(':').next().unwrap_or(host_port)
    };
    host.to_ascii_lowercase()
}
