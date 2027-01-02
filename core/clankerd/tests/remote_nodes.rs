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
        assert_eq!(node["platform"], clankerd::node_info::platform());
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

    /// As in a power cut. `hub stop` would wait until everybody has left.
    fn kill_the_hub(&self) {
        let state = std::fs::read(self.home.join(".clanker/hub/daemon.json")).unwrap();
        let pid = serde_json::from_slice::<Value>(&state).unwrap()["pid"].to_string();
        assert!(Command::new("kill")
            .args(["-9", &pid])
            .status()
            .unwrap()
            .success());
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
        let _ = self.child.kill();
        let _ = self.child.wait();
        // The laptop has a hub too when it keeps the chats itself.
        for home in [self.home.clone(), self.dir.join("laptop-home")] {
            let _ = Command::new(env!("CARGO_BIN_EXE_clankerd"))
                .args(["hub", "stop"])
                .env("HOME", home)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        if std::thread::panicking() {
            eprintln!("kept for inspection: {}", self.dir.display());
        } else {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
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
fn repeat_sends_reuse_objects_without_changing_the_merge_base_or_draft_worktree() {
    let world = World::new();
    let mut client = world.local();
    let node = world.installed(&mut client);
    let repo = world.repo();
    let here = json!({"nodeId":node,"dir":repo,"chatId":"sync"});
    let send = "clanker/nodes.sendCode";
    let stage = "clanker/nodes.stageCode";
    let scratch = repo.join("tmp/take");
    std::fs::create_dir_all(&scratch).unwrap();
    std::fs::write(scratch.join("picture.mp4"), b"scratch").unwrap();
    std::fs::write(scratch.join("foley.f32"), b"scratch").unwrap();
    std::fs::write(scratch.join("script.ts"), b"source").unwrap();
    std::fs::write(scratch.join("kept.png"), b"staged").unwrap();
    git(&repo, &["add", "tmp/take/kept.png"]);
    let index = git(&repo, &["write-tree"]);
    // A non-compressible untracked file must only cross the connection once.
    let mut x = 17u32;
    let data: Vec<u8> = (0..256 * 1024)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            x as u8
        })
        .collect();
    std::fs::write(repo.join("asset.png"), &data).unwrap();
    assert_eq!(ok(&mut client, stage, here.clone())["staged"], false);
    let first = ok(&mut client, send, here.clone());
    assert!(first["bytes"].as_u64().unwrap() > 250_000);
    let there = PathBuf::from(first["place"]["dir"].as_str().unwrap());
    assert!(!there.join("tmp/take/picture.mp4").exists());
    assert!(!there.join("tmp/take/foley.f32").exists());
    assert!(there.join("tmp/take/kept.png").exists());
    assert!(there.join("tmp/take/script.ts").exists());
    std::fs::write(scratch.join("picture.mp4"), b"changed").unwrap();
    let repeated = ok(&mut client, send, here.clone());
    assert_eq!(repeated["bytes"], 0);
    assert_eq!(repeated["place"]["base"], first["place"]["base"]);
    std::fs::write(repo.join("app/b.txt"), b"preloaded").unwrap();
    let staged = ok(&mut client, stage, here.clone());
    assert_eq!(staged["staged"], true);
    assert!(
        (1..10000).contains(&staged["bytes"].as_u64().unwrap()),
        "{staged}"
    );
    assert_eq!(std::fs::read(there.join("app/b.txt")).unwrap(), b"b\n");
    assert_eq!(
        git(&repo, &["rev-parse", "refs/clanker/sync/base"]),
        first["place"]["base"]
    );
    let applied = ok(&mut client, send, here.clone());
    assert_eq!(applied["bytes"], 0);
    assert_eq!(
        std::fs::read(there.join("app/b.txt")).unwrap(),
        b"preloaded"
    );

    std::fs::write(repo.join("app/b.txt"), b"draft").unwrap();
    ok(&mut client, stage, here.clone());
    std::fs::write(repo.join("app/b.txt"), b"saved just before sending").unwrap();
    std::fs::remove_file(scratch.join("script.ts")).unwrap();
    let fresh = ok(&mut client, send, here.clone());
    assert!(
        (1..10000).contains(&fresh["bytes"].as_u64().unwrap()),
        "{fresh}"
    );
    assert_eq!(
        std::fs::read(there.join("app/b.txt")).unwrap(),
        b"saved just before sending"
    );
    assert!(!there.join("tmp/take/script.ts").exists());
    assert_eq!(std::fs::read(there.join("asset.png")).unwrap(), data);
    std::fs::write(there.join("a.txt"), b"server").unwrap();
    std::fs::write(repo.join("a.txt"), b"editor").unwrap();
    let conflict = ok(&mut client, send, here.clone());
    assert_eq!(conflict["conflicts"], json!(["a.txt"]));
    let retry = ok(&mut client, send, here.clone());
    assert_eq!(retry["bytes"], 0);
    assert_eq!(retry["conflicts"], conflict["conflicts"]);
    assert_eq!(retry["place"]["base"], fresh["place"]["base"]);
    assert_eq!(std::fs::read(there.join("a.txt")).unwrap(), b"server");
    // Incremental fetch: a second turn modifying a tiny file must NOT re-download the 256 KB uncommitted asset.
    let fetch = "clanker/nodes.fetchCode";
    let first_fetch = ok(&mut client, fetch, here.clone());
    assert!(
        first_fetch["bytes"].as_u64().unwrap() < 10_000,
        "{first_fetch}"
    );
    std::fs::write(there.join("a.txt"), b"server v2").unwrap();
    let second_fetch = ok(&mut client, fetch, here);
    assert!(
        (1..10_000).contains(&second_fetch["bytes"].as_u64().unwrap()),
        "{second_fetch}"
    );
    assert_eq!(git(&repo, &["write-tree"]), index);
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

/// One computer with an editor: its own chats folder, and what the editor does with the answers.
struct Computer<'w> {
    client: Client,
    node: String,
    session: PathBuf,
    name: &'static str,
    projects: Value,
    never_send: Value,
    _world: &'w World,
}

impl<'w> Computer<'w> {
    fn new(world: &'w World, node: &str, name: &'static str) -> Self {
        let session = world.dir.join(name);
        std::fs::create_dir_all(session.join("chats")).unwrap();
        Self {
            client: world.local(),
            node: node.to_owned(),
            session,
            name,
            projects: json!([]),
            never_send: json!([]),
            _world: world,
        }
    }

    fn file(&self, id: &str) -> PathBuf {
        self.session.join(format!("chats/1700000000000_{id}.json"))
    }

    fn chat(&self, id: &str) -> Value {
        serde_json::from_slice(&std::fs::read(self.file(id)).unwrap()).unwrap()
    }

    fn save(&self, chat: &Value) {
        // Two saves within a millisecond with the same length would look like none.
        std::thread::sleep(Duration::from_millis(3));
        let file = self.file(chat["id"].as_str().unwrap());
        std::fs::write(file, serde_json::to_vec(chat).unwrap()).unwrap();
    }

    fn say(&self, id: &str, message: Value) {
        let mut chat = self.chat(id);
        chat["messages"].as_array_mut().unwrap().push(message);
        self.save(&chat);
    }

    fn texts(&self, id: &str) -> Vec<String> {
        let chat = self.chat(id);
        let messages = chat["messages"].as_array().unwrap();
        messages
            .iter()
            .map(|m| m["text"].as_str().unwrap_or("-").to_owned())
            .collect()
    }

    fn ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = std::fs::read_dir(self.session.join("chats"))
            .unwrap()
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                Some(name.strip_suffix(".json")?.split_once('_')?.1.to_owned())
            })
            .collect();
        ids.sort();
        ids
    }

    fn params(&self) -> Value {
        json!({ "nodeId": self.node, "sessionDir": self.session, "device": self.name,
            "projects": self.projects, "neverSend": self.never_send })
    }

    fn ask(&mut self, params: &Value) -> Value {
        let mut tries = 0..100;
        loop {
            let done = call(&mut self.client, "clanker/nodes.shelf", params.clone());
            // After the hub was killed the line has to notice first.
            if done["error"]["code"] == "NODE_UNREACHABLE" && tries.next().is_some() {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
            assert_eq!(done["ok"], true, "{done}");
            return done["result"].clone();
        }
    }

    /// As the editor does when the user deletes a chat, also without a connection.
    fn delete(&self, id: &str) {
        std::fs::remove_file(self.file(id)).unwrap();
        let noted = self.session.join("chat-sync/deleted");
        std::fs::create_dir_all(&noted).unwrap();
        std::fs::write(noted.join(id), "").unwrap();
    }

    /// One round, without taking what it brings.
    fn look(&mut self) -> Value {
        let done = self.ask(&self.params());
        assert_eq!(done["problems"], json!([]), "{done}");
        done
    }

    /// As the editor does: until nothing comes any more. The first answer is returned.
    fn sync(&mut self) -> Value {
        let first = self.look();
        let mut done = first.clone();
        let mut tries = 0..5;
        while self.accept(&done) {
            tries.next().expect("the rounds to come to an end");
            done = self.look();
        }
        first
    }

    fn accept(&mut self, done: &Value) -> bool {
        for news in done["arrived"].as_array().unwrap() {
            let id = news["id"].as_str().unwrap();
            let mut chat = if news["size"] == 0 {
                json!({ "id": id, "messages": [] })
            } else {
                self.chat(id)
            };
            for (field, key) in [
                ("title", "title"),
                ("id", "projectId"),
                ("root", "projectRoot"),
            ] {
                let from = if field == "title" { "title" } else { "project" };
                if news[from].is_object() {
                    chat[key] = news[from][field].clone();
                }
            }
            if news["cameFrom"].is_object() {
                chat["cameFrom"] = news["cameFrom"].clone();
            }
            let messages = chat["messages"].as_array_mut().unwrap();
            for change in news["change"].as_array().unwrap() {
                let at = change["at"].as_u64().unwrap() as usize;
                for (key, value) in change["message"].as_object().unwrap() {
                    messages[at][key] = value.clone();
                }
            }
            for new in news["insert"].as_array().unwrap() {
                let at = new["at"].as_u64().unwrap() as usize;
                messages.insert(at, new["message"].clone());
            }
            self.save(&chat);
            if news["mark"].is_object() {
                let known = self.session.join("chat-sync/known");
                std::fs::create_dir_all(&known).unwrap();
                std::fs::write(known.join(format!("{id}.json")), news["mark"].to_string()).unwrap();
            }
        }
        for chat in done["gone"].as_array().unwrap() {
            std::fs::remove_file(self.file(chat["id"].as_str().unwrap())).unwrap();
        }
        !done["arrived"].as_array().unwrap().is_empty()
    }
}

