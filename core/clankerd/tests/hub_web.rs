//! The hub's web page over real HTTP: pairing, what each kind of device may do, and following a chat.
#![cfg(unix)]

mod common;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use common::{auth_frame, wait_until, Client};
use serde_json::{json, Value};

/// Waits for `go`, then ends. The first text arrives before that.
const FAKE_CLAUDE: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "2.1.0 (Claude Code)"; exit 0 ;;
  auth) echo '{"loggedIn": true}'; exit 0 ;;
esac
printf '%s\n' "$*" >> "$HOME/args.log"
input=$(head -n 1)
echo '{"type":"system","subtype":"init","session_id":"session-1","model":"sonnet"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"first half "}]}}'
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"cat private-file"}}]}}'
case "$input" in *please-wait*) while [ ! -e "$HOME/go" ]; do sleep 0.02; done ;; esac
echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"private-output"}]}}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"second half"}]}}'
echo '{"type":"result","subtype":"success","is_error":false,"session_id":"session-1","result":"x"}'
"#;

struct World {
    home: PathBuf,
    hub: Child,
    address: String,
    port: u16,
}

struct Reply {
    status: u16,
    head: String,
    body: Value,
}

impl World {
    fn new() -> (Self, Client) {
        let home = common::temp_dir("clanker-web");
        let claude = home.join(".local/bin/claude");
        std::fs::create_dir_all(claude.parent().unwrap()).unwrap();
        std::fs::write(&claude, FAKE_CLAUDE).unwrap();
        std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut world = Self {
            hub: Self::start(&home),
            home,
            address: String::new(),
            port: 0,
        };
        let mut owner = world.link();
        let status = ok(
            &mut owner,
            json!({ "action": "set", "enabled": true, "reach": "local", "port": 0 }),
        );
        assert_eq!(status["running"], true, "{status}");
        world.found(&status);
        (world, owner)
    }

    fn start(home: &std::path::Path) -> Child {
        Command::new(env!("CARGO_BIN_EXE_clankerd"))
            .arg("hub")
            .env_clear()
            .env("HOME", home)
            .env("PATH", "/usr/bin:/bin")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap()
    }

    fn found(&mut self, status: &Value) {
        let url = status["url"].as_str().unwrap();
        self.address = url.trim_start_matches("http://").to_owned();
        self.port = self.address.rsplit(':').next().unwrap().parse().unwrap();
    }

    /// The owner's own connection, as it comes in over SSH.
    fn link(&self) -> Client {
        let file = self.home.join(".clanker/hub/daemon.json");
        let mut state = Value::Null;
        assert!(wait_until(Duration::from_secs(10), || {
            state = std::fs::read(&file)
                .ok()
                .and_then(|raw| serde_json::from_slice(&raw).ok())
                .unwrap_or_default();
            state["pid"] == self.hub.id()
                && std::os::unix::net::UnixStream::connect(state["endpoint"].as_str().unwrap_or(""))
                    .is_ok()
        }));
        let mut client = Client::connect(state["endpoint"].as_str().unwrap());
        let token = state["token"].as_str().unwrap();
        assert_eq!(client.request(&auth_frame("a", token))["ok"], true);
        client
    }

    fn raw(&self, text: &str) -> TcpStream {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        stream.write_all(text.as_bytes()).unwrap();
        stream
    }

    fn ask(&self, text: &str) -> Reply {
        let mut all = String::new();
        self.raw(text).read_to_string(&mut all).unwrap();
        let (head, body) = all.split_once("\r\n\r\n").unwrap();
        Reply {
            status: head.split(' ').nth(1).unwrap().parse().unwrap(),
            head: head.to_owned(),
            body: serde_json::from_str(body).unwrap_or(Value::Null),
        }
    }

    fn get(&self, path: &str, cookie: &str) -> Reply {
        self.ask(&format!(
            "GET {path} HTTP/1.1\r\nHost: {}\r\nCookie: {cookie}\r\n\r\n",
            self.address
        ))
    }

    fn post(&self, path: &str, cookie: &str, body: &Value) -> Reply {
        let body = body.to_string();
        self.ask(&format!(
            "POST {path} HTTP/1.1\r\nHost: {0}\r\nOrigin: http://{0}\r\nX-Clanker: 1\r\nCookie: {cookie}\r\n\
             Content-Length: {1}\r\n\r\n{body}",
            self.address,
            body.len()
        ))
    }

