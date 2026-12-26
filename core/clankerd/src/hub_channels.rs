//! Slack and Teams: tells a channel when a chat is done or waits, and takes tasks from a channel.
//!
//! A task from a channel never starts anything. It becomes a suggestion in a chat of its own, and the
//! owner of this hub reads and sends it. That way nobody else works through the owner's subscription.
//!
//! News goes out through an address the channel gave (Slack incoming webhook, Teams Workflows) or as the
//! owner's own Slack app. That app is also asked every few seconds for new mentions, so the hub needs no
//! address on the internet for Slack. Teams has no such way: it calls the hub's page, and every call
//! carries a signature. The secrets stay in the hub's folder and are never shown again.
//!
//! HTTPS goes through `curl`, like everywhere in this daemon. Addresses and tokens reach it on its
//! standard input, so they do not show in the list of processes.

use std::collections::{BTreeSet, HashMap};
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, Weak};
use std::thread;
use std::time::{Duration, Instant};

use clanker_core::chat_store::write_json_atomic;
use clanker_core::cost::parse_iso_timestamp_ms;
use clanker_protocol::RpcError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::agent_bridge_events::{b64_decode, b64_encode, hmac_sha256, iso};
use crate::auth::random_hex;
use crate::frames::ERR_INVALID_PARAMS;
use crate::hub::lock;
use crate::hub_care::read_or_put_aside;
use crate::hub_chats::{GetParams, HubChats, OpenParams, SuggestParams, Watched, ERR_CHAT_IO};
use crate::hub_web::HubWeb;
use crate::state::now_unix_ms;

pub const METHOD_HUB_CHANNELS: &str = "clanker/hub.channels";
const ERR_CHANNEL: &str = "CHANNEL";
/// Points the Slack calls at a stand-in, and lets addresses be plain HTTP on this computer. For tests.
const SLACK_API_ENV: &str = "CLANKER_SLACK_API";
/// How often channels are asked, in milliseconds. For tests.
const LOOK_ENV: &str = "CLANKER_CHANNEL_LOOK_MS";
const SLACK_API: &str = "https://slack.com/api";
const LOOK: Duration = Duration::from_secs(12);
/// Threads are asked on every n-th look.
const THREAD_LOOKS: u32 = 5;
const LOOK_AFTER_PROBLEM: Duration = Duration::from_secs(300);
/// Somebody who sits at the computer answers a question before the channel hears of it.
const WAIT_BEFORE_ASKING: Duration = Duration::from_secs(20);
const SETTLE: Duration = Duration::from_millis(400);
const MAX_CHANNELS: usize = 20;
const MAX_THREADS: usize = 200;
const THREADS_ASKED: usize = 5;
const THREAD_LIFE: u64 = 3 * 24 * 3600 * 1000;
const MAX_TASK: usize = 8_000;
const MAX_ANSWER: usize = 2_500;
/// Open suggestions from one channel. More than this is noise, or somebody trying things.
const MAX_OPEN: usize = 20;
/// Teams signs its calls; one that is older than this was recorded and sent again.
const TEAMS_AGE: u64 = 10 * 60 * 1000;
/// Pages of 200 messages.
const PAGES: usize = 25;
const MAX_TAKEN: usize = 1_000;
/// How long a task from Slack is remembered, for the case that the place in the channel could not be saved.
const NOTED_LIFE: u64 = 3600 * 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Slack,
    Teams,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Slack => "Slack",
            Self::Teams => "Teams",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Channel {
    id: String,
    kind: Kind,
    name: String,
    /// Where news is posted. A secret: whoever has it can post there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    webhook: Option<String>,
    /// The bot token of the owner's own Slack app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    token: Option<String>,
    /// Slack's id of the channel the app reads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    channel: Option<String>,
    /// The app's own user id, which mentions carry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bot: Option<String>,
    /// What Teams signs its calls with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key: Option<String>,
    /// News of every chat on this hub. Otherwise only of chats that began in this channel.
    #[serde(default)]
    all: bool,
    /// Post what the agent answered, not only that it is done.
    #[serde(default)]
    answers: bool,
    /// The project that tasks from this channel are about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project: Option<String>,
    /// The newest message that was read.
    #[serde(default)]
    last: String,
}

impl Channel {
    fn reads(&self) -> bool {
        self.token.is_some() || self.key.is_some()
    }
    fn posts(&self) -> bool {
        self.token.is_some() || self.webhook.is_some()
    }
}

