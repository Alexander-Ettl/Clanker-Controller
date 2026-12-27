//! Slack and Teams with a stand-in for both: news goes out, tasks come in, and only the owner starts them.
#![cfg(unix)]

mod common;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{auth_frame, wait_until, Client};
use serde_json::{json, Value};

const FAKE_CLAUDE: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "2.1.0 (Claude Code)"; exit 0 ;;
  auth) echo '{"loggedIn": true}'; exit 0 ;;
esac
input=$(head -n 1)
printf '%s\n' "$*" "$input" >> "$HOME/input.log"
echo '{"type":"system","subtype":"init","session_id":"session-1","model":"sonnet"}'
case "$input" in *break-down*) exit 3 ;; esac
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"The menu closes <now> & stays closed."}]}}'
echo '{"type":"result","subtype":"success","is_error":false,"session_id":"session-1","result":"x"}'
"#;

/// Base64 of `0123456789abcdef0123456789abcdef`.
const TEAMS_KEY: &str = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";

#[derive(Default)]
struct Talk {
    /// What people wrote: (thread or empty, message).
    messages: Vec<(String, Value)>,
    /// What Clanker posted: (path, authorization, body).
    posted: Vec<(String, String, Value)>,
    token_works: bool,
}

/// Answers like slack.com, hooks.slack.com and a Teams workflow.
struct StandIn {
    port: u16,
    talk: Arc<Mutex<Talk>>,
}

impl StandIn {
    fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let talk = Arc::new(Mutex::new(Talk {
            token_works: true,
            ..Talk::default()
        }));
        let shared = Arc::clone(&talk);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let _ = Self::answer(stream, &shared);
            }
        });
        Self { port, talk }
    }

    fn answer(mut stream: TcpStream, talk: &Mutex<Talk>) -> std::io::Result<()> {
        let mut reader = BufReader::new(stream.try_clone()?);
        let (mut first, mut auth, mut length) = (String::new(), String::new(), 0);
        reader.read_line(&mut first)?;
        loop {
            let mut line = String::new();
            reader.read_line(&mut line)?;
            let line = line.trim_end();
            if line.is_empty() {
                break;
            }
            if let Some((name, value)) = line.split_once(": ") {
                match name.to_ascii_lowercase().as_str() {
                    "authorization" => value.clone_into(&mut auth),
                    "content-length" => length = value.parse().unwrap(),
                    _ => {}
                }
            }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body)?;
        let target = first.split(' ').nth(1).unwrap_or("").to_owned();
        let (path, query) = target.split_once('?').unwrap_or((&target, ""));
        let param = |name: &str| {
            query
                .split('&')
                .find_map(|p| p.strip_prefix(&format!("{name}=")))
                .unwrap_or("")
                .to_owned()
        };
        let mut talk = talk.lock().unwrap();
        let since = |thread: &str, talk: &Talk| {
            let after: f64 = param("oldest").parse().unwrap_or(0.0);
            let mut found: Vec<Value> = talk
                .messages
                .iter()
                .filter(|(place, m)| {
                    place == thread && m["ts"].as_str().unwrap().parse::<f64>().unwrap() > after
                })
                .map(|(_, m)| m.clone())
                .collect();
            found.reverse(); // the newest first, like Slack
            json!({ "ok": true, "messages": found })
        };
        let reply = match path {
            "/api/auth.test" if talk.token_works => json!({ "ok": true, "user_id": "U0BOT" }),
            _ if path.starts_with("/api/") && !talk.token_works => {
                json!({ "ok": false, "error": "token_revoked" })
            }
            "/api/conversations.history" => since("", &talk),
            "/api/conversations.replies" => since(&param("ts"), &talk),
            "/api/users.info" => {
                json!({ "ok": true, "user": { "profile": { "display_name": "Kim" } } })
            }
            _ => {
                talk.posted.push((
                    path.to_owned(),
                    auth,
                    serde_json::from_slice(&body).unwrap_or_default(),
                ));
                json!({ "ok": true })
            }
        };
        let reply = if path.starts_with("/hook") {
            "ok".to_owned()
        } else {
            reply.to_string()
        };
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",
            reply.len()
        )
    }

    fn says(&self, thread: &str, ts: &str, text: &str) {
        let mut message = json!({ "type": "message", "user": "U0KIM", "text": text, "ts": ts });
        if !thread.is_empty() {
            message["thread_ts"] = json!(thread);
        }
        let mut talk = self.talk.lock().unwrap();
        talk.messages.push((thread.to_owned(), message));
    }

    fn shows_again(&self, thread: &str, ts: &str, text: &str) {
        let message = json!({ "type": "message", "subtype": "thread_broadcast", "user": "U0KIM", "text": text, "ts": ts, "thread_ts": thread });
        let mut talk = self.talk.lock().unwrap();
        talk.messages.push((String::new(), message.clone()));
        talk.messages.push((thread.to_owned(), message));
    }

    /// Waits for a post that contains `text` and returns it.
    fn heard(&self, text: &str) -> (String, String, Value) {
        let mut found = None;
        let ok = wait_until(Duration::from_secs(10), || {
            let talk = self.talk.lock().unwrap();
            found = talk
                .posted
                .iter()
                .find(|(_, _, body)| body.to_string().contains(text))
                .cloned();
            found.is_some()
        });
        assert!(
            ok,
            "nobody said “{text}”: {:?}",
            self.talk.lock().unwrap().posted
        );
        found.unwrap()
    }

    fn count(&self, text: &str) -> usize {
        let talk = self.talk.lock().unwrap();
        talk.posted
            .iter()
            .filter(|(_, _, body)| body.to_string().contains(text))
            .count()
    }
}

