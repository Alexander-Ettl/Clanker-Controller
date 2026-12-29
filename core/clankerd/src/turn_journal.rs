//! Unbounded per-turn accumulator and background durable write-through to `ChatStore`.
//!
//! Keeps full streaming assistant state (`text`, `thoughts`, `tools`, `usage`,
//! `model`, `agent`, `error`, `completed`) independent of the bounded replay ring
//! buffer, and atomically persists checkpoints + final `TurnComplete` snapshots
//! to the chat's file in `session_dir` whenever no UI client is attached.

use std::collections::VecDeque;
use std::fs;
use std::io;
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use clanker_core::chat_store::{chat_file, is_valid_chat_id, write_chat_document};
use clanker_protocol::events::{
    StreamEvent, ToolEndPayload, ToolProgressPayload, ToolStartPayload, ToolStatus,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

/// Periodic write-through interval while a turn is streaming with 0 attached clients.
pub const DETACHED_CHECKPOINT_INTERVAL: Duration = Duration::from_secs(2);
/// Per-tool output cap inside the live turn snapshot so verbose commands (e.g. `ffmpeg`)
/// cannot bloat `attach_session` frames past the 16 MiB NDJSON client limit.
pub const MAX_TOOL_OUTPUT_BYTES: usize = 64 * 1024;
/// Aggregate tool-output cap across all tools in a single turn snapshot.
pub const MAX_SNAPSHOT_TOOL_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
const OLDER_TOOL_TRIM_BYTES: usize = 4 * 1024;
const TRUNCATED_PREFIX: &str = "[...earlier output truncated...]\n";

fn cap_tail_utf8(text: &mut String, max_bytes: usize) {
    if text.len() <= max_bytes {
        return;
    }
    let keep = max_bytes.saturating_sub(TRUNCATED_PREFIX.len());
    let mut start = text.len().saturating_sub(keep);
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    let tail = text[start..].to_owned();
    text.clear();
    if max_bytes > TRUNCATED_PREFIX.len() {
        text.push_str(TRUNCATED_PREFIX);
    }
    text.push_str(&tail);
}

fn cap_opt_output(output: Option<String>, max_bytes: usize) -> Option<String> {
    output.map(|mut s| {
        cap_tail_utf8(&mut s, max_bytes);
        s
    })
}

/// Snapshot of a single tool invocation accumulated during a turn.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallSnapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_id: Option<String>,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diff: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    pub done: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<ToolStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<usize>,
}

/// Complete accumulated state for the latest turn on a session (unbounded by the ring buffer).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnSnapshot {
    // Internal journal clocks. No change to the client replay protocol.
    #[serde(skip)]
    pub dispatch_ms: Option<u64>,
    #[serde(skip)]
    pub first_text_ms: Option<u64>,
    #[serde(skip)]
    pub finished_ms: Option<u64>,
    #[serde(skip)]
    pub retries: u64,
    #[serde(skip)]
    pub quota_stop: bool,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub thoughts: Vec<String>,
    /// Where each thought sits in `text`, in UTF-16 units like the offsets of `tools`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub thought_offsets: Vec<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<ToolCallSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub completed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interrupted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_tokens: Option<u64>,
}

/// Stateful per-session turn accumulator fed every outbound [`StreamEvent`].
#[derive(Debug, Clone, Default)]
pub struct TurnAccumulator {
    snapshot: TurnSnapshot,
    /// Length of `snapshot.text` in UTF-16 units, which is how the clients count.
    text_units: usize,
    in_thought: bool,
    has_data: bool,
    dirty: bool,
}

impl TurnAccumulator {
    pub fn reset(&mut self, agent: Option<&str>, model: Option<&str>) {
        self.snapshot = TurnSnapshot {
            dispatch_ms: Some(crate::state::now_unix_ms()),
            agent: agent.map(str::to_owned),
            model: model.map(str::to_owned),
            ..TurnSnapshot::default()
        };
        self.text_units = 0;
        self.in_thought = false;
        self.has_data = true;
        self.dirty = false;
    }

    pub fn has_data(&self) -> bool {
        self.has_data
    }

    pub fn is_dirty(&self) -> bool {
        self.dirty
    }

    pub fn mark_flushed(&mut self) {
        self.dirty = false;
    }

    /// Saving failed, so there is still something to save.
    pub fn mark_dirty(&mut self) {
        self.dirty = true;
    }

    pub fn snapshot(&self) -> TurnSnapshot {
        self.snapshot.clone()
    }

    pub fn error(&self) -> Option<&str> {
        self.snapshot.error.as_deref()
    }

