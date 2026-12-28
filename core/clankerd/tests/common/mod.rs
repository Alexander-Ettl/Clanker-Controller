//! Shared helpers: spawn the real `clankerd` binary and talk to it over its
//! socket / named pipe like a host would.

#![allow(dead_code)]

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

pub const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
// Debug-build multi-MB sync tests run in parallel on loaded CI runners (e.g. macOS Intel),
// where a single sync round-trip can occasionally exceed 15s without deadlocking.
pub const IO_TIMEOUT: Duration = Duration::from_secs(45);

static SEQ: AtomicUsize = AtomicUsize::new(0);

pub fn unique(prefix: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    format!(
        "{prefix}-{}-{nanos}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::SeqCst)
    )
}

pub fn temp_dir(prefix: &str) -> PathBuf {
    // The path of a socket holds 103 characters on macOS, and its own temporary folder already takes half of them.
    let base = if cfg!(target_os = "macos") {
        PathBuf::from("/private/tmp")
    } else {
        std::env::temp_dir()
    };
    let dir = base.join(unique(prefix));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

pub fn endpoint_in(dir: &Path) -> String {
    if cfg!(windows) {
        format!(r"\\.\pipe\{}", unique("clankerd-test"))
    } else {
        dir.join("d.sock").to_string_lossy().into_owned()
    }
}

pub struct Daemon {
    pub child: Child,
    pub endpoint: String,
    pub ready: Value,
    pub dir: PathBuf,
    stderr: Arc<Mutex<String>>,
    stderr_thread: Option<thread::JoinHandle<()>>,
}

pub struct Spawn<'a> {
    pub args: Vec<String>,
    pub token: Option<&'a str>,
    pub endpoint: Option<String>,
    pub dir: Option<PathBuf>,
}

impl Default for Spawn<'_> {
    fn default() -> Self {
        Self {
            args: Vec::new(),
            token: Some(TOKEN),
            endpoint: None,
            dir: None,
        }
    }
}

pub fn spawn(args: &[&str]) -> Daemon {
    spawn_with(Spawn {
        args: args.iter().map(|s| (*s).to_owned()).collect(),
        ..Spawn::default()
    })
}

/// Starts the binary without waiting for the ready line (for startup failures).
pub fn start_raw(spec: &Spawn<'_>, endpoint: &str) -> Child {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_clankerd"));
    cmd.arg("--socket")
        .arg(endpoint)
        .args(&spec.args)
        .env_remove("CLANKERD_TOKEN")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // `--shared` without `--state-file` resolves the per-user default ($XDG_RUNTIME_DIR/clankerd/session.json).
    // Point it at a scratch dir so a test run never overwrites, then deletes, the live editor daemon's state file.
    let runtime = temp_dir("clankerd-rt");
    cmd.env("XDG_RUNTIME_DIR", &runtime)
        .env("LOCALAPPDATA", &runtime);
    if let Some(token) = spec.token {
        cmd.env("CLANKERD_TOKEN", token);
    }
    cmd.spawn().expect("spawn clankerd")
}

pub fn spawn_with(spec: Spawn<'_>) -> Daemon {
    let dir = spec.dir.clone().unwrap_or_else(|| temp_dir("clankerd-it"));
    let endpoint = spec.endpoint.clone().unwrap_or_else(|| endpoint_in(&dir));
    let mut child = start_raw(&spec, &endpoint);

    let stderr = Arc::new(Mutex::new(String::new()));
    let stderr_thread = {
        let sink = Arc::clone(&stderr);
        let mut pipe = child.stderr.take().unwrap();
        thread::spawn(move || {
            let mut buf = String::new();
            let _ = pipe.read_to_string(&mut buf);
            sink.lock().unwrap().push_str(&buf);
        })
    };

    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .expect("read ready line");
    let ready: Value = serde_json::from_str(&line).unwrap_or_else(|e| {
        let _ = child.kill();
        let _ = child.wait();
        panic!("bad ready line {line:?}: {e}");
    });
    assert_eq!(ready["name"], "clankerd");
    assert_eq!(ready["protocolVersion"], 1);
    assert_eq!(ready["endpoint"], endpoint.as_str());

    Daemon {
        child,
        endpoint,
        ready,
        dir,
        stderr,
        stderr_thread: Some(stderr_thread),
    }
}

