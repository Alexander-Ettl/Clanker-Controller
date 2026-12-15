//! Native workspace-confined ACP v1 host capability handlers (`fs/*` & `terminal/*`)
//! hosted directly inside `clankerd`.
//!
//! Preserves 1:1 security invariants and JSON-RPC schemas with
//! `extensions/chat/lib/acp-host-capabilities.js` so OpenCode and other ACP agents
//! plus their spawned terminals survive VS Code reloads and window closes with zero
//! split-brain.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::ffi::OsString;
use std::fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use clanker_core::process::{kill_tree_pid, prepare_cli_env, resolve_spawn_command};
use clanker_protocol::{CapabilityRequest, RpcError, ERR_INVALID_PARAMS, ERR_METHOD_NOT_FOUND};
use serde_json::{json, Value};

pub const DEFAULT_TERMINAL_OUTPUT_LIMIT: usize = 256 * 1024;
pub const MAX_TERMINAL_OUTPUT_LIMIT: usize = 4 * 1024 * 1024;
pub const MAX_RELEASED_TERMINAL_CACHE: usize = 64;

const TERMINAL_KILL_GRACE: Duration = Duration::from_millis(200);
const TERMINAL_RELEASE_REAP_WAIT: Duration = Duration::from_millis(500);
const MAX_DANGLING_SYMLINK_DEPTH: usize = 16;

static NEXT_TERMINAL_SEQ: AtomicU64 = AtomicU64::new(1);

/// Returns `true` if `method` is one of the 7 ACP host `fs/*` / `terminal/*` capabilities.
pub fn is_acp_capability_method(method: &str) -> bool {
    CapabilityRequest::is_acp_capability(method)
}

fn invalid_params(message: impl Into<String>) -> RpcError {
    RpcError {
        code: "INVALID_PARAMS".to_owned(),
        message: message.into(),
        data: Some(json!({ "rpcCode": ERR_INVALID_PARAMS })),
    }
}

fn method_not_implemented(method: &str) -> RpcError {
    RpcError {
        code: "METHOD_NOT_IMPLEMENTED".to_owned(),
        message: format!("Method not implemented: {method}"),
        data: Some(json!({ "rpcCode": ERR_METHOD_NOT_FOUND })),
    }
}

fn capability_error(message: impl Into<String>) -> RpcError {
    RpcError::new("CAPABILITY_ERROR", message)
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn is_not_a_directory(err: &io::Error) -> bool {
    #[cfg(unix)]
    {
        err.raw_os_error() == Some(libc::ENOTDIR)
    }
    #[cfg(windows)]
    {
        // ERROR_DIRECTORY (267) / ERROR_PATH_NOT_FOUND (3)
        matches!(err.raw_os_error(), Some(3) | Some(267))
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = err;
        false
    }
}

#[cfg(windows)]
fn normalize_canonical_path(path: PathBuf) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{unc}"));
    }
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        return PathBuf::from(stripped);
    }
    path
}

#[cfg(not(windows))]
fn normalize_canonical_path(path: PathBuf) -> PathBuf {
    path
}

fn try_realpath(target: &Path) -> Option<PathBuf> {
    fs::canonicalize(target).ok().map(normalize_canonical_path)
}

fn lexical_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    let mut has_root = false;
    let mut normal_depth = 0usize;

    for comp in path.components() {
        match comp {
            Component::Prefix(prefix) => {
                out.push(prefix.as_os_str());
            }
            Component::RootDir => {
                out.push(comp.as_os_str());
                has_root = true;
            }
            Component::CurDir => {}
            Component::ParentDir => {
                if normal_depth > 0 {
                    out.pop();
                    normal_depth -= 1;
                } else if !has_root {
                    out.push(comp.as_os_str());
                }
            }
            Component::Normal(part) => {
                out.push(part);
                normal_depth += 1;
            }
        }
    }
    if out.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        out
    }
}

fn lexical_resolve(base: &Path, target: &Path) -> PathBuf {
    if target.is_absolute() {
        lexical_normalize(target)
    } else {
        lexical_normalize(&base.join(target))
    }
}

fn is_path_inside_root(candidate: &Path, root: &Path) -> bool {
    #[cfg(windows)]
    {
        let cand_comps: Vec<String> = candidate
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase())
            .collect();
        let root_comps: Vec<String> = root
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase())
            .collect();
        cand_comps.len() >= root_comps.len() && cand_comps[..root_comps.len()] == root_comps[..]
    }
    #[cfg(not(windows))]
    {
        candidate.starts_with(root)
    }
}

fn join_segments(mut base: PathBuf, segments: &[OsString]) -> PathBuf {
    for seg in segments {
        base.push(seg);
    }
    base
}

