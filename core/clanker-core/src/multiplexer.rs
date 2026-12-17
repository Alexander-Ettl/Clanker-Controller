//! Provider-neutral stdio NDJSON multiplexer for `clanker-core`.
//!
//! Dispatches every turn strictly through `Box<dyn ProviderDriver>` and `DriverAction`
//! obtained from `DriverRegistry` — zero provider-specific branches live here.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::io::{self, BufReader, Read, Write};
use std::path::Path;
use std::process::ChildStdin;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use clanker_protocol::{
    ActivePidsResult, Command, Envelope, FramingError, NdjsonReader, NdjsonWriter,
    ReleaseIdleWarmResult, RpcError, StopMode, StreamEvent, WireDialect,
};
use clanker_stream::common::events as stream_events;
use clanker_stream::common::line_buffer::LineBuffer;
use clanker_stream::{DriverAction, DriverFinish, DriverTurnRequest, ProviderDriver, SpawnSpec};
use serde_json::{json, Value};

use crate::drivers::DriverRegistry;
use crate::process::{
    current_cli_env, headless_env, repo_snapshots, spawn_managed, ParentDeathGuard,
    ProcessRegistry, SpawnOptions,
};

const LOOP_TICK: Duration = Duration::from_millis(50);
const POLL_INTERVAL: Duration = Duration::from_millis(500);
const CAPABILITY_TIMEOUT: Duration = Duration::from_secs(10);
const TERMINAL_WAIT_CAPABILITY_TIMEOUT: Duration = Duration::from_secs(300);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

enum StdinMsg {
    Write(String),
    Close,
}

enum CoreMsg {
    HostFrame(Envelope),
    HostEof,
    ChildStdout {
        chat_id: String,
        child_gen: u64,
        line: String,
    },
    ChildStderr {
        chat_id: String,
        child_gen: u64,
        line: String,
    },
    ChildFramingError {
        chat_id: String,
        child_gen: u64,
        detail: String,
    },
    ChildStdoutEof {
        chat_id: String,
        child_gen: u64,
    },
    ChildStderrEof {
        chat_id: String,
        child_gen: u64,
    },
}

struct WarmState {
    expires_at: Option<Instant>,
}

struct PendingRetry {
    due: Instant,
    request: DriverTurnRequest,
}

struct InFlightCap {
    chat_id: String,
    driver_cap_id: String,
    started_at: Instant,
    timeout: Duration,
}

struct ChatSession {
    driver_id: String,
    driver: Box<dyn ProviderDriver>,
    active_turn_id: Option<String>,
    child_gen: u64,
    has_child: bool,
    stdout_eof: bool,
    stderr_eof: bool,
    stdin_tx: Option<Sender<StdinMsg>>,
    warm_state: Option<WarmState>,
    pending_retry: Option<PendingRetry>,
    in_flight_caps: HashSet<String>,
    paused_actions: VecDeque<DriverAction>,
    paused_stdout: VecDeque<String>,
    pending_finish: Option<DriverFinish>,
}

impl ChatSession {
    fn new(driver_id: String, driver: Box<dyn ProviderDriver>) -> Self {
        Self {
            driver_id,
            driver,
            active_turn_id: None,
            child_gen: 0,
            has_child: false,
            stdout_eof: false,
            stderr_eof: false,
            stdin_tx: None,
            warm_state: None,
            pending_retry: None,
            in_flight_caps: HashSet::new(),
            paused_actions: VecDeque::new(),
            paused_stdout: VecDeque::new(),
            pending_finish: None,
        }
    }

    fn is_idle_warm(&self) -> bool {
        self.warm_state.is_some() && !self.driver.is_active()
    }
}

/// Multiplexes multiple chats over one stdio NDJSON stream using `DriverRegistry`.
pub struct Multiplexer<W: Write> {
    drivers: DriverRegistry,
    processes: ProcessRegistry,
    sessions: HashMap<String, ChatSession>,
    cap_owners: HashMap<String, InFlightCap>,
    next_cap_seq: u64,
    writer: NdjsonWriter<W>,
    tx: Sender<CoreMsg>,
    rx: Receiver<CoreMsg>,
    last_poll: Instant,
}

impl Multiplexer<io::StdoutLock<'static>> {
    /// Runs the production sidecar loop on process stdin/stdout until `shutdown` or stdin EOF.
    pub fn run_stdio(drivers: DriverRegistry) {
        let stdout = io::stdout().lock();
        let (tx, rx) = mpsc::channel();
        spawn_host_reader(io::stdin(), tx.clone());
        let mut mux = Multiplexer::new(drivers, stdout, tx, rx);
        mux.run();
    }
}

impl<W: Write> Multiplexer<W> {
    fn new(drivers: DriverRegistry, writer: W, tx: Sender<CoreMsg>, rx: Receiver<CoreMsg>) -> Self {
        Self {
            drivers,
            processes: ProcessRegistry::new(),
            sessions: HashMap::new(),
            cap_owners: HashMap::new(),
            next_cap_seq: 0,
            writer: NdjsonWriter::new(writer),
            tx,
            rx,
            last_poll: Instant::now(),
        }
    }

