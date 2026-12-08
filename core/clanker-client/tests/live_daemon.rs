use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use clanker_client::{ClankerdClient, ClientError, DaemonHandle, ReadyLine, SpawnOptions};
use clanker_protocol::{Command, Envelope, PROTOCOL_VERSION};
use clankerd::auth::Token;
use clankerd::config::Config;

const TEST_TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const WRONG_TOKEN: &str = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

static SEQ: AtomicUsize = AtomicUsize::new(0);

fn unique_endpoint() -> (PathBuf, String) {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let id = format!(
        "clanker-client-it-{}-{nanos}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    );
    let dir = std::env::temp_dir().join(&id);
    std::fs::create_dir_all(&dir).unwrap();
    let endpoint = if cfg!(windows) {
        format!(r"\\.\pipe\{id}")
    } else {
        dir.join("d.sock").to_string_lossy().into_owned()
    };
    (dir, endpoint)
}

#[derive(Clone, Default)]
struct SharedWriter(Arc<Mutex<Vec<u8>>>);

impl Write for SharedWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn find_clankerd_bin() -> Option<PathBuf> {
    let bin_name = if cfg!(windows) {
        "clankerd.exe"
    } else {
        "clankerd"
    };
    if let Ok(exe) = std::env::current_exe() {
        for dir in exe.ancestors() {
            let direct = dir.join(bin_name);
            if direct.is_file() {
                return Some(direct);
            }
            let debug = dir.join("debug").join(bin_name);
            if debug.is_file() {
                return Some(debug);
            }
        }
    }
    None
}

#[test]
fn round_trip_auth_multiclient_and_clean_shutdown() {
    let (dir, endpoint) = unique_endpoint();
    let ready_buf = SharedWriter::default();
    let mut ready_sink = ready_buf.clone();
    let ep_for_daemon = endpoint.clone();

    let daemon_thread = thread::spawn(move || {
        let cfg = Config {
            endpoint: Some(ep_for_daemon),
            token: Some(Token::new(TEST_TOKEN).expect("valid test token")),
            idle_timeout: None,
            ..Config::default()
        };
        clankerd::run(&cfg, &mut ready_sink)
    });

    // Wait for daemon ready line.
    let ready: ReadyLine = {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let text = String::from_utf8_lossy(&ready_buf.0.lock().unwrap()).into_owned();
            if let Some(line) = text.lines().next() {
                break serde_json::from_str(line).expect("parse ready line");
            }
            assert!(
                std::time::Instant::now() < deadline,
                "timed out waiting for clankerd ready line"
            );
            thread::sleep(Duration::from_millis(10));
        }
    };
    assert_eq!(ready.protocol_version, PROTOCOL_VERSION);
    assert_eq!(ready.endpoint, endpoint);

    // 1. Wrong bearer token is rejected cleanly.
    let err = match ClankerdClient::connect_and_authenticate(
        &endpoint,
        WRONG_TOKEN,
        Duration::from_secs(5),
    ) {
        Ok(_) => panic!("wrong token must be rejected"),
        Err(err) => err,
    };
    match err {
        ClientError::AuthRejected { code, .. } => assert_eq!(code, "UNAUTHENTICATED"),
        other => panic!("expected AuthRejected, got {other:?}"),
    }

    // 2. Two concurrent clients (e.g., VS Code + GPUI desktop app) connect simultaneously.
    let mut client_a =
        ClankerdClient::connect_and_authenticate(&endpoint, TEST_TOKEN, Duration::from_secs(5))
            .expect("client A connect");
    let client_b =
        ClankerdClient::connect_and_authenticate(&endpoint, TEST_TOKEN, Duration::from_secs(5))
            .expect("client B connect");
    assert_eq!(client_a.handshake().protocol_version, PROTOCOL_VERSION);
    assert_eq!(client_b.handshake().protocol_version, PROTOCOL_VERSION);

    let pids_a = client_a.active_pids().expect("active_pids A");
    assert!(pids_a.pids.is_empty());

    // 3. Split client supports threaded reader + writer (as GPUI desktop uses).
    let (mut reader_b, mut writer_b, _) = client_b.split();
    writer_b
        .send_command(
            Some("split-1".into()),
            None,
            None,
            Command::ActivePids { chat_id: None },
        )
        .expect("send over split writer");
    let reply = reader_b.recv().expect("recv").expect("some envelope");
    match reply {
        Envelope::Res { id, ok, .. } => {
            assert_eq!(id, "split-1");
            assert!(ok);
        }
        other => panic!("expected Res, got {other:?}"),
    }

    // 4. Clean shutdown tears down clankerd cleanly.
    let shutdown = client_a.shutdown_daemon().expect("shutdown");
    assert!(shutdown.ok);
    let reason = daemon_thread
        .join()
        .expect("join daemon thread")
        .expect("daemon clean exit");
    assert_eq!(reason.as_str(), "shutdown_command");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn daemon_handle_spawns_and_shuts_down_binary_when_present() {
    let Some(binary) = find_clankerd_bin() else {
        // On a cold `cargo test -p clanker-client`, clankerd binary may not be built yet;
        // `round_trip_auth_multiclient_and_clean_shutdown` already exercises the full stack.
        return;
    };
    let (dir, endpoint) = unique_endpoint();
    let mut daemon = DaemonHandle::spawn(SpawnOptions {
        binary,
        socket: Some(endpoint.clone()),
        token: TEST_TOKEN.to_owned(),
        parent_pid: Some(std::process::id()),
        idle_timeout_ms: Some(0),
    })
    .expect("spawn clankerd");

    let mut client = daemon.connect().expect("connect");
    assert!(client.active_pids().expect("active_pids").pids.is_empty());
    assert!(client.shutdown_daemon().expect("shutdown").ok);
    let status = daemon
        .wait_exit(Duration::from_secs(5))
        .expect("clankerd exit");
    assert!(status.success(), "stderr: {}", daemon.stderr());

    let _ = std::fs::remove_dir_all(&dir);
}
