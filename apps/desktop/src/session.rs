//! Headless-testable shared `clankerd` session runtime for Clanker Desktop.
//!
//! Connects to (or spawns) the shared per-user `clankerd` daemon via
//! `clanker_client`, performs `list_sessions` and `attach_session(chat_id, true)`
//! with replay, and streams replayed + live `Envelope`s from a background
//! `ClientReader` thread into an `mpsc` channel consumed by `DesktopAppState`.
//!
//! Dropping `DesktopSessionRuntime` cleanly detaches the active chat without
//! interrupting active turns or shutting down the shared `clankerd`.

use std::collections::{BTreeMap, HashMap};
use std::io::ErrorKind;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use clanker_client::{
    connect_or_spawn_shared, AttachSessionResult, ClankerdClient, ClientError, ClientReader,
    ClientWriter, DetachSessionResult, ListSessionsResult, SessionSummary, SharedDaemonInfo,
    SharedDaemonOptions, Welcome, ATTACH_SESSION_METHOD, DETACH_SESSION_METHOD,
    LIST_SESSIONS_METHOD,
};
use clanker_protocol::{
    Command, Envelope, FramingError, PermissionMode, RespondApprovalCommand, StartTurnCommand,
    StopMode,
};
use serde_json::{json, Value};

use crate::state::{DesktopAppState, QueuedPrompt};