struct World {
    home: PathBuf,
    hub: Child,
    owner: Client,
    slack: StandIn,
}

impl World {
    fn new() -> Self {
        let home = common::temp_dir("clanker-channels");
        let claude = home.join(".local/bin/claude");
        std::fs::create_dir_all(claude.parent().unwrap()).unwrap();
        std::fs::write(&claude, FAKE_CLAUDE).unwrap();
        std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
        let slack = StandIn::start();
        let hub = Command::new(env!("CARGO_BIN_EXE_clankerd"))
            .arg("hub")
            .env_clear()
            .env("HOME", &home)
            .env("PATH", "/usr/bin:/bin")
            .env(
                "CLANKER_SLACK_API",
                format!("http://127.0.0.1:{}/api", slack.port),
            )
            .env("CLANKER_CHANNEL_LOOK_MS", "50")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let file = home.join(".clanker/hub/daemon.json");
        let mut state = Value::Null;
        assert!(wait_until(Duration::from_secs(10), || {
            state = std::fs::read(&file)
                .ok()
                .and_then(|raw| serde_json::from_slice(&raw).ok())
                .unwrap_or_default();
            std::os::unix::net::UnixStream::connect(state["endpoint"].as_str().unwrap_or(""))
                .is_ok()
        }));
        let mut owner = Client::connect(state["endpoint"].as_str().unwrap());
        let token = state["token"].as_str().unwrap();
        assert_eq!(owner.request(&auth_frame("a", token))["ok"], true);
        Self {
            home,
            hub,
            owner,
            slack,
        }
    }

    fn call(&mut self, method: &str, params: Value) -> Value {
        self.owner.request(
            &json!({ "v": 1, "kind": "req", "id": method, "method": method, "params": params }),
        )
    }

    fn ok(&mut self, method: &str, params: Value) -> Value {
        let res = self.call(method, params);
        assert_eq!(res["ok"], true, "{res}");
        res["result"].clone()
    }

    fn channels(&mut self, params: Value) -> Value {
        self.ok("clanker/hub.channels", params)
    }

    fn cards(&mut self) -> Vec<Value> {
        self.ok("clanker/hub.chats", json!({}))["chats"]
            .as_array()
            .unwrap()
            .clone()
    }

