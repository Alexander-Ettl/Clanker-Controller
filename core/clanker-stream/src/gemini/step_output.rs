//! Pure-`std` filesystem reader for Antigravity (`agy`) `.system_generated` step outputs,
//! background task logs, and `transcript_full.jsonl` fallback entries.
//!
//! Direct port of `ai-chat-panel/lib/agy-step-output.js`.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use regex_lite::Regex;
use serde_json::Value;

const ROOT_DIRS: &[&str] = &["antigravity-cli", "antigravity-ide"];
const MAX_READ: u64 = 256 * 1024;
const TRANSCRIPT_TAIL: u64 = 768 * 1024;
const TASK_LOG_MAX: u64 = 32 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackgroundTask {
    pub id: String,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepResult {
    pub text: String,
    pub task: Option<BackgroundTask>,
}

fn uuid_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$").unwrap()
    })
}

fn task_name_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^task-\d+$").unwrap())
}

fn bg_task_id_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"background task with task id:\s*(\S+)").unwrap())
}

fn bg_task_desc_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?s)Task Description:\s*(.*?)\n(?:Task logs are available|Log output:|Log:)")
            .unwrap()
    })
}

fn preamble_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)^(export\s+\w+=|\$env:\w+\s*=|set\s+-|cd\s|pushd\s|source\s|\.\s|#|unset\s)",
        )
        .unwrap()
    })
}

fn heredoc_suffix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"\s*<<-?\s*['"]?\w+['"]?\s*$"#).unwrap())
}

pub(crate) fn default_home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

/// Locates `<home>/.gemini/<antigravity-cli|antigravity-ide>/brain/<conversation_id>/.system_generated`.
pub fn brain_dir(conversation_id: &str, home: Option<&Path>) -> Option<PathBuf> {
    if !uuid_re().is_match(conversation_id) {
        return None;
    }
    let owned_home;
    let base = match home {
        Some(h) => h,
        None => {
            owned_home = default_home_dir()?;
            &owned_home
        }
    };
    for root in ROOT_DIRS {
        let dir = base
            .join(".gemini")
            .join(root)
            .join("brain")
            .join(conversation_id)
            .join(".system_generated");
        if dir.is_dir() {
            return Some(dir);
        }
    }
    None
}

/// Locates `<brain>/<conversation_id>/.system_generated/logs/transcript.jsonl` (falling back to `transcript_full.jsonl`).
pub fn transcript_file_path(conversation_id: &str, home: Option<&Path>) -> Option<PathBuf> {
    let dir = brain_dir(conversation_id, home)?;
    for name in ["transcript.jsonl", "transcript_full.jsonl"] {
        let candidate = dir.join("logs").join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Parsed subagent error notification from an `agy` `SYSTEM_MESSAGE` entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubagentSystemError {
    pub role: String,
    pub subagent_type: String,
    pub conversation_id: String,
    pub error: String,
}

fn subagent_sys_err_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"The subagent\s+(.+?)\s+\(([^)]+)\)\s+with id\s+"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})"\s+encountered an error[^:\n]*:\s*([\s\S]+?)(?:\n</SYSTEM_MESSAGE>|$)"#,
        )
        .unwrap()
    })
}

fn subagent_role_mention_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"The subagent\s+(.+?)\s+\([^)]+\)\s+with id\s+"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})""#,
        )
        .unwrap()
    })
}

fn quota_reset_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)Resets in\s+([0-9hms\s]+?)(?:\.|$)").unwrap())
}

/// Parses an `agy` `<SYSTEM_MESSAGE>` announcing that a subagent errored/stopped.
pub fn parse_subagent_error_system_message(content: &str) -> Option<SubagentSystemError> {
    let caps = subagent_sys_err_re().captures(content)?;
    let role = caps.get(1)?.as_str().trim().to_owned();
    let subagent_type = caps.get(2)?.as_str().trim().to_owned();
    let conversation_id = caps.get(3)?.as_str().trim().to_owned();
    let raw_err = caps.get(4)?.as_str().trim();
    let error = raw_err.split_whitespace().collect::<Vec<_>>().join(" ");
    if role.is_empty() || conversation_id.is_empty() || error.is_empty() {
        return None;
    }
    Some(SubagentSystemError {
        role,
        subagent_type,
        conversation_id,
        error,
    })
}