const READER_POLL_TIMEOUT: Duration = Duration::from_millis(150);

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn next_id(prefix: &str) -> String {
    format!("{prefix}-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed))
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Scope for an interactive approval response.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApprovalScope {
    Once,
    Always,
}

/// Parameters for starting a new turn on `clankerd`.
#[derive(Debug, Clone)]
pub struct SendTurnRequest {
    pub chat_id: String,
    pub turn_id: Option<String>,
    pub agent: String,
    pub prompt: String,
    pub cwd: String,
    pub model: Option<String>,
    pub permission_mode: Option<PermissionMode>,
    pub interactive: Option<bool>,
    pub binary_path: Option<String>,
}

impl SendTurnRequest {
    /// Builds a standard interactive turn request, inferring the provider agent
    /// from `model_id` (e.g. `claude-*` -> `"claude"`, `gpt-*` -> `"codex"`).
    pub fn from_model(
        chat_id: impl Into<String>,
        prompt: impl Into<String>,
        cwd: impl Into<String>,
        model_id: &str,
    ) -> Self {
        let (agent, model) = resolve_agent_and_model(model_id);
        Self {
            chat_id: chat_id.into(),
            turn_id: None,
            agent: agent.to_owned(),
            prompt: prompt.into(),
            cwd: cwd.into(),
            model,
            permission_mode: Some(PermissionMode::Ask),
            interactive: Some(true),
            binary_path: None,
        }
    }
}

/// Maps a desktop model choice ID into `(agent, optional_model_override)`.
pub fn resolve_agent_and_model(model_id: &str) -> (&'static str, Option<String>) {
    let trimmed = model_id.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("auto") {
        return ("claude", None);
    }
    let lower = trimmed.to_ascii_lowercase();
    let agent = if lower.starts_with("claude") {
        "claude"
    } else if lower.starts_with("gpt")
        || lower.starts_with("codex")
        || lower.starts_with("o1")
        || lower.starts_with("o3")
        || lower.starts_with("o4")
    {
        "codex"
    } else if lower.starts_with("gemini") {
        "gemini"
    } else if lower.starts_with("copilot") {
        "copilot"
    } else {
        "claude"
    };
    (agent, Some(trimmed.to_owned()))
}

/// Events emitted by [`DesktopSessionRuntime`] into its `mpsc` channel for
/// reduction into [`DesktopAppState`].
#[derive(Debug, Clone)]
pub enum SessionRuntimeEvent {
    SessionsListed(Vec<SessionSummary>),
    SessionAttached(AttachSessionResult),
    SessionDetached(DetachSessionResult),
    Envelope(Envelope),
    ApprovalSettled {
        chat_id: Option<String>,
        action_id: String,
        already_settled: bool,
    },
    RpcError {
        id: String,
        code: String,
        message: String,
    },
    Disconnected(Option<String>),
}

#[derive(Debug, Clone)]
enum PendingRpc {
    ListSessions,
    AttachSession,
    DetachSession,
    RespondApproval {
        chat_id: Option<String>,
        action_id: String,
    },
    Command,
}

/// Non-blocking session runtime bridging `clankerd` IPC and the desktop UI.
pub struct DesktopSessionRuntime {
    writer: Mutex<ClientWriter>,
    rx: Mutex<Receiver<SessionRuntimeEvent>>,
    attached_chat_id: Mutex<Option<String>>,
    pending_rpcs: Arc<Mutex<HashMap<String, PendingRpc>>>,
    stop_flag: Arc<AtomicBool>,
    #[cfg_attr(not(unix), allow(dead_code))]
    reader_thread: Mutex<Option<JoinHandle<()>>>,
    welcome: Welcome,
    endpoint: String,
    shared_info: Option<SharedDaemonInfo>,
    spawned_daemon: bool,
}

impl DesktopSessionRuntime {
    /// Discovers a live shared per-user `clankerd` (or spawns one detached),
    /// lists live sessions, optionally attaches to `initial_chat_id` (or the
    /// first live session) with replay enabled, and starts the background
    /// envelope reader thread.
    pub fn connect_shared(
        opts: SharedDaemonOptions,
        initial_chat_id: Option<&str>,
    ) -> Result<Self, ClientError> {
        let conn = connect_or_spawn_shared(opts)?;
        Self::from_connected_client(conn.client, Some(conn.info), conn.spawned, initial_chat_id)
    }

    /// Wraps an already-authenticated `ClankerdClient` into a non-blocking
    /// session runtime with initial `list_sessions` + optional replay attach.
    pub fn from_connected_client(
        mut client: ClankerdClient,
        shared_info: Option<SharedDaemonInfo>,
        spawned_daemon: bool,
        initial_chat_id: Option<&str>,
    ) -> Result<Self, ClientError> {
        let endpoint = client.endpoint().to_owned();
        let listed = client.list_sessions()?;

        let target_chat = initial_chat_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| {
                listed
                    .sessions
                    .iter()
                    .find(|s| s.active)
                    .or_else(|| listed.sessions.first())
                    .map(|s| s.chat_id.clone())
            });

        let initial_attach = match target_chat.as_deref() {
            Some(chat_id) => Some(client.attach_session(chat_id, true)?),
            None => None,
        };

        let (tx, rx) = mpsc::channel();
        let _ = tx.send(SessionRuntimeEvent::SessionsListed(listed.sessions));
        if let Some(attach) = initial_attach {
            let _ = tx.send(SessionRuntimeEvent::SessionAttached(attach));
        }

        let (reader, writer, welcome) = client.split();
        let _ = reader.set_read_timeout(Some(READER_POLL_TIMEOUT));

        let pending_rpcs = Arc::new(Mutex::new(HashMap::new()));
        let stop_flag = Arc::new(AtomicBool::new(false));

        let thread_pending = Arc::clone(&pending_rpcs);
        let thread_stop = Arc::clone(&stop_flag);
        let reader_thread = thread::Builder::new()
            .name("clanker-desktop-session-reader".into())
            .spawn(move || reader_loop(reader, tx, thread_pending, thread_stop))
            .map_err(ClientError::Io)?;

        Ok(Self {
            writer: Mutex::new(writer),
            rx: Mutex::new(rx),
            attached_chat_id: Mutex::new(target_chat),
            pending_rpcs,
            stop_flag,
            reader_thread: Mutex::new(Some(reader_thread)),
            welcome,
            endpoint,
            shared_info,
            spawned_daemon,
        })
    }

    pub fn endpoint(&self) -> &str {
        &self.endpoint
    }

    pub fn welcome(&self) -> &Welcome {
        &self.welcome
    }

    pub fn shared_info(&self) -> Option<&SharedDaemonInfo> {
        self.shared_info.as_ref()
    }

    pub fn spawned_daemon(&self) -> bool {
        self.spawned_daemon
    }

    pub fn attached_chat_id(&self) -> Option<String> {
        lock(&self.attached_chat_id).clone()
    }

    /// Non-blocking poll for the next runtime event.
    pub fn try_recv(&self) -> Option<SessionRuntimeEvent> {
        lock(&self.rx).try_recv().ok()
    }

    /// Blocks up to `timeout` waiting for the next runtime event.
    pub fn recv_timeout(&self, timeout: Duration) -> Option<SessionRuntimeEvent> {
        lock(&self.rx).recv_timeout(timeout).ok()
    }

    /// Drains all currently queued runtime events without blocking.
    pub fn drain_events(&self) -> Vec<SessionRuntimeEvent> {
        let rx = lock(&self.rx);
        let mut out = Vec::new();
        while let Ok(ev) = rx.try_recv() {
            out.push(ev);
        }
        out
    }

    /// Drains pending runtime events, folds them into `state`, and automatically
    /// starts any queued prompt popped when a turn completes. Returns the number
    /// of runtime events processed.
    pub fn drain_and_apply(&self, state: &mut DesktopAppState) -> usize {
        let events = self.drain_events();
        let count = events.len();
        for event in events {
            if let Some(next_queued) = apply_runtime_event(state, event) {
                let cwd = state
                    .chats
                    .get(&next_queued.chat_id)
                    .map(|c| c.project_root.clone())
                    .unwrap_or_else(|| state.default_project_root.clone());
                if let Some(chat) = state.chats.get_mut(&next_queued.chat_id) {
                    chat.model_id = next_queued.model_id.clone();
                    chat.push_user_prompt(next_queued.text.clone());
                }
                let req = SendTurnRequest::from_model(
                    next_queued.chat_id,
                    next_queued.text,
                    cwd,
                    &next_queued.model_id,
                );
                let _ = self.send_turn(req);
            }
        }
        count
    }

    /// Requests a refreshed snapshot of live/buffered sessions from `clankerd`.
    pub fn refresh_sessions(&self) -> Result<(), ClientError> {
        let id = next_id("desk-rpc");
        self.send_tracked_rpc(
            id,
            LIST_SESSIONS_METHOD,
            json!({}),
            PendingRpc::ListSessions,
        )
    }

    /// Switches this client to `chat_id`: detaches the previously attached chat
    /// without killing its turn, and attaches `chat_id` with replay enabled.
    pub fn switch_session(&self, chat_id: &str) -> Result<(), ClientError> {
        let previous = {
            let mut guard = lock(&self.attached_chat_id);
            let prev = guard.clone();
            *guard = Some(chat_id.to_owned());
            prev
        };

        if let Some(old_chat) = previous {
            if old_chat != chat_id {
                let det_id = next_id("desk-rpc");
                let _ = self.send_tracked_rpc(
                    det_id,
                    DETACH_SESSION_METHOD,
                    json!({ "chatId": old_chat }),
                    PendingRpc::DetachSession,
                );
            }
        }

        let att_id = next_id("desk-rpc");
        self.send_tracked_rpc(
            att_id,
            ATTACH_SESSION_METHOD,
            json!({ "chatId": chat_id, "replay": true }),
            PendingRpc::AttachSession,
        )
    }

    /// Sends a non-blocking `start_turn` command to `clankerd` and returns the
    /// generated/selected `turn_id`.
    pub fn send_turn(&self, req: SendTurnRequest) -> Result<String, ClientError> {
        let previous = {
            let mut guard = lock(&self.attached_chat_id);
            let prev = guard.clone();
            *guard = Some(req.chat_id.clone());
            prev
        };

        if let Some(old_chat) = previous {
            if old_chat != req.chat_id {
                let det_id = next_id("desk-rpc");
                let _ = self.send_tracked_rpc(
                    det_id,
                    DETACH_SESSION_METHOD,
                    json!({ "chatId": old_chat }),
                    PendingRpc::DetachSession,
                );
            }
        }

        let cmd_id = next_id("desk-cmd");
        let turn_id = req.turn_id.unwrap_or_else(|| next_id("turn"));
        let cmd = Command::StartTurn(Box::new(StartTurnCommand {
            agent: req.agent,
            prompt: req.prompt,
            cwd: req.cwd,
            attachments: Vec::new(),
            attachments_dir: None,
            knowledge_dirs: Vec::new(),
            model: req.model,
            effort: None,
            resume: None,
            fresh_prompt: None,
            permission_mode: req.permission_mode,
            interactive: req.interactive,
            plan_mode: None,
            session_name: None,
            compact: None,
            auto_compact: None,
            keep_agy_warm: None,
            agy_idle_ms: None,
            codex_idle_ms: None,
            prompt_reactions: None,
            codex_command: None,
            codex_command_args: Vec::new(),
            acp_command: None,
            acp_command_args: Vec::new(),
            acp_client_capabilities: None,
            attempt: None,
            account_id: None,
            env: BTreeMap::new(),
            binary_path: req.binary_path,
            agy_home: None,
            session_dir: None,
            workspace_roots: None,
        }));

        self.send_tracked_command(
            cmd_id,
            Some(req.chat_id),
            Some(turn_id.clone()),
            cmd,
            PendingRpc::Command,
        )?;
        Ok(turn_id)
    }

    /// Sends a non-blocking `stop_turn` command for `chat_id`.
    pub fn stop_turn(&self, chat_id: &str, mode: StopMode) -> Result<(), ClientError> {
        let cmd_id = next_id("desk-cmd");
        self.send_tracked_command(
            cmd_id,
            Some(chat_id.to_owned()),
            None,
            Command::StopTurn { mode },
            PendingRpc::Command,
        )
    }

    /// Sends a non-blocking `respond_approval` for the currently attached chat.
    pub fn respond_approval(
        &self,
        action_id: &str,
        allow: bool,
        scope: ApprovalScope,
    ) -> Result<(), ClientError> {
        let chat_id = self.attached_chat_id();
        self.respond_approval_for_chat(chat_id.as_deref(), action_id, allow, scope)
    }

    /// Sends a non-blocking `respond_approval` targeting an explicit `chat_id`.
    pub fn respond_approval_for_chat(
        &self,
        chat_id: Option<&str>,
        action_id: &str,
        allow: bool,
        scope: ApprovalScope,
    ) -> Result<(), ClientError> {
        let cmd_id = next_id("desk-cmd");
        let cmd = Command::RespondApproval(RespondApprovalCommand {
            action_id: action_id.to_owned(),
            option_id: None,
            outcome: None,
            approved: Some(allow),
            always: Some(scope == ApprovalScope::Always),
        });
        let chat_id_owned = chat_id.map(str::to_owned);
        self.send_tracked_command(
            cmd_id,
            chat_id_owned.clone(),
            None,
            cmd,
            PendingRpc::RespondApproval {
                chat_id: chat_id_owned,
                action_id: action_id.to_owned(),
            },
        )
    }

    /// Detaches the currently attached chat without interrupting active turns
    /// or stopping the shared `clankerd`.
    pub fn detach(&self) -> Result<(), ClientError> {
        let current = lock(&self.attached_chat_id).take();
        if let Some(chat_id) = current {
            let det_id = next_id("desk-rpc");
            self.send_tracked_rpc(
                det_id,
                DETACH_SESSION_METHOD,
                json!({ "chatId": chat_id }),
                PendingRpc::DetachSession,
            )?;
        }
        Ok(())
    }

    fn send_tracked_rpc(
        &self,
        id: String,
        method: &str,
        params: Value,
        pending: PendingRpc,
    ) -> Result<(), ClientError> {
        lock(&self.pending_rpcs).insert(id.clone(), pending);
        let res = lock(&self.writer).send_rpc(id.clone(), method, params);
        if res.is_err() {
            lock(&self.pending_rpcs).remove(&id);
        }
        res
    }

    fn send_tracked_command(
        &self,
        id: String,
        chat_id: Option<String>,
        turn_id: Option<String>,
        command: Command,
        pending: PendingRpc,
    ) -> Result<(), ClientError> {
        lock(&self.pending_rpcs).insert(id.clone(), pending);
        let res = lock(&self.writer).send_command(Some(id.clone()), chat_id, turn_id, command);
        if res.is_err() {
            lock(&self.pending_rpcs).remove(&id);
        }
        res
    }
}

impl Drop for DesktopSessionRuntime {
    fn drop(&mut self) {
        // Best-effort detach before closing so shared clankerd + active turns stay alive.
        let _ = self.detach();
        self.stop_flag.store(true, Ordering::Relaxed);
        #[cfg(unix)]
        if let Some(handle) = lock(&self.reader_thread).take() {
            let _ = handle.join();
        }
    }
}

/// Applies one [`SessionRuntimeEvent`] to [`DesktopAppState`].
/// Returns `Some(QueuedPrompt)` when a `TurnComplete` frees a chat with a
/// queued prompt waiting to dispatch.
pub fn apply_runtime_event(
    state: &mut DesktopAppState,
    event: SessionRuntimeEvent,
) -> Option<QueuedPrompt> {
    match event {
        SessionRuntimeEvent::SessionsListed(sessions) => {
            state.daemon_connected = true;
            state.apply_session_list(sessions);
            None
        }
        SessionRuntimeEvent::SessionAttached(attach) => {
            state.daemon_connected = true;
            let chat_id = attach.chat_id.clone();
            state.apply_attach_result(attach);
            state.set_active_chat(chat_id);
            None
        }
        SessionRuntimeEvent::SessionDetached(detached) => {
            if let Some(chat) = state.chats.get_mut(&detached.chat_id) {
                chat.running = detached.active;
                chat.subscribers = chat
                    .subscribers
                    .saturating_sub(usize::from(detached.detached));
            }
            None
        }
        SessionRuntimeEvent::Envelope(env) => state.apply_envelope(&env),
        SessionRuntimeEvent::ApprovalSettled {
            chat_id, action_id, ..
        } => {
            state.settle_approval_locally(chat_id.as_deref(), &action_id);
            None
        }
        SessionRuntimeEvent::RpcError { code, message, .. } => {
            if let Some(chat) = state.active_chat_mut() {
                chat.items.push(crate::state::TranscriptItem {
                    role: crate::state::MessageRole::Notice,
                    text: format!("Daemon RPC error ({code}): {message}"),
                });
            }
            None
        }
        SessionRuntimeEvent::Disconnected(_) => {
            state.daemon_connected = false;
            None
        }
    }
}

fn reader_loop(
    mut reader: ClientReader,
    tx: Sender<SessionRuntimeEvent>,
    pending_rpcs: Arc<Mutex<HashMap<String, PendingRpc>>>,
    stop_flag: Arc<AtomicBool>,
) {
    while !stop_flag.load(Ordering::Relaxed) {
        match reader.recv() {
            Ok(Some(env)) => {
                let runtime_event = match env {
                    Envelope::Res {
                        ref id,
                        ok,
                        ref result,
                        ref error,
                        ..
                    } => {
                        let tracked = lock(&pending_rpcs).remove(id);
                        match tracked {
                            Some(PendingRpc::ListSessions) if ok => result
                                .clone()
                                .and_then(|v| serde_json::from_value::<ListSessionsResult>(v).ok())
                                .map(|r| SessionRuntimeEvent::SessionsListed(r.sessions))
                                .unwrap_or(SessionRuntimeEvent::Envelope(env)),
                            Some(PendingRpc::AttachSession) if ok => result
                                .clone()
                                .and_then(|v| serde_json::from_value::<AttachSessionResult>(v).ok())
                                .map(SessionRuntimeEvent::SessionAttached)
                                .unwrap_or(SessionRuntimeEvent::Envelope(env)),
                            Some(PendingRpc::DetachSession) if ok => result
                                .clone()
                                .and_then(|v| serde_json::from_value::<DetachSessionResult>(v).ok())
                                .map(SessionRuntimeEvent::SessionDetached)
                                .unwrap_or(SessionRuntimeEvent::Envelope(env)),
                            Some(PendingRpc::RespondApproval { chat_id, action_id }) if ok => {
                                let already_settled = result
                                    .as_ref()
                                    .and_then(|v| v.get("alreadySettled"))
                                    .and_then(Value::as_bool)
                                    .unwrap_or(false);
                                SessionRuntimeEvent::ApprovalSettled {
                                    chat_id,
                                    action_id,
                                    already_settled,
                                }
                            }
                            Some(_) if !ok => {
                                let (code, message) = error
                                    .as_ref()
                                    .map(|e| (e.code.clone(), e.message.clone()))
                                    .unwrap_or_else(|| {
                                        ("RPC_ERROR".into(), "daemon request failed".into())
                                    });
                                SessionRuntimeEvent::RpcError {
                                    id: id.clone(),
                                    code,
                                    message,
                                }
                            }
                            _ => SessionRuntimeEvent::Envelope(env),
                        }
                    }
                    other => SessionRuntimeEvent::Envelope(other),
                };

                if tx.send(runtime_event).is_err() {
                    break;
                }
            }
            Ok(None) => {
                if !stop_flag.load(Ordering::Relaxed) {
                    let _ = tx.send(SessionRuntimeEvent::Disconnected(None));
                }
                break;
            }
            Err(err) if is_timeout_error(&err) => continue,
            Err(err) => {
                if !stop_flag.load(Ordering::Relaxed) {
                    let _ = tx.send(SessionRuntimeEvent::Disconnected(Some(err.to_string())));
                }
                break;
            }
        }
    }
}

fn is_timeout_error(err: &ClientError) -> bool {
    match err {
        ClientError::Io(io_err) | ClientError::Framing(FramingError::Io(io_err)) => {
            matches!(io_err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut)
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_agent_and_model_from_choice_id() {
        assert_eq!(resolve_agent_and_model("auto"), ("claude", None));
        assert_eq!(
            resolve_agent_and_model("claude-sonnet-5-5-high"),
            ("claude", Some("claude-sonnet-5-5-high".into()))
        );
        assert_eq!(
            resolve_agent_and_model("gpt-6.1-sol-high"),
            ("codex", Some("gpt-6.1-sol-high".into()))
        );
        assert_eq!(
            resolve_agent_and_model("gemini-4-neon-high"),
            ("gemini", Some("gemini-4-neon-high".into()))
        );
    }

    #[cfg(unix)]
    mod unix_integration {
        use super::*;
        use clanker_client::{locate_daemon_binary, read_shared_state, ClankerdClient};
        use std::os::unix::fs::PermissionsExt;
        use std::path::{Path, PathBuf};
        use std::time::{Instant, SystemTime, UNIX_EPOCH};

        fn temp_test_dir(prefix: &str) -> PathBuf {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            dir
        }

        fn write_script(dir: &Path, name: &str, body: &str) -> PathBuf {
            let path = dir.join(name);
            std::fs::write(&path, body).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        }

        fn find_clankerd_binary() -> Option<PathBuf> {
            let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
            let repo_root = manifest_dir.parent().and_then(|p| p.parent());
            let mut roots: Vec<&Path> = Vec::new();
            if let Some(root) = repo_root {
                roots.push(root);
            }
            locate_daemon_binary(&roots)
        }

        fn wait_until(timeout: Duration, mut pred: impl FnMut() -> bool) -> bool {
            let deadline = Instant::now() + timeout;
            while Instant::now() < deadline {
                if pred() {
                    return true;
                }
                thread::sleep(Duration::from_millis(25));
            }
            pred()
        }

        fn shutdown_shared_daemon(state_file: &Path) {
            if let Ok(Some(info)) = read_shared_state(state_file) {
                if let Ok(mut client) = ClankerdClient::connect_and_authenticate(
                    &info.endpoint,
                    &info.token,
                    Duration::from_secs(3),
                ) {
                    let _ = client.shutdown_daemon();
                }
            }
        }

        #[test]
        fn live_shared_daemon_attach_replay_switch_approval_and_detach_on_drop() {
            let Some(binary) = find_clankerd_binary() else {
                eprintln!(
                    "skipping live clankerd integration test: clankerd binary not built in workspace"
                );
                return;
            };

            let dir = temp_test_dir("clanker-desktop-shared-rt");
            let state_file = dir.join("shared.json");
            let socket_path = dir.join("shared.sock").to_string_lossy().into_owned();
            let gate_file = dir.join("turn.gate");
            let stdin_log = dir.join("approval-stdin.log");

            // Fake Claude CLI that:
            // 1. Emits init + delta ("Hello ") + approval_required ("req-desk-1")
            // 2. Waits for control_response on stdin (logs it) AND gate_file
            // 3. Emits delta ("world!") + result & exits.
            let script = write_script(
                &dir,
                "fake-claude-desktop.sh",
                &format!(
                    r#"#!/bin/sh
printf '%s\n' '{{"type":"system","subtype":"init","session_id":"sess-d1","model":"claude-sonnet-4-6"}}'
printf '%s\n' '{{"type":"assistant","message":{{"model":"claude-sonnet-4-6","content":[{{"type":"text","text":"Hello "}}]}}}}'
printf '%s\n' '{{"type":"control_request","request_id":"req-desk-1","request":{{"subtype":"can_use_tool","tool_name":"Bash","input":{{"command":"echo desktop-ok"}}}}}}'
while IFS= read -r line; do
  case "$line" in
    *control_response*)
      echo "$line" >> '{log}'
      break
      ;;
  esac
done
while [ ! -f '{gate}' ]; do
  sleep 0.04
done
printf '%s\n' '{{"type":"assistant","message":{{"model":"claude-sonnet-4-6","content":[{{"type":"text","text":"world!"}}]}}}}'
printf '%s\n' '{{"type":"result","subtype":"success","session_id":"sess-d1","is_error":false,"result":"Hello world!"}}'
"#,
                    log = stdin_log.display(),
                    gate = gate_file.display(),
                ),
            );

            let opts = SharedDaemonOptions {
                binary: Some(binary.clone()),
                state_file: Some(state_file.clone()),
                socket: Some(socket_path),
                idle_timeout_ms: Some(0),
                connect_timeout: Duration::from_secs(5),
            };

            // Runtime 1 spawns shared clankerd and starts a live turn on chat-alpha.
            let rt1 = DesktopSessionRuntime::connect_shared(opts.clone(), None)
                .expect("connect_shared rt1");
            assert!(rt1.spawned_daemon());
            assert!(rt1.welcome().shared);

            let mut state1 = DesktopAppState::initial(dir.to_string_lossy().into_owned());
            state1.set_active_chat("chat-alpha");
            rt1.send_turn(SendTurnRequest {
                chat_id: "chat-alpha".into(),
                turn_id: Some("turn-alpha-1".into()),
                agent: "claude".into(),
                prompt: "run echo".into(),
                cwd: dir.to_string_lossy().into_owned(),
                model: Some("claude-sonnet-4-6".into()),
                permission_mode: Some(PermissionMode::Ask),
                interactive: Some(true),
                binary_path: Some(script.to_string_lossy().into_owned()),
            })
            .expect("send_turn");

            // Wait until Runtime 1 sees both the first delta and the pending approval.
            assert!(
                wait_until(Duration::from_secs(6), || {
                    rt1.drain_and_apply(&mut state1);
                    state1
                        .chats
                        .get("chat-alpha")
                        .is_some_and(|c| !c.pending_approvals.is_empty() && !c.items.is_empty())
                }),
                "rt1 did not receive initial delta + pending approval"
            );

            // Runtime 2 attaches to the SAME shared daemon and switches to chat-alpha with replay!
            let rt2 = DesktopSessionRuntime::connect_shared(opts.clone(), Some("chat-alpha"))
                .expect("connect_shared rt2");
            assert!(
                !rt2.spawned_daemon(),
                "rt2 must reuse existing shared daemon"
            );

            let mut state2 = DesktopAppState::initial(dir.to_string_lossy().into_owned());
            assert!(
                wait_until(Duration::from_secs(5), || {
                    rt2.drain_and_apply(&mut state2);
                    state2.chats.get("chat-alpha").is_some_and(|c| {
                        c.items.iter().any(|i| i.text.contains("Hello "))
                            && c.pending_approvals
                                .iter()
                                .any(|p| p.action_id == "req-desk-1")
                    })
                }),
                "rt2 did not receive replayed delta + pending approval"
            );

            // Re-switching to chat-alpha replays idempotently with zero duplicated items!
            rt2.switch_session("chat-alpha")
                .expect("switch_session same");
            thread::sleep(Duration::from_millis(120));
            rt2.drain_and_apply(&mut state2);
            let chat2 = &state2.chats["chat-alpha"];
            let assistant_text: String = chat2
                .items
                .iter()
                .filter(|i| matches!(i.role, crate::state::MessageRole::Assistant))
                .map(|i| i.text.as_str())
                .collect();
            assert_eq!(
                assistant_text, "Hello ",
                "reconnect replay must not duplicate"
            );

            // Runtime 2 settles the approval; Runtime 1 receives the settlement broadcast!
            rt2.respond_approval("req-desk-1", true, ApprovalScope::Once)
                .expect("respond_approval");
            assert!(
                wait_until(Duration::from_secs(5), || {
                    rt1.drain_and_apply(&mut state1);
                    rt2.drain_and_apply(&mut state2);
                    state1.chats["chat-alpha"].pending_approvals.is_empty()
                        && state2.chats["chat-alpha"].pending_approvals.is_empty()
                }),
                "approval settlement did not clear pending approvals on both clients"
            );

            // Drop Runtime 1 mid-turn: shared clankerd + active turn MUST remain alive for Runtime 2!
            drop(rt1);
            std::fs::write(&gate_file, "go").unwrap();

            assert!(
                wait_until(Duration::from_secs(6), || {
                    rt2.drain_and_apply(&mut state2);
                    let c = &state2.chats["chat-alpha"];
                    !c.running && c.items.iter().any(|i| i.text.contains("world!"))
                }),
                "rt2 did not receive live completion after rt1 dropped"
            );

            let logged = std::fs::read_to_string(&stdin_log).unwrap();
            assert_eq!(logged.lines().count(), 1);

            // Clean up runtime 2 and shut down the isolated test shared daemon.
            drop(rt2);
            shutdown_shared_daemon(&state_file);
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn runtime_switch_session_approval_auto_queue_and_drop_detach_via_mock_socket() {
            use clanker_protocol::{
                Handshake, NdjsonReader, NdjsonWriter, StreamEvent, PROTOCOL_VERSION,
            };
            use std::io::BufReader;
            use std::os::unix::net::UnixListener;

            let dir = temp_test_dir("clanker-desktop-mock-sock");
            let sock_path = dir.join("mock.sock");
            let listener = UnixListener::bind(&sock_path).unwrap();
            let observed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
            let observed_srv = Arc::clone(&observed);

            let server = thread::spawn(move || {
                let (stream, _) = listener.accept().unwrap();
                let mut reader = NdjsonReader::new(BufReader::new(stream.try_clone().unwrap()));
                let mut writer = NdjsonWriter::new(stream);

                while let Ok(Some(line)) = reader.read_line() {
                    let Ok(env) = serde_json::from_str::<Envelope>(&line) else {
                        continue;
                    };
                    match env {
                        Envelope::Req {
                            id, method, params, ..
                        } => match method.as_str() {
                            "clankerd/authenticate" => {
                                let welcome = json!({
                                    "daemon": "clankerd-mock",
                                    "version": "0.5.2",
                                    "protocolVersion": PROTOCOL_VERSION,
                                    "pid": std::process::id(),
                                    "shared": true,
                                    "core": Handshake::v04_default("0.5.2")
                                });
                                let _ = writer.write_frame(&Envelope::ok_res(id, welcome));
                            }
                            LIST_SESSIONS_METHOD => {
                                lock(&observed_srv).push("list_sessions".into());
                                let _ = writer.write_frame(&Envelope::ok_res(
                                    id,
                                    json!({
                                        "sessions": [
                                            {
                                                "chatId": "chat-a",
                                                "active": true,
                                                "turnId": "t-a",
                                                "agent": "claude",
                                                "model": "claude-sonnet-5-5-high",
                                                "subscribers": 1,
                                                "bufferedEvents": 1,
                                                "pendingApprovals": 0
                                            },
                                            {
                                                "chatId": "chat-b",
                                                "active": false,
                                                "subscribers": 0,
                                                "bufferedEvents": 0,
                                                "pendingApprovals": 0
                                            }
                                        ]
                                    }),
                                ));
                            }
                            ATTACH_SESSION_METHOD => {
                                let cid = params["chatId"].as_str().unwrap_or("").to_owned();
                                lock(&observed_srv).push(format!("attach:{cid}"));
                                let replayed = if cid == "chat-a" {
                                    vec![Envelope::event(
                                        "chat-a",
                                        Some("t-a".into()),
                                        serde_json::from_value::<StreamEvent>(json!({
                                            "type": "delta",
                                            "text": "from-a"
                                        }))
                                        .unwrap(),
                                    )]
                                } else {
                                    vec![Envelope::event(
                                        "chat-b",
                                        Some("t-b".into()),
                                        serde_json::from_value::<StreamEvent>(json!({
                                            "type": "delta",
                                            "text": "from-b"
                                        }))
                                        .unwrap(),
                                    )]
                                };
                                let _ = writer.write_frame(&Envelope::ok_res(
                                    id,
                                    json!({
                                        "chatId": cid,
                                        "active": cid == "chat-a",
                                        "turnId": if cid == "chat-a" { "t-a" } else { "t-b" },
                                        "replayed": replayed,
                                        "pendingApprovals": []
                                    }),
                                ));
                            }
                            DETACH_SESSION_METHOD => {
                                let cid = params["chatId"].as_str().unwrap_or("").to_owned();
                                lock(&observed_srv).push(format!("detach:{cid}"));
                                let _ = writer.write_frame(&Envelope::ok_res(
                                    id,
                                    json!({ "chatId": cid, "detached": true, "active": true }),
                                ));
                            }
                            _ => {}
                        },
                        Envelope::Cmd {
                            id,
                            chat_id,
                            command,
                            ..
                        } => {
                            let res_id = id.unwrap_or_else(|| "no-id".into());
                            match command {
                                Command::RespondApproval(ap) => {
                                    lock(&observed_srv).push(format!(
                                        "approval:{}:{}:{}",
                                        ap.action_id,
                                        ap.is_approved(),
                                        ap.is_always()
                                    ));
                                    let _ = writer.write_frame(&Envelope::ok_res(
                                        res_id,
                                        json!({ "settled": true }),
                                    ));
                                }
                                Command::StopTurn { .. } => {
                                    let cid = chat_id.unwrap_or_default();
                                    lock(&observed_srv).push(format!("stop:{cid}"));
                                    let _ = writer.write_frame(&Envelope::ok_res(
                                        res_id,
                                        json!({ "ok": true }),
                                    ));
                                    // Emit TurnComplete so queued prompt auto-dispatches!
                                    let _ = writer.write_frame(&Envelope::event(
                                        cid,
                                        None,
                                        serde_json::from_value::<StreamEvent>(json!({
                                            "type": "turn_complete"
                                        }))
                                        .unwrap(),
                                    ));
                                }
                                Command::StartTurn(st) => {
                                    lock(&observed_srv).push(format!("start_turn:{}", st.prompt));
                                    let _ = writer.write_frame(&Envelope::ok_res(
                                        res_id,
                                        json!({ "ok": true }),
                                    ));
                                }
                                _ => {
                                    let _ = writer.write_frame(&Envelope::ok_res(
                                        res_id,
                                        json!({ "ok": true }),
                                    ));
                                }
                            }
                        }
                        _ => {}
                    }
                }
            });

            let client = ClankerdClient::connect_and_authenticate(
                sock_path.to_string_lossy().into_owned(),
                "mock-token",
                Duration::from_secs(2),
            )
            .unwrap();
            let runtime =
                DesktopSessionRuntime::from_connected_client(client, None, false, None).unwrap();

            let mut state = DesktopAppState::initial(dir.to_string_lossy().into_owned());
            runtime.drain_and_apply(&mut state);
            assert_eq!(state.active_chat_id, "chat-a");
            assert_eq!(state.chats["chat-a"].items[0].text, "from-a");

            // Switch to chat-b -> detaches chat-a without killing it and attaches chat-b with replay.
            runtime.switch_session("chat-b").unwrap();
            assert!(wait_until(Duration::from_secs(3), || {
                runtime.drain_and_apply(&mut state);
                state.active_chat_id == "chat-b"
                    && state.chats["chat-b"]
                        .items
                        .iter()
                        .any(|i| i.text == "from-b")
            }));

            // Approve always + enqueue a prompt on busy chat-b, then stop_turn triggers TurnComplete -> auto-dispatch!
            runtime
                .respond_approval("act-42", true, ApprovalScope::Always)
                .unwrap();
            state.chats.get_mut("chat-b").unwrap().running = true;
            state.enqueue_prompt("follow-up queued prompt");
            runtime.stop_turn("chat-b", StopMode::Interrupt).unwrap();

            assert!(wait_until(Duration::from_secs(3), || {
                runtime.drain_and_apply(&mut state);
                lock(&observed)
                    .iter()
                    .any(|entry| entry == "start_turn:follow-up queued prompt")
            }));

            // Drop runtime -> must detach chat-b cleanly.
            drop(runtime);
            server.join().unwrap();

            let log = lock(&observed).clone();
            assert!(log.iter().any(|s| s == "list_sessions"), "{log:?}");
            assert!(log.iter().any(|s| s == "attach:chat-a"), "{log:?}");
            assert!(log.iter().any(|s| s == "detach:chat-a"), "{log:?}");
            assert!(log.iter().any(|s| s == "attach:chat-b"), "{log:?}");
            assert!(
                log.iter().any(|s| s == "approval:act-42:true:true"),
                "{log:?}"
            );
            assert!(log.iter().any(|s| s == "stop:chat-b"), "{log:?}");
            assert!(log.iter().any(|s| s == "detach:chat-b"), "{log:?}");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}
