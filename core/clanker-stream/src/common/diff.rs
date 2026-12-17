use std::path::Path;

use serde_json::Value;

/// Maximum diff lines emitted on an edit card (matches `DIFF_LINES` in `stream-engine.js`).
pub const DIFF_LINES: usize = 300;

fn split_diff_text(text: Option<&str>) -> Vec<String> {
    let Some(s) = text else { return Vec::new() };
    if s.is_empty() {
        return Vec::new();
    }
    let normalized = s.replace("\r\n", "\n");
    let trimmed = normalized.strip_suffix('\n').unwrap_or(&normalized);
    trimmed.split('\n').map(ToOwned::to_owned).collect()
}

/// Caps a line-oriented diff at `DIFF_LINES` and suppresses no-op diffs (only context lines).
pub fn cap_diff(out: &[String]) -> String {
    if !out.iter().any(|l| !l.starts_with(' ')) {
        return String::new();
    }
    if out.len() > DIFF_LINES {
        let mut lines = out[..DIFF_LINES].to_vec();
        lines.push(format!(" … {} more lines", out.len() - DIFF_LINES));
        lines.join("\n")
    } else {
        out.join("\n")
    }
}

/// Computes a simple context+change diff between `before` and `after` matching `editDiff` in JS.
pub fn edit_diff_strings(before: Option<&str>, after: Option<&str>) -> String {
    let mut out = Vec::new();
    push_pair_diff(before, after, &mut out);
    cap_diff(&out)
}

fn push_pair_diff(before: Option<&str>, after: Option<&str>, out: &mut Vec<String>) {
    let a = split_diff_text(before);
    let b = split_diff_text(after);
    let mut head = 0usize;
    while head < a.len() && head < b.len() && a[head] == b[head] {
        head += 1;
    }
    let mut tail = 0usize;
    while tail < a.len() - head
        && tail < b.len() - head
        && a[a.len() - 1 - tail] == b[b.len() - 1 - tail]
    {
        tail += 1;
    }
    for line in &a[..head] {
        out.push(format!(" {line}"));
    }
    for line in &a[head..a.len() - tail] {
        out.push(format!("-{line}"));
    }
    for line in &b[head..b.len() - tail] {
        out.push(format!("+{line}"));
    }
    for line in &a[a.len() - tail..] {
        out.push(format!(" {line}"));
    }
}

/// Computes an edit card diff from Claude (`Edit`/`Write`/`MultiEdit`) or `agy` edit parameters.
pub fn edit_diff(input: Option<&Value>) -> String {
    let Some(obj) = input.and_then(Value::as_object) else {
        return String::new();
    };
    let mut out = Vec::new();
    if let Some(edits) = obj.get("edits").and_then(Value::as_array) {
        for edit in edits {
            let before = edit.get("old_string").and_then(Value::as_str);
            let after = edit.get("new_string").and_then(Value::as_str);
            push_pair_diff(before, after, &mut out);
        }
    } else {
        let before = ["old_string", "TargetContent", "Target"]
            .into_iter()
            .find_map(|k| obj.get(k).and_then(Value::as_str));
        let after = [
            "new_string",
            "ReplacementContent",
            "Replacement",
            "content",
            "CodeContent",
            "Content",
        ]
        .into_iter()
        .find_map(|k| obj.get(k).and_then(Value::as_str));
        push_pair_diff(before, after, &mut out);
    }
    cap_diff(&out)
}

/// Extracts unified diff body lines (`+`, `-`, ` `), excluding `--- ` / `+++ ` headers.
pub fn diff_body(text: &str) -> Vec<String> {
    text.split('\n')
        .filter(|line| {
            let starts = line.starts_with('-') || line.starts_with('+') || line.starts_with(' ');
            starts && !line.starts_with("--- ") && !line.starts_with("+++ ")
        })
        .map(ToOwned::to_owned)
        .collect()
}

/// Strips the workspace root prefix from absolute paths in tool/approval cards
/// (matches `StreamEngine#relative`).
pub fn relative_to_cwd(text: &str, cwd: &str) -> String {
    if text.is_empty() || cwd.is_empty() {
        return text.to_owned();
    }
    let trimmed = cwd.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return text.to_owned();
    }
    let sep = if cwd.contains('\\') && !cwd.contains('/') {
        '\\'
    } else if cwd.contains('/') && !cwd.contains('\\') {
        '/'
    } else {
        std::path::MAIN_SEPARATOR
    };
    let root = format!("{trimmed}{sep}");
    let lower_root = root.to_lowercase();
    let step1 = text.replace(&root, "");
    if lower_root != root {
        step1.replace(&lower_root, "")
    } else {
        step1
    }
}

/// Extracts a basename cleanly across both POSIX `/` and Windows `\` path separators.
pub fn basename_any(path: &str) -> &str {
    path.rsplit(['/', '\\'])
        .next()
        .filter(|s| !s.is_empty())
        .or_else(|| Path::new(path).file_name().and_then(|s| s.to_str()))
        .unwrap_or(path)
}
