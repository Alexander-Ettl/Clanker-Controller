//! Chats that work in a provider's own cloud, with stand-ins for `claude`, `codex` and `gh` and a repository
//! that plays GitHub. This computer's own hub runs them, reached without SSH.
#![cfg(unix)]

mod common;

use std::io::{BufRead, BufReader};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use common::{auth_frame, wait_until, Client, TOKEN};
use serde_json::{json, Value};

/// The thread "works" in a clone of GitHub and prints what the prompt asks for.
const CODEX: &str = r#"#!/bin/sh
case "$1" in --version) echo "codex-cli 0.180.0"; exit 0 ;; login) exit 0 ;; esac
printf '%s\n' "$*" >> "$HOME/codex.log"
input=$(cat)
printf '%s\n' "$input" >> "$HOME/codex-input.log"
cloud="$HOME/codex-cloud"
[ -d "$cloud" ] || git clone -q https://github.com/me/project "$cloud"
say() { python3 -c 'import json,sys; print(json.dumps({"type":"item.completed","item":{"id":"i","type":"agent_message","text":sys.stdin.read().rstrip("\n")}}))'; }
echo '{"type":"thread.started","thread_id":"6b2f1b92-9454-83eb-bdbf-8dddd377206f"}'
echo '{"type":"turn.started"}'
case "$input" in
  *"connection was interrupted"*)
    echo x >> "$HOME/asked"
    if [ -e "$HOME/offline" ]; then echo "error sending request for url" >&2; exit 1; fi
    if [ -e "$HOME/broken" ]; then echo "thread is locked" >&2; exit 1; fi
    echo "The swallowed answer." | say ;;
  *"lose me"*) exit 1 ;;
  *"go silent"*) echo $$ > "$HOME/silent"; exec sleep 60 ;;
  *"as a patch"*)
    cd "$cloud" && eval "$(printf '%s\n' "$input" | grep '^git add')" > "$HOME/patch"
    [ -e "$HOME/garble" ] && sed 's/from the cloud/from a cloud/' "$HOME/patch" > "$HOME/patch.new" && mv "$HOME/patch.new" "$HOME/patch"
    if [ -s "$HOME/patch" ]; then { echo '~~~~~~patch'; cat "$HOME/patch"; echo '~~~~~~'; } | say; else echo EMPTY | say; fi ;;
  *) echo "line from the cloud: $input" | head -n 1 >> "$cloud/cloud.txt"; echo "Did it in the cloud." | say ;;
esac
echo '{"type":"turn.completed","usage":{"input_tokens":0,"output_tokens":0}}'
"#;

const CLAUDE: &str = r#"#!/bin/sh
case "$1" in --version) echo "2.1.358 (Claude Code)"; exit 0 ;; auth) echo '{"loggedIn": true}'; exit 0 ;; esac
printf '%s\n' "$*" >> "$HOME/claude.log"
cat >> "$HOME/claude-input.log"
if [ -e "$HOME/archived" ]; then echo '{"ok":false,"session_id":"x","error":"Session not found"}'; exit 1; fi
echo '{"ok":true,"session_id":"session_01H5WNSAQCy19m72DDsXCdJw","url":"https://claude.ai/code/session_01H5WNSAQCy19m72DDsXCdJw?from=cli&m=0"}'
"#;

const GH: &str = r#"#!/bin/sh
printf '%s\n' "$*" >> "$HOME/gh.log"
case "$1 $2" in
  "auth status") exit 0 ;;
  "agent-task create") cat > "$HOME/gh-input.log"; echo "https://github.com/me/project/pull/7/agent-sessions/0d0a4c0e-1111-2222-3333-444455556666" ;;
  "agent-task view") if [ -e "$HOME/pr-ready" ]; then state=completed; else state=in_progress; fi
    echo "{\"state\":\"$state\",\"pullRequestNumber\":7,\"pullRequestUrl\":\"https://github.com/me/project/pull/7\"}" ;;
  "pr view") echo '{"headRefName":"copilot/fix-it","title":"Fix it","body":"I fixed it.","url":"https://github.com/me/project/pull/7"}' ;;
  *) exit 1 ;;
