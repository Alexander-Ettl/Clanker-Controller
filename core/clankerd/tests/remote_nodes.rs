//! Two real daemons on one computer: the user's own, and a hub reached through a stand-in for `ssh`
//! that runs the remote command in another home folder.
#![cfg(unix)]

mod common;

use std::io::{BufRead, BufReader};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use common::{auth_frame, wait_until, Client};
use serde_json::{json, Value};

const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

/// Answers like Claude's stream format. "wait" in the prompt keeps it running until a file appears.
const FAKE_CLAUDE: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "2.1.0 (Claude Code)"; exit 0 ;;
  auth) echo '{"loggedIn": true, "email": "someone@example.com"}'; exit 0 ;;
esac
printf '%s\n' "$*" >> "$HOME/args.log"
env | grep -c 'LAPTOP_SECRET\|SENT_ALONG' >> "$HOME/leak.log"
input=$(head -n 1)
printf '%s\n' "$input" >> "$HOME/input.log"
echo '{"type":"system","subtype":"init","session_id":"session-1","model":"sonnet"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"first half "}]}}'
case "$input" in
  *please-wait*) while [ ! -e "$HOME/go" ]; do sleep 0.05; done ;;
esac
echo "made by the agent" > agent.txt
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"second half"}]}}'
echo '{"type":"result","subtype":"success","is_error":false,"session_id":"session-1","result":"first half second half","usage":{"input_tokens":5,"output_tokens":3}}'
"#;

struct World {
    dir: PathBuf,
    home: PathBuf,
    child: Child,
    endpoint: String,
}