fn resolve_deepest_real(
    candidate: &Path,
    target_path: &str,
    real_roots: &[PathBuf],
    depth: usize,
) -> Result<PathBuf, RpcError> {
    if depth > MAX_DANGLING_SYMLINK_DEPTH {
        return Err(invalid_params(format!(
            "Symlink resolution depth exceeded: {target_path}"
        )));
    }

    let mut trailing_segments: Vec<OsString> = Vec::new();
    let mut cur = candidate.to_path_buf();
    let mut existing_meta = None;

    loop {
        match fs::symlink_metadata(&cur) {
            Ok(meta) => {
                existing_meta = Some(meta);
                break;
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound || is_not_a_directory(&err) => {
                let Some(parent) = cur.parent() else {
                    break;
                };
                if parent == cur {
                    break;
                }
                if let Some(name) = cur.file_name() {
                    trailing_segments.push(name.to_os_string());
                }
                cur = parent.to_path_buf();
            }
            Err(_) => {
                return Err(invalid_params(format!("Cannot access path: {target_path}")));
            }
        }
    }
    trailing_segments.reverse();

    let Some(meta) = existing_meta else {
        return Ok(candidate.to_path_buf());
    };

    if meta.file_type().is_symlink() {
        if let Some(real_link) = try_realpath(&cur) {
            return Ok(join_segments(real_link, &trailing_segments));
        }
        // Dangling symlink: resolve its link target relative to its parent directory
        // and verify containment (including chained dangling symlinks).
        let link_target = fs::read_link(&cur)
            .map_err(|_| invalid_params(format!("Cannot read symlink: {target_path}")))?;
        let link_parent = cur.parent().unwrap_or_else(|| Path::new("."));
        let link_base = try_realpath(link_parent).unwrap_or_else(|| link_parent.to_path_buf());
        let resolved_link = lexical_resolve(&link_base, &link_target);
        let full_dangling = join_segments(resolved_link, &trailing_segments);
        if !real_roots
            .iter()
            .any(|r| is_path_inside_root(&full_dangling, r))
        {
            return Err(invalid_params(format!(
                "Symlink escapes workspace root: {target_path}"
            )));
        }
        return resolve_deepest_real(&full_dangling, target_path, real_roots, depth + 1);
    }

    let real_cur = try_realpath(&cur).unwrap_or(cur);
    Ok(join_segments(real_cur, &trailing_segments))
}

/// Resolves `target_path` relative to `cwd` and strictly validates that both its lexical
/// path and its symlink-resolved real path remain inside `workspace_roots` (or `[cwd]`).
/// Rejects empty/NUL paths, `..` traversals, existing symlink escapes, and dangling
/// symlink escapes with `INVALID_PARAMS` (`rpcCode: -32602`).
pub fn resolve_workspace_path(
    target_path: &str,
    cwd: &str,
    workspace_roots: &[String],
    for_write: bool,
) -> Result<PathBuf, RpcError> {
    let _ = for_write;
    if target_path.trim().is_empty() || target_path.contains('\0') {
        return Err(invalid_params("Invalid file path"));
    }

    let fallback_cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let base_cwd = if cwd.trim().is_empty() {
        lexical_normalize(&fallback_cwd)
    } else {
        lexical_resolve(&fallback_cwd, Path::new(cwd))
    };

    let mut lex_roots: Vec<PathBuf> = Vec::new();
    let mut real_roots: Vec<PathBuf> = Vec::new();
    for root in workspace_roots {
        if root.trim().is_empty() {
            continue;
        }
        let lex = lexical_resolve(&base_cwd, Path::new(root));
        let real = try_realpath(&lex).unwrap_or_else(|| lex.clone());
        lex_roots.push(lex);
        real_roots.push(real);
    }
    if lex_roots.is_empty() {
        let real = try_realpath(&base_cwd).unwrap_or_else(|| base_cwd.clone());
        lex_roots.push(base_cwd.clone());
        real_roots.push(real);
    }

    let candidate = lexical_resolve(&base_cwd, Path::new(target_path));
    let lexical_allowed = lex_roots.iter().any(|r| is_path_inside_root(&candidate, r))
        || real_roots
            .iter()
            .any(|r| is_path_inside_root(&candidate, r));
    if !lexical_allowed {
        return Err(invalid_params(format!(
            "Path escapes workspace root: {target_path}"
        )));
    }

    let resolved_real = resolve_deepest_real(&candidate, target_path, &real_roots, 0)?;
    if !real_roots
        .iter()
        .any(|r| is_path_inside_root(&resolved_real, r))
    {
        return Err(invalid_params(format!(
            "Path escapes workspace root via symlink: {target_path}"
        )));
    }

    Ok(resolved_real)
}

#[derive(Debug, Clone)]
struct BoundedOutput {
    buf: VecDeque<u8>,
    limit: usize,
    truncated: bool,
}

impl BoundedOutput {
    fn new(limit: usize) -> Self {
        Self {
            buf: VecDeque::new(),
            limit: limit.clamp(1, MAX_TERMINAL_OUTPUT_LIMIT),
            truncated: false,
        }
    }

    fn append(&mut self, chunk: &[u8]) {
        if chunk.is_empty() {
            return;
        }
        if chunk.len() >= self.limit {
            self.buf.clear();
            self.buf.extend(&chunk[chunk.len() - self.limit..]);
            self.truncated = true;
            return;
        }
        self.buf.extend(chunk);
        if self.buf.len() > self.limit {
            let overflow = self.buf.len() - self.limit;
            self.buf.drain(..overflow);
            self.truncated = true;
        }
    }

    fn read_utf8(&self) -> String {
        if self.buf.is_empty() {
            return String::new();
        }
        let bytes: Vec<u8> = self.buf.iter().copied().collect();
        let mut start = 0usize;
        if self.truncated {
            while start < bytes.len() && (bytes[start] & 0xc0) == 0x80 {
                start += 1;
            }
        }
        String::from_utf8_lossy(&bytes[start..]).into_owned()
    }
}

#[derive(Debug, Clone)]
struct TerminalSnapshot {
    output: String,
    truncated: bool,
    exited: bool,
    exit_code: Option<i32>,
    signal: Option<String>,
}

impl TerminalSnapshot {
    fn to_output_json(&self) -> Value {
        if self.exited {
            json!({
                "output": self.output,
                "truncated": self.truncated,
                "exitStatus": {
                    "exitCode": self.exit_code,
                    "signal": self.signal,
                }
            })
        } else {
            json!({
                "output": self.output,
                "truncated": self.truncated,
            })
        }
    }
}

struct TerminalState {
    output: BoundedOutput,
    exited: bool,
    exit_code: Option<i32>,
    signal: Option<String>,
}

struct TerminalInner {
    chat_id: String,
    pid: Option<u32>,
    state: Mutex<TerminalState>,
    exit_cv: Condvar,
}

impl TerminalInner {
    fn snapshot(&self) -> TerminalSnapshot {
        let st = lock(&self.state);
        TerminalSnapshot {
            output: st.output.read_utf8(),
            truncated: st.output.truncated,
            exited: st.exited,
            exit_code: st.exit_code,
            signal: st.signal.clone(),
        }
    }

    fn is_exited(&self) -> bool {
        lock(&self.state).exited
    }

    fn mark_exited(&self, exit_code: Option<i32>, signal: Option<String>) {
        let mut st = lock(&self.state);
        if !st.exited {
            st.exited = true;
            st.exit_code = exit_code;
            st.signal = signal;
            self.exit_cv.notify_all();
        }
    }

    fn wait_for_exit(&self) -> (Option<i32>, Option<String>) {
        let mut st = lock(&self.state);
        while !st.exited {
            st = self
                .exit_cv
                .wait(st)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
        }
        (st.exit_code, st.signal.clone())
    }

    fn wait_for_exit_timeout(&self, timeout: Duration) -> bool {
        let st = lock(&self.state);
        let (st, _) = self
            .exit_cv
            .wait_timeout_while(st, timeout, |s| !s.exited)
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        st.exited
    }
}

#[derive(Default)]
struct ManagerState {
    terminals: HashMap<String, Arc<TerminalInner>>,
    chat_terminals: HashMap<String, Vec<String>>,
    released_order: VecDeque<String>,
    released_cache: HashMap<String, TerminalSnapshot>,
}

impl ManagerState {
    fn cache_released(&mut self, id: String, snap: TerminalSnapshot) {
        if !self.released_cache.contains_key(&id) {
            self.released_order.push_back(id.clone());
        }
        self.released_cache.insert(id, snap);
        while self.released_cache.len() > MAX_RELEASED_TERMINAL_CACHE {
            if let Some(oldest) = self.released_order.pop_front() {
                self.released_cache.remove(&oldest);
            } else {
                break;
            }
        }
    }
}

/// Thread-safe daemon owner of ACP host `fs/*` and `terminal/*` capabilities.
#[derive(Default)]
pub struct AcpHostManager {
    state: Mutex<ManagerState>,
}

impl AcpHostManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn active_terminal_count(&self) -> usize {
        lock(&self.state).terminals.len()
    }

    /// Executes one ACP host capability RPC (`fs/*` or `terminal/*`).
    /// Safe to run concurrently on background worker threads.
    pub fn handle_request(
        &self,
        chat_id: &str,
        cwd: &str,
        workspace_roots: &[String],
        method: &str,
        params: &Value,
    ) -> Result<Value, RpcError> {
        match method {
            "fs/read_text_file" => handle_read_text_file(cwd, workspace_roots, params),
            "fs/write_text_file" => handle_write_text_file(cwd, workspace_roots, params),
            "terminal/create" => self.handle_terminal_create(chat_id, cwd, workspace_roots, params),
            "terminal/output" => self.handle_terminal_output(params),
            "terminal/wait_for_exit" => self.handle_terminal_wait_for_exit(params),
            "terminal/kill" => self.handle_terminal_kill(params),
            "terminal/release" => self.handle_terminal_release(params),
            _ => Err(method_not_implemented(method)),
        }
    }

    fn handle_terminal_create(
        &self,
        chat_id: &str,
        cwd: &str,
        workspace_roots: &[String],
        params: &Value,
    ) -> Result<Value, RpcError> {
        let raw_cmd = params
            .get("command")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if raw_cmd.is_empty() {
            return Err(invalid_params(
                "terminal/create requires a non-empty command",
            ));
        }

        let raw_args: Vec<String> = params
            .get("args")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .map(|v| match v {
                        Value::String(s) => s.clone(),
                        other => other.to_string(),
                    })
                    .collect()
            })
            .unwrap_or_default();

        let term_cwd = match params
            .get("cwd")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            Some(c) => resolve_workspace_path(c, cwd, workspace_roots, false)?,
            None => {
                if cwd.trim().is_empty() {
                    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
                } else {
                    PathBuf::from(cwd)
                }
            }
        };

        let limit = parse_output_byte_limit(params.get("outputByteLimit"));
        let env = merge_terminal_env(params.get("env"));
        let terminal_id = generate_terminal_id();

        let use_shell = raw_args.is_empty()
            && raw_cmd.chars().any(|c| {
                c.is_whitespace()
                    || matches!(
                        c,
                        '|' | '&' | ';' | '<' | '>' | '(' | ')' | '$' | '`' | '"' | '\''
                    )
            });

        let mut command = if use_shell {
            #[cfg(windows)]
            {
                let mut c = Command::new("cmd.exe");
                c.args(["/C", raw_cmd]);
                c
            }
            #[cfg(not(windows))]
            {
                let mut c = Command::new("sh");
                c.args(["-c", raw_cmd]);
                c
            }
        } else {
            let spec = resolve_spawn_command(raw_cmd, &raw_args, &env);
            if spec.use_shell {
                #[cfg(windows)]
                {
                    let mut c = Command::new("cmd.exe");
                    c.arg("/C").arg(&spec.command).args(&spec.args);
                    c
                }
                #[cfg(not(windows))]
                {
                    let mut c = Command::new(&spec.command);
                    c.args(&spec.args);
                    c
                }
            } else {
                let mut c = Command::new(&spec.command);
                c.args(&spec.args);
                c
            }
        };

        command
            .current_dir(&term_cwd)
            .env_clear()
            .envs(&env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        match command.spawn() {
            Ok(mut child) => {
                let pid = child.id();
                let stdout = child.stdout.take();
                let stderr = child.stderr.take();
                let inner = Arc::new(TerminalInner {
                    chat_id: chat_id.to_owned(),
                    pid: Some(pid),
                    state: Mutex::new(TerminalState {
                        output: BoundedOutput::new(limit),
                        exited: false,
                        exit_code: None,
                        signal: None,
                    }),
                    exit_cv: Condvar::new(),
                });

                {
                    let mut st = lock(&self.state);
                    st.terminals.insert(terminal_id.clone(), Arc::clone(&inner));
                    st.chat_terminals
                        .entry(chat_id.to_owned())
                        .or_default()
                        .push(terminal_id.clone());
                }

                let stdout_handle = stdout.map(|pipe| spawn_pipe_reader(pipe, Arc::clone(&inner)));
                let stderr_handle = stderr.map(|pipe| spawn_pipe_reader(pipe, Arc::clone(&inner)));

                let waiter_inner = Arc::clone(&inner);
                let _ = thread::Builder::new()
                    .name("clankerd-term-wait".into())
                    .spawn(move || {
                        let status = child.wait();
                        if let Some(h) = stdout_handle {
                            let _ = h.join();
                        }
                        if let Some(h) = stderr_handle {
                            let _ = h.join();
                        }
                        match status {
                            Ok(st) => {
                                let code = st.code();
                                #[cfg(unix)]
                                let sig = {
                                    use std::os::unix::process::ExitStatusExt;
                                    st.signal().map(unix_signal_name)
                                };
                                #[cfg(not(unix))]
                                let sig = None;
                                waiter_inner.mark_exited(code, sig);
                            }
                            Err(err) => {
                                {
                                    let mut guard = lock(&waiter_inner.state);
                                    guard.output.append(format!("{err}\n").as_bytes());
                                }
                                waiter_inner.mark_exited(Some(1), None);
                            }
                        }
                    });

                Ok(json!({ "terminalId": terminal_id }))
            }
            Err(err) => {
                // Mirror Node `spawn` error event behavior: record exited terminal with exitCode 1.
                let mut output = BoundedOutput::new(limit);
                output.append(format!("{err}\n").as_bytes());
                let inner = Arc::new(TerminalInner {
                    chat_id: chat_id.to_owned(),
                    pid: None,
                    state: Mutex::new(TerminalState {
                        output,
                        exited: true,
                        exit_code: Some(1),
                        signal: None,
                    }),
                    exit_cv: Condvar::new(),
                });
                let mut st = lock(&self.state);
                st.terminals.insert(terminal_id.clone(), inner);
                st.chat_terminals
                    .entry(chat_id.to_owned())
                    .or_default()
                    .push(terminal_id.clone());
                Ok(json!({ "terminalId": terminal_id }))
            }
        }
    }

    fn handle_terminal_output(&self, params: &Value) -> Result<Value, RpcError> {
        let terminal_id = params
            .get("terminalId")
            .and_then(Value::as_str)
            .unwrap_or("");
        let (active, released) = {
            let st = lock(&self.state);
            (
                st.terminals.get(terminal_id).cloned(),
                st.released_cache.get(terminal_id).cloned(),
            )
        };
        if let Some(inner) = active {
            return Ok(inner.snapshot().to_output_json());
        }
        if let Some(cached) = released {
            return Ok(cached.to_output_json());
        }
        Err(invalid_params(format!("Unknown terminalId: {terminal_id}")))
    }

    fn handle_terminal_wait_for_exit(&self, params: &Value) -> Result<Value, RpcError> {
        let terminal_id = params
            .get("terminalId")
            .and_then(Value::as_str)
            .unwrap_or("");
        let (active, released) = {
            let st = lock(&self.state);
            (
                st.terminals.get(terminal_id).cloned(),
                st.released_cache.get(terminal_id).cloned(),
            )
        };
        if let Some(inner) = active {
            let (exit_code, signal) = inner.wait_for_exit();
            return Ok(json!({
                "exitCode": exit_code,
                "signal": signal,
            }));
        }
        if let Some(cached) = released {
            return Ok(json!({
                "exitCode": cached.exit_code,
                "signal": cached.signal,
            }));
        }
        Err(invalid_params(format!("Unknown terminalId: {terminal_id}")))
    }

    fn handle_terminal_kill(&self, params: &Value) -> Result<Value, RpcError> {
        let terminal_id = params
            .get("terminalId")
            .and_then(Value::as_str)
            .unwrap_or("");
        let inner = {
            let st = lock(&self.state);
            st.terminals.get(terminal_id).cloned()
        };
        let Some(inner) = inner else {
            return Err(invalid_params(format!("Unknown terminalId: {terminal_id}")));
        };
        if !inner.is_exited() {
            if let Some(pid) = inner.pid {
                kill_tree_pid(pid, None, TERMINAL_KILL_GRACE);
            }
        }
        Ok(json!({}))
    }

    fn handle_terminal_release(&self, params: &Value) -> Result<Value, RpcError> {
        let terminal_id = params
            .get("terminalId")
            .and_then(Value::as_str)
            .unwrap_or("");
        let inner = {
            let mut st = lock(&self.state);
            let Some(inner) = st.terminals.remove(terminal_id) else {
                return Err(invalid_params(format!("Unknown terminalId: {terminal_id}")));
            };
            if let Some(ids) = st.chat_terminals.get_mut(&inner.chat_id) {
                ids.retain(|id| id != terminal_id);
                if ids.is_empty() {
                    st.chat_terminals.remove(&inner.chat_id);
                }
            }
            inner
        };

        if !inner.is_exited() {
            if let Some(pid) = inner.pid {
                kill_tree_pid(pid, None, TERMINAL_KILL_GRACE);
            }
            if !inner.wait_for_exit_timeout(TERMINAL_RELEASE_REAP_WAIT) {
                inner.mark_exited(None, Some("SIGKILL".to_owned()));
            }
        }

        let snap = inner.snapshot();
        lock(&self.state).cache_released(terminal_id.to_owned(), snap);
        Ok(json!({}))
    }

    /// Kills and removes all active terminal child trees owned by `chat_id`.
    pub fn dispose_chat(&self, chat_id: &str) {
        let victims: Vec<Arc<TerminalInner>> = {
            let mut st = lock(&self.state);
            let Some(ids) = st.chat_terminals.remove(chat_id) else {
                return;
            };
            ids.into_iter()
                .filter_map(|id| st.terminals.remove(&id))
                .collect()
        };
        kill_terminal_list(victims);
    }

    /// Kills and removes all active terminal child trees across all chats and clears cache.
    pub fn shutdown(&self) {
        let victims: Vec<Arc<TerminalInner>> = {
            let mut st = lock(&self.state);
            st.chat_terminals.clear();
            st.released_order.clear();
            st.released_cache.clear();
            st.terminals.drain().map(|(_, v)| v).collect()
        };
        kill_terminal_list(victims);
    }
}

