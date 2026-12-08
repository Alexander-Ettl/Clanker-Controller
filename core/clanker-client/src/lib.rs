//! Pure-Rust IPC client for `clankerd` (Unix domain sockets + Windows named pipes).
//!
//! Designed with zero C dependencies so it stays inside `core/` alongside
//! `clanker-protocol` and `clankerd` while serving standalone clients such as
//! `apps/desktop` (GPUI) and future CLI/IDE hosts.

use std::io::{self, BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command as ProcessCommand, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use clanker_protocol::{
    ActivePidsResult, Command, Envelope, FramingError, Handshake, NdjsonReader, NdjsonWriter,
    RpcError, ShutdownResult, MAX_FRAME_BYTES, PROTOCOL_VERSION,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use thiserror::Error;

pub const AUTH_METHOD: &str = "clankerd/authenticate";
pub const AUTH_SCHEME: &str = "bearer";
pub const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
pub const DEFAULT_IO_TIMEOUT: Duration = Duration::from_secs(15);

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
}

/// Authenticated welcome payload returned by `clankerd/authenticate`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Welcome {
    pub daemon: String,
    pub version: String,
    pub protocol_version: u32,
    pub pid: u32,
    pub core: Handshake,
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
        let mut reader = ClientReader {
            reader: NdjsonReader::with_max_bytes(BufReader::new(read_stream), MAX_FRAME_BYTES),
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
                        .unwrap_or_else(|| RpcError::new("RPC_ERROR", "command failed"))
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
