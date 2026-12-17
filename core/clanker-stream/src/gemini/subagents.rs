//! Pure-`std` subagent transcript parser and incremental file tailer for Antigravity (`agy`).
//!
//! Direct port of `ai-chat-panel/lib/agy-subagents.js`.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use clanker_protocol::StreamEvent;
use serde_json::{json, Map, Value};

use crate::common::tools::{field_str, gemini_tool_target, is_agy_edit_tool};

use super::step_output::default_home_dir;

const ROOT_DIRS: &[&str] = &["antigravity-cli", "antigravity-ide"];
pub const DEFAULT_FIND_TIMEOUT: Duration = Duration::from_secs(90);
pub const DEFAULT_IDLE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
pub const DEFAULT_SEND_MESSAGE_SETTLE: Duration = Duration::from_secs(3);

fn is_send_message_tool(name: &str) -> bool {
    let norm: String = name
        .chars()
        .filter(|&c| c != '-' && c != '_')
        .map(|c| c.to_ascii_lowercase())
        .collect();
    norm == "sendmessage"
}

/// Unwraps tool arguments that `agy` double-JSON-encodes (e.g. `"\"C:\\\\x\""` -> `"C:\\x"`).
pub fn plain_args(args: Option<&Value>) -> Value {
    let Some(obj) = args.and_then(Value::as_object) else {
        return Value::Object(Map::new());
    };
    let mut out = Map::with_capacity(obj.len());
    for (key, value) in obj {
        if let Some(s) = value.as_str() {
            if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
                if let Ok(parsed) = serde_json::from_str::<Value>(s) {
                    out.insert(key.clone(), parsed);
                    continue;
                }
            }
        }
        out.insert(key.clone(), value.clone());
    }
    Value::Object(out)
}

/// Strips `Created At:` / `Completed At:` headers and caps output at 2000 chars.
pub fn step_output(content: &str) -> String {
    let joined = content
        .split('\n')
        .filter(|line| !line.starts_with("Created At:") && !line.starts_with("Completed At:"))
        .collect::<Vec<_>>()
        .join("\n");
    joined.trim().chars().take(2000).collect()
}

/// Pending tool call queue pairing `PLANNER_RESPONSE` tool calls with `GENERIC` results in order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TranscriptState {
    pub pending: VecDeque<String>,
    pub parent_id: String,
    pub pending_send_messages: BTreeSet<String>,
    pub send_message_done: bool,
}

/// Result of converting one `transcript.jsonl` entry into viewer subagent events.
#[derive(Debug, Clone, PartialEq)]
pub struct TranscriptStepResult {
    pub events: Vec<Value>,
    pub finished: bool,
}