    /// Runs a multiplexer against custom `Read` / `Write` streams (used by integration tests).
    pub fn run_streams<R: Read + Send + 'static>(
        drivers: DriverRegistry,
        reader: R,
        writer: W,
    ) -> ProcessRegistry {
        let (tx, rx) = mpsc::channel();
        spawn_host_reader(reader, tx.clone());
        let mut mux = Multiplexer::new(drivers, writer, tx, rx);
        let registry = mux.processes.clone();
        mux.run();
        registry
    }

    /// Main event loop. Always reaps all child process trees before returning.
    pub fn run(&mut self) {
        let _death_guard = ParentDeathGuard::new(self.processes.clone());

        loop {
            match self.rx.recv_timeout(LOOP_TICK) {
                Ok(CoreMsg::HostFrame(frame)) => {
                    if self.handle_host_frame(frame) {
                        break;
                    }
                }
                Ok(CoreMsg::HostEof) => {
                    self.processes.kill_all();
                    break;
                }
                Ok(CoreMsg::ChildStdout {
                    chat_id,
                    child_gen,
                    line,
                }) => {
                    self.handle_child_stdout(&chat_id, child_gen, line);
                }
                Ok(CoreMsg::ChildStderr {
                    chat_id,
                    child_gen,
                    line,
                }) => {
                    self.handle_child_stderr(&chat_id, child_gen, &line);
                }
                Ok(CoreMsg::ChildFramingError {
                    chat_id,
                    child_gen,
                    detail,
                }) => {
                    self.handle_child_framing_error(&chat_id, child_gen, detail);
                }
                Ok(CoreMsg::ChildStdoutEof { chat_id, child_gen }) => {
                    self.handle_child_eof(&chat_id, child_gen, true);
                }
                Ok(CoreMsg::ChildStderrEof { chat_id, child_gen }) => {
                    self.handle_child_eof(&chat_id, child_gen, false);
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    self.processes.kill_all();
                    break;
                }
            }

            self.run_housekeeping();
        }

        self.processes.kill_all();
    }

    fn write_envelope(&mut self, env: &Envelope) {
        let _ = self.writer.write_frame(env);
    }

    fn handle_host_frame(&mut self, frame: Envelope) -> bool {
        match frame {
            Envelope::Cmd {
                id,
                chat_id,
                turn_id,
                command,
                ..
            } => self.handle_command(id, chat_id, turn_id, command),
            Envelope::Res {
                id,
                ok,
                result,
                error,
                ..
            } => {
                self.handle_capability_response(&id, ok, result, error);
                false
            }
            Envelope::Event { .. } | Envelope::Req { .. } => false,
        }
    }

    fn handle_command(
        &mut self,
        id: Option<String>,
        chat_id: Option<String>,
        turn_id: Option<String>,
        command: Command,
    ) -> bool {
        match command {
            Command::StartTurn(cmd) => {
                let Some(cid) = chat_id.filter(|s| !s.trim().is_empty()) else {
                    if let Some(req_id) = id {
                        self.write_envelope(&Envelope::err_res(
                            req_id,
                            RpcError::new("INVALID_PARAMS", "start_turn requires chatId"),
                        ));
                    }
                    return false;
                };
                self.handle_start_turn(id, cid, turn_id, *cmd);
                false
            }
            Command::StopTurn { mode } => {
                let Some(cid) = chat_id.filter(|s| !s.trim().is_empty()) else {
                    if let Some(req_id) = id {
                        self.write_envelope(&Envelope::err_res(
                            req_id,
                            RpcError::new("INVALID_PARAMS", "stop_turn requires chatId"),
                        ));
                    }
                    return false;
                };
                self.handle_stop_turn(id, &cid, mode);
                false
            }
            Command::BackgroundTask { tool_use_id } => {
                let Some(cid) = chat_id.filter(|s| !s.trim().is_empty()) else {
                    if let Some(req_id) = id {
                        self.write_envelope(&Envelope::err_res(
                            req_id,
                            RpcError::new("INVALID_PARAMS", "background_task requires chatId"),
                        ));
                    }
                    return false;
                };
                self.handle_background_task(id, &cid, tool_use_id.as_deref());
                false
            }
            Command::SteerTurn {
                prompt,
                attachments,
                mode,
            } => {
                let Some(cid) = chat_id.filter(|s| !s.trim().is_empty()) else {
                    if let Some(req_id) = id {
                        self.write_envelope(&Envelope::err_res(
                            req_id,
                            RpcError::new("INVALID_PARAMS", "steer_turn requires chatId"),
                        ));
                    }
                    return false;
                };
                self.handle_steer_turn(id, &cid, &prompt, &attachments, mode.unwrap_or_default());
                false
            }
            Command::RespondApproval(cmd) => {
                let Some(cid) = chat_id.filter(|s| !s.trim().is_empty()) else {
                    if let Some(req_id) = id {
                        self.write_envelope(&Envelope::err_res(
                            req_id,
                            RpcError::new("INVALID_PARAMS", "respond_approval requires chatId"),
                        ));
                    }
                    return false;
                };
                self.handle_respond_approval(id, &cid, cmd);
                false
            }
            Command::RespondQuestion { action_id, answers } => {
                let Some(cid) = chat_id.filter(|s| !s.trim().is_empty()) else {
                    if let Some(req_id) = id {
                        self.write_envelope(&Envelope::err_res(
                            req_id,
                            RpcError::new("INVALID_PARAMS", "respond_question requires chatId"),
                        ));
                    }
                    return false;
                };
                self.handle_respond_question(id, &cid, &action_id, &answers);
                false
            }
            Command::ReleaseIdleWarm {
                chat_id: target_chat,
            } => {
                let effective = target_chat.or(chat_id);
                let result = self.release_idle_warm(effective.as_deref());
                if let Some(req_id) = id {
                    let payload = serde_json::to_value(result).unwrap_or_else(|_| json!({}));
                    self.write_envelope(&Envelope::ok_res(req_id, payload));
                }
                false
            }
            Command::ActivePids {
                chat_id: target_chat,
            } => {
                let effective = target_chat.or(chat_id);
                let pids = self.processes.active_pids(effective.as_deref());
                if let Some(req_id) = id {
                    let payload = serde_json::to_value(ActivePidsResult { pids })
                        .unwrap_or_else(|_| json!({ "pids": [] }));
                    self.write_envelope(&Envelope::ok_res(req_id, payload));
                }
                false
            }
            Command::DisposeChat {
                chat_id: target_chat,
            } => {
                self.dispose_chat(&target_chat);
                if let Some(req_id) = id {
                    self.write_envelope(&Envelope::ok_res(req_id, json!({ "ok": true })));
                }
                false
            }
            Command::Shutdown { .. } => {
                self.processes.kill_all();
                self.sessions.clear();
                self.cap_owners.clear();
                if let Some(req_id) = id {
                    self.write_envelope(&Envelope::ok_res(req_id, json!({ "ok": true })));
                }
                true
            }
        }
    }

    fn handle_start_turn(
        &mut self,
        id: Option<String>,
        chat_id: String,
        turn_id: Option<String>,
        cmd: clanker_protocol::StartTurnCommand,
    ) {
        let agent = cmd.agent.clone();

        // Ensure a driver registered for `agent` exists for this chat; switch cleanly if changed.
        let needs_new = self
            .sessions
            .get(&chat_id)
            .is_none_or(|s| s.driver_id != agent);
        if needs_new {
            let Some(driver) = self.drivers.create(&agent) else {
                let msg = format!("unsupported provider: {agent}");
                if let Some(req_id) = id {
                    self.write_envelope(&Envelope::err_res(
                        req_id,
                        RpcError::new("UNKNOWN_PROVIDER", msg.clone()),
                    ));
                }
                self.write_envelope(&Envelope::event(
                    chat_id.clone(),
                    turn_id.clone(),
                    StreamEvent::Error {
                        code: Some("UNKNOWN_PROVIDER".to_owned()),
                        message: msg,
                        fatal: Some(false),
                        agent: Some(agent.clone()),
                        extra: BTreeMap::new(),
                    },
                ));
                self.write_envelope(&Envelope::event(
                    chat_id,
                    turn_id,
                    stream_events::turn_complete(&agent),
                ));
                return;
            };
            if self.sessions.contains_key(&chat_id) {
                self.dispose_chat(&chat_id);
            }
            self.sessions
                .insert(chat_id.clone(), ChatSession::new(agent.clone(), driver));
        }

        // Capture git repo snapshots for Undo Turn on fresh attempts.
        if cmd.attempt.unwrap_or(0) == 0 && !cmd.cwd.trim().is_empty() {
            let bases = repo_snapshots(Path::new(&cmd.cwd));
            if !bases.is_empty() {
                self.write_envelope(&Envelope::event(
                    chat_id.clone(),
                    turn_id.clone(),
                    StreamEvent::TurnBases {
                        bases,
                        started_at: now_ms(),
                        agent: Some(agent.clone()),
                        extra: BTreeMap::new(),
                    },
                ));
            }
        }

        let req = DriverTurnRequest {
            chat_id: chat_id.clone(),
            turn_id: turn_id.clone(),
            cmd,
        };

        self.clear_chat_capabilities(&chat_id);
        let actions_result = {
            let session = self.sessions.get_mut(&chat_id).expect("session created");
            session.active_turn_id = turn_id.clone();
            session.warm_state = None;
            session.pending_retry = None;
            session.paused_actions.clear();
            session.paused_stdout.clear();
            session.pending_finish = None;
            session.driver.start_turn(&req)
        };

        match actions_result {
            Ok(actions) => {
                self.execute_actions(&chat_id, actions);
                if let Some(req_id) = id {
                    let pids = self.processes.active_pids(Some(&chat_id));
                    let idle_warm = self
                        .sessions
                        .get(&chat_id)
                        .is_some_and(ChatSession::is_idle_warm);
                    self.write_envelope(&Envelope::ok_res(
                        req_id,
                        json!({ "ok": true, "pids": pids, "idleWarm": idle_warm }),
                    ));
                }
            }
            Err(err) => {
                let message = err.to_string();
                if let Some(req_id) = id {
                    self.write_envelope(&Envelope::err_res(
                        req_id,
                        RpcError::new("DRIVER_START_FAILED", message.clone()),
                    ));
                }
                self.write_envelope(&Envelope::event(
                    chat_id.clone(),
                    turn_id.clone(),
                    StreamEvent::Error {
                        code: Some("DRIVER_START_FAILED".to_owned()),
                        message,
                        fatal: Some(false),
                        agent: Some(agent.clone()),
                        extra: BTreeMap::new(),
                    },
                ));
                self.write_envelope(&Envelope::event(
                    chat_id,
                    turn_id,
                    stream_events::turn_complete(&agent),
                ));
            }
        }
    }

    fn handle_stop_turn(&mut self, id: Option<String>, chat_id: &str, mode: StopMode) {
        self.clear_chat_capabilities(chat_id);
        let actions = if let Some(session) = self.sessions.get_mut(chat_id) {
            session.pending_retry = None;
            session.paused_actions.clear();
            session.paused_stdout.clear();
            session.pending_finish = None;
            session.warm_state = None;
            session.driver.cancel(mode == StopMode::Interrupt)
        } else {
            Vec::new()
        };

        self.execute_actions(chat_id, actions);

        if let Some(req_id) = id {
            let pids = self.processes.active_pids(Some(chat_id));
            let idle_warm = self
                .sessions
                .get(chat_id)
                .is_some_and(ChatSession::is_idle_warm);
            self.write_envelope(&Envelope::ok_res(
                req_id,
                json!({ "ok": true, "pids": pids, "idleWarm": idle_warm }),
            ));
        }
    }

    fn handle_background_task(
        &mut self,
        id: Option<String>,
        chat_id: &str,
        tool_use_id: Option<&str>,
    ) {
        let (provider, res) = match self.sessions.get_mut(chat_id) {
            Some(session) => (
                Some(session.driver_id.clone()),
                session.driver.background_task(tool_use_id),
            ),
            None => (
                None,
                Err(clanker_stream::DriverError::InvalidState(format!(
                    "no active session for chatId {chat_id}"
                ))),
            ),
        };
        match res {
            Ok(actions) => {
                self.execute_actions(chat_id, actions);
                if let Some(req_id) = id {
                    self.write_envelope(&Envelope::ok_res(
                        req_id,
                        json!({ "ok": true, "provider": provider }),
                    ));
                }
            }
            Err(err) => {
                if let Some(req_id) = id {
                    let code = match err {
                        clanker_stream::DriverError::UnsupportedOperation(_) => "UNSUPPORTED",
                        clanker_stream::DriverError::InvalidState(_) => "INVALID_STATE",
                        clanker_stream::DriverError::Protocol(_) => "PROTOCOL_ERROR",
                    };
                    self.write_envelope(&Envelope::err_res(
                        req_id,
                        RpcError::new(code, err.to_string()),
                    ));
                }
            }
        }
    }

    fn handle_steer_turn(
        &mut self,
        id: Option<String>,
        chat_id: &str,
        prompt: &str,
        attachments: &[String],
        mode: clanker_protocol::SteerMode,
    ) {
        let (provider, res) = match self.sessions.get_mut(chat_id) {
            Some(session) => (
                Some(session.driver_id.clone()),
                session.driver.steer_turn(prompt, attachments, mode),
            ),
            None => (
                None,
                Err(clanker_stream::DriverError::InvalidState(format!(
                    "no active session for chatId {chat_id}"
                ))),
            ),
        };
        match res {
            Ok(actions) => {
                self.execute_actions(chat_id, actions);
                if let Some(req_id) = id {
                    self.write_envelope(&Envelope::ok_res(
                        req_id,
                        json!({ "ok": true, "provider": provider }),
                    ));
                }
            }
            Err(err) => {
                if let Some(req_id) = id {
                    let code = match err {
                        clanker_stream::DriverError::UnsupportedOperation(_) => "UNSUPPORTED",
                        clanker_stream::DriverError::InvalidState(_) => "INVALID_STATE",
                        clanker_stream::DriverError::Protocol(_) => "PROTOCOL_ERROR",
                    };
                    self.write_envelope(&Envelope::err_res(
                        req_id,
                        RpcError::new(code, err.to_string()),
                    ));
                }
            }
        }
    }

    fn handle_respond_approval(
        &mut self,
        id: Option<String>,
        chat_id: &str,
        cmd: clanker_protocol::RespondApprovalCommand,
    ) {
        let res = match self.sessions.get_mut(chat_id) {
            Some(session) => session.driver.respond_approval(&cmd),
            None => Err(clanker_stream::DriverError::InvalidState(format!(
                "no active session for chatId {chat_id}"
            ))),
        };
        match res {
            Ok(actions) => {
                self.execute_actions(chat_id, actions);
                if let Some(req_id) = id {
                    self.write_envelope(&Envelope::ok_res(req_id, json!({ "ok": true })));
                }
            }
            Err(err) => {
                if let Some(req_id) = id {
                    self.write_envelope(&Envelope::err_res(
                        req_id,
                        RpcError::new("APPROVAL_FAILED", err.to_string()),
                    ));
                }
            }
        }
    }

    fn handle_respond_question(
        &mut self,
        id: Option<String>,
        chat_id: &str,
        action_id: &str,
        answers: &BTreeMap<String, clanker_protocol::AnswerValue>,
    ) {
        let res = match self.sessions.get_mut(chat_id) {
            Some(session) => session.driver.respond_question(action_id, answers),
            None => Err(clanker_stream::DriverError::InvalidState(format!(
                "no active session for chatId {chat_id}"
            ))),
        };
        match res {
            Ok(actions) => {
                self.execute_actions(chat_id, actions);
                if let Some(req_id) = id {
                    self.write_envelope(&Envelope::ok_res(req_id, json!({ "ok": true })));
                }
            }
            Err(err) => {
                if let Some(req_id) = id {
                    self.write_envelope(&Envelope::err_res(
                        req_id,
                        RpcError::new("QUESTION_FAILED", err.to_string()),
                    ));
                }
            }
        }
    }

    fn release_idle_warm(&mut self, chat_id: Option<&str>) -> ReleaseIdleWarmResult {
        let targets: Vec<String> = match chat_id {
            Some(cid) => self
                .sessions
                .get(cid)
                .filter(|s| s.is_idle_warm())
                .map(|_| vec![cid.to_owned()])
                .unwrap_or_default(),
            None => self
                .sessions
                .iter()
                .filter(|(_, s)| s.is_idle_warm())
                .map(|(cid, _)| cid.clone())
                .collect(),
        };

        let mut released = 0usize;
        for cid in targets {
            if self.reap_idle_warm_chat(&cid) {
                released += 1;
            }
        }

        let ext = self.processes.release_idle_warm(chat_id);
        released += ext.released;
        ReleaseIdleWarmResult {
            closed: released > 0,
            released,
        }
    }

    fn reap_idle_warm_chat(&mut self, chat_id: &str) -> bool {
        let Some(session) = self.sessions.get_mut(chat_id) else {
            return false;
        };
        if !session.is_idle_warm() {
            return false;
        }
        session.warm_state = None;
        session.child_gen = session.child_gen.wrapping_add(1);
        session.has_child = false;
        if let Some(tx) = session.stdin_tx.take() {
            let _ = tx.send(StdinMsg::Close);
        }
        self.processes.kill_chat(chat_id);
        let actions = session.driver.finish(DriverFinish::default());
        self.execute_actions(chat_id, actions);
        true
    }

    fn dispose_chat(&mut self, chat_id: &str) {
        self.clear_chat_capabilities(chat_id);
        if let Some(mut session) = self.sessions.remove(chat_id) {
            let _ = session.driver.cancel(false);
            if let Some(tx) = session.stdin_tx.take() {
                let _ = tx.send(StdinMsg::Close);
            }
        }
        self.processes.kill_chat(chat_id);
    }

    fn clear_chat_capabilities(&mut self, chat_id: &str) {
        if let Some(session) = self.sessions.get_mut(chat_id) {
            for wire_id in session.in_flight_caps.drain() {
                self.cap_owners.remove(&wire_id);
            }
        }
    }

    fn handle_capability_response(
        &mut self,
        wire_id: &str,
        ok: bool,
        result: Option<Value>,
        error: Option<RpcError>,
    ) {
        let Some(owner) = self.cap_owners.remove(wire_id) else {
            return;
        };
        let chat_id = owner.chat_id;
        let payload = if ok {
            result.unwrap_or(Value::Null)
        } else {
            error
                .and_then(|e| serde_json::to_value(e).ok())
                .unwrap_or_else(|| json!({ "message": "capability failed" }))
        };

        let actions = {
            let Some(session) = self.sessions.get_mut(&chat_id) else {
                return;
            };
            session.in_flight_caps.remove(wire_id);
            session
                .driver
                .feed_capability_response(&owner.driver_cap_id, ok, payload)
        };
        self.execute_actions(&chat_id, actions);
        self.drain_paused_stdout(&chat_id);
    }

    fn drain_paused_stdout(&mut self, chat_id: &str) {
        loop {
            // First flush any same-batch actions deferred behind completed capability requests
            // (so e.g. thoughts/usage always land before the step's first delta or tool_start).
            let deferred_actions = {
                let Some(session) = self.sessions.get_mut(chat_id) else {
                    return;
                };
                if !session.in_flight_caps.is_empty() {
                    return;
                }
                if !session.paused_actions.is_empty() {
                    Some(
                        std::mem::take(&mut session.paused_actions)
                            .into_iter()
                            .collect::<Vec<_>>(),
                    )
                } else {
                    None
                }
            };
            if let Some(actions) = deferred_actions {
                self.execute_actions(chat_id, actions);
                continue;
            }

            let next_line = {
                let Some(session) = self.sessions.get_mut(chat_id) else {
                    return;
                };
                if !session.in_flight_caps.is_empty() {
                    return;
                }
                session.paused_stdout.pop_front()
            };
            let Some(line) = next_line else {
                break;
            };
            let actions = {
                let Some(session) = self.sessions.get_mut(chat_id) else {
                    return;
                };
                session.driver.feed_stdout(&line)
            };
            self.execute_actions(chat_id, actions);
        }

        // If the child exited while capability responses were in flight, run finish now.
        let pending_finish = {
            let Some(session) = self.sessions.get_mut(chat_id) else {
                return;
            };
            if !session.in_flight_caps.is_empty() {
                return;
            }
            session.pending_finish.take()
        };
        if let Some(status) = pending_finish {
            let actions = {
                let Some(session) = self.sessions.get_mut(chat_id) else {
                    return;
                };
                session.driver.finish(status)
            };
            self.execute_actions(chat_id, actions);
        }
    }

    fn handle_child_stdout(&mut self, chat_id: &str, child_gen: u64, line: String) {
        let mut opt_line = Some(line);
        let should_pause = {
            let Some(session) = self.sessions.get_mut(chat_id) else {
                return;
            };
            if session.child_gen != child_gen {
                return;
            }
            if !session.in_flight_caps.is_empty() {
                if let Some(l) = opt_line.take() {
                    session.paused_stdout.push_back(l);
                }
                true
            } else {
                false
            }
        };
        if should_pause {
            return;
        }
        let Some(line) = opt_line else {
            return;
        };
        let actions = {
            let Some(session) = self.sessions.get_mut(chat_id) else {
                return;
            };
            session.driver.feed_stdout(&line)
        };
        self.execute_actions(chat_id, actions);
    }

    fn handle_child_stderr(&mut self, chat_id: &str, child_gen: u64, line: &str) {
        let actions = {
            let Some(session) = self.sessions.get_mut(chat_id) else {
                return;
            };
            if session.child_gen != child_gen {
                return;
            }
            session.driver.feed_stderr(line)
        };
        self.execute_actions(chat_id, actions);
    }

    fn handle_child_framing_error(&mut self, chat_id: &str, child_gen: u64, detail: String) {
        let Some(session) = self.sessions.get(chat_id) else {
            return;
        };
        if session.child_gen != child_gen {
            return;
        }
        let agent = session.driver_id.clone();
        let turn_id = session.active_turn_id.clone();
        self.write_envelope(&Envelope::event(
            chat_id.to_owned(),
            turn_id,
            StreamEvent::Diagnostic {
                agent: Some(agent),
                text: format!("stream framing warning: {detail}"),
                timestamp: String::new(),
                extra: BTreeMap::new(),
            },
        ));
    }

    fn handle_child_eof(&mut self, chat_id: &str, child_gen: u64, is_stdout: bool) {
        let both_closed = {
            let Some(session) = self.sessions.get_mut(chat_id) else {
                return;
            };
            if session.child_gen != child_gen {
                return;
            }
            if is_stdout {
                session.stdout_eof = true;
            } else {
                session.stderr_eof = true;
            }
            session.stdout_eof && session.stderr_eof
        };

        if !both_closed {
            return;
        }

        let status = match self.processes.take_active(chat_id) {
            Some(mut child) => {
                // Bounded reap: both stdout & stderr hit EOF, so a well-behaved child exits
                // within milliseconds. Never block the single multiplexer thread forever if a
                // child closed stdio pipes while lingering alive.
                let deadline = Instant::now() + Duration::from_millis(500);
                let mut exit = None;
                loop {
                    match child.try_wait() {
                        Ok(Some(st)) => {
                            exit = Some(st);
                            break;
                        }
                        Ok(None) => {
                            if Instant::now() >= deadline {
                                break;
                            }
                            thread::sleep(Duration::from_millis(15));
                        }
                        Err(_) => break,
                    }
                }
                if exit.is_none() {
                    child.kill_tree(Duration::from_millis(500));
                    if let Ok(Some(st)) = child.try_wait() {
                        exit = Some(st);
                    }
                }
                match exit {
                    Some(st) => DriverFinish {
                        exit_code: st.code(),
                        signal: exit_signal_string(&st),
                    },
                    None => DriverFinish::default(),
                }
            }
            None => DriverFinish::default(),
        };

        let defer = {
            let Some(session) = self.sessions.get_mut(chat_id) else {
                return;
            };
            if session.child_gen != child_gen {
                return;
            }
            session.has_child = false;
            session.stdin_tx = None;
            session.warm_state = None;
            if !session.in_flight_caps.is_empty() {
                session.pending_finish = Some(status.clone());
                true
            } else {
                false
            }
        };

        if defer {
            return;
        }

        let actions = {
            let Some(session) = self.sessions.get_mut(chat_id) else {
                return;
            };
            session.driver.finish(status)
        };
        self.execute_actions(chat_id, actions);
    }

    fn execute_actions(&mut self, chat_id: &str, actions: Vec<DriverAction>) {
        let batch_arms_warm = actions
            .iter()
            .any(|a| matches!(a, DriverAction::ArmIdleWarm { .. }));
        let batch_kills_child = actions.iter().any(|a| matches!(a, DriverAction::KillChild));

        let mut paused_on_cap = false;
        let mut iter = actions.into_iter();
        while let Some(action) = iter.next() {
            // Once a batch issues one or more `RequestCapability` RPCs, defer all subsequent
            // non-capability actions in the same batch until the Host replies so capability-derived
            // events (e.g. thoughts, context usage) never land in the middle of a streamed step.
            if paused_on_cap && !matches!(action, DriverAction::RequestCapability { .. }) {
                if let Some(session) = self.sessions.get_mut(chat_id) {
                    let mut rest = Vec::with_capacity(1 + iter.len());
                    rest.push(action);
                    rest.extend(iter);
                    for deferred in rest.into_iter().rev() {
                        session.paused_actions.push_front(deferred);
                    }
                }
                break;
            }

            match action {
                DriverAction::Emit(mut event) => {
                    let turn_id = self
                        .sessions
                        .get(chat_id)
                        .and_then(|s| s.active_turn_id.clone());

                    if let StreamEvent::TurnComplete(ref mut payload) = event {
                        let pids = if batch_kills_child {
                            Vec::new()
                        } else {
                            self.processes.active_pids(Some(chat_id))
                        };
                        let idle_warm = !batch_kills_child
                            && (batch_arms_warm
                                || self
                                    .sessions
                                    .get(chat_id)
                                    .is_some_and(ChatSession::is_idle_warm));
                        payload.extra.insert(
                            "_clankerState".to_owned(),
                            json!({ "pids": pids, "idleWarm": idle_warm }),
                        );
                    }

                    self.write_envelope(&Envelope::event(chat_id.to_owned(), turn_id, event));
                }
                DriverAction::Spawn(spec) => {
                    self.spawn_driver_child(chat_id, spec);
                }
                DriverAction::WriteStdin(data) => {
                    if let Some(tx) = self.sessions.get(chat_id).and_then(|s| s.stdin_tx.as_ref()) {
                        let _ = tx.send(StdinMsg::Write(data));
                    }
                }
                DriverAction::CloseStdin => {
                    if let Some(tx) = self
                        .sessions
                        .get_mut(chat_id)
                        .and_then(|s| s.stdin_tx.take())
                    {
                        let _ = tx.send(StdinMsg::Close);
                    }
                }
                DriverAction::SendJsonRpc(msg) => {
                    if let Ok(line) = msg.encode_line(WireDialect::JsonRpc2) {
                        if let Some(tx) =
                            self.sessions.get(chat_id).and_then(|s| s.stdin_tx.as_ref())
                        {
                            let _ = tx.send(StdinMsg::Write(line));
                        }
                    }
                }
                DriverAction::RequestCapability { id, method, params } => {
                    self.next_cap_seq += 1;
                    let wire_id = format!("cap-{}", self.next_cap_seq);
                    let turn_id = if let Some(session) = self.sessions.get_mut(chat_id) {
                        session.in_flight_caps.insert(wire_id.clone());
                        session.active_turn_id.clone()
                    } else {
                        continue;
                    };
                    let cap_timeout = if method == "terminal/wait_for_exit" {
                        TERMINAL_WAIT_CAPABILITY_TIMEOUT
                    } else {
                        CAPABILITY_TIMEOUT
                    };
                    self.cap_owners.insert(
                        wire_id.clone(),
                        InFlightCap {
                            chat_id: chat_id.to_owned(),
                            driver_cap_id: id,
                            started_at: Instant::now(),
                            timeout: cap_timeout,
                        },
                    );
                    self.write_envelope(&Envelope::req(
                        wire_id,
                        Some(chat_id.to_owned()),
                        turn_id,
                        method,
                        params,
                    ));
                    paused_on_cap = true;
                }
                DriverAction::KillChild => {
                    if let Some(session) = self.sessions.get_mut(chat_id) {
                        session.child_gen = session.child_gen.wrapping_add(1);
                        session.has_child = false;
                        session.warm_state = None;
                        session.paused_actions.clear();
                        session.paused_stdout.clear();
                        if let Some(tx) = session.stdin_tx.take() {
                            let _ = tx.send(StdinMsg::Close);
                        }
                    }
                    self.processes.kill_chat(chat_id);
                }
                DriverAction::ArmIdleWarm { idle_ms } => {
                    if let Some(session) = self.sessions.get_mut(chat_id) {
                        let expires_at =
                            (idle_ms > 0).then(|| Instant::now() + Duration::from_millis(idle_ms));
                        session.warm_state = Some(WarmState { expires_at });
                    }
                }
                DriverAction::ScheduleRetry { delay_ms, request } => {
                    if let Some(session) = self.sessions.get_mut(chat_id) {
                        session.pending_retry = Some(PendingRetry {
                            due: Instant::now() + Duration::from_millis(delay_ms),
                            request: *request,
                        });
                    }
                }
            }
        }
    }

    fn spawn_driver_child(&mut self, chat_id: &str, spec: SpawnSpec) {
        let base_env = current_cli_env(&BTreeMap::new(), None);
        let mut overrides = headless_env(&spec.command, &base_env);
        for (k, v) in &spec.env {
            overrides.insert(k.clone(), v.clone());
        }
        let final_env = current_cli_env(&overrides, None);

        let cwd = if spec.cwd.trim().is_empty() {
            std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("."))
        } else {
            std::path::PathBuf::from(&spec.cwd)
        };

        let mut opts = SpawnOptions::new(&spec.command, spec.args, cwd);
        opts.env = final_env;
        opts.stdin_piped = true;
        opts.stdout_piped = true;
        opts.stderr_piped = true;

        let child_gen = {
            let Some(session) = self.sessions.get_mut(chat_id) else {
                return;
            };
            session.child_gen = session.child_gen.wrapping_add(1);
            session.stdout_eof = false;
            session.stderr_eof = false;
            session.warm_state = None;
            if let Some(tx) = session.stdin_tx.take() {
                let _ = tx.send(StdinMsg::Close);
            }
            session.child_gen
        };

        let mut managed = match spawn_managed(&opts) {
            Ok(child) => child,
            Err(err) => {
                let (agent, turn_id) = match self.sessions.get(chat_id) {
                    Some(s) => (s.driver_id.clone(), s.active_turn_id.clone()),
                    None => (String::new(), None),
                };
                self.write_envelope(&Envelope::event(
                    chat_id.to_owned(),
                    turn_id.clone(),
                    StreamEvent::Delta {
                        text: format!("Unable to start {agent}: {err}"),
                        model: Some(agent.clone()),
                        agent: Some(agent.clone()),
                        agy_quota_error: None,
                        extra: BTreeMap::new(),
                    },
                ));
                self.write_envelope(&Envelope::event(
                    chat_id.to_owned(),
                    turn_id,
                    stream_events::turn_complete(&agent),
                ));
                return;
            }
        };

        let stdin = managed.take_stdin();
        let stdout = managed.take_stdout();
        let stderr = managed.take_stderr();

        self.processes.register_active(chat_id.to_owned(), managed);

        let stdin_tx = stdin.map(spawn_stdin_writer);

        if let Some(out) = stdout {
            spawn_pipe_reader(out, chat_id.to_owned(), child_gen, true, self.tx.clone());
        } else {
            let _ = self.tx.send(CoreMsg::ChildStdoutEof {
                chat_id: chat_id.to_owned(),
                child_gen,
            });
        }

        if let Some(err) = stderr {
            spawn_pipe_reader(err, chat_id.to_owned(), child_gen, false, self.tx.clone());
        } else {
            let _ = self.tx.send(CoreMsg::ChildStderrEof {
                chat_id: chat_id.to_owned(),
                child_gen,
            });
        }

        if let Some(ref tx) = stdin_tx {
            if !spec.input.is_empty() {
                let _ = tx.send(StdinMsg::Write(spec.input));
            }
            if !spec.keep_stdin_open {
                let _ = tx.send(StdinMsg::Close);
            }
        }

        if let Some(session) = self.sessions.get_mut(chat_id) {
            session.has_child = true;
            session.stdin_tx = if spec.keep_stdin_open { stdin_tx } else { None };
        }
    }

    fn run_housekeeping(&mut self) {
        let now = Instant::now();

        // 1. Fire any scheduled retries whose backoff delay has elapsed.
        let due_retries: Vec<(String, DriverTurnRequest)> = self
            .sessions
            .iter_mut()
            .filter_map(|(cid, session)| {
                let is_due = session.pending_retry.as_ref().is_some_and(|r| r.due <= now);
                if is_due {
                    session
                        .pending_retry
                        .take()
                        .map(|r| (cid.clone(), r.request))
                } else {
                    None
                }
            })
            .collect();
        for (cid, req) in due_retries {
            let actions_res = match self.sessions.get_mut(&cid) {
                Some(session) => session.driver.start_turn(&req),
                None => continue,
            };
            if let Ok(actions) = actions_res {
                self.execute_actions(&cid, actions);
            }
        }

        // 2. Reap expired idle warm processes.
        let expired_warm: Vec<String> = self
            .sessions
            .iter()
            .filter(|(_, s)| {
                s.is_idle_warm()
                    && s.warm_state
                        .as_ref()
                        .and_then(|w| w.expires_at)
                        .is_some_and(|exp| exp <= now)
            })
            .map(|(cid, _)| cid.clone())
            .collect();
        for cid in expired_warm {
            self.reap_idle_warm_chat(&cid);
        }
        let _ = self.processes.reap_expired_warm(now);

        // 3. Time out stuck capability requests so a dead/unresponsive host cannot wedge a chat.
        let expired_caps: Vec<String> = self
            .cap_owners
            .iter()
            .filter(|(_, cap)| now.saturating_duration_since(cap.started_at) >= cap.timeout)
            .map(|(id, _)| id.clone())
            .collect();
        for wire_id in expired_caps {
            self.handle_capability_response(
                &wire_id,
                false,
                None,
                Some(RpcError::new(
                    "CAPABILITY_TIMEOUT",
                    "host capability request timed out",
                )),
            );
        }

        // 4. Periodic provider-neutral polling (e.g. background subagent transcript tailing).
        if now.saturating_duration_since(self.last_poll) >= POLL_INTERVAL {
            self.last_poll = now;
            let active_chats: Vec<String> = self
                .sessions
                .iter()
                .filter(|(_, s)| s.driver.is_active() || s.warm_state.is_some())
                .map(|(cid, _)| cid.clone())
                .collect();
            for cid in active_chats {
                let actions = match self.sessions.get_mut(&cid) {
                    Some(session) => session.driver.poll(),
                    None => continue,
                };
                if !actions.is_empty() {
                    self.execute_actions(&cid, actions);
                }
            }
        }
    }
}

