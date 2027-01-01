//! The chats of a hub, and the only code that writes them.
//!
//! An editor, a phone and a browser can all have the same chat open. None of them saves it: they send
//! requests (send, stop, approve, reorder), and the hub changes the chat and tells everybody. So two
//! devices cannot overwrite each other, and a turn is recorded in full even when nobody is connected.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender, SyncSender, TrySendError};
use std::sync::{Arc, Mutex, Weak};
use std::thread;
use std::time::{Duration, Instant};

use clanker_core::chat_store::{is_valid_chat_id, write_json_atomic_ref};
use clanker_core::code_transfer as code_git;
use clanker_core::process::locate;
use clanker_core::{is_limit_notice, parse_limit_reset, LimitReset};
use clanker_protocol::{
    AnswerValue, Command, PermissionMode, RespondApprovalCommand, RpcError, StartTurnCommand,
    SteerMode, StopMode, StopReason, StreamEvent,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::cloud::{self, Cloud, CloudTask};
use crate::frames::ERR_INVALID_PARAMS;
use crate::hub::{lock, ApprovalDisposition, Hub};
use crate::hub_code::HubCode;
use crate::hub_rules;
use crate::node_info::ToolInfo;
use crate::nodes::ERR_UNREACHABLE;
use crate::state::now_unix_ms;
use crate::turn_journal::{format_iso_utc_ms, now_iso_utc, TurnAccumulator, TurnSnapshot};

/// Prefix of the ids of commands this module sends to the multiplexer.
pub const CMD_ID_PREFIX: &str = "clankerd-hub:";
pub const METHOD_CHANGED: &str = "clanker/hub.changed";
pub const ERR_UNKNOWN_CHAT: &str = "CHAT_UNKNOWN";
pub const ERR_TOOL_MISSING: &str = "TOOL_MISSING";
pub const ERR_CHAT_IO: &str = "CHAT_IO";
const CHECKPOINT: Duration = Duration::from_secs(2);
const LOADED_CHATS: usize = 48;
/// Without a finished turn, chats that wait for a place are looked at this often: a disk may have been cleared.
const MOVE_UP: Duration = Duration::from_secs(30);
const BRIEFING_CHARS: usize = 60_000;
const MAX_QUEUE: usize = 200;
const WATCH_BACKLOG: usize = 2048;
/// How often a cloud is asked for its answer at first, and for how long at all.
const LOOK_SOON: Duration = Duration::from_secs(20);
const LOOK_LIMIT: Duration = Duration::from_secs(48 * 3600);
/// Tests shorten the pause between two looks with this.
const LOOK_ENV: &str = "CLANKER_CLOUD_LOOK_MS";
/// A pause this much longer than planned means that the computer was asleep.
const SLEPT: Duration = Duration::from_secs(30);
/// Tests shorten it with this.
const SLEPT_ENV: &str = "CLANKER_CLOUD_SLEPT_MS";
/// How often an answer that a lost connection swallowed is asked for.
const LOST_TRIES: u32 = 8;
/// A message for a terminal is one argument of a command, and Windows allows 32,000 characters for all of them.
const TERMINAL_CHARS: usize = 20_000;

/// Marks a chat whose title was written by somebody in a channel.
const BORROWED: &str = "titleBorrowed";
/// The owner knows that answers of the clouds are readable by everybody.
const PUBLIC_OK: &str = "publicOk";
const CLAIM_LEASE_MS: u64 = 3 * 60 * 1000;
const WANTS_CODE: &str = "wantsCode";
/// The chat goes on elsewhere. Two places that both take messages would drift apart.
const MOVED: &str = "movedTo";
pub const ERR_MOVED: &str = "CHAT_MOVED";
/// Waiting messages that a chat took along when it moved, until the other place says that it has them.
const LEFT: &str = "left";
/// Marks a waiting message that only waits for a free place.
const NEXT: &str = "next";
/// Marks a waiting message that goes before the others.
const IN_FRONT: &str = "inFront";
/// What a change of a waiting message leaves as it was. Above all who wrote it, because that decides what it may do.
const STAYS: [&str; 5] = ["at", "from", "fromOthers", NEXT, IN_FRONT];
const NO_ROOM: &str =
    "As many agents as this computer may run are at work. This one starts when another is done.";
const WAIT_RESET_PREFIX: &str = "Continue scheduled";

/// One message to an agent, and how to run it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendParams {
    pub chat_id: String,
    /// Chosen by the sender. Sending the same id again changes nothing, so a retry is safe.
    pub id: String,
    /// What people see in the chat.
    #[serde(default)]
    pub text: String,
    /// What the agent gets, when that is more than `text`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    /// What the agent gets when its earlier session cannot be continued.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fresh_prompt: Option<String>,
    /// Files uploaded for this chat with `clanker/code.attach`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<PermissionMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_mode: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// The device or person that wrote it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// Somebody other than the owner wrote it. It asks before it does anything, whatever the chat may do otherwise.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub from_others: bool,
    /// Give it to the running turn instead of waiting for the end.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub steer: bool,
    /// Always take a place in the queue, even when nothing runs.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub queue: bool,
    /// Someone is still working on this waiting message: it and everything behind it stay put.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hold: bool,
    /// Pause the queue when this message's turn comes.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pause_before: bool,
    /// Work in this provider's own cloud. The messages after it stay in the clouds: in that of their agent, or the last one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cloud: Option<Cloud>,
    /// Automatically schedule a delayed "continue" in this chat when this turn hits a usage limit.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub auto_continue: bool,
    /// Do not start this queued message before this Unix timestamp in milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_before: Option<u64>,
    /// Marks a queued continuation scheduled automatically after a provider usage limit.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub from_limit: bool,
}

/// `join`: go on in a session that was started in a terminal. `look`: see now whether an answer has arrived.
/// `fetch`: get the changes from a cloud that keeps them. `claim`: take the message that a terminal has to hand over;
/// only one editor gets it. `handed`: the terminal has it. `release`: give it back, with the reason in `note`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudParams {
    pub chat_id: String,
    pub action: String,
    #[serde(default)]
    pub provider: Option<Cloud>,
    #[serde(default)]
    pub session: Option<String>,
    /// Which `claim` this belongs to.
    #[serde(default)]
    pub claim: Option<u64>,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendResult {
    pub state: SendState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SendState {
    Started,
    Queued,
    Steered,
    /// This id was already taken before.
    Known,
}

/// Brings a chat to the hub, or adds the messages the hub does not have yet.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenParams {
    pub chat_id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub messages: Vec<Value>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub project: Option<String>,
    /// Somebody else wrote the title. It is for the owner's list only, until the owner sends something.
    #[serde(skip)]
    pub borrowed_title: bool,
    /// The project whose code this chat gets once the owner sends the first message.
    #[serde(skip)]
    pub wants_code: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetParams {
    pub chat_id: String,
    /// The revision the caller has. The same revision without a running turn answers `unchanged`.
    #[serde(default)]
    pub have: Option<u64>,
    /// Only the last messages, for small screens.
    #[serde(default)]
    pub last: Option<usize>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateParams {
    pub chat_id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub archived: Option<bool>,
    #[serde(default)]
    pub paused: Option<bool>,
    /// The chat goes on in another place with this name, and nothing is sent here any more. Empty: it is back.
    #[serde(default)]
    pub moved_to: Option<String>,
    /// Messages that went along and are saved in the other place by now.
    #[serde(default)]
    pub took: Option<Vec<String>>,
    /// New order of the waiting messages. Ids that are not in it stay behind the others.
    #[serde(default)]
    pub order: Option<Vec<String>>,
    #[serde(default)]
    pub remove: Option<Vec<String>>,
    /// New texts of waiting messages, by id.
    #[serde(default)]
    pub edit: Option<BTreeMap<String, String>>,
    /// Replaces waiting messages with the same id. One that is no longer waiting is left alone.
    #[serde(default)]
    pub put: Option<Vec<SendParams>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnswerParams {
    pub chat_id: String,
    pub action_id: String,
    pub answers: BTreeMap<String, AnswerValue>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApproveParams {
    pub chat_id: String,
    /// The device that answered.
    #[serde(default)]
    pub by: Option<String>,
    #[serde(flatten)]
    pub answer: RespondApprovalCommand,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestParams {
    pub chat_id: String,
    pub text: String,
    #[serde(default)]
    pub from: String,
    /// The guest's device, which may see its own suggestions again.
    #[serde(skip)]
    pub device: Option<String>,
    /// The same message twice counts once.
    #[serde(skip)]
    pub id: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecideParams {
    pub chat_id: String,
    pub id: String,
    pub accept: bool,
    /// The owner may change the text before it goes out.
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub by: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatCard {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_label: Option<String>,
    pub preview: String,
    pub updated_at: String,
    pub rev: u64,
    /// `running`, `waiting` (for an answer), or `idle`.
    pub state: String,
    pub queued: usize,
    pub suggestions: usize,
    pub archived: bool,
    /// How the last reply ended: `done`, `failed` or `stopped`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    /// What went wrong in a reply that failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
    /// Why the next message did not start.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queue_error: Option<String>,
    /// How its last message was run, for starting another chat the same way.
    #[serde(skip)]
    pub choice: Option<Value>,
}

/// What a live viewer gets.
#[derive(Debug, Clone)]
pub enum Watched {
    Event {
        chat_id: String,
        turn_id: String,
        event: Arc<Value>,
    },
    Changed {
        chat_id: String,
        rev: u64,
    },
}

/// The running reply as it is now.
pub struct Live {
    pub turn_id: String,
    pub agent: String,
    pub started_at: u64,
    /// When the agent last said or did anything.
    pub heard_at: u64,
    pub reply: Value,
    /// Requests for an approval and questions that wait for an answer.
    pub waiting: Vec<Value>,
}

struct Turn {
    file_requests: Option<HashMap<String, SyncSender<Value>>>,
    id: String,
    agent: String,
    model: Option<String>,
    model_id: Option<String>,
    model_label: Option<String>,
    effort: Option<String>,
    permission_mode: PermissionMode,
    cwd: String,
    from_others: bool,
    auto_continue: bool,
    started_at: u64,
    acc: TurnAccumulator,
    questions: BTreeMap<String, Value>,
    cloud: Option<Cloud>,
    heard: Instant,
    /// The connection to the cloud is gone; the turn there is not.
    lost: bool,
}

struct Loaded {
    doc: Map<String, Value>,
    used: Instant,
    /// A reply that could not be saved is only here. It is tried again until it is on disk.
    unsaved: bool,
}

impl Loaded {
    fn new(doc: Map<String, Value>) -> Self {
        Self {
            doc,
            used: Instant::now(),
            unsaved: false,
        }
    }
}

enum Pending {
    Start { chat_id: String, turn_id: String },
    Steer { params: Box<SendParams> },
}

enum Job {
    Finish {
        chat_id: String,
        turn_id: String,
        clean: bool,
    },
    Requeue(Box<SendParams>),
    MoveUp,
}

/// While it exists, no turn starts in this chat: its files are being changed.
pub struct Held<'a> {
    chats: &'a HubChats,
    chat_id: String,
}

impl Drop for Held<'_> {
    fn drop(&mut self) {
        let mut held = lock(&self.chats.held);
        if let Some(count) = held.get_mut(&self.chat_id) {
            *count -= 1;
            if *count == 0 {
                held.remove(&self.chat_id);
            }
        }
        drop(held);
        let _ = lock(&self.chats.jobs).send(Job::MoveUp);
    }
}

pub struct HubChats {
    dir: PathBuf,
    code: Arc<HubCode>,
    hub: Weak<Hub>,
    /// Taken before `turns` when both are needed. Held while a chat file is written.
    chats: Mutex<HashMap<String, Loaded>>,
    /// Never held during file access: the thread that reads all agents' output needs it.
    turns: Mutex<HashMap<String, Turn>>,
    /// Set before the hub ends. Nothing starts any more.
    closed: AtomicBool,
    pending: Mutex<HashMap<String, Pending>>,
    /// The list entries of chats as last saved, so that showing the list does not read every file.
    cards: Mutex<HashMap<String, ChatCard>>,
    watchers: Mutex<Vec<SyncSender<Watched>>>,
    jobs: Mutex<Sender<Job>>,
    seq: AtomicU64,
    me: Weak<HubChats>,
    /// When to look next for the answer of a cloud, by chat.
    looks: Mutex<HashMap<String, Instant>>,
    /// Cloud chats currently being polled, so concurrent looks never overlap.
    looking: Mutex<HashSet<String>>,
    /// Shared with everybody who is getting changes from a cloud right now.
    fetching: Arc<()>,
    /// Chats with a message that waits until fewer agents work, the longest waiting first.
    line: Mutex<VecDeque<String>>,
    /// Chats whose head queue item waits until a Unix timestamp (ms), e.g. after a usage limit.
    waits: Mutex<HashMap<String, u64>>,
    held: Mutex<HashMap<String, usize>>,
}

fn bad(message: &str) -> RpcError {
    RpcError::new(ERR_INVALID_PARAMS, message)
}

fn io_err(e: impl std::fmt::Display) -> RpcError {
    RpcError::new(
        ERR_CHAT_IO,
        format!("The chat could not be saved or read: {e}"),
    )
}

fn text_of<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    map.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn list_mut<'a>(doc: &'a mut Map<String, Value>, key: &str) -> &'a mut Vec<Value> {
    let slot = doc
        .entry(key.to_owned())
        .or_insert_with(|| Value::Array(Vec::new()));
    if !slot.is_array() {
        *slot = Value::Array(Vec::new());
    }
    match slot {
        Value::Array(list) => list,
        _ => unreachable!("set to an array above"),
    }
}

fn list<'a>(doc: &'a Map<String, Value>, key: &str) -> &'a [Value] {
    doc.get(key)
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn id_is(entry: &Value, id: &str) -> bool {
    entry.get("id").and_then(Value::as_str) == Some(id)
}

fn rev_of(doc: &Map<String, Value>) -> u64 {
    doc.get("rev").and_then(Value::as_u64).unwrap_or(0)
}

fn short_title(text: &str) -> String {
    let line = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    let mut title: String = line.trim().chars().take(70).collect();
    if line.trim().chars().count() > 70 {
        title.push('…');
    }
    title
}

fn preview_of(doc: &Map<String, Value>) -> String {
    list(doc, "messages")
        .iter()
        .rev()
        .filter_map(|m| m.get("text").and_then(Value::as_str))
        .find(|t| !t.trim().is_empty())
        .map(|t| {
            t.split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(140)
                .collect()
        })
        .unwrap_or_default()
}

fn last_reply(doc: &Map<String, Value>) -> Option<&Value> {
    list(doc, "messages")
        .iter()
        .rev()
        .find(|m| m.get("role").and_then(Value::as_str) == Some("assistant"))
}

/// How the last reply ended. `None`: there is none yet, or it is still being written.
fn result_of(doc: &Map<String, Value>) -> Option<&'static str> {
    let is = |m: &Value, key: &str| m.get(key).and_then(Value::as_bool) == Some(true);
    let last = last_reply(doc)?;
    if is(last, "inProgress") {
        None
    } else if is(last, "interrupted") {
        Some("stopped")
    } else if is(last, "failed") || last.get("error").is_some_and(|e| !e.is_null()) {
        Some("failed")
    } else {
        Some("done")
    }
}

/// The conversation so far, for an agent that was not part of it. The newest messages win.
fn briefing(messages: &[Value], text: &str, limit: usize) -> Option<String> {
    let said = retell(messages.iter().rev(), limit)?;
    Some(format!(
        "This conversation started before you joined it. What was said so far:\n\n{said}\n\nEnd of the earlier conversation. The user now writes:\n\n{text}"
    ))
}

/// What the user and the agents of other providers said since this agent got its last message.
fn meanwhile(messages: &[Value], agent: &str, since: u64, text: &str) -> Option<String> {
    let since = format_iso_utc_ms(since);
    let mut missed: Vec<&Value> = Vec::new();
    let mut answered_by = None;
    for message in messages.iter().rev() {
        let field = |key: &str| message.get(key).and_then(Value::as_str);
        if field("at").is_none_or(|at| at <= since.as_str()) {
            continue;
        }
        if field("role") == Some("assistant") {
            answered_by = field("agent");
        }
        if answered_by.is_some_and(|by| by != agent) {
            missed.push(message);
        }
    }
    let said = retell(missed.into_iter(), BRIEFING_CHARS)?;
    Some(format!(
        "Since your last answer the user went on with other agents. What was said:\n\n{said}\n\nEnd of that part. The user now writes to you:\n\n{text}"
    ))
}

/// The newest messages that fit, in order. `messages` starts with the newest.
fn retell<'a>(messages: impl Iterator<Item = &'a Value>, limit: usize) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    let mut size = 0;
    for message in messages {
        let who = match message.get("role").and_then(Value::as_str) {
            Some("user") => "User",
            Some("assistant") => "Assistant",
            _ => continue,
        };
        let said = message
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if said.is_empty() {
            continue;
        }
        let mut entry = format!("{who}:\n{said}");
        let length = entry.chars().count();
        if size + length > limit {
            let room = limit - size;
            if room > 400 {
                let tail: String = entry.chars().skip(length - room).collect();
                entry = format!("{who} (the beginning is left out):\n{tail}");
                parts.push(entry);
            }
            break;
        }
        size += length;
        parts.push(entry);
    }
    if parts.is_empty() {
        return None;
    }
    parts.reverse();
    Some(parts.join("\n\n"))
}

