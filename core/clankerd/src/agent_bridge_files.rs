//! Read-only project file, search and git tools for the People & Agents bridge.
//!
//! Every path is restricted to the project's git file universe (`git ls-files`),
//! filtered through a security denylist, canonicalized inside the project root,
//! size-bounded, paginated to <= 32 KiB per call, and passed through
//! `clanker_core::redact::redact`.

use std::collections::HashSet;
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use clanker_core::redact::redact;
use regex_lite::RegexBuilder;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

const NOT_A_GIT_REPO_ERR: &str = "This project is not a git repository; file access needs git.";

const MAX_RESPONSE_BYTES: usize = 32 * 1024;
// Start with a small sample. Paging signals intent to read more, and an
// explicit line/match count opts into the original response budget.
fn response_budget(explicit: bool, continued: bool) -> usize {
    if explicit {
        MAX_RESPONSE_BYTES
    } else if continued {
        8192
    } else {
        1500
    }
}
const MAX_READ_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES: u64 = 1024 * 1024;
const BINARY_PROBE_BYTES: usize = 8 * 1024;
const MAX_SEARCH_FILES: usize = 5_000;
const MAX_MATCH_LINE_CHARS: usize = 300;
const MAX_REGEX_CHARS: usize = 200;
const REGEX_SIZE_LIMIT: usize = 1024 * 1024;
const MAX_GLOB_CHARS: usize = 512;
const MAX_REV_BYTES: usize = 100;
const GIT_TIMEOUT: Duration = Duration::from_secs(15);
const GIT_MAX_CAPTURE_BYTES: usize = 32 * 1024 * 1024;

const MIN_LIST_LIMIT: usize = 1;
const MAX_LIST_LIMIT: usize = 500;
const MIN_READ_LINES: usize = 1;
const MAX_READ_LINES: usize = 2_000;
const MIN_SEARCH_MATCHES: usize = 1;
const MAX_SEARCH_MATCHES: usize = 200;
const MIN_LOG_LIMIT: usize = 1;
const MAX_LOG_LIMIT: usize = 200;

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

/// Returns `true` if `rel` matches the security denylist (case-insensitive).
pub fn is_denied_path(rel: &str) -> bool {
    let normalized = rel.replace('\\', "/").to_ascii_lowercase();
    let is_dir_hint = normalized.ends_with('/');
    let segments: Vec<&str> = normalized.split('/').filter(|s| !s.is_empty()).collect();
    if segments.is_empty() {
        return false;
    }

    // Multi-segment rule: `.claude/settings.local.json`
    if segments
        .windows(2)
        .any(|w| w[0] == ".claude" && w[1] == "settings.local.json")
    {
        return true;
    }

    for &seg in &segments {
        // Blocked directories / special segments anywhere in the path.
        if matches!(seg, ".git" | "_work" | "node_modules" | "target") {
            return true;
        }
        // `.env` and `.env.*` except safe templates.
        if seg == ".env"
            || (seg.starts_with(".env.")
                && !matches!(seg, ".env.example" | ".env.sample" | ".env.template"))
        {
            return true;
        }
        // Key / certificate stores.
        if seg.ends_with(".pem")
            || seg.ends_with(".key")
            || seg.ends_with(".p12")
            || seg.ends_with(".pfx")
            || seg.ends_with(".keystore")
            || seg.ends_with(".jks")
        {
            return true;
        }
        // SSH private key naming conventions.
        if seg.starts_with("id_rsa") || seg.starts_with("id_ed25519") || seg.starts_with("id_ecdsa")
        {
            return true;
        }
        // Credential dot-files.
        if matches!(seg, ".npmrc" | ".pypirc" | ".netrc" | ".git-credentials") {
            return true;
        }
        // Credential JSON files.
        if seg.starts_with("credentials") && seg.ends_with(".json") {
            return true;
        }
    }

    // `*secret*` applies to file names, not ancestor directories such as `secrets-docs/guide.md`.
    if !is_dir_hint {
        if let Some(&file_name) = segments.last() {
            if file_name.contains("secret") {
                return true;
            }
        }
    }

    false
}

/// Lists non-ignored, non-denied files in a git project, paginated by index cursor.
pub fn list_files(
    root: &Path,
    prefix: Option<&str>,
    glob: Option<&str>,
    cursor: usize,
    limit: usize,
) -> Result<Value, String> {
    let limit = limit.clamp(MIN_LIST_LIMIT, MAX_LIST_LIMIT);
    let norm_prefix = prefix.map(normalize_prefix).filter(|p| !p.is_empty());
    let norm_glob = validate_glob(glob)?;

    let universe = collect_allowed_files(root)?;
    let filtered: Vec<AllowedFile> = universe
        .into_iter()
        .filter(|entry| {
            if let Some(ref p) = norm_prefix {
                if !entry.rel.starts_with(p.as_str()) {
                    return false;
                }
            }
            if let Some(ref g) = norm_glob {
                if !glob_match(g, &entry.rel) {
                    return false;
                }
            }
            true
        })
        .collect();

    let total = filtered.len();
    let mut files = Vec::new();
    // Reserve headroom for wrapper keys (`files`, `total`, `nextCursor`, `truncated`).
    let mut approx_bytes: usize = 128;

    if cursor < total {
        for entry in filtered.iter().skip(cursor).take(limit) {
            let safe_path = redact(&entry.rel);
            let item = json!({
                "path": safe_path,
                "bytes": entry.bytes,
            });
            let item_len = serde_json::to_string(&item)
                .map(|s| s.len() + 1)
                .unwrap_or(64);
            if !files.is_empty() && approx_bytes + item_len > MAX_RESPONSE_BYTES {
                break;
            }
            approx_bytes += item_len;
            files.push(item);
        }
    }

    let next_index = cursor.saturating_add(files.len());
    let truncated = next_index < total;

    let mut obj = Map::new();
    obj.insert("files".into(), Value::Array(files));
    obj.insert("total".into(), json!(total));
    if truncated {
        obj.insert("nextCursor".into(), json!(next_index));
    }
    obj.insert("truncated".into(), json!(truncated));
    Ok(Value::Object(obj))
}

