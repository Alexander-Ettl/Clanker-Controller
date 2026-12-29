//! This computer's side of having the same chats everywhere (`hub_shelf` is the other one).
//!
//! Only what was said travels: prompts and finished answers, the title and which project it is. What an agent did, its
//! files, sessions, waiting messages and drafts stay where they are.
//!
//! A message is known by who spoke and when, so nobody has to number it and the same one is never there twice. A round
//! compares what the chat file here has with what the hub has and fills the gaps on both sides. Nothing is ever put in
//! the place of a chat: the editor, which alone writes its files, is told which messages to insert where. If it cannot
//! at the moment, the next round says so again.
//!
//! Performance:
//! - Streaming zero-alloc JSON deserialization skips tool/thought payloads (typically >95% of large chats).
//! - An in-memory append-only parse cache verifies unchanged message prefixes via hardware-accelerated CRC32 and parses
//!   only newly appended tail bytes on multi-100MB chats.
//! - Delta `list` (`since`/`epoch`) + in-memory card and mark caches keep idle polls to ~150 bytes and <1 ms.
//! - Single-chat `first`/`ask` calls use 1-RTT `peek` without listing or statting other chats.
//! - Multi-chat sync parses changed files in parallel, batches RPCs (`addMany`/`getMany`) with deflate compression (`z`),
//!   sorts newest-first by real turn timestamp, and fetches large new chats tail-first so latest messages render first.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, TryLockError};
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};

use clanker_core::chat_store::{is_valid_chat_id, write_atomic, write_json_atomic_ref};
use clanker_core::code_transfer as code;
use clanker_core::external_sessions::parse_iso_to_ms;
use clanker_protocol::RpcError;
use flate2::Crc;
use serde::de::{self, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::agent_bridge_events::{b64_decode, b64_encode};
use crate::code_sync::{project_keys, FoldersParams};
use crate::hub_care::ERR_FULL;
use crate::hub_rules::ERR_RULES;
use crate::hub_shelf::{
    compress_json, decompress_json, hash_of, is_chat_id, is_syncable_setting_key, short_hash,
    sum_of, Card, Entry, Known, SettingEntry, SettingUpdate, VaultEnvelope, WipMeta, BATCH,
    ERR_SHELF, MAX_WIP_BUNDLE, METHOD_HUB_SHELF,
};
use crate::nodes::NodeLink;

pub const ERR_OLD_HUB: &str = "SHELF_OLD_HUB";

/// Longer texts are cut. They are pasted files, not words.
const MAX_TEXT: usize = 1024 * 1024;
const CUT: &str = "\n\n… (shortened)";
/// What one answer to the editor may hold, roughly.
const ROOM: usize = 6 * 1024 * 1024;
/// After this a round ends and the editor asks for the next one, so that it can say how far it is.
const ROUND: Duration = Duration::from_secs(12);
/// Large remote-only chats above this hub size or entry count fetch their tail first so newest messages render instantly.
const TAIL_BYTES: u64 = 512 * 1024;
const TAIL_COUNT: usize = 120;
const TAIL_ENTRIES: usize = 24;
/// Files at or above this size are eligible for the incremental append-only parse cache.
const CACHE_MIN_BYTES: usize = 2 * 1024 * 1024;
const PARSE_CACHE_MAX: usize = 12;
const MARK_CACHE_MAX: usize = 512;
const PROJECT_KEYS_TTL: Duration = Duration::from_secs(60);

const TITLE: &str = "title";
const CREATED: &str = "created";
const PROJECT: &str = "project";

type Stamp = (u64, u64);
type MarkCache = HashMap<PathBuf, (Stamp, Mark, String)>;
type ProjectKeysCache = HashMap<PathBuf, (Instant, Option<Value>)>;
type ParsedChat = (LocalChat, Arc<Vec<Said>>);
type PreparsedMap = HashMap<String, Result<ParsedChat, RpcError>>;
type CardListing = (HashMap<String, Card>, Option<String>, Option<u64>);

static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
/// Chat files that could not be read, by their stamp, so that they are not read again and again.
static UNREADABLE: Mutex<BTreeMap<PathBuf, (Stamp, String)>> = Mutex::new(BTreeMap::new());
/// Cached hub card listings per node id, kept current with delta `list { since, epoch }`.
static HUB_CARDS: Mutex<Option<HashMap<String, HubCache>>> = Mutex::new(None);
/// Cached `known/{id}.json` marks keyed by path + file stamp, with precomputed `sum_of(&mark.known)`.
static MARK_CACHE: Mutex<Option<MarkCache>> = Mutex::new(None);
/// Incremental append-only parse cache for large chat files.
static PARSE_CACHE: Mutex<Option<Vec<CachedChat>>> = Mutex::new(None);
/// Short-lived cache of Git project identities so repeated rounds don't respawn `git`.
static PROJECT_KEYS_CACHE: Mutex<Option<ProjectKeysCache>> = Mutex::new(None);
/// In-memory cursor cache for settings delta sync so 2.5s polls do zero disk I/O when unchanged.
static SETTINGS_CURSORS: Mutex<Option<HashMap<(String, PathBuf), LocalSettingsCursor>>> =
    Mutex::new(None);
/// Deduplicates WIP bundle uploads per `(node_id, chat_id) -> snapshot commit` so repeated rounds stay silent.
static UPLOADED_WIP: Mutex<Option<HashMap<(String, String), String>>> = Mutex::new(None);

#[derive(Clone, Default)]
struct HubCache {
    epoch: String,
    rev: u64,
    total: usize,
    cards: HashMap<String, Card>,
}

#[derive(Clone, Copy, Default)]
struct Caps {
    delta: bool,
    peek: bool,
    tail: bool,
    batch: bool,
    z: bool,
    settings: bool,
    settings_wait: bool,
    wip: bool,
    usage: bool,
    vault: bool,
}

impl Caps {
    fn from_welcome(welcome: &Value) -> Self {
        let caps = welcome
            .pointer("/hub/shelfCaps")
            .and_then(Value::as_array)
            .map(|a| a.as_slice())
            .unwrap_or(&[]);
        let has = |name: &str| caps.iter().any(|v| v.as_str() == Some(name));
        Self {
            delta: has("delta"),
            peek: has("peek"),
            tail: has("tail"),
            batch: has("batch"),
            z: has("z"),
            settings: has("settings"),
            settings_wait: has("settingsWait"),
            wip: has("wip"),
            usage: has("usage"),
            vault: has("vault"),
        }
    }
}

fn failed(e: impl std::fmt::Display) -> RpcError {
    RpcError::new(ERR_SHELF, e.to_string())
}

// --- What the editor asks ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalProject {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub root: String,
    /// Nothing of it leaves this computer.
    #[serde(default)]
    pub private: bool,
    /// No longer in the list. Its chats go along, but nothing new is put into its folder.
    #[serde(default)]
    pub removed: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfParams {
    pub node_id: String,
    /// The editor's folder with `chats` and `projects`.
    pub session_dir: PathBuf,
    #[serde(default)]
    pub device: String,
    #[serde(default)]
    pub projects: Vec<LocalProject>,
    /// Folders, names or ids of projects that must not leave this computer (`never_send`).
    #[serde(default)]
    pub never_send: Vec<String>,
    /// The window closes and will not take anything any more.
    #[serde(default)]
    pub leaving: bool,
    /// Chats that the editor could not write lately.
    #[serde(default)]
    pub skip: Vec<String>,
    /// Somebody waits for news of this chat, so the round is only about it.
    #[serde(default)]
    pub first: Option<String>,
    /// Only tells whether this chat went on elsewhere. Nothing is sent or written.
    #[serde(default)]
    pub ask: Option<String>,
    /// Stage new marks on disk and return a path (`markFile`) instead of sending huge `mark` maps over IPC.
    #[serde(default)]
    pub compact_marks: bool,
}

fn plain(path: &str) -> String {
    let path = path.replace('\\', "/").to_lowercase();
    path.trim_end_matches('/').to_owned()
}

/// The folder itself or one in it.
fn within(dir: &str, of: &str) -> bool {
    let (dir, of) = (plain(dir), plain(of));
    !of.is_empty() && (dir == of || dir.starts_with(&format!("{of}/")))
}

impl ShelfParams {
    fn state(&self) -> PathBuf {
        self.session_dir.join("chat-sync")
    }
    /// The editor puts an empty file here when the user deletes a chat, also while nothing else runs.
    fn deletions(&self) -> PathBuf {
        self.state().join("deleted")
    }
    fn mark_file(&self, id: &str) -> PathBuf {
        self.state().join("known").join(format!("{id}.json"))
    }
    /// Which computer this is. Its name does not say: two can have the same.
    fn computer(&self) -> Result<String, RpcError> {
        let file = self.state().join("computer");
        if let Some(known) = fs::read_to_string(&file).ok().filter(|id| !id.is_empty()) {
            return Ok(known);
        }
        let id = crate::auth::Token::generate().map_err(failed)?.expose()[..16].to_owned();
        write_atomic(&file, id.as_bytes()).map_err(failed)?;
        Ok(id)
    }
    fn is_private(&self, chat: &LocalChat) -> bool {
        let (project, root) = (chat.project_id.as_str(), chat.project_root.as_str());
        let known = self.projects.iter().find(|p| p.id == project);
        let never = |of: &str| self.never_send.iter().any(|p| within(of, p));
        chat.private
            || chat.is_private
            || never(project)
            || never(root)
            || known.is_some_and(|p| self.stays(p))
            || self.in_private_folder(root)
            // A project nobody knows any more may have been a private one.
            || !project.is_empty() && known.is_none()
    }
    fn named_private(&self, project: &LocalProject) -> bool {
        let never = |of: &str| self.never_send.iter().any(|p| within(of, p));
        project.private || never(&project.id) || never(&project.name) || never(&project.root)
    }
    fn in_private_folder(&self, dir: &str) -> bool {
        let mut private = self.projects.iter().filter(|p| self.named_private(p));
        private.any(|p| within(dir, &p.root))
    }
    /// Nothing of this project leaves the computer, so nothing from elsewhere is put into it either.
    fn stays(&self, project: &LocalProject) -> bool {
        self.named_private(project) || self.in_private_folder(&project.root)
    }
}

/// What this computer and the hub have in common.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Mark {
    /// Which hub. What is in common with one says nothing about another.
    node: String,
    /// The hub's list up to this number is here.
    n: u64,
    /// The checksum of all the hub had when only a part of it came here. The user can delete it although the rest is missing.
    part_of: String,
    known: Known,
    /// Size and time of the chat file when it was read last, so that an unchanged one is not read again.
    stamp: Stamp,
    /// It is private or runs on a hub, by the rules that said so.
    stays: String,
    /// Deleted elsewhere, with that number: whether it may go here too.
    goes: Option<(u64, bool)>,
    /// How the others recognise its project.
    project: Value,
}

// --- Zero-allocation lenient streaming parser for local chat files ----------------------------------

/// Reads a JSON string, silently skipping any non-string value without allocating.
#[derive(Debug, Default)]
struct LenientString(String);

impl<'de> Deserialize<'de> for LenientString {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = LenientString;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(LenientString(v.to_owned()))
            }
            fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
                Ok(LenientString(v))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(LenientString::default())
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(LenientString::default())
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(LenientString::default())
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(LenientString::default())
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(LenientString::default())
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(LenientString::default())
            }
            fn visit_some<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
                LenientString::deserialize(d)
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(LenientString::default())
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(LenientString::default())
            }
        }
        deserializer.deserialize_any(V)
    }
}

/// Reads an optional JSON string (`Some` iff the JSON value is a string).
#[derive(Debug, Default)]
struct OptString(Option<String>);

impl<'de> Deserialize<'de> for OptString {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = OptString;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(OptString(Some(v.to_owned())))
            }
            fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
                Ok(OptString(Some(v)))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(OptString(None))
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(OptString(None))
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(OptString(None))
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(OptString(None))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(OptString(None))
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(OptString(None))
            }
            fn visit_some<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
                OptString::deserialize(d)
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(OptString(None))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(OptString(None))
            }
        }
        deserializer.deserialize_any(V)
    }
}

/// Reads a JSON boolean (`true` iff the JSON value is literally `true`).
#[derive(Debug, Default)]
struct LenientBool(bool);

impl<'de> Deserialize<'de> for LenientBool {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = LenientBool;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_bool<E: de::Error>(self, v: bool) -> Result<Self::Value, E> {
                Ok(LenientBool(v))
            }
            fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
                Ok(LenientBool(false))
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(LenientBool(false))
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(LenientBool(false))
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(LenientBool(false))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(LenientBool(false))
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(LenientBool(false))
            }
            fn visit_some<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
                LenientBool::deserialize(d)
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(LenientBool(false))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(LenientBool(false))
            }
        }
        deserializer.deserialize_any(V)
    }
}

/// True iff the JSON value is a non-empty array (without allocating its elements).
#[derive(Debug, Default)]
struct NonEmptyArray(bool);

impl<'de> Deserialize<'de> for NonEmptyArray {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = NonEmptyArray;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                let mut any = false;
                while seq.next_element::<IgnoredAny>()?.is_some() {
                    any = true;
                }
                Ok(NonEmptyArray(any))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(NonEmptyArray(false))
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(NonEmptyArray(false))
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(NonEmptyArray(false))
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(NonEmptyArray(false))
            }
            fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
                Ok(NonEmptyArray(false))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(NonEmptyArray(false))
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(NonEmptyArray(false))
            }
            fn visit_some<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
                NonEmptyArray::deserialize(d)
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(NonEmptyArray(false))
            }
        }
        deserializer.deserialize_any(V)
    }
}

/// True iff `turnQueue.turns` is a non-empty array (without allocating queue items).
#[derive(Debug, Default)]
struct HasTurns(bool);

impl<'de> Deserialize<'de> for HasTurns {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = HasTurns;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut has = false;
                while let Some(key) = map.next_key::<String>()? {
                    if key == "turns" {
                        has = map.next_value::<NonEmptyArray>()?.0;
                    } else {
                        let _ = map.next_value::<IgnoredAny>()?;
                    }
                }
                Ok(HasTurns(has))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(HasTurns(false))
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(HasTurns(false))
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(HasTurns(false))
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(HasTurns(false))
            }
            fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
                Ok(HasTurns(false))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(HasTurns(false))
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(HasTurns(false))
            }
            fn visit_some<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
                HasTurns::deserialize(d)
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(HasTurns(false))
            }
        }
        deserializer.deserialize_any(V)
    }
}

/// Reads an array of strings (keeping only string elements, ignoring anything else).
#[derive(Debug, Default)]
struct AttachmentNames(Vec<String>);

impl<'de> Deserialize<'de> for AttachmentNames {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = AttachmentNames;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                let mut out = Vec::new();
                while let Some(item) = seq.next_element::<OptString>()? {
                    if let Some(s) = item.0 {
                        out.push(file_name(&s).to_owned());
                    }
                }
                Ok(AttachmentNames(out))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(AttachmentNames::default())
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(AttachmentNames::default())
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(AttachmentNames::default())
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(AttachmentNames::default())
            }
            fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
                Ok(AttachmentNames::default())
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(AttachmentNames::default())
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(AttachmentNames::default())
            }
            fn visit_some<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
                AttachmentNames::deserialize(d)
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(AttachmentNames::default())
            }
        }
        deserializer.deserialize_any(V)
    }
}

/// True iff the JSON value is NOT `null`.
#[derive(Debug, Default)]
struct NotNull(bool);

impl<'de> Deserialize<'de> for NotNull {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = NotNull;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(NotNull(false))
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(NotNull(false))
            }
            fn visit_some<D: Deserializer<'de>>(self, d: D) -> Result<Self::Value, D::Error> {
                let _ = IgnoredAny::deserialize(d)?;
                Ok(NotNull(true))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(NotNull(true))
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(NotNull(true))
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(NotNull(true))
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(NotNull(true))
            }
            fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
                Ok(NotNull(true))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(NotNull(true))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(NotNull(true))
            }
        }
        deserializer.deserialize_any(V)
    }
}

/// One spoken (`user` / `assistant`) message extracted while streaming through `messages`.
#[derive(Debug, Default, Clone)]
struct LocalMessage {
    index: usize,
    tool_steps: usize,
    role: String,
    text: String,
    at: Option<String>,
    agent: Option<String>,
    model_id: Option<String>,
    model_label: Option<String>,
    role_name: Option<String>,
    from: Option<String>,
    interrupted: bool,
    auto: bool,
    background: bool,
    scheduled: bool,
    compact: bool,
    checkpoint: bool,
    in_progress: bool,
    growing: bool,
    from_others: bool,
    attachment_names: Vec<String>,
    elsewhere: Value,
}

