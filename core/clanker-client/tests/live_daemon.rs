use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use clanker_client::{
    connect_or_spawn_shared, read_shared_state, AttachSessionResult, ClankerdClient, ClientError,
    DaemonHandle, ReadyLine, SharedDaemonInfo, SharedDaemonOptions, SpawnOptions,
};
use clanker_protocol::{Command, Envelope, PROTOCOL_VERSION};
#[cfg(unix)]
use clanker_protocol::{PermissionMode, StartTurnCommand, StreamEvent};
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

#[test]
fn connect_or_spawn_shared_reuses_live_daemon_and_replaces_stale_state() {
    let Some(binary) = find_clankerd_bin() else {
        return;
    };
    let (dir, socket) = unique_endpoint();
    let state_file = dir.join("shared-session.json");

    // Pre-populate a stale state file pointing to a dead socket.
    let stale = SharedDaemonInfo {
        endpoint: dir.join("dead.sock").to_string_lossy().into_owned(),
        token: TEST_TOKEN.to_owned(),
        pid: 999_999,
        protocol_version: PROTOCOL_VERSION,
        started_at: 1,
        version: None,
        binary_sha256: None,
        draining: false,
    };
    std::fs::write(&state_file, serde_json::to_vec(&stale).unwrap()).unwrap();

    // First client sees stale state and spawns one shared clankerd.
    let mut conn1 = connect_or_spawn_shared(SharedDaemonOptions {
        binary: Some(binary.clone()),
        state_file: Some(state_file.clone()),
        socket: Some(socket),
        idle_timeout_ms: Some(0),
        connect_timeout: Duration::from_secs(5),
    })
    .expect("first connect_or_spawn_shared");
    assert!(conn1.spawned, "first caller should spawn shared daemon");
    assert!(conn1.client.welcome().shared);
    assert_eq!(conn1.info.protocol_version, PROTOCOL_VERSION);

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&state_file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    let persisted = read_shared_state(&state_file)
        .expect("read_shared_state")
        .expect("state exists");
    assert_eq!(persisted, conn1.info);

    // Second client discovers and reuses the exact same live shared daemon.
    let conn2 = connect_or_spawn_shared(SharedDaemonOptions {
        binary: Some(binary),
        state_file: Some(state_file.clone()),
        socket: None,
        idle_timeout_ms: Some(0),
        connect_timeout: Duration::from_secs(5),
    })
    .expect("second connect_or_spawn_shared");
    assert!(!conn2.spawned, "second caller must reuse live daemon");
    assert_eq!(conn2.info.pid, conn1.info.pid);
    assert_eq!(conn2.info.endpoint, conn1.info.endpoint);

    // Exercise typed session RPCs on both ClankerdClient and split ClientWriter/ClientReader.
    assert!(conn1
        .client
        .list_sessions()
        .expect("list_sessions")
        .sessions
        .is_empty());

    let (mut reader2, mut writer2, _) = conn2.client.split();
    let att_id = writer2
        .attach_session("chat-shared-1", true)
        .expect("split attach_session");
    let frame = reader2.recv().expect("recv attach").expect("some envelope");
    match frame {
        Envelope::Res {
            id,
            ok: true,
            result: Some(val),
            ..
        } => {
            assert_eq!(id, att_id);
            let res: AttachSessionResult = serde_json::from_value(val).unwrap();
            assert_eq!(res.chat_id, "chat-shared-1");
            assert!(!res.active);
            assert!(res.replayed.is_empty());
        }
        other => panic!("expected attach ok res, got {other:?}"),
    }

    let sessions = conn1
        .client
        .list_sessions()
        .expect("list_sessions after attach");
    assert_eq!(sessions.sessions.len(), 1);
    assert_eq!(sessions.sessions[0].chat_id, "chat-shared-1");
    assert_eq!(sessions.sessions[0].subscribers, 1);

    let det_id = writer2
        .detach_session("chat-shared-1")
        .expect("split detach_session");
    let det_frame = reader2.recv().expect("recv detach").expect("some envelope");
    assert!(matches!(det_frame, Envelope::Res { id, ok: true, .. } if id == det_id));

    // Clean shutdown removes the shared state file.
    assert!(conn1.client.shutdown_daemon().expect("shutdown").ok);
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while state_file.exists() && std::time::Instant::now() < deadline {
        thread::sleep(Duration::from_millis(20));
    }
    assert!(
        !state_file.exists(),
        "state file should be removed after daemon shutdown"
    );

    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(unix)]