/// Reads a bounded, line-numbered slice of a text file inside the project's git universe.
pub fn read_file(
    root: &Path,
    path: &str,
    start_line: usize,
    max_lines: usize,
) -> Result<Value, String> {
    let rel = validate_rel_path(path)?;
    if is_denied_path(&rel) {
        return Err("Access to this file is denied for security reasons.".into());
    }

    let canon_root = canonicalize_root(root)?;
    if !is_in_git_universe(root, &rel)? {
        return Err("File not found in project (it may not exist or may be gitignored).".into());
    }

    let full_path = root.join(&rel);
    let canon_file = fs::canonicalize(&full_path)
        .map_err(|_| "File could not be resolved on disk.".to_owned())?;
    if !canon_file.starts_with(&canon_root) {
        return Err("Access denied: path resolves outside the project root.".into());
    }
    if let Ok(canon_rel) = canon_file.strip_prefix(&canon_root) {
        let canon_rel_str = canon_rel.to_string_lossy().replace('\\', "/");
        if is_denied_path(&canon_rel_str) {
            return Err("Access to this file is denied for security reasons.".into());
        }
    }

    let meta =
        fs::metadata(&canon_file).map_err(|_| "File metadata could not be read.".to_owned())?;
    if !meta.is_file() {
        return Err("Requested path is not a regular file.".into());
    }
    if meta.len() > MAX_READ_FILE_BYTES {
        return Err("File is too large to read (exceeds 2 MiB limit).".into());
    }

    let bytes = read_bounded(&canon_file, MAX_READ_FILE_BYTES as usize)?
        .ok_or_else(|| "File is too large to read (exceeds 2 MiB limit).".to_owned())?;
    if is_binary(&bytes) {
        return Err("Cannot read binary file.".into());
    }

    let sha256 = sha256_hex(&bytes);
    let raw_text = String::from_utf8_lossy(&bytes);
    let clean_text = redact(&raw_text);
    let lines: Vec<&str> = clean_text.lines().collect();
    let total_lines = lines.len();

    let start = start_line.max(1);
    let budget = response_budget(max_lines != 0, start > 1);
    let max_lines = if max_lines == 0 {
        400
    } else {
        max_lines.clamp(MIN_READ_LINES, MAX_READ_LINES)
    };

    let mut content = String::new();
    let mut end_line: usize = 0;
    let mut clipped_single_line = false;

    if start <= total_lines {
        for (offset, line) in lines[start - 1..].iter().enumerate() {
            if offset >= max_lines {
                break;
            }
            let line_no = start + offset;
            let formatted = format!("{line_no}\t{line}");
            let sep_len = usize::from(!content.is_empty());
            if content.len() + sep_len + formatted.len() > budget {
                if content.is_empty() {
                    let cut = floor_char_boundary(&formatted, budget - 3);
                    content.push_str(&formatted[..cut]);
                    content.push('…');
                    end_line = line_no;
                    clipped_single_line = true;
                }
                break;
            }
            if !content.is_empty() {
                content.push('\n');
            }
            content.push_str(&formatted);
            end_line = line_no;
        }
    }

    let has_more_lines = end_line > 0 && end_line < total_lines;
    let truncated = has_more_lines || clipped_single_line;

    let mut obj = Map::new();
    obj.insert("path".into(), json!(redact(&rel)));
    obj.insert("startLine".into(), json!(start));
    obj.insert("endLine".into(), json!(end_line));
    obj.insert("totalLines".into(), json!(total_lines));
    obj.insert("sha256".into(), json!(sha256));
    obj.insert("content".into(), json!(content));
    obj.insert("truncated".into(), json!(truncated));
    if clipped_single_line {
        obj.insert("clippedLine".into(), json!(start));
        if budget < MAX_RESPONSE_BYTES {
            obj.insert("expand".into(), json!({"startLine":start,"maxLines":1}));
        }
    }
    if has_more_lines {
        obj.insert("nextStartLine".into(), json!(end_line + 1));
    }
    Ok(Value::Object(obj))
}

/// Searches allowed text files in the project by case-insensitive substring or regex.
pub fn search(
    root: &Path,
    query: &str,
    regex: bool,
    glob: Option<&str>,
    max_matches: usize,
) -> Result<Value, String> {
    search_page(root, query, regex, glob, max_matches, 0)
}

/// Cursor counts matching lines in the redacted, sorted project file set.
pub fn search_page(
    root: &Path,
    query: &str,
    regex: bool,
    glob: Option<&str>,
    max_matches: usize,
    cursor: usize,
) -> Result<Value, String> {
    if query.is_empty() {
        return Err("Search query must not be empty.".into());
    }
    let budget = response_budget(max_matches != 0, cursor > 0);
    let max_matches = if max_matches == 0 {
        50
    } else {
        max_matches.clamp(MIN_SEARCH_MATCHES, MAX_SEARCH_MATCHES)
    };
    let mut skipped = 0;
    let mut next_cursor = None;
    let norm_glob = validate_glob(glob)?;

    let matcher = if regex {
        if query.chars().count() > MAX_REGEX_CHARS {
            return Err(format!(
                "Regular expression pattern is too long (maximum {MAX_REGEX_CHARS} characters)."
            ));
        }
        let compiled = RegexBuilder::new(query)
            .size_limit(REGEX_SIZE_LIMIT)
            .build()
            .map_err(|e| format!("Invalid regular expression: {}", redact(&e.to_string())))?;
        SearchMatcher::Regex(compiled)
    } else {
        SearchMatcher::Substring(query.to_lowercase())
    };

    let universe = collect_allowed_files(root)?;
    let mut matches: Vec<Value> = Vec::new();
    let mut files_scanned: usize = 0;
    let mut truncated = false;
    let mut approx_bytes: usize = 128;

    'outer: for entry in universe {
        if let Some(ref g) = norm_glob {
            if !glob_match(g, &entry.rel) {
                continue;
            }
        }

        if files_scanned >= MAX_SEARCH_FILES {
            truncated = true;
            break;
        }
        files_scanned += 1;

        if entry.bytes > MAX_SEARCH_FILE_BYTES {
            continue;
        }
        let Ok(Some(bytes)) = read_bounded(&entry.canon, MAX_SEARCH_FILE_BYTES as usize) else {
            continue;
        };
        if is_binary(&bytes) {
            continue;
        }

        let raw_text = String::from_utf8_lossy(&bytes);
        if !matcher.matches_text(&raw_text) {
            continue;
        }

        // Redact the whole file before collecting line matches so multi-line secrets
        // cannot be probed via search queries.
        let clean_text = redact(&raw_text);
        let safe_path = redact(&entry.rel);

        for (idx, line) in clean_text.lines().enumerate() {
            if !matcher.matches_line(line) {
                continue;
            }
            if skipped < cursor {
                skipped += 1;
                continue;
            }
            if matches.len() >= max_matches {
                next_cursor = Some(skipped + matches.len());
                truncated = true;
                break 'outer;
            }
            let snippet = truncate_chars(line, MAX_MATCH_LINE_CHARS);
            let item = json!({
                "path": safe_path,
                "line": idx + 1,
                "text": snippet,
            });
            let item_len = serde_json::to_string(&item)
                .map(|s| s.len() + 1)
                .unwrap_or(64);
            if !matches.is_empty() && approx_bytes + item_len > budget {
                next_cursor = Some(skipped + matches.len());
                truncated = true;
                break 'outer;
            }
            approx_bytes += item_len;
            matches.push(item);
        }
    }

    Ok(json!({
        "matches": matches,
        "filesScanned": files_scanned,
        "nextCursor": next_cursor,
        "truncated": truncated,
    }))
}

