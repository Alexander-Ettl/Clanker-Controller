//! Durable, atomic `projects.json` registry reader/writer & normalizer (CORE-01).
//!
//! Mirrors `extensions/chat/lib/projects.js` so the VS Code extension host, `clankerd`,
//! and standalone desktop clients share one atomic, schema-normalized project registry
//! with backup mirroring and corrupt-file quarantine/fallback.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use clanker_protocol::{ProjectsListResult, ProjectsSaveResult};
use serde_json::{Map, Value};

use crate::chat_store::write_atomic;

const MAX_PROJECT_ID_LEN: usize = 128;
const MAX_PROJECT_NAME_LEN: usize = 120;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn backup_path(file: &Path) -> PathBuf {
    let mut os = file.as_os_str().to_os_string();
    os.push(".bak");
    PathBuf::from(os)
}

fn is_windows_drive_path(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
}

/// Lexically normalizes a project folder path without requiring the target to exist on disk.
/// Preserves Unix root `/` and Windows drive roots (`C:\`), resolves `.` and `..` segments,
/// collapses duplicate separators, and strips trailing separators on non-root paths.
pub fn normalize_project_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    if is_windows_drive_path(trimmed) {
        let drive = trimmed.as_bytes()[0].to_ascii_uppercase() as char;
        let rest = &trimmed[2..];
        let mut parts: Vec<&str> = Vec::new();
        for seg in rest.split(['\\', '/']) {
            if seg.is_empty() || seg == "." {
                continue;
            }
            if seg == ".." {
                parts.pop();
            } else {
                parts.push(seg);
            }
        }
        if parts.is_empty() {
            return Some(format!("{drive}:\\"));
        }
        return Some(format!("{drive}:\\{}", parts.join("\\")));
    }

    if trimmed.starts_with('/') {
        let mut parts: Vec<&str> = Vec::new();
        for seg in trimmed.split('/') {
            if seg.is_empty() || seg == "." {
                continue;
            }
            if seg == ".." {
                parts.pop();
            } else {
                parts.push(seg);
            }
        }
        if parts.is_empty() {
            return Some("/".into());
        }
        return Some(format!("/{}", parts.join("/")));
    }

    let mut out = PathBuf::new();
    let mut has_root = false;
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => {
                has_root = true;
                out.push(comp.as_os_str());
            }
            Component::CurDir => {}
            Component::ParentDir => {
                let can_pop = out
                    .components()
                    .next_back()
                    .is_some_and(|c| matches!(c, Component::Normal(_)));
                if can_pop {
                    out.pop();
                } else if !has_root {
                    out.push("..");
                }
            }
            Component::Normal(part) => out.push(part),
        }
    }

    let mut rendered = out.to_string_lossy().into_owned();
    if rendered.is_empty() {
        return None;
    }
    while rendered.len() > 1 && (rendered.ends_with('/') || rendered.ends_with('\\')) {
        rendered.pop();
    }
    Some(rendered)
}

fn path_basename(path: &str) -> Option<&str> {
    let trimmed = path.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return None;
    }
    trimmed
        .rsplit(['/', '\\'])
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.ends_with(':'))
}

