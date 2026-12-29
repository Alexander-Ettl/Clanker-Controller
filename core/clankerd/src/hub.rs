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
use std::sync::mpsc::{self, Receiver, Sender, SyncSender, TrySendError};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, Weak};
use std::thread;
use std::time::{Duration, Instant};

use clanker_protocol::{
    Command, DaemonQueueDispatch, DaemonQueuedTurn, Envelope, NdjsonFramer, QueueStateResult,
    QueueSyncParams, RespondApprovalCommand, RpcError, StartTurnCommand, StopReason, StreamEvent,
    METHOD_AGY_TRAJECTORY_READ,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::acp_host::{self, AcpHostManager};
use crate::hub_chats::{self, HubChats};
use crate::routine_orchestrator::RoutineOrchestrator;
use crate::transport::Conn;
use crate::turn_journal::{
    JournalOp, TurnAccumulator, TurnJournalWriter, TurnSnapshot, DETACHED_CHECKPOINT_INTERVAL,
};

pub const CLIENT_QUEUE_FRAMES: usize = 4096;
pub const SESSION_BUFFER_LIMIT: usize = 2048;
/// How long a parked non-`agy_trajectory_read` host capability request waits
/// for a UI client to reconnect before synthesizing `NO_HOST_CLIENT`.
pub const HOST_REQ_TIMEOUT: Duration = Duration::from_secs(15);
pub const ERR_NO_HOST_CLIENT: &str = "NO_HOST_CLIENT";
pub const PROBE_ID_PREFIX: &str = "clankerd:probe:";
pub const CLIENT_TAG_PREFIX: &str = "clankerd-c";
pub const QUEUE_CMD_ID_PREFIX: &str = "clankerd-q:";
/// Prefix of daemon-initiated `clanker/ctl.forward` requests to attached UI clients.
pub const CTL_FORWARD_ID_PREFIX: &str = "clankerd-ctl:";
/// Prefix of daemon fire-and-forget notification requests (`clanker/routine.update`, etc.).
pub const NOTIFY_ID_PREFIX: &str = "clankerd-notify:";
/// Prefix of daemon-initiated routine lane `StartTurn` command ids.
pub const ROUTINE_CMD_ID_PREFIX: &str = "clankerd-rtn:";
const MAX_DISPATCHED_IDS_HISTORY: usize = 256;
const RELEASE_WARM: &str = r#"{"v":1,"kind":"cmd","command":{"type":"release_idle_warm"}}"#;
const PROBE_INTERVAL: Duration = Duration::from_millis(250);
const PROBE_FRESHNESS: Duration = Duration::from_secs(1);

pub(crate) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_queue_id: Option<String>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_queue_id: Option<String>,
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
    Forward,
    /// Another client already settled this `action_id`; do not double-forward.
    AlreadySettled,
}

#[derive(Debug, Clone)]
struct PendingHostReq {
    id: String,
    frame: Arc<Vec<u8>>,
    parked_at: Instant,
}

struct PendingDaemonHostReq {
    chat_id: Option<String>,
    frame: Arc<Vec<u8>>,
    reply_tx: Sender<Result<Value, RpcError>>,
    delivered_to: Option<u64>,
}

enum DeliveryTargets {
    Empty,
    Single(u64),
    Many(Vec<u64>),
}

impl DeliveryTargets {
    fn from_set(set: &BTreeSet<u64>) -> Self {
        match set.len() {
            0 => Self::Empty,
            1 => Self::Single(*set.iter().next().unwrap()),
            _ => Self::Many(set.iter().copied().collect()),
        }
    }

    fn is_empty(&self) -> bool {
        matches!(self, Self::Empty)
    }
}

#[derive(Debug, Clone, Default)]
struct DaemonChatQueue {
    session_dir: Option<String>,
    paused: bool,
    order: Vec<String>,
    turns: Vec<DaemonQueuedTurn>,
    dispatched_ids: Vec<String>,
}

impl DaemonChatQueue {
    fn to_result(&self, chat_id: &str, active_queue_id: Option<String>) -> QueueStateResult {
        QueueStateResult {
            chat_id: chat_id.to_owned(),
            paused: self.paused,
            order: self.order.clone(),
            turns: self.turns.clone(),
            dispatched_ids: self.dispatched_ids.clone(),
            active_queue_id,
        }
    }

    fn record_dispatched(&mut self, id: String) {
        if !self.dispatched_ids.contains(&id) {
            self.dispatched_ids.push(id);
            if self.dispatched_ids.len() > MAX_DISPATCHED_IDS_HISTORY {
                let overflow = self.dispatched_ids.len() - MAX_DISPATCHED_IDS_HISTORY;
                self.dispatched_ids.drain(..overflow);
            }
        }
    }
}

#[derive(Debug, Clone)]
struct SessionState {
    chat_id: String,
    active: bool,
    turn_id: Option<String>,
    agent: Option<String>,
    model: Option<String>,
    cwd: Option<String>,
    workspace_roots: Vec<String>,
    last_session_id: Option<String>,
    active_queue_id: Option<String>,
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
            cwd: None,
            workspace_roots: Vec::new(),
            last_session_id: None,
            active_queue_id: None,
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
            active_queue_id: self.active_queue_id.clone(),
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
            && self.active_queue_id.is_none()
    }
}

struct ClientSlot {
    tx: SyncSender<Vec<u8>>,
    conn: Option<Conn>,
}

/// Queues `frame` for a client; returns `false` if the client must be dropped.
fn deliver(slot: &ClientSlot, frame: Vec<u8>) -> bool {
    deliver_with_policy(slot, frame, false)
}

