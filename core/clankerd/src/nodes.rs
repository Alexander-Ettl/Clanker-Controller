//! The other machines this computer can use, and the connections to them.
//!
//! Each machine gets a local endpoint that behaves like the machine's own daemon. A client connects to
//! it as usual; behind it, every connection is an SSH channel to `clankerd link` on that machine. SSH
//! does the authentication, with the user's own keys and known hosts. Nothing here holds a password.

use std::collections::HashMap;
use std::fs;
use std::io::{BufReader, Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use clanker_core::chat_store::write_atomic;
use clanker_core::process::locate;
use clanker_protocol::{Envelope, RpcError};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::auth::{self, AuthOutcome, Token, ERR_UNAUTHENTICATED};
use crate::hub::lock;
use crate::hub_home::HubHome;
use crate::link::{
    self, is_pong, read_raw_line, LinkHello, HELLO_PREFIX, LINK_VERSION, PING_EVERY, PING_LINE,
    SILENCE_LIMIT,
};
use crate::state::now_unix_ms;
use crate::transport::{private_endpoint, Conn, Listener};
use clanker_protocol::PROTOCOL_VERSION;

pub const NODES_FILE_ENV: &str = "CLANKER_NODES_FILE";
/// Tests point this at a stand-in; people can name another SSH program with it.
pub const SSH_ENV: &str = "CLANKER_SSH";
const HELLO_TIMEOUT: Duration = Duration::from_secs(40);
const AUTH_TIMEOUT: Duration = Duration::from_secs(5);
const POOL_IDLE_TTL: Duration = Duration::from_secs(180);
/// If the clock on the wall is further than this, the computer slept.
const SLEPT: Duration = Duration::from_secs(5);
const MAX_POOLED_PER_NODE: usize = 2;
/// Exponential cooldown steps after an unreachable/auth/host-key/missing-binary SSH failure.
const COOLDOWN_STEPS: &[Duration] = &[
    Duration::from_secs(5),
    Duration::from_secs(15),
    Duration::from_secs(30),
    Duration::from_secs(60),
    Duration::from_secs(120),
];
static SEQ: AtomicU64 = AtomicU64::new(1);

pub const ERR_UNKNOWN_NODE: &str = "NODE_UNKNOWN";
pub const ERR_NODE_INVALID: &str = "NODE_INVALID";
pub const ERR_UNREACHABLE: &str = "NODE_UNREACHABLE";
pub const ERR_SSH_AUTH: &str = "NODE_SSH_SIGN_IN";
pub const ERR_HOST_KEY: &str = "NODE_HOST_KEY";
pub const ERR_NOT_INSTALLED: &str = "NODE_NOT_INSTALLED";
pub const ERR_VERSION: &str = "NODE_VERSION";
pub const ERR_LINK: &str = "NODE_LINK";
pub const ERR_SLOW: &str = "NODE_SLOW";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeRecord {
    #[serde(default)]
    pub id: String,
    pub label: String,
    /// `host`, `user@host` or a `Host` entry from `~/.ssh/config`.
    pub host: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_file: Option<String>,
    /// Where `clankerd` is on that machine; `None` uses the place the setup puts it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// `linux-x64`, `win32-x64` and so on, learned during setup.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
    /// The user's skills and instructions go along to that machine (`personal.rs`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub personal: bool,
    #[serde(default)]
    pub created_at: u64,
}

/// This computer's own hub, for chats that work in a provider's cloud with the sign-in that is here.
pub const LOCAL_NODE: &str = "local";

fn invalid(message: &str) -> RpcError {
    RpcError::new(ERR_NODE_INVALID, message)
}

impl NodeRecord {
    fn this_computer() -> Self {
        Self {
            id: LOCAL_NODE.to_owned(),
            label: "This computer".to_owned(),
            host: "this-computer".to_owned(),
            ..Self::default()
        }
    }

    /// The program that joins our channel to the hub of that computer.
    fn link_command(&self) -> std::io::Result<Command> {
        if self.id != LOCAL_NODE {
            let mut cmd = self.ssh();
            cmd.arg(format!("{} link", self.remote_command()));
            return Ok(cmd);
        }
        let mut cmd = Command::new(std::env::current_exe()?);
        // The hub has its own token; the editor's stays with the editor's daemon.
        cmd.arg("link").env_remove("CLANKERD_TOKEN");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        Ok(cmd)
    }

    /// The host and the command end up on a command line, so only harmless characters pass.
    pub fn validate(&self) -> Result<(), RpcError> {
        let label = self.label.trim();
        if label.is_empty() || label.chars().count() > 60 || label.chars().any(char::is_control) {
            return Err(invalid("Give the computer a name of up to 60 characters."));
        }
        let host_ok = !self.host.is_empty()
            && self.host.len() <= 255
            && !self.host.starts_with('-')
            && !self.host.contains("@-")
            && self.host.bytes().all(|b| {
                b.is_ascii_alphanumeric()
                    || matches!(b, b'.' | b'-' | b'_' | b'@' | b':' | b'[' | b']' | b'%')
            });
        if !host_ok {
            return Err(invalid(
                "That is not a valid SSH address. Use a name, user@name or an entry from your SSH config.",
            ));
        }
        if let Some(file) = &self.identity_file {
            if file.trim().is_empty() || file.chars().any(char::is_control) {
                return Err(invalid("That is not a valid key file."));
            }
        }
        if let Some(command) = &self.command {
            let ok = !command.is_empty()
                && command.len() <= 400
                && !command.starts_with('-')
                && command.bytes().all(|b| {
                    b.is_ascii_alphanumeric()
                        || matches!(b, b'.' | b'-' | b'_' | b'/' | b'\\' | b':' | b'~')
                });
            if !ok {
                return Err(invalid(
                    "The path to clankerd may contain letters, digits and . - _ / \\ : ~ only.",
                ));
            }
        }
        Ok(())
    }

    fn is_windows(&self) -> bool {
        self.platform
            .as_deref()
            .is_some_and(|p| p.starts_with("win32"))
    }

    /// SSH starts in the home folder, so the relative path works in every shell.
    pub fn remote_command(&self) -> String {
        self.command.clone().unwrap_or_else(|| {
            if self.is_windows() {
                ".clanker\\bin\\clankerd.exe".to_owned()
            } else {
                ".clanker/bin/clankerd".to_owned()
            }
        })
    }

    /// `ssh` with everything except the remote command.
    pub fn ssh(&self) -> Command {
        let mut cmd = Command::new(std::env::var_os(SSH_ENV).unwrap_or_else(|| "ssh".into()));
        cmd.args([
            "-T",
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=10",
            "-o",
            "ServerAliveInterval=15",
            "-o",
            "ServerAliveCountMax=3",
            // The channel carries only our frames; nothing on this computer is offered to the other one.
            "-o",
            "ForwardAgent=no",
            "-o",
            "ForwardX11=no",
            "-o",
            "ClearAllForwardings=yes",
            "-o",
            "Compression=yes",
        ]);
        if let Some(port) = self.port {
            cmd.arg("-p").arg(port.to_string());
        }
        if let Some(file) = &self.identity_file {
            cmd.arg("-i").arg(expand_home(file));
            cmd.args(["-o", "IdentitiesOnly=yes"]);
        }
        cmd.arg("--").arg(&self.host);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd
    }
}

fn expand_home(path: &str) -> PathBuf {
    match path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        Some(rest) => locate::home().join(rest),
        None => PathBuf::from(path),
    }
}

