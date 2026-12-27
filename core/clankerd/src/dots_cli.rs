//! `clankerd dots run`: the "CLI" behind the Dots provider in Clanker's model picker.
//!
//! A chat turn with "GPT 6.3 Astra via <Dot>" runs this command with the prompt on stdin. It leaves a
//! `task` (or, for a follow-up in the same chat, a `steer`) in the agent's thread file, which the bridge
//! hands to the Dot through `clanker_check_messages`, then follows the thread and prints JSON lines the
//! provider turns into chat events. The bridge owns landing and optional application even if the
//! chat stops following or the editor reloads.

use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use clanker_core::projects::load_projects;
use serde_json::{json, Value};

use crate::agent_bridge::{append_event_sized, new_id, now_ms, read_bridge, read_events};
use crate::agent_bridge_work::{find_task, is_valid_task_id};

const TASK_LINE_MAX: usize = 96 * 1024;
const MAX_PROMPT_BYTES: usize = 80 * 1024;
const POLL: Duration = Duration::from_millis(1000);
const NULL_DEVICE: &str = if cfg!(windows) { "NUL" } else { "/dev/null" };

pub const USAGE: &str = "clankerd dots run --session-dir <dir> --contact <contactId> [--project <id>] [--chat <id>] [--task <taskId>] [--cwd <dir>] [--name <label>] [--auto-apply] [--intent review|edit] [--attachment <file> ...]  (prompt on stdin)";

struct Args {
    session_dir: PathBuf,
    contact: String,
    project: Option<String>,
    chat: Option<String>,
    task: Option<String>,
    cwd: PathBuf,
    name: String,
    auto_apply: bool,
    intent: &'static str,
    attachments: Vec<String>,
}

fn parse(args: &[String]) -> Result<Args, String> {
    if args.first().map(String::as_str) != Some("run") {
        return Err(USAGE.into());
    }
    let mut out = Args {
        session_dir: PathBuf::new(),
        contact: String::new(),
        project: None,
        chat: std::env::var("CLANKER_CHAT_ID")
            .ok()
            .filter(|s| !s.is_empty()),
        task: None,
        cwd: std::env::current_dir().unwrap_or_default(),
        name: "your Dot".into(),
        auto_apply: false,
        intent: "edit",
        attachments: Vec::new(),
    };
    let mut it = args[1..].iter();
    while let Some(flag) = it.next() {
        let mut value = || {
            it.next()
                .cloned()
                .ok_or_else(|| format!("{flag} needs a value"))
        };
        match flag.as_str() {
            "--session-dir" => out.session_dir = PathBuf::from(value()?),
            "--contact" => out.contact = value()?,
            "--project" => out.project = Some(value()?),
            "--chat" => out.chat = Some(value()?),
            "--task" => out.task = Some(value()?).filter(|t| !t.is_empty()),
            "--cwd" => out.cwd = PathBuf::from(value()?),
            "--auto-apply" => out.auto_apply = true,
            "--intent" => out.intent = crate::dots_batch::task_intent(Some(&value()?))?,
            "--attachment" => out.attachments.push(value()?),
            "--name" => out.name = value()?,
            other => return Err(format!("unknown flag {other}\n{USAGE}")),
        }
    }
    if !out.session_dir.is_absolute() || out.contact.is_empty() {
        return Err(USAGE.into());
    }
    Ok(out)
}

fn emit(event: &Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{event}");
    let _ = out.flush();
}

fn say(text: &str) {
    emit(&json!({ "type": "text", "text": text }));
}

fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(root)
        .args([
            "-c",
            &format!("core.hooksPath={NULL_DEVICE}"),
            "-c",
            "advice.detachedHead=false",
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .output()
        .map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr)
            .trim()
            .chars()
            .take(600)
            .collect())
    }
}

/// A project opened through a link is the same folder, and the system names a working folder without the links.
fn normalized(p: &Path) -> String {
    let p = p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    p.to_string_lossy()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}