fn is_continue_text(text: &str) -> bool {
    text.trim()
        .trim_end_matches(['.', '!'])
        .trim_end()
        .eq_ignore_ascii_case("continue")
}

/// Howard Hinnant's civil-date to Unix days algorithm (works identically on Unix & Windows).
fn days_from_civil(year: i64, month: u8, day: u8) -> i64 {
    let y = year - i64::from(month <= 2);
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = i64::from(month);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, u8, u8) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    (y + i64::from(m <= 2), m as u8, d as u8)
}

#[derive(Clone, Copy)]
struct LocalTm {
    year: i32,
    month: u8,
    day: u8,
    hour: u8,
    minute: u8,
}

#[cfg(windows)]
#[repr(C)]
struct CrtTm {
    tm_sec: i32,
    tm_min: i32,
    tm_hour: i32,
    tm_mday: i32,
    tm_mon: i32,
    tm_year: i32,
    tm_wday: i32,
    tm_yday: i32,
    tm_isdst: i32,
}

#[cfg(windows)]
extern "C" {
    fn _localtime64_s(tm: *mut CrtTm, time: *const i64) -> i32;
    fn _mktime64(tm: *mut CrtTm) -> i64;
}

fn local_tm_from_secs(secs: i64) -> Option<LocalTm> {
    #[cfg(unix)]
    {
        #[allow(deprecated)]
        let t = secs as libc::time_t;
        let out = unsafe {
            let mut tm: libc::tm = std::mem::zeroed();
            if libc::localtime_r(&t, &mut tm).is_null() {
                return None;
            }
            tm
        };
        Some(LocalTm {
            year: out.tm_year + 1900,
            month: (out.tm_mon + 1) as u8,
            day: out.tm_mday as u8,
            hour: out.tm_hour as u8,
            minute: out.tm_min as u8,
        })
    }
    #[cfg(windows)]
    {
        let out = unsafe {
            let mut tm: CrtTm = std::mem::zeroed();
            if _localtime64_s(&mut tm, &secs) != 0 {
                return None;
            }
            tm
        };
        Some(LocalTm {
            year: out.tm_year + 1900,
            month: (out.tm_mon + 1) as u8,
            day: out.tm_mday as u8,
            hour: out.tm_hour as u8,
            minute: out.tm_min as u8,
        })
    }
}

fn local_to_unix_ms(year: i32, month: u8, day: i32, hour: u8, minute: u8) -> Option<u64> {
    #[cfg(unix)]
    let secs = {
        let mut tm: libc::tm = unsafe { std::mem::zeroed() };
        tm.tm_year = year - 1900;
        tm.tm_mon = i32::from(month) - 1;
        tm.tm_mday = day;
        tm.tm_hour = i32::from(hour);
        tm.tm_min = i32::from(minute);
        tm.tm_sec = 0;
        tm.tm_isdst = -1;
        unsafe { libc::mktime(&mut tm) as i64 }
    };
    #[cfg(windows)]
    let secs = {
        let mut tm: CrtTm = unsafe { std::mem::zeroed() };
        tm.tm_year = year - 1900;
        tm.tm_mon = i32::from(month) - 1;
        tm.tm_mday = day;
        tm.tm_hour = i32::from(hour);
        tm.tm_min = i32::from(minute);
        tm.tm_sec = 0;
        tm.tm_isdst = -1;
        unsafe { _mktime64(&mut tm) }
    };
    if secs < 0 {
        return None;
    }
    u64::try_from(secs).ok().map(|s| s.saturating_mul(1_000))
}

fn utc_to_unix_ms(year: i64, month: u8, day: u8, hour: u8, minute: u8) -> Option<u64> {
    let days = days_from_civil(year, month, day);
    let secs = days
        .checked_mul(86_400)?
        .checked_add(i64::from(hour) * 3_600 + i64::from(minute) * 60)?;
    u64::try_from(secs).ok().map(|s| s.saturating_mul(1_000))
}

/// Resolves a limit notice's reset time into an absolute Unix timestamp in ms in this hub's timezone.
fn resolve_limit_reset_ms(raw: &str, now_ms: u64) -> Option<u64> {
    const MINUTE_ROLLOVER_MS: u64 = 60_000;
    match parse_limit_reset(raw)? {
        LimitReset::InMs(ms) => Some(now_ms.saturating_add(ms)),
        LimitReset::WallClock {
            month,
            day,
            hour,
            minute,
            utc,
        } => {
            let now_secs = (now_ms / 1_000) as i64;
            let ts = if utc {
                let (ref_year, ref_mon, ref_day) = civil_from_days(now_secs.div_euclid(86_400));
                if let (Some(m), Some(d)) = (month, day) {
                    let mut t = utc_to_unix_ms(ref_year, m, d, hour, minute)?;
                    if t <= now_ms.saturating_sub(86_400_000) {
                        t = utc_to_unix_ms(ref_year + 1, m, d, hour, minute)?;
                    }
                    t
                } else {
                    let mut t = utc_to_unix_ms(ref_year, ref_mon, ref_day, hour, minute)?;
                    if t <= now_ms.saturating_sub(MINUTE_ROLLOVER_MS) {
                        t = t.saturating_add(86_400_000);
                    }
                    t
                }
            } else {
                let ref_tm = local_tm_from_secs(now_secs)?;
                if let (Some(m), Some(d)) = (month, day) {
                    let mut t = local_to_unix_ms(ref_tm.year, m, i32::from(d), hour, minute)?;
                    if t <= now_ms.saturating_sub(86_400_000) {
                        t = local_to_unix_ms(ref_tm.year + 1, m, i32::from(d), hour, minute)?;
                    }
                    t
                } else {
                    let mut t = local_to_unix_ms(
                        ref_tm.year,
                        ref_tm.month,
                        i32::from(ref_tm.day),
                        hour,
                        minute,
                    )?;
                    if t <= now_ms.saturating_sub(MINUTE_ROLLOVER_MS) {
                        // Bump by calendar day via mktime so DST transitions stay accurate.
                        t = local_to_unix_ms(
                            ref_tm.year,
                            ref_tm.month,
                            i32::from(ref_tm.day) + 1,
                            hour,
                            minute,
                        )?;
                    }
                    t
                }
            };
            Some(ts.saturating_add(MINUTE_ROLLOVER_MS))
        }
    }
}

fn reset_wait_note(agent: Option<&str>, not_before_ms: u64) -> String {
    let label = match agent {
        Some("codex") => "Codex",
        Some("claude") => "Claude",
        Some("gemini") => "Gemini",
        Some("copilot") => "Copilot",
        Some("grok") => "Grok",
        Some(other) if !other.is_empty() => other,
        _ => "usage",
    };
    if let Some(tm) = local_tm_from_secs((not_before_ms / 1_000) as i64) {
        format!(
            "{WAIT_RESET_PREFIX} for {:02}:{:02} when {label} resets.",
            tm.hour, tm.minute
        )
    } else {
        format!("{WAIT_RESET_PREFIX} for when {label} resets.")
    }
}

/// Whether a reply ends in the provider's own refusal: a spent limit, a lost sign-in, a blocked account. The tools report
/// these as an ordinary answer. Sending the next message anyway would hammer an account that was just told to stop.
fn refused_by_provider(text: &str) -> bool {
    if is_limit_notice(text) {
        return true;
    }
    let last = text.trim().lines().last().unwrap_or("").trim();
    let head = last.to_ascii_lowercase();
    last.len() <= 600
        && (head.starts_with("failed to authenticate")
            || head.starts_with("upstream unavailable")
            || head.starts_with("api error:")
            || head.contains(" exited with code ")
            || head.split_once(" error:").is_some_and(|(who, _)| {
                matches!(who, "claude" | "codex" | "gemini" | "copilot" | "grok")
            }))
}

fn write_snapshot(message: &mut Map<String, Value>, snapshot: &TurnSnapshot) {
    message.insert("text".into(), json!(snapshot.text));
    if !snapshot.thoughts.is_empty() {
        message.insert("thoughts".into(), json!(snapshot.thoughts));
        message.insert("thoughtOffsets".into(), json!(snapshot.thought_offsets));
    }
    if !snapshot.tools.is_empty() {
        message.insert("tools".into(), json!(snapshot.tools));
    }
    for (key, value) in [
        ("usage", snapshot.usage.clone()),
        ("model", snapshot.model.as_ref().map(|m| json!(m))),
        ("error", snapshot.error.as_ref().map(|e| json!(e))),
        ("costUsd", snapshot.cost_usd.map(|c| json!(c))),
    ] {
        if let Some(value) = value {
            message.insert(key.into(), value);
        }
    }
}

impl HubChats {
    pub fn start(code: Arc<HubCode>, hub: &Arc<Hub>) -> Arc<Self> {
        let (tx, rx) = mpsc::channel();
        let this = Arc::new_cyclic(|me| Self {
            dir: code.home().chats(),
            line: Mutex::default(),
            waits: Mutex::default(),
            held: Mutex::default(),
            closed: AtomicBool::new(false),
            code,
            hub: Arc::downgrade(hub),
            chats: Mutex::new(HashMap::new()),
            turns: Mutex::new(HashMap::new()),
            pending: Mutex::new(HashMap::new()),
            cards: Mutex::new(HashMap::new()),
            watchers: Mutex::new(Vec::new()),
            jobs: Mutex::new(tx),
            seq: AtomicU64::new(1),
            me: me.clone(),
            looks: Mutex::new(HashMap::new()),
            looking: Mutex::new(HashSet::new()),
            fetching: Arc::default(),
        });
        this.watch_clouds();
        let weak = Arc::downgrade(&this);
        let _ = thread::Builder::new()
            .name("clankerd-hub-chats".into())
            .spawn(move || {
                let mut moved = Instant::now();
                let mut saved = Instant::now();
                loop {
                    let job = rx.recv_timeout(CHECKPOINT);
                    let Some(this) = weak.upgrade() else { break };
                    match job {
                        Ok(Job::Finish {
                            chat_id,
                            turn_id,
                            clean,
                        }) => this.finish(&chat_id, &turn_id, clean),
                        Ok(Job::Requeue(params)) => this.requeue(*params),
                        Ok(Job::MoveUp) => this.move_up(),
                        Err(RecvTimeoutError::Timeout) => {
                            if moved.elapsed() > MOVE_UP {
                                moved = Instant::now();
                                this.move_up();
                            }
                        }
                        Err(RecvTimeoutError::Disconnected) => break,
                    }
                    if saved.elapsed() >= CHECKPOINT {
                        this.checkpoint();
                        saved = Instant::now();
                    }
                }
            });
        this
    }

    // --- Files ---------------------------------------------------------------------------------

    fn path(&self, chat_id: &str) -> PathBuf {
        self.dir.join(format!("{chat_id}.json"))
    }

    fn check_id(id: &str) -> Result<(), RpcError> {
        if is_valid_chat_id(id) && !id.ends_with(".lock") {
            Ok(())
        } else {
            Err(bad("invalid chatId"))
        }
    }

