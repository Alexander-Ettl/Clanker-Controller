//! The chats of a hub, and the only code that writes them.
//!
//! An editor, a phone and a browser can all have the same chat open. None of them saves it: they send
//! requests (send, stop, approve, reorder), and the hub changes the chat and tells everybody. So two
//! devices cannot overwrite each other, and a turn is recorded in full even when nobody is connected.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender, SyncSender, TrySendError};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::thread;
use std::time::{Duration, Instant};

use clanker_core::chat_store::{is_valid_chat_id, write_json_atomic};
use clanker_core::is_limit_notice;
use clanker_core::process::locate;
use clanker_protocol::{
    AnswerValue, Command, PermissionMode, RespondApprovalCommand, RpcError, StartTurnCommand,
    SteerMode, StopMode, StopReason, StreamEvent,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::frames::ERR_INVALID_PARAMS;
use crate::hub::{lock, ApprovalDisposition, Hub};
use crate::hub_code::HubCode;
use crate::state::now_unix_ms;
use crate::turn_journal::{now_iso_utc, TurnAccumulator, TurnSnapshot};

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
fn briefing(messages: &[Value], text: &str) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    let mut size = 0;
    for message in messages.iter().rev() {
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
        if size + length > BRIEFING_CHARS {
            let room = BRIEFING_CHARS - size;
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
    Some(format!(
        "This conversation started before you joined it. What was said so far:\n\n{}\n\nEnd of the earlier conversation. The user now writes:\n\n{text}",
        parts.join("\n\n")
    ))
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
        let this = Arc::new(Self {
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
        });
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
        write_json_atomic(&self.path(chat_id), &Value::Object(doc.clone())).map_err(io_err)?;
        if let Some(card) = self.card(doc) {
            lock(&self.cards).insert(chat_id.to_owned(), card);
        }
        Ok(rev)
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
        let mut out = doc.clone();
        drop(chats);
        out.remove("sessions");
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
        let messages = list_mut(&mut out, "messages");
        let total = messages.len();
        if let Some(last) = params.last {
            messages.drain(..total.saturating_sub(last));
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
                    doc.insert(key.into(), json!(value));
                    dirty = true;
                }
            }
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
        let agent = params
            .agent
            .clone()
            .or_else(|| text_of(doc, "agent").map(str::to_owned))
            .ok_or_else(|| bad("Choose an agent for this chat first."))?;
        let binary = locate::locate(&agent).ok_or_else(|| {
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
        let resume = doc
            .get("sessions")
            .and_then(|s| s.get(&agent))
            .and_then(|s| s.get("id"))
            .and_then(Value::as_str)
            .map(str::to_owned);
        let prompt = params.prompt.clone().unwrap_or_else(|| params.text.clone());
        let briefed = briefing(list(doc, "messages"), &prompt);
        let fresh = params.fresh_prompt.clone().or(briefed);
        let (prompt, fresh_prompt) = match (&resume, fresh) {
            (Some(_), fresh) => (prompt, fresh),
            (None, Some(fresh)) => (fresh, None),
            (None, None) => (prompt, None),
        };

        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let started_at = now_unix_ms();
        let turn_id = format!("turn-{started_at}-{seq}");
        let mut command = json!({
            "agent": agent,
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
            ("freshPrompt", &fresh_prompt),
        ] {
            if let Some(value) = value {
                command[key] = json!(value);
            }
        }
        if text_of(doc, "title").is_none() {
            let title = params
                .title
                .clone()
                .unwrap_or_else(|| short_title(&params.text));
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
            },
        );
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
            return Err(bad("Stop the running turn first."));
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
            .filter(|t| !t.trim().is_empty())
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

    // --- What the agents do --------------------------------------------------------------------

    /// Called for every event of every agent, in order.
    pub fn observe(&self, chat_id: &str, event: &StreamEvent) {
        let (turn_id, job, state_changed) = {
            let mut turns = lock(&self.turns);
            let Some(turn) = turns.get_mut(chat_id) else {
                return;
            };
            turn.acc.apply(event);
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
        let snapshot = turn.acc.snapshot();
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
            }
        }
        if let Some(session) = &snapshot.session_id {
            let sessions = doc.entry("sessions").or_insert_with(|| json!({}));
            if !sessions.is_object() {
                *sessions = json!({});
            }
            // The other agents have not seen this turn, so their sessions are out of date.
            *sessions = json!({ turn.agent.clone(): { "id": session } });
        }
        let refused = refused_by_provider(&snapshot.text);
        if (!clean || refused) && !list(doc, "queue").is_empty() {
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
            if let Err(e) = write_json_atomic(&self.path(&chat_id), &Value::Object(doc.clone())) {
                clanker_core::log_line!("clankerd: cannot save a running reply: {e}");
            }
        }
    }

    /// Before the hub ends: nothing that was said may be lost.
    pub fn flush(&self) {
        self.checkpoint();
    }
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
        let text = briefing(&messages, "next?").unwrap();
        assert!(text.contains("the answer") && text.ends_with("next?"));
        assert!(text.contains("the beginning is left out") && !text.contains("ignored"));
        assert!(text.chars().count() < BRIEFING_CHARS + 600);
        assert!(briefing(&[], "hi").is_none());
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