/// Turns what SSH printed into something a person can act on.
pub fn explain_ssh_failure(stderr: &str, exit: Option<i32>, node: &NodeRecord) -> RpcError {
    let text = stderr.to_ascii_lowercase();
    let host = &node.host;
    let has = |needles: &[&str]| needles.iter().any(|n| text.contains(n));
    if has(&[
        "remote host identification has changed",
        "host key verification failed",
        "no matching host key",
        "host key is known",
    ]) {
        return RpcError::new(
            ERR_HOST_KEY,
            if text.contains("has changed") {
                format!("The identity of {host} is different from last time. Check that it is really your computer before you connect again.")
            } else {
                format!("This computer has never connected to {host}. Run \"ssh {host}\" once in a terminal, check the fingerprint and confirm it.")
            },
        );
    }
    if exit != Some(126)
        && has(&[
            "permission denied",
            "too many authentication failures",
            "no such identity",
        ])
    {
        return RpcError::new(
            ERR_SSH_AUTH,
            format!("{host} did not accept this computer's SSH key. Add the public key there, or choose another key file."),
        );
    }
    if has(&[
        "could not resolve",
        "connection timed out",
        "operation timed out",
        "connection refused",
        "no route to host",
        "network is unreachable",
        "connection reset",
        "connection closed by",
        "kex_exchange_identification",
        "host is down",
    ]) {
        return RpcError::new(
            ERR_UNREACHABLE,
            format!("{host} does not answer. Check that it is on and that this computer is in the same network or VPN."),
        );
    }
    if matches!(exit, Some(126 | 127 | 9009))
        || has(&[
            "no such file",
            "not found",
            "is not recognized",
            "cannot find the path",
            "nicht gefunden",
            "falsch geschrieben",
        ])
    {
        return RpcError::new(
            ERR_NOT_INSTALLED,
            format!("Clanker is not installed on {host} yet."),
        );
    }
    let detail: String = stderr
        .lines()
        .map(str::trim)
        .rfind(|l| !l.is_empty())
        .unwrap_or("no message")
        .chars()
        .take(300)
        .collect();
    RpcError::new(
        ERR_LINK,
        format!("The connection to {host} ended: {detail}"),
    )
}

struct ClearLater<'a>(&'a Mutex<Option<Instant>>);

impl Drop for ClearLater<'_> {
    fn drop(&mut self) {
        *lock(self.0) = None;
    }
}

/// Git may work for minutes on a large project; every other answer takes seconds.
fn time_for(method: &str) -> Duration {
    let long = method.starts_with("clanker/code.") || method == crate::remote::METHOD_HUB_DELETE;
    Duration::from_secs(if long { 20 * 60 } else { 3 * 60 })
}

fn slow() -> RpcError {
    RpcError::new(
        ERR_SLOW,
        "The hub did not answer in time. It may hang; restart it on its computer.",
    )
}

/// Closes a connection when an answer takes too long. Dropping it calls that off.
struct Late {
    passed: Arc<AtomicBool>,
    _done: std::sync::mpsc::Sender<()>,
}

impl Late {
    fn after(limit: Duration, conn: &Conn) -> Self {
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let passed = Arc::new(AtomicBool::new(false));
        if let Ok(conn) = conn.try_clone() {
            let passed = Arc::clone(&passed);
            thread::spawn(move || {
                if rx.recv_timeout(limit) == Err(std::sync::mpsc::RecvTimeoutError::Timeout) {
                    passed.store(true, Ordering::SeqCst);
                    conn.shutdown();
                }
            });
        }
        Self { passed, _done: tx }
    }

    fn passed(&self) -> bool {
        self.passed.load(Ordering::SeqCst)
    }
}

enum LinkTransport {
    Child {
        child: Arc<Mutex<Child>>,
        stdin: Arc<Mutex<ChildStdin>>,
        reader: Option<BufReader<ChildStdout>>,
        last_seen: Arc<Mutex<Instant>>,
        in_pool: Arc<AtomicBool>,
        closed: Arc<AtomicBool>,
        /// Until when the call that is waiting now may take.
        answer_by: Arc<Mutex<Option<Instant>>>,
        too_slow: Arc<AtomicBool>,
    },
    /// Direct socket/pipe connection to this computer's own hub (avoids spawning `clankerd link`).
    Direct {
        reader: Option<BufReader<Conn>>,
        writer: Conn,
    },
}

/// One channel to a machine's hub (SSH for remote computers, direct socket for this computer).
pub struct NodeLink {
    transport: LinkTransport,
    pub welcome: Value,
}

