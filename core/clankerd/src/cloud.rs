//! Work in a provider's own cloud: Claude, Codex, Gemini and Copilot. One chat can use all of them; the model of a
//! message decides who gets it.
//!
//! Everything goes through the vendor's own command with the sign-in this computer already has. Clanker never
//! talks to their servers itself, and nothing here reads, stores or passes on a login.
//!
//! - Codex: `codex exec --cloud` streams a turn like a local one (see `CodexDriver::cloud`). The files stay in
//!   its cloud, so [`codex_patch`] asks the same thread for a patch, which `commit_from_patch` verifies.
//! - Claude: a session is started by the person in a terminal, because `claude --cloud` wants one and asks there
//!   before it uploads anything. Later messages go out with `claude -p --cloud <id>`. The answer comes as a
//!   commit on a branch of the project's own GitHub repository.
//! - Gemini: Antigravity's remote agents (`agy --remote-agent`) only take a message from a terminal, every time. The hub
//!   writes the message, an editor opens the terminal, and the answer comes on a branch like Claude's.
//! - Copilot: `gh agent-task create` takes one task and answers with a pull request.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use clanker_core::code_transfer as code;
use clanker_core::process::{current_cli_env, headless_env, locate, resolve_spawn_command};
use clanker_protocol::RpcError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::frames::ERR_INVALID_PARAMS;
use crate::hub::lock;

pub const ERR_CLOUD: &str = "CLOUD";
/// A Claude session has to be started in a terminal first.
pub const ERR_CLOUD_START: &str = "CLOUD_START";
/// Answers would be readable by everybody, and nobody has agreed to that yet.
pub const ERR_CLOUD_PUBLIC: &str = "CLOUD_PUBLIC";
const SAY_LIMIT: Duration = Duration::from_secs(120);
const PATCH_LIMIT: Duration = Duration::from_secs(420);
const MAX_OUTPUT: u64 = 16 * 1024 * 1024;
const MAX_ANSWER: usize = 40_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Cloud {
    Claude,
    Codex,
    Gemini,
    Copilot,
}

impl Cloud {
    pub fn of_agent(agent: &str) -> Option<Self> {
        [Self::Claude, Self::Codex, Self::Gemini, Self::Copilot]
            .into_iter()
            .find(|cloud| cloud.agent() == agent)
    }

    pub fn agent(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Gemini => "gemini",
            Self::Copilot => "copilot",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "Claude",
            Self::Codex => "Codex",
            Self::Gemini => "Gemini",
            Self::Copilot => "Copilot",
        }
    }

    fn program(self) -> Result<PathBuf, RpcError> {
        match self {
            Self::Copilot => locate::find_command("gh"),
            _ => locate::locate(self.agent()),
        }
        .ok_or_else(|| {
            fail(match self {
                Self::Copilot => {
                    "Copilot’s cloud needs the GitHub CLI (gh). Install it and sign in once."
                        .to_owned()
                }
                _ => format!("{} is not installed on this computer.", self.name()),
            })
        })
    }

    /// Whether the answer arrives later, through the repository on GitHub.
    pub fn answers_later(self) -> bool {
        self != Self::Codex
    }
}

/// What a chat remembers about its work in a cloud.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudTask {
    pub provider: Cloud,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// Where a person can look at it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// The branch on GitHub the result arrives on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// The commit the cloud started from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    /// The last state of the cloud that was taken in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seen: Option<String>,
    /// An answer is expected.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub waiting: bool,
    /// The answer is in the chat, but its changes could not be merged yet. Tried again until they are.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unmerged: bool,
    /// A message that an editor still has to hand over in a terminal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    /// When an editor took that message to hand it over. It has to say that it did; until then the message stays.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claimed: Option<u64>,
    /// How often getting an answer after a lost connection has failed.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub tries: u32,
    /// When the last message went out.
    #[serde(default)]
    pub since: u64,
    /// When its last answer came.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub answered: Option<u64>,
    /// `since` of the last message whose changes were fetched, for a cloud that keeps them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fetched: Option<u64>,
    /// What Clanker is doing with the cloud right now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub busy: Option<String>,
    /// Why the last look at it did not work, or what it found.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[allow(clippy::trivially_copy_pass_by_ref)] // serde's signature
