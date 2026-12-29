//! Daemon-hosted `clanker-ctl` IPC socket & atomic file-mailbox server.
//!
//! 100% wire-compatible with `extensions/chat/lib/clanker-ctl.js` and
//! `extensions/chat/lib/ctl-socket.js`, allowing AI agents and parallel worktree
//! lanes to issue control calls uninterrupted across editor reloads and closes.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use clanker_core::routine_reducer::{EventKind, RoutineEvent, RoutineRun};
use clanker_protocol::{
    CtlInfoResult, CtlIssueTokenParams, CtlIssueTokenResult, RoutineListParams, METHOD_CTL_FORWARD,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use subtle::ConstantTimeEq;

use crate::auth;
use crate::hub::{lock, Hub, ERR_NO_HOST_CLIENT, HOST_REQ_TIMEOUT};
use crate::routine_orchestrator::{now_timestamp, run_git, summarize_run, RoutineOrchestrator};
use crate::transport::{Conn, Listener};

const MAX_CTL_REQ_BYTES: usize = 512 * 1024;
const MAILBOX_POLL_INTERVAL: Duration = Duration::from_millis(80);
const QUEUE_INSPECT_UI_TIMEOUT: Duration = Duration::from_secs(5);

/// Operations a routine worker lane may not call: every `worker: false` entry of `extensions/chat/lib/clanker-ops.ts`
/// (kept equal by `extensions/chat/test/clanker-mcp.test.ts`).
pub const WORKER_FORBIDDEN_OPS: &[&str] = &[
    "routine.start",
    "routine.control",
    "queue.split",
    "wt.create",
    "agent.delegate",
    "module.install",
    "vscode.command",
    "people.react",
    "people.send",
    "lane.steer",
    "lane.handoff",
    "supervisor.start",
    "supervisor.stop",
    "supervisor.tick",
    "stage.close",
    "builds.handoff",
    "builds.stop",
];

/// Constant-time string comparison (rejects empty strings and length mismatches).
pub fn timing_safe_eq(a: &str, b: &str) -> bool {
    let ba = a.as_bytes();
    let bb = b.as_bytes();
    if ba.is_empty() || ba.len() != bb.len() {
        return false;
    }
    bool::from(ba.ct_eq(bb))
}

/// Scoped context attached to a `clanker-ctl` bearer token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenContext {
    pub chat_id: String,
    pub project_id: Option<String>,
    pub repo_root: Option<String>,
    pub workspace_dir: Option<String>,
    pub is_worker: bool,
    pub mailbox_dir: Option<String>,
}

struct CtlState {
    tokens: HashMap<String, TokenContext>,
    mailbox_dirs: HashMap<PathBuf, usize>,
    processing_mail: HashSet<PathBuf>,
}

struct CtlInner {
    socket_path: String,
    hub: Arc<Hub>,
    orchestrator: Arc<RoutineOrchestrator>,
    state: Mutex<CtlState>,
    mail_cv: Condvar,
    stop: Arc<AtomicBool>,
}

/// Daemon-hosted authenticated IPC socket & file-mailbox server for `clanker-ctl`.
#[allow(clippy::type_complexity)]
pub struct CtlServer {
    inner: Arc<CtlInner>,
    threads: Mutex<(Option<JoinHandle<()>>, Option<JoinHandle<()>>)>,
}

impl CtlServer {
    /// Binds a fresh per-daemon `clanker-ctl` socket (Unix `0o600` or Windows
    /// current-user named pipe) and spawns the accept and mailbox poller threads.
    pub fn start(hub: Arc<Hub>, orchestrator: Arc<RoutineOrchestrator>) -> io::Result<Arc<Self>> {
        Self::start_at(make_socket_path(), hub, orchestrator)
    }

