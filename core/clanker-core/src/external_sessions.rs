//! Read-only discovery, transcript import, and incremental tail-sync for external CLI sessions
//! started outside Clanker Controller (Claude Code, Codex, Antigravity/Gemini, GitHub Copilot).
//!
//! Strictly read-only: never modifies, creates, or locks vendor files.
//! Two-phase design:
//! - `scan_external_sessions`: streams only head/tail slices (<= 64 KiB) per file so scanning
//!   hundreds of sessions (including 75 MiB JSONLs) stays under ~50 ms.
//! - `import_external_session`: parses a chosen session's transcript (full or from `after_byte_offset`)
//!   into Clanker `ChatMessage` JSON objects ready to resume natively via `--resume` / `resume`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const HEAD_BYTES: usize = 64 * 1024;
const TAIL_BYTES: usize = 64 * 1024;
const DEFAULT_SCAN_LIMIT: usize = 150;
const DEFAULT_MAX_MESSAGES: usize = 600;
const ACTIVE_WINDOW_MS: u64 = 5_000;
const MAX_TITLE_CHARS: usize = 120;
const MAX_PREVIEW_CHARS: usize = 200;
const MAX_TOOL_OUTPUT_CHARS: usize = 4_000;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalScanRequest {
    /// Override home directory (defaults to `$HOME` / `$USERPROFILE`; used in tests).
    #[serde(default)]
    pub home_dir: Option<String>,
    /// Current workspace folder for scoping when `include_all_folders` is false.
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub include_all_folders: bool,
    /// Optional provider filter (e.g. `["claude", "codex"]`).
    #[serde(default)]
    pub agents: Option<Vec<String>>,
    /// Session IDs already tracked by Clanker (`agent -> [sessionId]`) for marking `alreadyImported`.
    #[serde(default)]
    pub known_sessions: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalSessionSummary {
    pub agent: String,
    pub session_id: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git_branch: Option<String>,
    pub title: String,
    pub preview: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    pub size_bytes: u64,
    pub turn_count_hint: u32,
    pub active_external: bool,
    pub already_imported: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalScanResult {
    pub sessions: Vec<ExternalSessionSummary>,
    pub scanned_files: u32,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalImportRequest {
    pub agent: String,
    pub session_id: String,
    pub path: String,
    /// Optional byte offset for incremental tail-sync of turns appended outside Clanker.
    #[serde(default)]
    pub after_byte_offset: Option<u64>,
    #[serde(default)]
    pub max_messages: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalImportResult {
    pub agent: String,
    pub session_id: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub git_branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub messages: Vec<Value>,
    pub byte_offset: u64,
    pub mtime_ms: u64,
    pub truncated_earlier: bool,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn system_time_ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn resolve_home(override_home: Option<&str>) -> Option<PathBuf> {
    if let Some(h) = override_home.filter(|s| !s.trim().is_empty()) {
        return Some(PathBuf::from(h));
    }
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn normalize_path_key(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches(['/', '\\']);
    let replaced = trimmed.replace('\\', "/");
    if cfg!(windows) {
        replaced.to_lowercase()
    } else {
        replaced
    }
}

fn cwd_matches(session_cwd: Option<&str>, target_cwd: Option<&str>) -> bool {
    let Some(target) = target_cwd.filter(|s| !s.trim().is_empty()) else {
        return true;
    };
    let Some(cand) = session_cwd.filter(|s| !s.trim().is_empty()) else {
        return false;
    };
    let t = normalize_path_key(target);
    let c = normalize_path_key(cand);
    c == t || c.starts_with(&(t.clone() + "/")) || t.starts_with(&(c + "/"))
}

fn clean_one_line(raw: &str, max_chars: usize) -> String {
    let stripped = strip_internal_wrappers(raw);
    let mut out = String::with_capacity(stripped.len().min(max_chars + 4));
    let mut prev_space = true;
    for ch in stripped.chars() {
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
        if out.chars().count() >= max_chars {
            break;
        }
    }
    let trimmed = out.trim().to_owned();
    if trimmed.chars().count() >= max_chars {
        let mut cut: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
        cut = cut.trim_end().to_owned();
        cut.push('…');
        cut
    } else {
        trimmed
    }
}

fn strip_internal_wrappers(raw: &str) -> String {
    let mut s = raw.trim().to_owned();
    // Remove leading <system-reminder>...</system-reminder> or <ide_opened_file>...</ide_opened_file> tags.
    for tag in [
        "system-reminder",
        "ide_opened_file",
        "ide_selection",
        "command-name",
        "local-command-caveat",
    ] {
        let open = format!("<{tag}>");
        let close = format!("</{tag}>");
        while let Some(start) = s.find(&open) {
            if let Some(end_rel) = s[start..].find(&close) {
                let end = start + end_rel + close.len();
                s.replace_range(start..end, " ");
            } else {
                break;
            }
        }
    }
    s.trim().to_owned()
}

fn truncate_str(raw: &str, max_chars: usize) -> String {
    if raw.chars().count() <= max_chars {
        raw.to_owned()
    } else {
        let mut s: String = raw.chars().take(max_chars).collect();
        s.push_str("\n…[truncated]");
        s
    }
}

fn read_head_and_tail_lines(path: &Path) -> std::io::Result<(Vec<String>, Vec<String>, u64, u64)> {
    let mut file = File::open(path)?;
    let meta = file.metadata()?;
    let size = meta.len();
    let mtime_ms = meta.modified().map(system_time_ms).unwrap_or(0);

    let head_len = (size as usize).min(HEAD_BYTES);
    let mut head_buf = vec![0u8; head_len];
    file.read_exact(&mut head_buf)?;
    let head_str = String::from_utf8_lossy(&head_buf);
    let mut head_lines: Vec<String> = head_str.lines().map(str::to_owned).collect();
    if (size as usize) > HEAD_BYTES && !head_str.ends_with('\n') && !head_lines.is_empty() {
        head_lines.pop();
    }

    let tail_lines = if size as usize > HEAD_BYTES {
        let seek_pos = size.saturating_sub(TAIL_BYTES as u64);
        file.seek(SeekFrom::Start(seek_pos))?;
        let mut tail_buf = Vec::new();
        file.read_to_end(&mut tail_buf)?;
        let tail_str = String::from_utf8_lossy(&tail_buf);
        let mut lines: Vec<String> = tail_str.lines().map(str::to_owned).collect();
        if seek_pos > 0 && !lines.is_empty() {
            lines.remove(0);
        }
        lines
    } else {
        Vec::new()
    };

    Ok((head_lines, tail_lines, size, mtime_ms))
}

/// Whole seconds, in milliseconds.
pub fn parse_iso_to_ms(raw: &str) -> Option<u64> {
    // Minimal RFC3339 parser (YYYY-MM-DDTHH:MM:SS[.sss]Z) without external crates.
    let s = raw.trim();
    if s.len() < 19 || !s.is_ascii() {
        return None;
    }
    let b = s.as_bytes();
    if b[4] != b'-'
        || b[7] != b'-'
        || (b[10] != b'T' && b[10] != b' ')
        || b[13] != b':'
        || b[16] != b':'
    {
        return None;
    }
    let year: i64 = s[0..4].parse().ok()?;
    let month: u32 = s[5..7].parse().ok()?;
    let day: u32 = s[8..10].parse().ok()?;
    let hour: u64 = s[11..13].parse().ok()?;
    let min: u64 = s[14..16].parse().ok()?;
    let sec: u64 = s[17..19].parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || min > 59 || sec > 60 {
        return None;
    }
    // Howard Hinnant civil-from-days inverse (days since 1970-01-01).
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + (day as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + (doe as i64) - 719_468;
    if days < 0 {
        return None;
    }
    let total_secs = (days as u64) * 86_400 + hour * 3_600 + min * 60 + sec;
    Some(total_secs * 1_000)
}

fn extract_claude_user_text(msg: &Value) -> Option<String> {
    let content = msg.get("content")?;
    if let Some(s) = content.as_str() {
        let cleaned = strip_internal_wrappers(s);
        return if cleaned.is_empty() {
            None
        } else {
            Some(cleaned)
        };
    }
    if let Some(arr) = content.as_array() {
        let mut parts = Vec::new();
        for item in arr {
            if item.get("type").and_then(Value::as_str) == Some("text") {
                if let Some(t) = item.get("text").and_then(Value::as_str) {
                    let cleaned = strip_internal_wrappers(t);
                    if !cleaned.is_empty() {
                        parts.push(cleaned);
                    }
                }
            }
        }
        if !parts.is_empty() {
            return Some(parts.join("\n"));
        }
    }
    None
}

fn active_claude_session_ids(home: &Path) -> HashSet<String> {
    let mut active = HashSet::new();
    let dir = home.join(".claude").join("sessions");
    let Ok(entries) = fs::read_dir(dir) else {
        return active;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                if let Some(sid) = val.get("sessionId").and_then(Value::as_str) {
                    if !sid.is_empty() {
                        active.insert(sid.to_owned());
                    }
                }
            }
        }
    }
    active
}

fn scan_claude(
    home: &Path,
    known: &HashSet<String>,
    now: u64,
    out: &mut Vec<ExternalSessionSummary>,
    scanned_files: &mut u32,
) {
    let projects_dir = home.join(".claude").join("projects");
    let Ok(proj_entries) = fs::read_dir(&projects_dir) else {
        return;
    };
    let active_ids = active_claude_session_ids(home);

    for proj in proj_entries.flatten() {
        let proj_path = proj.path();
        if !proj_path.is_dir() {
            continue;
        }
        let Ok(files) = fs::read_dir(&proj_path) else {
            continue;
        };
        for file_entry in files.flatten() {
            let path = file_entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if stem.starts_with("agent-") {
                continue;
            }
            *scanned_files += 1;
            let Ok((head, tail, size, mtime_ms)) = read_head_and_tail_lines(&path) else {
                continue;
            };
            if size == 0 {
                continue;
            }

            let mut session_id = stem.to_owned();
            let mut cwd: Option<String> = None;
            let mut git_branch: Option<String> = None;
            let mut first_prompt: Option<String> = None;
            let mut last_prompt: Option<String> = None;
            let mut model: Option<String> = None;
            let mut created_at_ms: Option<u64> = None;
            let mut is_sidechain = false;
            let mut turn_count: u32 = 0;

            for line in head.iter().chain(tail.iter()) {
                let Ok(v) = serde_json::from_str::<Value>(line) else {
                    continue;
                };
                if let Some(sid) = v.get("sessionId").and_then(Value::as_str) {
                    if !sid.is_empty() {
                        session_id = sid.to_owned();
                    }
                }
                if cwd.is_none() {
                    if let Some(c) = v
                        .get("cwd")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        cwd = Some(c.to_owned());
                    }
                }
                if git_branch.is_none() {
                    if let Some(b) = v
                        .get("gitBranch")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        git_branch = Some(b.to_owned());
                    }
                }
                if v.get("isSidechain").and_then(Value::as_bool) == Some(true) {
                    is_sidechain = true;
                }
                if created_at_ms.is_none() {
                    if let Some(ts) = v
                        .get("timestamp")
                        .and_then(Value::as_str)
                        .and_then(parse_iso_to_ms)
                    {
                        created_at_ms = Some(ts);
                    }
                }
                match v.get("type").and_then(Value::as_str) {
                    Some("user") => {
                        if let Some(msg) = v.get("message") {
                            if let Some(text) = extract_claude_user_text(msg) {
                                turn_count += 1;
                                if first_prompt.is_none() {
                                    first_prompt = Some(text.clone());
                                }
                                last_prompt = Some(text);
                            }
                        }
                    }
                    Some("assistant") => {
                        if let Some(m) = v
                            .get("message")
                            .and_then(|m| m.get("model"))
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty() && *s != "<synthetic>")
                        {
                            model = Some(m.to_owned());
                        }
                    }
                    Some("last-prompt") => {
                        if let Some(lp) = v
                            .get("lastPrompt")
                            .and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                        {
                            last_prompt = Some(lp.to_owned());
                        }
                    }
                    _ => {}
                }
            }

            if is_sidechain || (first_prompt.is_none() && last_prompt.is_none()) {
                continue;
            }
            let title_src = first_prompt
                .as_deref()
                .or(last_prompt.as_deref())
                .unwrap_or("Claude session");
            let preview_src = last_prompt
                .as_deref()
                .or(first_prompt.as_deref())
                .unwrap_or("");
            let active_external =
                active_ids.contains(&session_id) || now.saturating_sub(mtime_ms) < ACTIVE_WINDOW_MS;

            out.push(ExternalSessionSummary {
                agent: "claude".to_owned(),
                already_imported: known.contains(&session_id),
                session_id,
                path: path.to_string_lossy().into_owned(),
                cwd,
                git_branch,
                title: clean_one_line(title_src, MAX_TITLE_CHARS),
                preview: clean_one_line(preview_src, MAX_PREVIEW_CHARS),
                model,
                created_at_ms: created_at_ms.unwrap_or(mtime_ms),
                updated_at_ms: mtime_ms,
                size_bytes: size,
                turn_count_hint: turn_count.max(1),
                active_external,
            });
        }
    }
}

fn collect_jsonl_recursive(dir: &Path, max_depth: usize, files: &mut Vec<PathBuf>) {
    if max_depth == 0 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_jsonl_recursive(&p, max_depth - 1, files);
        } else if p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            files.push(p);
        }
    }
}

