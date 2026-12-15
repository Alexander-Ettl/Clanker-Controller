//! Bridge between authenticated clients and the single shared multiplexer.
//!
//! - Client frames are funnelled into one [`ChannelReader`] the multiplexer reads.
//! - Multiplexer output is split into lines by [`RouterWriter`] and routed by
//!   [`SessionHub`] (aliased as [`Hub`]):
//!   - Probe answers are consumed internally for idle tracking.
//!   - Tagged `res` frames are untagged and routed only to the requesting client.
//!   - Per-`chat_id` `event` frames update authoritative session state (active
//!     turn metadata, bounded 512-event ring buffer, pending approvals) and are
//!     broadcast to every client subscribed to that `chat_id`.
//!   - Late-joining or reconnecting clients call `clankerd/attach_session` to
//!     atomically subscribe and replay buffered events + pending approvals with
//!     zero gap or duplicate delivery.
//! - The idle timer injects `active_pids` probes and swallows their answers so a
//!   detached daemon with running child CLIs is never considered idle.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::io::{self, Read, Write};
use std::sync::mpsc::{Receiver, Sender, SyncSender, TrySendError};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use clanker_protocol::{
    Envelope, NdjsonFramer, RespondApprovalCommand, RpcError, StreamEvent,
    METHOD_AGY_TRAJECTORY_READ,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::transport::Conn;
use crate::turn_journal::{
    TurnAccumulator, TurnJournalWriter, TurnSnapshot, DETACHED_CHECKPOINT_INTERVAL,
};

/// Frames queued per client before it is considered too slow and dropped.
pub const CLIENT_QUEUE_FRAMES: usize = 4096;
/// Maximum number of recent envelopes retained per chat for replay on attach.
pub const SESSION_BUFFER_LIMIT: usize = 2048;
/// How long a parked non-`agy_trajectory_read` host capability request waits
/// for a UI client to reconnect before synthesizing `NO_HOST_CLIENT`.
pub const HOST_REQ_TIMEOUT: Duration = Duration::from_secs(15);
pub const ERR_NO_HOST_CLIENT: &str = "NO_HOST_CLIENT";
pub const PROBE_ID_PREFIX: &str = "clankerd:probe:";
/// Prefix of client-namespaced command ids inside the daemon.
pub const CLIENT_TAG_PREFIX: &str = "clankerd-c";
const PROBE_INTERVAL: Duration = Duration::from_millis(250);
const PROBE_FRESHNESS: Duration = Duration::from_secs(1);

pub(crate) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Input for the multiplexer's host stream.
pub enum MuxInput {
    Data(Vec<u8>),
    Eof,
}

/// `Read` adapter over a channel; returns EOF on [`MuxInput::Eof`] or when all senders drop.
pub struct ChannelReader {
    rx: Receiver<MuxInput>,
    buf: Vec<u8>,
    pos: usize,
    eof: bool,
}

impl ChannelReader {
    pub fn new(rx: Receiver<MuxInput>) -> Self {
        Self {
            rx,
            buf: Vec::new(),
            pos: 0,
            eof: false,
        }
    }
}

impl Read for ChannelReader {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        while !self.eof && self.pos >= self.buf.len() {
            match self.rx.recv() {
                Ok(MuxInput::Data(data)) => {
                    self.buf = data;
                    self.pos = 0;
                }
                Ok(MuxInput::Eof) | Err(_) => self.eof = true,
            }
        }
        if self.eof && self.pos >= self.buf.len() {
            return Ok(0);
        }
        let n = out.len().min(self.buf.len() - self.pos);
        out[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

/// `Write` adapter handed to the multiplexer; routes each complete NDJSON line.
pub struct RouterWriter {
    hub: Arc<Hub>,
    framer: NdjsonFramer,
}

impl RouterWriter {
    pub fn new(hub: Arc<Hub>) -> Self {
        Self {
            hub,
            framer: NdjsonFramer::default(),
        }
    }
}

impl Write for RouterWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        for line in self.framer.push(buf).into_iter().flatten() {
            self.hub.route_outbound(line);
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Summary of one session returned by `clankerd/list_sessions`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub chat_id: String,
    pub active: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub subscribers: usize,
    pub buffered_events: usize,
    pub pending_approvals: usize,
}

/// Payload returned by `clankerd/attach_session`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachSessionResult {
    pub chat_id: String,
    pub active: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub replayed: Vec<Envelope>,
    pub pending_approvals: Vec<Envelope>,
    #[serde(default)]
    pub dropped_count: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot: Option<TurnSnapshot>,
}

/// Payload returned by `clankerd/detach_session`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetachSessionResult {
    pub chat_id: String,
    pub detached: bool,
    pub active: bool,
}

/// Outcome of recording an inbound `respond_approval` command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalDisposition {
    /// Forward the approval command to the multiplexer.
    Forward,
    /// Another client already settled this `action_id`; do not double-forward.
    AlreadySettled,
}

#[derive(Debug, Clone)]
struct PendingHostReq {
    id: String,
    frame: Vec<u8>,
    parked_at: Instant,
}

#[derive(Debug, Clone)]
struct SessionState {
    chat_id: String,
    active: bool,
    turn_id: Option<String>,
    agent: Option<String>,
    model: Option<String>,
    session_dir: Option<String>,
    buffer: VecDeque<Envelope>,
    dropped_count: u64,
    accumulator: TurnAccumulator,
    last_checkpoint: Option<Instant>,
    pending_approvals: BTreeMap<String, Envelope>,
    settled_approvals: HashSet<String>,
    pending_host_reqs: BTreeMap<String, PendingHostReq>,
    subscribers: BTreeSet<u64>,
}

impl SessionState {
    fn new(chat_id: String) -> Self {
        Self {
            chat_id,
            active: false,
            turn_id: None,
            agent: None,
            model: None,
            session_dir: None,
            buffer: VecDeque::new(),
            dropped_count: 0,
            accumulator: TurnAccumulator::default(),
            last_checkpoint: None,
            pending_approvals: BTreeMap::new(),
            settled_approvals: HashSet::new(),
            pending_host_reqs: BTreeMap::new(),
            subscribers: BTreeSet::new(),
        }
    }

    fn push_event(&mut self, env: Envelope) {
        if self.buffer.len() >= SESSION_BUFFER_LIMIT {
            self.buffer.pop_front();
            self.dropped_count += 1;
        }
        self.buffer.push_back(env);
    }

    fn summary(&self) -> SessionSummary {
        SessionSummary {
            chat_id: self.chat_id.clone(),
            active: self.active,
            turn_id: self.turn_id.clone(),
            agent: self.agent.clone(),
            model: self.model.clone(),
            subscribers: self.subscribers.len(),
            buffered_events: self.buffer.len(),
            pending_approvals: self.pending_approvals.len(),
        }
    }

