//! Durable, atomic `ChatStore` backed by JSON snapshots + incremental summary cache (CORE-01 Tier 2).
//!
//! Shared between the VS Code extension host, `clankerd`'s Tokio remote gateway, and the GPUI
//! desktop client. Writes go through temp-file + `sync_all` + atomic `rename` with mode `0600` on
//! Unix so crashes or power loss never leave truncated chat snapshots.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use clanker_protocol::{ChatSummaryRecord, ChatsListParams, ChatsListResult};
use serde::Deserialize;
use serde_json::Value;

use crate::cost::parse_iso_timestamp_ms;
use crate::search::is_chat_snapshot_file;

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Validates a chat ID so it can never escape `session_dir` via path separators or `..`.
pub fn is_valid_chat_id(id: &str) -> bool {
    let trimmed = id.trim();
    id == trimmed
        && !trimmed.is_empty()
        && trimmed.len() <= 128
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && !trimmed.contains("..")
        && !trimmed.starts_with('.')
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// Atomically writes `bytes` to `target` (temp sibling + `sync_all` + `rename`, `0600` on Unix).
pub fn write_atomic(target: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(".clanker-tmp-{}-{seq}.json", std::process::id()));

    let write_res = (|| -> io::Result<()> {
        #[cfg(unix)]
        let mut file = {
            use std::os::unix::fs::OpenOptionsExt;
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&tmp)?
        };
        #[cfg(not(unix))]
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;

        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, target)?;
        Ok(())
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    write_res
}

pub fn write_json_atomic(target: &Path, value: &Value) -> io::Result<()> {
    write_json_atomic_ref(target, value)
}

/// Serializes `value` directly to JSON bytes and writes atomically without cloning into a `Value`.
pub fn write_json_atomic_ref<T: serde::Serialize + ?Sized>(
    target: &Path,
    value: &T,
) -> io::Result<()> {
    let bytes = serde_json::to_vec(value)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
    write_atomic(target, &bytes)
}

/// The file that holds `chat_id`. The editor names its files `<createdMs>_<chatId>.json`, the daemon's own are
/// `<chatId>.json`. Without either, the daemon's name is returned.
pub fn chat_file(dir: &Path, chat_id: &str) -> PathBuf {
    let direct = dir.join(format!("{chat_id}.json"));
    if direct.is_file() || !is_valid_chat_id(chat_id) {
        return direct;
    }
    let suffix = format!("_{chat_id}.json");
    fs::read_dir(dir)
        .ok()
        .and_then(|entries| {
            entries.flatten().map(|e| e.path()).find(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .and_then(|n| n.strip_suffix(&suffix))
                    .is_some_and(|created| {
                        !created.is_empty() && created.bytes().all(|b| b.is_ascii_digit())
                    })
            })
        })
        .unwrap_or(direct)
}

const SEAL_FIELD: &str = "_clankerSeal";

fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    let mut block = [0u8; 64];
    if key.len() > block.len() {
        block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let inner = Sha256::new()
        .chain_update(block.map(|b| b ^ 0x36))
        .chain_update(message)
        .finalize();
    Sha256::new()
        .chain_update(block.map(|b| b ^ 0x5c))
        .chain_update(inner)
        .finalize()
        .into()
}

/// Saves a chat the editor also reads. The editor signs its chat files with the folder's `snapshot.key` and rejects a
/// changed file without a valid signature, so a folder that has the key gets a signed file.
pub fn write_chat_document(target: &Path, chat: &Value) -> io::Result<()> {
    let key = target
        .parent()
        .and_then(|dir| fs::read(dir.join("snapshot.key")).ok())
        .filter(|key| key.len() == 32);
    let mut chat = chat.clone();
    if let Some(root) = chat.as_object_mut() {
        root.remove(SEAL_FIELD);
    }
    let mut bytes = serde_json::to_vec(&chat)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
    if let (Some(key), Some(b'}')) = (key, bytes.last()) {
        bytes.pop();
        let seal: String = hmac_sha256(&key, &bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        bytes.extend_from_slice(format!(",\"{SEAL_FIELD}\":\"{seal}\"}}").as_bytes());
    }
    write_atomic(target, &bytes)
}

fn file_stamp(meta: &fs::Metadata) -> String {
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{}:{mtime_ms}", meta.len())
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn preview_text(s: &str, max_chars: usize) -> String {
    let trimmed = s.trim();
    let mut out = String::with_capacity(max_chars.min(trimmed.len()));
    let mut prev_ws = false;
    let mut count = 0usize;
    for ch in trimmed.chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                out.push(' ');
                prev_ws = true;
                count += 1;
            }
        } else {
            prev_ws = false;
            out.push(ch);
            count += 1;
        }
        if count >= max_chars {
            out.push('…');
            break;
        }
    }
    out
}

