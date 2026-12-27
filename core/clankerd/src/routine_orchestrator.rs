//! Daemon-hosted `RoutineOrchestrator` building on `clanker_core::routine_reducer`.
//!
//! Executes multi-step Routine v1 runs (staging & lane git worktrees, lane turns via
//! `Hub`/`mux_tx` with scoped `clanker-ctl` worker tokens, allow/deny path-scope
//! verification, serialized git merges, and shell verification gates) completely
//! headlessly so routines continue progressing even with 0 editor windows attached.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command as ProcessCommand, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use clanker_core::routine_reducer::{
    create_run_state, reduce_routine, Effect, EventKind, GateResult, Lane, MergeConflict,
    MergeStrategy, Routine, RoutineEvent, RoutineRun, RunOptions, RunStatus, Step, StepStatus,
    Timestamp, WorktreeMode, WorktreeRef,
};
use clanker_protocol::events::TurnCompletePayload;
use clanker_protocol::{
    AcpClientCapabilities, AcpFsCapabilities, Command, CtlIssueTokenParams, Envelope,
    PermissionMode, RoutineListParams, RoutineStartParams, RpcError, StartTurnCommand, StopMode,
    StopReason, StreamEvent, METHOD_ROUTINE_UPDATE,
};
use serde_json::{json, Value};

use crate::auth;
use crate::ctl_server::CtlServer;
use crate::hub::{lock, Hub, MuxInput, ROUTINE_CMD_ID_PREFIX};

const GATE_TAIL_BYTES: usize = 16 * 1024;
const MAX_LANE_SUMMARY_BYTES: usize = 4096;
const PROTECTED_BRANCHES: &[&str] = &["main", "master"];

/// Generates a URL/branch-safe slug matching `routine-parser.js:slugId`.
pub(crate) fn slug_id(raw: &str, fallback: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() || matches!(lower, '.' | '_' | '-') {
            out.push(lower);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 64 {
            break;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        fallback.to_owned()
    } else {
        trimmed.to_owned()
    }
}

/// Returns current epoch milliseconds as a `Timestamp`.
pub(crate) fn now_timestamp() -> Timestamp {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    Timestamp::Millis(ms)
}

/// Builds a `std::process::Command` for `git` with broken inherited `GIT_CONFIG_*`
/// variables stripped and interactive credential prompts disabled.
pub(crate) fn clean_git_command(cwd: &Path, args: &[&str], read_only: bool) -> ProcessCommand {
    let mut cmd = ProcessCommand::new("git");
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("GIT_TERMINAL_PROMPT", "0");
    if read_only {
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
    }
    for (k, _) in std::env::vars() {
        if k == "GIT_CONFIG_COUNT"
            || k == "GIT_CONFIG_PARAMETERS"
            || k.starts_with("GIT_CONFIG_KEY_")
            || k.starts_with("GIT_CONFIG_VALUE_")
        {
            cmd.env_remove(&k);
        }
    }
    cmd
}

/// Runs a git command in `cwd` and returns UTF-8 stdout on success.
pub(crate) fn run_git(cwd: &Path, args: &[&str], read_only: bool) -> Result<String, String> {
    let output = clean_git_command(cwd, args, read_only)
        .output()
        .map_err(|err| format!("failed to spawn git {}: {err}", args.first().unwrap_or(&"")))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        let detail = if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else {
            format!(
                "git {} exited with {}",
                args.first().unwrap_or(&""),
                output.status
            )
        };
        Err(detail)
    }
}

/// Runs `git commit` with a fallback identity when `user.name` / `user.email` are unset.
fn run_git_commit(cwd: &Path, message: &str) -> Result<String, String> {
    match run_git(cwd, &["commit", "-m", message], false) {
        Ok(out) => Ok(out),
        Err(err)
            if err.contains("Author identity unknown")
                || err.contains("Please tell me who you are")
                || err.contains("unable to auto-detect email") =>
        {
            run_git(
                cwd,
                &[
                    "-c",
                    "user.name=Clanker",
                    "-c",
                    "user.email=clanker@local",
                    "commit",
                    "-m",
                    message,
                ],
                false,
            )
        }
        Err(err) => Err(err),
    }
}

/// Ensures `/_work/` is listed in the repository's `.git/info/exclude` so daemon
/// mailbox and log files under `_work/` never show up as untracked dirty changes.
fn ensure_work_excluded(repo_top: &Path) {
    let Ok(common_raw) = run_git(repo_top, &["rev-parse", "--git-common-dir"], true) else {
        return;
    };
    let common_trimmed = common_raw.trim();
    if common_trimmed.is_empty() {
        return;
    }
    let common = if Path::new(common_trimmed).is_absolute() {
        PathBuf::from(common_trimmed)
    } else {
        repo_top.join(common_trimmed)
    };
    let exclude_path = common.join("info").join("exclude");
    let existing = fs::read_to_string(&exclude_path).unwrap_or_default();
    if existing
        .lines()
        .any(|l| l.trim() == "/_work/" || l.trim() == "_work/")
    {
        return;
    }
    if let Some(parent) = exclude_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let mut updated = existing;
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    updated.push_str("# Clanker worktree scratch\n/_work/\n");
    let _ = fs::write(&exclude_path, updated);
}

/// POSIX-style glob matcher (`*`, `**`, `?`) matching `routine-parser.js:globMatch`.
pub(crate) fn glob_match(file_path: &str, pattern: &str) -> bool {
    let norm_file = file_path.replace('\\', "/");
    let norm_file = norm_file.strip_prefix("./").unwrap_or(&norm_file);
    let norm_pat = pattern.replace('\\', "/");
    let norm_pat = norm_pat.strip_prefix("./").unwrap_or(&norm_pat);
    if norm_pat.is_empty() {
        return false;
    }
    let f: Vec<char> = norm_file.chars().collect();
    let p: Vec<char> = norm_pat.chars().collect();
    glob_match_slice(&f, &p)
}

fn glob_match_slice(f: &[char], p: &[char]) -> bool {
    if p.is_empty() {
        return f.is_empty();
    }
    if p[0] == '*' {
        if p.get(1) == Some(&'*') {
            if p.get(2) == Some(&'/') {
                // `**/` matches zero or more directory segments.
                if glob_match_slice(f, &p[3..]) {
                    return true;
                }
                for (idx, &ch) in f.iter().enumerate() {
                    if ch == '/' && glob_match_slice(&f[idx + 1..], &p[3..]) {
                        return true;
                    }
                }
                return false;
            }
            // `**` matches any characters including `/`.
            let rest = &p[2..];
            for i in 0..=f.len() {
                if glob_match_slice(&f[i..], rest) {
                    return true;
                }
            }
            return false;
        }
        // Single `*` matches any characters except `/`.
        let rest = &p[1..];
        for i in 0..=f.len() {
            if i > 0 && f[i - 1] == '/' {
                break;
            }
            if glob_match_slice(&f[i..], rest) {
                return true;
            }
        }
        return false;
    }
    if f.is_empty() {
        return false;
    }
    if p[0] == '?' {
        if f[0] == '/' {
            return false;
        }
        return glob_match_slice(&f[1..], &p[1..]);
    }
    if f[0] == p[0] {
        glob_match_slice(&f[1..], &p[1..])
    } else {
        false
    }
}

/// Checks changed repo-relative files against optional `allow` and `deny` glob arrays.
pub(crate) fn verify_path_scope(
    files: &[String],
    allow: &[String],
    deny: &[String],
) -> (bool, Vec<String>) {
    let mut violations = Vec::new();
    for raw in files {
        let norm = raw.replace('\\', "/");
        let file = norm.strip_prefix("./").unwrap_or(&norm);
        if file.is_empty() {
            continue;
        }
        if !allow.is_empty() && !allow.iter().any(|pat| glob_match(file, pat)) {
            violations.push(format!("Outside allowlist: {file}"));
            continue;
        }
        if !deny.is_empty() && deny.iter().any(|pat| glob_match(file, pat)) {
            violations.push(format!("Matches denylist: {file}"));
        }
    }
    (violations.is_empty(), violations)
}

/// Single-pass `${VAR}` template expansion matching `routine-parser.js:expandEnvTemplates`.
fn expand_env_templates(
    env_map: &BTreeMap<String, String>,
    vars: &BTreeMap<String, String>,
) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for (k, raw) in env_map {
        let mut expanded = String::with_capacity(raw.len());
        let bytes = raw.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'$' && bytes.get(i + 1) == Some(&b'{') {
                if let Some(rel_end) = raw[i + 2..].find('}') {
                    let name = &raw[i + 2..i + 2 + rel_end];
                    let valid_ident = !name.is_empty()
                        && name
                            .as_bytes()
                            .first()
                            .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
                        && name
                            .as_bytes()
                            .iter()
                            .all(|b| b.is_ascii_alphanumeric() || *b == b'_');
                    if valid_ident {
                        if let Some(val) = vars.get(name) {
                            expanded.push_str(val);
                        } else {
                            expanded.push_str(&raw[i..i + 2 + rel_end + 1]);
                        }
                        i += 2 + rel_end + 1;
                        continue;
                    }
                }
            }
            if let Some(ch) = raw[i..].chars().next() {
                expanded.push(ch);
                i += ch.len_utf8();
            } else {
                break;
            }
        }
        out.insert(k.clone(), expanded);
    }
    out
}