impl NodeLink {
    pub fn open(node: &NodeRecord) -> Result<Self, RpcError> {
        node.validate()?;
        if node.id == LOCAL_NODE {
            let (reader, writer, mut welcome) = link::connect_or_start(&HubHome::default_dir())
                .map_err(|e| {
                    RpcError::new(
                        ERR_LINK,
                        format!("Clanker on {} could not start: {e}", node.host),
                    )
                })?;
            if let Some(map) = welcome.as_object_mut() {
                map.insert("linkVersion".into(), json!(LINK_VERSION));
                map.entry("protocolVersion")
                    .or_insert(json!(PROTOCOL_VERSION));
            }
            return Ok(Self {
                transport: LinkTransport::Direct {
                    reader: Some(reader),
                    writer,
                },
                welcome,
            });
        }
        let mut cmd = node
            .link_command()
            .map_err(|e| RpcError::new(ERR_LINK, e.to_string()))?;
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| {
            RpcError::new(
                ERR_LINK,
                if e.kind() == std::io::ErrorKind::NotFound {
                    "SSH is not installed on this computer.".to_owned()
                } else {
                    format!("SSH could not start: {e}")
                },
            )
        })?;
        let (Some(stdin), Some(stdout), Some(mut stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            return Err(RpcError::new(ERR_LINK, "SSH has no input or output"));
        };
        let errors = Arc::new(Mutex::new(String::new()));
        let stderr_thread = {
            let errors = Arc::clone(&errors);
            thread::spawn(move || {
                let mut buf = [0u8; 4096];
                while let Ok(n) = stderr.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    let mut sink = lock(&errors);
                    if sink.len() < 16 * 1024 {
                        sink.push_str(&String::from_utf8_lossy(&buf[..n]));
                    }
                }
            })
        };
        let child = Arc::new(Mutex::new(child));
        // A login script may print something first, so skip ahead to our own line.
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut skipped = 0usize;
            let hello = loop {
                match read_raw_line(&mut reader) {
                    Ok(Some(line)) => {
                        let text = String::from_utf8_lossy(&line).into_owned();
                        if let Some(at) = text.find(HELLO_PREFIX) {
                            break serde_json::from_str::<LinkHello>(text[at..].trim()).ok();
                        }
                        skipped += line.len();
                        if skipped > 256 * 1024 {
                            break None;
                        }
                    }
                    _ => break None,
                }
            };
            let _ = tx.send((hello, reader));
        });
        let kill = |child: &Arc<Mutex<Child>>| {
            let mut child = lock(child);
            let _ = child.kill();
            child.wait().ok().and_then(|s| s.code())
        };
        let (hello, reader) = match rx.recv_timeout(HELLO_TIMEOUT) {
            Ok(pair) => pair,
            Err(_) => {
                kill(&child);
                return Err(RpcError::new(
                    ERR_UNREACHABLE,
                    format!("{} took too long to answer.", node.host),
                ));
            }
        };
        let Some(hello) = hello else {
            // Give SSH a moment to end by itself: its exit code says what went wrong.
            let deadline = Instant::now() + Duration::from_secs(2);
            let mut code = None;
            while Instant::now() < deadline {
                if let Ok(Some(status)) = lock(&child).try_wait() {
                    code = status.code();
                    break;
                }
                thread::sleep(Duration::from_millis(10));
            }
            let code = code.or_else(|| kill(&child));
            let _ = stderr_thread.join();
            return Err(explain_ssh_failure(&lock(&errors), code, node));
        };
        if !hello.ok {
            kill(&child);
            return Err(RpcError::new(
                ERR_LINK,
                format!(
                    "Clanker on {} could not start: {}",
                    node.host,
                    hello.error.unwrap_or_default()
                ),
            ));
        }
        if hello.clanker_link != LINK_VERSION {
            kill(&child);
            return Err(RpcError::new(
                ERR_VERSION,
                format!(
                    "Clanker on {} has a different version. Update both computers.",
                    node.host
                ),
            ));
        }
        let link = Self {
            transport: LinkTransport::Child {
                child,
                stdin: Arc::new(Mutex::new(stdin)),
                reader: Some(reader),
                last_seen: Arc::new(Mutex::new(Instant::now())),
                in_pool: Arc::new(AtomicBool::new(false)),
                closed: Arc::new(AtomicBool::new(false)),
                answer_by: Arc::default(),
                too_slow: Arc::default(),
            },
            welcome: hello.welcome.unwrap_or_else(|| json!({})),
        };
        link.start_heartbeat();
        Ok(link)
    }

    fn set_pooled(&self, pooled: bool) {
        if let LinkTransport::Child {
            in_pool, last_seen, ..
        } = &self.transport
        {
            in_pool.store(pooled, Ordering::SeqCst);
            if !pooled {
                *lock(last_seen) = Instant::now();
            }
        }
    }

    fn is_alive(&self) -> bool {
        match &self.transport {
            LinkTransport::Child { child, closed, .. } => {
                !closed.load(Ordering::SeqCst) && matches!(lock(child).try_wait(), Ok(None))
            }
            LinkTransport::Direct { .. } => true,
        }
    }

    fn start_heartbeat(&self) {
        let LinkTransport::Child {
            child,
            stdin,
            last_seen,
            in_pool,
            closed,
            answer_by,
            too_slow,
            ..
        } = &self.transport
        else {
            return;
        };
        let (answer_by, too_slow) = (Arc::clone(answer_by), Arc::clone(too_slow));
        let (child, stdin) = (Arc::clone(child), Arc::clone(stdin));
        let (last_seen, in_pool, closed) = (
            Arc::clone(last_seen),
            Arc::clone(in_pool),
            Arc::clone(closed),
        );
        thread::spawn(move || {
            let mut next_ping = Instant::now() + PING_EVERY;
            while !closed.load(Ordering::SeqCst) {
                thread::sleep(Duration::from_millis(250));
                if !in_pool.load(Ordering::SeqCst) && lock(&last_seen).elapsed() > SILENCE_LIMIT {
                    // Kill first: a writer blocked on a dead connection holds the input lock.
                    let _ = lock(&child).kill();
                    break;
                }
                // The other computer answers the heartbeat even when its hub hangs.
                if lock(&answer_by).is_some_and(|by| Instant::now() > by) {
                    too_slow.store(true, Ordering::SeqCst);
                    let _ = lock(&child).kill();
                    break;
                }
                if Instant::now() >= next_ping {
                    next_ping = Instant::now() + PING_EVERY;
                    if let Ok(mut input) = stdin.try_lock() {
                        if input
                            .write_all(PING_LINE)
                            .and_then(|()| input.flush())
                            .is_err()
                        {
                            closed.store(true, Ordering::SeqCst);
                            let _ = lock(&child).kill();
                            break;
                        }
                    }
                }
            }
        });
    }

    fn send(stdin: &Mutex<ChildStdin>, line: &[u8]) -> std::io::Result<()> {
        let mut input = lock(stdin);
        input.write_all(line)?;
        input.flush()
    }

    /// The next frame from the hub, without the heartbeat answers.
    fn next_line(
        reader: &mut BufReader<ChildStdout>,
        last_seen: &Mutex<Instant>,
    ) -> Option<Vec<u8>> {
        loop {
            let line = read_raw_line(reader).ok().flatten()?;
            *lock(last_seen) = Instant::now();
            if !is_pong(&line) {
                return Some(line);
            }
        }
    }

    /// Calls one RPC and waits for its answer. Events in between are not for us.
    pub fn call(&mut self, method: &str, params: Value) -> Result<Value, RpcError> {
        let id = format!("node-{}", SEQ.fetch_add(1, Ordering::Relaxed));
        let mut bytes = serde_json::to_vec(&Envelope::req(id.clone(), None, None, method, params))
            .map_err(|e| RpcError::new(ERR_LINK, e.to_string()))?;
        bytes.push(b'\n');
        let lost = || RpcError::new(ERR_UNREACHABLE, "The connection was lost.");
        match &mut self.transport {
            LinkTransport::Child {
                stdin,
                reader,
                last_seen,
                answer_by,
                too_slow,
                ..
            } => {
                let lost = || {
                    if too_slow.load(Ordering::SeqCst) {
                        slow()
                    } else {
                        lost()
                    }
                };
                *lock(answer_by) = Some(Instant::now() + time_for(method));
                let _clear = ClearLater(answer_by);
                Self::send(stdin, &bytes).map_err(|_| lost())?;
                let reader = reader.as_mut().ok_or_else(lost)?;
                loop {
                    let line = Self::next_line(reader, last_seen).ok_or_else(lost)?;
                    if let Ok(Envelope::Res {
                        id: got,
                        ok,
                        result,
                        error,
                        ..
                    }) = serde_json::from_slice::<Envelope>(&line)
                    {
                        if got == id {
                            return if ok {
                                Ok(result.unwrap_or(Value::Null))
                            } else {
                                Err(error
                                    .unwrap_or_else(|| RpcError::new(ERR_LINK, "unknown error")))
                            };
                        }
                    }
                }
            }
            LinkTransport::Direct { reader, writer } => {
                let late = Late::after(time_for(method), writer);
                let lost = || if late.passed() { slow() } else { lost() };
                writer
                    .write_all(&bytes)
                    .and_then(|()| writer.flush())
                    .map_err(|_| lost())?;
                let reader = reader.as_mut().ok_or_else(lost)?;
                loop {
                    let line = read_raw_line(reader).ok().flatten().ok_or_else(lost)?;
                    if let Ok(Envelope::Res {
                        id: got,
                        ok,
                        result,
                        error,
                        ..
                    }) = serde_json::from_slice::<Envelope>(&line)
                    {
                        if got == id {
                            return if ok {
                                Ok(result.unwrap_or(Value::Null))
                            } else {
                                Err(error
                                    .unwrap_or_else(|| RpcError::new(ERR_LINK, "unknown error")))
                            };
                        }
                    }
                }
            }
        }
    }

    /// Passes frames between a local client and the hub until either side ends.
    fn pump(mut self, client: Conn, mut client_reader: BufReader<Conn>) {
        match &mut self.transport {
            LinkTransport::Child {
                child,
                stdin,
                reader,
                last_seen,
                ..
            } => {
                let Some(mut reader) = reader.take() else {
                    return;
                };
                let to_hub = {
                    let stdin = Arc::clone(stdin);
                    let child = Arc::clone(child);
                    thread::spawn(move || {
                        while let Ok(Some(line)) = read_raw_line(&mut client_reader) {
                            if Self::send(&stdin, &line).is_err() {
                                break;
                            }
                        }
                        let _ = lock(&child).kill();
                    })
                };
                if let Ok(mut out) = client.try_clone() {
                    while let Some(line) = Self::next_line(&mut reader, last_seen) {
                        if out.write_all(&line).and_then(|()| out.flush()).is_err() {
                            break;
                        }
                    }
                }
                client.shutdown();
                drop(self);
                let _ = to_hub.join();
            }
            LinkTransport::Direct { reader, writer } => {
                let Some(mut reader) = reader.take() else {
                    return;
                };
                let Ok(mut hub_writer) = writer.try_clone() else {
                    client.shutdown();
                    return;
                };
                let to_hub = thread::spawn(move || {
                    while let Ok(Some(line)) = read_raw_line(&mut client_reader) {
                        if hub_writer
                            .write_all(&line)
                            .and_then(|()| hub_writer.flush())
                            .is_err()
                        {
                            break;
                        }
                    }
                    hub_writer.shutdown();
                });
                if let Ok(mut out) = client.try_clone() {
                    while let Ok(Some(line)) = read_raw_line(&mut reader) {
                        if out.write_all(&line).and_then(|()| out.flush()).is_err() {
                            break;
                        }
                    }
                }
                client.shutdown();
                drop(self);
                let _ = to_hub.join();
            }
        }
    }
}