fn extract_codex_message_text(payload: &Value) -> Option<String> {
    let content = payload.get("content")?;
    if let Some(s) = content.as_str() {
        let cleaned = strip_internal_wrappers(s);
        return if cleaned.is_empty() {
            None
        } else {
            Some(cleaned)
        };
    }
    if let Some(arr) = content.as_array() {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(t) = item.get("text").and_then(Value::as_str) {
                let cleaned = strip_internal_wrappers(t);
                if !cleaned.is_empty() {
                    parts.push(cleaned);
                }
            }
        }
        if !parts.is_empty() {
            return Some(parts.join("\n"));
        }
    }
    None
}

fn scan_codex(
    home: &Path,
    known: &HashSet<String>,
    now: u64,
    out: &mut Vec<ExternalSessionSummary>,
    scanned_files: &mut u32,
) {
    let sessions_dir = home.join(".codex").join("sessions");
    if !sessions_dir.is_dir() {
        return;
    }
    let mut files = Vec::new();
    collect_jsonl_recursive(&sessions_dir, 4, &mut files);

    for path in files {
        *scanned_files += 1;
        let Ok((head, tail, size, mtime_ms)) = read_head_and_tail_lines(&path) else {
            continue;
        };
        if size == 0 {
            continue;
        }

        let mut session_id: Option<String> = None;
        let mut cwd: Option<String> = None;
        let mut git_branch: Option<String> = None;
        let mut model: Option<String> = None;
        let mut first_prompt: Option<String> = None;
        let mut last_prompt: Option<String> = None;
        let mut created_at_ms: Option<u64> = None;
        let mut turn_count: u32 = 0;

        for line in head.iter().chain(tail.iter()) {
            let Ok(v) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if created_at_ms.is_none() {
                if let Some(ts) = v
                    .get("timestamp")
                    .and_then(Value::as_str)
                    .and_then(parse_iso_to_ms)
                {
                    created_at_ms = Some(ts);
                }
            }
            let payload = v.get("payload").unwrap_or(&Value::Null);
            match v.get("type").and_then(Value::as_str) {
                Some("session_meta") => {
                    if let Some(id) = payload
                        .get("id")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        session_id = Some(id.to_owned());
                    }
                    if let Some(c) = payload
                        .get("cwd")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        cwd = Some(c.to_owned());
                    }
                    if let Some(b) = payload
                        .get("git")
                        .and_then(|g| g.get("branch"))
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        git_branch = Some(b.to_owned());
                    }
                }
                Some("turn_context") => {
                    if let Some(m) = payload
                        .get("model")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        model = Some(m.to_owned());
                    }
                    if cwd.is_none() {
                        if let Some(c) = payload
                            .get("cwd")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                        {
                            cwd = Some(c.to_owned());
                        }
                    }
                }
                Some("response_item")
                    if payload.get("type").and_then(Value::as_str) == Some("message")
                        && payload.get("role").and_then(Value::as_str) == Some("user") =>
                {
                    if let Some(text) = extract_codex_message_text(payload) {
                        if !text.starts_with("<environment_context>")
                            && !text.starts_with("# AGENTS.md")
                        {
                            turn_count += 1;
                            if first_prompt.is_none() {
                                first_prompt = Some(text.clone());
                            }
                            last_prompt = Some(text);
                        }
                    }
                }
                _ => {}
            }
        }

        let Some(sid) = session_id else {
            continue;
        };
        if first_prompt.is_none() && last_prompt.is_none() {
            continue;
        }
        let title_src = first_prompt
            .as_deref()
            .or(last_prompt.as_deref())
            .unwrap_or("Codex session");
        let preview_src = last_prompt
            .as_deref()
            .or(first_prompt.as_deref())
            .unwrap_or("");

        out.push(ExternalSessionSummary {
            agent: "codex".to_owned(),
            already_imported: known.contains(&sid),
            session_id: sid,
            path: path.to_string_lossy().into_owned(),
            cwd,
            git_branch,
            title: clean_one_line(title_src, MAX_TITLE_CHARS),
            preview: clean_one_line(preview_src, MAX_PREVIEW_CHARS),
            model,
            created_at_ms: created_at_ms.unwrap_or(mtime_ms),
            updated_at_ms: mtime_ms,
            size_bytes: size,
            turn_count_hint: turn_count.max(1),
            active_external: now.saturating_sub(mtime_ms) < ACTIVE_WINDOW_MS,
        });
    }
}