fn path_dedup_key(path: &str) -> String {
    if cfg!(windows) || is_windows_drive_path(path) {
        path.to_ascii_lowercase()
    } else {
        path.to_owned()
    }
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

fn extract_sort_order(obj: &Map<String, Value>) -> Option<f64> {
    obj.get("sortOrder")
        .or_else(|| obj.get("order"))
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
}

/// Normalizes a single project registry entry while preserving unknown extension metadata fields.
pub fn normalize_project_entry(value: &Value) -> Option<Value> {
    let raw_obj = value.as_object()?;
    let id = raw_obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= MAX_PROJECT_ID_LEN)?
        .to_owned();

    let mut obj = raw_obj.clone();
    obj.insert("id".into(), Value::String(id));

    let normalized_root = match raw_obj.get("root") {
        Some(Value::String(s)) => normalize_project_path(s),
        _ => None,
    };
    obj.insert(
        "root".into(),
        normalized_root
            .as_ref()
            .map_or(Value::Null, |r| Value::String(r.clone())),
    );

    let raw_name = raw_obj
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let name = raw_name
        .or_else(|| normalized_root.as_deref().and_then(path_basename))
        .unwrap_or("Planning");
    obj.insert(
        "name".into(),
        Value::String(truncate_chars(name, MAX_PROJECT_NAME_LEN)),
    );

    if let Some(icon_val) = raw_obj.get("icon") {
        match icon_val.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            Some(icon) => {
                obj.insert("icon".into(), Value::String(icon.to_owned()));
            }
            None => {
                obj.remove("icon");
            }
        }
    }

    if let Some(folders_val) = raw_obj.get("folders") {
        if let Some(arr) = folders_val.as_array() {
            let mut seen = HashSet::new();
            let mut folders = Vec::new();
            for item in arr {
                if let Some(norm) = item.as_str().and_then(normalize_project_path) {
                    if seen.insert(path_dedup_key(&norm)) {
                        folders.push(Value::String(norm));
                    }
                }
            }
            obj.insert("folders".into(), Value::Array(folders));
        } else {
            obj.remove("folders");
        }
    }

    let explicit_private = raw_obj.get("private").and_then(Value::as_bool);
    let legacy_private = raw_obj.get("isPrivate").and_then(Value::as_bool);
    match (explicit_private, legacy_private) {
        (Some(p), Some(l)) => {
            obj.insert("private".into(), Value::Bool(p || l));
            obj.remove("isPrivate");
        }
        (Some(p), None) => {
            obj.insert("private".into(), Value::Bool(p));
        }
        (None, Some(l)) => {
            obj.insert("private".into(), Value::Bool(l));
            obj.remove("isPrivate");
        }
        (None, None) => {
            if raw_obj.contains_key("private") {
                obj.remove("private");
            }
        }
    }

    if let Some(order) = extract_sort_order(raw_obj) {
        let num = if order.fract() == 0.0 && order >= i64::MIN as f64 && order <= i64::MAX as f64 {
            Some(serde_json::Number::from(order as i64))
        } else {
            serde_json::Number::from_f64(order)
        };
        if let Some(num) = num {
            obj.insert("sortOrder".into(), Value::Number(num));
        }
    } else if raw_obj.contains_key("sortOrder") {
        obj.remove("sortOrder");
    }

    Some(Value::Object(obj))
}

/// Normalizes a slice of project entries, deduplicates by `id`, and applies stable `sortOrder`.
pub fn normalize_projects(items: &[Value]) -> Vec<Value> {
    let mut seen_ids = HashSet::new();
    let mut normalized: Vec<(usize, Option<f64>, Value)> = Vec::with_capacity(items.len());
    for (idx, item) in items.iter().enumerate() {
        let Some(entry) = normalize_project_entry(item) else {
            continue;
        };
        let Some(id) = entry.get("id").and_then(Value::as_str) else {
            continue;
        };
        if !seen_ids.insert(id.to_owned()) {
            continue;
        }
        let sort_order = entry.as_object().and_then(extract_sort_order);
        normalized.push((idx, sort_order, entry));
    }

    let has_any_order = normalized.iter().any(|(_, order, _)| order.is_some());
    if has_any_order {
        normalized.sort_by(
            |(idx_a, ord_a, _), (idx_b, ord_b, _)| match (ord_a, ord_b) {
                (Some(a), Some(b)) => a.total_cmp(b).then_with(|| idx_a.cmp(idx_b)),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => idx_a.cmp(idx_b),
            },
        );
    }

    normalized.into_iter().map(|(_, _, v)| v).collect()
}

fn parse_projects_document(raw: &str) -> Result<Vec<Value>, String> {
    let parsed: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let list = match parsed {
        Value::Array(arr) => arr,
        Value::Object(mut map) => {
            if let Some(Value::Array(arr)) = map.remove("projects") {
                arr
            } else if let Some(Value::Array(arr)) = map.remove("items") {
                arr
            } else {
                return Err("projects document must be a JSON array".into());
            }
        }
        _ => return Err("projects document must be a JSON array".into()),
    };
    Ok(normalize_projects(&list))
}

fn quarantine_corrupt_file(file: &Path) -> bool {
    let parent = file.parent().unwrap_or_else(|| Path::new("."));
    let stem = file
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("projects");
    let dest = parent.join(format!("{stem}.corrupt.{}.json", now_ms()));
    fs::rename(file, &dest).is_ok()
}