/// Converts one `agy` subagent transcript JSON entry into viewer events (`thought`, `delta`,
/// `tool_start`, `tool_end`) and reports whether the subagent finished on this entry.
pub fn transcript_events(entry: &Value, state: &mut TranscriptState) -> TranscriptStepResult {
    let mut events = Vec::new();
    let mut finished = false;
    let source = entry.get("source").and_then(Value::as_str).unwrap_or("");
    let entry_type = entry.get("type").and_then(Value::as_str).unwrap_or("");
    if source == "SYSTEM" && entry_type == "ERROR_MESSAGE" {
        let raw_err = {
            let e = field_str(Some(entry), "error").trim();
            if !e.is_empty() {
                e
            } else {
                field_str(Some(entry), "content").trim()
            }
        };
        if !raw_err.is_empty() {
            let clean: String = raw_err
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(360)
                .collect();
            events.push(json!({
                "type": "provider_notice",
                "text": clean,
                "kind": "subagent_error",
                "warning": true,
            }));
        }
        return TranscriptStepResult { events, finished };
    }
    if source != "MODEL" {
        return TranscriptStepResult { events, finished };
    }
    if entry_type == "PLANNER_RESPONSE" {
        let thinking = field_str(Some(entry), "thinking").trim();
        if !thinking.is_empty() {
            events.push(json!({ "type": "thought", "text": thinking }));
        }
        let calls = entry
            .get("tool_calls")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        if !calls.is_empty() {
            state.send_message_done = false;
        }
        let content = field_str(Some(entry), "content").trim();
        if !content.is_empty() {
            events.push(json!({ "type": "delta", "text": content }));
        }
        let step_index = entry.get("step_index").and_then(Value::as_i64).unwrap_or(0);
        for (index, call) in calls.iter().enumerate() {
            let tool_id = format!("{step_index}-{index}");
            let raw_name = {
                let n = field_str(Some(call), "name");
                if n.is_empty() {
                    "tool"
                } else {
                    n
                }
            };
            let params = plain_args(call.get("args"));
            if is_send_message_tool(raw_name) {
                let msg = {
                    let m = field_str(Some(&params), "Message").trim();
                    if !m.is_empty() {
                        m
                    } else {
                        field_str(Some(&params), "message").trim()
                    }
                };
                let recipient = {
                    let r = field_str(Some(&params), "Recipient").trim();
                    if !r.is_empty() {
                        r
                    } else {
                        field_str(Some(&params), "recipient").trim()
                    }
                };
                let is_to_parent = state.parent_id.is_empty()
                    || recipient.is_empty()
                    || recipient.eq_ignore_ascii_case(&state.parent_id)
                    || recipient.eq_ignore_ascii_case("parent");
                if is_to_parent {
                    state.pending_send_messages.insert(tool_id.clone());
                    events.push(json!({
                        "type": "tool_start",
                        "toolId": tool_id,
                        "name": raw_name,
                        "command": "Reported to parent",
                        "file": "",
                    }));
                    if !msg.is_empty() && msg != content {
                        events.push(json!({ "type": "delta", "text": msg }));
                    }
                } else {
                    let target: String = gemini_tool_target(raw_name, Some(&params))
                        .chars()
                        .take(240)
                        .collect();
                    events.push(json!({
                        "type": "tool_start",
                        "toolId": tool_id,
                        "name": raw_name,
                        "command": target,
                        "file": "",
                    }));
                }
                state.pending.push_back(tool_id);
                continue;
            }
            let name = if raw_name == "run_command" {
                "bash"
            } else if is_agy_edit_tool(raw_name) {
                "edit"
            } else {
                raw_name
            };
            let command = gemini_tool_target(raw_name, Some(&params));
            let file = {
                let tf = field_str(Some(&params), "TargetFile");
                if !tf.is_empty() {
                    tf
                } else {
                    field_str(Some(&params), "Path")
                }
            };
            events.push(json!({
                "type": "tool_start",
                "toolId": tool_id,
                "name": name,
                "command": command,
                "file": file,
            }));
            state.pending.push_back(tool_id);
        }
        finished = calls.is_empty()
            && entry.get("status").and_then(Value::as_str) == Some("DONE")
            && (!content.is_empty() || state.send_message_done || thinking.is_empty());
    } else if entry_type == "GENERIC" {
        if let Some(tool_id) = state.pending.pop_front() {
            let failed = entry.get("status").and_then(Value::as_str) == Some("ERROR");
            let err_str = field_str(Some(entry), "error");
            let content_str = step_output(field_str(Some(entry), "content"));
            let has_media = entry
                .get("media")
                .and_then(Value::as_array)
                .is_some_and(|a| !a.is_empty());
            let output = if failed {
                if !err_str.is_empty() {
                    err_str.to_owned()
                } else {
                    content_str
                }
            } else if !content_str.is_empty() {
                content_str
            } else if has_media {
                "image".to_owned()
            } else {
                String::new()
            };
            events.push(json!({
                "type": "tool_end",
                "toolId": tool_id,
                "output": output,
                "error": failed,
            }));
            if state.pending_send_messages.remove(&tool_id) && !failed && state.pending.is_empty() {
                state.send_message_done = true;
            }
        }
    }
    TranscriptStepResult { events, finished }
}