    fn read(&self, chat_id: &str) -> io::Result<Option<Map<String, Value>>> {
        let raw = match fs::read(self.path(chat_id)) {
            Ok(raw) => raw,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        match serde_json::from_slice(&raw) {
            Ok(Value::Object(doc)) => Ok(Some(doc)),
            _ => Err(io::Error::new(io::ErrorKind::InvalidData, "damaged file")),
        }
    }

    /// Loads a chat when needed. A reply that was running when the hub ended is closed here.
    fn load<'a>(
        &self,
        chats: &'a mut HashMap<String, Loaded>,
        chat_id: &str,
    ) -> Result<Option<&'a mut Map<String, Value>>, RpcError> {
        Self::check_id(chat_id)?;
        if !chats.contains_key(chat_id) {
            let Some(mut doc) = self.read(chat_id).map_err(io_err)? else {
                return Ok(None);
            };
            if !lock(&self.turns).contains_key(chat_id) {
                let running = self.running_file(chat_id);
                if let Some(Value::Object(last)) = fs::read(&running)
                    .ok()
                    .and_then(|raw| serde_json::from_slice(&raw).ok())
                {
                    take_up(&mut doc, last);
                }
                if close_interrupted(&mut doc) {
                    self.write(chat_id, &mut doc)?;
                }
                let _ = fs::remove_file(running);
            }
            if chats.len() >= LOADED_CHATS {
                let turns = lock(&self.turns);
                let oldest = chats
                    .iter()
                    .filter(|(id, c)| !turns.contains_key(*id) && !c.unsaved)
                    .min_by_key(|(_, c)| c.used)
                    .map(|(id, _)| id.clone());
                drop(turns);
                if let Some(id) = oldest {
                    chats.remove(&id);
                }
            }
            chats.insert(chat_id.to_owned(), Loaded::new(doc));
        }
        Ok(chats.get_mut(chat_id).map(|c| {
            c.used = Instant::now();
            &mut c.doc
        }))
    }

    fn need<'a>(
        &self,
        chats: &'a mut HashMap<String, Loaded>,
        chat_id: &str,
    ) -> Result<&'a mut Map<String, Value>, RpcError> {
        self.load(chats, chat_id)?.ok_or_else(|| {
            RpcError::new(
                ERR_UNKNOWN_CHAT,
                "This chat does not exist on this computer.",
            )
        })
    }

    /// The text of a reply that is still running, apart from the chat: saving it does not write the whole chat again.
    fn running_file(&self, chat_id: &str) -> PathBuf {
        self.code.home().running().join(format!("{chat_id}.json"))
    }

    /// Changes a chat. Either the change is on disk afterwards, or the chat is as it was: a message that could not
    /// be saved must not count as sent.
    fn edit<T>(
        &self,
        chats: &mut HashMap<String, Loaded>,
        chat_id: &str,
        change: impl FnOnce(&mut Map<String, Value>) -> Result<T, RpcError>,
    ) -> Result<T, RpcError> {
        let doc = self.need(chats, chat_id)?;
        let before = doc.clone();
        let done = change(doc);
        if done.is_err() {
            *doc = before;
        }
        done
    }

    /// The same for a chat that may not exist yet. When the change fails, a new one does not exist afterwards either.
    fn edit_or_make<T>(
        &self,
        chats: &mut HashMap<String, Loaded>,
        chat_id: &str,
        change: impl FnOnce(&mut Map<String, Value>) -> Result<T, RpcError>,
    ) -> Result<T, RpcError> {
        let created = self.load(chats, chat_id)?.is_none();
        if created {
            chats.insert(chat_id.to_owned(), Loaded::new(new_doc(chat_id)));
        }
        let done = self.edit(chats, chat_id, change);
        if done.is_err() && created {
            chats.remove(chat_id);
        }
        done
    }

    /// Saves under a new revision.
    fn write(&self, chat_id: &str, doc: &mut Map<String, Value>) -> Result<u64, RpcError> {
        let rev = rev_of(doc) + 1;
        doc.insert("rev".into(), json!(rev));
        doc.insert("updatedAt".into(), json!(now_iso_utc()));
        write_json_atomic_ref(&self.path(chat_id), doc).map_err(io_err)?;
        if let Some(card) = self.card(doc) {
            lock(&self.cards).insert(chat_id.to_owned(), card);
        }
        Ok(rev)
    }

    /// Cheap existence check without cloning the chat document or reading its `Place`.
    pub fn exists(&self, chat_id: &str) -> Result<bool, RpcError> {
        let mut chats = lock(&self.chats);
        Ok(self.load(&mut chats, chat_id)?.is_some())
    }

    fn changed(&self, chat_id: &str, rev: u64) {
        self.tell(&Watched::Changed {
            chat_id: chat_id.to_owned(),
            rev,
        });
        if let Some(hub) = self.hub.upgrade() {
            hub.broadcast_notification(
                Some(chat_id.to_owned()),
                METHOD_CHANGED,
                json!({ "chatId": chat_id, "rev": rev, "state": self.state_of(chat_id) }),
            );
        }
    }

    // --- Live viewers --------------------------------------------------------------------------

    pub fn watch(&self) -> mpsc::Receiver<Watched> {
        let (tx, rx) = mpsc::sync_channel(WATCH_BACKLOG);
        lock(&self.watchers).push(tx);
        rx
    }

    /// A viewer that does not keep up is dropped; it reconnects and loads the chat again.
    fn tell(&self, what: &Watched) {
        lock(&self.watchers).retain(|w| match w.try_send(what.clone()) {
            Ok(()) => true,
            Err(TrySendError::Full(_) | TrySendError::Disconnected(_)) => false,
        });
    }

    // --- Requests ------------------------------------------------------------------------------

    fn state_of(&self, chat_id: &str) -> &'static str {
        let (running, questions) = lock(&self.turns)
            .get(chat_id)
            .map_or((false, 0), |t| (true, t.questions.len()));
        let approvals = self
            .hub
            .upgrade()
            .map_or(0, |h| h.pending_approvals(chat_id).len());
        match (running, questions + approvals) {
            (false, _) => "idle",
            (true, 0) => "running",
            (true, _) => "waiting",
        }
    }

    pub fn is_running(&self, chat_id: &str) -> bool {
        lock(&self.turns).contains_key(chat_id)
    }

    /// Deliver only to editors watching this chat. The first successful copy wins.
    /// No turn lock is held during the transfer, and ending the turn drops the senders.
    pub fn request_file(&self, params: Value) -> Result<Value, RpcError> {
        let chat = params["chatId"]
            .as_str()
            .ok_or_else(|| bad("Missing chat."))?;
        let path = crate::project_files::relative(params["path"].as_str().unwrap_or_default())?;
        let place = self
            .code
            .place(chat)
            .ok_or_else(|| bad("No shared project."))?;
        let hub = self
            .hub
            .upgrade()
            .ok_or_else(|| io_err("Hub is closing."))?;
        let (tx, rx) = mpsc::sync_channel(16);
        let id = self.seq.fetch_add(1, Ordering::Relaxed).to_string();
        let expected = {
            let mut turns = lock(&self.turns);
            // Exclude active `pull-file` RPC callers (including this one), which also
            // register as connected hub clients while awaiting `clanker/hub.requestFile`.
            let active_requesters: usize = turns
                .values()
                .filter_map(|t| t.file_requests.as_ref())
                .map(HashMap::len)
                .sum();
            let expected = hub.client_count().saturating_sub(active_requesters + 1);
            if expected == 0 {
                return Err(io_err("No connected editor returned this project file. Check the path, computer and file sharing rules."));
            }
            let requests = turns
                .get_mut(chat)
                .filter(|t| params["turnId"] == t.id)
                .and_then(|t| t.file_requests.as_mut())
                .ok_or_else(|| bad("File requests require an active owner turn."))?;
            if requests.len() >= 4 {
                return Err(bad("Too many concurrent file requests."));
            }
            requests.insert(id.clone(), tx);
            expected
        };
        hub.broadcast_notification(Some(chat.to_owned()), METHOD_CHANGED, json!({
            "chatId":chat, "turnId":params["turnId"], "fileRequest": {
                "id":id,"path":path,"project":place.project,"origin":place.origin.as_deref().map(code_git::origin_key),"computer":params["computer"].as_str()
            }
        }));
        let deadline = Instant::now() + Duration::from_secs(45);
        let mut misses = 0usize;
        let mut result = Err(io_err("No connected editor returned this project file. Check the path, computer and file sharing rules."));
        while let Ok(answer) = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            if answer["path"].is_string() {
                result = Ok(answer);
                break;
            }
            misses += 1;
            if params["computer"].is_string() || misses >= expected {
                break;
            }
        }
        if let Some(requests) = lock(&self.turns)
            .get_mut(chat)
            .and_then(|t| t.file_requests.as_mut())
        {
            requests.remove(&id);
        }
        // Clean up any losing concurrent upload that arrived just after the winner.
        while let Ok(extra) = rx.try_recv() {
            if let Some(path) = extra["path"].as_str() {
                let _ = fs::remove_file(path);
            }
        }
        result
    }

    pub fn file_answer(&self, params: Value) -> Result<Value, RpcError> {
        let id = params["id"].as_str().unwrap_or_default();
        let chat = params["chatId"].as_str().unwrap_or_default();
        let attachments_dir = self.code.home().attachments().join(chat);
        let validated_file = match params["path"].as_str() {
            Some(file) => {
                if Path::new(file).parent() != Some(attachments_dir.as_path())
                    || !Path::new(file).is_file()
                {
                    return Err(bad("Expected a chat attachment."));
                }
                Some(file)
            }
            None => None,
        };
        let tx = lock(&self.turns)
            .get(chat)
            .filter(|t| params["turnId"] == t.id)
            .and_then(|t| t.file_requests.as_ref()?.get(id).cloned());
        let Some(tx) = tx else {
            if let Some(file) = validated_file {
                let _ = fs::remove_file(file);
            }
            return Err(bad("File request expired."));
        };
        let mut reply = json!({"computer":params["computer"].as_str()});
        if let Some(file) = validated_file {
            reply["path"] = json!(file);
        }
        if tx.try_send(reply).is_err() {
            if let Some(file) = validated_file {
                let _ = fs::remove_file(file);
            }
            return Err(bad("File request expired."));
        }
        Ok(json!({}))
    }

    fn card(&self, doc: &Map<String, Value>) -> Option<ChatCard> {
        let id = text_of(doc, "id")?.to_owned();
        Some(ChatCard {
            title: text_of(doc, "title").unwrap_or("New chat").to_owned(),
            project: text_of(doc, "project").map(str::to_owned),
            agent: text_of(doc, "agent").map(str::to_owned),
            model_label: text_of(doc, "modelLabel").map(str::to_owned),
            preview: preview_of(doc),
            updated_at: text_of(doc, "updatedAt").unwrap_or("").to_owned(),
            rev: rev_of(doc),
            state: self.state_of(&id).to_owned(),
            queued: list(doc, "queue").len(),
            suggestions: list(doc, "suggestions").len(),
            archived: doc.get("archived").and_then(Value::as_bool) == Some(true),
            result: result_of(doc).map(str::to_owned),
            error: result_of(doc)
                .filter(|r| *r == "failed")
                .and_then(|_| last_reply(doc)?.get("error")?.as_str())
                .map(|why| why.chars().take(200).collect()),
            permission_mode: text_of(doc, "permissionMode").map(str::to_owned),
            queue_error: text_of(doc, "queueError").map(str::to_owned),
            choice: text_of(doc, "agent").map(|agent| {
                let mut choice = json!({ "agent": agent });
                for key in ["model", "modelId", "modelLabel", "effort"] {
                    if let Some(value) = text_of(doc, key) {
                        choice[key] = json!(value);
                    }
                }
                choice
            }),
            id,
        })
    }

    pub fn list(&self) -> Result<Vec<ChatCard>, RpcError> {
        let mut cards = Vec::new();
        let entries = match fs::read_dir(&self.dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(cards),
            Err(e) => return Err(io_err(e)),
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(id) = name.strip_suffix(".json").filter(|id| is_valid_chat_id(id)) else {
                continue;
            };
            let known = lock(&self.cards).get(id).cloned();
            let card = match known {
                Some(mut card) => {
                    self.state_of(id).clone_into(&mut card.state);
                    Some(card)
                }
                None => {
                    let card = self.read(id).ok().flatten().and_then(|doc| self.card(&doc));
                    if let Some(card) = &card {
                        // Saved in between: that entry is newer.
                        lock(&self.cards)
                            .entry(id.to_owned())
                            .or_insert_with(|| card.clone());
                    }
                    card
                }
            };
            cards.extend(card);
        }
        cards.sort_by(|a, b| {
            b.updated_at
                .cmp(&a.updated_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(cards)
    }

    /// Agents and models of earlier chats, the latest first, each once.
    pub fn used_models(&self) -> Result<Vec<Value>, RpcError> {
        let mut used: Vec<Value> = Vec::new();
        for card in self.list()?.into_iter().take(100) {
            if let Some(choice) = card.choice.filter(|c| !used.contains(c)) {
                used.push(choice);
            }
        }
        used.truncate(12);
        Ok(used)
    }

    /// Gives a chat that has no agent yet the one that was used last, so that its first message can start.
    pub fn choose_like_before(&self, chat_id: &str, tools: &[ToolInfo]) -> Result<(), RpcError> {
        let usable = |agent: &str| {
            tools
                .iter()
                .any(|t| t.agent == agent && t.signed_in != Some(false))
        };
        let choice = self
            .used_models()?
            .into_iter()
            .find(|c| c["agent"].as_str().is_some_and(usable))
            .or_else(|| {
                let tool = tools
                    .iter()
                    .find(|t| usable(&t.agent) && locate::command_name(&t.agent).is_some())?;
                Some(json!({ "agent": tool.agent }))
            });
        let mut chats = lock(&self.chats);
        self.edit(&mut chats, chat_id, |doc| {
            if let Some(Value::Object(choice)) = choice.filter(|_| text_of(doc, "agent").is_none())
            {
                doc.extend(choice);
                self.write(chat_id, doc)?;
            }
            Ok(())
        })
    }

    pub fn get(&self, params: &GetParams) -> Result<Value, RpcError> {
        let mut chats = lock(&self.chats);
        let doc = self.need(&mut chats, &params.chat_id)?;
        let live = lock(&self.turns).get(&params.chat_id).map(|t| {
            (
                t.id.clone(),
                t.agent.clone(),
                t.started_at,
                t.acc.snapshot(),
                t.questions.values().cloned().collect::<Vec<_>>(),
            )
        });
        let rev = rev_of(doc);
        if live.is_none() && params.have == Some(rev) {
            return Ok(json!({ "unchanged": true, "rev": rev }));
        }
        let all_messages = list(doc, "messages");
        let total = all_messages.len();
        let start = params.last.map_or(0, |last| total.saturating_sub(last));
        let mut out = Map::with_capacity(doc.len());
        for (k, v) in doc.iter() {
            if k == "sessions" || k == "messages" {
                continue;
            }
            out.insert(k.clone(), v.clone());
        }
        let sliced: Vec<Value> = all_messages[start..].to_vec();
        out.insert("messages".into(), Value::Array(sliced));
        drop(chats);
        let mut running = Value::Null;
        if let Some((turn_id, agent, started_at, snapshot, _)) = &live {
            running = json!({ "turnId": turn_id, "agent": agent, "startedAt": started_at });
            if let Some(message) = list_mut(&mut out, "messages")
                .iter_mut()
                .rev()
                .find(|m| id_is(m, turn_id))
                .and_then(Value::as_object_mut)
            {
                write_snapshot(message, snapshot);
            }
        }
        let mut waiting: Vec<Value> = live.map(|l| l.4).unwrap_or_default();
        if let Some(hub) = self.hub.upgrade() {
            waiting.extend(hub.pending_approvals(&params.chat_id));
        }
        Ok(json!({
            "chat": out,
            "rev": rev,
            "total": total,
            "running": running,
            "waiting": waiting,
            "place": self.code.place(&params.chat_id),
        }))
    }

    /// The chats an agent works in right now, the longest running first.
    pub fn working(&self) -> Vec<String> {
        let mut all: Vec<(u64, String)> = lock(&self.turns)
            .iter()
            .map(|(chat, t)| (t.started_at, chat.clone()))
            .collect();
        all.sort();
        all.into_iter().map(|(_, chat)| chat).collect()
    }

    /// The running reply without reading the whole chat, for viewers that follow along.
    pub fn live(&self, chat_id: &str) -> Option<Live> {
        let mut live = lock(&self.turns).get(chat_id).map(|t| {
            let mut reply = Map::new();
            write_snapshot(&mut reply, &t.acc.snapshot());
            Live {
                turn_id: t.id.clone(),
                agent: t.agent.clone(),
                started_at: t.started_at,
                heard_at: now_unix_ms().saturating_sub(t.heard.elapsed().as_millis() as u64),
                reply: Value::Object(reply),
                waiting: t.questions.values().cloned().collect(),
            }
        })?;
        if let Some(hub) = self.hub.upgrade() {
            live.waiting.extend(hub.pending_approvals(chat_id));
        }
        Some(live)
    }

    pub fn open(&self, params: OpenParams) -> Result<Value, RpcError> {
        let said: Vec<&str> = params
            .messages
            .iter()
            .filter_map(|m| m.get("text").and_then(Value::as_str))
            .collect();
        if !said.is_empty() {
            let whose = SendParams {
                chat_id: params.chat_id.clone(),
                ..SendParams::default()
            };
            self.check_text(&said.join("\n\n"), &whose)?;
        }
        let mut chats = lock(&self.chats);
        let chat_id = params.chat_id.clone();
        let created = self.load(&mut chats, &chat_id)?.is_none();
        let done = self.edit_or_make(&mut chats, &chat_id, |doc| {
            self.open_in(doc, params, created)
        });
        drop(chats);
        let (dirty, rev) = done?;
        if dirty {
            self.changed(&chat_id, rev);
        }
        Ok(json!({ "created": created, "rev": rev }))
    }

    fn open_in(
        &self,
        doc: &mut Map<String, Value>,
        params: OpenParams,
        created: bool,
    ) -> Result<(bool, u64), RpcError> {
        let mut dirty = created;
        // Whoever brings the chat here wants to go on with it here.
        if doc.remove(MOVED).is_some() {
            doc.remove("queuePaused"); // that was for the move
            dirty = true;
        }
        dirty |= bring_back(doc, true);
        for (key, value) in [("title", &params.title), ("project", &params.project)] {
            if let Some(value) = value.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
                if text_of(doc, key) != Some(value) {
                    if key == "title" {
                        doc.remove(BORROWED);
                    }
                    doc.insert(key.into(), json!(value));
                    dirty = true;
                }
            }
        }
        if created && params.borrowed_title {
            doc.insert(BORROWED.into(), json!(true));
        }
        if let Some(key) = params.wants_code.as_ref().filter(|_| created) {
            doc.insert(WANTS_CODE.into(), json!(key));
        }
        if let Some(cwd) = &params.cwd {
            if text_of(doc, "cwd") != Some(cwd) {
                let cwd = self.check_cwd(cwd)?;
                doc.insert("cwd".into(), json!(cwd));
                dirty = true;
            }
        }
        let known: Vec<String> = list(doc, "messages")
            .iter()
            .filter_map(|m| m.get("id").and_then(Value::as_str).map(str::to_owned))
            .collect();
        if lock(&self.turns).contains_key(&params.chat_id) {
            // What was said elsewhere cannot go in under a running turn, and a yes would lose it.
            let new = |m: &Value| !known.iter().any(|id| id_is(m, id));
            if params.messages.iter().any(new) {
                return Err(RpcError::new(
                    "CHAT_RUNNING",
                    "An earlier turn of this chat is still running there. Go on when it has ended.",
                ));
            }
        } else {
            for mut message in params.messages {
                let Some(map) = message.as_object_mut() else {
                    continue;
                };
                let Some(id) = text_of(map, "id").map(str::to_owned) else {
                    return Err(bad("every message needs an id"));
                };
                if !matches!(text_of(map, "role"), Some("user" | "assistant"))
                    || known.contains(&id)
                {
                    continue;
                }
                map.remove("inProgress");
                list_mut(doc, "messages").push(message);
                // Somebody else took part, so the agents' own sessions no longer know everything.
                doc.remove("sessions");
                doc.remove("cloud");
                doc.remove("clouds");
                dirty = true;
            }
        }
        let rev = if dirty {
            self.write(&params.chat_id, doc)?
        } else {
            rev_of(doc)
        };
        Ok((dirty, rev))
    }

    fn check_cwd(&self, cwd: &str) -> Result<String, RpcError> {
        let path = Path::new(cwd);
        // The folder of a chat without a project is the hub's own, so it can be made again.
        if path.parent() == Some(&self.code.home().loose()) {
            fs::create_dir_all(path).map_err(io_err)?;
        }
        if !path.is_absolute() || !path.is_dir() {
            return Err(bad("This folder does not exist on this computer."));
        }
        if self.code.rules.now()?.only_hub_folders {
            let real = |p: &Path| fs::canonicalize(p).map_err(io_err);
            if !real(path)?.starts_with(real(&self.code.home().work())?) {
                return Err(hub_rules::refuse(
                    "Agents work only in projects that were sent to this computer.",
                ));
            }
        }
        Ok(cwd.to_owned())
    }

    fn check_message(&self, params: &SendParams) -> Result<(), RpcError> {
        Self::check_id(&params.chat_id)?;
        Self::check_id(&params.id).map_err(|_| bad("invalid message id"))?;
        if params.text.trim().is_empty() && params.attachments.is_empty() {
            return Err(bad("The message is empty."));
        }
        // Both end up on a command line and in settings given there.
        let plain = |value: &Option<String>, more: &str, limit: usize| {
            value.as_deref().is_none_or(|v| {
                v.len() <= limit
                    && !v.starts_with('-')
                    && v.chars()
                        .all(|c| c.is_ascii_alphanumeric() || more.contains(c))
            })
        };
        if !plain(&params.model, "-_.:/@+[]() ", 160) || !plain(&params.effort, "-_", 40) {
            return Err(bad("This model cannot be chosen."));
        }
        if let Some(agent) = &params.agent {
            if locate::command_name(agent).is_none() {
                return Err(RpcError::new(
                    ERR_TOOL_MISSING,
                    format!("{agent} cannot run on another computer yet."),
                ));
            }
        }
        let own = self.code.home().attachments().join(&params.chat_id);
        for file in &params.attachments {
            let real = fs::canonicalize(file).ok();
            let inside = real
                .as_ref()
                .zip(fs::canonicalize(&own).ok())
                .is_some_and(|(f, dir)| f.starts_with(dir));
            if !inside {
                return Err(bad("An attachment is not on this computer. Send it again."));
            }
        }
        if let Some(cwd) = &params.cwd {
            self.check_cwd(cwd)?;
        }
        Ok(())
    }

    pub fn send(&self, params: SendParams) -> Result<SendResult, RpcError> {
        self.is_open()?;
        self.check_message(&params)?;
        self.check_prompt(&params)?;
        // Counting takes a while in a large folder, so it is done before anybody has to wait for the chats.
        self.code.check_space(&self.code.rules.now()?)?;
        self.bring_code(&params.chat_id)?;
        let chat_id = params.chat_id.clone();
        let mut chats = lock(&self.chats);
        self.is_open()?;
        let sent = self.edit_or_make(&mut chats, &chat_id, |doc| self.send_in(doc, params))?;
        if sent.state == SendState::Known {
            return Ok(sent);
        }
        if sent.state == SendState::Queued {
            self.next(&mut chats, &chat_id);
        }
        let rev = rev_of(self.need(&mut chats, &chat_id)?);
        drop(chats);
        self.changed(&chat_id, rev);
        Ok(sent)
    }

    fn send_in(
        &self,
        doc: &mut Map<String, Value>,
        params: SendParams,
    ) -> Result<SendResult, RpcError> {
        let known = list(doc, "messages")
            .iter()
            .chain(list(doc, "queue"))
            .any(|m| id_is(m, &params.id));
        let done = |state, turn_id| Ok(SendResult { state, turn_id });
        if known {
            return done(SendState::Known, None);
        }
        if let Some(to) = text_of(doc, MOVED) {
            return Err(RpcError::new(
                ERR_MOVED,
                format!("This chat goes on in another place now ({to}). Open it there."),
            ));
        }
        doc.remove("archived"); // it is in use again
        let running = lock(&self.turns).get(&params.chat_id).map(|t| t.id.clone());
        // The running turn may do more than what somebody else wrote.
        let first = params.steer && params.from_others;
        if let Some(turn_id) = running.as_ref().filter(|_| params.steer && !first) {
            self.steer(doc, params, turn_id)?;
            return done(SendState::Steered, Some(turn_id.clone()));
        }
        let chat_id = params.chat_id.clone();
        if running.is_some() || params.queue || is_handing(doc) {
            self.enqueue(doc, params, first)?;
        } else if self.has_room(&chat_id, params.cloud.is_some() || task_of(doc).is_some())? {
            let turn_id = self.begin(doc, params)?;
            return done(SendState::Started, Some(turn_id));
        } else {
            // It would run now if there were room, so it goes before what waits and does not mind a pause.
            let at = self.enqueue(doc, params, true)?;
            list_mut(doc, "queue")[at][NEXT] = json!(true);
        }
        self.write(&chat_id, doc)?;
        done(SendState::Queued, None)
    }

    /// Everything of a message that may reach an agent: `freshPrompt` takes the place of `prompt` in a new session.
    fn check_prompt(&self, params: &SendParams) -> Result<(), RpcError> {
        self.check_text(params.prompt.as_deref().unwrap_or(&params.text), params)?;
        params
            .fresh_prompt
            .as_deref()
            .map_or(Ok(()), |fresh| self.check_text(fresh, params))
    }

    /// The check of whoever runs this hub. It is asked here because a phone and a channel have no editor that asks.
    fn check_text(&self, text: &str, params: &SendParams) -> Result<(), RpcError> {
        let Some(command) = self.code.rules.now()?.prompt_check else {
            return Ok(());
        };
        let place = self.code.place(&params.chat_id);
        hub_rules::ask(
            &command,
            &json!({
                "event": "PrePrompt",
                "prompt": text,
                "agent": params.agent.as_deref().unwrap_or(""),
                "project": place.as_ref().map_or("", |p| &p.name),
                "workspace": place.as_ref().map_or("", |p| &p.dir),
                "by": params.from.as_deref().unwrap_or(""),
            }),
        )
    }

    /// How many agents work, how many chats wait for a place, and how many could not be saved yet.
    pub fn load_now(&self) -> (usize, usize, usize) {
        // One after the other. In a single expression all three locks would be held until its end, and in another
        // order than everywhere else: the whole hub would stand still.
        let running = lock(&self.turns).len();
        let waiting = lock(&self.line).len();
        let unsaved = lock(&self.chats).values().filter(|c| c.unsaved).count();
        (running, waiting, unsaved)
    }

    /// Takes no more work, if there is none now. Asked and decided under one lock: a message comes either before
    /// this and is done, or after it and is refused.
    pub fn close_if_idle(&self) -> bool {
        let chats = lock(&self.chats);
        let idle = lock(&self.turns).is_empty()
            && lock(&self.held).is_empty()
            && lock(&self.looking).is_empty()
            && Arc::strong_count(&self.fetching) == 1
            && chats.values().all(|c| !c.unsaved);
        if idle {
            self.closed.store(true, Ordering::SeqCst);
        }
        idle
    }

    /// The hub ends as soon as the running turns are done. What waits is on disk and goes on after the start.
    pub fn close(&self) {
        let _no_start = lock(&self.chats);
        self.closed.store(true, Ordering::SeqCst);
    }

    fn is_open(&self) -> Result<(), RpcError> {
        if self.closed.load(Ordering::SeqCst) {
            // The code of a lost connection: whoever sends keeps the message and tries again.
            return Err(RpcError::new(
                ERR_UNREACHABLE,
                "The hub is just being restarted. Try again in a moment.",
            ));
        }
        Ok(())
    }

    /// Whether another agent may start now. A message to a cloud needs no agent here.
    fn has_room(&self, chat_id: &str, cloud: bool) -> Result<bool, RpcError> {
        if lock(&self.held).contains_key(chat_id) {
            return Ok(false);
        }
        let most = self.code.rules.now()?.max_running;
        let working = lock(&self.turns)
            .values()
            .filter(|t| t.cloud.is_none())
            .count();
        Ok(cloud || working < most)
    }

    /// Keeps turns from starting in this chat, as long as the result lives. Fails when one is running.
    pub fn hold(&self, chat_id: &str) -> Result<Held<'_>, RpcError> {
        let _no_start = lock(&self.chats);
        if self.is_running(chat_id) {
            return Err(still_running());
        }
        *lock(&self.held).entry(chat_id.to_owned()).or_default() += 1;
        Ok(Held {
            chats: self,
            chat_id: chat_id.to_owned(),
        })
    }

    /// Gives the chats that wait for a place another chance, in their order.
    fn move_up(&self) {
        let waiting: Vec<String> = lock(&self.line).drain(..).collect();
        for chat_id in waiting {
            self.go_on(&chat_id);
        }
    }

    /// Something that a waiting message waited for is over.
    fn go_on(&self, chat_id: &str) {
        let mut chats = lock(&self.chats);
        let Ok(before) = self.need(&mut chats, chat_id).map(|doc| rev_of(doc)) else {
            return;
        };
        self.next(&mut chats, chat_id);
        let rev = chats.get(chat_id).map_or(before, |c| rev_of(&c.doc));
        drop(chats);
        if rev != before {
            self.changed(chat_id, rev);
        }
    }

    /// A task from Slack or Teams takes up no space before the owner accepts it.
    fn bring_code(&self, chat_id: &str) -> Result<(), RpcError> {
        let key = {
            let mut chats = lock(&self.chats);
            self.load(&mut chats, chat_id)?
                .and_then(|doc| text_of(doc, WANTS_CODE).map(str::to_owned))
        };
        let Some(key) = key else { return Ok(()) };
        self.code.prepare_known(chat_id, &key)?;
        let mut chats = lock(&self.chats);
        self.edit(&mut chats, chat_id, |doc| {
            doc.remove(WANTS_CODE);
            self.write(chat_id, doc).map(|_| ())
        })
    }

    /// `first`: before what waits, but behind others that came in front the same way. Returns the place in the queue.
    fn enqueue(
        &self,
        doc: &mut Map<String, Value>,
        params: SendParams,
        first: bool,
    ) -> Result<usize, RpcError> {
        let queue = list_mut(doc, "queue");
        if queue.len() >= MAX_QUEUE {
            return Err(bad("Too many messages are waiting in this chat."));
        }
        let mut item = serde_json::to_value(&params).map_err(io_err)?;
        item["at"] = json!(now_iso_utc());
        let at = if first {
            item[IN_FRONT] = json!(true);
            queue.iter().take_while(|m| m[IN_FRONT] == true).count()
        } else {
            queue.len()
        };
        queue.insert(at, item);
        Ok(at)
    }

    /// Builds the command, records both messages, saves, and only then starts the agent.
    fn begin(
        &self,
        doc: &mut Map<String, Value>,
        mut params: SendParams,
    ) -> Result<String, RpcError> {
        params.from_others |= goes_on_for_others(doc, &params.text);
        let hub = self
            .hub
            .upgrade()
            .ok_or_else(|| io_err("the hub is shutting down"))?;
        let chat_id = params.chat_id.clone();
        let cloud = params.cloud.or_else(|| {
            let last = task_of(doc)?.provider;
            let chosen = params.agent.as_deref().and_then(Cloud::of_agent);
            Some(chosen.unwrap_or(last))
        });
        let rules = self.code.rules.now()?;
        self.code.check_known_space(&rules)?;
        let mut task =
            cloud.map(|cloud| task_in(doc, cloud).unwrap_or_else(|| CloudTask::new(cloud)));
        let agent = params
            .agent
            .clone()
            .or_else(|| task.as_ref().map(|t| t.provider.agent().to_owned()))
            .or_else(|| text_of(doc, "agent").map(str::to_owned))
            .ok_or_else(|| bad("Choose an agent for this chat first."))?;
        rules.allows_agent(&agent)?;
        if let Some(task) = &task {
            self.check_cloud(&chat_id, task, &agent, &params)?;
        }
        let binary = match &task {
            Some(task) if task.provider.answers_later() => Some(PathBuf::new()), // `cloud` finds its own
            _ => locate::locate(&agent),
        }
        .ok_or_else(|| {
            RpcError::new(
                ERR_TOOL_MISSING,
                format!(
                    "{} is not installed on this computer.",
                    locate::command_name(&agent).unwrap_or(&agent)
                ),
            )
        })?;
        // Settings of the last message count only while the agent stays the same.
        let same = text_of(doc, "agent") == Some(&agent);
        let keep = |value: &Option<String>, key: &str| {
            value.clone().or_else(|| {
                (same && params.agent.is_none())
                    .then(|| text_of(doc, key).map(str::to_owned))
                    .flatten()
            })
        };
        let model = keep(&params.model, "model");
        let model_id = keep(&params.model_id, "modelId");
        let model_label = keep(&params.model_label, "modelLabel");
        let effort = keep(&params.effort, "effort");
        let usual = doc
            .get("permissionMode")
            .and_then(|v| serde_json::from_value(v.clone()).ok());
        // Whatever way a message of somebody else took to get here, it never runs with more.
        let permission_mode = match params.permission_mode.or(usual) {
            Some(mode) if !params.from_others => rules.permission(mode),
            _ => PermissionMode::Ask,
        };
        let cwd = match params.cwd.as_deref().or(text_of(doc, "cwd")) {
            Some(cwd) => self.check_cwd(cwd)?,
            None => match self.code.place(&chat_id) {
                Some(place) if Path::new(&place.dir).is_dir() => place.dir,
                _ => {
                    let dir = self.code.loose_dir(&chat_id)?;
                    dir.to_string_lossy().into_owned()
                }
            },
        };
        let resume = match &task {
            // A Claude session exists before the first message, but knows nothing of the chat yet. Gemini begins a new
            // conversation with every message.
            Some(task) => task.id.clone().filter(|_| task.since > 0),
            None => doc
                .get("sessions")
                .and_then(|s| s.get(&agent))
                .and_then(|s| s.get("id"))
                .and_then(Value::as_str)
                .map(str::to_owned),
        };
        let prompt = params.prompt.clone().unwrap_or_else(|| params.text.clone());
        let limit = match cloud {
            Some(Cloud::Gemini) => TERMINAL_CHARS,
            _ => BRIEFING_CHARS,
        };
        let briefed = briefing(list(doc, "messages"), &prompt, limit);
        let fresh = params.fresh_prompt.clone().or(briefed);
        let (prompt, fresh_prompt) = match (&resume, fresh) {
            (Some(_), fresh) => (prompt, fresh),
            (None, Some(fresh)) => (fresh, None),
            (None, None) => (prompt, None),
        };
        let prompt = match &task {
            Some(task) => {
                let knows = resume.as_ref().map(|_| task.since);
                let news = knows
                    .and_then(|since| meanwhile(list(doc, "messages"), &agent, since, &prompt));
                let branch = work_elsewhere(doc, task.provider, knows);
                news.unwrap_or(prompt)
                    + &branch.map_or_else(String::new, |b| cloud::work_so_far(&b))
            }
            None => prompt,
        };

        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let started_at = now_unix_ms();
        let turn_id = format!("turn-{started_at}-{seq}");
        let can_pull = task.is_none() && !params.from_others && self.code.place(&chat_id).is_some();
        let hint = if can_pull {
            let bin = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("clankerd"));
            format!("\n\nTo fetch a missing project file, including an ignored screenshot, run \"{}\" pull-file {chat_id} {turn_id} \"relative/path\". Append a hostname to choose a connected editor sharing this project. Use the returned attachment path. Do not request secrets.", bin.display())
        } else {
            String::new()
        };
        let prompt = prompt + &hint;
        let fresh_prompt = fresh_prompt.map(|s| s + &hint);
        let mut command = json!({
            "agent": if task.is_some() { "codex-cloud" } else { agent.as_str() },
            "prompt": prompt,
            "cwd": cwd,
            "workspaceRoots": [cwd],
            "attachments": params.attachments,
            "attachmentsDir": self.code.home().attachments().join(&chat_id).to_string_lossy(),
            "permissionMode": permission_mode,
            "interactive": true,
            "planMode": params.plan_mode.unwrap_or(false),
            "binaryPath": binary.to_string_lossy(),
        });
        for (key, value) in [
            ("model", &model),
            ("effort", &effort),
            ("resume", &resume),
            // A thread in the cloud is not started again by itself: that would do the work twice.
            ("freshPrompt", &fresh_prompt.filter(|_| task.is_none())),
        ] {
            if let Some(value) = value {
                command[key] = json!(value);
            }
        }
        // The title goes to the agent as the name of its session, so it has to be the owner's.
        let borrowed = doc.remove(BORROWED).is_some();
        if borrowed || text_of(doc, "title").is_none() {
            let title = params
                .title
                .clone()
                .filter(|_| !borrowed)
                .unwrap_or_else(|| short_title(&params.text));
            if borrowed {
                doc.remove("title");
            }
            if !title.is_empty() {
                doc.insert("title".into(), json!(title));
            }
        }
        if let Some(title) = text_of(doc, "title") {
            command["sessionName"] = json!(title);
        }
        let start: StartTurnCommand = serde_json::from_value(command).map_err(io_err)?;

        let now = now_iso_utc();
        let mut user = json!({ "id": params.id, "role": "user", "text": params.text, "at": now });
        if params.from_others {
            user["fromOthers"] = json!(true);
        }
        for (key, value) in [("from", &params.from), ("prompt", &params.prompt)] {
            if let Some(value) = value.as_ref().filter(|v| **v != params.text) {
                user[key] = json!(value);
            }
        }
        if !params.attachments.is_empty() {
            user["attachments"] = json!(params.attachments);
        }
        if params.plan_mode == Some(true) {
            user["planMode"] = json!(true);
        }
        let mut reply = json!({
            "id": turn_id, "role": "assistant", "text": "", "agent": agent, "inProgress": true, "at": now,
        });
        for (key, value) in [("modelId", &model_id), ("modelLabel", &model_label)] {
            if let Some(value) = value {
                reply[key] = json!(value);
            }
        }
        list_mut(doc, "messages").extend([user, reply]);
        doc.insert("agent".into(), json!(agent));
        doc.insert("cwd".into(), json!(cwd));
        if !params.from_others {
            doc.insert("permissionMode".into(), json!(permission_mode));
        }
        doc.remove("queueNote");
        if is_continue_text(&params.text) {
            list_mut(doc, "queue").retain(|item| {
                !(item.get("fromLimit").and_then(Value::as_bool) == Some(true)
                    && item.get("agent").and_then(Value::as_str) == Some(agent.as_str())
                    && item
                        .get("text")
                        .and_then(Value::as_str)
                        .is_some_and(is_continue_text))
            });
        }
        for (key, value) in [
            ("model", &model),
            ("modelId", &model_id),
            ("modelLabel", &model_label),
            ("effort", &effort),
        ] {
            match value {
                Some(value) => doc.insert(key.into(), json!(value)),
                None => doc.remove(key),
            };
        }
        if let Some(task) = &mut task {
            task.since = now_unix_ms();
            task.note = None;
            task.waiting = false;
            task.start = None;
            task.tries = 0;
            make_current(doc, task);
        }
        self.write(&chat_id, doc)?;
        self.code.record.add(
            "turn.start",
            json!({
                "chat": chat_id, "turn": turn_id, "agent": agent, "model": start.model, "cloud": cloud,
                "permission": permission_mode, "by": params.from, "fromOthers": params.from_others.then_some(true),
            }),
        );

        let mut acc = TurnAccumulator::default();
        acc.reset(Some(&agent), start.model.as_deref());
        lock(&self.turns).insert(
            chat_id.clone(),
            Turn {
                file_requests: can_pull.then(HashMap::new),
                id: turn_id.clone(),
                agent,
                model,
                model_id,
                model_label,
                effort,
                permission_mode,
                cwd,
                from_others: params.from_others,
                auto_continue: params.auto_continue,
                started_at,
                acc,
                questions: BTreeMap::new(),
                cloud,
                heard: Instant::now(),
                lost: false,
            },
        );
        if let Some(task) = task.filter(|t| t.provider.answers_later()) {
            self.hand_over(chat_id, start.prompt, task);
            return Ok(turn_id);
        }
        let cmd_id = format!("{CMD_ID_PREFIX}{seq}");
        lock(&self.pending).insert(
            cmd_id.clone(),
            Pending::Start {
                chat_id: chat_id.clone(),
                turn_id: turn_id.clone(),
            },
        );
        hub.start_hub_turn(&chat_id, &turn_id, cmd_id, start);
        Ok(turn_id)
    }

    fn steer(
        &self,
        doc: &mut Map<String, Value>,
        params: SendParams,
        turn_id: &str,
    ) -> Result<(), RpcError> {
        let hub = self
            .hub
            .upgrade()
            .ok_or_else(|| io_err("the hub is shutting down"))?;
        let mut message = json!({
            "id": params.id, "role": "user", "text": params.text, "at": now_iso_utc(), "steer": true,
        });
        if let Some(from) = &params.from {
            message["from"] = json!(from);
        }
        list_mut(doc, "messages").push(message);
        let chat_id = params.chat_id.clone();
        self.write(&chat_id, doc)?;
        let cmd_id = format!(
            "{CMD_ID_PREFIX}{}",
            self.seq.fetch_add(1, Ordering::Relaxed)
        );
        let command = Command::SteerTurn {
            prompt: params.prompt.clone().unwrap_or_else(|| params.text.clone()),
            attachments: params.attachments.clone(),
            mode: Some(SteerMode::Steer),
        };
        lock(&self.pending).insert(
            cmd_id.clone(),
            Pending::Steer {
                params: Box::new(params),
            },
        );
        hub.send_hub_command(cmd_id, &chat_id, Some(turn_id), command);
        Ok(())
    }

    /// The agent could not take a message in the middle of its turn: let it wait for the end instead.
    fn requeue(&self, params: SendParams) {
        let (chat_id, id) = (params.chat_id.clone(), params.id.clone());
        let mut chats = lock(&self.chats);
        let done = self.edit(&mut chats, &chat_id, |doc| {
            list_mut(doc, "messages").retain(|m| !id_is(m, &id));
            let params = SendParams {
                steer: false,
                ..params
            };
            self.enqueue(doc, params, true)?;
            self.write(&chat_id, doc)
        });
        match done {
            Ok(_) => self.next(&mut chats, &chat_id),
            Err(e) => {
                let Ok(doc) = self.need(&mut chats, &chat_id) else {
                    return;
                };
                // It stays where it was written, and says that nobody read it.
                let why = format!("The agent did not get this message: {}", e.message);
                clanker_core::log_line!("clankerd: {why}");
                if let Some(message) = list_mut(doc, "messages")
                    .iter_mut()
                    .find(|m| id_is(m, &id))
                    .and_then(Value::as_object_mut)
                {
                    message.insert("error".into(), json!(why));
                }
                doc.insert("queueError".into(), json!(why));
                self.save_or_retry(&mut chats, &chat_id);
            }
        }
        let rev = chats.get(&chat_id).map_or(0, |c| rev_of(&c.doc));
        drop(chats);
        self.changed(&chat_id, rev);
    }

    /// For what already happened and cannot be taken back. When the disk is full it is saved later.
    fn save_or_retry(&self, chats: &mut HashMap<String, Loaded>, chat_id: &str) {
        let Some(loaded) = chats.get_mut(chat_id) else {
            return;
        };
        loaded.unsaved = match self.write(chat_id, &mut loaded.doc) {
            Ok(_) => false,
            Err(e) => {
                clanker_core::log_line!("clankerd: a chat is saved later: {}", e.message);
                true
            }
        };
    }

    pub fn update(&self, params: UpdateParams) -> Result<Value, RpcError> {
        for text in params.edit.iter().flat_map(BTreeMap::values) {
            let whose = SendParams {
                chat_id: params.chat_id.clone(),
                ..SendParams::default()
            };
            self.check_text(text, &whose)?;
        }
        for new in params.put.iter().flatten() {
            self.check_prompt(new)?;
        }
        let chat_id = params.chat_id.clone();
        let mut chats = lock(&self.chats);
        let left = self.edit(&mut chats, &chat_id, |doc| self.update_in(doc, params))?;
        self.next(&mut chats, &chat_id);
        let rev = chats.get(&chat_id).map_or(0, |c| rev_of(&c.doc));
        drop(chats);
        self.changed(&chat_id, rev);
        Ok(match left {
            Some(left) => json!({ "rev": rev, "left": left }),
            None => json!({ "rev": rev }),
        })
    }

    /// Returns the messages that still waited when the chat moved away. From then on they belong to the other place.
    fn update_in(
        &self,
        doc: &mut Map<String, Value>,
        params: UpdateParams,
    ) -> Result<Option<Vec<Value>>, RpcError> {
        let mut left = None;
        if let Some(title) = params.title.as_deref().map(short_title) {
            if !title.is_empty() {
                doc.insert("title".into(), json!(title));
                doc.remove(BORROWED);
            }
        }
        if let Some(archived) = params.archived {
            doc.insert("archived".into(), json!(archived));
        }
        match params.moved_to.as_deref().map(str::trim) {
            None => {}
            Some("") => {
                doc.remove(MOVED);
                bring_back(doc, false);
            }
            Some(to) => {
                // Its answer and its changes would stay behind.
                if self.is_running(&params.chat_id) {
                    return Err(still_running());
                }
                doc.insert(MOVED.into(), json!(short_title(to)));
                // The answer to this may get lost, so they stay here until the other place has them.
                let waiting = std::mem::take(list_mut(doc, "queue"));
                let all = list_mut(doc, LEFT);
                all.extend(waiting);
                left = Some(all.clone());
            }
        }
        if let Some(took) = &params.took {
            list_mut(doc, LEFT).retain(|m| !took.iter().any(|id| id_is(m, id)));
            if list(doc, LEFT).is_empty() {
                doc.remove(LEFT);
            }
        }
        if let Some(remove) = &params.remove {
            list_mut(doc, "queue").retain(|m| !remove.iter().any(|id| id_is(m, id)));
        }
        if let Some(edit) = &params.edit {
            for item in list_mut(doc, "queue") {
                let text = item
                    .get("id")
                    .and_then(Value::as_str)
                    .and_then(|id| edit.get(id))
                    .filter(|t| !t.trim().is_empty())
                    .cloned();
                if let (Some(text), Some(map)) = (text, item.as_object_mut()) {
                    map.insert("text".into(), json!(text));
                    map.remove("prompt");
                    map.remove("freshPrompt");
                    map.remove("hold");
                }
            }
        }
        for new in params.put.into_iter().flatten() {
            if new.chat_id != params.chat_id {
                return Err(bad("The message belongs to another chat."));
            }
            self.check_message(&new)?;
            if let Some(item) = list_mut(doc, "queue")
                .iter_mut()
                .find(|m| id_is(m, &new.id))
            {
                let before = item.take();
                *item = serde_json::to_value(&new).map_err(io_err)?;
                for key in STAYS {
                    match (before.get(key), item.as_object_mut()) {
                        (Some(value), _) => item[key] = value.clone(),
                        (None, Some(item)) => drop(item.remove(key)),
                        _ => {}
                    }
                }
            }
        }
        if let Some(order) = &params.order {
            list_mut(doc, "queue").sort_by_key(|m| {
                order
                    .iter()
                    .position(|id| id_is(m, id))
                    .unwrap_or(usize::MAX)
            });
        }
        if let Some(paused) = params.paused {
            doc.insert("queuePaused".into(), json!(paused));
        }
        let head_wait = list(doc, "queue")
            .first()
            .and_then(|m| m.get("notBefore"))
            .and_then(Value::as_u64)
            .filter(|at| *at > now_unix_ms());
        if head_wait.is_none() {
            lock(&self.waits).remove(&params.chat_id);
            if doc
                .get("queueNote")
                .and_then(Value::as_str)
                .is_some_and(|n| n.starts_with(WAIT_RESET_PREFIX))
            {
                doc.remove("queueNote");
            }
        }
        self.write(&params.chat_id, doc).map(|_| left)
    }

    pub fn delete(&self, chat_id: &str) -> Result<Value, RpcError> {
        let mut chats = lock(&self.chats);
        // Asked while nothing can start: turns begin only with this lock.
        if self.is_running(chat_id) {
            return Err(still_running());
        }
        self.need(&mut chats, chat_id)?;
        chats.remove(chat_id);
        fs::remove_file(self.path(chat_id)).map_err(io_err)?;
        lock(&self.cards).remove(chat_id);
        let _ = fs::remove_file(self.running_file(chat_id));
        lock(&self.line).retain(|id| id != chat_id);
        lock(&self.waits).remove(chat_id);
        drop(chats);
        self.code
            .record
            .add("chat.delete", json!({ "chat": chat_id }));
        if let Some(hub) = self.hub.upgrade() {
            hub.send_hub_command(
                format!(
                    "{CMD_ID_PREFIX}{}",
                    self.seq.fetch_add(1, Ordering::Relaxed)
                ),
                chat_id,
                None,
                Command::DisposeChat {
                    chat_id: chat_id.to_owned(),
                },
            );
            hub.note_dispose_chat(chat_id);
        }
        let _ = fs::remove_dir_all(self.code.home().attachments().join(chat_id));
        self.changed(chat_id, 0);
        Ok(json!({ "deleted": true }))
    }

    pub fn stop(&self, chat_id: &str) -> Result<Value, RpcError> {
        Self::check_id(chat_id)?;
        let turn = lock(&self.turns).get(chat_id).map(|t| t.id.clone());
        let (Some(turn_id), Some(hub)) = (turn, self.hub.upgrade()) else {
            return Ok(json!({ "stopping": false }));
        };
        hub.send_hub_command(
            format!(
                "{CMD_ID_PREFIX}{}",
                self.seq.fetch_add(1, Ordering::Relaxed)
            ),
            chat_id,
            Some(&turn_id),
            Command::StopTurn {
                mode: StopMode::Interrupt,
            },
        );
        Ok(json!({ "stopping": true }))
    }

    pub fn approve(&self, params: ApproveParams) -> Result<Value, RpcError> {
        Self::check_id(&params.chat_id)?;
        params.answer.validate().map_err(bad)?;
        let hub = self
            .hub
            .upgrade()
            .ok_or_else(|| io_err("the hub is shutting down"))?;
        let asked = hub
            .pending_approvals(&params.chat_id)
            .iter()
            .any(|e| e.get("actionId").and_then(Value::as_str) == Some(&params.answer.action_id));
        if !asked
            || hub.settle_approval(&params.chat_id, &params.answer)
                == ApprovalDisposition::AlreadySettled
        {
            return Ok(json!({ "accepted": false, "alreadySettled": true }));
        }
        hub.send_hub_command(
            format!(
                "{CMD_ID_PREFIX}{}",
                self.seq.fetch_add(1, Ordering::Relaxed)
            ),
            &params.chat_id,
            None,
            Command::RespondApproval(params.answer.clone()),
        );
        self.settled(&params.chat_id, &params.answer.action_id);
        self.code.record.add(
            "approval",
            json!({
                "chat": params.chat_id, "by": params.by, "approved": params.answer.approved,
                "outcome": params.answer.outcome, "option": params.answer.option_id,
            }),
        );
        Ok(json!({ "accepted": true }))
    }

    pub fn answer(&self, params: AnswerParams) -> Result<Value, RpcError> {
        Self::check_id(&params.chat_id)?;
        let hub = self
            .hub
            .upgrade()
            .ok_or_else(|| io_err("the hub is shutting down"))?;
        let asked = lock(&self.turns)
            .get_mut(&params.chat_id)
            .and_then(|t| t.questions.remove(&params.action_id))
            .is_some();
        if !asked {
            return Ok(json!({ "accepted": false, "alreadySettled": true }));
        }
        hub.send_hub_command(
            format!(
                "{CMD_ID_PREFIX}{}",
                self.seq.fetch_add(1, Ordering::Relaxed)
            ),
            &params.chat_id,
            None,
            Command::RespondQuestion {
                action_id: params.action_id.clone(),
                answers: params.answers,
            },
        );
        self.settled(&params.chat_id, &params.action_id);
        Ok(json!({ "accepted": true }))
    }

    /// Takes the card for an answered request away on every device.
    fn settled(&self, chat_id: &str, action_id: &str) {
        let turn_id = lock(&self.turns).get(chat_id).map(|t| t.id.clone());
        self.tell(&Watched::Event {
            chat_id: chat_id.to_owned(),
            turn_id: turn_id.unwrap_or_default(),
            event: Arc::new(
                json!({ "type": "approval_cancelled", "actionId": action_id, "settled": true }),
            ),
        });
        self.notify_state(chat_id);
    }

    fn notify_state(&self, chat_id: &str) {
        let rev = lock(&self.chats).get(chat_id).map_or(0, |c| rev_of(&c.doc));
        self.changed(chat_id, rev);
    }

    // --- Suggestions ---------------------------------------------------------------------------

    /// A guest's message. It waits for the owner and never reaches an agent by itself.
    pub fn suggest(&self, params: SuggestParams) -> Result<Value, RpcError> {
        let text = params.text.trim();
        if text.is_empty() || text.len() > 64 * 1024 {
            return Err(bad("The suggestion is empty or too long."));
        }
        let id = params.id.clone().unwrap_or_else(|| {
            format!(
                "suggestion-{}-{}",
                now_unix_ms(),
                self.seq.fetch_add(1, Ordering::Relaxed)
            )
        });
        let mut chats = lock(&self.chats);
        let rev = self.edit(&mut chats, &params.chat_id, |doc| {
            // It may have come before, and be open still or sent already.
            let mut all = list(doc, "suggestions")
                .iter()
                .chain(list(doc, "messages"))
                .chain(list(doc, "queue"));
            if all.any(|m| id_is(m, &id)) {
                return Ok(rev_of(doc));
            }
            let suggestions = list_mut(doc, "suggestions");
            if suggestions.len() >= 50 {
                return Err(bad("The owner has many open suggestions. Try again later."));
            }
            let mut new =
                json!({ "id": id, "text": text, "from": params.from, "at": now_iso_utc() });
            if let Some(device) = &params.device {
                new["device"] = json!(device);
            }
            suggestions.push(new);
            self.write(&params.chat_id, doc)
        })?;
        drop(chats);
        self.changed(&params.chat_id, rev);
        Ok(json!({ "id": id }))
    }

    /// The owner sends a suggestion as their own message, or puts it aside.
    pub fn decide(&self, params: DecideParams) -> Result<Value, RpcError> {
        // Whoever cleared the field did not mean the text that was there before.
        if params.accept && params.text.as_deref().is_some_and(|t| t.trim().is_empty()) {
            return Err(bad("The message is empty."));
        }
        let chat_id = params.chat_id.clone();
        let taken = {
            let mut chats = lock(&self.chats);
            let doc = self.need(&mut chats, &chat_id)?;
            list(doc, "suggestions")
                .iter()
                .find(|s| id_is(s, &params.id))
                .cloned()
        };
        let Some(taken) = taken else {
            return Ok(json!({ "accepted": false, "alreadySettled": true }));
        };
        // The message carries the name of who wrote it, not of who let it through.
        let from = taken["from"].as_str().filter(|f| !f.is_empty());
        // It goes out first and leaves the list after that. When something fails in between it is still in the list,
        // and its id keeps it from going out twice.
        let sent = if params.accept {
            Some(
                self.send(SendParams {
                    chat_id: params.chat_id,
                    id: params.id.clone(),
                    text: params
                        .text
                        .or_else(|| taken["text"].as_str().map(str::to_owned))
                        .unwrap_or_default(),
                    from: from.map(str::to_owned).or_else(|| params.by.clone()),
                    from_others: true,
                    ..SendParams::default()
                })?,
            )
        } else {
            None
        };
        let mut chats = lock(&self.chats);
        let rev = self.edit(&mut chats, &chat_id, |doc| {
            list_mut(doc, "suggestions").retain(|s| !id_is(s, &params.id));
            self.write(&chat_id, doc)
        });
        drop(chats);
        match rev {
            Ok(rev) => self.changed(&chat_id, rev),
            Err(e) if sent.is_none() => return Err(e),
            Err(e) => clanker_core::log_line!("clankerd: {}", e.message),
        }
        self.code.record.add(
            "suggestion",
            json!({ "chat": chat_id, "from": from, "accepted": params.accept, "by": params.by }),
        );
        Ok(match sent {
            Some(sent) => json!({ "accepted": true, "state": sent.state }),
            None => json!({ "accepted": false }),
        })
    }

    // --- Providers' clouds ---------------------------------------------------------------------

    fn check_cloud(
        &self,
        chat_id: &str,
        task: &CloudTask,
        agent: &str,
        params: &SendParams,
    ) -> Result<(), RpcError> {
        let name = task.provider.name();
        if agent != task.provider.agent() {
            return Err(cloud::fail(format!(
                "{agent} has no cloud. Choose a model of Claude, Codex, Gemini or Copilot, or move the chat."
            )));
        }
        if let Some(busy) = &task.busy {
            return Err(cloud::fail(format!("{busy} Send the message after that.")));
        }
        let picture = |file: &String| {
            let file = file.to_ascii_lowercase();
            [".png", ".jpg", ".jpeg", ".gif", ".webp"]
                .iter()
                .any(|end| file.ends_with(end))
        };
        if task.provider != Cloud::Codex && !params.attachments.is_empty() {
            return Err(cloud::fail(format!("Files cannot be sent to {name}’s cloud from here. Put them in the repository, or add them on the provider’s page.")));
        }
        if !params.attachments.iter().all(picture) {
            return Err(cloud::fail(
                "Only pictures can be sent to Codex’s cloud. Put other files in the repository.",
            ));
        }
        if let (Cloud::Copilot, Some(url)) = (task.provider, &task.url) {
            return Err(cloud::fail(format!("Copilot’s cloud takes one task per chat. Write further wishes as a comment in the pull request: {url}")));
        }
        if task.provider == Cloud::Claude && task.id.is_none() {
            return Err(RpcError::new(
                cloud::ERR_CLOUD_START,
                "Start the session with Claude first.",
            ));
        }
        self.cloud_dir(chat_id).map(|_| ())
    }

    /// The chat's worktree, with the commit the person's branch is at.
    fn cloud_dir(&self, chat_id: &str) -> Result<(PathBuf, Option<String>), RpcError> {
        let place = self.code.place(chat_id).ok_or_else(|| {
            cloud::fail(
                "A provider’s cloud works on a Git project from GitHub. This chat has no project.",
            )
        })?;
        let dir = PathBuf::from(place.dir);
        cloud::github_of(&dir)?;
        Ok((dir, place.head))
    }

    /// Gives a message to a cloud that answers later. The turn here ends as soon as the provider has it.
    fn hand_over(&self, chat_id: String, prompt: String, task: CloudTask) {
        let weak = self.me.clone();
        thread::spawn(move || {
            let Some(this) = weak.upgrade() else { return };
            let agent = task.provider.agent().to_owned();
            let said = this.cloud_dir(&chat_id).and_then(|(dir, head)| {
                let repo = cloud::github_of(&dir)?;
                if cloud::answers_in_public(task.provider, &repo)
                    && !this.public_ok(&chat_id, &repo)
                {
                    return Err(RpcError::new(cloud::ERR_CLOUD_PUBLIC, format!(
                        "This repository is public, so everybody could read {}’s answers there. Allow it for this chat in the editor, or choose Codex, which answers only here.",
                        task.provider.name(),
                    )));
                }
                if task.provider == Cloud::Gemini {
                    return Ok(Err(cloud::for_terminal(
                        task.provider,
                        &chat_id,
                        &repo,
                        &prompt,
                    )));
                }
                cloud::say(&task, &chat_id, &dir, head.as_deref(), &prompt).map(Ok)
            });
            let event = match said {
                Ok(Err(message)) => {
                    this.change_task(&chat_id, task.provider, |task| {
                        task.start = Some(message);
                        task.claimed = None;
                    });
                    clanker_core::stream_events::delta(&agent, "Gemini gets this in Antigravity’s cloud, through a terminal that your editor opens. The answer and the changes arrive here when Gemini has pushed them to GitHub.")
                }
                Ok(Ok(said)) => {
                    this.change_task(&chat_id, task.provider, |task| {
                        task.id = said.id.or(task.id.take());
                        task.url = said.url;
                        task.waiting = true;
                    });
                    lock(&this.looks).insert(chat_id.clone(), Instant::now() + look_soon());
                    clanker_core::stream_events::delta(&agent, &said.text)
                }
                Err(e) => StreamEvent::Error {
                    code: None,
                    fatal: None,
                    message: e.message,
                    agent: Some(agent.clone()),
                    extra: BTreeMap::new(),
                },
            };
            this.observe(&chat_id, &event);
            this.observe(
                &chat_id,
                &clanker_core::stream_events::turn_complete(&agent),
            );
        });
    }

    /// The person agreed to one repository. The chat may have another one since.
    fn public_ok(&self, chat_id: &str, repo: &str) -> bool {
        let mut chats = lock(&self.chats);
        self.need(&mut chats, chat_id)
            .is_ok_and(|doc| text_of(doc, PUBLIC_OK) == Some(repo))
    }

    /// Changes what the chat remembers about its cloud, and tells everybody.
    fn change_task(&self, chat_id: &str, of: Cloud, change: impl FnOnce(&mut CloudTask)) {
        let mut chats = lock(&self.chats);
        let Ok(doc) = self.need(&mut chats, chat_id) else {
            return;
        };
        let Some(mut task) = task_in(doc, of) else {
            return;
        };
        change(&mut task);
        put_task(doc, &task);
        self.save_or_retry(&mut chats, chat_id);
        let rev = chats.get(chat_id).map_or(0, |c| rev_of(&c.doc));
        drop(chats);
        self.changed(chat_id, rev);
    }

    pub fn cloud(&self, params: CloudParams) -> Result<Value, RpcError> {
        let id = &params.chat_id;
        match params.action.as_str() {
            "join" => {
                let session = params
                    .session
                    .as_deref()
                    .and_then(cloud::claude_session)
                    .ok_or_else(|| cloud::bad("That is not the address of a Claude session."))?;
                let mut task = CloudTask::new(Cloud::Claude);
                task.url = Some(cloud::claude_url(&session));
                task.id = Some(session);
                let mut chats = lock(&self.chats);
                // The session comes first, before any message has made the chat.
                let rev = self.edit_or_make(&mut chats, id, |doc| {
                    make_current(doc, &task);
                    self.write(id, doc)
                })?;
                drop(chats);
                self.changed(id, rev);
                Ok(json!({ "cloud": task }))
            }
            "look" => {
                // Asking Codex for a lost answer costs a turn, so two looks at the same time must not both do it.
                if !lock(&self.looking).insert(id.clone()) {
                    return Ok(json!({ "looking": true }));
                }
                self.look_at_clouds(id, true, params.provider);
                lock(&self.looking).remove(id);
                Ok(json!({}))
            }
            "claim" => {
                let of = params.provider.unwrap_or(Cloud::Gemini);
                let now = now_unix_ms();
                let mut chats = lock(&self.chats);
                let prompt = self.edit(&mut chats, id, |doc| {
                    let mut task = task_in(doc, of)
                        .ok_or_else(|| cloud::bad("This chat is not in a cloud."))?;
                    let (Some(prompt), false) = (task.start.clone(), is_claimed(&task)) else {
                        return Ok(None); // another editor was faster
                    };
                    // It stays here until the editor says that the terminal has it: an editor can close in between.
                    task.claimed = Some(now);
                    put_task(doc, &task);
                    self.write(id, doc)?;
                    Ok(Some(prompt))
                })?;
                if prompt.is_some() {
                    // When nothing is heard of it, the next editor gets it.
                    let until = Instant::now() + Duration::from_millis(CLAIM_LEASE_MS);
                    lock(&self.looks).insert(id.clone(), until);
                }
                Ok(json!({ "prompt": prompt, "claim": now }))
            }
            "handed" => {
                let of = params.provider.unwrap_or(Cloud::Gemini);
                self.change_task(id, of, |task| {
                    // An answer that comes too late must not take the message that another editor has by now.
                    if has_claim(task, params.claim) {
                        task.start = None;
                        task.claimed = None;
                        task.waiting = true;
                        task.note = None;
                    }
                });
                lock(&self.looks).insert(id.clone(), Instant::now() + look_soon());
                self.go_on(id);
                Ok(json!({}))
            }
            "visibility" => {
                let (dir, _) = self.cloud_dir(id)?;
                let repo = cloud::github_of(&dir)?;
                let of = params.provider.unwrap_or(Cloud::Claude);
                let ask = !self.public_ok(id, &repo) && cloud::answers_in_public(of, &repo);
                Ok(json!({ "repo": repo, "ask": ask }))
            }
            "allowPublic" => {
                let repo = cloud::github_of(&self.cloud_dir(id)?.0)?;
                let mut chats = lock(&self.chats);
                self.edit_or_make(&mut chats, id, |doc| {
                    doc.insert(PUBLIC_OK.into(), json!(repo));
                    self.write(id, doc)
                })?;
                Ok(json!({}))
            }
            "release" => {
                let of = params.provider.unwrap_or(Cloud::Gemini);
                self.change_task(id, of, |task| {
                    if has_claim(task, params.claim) {
                        task.claimed = None;
                        task.note = params.note;
                    }
                });
                Ok(json!({}))
            }
            "fetch" => {
                let task = {
                    let mut chats = lock(&self.chats);
                    task_in(self.need(&mut chats, id)?, Cloud::Codex)
                }
                .filter(|t| t.id.is_some())
                .ok_or_else(|| cloud::bad("There is nothing to get yet."))?;
                if self.is_running(id) || task.busy.is_some() {
                    return Err(cloud::fail("Wait until the running step has ended."));
                }
                let (dir, head) = self.cloud_dir(id)?;
                self.change_task(id, Cloud::Codex, |task| {
                    task.busy = Some("Getting the changes from Codex’s cloud…".to_owned());
                    task.note = None;
                });
                let (weak, id) = (self.me.clone(), id.clone());
                let fetching = Arc::clone(&self.fetching);
                thread::spawn(move || {
                    let _fetching = fetching;
                    let Some(this) = weak.upgrade() else { return };
                    let got = cloud::codex_patch(&task, &id, &dir, head.as_deref())
                        .and_then(|commit| this.take_in(&id, &task, commit.as_deref(), &dir));
                    this.change_task(&id, Cloud::Codex, |task| {
                        task.busy = None;
                        match got {
                            Ok((seen, base, conflicts)) => {
                                task.fetched = Some(task.since);
                                task.seen = seen.or(task.seen.take());
                                task.base = base.or(task.base.take());
                                task.note = conflicts;
                            }
                            Err(e) => task.note = Some(e.message),
                        }
                    });
                });
                Ok(json!({ "started": true }))
            }
            _ => Err(cloud::bad("unknown action")),
        }
    }

    /// Merges a new state of the cloud into the chat's worktree: the state, where the cloud began, and a note.
    #[allow(clippy::type_complexity)]
    fn take_in(
        &self,
        chat_id: &str,
        task: &CloudTask,
        commit: Option<&str>,
        dir: &Path,
    ) -> Result<(Option<String>, Option<String>, Option<String>), RpcError> {
        let Some(commit) = commit else {
            let note = "Nothing was changed in the cloud.".to_owned();
            return Ok((None, None, Some(note)));
        };
        let base = match &task.base {
            Some(base) => base.clone(),
            None if task.provider == Cloud::Codex => code_git::first_parent(dir, commit)
                .ok_or_else(|| cloud::fail("The changes have no starting point."))?,
            None => {
                let head = self.code.place(chat_id).and_then(|p| p.head);
                head.and_then(|head| code_git::merge_base(dir, commit, &head))
                    .ok_or_else(|| {
                        cloud::fail(
                            "The work in the cloud and this project have no common history.",
                        )
                    })?
            }
        };
        // No agent starts while the files change.
        let _held = self.hold(chat_id)?;
        // Only what is new since the last time; the rest is in the worktree already.
        let from = task.seen.as_deref().unwrap_or(&base);
        let conflicts = self.code.take_in(chat_id, from, commit)?;
        let note = (!conflicts.is_empty()).then(|| {
            format!(
                "Changed both here and in the cloud, so both versions are marked in the file: {}",
                conflicts.join(", ")
            )
        });
        Ok((Some(commit.to_owned()), Some(base), note))
    }

    /// Looks for answers now and then, less often the longer it takes.
    fn watch_clouds(&self) {
        let weak = self.me.clone();
        let _ = thread::Builder::new()
            .name("clankerd-clouds".into())
            .spawn(move || {
                if let Some(this) = weak.upgrade() {
                    this.find_open_tasks();
                }
                let mut woke = None;
                loop {
                    let pause = look_soon().min(Duration::from_secs(2));
                    let before = now_unix_ms();
                    thread::sleep(pause);
                    let Some(this) = weak.upgrade() else { break };
                    let now = Instant::now();
                    let passed = Duration::from_millis(now_unix_ms().saturating_sub(before));
                    if passed > pause + slept() {
                        woke = Some(now);
                    }
                    if woke.is_some_and(|at| now.duration_since(at) > slept()) {
                        this.end_silent_turns(woke.take());
                    }
                    let now_ms = now_unix_ms();
                    let ready: Vec<String> = {
                        let mut waits = lock(&this.waits);
                        let due: Vec<String> = waits
                            .iter()
                            .filter(|(_, at)| **at <= now_ms)
                            .map(|(id, _)| id.clone())
                            .collect();
                        for id in &due {
                            waits.remove(id);
                        }
                        due
                    };
                    for chat_id in ready {
                        this.go_on(&chat_id);
                    }
                    let due: Vec<String> = lock(&this.looks)
                        .iter()
                        .filter(|(_, at)| **at <= now)
                        .map(|(id, _)| id.clone())
                        .collect();
                    for chat_id in due {
                        {
                            let mut looking = lock(&this.looking);
                            if looking.len() >= 8 || !looking.insert(chat_id.clone()) {
                                continue;
                            }
                        }
                        let this_clone = Arc::clone(&this);
                        let id_clone = chat_id.clone();
                        let spawned = thread::Builder::new()
                            .name("clankerd-cloud-look".into())
                            .spawn(move || {
                                this_clone.look_at_clouds(&id_clone, false, None);
                                lock(&this_clone.looking).remove(&id_clone);
                            });
                        if spawned.is_err() {
                            lock(&this.looking).remove(&chat_id);
                        }
                    }
                }
            });
    }

    /// A connection that did not survive the computer's sleep often just stays silent. The work in the cloud goes on, so
    /// only the listening ends, and the answer is fetched.
    fn end_silent_turns(&self, woke: Option<Instant>) {
        let Some(woke) = woke else { return };
        let silent: Vec<String> = lock(&self.turns)
            .iter_mut()
            .filter(|(_, t)| t.cloud == Some(Cloud::Codex) && t.heard < woke)
            .map(|(id, t)| {
                t.lost = true;
                id.clone()
            })
            .collect();
        for chat_id in silent {
            let _ = self.stop(&chat_id);
        }
    }

    /// After a restart: which chats still expect an answer.
    fn find_open_tasks(&self) {
        let Ok(files) = fs::read_dir(&self.dir) else {
            return;
        };
        for file in files.flatten() {
            let Ok(raw) = fs::read(file.path()) else {
                continue;
            };
            // Most chats never were in a cloud and wait for nothing; this saves reading them as JSON.
            let has = |sign: &[u8]| raw.windows(sign.len()).any(|w| w == sign);
            if !has(b"\"cloud\"") && !has(b"\"queue\":[{") {
                continue;
            }
            let Ok(Value::Object(doc)) = serde_json::from_slice::<Value>(&raw) else {
                continue;
            };
            if let (Some(id), false) = (text_of(&doc, "id"), list(&doc, "queue").is_empty()) {
                lock(&self.line).push_back(id.to_owned());
            }
            let open = tasks_of(&doc)
                .iter()
                .any(|t| t.waiting || t.unmerged || t.busy.is_some() || t.claimed.is_some());
            if let (Some(id), true) = (text_of(&doc, "id"), open) {
                lock(&self.looks).insert(id.to_owned(), Instant::now());
            }
        }
        let _ = lock(&self.jobs).send(Job::MoveUp);
    }

    /// `asked`: a person wants to know, about one provider or all.
    fn look_at_clouds(&self, chat_id: &str, asked: bool, of: Option<Cloud>) {
        let tasks = {
            let mut chats = lock(&self.chats);
            self.need(&mut chats, chat_id)
                .map(|doc| tasks_of(doc))
                .unwrap_or_default()
        };
        for task in &tasks {
            if task.start.is_some() && task.claimed.is_some() && !is_claimed(task) {
                // The editor that had it is gone. Every open one hears of the change and asks again.
                self.change_task(chat_id, task.provider, |task| {
                    // Another one may just have come.
                    if !is_claimed(task) {
                        task.claimed = None;
                    }
                });
            }
        }
        let age = |t: &CloudTask| Duration::from_millis(now_unix_ms().saturating_sub(t.since));
        let open: Vec<CloudTask> = tasks
            .iter()
            .filter(|t| t.since > 0 && t.start.is_none() && (asked || age(t) < LOOK_LIMIT))
            .filter(|t| t.provider.answers_later() || t.waiting && (asked || t.tries < LOST_TRIES))
            .cloned()
            .collect();
        let pause = open
            .iter()
            .map(|task| match (task.waiting, age(task).as_secs()) {
                (true, 0..=600) => look_soon(),
                (true, 601..=3600) => look_soon() * 4,
                _ => look_soon() * 20,
            })
            .min();
        let Some(pause) = pause else {
            if tasks.iter().any(is_claimed) {
                let later = Instant::now() + look_soon() * 4;
                lock(&self.looks).insert(chat_id.to_owned(), later);
                return;
            }
            lock(&self.looks).remove(chat_id);
            // Nobody finishes what a hub that was switched off had begun.
            self.change_busy_task(chat_id);
            return;
        };
        lock(&self.looks).insert(chat_id.to_owned(), Instant::now() + pause);
        for task in open {
            if of.is_none_or(|of| of == task.provider) && !self.is_running(chat_id) {
                self.look_at_cloud(chat_id, &task, asked);
            }
        }
    }

    fn look_at_cloud(&self, chat_id: &str, task: &CloudTask, asked: bool) {
        let found = self
            .cloud_dir(chat_id)
            .and_then(|(dir, _)| Ok((cloud::look(task, chat_id, &dir)?, dir)));
        let of = task.provider;
        match found {
            Ok((Some(answer), dir)) => self.answer_arrived(chat_id, task, answer, &dir),
            Ok((None, _)) if asked => {
                let note = format!("{} has not answered yet.", of.name());
                self.change_task(chat_id, of, |task| task.note = Some(note));
            }
            Ok((None, _)) => {}
            // Every try may cost a turn, so after some of them only a person asks again. Only a Codex that was never
            // reached costs nothing.
            Err(e) if of == Cloud::Codex && !cloud::never_reached(&e.message) => {
                self.change_task(chat_id, of, |task| {
                    task.tries += 1;
                    if asked || task.tries >= LOST_TRIES {
                        task.note = Some(e.message);
                    }
                });
            }
            // No connection for a while is normal on a laptop. Only a person who asked hears of it.
            Err(e) if asked => self.change_task(chat_id, of, |task| task.note = Some(e.message)),
            Err(e) => clanker_core::log_line!("clankerd: looking for an answer: {}", e.message),
        }
    }

    fn change_busy_task(&self, chat_id: &str) {
        let busy = {
            let mut chats = lock(&self.chats);
            self.need(&mut chats, chat_id)
                .ok()
                .and_then(|doc| task_in(doc, Cloud::Codex))
                .is_some_and(|t| t.busy.is_some())
        };
        if busy {
            self.change_task(chat_id, Cloud::Codex, |task| {
                task.busy = None;
                task.note = Some("Getting the changes was interrupted. Try again.".to_owned());
            });
        }
    }

    fn answer_arrived(&self, chat_id: &str, task: &CloudTask, answer: cloud::Answer, dir: &Path) {
        let taken = match &answer.commit {
            Some(commit) => self.take_in(chat_id, task, Some(commit), dir),
            None => Ok((None, None, None)),
        };
        let mut chats = lock(&self.chats);
        let Ok(doc) = self.need(&mut chats, chat_id) else {
            return;
        };
        // A message that went out meanwhile is still to be answered.
        let Some(mut now) = task_in(doc, task.provider) else {
            return;
        };
        let part = answer.commit.as_deref().or(task.id.as_deref());
        let id = match task.provider {
            Cloud::Codex => format!("cloud-codex-{}", task.since),
            _ => format!("cloud-{}", part.map_or("end", |c| &c[..c.len().min(16)])),
        };
        let known = list(doc, "messages").iter().any(|m| id_is(m, &id));
        if !known {
            let mut reply = json!({
                "id": id, "role": "assistant", "text": answer.text, "agent": task.provider.agent(),
                "at": now_iso_utc(), "fromCloud": true,
            });
            // Another provider's model may have been chosen since.
            let asked = list(doc, "messages")
                .iter()
                .rev()
                .find(|m| m.get("agent").and_then(Value::as_str) == Some(task.provider.agent()));
            for key in ["modelId", "modelLabel"] {
                if let Some(value) = asked.and_then(|m| m.get(key)) {
                    reply[key] = value.clone();
                }
            }
            list_mut(doc, "messages").push(reply);
        }
        // An answer whose changes come in only now is not the answer to what was said since.
        if !known || answer.commit.is_none() {
            now.waiting = now.provider.answers_later() && now.since > task.since;
            now.answered = Some(now_unix_ms());
        }
        now.branch = answer.branch.or(now.branch);
        match taken {
            Ok((seen, base, note)) => {
                now.unmerged = false;
                now.seen = seen.or(now.seen);
                now.base = base.or(now.base);
                now.note = note;
            }
            Err(e) => {
                // Not marked as seen, so the next look tries again: something may only have been in the way.
                now.unmerged = true;
                now.note = Some(format!(
                    "The answer is here, its changes are not: {}",
                    e.message
                ));
            }
        }
        if known && task_in(doc, now.provider).as_ref() == Some(&now) {
            return; // the same problem as at the last look
        }
        put_task(doc, &now);
        self.save_or_retry(&mut chats, chat_id);
        self.next(&mut chats, chat_id);
        let rev = chats.get(chat_id).map_or(0, |c| rev_of(&c.doc));
        drop(chats);
        self.changed(chat_id, rev);
    }

    // --- What the agents do --------------------------------------------------------------------

    /// Called for every event of every agent, in order.
    pub fn observe(&self, chat_id: &str, event: &StreamEvent) {
        let (turn_id, job, state_changed) = {
            let mut turns = lock(&self.turns);
            let Some(turn) = turns.get_mut(chat_id) else {
                return;
            };
            turn.acc.apply(event);
            turn.heard = Instant::now();
            let mut state_changed = false;
            let mut job = None;
            match event {
                StreamEvent::QuestionRequired { action_id, .. } => {
                    if let Ok(value) = serde_json::to_value(event) {
                        turn.questions.insert(action_id.clone(), value);
                    }
                    state_changed = true;
                }
                StreamEvent::ApprovalRequired(_) => state_changed = true,
                StreamEvent::ApprovalCancelled { action_id, .. } => {
                    turn.questions.remove(action_id);
                    state_changed = true;
                }
                StreamEvent::TurnComplete(payload) => {
                    let failed = payload.extra.get("failed") == Some(&Value::Bool(true));
                    let why = payload.extra.get("failure").and_then(Value::as_str);
                    if let Some(why) = why.filter(|why| {
                        failed
                            && payload.interrupted != Some(true)
                            && turn.acc.error().is_none()
                            // Most of the time the agent said it already.
                            && !turn.acc.snapshot().text.contains(why)
                    }) {
                        turn.acc.apply(&StreamEvent::Error {
                            code: None,
                            fatal: None,
                            message: why.to_owned(),
                            agent: Some(turn.agent.clone()),
                            extra: BTreeMap::new(),
                        });
                    }
                    let clean = !failed
                        && turn.acc.error().is_none()
                        && payload.interrupted != Some(true)
                        && payload.cap_stop != Some(true)
                        && payload.cap_blocked != Some(true)
                        && matches!(payload.stop_reason, None | Some(StopReason::EndTurn));
                    job = Some(Job::Finish {
                        chat_id: chat_id.to_owned(),
                        turn_id: turn.id.clone(),
                        clean,
                    });
                }
                _ => {}
            }
            (turn.id.clone(), job, state_changed)
        };
        if !lock(&self.watchers).is_empty() {
            if let Ok(value) = serde_json::to_value(event) {
                self.tell(&Watched::Event {
                    chat_id: chat_id.to_owned(),
                    turn_id,
                    event: Arc::new(value),
                });
            }
        }
        if state_changed {
            if let Some(hub) = self.hub.upgrade() {
                hub.broadcast_notification(
                    Some(chat_id.to_owned()),
                    METHOD_CHANGED,
                    json!({ "chatId": chat_id, "state": self.state_of(chat_id) }),
                );
            }
        }
        if let Some(job) = job {
            let _ = lock(&self.jobs).send(job);
        }
    }

    /// The multiplexer's answer to a command of ours.
    pub fn answered(&self, id: &str, ok: bool, error: Option<&RpcError>) {
        let Some(pending) = lock(&self.pending).remove(id) else {
            return;
        };
        if ok {
            return;
        }
        let reason = error.map_or_else(|| "unknown error".to_owned(), |e| e.message.clone());
        clanker_core::log_line!("clankerd: a hub command failed: {reason}");
        let job = match pending {
            Pending::Start { chat_id, turn_id } => {
                if let Some(turn) = lock(&self.turns)
                    .get_mut(&chat_id)
                    .filter(|t| t.id == turn_id)
                {
                    turn.acc.apply(&StreamEvent::Error {
                        code: None,
                        fatal: None,
                        message: reason,
                        agent: Some(turn.agent.clone()),
                        extra: BTreeMap::new(),
                    });
                }
                Job::Finish {
                    chat_id,
                    turn_id,
                    clean: false,
                }
            }
            Pending::Steer { params } => Job::Requeue(params),
        };
        let _ = lock(&self.jobs).send(job);
    }

    fn finish(&self, chat_id: &str, turn_id: &str, clean: bool) {
        let mut chats = lock(&self.chats);
        let turn = {
            let mut turns = lock(&self.turns);
            if turns.get(chat_id).is_none_or(|t| t.id != turn_id) {
                return;
            }
            turns.remove(chat_id)
        };
        let Some(turn) = turn else { return };
        let mut snapshot = turn.acc.snapshot();
        let limit_notice: Option<String> = snapshot
            .error
            .as_deref()
            .filter(|e| is_limit_notice(e))
            .or_else(|| is_limit_notice(&snapshot.text).then_some(snapshot.text.as_str()))
            .map(str::to_owned);
        let refused = limit_notice.is_some()
            || refused_by_provider(&snapshot.text)
            || snapshot.error.as_deref().is_some_and(refused_by_provider);
        let lost = turn.cloud == Some(Cloud::Codex)
            && !refused
            && (turn.lost
                || snapshot.interrupted != Some(true)
                    && snapshot
                        .error
                        .as_deref()
                        .is_some_and(cloud::connection_lost));
        if lost {
            snapshot.interrupted = None;
            snapshot.error = Some("The connection to Codex’s cloud was interrupted. Codex goes on there, and its answer follows here.".to_owned());
        }
        let Ok(doc) = self.need(&mut chats, chat_id) else {
            return;
        };
        if let Some(message) = list_mut(doc, "messages")
            .iter_mut()
            .rev()
            .find(|m| id_is(m, turn_id))
            .and_then(Value::as_object_mut)
        {
            write_snapshot(message, &snapshot);
            message.remove("inProgress");
            message.insert("at".into(), json!(now_iso_utc()));
            message.insert(
                "durationMs".into(),
                json!(now_unix_ms().saturating_sub(turn.started_at)),
            );
            if snapshot.interrupted == Some(true) {
                message.insert("interrupted".into(), json!(true));
            } else if (!clean || refused) && !lost {
                message.insert("failed".into(), json!(true));
            }
        }
        if let Some(of) = turn.cloud {
            let session = snapshot
                .session_id
                .as_ref()
                .filter(|id| cloud::is_task_id(id));
            if let Some(mut task) = task_in(doc, of) {
                task.id = session.cloned().or(task.id);
                if lost && task.id.is_some() {
                    task.waiting = true;
                    lock(&self.looks).insert(chat_id.to_owned(), Instant::now() + look_soon());
                }
                put_task(doc, &task);
            }
        } else if let Some(session) = &snapshot.session_id {
            let sessions = doc.entry("sessions").or_insert_with(|| json!({}));
            if !sessions.is_object() {
                *sessions = json!({});
            }
            // The other agents have not seen this turn, so their sessions are out of date.
            *sessions = json!({ turn.agent.clone(): { "id": session } });
        }
        let mut scheduled_continue = false;
        if let Some(notice) = limit_notice.as_deref() {
            if turn.auto_continue
                && !turn.from_others
                && turn.cloud.is_none()
                && snapshot.interrupted != Some(true)
            {
                if let Some(not_before) = resolve_limit_reset_ms(notice, now_unix_ms()) {
                    let already = list(doc, "queue").iter().any(|item| {
                        item.get("agent").and_then(Value::as_str) == Some(turn.agent.as_str())
                            && item
                                .get("text")
                                .and_then(Value::as_str)
                                .is_some_and(is_continue_text)
                    });
                    if !already {
                        let cont = SendParams {
                            chat_id: chat_id.to_owned(),
                            id: format!("continue-{turn_id}"),
                            text: "continue".to_owned(),
                            agent: Some(turn.agent.clone()),
                            model: turn.model.clone(),
                            model_id: turn.model_id.clone(),
                            model_label: turn.model_label.clone(),
                            effort: turn.effort.clone(),
                            permission_mode: Some(turn.permission_mode),
                            cwd: Some(turn.cwd.clone()),
                            auto_continue: true,
                            not_before: Some(not_before),
                            from_limit: true,
                            ..SendParams::default()
                        };
                        if let Ok(mut entry) = serde_json::to_value(&cont) {
                            entry["at"] = json!(now_iso_utc());
                            list_mut(doc, "queue").insert(0, entry);
                            scheduled_continue = true;
                        }
                    } else {
                        scheduled_continue = true;
                    }
                }
            }
        }
        if (!clean || refused) && !lost && !scheduled_continue && !list(doc, "queue").is_empty() {
            doc.insert("queuePaused".into(), json!(true));
        }
        self.code.record.add(
            "turn.end",
            json!({
                "chat": chat_id, "turn": turn_id, "agent": turn.agent, "model": snapshot.model,
                "ms": now_unix_ms().saturating_sub(turn.started_at), "cloud": turn.cloud,
                "end": if snapshot.interrupted == Some(true) { "stopped" } else if clean && !refused { "done" } else { "failed" },
                "tokens": snapshot.total_tokens, "costUsd": snapshot.cost_usd, "usage": snapshot.usage,
            }),
        );
        self.save_or_retry(&mut chats, chat_id);
        if chats.get(chat_id).is_some_and(|c| !c.unsaved) {
            let _ = fs::remove_file(self.running_file(chat_id));
        }
        self.next(&mut chats, chat_id);
        let rev = chats.get(chat_id).map_or(0, |c| rev_of(&c.doc));
        drop(chats);
        self.changed(chat_id, rev);
        self.move_up();
    }

    /// Starts the first waiting message, if nothing runs and the queue is not paused.
    fn next(&self, chats: &mut HashMap<String, Loaded>, chat_id: &str) {
        let Ok(doc) = self.need(chats, chat_id) else {
            return;
        };
        if self.next_in(chat_id, doc).is_err() {
            if let Some(loaded) = chats.get_mut(chat_id) {
                loaded.unsaved = true; // tried again with the next checkpoint
            }
        }
    }

    /// Fails when the new state could not be saved.
    fn next_in(&self, chat_id: &str, doc: &mut Map<String, Value>) -> Result<(), RpcError> {
        let first = |key: &str| {
            list(doc, "queue")
                .first()
                .and_then(|m| m.get(key))
                .and_then(Value::as_bool)
                == Some(true)
        };
        if self.is_open().is_err()
            || self.is_running(chat_id)
            || list(doc, "queue").is_empty()
            || doc.contains_key(MOVED)
            || is_handing(doc)
            || !first(NEXT) && doc.get("queuePaused").and_then(Value::as_bool) == Some(true)
        {
            return Ok(());
        }
        // What waits may build on the answer that is still being fetched.
        if task_in(doc, Cloud::Codex).is_some_and(|t| t.waiting) {
            return Ok(());
        }
        if first("hold") {
            return Ok(());
        }
        if first("pauseBefore") {
            if let Some(item) = list_mut(doc, "queue")
                .first_mut()
                .and_then(Value::as_object_mut)
            {
                item.remove("pauseBefore");
            }
            doc.insert("queuePaused".into(), json!(true));
            return self.write(chat_id, doc).map(|_| ());
        }
        if let Some(not_before) = list(doc, "queue")[0]
            .get("notBefore")
            .and_then(Value::as_u64)
            .filter(|at| *at > now_unix_ms())
        {
            lock(&self.waits).insert(chat_id.to_owned(), not_before);
            let note = reset_wait_note(
                list(doc, "queue")[0].get("agent").and_then(Value::as_str),
                not_before,
            );
            if doc.get("queueNote").and_then(Value::as_str) != Some(note.as_str()) {
                doc.insert("queueNote".into(), json!(note));
                return self.write(chat_id, doc).map(|_| ());
            }
            return Ok(());
        }
        lock(&self.waits).remove(chat_id);
        let cloud = list(doc, "queue")[0].get("cloud").is_some() || task_of(doc).is_some();
        // Rules that cannot be read are an error that `begin` reports.
        if !self.has_room(chat_id, cloud).unwrap_or(true) {
            let mut line = lock(&self.line);
            if !line.iter().any(|id| id == chat_id) {
                line.push_back(chat_id.to_owned());
            }
            drop(line);
            if !lock(&self.held).contains_key(chat_id) && !doc.contains_key("queueNote") {
                doc.insert("queueNote".into(), json!(NO_ROOM));
                self.write(chat_id, doc)?;
            }
            return Ok(());
        }
        let before = doc.clone();
        doc.remove("queueError");
        let item = list_mut(doc, "queue").remove(0);
        let started = serde_json::from_value::<SendParams>(item)
            .map_err(io_err)
            .and_then(|params| self.begin(doc, params));
        if let Err(e) = started {
            clanker_core::log_line!("clankerd: a waiting message could not start: {}", e.message);
            *doc = before;
            if let Some(item) = list_mut(doc, "queue")
                .first_mut()
                .and_then(Value::as_object_mut)
            {
                item.remove(NEXT);
            }
            doc.insert("queuePaused".into(), json!(true));
            doc.insert("queueError".into(), json!(e.message));
            self.write(chat_id, doc)?;
        }
        Ok(())
    }

    /// Saves running replies now and then, so that a power cut costs seconds and not the whole turn.
    fn checkpoint(&self) {
        let due: Vec<(String, String, TurnSnapshot)> = lock(&self.turns)
            .iter_mut()
            .filter(|(_, t)| t.acc.is_dirty())
            .map(|(chat, t)| {
                t.acc.mark_flushed();
                (chat.clone(), t.id.clone(), t.acc.snapshot())
            })
            .collect();
        for (chat_id, turn_id, snapshot) in due {
            let mut reply = Map::new();
            reply.insert("id".into(), json!(turn_id));
            write_snapshot(&mut reply, &snapshot);
            if let Err(e) = write_json_atomic_ref(&self.running_file(&chat_id), &reply) {
                clanker_core::log_line!("clankerd: cannot save a running reply: {e}");
                if let Some(turn) = lock(&self.turns).get_mut(&chat_id) {
                    turn.acc.mark_dirty();
                }
            }
        }
        let mut chats = lock(&self.chats);
        let unsaved: Vec<String> = chats
            .iter()
            .filter(|(_, c)| c.unsaved)
            .map(|(id, _)| id.clone())
            .collect();
        for chat_id in unsaved {
            self.save_or_retry(&mut chats, &chat_id);
        }
    }

    /// Copies one chat as it is now into `to`. No turn starts in it as long as the first part of the answer lives, so
    /// that its files can be copied in the state that belongs to it; it is `None` when one is running anyway.
    pub fn copy_chat(&self, chat_id: &str, to: &Path) -> Result<Option<Held<'_>>, RpcError> {
        let mut chats = lock(&self.chats);
        let doc = self.need(&mut chats, chat_id)?.clone();
        let running = lock(&self.turns)
            .get(chat_id)
            .map(|t| (t.id.clone(), t.acc.snapshot()));
        let held = running.is_none().then(|| {
            *lock(&self.held).entry(chat_id.to_owned()).or_default() += 1;
            Held {
                chats: self,
                chat_id: chat_id.to_owned(),
            }
        });
        drop(chats);
        let name = format!("{chat_id}.json");
        write_json_atomic_ref(&to.join("chats").join(&name), &doc).map_err(io_err)?;
        if let Some((turn_id, snapshot)) = running {
            let mut reply = Map::new();
            reply.insert("id".into(), json!(turn_id));
            write_snapshot(&mut reply, &snapshot);
            write_json_atomic_ref(&to.join("running").join(&name), &reply).map_err(io_err)?;
        }
        Ok(held)
    }

    /// Before the hub ends: nothing that was said may be lost.
    pub fn flush(&self) {
        self.checkpoint();
    }
}