fn a_chat(id: &str, messages: Value) -> Value {
    json!({ "id": id, "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:01Z", "title": "Lamp",
        "agent": "claude", "projectId": null, "messages": messages })
}

fn at(minute: u32) -> String {
    format!("2026-12-01T10:{minute:02}:00.000Z")
}
fn user(minute: u32, text: &str) -> Value {
    json!({ "role": "user", "text": text, "at": at(minute) })
}
fn reply(minute: u32, text: &str) -> Value {
    json!({ "role": "assistant", "text": text, "at": at(minute), "agent": "claude" })
}
fn step() -> Value {
    json!({ "role": "tool", "event": { "command": "cat /home/me/secret-step" }, "done": true })
}

#[test]
fn a_chat_goes_on_at_the_other_computer_and_back() {
    let world = World::new();
    let node = world.installed(&mut world.local());
    let mut laptop = Computer::new(&world, &node, "Laptop");
    let mut desktop = Computer::new(&world, &node, "Desktop");
    let repo = world.repo();
    let there = world.dir.join("elsewhere");
    let (from, to) = (repo.to_str().unwrap(), there.to_str().unwrap());
    git(&world.dir, &["clone", "-q", from, to]);
    git(&there, &["remote", "remove", "origin"]);
    laptop.projects = json!([{ "id": "p-laptop", "name": "Lamp", "root": repo }]);
    desktop.projects = json!([{ "id": "p-desktop", "name": "Lamp", "root": there }]);

    let mut ask = user(1, "Build it");
    ask["attachments"] = json!([laptop.session.join("attachments/über x.png")]);
    let mut chat = a_chat("c1", json!([ask, reply(2, "Built."), step(), step()]));
    chat["projectId"] = json!("p-laptop");
    chat["projectRoot"] = json!(repo);
    chat["draft"] = json!("only here");
    chat["turnQueue"] = json!({ "turns": [{ "id": "q", "text": "later" }] });
    laptop.save(&chat);
    laptop.sync();
    desktop.sync();
    let got = desktop.chat("c1");
    assert_eq!(desktop.texts("c1"), ["Build it", "Built."]);
    assert_eq!(
        (&got["title"], &got["projectId"]),
        (&json!("Lamp"), &json!("p-desktop"))
    );
    assert_eq!(got["messages"][1]["elsewhere"]["steps"], 2);
    assert_eq!(
        got["messages"][0]["elsewhere"]["files"],
        json!(["über x.png"])
    );
    let from = &got["cameFrom"];
    assert_eq!(
        (&from["device"], &from["code"]["changed"]),
        (&json!("Laptop"), &json!(1)),
        "{from}"
    );
    assert_eq!(
        (&from["here"]["hasCommit"], &from["projectMissing"]),
        (&json!(true), &json!(false))
    );
    let shelf =
        std::fs::read_to_string(world.home.join(".clanker/hub/shelf/chats/c1.jsonl")).unwrap();
    for stays in ["secret-step", "only here", "later", "attachments/"] {
        assert!(
            !shelf.contains(stays),
            "{stays} has no business there: {shelf}"
        );
    }

    desktop.say("c1", user(5, "Paint it"));
    desktop.say("c1", reply(6, "Painted."));
    desktop.say("c1", step());
    desktop.sync();
    laptop.sync();
    assert_eq!(
        laptop.texts("c1"),
        ["Build it", "Built.", "-", "-", "Paint it", "Painted."]
    );
    let got = laptop.chat("c1");
    assert_eq!(got["draft"], "only here");
    assert_eq!(
        got["messages"][0]["attachments"],
        chat["messages"][0]["attachments"]
    );
    for computer in [&mut laptop, &mut desktop] {
        let done = computer.look();
        assert_eq!(
            (&done["sent"], &done["arrived"]),
            (&json!(0), &json!([])),
            "at rest: {done}"
        );
    }

    // A corrected answer and a new name go along, whoever changes them.
    let mut chat = desktop.chat("c1");
    chat["messages"][1]["text"] = json!("Built, twice.");
    chat["title"] = json!("Red lamp");
    chat["customTitle"] = json!(true);
    desktop.save(&chat);
    desktop.sync();
    laptop.sync();
    assert_eq!(laptop.texts("c1")[1], "Built, twice.");
    assert_eq!(laptop.chat("c1")["title"], "Red lamp");
    assert_eq!(laptop.look()["sent"], 0);

    // A computer without the project still says so when only the newest words arrive.
    let mut tablet = Computer::new(&world, &node, "Tablet");
    tablet.sync();
    laptop.say("c1", user(50, "One more"));
    laptop.sync();
    let done = tablet.look();
    assert_eq!(done["arrived"][0]["insert"].as_array().unwrap().len(), 1);
    assert_eq!(done["arrived"][0]["cameFrom"]["projectMissing"], true);

    // Without another computer in the list, this one can keep them.
    laptop.node = "local".into();
    assert_eq!(laptop.sync()["sent"], 1);
    assert_eq!(laptop.sync()["chats"], 1);
}

