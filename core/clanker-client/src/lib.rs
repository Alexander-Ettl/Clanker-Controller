//! Pure-Rust IPC client for `clankerd` (Unix domain sockets + Windows named pipes).
//!
//! Designed with zero C dependencies so it stays inside `core/` alongside
//! `clanker-protocol` and `clankerd` while serving standalone clients such as
//! `apps/desktop` (GPUI) and future CLI/IDE hosts.

use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command as ProcessCommand, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use clanker_protocol::{
    ActivePidsResult, ChatDeleteParams, ChatDeleteResult, ChatLoadParams, ChatLoadResult,
    ChatSaveParams, ChatSaveResult, ChatsListParams, ChatsListResult, Command, CostBatchParams,
    CostBatchResult, CtlInfoResult, CtlIssueTokenParams, CtlIssueTokenResult, CtlRevokeTokenParams,
    CtlRevokeTokenResult, Envelope, FramingError, GatewayStartParams, GatewayStatusResult,
    Handshake, NdjsonReader, NdjsonWriter, ProjectsListParams, ProjectsListResult,
    ProjectsSaveParams, ProjectsSaveResult, QueueClearParams, QueueGetParams, QueueStateResult,
    QueueSyncParams, RoutineEventParams, RoutineGetParams, RoutineListParams, RoutineListResult,
    RoutineReduceParams, RoutineReduceResult, RoutineRunResult, RoutineStartParams, RpcError,
    SchedulerEvaluateParams, SchedulerEvaluateResult, SchedulerListParams, SchedulerListResult,
    SchedulerRemoveParams, SchedulerRemoveResult, SchedulerUpsertParams, SchedulerUpsertResult,
    SearchMessagesParams, SearchMessagesResult, ServiceCapabilities, ServicePingResult,
    ShutdownResult, UsageSummarizeParams, MAX_FRAME_BYTES, METHOD_CHATS_DELETE, METHOD_CHATS_LIST,
    METHOD_CHATS_LOAD, METHOD_CHATS_SAVE, METHOD_COST_BATCH, METHOD_CTL_INFO,
    METHOD_CTL_ISSUE_TOKEN, METHOD_CTL_REVOKE_TOKEN, METHOD_GATEWAY_START, METHOD_GATEWAY_STATUS,
    METHOD_GATEWAY_STOP, METHOD_PROJECTS_LIST, METHOD_PROJECTS_SAVE, METHOD_QUEUE_CLEAR,
    METHOD_QUEUE_GET, METHOD_QUEUE_SYNC, METHOD_ROUTINE_EVENT, METHOD_ROUTINE_GET,
    METHOD_ROUTINE_LIST, METHOD_ROUTINE_REDUCE, METHOD_ROUTINE_START, METHOD_SCHEDULER_EVALUATE,
    METHOD_SCHEDULER_LIST, METHOD_SCHEDULER_REMOVE, METHOD_SCHEDULER_UPSERT,
    METHOD_SEARCH_MESSAGES, METHOD_SERVICE_PING, METHOD_USAGE_SUMMARIZE, PROTOCOL_VERSION,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use thiserror::Error;

pub const AUTH_METHOD: &str = "clankerd/authenticate";
pub const AUTH_SCHEME: &str = "bearer";
pub const LIST_SESSIONS_METHOD: &str = "clankerd/list_sessions";
pub const ATTACH_SESSION_METHOD: &str = "clankerd/attach_session";
pub const DETACH_SESSION_METHOD: &str = "clankerd/detach_session";
pub const DRAIN_METHOD: &str = "clankerd/drain";
pub const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
pub const DEFAULT_IO_TIMEOUT: Duration = Duration::from_secs(15);

const STALE_LOCK_AGE: Duration = Duration::from_secs(15);

static NEXT_REQ_ID: AtomicU64 = AtomicU64::new(1);

fn next_id(prefix: &str) -> String {
    format!("{prefix}-{}", NEXT_REQ_ID.fetch_add(1, Ordering::Relaxed))
}

#[derive(Debug, Error)]
pub enum ClientError {
    #[error("I/O error: {0}")]
    Io(#[from] io::Error),
    #[error("frame error: {0}")]
    Framing(#[from] FramingError),
    #[error("authentication rejected ({code}): {message}")]
    AuthRejected { code: String, message: String },
    #[error("daemon returned RPC error ({code}): {message}")]
    Rpc { code: String, message: String },
    #[error("protocol error: {0}")]
    Protocol(String),
    #[error("daemon closed the connection")]
    Disconnected,
    #[error("timed out connecting to {endpoint}: {source}")]
    ConnectTimeout {
        endpoint: String,
        #[source]
        source: io::Error,
    },
    #[error("failed to start clankerd: {0}")]
    Spawn(String),
}

impl From<RpcError> for ClientError {
    fn from(err: RpcError) -> Self {
        Self::Rpc {
            code: err.code,
            message: err.message,
        }
    }
}

#[cfg(unix)]
type RawStream = std::os::unix::net::UnixStream;
#[cfg(windows)]
type RawStream = std::fs::File;

fn open_raw_stream(endpoint: &str, read_timeout: Option<Duration>) -> io::Result<RawStream> {
    #[cfg(unix)]
    {
        let stream = std::os::unix::net::UnixStream::connect(endpoint)?;
        stream.set_read_timeout(read_timeout)?;
        Ok(stream)
    }
    #[cfg(windows)]
    {
        let _ = read_timeout;
        std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(endpoint)
    }
}

/// Read half of an authenticated `clankerd` connection.
pub struct ClientReader {
    reader: NdjsonReader<BufReader<RawStream>>,
    #[cfg(unix)]
    raw: RawStream,
}

impl ClientReader {
    /// Reads the next NDJSON `Envelope`, or `Ok(None)` on clean EOF.
    pub fn recv(&mut self) -> Result<Option<Envelope>, ClientError> {
        let Some(line) = self.reader.read_line()? else {
            return Ok(None);
        };
        let env: Envelope = serde_json::from_str(&line)
            .map_err(|e| ClientError::Protocol(format!("invalid envelope JSON: {e}")))?;
        Ok(Some(env))
    }

    /// Configures the read timeout on the underlying IPC socket (`None` blocks
    /// indefinitely until a frame arrives or the daemon closes). No-op on Windows.
    pub fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        #[cfg(unix)]
        {
            self.raw.set_read_timeout(timeout)
        }
        #[cfg(windows)]
        {
            let _ = timeout;
            Ok(())
        }
    }
}

/// Write half of an authenticated `clankerd` connection.
pub struct ClientWriter {
    writer: NdjsonWriter<RawStream>,
}

impl ClientWriter {
    pub fn send(&mut self, envelope: &Envelope) -> Result<(), ClientError> {
        self.writer.write_frame(envelope)?;
        Ok(())
    }

    pub fn send_command(
        &mut self,
        id: Option<String>,
        chat_id: Option<String>,
        turn_id: Option<String>,
        command: Command,
    ) -> Result<(), ClientError> {
        self.send(&Envelope::cmd(id, chat_id, turn_id, command))
    }

    /// Sends a daemon-local RPC request (e.g. `clankerd/list_sessions`).
    pub fn send_rpc(
        &mut self,
        id: impl Into<String>,
        method: impl Into<String>,
        params: Value,
    ) -> Result<(), ClientError> {
        self.send(&Envelope::req(id, None, None, method, params))
    }

    /// Sends a `clankerd/list_sessions` request and returns its correlation `id`.
    pub fn list_sessions(&mut self) -> Result<String, ClientError> {
        let id = next_id("rpc");
        self.send_rpc(id.clone(), LIST_SESSIONS_METHOD, json!({}))?;
        Ok(id)
    }

    /// Sends a `clankerd/attach_session` request and returns its correlation `id`.
    pub fn attach_session(&mut self, chat_id: &str, replay: bool) -> Result<String, ClientError> {
        let id = next_id("rpc");
        self.send_rpc(
            id.clone(),
            ATTACH_SESSION_METHOD,
            json!({ "chatId": chat_id, "replay": replay }),
        )?;
        Ok(id)
    }

    /// Sends a `clankerd/detach_session` request and returns its correlation `id`.
    pub fn detach_session(&mut self, chat_id: &str) -> Result<String, ClientError> {
        let id = next_id("rpc");
        self.send_rpc(
            id.clone(),
            DETACH_SESSION_METHOD,
            json!({ "chatId": chat_id }),
        )?;
        Ok(id)
    }
}

/// Authenticated welcome payload returned by `clankerd/authenticate`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Welcome {
    pub daemon: String,
    pub version: String,
    pub protocol_version: u32,
    pub pid: u32,
    #[serde(default)]
    pub shared: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binary_sha256: Option<String>,
    #[serde(default)]
    pub draining: bool,
    #[serde(default)]
    pub active_sessions: usize,
    #[serde(default)]
    pub acp_host_capabilities: bool,
    pub core: Handshake,
    #[serde(default)]
    pub services: ServiceCapabilities,
}

/// Result payload of `clankerd/drain`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrainResult {
    pub draining: bool,
    pub active_sessions: usize,
    pub state_file_removed: bool,
}