/// Formats a concise inline warning notice for a failed subagent.
pub fn format_subagent_error_notice(role: &str, error: &str) -> String {
    let clean_role = role.trim();
    let who = if clean_role.is_empty() {
        "Subagent".to_owned()
    } else {
        format!("Subagent \"{clean_role}\"")
    };
    let upper = error.to_ascii_uppercase();
    if upper.contains("RESOURCE_EXHAUSTED")
        || upper.contains("QUOTA REACHED")
        || upper.contains("HTTP 429")
        || upper.contains("CODE 429")
    {
        if let Some(reset) = quota_reset_re()
            .captures(error)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().trim())
            .filter(|s| !s.is_empty())
        {
            return format!("{who} hit Gemini quota limit (resets in {reset}).");
        }
        return format!("{who} hit Gemini quota limit.");
    }
    let flat: String = error
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(260)
        .collect();
    format!("{who} failed: {flat}")
}

/// Formats a compact status summary for a failed subagent card.
pub fn format_subagent_error_short(error: &str) -> String {
    let upper = error.to_ascii_uppercase();
    if upper.contains("RESOURCE_EXHAUSTED")
        || upper.contains("QUOTA REACHED")
        || upper.contains("HTTP 429")
        || upper.contains("CODE 429")
    {
        if let Some(reset) = quota_reset_re()
            .captures(error)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().trim())
            .filter(|s| !s.is_empty())
        {
            return format!("Quota limit (resets in {reset})");
        }
        return "Quota limit reached".to_owned();
    }
    let flat: String = error.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > 80 {
        let prefix: String = flat.chars().take(79).collect();
        format!("{prefix}…")
    } else {
        flat
    }
}

/// Extracts `(conversation_id, role)` pairs from `manage_subagents` JSON lists or `SYSTEM_MESSAGE` notices.
pub fn extract_subagent_roles_from_text(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    // 1. JSON array inside `manage_subagents` output: [{"role":"...","conversationId":"..."}]
    if let (Some(start), Some(end)) = (text.find('['), text.rfind(']')) {
        if end > start {
            if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&text[start..=end]) {
                for item in items {
                    let cid = item
                        .get("conversationId")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    let role = item
                        .get("role")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    if uuid_re().is_match(cid) && !role.is_empty() {
                        out.push((cid.to_owned(), role.to_owned()));
                    }
                }
            }
        }
    }
    // 2. SYSTEM_MESSAGE lines: `The subagent <Role> (<type>) with id "<uuid>"`
    for caps in subagent_role_mention_re().captures_iter(text) {
        if let (Some(role), Some(cid)) = (caps.get(1), caps.get(2)) {
            let r = role.as_str().trim();
            let c = cid.as_str().trim();
            if !r.is_empty() && uuid_re().is_match(c) {
                out.push((c.to_owned(), r.to_owned()));
            }
        }
    }
    out
}

/// Reads a `SYSTEM_MESSAGE` step's content from `logs/transcript.jsonl` or `logs/transcript_full.jsonl`.
pub fn read_step_system_message(
    conversation_id: &str,
    step_index: i64,
    home: Option<&Path>,
) -> Option<String> {
    if step_index < 0 {
        return None;
    }
    let dir = brain_dir(conversation_id, home)?;
    let needle_compact = format!("\"step_index\":{step_index},");
    let needle_spaced = format!("\"step_index\": {step_index},");
    for file_name in ["transcript.jsonl", "transcript_full.jsonl"] {
        let transcript_path = dir.join("logs").join(file_name);
        let Ok((tail, whole)) = read_part(&transcript_path, TRANSCRIPT_TAIL, true) else {
            continue;
        };
        let mut lines: Vec<&str> = tail.split('\n').collect();
        if !whole && !lines.is_empty() {
            lines.remove(0);
        }
        for line in lines.into_iter().rev() {
            if !line.contains(&needle_compact) && !line.contains(&needle_spaced) {
                continue;
            }
            let Ok(entry) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if entry.get("step_index").and_then(Value::as_i64) == Some(step_index)
                && entry.get("type").and_then(Value::as_str) == Some("SYSTEM_MESSAGE")
            {
                if let Some(content) = entry
                    .get("content")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    return Some(content.to_owned());
                }
            }
        }
    }
    None
}