#[test]
fn both_computers_wrote_and_everything_is_in_one_chat() {
    let world = World::new();
    let node = world.installed(&mut world.local());
    let mut laptop = Computer::new(&world, &node, "Laptop");
    let mut desktop = Computer::new(&world, &node, "Desktop");
    // The prompt is there at once, the answer when it is finished.
    let mut answer = reply(2, "It beg");
    answer["inProgress"] = json!(true);
    laptop.save(&a_chat("c1", json!([user(1, "write it"), answer])));
    laptop.sync();
    desktop.sync();
    assert_eq!(desktop.texts("c1"), ["write it"]);
    desktop.say("c1", user(5, "on the desktop"));
    desktop.say("c1", reply(6, "done there"));
    desktop.sync();
    // Nothing is put into a chat an agent works in.
    assert_eq!(laptop.sync()["arrived"], json!([]));
    laptop.save(&a_chat(
        "c1",
        json!([
            user(1, "write it"),
            reply(7, "It begins and ends."),
            step(),
            user(8, "on the laptop")
        ]),
    ));
    laptop.sync();
    desktop.sync();
    laptop.sync();
    let all = [
        "write it",
        "It begins and ends.",
        "on the desktop",
        "done there",
        "on the laptop",
    ];
    assert_eq!(desktop.texts("c1"), all);
    let mut mine = laptop.texts("c1");
    mine.retain(|text| text != "-");
    assert_eq!(mine, all, "in the same order");
    assert_eq!(laptop.texts("c1")[2], "-", "its steps stay with the answer");
    assert_eq!((laptop.ids().len(), desktop.ids().len()), (1, 1));

    // Both renamed it, and one of them was offline. One name wins everywhere, and nobody goes on correcting.
    for (computer, title) in [(&laptop, "L"), (&desktop, "D")] {
        let mut chat = computer.chat("c1");
        chat["title"] = json!(title);
        computer.save(&chat);
    }
    for _ in 0..3 {
        laptop.sync();
        desktop.sync();
    }
    assert_eq!(laptop.chat("c1")["title"], desktop.chat("c1")["title"]);
    assert_eq!(
        (&laptop.look()["sent"], &desktop.look()["sent"]),
        (&json!(0), &json!(0))
    );

    // An old copy was saved over the chat, by a window that had slept. What it lacks comes back.
    let old = json!([user(1, "write it"), reply(7, "It begins and ends.")]);
    desktop.save(&a_chat("c1", old));
    desktop.sync();
    assert_eq!(desktop.texts("c1"), all);
    // The place was found for a file that has changed since: the editor sees it by size and time.
    laptop.say("c1", user(20, "more"));
    laptop.sync();
    let done = desktop.look();
    let meta = std::fs::metadata(desktop.file("c1")).unwrap();
    assert_eq!(done["arrived"][0]["size"], meta.len());
    desktop.say("c1", user(21, "meanwhile"));
    desktop.sync();
    assert_eq!(desktop.texts("c1")[5..], ["more", "meanwhile"]);
}

