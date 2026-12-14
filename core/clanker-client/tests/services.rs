use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use clanker_client::{ClankerdClient, ClientError, ReadyLine};
use clanker_protocol::{
    ChatDeleteParams, ChatLoadParams, ChatSaveParams, ChatsListParams, CostBatchItem,
    CostBatchParams, GatewayStartParams, ProjectRef, ProjectsListParams, ProjectsSaveParams,
    RoutineReduceParams, SchedulerEvaluateParams, SchedulerListParams, SchedulerRemoveParams,
    SchedulerUpsertParams, SearchChatInput, SearchMessageInput, SearchMessagesParams,
    ServiceCapabilities, UsageSummarizeParams,
};
use clankerd::auth::Token;
use clankerd::config::Config;
use serde_json::json;

const TEST_TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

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

#[test]
fn daemon_service_rpcs_work_end_to_end_and_reject_unknown_cleanly() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let base = std::env::temp_dir().join(format!("clankerd-svc-it-{}-{nanos}", std::process::id()));
    let sessions = base.join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();

    std::fs::write(
        sessions.join("chat_one.json"),
        json!({
            "id": "chat-one",
            "agent": "claude",
            "projectId": "p-clanker",
            "workContext": "backend",
            "updatedAt": "2026-12-10T10:00:00.000Z",
            "messages": [
                { "role": "user", "text": "Migrate usage history and search index into Rust clankerd" },
                {
                    "role": "assistant",
                    "agent": "claude",
                    "model": "claude-opus-5-5-high",
                    "at": "2026-12-10T10:00:00.000Z",
                    "text": "The Rust worker pool executes clanker/search.messages cleanly.",
                    "usage": { "fresh": 100000, "cachedInput": 900000, "cacheWrite": 50000, "output": 20000 }
                }
            ]
        })
        .to_string(),
    )
    .unwrap();

    let endpoint = if cfg!(windows) {
        format!(r"\\.\pipe\clankerd-svc-it-{}-{nanos}", std::process::id())
    } else {
        base.join("d.sock").to_string_lossy().into_owned()
    };

    let ready_buf = SharedWriter::default();
    let mut ready_sink = ready_buf.clone();
    let ep_daemon = endpoint.clone();
    let daemon = thread::spawn(move || {
        let cfg = Config {
            endpoint: Some(ep_daemon),
            token: Some(Token::new(TEST_TOKEN).unwrap()),
            idle_timeout: None,
            ..Config::default()
        };
        clankerd::run(&cfg, &mut ready_sink)
    });

    let ready: ReadyLine = {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let text = String::from_utf8_lossy(&ready_buf.0.lock().unwrap()).into_owned();
            if let Some(line) = text.lines().next() {
                break serde_json::from_str(line).unwrap();
            }
            assert!(std::time::Instant::now() < deadline, "daemon ready timeout");
            thread::sleep(Duration::from_millis(10));
        }
    };
    assert_eq!(ready.endpoint, endpoint);

    let mut client =
        ClankerdClient::connect_and_authenticate(&endpoint, TEST_TOKEN, Duration::from_secs(5))
            .expect("connect");

    // 1. Welcome advertises all v1 service capabilities.
    assert_eq!(client.welcome().services, ServiceCapabilities::current());

    // 2. clanker/ping round-trips on the worker pool.
    let ping = client.service_ping().expect("service_ping");
    assert!(ping.pong);
    assert_eq!(ping.services.search, 1);
    assert_eq!(ping.services.usage, 1);
    assert_eq!(ping.services.cost, 1);
    assert_eq!(ping.services.routine, 1);
    assert_eq!(ping.services.projects, 1);

    // 3. clanker/search.messages searches both session_dir and live_chats overlay.
    let search = client
        .search_messages(&SearchMessagesParams {
            query: "worker pool".into(),
            session_dir: Some(sessions.to_string_lossy().into_owned()),
            live_chats: vec![SearchChatInput {
                id: "live-chat".into(),
                messages: vec![SearchMessageInput {
                    role: "user".into(),
                    agent: None,
                    compact: false,
                    text: "Another worker pool live prompt".into(),
                }],
            }],
            exclude_ids: vec![],
        })
        .expect("search_messages");
    assert_eq!(search.indexed_files, 1);
    assert!(search.matches.contains_key("chat-one"));
    assert!(search.matches.contains_key("live-chat"));

    // 4. clanker/usage.summarize aggregates the session_dir with exact cost parity.
    let usage = client
        .usage_summarize(&UsageSummarizeParams {
            session_dir: Some(sessions.to_string_lossy().into_owned()),
            chats: vec![],
            projects: vec![ProjectRef {
                id: "p-clanker".into(),
                name: Some("Clanker Controller".into()),
                root: None,
            }],
            live_prices: BTreeMap::new(),
            live_at: None,
            range: "7d".into(),
            now: Some(1_796_904_000_000), // 2026-12-10T12:00:00Z
        })
        .expect("usage_summarize");
    assert_eq!(usage["totals"]["turns"], 1);
    assert_eq!(usage["totals"]["total"], 1_070_000.0);
    assert!((usage["totals"]["usd"].as_f64().unwrap() - 1.23).abs() < 1e-9);
    assert_eq!(usage["byProject"][0]["label"], "Clanker Controller");

    // 5. clanker/cost.batch computes per-turn costs in batch.
    let costs = client
        .cost_batch(&CostBatchParams {
            items: vec![CostBatchItem {
                model: "claude-opus-5-5-high".into(),
                reported_usd: None,
                usage: Some(json!({ "fresh": 100000, "cachedInput": 900000, "cacheWrite": 50000, "output": 20000 })),
                now: Some(1_796_904_000_000),
            }],
            live_prices: BTreeMap::new(),
            now: Some(1_796_904_000_000),
        })
        .expect("cost_batch");
    let first = costs.results[0].as_ref().expect("priced entry");
    assert!((first.usd - 1.23).abs() < 1e-9);
    assert_eq!(first.source, "bundled");

    // 6. Tier 2: Durable ChatStore RPCs (save, list, load, delete + private filtering)
    let saved = client
        .chats_save(&ChatSaveParams {
            session_dir: sessions.to_string_lossy().into_owned(),
            chat: json!({
                "id": "chat-private",
                "title": "Secret Project Chat",
                "projectId": "p-secret",
                "updatedAt": "2026-12-10T11:00:00.000Z",
                "messages": [{ "role": "user", "text": "Confidential worker pool notes" }]
            }),
        })
        .expect("chats_save");
    assert!(saved.saved);
    assert_eq!(saved.summary.id, "chat-private");

    let listed = client
        .chats_list(&ChatsListParams {
            session_dir: sessions.to_string_lossy().into_owned(),
            project_id: None,
            exclude_project_ids: vec!["p-secret".into()],
            limit: None,
        })
        .expect("chats_list");
    assert_eq!(listed.chats.len(), 1);
    assert_eq!(listed.chats[0].id, "chat-one");

    let loaded = client
        .chats_load(&ChatLoadParams {
            session_dir: sessions.to_string_lossy().into_owned(),
            chat_id: "chat-private".into(),
        })
        .expect("chats_load");
    assert_eq!(loaded.chat.unwrap()["title"], "Secret Project Chat");

    // 7. Tier 2: Durable Scheduler RPCs (upsert, list, evaluate, remove)
    let sched_file = base
        .join("scheduler-queue.json")
        .to_string_lossy()
        .into_owned();
    let upserted = client
        .scheduler_upsert(&SchedulerUpsertParams {
            file: sched_file.clone(),
            task: json!({
                "id": "sched-1",
                "model": "claude",
                "prompt": "Run nightly suite",
                "dispatchTrigger": "fixed-time",
                "dispatchTime": "2026-12-10T11:00:00.000Z",
                "status": "pending"
            }),
        })
        .expect("scheduler_upsert");
    assert_eq!(upserted.total, 1);
    let upserted_priv = client
        .scheduler_upsert(&SchedulerUpsertParams {
            file: sched_file.clone(),
            task: json!({
                "id": "sched-private",
                "projectId": "p-secret",
                "model": "claude",
                "prompt": "Confidential private schedule",
                "dispatchTrigger": "fixed-time",
                "dispatchTime": "2026-12-10T11:00:00.000Z",
                "status": "pending"
            }),
        })
        .expect("scheduler_upsert private");
    assert_eq!(upserted_priv.total, 2);
    assert_eq!(
        client
            .scheduler_list(&SchedulerListParams {
                file: sched_file.clone()
            })
            .expect("scheduler_list")
            .tasks
            .len(),
        2
    );
    let eval = client
        .scheduler_evaluate(&SchedulerEvaluateParams {
            file: sched_file.clone(),
            now: Some(1_796_904_000_000),
            reset_agents: vec![],
            exhausted_agents: vec![],
        })
        .expect("scheduler_evaluate");
    assert_eq!(eval.due.len(), 2);
    assert_eq!(eval.due[0]["id"], "sched-1");

    // 8. Tier 2: Tokio HTTP Remote Gateway (loopback default, LAN guard, auth, private isolation)
    let lan_err = client
        .gateway_start(&GatewayStartParams {
            bind: Some("0.0.0.0".into()),
            port: Some(0),
            allow_lan: false,
            session_dir: sessions.to_string_lossy().into_owned(),
            scheduler_file: Some(sched_file.clone()),
            private_project_ids: vec!["p-secret".into()],
            token: None,
        })
        .expect_err("non-loopback bind without allowLan must fail");
    assert!(matches!(lan_err, ClientError::Rpc { .. }));

    let gw = client
        .gateway_start(&GatewayStartParams {
            bind: Some("127.0.0.1".into()),
            port: Some(0),
            allow_lan: false,
            session_dir: sessions.to_string_lossy().into_owned(),
            scheduler_file: Some(sched_file.clone()),
            private_project_ids: vec!["p-secret".into()],
            token: None,
        })
        .expect("gateway_start");
    assert!(gw.running);
    let port = gw.port.expect("port");
    let gw_token = gw.token.clone().expect("token");

    let http_get = |path: &str, auth: Option<&str>| -> (u16, String) {
        let mut s = TcpStream::connect(("127.0.0.1", port)).expect("tcp connect");
        let auth_line = auth
            .map(|t| format!("Authorization: Bearer {t}\r\n"))
            .unwrap_or_default();
        let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{auth_line}\r\n");
        s.write_all(req.as_bytes()).unwrap();
        let mut resp = String::new();
        s.read_to_string(&mut resp).unwrap();
        let status = resp
            .lines()
            .next()
            .unwrap_or("")
            .split_whitespace()
            .nth(1)
            .and_then(|c| c.parse::<u16>().ok())
            .unwrap_or(0);
        let body = resp
            .split_once("\r\n\r\n")
            .map(|(_, b)| b.to_owned())
            .unwrap_or_default();
        (status, body)
    };

    let (st_health, body_health) = http_get("/api/health", None);
    assert_eq!(st_health, 200);
    assert!(body_health.contains("clankerd-tokio"));

    let (st_unauth, _) = http_get("/api/chats", None);
    assert_eq!(st_unauth, 401);

    // Query ?token= must be rejected on REST endpoints (reserved for /api/events EventSource).
    let (st_query_tok, _) = http_get(&format!("/api/chats?token={gw_token}"), None);
    assert_eq!(st_query_tok, 401);

    // Oversized request line must fail fast with 431 instead of allocating unbounded memory.
    let huge_path = format!("/api/health?x={}", "a".repeat(9000));
    let (st_huge, _) = http_get(&huge_path, None);
    assert_eq!(st_huge, 431);

    let (st_chats, body_chats) = http_get("/api/chats", Some(&gw_token));
    assert_eq!(st_chats, 200);
    assert!(body_chats.contains("chat-one"));
    assert!(
        !body_chats.contains("chat-private"),
        "private project must be isolated"
    );

    let (st_priv, _) = http_get("/api/chats/chat-private", Some(&gw_token));
    assert_eq!(st_priv, 404, "direct fetch of private chat must return 404");

    let (st_search, body_search) = http_get("/api/search?q=worker+pool", Some(&gw_token));
    assert_eq!(st_search, 200);
    assert!(body_search.contains("chat-one"));
    assert!(!body_search.contains("chat-private"));

    let (st_sched, body_sched) = http_get("/api/scheduler", Some(&gw_token));
    assert_eq!(st_sched, 200);
    assert!(body_sched.contains("sched-1"));
    assert!(
        !body_sched.contains("sched-private"),
        "private project scheduled tasks must be isolated from /api/scheduler"
    );

    assert!(client.gateway_status().expect("gateway_status").running);
    assert!(!client.gateway_stop().expect("gateway_stop").running);

    assert!(
        client
            .scheduler_remove(&SchedulerRemoveParams {
                file: sched_file,
                id: "sched-1".into()
            })
            .expect("scheduler_remove")
            .removed
    );
    assert!(
        client
            .chats_delete(&ChatDeleteParams {
                session_dir: sessions.to_string_lossy().into_owned(),
                chat_id: "chat-private".into(),
            })
            .expect("chats_delete")
            .deleted
    );

    // 8b. clanker/routine.reduce executes pure deterministic Routine v1 transitions.
    let initial_routine_state = json!({
        "version": 1,
        "runId": "run-rpc-1",
        "routineId": "r-smoke",
        "title": "Smoke Routine",
        "parentChatId": "chat-one",
        "projectId": null,
        "repoRoot": null,
        "sourcePath": null,
        "sourceHash": null,
        "status": "pending",
        "stagingBranch": null,
        "stagingWorktree": null,
        "gateTrustHash": null,
        "gateTrustApproved": true,
        "currentStepIndex": 0,
        "routine": {
            "version": 1,
            "id": "r-smoke",
            "title": "Smoke Routine",
            "sourcePath": null,
            "baseBranch": null,
            "stagingBranch": null,
            "defaults": {},
            "schedule": null,
            "steps": [
                {
                    "kind": "turn",
                    "id": "step-1",
                    "title": "Analyze",
                    "model": "claude",
                    "retries": null,
                    "timeoutMinutes": null,
                    "prompt": "Check repository health.",
                    "promptFile": null
                }
            ]
        },
        "stepStates": {
            "step-1": {
                "id": "step-1",
                "kind": "turn",
                "status": "pending",
                "attempts": 0,
                "startedAt": null,
                "endedAt": null,
                "summary": null,
                "error": null
            }
        },
        "lanes": {
            "step-1": {
                "id": "step-1",
                "stepId": "step-1",
                "title": "Analyze",
                "model": "claude",
                "chatId": null,
                "status": "pending",
                "attempts": 0,
                "worktree": null,
                "headCommit": null,
                "changedFiles": [],
                "violations": [],
                "currentTool": null,
                "summary": null,
                "error": null,
                "startedAt": null,
                "endedAt": null
            }
        },
        "caps": { "maxParallel": 3, "maxTurns": 24, "maxWallMinutes": 120, "maxRetries": 2 },
        "counters": { "turnsDispatched": 0, "retriesUsed": 0, "gatesRun": 0 },
        "createdAt": "2026-12-10T10:00:00.000Z",
        "startedAt": null,
        "updatedAt": "2026-12-10T10:00:00.000Z",
        "endedAt": null,
        "endReason": null,
        "error": null,
        "conflict": null,
        "quotaHold": null
    });
    let reduced = client
        .routine_reduce(&RoutineReduceParams {
            state: initial_routine_state,
            event: json!({ "type": "START", "now": 1_796_904_000_000_i64 }),
        })
        .expect("routine_reduce START");
    assert_eq!(reduced.state["status"], "running");
    assert_eq!(reduced.state["counters"]["turnsDispatched"], 1);
    assert_eq!(reduced.effects[0]["type"], "DISPATCH_TURN");
    assert_eq!(reduced.effects[0]["laneId"], "step-1");
    assert_eq!(reduced.effects[1]["type"], "PERSIST");
    assert_eq!(reduced.effects[2]["type"], "NOTIFY_UI");

    let bad_routine = client
        .routine_reduce(&RoutineReduceParams {
            state: json!({ "not": "a routine run" }),
            event: json!({ "type": "START", "now": 0 }),
        })
        .expect_err("invalid routine state must return INVALID_PARAMS");
    assert!(matches!(bad_routine, ClientError::Rpc { ref code, .. } if code == "INVALID_PARAMS"));

    // 8c. clanker/projects.save & clanker/projects.list normalize, persist atomically, and heal corrupt files.
    let projects_file = base.join("projects.json").to_string_lossy().into_owned();
    let saved_projects = client
        .projects_save(&ProjectsSaveParams {
            file: projects_file.clone(),
            projects: vec![
                json!({
                    "id": "p-zeta",
                    "name": "Zeta Private",
                    "root": "/tmp/zeta///",
                    "folders": ["/tmp/zeta/a/", "/tmp/zeta/a"],
                    "isPrivate": true,
                    "sortOrder": 20
                }),
                json!({
                    "id": "p-alpha",
                    "name": "Alpha",
                    "root": "/tmp/alpha/sub/../",
                    "sortOrder": 5
                }),
            ],
        })
        .expect("projects_save");
    assert!(saved_projects.saved);
    assert_eq!(saved_projects.count, 2);
    assert_eq!(saved_projects.projects[0]["id"], "p-alpha");
    assert_eq!(saved_projects.projects[0]["root"], "/tmp/alpha");
    assert_eq!(saved_projects.projects[1]["id"], "p-zeta");
    assert_eq!(saved_projects.projects[1]["private"], true);
    assert_eq!(
        saved_projects.projects[1]["folders"],
        json!(["/tmp/zeta/a"])
    );

    // Save a second time to populate projects.json.bak, then corrupt primary and verify recovery.
    client
        .projects_save(&ProjectsSaveParams {
            file: projects_file.clone(),
            projects: vec![json!({ "id": "p-alpha", "name": "Alpha v2", "root": "/tmp/alpha" })],
        })
        .expect("projects_save v2");
    std::fs::write(&projects_file, "{broken-projects-json").unwrap();
    let recovered_projects = client
        .projects_list(&ProjectsListParams {
            file: projects_file.clone(),
        })
        .expect("projects_list recover");
    assert_eq!(recovered_projects.quarantined, 1);
    assert!(recovered_projects.recovered_from_backup);
    assert_eq!(recovered_projects.projects.len(), 2);
    assert_eq!(recovered_projects.projects[0]["id"], "p-alpha");

    let bad_projects_path = client
        .projects_list(&ProjectsListParams {
            file: "relative/projects.json".into(),
        })
        .expect_err("relative projects file must return INVALID_PARAMS");
    assert!(
        matches!(bad_projects_path, ClientError::Rpc { ref code, .. } if code == "INVALID_PARAMS")
    );

    // 9. Unknown clanker/* method returns METHOD_NOT_IMPLEMENTED without closing the connection.
    let err = client
        .request_rpc("clanker/does_not_exist", json!({}))
        .expect_err("unknown service method must fail cleanly");
    assert!(matches!(err, ClientError::Rpc { ref code, .. } if code == "METHOD_NOT_IMPLEMENTED"));

    // Connection stays alive after error: clean shutdown succeeds.
    client.shutdown_daemon().expect("shutdown_daemon");
    let reason = daemon.join().unwrap().unwrap();
    assert_eq!(reason, clankerd::ShutdownReason::ShutdownCommand);
    let _ = std::fs::remove_dir_all(&base);
}