    pub fn apply(&mut self, event: &StreamEvent) {
        self.has_data = true;
        match event {
            StreamEvent::Delta {
                text,
                model,
                agent,
                extra,
                ..
            } => {
                self.in_thought = false;
                if self.snapshot.first_text_ms.is_none()
                    && !text.trim().is_empty()
                    && extra.get("fallback") != Some(&Value::Bool(true))
                {
                    self.snapshot.first_text_ms = Some(crate::state::now_unix_ms());
                }
                if !text.is_empty() {
                    self.snapshot.text.push_str(text);
                    self.text_units += text.encode_utf16().count();
                    self.dirty = true;
                }
                if let Some(m) = model {
                    self.snapshot.model = Some(m.clone());
                    self.dirty = true;
                }
                if let Some(a) = agent {
                    if self.snapshot.agent.is_none() {
                        self.snapshot.agent = Some(a.clone());
                    }
                }
            }
            StreamEvent::Thought { text, agent, .. } => {
                if !text.is_empty() {
                    if self.in_thought {
                        if let Some(last) = self.snapshot.thoughts.last_mut() {
                            last.push_str(text);
                        }
                    } else {
                        self.snapshot.thoughts.push(text.clone());
                        self.snapshot.thought_offsets.push(self.text_units);
                        self.in_thought = true;
                    }
                    self.dirty = true;
                }
                if let Some(a) = agent {
                    if self.snapshot.agent.is_none() {
                        self.snapshot.agent = Some(a.clone());
                    }
                }
            }
            StreamEvent::ToolStart(payload) => {
                self.in_thought = false;
                self.apply_tool_start(payload);
                self.dirty = true;
            }
            StreamEvent::ToolProgress(payload) => {
                self.apply_tool_progress(payload);
                self.dirty = true;
            }
            StreamEvent::ToolEnd(payload) => {
                self.in_thought = false;
                self.apply_tool_end(payload);
                self.dirty = true;
            }
            StreamEvent::Usage {
                agent,
                context_tokens,
                context_window,
                context_growth,
                extra,
            } => {
                if let Some(a) = agent {
                    if self.snapshot.agent.is_none() {
                        self.snapshot.agent = Some(a.clone());
                    }
                }
                let obj = self.ensure_usage_map();
                if let Some(v) = context_tokens {
                    obj.insert("contextTokens".to_owned(), json!(v));
                }
                if let Some(v) = context_window {
                    obj.insert("contextWindow".to_owned(), json!(v));
                }
                if let Some(v) = context_growth {
                    obj.insert("contextGrowth".to_owned(), json!(v));
                }
                for (k, v) in extra {
                    obj.insert(k.clone(), v.clone());
                }
                self.dirty = true;
            }
            StreamEvent::TokenUsage {
                agent,
                input_tokens,
                output_tokens,
                total_tokens,
                extra,
            } => {
                if let Some(a) = agent {
                    if self.snapshot.agent.is_none() {
                        self.snapshot.agent = Some(a.clone());
                    }
                }
                self.snapshot.total_tokens = Some(*total_tokens);
                let obj = self.ensure_usage_map();
                obj.insert("inputTokens".to_owned(), json!(input_tokens));
                obj.insert("outputTokens".to_owned(), json!(output_tokens));
                obj.insert("totalTokens".to_owned(), json!(total_tokens));
                for (k, v) in extra {
                    obj.insert(k.clone(), v.clone());
                }
                self.dirty = true;
            }
            StreamEvent::Session {
                session_id, agent, ..
            } => {
                if !session_id.trim().is_empty() {
                    self.snapshot.session_id = Some(session_id.clone());
                    self.dirty = true;
                }
                if let Some(a) = agent {
                    if self.snapshot.agent.is_none() {
                        self.snapshot.agent = Some(a.clone());
                    }
                }
            }
            StreamEvent::Error { message, agent, .. } => {
                self.in_thought = false;
                self.snapshot.error = Some(message.clone());
                if let Some(a) = agent {
                    if self.snapshot.agent.is_none() {
                        self.snapshot.agent = Some(a.clone());
                    }
                }
                self.dirty = true;
            }
            StreamEvent::Notice { text, .. }
                if text.contains("upstream is unavailable. Retrying") =>
            {
                self.snapshot.retries = self.snapshot.retries.saturating_add(1);
            }
            StreamEvent::UpstreamError {
                detail,
                agent,
                extra,
                ..
            } => {
                if let Some(n) = extra.get("retries").and_then(Value::as_u64) {
                    self.snapshot.retries = n.max(self.snapshot.retries);
                }
                self.in_thought = false;
                self.snapshot.error = Some(detail.clone());
                if let Some(a) = agent {
                    if self.snapshot.agent.is_none() {
                        self.snapshot.agent = Some(a.clone());
                    }
                }
                self.dirty = true;
            }
            StreamEvent::TurnComplete(payload) => {
                self.in_thought = false;
                self.snapshot.completed = true;
                self.snapshot.finished_ms = Some(crate::state::now_unix_ms());
                self.snapshot.quota_stop = payload.cap_stop == Some(true)
                    || payload.cap_blocked == Some(true)
                    || payload
                        .extra
                        .get("limitError")
                        .is_some_and(|v| v.as_bool() == Some(true) || v.is_string());
                if payload.interrupted.is_some() {
                    self.snapshot.interrupted = payload.interrupted;
                }
                if payload.cost_usd.is_some() {
                    self.snapshot.cost_usd = payload.cost_usd;
                }
                if payload.total_tokens.is_some() {
                    self.snapshot.total_tokens = payload.total_tokens;
                }
                if let Some(a) = &payload.agent {
                    if self.snapshot.agent.is_none() {
                        self.snapshot.agent = Some(a.clone());
                    }
                }
                if let Some(detail) = &payload.usage {
                    if let Ok(Value::Object(map)) = serde_json::to_value(detail) {
                        let obj = self.ensure_usage_map();
                        for (k, v) in map {
                            obj.insert(k, v);
                        }
                    }
                }
                self.dirty = true;
            }
            _ => {}
        }
    }

    fn ensure_usage_map(&mut self) -> &mut Map<String, Value> {
        if !matches!(self.snapshot.usage, Some(Value::Object(_))) {
            self.snapshot.usage = Some(Value::Object(Map::new()));
        }
        match self.snapshot.usage.as_mut() {
            Some(Value::Object(map)) => map,
            _ => unreachable!("usage was initialized to Object above"),
        }
    }

