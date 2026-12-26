//! One hub with many chats and many agents at once, all of them stand-ins. Prints what it measured:
//! `cargo test -p clankerd --test hub_load -- --nocapture`. `HUB_LOAD_TURNS`, `HUB_LOAD_CHATS` and
//! `HUB_LOAD_HISTORY_KB` change the size. `/tmp` is often memory: set `TMPDIR` to a folder on a disk to measure that.
#![cfg(target_os = "linux")]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use common::{auth_frame, wait_until, Client};
use serde_json::{json, Value};

/// Streams for about six seconds, a piece every 30 ms, as a real agent does.
const FAKE_CLAUDE: &str = r#"#!/bin/sh
case "$1" in
  --version) echo "2.1.0 (Claude Code)"; exit 0 ;;
  auth) echo '{"loggedIn": true}'; exit 0 ;;
esac
input=$(head -n 1)
echo '{"type":"system","subtype":"init","session_id":"session-1","model":"sonnet"}'
i=0
case "$input" in *short*) i=199 ;; esac
while [ $i -lt 200 ]; do
  echo '{"type":"assistant","message":{"content":[{"type":"text","text":"one more piece of the answer, some words long. "}]}}'
  i=$((i+1)); sleep 0.03
done
echo '{"type":"result","subtype":"success","is_error":false,"session_id":"session-1","result":"x"}'
"#;

struct Hub {
    home: PathBuf,
    child: Child,
}

impl Drop for Hub {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.home);
    }
}

impl Hub {
    fn link(&self) -> Client {
        let file = self.home.join(".clanker/hub/daemon.json");
        let mut state = Value::Null;
        assert!(wait_until(Duration::from_secs(20), || {
            state = std::fs::read(&file)
                .ok()
                .and_then(|raw| serde_json::from_slice(&raw).ok())
                .unwrap_or_default();
            state["pid"] == self.child.id()
        }));
        let mut client = Client::connect(state["endpoint"].as_str().unwrap());
        assert_eq!(
            client.request(&auth_frame("a", state["token"].as_str().unwrap()))["ok"],
            true
        );
        client
    }

    fn proc(&self, key: &str) -> u64 {
        std::fs::read_to_string(format!("/proc/{}/status", self.child.id()))
            .unwrap()
            .lines()
            .find_map(|l| l.strip_prefix(key)?.split_whitespace().next()?.parse().ok())
            .unwrap()
    }
}

fn number(name: &str, usual: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(usual)
}

fn ask(client: &mut Client, method: &str, params: Value) -> (Value, Duration) {
    let from = Instant::now();
    let answer = client.request(
        &json!({ "v": 1, "kind": "req", "id": method, "method": method, "params": params }),
    );
    let took = from.elapsed();
    assert_eq!(answer["ok"], true, "{method}: {answer}");
    (answer["result"].clone(), took)
}

fn ms(mut all: Vec<Duration>) -> Value {
    all.sort();
    let at = |part: usize| all[(all.len() * part / 100).min(all.len() - 1)].as_secs_f64() * 1000.0;
    json!({ "median": at(50), "p95": at(95), "p99": at(99), "worst": at(100) })
}