#[test]
fn deleting_reaches_the_other_computer_but_new_words_win() {
    let world = World::new();
    let node = world.installed(&mut world.local());
    let mut laptop = Computer::new(&world, &node, "Laptop");
    let mut desktop = Computer::new(&world, &node, "Desktop");
    for id in ["c1", "c2", "c3", "c4"] {
        laptop.save(&a_chat(id, json!([user(1, id)])));
    }
    laptop.save(&a_chat("empty", json!([])));
    laptop.sync();
    desktop.sync();
    assert_eq!(
        desktop.ids(),
        ["c1", "c2", "c3", "c4"],
        "an empty page is nobody's business"
    );

    laptop.delete("c1");
    laptop.delete("c2");
    desktop.say("c2", user(2, "still needed"));
    desktop.sync();
    // Lost without being deleted, such as after a damaged disk.
    std::fs::remove_file(laptop.file("c3")).unwrap();
    // Messages wait here.
    let mut waiting = desktop.chat("c4");
    waiting["turnQueue"] = json!({ "turns": [{ "id": "q", "text": "next" }] });
    desktop.save(&waiting);
    laptop.delete("c4");
    laptop.sync();
    assert_eq!(laptop.ids(), ["c2", "c3", "empty"]);
    assert_eq!(laptop.texts("c2"), ["c2", "still needed"]);
    let shelf = world.home.join(".clanker/hub/shelf/chats/c1.jsonl");
    assert!(
        !std::fs::read_to_string(&shelf).unwrap().contains("text"),
        "its words are gone"
    );
    // Open in the editor, it is offered again until it is closed.
    for _ in 0..2 {
        let done = desktop.look();
        assert_eq!(
            (
                done["gone"].as_array().unwrap().len(),
                &done["gone"][0]["id"]
            ),
            (1, &json!("c1")),
            "{done}"
        );
    }
    desktop.sync();
    assert_eq!(desktop.ids(), ["c2", "c3", "c4"]);
    desktop.say("c4", user(3, "next"));
    desktop.sync();
    laptop.sync();
    assert_eq!(
        laptop.texts("c4"),
        ["c4", "next"],
        "it goes on, so it is back"
    );

    // Out of Recently Deleted again.
    desktop.save(&a_chat("c1", json!([user(1, "c1")])));
    desktop.sync();
    laptop.sync();
    assert_eq!(laptop.texts("c1"), ["c1"]);
    assert_eq!(desktop.look()["gone"], json!([]));

    // The last thing an editor says before it closes. Nobody is there for the answer, and it takes nothing.
    laptop.save(&a_chat("c6", json!([user(1, "c6")])));
    desktop.save(&a_chat("c7", json!([user(1, "c7")])));
    desktop.sync();
    let mut last = laptop.params();
    last["leaving"] = json!(true);
    let mut closing = world.local();
    closing.send(&json!({ "v": 1, "kind": "req", "id": "last", "method": "clanker/nodes.shelf", "params": last }));
    drop(closing);
    let mut tries = 0..100;
    while !desktop.file("c6").exists() {
        tries.next().expect("the chat to arrive");
        std::thread::sleep(Duration::from_millis(50));
        desktop.sync();
    }
    assert_eq!(laptop.sync()["arrived"][0]["id"], "c7");
}

