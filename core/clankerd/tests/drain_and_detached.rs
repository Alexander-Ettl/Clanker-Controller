//! Integration tests for Phase 1 background `clankerd` lifecycle:
//! 1. `clankerd/drain` state-file handoff, `DAEMON_DRAINING` rejection, active-turn survival, and `ShutdownReason::Drained`.
//! 2. Detached >2200-event turn durable write-through to `<session_dir>/<chat_id>.json` and `AttachSessionResult` `droppedCount` + `snapshot`.
//! 3. Zero-client outbound `agy_trajectory_read` immediately synthesizing `NO_HOST_CLIENT` instead of hanging.

mod common;

#[cfg(unix)]
mod unix_phase1 {
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    use clankerd::SESSION_BUFFER_LIMIT;
    use serde_json::{json, Value};

    use crate::common::{self, auth_frame, cmd, spawn_with, Spawn, TOKEN};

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

    fn write_script(dir: &Path, name: &str, body: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, body).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    #[test]
    fn drain_unlinks_state_file_rejects_new_turns_keeps_active_turn_then_exits_drained() {
        let dir = common::temp_dir("clankerd-drain");
        let state_path = dir.join("clankerd-shared.json");
        let gate_file = dir.join("finish.gate");

        let script = write_script(
            &dir,
            "fake-claude-drain.sh",
            &format!(
                r#"#!/bin/sh
printf '%s\n' '{{"type":"system","subtype":"init","session_id":"sess-drain","model":"claude-sonnet-4-6"}}'
printf '%s\n' '{{"type":"assistant","message":{{"model":"claude-sonnet-4-6","content":[{{"type":"text","text":"before-drain "}}]}}}}'
while [ ! -f '{gate}' ]; do
  sleep 0.05
done
printf '%s\n' '{{"type":"assistant","message":{{"model":"claude-sonnet-4-6","content":[{{"type":"text","text":"after-drain"}}]}}}}'
printf '%s\n' '{{"type":"result","subtype":"success","session_id":"sess-drain","is_error":false,"result":"before-drain after-drain"}}'
"#,
                gate = gate_file.display(),
            ),
        );

        let mut daemon = spawn_with(Spawn {
            args: vec![
                "--shared".into(),
                "--state-file".into(),
                state_path.to_string_lossy().into_owned(),
                // Long idle timeout proves exit comes from ShutdownReason::Drained, not idle.
                "--idle-timeout-ms".into(),
                "900000".into(),
            ],
            dir: Some(dir.clone()),
            ..Spawn::default()
        });

        assert!(
            state_path.is_file(),
            "shared state file must exist on startup"
        );
        let state: Value =
            serde_json::from_str(&std::fs::read_to_string(&state_path).unwrap()).unwrap();
        assert_eq!(state["version"], env!("CARGO_PKG_VERSION"));
        let sha = state["binarySha256"]
            .as_str()
            .expect("binarySha256 in state file");
        assert_eq!(sha.len(), 64, "binarySha256 must be 64-char hex SHA-256");
        assert_eq!(state["draining"], false);

        // Authenticate and verify welcome metadata.
        let mut client1 = daemon.connect();
        let auth1 = client1.request(&auth_frame("auth-1", TOKEN));
        assert_eq!(auth1["ok"], true, "{auth1}");
        assert_eq!(auth1["result"]["binarySha256"], sha);
        assert_eq!(auth1["result"]["draining"], false);
        assert_eq!(auth1["result"]["activeSessions"], 0);

        // Start an active turn on chat-drain-1.
        client1.send(&json!({
            "v": 1,
            "kind": "cmd",
            "id": "start-1",
            "chatId": "chat-drain-1",
            "turnId": "turn-1",
            "command": {
                "type": "start_turn",
                "agent": "claude",
                "prompt": "stay alive during drain",
                "cwd": dir.to_string_lossy(),
                "binaryPath": script.to_string_lossy(),
                "permissionMode": "fullAccess"
            }
        }));

        loop {
            let frame = client1.recv().expect("frame for client1");
            if frame["kind"] == "event"
                && frame["event"]["type"] == "delta"
                && frame["event"]["text"] == "before-drain "
            {
                break;
            }
        }

        // Issue clankerd/drain while turn-1 is running.
        let drain_res = client1.request(&rpc("drain-1", "clankerd/drain", json!({})));
        assert_eq!(drain_res["ok"], true, "{drain_res}");
        assert_eq!(drain_res["result"]["draining"], true);
        assert_eq!(drain_res["result"]["activeSessions"], 1);
        assert_eq!(drain_res["result"]["stateFileRemoved"], true);
        assert!(
            !state_path.exists(),
            "clankerd/drain must unlink clankerd-shared.json immediately"
        );

        // A freshly authenticated client sees live draining=true and activeSessions=1.
        let mut client2 = daemon.connect();
        let auth2 = client2.request(&auth_frame("auth-2", TOKEN));
        assert_eq!(auth2["ok"], true, "{auth2}");
        assert_eq!(auth2["result"]["draining"], true);
        assert_eq!(auth2["result"]["activeSessions"], 1);

        // New start_turn must be rejected with DAEMON_DRAINING.
        let rejected = client2.request(&json!({
            "v": 1,
            "kind": "cmd",
            "id": "start-rejected",
            "chatId": "chat-drain-2",
            "turnId": "turn-2",
            "command": {
                "type": "start_turn",
                "agent": "claude",
                "prompt": "must fail",
                "cwd": dir.to_string_lossy(),
                "binaryPath": script.to_string_lossy(),
                "permissionMode": "fullAccess"
            }
        }));
        assert_eq!(rejected["ok"], false, "{rejected}");
        assert_eq!(rejected["error"]["code"], "DAEMON_DRAINING");

        // Daemon must stay running while chat-drain-1 is still active.
        std::thread::sleep(Duration::from_millis(300));
        assert!(
            daemon.is_running(),
            "draining daemon must keep active turn alive"
        );

        // Release the gate and confirm chat-drain-1 completes cleanly.
        std::fs::write(&gate_file, "go").unwrap();
        let mut saw_after_drain = false;
        loop {
            let frame = client1.recv().expect("event for client1");
            if frame["kind"] != "event" {
                continue;
            }
            match frame["event"]["type"].as_str() {
                Some("delta")
                    if frame["event"]["text"]
                        .as_str()
                        .is_some_and(|t| t.contains("after-drain")) =>
                {
                    saw_after_drain = true;
                }
                Some("turn_complete") => break,
                _ => {}
            }
        }
        assert!(
            saw_after_drain,
            "active turn must finish streaming after drain"
        );

        // Once active sessions hit 0 and child CLI exits, daemon exits immediately with ShutdownReason::Drained.
        let stderr = daemon.expect_clean_exit(EXIT_TIMEOUT);
        assert!(
            stderr.contains("shutting down (drained)"),
            "expected ShutdownReason::Drained in stderr, got:\n{stderr}"
        );
    }

