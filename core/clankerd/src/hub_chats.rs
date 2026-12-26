//! The chats of a hub, and the only code that writes them.
//!
//! An editor, a phone and a browser can all have the same chat open. None of them saves it: they send
//! requests (send, stop, approve, reorder), and the hub changes the chat and tells everybody. So two
//! devices cannot overwrite each other, and a turn is recorded in full even when nobody is connected.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender, SyncSender, TrySendError};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::thread;
use std::time::{Duration, Instant};

use clanker_core::chat_store::{is_valid_chat_id, write_json_atomic_ref};
use clanker_core::code_transfer as code_git;
use clanker_core::is_limit_notice;
use clanker_core::process::locate;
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
use crate::node_info::ToolInfo;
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
const WANTS_CODE: &str = "wantsCode";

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
}

/// `join`: go on in a session that was started in a terminal. `look`: see now whether an answer has arrived.
/// `fetch`: get the changes from a cloud that keeps them. `claim`: take the message that a terminal has to hand over;
/// only one editor gets it. `release`: give it back, with the reason in `note`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudParams {
    pub chat_id: String,
    pub action: String,
    #[serde(default)]
    pub provider: Option<Cloud>,
    #[serde(default)]
    pub session: Option<String>,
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
    pub reply: Value,
    /// Requests for an approval and questions that wait for an answer.
    pub waiting: Vec<Value>,
}

struct Turn {
    id: String,
    agent: String,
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
}