impl Daemon {
    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    pub fn connect(&self) -> Client {
        Client::connect(&self.endpoint)
    }

    /// Connects and completes the bearer handshake.
    pub fn authed(&self) -> Client {
        let mut client = self.connect();
        let res = client.request(&auth_frame("auth-1", TOKEN));
        assert_eq!(res["ok"], true, "auth failed: {res}");
        client
    }

    pub fn is_running(&mut self) -> bool {
        self.child.try_wait().expect("try_wait").is_none()
    }

    pub fn wait_exit(&mut self, timeout: Duration) -> Option<ExitStatus> {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(status) = self.child.try_wait().expect("try_wait") {
                return Some(status);
            }
            if Instant::now() >= deadline {
                return None;
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    /// Waits for exit and returns everything the daemon wrote to stderr.
    pub fn expect_clean_exit(&mut self, timeout: Duration) -> String {
        let status = self.wait_exit(timeout);
        let stderr = self.stderr();
        let status = status.unwrap_or_else(|| panic!("daemon still running; stderr:\n{stderr}"));
        assert!(status.success(), "exit {status:?}; stderr:\n{stderr}");
        stderr
    }

    /// Stderr captured so far (complete once the process exited).
    pub fn stderr(&mut self) -> String {
        if self.child.try_wait().ok().flatten().is_some() {
            if let Some(t) = self.stderr_thread.take() {
                let _ = t.join();
            }
        }
        self.stderr.lock().unwrap().clone()
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        if self.child.try_wait().ok().flatten().is_none() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub fn auth_frame(id: &str, token: &str) -> Value {
    json!({
        "v": 1,
        "kind": "req",
        "id": id,
        "method": "clankerd/authenticate",
        "params": { "scheme": "bearer", "token": token }
    })
}

pub fn cmd(id: &str, command: Value) -> Value {
    json!({ "v": 1, "kind": "cmd", "id": id, "command": command })
}

#[cfg(unix)]
type Stream = std::os::unix::net::UnixStream;
#[cfg(windows)]
type Stream = std::fs::File;

/// Blocking NDJSON client. On Windows the pipe handle is synchronous, so use it
/// strictly request-then-response from one thread.
pub struct Client {
    writer: Stream,
    reader: BufReader<Stream>,
}

impl Client {
    pub fn connect(endpoint: &str) -> Self {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            match Self::try_connect(endpoint) {
                Ok(c) => return c,
                Err(e) if Instant::now() < deadline => {
                    let _ = e;
                    thread::sleep(Duration::from_millis(20));
                }
                Err(e) => panic!("connect {endpoint}: {e}"),
            }
        }
    }

    #[cfg(unix)]
    fn try_connect(endpoint: &str) -> std::io::Result<Self> {
        let stream = Stream::connect(endpoint)?;
        stream.set_read_timeout(Some(IO_TIMEOUT))?;
        Ok(Self {
            reader: BufReader::new(stream.try_clone()?),
            writer: stream,
        })
    }

    #[cfg(windows)]
    fn try_connect(endpoint: &str) -> std::io::Result<Self> {
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(endpoint)?;
        Ok(Self {
            reader: BufReader::new(file.try_clone()?),
            writer: file,
        })
    }

    pub fn send_raw(&mut self, line: &str) {
        let mut bytes = line.as_bytes().to_vec();
        bytes.push(b'\n');
        self.writer.write_all(&bytes).expect("write frame");
        self.writer.flush().expect("flush");
    }

    pub fn send(&mut self, frame: &Value) {
        self.send_raw(&frame.to_string());
    }

    /// Next frame, or `None` once the daemon closed the connection.
    pub fn recv(&mut self) -> Option<Value> {
        let mut line = String::new();
        match self.reader.read_line(&mut line) {
            Ok(0) => None,
            Ok(_) => Some(
                serde_json::from_str(&line).unwrap_or_else(|e| panic!("bad frame {line:?}: {e}")),
            ),
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                panic!("timed out waiting for a frame")
            }
            Err(_) => None,
        }
    }

    /// Next `res` frame with `id`, skipping broadcast events.
    pub fn recv_res(&mut self, id: &str) -> Value {
        loop {
            let frame = self
                .recv()
                .unwrap_or_else(|| panic!("connection closed before res {id}"));
            if frame["kind"] == "res" && frame["id"] == id {
                return frame;
            }
        }
    }

    pub fn request(&mut self, frame: &Value) -> Value {
        self.send(frame);
        let id = frame["id"].as_str().expect("request id").to_owned();
        self.recv_res(&id)
    }

    /// Asserts the daemon closes the connection (any frames before EOF are returned).
    pub fn expect_closed(&mut self) -> Vec<Value> {
        let mut seen = Vec::new();
        while let Some(frame) = self.recv() {
            seen.push(frame);
            assert!(seen.len() < 1000, "connection never closed");
        }
        seen
    }
}

/// A process that just sleeps, used as a stand-in `--parent-pid`.
pub fn spawn_dummy_parent() -> Child {
    #[cfg(unix)]
    let mut cmd = Command::new("sleep");
    #[cfg(unix)]
    cmd.arg("60");
    #[cfg(windows)]
    let mut cmd = Command::new("ping");
    #[cfg(windows)]
    cmd.args(["-n", "61", "127.0.0.1"]);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn dummy parent")
}

#[cfg(unix)]
pub fn pid_alive(pid: u32) -> bool {
    // SAFETY: signal 0 only checks for existence.
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

#[cfg(unix)]
pub fn wait_until(timeout: Duration, mut cond: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if cond() {
            return true;
        }
        thread::sleep(Duration::from_millis(25));
    }
    cond()
}

/// Writes a fake provider CLI that records its PID (and whether it inherited the
/// daemon token), then sleeps for `sleep_secs`.
#[cfg(unix)]
pub fn fake_cli(dir: &Path, sleep_secs: u32) -> (PathBuf, PathBuf, PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    let pid_file = dir.join("child.pid");
    let env_file = dir.join("child.env");
    let script = dir.join("fake-claude.sh");
    let body = format!(
        "#!/bin/sh\nprintf '%s' \"${{CLANKERD_TOKEN:-unset}}\" > '{env}'\nprintf '%s' \"$$\" > '{pid}.tmp' && mv '{pid}.tmp' '{pid}'\nexec sleep {sleep_secs}\n",
        env = env_file.display(),
        pid = pid_file.display(),
    );
    std::fs::write(&script, body).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    (script, pid_file, env_file)
}

#[cfg(unix)]
pub fn start_fake_turn(client: &mut Client, dir: &Path, script: &Path) {
    client.send(&json!({
        "v": 1,
        "kind": "cmd",
        "chatId": "chat-fake",
        "turnId": "turn-1",
        "command": {
            "type": "start_turn",
            "agent": "claude",
            "prompt": "hello",
            "cwd": dir.to_string_lossy(),
            "binaryPath": script.to_string_lossy(),
            "permissionMode": "fullAccess"
        }
    }));
}

#[cfg(unix)]
pub fn read_child_pid(pid_file: &Path) -> u32 {
    assert!(
        wait_until(Duration::from_secs(10), || pid_file.exists()),
        "fake CLI never started"
    );
    std::fs::read_to_string(pid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap()
}