    /// Binds at an explicit endpoint (used by tests).
    pub fn start_at(
        socket_path: String,
        hub: Arc<Hub>,
        orchestrator: Arc<RoutineOrchestrator>,
    ) -> io::Result<Arc<Self>> {
        let listener = Listener::bind(&socket_path)?;
        let bound_path = listener.endpoint().to_owned();
        let stop = Arc::new(AtomicBool::new(false));
        let inner = Arc::new(CtlInner {
            socket_path: bound_path,
            hub,
            orchestrator,
            state: Mutex::new(CtlState {
                tokens: HashMap::new(),
                mailbox_dirs: HashMap::new(),
                processing_mail: HashSet::new(),
            }),
            mail_cv: Condvar::new(),
            stop: Arc::clone(&stop),
        });

        let accept_handle = {
            let inner = Arc::clone(&inner);
            let stop = Arc::clone(&stop);
            thread::Builder::new()
                .name("clankerd-ctl-accept".into())
                .spawn(move || {
                    loop {
                        match listener.accept(&stop) {
                            Ok(Some(conn)) => {
                                let inner = Arc::clone(&inner);
                                let _ = thread::Builder::new()
                                    .name("clankerd-ctl-conn".into())
                                    .spawn(move || handle_socket_conn(conn, &inner));
                            }
                            Ok(None) => break,
                            Err(err) => {
                                if stop.load(Ordering::SeqCst) {
                                    break;
                                }
                                clanker_core::log_line!("clankerd: ctl accept failed: {err}");
                                thread::sleep(Duration::from_millis(100));
                            }
                        }
                    }
                    drop(listener);
                })?
        };

        let mail_handle = {
            let inner = Arc::clone(&inner);
            thread::Builder::new()
                .name("clankerd-ctl-mail".into())
                .spawn(move || run_mailbox_poller(&inner))?
        };

        Ok(Arc::new(Self {
            inner,
            threads: Mutex::new((Some(accept_handle), Some(mail_handle))),
        }))
    }

    pub fn socket_path(&self) -> &str {
        &self.inner.socket_path
    }

    /// Returns socket path and active token count (`clanker/ctl.info`).
    pub fn info(&self) -> CtlInfoResult {
        let st = lock(&self.inner.state);
        CtlInfoResult {
            socket_path: self.inner.socket_path.clone(),
            active_tokens: st.tokens.len(),
        }
    }

    /// Issues a scoped per-turn token and optional ref-counted mailbox directory.
    /// Fails when the system has no secure randomness: a guessable token would be worse than none.
    pub fn issue_token(&self, params: CtlIssueTokenParams) -> Result<CtlIssueTokenResult, String> {
        let token = auth::random_hex(24).map_err(|e| format!("no secure randomness: {e}"))?;
        let workspace_dir = params
            .workspace_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let mailbox_path = workspace_dir
            .as_deref()
            .map(|ws| PathBuf::from(ws).join("_work").join("clanker").join("ctl"));
        let mailbox_dir = mailbox_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned());

        let ctx = TokenContext {
            chat_id: params.chat_id,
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
            workspace_dir,
            is_worker: params.is_worker,
            mailbox_dir: mailbox_dir.clone(),
        };

        {
            let mut st = lock(&self.inner.state);
            st.tokens.insert(token.clone(), ctx);
            if let Some(dir) = mailbox_path {
                *st.mailbox_dirs.entry(dir).or_insert(0) += 1;
                self.inner.mail_cv.notify_all();
            }
        }

        let mut env = BTreeMap::new();
        env.insert(
            "CLANKER_CTL_SOCKET".to_owned(),
            self.inner.socket_path.clone(),
        );
        env.insert("CLANKER_CTL_TOKEN".to_owned(), token.clone());
        if let Some(mb) = &mailbox_dir {
            env.insert("CLANKER_CTL_MAILBOX".to_owned(), mb.clone());
        }
        if params.is_worker {
            env.insert("CLANKER_CTL_WORKER".to_owned(), "1".to_owned());
        }

        Ok(CtlIssueTokenResult {
            token,
            socket_path: self.inner.socket_path.clone(),
            mailbox_dir,
            env,
        })
    }

    /// Revokes a token and decrements its mailbox directory ref-count.
    pub fn revoke_token(&self, token: &str) -> bool {
        if token.is_empty() {
            return false;
        }
        let mut st = lock(&self.inner.state);
        let matched_key = st
            .tokens
            .keys()
            .find(|stored| timing_safe_eq(stored, token))
            .cloned();
        let Some(key) = matched_key else {
            return false;
        };
        if let Some(entry) = st.tokens.remove(&key) {
            if let Some(dir_str) = entry.mailbox_dir {
                let dir = PathBuf::from(dir_str);
                if let Some(count) = st.mailbox_dirs.get_mut(&dir) {
                    if *count <= 1 {
                        st.mailbox_dirs.remove(&dir);
                    } else {
                        *count -= 1;
                    }
                }
            }
            return true;
        }
        false
    }

    /// Stops accept & mailbox threads and unlinks the Unix socket file.
    pub fn shutdown(&self) {
        self.inner.stop.store(true, Ordering::SeqCst);
        {
            let mut st = lock(&self.inner.state);
            st.tokens.clear();
            st.mailbox_dirs.clear();
        }
        self.inner.mail_cv.notify_all();
        let (accept_h, mail_h) = {
            let mut guard = lock(&self.threads);
            (guard.0.take(), guard.1.take())
        };
        if let Some(h) = accept_h {
            let _ = h.join();
        }
        if let Some(h) = mail_h {
            let _ = h.join();
        }
    }
}