esac
"#;

struct World {
    dir: PathBuf,
    child: Child,
    endpoint: String,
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
        let dir = common::temp_dir("clanker-cloud");
        for (name, body) in [("codex", CODEX), ("claude", CLAUDE), ("gh", GH)] {
            let file = dir.join(".local/bin").join(name);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, body).unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let github = dir.join("github");
        std::fs::write(
            dir.join(".gitconfig"),
            format!(
                "[user]\nname = T\nemail = t@example.com\n[url \"{0}/\"]\ninsteadOf = https://github.com/\n",
                github.display()
            ),
        )
        .unwrap();
        let bare = github.join("me/project");
        std::fs::create_dir_all(&bare).unwrap();
        git(&bare, &["init", "-q", "--bare", "-b", "main"]);
        let repo = dir.join("project");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]);
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        git(&repo, &["add", "-A"]);
        git(&repo, &["commit", "-q", "-m", "start"]);
        git(&repo, &["push", "-q", &bare.to_string_lossy(), "main"]);
        git(
            &repo,
            &[
                "remote",
                "add",
                "origin",
                "https://github.com/me/project.git",
            ],
        );
        // GitHub answers with and without the ending.
        std::os::unix::fs::symlink(&bare, github.join("me/project.git")).unwrap();
        std::fs::write(repo.join("a.txt"), "one\nonly here\n").unwrap();

        let endpoint = common::endpoint_in(&dir);
        let mut child = Command::new(env!("CARGO_BIN_EXE_clankerd"))
            .args(["--socket", &endpoint, "--idle-timeout-ms", "0"])
            .env_clear()
            .env("HOME", &dir)
            // First, so that a real `gh` in /usr/bin is never asked.
            .env(
                "PATH",
                format!("{}:/usr/bin:/bin", dir.join(".local/bin").display()),
            )
            .env("CLANKERD_TOKEN", TOKEN)
            .env("CLANKER_CLOUD_LOOK_MS", "60")
            .env("CLANKER_GITHUB", &github)
            .env("CLANKER_CLOUD_SLEPT_MS", "1500")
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
            child,
            endpoint,
        }
    }

    fn clients(&self) -> (Client, Client) {
        let mut local = Client::connect(&self.endpoint);
        assert_eq!(local.request(&auth_frame("a", TOKEN))["ok"], true);
        let open = ok(
            &mut local,
            "clanker/nodes.open",
            json!({ "nodeId": "local" }),
        );
        let mut hub = Client::connect(open["endpoint"].as_str().unwrap());
        let welcome = hub.request(&auth_frame("a", open["token"].as_str().unwrap()));
        assert_eq!(welcome["ok"], true, "{welcome}");
        (local, hub)
    }

    fn read(&self, name: &str) -> String {
        std::fs::read_to_string(self.dir.join(name)).unwrap_or_default()
    }

    fn touch(&self, name: &str) {
        std::fs::write(self.dir.join(name), "").unwrap();
    }

    fn code(&self, chat: &str) -> Value {
        json!({ "nodeId": "local", "chatId": chat, "dir": self.dir.join("project") })
    }

    /// What a cloud does on GitHub: a branch from `main` with one more file.
    fn push(&self, branch: &str, file: &str, message: &str) {
        let work = self.dir.join("elsewhere");
        let bare = self.dir.join("github/me/project");
        if !work.exists() {
            git(
                &self.dir,
                &["clone", "-q", &bare.to_string_lossy(), "elsewhere"],
            );
        }
        std::fs::write(work.join(file), "from the cloud\n").unwrap();
        git(&work, &["add", "-A"]);
        git(&work, &["commit", "-q", "-m", message]);
        git(&work, &["push", "-q", "origin", &format!("HEAD:{branch}")]);
    }
}