fn is_zero(n: &u32) -> bool {
    *n == 0
}

impl CloudTask {
    pub fn new(provider: Cloud) -> Self {
        Self {
            provider,
            id: None,
            url: None,
            branch: None,
            base: None,
            seen: None,
            waiting: false,
            unmerged: false,
            start: None,
            claimed: None,
            tries: 0,
            since: 0,
            answered: None,
            fetched: None,
            busy: None,
            note: None,
        }
    }
}

pub fn fail(message: impl Into<String>) -> RpcError {
    RpcError::new(ERR_CLOUD, message)
}

pub fn bad(message: &str) -> RpcError {
    RpcError::new(ERR_INVALID_PARAMS, message)
}

struct Output {
    ok: bool,
    out: String,
    err: String,
}

impl Output {
    /// The last thing the tool said, for a person.
    fn reason(&self) -> String {
        [&self.err, &self.out]
            .iter()
            .flat_map(|text| text.lines().rev())
            .map(str::trim)
            .find(|line| !line.is_empty())
            .map_or_else(
                || "it stopped without a message.".to_owned(),
                |line| line.chars().take(400).collect(),
            )
    }
}

/// Runs a vendor's command with the same environment as a turn on this computer.
fn run(
    program: &Path,
    args: &[&str],
    cwd: &Path,
    input: &str,
    limit: Duration,
) -> Result<Output, RpcError> {
    let mut env = current_cli_env(&BTreeMap::new(), None);
    let extra = headless_env(&program.to_string_lossy(), &env);
    env.extend(extra);
    env.insert("GH_PROMPT_DISABLED".into(), "1".into());
    let args: Vec<String> = args.iter().map(|a| (*a).to_owned()).collect();
    let resolved = resolve_spawn_command(&program.to_string_lossy(), &args, &env);
    let program = resolved.command;
    let mut cmd = Command::new(&program);
    cmd.args(&resolved.args)
        .current_dir(cwd)
        .env_clear()
        .envs(&env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| fail(format!("{program} could not start: {e}")))?;
    if let Some(mut stdin) = child.stdin.take() {
        let input = input.to_owned();
        thread::spawn(move || {
            let _ = stdin.write_all(input.as_bytes());
        });
    }
    let read = |pipe: Option<Box<dyn Read + Send>>| {
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(pipe) = pipe {
                let _ = pipe.take(MAX_OUTPUT).read_to_end(&mut bytes);
            }
            let _ = tx.send(String::from_utf8_lossy(&bytes).into_owned());
        });
        rx
    };
    let out = read(child.stdout.take().map(|p| Box::new(p) as _));
    let err = read(child.stderr.take().map(|p| Box::new(p) as _));
    let deadline = Instant::now() + limit;
    let remaining = || deadline.saturating_duration_since(Instant::now());
    let Ok(out_text) = out.recv_timeout(remaining()) else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(fail("It took too long to answer. Try again."));
    };
    let Ok(err_text) = err.recv_timeout(remaining()) else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(fail("It took too long to answer. Try again."));
    };
    let mut pause = Duration::from_millis(1);
    let ok = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) if Instant::now() < deadline => {
                thread::sleep(pause);
                pause = (pause * 2).min(Duration::from_millis(20));
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(fail("It took too long to answer. Try again."));
            }
            Err(e) => return Err(fail(format!("{program} stopped unexpectedly: {e}"))),
        }
    };
    Ok(Output {
        ok,
        out: out_text,
        err: err_text,
    })
}