/// Converts a `file://` URI (or raw local path) into a `PathBuf`.
pub fn file_uri_to_path(raw: &str) -> Option<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let Some(rest) = trimmed.strip_prefix("file://") else {
        return Some(PathBuf::from(trimmed));
    };
    let path_part = rest.strip_prefix("localhost").unwrap_or(rest);
    let mut bytes = Vec::with_capacity(path_part.len());
    let raw_bytes = path_part.as_bytes();
    let mut i = 0;
    while i < raw_bytes.len() {
        if raw_bytes[i] == b'%' && i + 2 < raw_bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&raw_bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    bytes.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        bytes.push(raw_bytes[i]);
        i += 1;
    }
    let decoded = String::from_utf8_lossy(&bytes);
    // Windows `file:///C:/...` -> `C:/...`
    let normalized = if decoded.len() >= 3
        && decoded.as_bytes()[0] == b'/'
        && decoded.as_bytes()[1].is_ascii_alphabetic()
        && decoded.as_bytes()[2] == b':'
    {
        &decoded[1..]
    } else {
        decoded.as_ref()
    };
    if normalized.is_empty() {
        None
    } else {
        Some(PathBuf::from(normalized))
    }
}

/// Incremental file cursor tracking one `agy` subagent's `transcript.jsonl`.
#[derive(Debug, Clone)]
pub struct SubagentWatcher {
    pub id: String,
    pub parent_id: String,
    pub conversation_id: Option<String>,
    pub log_path: Option<PathBuf>,
    pub role: String,
    pub type_name: String,
    pub model: Option<String>,
    pub prompt: String,
    pub launched_emitted: bool,
    pub file: Option<PathBuf>,
    pub offset: u64,
    pub partial: String,
    pub state: TranscriptState,
    pub started_at: SystemTime,
    pub last_growth: SystemTime,
}

/// Tracks active `agy` subagents and tails their `transcript.jsonl` files incrementally.
#[derive(Debug, Clone)]
pub struct AgySubagentTracker {
    home: Option<PathBuf>,
    find_timeout: Duration,
    idle_timeout: Duration,
    send_message_settle: Duration,
    watchers: BTreeMap<String, SubagentWatcher>,
    claimed: BTreeSet<PathBuf>,
}

impl Default for AgySubagentTracker {
    fn default() -> Self {
        Self::new()
    }
}

/// Metadata for launching one tracked `agy` subagent.
#[derive(Debug, Clone)]
pub struct SubagentLaunch {
    pub id: String,
    pub parent_id: String,
    pub conversation_id: Option<String>,
    pub log_path: Option<PathBuf>,
    pub role: String,
    pub type_name: String,
    pub prompt: String,
    pub model: Option<String>,
}

impl AgySubagentTracker {
    pub const fn new() -> Self {
        Self {
            home: None,
            find_timeout: DEFAULT_FIND_TIMEOUT,
            idle_timeout: DEFAULT_IDLE_TIMEOUT,
            send_message_settle: DEFAULT_SEND_MESSAGE_SETTLE,
            watchers: BTreeMap::new(),
            claimed: BTreeSet::new(),
        }
    }

    pub fn set_home(&mut self, home: Option<PathBuf>) {
        self.home = home;
    }

    pub fn set_timeouts(&mut self, find_timeout: Duration, idle_timeout: Duration) {
        self.find_timeout = find_timeout;
        self.idle_timeout = idle_timeout;
    }

    pub fn set_send_message_settle(&mut self, settle: Duration) {
        self.send_message_settle = settle;
    }

    pub fn active_count(&self) -> usize {
        self.watchers.len()
    }

    pub fn watcher(&self, id: &str) -> Option<&SubagentWatcher> {
        self.watchers.get(id)
    }

    /// Finds an active watcher's viewer id by child `conversation_id` (case-insensitive).
    pub fn find_id_by_conversation_id(&self, conversation_id: &str) -> Option<String> {
        let target = conversation_id.trim();
        if target.is_empty() {
            return None;
        }
        self.watchers
            .iter()
            .find(|(_, w)| {
                w.conversation_id
                    .as_deref()
                    .is_some_and(|cid| cid.eq_ignore_ascii_case(target))
            })
            .map(|(id, _)| id.clone())
    }