    fn apply_tool_start(&mut self, p: &ToolStartPayload) {
        if let Some(a) = &p.agent {
            if self.snapshot.agent.is_none() {
                self.snapshot.agent = Some(a.clone());
            }
        }
        if let Some(id) = p.tool_id.as_deref() {
            let mut matched = false;
            if let Some(existing) = self
                .snapshot
                .tools
                .iter_mut()
                .rev()
                .find(|t| t.tool_id.as_deref() == Some(id))
            {
                matched = true;
                if !p.name.is_empty() {
                    existing.name = p.name.clone();
                }
                if p.title.is_some() {
                    existing.title = p.title.clone();
                }
                if p.command.is_some() {
                    existing.command = p.command.clone();
                }
                if p.file.is_some() {
                    existing.file = p.file.clone();
                }
                if p.diff.is_some() {
                    existing.diff = p.diff.clone();
                }
                if p.output.is_some() {
                    existing.output = cap_opt_output(p.output.clone(), MAX_TOOL_OUTPUT_BYTES);
                }
                if p.summary.is_some() {
                    existing.summary = p.summary.clone();
                }
                if p.status.is_some() {
                    existing.status = p.status;
                }
                if p.done == Some(true) {
                    existing.done = true;
                }
            }
            if matched {
                if p.output.is_some() {
                    self.enforce_tool_output_budget();
                }
                return;
            }
        }
        self.snapshot.tools.push(ToolCallSnapshot {
            tool_id: p.tool_id.clone(),
            name: p.name.clone(),
            title: p.title.clone(),
            command: p.command.clone(),
            file: p.file.clone(),
            diff: p.diff.clone(),
            output: cap_opt_output(p.output.clone(), MAX_TOOL_OUTPUT_BYTES),
            summary: p.summary.clone(),
            done: p.done.unwrap_or(false),
            error: None,
            exit_code: None,
            status: p.status,
            offset: Some(self.text_units),
        });
        self.enforce_tool_output_budget();
    }

    fn enforce_tool_output_budget(&mut self) {
        let mut total: usize = self
            .snapshot
            .tools
            .iter()
            .map(|t| t.output.as_ref().map_or(0, String::len))
            .sum();
        if total <= MAX_SNAPSHOT_TOOL_OUTPUT_BYTES {
            return;
        }
        // Trim oldest tools first so the most recent tool output stays detailed.
        let keep_last = self.snapshot.tools.len().saturating_sub(1);
        for tool in self.snapshot.tools.iter_mut().take(keep_last) {
            if total <= MAX_SNAPSHOT_TOOL_OUTPUT_BYTES {
                break;
            }
            if let Some(out) = tool.output.as_mut() {
                if out.len() > OLDER_TOOL_TRIM_BYTES {
                    let before = out.len();
                    cap_tail_utf8(out, OLDER_TOOL_TRIM_BYTES);
                    total = total.saturating_sub(before.saturating_sub(out.len()));
                }
            }
        }
    }

    fn apply_tool_progress(&mut self, p: &ToolProgressPayload) {
        let mut updated = false;
        if let Some(existing) = self
            .snapshot
            .tools
            .iter_mut()
            .rev()
            .find(|t| t.tool_id.as_deref() == Some(p.tool_id.as_str()))
        {
            if p.title.is_some() {
                existing.title = p.title.clone();
            }
            if p.status.is_some() {
                existing.status = p.status;
            }
            if let Some(chunk) = p.output.as_deref() {
                if p.append == Some(true) {
                    let out = existing.output.get_or_insert_with(String::new);
                    out.push_str(chunk);
                    cap_tail_utf8(out, MAX_TOOL_OUTPUT_BYTES);
                } else {
                    existing.output = cap_opt_output(Some(chunk.to_owned()), MAX_TOOL_OUTPUT_BYTES);
                }
                updated = true;
            }
        }
        if updated {
            self.enforce_tool_output_budget();
        }
    }

    fn apply_tool_end(&mut self, p: &ToolEndPayload) {
        if let Some(a) = &p.agent {
            if self.snapshot.agent.is_none() {
                self.snapshot.agent = Some(a.clone());
            }
        }
        let target = if let Some(id) = p.tool_id.as_deref() {
            self.snapshot
                .tools
                .iter_mut()
                .rev()
                .find(|t| t.tool_id.as_deref() == Some(id))
        } else if let Some(name) = p.name.as_deref() {
            self.snapshot
                .tools
                .iter_mut()
                .rev()
                .find(|t| !t.done && t.name == name)
        } else {
            self.snapshot.tools.iter_mut().rev().find(|t| !t.done)
        };

        if let Some(existing) = target {
            existing.done = true;
            if p.title.is_some() {
                existing.title = p.title.clone();
            }
            if p.command.is_some() {
                existing.command = p.command.clone();
            }
            if p.output.is_some() {
                existing.output = cap_opt_output(p.output.clone(), MAX_TOOL_OUTPUT_BYTES);
            }
            if p.error.is_some() {
                existing.error = p.error;
            }
            if p.exit_code.is_some() {
                existing.exit_code = p.exit_code;
            }
            if p.diff.is_some() {
                existing.diff = p.diff.clone();
            }
            if p.file.is_some() {
                existing.file = p.file.clone();
            }
            if p.status.is_some() {
                existing.status = p.status;
            }
        } else {
            self.snapshot.tools.push(ToolCallSnapshot {
                tool_id: p.tool_id.clone(),
                name: p.name.clone().unwrap_or_default(),
                title: p.title.clone(),
                command: p.command.clone(),
                file: p.file.clone(),
                diff: p.diff.clone(),
                output: cap_opt_output(p.output.clone(), MAX_TOOL_OUTPUT_BYTES),
                summary: None,
                done: true,
                error: p.error,
                exit_code: p.exit_code,
                status: p.status,
                offset: Some(self.text_units),
            });
        }
        self.enforce_tool_output_budget();
    }
}

/// Formats a Unix timestamp in milliseconds as an RFC-3339 / ISO-8601 UTC string (`YYYY-MM-DDTHH:MM:SS.mmmZ`).
pub fn format_iso_utc_ms(unix_ms: u64) -> String {
    let total_secs = (unix_ms / 1000) as i64;
    let millis = unix_ms % 1000;
    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant's civil_from_days algorithm (exact Gregorian calendar).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    if m <= 2 {
        y += 1;
    }

    format!("{y:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

pub fn now_iso_utc() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    format_iso_utc_ms(ms)
}