/// Queues `frame` for a client. When `droppable` is true (e.g. high-volume transient
/// `tool_progress` chunks), a full outbound buffer drops only this frame instead of
/// tearing down the entire shared daemon connection and every active chat on it.
fn deliver_with_policy(slot: &ClientSlot, frame: Vec<u8>, droppable: bool) -> bool {
    match slot.tx.try_send(frame) {
        Ok(()) => true,
        Err(TrySendError::Full(_)) if droppable => true,
        Err(TrySendError::Full(_)) => {
            clanker_core::log_line!("clankerd: dropping client that stopped reading");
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
    queues: BTreeMap<String, DaemonChatQueue>,
    queue_cmd_seq: u64,
    pending_queue_cmds: HashMap<String, String>,
    ctl_req_seq: u64,
    notify_seq: u64,
    pending_daemon_host_reqs: BTreeMap<String, PendingDaemonHostReq>,
    orphan_pending_host_reqs: BTreeMap<String, PendingHostReq>,
    next_client: u64,
    idle_since: Instant,
    last_active_change: Instant,
    probe_seq: u64,
    probe_sent: Option<Instant>,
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
        for req in self.pending_daemon_host_reqs.values_mut() {
            if req.delivered_to.is_some_and(|cid| dead.contains(&cid)) {
                req.delivered_to = None;
            }
        }
    }

    /// Delivers any undelivered daemon-originated host requests (e.g. `clanker/ctl.forward`)
    /// to a connected UI client, preferring a subscriber of `req.chat_id` when available.
    fn redeliver_pending_daemon_host_reqs(&mut self) {
        if self.clients.is_empty() {
            return;
        }
        let mut dead = Vec::new();
        let req_keys: Vec<String> = self
            .pending_daemon_host_reqs
            .iter()
            .filter(|(_, r)| r.delivered_to.is_none())
            .map(|(k, _)| k.clone())
            .collect();
        for key in req_keys {
            let Some(chat_id) = self
                .pending_daemon_host_reqs
                .get(&key)
                .and_then(|r| r.chat_id.clone())
            else {
                let frame = Arc::clone(&self.pending_daemon_host_reqs[&key].frame);
                let mut sent_to = None;
                let client_ids: Vec<u64> = self.clients.keys().copied().collect();
                for cid in client_ids {
                    if let Some(slot) = self.clients.get(&cid) {
                        if deliver(slot, (*frame).clone()) {
                            sent_to = Some(cid);
                            break;
                        } else {
                            dead.push(cid);
                        }
                    }
                }
                if let Some(req) = self.pending_daemon_host_reqs.get_mut(&key) {
                    req.delivered_to = sent_to;
                }
                continue;
            };

            let frame = Arc::clone(&self.pending_daemon_host_reqs[&key].frame);
            let mut candidates: Vec<u64> = self
                .sessions
                .get(&chat_id)
                .map(|s| s.subscribers.iter().copied().collect())
                .unwrap_or_default();
            for &cid in self.clients.keys() {
                if !candidates.contains(&cid) {
                    candidates.push(cid);
                }
            }
            let mut sent_to = None;
            for cid in candidates {
                if let Some(slot) = self.clients.get(&cid) {
                    if deliver(slot, (*frame).clone()) {
                        sent_to = Some(cid);
                        break;
                    } else {
                        dead.push(cid);
                    }
                }
            }
            if let Some(req) = self.pending_daemon_host_reqs.get_mut(&key) {
                req.delivered_to = sent_to;
            }
        }
        self.drop_dead_clients(&dead);
    }

    fn deliver_to_targets(&mut self, targets: DeliveryTargets, frame: Vec<u8>) -> usize {
        self.deliver_to_targets_policy(targets, frame, false)
    }

    fn deliver_to_targets_policy(
        &mut self,
        targets: DeliveryTargets,
        frame: Vec<u8>,
        droppable: bool,
    ) -> usize {
        match targets {
            DeliveryTargets::Empty => 0,
            DeliveryTargets::Single(client_id) => {
                let delivered = match self.clients.get(&client_id) {
                    Some(slot) => deliver_with_policy(slot, frame, droppable),
                    None => false,
                };
                if delivered {
                    1
                } else {
                    self.drop_dead_clients(&[client_id]);
                    0
                }
            }
            DeliveryTargets::Many(subscribers) => {
                self.deliver_to_subscribers_policy(&subscribers, frame, droppable)
            }
        }
    }

    fn deliver_to_subscribers_policy(
        &mut self,
        subscribers: &[u64],
        frame: Vec<u8>,
        droppable: bool,
    ) -> usize {
        if subscribers.is_empty() {
            return 0;
        }
        if subscribers.len() == 1 {
            let client_id = subscribers[0];
            let delivered = match self.clients.get(&client_id) {
                Some(slot) => deliver_with_policy(slot, frame, droppable),
                None => false,
            };
            if delivered {
                return 1;
            }
            self.drop_dead_clients(&[client_id]);
            return 0;
        }
        let mut dead = Vec::new();
        let mut delivered = 0usize;
        let last_idx = subscribers.len() - 1;
        let mut frame = Some(frame);
        for (idx, &client_id) in subscribers.iter().enumerate() {
            match self.clients.get(&client_id) {
                Some(slot) => {
                    let payload = if idx == last_idx {
                        frame.take().unwrap()
                    } else {
                        frame.as_ref().unwrap().clone()
                    };
                    if deliver_with_policy(slot, payload, droppable) {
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

    fn broadcast_all(&mut self, frame: Vec<u8>) -> usize {
        let count = self.clients.len();
        if count == 0 {
            return 0;
        }
        if count == 1 {
            let (&client_id, slot) = self.clients.iter().next().unwrap();
            if deliver(slot, frame) {
                return 1;
            }
            self.drop_dead_clients(&[client_id]);
            return 0;
        }
        let mut dead = Vec::new();
        let mut delivered = 0usize;
        let mut remaining = count;
        let mut frame = Some(frame);
        for (&client_id, slot) in &self.clients {
            remaining -= 1;
            let payload = if remaining == 0 {
                frame.take().unwrap()
            } else {
                frame.as_ref().unwrap().clone()
            };
            if deliver(slot, payload) {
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
    acp_host: Arc<AcpHostManager>,
    routine_orchestrator: Mutex<Option<Weak<RoutineOrchestrator>>>,
    /// Set on a hub: writes the chats there.
    hub_chats: OnceLock<Weak<HubChats>>,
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
                queues: BTreeMap::new(),
                queue_cmd_seq: 0,
                pending_queue_cmds: HashMap::new(),
                ctl_req_seq: 0,
                notify_seq: 0,
                pending_daemon_host_reqs: BTreeMap::new(),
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
            acp_host: Arc::new(AcpHostManager::new()),
            routine_orchestrator: Mutex::new(None),
            hub_chats: OnceLock::new(),
        }
    }

    pub fn set_hub_chats(&self, chats: Weak<HubChats>) {
        let _ = self.hub_chats.set(chats);
    }

    fn hub_chats(&self) -> Option<Arc<HubChats>> {
        self.hub_chats.get().and_then(Weak::upgrade)
    }

    /// Starts a turn on behalf of [`HubChats`]. Whoever is attached to the chat sees it.
    pub fn start_hub_turn(
        &self,
        chat_id: &str,
        turn_id: &str,
        cmd_id: String,
        start: StartTurnCommand,
    ) {
        self.note_daemon_turn_start(chat_id, Some(turn_id), &start);
        self.send_hub_command(
            cmd_id,
            chat_id,
            Some(turn_id),
            Command::StartTurn(Box::new(start)),
        );
    }

    pub fn send_hub_command(
        &self,
        cmd_id: String,
        chat_id: &str,
        turn_id: Option<&str>,
        command: Command,
    ) {
        self.send_to_mux(encode_frame(&Envelope::cmd(
            Some(cmd_id),
            Some(chat_id.to_owned()),
            turn_id.map(str::to_owned),
            command,
        )));
    }

    /// The requests of a chat that wait for a yes or no.
    pub fn pending_approvals(&self, chat_id: &str) -> Vec<Value> {
        lock(&self.state)
            .sessions
            .get(chat_id)
            .into_iter()
            .flat_map(|s| s.pending_approvals.values())
            .filter_map(|env| match env {
                Envelope::Event { event, .. } => serde_json::to_value(event).ok(),
                _ => None,
            })
            .collect()
    }

    pub fn set_routine_orchestrator(&self, orch: Weak<RoutineOrchestrator>) {
        *lock(&self.routine_orchestrator) = Some(orch);
    }

    fn routine_orchestrator(&self) -> Option<Arc<RoutineOrchestrator>> {
        lock(&self.routine_orchestrator)
            .as_ref()
            .and_then(Weak::upgrade)
    }

    fn has_active_routines(&self) -> bool {
        self.routine_orchestrator()
            .is_some_and(|o| o.active_run_count() > 0)
    }

    pub fn register(&self, tx: SyncSender<Vec<u8>>, conn: Conn) -> u64 {
        self.register_slot(tx, Some(conn))
    }

    fn register_slot(&self, tx: SyncSender<Vec<u8>>, conn: Option<Conn>) -> u64 {
        let mut st = lock(&self.state);
        let id = st.next_client;
        st.next_client += 1;
        st.clients.insert(id, ClientSlot { tx, conn });
        st.idle_since = Instant::now();
        st.redeliver_pending_daemon_host_reqs();
        id
    }

    pub fn unregister(&self, id: u64) {
        let mut st = lock(&self.state);
        st.clients.remove(&id);
        st.sessions.retain(|_, session| {
            session.subscribers.remove(&id);
            !session.is_prunable()
        });
        for req in st.pending_daemon_host_reqs.values_mut() {
            if req.delivered_to == Some(id) {
                req.delivered_to = None;
            }
        }
        st.redeliver_pending_daemon_host_reqs();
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

    pub fn flush_journal(&self) {
        self.journal.shutdown();
    }

    pub fn shutdown_acp_host(&self) {
        self.acp_host.shutdown();
    }

    pub fn touch(&self) {
        lock(&self.state).idle_since = Instant::now();
    }

    pub fn close_all(&self) {
        let mut st = lock(&self.state);
        st.clients.clear();
        for session in st.sessions.values_mut() {
            session.subscribers.clear();
        }
        for (_, req) in std::mem::take(&mut st.pending_daemon_host_reqs) {
            let _ = req.reply_tx.send(Err(RpcError::new(
                ERR_NO_HOST_CLIENT,
                "daemon is shutting down",
            )));
        }
    }

    /// Broadcasts a fire-and-forget daemon notification (`Envelope::Req` with
    /// `clankerd-notify:rtn:<seq>`) to all connected UI clients.
    pub fn broadcast_notification(&self, chat_id: Option<String>, method: &str, params: Value) {
        let mut st = lock(&self.state);
        if st.clients.is_empty() {
            return;
        }
        st.notify_seq += 1;
        let id = format!("{NOTIFY_ID_PREFIX}rtn:{}", st.notify_seq);
        let env = Envelope::req(id, chat_id, None, method, params);
        let frame = encode_frame(&env);
        st.broadcast_all(frame);
    }

    /// Sends an outbound `Envelope::Req` (e.g. `clanker/ctl.forward`) to an attached
    /// UI client and blocks up to `timeout` for its matching `Envelope::Res`.
    /// If 0 clients are currently attached, parks the request and delivers it immediately
    /// when a UI client connects within `timeout`.
    pub fn request_host_client(
        &self,
        chat_id: Option<&str>,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, RpcError> {
        let (reply_tx, reply_rx) = mpsc::channel();
        let req_id = {
            let mut st = lock(&self.state);
            st.ctl_req_seq += 1;
            let req_id = format!("{CTL_FORWARD_ID_PREFIX}{}", st.ctl_req_seq);
            let env = Envelope::req(
                req_id.clone(),
                chat_id.map(str::to_owned),
                None,
                method,
                params,
            );
            let frame = Arc::new(encode_frame(&env));
            st.pending_daemon_host_reqs.insert(
                req_id.clone(),
                PendingDaemonHostReq {
                    chat_id: chat_id.map(str::to_owned),
                    frame,
                    reply_tx,
                    delivered_to: None,
                },
            );
            st.redeliver_pending_daemon_host_reqs();
            req_id
        };

        match reply_rx.recv_timeout(timeout) {
            Ok(res) => res,
            Err(_) => {
                lock(&self.state).pending_daemon_host_reqs.remove(&req_id);
                Err(RpcError::new(
                    ERR_NO_HOST_CLIENT,
                    "no attached UI host answered before timeout",
                ))
            }
        }
    }

    /// Records the start of a daemon-initiated routine lane turn so session metadata
    /// (`cwd`, `workspace_roots`, `active`) is available to native ACP host capabilities.
    pub fn note_daemon_turn_start(
        &self,
        chat_id: &str,
        turn_id: Option<&str>,
        start: &StartTurnCommand,
    ) {
        let mut st = lock(&self.state);
        let now = Instant::now();
        let session = st
            .sessions
            .entry(chat_id.to_owned())
            .or_insert_with(|| SessionState::new(chat_id.to_owned()));
        session.active = true;
        session.turn_id = turn_id.map(str::to_owned);
        session.agent = Some(start.agent.clone());
        session.model = start.model.clone();
        session.active_queue_id = None;
        if !start.cwd.trim().is_empty() {
            session.cwd = Some(start.cwd.clone());
        }
        let cleaned_roots =
            normalize_workspace_roots(start.workspace_roots.as_deref(), session.cwd.as_deref());
        if !cleaned_roots.is_empty() {
            session.workspace_roots = cleaned_roots;
        }
        session.buffer.clear();
        session.dropped_count = 0;
        session
            .accumulator
            .reset(Some(&start.agent), start.model.as_deref());
        session.last_checkpoint = None;
        session.pending_approvals.clear();
        session.settled_approvals.clear();
        session.pending_host_reqs.clear();
        st.idle_since = now;
        st.last_active_change = now;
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
        self.note_start_turn_full(
            client_id,
            chat_id,
            turn_id,
            agent,
            model,
            session_dir,
            None,
            None,
            None,
        );
    }

    /// Records the start of a new turn directly from a [`StartTurnCommand`],
    /// preserving `cwd`, `workspace_roots`, and `resume` for native ACP host
    /// capabilities and detached queue session inheritance.
    pub fn note_start_turn_cmd(
        &self,
        client_id: u64,
        chat_id: &str,
        turn_id: Option<&str>,
        start: &StartTurnCommand,
    ) {
        self.note_start_turn_full(
            client_id,
            chat_id,
            turn_id,
            &start.agent,
            start.model.as_deref(),
            start.session_dir.as_deref(),
            Some(start.cwd.as_str()),
            start.workspace_roots.as_deref(),
            start.resume.as_deref(),
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn note_start_turn_full(
        &self,
        client_id: u64,
        chat_id: &str,
        turn_id: Option<&str>,
        agent: &str,
        model: Option<&str>,
        session_dir: Option<&str>,
        cwd: Option<&str>,
        workspace_roots: Option<&[String]>,
        resume: Option<&str>,
    ) {
        let mut st = lock(&self.state);
        let now = Instant::now();
        let queue_dir = st.queues.get(chat_id).and_then(|q| q.session_dir.clone());
        let session = st
            .sessions
            .entry(chat_id.to_owned())
            .or_insert_with(|| SessionState::new(chat_id.to_owned()));
        session.active = true;
        session.turn_id = turn_id.map(str::to_owned);
        session.agent = Some(agent.to_owned());
        session.model = model.map(str::to_owned);
        session.active_queue_id = None;
        if let Some(c) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
            session.cwd = Some(c.to_owned());
        }
        let cleaned_roots = normalize_workspace_roots(workspace_roots, session.cwd.as_deref());
        if !cleaned_roots.is_empty() {
            session.workspace_roots = cleaned_roots;
        }
        if let Some(r) = resume.map(str::trim).filter(|s| !s.is_empty()) {
            session.last_session_id = Some(r.to_owned());
        }
        session.session_dir = session_dir
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or(queue_dir);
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

    /// Synchronizes a chat's daemon-side follow-up queue (`clanker/queue.sync`).
    pub fn queue_sync(&self, params: QueueSyncParams) -> QueueStateResult {
        let mut st = lock(&self.state);
        let chat_id = params.chat_id.trim().to_owned();
        let active_queue_id = st
            .sessions
            .get(&chat_id)
            .and_then(|s| s.active_queue_id.clone());
        let session_dir = params
            .session_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        if let Some(dir) = session_dir.clone() {
            if let Some(session) = st.sessions.get_mut(&chat_id) {
                if session.session_dir.is_none() {
                    session.session_dir = Some(dir);
                }
            }
        }
        let queue = st.queues.entry(chat_id.clone()).or_default();
        if session_dir.is_some() {
            queue.session_dir = session_dir;
        }
        queue.paused = params.paused;
        queue.order = params.order;
        queue.turns = params
            .turns
            .into_iter()
            .filter(|t| active_queue_id.as_deref() != Some(t.id.as_str()))
            .collect();
        queue.to_result(&chat_id, active_queue_id)
    }

    /// Returns the daemon-side follow-up queue state for `chat_id` (`clanker/queue.get`).
    pub fn queue_get(&self, chat_id: &str) -> QueueStateResult {
        let st = lock(&self.state);
        let active_queue_id = st
            .sessions
            .get(chat_id)
            .and_then(|s| s.active_queue_id.clone());
        st.queues
            .get(chat_id)
            .map(|q| q.to_result(chat_id, active_queue_id.clone()))
            .unwrap_or_else(|| QueueStateResult {
                chat_id: chat_id.to_owned(),
                paused: false,
                order: Vec::new(),
                turns: Vec::new(),
                dispatched_ids: Vec::new(),
                active_queue_id,
            })
    }

    /// Clears the daemon-side follow-up queue state for `chat_id` (`clanker/queue.clear`).
    pub fn queue_clear(&self, chat_id: &str) -> QueueStateResult {
        let mut st = lock(&self.state);
        st.queues.remove(chat_id);
        let active_queue_id = st
            .sessions
            .get(chat_id)
            .and_then(|s| s.active_queue_id.clone());
        QueueStateResult {
            chat_id: chat_id.to_owned(),
            paused: false,
            order: Vec::new(),
            turns: Vec::new(),
            dispatched_ids: Vec::new(),
            active_queue_id,
        }
    }

    /// Clears a parked host capability request once a client forwards its `res`.
    pub fn note_host_response(&self, req_id: &str) {
        let mut st = lock(&self.state);
        st.orphan_pending_host_reqs.remove(req_id);
        for session in st.sessions.values_mut() {
            session.pending_host_reqs.remove(req_id);
        }
    }

    /// Processes an inbound client `Envelope::Res` frame:
    /// - If `req_id` matches a daemon-originated host RPC (`request_host_client`), completes
    ///   its waiting channel and returns `true` so the caller does NOT forward it to `mux_tx`.
    /// - Otherwise clears any parked multiplexer capability request and returns `false`.
    pub fn note_host_response_value(&self, req_id: &str, val: &Value) -> bool {
        let waiter = {
            let mut st = lock(&self.state);
            if let Some(pending) = st.pending_daemon_host_reqs.remove(req_id) {
                Some(pending.reply_tx)
            } else {
                st.orphan_pending_host_reqs.remove(req_id);
                for session in st.sessions.values_mut() {
                    session.pending_host_reqs.remove(req_id);
                }
                None
            }
        };
        if let Some(tx) = waiter {
            let ok = val.get("ok").and_then(Value::as_bool).unwrap_or(false);
            let outcome = if ok {
                Ok(val.get("result").cloned().unwrap_or(Value::Null))
            } else {
                let err = val
                    .get("error")
                    .and_then(|e| serde_json::from_value::<RpcError>(e.clone()).ok())
                    .unwrap_or_else(|| {
                        let msg = val
                            .get("error")
                            .and_then(Value::as_str)
                            .unwrap_or("Host client returned an error");
                        RpcError::new("HOST_ERROR", msg)
                    });
                Err(err)
            };
            let _ = tx.send(outcome);
            return true;
        }
        false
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

    pub fn note_dispose_chat(&self, chat_id: &str) {
        {
            let mut st = lock(&self.state);
            st.sessions.remove(chat_id);
            st.queues.remove(chat_id);
        }
        self.acp_host.dispose_chat(chat_id);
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
        self.note_approval(Some(client_id), chat_id, cmd)
    }

    /// The same for an answer that did not come over a daemon connection.
    pub fn settle_approval(
        &self,
        chat_id: &str,
        cmd: &RespondApprovalCommand,
    ) -> ApprovalDisposition {
        self.note_approval(None, Some(chat_id), cmd)
    }

    fn note_approval(
        &self,
        client_id: Option<u64>,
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
        session.subscribers.extend(client_id);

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
            let targets = DeliveryTargets::from_set(&session.subscribers);
            let frame = encode_frame(&settlement);
            st.deliver_to_targets(targets, frame);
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
            active_queue_id: session.active_queue_id.clone(),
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
        let parked_reqs: Vec<Arc<Vec<u8>>> = session
            .pending_host_reqs
            .values()
            .map(|r| Arc::clone(&r.frame))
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
                    Some(slot) => deliver(slot, (*req_frame).clone()),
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
        if !line.contains("\"id\"") {
            let mut bytes = line.into_bytes();
            bytes.push(b'\n');
            return bytes;
        }
        if let Some(insert_at) = find_top_level_string_id_offset(&line) {
            if serde_json::from_str::<serde::de::IgnoredAny>(&line).is_ok() {
                let prefix = format!("{CLIENT_TAG_PREFIX}{client}:");
                let mut bytes = Vec::with_capacity(line.len() + prefix.len() + 1);
                bytes.extend_from_slice(&line.as_bytes()[..insert_at]);
                bytes.extend_from_slice(prefix.as_bytes());
                bytes.extend_from_slice(&line.as_bytes()[insert_at..]);
                bytes.push(b'\n');
                return bytes;
            }
            let mut bytes = line.into_bytes();
            bytes.push(b'\n');
            return bytes;
        }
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
                    if id.starts_with(ROUTINE_CMD_ID_PREFIX) {
                        if let Some(orch) = self.routine_orchestrator() {
                            orch.on_dispatch_response(&id, ok, error);
                        }
                        return;
                    }
                    if id.starts_with(hub_chats::CMD_ID_PREFIX) {
                        if let Some(chats) = self.hub_chats() {
                            chats.answered(&id, ok, error.as_ref());
                        }
                        return;
                    }
                    if id.starts_with(QUEUE_CMD_ID_PREFIX) {
                        let pause_op = {
                            let mut st = lock(&self.state);
                            let chat_id = st.pending_queue_cmds.remove(&id);
                            if !ok {
                                clanker_core::log_line!(
                                    "clankerd: detached queued turn {id} failed: {error:?}"
                                );
                                if let Some(cid) = chat_id {
                                    let session_dir = st
                                        .sessions
                                        .get(&cid)
                                        .and_then(|s| s.session_dir.clone())
                                        .or_else(|| {
                                            st.queues.get(&cid).and_then(|q| q.session_dir.clone())
                                        });
                                    if let Some(session) = st.sessions.get_mut(&cid) {
                                        session.active = false;
                                        session.active_queue_id = None;
                                    }
                                    if let Some(queue) = st.queues.get_mut(&cid) {
                                        queue.paused = true;
                                    }
                                    st.last_active_change = Instant::now();
                                    session_dir.map(|dir| JournalOp::PauseDetachedQueue {
                                        session_dir: dir,
                                        chat_id: cid,
                                    })
                                } else {
                                    None
                                }
                            } else {
                                None
                            }
                        };
                        if let Some(op) = pause_op {
                            self.journal.enqueue_op(op);
                        }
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
                    let orch_hook = self
                        .routine_orchestrator()
                        .filter(|orch| orch.active_run_count() > 0)
                        .map(|orch| (orch, chat_id.clone(), event.clone()));
                    let hub_event = self
                        .hub_chats()
                        .map(|chats| (chats, chat_id.clone(), event.clone()));
                    let (journal_ops, next_turn_frame) = {
                        let mut st = lock(&self.state);
                        let is_new = !st.sessions.contains_key(chat_id.as_str());
                        if is_new {
                            st.sessions
                                .insert(chat_id.clone(), SessionState::new(chat_id.clone()));
                        }
                        let needs_queue_dir = st
                            .sessions
                            .get(chat_id.as_str())
                            .is_some_and(|s| s.session_dir.is_none());
                        let queue_dir = if needs_queue_dir {
                            st.queues
                                .get(chat_id.as_str())
                                .and_then(|q| q.session_dir.clone())
                        } else {
                            None
                        };
                        let session = st
                            .sessions
                            .get_mut(chat_id.as_str())
                            .expect("session inserted above");

                        if let Some(tid) = turn_id {
                            if session.turn_id.as_deref() != Some(tid.as_str()) {
                                session.turn_id = Some(tid.clone());
                            }
                        }
                        let (ev_agent, ev_model) = event_agent_and_model(event);
                        if let Some(a) = ev_agent {
                            if session.agent.is_none() {
                                session.agent = Some(a.to_owned());
                            }
                        }
                        if let Some(m) = ev_model {
                            if session.model.as_deref() != Some(m) {
                                session.model = Some(m.to_owned());
                            }
                        }
                        if session.session_dir.is_none() && queue_dir.is_some() {
                            session.session_dir = queue_dir;
                        }

                        session.accumulator.apply(event);

                        let mut turn_complete_clean: Option<bool> = None;
                        match event {
                            StreamEvent::Session { session_id, .. } => {
                                if !session_id.trim().is_empty()
                                    && session.last_session_id.as_deref()
                                        != Some(session_id.as_str())
                                {
                                    session.last_session_id = Some(session_id.clone());
                                }
                                if is_new {
                                    session.active = true;
                                }
                            }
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
                            StreamEvent::TurnComplete(payload) => {
                                let clean = session.accumulator.error().is_none()
                                    && payload.interrupted != Some(true)
                                    && payload.cap_stop != Some(true)
                                    && payload.cap_blocked != Some(true)
                                    && matches!(
                                        payload.stop_reason,
                                        None | Some(StopReason::EndTurn)
                                    );
                                turn_complete_clean = Some(clean);
                                session.active = false;
                                session.active_queue_id = None;
                                session.pending_approvals.clear();
                            }
                            _ => {
                                if is_new {
                                    session.active = true;
                                }
                            }
                        }

                        let is_turn_complete = turn_complete_clean.is_some();
                        let targets = DeliveryTargets::from_set(&session.subscribers);
                        let detached = targets.is_empty();
                        let mut ops: Vec<JournalOp> = Vec::new();
                        let mut detached_cid: Option<String> = None;

                        if detached {
                            detached_cid = Some(chat_id.clone());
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
                                    ops.push(JournalOp::FlushTurn {
                                        session_dir: dir,
                                        chat_id: detached_cid.clone().unwrap(),
                                        snapshot: snap,
                                    });
                                }
                            }
                        }
                        let droppable = matches!(event, StreamEvent::ToolProgress(_));
                        session.push_event(env);

                        if is_turn_complete || is_new {
                            st.last_active_change = now;
                        }
                        st.deliver_to_targets_policy(targets, frame, droppable);

                        let mut dispatch_frame: Option<Vec<u8>> = None;
                        if let (Some(clean), Some(cid)) = (turn_complete_clean, detached_cid) {
                            dispatch_frame =
                                maybe_advance_detached_queue(&mut st, &cid, clean, now, &mut ops);
                        }

                        (ops, dispatch_frame)
                    };
                    for op in journal_ops {
                        self.journal.enqueue_op(op);
                    }
                    if let Some(cmd_frame) = next_turn_frame {
                        self.send_to_mux(cmd_frame);
                    }
                    if let Some((chats, cid, ev)) = hub_event {
                        chats.observe(&cid, &ev);
                    }
                    if let Some((orch, cid, ev)) = orch_hook {
                        orch.on_stream_event(&cid, &ev);
                    }
                    return;
                }
                Envelope::Req {
                    id,
                    chat_id,
                    method,
                    params,
                    ..
                } => {
                    if acp_host::is_acp_capability_method(&method) {
                        let (cwd, workspace_roots) = {
                            let st = lock(&self.state);
                            let session = chat_id.as_deref().and_then(|cid| st.sessions.get(cid));
                            let cwd = session.and_then(|s| s.cwd.clone()).unwrap_or_else(|| {
                                std::env::current_dir()
                                    .map(|p| p.to_string_lossy().into_owned())
                                    .unwrap_or_else(|_| ".".to_owned())
                            });
                            let roots = session
                                .map(|s| s.workspace_roots.clone())
                                .filter(|r| !r.is_empty())
                                .unwrap_or_else(|| vec![cwd.clone()]);
                            (cwd, roots)
                        };
                        let acp_host = Arc::clone(&self.acp_host);
                        let mux_tx = self.mux_tx.clone();
                        let cid = chat_id.unwrap_or_default();
                        let spawned = thread::Builder::new()
                            .name("clankerd-acp-cap".into())
                            .spawn(move || {
                                let reply_env = match acp_host.handle_request(
                                    &cid,
                                    &cwd,
                                    &workspace_roots,
                                    &method,
                                    &params,
                                ) {
                                    Ok(val) => Envelope::ok_res(id, val),
                                    Err(err) => Envelope::err_res(id, err),
                                };
                                if let Some(tx) = mux_tx {
                                    let _ = tx.send(MuxInput::Data(encode_frame(&reply_env)));
                                }
                            });
                        if let Err(err) = spawned {
                            clanker_core::log_line!(
                                "clankerd: cannot spawn ACP capability worker: {err}"
                            );
                        }
                        return;
                    }
                    let mut frame = line.into_bytes();
                    frame.push(b'\n');
                    let synth_reply = {
                        let mut st = lock(&self.state);
                        let mut parked_frame: Option<Vec<u8>> = None;
                        let delivered = if st.clients.is_empty() {
                            parked_frame = Some(frame);
                            0
                        } else {
                            let targets: Option<DeliveryTargets> = chat_id
                                .as_deref()
                                .and_then(|cid| st.sessions.get(cid))
                                .filter(|s| !s.subscribers.is_empty())
                                .map(|s| DeliveryTargets::from_set(&s.subscribers));
                            let backup = frame.clone();
                            let n = match targets {
                                Some(subs) => {
                                    let n = st.deliver_to_targets(subs, frame);
                                    if n == 0 && !st.clients.is_empty() {
                                        st.broadcast_all(backup.clone())
                                    } else {
                                        n
                                    }
                                }
                                None => st.broadcast_all(frame),
                            };
                            if n == 0 {
                                parked_frame = Some(backup);
                            }
                            n
                        };
                        if delivered == 0 {
                            if method == METHOD_AGY_TRAJECTORY_READ {
                                Some(no_host_client_frame(&id))
                            } else {
                                let parked = PendingHostReq {
                                    id: id.clone(),
                                    frame: Arc::new(parked_frame.unwrap_or_default()),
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
        let active_routines = self.has_active_routines();
        let mut st = lock(&self.state);
        if st.sessions.values().any(|s| s.active) || active_routines {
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
            // Some tools stay ready for the next message for a while. None comes any more.
            let frame = format!(
                "{RELEASE_WARM}\n{{\"v\":1,\"kind\":\"cmd\",\"id\":\"{PROBE_ID_PREFIX}{}\",\"command\":{{\"type\":\"active_pids\"}}}}",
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
        st.broadcast_all(frame);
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
        let active_routines = self.has_active_routines();
        let mut st = lock(&self.state);
        if !st.clients.is_empty() || active_routines {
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

/// Scans a JSON object line at brace depth 1 for a top-level `"id": "<value>"` string field
/// and returns the byte offset immediately after the value's opening quote. Returns `None` if
/// no literal top-level string `"id"` is found (or if the line is not a JSON object).
fn find_top_level_string_id_offset(line: &str) -> Option<usize> {
    let bytes = line.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    while i < len && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= len || bytes[i] != b'{' {
        return None;
    }
    let mut depth = 0usize;
    while i < len {
        let b = bytes[i];
        match b {
            b'{' | b'[' => {
                depth += 1;
                i += 1;
            }
            b'}' | b']' => {
                depth = depth.saturating_sub(1);
                i += 1;
            }
            b'"' => {
                let start = i;
                i += 1;
                while i < len {
                    if bytes[i] == b'\\' {
                        i += 2;
                    } else if bytes[i] == b'"' {
                        i += 1;
                        break;
                    } else {
                        i += 1;
                    }
                }
                if depth == 1 && &bytes[start..i] == b"\"id\"" {
                    let mut j = i;
                    while j < len && bytes[j].is_ascii_whitespace() {
                        j += 1;
                    }
                    if j < len && bytes[j] == b':' {
                        j += 1;
                        while j < len && bytes[j].is_ascii_whitespace() {
                            j += 1;
                        }
                        if j < len && bytes[j] == b'"' {
                            return Some(j + 1);
                        }
                    }
                }
            }
            _ => i += 1,
        }
    }
    None
}

fn normalize_workspace_roots(roots: Option<&[String]>, cwd: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = roots
        .unwrap_or(&[])
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    if out.is_empty() {
        if let Some(c) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
            out.push(c.to_owned());
        }
    }
    out
}

/// Selects the next runnable queued turn index using `clanker_core::chat_run` ordering
/// rules: priority turns first (bypassing `paused`), else lowest rank in `order` matching
/// `turn:<id>` (with FIFO tie-breaker). Returns `None` if paused (without priority), empty,
/// or if the head turn is currently being edited or empty.
fn select_next_queue_head(queue: &DaemonChatQueue) -> Option<usize> {
    if queue.turns.is_empty() {
        return None;
    }
    let idx = if let Some(priority_idx) = queue.turns.iter().position(|t| t.priority) {
        priority_idx
    } else {
        if queue.paused {
            return None;
        }
        (0..queue.turns.len()).min_by_key(|&i| {
            let id = queue.turns[i].id.as_str();
            queue
                .order
                .iter()
                .position(|key| {
                    matches!(
                        key.split_once(':'),
                        Some(("turn", k)) | Some(("scheduled", k)) if k == id
                    )
                })
                .unwrap_or(usize::MAX)
        })?
    };

    let head = &queue.turns[idx];
    if head.editing {
        return None;
    }
    if head.text.trim().is_empty()
        && head.attachments.is_empty()
        && head
            .dispatch
            .as_ref()
            .is_none_or(|d| d.prompt.trim().is_empty() && d.attachments.is_empty())
    {
        return None;
    }
    Some(idx)
}

fn build_start_turn_command(
    turn: &DaemonQueuedTurn,
    last_session_id: Option<&str>,
    session_dir: Option<&str>,
) -> Result<StartTurnCommand, String> {
    let dispatch: &DaemonQueueDispatch = turn
        .dispatch
        .as_ref()
        .ok_or_else(|| "queued turn has no pre-resolved dispatch".to_owned())?;
    let mut map = serde_json::Map::new();
    for (k, v) in &dispatch.extra {
        if k != "inheritSessionId" {
            map.insert(k.clone(), v.clone());
        }
    }
    map.insert("agent".to_owned(), Value::String(dispatch.agent.clone()));
    let prompt = if !dispatch.prompt.is_empty() {
        dispatch.prompt.clone()
    } else {
        turn.text.clone()
    };
    map.insert("prompt".to_owned(), Value::String(prompt));
    map.insert("cwd".to_owned(), Value::String(dispatch.cwd.clone()));
    if let Some(model) = dispatch.model.as_deref().or(turn.model_id.as_deref()) {
        if !model.trim().is_empty() {
            map.insert("model".to_owned(), Value::String(model.to_owned()));
        }
    }
    if let Some(roots) = &dispatch.workspace_roots {
        map.insert("workspaceRoots".to_owned(), json!(roots));
    }
    if let Some(pm) = dispatch
        .permission_mode
        .as_deref()
        .map(str::trim)
        .filter(|s| matches!(*s, "ask" | "auto" | "fullAccess"))
    {
        map.insert("permissionMode".to_owned(), Value::String(pm.to_owned()));
    }
    map.insert("planMode".to_owned(), Value::Bool(dispatch.plan_mode));
    if !dispatch.env.is_empty() {
        map.insert("env".to_owned(), json!(dispatch.env));
    }
    if !dispatch.attachments.is_empty() {
        map.insert("attachments".to_owned(), json!(dispatch.attachments));
    }
    let effective_resume = dispatch
        .resume
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            if dispatch.inherit_session_id {
                last_session_id
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
            } else {
                None
            }
        });
    if let Some(res) = effective_resume {
        map.insert("resume".to_owned(), Value::String(res));
    } else {
        map.remove("resume");
    }
    if let Some(dir) = session_dir.map(str::trim).filter(|s| !s.is_empty()) {
        map.entry("sessionDir".to_owned())
            .or_insert_with(|| Value::String(dir.to_owned()));
    }

    serde_json::from_value::<StartTurnCommand>(Value::Object(map))
        .map_err(|e| format!("invalid queued StartTurnCommand: {e}"))
}

fn maybe_advance_detached_queue(
    st: &mut HubState,
    chat_id: &str,
    clean: bool,
    now: Instant,
    ops: &mut Vec<JournalOp>,
) -> Option<Vec<u8>> {
    let has_pending = st.queues.get(chat_id).is_some_and(|q| !q.turns.is_empty());
    if !has_pending {
        return None;
    }

    let effective_session_dir = st
        .sessions
        .get(chat_id)
        .and_then(|s| s.session_dir.clone())
        .or_else(|| st.queues.get(chat_id).and_then(|q| q.session_dir.clone()));

    if !clean {
        if let Some(queue) = st.queues.get_mut(chat_id) {
            queue.paused = true;
        }
        if let Some(dir) = effective_session_dir {
            ops.push(JournalOp::PauseDetachedQueue {
                session_dir: dir,
                chat_id: chat_id.to_owned(),
            });
        }
        return None;
    }

    let head_idx = {
        let queue = st.queues.get(chat_id)?;
        select_next_queue_head(queue)?
    };

    if st.queues[chat_id].turns[head_idx].pause_before
        || st.queues[chat_id].turns[head_idx].dispatch.is_none()
    {
        if let Some(queue) = st.queues.get_mut(chat_id) {
            queue.paused = true;
        }
        if let Some(dir) = effective_session_dir {
            ops.push(JournalOp::PauseDetachedQueue {
                session_dir: dir,
                chat_id: chat_id.to_owned(),
            });
        }
        return None;
    }

    let last_session_id = st
        .sessions
        .get(chat_id)
        .and_then(|s| s.last_session_id.clone());

    let candidate_turn = st.queues[chat_id].turns[head_idx].clone();
    let start_cmd = match build_start_turn_command(
        &candidate_turn,
        last_session_id.as_deref(),
        effective_session_dir.as_deref(),
    ) {
        Ok(cmd) => cmd,
        Err(err) => {
            clanker_core::log_line!(
                "clankerd: cannot build detached queued turn for {chat_id}: {err}"
            );
            if let Some(queue) = st.queues.get_mut(chat_id) {
                queue.paused = true;
            }
            if let Some(dir) = effective_session_dir {
                ops.push(JournalOp::PauseDetachedQueue {
                    session_dir: dir,
                    chat_id: chat_id.to_owned(),
                });
            }
            return None;
        }
    };

    let (popped, remaining_turn_ids) = {
        let queue = st.queues.get_mut(chat_id)?;
        let popped = queue.turns.remove(head_idx);
        let turn_key = format!("turn:{}", popped.id);
        let sched_key = format!("scheduled:{}", popped.id);
        queue.order.retain(|k| k != &turn_key && k != &sched_key);
        queue.record_dispatched(popped.id.clone());
        let remaining: Vec<String> = queue.turns.iter().map(|t| t.id.clone()).collect();
        (popped, remaining)
    };

    st.queue_cmd_seq += 1;
    let seq = st.queue_cmd_seq;
    let cmd_id = format!("{QUEUE_CMD_ID_PREFIX}{seq}");
    let next_turn_id = format!("queue-turn-{seq}");
    st.pending_queue_cmds
        .insert(cmd_id.clone(), chat_id.to_owned());

    let user_text = if !popped.text.is_empty() {
        popped.text.clone()
    } else {
        start_cmd.prompt.clone()
    };

    if let Some(dir) = effective_session_dir.clone() {
        ops.push(JournalOp::StartDetachedTurn {
            session_dir: dir,
            chat_id: chat_id.to_owned(),
            popped_turn_id: popped.id.clone(),
            user_text,
            attachments: popped.attachments.clone(),
            model: start_cmd.model.clone().or_else(|| popped.model_id.clone()),
            agent: Some(start_cmd.agent.clone()),
            remaining_turn_ids,
        });
    }

    let session = st
        .sessions
        .entry(chat_id.to_owned())
        .or_insert_with(|| SessionState::new(chat_id.to_owned()));
    session.active = true;
    session.turn_id = Some(next_turn_id.clone());
    session.agent = Some(start_cmd.agent.clone());
    session.model = start_cmd.model.clone().or_else(|| popped.model_id.clone());
    session.active_queue_id = Some(popped.id);
    if !start_cmd.cwd.trim().is_empty() {
        session.cwd = Some(start_cmd.cwd.clone());
    }
    let cleaned_roots =
        normalize_workspace_roots(start_cmd.workspace_roots.as_deref(), session.cwd.as_deref());
    if !cleaned_roots.is_empty() {
        session.workspace_roots = cleaned_roots;
    }
    if let Some(r) = start_cmd
        .resume
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        session.last_session_id = Some(r.to_owned());
    }
    if session.session_dir.is_none() {
        session.session_dir = effective_session_dir;
    }
    session.buffer.clear();
    session.dropped_count = 0;
    session
        .accumulator
        .reset(Some(&start_cmd.agent), session.model.as_deref());
    session.last_checkpoint = None;
    session.pending_approvals.clear();
    session.settled_approvals.clear();
    session.pending_host_reqs.clear();
    st.last_active_change = now;

    let cmd_env = Envelope::cmd(
        Some(cmd_id),
        Some(chat_id.to_owned()),
        Some(next_turn_id),
        Command::StartTurn(Box::new(start_cmd)),
    );
    Some(encode_frame(&cmd_env))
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

        assert_eq!(decode(rx1.try_recv().unwrap()), ev1);
        assert!(rx2.try_recv().is_err());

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
        let _ = rx2.try_recv().unwrap();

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

        let req1 = Envelope::req(
            "cap-custom-1",
            Some("chat-cap".into()),
            Some("turn-1".into()),
            "custom/host_prompt",
            json!({ "path": "/tmp/a.txt" }),
        );
        hub.route_outbound(serde_json::to_string(&req1).unwrap());
        assert!(mux_rx.try_recv().is_err(), "non-agy req must be parked");

        let (c1, rx1) = register_mock(&hub);
        assert!(hub.attach_session_and_reply(c1, "att-cap".into(), "chat-cap", true));
        let _att_res = decode(rx1.try_recv().unwrap());
        let replayed_req = decode(rx1.try_recv().expect("parked req must replay on attach"));
        assert_eq!(replayed_req, req1);

        // Clearing on host response prevents timeout sweep from firing.
        hub.note_host_response("cap-custom-1");
        assert_eq!(
            hub.sweep_expired_host_reqs(Instant::now() + Duration::from_secs(60), HOST_REQ_TIMEOUT),
            0
        );
        assert!(mux_rx.try_recv().is_err());

        // 3. Disconnect all clients, park another req, and verify timeout sweep synthesizes NO_HOST_CLIENT.
        hub.unregister(c1);
        let req2 = Envelope::req(
            "cap-custom-2",
            Some("chat-cap".into()),
            Some("turn-1".into()),
            "custom/ui_action",
            json!({ "action": "confirm" }),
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
                assert_eq!(id, "cap-custom-2");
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
        assert_eq!(hub.drain_poll(drain_at, drain_at), DrainPoll::Waiting);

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

    #[test]
    fn acp_capability_req_is_handled_natively_even_with_zero_clients() {
        let (mux_tx, mux_rx) = mpsc::channel();
        let hub = SessionHub::with_mux_tx(mux_tx);
        let dir =
            std::env::temp_dir().join(format!("clankerd-hub-acp-native-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("hello.txt"), "hello-native").unwrap();
        let dir_str = dir.to_string_lossy().into_owned();

        let (c1, rx1) = register_mock(&hub);
        hub.note_start_turn_full(
            c1,
            "chat-acp-hub",
            Some("t1"),
            "acp:mock",
            None,
            None,
            Some(&dir_str),
            Some(std::slice::from_ref(&dir_str)),
            None,
        );
        hub.unregister(c1);

        let req = Envelope::req(
            "acp-cap-1",
            Some("chat-acp-hub".into()),
            Some("t1".into()),
            "fs/read_text_file",
            json!({ "path": "hello.txt" }),
        );
        hub.route_outbound(serde_json::to_string(&req).unwrap());

        let MuxInput::Data(bytes) = mux_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("native ACP reply")
        else {
            panic!("expected MuxInput::Data");
        };
        match decode(bytes) {
            Envelope::Res {
                id,
                ok: true,
                result: Some(val),
                ..
            } => {
                assert_eq!(id, "acp-cap-1");
                assert_eq!(val["content"], "hello-native");
            }
            other => panic!("expected ok_res, got {other:?}"),
        }
        assert!(
            rx1.try_recv().is_err(),
            "ACP cap req must not forward to UI"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn detached_queue_priority_editing_cancelled_and_failed_dispatch_behavior() {
        let (mux_tx, mux_rx) = mpsc::channel();
        let hub = SessionHub::with_mux_tx(mux_tx);
        let (c1, _rx1) = register_mock(&hub);

        let make_turn = |id: &str, priority: bool, editing: bool| DaemonQueuedTurn {
            id: id.to_owned(),
            text: format!("text-{id}"),
            model_id: None,
            pause_before: false,
            priority,
            editing,
            attachments: Vec::new(),
            dispatch: Some(DaemonQueueDispatch {
                agent: "claude".to_owned(),
                model: Some("sonnet".to_owned()),
                prompt: format!("prompt-{id}"),
                cwd: "/tmp".to_owned(),
                inherit_session_id: true,
                ..DaemonQueueDispatch::default()
            }),
        };

        let mut q = DaemonChatQueue {
            paused: true,
            turns: vec![
                make_turn("t-normal", false, false),
                make_turn("t-prio", true, false),
            ],
            ..DaemonChatQueue::default()
        };
        assert_eq!(select_next_queue_head(&q), Some(1));
        q.turns[1].editing = true;
        assert_eq!(select_next_queue_head(&q), None);

        hub.note_start_turn(
            c1,
            "chat-cancel",
            Some("t1"),
            "claude",
            Some("sonnet"),
            None,
        );
        hub.queue_sync(QueueSyncParams {
            chat_id: "chat-cancel".into(),
            session_dir: None,
            paused: false,
            order: vec!["turn:q1".into()],
            turns: vec![make_turn("q1", false, false)],
        });
        hub.unregister(c1);

        let cancelled = Envelope::event(
            "chat-cancel",
            Some("t1".into()),
            StreamEvent::TurnComplete(Box::new(TurnCompletePayload {
                agent: Some("claude".into()),
                stop_reason: Some(StopReason::Cancelled),
                ..TurnCompletePayload::default()
            })),
        );
        hub.route_outbound(serde_json::to_string(&cancelled).unwrap());
        assert!(
            mux_rx.try_recv().is_err(),
            "cancelled turn must not advance queue"
        );
        assert!(hub.queue_get("chat-cancel").paused);

        let (c2, _rx2) = register_mock(&hub);
        hub.note_start_turn(c2, "chat-qfail", Some("t1"), "claude", Some("sonnet"), None);
        hub.queue_sync(QueueSyncParams {
            chat_id: "chat-qfail".into(),
            session_dir: None,
            paused: false,
            order: vec!["turn:q-a".into(), "turn:q-b".into()],
            turns: vec![
                make_turn("q-a", false, false),
                make_turn("q-b", false, false),
            ],
        });
        hub.unregister(c2);

        let done = Envelope::event(
            "chat-qfail",
            Some("t1".into()),
            StreamEvent::TurnComplete(Box::new(TurnCompletePayload {
                agent: Some("claude".into()),
                stop_reason: Some(StopReason::EndTurn),
                ..TurnCompletePayload::default()
            })),
        );
        hub.route_outbound(serde_json::to_string(&done).unwrap());
        let MuxInput::Data(bytes) = mux_rx.try_recv().expect("dispatched queued turn") else {
            panic!("expected MuxInput::Data");
        };
        let dispatched_id = match decode(bytes) {
            Envelope::Cmd { id: Some(id), .. } => {
                assert!(id.starts_with(QUEUE_CMD_ID_PREFIX));
                id
            }
            other => panic!("expected Cmd, got {other:?}"),
        };
        assert_eq!(
            hub.queue_get("chat-qfail").active_queue_id.as_deref(),
            Some("q-a")
        );

        let fail_res = Envelope::err_res(dispatched_id, RpcError::new("SPAWN_FAILED", "no binary"));
        hub.route_outbound(serde_json::to_string(&fail_res).unwrap());
        let state = hub.queue_get("chat-qfail");
        assert!(state.paused);
        assert_eq!(state.active_queue_id, None);
        assert_eq!(hub.active_session_count(), 0);
    }

    #[test]
    fn tool_progress_overflow_drops_frame_without_disconnecting_client() {
        let hub = Hub::new();
        let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(2);
        let client_id = hub.register_slot(tx, None);
        hub.note_start_turn(
            client_id,
            "chat-burst",
            Some("t1"),
            "codex",
            Some("codex"),
            None,
        );

        // Flood more ToolProgress frames than the client's channel can hold.
        for i in 0..8 {
            let progress = Envelope::event(
                "chat-burst",
                Some("t1".into()),
                StreamEvent::ToolProgress(Box::new(
                    clanker_protocol::events::ToolProgressPayload {
                        tool_id: "exec-1".into(),
                        output: Some(format!("chunk-{i}\n")),
                        append: Some(true),
                        agent: Some("codex".into()),
                        ..Default::default()
                    },
                )),
            );
            hub.route_outbound(serde_json::to_string(&progress).unwrap());
        }

        // Client must still be registered and subscribed after the progress burst.
        assert_eq!(hub.client_count(), 1);
        assert!(rx.try_recv().is_ok());
        assert!(rx.try_recv().is_ok());
        assert!(rx.try_recv().is_err());

        // Subsequent critical Delta event still arrives on the same client.
        let delta = Envelope::event(
            "chat-burst",
            Some("t1".into()),
            StreamEvent::Delta {
                text: "still connected".into(),
                model: Some("codex".into()),
                agent: Some("codex".into()),
                agy_quota_error: None,
                extra: Default::default(),
            },
        );
        hub.route_outbound(serde_json::to_string(&delta).unwrap());
        let received = rx
            .try_recv()
            .expect("client should still receive delta after progress burst");
        assert!(String::from_utf8_lossy(&received).contains("still connected"));
    }
}