fn spawn_host_reader<R: Read + Send + 'static>(reader: R, tx: Sender<CoreMsg>) {
    thread::spawn(move || {
        let mut ndjson = NdjsonReader::new(BufReader::new(reader));
        loop {
            match ndjson.read_frame::<Envelope>() {
                Ok(Some(frame)) => {
                    if tx.send(CoreMsg::HostFrame(frame)).is_err() {
                        break;
                    }
                }
                Ok(None) => {
                    let _ = tx.send(CoreMsg::HostEof);
                    break;
                }
                Err(FramingError::Io(_)) => {
                    let _ = tx.send(CoreMsg::HostEof);
                    break;
                }
                Err(err) => {
                    eprintln!("clanker-core host framing warning: {err}");
                }
            }
        }
    });
}

fn spawn_stdin_writer(mut stdin: ChildStdin) -> Sender<StdinMsg> {
    let (tx, rx) = mpsc::channel::<StdinMsg>();
    thread::spawn(move || {
        while let Ok(msg) = rx.recv() {
            match msg {
                StdinMsg::Write(data) => {
                    if stdin.write_all(data.as_bytes()).is_err() || stdin.flush().is_err() {
                        break;
                    }
                }
                StdinMsg::Close => break,
            }
        }
        drop(stdin);
    });
    tx
}