enum ParsedMsg {
    Spoken(Box<LocalMessage>),
    Other { is_tool: bool, in_progress: bool },
}

impl<'de> Deserialize<'de> for ParsedMsg {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = ParsedMsg;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a message object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut msg = LocalMessage::default();
                let mut role_known = false;
                let mut is_spoken = false;
                let mut is_tool = false;
                while let Some(key) = map.next_key::<Cow<'de, str>>()? {
                    // Fast path: once we know this is a tool/thought message (>95% of large chats),
                    // skip every field except `inProgress` without any heap allocation.
                    if role_known && !is_spoken {
                        if key.as_ref() == "inProgress" {
                            msg.in_progress = map.next_value::<LenientBool>()?.0;
                        } else {
                            let _ = map.next_value::<IgnoredAny>()?;
                        }
                        continue;
                    }
                    match key.as_ref() {
                        "role" => {
                            let r = map.next_value::<LenientString>()?.0;
                            role_known = true;
                            is_spoken = r == "user" || r == "assistant";
                            is_tool = r == "tool";
                            if is_spoken {
                                msg.role = r;
                            }
                        }
                        "text" => msg.text = map.next_value::<LenientString>()?.0,
                        "at" => msg.at = map.next_value::<OptString>()?.0,
                        "agent" => msg.agent = map.next_value::<OptString>()?.0,
                        "modelId" => msg.model_id = map.next_value::<OptString>()?.0,
                        "modelLabel" => msg.model_label = map.next_value::<OptString>()?.0,
                        "roleName" => msg.role_name = map.next_value::<OptString>()?.0,
                        "from" => msg.from = map.next_value::<OptString>()?.0,
                        "interrupted" => msg.interrupted = map.next_value::<LenientBool>()?.0,
                        "auto" => msg.auto = map.next_value::<LenientBool>()?.0,
                        "background" => msg.background = map.next_value::<LenientBool>()?.0,
                        "scheduled" => msg.scheduled = map.next_value::<LenientBool>()?.0,
                        "compact" => msg.compact = map.next_value::<LenientBool>()?.0,
                        "checkpoint" => msg.checkpoint = map.next_value::<LenientBool>()?.0,
                        "inProgress" => msg.in_progress = map.next_value::<LenientBool>()?.0,
                        "growing" => msg.growing = map.next_value::<LenientBool>()?.0,
                        "fromOthers" => msg.from_others = map.next_value::<LenientBool>()?.0,
                        "attachments" => {
                            msg.attachment_names = map.next_value::<AttachmentNames>()?.0
                        }
                        "elsewhere" => msg.elsewhere = map.next_value::<Value>()?,
                        _ => {
                            let _ = map.next_value::<IgnoredAny>()?;
                        }
                    }
                }
                if is_spoken {
                    Ok(ParsedMsg::Spoken(Box::new(msg)))
                } else {
                    Ok(ParsedMsg::Other {
                        is_tool,
                        in_progress: msg.in_progress,
                    })
                }
            }
        }
        deserializer.deserialize_map(V)
    }
}

#[derive(Debug, Default, Clone)]
struct ParsedMessages {
    spoken: Vec<LocalMessage>,
    total_len: usize,
    any_in_progress: bool,
    leading_tools: usize,
}

impl<'de> Deserialize<'de> for ParsedMessages {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = ParsedMessages;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a messages array")
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                let mut out = ParsedMessages::default();
                let mut idx = 0usize;
                while let Some(item) = seq.next_element::<ParsedMsg>()? {
                    match item {
                        ParsedMsg::Spoken(mut msg) => {
                            msg.index = idx;
                            if msg.in_progress {
                                out.any_in_progress = true;
                            }
                            out.spoken.push(*msg);
                        }
                        ParsedMsg::Other {
                            is_tool,
                            in_progress,
                        } => {
                            if in_progress {
                                out.any_in_progress = true;
                            }
                            if is_tool {
                                if let Some(last) = out.spoken.last_mut() {
                                    last.tool_steps += 1;
                                } else {
                                    out.leading_tools += 1;
                                }
                            }
                        }
                    }
                    idx += 1;
                }
                out.total_len = idx;
                Ok(out)
            }
        }
        deserializer.deserialize_seq(V)
    }
}

/// The fields of a local chat file that matter for sync. Non-spoken message payloads are never allocated.
#[derive(Debug, Default, Clone)]
struct LocalChat {
    id: String,
    title: String,
    custom_title: bool,
    created_at: Value,
    model_id: Value,
    project_id: String,
    project_root: String,
    private: bool,
    is_private: bool,
    has_place: bool,
    has_queued_turns: bool,
    draft_non_empty: bool,
    has_draft_attachments: bool,
    messages: ParsedMessages,
    /// Exact byte span `[msg_start..msg_end]` of the `messages` JSON array on disk, when known.
    msg_span: Option<(usize, usize)>,
}

impl<'de> Deserialize<'de> for LocalChat {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = LocalChat;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a chat object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut chat = LocalChat::default();
                while let Some(key) = map.next_key::<Cow<'de, str>>()? {
                    match key.as_ref() {
                        "id" => chat.id = map.next_value::<LenientString>()?.0,
                        "title" => chat.title = map.next_value::<LenientString>()?.0,
                        "customTitle" => chat.custom_title = map.next_value::<LenientBool>()?.0,
                        "createdAt" => chat.created_at = map.next_value::<Value>()?,
                        "modelId" => chat.model_id = map.next_value::<Value>()?,
                        "projectId" => chat.project_id = map.next_value::<LenientString>()?.0,
                        "projectRoot" => chat.project_root = map.next_value::<LenientString>()?.0,
                        "private" => chat.private = map.next_value::<LenientBool>()?.0,
                        "isPrivate" => chat.is_private = map.next_value::<LenientBool>()?.0,
                        "place" => chat.has_place = map.next_value::<NotNull>()?.0,
                        "turnQueue" => chat.has_queued_turns = map.next_value::<HasTurns>()?.0,
                        "draft" => {
                            let s = map.next_value::<LenientString>()?.0;
                            chat.draft_non_empty = !s.trim().is_empty();
                        }
                        "draftAttachments" => {
                            chat.has_draft_attachments = map.next_value::<NonEmptyArray>()?.0;
                        }
                        "messages" => chat.messages = map.next_value::<ParsedMessages>()?,
                        _ => {
                            let _ = map.next_value::<IgnoredAny>()?;
                        }
                    }
                }
                Ok(chat)
            }
        }
        deserializer.deserialize_map(V)
    }
}

/// Also used to sanitize untrusted hub entry bodies in `offer()`.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct WireMessage {
    role: LenientString,
    text: LenientString,
    at: OptString,
    agent: OptString,
    model_id: OptString,
    model_label: OptString,
    role_name: OptString,
    from: OptString,
    interrupted: LenientBool,
    auto: LenientBool,
    background: LenientBool,
    scheduled: LenientBool,
    from_others: LenientBool,
}

impl WireMessage {
    fn is_spoken(&self) -> bool {
        self.role.0 == "user" || self.role.0 == "assistant"
    }
    fn body(&self) -> Value {
        build_body(
            &self.role.0,
            &self.text.0,
            self.at.0.as_deref(),
            self.agent.0.as_deref(),
            self.model_id.0.as_deref(),
            self.model_label.0.as_deref(),
            self.role_name.0.as_deref(),
            self.from.0.as_deref(),
            self.auto.0,
            self.background.0,
            self.scheduled.0,
            self.from_others.0,
            self.interrupted.0,
        )
    }
}

#[allow(clippy::too_many_arguments)]
fn build_body(
    role: &str,
    text_str: &str,
    at: Option<&str>,
    agent: Option<&str>,
    model_id: Option<&str>,
    model_label: Option<&str>,
    role_name: Option<&str>,
    from: Option<&str>,
    auto: bool,
    background: bool,
    scheduled: bool,
    from_others: bool,
    interrupted: bool,
) -> Value {
    let said = if text_str.len() > MAX_TEXT + CUT.len() {
        let end = (0..=MAX_TEXT)
            .rev()
            .find(|i| text_str.is_char_boundary(*i))
            .unwrap_or(0);
        let mut s = String::with_capacity(end + CUT.len());
        s.push_str(&text_str[..end]);
        s.push_str(CUT);
        s
    } else {
        text_str.to_owned()
    };
    let mut body = Map::new();
    body.insert("role".into(), role.into());
    body.insert("text".into(), said.into());
    for (name, value) in [
        ("at", at),
        ("agent", agent),
        ("modelId", model_id),
        ("modelLabel", model_label),
        ("roleName", role_name),
        ("from", from),
    ] {
        if let Some(v) = value {
            body.insert(name.into(), v.into());
        }
    }
    for (name, value) in [
        ("auto", auto),
        ("background", background),
        ("scheduled", scheduled),
        // What a guest asked for keeps asking before it does anything.
        ("fromOthers", from_others),
    ] {
        if value {
            body.insert(name.into(), true.into());
        }
    }
    if interrupted {
        body.insert("interrupted".into(), true.into());
        // The real reason would make that computer go on with it by itself.
        body.insert("interruptionReason".into(), "other_computer".into());
    }
    body.into()
}

/// A prompt or an answer in the file.
#[derive(Debug, Clone)]
struct Said {
    index: usize,
    /// When its prompt was sent, or a moment after the one before if a clock was wrong. Answers come after their prompt.
    place: (u64, bool),
    key: String,
    body: Value,
    hash: String,
    from: Value,
    /// Finished, and not only a note for the agent on this computer.
    goes: bool,
}

impl LocalMessage {
    fn body(&self) -> Value {
        build_body(
            &self.role,
            &self.text,
            self.at.as_deref(),
            self.agent.as_deref(),
            self.model_id.as_deref(),
            self.model_label.as_deref(),
            self.role_name.as_deref(),
            self.from.as_deref(),
            self.auto,
            self.background,
            self.scheduled,
            self.from_others,
            self.interrupted,
        )
    }
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn when(at: Option<&str>) -> Option<u64> {
    let at = at?;
    let fraction = at.split_once('.').map_or("", |(_, rest)| rest);
    let digits: String = fraction
        .chars()
        .take_while(char::is_ascii_digit)
        .chain("000".chars())
        .take(3)
        .collect();
    Some(parse_iso_to_ms(at)? + digits.parse::<u64>().ok()?)
}

fn file_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or_default()
}

#[derive(Clone)]
struct SaidAcc {
    turn: u64,
    dated: bool,
    used: HashSet<String>,
    taken: HashSet<String>,
    max_suffix: HashMap<String, u32>,
}

impl SaidAcc {
    fn with_capacity(cap: usize) -> Self {
        Self {
            turn: 0,
            dated: true,
            used: HashSet::with_capacity(cap),
            taken: HashSet::new(),
            max_suffix: HashMap::new(),
        }
    }
}

/// Converts spoken messages into `Said` entries in O(M) time (using a HashMap for same-timestamp suffixes).
fn extract_said(
    spoken: &[LocalMessage],
    device: &str,
    computer: &str,
    index_offset: usize,
    acc: &mut SaidAcc,
    out: &mut Vec<Said>,
) {
    let given = |m: &LocalMessage| {
        m.elsewhere["key"]
            .as_str()
            .filter(|k| is_message(k))
            .map(str::to_owned)
    };
    for m in spoken {
        if let Some(k) = given(m) {
            acc.used.insert(k);
        }
    }
    for message in spoken {
        let prompt = message.role == "user";
        if prompt {
            acc.turn = when(message.at.as_deref()).unwrap_or(0).max(acc.turn + 1);
            acc.dated = true;
        }
        // An answer without a time is not finished: when the chat is opened, it gets one. Very old chats have none at
        // all, and a question without its answer helps nobody.
        acc.dated &= message.compact || when(message.at.as_deref()).is_some();
        let body = message.body();
        let hash = hash_of(&body);
        let who = if prompt { "u" } else { "a" };
        let key = given(message).filter(|key| acc.taken.insert(key.clone()));
        let key = key.unwrap_or_else(|| {
            let base = match message.at.as_deref().unwrap_or_default() {
                _ if message.compact => format!("!{}", message.index + index_offset),
                "" => format!("{who}~{hash}"),
                at => format!("{who}|{}", at.chars().take(40).collect::<String>()),
            };
            // O(1) lookup of highest `#NNN` suffix previously assigned to `base`.
            let first = acc.max_suffix.get(&base).map_or(2, |&n| n + 1);
            if first > 2 {
                acc.used.insert(base.clone());
            }
            let mut chosen = base.clone();
            if !acc.used.insert(chosen.clone()) {
                for n in first.. {
                    let cand = format!("{base}#{n:03}");
                    if acc.used.insert(cand.clone()) {
                        chosen = cand;
                        break;
                    }
                }
            }
            chosen
        });
        // Update `max_suffix` for O(1) lookup on future collisions (including keys from `elsewhere`).
        if let Some((b, num_str)) = key.rsplit_once('#') {
            if let Ok(num) = num_str.parse::<u32>() {
                let entry = acc.max_suffix.entry(b.to_owned()).or_insert(0);
                if num > *entry {
                    *entry = num;
                }
            }
        }
        let from = if message.elsewhere.is_object() {
            let mut from = message.elsewhere.clone();
            from.as_object_mut().map(|from| from.remove("key"));
            from
        } else {
            json!({
                "device": device,
                "computer": computer,
                "steps": message.tool_steps,
                "files": message.attachment_names,
            })
        };
        out.push(Said {
            index: message.index + index_offset,
            place: (acc.turn, !prompt),
            key,
            body,
            hash,
            from,
            goes: acc.dated
                && !message.in_progress
                && !message.growing
                && !message.compact
                && !message.checkpoint,
        });
    }
}

impl LocalChat {
    #[cfg(test)]
    fn said(&self, device: &str, computer: &str) -> Vec<Said> {
        let mut out = Vec::with_capacity(self.messages.spoken.len());
        let mut acc = SaidAcc::with_capacity(self.messages.spoken.len());
        extract_said(
            &self.messages.spoken,
            device,
            computer,
            0,
            &mut acc,
            &mut out,
        );
        out
    }

    fn is_running(&self) -> bool {
        self.messages.any_in_progress
    }

    /// Messages that were not sent yet.
    fn waits(&self) -> bool {
        self.has_queued_turns || self.draft_non_empty || self.has_draft_attachments
    }

    /// Empty when the chat has none, or when the user cleared it.
    fn title(&self) -> Value {
        json!({ "title": self.title, "customTitle": self.custom_title })
    }
}

// --- Incremental append-only parse cache for large chat files ---------------------------------------

struct CachedChat {
    file: PathBuf,
    stamp: Stamp,
    device: String,
    computer: String,
    msg_start: usize,
    settled_end: usize,
    prefix_crc: u32,
    boundary: Vec<u8>,
    meta: LocalChat,
    settled_msg_count: usize,
    said: Arc<Vec<Said>>,
    acc: SaidAcc,
    any_in_progress: bool,
}

/// Exact JSON array closing-bracket finder starting just after `[` (or at an interior top-level comma/bracket
/// where array depth is 1 and not inside a string). Respects JSON strings and backslash escapes.
fn find_array_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut depth: i32 = 1;
    let mut in_str = false;
    let mut i = start;
    while i < bytes.len() {
        let b = bytes[i];
        if in_str {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == b'"' {
                in_str = false;
            }
        } else {
            match b {
                b'"' => in_str = true,
                b'[' => depth += 1,
                b']' => {
                    depth -= 1;
                    if depth == 0 {
                        return Some(i);
                    }
                }
                _ => {}
            }
        }
        i += 1;
    }
    None
}

/// Locates `"messages":[` (first 4 KB) and its EXACT matching closing `]` via `find_array_end`,
/// verified by checking that the shell around `[]` parses cleanly as a `LocalChat`.
fn locate_messages_span_slice(raw: &[u8]) -> Option<(usize, usize, LocalChat)> {
    const NEEDLE: &[u8] = b"\"messages\":[";
    let head_lim = raw.len().min(4096);
    let pos = raw[..head_lim]
        .windows(NEEDLE.len())
        .position(|w| w == NEEDLE)?;
    let msg_start = pos + NEEDLE.len();
    let msg_end = find_array_end(raw, msg_start)?;
    let tail_slice = &raw[msg_end + 1..];
    let mut shell = Vec::with_capacity(msg_start + 2 + tail_slice.len());
    shell.extend_from_slice(&raw[..msg_start]);
    shell.push(b']');
    shell.extend_from_slice(tail_slice);
    let chat = serde_json::from_slice::<LocalChat>(&shell).ok()?;
    (!chat.id.is_empty()).then_some((msg_start, msg_end, chat))
}

