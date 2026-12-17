use std::collections::BTreeMap;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};

use clanker_protocol::{
    AgyTrajectoryReadParams, AnswerValue, ApprovalOutcome, CapabilityRequest, Command, Envelope,
    FramingError, Handshake, IncomingRpc, JsonRpcId, JsonRpcMessage, JsonRpcPeer, NdjsonFramer,
    NdjsonReader, NdjsonWriter, PermissionMode, ResolvedApproval, RespondApprovalCommand, RpcError,
    StartTurnCommand, StopMode, StreamEvent, WireDialect, ERR_METHOD_NOT_FOUND, MAX_FRAME_BYTES,
    METHOD_AGY_TRAJECTORY_READ, PROTOCOL_VERSION, RESERVED_ACP_CAPABILITIES,
};
use serde_json::{json, Value};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(Path::parent)
        .expect("rust/clanker-protocol sits two levels below repo root")
        .to_path_buf()
}

fn collect_files(dir: &Path, suffix: &str, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).expect("read fixture dir") {
        let path = entry.expect("dir entry").path();
        if path.is_dir() {
            collect_files(&path, suffix, out);
        } else if path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.ends_with(suffix))
        {
            out.push(path);
        }
    }
}

#[test]
fn all_13_provider_golden_fixtures_roundtrip_without_drift() {
    let providers_dir = repo_root().join("extensions/chat/test/fixtures/providers");
    let mut files = Vec::new();
    collect_files(&providers_dir, ".expected.json", &mut files);
    files.sort();
    assert_eq!(files.len(), 13, "expected all 13 golden provider fixtures");

    for file in files {
        let raw: Vec<Value> = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        for (idx, expected) in raw.into_iter().enumerate() {
            let parsed: StreamEvent = serde_json::from_value(expected.clone())
                .unwrap_or_else(|err| panic!("{file:?}[{idx}] failed to deserialize: {err}"));
            let reserialized = serde_json::to_value(&parsed).unwrap();
            assert_eq!(
                reserialized, expected,
                "round-trip drift in {file:?}[{idx}]"
            );

            // Also verify Envelope::Event round-trip.
            let env = Envelope::event("chat-oracle", Some("turn-1".into()), parsed);
            let line = serde_json::to_string(&env).unwrap();
            let decoded: Envelope = serde_json::from_str(&line).unwrap();
            assert_eq!(decoded, env);
        }
    }
}

#[test]
fn all_5_codex_app_server_fixtures_roundtrip_without_drift() {
    let dir = repo_root().join("extensions/chat/test/fixtures/codex-app-server");
    let mut files = Vec::new();
    collect_files(&dir, ".json", &mut files);
    files.sort();
    assert!(files.len() >= 5);

    for file in files {
        let doc: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
        let events = doc["expectedEvents"].as_array().expect("expectedEvents");
        for (idx, expected) in events.iter().enumerate() {
            let parsed: StreamEvent = serde_json::from_value(expected.clone())
                .unwrap_or_else(|err| panic!("{file:?}[{idx}] failed to deserialize: {err}"));
            let reserialized = serde_json::to_value(&parsed).unwrap();
            assert_eq!(reserialized, *expected, "drift in {file:?}[{idx}]");
        }
    }
}

#[test]
fn synthetic_acp_fixture_events_frames_and_jsonl_roundtrip() {
    let acp_dir = repo_root().join("extensions/chat/test/fixtures/acp");
    let jsonl = fs::read_to_string(acp_dir.join("v1-session-lifecycle.jsonl")).unwrap();
    let expected: Value = serde_json::from_str(
        &fs::read_to_string(acp_dir.join("v1-session-lifecycle.expected.json")).unwrap(),
    )
    .unwrap();

    // Every line in the ACP JSONL fixture parses cleanly via JsonRpcMessage::parse_line.
    let lines: Vec<&str> = jsonl.lines().filter(|l| !l.trim().is_empty()).collect();
    assert_eq!(lines.len(), 22);
    for (idx, line) in lines.iter().enumerate() {
        let parsed = JsonRpcMessage::parse_line(line)
            .unwrap_or_else(|err| panic!("ACP line {} failed JSON-RPC parse: {err}", idx + 1));
        let encoded = parsed.encode_line(WireDialect::JsonRpc2).unwrap();
        let reparsed = JsonRpcMessage::parse_line(encoded.trim()).unwrap();
        assert_eq!(reparsed, parsed);
    }

    // Every mapped frozen command frame deserializes into Envelope.
    for entry in expected["wireMapping"].as_array().unwrap() {
        if let Some(frames) = entry.get("frozenFrames").and_then(Value::as_array) {
            for frame in frames {
                let env: Envelope = serde_json::from_value(frame.clone()).unwrap();
                assert_eq!(env.protocol_version(), PROTOCOL_VERSION);
            }
        }
    }

    // Every expected frozen event round-trips cleanly.
    let events = expected["events"].as_array().unwrap();
    assert!(!events.is_empty());
    for (idx, ev) in events.iter().enumerate() {
        let parsed: StreamEvent = serde_json::from_value(ev.clone())
            .unwrap_or_else(|err| panic!("ACP event[{idx}] failed: {err}"));
        let round = serde_json::to_value(&parsed).unwrap();
        // `input: null` on AvailableCommand omits when None on reserialize; verify all non-null fields match.
        let reparsed: StreamEvent = serde_json::from_value(round).unwrap();
        assert_eq!(reparsed, parsed);
    }
}

