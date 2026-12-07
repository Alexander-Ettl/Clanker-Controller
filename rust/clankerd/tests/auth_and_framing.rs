//! Bearer handshake, rejection of unauthenticated / malformed frames, and NDJSON
//! framing over the real socket (Unix) or named pipe (Windows).

mod common;

use std::time::Duration;

use clanker_protocol::{Envelope, MAX_FRAME_BYTES};
use common::{auth_frame, cmd, spawn, TOKEN};
use serde_json::{json, Value};

fn assert_rejected(frame: &Value, id: &str, code: &str) {
    assert_eq!(frame["v"], 1, "{frame}");
    assert_eq!(frame["kind"], "res", "{frame}");
    assert_eq!(frame["id"], id, "{frame}");
    assert_eq!(frame["ok"], false, "{frame}");
    assert_eq!(frame["error"]["code"], code, "{frame}");
    // Every daemon reply must deserialize as a frozen v1 envelope.
    serde_json::from_value::<Envelope>(frame.clone()).expect("valid v1 envelope");
}

#[test]
fn accepts_valid_bearer_token_and_returns_handshake() {
    let daemon = spawn(&[]);
    let mut client = daemon.connect();
    let res = client.request(&auth_frame("hello-1", TOKEN));
    serde_json::from_value::<Envelope>(res.clone()).expect("valid v1 envelope");
    assert_eq!(res["ok"], true);
    let result = &res["result"];
    assert_eq!(result["daemon"], "clankerd");
    assert_eq!(result["protocolVersion"], 1);
    assert_eq!(result["pid"], daemon.pid());
    assert_eq!(result["core"]["name"], "clanker-core");

    let pids = client.request(&cmd("q1", json!({ "type": "active_pids" })));
    assert_eq!(pids["ok"], true, "{pids}");
    assert_eq!(pids["result"]["pids"], json!([]));
}

#[test]
fn wrong_token_is_rejected_and_connection_closed() {
    let daemon = spawn(&[]);
    let mut client = daemon.connect();
    client.send(&auth_frame("a1", &"f".repeat(64)));
    let frames = client.expect_closed();
    assert_eq!(frames.len(), 1, "{frames:?}");
    assert_rejected(&frames[0], "a1", "UNAUTHENTICATED");

    // The daemon itself is unaffected.
    let mut ok = daemon.authed();
    assert_eq!(
        ok.request(&cmd("q", json!({"type":"active_pids"})))["ok"],
        true
    );
}

#[test]
fn commands_before_auth_never_reach_the_multiplexer() {
    let daemon = spawn(&[]);
    let mut client = daemon.connect();
    // A `shutdown` sent without authenticating must not stop the daemon.
    client.send(&cmd("sneaky", json!({ "type": "shutdown" })));
    let frames = client.expect_closed();
    assert_eq!(frames.len(), 1, "{frames:?}");
    assert_rejected(&frames[0], "sneaky", "UNAUTHENTICATED");

    std::thread::sleep(Duration::from_millis(300));
    let mut ok = daemon.authed();
    assert_eq!(
        ok.request(&cmd("q", json!({"type":"active_pids"})))["ok"],
        true
    );
}

#[test]
fn garbage_and_wrong_scheme_first_frames_are_rejected() {
    let daemon = spawn(&[]);

    let mut garbage = daemon.connect();
    garbage.send_raw("this is not json");
    let frames = garbage.expect_closed();
    assert_rejected(&frames[0], "clankerd:auth", "UNAUTHENTICATED");

    let mut basic = daemon.connect();
    let mut frame = auth_frame("b1", TOKEN);
    frame["params"]["scheme"] = json!("basic");
    basic.send(&frame);
    assert_rejected(&basic.expect_closed()[0], "b1", "UNAUTHENTICATED");

    let mut v2 = daemon.connect();
    let mut frame = auth_frame("v2", TOKEN);
    frame["v"] = json!(2);
    v2.send(&frame);
    assert_rejected(&v2.expect_closed()[0], "v2", "UNAUTHENTICATED");
}

#[test]
fn silent_client_is_dropped_after_auth_timeout() {
    let daemon = spawn(&["--auth-timeout-ms", "300"]);
    let mut client = daemon.connect();
    let started = std::time::Instant::now();
    let frames = client.expect_closed();
    assert!(started.elapsed() >= Duration::from_millis(250));
    assert_eq!(frames.len(), 1, "{frames:?}");
    assert_rejected(&frames[0], "clankerd:auth", "UNAUTHENTICATED");
}

