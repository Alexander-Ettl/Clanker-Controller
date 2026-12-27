//! Integration tests for the People & Agents MCP bridge (`clankerd::agent_bridge`).

use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use clanker_core::chat_store::DaemonChatStore;
use clanker_core::search::DaemonSearchIndex;
use clanker_core::usage_history::DaemonUsageCache;
use clanker_protocol::AgentBridgeStartParams;
use clankerd::agent_bridge::AgentBridgeManager;
use clankerd::remote_gateway::GatewayShared;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const TOKEN: &str = "clk_testtokenABCDEFGHIJKLMNOPQRSTUV";
const CONTACT: &str = "dot-contact-0001";

fn sha256_hex(s: &str) -> String {
    Sha256::digest(s.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

struct Fixture {
    dir: PathBuf,
    manager: AgentBridgeManager,
    port: u16,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.manager.stop();
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn shared() -> Arc<GatewayShared> {
    Arc::new(GatewayShared {
        search: Mutex::new(DaemonSearchIndex::default()),
        usage: Mutex::new(DaemonUsageCache::default()),
        chats: Mutex::new(DaemonChatStore::default()),
    })
}

fn write_json(path: &Path, value: &Value) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, serde_json::to_vec_pretty(value).unwrap()).unwrap();
}

fn fixture(name: &str) -> Fixture {
    let dir = std::env::temp_dir().join(format!(
        "clanker-agent-bridge-{name}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&dir).unwrap();
    write_json(&dir.join("routing-config.json"), &json!({"never_send":[]}));
    write_json(
        &dir.join("chats/chat-personal.json"),
        &json!({
            "id":"chat-personal", "private":true, "projectId":"proj-allowed", "title":"Personal", "messages":[{"role":"user","text":"personal"}]
        }),
    );
    let root = dir.to_string_lossy().into_owned();
    write_json(
        &dir.join("projects.json"),
        &json!([
            { "id": "proj-allowed", "name": "Allowed", "root": format!("{root}/a") },
            { "id": "proj-hidden", "name": "Hidden", "root": format!("{root}/b") },
            { "id": "proj-private", "name": "Private", "root": format!("{root}/c"), "private": true },
        ]),
    );
    write_json(
        &dir.join("chats/chat-allowed.json"),
        &json!({
            "id": "chat-allowed",
            "title": "Fix the parser",
            "projectId": "proj-allowed",
            "agent": "claude",
            "updatedAt": "2026-12-15T20:00:00.000Z",
            "messages": [
                { "role": "user", "text": "Please fix it. My key is sk-proj-abcdefghijklmnop1234 and mail me at a.b@example.com" },
                { "role": "assistant", "text": "Done, the parser handles empty input now.", "tools": [{ "output": "SECRET TOOL OUTPUT" }] },
                { "role": "user", "text": "Now add tests." },
                { "role": "assistant", "text": "Working on it", "inProgress": true },
            ],
        }),
    );
    write_json(
        &dir.join("chats/chat-hidden.json"),
        &json!({
            "id": "chat-hidden",
            "title": "Secret project",
            "projectId": "proj-hidden",
            "agent": "codex",
            "messages": [{ "role": "user", "text": "hidden" }],
        }),
    );
    write_json(
        &dir.join("chats/chat-private.json"),
        &json!({
            "id": "chat-private",
            "title": "Private",
            "projectId": "proj-private",
            "messages": [{ "role": "user", "text": "private" }],
        }),
    );
    write_json(
        &dir.join("people/bridge.json"),
        &json!({
            "version": 1,
            "agents": [{
                "contactId": CONTACT,
                "tokenSha256": sha256_hex(TOKEN),
                "projects": ["proj-allowed", "proj-private"],
                "createdAt": 1,
            }],
        }),
    );
    let mut manager = AgentBridgeManager::default();
    let status = manager
        .start(
            &AgentBridgeStartParams {
                session_dir: root,
                port: Some(0),
            },
            shared(),
        )
        .expect("bridge starts");
    assert!(status.running);
    assert_eq!(status.url, format!("http://127.0.0.1:{}/mcp", status.port));
    Fixture {
        dir,
        manager,
        port: status.port,
    }
}

/// Sends a raw HTTP request and returns `(status, headers, body)`.
fn http(
    port: u16,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &[u8],
) -> (u16, String, String) {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n");
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str(&format!("Content-Length: {}\r\n\r\n", body.len()));
    stream.write_all(req.as_bytes()).unwrap();
    stream.write_all(body).unwrap();
    let mut raw = String::new();
    stream.read_to_string(&mut raw).unwrap();
    let (head, body) = raw.split_once("\r\n\r\n").unwrap_or((&raw, ""));
    let status = head
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    (status, head.to_owned(), body.to_owned())
}

fn rpc(port: u16, path: &str, body: &Value) -> (u16, Value) {
    let (status, _, text) = http(
        port,
        "POST",
        path,
        &[
            ("Content-Type", "application/json"),
            ("Accept", "application/json, text/event-stream"),
        ],
        &serde_json::to_vec(body).unwrap(),
    );
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

fn call(port: u16, tool: &str, args: Value) -> Value {
    let path = format!("/mcp/{TOKEN}");
    let (status, body) = rpc(
        port,
        &path,
        &json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": { "name": tool, "arguments": args } }),
    );
    assert_eq!(status, 200, "{body}");
    body["result"].clone()
}

fn thread_lines(f: &Fixture) -> Vec<Value> {
    fs::read_to_string(f.dir.join(format!("people/{CONTACT}.jsonl")))
        .unwrap_or_default()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

#[test]
fn health_and_auth() {
    let f = fixture("auth");
    let (status, _, body) = http(f.port, "GET", "/health", &[], b"");
    assert_eq!(status, 200);
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap(),
        json!({ "ok": true })
    );

    let init = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-03-26" } });
    assert_eq!(rpc(f.port, "/mcp", &init).0, 401);
    assert_eq!(
        rpc(f.port, "/mcp/clk_wrongwrongwrongwrongwrongwrong", &init).0,
        401
    );

    // Bearer header (secondary path).
    let bearer = format!("Bearer {TOKEN}");
    let (status, _, body) = http(
        f.port,
        "POST",
        "/mcp",
        &[("Authorization", &bearer)],
        &serde_json::to_vec(&init).unwrap(),
    );
    assert_eq!(status, 200);
    let body: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(body["result"]["protocolVersion"], "2025-03-26");
    assert_eq!(body["result"]["serverInfo"]["name"], "clanker-bridge");

    // Path token (primary path) + unknown version falls back.
    let (status, body) = rpc(
        f.port,
        &format!("/mcp/{TOKEN}"),
        &json!({ "jsonrpc": "2.0", "id": 2, "method": "initialize", "params": { "protocolVersion": "1999-01-01" } }),
    );
    assert_eq!(status, 200);
    assert_eq!(body["result"]["protocolVersion"], "2025-11-25");

    // SSE probe and other methods.
    let (status, head, _) = http(f.port, "GET", &format!("/mcp/{TOKEN}"), &[], b"");
    assert_eq!(status, 405);
    assert!(head.contains("Allow: POST"));
    assert_eq!(http(f.port, "OPTIONS", "/mcp", &[], b"").0, 204);
    assert_eq!(http(f.port, "GET", "/nope", &[], b"").0, 404);
}

#[test]
fn notifications_batches_and_errors() {
    let f = fixture("rpc");
    let path = format!("/mcp/{TOKEN}");
    let (status, _, body) = http(
        f.port,
        "POST",
        &path,
        &[],
        br#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
    );
    assert_eq!(status, 202);
    assert!(body.is_empty());

    let (status, body) = rpc(
        f.port,
        &path,
        &json!([
            { "jsonrpc": "2.0", "id": 1, "method": "ping" },
            { "jsonrpc": "2.0", "method": "notifications/initialized" },
            { "jsonrpc": "2.0", "id": 2, "method": "nope" },
        ]),
    );
    assert_eq!(status, 200);
    let arr = body.as_array().unwrap();
    assert_eq!(arr.len(), 2);
    assert_eq!(arr[0]["result"], json!({}));
    assert_eq!(arr[1]["error"]["code"], -32601);

    let (status, body) = rpc(
        f.port,
        &path,
        &json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" }),
    );
    assert_eq!(status, 200);
    let names: Vec<&str> = body["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "clanker_overview",
            "clanker_read_chat",
            "clanker_list_files",
            "clanker_read_file",
            "clanker_search",
            "clanker_git",
            "clanker_send_message",
            "clanker_check_messages",
            "clanker_ack",
            "clanker_react_message",
            "clanker_task_update",
            "clanker_submit_patch",
            "clanker_request_local_job",
            "clanker_job_status",
            "clanker_read_attachment",
            "clanker_task_get",
        ]
    );

    let big = vec![b' '; 330 * 1024];
    assert_eq!(http(f.port, "POST", &path, &[], &big).0, 413);
}

/// A 2026-07-28 request with its mirrored headers; `skew` replaces header values.
fn modern(port: u16, method: &str, params: Value, skew: &[(&str, &str)]) -> (u16, Value) {
    let mut params = params;
    params["_meta"] = json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
    });
    let name = params["name"].as_str().unwrap_or("").to_owned();
    let mut headers = vec![
        ("MCP-Protocol-Version", "2026-07-28"),
        ("Mcp-Method", method),
    ];
    if !name.is_empty() {
        headers.push(("Mcp-Name", name.as_str()));
    }
    for (key, value) in skew {
        headers.retain(|(k, _)| k != key);
        headers.push((key, value));
    }
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
    let (status, _, text) = http(
        port,
        "POST",
        &format!("/mcp/{TOKEN}"),
        &headers,
        &serde_json::to_vec(&body).unwrap(),
    );
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

#[test]
fn speaks_the_stateless_revision_next_to_the_older_ones() {
    let f = fixture("modern");
    let (status, body) = modern(f.port, "server/discover", json!({}), &[]);
    assert_eq!(status, 200);
    let found = &body["result"];
    assert_eq!(found["resultType"], "complete");
    assert_eq!(found["supportedVersions"][0], "2026-07-28");
    assert_eq!(found["cacheScope"], "private");
    assert_eq!(
        found["_meta"]["io.modelcontextprotocol/serverInfo"]["name"],
        "clanker-bridge"
    );

    let (status, body) = modern(f.port, "tools/list", json!({}), &[]);
    assert_eq!(status, 200);
    assert_eq!(body["result"]["tools"].as_array().unwrap().len(), 16);
    assert!(body["result"]["ttlMs"].is_u64());
    let overview = json!({ "name": "clanker_overview", "arguments": {} });
    let (status, body) = modern(f.port, "tools/call", overview.clone(), &[]);
    assert_eq!(status, 200);
    assert!(body["result"]["structuredContent"].is_object());

    // Headers must mirror the body.
    for skew in [
        ("Mcp-Name", "clanker_git"),
        ("Mcp-Method", "tools/list"),
        ("MCP-Protocol-Version", "2025-06-18"),
    ] {
        let (status, body) = modern(f.port, "tools/call", overview.clone(), &[skew]);
        assert_eq!(
            (status, &body["error"]["code"]),
            (400, &json!(-32020)),
            "{skew:?}"
        );
    }
    for gone in ["ping", "initialize", "nope"] {
        let (status, body) = modern(f.port, gone, json!({}), &[]);
        assert_eq!((status, &body["error"]["code"]), (404, &json!(-32601)));
    }

    // A version nobody speaks is refused with the list, in either era.
    let path = format!("/mcp/{TOKEN}");
    let list = br#"{"jsonrpc":"2.0","id":3,"method":"tools/list"}"#;
    let (status, _, text) = http(
        f.port,
        "POST",
        &path,
        &[("MCP-Protocol-Version", "1999-01-01")],
        list,
    );
    let body: Value = serde_json::from_str(&text).unwrap();
    assert_eq!((status, &body["error"]["code"]), (400, &json!(-32022)));
    assert_eq!(body["error"]["data"]["supported"][1], "2025-11-25");
    let (status, _, text) = http(
        f.port,
        "POST",
        &path,
        &[("MCP-Protocol-Version", "2025-06-18")],
        list,
    );
    let body: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(status, 200);
    assert!(
        body["result"].get("resultType").is_none(),
        "older clients see no new fields"
    );
}

#[test]
fn only_chatgpt_and_this_computer_may_call_from_a_browser() {
    let f = fixture("origin");
    let path = format!("/mcp/{TOKEN}");
    let list = br#"{"jsonrpc":"2.0","id":3,"method":"tools/list"}"#;
    let status = |origin: &str| http(f.port, "POST", &path, &[("Origin", origin)], list).0;
    for ok in [
        "https://chatgpt.com",
        "https://platform.openai.com",
        "http://localhost:3000",
        "http://[::1]:80",
    ] {
        assert_eq!(status(ok), 200, "{ok}");
    }
    for bad in [
        "https://evil.example",
        "https://notopenai.com",
        "http://chatgpt.com",
        "https://chatgpt.com.evil.example",
        "https://evil.example/.chatgpt.com",
        "https://user@chatgpt.com",
        "https://chatgpt.com:x",
        "ftp://localhost",
        "https://[chatgpt.com]",
        "null",
    ] {
        assert_eq!(status(bad), 403, "{bad}");
    }
}

#[test]
fn a_message_can_only_name_a_shared_chat() {
    let f = fixture("chat-ref");
    let sent = call(
        f.port,
        "clanker_send_message",
        json!({ "text": "hi", "chatId": "1790000000000_00000000-0000-4000-8000-000000000000" }),
    );
    assert_eq!(sent["isError"], true, "{sent}");
    assert!(!thread_lines(&f)
        .iter()
        .any(|e| e["type"] == "message" && e["text"] == "hi"));
}

#[test]
fn arguments_of_the_wrong_type_are_refused_and_unknown_ones_ignored() {
    let f = fixture("arg-types");
    for (args, issue) in [
        (json!({}), "\"text\" is required."),
        (
            json!({ "text": "hi", "chatId": 7 }),
            "\"chatId\" must be of type string.",
        ),
        (json!("hi"), "\"arguments\" must be an object."),
    ] {
        let sent = call(f.port, "clanker_send_message", args);
        assert_eq!(sent["isError"], true, "{sent}");
        assert_eq!(sent["content"][0]["text"], issue);
    }
    let sent = call(
        f.port,
        "clanker_send_message",
        json!({ "text": "hi", "old": 1, "chatId": null }),
    );
    assert_eq!(sent["structuredContent"]["ok"], true, "{sent}");
}

#[test]
fn parallel_messages_are_all_recorded_whole() {
    let f = fixture("parallel");
    let port = f.port;
    let threads: Vec<_> = (0..8)
        .map(|n| {
            std::thread::spawn(move || {
                call(
                    port,
                    "clanker_send_message",
                    json!({ "text": format!("m{n}") }),
                )
            })
        })
        .collect();
    for t in threads {
        assert_eq!(t.join().unwrap()["structuredContent"]["ok"], true);
    }
    let sent = thread_lines(&f)
        .iter()
        .filter(|e| e["via"] == "bridge")
        .count();
    assert_eq!(sent, 8, "every line is whole and present");
}

#[test]
fn overview_and_read_chat_respect_projects_and_redact() {
    let f = fixture("read");
    let overview = call(f.port, "clanker_overview", json!({}));
    let projects = overview["structuredContent"]["projects"]
        .as_array()
        .unwrap();
    assert_eq!(
        projects.len(),
        1,
        "private and hidden projects stay out: {overview}"
    );
    assert_eq!(projects[0]["projectId"], "proj-allowed");
    let chat = &projects[0]["chats"][0];
    assert_eq!(chat["chatId"], "chat-allowed");
    assert_eq!(chat["running"], true);
    assert_eq!(chat["lastPrompt"], "Now add tests.");
    let text = overview["content"][0]["text"].as_str().unwrap();
    assert!(
        !text.contains("chat-personal")
            && !text.contains("chat-hidden")
            && !text.contains("chat-private")
    );

    let read = call(
        f.port,
        "clanker_read_chat",
        json!({ "chatId": "chat-allowed", "turns": 5 }),
    );
    let dump = read.to_string();
    assert!(!dump.contains("sk-proj-"), "{dump}");
    assert!(!dump.contains("a.b@example.com"), "{dump}");
    assert!(!dump.contains("SECRET TOOL OUTPUT"), "{dump}");
    let turns = read["structuredContent"]["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 2);
    assert!(turns[0]["prompt"].as_str().unwrap().contains("[redacted]"));

    for refused in [
        "chat-hidden",
        "chat-personal",
        "chat-private",
        "chat-missing",
        "../projects",
    ] {
        let res = call(f.port, "clanker_read_chat", json!({ "chatId": refused }));
        assert_eq!(res["isError"], true, "{refused}");
        assert_eq!(
            res["content"][0]["text"], "Chat not found, or not shared with you.",
            "{refused}"
        );
    }
}

#[test]
fn routing_privacy_overrides_existing_grants() {
    let f = fixture("routing");
    for config in [
        json!({"never_send":["ALLOWED"]}),
        json!({"never_send":["proj-allowed"]}),
        json!(null),
    ] {
        write_json(&f.dir.join("routing-config.json"), &config);
        assert_eq!(
            call(f.port, "clanker_overview", json!({}))["structuredContent"]["projects"],
            json!([])
        );
        assert_eq!(
            call(
                f.port,
                "clanker_read_chat",
                json!({"chatId":"chat-allowed"})
            )["isError"],
            true
        );
    }
}

#[test]
fn send_and_check_messages() {
    let f = fixture("thread");
    let sent = call(
        f.port,
        "clanker_send_message",
        json!({ "text": "Please review PR 12", "projectId": "proj-allowed", "chatId": "chat-allowed" }),
    );
    assert_eq!(sent["structuredContent"]["ok"], true);
    let lines = thread_lines(&f);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0]["type"], "message");
    assert_eq!(lines[0]["from"], "agent");
    assert_eq!(lines[0]["via"], "bridge");
    assert_eq!(lines[0]["projectId"], "proj-allowed");

    let refused = call(
        f.port,
        "clanker_send_message",
        json!({ "text": "x", "projectId": "proj-hidden" }),
    );
    assert_eq!(refused["isError"], true);
    let too_long = call(
        f.port,
        "clanker_send_message",
        json!({ "text": "a".repeat(8001) }),
    );
    assert_eq!(too_long["isError"], true);

    // The developer leaves two messages (one after a torn line from a crash).
    let file = f.dir.join(format!("people/{CONTACT}.jsonl"));
    let mut fh = fs::OpenOptions::new().append(true).open(&file).unwrap();
    writeln!(
        fh,
        r#"{{"id":"m1","ts":10,"type":"message","from":"me","text":"first","via":"local"}}"#
    )
    .unwrap();
    write!(fh, r#"{{"id":"m2","ts":20,"type":"message","from":"me","text":"second","chatId":"chat-allowed","via":"local"}}"#).unwrap();
    drop(fh);

    let checked = call(f.port, "clanker_check_messages", json!({}));
    let msgs = checked["structuredContent"]["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 2);
    assert_eq!(msgs[0]["id"], "m1");
    assert_eq!(msgs[1]["chatId"], "chat-allowed");
    let delivered: Vec<Value> = thread_lines(&f)
        .into_iter()
        .filter(|l| l["type"] == "delivered")
        .collect();
    assert_eq!(delivered.len(), 2);

    // Unacknowledged items come back; an ack retires them.
    let repeat = call(f.port, "clanker_check_messages", json!({}));
    assert_eq!(
        repeat["structuredContent"]["messages"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let acked = call(f.port, "clanker_ack", json!({ "eventIds": ["m1", "m2"] }));
    assert_eq!(
        acked["structuredContent"]["acknowledged"],
        json!(["m1", "m2"])
    );
    let again = call(f.port, "clanker_check_messages", json!({}));
    assert!(again["structuredContent"]["messages"]
        .as_array()
        .unwrap()
        .is_empty());

    // Agent can react with an emoji to a message; non-emoji text is rejected.
    let reacted = call(
        f.port,
        "clanker_react_message",
        json!({ "eventId": "m1", "emoji": "👍" }),
    );
    assert_eq!(reacted["structuredContent"]["ok"], true);
    assert_eq!(reacted["structuredContent"]["emoji"], "👍");
    let bad_react = call(
        f.port,
        "clanker_react_message",
        json!({ "eventId": "m1", "emoji": "not-an-emoji" }),
    );
    assert_eq!(bad_react["isError"], true);
    let react_events: Vec<Value> = thread_lines(&f)
        .into_iter()
        .filter(|l| l["type"] == "reaction")
        .collect();
    assert_eq!(react_events.len(), 1);
    assert_eq!(react_events[0]["ref"], "m1");
    assert_eq!(react_events[0]["by"], "agent");
}

#[test]
fn revoking_takes_effect_and_restart_is_idempotent() {
    let mut f = fixture("revoke");
    let path = format!("/mcp/{TOKEN}");
    let ping = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
    assert_eq!(rpc(f.port, &path, &ping).0, 200);

    let same = f
        .manager
        .start(
            &AgentBridgeStartParams {
                session_dir: f.dir.to_string_lossy().into_owned(),
                port: None,
            },
            shared(),
        )
        .unwrap();
    assert_eq!(same.port, f.port);

    // Taken port is an error, not a panic.
    let mut other = AgentBridgeManager::default();
    assert!(other
        .start(
            &AgentBridgeStartParams {
                session_dir: f.dir.to_string_lossy().into_owned(),
                port: Some(f.port),
            },
            shared(),
        )
        .is_err());

    std::thread::sleep(std::time::Duration::from_millis(20));
    write_json(
        &f.dir.join("people/bridge.json"),
        &json!({ "version": 1, "agents": [] }),
    );
    assert_eq!(rpc(f.port, &path, &ping).0, 401);
    assert!(!f.manager.stop().running);
}

fn b64url(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for c in bytes.chunks(3) {
        let n = (u32::from(c[0]) << 16)
            | (u32::from(*c.get(1).unwrap_or(&0)) << 8)
            | u32::from(*c.get(2).unwrap_or(&0));
        for i in 0..=c.len() {
            out.push(T[((n >> (18 - 6 * i)) & 63) as usize] as char);
        }
    }
    out
}

fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

#[test]
fn oauth_pairing_flow_grants_the_contacts_access() {
    let f = fixture("oauth");
    let port = f.port;
    let (status, _, body) = http(
        port,
        "GET",
        "/.well-known/oauth-protected-resource",
        &[],
        b"",
    );
    assert_eq!(status, 200);
    let prm: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(prm["resource"], "http://127.0.0.1/mcp");
    let (status, head, _) = http(
        port,
        "POST",
        "/mcp",
        &[("Content-Type", "application/json")],
        b"{}",
    );
    assert_eq!(status, 401);
    assert!(
        head.contains(
            "resource_metadata=\"http://127.0.0.1/.well-known/oauth-protected-resource\""
        ),
        "{head}"
    );

    let redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
    let (status, _, body) = http(
        port,
        "POST",
        "/oauth/register",
        &[("Content-Type", "application/json")],
        serde_json::to_vec(&json!({ "redirect_uris": [redirect], "client_name": "ChatGPT" }))
            .unwrap()
            .as_slice(),
    );
    assert_eq!(status, 201, "{body}");
    let client_id = serde_json::from_str::<Value>(&body).unwrap()["client_id"]
        .as_str()
        .unwrap()
        .to_owned();

    // The user clicked "Connect" in Clanker, which wrote a pairing code for this contact.
    let code = "K7PQ-4XZM";
    write_json(
        &f.dir.join("people/pairing.json"),
        &json!({ "codes": [{ "codeSha256": sha256_hex("K7PQ4XZM"), "contactId": CONTACT,
        "expiresAt": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64 + 600_000 }] }),
    );
    let verifier = "a-very-long-pkce-verifier-0123456789-abcdefghijklmnop";
    let challenge = b64url(&Sha256::digest(verifier.as_bytes()));
    let query = format!("response_type=code&client_id={}&redirect_uri={}&code_challenge={challenge}&code_challenge_method=S256&state=xyz&resource={}&scope=clanker",
        enc(&client_id), enc(redirect), enc("http://127.0.0.1/mcp"));
    let (status, _, page) = http(port, "GET", &format!("/oauth/authorize?{query}"), &[], b"");
    assert_eq!(status, 200);
    assert!(page.contains("<form"), "{page}");
    let wrong = format!("{query}&code=AAAA-BBBB");
    let (status, _, _) = http(
        port,
        "POST",
        "/oauth/authorize",
        &[("Content-Type", "application/x-www-form-urlencoded")],
        wrong.as_bytes(),
    );
    assert_ne!(status, 302);
    let form = format!("{query}&code={}", enc(&code.to_lowercase()));
    let (status, head, _) = http(
        port,
        "POST",
        "/oauth/authorize",
        &[("Content-Type", "application/x-www-form-urlencoded")],
        form.as_bytes(),
    );
    assert_eq!(status, 302, "{head}");
    let location = head
        .lines()
        .find_map(|l| l.strip_prefix("Location: "))
        .unwrap()
        .trim()
        .to_owned();
    assert!(
        location.starts_with(redirect)
            && location.contains("state=xyz")
            && location.contains("iss="),
        "{location}"
    );
    let auth_code = location
        .split(['?', '&'])
        .find_map(|kv| kv.strip_prefix("code="))
        .unwrap()
        .to_owned();

    let token_form = format!("grant_type=authorization_code&code={auth_code}&redirect_uri={}&client_id={}&code_verifier={verifier}&resource={}",
        enc(redirect), enc(&client_id), enc("http://127.0.0.1/mcp"));
    let (status, _, body) = http(
        port,
        "POST",
        "/oauth/token",
        &[("Content-Type", "application/x-www-form-urlencoded")],
        token_form.as_bytes(),
    );
    assert_eq!(status, 200, "{body}");
    let access = serde_json::from_str::<Value>(&body).unwrap()["access_token"]
        .as_str()
        .unwrap()
        .to_owned();
    // The code is single use.
    let (status, _, _) = http(
        port,
        "POST",
        "/oauth/token",
        &[("Content-Type", "application/x-www-form-urlencoded")],
        token_form.as_bytes(),
    );
    assert_eq!(status, 400);

    let bearer = format!("Bearer {access}");
    let (status, _, body) = http(port, "POST", "/mcp", &[("Content-Type", "application/json"), ("Authorization", &bearer)],
        br#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"clanker_overview","arguments":{}}}"#);
    assert_eq!(status, 200);
    assert!(body.contains("Allowed"), "{body}");

    // Disconnecting the contact revokes the OAuth grant at once.
    write_json(
        &f.dir.join("people/bridge.json"),
        &json!({ "version": 1, "agents": [] }),
    );
    let (status, _, _) = http(
        port,
        "POST",
        "/mcp",
        &[
            ("Content-Type", "application/json"),
            ("Authorization", &bearer),
        ],
        br#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#,
    );
    assert_eq!(status, 401);
    // ...and the grant is deleted, so connecting the same contact again later does not revive it.
    let store = fs::read_to_string(f.dir.join("people/oauth.json")).unwrap_or_default();
    assert!(!store.contains(CONTACT), "{store}");
}

#[test]
fn project_file_tools_read_a_granted_git_repo_only() {
    let f = fixture("files");
    let root = f.dir.join("a");
    fs::create_dir_all(root.join("src")).unwrap();
    let git = |args: &[&str]| {
        assert!(std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .status()
            .unwrap()
            .success())
    };
    git(&["init", "-q"]);
    fs::write(
        root.join("src/lib.rs"),
        "fn main() {\n    println!(\"hi\");\n}\n",
    )
    .unwrap();
    fs::write(root.join(".gitignore"), ".env\n").unwrap();
    fs::write(root.join(".env"), "TOKEN=abc\n").unwrap();
    git(&["add", "."]);
    git(&[
        "-c",
        "user.name=a",
        "-c",
        "user.email=a@b.c",
        "commit",
        "-q",
        "-m",
        "init",
    ]);
    let listed = call(
        f.port,
        "clanker_list_files",
        json!({ "projectId": "proj-allowed" }),
    );
    let paths: Vec<&str> = listed["structuredContent"]["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["path"].as_str().unwrap())
        .collect();
    assert!(
        paths.contains(&"src/lib.rs") && !paths.contains(&".env"),
        "{paths:?}"
    );
    let read = call(
        f.port,
        "clanker_read_file",
        json!({ "projectId": "proj-allowed", "path": "src/lib.rs" }),
    );
    assert!(read["structuredContent"]["content"]
        .as_str()
        .unwrap()
        .contains("println"));
    assert_eq!(
        call(
            f.port,
            "clanker_read_file",
            json!({ "projectId": "proj-allowed", "path": ".env" })
        )["isError"],
        true
    );
    assert_eq!(
        call(
            f.port,
            "clanker_read_file",
            json!({ "projectId": "proj-hidden", "path": "x" })
        )["isError"],
        true
    );
    let found = call(
        f.port,
        "clanker_search",
        json!({ "projectId": "proj-allowed", "query": "PRINTLN" }),
    );
    assert_eq!(
        found["structuredContent"]["matches"][0]["path"],
        "src/lib.rs"
    );
    let log = call(
        f.port,
        "clanker_git",
        json!({ "projectId": "proj-allowed", "mode": "log" }),
    );
    assert!(log["structuredContent"]["output"]
        .as_str()
        .unwrap()
        .contains("init"));
}

#[test]
fn read_file_attachment_alias_serves_task_attachments_for_clients_with_a_cached_tool_list() {
    let f = fixture("att-alias");
    let att_dir = f.dir.join(format!("people/attachments/{CONTACT}"));
    fs::create_dir_all(&att_dir).unwrap();
    let body: String = (0..9000).map(|i| format!("line {i}\n")).collect();
    fs::write(att_dir.join("att_ctx00001_recent-chat.txt"), &body).unwrap();
    let task = |task_id: &str, project: &str, att: &str| {
        json!({
            "id": format!("e-{task_id}"), "ts": 50, "type": "task", "taskId": task_id, "projectId": project,
            "prompt": "Fix it", "attachments": [{ "id": att, "name": "recent-chat.txt", "mime": "text/plain", "size": body.len(), "kind": "context" }]
        })
    };
    let lines = [
        task("task-alias-1", "proj-allowed", "att_ctx00001"),
        task("task-alias-2", "proj-hidden", "att_hid00002"),
    ];
    fs::write(att_dir.join("att_hid00002_recent-chat.txt"), "hidden").unwrap();
    let jsonl: String = lines.iter().map(|l| format!("{l}\n")).collect();
    fs::write(f.dir.join(format!("people/{CONTACT}.jsonl")), jsonl).unwrap();

    // Page through the whole attachment with startLine = nextStartLine, exactly like a project file.
    let mut text = String::new();
    let mut start = 1u64;
    for _ in 0..20 {
        let page = call(
            f.port,
            "clanker_read_file",
            json!({ "projectId": "proj-allowed", "path": "attachments/att_ctx00001", "startLine": start }),
        );
        assert_ne!(page["isError"], true, "{page}");
        let data = &page["structuredContent"];
        text.push_str(
            data["text"]
                .as_str()
                .or(data["content"].as_str())
                .unwrap_or_default(),
        );
        match data["nextStartLine"].as_u64() {
            Some(next) => start = next,
            None => break,
        }
    }
    assert_eq!(text, body, "paged alias reads reassemble the exact bytes");
    // Same authorization as clanker_read_attachment: an attachment of an ungranted project stays hidden.
    let hidden = call(
        f.port,
        "clanker_read_file",
        json!({ "projectId": "proj-allowed", "path": "attachments/att_hid00002" }),
    );
    assert_eq!(hidden["isError"], true, "{hidden}");
    assert_eq!(
        call(
            f.port,
            "clanker_read_file",
            json!({ "projectId": "proj-allowed", "path": "attachments/../bridge.json" })
        )["isError"],
        true
    );
}

#[test]
fn task_checkpoint_and_cached_alias_share_project_scope() {
    let f = fixture("task-checkpoint");
    let rows = [
        json!({"id":"task-event", "type":"task", "taskId":"task-public", "projectId":"proj-allowed",
            "prompt":"Long prompt not included", "chatId":"chat-allowed", "intent":"review",
            "repo":{"baseSha":"0123456789abcdef", "syncMode":"clean", "instructions":"omit this"},
            "attachments":[{"id":"att_readme", "name":"README.md", "kind":"file"}]}),
        json!({"id":"private-task-event", "type":"task", "taskId":"task-private", "projectId":"proj-private"}),
        json!({"id":"completion", "type":"task-update", "taskId":"task-public", "status":"done",
            "result":{"summary":"Reviewed", "tests":"Static check", "decisions":"Use stable API", "openQuestions":"Test Windows"}}),
        json!({"id":"landing", "type":"task-landed", "taskId":"task-public", "branch":"dots/task",
            "worktree":"/local/path-not-returned"}),
    ];
    let log: String = rows.iter().map(|row| format!("{row}\n")).collect();
    fs::write(f.dir.join(format!("people/{CONTACT}.jsonl")), log).unwrap();
    let direct = call(f.port, "clanker_task_get", json!({"taskId":"task-public"}));
    let alias = call(
        f.port,
        "clanker_read_file",
        json!({"projectId":"proj-allowed","path":"tasks/task-public"}),
    );
    assert_eq!(direct["structuredContent"], alias["structuredContent"]);
    let state = &direct["structuredContent"];
    assert_eq!(state["status"], "done");
    assert_eq!(state["summary"], "Reviewed");
    assert_eq!(state["decisions"], "Use stable API");
    assert_eq!(state["openQuestions"], "Test Windows");
    assert_eq!(state["tests"], "Static check");
    assert_eq!(state["snapshot"]["syncMode"], "clean");
    assert_eq!(state["landing"]["status"], "ready");
    assert_eq!(state["evidence"]["attachments"][0]["id"], "att_readme");
    assert!(state.get("prompt").is_none());
    assert!(state["landing"].get("worktree").is_none());
    for (tool, args) in [
        ("clanker_task_get", json!({"taskId":"task-private"})),
        (
            "clanker_read_file",
            json!({"projectId":"proj-private","path":"tasks/task-private"}),
        ),
        (
            "clanker_read_file",
            json!({"projectId":"proj-hidden","path":"tasks/task-public"}),
        ),
    ] {
        assert_eq!(call(f.port, tool, args)["isError"], true);
    }
    write_json(
        &f.dir.join("routing-config.json"),
        &json!({"never_send":["proj-allowed"]}),
    );
    assert_eq!(
        call(f.port, "clanker_task_get", json!({"taskId":"task-public"}))["isError"],
        true
    );
}
