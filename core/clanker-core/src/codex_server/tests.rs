use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use clanker_protocol::{
    AnswerValue, PermissionMode, RespondApprovalCommand, StartTurnCommand, ERR_METHOD_NOT_FOUND,
};
use clanker_stream::codex::CODEX_CONTINUE;
use clanker_stream::common::driver::{
    DriverAction, DriverFinish, DriverTurnRequest, ProviderDriver,
};
use serde_json::{json, Value};

use super::*;

fn fixtures_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../extensions/chat/test/fixtures/codex-app-server")
}

fn make_turn_request(cwd: &str, turn: &Value) -> DriverTurnRequest {
    let permission_mode = turn
        .get("permissionMode")
        .and_then(|v| serde_json::from_value::<PermissionMode>(v.clone()).ok());
    let attachments: Vec<String> = turn
        .get("attachments")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToOwned::to_owned)
                .collect()
        })
        .unwrap_or_default();
    DriverTurnRequest {
        chat_id: "chat-fixture".to_owned(),
        turn_id: None,
        cmd: StartTurnCommand {
            agent: "codex".to_owned(),
            prompt: turn
                .get("prompt")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned(),
            cwd: cwd.to_owned(),
            attachments,
            attachments_dir: None,
            knowledge_dirs: Vec::new(),
            model: turn
                .get("model")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            effort: turn
                .get("effort")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            resume: turn
                .get("resume")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            fresh_prompt: turn
                .get("freshPrompt")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            permission_mode,
            interactive: turn.get("interactive").and_then(Value::as_bool),
            plan_mode: None,
            session_name: None,
            compact: None,
            auto_compact: None,
            keep_agy_warm: None,
            agy_idle_ms: None,
            codex_idle_ms: turn.get("codexIdleMs").and_then(Value::as_u64),
            prompt_reactions: None,
            codex_command: turn
                .get("codexCommand")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            codex_command_args: Vec::new(),
            acp_command: None,
            acp_command_args: Vec::new(),
            acp_client_capabilities: None,
            attempt: turn
                .get("attempt")
                .and_then(Value::as_u64)
                .map(|n| n as u32),
            account_id: turn
                .get("accountId")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
            env: BTreeMap::new(),
            binary_path: Some("codex-fixture".to_owned()),
            agy_home: None,
            session_dir: None,
            workspace_roots: None,
        },
    }
}

fn assert_subset_match(actual: &Value, expected: &Value, path_label: &str) {
    match expected {
        Value::Object(exp_map) => {
            let act_map = actual
                .as_object()
                .unwrap_or_else(|| panic!("expected object at {path_label}, got {actual}"));
            for (k, exp_v) in exp_map {
                let act_v = act_map.get(k).unwrap_or(&Value::Null);
                let next_path = if path_label.is_empty() {
                    k.clone()
                } else {
                    format!("{path_label}.{k}")
                };
                assert_subset_match(act_v, exp_v, &next_path);
            }
        }
        Value::Array(exp_arr) => {
            let act_arr = actual
                .as_array()
                .unwrap_or_else(|| panic!("expected array at {path_label}, got {actual}"));
            assert_eq!(
                act_arr.len(),
                exp_arr.len(),
                "array length mismatch at {path_label}"
            );
            for (i, (a, e)) in act_arr.iter().zip(exp_arr.iter()).enumerate() {
                assert_subset_match(a, e, &format!("{path_label}[{i}]"));
            }
        }
        other => {
            assert_eq!(actual, other, "mismatch at {path_label}");
        }
    }
}

struct TestHarness {
    driver: CodexAppServerDriver,
    inbox: Vec<Value>,
    method_order: Vec<String>,
    events: Vec<Value>,
    retries: Vec<(u64, DriverTurnRequest)>,
    kills: usize,
    spawns: usize,
}

impl TestHarness {
    fn new(options: CodexServerOptions) -> Self {
        Self {
            driver: CodexAppServerDriver::new(options),
            inbox: Vec::new(),
            method_order: Vec::new(),
            events: Vec::new(),
            retries: Vec::new(),
            kills: 0,
            spawns: 0,
        }
    }

    fn collect(&mut self, actions: Vec<DriverAction>) {
        for action in actions {
            match action {
                DriverAction::Emit(ev) => {
                    self.events
                        .push(serde_json::to_value(&ev).expect("serialize StreamEvent"));
                }
                DriverAction::WriteStdin(line) => {
                    assert!(
                        line.ends_with('\n'),
                        "outbound JSONL must end with newline: {line:?}"
                    );
                    for part in line.lines().filter(|l| !l.trim().is_empty()) {
                        let msg: Value = serde_json::from_str(part).expect("valid outbound JSON");
                        assert!(
                            msg.get("jsonrpc").is_none(),
                            "Codex app-server JSONL must omit `jsonrpc`: {part}"
                        );
                        if let Some(m) = msg.get("method").and_then(Value::as_str) {
                            self.method_order.push(m.to_owned());
                        }
                        self.inbox.push(msg);
                    }
                }
                DriverAction::ScheduleRetry { delay_ms, request } => {
                    self.retries.push((delay_ms, *request));
                }
                DriverAction::KillChild => {
                    self.kills += 1;
                }
                DriverAction::Spawn(_) => {
                    self.spawns += 1;
                }
                DriverAction::CloseStdin
                | DriverAction::ArmIdleWarm { .. }
                | DriverAction::SendJsonRpc(_)
                | DriverAction::RequestCapability { .. } => {}
            }
        }
    }

    fn take_matching(&mut self, pred: impl Fn(&Value) -> bool, label: &str) -> Value {
        let pos = self.inbox.iter().position(&pred).unwrap_or_else(|| {
            panic!("expected client message `{label}`, inbox: {:?}", self.inbox)
        });
        self.inbox.remove(pos)
    }