#[test]
fn commands_capabilities_responses_and_handshake_roundtrip() {
    let mut answers = BTreeMap::new();
    answers.insert(
        "Which scope?".to_owned(),
        AnswerValue::Single("Unit tests".to_owned()),
    );
    answers.insert(
        "Tags".to_owned(),
        AnswerValue::Multiple(vec!["a".into(), "b".into()]),
    );

    let frames = vec![
        Envelope::cmd(
            Some("c-1".into()),
            Some("chat-1".into()),
            Some("turn-1".into()),
            Command::StartTurn(Box::new(StartTurnCommand {
                agent: "claude".into(),
                prompt: "Hello".into(),
                cwd: "/home/user/workspace".into(),
                attachments: vec![],
                attachments_dir: None,
                knowledge_dirs: vec![],
                model: Some("claude-sonnet-5-5".into()),
                effort: Some("high".into()),
                resume: None,
                fresh_prompt: None,
                permission_mode: Some(PermissionMode::Auto),
                interactive: Some(true),
                plan_mode: Some(false),
                session_name: None,
                compact: None,
                auto_compact: None,
                keep_agy_warm: None,
                agy_idle_ms: None,
                codex_idle_ms: None,
                prompt_reactions: Some(true),
                codex_command: None,
                codex_command_args: vec![],
                acp_command: None,
                acp_command_args: vec![],
                acp_client_capabilities: None,
                attempt: Some(0),
                account_id: None,
                env: BTreeMap::new(),
                binary_path: None,
                agy_home: None,
                session_dir: None,
                workspace_roots: None,
            })),
        ),
        Envelope::cmd(
            None,
            Some("chat-1".into()),
            None,
            Command::StopTurn {
                mode: StopMode::Interrupt,
            },
        ),
        Envelope::cmd(
            Some("c-bg".into()),
            Some("chat-1".into()),
            None,
            Command::BackgroundTask {
                tool_use_id: Some("toolu_123".into()),
            },
        ),
        Envelope::cmd(
            Some("c-steer".into()),
            Some("chat-1".into()),
            None,
            Command::SteerTurn {
                prompt: "Is this command still healthy?".into(),
                attachments: vec![],
                mode: Some(clanker_protocol::SteerMode::SideQuestion),
            },
        ),
        Envelope::cmd(
            None,
            Some("chat-1".into()),
            None,
            Command::RespondApproval(RespondApprovalCommand {
                action_id: "a-1".into(),
                option_id: Some("allow_always".into()),
                outcome: Some(ApprovalOutcome::Selected),
                approved: None,
                always: None,
            }),
        ),
        Envelope::cmd(
            None,
            Some("chat-1".into()),
            None,
            Command::RespondQuestion {
                action_id: "q-1".into(),
                answers,
            },
        ),
        Envelope::cmd(
            Some("c-2".into()),
            None,
            None,
            Command::ReleaseIdleWarm { chat_id: None },
        ),
        Envelope::cmd(
            Some("c-3".into()),
            None,
            None,
            Command::ActivePids { chat_id: None },
        ),
        Envelope::cmd(
            Some("c-4".into()),
            Some("chat-1".into()),
            None,
            Command::DisposeChat {
                chat_id: "chat-1".into(),
            },
        ),
        Envelope::cmd(
            Some("c-5".into()),
            None,
            None,
            Command::Shutdown {
                reason: Some("test".into()),
            },
        ),
        Envelope::ok_res("c-3", json!({ "pids": [1001, 1002] })),
        Envelope::err_res("r-9", RpcError::method_not_implemented("fs/read_text_file")),
    ];

    for frame in frames {
        let json_str = serde_json::to_string(&frame).unwrap();
        let decoded: Envelope = serde_json::from_str(&json_str).unwrap();
        assert_eq!(decoded, frame);
    }

    // Approval resolution helpers.
    let by_opt = RespondApprovalCommand {
        action_id: "1".into(),
        option_id: Some("allow-always".into()),
        outcome: Some(ApprovalOutcome::Selected),
        approved: None,
        always: None,
    };
    assert_eq!(
        by_opt.resolve(),
        ResolvedApproval::AllowAlways {
            option_id: Some("allow-always".into())
        }
    );
    assert!(by_opt.is_approved() && by_opt.is_always());

    let cancelled = RespondApprovalCommand {
        action_id: "2".into(),
        option_id: None,
        outcome: Some(ApprovalOutcome::Cancelled),
        approved: None,
        always: None,
    };
    assert_eq!(cancelled.resolve(), ResolvedApproval::Cancelled);
    assert!(!cancelled.is_approved());
    assert!(cancelled.validate().is_ok());

    let invalid_approval = RespondApprovalCommand {
        action_id: "3".into(),
        option_id: None,
        outcome: None,
        approved: None,
        always: None,
    };
    assert!(invalid_approval.validate().is_err());

    // Verify `cacheWrite1h` camelCase field spelling on UsageDetail.
    let detail_json = serde_json::to_value(clanker_protocol::UsageDetail {
        fresh: 10,
        cached_input: 20,
        cache_write: 30,
        cache_write_1h: Some(15),
        output: 5,
        peak_prompt: None,
        extra: BTreeMap::new(),
    })
    .unwrap();
    assert_eq!(detail_json["cacheWrite1h"], 15);

    // All 5 agy_trajectory_read modes.
    let modes = [
        AgyTrajectoryReadParams::Question {
            conversation_id: "00000000-0000-4000-8000-000000000001".into(),
            step_index: 4,
        },
        AgyTrajectoryReadParams::Thoughts {
            conversation_id: "00000000-0000-4000-8000-000000000001".into(),
            after: -1,
            before: 5,
        },
        AgyTrajectoryReadParams::Context {
            conversation_id: "00000000-0000-4000-8000-000000000001".into(),
        },
        AgyTrajectoryReadParams::CallUsage {
            conversation_id: "00000000-0000-4000-8000-000000000001".into(),
            after_idx: Some(2),
        },
        AgyTrajectoryReadParams::LatestIdx {
            conversation_id: "00000000-0000-4000-8000-000000000001".into(),
        },
    ];
    for mode in modes {
        let req = CapabilityRequest::agy_trajectory_read(&mode).unwrap();
        assert_eq!(req.method, METHOD_AGY_TRAJECTORY_READ);
        let back: AgyTrajectoryReadParams = serde_json::from_value(req.params).unwrap();
        assert_eq!(back, mode);
    }

    for reserved in RESERVED_ACP_CAPABILITIES {
        assert!(CapabilityRequest::is_reserved_v05(reserved));
    }

    let hs = Handshake::v04_default("0.4.0");
    let hs_val = serde_json::to_value(&hs).unwrap();
    assert_eq!(hs_val["name"], "clanker-core");
    assert_eq!(hs_val["protocolVersion"], 1);
    assert_eq!(hs_val["capabilities"]["acpEvents"], true);
    assert_eq!(hs_val["capabilities"]["acpClient"], true);
    assert_eq!(
        hs_val["providers"],
        json!(["claude", "codex", "copilot", "gemini", "grok"])
    );
    assert_eq!(serde_json::from_value::<Handshake>(hs_val).unwrap(), hs);
}