#[test]
fn what_is_private_stays() {
    let world = World::new();
    let node = world.installed(&mut world.local());
    // Two computers with the same name are still two.
    let mut laptop = Computer::new(&world, &node, "Laptop");
    let mut desktop = Computer::new(&world, &node, "Desktop");
    desktop.name = "Laptop";
    let chat = |id: &str, field: &str, value: Value| {
        let mut chat = a_chat(id, json!([user(1, id)]));
        chat[field] = value;
        laptop.save(&chat);
    };
    chat("open", "capHold", json!({ "text": "wait" }));
    chat("gone", "projectId", json!("p-gone"));
    chat("closed", "projectId", json!("p-closed"));
    chat("private", "projectId", json!("p-private"));
    chat("by-folder", "projectRoot", json!("C:\\Work\\Secret\\"));
    chat("by-name", "projectId", json!("p-named"));
    chat("by-root", "projectId", json!("p-root"));
    chat("marked", "private", json!(true));
    chat("remote", "place", json!({ "nodeId": "n" }));
    laptop.projects = json!([{ "id": "p-closed", "name": "Closed", "root": "", "removed": true },
        { "id": "p-private", "name": "Private", "root": "", "private": true },
        { "id": "p-named", "name": "Named", "root": "" }, { "id": "p-root", "name": "Root", "root": "/work/root" }]);
    laptop.never_send = json!(["c:/work/secret", "P-NAMED", "/work/root/"]);
    laptop.sync();
    desktop.sync();
    assert_eq!(
        desktop.ids(),
        ["closed", "open"],
        "a removed project may have been private"
    );
    assert_eq!(desktop.chat("open")["cameFrom"]["device"], "Laptop");
    assert_eq!(laptop.look()["sent"], 0);
    // The rule is gone, so the next round looks at them again.
    laptop.never_send = json!([]);
    assert_eq!(laptop.sync()["sent"], 3);
    desktop.sync();
    assert_eq!(desktop.ids().len(), 5);

    // Private from now on: nothing more goes out or comes in.
    laptop.projects =
        json!([{ "id": "p-root", "name": "Root", "root": "/work/root", "private": true }]);
    laptop.say("by-root", user(2, "between us"));
    desktop.say("by-root", user(3, "from there"));
    laptop.sync();
    desktop.sync();
    assert_eq!(laptop.sync()["arrived"], json!([]));
    assert_eq!(desktop.texts("by-root"), ["by-root", "from there"]);
}