/// Finds a subagent's human-readable role name for `subagent_id` by scanning the parent conversation's transcript.
pub fn find_subagent_role(conversation_id: &str, subagent_id: &str, home: Option<&Path>) -> String {
    if !uuid_re().is_match(subagent_id) {
        return String::new();
    }
    let Some(dir) = brain_dir(conversation_id, home) else {
        return String::new();
    };
    for file_name in ["transcript.jsonl", "transcript_full.jsonl"] {
        let transcript_path = dir.join("logs").join(file_name);
        let Ok((tail, whole)) = read_part(&transcript_path, TRANSCRIPT_TAIL, true) else {
            continue;
        };
        let mut lines: Vec<&str> = tail.split('\n').collect();
        if !whole && !lines.is_empty() {
            lines.remove(0);
        }
        for line in lines.into_iter().rev() {
            if !line.contains(subagent_id) {
                continue;
            }
            let Ok(entry) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            let content = entry.get("content").and_then(Value::as_str).unwrap_or("");
            for (cid, role) in extract_subagent_roles_from_text(content) {
                if cid.eq_ignore_ascii_case(subagent_id) && !role.is_empty() {
                    return role;
                }
            }
        }
    }
    String::new()
}

/// Reads the first `max` bytes of `file`, or its last `max` bytes when `from_end` is true.
fn read_part(file: &Path, max: u64, from_end: bool) -> std::io::Result<(String, bool)> {
    let mut f = File::open(file)?;
    let size = f.metadata()?.len();
    let length = size.min(max);
    let start = if from_end { size - length } else { 0 };
    if start > 0 {
        f.seek(SeekFrom::Start(start))?;
    }
    let mut buf = vec![0u8; length as usize];
    let mut read_total = 0usize;
    while read_total < buf.len() {
        let n = f.read(&mut buf[read_total..])?;
        if n == 0 {
            break;
        }
        read_total += n;
    }
    buf.truncate(read_total);
    let text = String::from_utf8_lossy(&buf).into_owned();
    Ok((text, length == size))
}

/// Strips `Created At:` and `Completed At:` header lines agy prepends to step results.
pub fn clean_result(text: &str) -> String {
    text.replace("\r\n", "\n")
        .split('\n')
        .filter(|line| !line.starts_with("Created At:") && !line.starts_with("Completed At:"))
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_owned()
}

/// Extracts `{ id, description }` when a step output announces a background task.
pub fn parse_background_task(text: &str) -> Option<BackgroundTask> {
    let id = bg_task_id_re().captures(text)?.get(1)?.as_str().to_owned();
    let description = bg_task_desc_re()
        .captures(text)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().trim().to_owned())
        .unwrap_or_default();
    Some(BackgroundTask { id, description })
}

/// Reads the result of one step: first `steps/<step_index>/output.txt`, then `logs/transcript_full.jsonl`.
pub fn read_step_result(
    conversation_id: &str,
    step_index: i64,
    home: Option<&Path>,
) -> Option<StepResult> {
    if step_index < 0 {
        return None;
    }
    let dir = brain_dir(conversation_id, home)?;
    let output_path = dir
        .join("steps")
        .join(step_index.to_string())
        .join("output.txt");
    let mut text = read_part(&output_path, MAX_READ, false)
        .ok()
        .map(|(t, _)| t);

    if text.is_none() {
        let transcript_path = dir.join("logs").join("transcript_full.jsonl");
        if let Ok((tail, whole)) = read_part(&transcript_path, TRANSCRIPT_TAIL, true) {
            let mut lines: Vec<&str> = tail.split('\n').collect();
            if !whole && !lines.is_empty() {
                lines.remove(0);
            }
            let needle_compact = format!("\"step_index\":{step_index},");
            let needle_spaced = format!("\"step_index\": {step_index},");
            for line in lines.into_iter().rev() {
                if !line.contains(&needle_compact) && !line.contains(&needle_spaced) {
                    continue;
                }
                let Ok(entry) = serde_json::from_str::<Value>(line) else {
                    continue;
                };
                if entry.get("step_index").and_then(Value::as_i64) == Some(step_index)
                    && entry.get("type").and_then(Value::as_str) == Some("GENERIC")
                {
                    if let Some(content) = entry.get("content").and_then(Value::as_str) {
                        text = Some(content.to_owned());
                        break;
                    }
                }
            }
        }
    }

    let raw = text?;
    let task = parse_background_task(&raw);
    Some(StepResult {
        text: clean_result(&raw),
        task,
    })
}