    /// Pairs a device and returns its cookie.
    fn device(&self, owner: &mut Client, invite: Value) -> String {
        let invited = ok(owner, invite);
        let paired = self.post(
            "/api/pair",
            "",
            &json!({ "code": invited["code"], "name": "Phone" }),
        );
        assert_eq!(paired.status, 200, "{}", paired.body);
        cookie_of(&paired)
    }
}

impl Drop for World {
    fn drop(&mut self) {
        let _ = self.hub.kill();
        let _ = self.hub.wait();
        let _ = std::fs::remove_dir_all(&self.home);
    }
}

fn cookie_of(reply: &Reply) -> String {
    let line = reply
        .head
        .lines()
        .find(|l| l.starts_with("Set-Cookie: "))
        .unwrap();
    assert!(
        line.contains("HttpOnly") && line.contains("SameSite=Strict"),
        "{line}"
    );
    line["Set-Cookie: ".len()..]
        .split(';')
        .next()
        .unwrap()
        .to_owned()
}

fn call(client: &mut Client, method: &str, params: Value) -> Value {
    client.request(
        &json!({ "v": 1, "kind": "req", "id": method, "method": method, "params": params }),
    )
}

fn ok(client: &mut Client, params: Value) -> Value {
    let res = call(client, "clanker/hub.web", params);
    assert_eq!(res["ok"], true, "{res}");
    res["result"].clone()
}

fn chat(client: &mut Client, id: &str, text: &str) {
    let res = call(
        client,
        "clanker/hub.send",
        json!({ "chatId": id, "id": format!("{id}-m1"), "text": text, "agent": "claude", "permissionMode": "fullAccess" }),
    );
    assert_eq!(res["result"]["state"], "started", "{res}");
}

/// Reads events until one of this name fits.
fn next_event(
    lines: &mut impl Iterator<Item = std::io::Result<String>>,
    name: &str,
    fits: impl Fn(&Value) -> bool,
) -> Value {
    let mut current = String::new();
    for line in lines {
        let line = line.expect("the stream stays open");
        if let Some(event) = line.strip_prefix("event: ") {
            event.clone_into(&mut current);
        } else if let Some(data) = line.strip_prefix("data: ") {
            let data: Value = serde_json::from_str(data).unwrap();
            if current == name && fits(&data) {
                return data;
            }
        }
    }
    panic!("the stream ended before `{name}`");
}

#[test]
fn a_code_works_once_and_a_device_can_be_removed() {
    let (mut world, mut owner) = World::new();
    assert_eq!(world.get("/api/chats/x", "").status, 401);
    assert_eq!(
        world.get("/", "").status,
        200,
        "the page itself has no secrets"
    );
    let page = world.get("/", "");
    assert!(page.head.contains("default-src 'none'"), "{}", page.head);

    let invited = ok(&mut owner, json!({ "action": "invite", "role": "owner" }));
    let code = invited["code"].as_str().unwrap().to_lowercase();
    assert!(
        invited["url"].as_str().unwrap().contains("/#pair="),
        "the code stays out of requests"
    );
    let body = json!({ "code": code, "name": "Phone" });
    let paired = world.post("/api/pair", "", &body);
    assert_eq!(paired.body["device"]["role"], "owner", "{}", paired.body);
    let cookie = cookie_of(&paired);
    assert_eq!(world.post("/api/pair", "", &body).status, 400, "used up");
    assert_eq!(world.get("/api/me", &cookie).status, 200);

    // What is stored does not help a thief of the file.
    let saved = std::fs::read_to_string(world.home.join(".clanker/hub/web.json")).unwrap();
    let key = cookie.split('.').next_back().unwrap();
    assert!(!saved.contains(key) && !saved.to_lowercase().contains(&code));

    // The hub restarts, for example for an update: the device stays paired and the page comes back.
    drop(owner);
    world.hub.kill().unwrap();
    world.hub.wait().unwrap();
    world.hub = World::start(&world.home);
    let mut owner = world.link();
    let mut status = Value::Null;
    assert!(wait_until(Duration::from_secs(5), || {
        status = ok(&mut owner, json!({ "action": "status" }));
        status["running"] == true
    }));
    world.found(&status);
    assert_eq!(world.get("/api/me", &cookie).status, 200);

    // Removing it ends an open page at once.
    let stream = world.raw(&format!(
        "GET /api/events HTTP/1.1\r\nHost: {}\r\nCookie: {cookie}\r\n\r\n",
        world.address
    ));
    let mut lines = BufReader::new(stream).lines();
    next_event(&mut lines, "chats", |_| true);
    let id = status["devices"][0]["id"].clone();
    ok(&mut owner, json!({ "action": "remove", "id": id }));
    next_event(&mut lines, "signedout", |_| true);
    assert_eq!(world.get("/api/me", &cookie).status, 401);

    for _ in 0..25 {
        world.post("/api/pair", "", &json!({ "code": "AAAAAAAAAA" }));
    }
    let blocked = world.post("/api/pair", "", &json!({ "code": "AAAAAAAAAA" }));
    assert_eq!(blocked.status, 429, "guessing is slowed down");

    let off = ok(&mut owner, json!({ "action": "set", "enabled": false }));
    assert_eq!(off["running"], false);
    assert!(TcpStream::connect(("127.0.0.1", world.port)).is_err());
}