impl World {
    fn hub_stop(&self) {
        let _ = Command::new(env!("CARGO_BIN_EXE_clankerd"))
            .args(["hub", "stop"])
            .env("HOME", &self.dir)
            .env_remove("CLANKER_HUB_HOME")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

impl Drop for World {
    fn drop(&mut self) {
        self.hub_stop();
        let _ = self.child.kill();
        let _ = self.child.wait();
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

/// Waits until the chat looks as expected and returns it.
fn chat_where(hub: &mut Client, chat: &str, what: &str, fits: impl Fn(&Value) -> bool) -> Value {
    let mut last = Value::Null;
    let done = wait_until(Duration::from_secs(15), || {
        last = ok(hub, "clanker/hub.chat", json!({ "chatId": chat }));
        last["running"].is_null() && fits(&last["chat"])
    });
    assert!(done, "{what}: {last}");
    last["chat"].clone()
}

fn send(hub: &mut Client, chat: &str, id: &str, text: &str, cloud: Option<&str>) -> Value {
    let mut params = json!({ "chatId": chat, "id": id, "text": text });
    if let Some(cloud) = cloud {
        params["cloud"] = json!(cloud);
    }
    call(hub, "clanker/hub.send", params)
}

fn branch(agent: &str, chat: &str) -> String {
    let of = clankerd::cloud::Cloud::of_agent(agent).unwrap();
    clankerd::cloud::answer_branch(of, chat)
}

/// The stand-in for GitHub shows its repository to everybody, as GitHub does with a public one.
fn allow_public(hub: &mut Client, chat: &str) {
    let ask = json!({ "chatId": chat, "action": "visibility", "provider": "claude" });
    let seen = ok(hub, "clanker/hub.cloud", ask.clone());
    assert_eq!(seen, json!({ "repo": "me/project", "ask": true }));
    let allow = json!({ "chatId": chat, "action": "allowPublic" });
    ok(hub, "clanker/hub.cloud", allow);
    assert_eq!(ok(hub, "clanker/hub.cloud", ask)["ask"], false);
}

fn paths(changes: &Value) -> Vec<&str> {
    let list = changes["changes"].as_array().unwrap();
    list.iter().map(|c| c["path"].as_str().unwrap()).collect()
}

#[test]
fn codex_works_in_its_cloud_and_its_changes_are_checked() {
    let world = World::new();
    let (mut local, mut hub) = world.clients();
    ok(&mut local, "clanker/nodes.sendCode", world.code("c1"));
    let sent = send(&mut hub, "c1", "m1", "add a line", Some("codex"));
    assert_eq!(sent["result"]["state"], "started", "{sent}");
    let chat = chat_where(&mut hub, "c1", "an answer", |c| {
        c["cloud"]["id"].is_string()
    });
    assert_eq!(chat["messages"][1]["text"], "Did it in the cloud.");
    assert_eq!(chat["messages"][1]["agent"], "codex");
    assert_eq!(world.read("codex.log").trim(), "exec --cloud --json -");

    // The second message needs no mention of the cloud and goes on in the same thread.
    send(&mut hub, "c1", "m2", "and another", None);
    chat_where(&mut hub, "c1", "a second answer", |c| {
        c["messages"].as_array().unwrap().len() == 4
    });
    let log = world.read("codex.log");
    assert!(
        log.ends_with("exec resume 6b2f1b92-9454-83eb-bdbf-8dddd377206f --cloud --json -\n"),
        "{log}"
    );

    // One wrong word on the way, and nothing is taken in.
    world.touch("garble");
    let fetch = json!({ "chatId": "c1", "action": "fetch" });
    ok(&mut hub, "clanker/hub.cloud", fetch.clone());
    let chat = chat_where(&mut hub, "c1", "a refusal", |c| {
        c["cloud"]["note"].is_string()
    });
    assert!(chat["cloud"]["seen"].is_null(), "{chat}");
    std::fs::remove_file(world.dir.join("garble")).unwrap();

    ok(&mut hub, "clanker/hub.cloud", fetch.clone());
    let chat = chat_where(&mut hub, "c1", "the changes", |c| {
        c["cloud"]["seen"].is_string()
    });
    assert!(chat["cloud"]["note"].is_null(), "{chat}");
    let result = ok(&mut local, "clanker/nodes.fetchCode", world.code("c1"));
    assert_eq!(
        paths(&result),
        ["cloud.txt"],
        "the person's own edit is no change of the cloud"
    );

    // More work there: only the difference comes, on top of what is here.
    send(&mut hub, "c1", "m3", "third", None);
    chat_where(&mut hub, "c1", "a third answer", |c| {
        c["messages"].as_array().unwrap().len() == 6
    });
    let before = chat["cloud"]["seen"].clone();
    ok(&mut hub, "clanker/hub.cloud", fetch);
    chat_where(&mut hub, "c1", "newer changes", |c| {
        c["cloud"]["busy"].is_null() && c["cloud"]["seen"] != before
    });
    ok(&mut local, "clanker/nodes.fetchCode", world.code("c1"));
    let applied = ok(&mut local, "clanker/nodes.applyCode", world.code("c1"));
    assert_eq!(applied["applied"], true, "{applied}");
    assert_eq!(world.read("project/cloud.txt").lines().count(), 3);
    assert_eq!(world.read("project/a.txt"), "one\nonly here\n");
}

#[test]
fn claude_answers_later_through_a_branch() {
    let world = World::new();
    let (mut local, mut hub) = world.clients();
    ok(&mut local, "clanker/nodes.sendCode", world.code("chat-2"));
    let early = send(&mut hub, "chat-2", "m1", "fix it", Some("claude"));
    assert_eq!(early["error"]["code"], "CLOUD_START", "{early}");
    let join = |session: &str| json!({ "chatId": "chat-2", "action": "join", "session": session });
    assert_eq!(
        call(
            &mut hub,
            "clanker/hub.cloud",
            join("https://evil.example/x")
        )["ok"],
        false
    );
    let joined = ok(
        &mut hub,
        "clanker/hub.cloud",
        join("View: https://claude.ai/code/session_01H5WNSAQCy19m72DDsXCdJw?from=cli&m=0"),
    );
    assert_eq!(
        joined["cloud"]["url"],
        "https://claude.ai/code/session_01H5WNSAQCy19m72DDsXCdJw"
    );

    // Everybody could read the answer, so nothing goes out before the owner has agreed.
    send(&mut hub, "chat-2", "m0", "fix it", Some("claude"));
    let chat = chat_where(&mut hub, "chat-2", "the refusal", |c| {
        c["messages"].as_array().unwrap().len() == 2
    });
    let error = chat["messages"][1]["error"].as_str().unwrap();
    assert!(error.contains("public"), "{error}");
    assert_eq!(world.read("claude.log"), "");
    ok(
        &mut hub,
        "clanker/hub.delete",
        json!({ "chatId": "chat-2", "forever": true }),
    );
    ok(&mut local, "clanker/nodes.sendCode", world.code("chat-2"));
    allow_public(&mut hub, "chat-2");
    ok(
        &mut hub,
        "clanker/hub.cloud",
        join("session_01H5WNSAQCy19m72DDsXCdJw"),
    );

    send(&mut hub, "chat-2", "m1", "fix it", Some("claude"));
    let chat = chat_where(&mut hub, "chat-2", "the hand-over", |c| {
        c["cloud"]["waiting"] == true
    });
    let reply = chat["messages"][1]["text"].as_str().unwrap();
    assert!(
        reply.contains("https://claude.ai/code/session_01H5"),
        "{reply}"
    );
    assert_eq!(
        world.read("claude.log").trim(),
        "-p --cloud session_01H5WNSAQCy19m72DDsXCdJw --output-format json"
    );
    let input = world.read("claude-input.log");
    assert!(
        input.starts_with("fix it") && input.contains(&branch("claude", "chat-2")),
        "{input}"
    );

    world.push(
        &branch("claude", "chat-2"),
        "fixed.txt",
        "Fixed it.\n\nThe button works.\n\nClaude-Session: https://claude.ai/code/x",
    );
    let chat = chat_where(&mut hub, "chat-2", "the answer", |c| {
        c["messages"].as_array().unwrap().len() == 3
    });
    assert_eq!(
        chat["messages"][2]["text"],
        "Fixed it.\n\nThe button works."
    );
    assert!(chat["cloud"]["waiting"].is_null(), "{chat}");
    let result = ok(&mut local, "clanker/nodes.fetchCode", world.code("chat-2"));
    assert_eq!(paths(&result), ["fixed.txt"]);

    // Claude goes on by itself: the next push is another answer, and only its own changes are new.
    world.push(&branch("claude", "chat-2"), "more.txt", "One more thing");
    chat_where(&mut hub, "chat-2", "a later answer", |c| {
        c["messages"].as_array().unwrap().len() == 4
    });
    let result = ok(&mut local, "clanker/nodes.fetchCode", world.code("chat-2"));
    assert_eq!(paths(&result), ["fixed.txt", "more.txt"]);

    // Something is in the way over there. The answer shows at once, its changes follow, also after a restart.
    let there = PathBuf::from(
        ok(&mut hub, "clanker/hub.chat", json!({ "chatId": "chat-2" }))["place"]["dir"]
            .as_str()
            .unwrap(),
    );
    std::fs::write(there.join("local.env"), "KEY=1\n").unwrap();
    world.push(&branch("claude", "chat-2"), "local.env", "With settings");
    chat_where(&mut hub, "chat-2", "the answer without changes", |c| {
        c["messages"].as_array().unwrap().len() == 5 && c["cloud"]["unmerged"] == true
    });
    assert_eq!(
        std::fs::read_to_string(there.join("local.env")).unwrap(),
        "KEY=1\n"
    );
    world.hub_stop();
    std::fs::remove_file(there.join("local.env")).unwrap();
    let (mut local, mut hub) = world.clients();
    chat_where(&mut hub, "chat-2", "the changes", |c| {
        c["cloud"]["unmerged"].is_null()
    });
    assert_eq!(
        std::fs::read_to_string(there.join("local.env")).unwrap(),
        "from the cloud\n"
    );
    ok(&mut local, "clanker/nodes.fetchCode", world.code("chat-2"));

    world.touch("archived");
    send(&mut hub, "chat-2", "m2", "again", None);
    let chat = chat_where(&mut hub, "chat-2", "the refusal", |c| {
        c["messages"].as_array().unwrap().len() == 7
    });
    let error = chat["messages"][6]["error"].as_str().unwrap();
    assert!(error.contains("Session not found"), "{error}");
    let other = json!({ "chatId": "chat-2", "id": "m3", "text": "x", "agent": "grok" });
    let refused = call(&mut hub, "clanker/hub.send", other);
    assert_eq!(refused["error"]["code"], "CLOUD", "{refused}");
}

/// One chat, and each message goes to the cloud of its model.
#[test]
fn a_chat_moves_between_the_clouds_message_by_message() {
    let world = World::new();
    let (mut local, mut hub) = world.clients();
    ok(&mut local, "clanker/nodes.sendCode", world.code("mix"));
    ok(
        &mut hub,
        "clanker/hub.open",
        json!({ "chatId": "mix", "messages": [] }),
    );
    let join =
        json!({ "chatId": "mix", "action": "join", "session": "session_01H5WNSAQCy19m72DDsXCdJw" });
    ok(&mut hub, "clanker/hub.cloud", join);
    allow_public(&mut hub, "mix");
    send(&mut hub, "mix", "m1", "draw a pelican", Some("claude"));
    chat_where(&mut hub, "mix", "Claude has it", |c| {
        c["cloud"]["waiting"] == true
    });

    // Codex gets the next one while Claude is still at work, and knows what was said.
    send(&mut hub, "mix", "m2", "count the files", Some("codex"));
    let chat = chat_where(&mut hub, "mix", "Codex answers", |c| {
        c["messages"].as_array().unwrap().len() == 4
    });
    assert_eq!(chat["cloud"]["provider"], "codex");
    assert_eq!(chat["clouds"][0]["provider"], "claude");
    assert_eq!(chat["clouds"][0]["waiting"], true);
    let input = world.read("codex-input.log");
    assert!(
        input.contains("draw a pelican") && input.contains("count the files"),
        "{input}"
    );
    assert!(!input.contains("on the branch"), "{input}");

    // Claude's answer still finds its way.
    world.push(&branch("claude", "mix"), "pelican.txt", "Here it is.");
    let chat = chat_where(&mut hub, "mix", "Claude answers", |c| {
        c["messages"].as_array().unwrap().len() == 5
    });
    assert_eq!(chat["messages"][4]["text"], "Here it is.");
    assert_eq!(chat["messages"][4]["agent"], "claude");
    assert_eq!(chat["cloud"]["provider"], "codex", "{chat}");

    // Gemini waits for a terminal. Only one editor gets the message.
    send(&mut hub, "mix", "m3", "make it blue", Some("gemini"));
    let chat = chat_where(&mut hub, "mix", "Gemini's message is ready", |c| {
        c["cloud"]["start"].is_string()
    });
    assert!(chat["cloud"]["waiting"].is_null(), "{chat}");
    let claim = json!({ "chatId": "mix", "action": "claim", "provider": "gemini" });
    let got = ok(&mut hub, "clanker/hub.cloud", claim.clone());
    let prompt = got["prompt"].as_str().unwrap();
    for part in [
        "draw a pelican",
        "Here it is.",
        "make it blue",
        "https://github.com/me/project",
        &branch("claude", "mix"),
        &branch("gemini", "mix"),
    ] {
        assert!(prompt.contains(part), "{part}: {prompt}");
    }
    assert!(ok(&mut hub, "clanker/hub.cloud", claim.clone())["prompt"].is_null());
    let mut release = json!({ "chatId": "mix", "action": "release", "provider": "gemini", "claim": 1, "note": "Too late." });
    ok(&mut hub, "clanker/hub.cloud", release.clone());
    let still = ok(&mut hub, "clanker/hub.cloud", claim.clone());
    assert!(still["prompt"].is_null(), "only who has it gives it back");
    release["claim"] = got["claim"].clone();
    release["note"] = json!("No terminal.");
    ok(&mut hub, "clanker/hub.cloud", release);
    let again = ok(&mut hub, "clanker/hub.cloud", claim);
    assert_eq!(again["prompt"], prompt);
    // The message leaves the hub only when the terminal has it: an editor can close in between.
    let there = ok(&mut hub, "clanker/hub.chat", json!({ "chatId": "mix" }));
    assert_eq!(there["chat"]["cloud"]["start"], prompt);
    let handed = json!({ "chatId": "mix", "action": "handed", "provider": "gemini", "claim": again["claim"] });
    ok(&mut hub, "clanker/hub.cloud", handed);
    world.push(&branch("gemini", "mix"), "blue.txt", "It is blue now.");
    let chat = chat_where(&mut hub, "mix", "Gemini answers", |c| {
        c["messages"].as_array().unwrap().len() == 8
    });
    assert_eq!(chat["messages"][7]["agent"], "gemini");
    assert!(chat["cloud"]["waiting"].is_null(), "{chat}");
    let result = ok(&mut local, "clanker/nodes.fetchCode", world.code("mix"));
    assert_eq!(paths(&result), ["blue.txt", "pelican.txt"]);

    // Claude goes on in its session and hears what it missed, including where the newest work is.
    send(&mut hub, "mix", "m4", "and now green", Some("claude"));
    chat_where(&mut hub, "mix", "Claude has it again", |c| {
        c["cloud"]["provider"] == "claude" && c["cloud"]["waiting"] == true
    });
    let input = world.read("claude-input.log");
    let last = input.split("Since your last answer").nth(1).unwrap();
    for part in [
        "count the files",
        "It is blue now.",
        &branch("gemini", "mix"),
    ] {
        assert!(last.contains(part), "{part}: {last}");
    }
    assert!(!last.contains("draw a pelican"), "{last}");
}

#[test]
fn a_second_message_for_gemini_waits_until_a_terminal_has_the_first() {
    let world = World::new();
    let (mut local, mut hub) = world.clients();
    ok(&mut local, "clanker/nodes.sendCode", world.code("g"));
    let open = json!({ "chatId": "g", "messages": [] });
    ok(&mut hub, "clanker/hub.open", open);
    allow_public(&mut hub, "g");
    send(&mut hub, "g", "m1", "the first wish", Some("gemini"));
    chat_where(&mut hub, "g", "the first message is ready", |c| {
        c["cloud"]["start"].is_string()
    });
    let second = send(&mut hub, "g", "m2", "the second wish", Some("gemini"));
    assert_eq!(second["result"]["state"], "queued", "{second}");
    let cloud = |hub: &mut Client, action: &str, claim: Value| {
        let ask = json!({ "chatId": "g", "action": action, "provider": "gemini", "claim": claim });
        ok(hub, "clanker/hub.cloud", ask)
    };
    let got = cloud(&mut hub, "claim", Value::Null);
    assert!(got["prompt"].as_str().unwrap().contains("the first wish"));
    // Word from an editor that had it long ago changes nothing.
    cloud(&mut hub, "handed", json!(1));
    let there = ok(&mut hub, "clanker/hub.chat", json!({ "chatId": "g" }));
    assert!(there["chat"]["cloud"]["start"].is_string(), "{there}");
    cloud(&mut hub, "handed", got["claim"].clone());
    chat_where(&mut hub, "g", "the second message is ready", |c| {
        c["queue"].as_array().is_none_or(Vec::is_empty)
            && c["cloud"]["start"]
                .as_str()
                .is_some_and(|s| s.contains("the second wish"))
    });
}

/// The lid closes while Codex answers: its work goes on, so the answer is fetched and nothing is asked twice.
#[test]
fn an_answer_that_a_lost_connection_swallowed_still_arrives() {
    let world = World::new();
    let (mut local, mut hub) = world.clients();
    ok(&mut local, "clanker/nodes.sendCode", world.code("lid"));
    send(&mut hub, "lid", "m1", "lose me", Some("codex"));
    let queued = json!({ "chatId": "lid", "id": "m2", "text": "after that", "queue": true });
    ok(&mut hub, "clanker/hub.send", queued);
    let chat = chat_where(&mut hub, "lid", "both answers", |c| {
        c["messages"].as_array().unwrap().len() == 5
    });
    let texts: Vec<&str> = chat["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["text"].as_str().unwrap())
        .collect();
    assert_eq!(
        texts,
        [
            "lose me",
            "",
            "The swallowed answer.",
            "after that",
            "Did it in the cloud."
        ],
        "the queue waits for the answer"
    );
    assert!(chat["messages"][1]["failed"].is_null(), "{chat}");
    assert!(chat["cloud"]["waiting"].is_null() && chat["queuePaused"].is_null());
    assert_eq!(world.read("codex-input.log").matches("lose me").count(), 1);
}

/// Without a network it goes on trying. When Codex itself refuses, it stops, and a person can ask again.
#[test]
fn asking_for_a_lost_answer_ends_only_when_codex_refuses() {
    let world = World::new();
    let (mut local, mut hub) = world.clients();
    ok(&mut local, "clanker/nodes.sendCode", world.code("far"));
    world.touch("offline");
    send(&mut hub, "far", "m1", "lose me", Some("codex"));
    let asked = || world.read("asked").lines().count();
    assert!(wait_until(Duration::from_secs(20), || asked() > 10));
    world.touch("broken");
    std::fs::remove_file(world.dir.join("offline")).unwrap();
    let chat = chat_where(&mut hub, "far", "the reason", |c| {
        c["cloud"]["note"].is_string()
    });
    assert_eq!(chat["cloud"]["waiting"], true, "{chat}");
    let before = asked();
    std::thread::sleep(Duration::from_millis(600));
    assert_eq!(asked(), before, "nobody hammers Codex");
    std::fs::remove_file(world.dir.join("broken")).unwrap();
    let look = json!({ "chatId": "far", "action": "look", "provider": "codex" });
    ok(&mut hub, "clanker/hub.cloud", look);
    let chat = chat_where(&mut hub, "far", "the answer", |c| {
        c["messages"].as_array().unwrap().len() == 3
    });
    assert_eq!(chat["messages"][2]["text"], "The swallowed answer.");
}

#[test]
fn a_connection_that_went_silent_during_sleep_is_given_up() {
    let world = World::new();
    let (mut local, mut hub) = world.clients();
    ok(&mut local, "clanker/nodes.sendCode", world.code("nap"));
    send(&mut hub, "nap", "m1", "go silent", Some("codex"));
    assert!(wait_until(Duration::from_secs(15), || !world
        .read("silent")
        .is_empty()));
    let state = world.read(".clanker/hub/daemon.json");
    let pid = serde_json::from_str::<Value>(&state).unwrap()["pid"].to_string();
    let signal = |name: &str| {
        assert!(Command::new("kill")
            .args([name, &pid])
            .status()
            .unwrap()
            .success());
    };
    signal("-STOP");
    std::thread::sleep(Duration::from_millis(2500));
    signal("-CONT");
    let chat = chat_where(&mut hub, "nap", "the answer", |c| {
        c["messages"].as_array().unwrap().len() == 3
    });
    assert_eq!(chat["messages"][2]["text"], "The swallowed answer.");
    assert!(chat["messages"][1]["interrupted"].is_null(), "{chat}");
}

#[test]
fn copilot_takes_one_task_and_answers_with_a_pull_request() {
    let world = World::new();
    let (mut local, mut hub) = world.clients();
    ok(&mut local, "clanker/nodes.sendCode", world.code("c3"));
    allow_public(&mut hub, "c3");
    send(&mut hub, "c3", "m1", "fix it", Some("copilot"));
    let chat = chat_where(&mut hub, "c3", "the task", |c| {
        c["cloud"]["waiting"] == true
    });
    assert_eq!(world.read("gh-input.log"), "fix it");
    assert!(world
        .read("gh.log")
        .contains("agent-task create -F - --repo me/project --base main"));
    assert!(chat["cloud"]["url"].as_str().unwrap().contains("/pull/7/"));
    world.push("copilot/fix-it", "fixed.txt", "work");
    world.touch("pr-ready");
    let chat = chat_where(&mut hub, "c3", "the pull request", |c| {
        c["messages"].as_array().unwrap().len() == 3
    });
    let text = chat["messages"][2]["text"].as_str().unwrap();
    assert!(text.starts_with("**Fix it**\n\nI fixed it."), "{text}");
    let result = ok(&mut local, "clanker/nodes.fetchCode", world.code("c3"));
    assert_eq!(paths(&result), ["fixed.txt"]);
    let refused = send(&mut hub, "c3", "m2", "more", None);
    let error = refused["error"]["message"].as_str().unwrap();
    assert!(error.contains("pull/7"), "{error}");
    // A comment in the pull request leads to another commit. Nothing is told twice.
    world.push("copilot/fix-it", "more.txt", "Done as asked");
    let chat = chat_where(&mut hub, "c3", "more commits", |c| {
        c["messages"].as_array().unwrap().len() > 3
    });
    let messages = chat["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 4, "{chat}");
    assert_eq!(messages[3]["text"], "Done as asked");
}

#[test]
fn a_project_without_github_stays_out_of_the_clouds() {
    let world = World::new();
    git(
        &world.dir.join("project"),
        &["remote", "set-url", "origin", "https://example.com/me/x"],
    );
    let (mut local, mut hub) = world.clients();
    ok(&mut local, "clanker/nodes.sendCode", world.code("c4"));
    let refused = send(&mut hub, "c4", "m1", "go", Some("codex"));
    assert_eq!(refused["error"]["code"], "CLOUD", "{refused}");
    let loose = send(&mut hub, "c5", "m1", "go", Some("codex"));
    assert_eq!(loose["error"]["code"], "CLOUD", "{loose}");
    assert_eq!(world.read("codex.log"), "");
    let save = json!({ "id": "local", "label": "x", "host": "y" });
    assert_eq!(call(&mut local, "clanker/nodes.save", save)["ok"], false);
}
