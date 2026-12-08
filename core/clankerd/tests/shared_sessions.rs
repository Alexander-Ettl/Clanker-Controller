//! Shared per-user daemon mode (`--shared` / `CLANKERD_SHARED=1`) and
//! multi-client session RPCs (`clankerd/list_sessions`, `clankerd/attach_session`,
//! `clankerd/detach_session`, approval settlement).

mod common;

use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::time::Duration;

use common::{auth_frame, cmd, spawn_dummy_parent, spawn_with, Spawn};
use serde_json::{json, Value};

const EXIT_TIMEOUT: Duration = Duration::from_secs(20);

fn rpc(id: &str, method: &str, params: Value) -> Value {
    json!({
        "v": 1,
        "kind": "req",
        "id": id,
        "method": method,
        "params": params,
    })
}

#[test]
fn shared_mode_persists_state_file_survives_parent_exit_and_cleans_up() {
    let dir = common::temp_dir("clankerd-shared-life");
    let state_path = dir.join("session.json");
    let mut dummy_parent = spawn_dummy_parent();
    let parent_pid = dummy_parent.id().to_string();

    let mut daemon = spawn_with(Spawn {
        args: vec![
            "--shared".into(),
            "--state-file".into(),
            state_path.to_string_lossy().into_owned(),
            "--parent-pid".into(),
            parent_pid,
            "--idle-timeout-ms".into(),
            "0".into(),
        ],
        token: None,
        dir: Some(dir),
        ..Spawn::default()
    });

    assert_eq!(daemon.ready["shared"], true);
    assert_eq!(
        daemon.ready["stateFile"],
        state_path.to_string_lossy().as_ref()
    );
    assert!(state_path.is_file(), "shared state file must exist");

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&state_path)
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600, "shared state file must be 0600");
    }

    let state: Value =
        serde_json::from_str(&std::fs::read_to_string(&state_path).unwrap()).unwrap();
    assert_eq!(state["endpoint"], daemon.endpoint.as_str());
    assert_eq!(state["pid"], daemon.pid());
    assert_eq!(state["protocolVersion"], 1);
    assert!(state["startedAt"].as_u64().unwrap_or(0) > 0);
    let token = state["token"].as_str().expect("token in state file");
    assert_eq!(token.len(), 64);

    // Kill dummy parent: shared mode disables the parent-PID watchdog, so the
    // daemon MUST keep running.
    dummy_parent.kill().unwrap();
    dummy_parent.wait().unwrap();
    std::thread::sleep(Duration::from_millis(600));
    assert!(
        daemon.is_running(),
        "shared daemon must survive parent exit"
    );

    // Authenticate with the token discovered from the state file.
    let mut client = daemon.connect();
    let welcome = client.request(&auth_frame("a-shared", token));
    assert_eq!(welcome["ok"], true, "{welcome}");
    assert_eq!(welcome["result"]["shared"], true);

    // Clean shutdown removes the state file.
    let bye = client.request(&cmd("bye", json!({ "type": "shutdown" })));
    assert_eq!(bye["ok"], true, "{bye}");
    daemon.expect_clean_exit(EXIT_TIMEOUT);
    assert!(
        !state_path.exists(),
        "shared state file must be removed on shutdown"
    );
}