/// A conversation in a channel and the chat it became.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Thread {
    channel: String,
    thread: String,
    chat_id: String,
    #[serde(default)]
    last: String,
    at: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Saved {
    channels: Vec<Channel>,
    threads: Vec<Thread>,
    /// Messages that were taken and could come by a second time, and until when.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    taken: Vec<(String, u64)>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Change {
    name: Option<String>,
    webhook: Option<String>,
    token: Option<String>,
    channel: Option<String>,
    key: Option<String>,
    all: Option<bool>,
    answers: Option<bool>,
    /// Empty: tasks from here have no project.
    project: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Request {
    Status,
    Add {
        kind: Kind,
        #[serde(flatten)]
        with: Change,
    },
    Change {
        id: String,
        #[serde(flatten)]
        with: Change,
    },
    Remove {
        id: String,
    },
    /// Posts one line, so that the owner sees that it works.
    Test {
        id: String,
    },
}

/// Something to say in a channel.
struct News {
    channel: String,
    /// Slack: answer in this thread.
    thread: Option<String>,
    text: String,
    link: Option<String>,
}

pub struct HubChannels {
    web: Weak<HubWeb>,
    chats: Arc<HubChats>,
    saved: Mutex<Saved>,
    problems: Mutex<HashMap<String, String>>,
    names: Mutex<HashMap<String, String>>,
    out: Mutex<Sender<News>>,
    drafting: Mutex<()>,
    api: String,
    local: bool,
    look: Duration,
}

fn bad(message: &str) -> RpcError {
    RpcError::new(ERR_INVALID_PARAMS, message)
}

fn fail(message: impl Into<String>) -> RpcError {
    RpcError::new(ERR_CHANNEL, message.into())
}

fn cut(text: &str, limit: usize) -> String {
    match text.char_indices().nth(limit) {
        None => text.to_owned(),
        Some((at, _)) => format!("{}…", text[..at].trim_end()),
    }
}

fn clean(text: &str, limit: usize) -> String {
    let one_line: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    cut(one_line.trim(), limit)
}

// --- HTTP ---------------------------------------------------------------------------------------

/// A value inside double quotes in curl's configuration.
fn quoted(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// One request. Returns the status and the body. Errors never contain the address.
fn curl(url: &str, token: Option<&str>, body: Option<&Value>) -> Result<(u16, String), String> {
    let mut config = format!("url = {}\n", quoted(url));
    if let Some(token) = token {
        config.push_str(&format!(
            "header = {}\n",
            quoted(&format!("Authorization: Bearer {token}"))
        ));
    }
    if let Some(body) = body {
        config.push_str("header = \"Content-Type: application/json; charset=utf-8\"\n");
        config.push_str(&format!("data-raw = {}\n", quoted(&body.to_string())));
    }
    let mut cmd = Command::new(if cfg!(windows) { "curl.exe" } else { "curl" });
    cmd.args([
        "-q",
        "-sS",
        "--max-time",
        "15",
        "--max-redirs",
        "0",
        "--proto",
        if url.starts_with("https:") {
            "=https"
        } else {
            "=http"
        },
        "--max-filesize",
        "4194304",
        "-w",
        "\n%{http_code}",
        "-K",
        "-",
    ])
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd
        .spawn()
        .map_err(|_| "curl is not installed on this computer.".to_owned())?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(config.as_bytes());
    }
    let done = child.wait_with_output().map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&done.stdout);
    let (body, status) = text.rsplit_once('\n').unwrap_or(("", "0"));
    match status.trim().parse() {
        Ok(status) if status > 0 => Ok((status, body.to_owned())),
        _ => Err("It cannot be reached from this computer.".to_owned()),
    }
}

/// What Slack's error words mean for the person who set it up.
fn slack_problem(error: &str) -> String {
    match error {
        "invalid_auth" | "token_revoked" | "token_expired" | "account_inactive" | "not_authed" => {
            "Slack does not accept the token any more. Set the channel up again.".into()
        }
        "not_in_channel" | "channel_not_found" => {
            "The Slack app is not in this channel. Invite it there with /invite.".into()
        }
        "missing_scope" => {
            "The Slack app lacks a permission. Create it again from the text Clanker gives you."
                .into()
        }
        "is_archived" => "This Slack channel is archived.".into(),
        "ratelimited" => "Slack asks for a pause.".into(),
        other => format!("Slack answered “{}”.", clean(other, 60)),
    }
}