pub struct HubChats {
    dir: PathBuf,
    code: Arc<HubCode>,
    hub: Weak<Hub>,
    /// Taken before `turns` when both are needed. Held while a chat file is written.
    chats: Mutex<HashMap<String, Loaded>>,
    /// Never held during file access: the thread that reads all agents' output needs it.
    turns: Mutex<HashMap<String, Turn>>,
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
        });
        this.watch_clouds();
        let weak = Arc::downgrade(&this);
        let _ = thread::Builder::new()
            .name("clankerd-hub-chats".into())
            .spawn(move || loop {
                let job = rx.recv_timeout(CHECKPOINT);
                let Some(this) = weak.upgrade() else { break };
                match job {
                    Ok(Job::Finish {
                        chat_id,
                        turn_id,
                        clean,
                    }) => this.finish(&chat_id, &turn_id, clean),
                    Ok(Job::Requeue(params)) => this.requeue(*params),
                    Err(RecvTimeoutError::Timeout) => this.checkpoint(),
                    Err(RecvTimeoutError::Disconnected) => break,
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
            if !lock(&self.turns).contains_key(chat_id) && close_interrupted(&mut doc) {
                self.write(chat_id, &mut doc)?;
            }
            if chats.len() >= LOADED_CHATS {
                let turns = lock(&self.turns);
                let oldest = chats
                    .iter()
                    .filter(|(id, _)| !turns.contains_key(*id))
                    .min_by_key(|(_, c)| c.used)
                    .map(|(id, _)| id.clone());
                drop(turns);
                if let Some(id) = oldest {
                    chats.remove(&id);
                }
            }
            chats.insert(
                chat_id.to_owned(),
                Loaded {
                    doc,
                    used: Instant::now(),
                },
            );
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
        let doc = self.need(&mut chats, chat_id)?;
        if let Some(Value::Object(choice)) = choice.filter(|_| text_of(doc, "agent").is_none()) {
            doc.extend(choice);
            self.write(chat_id, doc)?;
        }
        Ok(())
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

    /// The running reply without reading the whole chat, for viewers that follow along.
    pub fn live(&self, chat_id: &str) -> Option<Live> {
        let mut live = lock(&self.turns).get(chat_id).map(|t| {
            let mut reply = Map::new();
            write_snapshot(&mut reply, &t.acc.snapshot());
            Live {
                turn_id: t.id.clone(),
                agent: t.agent.clone(),
                started_at: t.started_at,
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
        let mut chats = lock(&self.chats);
        let created = self.load(&mut chats, &params.chat_id)?.is_none();
        if created {
            chats.insert(
                params.chat_id.clone(),
                Loaded {
                    doc: new_doc(&params.chat_id),
                    used: Instant::now(),
                },
            );
        }
        let doc = self.need(&mut chats, &params.chat_id)?;
        let mut dirty = created;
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
        if !lock(&self.turns).contains_key(&params.chat_id) {
            let known: Vec<String> = list(doc, "messages")
                .iter()
                .filter_map(|m| m.get("id").and_then(Value::as_str).map(str::to_owned))
                .collect();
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
        drop(chats);
        if dirty {
            self.changed(&params.chat_id, rev);
        }
        Ok(json!({ "created": created, "rev": rev }))
    }

    fn check_cwd(&self, cwd: &str) -> Result<String, RpcError> {
        let path = Path::new(cwd);
        if path.is_absolute() && path.is_dir() {
            Ok(cwd.to_owned())
        } else {
            Err(bad("This folder does not exist on this computer."))
        }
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
        self.check_message(&params)?;
        self.bring_code(&params.chat_id)?;
        let mut chats = lock(&self.chats);
        if self.load(&mut chats, &params.chat_id)?.is_none() {
            chats.insert(
                params.chat_id.clone(),
                Loaded {
                    doc: new_doc(&params.chat_id),
                    used: Instant::now(),
                },
            );
        }
        let doc = self.need(&mut chats, &params.chat_id)?;
        let known = list(doc, "messages")
            .iter()
            .chain(list(doc, "queue"))
            .any(|m| id_is(m, &params.id));
        if known {
            return Ok(SendResult {
                state: SendState::Known,
                turn_id: None,
            });
        }
        doc.remove("archived"); // it is in use again
        let running = lock(&self.turns).get(&params.chat_id).map(|t| t.id.clone());
        if let Some(turn_id) = running {
            if params.steer {
                self.steer(doc, params, &turn_id)?;
                return Ok(SendResult {
                    state: SendState::Steered,
                    turn_id: Some(turn_id),
                });
            }
            return self.wait_in_line(chats, params);
        }
        if params.queue {
            return self.wait_in_line(chats, params);
        }
        let chat_id = params.chat_id.clone();
        let turn_id = self.begin(doc, params)?;
        let rev = rev_of(doc);
        drop(chats);
        self.changed(&chat_id, rev);
        Ok(SendResult {
            state: SendState::Started,
            turn_id: Some(turn_id),
        })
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
        let doc = self.need(&mut chats, chat_id)?;
        doc.remove(WANTS_CODE);
        self.write(chat_id, doc).map(|_| ())
    }

    fn wait_in_line(
        &self,
        mut chats: MutexGuard<'_, HashMap<String, Loaded>>,
        params: SendParams,
    ) -> Result<SendResult, RpcError> {
        let chat_id = params.chat_id.clone();
        let doc = self.need(&mut chats, &chat_id)?;
        self.enqueue(doc, params, false)?;
        self.write(&chat_id, doc)?;
        self.next(&chat_id, doc);
        let rev = rev_of(doc);
        drop(chats);
        self.changed(&chat_id, rev);
        Ok(SendResult {
            state: SendState::Queued,
            turn_id: None,
        })
    }

    fn enqueue(
        &self,
        doc: &mut Map<String, Value>,
        params: SendParams,
        first: bool,
    ) -> Result<(), RpcError> {
        let queue = list_mut(doc, "queue");
        if queue.len() >= MAX_QUEUE {
            return Err(bad("Too many messages are waiting in this chat."));
        }
        let mut item = serde_json::to_value(&params).map_err(io_err)?;
        item["at"] = json!(now_iso_utc());
        if first {
            queue.insert(0, item);
        } else {
            queue.push(item);
        }
        Ok(())
    }

    /// Builds the command, records both messages, saves, and only then starts the agent.
    fn begin(&self, doc: &mut Map<String, Value>, params: SendParams) -> Result<String, RpcError> {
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
        let mut task =
            cloud.map(|cloud| task_in(doc, cloud).unwrap_or_else(|| CloudTask::new(cloud)));
        let agent = params
            .agent
            .clone()
            .or_else(|| task.as_ref().map(|t| t.provider.agent().to_owned()))
            .or_else(|| text_of(doc, "agent").map(str::to_owned))
            .ok_or_else(|| bad("Choose an agent for this chat first."))?;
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
        let permission_mode = params
            .permission_mode
            .or_else(|| {
                doc.get("permissionMode")
                    .and_then(|v| serde_json::from_value(v.clone()).ok())
            })
            .unwrap_or(PermissionMode::Ask);
        let cwd = match params.cwd.as_deref().or(text_of(doc, "cwd")) {
            Some(cwd) => self.check_cwd(cwd)?,
            None => match self.code.place(&chat_id) {
                Some(place) if Path::new(&place.dir).is_dir() => place.dir,
                _ => {
                    let dir = self.code.home().work().join("loose").join(&chat_id);
                    fs::create_dir_all(&dir).map_err(io_err)?;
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
        doc.insert("permissionMode".into(), json!(permission_mode));
        for (key, value) in [
            ("model", model),
            ("modelId", model_id),
            ("modelLabel", model_label),
            ("effort", effort),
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

        let mut acc = TurnAccumulator::default();
        acc.reset(Some(&agent), start.model.as_deref());
        lock(&self.turns).insert(
            chat_id.clone(),
            Turn {
                id: turn_id.clone(),
                agent,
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
        let rev = self.write(&chat_id, doc)?;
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
        self.changed(&chat_id, rev);
        Ok(())
    }

    /// The agent could not take a message in the middle of its turn: let it wait for the end instead.
    fn requeue(&self, params: SendParams) {
        let chat_id = params.chat_id.clone();
        let mut chats = lock(&self.chats);
        let Ok(doc) = self.need(&mut chats, &chat_id) else {
            return;
        };
        list_mut(doc, "messages").retain(|m| !id_is(m, &params.id));
        let done = if self.is_running(&chat_id) {
            self.enqueue(
                doc,
                SendParams {
                    steer: false,
                    ..params
                },
                true,
            )
            .and_then(|()| self.write(&chat_id, doc))
        } else {
            self.begin(
                doc,
                SendParams {
                    steer: false,
                    ..params
                },
            )
            .map(|_| rev_of(doc))
        };
        drop(chats);
        if let Ok(rev) = done {
            self.changed(&chat_id, rev);
        }
    }

    pub fn update(&self, params: UpdateParams) -> Result<Value, RpcError> {
        let mut chats = lock(&self.chats);
        let doc = self.need(&mut chats, &params.chat_id)?;
        if let Some(title) = params.title.as_deref().map(short_title) {
            if !title.is_empty() {
                doc.insert("title".into(), json!(title));
                doc.remove(BORROWED);
            }
        }
        if let Some(archived) = params.archived {
            doc.insert("archived".into(), json!(archived));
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
                let at = item.get("at").cloned().unwrap_or_default();
                *item = serde_json::to_value(&new).map_err(io_err)?;
                item["at"] = at;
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
        self.write(&params.chat_id, doc)?;
        self.next(&params.chat_id, doc);
        let rev = rev_of(doc);
        drop(chats);
        self.changed(&params.chat_id, rev);
        Ok(json!({ "rev": rev }))
    }

    pub fn delete(&self, chat_id: &str) -> Result<Value, RpcError> {
        if self.is_running(chat_id) {
            return Err(RpcError::new(
                "CHAT_RUNNING",
                "Stop the running turn first.",
            ));
        }
        let mut chats = lock(&self.chats);
        self.need(&mut chats, chat_id)?;
        chats.remove(chat_id);
        fs::remove_file(self.path(chat_id)).map_err(io_err)?;
        lock(&self.cards).remove(chat_id);
        drop(chats);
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
        let mut chats = lock(&self.chats);
        let doc = self.need(&mut chats, &params.chat_id)?;
        let suggestions = list_mut(doc, "suggestions");
        if suggestions.len() >= 50 {
            return Err(bad("The owner has many open suggestions. Try again later."));
        }
        let id = format!(
            "suggestion-{}-{}",
            now_unix_ms(),
            self.seq.fetch_add(1, Ordering::Relaxed)
        );
        suggestions
            .push(json!({ "id": id, "text": text, "from": params.from, "at": now_iso_utc() }));
        let rev = self.write(&params.chat_id, doc)?;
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
        let mut chats = lock(&self.chats);
        let doc = self.need(&mut chats, &params.chat_id)?;
        let suggestions = list_mut(doc, "suggestions");
        let Some(at) = suggestions.iter().position(|s| id_is(s, &params.id)) else {
            return Ok(json!({ "accepted": false, "alreadySettled": true }));
        };
        let taken = suggestions.remove(at);
        let rev = self.write(&params.chat_id, doc)?;
        drop(chats);
        self.changed(&params.chat_id, rev);
        if !params.accept {
            return Ok(json!({ "accepted": false }));
        }
        let text = params
            .text
            .or_else(|| taken["text"].as_str().map(str::to_owned))
            .unwrap_or_default();
        // The message carries the name of who wrote it, not of who let it through.
        let from = taken["from"].as_str().map(str::to_owned).or(params.by);
        let chat_id = params.chat_id.clone();
        let sent = self.send(SendParams {
            chat_id: params.chat_id,
            id: params.id,
            text,
            from,
            ..SendParams::default()
        });
        match sent {
            Ok(sent) => Ok(json!({ "accepted": true, "state": sent.state })),
            Err(error) => {
                // It did not go out, so it waits for an answer again.
                let mut chats = lock(&self.chats);
                if let Ok(doc) = self.need(&mut chats, &chat_id) {
                    list_mut(doc, "suggestions").push(taken);
                    let rev = self.write(&chat_id, doc)?;
                    drop(chats);
                    self.changed(&chat_id, rev);
                }
                Err(error)
            }
        }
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
                if task.provider == Cloud::Gemini {
                    let repo = cloud::github_of(&dir)?;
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
                    this.change_task(&chat_id, task.provider, |task| task.start = Some(message));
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
        let rev = self.write(chat_id, doc);
        drop(chats);
        match rev {
            Ok(rev) => self.changed(chat_id, rev),
            Err(e) => clanker_core::log_line!("clankerd: {}", e.message),
        }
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
                let mut chats = lock(&self.chats);
                let doc = self.need(&mut chats, id)?;
                let mut task = CloudTask::new(Cloud::Claude);
                task.url = Some(cloud::claude_url(&session));
                task.id = Some(session);
                make_current(doc, &task);
                let rev = self.write(id, doc)?;
                drop(chats);
                self.changed(id, rev);
                Ok(json!({ "cloud": task }))
            }
            "look" => {
                self.look_at_clouds(id, true, params.provider);
                Ok(json!({}))
            }
            "claim" => {
                let of = params.provider.unwrap_or(Cloud::Gemini);
                let mut chats = lock(&self.chats);
                let doc = self.need(&mut chats, id)?;
                let mut task =
                    task_in(doc, of).ok_or_else(|| cloud::bad("This chat is not in a cloud."))?;
                let Some(prompt) = task.start.take() else {
                    return Ok(json!({ "prompt": null })); // another editor was faster
                };
                task.waiting = true;
                task.note = None;
                put_task(doc, &task);
                let rev = self.write(id, doc)?;
                drop(chats);
                self.changed(id, rev);
                lock(&self.looks).insert(id.clone(), Instant::now() + look_soon());
                Ok(json!({ "prompt": prompt }))
            }
            "release" => {
                let of = params.provider.unwrap_or(Cloud::Gemini);
                self.change_task(id, of, |task| {
                    task.start = params.prompt;
                    task.waiting = false;
                    task.note = params.note;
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
                thread::spawn(move || {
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
            // Most chats never were in a cloud; this saves reading them as JSON.
            if !raw.windows(7).any(|w| w == b"\"cloud\"") {
                continue;
            }
            let Ok(Value::Object(doc)) = serde_json::from_slice::<Value>(&raw) else {
                continue;
            };
            let open = tasks_of(&doc)
                .iter()
                .any(|task| task.waiting || task.unmerged || task.busy.is_some());
            if let (Some(id), true) = (text_of(&doc, "id"), open) {
                lock(&self.looks).insert(id.to_owned(), Instant::now());
            }
        }
    }

    /// `asked`: a person wants to know, about one provider or all.
    fn look_at_clouds(&self, chat_id: &str, asked: bool, of: Option<Cloud>) {
        let tasks = {
            let mut chats = lock(&self.chats);
            self.need(&mut chats, chat_id)
                .map(|doc| tasks_of(doc))
                .unwrap_or_default()
        };
        let age = |t: &CloudTask| Duration::from_millis(now_unix_ms().saturating_sub(t.since));
        let open: Vec<CloudTask> = tasks
            .into_iter()
            .filter(|t| t.since > 0 && t.start.is_none() && (asked || age(t) < LOOK_LIMIT))
            .filter(|t| t.provider.answers_later() || t.waiting && (asked || t.tries < LOST_TRIES))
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
            // Every try may cost a turn, so after some of them only a person asks again. Without a network it costs nothing.
            Err(e) if of == Cloud::Codex && !cloud::connection_lost(&e.message) => {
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
        let rev = self.write(chat_id, doc);
        self.next(chat_id, doc);
        let rev = rev.map(|_| rev_of(doc));
        drop(chats);
        if let Ok(rev) = rev {
            self.changed(chat_id, rev);
        }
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
                    let clean = turn.acc.error().is_none()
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
        let refused = refused_by_provider(&snapshot.text);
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
        if (!clean || refused) && !lost && !list(doc, "queue").is_empty() {
            doc.insert("queuePaused".into(), json!(true));
        }
        if let Err(e) = self.write(chat_id, doc) {
            clanker_core::log_line!("clankerd: {}", e.message);
        }
        self.next(chat_id, doc);
        let rev = rev_of(doc);
        drop(chats);
        self.changed(chat_id, rev);
    }

    /// Starts the first waiting message, if nothing runs and the queue is not paused.
    fn next(&self, chat_id: &str, doc: &mut Map<String, Value>) {
        if self.is_running(chat_id)
            || doc.get("queuePaused").and_then(Value::as_bool) == Some(true)
            || list(doc, "queue").is_empty()
        {
            return;
        }
        // What waits may build on the answer that is still being fetched.
        if task_in(doc, Cloud::Codex).is_some_and(|t| t.waiting) {
            return;
        }
        let first = |key: &str| {
            list(doc, "queue")
                .first()
                .and_then(|m| m.get(key))
                .and_then(Value::as_bool)
                == Some(true)
        };
        if first("hold") {
            return;
        }
        if first("pauseBefore") {
            if let Some(item) = list_mut(doc, "queue")
                .first_mut()
                .and_then(Value::as_object_mut)
            {
                item.remove("pauseBefore");
            }
            doc.insert("queuePaused".into(), json!(true));
            let _ = self.write(chat_id, doc);
            return;
        }
        let item = list_mut(doc, "queue").remove(0);
        let started = serde_json::from_value::<SendParams>(item.clone())
            .map_err(io_err)
            .and_then(|params| self.begin(doc, params));
        if let Err(e) = started {
            clanker_core::log_line!("clankerd: a waiting message could not start: {}", e.message);
            list_mut(doc, "queue").insert(0, item);
            doc.insert("queuePaused".into(), json!(true));
            doc.insert("queueError".into(), json!(e.message));
            let _ = self.write(chat_id, doc);
        } else if doc.remove("queueError").is_some() {
            let _ = self.write(chat_id, doc);
        }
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
            let mut chats = lock(&self.chats);
            let Ok(doc) = self.need(&mut chats, &chat_id) else {
                continue;
            };
            if let Some(message) = list_mut(doc, "messages")
                .iter_mut()
                .rev()
                .find(|m| id_is(m, &turn_id))
                .and_then(Value::as_object_mut)
            {
                write_snapshot(message, &snapshot);
            }
            // The revision stays: viewers already follow the text live.
            if let Err(e) = write_json_atomic_ref(&self.path(&chat_id), doc) {
                clanker_core::log_line!("clankerd: cannot save a running reply: {e}");
            }
        }
    }

    /// Before the hub ends: nothing that was said may be lost.
    pub fn flush(&self) {
        self.checkpoint();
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
}