impl Drop for CtlServer {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn make_socket_path() -> String {
    let rand = auth::random_hex(5).unwrap_or_else(|_| "0000000000".to_owned());
    let suffix = format!("{}-{rand}", std::process::id());
    #[cfg(windows)]
    {
        format!(r"\\.\pipe\clankerd-ctl-{suffix}")
    }
    #[cfg(not(windows))]
    {
        std::env::temp_dir()
            .join(format!("clankerd-ctl-{suffix}.sock"))
            .to_string_lossy()
            .into_owned()
    }
}

fn authenticate(inner: &CtlInner, raw_token: &str) -> Option<TokenContext> {
    if raw_token.is_empty() {
        return None;
    }
    let st = lock(&inner.state);
    // Iterate all entries without short-circuiting length-matched secrets unnecessarily,
    // using constant-time byte comparison.
    let mut matched: Option<TokenContext> = None;
    for (stored, ctx) in &st.tokens {
        if timing_safe_eq(stored, raw_token) {
            matched = Some(ctx.clone());
        }
    }
    matched
}

fn handle_socket_conn(mut conn: Conn, inner: &CtlInner) {
    let reply = match read_bounded_line(&mut conn, MAX_CTL_REQ_BYTES) {
        Ok(Some(line)) => match serde_json::from_str::<Value>(&line) {
            Ok(req) => dispatch_request(inner, &req),
            Err(_) => json!({ "ok": false, "error": "Malformed JSON." }),
        },
        Ok(None) => return,
        Err(ReadLineError::TooLarge) => json!({ "ok": false, "error": "Request too large." }),
        Err(ReadLineError::Io) => return,
    };
    let mut out = serde_json::to_vec(&reply).unwrap_or_default();
    out.push(b'\n');
    let _ = conn.write_all(&out);
    let _ = conn.flush();
    conn.shutdown();
}

enum ReadLineError {
    TooLarge,
    Io,
}

fn read_bounded_line(conn: &mut Conn, max_bytes: usize) -> Result<Option<String>, ReadLineError> {
    let mut reader = BufReader::new(Read::by_ref(conn).take((max_bytes + 1) as u64));
    let mut buf = Vec::new();
    match reader.read_until(b'\n', &mut buf) {
        Ok(0) => Ok(None),
        Ok(_) => {
            if buf.len() > max_bytes {
                return Err(ReadLineError::TooLarge);
            }
            while matches!(buf.last(), Some(b'\n' | b'\r')) {
                buf.pop();
            }
            String::from_utf8(buf)
                .map(Some)
                .map_err(|_| ReadLineError::Io)
        }
        Err(_) => Err(ReadLineError::Io),
    }
}

fn run_mailbox_poller(inner: &Arc<CtlInner>) {
    loop {
        let dirs: Vec<PathBuf> = {
            let mut st = lock(&inner.state);
            while st.mailbox_dirs.is_empty() && !inner.stop.load(Ordering::SeqCst) {
                st = inner
                    .mail_cv
                    .wait(st)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
            }
            if inner.stop.load(Ordering::SeqCst) {
                break;
            }
            st.mailbox_dirs.keys().cloned().collect()
        };

        for dir in dirs {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let name_os = entry.file_name();
                let Some(name) = name_os.to_str() else {
                    continue;
                };
                let Some(req_id) = parse_mailbox_req_id(name) else {
                    continue;
                };
                let full_path = entry.path();
                {
                    let mut st = lock(&inner.state);
                    if !st.processing_mail.insert(full_path.clone()) {
                        continue;
                    }
                }
                let res_path = dir.join(format!("res-{req_id}.json"));
                let inner_clone = Arc::clone(inner);
                let _ = thread::Builder::new()
                    .name("clankerd-ctl-mail-req".into())
                    .spawn(move || {
                        struct MailGuard {
                            inner: Arc<CtlInner>,
                            path: PathBuf,
                        }
                        impl Drop for MailGuard {
                            fn drop(&mut self) {
                                lock(&self.inner.state).processing_mail.remove(&self.path);
                            }
                        }
                        let _guard = MailGuard {
                            inner: Arc::clone(&inner_clone),
                            path: full_path.clone(),
                        };

                        let raw = match fs::read_to_string(&full_path) {
                            Ok(s) => s,
                            Err(_) => return,
                        };
                        let _ = fs::remove_file(&full_path);
                        let reply = match serde_json::from_str::<Value>(&raw) {
                            Ok(req) => dispatch_request(&inner_clone, &req),
                            Err(_) => json!({ "ok": false, "error": "Malformed JSON." }),
                        };
                        let _ = atomic_write_mailbox_json(&res_path, &reply);
                    });
            }
        }

        // Sleep up to 80ms, waking early on shutdown.
        let st = lock(&inner.state);
        if inner.stop.load(Ordering::SeqCst) {
            break;
        }
        let _ = inner
            .mail_cv
            .wait_timeout(st, MAILBOX_POLL_INTERVAL)
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if inner.stop.load(Ordering::SeqCst) {
            break;
        }
    }
}