    fn roots(&self) -> Vec<PathBuf> {
        let owned;
        let base = match self.home.as_deref() {
            Some(h) => h,
            None => match default_home_dir() {
                Some(h) => {
                    owned = h;
                    &owned
                }
                None => return Vec::new(),
            },
        };
        ROOT_DIRS
            .iter()
            .map(|dir| base.join(".gemini").join(dir).join("brain"))
            .collect()
    }

    /// Registers a newly launched subagent and returns the initial `subagent_start` + any immediately available events.
    pub fn launch(&mut self, launch: SubagentLaunch, now: SystemTime) -> Vec<StreamEvent> {
        self.launch_inner(launch, false, now)
    }

    /// Registers a subagent whose launch call has already completed (`DONE`), emitting `subagent_start`
    /// and `subagent_end(launched: true)` before polling its transcript so event order stays chronological
    /// even if the subagent already finished.
    pub fn launch_already_started(
        &mut self,
        launch: SubagentLaunch,
        now: SystemTime,
    ) -> Vec<StreamEvent> {
        self.launch_inner(launch, true, now)
    }

    fn launch_inner(
        &mut self,
        launch: SubagentLaunch,
        emit_launched: bool,
        now: SystemTime,
    ) -> Vec<StreamEvent> {
        if self.watchers.contains_key(&launch.id) {
            return Vec::new();
        }
        let id = launch.id.clone();
        let display_role = if launch.role.is_empty() {
            launch.type_name.clone()
        } else {
            launch.role.clone()
        };
        let display_type = if launch.type_name.is_empty() {
            "self".to_owned()
        } else {
            launch.type_name.clone()
        };
        let state = TranscriptState {
            parent_id: launch.parent_id.clone(),
            ..Default::default()
        };
        let watcher = SubagentWatcher {
            id: launch.id,
            parent_id: launch.parent_id,
            conversation_id: launch.conversation_id,
            log_path: launch.log_path,
            role: launch.role,
            type_name: launch.type_name,
            model: launch.model.clone(),
            prompt: launch.prompt.clone(),
            launched_emitted: emit_launched,
            file: None,
            offset: 0,
            partial: String::new(),
            state,
            started_at: now,
            last_growth: now,
        };
        self.watchers.insert(id.clone(), watcher);
        let mut out = vec![StreamEvent::SubagentStart {
            id: id.clone(),
            description: Some(display_role),
            subagent_type: Some(display_type),
            prompt: Some(launch.prompt),
            background: Some(true),
            model: launch.model,
            agent: Some("gemini".to_owned()),
            extra: BTreeMap::new(),
        }];
        if emit_launched {
            out.push(StreamEvent::SubagentEnd {
                id: id.clone(),
                output: Some(String::new()),
                error: Some(false),
                launched: Some(true),
                model: None,
                agent: Some("gemini".to_owned()),
                extra: BTreeMap::new(),
            });
        }
        out.extend(self.poll_one(&id, now));
        out
    }