fn spawn_pipe_reader<R: Read + Send + 'static>(
    mut reader: R,
    chat_id: String,
    child_gen: u64,
    is_stdout: bool,
    tx: Sender<CoreMsg>,
) {
    thread::spawn(move || {
        let mut line_buf = LineBuffer::default();
        let mut chunk = [0u8; 8192];
        loop {
            match reader.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    for res in line_buf.push(&chunk[..n]) {
                        match res {
                            Ok(line) => {
                                let msg = if is_stdout {
                                    CoreMsg::ChildStdout {
                                        chat_id: chat_id.clone(),
                                        child_gen,
                                        line,
                                    }
                                } else {
                                    CoreMsg::ChildStderr {
                                        chat_id: chat_id.clone(),
                                        child_gen,
                                        line,
                                    }
                                };
                                if tx.send(msg).is_err() {
                                    return;
                                }
                            }
                            Err(err) => {
                                let _ = tx.send(CoreMsg::ChildFramingError {
                                    chat_id: chat_id.clone(),
                                    child_gen,
                                    detail: err.to_string(),
                                });
                            }
                        }
                    }
                }
                Err(_) => break,
            }
        }
        if let Some(res) = line_buf.finish() {
            match res {
                Ok(line) => {
                    let msg = if is_stdout {
                        CoreMsg::ChildStdout {
                            chat_id: chat_id.clone(),
                            child_gen,
                            line,
                        }
                    } else {
                        CoreMsg::ChildStderr {
                            chat_id: chat_id.clone(),
                            child_gen,
                            line,
                        }
                    };
                    let _ = tx.send(msg);
                }
                Err(err) => {
                    let _ = tx.send(CoreMsg::ChildFramingError {
                        chat_id: chat_id.clone(),
                        child_gen,
                        detail: err.to_string(),
                    });
                }
            }
        }
        let eof = if is_stdout {
            CoreMsg::ChildStdoutEof { chat_id, child_gen }
        } else {
            CoreMsg::ChildStderrEof { chat_id, child_gen }
        };
        let _ = tx.send(eof);
    });
}