/// Whether this only repeats what somebody else wrote last, or tells the agent to go on with it. Then it may do no
/// more than that did, whatever way it came: a retry, a phone, an editor that was opened anew.
fn goes_on_for_others(doc: &Map<String, Value>, text: &str) -> bool {
    let last = list(doc, "messages")
        .iter()
        .rev()
        .find(|m| m["role"] == "user");
    last.is_some_and(|last| {
        let text = text.trim();
        let word = text.trim_end_matches(['.', '!']).trim_end();
        last["fromOthers"] == true
            && (word.eq_ignore_ascii_case("continue") || last["text"].as_str() == Some(text))
    })
}

/// Messages that went along with the chat and that nobody confirmed wait here again, before the others. `ask`: they
/// may have run in the other place, so a person decides.
fn bring_back(doc: &mut Map<String, Value>, ask: bool) -> bool {
    let Some(Value::Array(mut back)) = doc.remove(LEFT) else {
        return false;
    };
    if let Some(first) = back.first_mut().filter(|_| ask) {
        first["pauseBefore"] = json!(true);
    }
    let queue = list_mut(doc, "queue");
    back.append(queue);
    *queue = back;
    true
}

/// Whether this editor may still speak for the message: it holds the claim, or let it run out and nobody else came. A
/// claim is the time it was made, so one from before the message belongs to an earlier one.
fn has_claim(task: &CloudTask, claim: Option<u64>) -> bool {
    match task.claimed {
        Some(_) => claim == task.claimed,
        None => task.start.is_some() && claim.is_some_and(|at| at >= task.since),
    }
}