/// Atomically updates `<session_dir>/<chat_id>.json` with `snapshot` by updating
/// the last `inProgress: true` assistant message while preserving every other
/// field in the chat JSON.
pub fn write_through_chat_json(
    session_dir: &str,
    chat_id: &str,
    snapshot: &TurnSnapshot,
) -> io::Result<bool> {
    if !is_valid_chat_id(chat_id) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid chat_id",
        ));
    }
    let dir = Path::new(session_dir);
    if !dir.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "session_dir must be absolute",
        ));
    }
    let path = chat_file(dir, chat_id);
    let raw = match fs::read_to_string(&path) {
        Ok(r) => r,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(err),
    };
    let mut doc: Value = serde_json::from_str(&raw)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;

    let Some(root) = doc.as_object_mut() else {
        return Ok(false);
    };
    let now = now_iso_utc();
    let message_count = root
        .get("messages")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let msg_agent: Option<String> = {
        let Some(messages) = root.get_mut("messages").and_then(Value::as_array_mut) else {
            return Ok(false);
        };

        let target = messages.iter_mut().rev().find(|entry| {
            entry.get("role").and_then(Value::as_str) == Some("assistant")
                && entry.get("inProgress").and_then(Value::as_bool) == Some(true)
        });

        let Some(Value::Object(msg)) = target else {
            return Ok(false);
        };

        // Keep host timestamps when a foreground run finishes detached. For a
        // queued daemon start use the accumulator clock, not the disk write time.
        if let Some(start) = snapshot.dispatch_ms {
            msg.entry("historyStartedAt").or_insert(json!(start));
            if let Some(metrics) = msg.get_mut("historyMetrics").and_then(Value::as_object_mut) {
                let dispatch = metrics
                    .get("dispatchedAt")
                    .and_then(Value::as_u64)
                    .unwrap_or(start);
                metrics.insert("dispatchedAt".into(), json!(dispatch));
                if let Some(ready) = metrics.remove("readyAt").and_then(|v| v.as_u64()) {
                    metrics.insert("queueMs".into(), json!(dispatch.checked_sub(ready)));
                }
                if let Some(ms) = snapshot.first_text_ms.and_then(|t| t.checked_sub(dispatch)) {
                    metrics.entry("firstTextMs").or_insert(json!(ms));
                }
                let previous = metrics
                    .get("engineRetries")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                metrics.insert(
                    "engineRetries".into(),
                    json!(snapshot.retries.max(previous)),
                );
            }
        }
        msg.insert("text".to_owned(), Value::String(snapshot.text.clone()));
        if !snapshot.thoughts.is_empty() {
            msg.insert("thoughts".to_owned(), json!(snapshot.thoughts));
            msg.insert("thoughtOffsets".to_owned(), json!(snapshot.thought_offsets));
        }
        if !snapshot.tools.is_empty() {
            if let Ok(tools_val) = serde_json::to_value(&snapshot.tools) {
                msg.insert("tools".to_owned(), tools_val);
            }
        }
        if let Some(usage) = &snapshot.usage {
            msg.insert("usage".to_owned(), usage.clone());
        }
        if let Some(model) = &snapshot.model {
            msg.insert("model".to_owned(), Value::String(model.clone()));
        }
        if let Some(agent) = &snapshot.agent {
            let missing_agent = msg
                .get("agent")
                .and_then(Value::as_str)
                .is_none_or(|s| s.trim().is_empty());
            if missing_agent {
                msg.insert("agent".to_owned(), Value::String(agent.clone()));
            }
        }
        if let Some(err) = &snapshot.error {
            msg.insert("error".to_owned(), Value::String(err.clone()));
        }
        if snapshot.completed {
            msg.insert("inProgress".to_owned(), Value::Bool(false));
            let stop = if snapshot.quota_stop {
                "quota_limit"
            } else if snapshot.interrupted == Some(true) {
                "interrupted"
            } else if snapshot.error.is_some() {
                "error"
            } else {
                "completed"
            };
            msg.insert("historyStop".into(), json!(stop));
            msg.insert(
                "at".to_owned(),
                Value::String(
                    snapshot
                        .finished_ms
                        .map(format_iso_utc_ms)
                        .unwrap_or_else(|| now.clone()),
                ),
            );
            if snapshot.interrupted == Some(true) {
                msg.insert("interrupted".to_owned(), Value::Bool(true));
            }
            if let Some(cost) = snapshot.cost_usd {
                msg.insert("costUsd".to_owned(), json!(cost));
            }
        }
        msg.get("agent")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };

    if let Some(sid) = snapshot
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let agent_key = snapshot
            .agent
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or(msg_agent)
            .or_else(|| {
                root.get("agent")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
            });
        if let Some(agent_key) = agent_key {
            if !root.get("sessions").is_some_and(Value::is_object) {
                root.insert("sessions".to_owned(), json!({}));
            }
            if let Some(sessions) = root.get_mut("sessions").and_then(Value::as_object_mut) {
                let entry = sessions.entry(agent_key).or_insert_with(|| json!({}));
                if !entry.is_object() {
                    *entry = json!({});
                }
                entry["id"] = json!(sid);
                // The agent has read everything up to its own reply: the next briefing starts after it.
                if snapshot.completed {
                    entry["seen"] = json!(message_count);
                }
            }
        }
    }

    root.insert("updatedAt".to_owned(), Value::String(now));
    write_chat_document(&path, &doc)?;
    Ok(true)
}

