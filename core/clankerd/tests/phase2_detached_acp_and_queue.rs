//! End-to-end integration tests for Phase 2 background `clankerd` survival:
//! 1. Detached ACP turn: `clankerd` natively handles `fs/read_text_file`,
//!    `fs/write_text_file`, `terminal/create`, `terminal/wait_for_exit`,
//!    `terminal/output`, `terminal/release`, and rejects `../escape` with
//!    JSON-RPC `-32602` while 0 UI clients are attached, then persists the
//!    completed turn to `ChatStore`.
//! 2. Detached multi-turn queue advancement: `clanker/queue.sync` + disconnect ->
//!    turn 1 finishes -> `clankerd` auto-advances queued follow-up turns inheriting
//!    turn 1's `session_id`, persists all turns & emptied `turnQueue` to
//!    `<chatId>.json`, and reports `dispatchedIds` via `clanker/queue.get`.
//! 3. `pauseBefore: true` and error-on-turn-1 both pause the daemon queue without
//!    dispatching queued prompts and persist `turnQueue.paused = true` on disk.

mod common;

#[cfg(unix)]
mod unix_phase2 {
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    use serde_json::{json, Value};

    use crate::common::{self, auth_frame, cmd, spawn_with, Spawn, TOKEN};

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
    fn detached_acp_turn_serves_fs_and_terminal_natively_and_rejects_escape() {
        let dir = common::temp_dir("clankerd-phase2-acp");
        let ws = dir.join("workspace");
        let session_dir = dir.join("chats");
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::create_dir_all(&session_dir).unwrap();

        let outside_secret = dir.join("escape.txt");
        std::fs::write(&outside_secret, "TOP_SECRET_OUTSIDE").unwrap();
        std::fs::write(ws.join("input.txt"), "alpha\nbeta\ngamma\n").unwrap();

        let gate_file = dir.join("acp.gate");
        let chat_id = "chat-phase2-acp";
        let chat_path = session_dir.join(format!("{chat_id}.json"));

        let initial_chat = json!({
            "id": chat_id,
            "title": "Detached ACP Turn",
            "messages": [
                { "role": "user", "text": "Run ACP capabilities detached", "at": "2026-12-15T00:00:00Z" },
                { "role": "assistant", "text": "", "agent": "acp:mock", "inProgress": true }
            ]
        });
        std::fs::write(
            &chat_path,
            serde_json::to_vec_pretty(&initial_chat).unwrap(),
        )
        .unwrap();

        // Mock ACP v1 JSON-RPC agent over stdin/stdout (uses python3 stdlib).
        let mock_acp = write_script(
            &dir,
            "mock-acp.py",
            &format!(
                r#"#!/usr/bin/env python3
import json, os, sys, time

gate = {gate:?}
next_id = 100

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

def read_msg():
    line = sys.stdin.readline()
    if not line:
        return None
    return json.loads(line)

def call_host(method, params):
    global next_id
    rid = next_id
    next_id += 1
    send({{"jsonrpc": "2.0", "id": rid, "method": method, "params": params}})
    while True:
        msg = read_msg()
        if msg is None:
            raise RuntimeError("EOF waiting for host capability response")
        if msg.get("id") == rid:
            return msg

while True:
    msg = read_msg()
    if msg is None:
        break
    method = msg.get("method")
    rid = msg.get("id")

    if method == "initialize":
        send({{
            "jsonrpc": "2.0",
            "id": rid,
            "result": {{
                "protocolVersion": 1,
                "agentCapabilities": {{"loadSession": True}},
                "agentInfo": {{"name": "mock-acp", "version": "1.0.0"}}
            }}
        }})
    elif method == "session/new":
        send({{
            "jsonrpc": "2.0",
            "id": rid,
            "result": {{"sessionId": "acp-sess-42"}}
        }})
    elif method == "session/prompt":
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{
                "sessionId": "acp-sess-42",
                "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": "ACP_STARTED:"}}
                }}
            }}
        }})

        # Wait until client disconnects so every capability call runs with 0 UI clients attached.
        while not os.path.exists(gate):
            time.sleep(0.03)

        # 1. fs/read_text_file (line=2, limit=1 -> "beta")
        r_read = call_host("fs/read_text_file", {{"path": "input.txt", "line": 2, "limit": 1}})
        read_text = r_read.get("result", {{}}).get("content", "")

        # 2. fs/write_text_file (creates nested dir inside workspace)
        r_write = call_host("fs/write_text_file", {{
            "path": "out/written.txt",
            "content": "read=" + read_text
        }})
        write_ok = "error" not in r_write

        # 3. terminal/create -> wait_for_exit -> output -> release
        r_tc = call_host("terminal/create", {{
            "command": "sh",
            "args": ["-c", "printf 'TERM_OK_42'"]
        }})
        tid = r_tc["result"]["terminalId"]
        r_tw = call_host("terminal/wait_for_exit", {{"terminalId": tid}})
        exit_code = r_tw["result"]["exitCode"]
        r_to = call_host("terminal/output", {{"terminalId": tid}})
        term_out = r_to["result"]["output"]
        r_tr = call_host("terminal/release", {{"terminalId": tid}})
        rel_ok = "error" not in r_tr

        # 4. Path escape must be rejected with JSON-RPC -32602
        r_esc = call_host("fs/read_text_file", {{"path": "../escape.txt"}})
        esc_code = r_esc.get("error", {{}}).get("code")

        summary = f"read={{read_text}}|write={{write_ok}}|exit={{exit_code}}|term={{term_out}}|rel={{rel_ok}}|esc={{esc_code}}"
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{
                "sessionId": "acp-sess-42",
                "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": summary}}
                }}
            }}
        }})
        send({{
            "jsonrpc": "2.0",
            "id": rid,
            "result": {{"stopReason": "end_turn"}}
        }})
