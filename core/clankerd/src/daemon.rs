//! Daemon orchestration: bind, serve connections, supervise, tear down.
//!
//! Every exit path (shutdown command, parent death, idle timeout, signal) ends
//! in the same teardown: the multiplexer's host stream gets EOF, which makes it
//! kill every child CLI process tree before its thread returns.

use std::io::{self, BufReader, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use clanker_core::routine_reducer::RoutineEvent;
use clanker_core::{DriverRegistry, Multiplexer};
use clanker_protocol::{
    Command, CtlIssueTokenParams, CtlRevokeTokenParams, CtlRevokeTokenResult, Envelope,
    FramingError, Handshake, NdjsonReader, QueueClearParams, QueueGetParams, QueueSyncParams,
    RoutineEventParams, RoutineGetParams, RoutineListParams, RoutineListResult, RoutineRunResult,
    RoutineStartParams, RpcError, ServiceCapabilities, METHOD_CTL_INFO, METHOD_CTL_ISSUE_TOKEN,
    METHOD_CTL_REVOKE_TOKEN, METHOD_QUEUE_CLEAR, METHOD_QUEUE_GET, METHOD_QUEUE_SYNC,
    METHOD_ROUTINE_EVENT, METHOD_ROUTINE_GET, METHOD_ROUTINE_LIST, METHOD_ROUTINE_START,
    PROTOCOL_VERSION,
};
use serde_json::{json, Value};
use thiserror::Error;

use crate::auth::{self, AuthOutcome, Token, ERR_UNAUTHENTICATED};
use crate::config::Config;
use crate::ctl_server::CtlServer;
use crate::frames::{
    self, Inbound, ERR_DAEMON_DRAINING, ERR_INVALID_PARAMS, FALLBACK_FRAME_ID,
    METHOD_ATTACH_SESSION, METHOD_DETACH_SESSION, METHOD_DRAIN, METHOD_LIST_SESSIONS,
};
use crate::hub::{
    lock, ApprovalDisposition, ChannelReader, DrainPoll, Hub, IdlePoll, MuxInput, RouterWriter,
    CLIENT_QUEUE_FRAMES, HOST_REQ_TIMEOUT,
};
use crate::remote::{is_for_a_hub, is_remote_rpc, RemoteServices};
use crate::routine_orchestrator::RoutineOrchestrator;
use crate::services::ServicePool;
use crate::signals;
use crate::state::{self, SharedDaemonState, StateFileGuard};
use crate::transport::{self, Conn, Listener};
use crate::watchdog::ParentWatch;
use crate::AUTH_METHOD;

const SUPERVISOR_TICK: Duration = Duration::from_millis(50);
const WATCHDOG_SLICE: Duration = Duration::from_millis(250);
const MUX_EXIT_GRACE: Duration = Duration::from_secs(20);
const CLIENT_FLUSH_GRACE: Duration = Duration::from_secs(2);
const MAX_CONSECUTIVE_REJECTS: u32 = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShutdownReason {
    /// A client sent the `shutdown` command.
    ShutdownCommand,
    /// The `--parent-pid` process exited.
    ParentExited,
    /// No clients and no child CLIs for the idle timeout.
    IdleTimeout,
    /// `clankerd/drain` completed with zero active turns and zero child CLIs.
    Drained,
    /// Drained because a new version was installed; the caller starts it.
    Replaced,
    Signal,
}

impl ShutdownReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ShutdownCommand => "shutdown_command",
            Self::ParentExited => "parent_exited",
            Self::IdleTimeout => "idle_timeout",
            Self::Drained => "drained",
            Self::Replaced => "replaced by a new version",
            Self::Signal => "signal",
        }
    }
}

#[derive(Debug, Error)]
pub enum DaemonError {
    #[error("{context}: {source}")]
    Io {
        context: String,
        #[source]
        source: io::Error,
    },
}

fn io_err(context: impl Into<String>) -> impl FnOnce(io::Error) -> DaemonError {
    let context = context.into();
    move |source| DaemonError::Io { context, source }
}

#[derive(Default)]
struct ShutdownLatch {
    reason: Mutex<Option<ShutdownReason>>,
    cv: Condvar,
}

impl ShutdownLatch {
    fn request(&self, reason: ShutdownReason) {
        let mut slot = lock(&self.reason);
        if slot.is_none() {
            *slot = Some(reason);
            self.cv.notify_all();
        }
    }

    fn get(&self) -> Option<ShutdownReason> {
        *lock(&self.reason)
    }

    fn wait(&self, timeout: Duration) -> Option<ShutdownReason> {
        let guard = lock(&self.reason);
        let (guard, _) = self
            .cv
            .wait_timeout_while(guard, timeout, |r| r.is_none())
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *guard
    }
}

struct RemoveOnDrop(PathBuf);