fn scan_antigravity(
    home: &Path,
    known: &HashSet<String>,
    now: u64,
    out: &mut Vec<ExternalSessionSummary>,
    scanned_files: &mut u32,
) {
    let brain_dir = home.join(".gemini").join("antigravity-cli").join("brain");
    let Ok(entries) = fs::read_dir(&brain_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let Some(conv_id) = dir.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let transcript = dir
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl");
        if !transcript.is_file() {
            continue;
        }
        *scanned_files += 1;
        let Ok((head, tail, size, mtime_ms)) = read_head_and_tail_lines(&transcript) else {
            continue;
        };
        if size == 0 {
            continue;
        }

        let mut first_prompt: Option<String> = None;
        let mut last_prompt: Option<String> = None;
        let mut model: Option<String> = None;
        let mut created_at_ms: Option<u64> = None;
        let mut turn_count: u32 = 0;

        for line in head.iter().chain(tail.iter()) {
            let Ok(v) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if created_at_ms.is_none() {
                if let Some(ts) = v
                    .get("created_at")
                    .and_then(Value::as_str)
                    .and_then(parse_iso_to_ms)
                {
                    created_at_ms = Some(ts);
                }
            }
            match v.get("type").and_then(Value::as_str) {
                Some("USER_INPUT") => {
                    if let Some(content) = v.get("content").and_then(Value::as_str) {
                        let cleaned = strip_internal_wrappers(content);
                        if !cleaned.is_empty() {
                            turn_count += 1;
                            if first_prompt.is_none() {
                                first_prompt = Some(cleaned.clone());
                            }
                            last_prompt = Some(cleaned);
                        }
                    }
                }
                Some("PLANNER_RESPONSE") => {
                    if let Some(m) = v
                        .get("model")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        model = Some(m.to_owned());
                    }
                }
                _ => {}
            }
        }

        if first_prompt.is_none() {
            continue;
        }
        let title_src = first_prompt.as_deref().unwrap_or("Antigravity session");
        let preview_src = last_prompt
            .as_deref()
            .or(first_prompt.as_deref())
            .unwrap_or("");

        out.push(ExternalSessionSummary {
            agent: "gemini".to_owned(),
            already_imported: known.contains(conv_id),
            session_id: conv_id.to_owned(),
            path: transcript.to_string_lossy().into_owned(),
            cwd: None, // Enriched from conversation_summaries.db in host or matched when include_all_folders is true.
            git_branch: None,
            title: clean_one_line(title_src, MAX_TITLE_CHARS),
            preview: clean_one_line(preview_src, MAX_PREVIEW_CHARS),
            model,
            created_at_ms: created_at_ms.unwrap_or(mtime_ms),
            updated_at_ms: mtime_ms,
            size_bytes: size,
            turn_count_hint: turn_count.max(1),
            active_external: now.saturating_sub(mtime_ms) < ACTIVE_WINDOW_MS,
        });
    }
}