/// Atomically records the start of a detached queued turn in `<session_dir>/<chat_id>.json`:
/// removes `popped_turn_id` from `chat.turnQueue.turns` (and `turn:<id>` from `chat.turnQueue.order`),
/// appends `{ role: "user", text, at }` and `{ role: "assistant", text: "", model, inProgress: true, at }`
/// to `chat.messages`, and saves atomically.
#[allow(clippy::too_many_arguments)]
pub fn start_detached_turn_chat_json(
    session_dir: &str,
    chat_id: &str,
    popped_turn_id: &str,
    user_text: &str,
    attachments: &[Value],
    model: Option<&str>,
    agent: Option<&str>,
    remaining_turn_ids: &[String],
) -> io::Result<bool> {
    let _ = remaining_turn_ids;
    if !is_valid_chat_id(chat_id) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid chat_id",
        ));
    }
    let dir = Path::new(session_dir);
    if !dir.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "session_dir must be absolute",
        ));
    }
    let path = chat_file(dir, chat_id);
    let raw = match fs::read_to_string(&path) {
        Ok(r) => r,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(err),
    };
    let mut doc: Value = serde_json::from_str(&raw)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;

    let Some(root) = doc.as_object_mut() else {
        return Ok(false);
    };

    let mut queued = None;
    if let Some(tq) = root.get_mut("turnQueue").and_then(Value::as_object_mut) {
        if let Some(turns) = tq.get_mut("turns").and_then(Value::as_array_mut) {
            if let Some(pos) = turns
                .iter()
                .position(|t| t["id"].as_str() == Some(popped_turn_id))
            {
                queued = Some(turns.remove(pos));
            }
            turns.retain(|entry| entry.get("id").and_then(Value::as_str) != Some(popped_turn_id));
        }
        if let Some(order) = tq.get_mut("order").and_then(Value::as_array_mut) {
            let turn_key = format!("turn:{popped_turn_id}");
            let sched_key = format!("scheduled:{popped_turn_id}");
            order.retain(|entry| {
                entry
                    .as_str()
                    .is_none_or(|s| s != turn_key && s != sched_key)
            });
        }
    }

    if !root.get("messages").is_some_and(Value::is_array) {
        root.insert("messages".to_owned(), Value::Array(Vec::new()));
    }
    let now = now_iso_utc();
    if let Some(messages) = root.get_mut("messages").and_then(Value::as_array_mut) {
        let mut user_msg = Map::new();
        user_msg.insert("role".to_owned(), Value::String("user".to_owned()));
        user_msg.insert("text".to_owned(), Value::String(user_text.to_owned()));
        user_msg.insert("at".to_owned(), Value::String(now.clone()));
        if !attachments.is_empty() {
            user_msg.insert("attachments".to_owned(), Value::Array(attachments.to_vec()));
        }
        messages.push(Value::Object(user_msg));

        let mut asst_msg = Map::new();
        let turn = queued.unwrap_or_default();
        if let Ok(id) = crate::auth::random_hex(16) {
            asst_msg.insert("historyRunId".into(), json!(id));
        }
        asst_msg.insert(
            "hostVersion".into(),
            json!(format!("clankerd-{}", env!("CARGO_PKG_VERSION"))),
        );
        asst_msg.insert("historyMetrics".into(), json!({
            "build":crate::state::compute_current_exe_sha256(),
            "queued":true,"scheduled":turn["scheduled"] == true,"readyAt":turn["historyQueuedAt"].as_u64(),
            "steers":0,"engineRetries":0,"retryCount":turn["retryCount"].as_u64().unwrap_or(0),
            "followUpOf":turn["retryOf"].as_str().or(turn["followUpOf"].as_str()),
            "followUpKind":if turn["retryOf"].is_string(){Some("retry")}else if turn["postTurnMeta"]["mode"]=="command"{Some("autoFix")}else{None}
        }));
        asst_msg.insert("role".to_owned(), Value::String("assistant".to_owned()));
        asst_msg.insert("text".to_owned(), Value::String(String::new()));
        if let Some(m) = model.map(str::trim).filter(|s| !s.is_empty()) {
            asst_msg.insert("model".to_owned(), Value::String(m.to_owned()));
            // The queue knows the id the editor uses for the model; `m` is the tool's own name for it.
            let id = turn["modelId"]
                .as_str()
                .filter(|id| !matches!(*id, "" | "auto"));
            asst_msg.insert("modelId".to_owned(), json!(id.unwrap_or(m)));
        }
        if let Some(a) = agent.map(str::trim).filter(|s| !s.is_empty()) {
            asst_msg.insert("agent".to_owned(), Value::String(a.to_owned()));
        }
        asst_msg.insert("inProgress".to_owned(), Value::Bool(true));
        asst_msg.insert("at".to_owned(), Value::String(now.clone()));
        messages.push(Value::Object(asst_msg));
    }

    root.insert("updatedAt".to_owned(), Value::String(now));
    write_chat_document(&path, &doc)?;
    Ok(true)
}

/// Atomically sets `chat.turnQueue.paused = true` in `<session_dir>/<chat_id>.json`.
pub fn pause_detached_queue_chat_json(session_dir: &str, chat_id: &str) -> io::Result<bool> {
    if !is_valid_chat_id(chat_id) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid chat_id",
        ));
    }
    let dir = Path::new(session_dir);
    if !dir.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "session_dir must be absolute",
        ));
    }
    let path = chat_file(dir, chat_id);
    let raw = match fs::read_to_string(&path) {
        Ok(r) => r,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(err),
    };
    let mut doc: Value = serde_json::from_str(&raw)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;

    let Some(root) = doc.as_object_mut() else {
        return Ok(false);
    };
    if !root.get("turnQueue").is_some_and(Value::is_object) {
        root.insert("turnQueue".to_owned(), json!({}));
    }
    if let Some(tq) = root.get_mut("turnQueue").and_then(Value::as_object_mut) {
        tq.insert("paused".to_owned(), Value::Bool(true));
    }
    root.insert("updatedAt".to_owned(), Value::String(now_iso_utc()));
    write_chat_document(&path, &doc)?;
    Ok(true)
}