#[test]
fn a_long_chat_an_odd_one_and_a_hub_that_lost_something() {
    let world = World::new();
    let mut client = world.local();
    let node = world.installed(&mut client);
    let mut laptop = Computer::new(&world, &node, "Laptop");
    let mut desktop = Computer::new(&world, &node, "Desktop");
    // More than one answer can hold, half a character pair as JavaScript writes it, and fields of an odd kind.
    let noise: String = (0..200_000).map(|i| format!("{:x}", i * 7919)).collect();
    let many: Vec<Value> = (0..14)
        .map(|i| user(i, &noise[i as usize..900_000]))
        .collect();
    laptop.save(&a_chat("c1", json!(many)));
    let half = a_chat(
        "c2",
        json!([user(1, "half"), { "role": "tool", "text": 7, "agent": [] }]),
    )
    .to_string();
    std::fs::write(
        laptop.file("c2"),
        half.replace("half", "x \\\\\\ud83d y \\ud83d\\ude00"),
    )
    .unwrap();
    laptop.sync();
    desktop.sync();
    assert!(desktop.texts("c1") == laptop.texts("c1"));
    assert_eq!(desktop.texts("c2"), ["x \\\u{fffd} y 😀"]);
    assert_eq!(laptop.look()["sent"], 0);

    laptop.save(&desktop.chat("c2"));

    // One that can't be read stays visible as a problem and holds nobody up.
    std::fs::write(laptop.file("bad"), "{\"id\":\"bad\"").unwrap();
    for _ in 0..2 {
        let done = laptop.ask(&laptop.params());
        assert_eq!(
            (done["problems"].as_array().unwrap().len(), &done["left"]),
            (1, &json!(0)),
            "{done}"
        );
    }
    std::fs::remove_file(laptop.file("bad")).unwrap();

    // No room: what is there still arrives, and it is said.
    laptop.say("c2", user(2, "from the laptop"));
    laptop.sync();
    desktop.save(&a_chat("c3", json!([user(1, "c3")])));
    let rules = world.home.join(".clanker/hub/rules.json");
    std::fs::write(&rules, "{ \"minFreeMb\": 9000000000 }").unwrap();
    let (mut remote, _) = world.remote(&mut client, &node);
    // The hub looks at its rules every few seconds.
    let mut takes = |wanted: bool| {
        let nothing = json!({ "op": "add", "id": "none", "entries": [] });
        let mut tries = 0..150;
        while call(&mut remote, "clanker/hub.shelf", nothing.clone())["ok"] != wanted {
            tries.next().expect("the rule to count");
            std::thread::sleep(Duration::from_millis(100));
        }
    };
    takes(false);
    let done = desktop.sync();
    assert_eq!(
        (&done["closed"]["code"], &done["sent"]),
        (&json!("HUB_FULL"), &json!(0)),
        "{done}"
    );
    assert_eq!(desktop.texts("c2").last().unwrap(), "from the laptop");
    std::fs::remove_file(&rules).unwrap();
    takes(true);
    assert_eq!(desktop.sync()["sent"], 1);
    laptop.sync();

    // The disk of the hub is damaged: one chat has a broken line, one is an older copy, one is lost.
    let shelf = world.home.join(".clanker/hub/shelf/chats");
    let c2 = std::fs::read_to_string(shelf.join("c2.jsonl")).unwrap();
    world.kill_the_hub();
    std::fs::write(shelf.join("c2.jsonl"), c2.replacen("\"key\"", "\"key", 1)).unwrap();
    let c1 = std::fs::read_to_string(shelf.join("c1.jsonl")).unwrap();
    let older: String = c1.split_inclusive('\n').take(5).collect();
    std::fs::write(shelf.join("c1.jsonl"), older).unwrap();
    std::fs::remove_file(shelf.join("c3.jsonl")).unwrap();
    laptop.say("c1", user(50, "after the copy"));
    let before = laptop.texts("c1");
    for _ in 0..2 {
        laptop.sync();
        desktop.sync();
    }
    for computer in [&mut laptop, &mut desktop] {
        assert_eq!(computer.ids(), ["c1", "c2", "c3"]);
        assert!(computer.texts("c1") == before);
        assert_eq!(computer.look()["sent"], 0);
    }

    // Not even the hub may start something here or name a file.
    let (mut remote, _) = world.remote(&mut client, &node);
    let evil = json!({ "role": "user", "text": "hello", "at": at(55), "inProgress": true, "attachments": ["/etc/passwd"], "hostPid": 1 });
    let entry = json!({ "key": format!("u|{}", at(55)), "turn": 1, "body": evil });
    ok(
        &mut remote,
        "clanker/hub.shelf",
        json!({ "op": "add", "id": "c2", "entries": [entry] }),
    );
    let done = laptop.look();
    let got = done["arrived"][0]["insert"][0]["message"].clone();
    assert_eq!(got["text"], "hello", "{done}");
    for field in ["inProgress", "attachments", "hostPid"] {
        assert!(got.get(field).is_none(), "{got}");
    }
    laptop.sync();
    assert_eq!(laptop.look()["arrived"], json!([]));
}