/// `owner/name` of the project, which every cloud needs: they all start from GitHub.
pub fn github_of(dir: &Path) -> Result<String, RpcError> {
    code::read_identity(dir)
        .origin
        .as_deref()
        .and_then(code::github_repo)
        .ok_or_else(|| {
            fail("The providers’ clouds start from GitHub, and this project has no GitHub address (git remote “origin”).")
        })
}

/// Only the id's own characters reach a command line or an address.
pub fn claude_session(text: &str) -> Option<String> {
    let at = ["session_", "cse_"]
        .iter()
        .filter_map(|p| text.find(p))
        .min()?;
    let id: String = text[at..]
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect();
    (16..=80).contains(&id.len()).then_some(id)
}

pub fn claude_url(id: &str) -> String {
    format!("https://claude.ai/code/{id}")
}

/// The branch a chat's answers from Claude or Gemini arrive on. Its name says nothing about the chat, and no two chats
/// share one.
pub fn answer_branch(provider: Cloud, chat_id: &str) -> String {
    let digest = Sha256::digest(chat_id.as_bytes());
    let short: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!("{}/clanker-{short}", provider.agent())
}

/// The message for a terminal, with the way back.
pub fn for_terminal(provider: Cloud, chat_id: &str, repo: &str, text: &str) -> String {
    format!(
        "{text}\n\n---\nThis is about the repository https://github.com/{repo}. If it is not in your workspace, clone it.{}",
        how_to_answer(&answer_branch(provider, chat_id))
    )
}

/// Where the next cloud finds what the others have done: they share nothing but the repository.
pub fn work_so_far(branch: &str) -> String {
    format!("\n\n---\nThe work on this so far is on the branch `{branch}` of `origin`, and may not be in the state you start from. Fetch it and go on from there.")
}

/// Whether a turn in Codex's cloud ended only here.
pub fn connection_lost(error: &str) -> bool {
    let error = error.to_ascii_lowercase();
    [
        "connection to codex’s cloud was interrupted",
        "stream disconnected",
        "error sending request",
        "connection reset",
        "connection closed",
        "network is unreachable",
        "dns error",
    ]
    .iter()
    .any(|sign| error.contains(sign))
}

fn how_to_answer(branch: &str) -> String {
    format!(
        "\n\n---\nWhen you have finished, commit everything and push it to the branch `{branch}` of `origin`. Create the branch if it does not exist, and do not force-push. Write your complete answer to me as the message of the last commit; the person reads it in another app and sees nothing else. If no file changed, make an empty commit. Push only when you are finished."
    )
}

/// What a message to a cloud led to.
pub struct Said {
    pub id: Option<String>,
    pub url: Option<String>,
    pub text: String,
}

/// Hands a message over. Returns as soon as the provider has it.
pub fn say(
    task: &CloudTask,
    chat_id: &str,
    dir: &Path,
    head: Option<&str>,
    text: &str,
) -> Result<Said, RpcError> {
    let program = task.provider.program()?;
    match task.provider {
        Cloud::Codex => Err(bad("Codex answers directly")),
        Cloud::Gemini => Err(bad("Gemini takes messages only in a terminal")),
        Cloud::Claude => {
            let id = task.id.as_deref().ok_or_else(|| {
                RpcError::new(ERR_CLOUD_START, "Start the session with Claude first.")
            })?;
            let text = format!(
                "{text}{}",
                how_to_answer(&answer_branch(task.provider, chat_id))
            );
            let done = run(
                &program,
                &["-p", "--cloud", id, "--output-format", "json"],
                dir,
                &text,
                SAY_LIMIT,
            )?;
            let answer = done
                .out
                .lines()
                .find_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
                .unwrap_or_default();
            if !done.ok || answer["ok"] != true {
                let reason = answer["error"]
                    .as_str()
                    .map_or_else(|| done.reason(), str::to_owned);
                return Err(fail(format!(
                    "Claude’s cloud did not take the message: {reason}"
                )));
            }
            let url = claude_url(id);
            Ok(Said {
                id: None,
                text: format!("Claude is working on it in its cloud. The answer and the changes arrive here when Claude has pushed them to GitHub.\n\n[Follow it at Claude]({url})"),
                url: Some(url),
            })
        }
        Cloud::Copilot => {
            let repo = github_of(dir)?;
            let base = pushed_branch(dir, head);
            let mut args = vec!["agent-task", "create", "-F", "-", "--repo", &repo];
            if let Some(base) = &base {
                args.extend(["--base", base]);
            }
            let done = run(&program, &args, dir, text, SAY_LIMIT)?;
            let url = done
                .out
                .split_whitespace()
                .find(|w| w.starts_with("https://github.com/"));
            let (true, Some(url)) = (done.ok, url) else {
                return Err(fail(format!(
                    "Copilot’s cloud did not take the task: {}",
                    done.reason()
                )));
            };
            Ok(Said {
                id: copilot_session(url),
                url: Some(url.to_owned()),
                text: format!("Copilot is working on it in its cloud and answers with a pull request. The changes arrive here when it is ready.\n\n[Follow it on GitHub]({url})"),
            })
        }
    }
}