#[test]
fn malformed_frames_after_auth_get_errors_and_session_survives() {
    let daemon = spawn(&[]);
    let mut client = daemon.authed();

    client.send_raw("{not json");
    assert_rejected(&client.recv().unwrap(), "clankerd:frame", "INVALID_FRAME");

    client.send(&json!({"v":1,"kind":"cmd","id":"u1","command":{"type":"no_such_command"}}));
    assert_rejected(&client.recv().unwrap(), "u1", "INVALID_FRAME");

    client.send(&json!({"v":1,"kind":"event","chatId":"c","event":{"type":"delta","text":"x"}}));
    assert_rejected(&client.recv().unwrap(), "clankerd:frame", "INVALID_FRAME");

    client.send(&auth_frame("again", TOKEN));
    assert_rejected(&client.recv().unwrap(), "again", "INVALID_FRAME");

    client.send(&json!({"v":2,"kind":"cmd","id":"v2","command":{"type":"active_pids"}}));
    assert_rejected(&client.recv().unwrap(), "v2", "UNSUPPORTED_VERSION");

    client.send(&cmd("clankerd:probe:1", json!({"type":"active_pids"})));
    assert_rejected(&client.recv().unwrap(), "clankerd:probe:1", "RESERVED_ID");

    // CRLF terminators and blank keep-alive lines are tolerated.
    client.send_raw("");
    client.send_raw(&format!("{}\r", cmd("crlf", json!({"type":"active_pids"}))));
    let res = client.recv_res("crlf");
    assert_eq!(res["ok"], true, "{res}");
}

#[test]
fn oversized_frame_is_rejected_and_framing_recovers() {
    let daemon = spawn(&[]);
    let mut client = daemon.authed();
    client.send_raw(&"x".repeat(MAX_FRAME_BYTES + 1));
    assert_rejected(&client.recv().unwrap(), "clankerd:frame", "FRAME_TOO_LARGE");
    let res = client.request(&cmd("after", json!({"type":"active_pids"})));
    assert_eq!(res["ok"], true, "{res}");
}

#[test]
fn persistent_garbage_disconnects_the_client() {
    let daemon = spawn(&[]);
    let mut client = daemon.authed();
    for _ in 0..32 {
        client.send_raw("garbage");
    }
    let frames = client.expect_closed();
    assert_eq!(frames.len(), 32);
    assert!(frames.iter().all(|f| f["error"]["code"] == "INVALID_FRAME"));
}

#[test]
fn responses_are_routed_only_to_the_requesting_client() {
    let daemon = spawn(&[]);
    let mut a = daemon.authed();
    let mut b = daemon.authed();

    // Same id from both clients: each must get exactly its own answer.
    let res_a = a.request(&cmd("same", json!({"type":"active_pids"})));
    let res_b = b.request(&cmd("same", json!({"type":"active_pids"})));
    assert_eq!(res_a["id"], "same");
    assert_eq!(res_b["id"], "same");

    // If B had also received A's response, it would be read here instead of B's
    // second answer.
    let res_b2 = b.request(&cmd("second", json!({"type":"active_pids"})));
    assert_eq!(res_b2["id"], "second");
    let res_a2 = a.request(&cmd("third", json!({"type":"active_pids"})));
    assert_eq!(res_a2["id"], "third");
}

#[cfg(unix)]
#[test]
fn socket_is_owner_only() {
    use std::os::unix::fs::{FileTypeExt, PermissionsExt};
    let daemon = spawn(&[]);
    let meta = std::fs::symlink_metadata(&daemon.endpoint).unwrap();
    assert!(meta.file_type().is_socket());
    assert_eq!(meta.permissions().mode() & 0o777, 0o600);
}

#[cfg(unix)]
#[test]
fn generated_token_file_is_private_and_removed_on_exit() {
    use common::{spawn_with, Spawn};
    use std::os::unix::fs::PermissionsExt;

    let dir = common::temp_dir("clankerd-tokenfile");
    let token_path = dir.join("token");
    let mut daemon = spawn_with(Spawn {
        args: vec![
            "--token-file".into(),
            token_path.to_string_lossy().into_owned(),
        ],
        token: None,
        dir: Some(dir),
        ..Spawn::default()
    });
    assert_eq!(
        daemon.ready["tokenFile"],
        token_path.to_string_lossy().as_ref()
    );
    let meta = std::fs::metadata(&token_path).unwrap();
    assert_eq!(meta.permissions().mode() & 0o777, 0o600);
    let token = std::fs::read_to_string(&token_path).unwrap();
    assert_eq!(token.trim().len(), 64);

    let mut client = daemon.connect();
    assert_eq!(client.request(&auth_frame("t", token.trim()))["ok"], true);
    assert_eq!(
        client.request(&cmd("bye", json!({"type":"shutdown"})))["ok"],
        true
    );
    daemon.expect_clean_exit(Duration::from_secs(15));
    assert!(
        !token_path.exists(),
        "generated token file should be removed"
    );
}