/// Runs a read-only git inspection command (`status`, `log`, `show`, `diff`, `branches`).
pub fn git_info(
    root: &Path,
    mode: &str,
    rev: Option<&str>,
    path: Option<&str>,
    limit: usize,
    cursor: usize,
) -> Result<Value, String> {
    if !matches!(mode, "status" | "log" | "show" | "diff" | "branches") {
        return Err(format!(
            "Unsupported git mode '{}'. Expected one of: status, log, show, diff, branches.",
            redact(mode)
        ));
    }

    let canon_root = canonicalize_root(root)?;
    ensure_git_worktree(root)?;

    if let Some(r) = rev {
        validate_rev(r)?;
    }

    let validated_path = match path {
        Some(p) => Some(validate_git_path(root, &canon_root, p)?),
        None => None,
    };

    let head = read_head_sha(root);
    let branch = read_branch_name(root);
    let remotes = read_remotes(root);

    let raw_output = match mode {
        "status" => {
            let out = run_git(root, &["status", "--porcelain=v1", "-b"], false)?;
            check_git_success("status", &out)?;
            String::from_utf8_lossy(&out.stdout).into_owned()
        }
        "log" => {
            if head.is_empty() && rev.is_none() {
                String::new()
            } else {
                let n = limit.clamp(MIN_LOG_LIMIT, MAX_LOG_LIMIT).to_string();
                let mut args: Vec<&str> = vec!["log", "--oneline", "-n", &n];
                if let Some(r) = rev {
                    args.push(r);
                }
                if let Some(ref p) = validated_path {
                    args.push("--");
                    args.push(p);
                }
                let out = run_git(root, &args, validated_path.is_some())?;
                check_git_success("log", &out)?;
                String::from_utf8_lossy(&out.stdout).into_owned()
            }
        }
        "show" => {
            let target = rev.unwrap_or("HEAD");
            let mut args: Vec<&str> = vec!["show", "--stat", "--patch", target];
            if let Some(ref p) = validated_path {
                args.push("--");
                args.push(p);
            }
            let out = run_git(root, &args, validated_path.is_some())?;
            check_git_success("show", &out)?;
            let text = String::from_utf8_lossy(&out.stdout);
            filter_denied_diff(&text)
        }
        "diff" => {
            let mut args: Vec<&str> = vec!["diff"];
            if let Some(r) = rev {
                args.push(r);
            } else if !head.is_empty() {
                args.push("HEAD");
            }
            if let Some(ref p) = validated_path {
                args.push("--");
                args.push(p);
            }
            let out = run_git(root, &args, validated_path.is_some())?;
            check_git_success("diff", &out)?;
            let text = String::from_utf8_lossy(&out.stdout);
            filter_denied_diff(&text)
        }
        "branches" => {
            let out = run_git(root, &["branch", "-a", "-vv"], false)?;
            check_git_success("branches", &out)?;
            String::from_utf8_lossy(&out.stdout).into_owned()
        }
        _ => unreachable!(),
    };

    let clean_output = redact(&raw_output);
    let (slice, next_cursor, truncated) = paginate_utf8(&clean_output, cursor, MAX_RESPONSE_BYTES);

    let mut obj = Map::new();
    obj.insert("head".into(), json!(redact(&head)));
    obj.insert("branch".into(), json!(redact(&branch)));
    obj.insert("remotes".into(), Value::Array(remotes));
    obj.insert("mode".into(), json!(mode));
    obj.insert("output".into(), json!(slice));
    if let Some(next) = next_cursor {
        obj.insert("nextCursor".into(), json!(next));
    }
    obj.insert("truncated".into(), json!(truncated));
    Ok(Value::Object(obj))
}

// ---------------------------------------------------------------------------------------------
// Path validation & file universe
// ---------------------------------------------------------------------------------------------

struct AllowedFile {
    rel: String,
    canon: PathBuf,
    bytes: u64,
}

fn canonicalize_root(root: &Path) -> Result<PathBuf, String> {
    if !root.is_dir() {
        return Err("Project root directory does not exist.".into());
    }
    fs::canonicalize(root).map_err(|_| "Project root directory could not be resolved.".to_owned())
}

fn normalize_prefix(raw: &str) -> String {
    let s = raw.replace('\\', "/");
    let mut s = s.as_str();
    while let Some(rest) = s.strip_prefix("./") {
        s = rest;
    }
    s.trim_start_matches('/').to_owned()
}

fn validate_glob(glob: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = glob else {
        return Ok(None);
    };
    if raw.is_empty() {
        return Ok(None);
    }
    if raw.chars().count() > MAX_GLOB_CHARS {
        return Err(format!(
            "Glob pattern is too long (maximum {MAX_GLOB_CHARS} characters)."
        ));
    }
    let normalized = raw.replace('\\', "/");
    let mut s = normalized.as_str();
    while let Some(rest) = s.strip_prefix("./") {
        s = rest;
    }
    Ok(Some(s.to_owned()))
}

fn validate_rel_path(raw: &str) -> Result<String, String> {
    if raw.is_empty() || raw.contains('\0') {
        return Err("File path must be a non-empty relative path.".into());
    }
    if raw.starts_with('/') || raw.starts_with('\\') {
        return Err("File path must be relative to the project root.".into());
    }
    let bytes = raw.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err("File path must not contain a drive letter.".into());
    }

    let normalized = raw.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for seg in normalized.split('/') {
        match seg {
            "" | "." => continue,
            ".." => return Err("File path must not contain parent directory traversal.".into()),
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        return Err("File path must be a non-empty relative path.".into());
    }

    let joined = parts.join("/");
    for comp in Path::new(&joined).components() {
        match comp {
            Component::Normal(_) => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("File path must be relative to the project root.".into());
            }
            Component::CurDir => {}
        }
    }
    Ok(joined)
}

fn validate_git_path(root: &Path, canon_root: &Path, raw: &str) -> Result<String, String> {
    let rel = validate_rel_path(raw)?;
    if is_denied_path(&rel) {
        return Err("Access to this path is denied for security reasons.".into());
    }
    let full = root.join(&rel);
    if fs::symlink_metadata(&full).is_ok() {
        let canon = fs::canonicalize(&full)
            .map_err(|_| "Access denied: path could not be resolved safely.".to_owned())?;
        if !canon.starts_with(canon_root) {
            return Err("Access denied: path resolves outside the project root.".into());
        }
        if let Ok(canon_rel) = canon.strip_prefix(canon_root) {
            let canon_rel_str = canon_rel.to_string_lossy().replace('\\', "/");
            if is_denied_path(&canon_rel_str) {
                return Err("Access to this path is denied for security reasons.".into());
            }
        }
    }
    Ok(rel)
}