    fn is_prunable(&self) -> bool {
        !self.active
            && self.subscribers.is_empty()
            && self.buffer.is_empty()
            && self.pending_approvals.is_empty()
            && self.pending_host_reqs.is_empty()
    }
}

struct ClientSlot {
    tx: SyncSender<Vec<u8>>,
    conn: Option<Conn>,
}

/// Queues `frame` for a client; returns `false` if the client must be dropped.
fn deliver(slot: &ClientSlot, frame: Vec<u8>) -> bool {
    match slot.tx.try_send(frame) {
        Ok(()) => true,
        Err(TrySendError::Full(_)) => {
            eprintln!("clankerd: dropping client that stopped reading");
            if let Some(conn) = &slot.conn {
                conn.shutdown();
            }
            false
        }
        Err(TrySendError::Disconnected(_)) => false,
    }
}

fn encode_frame(env: &Envelope) -> Vec<u8> {
    let mut bytes = serde_json::to_vec(env).unwrap_or_default();
    bytes.push(b'\n');
    bytes
}

fn no_host_client_frame(req_id: &str) -> Vec<u8> {
    encode_frame(&Envelope::err_res(
        req_id,
        RpcError::new(ERR_NO_HOST_CLIENT, "no UI host attached"),
    ))
}

/// Splits `clankerd-c<client>:<original>` into its parts.
fn untag(id: &str) -> Option<(u64, &str)> {
    let rest = id.strip_prefix(CLIENT_TAG_PREFIX)?;
    let (client, original) = rest.split_once(':')?;
    Some((client.parse().ok()?, original))
}

fn event_agent_and_model(event: &StreamEvent) -> (Option<&str>, Option<&str>) {
    match event {
        StreamEvent::Delta { agent, model, .. } => (agent.as_deref(), model.as_deref()),
        StreamEvent::Thought { agent, .. }
        | StreamEvent::UserMessage { agent, .. }
        | StreamEvent::Plan { agent, .. }
        | StreamEvent::ModeChange { agent, .. }
        | StreamEvent::AvailableCommands { agent, .. }
        | StreamEvent::ApprovalCancelled { agent, .. }
        | StreamEvent::QuestionRequired { agent, .. }
        | StreamEvent::Session { agent, .. }
        | StreamEvent::Usage { agent, .. }
        | StreamEvent::TokenUsage { agent, .. }
        | StreamEvent::RateLimits { agent, .. }
        | StreamEvent::ContextReset { agent, .. }
        | StreamEvent::Notice { agent, .. }
        | StreamEvent::ProviderNotice { agent, .. }
        | StreamEvent::UpstreamError { agent, .. }
        | StreamEvent::Reaction { agent, .. }
        | StreamEvent::SubagentStatus { agent, .. }
        | StreamEvent::RemotePrompt { agent, .. }
        | StreamEvent::RemoteState { agent, .. }
        | StreamEvent::ApiKeySpend { agent, .. }
        | StreamEvent::Unrendered { agent, .. }
        | StreamEvent::Diagnostic { agent, .. }
        | StreamEvent::TurnBases { agent, .. }
        | StreamEvent::Error { agent, .. } => (agent.as_deref(), None),
        StreamEvent::SubagentStart { agent, model, .. }
        | StreamEvent::SubagentEvent { agent, model, .. }
        | StreamEvent::SubagentEnd { agent, model, .. } => (agent.as_deref(), model.as_deref()),
        StreamEvent::ToolStart(p) => (p.agent.as_deref(), None),
        StreamEvent::ToolProgress(p) => (p.agent.as_deref(), None),
        StreamEvent::ToolEnd(p) => (p.agent.as_deref(), None),
        StreamEvent::ApprovalRequired(p) => (p.agent.as_deref(), None),
        StreamEvent::ApiCap(p) => (p.agent.as_deref(), None),
        StreamEvent::TurnComplete(p) => (p.agent.as_deref(), None),
        StreamEvent::BinaryMissing { agent, .. } => (Some(agent.as_str()), None),
    }
}

struct HubState {
    clients: HashMap<u64, ClientSlot>,
    sessions: BTreeMap<String, SessionState>,
    orphan_pending_host_reqs: BTreeMap<String, PendingHostReq>,
    next_client: u64,
    /// Start of the current no-clients / no-children period.
    idle_since: Instant,
    /// Timestamp of the latest turn start/completion transition (for fresh drain probes).
    last_active_change: Instant,
    probe_seq: u64,
    probe_sent: Option<Instant>,
    /// When the last probe answer arrived and how many child PIDs it listed.
    probe_answer: Option<(Instant, usize)>,
}

impl HubState {
    fn drop_dead_clients(&mut self, dead: &[u64]) {
        if dead.is_empty() {
            return;
        }
        for id in dead {
            self.clients.remove(id);
        }
        self.sessions.retain(|_, session| {
            for id in dead {
                session.subscribers.remove(id);
            }
            !session.is_prunable()
        });
    }

    fn deliver_to_subscribers(&mut self, subscribers: &[u64], frame: &[u8]) -> usize {
        let mut dead = Vec::new();
        let mut delivered = 0usize;
        for &client_id in subscribers {
            match self.clients.get(&client_id) {
                Some(slot) => {
                    if deliver(slot, frame.to_vec()) {
                        delivered += 1;
                    } else {
                        dead.push(client_id);
                    }
                }
                None => dead.push(client_id),
            }
        }
        self.drop_dead_clients(&dead);
        delivered
    }