fn parse_simple_yaml_kv(raw: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let val = v.trim().trim_matches('"').trim_matches('\'').to_owned();
            if !val.is_empty() && val != "null" && val != "~" {
                map.insert(k.trim().to_owned(), val);
            }
        }
    }
    map
}

fn scan_copilot(
    home: &Path,
    known: &HashSet<String>,
    now: u64,
    out: &mut Vec<ExternalSessionSummary>,
    scanned_files: &mut u32,
) {
    let state_dir = home.join(".copilot").join("session-state");
    let Ok(entries) = fs::read_dir(&state_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let yaml_path = dir.join("workspace.yaml");
        if !yaml_path.is_file() {
            continue;
        }
        *scanned_files += 1;
        let Ok(raw) = fs::read_to_string(&yaml_path) else {
            continue;
        };
        let meta = fs::metadata(&yaml_path).ok();
        let mtime_ms = meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .map(system_time_ms)
            .unwrap_or(0);
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let kv = parse_simple_yaml_kv(&raw);
        let Some(sid) = kv
            .get("id")
            .cloned()
            .or_else(|| dir.file_name().and_then(|s| s.to_str()).map(str::to_owned))
        else {
            continue;
        };
        let cwd = kv.get("cwd").cloned();
        let summary_count: u32 = kv
            .get("summary_count")
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        let summary = kv.get("summary").cloned();
        // Skip empty probe sessions in /tmp with no summary.
        if summary.is_none() && summary_count == 0 && cwd.as_deref() == Some("/tmp") {
            continue;
        }
        let created_at_ms = kv
            .get("created_at")
            .and_then(|s| parse_iso_to_ms(s))
            .unwrap_or(mtime_ms);
        let updated_at_ms = kv
            .get("updated_at")
            .and_then(|s| parse_iso_to_ms(s))
            .unwrap_or(mtime_ms);
        let title = summary
            .as_deref()
            .map(|s| clean_one_line(s, MAX_TITLE_CHARS))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("Copilot session {}", &sid[..sid.len().min(8)]));

        out.push(ExternalSessionSummary {
            agent: "copilot".to_owned(),
            already_imported: known.contains(&sid),
            session_id: sid,
            path: yaml_path.to_string_lossy().into_owned(),
            cwd,
            git_branch: kv.get("branch").cloned(),
            title: title.clone(),
            preview: summary
                .map(|s| clean_one_line(&s, MAX_PREVIEW_CHARS))
                .unwrap_or(title),
            model: None,
            created_at_ms,
            updated_at_ms,
            size_bytes: size,
            turn_count_hint: summary_count.max(1),
            active_external: now.saturating_sub(updated_at_ms) < ACTIVE_WINDOW_MS,
        });
    }
}