/// The branch on GitHub that has exactly the commit the person works on.
fn pushed_branch(dir: &Path, head: Option<&str>) -> Option<String> {
    let head = head?;
    code::remote_branches_at(dir, head)
        .ok()?
        .into_iter()
        .find(|name| code::is_branch_name(dir, name))
}

fn copilot_session(url: &str) -> Option<String> {
    let id = url.rsplit('/').next()?;
    let id = id.split(['?', '#']).next()?;
    (id.len() == 36 && is_task_id(id) && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))
        .then(|| id.to_owned())
}

/// It becomes an argument of a command, where a leading `-` would make it an option.
pub fn is_task_id(id: &str) -> bool {
    id.len() <= 128
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// An answer that arrived.
pub struct Answer {
    pub commit: Option<String>,
    pub branch: Option<String>,
    pub text: String,
}

/// Looks whether an answer has arrived. Reads only the project's repository and, for Copilot, its task.
pub fn look(task: &CloudTask, chat_id: &str, dir: &Path) -> Result<Option<Answer>, RpcError> {
    let ref_name = format!("refs/clanker/{chat_id}/cloud");
    let arrived = |branch: &str| -> Result<Option<String>, RpcError> {
        let tip = code::remote_tip(dir, Some(branch)).map_err(|e| fail(e.to_string()))?;
        if tip.is_none() || tip == task.seen {
            return Ok(None);
        }
        code::fetch_tip(dir, Some(branch), &ref_name)
            .map(Some)
            .map_err(|e| fail(e.to_string()))
    };
    match task.provider {
        Cloud::Codex if task.waiting => codex_answer(task, dir).map(Some),
        Cloud::Codex => Ok(None),
        Cloud::Claude | Cloud::Gemini => {
            let branch = answer_branch(task.provider, chat_id);
            let Some(commit) = arrived(&branch)? else {
                return Ok(None);
            };
            let message = code::commit_message(dir, &commit).map_err(|e| fail(e.to_string()))?;
            Ok(Some(Answer {
                text: answer_in(&message),
                commit: Some(commit),
                branch: Some(branch),
            }))
        }
        Cloud::Copilot => copilot_answer(task, chat_id, dir, &arrived),
    }
}

fn copilot_answer(
    task: &CloudTask,
    chat_id: &str,
    dir: &Path,
    arrived: &dyn Fn(&str) -> Result<Option<String>, RpcError>,
) -> Result<Option<Answer>, RpcError> {
    if let Some(branch) = &task.branch {
        // The task is done. Work that follows a comment in the pull request shows up as new commits.
        let Some(commit) = arrived(branch)? else {
            return Ok(None);
        };
        let message = code::commit_message(dir, &commit).map_err(|e| fail(e.to_string()))?;
        return Ok(Some(Answer {
            text: answer_in(&message),
            commit: Some(commit),
            branch: Some(branch.clone()),
        }));
    }
    if !task.waiting {
        return Ok(None);
    }
    let gh = Cloud::Copilot.program()?;
    let repo = github_of(dir)?;
    let ask = |args: &[&str]| -> Result<Value, RpcError> {
        let done = run(&gh, args, dir, "", Duration::from_secs(40))?;
        if !done.ok {
            return Err(fail(format!("GitHub did not answer: {}", done.reason())));
        }
        serde_json::from_str(done.out.trim()).map_err(|e| fail(e.to_string()))
    };
    let Some(id) = task.id.as_deref() else {
        return Ok(None);
    };
    let session = ask(&[
        "agent-task",
        "view",
        id,
        "--repo",
        &repo,
        "--json",
        "state,pullRequestNumber,pullRequestUrl",
    ])?;
    let state = session["state"].as_str().unwrap_or("").to_ascii_lowercase();
    if matches!(state.as_str(), "" | "queued" | "in_progress") {
        return Ok(None);
    }
    let Some(number) = session["pullRequestNumber"].as_u64().filter(|n| *n > 0) else {
        return Ok(Some(Answer {
            commit: None,
            branch: None,
            text: format!("Copilot’s task ended ({state}) without a pull request."),
        }));
    };
    let pull = ask(&[
        "pr",
        "view",
        &number.to_string(),
        "--repo",
        &repo,
        "--json",
        "headRefName,headRefOid,title,body,url",
    ])?;
    let branch = pull["headRefName"].as_str().unwrap_or("").to_owned();
    let head_oid = pull["headRefOid"]
        .as_str()
        .filter(|id| code::is_commit_id(id));
    let commit = match head_oid {
        Some(oid) if task.seen.as_deref() == Some(oid) => None,
        Some(_) if !branch.is_empty() => {
            code::fetch_tip(dir, Some(&branch), &format!("refs/clanker/{chat_id}/cloud"))
                .map(Some)
                .or_else(|_| arrived(&branch))?
        }
        _ => arrived(&branch)?,
    };
    let field = |key: &str| pull[key].as_str().unwrap_or("").trim().to_owned();
    let ended = if state == "completed" {
        String::new()
    } else {
        format!("\n\nThe task ended as “{}”.", state.replace('_', " "))
    };
    Ok(Some(Answer {
        commit,
        branch: Some(branch),
        text: shorten(&format!(
            "**{}**\n\n{}{ended}\n\n[Pull request]({})",
            field("title"),
            field("body"),
            field("url")
        )),
    }))
}

fn shorten(text: &str) -> String {
    match text.char_indices().nth(MAX_ANSWER) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_owned(),
    }
}