fn parse_mailbox_req_id(name: &str) -> Option<&str> {
    let id = name.strip_prefix("req-")?.strip_suffix(".json")?;
    if !id.is_empty()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        Some(id)
    } else {
        None
    }
}

fn atomic_write_mailbox_json(path: &Path, data: &Value) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let suffix = auth::random_hex(4).unwrap_or_else(|_| "tmp".to_owned());
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("res.json");
    let tmp = path.with_file_name(format!("{file_name}.{}.{suffix}.tmp", std::process::id()));
    let mut bytes =
        serde_json::to_vec(data).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    bytes.push(b'\n');
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path)
}

fn dispatch_request(inner: &CtlInner, req: &Value) -> Value {
    let Some(obj) = req.as_object() else {
        return json!({ "ok": false, "error": "Invalid request frame." });
    };
    let raw_token = obj.get("token").and_then(Value::as_str).unwrap_or("");
    let Some(ctx) = authenticate(inner, raw_token) else {
        return json!({
            "ok": false,
            "error": "Unauthorized: invalid or expired CLANKER_CTL_TOKEN."
        });
    };
    let op = obj
        .get("op")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if op.is_empty() {
        return json!({ "ok": false, "error": "Missing operation name." });
    }
    if ctx.is_worker && WORKER_FORBIDDEN_OPS.contains(&op) {
        return json!({
            "ok": false,
            "error": format!("Operation \"{op}\" is not permitted from a routine worker lane.")
        });
    }
    let params = obj
        .get("params")
        .filter(|v| v.is_object())
        .cloned()
        .unwrap_or_else(|| json!({}));

    match handle_op(inner, op, &params, &ctx) {
        Ok(result) => json!({ "ok": true, "result": result }),
        Err(err) => json!({ "ok": false, "error": err }),
    }
}

/// Unless both name a project, only the chat that started a run may touch it.
fn may_touch(ctx: &TokenContext, parent_chat: &str, run_project: Option<&str>) -> bool {
    let named = |project: Option<&str>| project.filter(|s| !s.is_empty()).map(str::to_owned);
    match (named(ctx.project_id.as_deref()), named(run_project)) {
        (Some(mine), Some(theirs)) => mine == theirs,
        _ => ctx.chat_id == parent_chat,
    }
}

fn enforce_project_isolation(ctx: &TokenContext, run: &RoutineRun) -> Result<(), String> {
    if may_touch(ctx, &run.parent_chat_id, run.project_id.as_deref()) {
        Ok(())
    } else {
        Err("Cannot access routine from another project.".to_owned())
    }
}