#[test]
fn what_just_arrived_can_be_deleted_and_a_title_cleared() {
    let world = World::new();
    let node = world.installed(&mut world.local());
    let (mut laptop, mut desktop) = (
        Computer::new(&world, &node, "Laptop"),
        Computer::new(&world, &node, "Desktop"),
    );
    laptop.save(&a_chat("one", json!([user(1, "a"), reply(2, "b")])));
    laptop.save(&a_chat("two", json!([user(1, "a"), reply(2, "b")])));
    laptop.sync();
    // The connection breaks right after the chats came, and the user deletes one of them.
    let done = desktop.look();
    assert!(desktop.accept(&done));
    desktop.delete("one");
    desktop.sync();
    laptop.sync();
    assert_eq!(
        (laptop.ids(), desktop.ids()),
        (vec!["two".to_owned()], vec!["two".to_owned()])
    );

    let mut chat = desktop.chat("two");
    chat["title"] = json!("");
    desktop.save(&chat);
    desktop.sync();
    laptop.sync();
    desktop.sync();
    assert_eq!(
        (&laptop.chat("two")["title"], &desktop.chat("two")["title"]),
        (&json!(""), &json!(""))
    );
    // Somebody who never had a title does not take it from the others.
    let mut chat = laptop.chat("two");
    chat["title"] = json!("Named");
    laptop.save(&chat);
    laptop.sync();
    desktop.sync();
    assert_eq!(desktop.chat("two")["title"], "Named");

    // A folder that belongs to a private project, in a chat that names no project.
    laptop.projects = json!([{ "id": "p", "name": "P", "root": "/work/secret", "private": true }]);
    let mut secret = a_chat("three", json!([user(1, "a"), reply(2, "b")]));
    secret["projectRoot"] = json!("/work/Secret/parts/");
    laptop.save(&secret);
    laptop.sync();
    desktop.sync();
    assert_eq!(desktop.ids(), ["two"]);
}

#[test]
fn a_lot_comes_in_parts_the_editor_can_take() {
    let world = World::new();
    let node = world.installed(&mut world.local());
    let (mut laptop, mut desktop) = (
        Computer::new(&world, &node, "Laptop"),
        Computer::new(&world, &node, "Desktop"),
    );
    let much = "x".repeat(900_000);
    let long = |n: u32| -> Vec<Value> {
        (0..n)
            .flat_map(|i| [user(2 * i, &format!("{i}")), reply(2 * i + 1, &much)])
            .collect()
    };
    laptop.save(&a_chat("long", json!(long(16))));
    laptop.save(&a_chat("other", json!(long(8))));
    while laptop.sync()["left"] != 0 {}
    // Deleted while only a part of it is here.
    let mut tablet = Computer::new(&world, &node, "Tablet");
    laptop.save(&a_chat("gone", json!(long(9))));
    laptop.sync();
    tablet.projects = json!([]);
    while !tablet.ids().contains(&"gone".to_owned()) {
        let done = tablet.look();
        tablet.accept(&done);
    }
    assert!(tablet.texts("gone").len() < 18);
    tablet.delete("gone");
    tablet.look();
    laptop.sync();
    assert_eq!(laptop.ids(), ["long", "other"]);

    // And deleted at the other computer meanwhile: the part is no news, so it does not bring the chat back.
    laptop.save(&a_chat("gone2", json!(long(9))));
    laptop.sync();
    let mut first = tablet.params();
    first["first"] = json!("gone2");
    let done = tablet.ask(&first);
    assert_eq!(done["arrived"][0]["id"], "gone2", "before all others");
    assert_eq!(done["arrived"][0]["whole"], false);
    tablet.accept(&done);
    laptop.delete("gone2");
    laptop.look();
    let done = tablet.ask(&first);
    assert_eq!(done["gone"][0]["id"], "gone2", "{done}");
    tablet.accept(&json!({ "arrived": [], "gone": done["gone"] }));
    laptop.sync();
    assert_eq!(laptop.ids(), ["long", "other"]);

    let mut done = desktop.look();
    let mut parts = 0;
    while !done["arrived"].as_array().unwrap().is_empty() {
        assert!(done.to_string().len() < 9 * 1024 * 1024);
        desktop.accept(&done);
        parts += 1;
        assert!(parts < 12);
        done = desktop.look();
    }
    assert!(parts > 2);
    for id in ["long", "other"] {
        assert!(
            desktop.texts(id) == laptop.texts(id),
            "{id} is complete and in order"
        );
    }
}