/// Compact summary shape matching `extension.ts:summarizeRun` (used by `clanker-ctl`).
pub fn summarize_run(run: &RoutineRun) -> Value {
    let steps = &run.routine.steps;
    let steps_done = steps
        .iter()
        .filter(|s| {
            run.step_states
                .get(s.id())
                .is_some_and(|st| matches!(st.status, StepStatus::Done | StepStatus::Skipped))
        })
        .count();
    let cur_step = steps.get(run.current_step_index).map(|s| {
        let kind = match s {
            Step::Turn(_) => "turn",
            Step::Split(_) => "split",
            Step::Merge(_) => "merge",
            Step::Gate(_) => "gate",
        };
        format!("{kind}:{}", s.id())
    });
    let lanes: Vec<Value> = run
        .lanes
        .values()
        .map(|l| {
            let mut obj = serde_json::Map::new();
            obj.insert("id".to_owned(), Value::String(l.id.clone()));
            obj.insert(
                "status".to_owned(),
                serde_json::to_value(l.status).unwrap_or(Value::Null),
            );
            if let Some(tool) = l.current_tool.as_deref().filter(|s| !s.is_empty()) {
                obj.insert("tool".to_owned(), Value::String(tool.to_owned()));
            }
            if let Some(branch) = l
                .worktree
                .as_ref()
                .map(|w| w.branch.as_str())
                .filter(|s| !s.is_empty())
            {
                obj.insert("branch".to_owned(), Value::String(branch.to_owned()));
            }
            if !l.changed_files.is_empty() {
                obj.insert("files".to_owned(), json!(l.changed_files.len()));
            }
            if let Some(err) = l.error.as_deref().filter(|s| !s.is_empty()) {
                obj.insert("error".to_owned(), Value::String(err.to_owned()));
            }
            Value::Object(obj)
        })
        .collect();
    let mut out = serde_json::Map::new();
    out.insert("runId".to_owned(), Value::String(run.run_id.clone()));
    out.insert("title".to_owned(), Value::String(run.title.clone()));
    out.insert(
        "status".to_owned(),
        serde_json::to_value(run.status).unwrap_or(Value::Null),
    );
    out.insert(
        "step".to_owned(),
        cur_step.map_or(Value::Null, Value::String),
    );
    out.insert("stepsDone".to_owned(), json!(steps_done));
    out.insert("stepsTotal".to_owned(), json!(steps.len()));
    out.insert(
        "stagingBranch".to_owned(),
        run.staging_branch
            .clone()
            .map_or(Value::Null, Value::String),
    );
    out.insert("lanes".to_owned(), Value::Array(lanes));
    if let Some(conflict) = &run.conflict {
        out.insert(
            "conflict".to_owned(),
            json!({
                "laneId": conflict.lane_id,
                "files": conflict.files,
            }),
        );
    }
    if let Some(err) = run.error.as_deref().filter(|s| !s.is_empty()) {
        out.insert("error".to_owned(), Value::String(err.to_owned()));
    }
    if let Some(reason) = run.end_reason.as_deref().filter(|s| !s.is_empty()) {
        out.insert("endReason".to_owned(), Value::String(reason.to_owned()));
    }
    Value::Object(out)
}

fn atomic_write_json(path: &Path, data: &impl serde::Serialize) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let suffix = auth::random_hex(4).unwrap_or_else(|_| "tmp".to_owned());
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("routine.json");
    let tmp = path.with_file_name(format!("{file_name}.{}.{suffix}.tmp", std::process::id()));
    let mut bytes = serde_json::to_vec_pretty(data)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    bytes.push(b'\n');
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path)
}

fn is_protected_branch(branch: &str) -> bool {
    let lower = branch.trim().to_ascii_lowercase();
    PROTECTED_BRANCHES.contains(&lower.as_str())
}

fn last_n_chars(s: &str, n: usize) -> String {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= n {
        s.to_owned()
    } else {
        chars[chars.len() - n..].iter().collect()
    }
}

/// Resolves `(agent, model)` from a routine lane model spec and defaults.
fn resolve_agent_and_model(
    raw_model: Option<&str>,
    default_agent: Option<&str>,
    default_model: Option<&str>,
    env: &BTreeMap<String, String>,
) -> (String, Option<String>) {
    let cleaned = raw_model
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"));
    let fallback_agent = default_agent
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("claude");
    let fallback_model = default_model
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
        .map(str::to_owned);

    let Some(spec) = cleaned else {
        return (fallback_agent.to_owned(), fallback_model);
    };

    if spec.starts_with("acp:") && spec.len() > 4 {
        return (spec.to_owned(), None);
    }
    if let Some((prefix, rest)) = spec.split_once(':') {
        let prefix_lc = prefix.trim().to_ascii_lowercase();
        let rest_clean = rest.trim();
        let model_opt = (!rest_clean.is_empty() && !rest_clean.eq_ignore_ascii_case("auto"))
            .then(|| rest_clean.to_owned());
        return match prefix_lc.as_str() {
            "claude" | "codex" | "gemini" | "grok" | "copilot" | "acp" => (prefix_lc, model_opt),
            "mock" => {
                if env.contains_key("CLANKER_ACP_COMMAND") {
                    ("acp:mock".to_owned(), model_opt)
                } else {
                    (fallback_agent.to_owned(), model_opt)
                }
            }
            _ => (fallback_agent.to_owned(), Some(spec.to_owned())),
        };
    }

    let lc = spec.to_ascii_lowercase();
    match lc.as_str() {
        "claude" | "codex" | "gemini" | "grok" | "copilot" | "acp" => (lc, None),
        "mock" => {
            if env.contains_key("CLANKER_ACP_COMMAND") {
                ("acp:mock".to_owned(), None)
            } else {
                (fallback_agent.to_owned(), None)
            }
        }
        _ if lc.starts_with("claude-")
            || lc.starts_with("sonnet")
            || lc.starts_with("opus")
            || lc.starts_with("haiku") =>
        {
            ("claude".to_owned(), Some(spec.to_owned()))
        }
        _ if lc.starts_with("gpt-")
            || lc.starts_with("o1")
            || lc.starts_with("o3")
            || lc.starts_with("o4")
            || lc.contains("codex") =>
        {
            ("codex".to_owned(), Some(spec.to_owned()))
        }
        _ if lc.starts_with("gemini-") => ("gemini".to_owned(), Some(spec.to_owned())),
        _ if lc.starts_with("grok-") => ("grok".to_owned(), Some(spec.to_owned())),
        _ => (fallback_agent.to_owned(), Some(spec.to_owned())),
    }
}

/// Only the exact setting gives full access; a missing or unknown one asks.
fn parse_permission_mode(raw: Option<&str>) -> PermissionMode {
    match raw.map(str::trim) {
        Some("fullAccess") => PermissionMode::FullAccess,
        Some("auto") => PermissionMode::Auto,
        _ => PermissionMode::Ask,
    }
}

/// Normalizes Routine JSON before deserializing into `clanker_core::routine_reducer::Routine`
/// (which uses `deny_unknown_fields`). Extracts optional step-level `env` maps on split/merge
/// steps and maps `"worktree": "none"` -> `"shared"`.
fn normalize_routine_value(mut value: Value) -> (Value, HashMap<String, BTreeMap<String, String>>) {
    let mut step_envs: HashMap<String, BTreeMap<String, String>> = HashMap::new();
    let Some(obj) = value.as_object_mut() else {
        return (value, step_envs);
    };
    obj.remove("budget");
    if !obj.contains_key("version") {
        obj.insert("version".to_owned(), json!(1));
    }
    if !obj.contains_key("defaults") || obj.get("defaults").is_some_and(Value::is_null) {
        obj.insert("defaults".to_owned(), json!({}));
    }
    if let Some(steps) = obj.get_mut("steps").and_then(Value::as_array_mut) {
        for step in steps {
            let Some(step_obj) = step.as_object_mut() else {
                continue;
            };
            let kind = step_obj
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let step_id = step_obj
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            if kind == "turn" {
                if step_obj.get("worktree").and_then(Value::as_str) == Some("none") {
                    step_obj.insert("worktree".to_owned(), json!("shared"));
                }
            } else if kind == "split" {
                if let Some(env_val) = step_obj.remove("env") {
                    if let Ok(map) = serde_json::from_value::<BTreeMap<String, String>>(env_val) {
                        step_envs.insert(step_id.clone(), map);
                    }
                }
                if let Some(lanes) = step_obj.get_mut("lanes").and_then(Value::as_array_mut) {
                    for lane in lanes {
                        if let Some(lane_obj) = lane.as_object_mut() {
                            if lane_obj.get("worktree").and_then(Value::as_str) == Some("none") {
                                lane_obj.insert("worktree".to_owned(), json!("shared"));
                            }
                        }
                    }
                }
            } else if kind == "merge" {
                if let Some(env_val) = step_obj.remove("env") {
                    if let Ok(map) = serde_json::from_value::<BTreeMap<String, String>>(env_val) {
                        step_envs.insert(step_id.clone(), map);
                    }
                }
            }
        }
    }
    (value, step_envs)
}

fn find_lane_def<'a>(routine: &'a Routine, step_id: &str, lane_id: &str) -> Option<&'a Lane> {
    let step = routine.steps.iter().find(|s| s.id() == step_id)?;
    match step {
        Step::Turn(lane) if lane.id == lane_id => Some(lane),
        Step::Split(split) => split.lanes.iter().find(|l| l.id == lane_id),
        _ => None,
    }
}

fn is_gate_trusted_on_disk(session_dir: &Path, hash: &str) -> bool {
    let trust_path = session_dir.join("routine-trust.json");
    let Ok(raw) = fs::read_to_string(trust_path) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return false;
    };
    val.get("trusted")
        .and_then(Value::as_array)
        .is_some_and(|arr| arr.iter().any(|v| v.as_str() == Some(hash)))
}

struct ActiveLaneMeta {
    chat_id: String,
    #[allow(dead_code)]
    attempt: u32,
    ctl_token: String,
    workspace_dir: Option<PathBuf>,
    text_buf: String,
    last_error: Option<String>,
}

#[derive(Clone)]
struct LaneLookup {
    run_id: String,
    lane_id: String,
    attempt: u32,
}

struct ManagedRun {
    state: RoutineRun,
    session_dir: PathBuf,
    default_agent: Option<String>,
    default_model: Option<String>,
    permission_mode: Option<String>,
    base_env: BTreeMap<String, String>,
    step_envs: HashMap<String, BTreeMap<String, String>>,
    active_lanes: HashMap<String, ActiveLaneMeta>,
}

struct OrchestratorState {
    runs: HashMap<String, ManagedRun>,
    lane_chats: HashMap<String, LaneLookup>,
    pending_cmds: HashMap<String, LaneLookup>,
    cmd_seq: u64,
    repo_locks: HashMap<PathBuf, Arc<Mutex<()>>>,
    gate_cancels: HashMap<String, Arc<AtomicBool>>,
    in_flight_effects: usize,
    shutting_down: bool,
}

pub struct RoutineOrchestrator {
    hub: Arc<Hub>,
    mux_tx: Sender<MuxInput>,
    ctl: Mutex<Option<Weak<CtlServer>>>,
    inner: Mutex<OrchestratorState>,
    settled_cv: Condvar,
}