fn handle_op(
    inner: &CtlInner,
    op: &str,
    params: &Value,
    ctx: &TokenContext,
) -> Result<Value, String> {
    match op {
        "routine.status" => {
            let run_id = params
                .get("runId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let target = if let Some(id) = run_id {
                inner.orchestrator.get_run(id)
            } else {
                inner
                    .orchestrator
                    .active_run_for_chat(&ctx.chat_id)
                    .or_else(|| {
                        inner
                            .orchestrator
                            .list_runs(&RoutineListParams {
                                session_dir: None,
                                parent_chat_id: Some(ctx.chat_id.clone()),
                                project_id: None,
                                active_only: false,
                            })
                            .into_iter()
                            .next()
                    })
            };
            if let Some(run) = target {
                enforce_project_isolation(ctx, &run)?;
                Ok(summarize_run(&run))
            } else {
                Ok(json!({ "active": null }))
            }
        }
        "routine.wait" => {
            let run_id = params
                .get("runId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let target = if let Some(id) = run_id {
                inner.orchestrator.get_run(id)
            } else {
                inner.orchestrator.active_run_for_chat(&ctx.chat_id)
            };
            let Some(run) = target else {
                return Err("No active routine to wait on.".to_owned());
            };
            enforce_project_isolation(ctx, &run)?;
            let timeout_secs = params
                .get("timeoutSec")
                .and_then(|v| v.as_f64().or_else(|| v.as_i64().map(|n| n as f64)))
                .filter(|v| v.is_finite() && *v > 0.0)
                .map(|v| v.round() as u64)
                .unwrap_or(600)
                .clamp(1, 3600);
            let settled = inner
                .orchestrator
                .wait_for_settled(&run.run_id, Duration::from_secs(timeout_secs))?;
            Ok(settled.as_ref().map_or(Value::Null, summarize_run))
        }
        "routine.control" => {
            let run_id = params
                .get("runId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let target = if let Some(id) = run_id {
                inner.orchestrator.get_run(id)
            } else {
                inner.orchestrator.active_run_for_chat(&ctx.chat_id)
            };
            let Some(run) = target else {
                return Err("No active routine found.".to_owned());
            };
            enforce_project_isolation(ctx, &run)?;
            let action = params.get("action").and_then(Value::as_str).unwrap_or("");
            let kind = match action {
                "pause" => EventKind::Pause,
                "resume" => EventKind::Resume,
                "cancel" => EventKind::Cancel { reason: None },
                "retry" => EventKind::RetryStep {
                    step_id: params
                        .get("stepId")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    lane_id: params
                        .get("laneId")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                },
                "skip" => EventKind::SkipStep,
                "conflictResolved" => EventKind::ConflictResolved,
                other => return Err(format!("Unknown routine.control action \"{other}\".")),
            };
            let updated = inner.orchestrator.dispatch_event(
                &run.run_id,
                RoutineEvent {
                    now: now_timestamp(),
                    kind,
                },
            )?;
            Ok(updated.as_ref().map_or(Value::Null, summarize_run))
        }
        "queue.inspect" => {
            if inner.hub.client_count() > 0 {
                if let Ok(val) = inner.hub.request_host_client(
                    Some(&ctx.chat_id),
                    METHOD_CTL_FORWARD,
                    json!({ "op": op, "params": params, "ctx": ctx }),
                    QUEUE_INSPECT_UI_TIMEOUT,
                ) {
                    return Ok(val);
                }
            }
            let q = inner.hub.queue_get(&ctx.chat_id);
            let active = inner.orchestrator.active_run_for_chat(&ctx.chat_id);
            let items: Vec<Value> = q
                .turns
                .iter()
                .take(20)
                .enumerate()
                .map(|(idx, t)| {
                    let title: String = t.text.chars().take(60).collect();
                    json!({
                        "id": t.id,
                        "idx": idx + 1,
                        "model": t.model_id.as_deref().unwrap_or("auto"),
                        "title": title,
                    })
                })
                .collect();
            Ok(json!({
                "paused": q.paused,
                "count": q.turns.len(),
                "items": items,
                "activeRoutine": active.as_ref().map(summarize_run),
            }))
        }
        "wt.list" => handle_wt_list(ctx),
        "wt.status" => handle_wt_status(ctx),
        "tree.summary" => handle_tree_summary(ctx),
        _ => forward_to_ui(inner, op, params, ctx),
    }
}

fn forward_to_ui(
    inner: &CtlInner,
    op: &str,
    params: &Value,
    ctx: &TokenContext,
) -> Result<Value, String> {
    let payload = json!({
        "op": op,
        "params": params,
        "ctx": ctx,
    });
    match inner.hub.request_host_client(
        Some(&ctx.chat_id),
        METHOD_CTL_FORWARD,
        payload,
        HOST_REQ_TIMEOUT,
    ) {
        Ok(val) => Ok(val),
        Err(err) if err.code == ERR_NO_HOST_CLIENT => Err(format!(
            "Operation \"{op}\" requires an attached editor window (NO_HOST_CLIENT)."
        )),
        Err(err) => Err(err.message),
    }
}

#[derive(Debug, Clone)]
struct ParsedWorktree {
    path: String,
    head: String,
    branch: Option<String>,
    detached: bool,
    is_main: bool,
    managed: bool,
    missing: bool,
}