    fn card(&mut self, fits: impl Fn(&Value) -> bool) -> Value {
        let mut found = None;
        assert!(wait_until(Duration::from_secs(10), || {
            found = self.cards().into_iter().find(&fits);
            found.is_some()
        }));
        found.unwrap()
    }

    fn started(&self) -> String {
        std::fs::read_to_string(self.home.join("input.log")).unwrap_or_default()
    }

    fn slack_app(&mut self) -> String {
        let done = self.channels(json!({ "action": "add", "kind": "slack", "name": "#web", "token": "xoxb-1-abc", "channel": "https://team.slack.com/archives/C0WEB?ref=x" }));
        done["added"].as_str().unwrap().to_owned()
    }
}

impl World {
    /// Brings a small project to the hub, as another computer does it. Returns its key.
    fn project(&mut self) -> String {
        let repo = self.home.join("project");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        let sh = |line: &str| {
            let out = Command::new("sh")
                .args(["-c", line])
                .current_dir(&repo)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{}",
                String::from_utf8_lossy(&out.stderr)
            );
            String::from_utf8(out.stdout).unwrap().trim().to_owned()
        };
        sh("git init -q -b main && git add -A && git -c user.name=T -c user.email=t@example.com commit -qm start && git bundle create -q ../bundle HEAD");
        let commit = sh("git rev-parse HEAD");
        let data = sh("openssl enc -base64 -A -in ../bundle");
        let put = self.ok(
            "clanker/code.put",
            json!({ "upload": "", "offset": 0, "data": data }),
        );
        let key = commit[..20].to_owned();
        self.ok("clanker/code.prepare", json!({ "project": key, "name": "project", "chatId": "first", "upload": put["upload"], "commit": commit, "head": commit }));
        key
    }
}

impl Drop for World {
    fn drop(&mut self) {
        let _ = self.hub.kill();
        let _ = self.hub.wait();
        let _ = std::fs::remove_dir_all(&self.home);
    }
}

#[test]
fn a_task_from_slack_gets_the_code_when_the_owner_accepts_it() {
    let mut world = World::new();
    let key = world.project();
    world.slack.says("", "100.000100", "from before");
    world.channels(json!({ "action": "add", "kind": "slack", "name": "#web", "token": "xoxb-1-abc", "channel": "https://team.slack.com/archives/C0WEB", "project": key }));
    world.slack.says("", "200.000100", "<@U0BOT> first");
    world.slack.says("", "200.000200", "<@U0BOT> second");
    let first = world.card(|c| c["title"] == "first");
    let second = world.card(|c| c["title"] == "second");
    assert_eq!(first["project"], "project");
    let work = |id: &Value| {
        world
            .home
            .join(".clanker/hub/work")
            .join(&key)
            .join(id.as_str().unwrap())
    };
    let (a, b) = (work(&first["id"]), work(&second["id"]));
    assert!(!a.exists() && !b.exists(), "nothing was decided yet");
    for (card, accept) in [(&first, true), (&second, false)] {
        let doc = world.ok("clanker/hub.chat", json!({ "chatId": card["id"] }));
        world.ok(
            "clanker/hub.decide",
            json!({ "chatId": card["id"], "id": doc["chat"]["suggestions"][0]["id"], "accept": accept }),
        );
    }
    assert_eq!(std::fs::read_to_string(a.join("a.txt")).unwrap(), "one\n");
    assert!(!b.exists());
    world.slack.heard("is done.");
}