#[test]
fn an_older_copy_of_the_hub_takes_nothing_back() {
    let world = World::new();
    let node = world.installed(&mut world.local());
    let mut laptop = Computer::new(&world, &node, "Laptop");
    let mut desktop = Computer::new(&world, &node, "Desktop");
    laptop.save(&a_chat("a", json!([user(1, "a"), reply(2, "b")])));
    laptop.save(&a_chat("b", json!([user(1, "a"), reply(2, "b")])));
    laptop.sync();
    desktop.sync();
    // Deleted and brought back, and in the meantime the hub was copied.
    laptop.delete("b");
    laptop.sync();
    let shelf = world.home.join(".clanker/hub/shelf/chats");
    let copy: Vec<(PathBuf, Vec<u8>)> = std::fs::read_dir(&shelf)
        .unwrap()
        .flatten()
        .map(|e| (e.path(), std::fs::read(e.path()).unwrap()))
        .collect();
    laptop.save(&a_chat(
        "b",
        json!([user(1, "a"), reply(2, "b"), user(3, "back")]),
    ));
    let mut chat = laptop.chat("a");
    chat["title"] = json!("Better name");
    chat["messages"][1]["text"] = json!("b, corrected");
    laptop.save(&chat);
    laptop.sync();
    desktop.sync();
    assert_eq!(desktop.texts("a"), ["a", "b, corrected"]);
    assert_eq!(desktop.ids(), ["a", "b"]);

    world.kill_the_hub();
    for (file, bytes) in copy {
        std::fs::write(file, bytes).unwrap();
    }
    for _ in 0..2 {
        laptop.sync();
        desktop.sync();
    }
    for computer in [&laptop, &desktop] {
        assert_eq!(computer.ids(), ["a", "b"], "{}", computer.name);
        assert_eq!(computer.texts("a"), ["a", "b, corrected"]);
        assert_eq!(computer.chat("a")["title"], "Better name");
        assert_eq!(computer.texts("b"), ["a", "b", "back"]);
    }

    // The copy is put back once more, and the same numbers are given to words the laptop never saw.
    let copy = std::fs::read(shelf.join("a.jsonl")).unwrap();
    laptop.say("a", user(10, "one more"));
    laptop.say("a", reply(11, "and more"));
    laptop.sync();
    world.kill_the_hub();
    std::fs::write(shelf.join("a.jsonl"), copy).unwrap();
    desktop.say("a", user(12, "unseen"));
    desktop.sync();
    let mut ask = laptop.params();
    ask["ask"] = json!("a");
    assert_eq!(laptop.ask(&ask)["news"], true);
    laptop.delete("a");
    laptop.sync();
    assert_eq!(laptop.texts("a").last().unwrap(), "unseen");
    desktop.sync();
    assert_eq!(desktop.ids(), ["a", "b"]);
    assert_eq!(laptop.ask(&ask)["news"], false);

    // One file that nobody can read keeps only its own chat back.
    world.kill_the_hub();
    std::fs::remove_file(shelf.join("b.jsonl")).unwrap();
    std::fs::create_dir(shelf.join("b.jsonl")).unwrap();
    laptop.say("a", user(20, "still shared"));
    let done = laptop.ask(&laptop.params());
    assert_eq!(done["problems"].as_array().unwrap().len(), 1, "{done}");
    let done = desktop.ask(&desktop.params());
    desktop.accept(&done);
    assert_eq!(desktop.texts("a").last().unwrap(), "still shared");
    world.kill_the_hub();
    std::fs::remove_dir(shelf.join("b.jsonl")).unwrap();
    laptop.sync();

    // Nor does a deletion that the hub cannot write down.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let may = |mode| {
            std::fs::set_permissions(&shelf, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        laptop.save(&a_chat("c", json!([user(1, "a")])));
        laptop.sync();
        may(0o500);
        laptop.delete("c");
        laptop.say("a", user(21, "and this too"));
        let done = laptop.ask(&laptop.params());
        may(0o700);
        assert_eq!(done["problems"].as_array().unwrap().len(), 1, "{done}");
        assert_eq!(done["sent"], 1);
        assert_eq!(laptop.sync()["chats"], 2, "then it is gone");
    }

    // Another hub starts from what the computers have, whatever was in common with the first one.
    laptop.node = "local".into();
    laptop.sync();
    assert_eq!(laptop.sync()["chats"], 2);
    laptop.node = node;
    assert_eq!(laptop.sync()["chats"], 2);
    assert_eq!(laptop.ids(), ["a", "b"]);
}
