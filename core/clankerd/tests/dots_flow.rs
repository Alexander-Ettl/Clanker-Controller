//! End to end: a prompt sent with the Dots provider becomes a task, a (scripted) Dot picks it up over the
//! bridge, pushes a branch to the shared remote, reports done, and `clankerd dots run` lands the commit in a
//! review worktree. A second run covers the patch path for repositories the Dot cannot push to.

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use clanker_core::chat_store::DaemonChatStore;
use clanker_core::search::DaemonSearchIndex;
use clanker_core::usage_history::DaemonUsageCache;
use clanker_protocol::AgentBridgeStartParams;
use clankerd::agent_bridge::AgentBridgeManager;
use clankerd::remote_gateway::GatewayShared;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const TOKEN: &str = "clk_dotsflowtokenABCDEFGHIJKLMNOP";
const CONTACT: &str = "dot-flow-contact-01";

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

fn write_json(path: &Path, value: &Value) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, serde_json::to_vec_pretty(value).unwrap()).unwrap();
}

fn call(port: u16, tool: &str, args: Value) -> Value {
    let body = serde_json::to_vec(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": tool, "arguments": args } })).unwrap();
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    write!(stream, "POST /mcp/{TOKEN} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n", body.len()).unwrap();
    stream.write_all(&body).unwrap();
    let mut raw = String::new();
    stream.read_to_string(&mut raw).unwrap();
    let text = raw.split_once("\r\n\r\n").unwrap().1;
    let v: Value = serde_json::from_str(text).unwrap();
    assert!(v["result"]["isError"] != true, "{tool}: {v}");
    v["result"]["structuredContent"].clone()
}

struct Setup {
    base: PathBuf,
    session: PathBuf,
    work: PathBuf,
    remote: PathBuf,
    manager: AgentBridgeManager,
    port: u16,
}

impl Drop for Setup {
    fn drop(&mut self) {
        self.manager.stop();
        // Worktrees live next to the checkout under .clanker-worktrees.
        let _ = fs::remove_dir_all(&self.base);
    }
}

fn setup(name: &str, with_remote: bool) -> Setup {
    let base = std::env::temp_dir().join(format!(
        "clanker-dots-flow-{name}-{}-{}",
        std::process::id(),
        Instant::now().elapsed().as_nanos() ^ u128::from(std::process::id())
    ));
    let _ = fs::remove_dir_all(&base);
    let (session, work, remote) = (
        base.join("session"),
        base.join("work"),
        base.join("remote.git"),
    );
    fs::create_dir_all(&work).unwrap();
    git(
        &base,
        &[
            "init",
            "-q",
            "--bare",
            "-b",
            "main",
            remote.to_str().unwrap(),
        ],
    );
    git(&work, &["init", "-q", "-b", "main"]);
    // Byte-exact assertions: a Windows runner's global core.autocrlf=true would check files out as CRLF.
    git(&work, &["config", "core.autocrlf", "false"]);
    git(&work, &["config", "user.name", "Dev"]);
    git(&work, &["config", "user.email", "dev@example.com"]);
    fs::write(work.join("README.md"), "hello\n").unwrap();
    git(&work, &["add", "."]);
    git(&work, &["commit", "-q", "-m", "init"]);
    if with_remote {
        git(
            &work,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        );
        git(&work, &["push", "-q", "-u", "origin", "main"]);
    }
    write_json(
        &session.join("routing-config.json"),
        &json!({ "never_send": [] }),
    );
    write_json(
        &session.join("projects.json"),
        &json!([{ "id": "proj-1", "name": "Demo", "root": work }]),
    );
    write_json(
        &session.join("people/bridge.json"),
        &json!({ "version": 1, "agents": [{
        "contactId": CONTACT, "tokenSha256": format!("{:x}", Sha256::digest(TOKEN.as_bytes())), "projects": ["proj-1"], "createdAt": 1 }] }),
    );
    let mut manager = AgentBridgeManager::default();
    let shared = Arc::new(GatewayShared {
        search: Mutex::new(DaemonSearchIndex::default()),
        usage: Mutex::new(DaemonUsageCache::default()),
        chats: Mutex::new(DaemonChatStore::default()),
    });
    let status = manager
        .start(
            &AgentBridgeStartParams {
                session_dir: session.to_string_lossy().into_owned(),
                port: Some(0),
            },
            shared,
        )
        .unwrap();
    Setup {
        base,
        session,
        work,
        remote,
        manager,
        port: status.port,
    }
}

/// Runs `clankerd dots run` and returns its event lines once it exits, while `dot` plays the agent.
fn run_turn(s: &Setup, prompt: &str, dot: impl FnOnce(&Value)) -> Vec<Value> {
    run_turn_with_args(s, &[], prompt, dot)
}

fn run_turn_with_args(
    s: &Setup,
    args: &[&str],
    prompt: &str,
    dot: impl FnOnce(&Value),
) -> Vec<Value> {
    let mut child = Command::new(env!("CARGO_BIN_EXE_clankerd"))
        .args([
            "dots",
            "run",
            "--session-dir",
            s.session.to_str().unwrap(),
            "--contact",
            CONTACT,
            "--name",
            "TestDot",
            "--chat",
            "chat-1",
        ])
        .args(args)
        .current_dir(&s.work)
        .env("CLANKER_WORKTREES", s.base.join("wt"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(prompt.as_bytes())
        .unwrap();
    let stdout = child.stdout.take().unwrap();
    let lines = Arc::new(Mutex::new(Vec::<Value>::new()));
    let sink = Arc::clone(&lines);
    let reader = std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            sink.lock()
                .unwrap()
                .push(serde_json::from_str(&line).unwrap());
        }
    });
    // Wait for the task to be queued, then let the Dot act.
    let deadline = Instant::now() + Duration::from_secs(20);
    let task = loop {
        let check = call(s.port, "clanker_check_messages", json!({}));
        if let Some(item) = check["items"]
            .as_array()
            .and_then(|a| a.iter().find(|i| i["kind"] == "task").cloned())
        {
            break item;
        }
        assert!(Instant::now() < deadline, "task never queued");
        std::thread::sleep(Duration::from_millis(200));
    };
    dot(&task);
    let status = child.wait().unwrap();
    reader.join().unwrap();
    let out = lines.lock().unwrap().clone();
    assert!(status.success(), "{out:?}");
    out
}