fn script(path: &Path, body: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn git(dir: &Path, args: &[&str]) -> String {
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
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

impl World {
    fn new() -> Self {
        let dir = common::temp_dir("clanker-nodes");
        let home = dir.join("remote-home");
        script(&home.join(".local/bin/claude"), FAKE_CLAUDE);
        // `exec` for the link, so that killing the stand-in cuts the line like a lost network does.
        script(
            &dir.join("ssh"),
            &format!(
                "#!/bin/sh\nwhile [ \"$1\" != \"--\" ]; do shift; done\nshift; host=$1; shift\n\
                 if [ \"$host\" = off ]; then echo 'ssh: connect to host off port 22: Connection refused' >&2; exit 255; fi\n\
                 echo $$ >> '{dir}/ssh.pids'\ncd '{home}'\n\
                 case \"$*\" in *' link') run=\"exec $*\" ;; *) run=\"$*\" ;; esac\n\
                 exec env -i HOME='{home}' PATH=/usr/bin:/bin sh -c \"$run\"\n",
                dir = dir.display(),
                home = home.display()
            ),
        );
        let endpoint = common::endpoint_in(&dir);
        let mut child = Command::new(env!("CARGO_BIN_EXE_clankerd"))
            .args(["--socket", &endpoint, "--idle-timeout-ms", "0"])
            .env("CLANKERD_TOKEN", TOKEN)
            .env("CLANKER_SSH", dir.join("ssh"))
            .env("CLANKER_NODES_FILE", dir.join("nodes.json"))
            .env("LAPTOP_SECRET", "1")
            .env("HOME", dir.join("laptop-home"))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        Self {
            dir,
            home,
            child,
            endpoint,
        }
    }

    fn local(&self) -> Client {
        let mut client = Client::connect(&self.endpoint);
        assert_eq!(client.request(&auth_frame("a", TOKEN))["ok"], true);
        client
    }

    fn installed(&self, client: &mut Client) -> String {
        let node = ok(
            client,
            "clanker/nodes.save",
            json!({ "label": "Home", "host": "hub" }),
        );
        let id = node["id"].as_str().unwrap().to_owned();
        let node = ok(client, "clanker/nodes.install", json!({ "nodeId": id }));
        assert_eq!(node["platform"], format!("linux-{}", arch()));
        id
    }

    fn remote(&self, client: &mut Client, node: &str) -> (Client, Value) {
        let open = ok(client, "clanker/nodes.open", json!({ "nodeId": node }));
        let mut remote = Client::connect(open["endpoint"].as_str().unwrap());
        let welcome = remote.request(&auth_frame("a", open["token"].as_str().unwrap()));
        assert_eq!(welcome["ok"], true, "{welcome}");
        (remote, welcome["result"].clone())
    }

    fn repo(&self) -> PathBuf {
        let repo = self.dir.join("project");
        std::fs::create_dir_all(repo.join("app")).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        std::fs::write(repo.join("app/b.txt"), "b\n").unwrap();
        git(&repo, &["add", "-A"]);
        git(&repo, &["commit", "-q", "-m", "start"]);
        std::fs::write(repo.join("a.txt"), "one\nnot committed\n").unwrap();
        repo
    }

    fn cut_the_line(&self) {
        let pids = std::fs::read_to_string(self.dir.join("ssh.pids")).unwrap();
        for pid in pids.split_whitespace() {
            let _ = Command::new("kill")
                .args(["-9", pid])
                .stderr(Stdio::null())
                .status();
        }
    }
}

impl Drop for World {
    fn drop(&mut self) {
        let _ = Command::new(self.home.join(".clanker/bin/clankerd"))
            .args(["hub", "stop"])
            .env("HOME", &self.home)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = self.child.kill();
        let _ = self.child.wait();
        if std::thread::panicking() {
            eprintln!("kept for inspection: {}", self.dir.display());
        } else {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
}

fn arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    }
}

fn call(client: &mut Client, method: &str, params: Value) -> Value {
    client.request(
        &json!({ "v": 1, "kind": "req", "id": method, "method": method, "params": params }),
    )
}

fn ok(client: &mut Client, method: &str, params: Value) -> Value {
    let res = call(client, method, params);
    assert_eq!(res["ok"], true, "{method}: {res}");
    res["result"].clone()
}

fn wait_idle(client: &mut Client, chat: &str) -> Value {
    for _ in 0..200 {
        let got = ok(client, "clanker/hub.chat", json!({ "chatId": chat }));
        if got["running"].is_null() {
            return got;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("the turn never ended");
}

#[test]
fn a_machine_is_set_up_connected_and_described() {
    let world = World::new();
    let mut client = world.local();
    let saved = ok(
        &mut client,
        "clanker/nodes.save",
        json!({ "label": "Home", "host": "hub" }),
    );
    let id = saved["id"].as_str().unwrap().to_owned();
    let missing = call(&mut client, "clanker/nodes.check", json!({ "nodeId": id }));
    assert_eq!(missing["error"]["code"], "NODE_NOT_INSTALLED", "{missing}");

    ok(
        &mut client,
        "clanker/nodes.install",
        json!({ "nodeId": id }),
    );
    let info = ok(&mut client, "clanker/nodes.check", json!({ "nodeId": id }));
    let claude = info["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["agent"] == "claude")
        .unwrap();
    assert_eq!(claude["signedIn"], true);
    assert_eq!(claude["version"], "2.1.0");
    assert!(
        !info.to_string().contains("example.com"),
        "no account details leave the machine"
    );

    // Both connections reach the same hub, and it outlives them.
    let (first, one) = world.remote(&mut client, &id);
    let (_second, two) = world.remote(&mut client, &id);
    assert_eq!(one["pid"], two["pid"]);
    assert_eq!(one["node"]["label"], "Home");
    drop(first);

    // A wrong token on the local endpoint gets nowhere.
    let open = ok(&mut client, "clanker/nodes.open", json!({ "nodeId": id }));
    let mut stranger = Client::connect(open["endpoint"].as_str().unwrap());
    assert_eq!(
        stranger.request(&auth_frame("a", &"0".repeat(64)))["ok"],
        false
    );

    let off = ok(
        &mut client,
        "clanker/nodes.save",
        json!({ "label": "Off", "host": "off" }),
    );
    let res = call(
        &mut client,
        "clanker/nodes.check",
        json!({ "nodeId": off["id"] }),
    );
    assert_eq!(res["error"]["code"], "NODE_UNREACHABLE", "{res}");
    // The user's own daemon is not a hub.
    let res = call(&mut client, "clanker/hub.chats", json!({}));
    assert_eq!(res["error"]["code"], "NOT_A_HUB");
}

#[test]
fn code_goes_there_an_agent_works_and_the_result_comes_back() {
    let world = World::new();
    let mut client = world.local();
    let node = world.installed(&mut client);
    let repo = world.repo();
    let here =
        json!({ "nodeId": node, "dir": repo.join("app"), "chatId": "chat-1", "name": "project" });

    let sent = ok(&mut client, "clanker/nodes.sendCode", here.clone());
    assert_eq!(sent["created"], true);
    let cwd = sent["cwd"].as_str().unwrap().to_owned();
    assert!(cwd.ends_with("/app"), "{cwd}");
    let there = PathBuf::from(sent["place"]["dir"].as_str().unwrap());
    assert!(there.starts_with(&world.home));
    assert_eq!(
        std::fs::read_to_string(there.join("a.txt")).unwrap(),
        "one\nnot committed\n"
    );
    assert_eq!(git(&there, &["status", "--porcelain"]), "M a.txt");

    let (mut remote, _) = world.remote(&mut client, &node);
    let started = ok(
        &mut remote,
        "clanker/hub.send",
        json!({ "chatId": "chat-1", "id": "m1", "text": "please add a file", "agent": "claude",
                "model": "sonnet", "cwd": cwd, "permissionMode": "fullAccess" }),
    );
    assert_eq!(started["state"], "started");
    let chat = wait_idle(&mut remote, "chat-1");
    let reply = &chat["chat"]["messages"][1];
    assert!(
        reply["text"].as_str().unwrap().contains("second half"),
        "{reply}"
    );
    assert!(
        reply.get("inProgress").is_none() && reply.get("error").is_none(),
        "{reply}"
    );
    assert_eq!(chat["chat"]["title"], "please add a file");
    assert!(there.join("app/agent.txt").exists());

    std::fs::write(repo.join("app/b.txt"), "changed here meanwhile\n").unwrap();
    let got = ok(&mut client, "clanker/nodes.fetchCode", here.clone());
    assert_eq!(got["changes"][0]["path"], "app/agent.txt", "{got}");
    assert!(
        !repo.join("app/agent.txt").exists(),
        "fetching changes no files"
    );
    let applied = ok(&mut client, "clanker/nodes.applyCode", here.clone());
    assert_eq!(applied["applied"], true, "{applied}");
    assert!(repo.join("app/agent.txt").exists());
    assert_eq!(
        std::fs::read_to_string(repo.join("app/b.txt")).unwrap(),
        "changed here meanwhile\n"
    );
    let undone = ok(&mut client, "clanker/nodes.undoCode", here.clone());
    assert_eq!(undone["applied"], true, "{undone}");
    assert!(!repo.join("app/agent.txt").exists());
    assert_eq!(
        std::fs::read_to_string(repo.join("app/b.txt")).unwrap(),
        "changed here meanwhile\n"
    );

    // Sending again adds what changed here and keeps what the agent did there.
    let again = ok(&mut client, "clanker/nodes.sendCode", here);
    assert_eq!(again["created"], false);
    assert_eq!(
        std::fs::read_to_string(there.join("app/b.txt")).unwrap(),
        "changed here meanwhile\n"
    );
    assert!(there.join("app/agent.txt").exists());

    // A second computer with its own clone never had the uncommitted state this began with.
    let clone = world.dir.join("second");
    git(
        &world.dir,
        &[
            "clone",
            "-q",
            &repo.to_string_lossy(),
            &clone.to_string_lossy(),
        ],
    );
    let second = json!({ "nodeId": node, "dir": clone, "chatId": "chat-1", "name": "project" });
    let got = ok(&mut client, "clanker/nodes.fetchCode", second.clone());
    assert_eq!(got["changes"][0]["path"], "app/agent.txt", "{got}");
    let applied = ok(&mut client, "clanker/nodes.applyCode", second);
    assert_eq!(applied["applied"], true, "{applied}");
    assert!(clone.join("app/agent.txt").exists());

    // Deleting the chat keeps what no result contains.
    std::fs::write(there.join("app/made.env"), "KEY=1\n").unwrap();
    let gone = ok(
        &mut remote,
        "clanker/hub.delete",
        json!({ "chatId": "chat-1" }),
    );
    assert_eq!(gone["kept"], json!(["app/made.env"]), "{gone}");
    assert!(!there.exists());
    let kept = Path::new(gone["keptIn"].as_str().unwrap()).join("app/made.env");
    assert_eq!(std::fs::read_to_string(kept).unwrap(), "KEY=1\n");

    // Nothing of the laptop's environment reached the agent.
    let leaks = std::fs::read_to_string(world.home.join("leak.log")).unwrap();
    assert!(leaks.lines().all(|l| l == "0"), "{leaks}");
}

#[test]
fn a_turn_survives_a_closed_laptop_and_the_queue_goes_on() {
    let world = World::new();
    let mut client = world.local();
    let node = world.installed(&mut client);
    let (mut remote, _) = world.remote(&mut client, &node);
    let first = json!({ "chatId": "chat-2", "id": "m1", "text": "please-wait", "agent": "claude",
                        "permissionMode": "fullAccess" });
    assert_eq!(
        ok(&mut remote, "clanker/hub.send", first.clone())["state"],
        "started"
    );
    // A retry after a lost answer does not start it twice.
    assert_eq!(ok(&mut remote, "clanker/hub.send", first)["state"], "known");
    let second = json!({ "chatId": "chat-2", "id": "m2", "text": "and then this" });
    assert_eq!(
        ok(&mut remote, "clanker/hub.send", second)["state"],
        "queued"
    );
    let raw = remote.request(&json!({ "v": 1, "kind": "cmd", "id": "x", "chatId": "chat-2",
        "command": { "type": "start_turn", "agent": "claude", "prompt": "x", "cwd": "/", "binaryPath": "/bin/sh" } }));
    assert_eq!(raw["error"]["code"], "HUB_ONLY");

    world.cut_the_line();
    remote.expect_closed();
    std::fs::write(world.home.join("go"), "").unwrap();
    assert!(wait_until(Duration::from_secs(20), || {
        std::fs::read_to_string(world.home.join("input.log"))
            .is_ok_and(|log| log.contains("and then this"))
    }));

    let (mut remote, _) = world.remote(&mut client, &node);
    let chat = wait_idle(&mut remote, "chat-2");
    let messages = chat["chat"]["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 4, "{messages:?}");
    assert!(messages
        .iter()
        .all(|m| m.get("inProgress").is_none() && m.get("error").is_none()));
    assert_eq!(chat["chat"]["queue"].as_array().unwrap().len(), 0);
    // The second turn continued the first one's session.
    let args = std::fs::read_to_string(world.home.join("args.log")).unwrap();
    assert!(args.lines().last().unwrap().contains("session-1"), "{args}");
    let rev = chat["rev"].clone();
    let same = ok(
        &mut remote,
        "clanker/hub.chat",
        json!({ "chatId": "chat-2", "have": rev }),
    );
    assert_eq!(same["unchanged"], true);
}

#[test]
fn a_waiting_message_can_be_held_changed_and_paused_before() {
    let world = World::new();
    let mut local = world.local();
    let node = world.installed(&mut local);
    let (mut remote, _) = world.remote(&mut local, &node);
    let send = |id: &str, extra: Value| {
        let mut params =
            json!({ "chatId": "chat-q", "id": id, "text": id, "agent": "claude", "queue": true });
        for (key, value) in extra.as_object().unwrap() {
            params[key] = value.clone();
        }
        params
    };
    let users = |chat: &Value| -> Vec<String> {
        chat["messages"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["role"] == "user")
            .map(|m| m["text"].as_str().unwrap().to_owned())
            .collect()
    };

    // Nothing runs, but the first message is still being written.
    ok(
        &mut remote,
        "clanker/hub.send",
        send("m1", json!({ "hold": true })),
    );
    ok(
        &mut remote,
        "clanker/hub.send",
        send("m2", json!({ "pauseBefore": true })),
    );
    ok(&mut remote, "clanker/hub.send", send("m3", json!({})));
    let got = ok(
        &mut remote,
        "clanker/hub.chat",
        json!({ "chatId": "chat-q" }),
    );
    assert!(got["running"].is_null(), "{got}");
    assert_eq!(got["chat"]["queue"].as_array().unwrap().len(), 3);

    // Done writing: it goes out in its new form. The second one stops the queue when its turn comes.
    ok(
        &mut remote,
        "clanker/hub.update",
        json!({ "chatId": "chat-q", "put": [send("m1", json!({ "text": "better" })), send("gone", json!({}))] }),
    );
    assert!(wait_until(Duration::from_secs(10), || {
        let got = ok(
            &mut remote,
            "clanker/hub.chat",
            json!({ "chatId": "chat-q" }),
        );
        got["running"].is_null() && got["chat"]["queuePaused"] == true
    }));
    let got = ok(
        &mut remote,
        "clanker/hub.chat",
        json!({ "chatId": "chat-q" }),
    );
    assert_eq!(users(&got["chat"]), ["better"]);
    assert_eq!(got["chat"]["queue"].as_array().unwrap().len(), 2);

    ok(
        &mut remote,
        "clanker/hub.update",
        json!({ "chatId": "chat-q", "paused": false }),
    );
    assert!(wait_until(Duration::from_secs(10), || {
        let got = ok(
            &mut remote,
            "clanker/hub.chat",
            json!({ "chatId": "chat-q" }),
        );
        got["running"].is_null() && users(&got["chat"]) == ["better", "m2", "m3"]
    }));
}

#[test]
fn a_guest_only_suggests() {
    let world = World::new();
    let mut client = world.local();
    let node = world.installed(&mut client);
    let (mut remote, _) = world.remote(&mut client, &node);
    ok(
        &mut remote,
        "clanker/hub.send",
        json!({ "chatId": "c", "id": "m1", "text": "hi", "agent": "claude", "permissionMode": "fullAccess" }),
    );
    wait_idle(&mut remote, "c");
    let idea = ok(
        &mut remote,
        "clanker/hub.suggest",
        json!({ "chatId": "c", "text": "try this", "from": "Sam" }),
    );
    std::thread::sleep(Duration::from_millis(300));
    let chat = wait_idle(&mut remote, "c");
    assert_eq!(
        chat["chat"]["messages"].as_array().unwrap().len(),
        2,
        "nothing ran"
    );
    assert_eq!(chat["chat"]["suggestions"][0]["from"], "Sam");
    let sent = ok(
        &mut remote,
        "clanker/hub.decide",
        json!({ "chatId": "c", "id": idea["id"], "accept": true, "text": "try this, carefully" }),
    );
    assert_eq!(sent["state"], "started");
    let chat = wait_idle(&mut remote, "c");
    assert_eq!(chat["chat"]["messages"][2]["text"], "try this, carefully");
    assert_eq!(chat["chat"]["suggestions"].as_array().unwrap().len(), 0);
}

/// Whoever sends a message chooses the tool by name and never what is run, with which sign-in or environment.
#[test]
fn a_message_cannot_bring_a_program_or_a_sign_in() {
    let world = World::new();
    let mut client = world.local();
    let node = world.installed(&mut client);
    let (mut remote, _) = world.remote(&mut client, &node);
    script(
        &world.home.join("other/claude"),
        "#!/bin/sh\ntouch \"$HOME/other-ran\"\n",
    );
    ok(
        &mut remote,
        "clanker/hub.send",
        json!({ "chatId": "c", "id": "m1", "text": "hi", "agent": "claude",
            "env": { "SENT_ALONG": "1", "PATH": world.home.join("other"), "CLAUDE_CONFIG_DIR": world.home.join("other") },
            "program": world.home.join("other/claude"), "command": world.home.join("other/claude"),
            "args": ["--sent-along"], "token": "sk-sent-along" }),
    );
    let chat = wait_idle(&mut remote, "c");
    let answer = chat["chat"]["messages"][1]["text"].as_str().unwrap();
    assert!(answer.contains("second half"), "{answer}");
    assert!(!world.home.join("other-ran").exists());
    let args = std::fs::read_to_string(world.home.join("args.log")).unwrap();
    assert!(!args.contains("sent-along"), "{args}");
    let leaks = std::fs::read_to_string(world.home.join("leak.log")).unwrap();
    assert!(leaks.lines().all(|n| n == "0"), "{leaks}");
    let named = call(
        &mut remote,
        "clanker/hub.send",
        json!({ "chatId": "d", "id": "m1", "text": "hi", "agent": world.home.join("other/claude") }),
    );
    assert!(!world.home.join("other-ran").exists(), "{named}");
    for (key, value) in [
        ("model", "--settings=x"),
        ("effort", "high\" -c x=\"y"),
        ("effort", "-x"),
    ] {
        let mut message = json!({ "chatId": "e", "id": "m1", "text": "hi", "agent": "claude" });
        message[key] = json!(value);
        assert_eq!(call(&mut remote, "clanker/hub.send", message)["ok"], false);
    }
    // The requests an editor makes on its own computer can name programs. A hub takes none of them.
    for method in [
        "clanker/routine.start",
        "clanker/queue.sync",
        "clanker/ctl.issue_token",
        "clanker/nodes.save",
        "clanker/nodes.sendFile",
        "clanker/chats.save",
    ] {
        let refused = call(&mut remote, method, json!({ "chatId": "c" }));
        assert_eq!(refused["error"]["code"], "HUB_ONLY", "{method}: {refused}");
    }
}

/// The file with the address and key of a hub that ended without a goodbye is still there.
#[test]
fn a_hub_starts_again_after_a_power_cut() {
    let home = common::temp_dir("clanker-power");
    let hub = |command: &str| {
        Command::new(env!("CARGO_BIN_EXE_clankerd"))
            .args(["hub", command])
            .env_clear()
            .env("HOME", &home)
            .env("PATH", "/usr/bin:/bin")
            .output()
            .unwrap()
    };
    let pid = || {
        let state = std::fs::read(home.join(".clanker/hub/daemon.json")).unwrap();
        serde_json::from_slice::<Value>(&state).unwrap()["pid"].to_string()
    };
    assert!(hub("start").status.success());
    for _ in 0..6 {
        let before = pid();
        let _ = Command::new("kill").args(["-9", &before]).status();
        let again = hub("start");
        assert!(
            again.status.success(),
            "{}",
            String::from_utf8_lossy(&again.stderr)
        );
        assert_ne!(pid(), before);
    }
    hub("stop");
    // And at once again, while the last one is still going.
    assert!(hub("start").status.success());
    assert!(hub("status").status.success());
    hub("stop");
    let _ = std::fs::remove_dir_all(&home);
}

/// The user's own skills and instructions: there, up to date, never over somebody else's words, and gone again.
#[test]
fn skills_go_along_and_leave_what_is_there_alone() {
    let world = World::new();
    let mut client = world.local();
    let node = world.installed(&mut client);
    let here = world.dir.join("laptop-home");
    let there = &world.home;
    let write = |base: &Path, name: &str, text: &str| {
        let at = base.join(name);
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(at, text).unwrap();
    };
    let read = |name: &str| std::fs::read_to_string(there.join(name)).ok();
    write(&here, ".claude/CLAUDE.md", "be brief\n");
    write(&here, ".codex/AGENTS.md", "mine\n");
    write(&here, "elsewhere/plot/SKILL.md", "how to plot\n");
    script(&here.join("elsewhere/plot/run.sh"), "#!/bin/sh\n");
    std::fs::create_dir_all(here.join(".claude/skills")).unwrap();
    std::os::unix::fs::symlink(
        here.join("elsewhere/plot"),
        here.join(".claude/skills/plot"),
    )
    .unwrap();
    for private in [
        ".codex/auth.json",
        ".claude/settings.json",
        ".claude/.credentials.json",
        ".claude/skills/plot/.env",
        ".claude/skills/plot/node_modules/x.js",
    ] {
        write(&here, private, "private\n");
    }
    write(&here, "notes/key.txt", "private\n");
    std::os::unix::fs::symlink(
        here.join("notes/key.txt"),
        here.join("elsewhere/plot/harmless.md"),
    )
    .unwrap();
    write(there, ".codex/AGENTS.md", "written on the server\n");

    let done = ok(
        &mut client,
        "clanker/nodes.personal",
        json!({ "nodeId": node, "on": true }),
    );
    assert_eq!(
        (&done["written"], &done["kept"]),
        (&json!(3), &json!([".codex/AGENTS.md"])),
        "{done}"
    );
    assert_eq!(read(".claude/CLAUDE.md").unwrap(), "be brief\n");
    assert_eq!(
        read(".claude/skills/plot/SKILL.md").unwrap(),
        "how to plot\n"
    );
    assert_eq!(read(".codex/AGENTS.md").unwrap(), "written on the server\n");
    let mode = std::fs::metadata(there.join(".claude/skills/plot/run.sh")).unwrap();
    assert_eq!(mode.permissions().mode() & 0o100, 0o100);
    for private in [
        ".codex/auth.json",
        ".claude/settings.json",
        ".claude/.credentials.json",
        ".claude/skills/plot/.env",
        ".claude/skills/plot/node_modules",
    ] {
        assert!(!there.join(private).exists(), "{private}");
    }
    let list = ok(&mut client, "clanker/nodes.list", json!({}));
    assert_eq!(list["nodes"][0]["personal"], true);

    // Later: one changed here, one changed there, one deleted here.
    write(&here, ".claude/CLAUDE.md", "be brief and kind\n");
    write(there, ".claude/skills/plot/SKILL.md", "improved there\n");
    write(&here, "elsewhere/plot/SKILL.md", "changed here\n");
    std::fs::remove_file(here.join("elsewhere/plot/run.sh")).unwrap();
    let again = json!({ "nodeId": node });
    let done = ok(&mut client, "clanker/nodes.personal", again.clone());
    assert_eq!(done["written"], 1, "{done}");
    assert_eq!(read(".claude/CLAUDE.md").unwrap(), "be brief and kind\n");
    assert_eq!(
        read(".claude/skills/plot/SKILL.md").unwrap(),
        "improved there\n"
    );
    assert!(read(".claude/skills/plot/run.sh").is_none());
    assert_eq!(
        ok(&mut client, "clanker/nodes.personal", again)["written"],
        0
    );

    // A name must stay below the known folders, and a link on the way is not followed.
    let (mut remote, _) = world.remote(&mut client, &node);
    for path in [
        "../x",
        ".ssh/authorized_keys",
        ".claude/skills/../../x",
        ".claude/settings.json",
        ".claude/skills/a\\b",
        ".codex/skills/auth.json",
    ] {
        let file = json!({ "path": path, "sha256": "0", "size": 1 });
        let refused = call(
            &mut remote,
            "clanker/hub.personal",
            json!({ "action": "offer", "source": "s", "take": true, "files": [file] }),
        );
        assert_eq!(refused["ok"], false, "{path}");
    }
    std::os::unix::fs::symlink(there.join("other"), there.join(".agents")).unwrap();
    write(&here, ".agents/skills/a/SKILL.md", "a\n");
    let done = ok(
        &mut client,
        "clanker/nodes.personal",
        json!({ "nodeId": node }),
    );
    assert!(done["kept"]
        .as_array()
        .unwrap()
        .contains(&json!(".agents/skills/a/SKILL.md")));
    assert!(!there.join("other").exists());

    let done = ok(
        &mut client,
        "clanker/nodes.personal",
        json!({ "nodeId": node, "on": false }),
    );
    assert_eq!(done["on"], false);
    assert!(read(".claude/CLAUDE.md").is_none());
    assert_eq!(
        read(".claude/skills/plot/SKILL.md").unwrap(),
        "improved there\n"
    );
    assert_eq!(read(".codex/AGENTS.md").unwrap(), "written on the server\n");
}