fn validate_rev(rev: &str) -> Result<(), String> {
    if rev.is_empty() || rev.len() > MAX_REV_BYTES || rev.starts_with('-') {
        return Err("Invalid git revision.".into());
    }
    if !rev
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b'~' | b'^' | b'-'))
    {
        return Err("Invalid git revision.".into());
    }
    Ok(())
}

fn collect_allowed_files(root: &Path) -> Result<Vec<AllowedFile>, String> {
    let canon_root = canonicalize_root(root)?;
    let out = run_git(
        root,
        &[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ],
        false,
    )?;
    if !out.status.success() {
        if is_not_git_repo_error(&out.stderr) {
            return Err(NOT_A_GIT_REPO_ERR.into());
        }
        return Err(format!(
            "Failed to list project files: {}",
            redact(&stderr_summary(&out.stderr))
        ));
    }

    let mut rels: Vec<String> = out
        .stdout
        .split(|&b| b == 0)
        .filter(|entry| !entry.is_empty())
        .map(|entry| String::from_utf8_lossy(entry).replace('\\', "/"))
        .collect();
    rels.sort();
    rels.dedup();

    let mut result = Vec::with_capacity(rels.len());
    for rel in rels {
        if is_denied_path(&rel) || validate_rel_path(&rel).is_err() {
            continue;
        }
        let full = root.join(&rel);
        let Ok(canon) = fs::canonicalize(&full) else {
            continue;
        };
        if !canon.starts_with(&canon_root) {
            continue;
        }
        if let Ok(canon_rel) = canon.strip_prefix(&canon_root) {
            let canon_rel_str = canon_rel.to_string_lossy().replace('\\', "/");
            if is_denied_path(&canon_rel_str) {
                continue;
            }
        }
        let Ok(meta) = fs::metadata(&canon) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        result.push(AllowedFile {
            rel,
            canon,
            bytes: meta.len(),
        });
    }
    Ok(result)
}

fn is_in_git_universe(root: &Path, rel: &str) -> Result<bool, String> {
    let out = run_git(
        root,
        &[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--",
            rel,
        ],
        true,
    )?;
    if !out.status.success() {
        if is_not_git_repo_error(&out.stderr) {
            return Err(NOT_A_GIT_REPO_ERR.into());
        }
        return Err(format!(
            "Failed to check file in git repository: {}",
            redact(&stderr_summary(&out.stderr))
        ));
    }
    let found = out
        .stdout
        .split(|&b| b == 0)
        .filter(|entry| !entry.is_empty())
        .any(|entry| String::from_utf8_lossy(entry).replace('\\', "/") == rel);
    Ok(found)
}

// ---------------------------------------------------------------------------------------------
// Glob matcher (`*`, `**`, `?`)
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
enum GlobToken {
    Literal(char),
    Question,
    Star,
    DoubleStar,
    DoubleStarSlash,
}

fn glob_match(pattern: &str, path: &str) -> bool {
    let target = if pattern.contains('/') {
        path
    } else {
        path.rsplit('/').next().unwrap_or(path)
    };
    let tokens = tokenize_glob(pattern);
    let text: Vec<char> = target.chars().collect();
    let n = text.len();

    let mut dp = vec![false; n + 1];
    dp[0] = true;

    for tok in tokens {
        let mut next = vec![false; n + 1];
        match tok {
            GlobToken::Literal(c) => {
                for j in 0..n {
                    if dp[j] && text[j] == c {
                        next[j + 1] = true;
                    }
                }
            }
            GlobToken::Question => {
                for j in 0..n {
                    if dp[j] && text[j] != '/' {
                        next[j + 1] = true;
                    }
                }
            }
            GlobToken::Star => {
                let mut active = false;
                for j in 0..=n {
                    if dp[j] {
                        active = true;
                    }
                    if active {
                        next[j] = true;
                    }
                    if j < n && text[j] == '/' {
                        active = false;
                    }
                }
            }
            GlobToken::DoubleStar => {
                let mut active = false;
                for j in 0..=n {
                    if dp[j] {
                        active = true;
                    }
                    if active {
                        next[j] = true;
                    }
                }
            }
            GlobToken::DoubleStarSlash => {
                let mut active = false;
                for j in 0..=n {
                    if dp[j] {
                        next[j] = true;
                        active = true;
                    }
                    if active && j < n && text[j] == '/' {
                        next[j + 1] = true;
                    }
                }
            }
        }
        dp = next;
    }

    dp[n]
}

fn tokenize_glob(pattern: &str) -> Vec<GlobToken> {
    let chars: Vec<char> = pattern.chars().collect();
    let mut tokens = Vec::with_capacity(chars.len());
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '*' => {
                if i + 1 < chars.len() && chars[i + 1] == '*' {
                    // Collapse consecutive `*` into a single `**`.
                    while i < chars.len() && chars[i] == '*' {
                        i += 1;
                    }
                    if i < chars.len() && chars[i] == '/' {
                        tokens.push(GlobToken::DoubleStarSlash);
                        i += 1;
                    } else {
                        tokens.push(GlobToken::DoubleStar);
                    }
                } else {
                    tokens.push(GlobToken::Star);
                    i += 1;
                }
            }
            '?' => {
                tokens.push(GlobToken::Question);
                i += 1;
            }
            c => {
                tokens.push(GlobToken::Literal(c));
                i += 1;
            }
        }
    }
    tokens
}

// ---------------------------------------------------------------------------------------------
// Search helper
// ---------------------------------------------------------------------------------------------

enum SearchMatcher {
    Substring(String),
    Regex(regex_lite::Regex),
}

impl SearchMatcher {
    fn matches_text(&self, text: &str) -> bool {
        match self {
            Self::Substring(needle) => text.to_lowercase().contains(needle),
            Self::Regex(re) => re.is_match(text),
        }
    }

