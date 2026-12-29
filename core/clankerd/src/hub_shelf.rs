//! The chats that all computers of one person share.
//!
//! Every chat is a list of messages that only grows: one file, one line for each message, numbered as they arrive. A
//! computer adds what it said and asks for what came after the last number it saw (`shelf_sync`). The same message sent
//! twice is there once, and a corrected one is a new line. Nothing here reads, merges or clears up messages; only
//! deleting a chat takes its words away.
//!
//! `sum` is a check over all messages of a chat. Whenever a computer's differs, for whatever reason (a damaged line, a
//! hub restored from a copy), it asks for the whole list and both sides fill their gaps.
//!
//! Performance: each chat keeps an in-memory byte-offset index `(n, offset, len)` plus lightweight metadata (`turn`,
//! `title`, `created`, `project`, latest preview) and a hub-global monotonic revision (`rev`) + startup `epoch`.
//! - `list` with `{ since, epoch }` returns ~70 bytes when unchanged, or only the chats modified since `since`.
//! - `get` / `tail` / `peek` seek straight to the needed byte range instead of re-reading from line 1.
//! - `addMany` / `getMany` batch many chats into a single RPC, and optional raw-deflate `z` shrinks wire payloads.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::thread;
use std::time::Duration;

use clanker_core::chat_store::{is_valid_chat_id, write_atomic};
use clanker_protocol::RpcError;
use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::agent_bridge_events::{b64_decode, b64_encode};
use crate::hub::lock;
use crate::hub_home::HubHome;
use crate::workspace_sync::{WorkspacePut, WorkspaceStore, MAX_WORKSPACE_WAIT_MS};

pub const METHOD_HUB_SHELF: &str = "clanker/hub.shelf";
pub const ERR_SHELF: &str = "SHELF";
/// How much one question or answer may carry; a frame holds several times that.
pub const BATCH: usize = 4 * 1024 * 1024;
/// Capabilities advertised in `welcome.hub.shelfCaps` for negotiated fast paths.
pub const SHELF_CAPS: &[&str] = &[
    "delta",
    "peek",
    "tail",
    "batch",
    "z",
    "settings",
    "settingsWait",
    "wip",
    "usage",
    "vault",
    "steps",
    "live",
    "workspace",
];
/// Maximum server-side wait for long-poll settings push (`op: "settings"` with `waitMs`).
const MAX_SETTINGS_WAIT_MS: u64 = 25_000;
/// Maximum server-side wait for ephemeral live-turn long-poll (`op: "livePoll"`).
const MAX_LIVE_WAIT_MS: u64 = 25_000;
/// Active live turns expire if the publisher stops heartbeating for 60s.
const LIVE_TTL_MS: u64 = 60_000;
/// Finished live turns stay briefly in RAM so viewers wake immediately and trigger permanent sync.
const LIVE_DONE_TTL_MS: u64 = 15_000;
const MAX_LIVE_CHATS: usize = 64;
const MAX_LIVE_STEPS: usize = 64;
const MAX_LIVE_TEXT_BYTES: usize = 64 * 1024;
const MAX_LIVE_USER_BYTES: usize = 4 * 1024;
const MAX_LIVE_STEP_BYTES: usize = 32 * 1024;
/// Maximum raw Git bundle size accepted for ephemeral WIP handoff snapshots (6 MiB raw, ~8 MiB base64).
pub const MAX_WIP_BUNDLE: usize = 6 * 1024 * 1024;
const WIP_MAX_AGE: Duration = Duration::from_secs(14 * 24 * 60 * 60);
const MAX_WIP_FILES: usize = 32;
/// Maximum JSON size for one computer's aggregated usage-history snapshot (512 KiB).
pub const MAX_USAGE_SNAPSHOT_BYTES: usize = 512 * 1024;
const MAX_USAGE_MACHINES: usize = 32;
/// Maximum ciphertext length for the zero-knowledge E2EE API key vault (512 KiB).
pub const MAX_VAULT_BYTES: usize = 512 * 1024;
const MAX_KEY: usize = 200;
const MAX_SETTING_KEY: usize = 128;
const MAX_SETTING_BYTES: usize = 64 * 1024;
const MAX_STATE_BYTES: usize = 256 * 1024;
const MAX_VOICE_DICT_BYTES: usize = 2 * 1024 * 1024;
const MAX_SETTINGS_COUNT: usize = 256;

/// Settings that belong to one machine (hardware, OS paths, sync topology, or local security boundaries) never sync via the hub.
const NON_SYNCABLE_SETTINGS: &[&str] = &[
    "aiChatPanel.syncChatsThrough",
    "aiChatPanel.syncSettings",
    "aiChatPanel.syncCategories",
    "aiChatPanel.syncUsageHistory",
    "aiChatPanel.voiceMicDevice",
    "aiChatPanel.acpAgents",
    "aiChatPanel.permissionMode",
    "aiChatPanel.verifyCommand",
    "aiChatPanel.allowedVscodeCommands",
    "aiChatPanel.policyHookEnabled",
    "aiChatPanel.policyHookCommand",
];

/// Portable Clanker state blobs synced alongside settings over the same delta revision channel.
/// Strictly user-owned preferences and portable metadata — never provider logins, tokens, API keys, or private projects.
const SYNCABLE_STATE_KEYS: &[&str] = &[
    "clankerState.projects",
    "clankerState.projectFolders",
    "clankerState.pinnedProjectIds",
    "clankerState.chatFolders",
    "clankerState.pinnedChatIds",
    "clankerState.voiceDictionary",
    "clankerState.routingConfig",
    "clankerState.favoriteModels",
    "clankerState.favoriteModelSettings",
    "clankerState.modelPrompts",
    "clankerState.skillPrefs",
    "clankerState.skillPinMeta",
    "clankerState.composerLayout",
    "clankerState.queueHeight",
    "clankerState.scheduleMode",
    "clankerState.contacts",
    "clankerState.knowledge",
    "clankerState.antigravityProjects",
];

pub fn is_syncable_setting_key(key: &str) -> bool {
    if SYNCABLE_STATE_KEYS.contains(&key) {
        return true;
    }
    key.starts_with("aiChatPanel.")
        && key.len() > "aiChatPanel.".len()
        && key.len() <= MAX_SETTING_KEY
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        && !NON_SYNCABLE_SETTINGS.contains(&key)
}

fn max_bytes_for_setting_key(key: &str) -> usize {
    match key {
        "clankerState.voiceDictionary" => MAX_VOICE_DICT_BYTES,
        k if k.starts_with("clankerState.") => MAX_STATE_BYTES,
        _ => MAX_SETTING_BYTES,
    }
}
/// Only compress payloads above this threshold (deflate + base64 hurts tiny payloads).
const COMPRESS_MIN: usize = 1024;
/// Guard against zip bombs on incoming compressed batches (4x BATCH = 16 MiB).
const MAX_DECOMPRESS: usize = 16 * 1024 * 1024;
/// A copy of a file with damaged lines, for whoever wants to look.
const DAMAGED: &str = "damaged";
const DAMAGED_FOR: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const PREVIEW_CHARS: usize = 180;

const KEY_TITLE: &str = "title";
const KEY_CREATED: &str = "created";
const KEY_PROJECT: &str = "project";

/// What a message is called and a hash of what it says.
pub type Known = BTreeMap<String, String>;

fn is_zero_u64(v: &u64) -> bool {
    *v == 0
}

fn is_zero_usize(v: &usize) -> bool {
    *v == 0
}