#[cfg(unix)]
fn exit_signal_string(status: &std::process::ExitStatus) -> Option<String> {
    use std::os::unix::process::ExitStatusExt;
    status.signal().map(|s| s.to_string())
}

#[cfg(not(unix))]
fn exit_signal_string(_status: &std::process::ExitStatus) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use clanker_protocol::{JsonRpcMessage, StopReason};
    use std::fs;
    use std::path::PathBuf;

    /// Phase 3 Exit Gate: replay the synthetic ACP v1 fixture through the frozen protocol types
    /// and verify every ACP session/update and prompt stopReason deserializes into a frozen `StreamEvent`.
    /// No ACP driver ships in v0.4.0.
    #[test]
    fn acp_v1_fixture_replays_into_frozen_stream_events() {
        let fixture_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../extensions/chat/test/fixtures/acp");
        let jsonl = fs::read_to_string(fixture_dir.join("v1-session-lifecycle.jsonl"))
            .expect("ACP fixture jsonl must exist");
        let expected_str =
            fs::read_to_string(fixture_dir.join("v1-session-lifecycle.expected.json"))
                .expect("ACP fixture expected.json must exist");
        let expected_doc: Value =
            serde_json::from_str(&expected_str).expect("expected.json must parse");
        let expected_json = expected_doc
            .get("events")
            .and_then(Value::as_array)
            .expect("expected.json must have events array");

        // 0. Every frozenFrame in wireMapping must deserialize into Envelope cleanly.
        if let Some(mappings) = expected_doc.get("wireMapping").and_then(Value::as_array) {
            for entry in mappings {
                if let Some(frames) = entry.get("frozenFrames").and_then(Value::as_array) {
                    for frame in frames {
                        let parsed: Envelope = serde_json::from_value(frame.clone())
                            .expect("frozenFrame must deserialize into Envelope");
                        let rt = serde_json::to_value(&parsed).expect("Envelope must serialize");
                        assert_eq!(&rt, frame, "ACP frozenFrame round-trip must be lossless");
                    }
                }
            }
        }

        // 1. Every line in the ACP JSON-RPC fixture must parse cleanly via JsonRpcMessage.
        let mut parsed_rpc = 0usize;
        for line in jsonl.lines().filter(|l| !l.trim().is_empty()) {
            let raw_val: Value =
                serde_json::from_str(line).expect("every ACP line must be valid JSON");
            assert_eq!(raw_val.get("jsonrpc").and_then(Value::as_str), Some("2.0"));
            let _msg = JsonRpcMessage::parse_line(line)
                .expect("every ACP line must parse as JsonRpcMessage");
            parsed_rpc += 1;
        }
        assert!(
            parsed_rpc >= 10,
            "ACP lifecycle fixture should have >= 10 frames"
        );

        // 2. Every expected normalized ACP event must deserialize into the frozen `StreamEvent` enum
        //    and round-trip losslessly.
        let mut saw_plan = false;
        let mut saw_mode_change = false;
        let mut saw_available_commands = false;
        let mut saw_stop_reason = false;

        for raw in expected_json {
            let ev: StreamEvent = serde_json::from_value(raw.clone())
                .expect("ACP event must deserialize into StreamEvent");
            match &ev {
                StreamEvent::Plan { entries, .. } if !entries.is_empty() => saw_plan = true,
                StreamEvent::ModeChange { mode_id, .. } if !mode_id.is_empty() => {
                    saw_mode_change = true;
                }
                StreamEvent::AvailableCommands { commands, .. } if !commands.is_empty() => {
                    saw_available_commands = true;
                }
                StreamEvent::TurnComplete(payload)
                    if payload.stop_reason == Some(StopReason::EndTurn) =>
                {
                    saw_stop_reason = true;
                }
                _ => {}
            }
            let roundtripped = serde_json::to_value(&ev).expect("StreamEvent must serialize");
            let reparsed: StreamEvent = serde_json::from_value(roundtripped)
                .expect("serialized ACP StreamEvent must re-parse");
            assert_eq!(
                reparsed, ev,
                "ACP StreamEvent round-trip must preserve typed value"
            );
        }

        assert!(saw_plan, "ACP fixture must cover plan");
        assert!(saw_mode_change, "ACP fixture must cover mode_change");
        assert!(
            saw_available_commands,
            "ACP fixture must cover available_commands"
        );
        assert!(
            saw_stop_reason,
            "ACP fixture must cover turn_complete.stopReason"
        );
    }

    /// Verifies `multiplexer.rs` contains zero provider-specific branches or concrete driver imports.
    #[test]
    fn multiplexer_has_zero_provider_specific_branches() {
        let source = include_str!("multiplexer.rs");
        let code_before_tests = source.split("#[cfg(test)]").next().unwrap_or(source);
        for forbidden in [
            "ClaudeDriver",
            "CopilotDriver",
            "CodexAppServerDriver",
            "GeminiDriver",
            "\"claude\"",
            "\"copilot\"",
            "\"codex\"",
            "\"gemini\"",
        ] {
            assert!(
                !code_before_tests.contains(forbidden),
                "multiplexer.rs must stay provider-neutral (found forbidden token `{forbidden}`)"
            );
        }
    }

    /// Regression: when a driver returns `[RequestCapability(...), RequestCapability(...), Emit(Delta("Everything i"))]`
    /// from one stdout step, the multiplexer MUST hold `Emit(Delta("Everything i"))` until the Host replies to
    /// the capability requests so thoughts/usage arrive BEFORE the step's first delta instead of splitting words.
    #[test]
    fn capability_requests_defer_same_batch_actions_until_host_replies() {
        struct CapOrderDriver {
            active: bool,
        }
        impl ProviderDriver for CapOrderDriver {
            fn id(&self) -> &str {
                "cap-order-mock"
            }
            fn is_active(&self) -> bool {
                self.active
            }
            fn start_turn(
                &mut self,
                _req: &DriverTurnRequest,
            ) -> Result<Vec<DriverAction>, clanker_stream::DriverError> {
                self.active = true;
                Ok(Vec::new())
            }
            fn feed_stdout(&mut self, line: &str) -> Vec<DriverAction> {
                if line == "chunk1" {
                    vec![
                        DriverAction::RequestCapability {
                            id: "d-thoughts".to_owned(),
                            method: "mock_thoughts".to_owned(),
                            params: json!({}),
                        },
                        DriverAction::RequestCapability {
                            id: "d-context".to_owned(),
                            method: "mock_context".to_owned(),
                            params: json!({}),
                        },
                        DriverAction::Emit(stream_events::delta("cap-order-mock", "Everything i")),
                    ]
                } else {
                    vec![
                        DriverAction::Emit(stream_events::delta("cap-order-mock", line)),
                        DriverAction::Emit(stream_events::turn_complete("cap-order-mock")),
                    ]
                }
            }
            fn feed_stderr(&mut self, _line: &str) -> Vec<DriverAction> {
                Vec::new()
            }
            fn feed_capability_response(
                &mut self,
                id: &str,
                _ok: bool,
                _payload: Value,
            ) -> Vec<DriverAction> {
                if id == "d-thoughts" {
                    vec![DriverAction::Emit(stream_events::thought(
                        "cap-order-mock",
                        "Thinking before text.",
                    ))]
                } else {
                    vec![DriverAction::Emit(stream_events::usage(
                        "cap-order-mock",
                        Some(42_000),
                        Some(512_000),
                        None,
                    ))]
                }
            }
            fn cancel(&mut self, _interrupt: bool) -> Vec<DriverAction> {
                self.active = false;
                Vec::new()
            }
            fn finish(&mut self, _status: DriverFinish) -> Vec<DriverAction> {
                self.active = false;
                Vec::new()
            }
        }

        let mut reg = DriverRegistry::new();
        reg.register("cap-order-mock", || {
            Box::new(CapOrderDriver { active: false })
        });

        let (tx, rx) = mpsc::channel();
        let buf = Vec::<u8>::new();
        let mut mux = Multiplexer::new(reg, buf, tx, rx);

        let cmd = clanker_protocol::StartTurnCommand {
            agent: "cap-order-mock".to_owned(),
            prompt: "hi".to_owned(),
            cwd: String::new(),
            attachments: Vec::new(),
            attachments_dir: None,
            knowledge_dirs: Vec::new(),
            model: None,
            effort: None,
            resume: None,
            fresh_prompt: None,
            permission_mode: None,
            interactive: Some(true),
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
            binary_path: None,
            agy_home: None,
            session_dir: None,
            workspace_roots: None,
        };
        mux.handle_start_turn(None, "c1".to_owned(), Some("t1".to_owned()), cmd);
        let child_gen = mux.sessions.get("c1").unwrap().child_gen;

        // Feed chunk 1 (triggers 2 parallel capability requests + Delta("Everything i"))
        // and chunk 2 ("s verified") back-to-back before Host replies.
        mux.handle_child_stdout("c1", child_gen, "chunk1".to_owned());
        mux.handle_child_stdout("c1", child_gen, "s verified".to_owned());

        // Inspect frames written so far: ONLY the 2 Req frames — zero Deltas yet!
        let before_reply = String::from_utf8(mux.writer.into_inner()).unwrap();
        let frames_before: Vec<Envelope> = before_reply
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        let req_ids: Vec<String> = frames_before
            .iter()
            .filter_map(|f| match f {
                Envelope::Req { id, .. } => Some(id.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(
            req_ids.len(),
            2,
            "both capability requests sent in parallel"
        );
        assert!(
            frames_before
                .iter()
                .all(|f| matches!(f, Envelope::Req { .. })),
            "Delta must NOT be emitted before capability replies arrive"
        );

        // Reset writer to collect frames emitted once Host replies to both capabilities.
        mux.writer = NdjsonWriter::new(Vec::<u8>::new());
        mux.handle_capability_response(&req_ids[0], true, Some(json!({})), None);
        mux.handle_capability_response(&req_ids[1], true, Some(json!({})), None);

        let after_reply = String::from_utf8(mux.writer.into_inner()).unwrap();
        let events: Vec<StreamEvent> = after_reply
            .lines()
            .filter_map(|l| match serde_json::from_str::<Envelope>(l).unwrap() {
                Envelope::Event { event, .. } => Some(event),
                _ => None,
            })
            .collect();

        // Exact causal order: Thought -> Usage -> Delta("Everything i") -> Delta("s verified") -> TurnComplete.
        assert_eq!(
            events.len(),
            5,
            "expected 5 ordered events, got: {events:?}"
        );
        assert!(matches!(events[0], StreamEvent::Thought { .. }));
        assert!(matches!(events[1], StreamEvent::Usage { .. }));
        assert!(matches!(&events[2], StreamEvent::Delta { text, .. } if text == "Everything i"));
        assert!(matches!(&events[3], StreamEvent::Delta { text, .. } if text == "s verified"));
        assert!(matches!(events[4], StreamEvent::TurnComplete(_)));
    }
}