/// Lightweight typed projection of a chat snapshot file for `DaemonChatStore::list`,
/// skipping multi-MB tool outputs, diffs, thoughts, and attachments during JSON parsing.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChatSummaryFile {
    id: Option<String>,
    title: Option<String>,
    project_id: Option<String>,
    worktree: Option<Value>,
    agent: Option<String>,
    model_id: Option<String>,
    created_at: Option<String>,
    updated_at: Option<String>,
    messages: Option<Vec<ChatSummaryMsg>>,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    pinned: bool,
}

#[derive(Deserialize)]
struct ChatSummaryMsg {
    role: Option<String>,
    text: Option<String>,
}

fn summarize_chat_file(chat: ChatSummaryFile, fallback_mtime_ms: i64) -> Option<ChatSummaryRecord> {
    let id = chat.id?.trim().to_owned();
    if !is_valid_chat_id(&id) {
        return None;
    }
    let title = chat.title.as_deref().unwrap_or("").trim().to_owned();
    let project_id = chat
        .project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let worktree = chat
        .worktree
        .as_ref()
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let updated_ms = chat
        .updated_at
        .as_deref()
        .and_then(parse_iso_timestamp_ms)
        .or_else(|| chat.created_at.as_deref().and_then(parse_iso_timestamp_ms))
        .unwrap_or(fallback_mtime_ms);
    let message_count = chat.messages.as_ref().map_or(0, Vec::len);
    let preview = chat
        .messages
        .as_deref()
        .and_then(|arr| {
            arr.iter().rev().find_map(|m| {
                let role = m.role.as_deref()?;
                if role != "user" && role != "assistant" {
                    return None;
                }
                let text = m.text.as_deref()?;
                if text.trim().is_empty() {
                    return None;
                }
                Some(preview_text(text, 120))
            })
        })
        .unwrap_or_default();

    Some(ChatSummaryRecord {
        id,
        title,
        project_id,
        worktree,
        agent: chat.agent,
        model_id: chat.model_id,
        created_at: chat.created_at,
        updated_at: chat.updated_at,
        updated_ms,
        message_count,
        preview,
        archived: chat.archived,
        pinned: chat.pinned,
    })
}

/// Extracts a lightweight `ChatSummaryRecord` from a full chat JSON document.
pub fn summarize_chat_json(chat: &Value, fallback_mtime_ms: i64) -> Option<ChatSummaryRecord> {
    let id = chat.get("id").and_then(Value::as_str)?.trim().to_owned();
    if !is_valid_chat_id(&id) {
        return None;
    }
    let title = chat
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let project_id = chat
        .get("projectId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let worktree = chat
        .get("worktree")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let agent = chat
        .get("agent")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let model_id = chat
        .get("modelId")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let created_at = chat
        .get("createdAt")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);
    let updated_at = chat
        .get("updatedAt")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned);

    let updated_ms = updated_at
        .as_deref()
        .and_then(parse_iso_timestamp_ms)
        .or_else(|| created_at.as_deref().and_then(parse_iso_timestamp_ms))
        .unwrap_or(fallback_mtime_ms);

    let messages = chat.get("messages").and_then(Value::as_array);
    let message_count = messages.map_or(0, Vec::len);
    let preview = messages
        .and_then(|arr| {
            arr.iter().rev().find_map(|m| {
                let role = m.get("role").and_then(Value::as_str)?;
                if role != "user" && role != "assistant" {
                    return None;
                }
                let text = m.get("text").and_then(Value::as_str)?;
                if text.trim().is_empty() {
                    return None;
                }
                Some(preview_text(text, 120))
            })
        })
        .unwrap_or_default();

    let archived = chat
        .get("archived")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let pinned = chat.get("pinned").and_then(Value::as_bool).unwrap_or(false);

    Some(ChatSummaryRecord {
        id,
        title,
        project_id,
        worktree,
        agent,
        model_id,
        created_at,
        updated_at,
        updated_ms,
        message_count,
        preview,
        archived,
        pinned,
    })
}