"#,
                gate = gate_file.to_string_lossy()
            ),
        );

        let mut daemon = spawn_with(Spawn {
            args: vec!["--shared".into(), "--idle-timeout-ms".into(), "0".into()],
            dir: Some(dir.clone()),
            ..Spawn::default()
        });

        let mut client1 = daemon.connect();
        let auth = client1.request(&auth_frame("auth-acp", TOKEN));
        assert_eq!(auth["ok"], true, "{auth}");
        assert_eq!(auth["result"]["acpHostCapabilities"], true);
        assert_eq!(auth["result"]["services"]["queue"], 1);

        client1.send(&json!({
            "v": 1,
            "kind": "cmd",
            "id": "start-acp-1",
            "chatId": chat_id,
            "turnId": "turn-acp-1",
            "command": {
                "type": "start_turn",
                "agent": "acp:mock",
                "prompt": "run detached acp capabilities",
                "cwd": ws.to_string_lossy(),
                "workspaceRoots": [ws.to_string_lossy()],
                "acpCommand": mock_acp.to_string_lossy(),
                "acpClientCapabilities": {
                    "fs": { "readTextFile": true, "writeTextFile": true },
                    "terminal": true
                },
                "sessionDir": session_dir.to_string_lossy()
            }
        }));

        // Wait until the agent emits its first chunk, then disconnect ALL UI clients.
        loop {
            let frame = client1.recv().expect("acp initial chunk");
            if frame["kind"] == "event"
                && frame["event"]["type"] == "delta"
                && frame["event"]["text"]
                    .as_str()
                    .is_some_and(|t| t.contains("ACP_STARTED:"))
            {
                break;
            }
        }
        drop(client1);

        // Let clankerd observe EOF on client1, then release the mock ACP gate.
        std::thread::sleep(Duration::from_millis(150));
        std::fs::write(&gate_file, "go").unwrap();

        // Wait for detached durable write-through to finalize <chatId>.json on disk.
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
            "detached ACP turn did not persist completion to ChatStore"
        );

        let written = std::fs::read_to_string(ws.join("out/written.txt"))
            .expect("fs/write_text_file must have created out/written.txt");
        assert_eq!(written, "read=beta");

        let saved: Value =
            serde_json::from_str(&std::fs::read_to_string(&chat_path).unwrap()).unwrap();
        let reply = saved["messages"][1]["text"].as_str().unwrap_or("");
        assert_eq!(
            reply,
            "ACP_STARTED:read=beta|write=True|exit=0|term=TERM_OK_42|rel=True|esc=-32602"
        );
        assert_eq!(saved["cliSessions"]["acp:mock"], "acp-sess-42");

        // Clean daemon shutdown.
        let mut client2 = daemon.authed();
        let shut = client2.request(&cmd("shut-acp", json!({ "type": "shutdown" })));
        assert_eq!(shut["ok"], true, "{shut}");
        daemon.expect_clean_exit(Duration::from_secs(15));
    }

    #[test]
    fn detached_queue_auto_advances_inherits_session_id_and_respects_pause_and_errors() {
        let dir = common::temp_dir("clankerd-phase2-queue");
        let session_dir = dir.join("chats");
        std::fs::create_dir_all(&session_dir).unwrap();
        let gate_file = dir.join("q1.gate");

        // Fake Claude CLI that parses --resume and the prompt argument, emits a session_id,
        // waits on gate_file only for the first turn (when prompt == "TURN_1"), and echoes
        // resume + prompt in its assistant response. When prompt == "TURN_ERR", emits an error.
        let fake_claude = write_script(
            &dir,
            "fake-claude-queue.sh",
            &format!(
                r#"#!/bin/sh
resume_val="none"
while [ $# -gt 0 ]; do
  case "$1" in
    --resume)
      resume_val="$2"
      shift 2
      ;;
    *)
      shift 1
      ;;
  esac
done

prompt_val=$(cat | tr -d '\r\n')

sid="sess-initial-777"
if [ "$resume_val" != "none" ]; then
  sid="$resume_val"
fi

if [ "$prompt_val" = "TURN_ERR" ]; then
  while [ ! -f '{gate}' ]; do
    sleep 0.03
  done
  printf 'fatal upstream error: 503 Service Unavailable\n' >&2
  exit 1
fi

printf '{{"type":"system","subtype":"init","session_id":"%s","model":"claude-sonnet-4-6"}}\n' "$sid"
printf '{{"type":"assistant","message":{{"model":"claude-sonnet-4-6","content":[{{"type":"text","text":"START:%s|resume=%s"}}]}}}}\n' "$prompt_val" "$resume_val"

if [ "$prompt_val" = "TURN_1" ] || [ "$prompt_val" = "TURN_PAUSE_1" ]; then
  while [ ! -f '{gate}' ]; do
    sleep 0.03
  done
fi

printf '{{"type":"assistant","message":{{"model":"claude-sonnet-4-6","content":[{{"type":"text","text":"|DONE"}}]}}}}\n'
printf '{{"type":"result","subtype":"success","session_id":"%s","is_error":false,"result":"ok"}}\n' "$sid"
"#,
                gate = gate_file.display()
            ),
        );

        let mut daemon = spawn_with(Spawn {
            args: vec!["--shared".into(), "--idle-timeout-ms".into(), "0".into()],
            dir: Some(dir.clone()),
            ..Spawn::default()
        });

        // ---- Case A: 2 queued follow-up turns advance while detached, inheriting session_id ----
        let chat_a = "chat-queue-advance";
        let chat_a_path = session_dir.join(format!("{chat_a}.json"));
        let initial_a = json!({
            "id": chat_a,
            "title": "Detached Queue Advance",
            "turnQueue": {
                "paused": false,
                "order": ["turn:q-second", "turn:q-first"],
                "turns": [
                    { "id": "q-first", "text": "FOLLOWUP_FIRST" },
                    { "id": "q-second", "text": "FOLLOWUP_SECOND" }
                ]
            },
            "messages": [
                { "role": "user", "text": "TURN_1", "at": "2026-12-15T00:00:00Z" },
                { "role": "assistant", "text": "", "agent": "claude", "inProgress": true }
            ]
        });
        std::fs::write(&chat_a_path, serde_json::to_vec_pretty(&initial_a).unwrap()).unwrap();

        let mut client1 = daemon.authed();

        // Sync 2 queued turns with explicit order ["turn:q-second", "turn:q-first"] so q-second runs first!
        let sync_res = client1.request(&rpc(
            "q-sync-a",
            "clanker/queue.sync",
            json!({
                "chatId": chat_a,
                "sessionDir": session_dir.to_string_lossy(),
                "paused": false,
                "order": ["turn:q-second", "turn:q-first"],
                "turns": [
                    {
                        "id": "q-first",
                        "text": "FOLLOWUP_FIRST",
                        "modelId": "claude-sonnet-4-6",
                        "pauseBefore": false,
                        "priority": false,
                        "editing": false,
                        "attachments": [],
                        "dispatch": {
                            "agent": "claude",
                            "model": "claude-sonnet-4-6",
                            "prompt": "FOLLOWUP_FIRST",
                            "cwd": dir.to_string_lossy(),
                            "permissionMode": "fullAccess",
                            "planMode": false,
                            "inheritSessionId": true,
                            "binaryPath": fake_claude.to_string_lossy()
                        }
                    },
                    {
                        "id": "q-second",
                        "text": "FOLLOWUP_SECOND",
                        "modelId": "claude-sonnet-4-6",
                        "pauseBefore": false,
                        "priority": false,
                        "editing": false,
                        "attachments": [],
                        "dispatch": {
                            "agent": "claude",
                            "model": "claude-sonnet-4-6",
                            "prompt": "FOLLOWUP_SECOND",
                            "cwd": dir.to_string_lossy(),
                            "permissionMode": "fullAccess",
                            "planMode": false,
                            "inheritSessionId": true,
                            "binaryPath": fake_claude.to_string_lossy()
                        }
                    }
                ]
            }),
        ));
        assert_eq!(sync_res["ok"], true, "{sync_res}");
        assert_eq!(sync_res["result"]["turns"].as_array().unwrap().len(), 2);

        // Start turn 1.
        client1.send(&json!({
            "v": 1,
            "kind": "cmd",
            "id": "start-q-1",
            "chatId": chat_a,
            "turnId": "turn-a-1",
            "command": {
                "type": "start_turn",
                "agent": "claude",
                "prompt": "TURN_1",
                "cwd": dir.to_string_lossy(),
                "binaryPath": fake_claude.to_string_lossy(),
                "permissionMode": "fullAccess",
                "sessionDir": session_dir.to_string_lossy()
            }
        }));

        // Wait until turn 1 has emitted its initial delta, then drop client1 (simulate VS Code close).
        loop {
            let frame = client1.recv().expect("turn 1 initial delta");
            if frame["kind"] == "event"
                && frame["event"]["type"] == "delta"
                && frame["event"]["text"]
                    .as_str()
                    .is_some_and(|t| t.contains("START:TURN_1"))
            {
                break;
            }
        }
        drop(client1);

        std::thread::sleep(Duration::from_millis(150));
        std::fs::write(&gate_file, "go").unwrap();

        // Wait until all 3 turns (6 messages total) are finalized on disk.
        assert!(
            common::wait_until(Duration::from_secs(20), || {
                let Ok(raw) = std::fs::read_to_string(&chat_a_path) else {
                    return false;
                };
                let Ok(val) = serde_json::from_str::<Value>(&raw) else {
                    return false;
                };
                val["messages"].as_array().is_some_and(|m| {
                    m.len() == 6
                        && m[1]["inProgress"] == false
                        && m[3]["inProgress"] == false
                        && m[5]["inProgress"] == false
                })
            }),
            "detached multi-turn queue did not persist all 3 turns to disk: {:?}",
            std::fs::read_to_string(&chat_a_path)
        );

        let saved_a: Value =
            serde_json::from_str(&std::fs::read_to_string(&chat_a_path).unwrap()).unwrap();
        let msgs = saved_a["messages"].as_array().unwrap();
        assert_eq!(msgs[0]["role"], "user");
        assert_eq!(msgs[0]["text"], "TURN_1");
        assert_eq!(msgs[1]["text"], "START:TURN_1|resume=none\n\n|DONE");
        // q-second was ranked ahead of q-first via order!
        assert_eq!(msgs[2]["role"], "user");
        assert_eq!(msgs[2]["text"], "FOLLOWUP_SECOND");
        assert_eq!(
            msgs[3]["text"],
            "START:FOLLOWUP_SECOND|resume=sess-initial-777\n\n|DONE"
        );
        assert_eq!(msgs[4]["role"], "user");
        assert_eq!(msgs[4]["text"], "FOLLOWUP_FIRST");
        assert_eq!(
            msgs[5]["text"],
            "START:FOLLOWUP_FIRST|resume=sess-initial-777\n\n|DONE"
        );
        assert_eq!(saved_a["turnQueue"]["turns"].as_array().unwrap().len(), 0);
        assert_eq!(saved_a["turnQueue"]["order"].as_array().unwrap().len(), 0);
        assert_eq!(saved_a["cliSessions"]["claude"], "sess-initial-777");

        // Reconnect and check clanker/queue.get reports both dispatchedIds.
        let mut client2 = daemon.authed();
        let get_a = client2.request(&rpc(
            "q-get-a",
            "clanker/queue.get",
            json!({ "chatId": chat_a }),
        ));
        assert_eq!(get_a["ok"], true, "{get_a}");
        assert_eq!(
            get_a["result"]["dispatchedIds"],
            json!(["q-second", "q-first"])
        );
        assert_eq!(get_a["result"]["turns"], json!([]));
        assert_eq!(get_a["result"]["activeQueueId"], Value::Null);

        // ---- Case B: pauseBefore=true pauses queue without dispatching ----
        let _ = std::fs::remove_file(&gate_file);
        let chat_b = "chat-queue-pause-before";
        let chat_b_path = session_dir.join(format!("{chat_b}.json"));
        let initial_b = json!({
            "id": chat_b,
            "turnQueue": {
                "paused": false,
                "order": ["turn:q-paused"],
                "turns": [{ "id": "q-paused", "text": "SHOULD_NOT_RUN" }]
            },
            "messages": [
                { "role": "user", "text": "TURN_PAUSE_1", "at": "2026-12-15T00:00:00Z" },
                { "role": "assistant", "text": "", "agent": "claude", "inProgress": true }
            ]
        });
        std::fs::write(&chat_b_path, serde_json::to_vec_pretty(&initial_b).unwrap()).unwrap();

        let sync_b = client2.request(&rpc(
            "q-sync-b",
            "clanker/queue.sync",
            json!({
                "chatId": chat_b,
                "sessionDir": session_dir.to_string_lossy(),
                "paused": false,
                "order": ["turn:q-paused"],
                "turns": [{
                    "id": "q-paused",
                    "text": "SHOULD_NOT_RUN",
                    "pauseBefore": true,
                    "dispatch": {
                        "agent": "claude",
                        "prompt": "SHOULD_NOT_RUN",
                        "cwd": dir.to_string_lossy(),
                        "binaryPath": fake_claude.to_string_lossy()
                    }
                }]
            }),
        ));
        assert_eq!(sync_b["ok"], true, "{sync_b}");

        client2.send(&json!({
            "v": 1,
            "kind": "cmd",
            "id": "start-b-1",
            "chatId": chat_b,
            "turnId": "turn-b-1",
            "command": {
                "type": "start_turn",
                "agent": "claude",
                "prompt": "TURN_PAUSE_1",
                "cwd": dir.to_string_lossy(),
                "binaryPath": fake_claude.to_string_lossy(),
                "permissionMode": "fullAccess",
                "sessionDir": session_dir.to_string_lossy()
            }
        }));
        loop {
            let frame = client2.recv().expect("turn b initial delta");
            if frame["kind"] == "event"
                && frame["event"]["type"] == "delta"
                && frame["event"]["text"]
                    .as_str()
                    .is_some_and(|t| t.contains("START:TURN_PAUSE_1"))
            {
                break;
            }
        }
        drop(client2);

        std::thread::sleep(Duration::from_millis(150));
        std::fs::write(&gate_file, "go").unwrap();

        assert!(
            common::wait_until(Duration::from_secs(15), || {
                let Ok(raw) = std::fs::read_to_string(&chat_b_path) else {
                    return false;
                };
                let Ok(val) = serde_json::from_str::<Value>(&raw) else {
                    return false;
                };
                val["messages"][1]["inProgress"] == false && val["turnQueue"]["paused"] == true
            }),
            "pauseBefore did not pause queue on disk: {:?}",
            std::fs::read_to_string(&chat_b_path)
        );
        let saved_b: Value =
            serde_json::from_str(&std::fs::read_to_string(&chat_b_path).unwrap()).unwrap();
        assert_eq!(saved_b["messages"].as_array().unwrap().len(), 2);

        let mut client3 = daemon.authed();
        let get_b = client3.request(&rpc(
            "q-get-b",
            "clanker/queue.get",
            json!({ "chatId": chat_b }),
        ));
        assert_eq!(get_b["result"]["paused"], true);
        assert_eq!(get_b["result"]["dispatchedIds"], json!([]));
        assert_eq!(get_b["result"]["turns"].as_array().unwrap().len(), 1);

        // ---- Case C: Error on turn 1 pauses queue without dispatching ----
        let _ = std::fs::remove_file(&gate_file);
        let chat_c = "chat-queue-error-pauses";
        let chat_c_path = session_dir.join(format!("{chat_c}.json"));
        let initial_c = json!({
            "id": chat_c,
            "turnQueue": {
                "paused": false,
                "order": ["turn:q-after-err"],
                "turns": [{ "id": "q-after-err", "text": "NEVER_AFTER_ERROR" }]
            },
            "messages": [
                { "role": "user", "text": "TURN_ERR", "at": "2026-12-15T00:00:00Z" },
                { "role": "assistant", "text": "", "agent": "claude", "inProgress": true }
            ]
        });
        std::fs::write(&chat_c_path, serde_json::to_vec_pretty(&initial_c).unwrap()).unwrap();

        let sync_c = client3.request(&rpc(
            "q-sync-c",
            "clanker/queue.sync",
            json!({
                "chatId": chat_c,
                "sessionDir": session_dir.to_string_lossy(),
                "paused": false,
                "order": ["turn:q-after-err"],
                "turns": [{
                    "id": "q-after-err",
                    "text": "NEVER_AFTER_ERROR",
                    "pauseBefore": false,
                    "dispatch": {
                        "agent": "claude",
                        "prompt": "NEVER_AFTER_ERROR",
                        "cwd": dir.to_string_lossy(),
                        "binaryPath": fake_claude.to_string_lossy()
                    }
                }]
            }),
        ));
        assert_eq!(sync_c["ok"], true, "{sync_c}");

        let start_c_res = client3.request(&json!({
            "v": 1,
            "kind": "cmd",
            "id": "start-c-1",
            "chatId": chat_c,
            "turnId": "turn-c-1",
            "command": {
                "type": "start_turn",
                "agent": "claude",
                "prompt": "TURN_ERR",
                "cwd": dir.to_string_lossy(),
                "binaryPath": fake_claude.to_string_lossy(),
                "permissionMode": "fullAccess",
                "attempt": 3,
                "sessionDir": session_dir.to_string_lossy()
            }
        }));
        assert_eq!(start_c_res["ok"], true, "{start_c_res}");
        drop(client3);

        std::thread::sleep(Duration::from_millis(150));
        std::fs::write(&gate_file, "go").unwrap();

        assert!(
            common::wait_until(Duration::from_secs(15), || {
                let Ok(raw) = std::fs::read_to_string(&chat_c_path) else {
                    return false;
                };
                let Ok(val) = serde_json::from_str::<Value>(&raw) else {
                    return false;
                };
                val["messages"][1]["inProgress"] == false && val["turnQueue"]["paused"] == true
            }),
            "error on turn 1 did not pause queue on disk: {:?}",
            std::fs::read_to_string(&chat_c_path)
        );
        let saved_c: Value =
            serde_json::from_str(&std::fs::read_to_string(&chat_c_path).unwrap()).unwrap();
        assert_eq!(saved_c["messages"].as_array().unwrap().len(), 2);

        let mut client4 = daemon.authed();
        let get_c = client4.request(&rpc(
            "q-get-c",
            "clanker/queue.get",
            json!({ "chatId": chat_c }),
        ));
        assert_eq!(get_c["result"]["paused"], true);
        assert_eq!(get_c["result"]["dispatchedIds"], json!([]));
        assert_eq!(get_c["result"]["turns"].as_array().unwrap().len(), 1);

        // Verify clanker/queue.clear empties the queue cleanly.
        let cleared = client4.request(&rpc(
            "q-clear-c",
            "clanker/queue.clear",
            json!({ "chatId": chat_c }),
        ));
        assert_eq!(cleared["ok"], true, "{cleared}");
        assert_eq!(cleared["result"]["turns"], json!([]));
        assert_eq!(cleared["result"]["paused"], false);

        let shut = client4.request(&cmd("shut-q", json!({ "type": "shutdown" })));
        assert_eq!(shut["ok"], true, "{shut}");
        daemon.expect_clean_exit(Duration::from_secs(15));
    }
}