impl Drop for AcpHostManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn kill_terminal_list(victims: Vec<Arc<TerminalInner>>) {
    for inner in victims {
        if !inner.is_exited() {
            if let Some(pid) = inner.pid {
                kill_tree_pid(pid, None, TERMINAL_KILL_GRACE);
            }
            inner.mark_exited(None, Some("SIGTERM".to_owned()));
        }
    }
}

fn spawn_pipe_reader<R: Read + Send + 'static>(
    mut pipe: R,
    inner: Arc<TerminalInner>,
) -> thread::JoinHandle<()> {
    thread::Builder::new()
        .name("clankerd-term-io".into())
        .spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match pipe.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let mut st = lock(&inner.state);
                        st.output.append(&buf[..n]);
                    }
                    Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        })
        .expect("spawn terminal pipe reader")
}

fn generate_terminal_id() -> String {
    let seq = NEXT_TERMINAL_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    format!("term_{:016x}{:08x}", nanos ^ (seq.rotate_left(17)), seq)
}

fn parse_output_byte_limit(raw: Option<&Value>) -> usize {
    let Some(val) = raw else {
        return DEFAULT_TERMINAL_OUTPUT_LIMIT;
    };
    if let Some(n) = val.as_u64().filter(|&n| n >= 1) {
        usize::try_from(n)
            .unwrap_or(MAX_TERMINAL_OUTPUT_LIMIT)
            .clamp(1, MAX_TERMINAL_OUTPUT_LIMIT)
    } else {
        DEFAULT_TERMINAL_OUTPUT_LIMIT
    }
}