fn look_soon() -> Duration {
    std::env::var(LOOK_ENV)
        .ok()
        .and_then(|v| v.parse().ok())
        .map_or(LOOK_SOON, Duration::from_millis)
}

fn task_of(doc: &Map<String, Value>) -> Option<CloudTask> {
    doc.get("cloud")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
}

/// Everything this chat has going on in the clouds, the one that got the last message first.
fn tasks_of(doc: &Map<String, Value>) -> Vec<CloudTask> {
    let others = doc.get("clouds").and_then(Value::as_array);
    task_of(doc)
        .into_iter()
        .chain(
            others
                .into_iter()
                .flatten()
                .filter_map(|v| serde_json::from_value(v.clone()).ok()),
        )
        .collect()
}

/// Whether an editor is handing the task's message over right now.
fn is_claimed(task: &CloudTask) -> bool {
    task.claimed
        .is_some_and(|at| now_unix_ms().saturating_sub(at) < CLAIM_LEASE_MS)
}

/// A message for Gemini waits for an editor with a terminal. A second one would take its place, so it waits as well.
/// After a failed try, which the person was told, the next message may replace it.
fn is_handing(doc: &Map<String, Value>) -> bool {
    tasks_of(doc)
        .iter()
        .any(|t| t.start.is_some() && (t.note.is_none() || is_claimed(t)))
}