fn read_backup_projects(file: &Path) -> Option<Vec<Value>> {
    let bak = backup_path(file);
    let raw = fs::read_to_string(&bak).ok()?;
    parse_projects_document(&raw).ok()
}

fn serialize_projects(projects: &[Value]) -> io::Result<Vec<u8>> {
    let mut bytes = serde_json::to_vec_pretty(&Value::Array(projects.to_vec()))
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
    bytes.push(b'\n');
    Ok(bytes)
}

/// Reads and normalizes `projects.json`. If the primary file is corrupt, quarantines it to
/// `projects.corrupt.<ts>.json` and falls back to `projects.json.bak` (restoring the primary
/// file atomically when a valid backup exists) or an empty list.
pub fn load_projects(file: &Path) -> io::Result<ProjectsListResult> {
    if !file.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "projects file path must be absolute",
        ));
    }

    match fs::read_to_string(file) {
        Ok(raw) => match parse_projects_document(&raw) {
            Ok(projects) => Ok(ProjectsListResult {
                projects,
                quarantined: 0,
                recovered_from_backup: false,
            }),
            Err(_) => {
                let quarantined = usize::from(quarantine_corrupt_file(file));
                if let Some(recovered) = read_backup_projects(file) {
                    if let Ok(bytes) = serialize_projects(&recovered) {
                        let _ = write_atomic(file, &bytes);
                    }
                    return Ok(ProjectsListResult {
                        projects: recovered,
                        quarantined,
                        recovered_from_backup: true,
                    });
                }
                Ok(ProjectsListResult {
                    projects: Vec::new(),
                    quarantined,
                    recovered_from_backup: false,
                })
            }
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            if let Some(recovered) = read_backup_projects(file) {
                if let Ok(bytes) = serialize_projects(&recovered) {
                    let _ = write_atomic(file, &bytes);
                }
                return Ok(ProjectsListResult {
                    projects: recovered,
                    quarantined: 0,
                    recovered_from_backup: true,
                });
            }
            Ok(ProjectsListResult {
                projects: Vec::new(),
                quarantined: 0,
                recovered_from_backup: false,
            })
        }
        Err(err) => Err(err),
    }
}