fn merge_terminal_env(extra: Option<&Value>) -> BTreeMap<String, String> {
    let mut merged: BTreeMap<String, String> = std::env::vars()
        .filter(|(k, _)| k != crate::TOKEN_ENV)
        .collect();
    match extra {
        Some(Value::Array(items)) => {
            for entry in items {
                let Some(obj) = entry.as_object() else {
                    continue;
                };
                let name = obj.get("name").and_then(Value::as_str).unwrap_or("");
                let value = obj.get("value").and_then(Value::as_str);
                if !name.is_empty() {
                    if let Some(v) = value {
                        merged.insert(name.to_owned(), v.to_owned());
                    }
                }
            }
        }
        Some(Value::Object(map)) => {
            for (k, v) in map {
                if !k.is_empty() {
                    if let Some(s) = v.as_str() {
                        merged.insert(k.clone(), s.to_owned());
                    }
                }
            }
        }
        _ => {}
    }
    prepare_cli_env(&merged, None, None)
}

#[cfg(unix)]
fn unix_signal_name(sig: i32) -> String {
    match sig {
        libc::SIGHUP => "SIGHUP".to_owned(),
        libc::SIGINT => "SIGINT".to_owned(),
        libc::SIGQUIT => "SIGQUIT".to_owned(),
        libc::SIGKILL => "SIGKILL".to_owned(),
        libc::SIGTERM => "SIGTERM".to_owned(),
        libc::SIGPIPE => "SIGPIPE".to_owned(),
        libc::SIGALRM => "SIGALRM".to_owned(),
        libc::SIGABRT => "SIGABRT".to_owned(),
        libc::SIGSEGV => "SIGSEGV".to_owned(),
        other => format!("SIG{other}"),
    }
}