#[test]
fn whoever_only_holds_connections_open_locks_nobody_out() {
    let (world, mut owner) = World::new();
    let phone = world.device(&mut owner, json!({ "action": "invite", "role": "owner" }));
    chat(&mut owner, "chat-1", "hello");
    let guest = world.device(
        &mut owner,
        json!({ "action": "invite", "role": "guest", "chats": ["chat-1"] }),
    );
    let silent: Vec<TcpStream> = (0..100).map(|_| world.raw("GET / HTTP/1.1\r\n")).collect();
    let slow: Vec<TcpStream> = (0..80)
        .map(|_| {
            world.raw(&format!(
                "POST /api/chats/chat-1/suggest HTTP/1.1\r\nHost: {0}\r\nOrigin: http://{0}\r\nX-Clanker: 1\r\nCookie: {guest}\r\nContent-Length: 9999\r\n\r\n",
                world.address
            ))
        })
        .collect();
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(world.get("/api/me", &phone).status, 200);
    assert_eq!(world.get("/", "").status, 200);
    assert_eq!(world.get("/api/me", &guest).status, 503, "its own places");
    drop((silent, slow));

    // Which name was asked for has to be said, once.
    for head in ["", "Host: \r\n"] {
        let mut stream = world.raw(&format!("GET /api/me HTTP/1.1\r\n{head}\r\n"));
        let mut answer = String::new();
        std::io::Read::read_to_string(&mut stream, &mut answer).unwrap();
        assert!(answer.starts_with("HTTP/1.1 421 "), "{answer}");
    }
}