#[derive(Debug, Clone)]
struct CachedSummary {
    stamp: String,
    summary: ChatSummaryRecord,
}

/// Incremental in-memory summary index owned by `clankerd`, backed by durable atomic JSON files.
#[derive(Debug, Default)]
pub struct DaemonChatStore {
    cache: HashMap<PathBuf, CachedSummary>,
}

impl DaemonChatStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn list(&mut self, params: &ChatsListParams) -> ChatsListResult {
        let dir = Path::new(&params.session_dir);
        if !dir.is_absolute() || !dir.is_dir() {
            return ChatsListResult::default();
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return ChatsListResult::default();
        };

        let mut present = HashSet::new();
        let mut quarantined = 0usize;
        for entry in entries.flatten() {
            let path = entry.path();
            if !is_chat_snapshot_file(&path) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let stamp = file_stamp(&meta);
            present.insert(path.clone());
            if self.cache.get(&path).is_some_and(|c| c.stamp == stamp) {
                continue;
            }
            let Ok(raw) = fs::read(&path) else {
                continue;
            };
            match serde_json::from_slice::<ChatSummaryFile>(&raw) {
                Ok(parsed) => {
                    let fallback_ms = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_millis() as i64)
                        .unwrap_or(0);
                    if let Some(summary) = summarize_chat_file(parsed, fallback_ms) {
                        self.cache.insert(path, CachedSummary { stamp, summary });
                    }
                }
                Err(err) if err.is_syntax() || err.is_eof() => {
                    // Quarantine corrupt chat JSON so one truncated snapshot never breaks list().
                    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("chat");
                    let dest = dir.join(format!("{stem}.corrupt.{}.json", now_ms()));
                    if fs::rename(&path, &dest).is_ok() {
                        present.remove(&path);
                        self.cache.remove(&path);
                        quarantined += 1;
                    }
                }
                Err(_) => {
                    // Valid JSON whose top-level shape doesn't match a chat object; fall back cleanly.
                    if let Ok(val) = serde_json::from_slice::<Value>(&raw) {
                        let fallback_ms = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                            .map(|d| d.as_millis() as i64)
                            .unwrap_or(0);
                        if let Some(summary) = summarize_chat_json(&val, fallback_ms) {
                            self.cache.insert(path, CachedSummary { stamp, summary });
                        }
                    }
                }
            }
        }

        self.cache
            .retain(|p, _| p.parent() != Some(dir) || present.contains(p));

        let excluded: HashSet<&str> = params
            .exclude_project_ids
            .iter()
            .map(String::as_str)
            .collect();

        let mut chats: Vec<ChatSummaryRecord> = self
            .cache
            .iter()
            .filter(|(p, c)| {
                if p.parent() != Some(dir) {
                    return false;
                }
                if let Some(want_proj) = params.project_id.as_deref() {
                    if c.summary.project_id.as_deref() != Some(want_proj) {
                        return false;
                    }
                }
                if let Some(pid) = c.summary.project_id.as_deref() {
                    if excluded.contains(pid) {
                        return false;
                    }
                }
                true
            })
            .map(|(_, c)| c.summary.clone())
            .collect();

        chats.sort_by(|a, b| {
            b.pinned
                .cmp(&a.pinned)
                .then_with(|| b.updated_ms.cmp(&a.updated_ms))
                .then_with(|| a.id.cmp(&b.id))
        });

        if let Some(limit) = params.limit {
            chats.truncate(limit);
        }

        ChatsListResult { chats, quarantined }
    }

    pub fn load(&self, session_dir: &str, chat_id: &str) -> io::Result<Option<Value>> {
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
        // The extension names snapshots `<createdMs>_<chatId>.json`; `save` here writes `<chatId>.json`. Accept both.
        let direct = dir.join(format!("{chat_id}.json"));
        let path = if direct.is_file() {
            direct
        } else {
            self.cache
                .iter()
                .find(|(p, c)| p.parent() == Some(dir) && c.summary.id == chat_id)
                .map(|(p, _)| p.clone())
                .unwrap_or_else(|| chat_file(dir, chat_id))
        };
        let raw = match fs::read(&path) {
            Ok(r) => r,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(err) => return Err(err),
        };
        let val: Value = serde_json::from_slice(&raw)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
        Ok(Some(val))
    }

    pub fn save(&mut self, session_dir: &str, chat: &Value) -> io::Result<ChatSummaryRecord> {
        let dir = Path::new(session_dir);
        if !dir.is_absolute() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "session_dir must be absolute",
            ));
        }
        let summary = summarize_chat_json(chat, now_ms()).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "chat JSON must contain a valid `id`",
            )
        })?;
        let path = dir.join(format!("{}.json", summary.id));
        write_json_atomic(&path, chat)?;
        if let Ok(meta) = fs::metadata(&path) {
            self.cache.insert(
                path,
                CachedSummary {
                    stamp: file_stamp(&meta),
                    summary: summary.clone(),
                },
            );
        }
        Ok(summary)
    }

    pub fn delete(&mut self, session_dir: &str, chat_id: &str) -> io::Result<bool> {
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
        let path = dir.join(format!("{chat_id}.json"));
        self.cache.remove(&path);
        match fs::remove_file(&path) {
            Ok(()) => Ok(true),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(err) => Err(err),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejects_traversal_chat_ids() {
        assert!(is_valid_chat_id("chat-123_abc.v1"));
        assert!(!is_valid_chat_id(""));
        assert!(!is_valid_chat_id("../etc/passwd"));
        assert!(!is_valid_chat_id("a/b"));
        assert!(!is_valid_chat_id("a\\b"));
        assert!(!is_valid_chat_id(".hidden"));
        assert!(!is_valid_chat_id(" c-alpha "));
    }

    #[test]
    fn signs_a_chat_the_editor_protects_and_finds_its_file() {
        // RFC 4231, test case 2.
        let mac: String = hmac_sha256(b"Jefe", b"what do ya want for nothing?")
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(
            mac,
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );

        let dir = std::env::temp_dir().join(format!("clanker-seal-{}", now_ms()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("1700000000000_abc.json");
        fs::write(dir.join("1700000000000_x_abc.json"), "{}").unwrap();
        fs::write(&file, "{}").unwrap();
        assert_eq!(chat_file(&dir, "abc"), file);
        assert_eq!(chat_file(&dir, "none"), dir.join("none.json"));

        let chat = serde_json::json!({ "id": "abc", "_clankerSeal": "old", "messages": [] });
        write_chat_document(&file, &chat).unwrap();
        let plain = fs::read_to_string(&file).unwrap();
        assert!(!plain.contains(SEAL_FIELD), "no key, no signature: {plain}");

        fs::write(dir.join("snapshot.key"), [7u8; 32]).unwrap();
        write_chat_document(&file, &chat).unwrap();
        let signed = fs::read_to_string(&file).unwrap();
        let body = &plain[..plain.len() - 1];
        let seal: String = hmac_sha256(&[7u8; 32], body.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(signed, format!("{body},\"_clankerSeal\":\"{seal}\"}}"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn loads_extension_snapshots_named_with_created_prefix() {
        let dir = std::env::temp_dir().join(format!(
            "clanker-chat-store-prefixed-{}-{}",
            std::process::id(),
            now_ms()
        ));
        fs::create_dir_all(&dir).unwrap();
        let dir_str = dir.to_string_lossy().into_owned();
        let chat = json!({ "id": "00000000-0000-4000-8000-00000000c1a7", "projectId": "p1", "messages": [] });
        fs::write(
            dir.join("1797000000000_00000000-0000-4000-8000-00000000c1a7.json"),
            chat.to_string(),
        )
        .unwrap();
        fs::write(
            dir.join("1797000000000_00000000-0000-4000-8000-00000000c1a7.json.bak"),
            "{}",
        )
        .unwrap();
        let mut store = DaemonChatStore::new();
        // Before and after list() has cached the summary.
        let cold = store
            .load(&dir_str, "00000000-0000-4000-8000-00000000c1a7")
            .unwrap()
            .unwrap();
        assert_eq!(cold["projectId"], "p1");
        store.list(&ChatsListParams {
            session_dir: dir_str.clone(),
            project_id: None,
            exclude_project_ids: vec![],
            limit: None,
        });
        let warm = store
            .load(&dir_str, "00000000-0000-4000-8000-00000000c1a7")
            .unwrap()
            .unwrap();
        assert_eq!(warm["projectId"], "p1");
        assert!(store.load(&dir_str, "8000-00000000c1a7").unwrap().is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_save_list_load_delete_and_quarantine() {
        let dir = std::env::temp_dir().join(format!(
            "clanker-chat-store-test-{}-{}",
            std::process::id(),
            now_ms()
        ));
        fs::create_dir_all(&dir).unwrap();
        let dir_str = dir.to_string_lossy().into_owned();

        let mut store = DaemonChatStore::new();
        let c1 = json!({
            "id": "c-alpha",
            "title": "Alpha",
            "projectId": "p1",
            "updatedAt": "2026-12-10T10:00:00Z",
            "messages": [{ "role": "user", "text": "Hello Rust store" }]
        });
        let c2 = json!({
            "id": "c-beta",
            "title": "Beta",
            "projectId": "p2",
            "pinned": true,
            "updatedAt": "2026-12-10T09:00:00Z",
            "messages": [{ "role": "assistant", "text": "Pinned response" }]
        });

        let s1 = store.save(&dir_str, &c1).unwrap();
        assert_eq!(s1.id, "c-alpha");
        assert_eq!(s1.preview, "Hello Rust store");
        store.save(&dir_str, &c2).unwrap();

        // Write a corrupt snapshot to confirm quarantine keeps list() healthy.
        fs::write(dir.join("broken.json"), "{not-valid-json").unwrap();

        let listed = store.list(&ChatsListParams {
            session_dir: dir_str.clone(),
            project_id: None,
            exclude_project_ids: vec![],
            limit: None,
        });
        assert_eq!(listed.quarantined, 1);
        assert_eq!(listed.chats.len(), 2);
        // Second list() must not re-quarantine the already-quarantined *.corrupt.*.json file.
        let listed_again = store.list(&ChatsListParams {
            session_dir: dir_str.clone(),
            project_id: None,
            exclude_project_ids: vec![],
            limit: None,
        });
        assert_eq!(listed_again.quarantined, 0);
        assert_eq!(listed_again.chats.len(), 2);
        // Pinned comes first even with earlier updatedAt
        assert_eq!(listed.chats[0].id, "c-beta");
        assert_eq!(listed.chats[1].id, "c-alpha");

        // Exclude private project p2
        let filtered = store.list(&ChatsListParams {
            session_dir: dir_str.clone(),
            project_id: None,
            exclude_project_ids: vec!["p2".into()],
            limit: None,
        });
        assert_eq!(filtered.chats.len(), 1);
        assert_eq!(filtered.chats[0].id, "c-alpha");

        // Load & delete
        let loaded = store.load(&dir_str, "c-alpha").unwrap().unwrap();
        assert_eq!(loaded["title"], "Alpha");
        assert!(store.delete(&dir_str, "c-alpha").unwrap());
        assert!(store.load(&dir_str, "c-alpha").unwrap().is_none());

        let _ = fs::remove_dir_all(&dir);
    }
}