    #[test]
    fn detached_over_ring_buffer_turn_persists_to_chat_store_and_exposes_snapshot() {
        let dir = common::temp_dir("clankerd-detached-2200");
        let session_dir = dir.join("chats");
        std::fs::create_dir_all(&session_dir).unwrap();
        let gate_file = dir.join("burst.gate");
        let chat_id = "chat-detached-2200";
        let chat_path = session_dir.join(format!("{chat_id}.json"));

        // Pre-populate the chat JSON exactly as the host does before starting a turn.
        let initial_chat = json!({
            "id": chat_id,
            "title": "Detached Burst Title",
            "projectId": "proj-detached",
            "customKeep": "must-survive",
            "messages": [
                { "role": "user", "text": "Generate >2200 deltas", "at": "2026-12-15T00:00:00Z" },
                { "role": "assistant", "text": "", "agent": "claude", "inProgress": true }
            ]
        });
        std::fs::write(
            &chat_path,
            serde_json::to_vec_pretty(&initial_chat).unwrap(),
        )
        .unwrap();

        // Fake Claude script: emits one initial delta, waits for gate (after client disconnects),
        // then streams 2250 delta chunks (> 2048 ring buffer limit) + final result.
        let script = write_script(
            &dir,
            "fake-claude-burst.sh",
            &format!(
                r#"#!/bin/sh
printf '%s\n' '{{"type":"system","subtype":"init","session_id":"sess-burst","model":"claude-sonnet-4-6"}}'
printf '%s\n' '{{"type":"assistant","message":{{"model":"claude-sonnet-4-6","content":[{{"type":"text","text":"START:"}}]}}}}'
while [ ! -f '{gate}' ]; do
  sleep 0.05
done
i=0
while [ "$i" -lt 2250 ]; do
  printf '{{"type":"assistant","message":{{"model":"claude-sonnet-4-6","content":[{{"type":"text","text":"w%d "}}]}}}}\n' "$i"
  i=$((i + 1))
done
printf '%s\n' '{{"type":"result","subtype":"success","session_id":"sess-burst","is_error":false,"total_cost_usd":0.05,"usage":{{"input_tokens":500,"output_tokens":2250}}}}'
"#,
                gate = gate_file.display(),
            ),
        );

        let mut daemon = spawn_with(Spawn {
            args: vec!["--shared".into(), "--idle-timeout-ms".into(), "0".into()],
            dir: Some(dir.clone()),
            ..Spawn::default()
        });

        let mut client1 = daemon.authed();
        client1.send(&json!({
            "v": 1,
            "kind": "cmd",
            "id": "start-burst",
            "chatId": chat_id,
            "turnId": "turn-burst",
            "command": {
                "type": "start_turn",
                "agent": "claude",
                "prompt": "burst test",
                "cwd": dir.to_string_lossy(),
                "binaryPath": script.to_string_lossy(),
                "permissionMode": "fullAccess",
                "sessionDir": session_dir.to_string_lossy()
            }
        }));

        // Wait until first delta is seen, then disconnect ALL clients so turn runs detached.
        loop {
            let frame = client1.recv().expect("first delta");
            if frame["kind"] == "event"
                && frame["event"]["type"] == "delta"
                && frame["event"]["text"] == "START:"
            {
                break;
            }
        }
        drop(client1);

        // Give daemon a moment to observe client1 EOF, then unleash the 2250-event burst.
        std::thread::sleep(Duration::from_millis(150));
        std::fs::write(&gate_file, "go").unwrap();

        // Wait for durable write-through to flush the completed assistant message to disk.
        assert!(
            common::wait_until(Duration::from_secs(15), || {
                let Ok(raw) = std::fs::read_to_string(&chat_path) else {
                    return false;
                };
                let Ok(val) = serde_json::from_str::<Value>(&raw) else {
                    return false;
                };
                val["messages"][1]["inProgress"] == false
            }),
            "detached write-through did not finalize chat JSON on disk"
        );

        let disk_chat: Value =
            serde_json::from_str(&std::fs::read_to_string(&chat_path).unwrap()).unwrap();
        assert_eq!(disk_chat["title"], "Detached Burst Title");
        assert_eq!(disk_chat["projectId"], "proj-detached");
        assert_eq!(disk_chat["customKeep"], "must-survive");
        assert_eq!(disk_chat["messages"][1]["inProgress"], false);
        assert!(disk_chat["messages"][1]["at"]
            .as_str()
            .is_some_and(|s| s.ends_with('Z')));
        let disk_text = disk_chat["messages"][1]["text"].as_str().unwrap();
        assert!(
            disk_text.starts_with("START:"),
            "missing head: {}",
            &disk_text[..disk_text.len().min(60)]
        );
        assert!(disk_text.contains("w0 "), "missing first burst delta");
        assert!(disk_text.contains("w1000 "), "missing middle delta");
        assert!(disk_text.ends_with("w2249 "), "missing tail delta");

        // Reconnect a new client and call attach_session: verify droppedCount > 0 and full snapshot!
        let mut client2 = daemon.authed();
        let attach = client2.request(&rpc(
            "att-burst",
            "clankerd/attach_session",
            json!({ "chatId": chat_id, "replay": true }),
        ));
        assert_eq!(attach["ok"], true, "{attach}");
        let res = &attach["result"];
        assert_eq!(res["active"], false);
        assert_eq!(
            res["replayed"].as_array().unwrap().len(),
            SESSION_BUFFER_LIMIT
        );
        let dropped = res["droppedCount"].as_u64().unwrap_or(0);
        assert!(
            dropped >= 200,
            "expected droppedCount >= 200 after >2250 events, got {dropped}"
        );
        let snap = &res["snapshot"];
        assert_eq!(snap["completed"], true);
        let snap_text = snap["text"].as_str().expect("snapshot.text");
        assert_eq!(snap_text, disk_text);

        assert_eq!(
            client2.request(&cmd("bye", json!({ "type": "shutdown" })))["ok"],
            true
        );
        daemon.expect_clean_exit(EXIT_TIMEOUT);
    }