impl Drop for RemoveOnDrop {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

struct ConnCtx {
    token: Token,
    hub: Arc<Hub>,
    services: Arc<ServicePool>,
    remote: Arc<RemoteServices>,
    ctl: Arc<CtlServer>,
    orchestrator: Arc<RoutineOrchestrator>,
    mux_tx: Sender<MuxInput>,
    auth_timeout: Duration,
    shared: bool,
    binary_sha256: Option<String>,
    draining: Arc<AtomicBool>,
    /// A newer program lies where this one was started from. It takes over once nothing runs.
    replaced: Arc<AtomicBool>,
    started_from: Option<PathBuf>,
    drain_started_at: Arc<Mutex<Option<Instant>>>,
    shutdown_requested_at: Arc<Mutex<Option<Instant>>>,
    state_guard: Arc<Mutex<Option<StateFileGuard>>>,
}

impl ConnCtx {
    fn welcome_payload(&self) -> Value {
        let mut payload = json!({
            "daemon": "clankerd",
            "version": env!("CARGO_PKG_VERSION"),
            "protocolVersion": PROTOCOL_VERSION,
            "pid": std::process::id(),
            "shared": self.shared,
            "draining": self.draining.load(Ordering::SeqCst),
            "activeSessions": self.hub.active_session_count(),
            "acpHostCapabilities": true,
            "core": Handshake::v04_default(env!("CARGO_PKG_VERSION")),
            "services": ServiceCapabilities::current(),
        });
        payload["clients"] = json!(self.hub.client_count());
        if let Some(side) = self.remote.hub() {
            let home = side.code.home();
            payload["hub"] = json!({
                "home": home.dir().to_string_lossy(),
                "sessionDir": home.chats().to_string_lossy(),
                "attachmentsDir": home.attachments().to_string_lossy(),
                "codeInline": true,
                "codeStage": true,
                "autoContinue": true,
                "shelf": 1,
                "shelfCaps": crate::hub_shelf::SHELF_CAPS,
            });
        }
        if let Some(sha) = &self.binary_sha256 {
            payload["binarySha256"] = Value::String(sha.clone());
        }
        payload
    }
}

/// Runs the daemon until a shutdown reason fires. Writes one JSON "ready" line to
/// `ready` once the endpoint accepts connections. All child CLIs are reaped
/// before this returns.
pub fn run(config: &Config, ready: &mut dyn Write) -> Result<ShutdownReason, DaemonError> {
    signals::install();

    let (token, token_file) = resolve_token(config)?;
    let endpoint = config
        .endpoint
        .clone()
        .unwrap_or_else(transport::default_endpoint);
    let listener =
        Listener::bind(&endpoint).map_err(io_err(format!("cannot listen on {endpoint}")))?;
    let endpoint = listener.endpoint().to_owned();

    let latch = Arc::new(ShutdownLatch::default());
    let (mux_tx, mux_rx) = mpsc::channel::<MuxInput>();
    let hub = Arc::new(Hub::with_mux_tx(mux_tx.clone()));
    let orchestrator = Arc::new(RoutineOrchestrator::new(Arc::clone(&hub), mux_tx.clone()));
    let ctl = CtlServer::start(Arc::clone(&hub), Arc::clone(&orchestrator))
        .map_err(io_err("cannot start daemon clanker-ctl server"))?;
    orchestrator.set_ctl_server(Arc::downgrade(&ctl));
    hub.set_routine_orchestrator(Arc::downgrade(&orchestrator));
    let binary_sha256 = state::compute_current_exe_sha256();
    let draining = Arc::new(AtomicBool::new(false));
    let replaced = Arc::new(AtomicBool::new(false));
    let started_from = std::env::current_exe().ok();
    let drain_started_at: Arc<Mutex<Option<Instant>>> = Arc::new(Mutex::new(None));

    let mux_thread = {
        let hub = Arc::clone(&hub);
        let latch = Arc::clone(&latch);
        thread::Builder::new()
            .name("clankerd-mux".into())
            .spawn(move || {
                Multiplexer::run_streams(
                    DriverRegistry::default_v04(),
                    ChannelReader::new(mux_rx),
                    RouterWriter::new(hub),
                );
                latch.request(ShutdownReason::ShutdownCommand);
            })
            .map_err(io_err("cannot start multiplexer thread"))?
    };

    if config.shared {
        if let Some(pid) = config.parent_pid {
            clanker_core::log_line!("clankerd: ignoring --parent-pid {pid} in --shared mode");
        }
    } else if let Some(pid) = config.parent_pid {
        let watch = ParentWatch::new(pid);
        let latch = Arc::clone(&latch);
        thread::Builder::new()
            .name("clankerd-parent-watchdog".into())
            .spawn(move || {
                while latch.get().is_none() {
                    if watch.wait_for_exit(WATCHDOG_SLICE) {
                        clanker_core::log_line!("clankerd: parent process {} exited", watch.pid());
                        latch.request(ShutdownReason::ParentExited);
                        break;
                    }
                }
            })
            .map_err(io_err("cannot start parent watchdog"))?;
    }

    let token_for_state = token.expose().to_owned();
    let services = Arc::new(ServicePool::start());
    let remote = Arc::new(RemoteServices::new(config.hub.clone(), &hub));

    let state_guard_initial = if config.shared || config.state_file.is_some() {
        let state_path = config
            .state_file
            .clone()
            .unwrap_or_else(state::default_shared_state_path);
        let shared_state = SharedDaemonState {
            endpoint: endpoint.clone(),
            token: token_for_state,
            pid: std::process::id(),
            protocol_version: PROTOCOL_VERSION,
            started_at: state::now_unix_ms(),
            version: Some(env!("CARGO_PKG_VERSION").to_owned()),
            binary_sha256: binary_sha256.clone(),
            draining: false,
        };
        Some(
            state::write_atomic(&state_path, &shared_state).map_err(io_err(format!(
                "cannot write shared state file {}",
                state_path.display()
            )))?,
        )
    } else {
        None
    };
    let state_file_for_ready = state_guard_initial
        .as_ref()
        .map(|g| g.path().to_string_lossy().into_owned());
    let state_guard = Arc::new(Mutex::new(state_guard_initial));

    let shutdown_requested_at: Arc<Mutex<Option<Instant>>> = Arc::new(Mutex::new(None));
    let ctx = Arc::new(ConnCtx {
        token,
        hub: Arc::clone(&hub),
        services: Arc::clone(&services),
        remote: Arc::clone(&remote),
        ctl: Arc::clone(&ctl),
        orchestrator: Arc::clone(&orchestrator),
        mux_tx: mux_tx.clone(),
        auth_timeout: config.auth_timeout,
        shared: config.shared,
        binary_sha256: binary_sha256.clone(),
        draining: Arc::clone(&draining),
        replaced: Arc::clone(&replaced),
        started_from,
        drain_started_at: Arc::clone(&drain_started_at),
        shutdown_requested_at: Arc::clone(&shutdown_requested_at),
        state_guard: Arc::clone(&state_guard),
    });
    let stop_accept = Arc::new(AtomicBool::new(false));
    let accept_thread = spawn_acceptor(listener, Arc::clone(&stop_accept), ctx)?;

    let ready_line = json!({
        "name": "clankerd",
        "version": env!("CARGO_PKG_VERSION"),
        "protocolVersion": PROTOCOL_VERSION,
        "pid": std::process::id(),
        "transport": transport::TRANSPORT,
        "endpoint": endpoint,
        "authMethod": AUTH_METHOD,
        "shared": config.shared,
        "binarySha256": binary_sha256,
        "tokenFile": token_file.as_ref().map(|f| f.0.to_string_lossy().into_owned()),
        "stateFile": state_file_for_ready,
    });
    if let Err(err) = writeln!(ready, "{ready_line}").and_then(|()| ready.flush()) {
        clanker_core::log_line!("clankerd: could not write ready line: {err}");
    }

    let reason = loop {
        if let Some(reason) = latch.wait(SUPERVISOR_TICK) {
            break reason;
        }
        if signals::requested() {
            latch.request(ShutdownReason::Signal);
            continue;
        }
        let now = Instant::now();
        // Fallback if a `shutdown` command was forwarded to a wedged multiplexer thread:
        // force daemon teardown after 1.5s even if the multiplexer never processes it.
        if let Some(requested_at) = *lock(&shutdown_requested_at) {
            if now.saturating_duration_since(requested_at) >= Duration::from_millis(1500) {
                latch.request(ShutdownReason::ShutdownCommand);
                continue;
            }
        }
        hub.sweep_expired_host_reqs(now, HOST_REQ_TIMEOUT);
        hub.flush_due_checkpoints(now);

        if replaced.load(Ordering::SeqCst)
            && !draining.load(Ordering::SeqCst)
            && hub.active_session_count() == 0
            && remote.close_if_at_rest()
        {
            clanker_core::log_line!("clankerd: making room for the new version");
            begin_drain(&draining, &state_guard, &drain_started_at);
        }
        let drain_since = *lock(&drain_started_at);
        if draining.load(Ordering::SeqCst) {
            if let Some(started_at) = drain_since {
                match hub.drain_poll(now, started_at) {
                    DrainPoll::Drained => latch.request(ShutdownReason::Drained),
                    DrainPoll::Probe(frame) => {
                        let _ = mux_tx.send(MuxInput::Data(frame));
                    }
                    DrainPoll::Waiting => {}
                }
            }
        } else if let Some(idle_timeout) = config.idle_timeout {
            if remote.is_busy() {
                hub.touch();
            }
            match hub.idle_poll(now, idle_timeout) {
                IdlePoll::Idle => latch.request(ShutdownReason::IdleTimeout),
                IdlePoll::Probe(frame) => {
                    let _ = mux_tx.send(MuxInput::Data(frame));
                }
                IdlePoll::Busy => {}
            }
        }
    };

    if let Some(mut guard) = lock(&state_guard).take() {
        guard.remove_now();
    }

    remote.shutdown();
    teardown(
        reason,
        &mux_tx,
        mux_thread,
        &hub,
        &ctl,
        &orchestrator,
        &stop_accept,
        accept_thread,
    );
    drop(token_file);
    if replaced.load(Ordering::SeqCst) && reason == ShutdownReason::Drained {
        return Ok(ShutdownReason::Replaced);
    }
    Ok(reason)
}

/// No new turns from here on. Returns whether the state file was there to be removed.
fn begin_drain(
    draining: &AtomicBool,
    state_guard: &Mutex<Option<StateFileGuard>>,
    started_at: &Mutex<Option<Instant>>,
) -> bool {
    draining.store(true, Ordering::SeqCst);
    let removed = lock(state_guard)
        .take()
        .is_some_and(|mut guard| guard.remove_now());
    lock(started_at).get_or_insert_with(Instant::now);
    removed
}

#[allow(clippy::too_many_arguments)]
fn teardown(
    reason: ShutdownReason,
    mux_tx: &Sender<MuxInput>,
    mux_thread: JoinHandle<()>,
    hub: &Hub,
    ctl: &CtlServer,
    orchestrator: &RoutineOrchestrator,
    stop_accept: &AtomicBool,
    accept_thread: JoinHandle<()>,
) {
    clanker_core::log_line!("clankerd: shutting down ({})", reason.as_str());
    stop_accept.store(true, Ordering::SeqCst);

    ctl.shutdown();
    orchestrator.shutdown();

    let _ = mux_tx.send(MuxInput::Eof);
    let deadline = Instant::now() + MUX_EXIT_GRACE;
    while !mux_thread.is_finished() && Instant::now() < deadline {
        thread::sleep(SUPERVISOR_TICK);
    }
    if mux_thread.is_finished() {
        let _ = mux_thread.join();
    } else {
        clanker_core::log_line!("clankerd: multiplexer did not stop within {MUX_EXIT_GRACE:?}");
    }

    hub.shutdown_acp_host();

    // Ensure any queued detached turn write-throughs (e.g. final TurnComplete)
    // land on disk before the daemon exits.
    hub.flush_journal();

    hub.close_all();
    let deadline = Instant::now() + CLIENT_FLUSH_GRACE;
    while ACTIVE_WRITERS.load(Ordering::SeqCst) > 0 && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }

    let _ = accept_thread.join();
}

static ACTIVE_WRITERS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

fn resolve_token(config: &Config) -> Result<(Token, Option<RemoveOnDrop>), DaemonError> {
    if let Some(token) = &config.token {
        return Ok((token.clone(), None));
    }
    if let Some(path) = &config.token_file {
        if path.exists() {
            let token = Token::read_file(path)
                .map_err(io_err(format!("cannot read token file {}", path.display())))?;
            return Ok((token, None));
        }
    }
    if config.shared && config.token_file.is_none() {
        // Shared mode persists the generated token directly in the 0600 state file.
        let token = Token::generate().map_err(io_err("cannot generate token"))?;
        return Ok((token, None));
    }
    let path = config.token_file.clone().unwrap_or_else(default_token_file);
    let token = Token::generate().map_err(io_err("cannot generate token"))?;
    token.write_new_file(&path).map_err(io_err(format!(
        "cannot write token file {}",
        path.display()
    )))?;
    Ok((token, Some(RemoveOnDrop(path))))
}

fn default_token_file() -> PathBuf {
    #[cfg(unix)]
    // SAFETY: geteuid has no preconditions.
    let name = format!(
        "clankerd-{}-{}.token",
        unsafe { libc::geteuid() },
        std::process::id()
    );
    #[cfg(windows)]
    let name = format!("clankerd-{}.token", std::process::id());
    std::env::temp_dir().join(name)
}