/// Streaming header+tail reader for large files: avoids allocating a 100+ MB `Vec<u8>` on incremental append checks!
fn try_incremental_cached(
    file: &Path,
    stamp: Stamp,
    device: &str,
    computer: &str,
) -> Option<ParsedChat> {
    // 1. Exact stamp hit: file didn't change on disk at all -> 0 bytes read, 0 ms CRC!
    {
        let guard = crate::hub::lock(&PARSE_CACHE);
        let c = guard.as_ref().and_then(|list| {
            list.iter()
                .find(|c| c.file == file && c.device == device && c.computer == computer)
        })?;
        if c.stamp == stamp {
            return Some((c.meta.clone(), Arc::clone(&c.said)));
        }
    }
    // 2. File changed: check if it's a pure append by reading only head (4 KB), tail (64 KB),
    //    and streaming CRC32 over `[msg_start..settled_end]` in a reusable 256 KB buffer (no 118 MB allocation!).
    let snap = {
        let guard = crate::hub::lock(&PARSE_CACHE);
        guard.as_ref().and_then(|list| {
            list.iter()
                .find(|c| {
                    c.file == file
                        && c.device == device
                        && c.computer == computer
                        && !c.any_in_progress
                })
                .map(|c| {
                    (
                        c.msg_start,
                        c.settled_end,
                        c.prefix_crc,
                        c.boundary.clone(),
                        c.settled_msg_count,
                        Arc::clone(&c.said),
                        c.acc.clone(),
                    )
                })
        })
    }?;
    let (msg_start, settled_end, expected_crc, boundary, settled_msg_count, prev_said, mut acc) =
        snap;
    let file_len = stamp.0 as usize;
    if file_len <= settled_end + 1 {
        return None;
    }
    let mut f = fs::File::open(file).ok()?;
    let head_len = file_len.min(4096);
    let mut head = vec![0u8; head_len];
    f.read_exact(&mut head).ok()?;
    const NEEDLE: &[u8] = b"\"messages\":[";
    let pos = head.windows(NEEDLE.len()).position(|w| w == NEEDLE)?;
    if pos + NEEDLE.len() != msg_start {
        return None;
    }
    // Read boundary + tail bytes from `settled_end - boundary.len()` to EOF (if tail <= 2 MB, else fallback to full).
    let tail_from = settled_end.saturating_sub(boundary.len());
    let tail_total = file_len.saturating_sub(tail_from);
    if tail_total > 2 * 1024 * 1024 {
        return None;
    }
    f.seek(SeekFrom::Start(tail_from as u64)).ok()?;
    let mut tail_buf = vec![0u8; tail_total];
    f.read_exact(&mut tail_buf).ok()?;
    let rel_settled = settled_end - tail_from;
    if tail_buf[..rel_settled] != boundary[..] {
        return None;
    }
    if !matches!(tail_buf.get(rel_settled), Some(b',') | Some(b']')) {
        return None;
    }
    // Find the EXACT closing `]` of `messages` starting right at `rel_settled` (array depth = 1).
    let rel_msg_end = find_array_end(&tail_buf, rel_settled)?;
    let after = &tail_buf[rel_msg_end + 1..];
    let mut shell_buf = Vec::with_capacity(msg_start + 2 + after.len());
    shell_buf.extend_from_slice(&head[..msg_start]);
    shell_buf.push(b']');
    shell_buf.extend_from_slice(after);
    let mut shell = serde_json::from_slice::<LocalChat>(&shell_buf).ok()?;
    if shell.id.is_empty() {
        return None;
    }
    let msg_end = tail_from + rel_msg_end;
    if msg_end < settled_end {
        return None;
    }
    // Stream CRC32 over `[msg_start..settled_end]` using a reusable 256 KB buffer (zero 100 MB alloc!).
    f.seek(SeekFrom::Start(msg_start as u64)).ok()?;
    let mut crc = Crc::new();
    let mut rem = settled_end - msg_start;
    let mut chunk = vec![0u8; 256 * 1024];
    while rem > 0 {
        let want = rem.min(chunk.len());
        f.read_exact(&mut chunk[..want]).ok()?;
        crc.update(&chunk[..want]);
        rem -= want;
    }
    if crc.sum() != expected_crc {
        return None;
    }
    let appended = if rel_msg_end > rel_settled && tail_buf[rel_settled] == b',' {
        &tail_buf[rel_settled + 1..rel_msg_end]
    } else {
        &[][..]
    };
    let tail: ParsedMessages = if appended.is_empty() {
        ParsedMessages::default()
    } else {
        let mut wrapped = Vec::with_capacity(appended.len() + 2);
        wrapped.push(b'[');
        wrapped.extend_from_slice(appended);
        wrapped.push(b']');
        serde_json::from_slice(&wrapped)
            .or_else(|_| serde_json::from_slice(&whole_characters(&wrapped)))
            .ok()?
    };
    let mut said = (*prev_said).clone();
    if tail.leading_tools > 0 {
        if let Some(last) = said.last_mut() {
            if last.from["computer"] == json!(computer) {
                let prev = last.from["steps"].as_u64().unwrap_or(0);
                last.from["steps"] = json!(prev + tail.leading_tools as u64);
            }
        }
    }
    extract_said(
        &tail.spoken,
        device,
        computer,
        settled_msg_count,
        &mut acc,
        &mut said,
    );
    let new_total = settled_msg_count + tail.total_len;
    shell.messages.total_len = new_total;
    shell.messages.any_in_progress = tail.any_in_progress;
    shell.msg_span = Some((msg_start, msg_end));
    let said_arc = Arc::new(said);
    if !tail.any_in_progress {
        if rel_msg_end > rel_settled {
            crc.update(&tail_buf[rel_settled..rel_msg_end]);
        }
        let b_start = rel_msg_end.saturating_sub(64);
        let new_boundary = tail_buf[b_start..rel_msg_end].to_vec();
        let updated = CachedChat {
            file: file.to_path_buf(),
            stamp,
            device: device.to_owned(),
            computer: computer.to_owned(),
            msg_start,
            settled_end: msg_end,
            prefix_crc: crc.sum(),
            boundary: new_boundary,
            meta: shell.clone(),
            settled_msg_count: new_total,
            said: Arc::clone(&said_arc),
            acc,
            any_in_progress: false,
        };
        let mut guard = crate::hub::lock(&PARSE_CACHE);
        let list = guard.get_or_insert_with(Vec::new);
        list.retain(|c| c.file != file);
        list.push(updated);
    }
    Some((shell, said_arc))
}

fn crc32_of(bytes: &[u8]) -> u32 {
    let mut crc = Crc::new();
    crc.update(bytes);
    crc.sum()
}

fn parse_chat_and_said(
    file: &Path,
    stamp: Stamp,
    device: &str,
    computer: &str,
) -> Result<ParsedChat, RpcError> {
    let known = crate::hub::lock(&UNREADABLE).get(file).cloned();
    if let Some((_, problem)) = known.filter(|(then, _)| *then == stamp) {
        return Err(failed(problem));
    }
    if stamp.0 as usize >= CACHE_MIN_BYTES {
        if let Some(hit) = try_incremental_cached(file, stamp, device, computer) {
            return Ok(hit);
        }
    }
    let raw = fs::read(file).map_err(failed)?;
    let mut chat: LocalChat = serde_json::from_slice(&raw)
        .or_else(|_| serde_json::from_slice(&whole_characters(&raw)))
        .map_err(|e| {
            clanker_core::log_line!("clankerd: a chat cannot be shared: {}: {e}", file.display());
            crate::hub::lock(&UNREADABLE).insert(file.to_path_buf(), (stamp, e.to_string()));
            failed(e)
        })?;
    let mut said = Vec::with_capacity(chat.messages.spoken.len());
    let mut acc = SaidAcc::with_capacity(chat.messages.spoken.len());
    extract_said(
        &chat.messages.spoken,
        device,
        computer,
        0,
        &mut acc,
        &mut said,
    );
    // Free raw spoken vec now that `said` is extracted (saves RAM in cache & return value).
    chat.messages.spoken.clear();
    chat.messages.spoken.shrink_to_fit();
    let said_arc = Arc::new(said);
    // Populate append-only cache only for truly large chats (>= 2 MB) that benefit from skipping full re-parses.
    if raw.len() >= CACHE_MIN_BYTES && !chat.messages.any_in_progress {
        if let Some((msg_start, msg_end, _)) = locate_messages_span_slice(&raw) {
            if msg_end > msg_start {
                chat.msg_span = Some((msg_start, msg_end));
                let prefix = &raw[msg_start..msg_end];
                let prefix_crc = crc32_of(prefix);
                let b_len = prefix.len().min(64);
                let boundary = prefix[prefix.len() - b_len..].to_vec();
                let entry = CachedChat {
                    file: file.to_path_buf(),
                    stamp,
                    device: device.to_owned(),
                    computer: computer.to_owned(),
                    msg_start,
                    settled_end: msg_end,
                    prefix_crc,
                    boundary,
                    meta: chat.clone(),
                    settled_msg_count: chat.messages.total_len,
                    said: Arc::clone(&said_arc),
                    acc,
                    any_in_progress: false,
                };
                let mut guard = crate::hub::lock(&PARSE_CACHE);
                let list = guard.get_or_insert_with(Vec::new);
                list.retain(|c| c.file != file);
                if list.len() >= PARSE_CACHE_MAX {
                    list.remove(0);
                }
                list.push(entry);
            }
        }
    }
    Ok((chat, said_arc))
}

/// Where each new message belongs, as its place in the finished list: after everything that was said before it.
fn places(said: &[Said], len: usize, new: &mut [Entry]) -> Vec<usize> {
    // The name decides last, and with it the time: every computer has to find the same order.
    let place = |entry: &Entry| (entry.turn, entry.body["role"] == "assistant");
    new.sort_by(|a, b| (place(a), &a.key).cmp(&(place(b), &b.key)));
    let before = |entry: &Entry| {
        let next = said
            .iter()
            .rposition(|s| (s.place, &s.key) <= (place(entry), &entry.key))
            .map_or(0, |i| i + 1);
        // The steps of the message before stay with it.
        said.get(next).map_or(len, |s| s.index)
    };
    new.iter()
        .enumerate()
        .map(|(i, entry)| before(entry) + i)
        .collect()
}

fn is_message(key: &str) -> bool {
    key.starts_with(['u', 'a']) && key[1..].starts_with(['|', '~'])
}

fn stamp_of(file: &Path) -> Option<Stamp> {
    let meta = fs::metadata(file).ok()?;
    let at = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    Some((meta.len(), at.as_millis() as u64))
}

// --- Cached Mark I/O --------------------------------------------------------------------------------

fn read_mark_cached(file: &Path) -> Option<(Mark, String)> {
    let stamp = stamp_of(file)?;
    {
        let guard = crate::hub::lock(&MARK_CACHE);
        if let Some((s, m, sum)) = guard.as_ref().and_then(|map| map.get(file)) {
            if *s == stamp {
                return Some((m.clone(), sum.clone()));
            }
        }
    }
    let mark: Mark = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    let sum = sum_of(&mark.known);
    let mut guard = crate::hub::lock(&MARK_CACHE);
    let map = guard.get_or_insert_with(HashMap::new);
    if map.len() >= MARK_CACHE_MAX && !map.contains_key(file) {
        map.clear();
    }
    map.insert(file.to_path_buf(), (stamp, mark.clone(), sum.clone()));
    Some((mark, sum))
}

fn put_mark_cache(file: &Path, mark: &Mark) {
    if let Some(stamp) = stamp_of(file) {
        let sum = sum_of(&mark.known);
        let mut guard = crate::hub::lock(&MARK_CACHE);
        let map = guard.get_or_insert_with(HashMap::new);
        if map.len() >= MARK_CACHE_MAX && !map.contains_key(file) {
            map.clear();
        }
        map.insert(file.to_path_buf(), (stamp, mark.clone(), sum));
    }
}

fn drop_mark_cache(file: &Path) {
    if let Some(map) = crate::hub::lock(&MARK_CACHE).as_mut() {
        map.remove(file);
    }
}

/// Decodes either raw `"entries"` or compressed `"entriesZ"` from a hub response.
fn decode_entries(answer: &Value) -> Result<Vec<Entry>, RpcError> {
    if let Some(packed) = answer["entriesZ"].as_str() {
        let raw = decompress_json(packed)?;
        return serde_json::from_slice(&raw).map_err(failed);
    }
    serde_json::from_value(answer["entries"].clone()).map_err(failed)
}

fn decode_get_many(answer: &Value) -> Result<Vec<Value>, RpcError> {
    if let Some(packed) = answer["resultsZ"].as_str() {
        let raw = decompress_json(packed)?;
        return serde_json::from_slice(&raw).map_err(failed);
    }
    serde_json::from_value(answer["results"].clone()).map_err(failed)
}

// --- One round --------------------------------------------------------------------------------------

struct PendingUpload {
    id: String,
    title: String,
    entries: Vec<Entry>,
    more: bool,
    now_mark: Mark,
    old_mark: Mark,
    there_n: u64,
}

struct Round<'l> {
    p: &'l ShelfParams,
    link: &'l mut NodeLink,
    caps: Caps,
    /// Which project of this computer is which everywhere, asked of Git only when needed.
    keys: Option<Vec<(String, Value)>>,
    folders: HashMap<String, Option<Value>>,
    /// Per-round caches for `code::head_commit` and `code::has_commit` (avoids 200+ git spawns during initial sync!).
    heads: HashMap<String, Option<String>>,
    commits: HashMap<(String, String), bool>,
    sent: usize,
    new_chats: usize,
    arrived: Vec<Value>,
    /// How much that is. The editor takes no answer over 16 MB.
    weight: usize,
    gone: Vec<Value>,
    /// The chat this is about right now, for whoever reads of a problem.
    title: String,
    /// Why the hub takes nothing, such as a full disk: this round only brings.
    closed: Option<RpcError>,
    computer: String,
    /// Changes when what is private changes.
    rules: String,
    /// Prefetched `getMany` responses for this round.
    prefetched: HashMap<String, (Card, BTreeMap<String, Entry>, bool, bool)>,
    /// Pending small uploads batched into `addMany` RPCs.
    upload_batch: Vec<PendingUpload>,
    upload_batch_bytes: usize,
}

/// What the hub has of a chat.
#[derive(Default)]
struct There {
    n: u64,
    known: Known,
    entries: BTreeMap<String, Entry>,
    /// The entries are all there are.
    all: bool,
    /// True when only the newest tail + metadata was fetched for instant rendering.
    tail_only: bool,
    /// Full hub card checksum (needed for `part_of` when `tail_only`).
    card_sum: String,
    project: Value,
    /// It was deleted a moment ago.
    gone: bool,
}