#[test]
fn a_mention_in_slack_waits_for_the_owner_and_the_thread_hears_the_end() {
    let mut world = World::new();
    world.slack.says("", "100.000100", "<@U0BOT> from before");
    world.slack_app();
    // Nobody has used a model here yet, so the signed-in tool is chosen.
    world.slack.says("", "200.000100", "just talking");
    world.slack.says(
        "",
        "200.000200",
        "<@U0BOT> close the menu &lt;with Escape&gt;",
    );
    let card = world.card(|c| c["suggestions"] == 1);
    assert_eq!(card["title"], "close the menu <with Escape>");
    let (path, auth, body) = world.slack.heard("Noted.");
    assert_eq!(
        (path.as_str(), auth.as_str()),
        ("/api/chat.postMessage", "Bearer xoxb-1-abc")
    );
    assert_eq!(
        (&body["channel"], &body["thread_ts"]),
        (&json!("C0WEB"), &json!("200.000200"))
    );

    let id = card["id"].as_str().unwrap().to_owned();
    world
        .slack
        .says("200.000200", "200.000300", "<@U0BOT> and on the phone");
    world.slack.says("200.000200", "200.000400", "I agree");
    world.card(|c| c["suggestions"] == 2);
    assert_eq!(world.started(), "", "nothing starts by itself");
    assert_eq!(world.cards().len(), 1);

    let doc = world.ok("clanker/hub.chat", json!({ "chatId": id }))["chat"].clone();
    let first = &doc["suggestions"][0];
    assert_eq!(first["from"], "Kim (Slack)");
    world.ok(
        "clanker/hub.decide",
        json!({ "chatId": id, "id": first["id"], "accept": true }),
    );
    // A reply that is also shown in the channel comes by there and in the thread, and counts once.
    world
        .slack
        .shows_again("200.000200", "200.000500", "<@U0BOT> and in print");
    world.card(|c| c["suggestions"] == 2);
    std::thread::sleep(Duration::from_millis(700));
    world.card(|c| c["suggestions"] == 2);
    let (_, _, body) = world.slack.heard("is done.");
    assert_eq!(body["thread_ts"], "200.000200");
    assert!(
        !body.to_string().contains("stays closed"),
        "the answer stays here unless the owner wants it there"
    );
    assert!(world.started().contains("close the menu <with Escape>"));
}

#[test]
fn news_of_every_chat_goes_to_the_owners_channel_and_secrets_stay_here() {
    let mut world = World::new();
    let port = world.slack.port;
    let done = world.channels(json!({ "action": "add", "kind": "slack", "name": "me", "webhook": format!("http://127.0.0.1:{port}/hook/S3CRET"), "all": true, "answers": true }));
    let id = done["added"].clone();
    let teams = world.channels(json!({ "action": "add", "kind": "teams", "name": "team", "webhook": format!("http://127.0.0.1:{port}/hook/T3AMS") }));
    assert!(!done.to_string().contains("S3CRET") && !teams.to_string().contains("T3AMS"));
    let file = world.home.join(".clanker/hub/channels.json");
    assert_eq!(
        std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
        0o600
    );

    world.channels(json!({ "action": "test", "id": id }));
    world.channels(json!({ "action": "test", "id": teams["added"] }));
    let (path, _, body) = world.slack.heard("AdaptiveCard");
    assert_eq!(path, "/hook/T3AMS");
    assert_eq!(
        body["attachments"][0]["content"]["body"][0]["text"],
        "Clanker can post here."
    );

    let send = |chat: &str, text: &str| json!({ "chatId": chat, "id": format!("{chat}-1"), "text": text, "title": format!("Chat {chat}"), "agent": "claude", "permissionMode": "fullAccess" });
    world.ok("clanker/hub.send", send("one", "hello"));
    let (_, _, body) = world.slack.heard("Chat one");
    assert_eq!(
        body["text"],
        "“Chat one” is done.\n\nThe menu closes &lt;now&gt; &amp; stays closed."
    );
    world.ok("clanker/hub.send", send("two", "break-down"));
    world.slack.heard("“Chat two” stopped with an error.");
    world.ok(
        "clanker/hub.suggest",
        json!({ "chatId": "one", "text": "more", "from": "Kim" }),
    );
    world.slack.heard("Kim suggests a message in “Chat one”.");
    assert_eq!(world.slack.count("Chat one"), 2, "each thing is said once");
    let talk = world.slack.talk.lock().unwrap();
    assert!(
        !talk
            .posted
            .iter()
            .any(|(path, _, body)| path == "/hook/T3AMS" && body.to_string().contains("Chat")),
        "a team only hears about its own chats"
    );
}