#[test]
fn a_phone_follows_a_running_chat_and_continues_it() {
    let (world, mut owner) = World::new();
    let phone = world.device(
        &mut owner,
        json!({ "action": "invite", "role": "owner", "name": "My phone" }),
    );
    chat(&mut owner, "chat-1", "please-wait");
    let stream = world.raw(&format!(
        "GET /api/events?chat=chat-1 HTTP/1.1\r\nHost: {}\r\nCookie: {phone}\r\n\r\n",
        world.address
    ));
    let mut lines = BufReader::new(stream).lines();
    let card = next_event(&mut lines, "chats", |_| true);
    assert_eq!(card["chats"][0]["state"], "running");
    let shown = next_event(&mut lines, "chat", |_| true);
    assert_eq!(shown["messages"][0]["text"], "please-wait");
    next_event(&mut lines, "live", |l| {
        l["tools"][0][1]["command"] == "cat private-file"
    });
    // What was said elsewhere cannot go in now, and the editor has to know.
    let elsewhere = json!({ "chatId": "chat-1", "messages": [{ "id": "h1", "role": "user", "text": "at home" }] });
    let refused = call(&mut owner, "clanker/hub.open", elsewhere);
    assert_eq!(refused["error"]["code"], "CHAT_RUNNING", "{refused}");
    std::fs::write(world.home.join("go"), "").unwrap();
    let done = next_event(&mut lines, "chat", |c| c["running"].is_null());
    assert_eq!(done["messages"][1]["tools"][0]["output"], "private-output");
    assert!(done["messages"][1]["text"]
        .as_str()
        .unwrap()
        .contains("second half"));

    let sent = world.post(
        "/api/chats/chat-1/send",
        &phone,
        &json!({ "id": "p1", "text": "and now this" }),
    );
    assert_eq!(sent.body["state"], "started", "{}", sent.body);
    let after = next_event(&mut lines, "chat", |c| {
        c["running"].is_null() && c["total"] == 4
    });
    assert_eq!(after["messages"][2]["from"], "My phone");

    // Loosening the permissions is not for a phone.
    let sent = world.post(
        "/api/chats/chat-1/send",
        &phone,
        &json!({ "id": "p2", "text": "x", "permissionMode": "fullAccess" }),
    );
    assert_eq!(sent.status, 403);

    // A new chat; the same request again changes nothing.
    let new = json!({ "chatId": "new-1", "id": "n1", "text": "hello", "choice": { "agent": "claude" }, "permissionMode": "ask" });
    assert_eq!(
        world.post("/api/chats", &phone, &new).body["state"],
        "started"
    );
    assert_eq!(
        world.post("/api/chats", &phone, &new).body["state"],
        "known"
    );
    let start = world.get("/api/new", &phone);
    assert_eq!(start.body["used"][0]["agent"], "claude", "{}", start.body);

    // One that is refused leaves nothing behind, and the same id is free for another try.
    let rules = world.home.join(".clanker/hub/rules.json");
    std::fs::write(&rules, json!({ "promptCheck": "exit 1" }).to_string()).unwrap();
    let new = |id: &str| json!({ "chatId": id, "id": "n2", "text": "hello", "choice": { "agent": "claude" } });
    let known = |owner: &mut Client, id: &str| {
        let list = call(owner, "clanker/hub.chats", json!({}));
        let chats = list["result"]["chats"].as_array().unwrap().clone();
        chats.iter().any(|c| c["id"] == id)
    };
    // The hub looks at its rules every few seconds.
    let mut tries = 0..100;
    let refused = loop {
        let id = format!("new-2-{}", tries.next().expect("the rule to count"));
        if world.post("/api/chats", &phone, &new(&id)).status >= 400 {
            break id;
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    assert!(!known(&mut owner, &refused));
    std::fs::remove_file(&rules).unwrap();
    while world.post("/api/chats", &phone, &new(&refused)).status >= 400 {
        tries.next().expect("the rule to be gone");
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(known(&mut owner, &refused));

    // A file from the phone lands in this chat's own folder, whatever its name claims.
    let upload = world.ask(&format!(
        "POST /api/chats/chat-1/files?name=..%2F..%2Fphoto.png HTTP/1.1\r\nHost: {}\r\nX-Clanker: 1\r\nCookie: {phone}\r\nContent-Length: 4\r\n\r\nabcd",
        world.address
    ));
    let path = PathBuf::from(upload.body["path"].as_str().unwrap());
    assert!(
        path.starts_with(world.home.join(".clanker/hub/attachments/chat-1")),
        "{}",
        path.display()
    );
    assert_eq!(std::fs::read(path).unwrap(), b"abcd");
}

#[test]
fn guests_viewers_and_other_pages_are_kept_in_their_place() {
    let (world, mut owner) = World::new();
    std::fs::write(world.home.join("go"), "").unwrap();
    chat(&mut owner, "shared", "look at this");
    chat(&mut owner, "secret", "nobody else sees this");
    assert!(wait_until(Duration::from_secs(10), || {
        let list = call(&mut owner, "clanker/hub.chats", json!({}));
        list["result"]["chats"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["state"] == "idle")
    }));

    let res = call(
        &mut owner,
        "clanker/hub.web",
        json!({ "action": "invite", "role": "guest" }),
    );
    assert_eq!(
        res["ok"], false,
        "a guest is always invited to certain chats"
    );
    let guest = world.device(
        &mut owner,
        json!({ "action": "invite", "role": "guest", "name": "Sam", "chats": ["shared"] }),
    );
    let seen = world.get("/api/chats/shared", &guest);
    let text = seen.body.to_string();
    assert!(text.contains("second half"), "{text}");
    assert!(
        !text.contains("private-file") && !text.contains("private-output") && !text.contains("cwd"),
        "{text}"
    );
    for path in ["/api/chats/secret", "/api/chats/nothing-here"] {
        let reply = world.get(path, &guest);
        assert_eq!(
            (reply.status, reply.body["error"]["code"].as_str()),
            (404, Some("NOT_FOUND"))
        );
    }
    let stream = world.raw(&format!(
        "GET /api/events?chat=secret HTTP/1.1\r\nHost: {}\r\nCookie: {guest}\r\n\r\n",
        world.address
    ));
    let mut lines = BufReader::new(stream).lines();
    let list = next_event(&mut lines, "chats", |_| true);
    assert_eq!(list["chats"].as_array().unwrap().len(), 1);
    next_event(&mut lines, "gone", |_| true);

    for (what, body) in [
        ("send", json!({ "id": "g1", "text": "run this" })),
        ("stop", json!({})),
        ("approve", json!({ "actionId": "a", "approved": true })),
        ("answer", json!({ "actionId": "a", "answers": {} })),
        ("decide", json!({ "id": "a", "accept": true })),
        ("update", json!({ "title": "mine" })),
        ("files", json!({})),
    ] {
        let reply = world.post(&format!("/api/chats/shared/{what}"), &guest, &body);
        assert_eq!(reply.status, 403, "{what}: {}", reply.body);
    }
    assert_eq!(world.get("/api/chats/shared/changes", &guest).status, 404);
    assert_eq!(world.get("/api/new", &guest).status, 403);
    assert_eq!(world.post("/api/chats", &guest, &json!({})).status, 403);
    let idea = world.post(
        "/api/chats/shared/suggest",
        &guest,
        &json!({ "text": "try this" }),
    );
    assert_eq!(idea.status, 200, "{}", idea.body);

    // Another guest loses access together with the chat.
    chat(&mut owner, "short", "soon gone");
    let other = world.device(
        &mut owner,
        json!({ "action": "invite", "role": "guest", "name": "Kim", "chats": ["short"] }),
    );
    assert!(wait_until(Duration::from_secs(10), || {
        call(
            &mut owner,
            "clanker/hub.delete",
            json!({ "chatId": "short" }),
        )["ok"]
            == true
    }));
    assert_eq!(world.get("/api/me", &other).status, 401);

    let viewer = world.device(&mut owner, json!({ "action": "invite", "role": "viewer" }));
    let seen = world.get("/api/chats/shared", &viewer);
    assert_eq!(seen.body["suggestions"][0]["from"], "Sam");
    assert_eq!(world.get("/api/chats/secret", &viewer).status, 200);
    for what in ["send", "suggest", "stop"] {
        let reply = world.post(
            &format!("/api/chats/shared/{what}"),
            &viewer,
            &json!({ "id": "v", "text": "x" }),
        );
        assert_eq!(reply.status, 403, "{what}");
    }
    // Only the suggestion was added; nothing ran.
    assert_eq!(seen.body["total"], 2);

    // A page from somewhere else that the owner's browser happens to have open.
    let own = world.device(&mut owner, json!({ "action": "invite", "role": "owner" }));
    let body = "{\"id\":\"e1\",\"text\":\"x\"}";
    for headers in [
        "Origin: http://evil.example\r\nX-Clanker: 1\r\n",
        "Content-Type: text/plain\r\n",
    ] {
        let reply = world.ask(&format!(
            "POST /api/chats/shared/send HTTP/1.1\r\nHost: {}\r\nCookie: {own}\r\n{headers}Content-Length: {}\r\n\r\n{body}",
            world.address,
            body.len()
        ));
        assert_eq!(reply.status, 403, "{headers}");
    }
    // A web page whose own name points to this computer.
    let reply = world.ask(
        "POST /api/pair HTTP/1.1\r\nHost: evil.example\r\nOrigin: http://evil.example\r\nX-Clanker: 1\r\nContent-Length: 0\r\n\r\n",
    );
    assert_eq!(reply.status, 421);
    // The event stream only goes one way.
    let mut stream = world.raw(&format!(
        "GET /api/events HTTP/1.1\r\nHost: {}\r\nCookie: {guest}\r\n\r\n",
        world.address
    ));
    let mut first = [0u8; 64];
    stream.read_exact(&mut first).unwrap();
    stream.write_all(b"more").unwrap();
    let started = std::time::Instant::now();
    let _ = stream.read_to_end(&mut Vec::new());
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "it ends instead of answering"
    );
    // Removed while its request is still on the way.
    let mut late = world.raw(&format!(
        "POST /api/chats/shared/send HTTP/1.1\r\nHost: {0}\r\nX-Clanker: 1\r\nCookie: {own}\r\nContent-Length: {1}\r\n\r\n",
        world.address,
        body.len()
    ));
    std::thread::sleep(Duration::from_millis(200));
    let id = own.split_once('=').unwrap().1.split_once('.').unwrap().0;
    ok(&mut owner, json!({ "action": "remove", "id": id }));
    late.write_all(body.as_bytes()).unwrap();
    let mut answer = String::new();
    late.read_to_string(&mut answer).unwrap();
    assert!(answer.starts_with("HTTP/1.1 401"), "{answer}");
    let own = world.device(&mut owner, json!({ "action": "invite", "role": "owner" }));
    // Nothing on the page's side reaches the settings.
    assert_eq!(world.post("/api/web", &own, &json!({})).status, 404);
}