fn hex16(digest: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(32);
    for &b in &digest[..16] {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

struct ShaWriter(Sha256);

impl Write for ShaWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.update(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Zero-allocation SHA-256 (16-byte hex) of canonical JSON serialization of `body`.
pub fn hash_of(body: &Value) -> String {
    let mut w = ShaWriter(Sha256::new());
    let _ = serde_json::to_writer(&mut w, body);
    hex16(&w.0.finalize())
}

pub fn short_hash(bytes: &[u8]) -> String {
    hex16(&Sha256::digest(bytes))
}

pub fn sum_of(known: &Known) -> String {
    let mut hasher = Sha256::new();
    for (key, hash) in known {
        hasher.update(key.as_bytes());
        hasher.update(b"\n");
        hasher.update(hash.as_bytes());
        hasher.update(b"\n");
    }
    hex16(&hasher.finalize())
}

/// Compresses JSON bytes with deflate (level 5) + base64 if smaller than the raw JSON.
pub fn compress_json(raw: &[u8]) -> Option<String> {
    if raw.len() < COMPRESS_MIN {
        return None;
    }
    let mut enc = DeflateEncoder::new(Vec::with_capacity(raw.len() / 4), Compression::new(5));
    enc.write_all(raw).ok()?;
    let zipped = enc.finish().ok()?;
    let encoded = b64_encode(&zipped);
    (encoded.len() + 16 < raw.len()).then_some(encoded)
}

/// Decompresses a `compress_json` payload with an upper bound to guard against bombs.
pub fn decompress_json(encoded: &str) -> Result<Vec<u8>, RpcError> {
    let zipped = b64_decode(encoded).ok_or_else(|| wrong("invalid compressed payload"))?;
    let mut dec = DeflateDecoder::new(zipped.as_slice()).take((MAX_DECOMPRESS + 1) as u64);
    let mut out = Vec::new();
    dec.read_to_end(&mut out).map_err(failed)?;
    if out.len() > MAX_DECOMPRESS {
        return Err(wrong("compressed payload too large"));
    }
    Ok(out)
}

fn encode_entries_field(entries: &[Entry], z: bool) -> Result<(&'static str, Value), RpcError> {
    if z && !entries.is_empty() {
        let raw = serde_json::to_vec(entries).map_err(failed)?;
        if let Some(packed) = compress_json(&raw) {
            return Ok(("entriesZ", Value::String(packed)));
        }
    }
    Ok(("entries", serde_json::to_value(entries).map_err(failed)?))
}

/// One message, or something else that is known of a chat, such as its title. The newest line with a key counts.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Entry {
    #[serde(skip_serializing_if = "is_zero_u64")]
    pub n: u64,
    pub key: String,
    /// Where it belongs: the time of the prompt that it is or answers, never before an earlier one.
    #[serde(skip_serializing_if = "is_zero_u64")]
    pub turn: u64,
    pub body: Value,
    /// The computer it was said on and what else the others may want to know. Not part of what it says.
    #[serde(skip_serializing_if = "Value::is_null")]
    pub from: Value,
    /// Everything before this line was deleted.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub gone: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub role: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub at: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub device: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub text: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub interrupted: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: String,
    pub n: u64,
    pub sum: String,
    #[serde(default)]
    pub gone: bool,
    /// Latest message turn timestamp (ms), for newest-first ordering without reading chat files.
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub turn: u64,
    /// Approximate file size on the hub, so clients can decide tail-first vs full fetch.
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub bytes: u64,
    /// Number of live keys on the hub.
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub count: usize,
    /// Latest chat title (omitted when empty/absent).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Optional latest spoken message snippet (only included when requested with `preview: true`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<Preview>,
}

#[derive(Default)]
struct Chat {
    n: u64,
    rev: u64,
    gone: bool,
    known: Known,
    sum: String,
    /// `(entry.n, byte_offset, line_byte_len)` for every entry line currently in `{id}.jsonl`.
    offsets: Vec<(u64, u64, usize)>,
    bytes: u64,
    turn: u64,
    title: Option<Entry>,
    created: Option<Entry>,
    project: Option<Entry>,
    preview: Option<Preview>,
}

fn short_preview(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= PREVIEW_CHARS {
        return trimmed.to_owned();
    }
    let mut out: String = trimmed.chars().take(PREVIEW_CHARS).collect();
    out.push('…');
    out
}

fn is_spoken_key(key: &str) -> bool {
    key.starts_with(['u', 'a']) && key[1..].starts_with(['|', '~'])
}

/// Compact tool/thought steps accompanying a spoken assistant entry (`s|<assistantKey>`).
pub fn is_steps_key(key: &str) -> bool {
    key.strip_prefix("s|").is_some_and(is_spoken_key)
}

impl Chat {
    fn hear(&mut self, entry: &Entry, offset: u64, len: usize) {
        self.n = self.n.max(entry.n);
        self.gone = entry.gone;
        self.offsets.push((entry.n, offset, len));
        self.bytes = offset + len as u64;
        if entry.gone {
            self.known.clear();
            self.turn = 0;
            self.title = None;
            self.created = None;
            self.project = None;
            self.preview = None;
        } else {
            self.known.insert(entry.key.clone(), hash_of(&entry.body));
            if entry.turn > self.turn {
                self.turn = entry.turn;
            }
            match entry.key.as_str() {
                KEY_TITLE => self.title = Some(entry.clone()),
                KEY_CREATED => self.created = Some(entry.clone()),
                KEY_PROJECT => self.project = Some(entry.clone()),
                key if is_spoken_key(key) => {
                    let role = entry.body["role"].as_str().unwrap_or_default().to_owned();
                    let at = entry.body["at"].as_str().unwrap_or_default().to_owned();
                    let text = entry.body["text"]
                        .as_str()
                        .map(short_preview)
                        .unwrap_or_default();
                    let device = entry.from["device"].as_str().unwrap_or_default().to_owned();
                    let interrupted = entry.body["interrupted"] == true;
                    if !role.is_empty() {
                        self.preview = Some(Preview {
                            role,
                            at,
                            device,
                            text,
                            interrupted,
                        });
                    }
                }
                _ => {}
            }
        }
    }

    fn meta_entries(&self) -> Vec<Entry> {
        let mut out = Vec::with_capacity(3);
        for entry in [&self.created, &self.project, &self.title]
            .into_iter()
            .flatten()
        {
            out.push(entry.clone());
        }
        out
    }

    fn card(&self, id: &str, with_preview: bool) -> Card {
        let title = self
            .title
            .as_ref()
            .and_then(|e| e.body["title"].as_str())
            .filter(|t| !t.is_empty())
            .map(str::to_owned);
        Card {
            id: id.to_owned(),
            n: self.n,
            sum: self.sum.clone(),
            gone: self.gone,
            turn: self.turn,
            bytes: self.bytes,
            count: self.known.len(),
            title,
            preview: if with_preview {
                self.preview.clone()
            } else {
                None
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettingUpdate {
    pub value: Value,
    pub at: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub seed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettingEntry {
    pub value: Value,
    pub at: u64,
    pub rev: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub device: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub computer: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct SettingsStore {
    rev: u64,
    keys: BTreeMap<String, SettingEntry>,
}

struct ShelfState {
    epoch: String,
    rev: u64,
    chats: HashMap<String, Chat>,
    settings: SettingsStore,
}

impl ShelfState {
    fn active_count(&self) -> usize {
        self.chats.values().filter(|c| !c.gone).count()
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AddItem {
    id: String,
    #[serde(default)]
    entries: Vec<Entry>,
    #[serde(default)]
    more: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GetItem {
    id: String,
    #[serde(default)]
    after: u64,
    #[serde(default)]
    tail: Option<usize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WipMeta {
    pub commit: String,
    pub base: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(default)]
    pub device: String,
    #[serde(default)]
    pub computer: String,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub skipped: Vec<Value>,
    #[serde(default)]
    pub bytes: u64,
    #[serde(default)]
    pub at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct VaultEnvelope {
    pub rev: u64,
    pub kdf: String,
    pub salt: String,
    pub iv: String,
    pub tag: String,
    pub ciphertext: String,
    #[serde(default)]
    pub key_count: u32,
    #[serde(default)]
    pub updated_at: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub device: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub computer: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LiveThoughtDelta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idx: Option<usize>,
    #[serde(default)]
    pub offset: usize,
    #[serde(default)]
    pub append: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub truncated: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interrupted: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LiveStepOp {
    pub idx: usize,
    pub step: Value,
    /// When true, shallow-merges object fields into the existing step at `idx` instead of replacing it.
    #[serde(default)]
    pub patch: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LiveChatState {
    pub id: String,
    pub turn_id: String,
    pub computer: String,
    pub device: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_label: Option<String>,
    pub started_at: u64,
    pub updated_at: u64,
    pub rev: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_text: Option<String>,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub steps: Vec<Value>,
    #[serde(default)]
    pub done: bool,
}

impl LiveChatState {
    fn summary(&self) -> Value {
        let mut phase = if self.done { "done" } else { "thinking" };
        let mut tool_name: Option<&str> = None;
        if !self.done {
            if let Some(last) = self.steps.last() {
                let kind = last["t"].as_str().unwrap_or("");
                let step_done = last["dn"].as_bool().unwrap_or(true);
                if kind == "tl" && !step_done {
                    phase = "tool";
                    tool_name = last["s"]
                        .as_str()
                        .or_else(|| last["ti"].as_str())
                        .or_else(|| last["n"].as_str());
                } else if kind == "th" && !step_done {
                    phase = "thinking";
                } else if !self.text.is_empty() {
                    phase = "writing";
                }
            } else if !self.text.is_empty() {
                phase = "writing";
            }
        }
        json!({
            "id": self.id,
            "turnId": self.turn_id,
            "device": self.device,
            "agent": self.agent,
            "modelLabel": self.model_label,
            "startedAt": self.started_at,
            "updatedAt": self.updated_at,
            "rev": self.rev,
            "phase": phase,
            "toolName": tool_name,
            "steps": self.steps.len(),
            "done": self.done,
        })
    }
}

#[derive(Default)]
struct LiveStore {
    epoch: String,
    rev: u64,
    chats: HashMap<String, LiveChatState>,
}

impl LiveStore {
    fn ensure_epoch(&mut self) {
        if self.epoch.is_empty() {
            self.epoch = crate::auth::Token::generate()
                .map(|t| t.expose()[..12].to_owned())
                .unwrap_or_else(|_| format!("{:x}", crate::state::now_unix_ms()));
            self.rev = 1;
        }
    }

    fn prune(&mut self, now: u64) -> bool {
        let before = self.chats.len();
        self.chats.retain(|_, entry| {
            let ttl = if entry.done {
                LIVE_DONE_TTL_MS
            } else {
                LIVE_TTL_MS
            };
            now.saturating_sub(entry.updated_at) <= ttl
        });
        let removed = self.chats.len() != before;
        if removed {
            self.rev += 1;
        }
        removed
    }
}

fn cap_utf8_bytes(s: &mut String, max_bytes: usize) {
    if s.len() <= max_bytes {
        return;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s.truncate(end);
}

fn cap_thought_inline(s: &mut String, max_chars: usize) {
    let count = s.chars().count();
    if count <= max_chars {
        return;
    }
    let head_n = (max_chars * 3) / 4;
    let tail_n = max_chars.saturating_sub(head_n + 5);
    let head: String = s.chars().take(head_n).collect();
    let tail: String = s.chars().skip(count.saturating_sub(tail_n)).collect();
    *s = format!("{}\n\n…\n\n{}", head.trim_end(), tail.trim_start());
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
enum Ask {
    List {
        #[serde(default)]
        since: Option<u64>,
        #[serde(default)]
        epoch: Option<String>,
        #[serde(default)]
        preview: bool,
    },
    /// The messages after number `after`, as many as fit into one answer.
    Get {
        id: String,
        after: u64,
        #[serde(default)]
        z: bool,
    },
    /// Latest `last` messages plus chat metadata, for instant rendering without downloading full history.
    Tail {
        id: String,
        #[serde(default)]
        last: Option<usize>,
        #[serde(default)]
        before: Option<u64>,
        #[serde(default)]
        z: bool,
    },
    /// Single-chat 1-RTT check & delta/tail fetch.
    Peek {
        id: String,
        #[serde(default)]
        after: u64,
        #[serde(default)]
        sum: Option<String>,
        #[serde(default)]
        tail: Option<usize>,
        #[serde(default)]
        z: bool,
    },
    Add {
        id: String,
        #[serde(default)]
        entries: Vec<Entry>,
        #[serde(default, rename = "entriesZ")]
        entries_z: Option<String>,
        /// These only make sense with what is here already. If it was deleted meanwhile, they are not taken.
        #[serde(default)]
        more: bool,
    },
    /// Batched add across multiple chats in one RPC.
    AddMany {
        #[serde(default)]
        items: Vec<AddItem>,
        #[serde(default, rename = "itemsZ")]
        items_z: Option<String>,
    },
    /// Batched get/tail across multiple chats in one RPC.
    GetMany {
        #[serde(default)]
        items: Vec<GetItem>,
        #[serde(default)]
        z: bool,
    },
    /// `n`: the last number the person who deletes has seen. If the chat went on since, it stays.
    Delete { id: String, n: u64 },
    /// Per-key delta settings sync across all computers sharing this hub.
    Settings {
        #[serde(default)]
        since: Option<u64>,
        #[serde(default)]
        epoch: Option<String>,
        #[serde(default)]
        computer: String,
        #[serde(default)]
        device: String,
        #[serde(default)]
        changes: BTreeMap<String, SettingUpdate>,
        #[serde(default)]
        z: bool,
        #[serde(default, rename = "waitMs")]
        wait_ms: u64,
    },
    /// Store the latest secret-filtered WIP Git bundle for a chat so another computer can seamlessly continue.
    PutWip {
        id: String,
        base: String,
        commit: String,
        #[serde(default)]
        branch: Option<String>,
        #[serde(default)]
        device: String,
        #[serde(default)]
        computer: String,
        #[serde(default)]
        files: Vec<String>,
        #[serde(default)]
        skipped: Vec<Value>,
        bundle: String,
        #[serde(default)]
        at: u64,
    },
    /// Fetch the stored WIP Git bundle and metadata for a chat.
    GetWip { id: String },
    /// Remove any stored WIP bundle for a chat (for example once the repo is clean).
    ClearWip { id: String },
    /// Publish this computer's aggregated usage-history snapshot and return all machines' snapshots.
    SyncUsage {
        #[serde(default)]
        computer: String,
        #[serde(default)]
        device: String,
        #[serde(default)]
        platform: String,
        #[serde(default)]
        hash: String,
        #[serde(default)]
        updated_at: u64,
        #[serde(default)]
        payload: Option<Value>,
    },
    /// Zero-knowledge E2EE API key vault stored as opaque AES-256-GCM ciphertext with optimistic concurrency.
    Vault {
        #[serde(default)]
        since: Option<u64>,
        #[serde(default)]
        epoch: Option<String>,
        #[serde(default)]
        computer: String,
        #[serde(default)]
        device: String,
        #[serde(default, rename = "baseRev")]
        base_rev: Option<u64>,
        #[serde(default)]
        put: Option<VaultEnvelope>,
    },
    /// Ephemeral RAM-only incremental live turn push (thoughts, tool cards, viewed-image thumbs, streaming text).
    LivePut {
        id: String,
        #[serde(default, rename = "turnId")]
        turn_id: String,
        #[serde(default)]
        computer: String,
        #[serde(default)]
        device: String,
        #[serde(default)]
        agent: Option<String>,
        #[serde(default, rename = "modelLabel")]
        model_label: Option<String>,
        #[serde(default, rename = "startedAt")]
        started_at: u64,
        #[serde(default, rename = "userText")]
        user_text: Option<String>,
        #[serde(default)]
        reset: bool,
        #[serde(default, rename = "textAppend")]
        text_append: Option<String>,
        #[serde(default, rename = "thoughtAppend")]
        thought_append: Option<LiveThoughtDelta>,
        #[serde(default)]
        steps: Vec<LiveStepOp>,
        #[serde(default)]
        done: bool,
        #[serde(default)]
        clear: bool,
    },
    /// Ephemeral RAM-only long-poll for live activity on other machines.
    LivePoll {
        #[serde(default)]
        since: Option<u64>,
        #[serde(default)]
        epoch: Option<String>,
        #[serde(default)]
        computer: String,
        #[serde(default, rename = "chatId")]
        chat_id: Option<String>,
        #[serde(default, rename = "chatRev")]
        chat_rev: Option<u64>,
        #[serde(default)]
        z: bool,
        #[serde(default, rename = "waitMs")]
        wait_ms: u64,
    },
    /// Real-time workspace state push: prompt queues, drafts, scheduled prompts, and live presence.
    WorkspacePut(WorkspacePut),
    /// Real-time workspace long-poll: returns compact deltas for queues, drafts, scheduler, and presence.
    WorkspacePoll {
        #[serde(default)]
        since: Option<u64>,
        #[serde(default, rename = "presenceSince")]
        presence_since: Option<u64>,
        #[serde(default)]
        epoch: Option<String>,
        #[serde(default)]
        computer: String,
        #[serde(default)]
        z: bool,
        #[serde(default, rename = "waitMs")]
        wait_ms: u64,
    },
}

pub struct HubShelf {
    dir: PathBuf,
    settings_file: PathBuf,
    vault_file: PathBuf,
    workspace_file: PathBuf,
    wip_dir: PathBuf,
    usage_dir: PathBuf,
    state: Mutex<Option<ShelfState>>,
    settings_changed: Condvar,
    live: Mutex<LiveStore>,
    live_changed: Condvar,
    workspace: Mutex<Option<WorkspaceStore>>,
    workspace_changed: Condvar,
}

fn wrong(text: &str) -> RpcError {
    RpcError::new(ERR_SHELF, text)
}

fn failed(e: impl std::fmt::Display) -> RpcError {
    wrong(&e.to_string())
}

/// The editor's own ids have no dot. Windows can't name a file like a device.
pub fn is_chat_id(id: &str) -> bool {
    let device = |name: &str| {
        ["con", "prn", "aux", "nul"].contains(&name)
            || name.len() == 4 && (name.starts_with("com") || name.starts_with("lpt"))
    };
    is_valid_chat_id(id) && !id.contains('.') && !device(&id.to_ascii_lowercase())
}

type IndexedEntries = (Vec<(Entry, u64, usize)>, bool);

/// Reads all valid entries of a file along with each line's `(byte_offset, byte_len)` and whether every line parsed.
fn read_indexed(file: &Path) -> io::Result<IndexedEntries> {
    let raw = match fs::read(file) {
        Ok(raw) => raw,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok((Vec::new(), true)),
        Err(e) => return Err(e),
    };
    let mut whole = raw.is_empty() || raw.ends_with(b"\n");
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos < raw.len() {
        let end = raw[pos..]
            .iter()
            .position(|&b| b == b'\n')
            .map_or(raw.len(), |rel| pos + rel + 1);
        let line = &raw[pos..end];
        let trimmed = line.strip_suffix(b"\n").unwrap_or(line);
        if !trimmed.is_empty() {
            match serde_json::from_slice::<Entry>(trimmed) {
                Ok(entry) => out.push((entry, pos as u64, line.len())),
                Err(_) => whole = false,
            }
        }
        pos = end;
    }
    Ok((out, whole))
}

/// Seeks straight to `start_offset` and reads `byte_len` bytes, parsing each JSONL entry.
fn read_slice(file: &Path, start_offset: u64, byte_len: usize) -> io::Result<Vec<Entry>> {
    if byte_len == 0 {
        return Ok(Vec::new());
    }
    let mut f = fs::File::open(file)?;
    f.seek(SeekFrom::Start(start_offset))?;
    let mut buf = vec![0u8; byte_len];
    let mut filled = 0;
    while filled < byte_len {
        let n = f.read(&mut buf[filled..])?;
        if n == 0 {
            break;
        }
        filled += n;
    }
    buf.truncate(filled);
    let mut entries = Vec::new();
    for line in buf.split(|&b| b == b'\n').filter(|l| !l.is_empty()) {
        if let Ok(entry) = serde_json::from_slice::<Entry>(line) {
            entries.push(entry);
        }
    }
    Ok(entries)
}

/// Otherwise the next entry would become part of a broken one.
fn ends_a_line(file: &Path) -> bool {
    let mut last = *b"\n";
    let read = fs::File::open(file).and_then(|mut file| {
        file.seek(SeekFrom::End(-1))?;
        file.read_exact(&mut last)
    });
    read.is_err() || &last == b"\n"
}

fn lines_with_lens(entries: &[Entry]) -> Result<(Vec<u8>, Vec<usize>), RpcError> {
    let mut out = Vec::new();
    let mut lens = Vec::with_capacity(entries.len());
    for entry in entries {
        let start = out.len();
        serde_json::to_writer(&mut out, entry).map_err(failed)?;
        out.push(b'\n');
        lens.push(out.len() - start);
    }
    Ok((out, lens))
}

fn validate_entries(entries: &[Entry]) -> Result<(), RpcError> {
    if entries
        .iter()
        .any(|e| e.key.is_empty() || e.key.len() > MAX_KEY || !e.body.is_object())
    {
        return Err(wrong("invalid message"));
    }
    Ok(())
}

impl HubShelf {
    pub fn new(home: &HubHome) -> Self {
        Self {
            dir: home.shelf().join("chats"),
            settings_file: home.shelf().join("settings.json"),
            vault_file: home.shelf().join("vault.json"),
            workspace_file: home.shelf().join("workspace.json"),
            wip_dir: home.shelf().join("wip"),
            usage_dir: home.shelf().join("usage"),
            state: Mutex::new(None),
            settings_changed: Condvar::new(),
            live: Mutex::new(LiveStore::default()),
            live_changed: Condvar::new(),
            workspace: Mutex::new(None),
            workspace_changed: Condvar::new(),
        }
    }

    fn with_workspace<T>(&self, f: impl FnOnce(&mut WorkspaceStore) -> T) -> T {
        let mut guard = lock(&self.workspace);
        if guard.is_none() {
            *guard = Some(WorkspaceStore::load(&self.workspace_file));
        }
        f(guard.as_mut().unwrap())
    }

    pub fn workspace_put(&self, put: WorkspacePut) -> Result<Value, RpcError> {
        let now = crate::state::now_unix_ms();
        let (rev, presence_rev, epoch, durable_changed, presence_changed) =
            self.with_workspace(|store| {
                let (durable_changed, presence_changed) =
                    store.apply_put(put, now, &self.workspace_file)?;
                Ok::<_, RpcError>((
                    store.rev(),
                    store.presence_rev(),
                    store.epoch().to_owned(),
                    durable_changed,
                    presence_changed,
                ))
            })?;
        if durable_changed || presence_changed {
            self.workspace_changed.notify_all();
        }
        Ok(json!({
            "rev": rev,
            "presenceRev": presence_rev,
            "epoch": epoch,
            "changed": durable_changed || presence_changed,
        }))
    }

    pub fn workspace_poll(
        &self,
        since: Option<u64>,
        presence_since: Option<u64>,
        epoch: Option<String>,
        computer: &str,
        z: bool,
        wait_ms: u64,
    ) -> Result<Value, RpcError> {
        let now = crate::state::now_unix_ms();
        let mut guard = lock(&self.workspace);
        if guard.is_none() {
            *guard = Some(WorkspaceStore::load(&self.workspace_file));
        }
        {
            let store = guard.as_mut().unwrap();
            store.ensure_epoch();
            store.prune_presence(now);
        }

        let capped_wait = wait_ms.min(MAX_WORKSPACE_WAIT_MS);
        let unchanged_now = |slot: &mut Option<WorkspaceStore>| -> bool {
            let Some(store) = slot.as_ref() else {
                return false;
            };
            epoch.as_deref() == Some(store.epoch())
                && since == Some(store.rev())
                && presence_since == Some(store.presence_rev())
        };
        if capped_wait > 0 && unchanged_now(&mut guard) {
            let (resumed, _) = self
                .workspace_changed
                .wait_timeout_while(guard, Duration::from_millis(capped_wait), unchanged_now)
                .unwrap_or_else(|e| e.into_inner());
            guard = resumed;
            if let Some(store) = guard.as_mut() {
                store.prune_presence(crate::state::now_unix_ms());
            }
        }
        guard.as_ref().unwrap().build_poll_response(
            since,
            presence_since,
            epoch.as_deref(),
            computer,
            z,
        )
    }

    pub fn workspace_web_snapshot(&self, active_chat: Option<&str>, self_computer: &str) -> Value {
        let now = crate::state::now_unix_ms();
        self.with_workspace(|store| {
            store.prune_presence(now);
            store.web_snapshot(active_chat, self_computer)
        })
    }

    pub fn workspace_revs(&self) -> (u64, u64) {
        self.with_workspace(|store| (store.rev(), store.presence_rev()))
    }

    pub fn wait_workspace_change(
        &self,
        since_rev: u64,
        since_presence_rev: u64,
        limit: Duration,
    ) -> (u64, u64) {
        let mut guard = lock(&self.workspace);
        if guard.is_none() {
            *guard = Some(WorkspaceStore::load(&self.workspace_file));
        }
        let unchanged = |slot: &mut Option<WorkspaceStore>| -> bool {
            let Some(store) = slot.as_ref() else {
                return false;
            };
            store.rev() == since_rev && store.presence_rev() == since_presence_rev
        };
        if unchanged(&mut guard) {
            let (resumed, _) = self
                .workspace_changed
                .wait_timeout_while(guard, limit, unchanged)
                .unwrap_or_else(|e| e.into_inner());
            guard = resumed;
        }
        let store = guard.as_mut().unwrap();
        store.prune_presence(crate::state::now_unix_ms());
        (store.rev(), store.presence_rev())
    }

    fn file(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.jsonl"))
    }

    fn settings_file(&self) -> &Path {
        &self.settings_file
    }

    fn load_vault(&self) -> Option<VaultEnvelope> {
        let raw = fs::read(&self.vault_file).ok()?;
        serde_json::from_slice::<VaultEnvelope>(&raw).ok()
    }

    fn wip_meta_file(&self, id: &str) -> PathBuf {
        self.wip_dir.join(format!("{id}.meta.json"))
    }

    fn wip_bundle_file(&self, id: &str) -> PathBuf {
        self.wip_dir.join(format!("{id}.bundle"))
    }

    fn usage_file(&self, computer: &str) -> PathBuf {
        self.usage_dir.join(format!("{computer}.json"))
    }

    fn remove_wip(&self, id: &str) {
        let _ = fs::remove_file(self.wip_meta_file(id));
        let _ = fs::remove_file(self.wip_bundle_file(id));
    }

    fn load_settings(&self) -> SettingsStore {
        let file = self.settings_file();
        let Ok(raw) = fs::read(file) else {
            return SettingsStore::default();
        };
        match serde_json::from_slice::<SettingsStore>(&raw) {
            Ok(mut store) => {
                store.keys.retain(|k, _| is_syncable_setting_key(k));
                store
            }
            Err(e) => {
                clanker_core::log_line!("clankerd: shared settings cannot be read: {e}");
                SettingsStore::default()
            }
        }
    }

    fn files(&self, kind: &str) -> io::Result<Vec<(String, PathBuf)>> {
        let entries = match fs::read_dir(&self.dir) {
            Ok(entries) => entries.collect::<io::Result<Vec<_>>>()?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e),
        };
        Ok(entries
            .into_iter()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                let id = name.strip_suffix(kind)?.strip_suffix('.')?;
                is_chat_id(id).then(|| (id.to_owned(), entry.path()))
            })
            .collect())
    }

    fn load_one_chat(id: String, file: PathBuf) -> Option<(String, Chat)> {
        let (indexed, whole) = match read_indexed(&file) {
            Ok(read) => read,
            Err(e) => {
                clanker_core::log_line!("clankerd: a shared chat cannot be read: {id}: {e}");
                return None;
            }
        };
        let mut chat = Chat::default();
        if !whole {
            clanker_core::log_line!("clankerd: a shared chat has a damaged line: {id}");
            let _ = fs::copy(&file, file.with_extension(DAMAGED));
            let entries: Vec<Entry> = indexed.into_iter().map(|(e, _, _)| e).collect();
            if let Ok((bytes, lens)) = lines_with_lens(&entries) {
                if let Err(e) = write_atomic(&file, &bytes) {
                    clanker_core::log_line!("clankerd: and cannot be repaired: {e}");
                }
                let mut off = 0u64;
                for (entry, len) in entries.iter().zip(lens) {
                    chat.hear(entry, off, len);
                    off += len as u64;
                }
            }
        } else {
            for (entry, off, len) in &indexed {
                chat.hear(entry, *off, *len);
            }
        }
        chat.sum = sum_of(&chat.known);
        chat.rev = 1;
        Some((id, chat))
    }

    /// Reads all chats once (in parallel when there are many); after that this is the only one who writes.
    fn with<T>(
        &self,
        work: impl FnOnce(&mut ShelfState) -> Result<T, RpcError>,
    ) -> Result<T, RpcError> {
        let mut guard = lock(&self.state);
        if guard.is_none() {
            let file_list = self.files("jsonl").map_err(failed)?;
            let mut chats = HashMap::with_capacity(file_list.len());
            if file_list.len() > 4 {
                let workers = thread::available_parallelism()
                    .map_or(2, usize::from)
                    .clamp(2, 6);
                let chunk_size = file_list.len().div_ceil(workers);
                let results: Vec<Vec<(String, Chat)>> = thread::scope(|scope| {
                    let handles: Vec<_> = file_list
                        .chunks(chunk_size)
                        .map(|chunk| {
                            scope.spawn(move || {
                                chunk
                                    .iter()
                                    .filter_map(|(id, file)| {
                                        Self::load_one_chat(id.clone(), file.clone())
                                    })
                                    .collect::<Vec<_>>()
                            })
                        })
                        .collect();
                    handles.into_iter().filter_map(|h| h.join().ok()).collect()
                });
                for group in results {
                    for (id, chat) in group {
                        chats.insert(id, chat);
                    }
                }
            } else {
                for (id, file) in file_list {
                    if let Some((id, chat)) = Self::load_one_chat(id, file) {
                        chats.insert(id, chat);
                    }
                }
            }
            let epoch = crate::auth::Token::generate()
                .map(|t| t.expose()[..12].to_owned())
                .unwrap_or_else(|_| format!("{:x}", crate::state::now_unix_ms()));
            let settings = self.load_settings();
            *guard = Some(ShelfState {
                epoch,
                rev: 1,
                chats,
                settings,
            });
        }
        work(guard.as_mut().expect("filled above"))
    }

    /// Reads entries with `n > after` using the in-memory byte-offset index (O(delta) disk I/O).
    fn get_entries(
        &self,
        chat: &Chat,
        id: &str,
        after: u64,
        budget: usize,
    ) -> Result<(Vec<Entry>, bool, usize), RpcError> {
        if chat.n <= after || chat.offsets.is_empty() {
            return Ok((Vec::new(), false, 0));
        }
        let start_idx = chat.offsets.partition_point(|&(n, _, _)| n <= after);
        if start_idx >= chat.offsets.len() {
            return Ok((Vec::new(), false, 0));
        }
        let first_offset = chat.offsets[start_idx].1;
        let mut raw_bytes = 0usize;
        let mut more = false;
        for (count, &(_, _, len)) in chat.offsets[start_idx..].iter().enumerate() {
            if raw_bytes + len > budget && count > 0 {
                more = true;
                break;
            }
            raw_bytes += len;
        }
        let entries = read_slice(&self.file(id), first_offset, raw_bytes).map_err(failed)?;
        Ok((entries, more, raw_bytes))
    }

    /// Reads the newest `last` entries (before `before`, bounded by `budget`) plus cached chat metadata.
    fn tail_entries(
        &self,
        chat: &Chat,
        id: &str,
        last: usize,
        before: Option<u64>,
        budget: usize,
    ) -> Result<(Vec<Entry>, bool, u64, usize), RpcError> {
        let want = last.clamp(1, 200);
        let end_idx = match before {
            Some(bound) => chat.offsets.partition_point(|&(n, _, _)| n < bound),
            None => chat.offsets.len(),
        };
        if end_idx == 0 {
            let meta = if before.is_none() {
                chat.meta_entries()
            } else {
                Vec::new()
            };
            return Ok((meta, false, 0, 0));
        }
        // Walk backwards from `end_idx` taking up to `want` entries that fit within `budget`.
        let mut start_idx = end_idx;
        let mut raw_bytes = 0usize;
        let mut taken = 0usize;
        while start_idx > 0 && taken < want {
            let (_, _, len) = chat.offsets[start_idx - 1];
            if raw_bytes + len > budget && taken > 0 {
                break;
            }
            start_idx -= 1;
            raw_bytes += len;
            taken += 1;
        }
        let first_offset = chat.offsets[start_idx].1;
        let oldest_n = chat.offsets[start_idx].0;
        let has_older = start_idx > 0;
        let tail = read_slice(&self.file(id), first_offset, raw_bytes).map_err(failed)?;
        let mut entries = Vec::with_capacity(tail.len() + 3);
        if before.is_none() {
            for meta in chat.meta_entries() {
                if !tail.iter().any(|e| e.key == meta.key) {
                    entries.push(meta);
                }
            }
        }
        entries.extend(tail);
        Ok((entries, has_older, oldest_n, raw_bytes))
    }

    /// `room`: whether the hub may take more. Asked only when something arrives.
    pub fn handle(
        &self,
        params: Value,
        room: impl Fn() -> Result<(), RpcError>,
    ) -> Result<Value, RpcError> {
        let ask = serde_json::from_value::<Ask>(params).map_err(failed)?;
        match &ask {
            Ask::Get { id, .. }
            | Ask::Tail { id, .. }
            | Ask::Peek { id, .. }
            | Ask::Add { id, .. }
            | Ask::Delete { id, .. }
            | Ask::PutWip { id, .. }
            | Ask::GetWip { id }
            | Ask::ClearWip { id }
            | Ask::LivePut { id, .. }
                if !is_chat_id(id) =>
            {
                return Err(wrong("invalid chat id"));
            }
            _ => {}
        }
        match ask {
            Ask::List {
                since,
                epoch,
                preview,
            } => self.with(|state| {
                let total = state.active_count();
                if epoch.as_deref() == Some(state.epoch.as_str()) {
                    if let Some(since_rev) = since {
                        if since_rev == state.rev {
                            return Ok(json!({
                                "rev": state.rev,
                                "epoch": state.epoch,
                                "unchanged": true,
                                "total": total,
                            }));
                        }
                        if since_rev < state.rev {
                            let cards: Vec<Card> = state
                                .chats
                                .iter()
                                .filter(|(_, chat)| chat.rev > since_rev)
                                .map(|(id, chat)| chat.card(id, preview))
                                .collect();
                            return Ok(json!({
                                "rev": state.rev,
                                "epoch": state.epoch,
                                "delta": true,
                                "chats": cards,
                                "total": total,
                            }));
                        }
                    }
                }
                let cards: Vec<Card> = state
                    .chats
                    .iter()
                    .map(|(id, chat)| chat.card(id, preview))
                    .collect();
                Ok(json!({
                    "rev": state.rev,
                    "epoch": state.epoch,
                    "chats": cards,
                    "total": total,
                }))
            }),
            Ask::Get { id, after, z } => self.with(|state| {
                let Some(chat) = state.chats.get(&id) else {
                    return Ok(json!({ "card": Value::Null, "entries": [], "more": false }));
                };
                let card = chat.card(&id, false);
                if card.n <= after {
                    return Ok(json!({ "card": card, "entries": [], "more": false }));
                }
                let (entries, more, _) = self.get_entries(chat, &id, after, BATCH)?;
                let (field, val) = encode_entries_field(&entries, z)?;
                Ok(json!({ "card": card, field: val, "more": more }))
            }),
            Ask::Tail {
                id,
                last,
                before,
                z,
            } => self.with(|state| {
                let Some(chat) = state.chats.get(&id) else {
                    return Ok(json!({ "card": Value::Null, "entries": [], "more": false }));
                };
                let card = chat.card(&id, false);
                if chat.gone {
                    return Ok(json!({ "card": card, "entries": [], "more": false }));
                }
                let (entries, more, oldest_n, _) =
                    self.tail_entries(chat, &id, last.unwrap_or(24), before, BATCH)?;
                let (field, val) = encode_entries_field(&entries, z)?;
                Ok(json!({
                    "card": card,
                    field: val,
                    "more": more,
                    "oldestN": oldest_n,
                }))
            }),
            Ask::Peek {
                id,
                after,
                sum,
                tail,
                z,
            } => self.with(|state| {
                let Some(chat) = state.chats.get(&id) else {
                    return Ok(json!({
                        "card": Value::Null,
                        "unchanged": false,
                        "entries": [],
                        "more": false,
                    }));
                };
                let card = chat.card(&id, false);
                if chat.gone {
                    return Ok(json!({
                        "card": card,
                        "unchanged": false,
                        "entries": [],
                        "more": false,
                    }));
                }
                if sum.as_deref() == Some(card.sum.as_str()) {
                    return Ok(json!({
                        "card": card,
                        "unchanged": true,
                        "entries": [],
                        "more": false,
                    }));
                }
                if after == 0 {
                    if let Some(last) = tail {
                        let (entries, more, oldest_n, _) =
                            self.tail_entries(chat, &id, last, None, BATCH)?;
                        let (field, val) = encode_entries_field(&entries, z)?;
                        return Ok(json!({
                            "card": card,
                            "unchanged": false,
                            field: val,
                            "more": more,
                            "tail": true,
                            "oldestN": oldest_n,
                        }));
                    }
                }
                // If `after < card.n`, send only the delta; otherwise `sum` differed so send from 0.
                let from = if after > 0 && card.n > after {
                    after
                } else {
                    0
                };
                let (entries, more, _) = self.get_entries(chat, &id, from, BATCH)?;
                let (field, val) = encode_entries_field(&entries, z)?;
                Ok(json!({
                    "card": card,
                    "unchanged": false,
                    "from": from,
                    field: val,
                    "more": more,
                }))
            }),
            Ask::Add {
                id,
                mut entries,
                entries_z,
                more,
            } => {
                room()?;
                if let Some(packed) = entries_z {
                    let raw = decompress_json(&packed)?;
                    entries = serde_json::from_slice(&raw).map_err(failed)?;
                }
                validate_entries(&entries)?;
                self.with(|state| {
                    if more && state.chats.get(&id).is_none_or(|chat| chat.gone) {
                        return Ok(json!({ "gone": true }));
                    }
                    self.add(state, &id, entries)
                })
            }
            Ask::AddMany { mut items, items_z } => {
                room()?;
                if let Some(packed) = items_z {
                    let raw = decompress_json(&packed)?;
                    items = serde_json::from_slice(&raw).map_err(failed)?;
                }
                for item in &items {
                    if !is_chat_id(&item.id) {
                        return Err(wrong("invalid chat id"));
                    }
                    validate_entries(&item.entries)?;
                }
                self.with(|state| {
                    let mut results = Vec::with_capacity(items.len());
                    for item in items {
                        if item.more && state.chats.get(&item.id).is_none_or(|c| c.gone) {
                            results.push(json!({ "id": item.id, "gone": true }));
                            continue;
                        }
                        match self.add(state, &item.id, item.entries) {
                            Ok(mut res) => {
                                if let Some(obj) = res.as_object_mut() {
                                    obj.insert("id".into(), Value::String(item.id));
                                }
                                results.push(res);
                            }
                            Err(e) if e.code == ERR_SHELF => {
                                results.push(json!({ "id": item.id, "error": e.message }));
                            }
                            Err(e) => return Err(e),
                        }
                    }
                    Ok(json!({ "results": results, "rev": state.rev }))
                })
            }
            Ask::GetMany { items, z } => {
                for item in &items {
                    if !is_chat_id(&item.id) {
                        return Err(wrong("invalid chat id"));
                    }
                }
                self.with(|state| {
                    let mut results = Vec::with_capacity(items.len());
                    let mut budget = BATCH;
                    for item in items {
                        let Some(chat) = state.chats.get(&item.id) else {
                            results.push(json!({
                                "id": item.id,
                                "card": Value::Null,
                                "entries": [],
                                "more": false,
                            }));
                            continue;
                        };
                        let card = chat.card(&item.id, false);
                        if chat.gone {
                            results.push(json!({
                                "id": item.id,
                                "card": card,
                                "entries": [],
                                "more": false,
                            }));
                            continue;
                        }
                        let fetched = if let Some(last) = item.tail {
                            self.tail_entries(chat, &item.id, last, None, budget)
                                .map(|(e, m, _, u)| (e, m, u, true))
                        } else {
                            self.get_entries(chat, &item.id, item.after, budget)
                                .map(|(e, m, u)| (e, m, u, false))
                        };
                        let (entries, more, used, is_tail) = match fetched {
                            Ok(v) => v,
                            Err(e) if e.code == ERR_SHELF => {
                                results.push(json!({ "id": item.id, "error": e.message }));
                                continue;
                            }
                            Err(e) => return Err(e),
                        };
                        results.push(json!({
                            "id": item.id,
                            "card": card,
                            "entries": entries,
                            "more": more,
                            "tail": is_tail,
                        }));
                        budget = budget.saturating_sub(used);
                        if budget == 0 {
                            break;
                        }
                    }
                    if z && !results.is_empty() {
                        let raw = serde_json::to_vec(&results).map_err(failed)?;
                        if let Some(packed) = compress_json(&raw) {
                            return Ok(json!({ "resultsZ": packed }));
                        }
                    }
                    Ok(json!({ "results": results }))
                })
            }
            Ask::Delete { id, n } => self.with(|state| {
                let Some(chat) = state.chats.get_mut(&id).filter(|chat| !chat.gone) else {
                    return Ok(json!({ "gone": true, "rev": state.rev }));
                };
                if chat.n > n {
                    return Ok(json!({ "gone": false, "rev": state.rev }));
                }
                let end = Entry {
                    n: chat.n + 1,
                    gone: true,
                    ..Entry::default()
                };
                let (bytes, lens) = lines_with_lens(std::slice::from_ref(&end))?;
                write_atomic(&self.file(&id), &bytes).map_err(failed)?;
                let _ = fs::remove_file(self.file(&id).with_extension(DAMAGED));
                self.remove_wip(&id);
                chat.offsets.clear();
                chat.hear(&end, 0, lens[0]);
                chat.sum = sum_of(&chat.known);
                state.rev += 1;
                chat.rev = state.rev;
                Ok(json!({ "gone": true, "rev": state.rev }))
            }),
            Ask::Settings {
                since,
                epoch,
                computer,
                device,
                changes,
                z,
                wait_ms,
            } => {
                if !changes.is_empty() {
                    room()?;
                }
                let pack_changes = |map: &BTreeMap<String, SettingEntry>, use_z: bool| -> Value {
                    let val = serde_json::to_value(map).unwrap_or_else(|_| json!({}));
                    if use_z {
                        if let Ok(raw) = serde_json::to_vec(&val) {
                            if let Some(encoded) = compress_json(&raw) {
                                return json!({ "z": encoded });
                            }
                        }
                    }
                    json!({ "changes": val })
                };
                self.with(|_| Ok(()))?;
                let mut guard = lock(&self.state);
                let state = guard.as_mut().unwrap();
                let prev_rev = state.settings.rev;
                let mut dirty = false;
                let mut written_here = std::collections::HashSet::new();
                let mut losers = BTreeMap::new();
                for (key, update) in changes {
                    if !is_syncable_setting_key(&key) {
                        continue;
                    }
                    let limit = max_bytes_for_setting_key(&key);
                    let encoded_len = serde_json::to_vec(&update.value)
                        .map(|b| b.len())
                        .unwrap_or(limit + 1);
                    if encoded_len > limit {
                        continue;
                    }
                    if !state.settings.keys.contains_key(&key)
                        && state.settings.keys.len() >= MAX_SETTINGS_COUNT
                    {
                        continue;
                    }
                    if let Some(existing) = state.settings.keys.get(&key) {
                        if update.seed {
                            if existing.value != update.value {
                                losers.insert(key, existing.clone());
                            }
                            continue;
                        }
                        let incoming_newer = (update.at, computer.as_str())
                            > (existing.at, existing.computer.as_str());
                        if !incoming_newer {
                            if existing.value != update.value {
                                losers.insert(key, existing.clone());
                            }
                            continue;
                        }
                        if existing.value == update.value {
                            continue;
                        }
                    }
                    state.settings.rev += 1;
                    let entry = SettingEntry {
                        value: update.value,
                        at: update.at,
                        rev: state.settings.rev,
                        device: device.clone(),
                        computer: computer.clone(),
                    };
                    state.settings.keys.insert(key.clone(), entry);
                    written_here.insert(key);
                    dirty = true;
                }
                if dirty {
                    let bytes = serde_json::to_vec_pretty(&state.settings).map_err(failed)?;
                    write_atomic(self.settings_file(), &bytes).map_err(failed)?;
                    self.settings_changed.notify_all();
                }

                // Long-poll push: when an idle client is already up to date and asks for `waitMs`,
                // sleep on the Condvar (zero CPU/wire) and wake up the millisecond another machine writes.
                let capped_wait = wait_ms.min(MAX_SETTINGS_WAIT_MS);
                if capped_wait > 0
                    && !dirty
                    && losers.is_empty()
                    && epoch.as_deref() == Some(state.epoch.as_str())
                    && since == Some(state.settings.rev)
                {
                    let target_epoch = state.epoch.clone();
                    let target_rev = state.settings.rev;
                    let (resumed, _) = self
                        .settings_changed
                        .wait_timeout_while(guard, Duration::from_millis(capped_wait), |opt| {
                            opt.as_ref().is_some_and(|s| {
                                s.epoch == target_epoch && s.settings.rev == target_rev
                            })
                        })
                        .unwrap_or_else(|e| e.into_inner());
                    guard = resumed;
                }

                let state = guard.as_ref().unwrap();
                let same_epoch = epoch.as_deref() == Some(state.epoch.as_str());
                if same_epoch {
                    if let Some(since_rev) = since {
                        if since_rev <= state.settings.rev {
                            let mut delta: BTreeMap<String, SettingEntry> = state
                                .settings
                                .keys
                                .iter()
                                .filter(|(k, e)| e.rev > since_rev && !written_here.contains(*k))
                                .map(|(k, e)| (k.clone(), e.clone()))
                                .collect();
                            for (k, e) in losers {
                                delta.entry(k).or_insert(e);
                            }
                            if delta.is_empty() && since_rev <= prev_rev {
                                return Ok(json!({
                                    "rev": state.settings.rev,
                                    "epoch": state.epoch,
                                    "unchanged": true,
                                    "count": state.settings.keys.len(),
                                }));
                            }
                            if !delta.is_empty() {
                                let mut out = json!({
                                    "rev": state.settings.rev,
                                    "epoch": state.epoch,
                                    "delta": true,
                                    "count": state.settings.keys.len(),
                                });
                                if let Some(obj) = out.as_object_mut() {
                                    if let Value::Object(packed) = pack_changes(&delta, z) {
                                        obj.extend(packed);
                                    }
                                }
                                return Ok(out);
                            }
                            return Ok(json!({
                                "rev": state.settings.rev,
                                "epoch": state.epoch,
                                "unchanged": true,
                                "count": state.settings.keys.len(),
                            }));
                        }
                    }
                }
                let mut out = json!({
                    "rev": state.settings.rev,
                    "epoch": state.epoch,
                    "full": true,
                    "count": state.settings.keys.len(),
                });
                if let Some(obj) = out.as_object_mut() {
                    if let Value::Object(packed) = pack_changes(&state.settings.keys, z) {
                        obj.extend(packed);
                    }
                }
                Ok(out)
            }
            Ask::PutWip {
                id,
                base,
                commit,
                branch,
                device,
                computer,
                mut files,
                skipped,
                bundle,
                at,
            } => {
                room()?;
                if !clanker_core::code_transfer::is_commit_id(&base)
                    || !clanker_core::code_transfer::is_commit_id(&commit)
                {
                    return Err(wrong("invalid wip commit id"));
                }
                if bundle.len() > (MAX_WIP_BUNDLE * 4 / 3) + 64 {
                    return Err(wrong("wip bundle exceeds size limit"));
                }
                let raw =
                    b64_decode(&bundle).ok_or_else(|| wrong("invalid wip bundle encoding"))?;
                if raw.is_empty() || raw.len() > MAX_WIP_BUNDLE {
                    return Err(wrong("wip bundle exceeds size limit"));
                }
                files.truncate(MAX_WIP_FILES);
                let meta = WipMeta {
                    commit,
                    base,
                    branch,
                    device,
                    computer,
                    files,
                    skipped,
                    bytes: raw.len() as u64,
                    at: if at > 0 {
                        at
                    } else {
                        crate::state::now_unix_ms()
                    },
                };
                self.with(|_| {
                    fs::create_dir_all(&self.wip_dir).map_err(failed)?;
                    write_atomic(&self.wip_bundle_file(&id), &raw).map_err(failed)?;
                    let meta_bytes = serde_json::to_vec(&meta).map_err(failed)?;
                    write_atomic(&self.wip_meta_file(&id), &meta_bytes).map_err(failed)?;
                    Ok(json!({
                        "stored": true,
                        "bytes": meta.bytes,
                        "commit": meta.commit,
                        "base": meta.base,
                    }))
                })
            }
            Ask::GetWip { id } => self.with(|_| {
                let Ok(meta_bytes) = fs::read(self.wip_meta_file(&id)) else {
                    return Ok(json!({ "found": false }));
                };
                let Ok(bundle_bytes) = fs::read(self.wip_bundle_file(&id)) else {
                    return Ok(json!({ "found": false }));
                };
                let meta: WipMeta = match serde_json::from_slice(&meta_bytes) {
                    Ok(meta) => meta,
                    Err(_) => return Ok(json!({ "found": false })),
                };
                Ok(json!({
                    "found": true,
                    "meta": meta,
                    "bundle": b64_encode(&bundle_bytes),
                }))
            }),
            Ask::ClearWip { id } => self.with(|_| {
                self.remove_wip(&id);
                Ok(json!({ "cleared": true }))
            }),
            Ask::SyncUsage {
                computer,
                device,
                platform,
                hash,
                updated_at,
                payload,
            } => {
                let clean_comp = computer.trim().to_owned();
                if let Some(body) = payload {
                    if !is_chat_id(&clean_comp) {
                        return Err(wrong("invalid computer id"));
                    }
                    room()?;
                    let encoded_len = serde_json::to_vec(&body)
                        .map(|b| b.len())
                        .unwrap_or(MAX_USAGE_SNAPSHOT_BYTES + 1);
                    if encoded_len > MAX_USAGE_SNAPSHOT_BYTES {
                        return Err(wrong("usage snapshot exceeds size limit"));
                    }
                    self.with(|_| {
                        let target = self.usage_file(&clean_comp);
                        let same_hash = !hash.is_empty()
                            && fs::read(&target)
                                .ok()
                                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                                .and_then(|v| v["hash"].as_str().map(str::to_owned))
                                .is_some_and(|existing| existing == hash);
                        if !same_hash {
                            fs::create_dir_all(&self.usage_dir).map_err(failed)?;
                            let record = json!({
                                "computer": clean_comp,
                                "device": device,
                                "platform": platform,
                                "hash": hash,
                                "updatedAt": if updated_at > 0 { updated_at } else { crate::state::now_unix_ms() },
                                "payload": body,
                            });
                            let bytes = serde_json::to_vec(&record).map_err(failed)?;
                            write_atomic(&target, &bytes).map_err(failed)?;
                        }
                        Ok(())
                    })?;
                }
                self.with(|_| {
                    let mut machines: Vec<Value> = Vec::new();
                    if let Ok(entries) = fs::read_dir(&self.usage_dir) {
                        for entry in entries.flatten() {
                            if machines.len() >= MAX_USAGE_MACHINES {
                                break;
                            }
                            let path = entry.path();
                            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                                continue;
                            }
                            if let Ok(raw) = fs::read(&path) {
                                if let Ok(val) = serde_json::from_slice::<Value>(&raw) {
                                    if val.is_object() && val["payload"].is_object() {
                                        machines.push(val);
                                    }
                                }
                            }
                        }
                    }
                    machines.sort_by(|a, b| {
                        let da = a["device"].as_str().unwrap_or("");
                        let db = b["device"].as_str().unwrap_or("");
                        da.cmp(db)
                    });
                    Ok(json!({ "machines": machines }))
                })
            }
            Ask::Vault {
                since,
                epoch,
                computer,
                device,
                base_rev,
                put,
            } => {
                if let Some(mut env) = put {
                    room()?;
                    if env.kdf.is_empty()
                        || env.kdf.len() > 64
                        || env.salt.is_empty()
                        || env.salt.len() > 256
                        || env.iv.is_empty()
                        || env.iv.len() > 256
                        || env.tag.is_empty()
                        || env.tag.len() > 256
                        || env.ciphertext.is_empty()
                        || env.ciphertext.len() > MAX_VAULT_BYTES
                    {
                        return Err(wrong("invalid vault envelope"));
                    }
                    self.with(|state| {
                        let current = self.load_vault();
                        let cur_rev = current.as_ref().map_or(0, |v| v.rev);
                        let expected = base_rev.unwrap_or(0);
                        if expected != cur_rev {
                            return Ok(json!({
                                "exists": current.is_some(),
                                "conflict": true,
                                "rev": cur_rev,
                                "epoch": state.epoch,
                                "vault": current,
                            }));
                        }
                        env.rev = cur_rev + 1;
                        env.updated_at = if env.updated_at > 0 {
                            env.updated_at
                        } else {
                            crate::state::now_unix_ms()
                        };
                        if !device.is_empty() {
                            env.device = device.chars().take(120).collect();
                        }
                        if !computer.is_empty() {
                            env.computer = computer.chars().take(120).collect();
                        }
                        let bytes = serde_json::to_vec(&env).map_err(failed)?;
                        if let Some(parent) = self.vault_file.parent() {
                            fs::create_dir_all(parent).map_err(failed)?;
                        }
                        write_atomic(&self.vault_file, &bytes).map_err(failed)?;
                        #[cfg(unix)]
                        {
                            use std::os::unix::fs::PermissionsExt;
                            let _ = fs::set_permissions(
                                &self.vault_file,
                                fs::Permissions::from_mode(0o600),
                            );
                        }
                        Ok(json!({
                            "exists": true,
                            "conflict": false,
                            "rev": env.rev,
                            "epoch": state.epoch,
                            "vault": env,
                        }))
                    })
                } else {
                    self.with(|state| {
                        let current = self.load_vault();
                        let Some(vault) = current else {
                            return Ok(json!({
                                "exists": false,
                                "rev": 0,
                                "epoch": state.epoch,
                            }));
                        };
                        if epoch.as_deref() == Some(state.epoch.as_str())
                            && since == Some(vault.rev)
                        {
                            return Ok(json!({
                                "exists": true,
                                "rev": vault.rev,
                                "epoch": state.epoch,
                                "unchanged": true,
                            }));
                        }
                        Ok(json!({
                            "exists": true,
                            "rev": vault.rev,
                            "epoch": state.epoch,
                            "vault": vault,
                        }))
                    })
                }
            }
            Ask::LivePut {
                id,
                turn_id,
                computer,
                device,
                agent,
                model_label,
                started_at,
                user_text,
                reset,
                text_append,
                thought_append,
                steps,
                done,
                clear,
            } => {
                let now = crate::state::now_unix_ms();
                let mut guard = lock(&self.live);
                guard.ensure_epoch();
                guard.prune(now);
                if clear {
                    if guard.chats.remove(&id).is_some() {
                        guard.rev += 1;
                        self.live_changed.notify_all();
                    }
                    return Ok(json!({
                        "rev": guard.rev,
                        "epoch": guard.epoch,
                        "cleared": true,
                    }));
                }
                if !guard.chats.contains_key(&id) && guard.chats.len() >= MAX_LIVE_CHATS {
                    if let Some(oldest_id) = guard
                        .chats
                        .iter()
                        .min_by_key(|(_, e)| e.updated_at)
                        .map(|(k, _)| k.clone())
                    {
                        guard.chats.remove(&oldest_id);
                    }
                }
                let next_rev = guard.rev + 1;
                let entry = guard
                    .chats
                    .entry(id.clone())
                    .or_insert_with(|| LiveChatState {
                        id: id.clone(),
                        turn_id: turn_id.clone(),
                        computer: computer.clone(),
                        device: device.clone(),
                        started_at: if started_at > 0 { started_at } else { now },
                        updated_at: now,
                        ..LiveChatState::default()
                    });
                let new_turn = reset
                    || (!turn_id.is_empty() && entry.turn_id != turn_id)
                    || (!computer.is_empty() && entry.computer != computer);
                if new_turn {
                    entry.turn_id = turn_id;
                    entry.computer = computer;
                    entry.device = device;
                    entry.started_at = if started_at > 0 { started_at } else { now };
                    entry.text.clear();
                    entry.steps.clear();
                    entry.user_text = None;
                    entry.done = false;
                } else if !device.is_empty() {
                    entry.device = device;
                }
                if let Some(a) = agent.filter(|s| !s.is_empty()) {
                    entry.agent = Some(a);
                }
                if let Some(m) = model_label.filter(|s| !s.is_empty()) {
                    entry.model_label = Some(m);
                }
                if let Some(mut u) = user_text {
                    cap_utf8_bytes(&mut u, MAX_LIVE_USER_BYTES);
                    entry.user_text = Some(u);
                }
                if let Some(delta) = text_append {
                    if !delta.is_empty() && entry.text.len() < MAX_LIVE_TEXT_BYTES {
                        entry.text.push_str(&delta);
                        cap_utf8_bytes(&mut entry.text, MAX_LIVE_TEXT_BYTES);
                    }
                }
                if let Some(td) = thought_append {
                    let target_idx = td.idx.unwrap_or_else(|| {
                        if let Some(last_idx) = entry.steps.len().checked_sub(1) {
                            let last = &entry.steps[last_idx];
                            if last["t"] == "th" && last["dn"] == false {
                                return last_idx;
                            }
                        }
                        entry.steps.len()
                    });
                    if target_idx < MAX_LIVE_STEPS {
                        if target_idx >= entry.steps.len() {
                            while entry.steps.len() < target_idx {
                                entry.steps.push(Value::Null);
                            }
                            let mut x = td.append;
                            cap_thought_inline(&mut x, 4096);
                            let mut obj = serde_json::Map::new();
                            obj.insert("t".into(), json!("th"));
                            obj.insert("o".into(), json!(td.offset));
                            obj.insert("x".into(), json!(x));
                            obj.insert("dn".into(), json!(td.done.unwrap_or(false)));
                            if let Some(d) = td.duration_ms {
                                obj.insert("d".into(), json!(d));
                            }
                            if let Some(tr) = td.truncated {
                                obj.insert("tr".into(), json!(tr));
                            }
                            if td.interrupted == Some(true) {
                                obj.insert("i".into(), json!(true));
                            }
                            entry.steps.push(Value::Object(obj));
                        } else if let Some(obj) = entry.steps[target_idx].as_object_mut() {
                            if !td.append.is_empty() {
                                let mut cur = obj
                                    .get("x")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_owned();
                                cur.push_str(&td.append);
                                cap_thought_inline(&mut cur, 4096);
                                obj.insert("x".into(), json!(cur));
                            }
                            if let Some(dn) = td.done {
                                obj.insert("dn".into(), json!(dn));
                            }
                            if let Some(d) = td.duration_ms {
                                obj.insert("d".into(), json!(d));
                            }
                            if let Some(tr) = td.truncated {
                                obj.insert("tr".into(), json!(tr));
                            }
                            if td.interrupted == Some(true) {
                                obj.insert("i".into(), json!(true));
                            }
                        }
                    }
                }
                for op in steps {
                    if op.idx >= MAX_LIVE_STEPS || !op.step.is_object() {
                        continue;
                    }
                    let encoded_len = serde_json::to_vec(&op.step)
                        .map(|b| b.len())
                        .unwrap_or(MAX_LIVE_STEP_BYTES + 1);
                    if encoded_len > MAX_LIVE_STEP_BYTES {
                        continue;
                    }
                    while entry.steps.len() <= op.idx {
                        entry.steps.push(Value::Null);
                    }
                    if op.patch {
                        if let (Some(dst), Some(src)) =
                            (entry.steps[op.idx].as_object_mut(), op.step.as_object())
                        {
                            for (k, v) in src {
                                dst.insert(k.clone(), v.clone());
                            }
                        } else {
                            entry.steps[op.idx] = op.step;
                        }
                    } else {
                        entry.steps[op.idx] = op.step;
                    }
                }
                if done {
                    entry.done = true;
                }
                entry.updated_at = now;
                entry.rev = next_rev;
                let chat_rev = entry.rev;
                guard.rev = next_rev;
                let rev = guard.rev;
                let epoch = guard.epoch.clone();
                self.live_changed.notify_all();
                Ok(json!({
                    "rev": rev,
                    "chatRev": chat_rev,
                    "epoch": epoch,
                }))
            }
            Ask::LivePoll {
                since,
                epoch,
                computer,
                chat_id,
                chat_rev,
                z,
                wait_ms,
            } => {
                let now = crate::state::now_unix_ms();
                let mut guard = lock(&self.live);
                guard.ensure_epoch();
                guard.prune(now);

                let want_chat_now = |store: &LiveStore| -> bool {
                    let Some(cid) = chat_id.as_deref().filter(|s| !s.is_empty()) else {
                        return false;
                    };
                    store.chats.get(cid).is_some_and(|e| {
                        (computer.is_empty() || e.computer != computer) && chat_rev != Some(e.rev)
                    })
                };

                let capped_wait = wait_ms.min(MAX_LIVE_WAIT_MS);
                if capped_wait > 0
                    && epoch.as_deref() == Some(guard.epoch.as_str())
                    && since == Some(guard.rev)
                    && !want_chat_now(&guard)
                {
                    let target_epoch = guard.epoch.clone();
                    let target_rev = guard.rev;
                    let (resumed, _) = self
                        .live_changed
                        .wait_timeout_while(guard, Duration::from_millis(capped_wait), |store| {
                            store.epoch == target_epoch && store.rev == target_rev
                        })
                        .unwrap_or_else(|e| e.into_inner());
                    guard = resumed;
                    guard.prune(crate::state::now_unix_ms());
                }

                let same_epoch = epoch.as_deref() == Some(guard.epoch.as_str());
                let chat_entry = chat_id
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .and_then(|cid| guard.chats.get(cid))
                    .filter(|e| computer.is_empty() || e.computer != computer);
                let chat_needs_send = chat_entry.is_some_and(|e| chat_rev != Some(e.rev));
                if same_epoch && since == Some(guard.rev) && !chat_needs_send {
                    return Ok(json!({
                        "rev": guard.rev,
                        "epoch": guard.epoch,
                        "unchanged": true,
                    }));
                }

                let active: Vec<Value> = guard
                    .chats
                    .values()
                    .filter(|e| computer.is_empty() || e.computer != computer)
                    .map(LiveChatState::summary)
                    .collect();

                let mut out = json!({
                    "rev": guard.rev,
                    "epoch": guard.epoch,
                    "unchanged": false,
                    "active": active,
                });
                if let Some(entry) = chat_entry.filter(|e| chat_rev != Some(e.rev)) {
                    let chat_val = serde_json::to_value(entry).map_err(failed)?;
                    if z {
                        if let Ok(raw) = serde_json::to_vec(&chat_val) {
                            if let Some(packed) = compress_json(&raw) {
                                out["chatZ"] = Value::String(packed);
                            } else {
                                out["chat"] = chat_val;
                            }
                        } else {
                            out["chat"] = chat_val;
                        }
                    } else {
                        out["chat"] = chat_val;
                    }
                }
                Ok(out)
            }
            Ask::WorkspacePut(put) => {
                if !put.queues.is_empty() || !put.drafts.is_empty() || put.scheduler.is_some() {
                    room()?;
                }
                self.workspace_put(put)
            }
            Ask::WorkspacePoll {
                since,
                presence_since,
                epoch,
                computer,
                z,
                wait_ms,
            } => self.workspace_poll(since, presence_since, epoch, &computer, z, wait_ms),
        }
    }

    fn add(
        &self,
        state: &mut ShelfState,
        id: &str,
        entries: Vec<Entry>,
    ) -> Result<Value, RpcError> {
        let known = state.chats.get(id);
        let mut n = known.map_or(0, |chat| chat.n);
        let new: Vec<Entry> = entries
            .into_iter()
            .filter(|e| known.is_none_or(|chat| chat.known.get(&e.key) != Some(&hash_of(&e.body))))
            .map(|entry| {
                n += 1;
                Entry {
                    n,
                    gone: false,
                    ..entry
                }
            })
            .collect();
        if !new.is_empty() {
            fs::create_dir_all(&self.dir).map_err(failed)?;
            let file = self.file(id);
            let mut open = fs::OpenOptions::new();
            open.append(true).create(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
            let mut out = open.open(&file).map_err(failed)?;
            let before = out.metadata().map_err(failed)?.len();
            let (mut text, lens) = lines_with_lens(&new)?;
            let mut base_offset = before;
            if !ends_a_line(&file) {
                text.insert(0, b'\n');
                base_offset += 1;
            }
            let written = out.write_all(&text).and_then(|()| out.sync_data());
            if let Err(e) = written {
                // Half a line would make the next one unreadable too.
                let _ = out.set_len(before);
                return Err(failed(e));
            }
            let chat = state.chats.entry(id.to_owned()).or_default();
            let mut off = base_offset;
            for (entry, len) in new.iter().zip(lens) {
                chat.hear(entry, off, len);
                off += len as u64;
            }
            chat.sum = sum_of(&chat.known);
            state.rev += 1;
            chat.rev = state.rev;
        }
        let card = state.chats.get(id).map(|chat| chat.card(id, false));
        Ok(json!({ "card": card, "rev": state.rev }))
    }

    /// Chats with lines that could not be read. A computer that still has those messages sends them again.
    pub fn damaged(&self) -> Vec<String> {
        let files = self.files(DAMAGED).unwrap_or_default();
        files.into_iter().map(|(id, _)| id).collect()
    }

    /// Only the copies of damaged files go, never a chat.
    pub fn clear_up(&self) {
        for (_, file) in self.files(DAMAGED).unwrap_or_default() {
            let age = fs::metadata(&file)
                .and_then(|meta| meta.modified())
                .ok()
                .and_then(|at| at.elapsed().ok());
            if age.is_some_and(|age| age > DAMAGED_FOR) {
                let _ = fs::remove_file(file);
            }
        }
        if let Ok(entries) = fs::read_dir(&self.wip_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let age = fs::metadata(&path)
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|at| at.elapsed().ok());
                if age.is_some_and(|age| age > WIP_MAX_AGE) {
                    let _ = fs::remove_file(path);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn world(name: &str) -> (PathBuf, impl Fn() -> HubShelf) {
        let dir = std::env::temp_dir().join(format!("clanker-shelf-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let at = dir.clone();
        (dir, move || HubShelf {
            dir: at.join("chats"),
            settings_file: at.join("settings.json"),
            vault_file: at.join("vault.json"),
            workspace_file: at.join("workspace.json"),
            wip_dir: at.join("wip"),
            usage_dir: at.join("usage"),
            state: Mutex::new(None),
            settings_changed: Condvar::new(),
            live: Mutex::new(LiveStore::default()),
            live_changed: Condvar::new(),
            workspace: Mutex::new(None),
            workspace_changed: Condvar::new(),
        })
    }

    fn ask(shelf: &HubShelf, params: Value) -> Value {
        shelf.handle(params, || Ok(())).unwrap()
    }

    fn say(key: &str, text: &str) -> Value {
        json!({ "key": key, "turn": 1, "body": { "text": text } })
    }

    #[test]
    fn a_list_only_grows_and_knows_what_it_has() {
        let (dir, open) = world("grows");
        let shelf = open();
        let add = |entries: Value| {
            ask(
                &shelf,
                json!({ "op": "add", "id": "c1", "entries": entries }),
            )
        };
        assert_eq!(add(json!([say("a", "1"), say("b", "2")]))["card"]["n"], 2);
        assert_eq!(
            add(json!([say("b", "2")]))["card"]["n"],
            2,
            "once is enough"
        );
        let card = add(json!([say("b", "two")]))["card"].clone();
        assert_eq!(card["n"], 3);
        let after = ask(&shelf, json!({ "op": "get", "id": "c1", "after": 2 }));
        assert_eq!(after["entries"].as_array().unwrap().len(), 1);
        assert_eq!(after["entries"][0]["body"]["text"], "two");
        // The same after a new start.
        assert_eq!(ask(&open(), json!({ "op": "list" }))["chats"][0], card);

        // Deleted only by somebody who has seen everything, and alive again with the next word.
        let delete =
            |n: u64| ask(&shelf, json!({ "op": "delete", "id": "c1", "n": n }))["gone"].clone();
        assert_eq!(delete(2), false);
        assert_eq!(delete(3), true);
        assert!(!fs::read_to_string(shelf.file("c1"))
            .unwrap()
            .contains("two"));
        assert_eq!(
            ask(&open(), json!({ "op": "list" }))["chats"][0]["gone"],
            true
        );
        // The second half of something that was deleted in between does not bring half of it back.
        let half = json!({ "op": "add", "id": "c1", "entries": [say("c", "3")], "more": true });
        assert_eq!(ask(&shelf, half)["gone"], true);
        let card = add(json!([say("c", "3")]))["card"].clone();
        assert_eq!((&card["n"], &card["gone"]), (&json!(5), &json!(false)));

        let bad = |params: Value| shelf.handle(params, || Ok(())).is_err();
        assert!(bad(json!({ "op": "get", "id": "../x", "after": 0 })));
        assert!(bad(json!({ "op": "get", "id": "NUL", "after": 0 })));
        assert!(bad(
            json!({ "op": "add", "id": "c1", "entries": [{ "key": "", "body": {} }] })
        ));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_damaged_line_costs_only_itself() {
        let (dir, open) = world("damaged");
        let shelf = open();
        let all = json!([say("a", "1"), say("b", "2"), say("c", "3")]);
        let add = json!({ "op": "add", "id": "c1", "entries": all });
        let whole = ask(&shelf, add.clone())["card"].clone();
        let file = shelf.file("c1");
        let text = fs::read_to_string(&file).unwrap();
        fs::write(
            &file,
            text.replacen("\"b\"", "\"b", 1) + "{\"n\":4,\"key\":\"d",
        )
        .unwrap();
        let shelf = open();
        let card = ask(&shelf, json!({ "op": "list" }))["chats"][0].clone();
        assert_eq!(card["n"], 3);
        assert_ne!(
            card["sum"], whole["sum"],
            "every computer sees that something is missing"
        );
        assert_eq!(shelf.damaged(), ["c1"]);
        assert_eq!(ask(&shelf, add)["card"]["sum"], whole["sum"]);
        shelf.clear_up();
        assert_eq!(shelf.damaged(), ["c1"], "it can be looked at for a while");
        assert_eq!(
            ask(&open(), json!({ "op": "list" }))["chats"][0]["sum"],
            whole["sum"]
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn delta_list_peek_tail_batch_and_compression_work() {
        let (dir, open) = world("fast");
        let shelf = open();
        let long_text = "hello world repeated text ".repeat(100);
        let entries: Vec<Value> = (0..30)
            .map(|i| {
                json!({
                    "key": format!("u|2026-12-01T10:00:{i:02}.000Z"),
                    "turn": 1000 + i,
                    "body": { "role": "user", "text": format!("msg {i} {long_text}"), "at": format!("2026-12-01T10:00:{i:02}.000Z") },
                    "from": { "device": "Laptop" }
                })
            })
            .collect();
        let mut all = vec![json!({ "key": "title", "turn": 0, "body": { "title": "Rocket" } })];
        all.extend(entries);
        let raw = serde_json::to_vec(&all).unwrap();
        let z = compress_json(&raw).expect("compressible");
        assert!(z.len() < raw.len() / 5, "should compress >80%");
        let added = ask(&shelf, json!({ "op": "add", "id": "c1", "entriesZ": z }));
        assert_eq!(added["card"]["n"], 31);
        assert_eq!(added["card"]["title"], "Rocket");

        // Delta list: unchanged returns tiny response; adding c2 returns only c2.
        let list1 = ask(&shelf, json!({ "op": "list", "preview": true }));
        let (rev1, epoch) = (
            list1["rev"].as_u64().unwrap(),
            list1["epoch"].as_str().unwrap().to_owned(),
        );
        assert_eq!(list1["chats"][0]["preview"]["device"], "Laptop");
        let unchanged = ask(
            &shelf,
            json!({ "op": "list", "since": rev1, "epoch": epoch }),
        );
        assert_eq!(unchanged["unchanged"], true);
        assert!(unchanged.get("chats").is_none());

        let batch = ask(
            &shelf,
            json!({ "op": "addMany", "items": [
                { "id": "c2", "entries": [say("u|1", "two")] },
                { "id": "c3", "entries": [say("u|1", "three")] }
            ] }),
        );
        assert_eq!(batch["results"].as_array().unwrap().len(), 2);
        let delta = ask(
            &shelf,
            json!({ "op": "list", "since": rev1, "epoch": epoch }),
        );
        assert_eq!(delta["delta"], true);
        assert_eq!(delta["chats"].as_array().unwrap().len(), 2);

        // Tail fetches only the last 5 entries + metadata, compressed.
        let tail = ask(
            &shelf,
            json!({ "op": "tail", "id": "c1", "last": 5, "z": true }),
        );
        assert_eq!(tail["more"], true);
        assert!(tail["entriesZ"].is_string());
        let decoded: Vec<Entry> =
            serde_json::from_slice(&decompress_json(tail["entriesZ"].as_str().unwrap()).unwrap())
                .unwrap();
        assert_eq!(decoded.len(), 6, "title + 5 newest entries");
        assert_eq!(decoded[0].key, "title");
        assert_eq!(decoded.last().unwrap().n, 31);

        // Peek unchanged skips disk; peek with after returns only delta.
        let sum = added["card"]["sum"].as_str().unwrap();
        let p0 = ask(
            &shelf,
            json!({ "op": "peek", "id": "c1", "after": 31, "sum": sum }),
        );
        assert_eq!(p0["unchanged"], true);
        let p1 = ask(
            &shelf,
            json!({ "op": "peek", "id": "c1", "after": 29, "sum": "old" }),
        );
        assert_eq!(p1["unchanged"], false);
        assert_eq!(p1["entries"].as_array().unwrap().len(), 2);

        // GetMany fetches multiple chats in one RPC.
        let gm = ask(
            &shelf,
            json!({ "op": "getMany", "items": [{ "id": "c2", "after": 0 }, { "id": "c3", "after": 0 }], "z": false }),
        );
        assert_eq!(gm["results"].as_array().unwrap().len(), 2);

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn settings_delta_lww_denylist_and_persistence_work() {
        let (dir, open) = world("settings");
        let shelf = open();

        // First poll returns empty full snapshot.
        let r0 = ask(&shelf, json!({ "op": "settings" }));
        assert_eq!(r0["full"], true);
        assert_eq!(r0["rev"], 0);
        let epoch = r0["epoch"].as_str().unwrap().to_owned();

        // Push one allowed setting + one denied machine-local setting.
        let r1 = ask(
            &shelf,
            json!({
                "op": "settings",
                "since": 0,
                "epoch": epoch,
                "computer": "laptop",
                "device": "Dev-Laptop",
                "changes": {
                    "aiChatPanel.detailLevel": { "value": 2, "at": 1000 },
                    "aiChatPanel.syncChatsThrough": { "value": "node-1", "at": 1000 },
                    "aiChatPanel.permissionMode": { "value": "fullAccess", "at": 1000 },
                    "aiChatPanel.voiceMicDevice": { "value": "USB Mic", "at": 1000 }
                }
            }),
        );
        assert_eq!(r1["rev"], 1);
        assert_eq!(r1["unchanged"], true);
        assert_eq!(r1["count"], 1);

        // Idle poll with current rev + epoch is tiny unchanged response.
        let idle = ask(
            &shelf,
            json!({ "op": "settings", "since": 1, "epoch": epoch, "computer": "laptop" }),
        );
        assert_eq!(idle["unchanged"], true);
        assert!(idle.get("changes").is_none());

        // Second machine polls from rev 0 and gets only the 1 allowed delta.
        let win = ask(
            &shelf,
            json!({ "op": "settings", "since": 0, "epoch": epoch, "computer": "win" }),
        );
        assert_eq!(win["delta"], true);
        assert_eq!(win["changes"]["aiChatPanel.detailLevel"]["value"], 2);
        assert!(win["changes"].get("aiChatPanel.syncChatsThrough").is_none());
        assert!(win["changes"].get("aiChatPanel.permissionMode").is_none());

        // Stale write loses LWW and returns the winning value back to the sender.
        let stale = ask(
            &shelf,
            json!({
                "op": "settings",
                "since": 1,
                "epoch": epoch,
                "computer": "win",
                "changes": { "aiChatPanel.detailLevel": { "value": 5, "at": 900 } }
            }),
        );
        assert_eq!(stale["rev"], 1);
        assert_eq!(stale["delta"], true);
        assert_eq!(stale["changes"]["aiChatPanel.detailLevel"]["value"], 2);

        // Newer write wins LWW and bumps rev.
        let newer = ask(
            &shelf,
            json!({
                "op": "settings",
                "since": 1,
                "epoch": epoch,
                "computer": "win",
                "device": "Dev-Desktop",
                "changes": { "aiChatPanel.detailLevel": { "value": 4, "at": 2000 } }
            }),
        );
        assert_eq!(newer["rev"], 2);
        assert_eq!(newer["unchanged"], true);

        // Second machine joining with seed: true never overwrites existing hub keys, and fills missing ones.
        let join = ask(
            &shelf,
            json!({
                "op": "settings",
                "computer": "win2",
                "device": "Win2",
                "changes": {
                    "aiChatPanel.detailLevel": { "value": 1, "at": 99999, "seed": true },
                    "aiChatPanel.statusWording": { "value": "silly", "at": 99999, "seed": true }
                }
            }),
        );
        assert_eq!(join["full"], true);
        assert_eq!(join["changes"]["aiChatPanel.detailLevel"]["value"], 4);
        assert_eq!(
            join["changes"]["aiChatPanel.statusWording"]["value"],
            "silly"
        );

        // Persists across hub restart (new epoch forces full resync).
        let reloaded = open();
        let after_restart = ask(
            &reloaded,
            json!({ "op": "settings", "since": 2, "epoch": epoch, "computer": "laptop" }),
        );
        assert_eq!(after_restart["full"], true);
        assert_eq!(
            after_restart["changes"]["aiChatPanel.detailLevel"]["value"],
            4
        );
        assert_eq!(
            after_restart["changes"]["aiChatPanel.statusWording"]["value"],
            "silly"
        );

        // Portable Clanker state keys (voiceDictionary, routingConfig, folders/pins) sync; unknown state keys are rejected.
        let state_push = ask(
            &reloaded,
            json!({
                "op": "settings",
                "computer": "laptop",
                "changes": {
                    "clankerState.voiceDictionary": { "value": { "version": 2, "terms": [{ "term": "clankerd" }] }, "at": 3000 },
                    "clankerState.routingConfig": { "value": { "router_mode": "auto" }, "at": 3000 },
                    "clankerState.projects": { "value": { "version": 1, "projects": [{ "id": "p1", "name": "Clanker", "rootHint": "dev:Clanker-Controller" }] }, "at": 3000 },
                    "clankerState.chatFolders": { "value": [{ "id": "f1", "name": "Work" }], "at": 3000 },
                    "clankerState.pinnedChatIds": { "value": ["c1"], "at": 3000 },
                    "clankerState.favoriteModels": { "value": ["claude-opus-4-6"], "at": 3000 },
                    "clankerState.contacts": { "value": { "version": 1, "contacts": [] }, "at": 3000 },
                    "clankerState.knowledge": { "value": { "repos": [] }, "at": 3000 },
                    "aiChatPanel.acpAgents": { "value": { "opencode": { "command": "/home/dev/bin/opencode" } }, "at": 3000 },
                    "clankerState.unknownSecret": { "value": "nope", "at": 3000 }
                }
            }),
        );
        assert!(state_push["changes"]
            .get("clankerState.voiceDictionary")
            .is_some());
        assert!(state_push["changes"]
            .get("clankerState.routingConfig")
            .is_some());
        assert!(state_push["changes"].get("clankerState.projects").is_some());
        assert!(state_push["changes"]
            .get("clankerState.chatFolders")
            .is_some());
        assert!(state_push["changes"]
            .get("clankerState.pinnedChatIds")
            .is_some());
        assert!(state_push["changes"]
            .get("clankerState.favoriteModels")
            .is_some());
        assert!(state_push["changes"].get("clankerState.contacts").is_some());
        assert!(state_push["changes"]
            .get("clankerState.knowledge")
            .is_some());
        assert!(state_push["changes"].get("aiChatPanel.acpAgents").is_none());
        assert!(state_push["changes"]
            .get("clankerState.unknownSecret")
            .is_none());

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn wip_handoff_put_get_clear_and_delete_work() {
        let (dir, open) = world("wip");
        let shelf = open();
        let base = "a".repeat(40);
        let commit = "b".repeat(40);
        let bundle = b64_encode(b"# v2 git bundle\nfake-pack-bytes");

        assert_eq!(
            ask(&shelf, json!({ "op": "getWip", "id": "c1" }))["found"],
            false
        );

        let put = ask(
            &shelf,
            json!({
                "op": "putWip",
                "id": "c1",
                "base": base,
                "commit": commit,
                "branch": "main",
                "device": "Dev-Laptop",
                "computer": "laptop",
                "files": ["src/app.ts"],
                "skipped": [{ "path": ".env", "reason": "secret" }],
                "bundle": bundle,
                "at": 12345
            }),
        );
        assert_eq!(put["stored"], true);
        assert_eq!(put["commit"], commit);

        let got = ask(&shelf, json!({ "op": "getWip", "id": "c1" }));
        assert_eq!(got["found"], true);
        assert_eq!(got["meta"]["base"], base);
        assert_eq!(got["meta"]["device"], "Dev-Laptop");
        assert_eq!(got["meta"]["files"], json!(["src/app.ts"]));
        assert_eq!(got["bundle"], bundle);

        // Clear removes the WIP snapshot cleanly.
        assert_eq!(
            ask(&shelf, json!({ "op": "clearWip", "id": "c1" }))["cleared"],
            true
        );
        assert_eq!(
            ask(&shelf, json!({ "op": "getWip", "id": "c1" }))["found"],
            false
        );

        // Deleting a chat also removes its stored WIP snapshot.
        let _ = ask(
            &shelf,
            json!({ "op": "add", "id": "c2", "entries": [say("a", "hi")] }),
        );
        let _ = ask(
            &shelf,
            json!({
                "op": "putWip",
                "id": "c2",
                "base": base,
                "commit": commit,
                "bundle": bundle
            }),
        );
        assert_eq!(
            ask(&shelf, json!({ "op": "getWip", "id": "c2" }))["found"],
            true
        );
        assert_eq!(
            ask(&shelf, json!({ "op": "delete", "id": "c2", "n": 1 }))["gone"],
            true
        );
        assert_eq!(
            ask(&shelf, json!({ "op": "getWip", "id": "c2" }))["found"],
            false
        );

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn usage_history_sync_stores_merges_and_dedupes_machines() {
        let (dir, open) = world("usage");
        let shelf = open();

        let empty = ask(&shelf, json!({ "op": "syncUsage" }));
        assert_eq!(empty["machines"].as_array().unwrap().len(), 0);

        let r1 = ask(
            &shelf,
            json!({
                "op": "syncUsage",
                "computer": "laptop-1",
                "device": "dev-laptop",
                "platform": "linux",
                "hash": "h1",
                "updatedAt": 1000,
                "payload": { "ranges": { "30d": { "totals": { "total": 120000 } } } }
            }),
        );
        assert_eq!(r1["machines"].as_array().unwrap().len(), 1);

        let r2 = ask(
            &shelf,
            json!({
                "op": "syncUsage",
                "computer": "desktop-2",
                "device": "Dev-Desktop",
                "platform": "win32",
                "hash": "h2",
                "updatedAt": 2000,
                "payload": { "ranges": { "30d": { "totals": { "total": 80000 } } } }
            }),
        );
        let machines = r2["machines"].as_array().unwrap();
        assert_eq!(machines.len(), 2);
        assert_eq!(machines[0]["device"], "Dev-Desktop");
        assert_eq!(machines[1]["device"], "dev-laptop");

        // Reloading shelf from disk keeps all stored machine snapshots.
        let reloaded = open();
        let r3 = ask(&reloaded, json!({ "op": "syncUsage" }));
        assert_eq!(r3["machines"].as_array().unwrap().len(), 2);

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn settings_long_poll_wakes_immediately_and_z_compresses() {
        let (dir, open) = world("settings-wait-z");
        let shelf = std::sync::Arc::new(open());
        let big_dict: Vec<String> = (0..200)
            .map(|i| format!("custom-engineering-term-{i:04}"))
            .collect();
        let init = ask(
            &shelf,
            json!({
                "op": "settings",
                "computer": "laptop",
                "device": "Dev-Laptop",
                "changes": {
                    "clankerState.voiceDictionary": { "value": big_dict, "at": 1000 }
                }
            }),
        );
        let epoch = init["epoch"].as_str().unwrap().to_owned();
        let rev = init["rev"].as_u64().unwrap();

        // Full fetch with z=true compresses the payload dramatically.
        let zipped = ask(&shelf, json!({ "op": "settings", "z": true }));
        let z_str = zipped["z"].as_str().expect("expected compressed z payload");
        let raw_bytes = decompress_json(z_str).unwrap();
        assert!(
            z_str.len() * 3 < raw_bytes.len(),
            "expected >66% compression"
        );

        // Long-poll wait wakes up immediately (<500ms) when another machine writes a setting.
        let shelf_bg = std::sync::Arc::clone(&shelf);
        let ep_bg = epoch.clone();
        let started = std::time::Instant::now();
        let waiter = thread::spawn(move || {
            ask(
                &shelf_bg,
                json!({
                    "op": "settings",
                    "since": rev,
                    "epoch": ep_bg,
                    "computer": "win",
                    "waitMs": 5000
                }),
            )
        });
        thread::sleep(Duration::from_millis(60));
        ask(
            &shelf,
            json!({
                "op": "settings",
                "computer": "laptop",
                "changes": {
                    "aiChatPanel.detailLevel": { "value": "compact", "at": 2000 }
                }
            }),
        );
        let woke = waiter.join().unwrap();
        let elapsed = started.elapsed();
        assert!(
            elapsed < Duration::from_secs(2),
            "long-poll took too long: {elapsed:?}"
        );
        assert_eq!(woke["delta"], true);
        assert_eq!(
            woke["changes"]["aiChatPanel.detailLevel"]["value"],
            "compact"
        );

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn vault_stores_opaque_ciphertext_with_optimistic_concurrency() {
        let (dir, open) = world("vault");
        let shelf = open();

        // Empty hub reports exists: false.
        let empty = ask(&shelf, json!({ "op": "vault" }));
        assert_eq!(empty["exists"], false);
        assert_eq!(empty["rev"], 0);
        let epoch = empty["epoch"].as_str().unwrap().to_owned();

        // First put with baseRev 0 succeeds and bumps rev to 1.
        let first = ask(
            &shelf,
            json!({
                "op": "vault",
                "computer": "laptop",
                "device": "Dev-Laptop",
                "baseRev": 0,
                "put": {
                    "kdf": "scrypt-32768-8-1",
                    "salt": "c2FsdDE=",
                    "iv": "aXYx",
                    "tag": "dGFnMQ==",
                    "ciphertext": "Y2lwaGVyMQ==",
                    "keyCount": 3
                }
            }),
        );
        assert_eq!(first["exists"], true);
        assert_eq!(first["conflict"], false);
        assert_eq!(first["rev"], 1);
        assert_eq!(first["vault"]["keyCount"], 3);

        // Unchanged poll with matching since+epoch returns tiny unchanged response.
        let unchanged = ask(&shelf, json!({ "op": "vault", "since": 1, "epoch": epoch }));
        assert_eq!(unchanged["unchanged"], true);
        assert!(unchanged.get("vault").is_none());

        // Stale baseRev=0 write fails with conflict and returns latest vault without overwriting.
        let conflict = ask(
            &shelf,
            json!({
                "op": "vault",
                "computer": "win",
                "device": "Dev-Desktop",
                "baseRev": 0,
                "put": {
                    "kdf": "scrypt-32768-8-1",
                    "salt": "c2FsdDE=",
                    "iv": "aXYy",
                    "tag": "dGFnMg==",
                    "ciphertext": "Y2lwaGVyMg==",
                    "keyCount": 4
                }
            }),
        );
        assert_eq!(conflict["conflict"], true);
        assert_eq!(conflict["rev"], 1);
        assert_eq!(conflict["vault"]["ciphertext"], "Y2lwaGVyMQ==");

        // Retry with baseRev=1 succeeds and bumps rev to 2.
        let second = ask(
            &shelf,
            json!({
                "op": "vault",
                "computer": "win",
                "device": "Dev-Desktop",
                "baseRev": 1,
                "put": {
                    "kdf": "scrypt-32768-8-1",
                    "salt": "c2FsdDE=",
                    "iv": "aXYy",
                    "tag": "dGFnMg==",
                    "ciphertext": "Y2lwaGVyMg==",
                    "keyCount": 4
                }
            }),
        );
        assert_eq!(second["conflict"], false);
        assert_eq!(second["rev"], 2);
        assert_eq!(second["vault"]["ciphertext"], "Y2lwaGVyMg==");

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn live_put_and_long_poll_stream_compact_deltas_without_disk_writes() {
        let (dir, open) = world("live");
        let shelf = std::sync::Arc::new(open());

        // Initial poll returns empty active list and establishes epoch + rev.
        let init = ask(
            &shelf,
            json!({ "op": "livePoll", "computer": "laptop", "waitMs": 0 }),
        );
        let epoch = init["epoch"].as_str().unwrap().to_owned();
        let rev0 = init["rev"].as_u64().unwrap();
        assert_eq!(init["active"].as_array().unwrap().len(), 0);

        // Background long-poll from laptop watching chat `c-live`.
        let waiter_shelf = std::sync::Arc::clone(&shelf);
        let waiter_epoch = epoch.clone();
        let waiter = std::thread::spawn(move || {
            let started = std::time::Instant::now();
            let res = waiter_shelf
                .handle(
                    json!({
                        "op": "livePoll",
                        "computer": "laptop",
                        "since": rev0,
                        "epoch": waiter_epoch,
                        "chatId": "c-live",
                        "z": true,
                        "waitMs": 5_000,
                    }),
                    || Ok(()),
                )
                .unwrap();
            (started.elapsed(), res)
        });

        std::thread::sleep(Duration::from_millis(60));

        // Desktop starts a turn with a thought + viewed-image read tool.
        let p1 = ask(
            &shelf,
            json!({
                "op": "livePut",
                "id": "c-live",
                "turnId": "t1",
                "computer": "desktop",
                "device": "Desktop",
                "agent": "gemini",
                "modelLabel": "Gemini Neon High",
                "startedAt": 1000,
                "userText": "Check the screenshot",
                "reset": true,
                "thoughtAppend": { "idx": 0, "offset": 0, "append": "Opening screenshot...", "done": false },
                "steps": [
                    { "idx": 1, "step": { "t": "tl", "o": 0, "id": "call1", "n": "read_file", "c": "shot.png", "dn": false } }
                ]
            }),
        );
        assert!(p1["rev"].as_u64().unwrap() > rev0);

        let (elapsed, woken) = waiter.join().unwrap();
        assert!(
            elapsed < Duration::from_secs(2),
            "livePoll should wake immediately on livePut, took {elapsed:?}"
        );
        assert_eq!(woken["unchanged"], false);
        assert_eq!(woken["active"][0]["id"], "c-live");
        assert_eq!(woken["active"][0]["phase"], "tool");
        assert_eq!(woken["active"][0]["toolName"], "read_file");
        let chat_val = if let Some(packed) = woken["chatZ"].as_str() {
            let raw = decompress_json(packed).unwrap();
            serde_json::from_slice::<Value>(&raw).unwrap()
        } else {
            woken["chat"].clone()
        };
        assert_eq!(chat_val["device"], "Desktop");
        assert_eq!(chat_val["steps"].as_array().unwrap().len(), 2);
        assert_eq!(chat_val["steps"][0]["x"], "Opening screenshot...");

        // Publisher sees ZERO own-computer entries when polling.
        let self_poll = ask(
            &shelf,
            json!({ "op": "livePoll", "computer": "desktop", "chatId": "c-live", "waitMs": 0 }),
        );
        assert_eq!(self_poll["active"].as_array().unwrap().len(), 0);
        assert!(self_poll.get("chat").is_none());

        // Incremental delta appends text, patches step 1 done + thumb, and marks turn done.
        ask(
            &shelf,
            json!({
                "op": "livePut",
                "id": "c-live",
                "turnId": "t1",
                "computer": "desktop",
                "device": "Desktop",
                "thoughtAppend": { "idx": 0, "append": " looks clean!", "done": true, "durationMs": 420 },
                "textAppend": "All good.",
                "steps": [
                    { "idx": 1, "patch": true, "step": { "dn": true, "d": 95, "im": [{ "m": "image/jpeg", "d": "AA==" }] } }
                ],
                "done": true
            }),
        );
        let final_poll = ask(
            &shelf,
            json!({ "op": "livePoll", "computer": "laptop", "chatId": "c-live", "waitMs": 0 }),
        );
        assert_eq!(final_poll["chat"]["text"], "All good.");
        assert_eq!(final_poll["chat"]["done"], true);
        assert_eq!(
            final_poll["chat"]["steps"][0]["x"],
            "Opening screenshot... looks clean!"
        );
        assert_eq!(final_poll["chat"]["steps"][1]["dn"], true);
        assert_eq!(final_poll["chat"]["steps"][1]["im"][0]["d"], "AA==");
        // Pure RAM-only: no files created on disk at all.
        assert!(!dir.exists());
    }

    #[test]
    fn workspace_sync_merges_queues_drafts_scheduler_and_presence_with_long_poll() {
        let (dir, open) = world("workspace-sync");
        let shelf = std::sync::Arc::new(open());
        let init = ask(
            &shelf,
            json!({ "op": "workspacePoll", "computer": "laptop", "waitMs": 0 }),
        );
        let epoch = init["epoch"].as_str().unwrap().to_owned();
        let rev0 = init["rev"].as_u64().unwrap();
        let prev0 = init["presenceRev"].as_u64().unwrap();

        // Spawn a blocking long-poll waiter on laptop.
        let s2 = std::sync::Arc::clone(&shelf);
        let e2 = epoch.clone();
        let waiter = std::thread::spawn(move || {
            let started = std::time::Instant::now();
            let res = ask(
                &s2,
                json!({
                    "op": "workspacePoll",
                    "computer": "laptop",
                    "epoch": e2,
                    "since": rev0,
                    "presenceSince": prev0,
                    "waitMs": 5000,
                    "z": true
                }),
            );
            (started.elapsed(), res)
        });
        std::thread::sleep(Duration::from_millis(40));

        // Desktop pushes a prompt queue (with an attachment), a draft, a scheduled prompt, and typing presence.
        let t0 = crate::state::now_unix_ms();
        let put1 = ask(
            &shelf,
            json!({
                "op": "workspacePut",
                "computer": "desktop",
                "device": "Desktop PC",
                "queues": [{
                    "chatId": "c-work",
                    "paused": false,
                    "pausedAt": t0,
                    "order": ["turn:q1", "turn:q2"],
                    "orderAt": t0,
                    "turns": [
                        {
                            "id": "q1",
                            "text": "Run tests first",
                            "updatedAt": t0,
                            "attachments": [{ "name": "shot.png", "size": 4200, "mimeType": "image/png", "originDevice": "Desktop PC" }]
                        },
                        { "id": "q2", "text": "Fix typo later", "updatedAt": t0 + 1 }
                    ]
                }],
                "drafts": [{ "chatId": "c-work", "text": "Half-typed prompt...", "updatedAt": t0 + 2 }],
                "scheduler": {
                    "order": ["sched_1"],
                    "orderAt": t0 + 3,
                    "tasks": [{
                        "id": "sched_1",
                        "model": "claude",
                        "prompt": "Nightly audit",
                        "dispatchTrigger": "fixed-time",
                        "dispatchTime": "2026-12-30T03:00:00Z",
                        "status": "pending",
                        "createdAt": "2026-12-29T17:00:00Z",
                        "ownerComputer": "desktop",
                        "ownerDevice": "Desktop PC",
                        "updatedAt": t0 + 3
                    }]
                },
                "presence": { "platform": "win32", "chatId": "c-work", "typing": true }
            }),
        );
        assert_eq!(put1["changed"], true);

        let (elapsed, woken) = waiter.join().unwrap();
        assert!(
            elapsed < Duration::from_secs(2),
            "long-poll woke in {elapsed:?}"
        );
        assert_eq!(woken["unchanged"], false);
        let delta = if let Some(packed) = woken["deltaZ"].as_str() {
            serde_json::from_slice::<Value>(&decompress_json(packed).unwrap()).unwrap()
        } else {
            woken["delta"].clone()
        };
        assert_eq!(
            delta["queues"]["c-work"]["turns"]["q1"]["text"],
            "Run tests first"
        );
        assert_eq!(delta["drafts"]["c-work"]["text"], "Half-typed prompt...");
        assert_eq!(delta["scheduler"]["tasks"][0]["prompt"], "Nightly audit");
        assert_eq!(delta["presence"][0]["device"], "Desktop PC");
        assert_eq!(delta["presence"][0]["typing"], true);

        // Phone edits q1 text WITHOUT attachments and cancels q2 (tombstone), plus edits sched_1 prompt.
        ask(
            &shelf,
            json!({
                "op": "workspacePut",
                "computer": "phone-1",
                "device": "iPhone",
                "queues": [{
                    "chatId": "c-work",
                    "turns": [
                        { "id": "q1", "text": "Run ONLY unit tests", "updatedAt": t0 + 1000 },
                        { "id": "q2", "text": "", "deleted": true, "deletedAt": t0 + 1001, "updatedAt": t0 + 1001 }
                    ]
                }],
                "scheduler": {
                    "tasks": [{
                        "id": "sched_1",
                        "prompt": "Nightly audit (skip UI)",
                        "updatedAt": t0 + 1002
                    }]
                }
            }),
        );

        // Stale desktop resend of q2 (older timestamp) must NOT resurrect deleted q2!
        ask(
            &shelf,
            json!({
                "op": "workspacePut",
                "computer": "desktop",
                "device": "Desktop PC",
                "queues": [{
                    "chatId": "c-work",
                    "turns": [{ "id": "q2", "text": "Stale zombie", "updatedAt": t0 + 500 }]
                }]
            }),
        );

        // Reload from disk to prove durable persistence and attachment + owner preservation!
        let reloaded = open();
        let snap = reloaded.workspace_web_snapshot(Some("c-work"), "");
        let turns = snap["queues"]["c-work"]["turns"].as_array().unwrap();
        assert_eq!(turns.len(), 1, "q2 stays tombstoned");
        assert_eq!(turns[0]["id"], "q1");
        assert_eq!(turns[0]["text"], "Run ONLY unit tests");
        assert_eq!(
            turns[0]["attachments"][0]["name"], "shot.png",
            "phone text edit must preserve desktop attachment metadata"
        );
        let sched = snap["scheduler"]["tasks"].as_array().unwrap();
        assert_eq!(sched.len(), 1);
        assert_eq!(sched[0]["prompt"], "Nightly audit (skip UI)");
        assert_eq!(
            sched[0]["ownerComputer"], "desktop",
            "phone edit must preserve execution ownerComputer"
        );

        // Presence-only update must NOT rewrite workspace.json or bump durable rev.
        let rev_before_pres = reloaded.workspace_revs().0;
        ask(
            &reloaded,
            json!({
                "op": "workspacePut",
                "computer": "laptop",
                "device": "Laptop",
                "presence": { "platform": "linux", "chatId": "c-work", "typing": false }
            }),
        );
        assert_eq!(reloaded.workspace_revs().0, rev_before_pres);
        let _ = fs::remove_dir_all(&dir);
    }
}