/// Summary of one live/buffered chat session returned by `clankerd/list_sessions`.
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

/// Result payload of `clankerd/list_sessions`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListSessionsResult {
    pub sessions: Vec<SessionSummary>,
}

/// Result payload of `clankerd/attach_session`.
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
    #[serde(default)]
    pub replayed: Vec<Envelope>,
    #[serde(default)]
    pub pending_approvals: Vec<Envelope>,
    #[serde(default)]
    pub dropped_count: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot: Option<Value>,
}

/// Result payload of `clankerd/detach_session`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetachSessionResult {
    pub chat_id: String,
    pub detached: bool,
    pub active: bool,
}

/// Discovery metadata persisted by `clankerd --shared` to its per-user state file.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedDaemonInfo {
    pub endpoint: String,
    pub token: String,
    pub pid: u32,
    pub protocol_version: u32,
    pub started_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub binary_sha256: Option<String>,
    #[serde(default)]
    pub draining: bool,
}

impl fmt::Debug for SharedDaemonInfo {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SharedDaemonInfo")
            .field("endpoint", &self.endpoint)
            .field("token", &"<redacted>")
            .field("pid", &self.pid)
            .field("protocol_version", &self.protocol_version)
            .field("started_at", &self.started_at)
            .field("version", &self.version)
            .field("binary_sha256", &self.binary_sha256)
            .field("draining", &self.draining)
            .finish()
    }
}