#[test]
fn a_hub_stays_quick_with_many_chats_and_agents() {
    let turns = number("HUB_LOAD_TURNS", 12);
    let stored = number("HUB_LOAD_CHATS", 300);
    let history = number("HUB_LOAD_HISTORY_KB", 1024);
    let home = common::temp_dir("clanker-load");
    let claude = home.join(".local/bin/claude");
    std::fs::create_dir_all(claude.parent().unwrap()).unwrap();
    std::fs::write(&claude, FAKE_CLAUDE).unwrap();
    std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
    let chats = home.join(".clanker/hub/chats");
    std::fs::create_dir_all(&chats).unwrap();
    let words = "words of an earlier answer ".repeat(150);
    let messages = |kb: usize| -> Vec<Value> {
        (0..kb / 4)
            .map(|i| json!({ "id": format!("m{i}"), "role": if i % 2 == 0 { "user" } else { "assistant" }, "text": words }))
            .collect()
    };
    for i in 0..stored {
        let id = format!("stored-{i}");
        let doc = json!({ "id": id, "title": format!("Chat {i}"), "rev": 1, "updatedAt": "2026-12-26T10:00:00.000Z", "messages": messages(40) });
        std::fs::write(chats.join(format!("{id}.json")), doc.to_string()).unwrap();
    }
    for i in 0..turns {
        let id = format!("busy-{i}");
        let doc = json!({ "id": id, "title": format!("Busy {i}"), "rev": 1, "updatedAt": "2026-12-26T11:00:00.000Z", "messages": messages(history) });
        std::fs::write(chats.join(format!("{id}.json")), doc.to_string()).unwrap();
    }
    std::fs::write(
        home.join("rules.json"),
        json!({ "maxRunning": turns + 1, "maxDiskMb": 1_000_000 }).to_string(),
    )
    .unwrap();
    let large = json!({ "id": "large", "title": "Large", "rev": 1, "updatedAt": "2026-12-26T09:00:00.000Z", "messages": messages(history) });
    std::fs::write(chats.join("large.json"), large.to_string()).unwrap();
    let hub = Hub {
        child: Command::new(env!("CARGO_BIN_EXE_clankerd"))
            .arg("hub")
            .env_clear()
            .env("HOME", &home)
            .env("PATH", "/usr/bin:/bin")
            .env("CLANKER_HUB_RULES", home.join("rules.json"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
        home: home.clone(),
    };
    let mut client = hub.link();
    let idle = hub.proc("VmRSS:");
    let (_, first_list) = ask(&mut client, "clanker/hub.chats", json!({}));

    let send = |client: &mut Client, chat: &str, text: &str| {
        let id = format!("{chat}-{}", text.replace(' ', "-"));
        ask(
            client,
            "clanker/hub.send",
            json!({ "chatId": chat, "id": id, "text": text, "agent": "claude" }),
        )
    };
    let begun = Instant::now();
    let mut starts = Vec::new();
    for i in 0..turns {
        starts.push(send(&mut client, &format!("busy-{i}"), "go on").1);
    }
    // Three more clients change a large chat, all at the same time as the one below.
    let others: Vec<_> = (0..3)
        .map(|n| {
            let mut client = hub.link();
            std::thread::spawn(move || {
                let mut took = Vec::new();
                while begun.elapsed() < Duration::from_secs(5) {
                    let title =
                        json!({ "chatId": "large", "title": format!("Name {n} {}", took.len()) });
                    took.push(ask(&mut client, "clanker/hub.update", title).1);
                    std::thread::sleep(Duration::from_millis(40));
                }
                took
            })
        })
        .collect();
    let (mut lists, mut reads, mut sends) = (Vec::new(), Vec::new(), Vec::new());
    let mut memory = 0;
    let mut round = 0;
    while begun.elapsed() < Duration::from_secs(5) {
        lists.push(ask(&mut client, "clanker/hub.chats", json!({})).1);
        reads.push(
            ask(
                &mut client,
                "clanker/hub.chat",
                json!({ "chatId": format!("stored-{round}"), "last": 20 }),
            )
            .1,
        );
        sends.push(
            ask(
                &mut client,
                "clanker/hub.update",
                json!({ "chatId": "stored-0", "title": format!("Name {round}") }),
            )
            .1,
        );
        memory = memory.max(hub.proc("VmRSS:"));
        round = (round + 1) % stored;
        std::thread::sleep(Duration::from_millis(40));
    }
    let threads = hub.proc("Threads:");
    let large: Vec<Duration> = others
        .into_iter()
        .flat_map(|other| other.join().unwrap())
        .collect();
    for i in 0..turns {
        let id = format!("busy-{i}");
        let mut last = Value::Null;
        let done = wait_until(Duration::from_secs(25), || {
            let (got, _) = ask(
                &mut client,
                "clanker/hub.chat",
                json!({ "chatId": id, "last": 1 }),
            );
            last = got["chat"]["messages"][0].clone();
            last["inProgress"] != true && last["durationMs"].is_number()
        });
        assert!(done, "{id} did not end: {last}");
        let pieces = last["text"].as_str().unwrap().matches("one more piece");
        assert_eq!(pieces.count(), 200, "{id} lost a part of its reply");
    }
    let written = std::fs::read_to_string(format!("/proc/{}/io", hub.child.id()))
        .unwrap()
        .lines()
        .find_map(|l| l.strip_prefix("wchar: ")?.parse::<u64>().ok())
        .unwrap();
    println!(
        "{}",
        json!({
            "agentsAtOnce": turns, "storedChats": stored, "historyKb": history,
            "idleMemoryMb": idle / 1024, "busyMemoryMb": memory / 1024, "threads": threads,
            "writtenMb": written / 1024 / 1024,
            "firstListMs": first_list.as_secs_f64() * 1000.0,
            "startMs": ms(starts), "listMs": ms(lists), "readMs": ms(reads.clone()), "changeMs": ms(sends.clone()), "changeLargeMs": ms(large),
        })
    );
    // Wide limits: they are there for a hub that hangs, not for a slow computer.
    for all in [&mut reads, &mut sends] {
        all.sort();
        assert!(all[all.len() / 2] < Duration::from_millis(1500));
    }
}