/// Scans local CLI session directories (read-only) and returns newest-first metadata summaries.
pub fn scan_external_sessions(req: &ExternalScanRequest) -> ExternalScanResult {
    let started = now_ms();
    let mut sessions = Vec::new();
    let mut scanned_files: u32 = 0;

    let Some(home) = resolve_home(req.home_dir.as_deref()) else {
        return ExternalScanResult {
            sessions,
            scanned_files,
            duration_ms: now_ms().saturating_sub(started),
        };
    };

    let want = |agent: &str| -> bool {
        match &req.agents {
            None => true,
            Some(list) if list.is_empty() => true,
            Some(list) => list.iter().any(|a| a.eq_ignore_ascii_case(agent)),
        }
    };
    let known_for = |agent: &str| -> HashSet<String> {
        req.known_sessions
            .get(agent)
            .map(|v| v.iter().cloned().collect())
            .unwrap_or_default()
    };

    if want("claude") {
        scan_claude(
            &home,
            &known_for("claude"),
            started,
            &mut sessions,
            &mut scanned_files,
        );
    }
    if want("codex") {
        scan_codex(
            &home,
            &known_for("codex"),
            started,
            &mut sessions,
            &mut scanned_files,
        );
    }
    if want("gemini") {
        scan_antigravity(
            &home,
            &known_for("gemini"),
            started,
            &mut sessions,
            &mut scanned_files,
        );
    }
    if want("copilot") {
        scan_copilot(
            &home,
            &known_for("copilot"),
            started,
            &mut sessions,
            &mut scanned_files,
        );
    }

    if !req.include_all_folders {
        if let Some(target_cwd) = req.cwd.as_deref().filter(|s| !s.trim().is_empty()) {
            // Keep Antigravity sessions whose cwd is unknown yet (host enriches from SQLite),
            // while filtering sessions with known cwd directly in Rust.
            sessions.retain(|s| {
                s.cwd.is_none() && s.agent == "gemini"
                    || cwd_matches(s.cwd.as_deref(), Some(target_cwd))
            });
        }
    }

    sessions.sort_by_key(|s| std::cmp::Reverse(s.updated_at_ms));
    let limit = req.limit.unwrap_or(DEFAULT_SCAN_LIMIT).clamp(1, 500);
    if sessions.len() > limit {
        sessions.truncate(limit);
    }

    ExternalScanResult {
        sessions,
        scanned_files,
        duration_ms: now_ms().saturating_sub(started),
    }
}