impl Round<'_> {
    fn ask(&mut self, params: Value) -> Result<Value, RpcError> {
        self.link.call(METHOD_HUB_SHELF, params)
    }

    fn blank(&self) -> Mark {
        Mark {
            node: self.p.node_id.clone(),
            ..Mark::default()
        }
    }

    fn mark_with_sum(&self, id: &str) -> (Mark, String) {
        match read_mark_cached(&self.p.mark_file(id)) {
            Some((mark, sum)) if mark.node == self.p.node_id => (mark, sum),
            _ => {
                let m = self.blank();
                let s = sum_of(&m.known);
                (m, s)
            }
        }
    }

    fn mark(&self, id: &str) -> Mark {
        self.mark_with_sum(id).0
    }

    fn keep(&self, id: &str, mark: &Mark) -> Result<(), RpcError> {
        let file = self.p.mark_file(id);
        write_json_atomic_ref(&file, mark).map_err(failed)?;
        put_mark_cache(&file, mark);
        Ok(())
    }

    fn forget(&self, id: &str) -> Result<(), RpcError> {
        let file = self.p.mark_file(id);
        drop_mark_cache(&file);
        match fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(failed(e)),
            _ => Ok(()),
        }
    }

    fn get(&mut self, id: &str, after: u64) -> Result<(Card, BTreeMap<String, Entry>), RpcError> {
        let (mut last, mut entries) = (after, BTreeMap::new());
        loop {
            let answer = self.ask(json!({
                "op": "get",
                "id": id,
                "after": last,
                "z": self.caps.z,
            }))?;
            let some = decode_entries(&answer)?;
            let before = last;
            for entry in some {
                last = last.max(entry.n);
                if entry.gone {
                    entries.clear();
                } else {
                    entries.insert(entry.key.clone(), entry);
                }
            }
            if answer["more"] != true || last == before {
                let card: Card = serde_json::from_value(answer["card"].clone()).unwrap_or_default();
                return Ok((card, entries));
            }
        }
    }

    fn get_tail(
        &mut self,
        id: &str,
        last_n: usize,
    ) -> Result<(Card, BTreeMap<String, Entry>, bool), RpcError> {
        let answer = self.ask(json!({
            "op": "tail",
            "id": id,
            "last": last_n,
            "z": self.caps.z,
        }))?;
        let some = decode_entries(&answer)?;
        let mut entries = BTreeMap::new();
        for entry in some {
            if !entry.gone {
                entries.insert(entry.key.clone(), entry);
            }
        }
        let card: Card = serde_json::from_value(answer["card"].clone()).unwrap_or_default();
        let more = answer["more"] == true;
        Ok((card, entries, more))
    }

    /// Prefetches a batch of remote-only or changed chats in ONE compressed `getMany` RPC.
    fn prefetch_many(&mut self, items: Vec<Value>) -> Result<(), RpcError> {
        if items.is_empty() || !self.caps.batch {
            return Ok(());
        }
        let answer = self.ask(json!({
            "op": "getMany",
            "items": items,
            "z": self.caps.z,
        }))?;
        let results = decode_get_many(&answer)?;
        for item in results {
            if item["error"].is_string() {
                continue;
            }
            let Some(id) = item["id"].as_str().map(str::to_owned) else {
                continue;
            };
            let card: Card = serde_json::from_value(item["card"].clone()).unwrap_or_default();
            let raw_entries: Vec<Entry> =
                serde_json::from_value(item["entries"].clone()).unwrap_or_default();
            let more = item["more"] == true;
            let is_tail = item["tail"] == true;
            let mut map = BTreeMap::new();
            for entry in raw_entries {
                if entry.gone {
                    map.clear();
                } else {
                    map.insert(entry.key.clone(), entry);
                }
            }
            self.prefetched.insert(id, (card, map, more, is_tail));
        }
        Ok(())
    }

    /// Usually only the end of the list is asked for. If that does not explain what the hub has, all of it is.
    fn there(&mut self, id: &str, mark: &Mark, card: &Card) -> Result<There, RpcError> {
        let hashes = |entries: &BTreeMap<String, Entry>| -> Known {
            entries
                .iter()
                .map(|(key, entry)| (key.clone(), hash_of(&entry.body)))
                .collect()
        };
        let project = |entries: &BTreeMap<String, Entry>| {
            let new = entries.get(PROJECT).map(|entry| entry.body.clone());
            new.unwrap_or_else(|| mark.project.clone())
        };
        // Check if this chat was already prefetched in a `getMany` or `peek` batch!
        if let Some((mut now, mut entries, more, is_tail)) = self.prefetched.remove(id) {
            if is_tail && mark.n == 0 {
                return Ok(There {
                    n: now.n,
                    known: hashes(&entries),
                    project: project(&entries),
                    entries,
                    all: !more,
                    tail_only: more,
                    card_sum: now.sum,
                    gone: now.gone,
                });
            }
            if !is_tail {
                // If `more == true`, resume from the highest `n` already fetched instead of re-downloading from 0.
                if more {
                    if let Some(last_n) = entries.values().map(|e| e.n).max() {
                        let (rest_card, rest_entries) = self.get(id, last_n)?;
                        now = rest_card;
                        entries.extend(rest_entries);
                    }
                }
                if mark.n > 0 && now.n >= mark.n {
                    let mut known = mark.known.clone();
                    known.extend(hashes(&entries));
                    if sum_of(&known) == now.sum {
                        return Ok(There {
                            n: now.n,
                            known,
                            project: project(&entries),
                            entries,
                            all: false,
                            tail_only: false,
                            card_sum: now.sum,
                            gone: false,
                        });
                    }
                } else if mark.n == 0 {
                    return Ok(There {
                        n: now.n,
                        known: hashes(&entries),
                        project: project(&entries),
                        entries,
                        all: true,
                        tail_only: false,
                        card_sum: now.sum,
                        gone: now.gone,
                    });
                }
            }
        }
        if mark.n > 0 && card.n >= mark.n {
            let (now, entries) = if card.n == mark.n {
                (card.clone(), BTreeMap::new()) // nothing new there
            } else {
                self.get(id, mark.n)?
            };
            let mut known = mark.known.clone();
            known.extend(hashes(&entries));
            if sum_of(&known) == now.sum {
                return Ok(There {
                    n: now.n,
                    known,
                    project: project(&entries),
                    entries,
                    all: false,
                    tail_only: false,
                    card_sum: now.sum,
                    gone: false,
                });
            }
        }
        let (now, entries) = self.get(id, 0)?;
        Ok(There {
            n: now.n,
            known: hashes(&entries),
            project: project(&entries),
            entries,
            all: true,
            tail_only: false,
            card_sum: now.sum,
            gone: now.gone,
        })
    }

    fn keys(&mut self) -> &[(String, Value)] {
        let projects = &self.p.projects;
        self.keys.get_or_insert_with(|| {
            let now = Instant::now();
            let mut cached_found = Vec::new();
            let mut uncached_dirs = Vec::new();
            {
                let guard = crate::hub::lock(&PROJECT_KEYS_CACHE);
                for p in projects.iter().filter(|p| !p.root.is_empty()) {
                    let dir = PathBuf::from(&p.root);
                    if let Some((at, val)) = guard.as_ref().and_then(|m| m.get(&dir)) {
                        if now.duration_since(*at) < PROJECT_KEYS_TTL {
                            if let Some(v) = val {
                                cached_found.push((p.id.clone(), v.clone()));
                            }
                            continue;
                        }
                    }
                    uncached_dirs.push((p.id.clone(), dir));
                }
            }
            if !uncached_dirs.is_empty() {
                let dirs: Vec<PathBuf> = uncached_dirs.iter().map(|(_, d)| d.clone()).collect();
                let found = project_keys(&FoldersParams { dirs });
                let found = found["projects"].as_array().cloned().unwrap_or_default();
                let mut guard = crate::hub::lock(&PROJECT_KEYS_CACHE);
                let map = guard.get_or_insert_with(HashMap::new);
                for (pid, dir) in uncached_dirs {
                    let key = found.iter().find(|f| f["dir"] == json!(dir)).cloned();
                    map.insert(dir, (now, key.clone()));
                    if let Some(k) = key {
                        cached_found.push((pid, k));
                    }
                }
            }
            cached_found
        })
    }

    /// How the others can recognise a project of this computer.
    fn project_there(&mut self, id: &str) -> Option<Value> {
        let name = self.p.projects.iter().find(|p| p.id == id)?.name.clone();
        let (_, key) = self.keys().iter().find(|(of, _)| of == id)?;
        Some(json!({ "key": key["project"], "origin": key["origin"], "name": name }))
    }

    /// The project here that is the same as `there`. Several folders can hold it; then its address on the internet
    /// decides, then the name. A guess would run agents in the wrong folder, so without a clear answer there is none.
    fn project_here(&mut self, there: &Value) -> Option<LocalProject> {
        if !there["key"].is_string() {
            return None;
        }
        let listed = self
            .p
            .projects
            .iter()
            .filter(|p| !p.removed && !self.p.stays(p));
        let listed: HashSet<String> = listed.map(|p| p.id.clone()).collect();
        let same: Vec<(String, Value)> = self
            .keys()
            .iter()
            .filter(|(id, k)| k["project"] == there["key"] && listed.contains(id))
            .cloned()
            .collect();
        let origin = &there["origin"];
        let exact: Vec<_> = same
            .iter()
            .filter(|(_, k)| origin.is_string() && k["origin"] == *origin)
            .collect();
        let fits: Vec<_> = if exact.is_empty() {
            same.iter()
                .filter(|(_, k)| origin.is_null() || k["origin"].is_null())
                .collect()
        } else {
            exact
        };
        let of = |id: &str| self.p.projects.iter().find(|p| p.id == id);
        let named: Vec<_> = fits
            .iter()
            .filter_map(|(id, _)| of(id))
            .filter(|p| there["name"] == json!(p.name))
            .collect();
        match (named.as_slice(), fits.as_slice()) {
            ([one], _) => Some((*one).clone()),
            ([], [(id, _)]) => of(id).cloned(),
            _ => None, // several copies of it: the person chooses
        }
    }

    fn folder(&mut self, dir: &str) -> Option<Value> {
        if let Some(known) = self.folders.get(dir) {
            return known.clone();
        }
        let state = code::folder_state(Path::new(dir));
        self.folders.insert(dir.to_owned(), state.clone());
        state
    }

    /// Snapshots secret-filtered uncommitted edits and uploads a tiny delta bundle to the hub shelf.
    /// Never fails the chat sync round: any error simply leaves `code["wip"]` absent.
    fn maybe_upload_wip(&mut self, chat_id: &str, dir: &str, code_state: &mut Value) {
        if !self.caps.wip || !code_state.is_object() {
            return;
        }
        let changed = code_state["changed"].as_u64().unwrap_or(0);
        let cache_key = (self.p.node_id.clone(), chat_id.to_owned());
        if changed == 0 {
            let had = {
                let mut guard = crate::hub::lock(&UPLOADED_WIP);
                guard.as_mut().and_then(|m| m.remove(&cache_key)).is_some()
            };
            if had {
                let _ = self.ask(json!({ "op": "clearWip", "id": chat_id }));
            }
            return;
        }
        let Ok(root) = code::repo_root(Path::new(dir)) else {
            return;
        };
        let Ok(snap) = code::snapshot_to_send(&root, "Clanker: WIP handoff") else {
            return;
        };
        let Some(head) = snap.head.as_deref().filter(|h| code::is_commit_id(h)) else {
            return;
        };
        if snap.commit == head {
            if !snap.skipped.is_empty() {
                code_state["wipSkipped"] = json!(snap.skipped);
            }
            return;
        }
        let already = {
            let guard = crate::hub::lock(&UPLOADED_WIP);
            guard
                .as_ref()
                .and_then(|m| m.get(&cache_key))
                .is_some_and(|c| c == &snap.commit)
        };
        if already {
            code_state["wip"] = json!({
                "commit": snap.commit,
                "base": head,
                "skipped": snap.skipped,
            });
            return;
        }
        let Ok(Some(bundle_path)) =
            code::create_bundle(&root, &[snap.commit.as_str()], &[head.to_owned()])
        else {
            return;
        };
        let raw = fs::read(&bundle_path);
        let _ = fs::remove_file(&bundle_path);
        let Ok(raw) = raw else {
            return;
        };
        if raw.is_empty() || raw.len() > MAX_WIP_BUNDLE {
            return;
        }
        let files: Vec<String> = code_state["files"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        let req = json!({
            "op": "putWip",
            "id": chat_id,
            "base": head,
            "commit": snap.commit,
            "branch": snap.branch,
            "device": self.p.device,
            "computer": self.computer,
            "files": files,
            "skipped": snap.skipped,
            "bundle": b64_encode(&raw),
            "at": crate::state::now_unix_ms(),
        });
        if self.ask(req).is_ok() {
            {
                let mut guard = crate::hub::lock(&UPLOADED_WIP);
                let map = guard.get_or_insert_with(HashMap::new);
                if map.len() >= 256 {
                    map.clear();
                }
                map.insert(cache_key, snap.commit.clone());
            }
            code_state["wip"] = json!({
                "commit": snap.commit,
                "base": head,
                "bytes": raw.len() as u64,
                "skipped": snap.skipped,
            });
        }
    }

    fn head_commit_cached(&mut self, dir: &str) -> Option<String> {
        if let Some(known) = self.heads.get(dir) {
            return known.clone();
        }
        let head = code::head_commit(Path::new(dir));
        self.heads.insert(dir.to_owned(), head.clone());
        head
    }

    fn has_commit_cached(&mut self, dir: &str, commit: &str) -> bool {
        let key = (dir.to_owned(), commit.to_owned());
        if let Some(&known) = self.commits.get(&key) {
            return known;
        }
        let has = code::has_commit(Path::new(dir), commit);
        self.commits.insert(key, has);
        has
    }

    /// Flushes any queued small chat uploads in a single compressed `addMany` RPC.
    fn flush_uploads(&mut self, problems: &mut Vec<Value>) -> Result<(), RpcError> {
        if self.upload_batch.is_empty() {
            return Ok(());
        }
        let batch = std::mem::take(&mut self.upload_batch);
        self.upload_batch_bytes = 0;
        let items: Vec<Value> = batch
            .iter()
            .map(|u| json!({ "id": u.id, "entries": u.entries, "more": u.more }))
            .collect();
        let params = if self.caps.z {
            let raw = serde_json::to_vec(&items).map_err(failed)?;
            if let Some(packed) = compress_json(&raw) {
                json!({ "op": "addMany", "itemsZ": packed })
            } else {
                json!({ "op": "addMany", "items": items })
            }
        } else {
            json!({ "op": "addMany", "items": items })
        };
        let answer = match self.ask(params) {
            Ok(ans) => ans,
            Err(e) if e.code == ERR_FULL || e.code == ERR_RULES => {
                self.closed = Some(e);
                for mut u in batch {
                    u.now_mark.stamp = (0, 0);
                    if u.now_mark != u.old_mark {
                        let _ = self.keep(&u.id, &u.now_mark);
                    }
                }
                return Ok(());
            }
            Err(e) => return Err(e),
        };
        let results = answer["results"]
            .as_array()
            .ok_or_else(|| failed("invalid addMany response"))?;
        for (u, res) in batch.into_iter().zip(results.iter()) {
            if let Some(err) = res["error"].as_str() {
                problems.push(json!({ "title": u.title, "text": err }));
                continue;
            }
            if res["gone"] == true {
                continue;
            }
            let card: Card = serde_json::from_value(res["card"].clone()).map_err(failed)?;
            let mut now = u.now_mark;
            for entry in u.entries {
                now.known.insert(entry.key, hash_of(&entry.body));
            }
            now.n = if card.sum == sum_of(&now.known) {
                card.n
            } else {
                u.there_n
            };
            if u.there_n == 0 {
                self.new_chats += 1;
            }
            self.sent += 1;
            if now != u.old_mark {
                self.keep(&u.id, &now)?;
            }
        }
        Ok(())
    }

    /// Brings one chat into line. `card`: what the hub has of it. `preparsed`: optional parallel-parsed `(chat, said)`.
    fn one(
        &mut self,
        id: &str,
        file: Option<(&Path, Stamp)>,
        card: Option<&Card>,
        preparsed: Option<Result<ParsedChat, RpcError>>,
        problems: &mut Vec<Value>,
    ) -> Result<(), RpcError> {
        let Some((file, stamp)) = file else {
            let Some(card) = card.filter(|card| !card.gone) else {
                return self.forget(id);
            };
            if self.p.leaving {
                return Ok(());
            }
            // For large remote-only chats, fetch only the newest tail first so latest messages render immediately.
            let large_remote = self.caps.tail
                && !self.prefetched.contains_key(id)
                && (card.bytes > TAIL_BYTES || card.count > TAIL_COUNT);
            let there = if large_remote {
                let (now, entries, more) = self.get_tail(id, TAIL_ENTRIES)?;
                let known: Known = entries
                    .iter()
                    .map(|(k, e)| (k.clone(), hash_of(&e.body)))
                    .collect();
                let project = entries
                    .get(PROJECT)
                    .map(|e| e.body.clone())
                    .unwrap_or(Value::Null);
                There {
                    n: now.n,
                    known,
                    entries,
                    all: !more,
                    tail_only: more,
                    card_sum: now.sum,
                    project,
                    gone: now.gone,
                }
            } else {
                self.there(id, &self.blank(), card)?
            };
            if there.gone {
                return Ok(());
            }
            let full_sum = if there.card_sum.is_empty() {
                sum_of(&there.known)
            } else {
                there.card_sum.clone()
            };
            let all = Mark {
                n: there.n,
                known: there.known.clone(),
                project: there.project.clone(),
                ..self.blank()
            };
            let some = Mark {
                part_of: full_sum,
                ..self.blank()
            };
            return self.offer(id, None, (0, 0), &there, Vec::new(), [all, some]);
        };
        let (mark, mark_sum) = self.mark_with_sum(id);
        if stamp == mark.stamp {
            let in_line = match card {
                None => mark.n == 0,
                Some(card) => !card.gone && card.n == mark.n && card.sum == mark_sum,
            };
            if mark.stays == self.rules || mark.stays.is_empty() && in_line {
                return Ok(());
            }
            // Still open, or something waits in it.
            if let (Some((n, goes)), Some(card)) = (mark.goes, card) {
                if card.gone && card.n == n {
                    if goes {
                        self.offer_gone(id, stamp);
                    }
                    return Ok(());
                }
            }
        }
        let (chat, said) = match preparsed {
            Some(res) => res?,
            None => parse_chat_and_said(file, stamp, &self.p.device, &self.computer)?,
        };
        self.title = chat.title.clone();
        if chat.id != id || chat.has_place || self.p.is_private(&chat) {
            let stays = self.rules.clone();
            return self.keep(
                id,
                &Mark {
                    stamp,
                    stays,
                    ..mark
                },
            );
        }
        let (mark, there) = match card {
            Some(card) if card.gone => {
                // A deletion is always newer than what was in common. If not, the hub is an older copy of itself.
                let new = card.n <= mark.n
                    || said
                        .iter()
                        .any(|s| s.goes && mark.known.get(&s.key) != Some(&s.hash));
                if !new {
                    let goes = !chat.waits() && !chat.is_running();
                    if goes {
                        self.offer_gone(id, stamp);
                    }
                    let goes = Some((card.n, goes));
                    return self.keep(
                        id,
                        &Mark {
                            stamp,
                            goes,
                            ..mark
                        },
                    );
                }
                // It went on here, so it is there again for everybody, with all its words.
                (self.blank(), There::default())
            }
            Some(card) => {
                let there = self.there(id, &mark, card)?;
                if there.gone {
                    return Ok(()); // the next round sees that it is deleted
                }
                (mark, there)
            }
            None => (self.blank(), There::default()),
        };
        self.fill(id, &chat, &said, mark, there, stamp, problems)
    }

    #[allow(clippy::too_many_arguments)]
    fn fill(
        &mut self,
        id: &str,
        chat: &LocalChat,
        said: &[Said],
        mark: Mark,
        mut there: There,
        stamp: Stamp,
        problems: &mut Vec<Value>,
    ) -> Result<(), RpcError> {
        // Who changed it last? What both had in common says so. Without that nothing here is given up.
        // An older line than what was in common is no change either: then the hub lost something.
        let old = |key: &str| {
            let entry = there.entries.get(key).filter(|_| there.all);
            entry.is_some_and(|entry| entry.n <= mark.n)
        };
        let goes = |key: &str, hash: &str| match there.known.get(key) {
            None => true,
            Some(theirs) if theirs == hash => false,
            Some(_) => mark.known.get(key).is_none_or(|known| known != hash) || old(key),
        };
        let mut send: Vec<Entry> = Vec::new();
        let title = chat.title();
        let title_hash = hash_of(&title);
        // One that was cleared is news. One that never was is not.
        let titled = !chat.title.is_empty() || mark.known.contains_key(TITLE);
        if titled && goes(TITLE, &title_hash) {
            send.push(Entry {
                key: TITLE.into(),
                body: title,
                ..Entry::default()
            });
        }
        let words = said.iter().filter(|s| s.goes && goes(&s.key, &s.hash));
        let words: Vec<Entry> = words
            .map(|s| Entry {
                key: s.key.clone(),
                turn: s.place.0,
                body: s.body.clone(),
                from: s.from.clone(),
                ..Entry::default()
            })
            .collect();
        let has_words = said.iter().any(|s| s.goes);
        send.extend(words);
        if !has_words {
            send.clear(); // an empty page is nobody's business
        } else {
            if !there.known.contains_key(CREATED) {
                let body = json!({ "createdAt": chat.created_at, "modelId": chat.model_id });
                send.push(Entry {
                    key: CREATED.into(),
                    body,
                    ..Entry::default()
                });
            }
            if !there.known.contains_key(PROJECT) {
                if let Some(body) = self.project_there(&chat.project_id) {
                    there.project = body.clone();
                    send.push(Entry {
                        key: PROJECT.into(),
                        body,
                        ..Entry::default()
                    });
                }
            }
        }
        // How the code stood after the last words.
        let last = said.iter().rev().find(|s| s.goes).map(|s| s.key.as_str());
        let root = chat.project_root.clone();
        if let Some(entry) = send.iter_mut().find(|e| Some(e.key.as_str()) == last) {
            if !root.is_empty() && entry.from["computer"] == json!(self.computer) {
                let mut state = self.folder(&root).unwrap_or_default();
                self.maybe_upload_wip(id, &root, &mut state);
                entry.from["code"] = state;
            }
        }

        // What is there and not here.
        let here: HashMap<&str, &Said> = said.iter().map(|s| (s.key.as_str(), s)).collect();
        let sending: HashSet<&str> = send.iter().map(|e| e.key.as_str()).collect();
        let missing: Vec<String> = there
            .known
            .iter()
            .filter(|(key, hash)| {
                let mine = match key.as_str() {
                    TITLE => Some(&title_hash),
                    key if is_message(key) => here.get(key).map(|s| &s.hash),
                    _ => return false,
                };
                mine != Some(*hash) && !sending.contains(key.as_str())
            })
            .map(|(key, _)| key.clone())
            .collect();
        if !there.all && missing.iter().any(|key| !there.entries.contains_key(key)) {
            // It was here before and is gone from the file.
            (_, there.entries) = self.get(id, 0)?;
        }

        let mut now = Mark {
            stamp,
            ..self.blank()
        };
        // In common is what is the same on both sides, and what only the hub has to know.
        now.known = there.known.clone();
        for key in &missing {
            match mark.known.get(key) {
                Some(old) => now.known.insert(key.clone(), old.clone()),
                None => now.known.remove(key),
            };
        }
        now.project = there.project.clone();

        // Batch pure uploads (no missing remote entries) into `addMany` when the hub supports batching!
        if self.caps.batch && !send.is_empty() && missing.is_empty() && self.closed.is_none() {
            let est: usize = send.iter().map(approx_entry_len).sum();
            if est < BATCH / 2 {
                if self.upload_batch_bytes + est > BATCH && !self.upload_batch.is_empty() {
                    self.flush_uploads(problems)?;
                }
                if self.closed.is_none() {
                    self.upload_batch_bytes += est;
                    self.upload_batch.push(PendingUpload {
                        id: id.to_owned(),
                        title: chat.title.clone(),
                        entries: send,
                        more: there.n > 0,
                        now_mark: now,
                        old_mark: mark,
                        there_n: there.n,
                    });
                    return Ok(());
                }
            }
        }

        let mut sent = None;
        if !send.is_empty() && self.closed.is_none() {
            match self.send(id, send, &mut now.known, there.n > 0) {
                // Deleted elsewhere in this moment. The next round decides with all that is here.
                Ok(None) => return Ok(()),
                Ok(card) => sent = card,
                Err(e) if e.code == ERR_FULL || e.code == ERR_RULES => self.closed = Some(e),
                Err(e) => return Err(e),
            }
        }
        // With somebody else there too, the next round asks for what they said.
        let up_to = |known: &Known| match &sent {
            Some(card) if card.sum == sum_of(known) => card.n,
            _ => there.n,
        };
        now.n = up_to(&now.known);
        if self.closed.is_some() {
            now.stamp = (0, 0); // tried again when there is room
        }
        if !missing.is_empty() {
            let mut all = now.clone();
            for key in &missing {
                all.known.extend(
                    there
                        .known
                        .get_key_value(key)
                        .map(|(k, h)| (k.clone(), h.clone())),
                );
            }
            all.n = up_to(&all.known);
            all.stamp = (0, 0);
            now.n = mark.n;
            now.stamp = (0, 0);
            now.part_of = mark.part_of.clone();
            let part_of = match &sent {
                Some(card) => card.sum.clone(),
                None => sum_of(&there.known),
            };
            let some = Mark {
                part_of,
                ..now.clone()
            };
            if !self.p.leaving && !chat.is_running() {
                self.offer(id, Some((chat, said)), stamp, &there, missing, [all, some])?;
            }
        }
        if now != mark {
            self.keep(id, &now)?;
        }
        Ok(())
    }

    /// `more`: the hub has a part of this chat already. None: it was deleted there before all of this arrived.
    fn send(
        &mut self,
        id: &str,
        send: Vec<Entry>,
        known: &mut Known,
        mut more: bool,
    ) -> Result<Option<Card>, RpcError> {
        let was_new = !more;
        let mut card = Card::default();
        let mut rest = send.into_iter().peekable();
        while rest.peek().is_some() {
            let (mut some, mut size) = (Vec::new(), 0);
            while let Some(entry) = rest.peek() {
                size += approx_entry_len(entry);
                if size > BATCH && !some.is_empty() {
                    break;
                }
                some.extend(rest.next());
            }
            let params = if self.caps.z {
                let raw = serde_json::to_vec(&some).map_err(failed)?;
                if let Some(packed) = compress_json(&raw) {
                    json!({ "op": "add", "id": id, "entriesZ": packed, "more": more })
                } else {
                    json!({ "op": "add", "id": id, "entries": some, "more": more })
                }
            } else {
                json!({ "op": "add", "id": id, "entries": some, "more": more })
            };
            let answer = self.ask(params)?;
            if answer["gone"] == true {
                return Ok(None);
            }
            more = true;
            for entry in some {
                known.insert(entry.key, hash_of(&entry.body));
            }
            card = serde_json::from_value(answer["card"].clone()).map_err(failed)?;
        }
        if was_new {
            self.new_chats += 1;
        }
        self.sent += 1;
        Ok(Some(card))
    }

    /// Tells the editor what to insert. `stamp`: the file this was made for. If it was saved since, the places are wrong.
    /// The marks say what is in common once it is saved: all of it, or only a part. The editor notes it then.
    fn offer(
        &mut self,
        id: &str,
        here: Option<(&LocalChat, &[Said])>,
        stamp: Stamp,
        there: &There,
        mut missing: Vec<String>,
        [all, mut some]: [Mark; 2],
    ) -> Result<(), RpcError> {
        let is_new_chat = here.is_none();
        if is_new_chat {
            missing = there.known.keys().cloned().collect();
        }
        let none = LocalChat::default();
        let (chat, said) = here.unwrap_or((&none, &[]));
        let index: HashMap<&str, usize> = said.iter().map(|s| (s.key.as_str(), s.index)).collect();
        let (mut new, mut change) = (Vec::new(), Vec::new());
        for entry in missing.iter().filter_map(|key| there.entries.get(key)) {
            if !is_message(&entry.key) {
                continue;
            }
            // The hub has no say in more than the words: an unfinished answer would be gone on with here.
            let read = serde_json::from_value::<WireMessage>(entry.body.clone());
            let Some(message) = read.ok().filter(WireMessage::is_spoken) else {
                continue;
            };
            let body = message.body();
            match index.get(entry.key.as_str()) {
                Some(at) => change.push((&entry.key, json!({ "at": at, "message": body }))),
                None => new.push(Entry {
                    body,
                    ..entry.clone()
                }),
            }
        }
        let title = missing
            .iter()
            .any(|key| key == TITLE)
            .then(|| there.entries.get(TITLE).map(|entry| &entry.body))
            .flatten();
        if let Some(title) = title {
            self.title = text(&title["title"]).to_owned();
        }
        let mut at = places(said, chat.messages.total_len, &mut new);
        // Compact marks are staged on disk (~80 bytes IPC) instead of sending the full `known` map over IPC.
        if !self.p.compact_marks {
            self.weight += all.known.len() * 100;
        }
        let (changes, inserts) = (change.len(), new.len());
        let change_keep = {
            let mut kept = 0usize;
            for (_, c) in &change {
                let sz = c.to_string().len();
                if self.weight + sz > ROOM && kept > 0 {
                    break;
                }
                self.weight += sz;
                kept += 1;
            }
            kept
        };
        change.truncate(change_keep);
        if change.len() < changes {
            new.clear();
            at.clear();
        } else if !new.is_empty() {
            // For brand-new large chats, keep the NEWEST messages first so the latest conversation renders immediately,
            // and older history backfills in subsequent rounds!
            if is_new_chat {
                let mut take = 0usize;
                let mut sum_sz = 0usize;
                for entry in new.iter().rev() {
                    let sz = approx_entry_len(entry);
                    if self.weight + sum_sz + sz > ROOM && take > 0 {
                        break;
                    }
                    sum_sz += sz;
                    take += 1;
                }
                self.weight += sum_sz;
                if take < new.len() {
                    let drop_n = new.len() - take;
                    new.drain(..drop_n);
                    at = (0..new.len()).collect();
                }
            } else {
                let mut kept = 0usize;
                for entry in &new {
                    let sz = approx_entry_len(entry);
                    if self.weight + sz > ROOM && kept > 0 {
                        break;
                    }
                    self.weight += sz;
                    kept += 1;
                }
                new.truncate(kept);
                at.truncate(kept);
            }
        }
        let whole = !there.tail_only && change.len() == changes && new.len() == inserts;
        // What comes now is in common too, or it would look like something that was written here.
        let title_key = TITLE.to_owned();
        let came = change.iter().map(|(key, _)| *key);
        let came = came.chain(new.iter().map(|entry| &entry.key));
        for key in came.chain(title.map(|_| &title_key)) {
            if let Some(hash) = there.known.get(key) {
                some.known.insert(key.clone(), hash.clone());
            }
        }
        some.project = there.project.clone();
        let change: Vec<Value> = change.into_iter().map(|(_, c)| c).collect();
        let len = chat.messages.total_len + new.len();
        // Somebody spoke elsewhere last, so the code there may be another.
        let last = new
            .last()
            .zip(at.last())
            .filter(|(entry, at)| {
                (whole || is_new_chat)
                    && **at + 1 == len
                    && entry.from["computer"] != json!(self.computer)
            })
            .map(|(entry, _)| entry.from.clone());
        let is_pure_append = !is_new_chat
            && change.is_empty()
            && !new.is_empty()
            && at.first().copied() == Some(chat.messages.total_len)
            && at
                .iter()
                .enumerate()
                .all(|(i, &pos)| pos == chat.messages.total_len + i);
        let insert: Vec<Value> = new
            .iter()
            .zip(&at)
            .map(|(entry, at)| {
                let mut message = entry.body.clone();
                let from = &entry.from;
                message["elsewhere"] = json!({ "device": from["device"], "computer": from["computer"], "steps": from["steps"], "files": from["files"], "key": entry.key });
                json!({ "at": at, "message": message })
            })
            .collect();
        if insert.is_empty() && change.is_empty() && title.is_none() {
            return Ok(());
        }
        // A project is only filled in, never changed.
        let theirs = there.project.clone();
        let mut root = chat.project_root.clone();
        let mut project = None;
        if chat.project_id.is_empty() {
            project = self.project_here(&theirs);
            root = project.as_ref().map(|p| p.root.clone()).unwrap_or_default();
        }
        let missing_here = chat.project_id.is_empty() && project.is_none();
        let came_from = last.map(|from| {
            let commit = from["code"]["commit"].as_str().map(str::to_owned);
            let here = (!root.is_empty() && from["code"].is_object()).then(|| {
                let has_commit = commit
                    .as_deref()
                    .is_none_or(|c| self.has_commit_cached(&root, c));
                let head = self.head_commit_cached(&root);
                json!({ "hasCommit": has_commit, "head": head })
            });
            json!({ "device": from["device"], "code": from["code"], "here": here, "project": theirs["name"],
                "projectMissing": missing_here && theirs.is_object() })
        });
        let created = there.entries.get(CREATED).map(|entry| &entry.body);
        let chosen_mark = if whole { all } else { some };
        let mut item = json!({
            "id": id,
            "size": stamp.0,
            "mtimeMs": stamp.1,
            "insert": insert,
            "change": change,
            "title": title,
            "name": self.title,
            "created": created,
            "cameFrom": came_from,
            "whole": whole,
            "append": is_pure_append,
            "baseCount": chat.messages.total_len,
            "project": project.map(|p| json!({ "id": p.id, "root": p.root })),
        });
        if let Some((ms, me)) = chat.msg_span {
            item["msgStart"] = json!(ms);
            item["msgEnd"] = json!(me);
        }
        if self.p.compact_marks {
            let next_file = self.p.state().join("known").join(format!("{id}.json.next"));
            write_json_atomic_ref(&next_file, &chosen_mark).map_err(failed)?;
            item["markFile"] = json!(next_file);
        } else {
            item["mark"] = serde_json::to_value(chosen_mark).map_err(failed)?;
        }
        self.arrived.push(item);
        Ok(())
    }

    fn offer_gone(&mut self, id: &str, stamp: Stamp) {
        self.gone
            .push(json!({ "id": id, "size": stamp.0, "mtimeMs": stamp.1 }));
    }

    /// Whether the hub has words of this chat that the user of this computer has not seen. Numbers do not say:
    /// after a backup of the hub was put back, the same ones are given again.
    fn has_news(&mut self, id: &str, card: &Card) -> Result<bool, RpcError> {
        let (mark, mark_sum) = self.mark_with_sum(id);
        if card.sum == mark_sum {
            return Ok(false);
        }
        let there = self.there(id, &mark, card)?;
        let mut words = there.known.iter().filter(|(key, _)| is_message(key));
        Ok(words.any(|(key, hash)| mark.known.get(key) != Some(hash)))
    }

    /// Takes the chats away that the user deleted here since the last round. One that went on elsewhere comes back.
    fn delete(
        &mut self,
        files: &BTreeMap<String, PathBuf>,
        cards: &mut HashMap<String, Card>,
        problems: &mut Vec<Value>,
    ) -> Result<(), RpcError> {
        for entry in fs::read_dir(self.p.deletions())
            .into_iter()
            .flatten()
            .flatten()
        {
            let name = entry.file_name();
            let id = name.to_str().filter(|id| is_chat_id(id));
            // Asked again: it may have been deleted since the folder was read.
            let id = id.filter(|id| !files.get(*id).is_some_and(|file| file.exists()));
            if let Some(id) = id {
                if let Some(card) = cards.get(id).filter(|card| !card.gone).cloned() {
                    // Of a long one only a part may have come, but the user has seen that it is there.
                    let news = if card.sum == self.mark(id).part_of {
                        Ok(false)
                    } else {
                        self.has_news(id, &card)
                    };
                    let done = match news {
                        Ok(true) => Ok(Value::Null),
                        // Not if somebody says something right now.
                        Ok(false) => self.ask(json!({ "op": "delete", "id": id, "n": card.n })),
                        Err(e) => Err(e),
                    };
                    match done {
                        Ok(done) if done["gone"] == true => {
                            cards.remove(id);
                        }
                        Ok(_) => {}
                        // Tried again in the next round. The others must not wait for it.
                        Err(e) if e.code == ERR_SHELF => {
                            problems.push(json!({ "title": "", "text": e.message }));
                            cards.remove(id);
                            continue;
                        }
                        Err(e) => return Err(e),
                    }
                }
                self.forget(id)?;
            }
            fs::remove_file(entry.path()).map_err(failed)?;
        }
        Ok(())
    }
}