    /// Updates missing metadata (`role`, `type_name`, `prompt`, `model`, `conversation_id`, `log_path`)
    /// on an active watcher (e.g. when `ACTIVE` lacked `role`/`prompt` and `DONE` supplied them).
    #[allow(clippy::too_many_arguments)]
    pub fn update_metadata(
        &mut self,
        id: &str,
        role: Option<&str>,
        type_name: Option<&str>,
        prompt: Option<&str>,
        model: Option<&str>,
        conversation_id: Option<String>,
        log_path: Option<PathBuf>,
        now: SystemTime,
    ) -> Vec<StreamEvent> {
        let Some(watcher) = self.watchers.get_mut(id) else {
            return Vec::new();
        };
        let mut metadata_changed = false;
        let mut locator_added = false;
        if watcher.conversation_id.is_none() {
            if let Some(cid) = conversation_id.filter(|s| !s.is_empty()) {
                watcher.conversation_id = Some(cid);
                locator_added = true;
            }
        }
        if watcher.log_path.is_none() {
            if let Some(lp) = log_path {
                watcher.log_path = Some(lp);
                locator_added = true;
            }
        }
        if watcher.role.is_empty() {
            if let Some(r) = role.map(str::trim).filter(|s| !s.is_empty()) {
                watcher.role = r.to_owned();
                metadata_changed = true;
            }
        }
        if watcher.type_name.is_empty() {
            if let Some(t) = type_name.map(str::trim).filter(|s| !s.is_empty()) {
                watcher.type_name = t.to_owned();
                metadata_changed = true;
            }
        }
        if watcher.prompt.is_empty() {
            if let Some(p) = prompt.map(str::trim).filter(|s| !s.is_empty()) {
                watcher.prompt = p.to_owned();
                metadata_changed = true;
            }
        }
        if watcher.model.is_none() {
            if let Some(m) = model.map(str::trim).filter(|s| !s.is_empty()) {
                watcher.model = Some(m.to_owned());
                metadata_changed = true;
            }
        }

        let mut out = Vec::new();
        if metadata_changed {
            let display_role = if watcher.role.is_empty() {
                watcher.type_name.clone()
            } else {
                watcher.role.clone()
            };
            let display_type = if watcher.type_name.is_empty() {
                "self".to_owned()
            } else {
                watcher.type_name.clone()
            };
            out.push(StreamEvent::SubagentStart {
                id: id.to_owned(),
                description: Some(display_role),
                subagent_type: Some(display_type),
                prompt: Some(watcher.prompt.clone()),
                background: Some(true),
                model: watcher.model.clone(),
                agent: Some("gemini".to_owned()),
                extra: BTreeMap::new(),
            });
        }
        if locator_added {
            out.extend(self.poll_one(id, now));
        }
        out
    }

    /// Records that `invoke_subagent` returned (subagent continues running in the background).
    pub fn launched(
        &mut self,
        id: &str,
        conversation_id: Option<String>,
        log_path: Option<PathBuf>,
    ) -> Vec<StreamEvent> {
        let Some(watcher) = self.watchers.get_mut(id) else {
            return Vec::new();
        };
        if watcher.conversation_id.is_none() {
            if let Some(cid) = conversation_id.filter(|s| !s.is_empty()) {
                watcher.conversation_id = Some(cid);
            }
        }
        if watcher.log_path.is_none() {
            if let Some(lp) = log_path {
                watcher.log_path = Some(lp);
            }
        }
        let mut out = Vec::new();
        if !watcher.launched_emitted {
            watcher.launched_emitted = true;
            out.push(StreamEvent::SubagentEnd {
                id: id.to_owned(),
                output: Some(String::new()),
                error: Some(false),
                launched: Some(true),
                model: None,
                agent: Some("gemini".to_owned()),
                extra: BTreeMap::new(),
            });
        }
        out.extend(self.poll_one(id, SystemTime::now()));
        out
    }

    /// Marks any active watcher matching `conversation_id` as failed with an inline error event and status summary.
    pub fn fail_by_conversation_id(
        &mut self,
        conversation_id: &str,
        notice_text: &str,
        short_summary: &str,
        now: SystemTime,
    ) -> Vec<StreamEvent> {
        let target_ids: Vec<String> = self
            .watchers
            .iter()
            .filter(|(_, w)| {
                w.conversation_id
                    .as_deref()
                    .is_some_and(|cid| cid.eq_ignore_ascii_case(conversation_id))
            })
            .map(|(id, _)| id.clone())
            .collect();
        let mut out = Vec::new();
        for id in target_ids {
            out.extend(self.poll_one(&id, now));
            if !notice_text.is_empty() {
                out.push(StreamEvent::SubagentEvent {
                    id: id.clone(),
                    event: json!({
                        "type": "provider_notice",
                        "text": notice_text,
                        "kind": "subagent_error",
                        "warning": true,
                    }),
                    model: None,
                    agent: Some("gemini".to_owned()),
                    extra: BTreeMap::new(),
                });
            }
            if self.watchers.remove(&id).is_some() {
                out.push(subagent_status_event_with_summary(
                    &id,
                    "failed",
                    (!short_summary.is_empty()).then(|| short_summary.to_owned()),
                ));
            }
        }
        out
    }

