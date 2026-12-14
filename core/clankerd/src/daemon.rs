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

use clanker_core::{DriverRegistry, Multiplexer};
use clanker_protocol::{
    Command, Envelope, FramingError, Handshake, NdjsonReader, RpcError, ServiceCapabilities,
    PROTOCOL_VERSION,
};
use serde_json::{json, Value};
use thiserror::Error;

use crate::auth::{self, AuthOutcome, Token, ERR_UNAUTHENTICATED};
use crate::config::Config;
use crate::frames::{
    self, Inbound, ERR_INVALID_PARAMS, METHOD_ATTACH_SESSION, METHOD_DETACH_SESSION,
    METHOD_LIST_SESSIONS,
};
use crate::hub::{
    lock, ApprovalDisposition, ChannelReader, Hub, IdlePoll, MuxInput, RouterWriter,
    CLIENT_QUEUE_FRAMES,
};
use crate::services::ServicePool;
use crate::signals;
use crate::state::{self, SharedDaemonState};
use crate::transport::{self, Conn, Listener};
use crate::watchdog::ParentWatch;
use crate::AUTH_METHOD;

const SUPERVISOR_TICK: Duration = Duration::from_millis(50);
const WATCHDOG_SLICE: Duration = Duration::from_millis(250);
/// How long teardown waits for the multiplexer to reap children.
const MUX_EXIT_GRACE: Duration = Duration::from_secs(20);
/// How long teardown lets client writers flush queued frames.
const CLIENT_FLUSH_GRACE: Duration = Duration::from_secs(2);
/// Consecutive rejected frames before a client is disconnected.
const MAX_CONSECUTIVE_REJECTS: u32 = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShutdownReason {
    /// A client sent the `shutdown` command.
    ShutdownCommand,
    /// The `--parent-pid` process exited.
    ParentExited,
    /// No clients and no child CLIs for the idle timeout.
    IdleTimeout,
    /// SIGTERM/SIGINT/SIGHUP or a console control event.
    Signal,
}

impl ShutdownReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ShutdownCommand => "shutdown_command",
            Self::ParentExited => "parent_exited",
            Self::IdleTimeout => "idle_timeout",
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

/// First-reason-wins shutdown latch.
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

/// Deletes a file we created when dropped.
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
    mux_tx: Sender<MuxInput>,
    auth_timeout: Duration,
    welcome: serde_json::Value,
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
    let hub = Arc::new(Hub::new());
    let (mux_tx, mux_rx) = mpsc::channel::<MuxInput>();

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
                // Only a `shutdown` command ends the multiplexer while we still hold
                // the input sender; on every other path the latch is already set.
                latch.request(ShutdownReason::ShutdownCommand);
            })
            .map_err(io_err("cannot start multiplexer thread"))?
    };

    if config.shared {
        if let Some(pid) = config.parent_pid {
            eprintln!("clankerd: ignoring --parent-pid {pid} in --shared mode");
        }
    } else if let Some(pid) = config.parent_pid {
        let watch = ParentWatch::new(pid);
        let latch = Arc::clone(&latch);
        thread::Builder::new()
            .name("clankerd-parent-watchdog".into())
            .spawn(move || {
                while latch.get().is_none() {
                    if watch.wait_for_exit(WATCHDOG_SLICE) {
                        eprintln!("clankerd: parent process {} exited", watch.pid());
                        latch.request(ShutdownReason::ParentExited);
                        break;
                    }
                }
            })
            .map_err(io_err("cannot start parent watchdog"))?;
    }

    let token_for_state = token.expose().to_owned();
    let services = Arc::new(ServicePool::start());
    let ctx = Arc::new(ConnCtx {
        token,
        hub: Arc::clone(&hub),
        services: Arc::clone(&services),
        mux_tx: mux_tx.clone(),
        auth_timeout: config.auth_timeout,
        welcome: json!({
            "daemon": "clankerd",
            "version": env!("CARGO_PKG_VERSION"),
            "protocolVersion": PROTOCOL_VERSION,
            "pid": std::process::id(),
            "shared": config.shared,
            "core": Handshake::v04_default(env!("CARGO_PKG_VERSION")),
            "services": ServiceCapabilities::current(),
        }),
    });
    let stop_accept = Arc::new(AtomicBool::new(false));
    let accept_thread = spawn_acceptor(listener, Arc::clone(&stop_accept), ctx)?;

    let mut state_guard = if config.shared || config.state_file.is_some() {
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

    let ready_line = json!({
        "name": "clankerd",
        "version": env!("CARGO_PKG_VERSION"),
        "protocolVersion": PROTOCOL_VERSION,
        "pid": std::process::id(),
        "transport": transport::TRANSPORT,
        "endpoint": endpoint,
        "authMethod": AUTH_METHOD,
        "shared": config.shared,
        "tokenFile": token_file.as_ref().map(|f| f.0.to_string_lossy().into_owned()),
        "stateFile": state_guard.as_ref().map(|g| g.path().to_string_lossy().into_owned()),
    });
    if let Err(err) = writeln!(ready, "{ready_line}").and_then(|()| ready.flush()) {
        eprintln!("clankerd: could not write ready line: {err}");
    }

    let reason = loop {
        if let Some(reason) = latch.wait(SUPERVISOR_TICK) {
            break reason;
        }
        if signals::requested() {
            latch.request(ShutdownReason::Signal);
            continue;
        }
        if let Some(idle_timeout) = config.idle_timeout {
            match hub.idle_poll(Instant::now(), idle_timeout) {
                IdlePoll::Idle => latch.request(ShutdownReason::IdleTimeout),
                IdlePoll::Probe(frame) => {
                    let _ = mux_tx.send(MuxInput::Data(frame));
                }
                IdlePoll::Busy => {}
            }
        }
    };

    // Remove the shared discovery file immediately so new clients do not attach
    // to a shutting-down daemon while teardown drains.
    if let Some(mut guard) = state_guard.take() {
        guard.remove_now();
    }

    teardown(
        reason,
        &mux_tx,
        mux_thread,
        &hub,
        &stop_accept,
        accept_thread,
    );
    drop(token_file);
    Ok(reason)
}