fn task_in(doc: &Map<String, Value>, of: Cloud) -> Option<CloudTask> {
    tasks_of(doc).into_iter().find(|t| t.provider == of)
}

fn set_tasks(doc: &mut Map<String, Value>, tasks: &[CloudTask]) {
    let Some((current, others)) = tasks.split_first() else {
        return;
    };
    doc.insert("cloud".into(), json!(current));
    if others.is_empty() {
        doc.remove("clouds");
    } else {
        doc.insert("clouds".into(), json!(others));
    }
}

/// Saves a task without changing which one is current.
fn put_task(doc: &mut Map<String, Value>, task: &CloudTask) {
    let mut tasks = tasks_of(doc);
    match tasks.iter_mut().find(|t| t.provider == task.provider) {
        Some(old) => *old = task.clone(),
        None => tasks.push(task.clone()),
    }
    set_tasks(doc, &tasks);
}

fn make_current(doc: &mut Map<String, Value>, task: &CloudTask) {
    let mut tasks = tasks_of(doc);
    tasks.retain(|t| t.provider != task.provider);
    tasks.insert(0, task.clone());
    set_tasks(doc, &tasks);
}

/// The branch with the newest work that the cloud of `of` may not know. `knows`: when it got its last message, if it
/// still remembers it.
fn work_elsewhere(doc: &Map<String, Value>, of: Cloud, knows: Option<u64>) -> Option<String> {
    tasks_of(doc)
        .into_iter()
        .filter(|t| t.seen.is_some() && (t.provider != of || knows.is_none()))
        .filter(|t| knows.is_none_or(|knows| t.answered > Some(knows)))
        .max_by_key(|t| t.answered)
        .and_then(|t| t.branch)
}