/// A commit message without the lines that are meant for Git.
fn answer_in(message: &str) -> String {
    let mut lines: Vec<&str> = message.trim().lines().collect();
    let trailer = |line: &str| {
        ["claude-session:", "co-authored-by:", "signed-off-by:"]
            .iter()
            .any(|t| line.to_ascii_lowercase().starts_with(t))
    };
    while lines
        .last()
        .is_some_and(|line| line.trim().is_empty() || trailer(line))
    {
        lines.pop();
    }
    if lines.is_empty() {
        return "Done.".to_owned();
    }
    shorten(&lines.join("\n"))
}

/// Gets what a Codex thread has changed so far as a commit in `dir`'s repository. `None`: no file differs.
///
/// Codex passes the patch on as text. It carries the hashes of every file before and after, and is only used
/// when they come out the same here.
pub fn codex_patch(
    task: &CloudTask,
    chat_id: &str,
    dir: &Path,
    head: Option<&str>,
) -> Result<Option<String>, RpcError> {
    let id = task
        .id
        .as_deref()
        .ok_or_else(|| bad("Codex has not started yet."))?;
    let git = |e: code::CodeError| fail(e.to_string());
    let tip = code::fetch_tip(dir, None, &format!("refs/clanker/{chat_id}/cloud"));
    // Its starting point is GitHub's default branch, unless its environment names another one.
    let mut bases: Vec<String> = Vec::new();
    for base in [task.base.clone(), tip.ok(), head.map(str::to_owned)]
        .into_iter()
        .flatten()
    {
        if !bases.contains(&base) {
            bases.push(base);
        }
    }
    let Some(first) = bases.first() else {
        return Err(fail("The state Codex started from is not known here."));
    };
    let prompt = format!(
        "Print the changes in the repository as a patch, so that they can be applied elsewhere. Run exactly this:\n\ngit add -A -N . && git --no-pager diff {} {first}\n\nReply with the exact output in one block that starts with a line ~~~~~~patch and ends with a line ~~~~~~, and with nothing else. If the output is empty, reply with the word EMPTY. If the command fails, or the output has more than 3000 lines, reply with ERROR: and the reason. Do not change, commit or push anything.",
        code::PATCH_OPTIONS
    );
    let done = run(
        &Cloud::Codex.program()?,
        &["exec", "resume", id, "--cloud", "--json", "-"],
        dir,
        &prompt,
        PATCH_LIMIT,
    )?;
    let answer = last_answer(&done.out)
        .ok_or_else(|| fail(format!("Codex did not send the changes: {}", done.reason())))?;
    match patch_in(&answer)? {
        None => Ok(None),
        Some(patch) => {
            let mut last = None;
            for base in &bases {
                match code::commit_from_patch(dir, base, &patch) {
                    Ok(commit) => return Ok(Some(commit)),
                    Err(e) => last = Some(e),
                }
            }
            Err(last.map_or_else(|| fail("The changes do not fit."), git))
        }
    }
}