fn spawn_acceptor(
    listener: Listener,
    stop: Arc<AtomicBool>,
    ctx: Arc<ConnCtx>,
) -> Result<JoinHandle<()>, DaemonError> {
    thread::Builder::new()
        .name("clankerd-accept".into())
        .spawn(move || {
            loop {
                match listener.accept(&stop) {
                    Ok(Some(conn)) => {
                        let ctx = Arc::clone(&ctx);
                        if let Err(err) = thread::Builder::new()
                            .name("clankerd-conn".into())
                            .spawn(move || serve_connection(conn, &ctx))
                        {
                            clanker_core::log_line!(
                                "clankerd: cannot spawn connection thread: {err}"
                            );
                        }
                    }
                    Ok(None) => break,
                    Err(err) => {
                        if stop.load(Ordering::SeqCst) {
                            break;
                        }
                        clanker_core::log_line!("clankerd: accept failed: {err}");
                        thread::sleep(Duration::from_millis(100));
                    }
                }
            }
            drop(listener);
        })
        .map_err(io_err("cannot start accept thread"))
}

enum ReadEvent {
    Line(String),
    Bad(FramingError),
    Eof,
}

fn encode(env: &Envelope) -> Vec<u8> {
    let mut bytes = serde_json::to_vec(env).unwrap_or_default();
    bytes.push(b'\n');
    bytes
}

fn spawn_reader(conn: Conn) -> io::Result<mpsc::Receiver<ReadEvent>> {
    let (tx, rx) = mpsc::channel();
    thread::Builder::new()
        .name("clankerd-conn-read".into())
        .spawn(move || {
            let mut reader = NdjsonReader::new(BufReader::new(conn));
            loop {
                let event = match reader.read_line() {
                    Ok(Some(line)) => ReadEvent::Line(line),
                    Ok(None) | Err(FramingError::Io(_)) => ReadEvent::Eof,
                    Err(err) => ReadEvent::Bad(err),
                };
                let eof = matches!(event, ReadEvent::Eof);
                if tx.send(event).is_err() || eof {
                    break;
                }
            }
        })?;
    Ok(rx)
}