    fn matches_line(&self, line: &str) -> bool {
        match self {
            Self::Substring(needle) => line.to_lowercase().contains(needle),
            Self::Regex(re) => re.is_match(line),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Git helpers (metadata, remote scrubbing, diff filtering, process runner)
// ---------------------------------------------------------------------------------------------

fn ensure_git_worktree(root: &Path) -> Result<(), String> {
    let out = run_git(root, &["rev-parse", "--is-inside-work-tree"], false)?;
    if !out.status.success() {
        if is_not_git_repo_error(&out.stderr) {
            return Err(NOT_A_GIT_REPO_ERR.into());
        }
        return Err(format!(
            "Failed to inspect git repository: {}",
            redact(&stderr_summary(&out.stderr))
        ));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    if text.trim() != "true" {
        return Err(NOT_A_GIT_REPO_ERR.into());
    }
    Ok(())
}

fn read_head_sha(root: &Path) -> String {
    match run_git(root, &["rev-parse", "HEAD"], false) {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout).trim().to_owned(),
        _ => String::new(),
    }
}

fn read_branch_name(root: &Path) -> String {
    if let Ok(out) = run_git(root, &["symbolic-ref", "--short", "HEAD"], false) {
        if out.status.success() {
            let name = String::from_utf8_lossy(&out.stdout).trim().to_owned();
            if !name.is_empty() {
                return name;
            }
        }
    }
    match run_git(root, &["rev-parse", "--abbrev-ref", "HEAD"], false) {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout).trim().to_owned(),
        _ => String::new(),
    }
}

fn read_remotes(root: &Path) -> Vec<Value> {
    let Ok(out) = run_git(root, &["remote", "-v"], false) else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut seen = HashSet::new();
    let mut remotes = Vec::new();
    for line in text.lines() {
        let Some((name, rest)) = line.split_once('\t') else {
            continue;
        };
        if !seen.insert(name.to_owned()) {
            continue;
        }
        let url_part = rest
            .strip_suffix(" (fetch)")
            .or_else(|| rest.strip_suffix(" (push)"))
            .unwrap_or(rest)
            .trim();
        let cleaned_url = redact(&strip_url_credentials(url_part));
        remotes.push(json!({
            "name": redact(name),
            "url": cleaned_url,
        }));
    }
    remotes
}

fn strip_url_credentials(url: &str) -> String {
    // Scheme-based URL: `https://user:pass@host/path` or `https://token@host/path`.
    if let Some(scheme_end) = url.find("://") {
        let after_scheme = scheme_end + 3;
        let rest = &url[after_scheme..];
        let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let authority = &rest[..authority_end];
        if let Some(at_idx) = authority.rfind('@') {
            let mut out = String::with_capacity(url.len());
            out.push_str(&url[..after_scheme]);
            out.push_str(&rest[at_idx + 1..]);
            return out;
        }
        return url.to_owned();
    }

    // SCP-like SSH remote: `user:pass@host:org/repo.git` or `git@github.com:org/repo.git`.
    if let Some(colon_idx) = url.find(':') {
        let before_colon = &url[..colon_idx];
        if !before_colon.contains('/') {
            if let Some(at_idx) = before_colon.rfind('@') {
                return url[at_idx + 1..].to_owned();
            }
        }
    }

    url.to_owned()
}

/// Filters out `diff --git` sections belonging to denied paths.
fn filter_denied_diff(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_diff = false;
    let mut section = String::new();

    for line in raw.split_inclusive('\n') {
        if line.starts_with("diff --git ") {
            if in_diff && !diff_section_is_denied(&section) {
                out.push_str(&section);
            }
            section.clear();
            in_diff = true;
            section.push_str(line);
        } else if in_diff {
            section.push_str(line);
        } else {
            out.push_str(line);
        }
    }
    if in_diff && !diff_section_is_denied(&section) {
        out.push_str(&section);
    }
    out
}

fn diff_section_is_denied(section: &str) -> bool {
    for line in section.lines() {
        if line.starts_with("@@ ") {
            break;
        }
        if let Some(rest) = line.strip_prefix("diff --git ") {
            for candidate in extract_diff_header_paths(rest) {
                if is_denied_path(&candidate) {
                    return true;
                }
            }
        } else if let Some(p) = line.strip_prefix("--- ") {
            if let Some(rel) = normalize_diff_marker_path(p, "a/") {
                if is_denied_path(&rel) {
                    return true;
                }
            }
        } else if let Some(p) = line.strip_prefix("+++ ") {
            if let Some(rel) = normalize_diff_marker_path(p, "b/") {
                if is_denied_path(&rel) {
                    return true;
                }
            }
        } else if let Some(p) = line
            .strip_prefix("rename from ")
            .or_else(|| line.strip_prefix("rename to "))
            .or_else(|| line.strip_prefix("copy from "))
            .or_else(|| line.strip_prefix("copy to "))
        {
            if is_denied_path(&unquote_diff_path(p.trim())) {
                return true;
            }
        }
    }
    false
}

fn extract_diff_header_paths(rest: &str) -> Vec<String> {
    let mut paths = Vec::new();
    let trimmed = rest.trim();

    // Quoted pair: `"a/foo" "b/foo"`
    if trimmed.starts_with('"') {
        let mut chars = trimmed.chars().peekable();
        for prefix in ["a/", "b/"] {
            while matches!(chars.peek(), Some(' ')) {
                chars.next();
            }
            if chars.peek() == Some(&'"') {
                chars.next();
                let mut buf = String::new();
                while let Some(c) = chars.next() {
                    if c == '\\' {
                        if let Some(esc) = chars.next() {
                            buf.push(esc);
                        }
                    } else if c == '"' {
                        break;
                    } else {
                        buf.push(c);
                    }
                }
                let stripped = buf.strip_prefix(prefix).unwrap_or(&buf);
                paths.push(stripped.to_owned());
            }
        }
        return paths;
    }

    // Standard unquoted pair: `a/<path1> b/<path2>`
    if let Some(after_a) = trimmed.strip_prefix("a/") {
        for (idx, _) in after_a.match_indices(" b/") {
            let left = &after_a[..idx];
            let right = &after_a[idx + 3..];
            paths.push(left.to_owned());
            paths.push(right.to_owned());
        }
    }
    paths
}

fn normalize_diff_marker_path(raw: &str, expected_prefix: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed == "/dev/null" {
        return None;
    }
    let unquoted = unquote_diff_path(trimmed);
    let stripped = unquoted.strip_prefix(expected_prefix).unwrap_or(&unquoted);
    Some(stripped.to_owned())
}

fn unquote_diff_path(raw: &str) -> String {
    if raw.len() >= 2 && raw.starts_with('"') && raw.ends_with('"') {
        let inner = &raw[1..raw.len() - 1];
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                if let Some(esc) = chars.next() {
                    out.push(esc);
                }
            } else {
                out.push(c);
            }
        }
        out
    } else {
        raw.to_owned()
    }
}

struct GitOutput {
    status: ExitStatus,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

fn hooks_path_config() -> &'static str {
    #[cfg(windows)]
    {
        "core.hooksPath=NUL"
    }
    #[cfg(not(windows))]
    {
        "core.hooksPath=/dev/null"
    }
}

fn run_git(root: &Path, args: &[&str], literal_pathspecs: bool) -> Result<GitOutput, String> {
    let mut cmd = Command::new("git");
    cmd.env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .arg("-C")
        .arg(root)
        .arg("-c")
        .arg(hooks_path_config())
        .arg("-c")
        .arg("core.quotepath=false")
        .arg("--no-pager");
    if literal_pathspecs {
        cmd.arg("--literal-pathspecs");
    }
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start git: {}", redact(&e.to_string())))?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_handle = thread::spawn(move || drain_pipe(stdout_pipe, GIT_MAX_CAPTURE_BYTES));
    let stderr_handle = thread::spawn(move || drain_pipe(stderr_pipe, 64 * 1024));

    let started = Instant::now();
    let mut sleep_ms = 2u64;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if started.elapsed() >= GIT_TIMEOUT {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err("Git command timed out after 15 seconds.".into());
                }
                thread::sleep(Duration::from_millis(sleep_ms));
                sleep_ms = (sleep_ms * 2).min(20);
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(format!(
                    "Failed while waiting for git: {}",
                    redact(&e.to_string())
                ));
            }
        }
    };

    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();
    Ok(GitOutput {
        status,
        stdout,
        stderr,
    })
}