#[test]
fn branch_result_lands_in_a_review_worktree() {
    let s = setup("branch", true);
    let port = s.port;
    let remote = s.remote.clone();
    let scratch = s.base.join("dot-cloud");
    let events = run_turn(&s, "Add a greeting file.", |task| {
        assert_eq!(task["prompt"], "Add a greeting file.");
        assert_eq!(task["projectId"], "proj-1");
        assert_eq!(task["chatId"], "chat-1");
        let base = task["repo"]["baseSha"].as_str().unwrap();
        let branch = task["repo"]["workBranch"].as_str().unwrap().to_owned();
        assert!(task["repo"]["remote"]
            .as_str()
            .unwrap()
            .ends_with("remote.git"));
        let acked = call(
            port,
            "clanker_ack",
            json!({ "eventIds": [task["eventId"]] }),
        );
        assert_eq!(acked["acknowledged"].as_array().unwrap().len(), 1);
        call(
            port,
            "clanker_task_update",
            json!({ "taskId": task["taskId"], "updateId": "u1", "status": "working", "text": "Cloning and writing the file." }),
        );
        // The Dot's own cloud checkout.
        git(
            &s_base(&scratch),
            &[
                "clone",
                "-q",
                remote.to_str().unwrap(),
                scratch.to_str().unwrap(),
            ],
        );
        git(&scratch, &["checkout", "-q", "-b", &branch, base]);
        fs::write(scratch.join("greeting.txt"), "hi from the dot\n").unwrap();
        git(&scratch, &["add", "."]);
        git(
            &scratch,
            &[
                "-c",
                "user.name=Dot",
                "-c",
                "user.email=dot@example.com",
                "commit",
                "-q",
                "-m",
                "Add greeting",
            ],
        );
        git(&scratch, &["push", "-q", "origin", &branch]);
        let sha = git(&scratch, &["rev-parse", "HEAD"]);
        call(
            port,
            "clanker_task_update",
            json!({ "taskId": task["taskId"], "updateId": "u2", "status": "done", "text": "Added greeting.txt.",
            "result": { "branch": branch, "commitSha": sha, "changedPaths": ["greeting.txt"], "tests": "none needed" } }),
        );
        // Retried delivery of the same update is ignored.
        let dup = call(
            port,
            "clanker_task_update",
            json!({ "taskId": task["taskId"], "updateId": "u2", "status": "done" }),
        );
        assert_eq!(dup["duplicate"], true);
    });
    let kinds: Vec<&str> = events.iter().filter_map(|e| e["type"].as_str()).collect();
    assert_eq!(kinds.first(), Some(&"session"));
    assert!(
        events
            .iter()
            .any(|e| e["type"] == "status" && e["text"].as_str().unwrap().contains("acknowledged")),
        "{events:?}"
    );
    assert!(events
        .iter()
        .any(|e| e["type"] == "text" && e["text"].as_str().unwrap().contains("Cloning")));
    let result = events
        .iter()
        .find(|e| e["type"] == "result")
        .expect("result event");
    let wt = PathBuf::from(result["worktree"].as_str().unwrap());
    assert_eq!(
        fs::read_to_string(wt.join("greeting.txt")).unwrap(),
        "hi from the dot\n"
    );
    assert!(result["branch"].as_str().unwrap().starts_with("dots/"));
    assert_eq!(events.last().unwrap()["status"], "done");
    // The user's checkout is untouched.
    assert!(!s.work.join("greeting.txt").exists());
    assert_eq!(git(&s.work, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");
}

fn s_base(p: &Path) -> PathBuf {
    p.parent().unwrap().to_path_buf()
}

#[test]
fn patch_result_for_a_repo_without_remote() {
    let s = setup("patch", false);
    let port = s.port;
    let events = run_turn(&s, "Append a line to README.", |task| {
        assert!(task["repo"].get("remote").is_none());
        call(
            port,
            "clanker_ack",
            json!({ "eventIds": [task["eventId"]] }),
        );
        let patch = "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1,2 @@\n hello\n+world\n";
        let (a, b) = patch.split_at(40);
        call(
            port,
            "clanker_submit_patch",
            json!({ "taskId": task["taskId"], "part": 1, "parts": 2, "data": a }),
        );
        let done = call(
            port,
            "clanker_submit_patch",
            json!({ "taskId": task["taskId"], "part": 2, "parts": 2, "data": b, "sha256": format!("{:x}", Sha256::digest(patch.as_bytes())) }),
        );
        assert_eq!(done["complete"], true);
        call(
            port,
            "clanker_task_update",
            json!({ "taskId": task["taskId"], "status": "done", "text": "Appended.", "result": { "summary": "Append world" } }),
        );
    });
    let result = events
        .iter()
        .find(|e| e["type"] == "result")
        .expect("result event");
    let wt = PathBuf::from(result["worktree"].as_str().unwrap());
    assert_eq!(
        fs::read_to_string(wt.join("README.md")).unwrap(),
        "hello\nworld\n"
    );
    assert!(git(&wt, &["log", "-1", "--format=%an"]).contains("TestDot via Clanker"));
    assert_eq!(
        fs::read_to_string(s.work.join("README.md")).unwrap(),
        "hello\n"
    );
}

#[test]
fn unattended_batch_replays_only_task_changes_and_preserves_a_conflicting_sibling() {
    let s = setup("auto", true);
    let config = s.session.join("clanker-settings.json");
    write_json(
        &config,
        &json!({"aiChatPanel.permissionMode": "fullAccess"}),
    );
    fs::write(s.work.join("README.md"), "local edit\n").unwrap();
    fs::write(s.work.join("résumé.txt"), "untracked\n").unwrap();
    git(&s.work, &["add", "README.md"]);
    let index = git(&s.work, &["write-tree"]);
    let response = clankerd::dots_batch::dispatch_batch(&json!({
        "sessionDir":s.session, "contactId":CONTACT, "projectId":"proj-1", "autoApply":true,
        "chatId":"chat-1", "handoffLedger":json!({
            "version":1,"mode":"share","historicalRequests":1,"omittedCandidates":0,
            "evidence":[{"turn":1,"reply":0,"offset":0,"kind":"firstRequest","text":"Earlier work"}]
        }).to_string(),
        "items":[{"prompt":"A"}, {"prompt":"B"}, {"prompt":"C"}]
    }))
    .unwrap();
    let inbox = call(s.port, "clanker_check_messages", json!({}));
    let items = inbox["items"].as_array().unwrap();
    assert_eq!(items.len(), 3);
    for task in items {
        assert_eq!(task["repo"]["returnMode"], "patch");
        // Full Access dispatch tells Dot to execute and submit, not to wait for review.
        assert_eq!(task["repo"]["applyOnDone"], true);
        assert!(task["repo"]["instructions"]
            .as_str()
            .unwrap()
            .contains("without a review step"));
        assert_eq!(
            task["repo"]["baseDeltaSha256"],
            items[0]["repo"]["baseDeltaSha256"]
        );
        assert_eq!(
            task["repo"]["contextAttachmentId"],
            items[0]["repo"]["contextAttachmentId"]
        );
        assert!(task["repo"]["contextAttachmentId"].is_string());
    }
    let complete = |n: usize, patch: &str| {
        let id = response["tasks"][n]["taskId"].as_str().unwrap();
        call(
            s.port,
            "clanker_submit_patch",
            json!({"taskId":id, "data":patch}),
        );
        call(
            s.port,
            "clanker_task_update",
            json!({"taskId":id, "status":"done"}),
        );
        // No CLI watcher. The bridge must have already recorded a durable receipt.
        let thread = fs::read_to_string(s.session.join(format!("people/{CONTACT}.jsonl"))).unwrap();
        let receipt = thread
            .lines()
            .rev()
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .find(|e| e["taskId"] == id && e["type"] == "task-landed")
            .unwrap();
        assert_eq!(
            clankerd::dots_batch::land_task(&s.session, CONTACT, id).unwrap(),
            receipt
        );
        receipt
    };
    let patch = "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1,2 @@\n local edit\n+one\n";
    let first = complete(0, patch);
    assert_eq!(first["applied"], true, "{first}");
    assert_ne!(first["diffBase"], items[0]["repo"]["baseSha"]);
    assert_eq!(first["changedPaths"], json!(["README.md"]));
    let second = complete(1, &patch.replace("+one", "+two"));
    assert_eq!(second["applied"], false, "{second}");
    assert!(second["applyError"].is_string());
    assert_eq!(
        fs::read_to_string(s.work.join("README.md")).unwrap(),
        "local edit\none\n"
    );
    write_json(&config, &json!({"aiChatPanel.permissionMode": "ask"}));
    let third = complete(2,"diff --git a/new b/new\nnew file mode 100644\n--- /dev/null\n+++ b/new\n@@ -0,0 +1 @@\n+new\n");
    assert_eq!(third["applied"], false);
    assert!(!s.work.join("new").exists());
    let id = response["tasks"][2]["taskId"].as_str().unwrap();
    for _ in 0..2 {
        assert_eq!(
            clankerd::dots_batch::apply_review(&s.session, CONTACT, id).unwrap()["applied"],
            true
        );
    }
    assert_eq!(fs::read_to_string(s.work.join("new")).unwrap(), "new\n");
    assert_eq!(git(&s.work, &["write-tree"]), index);
    assert_eq!(
        fs::read_to_string(s.work.join("résumé.txt")).unwrap(),
        "untracked\n"
    );
}

#[test]
fn full_access_picker_sends_local_snapshot_and_lands_without_a_merge() {
    let s = setup("picker-auto", true);
    write_json(
        &s.session.join("clanker-settings.json"),
        &json!({"aiChatPanel.permissionMode": "fullAccess"}),
    );
    fs::write(s.work.join("README.md"), "edited locally\n").unwrap();
    let shot = s.session.join("example.png");
    fs::write(&shot, b"example").unwrap();
    let events = run_turn_with_args(
        &s,
        &["--auto-apply", "--attachment", shot.to_str().unwrap()],
        "Add a line",
        |task| {
            assert_eq!(task["repo"]["syncMode"], "base-patch");
            assert_eq!(task["attachments"].as_array().unwrap().len(), 2);
            let patch = "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1,2 @@\n edited locally\n+from dot\n";
            call(
                s.port,
                "clanker_submit_patch",
                json!({"taskId":task["taskId"],"data":patch}),
            );
            let done = call(
                s.port,
                "clanker_task_update",
                json!({"taskId":task["taskId"],"status":"done"}),
            );
            assert_eq!(done["landing"]["applied"], true);
        },
    );
    let receipt = events.iter().find(|e| e["type"] == "result").unwrap();
    assert_eq!(receipt["applied"], true);
    assert_eq!(receipt["contactId"], CONTACT);
    assert_eq!(
        fs::read_to_string(s.work.join("README.md")).unwrap(),
        "edited locally\nfrom dot\n"
    );
    assert_eq!(git(&s.work, &["diff", "--cached", "--name-only"]), "");
}

#[test]
fn review_packet_and_followup_return_text_and_a_small_checkpoint() {
    let s = setup("review-checkpoint", true);
    let mut first_id = String::new();
    let events = run_turn_with_args(
        &s,
        &["--intent", "review", "--auto-apply"],
        "Review README",
        |task| {
            assert_eq!(task["intent"], "review");
            assert_eq!(task["repo"]["syncMode"], "clean");
            assert_eq!(task["repo"]["returnMode"], "text");
            assert!(task["repo"].get("workBranch").is_none());
            assert_eq!(task["brief"]["optionalChatId"], "chat-1");
            first_id = task["taskId"].as_str().unwrap().to_owned();
            call(s.port, "clanker_ack", json!({"eventIds":[task["eventId"]]}));
            call(
                s.port,
                "clanker_task_update",
                json!({"taskId":first_id, "status":"done","text":"README is clear",
                  "result":{"summary":"README is clear", "tests":"Static review", "blockers":"None",
                    "decisions":"Retain examples", "openQuestions":"Check links"}}),
            );
        },
    );
    let text: String = events
        .iter()
        .filter(|e| e["type"] == "text")
        .filter_map(|e| e["text"].as_str())
        .collect();
    assert_eq!(text.matches("README is clear").count(), 1);
    assert!(text.contains("Static review") && text.contains("Blockers: None"));
    assert!(events.iter().all(|e| e["type"] != "result"));
    let events = run_turn_with_args(
        &s,
        &["--intent", "review", "--task", first_id.as_str()],
        "And the links",
        |task| {
            assert_eq!(task["followsTaskId"], first_id);
            assert_eq!(task["predecessor"]["summary"], "README is clear");
            assert_eq!(task["predecessor"]["decisions"], "Retain examples");
            assert_eq!(task["predecessor"]["openQuestions"], "Check links");
            assert!(task["predecessor"].get("prompt").is_none());
            call(
                s.port,
                "clanker_task_update",
                json!({"taskId":task["taskId"], "status":"done",
                "result":{"summary":"Links checked"}}),
            );
        },
    );
    assert!(events
        .iter()
        .any(|e| e["type"] == "text" && e["text"] == "Links checked\n\n"));
}

#[test]
fn queue_brief_is_bounded_and_context_attachment_is_optional() {
    let s = setup("queue-brief", true);
    clankerd::dots_batch::dispatch_batch(&json!({
        "sessionDir":s.session, "contactId":CONTACT, "projectId":"proj-1", "chatId":"chat-1",
        "contextCard":{"goal":"Keep examples usable","constraints":"x".repeat(501), "decisions":"Keep API"},
        "items":[{"prompt":"Review examples","intent":"review"},{"prompt":"Update README"}]
    })).unwrap();
    let inbox = call(s.port, "clanker_check_messages", json!({"compact":true}));
    let items = inbox["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["brief"], items[1]["brief"]);
    assert_eq!(items[0]["brief"]["goal"], "Keep examples usable");
    assert_eq!(
        items[0]["brief"]["constraints"]
            .as_str()
            .unwrap()
            .chars()
            .count(),
        300
    );
    assert_eq!(items[0]["brief"]["decisions"], "Keep API");
    assert!(items.iter().all(|task| task.get("attachments").is_none()));
}