/// Asks a Codex thread for the answer that a lost connection swallowed. The thread keeps everything, so nothing is done
/// twice; it costs one short turn.
fn codex_answer(task: &CloudTask, dir: &Path) -> Result<Answer, RpcError> {
    let id = task
        .id
        .as_deref()
        .ok_or_else(|| bad("Codex has not started yet."))?;
    let done = run(
        &Cloud::Codex.program()?,
        &["exec", "resume", id, "--cloud", "--json", "-"],
        dir,
        "The connection was interrupted, so your last answer did not arrive. If you have finished my last request, repeat your complete final answer to it and change nothing. If you have not, do not go on with it: reply with one line that starts with NOT FINISHED: and says what is still open, and change nothing.",
        PATCH_LIMIT,
    )?;
    let text = last_answer(&done.out)
        .filter(|_| done.ok)
        .ok_or_else(|| fail(format!("Codex’s answer did not arrive: {}", done.reason())))?;
    let text = match text.trim().strip_prefix("NOT FINISHED:") {
        Some(open) => format!(
            "Codex was interrupted before it had finished. Still open: {}\n\nWrite “go on” to let it continue.",
            open.trim()
        ),
        None => text,
    };
    Ok(Answer {
        commit: None,
        branch: None,
        text: shorten(&text),
    })
}

/// Whether the provider was never reached, so that trying cost nothing.
pub fn never_reached(error: &str) -> bool {
    let error = error.to_ascii_lowercase();
    [
        "error sending request",
        "network is unreachable",
        "dns error",
    ]
    .iter()
    .any(|sign| error.contains(sign))
}

/// Everything but Codex answers through commits or a pull request, which everybody can read when the repository is
/// public.
pub fn answers_in_public(provider: Cloud, repo: &str) -> bool {
    static PRIVATE: Mutex<BTreeMap<String, Instant>> = Mutex::new(BTreeMap::new());
    if !provider.answers_later() {
        return false;
    }
    let known = lock(&PRIVATE)
        .get(repo)
        .is_some_and(|at| at.elapsed() < Duration::from_secs(3600));
    if known {
        return false;
    }
    // Not knowing counts as public: asking once too often does no harm.
    let public = code::is_public_on_github(repo) != Some(false);
    if !public {
        lock(&PRIVATE).insert(repo.to_owned(), Instant::now());
    }
    public
}