fn teardown(
    reason: ShutdownReason,
    mux_tx: &Sender<MuxInput>,
    mux_thread: JoinHandle<()>,
    hub: &Hub,
    stop_accept: &AtomicBool,
    accept_thread: JoinHandle<()>,
) {
    eprintln!("clankerd: shutting down ({})", reason.as_str());
    stop_accept.store(true, Ordering::SeqCst);

    // EOF on the host stream: the multiplexer kills every child process tree and returns.
    let _ = mux_tx.send(MuxInput::Eof);
    let deadline = Instant::now() + MUX_EXIT_GRACE;
    while !mux_thread.is_finished() && Instant::now() < deadline {
        thread::sleep(SUPERVISOR_TICK);
    }
    if mux_thread.is_finished() {
        let _ = mux_thread.join();
    } else {
        eprintln!("clankerd: multiplexer did not stop within {MUX_EXIT_GRACE:?}");
    }

    // Let writers flush what the multiplexer queued (e.g. the `shutdown` ack).
    hub.close_all();
    let deadline = Instant::now() + CLIENT_FLUSH_GRACE;
    while ACTIVE_WRITERS.load(Ordering::SeqCst) > 0 && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }

    // Dropping the listener (inside the accept thread) removes the socket file.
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
                            eprintln!("clankerd: cannot spawn connection thread: {err}");
                        }
                    }
                    Ok(None) => break,
                    Err(err) => {
                        if stop.load(Ordering::SeqCst) {
                            break;
                        }
                        eprintln!("clankerd: accept failed: {err}");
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

/// Drains the client's queue into the socket. Closing the queue (all senders
/// dropped) flushes the remaining frames and then shuts the connection down.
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
            eprintln!("clankerd: cannot serve connection: {err}");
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
            // `out` drops on return: the writer flushes this frame, then closes.
            let _ = out.try_send(encode(&Envelope::err_res(
                id,
                RpcError::new(ERR_UNAUTHENTICATED, reason),
            )));
            return;
        }
        AuthOutcome::Accepted { id } => {
            if out
                .try_send(encode(&Envelope::ok_res(id, ctx.welcome.clone())))
                .is_err()
            {
                return;
            }
        }
    }

    let client_id = ctx.hub.register(out.clone(), conn);

    // --- Authenticated session. ---
    let mut rejects = 0u32;
    while let Ok(event) = lines.recv() {
        let rejection = match event {
            ReadEvent::Line(line) => match frames::classify(&line) {
                Inbound::ServiceReq { id, method, params } => {
                    rejects = 0;
                    ctx.hub.touch();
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
                    if !handle_daemon_rpc(client_id, &ctx.hub, &out, id, chat_id, &method, params) {
                        break;
                    }
                    continue;
                }
                Inbound::Command(envelope) => {
                    rejects = 0;
                    ctx.hub.touch();
                    let mut should_forward = true;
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
                                if let Some(cid) =
                                    chat_id.as_deref().filter(|s| !s.trim().is_empty())
                                {
                                    ctx.hub.note_start_turn(
                                        client_id,
                                        cid,
                                        turn_id.as_deref(),
                                        &start.agent,
                                        start.model.as_deref(),
                                    );
                                }
                            }
                            Command::StopTurn { .. } | Command::RespondQuestion { .. } => {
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
                            Command::ReleaseIdleWarm { .. }
                            | Command::ActivePids { .. }
                            | Command::Shutdown { .. } => {}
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

fn handle_daemon_rpc(
    client_id: u64,
    hub: &Hub,
    out: &SyncSender<Vec<u8>>,
    id: String,
    envelope_chat_id: Option<String>,
    method: &str,
    params: Value,
) -> bool {
    match method {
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

fn extract_chat_id(params: &Value, fallback: Option<&str>) -> Option<String> {
    params
        .get("chatId")
        .and_then(Value::as_str)
        .or(fallback)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}