/// Options for [`connect_or_spawn_shared`].
#[derive(Debug, Clone)]
pub struct SharedDaemonOptions {
    /// Path to the `clankerd` binary used if no live shared daemon is running.
    /// Falls back to [`locate_daemon_binary`] when `None`.
    pub binary: Option<PathBuf>,
    /// Override path for the shared discovery JSON file.
    /// Defaults to [`default_shared_state_path()`].
    pub state_file: Option<PathBuf>,
    /// Optional explicit socket/pipe endpoint passed when spawning a new daemon.
    pub socket: Option<String>,
    /// Optional idle timeout (ms) passed when spawning a new shared daemon.
    pub idle_timeout_ms: Option<u64>,
    /// Timeout for connecting/authenticating to a spawned shared daemon.
    pub connect_timeout: Duration,
}

impl Default for SharedDaemonOptions {
    fn default() -> Self {
        Self {
            binary: None,
            state_file: None,
            socket: None,
            idle_timeout_ms: None,
            connect_timeout: DEFAULT_CONNECT_TIMEOUT,
        }
    }
}

/// Authenticated connection returned by [`connect_or_spawn_shared`].
pub struct SharedConnection {
    pub client: ClankerdClient,
    pub info: SharedDaemonInfo,
    /// `true` if this call spawned a fresh shared `clankerd` instance, `false`
    /// if it attached to an existing live daemon.
    pub spawned: bool,
}

/// Authenticated NDJSON client connected to a local `clankerd` endpoint.
pub struct ClankerdClient {
    endpoint: String,
    welcome: Welcome,
    reader: ClientReader,
    writer: ClientWriter,
}

impl ClankerdClient {
    /// Connects to `endpoint` (retrying briefly while a freshly-spawned daemon
    /// binds) and completes the `clankerd/authenticate` bearer-token handshake.
    pub fn connect_and_authenticate(
        endpoint: impl Into<String>,
        token: &str,
        timeout: Duration,
    ) -> Result<Self, ClientError> {
        let endpoint = endpoint.into();
        let deadline = Instant::now() + timeout;
        let stream = loop {
            match open_raw_stream(&endpoint, Some(DEFAULT_IO_TIMEOUT)) {
                Ok(s) => break s,
                Err(err) if Instant::now() < deadline => {
                    let _ = err;
                    thread::sleep(Duration::from_millis(20));
                }
                Err(source) => {
                    return Err(ClientError::ConnectTimeout { endpoint, source });
                }
            }
        };

        let read_stream = stream.try_clone()?;
        #[cfg(unix)]
        let timeout_handle = stream.try_clone()?;
        let mut reader = ClientReader {
            reader: NdjsonReader::with_max_bytes(BufReader::new(read_stream), MAX_FRAME_BYTES),
            #[cfg(unix)]
            raw: timeout_handle,
        };
        let mut writer = ClientWriter {
            writer: NdjsonWriter::new(stream),
        };

        let auth_id = next_id("auth");
        let auth_req = Envelope::req(
            auth_id.clone(),
            None,
            None,
            AUTH_METHOD,
            json!({
                "scheme": AUTH_SCHEME,
                "token": token,
            }),
        );
        writer.send(&auth_req)?;

        let frame = reader.recv()?.ok_or(ClientError::Disconnected)?;
        match frame {
            Envelope::Res {
                id,
                ok: true,
                result,
                ..
            } if id == auth_id => {
                let value = result.ok_or_else(|| {
                    ClientError::Protocol("auth response missing handshake payload".into())
                })?;
                let welcome: Welcome = serde_json::from_value(value)
                    .map_err(|e| ClientError::Protocol(format!("invalid welcome payload: {e}")))?;
                if welcome.protocol_version != PROTOCOL_VERSION {
                    return Err(ClientError::Protocol(format!(
                        "unsupported protocol version {} (expected {PROTOCOL_VERSION})",
                        welcome.protocol_version
                    )));
                }
                Ok(Self {
                    endpoint,
                    welcome,
                    reader,
                    writer,
                })
            }
            Envelope::Res {
                ok: false, error, ..
            } => {
                let err = error.unwrap_or_else(|| {
                    RpcError::new("UNAUTHENTICATED", "daemon rejected authentication")
                });
                Err(ClientError::AuthRejected {
                    code: err.code,
                    message: err.message,
                })
            }
            other => Err(ClientError::Protocol(format!(
                "unexpected frame during auth handshake: {other:?}"
            ))),
        }
    }

    pub fn endpoint(&self) -> &str {
        &self.endpoint
    }

    pub fn welcome(&self) -> &Welcome {
        &self.welcome
    }