fn spawn_writer(mut conn: Conn) -> io::Result<SyncSender<Vec<u8>>> {
    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(CLIENT_QUEUE_FRAMES);
    ACTIVE_WRITERS.fetch_add(1, Ordering::SeqCst);
    let spawned = thread::Builder::new()
        .name("clankerd-conn-write".into())
        .spawn(move || {
            for frame in rx {
                if conn.write_all(&frame).and_then(|()| conn.flush()).is_err() {
                    break;
                }
            }
            conn.shutdown();
            ACTIVE_WRITERS.fetch_sub(1, Ordering::SeqCst);
        });
    if let Err(err) = spawned {
        ACTIVE_WRITERS.fetch_sub(1, Ordering::SeqCst);
        return Err(err);
    }
    Ok(tx)
}

fn serve_connection(conn: Conn, ctx: &ConnCtx) {
    let (lines, out) = match conn
        .try_clone()
        .and_then(spawn_reader)
        .and_then(|rx| conn.try_clone().and_then(spawn_writer).map(|tx| (rx, tx)))
    {
        Ok(pair) => pair,
        Err(err) => {
            clanker_core::log_line!("clankerd: cannot serve connection: {err}");
            conn.shutdown();
            return;
        }
    };

    // --- Authentication: exactly one frame, within the auth timeout. ---
    let outcome = match lines.recv_timeout(ctx.auth_timeout) {
        Ok(ReadEvent::Line(line)) => auth::authenticate(&line, &ctx.token),
        Ok(ReadEvent::Bad(err)) => AuthOutcome::Rejected {
            id: auth::FALLBACK_AUTH_ID.to_owned(),
            reason: format!("first frame rejected: {err}"),
        },
        Ok(ReadEvent::Eof) | Err(RecvTimeoutError::Disconnected) => return,
        Err(RecvTimeoutError::Timeout) => AuthOutcome::Rejected {
            id: auth::FALLBACK_AUTH_ID.to_owned(),
            reason: "authentication timed out".to_owned(),
        },
    };
    match outcome {
        AuthOutcome::Rejected { id, reason } => {
            let _ = out.try_send(encode(&Envelope::err_res(
                id,
                RpcError::new(ERR_UNAUTHENTICATED, reason),
            )));
            return;
        }
        AuthOutcome::Accepted { id } => {
            if out
                .try_send(encode(&Envelope::ok_res(id, ctx.welcome_payload())))
                .is_err()
            {
                return;
            }
        }
    }

    let client_id = ctx.hub.register(out.clone(), conn);

    let mut rejects = 0u32;
    while let Ok(event) = lines.recv() {
        let rejection = match event {
            ReadEvent::Line(line) => match frames::classify(&line) {
                Inbound::ServiceReq { id, method, params } => {
                    rejects = 0;
                    ctx.hub.touch();
                    // Everything else could name programs and variables of its own. On a hub only the hub does.
                    if ctx.remote.hub().is_some() && !is_for_a_hub(&method) {
                        let frame = encode(&Envelope::err_res(
                            id,
                            RpcError::new("HUB_ONLY", "Use the clanker/hub requests on a hub."),
                        ));
                        if out.try_send(frame).is_err() {
                            break;
                        }
                        continue;
                    }
                    if is_hub_queue_rpc(&method) {
                        if !handle_queue_rpc(ctx, &out, id, &method, params) {
                            break;
                        }
                        continue;
                    }
                    if is_ctl_or_routine_rpc(&method) {
                        if !handle_ctl_or_routine_rpc(ctx, &out, id, &method, params) {
                            break;
                        }
                        continue;
                    }
                    if is_remote_rpc(&method) {
                        if !ctx.remote.submit(id, method, params, out.clone()) {
                            break;
                        }
                        continue;
                    }
                    if !ctx.services.submit(id, method, params, out.clone()) {
                        break;
                    }
                    continue;
                }
                Inbound::DaemonReq {
                    id,
                    chat_id,
                    method,
                    params,
                } => {
                    rejects = 0;
                    ctx.hub.touch();
                    if !handle_daemon_rpc(client_id, ctx, &out, id, chat_id, &method, params) {
                        break;
                    }
                    continue;
                }
                Inbound::Command(envelope) => {
                    rejects = 0;
                    ctx.hub.touch();
                    let mut should_forward = true;
                    // On a hub only the hub itself starts and steers turns, with its own tools.
                    if ctx.remote.hub().is_some() {
                        if let Some(id) = refused_on_a_hub(&envelope) {
                            let frame = encode(&Envelope::err_res(
                                id,
                                RpcError::new("HUB_ONLY", "Use the clanker/hub requests on a hub."),
                            ));
                            if out.try_send(frame).is_err() {
                                break;
                            }
                            continue;
                        }
                    }
                    if let Envelope::Cmd {
                        id,
                        chat_id,
                        turn_id,
                        command,
                        ..
                    } = envelope.as_ref()
                    {
                        match command {
                            Command::StartTurn(start) => {
                                if ctx.draining.load(Ordering::SeqCst) {
                                    should_forward = false;
                                    let reply_id =
                                        id.clone().unwrap_or_else(|| FALLBACK_FRAME_ID.to_owned());
                                    let err_frame = encode(&Envelope::err_res(
                                        reply_id,
                                        RpcError::new(
                                            ERR_DAEMON_DRAINING,
                                            "daemon is draining for upgrade",
                                        ),
                                    ));
                                    if out.try_send(err_frame).is_err() {
                                        break;
                                    }
                                } else if let Some(cid) =
                                    chat_id.as_deref().filter(|s| !s.trim().is_empty())
                                {
                                    ctx.hub.note_start_turn_cmd(
                                        client_id,
                                        cid,
                                        turn_id.as_deref(),
                                        start,
                                    );
                                }
                            }
                            Command::StopTurn { .. }
                            | Command::BackgroundTask { .. }
                            | Command::SteerTurn { .. }
                            | Command::RespondQuestion { .. } => {
                                if let Some(cid) =
                                    chat_id.as_deref().filter(|s| !s.trim().is_empty())
                                {
                                    ctx.hub.ensure_subscribed(client_id, cid);
                                }
                            }
                            Command::RespondApproval(approval) => {
                                if matches!(
                                    ctx.hub.note_approval_response(
                                        client_id,
                                        chat_id.as_deref(),
                                        approval
                                    ),
                                    ApprovalDisposition::AlreadySettled
                                ) {
                                    should_forward = false;
                                    if let Some(cmd_id) = id.as_deref() {
                                        let ack = encode(&Envelope::ok_res(
                                            cmd_id,
                                            json!({ "ok": true, "alreadySettled": true }),
                                        ));
                                        if out.try_send(ack).is_err() {
                                            break;
                                        }
                                    }
                                }
                            }
                            Command::DisposeChat { chat_id: target } => {
                                ctx.hub.note_dispose_chat(target);
                            }
                            Command::ReleaseIdleWarm { .. } | Command::ActivePids { .. } => {}
                            Command::Shutdown { .. } => {
                                let mut slot = lock(&ctx.shutdown_requested_at);
                                if slot.is_none() {
                                    *slot = Some(Instant::now());
                                }
                            }
                        }
                    }
                    if should_forward {
                        let bytes = Hub::tag_command(client_id, line);
                        if ctx.mux_tx.send(MuxInput::Data(bytes)).is_err() {
                            break;
                        }
                    }
                    continue;
                }
                Inbound::Response => {
                    rejects = 0;
                    ctx.hub.touch();
                    if let Ok(val) = serde_json::from_str::<Value>(&line) {
                        if let Some(req_id) = val.get("id").and_then(Value::as_str) {
                            if ctx.hub.note_host_response_value(req_id, &val) {
                                continue;
                            }
                        }
                    }
                    let mut raw = line.into_bytes();
                    raw.push(b'\n');
                    if ctx.mux_tx.send(MuxInput::Data(raw)).is_err() {
                        break;
                    }
                    continue;
                }
                Inbound::Reject { id, error } => (id, error),
            },
            ReadEvent::Bad(err) => frames::framing_rejection(&err),
            ReadEvent::Eof => break,
        };
        rejects += 1;
        let frame = encode(&Envelope::err_res(rejection.0, rejection.1));
        if out.try_send(frame).is_err() || rejects >= MAX_CONSECUTIVE_REJECTS {
            break;
        }
    }

    ctx.hub.unregister(client_id);
}