    #[test]
    fn detached_agy_trajectory_read_synthesizes_no_host_client_without_hanging() {
        let dir = common::temp_dir("clankerd-agy-no-client");
        let gate_file = dir.join("agy.gate");

        // Fake `agy` binary:
        // 1. Emits init + initial assistant text so client knows turn is active.
        // 2. Waits on gate_file (client disconnects before gate opens!).
        // 3. Emits a hidden `step_type: "unknown", state: "DONE"` step_update which causes
        //    clanker-stream's GeminiDriver to emit an outbound `Envelope::Req` for `agy_trajectory_read`.
        // 4. Emits final assistant delta + result and exits.
        // Without the 0-client guard synthesizing NO_HOST_CLIENT, the driver stalls waiting for a host reply!
        let script = write_script(
            &dir,
            "fake-agy.sh",
            &format!(
                r#"#!/bin/sh
printf '%s\n' '{{"event":"init","conversation_id":"conv-detached-1","init":{{"model":"gemini-4-carbon-low"}}}}'
printf '%s\n' '{{"event":"step_update","step_update":{{"conversation_id":"conv-detached-1","step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"agy-start "}}}}'
while [ ! -f '{gate}' ]; do
  sleep 0.05
done
printf '%s\n' '{{"event":"step_update","step_update":{{"conversation_id":"conv-detached-1","step_index":2,"step_type":"unknown","state":"DONE"}}}}'
printf '%s\n' '{{"event":"step_update","step_update":{{"conversation_id":"conv-detached-1","step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"agy-after-cap"}}}}'
printf '%s\n' '{{"event":"result","result":{{"conversation_id":"conv-detached-1","status":"SUCCESS","response":"agy-start agy-after-cap"}}}}'
"#,
                gate = gate_file.display(),
            ),
        );

        let mut daemon = spawn_with(Spawn {
            args: vec!["--shared".into(), "--idle-timeout-ms".into(), "0".into()],
            dir: Some(dir.clone()),
            ..Spawn::default()
        });

        let mut client1 = daemon.authed();
        client1.send(&json!({
            "v": 1,
            "kind": "cmd",
            "id": "start-gem",
            "chatId": "chat-gem-detached",
            "turnId": "turn-gem-1",
            "command": {
                "type": "start_turn",
                "agent": "gemini",
                "prompt": "detached gemini test",
                "cwd": dir.to_string_lossy(),
                "binaryPath": script.to_string_lossy(),
                "agyHome": dir.to_string_lossy(),
                "keepAgyWarm": false,
                "permissionMode": "fullAccess"
            }
        }));

        // Wait for the initial delta (answering any capability req while connected),
        // then disconnect client1 so 0 clients are attached before opening the gate.
        loop {
            let frame = client1.recv().expect("initial gemini delta");
            if frame["kind"] == "req" {
                let req_id = frame["id"].as_str().unwrap();
                client1.send(&json!({
                    "v": 1,
                    "kind": "res",
                    "id": req_id,
                    "ok": true,
                    "result": {}
                }));
                continue;
            }
            if frame["kind"] == "event"
                && frame["event"]["type"] == "delta"
                && frame["event"]["text"] == "agy-start "
            {
                break;
            }
        }
        drop(client1);
        std::thread::sleep(Duration::from_millis(150));

        // Release gate while 0 clients are connected; the synthetic NO_HOST_CLIENT
        // must unblock the turn immediately (well under any 10-15s RPC timeout).
        let started = std::time::Instant::now();
        std::fs::write(&gate_file, "go").unwrap();

        std::thread::sleep(Duration::from_millis(300));
        let mut client2 = daemon.authed();
        assert!(
            common::wait_until(Duration::from_secs(3), || {
                let ls = client2.request(&rpc("ls-gem", "clankerd/list_sessions", json!({})));
                let sessions = ls["result"]["sessions"].as_array().unwrap();
                sessions
                    .iter()
                    .any(|s| s["chatId"] == "chat-gem-detached" && s["active"] == false)
            }),
            "detached Gemini turn hung instead of completing immediately after NO_HOST_CLIENT"
        );
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "detached agy_trajectory_read took too long ({:?}); expected immediate NO_HOST_CLIENT",
            started.elapsed()
        );

        let attach = client2.request(&rpc(
            "att-gem",
            "clankerd/attach_session",
            json!({ "chatId": "chat-gem-detached", "replay": true }),
        ));
        assert_eq!(attach["ok"], true, "{attach}");
        assert_eq!(attach["result"]["snapshot"]["completed"], true);
        let text = attach["result"]["snapshot"]["text"].as_str().unwrap();
        assert!(text.contains("agy-start "), "missing start text: {text:?}");
        assert!(
            text.contains("agy-after-cap"),
            "missing post-capability text: {text:?}"
        );

        assert_eq!(
            client2.request(&cmd("bye", json!({ "type": "shutdown" })))["ok"],
            true
        );
        daemon.expect_clean_exit(EXIT_TIMEOUT);
    }
}