    pub fn handshake(&self) -> &Handshake {
        &self.welcome.core
    }

    /// Configures the read timeout on the underlying IPC socket.
    pub fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        self.reader.set_read_timeout(timeout)
    }

    pub fn send(&mut self, envelope: &Envelope) -> Result<(), ClientError> {
        self.writer.send(envelope)
    }

    pub fn send_command(
        &mut self,
        id: Option<String>,
        chat_id: Option<String>,
        turn_id: Option<String>,
        command: Command,
    ) -> Result<(), ClientError> {
        self.writer.send_command(id, chat_id, turn_id, command)
    }

    pub fn recv(&mut self) -> Result<Option<Envelope>, ClientError> {
        self.reader.recv()
    }

    /// Sends a correlated `cmd` and reads until the matching `res` arrives,
    /// returning both the parsed result payload and any interleaved events/reqs.
    pub fn request_command(
        &mut self,
        chat_id: Option<String>,
        turn_id: Option<String>,
        command: Command,
    ) -> Result<(Value, Vec<Envelope>), ClientError> {
        let id = next_id("cmd");
        self.send_command(Some(id.clone()), chat_id, turn_id, command)?;
        self.wait_for_res(&id)
    }

    /// Sends a correlated daemon RPC `req` (e.g. `clankerd/list_sessions`) and
    /// reads until the matching `res` arrives, returning the result payload and
    /// any interleaved frames.
    pub fn request_rpc(
        &mut self,
        method: &str,
        params: Value,
    ) -> Result<(Value, Vec<Envelope>), ClientError> {
        let id = next_id("rpc");
        self.writer.send_rpc(id.clone(), method, params)?;
        self.wait_for_res(&id)
    }

    fn wait_for_res(&mut self, id: &str) -> Result<(Value, Vec<Envelope>), ClientError> {
        let mut interleaved = Vec::new();
        loop {
            let Some(frame) = self.recv()? else {
                return Err(ClientError::Disconnected);
            };
            match frame {
                Envelope::Res {
                    id: res_id,
                    ok,
                    result,
                    error,
                    ..
                } if res_id == id => {
                    if ok {
                        return Ok((result.unwrap_or(Value::Null), interleaved));
                    }
                    return Err(error
                        .unwrap_or_else(|| RpcError::new("RPC_ERROR", "request failed"))
                        .into());
                }
                other => interleaved.push(other),
            }
        }
    }

    /// Queries the active child CLI PIDs managed by `clankerd`.
    pub fn active_pids(&mut self) -> Result<ActivePidsResult, ClientError> {
        let (val, _) = self.request_command(None, None, Command::ActivePids { chat_id: None })?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid active_pids result: {e}")))
    }

    /// Lists live and buffered sessions tracked by `clankerd` (`clankerd/list_sessions`).
    pub fn list_sessions(&mut self) -> Result<ListSessionsResult, ClientError> {
        let (val, _) = self.request_rpc(LIST_SESSIONS_METHOD, json!({}))?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid list_sessions result: {e}")))
    }

    /// Subscribes this client to `chat_id`'s live broadcasts and optionally
    /// replays buffered events + pending approvals (`clankerd/attach_session`).
    pub fn attach_session(
        &mut self,
        chat_id: &str,
        replay: bool,
    ) -> Result<AttachSessionResult, ClientError> {
        let (val, _) = self.request_rpc(
            ATTACH_SESSION_METHOD,
            json!({ "chatId": chat_id, "replay": replay }),
        )?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid attach_session result: {e}")))
    }

    /// Unsubscribes this client from `chat_id` without killing any active turn
    /// (`clankerd/detach_session`).
    pub fn detach_session(&mut self, chat_id: &str) -> Result<DetachSessionResult, ClientError> {
        let (val, _) = self.request_rpc(DETACH_SESSION_METHOD, json!({ "chatId": chat_id }))?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid detach_session result: {e}")))
    }

    /// Marks the daemon as draining for upgrade (`clankerd/drain`), releasing its
    /// shared discovery state file so a new daemon can take over immediately.
    pub fn drain(&mut self) -> Result<DrainResult, ClientError> {
        let (val, _) = self.request_rpc(DRAIN_METHOD, json!({}))?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid drain result: {e}")))
    }

    /// Probes the daemon's service worker pool (`clanker/ping`).
    pub fn service_ping(&mut self) -> Result<ServicePingResult, ClientError> {
        let (val, _) = self.request_rpc(METHOD_SERVICE_PING, json!({}))?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid service_ping result: {e}")))
    }

    /// Executes native Rust cross-chat message search (`clanker/search.messages`).
    pub fn search_messages(
        &mut self,
        params: &SearchMessagesParams,
    ) -> Result<SearchMessagesResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode search_messages params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_SEARCH_MESSAGES, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid search_messages result: {e}")))
    }

    /// Executes native Rust historical usage & cost aggregation (`clanker/usage.summarize`).
    pub fn usage_summarize(&mut self, params: &UsageSummarizeParams) -> Result<Value, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode usage_summarize params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_USAGE_SUMMARIZE, raw)?;
        Ok(val)
    }

    /// Executes native Rust batch turn costing (`clanker/cost.batch`).
    pub fn cost_batch(&mut self, params: &CostBatchParams) -> Result<CostBatchResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode cost_batch params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_COST_BATCH, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid cost_batch result: {e}")))
    }

    pub fn chats_list(&mut self, params: &ChatsListParams) -> Result<ChatsListResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode chats_list params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_CHATS_LIST, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid chats_list result: {e}")))
    }

    pub fn chats_load(&mut self, params: &ChatLoadParams) -> Result<ChatLoadResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode chats_load params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_CHATS_LOAD, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid chats_load result: {e}")))
    }

    pub fn chats_save(&mut self, params: &ChatSaveParams) -> Result<ChatSaveResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode chats_save params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_CHATS_SAVE, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid chats_save result: {e}")))
    }

    pub fn chats_delete(
        &mut self,
        params: &ChatDeleteParams,
    ) -> Result<ChatDeleteResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode chats_delete params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_CHATS_DELETE, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid chats_delete result: {e}")))
    }

    pub fn scheduler_list(
        &mut self,
        params: &SchedulerListParams,
    ) -> Result<SchedulerListResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode scheduler_list params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_SCHEDULER_LIST, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid scheduler_list result: {e}")))
    }

    pub fn scheduler_upsert(
        &mut self,
        params: &SchedulerUpsertParams,
    ) -> Result<SchedulerUpsertResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode scheduler_upsert params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_SCHEDULER_UPSERT, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid scheduler_upsert result: {e}")))
    }

    pub fn scheduler_remove(
        &mut self,
        params: &SchedulerRemoveParams,
    ) -> Result<SchedulerRemoveResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode scheduler_remove params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_SCHEDULER_REMOVE, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid scheduler_remove result: {e}")))
    }

    pub fn scheduler_evaluate(
        &mut self,
        params: &SchedulerEvaluateParams,
    ) -> Result<SchedulerEvaluateResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode scheduler_evaluate params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_SCHEDULER_EVALUATE, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid scheduler_evaluate result: {e}")))
    }

    pub fn gateway_start(
        &mut self,
        params: &GatewayStartParams,
    ) -> Result<GatewayStatusResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode gateway_start params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_GATEWAY_START, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid gateway_start result: {e}")))
    }

    pub fn gateway_status(&mut self) -> Result<GatewayStatusResult, ClientError> {
        let (val, _) = self.request_rpc(METHOD_GATEWAY_STATUS, json!({}))?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid gateway_status result: {e}")))
    }

    pub fn gateway_stop(&mut self) -> Result<GatewayStatusResult, ClientError> {
        let (val, _) = self.request_rpc(METHOD_GATEWAY_STOP, json!({}))?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid gateway_stop result: {e}")))
    }

    /// Executes a pure deterministic Routine v1 transition on `clankerd` (`clanker/routine.reduce`).
    pub fn routine_reduce(
        &mut self,
        params: &RoutineReduceParams,
    ) -> Result<RoutineReduceResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode routine_reduce params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_ROUTINE_REDUCE, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid routine_reduce result: {e}")))
    }

    /// Reads, normalizes, and heals `projects.json` on `clankerd` (`clanker/projects.list`).
    pub fn projects_list(
        &mut self,
        params: &ProjectsListParams,
    ) -> Result<ProjectsListResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode projects_list params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_PROJECTS_LIST, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid projects_list result: {e}")))
    }

    /// Normalizes and atomically persists `projects.json` on `clankerd` (`clanker/projects.save`).
    pub fn projects_save(
        &mut self,
        params: &ProjectsSaveParams,
    ) -> Result<ProjectsSaveResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode projects_save params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_PROJECTS_SAVE, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid projects_save result: {e}")))
    }

    /// Synchronizes a chat's follow-up turn queue to `clankerd` (`clanker/queue.sync`).
    pub fn queue_sync(
        &mut self,
        params: &QueueSyncParams,
    ) -> Result<QueueStateResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode queue_sync params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_QUEUE_SYNC, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid queue_sync result: {e}")))
    }

    /// Reads the daemon-tracked queue state for a chat (`clanker/queue.get`).
    pub fn queue_get(&mut self, params: &QueueGetParams) -> Result<QueueStateResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode queue_get params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_QUEUE_GET, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid queue_get result: {e}")))
    }

    /// Clears the daemon-tracked queue state for a chat (`clanker/queue.clear`).
    pub fn queue_clear(
        &mut self,
        params: &QueueClearParams,
    ) -> Result<QueueStateResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode queue_clear params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_QUEUE_CLEAR, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid queue_clear result: {e}")))
    }

    /// Queries the daemon-hosted `clanker-ctl` socket path and token count (`clanker/ctl.info`).
    pub fn ctl_info(&mut self) -> Result<CtlInfoResult, ClientError> {
        let (val, _) = self.request_rpc(METHOD_CTL_INFO, json!({}))?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid ctl_info result: {e}")))
    }

    /// Issues a scoped per-turn `clanker-ctl` token (`clanker/ctl.issue_token`).
    pub fn ctl_issue_token(
        &mut self,
        params: &CtlIssueTokenParams,
    ) -> Result<CtlIssueTokenResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode ctl_issue_token params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_CTL_ISSUE_TOKEN, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid ctl_issue_token result: {e}")))
    }

    /// Revokes a previously issued `clanker-ctl` token (`clanker/ctl.revoke_token`).
    pub fn ctl_revoke_token(
        &mut self,
        params: &CtlRevokeTokenParams,
    ) -> Result<CtlRevokeTokenResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode ctl_revoke_token params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_CTL_REVOKE_TOKEN, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid ctl_revoke_token result: {e}")))
    }

    /// Starts a daemon-orchestrated Routine v1 run (`clanker/routine.start`).
    pub fn routine_start(
        &mut self,
        params: &RoutineStartParams,
    ) -> Result<RoutineRunResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode routine_start params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_ROUTINE_START, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid routine_start result: {e}")))
    }

    /// Lists daemon-orchestrated and persisted routine runs (`clanker/routine.list`).
    pub fn routine_list(
        &mut self,
        params: &RoutineListParams,
    ) -> Result<RoutineListResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode routine_list params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_ROUTINE_LIST, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid routine_list result: {e}")))
    }

    /// Fetches a single routine run by `run_id` (`clanker/routine.get`).
    pub fn routine_get(
        &mut self,
        params: &RoutineGetParams,
    ) -> Result<RoutineRunResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode routine_get params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_ROUTINE_GET, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid routine_get result: {e}")))
    }

    /// Dispatches a control/lifecycle event into a daemon-orchestrated routine (`clanker/routine.event`).
    pub fn routine_event(
        &mut self,
        params: &RoutineEventParams,
    ) -> Result<RoutineRunResult, ClientError> {
        let raw = serde_json::to_value(params)
            .map_err(|e| ClientError::Protocol(format!("encode routine_event params: {e}")))?;
        let (val, _) = self.request_rpc(METHOD_ROUTINE_EVENT, raw)?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid routine_event result: {e}")))
    }

    /// Requests a clean daemon shutdown (reaping all managed CLI process trees).
    pub fn shutdown_daemon(&mut self) -> Result<ShutdownResult, ClientError> {
        let (val, _) = self.request_command(None, None, Command::Shutdown { reason: None })?;
        serde_json::from_value(val)
            .map_err(|e| ClientError::Protocol(format!("invalid shutdown result: {e}")))
    }

    /// Splits this connection into independent read and write halves so a UI
    /// client (like GPUI) can stream events on a background thread while writing
    /// commands from the UI thread.
    pub fn split(self) -> (ClientReader, ClientWriter, Welcome) {
        (self.reader, self.writer, self.welcome)
    }
}