/// Text for Slack: only these three characters have a meaning there.
fn for_slack(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// What somebody wrote in Slack, as plain text and without the mention of the app.
fn from_slack(text: &str, bot: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find('<') {
        out.push_str(&rest[..start]);
        let Some(len) = rest[start..].find('>') else {
            rest = &rest[start..];
            break;
        };
        let inside = &rest[start + 1..start + len];
        rest = &rest[start + len + 1..];
        let (target, label) = inside.split_once('|').unwrap_or((inside, ""));
        if target.strip_prefix('@').is_some_and(|id| id == bot) {
            continue;
        }
        match (target.starts_with(['@', '#', '!']), label) {
            (true, "") => out.push_str(target),
            (true, label) => {
                out.push_str(&target[..1]);
                out.push_str(label);
            }
            (false, "") => out.push_str(target),
            (false, label) if label == target => out.push_str(target),
            (false, label) => out.push_str(&format!("{label} ({target})")),
        }
    }
    out.push_str(rest);
    let plain = out
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&");
    plain.trim().to_owned()
}

/// What somebody wrote in Teams, which sends HTML, without the mention (`<at>name</at>`).
fn from_teams(html: &str) -> String {
    let mut out = String::new();
    let mut rest = html;
    while let Some(start) = rest.find('<') {
        out.push_str(&rest[..start]);
        let Some(len) = rest[start..].find('>') else {
            rest = &rest[start..];
            break;
        };
        let tag = rest[start + 1..start + len].to_ascii_lowercase();
        rest = &rest[start + len + 1..];
        if tag == "at" || tag.starts_with("at ") {
            rest = rest.find("</at>").map_or("", |end| &rest[end + 5..]);
        } else if ["br", "br/", "br /", "/p", "/div", "/li"].contains(&tag.as_str()) {
            out.push('\n');
        }
    }
    out.push_str(rest);
    let plain = out
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&");
    plain.trim().to_owned()
}

/// `1712345678.000200` as a number that can be compared.
fn slack_time(ts: &str) -> (u64, u64) {
    let (seconds, part) = ts.split_once('.').unwrap_or((ts, "0"));
    (seconds.parse().unwrap_or(0), part.parse().unwrap_or(0))
}

fn is_id(text: &str) -> bool {
    (4..=40).contains(&text.len())
        && text
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

fn from_env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

impl HubChannels {
    pub fn start(web: &Arc<HubWeb>) -> Arc<Self> {
        let file = web.code.home().channels_file();
        let saved = read_or_put_aside(&file).unwrap_or_else(|e| {
            clanker_core::log_line!("clankerd: channels.json cannot be read: {e}");
            Saved::default()
        });
        let (tx, rx) = mpsc::channel();
        let stand_in = from_env(SLACK_API_ENV);
        let this = Arc::new(Self {
            web: Arc::downgrade(web),
            chats: Arc::clone(&web.chats),
            saved: Mutex::new(saved),
            drafting: Mutex::new(()),
            problems: Mutex::default(),
            names: Mutex::default(),
            out: Mutex::new(tx),
            local: stand_in.is_some(),
            api: stand_in.unwrap_or_else(|| SLACK_API.to_owned()),
            look: from_env(LOOK_ENV)
                .and_then(|v| v.parse().ok())
                .map_or(LOOK, Duration::from_millis),
        });
        let weak = Arc::downgrade(&this);
        let _ = thread::Builder::new()
            .name("clankerd-channels".into())
            .spawn(move || talk(&weak, &rx));
        let weak = Arc::downgrade(&this);
        let _ = thread::Builder::new()
            .name("clankerd-news".into())
            .spawn(move || listen(&weak));
        this
    }

    fn save(&self, saved: &Saved) -> Result<(), RpcError> {
        let web = self
            .web
            .upgrade()
            .ok_or_else(|| fail("The hub is shutting down."))?;
        let value = serde_json::to_value(saved).map_err(|e| fail(e.to_string()))?;
        write_json_atomic(&web.code.home().channels_file(), &value)
            .map_err(|e| fail(format!("The channels could not be saved: {e}")))
    }

    /// Changes the list and saves it; nothing changes when saving fails.
    fn change<T>(
        &self,
        edit: impl FnOnce(&mut Saved) -> Result<T, RpcError>,
    ) -> Result<T, RpcError> {
        let mut saved = lock(&self.saved);
        let mut next = saved.clone();
        let done = edit(&mut next)?;
        if next != *saved {
            self.save(&next)?;
            *saved = next;
        }
        Ok(done)
    }

    fn channel(&self, id: &str) -> Result<Channel, RpcError> {
        lock(&self.saved)
            .channels
            .iter()
            .find(|c| c.id == id)
            .cloned()
            .ok_or_else(|| bad("This channel is no longer in the list."))
    }

    fn note(&self, id: &str, problem: Option<String>) {
        let mut problems = lock(&self.problems);
        match problem {
            Some(problem) => problems.insert(id.to_owned(), problem),
            None => problems.remove(id),
        };
    }

    // --- Setting up ------------------------------------------------------------------------------

    /// `clanker/hub.channels`. Only reachable over the authenticated link.
    pub fn handle(&self, params: Value) -> Result<Value, RpcError> {
        match serde_json::from_value(params).map_err(|e| bad(&e.to_string()))? {
            Request::Status => {}
            Request::Add { kind, with } => {
                let id = random_hex(8).map_err(|e| fail(e.to_string()))?;
                let mut channel = Channel {
                    name: kind.name().to_owned(),
                    id,
                    kind,
                    webhook: None,
                    token: None,
                    channel: None,
                    bot: None,
                    key: None,
                    all: false,
                    answers: false,
                    project: None,
                    last: String::new(),
                };
                self.fill(&mut channel, with)?;
                self.change(|saved| {
                    if saved.channels.len() >= MAX_CHANNELS {
                        return Err(bad("Too many channels. Remove one first."));
                    }
                    saved.channels.push(channel.clone());
                    Ok(())
                })?;
                return Ok(self.status(Some(&channel.id)));
            }
            Request::Change { id, with } => {
                let mut channel = self.channel(&id)?;
                self.fill(&mut channel, with)?;
                self.change(|saved| {
                    if let Some(place) = saved.channels.iter_mut().find(|c| c.id == id) {
                        channel.last.clone_from(&place.last);
                        *place = channel;
                    }
                    Ok(())
                })?;
                self.note(&id, None);
            }
            Request::Remove { id } => {
                self.change(|saved| {
                    saved.channels.retain(|c| c.id != id);
                    saved.threads.retain(|t| t.channel != id);
                    Ok(())
                })?;
                self.note(&id, None);
            }
            Request::Test { id } => {
                let channel = self.channel(&id)?;
                if !channel.posts() {
                    return Err(bad(
                        "Clanker cannot post in this channel. It only takes tasks from it.",
                    ));
                }
                let done = self.post(&channel, None, "Clanker can post here.", None);
                self.note(&id, done.as_ref().err().cloned());
                done.map_err(fail)?;
            }
        }
        Ok(self.status(None))
    }

    /// Checks what the person entered, with the service itself where that is possible.
    fn fill(&self, channel: &mut Channel, with: Change) -> Result<(), RpcError> {
        let given =
            |value: Option<String>| value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        if let Some(name) = given(with.name) {
            channel.name = clean(&name, 60);
        }
        if let Some(url) = given(with.webhook) {
            self.check_webhook(channel.kind, &url)?;
            channel.webhook = Some(url);
        }
        if let Some(key) = given(with.key) {
            let fits = channel.kind == Kind::Teams
                && b64_decode(&key).is_some_and(|k| (16..=128).contains(&k.len()));
            if !fits {
                return Err(bad("This is not the security token that Teams shows after it created the outgoing webhook."));
            }
            channel.key = Some(key);
        }
        if let Some(project) = with.project {
            let known = self
                .web
                .upgrade()
                .is_some_and(|web| web.code.projects().iter().any(|p| p.is_choice(&project)));
            if !project.is_empty() && !known {
                return Err(bad(
                    "This project is not on that computer yet. Run one chat of it there first.",
                ));
            }
            channel.project = Some(project).filter(|p| !p.is_empty());
        }
        channel.all = with.all.unwrap_or(channel.all);
        channel.answers = with.answers.unwrap_or(channel.answers);
        let (token, room) = (given(with.token), given(with.channel));
        if token.is_some() || room.is_some() {
            let token = token.or_else(|| channel.token.clone()).unwrap_or_default();
            let room = room.or_else(|| channel.channel.clone()).unwrap_or_default();
            if channel.kind != Kind::Slack || !token.starts_with("xoxb-") {
                return Err(bad("The token of a Slack app begins with xoxb-. It is under “OAuth & Permissions”."));
            }
            if !token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            {
                return Err(bad(
                    "This token contains characters that do not belong to it.",
                ));
            }
            // People copy the address of the channel; the id is its last part.
            let room = room
                .split(['?', '#'])
                .next()
                .unwrap_or("")
                .trim_end_matches('/')
                .rsplit('/')
                .next()
                .unwrap_or("")
                .to_owned();
            if !is_id(&room) {
                return Err(bad(
                    "Paste the link of the channel (in Slack: right-click the channel, Copy link).",
                ));
            }
            let who = self.slack(&token, "auth.test", &[]).map_err(fail)?;
            let bot = who["user_id"].as_str().unwrap_or_default().to_owned();
            let first = self
                .slack(
                    &token,
                    "conversations.history",
                    &[("channel", &room), ("limit", "1")],
                )
                .map_err(fail)?;
            // Only what is written from now on counts.
            channel.last = first["messages"][0]["ts"]
                .as_str()
                .map_or_else(|| format!("{}.000000", now_unix_ms() / 1000), str::to_owned);
            channel.token = Some(token);
            channel.channel = Some(room);
            channel.bot = Some(bot);
        }
        Ok(())
    }

    fn check_webhook(&self, kind: Kind, url: &str) -> Result<(), RpcError> {
        let clean = url.len() <= 2_000
            && url
                .bytes()
                .all(|b| b.is_ascii_graphic() && !b"\"\\<>".contains(&b));
        let rest = url.strip_prefix("https://").unwrap_or("");
        // Anything before an `@` would be a name, and the real address would come after it.
        let place = rest.split(['/', '?', '#']).next().unwrap_or("");
        let (host, port) = place.split_once(':').unwrap_or((place, "443"));
        let host = host.to_ascii_lowercase();
        let clean = clean && !place.contains('@') && port == "443";
        let fits = match kind {
            Kind::Slack => host == "hooks.slack.com" || host == "hooks.slack-gov.com",
            // Power Automate has one host name per region and company.
            Kind::Teams => [
                ".powerplatform.com",
                ".logic.azure.com",
                ".powerplatform.us",
                ".logic.azure.us",
            ]
            .iter()
            .any(|end| host.ends_with(end)),
        };
        if clean && (fits || (self.local && url.starts_with("http://127.0.0.1:"))) {
            return Ok(());
        }
        Err(bad(match kind {
            Kind::Slack => "The address of a Slack webhook begins with https://hooks.slack.com/.",
            Kind::Teams => "This is not the address of a Teams workflow. In Teams: “…” next to the channel, Workflows, “Send webhook alerts to a channel”.",
        }))
    }

    fn status(&self, added: Option<&str>) -> Value {
        let saved = lock(&self.saved).clone();
        let web = self.web.upgrade();
        let projects = web
            .as_ref()
            .map(|web| web.code.projects())
            .unwrap_or_default();
        let base = web.as_ref().and_then(|web| web.public_https());
        let problems = lock(&self.problems).clone();
        let channels: Vec<Value> = saved
            .channels
            .iter()
            .map(|c| {
                let path = format!("/in/teams/{}", c.id);
                json!({
                    "id": c.id, "kind": c.kind, "name": c.name, "posts": c.posts(), "reads": c.reads(),
                    "all": c.all, "answers": c.answers, "project": c.project,
                    "projectName": c.project.as_ref().and_then(|c| projects.iter().find(|p| p.is_choice(c))).map(|p| &p.name),
                    "problem": problems.get(&c.id),
                    "path": (c.kind == Kind::Teams).then_some(&path),
                    "address": base.as_ref().filter(|_| c.kind == Kind::Teams).map(|base| format!("{base}{path}")),
                })
            })
            .collect();
        json!({
            "channels": channels,
            "added": added,
            "projects": projects.iter().map(|p| json!({ "project": p.choice(), "name": p.name })).collect::<Vec<_>>(),
        })
    }

    // --- Slack -----------------------------------------------------------------------------------

    fn slack(&self, token: &str, method: &str, query: &[(&str, &str)]) -> Result<Value, String> {
        let query: Vec<String> = query.iter().map(|(k, v)| format!("{k}={v}")).collect();
        let url = format!("{}/{method}?{}", self.api, query.join("&"));
        self.slack_answer(curl(&url, Some(token), None)?)
    }

    fn slack_answer(&self, (status, body): (u16, String)) -> Result<Value, String> {
        if status == 429 {
            return Err(slack_problem("ratelimited"));
        }
        let answer: Value = serde_json::from_str(&body)
            .map_err(|_| format!("Slack answered with an error ({status})."))?;
        if answer["ok"] == true {
            Ok(answer)
        } else {
            Err(slack_problem(answer["error"].as_str().unwrap_or("unknown")))
        }
    }

    /// Everything newer than `after`, the oldest first.
    fn slack_messages(
        &self,
        channel: &Channel,
        thread: Option<&str>,
        after: &str,
    ) -> Result<Vec<Value>, String> {
        let (token, room) = (
            channel.token.as_deref().unwrap_or(""),
            channel.channel.as_deref().unwrap_or(""),
        );
        let method = if thread.is_some() {
            "conversations.replies"
        } else {
            "conversations.history"
        };
        let mut found: Vec<Value> = Vec::new();
        let mut cursor = String::new();
        // The newest come first. Whoever stops early loses the oldest, so this goes far back.
        for page_no in 1..=PAGES {
            let mut query = vec![("channel", room), ("oldest", after), ("limit", "200")];
            query.extend(thread.map(|ts| ("ts", ts)));
            if !cursor.is_empty() {
                query.push(("cursor", &cursor));
            }
            let page = self.slack(token, method, &query)?;
            found.extend(page["messages"].as_array().into_iter().flatten().cloned());
            let next = page["response_metadata"]["next_cursor"]
                .as_str()
                .unwrap_or("");
            // It goes into the next address, and only these characters belong into one.
            let clean = next
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"=-_".contains(&b));
            if next.is_empty() || !clean || page["has_more"] != true {
                break;
            }
            next.replace('=', "%3D").clone_into(&mut cursor);
            if page_no == PAGES {
                clanker_core::log_line!(
                    "clankerd: more than {} new messages in a Slack channel; the oldest are left out",
                    found.len()
                );
            }
        }
        let time = |m: &Value| slack_time(m["ts"].as_str().unwrap_or(""));
        found.retain(|m| time(m) > slack_time(after));
        found.sort_by_key(time);
        Ok(found)
    }

    fn slack_name(&self, token: &str, user: &str) -> String {
        if !is_id(user) {
            return "Somebody".into();
        }
        if let Some(name) = lock(&self.names).get(user) {
            return name.clone();
        }
        let known = self.slack(token, "users.info", &[("user", user)]).ok();
        let name = known.as_ref().and_then(|answer| {
            let profile = &answer["user"]["profile"];
            [&profile["display_name"], &profile["real_name"]]
                .into_iter()
                .filter_map(Value::as_str)
                .find(|n| !n.trim().is_empty())
                .map(|n| clean(n, 40))
        });
        if let Some(name) = &name {
            lock(&self.names).insert(user.to_owned(), name.clone());
        }
        name.unwrap_or_else(|| "Somebody".into())
    }

    /// Asks one channel for new mentions.
    fn look_at(&self, channel: &Channel, threads: bool) -> Result<(), String> {
        let (Some(_), Some(bot)) = (&channel.token, &channel.bot) else {
            return Ok(());
        };
        let mut places = vec![(None, channel.last.clone())];
        if threads {
            let now = now_unix_ms();
            let mut open: Vec<Thread> = lock(&self.saved)
                .threads
                .iter()
                .filter(|t| t.channel == channel.id && t.at + THREAD_LIFE > now)
                .cloned()
                .collect();
            open.sort_by_key(|t| std::cmp::Reverse(t.at));
            places.extend(
                open.into_iter()
                    .take(THREADS_ASKED)
                    .map(|t| (Some(t.thread), t.last)),
            );
        }
        for (thread, after) in places {
            let mut seen = None;
            let mut done = Ok(());
            for message in self.slack_messages(channel, thread.as_deref(), &after)? {
                done = self.look_at_message(channel, thread.as_deref(), bot, &message);
                if done.is_err() {
                    break;
                }
                seen = message["ts"].as_str().map(str::to_owned);
            }
            // Once for all of them. After a crash before this they come again, and `is_new` knows each task.
            if let Some(ts) = seen {
                self.change(|saved| {
                    match &thread {
                        Some(thread) => {
                            for t in &mut saved.threads {
                                if t.channel == channel.id && t.thread == *thread {
                                    t.last.clone_from(&ts);
                                }
                            }
                        }
                        None => {
                            for c in &mut saved.channels {
                                if c.id == channel.id {
                                    c.last.clone_from(&ts);
                                }
                            }
                        }
                    }
                    Ok(())
                })
                .map_err(|e| e.message)?;
            }
            done?;
        }
        Ok(())
    }

    /// Takes one message as a task when a person mentioned the app in it. Fails only when it should come again.
    fn look_at_message(
        &self,
        channel: &Channel,
        thread: Option<&str>,
        bot: &str,
        message: &Value,
    ) -> Result<(), String> {
        let ts = message["ts"].as_str().unwrap_or("");
        let text = message["text"].as_str().unwrap_or("");
        let person = message["bot_id"].is_null()
            && matches!(
                message["subtype"].as_str(),
                None | Some("file_share" | "thread_broadcast")
            );
        if !person || !text.contains(&format!("<@{bot}")) {
            return Ok(());
        }
        // A reply that was also shown in the channel comes by twice, here and in its thread.
        let shown = message["subtype"].as_str() == Some("thread_broadcast");
        let keep = if shown { THREAD_LIFE } else { NOTED_LIFE };
        let call = format!("{}:{ts}", channel.id);
        if lock(&self.saved).taken.iter().any(|(id, _)| *id == call) {
            return Ok(());
        }
        let place = thread
            .or_else(|| message["thread_ts"].as_str())
            .unwrap_or(ts)
            .to_owned();
        let token = channel.token.as_deref().unwrap_or("");
        let name = self.slack_name(token, message["user"].as_str().unwrap_or(""));
        let answer = self.take(channel, &place, ts, &from_slack(text, bot), &name)?;
        // Noted only now: a hub that ends in between finds the message again, and `draft` knows what it made of it.
        self.is_new(&call, keep)?;
        let _ = lock(&self.out).send(News {
            channel: channel.id.clone(),
            thread: Some(place),
            text: answer,
            link: None,
        });
        Ok(())
    }

    /// Notes a message so that it counts once, also after a restart.
    fn is_new(&self, call: &str, keep: u64) -> Result<bool, String> {
        let now = now_unix_ms();
        self.change(|saved| {
            saved.taken.retain(|(_, until)| *until > now);
            if saved.taken.iter().any(|(id, _)| id == call) {
                return Ok(false);
            }
            if saved.taken.len() >= MAX_TAKEN {
                return Err(fail("Too many messages at once."));
            }
            saved.taken.push((call.to_owned(), now + keep));
            Ok(true)
        })
        .map_err(|e| e.message)
    }

    // --- Teams -----------------------------------------------------------------------------------

    /// A call from Teams. Returns the status and the reply, which appears under the message.
    pub fn from_teams(&self, id: &str, authorization: &str, body: &[u8]) -> (u16, Value) {
        let refused = (401, json!({ "type": "message", "text": "Not accepted." }));
        let channel = lock(&self.saved)
            .channels
            .iter()
            .find(|c| c.id == id && c.kind == Kind::Teams)
            .cloned();
        let Some((channel, key)) = channel.and_then(|c| {
            let key = b64_decode(c.key.as_deref()?)?;
            Some((c, key))
        }) else {
            return refused;
        };
        let given = authorization
            .split_once(' ')
            .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("HMAC"))
            .map_or("", |(_, signature)| signature.trim());
        let wanted = b64_encode(&hmac_sha256(&key, body));
        if !bool::from(given.as_bytes().ct_eq(wanted.as_bytes())) {
            return refused;
        }
        let Ok(message) = serde_json::from_slice::<Value>(body) else {
            return refused;
        };
        let now = now_unix_ms();
        let call = message["id"].as_str().unwrap_or("").to_owned();
        let sent = message["timestamp"].as_str().unwrap_or("");
        let sent = Some(sent)
            .filter(|s| s.is_ascii())
            .and_then(parse_iso_timestamp_ms)
            .and_then(|ms| u64::try_from(ms).ok());
        if call.is_empty() || sent.is_none_or(|sent| sent.abs_diff(now) > TEAMS_AGE) {
            return refused;
        }
        // On disk before anything comes of it: after a restart the same call must not count again.
        match self.is_new(&call, 2 * TEAMS_AGE) {
            Ok(true) => {}
            Ok(false) => return refused,
            Err(_) => {
                let text = "This could not be noted. Try again later.";
                return (200, json!({ "type": "message", "text": text }));
            }
        }
        let place = message["conversation"]["id"].as_str().unwrap_or("");
        let place = clean(if place.is_empty() { &call } else { place }, 300);
        let name = clean(message["from"]["name"].as_str().unwrap_or("Somebody"), 40);
        let text = from_teams(message["text"].as_str().unwrap_or(""));
        let answer = self
            .take(&channel, &place, &call, &text, &name)
            .unwrap_or_else(|_| "This could not be noted. Try again later.".into());
        (200, json!({ "type": "message", "text": answer }))
    }

    // --- Tasks -----------------------------------------------------------------------------------

    /// Puts a task where the owner decides about it. Returns what the person who wrote it is told. Fails when it could
    /// not be saved now and may work later.
    fn take(
        &self,
        channel: &Channel,
        place: &str,
        last: &str,
        text: &str,
        name: &str,
    ) -> Result<String, String> {
        if text.is_empty() {
            return Ok("Write what should be done after the mention.".into());
        }
        if text.chars().count() > MAX_TASK {
            return Ok("This is too long. Send it in a shorter form.".into());
        }
        Ok(match self.draft(channel, place, last, text, name) {
            Ok(true) => "Noted. It starts when the owner has read it.".into(),
            Ok(false) => "Added. It goes out when the owner has read it.".into(),
            Err(e) => {
                clanker_core::log_line!(
                    "clankerd: a task from {} was not saved: {}",
                    channel.kind.name(),
                    e.message
                );
                match e.code.as_str() {
                    ERR_CHAT_IO => return Err(e.message),
                    ERR_CHANNEL => e.message,
                    _ => "This could not be noted. Try again later.".into(),
                }
            }
        })
    }

    /// `true`: it became a chat of its own.
    fn draft(
        &self,
        channel: &Channel,
        place: &str,
        last: &str,
        text: &str,
        name: &str,
    ) -> Result<bool, RpcError> {
        let web = self
            .web
            .upgrade()
            .ok_or_else(|| RpcError::new(ERR_CHAT_IO, "The hub is shutting down."))?;
        // Teams calls several times at once; two calls in one thread belong into one chat.
        let _one_by_one = lock(&self.drafting);
        let open: BTreeSet<String> = lock(&self.saved)
            .threads
            .iter()
            .filter(|t| t.channel == channel.id)
            .map(|t| t.chat_id.clone())
            .collect();
        let waiting: usize = self
            .chats
            .list()?
            .iter()
            .filter(|card| open.contains(&card.id))
            .map(|card| card.suggestions)
            .sum();
        if waiting >= MAX_OPEN {
            return Err(fail(
                "Many tasks from this channel are waiting already. Try again later.",
            ));
        }
        // The same message always gets the same names, so that taking it twice leaves one task.
        let digest = Sha256::digest(format!("{}\n{place}\n{last}", channel.id).as_bytes());
        let name_of: String = digest.iter().take(12).map(|b| format!("{b:02x}")).collect();
        let suggestion = |chat_id: &str| SuggestParams {
            id: Some(format!("suggestion-{name_of}")),
            chat_id: chat_id.to_owned(),
            text: text.to_owned(),
            from: format!("{name} ({})", channel.kind.name()),
            device: None,
        };
        let known = lock(&self.saved)
            .threads
            .iter()
            .find(|t| t.channel == channel.id && t.thread == place)
            .map(|t| t.chat_id.clone());
        if let Some(chat_id) = known {
            match self.chats.suggest(suggestion(&chat_id)) {
                Ok(_) => {
                    self.change(|saved| {
                        for t in &mut saved.threads {
                            if t.chat_id == chat_id {
                                t.at = now_unix_ms();
                            }
                        }
                        Ok(())
                    })?;
                    return Ok(false);
                }
                // The owner deleted that chat. A new task gets a new one.
                Err(e) if e.code == crate::hub_chats::ERR_UNKNOWN_CHAT => {}
                Err(e) => return Err(e),
            }
        }
        let chat_id = format!("{}-{name_of}", channel.kind.name().to_ascii_lowercase(),);
        let project = match &channel.project {
            Some(key) => {
                let known = web.code.projects().into_iter().find(|p| p.is_choice(key));
                Some(
                    known
                        .ok_or_else(|| fail("This project is no longer on the hub."))?
                        .name,
                )
            }
            None => None,
        };
        self.chats.open(OpenParams {
            chat_id: chat_id.clone(),
            title: Some(cut(text.lines().next().unwrap_or(text), 60)),
            borrowed_title: true,
            wants_code: channel.project.clone(),
            project,
            ..OpenParams::default()
        })?;
        self.chats
            .choose_like_before(&chat_id, &web.tools.get(false))?;
        self.chats.suggest(suggestion(&chat_id))?;
        self.change(|saved| {
            saved
                .threads
                .retain(|t| !(t.channel == channel.id && t.thread == place));
            if saved.threads.len() >= MAX_THREADS {
                saved.threads.sort_by_key(|t| t.at);
                saved.threads.remove(0);
            }
            saved.threads.push(Thread {
                channel: channel.id.clone(),
                thread: place.to_owned(),
                chat_id,
                last: last.to_owned(),
                at: now_unix_ms(),
            });
            Ok(())
        })?;
        Ok(true)
    }

    // --- News ------------------------------------------------------------------------------------

    fn post(
        &self,
        channel: &Channel,
        thread: Option<&str>,
        text: &str,
        link: Option<&str>,
    ) -> Result<(), String> {
        match channel.kind {
            Kind::Slack => {
                let mut said = for_slack(text);
                if let Some(link) = link {
                    said.push_str(&format!("\n<{}|Open in Clanker>", for_slack(link)));
                }
                if let (Some(token), Some(room)) = (&channel.token, &channel.channel) {
                    let mut body = json!({ "channel": room, "text": said, "unfurl_links": false, "unfurl_media": false });
                    if let Some(thread) = thread {
                        body["thread_ts"] = json!(thread);
                    }
                    let url = format!("{}/chat.postMessage", self.api);
                    return self
                        .slack_answer(curl(&url, Some(token), Some(&body))?)
                        .map(|_| ());
                }
                let url = channel.webhook.as_deref().ok_or("It has no address.")?;
                match curl(url, None, Some(&json!({ "text": said })))? {
                    (200, _) => Ok(()),
                    (429, _) => Err(slack_problem("ratelimited")),
                    (_, answer) => Err(slack_problem(&answer)),
                }
            }
            Kind::Teams => {
                // Markdown has a meaning in a card; a title must not turn into a link.
                let plain: String = text
                    .chars()
                    .flat_map(|c| {
                        let mark = "\\`*_[]()#".contains(c).then_some('\\');
                        mark.into_iter().chain([c])
                    })
                    .collect();
                let mut card = json!({
                    "$schema": "http://adaptivecards.io/schemas/adaptive-card.json",
                    "type": "AdaptiveCard", "version": "1.4",
                    "body": [{ "type": "TextBlock", "text": plain, "wrap": true }],
                });
                if let Some(link) = link {
                    card["actions"] = json!([{ "type": "Action.OpenUrl", "title": "Open in Clanker", "url": link }]);
                }
                let body = json!({ "type": "message", "attachments": [{ "contentType": "application/vnd.microsoft.card.adaptive", "contentUrl": null, "content": card }] });
                let url = channel.webhook.as_deref().ok_or("It has no address.")?;
                match curl(url, None, Some(&body))? {
                    (200..=299, _) => Ok(()),
                    (429, _) => Err("Teams asks for a pause.".into()),
                    (401 | 403 | 404 | 410, _) => {
                        Err("The Teams workflow is turned off or deleted.".into())
                    }
                    (status, _) => Err(format!("Teams answered with an error ({status}).")),
                }
            }
        }
    }

    /// Everybody who should hear about this chat, and in which thread.
    fn tell(&self, chat_id: &str, line: &str, answer: Option<&str>) {
        let link = self.web.upgrade().and_then(|web| web.link_to(chat_id));
        let saved = lock(&self.saved).clone();
        for channel in saved.channels.iter().filter(|c| c.posts()) {
            let thread = saved
                .threads
                .iter()
                .find(|t| t.channel == channel.id && t.chat_id == chat_id);
            if thread.is_none() && !channel.all {
                continue;
            }
            let text = match answer.filter(|a| channel.answers && !a.trim().is_empty()) {
                Some(answer) => format!("{line}\n\n{}", cut(answer.trim(), MAX_ANSWER)),
                None => line.to_owned(),
            };
            let _ = lock(&self.out).send(News {
                channel: channel.id.clone(),
                thread: thread
                    .filter(|_| channel.kind == Kind::Slack)
                    .map(|t| t.thread.clone()),
                text,
                link: link.clone(),
            });
        }
    }
}