impl RoutineOrchestrator {
    pub fn new(hub: Arc<Hub>, mux_tx: Sender<MuxInput>) -> Self {
        Self {
            hub,
            mux_tx,
            ctl: Mutex::new(None),
            inner: Mutex::new(OrchestratorState {
                runs: HashMap::new(),
                lane_chats: HashMap::new(),
                pending_cmds: HashMap::new(),
                cmd_seq: 0,
                repo_locks: HashMap::new(),
                gate_cancels: HashMap::new(),
                in_flight_effects: 0,
                shutting_down: false,
            }),
            settled_cv: Condvar::new(),
        }
    }

    pub fn set_ctl_server(&self, ctl: Weak<CtlServer>) {
        *lock(&self.ctl) = Some(ctl);
    }

    fn ctl_server(&self) -> Option<Arc<CtlServer>> {
        lock(&self.ctl).as_ref().and_then(Weak::upgrade)
    }

    /// Number of active (`Running` / `Pending`) routines or in-flight effect tasks.
    /// Used by `Hub` to prevent idle shutdown or premature drain completion.
    pub fn active_run_count(&self) -> usize {
        let st = lock(&self.inner);
        let active_runs = st
            .runs
            .values()
            .filter(|m| matches!(m.state.status, RunStatus::Running | RunStatus::Pending))
            .count();
        active_runs.max(usize::from(st.in_flight_effects > 0))
    }

    pub fn shutdown(&self) {
        let cancels: Vec<Arc<AtomicBool>> = {
            let mut st = lock(&self.inner);
            st.shutting_down = true;
            st.gate_cancels.drain().map(|(_, c)| c).collect()
        };
        for c in cancels {
            c.store(true, Ordering::SeqCst);
        }
        self.settled_cv.notify_all();
    }

    /// Creates and starts a new daemon-orchestrated routine run.
    pub fn start_run(self: &Arc<Self>, params: RoutineStartParams) -> Result<RoutineRun, String> {
        let session_dir = params.session_dir.trim();
        if session_dir.is_empty() {
            return Err("sessionDir is required to start a routine.".to_owned());
        }
        let parent_chat_id = params.parent_chat_id.trim();
        if parent_chat_id.is_empty() {
            return Err("parentChatId is required to start a routine.".to_owned());
        }
        let (normalized, step_envs) = normalize_routine_value(params.routine);
        let routine: Routine = serde_json::from_value(normalized)
            .map_err(|err| format!("invalid Routine v1 IR: {err}"))?;

        if let Some(branch) = routine.staging_branch.as_deref() {
            if is_protected_branch(branch) {
                return Err(format!(
                    "Staging branch cannot be a protected branch (\"{branch}\")."
                ));
            }
        }

        let run_id = params
            .run_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| {
                let short = auth::random_hex(4).unwrap_or_else(|_| "0000".to_owned());
                let slug = slug_id(&routine.id, "run");
                let prefix: String = slug.chars().take(24).collect();
                format!("rtn_{prefix}_{short}")
            });