/// Fast byte-length estimate for an `Entry` without serializing it to a JSON `String`.
fn approx_entry_len(entry: &Entry) -> usize {
    let text_len = entry.body["text"].as_str().map_or(0, str::len);
    text_len + entry.key.len() + 256
}

/// JavaScript may write half of a character pair, such as an emoji that was cut in two. Nobody else can read that.
fn whole_characters(json: &[u8]) -> Vec<u8> {
    let unit = |at: usize| -> Option<u16> {
        let code = json.get(at..at + 6)?.strip_prefix(b"\\u")?;
        u16::from_str_radix(std::str::from_utf8(code).ok()?, 16).ok()
    };
    let (mut out, mut at) = (Vec::with_capacity(json.len()), 0);
    while at < json.len() {
        let len = match unit(at) {
            Some(0xD800..=0xDBFF) if matches!(unit(at + 6), Some(0xDC00..=0xDFFF)) => 12,
            Some(0xD800..=0xDFFF) => {
                out.extend_from_slice(b"\\ufffd");
                at += 6;
                continue;
            }
            _ if json[at] == b'\\' => 2,
            _ => 1,
        };
        out.extend_from_slice(&json[at..json.len().min(at + len)]);
        at += len;
    }
    out
}

/// `<createdMs>_<id>.json`, as the editor names them.
fn chat_files(session_dir: &Path) -> BTreeMap<String, PathBuf> {
    fs::read_dir(session_dir.join("chats"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let (created, id) = name.strip_suffix(".json")?.split_once('_')?;
            let ok = created.bytes().all(|b| b.is_ascii_digit()) && is_chat_id(id);
            ok.then(|| (id.to_owned(), entry.path()))
        })
        .collect()
}