/// Default per-user shared daemon state file path.
///
/// - Unix: `$XDG_RUNTIME_DIR/clankerd/session.json`, else
///   `$HOME/.clanker/clankerd-shared.json`, else `$TMPDIR/clankerd-shared.json`.
/// - Windows: `%LOCALAPPDATA%\clanker\clankerd-shared.json`, else
///   `%USERPROFILE%\.clanker\clankerd-shared.json`, else `%TEMP%\clankerd-shared.json`.
pub fn default_shared_state_path() -> PathBuf {
    #[cfg(unix)]
    {
        if let Some(runtime_dir) = non_empty_env("XDG_RUNTIME_DIR") {
            return PathBuf::from(runtime_dir)
                .join("clankerd")
                .join("session.json");
        }
        if let Some(home) = non_empty_env("HOME") {
            return PathBuf::from(home)
                .join(".clanker")
                .join("clankerd-shared.json");
        }
        std::env::temp_dir().join("clankerd-shared.json")
    }
    #[cfg(windows)]
    {
        if let Some(local_app_data) = non_empty_env("LOCALAPPDATA") {
            return PathBuf::from(local_app_data)
                .join("clanker")
                .join("clankerd-shared.json");
        }
        if let Some(profile) = non_empty_env("USERPROFILE") {
            return PathBuf::from(profile)
                .join(".clanker")
                .join("clankerd-shared.json");
        }
        std::env::temp_dir().join("clankerd-shared.json")
    }
}

fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}

/// Reads and parses a [`SharedDaemonInfo`] JSON file at `path`.
/// Returns `Ok(None)` if the file does not exist.
pub fn read_shared_state(path: &Path) -> Result<Option<SharedDaemonInfo>, ClientError> {
    match fs::read_to_string(path) {
        Ok(raw) => {
            let info: SharedDaemonInfo = serde_json::from_str(&raw).map_err(|e| {
                ClientError::Protocol(format!("invalid shared state file {}: {e}", path.display()))
            })?;
            Ok(Some(info))
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(ClientError::Io(err)),
    }
}

fn try_connect_existing_shared(state_file: &Path) -> Option<(ClankerdClient, SharedDaemonInfo)> {
    let info = read_shared_state(state_file).ok().flatten()?;
    if info.protocol_version != PROTOCOL_VERSION
        || info.endpoint.trim().is_empty()
        || info.token.trim().is_empty()
    {
        return None;
    }
    let client =
        ClankerdClient::connect_and_authenticate(&info.endpoint, &info.token, Duration::ZERO)
            .ok()?;
    Some((client, info))
}

struct LockFileGuard(PathBuf);

impl LockFileGuard {
    fn acquire(lock_path: &Path, timeout: Duration) -> Result<Self, ClientError> {
        let deadline = Instant::now() + timeout;
        loop {
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(lock_path)
            {
                Ok(_) => return Ok(Self(lock_path.to_path_buf())),
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
                    if let Ok(meta) = fs::metadata(lock_path) {
                        if let Ok(modified) = meta.modified() {
                            if SystemTime::now()
                                .duration_since(modified)
                                .is_ok_and(|age| age > STALE_LOCK_AGE)
                            {
                                let _ = fs::remove_file(lock_path);
                                continue;
                            }
                        }
                    }
                    if Instant::now() >= deadline {
                        return Err(ClientError::Spawn(format!(
                            "timed out waiting for shared daemon lock {}",
                            lock_path.display()
                        )));
                    }
                    thread::sleep(Duration::from_millis(25));
                }
                Err(err) => return Err(ClientError::Io(err)),
            }
        }
    }
}