/// Reads an `ERROR_MESSAGE` step's text from `logs/transcript.jsonl` or `logs/transcript_full.jsonl`.
pub fn read_step_error(
    conversation_id: &str,
    step_index: i64,
    home: Option<&Path>,
) -> Option<String> {
    if step_index < 0 {
        return None;
    }
    let dir = brain_dir(conversation_id, home)?;
    let needle_compact = format!("\"step_index\":{step_index},");
    let needle_spaced = format!("\"step_index\": {step_index},");
    for file_name in ["transcript.jsonl", "transcript_full.jsonl"] {
        let transcript_path = dir.join("logs").join(file_name);
        let Ok((tail, whole)) = read_part(&transcript_path, TRANSCRIPT_TAIL, true) else {
            continue;
        };
        let mut lines: Vec<&str> = tail.split('\n').collect();
        if !whole && !lines.is_empty() {
            lines.remove(0);
        }
        for line in lines.into_iter().rev() {
            if !line.contains(&needle_compact) && !line.contains(&needle_spaced) {
                continue;
            }
            let Ok(entry) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            let is_err = entry.get("type").and_then(Value::as_str) == Some("ERROR_MESSAGE")
                || entry.get("status").and_then(Value::as_str) == Some("ERROR");
            if entry.get("step_index").and_then(Value::as_i64) == Some(step_index) && is_err {
                let msg = entry
                    .get("error")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .or_else(|| {
                        entry
                            .get("content")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                    });
                if let Some(found) = msg {
                    return Some(found.to_owned());
                }
            }
        }
    }
    None
}

/// Extracts the short task id: `"<conversation>/task-262"` -> `"task-262"`.
pub fn short_task_id(id: &str) -> &str {
    id.rsplit('/').next().unwrap_or("")
}

/// Reads the last (or first, when `head` is true) `lines` non-empty lines of a background task log.
pub fn read_task_log(
    conversation_id: &str,
    task_id: &str,
    home: Option<&Path>,
    lines: usize,
    head: bool,
) -> String {
    let Some(dir) = brain_dir(conversation_id, home) else {
        return String::new();
    };
    let name = short_task_id(task_id);
    if !task_name_re().is_match(name) {
        return String::new();
    }
    let log_path = dir.join("tasks").join(format!("{name}.log"));
    let Ok((text, _)) = read_part(&log_path, TASK_LOG_MAX, !head) else {
        return String::new();
    };
    let kept: Vec<&str> = text
        .split('\n')
        .map(|line| {
            let line = line.strip_suffix('\r').unwrap_or(line);
            match line.rfind('\r') {
                Some(idx) => &line[idx + 1..],
                None => line,
            }
        })
        .filter(|line| !line.trim().is_empty())
        .collect();
    if kept.is_empty() || lines == 0 {
        return String::new();
    }
    let slice = if head {
        &kept[..kept.len().min(lines)]
    } else {
        &kept[kept.len().saturating_sub(lines)..]
    };
    slice.join("\n")
}

/// One-line label for a background task: first non-preamble line of its description or log, capped at 90 chars.
pub fn task_label(description: &str, log: &str) -> String {
    let source = if !description.is_empty() {
        description
    } else {
        log
    };
    let lines: Vec<&str> = source
        .split('\n')
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let picked = lines
        .iter()
        .copied()
        .find(|l| !preamble_re().is_match(l))
        .or_else(|| lines.first().copied())
        .unwrap_or("");
    let cleaned = heredoc_suffix_re().replace(picked, "");
    let char_count = cleaned.chars().count();
    if char_count > 90 {
        let prefix: String = cleaned.chars().take(89).collect();
        format!("{prefix}…")
    } else {
        cleaned.into_owned()
    }
}

/// Finds what a still-running background task executes by scanning `transcript_full.jsonl`.
pub fn find_task_description(conversation_id: &str, task_id: &str, home: Option<&Path>) -> String {
    if task_id.is_empty() {
        return String::new();
    }
    let Some(dir) = brain_dir(conversation_id, home) else {
        return String::new();
    };
    let transcript_path = dir.join("logs").join("transcript_full.jsonl");
    let Ok((tail, whole)) = read_part(&transcript_path, TRANSCRIPT_TAIL, true) else {
        return String::new();
    };
    let mut lines: Vec<&str> = tail.split('\n').collect();
    if !whole && !lines.is_empty() {
        lines.remove(0);
    }
    let needle = format!("task id: {task_id}");
    for line in lines.into_iter().rev() {
        if !line.contains(&needle) {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let content = entry.get("content").and_then(Value::as_str).unwrap_or("");
        if let Some(task) = parse_background_task(content) {
            if task.id == task_id {
                return task.description;
            }
        }
    }
    String::new()
}