    fn broadcast_all(&mut self, frame: &[u8]) -> usize {
        let mut dead = Vec::new();
        let mut delivered = 0usize;
        for (&client_id, slot) in &self.clients {
            if deliver(slot, frame.to_vec()) {
                delivered += 1;
            } else {
                dead.push(client_id);
            }
        }
        self.drop_dead_clients(&dead);
        delivered
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum IdlePoll {
    Busy,
    /// Send this NDJSON line (with trailing `\n`) to the multiplexer.
    Probe(Vec<u8>),
    Idle,
}

#[derive(Debug, PartialEq, Eq)]
pub enum DrainPoll {
    /// Active sessions remain or we are waiting for a fresh `active_pids` probe.
    Waiting,
    /// Send this NDJSON `active_pids` probe line to the multiplexer.
    Probe(Vec<u8>),
    /// Zero active sessions and fresh `active_pids == 0`: ready to exit cleanly.
    Drained,
}

pub struct Hub {
    state: Mutex<HubState>,
    mux_tx: Option<Sender<MuxInput>>,
    journal: TurnJournalWriter,
}

/// Alias emphasizing `Hub`'s role as the authoritative multi-client session hub.
pub type SessionHub = Hub;

impl Default for Hub {
    fn default() -> Self {
        Self::new()
    }
}

impl Hub {
    pub fn new() -> Self {
        Self::create(None)
    }

    pub fn with_mux_tx(mux_tx: Sender<MuxInput>) -> Self {
        Self::create(Some(mux_tx))
    }

    fn create(mux_tx: Option<Sender<MuxInput>>) -> Self {
        let now = Instant::now();
        Self {
            state: Mutex::new(HubState {
                clients: HashMap::new(),
                sessions: BTreeMap::new(),
                orphan_pending_host_reqs: BTreeMap::new(),
                next_client: 1,
                idle_since: now,
                last_active_change: now,
                probe_seq: 0,
                probe_sent: None,
                probe_answer: None,
            }),
            mux_tx,
            journal: TurnJournalWriter::start(),
        }
    }

    /// Adds an authenticated client that can send commands and subscribe to sessions.
    pub fn register(&self, tx: SyncSender<Vec<u8>>, conn: Conn) -> u64 {
        self.register_slot(tx, Some(conn))
    }

    fn register_slot(&self, tx: SyncSender<Vec<u8>>, conn: Option<Conn>) -> u64 {
        let mut st = lock(&self.state);
        let id = st.next_client;
        st.next_client += 1;
        st.clients.insert(id, ClientSlot { tx, conn });
        st.idle_since = Instant::now();
        id
    }

    /// Unregisters a disconnected client from all sessions without killing any
    /// active turn; events continue buffering for remaining or reconnecting clients.
    pub fn unregister(&self, id: u64) {
        let mut st = lock(&self.state);
        st.clients.remove(&id);
        st.sessions.retain(|_, session| {
            session.subscribers.remove(&id);
            !session.is_prunable()
        });
        st.idle_since = Instant::now();
    }

    pub fn client_count(&self) -> usize {
        lock(&self.state).clients.len()
    }

    pub fn active_session_count(&self) -> usize {
        lock(&self.state)
            .sessions
            .values()
            .filter(|s| s.active)
            .count()
    }

    /// Drains all queued durable write-through snapshots and stops the journal worker.
    pub fn flush_journal(&self) {
        self.journal.shutdown();
    }

    /// Records client activity (resets the idle timer).
    pub fn touch(&self) {
        lock(&self.state).idle_since = Instant::now();
    }

    /// Drops every client queue so writer threads flush what is queued and close.
    pub fn close_all(&self) {
        let mut st = lock(&self.state);
        st.clients.clear();
        for session in st.sessions.values_mut() {
            session.subscribers.clear();
        }
    }

    /// Records the start of a new turn on `chat_id`, resets the per-turn replay
    /// buffer and pending approvals, and subscribes `client_id` while keeping any
    /// already-attached clients subscribed.
    pub fn note_start_turn(
        &self,
        client_id: u64,
        chat_id: &str,
        turn_id: Option<&str>,
        agent: &str,
        model: Option<&str>,
        session_dir: Option<&str>,
    ) {
        let mut st = lock(&self.state);
        let now = Instant::now();
        let session = st
            .sessions
            .entry(chat_id.to_owned())
            .or_insert_with(|| SessionState::new(chat_id.to_owned()));
        session.active = true;
        session.turn_id = turn_id.map(str::to_owned);
        session.agent = Some(agent.to_owned());
        session.model = model.map(str::to_owned);
        session.session_dir = session_dir
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        session.buffer.clear();
        session.dropped_count = 0;
        session.accumulator.reset(Some(agent), model);
        session.last_checkpoint = None;
        session.pending_approvals.clear();
        session.settled_approvals.clear();
        session.pending_host_reqs.clear();
        session.subscribers.insert(client_id);
        st.idle_since = now;
        st.last_active_change = now;
    }

    /// Clears a parked host capability request once a client forwards its `res`.
    pub fn note_host_response(&self, req_id: &str) {
        let mut st = lock(&self.state);
        st.orphan_pending_host_reqs.remove(req_id);
        for session in st.sessions.values_mut() {
            session.pending_host_reqs.remove(req_id);
        }
    }

    /// Ensures `client_id` is subscribed to `chat_id` (e.g. when sending a
    /// chat-scoped command like `stop_turn` or `respond_question`).
    pub fn ensure_subscribed(&self, client_id: u64, chat_id: &str) {
        let mut st = lock(&self.state);
        let session = st
            .sessions
            .entry(chat_id.to_owned())
            .or_insert_with(|| SessionState::new(chat_id.to_owned()));
        session.subscribers.insert(client_id);
    }

    /// Removes session state when a chat is explicitly disposed.
    pub fn note_dispose_chat(&self, chat_id: &str) {
        let mut st = lock(&self.state);
        st.sessions.remove(chat_id);
    }

    /// Tracks an inbound `respond_approval` from any attached client:
    /// - If `action_id` is pending: clears it from `pending_approvals`, marks it
    ///   settled, records and broadcasts an `approval_cancelled` settlement event
    ///   to all subscribers of that chat so no second client double-answers, and
    ///   returns [`ApprovalDisposition::Forward`].
    /// - If `action_id` was already settled by another client: returns
    ///   [`ApprovalDisposition::AlreadySettled`] so the multiplexer is not
    ///   answered twice.
    pub fn note_approval_response(
        &self,
        client_id: u64,
        chat_id: Option<&str>,
        cmd: &RespondApprovalCommand,
    ) -> ApprovalDisposition {
        let mut st = lock(&self.state);
        let resolved_chat_id = chat_id
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned)
            .or_else(|| {
                st.sessions
                    .iter()
                    .find(|(_, s)| {
                        s.pending_approvals.contains_key(&cmd.action_id)
                            || s.settled_approvals.contains(&cmd.action_id)
                    })
                    .map(|(cid, _)| cid.clone())
            });

        let Some(cid) = resolved_chat_id else {
            return ApprovalDisposition::Forward;
        };

        let Some(session) = st.sessions.get_mut(&cid) else {
            return ApprovalDisposition::Forward;
        };
        session.subscribers.insert(client_id);

        if let Some(pending_env) = session.pending_approvals.remove(&cmd.action_id) {
            session.settled_approvals.insert(cmd.action_id.clone());
            let (turn_id, agent) = match pending_env {
                Envelope::Event { turn_id, event, .. } => {
                    let (ev_agent, _) = event_agent_and_model(&event);
                    (
                        turn_id.or_else(|| session.turn_id.clone()),
                        ev_agent
                            .map(str::to_owned)
                            .or_else(|| session.agent.clone()),
                    )
                }
                _ => (session.turn_id.clone(), session.agent.clone()),
            };
            let mut extra = BTreeMap::new();
            extra.insert("settled".to_owned(), Value::Bool(true));
            extra.insert("approved".to_owned(), Value::Bool(cmd.is_approved()));
            extra.insert("reason".to_owned(), Value::String("settled".to_owned()));
            let settlement = Envelope::event(
                cid,
                turn_id,
                StreamEvent::ApprovalCancelled {
                    action_id: cmd.action_id.clone(),
                    agent,
                    extra,
                },
            );
            session.push_event(settlement.clone());
            let subscribers: Vec<u64> = session.subscribers.iter().copied().collect();
            let frame = encode_frame(&settlement);
            st.deliver_to_subscribers(&subscribers, &frame);
            return ApprovalDisposition::Forward;
        }

        if session.settled_approvals.contains(&cmd.action_id) {
            return ApprovalDisposition::AlreadySettled;
        }

        ApprovalDisposition::Forward
    }

    /// Returns a snapshot summary of all tracked sessions (`clankerd/list_sessions`).
    pub fn list_sessions(&self) -> Vec<SessionSummary> {
        let st = lock(&self.state);
        st.sessions.values().map(SessionState::summary).collect()
    }

    /// Atomically subscribes `client_id` to `chat_id`, captures the replay buffer
    /// and pending approvals, and queues the `clankerd/attach_session` response
    /// frame directly to `client_id` while holding the hub lock so no live
    /// broadcast can be missed or duplicated across the replay boundary.
    ///
    /// Returns `false` if `client_id`'s outbound queue failed and the connection
    /// should close.
    pub fn attach_session_and_reply(
        &self,
        client_id: u64,
        req_id: String,
        chat_id: &str,
        replay: bool,
    ) -> bool {
        let mut st = lock(&self.state);
        let session = st
            .sessions
            .entry(chat_id.to_owned())
            .or_insert_with(|| SessionState::new(chat_id.to_owned()));
        session.subscribers.insert(client_id);

        let result = AttachSessionResult {
            chat_id: session.chat_id.clone(),
            active: session.active,
            turn_id: session.turn_id.clone(),
            agent: session.agent.clone(),
            model: session.model.clone(),
            replayed: if replay {
                session.buffer.iter().cloned().collect()
            } else {
                Vec::new()
            },
            pending_approvals: session.pending_approvals.values().cloned().collect(),
            dropped_count: session.dropped_count,
            snapshot: session
                .accumulator
                .has_data()
                .then(|| session.accumulator.snapshot()),
        };
        let parked_reqs: Vec<Vec<u8>> = session
            .pending_host_reqs
            .values()
            .map(|r| r.frame.clone())
            .collect();
        let payload = serde_json::to_value(result).unwrap_or_else(|_| json!({}));
        let frame = encode_frame(&Envelope::ok_res(req_id, payload));

        let mut delivered = match st.clients.get(&client_id) {
            Some(slot) => deliver(slot, frame),
            None => false,
        };
        if delivered {
            for req_frame in parked_reqs {
                let ok = match st.clients.get(&client_id) {
                    Some(slot) => deliver(slot, req_frame),
                    None => false,
                };
                if !ok {
                    delivered = false;
                    break;
                }
            }
        }
        if !delivered {
            st.drop_dead_clients(&[client_id]);
        }
        delivered
    }

    /// Unsubscribes `client_id` from `chat_id` without interrupting any active turn.
    pub fn detach_session(&self, client_id: u64, chat_id: &str) -> DetachSessionResult {
        let mut st = lock(&self.state);
        let (detached, active, should_prune) = match st.sessions.get_mut(chat_id) {
            Some(session) => {
                let detached = session.subscribers.remove(&client_id);
                let active = session.active;
                let prunable = session.is_prunable();
                (detached, active, prunable)
            }
            None => (false, false, false),
        };
        if should_prune {
            st.sessions.remove(chat_id);
        }
        DetachSessionResult {
            chat_id: chat_id.to_owned(),
            detached,
            active,
        }
    }

    /// Rewrites a client `cmd` line so its `id` is namespaced by `client`
    /// (`clankerd-c<client>:<id>`); the matching `res` is routed back to that
    /// client only, with the original id restored. Lines without an id pass through.
    pub fn tag_command(client: u64, line: String) -> Vec<u8> {
        let mut bytes = match serde_json::from_str::<Value>(&line) {
            Ok(mut value) => match value.get("id").and_then(Value::as_str) {
                Some(id) => {
                    let tagged = format!("{CLIENT_TAG_PREFIX}{client}:{id}");
                    value["id"] = Value::String(tagged);
                    serde_json::to_vec(&value).unwrap_or_else(|_| line.into_bytes())
                }
                None => line.into_bytes(),
            },
            Err(_) => line.into_bytes(),
        };
        bytes.push(b'\n');
        bytes
    }

    /// Routes one line written by the multiplexer: probe answers are consumed,
    /// tagged `res` frames go back to their client, `event` frames update
    /// per-chat session state and fan out to subscribers, and other frames
    /// broadcast to connected clients.
    pub fn route_outbound(&self, line: String) {
        if let Ok(env) = serde_json::from_str::<Envelope>(&line) {
            match env {
                Envelope::Res {
                    id,
                    ok,
                    result,
                    error,
                    ..
                } => {
                    if id.starts_with(PROBE_ID_PREFIX) {
                        let pids = result
                            .as_ref()
                            .and_then(|r| r.get("pids"))
                            .and_then(Value::as_array)
                            .map_or(0, Vec::len);
                        self.record_probe_answer(ok, pids);
                        return;
                    }
                    if let Some((client, original)) = untag(&id) {
                        let untagged = Envelope::Res {
                            v: clanker_protocol::PROTOCOL_VERSION,
                            id: original.to_owned(),
                            ok,
                            result,
                            error,
                        };
                        let frame = encode_frame(&untagged);
                        self.send_to(client, frame);
                        return;
                    }
                }
                Envelope::Event {
                    ref chat_id,
                    ref turn_id,
                    ref event,
                    ..
                } => {
                    let mut frame = line.into_bytes();
                    frame.push(b'\n');
                    let now = Instant::now();
                    let flush_job = {
                        let mut st = lock(&self.state);
                        let is_new = !st.sessions.contains_key(chat_id);
                        let session = st
                            .sessions
                            .entry(chat_id.clone())
                            .or_insert_with(|| SessionState::new(chat_id.clone()));

                        if let Some(tid) = turn_id {
                            session.turn_id = Some(tid.clone());
                        }
                        let (ev_agent, ev_model) = event_agent_and_model(event);
                        if let Some(a) = ev_agent {
                            if session.agent.is_none() {
                                session.agent = Some(a.to_owned());
                            }
                        }
                        if let Some(m) = ev_model {
                            session.model = Some(m.to_owned());
                        }

                        session.accumulator.apply(event);

                        let is_turn_complete = matches!(event, StreamEvent::TurnComplete(_));
                        match event {
                            StreamEvent::ApprovalRequired(payload) => {
                                if is_new {
                                    session.active = true;
                                }
                                session.settled_approvals.remove(&payload.action_id);
                                session
                                    .pending_approvals
                                    .insert(payload.action_id.clone(), env.clone());
                            }
                            StreamEvent::ApprovalCancelled { action_id, .. } => {
                                session.pending_approvals.remove(action_id);
                            }
                            StreamEvent::TurnComplete(_) => {
                                session.active = false;
                                session.pending_approvals.clear();
                            }
                            _ => {
                                if is_new {
                                    session.active = true;
                                }
                            }
                        }

                        let cid = chat_id.clone();
                        session.push_event(env);
                        let subscribers: Vec<u64> = session.subscribers.iter().copied().collect();

                        // Detached durable write-through when no UI client is attached.
                        let job = if subscribers.is_empty() {
                            if let Some(dir) = session.session_dir.clone() {
                                let checkpoint_due = session.accumulator.is_dirty()
                                    && session.last_checkpoint.is_none_or(|t| {
                                        now.saturating_duration_since(t)
                                            >= DETACHED_CHECKPOINT_INTERVAL
                                    });
                                if is_turn_complete || checkpoint_due {
                                    let snap = session.accumulator.snapshot();
                                    session.accumulator.mark_flushed();
                                    session.last_checkpoint = Some(now);
                                    Some((dir, cid, snap))
                                } else {
                                    None
                                }
                            } else {
                                None
                            }
                        } else {
                            None
                        };

                        if is_turn_complete || is_new {
                            st.last_active_change = now;
                        }
                        st.deliver_to_subscribers(&subscribers, &frame);
                        job
                    };
                    if let Some((session_dir, cid, snap)) = flush_job {
                        self.journal.enqueue(session_dir, cid, snap);
                    }
                    return;
                }
                Envelope::Req {
                    ref id,
                    ref chat_id,
                    ref method,
                    ..
                } => {
                    let mut frame = line.into_bytes();
                    frame.push(b'\n');
                    let synth_reply = {
                        let mut st = lock(&self.state);
                        let delivered = if st.clients.is_empty() {
                            0
                        } else {
                            let targets: Option<Vec<u64>> = chat_id
                                .as_deref()
                                .and_then(|cid| st.sessions.get(cid))
                                .filter(|s| !s.subscribers.is_empty())
                                .map(|s| s.subscribers.iter().copied().collect());
                            match targets {
                                Some(subs) => {
                                    let n = st.deliver_to_subscribers(&subs, &frame);
                                    if n == 0 && !st.clients.is_empty() {
                                        st.broadcast_all(&frame)
                                    } else {
                                        n
                                    }
                                }
                                None => st.broadcast_all(&frame),
                            }
                        };
                        if delivered == 0 {
                            if method == METHOD_AGY_TRAJECTORY_READ {
                                Some(no_host_client_frame(id))
                            } else {
                                let parked = PendingHostReq {
                                    id: id.clone(),
                                    frame,
                                    parked_at: Instant::now(),
                                };
                                match chat_id.as_deref().filter(|s| !s.trim().is_empty()) {
                                    Some(cid) => {
                                        let session = st
                                            .sessions
                                            .entry(cid.to_owned())
                                            .or_insert_with(|| SessionState::new(cid.to_owned()));
                                        session.pending_host_reqs.insert(id.clone(), parked);
                                    }
                                    None => {
                                        st.orphan_pending_host_reqs.insert(id.clone(), parked);
                                    }
                                }
                                None
                            }
                        } else {
                            None
                        }
                    };
                    if let Some(reply_bytes) = synth_reply {
                        self.send_to_mux(reply_bytes);
                    }
                    return;
                }
                Envelope::Cmd { .. } => {}
            }
        }

        let mut frame = line.into_bytes();
        frame.push(b'\n');
        self.broadcast(frame);
    }

    fn send_to_mux(&self, frame: Vec<u8>) {
        if let Some(tx) = &self.mux_tx {
            let _ = tx.send(MuxInput::Data(frame));
        }
    }

    /// Sweeps parked host capability requests that waited longer than `timeout`
    /// with no client answering, synthesizing `NO_HOST_CLIENT` responses into
    /// `mux_tx` so detached turns never hang indefinitely.
    pub fn sweep_expired_host_reqs(&self, now: Instant, timeout: Duration) -> usize {
        let expired_ids: Vec<String> = {
            let mut st = lock(&self.state);
            let mut expired = Vec::new();
            st.orphan_pending_host_reqs.retain(|_, req| {
                if now.saturating_duration_since(req.parked_at) >= timeout {
                    expired.push(req.id.clone());
                    false
                } else {
                    true
                }
            });
            for session in st.sessions.values_mut() {
                session.pending_host_reqs.retain(|_, req| {
                    if now.saturating_duration_since(req.parked_at) >= timeout {
                        expired.push(req.id.clone());
                        false
                    } else {
                        true
                    }
                });
            }
            expired
        };
        let count = expired_ids.len();
        for id in expired_ids {
            self.send_to_mux(no_host_client_frame(&id));
        }
        count
    }

    /// Flushes any detached sessions whose accumulated turn state is dirty and
    /// due for a periodic checkpoint.
    pub fn flush_due_checkpoints(&self, now: Instant) {
        let jobs: Vec<(String, String, TurnSnapshot)> = {
            let mut st = lock(&self.state);
            let mut out = Vec::new();
            for session in st.sessions.values_mut() {
                if !session.subscribers.is_empty() || !session.accumulator.is_dirty() {
                    continue;
                }
                let Some(dir) = session.session_dir.clone() else {
                    continue;
                };
                if session.last_checkpoint.is_some_and(|t| {
                    now.saturating_duration_since(t) < DETACHED_CHECKPOINT_INTERVAL
                }) {
                    continue;
                }
                let snap = session.accumulator.snapshot();
                session.accumulator.mark_flushed();
                session.last_checkpoint = Some(now);
                out.push((dir, session.chat_id.clone(), snap));
            }
            out
        };
        for (dir, cid, snap) in jobs {
            self.journal.enqueue(dir, cid, snap);
        }
    }

    /// Advances the drain-and-recycle state machine once `clankerd/drain` has
    /// been called: exits immediately once zero sessions are active AND a fresh
    /// `active_pids` probe reports `0`, without waiting for the idle timeout.
    pub fn drain_poll(&self, now: Instant, drain_started_at: Instant) -> DrainPoll {
        let mut st = lock(&self.state);
        if st.sessions.values().any(|s| s.active) {
            return DrainPoll::Waiting;
        }
        let since = drain_started_at.max(st.last_active_change);
        let fresh_zero = matches!(
            st.probe_answer,
            Some((at, 0)) if at >= since && now.saturating_duration_since(at) <= PROBE_FRESHNESS
        );
        if fresh_zero {
            return DrainPoll::Drained;
        }
        if st
            .probe_sent
            .is_none_or(|t| t < since || now.saturating_duration_since(t) >= PROBE_INTERVAL)
        {
            st.probe_seq += 1;
            st.probe_sent = Some(now);
            let frame = format!(
                r#"{{"v":1,"kind":"cmd","id":"{PROBE_ID_PREFIX}{}","command":{{"type":"active_pids"}}}}"#,
                st.probe_seq
            );
            let mut bytes = frame.into_bytes();
            bytes.push(b'\n');
            return DrainPoll::Probe(bytes);
        }
        DrainPoll::Waiting
    }

    fn send_to(&self, client: u64, frame: Vec<u8>) {
        let mut st = lock(&self.state);
        let alive = match st.clients.get(&client) {
            Some(slot) => deliver(slot, frame),
            None => return,
        };
        if !alive {
            st.drop_dead_clients(&[client]);
        }
    }

    fn broadcast(&self, frame: Vec<u8>) {
        let mut st = lock(&self.state);
        st.broadcast_all(&frame);
    }

    fn record_probe_answer(&self, ok: bool, pids: usize) {
        let mut st = lock(&self.state);
        let now = Instant::now();
        // A failed probe is treated as "busy" so we never shut down on an error.
        let busy = if ok { pids } else { usize::MAX };
        st.probe_answer = Some((now, busy));
        if busy > 0 {
            st.idle_since = now;
        }
    }

    /// Advances the idle state machine. Idle means: no authenticated client and
    /// a fresh `active_pids` answer reporting no children, continuously for `timeout`.
    pub fn idle_poll(&self, now: Instant, timeout: Duration) -> IdlePoll {
        let mut st = lock(&self.state);
        if !st.clients.is_empty() {
            st.idle_since = now;
            return IdlePoll::Busy;
        }
        let idle_for = now.saturating_duration_since(st.idle_since);
        let fresh_zero = matches!(
            st.probe_answer,
            Some((at, 0)) if at >= st.idle_since && now.saturating_duration_since(at) <= PROBE_FRESHNESS
        );
        if idle_for >= timeout && fresh_zero {
            return IdlePoll::Idle;
        }
        if st
            .probe_sent
            .is_none_or(|t| now.saturating_duration_since(t) >= PROBE_INTERVAL)
        {
            st.probe_seq += 1;
            st.probe_sent = Some(now);
            let frame = format!(
                r#"{{"v":1,"kind":"cmd","id":"{PROBE_ID_PREFIX}{}","command":{{"type":"active_pids"}}}}"#,
                st.probe_seq
            );
            let mut bytes = frame.into_bytes();
            bytes.push(b'\n');
            return IdlePoll::Probe(bytes);
        }
        IdlePoll::Busy
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clanker_protocol::events::{ApprovalRequiredPayload, TurnCompletePayload};
    use std::sync::mpsc;

    fn register_mock(hub: &Hub) -> (u64, mpsc::Receiver<Vec<u8>>) {
        let (tx, rx) = mpsc::sync_channel(64);
        let id = hub.register_slot(tx, None);
        (id, rx)
    }

    fn decode(frame: Vec<u8>) -> Envelope {
        serde_json::from_slice(&frame).expect("valid envelope")
    }

    #[test]
    fn channel_reader_streams_chunks_then_eof() {
        let (tx, rx) = mpsc::channel();
        tx.send(MuxInput::Data(b"abc".to_vec())).unwrap();
        tx.send(MuxInput::Data(b"de\n".to_vec())).unwrap();
        tx.send(MuxInput::Eof).unwrap();
        tx.send(MuxInput::Data(b"ignored".to_vec())).unwrap();
        let mut out = String::new();
        ChannelReader::new(rx).read_to_string(&mut out).unwrap();
        assert_eq!(out, "abcde\n");
    }

    #[test]
    fn probe_frames_are_valid_commands_and_answers_are_swallowed() {
        let hub = Hub::new();
        let start = Instant::now();
        let IdlePoll::Probe(frame) = hub.idle_poll(start, Duration::from_millis(100)) else {
            panic!("expected a probe");
        };
        let env: Envelope = serde_json::from_slice(&frame).unwrap();
        assert!(matches!(env, Envelope::Cmd { id: Some(ref id), .. } if id == "clankerd:probe:1"));
        assert_eq!(
            hub.idle_poll(start + Duration::from_millis(10), Duration::ZERO),
            IdlePoll::Busy
        );

        hub.route_outbound(
            r#"{"v":1,"kind":"res","id":"clankerd:probe:1","ok":true,"result":{"pids":[42]}}"#
                .into(),
        );
        assert_ne!(
            hub.idle_poll(Instant::now(), Duration::ZERO),
            IdlePoll::Idle
        );

        hub.route_outbound(
            r#"{"v":1,"kind":"res","id":"clankerd:probe:2","ok":true,"result":{"pids":[]}}"#.into(),
        );
        assert_eq!(
            hub.idle_poll(Instant::now(), Duration::ZERO),
            IdlePoll::Idle
        );
    }

    #[test]
    fn command_ids_round_trip_to_their_client_only() {
        let tagged = Hub::tag_command(
            7,
            r#"{"v":1,"kind":"cmd","id":"q1","command":{"type":"active_pids"}}"#.into(),
        );
        let value: Value = serde_json::from_slice(&tagged).unwrap();
        assert_eq!(value["id"], "clankerd-c7:q1");
        assert_eq!(untag("clankerd-c7:q1"), Some((7, "q1")));
        assert_eq!(
            untag("clankerd-c7:clankerd-c2:x"),
            Some((7, "clankerd-c2:x"))
        );
        assert_eq!(untag("q1"), None);
        assert_eq!(untag("clankerd-cX:q1"), None);
        let raw = r#"{"v":1,"kind":"cmd","chatId":"c","command":{"type":"dispose_chat"}}"#;
        assert_eq!(
            Hub::tag_command(1, raw.into()),
            format!("{raw}\n").into_bytes()
        );
    }

    #[test]
    fn idle_requires_the_full_timeout() {
        let hub = Hub::new();
        hub.route_outbound(
            r#"{"v":1,"kind":"res","id":"clankerd:probe:9","ok":true,"result":{"pids":[]}}"#.into(),
        );
        assert_ne!(
            hub.idle_poll(Instant::now(), Duration::from_secs(60)),
            IdlePoll::Idle
        );
    }

    #[test]
    fn failed_probe_counts_as_busy() {
        let hub = Hub::new();
        hub.route_outbound(r#"{"v":1,"kind":"res","id":"clankerd:probe:1","ok":false,"error":{"code":"X","message":"m"}}"#.into());
        assert_ne!(
            hub.idle_poll(Instant::now(), Duration::ZERO),
            IdlePoll::Idle
        );
    }

    #[test]
    fn attach_replays_ring_buffer_and_live_broadcasts_after_disconnect() {
        let hub = SessionHub::new();
        let (c1, rx1) = register_mock(&hub);
        let (c2, rx2) = register_mock(&hub);

        hub.note_start_turn(c1, "chat-1", Some("turn-1"), "claude", Some("sonnet"), None);
        let ev1 = Envelope::event(
            "chat-1",
            Some("turn-1".into()),
            StreamEvent::Delta {
                text: "hello ".into(),
                model: Some("sonnet".into()),
                agent: Some("claude".into()),
                agy_quota_error: None,
                extra: BTreeMap::new(),
            },
        );
        hub.route_outbound(serde_json::to_string(&ev1).unwrap());

        // Client 1 receives ev1; Client 2 is not subscribed yet so receives nothing.
        assert_eq!(decode(rx1.try_recv().unwrap()), ev1);
        assert!(rx2.try_recv().is_err());

        // Client 2 lists sessions and attaches with replay=true.
        let sessions = hub.list_sessions();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].chat_id, "chat-1");
        assert!(sessions[0].active);
        assert_eq!(sessions[0].subscribers, 1);
        assert_eq!(sessions[0].buffered_events, 1);

        assert!(hub.attach_session_and_reply(c2, "att-1".into(), "chat-1", true));
        let Envelope::Res {
            id,
            ok: true,
            result: Some(val),
            ..
        } = decode(rx2.try_recv().unwrap())
        else {
            panic!("expected attach ok_res");
        };
        assert_eq!(id, "att-1");
        let attached: AttachSessionResult = serde_json::from_value(val).unwrap();
        assert!(attached.active);
        assert_eq!(attached.turn_id.as_deref(), Some("turn-1"));
        assert_eq!(attached.replayed, vec![ev1.clone()]);
        assert!(attached.pending_approvals.is_empty());

        // Client 1 disconnects mid-turn; Client 2 still gets live events through TurnComplete.
        hub.unregister(c1);
        let ev2 = Envelope::event(
            "chat-1",
            Some("turn-1".into()),
            StreamEvent::TurnComplete(Box::new(TurnCompletePayload {
                agent: Some("claude".into()),
                ..TurnCompletePayload::default()
            })),
        );
        hub.route_outbound(serde_json::to_string(&ev2).unwrap());
        assert_eq!(decode(rx2.try_recv().unwrap()), ev2);

        let sessions = hub.list_sessions();
        assert!(!sessions[0].active);
        assert_eq!(sessions[0].subscribers, 1);
        assert_eq!(sessions[0].buffered_events, 2);

        // Detach does not drop the buffered turn replay.
        let det = hub.detach_session(c2, "chat-1");
        assert!(det.detached);
        assert!(!det.active);
        assert_eq!(hub.list_sessions()[0].subscribers, 0);
    }

    #[test]
    fn buffer_is_bounded_to_session_buffer_limit() {
        let hub = SessionHub::new();
        let (c1, _rx1) = register_mock(&hub);
        hub.note_start_turn(c1, "chat-ring", Some("t1"), "claude", None, None);

        for i in 0..(SESSION_BUFFER_LIMIT + 25) {
            let ev = Envelope::event(
                "chat-ring",
                Some("t1".into()),
                StreamEvent::Delta {
                    text: format!("chunk-{i}"),
                    model: None,
                    agent: Some("claude".into()),
                    agy_quota_error: None,
                    extra: BTreeMap::new(),
                },
            );
            hub.route_outbound(serde_json::to_string(&ev).unwrap());
        }

        let (c2, rx2) = register_mock(&hub);
        assert!(hub.attach_session_and_reply(c2, "att".into(), "chat-ring", true));
        let Envelope::Res {
            result: Some(val), ..
        } = decode(rx2.try_recv().unwrap())
        else {
            panic!("expected attach res");
        };
        let attached: AttachSessionResult = serde_json::from_value(val).unwrap();
        assert_eq!(attached.replayed.len(), SESSION_BUFFER_LIMIT);
        assert_eq!(attached.dropped_count, 25);
        assert!(attached.snapshot.is_some());
        let first_text = match &attached.replayed[0] {
            Envelope::Event {
                event: StreamEvent::Delta { text, .. },
                ..
            } => text.as_str(),
            other => panic!("unexpected {other:?}"),
        };
        assert_eq!(first_text, "chunk-25");
    }

    #[test]
    fn approval_settlement_clears_pending_broadcasts_and_prevents_double_answer() {
        let hub = SessionHub::new();
        let (c1, rx1) = register_mock(&hub);
        let (c2, rx2) = register_mock(&hub);

        hub.note_start_turn(c1, "chat-ap", Some("t1"), "claude", None, None);
        assert!(hub.attach_session_and_reply(c2, "a2".into(), "chat-ap", true));
        let _ = rx2.try_recv().unwrap(); // attach res

        let approval_ev = Envelope::event(
            "chat-ap",
            Some("t1".into()),
            StreamEvent::ApprovalRequired(Box::new(ApprovalRequiredPayload {
                action_id: "act-42".into(),
                tool: Some("Bash".into()),
                agent: Some("claude".into()),
                ..ApprovalRequiredPayload::default()
            })),
        );
        hub.route_outbound(serde_json::to_string(&approval_ev).unwrap());
        assert_eq!(decode(rx1.try_recv().unwrap()), approval_ev);
        assert_eq!(decode(rx2.try_recv().unwrap()), approval_ev);
        assert_eq!(hub.list_sessions()[0].pending_approvals, 1);

        let reply_cmd = RespondApprovalCommand {
            action_id: "act-42".into(),
            option_id: None,
            outcome: None,
            approved: Some(true),
            always: Some(false),
        };
        assert_eq!(
            hub.note_approval_response(c2, Some("chat-ap"), &reply_cmd),
            ApprovalDisposition::Forward
        );
        assert_eq!(hub.list_sessions()[0].pending_approvals, 0);

        // Both clients receive the settlement event (`approval_cancelled` with settled=true).
        for rx in [&rx1, &rx2] {
            match decode(rx.try_recv().unwrap()) {
                Envelope::Event {
                    chat_id,
                    event:
                        StreamEvent::ApprovalCancelled {
                            action_id, extra, ..
                        },
                    ..
                } => {
                    assert_eq!(chat_id, "chat-ap");
                    assert_eq!(action_id, "act-42");
                    assert_eq!(extra.get("settled"), Some(&Value::Bool(true)));
                    assert_eq!(extra.get("approved"), Some(&Value::Bool(true)));
                }
                other => panic!("expected settlement event, got {other:?}"),
            }
        }

        // A second answer from Client 1 is absorbed and never double-forwarded.
        assert_eq!(
            hub.note_approval_response(c1, Some("chat-ap"), &reply_cmd),
            ApprovalDisposition::AlreadySettled
        );
    }

    #[test]
    fn agy_trajectory_read_with_zero_clients_synthesizes_no_host_client_immediately() {
        let (mux_tx, mux_rx) = mpsc::channel();
        let hub = SessionHub::with_mux_tx(mux_tx);

        let req = Envelope::req(
            "agy-thoughts-1",
            Some("chat-gem".into()),
            Some("turn-1".into()),
            METHOD_AGY_TRAJECTORY_READ,
            json!({ "mode": "thoughts", "conversationId": "conv-1" }),
        );
        hub.route_outbound(serde_json::to_string(&req).unwrap());

        let MuxInput::Data(bytes) = mux_rx.try_recv().expect("synthetic NO_HOST_CLIENT reply")
        else {
            panic!("expected MuxInput::Data");
        };
        let env = decode(bytes);
        match env {
            Envelope::Res {
                id,
                ok: false,
                error: Some(err),
                ..
            } => {
                assert_eq!(id, "agy-thoughts-1");
                assert_eq!(err.code, ERR_NO_HOST_CLIENT);
            }
            other => panic!("expected NO_HOST_CLIENT err_res, got {other:?}"),
        }
    }

    #[test]
    fn non_agy_host_req_parks_replays_on_attach_and_sweeps_on_timeout() {
        let (mux_tx, mux_rx) = mpsc::channel();
        let hub = SessionHub::with_mux_tx(mux_tx);

        // 1. Park a non-agy request while 0 clients are connected; nothing sent to mux yet.
        let req1 = Envelope::req(
            "cap-fs-1",
            Some("chat-cap".into()),
            Some("turn-1".into()),
            "fs/read_text_file",
            json!({ "path": "/tmp/a.txt" }),
        );
        hub.route_outbound(serde_json::to_string(&req1).unwrap());
        assert!(mux_rx.try_recv().is_err(), "non-agy req must be parked");

        // 2. Client attaches and receives attach_session res + replayed req1.
        let (c1, rx1) = register_mock(&hub);
        assert!(hub.attach_session_and_reply(c1, "att-cap".into(), "chat-cap", true));
        let _att_res = decode(rx1.try_recv().unwrap());
        let replayed_req = decode(rx1.try_recv().expect("parked req must replay on attach"));
        assert_eq!(replayed_req, req1);

        // Clearing on host response prevents timeout sweep from firing.
        hub.note_host_response("cap-fs-1");
        assert_eq!(
            hub.sweep_expired_host_reqs(Instant::now() + Duration::from_secs(60), HOST_REQ_TIMEOUT),
            0
        );
        assert!(mux_rx.try_recv().is_err());

        // 3. Disconnect all clients, park another req, and verify timeout sweep synthesizes NO_HOST_CLIENT.
        hub.unregister(c1);
        let req2 = Envelope::req(
            "cap-term-2",
            Some("chat-cap".into()),
            Some("turn-1".into()),
            "terminal/create",
            json!({ "command": "ls" }),
        );
        hub.route_outbound(serde_json::to_string(&req2).unwrap());
        assert!(mux_rx.try_recv().is_err());

        assert_eq!(
            hub.sweep_expired_host_reqs(Instant::now() + Duration::from_secs(16), HOST_REQ_TIMEOUT),
            1
        );
        let MuxInput::Data(bytes) = mux_rx
            .try_recv()
            .expect("expired req must synthesize reply")
        else {
            panic!("expected MuxInput::Data");
        };
        match decode(bytes) {
            Envelope::Res {
                id,
                ok: false,
                error: Some(err),
                ..
            } => {
                assert_eq!(id, "cap-term-2");
                assert_eq!(err.code, ERR_NO_HOST_CLIENT);
            }
            other => panic!("expected NO_HOST_CLIENT err_res, got {other:?}"),
        }
    }

    #[test]
    fn drain_poll_waits_for_active_turn_then_exits_after_fresh_zero_probe() {
        let hub = SessionHub::new();
        let (c1, _rx1) = register_mock(&hub);
        hub.note_start_turn(c1, "chat-d", Some("t1"), "claude", None, None);

        let drain_at = Instant::now();
        // While a turn is active, drain_poll stays Waiting even with a stale zero probe.
        assert_eq!(hub.drain_poll(drain_at, drain_at), DrainPoll::Waiting);

        // Complete the turn: now drain_poll immediately requests a fresh active_pids probe
        // even though c1 is still connected.
        let done = Envelope::event(
            "chat-d",
            Some("t1".into()),
            StreamEvent::TurnComplete(Box::default()),
        );
        hub.route_outbound(serde_json::to_string(&done).unwrap());
        assert!(matches!(
            hub.drain_poll(Instant::now(), drain_at),
            DrainPoll::Probe(_)
        ));

        // Fresh non-zero PIDs keep it waiting; fresh zero PIDs trigger Drained immediately.
        hub.route_outbound(
            r#"{"v":1,"kind":"res","id":"clankerd:probe:1","ok":true,"result":{"pids":[123]}}"#
                .into(),
        );
        assert_eq!(hub.drain_poll(Instant::now(), drain_at), DrainPoll::Waiting);

        hub.route_outbound(
            r#"{"v":1,"kind":"res","id":"clankerd:probe:2","ok":true,"result":{"pids":[]}}"#.into(),
        );
        assert_eq!(hub.drain_poll(Instant::now(), drain_at), DrainPoll::Drained);
    }
}