impl Drop for LockFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Connects to an existing live shared `clankerd` discovered via `opts.state_file`
/// (verifying the bearer auth handshake), or spawns a detached
/// `clankerd --shared --state-file <path>` if absent or stale.
pub fn connect_or_spawn_shared(opts: SharedDaemonOptions) -> Result<SharedConnection, ClientError> {
    let state_file = opts.state_file.unwrap_or_else(default_shared_state_path);

    if let Some((client, info)) = try_connect_existing_shared(&state_file) {
        return Ok(SharedConnection {
            client,
            info,
            spawned: false,
        });
    }

    if let Some(parent) = state_file.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)?;
    }

    let lock_name = format!(
        ".{}.lock",
        state_file
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("clankerd-shared")
    );
    let lock_path = state_file.with_file_name(lock_name);
    let _lock = LockFileGuard::acquire(&lock_path, opts.connect_timeout)?;

    // Re-check under the startup lock in case a concurrent client just spawned the daemon.
    if let Some((client, info)) = try_connect_existing_shared(&state_file) {
        return Ok(SharedConnection {
            client,
            info,
            spawned: false,
        });
    }

    let binary = opts
        .binary
        .or_else(|| locate_daemon_binary(&[]))
        .ok_or_else(|| {
            ClientError::Spawn(
                "could not locate clankerd binary (pass SharedDaemonOptions::binary or set CLANKERD_BIN)"
                    .into(),
            )
        })?;

    let mut cmd = ProcessCommand::new(&binary);
    cmd.arg("--shared")
        .arg("--state-file")
        .arg(&state_file)
        .env_remove("CLANKERD_TOKEN")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some(socket) = &opts.socket {
        cmd.arg("--socket").arg(socket);
    }
    if let Some(ms) = opts.idle_timeout_ms {
        cmd.arg("--idle-timeout-ms").arg(ms.to_string());
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| ClientError::Spawn(format!("{}: {e}", binary.display())))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| ClientError::Spawn("clankerd stdout not piped".into()))?;
    let mut line = String::new();
    BufReader::new(stdout)
        .read_line(&mut line)
        .map_err(|e| ClientError::Spawn(format!("failed reading ready line: {e}")))?;

    let _ready: ReadyLine = serde_json::from_str(&line).map_err(|e| {
        let _ = child.kill();
        let _ = child.wait();
        ClientError::Spawn(format!("invalid ready line ({line:?}): {e}"))
    })?;

    // Intentionally drop `child` without killing so the shared daemon persists
    // independently of the client that spawned it.
    drop(child);

    let info = read_shared_state(&state_file)?.ok_or_else(|| {
        ClientError::Spawn(format!(
            "shared clankerd did not write state file {}",
            state_file.display()
        ))
    })?;

    let client = ClankerdClient::connect_and_authenticate(
        &info.endpoint,
        &info.token,
        opts.connect_timeout,
    )?;
    Ok(SharedConnection {
        client,
        info,
        spawned: true,
    })
}

/// Ready line printed by `clankerd` on stdout once its listener is bound.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadyLine {
    pub name: String,
    pub version: String,
    pub protocol_version: u32,
    pub transport: String,
    pub endpoint: String,
    pub pid: u32,
}

/// Spawn options for launching a managed local `clankerd` child process.
#[derive(Debug, Clone)]
pub struct SpawnOptions {
    pub binary: PathBuf,
    pub socket: Option<String>,
    pub token: String,
    pub parent_pid: Option<u32>,
    pub idle_timeout_ms: Option<u64>,
}

/// Handle to a locally spawned `clankerd` process. Kills the child on drop if
/// it has not already exited cleanly.
pub struct DaemonHandle {
    child: Child,
    ready: ReadyLine,
    token: String,
    stderr: Arc<Mutex<String>>,
    stderr_thread: Option<thread::JoinHandle<()>>,
}