/// Locates a single chat's file without statting any other chat in the directory.
fn find_chat_file(session_dir: &Path, target_id: &str) -> Option<PathBuf> {
    let suffix = format!("_{target_id}.json");
    fs::read_dir(session_dir.join("chats"))
        .into_iter()
        .flatten()
        .flatten()
        .find_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let prefix = name.strip_suffix(&suffix)?;
            (!prefix.is_empty() && prefix.bytes().all(|b| b.is_ascii_digit())).then(|| entry.path())
        })
}

/// Fetches the hub card map using delta `list { since, epoch }` when supported.
/// `HUB_CARDS.rev` is ONLY updated from `list` responses (never from `add`/`delete`), so an interleaved
/// write from another computer between `list` and `add` can never be skipped on the next delta poll.
fn list_cards(node_id: &str, link: &mut NodeLink, caps: Caps) -> Result<CardListing, RpcError> {
    let cached = if caps.delta {
        crate::hub::lock(&HUB_CARDS)
            .as_ref()
            .and_then(|m| m.get(node_id).cloned())
    } else {
        None
    };
    let req = match &cached {
        Some(c) if !c.epoch.is_empty() && c.rev > 0 => {
            json!({ "op": "list", "since": c.rev, "epoch": c.epoch })
        }
        _ => json!({ "op": "list" }),
    };
    let listed = link.call(METHOD_HUB_SHELF, req)?;
    let epoch = listed["epoch"].as_str().map(str::to_owned);
    let rev = listed["rev"].as_u64();
    if listed["unchanged"] == true {
        if let Some(c) = cached {
            return Ok((c.cards, epoch.or(Some(c.epoch)), rev.or(Some(c.rev))));
        }
    }
    let incoming: Vec<Card> = serde_json::from_value(listed["chats"].clone()).map_err(failed)?;
    let mut cards = if listed["delta"] == true {
        cached.map_or_else(HashMap::new, |c| c.cards)
    } else {
        HashMap::with_capacity(incoming.len())
    };
    for card in incoming {
        if is_chat_id(&card.id) {
            cards.insert(card.id.clone(), card);
        }
    }
    if caps.delta {
        if let (Some(ep), Some(r)) = (epoch.clone(), rev) {
            let total = cards.values().filter(|c| !c.gone).count();
            let mut guard = crate::hub::lock(&HUB_CARDS);
            guard.get_or_insert_with(HashMap::new).insert(
                node_id.to_owned(),
                HubCache {
                    epoch: ep,
                    rev: r,
                    total,
                    cards: cards.clone(),
                },
            );
        }
    }
    Ok((cards, epoch, rev))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsSyncParams {
    pub node_id: String,
    pub session_dir: PathBuf,
    #[serde(default)]
    pub device: String,
    /// Only changed keys since the last round (empty on idle polls).
    #[serde(default)]
    pub changes: BTreeMap<String, SettingUpdate>,
    /// Explicitly user-set keys on this computer, only used if the hub is completely empty (`rev == 0`) or first join.
    #[serde(default)]
    pub seed: BTreeMap<String, SettingUpdate>,
    /// Optional server-side long-poll wait in ms for instant cross-machine push when idle.
    #[serde(default)]
    pub wait_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct AppliedSetting {
    at: u64,
    computer: String,
    hash: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct LocalSettingsCursor {
    node_id: String,
    epoch: String,
    rev: u64,
    seeded: bool,
    applied: BTreeMap<String, AppliedSetting>,
}

fn computer_id(session_dir: &Path) -> Result<String, RpcError> {
    let file = session_dir.join("chat-sync").join("computer");
    if let Some(known) = fs::read_to_string(&file).ok().filter(|id| !id.is_empty()) {
        return Ok(known);
    }
    let id = crate::auth::Token::generate().map_err(failed)?.expose()[..16].to_owned();
    write_atomic(&file, id.as_bytes()).map_err(failed)?;
    Ok(id)
}

fn settings_cursor_path(session_dir: &Path) -> PathBuf {
    session_dir.join("chat-sync").join("settings-state.json")
}

fn load_settings_cursor(node_id: &str, session_dir: &Path) -> LocalSettingsCursor {
    let cache_key = (node_id.to_owned(), session_dir.to_path_buf());
    if let Some(cached) = crate::hub::lock(&SETTINGS_CURSORS)
        .as_ref()
        .and_then(|m| m.get(&cache_key).cloned())
    {
        return cached;
    }
    let path = settings_cursor_path(session_dir);
    let loaded = fs::read(&path)
        .ok()
        .and_then(|raw| serde_json::from_slice::<LocalSettingsCursor>(&raw).ok())
        .filter(|c| c.node_id == node_id)
        .unwrap_or_else(|| LocalSettingsCursor {
            node_id: node_id.to_owned(),
            ..LocalSettingsCursor::default()
        });
    crate::hub::lock(&SETTINGS_CURSORS)
        .get_or_insert_with(HashMap::new)
        .insert(cache_key, loaded.clone());
    loaded
}

fn save_settings_cursor(session_dir: &Path, cursor: &LocalSettingsCursor) {
    let cache_key = (cursor.node_id.clone(), session_dir.to_path_buf());
    crate::hub::lock(&SETTINGS_CURSORS)
        .get_or_insert_with(HashMap::new)
        .insert(cache_key, cursor.clone());
    let _ = write_json_atomic_ref(&settings_cursor_path(session_dir), cursor);
}

pub fn handle_settings(
    params: &SettingsSyncParams,
    with_link: impl FnOnce(
        &mut dyn FnMut(&mut NodeLink) -> Result<Value, RpcError>,
    ) -> Result<Value, RpcError>,
) -> Result<Value, RpcError> {
    let computer = computer_id(&params.session_dir)?;
    let mut cursor = load_settings_cursor(&params.node_id, &params.session_dir);
    let mut outgoing: BTreeMap<String, SettingUpdate> = params
        .changes
        .iter()
        .filter(|(k, _)| is_syncable_setting_key(k))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    if !cursor.seeded && outgoing.is_empty() && !params.seed.is_empty() {
        for (k, v) in &params.seed {
            if is_syncable_setting_key(k) {
                outgoing.insert(k.clone(), v.clone());
            }
        }
    }

    let mut run = |link: &mut NodeLink| -> Result<Value, RpcError> {
        let caps = Caps::from_welcome(&link.welcome);
        if !caps.settings {
            return Ok(json!({ "unsupported": true }));
        }
        let mut req = Map::new();
        req.insert("op".into(), json!("settings"));
        req.insert("computer".into(), json!(computer));
        if !params.device.is_empty() {
            req.insert("device".into(), json!(params.device));
        }
        if !cursor.epoch.is_empty() {
            req.insert("since".into(), json!(cursor.rev));
            req.insert("epoch".into(), json!(cursor.epoch));
        }
        if !outgoing.is_empty() {
            req.insert("changes".into(), serde_json::to_value(&outgoing).map_err(failed)?);
        }
        if caps.z {
            req.insert("z".into(), json!(true));
        }
        if caps.settings_wait
            && outgoing.is_empty()
            && !cursor.epoch.is_empty()
            && params.wait_ms > 0
        {
            req.insert("waitMs".into(), json!(params.wait_ms.min(25_000)));
        }
        let res = link.call(METHOD_HUB_SHELF, Value::Object(req))?;
        let new_epoch = res["epoch"].as_str().unwrap_or_default().to_owned();
        let new_rev = res["rev"].as_u64().unwrap_or(cursor.rev);
        let count = res["count"].as_u64().unwrap_or(0);

        let mut cursor_dirty = !cursor.seeded
            || cursor.epoch != new_epoch
            || cursor.rev != new_rev
            || !outgoing.is_empty();
        cursor.epoch = new_epoch;
        cursor.rev = new_rev;
        cursor.seeded = true;
        for (k, v) in &outgoing {
            if v.seed {
                continue;
            }
            let entry = cursor.applied.entry(k.clone()).or_default();
            if (v.at, computer.as_str()) >= (entry.at, entry.computer.as_str()) {
                entry.at = v.at;
                entry.computer = computer.clone();
                entry.hash = hash_of(&v.value);
            }
        }

        if res["unchanged"] == true {
            if cursor_dirty {
                save_settings_cursor(&params.session_dir, &cursor);
            }
            return Ok(json!({
                "rev": cursor.rev,
                "unchanged": true,
                "count": count,
                "apply": {},
            }));
        }

        let incoming: BTreeMap<String, SettingEntry> = if let Some(encoded) = res["z"].as_str() {
            let raw = crate::hub_shelf::decompress_json(encoded)?;
            serde_json::from_slice(&raw).unwrap_or_default()
        } else {
            res.get("changes")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default()
        };

        let mut apply = Map::new();
        for (key, entry) in incoming {
            if !is_syncable_setting_key(&key) {
                continue;
            }
            let val_hash = hash_of(&entry.value);
            let known = cursor.applied.get(&key);
            let is_same_value = known.is_some_and(|k| k.hash == val_hash);
            let is_newer_or_equal = known.is_none_or(|k| {
                (entry.at, entry.computer.as_str()) >= (k.at, k.computer.as_str())
            });
            if !is_newer_or_equal {
                continue;
            }
            cursor.applied.insert(
                key.clone(),
                AppliedSetting {
                    at: entry.at,
                    computer: entry.computer.clone(),
                    hash: val_hash,
                },
            );
            cursor_dirty = true;
            if !is_same_value {
                apply.insert(key, entry.value);
            }
        }

        if cursor_dirty {
            save_settings_cursor(&params.session_dir, &cursor);
        }
        Ok(json!({
            "rev": cursor.rev,
            "unchanged": apply.is_empty(),
            "count": count,
            "apply": Value::Object(apply),
        }))
    };
    with_link(&mut run)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WipParams {
    pub op: String,
    #[serde(default)]
    pub node_id: String,
    pub chat_id: String,
    pub dir: PathBuf,
    #[serde(default)]
    pub device: String,
    #[serde(default)]
    pub session_dir: Option<PathBuf>,
    #[serde(default)]
    pub auto: bool,
    #[serde(default)]
    pub marks: bool,
    #[serde(default)]
    pub worktree_dir: Option<PathBuf>,
    #[serde(default)]
    pub branch: Option<String>,
}

fn wip_snapshot_ref(chat_id: &str) -> String {
    format!("refs/clanker/wip/{chat_id}/snapshot")
}

fn wip_undo_ref(chat_id: &str) -> String {
    format!("refs/clanker/wip/{chat_id}/undo")
}

/// Manages hub-backed WIP code handoff snapshots (`status`, `upload`, `apply`, `undo`, `worktree`).
pub fn handle_wip(
    params: &WipParams,
    with_link: impl FnOnce(
        &mut dyn FnMut(&mut NodeLink) -> Result<Value, RpcError>,
    ) -> Result<Value, RpcError>,
) -> Result<Value, RpcError> {
    if !is_chat_id(&params.chat_id) || !params.dir.is_absolute() {
        return Err(failed("invalid wip parameters"));
    }
    let root = code::repo_root(&params.dir).map_err(failed)?;
    let undo_ref = wip_undo_ref(&params.chat_id);
    let snap_ref = wip_snapshot_ref(&params.chat_id);

    match params.op.as_str() {
        "status" => {
            let state = code::folder_state(&root).unwrap_or_default();
            let undo = code::resolve_ref(&root, &undo_ref).ok();
            let changed = state["changed"].as_u64().unwrap_or(0);
            Ok(json!({
                "root": root,
                "branch": state["branch"],
                "commit": state["commit"],
                "clean": changed == 0,
                "changed": changed,
                "files": state["files"],
                "hasUndo": undo.is_some(),
                "undoCommit": undo,
            }))
        }
        "undo" => {
            let applied = code::resolve_ref(&root, &undo_ref)
                .map_err(|_| failed("There is no WIP handoff to undo."))?;
            let outcome = code::undo_apply_in_root(&root, &applied).map_err(failed)?;
            if outcome.applied {
                let _ = code::delete_ref(&root, &undo_ref);
            }
            Ok(json!({
                "applied": outcome.applied,
                "changed": outcome.changed,
                "conflicts": outcome.conflicts,
            }))
        }
        "upload" => {
            let computer = params
                .session_dir
                .as_deref()
                .and_then(|dir| computer_id(dir).ok())
                .unwrap_or_else(|| params.device.clone());
            let state = code::folder_state(&root).unwrap_or_default();
            let changed = state["changed"].as_u64().unwrap_or(0);
            if changed == 0 {
                let mut run = |link: &mut NodeLink| {
                    let _ = link.call(
                        METHOD_HUB_SHELF,
                        json!({ "op": "clearWip", "id": params.chat_id }),
                    );
                    Ok(json!({ "stored": false, "clean": true }))
                };
                return with_link(&mut run);
            }
            let snap = code::snapshot_to_send(&root, "Clanker: WIP handoff").map_err(failed)?;
            let Some(head) = snap.head.as_deref().filter(|h| code::is_commit_id(h)) else {
                return Ok(json!({ "stored": false, "reason": "no_head" }));
            };
            if snap.commit == head {
                return Ok(json!({ "stored": false, "skipped": snap.skipped }));
            }
            let Some(bundle_path) =
                code::create_bundle(&root, &[snap.commit.as_str()], &[head.to_owned()])
                    .map_err(failed)?
            else {
                return Ok(json!({ "stored": false }));
            };
            let raw = fs::read(&bundle_path).map_err(failed)?;
            let _ = fs::remove_file(&bundle_path);
            if raw.len() > MAX_WIP_BUNDLE {
                return Ok(json!({
                    "stored": false,
                    "reason": "too_large",
                    "bytes": raw.len() as u64,
                }));
            }
            let files: Vec<String> = state["files"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            let mut run = |link: &mut NodeLink| {
                let caps = Caps::from_welcome(&link.welcome);
                if !caps.wip {
                    return Ok(json!({ "stored": false, "unsupported": true }));
                }
                let res = link.call(
                    METHOD_HUB_SHELF,
                    json!({
                        "op": "putWip",
                        "id": params.chat_id,
                        "base": head,
                        "commit": snap.commit,
                        "branch": snap.branch,
                        "device": params.device,
                        "computer": computer,
                        "files": files,
                        "skipped": snap.skipped,
                        "bundle": b64_encode(&raw),
                        "at": crate::state::now_unix_ms(),
                    }),
                )?;
                Ok(json!({
                    "stored": res["stored"] == true,
                    "commit": snap.commit,
                    "base": head,
                    "bytes": raw.len() as u64,
                    "files": files,
                    "skipped": snap.skipped,
                }))
            };
            with_link(&mut run)
        }
        "apply" | "worktree" => {
            let is_worktree = params.op == "worktree";
            let mut run = |link: &mut NodeLink| {
                let caps = Caps::from_welcome(&link.welcome);
                if !caps.wip {
                    return Ok(json!({ "status": "unsupported" }));
                }
                let fetched = link.call(
                    METHOD_HUB_SHELF,
                    json!({ "op": "getWip", "id": params.chat_id }),
                )?;
                if fetched["found"] != true {
                    return Ok(json!({ "status": "missing" }));
                }
                let meta: WipMeta =
                    serde_json::from_value(fetched["meta"].clone()).map_err(failed)?;
                let raw = fetched["bundle"]
                    .as_str()
                    .and_then(b64_decode)
                    .filter(|b| !b.is_empty() && b.len() <= MAX_WIP_BUNDLE)
                    .ok_or_else(|| failed("invalid wip bundle from hub"))?;

                let state = code::folder_state(&root).unwrap_or_default();
                let local_head = state["commit"].as_str().map(str::to_owned);
                let local_changed = state["changed"].as_u64().unwrap_or(0);
                if !code::has_commit(&root, &meta.base) {
                    return Ok(json!({
                        "status": "skipped",
                        "reason": "missing_base",
                        "meta": meta,
                        "head": local_head,
                    }));
                }
                if !is_worktree && params.auto {
                    if local_changed > 0 {
                        return Ok(json!({
                            "status": "skipped",
                            "reason": "dirty",
                            "meta": meta,
                            "head": local_head,
                            "localChanged": local_changed,
                        }));
                    }
                    if local_head.as_deref() != Some(meta.base.as_str()) {
                        return Ok(json!({
                            "status": "skipped",
                            "reason": "different_commit",
                            "meta": meta,
                            "head": local_head,
                        }));
                    }
                }

                let bundle_file = code::temp_file("wip-handoff");
                if let Err(e) = fs::write(&bundle_file, &raw) {
                    let _ = fs::remove_file(&bundle_file);
                    return Err(failed(e));
                }
                let import_res =
                    code::import_bundle(&root, Some(&bundle_file), &meta.commit, &snap_ref);
                let _ = fs::remove_file(&bundle_file);
                import_res.map_err(failed)?;

                if is_worktree {
                    let wt_dir = params
                        .worktree_dir
                        .as_ref()
                        .filter(|p| p.is_absolute())
                        .ok_or_else(|| failed("worktreeDir must be absolute"))?;
                    let branch = params
                        .branch
                        .as_deref()
                        .filter(|b| !b.is_empty())
                        .unwrap_or("clanker/handoff");
                    let created = code::prepare_worktree(
                        &root,
                        wt_dir,
                        branch,
                        &meta.commit,
                        Some(&meta.base),
                    )
                    .map_err(failed)?;
                    return Ok(json!({
                        "status": "worktree",
                        "created": created,
                        "path": wt_dir,
                        "branch": branch,
                        "base": meta.base,
                        "commit": meta.commit,
                        "meta": meta,
                    }));
                }

                let outcome = code::apply_result_in_root(
                    &root,
                    &meta.base,
                    &meta.commit,
                    &undo_ref,
                    params.marks,
                )
                .map_err(failed)?;
                Ok(json!({
                    "status": if outcome.applied { "applied" } else { "conflicts" },
                    "applied": outcome.applied,
                    "changed": outcome.changed,
                    "conflicts": outcome.conflicts,
                    "hasUndo": outcome.undo.is_some(),
                    "commit": meta.commit,
                    "base": meta.base,
                    "meta": meta,
                }))
            };
            with_link(&mut run)
        }
        _ => Err(failed("unknown wip op")),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSyncParams {
    pub node_id: String,
    pub session_dir: PathBuf,
    #[serde(default)]
    pub device: String,
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub hash: String,
    #[serde(default)]
    pub payload: Option<Value>,
}

/// Publishes this computer's aggregated usage-history snapshot to the hub and returns all synced machines.
pub fn handle_usage(
    params: &UsageSyncParams,
    with_link: impl FnOnce(
        &mut dyn FnMut(&mut NodeLink) -> Result<Value, RpcError>,
    ) -> Result<Value, RpcError>,
) -> Result<Value, RpcError> {
    if !params.session_dir.is_absolute() {
        return Err(failed("invalid folder"));
    }
    let computer = computer_id(&params.session_dir)?;
    let mut run = |link: &mut NodeLink| {
        let caps = Caps::from_welcome(&link.welcome);
        if !caps.usage {
            return Ok(json!({
                "unsupported": true,
                "computer": computer,
                "machines": [],
            }));
        }
        let res = link.call(
            METHOD_HUB_SHELF,
            json!({
                "op": "syncUsage",
                "computer": computer,
                "device": params.device,
                "platform": params.platform,
                "hash": params.hash,
                "updatedAt": crate::state::now_unix_ms(),
                "payload": params.payload,
            }),
        )?;
        Ok(json!({
            "computer": computer,
            "machines": res.get("machines").cloned().unwrap_or_else(|| json!([])),
        }))
    };
    with_link(&mut run)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultSyncParams {
    pub node_id: String,
    pub session_dir: PathBuf,
    #[serde(default)]
    pub device: String,
    #[serde(default)]
    pub since: Option<u64>,
    #[serde(default)]
    pub epoch: Option<String>,
    #[serde(default)]
    pub base_rev: Option<u64>,
    #[serde(default)]
    pub put: Option<VaultEnvelope>,
}

/// Fetches or atomically updates the zero-knowledge E2EE API key vault on the hub.
pub fn handle_vault(
    params: &VaultSyncParams,
    with_link: impl FnOnce(
        &mut dyn FnMut(&mut NodeLink) -> Result<Value, RpcError>,
    ) -> Result<Value, RpcError>,
) -> Result<Value, RpcError> {
    if !params.session_dir.is_absolute() {
        return Err(failed("invalid folder"));
    }
    let computer = computer_id(&params.session_dir)?;
    let mut run = |link: &mut NodeLink| {
        let caps = Caps::from_welcome(&link.welcome);
        if !caps.vault {
            return Ok(json!({ "unsupported": true }));
        }
        let mut req = json!({
            "op": "vault",
            "computer": computer,
            "device": params.device,
        });
        if let Some(since) = params.since {
            req["since"] = json!(since);
        }
        if let Some(epoch) = &params.epoch {
            req["epoch"] = json!(epoch);
        }
        if let Some(base_rev) = params.base_rev {
            req["baseRev"] = json!(base_rev);
        }
        if let Some(put) = &params.put {
            req["put"] = serde_json::to_value(put).map_err(failed)?;
        }
        let mut res = link.call(METHOD_HUB_SHELF, req)?;
        if let Some(obj) = res.as_object_mut() {
            obj.insert("computer".into(), json!(computer));
        }
        Ok(res)
    };
    with_link(&mut run)
}

pub fn handle(
    params: &ShelfParams,
    with_link: impl FnOnce(
        &mut dyn FnMut(&mut NodeLink) -> Result<Value, RpcError>,
    ) -> Result<Value, RpcError>,
) -> Result<Value, RpcError> {
    if !params.session_dir.is_absolute() || params.skip.iter().any(|id| !is_valid_chat_id(id)) {
        return Err(failed("invalid folder or chat"));
    }
    // Several windows ask on their own; one round at a time is enough for all of them.
    // A window that closes does not ask again, so it waits for its turn.
    let _one = if params.leaving {
        crate::hub::lock(&ONE_AT_A_TIME)
    } else {
        match ONE_AT_A_TIME.try_lock() {
            Ok(one) => one,
            Err(TryLockError::Poisoned(one)) => one.into_inner(),
            Err(TryLockError::WouldBlock) => return Ok(json!({ "busy": true })),
        }
    };
    with_link(&mut |link| sync(params, link))
}

fn sync(params: &ShelfParams, link: &mut NodeLink) -> Result<Value, RpcError> {
    if link
        .welcome
        .pointer("/hub/shelf")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        < 1
    {
        return Err(RpcError::new(
            ERR_OLD_HUB,
            "Clanker on that computer is too old to keep your chats.",
        ));
    }
    let caps = Caps::from_welcome(&link.welcome);
    let computer = params.computer()?;
    let rules = short_hash(
        json!([params.projects, params.never_send])
            .to_string()
            .as_bytes(),
    );

    // --- 1-RTT single-chat `ask` fast path (no list, no dir scan, no deletions) ---
    if let Some(id) = &params.ask {
        if !is_chat_id(id) {
            return Ok(json!({ "news": false }));
        }
        if caps.peek {
            let mut round = Round {
                p: params,
                link,
                caps,
                keys: None,
                folders: HashMap::new(),
                heads: HashMap::new(),
                commits: HashMap::new(),
                sent: 0,
                new_chats: 0,
                arrived: Vec::new(),
                weight: 0,
                gone: Vec::new(),
                title: String::new(),
                closed: None,
                computer,
                rules,
                prefetched: HashMap::new(),
                upload_batch: Vec::new(),
                upload_batch_bytes: 0,
            };
            let (mark, mark_sum) = round.mark_with_sum(id);
            let answer = round.ask(json!({
                "op": "peek",
                "id": id,
                "after": mark.n,
                "sum": mark_sum,
                "z": caps.z,
            }))?;
            if answer["card"].is_null() || answer["unchanged"] == true {
                return Ok(json!({ "news": false }));
            }
            let card: Card = serde_json::from_value(answer["card"].clone()).map_err(failed)?;
            if card.gone {
                return Ok(json!({ "news": false }));
            }
            let some = decode_entries(&answer)?;
            let mut entries = BTreeMap::new();
            for entry in some {
                if entry.gone {
                    entries.clear();
                } else {
                    entries.insert(entry.key.clone(), entry);
                }
            }
            let has_more = answer["more"] == true;
            let from = answer["from"].as_u64().unwrap_or(0);
            let mut known = if from > 0 {
                mark.known.clone()
            } else {
                Known::new()
            };
            for (k, e) in &entries {
                known.insert(k.clone(), hash_of(&e.body));
            }
            if has_more || sum_of(&known) != card.sum {
                let there = round.there(id, &mark, &card)?;
                known = there.known;
            }
            let news = known
                .iter()
                .filter(|(k, _)| is_message(k))
                .any(|(k, h)| mark.known.get(k) != Some(h));
            return Ok(json!({ "news": news }));
        }
    }

    // --- 1-RTT single-chat `first` fast path (checks ONLY the requested chat without listing all chats!) ---
    if let Some(first_id) = params.first.as_deref().filter(|id| {
        is_chat_id(id) && caps.peek && params.ask.is_none() && !params.deletions().join(id).exists()
    }) {
        let local_file = find_chat_file(&params.session_dir, first_id);
        let local_with_stamp = local_file
            .as_deref()
            .and_then(|f| stamp_of(f).map(|s| (f, s)));
        let mut round = Round {
            p: params,
            link,
            caps,
            keys: None,
            folders: HashMap::new(),
            heads: HashMap::new(),
            commits: HashMap::new(),
            sent: 0,
            new_chats: 0,
            arrived: Vec::new(),
            weight: 0,
            gone: Vec::new(),
            title: String::new(),
            closed: None,
            computer,
            rules,
            prefetched: HashMap::new(),
            upload_batch: Vec::new(),
            upload_batch_bytes: 0,
        };
        let (mark, mark_sum) = round.mark_with_sum(first_id);
        let want_tail = if local_with_stamp.is_none() && caps.tail {
            Some(TAIL_ENTRIES)
        } else {
            None
        };
        let answer = round.ask(json!({
            "op": "peek",
            "id": first_id,
            "after": if local_with_stamp.is_none() { 0 } else { mark.n },
            "sum": if local_with_stamp.is_none() { Value::Null } else { Value::String(mark_sum) },
            "tail": want_tail,
            "z": caps.z,
        }))?;
        let card: Option<Card> = if answer["card"].is_null() {
            None
        } else {
            Some(serde_json::from_value(answer["card"].clone()).map_err(failed)?)
        };
        if answer["unchanged"] != true {
            if let Some(c) = &card {
                if !c.gone {
                    let some = decode_entries(&answer)?;
                    let mut map = BTreeMap::new();
                    for entry in some {
                        if entry.gone {
                            map.clear();
                        } else {
                            map.insert(entry.key.clone(), entry);
                        }
                    }
                    let more = answer["more"] == true;
                    let is_tail = answer["tail"] == true;
                    round
                        .prefetched
                        .insert(first_id.to_owned(), (c.clone(), map, more, is_tail));
                }
            }
        }
        let mut problems = Vec::new();
        if !params.skip.iter().any(|s| s == first_id) {
            match round.one(
                first_id,
                local_with_stamp,
                card.as_ref(),
                None,
                &mut problems,
            ) {
                Ok(()) => {}
                Err(e) if e.code == ERR_SHELF => {
                    problems.push(json!({ "title": round.title, "text": e.message }));
                }
                Err(e) if round.arrived.is_empty() && round.gone.is_empty() => return Err(e),
                Err(_) => {}
            }
        }
        round.flush_uploads(&mut problems)?;
        let cached_total = crate::hub::lock(&HUB_CARDS)
            .as_ref()
            .and_then(|m| m.get(&params.node_id))
            .map(|c| c.total);
        let left = match cached_total {
            Some(total) => total.saturating_sub(1),
            None => 1,
        };
        let closed = round
            .closed
            .map(|e| json!({ "code": e.code, "text": e.message }));
        return Ok(json!({
            "sent": round.sent,
            "arrived": round.arrived,
            "gone": round.gone,
            "left": left,
            "problems": problems,
            "closed": closed,
            "chats": cached_total.unwrap_or(0),
        }));
    }

    let until = Instant::now() + ROUND;
    let (mut cards, _epoch, _list_rev) = list_cards(&params.node_id, link, caps)?;
    let files = chat_files(&params.session_dir);
    let mut round = Round {
        p: params,
        link,
        caps,
        keys: None,
        folders: HashMap::new(),
        heads: HashMap::new(),
        commits: HashMap::new(),
        sent: 0,
        new_chats: 0,
        arrived: Vec::new(),
        weight: 0,
        gone: Vec::new(),
        title: String::new(),
        closed: None,
        computer: computer.clone(),
        rules: rules.clone(),
        prefetched: HashMap::new(),
        upload_batch: Vec::new(),
        upload_batch_bytes: 0,
    };
    if let Some(id) = &params.ask {
        let news = match cards.get(id).filter(|card| !card.gone) {
            Some(card) => round.has_news(id, card)?,
            None => false,
        };
        return Ok(json!({ "news": news }));
    }
    let (mut left, mut problems) = (0, Vec::new());
    round.delete(&files, &mut cards, &mut problems)?;

    // Stat local files once and sort ALL chats newest-first using real timestamps (`mtimeMs` / `card.turn`).
    let mut file_stamps: HashMap<&String, (&Path, Stamp)> = HashMap::with_capacity(files.len());
    let mut ids: Vec<(u64, &String)> = Vec::with_capacity(files.len() + cards.len());
    for (id, path) in &files {
        let stamp = stamp_of(path);
        let local_ms = stamp.map_or(0, |s| s.1);
        let card_ms = cards.get(id).map_or(0, |c| c.turn);
        if let Some(st) = stamp {
            file_stamps.insert(id, (path.as_path(), st));
        }
        ids.push((local_ms.max(card_ms), id));
    }
    for (id, card) in &cards {
        if !files.contains_key(id) {
            // Sort remote-only chats by their real latest turn timestamp (or u64::MAX if an old hub didn't supply `turn`).
            let ts = if card.turn > 0 { card.turn } else { u64::MAX };
            ids.push((ts, id));
        }
    }
    ids.sort_unstable_by(|a, b| b.cmp(a));
    if params.first.is_some() {
        ids.sort_by_key(|(_, id)| Some(*id) != params.first.as_ref());
    }

    // Identify chats that actually need local parsing or remote fetching, so we can parallelize parsing and batch `getMany`.
    let mut to_parse: Vec<(String, PathBuf, Stamp)> = Vec::new();
    let mut fetch_batches: Vec<Vec<Value>> = Vec::new();
    let mut cur_batch: Vec<Value> = Vec::new();
    let mut cur_est = 0usize;
    let mut total_fetch_est = 0usize;
    for (_, id) in &ids {
        if params.skip.contains(id) {
            continue;
        }
        let card = cards.get(*id);
        match file_stamps.get(*id) {
            Some(&(path, stamp)) => {
                let (mark, mark_sum) = round.mark_with_sum(id);
                let unchanged = stamp == mark.stamp && {
                    let in_line = match card {
                        None => mark.n == 0,
                        Some(c) => !c.gone && c.n == mark.n && c.sum == mark_sum,
                    };
                    mark.stays == rules || (mark.stays.is_empty() && in_line)
                };
                if unchanged {
                    continue;
                }
                if stamp == mark.stamp {
                    if let (Some((n, _)), Some(c)) = (mark.goes, card) {
                        if c.gone && c.n == n {
                            continue;
                        }
                    }
                }
                to_parse.push(((*id).clone(), path.to_path_buf(), stamp));
                if caps.batch && !params.leaving && total_fetch_est < ROOM {
                    if let Some(c) = card.filter(|c| !c.gone && c.n > mark.n) {
                        let est = (c.bytes as usize).clamp(1024, BATCH / 2);
                        if cur_est + est > BATCH && !cur_batch.is_empty() {
                            fetch_batches.push(std::mem::take(&mut cur_batch));
                            cur_est = 0;
                        }
                        cur_batch.push(json!({ "id": id, "after": mark.n }));
                        cur_est += est;
                        total_fetch_est += est;
                    }
                }
            }
            None => {
                if caps.batch && !params.leaving && total_fetch_est < ROOM {
                    if let Some(c) = card.filter(|c| !c.gone) {
                        let use_tail = caps.tail && (c.bytes > TAIL_BYTES || c.count > TAIL_COUNT);
                        let est = if use_tail {
                            48 * 1024
                        } else {
                            (c.bytes as usize).clamp(1024, BATCH)
                        };
                        if cur_est + est > BATCH && !cur_batch.is_empty() {
                            fetch_batches.push(std::mem::take(&mut cur_batch));
                            cur_est = 0;
                        }
                        if use_tail {
                            cur_batch.push(json!({ "id": id, "after": 0, "tail": TAIL_ENTRIES }));
                        } else {
                            cur_batch.push(json!({ "id": id, "after": 0 }));
                        }
                        cur_est += est;
                        total_fetch_est += est;
                    }
                }
            }
        }
    }
    if !cur_batch.is_empty() {
        fetch_batches.push(cur_batch);
    }

    // Parse multiple changed local chat files in parallel across worker threads.
    let mut preparsed: PreparsedMap = HashMap::new();
    if to_parse.len() > 2 {
        let workers = thread::available_parallelism()
            .map_or(2, usize::from)
            .clamp(2, 6);
        let chunk_size = to_parse.len().div_ceil(workers);
        let device = params.device.as_str();
        let comp = computer.as_str();
        let groups: Vec<Vec<(String, Result<ParsedChat, RpcError>)>> = thread::scope(|scope| {
            let handles: Vec<_> = to_parse
                .chunks(chunk_size)
                .map(|chunk| {
                    scope.spawn(move || {
                        chunk
                            .iter()
                            .map(|(id, path, stamp)| {
                                (id.clone(), parse_chat_and_said(path, *stamp, device, comp))
                            })
                            .collect::<Vec<_>>()
                    })
                })
                .collect();
            handles.into_iter().filter_map(|h| h.join().ok()).collect()
        });
        for group in groups {
            for (id, res) in group {
                preparsed.insert(id, res);
            }
        }
    }

    // Batch-prefetch remote deltas/tails in compressed `getMany` RPCs!
    for batch in fetch_batches {
        if round.prefetch_many(batch).is_err() {
            break;
        }
    }

    for (at, (_, id)) in ids.iter().enumerate() {
        if Instant::now() > until || round.weight > ROOM {
            left = ids.len() - at;
            break;
        }
        if params.skip.contains(id) {
            continue;
        }
        round.title.clear();
        let file_entry = file_stamps.get(*id).copied();
        let parsed = preparsed.remove(*id);
        match round.one(id, file_entry, cards.get(*id), parsed, &mut problems) {
            Ok(()) => {}
            Err(e) if e.code == ERR_SHELF => {
                problems.push(json!({ "title": round.title, "text": e.message }));
            }
            // The connection. What is here already must not wait for the next one.
            Err(e) if round.arrived.is_empty() && round.gone.is_empty() => return Err(e),
            Err(_) => {
                left = ids.len() - at;
                break;
            }
        }
        if params.first.as_ref() == Some(*id) {
            left = ids.len() - at - 1;
            break;
        }
    }

    match round.flush_uploads(&mut problems) {
        Ok(()) => {}
        Err(e) if round.arrived.is_empty() && round.gone.is_empty() => return Err(e),
        Err(_) => {}
    }

    let closed = round
        .closed
        .map(|e| json!({ "code": e.code, "text": e.message }));
    Ok(json!({
        "sent": round.sent, "arrived": round.arrived, "gone": round.gone, "left": left, "problems": problems,
        "closed": closed, "chats": cards.values().filter(|card| !card.gone).count() + round.new_chats,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat(messages: Value) -> LocalChat {
        serde_json::from_value(json!({ "id": "c", "messages": messages })).unwrap()
    }

    fn at(minute: u8) -> String {
        format!("2026-12-01T10:{minute:02}:00.250Z")
    }

    fn entry(from: &Said, n: u64) -> Entry {
        Entry {
            n,
            key: from.key.clone(),
            turn: from.place.0,
            body: from.body.clone(),
            ..Entry::default()
        }
    }

    #[test]
    fn messages_find_the_same_place_on_every_computer() {
        let ask = |m: u8, text: &str| json!({ "role": "user", "text": text, "at": at(m) });
        let say = |m: u8, text: &str| json!({ "role": "assistant", "text": text, "at": at(m) });
        let step = || json!({ "role": "tool", "event": { "offset": 3 }, "text": { "odd": 1 } });
        // The laptop was still answering the first prompt while the desktop went on.
        let laptop = chat(json!([ask(1, "one"), say(9, "first"), step(), step()]));
        let desktop = chat(json!([
            ask(1, "one"),
            ask(4, "two"),
            say(5, "second"),
            step()
        ]));
        let (mine, theirs) = (laptop.said("Laptop", "l"), desktop.said("Desktop", "d"));
        assert_eq!(mine[1].from["steps"], 2);
        let mut new = vec![entry(&theirs[2], 4), entry(&theirs[1], 3)];
        assert_eq!(
            places(&mine, 4, &mut new),
            [4, 5],
            "after the steps of the first answer"
        );
        assert_eq!(new[0].body["text"], "two");
        let mut new = vec![entry(&mine[1], 5)];
        assert_eq!(places(&theirs, 4, &mut new), [1], "with its prompt");
        assert_eq!(places(&[], 0, &mut new), [0]);

        // Asked on both sides in the same moment: the order must not depend on who looks.
        let (a, b) = (
            chat(json!([ask(1, "one"), ask(30, "x"), ask(4, "a")])),
            chat(json!([ask(1, "one"), ask(30, "x"), ask(5, "b")])),
        );
        let (a, b) = (a.said("", ""), b.said("", ""));
        assert_eq!(a[2].place, b[2].place);
        assert_eq!(places(&a, 3, &mut [entry(&b[2], 9)]), [3]);
        assert_eq!(places(&b, 3, &mut [entry(&a[2], 9)]), [2]);

        // A clock that is behind does not put an answer before its question.
        let late = chat(json!([ask(30, "one"), ask(2, "two")]));
        let late = late.said("", "");
        assert!(late[1].place > late[0].place);
    }

    #[test]
    fn a_project_in_a_private_folder_is_private_in_both_directions() {
        let params: ShelfParams = serde_json::from_value(json!({ "nodeId": "n", "sessionDir": "/s", "neverSend": ["Named"],
            "projects": [{ "id": "a", "root": "/work/secret", "private": true }, { "id": "b", "root": "/work/secret/repo" },
                { "id": "c", "name": "named", "root": "/work/named" }, { "id": "d", "root": "/work/secrets" }] })).unwrap();
        let stays = params.projects.iter().map(|p| params.stays(p));
        assert_eq!(stays.collect::<Vec<_>>(), [true, true, true, false]);
        let mut chat = LocalChat::default();
        for (root, private) in [("/work/named/x", true), ("/work/other", false)] {
            chat.project_root = root.to_owned();
            assert_eq!(params.is_private(&chat), private, "{root}");
        }
    }

    #[test]
    fn the_others_see_the_same_message() {
        let long = "ä".repeat(MAX_TEXT);
        let mine = chat(json!([
            { "role": "user", "text": long, "at": at(1), "attachments": ["C:\\Users\\x\\plan.pdf", "/a/b.png"], "undo": 1 },
            { "role": "assistant", "text": "It beg", "at": at(2), "agent": "claude", "interrupted": true, "interruptionReason": "host_shutdown", "hostPid": 5 },
            { "role": "user", "text": "same", "at": at(3) }, { "role": "user", "text": "same", "at": at(3) },
            { "role": "user", "text": "summary", "compact": true, "at": at(3) },
            { "role": "assistant", "text": "not done", "inProgress": true, "at": at(4) },
            { "role": "user", "text": "very old" }, { "role": "assistant", "text": "answer", "at": at(5) },
        ]));
        let said = mine.said("Laptop", "l");
        assert_eq!(said[0].from["files"], json!(["plan.pdf", "b.png"]));
        assert!(!said[0].body.to_string().contains("Users"));
        assert_eq!(said[1].body["interruptionReason"], "other_computer");
        assert!(said[1].body.get("hostPid").is_none());
        assert_ne!(said[2].key, said[3].key);
        assert_eq!(said.iter().filter(|s| s.goes).count(), 4);
        // Read from their file it is the same message, or they would correct each other forever.
        let bodies = said.iter().filter(|s| s.goes).map(|s| {
            let mut body = s.body.clone();
            body["elsewhere"] = json!({ "device": "Laptop", "key": s.key });
            body
        });
        let bodies: Vec<Value> = bodies.collect();
        let theirs = chat(json!(bodies)).said("Desktop", "d");
        for (a, b) in said.iter().filter(|s| s.goes).zip(&theirs) {
            assert_eq!((&a.key, &a.hash), (&b.key, &b.hash));
            assert!(b.from.get("key").is_none());
        }

        // Several in one moment, the last still growing, keep their names. Without one of them the others do too.
        let answers = |last: &str| {
            chat(
                json!([{ "role": "user", "text": "q", "at": at(1) }, { "role": "assistant", "text": "a", "at": at(1) },
            { "role": "assistant", "text": "b", "at": at(1) }, { "role": "assistant", "text": last, "at": at(1) }]),
            )
        };
        let names = |chat: LocalChat| {
            chat.said("", "")
                .into_iter()
                .map(|s| s.key)
                .collect::<Vec<_>>()
        };
        assert_eq!(names(answers("It")), names(answers("It grows")));
        let last = names(answers("c")).pop().unwrap();
        let alone = chat(
            json!([{ "role": "assistant", "text": "c", "at": at(1), "elsewhere": { "key": last } }, { "role": "assistant", "text": "new", "at": at(1) }]),
        );
        assert_eq!(names(alone)[0], last);
    }

    #[test]
    fn incremental_append_cache_matches_full_parse() {
        let dir = std::env::temp_dir().join(format!("clanker-inc-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("1700000000000_big.json");
        let filler = "tool output padding ".repeat(6000);
        let mut msgs: Vec<Value> = Vec::new();
        for i in 0..20 {
            msgs.push(json!({ "role": "user", "text": format!("q {i}"), "at": format!("2026-12-01T10:{i:02}:00.000Z") }));
            msgs.push(json!({ "role": "assistant", "text": format!("a {i}"), "at": format!("2026-12-01T10:{i:02}:30.000Z"), "agent": "claude" }));
            msgs.push(json!({ "role": "tool", "event": { "output": filler }, "done": true }));
        }
        let doc = json!({ "id": "big", "title": "Big", "messages": msgs, "updatedAt": "2026-12-01T10:30:00.000Z" });
        let bytes1 = serde_json::to_vec(&doc).unwrap();
        assert!(bytes1.len() > CACHE_MIN_BYTES);
        fs::write(&file, &bytes1).unwrap();
        let s1 = stamp_of(&file).unwrap();
        let (c1, said1) = parse_chat_and_said(&file, s1, "Laptop", "comp1").unwrap();
        assert_eq!(c1.messages.total_len, 60);
        assert_eq!(said1.len(), 40);

        // Append two new messages + a trailing array (`othersWrote`) -> incremental cache must still find exact `messages` span!
        msgs.push(json!({ "role": "user", "text": "q new", "at": "2026-12-01T11:00:00.000Z" }));
        msgs.push(json!({ "role": "assistant", "text": "a new", "at": "2026-12-01T11:00:05.000Z", "agent": "claude" }));
        let doc2 = json!({ "id": "big", "title": "Big 2", "messages": msgs, "updatedAt": "2026-12-01T11:00:05.000Z", "othersWrote": ["guest prompt"] });
        fs::write(&file, serde_json::to_vec(&doc2).unwrap()).unwrap();
        let s2 = (stamp_of(&file).unwrap().0, s1.1 + 10);
        let (c2, said2) = parse_chat_and_said(&file, s2, "Laptop", "comp1").unwrap();
        assert_eq!(c2.title, "Big 2");
        assert_eq!(c2.messages.total_len, 62);
        assert_eq!(said2.len(), 42);
        assert_eq!(said2.last().unwrap().body["text"], "a new");
        assert!(c2.msg_span.is_some());

        // Edit an old message in the middle -> CRC mismatch triggers full re-parse automatically!
        msgs[0]["text"] = json!("q 0 EDITED");
        let doc3 = json!({ "id": "big", "title": "Big 2", "messages": msgs, "updatedAt": "2026-12-01T11:01:00.000Z" });
        fs::write(&file, serde_json::to_vec(&doc3).unwrap()).unwrap();
        let s3 = (stamp_of(&file).unwrap().0, s1.1 + 20);
        let (_, said3) = parse_chat_and_said(&file, s3, "Laptop", "comp1").unwrap();
        assert_eq!(said3[0].body["text"], "q 0 EDITED");

        fs::remove_dir_all(&dir).unwrap();
    }
}