    fn send_server_json(&mut self, msg: &Value) {
        let line = serde_json::to_string(msg).expect("serialize server msg");
        let actions = self.driver.feed_stdout(&line);
        self.collect(actions);
    }
}

fn replay_app_server_fixture(file_name: &str) {
    let raw = fs::read_to_string(fixtures_dir().join(file_name)).expect("read app-server fixture");
    let fixture: Value = serde_json::from_str(&raw).expect("parse fixture json");
    let engine_opts = fixture.get("engineOptions");
    let interactive = engine_opts
        .and_then(|o| o.get("interactive"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let permission_mode = engine_opts
        .and_then(|o| o.get("permissionMode"))
        .and_then(|v| serde_json::from_value::<PermissionMode>(v.clone()).ok());

    let cwd = "/tmp/clanker-codex-fixture";
    let mut h = TestHarness::new(CodexServerOptions {
        cwd: cwd.to_owned(),
        interactive,
        permission_mode,
        codex_idle_ms: 0,
        binary_path: Some("codex-fixture".to_owned()),
    });

    let mut held: HashMap<String, Value> = HashMap::new();
    let mut event_cursor = 0usize;

    for step in fixture["steps"].as_array().expect("steps array") {
        let action = step["action"].as_str().expect("step.action");
        match action {
            "start_turn" => {
                let req = make_turn_request(cwd, &step["turn"]);
                let actions = h.driver.start_turn(&req).expect("start_turn");
                h.collect(actions);
            }
            "expect_request" => {
                let method = step["method"].as_str().expect("method");
                let msg = h.take_matching(
                    |m| {
                        m.get("method").and_then(Value::as_str) == Some(method)
                            && m.get("id").is_some()
                    },
                    &format!("request {method}"),
                );
                if let Some(params_match) = step.get("paramsMatch") {
                    assert_subset_match(
                        msg.get("params").unwrap_or(&Value::Null),
                        params_match,
                        &format!("{method}.params"),
                    );
                }
                if let Some(hold_key) = step.get("holdAs").and_then(Value::as_str) {
                    held.insert(hold_key.to_owned(), msg["id"].clone());
                } else {
                    let reply = step.get("reply").cloned().unwrap_or_else(|| json!({}));
                    h.send_server_json(&json!({ "id": msg["id"], "result": reply }));
                }
            }
            "expect_notification" => {
                let method = step["method"].as_str().expect("method");
                let msg = h.take_matching(
                    |m| {
                        m.get("method").and_then(Value::as_str) == Some(method)
                            && m.get("id").is_none()
                    },
                    &format!("notification {method}"),
                );
                if let Some(params_match) = step.get("paramsMatch") {
                    assert_subset_match(
                        msg.get("params").unwrap_or(&Value::Null),
                        params_match,
                        &format!("{method}.params"),
                    );
                }
            }
            "expect_response" => {
                let target_id = step["id"].to_string();
                let target_id_trimmed = target_id.trim_matches('"').to_owned();
                let msg = h.take_matching(
                    |m| {
                        m.get("method").is_none()
                            && m.get("id").is_some_and(|id| {
                                id.to_string().trim_matches('"') == target_id_trimmed
                            })
                    },
                    &format!("response id={target_id_trimmed}"),
                );
                if let Some(expected_result) = step.get("result") {
                    assert_eq!(
                        msg.get("result").unwrap_or(&Value::Null),
                        expected_result,
                        "response result mismatch for id={target_id_trimmed}"
                    );
                }
                if let Some(err_pat) = step.get("errorMessageMatch").and_then(Value::as_str) {
                    let err_msg = msg
                        .pointer("/error/message")
                        .and_then(Value::as_str)
                        .expect("expected JSON-RPC error message");
                    assert!(
                        err_msg
                            .to_ascii_lowercase()
                            .contains(&err_pat.to_ascii_lowercase()),
                        "expected error `{err_msg}` to match `{err_pat}`"
                    );
                    assert_eq!(
                        msg.pointer("/error/code").and_then(Value::as_i64),
                        Some(ERR_METHOD_NOT_FOUND)
                    );
                }
            }
            "assert_no_request" => {
                let method = step["method"].as_str().expect("method");
                let premature = h
                    .inbox
                    .iter()
                    .find(|m| m.get("method").and_then(Value::as_str) == Some(method));
                assert!(
                    premature.is_none(),
                    "unexpected premature request {method}: {premature:?}"
                );
            }
            "reply_held" => {
                let key = step["key"].as_str().expect("key");
                let id = held
                    .remove(key)
                    .unwrap_or_else(|| panic!("unknown held request key {key}"));
                let reply = step.get("reply").cloned().unwrap_or_else(|| json!({}));
                h.send_server_json(&json!({ "id": id, "result": reply }));
            }
            "server_notify" => {
                h.send_server_json(&json!({
                    "method": step["method"],
                    "params": step.get("params").cloned().unwrap_or_else(|| json!({}))
                }));
            }
            "server_request" => {
                h.send_server_json(&json!({
                    "id": step["id"],
                    "method": step["method"],
                    "params": step.get("params").cloned().unwrap_or_else(|| json!({}))
                }));
            }
            "respond_approval" => {
                let cmd = RespondApprovalCommand {
                    action_id: step["actionId"].as_str().expect("actionId").to_owned(),
                    option_id: None,
                    outcome: None,
                    approved: Some(step["approved"].as_bool().unwrap_or(false)),
                    always: Some(step.get("always").and_then(Value::as_bool).unwrap_or(false)),
                };
                let actions = h.driver.respond_approval(&cmd).expect("respond_approval");
                h.collect(actions);
            }
            "respond_question" => {
                let action_id = step["actionId"].as_str().expect("actionId");
                let mut answers = BTreeMap::new();
                for (k, v) in step["answers"].as_object().expect("answers obj") {
                    let av: AnswerValue = serde_json::from_value(v.clone()).expect("AnswerValue");
                    answers.insert(k.clone(), av);
                }
                let actions = h
                    .driver
                    .respond_question(action_id, &answers)
                    .expect("respond_question");
                h.collect(actions);
            }
            "interrupt" => {
                let actions = h.driver.cancel(true);
                h.collect(actions);
            }
            "wait_event" => {
                let ev_type = step["type"].as_str().expect("wait_event.type");
                let match_obj = step.get("match").and_then(Value::as_object);
                let found = h.events[event_cursor..].iter().position(|ev| {
                    if ev.get("type").and_then(Value::as_str) != Some(ev_type) {
                        return false;
                    }
                    match match_obj {
                        None => true,
                        Some(m) => m.iter().all(|(k, v)| ev.get(k) == Some(v)),
                    }
                });
                let idx = found.unwrap_or_else(|| {
                    panic!(
                        "did not observe expected event `{ev_type}` ({match_obj:?}); events so far: {:?}",
                        h.events
                    )
                });
                event_cursor += idx + 1;
            }
            other => panic!("unknown fixture step action: {other}"),
        }
    }

    let expected_order: Vec<String> = fixture["expectedRequestOrder"]
        .as_array()
        .expect("expectedRequestOrder")
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        h.method_order, expected_order,
        "request order mismatch for {file_name}"
    );
    assert_eq!(
        Value::Array(h.events),
        fixture["expectedEvents"],
        "events mismatch for {file_name}"
    );
}

#[test]
fn fixture_01_init_and_persistent_thread() {
    replay_app_server_fixture("01-init-and-persistent-thread.json");
}

#[test]
fn fixture_02_tool_approval_and_question() {
    replay_app_server_fixture("02-tool-approval-and-question.json");
}

#[test]
fn fixture_03_interrupt_barrier() {
    replay_app_server_fixture("03-interrupt-barrier.json");
}

#[test]
fn fixture_04_retired_turn_filtering() {
    replay_app_server_fixture("04-retired-turn-filtering.json");
}

#[test]
fn fixture_05_reused_turn_and_errors() {
    replay_app_server_fixture("05-reused-turn-and-errors.json");
}

fn boot_ready_harness(interactive: bool, permission_mode: Option<PermissionMode>) -> TestHarness {
    let mut h = TestHarness::new(CodexServerOptions {
        cwd: "/tmp/ws".to_owned(),
        interactive,
        permission_mode,
        codex_idle_ms: 0,
        binary_path: Some("codex".to_owned()),
    });
    let req = make_turn_request(
        "/tmp/ws",
        &json!({ "prompt": "boot", "model": "gpt-6.1-sol" }),
    );
    let actions = h.driver.start_turn(&req).unwrap();
    h.collect(actions);
    let init = h.take_matching(|m| m["method"] == "initialize", "init");
    h.send_server_json(&json!({ "id": init["id"], "result": {} }));
    let _ = h.take_matching(|m| m["method"] == "initialized", "initialized");
    let ts = h.take_matching(|m| m["method"] == "thread/start", "thread/start");
    h.send_server_json(&json!({ "id": ts["id"], "result": { "thread": { "id": "t-1" } } }));
    let turn = h.take_matching(|m| m["method"] == "turn/start", "turn/start");
    h.send_server_json(&json!({ "id": turn["id"], "result": { "turn": { "id": "boot-turn" } } }));
    h.send_server_json(&json!({
        "method": "turn/completed",
        "params": { "threadId": "t-1", "turn": { "id": "boot-turn", "status": "completed" } }
    }));
    h.events.clear();
    h.method_order.clear();
    h
}

#[test]
fn missing_session_fallback_emits_context_reset_and_uses_fresh_prompt() {
    let mut h = TestHarness::new(CodexServerOptions {
        cwd: "/tmp/ws".to_owned(),
        interactive: true,
        permission_mode: Some(PermissionMode::Ask),
        codex_idle_ms: 0,
        binary_path: Some("codex".to_owned()),
    });
    let req = make_turn_request(
        "/tmp/ws",
        &json!({
            "prompt": "Continue work",
            "resume": "gone-thread",
            "freshPrompt": "Full handoff prompt",
            "model": "gpt-6.1-sol"
        }),
    );
    let actions = h.driver.start_turn(&req).unwrap();
    h.collect(actions);

    let init = h.take_matching(|m| m["method"] == "initialize", "initialize");
    h.send_server_json(&json!({ "id": init["id"], "result": {} }));
    let _ = h.take_matching(|m| m["method"] == "initialized", "initialized");

    let resume = h.take_matching(|m| m["method"] == "thread/resume", "thread/resume");
    assert_eq!(resume["params"]["threadId"], "gone-thread");
    h.send_server_json(&json!({
        "id": resume["id"],
        "error": { "code": -32000, "message": "Missing session for thread" }
    }));

    assert!(h
        .events
        .iter()
        .any(|e| e["type"] == "context_reset" && e["kind"] == "resume"));
    let start = h.take_matching(|m| m["method"] == "thread/start", "thread/start");
    h.send_server_json(&json!({ "id": start["id"], "result": { "thread": { "id": "fresh-1" } } }));
    let turn = h.take_matching(|m| m["method"] == "turn/start", "turn/start");
    assert_eq!(turn["params"]["threadId"], "fresh-1");
    assert_eq!(turn["params"]["input"][0]["text"], "Full handoff prompt");
}

#[test]
fn account_switch_disposes_previous_server_and_reinitializes() {
    let mut h = boot_ready_harness(true, Some(PermissionMode::FullAccess));
    assert_eq!(h.spawns, 1);
    assert_eq!(h.kills, 0);

    let req = make_turn_request(
        "/tmp/ws",
        &json!({ "prompt": "hi", "accountId": "acct-2", "model": "gpt-6.1-sol" }),
    );
    let actions = h.driver.start_turn(&req).unwrap();
    h.collect(actions);
    assert_eq!(h.kills, 1);
    assert_eq!(h.spawns, 2);
    assert_eq!(h.method_order, vec!["initialize"]);
}

#[test]
fn all_12_native_commands_and_secret_redaction_and_capability_filter() {
    let methods: HashSet<String> = [
        "review/start",
        "thread/goal/get",
        "thread/goal/set",
        "thread/goal/clear",
        "model/list",
    ]
    .into_iter()
    .map(ToOwned::to_owned)
    .collect();
    let names: Vec<&str> = commands_for_methods(&methods)
        .into_iter()
        .map(|(n, _)| n)
        .collect();
    assert_eq!(names, vec!["review", "goal", "model"]);

    let mut h = boot_ready_harness(true, Some(PermissionMode::FullAccess));

    // 1. /review (uncommitted changes)
    let actions = h
        .driver
        .start_turn(&make_turn_request(
            "/tmp/ws",
            &json!({ "prompt": "", "codexCommand": "review", "resume": "t-1" }),
        ))
        .unwrap();
    h.collect(actions);
    let rev = h.take_matching(|m| m["method"] == "review/start", "review/start");
    assert_eq!(
        rev["params"]["target"],
        json!({ "type": "uncommittedChanges" })
    );
    h.send_server_json(&json!({ "id": rev["id"], "result": { "turn": { "id": "rev-1" } } }));
    h.send_server_json(&json!({
        "method": "turn/completed",
        "params": { "threadId": "t-1", "turn": { "id": "rev-1", "status": "completed" } }
    }));

    // 2. /goal set, get, clear
    for (prompt, expected_method) in [
        ("Ship v0.4", "thread/goal/set"),
        ("", "thread/goal/get"),
        ("clear", "thread/goal/clear"),
    ] {
        let actions = h
            .driver
            .start_turn(&make_turn_request(
                "/tmp/ws",
                &json!({ "prompt": prompt, "codexCommand": "goal", "resume": "t-1" }),
            ))
            .unwrap();
        h.collect(actions);
        let req = h.take_matching(|m| m["method"] == expected_method, expected_method);
        h.send_server_json(&json!({ "id": req["id"], "result": { "ok": true } }));
    }

    // 3. /status aggregates 3 parallel RPCs and redacts secret keys
    h.events.clear();
    let actions = h
        .driver
        .start_turn(&make_turn_request(
            "/tmp/ws",
            &json!({ "prompt": "", "codexCommand": "status", "resume": "t-1" }),
        ))
        .unwrap();
    h.collect(actions);
    let g = h.take_matching(|m| m["method"] == "thread/goal/get", "goal");
    let u = h.take_matching(|m| m["method"] == "account/usage/read", "usage");
    let rl = h.take_matching(|m| m["method"] == "account/rateLimits/read", "rateLimits");
    h.send_server_json(&json!({ "id": rl["id"], "result": { "remaining": 90 } }));
    h.send_server_json(&json!({ "id": g["id"], "result": { "goal": "Ship" } }));
    h.send_server_json(
        &json!({ "id": u["id"], "result": { "access_token": "secret-val", "used": 10 } }),
    );
    let delta_text = h.events.iter().find(|e| e["type"] == "delta").unwrap()["text"]
        .as_str()
        .unwrap();
    assert!(delta_text.contains("[redacted]"));
    assert!(!delta_text.contains("secret-val"));
    assert!(delta_text.contains("\"goal\": \"Ship\""));

    // 4. /usage (2-step sequential)
    h.events.clear();
    let actions = h
        .driver
        .start_turn(&make_turn_request(
            "/tmp/ws",
            &json!({ "prompt": "", "codexCommand": "usage", "resume": "t-1" }),
        ))
        .unwrap();
    h.collect(actions);
    let u = h.take_matching(|m| m["method"] == "account/usage/read", "usage");
    h.send_server_json(&json!({ "id": u["id"], "result": { "tokens": 42 } }));
    let rl = h.take_matching(|m| m["method"] == "account/rateLimits/read", "rateLimits");
    h.send_server_json(&json!({ "id": rl["id"], "result": { "ok": true } }));
    assert!(h.events.iter().any(|e| e["type"] == "turn_complete"));

    // 5. All single-call commands: model, skills, mcp, hooks, plugins, apps, permissions, experimental
    for (cmd, rpc) in [
        ("model", "model/list"),
        ("skills", "skills/list"),
        ("mcp", "mcpServerStatus/list"),
        ("hooks", "hooks/list"),
        ("plugins", "plugin/list"),
        ("apps", "app/list"),
        ("permissions", "permissionProfile/list"),
        ("experimental", "experimentalFeature/list"),
    ] {
        let actions = h
            .driver
            .start_turn(&make_turn_request(
                "/tmp/ws",
                &json!({ "prompt": "", "codexCommand": cmd, "resume": "t-1" }),
            ))
            .unwrap();
        h.collect(actions);
        let req = h.take_matching(|m| m["method"] == rpc, rpc);
        h.send_server_json(&json!({ "id": req["id"], "result": { "items": [] } }));
    }
}

#[test]
fn method_specific_approval_responses_and_unsupported_request_rejection() {
    let mut h = boot_ready_harness(true, Some(PermissionMode::Ask));
    let actions = h
        .driver
        .start_turn(&make_turn_request(
            "/tmp/ws",
            &json!({ "prompt": "approve all", "resume": "t-1" }),
        ))
        .unwrap();
    h.collect(actions);
    let ts = h.take_matching(|m| m["method"] == "turn/start", "turn/start");
    h.send_server_json(&json!({ "id": ts["id"], "result": { "turn": { "id": "t-app" } } }));

    // Unsupported server request -> -32601
    h.send_server_json(&json!({ "id": 500, "method": "unknown/method", "params": {} }));
    let err = h.take_matching(|m| m["id"] == 500, "unknown err");
    assert_eq!(err["error"]["code"], ERR_METHOD_NOT_FOUND);

    // 1. execCommandApproval: approved_for_session, approved, denied
    h.send_server_json(&json!({
        "id": 501,
        "method": "execCommandApproval",
        "params": { "threadId": "t-1", "turnId": "t-app", "command": "ls" }
    }));
    let a = h
        .driver
        .respond_approval(&RespondApprovalCommand {
            action_id: "501".into(),
            option_id: None,
            outcome: None,
            approved: Some(true),
            always: Some(true),
        })
        .unwrap();
    h.collect(a);
    assert_eq!(
        h.take_matching(|m| m["id"] == 501, "501")["result"],
        json!({ "decision": "approved_for_session" })
    );

    h.send_server_json(&json!({
        "id": 502,
        "method": "applyPatchApproval",
        "params": { "threadId": "t-1", "turnId": "t-app", "grantRoot": "a.rs" }
    }));
    let a = h
        .driver
        .respond_approval(&RespondApprovalCommand {
            action_id: "502".into(),
            option_id: None,
            outcome: None,
            approved: Some(false),
            always: Some(false),
        })
        .unwrap();
    h.collect(a);
    assert_eq!(
        h.take_matching(|m| m["id"] == 502, "502")["result"],
        json!({ "decision": { "denied": { "rejection": "The user declined this action in the chat window." } } })
    );

    // 2. mcpServer/elicitation/request
    h.send_server_json(&json!({
        "id": 503,
        "method": "mcpServer/elicitation/request",
        "params": { "threadId": "t-1", "turnId": "t-app", "serverName": "jira" }
    }));
    let a = h
        .driver
        .respond_approval(&RespondApprovalCommand {
            action_id: "503".into(),
            option_id: Some("allow_once".into()),
            outcome: None,
            approved: None,
            always: None,
        })
        .unwrap();
    h.collect(a);
    assert_eq!(
        h.take_matching(|m| m["id"] == 503, "503")["result"],
        json!({ "action": "accept" })
    );

    // 3. item/permissions/requestApproval
    h.send_server_json(&json!({
        "id": 504,
        "method": "item/permissions/requestApproval",
        "params": { "threadId": "t-1", "turnId": "t-app", "permissions": { "network": true } }
    }));
    let a = h
        .driver
        .respond_approval(&RespondApprovalCommand {
            action_id: "504".into(),
            option_id: None,
            outcome: None,
            approved: Some(true),
            always: Some(true),
        })
        .unwrap();
    h.collect(a);
    assert_eq!(
        h.take_matching(|m| m["id"] == 504, "504")["result"],
        json!({ "permissions": { "network": true }, "scope": "session" })
    );
}

#[test]
fn writer_lock_waits_5s_with_single_notice_and_stop_cancels_without_interrupt() {
    let mut h = TestHarness::new(CodexServerOptions {
        cwd: "/tmp/ws".to_owned(),
        interactive: true,
        permission_mode: Some(PermissionMode::Ask),
        codex_idle_ms: 0,
        binary_path: Some("codex".to_owned()),
    });
    let req = make_turn_request(
        "/tmp/ws",
        &json!({
            "prompt": "Original task",
            "resume": "shared-thread",
            "model": "gpt-6.1-sol",
            "effort": "medium"
        }),
    );
    let actions = h.driver.start_turn(&req).unwrap();
    h.collect(actions);
    let init = h.take_matching(|m| m["method"] == "initialize", "init");
    h.send_server_json(&json!({ "id": init["id"], "result": {} }));
    let _ = h.take_matching(|m| m["method"] == "initialized", "initialized");

    let r1 = h.take_matching(|m| m["method"] == "thread/resume", "r1");
    h.send_server_json(&json!({
        "id": r1["id"],
        "error": { "code": -32000, "message": "thread shared-thread already has an active writer" }
    }));
    assert_eq!(h.retries.len(), 1);
    assert_eq!(h.retries[0].0, 5_000);
    assert_eq!(
        h.events
            .iter()
            .filter(|e| e["type"] == "notice" && e["kind"] != "codex_writer_wait")
            .count(),
        1
    );

    let wait = h
        .events
        .iter()
        .find(|e| e["kind"] == "codex_writer_wait")
        .unwrap()["wait"]
        .clone();
    assert_eq!(
        wait["retryAt"].as_u64().unwrap() - wait["since"].as_u64().unwrap(),
        5_000
    );

    // Second attempt while still locked emits NO duplicate notice.
    let retry_req = h.retries.pop().unwrap().1;
    let actions = h.driver.start_turn(&retry_req).unwrap();
    h.collect(actions);
    let r2 = h.take_matching(|m| m["method"] == "thread/resume", "r2");
    h.send_server_json(&json!({
        "id": r2["id"],
        "error": { "code": -32000, "message": "thread shared-thread already has an active writer" }
    }));
    assert_eq!(
        h.events
            .iter()
            .filter(|e| e["type"] == "notice" && e["kind"] != "codex_writer_wait")
            .count(),
        1,
        "waiting notice emitted only once"
    );

    let waiting: Vec<_> = h
        .events
        .iter()
        .filter(|e| e["kind"] == "codex_writer_wait")
        .collect();
    assert_eq!(waiting.len(), 2);
    assert_eq!(waiting[1]["wait"]["since"], wait["since"]);

    // Stop cancels waiting send without ever calling turn/interrupt!
    let actions = h.driver.cancel(true);
    h.collect(actions);
    assert!(!h.method_order.iter().any(|m| m == "turn/interrupt"));
    assert_eq!(h.events.last().unwrap()["interrupted"], true);
    assert!(h
        .events
        .iter()
        .rev()
        .find(|e| e["kind"] == "codex_writer_wait")
        .unwrap()["wait"]
        .is_null());

    // When writer lock later clears, retry succeeds and sends original prompt without forking.
    h.retries.clear();
    let actions = h.driver.start_turn(&req).unwrap();
    h.collect(actions);
    let r3 = h.take_matching(|m| m["method"] == "thread/resume", "r3");
    h.send_server_json(&json!({
        "id": r3["id"],
        "result": { "thread": { "id": "shared-thread" } }
    }));
    let ts = h.take_matching(|m| m["method"] == "turn/start", "ts");
    assert_eq!(ts["params"]["threadId"], "shared-thread");
    assert_eq!(ts["params"]["input"][0]["text"], "Original task");
    assert_eq!(ts["params"]["model"], "gpt-6.1-sol");
    assert_eq!(ts["params"]["effort"], "medium");
    assert_eq!(ts["params"]["approvalPolicy"], "on-request");
}

#[test]
fn transient_errors_emit_upstream_error_after_retry_budget_exhausted() {
    let mut h = boot_ready_harness(true, Some(PermissionMode::FullAccess));
    let req = make_turn_request(
        "/tmp/ws",
        &json!({
            "prompt": "Do task",
            "model": "gpt-6.1-sol",
            "resume": "t-1",
            "attempt": 2
        }),
    );
    let actions = h.driver.start_turn(&req).unwrap();
    h.collect(actions);
    let ts = h.take_matching(|m| m["method"] == "turn/start", "ts");
    h.send_server_json(&json!({ "id": ts["id"], "result": { "turn": { "id": "cap-1" } } }));
    h.send_server_json(&json!({
        "method": "item/agentMessage/delta",
        "params": { "threadId": "t-1", "turnId": "cap-1", "delta": "Saved work." }
    }));
    h.send_server_json(&json!({
        "method": "turn/completed",
        "params": {
            "threadId": "t-1",
            "turn": {
                "id": "cap-1",
                "status": "failed",
                "error": { "message": "Selected model is at capacity." }
            }
        }
    }));
    assert!(h.retries.is_empty(), "must not schedule retry past budget");
    assert_eq!(
        h.events
            .iter()
            .filter(|e| e["type"] == "upstream_error")
            .count(),
        1
    );
    assert_eq!(
        h.events
            .iter()
            .filter(|e| e["type"] == "turn_complete")
            .count(),
        1
    );
}

#[test]
fn bounded_partial_turn_recovery_preserves_usage_and_turn_base_and_stops_at_cap() {
    let mut h = boot_ready_harness(true, Some(PermissionMode::Ask));
    let req = make_turn_request(
        "/tmp/ws",
        &json!({
            "prompt": "Original task with side effects",
            "model": "gpt-6.1-sol",
            "effort": "medium",
            "resume": "t-1"
        }),
    );
    let actions = h.driver.start_turn(&req).unwrap();
    h.collect(actions);
    let ts1 = h.take_matching(|m| m["method"] == "turn/start", "ts1");
    h.send_server_json(&json!({ "id": ts1["id"], "result": { "turn": { "id": "p-1" } } }));

    // Partial output + first usage update
    h.send_server_json(&json!({
        "method": "item/agentMessage/delta",
        "params": { "threadId": "t-1", "turnId": "p-1", "delta": "I did part one." }
    }));
    h.send_server_json(&json!({
        "method": "thread/tokenUsage/updated",
        "params": {
            "threadId": "t-1",
            "turnId": "p-1",
            "tokenUsage": {
                "total": { "inputTokens": 1000, "cachedInputTokens": 100, "outputTokens": 100, "totalTokens": 1100 },
                "last": { "inputTokens": 100, "cachedInputTokens": 50, "outputTokens": 10, "totalTokens": 110 }
            }
        }
    }));

    // Attempt 1 fails with serverOverloaded -> schedules 2s retry with CODEX_CONTINUE
    h.send_server_json(&json!({
        "method": "turn/completed",
        "params": {
            "threadId": "t-1",
            "turn": { "id": "p-1", "status": "failed", "error": { "message": "Busy", "codexErrorInfo": "serverOverloaded" } }
        }
    }));
    assert_eq!(h.retries.len(), 1);
    let (delay1, retry1) = h.retries.pop().unwrap();
    assert_eq!(delay1, 2_000);
    assert_eq!(retry1.cmd.prompt, CODEX_CONTINUE);
    assert_eq!(retry1.cmd.attempt, Some(1));
    assert_eq!(retry1.cmd.resume.as_deref(), Some("t-1"));

    // Run attempt 2
    let actions = h.driver.start_turn(&retry1).unwrap();
    h.collect(actions);
    let ts2 = h.take_matching(|m| m["method"] == "turn/start", "ts2");
    assert_eq!(ts2["params"]["input"][0]["text"], CODEX_CONTINUE);
    h.send_server_json(&json!({ "id": ts2["id"], "result": { "turn": { "id": "p-2" } } }));

    // Second usage update preserves codexTurnBase=(900, 50, 90) and updates peakPrompt=300
    h.send_server_json(&json!({
        "method": "thread/tokenUsage/updated",
        "params": {
            "threadId": "t-1",
            "turnId": "p-2",
            "tokenUsage": {
                "total": { "inputTokens": 1300, "cachedInputTokens": 250, "outputTokens": 130, "totalTokens": 1430 },
                "last": { "inputTokens": 300, "cachedInputTokens": 150, "outputTokens": 30, "totalTokens": 330 }
            }
        }
    }));

    // Attempt 2 fails with workspace routing discovery failed -> schedules 4s retry
    h.send_server_json(&json!({
        "method": "turn/completed",
        "params": {
            "threadId": "t-1",
            "turn": { "id": "p-2", "status": "failed", "error": { "message": "workspace routing discovery failed" } }
        }
    }));
    let (delay2, retry2) = h.retries.pop().unwrap();
    assert_eq!(delay2, 4_000);
    assert_eq!(retry2.cmd.attempt, Some(2));

    // Attempt 3 succeeds and preserves totalTokens=550 & usage & `\n\n` paragraph break!
    let actions = h.driver.start_turn(&retry2).unwrap();
    h.collect(actions);
    let ts3 = h.take_matching(|m| m["method"] == "turn/start", "ts3");
    h.send_server_json(&json!({ "id": ts3["id"], "result": { "turn": { "id": "p-3" } } }));
    h.send_server_json(&json!({
        "method": "thread/tokenUsage/updated",
        "params": {
            "threadId": "t-1",
            "turnId": "p-3",
            "tokenUsage": {
                "total": { "inputTokens": 1400, "cachedInputTokens": 300, "outputTokens": 140, "totalTokens": 1540 },
                "last": { "inputTokens": 100, "cachedInputTokens": 50, "outputTokens": 10, "totalTokens": 110 }
            }
        }
    }));
    h.send_server_json(&json!({
        "method": "item/agentMessage/delta",
        "params": { "threadId": "t-1", "turnId": "p-3", "delta": "Done." }
    }));
    h.send_server_json(&json!({
        "method": "turn/completed",
        "params": { "threadId": "t-1", "turn": { "id": "p-3", "status": "completed" } }
    }));

    let deltas: Vec<&str> = h
        .events
        .iter()
        .filter(|e| e["type"] == "delta")
        .map(|e| e["text"].as_str().unwrap())
        .collect();
    assert_eq!(deltas, vec!["I did part one.", "\n\nDone."]);

    let done = h.events.last().unwrap();
    assert_eq!(done["type"], "turn_complete");
    assert_eq!(done["totalTokens"], 550);
    assert_eq!(
        done["usage"],
        json!({
            "fresh": 250,
            "cachedInput": 250,
            "cacheWrite": 0,
            "output": 50,
            "peakPrompt": 300
        })
    );
}

#[test]
fn retired_turns_cap_at_64_and_compaction_announces_once_and_split_bytes_and_exit() {
    let mut h = boot_ready_harness(true, Some(PermissionMode::FullAccess));

    // Retire 70 turns -> capped at 64 FIFO
    for i in 0..70 {
        h.driver.retire_turn(Some(&format!("old-{i}")));
    }
    assert_eq!(h.driver.retired_turn_count(), 64);
    assert!(!h.driver.is_retired_turn("old-0"));
    assert!(h.driver.is_retired_turn("old-69"));

    // Start a turn, feed split UTF-8 bytes through JsonRpcPeer::feed_bytes, test native compaction once
    let actions = h
        .driver
        .start_turn(&make_turn_request(
            "/tmp/ws",
            &json!({ "prompt": "compact", "resume": "t-1" }),
        ))
        .unwrap();
    h.collect(actions);
    let ts = h.take_matching(|m| m["method"] == "turn/start", "ts");
    let reply_line = format!(
        "{}\n",
        json!({ "id": ts["id"], "result": { "turn": { "id": "c-1" } } })
    );
    let mid = reply_line.len() / 2;
    let a1 = h.driver.feed_stdout_bytes(&reply_line.as_bytes()[..mid]);
    h.collect(a1);
    let a2 = h.driver.feed_stdout_bytes(&reply_line.as_bytes()[mid..]);
    h.collect(a2);
    assert_eq!(h.driver.active_turn_id(), Some("c-1"));

    h.send_server_json(&json!({
        "method": "item/started",
        "params": { "threadId": "t-1", "turnId": "c-1", "item": { "type": "contextCompaction", "id": "cc-1" } }
    }));
    h.send_server_json(&json!({
        "method": "thread/compacted",
        "params": { "threadId": "t-1", "turnId": "c-1" }
    }));
    assert_eq!(
        h.events
            .iter()
            .filter(|e| e["type"] == "context_reset" && e["kind"] == "native")
            .count(),
        1
    );

    // Unexpected child exit surfaces stderr crash detail and finishes active turn
    let d_actions = h.driver.feed_stderr(
        "Error: Cannot find module '@openai/codex-linux'\n    at Object.<anonymous> (cli.js:1:1)",
    );
    h.collect(d_actions);
    let fin_actions = h.driver.finish(DriverFinish {
        exit_code: Some(1),
        signal: None,
    });
    h.collect(fin_actions);
    let err_delta = h
        .events
        .iter()
        .rev()
        .find(|e| e["type"] == "delta")
        .unwrap()["text"]
        .as_str()
        .unwrap();
    assert!(err_delta.contains("Codex App Server exited with code 1"));
    assert!(err_delta.contains("Cannot find module"));
    assert_eq!(h.events.last().unwrap()["type"], "turn_complete");
}

#[test]
fn steer_turn_sends_native_codex_turn_steer_without_interrupting() {
    let mut h = boot_ready_harness(true, Some(PermissionMode::FullAccess));
    let req = make_turn_request(
        "/tmp/ws",
        &json!({
            "prompt": "Run full benchmark",
            "model": "gpt-6.1-sol",
            "resume": "t-1"
        }),
    );
    let actions = h.driver.start_turn(&req).unwrap();
    h.collect(actions);
    let ts = h.take_matching(|m| m["method"] == "turn/start", "ts");
    h.send_server_json(&json!({ "id": ts["id"], "result": { "turn": { "id": "turn-live-1" } } }));

    let steer_actions = h
        .driver
        .steer_turn(
            "Keep running, also save a summary CSV",
            &[],
            clanker_protocol::SteerMode::Steer,
        )
        .unwrap();
    h.collect(steer_actions);
    let steer_req = h.take_matching(|m| m["method"] == "turn/steer", "turn/steer");
    assert_eq!(steer_req["params"]["threadId"], "t-1");
    assert_eq!(steer_req["params"]["expectedTurnId"], "turn-live-1");
    assert_eq!(
        steer_req["params"]["input"][0]["text"],
        "Keep running, also save a summary CSV"
    );
    assert!(!h.method_order.iter().any(|m| m == "turn/interrupt"));
    assert!(h.driver.is_active());

    h.send_server_json(&json!({ "id": steer_req["id"], "result": { "turnId": "turn-live-1" } }));
    assert!(h.driver.is_active());
}

#[test]
fn writer_lock_on_turn_start_retries_same_prompt_until_one_acceptance() {
    let mut h = boot_ready_harness(true, Some(PermissionMode::Ask));
    let req = make_turn_request(
        "/tmp/ws",
        &json!({
            "prompt": "Same fixture prompt",
            "resume": "shared-thread",
            "model": "gpt-6.1-sol"
        }),
    );
    let mut scheduled = req;
    for attempt in 0..3 {
        let actions = h.driver.start_turn(&scheduled).unwrap();
        h.collect(actions);
        let resume = h.take_matching(|m| m["method"] == "thread/resume", "resumed");
        h.send_server_json(&json!({
            "id": resume["id"],
            "result": { "thread": { "id": "shared-thread" } }
        }));
        let start = h.take_matching(|m| m["method"] == "turn/start", "start");
        assert_eq!(start["params"]["threadId"], "shared-thread");
        assert_eq!(start["params"]["input"][0]["text"], "Same fixture prompt");
        if attempt < 2 {
            h.send_server_json(&json!({
                "id": start["id"],
                "error": { "code": -32000, "message": "thread shared-thread already has an active writer" }
            }));
            assert_eq!(h.retries.len(), 1);
            scheduled = h.retries.pop().unwrap().1;
        } else {
            h.send_server_json(&json!({
                "id": start["id"], "result": { "turn": { "id": "accepted-once" } }
            }));
        }
    }
    assert!(h.retries.is_empty());
    assert!(!h.method_order.iter().any(|m| m == "turn/interrupt"));
    let waits: Vec<_> = h
        .events
        .iter()
        .filter(|e| e["kind"] == "codex_writer_wait")
        .collect();
    assert_eq!(waits.len(), 3);
    assert_eq!(waits[0]["wait"]["since"], waits[1]["wait"]["since"]);
    assert!(waits[2]["wait"].is_null());
    assert_eq!(
        h.events
            .iter()
            .filter(|e| e["type"] == "notice" && e["kind"] != "codex_writer_wait")
            .count(),
        1
    );
}

#[test]
fn explicit_stop_arms_owned_server_expiry_but_retry_and_replacement_do_not() {
    let mut h = boot_ready_harness(true, Some(PermissionMode::Ask));
    let req = make_turn_request(
        "/tmp/ws",
        &json!({
            "prompt": "Synthetic task", "resume": "t-1", "codexIdleMs": 250
        }),
    );
    let actions = h.driver.start_turn(&req).unwrap();
    h.collect(actions);
    let start = h.take_matching(|m| m["method"] == "turn/start", "start");
    h.send_server_json(&json!({ "id": start["id"], "result": { "turn": { "id": "owned-turn" } } }));
    let actions = h.driver.cancel(true);
    assert!(actions
        .iter()
        .any(|a| matches!(a, DriverAction::ArmIdleWarm { idle_ms: 250 })));
    h.collect(actions);
    let interrupt = h.take_matching(|m| m["method"] == "turn/interrupt", "owned interrupt");
    assert_eq!(interrupt["params"]["turnId"], "owned-turn");
    assert!(
        h.driver.cancel(true).is_empty(),
        "repeated Stop must not postpone expiry"
    );
    h.send_server_json(&json!({ "id": interrupt["id"], "result": {} }));
    let actions = h.driver.start_turn(&req).unwrap();
    h.collect(actions);
    let start = h.take_matching(|m| m["method"] == "turn/start", "start");
    h.send_server_json(&json!({ "id": start["id"], "error": { "code": -32000, "message": "thread already has an active writer" } }));
    let (_, retry) = h.retries.pop().unwrap();
    let actions = h.driver.start_turn(&retry).unwrap();
    assert!(!actions
        .iter()
        .any(|a| matches!(a, DriverAction::ArmIdleWarm { .. })));
    h.collect(actions);
    let resume = h.take_matching(|m| m["method"] == "thread/resume", "retry resume");
    h.send_server_json(&json!({ "id": resume["id"], "error": { "code": -32000, "message": "thread already has an active writer" } }));
    let actions = h.driver.cancel(false);
    assert!(actions
        .iter()
        .any(|a| matches!(a, DriverAction::ArmIdleWarm { idle_ms: 250 })));
    h.collect(actions);
    assert_eq!(
        h.method_order
            .iter()
            .filter(|m| *m == "turn/interrupt")
            .count(),
        1
    );
    assert_eq!(h.kills, 0);
}

#[test]
fn lock_on_warm_thread_without_explicit_resume_retries_that_thread() {
    let mut h = boot_ready_harness(true, Some(PermissionMode::Ask));
    let req = make_turn_request("/tmp/ws", &json!({ "prompt": "Same chat" }));
    let actions = h.driver.start_turn(&req).unwrap();
    h.collect(actions);
    let start = h.take_matching(|m| m["method"] == "turn/start", "warm");
    assert_eq!(start["params"]["threadId"], "t-1");
    h.send_server_json(&json!({ "id": start["id"], "error": { "code": -32000, "message": "thread already has an active writer" } }));
    let (_, retry) = h.retries.pop().unwrap();
    let actions = h.driver.start_turn(&retry).unwrap();
    h.collect(actions);
    let resume = h.take_matching(|m| m["method"] == "thread/resume", "same chat");
    assert_eq!(resume["params"]["threadId"], "t-1");
    assert!(!h.method_order.iter().any(|m| m == "thread/start"));
    h.send_server_json(&json!({ "id": resume["id"], "result": { "thread": { "id": "t-1" } } }));
    let start = h.take_matching(|m| m["method"] == "turn/start", "retry");
    assert_eq!(start["params"]["input"][0]["text"], "Same chat");
}