/// Posts what there is to say, and asks the Slack channels in between.
fn talk(this: &Weak<HubChannels>, news: &Receiver<News>) {
    let Some(look) = this.upgrade().map(|t| t.look) else {
        return;
    };
    let mut next: HashMap<String, Instant> = HashMap::new();
    let mut looks = 0u32;
    let mut due = Instant::now() + look;
    loop {
        match news.recv_timeout(due.saturating_duration_since(Instant::now())) {
            Ok(one) => {
                let Some(this) = this.upgrade() else { return };
                let Ok(channel) = this.channel(&one.channel) else {
                    continue;
                };
                let mut done = Ok(());
                for pause in [0, 2, 6] {
                    thread::sleep(Duration::from_secs(pause));
                    done = this.post(
                        &channel,
                        one.thread.as_deref(),
                        &one.text,
                        one.link.as_deref(),
                    );
                    if done.is_ok() {
                        break;
                    }
                }
                this.note(&channel.id, done.err());
            }
            Err(RecvTimeoutError::Timeout) => {
                due = Instant::now() + look;
                looks = looks.wrapping_add(1);
                let Some(this) = this.upgrade() else { return };
                let channels = lock(&this.saved).channels.clone();
                for channel in channels.iter().filter(|c| c.token.is_some()) {
                    if next.get(&channel.id).is_some_and(|at| *at > Instant::now()) {
                        continue;
                    }
                    match this.look_at(channel, looks % THREAD_LOOKS == 0) {
                        Ok(()) => {
                            if next.remove(&channel.id).is_some() {
                                this.note(&channel.id, None);
                            }
                        }
                        Err(problem) => {
                            this.note(&channel.id, Some(problem));
                            next.insert(
                                channel.id.clone(),
                                Instant::now() + LOOK_AFTER_PROBLEM.min(look * 25),
                            );
                        }
                    }
                }
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// What was last seen of a chat.
#[derive(Default, Clone)]
struct Seen {
    done: String,
    suggestions: usize,
    waits_since: Option<Instant>,
    told: bool,
}

/// Notices when a chat is done, waits for the owner, or has a new suggestion.
fn listen(this: &Weak<HubChannels>) {
    // What happened before there was a channel to tell is not news.
    let mut started = now_unix_ms();
    let mut seen: HashMap<String, Seen> = HashMap::new();
    while let Some(now) = this.upgrade() {
        if !lock(&now.saved).channels.iter().any(Channel::posts) {
            seen.clear();
            started = now_unix_ms();
            drop(now);
            thread::sleep(Duration::from_millis(500));
            continue;
        }
        let watching = now.chats.watch();
        let mut changed: BTreeSet<String> = BTreeSet::new();
        let since = iso(i64::try_from(started).unwrap_or(0));
        for card in now.chats.list().unwrap_or_default() {
            // It may have ended just before anybody listened.
            if card.updated_at.get(..19) >= since.get(..19) {
                changed.insert(card.id.clone());
            }
            let suggestions = card.suggestions;
            seen.entry(card.id).or_insert_with(|| Seen {
                suggestions,
                ..Seen::default()
            });
        }
        let wait = WAIT_BEFORE_ASKING.min(now.look * 2);
        drop(now);
        let mut settled = Instant::now();
        loop {
            match watching.recv_timeout(SETTLE) {
                Ok(what) => {
                    match what {
                        Watched::Changed { chat_id, .. } => {
                            changed.insert(chat_id);
                        }
                        Watched::Event { chat_id, event, .. } => {
                            let asks = event["type"].as_str().is_some_and(|t| {
                                t.starts_with("approval_") || t.starts_with("question_")
                            });
                            if asks {
                                changed.insert(chat_id);
                            }
                        }
                    }
                    // A busy chat sends without a pause, so waiting for one has an end.
                    if settled.elapsed() < SETTLE * 3 {
                        continue;
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            settled = Instant::now();
            let Some(now) = this.upgrade() else { return };
            if !lock(&now.saved).channels.iter().any(Channel::posts) {
                break;
            }
            changed.extend(
                seen.iter()
                    .filter(|(_, s)| s.waits_since.is_some() && !s.told)
                    .map(|(id, _)| id.clone()),
            );
            for chat_id in std::mem::take(&mut changed) {
                let before = seen.entry(chat_id.clone()).or_default();
                if !now.notice(&chat_id, before, started, wait) {
                    seen.remove(&chat_id);
                }
            }
        }
    }
}

impl HubChannels {
    /// Compares a chat with what was seen of it, and says what is new. `false`: it is gone.
    fn notice(&self, chat_id: &str, before: &mut Seen, started: u64, wait: Duration) -> bool {
        let Ok(there) = self.chats.get(&GetParams {
            chat_id: chat_id.to_owned(),
            have: None,
            last: Some(1),
        }) else {
            return false;
        };
        let doc = &there["chat"];
        let title = clean(doc["title"].as_str().unwrap_or("New chat"), 80);
        let suggestions = doc["suggestions"].as_array().map_or(0, Vec::len);
        if suggestions > before.suggestions {
            let from = doc["suggestions"][suggestions - 1]["from"]
                .as_str()
                .unwrap_or("Somebody");
            // The thread it came from knows already.
            let own = lock(&self.saved)
                .threads
                .iter()
                .any(|t| t.chat_id == chat_id);
            if !own {
                self.tell(
                    chat_id,
                    &format!("{} suggests a message in “{title}”.", clean(from, 60)),
                    None,
                );
            } else {
                self.tell_owner(
                    chat_id,
                    &format!("{} drafted a task: “{title}”.", clean(from, 60)),
                );
            }
        }
        before.suggestions = suggestions;

        if there["waiting"].as_array().is_some_and(|w| !w.is_empty()) {
            let since = *before.waits_since.get_or_insert_with(Instant::now);
            if !before.told && since.elapsed() >= wait {
                before.told = true;
                self.tell(chat_id, &format!("“{title}” waits for an answer."), None);
            }
        } else {
            before.waits_since = None;
            before.told = false;
        }

        let last = &doc["messages"][0];
        let id = last["id"].as_str().unwrap_or("");
        let ended = there["running"].is_null()
            && last["role"] == "assistant"
            && last["inProgress"] != true
            && id != before.done;
        if ended {
            id.clone_into(&mut before.done);
            let began = id
                .strip_prefix("turn-")
                .and_then(|rest| rest.split('-').next())
                .and_then(|ms| ms.parse::<u64>().ok());
            let new = began.map_or_else(
                || {
                    last["at"].as_str().is_some_and(|at| {
                        at.get(..19) >= iso(i64::try_from(started).unwrap_or(0)).get(..19)
                    })
                },
                |ms| ms >= started,
            );
            // The hub restarted in the middle of it, or the tool gave up. The owner's own stop is no news.
            let failed = last["failed"] == true || !last["error"].is_null();
            if new && (last["interrupted"] != true || failed) {
                let line = if failed {
                    format!("“{title}” stopped with an error.")
                } else {
                    format!("“{title}” is done.")
                };
                self.tell(chat_id, &line, last["text"].as_str());
            }
        }
        true
    }

    /// Only channels that hear about every chat, which are the owner's own.
    fn tell_owner(&self, chat_id: &str, line: &str) {
        let link = self.web.upgrade().and_then(|web| web.link_to(chat_id));
        let saved = lock(&self.saved).clone();
        for channel in saved.channels.iter().filter(|c| c.posts() && c.all) {
            let from_here = saved
                .threads
                .iter()
                .any(|t| t.channel == channel.id && t.chat_id == chat_id);
            if !from_here {
                let _ = lock(&self.out).send(News {
                    channel: channel.id.clone(),
                    thread: None,
                    text: line.to_owned(),
                    link: link.clone(),
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_from_slack_loses_the_mention_and_keeps_the_rest() {
        let raw =
            "<@U1BOT> fix <https://a.example/x|the page> for <@U2KIM|kim> &amp; <#C1|web> a &lt; b";
        assert_eq!(
            from_slack(raw, "U1BOT"),
            "fix the page (https://a.example/x) for @kim & #web a < b"
        );
        assert_eq!(from_slack("open < end", "U1"), "open < end");
        assert_eq!(for_slack("<!channel> & co"), "&lt;!channel&gt; &amp; co");
    }

    #[test]
    fn text_from_teams_is_plain() {
        assert_eq!(
            from_teams("<p><at>Clanker</at>&nbsp;fix the <b>menu</b></p><p>a &lt; b</p>"),
            "fix the menu\na < b"
        );
        assert_eq!(from_teams("<at id=\"0\">Clanker</at> go"), "go");
    }

    #[test]
    fn times_of_slack_compare_as_numbers() {
        assert!(slack_time("1712345678.000200") > slack_time("1712345678.000100"));
        assert!(slack_time("1712345679.000100") > slack_time("1712345678.999999"));
    }

    #[test]
    fn values_for_curl_stay_in_their_quotes() {
        assert_eq!(quoted("a\"\nurl = \"b\\"), "\"a\\\"\\nurl = \\\"b\\\\\"");
    }
}
