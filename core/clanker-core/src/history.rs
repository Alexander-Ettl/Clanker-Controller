//! Local benchmark queries. Snapshot messages stay authoritative. Never put transcript
//! text, commands, account identifiers, or tool results into the derived index.
use crate::{
    chat_store::write_atomic, cost::parse_iso_timestamp_ms, search::is_chat_snapshot_file,
    usage_history::format_iso_utc,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::{env, fs, io};

const HELP: &str = "history [--session DIR] [--project ROOT | --all] [--agent NAME] [--model ID]
  [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--stop REASON] [--host-version VERSION]
  [--compare model|version|build] [--build SHA256] [--prompt LITERAL] [--verification STATUS]
  [--tool NAME] [--min-ms N] [--errors] [--resets] [--run ID] [--limit 1..100]
  [--timed] [--reaction EMOJI] [--find LITERAL] [--excerpts] [--message INDEX] [--offset N] [--no-cache]
Defaults to the current project and 5 results. Dates are UTC, until exclusive.
Tool filters select calls and their owning runs. Only timed runs contribute to
occupancy. --find scans prompts, replies, commands and paths. --excerpts includes
short redacted text, which can still be sensitive. See docs/wiki/chat/history-and-recovery.md.";

#[derive(Default)]
struct Query {
    session: PathBuf,
    project: Option<PathBuf>,
    agent: Option<String>,
    model: Option<String>,
    since: Option<i64>,
    until: Option<i64>,
    stop: Option<String>,
    version: Option<String>,
    build: Option<String>,
    compare: Option<String>,
    verification: Option<String>,
    prompt: Option<String>,
    reaction: Option<String>,
    tool: Option<String>,
    min: Option<i64>,
    errors: bool,
    timed: bool,
    offset: usize,
    message: Option<usize>,
    resets: bool,
    run: Option<String>,
    limit: usize,
    find: Option<String>,
    excerpts: bool,
    no_cache: bool,
}

fn session_dir() -> Option<PathBuf> {
    let home = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
    let config: Value =
        serde_json::from_slice(&fs::read(PathBuf::from(home).join(".clanker/runner.json")).ok()?)
            .ok()?;
    Some(PathBuf::from(config["sessionDir"].as_str()?))
}

fn parse(args: &[String]) -> Result<Query, String> {
    let mut q = Query {
        limit: 5,
        ..Query::default()
    };
    let mut all = false;
    let mut it = args.iter();
    while let Some(flag) = it.next() {
        let mut next = || {
            it.next()
                .filter(|s| !s.is_empty() && !s.starts_with("--"))
                .cloned()
                .ok_or_else(|| format!("Missing value for {flag}"))
        };
        match flag.as_str() {
            "--session" => q.session = next()?.into(),
            "--project" => q.project = Some(next()?.into()),
            "--all" => all = true,
            "--agent" => q.agent = Some(next()?),
            "--model" => q.model = Some(next()?),
            "--stop" => q.stop = Some(next()?),
            "--host-version" => q.version = Some(next()?),
            "--build" => q.build = Some(next()?),
            "--prompt" => q.prompt = Some(next()?.to_lowercase()),
            "--compare" => {
                let by = next()?;
                if !matches!(by.as_str(), "model" | "version" | "build") {
                    return Err("Expected model, version or build".into());
                }
                q.compare = Some(by);
            }
            "--verification" => {
                let status = next()?;
                if !matches!(
                    status.as_str(),
                    "passed" | "failed" | "timeout" | "error" | "running"
                ) {
                    return Err("Expected passed, failed, timeout, error or running".into());
                }
                q.verification = Some(status);
            }
            "--reaction" => q.reaction = Some(next()?),
            "--since" | "--until" => {
                let raw = next()?;
                let date = parse_iso_timestamp_ms(&raw)
                    .filter(|ms| raw.len() == 10 && format_iso_utc(*ms).starts_with(&raw))
                    .ok_or("Expected YYYY-MM-DD")?;
                if flag == "--since" {
                    q.since = Some(date)
                } else {
                    q.until = Some(date)
                }
            }
            "--tool" => q.tool = Some(next()?),
            "--min-ms" => {
                q.min = Some(
                    next()?
                        .parse()
                        .ok()
                        .filter(|n: &i64| *n >= 0)
                        .ok_or("Invalid duration")?,
                )
            }
            "--errors" => q.errors = true,
            "--timed" => q.timed = true,
            "--offset" => q.offset = next()?.parse().map_err(|_| "Invalid offset")?,
            "--message" => q.message = Some(next()?.parse().map_err(|_| "Invalid message")?),
            "--resets" => q.resets = true,
            "--run" => q.run = Some(next()?),
            "--limit" => {
                q.limit = next()?
                    .parse()
                    .ok()
                    .filter(|n| (1..=100).contains(n))
                    .ok_or("Expected --limit 1..100")?
            }
            "--find" => q.find = Some(next()?.to_lowercase()),
            "--excerpts" => q.excerpts = true,
            "--no-cache" => q.no_cache = true,
            _ => return Err(format!("Unknown option {flag}")),
        }
    }
    if q.message.is_some() && (q.run.is_none() || !q.excerpts) {
        return Err("--message requires --run ID and --excerpts".into());
    }
    if q.session.as_os_str().is_empty() {
        q.session = session_dir().ok_or("Supply --session DIR containing chats/")?;
    }
    if all && q.project.is_some() {
        return Err("Use either --project or --all".into());
    }
    if !all && q.project.is_none() {
        q.project = Some(env::current_dir().map_err(|e| e.to_string())?)
    }
    if q.since.zip(q.until).is_some_and(|(a, b)| a >= b) {
        return Err("Empty date range".into());
    }
    Ok(q)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    project_root: Option<PathBuf>,
    messages: Vec<Message>,
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Message {
    role: String,
    at: Option<String>,
    agent: Option<String>,
    model_id: Option<String>,
    history_run_id: Option<String>,
    host_version: Option<String>,
    history_metrics: Option<Value>,
    history_started_at: Option<i64>,
    history_stop: Option<String>,
    user_reaction: Option<Value>,
    run_telemetry: Option<Value>,
    context_resets: Option<Vec<Value>>,
    started_at: Option<i64>,
    duration_ms: Option<i64>,
    done: Option<bool>,
    error: Option<Value>,
    interrupted: Option<bool>,
    event: Option<Event>,
    output_chars: Option<u64>,
    output_truncated: Option<bool>,
    duration_source: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    name: Option<String>,
    exit_code: Option<i64>,
    #[serde(rename = "type")]
    kind: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Call {
    message: usize,
    name: String,
    start: Option<i64>,
    ms: Option<i64>,
    status: String,
    exit: Option<i64>,
    timing: String,
    source: Option<String>,
    output_chars: Option<u64>,
    truncated: Option<bool>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Measurements {
    build: Option<String>,
    queue_ms: Option<u64>,
    setup_ms: Option<u64>,
    first_text_ms: Option<u64>,
    queued: bool,
    scheduled: bool,
    retry_count: u32,
    engine_retries: u32,
    steers: u32,
    follow_up_of: Option<String>,
    follow_up_kind: Option<String>,
    verification: Option<Verification>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Verification {
    status: String,
    exit_code: Option<i32>,
    duration_ms: Option<u64>,
}

#[derive(Serialize, Deserialize)]
struct Run {
    id: String,
    user: Option<usize>,
    reply: usize,
    agent: String,
    model: String,
    version: Option<String>,
    metrics: Option<Measurements>,
    reaction: Option<String>,
    start: Option<i64>,
    end: Option<i64>,
    stop: String,
    tokens: Option<Tokens>,
    resets: usize,
    calls: Vec<Call>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tokens {
    total: Option<u64>,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
}

#[derive(Serialize, Deserialize)]
struct Indexed {
    stamp: (u64, u64, u32),
    project: Option<PathBuf>,
    runs: Vec<Run>,
    #[serde(skip)]
    hits: BTreeMap<usize, Value>,
}

fn extract(file: &str, chat: Snapshot) -> Vec<Run> {
    let mut runs = Vec::<Run>::new();
    let mut user = None;
    let mut active = false;
    for (i, m) in chat.messages.into_iter().enumerate() {
        match m.role.as_str() {
            "user" => {
                user = Some(i);
                active = false;
            }
            "assistant" => {
                let t = m.run_telemetry.unwrap_or_default();
                let start = t["startedAt"]
                    .as_i64()
                    .or_else(|| m.history_stop.as_ref().and(m.history_started_at));
                let end = t["endedAt"]
                    .as_i64()
                    .or_else(|| m.at.as_deref().and_then(parse_iso_timestamp_ms));
                let agent = t["agent"]
                    .as_str()
                    .or(m.agent.as_deref())
                    .unwrap_or("unknown")
                    .to_owned();
                let model = t["model"]
                    .as_str()
                    .or(m.model_id.as_deref())
                    .unwrap_or("unknown")
                    .to_owned();
                // Old timed forks preserve absolute run boundaries. For untimed answers
                // without an ID we cannot safely infer identity from their position.
                let id = m.history_run_id.unwrap_or_else(|| {
                    let key = match start.zip(end) {
                        Some((a, b)) => format!("{agent}:{model}:{a}:{b}"),
                        None => format!("{file}:{i}"),
                    };
                    format!("legacy-{}", &format!("{:x}", Sha256::digest(key))[..24])
                });
                runs.push(Run {
                    id,
                    user,
                    reply: i,
                    agent,
                    model,
                    version: m.host_version,
                    metrics: m
                        .history_metrics
                        .and_then(|m| serde_json::from_value(m).ok()),
                    reaction: m
                        .user_reaction
                        .as_ref()
                        .and_then(|v| v["emoji"].as_str())
                        .map(str::to_owned),
                    start,
                    end,
                    stop: t["stopReason"]
                        .as_str()
                        .or(m.history_stop.as_deref())
                        .unwrap_or("unknown")
                        .into(),
                    tokens: serde_json::from_value(t["perRun"]["tokens"].clone()).ok(),
                    resets: m.context_resets.map_or(0, |r| r.len()),
                    calls: vec![],
                });
                active = true;
            }
            "tool" if active => {
                let Some(e) = m.event else { continue };
                if e.kind.as_deref().is_some_and(|k| k != "tool_start") {
                    continue;
                }
                let run = runs.last_mut().unwrap();
                if m.history_run_id.as_ref().is_some_and(|id| *id != run.id) {
                    continue;
                }
                let status = if m.interrupted == Some(true) {
                    "interrupted"
                } else if m.error == Some(Value::Bool(true)) || e.exit_code.is_some_and(|c| c != 0)
                {
                    "failed"
                } else if m.done == Some(true) {
                    "ok"
                } else {
                    "unfinished"
                };
                let timing = match (run.window(), m.started_at, m.duration_ms) {
                    _ if m.done != Some(true) || status == "interrupted" => "unfinished",
                    (None, _, _) => "noRunWindow",
                    (_, _, None) | (_, None, _) => "missing",
                    (Some((a, b)), Some(s), Some(d))
                        if d < 0 || s < a || s.checked_add(d).is_none_or(|e| e > b) =>
                    {
                        "invalid"
                    }
                    (_, _, Some(0)) => "zero",
                    _ => "valid",
                };
                run.calls.push(Call {
                    message: i,
                    name: e.name.unwrap_or_else(|| "unknown".into()),
                    start: m.started_at,
                    ms: m.duration_ms,
                    status: status.into(),
                    exit: e.exit_code,
                    timing: timing.into(),
                    source: m.duration_source,
                    output_chars: m.output_chars,
                    truncated: m.output_truncated,
                });
            }
            _ => {}
        }
    }
    runs
}

impl Run {
    fn window(&self) -> Option<(i64, i64)> {
        self.start.zip(self.end).filter(|&(a, b)| a >= 0 && b > a)
    }
    fn matches(&self, q: &Query) -> bool {
        let at = self.start.or(self.end);
        q.agent
            .as_ref()
            .is_none_or(|v| self.agent.eq_ignore_ascii_case(v))
            && q.model.as_ref().is_none_or(|v| self.model == *v)
            && q.version
                .as_ref()
                .is_none_or(|v| self.version.as_ref() == Some(v))
            && q.build
                .as_ref()
                .is_none_or(|v| self.metrics.as_ref().and_then(|m| m.build.as_ref()) == Some(v))
            && q.verification.as_ref().is_none_or(|v| {
                self.metrics
                    .as_ref()
                    .and_then(|m| m.verification.as_ref())
                    .is_some_and(|c| c.status == *v)
            })
            && q.stop.as_ref().is_none_or(|v| self.stop == *v)
            && q.reaction
                .as_ref()
                .is_none_or(|v| self.reaction.as_ref() == Some(v))
            && q.run.as_ref().is_none_or(|v| self.id == *v)
            && q.since.is_none_or(|v| at.is_some_and(|a| a >= v))
            && q.until.is_none_or(|v| at.is_some_and(|a| a < v))
            && (!q.resets || self.resets > 0)
            && (!q.timed || self.window().is_some())
    }
}
impl Call {
    fn matches(&self, q: &Query) -> bool {
        q.tool
            .as_ref()
            .is_none_or(|v| self.name.eq_ignore_ascii_case(v))
            && q.min
                .is_none_or(|v| self.timing == "valid" && self.ms.is_some_and(|d| d >= v))
            && (!q.errors || self.status == "failed")
    }
}

type Index = BTreeMap<String, Indexed>;

fn stamp(p: &Path) -> io::Result<(u64, u64, u32)> {
    let meta = fs::symlink_metadata(p)?;
    if !meta.is_file() {
        return Err(io::Error::other("not a file"));
    }
    let t = meta
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(io::Error::other)?;
    Ok((meta.len(), t.as_secs(), t.subsec_nanos()))
}

fn load(q: &Query) -> Result<(Index, Value), String> {
    let dir = q.session.join("chats");
    let cache = q.session.join("history-index-v2.json");
    let mut prev: Index = if q.no_cache {
        None
    } else {
        fs::read(&cache)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
    }
    .unwrap_or_default();
    let mut index = Index::new();
    let mut skipped = Vec::new();
    let mut refreshed = 0;
    for entry in fs::read_dir(&dir).map_err(|e| format!("Cannot list chats: {e}"))? {
        let p = entry.map_err(|e| e.to_string())?.path();
        if !is_chat_snapshot_file(&p) {
            continue;
        }
        let file = p.file_name().unwrap().to_string_lossy().into_owned();
        let key = stamp(&p).map_err(|e| format!("{file}: {e}"))?;
        let cached = prev.remove(&file).filter(|c| c.stamp == key);
        let needs_text = |c: &Indexed| {
            (q.find.is_some() || q.excerpts || q.prompt.is_some())
                && (q.project.is_none() || q.project == c.project)
                && c.runs.iter().any(|r| r.matches(q))
        };
        if cached.as_ref().is_some_and(|c| !needs_text(c)) {
            index.insert(file, cached.unwrap());
            continue;
        }
        // A live chat can be atomically replaced between indexing and lookup.
        // Parse positions and excerpts from the same open snapshot in a text query.
        let bytes = fs::read(&p).map_err(|e| format!("{file}: {e}"))?;
        let mut item = {
            let chat = match serde_json::from_slice::<Snapshot>(&bytes) {
                Ok(chat) => chat,
                Err(e) => {
                    skipped.push(json!({"file":file,"line":e.line(),"column":e.column()}));
                    continue;
                }
            };
            if cached.is_none() {
                refreshed += 1;
            }
            Indexed {
                stamp: key,
                project: chat.project_root.clone(),
                runs: extract(&file, chat),
                hits: BTreeMap::new(),
            }
        };
        if needs_text(&item) {
            item.hits = evidence(q, &file, &bytes, &item.runs)?;
        }
        index.insert(file, item);
    }
    let mut failed = false;
    if !q.no_cache && (refreshed > 0 || !prev.is_empty() || !skipped.is_empty()) {
        failed = write_atomic(
            &cache,
            &serde_json::to_vec(&index).map_err(|e| e.to_string())?,
        )
        .is_err();
    }
    Ok((
        index,
        json!({"refreshed":refreshed,"skipped":skipped,"cacheWriteFailed":failed}),
    ))
}

// Only --find or --excerpts reads user content on a warm query. The index never
// holds that content. Only a specific --message can include a tool result.
#[derive(Deserialize)]
struct TextChat {
    messages: Vec<TextMessage>,
}
#[derive(Deserialize)]
struct TextMessage {
    text: Option<String>,
    event: Option<TextEvent>,
}
#[derive(Deserialize)]
struct TextEvent {
    command: Option<String>,
    file: Option<String>,
    output: Option<String>,
    #[serde(rename = "outputBlob")]
    blob: Option<Blob>,
}
#[derive(Deserialize)]
struct Blob {
    sha256: String,
    bytes: u64,
}

fn read_blob(dir: &Path, b: &Blob) -> Option<String> {
    use std::io::Read;
    if b.bytes > 1_048_576
        || b.sha256.len() != 64
        || !b.sha256.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return None;
    }
    let path = dir
        .join("chats/tool-output")
        .join(format!("{}.gz", b.sha256));
    if !fs::symlink_metadata(&path).ok()?.is_file() {
        return None;
    }
    let mut text = String::new();
    flate2::read::GzDecoder::new(fs::File::open(path).ok()?)
        .take(b.bytes + 1)
        .read_to_string(&mut text)
        .ok()?;
    (text.len() as u64 == b.bytes && format!("{:x}", Sha256::digest(text.as_bytes())) == b.sha256)
        .then_some(text)
}

fn evidence(
    q: &Query,
    file: &str,
    bytes: &[u8],
    runs: &[Run],
) -> Result<BTreeMap<usize, Value>, String> {
    let chat: TextChat = serde_json::from_slice(bytes)
        .map_err(|e| format!("Cannot read text in {file} at column {}", e.column()))?;
    let mut hits = BTreeMap::new();
    for r in runs.iter().filter(|r| r.matches(q)) {
        if q.prompt.as_ref().is_some_and(|needle| {
            !r.user
                .and_then(|i| chat.messages.get(i))
                .and_then(|m| m.text.as_ref())
                .is_some_and(|text| text.to_lowercase().contains(needle))
        }) {
            continue;
        }
        if q.find.is_none() && !q.excerpts {
            hits.insert(r.reply, Value::Null);
            continue;
        }
        let mut fields = Vec::new();
        for i in r
            .user
            .into_iter()
            .chain([r.reply])
            .filter(|i| q.message.is_none_or(|m| m == *i))
        {
            if let Some(text) = chat.messages.get(i).and_then(|m| m.text.as_deref()) {
                fields.push((i, if i == r.reply { "reply" } else { "prompt" }, text))
            }
        }
        let mut result = None;
        for c in r
            .calls
            .iter()
            .filter(|c| c.matches(q) && q.message.is_none_or(|m| m == c.message))
        {
            if let Some(e) = chat.messages.get(c.message).and_then(|m| m.event.as_ref()) {
                if q.message.is_some() {
                    result = e.output.clone().or_else(|| {
                        e.blob.as_ref().map(|b| {
                            read_blob(&q.session, b)
                                .unwrap_or_else(|| "[unavailable output blob]".into())
                        })
                    });
                }
                for (kind, text) in [
                    ("command", e.command.as_deref()),
                    ("file", e.file.as_deref()),
                ] {
                    if let Some(text) = text {
                        fields.push((c.message, kind, text));
                    }
                }
            }
        }
        if let (Some(i), Some(text)) = (q.message, result.as_deref()) {
            fields.push((i, "output", text));
        }
        let mut evidence = vec![];
        for (i, kind, text) in fields {
            if text.is_empty()
                || q.find
                    .as_ref()
                    .is_some_and(|needle| !text.to_lowercase().contains(needle))
            {
                continue;
            }
            let mut item = json!({"message":i,"field":kind});
            if q.excerpts {
                item["excerpt"] = json!(excerpt(q, text));
            }
            evidence.push(item);
            if evidence.len() == 3 {
                break;
            }
        }
        if (q.find.is_none() && q.message.is_none()) || !evidence.is_empty() {
            hits.insert(r.reply, Value::Array(evidence));
        }
    }
    Ok(hits)
}

fn excerpt(q: &Query, text: &str) -> String {
    let Some(needle) = &q.find else {
        return crate::redact::redacted_excerpt(text, if q.message.is_some() { 1200 } else { 220 });
    };
    // Redact before cropping, so slicing cannot remove the prefix of a token.
    let clean = crate::redact::redact(text)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let lower = clean.to_lowercase();
    let needle = needle.split_whitespace().collect::<Vec<_>>().join(" ");
    let Some(i) = lower.find(&needle) else {
        return crate::redact::REDACTED.into();
    };
    crate::search::build_snippet(&clean, lower[..i].chars().count(), needle.chars().count())
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Totals {
    runs: usize,
    timed_runs: usize,
    elapsed_ms: i64,
    tool_active_ms: i64,
    calls: usize,
    failed_calls: usize,
    reset_runs: usize,
    stops: BTreeMap<String, usize>,
    reactions: BTreeMap<String, usize>,
    timing: BTreeMap<String, usize>,
    with_tokens: usize,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
}

impl Totals {
    fn add(&mut self, r: &Run, calls: &[&Call], active: i64) {
        self.runs += 1;
        *self.stops.entry(r.stop.clone()).or_default() += 1;
        if let Some(reaction) = &r.reaction {
            *self.reactions.entry(reaction.clone()).or_default() += 1;
        }
        self.reset_runs += usize::from(r.resets > 0);
        if let Some((a, b)) = r.window() {
            self.timed_runs += 1;
            self.elapsed_ms += b - a;
        }
        self.tool_active_ms += active;
        if let Some(t) = &r.tokens {
            self.with_tokens += 1;
            self.input += t.input;
            self.output += t.output;
            self.cache_read += t.cache_read;
            self.cache_write += t.cache_write;
        }
        for c in calls {
            self.calls += 1;
            self.failed_calls += usize::from(c.status == "failed");
            *self.timing.entry(c.timing.clone()).or_default() += 1;
        }
    }
}

fn occupancy(calls: &[&Call]) -> i64 {
    let mut spans: Vec<_> = calls
        .iter()
        .filter(|c| c.timing == "valid")
        .filter_map(|c| c.start.zip(c.ms))
        .collect();
    spans.sort_unstable();
    let (mut active, mut end) = (0, 0);
    for (s, d) in spans {
        let e = s + d;
        active += (e - end.max(s)).max(0);
        end = end.max(e);
    }
    active
}

fn distribution(values: impl Iterator<Item = u64>) -> Value {
    let mut xs: Vec<_> = values.collect();
    xs.sort_unstable();
    let n = xs.len();
    let percentile = |p: usize| xs.get((n * p).div_ceil(100).checked_sub(1)?).copied();
    json!({"samples":n,"p50":percentile(50),"p95":percentile(95)})
}

// Keep follow-ups attached to their original answer, including when a user
// switches models to fix a problem. Do not equate an ordinary reply with a fix.
type FollowUps<'a> = BTreeMap<&'a str, BTreeMap<&'a str, &'a str>>;

fn compare(by: &str, runs: &[&Run], follow_ups: &FollowUps) -> Value {
    let mut groups = BTreeMap::<_, Vec<&Run>>::new();
    for r in runs {
        let group = match by {
            "model" => Some(r.model.as_str()),
            "version" => r.version.as_deref(),
            _ => r.metrics.as_ref().and_then(|m| m.build.as_deref()),
        };
        groups
            .entry((if by == "model" { Some(&r.agent) } else { None }, group))
            .or_default()
            .push(*r);
    }
    let mut rows = vec![];
    for ((agent, key), group) in groups {
        let metrics = group.iter().filter_map(|r| r.metrics.as_ref());
        let mut checks = BTreeMap::new();
        let mut interventions = BTreeMap::new();
        let mut stops = BTreeMap::new();
        for r in &group {
            *stops.entry(&r.stop).or_insert(0usize) += 1;
            if let Some(check) = r.metrics.as_ref().and_then(|m| m.verification.as_ref()) {
                *checks.entry(&check.status).or_insert(0usize) += 1;
            }
            if let Some(children) = follow_ups.get(r.id.as_str()) {
                for kind in children.values() {
                    *interventions.entry(kind).or_insert(0usize) += 1;
                }
            }
        }
        let measured = metrics.clone().count();
        rows.push(json!({
            "key": key, "agent": agent, "runs": group.len(), "measured": measured,
            "stops": stops, "verification": checks, "followUps": interventions,
            "retryRuns": (measured>0).then(||metrics.clone().filter(|m|m.retry_count > 0).count()),
            "engineRetries": (measured>0).then(||metrics.clone().map(|m|u64::from(m.engine_retries)).sum::<u64>()),
            "steers": (measured>0).then(||metrics.clone().map(|m|u64::from(m.steers)).sum::<u64>()),
            "elapsedMs": distribution(group.iter().filter_map(|r|r.window().map(|(a,b)|(b-a) as u64))),
            "queueMs": distribution(metrics.clone().filter(|m|m.queued).filter_map(|m|m.queue_ms)),
            "setupMs": distribution(metrics.clone().filter_map(|m|m.setup_ms)),
            "firstTextMs": distribution(metrics.filter_map(|m|m.first_text_ms)),
            "tokens": distribution(group.iter().filter_map(|r|r.tokens.as_ref()).map(|t|
                t.total.unwrap_or_else(|| t.input.saturating_add(t.output).saturating_add(t.cache_read).saturating_add(t.cache_write)))),
        }));
    }
    json!({"by":by,"groups":rows})
}

fn report(q: &Query, index: &Index) -> Result<Value, String> {
    let mut unique = BTreeMap::new();
    let mut duplicates = 0;
    let mut files = 0;
    let mut follow_ups = FollowUps::new();
    let mut compared = Vec::new();
    for (file, chat) in index {
        if q.project.is_some() && chat.project != q.project {
            continue;
        }
        files += 1;
        for r in &chat.runs {
            if let Some((parent, kind)) = r
                .metrics
                .as_ref()
                .and_then(|m| m.follow_up_of.as_deref().zip(m.follow_up_kind.as_deref()))
            {
                follow_ups.entry(parent).or_default().insert(&r.id, kind);
            }
            if !r.matches(q) {
                continue;
            }
            if (q.find.is_some() || q.message.is_some() || q.prompt.is_some())
                && !chat.hits.contains_key(&r.reply)
            {
                continue;
            }
            if let Some((_, prior)) = unique.get(&r.id).copied() {
                duplicates += 1;
                let prior: &Run = prior;
                if prior.calls.len() >= r.calls.len() {
                    continue;
                }
            }
            unique.insert(&r.id, (file, r));
        }
    }
    let mut grouped: BTreeMap<&str, Vec<&Run>> = BTreeMap::new();
    for (file, r) in unique.into_values() {
        grouped.entry(file).or_default().push(r);
    }
    let mut total = Totals::default();
    let mut agents = BTreeMap::<&str, Totals>::new();
    let mut samples = vec![];
    let mut steps = vec![];
    let mut times = BTreeMap::<&str, Vec<i64>>::new();
    for (file, runs) in grouped {
        let hits = &index[file].hits;
        for r in runs {
            let calls: Vec<_> = r.calls.iter().filter(|c| c.matches(q)).collect();
            if calls.is_empty() && (q.errors || q.tool.is_some() || q.min.is_some()) {
                continue;
            }
            let active = occupancy(&calls);
            total.add(r, &calls, active);
            if q.compare.is_some() {
                compared.push(r);
            }
            agents.entry(&r.agent).or_default().add(r, &calls, active);
            let mut row = json!({
                "id": r.id, "file": file, "reply": r.reply, "user": r.user,
                "agent": r.agent, "model": r.model, "version": r.version,
                "metrics":r.metrics, "followUps": follow_ups.get(r.id.as_str()),
                "reaction": r.reaction, "stop": r.stop, "resets": r.resets, "tokens": r.tokens,
                "started": r.start.map(format_iso_utc), "ended": r.end.map(format_iso_utc),
                "elapsedMs": r.window().map(|(a,b)| b-a), "toolActiveMs": r.window().map(|_| active),
                "calls": calls.len(), "failures": calls.iter().filter(|c| c.status == "failed").count()
            });
            if let Some(hit) = hits.get(&r.reply).filter(|v| !v.is_null()) {
                row["evidence"] = hit.clone()
            }
            samples.push((r.start.or(r.end).unwrap_or_default(), row));
            for c in calls {
                if c.timing == "valid" {
                    times
                        .entry(&c.name)
                        .or_default()
                        .push(c.ms.unwrap_or_default())
                }
                steps.push((&r.id, c));
            }
        }
    }
    let mut tools = vec![];
    for (name, mut ms) in times {
        ms.sort_unstable();
        let n = ms.len();
        let sum: i64 = ms.iter().sum();
        tools.push((
            sum,
            json!({
                "tool": name, "timed": n, "sumMs": sum,
                "p50Ms": ms[(n-1)/2], "p95Ms": ms[(n*95).div_ceil(100)-1]
            }),
        ));
    }
    tools.sort_by_key(|t| std::cmp::Reverse(t.0));
    samples.sort_by_key(|s| std::cmp::Reverse(s.0));
    if q.run.is_none() {
        steps
            .sort_by_key(|(_, c)| std::cmp::Reverse(if c.timing == "valid" { c.ms } else { None }));
    }
    let rows = |v: Vec<(i64, Value)>, offset| {
        v.into_iter()
            .skip(offset)
            .take(q.limit)
            .map(|(_, r)| r)
            .collect::<Vec<_>>()
    };
    let calls = steps
        .iter()
        .skip(q.offset)
        .take(q.limit)
        .map(|(id, c)| json!({"run":id,"call":c}))
        .collect::<Vec<_>>();
    Ok(json!({
        "schema": 2, "project": q.project, "files": files, "duplicateRuns": duplicates,
        "comparison":q.compare.as_deref().map(|by|compare(by, &compared, &follow_ups)),
        "summary": total, "byAgent": agents, "tools": rows(tools,0),
        "recent": rows(samples, if q.run.is_some() {0} else {q.offset}), "calls": calls
    }))
}

pub fn run_cli(args: &[String]) -> i32 {
    if args.iter().any(|a| a == "--help" || a == "-h") {
        println!("{HELP}");
        return 0;
    }
    let result = parse(args).and_then(|q| {
        let (index, diag) = load(&q)?;
        let mut out = report(&q, &index)?;
        out["index"] = diag;
        Ok(out)
    });
    match result {
        Ok(v) => {
            println!("{v}");
            0
        }
        Err(e) => {
            eprintln!("history: {e}");
            2
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let dir = env::temp_dir().join(format!(
                "history-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&dir).unwrap();
            fs::create_dir(dir.join("chats")).unwrap();
            Self(dir)
        }
        fn save(&self, file: &str, data: Value) {
            fs::write(self.0.join("chats").join(file), data.to_string()).unwrap();
        }
        fn query(&self, args: &[&str]) -> Value {
            let mut opts = vec!["--session".to_owned(), self.0.display().to_string()];
            opts.extend(args.iter().map(|s| s.to_string()));
            let q = parse(&opts).unwrap();
            let (idx, stats) = load(&q).unwrap();
            let mut out = report(&q, &idx).unwrap();
            out["index"] = stats;
            out
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    fn sample() -> Value {
        json!({"projectRoot":"demo","messages":[
            {"role":"user","text":"investigate PRIVATE_PROMPT"},
            {"role":"assistant","text":"answer","agent":"claude","hostVersion":"0.1","contextResets":[{"kind":"drop"}],
             "runTelemetry":{"agent":"claude","model":"small","startedAt":1000,"endedAt":2000,"stopReason":"quota_limit","accountLabel":"PRIVATE_LABEL",
             "perRun":{"tokens":{"input":10,"output":2,"cacheRead":100,"cacheWrite":1}}}},
            {"role":"thought","text":"PRIVATE_THOUGHT"},
            {"role":"tool","startedAt":1000,"durationMs":600,"done":true,"event":{"type":"tool_start","name":"bash","command":"echo PRIVATE_COMMAND","output":"password=PRIVATE_PASSWORD"}},
            {"role":"tool","startedAt":1400,"durationMs":400,"done":true,"event":{"name":"bash","exitCode":1}},
            {"role":"tool","startedAt":1600,"durationMs":60000,"done":true,"event":{"name":"read"}},
            {"role":"tool","startedAt":1850,"done":false,"event":{"name":"read"}},
            {"role":"tool","done":true,"event":{"type":"provider_notice"}},
            {"role":"user","text":"old"},
            {"role":"assistant","agent":"codex","at":"1970-01-03T00:00:00Z"},
        ]})
    }

    #[test]
    fn benchmark_tracks_coverage_and_links_across_model_filters() {
        let f = Fixture::new();
        let mut chat = sample();
        chat["messages"][1]["historyRunId"] = json!("first");
        chat["messages"][1]["historyMetrics"] = json!({
            "build":"abc","queueMs":75,"setupMs":8,"firstTextMs":120,
            "queued":true,"scheduled":false,"engineRetries":1,"retryCount":0,"steers":2,
            "verification":{"status":"failed","durationMs":20,"exitCode":1},
            "extra":"private"
        });
        chat["messages"].as_array_mut().unwrap().push(json!({
            "role":"assistant","historyRunId":"second","modelId":"another",
            "historyMetrics":{"followUpOf":"first","followUpKind":"autoFix","engineRetries":0,
            "queued":true,"scheduled":false,"retryCount":0,"steers":0}
        }));
        f.save("1_a.json", chat.clone());
        f.save("2_b.json", chat);
        let out = f.query(&[
            "--all",
            "--compare",
            "model",
            "--verification",
            "failed",
            "--prompt",
            "investigate",
        ]);
        let g = &out["comparison"]["groups"][0];
        assert_eq!(g["runs"], 1);
        assert_eq!(g["key"], "small");
        assert_eq!(g["verification"]["failed"], 1);
        assert_eq!(g["engineRetries"], 1);
        assert_eq!(g["followUps"]["autoFix"], 1);
        assert_eq!(g["firstTextMs"]["p50"], 120);
        assert_eq!(g["queueMs"]["p95"], 75);
        assert!(!out.to_string().contains("PRIVATE_PROMPT"));
        assert_eq!(
            f.query(&["--all", "--prompt", "answer"])["summary"]["runs"],
            0
        );
        assert_eq!(
            f.query(&["--all", "--compare", "version", "--build", "abc"])["comparison"]["groups"]
                [0]["key"],
            "0.1"
        );
        let unknown = f.query(&["--all", "--compare", "build", "--model", "another"]);
        assert_eq!(
            unknown["comparison"]["groups"][0]["firstTextMs"],
            json!({"p50":null,"p95":null,"samples":0})
        );
    }

    #[test]
    fn legacy_forks_timing_and_filters() {
        let f = Fixture::new();
        f.save("first.json", sample());
        f.save("fork.json", sample());
        let r = f.query(&["--all", "--timed"]);
        assert_eq!(r["duplicateRuns"], 1);
        assert_eq!(r["summary"]["runs"], 1);
        assert_eq!(r["summary"]["toolActiveMs"], 800);
        assert_eq!(
            r["summary"]["timing"],
            json!({"valid":2,"invalid":1,"unfinished":1})
        );
        assert_eq!(r["summary"]["failedCalls"], 1);
        assert_eq!(r["summary"]["cacheRead"], 100);
        assert_eq!(r["tools"][0]["sumMs"], 1000);
        assert_eq!(r["tools"][0]["p95Ms"], 600);
        assert_eq!(r["calls"][0]["call"]["message"], 3);
        assert_eq!(
            f.query(&["--all", "--since", "1970-01-03"])["summary"]["timedRuns"],
            0
        );
        assert_eq!(f.query(&["--project", "another"])["summary"]["runs"], 0);
        let hit = f.query(&[
            "--project",
            "demo",
            "--errors",
            "--tool",
            "BASH",
            "--min-ms",
            "400",
            "--resets",
            "--host-version",
            "0.1",
            "--stop",
            "quota_limit",
            "--until",
            "1970-01-02",
        ]);
        assert_eq!(hit["summary"]["toolActiveMs"], 400);
        assert_eq!(hit["calls"][0]["call"]["exit"], 1);
        assert_eq!(hit["index"]["refreshed"], 0);
        assert_eq!(f.query(&["--all", "--min-ms", "601"])["summary"]["runs"], 0);
    }

    #[test]
    fn fixed_ids_and_cache_updates() {
        let f = Fixture::new();
        let mut a = sample();
        a["messages"][1]["historyRunId"] = json!("a");
        f.save("a.json", a.clone());
        a["messages"][1]["historyRunId"] = json!("b");
        f.save("b.json", a.clone());
        f.save("a.json.bak", sample());
        fs::write(f.0.join("chats/bad.json"), "{").unwrap();
        let r = f.query(&["--all", "--timed"]);
        assert_eq!(r["summary"]["runs"], 2);
        assert_eq!(r["index"]["skipped"].as_array().unwrap().len(), 1);
        fs::remove_file(f.0.join("chats/b.json")).unwrap();
        a["messages"][1]["historyRunId"] = json!("replacement");
        f.save("a.json", a);
        let r = f.query(&["--all", "--timed"]);
        assert_eq!(r["summary"]["runs"], 1);
        assert_eq!(r["recent"][0]["id"], "replacement");
        assert_eq!(r["index"]["refreshed"], 1);
    }

    #[test]
    fn bounded_evidence_and_private_index() {
        let f = Fixture::new();
        f.save("a.json", sample());
        let r = f.query(&["--all", "--find", "private_command"]);
        assert_eq!(r["recent"][0]["evidence"][0]["message"], 3);
        assert!(!r.to_string().contains("PRIVATE"));
        let id = r["recent"][0]["id"].as_str().unwrap();
        let evidence = f.query(&["--all", "--run", id, "--message", "3", "--excerpts"]);
        assert!(evidence.to_string().contains("[redacted]"));
        assert!(!evidence.to_string().contains("PRIVATE_PASSWORD"));
        assert_eq!(
            f.query(&["--all", "--find", "PRIVATE_THOUGHT"])["summary"]["runs"],
            0
        );
        assert!(!fs::read_to_string(f.0.join("history-index-v2.json"))
            .unwrap()
            .contains("PRIVATE"));
    }

    #[test]
    fn feedback_only_counts_user_reactions_and_paging_preserves_totals() {
        let f = Fixture::new();
        let mut a = sample();
        a["messages"][0]["reaction"] = json!({"emoji":"👍"});
        a["messages"][1]["userReaction"] = json!({"emoji":"👎"});
        a["messages"][1]["historyRunId"] = json!("run");
        f.save("session.json", a);
        let r = f.query(&[
            "--all",
            "--reaction",
            "👎",
            "--run",
            "run",
            "--offset",
            "1",
            "--limit",
            "1",
        ]);
        assert_eq!(r["summary"]["reactions"], json!({"👎":1}));
        assert_eq!(r["summary"]["calls"], 4);
        assert_eq!(r["calls"][0]["call"]["message"], 4);
        assert_eq!(r["recent"][0]["id"], "run");
        assert_eq!(
            f.query(&["--all", "--reaction", "👍"])["summary"]["runs"],
            0
        );
        let q = Query {
            find: Some("needle".into()),
            ..Query::default()
        };
        assert!(excerpt(&q, &format!("{}needle", "中 ".repeat(200))).contains("needle"));
    }

    #[test]
    fn verified_tool_blob_only() {
        use std::io::Write;
        let f = Fixture::new();
        let dir = f.0.join("chats/tool-output");
        fs::create_dir_all(&dir).unwrap();
        let mut b = Blob {
            sha256: format!("{:x}", Sha256::digest("hello")),
            bytes: 5,
        };
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(b"hello").unwrap();
        fs::write(dir.join(format!("{}.gz", b.sha256)), gz.finish().unwrap()).unwrap();
        assert_eq!(read_blob(&f.0, &b).as_deref(), Some("hello"));
        b.bytes = 4;
        assert!(read_blob(&f.0, &b).is_none());
        b.sha256 = "../escape".into();
        assert!(read_blob(&f.0, &b).is_none());
    }
}