impl DaemonHandle {
    pub fn spawn(opts: SpawnOptions) -> Result<Self, ClientError> {
        let mut cmd = ProcessCommand::new(&opts.binary);
        if let Some(socket) = &opts.socket {
            cmd.arg("--socket").arg(socket);
        }
        if let Some(pid) = opts.parent_pid {
            cmd.arg("--parent-pid").arg(pid.to_string());
        }
        if let Some(ms) = opts.idle_timeout_ms {
            cmd.arg("--idle-timeout-ms").arg(ms.to_string());
        }
        cmd.env("CLANKERD_TOKEN", &opts.token)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| ClientError::Spawn(format!("{}: {e}", opts.binary.display())))?;

        let stderr = Arc::new(Mutex::new(String::new()));
        let stderr_thread = child.stderr.take().map(|mut pipe| {
            let sink = Arc::clone(&stderr);
            thread::spawn(move || {
                let mut buf = String::new();
                let _ = pipe.read_to_string(&mut buf);
                if let Ok(mut guard) = sink.lock() {
                    guard.push_str(&buf);
                }
            })
        });

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| ClientError::Spawn("clankerd stdout not piped".into()))?;
        let mut line = String::new();
        BufReader::new(stdout)
            .read_line(&mut line)
            .map_err(|e| ClientError::Spawn(format!("failed reading ready line: {e}")))?;

        let ready: ReadyLine = serde_json::from_str(&line).map_err(|e| {
            let _ = child.kill();
            let _ = child.wait();
            let err_text = stderr.lock().map(|g| g.clone()).unwrap_or_default();
            ClientError::Spawn(format!(
                "invalid ready line ({line:?}): {e}; stderr: {err_text}"
            ))
        })?;

        Ok(Self {
            child,
            ready,
            token: opts.token,
            stderr,
            stderr_thread,
        })
    }

    pub fn ready(&self) -> &ReadyLine {
        &self.ready
    }

    pub fn endpoint(&self) -> &str {
        &self.ready.endpoint
    }

    pub fn connect(&self) -> Result<ClankerdClient, ClientError> {
        ClankerdClient::connect_and_authenticate(
            self.endpoint(),
            &self.token,
            DEFAULT_CONNECT_TIMEOUT,
        )
    }

    pub fn wait_exit(&mut self, timeout: Duration) -> Option<ExitStatus> {
        let deadline = Instant::now() + timeout;
        loop {
            if let Ok(Some(status)) = self.child.try_wait() {
                return Some(status);
            }
            if Instant::now() >= deadline {
                return None;
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    pub fn stderr(&mut self) -> String {
        if self.child.try_wait().ok().flatten().is_some() {
            if let Some(t) = self.stderr_thread.take() {
                let _ = t.join();
            }
        }
        self.stderr.lock().map(|g| g.clone()).unwrap_or_default()
    }
}

impl Drop for DaemonHandle {
    fn drop(&mut self) {
        if self.child.try_wait().ok().flatten().is_none() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
        if let Some(t) = self.stderr_thread.take() {
            let _ = t.join();
        }
    }
}

/// Locates a built `clankerd` binary relative to an executable or repo root.
pub fn locate_daemon_binary(extra_roots: &[&Path]) -> Option<PathBuf> {
    let bin_name = if cfg!(windows) {
        "clankerd.exe"
    } else {
        "clankerd"
    };
    if let Ok(override_path) = std::env::var("CLANKERD_BIN") {
        let p = PathBuf::from(override_path);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join(bin_name);
            if sibling.is_file() {
                return Some(sibling);
            }
        }
    }
    if let Ok(target_dir) = std::env::var("CARGO_TARGET_DIR") {
        for profile in ["release", "debug"] {
            let p = PathBuf::from(&target_dir).join(profile).join(bin_name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    for root in extra_roots {
        for rel in [
            PathBuf::from("core/target/release").join(bin_name),
            PathBuf::from("core/target/debug").join(bin_name),
            PathBuf::from("extensions/chat/bin").join(bin_name),
        ] {
            let p = root.join(rel);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_state_path_and_read_missing_returns_none() {
        let path = default_shared_state_path();
        assert!(path.file_name().is_some());

        let missing = std::env::temp_dir().join(format!(
            "clanker-client-missing-{}.json",
            std::process::id()
        ));
        let _ = fs::remove_file(&missing);
        assert_eq!(read_shared_state(&missing).unwrap(), None);
    }

    #[test]
    fn shared_daemon_info_redacts_token_in_debug() {
        let info = SharedDaemonInfo {
            endpoint: "/tmp/test.sock".into(),
            token: "secret-token-value-12345678901234567890".into(),
            pid: 42,
            protocol_version: PROTOCOL_VERSION,
            started_at: 123456789,
            version: Some("0.5.7".into()),
            binary_sha256: Some("a".repeat(64)),
            draining: false,
        };
        let dbg = format!("{info:?}");
        assert!(!dbg.contains(&info.token));
        assert!(dbg.contains("<redacted>"));
    }
}
