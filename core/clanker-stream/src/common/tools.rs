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
