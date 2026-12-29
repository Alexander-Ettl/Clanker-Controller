use std::collections::BTreeMap;
use std::sync::OnceLock;

use clanker_protocol::{InlineImage, QuestionItem, QuestionOption};
use regex_lite::Regex;
use serde_json::Value;

const MAX_INLINE_IMAGES: usize = 2;
const MAX_INLINE_IMAGE_B64: usize = 2 * 1024 * 1024;

pub fn at(value: Option<&Value>) -> &str {
    value.and_then(Value::as_str).unwrap_or("")
}

pub fn field_str<'a>(obj: Option<&'a Value>, key: &str) -> &'a str {
    obj.and_then(|v| v.get(key))
        .and_then(Value::as_str)
        .unwrap_or("")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanStep {
    pub title: String,
    pub status: String,
}

impl PlanStep {
    pub fn is_done(&self) -> bool {
        matches!(self.status.as_str(), "complete" | "completed" | "done")
    }

    pub fn is_active(&self) -> bool {
        let s = self.status.as_str();
        s == "in_progress" || s == "in-progress" || s == "inprogress" || s == "in progress"
    }
}

/// Normalizes plan/todo items across providers (`update_steps`, `TodoWrite`, `todo_list`, `turn/plan/updated`).
pub fn plan_steps(steps: Option<&Value>) -> Vec<PlanStep> {
    let Some(arr) = steps.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let title = ["title", "content", "step", "text"]
                .into_iter()
                .find_map(|k| item.get(k).and_then(Value::as_str))
                .map(str::trim)
                .unwrap_or("");
            if title.is_empty() {
                return None;
            }
            let status = if let Some(done) = item.get("completed").and_then(Value::as_bool) {
                if done { "completed" } else { "pending" }.to_owned()
            } else {
                item.get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("pending")
                    .to_ascii_lowercase()
            };
            Some(PlanStep {
                title: title.to_owned(),
                status,
            })
        })
        .collect()
}

/// One-line label for the active plan step (e.g. `"Run tests (2/4)"` or `"All 4 to-dos done"`).
pub fn steps_label(steps: Option<&Value>) -> String {
    let list = plan_steps(steps);
    if list.is_empty() {
        return String::new();
    }
    let current = list
        .iter()
        .position(PlanStep::is_active)
        .or_else(|| list.iter().position(|s| !s.is_done()));
    match current {
        Some(idx) => format!("{} ({}/{})", list[idx].title, idx + 1, list.len()),
        None => format!("All {} to-dos done", list.len()),
    }
}