fn parse_optional_positive_line(val: Option<&Value>) -> Result<Option<usize>, RpcError> {
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let n = v.as_u64().filter(|&n| n >= 1).ok_or_else(|| {
                invalid_params("fs/read_text_file line must be a positive 1-based integer")
            })?;
            let idx = usize::try_from(n).map_err(|_| {
                invalid_params("fs/read_text_file line must be a positive 1-based integer")
            })?;
            Ok(Some(idx))
        }
    }
}

fn parse_optional_nonneg_limit(val: Option<&Value>) -> Result<Option<usize>, RpcError> {
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let n = v.as_u64().ok_or_else(|| {
                invalid_params("fs/read_text_file limit must be a non-negative integer")
            })?;
            let lim = usize::try_from(n).map_err(|_| {
                invalid_params("fs/read_text_file limit must be a non-negative integer")
            })?;
            Ok(Some(lim))
        }
    }
}

fn handle_read_text_file(
    cwd: &str,
    workspace_roots: &[String],
    params: &Value,
) -> Result<Value, RpcError> {
    let raw_path = params.get("path").and_then(Value::as_str).unwrap_or("");
    let resolved = resolve_workspace_path(raw_path, cwd, workspace_roots, false)?;
    let line = parse_optional_positive_line(params.get("line"))?;
    let limit = parse_optional_nonneg_limit(params.get("limit"))?;

    let mut content = fs::read_to_string(&resolved).map_err(|e| capability_error(e.to_string()))?;
    if line.is_some() || limit.is_some() {
        let normalized = content.replace("\r\n", "\n");
        let lines: Vec<&str> = if let Some(stripped) = normalized.strip_suffix('\n') {
            stripped.split('\n').collect()
        } else if !normalized.is_empty() {
            normalized.split('\n').collect()
        } else {
            Vec::new()
        };
        let from = line.map(|l| l.saturating_sub(1)).unwrap_or(0);
        let sliced: &[&str] = if from >= lines.len() {
            &[]
        } else if let Some(lim) = limit {
            let end = from.saturating_add(lim).min(lines.len());
            &lines[from..end]
        } else {
            &lines[from..]
        };
        content = sliced.join("\n");
    }

    Ok(json!({ "content": content }))
}