        let session_path = PathBuf::from(session_dir);
        let mut initial = create_run_state(
            run_id.clone(),
            routine,
            parent_chat_id.to_owned(),
            RunOptions {
                project_id: params
                    .project_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned),
                repo_root: params
                    .repo_root
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned),
                gate_trust_approved: params.gate_trust_approved,
                now: now_timestamp(),
            },
        );

        if let Some(hash) = initial.gate_trust_hash.as_deref() {
            if !initial.gate_trust_approved && is_gate_trusted_on_disk(&session_path, hash) {
                initial.gate_trust_approved = true;
            }
        }

        {
            let mut st = lock(&self.inner);
            if st.runs.contains_key(&run_id) {
                return Err(format!("Routine run \"{run_id}\" already exists."));
            }
            st.runs.insert(
                run_id.clone(),
                ManagedRun {
                    state: initial,
                    session_dir: session_path,
                    default_agent: params.default_agent,
                    default_model: params.default_model,
                    permission_mode: params.permission_mode,
                    base_env: params.env,
                    step_envs,
                    active_lanes: HashMap::new(),
                },
            );
        }

        self.dispatch_event(
            &run_id,
            RoutineEvent {
                now: now_timestamp(),
                kind: EventKind::Start,
            },
        )?
        .ok_or_else(|| format!("Routine run \"{run_id}\" disappeared during start."))
    }

    /// Returns an in-memory routine run by `run_id`.
    pub fn get_run(&self, run_id: &str) -> Option<RoutineRun> {
        lock(&self.inner).runs.get(run_id).map(|m| m.state.clone())
    }

    /// Returns the active (non-terminal) routine run for `parent_chat_id`, if any.
    pub fn active_run_for_chat(&self, parent_chat_id: &str) -> Option<RoutineRun> {
        let st = lock(&self.inner);
        st.runs
            .values()
            .find(|m| m.state.parent_chat_id == parent_chat_id && !m.state.status.is_terminal())
            .map(|m| m.state.clone())
    }

    /// Lists in-memory runs (and optionally persisted disk runs from `params.session_dir`),
    /// filtered by `parent_chat_id`, `project_id`, and `active_only`, sorted by `updated_at` desc.
    pub fn list_runs(&self, params: &RoutineListParams) -> Vec<RoutineRun> {
        let mut by_id: HashMap<String, RoutineRun> = {
            let st = lock(&self.inner);
            st.runs
                .iter()
                .map(|(k, v)| (k.clone(), v.state.clone()))
                .collect()
        };

        if let Some(dir) = params
            .session_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let routines_dir = Path::new(dir).join("routines");
            if let Ok(entries) = fs::read_dir(routines_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.extension().and_then(|s| s.to_str()) != Some("json") {
                        continue;
                    }
                    let Ok(raw) = fs::read_to_string(&path) else {
                        continue;
                    };
                    let Ok(run) = serde_json::from_str::<RoutineRun>(&raw) else {
                        continue;
                    };
                    by_id.entry(run.run_id.clone()).or_insert(run);
                }
            }
        }

        let mut runs: Vec<RoutineRun> = by_id
            .into_values()
            .filter(|r| {
                if let Some(cid) = params.parent_chat_id.as_deref().filter(|s| !s.is_empty()) {
                    if r.parent_chat_id != cid {
                        return false;
                    }
                }
                if let Some(pid) = params.project_id.as_deref().filter(|s| !s.is_empty()) {
                    if r.project_id.as_deref() != Some(pid) {
                        return false;
                    }
                }
                !(params.active_only && r.status.is_terminal())
            })
            .collect();
        runs.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        runs
    }

    /// Blocks until `run_id` leaves `RunStatus::Running` (settled) or `timeout` expires.
    pub fn wait_for_settled(
        &self,
        run_id: &str,
        timeout: Duration,
    ) -> Result<Option<RoutineRun>, String> {
        let deadline = Instant::now() + timeout;
        let mut st = lock(&self.inner);
        loop {
            if st.shutting_down {
                return Ok(st.runs.get(run_id).map(|m| m.state.clone()));
            }
            match st.runs.get(run_id) {
                None => return Ok(None),
                Some(managed) if managed.state.status != RunStatus::Running => {
                    return Ok(Some(managed.state.clone()));
                }
                Some(_) => {}
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(format!(
                    "Routine {run_id} did not settle within {}ms.",
                    timeout.as_millis()
                ));
            }
            let remaining = deadline.saturating_duration_since(now);
            let (guard, _) = self
                .settled_cv
                .wait_timeout(st, remaining)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            st = guard;
        }
    }

    /// Applies one `RoutineEvent` through `reduce_routine`, persists, notifies UI,
    /// and dispatches all resulting side-effects asynchronously.
    pub fn dispatch_event(
        self: &Arc<Self>,
        run_id: &str,
        mut event: RoutineEvent,
    ) -> Result<Option<RoutineRun>, String> {
        if matches!(event.now, Timestamp::Millis(0)) {
            event.now = now_timestamp();
        }
        let (next_state, effects, session_dir, settled) = {
            let mut st = lock(&self.inner);
            let Some(managed) = st.runs.get_mut(run_id) else {
                return Ok(None);
            };
            let transition = reduce_routine(&managed.state, event.clone());
            managed.state = transition.state.clone();
            let settled = managed.state.status != RunStatus::Running;
            (
                transition.state,
                transition.effects,
                managed.session_dir.clone(),
                settled,
            )
        };

        if settled {
            self.settled_cv.notify_all();
        }

        for effect in effects {
            match effect {
                Effect::Persist { .. } => {
                    let file_path = session_dir.join("routines").join(format!("{run_id}.json"));
                    if let Err(err) = atomic_write_json(&file_path, &next_state) {
                        clanker_core::log_line!(
                            "clankerd: failed to persist routine {} to {}: {err}",
                            run_id,
                            file_path.display()
                        );
                    }
                }
                Effect::NotifyUi { .. } => {
                    let run_val = serde_json::to_value(&next_state).unwrap_or(Value::Null);
                    let event_val = serde_json::to_value(&event).unwrap_or(Value::Null);
                    self.hub.broadcast_notification(
                        Some(next_state.parent_chat_id.clone()),
                        METHOD_ROUTINE_UPDATE,
                        json!({
                            "run": run_val,
                            "event": event_val,
                        }),
                    );
                }
                Effect::StopActiveLanes { run_id } => {
                    self.handle_stop_active_lanes(&run_id);
                }
                async_effect => {
                    self.spawn_effect(async_effect);
                }
            }
        }

        Ok(Some(next_state))
    }

    /// Called by `Hub::route_outbound` for every `StreamEvent` on any chat.
    /// Fast-paths out immediately if `chat_id` is not a managed routine lane.
    pub fn on_stream_event(self: &Arc<Self>, chat_id: &str, event: &StreamEvent) {
        enum Action {
            None,
            ToolProgress {
                run_id: String,
                lane_id: String,
                attempt: u32,
                tool: Option<String>,
            },
            TurnFinished {
                run_id: String,
                lane_id: String,
                attempt: u32,
                ctl_token: String,
                workspace_dir: Option<PathBuf>,
                clean: bool,
                summary: String,
                error: Option<String>,
            },
        }

        let action = {
            let mut st = lock(&self.inner);
            let Some(lookup) = st.lane_chats.get(chat_id).cloned() else {
                return;
            };
            match event {
                StreamEvent::ToolStart(payload) => {
                    let tool = (!payload.name.is_empty())
                        .then(|| payload.name.clone())
                        .or_else(|| payload.title.clone())
                        .filter(|s| !s.is_empty());
                    Action::ToolProgress {
                        run_id: lookup.run_id,
                        lane_id: lookup.lane_id,
                        attempt: lookup.attempt,
                        tool,
                    }
                }
                StreamEvent::Delta { text, .. } => {
                    if let Some(managed) = st.runs.get_mut(&lookup.run_id) {
                        if let Some(meta) = managed.active_lanes.get_mut(&lookup.lane_id) {
                            if meta.chat_id == chat_id {
                                meta.text_buf.push_str(text);
                                if meta.text_buf.len() > MAX_LANE_SUMMARY_BYTES {
                                    let cut = meta.text_buf.len() - MAX_LANE_SUMMARY_BYTES;
                                    let mut idx = cut;
                                    while idx < meta.text_buf.len()
                                        && !meta.text_buf.is_char_boundary(idx)
                                    {
                                        idx += 1;
                                    }
                                    meta.text_buf.drain(..idx);
                                }
                            }
                        }
                    }
                    Action::None
                }
                StreamEvent::Error { message, .. } => {
                    if let Some(managed) = st.runs.get_mut(&lookup.run_id) {
                        if let Some(meta) = managed.active_lanes.get_mut(&lookup.lane_id) {
                            if meta.chat_id == chat_id {
                                meta.last_error = Some(message.clone());
                            }
                        }
                    }
                    Action::None
                }
                StreamEvent::UpstreamError { detail, .. } => {
                    if let Some(managed) = st.runs.get_mut(&lookup.run_id) {
                        if let Some(meta) = managed.active_lanes.get_mut(&lookup.lane_id) {
                            if meta.chat_id == chat_id {
                                meta.last_error = Some(detail.clone());
                            }
                        }
                    }
                    Action::None
                }
                StreamEvent::BinaryMissing { agent, .. } => {
                    if let Some(managed) = st.runs.get_mut(&lookup.run_id) {
                        if let Some(meta) = managed.active_lanes.get_mut(&lookup.lane_id) {
                            if meta.chat_id == chat_id {
                                meta.last_error = Some(format!("CLI binary missing for {agent}"));
                            }
                        }
                    }
                    Action::None
                }
                StreamEvent::TurnComplete(payload) => {
                    st.lane_chats.remove(chat_id);
                    let meta = st
                        .runs
                        .get_mut(&lookup.run_id)
                        .and_then(|m| m.active_lanes.remove(&lookup.lane_id));
                    let Some(meta) = meta else {
                        return;
                    };
                    let clean = is_clean_turn_complete(payload, meta.last_error.as_deref());
                    let summary_trimmed = meta.text_buf.trim();
                    let summary = if summary_trimmed.is_empty() {
                        "Completed.".to_owned()
                    } else {
                        summary_trimmed.chars().take(240).collect()
                    };
                    let error = if clean {
                        None
                    } else {
                        Some(
                            meta.last_error
                                .unwrap_or_else(|| format_turn_failure(payload)),
                        )
                    };
                    Action::TurnFinished {
                        run_id: lookup.run_id,
                        lane_id: lookup.lane_id,
                        attempt: lookup.attempt,
                        ctl_token: meta.ctl_token,
                        workspace_dir: meta.workspace_dir,
                        clean,
                        summary,
                        error,
                    }
                }
                _ => Action::None,
            }
        };

        match action {
            Action::None => {}
            Action::ToolProgress {
                run_id,
                lane_id,
                attempt,
                tool,
            } => {
                let this = Arc::clone(self);
                let _ = thread::Builder::new()
                    .name("clankerd-rtn-ev".into())
                    .spawn(move || {
                        let _ = this.dispatch_event(
                            &run_id,
                            RoutineEvent {
                                now: now_timestamp(),
                                kind: EventKind::LaneToolProgress {
                                    lane_id,
                                    tool,
                                    attempt: Some(attempt),
                                },
                            },
                        );
                    });
            }
            Action::TurnFinished {
                run_id,
                lane_id,
                attempt,
                ctl_token,
                workspace_dir,
                clean,
                summary,
                error,
            } => {
                if let Some(ctl) = self.ctl_server() {
                    ctl.revoke_token(&ctl_token);
                }
                let this = Arc::clone(self);
                let _ = thread::Builder::new()
                    .name("clankerd-rtn-done".into())
                    .spawn(move || {
                        let kind = if clean {
                            let head_commit = workspace_dir
                                .as_deref()
                                .and_then(|dir| run_git(dir, &["rev-parse", "HEAD"], true).ok())
                                .map(|s| s.trim().to_owned())
                                .filter(|s| !s.is_empty());
                            EventKind::LaneTurnDone {
                                lane_id,
                                summary: Some(summary),
                                head_commit,
                                attempt: Some(attempt),
                            }
                        } else {
                            EventKind::LaneTurnFailed {
                                lane_id,
                                error,
                                no_retry: false,
                                attempt: Some(attempt),
                            }
                        };
                        let _ = this.dispatch_event(
                            &run_id,
                            RoutineEvent {
                                now: now_timestamp(),
                                kind,
                            },
                        );
                    });
            }
        }
    }

    /// Called by `Hub::route_outbound` when the multiplexer answers a `clankerd-rtn:<seq>`
    /// command frame. Consumes the reply and fails the lane if `ok == false`.
    pub fn on_dispatch_response(self: &Arc<Self>, cmd_id: &str, ok: bool, error: Option<RpcError>) {
        let lookup = {
            let mut st = lock(&self.inner);
            st.pending_cmds.remove(cmd_id)
        };
        if ok {
            return;
        }
        let Some(lookup) = lookup else {
            return;
        };
        let ctl_token = {
            let mut st = lock(&self.inner);
            let tok = st
                .runs
                .get_mut(&lookup.run_id)
                .and_then(|m| m.active_lanes.remove(&lookup.lane_id))
                .map(|meta| {
                    st.lane_chats.remove(&meta.chat_id);
                    meta.ctl_token
                });
            tok
        };
        if let Some(tok) = ctl_token {
            if let Some(ctl) = self.ctl_server() {
                ctl.revoke_token(&tok);
            }
        }
        let err_msg = error
            .map(|e| format!("{}: {}", e.code, e.message))
            .unwrap_or_else(|| "Routine lane turn failed to start.".to_owned());
        let this = Arc::clone(self);
        let _ = thread::Builder::new()
            .name("clankerd-rtn-err".into())
            .spawn(move || {
                let _ = this.dispatch_event(
                    &lookup.run_id,
                    RoutineEvent {
                        now: now_timestamp(),
                        kind: EventKind::LaneTurnFailed {
                            lane_id: lookup.lane_id,
                            error: Some(err_msg),
                            no_retry: false,
                            attempt: Some(lookup.attempt),
                        },
                    },
                );
            });
    }

    fn repo_lock(&self, repo_top: &Path) -> Arc<Mutex<()>> {
        let key = fs::canonicalize(repo_top).unwrap_or_else(|_| repo_top.to_path_buf());
        let mut st = lock(&self.inner);
        Arc::clone(
            st.repo_locks
                .entry(key)
                .or_insert_with(|| Arc::new(Mutex::new(()))),
        )
    }

    fn spawn_effect(self: &Arc<Self>, effect: Effect) {
        {
            let mut st = lock(&self.inner);
            if st.shutting_down {
                return;
            }
            st.in_flight_effects += 1;
        }
        let this = Arc::clone(self);
        let spawned = thread::Builder::new()
            .name("clankerd-rtn-eff".into())
            .spawn(move || {
                struct EffectGuard(Arc<RoutineOrchestrator>);
                impl Drop for EffectGuard {
                    fn drop(&mut self) {
                        let mut st = lock(&self.0.inner);
                        st.in_flight_effects = st.in_flight_effects.saturating_sub(1);
                    }
                }
                let _guard = EffectGuard(Arc::clone(&this));
                this.execute_effect(effect);
            });
        if let Err(err) = spawned {
            clanker_core::log_line!("clankerd: cannot spawn routine effect thread: {err}");
            let mut st = lock(&self.inner);
            st.in_flight_effects = st.in_flight_effects.saturating_sub(1);
        }
    }

    fn execute_effect(self: &Arc<Self>, effect: Effect) {
        match effect {
            Effect::CreateStagingWorktree { run_id } => {
                if let Err(err) = self.handle_create_staging(&run_id) {
                    let _ = self.dispatch_event(
                        &run_id,
                        RoutineEvent {
                            now: now_timestamp(),
                            kind: EventKind::StagingReady {
                                worktree: None,
                                error: Some(err),
                            },
                        },
                    );
                }
            }
            Effect::CreateLaneWorktree {
                run_id,
                step_id,
                lane_id,
            } => {
                if let Err(err) = self.handle_create_lane_worktree(&run_id, &step_id, &lane_id) {
                    let _ = self.dispatch_event(
                        &run_id,
                        RoutineEvent {
                            now: now_timestamp(),
                            kind: EventKind::LaneWorktreeReady {
                                lane_id,
                                worktree: None,
                                error: Some(err),
                                attempt: None,
                            },
                        },
                    );
                }
            }
            Effect::DispatchTurn {
                run_id,
                step_id,
                lane_id,
            } => {
                if let Err(err) = self.handle_dispatch_turn(&run_id, &step_id, &lane_id) {
                    let _ = self.dispatch_event(
                        &run_id,
                        RoutineEvent {
                            now: now_timestamp(),
                            kind: EventKind::LaneTurnFailed {
                                lane_id,
                                error: Some(err),
                                no_retry: false,
                                attempt: None,
                            },
                        },
                    );
                }
            }
            Effect::VerifyLaneFiles {
                run_id,
                step_id,
                lane_id,
            } => {
                if let Err(err) = self.handle_verify_lane_files(&run_id, &step_id, &lane_id) {
                    let _ = self.dispatch_event(
                        &run_id,
                        RoutineEvent {
                            now: now_timestamp(),
                            kind: EventKind::LaneFilesVerified {
                                lane_id,
                                ok: false,
                                changed_files: Vec::new(),
                                violations: Vec::new(),
                                head_commit: None,
                                error: Some(err),
                                attempt: None,
                            },
                        },
                    );
                }
            }
            Effect::MergeLanes {
                run_id,
                step_id,
                lane_ids,
            } => {
                if let Err(err) = self.handle_merge_lanes(&run_id, &step_id, &lane_ids) {
                    let _ = self.dispatch_event(
                        &run_id,
                        RoutineEvent {
                            now: now_timestamp(),
                            kind: EventKind::MergeResult {
                                step_id,
                                ok: false,
                                merged_lanes: Vec::new(),
                                conflict: None,
                                error: Some(err),
                            },
                        },
                    );
                }
            }
            Effect::RunGate { run_id, step_id } => {
                if let Err(err) = self.handle_run_gate(&run_id, &step_id) {
                    let _ = self.dispatch_event(
                        &run_id,
                        RoutineEvent {
                            now: now_timestamp(),
                            kind: EventKind::GateResult {
                                step_id,
                                ok: false,
                                results: Vec::new(),
                                error: Some(err),
                            },
                        },
                    );
                }
            }
            Effect::StopActiveLanes { run_id } => {
                self.handle_stop_active_lanes(&run_id);
            }
            Effect::Persist { .. } | Effect::NotifyUi { .. } => {}
        }
    }

    fn worktree_parent_dir(
        repo_top: &Path,
        session_dir: &Path,
        base_env: &BTreeMap<String, String>,
    ) -> PathBuf {
        let repo_name = repo_top
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("repo");
        let repo_slug = slug_id(repo_name, "repo");
        if let Some(custom) = base_env
            .get("CLANKER_WORKTREES")
            .cloned()
            .or_else(|| std::env::var("CLANKER_WORKTREES").ok())
            .filter(|s| !s.trim().is_empty())
        {
            return PathBuf::from(custom).join(repo_slug);
        }
        if let Some(parent) = repo_top.parent() {
            let parent_str = parent.to_string_lossy().to_ascii_lowercase();
            let is_synced = parent_str.contains("/nextcloud/")
                || parent_str.contains("/onedrive/")
                || parent_str.contains("/dropbox/")
                || parent_str.contains("\\nextcloud\\")
                || parent_str.contains("\\onedrive\\")
                || parent_str.contains("\\dropbox\\");
            if !is_synced {
                return parent.join(".clanker-worktrees").join(repo_slug);
            }
        }
        session_dir.join("worktrees").join(repo_slug)
    }

    fn create_managed_worktree(
        &self,
        repo_root: &Path,
        session_dir: &Path,
        base_env: &BTreeMap<String, String>,
        base_ref: &str,
        requested_branch: &str,
        slug_hint: &str,
    ) -> Result<WorktreeRef, String> {
        let repo_top = PathBuf::from(
            run_git(repo_root, &["rev-parse", "--show-toplevel"], true)?
                .trim()
                .to_owned(),
        );
        let lock_arc = self.repo_lock(&repo_top);
        let _repo_guard = lock(&lock_arc);

        let base_commit = run_git(
            &repo_top,
            &["rev-parse", "--verify", &format!("{base_ref}^{{commit}}")],
            true,
        )?
        .trim()
        .to_owned();

        let parent = Self::worktree_parent_dir(&repo_top, session_dir, base_env);
        fs::create_dir_all(&parent).map_err(|err| {
            format!(
                "failed to create worktree directory {}: {err}",
                parent.display()
            )
        })?;

        let stem = slug_id(slug_hint, "wt");
        let mut slug = stem.clone();
        let mut branch = requested_branch.trim().to_owned();
        let mut n = 1u32;
        while parent.join(&slug).exists()
            || run_git(
                &repo_top,
                &[
                    "rev-parse",
                    "--verify",
                    "--quiet",
                    &format!("refs/heads/{branch}"),
                ],
                true,
            )
            .is_ok()
        {
            slug = format!("{stem}-{n}");
            branch = format!("{}-{n}", requested_branch.trim());
            n += 1;
        }

        let target = parent.join(&slug);
        let target_str = target.to_string_lossy().into_owned();
        run_git(
            &repo_top,
            &["worktree", "add", "-b", &branch, &target_str, &base_commit],
            false,
        )?;
        ensure_work_excluded(&repo_top);

        Ok(WorktreeRef {
            path: target_str,
            branch,
            base: Some(base_ref.to_owned()),
            base_commit: Some(base_commit),
            repo_root: Some(repo_top.to_string_lossy().into_owned()),
            managed: Some(true),
        })
    }

    fn handle_create_staging(self: &Arc<Self>, run_id: &str) -> Result<(), String> {
        let (repo_root, session_dir, base_env, base_branch, staging_branch, routine_id) = {
            let st = lock(&self.inner);
            let Some(m) = st.runs.get(run_id) else {
                return Ok(());
            };
            (
                m.state.repo_root.clone(),
                m.session_dir.clone(),
                m.base_env.clone(),
                m.state.routine.base_branch.clone(),
                m.state.routine.staging_branch.clone(),
                m.state.routine_id.clone(),
            )
        };

        let Some(repo_root_str) = repo_root.filter(|s| !s.trim().is_empty()) else {
            let _ = self.dispatch_event(
                run_id,
                RoutineEvent {
                    now: now_timestamp(),
                    kind: EventKind::StagingReady {
                        worktree: None,
                        error: None,
                    },
                },
            );
            return Ok(());
        };

        let repo_path = Path::new(&repo_root_str);
        if run_git(repo_path, &["rev-parse", "--show-toplevel"], true).is_err() {
            let _ = self.dispatch_event(
                run_id,
                RoutineEvent {
                    now: now_timestamp(),
                    kind: EventKind::StagingReady {
                        worktree: None,
                        error: None,
                    },
                },
            );
            return Ok(());
        }

        let base = base_branch
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("HEAD");
        let branch = staging_branch
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                let slug: String = slug_id(&routine_id, "run").chars().take(24).collect();
                format!("clanker/routine-{slug}-{}", last_n_chars(run_id, 6))
            });
        if is_protected_branch(&branch) {
            return Err(format!(
                "Refusing to use protected branch \"{branch}\" as staging trunk."
            ));
        }

        let slug_hint = format!("routine-{routine_id}-{}", last_n_chars(run_id, 6));
        let wt = self.create_managed_worktree(
            repo_path,
            &session_dir,
            &base_env,
            base,
            &branch,
            &slug_hint,
        )?;

        let _ = self.dispatch_event(
            run_id,
            RoutineEvent {
                now: now_timestamp(),
                kind: EventKind::StagingReady {
                    worktree: Some(wt),
                    error: None,
                },
            },
        );
        Ok(())
    }

    fn handle_create_lane_worktree(
        self: &Arc<Self>,
        run_id: &str,
        step_id: &str,
        lane_id: &str,
    ) -> Result<(), String> {
        let (
            repo_root,
            session_dir,
            base_env,
            staging_wt,
            base_branch,
            lane_mode,
            attempt,
            routine_id,
        ) = {
            let st = lock(&self.inner);
            let Some(m) = st.runs.get(run_id) else {
                return Ok(());
            };
            let lane_state = m.state.lanes.get(lane_id);
            let attempt = lane_state.map(|l| l.attempts).unwrap_or(1);
            let lane_mode =
                find_lane_def(&m.state.routine, step_id, lane_id).and_then(|l| l.worktree);
            (
                m.state.repo_root.clone(),
                m.session_dir.clone(),
                m.base_env.clone(),
                m.state.staging_worktree.clone(),
                m.state.routine.base_branch.clone(),
                lane_mode,
                attempt,
                m.state.routine_id.clone(),
            )
        };

        let Some(repo_root_str) = repo_root.filter(|s| !s.trim().is_empty()) else {
            let _ = self.dispatch_event(
                run_id,
                RoutineEvent {
                    now: now_timestamp(),
                    kind: EventKind::LaneWorktreeReady {
                        lane_id: lane_id.to_owned(),
                        worktree: None,
                        error: None,
                        attempt: Some(attempt),
                    },
                },
            );
            return Ok(());
        };

        let repo_path = Path::new(&repo_root_str);
        if lane_mode == Some(WorktreeMode::Shared)
            || run_git(repo_path, &["rev-parse", "--show-toplevel"], true).is_err()
        {
            let _ = self.dispatch_event(
                run_id,
                RoutineEvent {
                    now: now_timestamp(),
                    kind: EventKind::LaneWorktreeReady {
                        lane_id: lane_id.to_owned(),
                        worktree: staging_wt,
                        error: None,
                        attempt: Some(attempt),
                    },
                },
            );
            return Ok(());
        }

        let base_ref = staging_wt
            .as_ref()
            .map(|w| w.branch.as_str())
            .filter(|s| !s.is_empty())
            .or_else(|| base_branch.as_deref().filter(|s| !s.is_empty()))
            .unwrap_or("HEAD");
        let lane_slug: String = slug_id(lane_id, "lane").chars().take(24).collect();
        let lane_branch = format!("clanker/rtn-{}-{lane_slug}", last_n_chars(run_id, 6));
        let slug_hint = format!("{routine_id}-{lane_id}-{}", last_n_chars(run_id, 6));
        let wt = self.create_managed_worktree(
            repo_path,
            &session_dir,
            &base_env,
            base_ref,
            &lane_branch,
            &slug_hint,
        )?;

        let _ = self.dispatch_event(
            run_id,
            RoutineEvent {
                now: now_timestamp(),
                kind: EventKind::LaneWorktreeReady {
                    lane_id: lane_id.to_owned(),
                    worktree: Some(wt),
                    error: None,
                    attempt: Some(attempt),
                },
            },
        );
        Ok(())
    }

    fn build_run_env(
        &self,
        managed: &ManagedRun,
        step_id: &str,
        lane: Option<&Lane>,
        gate_env: Option<&BTreeMap<String, String>>,
        workspace_dir: &str,
    ) -> BTreeMap<String, String> {
        let home = std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .unwrap_or_default();
        let mut vars = BTreeMap::new();
        vars.insert("HOME".to_owned(), home);
        vars.insert(
            "REPO".to_owned(),
            managed.state.repo_root.clone().unwrap_or_default(),
        );
        vars.insert("WORKTREE".to_owned(), workspace_dir.to_owned());
        vars.insert(
            "LANE".to_owned(),
            lane.map(|l| l.id.clone())
                .unwrap_or_else(|| step_id.to_owned()),
        );
        vars.insert("STEP".to_owned(), step_id.to_owned());
        vars.insert("RUN_ID".to_owned(), managed.state.run_id.clone());
        vars.insert(
            "CARGO_TARGET_DIR".to_owned(),
            managed
                .base_env
                .get("CARGO_TARGET_DIR")
                .cloned()
                .or_else(|| std::env::var("CARGO_TARGET_DIR").ok())
                .unwrap_or_default(),
        );

        let mut merged = managed.base_env.clone();
        if let Some(defaults_env) = managed.state.routine.defaults.env.as_ref() {
            let expanded = expand_env_templates(defaults_env, &vars);
            if let Some(ctd) = expanded.get("CARGO_TARGET_DIR").filter(|s| !s.is_empty()) {
                vars.insert("CARGO_TARGET_DIR".to_owned(), ctd.clone());
            }
            merged.extend(expanded);
        }
        if let Some(step_env) = managed.step_envs.get(step_id) {
            let expanded = expand_env_templates(step_env, &vars);
            if let Some(ctd) = expanded.get("CARGO_TARGET_DIR").filter(|s| !s.is_empty()) {
                vars.insert("CARGO_TARGET_DIR".to_owned(), ctd.clone());
            }
            merged.extend(expanded);
        }
        if let Some(g_env) = gate_env {
            let expanded = expand_env_templates(g_env, &vars);
            merged.extend(expanded);
        }
        if let Some(l_env) = lane.and_then(|l| l.env.as_ref()) {
            let expanded = expand_env_templates(l_env, &vars);
            merged.extend(expanded);
        }
        merged
    }

    fn handle_dispatch_turn(
        self: &Arc<Self>,
        run_id: &str,
        step_id: &str,
        lane_id: &str,
    ) -> Result<(), String> {
        let (
            lane_def,
            attempt,
            workspace_dir,
            project_id,
            repo_root,
            default_agent,
            default_model,
            permission_mode,
            mut env,
            routine_default_model,
        ) = {
            let st = lock(&self.inner);
            let Some(m) = st.runs.get(run_id) else {
                return Ok(());
            };
            if m.state.status != RunStatus::Running {
                return Ok(());
            }
            let Some(lane_state) = m.state.lanes.get(lane_id) else {
                return Err(format!("Missing lane state ({step_id}/{lane_id})."));
            };
            let Some(lane_def) = find_lane_def(&m.state.routine, step_id, lane_id).cloned() else {
                return Err(format!("Missing lane definition ({step_id}/{lane_id})."));
            };
            let ws = lane_state
                .worktree
                .as_ref()
                .map(|w| w.path.clone())
                .or_else(|| m.state.staging_worktree.as_ref().map(|w| w.path.clone()))
                .or_else(|| m.state.repo_root.clone())
                .unwrap_or_else(|| m.session_dir.to_string_lossy().into_owned());
            let env = self.build_run_env(m, step_id, Some(&lane_def), None, &ws);
            (
                lane_def,
                lane_state.attempts,
                ws,
                m.state.project_id.clone(),
                m.state.repo_root.clone(),
                m.default_agent.clone(),
                m.default_model.clone(),
                m.permission_mode.clone(),
                env,
                m.state.routine.defaults.model.clone(),
            )
        };

        let lane_chat_id = format!("rtn_{run_id}_{lane_id}_a{attempt}");

        // Issue a scoped worker ctl token so the lane can query status/worktrees/git
        // while being blocked from WORKER_FORBIDDEN_OPS.
        let issued = self.ctl_server().and_then(|ctl| {
            ctl.issue_token(CtlIssueTokenParams {
                chat_id: lane_chat_id.clone(),
                project_id,
                repo_root,
                workspace_dir: Some(workspace_dir.clone()),
                is_worker: true,
            })
            .ok()
        });
        // Without a token the lane still runs; it just cannot ask Clanker anything.
        let ctl_token = match issued {
            Some(issued) => {
                env.extend(issued.env);
                issued.token
            }
            None => String::new(),
        };

        let raw_model = lane_def
            .model
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                routine_default_model
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
            });
        let (agent, model) = resolve_agent_and_model(
            raw_model,
            default_agent.as_deref(),
            default_model.as_deref(),
            &env,
        );

        let binary_path = env
            .get("CLANKER_BINARY_PATH")
            .cloned()
            .or_else(|| {
                let key = match agent.as_str() {
                    "claude" => "CLANKER_CLAUDE_BIN",
                    "codex" => "CLANKER_CODEX_BIN",
                    "gemini" => "CLANKER_GEMINI_BIN",
                    "grok" => "CLANKER_GROK_BIN",
                    "copilot" => "CLANKER_COPILOT_BIN",
                    _ => "",
                };
                if key.is_empty() {
                    None
                } else {
                    env.get(key).cloned()
                }
            })
            .filter(|s| !s.trim().is_empty());

        let is_acp = agent == "acp" || agent.starts_with("acp:");
        let acp_command = is_acp
            .then(|| env.get("CLANKER_ACP_COMMAND").cloned())
            .flatten()
            .filter(|s| !s.trim().is_empty());
        let acp_client_capabilities = is_acp.then_some(AcpClientCapabilities {
            fs: AcpFsCapabilities {
                read_text_file: true,
                write_text_file: true,
            },
            terminal: true,
        });

        let start_cmd = StartTurnCommand {
            agent,
            prompt: lane_def.prompt.clone(),
            cwd: workspace_dir.clone(),
            attachments: Vec::new(),
            attachments_dir: None,
            knowledge_dirs: Vec::new(),
            model,
            effort: None,
            resume: None,
            fresh_prompt: None,
            permission_mode: Some(parse_permission_mode(permission_mode.as_deref())),
            interactive: Some(false),
            plan_mode: Some(false),
            session_name: None,
            compact: None,
            auto_compact: None,
            keep_agy_warm: None,
            agy_idle_ms: None,
            codex_idle_ms: None,
            prompt_reactions: Some(false),
            codex_command: None,
            codex_command_args: Vec::new(),
            acp_command,
            acp_command_args: Vec::new(),
            acp_client_capabilities,
            attempt: Some(attempt),
            account_id: None,
            env,
            binary_path,
            agy_home: None,
            session_dir: None,
            workspace_roots: Some(vec![workspace_dir.clone()]),
        };

        let (cmd_id, turn_id) = {
            let mut st = lock(&self.inner);
            let Some(m) = st.runs.get_mut(run_id) else {
                if let Some(ctl) = self.ctl_server() {
                    ctl.revoke_token(&ctl_token);
                }
                return Ok(());
            };
            if m.state.status != RunStatus::Running {
                if let Some(ctl) = self.ctl_server() {
                    ctl.revoke_token(&ctl_token);
                }
                return Ok(());
            }
            m.active_lanes.insert(
                lane_id.to_owned(),
                ActiveLaneMeta {
                    chat_id: lane_chat_id.clone(),
                    attempt,
                    ctl_token: ctl_token.clone(),
                    workspace_dir: Some(PathBuf::from(&workspace_dir)),
                    text_buf: String::new(),
                    last_error: None,
                },
            );
            st.cmd_seq += 1;
            let seq = st.cmd_seq;
            let cmd_id = format!("{ROUTINE_CMD_ID_PREFIX}{seq}");
            let turn_id = format!("rtn-turn-{seq}");
            let lookup = LaneLookup {
                run_id: run_id.to_owned(),
                lane_id: lane_id.to_owned(),
                attempt,
            };
            st.lane_chats.insert(lane_chat_id.clone(), lookup.clone());
            st.pending_cmds.insert(cmd_id.clone(), lookup);
            (cmd_id, turn_id)
        };

        let _ = self.dispatch_event(
            run_id,
            RoutineEvent {
                now: now_timestamp(),
                kind: EventKind::LaneTurnStarted {
                    lane_id: lane_id.to_owned(),
                    chat_id: Some(lane_chat_id.clone()),
                    attempt: Some(attempt),
                },
            },
        );

        self.hub
            .note_daemon_turn_start(&lane_chat_id, Some(&turn_id), &start_cmd);

        let env_frame = Envelope::cmd(
            Some(cmd_id.clone()),
            Some(lane_chat_id.clone()),
            Some(turn_id),
            Command::StartTurn(Box::new(start_cmd)),
        );
        let mut bytes = serde_json::to_vec(&env_frame)
            .map_err(|e| format!("failed to encode lane StartTurnCommand: {e}"))?;
        bytes.push(b'\n');
        if self.mux_tx.send(MuxInput::Data(bytes)).is_err() {
            self.on_dispatch_response(
                &cmd_id,
                false,
                Some(RpcError::new("MUX_CLOSED", "multiplexer channel closed")),
            );
        }
        Ok(())
    }

    fn handle_verify_lane_files(
        self: &Arc<Self>,
        run_id: &str,
        step_id: &str,
        lane_id: &str,
    ) -> Result<(), String> {
        let (lane_def, attempt, wt, is_lane_managed, repo_root, routine_id, prev_head) = {
            let st = lock(&self.inner);
            let Some(m) = st.runs.get(run_id) else {
                return Ok(());
            };
            if m.state.status != RunStatus::Running {
                return Ok(());
            }
            let Some(lane_state) = m.state.lanes.get(lane_id) else {
                return Ok(());
            };
            let Some(lane_def) = find_lane_def(&m.state.routine, step_id, lane_id).cloned() else {
                return Ok(());
            };
            let is_lane_managed = lane_state
                .worktree
                .as_ref()
                .and_then(|w| w.managed)
                .unwrap_or(false);
            let wt = lane_state
                .worktree
                .clone()
                .or_else(|| m.state.staging_worktree.clone());
            (
                lane_def,
                lane_state.attempts,
                wt,
                is_lane_managed,
                m.state.repo_root.clone(),
                m.state.routine_id.clone(),
                lane_state.head_commit.clone(),
            )
        };

        let (Some(wt), Some(repo_root_str)) = (wt, repo_root.filter(|s| !s.trim().is_empty()))
        else {
            let _ = self.dispatch_event(
                run_id,
                RoutineEvent {
                    now: now_timestamp(),
                    kind: EventKind::LaneFilesVerified {
                        lane_id: lane_id.to_owned(),
                        ok: true,
                        changed_files: Vec::new(),
                        violations: Vec::new(),
                        head_commit: prev_head,
                        error: None,
                        attempt: Some(attempt),
                    },
                },
            );
            return Ok(());
        };

        let wt_path = Path::new(&wt.path);
        let base_commit = wt.base_commit.as_deref().unwrap_or("HEAD");
        let changed_files = collect_changed_files(wt_path, base_commit)?;

        let allow = lane_def.allow.as_deref().unwrap_or(&[]);
        let deny = lane_def.deny.as_deref().unwrap_or(&[]);
        let (scope_ok, violations) = verify_path_scope(&changed_files, allow, deny);
        if !scope_ok {
            let _ = self.dispatch_event(
                run_id,
                RoutineEvent {
                    now: now_timestamp(),
                    kind: EventKind::LaneFilesVerified {
                        lane_id: lane_id.to_owned(),
                        ok: false,
                        changed_files,
                        violations,
                        head_commit: None,
                        error: None,
                        attempt: Some(attempt),
                    },
                },
            );
            return Ok(());
        }

        // Auto-commit uncommitted verified edits on managed isolated lane worktrees so merge works.
        if is_lane_managed {
            let dirty = run_git(wt_path, &["status", "--porcelain"], true).unwrap_or_default();
            if !dirty.trim().is_empty() {
                let repo_top = run_git(
                    Path::new(&repo_root_str),
                    &["rev-parse", "--show-toplevel"],
                    true,
                )
                .map(|s| PathBuf::from(s.trim()))
                .unwrap_or_else(|_| PathBuf::from(&repo_root_str));
                let lock_arc = self.repo_lock(&repo_top);
                let _guard = lock(&lock_arc);
                run_git(wt_path, &["add", "-A"], false)?;
                let staged = run_git(wt_path, &["diff", "--cached", "--name-only"], true)
                    .unwrap_or_default();
                if !staged.trim().is_empty() {
                    let msg = format!("routine({routine_id}/{lane_id}): {}", lane_def.title);
                    run_git_commit(wt_path, &msg)?;
                }
            }
        }

        let head_commit = run_git(wt_path, &["rev-parse", "HEAD"], true)
            .ok()
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
            .or(prev_head);

        let _ = self.dispatch_event(
            run_id,
            RoutineEvent {
                now: now_timestamp(),
                kind: EventKind::LaneFilesVerified {
                    lane_id: lane_id.to_owned(),
                    ok: true,
                    changed_files,
                    violations: Vec::new(),
                    head_commit,
                    error: None,
                    attempt: Some(attempt),
                },
            },
        );
        Ok(())
    }

    fn handle_merge_lanes(
        self: &Arc<Self>,
        run_id: &str,
        step_id: &str,
        lane_ids: &[String],
    ) -> Result<(), String> {
        let (staging, repo_root, strategy, already_merged, lanes_snapshot, routine_id) = {
            let st = lock(&self.inner);
            let Some(m) = st.runs.get(run_id) else {
                return Ok(());
            };
            if m.state.status != RunStatus::Running {
                return Ok(());
            }
            let strategy = m
                .state
                .routine
                .steps
                .iter()
                .find_map(|s| match s {
                    Step::Merge(ms) if ms.id == step_id => ms.strategy,
                    _ => None,
                })
                .unwrap_or(MergeStrategy::NoFf);
            let already: BTreeSet<String> = m
                .state
                .step_states
                .get(step_id)
                .and_then(|ss| ss.merged_lanes.as_ref())
                .map(|v| v.iter().cloned().collect())
                .unwrap_or_default();
            (
                m.state.staging_worktree.clone(),
                m.state.repo_root.clone(),
                strategy,
                already,
                m.state.lanes.clone(),
                m.state.routine_id.clone(),
            )
        };

        let (Some(staging), Some(repo_root_str)) =
            (staging, repo_root.filter(|s| !s.trim().is_empty()))
        else {
            let _ = self.dispatch_event(
                run_id,
                RoutineEvent {
                    now: now_timestamp(),
                    kind: EventKind::MergeResult {
                        step_id: step_id.to_owned(),
                        ok: true,
                        merged_lanes: lane_ids.to_vec(),
                        conflict: None,
                        error: None,
                    },
                },
            );
            return Ok(());
        };

        let staging_path = Path::new(&staging.path);
        let repo_top = run_git(
            Path::new(&repo_root_str),
            &["rev-parse", "--show-toplevel"],
            true,
        )
        .map(|s| PathBuf::from(s.trim()))
        .unwrap_or_else(|_| PathBuf::from(&repo_root_str));
        let lock_arc = self.repo_lock(&repo_top);
        let _repo_guard = lock(&lock_arc);

        let mut merged_now: Vec<String> = Vec::new();
        for lane_id in lane_ids {
            if already_merged.contains(lane_id) {
                continue;
            }
            let Some(lane) = lanes_snapshot.get(lane_id) else {
                merged_now.push(lane_id.clone());
                continue;
            };
            let Some(wt) = lane.worktree.as_ref() else {
                merged_now.push(lane_id.clone());
                continue;
            };
            if wt.branch.is_empty() || wt.branch == staging.branch {
                merged_now.push(lane_id.clone());
                continue;
            }

            // Auto-commit any remaining dirty edits inside the lane worktree before merging.
            let lane_wt_path = Path::new(&wt.path);
            if lane_wt_path.is_dir() {
                if let Ok(dirty) = run_git(lane_wt_path, &["status", "--porcelain"], true) {
                    if !dirty.trim().is_empty() {
                        let _ = run_git(lane_wt_path, &["add", "-A"], false);
                        if let Ok(staged) =
                            run_git(lane_wt_path, &["diff", "--cached", "--name-only"], true)
                        {
                            if !staged.trim().is_empty() {
                                let msg = format!("routine({routine_id}/{lane_id}): auto-commit");
                                let _ = run_git_commit(lane_wt_path, &msg);
                            }
                        }
                    }
                }
            }

            let ahead = run_git(
                staging_path,
                &["rev-list", "--count", &format!("HEAD..{}", wt.branch)],
                true,
            )
            .ok()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(0);
            if ahead == 0 {
                merged_now.push(lane_id.clone());
                continue;
            }

            let merge_res = match strategy {
                MergeStrategy::Squash => {
                    run_git(staging_path, &["merge", "--squash", &wt.branch], false).and_then(
                        |_| {
                            let msg =
                                format!("routine({routine_id}): squash {lane_id} ({})", wt.branch);
                            run_git_commit(staging_path, &msg)
                        },
                    )
                }
                MergeStrategy::NoFf => {
                    let msg = format!("routine({routine_id}): merge {lane_id} ({})", wt.branch);
                    run_git(
                        staging_path,
                        &["merge", "--no-ff", "-m", &msg, &wt.branch],
                        false,
                    )
                }
            };

            if let Err(err) = merge_res {
                let conflict_files: Vec<String> = run_git(
                    staging_path,
                    &["diff", "--name-only", "--diff-filter=U"],
                    true,
                )
                .unwrap_or_default()
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect();
                let _ = run_git(staging_path, &["merge", "--abort"], false);
                let _ = run_git(staging_path, &["reset", "--merge"], false);
                let detail = if conflict_files.is_empty() {
                    format!(
                        "Merge conflict merging \"{}\" into \"{}\": {err}",
                        wt.branch, staging.branch
                    )
                } else {
                    format!(
                        "Merge conflict merging \"{}\" into \"{}\": {}",
                        wt.branch,
                        staging.branch,
                        conflict_files.join(", ")
                    )
                };
                let _ = self.dispatch_event(
                    run_id,
                    RoutineEvent {
                        now: now_timestamp(),
                        kind: EventKind::MergeResult {
                            step_id: step_id.to_owned(),
                            ok: false,
                            merged_lanes: merged_now,
                            conflict: Some(MergeConflict {
                                lane_id: lane_id.clone(),
                                branch: Some(wt.branch.clone()),
                                files: conflict_files,
                                message: Some(detail),
                            }),
                            error: None,
                        },
                    },
                );
                return Ok(());
            }
            merged_now.push(lane_id.clone());
        }

        let _ = self.dispatch_event(
            run_id,
            RoutineEvent {
                now: now_timestamp(),
                kind: EventKind::MergeResult {
                    step_id: step_id.to_owned(),
                    ok: true,
                    merged_lanes: merged_now,
                    conflict: None,
                    error: None,
                },
            },
        );
        Ok(())
    }

    fn handle_run_gate(self: &Arc<Self>, run_id: &str, step_id: &str) -> Result<(), String> {
        let (commands, cwd, env, timeout, session_dir, cancel) = {
            let mut st = lock(&self.inner);
            let Some(m) = st.runs.get(run_id) else {
                return Ok(());
            };
            if m.state.status != RunStatus::Running {
                return Ok(());
            }
            let Some(gate) = m.state.routine.steps.iter().find_map(|s| match s {
                Step::Gate(g) if g.id == step_id => Some(g.clone()),
                _ => None,
            }) else {
                return Ok(());
            };
            let cwd = m
                .state
                .staging_worktree
                .as_ref()
                .map(|w| w.path.clone())
                .or_else(|| m.state.repo_root.clone())
                .unwrap_or_else(|| m.session_dir.to_string_lossy().into_owned());
            let env = self.build_run_env(m, step_id, None, gate.env.as_ref(), &cwd);
            let timeout = Duration::from_secs(u64::from(gate.timeout_minutes.unwrap_or(15)) * 60);
            let session_dir = m.session_dir.clone();
            let cancel = Arc::new(AtomicBool::new(false));
            st.gate_cancels
                .insert(run_id.to_owned(), Arc::clone(&cancel));
            (gate.commands, cwd, env, timeout, session_dir, cancel)
        };

        let logs_dir = session_dir.join("routines").join("logs");
        let _ = fs::create_dir_all(&logs_dir);
        let step_slug = slug_id(step_id, "gate");

        let mut results = Vec::with_capacity(commands.len());
        let mut all_ok = true;
        for (idx, command) in commands.iter().enumerate() {
            if cancel.load(Ordering::SeqCst) {
                all_ok = false;
                break;
            }
            let log_path = logs_dir.join(format!("{run_id}-{step_slug}-{}.log", idx + 1));
            let res = run_gate_command(command, Path::new(&cwd), &env, timeout, &log_path, &cancel);
            let passed = res.ok;
            results.push(res);
            if !passed {
                all_ok = false;
                break;
            }
        }

        {
            let mut st = lock(&self.inner);
            st.gate_cancels.remove(run_id);
            let still_running = st
                .runs
                .get(run_id)
                .is_some_and(|m| m.state.status == RunStatus::Running);
            if !still_running {
                return Ok(());
            }
        }

        let _ = self.dispatch_event(
            run_id,
            RoutineEvent {
                now: now_timestamp(),
                kind: EventKind::GateResult {
                    step_id: step_id.to_owned(),
                    ok: all_ok,
                    results,
                    error: None,
                },
            },
        );
        Ok(())
    }

    fn handle_stop_active_lanes(&self, run_id: &str) {
        let (cancel, active): (Option<Arc<AtomicBool>>, Vec<(String, String)>) = {
            let mut st = lock(&self.inner);
            let cancel = st.gate_cancels.remove(run_id);
            let drained: Vec<(String, String)> = st
                .runs
                .get_mut(run_id)
                .map(|m| {
                    m.active_lanes
                        .drain()
                        .map(|(_, meta)| (meta.chat_id, meta.ctl_token))
                        .collect()
                })
                .unwrap_or_default();
            for (chat_id, _) in &drained {
                st.lane_chats.remove(chat_id);
            }
            (cancel, drained)
        };

        if let Some(flag) = cancel {
            flag.store(true, Ordering::SeqCst);
        }
        let ctl = self.ctl_server();
        for (chat_id, token) in active {
            if let Some(c) = &ctl {
                c.revoke_token(&token);
            }
            let stop_env = Envelope::cmd(
                None,
                Some(chat_id),
                None,
                Command::StopTurn {
                    mode: StopMode::Cancel,
                },
            );
            if let Ok(mut bytes) = serde_json::to_vec(&stop_env) {
                bytes.push(b'\n');
                let _ = self.mux_tx.send(MuxInput::Data(bytes));
            }
        }
    }
}