/// Normalizes and atomically persists `projects.json` (creating a `.bak` backup of any valid
/// existing primary file before replacing via temp-file + `sync_all` + `rename`).
pub fn save_projects(file: &Path, projects: &[Value]) -> io::Result<ProjectsSaveResult> {
    if !file.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "projects file path must be absolute",
        ));
    }

    let normalized = normalize_projects(projects);
    let bytes = serialize_projects(&normalized)?;

    if let Ok(existing_raw) = fs::read_to_string(file) {
        if parse_projects_document(&existing_raw).is_ok() {
            let _ = fs::copy(file, backup_path(file));
        }
    }

    write_atomic(file, &bytes)?;
    let count = normalized.len();
    Ok(ProjectsSaveResult {
        saved: true,
        projects: normalized,
        count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_unix_and_windows_paths() {
        assert_eq!(
            normalize_project_path(" /home/user/dev/./app/../Clanker/ "),
            Some("/home/user/dev/Clanker".into())
        );
        assert_eq!(normalize_project_path("/"), Some("/".into()));
        assert_eq!(
            normalize_project_path(r" c:\Users\user\dev\..\repo\ "),
            Some(r"C:\Users\user\repo".into())
        );
        assert_eq!(normalize_project_path(r"d:/"), Some(r"D:\".into()));
        assert_eq!(normalize_project_path("   "), None);
    }

    #[test]
    fn normalizes_entries_dedups_sorts_and_preserves_metadata() {
        let input = vec![
            json!({
                "id": "p-b",
                "name": "  Beta Project  ",
                "root": "/tmp/beta///",
                "folders": ["/tmp/beta/sub/../a/", "/tmp/beta/a", "  "],
                "isPrivate": true,
                "sortOrder": 20,
                "customTag": "keep-me"
            }),
            json!({
                "id": "p-a",
                "name": "",
                "root": "/tmp/alpha/",
                "icon": "  favicon.svg ",
                "sortOrder": 5
            }),
            // Duplicate id must be dropped
            json!({
                "id": "p-a",
                "name": "Duplicate Alpha",
                "root": "/tmp/dup"
            }),
            // Missing id must be dropped
            json!({
                "name": "Nameless",
                "root": "/tmp/no-id"
            }),
            // Unordered item comes after ordered items
            json!({
                "id": "p-c",
                "name": "",
                "root": null,
                "icon": "   "
            }),
        ];

        let out = normalize_projects(&input);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0]["id"], "p-a");
        assert_eq!(out[0]["name"], "alpha");
        assert_eq!(out[0]["root"], "/tmp/alpha");
        assert_eq!(out[0]["icon"], "favicon.svg");
        assert_eq!(out[0]["sortOrder"], 5);

        assert_eq!(out[1]["id"], "p-b");
        assert_eq!(out[1]["name"], "Beta Project");
        assert_eq!(out[1]["root"], "/tmp/beta");
        assert_eq!(out[1]["folders"], json!(["/tmp/beta/a"]));
        assert_eq!(out[1]["private"], true);
        assert!(out[1].get("isPrivate").is_none());
        assert_eq!(out[1]["customTag"], "keep-me");

        assert_eq!(out[2]["id"], "p-c");
        assert_eq!(out[2]["name"], "Planning");
        assert!(out[2]["root"].is_null());
        assert!(out[2].get("icon").is_none());
    }

    #[test]
    fn atomic_save_load_quarantine_and_backup_recovery() {
        let dir = std::env::temp_dir().join(format!(
            "clanker-projects-test-{}-{}",
            std::process::id(),
            now_ms()
        ));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("projects.json");

        // Missing file returns empty cleanly
        let empty = load_projects(&file).unwrap();
        assert!(empty.projects.is_empty());
        assert_eq!(empty.quarantined, 0);
        assert!(!empty.recovered_from_backup);

        // First save writes file atomically
        let saved1 = save_projects(
            &file,
            &[json!({
                "id": "p-1",
                "name": "Alpha",
                "root": "/work/alpha/",
                "private": true,
                "sortOrder": 1
            })],
        )
        .unwrap();
        assert!(saved1.saved);
        assert_eq!(saved1.count, 1);
        assert_eq!(saved1.projects[0]["root"], "/work/alpha");

        // Second save creates .bak of first valid snapshot
        let saved2 = save_projects(
            &file,
            &[
                json!({ "id": "p-2", "name": "Beta", "root": "/work/beta/", "sortOrder": 2 }),
                json!({ "id": "p-1", "name": "Alpha", "root": "/work/alpha/", "private": true, "sortOrder": 1 }),
            ],
        )
        .unwrap();
        assert_eq!(saved2.count, 2);
        assert_eq!(saved2.projects[0]["id"], "p-1");
        assert_eq!(saved2.projects[1]["id"], "p-2");
        assert!(backup_path(&file).exists());

        // Corrupt primary file -> quarantined and recovered from .bak!
        fs::write(&file, "{corrupt-truncated").unwrap();
        let recovered = load_projects(&file).unwrap();
        assert_eq!(recovered.quarantined, 1);
        assert!(recovered.recovered_from_backup);
        assert_eq!(recovered.projects.len(), 1);
        assert_eq!(recovered.projects[0]["id"], "p-1");

        // Verify a quarantine file exists and primary was healed
        let corrupt_files: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("projects.corrupt.")
            })
            .collect();
        assert_eq!(corrupt_files.len(), 1);
        let reloaded = load_projects(&file).unwrap();
        assert_eq!(reloaded.quarantined, 0);
        assert!(!reloaded.recovered_from_backup);
        assert_eq!(reloaded.projects.len(), 1);

        // Corrupt primary with NO backup -> quarantined and returns empty fallback
        fs::remove_file(backup_path(&file)).unwrap();
        fs::write(&file, "not json at all").unwrap();
        let empty_fallback = load_projects(&file).unwrap();
        assert_eq!(empty_fallback.quarantined, 1);
        assert!(!empty_fallback.recovered_from_backup);
        assert!(empty_fallback.projects.is_empty());

        // Relative paths are rejected
        assert!(load_projects(Path::new("relative/projects.json")).is_err());
        assert!(save_projects(Path::new("relative/projects.json"), &[]).is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