fn parse_porcelain_worktrees(raw: &str, managed_roots: &[PathBuf]) -> Vec<ParsedWorktree> {
    let mut out = Vec::new();
    let mut cur_path: Option<String> = None;
    let mut cur_head = String::new();
    let mut cur_branch: Option<String> = None;
    let mut cur_detached = false;

    let flush = |out: &mut Vec<ParsedWorktree>,
                 cur_path: &mut Option<String>,
                 cur_head: &mut String,
                 cur_branch: &mut Option<String>,
                 cur_detached: &mut bool| {
        if let Some(p) = cur_path.take() {
            let is_main = out.is_empty();
            let path_obj = Path::new(&p);
            let missing = !path_obj.exists();
            let managed = !is_main
                && (p.contains(".clanker-worktrees")
                    || managed_roots
                        .iter()
                        .any(|root| is_under_path(path_obj, root)));
            out.push(ParsedWorktree {
                path: p,
                head: std::mem::take(cur_head),
                branch: cur_branch.take(),
                detached: *cur_detached,
                is_main,
                managed,
                missing,
            });
            *cur_detached = false;
        }
    };

    for raw_line in raw.lines().chain(std::iter::once("")) {
        let line = raw_line.trim();
        if line.is_empty() {
            flush(
                &mut out,
                &mut cur_path,
                &mut cur_head,
                &mut cur_branch,
                &mut cur_detached,
            );
            continue;
        }
        if let Some(rest) = line.strip_prefix("worktree ") {
            flush(
                &mut out,
                &mut cur_path,
                &mut cur_head,
                &mut cur_branch,
                &mut cur_detached,
            );
            cur_path = Some(rest.trim().to_owned());
        } else if cur_path.is_some() {
            if let Some(rest) = line.strip_prefix("HEAD ") {
                cur_head = rest.trim().to_owned();
            } else if let Some(rest) = line.strip_prefix("branch ") {
                let b = rest.trim();
                cur_branch = Some(b.strip_prefix("refs/heads/").unwrap_or(b).to_owned());
            } else if line == "detached" {
                cur_detached = true;
            }
        }
    }
    out
}

fn is_under_path(target: &Path, parent: &Path) -> bool {
    let t = fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
    let p = fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf());
    t.starts_with(&p)
}

fn managed_worktree_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(custom) = std::env::var("CLANKER_WORKTREES") {
        if !custom.trim().is_empty() {
            roots.push(PathBuf::from(custom));
        }
    }
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        if !home.trim().is_empty() {
            roots.push(PathBuf::from(home).join(".clanker").join("worktrees"));
        }
    }
    roots
}

fn handle_wt_list(ctx: &TokenContext) -> Result<Value, String> {
    let Some(root_str) = ctx.repo_root.as_deref().or(ctx.workspace_dir.as_deref()) else {
        return Ok(json!({ "worktrees": [] }));
    };
    let root = Path::new(root_str);
    let top = run_git(root, &["rev-parse", "--show-toplevel"], true)?;
    let top_path = Path::new(top.trim());
    let raw = run_git(top_path, &["worktree", "list", "--porcelain"], true)?;
    let wts = parse_porcelain_worktrees(&raw, &managed_worktree_roots());
    let items: Vec<Value> = wts
        .into_iter()
        .map(|w| {
            let branch = w.branch.unwrap_or_else(|| {
                if w.detached {
                    let short: String = w.head.chars().take(7).collect();
                    format!("detached@{short}")
                } else {
                    Path::new(&w.path)
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("worktree")
                        .to_owned()
                }
            });
            json!({
                "branch": branch,
                "path": w.path,
                "isMain": w.is_main,
                "managed": w.managed,
                "missing": w.missing,
            })
        })
        .collect();
    Ok(json!({ "worktrees": items }))
}

fn parse_porcelain_z(raw: &str) -> Vec<(String, String)> {
    let mut entries = Vec::new();
    let mut parts = raw.split('\0').peekable();
    while let Some(entry) = parts.next() {
        if entry.len() <= 3 {
            continue;
        }
        let code = entry[..2].trim();
        let file = &entry[3..];
        let norm = file.replace('\\', "/");
        if norm == "_work" || norm.starts_with("_work/") {
            continue;
        }
        // Renames/copies in `-z` format carry an extra NUL-terminated source path.
        if entry.as_bytes()[0] == b'R'
            || entry.as_bytes()[0] == b'C'
            || entry.as_bytes()[1] == b'R'
            || entry.as_bytes()[1] == b'C'
        {
            let _ = parts.next();
        }
        entries.push((
            if code.is_empty() {
                "?".to_owned()
            } else {
                code.to_owned()
            },
            file.to_owned(),
        ));
    }
    entries
}