/// Multi-line checklist body (`✓`, `▸`, `○`) for plan cards.
pub fn steps_checklist(steps: Option<&Value>) -> String {
    plan_steps(steps)
        .into_iter()
        .map(|s| {
            let icon = if s.is_done() {
                "✓"
            } else if s.is_active() {
                "▸"
            } else {
                "○"
            };
            format!("{icon} {}", s.title)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Extracts safe raster base64 inline images bounded by count and size.
pub fn extract_inline_images(blocks: Option<&Value>) -> Vec<InlineImage> {
    static SAFE_MIME: OnceLock<Regex> = OnceLock::new();
    let mime_re =
        SAFE_MIME.get_or_init(|| Regex::new(r"(?i)^image/(png|jpeg|jpg|gif|webp|avif)$").unwrap());
    let Some(arr) = blocks.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut images = Vec::new();
    for block in arr {
        if field_str(Some(block), "type") != "image" {
            continue;
        }
        let mime = [
            block.pointer("/source/media_type"),
            block.get("mimeType"),
            block.get("media_type"),
        ]
        .into_iter()
        .find_map(|v| v.and_then(Value::as_str))
        .unwrap_or("");
        let data = [block.pointer("/source/data"), block.get("data")]
            .into_iter()
            .find_map(|v| v.and_then(Value::as_str))
            .unwrap_or("");
        if !mime_re.is_match(mime) || data.is_empty() || data.len() > MAX_INLINE_IMAGE_B64 {
            continue;
        }
        images.push(InlineImage {
            mime: Some(mime.to_ascii_lowercase()),
            media_type: None,
            data: data.to_owned(),
            extra: BTreeMap::new(),
        });
        if images.len() >= MAX_INLINE_IMAGES {
            break;
        }
    }
    images
}

/// Extracts plain text from Claude/MCP tool result content (string or content block array).
pub fn extract_result_text(content: Option<&Value>) -> String {
    let Some(val) = content else {
        return String::new();
    };
    if let Some(s) = val.as_str() {
        return s.to_owned();
    }
    let Some(arr) = val.as_array() else {
        return String::new();
    };
    arr.iter()
        .filter_map(|block| {
            if let Some(s) = block.as_str() {
                return (!s.is_empty()).then(|| s.to_owned());
            }
            if let Some(text) = block.get("text").and_then(Value::as_str) {
                return (!text.is_empty()).then(|| text.to_owned());
            }
            match field_str(Some(block), "type") {
                "resource" => {
                    let s = block
                        .pointer("/resource/text")
                        .or_else(|| block.pointer("/resource/uri"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    (!s.is_empty()).then(|| s.to_owned())
                }
                "tool_reference" => {
                    let s = field_str(Some(block), "tool_name");
                    (!s.is_empty()).then(|| s.to_owned())
                }
                _ => None,
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// First path-like parameter of an `agy` tool call (`path`, `file_path`, `DirectoryPath`, `paths: [...]`).
pub fn any_path_like(params: Option<&Value>) -> String {
    static PATH_KEY: OnceLock<Regex> = OnceLock::new();
    let re = PATH_KEY.get_or_init(|| {
        Regex::new(r"(?i)^(?:abs(?:olute)?_?)?(?:file_?)?(?:path|paths|name|dir|directory|uri)$|^(?:file|dir|directory|target)_?(?:path|paths|name)?s?$|path$").unwrap()
    });
    let Some(obj) = params.and_then(Value::as_object) else {
        return String::new();
    };
    for (key, value) in obj {
        if !re.is_match(key) {
            continue;
        }
        if let Some(s) = value.as_str() {
            if !s.is_empty() {
                return s.to_owned();
            }
        } else if let Some(arr) = value.as_array() {
            let parts: Vec<&str> = arr.iter().filter_map(Value::as_str).collect();
            if !parts.is_empty() {
                return parts.join(", ");
            }
        }
    }
    String::new()
}

/// What a Claude/generic tool call acts on for its card summary (`toolTarget` in `stream-engine.js`).
pub fn tool_target(input: Option<&Value>) -> String {
    let cmd = field_str(input, "command");
    if !cmd.is_empty() {
        return cmd.to_owned();
    }
    if let Some(todos) = input.and_then(|v| v.get("todos")) {
        if todos.as_array().is_some_and(|a| !a.is_empty()) {
            return steps_label(Some(todos));
        }
    }
    let pattern = field_str(input, "pattern");
    if !pattern.is_empty() {
        let mut parts = vec![format!("\"{pattern}\"")];
        let p = field_str(input, "path");
        if !p.is_empty() {
            parts.push(format!("in {p}"));
        }
        let g = field_str(input, "glob");
        if !g.is_empty() {
            parts.push(format!("({g})"));
        }
        return parts.join(" ");
    }
    let subject = field_str(input, "subject");
    if !subject.is_empty() {
        return subject.to_owned();
    }
    let task_id = field_str(input, "taskId");
    if !task_id.is_empty() {
        let status = field_str(input, "status");
        return if status.is_empty() {
            task_id.to_owned()
        } else {
            format!("{status} {task_id}")
        };
    }
    for key in [
        "url",
        "query",
        "skill",
        "description",
        "notebook_path",
        "task_id",
        "shell_id",
        "bash_id",
    ] {
        let v = field_str(input, key);
        if !v.is_empty() {
            return v.to_owned();
        }
    }
    String::new()
}

/// True for `agy`'s file-writing/editing tools (older and newer builds).
pub fn is_agy_edit_tool(name: &str) -> bool {
    matches!(
        name,
        "write_to_file"
            | "write_file"
            | "create_file"
            | "edit_file"
            | "replace_file_content"
            | "multi_replace_file_content"
    )
}

/// What a Gemini / Antigravity tool call acts on (`geminiToolTarget` in `stream-engine.js`).
pub fn gemini_tool_target(tool_name: &str, params: Option<&Value>) -> String {
    let name: String = tool_name
        .chars()
        .filter(|&c| c != '-' && c != '_')
        .map(|c| c.to_ascii_lowercase())
        .collect();
    let summary_or_action = || {
        let s = field_str(params, "toolSummary");
        if !s.is_empty() {
            s.to_owned()
        } else {
            field_str(params, "toolAction").to_owned()
        }
    };

    if name == "runcommand" {
        return field_str(params, "CommandLine").to_owned();
    }
    if matches!(
        name.as_str(),
        "viewfile"
            | "viewfileoutline"
            | "listdir"
            | "readfile"
            | "viewcodeitem"
            | "writetofile"
            | "writefile"
            | "editfile"
            | "createfile"
    ) || name.contains("replacefilecontent")
    {
        for key in ["AbsolutePath", "TargetFile", "Path", "path", "file_path"] {
            let v = field_str(params, key);
            if !v.is_empty() {
                return v.to_owned();
            }
        }
        return any_path_like(params);
    }
    if name == "grepsearch" || name == "findbyname" {
        let q = ["Query", "Pattern", "pattern"]
            .into_iter()
            .map(|k| field_str(params, k))
            .find(|s| !s.is_empty())
            .unwrap_or("");
        let scope = ["SearchPath", "SearchDirectory"]
            .into_iter()
            .map(|k| field_str(params, k))
            .find(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| any_path_like(params));
        let mut parts = Vec::new();
        if !q.is_empty() {
            parts.push(format!("\"{q}\""));
        }
        if !scope.is_empty() {
            parts.push(format!("in {scope}"));
        }
        return if parts.is_empty() {
            summary_or_action()
        } else {
            parts.join(" ")
        };
    }
    if name == "searchweb" || name == "websearch" {
        let q = field_str(params, "query");
        if !q.is_empty() {
            return q.to_owned();
        }
        let q2 = field_str(params, "Query");
        return if !q2.is_empty() {
            q2.to_owned()
        } else {
            summary_or_action()
        };
    }
    if matches!(
        name.as_str(),
        "readurlcontent" | "webfetch" | "readbrowserpage" | "browserpage" | "openbrowserurl"
    ) {
        let u = field_str(params, "Url");
        return if !u.is_empty() {
            u.to_owned()
        } else {
            field_str(params, "url").to_owned()
        };
    }
    if name == "browsersubagent" {
        let tn = field_str(params, "TaskName");
        if !tn.is_empty() {
            return tn.to_owned();
        }
        let task = field_str(params, "Task");
        if !task.is_empty() {
            return task.chars().take(120).collect();
        }
        return summary_or_action();
    }
    if name == "updatesteps" {
        let lbl = steps_label(params.and_then(|p| p.get("steps")));
        return if !lbl.is_empty() {
            lbl
        } else {
            summary_or_action()
        };
    }
    if name == "managetask" {
        let id = field_str(params, "TaskId").rsplit('/').next().unwrap_or("");
        let label = field_str(params, "TaskLabel");
        let action = field_str(params, "Action");
        let mut parts = Vec::new();
        if !action.is_empty() {
            parts.push(action.to_owned());
        }
        if !label.is_empty() {
            parts.push(format!("{label} ({id})"));
        } else if !id.is_empty() {
            parts.push(id.to_owned());
        }
        return if parts.is_empty() {
            summary_or_action()
        } else {
            parts.join(" ")
        };
    }
    if name == "sendmessage" {
        let recipient = {
            let label = field_str(params, "RecipientLabel");
            if !label.is_empty() {
                label
            } else {
                field_str(params, "Recipient")
            }
        };
        let parts: Vec<&str> = [recipient, field_str(params, "Message")]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect();
        return parts.join(": ");
    }
    if name == "schedule" {
        let time = params
            .and_then(|p| p.get("DurationSeconds"))
            .and_then(Value::as_u64)
            .filter(|&n| n > 0)
            .map(|n| format!("{n}s"))
            .unwrap_or_else(|| field_str(params, "CronExpression").to_owned());
        let prompt = field_str(params, "Prompt");
        let parts: Vec<&str> = [time.as_str(), prompt]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect();
        return parts.join(" ");
    }
    if name == "invokesubagent" {
        if let Some(arr) = params
            .and_then(|p| p.get("Subagents"))
            .and_then(Value::as_array)
        {
            let list: Vec<&str> = arr
                .iter()
                .map(|s| {
                    let r = field_str(Some(s), "Role");
                    if !r.is_empty() {
                        r
                    } else {
                        field_str(Some(s), "TypeName")
                    }
                })
                .filter(|s| !s.is_empty())
                .collect();
            if !list.is_empty() {
                return list.join(", ");
            }
        }
        for key in ["Role", "TypeName", "toolSummary", "toolAction"] {
            let v = field_str(params, key);
            if !v.is_empty() {
                return v.to_owned();
            }
        }
        return String::new();
    }
    if name == "managesubagents" {
        let labels = params
            .and_then(|p| p.get("ConversationLabels"))
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_default();
        let ids = if !labels.is_empty() {
            labels
        } else {
            params
                .and_then(|p| p.get("ConversationIds"))
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default()
        };
        let action = field_str(params, "Action");
        let parts: Vec<&str> = [action, ids.as_str()]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect();
        return if parts.is_empty() {
            summary_or_action()
        } else {
            parts.join(" ")
        };
    }
    if name == "definesubagent" {
        for key in ["Name", "name", "Description", "description"] {
            let v = field_str(params, key);
            if !v.is_empty() {
                return v.to_owned();
            }
        }
        return String::new();
    }
    if name == "swarm" {
        let target = {
            let n = field_str(params, "name");
            if !n.is_empty() {
                n
            } else {
                field_str(params, "title")
            }
        };
        let parts: Vec<&str> = [field_str(params, "action"), target]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect();
        return if parts.is_empty() {
            summary_or_action()
        } else {
            parts.join(" ")
        };
    }
    if name == "runworkflow" {
        for key in ["Description", "ScriptPath", "toolSummary", "toolAction"] {
            let v = field_str(params, key);
            if !v.is_empty() {
                return v.to_owned();
            }
        }
        return String::new();
    }
    if name == "generateimage" {
        let parts: Vec<&str> = [field_str(params, "ImageName"), field_str(params, "Prompt")]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect();
        return parts.join(": ");
    }
    if name == "askquestion" {
        if let Some(arr) = params
            .and_then(|p| p.get("questions"))
            .and_then(Value::as_array)
        {
            let list: Vec<&str> = arr
                .iter()
                .map(|q| field_str(Some(q), "question"))
                .filter(|s| !s.is_empty())
                .collect();
            if !list.is_empty() {
                return list.join("; ");
            }
        }
        return summary_or_action();
    }

    for key in [
        "CommandLine",
        "TargetFile",
        "AbsolutePath",
        "query",
        "Query",
        "Url",
        "url",
    ] {
        let v = field_str(params, key);
        if !v.is_empty() {
            return v.to_owned();
        }
    }
    let fallback_path = any_path_like(params);
    if !fallback_path.is_empty() {
        return fallback_path;
    }
    summary_or_action()
}

/// Matches Claude's reaction MCP tool names (`__*__react` / `__*__add_reaction`).
pub fn is_reaction_tool(name: &str) -> bool {
    name.ends_with("__react") || name.ends_with("__add_reaction")
}

/// Matches Clanker's visual presentation MCP tool names (`__*__clanker_present` / `__*__present`).
pub fn is_present_tool(name: &str) -> bool {
    name.ends_with("__clanker_present") || name.ends_with("__present")
}

const MAX_PRESENT_JSON_BYTES: usize = 64 * 1024;
const MAX_PRESENT_DEPTH: usize = 32;

fn has_forbidden_present_spec(value: &Value, depth: usize) -> bool {
    if depth > MAX_PRESENT_DEPTH {
        return true;
    }
    match value {
        Value::Array(arr) => arr
            .iter()
            .any(|item| has_forbidden_present_spec(item, depth + 1)),
        Value::Object(map) => {
            for (k, v) in map {
                if matches!(k.as_str(), "__proto__" | "constructor" | "prototype") {
                    return true;
                }
                if k == "type"
                    && v.as_str()
                        .is_some_and(|s| s.trim().eq_ignore_ascii_case("secure"))
                {
                    return true;
                }
                if has_forbidden_present_spec(v, depth + 1) {
                    return true;
                }
            }
            false
        }
        _ => false,
    }
}

fn has_non_empty_array(map: &serde_json::Map<String, Value>, key: &str) -> bool {
    map.get(key)
        .and_then(Value::as_array)
        .is_some_and(|a| !a.is_empty())
}

/// Validates a `clanker_present` tool input, merges `kind` into `spec.type` and optional `title`
/// into `spec.title` (if absent), rejects `secure` or prototype-pollution keys, and formats a
/// clean fenced ```` ```clanker-ui\n{...}\n``` ```` Markdown block.
pub fn extract_present_markdown(input: &Value) -> Option<String> {
    let obj = input.as_object()?;
    for key in obj.keys() {
        if matches!(key.as_str(), "__proto__" | "constructor" | "prototype") {
            return None;
        }
    }
    let kind_raw = obj.get("kind")?.as_str()?.trim();
    let kind = kind_raw.to_ascii_lowercase();
    if !matches!(
        kind.as_str(),
        "chart"
            | "plot"
            | "calc"
            | "metric"
            | "compare"
            | "flowchart"
            | "map"
            | "timeline"
            | "diff"
            | "checklist"
            | "sequence"
            | "heatmap"
            | "board"
            | "cards"
            | "svg"
            | "widget"
            | "slider"
            | "group"
    ) {
        return None;
    }
    let spec_val = obj.get("spec")?;
    let spec_map = spec_val.as_object()?;
    if has_forbidden_present_spec(spec_val, 0) {
        return None;
    }

    let valid_fields = match kind.as_str() {
        "chart" => {
            has_non_empty_array(spec_map, "data")
                || (has_non_empty_array(spec_map, "labels")
                    && has_non_empty_array(spec_map, "series"))
        }
        "compare" => {
            has_non_empty_array(spec_map, "columns") && has_non_empty_array(spec_map, "rows")
        }
        "flowchart" => {
            has_non_empty_array(spec_map, "nodes") && has_non_empty_array(spec_map, "edges")
        }
        "metric" | "checklist" | "group" => has_non_empty_array(spec_map, "items"),
        "plot" => has_non_empty_array(spec_map, "curves"),
        "calc" => {
            has_non_empty_array(spec_map, "inputs") && has_non_empty_array(spec_map, "outputs")
        }
        "map" => has_non_empty_array(spec_map, "pins"),
        "timeline" => {
            has_non_empty_array(spec_map, "tracks") || has_non_empty_array(spec_map, "events")
        }
        "sequence" => {
            has_non_empty_array(spec_map, "actors") && has_non_empty_array(spec_map, "messages")
        }
        "heatmap" => {
            has_non_empty_array(spec_map, "cells")
                || ["xLabels", "yLabels", "values"]
                    .iter()
                    .all(|key| has_non_empty_array(spec_map, key))
        }
        "board" => has_non_empty_array(spec_map, "items") || has_non_empty_array(spec_map, "tiles"),
        "cards" => {
            has_non_empty_array(spec_map, "items")
                || has_non_empty_array(spec_map, "cards")
                || spec_map
                    .get("title")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty())
                || spec_map.get("rating").is_some()
                || has_non_empty_array(spec_map, "bars")
        }
        "svg" => spec_map
            .get("svg")
            .or_else(|| spec_map.get("markup"))
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty()),
        "widget" => spec_map
            .get("html")
            .or_else(|| spec_map.get("code"))
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty()),
        "slider" => ["before", "after"].iter().all(|key| {
            spec_map
                .get(*key)
                .and_then(Value::as_str)
                .is_some_and(|image| !image.trim().is_empty())
        }),
        "diff" => {
            (spec_map.get("before").and_then(Value::as_str).is_some()
                && spec_map.get("after").and_then(Value::as_str).is_some())
                || has_non_empty_array(spec_map, "hunks")
        }
        _ => false,
    };
    if !valid_fields {
        return None;
    }

    let mut merged = spec_map.clone();
    merged.insert("type".to_owned(), Value::String(kind));
    if let Some(title) = obj
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty())
    {
        let existing_title = merged
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if existing_title.is_empty() {
            merged.insert("title".to_owned(), Value::String(title.to_owned()));
        }
    }

    let json = serde_json::to_string(&Value::Object(merged)).ok()?;
    if json.len() > MAX_PRESENT_JSON_BYTES {
        return None;
    }
    Some(format!("```clanker-ui\n{json}\n```"))
}

const MAX_SNIFF_BYTES: usize = 16 * 1024;
const MAX_SNIFF_LINES: usize = 256;

/// Summary of visual-worthy structured signals observed across tool outputs in a turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSignalSummary {
    pub has_benchmark_delta: bool,
    pub has_numeric_table: bool,
    pub has_coords: bool,
    pub has_diff_redline: bool,
    pub suggested_block: Option<&'static str>,
}

/// Zero-copy, O(1)-state scanner that observes tool stdout/results in `<0.5ms` without storing
/// raw output, flagging visual-worthy structured signals (`chart`, `metric`, `compare`, `map`, `diff`).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ToolSignalSniffer {
    observations: u32,
    benchmark_hits: u16,
    saw_before_metric: bool,
    saw_after_metric: bool,
    pipe_numeric_rows: u16,
    pipe_compare_rows: u16,
    csv_numeric_rows: u16,
    tsv_numeric_rows: u16,
    coord_pairs: u16,
    diff_header_hits: u16,
    diff_hunk_hits: u16,
    diff_plus_lines: u16,
    diff_minus_lines: u16,
    clause_old_hits: u16,
    clause_new_hits: u16,
    word_diff_hits: u16,
}

impl ToolSignalSniffer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }

    pub fn observations(&self) -> u32 {
        self.observations
    }

    pub fn observe_tool_output(&mut self, output: &str) {
        if output.is_empty() {
            return;
        }
        self.observations = self.observations.saturating_add(1);

        let mut end = output.len().min(MAX_SNIFF_BYTES);
        while end > 0 && !output.is_char_boundary(end) {
            end -= 1;
        }
        let slice = &output[..end];

        self.scan_coords(slice);

        for line in slice.lines().take(MAX_SNIFF_LINES) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            self.scan_diff_line(line, trimmed);
            self.scan_benchmark_line(trimmed);
            self.scan_table_line(trimmed);
        }
    }

    pub fn summary(&self) -> ToolSignalSummary {
        let has_benchmark_delta =
            self.benchmark_hits > 0 || (self.saw_before_metric && self.saw_after_metric);
        let has_numeric_table =
            self.pipe_numeric_rows >= 3 || self.csv_numeric_rows >= 3 || self.tsv_numeric_rows >= 3;
        let has_coords = self.coord_pairs >= 2;
        let has_diff_redline = self.word_diff_hits > 0
            || (self.clause_old_hits > 0 && self.clause_new_hits > 0)
            || ((self.diff_hunk_hits > 0 || self.diff_header_hits >= 2)
                && (self.diff_plus_lines > 0 || self.diff_minus_lines > 0));
        let has_compare_table = self.pipe_compare_rows >= 3;

        let suggested_block = if has_coords {
            Some("map")
        } else if has_diff_redline {
            Some("diff")
        } else if has_numeric_table {
            Some("chart")
        } else if has_compare_table {
            Some("compare")
        } else if has_benchmark_delta {
            Some("metric")
        } else {
            None
        };

        ToolSignalSummary {
            has_benchmark_delta,
            has_numeric_table,
            has_coords,
            has_diff_redline,
            suggested_block,
        }
    }

    fn scan_diff_line(&mut self, raw_line: &str, trimmed: &str) {
        if raw_line.starts_with("diff --git ")
            || raw_line.starts_with("--- ")
            || raw_line.starts_with("+++ ")
        {
            self.diff_header_hits = self.diff_header_hits.saturating_add(1);
            return;
        }
        if raw_line.starts_with("@@ -") && raw_line.contains(" @@") {
            self.diff_hunk_hits = self.diff_hunk_hits.saturating_add(1);
            return;
        }
        if raw_line.starts_with('+') && !raw_line.starts_with("+++") {
            self.diff_plus_lines = self.diff_plus_lines.saturating_add(1);
        } else if raw_line.starts_with('-') && !raw_line.starts_with("---") {
            self.diff_minus_lines = self.diff_minus_lines.saturating_add(1);
        }

        if trimmed.contains("[-")
            && trimmed.contains("-]")
            && trimmed.contains("{+")
            && trimmed.contains("+}")
        {
            self.word_diff_hits = self.word_diff_hits.saturating_add(1);
        }

        if let Some((prefix, rest)) = trimmed.split_once(':') {
            let p = prefix.trim();
            let r = rest.trim();
            if r.len() >= 12 {
                if p.eq_ignore_ascii_case("old clause")
                    || p.eq_ignore_ascii_case("original clause")
                    || p.eq_ignore_ascii_case("current clause")
                    || p.eq_ignore_ascii_case("original")
                {
                    self.clause_old_hits = self.clause_old_hits.saturating_add(1);
                } else if p.eq_ignore_ascii_case("new clause")
                    || p.eq_ignore_ascii_case("revised clause")
                    || p.eq_ignore_ascii_case("proposed clause")
                    || p.eq_ignore_ascii_case("revised")
                {
                    self.clause_new_hits = self.clause_new_hits.saturating_add(1);
                }
            }
        }
    }

    fn scan_benchmark_line(&mut self, trimmed: &str) {
        static BENCH_DELTA_RE: OnceLock<Regex> = OnceLock::new();
        static METRIC_UNIT_RE: OnceLock<Regex> = OnceLock::new();

        // Fast byte prefilter to skip ordinary prose/code lines in nanoseconds.
        let has_digit = trimmed.bytes().any(|b| b.is_ascii_digit());
        if !has_digit {
            return;
        }
        let maybe_delta = trimmed.contains('%')
            || trimmed.contains("->")
            || trimmed.contains("=>")
            || trimmed.contains('→')
            || trimmed.contains('±')
            || trimmed.contains('x')
            || trimmed.contains('X');

        if maybe_delta {
            let re = BENCH_DELTA_RE.get_or_init(|| {
                Regex::new(r"(?i)(?:^|[\s(\[|,:])(?:[+-]|±)\d+(?:\.\d+)?%|\b\d+(?:\.\d+)?x\s*(?:faster|slower|speedup|smaller|larger|reduction|gain)\b|\b\d+(?:\.\d+)?\s*(?:ns|us|µs|μs|ms|s|b|kb|kib|mb|mib|gb|gib|ops/s|req/s|tok/s|%)\s*(?:->|→|=>)\s*\d+(?:\.\d+)?|\b\d+(?:\.\d+)?\s*(?:->|→|=>)\s*\d+(?:\.\d+)?\s*(?:ns|us|µs|μs|ms|s|b|kb|kib|mb|mib|gb|gib|ops/s|req/s|tok/s|%)|±\s*\d+(?:\.\d+)?\s*(?:ns|us|µs|μs|ms|s|kb|mb|gb|%)").unwrap()
            });
            if re.is_match(trimmed) {
                self.benchmark_hits = self.benchmark_hits.saturating_add(1);
                return;
            }
        }

        if !(self.saw_before_metric && self.saw_after_metric) {
            let lower = trimmed.to_ascii_lowercase();
            let is_before = lower.contains("before") || lower.contains("baseline");
            let is_after = lower.contains("after")
                || lower.contains("optimized")
                || lower.contains("candidate")
                || lower.contains("current");
            if is_before || is_after {
                let unit_re = METRIC_UNIT_RE.get_or_init(|| {
                    Regex::new(r"(?i)\b\d+(?:\.\d+)?\s*(?:ns|us|µs|μs|ms|s|kb|kib|mb|mib|gb|gib|%|ops/s|req/s|tok/s)\b").unwrap()
                });
                if unit_re.is_match(trimmed) {
                    if is_before {
                        self.saw_before_metric = true;
                    }
                    if is_after {
                        self.saw_after_metric = true;
                    }
                }
            }
        }
    }

    fn scan_table_line(&mut self, trimmed: &str) {
        // 1. Pipe table row (`| a | 12 | 34 |` or `a | 12 | 34`)
        let pipe_count = trimmed.bytes().filter(|&b| b == b'|').count();
        if pipe_count >= 2 {
            if trimmed
                .bytes()
                .all(|b| matches!(b, b'|' | b'-' | b':' | b' ' | b'\t'))
            {
                return;
            }
            let inner = trimmed.trim_matches('|');
            let mut cells = 0usize;
            let mut numeric = 0usize;
            let mut compare = 0usize;
            for part in inner.split('|') {
                let c = part.trim();
                if c.is_empty() {
                    continue;
                }
                if cells > 0 {
                    if is_numeric_cell(c) {
                        numeric += 1;
                    } else if is_compare_cell(c) {
                        compare += 1;
                    }
                }
                cells += 1;
            }
            if cells >= 2 {
                if numeric >= 1 {
                    self.pipe_numeric_rows = self.pipe_numeric_rows.saturating_add(1);
                } else if cells >= 3 && compare >= 1 {
                    self.pipe_compare_rows = self.pipe_compare_rows.saturating_add(1);
                }
            }
            return;
        }

        // 2. TSV row
        if trimmed.contains('\t') {
            let mut cells = 0usize;
            let mut numeric = 0usize;
            for part in trimmed.split('\t') {
                let c = part.trim();
                if c.is_empty() || c.len() > 48 {
                    return;
                }
                if cells > 0 && is_numeric_cell(c) {
                    numeric += 1;
                }
                cells += 1;
            }
            if cells >= 2 && numeric >= 1 {
                self.tsv_numeric_rows = self.tsv_numeric_rows.saturating_add(1);
            }
            return;
        }

        // 3. CSV row (skip JSON / code brackets)
        if trimmed.contains(',')
            && !trimmed.starts_with('{')
            && !trimmed.starts_with('[')
            && !trimmed.starts_with('"')
        {
            let mut cells = 0usize;
            let mut numeric = 0usize;
            let mut first_is_numeric = false;
            for part in trimmed.split(',') {
                let c = part.trim();
                if c.is_empty() || c.len() > 40 {
                    return;
                }
                if cells == 0 {
                    first_is_numeric = is_numeric_cell(c);
                } else if is_numeric_cell(c) {
                    numeric += 1;
                }
                cells += 1;
            }
            // For 2-column CSV, require a non-numeric label column so bare `lat, lng` lines don't trip it.
            if numeric >= 1 && (cells >= 3 || (cells == 2 && !first_is_numeric)) {
                self.csv_numeric_rows = self.csv_numeric_rows.saturating_add(1);
            }
        }
    }

    fn scan_coords(&mut self, slice: &str) {
        if !slice.contains('.') {
            return;
        }
        static LABELED_COORD_RE: OnceLock<Regex> = OnceLock::new();
        static BARE_COORD_RE: OnceLock<Regex> = OnceLock::new();

        let has_lat_hint = slice.contains("lat") || slice.contains("Lat") || slice.contains("LAT");
        let mut found_labeled = 0u16;
        if has_lat_hint {
            let re = LABELED_COORD_RE.get_or_init(|| {
                Regex::new(r#"(?i)"?(?:lat|latitude)"?\s*[:=]\s*(-?\d{1,2}\.\d{2,})[^0-9.\-]{1,40}"?(?:lng|lon|longitude)"?\s*[:=]\s*(-?\d{1,3}\.\d{2,})"#).unwrap()
            });
            for cap in re.captures_iter(slice) {
                if let (Some(lat_m), Some(lng_m)) = (cap.get(1), cap.get(2)) {
                    if valid_lat_lng(lat_m.as_str(), lng_m.as_str(), true) {
                        found_labeled = found_labeled.saturating_add(1);
                    }
                }
            }
        }
        if found_labeled > 0 {
            self.coord_pairs = self.coord_pairs.saturating_add(found_labeled);
            return;
        }

        if slice.contains(',') {
            let re = BARE_COORD_RE.get_or_init(|| {
                Regex::new(r"(?:^|[\s(\[=:,])(-?\d{1,2}\.\d{2,})(?:\s*°?\s*[NSns])?\s*,\s*(-?\d{1,3}\.\d{2,})(?:\s*°?\s*[EWew])?").unwrap()
            });
            let bytes = slice.as_bytes();
            let mut found_bare = 0u16;
            for cap in re.captures_iter(slice) {
                let Some(full) = cap.get(0) else { continue };
                if let Some(&next) = bytes.get(full.end()) {
                    if next == b'.' || next.is_ascii_alphanumeric() {
                        continue;
                    }
                }
                if let (Some(lat_m), Some(lng_m)) = (cap.get(1), cap.get(2)) {
                    if valid_lat_lng(lat_m.as_str(), lng_m.as_str(), false) {
                        found_bare = found_bare.saturating_add(1);
                    }
                }
            }
            self.coord_pairs = self.coord_pairs.saturating_add(found_bare);
        }
    }
}

fn valid_lat_lng(lat_s: &str, lng_s: &str, allow_zero: bool) -> bool {
    let Ok(lat) = lat_s.parse::<f64>() else {
        return false;
    };
    let Ok(lng) = lng_s.parse::<f64>() else {
        return false;
    };
    if !lat.is_finite() || !lng.is_finite() {
        return false;
    }
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lng) {
        return false;
    }
    if !allow_zero && lat == 0.0 && lng == 0.0 {
        return false;
    }
    true
}