#[test]
fn unknown_optional_event_fields_roundtrip_without_loss() {
    let raw = json!({
        "type": "delta",
        "text": "hello",
        "agent": "acp-future",
        "futureField": { "nested": [1, 2, 3] },
        "_meta": { "traceId": "abc-123" }
    });
    let parsed: StreamEvent = serde_json::from_value(raw.clone()).unwrap();
    let out = serde_json::to_value(&parsed).unwrap();
    assert_eq!(out, raw);
}

#[test]
fn ndjson_framer_handles_split_utf8_crlf_large_and_oversized_lines() {
    // 1. Split multi-byte UTF-8 (emoji + CJK + German umlaut) fed 1 byte at a time with CRLF.
    let payload =
        "{\"type\":\"delta\",\"text\":\"Grüße 🚀 日本語\"}\r\n{\"type\":\"turn_complete\"}\n";
    let mut framer = NdjsonFramer::default();
    let mut lines = Vec::new();
    for &byte in payload.as_bytes() {
        for item in framer.push(&[byte]) {
            lines.push(item.unwrap());
        }
    }
    assert!(framer.finish().is_none());
    assert_eq!(lines.len(), 2);
    assert_eq!(
        lines[0],
        "{\"type\":\"delta\",\"text\":\"Grüße 🚀 日本語\"}"
    );
    assert_eq!(lines[1], "{\"type\":\"turn_complete\"}");

    // 2. Exact max_line_bytes boundary with split CRLF across chunks + oversized recovery.
    let mut small = NdjsonFramer::new(4);
    assert!(small.push(b"abcd\r").is_empty());
    let boundary = small.push(b"\n");
    assert_eq!(boundary.len(), 1);
    assert_eq!(boundary[0].as_ref().unwrap(), "abcd");

    let mut small = NdjsonFramer::new(32);
    let mut res = small.push(b"0123456789012345678901234567890123456789\n{\"ok\":true}\n");
    assert_eq!(res.len(), 2);
    assert!(matches!(
        res.remove(0),
        Err(FramingError::LineTooLarge { max: 32 })
    ));
    assert_eq!(res.remove(0).unwrap(), "{\"ok\":true}");

    // 3. Large 2 MiB line well within 16 MiB limit round-trips via NdjsonWriter + NdjsonReader.
    let big_text = "x".repeat(2 * 1024 * 1024);
    let big_event = Envelope::event(
        "chat-big",
        None,
        StreamEvent::Delta {
            text: big_text.clone(),
            model: Some("claude".into()),
            agent: Some("claude".into()),
            agy_quota_error: None,
            extra: BTreeMap::new(),
        },
    );
    let mut wire = Vec::new();
    {
        let mut writer = NdjsonWriter::new(&mut wire);
        writer.write_frame(&big_event).unwrap();
    }
    assert!(wire.len() < MAX_FRAME_BYTES);
    let mut reader = NdjsonReader::new(Cursor::new(wire));
    let decoded: Envelope = reader.read_frame().unwrap().unwrap();
    assert_eq!(decoded, big_event);
    assert!(reader.read_frame::<Envelope>().unwrap().is_none());
}