/// The id to answer when a hub does not take this command from a client.
fn refused_on_a_hub(envelope: &Envelope) -> Option<String> {
    match envelope {
        Envelope::Cmd {
            command: Command::ActivePids { .. },
            ..
        } => None,
        Envelope::Cmd { id, .. } => {
            Some(id.clone().unwrap_or_else(|| FALLBACK_FRAME_ID.to_owned()))
        }
        _ => None,
    }
}

fn handle_daemon_rpc(
    client_id: u64,
    ctx: &ConnCtx,
    out: &SyncSender<Vec<u8>>,
    id: String,
    envelope_chat_id: Option<String>,
    method: &str,
    params: Value,
) -> bool {
    let hub = &ctx.hub;
    match method {
        METHOD_DRAIN if params["whenIdle"] == true => {
            // Only the program that was installed in place of this one; two different copies would take turns.
            let same_place = ctx
                .started_from
                .as_deref()
                .is_some_and(|own| params["exe"].as_str() == own.to_str());
            if same_place && ctx.remote.hub().is_some() {
                ctx.replaced.store(true, Ordering::SeqCst);
            }
            let frame = encode(&Envelope::ok_res(id, json!({ "whenIdle": same_place })));
            out.try_send(frame).is_ok()
        }
        METHOD_DRAIN => {
            ctx.draining.store(true, Ordering::SeqCst);
            ctx.remote.close();
            ctx.services.stop_agent_bridge();
            let state_file_removed = {
                let mut guard_slot = lock(&ctx.state_guard);
                if let Some(mut guard) = guard_slot.take() {
                    guard.remove_now()
                } else {
                    false
                }
            };
            let active_sessions = hub.active_session_count();
            let frame = encode(&Envelope::ok_res(
                id,
                json!({
                    "draining": true,
                    "activeSessions": active_sessions,
                    "stateFileRemoved": state_file_removed,
                }),
            ));
            let sent = out.try_send(frame).is_ok();
            // Queue the RPC response before arming the drain exit check:
            // teardown can close the connection once the check is armed.
            let mut started = lock(&ctx.drain_started_at);
            if started.is_none() {
                *started = Some(Instant::now());
            }
            sent
        }
        METHOD_LIST_SESSIONS => {
            let sessions = hub.list_sessions();
            let frame = encode(&Envelope::ok_res(id, json!({ "sessions": sessions })));
            out.try_send(frame).is_ok()
        }
        METHOD_ATTACH_SESSION => {
            let chat_id = extract_chat_id(&params, envelope_chat_id.as_deref());
            let Some(chat_id) = chat_id else {
                let frame = encode(&Envelope::err_res(
                    id,
                    RpcError::new(
                        ERR_INVALID_PARAMS,
                        "attach_session requires a non-empty chatId",
                    ),
                ));
                return out.try_send(frame).is_ok();
            };
            let replay = params
                .get("replay")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            hub.attach_session_and_reply(client_id, id, &chat_id, replay)
        }
        METHOD_DETACH_SESSION => {
            let chat_id = extract_chat_id(&params, envelope_chat_id.as_deref());
            let Some(chat_id) = chat_id else {
                let frame = encode(&Envelope::err_res(
                    id,
                    RpcError::new(
                        ERR_INVALID_PARAMS,
                        "detach_session requires a non-empty chatId",
                    ),
                ));
                return out.try_send(frame).is_ok();
            };
            let result = hub.detach_session(client_id, &chat_id);
            let payload = serde_json::to_value(result).unwrap_or_else(|_| json!({}));
            let frame = encode(&Envelope::ok_res(id, payload));
            out.try_send(frame).is_ok()
        }
        _ => {
            let frame = encode(&Envelope::err_res(
                id,
                RpcError::method_not_implemented(method),
            ));
            out.try_send(frame).is_ok()
        }
    }
}