fn is_clean_turn_complete(payload: &TurnCompletePayload, last_error: Option<&str>) -> bool {
    last_error.is_none()
        && payload.interrupted != Some(true)
        && payload.cap_stop != Some(true)
        && payload.cap_blocked != Some(true)
        && matches!(payload.stop_reason, None | Some(StopReason::EndTurn))
}

fn format_turn_failure(payload: &TurnCompletePayload) -> String {
    if payload.interrupted == Some(true) {
        return "Turn interrupted.".to_owned();
    }
    if payload.cap_stop == Some(true) || payload.cap_blocked == Some(true) {
        return "Turn stopped by API spend cap.".to_owned();
    }
    match payload.stop_reason {
        Some(StopReason::Cancelled) => "Turn cancelled.".to_owned(),
        Some(StopReason::MaxTokens) => "Turn hit max token limit.".to_owned(),
        Some(StopReason::MaxTurnRequests) => "Turn hit max turn requests.".to_owned(),
        Some(StopReason::Refusal) => "Turn refused by model.".to_owned(),
        _ => "Turn failed.".to_owned(),
    }
}

fn collect_changed_files(wt_path: &Path, base_commit: &str) -> Result<Vec<String>, String> {
    let mut files = BTreeSet::new();
    let diff_out =
        run_git(wt_path, &["diff", "--name-only", base_commit], true).unwrap_or_default();
    for line in diff_out.lines() {
        let norm = line.trim().replace('\\', "/");
        let clean = norm.strip_prefix("./").unwrap_or(&norm);
        if !clean.is_empty() && !is_internal_work_path(clean) {
            files.insert(clean.to_owned());
        }
    }
    let untracked_out = run_git(
        wt_path,
        &["ls-files", "--others", "--exclude-standard"],
        true,
    )
    .unwrap_or_default();
    for line in untracked_out.lines() {
        let norm = line.trim().replace('\\', "/");
        let clean = norm.strip_prefix("./").unwrap_or(&norm);
        if !clean.is_empty() && !is_internal_work_path(clean) {
            files.insert(clean.to_owned());
        }
    }
    Ok(files.into_iter().collect())
}