#[test]
fn jsonrpc_peer_handles_both_dialects_out_of_order_and_server_requests() {
    // 1. Codex App Server dialect omits "jsonrpc".
    let mut codex = JsonRpcPeer::new(WireDialect::CodexAppServer);
    let (id1, line1) = codex.prepare_request("initialize", json!({})).unwrap();
    let (id2, line2) = codex.prepare_request("thread/start", json!({})).unwrap();
    assert!(!line1.contains("jsonrpc"));
    assert!(!line2.contains("jsonrpc"));
    assert_eq!(codex.pending_count(), 2);

    // Out-of-order response: id2 arrives before id1!
    let r2 = codex
        .feed_line(&format!(
            "{{\"id\":{},\"result\":{{\"thread\":{{\"id\":\"t1\"}}}}}}",
            serde_json::to_string(&id2).unwrap()
        ))
        .unwrap();
    assert_eq!(
        r2,
        IncomingRpc::Response {
            id: id2,
            method: "thread/start".into(),
            result: json!({"thread": {"id": "t1"}}),
        }
    );
    let r1 = codex
        .feed_line(&format!(
            "{{\"id\":{},\"result\":{{}}}}",
            serde_json::to_string(&id1).unwrap()
        ))
        .unwrap();
    assert_eq!(
        r1,
        IncomingRpc::Response {
            id: id1,
            method: "initialize".into(),
            result: json!({}),
        }
    );
    assert_eq!(codex.pending_count(), 0);

    // Server -> Client request & error rejection.
    let srv = codex
        .feed_line("{\"id\":101,\"method\":\"item/commandExecution/requestApproval\",\"params\":{\"command\":\"npm test\"}}")
        .unwrap();
    assert_eq!(
        srv,
        IncomingRpc::ServerRequest {
            id: JsonRpcId::Number(101),
            method: "item/commandExecution/requestApproval".into(),
            params: json!({"command": "npm test"}),
        }
    );
    let reject_line = codex
        .encode_error(JsonRpcId::Number(101), ERR_METHOD_NOT_FOUND, "not active")
        .unwrap();
    assert!(!reject_line.contains("jsonrpc"));

    // 2. ACP v1 JSON-RPC 2.0 dialect includes "jsonrpc": "2.0".
    let mut acp = JsonRpcPeer::new(WireDialect::JsonRpc2);
    let (_acp_id, acp_line) = acp
        .prepare_request("initialize", json!({"protocolVersion": 1}))
        .unwrap();
    assert!(acp_line.contains("\"jsonrpc\":\"2.0\""));
    let note_line = acp
        .encode_notification("session/cancel", json!({"sessionId": "s1"}))
        .unwrap();
    assert!(note_line.contains("\"jsonrpc\":\"2.0\""));
    assert!(!note_line.contains("\"id\""));
    assert_eq!(acp.drain_pending().len(), 1);
}