fn is_numeric_cell(raw: &str) -> bool {
    let s = raw.trim();
    if s.is_empty() || s.len() > 24 {
        return false;
    }
    static NUM_CELL_RE: OnceLock<Regex> = OnceLock::new();
    let re = NUM_CELL_RE.get_or_init(|| {
        Regex::new(r"(?i)^[~≈+-]?[$€£¥]?\d+(?:[.,]\d+)*(?:\s*(?:%|x|k|m|b|ns|us|µs|μs|ms|s|kb|kib|mb|mib|gb|gib|usd|eur|€|\$))?$").unwrap()
    });
    re.is_match(s)
}

fn is_compare_cell(raw: &str) -> bool {
    let s = raw.trim();
    if s.is_empty() || s.len() > 16 {
        return false;
    }
    matches!(s, "✓" | "✔" | "✗" | "✘" | "—" | "–" | "-" | "✅" | "❌")
        || matches!(
            s.to_ascii_lowercase().as_str(),
            "yes" | "no" | "true" | "false" | "n/a" | "supported" | "partial" | "none" | "built-in"
        )
}

/// Validates a single visible emoji reaction (rejecting plain words, mixed text, or multiple emojis).
pub fn clean_emoji(value: Option<&Value>) -> String {
    let raw = at(value).trim();
    if raw.is_empty() || raw.len() > 32 {
        return String::new();
    }
    let is_emoji_base = |cp: u32| {
        (0x1F300..=0x1FAFF).contains(&cp)
            || (0x2600..=0x27BF).contains(&cp)
            || (0x2300..=0x23FF).contains(&cp)
    };
    let is_regional = |cp: u32| (0x1F1E6..=0x1F1FF).contains(&cp);
    let is_skin_tone = |cp: u32| (0x1F3FB..=0x1F3FF).contains(&cp);
    let is_modifier = |cp: u32| cp == 0xFE0F || cp == 0x20E3 || is_skin_tone(cp);

    let chars: Vec<char> = raw.chars().collect();
    // Single 2-letter regional flag (e.g. 🇩🇪).
    if chars.len() == 2 && chars.iter().all(|&c| is_regional(c as u32)) {
        return raw.to_owned();
    }

    let mut groups = 0usize;
    let mut expect_zwj_join = false;
    for &ch in &chars {
        let cp = ch as u32;
        if ch.is_whitespace() || ch.is_ascii_alphabetic() {
            return String::new();
        }
        if cp == 0x200D {
            if groups == 0 || expect_zwj_join {
                return String::new();
            }
            expect_zwj_join = true;
            continue;
        }
        if is_modifier(cp) {
            if groups == 0 || expect_zwj_join {
                return String::new();
            }
            continue;
        }
        if is_emoji_base(cp) || (ch.is_ascii_digit() || ch == '#' || ch == '*') {
            if expect_zwj_join {
                expect_zwj_join = false;
            } else {
                groups += 1;
                if groups > 1 {
                    return String::new();
                }
            }
            continue;
        }
        return String::new();
    }

    if groups == 1
        && !expect_zwj_join
        && chars
            .iter()
            .any(|&c| is_emoji_base(c as u32) || (c as u32) == 0x20E3)
    {
        raw.to_owned()
    } else {
        String::new()
    }
}