/// (projectId, root) for the chat: `--project`, else the registered project containing `cwd`.
fn resolve_project(
    session: &Path,
    wanted: Option<&str>,
    cwd: &Path,
) -> Result<(String, PathBuf), String> {
    let list = load_projects(&session.join("projects.json"))
        .map_err(|_| "Clanker's project list could not be read.".to_owned())?;
    let cwd_n = normalized(cwd);
    let mut best: Option<(String, PathBuf, usize)> = None;
    for p in &list.projects {
        let (Some(id), Some(root)) = (
            p.get("id").and_then(Value::as_str),
            p.get("root").and_then(Value::as_str),
        ) else {
            continue;
        };
        if wanted.is_some_and(|w| w == id) {
            return Ok((id.to_owned(), PathBuf::from(root)));
        }
        let root_n = normalized(Path::new(root));
        if wanted.is_none()
            && (cwd_n == root_n || cwd_n.starts_with(&format!("{root_n}/")))
            && best.as_ref().is_none_or(|b| root_n.len() > b.2)
        {
            best = Some((id.to_owned(), PathBuf::from(root), root_n.len()));
        }
    }
    best.map(|(id, root, _)| (id, root)).ok_or_else(|| {
        "This chat's folder is not a Clanker project. Open the chat in a project first.".into()
    })
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

/// Creates the task (or steers an existing one) and returns (taskId, the event id to watch for).
fn submit(
    a: &Args,
    people: &Path,
    project: &str,
    root: &Path,
    prompt: &str,
) -> Result<(String, String), String> {
    let events = read_events(people, &a.contact);
    let finished = |task_id: &str| {
        events.iter().any(|e| {
            str_of(e, "type") == Some("task-update")
                && str_of(e, "taskId") == Some(task_id)
                && matches!(str_of(e, "status"), Some("done" | "failed" | "cancelled"))
        })
    };
    // A terminal task or a change of intent gets a fresh task and a same-project checkpoint.
    let follows = a.task.as_deref().filter(|t| {
        is_valid_task_id(t)
            && find_task(&events, t).is_some_and(|event| {
                event["projectId"] == project
                    && (finished(t) || str_of(event, "intent").unwrap_or("edit") != a.intent)
            })
    });
    if let Some(task_id) = a
        .task
        .as_deref()
        .filter(|t| follows.is_none() && is_valid_task_id(t))
    {
        if find_task(&events, task_id).is_some_and(|t| t["projectId"] == project) {
            let attachments = a
                .attachments
                .iter()
                .map(|path| {
                    crate::dots_batch::stage_local_attachment(
                        &a.session_dir,
                        people,
                        &a.contact,
                        path,
                        root,
                    )
                    .ok_or("Could not send follow-up attachment.")
                })
                .collect::<Result<Vec<_>, _>>()?;
            let id = new_id();
            append_event_sized(
                people,
                &a.contact,
                &json!({ "id": id, "ts": now_ms(), "type": "steer", "attachments": attachments, "taskId": task_id, "text": prompt, "via": "local" }),
                TASK_LINE_MAX,
            )?;
            emit(&json!({ "type": "session", "sessionId": task_id }));
            emit(
                &json!({ "type": "status", "text": format!("Follow-up sent to {} for task {}.", a.name, &task_id[..8]) }),
            );
            return Ok((task_id.to_owned(), id));
        }
    }
    let (task_id, event_id) = if git(root, &["rev-parse", "HEAD"]).is_ok() {
        let batch = crate::dots_batch::dispatch_batch(&json!({
            "sessionDir": a.session_dir, "contactId": a.contact, "projectId": project,
            "chatId": a.chat, "followsTaskId": follows, "dotName": a.name,
            "autoApply": a.auto_apply,
            "items": [{ "prompt": prompt, "attachmentPaths": a.attachments, "intent": a.intent }]
        }))?;
        let task = &batch["tasks"][0];
        let id = str_of(task, "taskId").ok_or("No task id returned.")?;
        emit(&json!({ "type": "session", "sessionId": id }));
        emit(
            &json!({ "type": "status", "text": format!("Queued for {} · {} · {} local files · {} excluded.", a.name, str_of(&batch, "syncMode").unwrap_or(""), batch["changedFiles"], batch["excludedCount"]) }),
        );
        (
            id.to_owned(),
            str_of(task, "eventId")
                .ok_or("Missing task event.")?
                .to_owned(),
        )
    } else {
        let task_id = new_id();
        let event_id = new_id();
        let attachments = a
            .attachments
            .iter()
            .map(|path| {
                crate::dots_batch::stage_local_attachment(
                    &a.session_dir,
                    people,
                    &a.contact,
                    path,
                    root,
                )
                .ok_or("Could not send attachment.")
            })
            .collect::<Result<Vec<_>, _>>()?;
        let mut event = json!({
            "id": event_id, "ts": now_ms(), "type": "task", "taskId": task_id, "projectId": project,
            "prompt": prompt, "via": "local", "chatId": a.chat, "followsTaskId": follows,
            "attachments": attachments, "intent": a.intent,
            "repo": {"syncMode": "mcp-only", "returnMode": "text",
                "instructions": "No Git snapshot is available. Label any project reads live; report a text result."}
        });
        if let Some(previous) =
            follows.and_then(|id| crate::agent_bridge_work::predecessor(&events, project, id))
        {
            event["predecessor"] = previous;
        }
        append_event_sized(people, &a.contact, &event, TASK_LINE_MAX)?;
        emit(&json!({ "type": "session", "sessionId": task_id }));
        (task_id, event_id)
    };
    Ok((task_id, event_id))
}

fn await_landing(people: &Path, contact: &str, task_id: &str) -> Result<Value, String> {
    let start = std::time::Instant::now();
    loop {
        for event in read_events(people, contact)
            .into_iter()
            .rev()
            .filter(|e| e["taskId"] == task_id)
        {
            match str_of(&event, "type") {
                Some("task-landed") => return Ok(event),
                Some("task-land-failed") => {
                    return Err(str_of(&event, "error")
                        .unwrap_or("Landing failed")
                        .to_owned())
                }
                _ => {}
            }
        }
        if crate::signals::requested() || start.elapsed() >= Duration::from_secs(120) {
            return Err("No landing receipt yet. Check People for the result.".into());
        }
        std::thread::sleep(POLL);
    }
}

pub fn run(args: &[String]) -> i32 {
    if args == ["github-send"] || args == ["github-status"] {
        return match crate::dots_github::host_send::run(args[0] == "github-status") {
            Ok(v) => {
                emit(&v);
                0
            }
            Err(e) => {
                eprintln!("{e}");
                1
            }
        };
    }
    let a = match parse(args) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("{e}");
            return 2;
        }
    };
    crate::signals::install();
    let people = a.session_dir.join("people");
    let agents = read_bridge(&people.join("bridge.json"));
    let Some(agent) = agents.iter().find(|x| x.contact_id == a.contact) else {
        emit(
            &json!({ "type": "error", "message": format!("{} is not connected. Connect it in Clanker → People.", a.name) }),
        );
        return 1;
    };
    let (project, root) = match resolve_project(&a.session_dir, a.project.as_deref(), &a.cwd) {
        Ok(p) => p,
        Err(e) => {
            emit(&json!({ "type": "error", "message": e }));
            return 1;
        }
    };
    if !agent.projects.contains(&project) {
        emit(
            &json!({ "type": "error", "message": format!("{} may not see this project yet. Allow it in Clanker → People → {}.", a.name, a.name) }),
        );
        return 1;
    }
    if let Err(message) = crate::dots_batch::authorize_project(&a.session_dir, &a.contact, &project)
    {
        emit(&json!({ "type": "error", "message": message }));
        return 1;
    }
    let mut prompt = String::new();
    let _ = std::io::stdin()
        .take(MAX_PROMPT_BYTES as u64 + 1)
        .read_to_string(&mut prompt);
    let prompt = prompt.trim();
    if prompt.is_empty() || prompt.len() > MAX_PROMPT_BYTES {
        emit(&json!({ "type": "error", "message": "The prompt is empty or longer than 80 KB." }));
        return 1;
    }
    let started = now_ms();
    let (task_id, watch_id) = match submit(&a, &people, &project, &root, prompt) {
        Ok(v) => v,
        Err(e) => {
            emit(&json!({ "type": "error", "message": e }));
            return 1;
        }
    };
    let mut seen: HashSet<String> = HashSet::new();
    let mut has_patch = false;
    let mut last_text = String::new();
    loop {
        if crate::signals::requested() {
            emit(
                &json!({ "type": "status", "text": format!("Stopped following. {} keeps the task; send a message in this chat to continue it.", a.name) }),
            );
            return 0;
        }
        let events = read_events(&people, &a.contact);
        let Some(_) = find_task(&events, &task_id) else {
            emit(
                &json!({ "type": "error", "message": "The task disappeared from the thread file." }),
            );
            return 1;
        };
        for e in &events {
            let Some(id) = str_of(e, "id") else { continue };
            if seen.contains(id) {
                continue;
            }
            let fresh = e.get("ts").and_then(Value::as_i64).unwrap_or(0) >= started;
            let kind = str_of(e, "type").unwrap_or("");
            if kind == "task-patch" && str_of(e, "taskId") == Some(task_id.as_str()) {
                has_patch = true;
            }
            if !fresh {
                seen.insert(id.to_owned());
                continue;
            }
            seen.insert(id.to_owned());
            match kind {
                "delivered" if str_of(e, "ref") == Some(watch_id.as_str()) => {
                    emit(
                        &json!({ "type": "status", "text": format!("{} picked it up; waiting for its acknowledgement.", a.name) }),
                    );
                }
                "ack" if str_of(e, "ref") == Some(watch_id.as_str()) => {
                    emit(&json!({ "type": "status", "text": format!("{} acknowledged.", a.name) }));
                }
                "reaction"
                    if str_of(e, "by") == Some("agent")
                        && str_of(e, "action") != Some("remove")
                        && (str_of(e, "ref") == Some(watch_id.as_str())
                            || str_of(e, "ref") == Some(task_id.as_str())) =>
                {
                    if let Some(emoji) = str_of(e, "emoji") {
                        emit(&json!({ "type": "reaction", "emoji": emoji }));
                    }
                }
                "task-patch" if str_of(e, "taskId") == Some(task_id.as_str()) => {
                    emit(
                        &json!({ "type": "status", "text": format!("Patch received ({} bytes).", e.get("bytes").and_then(Value::as_u64).unwrap_or(0)) }),
                    );
                }
                "task-update" if str_of(e, "taskId") == Some(task_id.as_str()) => {
                    let status = str_of(e, "status").unwrap_or("working");
                    let result = &e["result"];
                    let text = str_of(e, "text").map(str::trim).unwrap_or("");
                    let headline = if matches!(status, "done" | "failed" | "cancelled" | "blocked")
                    {
                        str_of(result, "summary")
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .unwrap_or(text)
                    } else {
                        text
                    };
                    if !headline.is_empty() && headline != last_text {
                        say(&format!("{headline}\n\n"));
                        last_text = headline.to_owned();
                    }
                    if !text.is_empty() && text != headline {
                        say(&format!("{text}\n\n"));
                    }
                    match status {
                        "done" => {
                            let has_code = str_of(result, "commitSha").is_some() || has_patch;
                            let mut lines: Vec<String> = Vec::new();
                            if let Some(paths) =
                                result.get("changedPaths").and_then(Value::as_array)
                            {
                                lines.push(format!("Changed files: {}", paths.len()));
                            }
                            if let Some(tests) = str_of(result, "tests")
                                .filter(|s| s.trim() != headline && s.trim() != text)
                            {
                                lines.push(format!("Checks reported by {}: {tests}", a.name));
                            }
                            if let Some(blockers) = str_of(result, "blockers").filter(|s| {
                                s.trim() != headline
                                    && s.trim() != text
                                    && Some(s.trim()) != str_of(result, "tests").map(str::trim)
                            }) {
                                lines.push(format!("Blockers: {blockers}"));
                            }
                            if has_code {
                                match await_landing(&people, &a.contact, &task_id) {
                                    Ok(mut receipt) => {
                                        receipt["type"] = json!("result");
                                        receipt["contactId"] = json!(a.contact);
                                        emit(&receipt);
                                    }
                                    Err(err) => {
                                        emit(&json!({"type": "error", "message": err}));
                                        return 1;
                                    }
                                }
                            }
                            if !lines.is_empty() {
                                say(&lines.join("\n\n"));
                            }
                            emit(&json!({ "type": "done", "status": "done", "taskId": task_id }));
                            return 0;
                        }
                        "failed" | "cancelled" | "blocked" => {
                            if let Some(tests) = str_of(result, "tests")
                                .filter(|s| s.trim() != headline && s.trim() != text)
                            {
                                say(&format!("Checks reported by {}: {tests}\n\n", a.name));
                            }
                            if let Some(b) = str_of(result, "blockers").filter(|s| {
                                s.trim() != headline
                                    && s.trim() != text
                                    && Some(s.trim()) != str_of(result, "tests").map(str::trim)
                            }) {
                                say(&format!("Blockers: {b}\n\n"));
                            }
                            if status == "blocked" {
                                say(&format!("{} needs your input. Reply in this chat; it goes to the same task.", a.name));
                            }
                            emit(&json!({ "type": "done", "status": status, "taskId": task_id }));
                            return i32::from(status == "failed");
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
        }
        std::thread::sleep(POLL);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_project_opened_through_a_link_is_found_from_its_real_folder() {
        let dir = std::env::temp_dir().join(format!("clanker-dots-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("real/src")).unwrap();
        std::os::unix::fs::symlink(dir.join("real"), dir.join("link")).unwrap();
        let list = json!([{ "id": "p", "name": "P", "root": dir.join("link") }]);
        std::fs::write(dir.join("projects.json"), list.to_string()).unwrap();
        let found = resolve_project(&dir, None, &dir.join("real/src")).unwrap();
        assert_eq!(found, ("p".to_owned(), dir.join("link")));
        assert!(resolve_project(&dir, None, &dir).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