#[test]
fn addresses_and_tokens_are_checked_and_a_lost_token_is_reported() {
    let mut world = World::new();
    for (wrong, why) in [
        (
            json!({ "action": "add", "kind": "slack", "webhook": "https://evil.example/services/x" }),
            "hooks.slack.com",
        ),
        (
            json!({ "action": "add", "kind": "slack", "webhook": "https://hooks.slack.com.evil.example/x" }),
            "hooks.slack.com",
        ),
        (
            json!({ "action": "add", "kind": "slack", "webhook": "https://hooks.slack.com:x@127.0.0.1/x" }),
            "hooks.slack.com",
        ),
        (
            json!({ "action": "add", "kind": "teams", "webhook": "http://x.api.powerplatform.com/x" }),
            "Teams workflow",
        ),
        (
            json!({ "action": "add", "kind": "slack", "token": "xoxp-user", "channel": "C0WEB" }),
            "xoxb-",
        ),
        (
            json!({ "action": "add", "kind": "slack", "token": "xoxb-1", "channel": "#web" }),
            "Paste the link",
        ),
        (
            json!({ "action": "add", "kind": "slack", "project": "unknown" }),
            "not on that computer",
        ),
        (
            json!({ "action": "add", "kind": "teams", "key": "c2hvcnQ=" }),
            "security token",
        ),
    ] {
        let res = world.call("clanker/hub.channels", wrong);
        assert!(
            res["error"]["message"]
                .as_str()
                .is_some_and(|m| m.contains(why)),
            "{res}"
        );
    }
    world.slack_app();
    world.slack.talk.lock().unwrap().token_works = false;
    assert!(wait_until(Duration::from_secs(10), || {
        world.channels(json!({ "action": "status" }))["channels"][0]["problem"]
            .as_str()
            .is_some_and(|p| p.contains("does not accept the token"))
    }));
}