/// Normalizes safe HTTP(S) URLs without embedded credentials (matches `externalResultUrl` in JS).
pub fn external_result_url(value: &str) -> String {
    if value.is_empty() || value.len() > 1000 {
        return String::new();
    }
    let lower = value.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return String::new();
    }
    let after_scheme = &value[value.find("://").unwrap_or(0) + 3..];
    let authority = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') || value.chars().any(char::is_whitespace) {
        return String::new();
    }
    value.to_owned()
}

/// Converts `agy`'s `ask_question` parameters into `QuestionItem` cards matching `agyQuestions` in JS.
pub fn agy_questions(raw: Option<&Value>) -> Vec<QuestionItem> {
    let Some(arr) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|q| {
            let question = field_str(Some(q), "question");
            if question.is_empty() {
                return None;
            }
            let header = {
                let h = field_str(Some(q), "header");
                (!h.is_empty()).then(|| h.to_owned())
            };
            let multi_select = q
                .get("is_multi_select")
                .or_else(|| q.get("multiSelect"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let options = q
                .get("options")
                .and_then(Value::as_array)
                .map(|opts| {
                    opts.iter()
                        .filter_map(|o| {
                            if let Some(s) = o.as_str() {
                                return (!s.is_empty()).then(|| QuestionOption {
                                    label: s.to_owned(),
                                    description: None,
                                    extra: BTreeMap::new(),
                                });
                            }
                            let label = {
                                let l = field_str(Some(o), "label");
                                if !l.is_empty() {
                                    l
                                } else {
                                    field_str(Some(o), "text")
                                }
                            };
                            if label.is_empty() {
                                return None;
                            }
                            let description = {
                                let d = field_str(Some(o), "description");
                                (!d.is_empty()).then(|| d.to_owned())
                            };
                            Some(QuestionOption {
                                label: label.to_owned(),
                                description,
                                extra: BTreeMap::new(),
                            })
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();

            Some(QuestionItem {
                id: None,
                header,
                question: question.to_owned(),
                multi_select: Some(multi_select),
                options: Some(options),
                extra: BTreeMap::new(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn is_present_tool_matches_qualified_and_suffix_names() {
        assert!(is_present_tool("mcp__clanker__clanker_present"));
        assert!(is_present_tool("mcp__custom__clanker_present"));
        assert!(is_present_tool("mcp__clanker__present"));
        assert!(!is_present_tool("clanker_present"));
        assert!(!is_present_tool("represent"));
        assert!(!is_present_tool("mcp__clanker__react"));
    }

    #[test]
    fn extract_present_markdown_merges_kind_and_title_and_rejects_unsafe() {
        let valid = json!({
            "kind": "chart",
            "title": "Latency",
            "spec": {
                "variant": "bar",
                "data": [{ "label": "v1", "value": 120 }, { "label": "v2", "value": 42 }]
            }
        });
        let md = extract_present_markdown(&valid).expect("valid chart markdown");
        assert!(md.starts_with("```clanker-ui\n"));
        assert!(md.ends_with("\n```"));
        let inner = md
            .trim_start_matches("```clanker-ui\n")
            .trim_end_matches("\n```");
        let parsed: Value = serde_json::from_str(inner).unwrap();
        assert_eq!(parsed["type"], "chart");
        assert_eq!(parsed["title"], "Latency");

        let mut flow = json!({"kind": "flowchart", "spec": {
            "nodes": [{"id":"a","label":"Start"},{"id":"b","label":"Finish"}],
            "edges": [["a", "b"]]
        }});
        assert!(extract_present_markdown(&flow)
            .unwrap()
            .contains("flowchart"));
        flow["spec"]["edges"] = json!([]);
        assert!(extract_present_markdown(&flow).is_none());

        // Does not overwrite an existing non-empty spec.title
        let keeps_spec_title = json!({
            "kind": "metric",
            "title": "Outer",
            "spec": {
                "title": "Inner",
                "items": [{ "label": "p95", "value": "42 ms" }]
            }
        });
        let md2 = extract_present_markdown(&keeps_spec_title).unwrap();
        let parsed2: Value = serde_json::from_str(
            md2.trim_start_matches("```clanker-ui\n")
                .trim_end_matches("\n```"),
        )
        .unwrap();
        assert_eq!(parsed2["title"], "Inner");

        // Rejects `secure` top-level and nested inside group
        assert!(extract_present_markdown(&json!({ "kind": "secure", "spec": {} })).is_none());
        assert!(extract_present_markdown(&json!({
            "kind": "group",
            "spec": { "items": [{ "type": "secure" }] }
        }))
        .is_none());

        // Rejects prototype pollution keys
        assert!(extract_present_markdown(&json!({
            "kind": "metric",
            "spec": { "__proto__": { "polluted": true }, "items": [{ "label": "a", "value": "1" }] }
        }))
        .is_none());
        assert!(extract_present_markdown(&json!({
            "kind": "metric",
            "spec": { "items": [{ "constructor": "bad", "label": "a", "value": "1" }] }
        }))
        .is_none());

        // Rejects missing required fields per kind
        assert!(extract_present_markdown(&json!({ "kind": "chart", "spec": {} })).is_none());
        assert!(extract_present_markdown(
            &json!({ "kind": "board", "spec": { "items": [{ "text": "Logo" }] } })
        )
        .is_some());
        assert!(extract_present_markdown(
            &json!({ "kind": "cards", "spec": { "items": [{ "title": "Item" }] } })
        )
        .is_some());
        assert!(extract_present_markdown(
            &json!({ "kind": "svg", "spec": { "svg": "<svg viewBox=\"0 0 10 10\"/>" } })
        )
        .is_some());
        assert!(extract_present_markdown(
            &json!({ "kind": "widget", "spec": { "html": "<div>Hi</div>" } })
        )
        .is_some());
        assert!(extract_present_markdown(&json!({ "kind": "widget", "spec": {} })).is_none());
        assert!(extract_present_markdown(
            &json!({ "kind": "compare", "spec": { "columns": [{"label":"A"}] } })
        )
        .is_none());
        assert!(
            extract_present_markdown(&json!({ "kind": "map", "spec": { "pins": [] } })).is_none()
        );
        assert!(
            extract_present_markdown(&json!({ "kind": "timeline", "spec": { "events": [{"label":"Kickoff","start":"2026-01-01"}] } }))
                .is_some()
        );
        assert!(extract_present_markdown(
            &json!({ "kind": "diff", "spec": { "before": "a", "after": "b" } })
        )
        .is_some());
        assert!(extract_present_markdown(
            &json!({ "kind": "checklist", "spec": { "items": [{"label":"Ship","done":true}] } })
        )
        .is_some());
    }

    #[test]
    fn tool_signal_sniffer_detects_all_signals_and_ignores_plain_output() {
        // Plain compiler/test output -> null
        let mut plain = ToolSignalSniffer::new();
        plain.observe_tool_output("Compiling clanker-stream v0.6.2\ntest result: ok. 42 passed; 0 failed; finished in 0.04s\n");
        let s = plain.summary();
        assert!(!s.has_benchmark_delta);
        assert!(!s.has_numeric_table);
        assert!(!s.has_coords);
        assert!(!s.has_diff_redline);
        assert_eq!(s.suggested_block, None);

        // Benchmark delta -> metric
        let mut bench = ToolSignalSniffer::new();
        bench.observe_tool_output("p95 latency: 410ms -> 82ms (-80%)\nThroughput: 3.4x faster\n");
        let s = bench.summary();
        assert!(s.has_benchmark_delta);
        assert_eq!(s.suggested_block, Some("metric"));

        // Before/after across lines -> metric
        let mut ba = ToolSignalSniffer::new();
        ba.observe_tool_output("Before: 1.4 MB\nAfter: 620 KB\n");
        assert!(ba.summary().has_benchmark_delta);
        assert_eq!(ba.summary().suggested_block, Some("metric"));

        // Numeric markdown table -> chart
        let mut table = ToolSignalSniffer::new();
        table.observe_tool_output(
            "| Release | p95 ms |\n|---|---|\n| v1.0 | 182 |\n| v2.0 | 84 |\n| v2.6 | 42 |\n",
        );
        let s = table.summary();
        assert!(s.has_numeric_table);
        assert_eq!(s.suggested_block, Some("chart"));

        // CSV numeric table -> chart
        let mut csv = ToolSignalSniffer::new();
        csv.observe_tool_output(
            "model,latency,cost\nsonnet,420,3.0\nopus,890,15.0\nhaiku,140,0.8\n",
        );
        assert!(csv.summary().has_numeric_table);
        assert_eq!(csv.summary().suggested_block, Some("chart"));

        // Compare matrix table -> compare
        let mut cmp = ToolSignalSniffer::new();
        cmp.observe_tool_output(
            "| Feature | Vanilla SVG | Iframe |\n|---|---|---|\n| Strict CSP | yes | yes |\n| Zero CDN | ✓ | — |\n| Offline | true | false |\n",
        );
        assert!(!cmp.summary().has_numeric_table);
        assert_eq!(cmp.summary().suggested_block, Some("compare"));

        // Coordinates (JSON and bare) -> map
        let mut coords = ToolSignalSniffer::new();
        coords.observe_tool_output(
            "{\n  \"lat\": 48.1371,\n  \"lng\": 11.5754\n}\n{\n  \"lat\": 48.1497,\n  \"lng\": 11.5679\n}\n",
        );
        assert!(coords.summary().has_coords);
        assert_eq!(coords.summary().suggested_block, Some("map"));

        let mut bare_coords = ToolSignalSniffer::new();
        bare_coords.observe_tool_output("48.1371, 11.5754\n48.1642, 11.6056\n");
        assert!(bare_coords.summary().has_coords);
        assert!(!bare_coords.summary().has_numeric_table);
        assert_eq!(bare_coords.summary().suggested_block, Some("map"));

        // Unified diff -> diff
        let mut diff = ToolSignalSniffer::new();
        diff.observe_tool_output(
            "diff --git a/src/lib.rs b/src/lib.rs\n--- a/src/lib.rs\n+++ b/src/lib.rs\n@@ -1,2 +1,2 @@\n-old\n+new\n",
        );
        assert!(diff.summary().has_diff_redline);
        assert_eq!(diff.summary().suggested_block, Some("diff"));

        // Clause redline -> diff
        let mut clause = ToolSignalSniffer::new();
        clause.observe_tool_output(
            "Original clause: Liability shall not exceed fees paid in the last 3 months.\nRevised clause: Liability shall not exceed fees paid in the last 12 months.\n",
        );
        assert!(clause.summary().has_diff_redline);
        assert_eq!(clause.summary().suggested_block, Some("diff"));
    }
}