fn handle_write_text_file(
    cwd: &str,
    workspace_roots: &[String],
    params: &Value,
) -> Result<Value, RpcError> {
    let Some(content) = params.get("content").and_then(Value::as_str) else {
        return Err(invalid_params("fs/write_text_file requires string content"));
    };
    let raw_path = params.get("path").and_then(Value::as_str).unwrap_or("");
    let resolved = resolve_workspace_path(raw_path, cwd, workspace_roots, true)?;
    if let Some(parent) = resolved.parent() {
        fs::create_dir_all(parent).map_err(|e| capability_error(e.to_string()))?;
    }
    // Re-validate after mkdir to prevent symlink races.
    let resolved_str = resolved.to_string_lossy().into_owned();
    let verified = resolve_workspace_path(&resolved_str, cwd, workspace_roots, true)?;
    fs::write(&verified, content).map_err(|e| capability_error(e.to_string()))?;
    Ok(json!({}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_workspace(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn assert_invalid_params(err: RpcError) {
        assert_eq!(err.code, "INVALID_PARAMS", "unexpected error: {err:?}");
        assert_eq!(
            err.data
                .as_ref()
                .and_then(|d| d.get("rpcCode"))
                .and_then(Value::as_i64),
            Some(-32602),
            "expected rpcCode -32602, got: {err:?}"
        );
    }

    #[test]
    fn fs_read_and_write_inside_workspace_including_line_and_limit() {
        let ws = temp_workspace("clankerd-acp-fs");
        let cwd = ws.to_string_lossy().into_owned();
        let roots = vec![cwd.clone()];
        let mgr = AcpHostManager::new();

        // Write nested file inside workspace.
        let write_res = mgr
            .handle_request(
                "chat-1",
                &cwd,
                &roots,
                "fs/write_text_file",
                &json!({
                    "path": "nested/dir/sample.txt",
                    "content": "line1\nline2\nline3\nline4\n"
                }),
            )
            .expect("write inside workspace");
        assert_eq!(write_res, json!({}));

        // Read full file.
        let full = mgr
            .handle_request(
                "chat-1",
                &cwd,
                &roots,
                "fs/read_text_file",
                &json!({ "path": "nested/dir/sample.txt" }),
            )
            .expect("read full");
        assert_eq!(full["content"], "line1\nline2\nline3\nline4\n");

        // Read with 1-based line + limit.
        let sliced = mgr
            .handle_request(
                "chat-1",
                &cwd,
                &roots,
                "fs/read_text_file",
                &json!({ "path": "nested/dir/sample.txt", "line": 2, "limit": 2 }),
            )
            .expect("read sliced");
        assert_eq!(sliced["content"], "line2\nline3");

        // Reject invalid line/limit.
        assert_invalid_params(
            mgr.handle_request(
                "chat-1",
                &cwd,
                &roots,
                "fs/read_text_file",
                &json!({ "path": "nested/dir/sample.txt", "line": 0 }),
            )
            .unwrap_err(),
        );
        assert_invalid_params(
            mgr.handle_request(
                "chat-1",
                &cwd,
                &roots,
                "fs/read_text_file",
                &json!({ "path": "nested/dir/sample.txt", "limit": -1 }),
            )
            .unwrap_err(),
        );

        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn rejects_dotdot_and_nul_and_empty_paths_with_rpc_code_32602() {
        let ws = temp_workspace("clankerd-acp-escape");
        let cwd = ws.to_string_lossy().into_owned();
        let roots = vec![cwd.clone()];
        let mgr = AcpHostManager::new();

        for bad in ["", "   ", "bad\0path.txt", "../outside.txt", "/etc/passwd"] {
            let err = mgr
                .handle_request(
                    "chat-1",
                    &cwd,
                    &roots,
                    "fs/read_text_file",
                    &json!({ "path": bad }),
                )
                .unwrap_err();
            assert_invalid_params(err);
        }

        let _ = fs::remove_dir_all(&ws);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_existing_and_dangling_symlink_escapes_with_rpc_code_32602() {
        use std::os::unix::fs::symlink;

        let base = temp_workspace("clankerd-acp-sym");
        let ws = base.join("ws");
        let outside = base.join("outside");
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&outside).unwrap();

        let secret = outside.join("secret.txt");
        fs::write(&secret, "top-secret").unwrap();

        // 1. Existing symlink pointing outside workspace.
        symlink(&secret, ws.join("escape-read.txt")).unwrap();
        // 2. Dangling symlink pointing to non-existent file outside workspace.
        symlink(
            outside.join("future-write.txt"),
            ws.join("escape-dangling.txt"),
        )
        .unwrap();
        // 3. Symlink directory pointing outside workspace (for nested write).
        symlink(&outside, ws.join("escape-dir")).unwrap();

        let cwd = ws.to_string_lossy().into_owned();
        let roots = vec![cwd.clone()];
        let mgr = AcpHostManager::new();

        assert_invalid_params(
            mgr.handle_request(
                "chat-1",
                &cwd,
                &roots,
                "fs/read_text_file",
                &json!({ "path": "escape-read.txt" }),
            )
            .unwrap_err(),
        );
        assert_invalid_params(
            mgr.handle_request(
                "chat-1",
                &cwd,
                &roots,
                "fs/write_text_file",
                &json!({ "path": "escape-dangling.txt", "content": "pwned" }),
            )
            .unwrap_err(),
        );
        assert_invalid_params(
            mgr.handle_request(
                "chat-1",
                &cwd,
                &roots,
                "fs/write_text_file",
                &json!({ "path": "escape-dir/sub/evil.txt", "content": "pwned" }),
            )
            .unwrap_err(),
        );
        assert!(!outside.join("future-write.txt").exists());
        assert!(!outside.join("sub").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn bounded_output_truncates_and_skips_leading_utf8_continuation_bytes() {
        // Multi-byte UTF-8: '€' is 3 bytes (0xE2, 0x82, 0xAC).
        // "€€€" is 9 bytes; keeping last 5 bytes starts at byte 4 = 0x82 (continuation),
        // byte 5 = 0xAC (continuation), then bytes 6..9 = '€'.
        let mut buf = BoundedOutput::new(5);
        buf.append("€€€".as_bytes());
        assert!(buf.truncated);
        assert_eq!(buf.read_utf8(), "€");
    }

    #[cfg(unix)]
    #[test]
    fn terminal_lifecycle_truncation_release_cache_and_dispose_chat() {
        let ws = temp_workspace("clankerd-acp-term");
        let cwd = ws.to_string_lossy().into_owned();
        let roots = vec![cwd.clone()];
        let mgr = AcpHostManager::new();

        // 1. Run short command with env + bounded output truncation.
        let created = mgr
            .handle_request(
                "chat-term",
                &cwd,
                &roots,
                "terminal/create",
                &json!({
                    "command": "sh",
                    "args": ["-c", "printf '0123456789%s' \"$ACP_TEST_TAG\""],
                    "env": [{ "name": "ACP_TEST_TAG", "value": "ABCDEF" }],
                    "outputByteLimit": 8
                }),
            )
            .expect("terminal/create");
        let term_id = created["terminalId"]
            .as_str()
            .expect("terminalId")
            .to_owned();
        assert!(term_id.starts_with("term_"));

        let wait = mgr
            .handle_request(
                "chat-term",
                &cwd,
                &roots,
                "terminal/wait_for_exit",
                &json!({ "terminalId": term_id }),
            )
            .expect("wait_for_exit");
        assert_eq!(wait["exitCode"], 0);
        assert_eq!(wait["signal"], Value::Null);

        let out = mgr
            .handle_request(
                "chat-term",
                &cwd,
                &roots,
                "terminal/output",
                &json!({ "terminalId": term_id }),
            )
            .expect("terminal/output");
        assert_eq!(out["truncated"], true);
        assert_eq!(out["output"], "89ABCDEF");
        assert_eq!(out["exitStatus"]["exitCode"], 0);

        // Release and verify late terminal/output still serves cached result.
        let rel = mgr
            .handle_request(
                "chat-term",
                &cwd,
                &roots,
                "terminal/release",
                &json!({ "terminalId": term_id }),
            )
            .expect("terminal/release");
        assert_eq!(rel, json!({}));
        assert_eq!(mgr.active_terminal_count(), 0);

        let late_out = mgr
            .handle_request(
                "chat-term",
                &cwd,
                &roots,
                "terminal/output",
                &json!({ "terminalId": term_id }),
            )
            .expect("late terminal/output after release");
        assert_eq!(late_out["output"], "89ABCDEF");
        assert_eq!(late_out["truncated"], true);
        assert_eq!(late_out["exitStatus"]["exitCode"], 0);

        // 2. Spawn long-running child, verify dispose_chat kills its PID cleanly.
        let pid_file = ws.join("sleeper.pid");
        let long = mgr
            .handle_request(
                "chat-dispose",
                &cwd,
                &roots,
                "terminal/create",
                &json!({
                    "command": "sh",
                    "args": ["-c", format!("echo $$ > '{}'; exec sleep 60", pid_file.display())]
                }),
            )
            .expect("spawn sleeper");
        let long_id = long["terminalId"].as_str().unwrap().to_owned();
        assert_eq!(mgr.active_terminal_count(), 1);

        // Wait for PID file to appear.
        let mut child_pid = None;
        for _ in 0..80 {
            if let Ok(raw) = fs::read_to_string(&pid_file) {
                if let Ok(p) = raw.trim().parse::<u32>() {
                    child_pid = Some(p);
                    break;
                }
            }
            thread::sleep(Duration::from_millis(25));
        }
        let child_pid = child_pid.expect("sleeper wrote pid");
        assert!(clanker_core::process::is_pid_alive(child_pid));

        // While running, exitStatus must be omitted from terminal/output.
        let running_out = mgr
            .handle_request(
                "chat-dispose",
                &cwd,
                &roots,
                "terminal/output",
                &json!({ "terminalId": long_id }),
            )
            .expect("running output");
        assert!(running_out.get("exitStatus").is_none());

        mgr.dispose_chat("chat-dispose");
        assert_eq!(mgr.active_terminal_count(), 0);

        // Confirm child process is dead.
        let mut dead = false;
        for _ in 0..60 {
            if !clanker_core::process::is_pid_alive(child_pid) {
                dead = true;
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        assert!(dead, "dispose_chat must kill child pid {child_pid}");

        let _ = fs::remove_dir_all(&ws);
    }
}