impl Drop for NodeLink {
    fn drop(&mut self) {
        match &mut self.transport {
            LinkTransport::Child { child, closed, .. } => {
                closed.store(true, Ordering::SeqCst);
                let mut child = lock(child);
                let _ = child.kill();
                let _ = child.wait();
            }
            LinkTransport::Direct { writer, .. } => {
                writer.shutdown();
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeEndpoint {
    pub node_id: String,
    pub endpoint: String,
    pub token: String,
}

struct OpenEndpoint {
    node: NodeRecord,
    info: NodeEndpoint,
    stop: Arc<AtomicBool>,
}

impl Drop for OpenEndpoint {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

struct PooledEntry {
    node: NodeRecord,
    link: NodeLink,
    idle_since: Instant,
    /// The same moment by the clock on the wall, which goes on while the computer sleeps.
    rests_since: SystemTime,
}

impl PooledEntry {
    /// After a sleep the other side has often given the connection up, and nobody here was told.
    fn is_fresh(&self) -> bool {
        let idle = self.idle_since.elapsed();
        let rested = self.rests_since.elapsed().unwrap_or(idle);
        idle < POOL_IDLE_TTL && rested < idle + SLEPT && self.link.is_alive()
    }
}

fn is_circuit_error(code: &str) -> bool {
    matches!(
        code,
        ERR_UNREACHABLE | ERR_HOST_KEY | ERR_SSH_AUTH | ERR_NOT_INSTALLED
    )
}

#[derive(Debug, Clone)]
struct UnreachableEntry {
    error: RpcError,
    fails: u32,
    until: Instant,
}

struct InflightState {
    done: bool,
    outcome: Option<Result<(), RpcError>>,
}

struct InflightSlot {
    state: Mutex<InflightState>,
    cvar: Condvar,
}

impl InflightSlot {
    fn new() -> Self {
        Self {
            state: Mutex::new(InflightState {
                done: false,
                outcome: None,
            }),
            cvar: Condvar::new(),
        }
    }

    fn finish(&self, outcome: Result<(), RpcError>) {
        let mut guard = lock(&self.state);
        guard.outcome = Some(outcome);
        guard.done = true;
        self.cvar.notify_all();
    }

    fn wait(&self) -> Result<(), RpcError> {
        let mut guard = lock(&self.state);
        while !guard.done {
            guard = self.cvar.wait(guard).unwrap_or_else(|p| p.into_inner());
        }
        guard
            .outcome
            .clone()
            .unwrap_or_else(|| Err(RpcError::new(ERR_LINK, "connect attempt aborted")))
    }
}

#[derive(Default)]
struct GateState {
    unreachable: HashMap<String, UnreachableEntry>,
    inflight: HashMap<String, Arc<InflightSlot>>,
}

/// Per-node circuit breaker and single-flight connect deduplication so an offline hub never
/// causes an SSH process-spawn storm across concurrent sync subsystems.
struct ConnectGate {
    state: Mutex<GateState>,
    cooldown_steps: Vec<Duration>,
}

impl ConnectGate {
    fn new(cooldown_steps: Vec<Duration>) -> Self {
        Self {
            state: Mutex::new(GateState::default()),
            cooldown_steps,
        }
    }

    fn clear(&self, id: &str) {
        lock(&self.state).unreachable.remove(id);
    }

    fn clear_all(&self) {
        lock(&self.state).unreachable.clear();
    }

    fn cooldown_for(&self, fails: u32) -> Duration {
        if self.cooldown_steps.is_empty() {
            return Duration::ZERO;
        }
        let idx = (fails.saturating_sub(1) as usize).min(self.cooldown_steps.len() - 1);
        self.cooldown_steps[idx]
    }

    fn open_link(
        &self,
        node: &NodeRecord,
        mut take_pooled: impl FnMut() -> Option<NodeLink>,
    ) -> Result<NodeLink, RpcError> {
        if node.id == LOCAL_NODE {
            return NodeLink::open(node);
        }
        loop {
            enum Action {
                Connect(Arc<InflightSlot>),
                Wait(Arc<InflightSlot>),
            }
            let action = {
                let mut state = lock(&self.state);
                if let Some(entry) = state.unreachable.get(&node.id) {
                    if Instant::now() < entry.until {
                        return Err(entry.error.clone());
                    }
                }
                if let Some(existing) = state.inflight.get(&node.id) {
                    Action::Wait(Arc::clone(existing))
                } else {
                    let slot = Arc::new(InflightSlot::new());
                    state.inflight.insert(node.id.clone(), Arc::clone(&slot));
                    Action::Connect(slot)
                }
            };

            match action {
                Action::Wait(slot) => {
                    // If the in-flight connect failed, fail fast with its exact cached error without spawning SSH.
                    slot.wait()?;
                    // The leader succeeded: try reusing a freshly pooled link first; otherwise loop to connect.
                    if let Some(link) = take_pooled() {
                        return Ok(link);
                    }
                }
                Action::Connect(slot) => {
                    struct Cleanup<'a> {
                        gate: &'a ConnectGate,
                        id: String,
                        slot: Arc<InflightSlot>,
                        finished: bool,
                    }
                    impl Drop for Cleanup<'_> {
                        fn drop(&mut self) {
                            if !self.finished {
                                lock(&self.gate.state).inflight.remove(&self.id);
                                self.slot
                                    .finish(Err(RpcError::new(ERR_LINK, "connect interrupted")));
                            }
                        }
                    }
                    let mut cleanup = Cleanup {
                        gate: self,
                        id: node.id.clone(),
                        slot: Arc::clone(&slot),
                        finished: false,
                    };

                    let res = NodeLink::open(node);
                    let outcome = match &res {
                        Ok(_) => {
                            let mut state = lock(&self.state);
                            state.inflight.remove(&node.id);
                            state.unreachable.remove(&node.id);
                            Ok(())
                        }
                        Err(err) => {
                            let mut state = lock(&self.state);
                            state.inflight.remove(&node.id);
                            if is_circuit_error(&err.code) {
                                let prev_fails = state
                                    .unreachable
                                    .get(&node.id)
                                    .map_or(0, |entry| entry.fails);
                                let fails = prev_fails.saturating_add(1);
                                let delay = self.cooldown_for(fails);
                                state.unreachable.insert(
                                    node.id.clone(),
                                    UnreachableEntry {
                                        error: err.clone(),
                                        fails,
                                        until: Instant::now() + delay,
                                    },
                                );
                            }
                            Err(err.clone())
                        }
                    };
                    cleanup.finished = true;
                    slot.finish(outcome);
                    return res;
                }
            }
        }
    }
}

pub struct NodeBroker {
    file: PathBuf,
    write: Mutex<()>,
    open: Mutex<HashMap<String, OpenEndpoint>>,
    pool: Mutex<HashMap<String, Vec<PooledEntry>>>,
    pool_gen: AtomicU64,
    connections: Arc<AtomicUsize>,
    gate: Arc<ConnectGate>,
}

impl Default for NodeBroker {
    fn default() -> Self {
        Self::new(
            std::env::var_os(NODES_FILE_ENV)
                .filter(|v| !v.is_empty())
                .map_or_else(
                    || locate::home().join(".clanker").join("nodes.json"),
                    PathBuf::from,
                ),
        )
    }
}

#[derive(Default, Serialize, Deserialize)]
struct NodesFile {
    #[serde(default)]
    nodes: Vec<NodeRecord>,
}

impl NodeBroker {
    pub fn new(file: PathBuf) -> Self {
        Self::with_cooldown_steps(file, COOLDOWN_STEPS.to_vec())
    }

    fn with_cooldown_steps(file: PathBuf, cooldown_steps: Vec<Duration>) -> Self {
        Self {
            file,
            write: Mutex::new(()),
            open: Mutex::new(HashMap::new()),
            pool: Mutex::new(HashMap::new()),
            pool_gen: AtomicU64::new(0),
            connections: Arc::new(AtomicUsize::new(0)),
            gate: Arc::new(ConnectGate::new(cooldown_steps)),
        }
    }

    pub fn list(&self) -> Result<Vec<NodeRecord>, RpcError> {
        match fs::read(&self.file) {
            Ok(raw) => serde_json::from_slice::<NodesFile>(&raw)
                .map(|f| f.nodes)
                .map_err(|e| {
                    RpcError::new(
                        ERR_NODE_INVALID,
                        format!("{} is damaged: {e}", self.file.display()),
                    )
                }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(RpcError::new(ERR_NODE_INVALID, e.to_string())),
        }
    }

    pub fn get(&self, id: &str) -> Result<NodeRecord, RpcError> {
        if id == LOCAL_NODE {
            return Ok(NodeRecord::this_computer());
        }
        self.list()?
            .into_iter()
            .find(|n| n.id == id)
            .ok_or_else(|| {
                RpcError::new(ERR_UNKNOWN_NODE, "This computer is no longer in the list.")
            })
    }

    fn store(&self, nodes: Vec<NodeRecord>) -> Result<(), RpcError> {
        let bytes = serde_json::to_vec_pretty(&NodesFile { nodes })
            .map_err(|e| RpcError::new(ERR_NODE_INVALID, e.to_string()))?;
        write_atomic(&self.file, &bytes)
            .map_err(|e| RpcError::new(ERR_NODE_INVALID, format!("cannot save the list: {e}")))
    }

    /// Adds a machine, or changes the one with the same id.
    pub fn save(&self, mut node: NodeRecord) -> Result<NodeRecord, RpcError> {
        node.label = node.label.trim().to_owned();
        node.host = node.host.trim().to_owned();
        node.validate()?;
        if node.id == LOCAL_NODE {
            return Err(invalid("This computer needs no entry in the list."));
        }
        let _guard = lock(&self.write);
        let mut nodes = self.list()?;
        if node.id.is_empty() {
            let random =
                Token::generate().map_err(|e| RpcError::new(ERR_NODE_INVALID, e.to_string()))?;
            node.id = format!("node-{}", &random.expose()[..12]);
        }
        if node.created_at == 0 {
            node.created_at = nodes
                .iter()
                .find(|n| n.id == node.id)
                .map_or_else(now_unix_ms, |n| n.created_at);
        }
        node.personal = nodes.iter().any(|n| n.id == node.id && n.personal);
        match nodes.iter_mut().find(|n| n.id == node.id) {
            Some(slot) => *slot = node.clone(),
            None => nodes.push(node.clone()),
        }
        self.store(nodes)?;
        let mut open = lock(&self.open);
        if open.get(&node.id).is_some_and(|o| o.node != node) {
            open.remove(&node.id);
        }
        drop(open);
        self.drop_pooled(&node.id);
        Ok(node)
    }

    /// Not part of `save`: the connections to that machine stay as they are.
    pub fn set_personal(&self, id: &str, on: bool) -> Result<(), RpcError> {
        let _guard = lock(&self.write);
        let mut nodes = self.list()?;
        if let Some(node) = nodes.iter_mut().find(|n| n.id == id && n.personal != on) {
            node.personal = on;
            self.store(nodes)?;
        }
        if let Some(open) = lock(&self.open).get_mut(id) {
            open.node.personal = on;
        }
        Ok(())
    }

    pub fn remove(&self, id: &str) -> Result<bool, RpcError> {
        let _guard = lock(&self.write);
        let mut nodes = self.list()?;
        let before = nodes.len();
        nodes.retain(|n| n.id != id);
        let removed = nodes.len() != before;
        if removed {
            self.store(nodes)?;
        }
        lock(&self.open).remove(id);
        self.drop_pooled(id);
        Ok(removed)
    }

    /// The local endpoint for a machine. Does not connect yet; the first client does.
    pub fn open(&self, id: &str) -> Result<NodeEndpoint, RpcError> {
        let node = self.get(id)?;
        node.validate()?;
        let mut open = lock(&self.open);
        if let Some(existing) = open.get(id).filter(|o| o.node == node) {
            return Ok(existing.info.clone());
        }
        open.remove(id);
        let fail = |e: std::io::Error| RpcError::new(ERR_LINK, e.to_string());
        let token = Token::generate().map_err(fail)?;
        let name = format!(
            "clanker-node-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        );
        let listener = Listener::bind(&private_endpoint(&name).map_err(fail)?).map_err(fail)?;
        let info = NodeEndpoint {
            node_id: id.to_owned(),
            endpoint: listener.endpoint().to_owned(),
            token: token.expose().to_owned(),
        };
        let stop = Arc::new(AtomicBool::new(false));
        {
            let (stop, node) = (Arc::clone(&stop), node.clone());
            let connections = Arc::clone(&self.connections);
            let gate = Arc::clone(&self.gate);
            thread::Builder::new()
                .name("clankerd-node".into())
                .spawn(move || {
                    while let Ok(Some(conn)) = listener.accept(&stop) {
                        let (node, token) = (node.clone(), token.clone());
                        let connections = Arc::clone(&connections);
                        let gate = Arc::clone(&gate);
                        let _ = thread::Builder::new()
                            .name("clankerd-node-conn".into())
                            .spawn(move || {
                                connections.fetch_add(1, Ordering::SeqCst);
                                serve(conn, &node, &token, &gate);
                                connections.fetch_sub(1, Ordering::SeqCst);
                            });
                    }
                })
                .map_err(fail)?;
        }
        open.insert(
            id.to_owned(),
            OpenEndpoint {
                node,
                info: info.clone(),
                stop,
            },
        );
        Ok(info)
    }

    pub fn connect(&self, id: &str) -> Result<NodeLink, RpcError> {
        let node = self.get(id)?;
        self.gate.open_link(&node, || None)
    }

    pub fn clear_unreachable(&self, id: &str) {
        self.gate.clear(id);
    }

    pub fn drop_pooled(&self, id: &str) {
        self.pool_gen.fetch_add(1, Ordering::SeqCst);
        lock(&self.pool).remove(id);
        self.gate.clear(id);
    }

    fn take_pooled(&self, id: &str, node: &NodeRecord) -> Option<NodeLink> {
        let mut pool = lock(&self.pool);
        // Sweep expired entries across all nodes opportunistically.
        for entries in pool.values_mut() {
            entries.retain(PooledEntry::is_fresh);
        }
        pool.get_mut(id).and_then(|entries| {
            let pos = entries.iter().rposition(|e| &e.node == node)?;
            let link = entries.remove(pos).link;
            link.set_pooled(false);
            Some(link)
        })
    }

    /// Borrows a warm connection to `id` (or opens a new one), returning it to the pool when healthy.
    /// If a pooled connection died while idle, transparently reconnects once and retries `f`.
    /// Respects the per-node unreachable circuit breaker and single-flight connect deduplication.
    pub fn with_link<T>(
        &self,
        id: &str,
        mut f: impl FnMut(&mut NodeLink) -> Result<T, RpcError>,
    ) -> Result<T, RpcError> {
        let gen = self.pool_gen.load(Ordering::SeqCst);
        let node = self.get(id)?;
        let pooled = self.take_pooled(id, &node);
        let is_transport_err = |e: &RpcError| e.code == ERR_UNREACHABLE || e.code == ERR_LINK;
        let (link, result) = if let Some(mut link) = pooled {
            match f(&mut link) {
                Err(ref e) if is_transport_err(e) => {
                    drop(link);
                    let mut fresh = self.gate.open_link(&node, || self.take_pooled(id, &node))?;
                    let res = f(&mut fresh);
                    (fresh, res)
                }
                res => (link, res),
            }
        } else {
            let mut fresh = self.gate.open_link(&node, || self.take_pooled(id, &node))?;
            let res = f(&mut fresh);
            (fresh, res)
        };
        let keep = match &result {
            Ok(_) => true,
            // Its connection was closed when the time was up.
            Err(e) => !is_transport_err(e) && e.code != ERR_SLOW,
        };
        if keep && link.is_alive() && self.pool_gen.load(Ordering::SeqCst) == gen {
            link.set_pooled(true);
            let mut pool = lock(&self.pool);
            if self.pool_gen.load(Ordering::SeqCst) == gen {
                let entries = pool.entry(id.to_owned()).or_default();
                if entries.len() < MAX_POOLED_PER_NODE {
                    entries.push(PooledEntry {
                        node,
                        link,
                        idle_since: Instant::now(),
                        rests_since: SystemTime::now(),
                    });
                }
            }
        }
        result
    }

    /// Clients that use another machine through this computer right now.
    pub fn connections(&self) -> usize {
        self.connections.load(Ordering::SeqCst)
    }

    pub fn close_all(&self) {
        self.pool_gen.fetch_add(1, Ordering::SeqCst);
        lock(&self.open).clear();
        lock(&self.pool).clear();
        self.gate.clear_all();
    }
}

fn reply(conn: &mut Conn, env: &Envelope) -> bool {
    let mut bytes = serde_json::to_vec(env).unwrap_or_default();
    bytes.push(b'\n');
    conn.write_all(&bytes).and_then(|()| conn.flush()).is_ok()
}

fn serve(mut conn: Conn, node: &NodeRecord, token: &Token, gate: &ConnectGate) {
    let Ok(read_half) = conn.try_clone() else {
        return;
    };
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut reader = BufReader::new(read_half);
        let line = read_raw_line(&mut reader).ok().flatten();
        let _ = tx.send((line, reader));
    });
    let (line, reader) = match rx.recv_timeout(AUTH_TIMEOUT) {
        Ok((Some(line), reader)) => (line, reader),
        Ok((None, _)) | Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => {
            conn.shutdown();
            return;
        }
    };
    let id = match auth::authenticate(String::from_utf8_lossy(&line).trim(), token) {
        AuthOutcome::Accepted { id } => id,
        AuthOutcome::Rejected { id, reason } => {
            reply(
                &mut conn,
                &Envelope::err_res(id, RpcError::new(ERR_UNAUTHENTICATED, reason)),
            );
            conn.shutdown();
            return;
        }
    };
    match gate.open_link(node, || None) {
        Ok(link) => {
            let mut welcome = link.welcome.clone();
            if let Some(map) = welcome.as_object_mut() {
                map.insert("node".into(), json!({ "id": node.id, "label": node.label }));
            }
            if reply(&mut conn, &Envelope::ok_res(id, welcome)) {
                link.pump(conn, reader);
            }
        }
        Err(error) => {
            reply(&mut conn, &Envelope::err_res(id, error));
            conn.shutdown();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(host: &str) -> NodeRecord {
        NodeRecord {
            label: "Home".into(),
            host: host.into(),
            ..NodeRecord::default()
        }
    }

    #[test]
    fn addresses_and_commands_cannot_smuggle_options_or_shell_code() {
        for good in ["hub", "me@hub.local", "10.0.0.2", "me@[fe80::1%eth0]"] {
            assert!(node(good).validate().is_ok(), "{good}");
        }
        for bad in [
            "",
            "-oProxyCommand=x",
            "a b",
            "a;rm",
            "$(x)",
            "me@-oX",
            "a\nb",
            "a`b`",
        ] {
            assert!(node(bad).validate().is_err(), "{bad}");
        }
        for bad in [
            "a; b", "x && y", "$(id)", "-x", "a b", "a'b", "a|b", "%TEMP%",
        ] {
            let n = NodeRecord {
                command: Some(bad.into()),
                ..node("hub")
            };
            assert!(n.validate().is_err(), "{bad}");
        }
    }

    #[test]
    fn ssh_never_asks_and_forwards_nothing() {
        let args: Vec<String> = NodeRecord {
            port: Some(2230),
            ..node("hub")
        }
        .ssh()
        .get_args()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
        for wanted in [
            "BatchMode=yes",
            "ForwardAgent=no",
            "ClearAllForwardings=yes",
            "2230",
        ] {
            assert!(args.iter().any(|a| a == wanted), "{wanted}");
        }
        assert!(!args.iter().any(|a| a.contains("StrictHostKeyChecking")));
        assert_eq!(&args[args.len() - 2..], ["--", "hub"]);
    }

    #[test]
    fn ssh_failures_say_what_to_do() {
        let n = node("hub");
        for (text, exit, code) in [
            (
                "ssh: connect to host hub port 22: Connection refused",
                255,
                ERR_UNREACHABLE,
            ),
            ("me@hub: Permission denied (publickey).", 255, ERR_SSH_AUTH),
            ("Host key verification failed.", 255, ERR_HOST_KEY),
            (
                "bash: line 1: .clanker/bin/clankerd: No such file or directory",
                127,
                ERR_NOT_INSTALLED,
            ),
            (
                "Der Befehl \".clanker\" ist entweder falsch geschrieben oder",
                1,
                ERR_NOT_INSTALLED,
            ),
            ("something else", 1, ERR_LINK),
        ] {
            assert_eq!(
                explain_ssh_failure(text, Some(exit), &n).code,
                code,
                "{text}"
            );
        }
    }

    #[test]
    fn the_list_survives_and_ids_stay() {
        let file = std::env::temp_dir().join(format!("clanker-nodes-{}.json", std::process::id()));
        let _ = fs::remove_file(&file);
        let broker = NodeBroker::new(file.clone());
        assert!(broker.list().unwrap().is_empty());
        let saved = broker.save(node("hub")).unwrap();
        assert!(saved.id.starts_with("node-") && saved.created_at > 0);
        let renamed = broker
            .save(NodeRecord {
                label: " Server ".into(),
                created_at: 0,
                ..saved.clone()
            })
            .unwrap();
        assert_eq!(
            (renamed.label.as_str(), renamed.created_at),
            ("Server", saved.created_at)
        );
        assert_eq!(NodeBroker::new(file.clone()).list().unwrap().len(), 1);
        assert!(broker.remove(&saved.id).unwrap() && !broker.remove(&saved.id).unwrap());
        assert_eq!(broker.open("node-x").unwrap_err().code, ERR_UNKNOWN_NODE);
        let _ = fs::remove_file(file);
    }

    #[test]
    fn broker_circuit_breaker_and_single_flight_prevent_ssh_spawn_storm() {
        let dir = std::env::temp_dir().join(format!(
            "clanker-nodes-cb-{}-{}",
            std::process::id(),
            now_unix_ms()
        ));
        fs::create_dir_all(&dir).unwrap();
        let counter_file = dir.join("spawns.log");

        // Cross-platform fake SSH executable that logs 1 line per invocation, sleeps briefly, and fails unreachable.
        #[cfg(windows)]
        let fake_ssh = {
            let script = dir.join("fake-ssh.cmd");
            let body = format!(
                "@echo off\r\necho x>>\"{}\"\r\nping -n 1 -w 120 127.0.0.1 >nul 2>&1\r\necho ssh: connect to host hub port 22: Connection refused 1>&2\r\nexit /b 255\r\n",
                counter_file.display()
            );
            fs::write(&script, body).unwrap();
            script
        };
        #[cfg(not(windows))]
        let fake_ssh = {
            use std::os::unix::fs::PermissionsExt;
            let script = dir.join("fake-ssh.sh");
            let body = format!(
                "#!/bin/sh\necho x >> \"{}\"\nsleep 0.12\necho 'ssh: connect to host hub port 22: Connection refused' >&2\nexit 255\n",
                counter_file.display()
            );
            fs::write(&script, body).unwrap();
            fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
            script
        };

        struct EnvRestore(Option<std::ffi::OsString>);
        impl Drop for EnvRestore {
            fn drop(&mut self) {
                match &self.0 {
                    Some(val) => std::env::set_var(SSH_ENV, val),
                    None => std::env::remove_var(SSH_ENV),
                }
            }
        }
        let _restore = EnvRestore(std::env::var_os(SSH_ENV));
        std::env::set_var(SSH_ENV, &fake_ssh);

        let spawn_count = || -> usize {
            fs::read_to_string(&counter_file)
                .map(|s| s.lines().count())
                .unwrap_or(0)
        };

        let broker = Arc::new(NodeBroker::with_cooldown_steps(
            dir.join("nodes.json"),
            vec![Duration::from_secs(60)],
        ));
        let saved = broker.save(node("hub")).unwrap();

        // 1. Single-flight: 4 concurrent callers share ONE SSH spawn when the hub is offline.
        let mut handles = Vec::new();
        for _ in 0..4 {
            let b = Arc::clone(&broker);
            let id = saved.id.clone();
            handles.push(thread::spawn(move || b.with_link(&id, |_| Ok(()))));
        }
        for h in handles {
            let err = h.join().unwrap().unwrap_err();
            assert_eq!(err.code, ERR_UNREACHABLE);
        }
        assert_eq!(
            spawn_count(),
            1,
            "4 concurrent callers must coalesce into 1 SSH spawn"
        );

        // 2. Cooldown fail-fast: repeated calls during cooldown spawn ZERO SSH processes.
        for _ in 0..5 {
            let err = broker.with_link(&saved.id, |_| Ok(())).unwrap_err();
            assert_eq!(err.code, ERR_UNREACHABLE);
        }
        assert_eq!(
            spawn_count(),
            1,
            "calls during unreachable cooldown must fail fast without spawning SSH"
        );

        // 3. Explicit clear_unreachable (used by nodes.check) resets cooldown immediately.
        broker.clear_unreachable(&saved.id);
        let err = broker.with_link(&saved.id, |_| Ok(())).unwrap_err();
        assert_eq!(err.code, ERR_UNREACHABLE);
        assert_eq!(spawn_count(), 2, "nodes.check must bypass cooldown once");

        // Still in cooldown again right after the failed check.
        let err = broker.with_link(&saved.id, |_| Ok(())).unwrap_err();
        assert_eq!(err.code, ERR_UNREACHABLE);
        assert_eq!(spawn_count(), 2);

        // 4. Explicit nodes.save resets cooldown immediately.
        broker.save(saved.clone()).unwrap();
        let err = broker.with_link(&saved.id, |_| Ok(())).unwrap_err();
        assert_eq!(err.code, ERR_UNREACHABLE);
        assert_eq!(spawn_count(), 3, "nodes.save must reset cooldown");

        let _ = fs::remove_dir_all(&dir);
    }
}