#[test]
fn shared_env_var_enables_shared_mode_and_writes_state_file() {
    let dir = common::temp_dir("clankerd-shared-env");
    let endpoint = common::endpoint_in(&dir);
    let state_path = dir.join("env-session.json");

    let mut child = Command::new(env!("CARGO_BIN_EXE_clankerd"))
        .arg("--socket")
        .arg(&endpoint)
        .arg("--state-file")
        .arg(&state_path)
        .arg("--idle-timeout-ms")
        .arg("0")
        .env_remove("CLANKERD_TOKEN")
        .env("CLANKERD_SHARED", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn clankerd with CLANKERD_SHARED=1");

    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .expect("read ready line");
    let ready: Value = serde_json::from_str(&line).expect("ready JSON");
    assert_eq!(ready["shared"], true);
    assert!(state_path.is_file());

    let state: Value =
        serde_json::from_str(&std::fs::read_to_string(&state_path).unwrap()).unwrap();
    let token = state["token"].as_str().unwrap();

    let mut client = common::Client::connect(&endpoint);
    let auth = client.request(&auth_frame("auth-env", token));
    assert_eq!(auth["ok"], true);
    assert_eq!(auth["result"]["shared"], true);

    assert_eq!(
        client.request(&cmd("bye", json!({ "type": "shutdown" })))["ok"],
        true
    );
    let status = child.wait().unwrap();
    assert!(status.success());
    assert!(!state_path.exists());
    let _ = std::fs::remove_dir_all(dir);
}

#[cfg(unix)]
mod unix_multi_client {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};

    fn write_script(dir: &Path, name: &str, body: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, body).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    #[test]
    fn multi_client_attach_replay_and_live_broadcast_survives_initiator_disconnect() {
        let dir = common::temp_dir("clankerd-multi-attach");
        let state_path = dir.join("session.json");
        let gate_file = dir.join("resume.gate");
        let count_file = dir.join("runs.log");

        // Fake Claude stream-json CLI:
        // 1. Logs one invocation line to count_file (proves zero duplicate execution).
        // 2. Emits init + first assistant delta ("chunk-one ").
        // 3. Waits for gate_file before emitting "chunk-two" + result and exiting.
        let script = write_script(
            &dir,
            "fake-claude-gated.sh",
            &format!(
                r#"#!/bin/sh
echo "run" >> '{count}'
printf '%s\n' '{{"type":"system","subtype":"init","session_id":"sess-1","model":"claude-sonnet-4-6"}}'
printf '%s\n' '{{"type":"assistant","message":{{"model":"claude-sonnet-4-6","content":[{{"type":"text","text":"chunk-one "}}]}}}}'
while [ ! -f '{gate}' ]; do
  sleep 0.05
done
printf '%s\n' '{{"type":"assistant","message":{{"model":"claude-sonnet-4-6","content":[{{"type":"text","text":"chunk-two"}}]}}}}'
printf '%s\n' '{{"type":"result","subtype":"success","session_id":"sess-1","is_error":false,"result":"chunk-one chunk-two"}}'
"#,
                count = count_file.display(),
                gate = gate_file.display(),
            ),
        );

        let mut daemon = spawn_with(Spawn {
            args: vec![
                "--shared".into(),
                "--state-file".into(),
                state_path.to_string_lossy().into_owned(),
                "--idle-timeout-ms".into(),
                "0".into(),
            ],
            dir: Some(dir.clone()),
            ..Spawn::default()
        });

        let mut client1 = daemon.authed();
        let mut client2 = daemon.authed();

        // Client 1 starts a turn on chat-multi.
        client1.send(&json!({
            "v": 1,
            "kind": "cmd",
            "id": "start-1",
            "chatId": "chat-multi",
            "turnId": "turn-42",
            "command": {
                "type": "start_turn",
                "agent": "claude",
                "prompt": "hello multi",
                "cwd": dir.to_string_lossy(),
                "binaryPath": script.to_string_lossy(),
                "permissionMode": "fullAccess"
            }
        }));

        // Wait until Client 1 sees the first delta live.
        loop {
            let frame = client1.recv().expect("frame for client1");
            if frame["kind"] == "event"
                && frame["event"]["type"] == "delta"
                && frame["event"]["text"] == "chunk-one "
            {
                break;
            }
        }

        // Client 2 lists sessions before attaching.
        let list = client2.request(&rpc("ls-1", "clankerd/list_sessions", json!({})));
        assert_eq!(list["ok"], true, "{list}");
        let sessions = list["result"]["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0]["chatId"], "chat-multi");
        assert_eq!(sessions[0]["active"], true);
        assert_eq!(sessions[0]["turnId"], "turn-42");
        assert_eq!(sessions[0]["agent"], "claude");
        assert_eq!(sessions[0]["subscribers"], 1);
        assert!(sessions[0]["bufferedEvents"].as_u64().unwrap() >= 1);

        // Client 2 attaches with replay=true and catches up immediately.
        let attach = client2.request(&rpc(
            "att-1",
            "clankerd/attach_session",
            json!({ "chatId": "chat-multi", "replay": true }),
        ));
        assert_eq!(attach["ok"], true, "{attach}");
        assert_eq!(attach["result"]["chatId"], "chat-multi");
        assert_eq!(attach["result"]["active"], true);
        assert_eq!(attach["result"]["turnId"], "turn-42");
        let replayed = attach["result"]["replayed"].as_array().unwrap();
        assert!(
            replayed
                .iter()
                .any(|e| e["event"]["type"] == "delta" && e["event"]["text"] == "chunk-one "),
            "replayed events missing first delta: {replayed:?}"
        );

        let list2 = client2.request(&rpc("ls-2", "clankerd/list_sessions", json!({})));
        assert_eq!(list2["result"]["sessions"][0]["subscribers"], 2);

        // Client 1 disconnects mid-turn. The active turn MUST continue for Client 2.
        drop(client1);
        assert!(
            common::wait_until(Duration::from_secs(5), || {
                let ls = client2.request(&rpc("ls-poll", "clankerd/list_sessions", json!({})));
                ls["result"]["sessions"][0]["subscribers"] == 1
            }),
            "client1 disconnect was not reflected in subscriber count"
        );

        // Release the fake CLI gate so chunk-two + turn_complete stream live to Client 2.
        std::fs::write(&gate_file, "go").unwrap();

        let mut saw_chunk_two = false;
        let mut saw_complete = false;
        while !saw_complete {
            let frame = client2.recv().expect("live event for client2");
            if frame["kind"] != "event" {
                continue;
            }
            assert_eq!(frame["chatId"], "chat-multi");
            match frame["event"]["type"].as_str() {
                Some("delta")
                    if frame["event"]["text"]
                        .as_str()
                        .is_some_and(|t| t.contains("chunk-two")) =>
                {
                    saw_chunk_two = true
                }
                Some("turn_complete") => saw_complete = true,
                _ => {}
            }
        }
        assert!(saw_chunk_two, "client2 must receive live chunk-two delta");

        // Detach Client 2 and verify latest turn replay is still available to a third client.
        let det = client2.request(&rpc(
            "det-1",
            "clankerd/detach_session",
            json!({ "chatId": "chat-multi" }),
        ));
        assert_eq!(det["ok"], true, "{det}");
        assert_eq!(det["result"]["detached"], true);
        assert_eq!(det["result"]["active"], false);

        let mut client3 = daemon.authed();
        let late_attach = client3.request(&rpc(
            "att-late",
            "clankerd/attach_session",
            json!({ "chatId": "chat-multi", "replay": true }),
        ));
        let late_replayed = late_attach["result"]["replayed"].as_array().unwrap();
        assert!(late_replayed
            .iter()
            .any(|e| e["event"]["type"] == "turn_complete"));

        // Verify the fake CLI ran exactly ONCE (zero duplicate execution).
        let runs = std::fs::read_to_string(&count_file).unwrap();
        assert_eq!(runs.lines().count(), 1, "CLI must execute exactly once");

        assert_eq!(
            client3.request(&cmd("bye", json!({ "type": "shutdown" })))["ok"],
            true
        );
        daemon.expect_clean_exit(EXIT_TIMEOUT);
    }

    #[test]
    fn multi_client_approval_settlement_clears_pending_and_blocks_double_answer() {
        let dir = common::temp_dir("clankerd-multi-approval");
        let state_path = dir.join("session.json");
        let stdin_log = dir.join("stdin.log");

        // Fake interactive Claude CLI:
        // 1. Emits init + a control_request (`can_use_tool`) with request_id "req-99".
        // 2. Reads stdin lines (the control_response from clanker-core) and logs them.
        // 3. After reading the first control_response, sleeps briefly so any
        //    spurious second response would also be logged, then emits result & exits.
        let script = write_script(
            &dir,
            "fake-claude-approval.sh",
            &format!(
                r#"#!/bin/sh
printf '%s\n' '{{"type":"system","subtype":"init","session_id":"sess-ap","model":"claude-sonnet-4-6"}}'
printf '%s\n' '{{"type":"control_request","request_id":"req-99","request":{{"subtype":"can_use_tool","tool_name":"Bash","input":{{"command":"echo hi"}}}}}}'
while IFS= read -r line; do
  case "$line" in
    *control_response*)
      echo "$line" >> '{log}'
      break
      ;;
  esac
done
sleep 0.3
while IFS= read -r -t 0.1 line 2>/dev/null; do
  case "$line" in
    *control_response*)
      echo "$line" >> '{log}'
      ;;
  esac
done
printf '%s\n' '{{"type":"result","subtype":"success","is_error":false,"result":"done"}}'
"#,
                log = stdin_log.display(),
            ),
        );

        let mut daemon = spawn_with(Spawn {
            args: vec![
                "--shared".into(),
                "--state-file".into(),
                state_path.to_string_lossy().into_owned(),
                "--idle-timeout-ms".into(),
                "0".into(),
            ],
            dir: Some(dir.clone()),
            ..Spawn::default()
        });

        let mut client1 = daemon.authed();
        let mut client2 = daemon.authed();

        client1.send(&json!({
            "v": 1,
            "kind": "cmd",
            "id": "start-ap",
            "chatId": "chat-ap",
            "turnId": "turn-ap",
            "command": {
                "type": "start_turn",
                "agent": "claude",
                "prompt": "run bash",
                "cwd": dir.to_string_lossy(),
                "binaryPath": script.to_string_lossy(),
                "permissionMode": "ask",
                "interactive": true
            }
        }));

        // Client 1 receives the pending ApprovalRequired event.
        loop {
            let frame = client1.recv().expect("frame for client1");
            if frame["kind"] == "event"
                && frame["event"]["type"] == "approval_required"
                && frame["event"]["actionId"] == "req-99"
            {
                break;
            }
        }

        // Client 2 attaches mid-turn and immediately sees req-99 in pendingApprovals.
        let attach = client2.request(&rpc(
            "att-ap",
            "clankerd/attach_session",
            json!({ "chatId": "chat-ap", "replay": true }),
        ));
        assert_eq!(attach["ok"], true, "{attach}");
        let pending = attach["result"]["pendingApprovals"].as_array().unwrap();
        assert_eq!(pending.len(), 1, "{pending:?}");
        assert_eq!(pending[0]["event"]["actionId"], "req-99");

        // Client 2 settles the approval first.
        let res2 = client2.request(&json!({
            "v": 1,
            "kind": "cmd",
            "id": "ans-2",
            "chatId": "chat-ap",
            "command": {
                "type": "respond_approval",
                "actionId": "req-99",
                "approved": true,
                "always": false
            }
        }));
        assert_eq!(res2["ok"], true, "{res2}");

        // Client 1 receives the settlement broadcast (`approval_cancelled` with settled=true).
        loop {
            let frame = client1.recv().expect("settlement for client1");
            if frame["kind"] == "event"
                && frame["event"]["type"] == "approval_cancelled"
                && frame["event"]["actionId"] == "req-99"
            {
                assert_eq!(frame["event"]["settled"], true);
                assert_eq!(frame["event"]["approved"], true);
                break;
            }
        }

        // If Client 1 still attempts to double-answer, clankerd absorbs it cleanly.
        let res1 = client1.request(&json!({
            "v": 1,
            "kind": "cmd",
            "id": "ans-1-dup",
            "chatId": "chat-ap",
            "command": {
                "type": "respond_approval",
                "actionId": "req-99",
                "approved": false,
                "always": false
            }
        }));
        assert_eq!(res1["ok"], true, "{res1}");
        assert_eq!(res1["result"]["alreadySettled"], true);

        // Wait for turn_complete on Client 2.
        loop {
            let frame = client2.recv().expect("turn_complete for client2");
            if frame["kind"] == "event" && frame["event"]["type"] == "turn_complete" {
                break;
            }
        }

        // Verify the fake CLI only received ONE control_response on stdin.
        let logged = std::fs::read_to_string(&stdin_log).unwrap();
        assert_eq!(
            logged.lines().count(),
            1,
            "CLI must receive only one approval response, got:\n{logged}"
        );

        assert_eq!(
            client2.request(&cmd("bye", json!({ "type": "shutdown" })))["ok"],
            true
        );
        daemon.expect_clean_exit(EXIT_TIMEOUT);
    }
}