fn handle_wt_status(ctx: &TokenContext) -> Result<Value, String> {
    let Some(dir_str) = ctx.workspace_dir.as_deref().or(ctx.repo_root.as_deref()) else {
        return Ok(json!({ "dirty": 0, "ahead": 0, "branch": null }));
    };
    let dir = Path::new(dir_str);
    let branch = run_git(dir, &["rev-parse", "--abbrev-ref", "HEAD"], true)?
        .trim()
        .to_owned();
    let status_raw = run_git(
        dir,
        &["status", "--porcelain", "-z", "--untracked-files=all"],
        true,
    )?;
    let dirty = parse_porcelain_z(&status_raw);
    // Commits the upstream does not have; null without an upstream.
    let ahead = run_git(dir, &["rev-list", "--count", "@{upstream}..HEAD"], true)
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok());
    let files: Vec<Value> = dirty
        .iter()
        .take(25)
        .map(|(code, file)| json!({ "code": code, "file": file }))
        .collect();
    Ok(json!({
        "branch": branch,
        "dirty": dirty.len(),
        "ahead": ahead,
        "files": files,
    }))
}

fn handle_tree_summary(ctx: &TokenContext) -> Result<Value, String> {
    let Some(dir_str) = ctx.workspace_dir.as_deref().or(ctx.repo_root.as_deref()) else {
        return Ok(json!({ "mode": "non-git" }));
    };
    let dir = Path::new(dir_str);
    let Ok(top_raw) = run_git(dir, &["rev-parse", "--show-toplevel"], true) else {
        return Ok(json!({ "mode": "non-git" }));
    };
    let top_path = Path::new(top_raw.trim());
    let branch = run_git(dir, &["rev-parse", "--abbrev-ref", "HEAD"], true)
        .map(|s| s.trim().to_owned())
        .unwrap_or_else(|_| "HEAD".to_owned());
    let sha = run_git(dir, &["rev-parse", "HEAD"], true)
        .ok()
        .map(|s| s.trim().chars().take(7).collect::<String>())
        .filter(|s| !s.is_empty());
    let dirty_raw =
        run_git(top_path, &["status", "--porcelain=v1", "-uall", "-z"], true).unwrap_or_default();
    let dirty_count = parse_porcelain_z(&dirty_raw).len();
    let wts_raw = run_git(top_path, &["worktree", "list", "--porcelain"], true).unwrap_or_default();
    let wts: Vec<Value> = parse_porcelain_worktrees(&wts_raw, &managed_worktree_roots())
        .into_iter()
        .map(|w| {
            json!({
                "branch": w.branch.unwrap_or_else(|| "detached".to_owned()),
                "managed": w.managed,
                "isMain": w.is_main,
            })
        })
        .collect();
    Ok(json!({
        "branch": branch,
        "sha": sha,
        "dirtyCount": dirty_count,
        "worktrees": wts,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn test_server(suffix: &str) -> (Arc<CtlServer>, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "clankerd-ctl-unit-{}-{suffix}-{}",
            std::process::id(),
            auth::random_hex(3).unwrap()
        ));
        fs::create_dir_all(&dir).unwrap();
        let (mux_tx, _mux_rx) = mpsc::channel();
        let hub = Arc::new(Hub::with_mux_tx(mux_tx.clone()));
        let orch = Arc::new(RoutineOrchestrator::new(Arc::clone(&hub), mux_tx));
        #[cfg(unix)]
        let sock = dir.join("ctl.sock").to_string_lossy().into_owned();
        #[cfg(windows)]
        let sock = make_socket_path();
        let server = CtlServer::start_at(sock, hub, orch).unwrap();
        (server, dir)
    }

    #[cfg(unix)]
    fn send_socket_req(socket_path: &str, line: &str) -> Value {
        use std::os::unix::net::UnixStream;
        let mut stream = UnixStream::connect(socket_path).unwrap();
        stream.write_all(line.as_bytes()).unwrap();
        stream.flush().unwrap();
        let mut resp = String::new();
        BufReader::new(stream).read_line(&mut resp).unwrap();
        serde_json::from_str(&resp).unwrap()
    }

    #[test]
    fn timing_safe_eq_matches_exact_nonempty_strings() {
        assert!(timing_safe_eq("abc123", "abc123"));
        assert!(!timing_safe_eq("", ""));
        assert!(!timing_safe_eq("abc123", "abc124"));
        assert!(!timing_safe_eq("abc123", "abc12"));
    }

    #[test]
    fn token_auth_and_worker_forbidden_ops_enforced() {
        let (server, dir) = test_server("worker");
        let worker = server
            .issue_token(CtlIssueTokenParams {
                chat_id: "chat-w1".into(),
                project_id: Some("proj-1".into()),
                repo_root: None,
                workspace_dir: None,
                is_worker: true,
            })
            .unwrap();
        assert_eq!(server.info().active_tokens, 1);

        for &op in WORKER_FORBIDDEN_OPS {
            let reply = dispatch_request(
                &server.inner,
                &json!({ "token": worker.token, "op": op, "params": {} }),
            );
            assert_eq!(reply["ok"], false, "worker must be blocked from {op}");
            assert!(
                reply["error"]
                    .as_str()
                    .unwrap_or("")
                    .contains("not permitted from a routine worker lane"),
                "unexpected error for {op}: {reply}"
            );
        }

        // Invalid token is rejected.
        let unauth = dispatch_request(
            &server.inner,
            &json!({ "token": "wrong-token", "op": "routine.status", "params": {} }),
        );
        assert_eq!(unauth["ok"], false);
        assert!(unauth["error"].as_str().unwrap().contains("Unauthorized"));

        // Revocation invalidates the token.
        assert!(server.revoke_token(&worker.token));
        assert!(!server.revoke_token(&worker.token));
        assert_eq!(server.info().active_tokens, 0);
        let after_revoke = dispatch_request(
            &server.inner,
            &json!({ "token": worker.token, "op": "routine.status", "params": {} }),
        );
        assert_eq!(after_revoke["ok"], false);

        server.shutdown();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_run_belongs_to_its_project_or_else_to_its_chat() {
        let ctx = |chat: &str, project: Option<&str>| TokenContext {
            chat_id: chat.into(),
            project_id: project.map(str::to_owned),
            repo_root: None,
            workspace_dir: None,
            is_worker: false,
            mailbox_dir: None,
        };
        let allowed = |c: TokenContext, project| may_touch(&c, "chat-a", project);
        assert!(allowed(ctx("chat-b", Some("p1")), Some("p1")));
        assert!(allowed(ctx("chat-a", None), None));
        assert!(
            !allowed(ctx("chat-a", Some("p2")), Some("p1")),
            "a moved chat"
        );
        assert!(!allowed(ctx("chat-b", Some("p2")), Some("p1")));
        assert!(!allowed(ctx("chat-b", None), Some("p1")));
        assert!(!allowed(ctx("chat-b", Some("p2")), None));
        assert!(!allowed(ctx("chat-b", None), None));
    }

    #[cfg(unix)]
    #[test]
    fn socket_and_mailbox_round_trip() {
        let (server, dir) = test_server("rt");
        let ws = dir.join("ws");
        fs::create_dir_all(&ws).unwrap();
        let issued = server
            .issue_token(CtlIssueTokenParams {
                chat_id: "chat-rt".into(),
                project_id: Some("proj-rt".into()),
                repo_root: None,
                workspace_dir: Some(ws.to_string_lossy().into_owned()),
                is_worker: false,
            })
            .unwrap();

        // 1. Socket round-trip: routine.status returns { active: null }
        let sock_reply = send_socket_req(
            &issued.socket_path,
            &format!(
                "{}\n",
                json!({ "token": issued.token, "op": "routine.status", "params": {} })
            ),
        );
        assert_eq!(sock_reply["ok"], true, "{sock_reply}");
        assert_eq!(sock_reply["result"]["active"], Value::Null);

        // 2. Malformed JSON over socket
        let bad_json = send_socket_req(&issued.socket_path, "{broken\n");
        assert_eq!(bad_json["ok"], false);
        assert_eq!(bad_json["error"], "Malformed JSON.");

        // 3. Atomic file-mailbox round-trip
        let mb_dir = PathBuf::from(issued.mailbox_dir.as_ref().unwrap());
        fs::create_dir_all(&mb_dir).unwrap();
        let req_tmp = mb_dir.join("req-test_1.json.tmp");
        let req_file = mb_dir.join("req-test_1.json");
        let res_file = mb_dir.join("res-test_1.json");
        fs::write(
            &req_tmp,
            format!(
                "{}\n",
                json!({ "token": issued.token, "op": "tree.summary", "params": {} })
            ),
        )
        .unwrap();
        fs::rename(&req_tmp, &req_file).unwrap();

        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !res_file.exists() && std::time::Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(res_file.exists(), "mailbox response file was not created");
        let mb_reply: Value =
            serde_json::from_str(&fs::read_to_string(&res_file).unwrap()).unwrap();
        assert_eq!(mb_reply["ok"], true, "{mb_reply}");
        assert_eq!(mb_reply["result"]["mode"], "non-git");

        server.shutdown();
        let _ = fs::remove_dir_all(&dir);
    }
}