fn is_hub_queue_rpc(method: &str) -> bool {
    matches!(
        method,
        METHOD_QUEUE_SYNC | METHOD_QUEUE_GET | METHOD_QUEUE_CLEAR
    )
}

fn is_ctl_or_routine_rpc(method: &str) -> bool {
    matches!(
        method,
        METHOD_CTL_INFO
            | METHOD_CTL_ISSUE_TOKEN
            | METHOD_CTL_REVOKE_TOKEN
            | METHOD_ROUTINE_START
            | METHOD_ROUTINE_LIST
            | METHOD_ROUTINE_GET
            | METHOD_ROUTINE_EVENT
    )
}

fn handle_ctl_or_routine_rpc(
    ctx: &ConnCtx,
    out: &SyncSender<Vec<u8>>,
    id: String,
    method: &str,
    params: Value,
) -> bool {
    let env = match method {
        METHOD_CTL_INFO => {
            let info = ctx.ctl.info();
            Envelope::ok_res(id, serde_json::to_value(info).unwrap_or_else(|_| json!({})))
        }
        METHOD_CTL_ISSUE_TOKEN => match serde_json::from_value::<CtlIssueTokenParams>(params) {
            Ok(parsed) if !parsed.chat_id.trim().is_empty() => match ctx.ctl.issue_token(parsed) {
                Ok(issued) => Envelope::ok_res(
                    id,
                    serde_json::to_value(issued).unwrap_or_else(|_| json!({})),
                ),
                Err(err) => Envelope::err_res(id, RpcError::new("INTERNAL", err)),
            },
            Ok(_) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    "clanker/ctl.issue_token requires a non-empty chatId",
                ),
            ),
            Err(err) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    format!("invalid clanker/ctl.issue_token params: {err}"),
                ),
            ),
        },
        METHOD_CTL_REVOKE_TOKEN => match serde_json::from_value::<CtlRevokeTokenParams>(params) {
            Ok(parsed) => {
                let revoked = ctx.ctl.revoke_token(&parsed.token);
                Envelope::ok_res(
                    id,
                    serde_json::to_value(CtlRevokeTokenResult { revoked })
                        .unwrap_or_else(|_| json!({})),
                )
            }
            Err(err) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    format!("invalid clanker/ctl.revoke_token params: {err}"),
                ),
            ),
        },
        METHOD_ROUTINE_START => match serde_json::from_value::<RoutineStartParams>(params) {
            Ok(parsed) => match ctx.orchestrator.start_run(parsed) {
                Ok(run) => {
                    let run_val = serde_json::to_value(&run).ok();
                    Envelope::ok_res(
                        id,
                        serde_json::to_value(RoutineRunResult { run: run_val })
                            .unwrap_or_else(|_| json!({})),
                    )
                }
                Err(err) => Envelope::err_res(id, RpcError::new(ERR_INVALID_PARAMS, err)),
            },
            Err(err) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    format!("invalid clanker/routine.start params: {err}"),
                ),
            ),
        },
        METHOD_ROUTINE_LIST => match serde_json::from_value::<RoutineListParams>(params) {
            Ok(parsed) => {
                let runs: Vec<Value> = ctx
                    .orchestrator
                    .list_runs(&parsed)
                    .into_iter()
                    .filter_map(|r| serde_json::to_value(&r).ok())
                    .collect();
                Envelope::ok_res(
                    id,
                    serde_json::to_value(RoutineListResult { runs }).unwrap_or_else(|_| json!({})),
                )
            }
            Err(err) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    format!("invalid clanker/routine.list params: {err}"),
                ),
            ),
        },
        METHOD_ROUTINE_GET => match serde_json::from_value::<RoutineGetParams>(params) {
            Ok(parsed) if !parsed.run_id.trim().is_empty() => {
                let run_val = ctx
                    .orchestrator
                    .get_run(parsed.run_id.trim())
                    .and_then(|r| serde_json::to_value(&r).ok());
                Envelope::ok_res(
                    id,
                    serde_json::to_value(RoutineRunResult { run: run_val })
                        .unwrap_or_else(|_| json!({})),
                )
            }
            Ok(_) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    "clanker/routine.get requires a non-empty runId",
                ),
            ),
            Err(err) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    format!("invalid clanker/routine.get params: {err}"),
                ),
            ),
        },
        METHOD_ROUTINE_EVENT => match serde_json::from_value::<RoutineEventParams>(params) {
            Ok(parsed) if !parsed.run_id.trim().is_empty() => {
                match serde_json::from_value::<RoutineEvent>(parsed.event) {
                    Ok(ev) => match ctx.orchestrator.dispatch_event(parsed.run_id.trim(), ev) {
                        Ok(run) => {
                            let run_val = run.and_then(|r| serde_json::to_value(&r).ok());
                            Envelope::ok_res(
                                id,
                                serde_json::to_value(RoutineRunResult { run: run_val })
                                    .unwrap_or_else(|_| json!({})),
                            )
                        }
                        Err(err) => Envelope::err_res(id, RpcError::new(ERR_INVALID_PARAMS, err)),
                    },
                    Err(err) => Envelope::err_res(
                        id,
                        RpcError::new(
                            ERR_INVALID_PARAMS,
                            format!("invalid clanker/routine.event payload: {err}"),
                        ),
                    ),
                }
            }
            Ok(_) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    "clanker/routine.event requires a non-empty runId",
                ),
            ),
            Err(err) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    format!("invalid clanker/routine.event params: {err}"),
                ),
            ),
        },
        _ => Envelope::err_res(id, RpcError::method_not_implemented(method)),
    };
    out.try_send(encode(&env)).is_ok()
}