    /// Settles any active watcher matching a child `conversation_id` (e.g. after `manage_subagents` kill).
    pub fn stop_by_conversation_id(
        &mut self,
        conversation_id: &str,
        status: &str,
        now: SystemTime,
    ) -> Vec<StreamEvent> {
        let target_ids: Vec<String> = self
            .watchers
            .iter()
            .filter(|(_, w)| w.conversation_id.as_deref() == Some(conversation_id))
            .map(|(id, _)| id.clone())
            .collect();
        let mut out = Vec::new();
        for id in target_ids {
            if status != "stopped" {
                out.extend(self.poll_one(&id, now));
            }
            if self.watchers.remove(&id).is_some() {
                out.push(subagent_status_event(&id, status));
            }
        }
        out
    }

    /// Records that `invoke_subagent` failed to launch.
    pub fn failed(&mut self, id: &str, output: &str) -> Vec<StreamEvent> {
        self.watchers.remove(id);
        vec![StreamEvent::SubagentEnd {
            id: id.to_owned(),
            output: Some(output.to_owned()),
            error: Some(true),
            launched: Some(false),
            model: None,
            agent: Some("gemini".to_owned()),
            extra: BTreeMap::new(),
        }]
    }

    fn find_transcript(&self, watcher: &SubagentWatcher) -> Option<PathBuf> {
        if let Some(ref lp) = watcher.log_path {
            if lp.exists() {
                return Some(lp.clone());
            }
        }
        let suffix = Path::new(".system_generated")
            .join("logs")
            .join("transcript.jsonl");
        let roots = self.roots();
        if let Some(cid) = watcher.conversation_id.as_deref() {
            for root in &roots {
                let file = root.join(cid).join(&suffix);
                if file.exists() {
                    return Some(file);
                }
            }
            return None;
        }
        let prompt_prefix: String = watcher.prompt.chars().take(120).collect();
        let probe_json = serde_json::to_string(&prompt_prefix).unwrap_or_default();
        let probe = probe_json
            .strip_prefix('"')
            .and_then(|s| s.strip_suffix('"'))
            .unwrap_or(&probe_json);
        let cutoff = watcher
            .started_at
            .checked_sub(Duration::from_secs(15))
            .unwrap_or(SystemTime::UNIX_EPOCH);

        for root in &roots {
            let Ok(entries) = fs::read_dir(root) else {
                continue;
            };
            for entry in entries.flatten() {
                let file = entry.path().join(&suffix);
                if self.claimed.contains(&file) {
                    continue;
                }
                let Ok(meta) = fs::metadata(&file) else {
                    continue;
                };
                if let Ok(mtime) = meta.modified() {
                    if mtime < cutoff {
                        continue;
                    }
                }
                let Ok(mut f) = File::open(&file) else {
                    continue;
                };
                let mut buf = [0u8; 8192];
                let Ok(n) = f.read(&mut buf) else {
                    continue;
                };
                let head = String::from_utf8_lossy(&buf[..n]);
                let parent_ok = watcher.parent_id.is_empty()
                    || head.contains(&format!("sender={}", watcher.parent_id));
                if parent_ok && head.contains(probe) {
                    return Some(file);
                }
            }
        }
        None
    }