#[test]
fn a_call_from_teams_needs_a_fresh_signature_and_counts_once() {
    let mut world = World::new();
    let port = world.slack.port;
    let added = world.channels(json!({ "action": "add", "kind": "teams", "name": "Web team", "webhook": format!("http://127.0.0.1:{port}/hook/T") }));
    let id = added["added"].as_str().unwrap().to_owned();
    world.channels(json!({ "action": "change", "id": id, "key": TEAMS_KEY }));
    let web = world.ok("clanker/hub.web", json!({ "action": "set", "enabled": true, "reach": "local", "port": 0, "publicUrl": "https://hub.example" }));
    assert!(web["running"] == true, "{web}");
    let status = world.channels(json!({ "action": "status" }));
    assert_eq!(
        status["channels"][0]["address"],
        format!("https://hub.example/in/teams/{id}")
    );
    // The page's own port, which `url` hides behind the public address.
    let local = world.ok(
        "clanker/hub.web",
        json!({ "action": "set", "publicUrl": "" }),
    );
    let address = local["url"]
        .as_str()
        .unwrap()
        .trim_start_matches("http://")
        .to_owned();

    let now = Command::new("date")
        .args(["-u", "+%Y-%m-%dT%H:%M:%S.0000000Z"])
        .output()
        .unwrap();
    let now = String::from_utf8(now.stdout).unwrap().trim().to_owned();
    let message = |call: &str, at: &str, text: &str| {
        json!({ "type": "message", "id": call, "timestamp": at, "text": format!("<at>Clanker</at> {text}"), "from": { "name": "Robin" }, "conversation": { "id": "19:abc@thread.tacv2;messageid=1" } }).to_string()
    };
    let sign = |body: &str| {
        let mut child = Command::new("openssl")
            .args([
                "dgst",
                "-sha256",
                "-hmac",
                "0123456789abcdef0123456789abcdef",
                "-binary",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(body.as_bytes())
            .unwrap();
        let raw = child.wait_with_output().unwrap().stdout;
        let mut b64 = Command::new("openssl")
            .args(["enc", "-base64", "-A"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        b64.stdin.take().unwrap().write_all(&raw).unwrap();
        String::from_utf8(b64.wait_with_output().unwrap().stdout).unwrap()
    };
    let post = |body: &str, signature: &str| {
        let mut stream = TcpStream::connect(&address).unwrap();
        write!(stream, "POST /in/teams/{id} HTTP/1.1\r\nHost: hub.example\r\nAuthorization: HMAC {signature}\r\nContent-Length: {}\r\n\r\n{body}", body.len()).unwrap();
        let mut all = String::new();
        stream.read_to_string(&mut all).unwrap();
        (all.split(' ').nth(1).unwrap().to_owned(), all)
    };
    let task = message("c1", &now, "fix the &lt;menu&gt;");
    assert_eq!(post(&task, "AAAA").0, "401");
    assert_eq!(post(&task.replace("menu", "door"), &sign(&task)).0, "401");
    let old = message("c0", "2026-01-01T10:00:00.0000000Z", "old");
    assert_eq!(post(&old, &sign(&old)).0, "401");
    assert!(world.cards().is_empty());

    let (code, answer) = post(&task, &sign(&task));
    assert_eq!(code, "200");
    assert!(answer.contains("Noted."), "{answer}");
    assert_eq!(post(&task, &sign(&task)).0, "401", "the same call again");
    let more = message("c2", &now, "and the footer");
    assert!(post(&more, &sign(&more)).1.contains("Added."));
    let card = world.card(|c| c["suggestions"] == 2);
    assert_eq!(card["title"], "fix the <menu>");
    assert_eq!(world.started(), "");

    let chat = card["id"].clone();
    let doc = world.ok("clanker/hub.chat", json!({ "chatId": chat }))["chat"].clone();
    assert_eq!(doc["suggestions"][0]["from"], "Robin (Teams)");
    let decide = |text: &str| json!({ "chatId": chat, "id": doc["suggestions"][0]["id"], "accept": true, "text": text });
    let empty = world.call("clanker/hub.decide", decide("  "));
    assert_eq!(empty["ok"], false, "a cleared field sends nothing: {empty}");
    world.card(|c| c["suggestions"] == 2);
    // The words from the channel reach the agent in no way, also not as the name of its session.
    world.ok("clanker/hub.decide", decide("repair it"));
    world.slack.heard("“repair it” is done.");
    assert!(world.started().contains("repair it"));
    assert!(!world.started().contains("menu"), "{}", world.started());

    // Kept on disk, so that a hub that starts again still knows the call.
    let file = std::fs::read_to_string(world.home.join(".clanker/hub/channels.json")).unwrap();
    let saved: Value = serde_json::from_str(&file).unwrap();
    assert_eq!(saved["taken"][0][0], "c1");
}

#[test]
fn a_task_that_could_not_be_saved_comes_again() {
    let mut world = World::new();
    world.slack.says("", "100.000100", "from before");
    world.slack_app();
    let chats = world.home.join(".clanker/hub/chats");
    let may = |mode| {
        let mode = std::fs::Permissions::from_mode(mode);
        std::fs::set_permissions(&chats, mode).unwrap();
    };
    may(0o500);
    world.slack.says("", "200.000100", "<@U0BOT> fix the menu");
    let problem = wait_until(Duration::from_secs(10), || {
        let list = world.channels(json!({ "action": "status" }));
        !list["channels"][0]["problem"].is_null()
    });
    may(0o700);
    assert!(problem);
    world.card(|c| c["title"] == "fix the menu");
    world.slack.heard("Noted.");
    assert_eq!(world.slack.count("could not be noted"), 0);
}