fn slept() -> Duration {
    std::env::var(SLEPT_ENV)
        .ok()
        .and_then(|v| v.parse().ok())
        .map_or(SLEPT, Duration::from_millis)
}

fn new_doc(chat_id: &str) -> Map<String, Value> {
    let mut doc = Map::new();
    doc.insert("id".into(), json!(chat_id));
    doc.insert("createdAt".into(), json!(now_iso_utc()));
    doc.insert("messages".into(), json!([]));
    doc
}

fn still_running() -> RpcError {
    RpcError::new("CHAT_RUNNING", "Stop the running turn first.")
}

/// Puts what was last saved of a running reply into the chat.
fn take_up(doc: &mut Map<String, Value>, last: Map<String, Value>) {
    let id = text_of(&last, "id").unwrap_or("").to_owned();
    if let Some(message) = list_mut(doc, "messages")
        .iter_mut()
        .rev()
        .find(|m| id_is(m, &id) && m.get("inProgress").and_then(Value::as_bool) == Some(true))
        .and_then(Value::as_object_mut)
    {
        message.extend(last);
    }
}

fn close_interrupted(doc: &mut Map<String, Value>) -> bool {
    let mut closed = false;
    for message in list_mut(doc, "messages") {
        if message.get("inProgress").and_then(Value::as_bool) != Some(true) {
            continue;
        }
        if let Some(map) = message.as_object_mut() {
            map.remove("inProgress");
            map.insert("interrupted".into(), json!(true));
            map.entry("error").or_insert_with(|| {
                json!("The hub stopped while this reply was running. What had arrived is kept.")
            });
            closed = true;
        }
    }
    if closed && !list(doc, "queue").is_empty() {
        doc.insert("queuePaused".into(), json!(true));
    }
    closed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_limit_reset_ms_computes_utc_rollover_and_relative_deadlines() {
        // 2026-12-31T13:57:00Z
        let ref_ms = utc_to_unix_ms(2026, 12, 31, 13, 57).unwrap();
        assert_eq!(
            resolve_limit_reset_ms("Resets in 4h43m1s.", ref_ms),
            Some(ref_ms + (4 * 3600 + 43 * 60 + 1) * 1000)
        );
        // Same-day UTC + 60s minute-rollover margin
        assert_eq!(
            resolve_limit_reset_ms("try again at 6:13 PM (UTC)", ref_ms),
            Some(utc_to_unix_ms(2026, 12, 31, 18, 14).unwrap())
        );
        // Past time rolls to next day (2027-01-01 01:58 UTC)
        assert_eq!(
            resolve_limit_reset_ms("try again at 1:57 AM (UTC)", ref_ms),
            Some(utc_to_unix_ms(2027, 1, 1, 1, 58).unwrap())
        );
        // Explicit Jan 2 on Dec 31 rolls into next year
        assert_eq!(
            resolve_limit_reset_ms("resets Jan 2 at 3:00 PM (UTC)", ref_ms),
            Some(utc_to_unix_ms(2027, 1, 2, 15, 1).unwrap())
        );
    }

    #[test]
    fn a_refusal_by_the_provider_is_not_mistaken_for_an_answer() {
        for text in [
            "Working on it.\nYou've hit your usage limit · resets 3pm",
            "Claude error: your account does not have access",
            "API Error: 403 forbidden",
            "Failed to authenticate. API Error: 401",
        ] {
            assert!(refused_by_provider(text), "{text}");
        }
        for text in [
            "Done.",
            "I fixed the bug that printed\nerror: file not found",
            "The build still stops here:\ncompiler error: E0308",
        ] {
            assert!(!refused_by_provider(text), "{text}");
        }
    }

    #[test]
    fn a_briefing_keeps_the_newest_messages() {
        let long = "x".repeat(BRIEFING_CHARS);
        let messages = vec![
            json!({ "role": "user", "text": long }),
            json!({ "role": "assistant", "text": "the answer" }),
            json!({ "role": "tool", "text": "ignored" }),
        ];
        let text = briefing(&messages, "next?", BRIEFING_CHARS).unwrap();
        assert!(text.contains("the answer") && text.ends_with("next?"));
        assert!(text.contains("the beginning is left out") && !text.contains("ignored"));
        assert!(text.chars().count() < BRIEFING_CHARS + 600);
        assert!(briefing(&[], "hi", BRIEFING_CHARS).is_none());
    }

    #[test]
    fn an_agent_hears_what_it_missed_and_nothing_else() {
        let at = |s: u64| format_iso_utc_ms(s * 1000);
        let messages = vec![
            json!({ "role": "user", "text": "old", "at": at(1) }),
            json!({ "role": "assistant", "agent": "claude", "text": "old answer", "at": at(1) }),
            json!({ "role": "user", "text": "for codex", "at": at(5) }),
            json!({ "role": "assistant", "agent": "codex", "text": "codex answer", "at": at(6) }),
            json!({ "role": "assistant", "agent": "claude", "text": "own late answer", "at": at(7) }),
        ];
        let text = meanwhile(&messages, "claude", 2000, "go on").unwrap();
        assert!(
            text.contains("for codex") && text.contains("codex answer") && text.ends_with("go on"),
            "{text}"
        );
        assert!(
            !text.contains("old") && !text.contains("own late"),
            "{text}"
        );
        assert!(meanwhile(&messages, "claude", 8000, "x").is_none());
    }

    #[test]
    fn every_cloud_keeps_its_own_task() {
        let mut doc = new_doc("c");
        let task = |of, since, branch: Option<&str>| CloudTask {
            since,
            answered: branch.map(|_| since + 1),
            branch: branch.map(str::to_owned),
            seen: branch.map(|_| "abc".to_owned()),
            ..CloudTask::new(of)
        };
        make_current(&mut doc, &task(Cloud::Claude, 10, Some("claude/x")));
        make_current(&mut doc, &task(Cloud::Codex, 20, None));
        assert_eq!(doc["cloud"]["provider"], "codex");
        put_task(&mut doc, &task(Cloud::Claude, 11, Some("claude/x")));
        assert_eq!(doc["cloud"]["provider"], "codex", "an answer moves nothing");
        assert_eq!(task_in(&doc, Cloud::Claude).unwrap().since, 11);
        let branch = |of, knows| work_elsewhere(&doc, of, knows);
        assert_eq!(branch(Cloud::Gemini, None).as_deref(), Some("claude/x"));
        assert_eq!(branch(Cloud::Codex, Some(20)), None, "it is known there");
        assert_eq!(branch(Cloud::Claude, Some(11)), None, "its own");
    }

    #[test]
    fn a_reply_that_was_cut_off_is_closed_and_the_queue_waits() {
        let mut doc = new_doc("c");
        list_mut(&mut doc, "messages")
            .push(json!({ "id": "a", "role": "assistant", "text": "half", "inProgress": true }));
        list_mut(&mut doc, "queue").push(json!({ "id": "q" }));
        assert!(close_interrupted(&mut doc));
        let message = &list(&doc, "messages")[0];
        assert_eq!(message["text"], "half");
        assert_eq!(message["interrupted"], true);
        assert!(message.get("inProgress").is_none());
        assert_eq!(doc["queuePaused"], true);
        assert!(!close_interrupted(&mut doc));
    }

    #[test]
    fn titles_come_from_the_first_line() {
        assert_eq!(short_title("\n  Fix the login \nmore"), "Fix the login");
        assert_eq!(short_title(&"a".repeat(80)).chars().count(), 71);
    }

    #[test]
    fn a_claim_counts_only_for_its_own_message() {
        let mut task = CloudTask::new(Cloud::Gemini);
        task.since = 100;
        task.start = Some("message".into());
        task.claimed = Some(200);
        assert!(has_claim(&task, Some(200)));
        assert!(!has_claim(&task, Some(150)) && !has_claim(&task, None));
        // It ran out and nobody else came, so the editor that had it still speaks for it.
        task.claimed = None;
        assert!(has_claim(&task, Some(200)));
        assert!(!has_claim(&task, Some(50)), "that was the message before");
        task.start = None;
        assert!(!has_claim(&task, Some(200)));
    }
}