fn push_claude_messages(
    reader: BufReader<File>,
    messages: &mut Vec<Value>,
    cwd: &mut Option<String>,
    git_branch: &mut Option<String>,
    model: &mut Option<String>,
    title: &mut Option<String>,
) {
    let mut tool_idx_by_id: HashMap<String, usize> = HashMap::new();

    for line in reader.lines().map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if cwd.is_none() {
            if let Some(c) = v
                .get("cwd")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                *cwd = Some(c.to_owned());
            }
        }
        if git_branch.is_none() {
            if let Some(b) = v
                .get("gitBranch")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                *git_branch = Some(b.to_owned());
            }
        }
        let at = v
            .get("timestamp")
            .and_then(Value::as_str)
            .map(str::to_owned);

        match v.get("type").and_then(Value::as_str) {
            Some("user") => {
                let Some(msg) = v.get("message") else {
                    continue;
                };
                // Attach any tool_result blocks to their preceding tool messages.
                if let Some(arr) = msg.get("content").and_then(Value::as_array) {
                    for item in arr {
                        if item.get("type").and_then(Value::as_str) == Some("tool_result") {
                            if let Some(tid) = item.get("tool_use_id").and_then(Value::as_str) {
                                if let Some(&idx) = tool_idx_by_id.get(tid) {
                                    let out_text = match item.get("content") {
                                        Some(Value::String(s)) => s.clone(),
                                        Some(Value::Array(parts)) => parts
                                            .iter()
                                            .filter_map(|p| p.get("text").and_then(Value::as_str))
                                            .collect::<Vec<_>>()
                                            .join("\n"),
                                        _ => String::new(),
                                    };
                                    if !out_text.is_empty() {
                                        if let Some(ev) = messages[idx]
                                            .get_mut("event")
                                            .and_then(Value::as_object_mut)
                                        {
                                            ev.insert(
                                                "output".to_owned(),
                                                Value::String(truncate_str(
                                                    &out_text,
                                                    MAX_TOOL_OUTPUT_CHARS,
                                                )),
                                            );
                                            if item.get("is_error").and_then(Value::as_bool)
                                                == Some(true)
                                            {
                                                ev.insert("exitCode".to_owned(), json!(1));
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                if let Some(text) = extract_claude_user_text(msg) {
                    if title.is_none() {
                        *title = Some(clean_one_line(&text, MAX_TITLE_CHARS));
                    }
                    messages.push(json!({
                        "role": "user",
                        "text": text,
                        "agent": "claude",
                        "at": at,
                    }));
                }
            }
            Some("assistant") => {
                let Some(msg) = v.get("message") else {
                    continue;
                };
                let msg_model = msg
                    .get("model")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty() && *s != "<synthetic>")
                    .map(str::to_owned);
                if let Some(ref m) = msg_model {
                    *model = Some(m.clone());
                }
                if let Some(arr) = msg.get("content").and_then(Value::as_array) {
                    let mut text_parts = Vec::new();
                    for item in arr {
                        match item.get("type").and_then(Value::as_str) {
                            Some("thinking") => {
                                if let Some(th) = item
                                    .get("thinking")
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.trim().is_empty())
                                {
                                    messages.push(json!({
                                        "role": "thought",
                                        "text": truncate_str(th.trim(), MAX_TOOL_OUTPUT_CHARS),
                                        "agent": "claude",
                                        "at": at,
                                    }));
                                }
                            }
                            Some("tool_use") => {
                                let name =
                                    item.get("name").and_then(Value::as_str).unwrap_or("tool");
                                let tool_id = item.get("id").and_then(Value::as_str).unwrap_or("");
                                let input = item.get("input").unwrap_or(&Value::Null);
                                let command = input
                                    .get("command")
                                    .and_then(Value::as_str)
                                    .map(|s| clean_one_line(s, 200));
                                let file = input
                                    .get("file_path")
                                    .or_else(|| input.get("path"))
                                    .and_then(Value::as_str)
                                    .map(str::to_owned);
                                let idx = messages.len();
                                if !tool_id.is_empty() {
                                    tool_idx_by_id.insert(tool_id.to_owned(), idx);
                                }
                                let mut ev = serde_json::Map::new();
                                ev.insert("name".to_owned(), Value::String(name.to_owned()));
                                if !tool_id.is_empty() {
                                    ev.insert(
                                        "toolId".to_owned(),
                                        Value::String(tool_id.to_owned()),
                                    );
                                }
                                if let Some(cmd) = command {
                                    ev.insert("command".to_owned(), Value::String(cmd));
                                }
                                if let Some(f) = file {
                                    ev.insert("file".to_owned(), Value::String(f));
                                }
                                ev.insert("done".to_owned(), Value::Bool(true));
                                messages.push(json!({
                                    "role": "tool",
                                    "agent": "claude",
                                    "done": true,
                                    "at": at,
                                    "event": Value::Object(ev),
                                }));
                            }
                            Some("text") => {
                                if let Some(t) = item
                                    .get("text")
                                    .and_then(Value::as_str)
                                    .filter(|s| !s.trim().is_empty())
                                {
                                    text_parts.push(t.trim().to_owned());
                                }
                            }
                            _ => {}
                        }
                    }
                    if !text_parts.is_empty() {
                        messages.push(json!({
                            "role": "assistant",
                            "text": text_parts.join("\n\n"),
                            "agent": "claude",
                            "modelLabel": msg_model.as_deref().unwrap_or("Claude"),
                            "at": at,
                        }));
                    }
                } else if let Some(s) = msg
                    .get("content")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                {
                    messages.push(json!({
                        "role": "assistant",
                        "text": s.trim(),
                        "agent": "claude",
                        "modelLabel": msg_model.as_deref().unwrap_or("Claude"),
                        "at": at,
                    }));
                }
            }
            _ => {}
        }
    }
}

fn push_codex_messages(
    reader: BufReader<File>,
    messages: &mut Vec<Value>,
    cwd: &mut Option<String>,
    git_branch: &mut Option<String>,
    model: &mut Option<String>,
    title: &mut Option<String>,
) {
    let mut tool_idx_by_id: HashMap<String, usize> = HashMap::new();

    for line in reader.lines().map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let at = v
            .get("timestamp")
            .and_then(Value::as_str)
            .map(str::to_owned);
        let payload = v.get("payload").unwrap_or(&Value::Null);
        match v.get("type").and_then(Value::as_str) {
            Some("session_meta") => {
                if cwd.is_none() {
                    if let Some(c) = payload
                        .get("cwd")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        *cwd = Some(c.to_owned());
                    }
                }
                if git_branch.is_none() {
                    if let Some(b) = payload
                        .get("git")
                        .and_then(|g| g.get("branch"))
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                    {
                        *git_branch = Some(b.to_owned());
                    }
                }
            }
            Some("turn_context") => {
                if let Some(m) = payload
                    .get("model")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    *model = Some(m.to_owned());
                }
            }
            Some("response_item") => match payload.get("type").and_then(Value::as_str) {
                Some("message") => match payload.get("role").and_then(Value::as_str) {
                    Some("user") => {
                        if let Some(text) = extract_codex_message_text(payload) {
                            if !text.starts_with("<environment_context>")
                                && !text.starts_with("# AGENTS.md")
                            {
                                if title.is_none() {
                                    *title = Some(clean_one_line(&text, MAX_TITLE_CHARS));
                                }
                                messages.push(json!({
                                    "role": "user",
                                    "text": text,
                                    "agent": "codex",
                                    "at": at,
                                }));
                            }
                        }
                    }
                    Some("assistant") => {
                        if let Some(text) = extract_codex_message_text(payload) {
                            messages.push(json!({
                                "role": "assistant",
                                "text": text,
                                "agent": "codex",
                                "modelLabel": model.as_deref().unwrap_or("Codex"),
                                "at": at,
                            }));
                        }
                    }
                    _ => {}
                },
                Some("reasoning") => {
                    if let Some(arr) = payload.get("summary").and_then(Value::as_array) {
                        let summary: String = arr
                            .iter()
                            .filter_map(|s| s.get("text").and_then(Value::as_str))
                            .collect::<Vec<_>>()
                            .join("\n");
                        if !summary.trim().is_empty() {
                            messages.push(json!({
                                "role": "thought",
                                "text": truncate_str(summary.trim(), MAX_TOOL_OUTPUT_CHARS),
                                "agent": "codex",
                                "at": at,
                            }));
                        }
                    }
                }
                Some("custom_tool_call") | Some("function_call") => {
                    let name = payload
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("tool");
                    let call_id = payload.get("call_id").and_then(Value::as_str).unwrap_or("");
                    let cmd_preview = payload
                        .get("input")
                        .or_else(|| payload.get("arguments"))
                        .and_then(Value::as_str)
                        .map(|s| clean_one_line(s, 180));
                    let idx = messages.len();
                    if !call_id.is_empty() {
                        tool_idx_by_id.insert(call_id.to_owned(), idx);
                    }
                    let mut ev = serde_json::Map::new();
                    ev.insert("name".to_owned(), Value::String(name.to_owned()));
                    if !call_id.is_empty() {
                        ev.insert("toolId".to_owned(), Value::String(call_id.to_owned()));
                    }
                    if let Some(cmd) = cmd_preview {
                        ev.insert("command".to_owned(), Value::String(cmd));
                    }
                    ev.insert("done".to_owned(), Value::Bool(true));
                    messages.push(json!({
                        "role": "tool",
                        "agent": "codex",
                        "done": true,
                        "at": at,
                        "event": Value::Object(ev),
                    }));
                }
                Some("custom_tool_call_output") | Some("function_call_output") => {
                    if let Some(cid) = payload.get("call_id").and_then(Value::as_str) {
                        if let Some(&idx) = tool_idx_by_id.get(cid) {
                            if let Some(out) = payload
                                .get("output")
                                .and_then(Value::as_str)
                                .filter(|s| !s.is_empty())
                            {
                                if let Some(ev) = messages[idx]
                                    .get_mut("event")
                                    .and_then(Value::as_object_mut)
                                {
                                    ev.insert(
                                        "output".to_owned(),
                                        Value::String(truncate_str(out, MAX_TOOL_OUTPUT_CHARS)),
                                    );
                                }
                            }
                        }
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
}

fn push_antigravity_messages(
    reader: BufReader<File>,
    messages: &mut Vec<Value>,
    model: &mut Option<String>,
    title: &mut Option<String>,
) {
    for line in reader.lines().map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let at = v
            .get("created_at")
            .and_then(Value::as_str)
            .map(str::to_owned);
        match v.get("type").and_then(Value::as_str) {
            Some("USER_INPUT") => {
                if let Some(content) = v.get("content").and_then(Value::as_str) {
                    let cleaned = strip_internal_wrappers(content);
                    if !cleaned.is_empty() {
                        if title.is_none() {
                            *title = Some(clean_one_line(&cleaned, MAX_TITLE_CHARS));
                        }
                        messages.push(json!({
                            "role": "user",
                            "text": cleaned,
                            "agent": "gemini",
                            "at": at,
                        }));
                    }
                }
            }
            Some("PLANNER_RESPONSE") => {
                let m = v
                    .get("model")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                if let Some(ref ml) = m {
                    *model = Some(ml.clone());
                }
                if let Some(th) = v
                    .get("thinking")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                {
                    messages.push(json!({
                        "role": "thought",
                        "text": truncate_str(th.trim(), MAX_TOOL_OUTPUT_CHARS),
                        "agent": "gemini",
                        "at": at,
                    }));
                }
                if let Some(content) = v
                    .get("content")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                {
                    messages.push(json!({
                        "role": "assistant",
                        "text": content.trim(),
                        "agent": "gemini",
                        "modelLabel": m.as_deref().unwrap_or("Antigravity"),
                        "at": at,
                    }));
                }
            }
            Some("GENERIC") => {
                let src = v.get("source").and_then(Value::as_str).unwrap_or("tool");
                if let Some(content) = v
                    .get("content")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                {
                    let mut ev = serde_json::Map::new();
                    ev.insert("name".to_owned(), Value::String(src.to_owned()));
                    ev.insert(
                        "output".to_owned(),
                        Value::String(truncate_str(content.trim(), MAX_TOOL_OUTPUT_CHARS)),
                    );
                    if let Some(code) = v.get("exit_code").and_then(Value::as_i64) {
                        ev.insert("exitCode".to_owned(), json!(code));
                    }
                    ev.insert("done".to_owned(), Value::Bool(true));
                    messages.push(json!({
                        "role": "tool",
                        "agent": "gemini",
                        "done": true,
                        "at": at,
                        "event": Value::Object(ev),
                    }));
                }
            }
            _ => {}
        }
    }
}

/// Imports an external session file (full or incrementally from `after_byte_offset`)
/// into Clanker `ChatMessage` JSON objects.
pub fn import_external_session(
    req: &ExternalImportRequest,
) -> Result<ExternalImportResult, String> {
    let path = Path::new(&req.path);
    if !path.is_file() {
        return Err(format!("session file not found: {}", req.path));
    }

    let mut file = File::open(path).map_err(|e| format!("failed to open {}: {e}", req.path))?;
    let meta = file
        .metadata()
        .map_err(|e| format!("failed to stat {}: {e}", req.path))?;
    let total_bytes = meta.len();
    let mtime_ms = meta.modified().map(system_time_ms).unwrap_or(0);

    let mut cwd: Option<String> = None;
    let mut git_branch: Option<String> = None;
    let mut model: Option<String> = None;
    let mut title: Option<String> = None;
    let mut messages: Vec<Value> = Vec::new();

    if req.agent == "copilot" && path.file_name().and_then(|n| n.to_str()) == Some("workspace.yaml")
    {
        let raw =
            fs::read_to_string(path).map_err(|e| format!("failed to read {}: {e}", req.path))?;
        let kv = parse_simple_yaml_kv(&raw);
        cwd = kv.get("cwd").cloned();
        git_branch = kv.get("branch").cloned();
        title = kv
            .get("summary")
            .map(|s| clean_one_line(s, MAX_TITLE_CHARS));
        return Ok(ExternalImportResult {
            agent: req.agent.clone(),
            session_id: req.session_id.clone(),
            path: req.path.clone(),
            title,
            cwd,
            git_branch,
            model,
            messages,
            byte_offset: total_bytes,
            mtime_ms,
            truncated_earlier: false,
        });
    }

    let start_offset = req.after_byte_offset.unwrap_or(0).min(total_bytes);
    if start_offset < total_bytes {
        if start_offset > 0 {
            file.seek(SeekFrom::Start(start_offset))
                .map_err(|e| format!("failed to seek {}: {e}", req.path))?;
        }
        let reader = BufReader::new(file);
        match req.agent.as_str() {
            "claude" => push_claude_messages(
                reader,
                &mut messages,
                &mut cwd,
                &mut git_branch,
                &mut model,
                &mut title,
            ),
            "codex" => push_codex_messages(
                reader,
                &mut messages,
                &mut cwd,
                &mut git_branch,
                &mut model,
                &mut title,
            ),
            "gemini" => push_antigravity_messages(reader, &mut messages, &mut model, &mut title),
            other => {
                return Err(format!(
                    "unsupported external session agent for file import: {other}"
                ))
            }
        }
    }

    let max_messages = req.max_messages.unwrap_or(DEFAULT_MAX_MESSAGES).max(10);
    let truncated_earlier = if messages.len() > max_messages {
        let drop_n = messages.len() - max_messages;
        messages.drain(0..drop_n);
        true
    } else {
        false
    };

    Ok(ExternalImportResult {
        agent: req.agent.clone(),
        session_id: req.session_id.clone(),
        path: req.path.clone(),
        title,
        cwd,
        git_branch,
        model,
        messages,
        byte_offset: total_bytes,
        mtime_ms,
        truncated_earlier,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_home(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("clanker-ext-sess-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn scans_and_imports_claude_codex_agy_and_copilot_with_dedup_and_tail_sync() {
        let home = temp_home("all");

        // 1. Claude Code JSONL (main + sidechain that must be skipped)
        let claude_dir = home.join(".claude/projects/-work-demo");
        fs::create_dir_all(&claude_dir).unwrap();
        let claude_file = claude_dir.join("11111111-2222-3333-4444-555555555555.jsonl");
        let claude_turn1 = [
            json!({"type":"user","sessionId":"11111111-2222-3333-4444-555555555555","cwd":"/work/demo","gitBranch":"feat/import","timestamp":"2026-12-20T10:00:00Z","message":{"role":"user","content":"Fix the retry timer"}}).to_string(),
            json!({"type":"assistant","sessionId":"11111111-2222-3333-4444-555555555555","timestamp":"2026-12-20T10:00:05Z","message":{"model":"claude-opus-4-6","content":[{"type":"thinking","thinking":"Checking retry loop"},{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"src/retry.ts"}},{"type":"text","text":"Capped retries at 30s."}]}}).to_string(),
            json!({"type":"user","sessionId":"11111111-2222-3333-4444-555555555555","timestamp":"2026-12-20T10:00:06Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"export const MAX_MS = 30000;"}]}}).to_string(),
        ].join("\n") + "\n";
        fs::write(&claude_file, &claude_turn1).unwrap();
        // Sidechain file must be ignored
        fs::write(
            claude_dir.join("sidechain.jsonl"),
            json!({"type":"user","sessionId":"sc-1","cwd":"/work/demo","isSidechain":true,"message":{"role":"user","content":"subagent prompt"}}).to_string() + "\n",
        ).unwrap();

        // 2. Codex rollout JSONL
        let codex_dir = home.join(".codex/sessions/2026/12/20");
        fs::create_dir_all(&codex_dir).unwrap();
        let codex_file = codex_dir.join("rollout-2026-12-20T10-00-00-codex-sess-1.jsonl");
        let codex_body = [
            json!({"type":"session_meta","timestamp":"2026-12-20T11:00:00Z","payload":{"id":"codex-sess-1","cwd":"/work/demo","git":{"branch":"main"}}}).to_string(),
            json!({"type":"turn_context","payload":{"model":"gpt-5.4","cwd":"/work/demo"}}).to_string(),
            json!({"type":"response_item","timestamp":"2026-12-20T11:00:01Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Audit SQL queries"}]}}).to_string(),
            json!({"type":"response_item","timestamp":"2026-12-20T11:00:08Z","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"All queries are parameterized."}]}}).to_string(),
        ].join("\n") + "\n";
        fs::write(&codex_file, &codex_body).unwrap();

        // 3. Antigravity transcript
        let agy_dir = home.join(".gemini/antigravity-cli/brain/agy-conv-1/.system_generated/logs");
        fs::create_dir_all(&agy_dir).unwrap();
        let agy_file = agy_dir.join("transcript.jsonl");
        let agy_body = [
            json!({"type":"USER_INPUT","created_at":"2026-12-20T12:00:00Z","content":"Design the new header"}).to_string(),
            json!({"type":"PLANNER_RESPONSE","created_at":"2026-12-20T12:00:05Z","model":"gemini-4-neon","thinking":"Plan layout","content":"Header updated cleanly."}).to_string(),
        ].join("\n") + "\n";
        fs::write(&agy_file, &agy_body).unwrap();

        // 4. Copilot workspace.yaml
        let copilot_dir = home.join(".copilot/session-state/cop-1");
        fs::create_dir_all(&copilot_dir).unwrap();
        fs::write(
            copilot_dir.join("workspace.yaml"),
            "id: cop-1\ncwd: /work/demo\nbranch: main\nsummary: Add release badge\nsummary_count: 2\ncreated_at: 2026-12-20T09:00:00Z\nupdated_at: 2026-12-20T09:05:00Z\n",
        ).unwrap();

        let mut known = BTreeMap::new();
        known.insert("codex".to_owned(), vec!["codex-sess-1".to_owned()]);

        let scan = scan_external_sessions(&ExternalScanRequest {
            home_dir: Some(home.to_string_lossy().into_owned()),
            cwd: Some("/work/demo".to_owned()),
            include_all_folders: false,
            agents: None,
            known_sessions: known,
            limit: Some(50),
        });
        assert_eq!(scan.sessions.len(), 4);
        assert!(scan.sessions.iter().any(|s| s.agent == "claude"
            && !s.already_imported
            && s.title == "Fix the retry timer"));
        assert!(scan
            .sessions
            .iter()
            .any(|s| s.agent == "codex" && s.already_imported));
        assert!(scan
            .sessions
            .iter()
            .any(|s| s.agent == "gemini" && s.title == "Design the new header"));
        assert!(scan
            .sessions
            .iter()
            .any(|s| s.agent == "copilot" && s.title == "Add release badge"));

        // Import Claude session & check tool_result attached to tool_use
        let imported = import_external_session(&ExternalImportRequest {
            agent: "claude".to_owned(),
            session_id: "11111111-2222-3333-4444-555555555555".to_owned(),
            path: claude_file.to_string_lossy().into_owned(),
            after_byte_offset: None,
            max_messages: None,
        })
        .unwrap();
        assert_eq!(imported.cwd.as_deref(), Some("/work/demo"));
        assert_eq!(imported.git_branch.as_deref(), Some("feat/import"));
        assert_eq!(imported.messages.len(), 4); // user, thought, tool (with output), assistant
        assert_eq!(
            imported.messages[2]["event"]["output"],
            "export const MAX_MS = 30000;"
        );

        // Append a new external turn and tail-sync using byte_offset!
        let extra = json!({"type":"user","sessionId":"11111111-2222-3333-4444-555555555555","timestamp":"2026-12-20T10:05:00Z","message":{"role":"user","content":"Also add a test"}}).to_string() + "\n";
        let mut combined = claude_turn1.clone();
        combined.push_str(&extra);
        fs::write(&claude_file, &combined).unwrap();

        let tail = import_external_session(&ExternalImportRequest {
            agent: "claude".to_owned(),
            session_id: "11111111-2222-3333-4444-555555555555".to_owned(),
            path: claude_file.to_string_lossy().into_owned(),
            after_byte_offset: Some(imported.byte_offset),
            max_messages: None,
        })
        .unwrap();
        assert_eq!(tail.messages.len(), 1);
        assert_eq!(tail.messages[0]["text"], "Also add a test");
        assert!(tail.byte_offset > imported.byte_offset);

        // Import Codex & Antigravity
        let codex_imp = import_external_session(&ExternalImportRequest {
            agent: "codex".to_owned(),
            session_id: "codex-sess-1".to_owned(),
            path: codex_file.to_string_lossy().into_owned(),
            after_byte_offset: None,
            max_messages: None,
        })
        .unwrap();
        assert_eq!(codex_imp.messages.len(), 2);

        let agy_imp = import_external_session(&ExternalImportRequest {
            agent: "gemini".to_owned(),
            session_id: "agy-conv-1".to_owned(),
            path: agy_file.to_string_lossy().into_owned(),
            after_byte_offset: None,
            max_messages: None,
        })
        .unwrap();
        assert_eq!(agy_imp.messages.len(), 3);

        let _ = fs::remove_dir_all(&home);
    }
}