fn drain_pipe<R: Read>(pipe: Option<R>, cap: usize) -> Vec<u8> {
    let Some(mut reader) = pipe else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        match reader.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if out.len() < cap {
                    let keep = (cap - out.len()).min(n);
                    out.extend_from_slice(&buf[..keep]);
                }
            }
        }
    }
    out
}

fn check_git_success(mode: &str, out: &GitOutput) -> Result<(), String> {
    if out.status.success() {
        return Ok(());
    }
    if is_not_git_repo_error(&out.stderr) {
        return Err(NOT_A_GIT_REPO_ERR.into());
    }
    Err(format!(
        "Git {mode} failed: {}",
        redact(&stderr_summary(&out.stderr))
    ))
}

fn is_not_git_repo_error(stderr: &[u8]) -> bool {
    let lower = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    lower.contains("not a git repository") || lower.contains("must be run in a work tree")
}

fn stderr_summary(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        "unknown error".into()
    } else {
        truncate_chars(trimmed, 300)
    }
}

// ---------------------------------------------------------------------------------------------
// Small file & text utilities
// ---------------------------------------------------------------------------------------------

fn read_bounded(path: &Path, max_bytes: usize) -> Result<Option<Vec<u8>>, String> {
    let file = File::open(path).map_err(|_| "File could not be opened.".to_owned())?;
    let mut buf = Vec::new();
    let mut limited = file.take((max_bytes as u64).saturating_add(1));
    limited
        .read_to_end(&mut buf)
        .map_err(|e: io::Error| format!("Failed to read file: {}", redact(&e.to_string())))?;
    if buf.len() > max_bytes {
        return Ok(None);
    }
    Ok(Some(buf))
}

fn is_binary(bytes: &[u8]) -> bool {
    let probe_len = bytes.len().min(BINARY_PROBE_BYTES);
    bytes[..probe_len].contains(&0)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest
        .iter()
        .fold(String::with_capacity(digest.len() * 2), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        })
}