#[test]
fn multi_client_attach_replay_and_disconnect_via_clanker_client() {
    use std::os::unix::fs::PermissionsExt;

    let Some(binary) = find_clankerd_bin() else {
        return;
    };
    let (dir, socket) = unique_endpoint();
    let state_file = dir.join("multi.json");
    let gate_file = dir.join("go.gate");
    let script = dir.join("fake-claude.sh");
    let body = format!(
        r#"#!/bin/sh
printf '%s\n' '{{"type":"system","subtype":"init","session_id":"s1","model":"claude-sonnet-4-6"}}'
printf '%s\n' '{{"type":"assistant","message":{{"model":"claude-sonnet-4-6","content":[{{"type":"text","text":"part-A "}}]}}}}'
while [ ! -f '{gate}' ]; do
  sleep 0.05
done
printf '%s\n' '{{"type":"assistant","message":{{"model":"claude-sonnet-4-6","content":[{{"type":"text","text":"part-B"}}]}}}}'
printf '%s\n' '{{"type":"result","subtype":"success","session_id":"s1","is_error":false,"result":"part-A part-B"}}'
"#,
        gate = gate_file.display(),
    );
    std::fs::write(&script, body).unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

    let mut conn1 = connect_or_spawn_shared(SharedDaemonOptions {
        binary: Some(binary.clone()),
        state_file: Some(state_file.clone()),
        socket: Some(socket),
        idle_timeout_ms: Some(0),
        connect_timeout: Duration::from_secs(5),
    })
    .expect("spawn shared");
    let mut conn2 = connect_or_spawn_shared(SharedDaemonOptions {
        binary: Some(binary),
        state_file: Some(state_file.clone()),
        socket: None,
        idle_timeout_ms: Some(0),
        connect_timeout: Duration::from_secs(5),
    })
    .expect("attach shared");
    assert!(!conn2.spawned);

    // Client 1 starts a turn on chat-live.
    conn1
        .client
        .send_command(
            Some("st-1".into()),
            Some("chat-live".into()),
            Some("turn-live-1".into()),
            Command::StartTurn(Box::new(StartTurnCommand {
                agent: "claude".into(),
                prompt: "hello".into(),
                cwd: dir.to_string_lossy().into_owned(),
                attachments: Vec::new(),
                attachments_dir: None,
                knowledge_dirs: Vec::new(),
                model: Some("claude-sonnet-4-6".into()),
                effort: None,
                resume: None,
                fresh_prompt: None,
                permission_mode: Some(PermissionMode::FullAccess),
                interactive: None,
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
                env: Default::default(),
                binary_path: Some(script.to_string_lossy().into_owned()),
                agy_home: None,
                session_dir: None,
                workspace_roots: None,
            })),
        )
        .expect("send start_turn");

    // Wait for part-A on Client 1.
    loop {
        let env = conn1.client.recv().expect("recv 1").expect("env 1");
        if matches!(
            env,
            Envelope::Event {
                event: StreamEvent::Delta { ref text, .. },
                ..
            } if text == "part-A "
        ) {
            break;
        }
    }

    // Client 2 attaches mid-turn and gets part-A replayed immediately.
    let attached = conn2
        .client
        .attach_session("chat-live", true)
        .expect("attach_session");
    assert!(attached.active);
    assert_eq!(attached.turn_id.as_deref(), Some("turn-live-1"));
    assert!(attached.replayed.iter().any(|e| matches!(
        e,
        Envelope::Event {
            event: StreamEvent::Delta { text, .. },
            ..
        } if text == "part-A "
    )));

    // Client 1 disconnects mid-turn.
    drop(conn1);

    // Release gate: Client 2 receives part-B + TurnComplete cleanly.
    std::fs::write(&gate_file, "go").unwrap();
    let mut saw_part_b = false;
    let mut saw_complete = false;
    while !saw_complete {
        let env = conn2.client.recv().expect("recv 2").expect("env 2");
        if let Envelope::Event { event, .. } = env {
            match event {
                StreamEvent::Delta { ref text, .. } if text.contains("part-B") => saw_part_b = true,
                StreamEvent::TurnComplete(_) => saw_complete = true,
                _ => {}
            }
        }
    }
    assert!(saw_part_b);

    let det = conn2
        .client
        .detach_session("chat-live")
        .expect("detach_session");
    assert!(det.detached);
    assert!(!det.active);

    assert!(conn2.client.shutdown_daemon().expect("shutdown").ok);
    let _ = std::fs::remove_dir_all(&dir);
}
