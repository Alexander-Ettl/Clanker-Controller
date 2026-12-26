//! What a hub does on its own to stay well: limits, a full disk, damaged files, copies, clearing up, updates.
#![cfg(unix)]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use common::{auth_frame, wait_until, Client};
use serde_json::{json, Value};

/// Notes how it was called, writes one file into its folder and answers. `slow` waits for the file `go`.
const FAKE_CLAUDE: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "2.1.0 (Claude Code)"; exit 0 ;;
  auth) echo '{"loggedIn": true}'; exit 0 ;;
esac
input=$(head -n 1)
printf '%s\n' "$*" >> "$HOME/claude.log"
echo '{"type":"system","subtype":"init","session_id":"session-1","model":"sonnet"}'
case "$input" in *slow*) while [ ! -e "$HOME/go" ]; do sleep 0.05; done ;; esac
echo "by the agent" > agent.txt
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Done."}]}}'
echo '{"type":"result","subtype":"success","is_error":false,"session_id":"session-1","result":"Done."}'
"#;

struct World {
    dir: PathBuf,
    hub: Option<Child>,
}

impl Drop for World {
    fn drop(&mut self) {
        self.stop();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .current_dir(dir)
        .args(["-c", "user.name=T", "-c", "user.email=t@example.com"])
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

impl World {
    fn new(rules: Value) -> Self {
        let dir = common::temp_dir("clanker-care");
        let claude = dir.join(".local/bin/claude");
        std::fs::create_dir_all(claude.parent().unwrap()).unwrap();
        std::fs::write(&claude, FAKE_CLAUDE).unwrap();
        std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
        let world = Self { dir, hub: None };
        world.rules(&rules.to_string());
        world
    }

    fn rules(&self, text: &str) {
        std::fs::write(self.dir.join("rules.json"), text).unwrap();
    }

    fn hub(&self) -> PathBuf {
        self.dir.join(".clanker/hub")
    }

    fn command(&self, program: &Path) -> Command {
        let mut cmd = Command::new(program);
        cmd.env_clear()
            .env("HOME", &self.dir)
            .env("PATH", "/usr/bin:/bin")
            .env("CLANKER_HUB_RULES", self.dir.join("rules.json"))
            .stdin(Stdio::null())
            .stderr(Stdio::null());
        cmd
    }

    fn start_with(&mut self, program: &Path) -> Client {
        let child = self
            .command(program)
            .arg("hub")
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id();
        self.hub = Some(child);
        self.client(|state| state["pid"] == pid)
    }

    fn start(&mut self) -> Client {
        self.start_with(Path::new(env!("CARGO_BIN_EXE_clankerd")))
    }

    fn state(&self) -> Value {
        std::fs::read(self.hub().join("daemon.json"))
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .unwrap_or_default()
    }

    fn client(&self, fits: impl Fn(&Value) -> bool) -> Client {
        assert!(
            wait_until(Duration::from_secs(20), || fits(&self.state())),
            "{}",
            self.state()
        );
        let state = self.state();
        let mut client = Client::connect(state["endpoint"].as_str().unwrap());
        let hello = client.request(&auth_frame("a", state["token"].as_str().unwrap()));
        assert_eq!(hello["ok"], true);
        client
    }

    fn stop(&mut self) {
        if let Some(mut child) = self.hub.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    /// `clankerd hub <args>`: whether it went well, and what it printed.
    fn run(&self, args: &[&str]) -> (bool, Value) {
        let out = self
            .command(Path::new(env!("CARGO_BIN_EXE_clankerd")))
            .arg("hub")
            .args(args)
            .output()
            .unwrap();
        let said = serde_json::from_slice(&out.stdout).unwrap_or_default();
        (out.status.success(), said)
    }

    fn log(&self) -> String {
        std::fs::read_to_string(self.dir.join("claude.log")).unwrap_or_default()
    }

    /// A project on the hub, as an editor sends it.
    fn bring_project(&self, client: &mut Client, chat: &str) -> PathBuf {
        let repo = self.dir.join("project");
        if !repo.exists() {
            std::fs::create_dir_all(&repo).unwrap();
            git(&repo, &["init", "-q", "-b", "main"]);
            std::fs::write(repo.join("a.txt"), "one\n").unwrap();
            git(&repo, &["add", "-A"]);
            git(&repo, &["commit", "-q", "-m", "start"]);
        }
        let head = clanker_core::code_transfer::snapshot_to_send(&repo, "x")
            .unwrap()
            .commit;
        let bundle = self.dir.join("send.bundle");
        git(&repo, &["update-ref", "refs/clanker/x", &head]);
        git(
            &repo,
            &[
                "bundle",
                "create",
                "-q",
                bundle.to_str().unwrap(),
                "refs/clanker/x",
            ],
        );
        let key = clanker_core::code_transfer::project_key(&repo).unwrap();
        let coded = Command::new("base64")
            .stdin(std::fs::File::open(&bundle).unwrap())
            .output()
            .unwrap();
        let data = String::from_utf8(coded.stdout).unwrap().replace('\n', "");
        let done = ok(
            client,
            "clanker/code.prepare",
            json!({ "project": key, "name": "Project", "chatId": chat, "commit": head, "head": head, "bundle": data }),
        );
        PathBuf::from(done["place"]["dir"].as_str().unwrap())
    }
}

fn call(client: &mut Client, method: &str, params: Value) -> Value {
    client.request(
        &json!({ "v": 1, "kind": "req", "id": method, "method": method, "params": params }),
    )
}

fn ok(client: &mut Client, method: &str, params: Value) -> Value {
    let answer = call(client, method, params);
    assert_eq!(answer["ok"], true, "{method}: {answer}");
    answer["result"].clone()
}

fn message(chat: &str, id: &str, text: &str) -> Value {
    json!({ "chatId": chat, "id": id, "text": text, "agent": "claude", "permissionMode": "fullAccess" })
}

fn chat_where(client: &mut Client, chat: &str, fits: impl Fn(&Value) -> bool) -> Value {
    let mut last = Value::Null;
    assert!(
        wait_until(Duration::from_secs(15), || {
            last = ok(client, "clanker/hub.chat", json!({ "chatId": chat }));
            fits(&last)
        }),
        "{last}"
    );
    last
}

fn answered(chat: &Value, messages: usize) -> bool {
    chat["running"].is_null() && chat["chat"]["messages"].as_array().unwrap().len() == messages
}

#[test]
fn who_finds_no_place_waits_and_goes_on_by_itself() {
    let mut world = World::new(json!({ "maxRunning": 1 }));
    let mut client = world.start();
    ok(&mut client, "clanker/hub.send", message("a", "m1", "slow"));
    let second = ok(&mut client, "clanker/hub.send", message("b", "m1", "quick"));
    assert_eq!(second["state"], "queued");
    let waiting = ok(&mut client, "clanker/hub.chat", json!({ "chatId": "b" }));
    assert!(waiting["chat"]["queueNote"].is_string(), "{waiting}");
    let health = ok(&mut client, "clanker/hub.health", json!({}));
    assert_eq!(
        (&health["running"], &health["waiting"], &health["ok"]),
        (&json!(1), &json!(1), &json!(true)),
        "{health}"
    );
    std::fs::write(world.dir.join("go"), "").unwrap();
    let done = chat_where(&mut client, "b", |c| answered(c, 2));
    assert!(done["chat"]["queueNote"].is_null(), "{done}");
    // Whoever watches the computer from outside sees the same.
    let (well, said) = world.run(&["health"]);
    assert!(well && said["running"] == 0, "{said}");
}

#[test]
fn the_rules_of_the_computer_hold_for_everybody() {
    let mut world = World::new(json!({ "agents": ["claude"], "maxPermission": "ask" }));
    let mut client = world.start();
    ok(&mut client, "clanker/hub.send", message("a", "m1", "hi"));
    chat_where(&mut client, "a", |c| answered(c, 2));
    assert!(
        !world.log().contains("--dangerously-skip-permissions"),
        "{}",
        world.log()
    );
    let mut other = message("a", "m2", "hi");
    other["agent"] = json!("codex");
    let refused = call(&mut client, "clanker/hub.send", other);
    assert_eq!(refused["error"]["code"], "HUB_RULES", "{refused}");

    // A check may refuse a message, wherever it comes from.
    let check = json!({ "promptCheck": "! grep -q secret || { echo 'no secrets' >&2; exit 1; }" });
    let soon = |client: &mut Client, id: &str, text: &str, fits: &dyn Fn(&Value) -> bool| {
        let mut last = Value::Null;
        let mut n = 0;
        let done = wait_until(Duration::from_secs(10), || {
            n += 1;
            last = call(
                client,
                "clanker/hub.send",
                message("a", &format!("{id}{n}"), text),
            );
            fits(&last)
        });
        assert!(done, "{last}");
    };
    world.rules(&check.to_string());
    soon(&mut client, "s", "a secret", &|r| {
        r["error"]["message"]
            .as_str()
            .is_some_and(|m| m.contains("no secrets"))
    });
    // Rules that cannot be read stop new work instead of allowing everything.
    world.rules("{ \"maxRuning\": 2 }");
    soon(&mut client, "t", "hi", &|r| {
        r["error"]["code"] == "HUB_RULES"
    });
    assert!(!world.run(&["health"]).0);
}

#[test]
fn what_others_wrote_runs_only_as_asked_for_and_leaves_the_chat_as_it_was() {
    let mut world = World::new(json!({}));
    let mut client = world.start();
    ok(&mut client, "clanker/hub.send", message("a", "m1", "hi"));
    chat_where(&mut client, "a", |c| answered(c, 2));
    assert!(
        world.log().contains("--dangerously-skip-permissions"),
        "{}",
        world.log()
    );
    let idea = ok(
        &mut client,
        "clanker/hub.suggest",
        json!({ "chatId": "a", "text": "delete everything", "from": "Sam" }),
    );
    ok(
        &mut client,
        "clanker/hub.decide",
        json!({ "chatId": "a", "id": idea["id"], "accept": true }),
    );
    let chat = chat_where(&mut client, "a", |c| answered(c, 4));
    let calls = world.log();
    let last = calls.lines().last().unwrap();
    assert!(!last.contains("--dangerously-skip-permissions"), "{last}");
    assert_eq!(chat["chat"]["permissionMode"], "fullAccess");
    assert!(chat["chat"]["suggestions"]
        .as_array()
        .is_none_or(Vec::is_empty));
}

#[test]
fn a_message_that_cannot_be_saved_does_not_count_as_sent() {
    let mut world = World::new(json!({}));
    let mut client = world.start();
    ok(&mut client, "clanker/hub.send", message("a", "m1", "hi"));
    chat_where(&mut client, "a", |c| answered(c, 2));
    let chats = world.hub().join("chats");
    let mode = |mode| {
        std::fs::set_permissions(&chats, std::fs::Permissions::from_mode(mode)).unwrap();
    };
    mode(0o500);
    if std::fs::write(chats.join("probe"), "").is_ok() {
        mode(0o700);
        return; // root writes everywhere, so there is nothing to see
    }
    let refused = call(&mut client, "clanker/hub.send", message("a", "m2", "more"));
    let calls = world.log().lines().count();
    mode(0o700);
    assert_eq!(refused["ok"], false, "{refused}");
    assert_eq!(calls, 1, "no agent started for a message that is nowhere");
    ok(&mut client, "clanker/hub.send", message("a", "m2", "more"));
    chat_where(&mut client, "a", |c| answered(c, 4));
}

#[test]
fn a_chat_that_moved_away_starts_nothing_here() {
    let mut world = World::new(json!({}));
    let mut client = world.start();
    ok(&mut client, "clanker/hub.send", message("a", "m1", "hi"));
    chat_where(&mut client, "a", |c| answered(c, 2));
    ok(
        &mut client,
        "clanker/hub.update",
        json!({ "chatId": "a", "movedTo": "laptop" }),
    );
    let refused = call(&mut client, "clanker/hub.send", message("a", "m2", "more"));
    assert_eq!(refused["error"]["code"], "CHAT_MOVED", "{refused}");
    ok(
        &mut client,
        "clanker/hub.open",
        json!({ "chatId": "a", "messages": [] }),
    );
    ok(&mut client, "clanker/hub.send", message("a", "m2", "more"));
}

#[test]
fn a_copy_goes_on_on_another_computer_and_nothing_stays_after_deleting_for_ever() {
    let mut world = World::new(json!({}));
    let mut client = world.start();
    let place = world.bring_project(&mut client, "a");
    ok(&mut client, "clanker/hub.send", message("a", "m1", "hi"));
    chat_where(&mut client, "a", |c| answered(c, 2));
    assert!(place.join("agent.txt").exists());

    // The copy is made while the hub runs, and never into a folder that holds something.
    let copy = world.dir.join("copy");
    let (done, list) = world.run(&["backup", copy.to_str().unwrap()]);
    assert!(
        done && list["chats"] == 1 && list["projects"] == 1,
        "{list}"
    );
    assert!(!world.run(&["backup", copy.to_str().unwrap()]).0);

    let mut other = World::new(json!({}));
    let half = other.dir.join("half");
    std::fs::create_dir(&half).unwrap();
    assert!(!other.run(&["restore", half.to_str().unwrap()]).0);
    let (done, list) = other.run(&["restore", copy.to_str().unwrap()]);
    assert!(done, "{list}");
    let mut there = other.start();
    let chat = chat_where(&mut there, "a", |c| answered(c, 2));
    let dir = PathBuf::from(chat["place"]["dir"].as_str().unwrap());
    assert!(dir.starts_with(&other.dir), "{}", dir.display());
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one\n");
    assert_eq!(
        std::fs::read_to_string(dir.join("agent.txt")).unwrap(),
        "by the agent\n"
    );
    ok(&mut there, "clanker/hub.send", message("a", "m2", "go on"));
    chat_where(&mut there, "a", |c| answered(c, 4));
    assert!(!other.run(&["restore", copy.to_str().unwrap()]).0);

    // Deleted for ever: only the record says that there was a chat.
    let gone = json!({ "chatId": "a", "forever": true });
    ok(&mut client, "clanker/hub.delete", gone);
    let left = |name: &str| std::fs::read_dir(world.hub().join(name)).map_or(0, Iterator::count);
    assert_eq!(
        [left("chats"), left("places"), left("repos"), left("gone")],
        [0; 4]
    );
    let record: String = std::fs::read_dir(world.hub().join("record"))
        .unwrap()
        .map(|f| std::fs::read_to_string(f.unwrap().path()).unwrap())
        .collect();
    assert!(
        record.contains("chat.delete") && record.contains("turn.start"),
        "{record}"
    );
    assert!(!record.contains("\"hi\""), "the record holds no messages");
}

#[test]
fn a_damaged_file_is_kept_and_reported() {
    let mut world = World::new(json!({}));
    std::fs::create_dir_all(world.hub()).unwrap();
    std::fs::write(world.hub().join("web.json"), "{ \"devices\": [").unwrap();
    let mut client = world.start();
    ok(
        &mut client,
        "clanker/hub.web",
        json!({ "action": "status" }),
    );
    let (well, said) = world.run(&["health"]);
    assert!(!well, "{said}");
    assert!(said["problems"][0]
        .as_str()
        .unwrap()
        .contains("web.json.damaged-"));
}

#[test]
fn a_new_version_takes_over_once_nothing_runs_although_somebody_is_connected() {
    let mut world = World::new(json!({}));
    let program = world.dir.join("clankerd");
    std::fs::copy(env!("CARGO_BIN_EXE_clankerd"), &program).unwrap();
    let mut client = world.start_with(&program);
    let before = world.state()["pid"].clone();
    ok(&mut client, "clanker/hub.send", message("a", "m1", "slow"));

    // The same program with other bytes, put in place as an installation does it.
    let mut bytes = std::fs::read(&program).unwrap();
    bytes.extend_from_slice(b"\nnew version\n");
    let new = world.dir.join("clankerd-new");
    std::fs::write(&new, bytes).unwrap();
    std::fs::set_permissions(&new, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::rename(&new, &program).unwrap();
    let start = world.command(&program).args(["hub", "start"]).status();
    assert!(start.unwrap().success());
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(world.state()["pid"], before, "the running agent goes on");

    std::fs::write(world.dir.join("go"), "").unwrap();
    let _ = client.expect_closed();
    let mut client = world.client(|state| state["pid"].is_u64() && state["pid"] != before);
    let chat = chat_where(&mut client, "a", |c| answered(c, 2));
    assert_eq!(chat["chat"]["messages"][1]["text"], "Done.");
    let _ = world.command(&program).args(["hub", "stop"]).status();
}