    /// Polls one watcher incrementally for new lines in its `transcript.jsonl`.
    pub fn poll_one(&mut self, id: &str, now: SystemTime) -> Vec<StreamEvent> {
        let Some(watcher_snapshot) = self.watchers.get(id).cloned() else {
            return Vec::new();
        };
        let mut watcher = watcher_snapshot;
        if watcher.file.is_none() {
            if let Some(found) = self.find_transcript(&watcher) {
                self.claimed.insert(found.clone());
                watcher.file = Some(found);
            } else {
                let elapsed = now
                    .duration_since(watcher.started_at)
                    .unwrap_or(Duration::ZERO);
                if elapsed > self.find_timeout {
                    self.watchers.remove(id);
                    return vec![subagent_status_event(id, "ended")];
                }
                return Vec::new();
            }
        }
        let file = watcher.file.as_ref().unwrap().clone();
        let Ok(meta) = fs::metadata(&file) else {
            self.watchers.insert(id.to_owned(), watcher);
            return Vec::new();
        };
        let size = meta.len();
        if size < watcher.offset {
            watcher.offset = 0;
            watcher.partial.clear();
        }
        if size == watcher.offset {
            let idle = now
                .duration_since(watcher.last_growth)
                .unwrap_or(Duration::ZERO);
            if watcher.state.send_message_done && idle >= self.send_message_settle {
                self.watchers.remove(id);
                return vec![subagent_status_event(id, "completed")];
            }
            if idle > self.idle_timeout {
                self.watchers.remove(id);
                return vec![subagent_status_event(id, "ended")];
            }
            self.watchers.insert(id.to_owned(), watcher);
            return Vec::new();
        }

        watcher.last_growth = now;
        let Ok(mut f) = File::open(&file) else {
            self.watchers.insert(id.to_owned(), watcher);
            return Vec::new();
        };
        if f.seek(SeekFrom::Start(watcher.offset)).is_err() {
            self.watchers.insert(id.to_owned(), watcher);
            return Vec::new();
        }
        let to_read = (size - watcher.offset) as usize;
        let mut buf = vec![0u8; to_read];
        let mut read_total = 0usize;
        while read_total < buf.len() {
            match f.read(&mut buf[read_total..]) {
                Ok(0) => break,
                Ok(n) => read_total += n,
                Err(_) => {
                    self.watchers.insert(id.to_owned(), watcher);
                    return Vec::new();
                }
            }
        }
        buf.truncate(read_total);
        watcher.offset += read_total as u64;

        let text = String::from_utf8_lossy(&buf);
        let mut combined = String::with_capacity(watcher.partial.len() + text.len());
        combined.push_str(&watcher.partial);
        combined.push_str(&text);
        let mut parts: Vec<&str> = combined.split('\n').collect();
        watcher.partial = parts.pop().unwrap_or("").to_owned();

        let mut out = Vec::new();
        for line in parts {
            if line.trim().is_empty() {
                continue;
            }
            let Ok(entry) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if watcher.model.is_none() {
                if let Some(m) = entry
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    watcher.model = Some(m.to_owned());
                }
            }
            let res = transcript_events(&entry, &mut watcher.state);
            for event in res.events {
                out.push(StreamEvent::SubagentEvent {
                    id: id.to_owned(),
                    event,
                    model: watcher.model.clone(),
                    agent: Some("gemini".to_owned()),
                    extra: BTreeMap::new(),
                });
            }
            if res.finished {
                self.watchers.remove(id);
                out.push(subagent_status_event(id, "completed"));
                return out;
            }
        }
        self.watchers.insert(id.to_owned(), watcher);
        out
    }

    /// Polls every active watcher once.
    pub fn poll_all(&mut self, now: SystemTime) -> Vec<StreamEvent> {
        let ids: Vec<String> = self.watchers.keys().cloned().collect();
        let mut out = Vec::new();
        for id in ids {
            out.extend(self.poll_one(&id, now));
        }
        out
    }

    /// Ends all active watchers (reading any last written transcript steps unless `status == "stopped"`).
    pub fn end_all(&mut self, status: &str, now: SystemTime) -> Vec<StreamEvent> {
        let ids: Vec<String> = self.watchers.keys().cloned().collect();
        let mut out = Vec::new();
        for id in ids {
            if status != "stopped" {
                out.extend(self.poll_one(&id, now));
            }
            if let Some(watcher) = self.watchers.remove(&id) {
                let final_status = if status == "ended" && watcher.state.send_message_done {
                    "completed"
                } else {
                    status
                };
                out.push(subagent_status_event(&id, final_status));
            }
        }
        out
    }
}

fn subagent_status_event(id: &str, status: &str) -> StreamEvent {
    subagent_status_event_with_summary(id, status, None)
}

fn subagent_status_event_with_summary(
    id: &str,
    status: &str,
    summary: Option<String>,
) -> StreamEvent {
    StreamEvent::SubagentStatus {
        id: id.to_owned(),
        status: status.to_owned(),
        summary,
        agent: Some("gemini".to_owned()),
        extra: BTreeMap::new(),
    }
}