/// Ordered durable `ChatStore` write-through operations processed by [`TurnJournalWriter`].
#[derive(Debug, Clone)]
pub enum JournalOp {
    FlushTurn {
        session_dir: String,
        chat_id: String,
        snapshot: TurnSnapshot,
    },
    StartDetachedTurn {
        session_dir: String,
        chat_id: String,
        popped_turn_id: String,
        user_text: String,
        attachments: Vec<Value>,
        model: Option<String>,
        agent: Option<String>,
        remaining_turn_ids: Vec<String>,
    },
    PauseDetachedQueue {
        session_dir: String,
        chat_id: String,
    },
}

impl JournalOp {
    fn key(&self) -> (&str, &str) {
        match self {
            Self::FlushTurn {
                session_dir,
                chat_id,
                ..
            }
            | Self::StartDetachedTurn {
                session_dir,
                chat_id,
                ..
            }
            | Self::PauseDetachedQueue {
                session_dir,
                chat_id,
            } => (session_dir.as_str(), chat_id.as_str()),
        }
    }
}

#[derive(Default)]
struct JournalQueue {
    ops: VecDeque<JournalOp>,
    closed: bool,
}

/// Dedicated background writer that executes ordered durable write-through
/// operations off the hot streaming thread.
pub struct TurnJournalWriter {
    shared: Arc<(Mutex<JournalQueue>, Condvar)>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl Default for TurnJournalWriter {
    fn default() -> Self {
        Self::start()
    }
}

impl TurnJournalWriter {
    pub fn start() -> Self {
        let shared = Arc::new((Mutex::new(JournalQueue::default()), Condvar::new()));
        let bg = Arc::clone(&shared);
        let worker = thread::Builder::new()
            .name("clankerd-journal".into())
            .spawn(move || {
                let (lock_q, cv) = &*bg;
                loop {
                    let next = {
                        let mut q = lock_q
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        while q.ops.is_empty() && !q.closed {
                            q = cv
                                .wait(q)
                                .unwrap_or_else(std::sync::PoisonError::into_inner);
                        }
                        if let Some(op) = q.ops.pop_front() {
                            Some(op)
                        } else if q.closed {
                            break;
                        } else {
                            None
                        }
                    };
                    if let Some(op) = next {
                        execute_journal_op(op);
                    }
                }
            })
            .ok();
        Self {
            shared,
            worker: Mutex::new(worker),
        }
    }

    /// Enqueues an ordered journal operation without blocking the caller.
    /// Non-completed `FlushTurn` updates for the same `(session_dir, chat_id)`
    /// coalesce in place when no turn-boundary op follows them.
    pub fn enqueue_op(&self, op: JournalOp) {
        let (lock_q, cv) = &*self.shared;
        let mut q = lock_q
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if q.closed {
            return;
        }
        if let JournalOp::FlushTurn {
            ref session_dir,
            ref chat_id,
            ref snapshot,
        } = op
        {
            for existing in q.ops.iter_mut().rev() {
                if existing.key() != (session_dir.as_str(), chat_id.as_str()) {
                    continue;
                }
                match existing {
                    JournalOp::FlushTurn {
                        snapshot: prev_snap,
                        ..
                    } if !prev_snap.completed => {
                        *prev_snap = snapshot.clone();
                        cv.notify_one();
                        return;
                    }
                    _ => break,
                }
            }
        }
        q.ops.push_back(op);
        cv.notify_one();
    }

    /// Enqueues a durable snapshot flush without blocking the caller.
    pub fn enqueue(&self, session_dir: String, chat_id: String, snapshot: TurnSnapshot) {
        self.enqueue_op(JournalOp::FlushTurn {
            session_dir,
            chat_id,
            snapshot,
        });
    }

    /// Drains all queued writes and joins the background journal thread.
    pub fn shutdown(&self) {
        let (lock_q, cv) = &*self.shared;
        {
            let mut q = lock_q
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            q.closed = true;
            cv.notify_all();
        }
        let handle = self
            .worker
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(h) = handle {
            let _ = h.join();
        }
    }
}

fn execute_journal_op(op: JournalOp) {
    match op {
        JournalOp::FlushTurn {
            session_dir,
            chat_id,
            snapshot,
        } => {
            if let Err(err) = write_through_chat_json(&session_dir, &chat_id, &snapshot) {
                clanker_core::log_line!(
                    "clankerd: detached write-through failed for {chat_id}: {err}"
                );
            }
        }
        JournalOp::StartDetachedTurn {
            session_dir,
            chat_id,
            popped_turn_id,
            user_text,
            attachments,
            model,
            agent,
            remaining_turn_ids,
        } => {
            if let Err(err) = start_detached_turn_chat_json(
                &session_dir,
                &chat_id,
                &popped_turn_id,
                &user_text,
                &attachments,
                model.as_deref(),
                agent.as_deref(),
                &remaining_turn_ids,
            ) {
                clanker_core::log_line!(
                    "clankerd: start detached turn failed for {chat_id}: {err}"
                );
            }
        }
        JournalOp::PauseDetachedQueue {
            session_dir,
            chat_id,
        } => {
            if let Err(err) = pause_detached_queue_chat_json(&session_dir, &chat_id) {
                clanker_core::log_line!(
                    "clankerd: pause detached queue failed for {chat_id}: {err}"
                );
            }
        }
    }
}

impl Drop for TurnJournalWriter {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clanker_core::chat_store::write_json_atomic;
    use clanker_protocol::events::{TurnCompletePayload, UsageDetail};
    use std::collections::BTreeMap;