fn last_answer(stream: &str) -> Option<String> {
    stream
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
        .filter(|event| event["type"] == "item.completed")
        .filter(|event| event["item"]["type"] == "agent_message")
        .filter_map(|event| event["item"]["text"].as_str().map(str::to_owned))
        .next_back()
}

fn patch_in(answer: &str) -> Result<Option<String>, RpcError> {
    let text = answer.trim();
    if text == "EMPTY" {
        return Ok(None);
    }
    if let Some(reason) = text.strip_prefix("ERROR:") {
        let reason: String = reason.trim().chars().take(400).collect();
        return Err(fail(format!("Codex could not send the changes: {reason}")));
    }
    let start = text
        .find("diff --git ")
        .ok_or_else(|| fail("Codex answered without the changes. Try again."))?;
    let patch = &text[start..];
    let end = patch.rfind("\n~~~~~~").unwrap_or(patch.len());
    Ok(Some(patch[..end].to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_ids_come_out_of_an_address_or_a_terminal() {
        let id = "session_01H5WNSAQCy19m72DDsXCdJw";
        for text in [
            id.to_owned(),
            format!("https://claude.ai/code/{id}?from=cli&m=0"),
            format!("Created cloud session: X\nView: https://claude.ai/code/{id}?from=cli"),
        ] {
            assert_eq!(claude_session(&text).as_deref(), Some(id));
        }
        assert_eq!(claude_session("session_; rm -rf"), None);
        assert_eq!(claude_session("nothing"), None);
        let copilot = "0d0a4c0e-1111-2222-3333-444455556666";
        let url = format!("https://github.com/o/r/pull/7/agent-sessions/{copilot}");
        assert_eq!(copilot_session(&url).as_deref(), Some(copilot));
        assert_eq!(copilot_session("https://github.com/o/r/pull/7"), None);
        let dashes = format!("https://github.com/o/r/{}", "-".repeat(36));
        assert_eq!(copilot_session(&dashes), None);
        assert!(is_task_id("task_e_6b2f1b4f") && is_task_id(id));
        for option in ["--config=x", "-c", "", "a b", "a/../b"] {
            assert!(!is_task_id(option), "{option}");
        }
    }

    #[test]
    fn the_answer_is_the_commit_message_without_trailers() {
        let message = "Fixed the header\n\nBoth links work.\n\nCo-Authored-By: Claude <x@y>\nClaude-Session: https://claude.ai/code/x\n";
        assert_eq!(answer_in(message), "Fixed the header\n\nBoth links work.");
        assert_eq!(answer_in("Claude-Session: x"), "Done.");
    }

    #[test]
    fn a_lost_connection_is_not_a_refusal() {
        for lost in [
            "The connection to Codex’s cloud was interrupted. Codex goes on there, and its answer follows here.",
            "stream disconnected before completion",
        ] {
            assert!(connection_lost(lost), "{lost}");
        }
        for other in [
            "You've hit your usage limit",
            "Not signed in",
            "unknown model",
        ] {
            assert!(!connection_lost(other), "{other}");
        }
    }

    #[test]
    fn a_patch_is_taken_out_of_the_answer() {
        assert_eq!(patch_in("EMPTY\n").unwrap(), None);
        assert!(patch_in("ERROR: not a repository").is_err());
        assert!(patch_in("I changed nothing.").is_err());
        let patch = "diff --git a/x b/x\nindex 1..2\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+~~~~";
        let answer = format!("~~~~~~patch\n{patch}\n~~~~~~");
        assert_eq!(patch_in(&answer).unwrap().as_deref(), Some(patch));
        let stream = "{\"type\":\"thread.started\"}\n{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"one\"}}\n{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"two\"}}";
        assert_eq!(last_answer(stream).as_deref(), Some("two"));
    }
}