fn is_internal_work_path(path: &str) -> bool {
    path == "_work" || path.starts_with("_work/")
}

fn run_gate_command(
    command: &str,
    cwd: &Path,
    env: &BTreeMap<String, String>,
    timeout: Duration,
    log_path: &Path,
    cancel: &AtomicBool,
) -> GateResult {
    let started = Instant::now();
    let mut cmd = if cfg!(windows) {
        let mut c = ProcessCommand::new("cmd");
        c.args(["/C", command]);
        c
    } else {
        let mut c = ProcessCommand::new("sh");
        c.args(["-c", command]);
        c
    };
    cmd.current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .envs(env);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            return GateResult {
                command: command.to_owned(),
                ok: false,
                exit_code: None,
                duration_ms: Some(started.elapsed().as_millis() as u64),
                tail: Some(format!("Failed to spawn gate command: {err}")),
                log_path: Some(log_path.to_string_lossy().into_owned()),
            };
        }
    };

    let shared_sink: Arc<Mutex<(Option<File>, Vec<u8>)>> = Arc::new(Mutex::new((
        File::create(log_path).ok(),
        Vec::with_capacity(4096),
    )));

    let spawn_pipe = |pipe: Option<Box<dyn Read + Send>>,
                      sink: Arc<Mutex<(Option<File>, Vec<u8>)>>| {
        pipe.map(|mut reader| {
            thread::spawn(move || {
                let mut buf = [0u8; 4096];
                while let Ok(n) = reader.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    let mut guard = lock(&sink);
                    if let Some(file) = guard.0.as_mut() {
                        let _ = file.write_all(&buf[..n]);
                    }
                    guard.1.extend_from_slice(&buf[..n]);
                    if guard.1.len() > GATE_TAIL_BYTES {
                        let overflow = guard.1.len() - GATE_TAIL_BYTES;
                        guard.1.drain(..overflow);
                    }
                }
            })
        })
    };

    let t_out = spawn_pipe(
        child
            .stdout
            .take()
            .map(|s| Box::new(s) as Box<dyn Read + Send>),
        Arc::clone(&shared_sink),
    );
    let t_err = spawn_pipe(
        child
            .stderr
            .take()
            .map(|s| Box::new(s) as Box<dyn Read + Send>),
        Arc::clone(&shared_sink),
    );

    let mut timed_out = false;
    let mut aborted = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => {
                if cancel.load(Ordering::SeqCst) {
                    aborted = true;
                    let _ = child.kill();
                    break child.wait().ok();
                }
                if !timeout.is_zero() && started.elapsed() >= timeout {
                    timed_out = true;
                    let _ = child.kill();
                    break child.wait().ok();
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(_) => break None,
        }
    };

    if let Some(h) = t_out {
        let _ = h.join();
    }
    if let Some(h) = t_err {
        let _ = h.join();
    }

    let mut tail_str = {
        let mut guard = lock(&shared_sink);
        if let Some(file) = guard.0.as_mut() {
            let _ = file.flush();
        }
        String::from_utf8_lossy(&guard.1).into_owned()
    };
    if timed_out {
        tail_str.push_str(&format!("\nTimed out after {}s.", timeout.as_secs()));
    } else if aborted {
        tail_str.push_str("\nAborted.");
    }

    let exit_code = status.and_then(|s| s.code()).map(i64::from);
    let ok = exit_code == Some(0) && !timed_out && !aborted;
    GateResult {
        command: command.to_owned(),
        ok,
        exit_code,
        duration_ms: Some(started.elapsed().as_millis() as u64),
        tail: Some(tail_str.trim().to_owned()),
        log_path: Some(log_path.to_string_lossy().into_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_exact_setting_gives_a_routine_full_access() {
        assert_eq!(
            parse_permission_mode(Some("fullAccess")),
            PermissionMode::FullAccess
        );
        assert_eq!(parse_permission_mode(Some("auto")), PermissionMode::Auto);
        for other in [None, Some("ask"), Some(""), Some("full")] {
            assert_eq!(parse_permission_mode(other), PermissionMode::Ask);
        }
    }

    #[test]
    fn glob_and_path_scope_match_routine_parser_behavior() {
        assert!(glob_match("src/lib.rs", "src/*.rs"));
        assert!(!glob_match("src/sub/lib.rs", "src/*.rs"));
        assert!(glob_match("src/sub/lib.rs", "src/**/*.rs"));
        assert!(glob_match("src/lib.rs", "src/**/*.rs"));
        assert!(glob_match("docs/a.md", "docs/?.md"));
        assert!(!glob_match("docs/ab.md", "docs/?.md"));

        let (ok, violations) = verify_path_scope(
            &[
                "src/app.rs".to_owned(),
                "src/secret.env".to_owned(),
                "other/file.txt".to_owned(),
            ],
            &["src/**".to_owned()],
            &["**/*.env".to_owned()],
        );
        assert!(!ok);
        assert_eq!(violations.len(), 2);
        assert!(violations[0].contains("denylist"));
        assert!(violations[1].contains("allowlist"));
    }

    #[test]
    fn resolve_agent_and_model_parses_prefixes_and_fallbacks() {
        let empty = BTreeMap::new();
        assert_eq!(
            resolve_agent_and_model(Some("claude:sonnet"), None, None, &empty),
            ("claude".to_owned(), Some("sonnet".to_owned()))
        );
        assert_eq!(
            resolve_agent_and_model(Some("codex:gpt-5"), None, None, &empty),
            ("codex".to_owned(), Some("gpt-5".to_owned()))
        );
        assert_eq!(
            resolve_agent_and_model(Some("acp:mock"), None, None, &empty),
            ("acp:mock".to_owned(), None)
        );
        assert_eq!(
            resolve_agent_and_model(Some("auto"), Some("gemini"), Some("gemini-2.5-pro"), &empty),
            ("gemini".to_owned(), Some("gemini-2.5-pro".to_owned()))
        );
    }

    #[test]
    fn expand_env_templates_replaces_known_vars_only() {
        let mut vars = BTreeMap::new();
        vars.insert("WORKTREE".to_owned(), "/tmp/wt1".to_owned());
        vars.insert("LANE".to_owned(), "w1".to_owned());
        let mut input = BTreeMap::new();
        input.insert(
            "OUT".to_owned(),
            "${WORKTREE}/${LANE}/${UNKNOWN}".to_owned(),
        );
        let out = expand_env_templates(&input, &vars);
        assert_eq!(out["OUT"], "/tmp/wt1/w1/${UNKNOWN}");
    }
}