    #[test]
    fn formats_known_utc_timestamps() {
        assert_eq!(format_iso_utc_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            format_iso_utc_ms(1_700_000_000_123),
            "2023-11-14T22:13:20.123Z"
        );
        // Leap day 2024-02-29T12:34:56.789Z
        assert_eq!(
            format_iso_utc_ms(1_709_210_096_789),
            "2024-02-29T12:34:56.789Z"
        );
    }

    #[test]
    fn accumulator_tracks_text_thoughts_tools_usage_error_and_completion() {
        let mut acc = TurnAccumulator::default();
        acc.reset(Some("claude"), Some("sonnet"));

        acc.apply(&StreamEvent::Thought {
            text: "First ".into(),
            agent: Some("claude".into()),
            extra: BTreeMap::new(),
        });
        acc.apply(&StreamEvent::Thought {
            text: "thought".into(),
            agent: None,
            extra: BTreeMap::new(),
        });
        acc.apply(&StreamEvent::Delta {
            text: "Hello ".into(),
            model: Some("claude-sonnet-4-6".into()),
            agent: Some("claude".into()),
            agy_quota_error: None,
            extra: BTreeMap::new(),
        });
        acc.apply(&StreamEvent::ToolStart(Box::new(ToolStartPayload {
            tool_id: Some("t1".into()),
            name: "Bash".into(),
            command: Some("ls".into()),
            ..ToolStartPayload::default()
        })));
        acc.apply(&StreamEvent::ToolProgress(Box::new(ToolProgressPayload {
            tool_id: "t1".into(),
            output: Some("a.txt\n".into()),
            append: Some(true),
            ..ToolProgressPayload::default()
        })));
        acc.apply(&StreamEvent::ToolEnd(Box::new(ToolEndPayload {
            tool_id: Some("t1".into()),
            output: Some("a.txt\nb.txt\n".into()),
            exit_code: Some(0),
            ..ToolEndPayload::default()
        })));
        acc.apply(&StreamEvent::Delta {
            text: "world!".into(),
            model: None,
            agent: None,
            agy_quota_error: None,
            extra: BTreeMap::new(),
        });
        acc.apply(&StreamEvent::TokenUsage {
            agent: Some("claude".into()),
            input_tokens: 100,
            output_tokens: 50,
            total_tokens: 150,
            extra: BTreeMap::new(),
        });
        acc.apply(&StreamEvent::TurnComplete(Box::new(TurnCompletePayload {
            agent: Some("claude".into()),
            cost_usd: Some(0.012),
            total_tokens: Some(150),
            usage: Some(UsageDetail {
                fresh: 100,
                cached_input: 0,
                cache_write: 0,
                cache_write_1h: None,
                output: 50,
                peak_prompt: None,
                extra: BTreeMap::new(),
            }),
            ..TurnCompletePayload::default()
        })));

        let snap = acc.snapshot();
        assert_eq!(snap.text, "Hello world!");
        assert_eq!(snap.thoughts, vec!["First thought".to_owned()]);
        assert_eq!(snap.thought_offsets.len(), 1);
        assert_eq!(snap.tools.len(), 1);
        assert_eq!(snap.tools[0].name, "Bash");
        assert!(snap.tools[0].done);
        assert_eq!(snap.tools[0].exit_code, Some(0));
        assert_eq!(snap.tools[0].output.as_deref(), Some("a.txt\nb.txt\n"));
        assert_eq!(snap.model.as_deref(), Some("claude-sonnet-4-6"));
        assert_eq!(snap.agent.as_deref(), Some("claude"));
        assert_eq!(snap.total_tokens, Some(150));
        assert_eq!(snap.cost_usd, Some(0.012));
        assert!(snap.completed);
        assert_eq!(snap.usage.as_ref().unwrap()["output"], 50);
    }

    #[test]
    fn offsets_count_the_way_the_clients_do() {
        let mut acc = TurnAccumulator::default();
        let event = |v: Value| serde_json::from_value::<StreamEvent>(v).unwrap();
        acc.reset(Some("claude"), None);
        acc.apply(&event(json!({ "type": "delta", "text": "Grüße 🚀" })));
        acc.apply(&event(json!({ "type": "thought", "text": "hm" })));
        acc.apply(&event(
            json!({ "type": "tool_start", "toolId": "t1", "name": "Bash" }),
        ));
        let snap = acc.snapshot();
        assert_eq!(snap.thought_offsets, vec![8]);
        assert_eq!(snap.tools[0].offset, Some(8));
    }