fn floor_char_boundary(s: &str, max_bytes: usize) -> usize {
    if max_bytes >= s.len() {
        return s.len();
    }
    let mut idx = max_bytes;
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn ceil_char_boundary(s: &str, byte_offset: usize) -> usize {
    if byte_offset >= s.len() {
        return s.len();
    }
    let mut idx = byte_offset;
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    idx
}

fn paginate_utf8(text: &str, cursor: usize, max_bytes: usize) -> (&str, Option<usize>, bool) {
    if cursor >= text.len() {
        return ("", None, false);
    }
    let start = ceil_char_boundary(text, cursor);
    if start >= text.len() {
        return ("", None, false);
    }
    let mut end = floor_char_boundary(text, start.saturating_add(max_bytes));
    if end <= start {
        end = ceil_char_boundary(text, start + 1);
    }
    let slice = &text[start..end];
    let truncated = end < text.len();
    let next_cursor = truncated.then_some(end);
    (slice, next_cursor, truncated)
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    let mut out: String = text.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(label: &str) -> Self {
            let id = COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "clankerd-bridge-files-{label}-{}-{id}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).expect("create temp dir");
            Self { path: dir }
        }

        fn path(&self) -> &Path {
            &self.path
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn git(root: &Path, args: &[&str]) {
        let status = Command::new("git")
            .arg("-C")
            .arg(root)
            .args(args)
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("spawn git in test");
        assert!(status.success(), "git {args:?} failed");
    }

    fn init_sample_repo(label: &str) -> TempDir {
        let dir = TempDir::new(label);
        let root = dir.path();

        git(root, &["init", "-b", "main"]);
        git(root, &["config", "user.name", "Test Dev"]);
        git(root, &["config", "user.email", "dev@example.com"]);

        fs::write(root.join(".gitignore"), ".env\n").unwrap();
        fs::write(
            root.join(".env"),
            concat!("API_KEY=sk-proj-", "abcdefghijklmnop1234\n"),
        )
        .unwrap();
        fs::write(root.join(".env.example"), "API_KEY=replace-me\n").unwrap();
        fs::write(root.join("secrets.json"), "{\"token\":\"super-secret\"}\n").unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(
            root.join("src/a.rs"),
            "pub fn alpha() -> i32 {\n    42\n}\n\npub fn beta() -> &'static str {\n    \"hello world\"\n}\n",
        )
        .unwrap();
        fs::create_dir_all(root.join("secrets-docs")).unwrap();
        fs::write(root.join("secrets-docs/guide.md"), "# Guide\nSafe docs.\n").unwrap();
        fs::write(root.join("bin.dat"), b"PNG\x00\x01\x02binary").unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink("/etc/passwd", root.join("escape_link")).unwrap();
            symlink(root.join(".env"), root.join("env_link.txt")).unwrap();
        }

        git(root, &["add", "."]);
        git(root, &["commit", "-m", "initial commit"]);
        dir
    }

    #[test]
    fn denylist_covers_required_patterns_and_exceptions() {
        assert!(is_denied_path(".env"));
        assert!(is_denied_path("sub/.ENV.local"));
        assert!(is_denied_path(".env.production"));
        assert!(!is_denied_path(".env.example"));
        assert!(!is_denied_path("config/.env.sample"));
        assert!(!is_denied_path(".env.template"));

        assert!(is_denied_path("certs/server.pem"));
        assert!(is_denied_path("server.KEY"));
        assert!(is_denied_path("bundle.p12"));
        assert!(is_denied_path("bundle.pfx"));
        assert!(is_denied_path("app.keystore"));
        assert!(is_denied_path("trust.jks"));

        assert!(is_denied_path("id_rsa"));
        assert!(is_denied_path("ssh/id_rsa.pub"));
        assert!(is_denied_path("id_ed25519_work"));
        assert!(is_denied_path("id_ecdsa"));

        assert!(is_denied_path(".npmrc"));
        assert!(is_denied_path("home/.pypirc"));
        assert!(is_denied_path(".netrc"));
        assert!(is_denied_path(".git-credentials"));
        assert!(is_denied_path("credentials.json"));
        assert!(is_denied_path("gcp/credentials-prod.json"));

        assert!(is_denied_path("secrets.json"));
        assert!(is_denied_path("src/my_secret_config.toml"));
        assert!(!is_denied_path("secrets-docs/guide.md"));

        assert!(is_denied_path(".git/config"));
        assert!(is_denied_path("_work/tmp.txt"));
        assert!(is_denied_path("web/node_modules/pkg/index.js"));
        assert!(is_denied_path("core/target/debug/bin"));
        assert!(is_denied_path(".claude/settings.local.json"));
        assert!(is_denied_path("nested/.CLAUDE/Settings.Local.JSON"));

        assert!(!is_denied_path("src/a.rs"));
        assert!(!is_denied_path("Cargo.toml"));
    }

    #[test]
    fn non_git_root_returns_exact_error() {
        let dir = TempDir::new("non-git");
        fs::write(dir.path().join("hello.txt"), "hi").unwrap();

        assert_eq!(
            list_files(dir.path(), None, None, 0, 50).unwrap_err(),
            NOT_A_GIT_REPO_ERR
        );
        assert_eq!(
            read_file(dir.path(), "hello.txt", 1, 50).unwrap_err(),
            NOT_A_GIT_REPO_ERR
        );
        assert_eq!(
            search(dir.path(), "hi", false, None, 10).unwrap_err(),
            NOT_A_GIT_REPO_ERR
        );
        assert_eq!(
            git_info(dir.path(), "status", None, None, 10, 0).unwrap_err(),
            NOT_A_GIT_REPO_ERR
        );
    }

    #[test]
    fn list_excludes_env_denied_and_symlink_escapes_and_supports_paging() {
        let repo = init_sample_repo("list");
        let res = list_files(repo.path(), None, None, 0, 200).unwrap();
        let files: Vec<&str> = res["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f["path"].as_str().unwrap())
            .collect();

        assert!(files.contains(&"src/a.rs"));
        assert!(files.contains(&".env.example"));
        assert!(files.contains(&"secrets-docs/guide.md"));
        assert!(!files.contains(&".env"));
        assert!(!files.contains(&"secrets.json"));
        #[cfg(unix)]
        {
            assert!(!files.contains(&"escape_link"));
            assert!(!files.contains(&"env_link.txt"));
        }
        assert_eq!(res["total"].as_u64().unwrap() as usize, files.len());
        assert_eq!(res["truncated"], false);
        assert!(res.get("nextCursor").is_none());

        // Cursor pagination + prefix + glob
        let page1 = list_files(repo.path(), None, None, 0, 2).unwrap();
        assert_eq!(page1["files"].as_array().unwrap().len(), 2);
        assert_eq!(page1["truncated"], true);
        let next = page1["nextCursor"].as_u64().unwrap() as usize;
        assert_eq!(next, 2);

        let page2 = list_files(repo.path(), None, None, next, 200).unwrap();
        assert_eq!(
            page1["files"].as_array().unwrap().len() + page2["files"].as_array().unwrap().len(),
            files.len()
        );
        assert_eq!(page2["truncated"], false);

        let rust_only = list_files(repo.path(), Some("src/"), Some("*.rs"), 0, 50).unwrap();
        assert_eq!(rust_only["total"], 1);
        assert_eq!(rust_only["files"][0]["path"], "src/a.rs");
    }

    #[test]
    fn adaptive_context_keeps_complete_lines_and_resumable_search() {
        let repo = init_sample_repo("adaptive");
        let root = repo.path();
        let body = (0..100)
            .map(|i| format!("needle {i} {}\n", "ä".repeat(60)))
            .collect::<String>();
        fs::write(root.join("src/a.rs"), &body).unwrap();
        let first = read_file(root, "src/a.rs", 1, 0).unwrap();
        assert!(first["content"].as_str().unwrap().len() <= 1500);
        let line = first["nextStartLine"].as_u64().unwrap() as usize;
        let more = read_file(root, "src/a.rs", line, 0).unwrap();
        assert!(more["content"]
            .as_str()
            .unwrap()
            .starts_with(&format!("{line}\tneedle ")));
        assert!(more["content"].as_str().unwrap().len() > 1500);
        assert_eq!(
            read_file(root, "src/a.rs", 1, 100).unwrap()["truncated"],
            false
        );
        let mut cursor = 0;
        let mut seen = Vec::new();
        loop {
            let page = search_page(root, "needle", false, None, 0, cursor).unwrap();
            if cursor == 0 {
                assert!(page.to_string().len() <= 1500);
            }
            seen.extend(
                page["matches"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|m| m["line"].as_u64().unwrap()),
            );
            let Some(next) = page["nextCursor"].as_u64() else {
                break;
            };
            assert!(next as usize > cursor);
            cursor = next as usize;
        }
        assert_eq!(seen, (1..=100).collect::<Vec<_>>());
        fs::write(root.join("src/a.rs"), "🍎".repeat(700)).unwrap();
        let long = read_file(root, "src/a.rs", 1, 0).unwrap();
        assert_eq!(long["expand"], json!({"startLine":1,"maxLines":1}));
        assert_eq!(
            read_file(root, "src/a.rs", 1, 1).unwrap()["truncated"],
            false
        );
    }

    #[test]
    fn read_file_paging_total_lines_and_security_rejections() {
        let repo = init_sample_repo("read");

        let page1 = read_file(repo.path(), "src/a.rs", 1, 3).unwrap();
        assert_eq!(page1["path"], "src/a.rs");
        assert_eq!(page1["startLine"], 1);
        assert_eq!(page1["endLine"], 3);
        assert_eq!(page1["totalLines"], 7);
        assert_eq!(page1["truncated"], true);
        assert_eq!(page1["nextStartLine"], 4);
        assert_eq!(page1["sha256"].as_str().unwrap().len(), 64);
        assert_eq!(
            page1["content"].as_str().unwrap(),
            "1\tpub fn alpha() -> i32 {\n2\t    42\n3\t}"
        );

        let page2 = read_file(repo.path(), "src/a.rs", 4, 100).unwrap();
        assert_eq!(page2["startLine"], 4);
        assert_eq!(page2["endLine"], 7);
        assert_eq!(page2["totalLines"], 7);
        assert_eq!(page2["truncated"], false);
        assert!(page2.get("nextStartLine").is_none());

        // Traversal, absolute, drive letter, denied, gitignored, binary, symlink escape
        assert!(read_file(repo.path(), "../etc/passwd", 1, 10).is_err());
        assert!(read_file(repo.path(), "src/../../etc/passwd", 1, 10).is_err());
        assert!(read_file(repo.path(), "/etc/passwd", 1, 10).is_err());
        assert!(read_file(repo.path(), "C:\\Windows\\win.ini", 1, 10).is_err());
        assert!(read_file(repo.path(), ".env", 1, 10).is_err());
        assert!(read_file(repo.path(), "secrets.json", 1, 10).is_err());
        assert!(read_file(repo.path(), "bin.dat", 1, 10).is_err());
        #[cfg(unix)]
        {
            assert!(read_file(repo.path(), "escape_link", 1, 10).is_err());
            assert!(read_file(repo.path(), "env_link.txt", 1, 10).is_err());
        }
    }

    #[test]
    fn read_file_redacts_secrets_and_rejects_oversized_files() {
        let repo = init_sample_repo("read-redact");
        fs::write(
            repo.path().join("src/note.txt"),
            "contact alice@example.com with sk-proj-abcdefghijklmnop1234\n",
        )
        .unwrap();
        let res = read_file(repo.path(), "src/note.txt", 1, 10).unwrap();
        let content = res["content"].as_str().unwrap();
        assert!(!content.contains("alice@example.com"));
        assert!(!content.contains("sk-proj-"));
        assert!(content.contains("[redacted]"));

        // > 2 MiB file refused
        let big = vec![b'a'; (2 * 1024 * 1024) + 10];
        fs::write(repo.path().join("big.txt"), big).unwrap();
        assert!(read_file(repo.path(), "big.txt", 1, 10).is_err());
    }

    #[test]
    fn search_substring_regex_and_glob() {
        let repo = init_sample_repo("search");

        // Case-insensitive substring
        let sub = search(repo.path(), "HELLO WORLD", false, None, 50).unwrap();
        assert_eq!(sub["truncated"], false);
        assert!(sub["filesScanned"].as_u64().unwrap() >= 1);
        let matches = sub["matches"].as_array().unwrap();
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0]["path"], "src/a.rs");
        assert_eq!(matches[0]["line"], 6);

        // Regex + glob
        let re = search(
            repo.path(),
            r"fn\s+(alpha|beta)",
            true,
            Some("src/**/*.rs"),
            50,
        )
        .unwrap();
        assert_eq!(re["matches"].as_array().unwrap().len(), 2);

        // Non-matching glob excludes src/a.rs
        let miss = search(repo.path(), "alpha", false, Some("*.md"), 50).unwrap();
        assert_eq!(miss["matches"].as_array().unwrap().len(), 0);

        // Denied/gitignored files are never searched
        let denied = search(repo.path(), "super-secret", false, None, 50).unwrap();
        assert_eq!(denied["matches"].as_array().unwrap().len(), 0);

        // Regex length limit
        let huge_re = "a".repeat(201);
        assert!(search(repo.path(), &huge_re, true, None, 10).is_err());
    }

    #[test]
    fn git_info_modes_diff_filtering_remotes_and_rev_injection() {
        let repo = init_sample_repo("git");
        git(
            repo.path(),
            &[
                "remote",
                "add",
                "origin",
                "https://alice:s3cr3t@github.com/org/demo.git",
            ],
        );

        // Modify both a normal file and a denied file
        fs::write(
            repo.path().join("src/a.rs"),
            "pub fn alpha() -> i32 {\n    99\n}\n",
        )
        .unwrap();
        fs::write(
            repo.path().join("secrets.json"),
            "{\"token\":\"changed-secret-value\"}\n",
        )
        .unwrap();

        let status = git_info(repo.path(), "status", None, None, 50, 0).unwrap();
        assert_eq!(status["mode"], "status");
        assert_eq!(status["branch"], "main");
        assert_eq!(status["head"].as_str().unwrap().len(), 40);
        assert_eq!(
            status["remotes"],
            json!([{ "name": "origin", "url": "https://github.com/org/demo.git" }])
        );
        assert!(status["output"].as_str().unwrap().contains("src/a.rs"));

        let log = git_info(repo.path(), "log", None, None, 10, 0).unwrap();
        assert_eq!(log["mode"], "log");
        assert!(log["output"].as_str().unwrap().contains("initial commit"));

        let show = git_info(repo.path(), "show", Some("HEAD"), None, 10, 0).unwrap();
        assert_eq!(show["mode"], "show");
        let show_out = show["output"].as_str().unwrap();
        assert!(show_out.contains("src/a.rs"));
        assert!(!show_out.contains("super-secret"));
        // Author email must be redacted
        assert!(!show_out.contains("dev@example.com"));

        let diff = git_info(repo.path(), "diff", None, None, 10, 0).unwrap();
        let diff_out = diff["output"].as_str().unwrap();
        assert!(diff_out.contains("99"));
        assert!(!diff_out.contains("changed-secret-value"));
        assert!(!diff_out.contains("diff --git a/secrets.json"));

        let branches = git_info(repo.path(), "branches", None, None, 10, 0).unwrap();
        assert!(branches["output"].as_str().unwrap().contains("main"));

        // Injection & security rejections
        assert!(git_info(repo.path(), "log", Some("--output=/tmp/x"), None, 10, 0).is_err());
        assert!(git_info(repo.path(), "diff", Some("-p"), None, 10, 0).is_err());
        assert!(git_info(repo.path(), "show", Some("HEAD;id"), None, 10, 0).is_err());
        assert!(git_info(repo.path(), "diff", None, Some("secrets.json"), 10, 0).is_err());
        assert!(git_info(repo.path(), "diff", None, Some("../etc/passwd"), 10, 0).is_err());
        assert!(git_info(repo.path(), "push", None, None, 10, 0).is_err());
    }

    #[test]
    fn glob_matcher_handles_stars_double_stars_and_question() {
        assert!(glob_match("*.rs", "a.rs"));
        assert!(glob_match("*.rs", "src/a.rs"));
        assert!(!glob_match("*.rs", "src/a.ts"));

        assert!(glob_match("src/*.rs", "src/a.rs"));
        assert!(!glob_match("src/*.rs", "src/sub/a.rs"));

        assert!(glob_match("src/**/*.ts", "src/a.ts"));
        assert!(glob_match("src/**/*.ts", "src/x/y/a.ts"));
        assert!(!glob_match("src/**/*.ts", "other/a.ts"));

        assert!(glob_match("src/?.rs", "src/a.rs"));
        assert!(!glob_match("src/?.rs", "src/ab.rs"));
    }

    #[test]
    fn pagination_splits_on_utf8_char_boundaries() {
        let text = "äöü".repeat(20);
        let (p1, next1, trunc1) = paginate_utf8(&text, 0, 10);
        assert!(trunc1);
        assert!(p1.len() <= 10);
        let next1 = next1.unwrap();
        let (p2, _, _) = paginate_utf8(&text, next1, 1000);
        assert_eq!(format!("{p1}{p2}"), text);
    }

    #[test]
    fn strip_credentials_handles_https_and_ssh() {
        assert_eq!(
            strip_url_credentials("https://user:pass@github.com/org/repo.git"),
            "https://github.com/org/repo.git"
        );
        assert_eq!(
            strip_url_credentials("https://ghp_secret@github.com/org/repo.git"),
            "https://github.com/org/repo.git"
        );
        assert_eq!(
            strip_url_credentials("git@github.com:org/repo.git"),
            "github.com:org/repo.git"
        );
        assert_eq!(
            strip_url_credentials("https://github.com/org/repo.git"),
            "https://github.com/org/repo.git"
        );
    }
}