fn handle_queue_rpc(
    ctx: &ConnCtx,
    out: &SyncSender<Vec<u8>>,
    id: String,
    method: &str,
    params: Value,
) -> bool {
    let hub = &ctx.hub;
    let env = match method {
        METHOD_QUEUE_SYNC => match serde_json::from_value::<QueueSyncParams>(params) {
            Ok(parsed) if !parsed.chat_id.trim().is_empty() => {
                let res = hub.queue_sync(parsed);
                Envelope::ok_res(id, serde_json::to_value(res).unwrap_or_else(|_| json!({})))
            }
            Ok(_) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    "clanker/queue.sync requires a non-empty chatId",
                ),
            ),
            Err(err) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    format!("invalid clanker/queue.sync params: {err}"),
                ),
            ),
        },
        METHOD_QUEUE_GET => match serde_json::from_value::<QueueGetParams>(params) {
            Ok(parsed) if !parsed.chat_id.trim().is_empty() => {
                let res = hub.queue_get(parsed.chat_id.trim());
                Envelope::ok_res(id, serde_json::to_value(res).unwrap_or_else(|_| json!({})))
            }
            Ok(_) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    "clanker/queue.get requires a non-empty chatId",
                ),
            ),
            Err(err) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    format!("invalid clanker/queue.get params: {err}"),
                ),
            ),
        },
        METHOD_QUEUE_CLEAR => match serde_json::from_value::<QueueClearParams>(params) {
            Ok(parsed) if !parsed.chat_id.trim().is_empty() => {
                let res = hub.queue_clear(parsed.chat_id.trim());
                Envelope::ok_res(id, serde_json::to_value(res).unwrap_or_else(|_| json!({})))
            }
            Ok(_) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    "clanker/queue.clear requires a non-empty chatId",
                ),
            ),
            Err(err) => Envelope::err_res(
                id,
                RpcError::new(
                    ERR_INVALID_PARAMS,
                    format!("invalid clanker/queue.clear params: {err}"),
                ),
            ),
        },
        _ => Envelope::err_res(id, RpcError::method_not_implemented(method)),
    };
    out.try_send(encode(&env)).is_ok()
}

fn extract_chat_id(params: &Value, fallback: Option<&str>) -> Option<String> {
    params
        .get("chatId")
        .and_then(Value::as_str)
        .or(fallback)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}