    #[test]
    fn detached_queue_clocks_exclude_journal_write_latency() {
        let dir =
            std::env::temp_dir().join(format!("clankerd-queue-metrics-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("chat-42.json");
        write_json_atomic(&file,&json!({"id":"chat-42","turnQueue":{"turns":[{"id":"q","modelId":"catalog-model","historyQueuedAt":100,"retryCount":2}]}})).unwrap();
        let path = dir.to_str().unwrap();
        start_detached_turn_chat_json(
            path,
            "chat-42",
            "q",
            "prompt",
            &[],
            Some("model"),
            Some("agent"),
            &[],
        )
        .unwrap();
        let snapshot = TurnSnapshot {
            dispatch_ms: Some(500),
            first_text_ms: Some(650),
            finished_ms: Some(850),
            completed: true,
            retries: 1,
            ..TurnSnapshot::default()
        };
        write_through_chat_json(path, "chat-42", &snapshot).unwrap();
        let saved: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
        let reply = &saved["messages"][1];
        assert_eq!(reply["model"], "model");
        assert_eq!(reply["modelId"], "catalog-model");
        assert_eq!(reply["historyStartedAt"], 500);
        assert_eq!(reply["at"], format_iso_utc_ms(850));
        assert_eq!(reply["historyMetrics"]["queueMs"], 400);
        assert_eq!(reply["historyMetrics"]["firstTextMs"], 150);
        assert_eq!(reply["historyMetrics"]["engineRetries"], 1);
        assert_eq!(reply["historyMetrics"]["retryCount"], 2);
        assert_eq!(reply["historyMetrics"]["build"].as_str().unwrap().len(), 64);
        assert_eq!(reply["historyStop"], "completed");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn write_through_updates_last_in_progress_assistant_and_preserves_other_fields() {
        let dir = std::env::temp_dir().join(format!(
            "clankerd-journal-test-{}-{}",
            std::process::id(),
            crate::state::now_unix_ms()
        ));
        fs::create_dir_all(&dir).unwrap();
        let chat_path = dir.join("chat-42.json");
        let initial = json!({
            "id": "chat-42",
            "title": "Preserve Me",
            "projectId": "proj-9",
            "pinned": true,
            "customMeta": { "keep": 123 },
            "messages": [
                { "role": "user", "text": "Prompt 1", "at": "2026-01-01T00:00:00Z" },
                { "role": "assistant", "text": "Old done reply", "at": "2026-01-01T00:01:00Z" },
                { "role": "user", "text": "Prompt 2", "at": "2026-01-01T00:02:00Z" },
                { "role": "assistant", "text": "", "agent": "claude", "modelId": "claude-sonnet-4-6", "inProgress": true }
            ]
        });
        write_json_atomic(&chat_path, &initial).unwrap();

        let dir_str = dir.to_string_lossy().into_owned();
        let partial = TurnSnapshot {
            text: "Halfway ".into(),
            thoughts: vec!["Thinking...".into()],
            model: Some("claude-sonnet-4-6".into()),
            agent: Some("claude".into()),
            completed: false,
            ..TurnSnapshot::default()
        };
        assert!(write_through_chat_json(&dir_str, "chat-42", &partial).unwrap());
        let mid: Value = serde_json::from_str(&fs::read_to_string(&chat_path).unwrap()).unwrap();
        assert_eq!(mid["title"], "Preserve Me");
        assert_eq!(mid["pinned"], true);
        assert_eq!(mid["customMeta"]["keep"], 123);
        assert_eq!(mid["messages"][1]["text"], "Old done reply");
        assert_eq!(mid["messages"][3]["text"], "Halfway ");
        assert_eq!(mid["messages"][3]["inProgress"], true);

        let complete = TurnSnapshot {
            text: "Halfway and done!".into(),
            thoughts: vec!["Thinking...".into()],
            usage: Some(json!({ "output": 42 })),
            model: Some("claude-sonnet-4-6".into()),
            agent: Some("claude".into()),
            completed: true,
            ..TurnSnapshot::default()
        };
        assert!(write_through_chat_json(&dir_str, "chat-42", &complete).unwrap());
        let done: Value = serde_json::from_str(&fs::read_to_string(&chat_path).unwrap()).unwrap();
        assert_eq!(done["messages"][3]["text"], "Halfway and done!");
        assert_eq!(done["messages"][3]["inProgress"], false);
        assert_eq!(done["messages"][3]["modelId"], "claude-sonnet-4-6");
        assert_eq!(done["messages"][3]["model"], "claude-sonnet-4-6");
        assert_eq!(done["messages"][3]["usage"]["output"], 42);
        assert!(done["messages"][3]["at"]
            .as_str()
            .is_some_and(|s| s.ends_with('Z')));

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn tool_output_is_bounded_per_tool_and_across_snapshot() {
        let mut acc = TurnAccumulator::default();
        acc.reset(Some("codex"), Some("codex"));

        // 1. Single verbose tool (e.g. ffmpeg) stays capped at MAX_TOOL_OUTPUT_BYTES with valid UTF-8.
        acc.apply(&StreamEvent::ToolStart(Box::new(ToolStartPayload {
            tool_id: Some("t-big".into()),
            name: "bash".into(),
            command: Some("ffmpeg".into()),
            agent: Some("codex".into()),
            ..Default::default()
        })));
        let chunk = "é".repeat(10_000); // 20 KB multi-byte UTF-8 per chunk
        for _ in 0..6 {
            acc.apply(&StreamEvent::ToolProgress(Box::new(ToolProgressPayload {
                tool_id: "t-big".into(),
                output: Some(chunk.clone()),
                append: Some(true),
                agent: Some("codex".into()),
                ..Default::default()
            })));
        }
        let out = acc.snapshot().tools[0].output.clone().unwrap();
        assert!(
            out.len() <= MAX_TOOL_OUTPUT_BYTES,
            "got {} bytes",
            out.len()
        );
        assert!(out.starts_with(TRUNCATED_PREFIX));

        // 2. Many verbose tools stay within MAX_SNAPSHOT_TOOL_OUTPUT_BYTES total.
        let big = "x".repeat(MAX_TOOL_OUTPUT_BYTES);
        for i in 0..50 {
            acc.apply(&StreamEvent::ToolEnd(Box::new(ToolEndPayload {
                tool_id: Some(format!("t-{i}")),
                name: Some("bash".into()),
                output: Some(big.clone()),
                exit_code: Some(0),
                agent: Some("codex".into()),
                ..Default::default()
            })));
        }
        let total_out: usize = acc
            .snapshot()
            .tools
            .iter()
            .map(|t| t.output.as_ref().map_or(0, String::len))
            .sum();
        assert!(
            total_out <= MAX_SNAPSHOT_TOOL_OUTPUT_BYTES,
            "aggregate snapshot tool output {total_out} exceeded budget {MAX_SNAPSHOT_TOOL_OUTPUT_BYTES}"
        );
    }
}
